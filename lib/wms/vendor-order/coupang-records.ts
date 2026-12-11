import { summarizeClosedShipmentHistory, type ClosedShipmentMetadata } from "../closed-shipment-history";
import { readInvoiceGroupStore } from "../invoice-group/server-store";
import { readWeeklyWorkspace } from "../weekly-work-store";
import { readPickingWaveStore } from "../picking-wave/server-store";
import { normalizeSkuId } from "../sku-normalize";
import { extractCoupangRecords, type CoupangConfirmedLine, type CoupangInboundLine, type CoupangRecords } from "./order-history";

/**
 * 월별 발주내역·중복경고에 쓰는 쿠팡 수량(2026-12-11 수정).
 * 처음엔 확장이 '실제 미입고' 때만 모으는 작은 목록(supplierHubOriginalOrderLines·supplierHubInboundEvents)만 읽어
 * 거의 전부 '기록 없음'이었다. 실제 기록은 아래 두 곳에 있다.
 * - 쿠팡 입고: '입고결과 가져오기'로 저장한 마감 쉽먼트(주간업무 logisticsReceipts, 2026-09-13 이후). 입고예정일은 쉽먼트 기록 → 송장묶음 순서로 찾는다.
 * - 쿠팡 발주확정: '발주서 가져오기'로 저장한 발주서(supplierHubPurchaseOrders)의 거래처확정수량.
 * 작은 목록은 위 두 곳에 없는 발주서·SKU만 보충한다(두 번 세지 않음).
 */
const pair = (orderNo: string, skuId: string) => JSON.stringify([orderNo.trim(), normalizeSkuId(skuId)]);

export async function loadCoupangRecords(): Promise<CoupangRecords & { closedSince: string }> {
  const [store, workspace, invoiceGroups] = await Promise.all([readPickingWaveStore(), readWeeklyWorkspace(), readInvoiceGroupStore().catch(() => ({ groups: [] as Awaited<ReturnType<typeof readInvoiceGroupStore>>["groups"] }))]);
  const fallback = extractCoupangRecords(store);

  const confirmed = new Map<string, CoupangConfirmedLine>();
  for (const order of store.supplierHubPurchaseOrders || []) {
    for (const item of order.items || []) {
      const skuId = normalizeSkuId(item.productCode);
      if (!order.purchaseOrderNumber || !skuId || !Number.isFinite(item.vendorConfirmedQuantity)) continue;
      const key = pair(order.purchaseOrderNumber, skuId), prior = confirmed.get(key);
      // 같은 발주서에 같은 SKU 줄이 여러 개면 더한다.
      confirmed.set(key, { orderNo: order.purchaseOrderNumber.trim(), skuId, confirmedQuantity: (prior?.confirmedQuantity || 0) + Math.max(0, item.vendorConfirmedQuantity), expectedDate: order.expectedDate || prior?.expectedDate || "" });
    }
  }
  for (const line of fallback.confirmed) if (!confirmed.has(pair(line.orderNo, line.skuId))) confirmed.set(pair(line.orderNo, line.skuId), line);

  const metadata = new Map<string, ClosedShipmentMetadata | undefined>();
  for (const [shipmentNumber, value] of Object.entries(workspace.logisticsReceipts?.shipmentMetadata || {})) metadata.set(shipmentNumber, value);
  for (const group of invoiceGroups.groups) for (const shipmentNumber of group.shipmentNumbers) {
    if (!metadata.has(shipmentNumber)) metadata.set(shipmentNumber, { expectedDate: group.expectedDate, centerName: group.fulfillmentCenter });
  }
  const inbound: CoupangInboundLine[] = [];
  const shipped = new Set<string>();
  for (const row of summarizeClosedShipmentHistory(workspace.logisticsReceipts, metadata)) {
    const skuId = normalizeSkuId(row.skuId);
    if (!skuId || !row.receivedQuantity) continue;
    const key = pair(row.purchaseOrderNumber, skuId);
    shipped.add(key);
    // 입고예정일 기록이 없는 쉽먼트는 발주서 입고예정일로 대신한다.
    const day = /^\d{4}-\d{2}-\d{2}/.test(row.expectedDate) ? row.expectedDate.slice(0, 10) : confirmed.get(key)?.expectedDate || (workspace.logisticsReceipts?.collectedAt || "").slice(0, 10);
    inbound.push({ orderNo: row.purchaseOrderNumber.trim(), skuId, quantity: row.receivedQuantity, inboundDate: day });
  }
  for (const event of fallback.inbound) if (!shipped.has(pair(event.orderNo, event.skuId))) inbound.push(event);
  return { confirmed: [...confirmed.values()], inbound, closedSince: workspace.logisticsReceipts?.since || "" };
}
