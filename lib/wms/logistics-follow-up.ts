import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { buildWeeklyOutput, weeklyOutputKey } from "./weekly-work-output";
import { buildWeeklyAdvertisingFiles } from "./weekly-advertising-files";
import { diagnoseAdvertisingLinks, loadWeeklyAdvertisingSelection } from "./weekly-advertising-source";
import { assertWeeklyCouponEligibility, validWeeklyCouponDate, weeklyCouponBlocks, weeklyKoreaDay, weeklyReviewToken } from "./weekly-work-state";
import { LOGISTICS_DISCONTINUE_STATUS_RUN_ID } from "./logistics-discontinue-adapter";
import { weeklyDiscontinueQueueRequestIds } from "./weekly-discontinue-queue";
import { receiptSourceFingerprint, reserveLogisticsReceiptRoute, type RouteLogisticsReceiptInput } from "./logistics-receipt-routing";
import { buildWeeklyReorderWorkbook, nextWeeklyReorderFriday } from "./weekly-reorder-files";
import { currentReorderRows, pendingReorderQueue, reorderDigest, reorderPair } from "./weekly-reorder-queue";
import { savedWeeklyMaterial } from "./saved-weekly-material";
import { logisticsReorderLines } from "./logistics-reorder-material";
import type { LogisticsReceiptBoard, LogisticsReceiptBoardLine, LogisticsReceiptTarget } from "./logistics-receipts";
import type { WeeklyRun, WeeklyWorkspace } from "./weekly-work-types";
import type { LogisticsFollowUpKind, LogisticsFollowUpLine, LogisticsFollowUpProof, LogisticsFollowUpResponse } from "./logistics-follow-up-types";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const now = () => new Date().toISOString();
const sourceKey = (run: WeeklyRun) => run.logisticsReceiptLine?.lineKey || "";
const isMarketing = (run: WeeklyRun) => Boolean(run.logisticsReceiptLine && run.snapshot.couponItems.length);
/**
 * 2026-10-21: 같은 SKU가 여러 쉽먼트 줄로 대기 중이면 쿠폰 파일에는 한 줄로 합쳐 들어간다. 예전에는 합쳐진 나머지 줄이
 * 처리완료 표시를 못 받아 대기목록에 남았다. 이 줄이 대기에 들어간 뒤 같은 SKU 쿠폰이 처리완료됐으면 함께 끝난 것으로 본다.
 * (그 뒤 재입고로 새로 대기에 들어온 줄은 createdAt이 더 늦어 다시 마케팅 대상으로 남는다.)
 */
function mergedIntoCompletedCoupon(workspace: WeeklyWorkspace, run: WeeklyRun): boolean {
  if (!isMarketing(run) || run.couponUploadedAt || run.completedAt) return false;
  const skuId = run.logisticsReceiptLine!.skuId;
  const queuedAt = Date.parse(run.snapshot.createdAt || run.updatedAt);
  return workspace.runs.some(other => other.id !== run.id && isMarketing(other) && other.logisticsReceiptLine!.skuId === skuId
    && Boolean(other.couponUploadedAt) && Date.parse(other.couponUploadedAt!) >= queuedAt);
}
const isDiscontinue = (run: WeeklyRun) => Boolean(run.logisticsReceiptLine && run.reviews[run.logisticsReceiptLine.skuId]?.decision === "discontinue");
const isReorder = (run: WeeklyRun) => Boolean(run.logisticsReceiptLine && run.reviews[run.logisticsReceiptLine.skuId]?.decision === "reorder");
const isVendor = (run: WeeklyRun) => Boolean(run.logisticsReceiptLine && run.reviews[run.logisticsReceiptLine.skuId]?.decision === "order");

/** Finish only vendor-origin receipt tasks whose exact downstream sources were completed. */
export function completeVendorReceiptOrigins(workspace: WeeklyWorkspace, lineKeys: readonly string[], at = now()) {
  const completed = new Set(lineKeys);
  for (const run of workspace.runs) {
    if (!isVendor(run) || run.completedAt || !completed.has(run.logisticsReceiptLine!.lineKey)) continue;
    run.completedAt = at; run.updatedAt = at; run.revision++;
  }
}

