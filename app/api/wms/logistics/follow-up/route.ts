import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import asideBaseline from "@/lib/wms/logistics-aside-baseline.json";
import { buildLogisticsReceiptBoard, LOGISTICS_RECEIPT_EPOCH, logisticsTargetsFromSnapshot, type LogisticsAsideBaseline } from "@/lib/wms/logistics-receipts";
import { activeMarketingExclusionKeys, checkAdvertisingLinks, clearAdvertisingPending, generateAdvertisingForPending, completeLogisticsFollowUp, completeVendorReceiptOrigins, generateLogisticsFollowUp, logisticsFollowUpResponse, logisticsFollowUpToken, queueMarketing, setMarketingExclusion, unqueueMarketing, dismissDiscontinue } from "@/lib/wms/logistics-follow-up";
import { readPickingWaveStore } from "@/lib/wms/picking-wave/server-store";
import { mutateWeeklyWorkspace, readWeeklyWorkspace } from "@/lib/wms/weekly-work-store";
import { readWeeklyFile, saveWeeklyFile } from "@/lib/wms/weekly-work-files";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { readWeeklyDiscontinueQueue, syncWeeklyDiscontinueQueue } from "@/lib/wms/weekly-discontinue-queue";
import { collectFollowUpDiscontinue, completeFollowUpDiscontinue, previewFollowUpDiscontinue, LOGISTICS_DISCONTINUE_STATUS_RUN_ID } from "@/lib/wms/logistics-discontinue-adapter";
import { completeStatusRequests, listStatusRequests } from "@/lib/wms/vendor-order-actions";
import { recordWeeklyCouponChecks, weeklyKoreaDay } from "@/lib/wms/weekly-work-state";
import { expandOutputFiles } from "@/lib/wms/unzip-outputs";
import { generatedDriveSaveHeaders } from "@/lib/wms/google-drive-oauth-writer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** 2026-11-06: 파일을 만들면 종류별 G드라이브 폴더에 바로 저장한다(저장 실패해도 생성 파일은 내려받을 수 있다). */
const DRIVE_FOLDERS: Record<"reorder" | "marketing" | "discontinue", string[]> = {
  reorder: ["쿠팡데이터", "제품관리", "미납sku재발주"], // G:\내 드라이브\쿠팡데이터\제품관리\미납sku재발주
  marketing: ["쿠팡데이터", "마케팅"], // G:\내 드라이브\쿠팡데이터\마케팅
  discontinue: ["쿠팡데이터", "제품관리", "단종신청"], // G:\내 드라이브\쿠팡데이터\제품관리\단종신청
};
async function saveFilesToDrive(files: Array<{ fileName: string; base64: string }>, folder: string[]) {
  const names: string[] = []; let warning = "";
  for (const file of files) {
    const saved = await generatedDriveSaveHeaders(Buffer.from(file.base64, "base64"), file.fileName, fileMime(file.fileName), folder);
    if (saved["X-NOIDB-Drive-Saved"] === "true") names.push(decodeURIComponent(saved["X-NOIDB-Drive-File-Name"] || file.fileName));
    else warning ||= decodeURIComponent(saved["X-NOIDB-Drive-Save-Warning"] || "");
  }
  return { names, driveSaved: names.length === files.length, warning: names.length === files.length ? "" : warning || "Drive 자동저장에 실패했습니다." };
}
const fileMime = (name: string) => /\.zip$/i.test(name) ? "application/zip" : /\.pdf$/i.test(name) ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const headers = { "Cache-Control": "private, no-store, max-age=0" };
function baseline(): LogisticsAsideBaseline {
  const raw = asideBaseline as typeof asideBaseline & { source?: unknown; sources?: unknown };
  return { closedShipmentNumbers: raw.closedShipmentNumbers, pendingTargets: raw.pendingTargets as LogisticsAsideBaseline["pendingTargets"], completedMarketingSkuIds: raw.completedMarketingSkuIds as string[], excludedMarketingSkuIds: raw.excludedMarketingSkuIds as string[], handledLines: raw.handledLines as LogisticsAsideBaseline["handledLines"], source: raw.source ?? raw.sources ?? {} };
}
/** 입고결과 화면과 같은 기준으로 무조건 제외 SKU(같은 모델 전체)를 만든다. */
async function marketingExcludedSkuIds(stored?: ReadonlyArray<{ skuId: string }>): Promise<string[]> {
  const { fetchProductCatalog } = await import("@/lib/wms/product-catalog");
  const { expandMarketingExclusions, marketingExcludedListed } = await import("@/lib/wms/marketing-permanent-exclusions");
  const catalog = await fetchProductCatalog().catch(() => ({ configured: false, items: [] }));
  return [...expandMarketingExclusions(catalog.configured ? catalog.items : [], marketingExcludedListed(stored)).skuIds];
}
async function current() {
  const stored = await readWeeklyWorkspace();
  if (stored.logisticsReceiptEpoch !== LOGISTICS_RECEIPT_EPOCH) throw new Error("먼저 쿠팡 쉽먼트 화면에서 입고결과를 가져와 주세요.");
  const excluded = [...await marketingExcludedSkuIds(stored.marketingExcludedSkuIds), ...(stored.supplyEndedSkuIds || []).map(item => item.skuId)];
  const workspace = stored, raw = baseline(), base = { ...raw, excludedMarketingSkuIds: [...new Set([...raw.excludedMarketingSkuIds, ...excluded])] }; const targets = logisticsTargetsFromSnapshot(workspace.logisticsReceipts);
  return { workspace, targets, board: buildLogisticsReceiptBoard({ targets, snapshot: workspace.logisticsReceipts, baseline: base, routes: workspace.logisticsReceiptRoutes, excludedMarketingLineKeys: [...activeMarketingExclusionKeys(workspace)], settledByPoSku: workspace.settlementInbound?.totals }) };
}
export async function GET(request: Request) {
  try {
    const value = await current();
    const outputKey = new URL(request.url).searchParams.get("outputKey");
    if (!outputKey) {
      const source = await readWeeklyDiscontinueQueue();
      const response = logisticsFollowUpResponse(value.workspace, value.board);
      response.queues.discontinue.push(...previewFollowUpDiscontinue(source).map(row => ({ lineKey: `status::${row.requestId}`, sourceLineKey: row.requestId, shipmentNumber: "", boxId: "", purchaseOrderNumber: row.purchaseOrderNumber, skuId: row.skuId, productName: row.productName, barcode: "", kind: "shortage" as const, sourceFingerprint: row.requestId, state: "ready" as const })));
      return NextResponse.json(response, { headers });
    }
    if (!/^[a-f0-9]{64}$/.test(outputKey)) return NextResponse.json({ ok: false, error: "파일 주소를 확인해 주세요." }, { status: 400, headers });
    const proof = value.workspace.logisticsFollowUp?.proofs?.find(item => item.outputKey === outputKey);
    const saved = proof && await readWeeklyFile(`output-${outputKey}.json`);
    if (!proof || !saved) return NextResponse.json({ ok: false, error: "저장된 생성 파일을 찾지 못했습니다." }, { status: 404, headers });
    const parsed = JSON.parse(saved.toString("utf8")) as { proof?: unknown; digest?: unknown; output?: { fileName?: unknown; base64?: unknown; generated?: unknown } };
    const { completedAt: _completedAt, ...immutableProof } = proof;
    if (JSON.stringify(parsed.proof) !== JSON.stringify(immutableProof)) throw new Error("저장된 생성 파일 증빙이 변경되었습니다.");
    const digest = createHash("sha256").update(JSON.stringify([parsed.output?.fileName, parsed.output?.base64, parsed.output?.generated, parsed.proof])).digest("hex");
    if (parsed.digest !== digest || typeof parsed.output?.fileName !== "string" || typeof parsed.output?.base64 !== "string") throw new Error("저장된 생성 파일 근거를 확인하지 못했습니다.");
    return NextResponse.json({ ok: true, fileName: parsed.output.fileName, base64: parsed.output.base64, files: proof.kind === "marketing" ? await expandOutputFiles(parsed.output.fileName, parsed.output.base64) : undefined, outputKey, proof }, { headers });
  }
  catch { return NextResponse.json({ ok: false, error: "후속 처리 목록을 불러오지 못했습니다." }, { status: 500, headers }); }
}
export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "허용되지 않은 요청입니다." }, { status: 403, headers });
    const body = await request.json() as Record<string, unknown>;
    // 2026-10-11: '마케팅 제외' 누적/해제는 목록 계산 없이 바로 저장한다(화면에서 기다리지 않게).
    if (body.action === "excludeMarketingSku" || body.action === "includeMarketingSku") {
      const skuId = typeof body.skuId === "string" ? body.skuId.trim() : "";
      if (!/^\d+$/.test(skuId)) throw new Error("SKU를 확인해 주세요.");
      const list = await mutateWeeklyWorkspace(workspace => {
        const next = (workspace.marketingExcludedSkuIds || []).filter(item => item.skuId !== skuId);
        if (body.action === "excludeMarketingSku") next.push({ skuId, productName: typeof body.productName === "string" ? body.productName.slice(0, 200) : "", at: new Date().toISOString() });
        workspace.marketingExcludedSkuIds = next;
        return next;
      });
      return NextResponse.json({ ok: true, marketingExcludedSkuIds: list }, { headers });
    }
    // 2026-10-21: 기존 쿠폰이 아직 걸려 있거나 종료일을 모르는 SKU도 사용자가 '포함'을 고르면 이번 쿠폰 파일에 넣는다.
    // 쿠폰 종료일 확인기록에 '어제 종료'로 남겨 쿠폰 겹침 검사를 통과시킨다. 목록 계산 없이 바로 저장한다(오래 걸리지 않게).
    // 2026-10-21: 쿠폰·광고 제외 이력에서 줄을 지운다(이미 단종·곧 단종 상품). 제외 상태는 그대로 두고 이력에서만 숨긴다.
    if (body.action === "dismissExclusion") {
      const keys = Array.isArray(body.lineKeys) ? body.lineKeys.filter((value): value is string => typeof value === "string" && value.length <= 400) : [];
      if (!keys.length || keys.length > 500) throw new Error("삭제할 줄을 확인해 주세요.");
      const wanted = new Set(keys);
      await mutateWeeklyWorkspace(workspace => {
        const exclusions = (workspace.logisticsFollowUp?.exclusions || []).map(item => wanted.has(item.lineKey) ? { ...item, dismissed: true } : item);
        workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, exclusions };
      });
      return NextResponse.json({ ok: true }, { headers });
    }
    if (body.action === "includeBlockedCoupon") {
      const skuIds = Array.isArray(body.skuIds) ? [...new Set(body.skuIds.filter((value): value is string => typeof value === "string" && /^\d+$/.test(value)))] : [];
      if (!skuIds.length || skuIds.length > 500) throw new Error("포함할 SKU를 확인해 주세요.");
      const yesterday = weeklyKoreaDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
      await mutateWeeklyWorkspace(workspace => {
        recordWeeklyCouponChecks(workspace, skuIds.map(skuId => ({ skuId, expiresOn: yesterday })), "입고결과 쿠폰·광고 마무리에서 '포함' 선택");
      });
      return NextResponse.json({ ok: true, skuIds }, { headers });
    }
    const value = await current(); let response: unknown;
    let completedStatusRun: typeof value.workspace.runs[number] | undefined;
    let completedVendorLineKeys: string[] = [];
    // 2026-10-11 사용자 요청: 미납분 재발주요청은 파일을 받지 않아도 '처리완료'로 이번 건을 끝낼 수 있게 한다.
    // 같은 검사를 거치도록 파일을 만들어 근거로 저장한 뒤 바로 완료 처리한다.
    if (body.action === "completeWithoutFile") {
      if (body.kind !== "reorder") throw new Error("파일 없이 완료는 미납분 재발주요청만 할 수 있습니다.");
      if (body.token !== logisticsFollowUpToken(value.workspace, value.board) || body.expectedCollectedAt !== value.board.collectedAt) throw new Error("목록이 변경됐습니다. 새로고침 후 다시 확인해 주세요.");
      const generated = await generateLogisticsFollowUp(value.workspace, value.board, { ...body, kind: "reorder" } as any);
      await saveWeeklyFile(`output-${generated.outputKey}.json`, Buffer.from(JSON.stringify(generated.saved)));
      response = await mutateWeeklyWorkspace(workspace => {
        if (logisticsFollowUpToken(workspace, value.board) !== body.token) throw new Error("처리 중 목록이 변경됐습니다. 새로고침 후 다시 눌러 주세요.");
        workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, proofs: [...(workspace.logisticsFollowUp?.proofs || []), generated.proof] };
        const proof = completeLogisticsFollowUp(workspace, value.board, { token: logisticsFollowUpToken(workspace, value.board), expectedCollectedAt: value.board.collectedAt, kind: "reorder", outputKey: generated.outputKey, confirmRequested: true, validatedSavedProof: structuredClone(generated.proof) });
        return { proof, followUp: logisticsFollowUpResponse(workspace, value.board) };
      });
      return NextResponse.json({ ok: true, ...response as object }, { headers });
    }
    // 2026-12-08: 광고 옵션ID '미연결' 원인 점검(읽기 전용). 누를 때만 시트를 조회한다.
    if (body.action === "checkAdvertising") {
      return NextResponse.json({ ok: true, ...await checkAdvertisingLinks(value.workspace, value.board) }, { headers });
    }
    // 2026-12-08: 쿠폰만 처리완료한 뒤 남은 '광고 미등록' SKU 중 옵션ID가 연결된 것만 광고 파일로 받는다. 이력은 바꾸지 않는다.
    if (body.action === "generateAdvertising") {
      const ads = await generateAdvertisingForPending(value.workspace);
      const folder = DRIVE_FOLDERS.marketing;
      const files = await expandOutputFiles(ads.fileName, ads.base64);
      const results = await saveFilesToDrive(files, folder);
      const driveSaved = results.driveSaved;
      return NextResponse.json({ ok: true, ...ads, files, driveSaved, driveFolder: folder.join("\\"), driveWarning: results.warning }, { headers });
    }
    // 2026-12-08: 광고를 등록했거나 광고를 하지 않기로 한 SKU를 '광고 미등록' 목록에서 지운다.
    if (body.action === "clearAdvertising") {
      const followUp = await mutateWeeklyWorkspace(workspace => { clearAdvertisingPending(workspace, body.skuIds); return logisticsFollowUpResponse(workspace, value.board); });
      return NextResponse.json({ ok: true, followUp }, { headers });
    }
    if (body.action === "generate") {
      if (body.token !== logisticsFollowUpToken(value.workspace, value.board) || body.expectedCollectedAt !== value.board.collectedAt) throw new Error("목록이 변경됐습니다. 새로고침 후 다시 확인해 주세요.");
      const prepared = structuredClone(value.workspace);
      if (body.kind === "discontinue") {
        const source = await readWeeklyDiscontinueQueue();
        const pending = previewFollowUpDiscontinue(source);
        if (pending.length) collectFollowUpDiscontinue(prepared, source);
        else {
          const run = prepared.runs.find(run => run.id === LOGISTICS_DISCONTINUE_STATUS_RUN_ID);
          if (run) { syncWeeklyDiscontinueQueue(run, source); run.discontinueQueueRequestIds = {}; }
        }
          const skuIds = new Set(pending.map(row => row.skuId));
          const exclusions = [...(prepared.logisticsFollowUp?.exclusions || [])];
          for (const run of prepared.runs.filter(run => run.snapshot.couponItems.length && run.logisticsReceiptLine && skuIds.has(run.logisticsReceiptLine.skuId) && !run.couponUploadedAt && !run.completedAt)) {
            const lineKey = run.logisticsReceiptLine!.lineKey;
            if (!exclusions.some(item => item.lineKey === lineKey && !item.restoredAt)) exclusions.push({ lineKey, sourceFingerprint: prepared.logisticsReceiptRoutes?.[lineKey]?.sourceFingerprint || "", skuId: run.logisticsReceiptLine!.skuId, at: new Date().toISOString() });
          }
          prepared.logisticsFollowUp = { ...prepared.logisticsFollowUp, exclusions, blockedMarketingSkuIds: [...new Set([...(prepared.logisticsFollowUp?.blockedMarketingSkuIds || []), ...skuIds])].sort() };
      }
      // Prepare status links in memory; persist them together with the complete, immutable file proof.
      const generated = await generateLogisticsFollowUp(prepared, value.board, { ...body, token: logisticsFollowUpToken(prepared, value.board) } as any);
      await saveWeeklyFile(`output-${generated.outputKey}.json`, Buffer.from(JSON.stringify(generated.saved)));
      response = await mutateWeeklyWorkspace(workspace => {
        if (logisticsFollowUpToken(workspace, value.board) !== body.token) throw new Error("파일 생성 중 목록이 변경됐습니다. 새로고침 후 다시 생성해 주세요.");
        if (body.kind === "discontinue") {
          const statusRun = prepared.runs.find(run => run.id === LOGISTICS_DISCONTINUE_STATUS_RUN_ID);
          if (statusRun) {
            const existing = workspace.runs.findIndex(run => run.id === statusRun.id);
            if (existing < 0) workspace.runs.push(statusRun); else workspace.runs[existing] = statusRun;
          }
          workspace.logisticsFollowUp = prepared.logisticsFollowUp;
        }
        workspace.logisticsFollowUp = { ...workspace.logisticsFollowUp, proofs: [...(workspace.logisticsFollowUp?.proofs || []).filter(item => item.outputKey !== generated.outputKey), generated.proof] };
        return { fileName: generated.fileName, base64: generated.base64, outputKey: generated.outputKey, proof: generated.proof, followUp: logisticsFollowUpResponse(workspace, value.board), skippedCoupons: "skippedCoupons" in generated ? generated.skippedCoupons : [] };
      });
      // 2026-11-06: 재발주요청·쿠폰·광고·단종서류는 '파일 생성'만 누르면 G드라이브 폴더에 바로 저장한다.
      // 저장은 목록 저장이 끝난 뒤에 하고, 실패해도 생성 파일은 그대로 내려받을 수 있다(화면에 실패를 알림).
      if (body.kind === "reorder" || body.kind === "marketing" || body.kind === "discontinue") {
        const folder = DRIVE_FOLDERS[body.kind];
        // 2026-12-08: zip 대신 쿠폰·광고 xlsx를 낱개로 저장·내려받는다(압축 풀기 불필요). 이력·근거는 기존 zip 그대로.
        const files = body.kind === "marketing" ? await expandOutputFiles(generated.fileName, generated.base64) : [{ fileName: generated.fileName, base64: generated.base64 }];
        const results = await saveFilesToDrive(files, folder);
        response = { ...response as object, ...(body.kind === "marketing" ? { files } : {}), driveSaved: results.driveSaved, driveFolder: folder.join("\\"), driveFileName: results.names.join(", "), driveWarning: results.warning };
      }
    } else {
      if (body.action === "complete") {
        if (typeof body.outputKey !== "string" || !/^[a-f0-9]{64}$/.test(body.outputKey)) throw new Error("완료할 생성 파일을 확인해 주세요.");
        // 2026-10-11: 화면이 본 목록과 지금 저장본이 같은지는 여기서 한 번 확인한다. 단종 완료는 아래에서 상태요청 시트·
        // 완료기록을 먼저 저장해 저장본 번호(revision)가 바뀌므로, 마지막 저장 단계에서는 그 뒤의 저장본 기준으로 완료한다.
        if (body.token !== logisticsFollowUpToken(value.workspace, value.board) || body.expectedCollectedAt !== value.board.collectedAt) throw new Error("목록이 변경됐습니다. 새로고침 후 다시 확인해 주세요.");
        const saved = await readWeeklyFile(`output-${body.outputKey}.json`);
        if (!saved) throw new Error("생성한 파일 근거를 찾지 못했습니다. 파일을 다시 생성해 주세요.");
        try {
          const parsed = JSON.parse(saved.toString("utf8")) as { proof?: unknown; digest?: unknown; output?: { fileName?: unknown; base64?: unknown; generated?: unknown } };
          const currentProof = value.workspace.logisticsFollowUp?.proofs?.find(item => item.outputKey === body.outputKey && item.kind === body.kind);
          const { completedAt: _completedAt, ...immutableProof } = currentProof || {};
          if (!currentProof || JSON.stringify(parsed.proof) !== JSON.stringify(immutableProof)) throw new Error("생성 파일 증빙이 현재 완료 대상과 일치하지 않습니다.");
          const digest = createHash("sha256").update(JSON.stringify([parsed.output?.fileName, parsed.output?.base64, parsed.output?.generated, parsed.proof])).digest("hex");
          if (parsed.digest !== digest) throw new Error("생성 파일 근거가 변경되었습니다. 파일을 다시 생성해 주세요.");
          body.validatedSavedProof = currentProof;
          if (currentProof.kind === "discontinue" && currentProof.requestIds?.length && !currentProof.completedAt) {
            // Validate the user action and every receipt source before changing external status records.
            completeLogisticsFollowUp(structuredClone(value.workspace), value.board, body as any);
            const cloned = structuredClone(value.workspace);
            const picking = await readPickingWaveStore();
            completedVendorLineKeys = picking.vendorOrderLines.filter(line => line.sentResolution?.kind === "discontinue" && currentProof.requestIds!.includes(line.sentResolution.destinationId))
              .flatMap(line => line.shipmentReceiptDetails?.map(detail => detail.lineKey) || []);
            await completeFollowUpDiscontinue(cloned, { requestIds: currentProof.requestIds, skuIds: currentProof.requestSkuIds || [], reviewToken: currentProof.discontinueReviewToken || "" }, { completeStatusRequests, listStatusRequests });
            completedStatusRun = cloned.runs.find(run => run.id === LOGISTICS_DISCONTINUE_STATUS_RUN_ID);
          }
        } catch (error) { if (error instanceof Error) throw error; throw new Error("생성한 파일 근거를 확인하지 못했습니다. 파일을 다시 생성해 주세요."); }
      }
      response = await mutateWeeklyWorkspace(workspace => {
        if (body.action === "queueMarketing") return queueMarketing(workspace, value.targets, value.board, body as any);
        if (body.action === "excludeMarketing") return setMarketingExclusion(workspace, value.board, body as any, false);
        if (body.action === "unqueueMarketing") return unqueueMarketing(workspace, value.board, body as any);
        if (body.action === "dismissDiscontinue") return dismissDiscontinue(workspace, value.board, body as any);
        if (body.action === "restoreMarketing") return setMarketingExclusion(workspace, value.board, body as any, true);
        if (body.action === "complete") {
          const proof = completeLogisticsFollowUp(workspace, value.board, { ...(body as any), token: logisticsFollowUpToken(workspace, value.board) });
          const statusRun = completedStatusRun;
          if (statusRun) { const target = workspace.runs.find(run => run.id === statusRun.id); if (!target) throw new Error("단종 대기 업무를 찾지 못했습니다."); Object.assign(target, statusRun); }
          completeVendorReceiptOrigins(workspace, completedVendorLineKeys);
          return { proof, followUp: logisticsFollowUpResponse(workspace, value.board) };
        }
        throw new Error("후속 처리 동작을 확인해 주세요.");
      });
    }
    return NextResponse.json({ ok: true, ...response as object }, { headers });
  } catch (error) { return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "후속 처리를 저장하지 못했습니다." }, { status: 400, headers }); }
}
