/** Shared browser/server contract for one weekly operational review. */
import type { VendorOrderDraftLine } from "./vendor-order/types";
export const WEEKLY_RULES_VERSION = 5;
export interface WeeklyPeriod { startDate: string; endDate: string }
export interface WeeklyCouponItem { skuId: string; productName: string; productLink: string }
export interface WeeklyShortageDetail {
  purchaseOrderNumber: string; confirmedQuantity: number; receivedQuantity: number; shortageQuantity: number;
}
export interface WeeklyVendorItem extends WeeklyCouponItem {
  vendorName: string; imageUrl: string; optionLabel: string; modelName: string; barcode: string;
  shortageQuantity: number; openOrderQuantity: number; suggestedQuantity: number;
  confirmedQuantity?: number; receivedQuantity?: number;
  shortageDetails?: WeeklyShortageDetail[];
  relatedPurchaseOrderNumbers: string[]; issues: string[]; discontinued: boolean;
}
/** Unverified source data is kept separate from confirmed shortage work. */
export interface WeeklyUnresolvedItem {
  skuId: string; productName: string; relatedPurchaseOrderNumbers: string[]; issues: string[];
}
export interface WeeklySnapshot {
  rulesVersion?: number;
  id: string; sourceToken: string; operationalToken?: string; createdAt: string; period: WeeklyPeriod;
  source: { files: string[]; purchaseFiles?: string[]; supplementedPurchaseRows?: number; latestActualDate: string; firstActualDate: string; eventCount: number; duplicateCount: number; selectedEventCount: number; mode: "drive" | "browser" | "upload" };
  couponItems: WeeklyCouponItem[]; vendorItems: WeeklyVendorItem[];
  unresolvedItems?: WeeklyUnresolvedItem[];
  couponReceiptKeys?: Record<string, string[]>;
  warnings: string[]; blockers: string[];
}
export interface WeeklyReview {
  skuId: string; vendorName: string; imageUrl: string; quantity: number;
  decision: "order" | "hold" | "discontinue" | "reorder"; quantityConfirmed: boolean;
}
export interface WeeklyRun {
  /** Exact closed-shipment evidence that originated this follow-up run. */
  logisticsReceiptLine?: {
    lineKey: string; shipmentNumber: string; boxId: string; purchaseOrderNumber: string; skuId: string;
    deliveredQuantity: number; receivedQuantity: number; shortageQuantity: number; handledQuantity?: number;
  };
  /** A vendor draft may consolidate several closed shipment rows for one PO/SKU. */
  logisticsReceiptLines?: Array<{
    lineKey: string; shipmentNumber: string; boxId: string; purchaseOrderNumber: string; skuId: string;
    deliveredQuantity: number; receivedQuantity: number; shortageQuantity: number; handledQuantity?: number;
  }>;
  /** Exact PO/SKU routing intent. Completion here means delivery to the next queue, not external upload. */
  actualInboundRoute?: { decision: "vendor" | "discontinue" | "reorder" | "delay"; completed: boolean; at: string; memo?: string; resolvedAt?: string; initialShortageQuantity?: number; history?: Array<{ decision: string; at: string; memo?: string }> };
  itemRoutes?: Record<string, { decision: WeeklyReview["decision"]; at: string; completed: boolean }>;
  routedElsewhereSkuIds?: string[];
  discontinueQueueRequestIds?: Record<string, string[]>;
  pendingDiscontinueSubmission?: { id: string; at: string; skuIds: string[]; requestIds: string[]; reviewToken: string };