function line(row: LogisticsReceiptBoardLine): LogisticsFollowUpLine {
  return { lineKey: row.lineKey, sourceLineKey: row.sourceLineKey, shipmentNumber: row.shipmentNumber, boxId: row.boxId,
    purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId, productName: row.productName, barcode: row.barcode,
    kind: row.kind, sourceFingerprint: receiptSourceFingerprint(row), state: row.state, route: row.route && { decision: row.route.decision, runId: row.route.runId, completed: row.route.completed },
    expectedDate: row.target?.expectedDate || undefined, ...(row.kind === "shortage" && row.remainingQuantity != null ? { shortageQuantity: row.remainingQuantity } : {}) };
}
export function activeMarketingExclusionKeys(workspace: WeeklyWorkspace) { return new Set((workspace.logisticsFollowUp?.exclusions || []).filter(item => !item.restoredAt).map(item => item.lineKey)); }
function allSourceLines(board: LogisticsReceiptBoard) { return new Map(board.lines.map(row => [row.lineKey, row])); }
export function logisticsFollowUpToken(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard): string {
  return hash([workspace.revision, workspace.logisticsReceipts?.collectedAt, board.collectedAt, board.lines.map(row => [row.lineKey, receiptSourceFingerprint(row), row.state, row.route?.runId]), workspace.logisticsFollowUp || {}]);
}
export function logisticsFollowUpResponse(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard): LogisticsFollowUpResponse {
  const excluded = activeMarketingExclusionKeys(workspace), lines = allSourceLines(board);
  const select = (predicate: (run: WeeklyRun) => boolean): LogisticsFollowUpLine[] => workspace.runs.filter(predicate).map(run => lines.get(sourceKey(run))).filter((row): row is LogisticsReceiptBoardLine => Boolean(row)).map(line);
  const marketing = board.lines.filter(row => row.kind === "marketing" && row.state === "ready" && !excluded.has(row.lineKey)).map(line);
  const reorderQueue = pendingReorderQueue(workspace);
  const couponBlockReasons = new Map(weeklyCouponBlocks(workspace).map(block => [block.skuId, `쿠폰 파일에서 빠짐 · ${block.reason}`]));
  const reorder = reorderQueue.sources.flatMap(source => {
    const run = workspace.runs.find(item => item.id === source.id); const sourceRows = source.kind === "logistics" ? source.rows || [] : reorderQueue.rows.filter(row => source.pairs.includes(reorderPair(row)));
    const receipt = run && logisticsReorderLines(run).find(line => line.lineKey === source.lineKey);
    return sourceRows.map(row => ({ lineKey: source.kind === "logistics" ? source.lineKey! : JSON.stringify([source.id, reorderPair(row)]), sourceLineKey: source.kind === "logistics" ? source.lineKey! : source.id, shipmentNumber: receipt?.shipmentNumber || "", boxId: receipt?.boxId || "", purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId, productName: row.productName, barcode: run?.snapshot.vendorItems.find(item => item.skuId === row.skuId)?.barcode || "", kind: "shortage" as const, sourceFingerprint: reorderDigest([source.id, source.lineKey, row]), state: "ready" as const,
      expectedDate: (receipt?.shipmentNumber && workspace.logisticsReceipts?.shipmentMetadata?.[receipt.shipmentNumber]?.expectedDate) || undefined, shortageQuantity: row.shortageQuantity }));
  });
  return { ok: true, token: logisticsFollowUpToken(workspace, board), collectedAt: board.collectedAt,
    queues: { marketing: select(run => isMarketing(run) && !run.couponUploadedAt && !run.completedAt && !excluded.has(sourceKey(run)) && !mergedIntoCompletedCoupon(workspace, run)).map(row => ({ ...row, blockedReason: workspace.logisticsFollowUp?.blockedMarketingSkuIds?.includes(row.skuId) ? "단종 분류되어 쿠폰·광고 생성이 차단되었습니다." : undefined, couponNote: couponBlockReasons.get(row.skuId) })), discontinue: select(run => isDiscontinue(run) && !run.discontinueSubmittedAt && !run.discontinueSubmittedSkuIds?.includes(run.logisticsReceiptLine!.skuId) && !run.completedAt), reorder, vendor: select(run => isVendor(run) && !run.completedAt) },
    exclusionHistory: (() => {
      // 2026-10-11: 단종으로 분류된 SKU는 쿠폰·광고 후보에서 자동으로 빠진다(사용자가 직접 뺀 게 아님). 이유를 붙여 구분한다.
      const discontinuedSkus = new Set([...(workspace.logisticsFollowUp?.blockedMarketingSkuIds || []), ...workspace.runs.filter(isDiscontinue).map(run => run.logisticsReceiptLine!.skuId)]);
      return (workspace.logisticsFollowUp?.exclusions || []).filter(item => !item.dismissed).map(item => discontinuedSkus.has(item.skuId)
        ? { ...item, reason: "단종 분류로 자동 제외", autoBlocked: true }
        : { ...item, reason: item.reason || "직접 제외" });
    })(), proofs: workspace.logisticsFollowUp?.proofs || [],
    discontinuedSkuIds: [...discontinuedSkuIdSet(workspace)].sort(),
    advertisingPending: workspace.logisticsFollowUp?.advertisingPending || [] };
}
/** 2026-12-08: 단종으로 분류된 SKU 모음(차단 목록 + 단종 업무). */
export function discontinuedSkuIdSet(workspace: WeeklyWorkspace) {
  return new Set([...(workspace.logisticsFollowUp?.blockedMarketingSkuIds || []), ...workspace.runs.filter(isDiscontinue).map(run => run.logisticsReceiptLine!.skuId)]);
}
function assertCurrent(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, token: unknown, collectedAt: unknown) {
  if (typeof token !== "string" || token !== logisticsFollowUpToken(workspace, board) || collectedAt !== board.collectedAt || workspace.logisticsReceipts?.collectedAt !== board.collectedAt) throw new Error("목록이 변경됐습니다. 새로고침 후 다시 확인해 주세요.");
}
function exactKeys(raw: unknown, allowEmpty = false): string[] {
  if (!Array.isArray(raw) || (!allowEmpty && !raw.length) || raw.length > 5000 || raw.some(value => typeof value !== "string")) throw new Error("선택한 쉽먼트 상품을 확인해 주세요.");
  const result = [...new Set(raw)]; if (result.length !== raw.length) throw new Error("중복 선택된 쉽먼트 상품이 있습니다."); return result;
}
export function queueMarketing(workspace: WeeklyWorkspace, targets: LogisticsReceiptTarget[], board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; lineKeys: unknown; excludedLineKeys?: unknown; confirmMarketing?: unknown }, at = now()) {
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt);
  if (input.confirmMarketing !== true) throw new Error("초도 입고 후보 검토를 확인해 주세요.");
  const requested = exactKeys(input.lineKeys, true); const excluded = input.excludedLineKeys === undefined ? [] : exactKeys(input.excludedLineKeys, true);
  // 2026-12-08 사용자 요청: 단종 분류된 SKU가 체크에 섞여 있으면 전체가 막혀 생성할 수 없었다. 단종 SKU만 이번 입고분 제외로 돌리고 나머지는 진행한다(제외한 상품은 안내).
  const discontinued = discontinuedSkuIdSet(workspace);
  const boardLine = new Map(board.lines.map(row => [row.lineKey, row]));
  const autoExcludedKeys = requested.filter(key => { const row = boardLine.get(key); return Boolean(row && row.kind === "marketing" && discontinued.has(row.skuId)); });
  const selected = requested.filter(key => !autoExcludedKeys.includes(key));
  for (const key of autoExcludedKeys) if (!excluded.includes(key)) excluded.push(key);
  const autoExcluded = autoExcludedKeys.map(key => ({ skuId: boardLine.get(key)!.skuId, productName: boardLine.get(key)!.productName }));
  if (!selected.length && !excluded.length) throw new Error("선택 또는 제외할 초도 입고 후보를 확인해 주세요.");
  if (selected.some(key => excluded.includes(key))) throw new Error("선택과 제외 목록이 겹칩니다.");
  const activeExcluded = activeMarketingExclusionKeys(workspace);
  const candidates = new Map(board.lines.filter(row => row.kind === "marketing" && row.state === "ready" && !activeExcluded.has(row.lineKey)).map(row => [row.lineKey, row]));
  // 2026-11-02: 이미 처리했다가 재수집으로 수량이 바뀐 줄(review)은 쿠폰·광고로 다시 보낼 수는 없지만, 목록 비우기 때 제외(숨김)로는 받는다.
  // 예전에는 이런 줄이 하나라도 섞이면 '현재 초도 입고 후보만…' 오류로 묶음 전체가 거절됐다.
  const reviewRows = new Map(board.lines.filter(row => row.kind === "marketing" && row.state === "review" && !activeExcluded.has(row.lineKey)).map(row => [row.lineKey, row]));
  if (selected.some(key => !candidates.has(key))) throw new Error("현재 초도 입고 후보만 쿠폰·광고로 보낼 수 있습니다. 이미 처리했던 입고분은 체크를 빼고 다시 눌러 주세요.");
  if (excluded.some(key => !candidates.has(key) && !reviewRows.has(key))) throw new Error("현재 초도 입고 후보만 선택 또는 제외할 수 있습니다.");
  // Validate the entire batch against a copy before creating any source run.
  // 2026-10-21: 같은 SKU가 여러 쉽먼트에 1개씩 들어온 줄을 함께 보내면 둘째 줄이 '이미 검토 목록에 있음'으로 막혀
  // 묶음 전체가 실패했다. 파일 생성 때 SKU당 한 줄로 합쳐지므로(batchRuns·transientRun) 같은 SKU도 함께 받는다.
  const copy = structuredClone(workspace);
  for (const key of selected) reserveLogisticsReceiptRoute(copy, targets, { lineKey: key, decision: "marketing", expectedCollectedAt: board.collectedAt!, confirmMarketing: true, allowQueuedSameSku: true } as RouteLogisticsReceiptInput, undefined, at);
  for (const key of selected) {
    const reserved = reserveLogisticsReceiptRoute(workspace, targets, { lineKey: key, decision: "marketing", expectedCollectedAt: board.collectedAt!, confirmMarketing: true, allowQueuedSameSku: true } as RouteLogisticsReceiptInput, undefined, at);
    const skuId = reserved.run.logisticsReceiptLine!.skuId;
    reserved.run.snapshot.couponReceiptKeys = { ...reserved.run.snapshot.couponReceiptKeys,
      [skuId]: [...new Set([...(reserved.run.snapshot.couponReceiptKeys?.[skuId] || []), reserved.run.logisticsReceiptLine!.lineKey])] };
  }
  if (excluded.length) {
    const history = workspace.logisticsFollowUp?.exclusions || [];
    const rowOf = (key: string) => (candidates.get(key) || reviewRows.get(key))!;
    workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, exclusions: [...history, ...excluded.map(key => ({ lineKey: key, sourceFingerprint: receiptSourceFingerprint(rowOf(key)), skuId: rowOf(key).skuId, at, dismissed: true }))] };
  }
  return { ...logisticsFollowUpResponse(workspace, board), autoExcluded };
}
export function setMarketingExclusion(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; lineKeys: unknown }, restore: boolean, at = now()) {
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt); const keys = exactKeys(input.lineKeys); const rows = allSourceLines(board);
  const history = [...(workspace.logisticsFollowUp?.exclusions || [])];
  for (const key of keys) {
    const item = [...history].reverse().find(value => value.lineKey === key && !value.restoredAt);
    if (restore) { if (!item) throw new Error("복원할 제외 이력이 없습니다."); if (workspace.logisticsFollowUp?.blockedMarketingSkuIds?.includes(item.skuId)) throw new Error("단종 분류된 SKU는 마케팅 후보로 복원할 수 없습니다."); item.restoredAt = at; continue; }
    // 2026-10-11: 쿠폰·광고 대기목록에 이미 모은 줄(routed)도 파일 생성 전이면 제외할 수 있다(batchRuns가 제외 키를 뺀다).
    const row = rows.get(key);
    const queuedRun = row?.state === "routed" ? workspace.runs.find(run => isMarketing(run) && sourceKey(run) === key && !run.couponUploadedAt && !run.completedAt) : undefined;
    if (!row || row.kind !== "marketing" || item || (row.state !== "ready" && !queuedRun)) throw new Error("현재 초도 입고 후보나 쿠폰·광고 대기 상품만 제외할 수 있습니다.");
    history.push({ lineKey: key, sourceFingerprint: receiptSourceFingerprint(row), skuId: row.skuId, at });
  }
  workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, exclusions: history };
  return logisticsFollowUpResponse(workspace, board);
}
/**
 * 2026-10-11 사용자 요청: 쿠폰·광고 대기목록으로 보낸 상품을 입고결과의 마케팅 SKU 리스트로 되돌린다.
 * 쿠폰 등록을 완료했거나, 아직 처리완료 전인 생성 파일에 들어간 상품은 되돌리지 않는다.
 */
