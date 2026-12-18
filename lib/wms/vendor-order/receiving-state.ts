import type { VendorOrderDraftLine } from "./types";

export function isCompletedStockReplenishment(line: VendorOrderDraftLine): boolean {
  // 2026-12-18: 적게 와서 남은 수량을 '더 안 옴'으로 정리한 경우(receivingShortfallQuantity)도 완료로 본다.
  return Boolean(line.isStockReplenishment && line.receivingCompletedAt && line.shortageQuantity > 0 && (line.receivedQuantity || 0) + (line.receivingShortfallQuantity || 0) >= line.shortageQuantity);
}

export function isVendorLineResolved(line: VendorOrderDraftLine): boolean {
  return Boolean(line.orderExclusion || line.vendorTransfer || line.sentResolution || isCompletedStockReplenishment(line));
}

/** Classify from this order's saved result, never from checkbox selection or SKU-wide status. */
export function vendorLineClassification(line: VendorOrderDraftLine): "resolved" | "delayed" | "pending" {
  if (isVendorLineResolved(line)) return "resolved";
  return line.receivingDelayedAt && !line.receivingDelayReleasedAt ? "delayed" : "pending";
}