  vendorQueueTransfers?: Array<{ id: string; at: string; lines: VendorOrderDraftLine[]; completed?: boolean; queueId?: string }>;
  id: string; snapshot: WeeklySnapshot; reviews: Record<string, WeeklyReview>;
  reviewedSkuIds?: string[];
  revision: number; updatedAt: string;
  couponUploadedAt?: string; discontinueSubmittedAt?: string; /** 2026-11-10 이미 단종된 상품이라 파일 없이 단종서류 대기에서 뺀 시각 */ discontinueDismissedAt?: string; completedAt?: string;
  couponStartsOn?: string;
  couponExpiresOn?: string;
  previouslyDiscontinuedSkuIds?: string[];
  reorderRequestedAt?: string;
  reorderQueuePartialRequestedAt?: string;
  reorderRequestedLines?: Array<{ purchaseOrderNumber: string; skuId: string; shortageQuantity: number }>;
  /** Exact closed-shipment rows completed through a consolidated vendor/reorder file. */
  reorderRequestedShipmentLineKeys?: string[];
  reorderDiscardedIssues?: Array<{ skuId: string; purchaseOrderNumbers: string[] }>;
  reorderPreviouslyRequestedLines?: Array<{ purchaseOrderNumber: string; skuId: string; shortageQuantity: number }>;
  couponExcludedSkuIds?: string[];
  discontinueSubmittedSkuIds?: string[];
  discontinueSubmissionChecks?: Array<{skuId:string;requestId:string;submittedAt:string;recordedAt:string;source:string}>;
  pendingVendorSends?: Record<string, { at: string; reviewToken: string; lines: VendorOrderDraftLine[] }>;
  sentVendors: Record<string, string>;
  generated?: { at: string; reviewToken: string; couponCount: number; vendors: string[]; discontinueCount: number; discontinueSkuIds?: string[]; reorderCount?: number; reorderRequestDate?: string; advertisingCount?: number; advertisingFiles?: string[]; advertisingToken?: string };
}
export interface WeeklyWorkspace {
  /** Explicitly collected shipment snapshots; separate from historical inbound events and runs. */
  shipmentReceiptOrders?: import("./shipment-receipts").ShipmentReceiptOrders;
  /** Complete v2 logistics shipment collection, kept separate from the PO-based v1 snapshots. */
  logisticsReceipts?: import("./logistics-receipts").LogisticsReceiptSnapshot;
  /** A completed follow-up queue connection; it does not mean the external work itself is complete. */
  logisticsReceiptRoutes?: Record<string, import("./logistics-receipts").LogisticsReceiptRoute>;
  logisticsFollowUp?: import("./logistics-follow-up-types").LogisticsFollowUpState;
  /** 공급상태가 정상이 아닌 SKU 확인 결과(사용자 2026-10-08): 단종확인 또는 단종해제 대상. SKU별. */
  supplyStatusChecks?: Record<string, { decision: "discontinued" | "release"; productName: string; at: string; releasedListClearedAt?: string; /** 단종해제 SKU 직접 추가로 넣음 */ manual?: boolean }>;
  /** 단종·단종해제 대상 목록에서 '신청 완료 · 목록 비우기'로 처리한 항목(키 → 시각). */
  statusListCleared?: import("./discontinue-lists").StatusListCleared;
  /** 단종해제 대상 중 '단종해제 신청 완료'를 누른 SKU(SKU → 신청 시각, 2026-10-20). 쿠팡 승인 전까지 목록에 남기고 색만 다르게 보인다. */
  statusListRequested?: Partial<Record<"discontinue" | "release", Record<string, string>>>;
  /** 단종해제 메일을 보낸 SKU(SKU → 보낸 시각). 24시간 안 재발송을 막는다. */
  releaseMailSent?: Record<string, string>;
  /** 마지막 '목록 비우기' 때 함께 지운 신청완료 표시(되살리기용). */
  statusListRequestedPruned?: Partial<Record<"discontinue" | "release", { at: string; marks: Record<string, string> }>>;
  /** 미납분을 이미 거래처에 보낸 발주(입고대기·입고지연)로 처리한 기록. 미납 줄 키별. */
  coveredByVendorOrder?: Record<string, { skuId: string; productName: string; shipmentNumber: string; quantity: number; vendors: string[]; sentOn: string; at: string }>;
  /** 작업센터 '매일 할 일'에서 항목별로 마지막으로 완료한 시각(항목 id → ISO, 2026-10-21). 기기 사이에 이어진다. */
  dailyRoutineDoneAt?: Record<string, string>;
  /** 입고결과 미납 SKU 리스트에서 '재발주요청 제외'로 뺀 줄(줄 키별, 2026-10-21). 이미 단종했거나 아직 입고 전인 SKU를 재발주요청 파일에서 뺀다. */
  reorderExcluded?: Record<string, { skuId: string; productName: string; shipmentNumber: string; quantity: number; at: string }>;
  /** 재발주요청 화면 '전체 미납 목록'에서 '검토 완료로 정리'로 숨긴 미납 줄(줄 키 → 시각, 2026-10-20). 처리기록은 그대로 두고 목록에서만 뺀다. */
  missedListReviewed?: { keys: Record<string, string>; lastBatch?: { at: string; keys: string[] } };
  /** 사용자가 화면에서 '마케팅 제외'로 누적한 SKU(2026-10-11). 같은 모델 전체가 쿠폰·광고 후보에서 자동으로 빠진다. */
  /** 공급종료 표시 SKU(2026-12-18, 마케팅 탭에서 표시). 거래처 단종이지만 재고가 남은 상품. 입고결과 쿠폰·광고 후보와 쿠폰 자동 분류에서 그 SKU만(같은 모델 전체 아님) 자동 제외. */
  supplyEndedSkuIds?: Array<{ skuId: string; productName: string; at: string }>;
  marketingExcludedSkuIds?: Array<{ skuId: string; productName: string; at: string }>;
  /** 정산 '입고상세내역' 엑셀 업로드 기록(2026-11-06). 쉽먼트 입고수량 0 가짜 미납을 발주번호+SKU 입고 합계로 걸러 내는 근거. */
  settlementInbound?: import("./settlement-inbound").SettlementInboundStore;
  /** 입고결과 처리기록을 새로 시작한 기준. 값이 다르면 이전 처리기록을 한 번 비운다. */
  logisticsReceiptEpoch?: string;
  /** 2026-10-23: 제품DB 누적입고 자동계산 기준값(SKU별, 9/13 이후 쉽먼트 입고를 더하기 전 시트 값). */
  productDbInboundBaseline?: Record<string, number>;
  materialSnapshot?: WeeklySnapshot;
  statusCompletionIds?: string[];
  statusListSnapshot?: { requests: import("./vendor-order-actions").StatusRequestRecord[]; generations: import("./vendor-order-actions").StatusFileGenerationRecord[]; at: string };
  workTransfers?: Record<string, { source: "status" | "vendor"; sourceId: string; sourceUpdatedAt?: string; target: "order" | "reorder"; runId: string; completed: boolean; at: string }>;
  schemaVersion: 1; revision: number; runs: WeeklyRun[];
  /** Append-only observations of the latest coupon end date for an exact SKU. */
  couponChecks?: Array<{ skuId: string; expiresOn: string; checkedAt: string; source: string }>;
  productOverrides: Record<string, { vendorName: string; imageUrl: string; discontinued: boolean }>;
}
export interface WeeklyBrowserSource {
  headers: string[]; rows: string[][]; coverageComplete: true; totalCount: number;
  startDate: string; endDate: string; collectedAt: string; transferId: string;
}