export function unqueueMarketing(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; lineKeys: unknown }) {
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt); const keys = exactKeys(input.lineKeys);
  const openProofKeys = new Set((workspace.logisticsFollowUp?.proofs || []).filter(proof => proof.kind === "marketing" && !proof.completedAt).flatMap(proof => proof.sourceKeys));
  const routes = { ...workspace.logisticsReceiptRoutes };
  const removeRunIds = new Set<string>();
  for (const key of keys) {
    const route = routes[key];
    if (!route || route.decision !== "marketing") throw new Error("쿠폰·광고 대기목록에 있는 상품만 되돌릴 수 있습니다.");
    const run = workspace.runs.find(item => item.id === route.runId);
    if (run && (run.couponUploadedAt || run.completedAt)) throw new Error("쿠폰 등록을 완료한 상품은 되돌릴 수 없습니다.");
    if (openProofKeys.has(key)) throw new Error("이미 쿠폰·광고 파일을 만든 상품입니다. 그 파일을 처리완료하거나 새로 만든 뒤 되돌려 주세요.");
    removeRunIds.add(route.runId);
    delete routes[key];
  }
  workspace.runs = workspace.runs.filter(run => !removeRunIds.has(run.id));
  workspace.logisticsReceiptRoutes = routes;
  return logisticsFollowUpResponse(workspace, board);
}
/**
 * 2026-11-10 사용자 요청: 이미 단종된 상품은 단종서류 대기 목록에서 파일 없이 바로 뺀다.
 * 파일을 만들어 처리완료한 것과 같은 완료 상태(처리됨)로 바꾸되, 쿠팡에 낼 파일은 만들지 않고 '이미 단종으로 제외'한 시각만 남긴다.
 * 이미 만든 단종서류 파일(처리완료 전)에 들어간 줄은 그 파일을 처리완료해야 하므로 뺄 수 없다.
 */
