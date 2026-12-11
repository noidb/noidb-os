import { normalizeSkuId } from "../sku-normalize";
import type { PickingWaveStoreSnapshot } from "../picking-wave/shared-store-types";
import { deriveVendorOrderDrafts } from "./derive-drafts";
import { vendorLineClassification } from "./receiving-state";
import { UNASSIGNED_VENDOR_NAME, type VendorOrderDraftLine } from "./types";

/**
 * 거래처에 실제로 주문한 기록(2026-12-11 사용자 요청: 월별 발주내역·중복발주 방지).
 * '주문완료'를 눌렀거나(orderedAt) 발주서를 전송완료한 품목만 주문 기록으로 본다. 작성 중 초안은 넣지 않는다.
 */
export type VendorOrderHistoryState = "입고대기" | "일부입고" | "입고완료" | "입고지연" | "재발주" | "단종" | "제외";

export interface VendorOrderHistoryRow {
  lineId: string;
  skuId: string;
  vendorName: string;
  productName: string;
  optionLabel: string;
  modelName: string;
  barcode: string;
  imageUrl: string;
  /** 주문일 ISO */
  orderedAt: string;
  /** YYYY-MM (한국 시간) */
  month: string;
  orderedQuantity: number;
  receivedQuantity: number;
  receivedAt?: string;
  state: VendorOrderHistoryState;
}

const kstDate = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
export const kstDay = (iso?: string) => iso && Number.isFinite(Date.parse(iso)) ? kstDate(iso) : "";

function historyState(line: VendorOrderDraftLine): VendorOrderHistoryState {
  if (line.sentResolution) return line.sentResolution.kind === "discontinue" ? "단종" : "재발주";
  if (line.orderExclusion) return "제외";
  const received = line.receivedQuantity || 0;
  if (line.receivingCompletedAt || received >= line.shortageQuantity) return "입고완료";
  if (vendorLineClassification(line) === "delayed") return "입고지연";
  return received > 0 ? "일부입고" : "입고대기";
}

export function buildVendorOrderHistory(store: Pick<PickingWaveStoreSnapshot, "vendorOrderDrafts" | "vendorOrderLines" | "deletedVendorLineIds" | "deletedVendorDraftIds">): VendorOrderHistoryRow[] {
  const drafts = new Map(deriveVendorOrderDrafts(store.vendorOrderDrafts || [], store.vendorOrderLines || []).map(draft => [draft.id, draft]));
  const rows: VendorOrderHistoryRow[] = [];
  for (const line of store.vendorOrderLines || []) {
    if (store.deletedVendorLineIds?.[line.id] || store.deletedVendorDraftIds?.[line.draftId]) continue;
    // 다른 거래처로 옮긴 원래 줄은 옮겨 간 줄에 기록이 남으므로 빼서 두 번 세지 않는다.
    if (line.vendorTransfer || !(line.shortageQuantity > 0)) continue;
    const draft = drafts.get(line.draftId);
    const orderedAt = line.orderedAt || (draft?.status === "sent" ? draft.sentAt || draft.updatedAt || line.createdAt : "");
    if (!orderedAt || !Number.isFinite(Date.parse(orderedAt))) continue;
    const day = kstDate(orderedAt);
    rows.push({
      lineId: line.id, skuId: normalizeSkuId(line.skuId), vendorName: line.vendorName || UNASSIGNED_VENDOR_NAME,
      productName: line.productName || "", optionLabel: line.optionLabel || "", modelName: line.modelName || "", barcode: line.barcode || "", imageUrl: line.imageUrl || "",
      orderedAt, month: day.slice(0, 7), orderedQuantity: line.shortageQuantity, receivedQuantity: line.receivedQuantity || 0,
      receivedAt: line.receivingCompletedAt || line.receivingConfirmedAt || line.receivingHistory?.at(-1)?.savedAt, state: historyState(line),
    });
  }
  return rows.sort((a, b) => b.orderedAt.localeCompare(a.orderedAt));
}

