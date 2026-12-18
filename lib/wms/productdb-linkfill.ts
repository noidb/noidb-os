import { fetchSheetRows, updateSheetCells, type SheetCellUpdate } from "./google-sheets";

/**
 * 2026-12-18 제품DB 제품링크·노출상품ID·옵션ID·쿠팡 노출가·쿠팡재고 자동 채우기.
 * 확장이 광고센터 'SKU ID 검색'(cmg-api/vendoritems?searchBy=sku)으로 SKU마다 읽어 온 값을 SKU ID로 맞춘다.
 *  - 제품링크: 비었거나 쿠팡 값과 다르면 새 값으로 바꾼다(사용자: 오래된 상품에 틀린 링크가 있음). 쿠팡에서 못 찾은 SKU는 건드리지 않는다.
 *  - 노출상품ID·옵션ID: 새 링크 값으로 같이 맞춘다. 다른 SKU 줄이 이미 그 옵션ID를 갖고 있으면 그 줄은 건너뛴다(옵션ID 중복 금지).
 *  - 쿠팡 노출가·쿠팡재고: 쿠팡 최신 값.
 *  - 창고재고·제조국명·패키지 등 나머지 칸은 건드리지 않는다. 제품DB 탭만 다룬다(재등록 목록 탭은 손대지 않음).
 */
export interface LinkfillItem { sku: string; productId: string; itemId: string; vendorItemId: string; price: number; stock: number | null }
export interface LinkfillPayload { items: LinkfillItem[]; notFound: string[]; ambiguous: string[]; failed: string[] }
export interface LinkfillChange { sku: string; oldLink: string; newLink: string }
export interface LinkfillResult {
  checked: number; linkChanged: number; linkFilled: number; optionIdSet: number; productIdSet: number; priceSet: number; stockSet: number;
  skippedDuplicateOption: { sku: string; vendorItemId: string; otherSku: string }[];
  notFound: string[]; ambiguous: string[]; failed: string[]; missingRows: string[]; changes: LinkfillChange[];
}

const squash = (value: unknown) => String(value ?? "").replace(/\s+/g, "");
const text = (value: unknown) => String(value ?? "").trim();
const digits = (value: unknown, max = 20) => { const v = text(value).replace(/\.0+$/, ""); return /^\d{1,20}$/.test(v) && v.length <= max ? v : ""; };
export const buildProductLink = (item: Pick<LinkfillItem, "productId" | "itemId" | "vendorItemId">) => `https://www.coupang.com/vp/products/${item.productId}?itemId=${item.itemId}&vendorItemId=${item.vendorItemId}`;
export function parseProductLink(link: string): { productId: string; itemId: string; vendorItemId: string } {
  return { productId: link.match(/products\/(\d+)/)?.[1] || "", itemId: link.match(/[?&]itemId=(\d+)/)?.[1] || "", vendorItemId: link.match(/vendorItemId=(\d+)/)?.[1] || "" };
}

async function readDb() {
  const rows = await fetchSheetRows("제품DB", { valueRenderOption: "FORMULA" });
  const headers = (rows[0] || []).map(squash);
  const col = (...names: string[]) => headers.findIndex(h => names.includes(h));
  const c = { status: col("현재상태"), sku: col("SKUID"), link: col("제품링크"), product: col("노출상품ID"), option: col("옵션ID"), price: col("쿠팡노출가"), stock: col("쿠팡재고", "재고현황") };
  if (c.sku < 0 || c.link < 0 || c.product < 0 || c.option < 0) throw new Error("제품DB에서 SKU ID·제품링크·노출상품ID·옵션ID 열을 찾지 못했습니다.");
  return { rows, c };
}

/** 쿠팡에서 읽어 볼 SKU 목록(단종 분류 제외). */
export async function linkfillTargets(): Promise<string[]> {
  const { rows, c } = await readDb();
  const skus = new Set<string>();
  for (const row of rows.slice(1)) {
    const sku = digits(row[c.sku]);
    if (!sku || (c.status >= 0 && /단종/.test(text(row[c.status])))) continue;
    skus.add(sku);
  }
  return [...skus];
}