export function dismissDiscontinue(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; lineKeys: unknown }, at = now()) {
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt); const keys = exactKeys(input.lineKeys);
  const openProofKeys = new Set((workspace.logisticsFollowUp?.proofs || []).filter(proof => proof.kind === "discontinue" && !proof.completedAt).flatMap(proof => proof.sourceKeys));
  const runs = keys.map(key => {
    const run = workspace.runs.find(item => isDiscontinue(item) && sourceKey(item) === key && !item.completedAt && !item.discontinueSubmittedAt && !item.discontinueSubmittedSkuIds?.includes(item.logisticsReceiptLine!.skuId));
    if (!run) throw new Error("단종서류 대기 목록에 있는 상품만 뺄 수 있습니다.");
    if (openProofKeys.has(key)) throw new Error("이미 단종서류 파일을 만든 상품입니다. 그 파일을 처리완료한 뒤에 확인해 주세요.");
    return run;
  });
  for (const run of runs) {
    const skuId = run.logisticsReceiptLine!.skuId;
    run.discontinueSubmittedSkuIds = [...new Set([...(run.discontinueSubmittedSkuIds || []), skuId])];
    run.discontinueSubmittedAt ||= at; run.discontinueDismissedAt = at; run.completedAt ||= at; run.revision++; run.updatedAt = at;
  }
  return logisticsFollowUpResponse(workspace, board);
}
function batchRuns(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, kind: "marketing" | "discontinue") {
  const rows = allSourceLines(board); const excluded = activeMarketingExclusionKeys(workspace); const rejectedSku = new Set([...(workspace.logisticsFollowUp?.blockedMarketingSkuIds || []), ...workspace.runs.filter(isDiscontinue).map(run => run.logisticsReceiptLine!.skuId)]);
  const candidates = workspace.runs.filter(kind === "marketing" ? isMarketing : isDiscontinue).filter(run => !run.completedAt && (kind === "marketing" ? !run.couponUploadedAt && !excluded.has(sourceKey(run)) && !mergedIntoCompletedCoupon(workspace, run) : !run.discontinueSubmittedAt && !run.discontinueSubmittedSkuIds?.includes(run.logisticsReceiptLine!.skuId)));
  const invalid = candidates.find(run => { if (!run.logisticsReceiptLine) return false; const row = rows.get(sourceKey(run)); return !row || row.state === "review" || receiptSourceFingerprint(row) !== workspace.logisticsReceiptRoutes?.[sourceKey(run)]?.sourceFingerprint; });
  if (invalid) throw new Error("쉽먼트 출처 수량이 바뀌었거나 재검토가 필요합니다. 목록을 새로고침해 주세요.");
  const source = candidates.filter(run => {
    if (kind === "marketing" && (run.couponUploadedAt || rejectedSku.has(run.logisticsReceiptLine!.skuId))) return false;
    if (kind === "discontinue" && (run.discontinueSubmittedSkuIds?.includes(run.logisticsReceiptLine!.skuId) || run.discontinueSubmittedAt)) return false;
    if (!run.logisticsReceiptLine) return true;
    const row = rows.get(sourceKey(run)); return Boolean(row && row.state !== "review" && receiptSourceFingerprint(row) === (workspace.logisticsReceiptRoutes?.[sourceKey(run)]?.sourceFingerprint));
  });
  if (kind === "marketing" && candidates.some(run => !run.couponUploadedAt && !run.completedAt && rejectedSku.has(run.logisticsReceiptLine!.skuId))) throw new Error("단종 분류된 쿠폰·광고 후보가 있습니다. 목록을 확인해 주세요.");
  // 2026-10-21: 같은 SKU 줄도 모두 파일 근거(sourceKeys)에 넣어 처리완료 때 함께 끝나게 한다. 파일에는 transientRun이 SKU당 한 줄로 합친다.
  return source;
}
function transientRun(runs: WeeklyRun[], kind: "marketing" | "discontinue"): WeeklyRun {
  // 2026-10-11: 같은 SKU가 여러 쉽먼트에서 모이면 쿠폰 파일에는 한 줄만 넣는다(입고 근거는 모두 남김).
  const seenSku = new Set<string>();
  const items = runs.map(run => kind === "marketing" ? run.snapshot.couponItems[0] : run.snapshot.vendorItems[0])
    .filter(item => { if (!item || seenSku.has(item.skuId)) return false; seenSku.add(item.skuId); return true; });
  // 2026-10-11: 쿠폰·광고 묶음에는 검토(reviews)가 없다. 예전엔 빈 검토(skuId 없음)를 만들어 파일 키 계산에서
  // "Cannot read properties of undefined (reading 'localeCompare')"로 생성이 실패했다. 단종 묶음만 검토를 넣는다.
  const reviews = kind === "discontinue"
    ? Object.fromEntries(runs.map(run => [run.logisticsReceiptLine!.skuId, { ...run.reviews[run.logisticsReceiptLine!.skuId], skuId: run.logisticsReceiptLine!.skuId, decision: "discontinue" as const }]))
    : {};
  const id = `LOGISTICS-FOLLOWUP-${hash([kind, runs.map(sourceKey)]).slice(0, 24)}`;
  const couponReceiptKeys: Record<string, string[]> | undefined = kind === "marketing" ? {} : undefined;
  if (couponReceiptKeys) for (const run of runs) (couponReceiptKeys[run.logisticsReceiptLine!.skuId] ||= []).push(sourceKey(run));
  return { id, revision: 0, updatedAt: now(), sentVendors: {},
    snapshot: { id, rulesVersion: 5, sourceToken: hash(runs.map(sourceKey)), createdAt: now(), period: { startDate: weeklyKoreaDay(), endDate: weeklyKoreaDay() }, source: { files: [], latestActualDate: "", firstActualDate: "", eventCount: 0, duplicateCount: 0, selectedEventCount: 0, mode: "browser" }, couponItems: kind === "marketing" ? items as any : [], couponReceiptKeys, vendorItems: kind === "discontinue" ? items as any : [], warnings: [], blockers: [] }, reviews, reviewedSkuIds: Object.keys(reviews), itemRoutes: {} };
}
/** 2026-11-16: 쿠폰 할인율은 기본 20%, 사용자가 화면에서 SKU별로 직접 입력한 값만 다르게 적용한다(과재고 자동 30% 폐지). 잘못된 값은 조용히 20%로 바꾸지 않고 멈춘다. */
function parseCouponRates(value: unknown): Record<string, number> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("쿠폰 할인율 입력을 확인해 주세요.");
  const rates: Record<string, number> = {};
  for (const [skuId, raw] of Object.entries(value as Record<string, unknown>)) {
    const rate = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isInteger(rate) || rate < 1 || rate > 100) throw new Error(`SKU ${skuId}의 할인율은 1~100 사이의 정수로 입력해 주세요.`);
    rates[skuId] = rate;
  }
  return rates;
}
export async function generateLogisticsFollowUp(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; kind: unknown; couponRates?: unknown; couponOnly?: unknown }, deps: Partial<{ loadWeeklyAdvertisingSelection: typeof loadWeeklyAdvertisingSelection; buildWeeklyOutput: typeof buildWeeklyOutput; buildWeeklyReorderWorkbook: typeof buildWeeklyReorderWorkbook }> = {}) {
  const services = { loadWeeklyAdvertisingSelection, buildWeeklyOutput, buildWeeklyReorderWorkbook, ...deps };
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt); const kind = input.kind;
  if (kind !== "marketing" && kind !== "discontinue" && kind !== "reorder") throw new Error("생성할 후속 업무를 확인해 주세요.");
  if (kind === "reorder") {
    const queue = pendingReorderQueue(workspace); if (!queue.rows.length || queue.issues.length) throw new Error(queue.issues.length ? "재검토가 필요한 재발주 항목을 먼저 확인해 주세요." : "생성할 재발주 요청이 없습니다.");
    const rows = queue.rows.map(row => queue.logisticsPairs.includes(reorderPair(row)) ? row : currentReorderRows([row], (() => { const material = savedWeeklyMaterial(workspace, row.skuId, [row.purchaseOrderNumber]); return { ...material.snapshot, vendorItems: [material.item] }; })())[0]);
    const date = nextWeeklyReorderFriday(); const buffer = await services.buildWeeklyReorderWorkbook(rows, new Date());
    const sourceRows = queue.sources.flatMap(source => (source.kind === "logistics" ? source.rows || [] : rows.filter(row => source.pairs.includes(reorderPair(row)))).map(row => ({ sourceId: source.id, pair: reorderPair(row), sourceLineKey: source.kind === "logistics" ? source.lineKey : undefined, purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId, shortageQuantity: row.shortageQuantity })));
    const outputKey = hash(["logistics-followup-reorder", queue.token, rows, date, randomUUID()]);
    const proof: LogisticsFollowUpProof = { kind, outputKey, fileName: `재발주요청_${weeklyKoreaDay()}_${rows.length}건.xlsx`, at: now(), // 2026-10-21: 파일 이름은 만든 날짜(요청일 금요일과 헷갈림). 2026-11-06: 건수도 넣는다(다른 자동저장 파일과 같은 형식).
      token: logisticsFollowUpToken(workspace, board), sourceKeys: sourceRows.map(row => JSON.stringify([row.sourceId, row.pair, row.sourceLineKey || ""])), sourceFingerprints: sourceRows.map(row => reorderDigest(row)), couponCount: 0, discontinueCount: 0, advertisingCount: 0, advertisingFiles: [], reorderRows: sourceRows };
    const output = { fileName: proof.fileName, base64: buffer.toString("base64"), generated: { at: proof.at, reviewToken: queue.token, couponCount: 0, vendors: [], discontinueCount: 0, reorderCount: rows.length } };
    return { fileName: output.fileName, base64: output.base64, outputKey, proof, saved: { output, proof, digest: hash([output.fileName, output.base64, output.generated, proof]) } };
  }
  let runs = batchRuns(workspace, board, kind);
  // 2026-10-11: 쿠폰이 아직 걸려 있거나 예전 쿠폰 종료일을 확인하지 못한 SKU가 하나라도 있으면 전체 생성이 막혔다.
  // 그 SKU만 이번 파일에서 빼고(대기목록에 남김) 나머지로 만든다. 빠진 목록은 화면에 알린다.
  const skippedCoupons: Array<{ skuId: string; productName: string; reason: string }> = [];
  if (kind === "marketing") {
    const blocks = new Map(weeklyCouponBlocks(workspace).map(block => [block.skuId, block.reason]));
    const seen = new Set<string>();
    for (const run of runs) {
      const skuId = run.logisticsReceiptLine?.skuId || run.snapshot.couponItems[0]?.skuId || "";
      if (blocks.has(skuId) && !seen.has(skuId)) { seen.add(skuId); skippedCoupons.push({ skuId, productName: run.snapshot.couponItems[0]?.productName || "", reason: blocks.get(skuId)! }); }
    }
    runs = runs.filter(run => !blocks.has(run.logisticsReceiptLine?.skuId || run.snapshot.couponItems[0]?.skuId || ""));
    if (!runs.length && skippedCoupons.length) throw new Error(`쿠폰이 아직 걸려 있거나 예전 쿠폰 종료일을 확인하지 못한 상품만 남아 파일을 만들 수 없습니다: ${skippedCoupons.slice(0, 5).map(item => `SKU ${item.skuId}(${item.reason})`).join(", ")}${skippedCoupons.length > 5 ? ` 외 ${skippedCoupons.length - 5}건` : ""}`);
  }
  const statusRun = kind === "discontinue" ? workspace.runs.find(item => item.id === LOGISTICS_DISCONTINUE_STATUS_RUN_ID) : undefined;
  const statusSkuIds = statusRun ? Object.values(statusRun.reviews).filter(review => review.decision === "discontinue" && statusRun.discontinueQueueRequestIds?.[review.skuId]?.length && !statusRun.discontinueSubmittedSkuIds?.includes(review.skuId)).map(review => review.skuId).sort() : [];
  const requestIds = statusRun ? weeklyDiscontinueQueueRequestIds(statusRun, statusSkuIds) : [];
  if (!runs.length && !requestIds.length) throw new Error(kind === "marketing" ? "생성할 쿠폰·광고 후보가 없습니다." : "생성할 단종 후보가 없습니다.");
  const run = transientRun(runs, kind);
  if (statusRun && requestIds.length) {
    for (const skuId of statusSkuIds) {
      const item = statusRun.snapshot.vendorItems.find(item => item.skuId === skuId);
      if (!item) throw new Error("단종 대기 상품 정보를 확인하지 못했습니다.");
      if (!run.snapshot.vendorItems.some(item => item.skuId === skuId)) run.snapshot.vendorItems.push(structuredClone(item));
      run.reviews[skuId] = { ...statusRun.reviews[skuId], decision: "discontinue" };
    }
    run.reviewedSkuIds = Object.keys(run.reviews);
  }
  // 2026-12-08: '쿠폰만 받기' — 광고 옵션ID가 미연결이어도 쿠폰 파일만 만든다(광고 파일·옵션ID 확인 없음).
  const couponOnly = kind === "marketing" && input.couponOnly === true;
  const advertising = kind === "marketing" && !couponOnly ? await services.loadWeeklyAdvertisingSelection(run) : undefined;
  if (kind === "marketing") assertWeeklyCouponEligibility(workspace, run);
  if (advertising && (advertising.missingSkuIds.length || advertising.conflictingSkuIds.length)) {
    const names = new Map(run.snapshot.couponItems.map(item => [item.skuId, item.productName]));
    const list = (ids: string[]) => ids.slice(0, 5).map(id => `SKU ${id} ${names.get(id) || ""}`.trim()).join(", ") + (ids.length > 5 ? ` 외 ${ids.length - 5}개` : "");
    const missing = advertising.missingSkuIds, conflict = advertising.conflictingSkuIds;
    throw new Error(`광고 옵션 ID 확인이 필요합니다. 미연결 ${missing.length}개${missing.length ? `(${list(missing)})` : ""} · 충돌 ${conflict.length}개${conflict.length ? `(${list(conflict)})` : ""}. '쿠폰만 받기'로 쿠폰 파일만 먼저 받을 수 있습니다.`);
  }
  const couponRates = kind === "marketing" ? parseCouponRates(input.couponRates) : undefined;
  const outputKind = kind === "marketing" ? (couponOnly ? "coupon" : "marketing") : "discontinue";
  const output = await services.buildWeeklyOutput(run, outputKind, new Date(), advertising, { couponRates });
  const baseKey = weeklyOutputKey(run, outputKind, new Date(), advertising?.token);
  // Every saved output is immutable; repeat generation must not share a writable artifact key.
  const outputKey = hash([baseKey, output.fileName, output.base64, randomUUID()]);
  const proof: LogisticsFollowUpProof = { kind, outputKey, fileName: output.fileName, at: now(), token: logisticsFollowUpToken(workspace, board), sourceKeys: runs.map(sourceKey), sourceFingerprints: runs.map(run => workspace.logisticsReceiptRoutes?.[sourceKey(run)]?.sourceFingerprint || ""), couponCount: output.generated.couponCount, discontinueCount: output.generated.discontinueCount, advertisingCount: output.generated.advertisingCount || 0, advertisingFiles: output.generated.advertisingFiles || [], ...(couponOnly ? { couponOnly: true } : {}) };
  if (statusRun && requestIds.length) {
    proof.requestIds = requestIds;
    proof.requestSkuIds = statusSkuIds;
    proof.discontinueReviewToken = weeklyReviewToken(statusRun);
    proof.sourceKeys.push(...requestIds.map(id => `status::${id}`));
  }
  const digest = hash([output.fileName, output.base64, output.generated, proof]);
  return { fileName: output.fileName, base64: output.base64, outputKey, proof, saved: { output, proof, digest }, skippedCoupons };
}
export function completeLogisticsFollowUp(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, input: { token: unknown; expectedCollectedAt: unknown; kind: unknown; outputKey: unknown; confirmCoupon?: unknown; confirmAdvertising?: unknown; confirmSubmitted?: unknown; confirmRequested?: unknown; couponStartsOn?: unknown; couponExpiresOn?: unknown; validatedSavedProof?: LogisticsFollowUpProof }, at = now()) {
  assertCurrent(workspace, board, input.token, input.expectedCollectedAt); if (input.kind !== "marketing" && input.kind !== "discontinue" && input.kind !== "reorder" || typeof input.outputKey !== "string") throw new Error("완료할 생성 파일을 확인해 주세요.");
  const proof = workspace.logisticsFollowUp?.proofs?.find(item => item.kind === input.kind && item.outputKey === input.outputKey); if (!proof) throw new Error("현재 목록으로 생성한 완료 전 파일을 확인해 주세요.");
  if (proof.completedAt) return proof;
  if (!input.validatedSavedProof || JSON.stringify(input.validatedSavedProof) !== JSON.stringify(proof)) throw new Error("생성 파일 증빙이 현재 완료 대상과 일치하지 않습니다.");
  if (input.kind === "reorder") {
    if (input.confirmRequested !== true || !proof.reorderRows?.length) throw new Error("재발주 요청 완료를 확인해 주세요.");
    const queue = pendingReorderQueue(workspace);
    for (const row of proof.reorderRows) {
      const source = queue.sources.find(item => item.id === row.sourceId && item.pairs.includes(row.pair) && (!row.sourceLineKey || item.lineKey === row.sourceLineKey));
      if (!source) throw new Error("생성 후 재발주 출처가 변경됐습니다. 파일을 다시 생성해 주세요.");
      const current = source.kind === "logistics" ? source.rows?.find(item => reorderPair(item) === row.pair) : (() => {
        const material = savedWeeklyMaterial(workspace, row.skuId, [row.purchaseOrderNumber]);
        return currentReorderRows([{ purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId, productName: row.skuId, shortageQuantity: row.shortageQuantity }], { ...material.snapshot, vendorItems: [material.item] })[0];
      })();
      if (!current || current.shortageQuantity !== row.shortageQuantity || current.skuId !== row.skuId || current.purchaseOrderNumber !== row.purchaseOrderNumber) throw new Error("생성 후 재발주 출처가 변경됐습니다. 파일을 다시 생성해 주세요.");
    }
    for (const row of proof.reorderRows) {
      const run = workspace.runs.find(item => item.id === row.sourceId); if (!run) throw new Error("재발주 출처 업무를 찾지 못했습니다.");
      const source = queue.sources.find(item => item.id === row.sourceId && item.pairs.includes(row.pair) && (!row.sourceLineKey || item.lineKey === row.sourceLineKey));
      const requested = new Map((run.reorderRequestedLines || []).map(item => [reorderPair(item), item]));
      requested.set(row.pair, { purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId,
        shortageQuantity: row.shortageQuantity + (source?.kind === "logistics" ? requested.get(row.pair)?.shortageQuantity || 0 : 0) });
      run.reorderRequestedLines = [...requested.values()]; run.reorderQueuePartialRequestedAt = at; run.revision++; run.updatedAt = at;
      if (source?.kind === "logistics" && source.lineKey) run.reorderRequestedShipmentLineKeys = [...new Set([...(run.reorderRequestedShipmentLineKeys || []), source.lineKey])];
    }
    const after = pendingReorderQueue(workspace);
    for (const id of [...new Set(proof.reorderRows.map(row => row.sourceId))]) {
      const run = workspace.runs.find(item => item.id === id)!;
      const receipts = logisticsReorderLines(run);
      const complete = receipts.length ? receipts.every(line => run.reorderRequestedShipmentLineKeys?.includes(line.lineKey)) : !after.sources.some(source => source.id === id);
      if (complete) { run.reorderRequestedAt = at; run.reorderQueuePartialRequestedAt = undefined; }
    }
    completeVendorReceiptOrigins(workspace, proof.reorderRows.flatMap(row => {
      const source = queue.sources.find(item => item.id === row.sourceId && item.pairs.includes(row.pair) && (!row.sourceLineKey || item.lineKey === row.sourceLineKey));
      return source?.lineKey ? [source.lineKey] : [];
    }), at);
    proof.completedAt = at; return proof;
  }
  if (input.kind === "marketing") {
    if (input.confirmCoupon !== true || (!proof.couponOnly && input.confirmAdvertising !== true) || !validWeeklyCouponDate(input.couponStartsOn) || !validWeeklyCouponDate(input.couponExpiresOn) || input.couponExpiresOn < weeklyKoreaDay() || input.couponStartsOn > input.couponExpiresOn) throw new Error("쿠폰·광고 등록 확인과 유효한 쿠폰 날짜를 입력해 주세요.");
  } else if (input.confirmSubmitted !== true) throw new Error("단종 신청 완료를 확인해 주세요.");
  const rows = allSourceLines(board); const receiptKeys = proof.sourceKeys.filter(key => !key.startsWith("status::")); const sourceRuns = receiptKeys.map(key => workspace.runs.find(run => sourceKey(run) === key)).filter((run): run is WeeklyRun => Boolean(run));
  if (sourceRuns.length !== receiptKeys.length || sourceRuns.some((run, index) => { const row = rows.get(sourceKey(run)); return !row || row.state === "review" || receiptSourceFingerprint(row) !== proof.sourceFingerprints[index]; })) throw new Error("생성 후 쉽먼트 출처가 바뀌었습니다. 파일을 다시 생성해 주세요.");
  for (const run of sourceRuns) {
    if (input.kind === "marketing") { run.couponUploadedAt ||= at; run.couponStartsOn = input.couponStartsOn as string | undefined; run.couponExpiresOn = input.couponExpiresOn as string; }
    else { const skuId = run.logisticsReceiptLine!.skuId; run.discontinueSubmittedSkuIds = [...new Set([...(run.discontinueSubmittedSkuIds || []), skuId])]; run.discontinueSubmittedAt ||= at; }
    run.completedAt ||= at; run.revision++; run.updatedAt = at;
  }
  // 2026-12-08: 쿠폰만 처리완료하면 광고 대상은 '광고 미등록'으로 남겨 둔다(광고까지 끝난 것으로 보지 않는다).
  if (input.kind === "marketing" && proof.couponOnly) {
    const pending = new Map((workspace.logisticsFollowUp?.advertisingPending || []).map(item => [item.skuId, item]));
    for (const run of sourceRuns) {
      const skuId = run.logisticsReceiptLine!.skuId;
      if (!pending.has(skuId)) pending.set(skuId, { skuId, productName: run.snapshot.couponItems.find(item => item.skuId === skuId)?.productName || "", at, outputKey: proof.outputKey });
    }
    workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, advertisingPending: [...pending.values()] };
  }
  proof.completedAt = at; return proof;
}
/** 2026-12-08: 광고 미등록 SKU를 '광고 완료' 또는 '광고 안 함'으로 지운다(쿠폰 처리 이력은 건드리지 않는다). */
export function clearAdvertisingPending(workspace: WeeklyWorkspace, skuIds: unknown) {
  if (!Array.isArray(skuIds) || !skuIds.length || skuIds.length > 500 || skuIds.some(id => typeof id !== "string")) throw new Error("지울 광고 미등록 SKU를 확인해 주세요.");
  const wanted = new Set(skuIds as string[]);
  workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, advertisingPending: (workspace.logisticsFollowUp?.advertisingPending || []).filter(item => !wanted.has(item.skuId)) };
}
/**
 * 2026-12-08: 광고 미등록 SKU 중 옵션ID가 연결된 것만 광고 등록 파일로 만든다(파일은 저장하지 않고 받기만 한다).
 * 미연결·충돌 SKU는 목록에 그대로 남는다. 쿠폰·처리완료 이력은 바꾸지 않는다.
 */