/** 쿠팡 쪽 기록(서플라이허브에서 모은 발주확정 원본·입고 이벤트)을 화면에서 쓰기 좋게 줄인 것. */
export interface CoupangConfirmedLine { orderNo: string; skuId: string; confirmedQuantity: number; expectedDate: string }
export interface CoupangInboundLine { orderNo: string; skuId: string; quantity: number; inboundDate: string }
export interface CoupangRecords { confirmed: CoupangConfirmedLine[]; inbound: CoupangInboundLine[] }

const clean = (value: unknown) => String(value ?? "").trim();
const dayOf = (value: unknown) => clean(value).match(/^(\d{4})[-.\/](\d{2})[-.\/](\d{2})/)?.slice(1, 4).join("-") || "";

export function extractCoupangRecords(store: Partial<Pick<PickingWaveStoreSnapshot, "supplierHubOriginalOrderLines" | "supplierHubInboundEvents">>): CoupangRecords {
  // 같은 발주서·SKU를 여러 번 모았으면 가장 최근에 모은 확정수량만 쓴다.
  const confirmed = new Map<string, CoupangConfirmedLine & { collectedAt: string }>();
  for (const line of store.supplierHubOriginalOrderLines || []) {
    const orderNo = clean(line.orderNo), skuId = normalizeSkuId(line.skuId), quantity = line.confirmedOrderQuantity;
    if (!orderNo || !skuId || quantity === null || !Number.isFinite(quantity)) continue;
    const key = JSON.stringify([orderNo, skuId]), prior = confirmed.get(key);
    if (prior && prior.collectedAt > clean(line.collectedAt)) continue;
    confirmed.set(key, { orderNo, skuId, confirmedQuantity: Math.max(0, quantity), expectedDate: dayOf(line.expectedDate), collectedAt: clean(line.collectedAt) });
  }
  // 입고 이벤트는 발주서·SKU·입고일·수량·구분 5가지가 같으면 한 건(누적입고 화면과 같은 기준).
  const inbound = new Map<string, CoupangInboundLine>();
  for (const event of store.supplierHubInboundEvents || []) {
    const quantity = Number(clean(event.quantity).replace(/,/g, ""));
    const orderNo = clean(event.orderNo), skuId = normalizeSkuId(event.skuId), inboundDate = dayOf(event.inboundDate);
    if (!orderNo || !skuId || !inboundDate || !Number.isFinite(quantity) || quantity <= 0) continue;
    inbound.set(JSON.stringify([orderNo, clean(event.skuId), clean(event.inboundDate), clean(event.quantity), clean(event.division)]), { orderNo, skuId, quantity, inboundDate });
  }
  return { confirmed: [...confirmed.values()].map(({ collectedAt: _c, ...line }) => line), inbound: [...inbound.values()] };
}

/** SKU별 합계(월별 또는 누적). 쿠팡 수량은 발주서 입고예정일이 있는 달로 묶고, 확정 기록이 없는 발주서의 입고는 입고일 달로 묶는다. */
export interface SkuOrderSummary {
  skuId: string; vendorNames: string[]; productName: string; optionLabel: string; modelName: string; imageUrl: string; barcode: string;
  vendorOrdered: number; warehouseReceived: number; vendorOpen: number;
  /** null = 이 기간에 쿠팡 발주확정 기록 없음 */
  coupangConfirmed: number | null; coupangReceived: number; coupangOpen: number | null; coupangUpcoming: number;
}

