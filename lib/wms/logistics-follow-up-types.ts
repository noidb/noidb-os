/** Browser-safe contract for shipment follow-up review. */
export type LogisticsFollowUpKind = "marketing" | "discontinue" | "reorder" | "vendor";
export interface LogisticsFollowUpLine {
  lineKey: string; sourceLineKey: string; shipmentNumber: string; boxId: string; purchaseOrderNumber: string;
  skuId: string; productName: string; barcode: string; kind: "marketing" | "shortage";
  sourceFingerprint: string; state: "ready" | "routed" | "review" | "pending" | "unknown"; blockedReason?: string; route?: { decision: string; runId: string; completed: boolean };
  /** 2026-10-11: 화면 표시용 — 그 쉽먼트의 입고예정일과 미납수량(미납 줄만). */
  expectedDate?: string; shortageQuantity?: number;
  /** 2026-10-11: 쿠폰이 아직 걸려 있거나 예전 쿠폰 종료일을 확인하지 못해 이번 쿠폰 파일에서 빠지는 이유. */
  couponNote?: string;
}
export interface LogisticsMarketingExclusion { lineKey: string; sourceFingerprint: string; skuId: string; at: string; restoredAt?: string;
  /** 2026-10-11: '이번 목록 비우기'로 빠진 줄 — 이번 입고분만 빠지고 제외 이력에는 보이지 않는다(다음 입고 줄은 새로 나온다). */
  dismissed?: boolean;
  /** 화면 표시용: 왜 빠졌는지(단종 분류로 자동 제외 / 직접 제외). */
  reason?: string; autoBlocked?: boolean }
export interface LogisticsFollowUpProof {
  kind: "marketing" | "discontinue" | "reorder"; outputKey: string; fileName: string; at: string; token: string;
  sourceKeys: string[]; sourceFingerprints: string[]; couponCount: number; discontinueCount: number;
  advertisingCount: number; advertisingFiles: string[]; completedAt?: string;
  /** 2026-12-08: '쿠폰만 받기'로 만든 파일(광고 파일 없음). 처리완료해도 광고 대상은 '광고 미등록'으로 남는다. */
  couponOnly?: boolean;
  reorderRows?: Array<{ sourceId: string; pair: string; sourceLineKey?: string; purchaseOrderNumber: string; skuId: string; shortageQuantity: number }>;
  requestIds?: string[]; requestSkuIds?: string[]; discontinueReviewToken?: string;
}
/** 2026-12-08: 쿠폰만 처리완료한 SKU 중 광고 등록이 아직 안 된 것(광고 옵션ID 미연결 등). 광고를 하거나 '광고 안 함'으로 지울 때까지 남는다. */
export interface LogisticsAdvertisingPending { skuId: string; productName: string; at: string; outputKey: string }
export interface LogisticsFollowUpState { exclusions?: LogisticsMarketingExclusion[]; proofs?: LogisticsFollowUpProof[]; blockedMarketingSkuIds?: string[]; advertisingPending?: LogisticsAdvertisingPending[] }
export interface LogisticsFollowUpResponse {
  ok: true; token: string; collectedAt?: string;
  queues: Record<LogisticsFollowUpKind, LogisticsFollowUpLine[]>;
  exclusionHistory: LogisticsMarketingExclusion[]; proofs: LogisticsFollowUpProof[];
  /** 2026-12-08: 단종으로 분류된 SKU 번호(쿠폰·광고 후보 목록에 '단종' 표시용). */
  discontinuedSkuIds?: string[];
  /** 2026-12-08: 쿠폰·광고로 보내기 때 단종이라 자동 제외된 상품(안내용). */
  autoExcluded?: { skuId: string; productName: string }[];
  /** 2026-12-08: 쿠폰만 처리완료되고 광고는 아직 안 된 SKU. */
  advertisingPending?: LogisticsAdvertisingPending[];
}