export async function generateAdvertisingForPending(workspace: WeeklyWorkspace, deps: Partial<{ loadWeeklyAdvertisingSelection: typeof loadWeeklyAdvertisingSelection }> = {}) {
  const services = { loadWeeklyAdvertisingSelection, ...deps };
  const pending = workspace.logisticsFollowUp?.advertisingPending || [];
  if (!pending.length) throw new Error("광고가 아직 안 된 SKU가 없습니다.");
  const wanted = new Set(pending.map(item => item.skuId));
  const runs = workspace.runs.filter(run => isMarketing(run) && wanted.has(run.logisticsReceiptLine!.skuId));
  if (!runs.length) throw new Error("광고 미등록 SKU의 쿠폰 기록을 찾지 못했습니다.");
  const run = transientRun(runs, "marketing");
  const selection = await services.loadWeeklyAdvertisingSelection(run);
  if (!selection.optionIds.length) throw new Error(`옵션ID가 연결된 SKU가 없어 광고 파일을 만들 수 없습니다. 미연결 ${selection.missingSkuIds.length}개 · 충돌 ${selection.conflictingSkuIds.length}개.`);
  const files = await buildWeeklyAdvertisingFiles(selection.optionIds);
  const zip = new JSZip();
  for (const file of files) zip.file(file.fileName, file.buffer);
  const fileName = `광고등록_${weeklyKoreaDay()}_${selection.resolved.length}개.zip`;
  return { fileName, base64: await zip.generateAsync({ type: "base64", compression: "DEFLATE" }), advertisedSkuIds: selection.resolved.map(item => item.skuId), missingSkuIds: selection.missingSkuIds, conflictingSkuIds: selection.conflictingSkuIds };
}
/** 2026-12-08: '미연결 N개'의 원인을 SKU별로 풀어 보여 주는 점검(읽기 전용, 누를 때만 조회). */
export async function checkAdvertisingLinks(workspace: WeeklyWorkspace, board: LogisticsReceiptBoard, deps: Partial<{ diagnose: typeof diagnoseAdvertisingLinks }> = {}) {
  const services = { diagnose: diagnoseAdvertisingLinks, ...deps };
  const response = logisticsFollowUpResponse(workspace, board);
  const lines = response.queues.marketing.filter(line => !line.blockedReason);
  const skuIds = [...new Set(lines.map(line => line.skuId))];
  const names = new Map(lines.map(line => [line.skuId, line.productName]));
  for (const item of workspace.logisticsFollowUp?.advertisingPending || []) { if (!skuIds.includes(item.skuId)) skuIds.push(item.skuId); if (!names.has(item.skuId)) names.set(item.skuId, item.productName); }
  const items = await services.diagnose(skuIds);
  return { items: items.map(item => ({ ...item, productName: names.get(item.skuId) || "" })) };
}