/** month: 'YYYY-MM'(그 달) 또는 'YYYY'(그 해) 또는 null(전체). */
export function summarizeBySku(rows: readonly VendorOrderHistoryRow[], coupang: CoupangRecords, month: string | null, today = kstDay(new Date().toISOString())): SkuOrderSummary[] {
  const result = new Map<string, SkuOrderSummary>();
  const entry = (skuId: string) => {
    let item = result.get(skuId);
    if (!item) { item = { skuId, vendorNames: [], productName: "", optionLabel: "", modelName: "", imageUrl: "", barcode: "", vendorOrdered: 0, warehouseReceived: 0, vendorOpen: 0, coupangConfirmed: null, coupangReceived: 0, coupangOpen: null, coupangUpcoming: 0 }; result.set(skuId, item); }
    return item;
  };
  const vendorSkus = new Set<string>();
  // 상품명·사진·거래처는 기간과 상관없이 그 SKU의 모든 발주 기록에서 채운다(2026-12-11: 다른 달에 주문하고
  // 이 달엔 쿠팡 발주만 있는 SKU가 '상품명 없음'으로 보이던 문제).
  const looks = new Map<string, Pick<SkuOrderSummary, "productName" | "optionLabel" | "modelName" | "imageUrl" | "barcode" | "vendorNames">>();
  for (const row of rows) {
    const look = looks.get(row.skuId) || { productName: "", optionLabel: "", modelName: "", imageUrl: "", barcode: "", vendorNames: [] };
    look.productName ||= row.productName; look.optionLabel ||= row.optionLabel; look.modelName ||= row.modelName; look.imageUrl ||= row.imageUrl; look.barcode ||= row.barcode;
    if (!look.vendorNames.includes(row.vendorName)) look.vendorNames.push(row.vendorName);
    looks.set(row.skuId, look);
  }
  const baseEntry = entry;
  const entryWithLook = (skuId: string) => {
    const item = baseEntry(skuId);
    const look = looks.get(skuId);
    if (look && !item.productName && !item.modelName) Object.assign(item, { productName: look.productName, optionLabel: look.optionLabel, modelName: look.modelName, imageUrl: look.imageUrl, barcode: look.barcode });
    if (look && !item.vendorNames.length) item.vendorNames = [...look.vendorNames];
    return item;
  };
  for (const row of rows) {
    vendorSkus.add(row.skuId);
    if (month && !row.month.startsWith(month)) continue;
    const item = entryWithLook(row.skuId);
    if (!item.vendorNames.includes(row.vendorName)) item.vendorNames.push(row.vendorName);
    item.vendorOrdered += row.orderedQuantity;
    item.warehouseReceived += row.receivedQuantity;
    if (row.state === "입고대기" || row.state === "일부입고" || row.state === "입고지연") item.vendorOpen += Math.max(0, row.orderedQuantity - row.receivedQuantity);
  }
  // 쿠팡 수량은 거래처에 한 번이라도 주문한 SKU만 보여 준다(이 화면의 목적).
  const confirmedByKey = new Map(coupang.confirmed.filter(line => vendorSkus.has(line.skuId)).map(line => [JSON.stringify([line.orderNo, line.skuId]), line]));
  const receivedByKey = new Map<string, number>();
  for (const event of coupang.inbound) {
    if (!vendorSkus.has(event.skuId)) continue;
    const key = JSON.stringify([event.orderNo, event.skuId]);
    const confirmedLine = confirmedByKey.get(key);
    const eventMonth = (confirmedLine?.expectedDate || event.inboundDate).slice(0, 7);
    if (month && !eventMonth.startsWith(month)) continue;
    entryWithLook(event.skuId).coupangReceived += event.quantity;
    receivedByKey.set(key, (receivedByKey.get(key) || 0) + event.quantity);
  }
  for (const [key, line] of confirmedByKey) {
    if (month && !line.expectedDate.slice(0, 7).startsWith(month)) continue;
    const item = entryWithLook(line.skuId);
    item.coupangConfirmed = (item.coupangConfirmed || 0) + line.confirmedQuantity;
    const remaining = Math.max(0, line.confirmedQuantity - (receivedByKey.get(key) || 0));
    // 입고예정일이 아직 안 지난 발주서는 미입고가 아니라 입고예정으로 따로 센다.
    if (line.expectedDate && line.expectedDate >= today) item.coupangUpcoming += remaining;
    else item.coupangOpen = (item.coupangOpen || 0) + remaining;
  }
  for (const item of result.values()) if (item.coupangConfirmed !== null && item.coupangOpen === null) item.coupangOpen = 0;
  return [...result.values()].sort((a, b) => b.vendorOrdered - a.vendorOrdered || a.skuId.localeCompare(b.skuId));
}

