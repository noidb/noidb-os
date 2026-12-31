"use client";

import { SUPPLIER_HUB_EXTENSION } from "@/lib/wms/extension-info";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { FolderInstallLink, OpenFolderButton } from "../../OpenFolderButton";
import {
  applyLogisticsFollowUpFixture,
  createLogisticsFollowUpFixture,
  createLogisticsReceiptsFixture,
  fixtureMarketingCandidates,
  routeLogisticsReceiptsFixtureItem,
  type FixtureFollowUp,
} from "@/lib/wms/logistics-receipts-fixture";
import type { LogisticsFollowUpResponse } from "@/lib/wms/logistics-follow-up-types";
import type {
  LogisticsReceiptBoard,
  LogisticsReceiptBoardLine,
  LogisticsReceiptTarget,
} from "@/lib/wms/logistics-receipts";
import styles from "./shipments.module.css";
import DiscontinueByCode from "./DiscontinueByCode";
import { RELEASE_MAIL_FROM, RELEASE_MAIL_TO, releaseMailSubject, releaseMailText } from "@/lib/wms/release-mail";
import { saveReceiptTabCounts } from "@/lib/wms/receipt-tab-counts";
import { discontinueActionFor, isHandledMissStatus } from "@/lib/wms/missed-line-handled";
import { readLastView, saveLastView } from "@/lib/wms/last-view-cache";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";

/**
 * 2026-11-10 상품 사진 작은 칸. 구글드라이브 사진 주소(새로 승인된 SKU)는 브라우저가 직접 못 열어 깨져 보였으므로
 * 서버 경유 주소로 바꿔 보여주고, 그래도 안 열리면 깨진 그림 대신 '사진 없음'을 보여준다.
 */
function ThumbImage({ src, className, emptyClassName }: { src: string; className: string; emptyClassName: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (failed) return <span className={emptyClassName}>사진 없음</span>;
  return <img className={className} src={getWmsDisplayImageUrl(src)} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

/**
 * 2026-11-16 번호 클릭 복사. 쉽먼트·발주·SKU 번호를 한 번 누르면 바로 복사되고 '복사됨'이 잠깐 보인다.
 * 누른 것이 카드 접기/펼치기로 번지지 않게 막고, 마우스로 끌어 선택하는 것도 그대로 된다.
 */
function CopyNumber({ value, style }: { value: string; style?: React.CSSProperties }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async (event: React.SyntheticEvent) => {
    event.stopPropagation();
    // 끌어서 글자를 고르는 중이면 복사로 처리하지 않고 선택을 그대로 둔다.
    if (typeof window !== "undefined" && (window.getSelection()?.toString() || "").length > 0) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try { document.execCommand("copy"); } catch { /* 복사 실패는 조용히 넘김 */ }
      document.body.removeChild(area);
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1200);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      title="누르면 복사됩니다"
      onClick={copy}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void copy(event); } }}
      style={{ cursor: "copy", userSelect: "text", borderBottom: "1px dotted #9aa8a0", ...style }}
    >
      {value}
      {copied && <span style={{ marginLeft: "6px", padding: "0 6px", borderRadius: "999px", background: "#e3ede6", color: "#60766a", fontSize: "11px", fontWeight: 700, borderBottom: "none" }}>복사됨</span>}
    </span>
  );
}

/** 서버 규칙(lib/wms/discontinue-lists.ts DISCONTINUE_OLD_TAB_REASONS)과 같게 유지 — 서버 파일을 화면에서 불러오지 않으려고 따로 둠 */
const DISCONTINUE_OLD_TAB_REASONS = ["비관리SKU", "판매중지SKU", "실적저조SKU", "그 외 재등록SKU"];
type Tab = "anytime" | "results" | "pending" | "history";
type Decision = "vendor" | "discontinue" | "reorder" | "marketing";
type ApiPayload = {
  ok: true;
  status: "ready";
  source: "supplier-hub-shipments";
  schemaVersion: 3;
  collectedAt?: string;
  targets: LogisticsReceiptTarget[];
  board: LogisticsReceiptBoard;
  followUp?: LogisticsFollowUpResponse;
  /** 제품DB 표시(과재고·단종·누적입고 100+) — SKU별 */
  productDbStatuses?: Record<string, string[]>;
  /** 제품DB 이미지·제품링크 — SKU별 */
  productDbLooks?: Record<string, { imageUrl: string; productLink: string }>;
  /** 마케팅 무조건 제외(같은 모델 전체) 현황 */
  marketingExclusion?: { listedSkuCount: number; models: string[]; skuCount: number; userSkus?: Array<{ skuId: string; productName: string; at: string }>; supplyEnded?: Array<{ skuId: string; productName: string; at: string }> };
  /** 제품DB 기준 단종 대상·단종해제 대상 목록 */
  statusLists?: { discontinue: StatusListRow[]; release: StatusListRow[]; discontinuePending?: (StatusListRow & { clearedAt: string })[]; reregisteredExcluded?: string[] } | null;
  /** 가장 최근에 한꺼번에 비운 목록(되살리기용) */
  statusListLastCleared?: Partial<Record<"discontinue" | "release", { at: string; count: number } | null>>;
  /** 단종해제 신청 완료를 누른 SKU(SKU → 신청 시각) */
  statusListRequested?: Partial<Record<"discontinue" | "release", Record<string, string>>>;
  sheetHealth?: { unreadTabs: string[]; duplicateSkus: { skuId: string; tabs: string[] }[] } | null;
  /** 이미 거래처에 보낸 발주(입고대기·입고지연) — SKU별 */
  openVendorOrders?: Record<string, { quantity: number; vendors: string[]; sentOn: string; delayed: boolean }>;
  /** 마케팅 후보 줄별: 그 입고예정일 뒤에 같은 SKU로 나온 쿠팡 추가 발주(초도가 이미 팔린 신호) */
  laterOrders?: Record<string, { orderCount: number; quantity: number; latestExpectedDate: string }>;
  /** 마케팅 SKU의 발주상태(제품DB 발주가능상태, 없으면 쿠팡 조회값) */
  orderStatuses?: Record<string, string>;
  /** 마케팅 후보 줄별 원발주서 매입가(부가세 포함 단가) */
  marketingPrices?: Record<string, { price: number; fromOtherOrder?: boolean }>;
  /** SKU만 있는 곳에 보여 줄 상품명(제품DB·상태 탭·재등록·쉽먼트) */
  skuNames?: Record<string, string>;
  /** 기존 발주로 처리한 미납 줄 */
  coveredByVendorOrder?: Record<string, { skuId: string; productName: string; shipmentNumber: string; quantity: number; vendors: string[]; sentOn: string; at: string }>;
  /** 미납 SKU 리스트에서 '재발주요청 제외'로 뺀 줄(2026-10-21) */
  reorderExcluded?: Record<string, { skuId: string; productName: string; shipmentNumber: string; quantity: number; at: string }>;
  /** 정산 입고상세내역 엑셀 업로드 기록(2026-11-06) */
  settlementInbound?: { uploadedAt: string; fileName: string; fileCount?: number; firstDate?: string; lastDate?: string; count: number } | null;
  settlementInboundError?: string | null;
  /** 쉽먼트별 내역과 처음 가져온 시각(2026-10-15) */
  shipmentDetails?: Record<string, { firstSeenAt: string; totalDelivered: number | null; totalReceived: number | null; lines: Array<{ purchaseOrderNumber: string; skuId: string; productName: string; deliveredQuantity: number; receivedQuantity: number }> }>;
  /** 공급상태가 정상이 아닌 SKU 확인 결과(단종확인·단종해제) */
  supplyStatusChecks?: Record<string, { decision: "discontinued" | "release"; productName: string; at: string; releasedListClearedAt?: string; /** 단종해제 SKU 직접 추가로 넣음 */ manual?: boolean }>;
};
type FollowUpPayload = LogisticsFollowUpResponse;
type StatusListRow = { skuId: string; productName: string; currentStatus: string; orderableStatus: string; reason: string; key: string };

function isFixtureMode() {
  return (
    process.env.NODE_ENV !== "production" &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("logisticsFixture") === "1"
  );
}
function asPayload(value: unknown): ApiPayload {
  const data = value as Partial<ApiPayload>;
  if (
    !data ||
    data.ok !== true ||
    data.status !== "ready" ||
    data.schemaVersion !== 3 ||
    !Array.isArray(data.targets) ||
    !data.board ||
    !Array.isArray(data.board.lines)
  )
    throw new Error("입고결과 응답 형식이 올바르지 않습니다.");
  return data as ApiPayload;
}
function asFollowUpPayload(value: unknown): FollowUpPayload {
  const data = value as Partial<FollowUpPayload>;
  if (
    !data ||
    data.ok !== true ||
    typeof data.token !== "string" ||
    !data.queues ||
    !Array.isArray(data.queues.marketing) ||
    !Array.isArray(data.exclusionHistory) ||
    !Array.isArray(data.proofs)
  )
    throw new Error("후속 처리 응답 형식이 올바르지 않습니다.");
  return data as FollowUpPayload;
}
// 2026-12-08: 서버가 zip을 낱개 xlsx로 풀어 준 목록(files)이 있으면 그것을 받기 링크로 쓴다(압축 풀기 불필요).
function toDownloadFiles(files: unknown): Array<{ fileName: string; href: string }> | undefined {
  if (!Array.isArray(files) || !files.length) return undefined;
  return files.map((file: { fileName: string; base64: string }) => ({ fileName: file.fileName, href: `data:${downloadMime(file.fileName)};base64,${file.base64}` }));
}
function downloadMime(fileName: string) {
  return fileName.toLowerCase().endsWith(".zip")
    ? "application/zip"
    : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}