export function cleanLinkfillPayload(value: unknown): LinkfillPayload {
  const v = (value || {}) as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x.map(String).filter(s => /^\d+$/.test(s)).slice(0, 30000) : []);
  const items = (Array.isArray(v.items) ? v.items : []).map((raw: any) => ({
    sku: digits(raw?.sku), productId: digits(raw?.productId), itemId: digits(raw?.itemId), vendorItemId: digits(raw?.vendorItemId),
    price: Number.isFinite(Number(raw?.price)) ? Math.max(0, Math.round(Number(raw.price))) : 0,
    stock: raw?.stock === null || raw?.stock === undefined || !Number.isFinite(Number(raw.stock)) ? null : Math.max(0, Math.round(Number(raw.stock))),
  })).filter((i: LinkfillItem) => i.sku && i.productId && i.itemId && i.vendorItemId);
  return { items, notFound: list(v.notFound), ambiguous: list(v.ambiguous), failed: list(v.failed) };
}

export async function applyLinkfill(payload: LinkfillPayload): Promise<LinkfillResult> {
  const { rows, c } = await readDb();
  const bySku = new Map<string, number>(); // SKU → 시트 행 번호(1부터)
  const optionOwner = new Map<string, string>();
  rows.forEach((row, index) => {
    if (index === 0) return;
    const sku = digits(row[c.sku]); if (!sku) return;
    if (!bySku.has(sku)) bySku.set(sku, index + 1);
    const option = digits(row[c.option]); if (option && !optionOwner.has(option)) optionOwner.set(option, sku);
  });
  const result: LinkfillResult = { checked: payload.items.length, linkChanged: 0, linkFilled: 0, optionIdSet: 0, productIdSet: 0, priceSet: 0, stockSet: 0, skippedDuplicateOption: [], notFound: payload.notFound, ambiguous: payload.ambiguous, failed: payload.failed, missingRows: [], changes: [] };
  const updates: SheetCellUpdate[] = [];
  for (const item of payload.items) {
    const rowNo = bySku.get(item.sku);
    if (!rowNo) { result.missingRows.push(item.sku); continue; }
    const row = rows[rowNo - 1];
    const owner = optionOwner.get(item.vendorItemId);
    if (owner && owner !== item.sku) { result.skippedDuplicateOption.push({ sku: item.sku, vendorItemId: item.vendorItemId, otherSku: owner }); continue; }
    optionOwner.set(item.vendorItemId, item.sku);
    const oldLink = text(row[c.link]);
    const now = parseProductLink(oldLink);
    const same = now.productId === item.productId && now.itemId === item.itemId && now.vendorItemId === item.vendorItemId;
    if (!same) {
      const newLink = buildProductLink(item);
      updates.push({ row: rowNo, col: c.link + 1, value: newLink });
      result.changes.push({ sku: item.sku, oldLink, newLink });
      if (oldLink) result.linkChanged++; else result.linkFilled++;
    }
    if (digits(row[c.option]) !== item.vendorItemId) { updates.push({ row: rowNo, col: c.option + 1, value: Number(item.vendorItemId) }); result.optionIdSet++; }
    if (digits(row[c.product]) !== item.productId) { updates.push({ row: rowNo, col: c.product + 1, value: Number(item.productId) }); result.productIdSet++; }
    if (c.price >= 0 && item.price > 0 && Number(text(row[c.price]).replace(/[^\d.-]/g, "")) !== item.price) { updates.push({ row: rowNo, col: c.price + 1, value: item.price }); result.priceSet++; }
    if (c.stock >= 0 && item.stock !== null && text(row[c.stock]) !== String(item.stock)) { updates.push({ row: rowNo, col: c.stock + 1, value: item.stock }); result.stockSet++; }
  }
  for (let start = 0; start < updates.length; start += 400) await updateSheetCells("제품DB", updates.slice(start, start + 400));
  return result;
}