/** 같은 SKU를 이미 주문했거나 최근에 입고받아 창고에 남아 있는 기록(주문 전 카드 경고용). */
export interface DuplicateOrderWarning { openQuantity: number; openSince: string; recentReceivedQuantity: number; recentReceivedOn: string; coupangSentQuantity: number; remainingQuantity: number }

export const RECENT_RECEIVED_DAYS = 30;

/**
 * 2026-12-11: 최근 창고 입고분은 그 첫 입고일 이후 쿠팡에 입고된 수량을 빼고 남은 게 있을 때만 알린다
 * (쿠팡으로 다 나갔으면 다시 주문하는 게 맞다). 거래처 미입고(입고대기)는 항상 알린다.
 */
export function duplicateOrderWarnings(rows: readonly VendorOrderHistoryRow[], coupangInbound: readonly CoupangInboundLine[] = [], now = Date.now()): Map<string, DuplicateOrderWarning> {
  const result = new Map<string, DuplicateOrderWarning>();
  const since = now - RECENT_RECEIVED_DAYS * 86_400_000;
  const firstReceivedOn = new Map<string, string>();
  for (const row of rows) {
    const open = row.state === "입고대기" || row.state === "일부입고" || row.state === "입고지연" ? Math.max(0, row.orderedQuantity - row.receivedQuantity) : 0;
    const receivedRecently = row.receivedQuantity > 0 && Date.parse(row.receivedAt || row.orderedAt) >= since ? row.receivedQuantity : 0;
    if (!open && !receivedRecently) continue;
    const current = result.get(row.skuId) || { openQuantity: 0, openSince: "", recentReceivedQuantity: 0, recentReceivedOn: "", coupangSentQuantity: 0, remainingQuantity: 0 };
    if (open) {
      current.openQuantity += open;
      const day = kstDay(row.orderedAt);
      if (!current.openSince || day < current.openSince) current.openSince = day;
    }
    if (receivedRecently) {
      current.recentReceivedQuantity += receivedRecently;
      const day = kstDay(row.receivedAt || row.orderedAt);
      if (day > current.recentReceivedOn) current.recentReceivedOn = day;
      const first = firstReceivedOn.get(row.skuId);
      if (!first || day < first) firstReceivedOn.set(row.skuId, day);
    }
    result.set(row.skuId, current);
  }
  for (const [skuId, warning] of result) {
    if (!warning.recentReceivedQuantity) continue;
    const from = firstReceivedOn.get(skuId) || "";
    warning.coupangSentQuantity = coupangInbound.filter(event => event.skuId === skuId && event.inboundDate >= from).reduce((sum, event) => sum + event.quantity, 0);
    warning.remainingQuantity = Math.max(0, warning.recentReceivedQuantity - warning.coupangSentQuantity);
    if (!warning.remainingQuantity) { warning.recentReceivedQuantity = 0; if (!warning.openQuantity) result.delete(skuId); }
  }
  return result;
}

const shortDay = (day: string) => day.slice(5).replace("-", "/");
export function duplicateWarningText(warning: DuplicateOrderWarning | undefined): string {
  if (!warning) return "";
  const parts: string[] = [];
  if (warning.openQuantity) parts.push(`이미 주문함 ${shortDay(warning.openSince)} · ${warning.openQuantity}개 입고대기`);
  if (warning.recentReceivedQuantity) parts.push(`최근 입고 ${warning.recentReceivedQuantity}개 (${shortDay(warning.recentReceivedOn)})${warning.coupangSentQuantity ? ` · 쿠팡 입고 ${warning.coupangSentQuantity}개` : ""} · 창고에 남은 ${warning.remainingQuantity}개`);
  return parts.join(" / ");
}