function proofTargetCount(proof: {
  kind: string;
  sourceKeys: string[];
  couponCount?: number;
  discontinueCount?: number;
  reorderRows?: Array<{ pair: string }>;
}) {
  if (proof.kind === "reorder" && proof.reorderRows)
    return new Set(proof.reorderRows.map((row) => row.pair)).size;
  if (proof.kind === "marketing" && typeof proof.couponCount === "number")
    return proof.couponCount;
  if (
    proof.kind === "discontinue" &&
    typeof proof.discontinueCount === "number"
  )
    return proof.discontinueCount;
  return proof.sourceKeys.length;
}
function groupedTargets(targets: ApiPayload["targets"]) {
  const dates = new Map<string, Map<string, ApiPayload["targets"]>>();
  for (const target of targets) {
    const centers =
      dates.get(target.expectedDate) ||
      new Map<string, ApiPayload["targets"]>();
    centers.set(target.centerName, [
      ...(centers.get(target.centerName) || []),
      target,
    ]);
    dates.set(target.expectedDate, centers);
  }
  return [...dates.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}
const decisionLabel: Record<Decision, string> = {
  vendor: "거래처 발주",
  reorder: "미납 재발주",
  discontinue: "단종",
  marketing: "쿠폰·광고",
};
const routeHref = (line: LogisticsReceiptBoardLine, fixture: boolean) => {
  if (fixture || !line.route) return undefined;
  if (line.route.decision === "vendor") return "/wms/vendor-orders/manage";
  if (line.route.decision === "reorder") return "/wms/inbound/reorder";
  return undefined;
};

export default function ShipmentReceiptsPage() {
  const [payload, setPayload] = useState<ApiPayload | null>(null);
  // '최신파일 확인하기'로 읽은 쿠팡 최신 발주가능상태(SKU ID별) — 단종·단종해제 표의 '발주상태' 칸에 보인다.
  const [latestOrderable, setLatestOrderable] = useState<{ orderable: Record<string, string>; fileMtime: string } | null>(null);
  // 2026-10-20 사용자 요청: 수시로 하는 일(수시 처리)과 입고결과를 가져온 뒤 하는 일(입고결과 처리)로 탭을 나눔.
  const [tab, setTab] = useState<Tab>("anytime");
  const [optimisticDone, setOptimisticDone] = useState<Set<string>>(new Set());
  const [openShipments, setOpenShipments] = useState<Set<string>>(new Set());
  /** 미납 SKU 리스트 보기: 지금 처리할 것만 / 모든 쉽먼트의 미납 전체(2026-10-21) */
  const [missView, setMissView] = useState<"todo" | "all">("todo");
  const [busy, setBusy] = useState(false);
  const [fixture, setFixture] = useState(false);
  const [modeReady, setModeReady] = useState(false);
  /** 마지막으로 본 목록을 먼저 보여 주는 중이면 그 저장 시각(2026-10-21). 최신 자료가 오면 비운다. */
  const [cachedViewAt, setCachedViewAt] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [followUp, setFollowUp] = useState<
    FollowUpPayload | FixtureFollowUp | null
  >(null);
  const [marketingSelected, setMarketingSelected] = useState<
    Record<string, boolean>
  >({});
  const [couponStartsOn, setCouponStartsOn] = useState("");
  const [couponExpiresOn, setCouponExpiresOn] = useState("");
  // 2026-12-08: 광고 옵션ID 미연결 점검 결과와 광고 파일 받기 상태(누를 때만 조회).
  const [adCheck, setAdCheck] = useState<Array<{ skuId: string; productName: string; state: string; reason: string; suggestion: string; foundInTab?: string }> | null>(null);
  const [adChecked, setAdChecked] = useState<Record<string, boolean>>({});
  const [adDownload, setAdDownload] = useState<{ fileName: string; href: string; files?: Array<{ fileName: string; href: string }>; note: string; skuIds: string[] } | null>(null);
  // 2026-11-16: 쿠폰 할인율은 기본 20%. 다르게 하고 싶은 SKU만 직접 입력한다(SKU ID → 입력한 글자). 비우면 20%.
  const [couponRates, setCouponRates] = useState<Record<string, string>>({});
  const [generatedDownloads, setGeneratedDownloads] = useState<
    Record<string, { fileName: string; href: string; files?: Array<{ fileName: string; href: string }> }>
  >({});
  // 2026-11-06: 생성 파일을 G드라이브 폴더에 자동 저장한 결과(파일별). 저장 실패 때는 경고 문구.
  const [driveSavedFiles, setDriveSavedFiles] = useState<
    Record<string, { saved: boolean; fileName: string; folder: string; warning: string }>
  >({});
  const initialLoad = useRef(false);
  const followUpStale = useRef(false);
  const [routingKeys, setRoutingKeys] = useState<Record<string, boolean>>({});
  // 단종해제 SKU 직접 추가 입력칸(2026-10-22)
  const [releaseInput, setReleaseInput] = useState("");
  // 2026-12-31: 단종해제 메일로 보낼 SKU 체크. 손대지 않은 줄은 '신청 전'만 체크된 상태.
  const [releasePick, setReleasePick] = useState<Record<string, boolean>>({});
  const [releaseMailOpen, setReleaseMailOpen] = useState(false);
  const [releaseMailResult, setReleaseMailResult] = useState<{ ok: boolean; text: string } | null>(null);
  // 2026-10-11: '마케팅 제외'는 그 줄만 잠깐 막고, 성공하면 화면에서 바로 뺀다(전체 새로 불러오기 없음).
  const [skuExcludePending, setSkuExcludePending] = useState<Record<string, boolean>>({});
  const [skuExcludedNow, setSkuExcludedNow] = useState<Record<string, boolean>>({});
  async function excludeMarketingSkuQuick(skuId: string, productName: string) {
    setSkuExcludePending((current) => ({ ...current, [skuId]: true }));
    setError("");
    try {
      const response = await fetch("/api/wms/logistics/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "excludeMarketingSku", skuId, productName }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "마케팅 제외를 저장하지 못했습니다.");
      setSkuExcludedNow((current) => ({ ...current, [skuId]: true }));
      setPayload((current) => current && current.marketingExclusion ? {
        ...current,
        marketingExclusion: { ...current.marketingExclusion, userSkus: data.response?.marketingExcludedSkuIds || data.marketingExcludedSkuIds || current.marketingExclusion.userSkus },
      } : current);
      setMessage(`SKU ${skuId}를 마케팅 제외 목록에 넣었습니다. 같은 모델의 다른 SKU는 다음 새로고침 때 빠집니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "마케팅 제외를 저장하지 못했습니다.");
    } finally {
      setSkuExcludePending((current) => { const next = { ...current }; delete next[skuId]; return next; });
    }
  }
  const fixturePayload = useRef<ApiPayload | null>(null);

  async function loadFollowUp(nextPayload: ApiPayload, fixtureMode: boolean) {
    if (fixtureMode) {
      setFollowUp(createLogisticsFollowUpFixture(nextPayload));
      return;
    }
    const response = await fetch("/api/wms/logistics/follow-up", {
      cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "후속 처리 목록을 불러오지 못했습니다.");
    setFollowUp(asFollowUpPayload(data));
  }

  async function load(manual = false) {
    if (initialLoad.current && !manual) return;
    initialLoad.current = true;
    setBusy(true);
    setError("");
    try {
      if (isFixtureMode()) {
        setFixture(true);
        const next = fixturePayload.current || createLogisticsReceiptsFixture();
        fixturePayload.current = next;
        setPayload(next);
        await loadFollowUp(next, true);
        setMessage("");
        return;
      }
      setFixture(false);
      // 2026-10-21: 처음 열 때는 이 브라우저에 저장해 둔 마지막 목록을 바로 보여 주고, 뒤에서 최신 자료를 받아 바꾼다.
      // 최신 자료가 올 때까지는 busy라서 처리 버튼은 눌리지 않는다(지난 자료로 처리하지 않게).
      if (!manual) {
        void readLastView<unknown>("logistics-receipts-board").then(cached => {
          if (!cached) return;
          try {
            const view = asPayload(cached.data);
            setPayload(current => current || view);
            if (view.followUp) setFollowUp(current => current || view.followUp!);
            setCachedViewAt(cached.savedAt);
            setModeReady(true);
          } catch { /* 형식이 바뀐 옛 저장본 — 무시 */ }
        });
      }
      const response = await fetch("/api/wms/logistics/receipts?view=board", {
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "입고결과를 불러오지 못했습니다.");
      const next = asPayload(data);
      setPayload(next);
      setCachedViewAt("");
      void saveLastView("logistics-receipts-board", data);
      if (next.followUp) setFollowUp(next.followUp);
      else await loadFollowUp(next, false);
      setMessage(manual ? "최신 입고결과와 후속 처리 목록을 다시 불러왔습니다." : "");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "입고결과를 불러오지 못했습니다.",
      );
    } finally {
      setBusy(false);
      setModeReady(true);
    }
  }

  /** 화면을 막지 않고 뒤에서 목록만 다시 받는다(2026-10-15 — 처리완료 뒤 기다리지 않게). */
  async function quietReload() {
    if (isFixtureMode()) return;
    try {
      const response = await fetch("/api/wms/logistics/receipts?view=board", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) return;
      const next = asPayload(data);
      setPayload(next);
      if (next.followUp) setFollowUp(next.followUp);
      void saveLastView("logistics-receipts-board", data);
    } catch { /* 다음 새로고침 때 다시 받음 */ }
  }

  async function followUpAction(
    input: Record<string, unknown>,
    success: string,
  ) {
    if (!payload || !followUp) return;
    // 2026-10-15: 처리완료는 누르는 즉시 목록에서 빼고(화면을 막지 않음) 뒤에서 저장한다. 실패하면 되돌리고 알려 준다.
    const optimisticKeys = input.action === "complete" && typeof input.outputKey === "string"
      ? (followUp.proofs.find((proof) => proof.outputKey === input.outputKey)?.sourceKeys || [])
      : [];
    const background = optimisticKeys.length > 0;
    if (background) {
      setOptimisticDone((current) => new Set([...current, ...optimisticKeys]));
      setMessage("처리완료로 표시했습니다. 저장은 뒤에서 하니 다른 작업을 계속하셔도 됩니다.");
    } else setBusy(true);
    setError("");
    try {
      if (fixture) {
        const next = applyLogisticsFollowUpFixture(
          payload,
          input as Parameters<typeof applyLogisticsFollowUpFixture>[1],
        );
        setFollowUp(next);
        setMessage(
          `${success} 개발용 예시자료에만 표시했습니다. 실제 업무 변경은 없습니다.`,
        );
        return;
      }
      // 2026-10-11: 같은 화면에서 단종·거래처발주·단종확인 등을 누르면 저장소가 바뀌어, 화면을 열 때 받은
      // 확인값(token)이 낡아 "목록이 변경됐습니다"가 났다. 쿠폰·광고 모으기는 서버가 고른 줄이 지금도 후보인지
      // 다시 검사하므로, 보내기 직전에 최신 확인값을 받아 쓴다.
      let token = followUp.token;
      let expectedCollectedAt = payload.collectedAt || payload.board.collectedAt;
      // 파일 생성·처리완료도 같은 문제가 나서(화면 목록과 서버 저장본 읽는 시점 차이) 모든 후속처리에 적용한다.
      // 서버는 생성·완료 때 대상과 증빙을 다시 검사한다.
      {
        const fresh = await fetch("/api/wms/logistics/follow-up", { cache: "no-store" });
        const freshData = await fresh.json().catch(() => ({}));
        if (!fresh.ok || !freshData.token) throw new Error(freshData.error || "최신 후속 처리 목록을 확인하지 못했습니다.");
        token = freshData.token;
        expectedCollectedAt = freshData.collectedAt;
      }
      const response = await fetch("/api/wms/logistics/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input,
          token,
          expectedCollectedAt,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok)
        throw new Error(data.error || "후속 처리 저장에 실패했습니다.");
      if (data.base64 && data.outputKey && data.fileName) {
        setGeneratedDownloads((current) => ({
          ...current,
          [data.outputKey]: {
            fileName: data.fileName,
            href: `data:${downloadMime(data.fileName)};base64,${data.base64}`,
            files: toDownloadFiles(data.files),
          },
        }));
      }
      if (data.outputKey && typeof data.driveSaved === "boolean") {
        setDriveSavedFiles((current) => ({
          ...current,
          [data.outputKey]: { saved: data.driveSaved, fileName: String(data.driveFileName || data.fileName || ""), folder: String(data.driveFolder || ""), warning: String(data.driveWarning || "") },
        }));
      }
      if (data.followUp) setFollowUp(data.followUp);
      if (background) void quietReload();
      else await load(true);
      const skipped = Array.isArray(data.skippedCoupons) ? (data.skippedCoupons as Array<{ skuId: string; reason: string }>) : [];
      const autoExcluded = Array.isArray(data.autoExcluded) ? (data.autoExcluded as Array<{ skuId: string; productName: string }>) : [];
      const autoNote = autoExcluded.length
        ? ` 단종 분류된 ${autoExcluded.length}건은 자동으로 뺐습니다: ${autoExcluded.map((item) => `SKU ${item.skuId} ${item.productName}`).join(", ")}.`
        : "";
      setMessage(skipped.length
        ? `${success}${autoNote} 쿠폰이 아직 걸려 있거나 예전 쿠폰 종료일을 모르는 ${skipped.length}건은 이번 파일에서 빼고 대기목록에 남겼습니다(목록에 이유 표시).`
        : `${success}${autoNote}`);
    } catch (cause) {
      if (background) setOptimisticDone((current) => new Set([...current].filter((key) => !optimisticKeys.includes(key))));
      setError(
        cause instanceof Error
          ? `${background ? "처리완료를 저장하지 못해 목록을 되돌렸습니다. " : ""}${cause.message}`
          : "후속 처리 저장에 실패했습니다.",
      );
    } finally {
      if (!background) setBusy(false);
    }
  }

  async function advertisingDoneForDownloaded() {
    if (!adDownload?.skuIds.length) return;
    await followUpAction({ action: "clearAdvertising", skuIds: adDownload.skuIds }, `광고 등록 완료 ${adDownload.skuIds.length}개 SKU를 목록에서 지웠습니다.`);
    setAdDownload(null);
  }

  /** 2026-12-08: 광고 옵션ID 점검·광고 파일 받기. 목록/이력은 바꾸지 않고 결과만 화면에 보여 준다. */
  async function advertisingCall(action: "checkAdvertising" | "generateAdvertising") {
    if (!payload || !followUp || fixture) return;
    setBusy(true);
    setError("");
    try {
      const fresh = await fetch("/api/wms/logistics/follow-up", { cache: "no-store" });
      const freshData = await fresh.json().catch(() => ({}));
      if (!fresh.ok || !freshData.token) throw new Error(freshData.error || "최신 후속 처리 목록을 확인하지 못했습니다.");
      const response = await fetch("/api/wms/logistics/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, token: freshData.token, expectedCollectedAt: freshData.collectedAt }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "광고 옵션ID를 확인하지 못했습니다.");
      if (action === "checkAdvertising") {
        setAdCheck(data.items || []);
        const bad = (data.items || []).filter((item: { state: string }) => item.state !== "linked").length;
        setMessage(bad ? `광고 옵션ID가 연결되지 않은 SKU가 ${bad}개 있습니다. 아래 원인과 해결 방법을 확인해 주세요.` : "모든 SKU의 광고 옵션ID가 연결되어 있습니다.");
      } else {
        setAdDownload({ fileName: data.fileName, href: `data:${downloadMime(data.fileName)};base64,${data.base64}`, files: toDownloadFiles(data.files), skuIds: Array.isArray(data.advertisedSkuIds) ? data.advertisedSkuIds : [], note: `광고 대상 ${data.advertisedSkuIds?.length || 0}개 SKU${data.missingSkuIds?.length || data.conflictingSkuIds?.length ? ` · 아직 연결 안 된 ${(data.missingSkuIds?.length || 0) + (data.conflictingSkuIds?.length || 0)}개는 목록에 남아 있습니다` : ""}${data.driveSaved ? " · 구글드라이브 마케팅 폴더에 저장됨" : data.driveWarning ? ` · 드라이브 저장 실패(${data.driveWarning}) — 아래 파일을 직접 받아 주세요` : ""}` });
        setMessage("광고 등록 파일을 만들었습니다. 쿠팡에 등록한 뒤 '광고 등록 완료'를 눌러 목록에서 지워 주세요.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "광고 옵션ID를 확인하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function restoreGeneratedDownload(proof: {
    outputKey: string;
    fileName: string;
  }) {
    setBusy(true);
    setError("");
    try {
      if (fixture)
        throw new Error("개발용 예시자료에서는 파일을 다시 받지 않습니다.");
      const response = await fetch(
        `/api/wms/logistics/follow-up?outputKey=${encodeURIComponent(proof.outputKey)}`,
        { cache: "no-store", credentials: "same-origin" },
      );
      const data = await response.json();
      if (!response.ok || !data.ok || !data.base64)
        throw new Error(data.error || "생성 파일을 다시 받지 못했습니다.");
      setGeneratedDownloads((current) => ({
        ...current,
        [proof.outputKey]: {
          fileName: data.fileName || proof.fileName,
          href: `data:${downloadMime(data.fileName || proof.fileName)};base64,${data.base64}`,
          files: toDownloadFiles(data.files),
        },
      }));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "생성 파일을 다시 받지 못했습니다.",
      );
    } finally {
      setBusy(false);
    }
  }

  // 2026-10-23: 화면을 열면 뒤에서 제품DB 발주·입고 칸(누적입고·미입고·최근입고일 등)을 맞춘다. 화면은 기다리지 않는다.
  useEffect(() => { void fetch("/api/wms/product-db-tracking", { method: "POST" }).catch(() => undefined); }, []);
  useEffect(() => {
    const requestedTab = new URLSearchParams(window.location.search).get("tab");
    // 예전 '후속처리' 링크(tab=followup)는 입고결과 처리 탭으로 연다.
    if (requestedTab === "results" || requestedTab === "followup") setTab("results");
    else if (requestedTab === "pending" || requestedTab === "history") setTab(requestedTab);
    void load();
  }, []);

  // 누른 줄만 바로 처리한다: 화면 전체를 다시 불러오지 않고, 다른 줄 버튼도 잠그지 않는다.
  async function submitDecision(
    line: LogisticsReceiptBoardLine,
    decision: Decision,
  ) {
    if (!payload) return;
    setError("");
    if (fixture) {
      const next = routeLogisticsReceiptsFixtureItem(payload, line.lineKey, decision);
      fixturePayload.current = next;
      setPayload(next);
      setFollowUp(createLogisticsFollowUpFixture(next));
      setMessage("개발용 예시자료에만 후속 처리 상태를 표시했습니다. 실제 업무 변경은 없습니다.");
      return;
    }
    setRoutingKeys((current) => ({ ...current, [line.lineKey]: true }));
    try {
      const response = await fetch("/api/wms/logistics/receipts/route-item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lineKey: line.lineKey,
          decision,
          expectedCollectedAt: payload.collectedAt || payload.board.collectedAt,
          ...(decision === "marketing" ? { confirmMarketing: true } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok)
        throw new Error(data.error || "후속 처리 연결에 실패했습니다.");
      const route = (data.route || { decision, runId: "", at: new Date().toISOString(), completed: true, quantity: line.remainingQuantity ?? 0, sourceFingerprint: "" }) as LogisticsReceiptBoardLine["route"];
      setPayload((current) => current && {
        ...current,
        board: {
          ...current.board,
          lines: current.board.lines.map((item) =>
            item.lineKey === line.lineKey ? { ...item, state: "routed", route, reviewReason: "후속 처리 중" } : item,
          ),
        },
      });
      followUpStale.current = true;
      setMessage(`SKU ${line.skuId} · ${decisionLabel[decision]}(으)로 보냈습니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "후속 처리 연결에 실패했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[line.lineKey];
        return next;
      });
    }
  }

  // 단종확인·단종해제·되돌리기·단종해제 목록 비우기. 저장된 결과로 화면만 바로 바꾼다.
  /** 실수로 비운 단종·단종해제 목록을 되살린다(2026-10-20). */
  async function restoreLastClear(kind: "discontinue" | "release") {
    const batch = payload?.statusListLastCleared?.[kind];
    if (!batch || fixture) return;
    const label = kind === "release" ? "단종해제 대상" : "단종 대상";
    if (!window.confirm(`${new Date(batch.at).toLocaleString("ko-KR")}에 비운 ${label} ${batch.count}건을 목록에 되살립니다.\n\n그 전에 하나씩 '삭제'한 SKU는 그대로 지워진 상태로 둡니다.`)) return;
    const key = `restore:${kind}`;
    setRoutingKeys((current) => ({ ...current, [key]: true }));
    setError("");
    try {
      const response = await fetch("/api/wms/logistics/supply-status-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore-last-clear", kind }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "되살리지 못했습니다.");
      await quietReload();
      setMessage(`${label} 목록을 되살렸습니다. 이미 쿠팡에서 정상으로 바뀐 SKU는 목록에 나오지 않습니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "되살리지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  /** 단종해제 대상에 SKU 직접 추가(2026-10-22) — 붙여넣은 SKU ID를 넣고, 목록에 안 뜬 SKU는 이유를 알려 준다. */
  async function addReleaseSkus() {
    if (fixture) return;
    const skuIds = [...new Set(releaseInput.split(/[^0-9]+/).filter((id) => id.length >= 5 && id.length <= 20))];
    if (!skuIds.length) { setError("SKU ID(숫자)를 한 줄에 하나씩 넣어 주세요."); return; }
    const key = "supply:add-release";
    setRoutingKeys((current) => ({ ...current, [key]: true }));
    setError("");
    try {
      const response = await fetch("/api/wms/logistics/supply-status-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add-release", skuIds }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "추가하지 못했습니다.");
      // 서버가 제품DB 기준으로 다시 계산한 목록을 받아, 빠진 SKU의 이유를 알려 준다.
      const reload = await fetch("/api/wms/logistics/receipts?view=board", { cache: "no-store" });
      const reloadData = await reload.json();
      if (!reload.ok) throw new Error("추가는 했지만 목록을 다시 불러오지 못했습니다. 새로고침해 주세요.");
      const next = asPayload(reloadData);
      setPayload(next);
      if (next.followUp) setFollowUp(next.followUp);
      void saveLastView("logistics-receipts-board", reloadData);
      followUpStale.current = true;
      const shown = new Set((next.statusLists?.release || []).map((row) => row.skuId));
      const reregistered = new Set(next.statusLists?.reregisteredExcluded || []);
      const added = skuIds.filter((id) => shown.has(id));
      const asRereg = skuIds.filter((id) => !shown.has(id) && reregistered.has(id));
      const asNormal = skuIds.filter((id) => !shown.has(id) && !reregistered.has(id));
      setReleaseInput([...asRereg, ...asNormal].join("\n"));
      const notes = [
        added.length ? `${added.length}개를 단종해제 대상에 넣었습니다.` : "",
        asRereg.length ? `재등록 대상(실적저조SKU·그 외 재등록SKU·판매중지SKU 탭·교체이력·재등록구분)이라 해제가 아니라 신규 재등록할 SKU: ${asRereg.join(", ")}` : "",
        asNormal.length ? `발주가능상태가 이미 정상이라 해제할 필요가 없는 SKU: ${asNormal.join(", ")}` : "",
      ].filter(Boolean);
      if (added.length) setMessage(notes.join(" "));
      else setError(notes.join(" "));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "추가하지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  /** 2026-10-29: 쿠팡 최신 공급상태 파일의 발주가능상태를 직접 눌러 확인한다(시트에 반영이 안 된 SKU도 쿠팡 값으로 보임). 열 때마다 읽지 않는다. */
  async function checkLatestOrderable() {
    if (fixture) return;
    const key = "supply:latest-orderable";
    setRoutingKeys((current) => ({ ...current, [key]: true }));
    setError("");
    try {
      const response = await fetch("/api/wms/supply-status/audit", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "쿠팡 최신 공급상태를 읽지 못했습니다.");
      if (data.fileFound === false || !data.latestOrderable) throw new Error("상품공급상태 최신 파일을 찾지 못했습니다. 작업센터에서 파일이 올라와 있는지 확인해 주세요.");
      setLatestOrderable({ orderable: data.latestOrderable, fileMtime: data.fileMtime });
      setMessage(`쿠팡 최신 공급상태 파일(${new Date(data.fileMtime).toLocaleString("ko-KR")})로 발주상태를 다시 확인했습니다. 정상으로 바뀐 줄은 ✓로 표시됩니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "쿠팡 최신 공급상태를 읽지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  async function supplyCheck(action: "discontinued" | "release" | "undo" | "clear-release" | "clear-list" | "clear-one" | "clear-many" | "mark-requested", skuId = "", productName = "", list?: { kind: "discontinue" | "release"; keys: string[]; skuIds?: string[] }) {
    if (fixture) return false;
    setError("");
    const key = `supply:${skuId || (list ? `${action}:${list.kind}` : action)}`;
    let ok = false;
    setRoutingKeys((current) => ({ ...current, [key]: true }));
    try {
      const response = await fetch("/api/wms/logistics/supply-status-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, skuId, productName, ...(list || {}) }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "저장하지 못했습니다.");
      ok = true;
      setPayload((current) => current && {
        ...current,
        supplyStatusChecks: data.supplyStatusChecks,
        statusListRequested: data.statusListRequested || current.statusListRequested,
        // 신청완료 표시는 목록을 그대로 두고 색만 바꾼다.
        statusLists: current.statusLists && list && action !== "mark-requested" ? {
          ...current.statusLists,
          [list.kind]: current.statusLists[list.kind].filter((row) => !list.keys.includes(row.key)),
          // 2026-10-29: 비운 단종 줄(옛 탭 출처)은 쿠팡이 처리할 때까지 '신청 완료 · 쿠팡 처리 대기' 칸으로 옮긴다(서버 계산과 같은 규칙).
          ...(list.kind === "discontinue" ? {
            discontinuePending: [
              ...(current.statusLists.discontinuePending || []).filter((row) => !list.keys.includes(row.key)),
              ...current.statusLists.discontinue
                .filter((row) => list.keys.includes(row.key) && DISCONTINUE_OLD_TAB_REASONS.includes(row.reason))
                .map((row) => ({ ...row, clearedAt: new Date().toISOString() })),
            ],
          } : {}),
        } : current.statusLists,
      });
      followUpStale.current = true;
      setMessage(
        action === "discontinued" ? `SKU ${skuId} 단종 확인했습니다.`
        : action === "release" ? `SKU ${skuId}를 단종해제 대상에 넣었습니다.`
        : action === "undo" ? `SKU ${skuId} 확인을 되돌렸습니다.`
        : action === "clear-one" ? `SKU ${skuId}를 단종해제 대상에서 지웠습니다.`
        : action === "clear-many" ? `정상으로 바뀐 ${list?.keys.length || 0}개를 단종해제 대상에서 지웠습니다. 잘못 지웠으면 아래 '되살리기'를 누르세요.`
        : action === "mark-requested" ? `단종해제 신청완료로 표시했습니다(${list?.skuIds?.length || 0}개). 쿠팡에서 정상으로 바뀐 것을 확인하면 줄마다 '빼기'를 누르세요.`
        : list?.kind === "discontinue" ? "단종 대상 목록을 비웠습니다."
        : "단종해제 대상 목록을 비웠습니다.",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
    return ok;
  }
  // 미납분을 새로 발주하지 않고 이미 보낸 거래처 발주로 처리(되돌리기 가능)
  async function coverByVendorOrder(line: LogisticsReceiptBoardLine, action: "cover" | "undo") {
    if (fixture || !payload) return;
    setError("");
    const order = payload.openVendorOrders?.[line.skuId];
    setRoutingKeys((current) => ({ ...current, [line.lineKey]: true }));
    try {
      const response = await fetch("/api/wms/logistics/cover-by-vendor-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, lineKey: line.lineKey, skuId: line.skuId, productName: line.productName, shipmentNumber: line.shipmentNumber,
          quantity: line.remainingQuantity ?? 0, vendors: order?.vendors || [], sentOn: order?.sentOn || "" }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "저장하지 못했습니다.");
      setPayload((current) => current && { ...current, coveredByVendorOrder: data.coveredByVendorOrder });
      followUpStale.current = true;
      setMessage(action === "cover" ? `SKU ${line.skuId} · 기존 거래처 발주로 처리했습니다.` : `SKU ${line.skuId} · 미납 목록으로 되돌렸습니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[line.lineKey];
        return next;
      });
    }
  }
  // 2026-10-21: 미납 SKU 리스트는 '재발주요청 제외'만 고르고, 나머지는 파일 생성 때 한꺼번에 재발주요청으로 보낸다.
  /** 쿠폰·광고 제외 이력에서 줄 지우기(2026-10-21). 쿠폰·광고에서 빠진 상태는 그대로 두고 이력 목록에서만 숨긴다. */
  async function dismissExclusionHistory(lineKey: string) {
    if (fixture) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/wms/logistics/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismissExclusion", lineKeys: [lineKey] }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "삭제하지 못했습니다.");
      setFollowUp((current) => current && { ...current, exclusionHistory: current.exclusionHistory.filter((item) => item.lineKey !== lineKey) } as typeof current);
      setMessage("제외 이력에서 삭제했습니다.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "삭제하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  /** 쿠폰 겹침 상품 '포함'(2026-10-21): 확인기록만 바로 저장하고 화면의 빠짐 표시를 지운다. 목록 전체를 다시 계산하지 않는다. */
  async function includeBlockedCoupons(skuIds: string[]) {
    if (fixture || !skuIds.length) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/wms/logistics/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "includeBlockedCoupon", skuIds }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "포함하지 못했습니다.");
      const included = new Set(skuIds);
      setFollowUp((current) => current && {
        ...current,
        queues: { ...current.queues, marketing: current.queues.marketing.map((line) => included.has(line.skuId) ? { ...line, couponNote: undefined } : line) },
      } as typeof current);
      setMessage(`${skuIds.length === 1 ? `SKU ${skuIds[0]}` : `${skuIds.length}개`} · 다음 쿠폰·광고 파일 생성 때 포함합니다. 파일을 다시 생성해 주세요.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "포함하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  /** 거래처발주·단종·기존 발주 처리한 미납 줄을 재발주요청으로 바꾼다(2026-10-21). */
  async function moveToReorder(line: LogisticsReceiptBoardLine, status: string) {
    if (fixture || !payload) return;
    if (!window.confirm(`SKU ${line.skuId}는 지금 '${status}' 상태예요. 재발주요청으로 바꿀까요?`)) return;
    setError("");
    setRoutingKeys((current) => ({ ...current, [line.lineKey]: true }));
    try {
      const response = await fetch("/api/wms/logistics/receipts/reroute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineKey: line.lineKey, expectedCollectedAt: payload.collectedAt || payload.board.collectedAt }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "재발주요청으로 바꾸지 못했습니다.");
      followUpStale.current = true;
      await load(true);
      setMessage(`SKU ${line.skuId} · 재발주요청으로 바꿨습니다.${data.note ? ` ${data.note}` : ""}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "재발주요청으로 바꾸지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[line.lineKey];
        return next;
      });
    }
  }
  /** 2026-12-15: '마감 기록 입고 0건' 줄 하나를 재발주요청 목록에 넣는다. 파일은 아래 '재발주요청' 작업에서 다른 줄과 함께 만든다. */
  async function reorderZeroReceived(line: LogisticsReceiptBoardLine) {
    if (fixture || !payload) return;
    if (!window.confirm(`SKU ${line.skuId}는 쿠팡 마감 기록에 입고 0건이고, 입고상세내역에도 입고가 없어요.\n미납 ${line.remainingQuantity ?? 0}개를 재발주요청 목록에 넣을까요?`)) return;
    setError("");
    setRoutingKeys((current) => ({ ...current, [line.lineKey]: true }));
    try {
      const response = await fetch("/api/wms/logistics/receipts/route-item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineKey: line.lineKey, decision: "reorder", expectedCollectedAt: payload.collectedAt || payload.board.collectedAt }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "재발주요청 목록에 넣지 못했습니다.");
      const route = (data.route || { decision: "reorder", runId: "", at: new Date().toISOString(), completed: true, quantity: line.remainingQuantity ?? 0, sourceFingerprint: "" }) as LogisticsReceiptBoardLine["route"];
      setPayload((current) => current && {
        ...current,
        board: { ...current.board, lines: current.board.lines.map((item) => item.lineKey === line.lineKey ? { ...item, state: "routed", route, reviewReason: "후속 처리 중" } : item) },
      });
      followUpStale.current = true;
      setMessage(`SKU ${line.skuId} · 재발주요청 목록에 넣었습니다. '재발주요청' 파일을 만들 때 함께 들어갑니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "재발주요청 목록에 넣지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[line.lineKey];
        return next;
      });
    }
  }
  async function toggleReorderExclusion(line: LogisticsReceiptBoardLine, action: "exclude" | "undo") {
    if (fixture || !payload) return;
    setError("");
    setRoutingKeys((current) => ({ ...current, [line.lineKey]: true }));
    try {
      const response = await fetch("/api/wms/logistics/reorder-exclusion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, lineKey: line.lineKey, skuId: line.skuId, productName: line.productName, shipmentNumber: line.shipmentNumber, quantity: line.remainingQuantity ?? 0 }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "저장하지 못했습니다.");
      setPayload((current) => current && { ...current, reorderExcluded: data.reorderExcluded });
      const routed = Boolean(line.route || payload.coveredByVendorOrder?.[line.lineKey]);
      setMessage(action === "exclude" ? `SKU ${line.skuId} · ${routed ? "미납 목록에서 삭제했습니다." : "재발주요청에서 제외했습니다."}` : `SKU ${line.skuId} · ${routed ? "삭제를 되돌렸습니다." : "제외를 취소했습니다."}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next[line.lineKey];
        return next;
      });
    }
  }
  /** 제외하지 않은 미납 줄을 모두 재발주요청으로 보낸 뒤 재발주요청 파일을 만든다. */
  async function sendReorderAndGenerate(targets: LogisticsReceiptBoardLine[]) {
    if (!payload) return;
    if (fixture) {
      for (const line of targets) await submitDecision(line, "reorder");
      return;
    }
    setBusy(true);
    setError("");
    const failed: string[] = [];
    try {
      for (const [index, line] of targets.entries()) {
        setMessage(`재발주요청으로 보내는 중… ${index + 1}/${targets.length}`);
        try {
          const response = await fetch("/api/wms/logistics/receipts/route-item", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lineKey: line.lineKey, decision: "reorder", expectedCollectedAt: payload.collectedAt || payload.board.collectedAt }),
          });
          const data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error || "보내지 못했습니다.");
          const route = (data.route || { decision: "reorder", runId: "", at: new Date().toISOString(), completed: true, quantity: line.remainingQuantity ?? 0, sourceFingerprint: "" }) as LogisticsReceiptBoardLine["route"];
          setPayload((current) => current && {
            ...current,
            board: { ...current.board, lines: current.board.lines.map((item) => item.lineKey === line.lineKey ? { ...item, state: "routed", route, reviewReason: "후속 처리 중" } : item) },
          });
        } catch (cause) {
          failed.push(`SKU ${line.skuId}: ${cause instanceof Error ? cause.message : "보내지 못했습니다."}`);
        }
      }
    } finally {
      setBusy(false);
    }
    followUpStale.current = true;
    if (failed.length) {
      setError(`재발주요청으로 못 보낸 상품 ${failed.length}건 — ${failed.join(" / ")}`);
      if (failed.length === targets.length) return;
    }
    await followUpAction({ action: "generate", kind: "reorder" }, "미납분 재발주요청 파일을 생성했습니다.");
  }
  const openOrderNote = (skuId: string) => {
    const order = payload?.openVendorOrders?.[skuId];
    if (!order) return null;
    const sent = order.sentOn ? `${Number(order.sentOn.slice(5, 7))}/${Number(order.sentOn.slice(8, 10))} 발주` : "발주";
    return (
      <span className={styles.openOrder}>
        거래처 발주중 {order.quantity}개 · {order.delayed ? "입고지연" : "입고대기"} · {sent}
        {order.vendors.length ? ` · ${order.vendors.join(", ")}` : ""}
      </span>
    );
  };
  // 단종해제 대상 SKU 엑셀 파일(SKU ID·상품명) — 누를 때만 만든다.
  async function downloadReleaseFile(scope: "fresh" | "all") {
    setError("");
    setRoutingKeys((current) => ({ ...current, "release-file": true }));
    try {
      const response = await fetch("/api/wms/logistics/status-list-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "엑셀 파일을 만들지 못했습니다.");
      // 2026-11-06: 단종해제 폴더에 저장됐으면 따로 내려받지 않는다. 저장에 실패했을 때만 내려받는다.
      if (!data.driveSaved) {
        const link = document.createElement("a");
        link.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${data.base64}`;
        link.download = data.fileName;
        document.body.append(link);
        link.click();
        link.remove();
      }
      const label = `단종해제 대상 엑셀(${scope === "fresh" ? "신청 전" : "전체"} ${data.count}건)`;
      setMessage(data.driveSaved
        ? `저장완료 · ${(data.driveFileNames || []).join(", ")} (${data.driveFolder}) · ${label}`
        : `${label}을 만들었습니다. 저장하지 못해 내려받았습니다. ${data.driveWarning || ""}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "엑셀 파일을 만들지 못했습니다.");
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next["release-file"];
        return next;
      });
    }
  }
  // 2026-12-31: 체크한 SKU를 noidb@naver.com에서 쿠팡 담당자에게 보낸다(확인 창에서 '보내기'를 눌렀을 때만).
  async function sendReleaseMail(skuIds: string[]) {
    if (fixture || !skuIds.length) return;
    setReleaseMailResult(null);
    setRoutingKeys((current) => ({ ...current, "release-mail": true }));
    try {
      const response = await fetch("/api/wms/logistics/release-mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "메일을 보내지 못했습니다.");
      setPayload((current) => current && { ...current, statusListRequested: data.statusListRequested || current.statusListRequested });
      setReleasePick({});
      setReleaseMailOpen(false);
      setReleaseMailResult({ ok: true, text: `✅ ${data.count}건 메일을 보냈어요. noidb@naver.com 받은메일함에도 사본이 와요.` });
    } catch (cause) {
      setReleaseMailResult({ ok: false, text: `❌ ${cause instanceof Error ? cause.message : "메일을 보내지 못했습니다."}` });
    } finally {
      setRoutingKeys((current) => {
        const next = { ...current };
        delete next["release-mail"];
        return next;
      });
    }
  }
  const supplyButtons = (skuId: string, productName: string) => (
    <div className={styles.decisionRow}>
      <button
        type="button"
        className={`softBeigeButton ${styles.decisionButton}`}
        disabled={routingKeys[`supply:${skuId}`]}
        onClick={() => void supplyCheck("discontinued", skuId, productName)}
      >
        단종확인
      </button>
      <button
        type="button"
        className={`softSageButton ${styles.decisionButton}`}
        disabled={routingKeys[`supply:${skuId}`]}
        onClick={() => void supplyCheck("release", skuId, productName)}
      >
        단종해제
      </button>
    </div>
  );

  // 분류 후 후속처리·처리이력 탭을 열 때만 최신 목록을 한 번 불러온다.
  function openTab(value: Tab) {
    setTab(value);
    if (value !== "pending" && followUpStale.current) {
      followUpStale.current = false;
      void load(true);
    }
  }

  const lines = payload?.board.lines || [];
  const lineByKey = new Map(lines.map((line) => [line.lineKey, line]));
  const lineBySku = new Map(lines.map((line) => [line.skuId, line]));
  // 2026-10-11: 추가 발주가 나온(초도가 이미 팔린) 마케팅 후보는 기본으로 체크를 뺀다. 사용자가 직접 바꾸면 그 값을 따른다.
  const laterOrders = payload?.laterOrders || {};
  // 2026-11-02: 이미 처리됐다가 재수집으로 수량이 바뀐 줄(review)은 쿠폰·광고로 다시 보낼 수 없다 → 체크할 수 없고 목록 비우기 때 제외로만 빠진다.
  const isMarketingReview = (lineKey: string) => lineByKey.get(lineKey)?.state === "review";
  const isMarketingChecked = (lineKey: string) => !isMarketingReview(lineKey) && (marketingSelected[lineKey] ?? !laterOrders[lineKey]);
  const supplyChecks = payload?.supplyStatusChecks || {};
  // 공급상태가 정상이 아니어서 검토로 빠진 줄(단종확인·단종해제 대상)
  const isSupplyReview = (line: LogisticsReceiptBoardLine) =>
    line.state === "review" && (line.reviewReason || "").startsWith("공급상태");
  const covered = payload?.coveredByVendorOrder || {};
  // 2026-12-15: 쉽먼트 마감 기록에 입고 0건으로 찍혀 '확인 필요'로 멈춘 미납 줄(서버 logistics-receipts.ts 문구와 같게)
  const isZeroReceivedLine = (line: LogisticsReceiptBoardLine) =>
    line.state === "review" && (line.reviewReason || "").startsWith("마감 기록의 입고 수량이 0건");
  const supplyDecided = (line: LogisticsReceiptBoardLine) =>
    (isSupplyReview(line) && Boolean(supplyChecks[line.skuId])) || Boolean(covered[line.lineKey]);
  const shortageLines = lines.filter(
    (line) =>
      !supplyDecided(line) &&
      line.kind === "shortage" &&
      (line.state === "ready" || line.state === "review") &&
      (line.remainingQuantity ?? 0) > 0,
  );
  const shortageReviewLines = lines.filter(
    (line) =>
      !supplyDecided(line) &&
      line.kind === "shortage" &&
      line.state === "review" &&
      (line.remainingQuantity ?? 0) <= 0,
  );
  const rawMarketingLines = lines.filter(
    (line) =>
      line.kind === "marketing" &&
      (line.state === "ready" || line.state === "review"),
  );
  const followUpData = followUp as FollowUpPayload | FixtureFollowUp | null;
  const marketingLines =
    payload && followUpData && fixture
      ? fixtureMarketingCandidates(payload, followUpData as FixtureFollowUp)
      : rawMarketingLines.filter(
          (line) =>
            !skuExcludedNow[line.skuId] &&
            !followUpData?.queues.marketing.some(
              (item) => item.lineKey === line.lineKey,
            ) &&
            !followUpData?.exclusionHistory.some(
              (item) => item.lineKey === line.lineKey && !item.restoredAt,
            ) &&
            !followUpData?.proofs.some((proof) =>
              proof.sourceKeys.includes(line.lineKey),
            ),
        );
  const pendingShipmentNumbers = new Set(
    lines
      .filter((line) => line.state === "pending" || line.state === "unknown")
      .map((line) => line.shipmentNumber),
  );
  const reorderExcluded = payload?.reorderExcluded || {};
  const missStatusOf = (line: LogisticsReceiptBoardLine): string => {
    if (line.route) return line.route.decision === "reorder" ? "재발주요청 보냄" : `${decisionLabel[line.route.decision]}(으)로 보냄`;
    if (covered[line.lineKey]) return "기존 거래처 발주로 처리";
    if (isSupplyReview(line) && supplyChecks[line.skuId]) return supplyChecks[line.skuId].decision === "release" ? "단종해제 승인 대기" : "단종확인함";
    if (reorderExcluded[line.lineKey]) return "재발주요청 제외함";
    if (line.state === "ready") return "처리 전";
    return line.reviewReason || "확인 필요";
  };
  // 2026-10-21 사용자 요청: 지금까지 가져온 모든 쉽먼트에서 아직 미납분 재발주요청으로 보내지 않은 미납 줄을 다 보여 준다.
  // 거래처발주·단종·기존 발주 처리·단종확인·직접 제외한 줄도 다시 검토할 수 있게 상태와 함께 남긴다.
  const missRank = (line: LogisticsReceiptBoardLine) => {
    const status = missStatusOf(line);
    return status === "처리 전" ? 0 : status === "재발주요청 제외함" ? 2 : 1;
  };
  // 지금 발주가능상태(제품DB 기준). 정상이 아니면 쿠팡에 재발주요청을 할 수 없다.
  const currentOrderStatus = (skuId: string) => payload?.orderStatuses?.[skuId] || "";
  // 2026-10-29: 단종해제를 눌러 둔 SKU가 정상으로 바뀌었으면 '정상 전환됨' 표시를 붙인다(새로고침 때 제품DB 발주가능상태 기준).
  const releasedToNormal = (skuId: string) => supplyChecks[skuId]?.decision === "release" && currentOrderStatus(skuId) === "정상";
  // 2026-10-21 사용자 요청: 단종확인한 SKU, 그리고 거래처발주·기존 발주로 처리한 뒤 이미 단종된(발주가능상태가 정상이 아니고 단종해제를 고르지 않은) SKU는 목록에서 뺀다.
  // 단종해제를 고른 SKU는 '단종해제 승인 대기'로 남기고, 쿠팡이 정상으로 바꾸면 자동으로 '처리 전'이 되어 재발주요청 대상이 된다.
  const hiddenAsDiscontinued = (line: LogisticsReceiptBoardLine) => {
    if (supplyChecks[line.skuId]?.decision === "discontinued") return true;
    // 거래처발주·기존 발주로 처리한 줄을 '삭제'했으면 목록에서 뺀다(최종 단종 답변을 받고 단종 처리한 것 등).
    if ((line.route || covered[line.lineKey]) && reorderExcluded[line.lineKey]) return true;
    const status = currentOrderStatus(line.skuId);
    return Boolean((line.route || covered[line.lineKey]) && status && status !== "정상" && supplyChecks[line.skuId]?.decision !== "release");
  };
  const resultLines = lines
    .filter((line) => line.kind === "shortage" && Boolean(line.skuId) && (line.remainingQuantity ?? 0) > 0 && line.route?.decision !== "reorder" && line.route?.decision !== "marketing" && !hiddenAsDiscontinued(line))
    .sort((left, right) => missRank(left) - missRank(right)
      || (right.target.expectedDate || "").localeCompare(left.target.expectedDate || "")
      || left.shipmentNumber.localeCompare(right.shipmentNumber) || left.skuId.localeCompare(right.skuId));
  // 2026-11-06: 이미 처리한 줄(제외·거래처발주·기존 발주·단종)은 기본 목록에서 빼고 맨 아래 접힌 '처리한 SKU' 칸으로 보낸다.
  const isHandledLine = (line: LogisticsReceiptBoardLine) =>
    isHandledMissStatus(missStatusOf(line), supplyChecks[line.skuId]?.decision === "release" && currentOrderStatus(line.skuId) !== "정상");
  const openResultLines = resultLines.filter((line) => !isHandledLine(line));
  const handledResultLines = resultLines.filter(isHandledLine);
  const routedLines = lines.filter((line) => line.state === "routed");
  // 파일 생성 때 재발주요청으로 함께 보낼 미납 줄(처리 전인 것만 — 제외·거래처발주·단종·기존 발주 처리한 줄은 넣지 않음)
  const reorderReadyLines = resultLines.filter((line) => missStatusOf(line) === "처리 전");
  const reorderExcludedCount = resultLines.filter((line) => reorderExcluded[line.lineKey]).length;
  // 전체 미납 보기: 예전 쉽먼트까지 미납이 있었던 모든 줄(이미 보낸 줄 포함)을 입고예정일 최신순으로.
  const allMissLines = lines
    .filter((line) => line.kind === "shortage" && Boolean(line.skuId) && ((line.remainingQuantity ?? 0) > 0 || Boolean(line.route)))
    .sort((a, b) => (b.target.expectedDate || "").localeCompare(a.target.expectedDate || "") || a.shipmentNumber.localeCompare(b.shipmentNumber) || a.skuId.localeCompare(b.skuId));
  const allMissTodoCount = allMissLines.filter((line) => missStatusOf(line) === "처리 전").length;
  const unavailableShown = (payload?.board.unavailableSkus || []).filter((item) => !supplyChecks[item.skuId]);
  // 단종해제 대상: 서버가 제품DB·메모·화면 선택을 합친 목록. 화면에서 방금 누른 SKU도 바로 보이게 더한다.
  const serverRelease = payload?.statusLists?.release || [];
  const releaseList: StatusListRow[] = [
    ...serverRelease,
    ...Object.entries(supplyChecks)
      .filter(([skuId, check]) => check.decision === "release" && !check.releasedListClearedAt && !serverRelease.some((row) => row.skuId === skuId))
      .map(([skuId, check]) => ({ skuId, productName: check.productName, currentStatus: "", orderableStatus: "", reason: check.manual ? "직접 추가" : "입고결과", key: skuId })),
  ].sort((a, b) => a.skuId.localeCompare(b.skuId));
  const discontinueList: StatusListRow[] = payload?.statusLists?.discontinue || [];
  type FollowUpKind = "marketing" | "discontinue" | "reorder";
  const followUpQueueOf = (kind: FollowUpKind) => (followUpData?.queues[kind] || []).filter((item) => !optimisticDone.has(item.lineKey));
  const followUpProofOf = (kind: FollowUpKind) => {
    const completedSourceKeys = new Set(
      (followUpData?.proofs || [])
        .filter((proof) => String(proof.kind) === kind && Boolean(proof.completedAt))
        .flatMap((proof) => proof.sourceKeys),
    );
    return [...(followUpData?.proofs || [])]
      .filter(
        (proof) =>
          String(proof.kind) === kind &&
          !proof.completedAt &&
          !proof.sourceKeys.every((sourceKey) => optimisticDone.has(sourceKey)) &&
          !proof.sourceKeys.every((sourceKey) => completedSourceKeys.has(sourceKey)),
      )
      .sort((left, right) => right.at.localeCompare(left.at))[0];
  };
  const productDbBadge = (skuId: string) => {
    const badges = payload?.productDbStatuses?.[skuId];
    return badges?.length ? <>{badges.map((badge) => <span key={badge} className={styles.productDbBadge}>{badge}</span>)}</> : null;
  };
  // 상품 사진(작은 썸네일)과 상품명. 제품링크가 있으면 상품명을 눌러 새 창으로 연다.
  const productThumb = (skuId: string) => {
    const imageUrl = payload?.productDbLooks?.[skuId]?.imageUrl;
    return imageUrl ? <ThumbImage src={imageUrl} className={styles.thumb} emptyClassName={styles.thumbEmpty} /> : <span className={styles.thumbEmpty}>사진 없음</span>;
  };
  const productTitle = (skuId: string, name: string) => {
    const link = payload?.productDbLooks?.[skuId]?.productLink;
    return link ? <a className={styles.productLink} href={link} target="_blank" rel="noreferrer">{name}</a> : name;
  };
  // 쉽먼트·발주번호·입고예정일을 한 칸에 위아래로
  const shipInfo = (shipmentNumber: string, purchaseOrderNumber: string, expectedDate: string) => (
    <>
      <span>쉽먼트 {shipmentNumber}</span>
      <span>발주 {purchaseOrderNumber || "-"}</span>
      <span>입고예정 {expectedDate ? expectedDate.slice(5).replace("-", "/") : "-"}</span>
    </>
  );
  const resultColumns = (
    <colgroup>
      <col className={styles.colInfo} />
      <col />
      <col className={styles.colNum} />
      <col className={styles.colNum} />
      <col className={styles.colNum} />
      <col className={styles.colDecision} />
    </colgroup>
  );
  const resultHead = (
    <thead>
      <tr>
        <th>쉽먼트 정보</th>
        <th>상품명</th>
        <th>납품</th>
        <th>입고</th>
        <th>미납</th>
        <th className={styles.decisionCell}>후속 처리</th>
      </tr>
    </thead>
  );
  // 2026-11-06: 제품DB에 단종으로 적힌 SKU는 '제외' 대신 단종으로 넘긴다(목록에서 완전히 빠짐).
  const discontinueButton = (line: LogisticsReceiptBoardLine, busyLine: boolean) => {
    const action = discontinueActionFor(payload?.productDbStatuses?.[line.skuId], currentOrderStatus(line.skuId));
    if (!action) return null;
    return action === "send" ? (
      <button className={`softSageButton ${styles.decisionButton}`} disabled={busyLine}
        onClick={() => { if (window.confirm(`SKU ${line.skuId}를 단종으로 보낼까요?\n단종 대상 목록에서 신청 엑셀·공문을 만들 수 있어요.`)) void submitDecision(line, "discontinue"); }}>
        단종으로 보내기
      </button>
    ) : (
      <button className={`softSageButton ${styles.decisionButton}`} disabled={busyLine}
        onClick={() => { if (window.confirm(`SKU ${line.skuId}는 이미 단종이에요. 이 목록에서 뺄까요?\n(단종확인으로 기록되고, 단종신청 대상에는 넣지 않아요.)`)) void supplyCheck("discontinued", line.skuId, line.productName); }}>
        단종확인
      </button>
    );
  };
  // 2026-11-16: 단종해제 승인 대기로 남은 줄이 사실은 이미 단종이면, 단종확인으로 바꿔 목록에서 뺀다(단종신청 서류는 만들지 않음).
  const releasePendingDiscontinueButton = (line: LogisticsReceiptBoardLine, busyLine: boolean) => (
    <div style={{ gridColumn: "span 2", display: "grid", gridTemplateColumns: "1fr", gap: "8px" }}>
      <button className={`softSageButton ${styles.decisionButton}`} disabled={busyLine}
        onClick={() => { if (window.confirm(`SKU ${line.skuId}는 이미 단종이라 해제 대상이 아니에요. 이 목록에서 뺄까요?\n(단종확인으로 기록되고, 단종신청·단종해제 대상에는 넣지 않아요.)`)) void supplyCheck("discontinued", line.skuId, line.productName); }}>
        단종확인
      </button>
    </div>
  );
  const renderResultRow = (line: LogisticsReceiptBoardLine) => (
    <tr key={line.lineKey}>
      <td className={styles.shipInfo}>{shipInfo(line.shipmentNumber, line.purchaseOrderNumber, line.target.expectedDate)}</td>
      <td className={styles.product}>
        <div className={styles.productRow}>
          {productThumb(line.skuId)}
          <div>
            <strong>{productDbBadge(line.skuId)}{productTitle(line.skuId, line.productName || "상품명 없음")}</strong>
            <span className={styles.meta}>SKU {line.skuId}</span>
            {line.kind === "shortage" && openOrderNote(line.skuId)}
          </div>
        </div>
      </td>
      <td>{line.deliveredQuantity ?? "-"}</td>
      <td>{line.receivedQuantity ?? "-"}</td>
      <td className={styles.shortageQty}>
        {line.remainingQuantity ??
          (typeof line.deliveredQuantity === "number" &&
          typeof line.receivedQuantity === "number"
            ? Math.max(0, line.deliveredQuantity - line.receivedQuantity)
            : "-")}
      </td>
      <td className={styles.decisionCell}>
        {(() => {
          // 2026-10-21: 재발주요청으로 안 보낸 미납 줄은 지금 상태를 보여 주고, 다시 고를 수 있게 한다.
          const status = missStatusOf(line);
          const busyLine = busy || routingKeys[line.lineKey];
          if (status === "처리 전") return (
            <div className={styles.decisionRow}>
              {releasedToNormal(line.skuId) && <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>정상 전환됨 · 재발주요청 가능</span>}
              {(() => {
                const discontinue = discontinueButton(line, Boolean(busyLine));
                return (
                  <div style={{ gridColumn: "span 2", display: "grid", gridTemplateColumns: discontinue ? "1fr 1fr" : "1fr", gap: "8px" }}>
                    <button className={`softBeigeButton ${styles.decisionButton}`} disabled={busyLine} onClick={() => void toggleReorderExclusion(line, "exclude")}>
                      재발주요청 제외
                    </button>
                    {discontinue}
                  </div>
                );
              })()}
            </div>
          );
          if (status === "재발주요청 제외함") return (
            <div className={styles.decisionRow}>
              <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>재발주요청 제외함</span>
              {(() => {
                const discontinue = discontinueButton(line, Boolean(busyLine));
                return (
                  <div style={{ gridColumn: "span 2", display: "grid", gridTemplateColumns: discontinue ? "1fr 1fr" : "1fr", gap: "8px" }}>
                    <button className={`softApricotButton ${styles.decisionButton}`} disabled={busyLine} onClick={() => void toggleReorderExclusion(line, "undo")}>
                      제외 취소
                    </button>
                    {discontinue}
                  </div>
                );
              })()}
            </div>
          );
          // 거래처발주·단종으로 보냈거나 기존 발주로 처리한 줄 → 재발주요청으로 바꿀 수 있다(단종신청 파일을 만든 뒤면 서버가 막고 이유를 알려 줌).
          if (((line.route && line.route.decision !== "reorder") || covered[line.lineKey]) && supplyChecks[line.skuId]?.decision === "release" && currentOrderStatus(line.skuId) !== "정상") return (
            <div className={styles.decisionRow}>
              <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>{status} · 단종해제 승인 대기</span>
              {releasePendingDiscontinueButton(line, Boolean(busyLine))}
            </div>
          );
          if ((line.route && line.route.decision !== "reorder") || covered[line.lineKey]) return (
            <div className={styles.decisionRow}>
              <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>{status}{releasedToNormal(line.skuId) ? " · 정상 전환됨" : ""}</span>
              {/* 2026-10-21: 두 버튼을 같은 크기로 한 줄에 */}
              <div style={{ gridColumn: "span 2", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <button className={`softSageButton ${styles.decisionButton}`} disabled={busyLine} onClick={() => void moveToReorder(line, status)}>
                  재발주요청
                </button>
                {/* 2026-10-21: 거래처에 발주했지만 최종 단종 답변을 받아 단종 처리한 줄 등 — 이 목록에서만 뺀다(거래처 발주 기록은 그대로). */}
                <button className={`softBeigeButton ${styles.decisionButton}`} disabled={busyLine} onClick={() => { if (window.confirm(`SKU ${line.skuId}를 이 목록에서 삭제할까요? 거래처 발주 기록은 그대로 남고, '모든 쉽먼트 미납 전체'에서 되돌릴 수 있어요.`)) void toggleReorderExclusion(line, "exclude"); }}>
                  삭제
                </button>
              </div>
            </div>
          );
          // 2026-12-15 사용자 요청: '마감 기록의 입고 수량이 0건' 줄도 바로 재발주요청·제외를 고를 수 있게 한다.
          // (입고상세내역 엑셀로 입고가 확인되면 이 줄은 자동으로 빠지므로, 남아 있으면 진짜 미입고일 가능성이 크다)
          if (!line.route && !covered[line.lineKey] && isZeroReceivedLine(line)) return (
            <div className={styles.decisionRow}>
              <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>마감 기록 입고 0건 · 입고상세내역에도 입고 없음</span>
              <div style={{ gridColumn: "span 2", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <button className={`softSageButton ${styles.decisionButton}`} disabled={Boolean(busyLine)} onClick={() => void reorderZeroReceived(line)}>
                  재발주요청
                </button>
                <button className={`softBeigeButton ${styles.decisionButton}`} disabled={Boolean(busyLine)} onClick={() => void toggleReorderExclusion(line, "exclude")}>
                  제외
                </button>
              </div>
            </div>
          );
          if (isSupplyReview(line) && !supplyChecks[line.skuId]) return (
            <>
              <div className={styles.meta} style={{ textAlign: "center" }}>{line.reviewReason}</div>
              {supplyButtons(line.skuId, line.productName)}
            </>
          );
          if (status === "단종해제 승인 대기") return (
            <div className={styles.decisionRow}>
              <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>단종해제 승인 대기 · 정상으로 바뀌면 재발주요청 대상</span>
              {releasePendingDiscontinueButton(line, Boolean(busyLine))}
            </div>
          );
          return <div className={styles.meta} style={{ textAlign: "center" }}>{status}</div>;
        })()}
      </td>
    </tr>
  );
  // 2026-10-15: 가장 최근 수집에서 처음 들어온 쉽먼트를 '새로 가져옴'으로 맨 위에 보여 준다.
  const shipmentDetails = payload?.shipmentDetails || {};
  const latestFirstSeen = Object.values(shipmentDetails).map((detail) => detail.firstSeenAt).filter(Boolean).sort().slice(-1)[0] || "";
  const newTargets = latestFirstSeen ? (payload?.targets || []).filter((target) => shipmentDetails[target.shipmentNumber]?.firstSeenAt === latestFirstSeen) : [];
  const newTargetNumbers = new Set(newTargets.map((target) => target.shipmentNumber));
  // 2026-10-15: 1개 입고 줄이 마케팅 SKU 리스트에 왜 있는지/없는지 내역에서 바로 보이게 한다.
  const marketingState = (shipmentNumber: string, skuId: string) => {
    const line = payload?.board.lines.find((item) => item.kind === "marketing" && item.shipmentNumber === shipmentNumber && item.skuId === skuId);
    if (line) {
      if (line.state === "routed" || followUpData?.proofs.some((proof) => proof.sourceKeys.includes(line.lineKey))) return "쿠폰·광고 처리됨";
      if (followUpData?.queues.marketing.some((item) => item.lineKey === line.lineKey)) return "쿠폰·광고 대기";
      if (skuExcludedNow[skuId] || followUpData?.exclusionHistory.some((item) => item.lineKey === line.lineKey && !item.restoredAt)) return "마케팅 제외함";
      return "마케팅 후보";
    }
    return payload?.board.marketingNotes?.[`${shipmentNumber}|${skuId}`] || "";
  };
  const renderShipmentCard = (target: LogisticsReceiptTarget, isNew = false) => {
    const detail = shipmentDetails[target.shipmentNumber];
    const open = openShipments.has(target.shipmentNumber);
    const delivered = detail ? detail.lines.reduce((sum, line) => sum + line.deliveredQuantity, 0) : null;
    const received = detail ? detail.lines.reduce((sum, line) => sum + line.receivedQuantity, 0) : null;
    // 2026-11-16: 입고상세내역(정산)으로 확인돼 미납 SKU 리스트에서 빠진 줄은 카드 표에서도 미납으로 세지 않는다
    const clearedKeys = new Set((payload?.board.settlementCleared || []).map((item) => `${item.shipmentNumber}|${item.purchaseOrderNumber}|${item.skuId}`));
    const isSettlementCleared = (line: { purchaseOrderNumber: string; skuId: string }) => clearedKeys.has(`${target.shipmentNumber}|${line.purchaseOrderNumber}|${line.skuId}`);
    const missOf = (line: { purchaseOrderNumber: string; skuId: string; deliveredQuantity: number; receivedQuantity: number }) => (isSettlementCleared(line) ? 0 : Math.max(0, line.deliveredQuantity - line.receivedQuantity));
    const clearedMiss = detail ? detail.lines.reduce((sum, line) => sum + (isSettlementCleared(line) ? Math.max(0, line.deliveredQuantity - line.receivedQuantity) : 0), 0) : 0;
    const shortage = delivered !== null && received !== null ? Math.max(0, delivered - received - clearedMiss) : null;
    return (
      <article className={`${styles.shipment} ${open ? styles.shipmentOpen : ""}`} key={`${isNew ? "new-" : ""}${target.shipmentNumber}`} style={isNew ? { borderColor: "#dfbdb2", background: "#fff" } : undefined}>
        {/* 2026-11-16: 버튼 안의 글자는 끌어서 선택이 안 되어, 일반 칸으로 바꾸고 끌어 선택 중에는 접히지 않게 함 */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            if ((window.getSelection()?.toString() || "").length > 0) return;
            setOpenShipments((current) => { const next = new Set(current); if (next.has(target.shipmentNumber)) next.delete(target.shipmentNumber); else next.add(target.shipmentNumber); return next; });
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpenShipments((current) => { const next = new Set(current); if (next.has(target.shipmentNumber)) next.delete(target.shipmentNumber); else next.add(target.shipmentNumber); return next; });
            }
          }}
          style={{ cursor: "pointer", display: "block", width: "100%", userSelect: "text" }}
          aria-expanded={open}
        >
          <strong>
            {isNew && <span style={{ display: "inline-block", marginRight: "6px", padding: "1px 7px", borderRadius: "999px", background: "#f2dfd8", color: "#7f4032", fontSize: "11px" }}>새로 가져옴</span>}
            쉽먼트 <CopyNumber value={target.shipmentNumber} /> {open ? "▲" : "▼"}
          </strong>
          <p className={styles.meta}>
            {[isNew ? `${target.expectedDate} 입고 · ${target.centerName}` : "", !isNew && detail?.firstSeenAt ? `처음 가져옴 ${new Date(detail.firstSeenAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "", detail ? `SKU ${new Set(detail.lines.map((line) => line.skuId)).size}종 · 납품 ${delivered} · 입고 ${received}` : "", shortage ? `미납 ${shortage}` : detail ? "미납 없음" : ""].filter(Boolean).join(" · ")}
          </p>
          <p className={styles.meta}>
            발주{" "}
            {target.purchaseOrderNumbers.length
              ? target.purchaseOrderNumbers.map((poNumber, poIndex) => (
                  <span key={poNumber}>{poIndex > 0 ? ", " : ""}<CopyNumber value={poNumber} /></span>
                ))
              : "복수 발주서 상세 확인 필요"}
          </p>
        </div>
        {pendingShipmentNumbers.has(target.shipmentNumber) && <p className={styles.meta}>마감 수량 미확인</p>}
        {open && (detail ? (
          <div className={styles.tableWrap}>
            <table className={styles.table} aria-label={`쉽먼트 ${target.shipmentNumber} 내역`}>
              <thead><tr><th>SKU</th><th>상품명</th><th>납품</th><th>입고</th><th>미납</th><th>미납 처리</th><th>마케팅</th></tr></thead>
              <tbody>
                {/* 2026-10-21: 미납이 많은 줄부터 보이게 */}
                {[...detail.lines].sort((a, b) => missOf(b) - missOf(a)).map((line, index) => {
                  const miss = missOf(line);
                  const cleared = isSettlementCleared(line);
                  return (
                    <tr key={`${line.purchaseOrderNumber}-${line.skuId}-${index}`}>
                      <td><CopyNumber value={line.skuId} /></td>
                      <td>{line.productName}</td>
                      <td>{line.deliveredQuantity}</td>
                      <td>{line.receivedQuantity}</td>
                      <td style={{ color: miss ? "#b33f35" : undefined, fontWeight: miss ? 800 : undefined }}>{miss || "-"}</td>
                      {/* 2026-10-21: 미납 줄이 왜 미납 SKU 리스트에 없는지 여기서 바로 보이게 */}
                      <td style={{ fontSize: "12px" }}>{cleared ? "정산 입고로 확인(미납 없음)" : miss ? (() => {
                        const boardLine = lines.find((item) => item.kind === "shortage" && item.shipmentNumber === target.shipmentNumber && item.purchaseOrderNumber === line.purchaseOrderNumber && item.skuId === line.skuId);
                        return boardLine ? missStatusOf(boardLine) : "미납 목록에 없음(수량 확인 필요)";
                      })() : ""}</td>
                      <td style={{ fontSize: "12px" }}>{marketingState(target.shipmentNumber, line.skuId)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className={styles.meta}>내역이 없습니다. 새로고침 후 다시 열어 주세요.</p>)}
      </article>
    );
  };
  // 탭 옆 할 일 숫자(2026-10-20): 수시 처리 = 거래처 발주 대기·단종·단종해제(신청 전), 입고결과 처리 = 미납·마케팅·마무리 대기.
  const releaseFreshCount = releaseList.filter((row) => !payload?.statusListRequested?.release?.[row.skuId]).length;
  const vendorCount = followUpData?.queues.vendor.length || 0;
  const anytimeCount = discontinueList.length + releaseFreshCount + followUpQueueOf("discontinue").length;
  const resultsCount = openResultLines.length + marketingLines.length + followUpQueueOf("reorder").length + followUpQueueOf("marketing").length;
  // 메인 작업 메뉴에 같은 숫자를 보여 주도록 이 브라우저에 기억해 둔다(개발용 예시자료는 저장하지 않음).
  useEffect(() => {
    if (fixture || !payload || !followUpData) return;
    saveReceiptTabCounts({ vendor: vendorCount, anytime: anytimeCount, results: resultsCount });
  }, [fixture, payload, followUpData, vendorCount, anytimeCount, resultsCount]);
  // 후속처리(파일 만들기·처리완료)를 각 목록 바로 아래에서 끝내도록, 예전 '후속처리' 탭의 작업칸을 종류별로 그린다(2026-10-20).
  const renderFollowUpWork = (followUpKind: FollowUpKind) => {
    if (!followUpData) return null;
    const activeFollowUpQueue = followUpQueueOf(followUpKind);
    // 2026-10-21: 재발주요청은 미납 SKU 리스트에서 제외하지 않은 줄도 파일 생성 때 함께 들어가므로 목록에 미리 보여 준다.
    type QueueRow = (typeof activeFollowUpQueue)[number];
    const shownQueue: QueueRow[] = followUpKind === "reorder"
      ? [...activeFollowUpQueue, ...reorderReadyLines
          .filter((line) => !activeFollowUpQueue.some((item) => item.lineKey === line.lineKey))
          .map((line) => ({ lineKey: line.lineKey, productName: line.productName, skuId: line.skuId, shipmentNumber: line.shipmentNumber,
            purchaseOrderNumber: line.purchaseOrderNumber, kind: "shortage", expectedDate: line.target.expectedDate,
            shortageQuantity: line.remainingQuantity ?? 0 }) as unknown as QueueRow)]
      : activeFollowUpQueue;
    const activeFollowUpProof = followUpProofOf(followUpKind);
    const adPendingList = (followUpData as { advertisingPending?: Array<{ skuId: string; productName: string }> }).advertisingPending || [];
    // 2026-12-08: '쿠폰만 받기' — 광고 옵션ID가 미연결이어도 쿠폰 파일만 만든다. 처리완료해도 광고 대상은 '광고 미등록'으로 남는다.
    const generateCouponOnly = () => {
      const rates: Record<string, number> = {};
      for (const line of activeFollowUpQueue) {
        const text = (couponRates[line.skuId] ?? "").trim();
        if (!text) continue;
        const rate = Number(text);
        if (!Number.isInteger(rate) || rate < 1 || rate > 100) {
          window.alert(`SKU ${line.skuId}의 할인율은 1~100 사이의 정수로 입력해 주세요. (비워 두면 20%입니다)`);
          return;
        }
        if (rate !== 20) rates[line.skuId] = rate;
      }
      void followUpAction({ action: "generate", kind: "marketing", couponOnly: true, couponRates: rates }, "쿠폰 파일만 생성했습니다(광고 파일 없음). 처리완료하면 광고 대상은 '광고 미등록'으로 남습니다.");
    };
    return (
      <section className={styles.followUp} aria-label="후속처리">
            <article className={styles.workArea}>
              <h2>
                {followUpKind === "discontinue"
                  ? "미납 SKU에서 보낸 단종서류"
                  : followUpKind === "reorder"
                    ? "미납분 재발주요청 마무리"
                    : "쿠폰·광고 마무리"}
              </h2>
              <p className={styles.meta}>
                {followUpKind === "reorder"
                  ? `파일에 넣을 미납 ${activeFollowUpQueue.length + reorderReadyLines.length}건${reorderExcludedCount ? ` · 재발주요청 제외 ${reorderExcludedCount}건` : ""}`
                  : `현재 대기 ${activeFollowUpQueue.length}건`}
              </p>
              {/* 2026-10-11 사용자 요청: 쿠폰·광고로 보낸 상품을 입고결과 마케팅 SKU 리스트로 되돌리기 */}
              {followUpKind === "marketing" && !fixture && activeFollowUpQueue.length > 0 && (
                <button
                  type="button"
                  className={styles.button}
                  disabled={busy}
                  style={{ marginBottom: "8px" }}
                  onClick={() => {
                    if (!window.confirm(`쿠폰·광고 대기 ${activeFollowUpQueue.length}건을 모두 입고결과의 마케팅 SKU 리스트로 되돌릴까요?`)) return;
                    void followUpAction(
                      { action: "unqueueMarketing", lineKeys: activeFollowUpQueue.map((item) => item.lineKey) },
                      `쿠폰·광고 대기 ${activeFollowUpQueue.length}건을 마케팅 SKU 리스트로 되돌렸습니다.`,
                    );
                  }}
                >
                  전체 입고결과로 되돌리기
                </button>
              )}
              {followUpKind === "marketing" && (() => {
                // 2026-10-21: 기존 쿠폰과 겹쳐서(또는 종료일을 몰라서) 파일에서 빠지는 상품을 따로 보여 주고 포함·제외를 고르게 한다.
                const uniqueSkus = new Set(shownQueue.map((line) => line.skuId)).size;
                const blockedBySku = new Map<string, { productName: string; note: string; lineKeys: string[] }>();
                for (const line of shownQueue) {
                  const note = (line as { couponNote?: string }).couponNote;
                  if (!note) continue;
                  const current = blockedBySku.get(line.skuId) || { productName: line.productName, note: note.replace(/^쿠폰 파일에서 빠짐 · /, ""), lineKeys: [] };
                  current.lineKeys.push(line.lineKey);
                  blockedBySku.set(line.skuId, current);
                }
                const blocked = [...blockedBySku.entries()];
                return (
                  <>
                    {shownQueue.length > uniqueSkus && (
                      <p className={styles.meta} style={{ margin: "0 0 8px" }}>SKU {uniqueSkus}개 · 같은 SKU {shownQueue.length - uniqueSkus}건은 파일에서 한 줄로 합쳐집니다.</p>
                    )}
                    {blocked.length > 0 && !fixture && (
                      <div style={{ border: "1px solid #dfbdb2", background: "#fbf1ee", borderRadius: "10px", padding: "12px", margin: "0 0 12px" }}>
                        <strong style={{ display: "block", marginBottom: "8px" }}>기존 쿠폰과 겹쳐 파일에서 빠지는 상품 {blocked.length}개 — 포함할지 제외할지 골라 주세요</strong>
                        <div style={{ display: "grid", gap: "8px" }}>
                          {blocked.map(([skuId, item]) => (
                            <div key={skuId} style={{ display: "grid", gridTemplateColumns: "56px 1fr 300px", gap: "10px", alignItems: "center", background: "#fff", borderRadius: "8px", padding: "8px" }}>
                              {productThumb(skuId)}
                              <div>
                                <strong>{productTitle(skuId, item.productName || "상품명 없음")}</strong>
                                <span className={styles.meta} style={{ display: "block" }}>SKU {skuId} · {item.note}</span>
                              </div>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                                <button type="button" className="softSageButton" disabled={busy} onClick={() => void includeBlockedCoupons([skuId])}>포함</button>
                                <button type="button" className="softBeigeButton" disabled={busy} onClick={() => void followUpAction({ action: "excludeMarketing", lineKeys: item.lineKeys }, `SKU ${skuId} · 쿠폰·광고에서 제외했습니다.`)}>제외</button>
                              </div>
                            </div>
                          ))}
                        </div>
                        {blocked.length > 1 && (
                          <button type="button" className="softSageButton" style={{ width: "100%", marginTop: "8px" }} disabled={busy} onClick={() => void includeBlockedCoupons(blocked.map(([skuId]) => skuId))}>{blocked.length}개 모두 포함</button>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
              {shownQueue.length ? (
                // 2026-10-21: 마무리 목록도 미납 SKU 리스트와 같은 표(사진·상품명·쉽먼트 정보)로 보여 준다.
                <div className={styles.tableWrap} style={{ maxHeight: "560px", overflowY: "auto" }}>
                  <table className={`${styles.table} ${styles.fixedTable}`} aria-label={`${followUpKind === "reorder" ? "재발주요청" : followUpKind === "discontinue" ? "단종서류" : "쿠폰·광고"} 대기 목록`}>
                    <colgroup>
                      <col className={styles.colInfo} />
                      <col />
                      {followUpKind !== "marketing" && <col className={styles.colNum} />}
                      {followUpKind === "marketing" && <col style={{ width: "92px" }} />}
                      {(followUpKind === "marketing" || followUpKind === "discontinue") && !fixture && <col className={styles.colDecision} />}
                    </colgroup>
                    <thead>
                      <tr>
                        <th>쉽먼트 정보</th>
                        <th>상품명</th>
                        {followUpKind !== "marketing" && <th>미납</th>}
                        {followUpKind === "marketing" && <th>할인율</th>}
                        {(followUpKind === "marketing" || followUpKind === "discontinue") && !fixture && <th className={styles.decisionCell}>처리</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {shownQueue.map((line) => {
                        const extra = line as { expectedDate?: string; shortageQuantity?: number; couponNote?: string };
                        return (
                          <tr key={line.lineKey}>
                            <td className={styles.shipInfo}>{shipInfo(line.shipmentNumber, line.purchaseOrderNumber, extra.expectedDate || "")}</td>
                            <td className={styles.product}>
                              <div className={styles.productRow}>
                                {productThumb(line.skuId)}
                                <div>
                                  <strong>{productDbBadge(line.skuId)}{productTitle(line.skuId, line.productName || "상품명 없음")}</strong>
                                  <span className={styles.meta}>SKU {line.skuId}</span>
                                  {extra.couponNote && <span className={`${styles.meta} ${styles.error}`}>{extra.couponNote}</span>}
                                  {line.blockedReason && <span className={`${styles.meta} ${styles.error}`}>{line.blockedReason}</span>}
                                </div>
                              </div>
                            </td>
                            {followUpKind !== "marketing" && <td className={styles.shortageQty}>{extra.shortageQuantity || "-"}</td>}
                            {followUpKind === "marketing" && (
                              <td>
                                <label style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                                  <input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={100}
                                    step={1}
                                    placeholder="20"
                                    aria-label={`SKU ${line.skuId} 쿠폰 할인율`}
                                    value={couponRates[line.skuId] ?? ""}
                                    disabled={busy}
                                    onChange={(event) => setCouponRates((current) => ({ ...current, [line.skuId]: event.target.value }))}
                                    style={{ width: "56px", height: "32px", textAlign: "right", borderRadius: "8px", border: "1px solid #d9d2c7", padding: "0 6px" }}
                                  />
                                  %
                                </label>
                              </td>
                            )}
                            {followUpKind === "discontinue" && !fixture && (
                              <td className={styles.decisionCell}>
                                <div className={styles.decisionRow}>
                                  {/* 2026-11-10 이미 단종된 상품은 파일 없이 바로 대기에서 뺀다 */}
                                  <button
                                    type="button"
                                    className={`softBeigeButton ${styles.decisionButton}`}
                                    disabled={busy}
                                    onClick={() => {
                                      if (!window.confirm(`${line.productName || `SKU ${line.skuId}`}\n\n이미 단종된 상품이라 단종서류 대기에서 뺄까요? (파일은 만들지 않습니다)`)) return;
                                      void followUpAction({ action: "dismissDiscontinue", lineKeys: [line.lineKey] }, `${line.productName} · 이미 단종으로 단종서류 대기에서 뺐습니다.`);
                                    }}
                                  >
                                    이미 단종 · 빼기
                                  </button>
                                </div>
                              </td>
                            )}
                            {followUpKind === "marketing" && !fixture && (
                              <td className={styles.decisionCell}>
                                <div className={styles.decisionRow}>
                                  <button
                                    type="button"
                                    className={`softApricotButton ${styles.decisionButton}`}
                                    disabled={busy}
                                    onClick={() => void followUpAction({ action: "unqueueMarketing", lineKeys: [line.lineKey] }, `${line.productName} · 마케팅 SKU 리스트로 되돌렸습니다.`)}
                                  >
                                    입고결과로 되돌리기
                                  </button>
                                  <button
                                    type="button"
                                    className={`softBeigeButton ${styles.decisionButton}`}
                                    disabled={busy}
                                    onClick={() => void followUpAction({ action: "excludeMarketing", lineKeys: [line.lineKey] }, `${line.productName} · 쿠폰·광고에서 제외했습니다.`)}
                                  >
                                    쿠폰·광고 제외
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className={styles.meta}>대기 대상 0건</p>
              )}
              {(() => {
                const blocked = activeFollowUpQueue.some((line) =>
                  Boolean(line.blockedReason),
                );
                const download =
                  activeFollowUpProof &&
                  generatedDownloads[activeFollowUpProof.outputKey];
                const datesValid = Boolean(
                  couponStartsOn &&
                  couponExpiresOn &&
                  couponStartsOn <= couponExpiresOn,
                );
                return (
                  <div className={styles.fileControls}>
                    <p className={styles.meta}>
                      {activeFollowUpProof
                        ? `현재 파일: ${activeFollowUpProof.fileName} · 생성 파일 대상 ${proofTargetCount(activeFollowUpProof)}건${(activeFollowUpProof as { couponOnly?: boolean }).couponOnly ? " · 쿠폰만(광고 파일 없음)" : ""}`
                        : "현재 생성 파일 없음"}
                    </p>
                    {activeFollowUpProof && driveSavedFiles[activeFollowUpProof.outputKey] && (
                      driveSavedFiles[activeFollowUpProof.outputKey].saved ? (
                        <p className={styles.meta} role="status">
                          <strong>저장완료</strong> · {driveSavedFiles[activeFollowUpProof.outputKey].fileName}{driveSavedFiles[activeFollowUpProof.outputKey].folder ? ` (${driveSavedFiles[activeFollowUpProof.outputKey].folder})` : ""}
                        </p>
                      ) : (
                        <p className={styles.meta} role="alert">
                          저장하지 못했습니다. {driveSavedFiles[activeFollowUpProof.outputKey].warning || "Drive 자동저장에 실패했습니다."} 아래 ‘파일 다운로드’로 직접 받아 주세요.
                        </p>
                      )
                    )}
                    {activeFollowUpProof &&
                      (download ? (
                        (download.files?.length ? download.files : [download]).map((file) => (
                          <a
                            key={file.fileName}
                            className={styles.linkButton}
                            href={file.href}
                            download={file.fileName}
                          >
                            {driveSavedFiles[activeFollowUpProof.outputKey]?.saved ? `${file.fileName} 다운로드 (따로 받을 때만)` : `${file.fileName} 다운로드`}
                          </a>
                        ))
                      ) : (
                        !fixture && (
                          <button
                            className={styles.button}
                            disabled={busy}
                            onClick={() =>
                              void restoreGeneratedDownload(activeFollowUpProof)
                            }
                          >
                            생성파일 다시받기
                          </button>
                        )
                      ))}
                    {followUpKind === "marketing" && (
                      <div className={styles.dateRow}>
                        <label className={styles.dateField}>
                          쿠폰 시작일{" "}
                          <input
                            type="date"
                            value={couponStartsOn}
                            onChange={(event) =>
                              setCouponStartsOn(event.target.value)
                            }
                          />
                        </label>
                        <label className={styles.dateField}>
                          쿠폰 종료일{" "}
                          <input
                            type="date"
                            value={couponExpiresOn}
                            onChange={(event) =>
                              setCouponExpiresOn(event.target.value)
                            }
                          />
                        </label>
                      </div>
                    )}
                    <div className={styles.workActions}>
                      <button
                        className={styles.button}
                        disabled={
                          busy || blocked || (!activeFollowUpQueue.length && !(followUpKind === "reorder" && reorderReadyLines.length))
                        }
                        onClick={() =>
                          followUpKind === "reorder" && reorderReadyLines.length
                            ? void sendReorderAndGenerate(reorderReadyLines)
                            : void (() => {
                                // 2026-11-16: 쿠폰·광고 파일은 기본 20%, 입력칸에 숫자를 적은 SKU만 그 할인율로 만든다.
                                const couponRatesToSend: Record<string, number> = {};
                                if (followUpKind === "marketing") {
                                  for (const line of activeFollowUpQueue) {
                                    const text = (couponRates[line.skuId] ?? "").trim();
                                    if (!text) continue;
                                    const rate = Number(text);
                                    if (!Number.isInteger(rate) || rate < 1 || rate > 100) {
                                      window.alert(`SKU ${line.skuId}의 할인율은 1~100 사이의 정수로 입력해 주세요. (비워 두면 20%입니다)`);
                                      return;
                                    }
                                    if (rate !== 20) couponRatesToSend[line.skuId] = rate;
                                  }
                                }
                                return followUpAction(
                                  followUpKind === "marketing" ? { action: "generate", kind: followUpKind, couponRates: couponRatesToSend } : { action: "generate", kind: followUpKind },
                                  `${followUpKind === "reorder" ? "미납분 재발주요청" : followUpKind === "discontinue" ? "단종" : "쿠폰·광고"} 누적 대상 파일을 생성했습니다.`,
                                );
                              })()
                        }
                      >
                        {followUpKind === "discontinue"
                          ? "단종서류 생성"
                          : followUpKind === "reorder"
                            ? `미납분 재발주요청 파일 생성 (${activeFollowUpQueue.length + reorderReadyLines.length}건)`
                            : "쿠폰·광고 파일 생성"}
                      </button>
                      {followUpKind === "marketing" && !fixture && (
                        <button className={styles.button} disabled={busy || blocked || !activeFollowUpQueue.length} onClick={generateCouponOnly}>
                          쿠폰만 받기 (광고 제외)
                        </button>
                      )}
                      {followUpKind === "marketing" && !fixture && (
                        <button className={styles.button} disabled={busy} onClick={() => void advertisingCall("checkAdvertising")}>
                          광고 옵션ID 미연결 확인
                        </button>
                      )}
                      {followUpKind === "reorder" && !fixture && (
                        <button
                          className={styles.button}
                          disabled={busy || !activeFollowUpQueue.length}
                          onClick={() => {
                            if (!window.confirm(`미납분 재발주요청 ${activeFollowUpQueue.length}건을 파일 없이 처리완료로 끝낼까요? (쿠팡에 요청을 이미 했거나 하지 않기로 한 경우)`)) return;
                            void followUpAction({ action: "completeWithoutFile", kind: "reorder" }, `미납분 재발주요청 ${activeFollowUpQueue.length}건을 처리완료했습니다.`);
                          }}
                        >
                          파일 없이 처리완료
                        </button>
                      )}
                      {!fixture && (
                        <OpenFolderButton folder={followUpKind === "reorder" ? "reorder" : followUpKind === "discontinue" ? "discontinue" : "coupon"} label="폴더 열기" className={styles.button} />
                      )}
                      {followUpKind === "marketing" && (
                        <a
                          className={`${styles.button} softPinkButton`}
                          style={{ textDecoration: "none" }}
                          href="https://supplier.coupang.com/promotion/request/list"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          쿠폰등록하기
                        </a>
                      )}
                      <button
                        className={`${styles.button} ${styles.buttonPrimary}`}
                        disabled={
                          busy ||
                          blocked ||
                          !activeFollowUpProof ||
                          (followUpKind === "marketing" && !datesValid)
                        }
                        onClick={() =>
                          activeFollowUpProof &&
                          void followUpAction(
                            {
                              action: "complete",
                              kind: followUpKind,
                              outputKey: activeFollowUpProof.outputKey,
                              ...(followUpKind === "marketing"
                                ? {
                                    confirmCoupon: true,
                                    confirmAdvertising: true,
                                    couponStartsOn,
                                    couponExpiresOn,
                                  }
                                : followUpKind === "reorder"
                                  ? { confirmRequested: true }
                                  : { confirmSubmitted: true }),
                            },
                            "처리완료를 기록했습니다.",
                          )
                        }
                      >
                        {activeFollowUpProof
                          ? `이 파일 대상 ${proofTargetCount(activeFollowUpProof)}건 처리완료`
                          : "처리완료"}
                      </button>
                    </div>
                    {!fixture && (
                      <p className={styles.meta}><FolderInstallLink /></p>
                    )}
                    <p className={styles.meta}>
                      쿠팡에서 처리한 뒤 눌러주세요. 생성 파일에 포함된 대상만
                      완료됩니다.
                    </p>
                  </div>
                );
              })()}
              {followUpData.proofs
                .filter(
                  (proof) =>
                    String(proof.kind) === followUpKind && proof.completedAt,
                )
                .map((proof) => (
                  <p className={styles.meta} key={proof.outputKey}>
                    {followUpKind === "reorder"
                      ? "미납분 재발주요청"
                      : followUpKind === "discontinue"
                        ? "단종서류"
                        : "쿠폰·광고"}{" "}
                    {(proof as { couponOnly?: boolean }).couponOnly ? "(쿠폰만) " : ""}처리완료 이력 · {proof.fileName} · 대상{" "}
                    {proofTargetCount(proof)}건
                    {proof.completedAt ? ` · 완료 ${new Date(proof.completedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
                  </p>
                ))}
            </article>
            {followUpKind === "marketing" && adCheck && (
              <section className={styles.exclusions} aria-label="광고 옵션ID 점검">
                <h3>광고 옵션ID 점검 ({adCheck.filter((item) => item.state !== "linked").length}개 미연결·충돌 / 전체 {adCheck.length}개)</h3>
                <p className={styles.meta}>
                  미연결이란, 제품DB에서 그 SKU의 옵션ID(vendorItemId)를 찾지 못해 광고 등록 파일에 넣을 수 없는 상태입니다. 아래 원인을 보고 고치거나, 지금은 ‘쿠폰만 받기’로 쿠폰만 먼저 처리하세요.
                </p>
                {adCheck.filter((item) => item.state !== "linked").map((item) => (
                  <div className={styles.historyItem} key={item.skuId}>
                    <strong>
                      {item.productName || "상품명 없음"}
                      <small style={{ display: "block", fontWeight: 400 }}>SKU {item.skuId} · {item.reason}</small>
                    </strong>
                    <span className={styles.meta}>{item.suggestion}</span>
                  </div>
                ))}
                <button className={styles.button} onClick={() => setAdCheck(null)}>점검 결과 닫기</button>
              </section>
            )}
            {followUpKind === "marketing" && (adPendingList.length > 0) && (
              <section className={styles.exclusions} aria-label="광고 미등록 SKU">
                <h3>광고 미등록 SKU ({adPendingList.length}개)</h3>
                <p className={styles.meta}>쿠폰만 처리완료한 상품입니다. 광고 옵션ID가 연결되면 ‘광고 파일 받기’로 광고 등록 파일을 만들 수 있습니다(연결된 SKU만 들어가고, 미연결은 남습니다).</p>
                <div className={styles.workActions}>
                  <button className={styles.button} disabled={busy} onClick={() => setAdChecked(Object.fromEntries(adPendingList.map((item) => [item.skuId, true])))}>전체 선택</button>
                  <button className={styles.button} disabled={busy} onClick={() => setAdChecked({})}>전체 해제</button>
                  <button className={styles.button} disabled={busy || !adPendingList.some((item) => adChecked[item.skuId])} onClick={() => {
                    const ids = adPendingList.filter((item) => adChecked[item.skuId]).map((item) => item.skuId);
                    if (!ids.length || !window.confirm(`체크한 ${ids.length}개 SKU를 '광고 안 함'으로 목록에서 지울까요? (쿠폰 처리 이력·시트는 그대로 남습니다)`)) return;
                    void followUpAction({ action: "clearAdvertising", skuIds: ids }, `${ids.length}개 SKU를 광고 미등록 목록에서 지웠습니다.`).then(() => setAdChecked({}));
                  }}>체크한 항목 삭제 (광고 안 함)</button>
                </div>
                {adPendingList.map((item) => (
                  <div className={styles.historyItem} key={item.skuId} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px", padding: "4px 10px", marginBottom: "3px" }}>
                    <input type="checkbox" checked={Boolean(adChecked[item.skuId])} onChange={(event) => setAdChecked((current) => ({ ...current, [item.skuId]: event.target.checked }))} />
                    <strong style={{ flex: "1 1 180px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={item.productName || ""}>{item.productName || "상품명 없음"}</strong>
                    <small style={{ fontWeight: 400, whiteSpace: "nowrap" }}>SKU {item.skuId}</small>
                    <button className={styles.button} style={{ padding: "4px 10px", minHeight: 0 }} disabled={busy} onClick={() => { if (window.confirm(`SKU ${item.skuId}를 '광고 안 함'으로 목록에서 지울까요? (쿠폰 처리 이력은 그대로 남습니다)`)) void followUpAction({ action: "clearAdvertising", skuIds: [item.skuId] }, `SKU ${item.skuId}를 광고 미등록 목록에서 지웠습니다.`); }}>광고 안 함</button>
                  </div>
                ))}
                <div className={styles.workActions}>
                  <button className={styles.button} disabled={busy || fixture} onClick={() => void advertisingCall("generateAdvertising")}>광고 파일 받기 (연결된 SKU만)</button>
                  {adDownload && (adDownload.files?.length ? adDownload.files : [adDownload]).map(file => <a key={file.fileName} className={styles.linkButton} href={file.href} download={file.fileName}>{file.fileName} 다운로드</a>)}
                  {adDownload && <button className={styles.button} disabled={busy} onClick={() => { if (window.confirm("쿠팡에 광고를 등록했나요? 연결되어 광고 파일에 들어간 SKU만 목록에서 지워집니다.")) void advertisingDoneForDownloaded(); }}>광고 등록 완료</button>}
                </div>
                {adDownload && <p className={styles.meta}>{adDownload.note}</p>}
              </section>
            )}
            {followUpKind === "marketing" &&
              followUpData.exclusionHistory.length > 0 && (
                <section
                  className={styles.exclusions}
                  aria-label="쿠폰·광고 제외 이력"
                >
                  <h3>제외 이력</h3>
                  {followUpData.exclusionHistory.map((line, index) => (
                    <div
                      className={styles.historyItem}
                      key={`${line.lineKey}:${line.at}:${index}`}
                    >
                      {/* 2026-10-11 사용자 요청: SKU만으로는 뭔지 몰라 상품명도 표시 */}
                      <strong>
                        {lineByKey.get(line.lineKey)?.productName || lineBySku.get(line.skuId)?.productName || payload?.skuNames?.[line.skuId] || "상품명 없음"}
                        <small style={{ display: "block", fontWeight: 400 }}>
                          SKU {line.skuId}
                          {(line as { reason?: string }).reason ? ` · ${(line as { reason?: string }).reason}` : ""}
                        </small>
                      </strong>
                      {/* 2026-10-21: 제외 이력도 이미 단종됐거나 곧 단종될 상품은 '삭제'로 목록에서 지운다(쿠폰·광고 제외는 그대로 유지). */}
                      <div style={{ display: "grid", gridTemplateColumns: line.restoredAt || (line as { autoBlocked?: boolean }).autoBlocked ? "1fr 120px" : "120px 120px", gap: "8px", alignItems: "center", marginTop: "6px" }}>
                        {line.restoredAt ? (
                          <span className={styles.meta}>복원완료</span>
                        ) : (line as { autoBlocked?: boolean }).autoBlocked ? (
                          <span className={styles.meta}>단종 처리 상품이라 복원할 수 없어요</span>
                        ) : (
                          <button
                            type="button"
                            className="softSageButton"
                            style={{ minHeight: 36, padding: "6px 10px", fontSize: 13 }}
                            disabled={busy}
                            onClick={() => void followUpAction({ action: "restoreMarketing", lineKeys: [line.lineKey] }, "초도입고 검토 후보로 복원했습니다.")}
                          >
                            제외 복원
                          </button>
                        )}
                        <button
                          type="button"
                          className="softBeigeButton"
                          style={{ minHeight: 36, padding: "6px 10px", fontSize: 13 }}
                          disabled={busy}
                          onClick={() => void dismissExclusionHistory(line.lineKey)}
                        >
                          삭제
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              )}
      </section>
    );
  };
  return (
    <main className={styles.page}>
      {/* 2026-10-21 사용자 요청: 수시 처리는 쉽먼트 입고결과와 상관없어서, 위쪽 쉽먼트 버튼·가져온 시각·쉽먼트 경고를 숨긴다. */}
      {tab === "anytime" ? (
        <header className={styles.header} style={{ marginBottom: 0 }}>
          <h1 className={styles.title}>단종/해제 관리</h1>
          {/* 2026-10-21: 불러오는 동안 빈 화면처럼 보여서 진행 표시를 둔다. */}
          {!payload && !error && <p className={styles.meta} role="status">단종·단종해제 목록을 불러오는 중…</p>}
          {cachedViewAt && busy && <p className={styles.meta} role="status">마지막으로 본 목록({new Date(cachedViewAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })})입니다 · 최신 자료 확인 중…</p>}
        </header>
      ) : (<>
      <header className={styles.header}>
        <h1 className={styles.title}>쉽먼트 입고결과</h1>
        <div className={styles.actions}>
          {/* 2026-10-21: '입고결과 가져오기'는 작업센터 '최신정보 업데이트' 3번 '바로가기'와 겹쳐서 뺐다. */}
          <button
            className={`softSageButton ${styles.headerButton}`}
            type="button"
            disabled={busy}
            onClick={() => void load(true)}
          >
            {busy ? "처리 중…" : "새로고침"}
          </button>
          {/* 2026-10-15: 쿠팡 쉽먼트 화면에 '입고결과 일괄 가져오기' 칸을 띄우는 확장 기능. 같은 이름 zip을 같은 폴더에 덮어쓰고 새로고침. */}
          <a className={`softApricotButton ${styles.headerButton}`} href={SUPPLIER_HUB_EXTENSION.zip} download>
            확장 v{SUPPLIER_HUB_EXTENSION.version} 받기
          </a>
        </div>
      </header>
      </>)}
      {/* 결과 알림은 화면 아래에 떠서 어디까지 내려가 있어도 보인다 */}
      {(error || message) && (
        <div className={`${styles.toast} ${error ? styles.toastError : ""}`} role={error ? "alert" : "status"}>
          <span>{error || message}</span>
          <button type="button" onClick={() => { setError(""); setMessage(""); }} aria-label="알림 닫기">닫기</button>
        </div>
      )}
      {fixture && (
        <p className={styles.notice}>
          개발용 예시자료입니다. 실제 업무 변경은 없습니다.
        </p>
      )}
      {tab !== "anytime" && <>
      {cachedViewAt && busy && <p className={styles.notice} role="status">마지막으로 본 목록({new Date(cachedViewAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })})입니다 · 최신 자료 확인 중… 확인이 끝나면 버튼을 누를 수 있어요.</p>}
      {/* 2026-10-26: '입고예정일 9/13 이후 마감 쉽먼트 N건 · 가져온 시각' 안내 문구는 삭제(사용자 요청). 아직 가져온 게 없을 때의 안내만 남긴다. */}
      {!payload?.board.collectedAt && (
        <p className={styles.notice}>
          아직 가져온 입고결과가 없습니다. 작업센터 '최신정보 업데이트'의 입고결과 가져오기 '바로가기'로 쿠팡 쉽먼트 화면을 열고 '입고결과 일괄 가져오기'를 눌러 주세요.
        </p>
      )}
      {payload?.board.warnings
        .filter((warning) => !warning.startsWith("공급상태가 정상이 아닌"))
        .map((warning, index) => (
          <p className={`${styles.notice} ${styles.error}`} key={`${warning}:${index}`}>
            확인이 필요한 기록: {warning}
          </p>
        ))}
      {unavailableShown.length > 0 && (
        <details className={`${styles.notice} ${styles.error} ${styles.unavailable}`}>
          <summary>
            확인이 필요한 기록: 공급상태가 정상이 아닌 SKU {unavailableShown.length}건(불가·일시중단·조회안됨)은 미납·쿠폰광고 분류에서 뺐습니다. <b>목록 보기</b>
          </summary>
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.fixedTable}`} aria-label="공급상태가 정상이 아닌 SKU">
              <colgroup>
                <col className={styles.colStatus} />
                <col className={styles.colInfo} />
                <col />
                <col className={styles.colNum} />
                <col className={styles.colNum} />
                <col className={styles.colNum} />
                <col className={styles.colDecision} />
              </colgroup>
              <thead>
                <tr>
                  <th>공급상태</th>
                  <th>쉽먼트 정보</th>
                  <th>상품명</th>
                  <th>납품</th>
                  <th>입고</th>
                  <th>미납</th>
                  <th className={styles.decisionCell}>확인</th>
                </tr>
              </thead>
              <tbody>
                {unavailableShown.map((item) => (
                  <tr key={`${item.shipmentNumber}:${item.purchaseOrderNumber}:${item.skuId}`}>
                    <td className={styles.statusCell}>
                      {item.orderStatus}
                      {item.fromProductDb && <span className={styles.meta}> (제품DB)</span>}
                    </td>
                    <td className={styles.shipInfo}>{shipInfo(item.shipmentNumber, item.purchaseOrderNumber, item.expectedDate)}</td>
                    <td className={styles.product}>
                      <div className={styles.productRow}>
                        {productThumb(item.skuId)}
                        <div>
                          <strong>{productDbBadge(item.skuId)}{productTitle(item.skuId, item.productName)}</strong>
                          <span className={styles.meta}>SKU {item.skuId}</span>
                        </div>
                      </div>
                    </td>
                    <td>{item.deliveredQuantity}</td>
                    <td>{item.receivedQuantity}</td>
                    <td className={styles.shortageQty}>{Math.max(0, item.deliveredQuantity - item.receivedQuantity) || ""}</td>
                    <td className={styles.decisionCell}>{supplyButtons(item.skuId, item.productName)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      </>}
      {/* 2026-10-21 사용자 요청: 거래처발주·단종관리 화면에는 입고결과 탭이 상관없어서 숨기고, 입고결과 화면 탭에서도 이 화면은 뺀다(메인 메뉴에서 따로 들어감). */}
      {tab !== "anytime" && <nav className={styles.tabs} aria-label="입고결과 보기">
        {(
          [
            ["results", "입고결과 처리", resultsCount],
            ["pending", "가져온 쉽먼트", 0],
            ["history", "처리이력", 0],
          ] as const
        ).map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            className={`${styles.tab} ${tab === value ? styles.tabActive : ""}`}
            onClick={() => openTab(value)}
          >
            {label}{count > 0 && <span className={styles.tabCount}>{count}</span>}
          </button>
        ))}
      </nav>}
      <section className={styles.panel} style={tab === "anytime" ? { paddingTop: 0 } : undefined}>
        {!payload && !busy && !error && (
          <p className={styles.empty}>
            저장된 입고결과가 없습니다.
          </p>
        )}
        {tab === "pending" && payload && newTargets.length > 0 && (
          <section className={styles.dateBlock} style={{ border: "2px solid #dfbdb2", borderRadius: "12px", padding: "12px", background: "#fbf1ee" }}>
            <h2 className={styles.dateTitle}>
              새로 가져온 쉽먼트 {newTargets.length}건 · {new Date(latestFirstSeen).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </h2>
            <div className={styles.shipmentGrid}>{newTargets.map((target) => renderShipmentCard(target, true))}</div>
          </section>
        )}
        {tab === "pending" &&
          payload &&
          (payload.targets.length ? (
            // 2026-10-21: 맨 위 '새로 가져온 쉽먼트'에 있는 것은 아래 날짜별 목록에서 뺀다(같은 쉽먼트가 두 번 보여 헷갈림).
            groupedTargets(payload.targets.filter((target) => !newTargetNumbers.has(target.shipmentNumber))).map(([date, centers]) => (
              <section className={styles.dateBlock} key={date}>
                <h2 className={styles.dateTitle}>{date}</h2>
                {[...centers.entries()]
                  .sort(([left], [right]) => left.localeCompare(right, "ko"))
                  .map(([center, targets]) => (
                    <div className={styles.center} key={center}>
                      <h3 className={styles.centerTitle}>{center}</h3>
                      <div className={styles.shipmentGrid}>
                        {targets.map((target) => renderShipmentCard(target))}
                      </div>
                    </div>
                  ))}
              </section>
            ))
          ) : (
            <p className={styles.empty}>가져온 마감 쉽먼트가 없습니다.</p>
          ))}
        {tab === "anytime" && payload && (
          <>
            {/* 2026-10-23 사용자 요청: 거래처 발주는 메인 1번 칸에서 바로 들어가고, 이 화면은 단종/해제만 둔다. */}
            {/* 2026-10-20: AI상품등록 9번의 상품공급상태 최신파일 반영을 여기로 옮김 — 반영하면 아래 단종·단종해제 목록을 다시 계산한다. */}
            {/* 2026-10-21: 상품공급상태 최신파일 반영은 작업센터 '최신정보 업데이트' 1번으로 옮겨 여기서는 뺐다(반영하면 제품DB가 바뀌어 이 화면을 열 때 목록에 그대로 반영됨). */}
            {/* 2026-10-23: 탭을 못 읽었거나(이름 바뀜 등) 같은 SKU가 두 탭에 있으면 목록이 틀릴 수 있어 위에 알린다. */}
            {!fixture && payload?.sheetHealth?.unreadTabs?.length ? (
              <p className={`${styles.notice} ${styles.error}`}>못 읽은 구글시트 탭: {payload.sheetHealth.unreadTabs.join(", ")} — 이 탭의 SKU가 아래 목록에서 빠졌을 수 있어요. 탭 이름이 바뀌지 않았는지 확인해 주세요.</p>
            ) : null}
            {!fixture && payload?.sheetHealth?.duplicateSkus?.length ? (
              <details className={`${styles.notice} ${styles.error}`}>
                <summary>두 탭에 같이 있는 SKU {payload.sheetHealth.duplicateSkus.length}개 — 한 탭에서 지워 주세요</summary>
                {payload.sheetHealth.duplicateSkus.map((item) => <div key={item.skuId}>{item.skuId} · {item.tabs.join(" / ")}</div>)}
              </details>
            ) : null}
            {/* 2026-10-20 사용자 요청: 단종 대상 SKU와 바코드·SKU 직접 입력을 '단종 신청 목록' 하나로 합침(서류·완료 한 번). */}
            {!fixture && (
              <div className={styles.listBox}>
              <DiscontinueByCode
                autoRows={discontinueList}
                pendingRows={payload?.statusLists?.discontinuePending || []}
                latestOrderable={latestOrderable}
                onCheckLatest={() => void checkLatestOrderable()}
                checkingLatest={Boolean(routingKeys["supply:latest-orderable"])}
                clearing={Boolean(routingKeys["supply:clear-list:discontinue"])}
                onClearAuto={(keys) => supplyCheck("clear-list", "", "", { kind: "discontinue", keys })}
                onDone={(text, isError) => {
                  if (isError) setError(text);
                  else { setError(""); setMessage(text); }
                }}
              />
              </div>
            )}
            {/* 2026-12-31 사용자 요청: 단종해제 목록을 위 '단종 신청 목록'과 같은 모양으로(체크박스·전체 체크), 체크한 SKU를 메일로 보낸다. */}
            {(() => {
              const rows = releaseList;
              const requested = payload?.statusListRequested?.release || {};
              const isPicked = (skuId: string) => releasePick[skuId] ?? !requested[skuId];
              const picked = rows.filter((row) => isPicked(row.skuId));
              const unpicked = rows.length - picked.length;
              // 2026-12-31 사용자 요청: 묶음 제목 줄 없이 한 줄에 하나(1단). 신청 상태는 칸으로, 신청 전이 위.
              const sorted = [...rows].sort((left, right) => (requested[left.skuId] ? 1 : 0) - (requested[right.skuId] ? 1 : 0) || String(requested[right.skuId] || "").localeCompare(String(requested[left.skuId] || "")));
              const orderableOf = (row: (typeof rows)[number]) => latestOrderable ? latestOrderable.orderable[row.skuId] || "파일에 없음" : row.orderableStatus || "미확인";
              // 쿠팡에서 이미 '정상'으로 바뀐 줄은 표시만 해 두고, 지우는 건 버튼으로 직접 한다(2026-10-29).
              const normalRows = rows.filter((row) => (latestOrderable ? latestOrderable.orderable[row.skuId] : row.orderableStatus) === "정상");
              const sending = Boolean(routingKeys["release-mail"]);
              const linkStyle = { border: 0, background: "none", padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", font: "inherit" } as const;
              return (
                <div className={styles.listBox}>
                <section>
                  <h2 className={styles.listTitle}>단종해제 목록 <span>{rows.length}건</span></h2>
                  <p className={styles.meta}>
                    {latestOrderable ? `발주상태는 쿠팡 최신 공급상태 파일(${new Date(latestOrderable.fileMtime).toLocaleString("ko-KR")}) 기준이에요.` : "발주상태는 제품DB 시트에 적힌 값이에요."}{" "}
                    <button type="button" className="softBeigeButton" style={{ borderRadius: "8px", padding: "2px 10px", fontSize: "12px" }} disabled={routingKeys["supply:latest-orderable"]} onClick={() => void checkLatestOrderable()}>
                      {routingKeys["supply:latest-orderable"] ? "읽는 중…" : latestOrderable ? "다시 확인" : "쿠팡 최신파일로 확인"}
                    </button>
                    {payload?.statusLists?.reregisteredExcluded?.length ? ` 재등록 대상 ${payload.statusLists.reregisteredExcluded.length}건은 뺐어요.` : ""}
                  </p>
                  {rows.length > 0 ? (
                    <>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", margin: "8px 0 6px", flexWrap: "wrap" }}>
                        <button type="button" className="softBeigeButton" style={{ borderRadius: "8px", padding: "6px 14px", fontSize: "13px", fontWeight: 800 }} disabled={sending}
                          onClick={() => { setReleaseMailOpen(false); setReleasePick(Object.fromEntries(rows.map((row) => [row.skuId, unpicked > 0]))); }}>
                          {unpicked ? "전체 체크" : "전체 해제"}
                        </button>
                        <span className={styles.meta} style={{ margin: 0 }}>체크 {picked.length}건{unpicked ? ` · 남겨 둘 것 ${unpicked}건` : ""}</span>
                      </div>
                      <div className={`${styles.tableWrap} ${styles.copyScroll}`}>
                        <table className={`${styles.table} ${styles.copyTable}`} aria-label="단종해제 목록">
                          <thead>
                            <tr>
                              <th className={styles.checkCol} aria-label="선택" />
                              <th>SKU ID</th>
                              <th>상품명</th>
                              <th>신청</th>
                              <th className={styles.orderableCol}>발주상태</th>
                              <th className={styles.deleteCol} aria-label="빼기" />
                            </tr>
                          </thead>
                          <tbody>
                            {sorted.map((item) => {
                                const value = orderableOf(item);
                                const done = normalRows.some((row) => row.skuId === item.skuId);
                                return (
                                  <tr key={item.skuId} className={requested[item.skuId] ? styles.requestedRow : undefined}>
                                    <td className={styles.checkCol}>
                                      <input type="checkbox" checked={isPicked(item.skuId)} disabled={sending} aria-label={`SKU ${item.skuId} 선택`}
                                        onChange={() => { setReleaseMailOpen(false); setReleasePick((current) => ({ ...current, [item.skuId]: !isPicked(item.skuId) })); }} />
                                    </td>
                                    <td className={styles.skuCell}>{item.skuId}</td>
                                    <td>{item.productName}</td>
                                    <td style={{ whiteSpace: "nowrap" }}>{requested[item.skuId] ? `완료 ${new Date(requested[item.skuId]).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })}` : "신청 전"}</td>
                                    <td className={`${styles.orderableCol} ${done ? styles.orderableDone : ""}`} title={done ? "쿠팡에서 처리 완료" : undefined}>{value}{done ? " ✓" : ""}</td>
                                    <td className={styles.deleteCol}>
                                      <button type="button" className="softPinkButton" title="쿠팡에서 정상전환된 것을 확인한 SKU를 목록에서 뺍니다." disabled={sending || routingKeys[`supply:${item.skuId}`]}
                                        onClick={() => void supplyCheck("clear-one", item.skuId, item.productName, { kind: "release", keys: [item.key] })}>
                                        {routingKeys[`supply:${item.skuId}`] ? "…" : "빼기"}
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : <p className={styles.empty}>단종해제할 SKU가 없습니다.</p>}
                  {!fixture && (
                    <>
                      <label className={styles.meta} style={{ display: "block", marginTop: "8px", fontWeight: 700 }}>
                        SKU 직접 추가 <span style={{ fontWeight: 400 }}>· 재고가 있어 해제할 SKU ID를 한 줄에 하나씩 붙여넣으세요.</span>
                      </label>
                      <textarea
                        value={releaseInput}
                        onChange={(event) => setReleaseInput(event.target.value)}
                        rows={3}
                        placeholder={"40117827"}
                        style={{ width: "100%", boxSizing: "border-box", border: "1px solid #d8d3cc", borderRadius: "8px", padding: "8px", fontSize: "13px", fontFamily: "inherit" }}
                      />
                      {releaseInput.trim() && (
                        <button type="button" className={`softBeigeButton ${styles.fullButton}`} style={{ marginTop: "4px" }} disabled={routingKeys["supply:add-release"]} onClick={() => void addReleaseSkus()}>
                          {routingKeys["supply:add-release"] ? "추가하는 중…" : "단종해제 대상에 추가"}
                        </button>
                      )}
                    </>
                  )}
                  {!fixture && rows.length > 0 && (
                    <div className={styles.pairButtons}>
                      <button type="button" className={`softSageButton ${styles.fullButton}`} disabled={!picked.length || sending} onClick={() => { setReleaseMailResult(null); setReleaseMailOpen(true); }}>
                        단종해제 메일 보내기 ({picked.length}건)
                      </button>
                      <button type="button" className={`softPinkButton ${styles.fullButton}`} disabled={sending || routingKeys["supply:clear-list:release"]}
                        onClick={() => {
                          // 승인된 SKU만 하나씩 빼기로 함 — 전부 비우기는 한 번 더 묻는다(2026-10-20 실수로 비움).
                          if (!window.confirm(`단종해제 대상 ${rows.length}건을 모두 비웁니다.\n\n승인(정상전환)된 SKU만 빼려면 취소하고 줄마다 '빼기'를 누르세요.`)) return;
                          void supplyCheck("clear-list", "", "", { kind: "release", keys: rows.map((row) => row.key) });
                        }}>
                        목록 비우기
                      </button>
                    </div>
                  )}
                  {releaseMailOpen && picked.length > 0 && (
                    <div role="dialog" aria-label="메일 보내기 확인" style={{ marginTop: "8px", padding: "12px", borderRadius: "8px", border: "2px solid #60766a", background: "#f7f4f0", fontSize: "13px", lineHeight: 1.7 }}>
                      <strong style={{ fontSize: "15px" }}>이 메일을 보낼까요?</strong>
                      <div>보내는 사람: {RELEASE_MAIL_FROM}</div>
                      <div>받는 사람: {RELEASE_MAIL_TO.join(", ")}</div>
                      <div>제목: {releaseMailSubject(picked.length)}</div>
                      <div>첨부: 단종해제 SKU리스트 엑셀</div>
                      <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", background: "#fff", borderRadius: "8px", padding: "8px", maxHeight: "220px", overflow: "auto" }}>{releaseMailText(picked)}</pre>
                      <div className={styles.pairButtons}>
                        <button type="button" className={`softApricotButton ${styles.fullButton}`} disabled={sending} onClick={() => setReleaseMailOpen(false)}>취소</button>
                        <button type="button" className={`softSageButton ${styles.fullButton}`} disabled={sending} onClick={() => void sendReleaseMail(picked.map((row) => row.skuId))}>
                          {sending ? "보내는 중…" : "보내기"}
                        </button>
                      </div>
                    </div>
                  )}
                  {releaseMailResult && (
                    <p role={releaseMailResult.ok ? "status" : "alert"} className={styles.meta} style={{ fontSize: "13px", fontWeight: 700, color: releaseMailResult.ok ? "#3f5a4b" : "#b33f35" }}>{releaseMailResult.text}</p>
                  )}
                  <div style={{ marginTop: "8px" }}>
                    <OpenFolderButton folder="release" label="단종해제 폴더 열기" className={`softBeigeButton ${styles.fullButton}`} style={{ width: "100%" }} />
                    <p className={styles.meta}><FolderInstallLink /></p>
                  </div>
                  {!fixture && rows.length > 0 && (
                    <p className={styles.meta}>
                      <button type="button" style={linkStyle} disabled={routingKeys["release-file"]} onClick={() => void downloadReleaseFile("all")}>
                        {routingKeys["release-file"] ? "만드는 중…" : `전체 엑셀 받기 (${rows.length}개)`}
                      </button>
                      {normalRows.length > 0 && (
                        <>
                          {" · "}
                          <button type="button" style={linkStyle} disabled={routingKeys["supply:clear-many:release"]}
                            onClick={() => {
                              if (!window.confirm(`정상으로 바뀐 ${normalRows.length}개를 단종해제 대상에서 지웁니다.\n\n(잘못 지우면 아래 '되살리기'로 돌릴 수 있습니다.)`)) return;
                              void supplyCheck("clear-many", "", "", { kind: "release", keys: normalRows.map((row) => row.key) });
                            }}>
                            정상으로 바뀐 {normalRows.length}개 빼기
                          </button>
                        </>
                      )}
                    </p>
                  )}
                </section>
                </div>
              );
            })()}
            {(["release", "discontinue"] as const).map((kind) => {
              const batch = payload?.statusListLastCleared?.[kind];
              if (!batch || fixture) return null;
              const label = kind === "release" ? "단종해제 대상" : "단종 대상";
              return (
                <button
                  key={`restore-${kind}`}
                  type="button"
                  className={`softApricotButton ${styles.fullButton}`}
                  disabled={routingKeys[`restore:${kind}`]}
                  onClick={() => void restoreLastClear(kind)}
                  style={{ marginTop: "8px" }}
                >
                  {routingKeys[`restore:${kind}`] ? "되살리는 중…" : `마지막으로 비운 ${label} ${batch.count}건 되살리기 (${new Date(batch.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })})`}
                </button>
              );
            })}
            {followUpQueueOf("discontinue").length > 0 && renderFollowUpWork("discontinue")}
            {/* 2026-10-21: 구글시트 정리는 작업센터 '최신정보 업데이트' 4번으로 옮겨 여기서는 뺐다. */}
          </>
        )}
        {tab === "results" && payload && (
          <>
            <h2 className={styles.listTitle}>
              미납 SKU 리스트 <span>{missView === "all" ? `전체 ${allMissLines.length}건 · 처리 전 ${allMissTodoCount}건` : `${openResultLines.length}건 · 처리 전 ${reorderReadyLines.length}건${handledResultLines.length ? ` · 처리한 ${handledResultLines.length}건은 아래 접힘` : ""}`}</span>
            </h2>
            {/* 2026-11-06: 쉽먼트 마감 입고수량 0 가짜 미납은 Drive 입고상세내역 폴더 엑셀과 맞춰 걸러 낸다 */}
            <p style={{ margin: "0 0 10px", fontSize: 13 }}>
              {payload.settlementInboundError
                ? `입고상세내역 폴더를 읽지 못했습니다. 마지막 저장본으로 표시합니다. (${payload.settlementInboundError})`
                : payload.settlementInbound
                  ? `입고상세내역 폴더 · 파일 ${payload.settlementInbound.fileCount ?? 1}개 · 마지막 확인 ${payload.settlementInbound.uploadedAt.slice(0, 10)} · ${payload.settlementInbound.firstDate || ""}~${payload.settlementInbound.lastDate || ""} 입고 반영`
                  : "입고상세내역 폴더에 엑셀이 없습니다. 받은 파일을 쿠팡데이터/입고상세내역에 넣어 주세요."}
            </p>
            {(payload.board.settlementCleared?.length || 0) > 0 && (
              <details style={{ margin: "0 0 10px", fontSize: 13 }}>
                <summary>입고상세내역으로 확인돼 미납에서 뺀 {payload.board.settlementCleared!.length}건</summary>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {payload.board.settlementCleared!.map((item) => (
                    <li key={`${item.shipmentNumber}-${item.purchaseOrderNumber}-${item.skuId}`}>
                      {item.shipmentNumber} · PO {item.purchaseOrderNumber} · SKU {item.skuId} {item.productName} — 납품 {item.deliveredQuantity} / 쉽먼트 입고 {item.shipmentReceived} / 정산 입고 {item.settledQuantity}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {/* 2026-10-21: 예전 쉽먼트 미납까지 모두 검토할 수 있게 보기 전환 */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "0 0 10px" }}>
              <button type="button" className={missView === "todo" ? "softSageButton" : "softApricotButton"} aria-pressed={missView === "todo"} onClick={() => setMissView("todo")}>재발주요청 안 보낸 미납 ({openResultLines.length})</button>
              <button type="button" className={missView === "all" ? "softSageButton" : "softApricotButton"} aria-pressed={missView === "all"} onClick={() => setMissView("all")}>모든 쉽먼트 미납 전체 ({allMissLines.length})</button>
            </div>
            {missView === "all" ? (
              <div className={styles.tableWrap}>
                <table className={`${styles.table} ${styles.fixedTable}`} aria-label="모든 쉽먼트 미납 전체">
                  {resultColumns}
                  {resultHead}
                  <tbody>
                    {allMissLines.map((line) => {
                      const status = missStatusOf(line);
                      const canExclude = !line.route && !covered[line.lineKey] && (line.state === "ready" || isZeroReceivedLine(line)) && (line.remainingQuantity ?? 0) > 0;
                      return (
                        <tr key={`all-${line.lineKey}`} style={status === "처리 전" ? undefined : { opacity: 0.72 }}>
                          <td className={styles.shipInfo}>{shipInfo(line.shipmentNumber, line.purchaseOrderNumber, line.target.expectedDate)}</td>
                          <td className={styles.product}>
                            <div className={styles.productRow}>
                              {productThumb(line.skuId)}
                              <div>
                                <strong>{productDbBadge(line.skuId)}{productTitle(line.skuId, line.productName || "상품명 없음")}</strong>
                                <span className={styles.meta}>SKU {line.skuId}</span>
                                {openOrderNote(line.skuId)}
                              </div>
                            </div>
                          </td>
                          <td>{line.deliveredQuantity ?? "-"}</td>
                          <td>{line.receivedQuantity ?? "-"}</td>
                          <td className={styles.shortageQty}>{line.remainingQuantity ?? line.shortageQuantity ?? "-"}</td>
                          <td className={styles.decisionCell}>
                            <div className={styles.meta} style={{ textAlign: "center", fontWeight: status === "처리 전" ? 800 : 400 }}>{status}</div>
                            {canExclude && (
                              <div className={styles.decisionRow}>
                                <button
                                  className={`${reorderExcluded[line.lineKey] ? "softApricotButton" : "softBeigeButton"} ${styles.decisionButton}`}
                                  style={{ gridColumn: "span 2" }}
                                  disabled={busy || routingKeys[line.lineKey]}
                                  onClick={() => void toggleReorderExclusion(line, reorderExcluded[line.lineKey] ? "undo" : "exclude")}
                                >
                                  {reorderExcluded[line.lineKey] ? "제외 취소" : "재발주요청 제외"}
                                </button>
                              </div>
                            )}
                            {(line.route || covered[line.lineKey]) && line.route?.decision !== "reorder" && reorderExcluded[line.lineKey] && (
                              <div className={styles.decisionRow}>
                                <span className={styles.meta} style={{ gridColumn: "span 2", textAlign: "center" }}>미납 목록에서 삭제함</span>
                                <button className={`softApricotButton ${styles.decisionButton}`} style={{ gridColumn: "span 2" }} disabled={busy || routingKeys[line.lineKey]} onClick={() => void toggleReorderExclusion(line, "undo")}>
                                  삭제 되돌리기
                                </button>
                              </div>
                            )}
                            {!line.route && isSupplyReview(line) && !supplyChecks[line.skuId] && supplyButtons(line.skuId, line.productName)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
            <div className={styles.tableWrap}>
              <table className={`${styles.table} ${styles.fixedTable}`} aria-label="미납 SKU 리스트">
                {resultColumns}
                {resultHead}
                <tbody>{openResultLines.map(renderResultRow)}</tbody>
              </table>
            </div>
            )}
            {missView === "todo" && !openResultLines.length && (
              <p className={styles.empty}>검토할 미납 상품이 없습니다.</p>
            )}
            {/* 2026-11-06: 처리 끝난 줄은 접어 둔다. 펼치면 제외 취소·재발주요청으로 바꾸기를 그대로 할 수 있다. */}
            {missView === "todo" && handledResultLines.length > 0 && (
              <details className={styles.reviewDetails}>
                <summary>처리한 SKU {handledResultLines.length}건 (제외·거래처발주·기존 발주·단종)</summary>
                <div className={styles.tableWrap}>
                  <table className={`${styles.table} ${styles.fixedTable}`} aria-label="처리한 SKU">
                    {resultColumns}
                    {resultHead}
                    <tbody>{handledResultLines.map(renderResultRow)}</tbody>
                  </table>
                </div>
              </details>
            )}
            {shortageReviewLines.length > 0 && (
              <details className={styles.reviewDetails}>
                <summary>확인 필요 {shortageReviewLines.length}건</summary>
                <div className={styles.tableWrap}>
                  <table className={`${styles.table} ${styles.fixedTable}`} aria-label="수량 재확인">
                    {resultColumns}
                    {resultHead}
                    <tbody>{shortageReviewLines.map(renderResultRow)}</tbody>
                  </table>
                </div>
              </details>
            )}
            {renderFollowUpWork("reorder")}
            {marketingLines.length > 0 && (
              <section>
                <h2 className={styles.listTitle}>
                  마케팅 SKU 리스트 <span>{marketingLines.length}건</span>
                </h2>
                <div className={styles.listTools}>
                  <p className={styles.meta}>
                    처음 1개 입고된 SKU입니다. 쿠폰 할인율은 기본 20%, 과재고·누적입고 100개 이상은 30%로 만들어집니다.
                    {payload?.marketingExclusion?.models.length ? ` 무조건 제외 모델 ${payload.marketingExclusion.models.join(", ")}는 목록에서 뺐습니다.` : ""}
                    {payload?.marketingExclusion?.supplyEnded?.length ? ` 공급종료 ${payload.marketingExclusion.supplyEnded.length}개(${payload.marketingExclusion.supplyEnded.slice(0, 5).map(item => item.productName || item.skuId).join(", ")}${payload.marketingExclusion.supplyEnded.length > 5 ? " 외" : ""})는 공급종료 제외됨.` : ""}
                  </p>
                  {(payload?.marketingExclusion?.userSkus?.length || 0) > 0 && (
                    <details style={{ fontSize: "13px" }}>
                      <summary style={{ cursor: "pointer" }}>마케팅 제외 SKU {payload!.marketingExclusion!.userSkus!.length}개 (같은 모델 전체 자동 제외)</summary>
                      <div style={{ display: "grid", gap: "4px", marginTop: "6px" }}>
                        {payload!.marketingExclusion!.userSkus!.map((item) => (
                          <div key={item.skuId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                            <span>{item.productName || "상품명 없음"} <small>SKU {item.skuId}</small></span>
                            <button type="button" className="softBeigeButton" disabled={busy || fixture} style={{ minHeight: "28px", padding: "2px 10px", fontSize: "12px" }}
                              onClick={() => void followUpAction({ action: "includeMarketingSku", skuId: item.skuId }, `SKU ${item.skuId}를 마케팅 제외 목록에서 뺐습니다.`)}>
                              제외 해제
                            </button>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  <div className={styles.selectButtons} style={marketingLines.some((line) => laterOrders[line.lineKey]) ? { gridTemplateColumns: "repeat(3, minmax(88px, 1fr))" } : undefined}>
                    <button
                      type="button"
                      className={`softSageButton ${styles.decisionButton}`}
                      onClick={() => setMarketingSelected(Object.fromEntries(marketingLines.map((line) => [line.lineKey, true])))}
                    >
                      전체선택
                    </button>
                    <button
                      type="button"
                      className={`softApricotButton ${styles.decisionButton}`}
                      onClick={() => setMarketingSelected(Object.fromEntries(marketingLines.map((line) => [line.lineKey, false])))}
                    >
                      전체해제
                    </button>
                    {marketingLines.some((line) => laterOrders[line.lineKey]) && (
                      <button
                        type="button"
                        className={`softBeigeButton ${styles.decisionButton}`}
                        onClick={() => setMarketingSelected((current) => ({ ...current, ...Object.fromEntries(marketingLines.filter((line) => laterOrders[line.lineKey]).map((line) => [line.lineKey, false])) }))}
                      >
                        추가발주 나온 SKU 해제 ({marketingLines.filter((line) => laterOrders[line.lineKey]).length})
                      </button>
                    )}
                  </div>
                </div>
                {(
                  <div className={styles.marketingReview}>
                    {/* 2026-10-11 사용자 요청: 입고예정일별로 묶어 최근 날짜부터 보이고, 날짜마다 선택/해제 */}
                    {[...new Set(marketingLines.map((line) => line.target.expectedDate || ""))]
                      .sort((a, b) => b.localeCompare(a))
                      .map((date) => {
                        const dateLines = marketingLines.filter((line) => (line.target.expectedDate || "") === date);
                        const checkedCount = dateLines.filter((line) => isMarketingChecked(line.lineKey)).length;
                        return (
                          <div key={date || "none"} style={{ display: "contents" }}>
                            <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "8px 4px 2px", borderTop: "1px solid #e5dace", fontSize: "14px" }}>
                              <strong>입고예정일 {date || "미정"} · {dateLines.length}건 (선택 {checkedCount})</strong>
                              <span style={{ display: "flex", gap: "6px" }}>
                                <button type="button" className={`softSageButton ${styles.decisionButton}`} style={{ minHeight: "32px", padding: "4px 10px", fontSize: "12px" }}
                                  onClick={() => setMarketingSelected((current) => ({ ...current, ...Object.fromEntries(dateLines.map((line) => [line.lineKey, true])) }))}>이 날짜 선택</button>
                                <button type="button" className={`softApricotButton ${styles.decisionButton}`} style={{ minHeight: "32px", padding: "4px 10px", fontSize: "12px" }}
                                  onClick={() => setMarketingSelected((current) => ({ ...current, ...Object.fromEntries(dateLines.map((line) => [line.lineKey, false])) }))}>이 날짜 해제</button>
                              </span>
                            </div>
                    {dateLines.map((line) => (
                      <label className={styles.choice} key={line.lineKey}>
                        <input
                          type="checkbox"
                          checked={isMarketingChecked(line.lineKey)}
                          disabled={isMarketingReview(line.lineKey)}
                          onChange={(event) =>
                            setMarketingSelected((current) => ({
                              ...current,
                              [line.lineKey]: event.target.checked,
                            }))
                          }
                        />
                        {productThumb(line.skuId)}
                        <span>
                          <strong>{productDbBadge(line.skuId)}{productTitle(line.skuId, line.productName)}</strong>
                          <small>
                            SKU {line.skuId} · 발주 {line.purchaseOrderNumber}
                          </small>
                          <small>
                            입고예정일 {line.target.expectedDate || "-"}
                            {(() => {
                              // 예전 응답(숫자)과 새 응답({ price }) 모두 받는다.
                              const raw = payload?.marketingPrices?.[line.lineKey] as unknown;
                              const price = typeof raw === "number" ? raw : (raw as { price?: number } | undefined)?.price;
                              const other = typeof raw === "object" && raw !== null && Boolean((raw as { fromOtherOrder?: boolean }).fromOtherOrder);
                              return price ? ` · 매입가 ${price.toLocaleString("ko-KR")}원${other ? " (다른 발주 기준)" : ""}` : "";
                            })()}
                          </small>
                          {/* 2026-10-11 사용자 요청: 정상은 표시하지 않고, 정상이 아닌 것만 빨간색으로 눈에 띄게 */}
                          {payload?.orderStatuses?.[line.skuId] && payload.orderStatuses[line.skuId] !== "정상" && (
                            <small style={{ color: "#fff", background: "#b5524a", borderRadius: "6px", padding: "2px 8px", fontWeight: 800, alignSelf: "flex-start" }}>
                              발주상태 {payload.orderStatuses[line.skuId]}
                            </small>
                          )}
                          {(followUpData as FollowUpPayload | null)?.discontinuedSkuIds?.includes(line.skuId) && (
                            <small style={{ color: "#fff", background: "#7a2e2e", borderRadius: "6px", padding: "2px 8px", fontWeight: 800, alignSelf: "flex-start" }}>
                              단종 분류됨 · 쿠폰·광고로 보내지 않고 자동으로 목록에서 뺍니다
                            </small>
                          )}
                          {isMarketingReview(line.lineKey) && (
                            <small style={{ color: "#a6614e", fontWeight: 700 }}>
                              이미 처리한 입고분 · 재수집 뒤 수량 변경(보낼 수 없음, 목록 비우기 때 제외로 빠집니다)
                            </small>
                          )}
                          {laterOrders[line.lineKey] && (
                            <small style={{ color: "#a6614e", fontWeight: 700 }}>
                              추가발주 있음 · 발주 {laterOrders[line.lineKey].orderCount}건 {laterOrders[line.lineKey].quantity}개 · 최근 입고예정 {laterOrders[line.lineKey].latestExpectedDate || "-"}
                            </small>
                          )}
                        </span>
                        {/* 2026-10-11 사용자 요청: 버튼을 상품명 길이와 상관없이 오른쪽 같은 폭으로 */}
                        {!fixture && (
                          <span style={{ marginLeft: "auto", width: "132px", flexShrink: 0, display: "grid", gap: "6px", alignContent: "start" }}>
                          {!fixture && (
                            <button
                              type="button"
                              className="softApricotButton"
                              disabled={Boolean(skuExcludePending[line.skuId])}
                              style={{ width: "100%", minHeight: "32px", padding: "4px 8px", fontSize: "12px" }}
                              onClick={(event) => {
                                event.preventDefault();
                                if (!window.confirm(`${line.productName}\n이 SKU(같은 모델 전체)를 마케팅 제외 목록에 넣을까요? 앞으로 이 목록에 나오지 않습니다.`)) return;
                                void excludeMarketingSkuQuick(line.skuId, line.productName);
                              }}
                            >
                              {skuExcludePending[line.skuId] ? "넣는 중…" : "마케팅 제외"}
                            </button>
                          )}
                          {payload?.orderStatuses?.[line.skuId] && payload.orderStatuses[line.skuId] !== "정상" && !fixture && (
                            supplyChecks[line.skuId]?.decision === "release" ? (
                              <small style={{ color: "#4d6358", fontWeight: 700 }}>단종해제 대상에 넣음</small>
                            ) : (
                              <button
                                type="button"
                                className="softBeigeButton"
                                disabled={busy}
                                style={{ width: "100%", minHeight: "32px", padding: "4px 8px", fontSize: "12px" }}
                                onClick={(event) => { event.preventDefault(); void supplyCheck("release", line.skuId, line.productName); }}
                              >
                                단종해제 대상에 넣기
                              </button>
                            )
                          )}
                          </span>
                        )}
                      </label>
                    ))}
                          </div>
                        );
                      })}
                    <button
                      className={`softPinkButton ${styles.fullButton}`}
                      disabled={busy}
                      onClick={() => {
                        const selected = marketingLines
                          .filter(
                            (line) => isMarketingChecked(line.lineKey),
                          )
                          .map((line) => line.lineKey);
                        const excluded = marketingLines
                          .filter(
                            (line) => !isMarketingChecked(line.lineKey),
                          )
                          .map((line) => line.lineKey);
                        // 2026-10-11 사용자 요청: 한 번 처리하면 목록을 비운다 — 체크한 건 쿠폰·광고로, 체크 안 한 건 제외 이력으로.
                        const discontinuedChecked = marketingLines.filter((line) => isMarketingChecked(line.lineKey) && (followUpData as FollowUpPayload | null)?.discontinuedSkuIds?.includes(line.skuId));
                        const discontinuedNote = discontinuedChecked.length
                          ? `\n\n※ 체크한 것 중 단종 분류된 ${discontinuedChecked.length}건은 쿠폰·광고로 보내지 않고 자동으로 뺍니다:\n${discontinuedChecked.map((line) => `· SKU ${line.skuId} ${line.productName}`).join("\n")}`
                          : "";
                        if (!window.confirm(`체크한 ${selected.length - discontinuedChecked.length}건은 쿠폰·광고 대기목록으로 보내고, 체크 안 한 ${excluded.length}건은 이번 입고분만 목록에서 뺍니다(다음에 입고되면 다시 나옵니다). 진행할까요?${discontinuedNote}`)) return;
                        void followUpAction(
                          {
                            action: "queueMarketing",
                            lineKeys: selected,
                            excludedLineKeys: excluded,
                            confirmMarketing: true,
                          },
                          `쿠폰·광고 ${selected.length}건 모으고, 나머지 ${excluded.length}건은 이번 목록에서 뺐습니다.`,
                        );
                      }}
                    >
                      체크한 상품은 쿠폰·광고로 보내고 이번 목록 비우기
                    </button>
                  </div>
                )}
              </section>
            )}
            {renderFollowUpWork("marketing")}
            <p className={styles.meta}>
              미납 검토 {openResultLines.length}건
              {shortageReviewLines.length > 0
                ? ` · 확인 필요 ${shortageReviewLines.length}건`
                : ""}{" "}
              · 초도입고 후보 {marketingLines.length}건 · 마지막 수집{" "}
              {payload.collectedAt || payload.board.collectedAt || "기록 없음"}
            </p>
          </>
        )}
        {tab === "history" && (
          <div className={styles.history}>
            {Object.entries(covered).map(([lineKey, item]) => (
              <article className={styles.historyItem} key={lineKey}>
                <strong>기존 거래처 발주로 처리 · SKU {item.skuId} · {item.quantity}개</strong>
                <div className={styles.meta}>
                  {item.productName} · 쉽먼트 {item.shipmentNumber} · {item.vendors.join(", ") || "거래처"} {item.sentOn} 발주
                </div>
                <button
                  type="button"
                  className={`softApricotButton ${styles.decisionButton}`}
                  disabled={routingKeys[lineKey]}
                  onClick={() => {
                    const line = lines.find((value) => value.lineKey === lineKey);
                    if (line) void coverByVendorOrder(line, "undo");
                  }}
                >
                  미납 목록으로 되돌리기
                </button>
              </article>
            ))}
            {routedLines.map((line) => (
              <article className={styles.historyItem} key={line.lineKey}>
                <strong>
                  {line.route
                    ? decisionLabel[line.route.decision]
                    : "후속 처리"}{" "}
                  대기열로 이동 · SKU {line.skuId}
                </strong>
                <div className={styles.meta}>
                  쉽먼트 {line.shipmentNumber} · 발주 {line.purchaseOrderNumber}{" "}
                  · {line.reviewReason || "후속 관리에 연결했습니다."}
                </div>
                {routeHref(line, fixture) && (
                  <a
                    className={styles.linkButton}
                    href={routeHref(line, fixture)}
                  >
                    후속 관리 열기
                  </a>
                )}
                {(line.route?.decision === "marketing" ||
                  line.route?.decision === "discontinue") && (
                  <button
                    className={styles.button}
                    onClick={() => openTab(line.route?.decision === "discontinue" ? "anytime" : "results")}
                  >
                    이 페이지에서 처리하기
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
