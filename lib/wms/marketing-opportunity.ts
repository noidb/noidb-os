import { promises as fs } from "node:fs";
import path from "node:path";
import { get, put } from "@vercel/blob";
import { fetchSheetRows } from "./google-sheets";
import { expandMarketingExclusions, marketingExcludedListed } from "./marketing-permanent-exclusions";
import { readWeeklyWorkspace } from "./weekly-work-store";

/**
 * 2026-12-18 쿠폰 자동 분류(사용자 요청: 광고는 당분간 안 함, 쿠폰부터).
 * 쿠팡 광고센터 '상품 기회 탐색'(확장이 전부 읽음) + 제품DB를 합쳐 상품을 세 묶음으로 나눈다.
 *  - hot  잘 팔림: 최근 14일 매출 있음(품절이면 '판매로 품절' → 발주 늘리기·파트너스 홍보 대상). 쿠폰 기본 안 검.
 *  - slow 재고 많고 안 나감: 쿠팡 재고 SLOW_STOCK개 이상 + 14일 매출 0 → 쿠폰 기본 20%(업무 규칙).
 *  - rest 그 외.
 * 쿠팡 쪽은 읽기만 한다. 쿠폰 파일은 사용자가 쿠팡에 올린다(자동 업로드는 다음 단계).
 */
export const SLOW_STOCK = 10;
export const DEFAULT_COUPON_RATE = 20;

export interface OpportunityItem {
  vendorItemId: string; productId: string; itemId: string; name: string; price: number; stock: number; soldOut: boolean;
  search7: number; clicks7: number; cart7: number; sales7: number; sales14: number; reviews: number; rating: number; isAd: boolean; image: string;
}
export interface OpportunitySnapshot {
  capturedAt: string; dataBasis: { startDate?: string; endDate?: string } | null; totalCount: number; items: OpportunityItem[];
  /** 사용자가 화면에서 바꾼 SKU별 할인율(0 = 쿠폰 안 검). 새로 읽어도 유지된다. */
  rates?: Record<string, number>;
}
export type OpportunityGroup = "hot" | "slow" | "rest";
export interface OpportunityRow extends OpportunityItem {
  skuId: string; modelName: string; productName: string; status: string; group: OpportunityGroup; rate: number; note: string; supplyEnded: boolean;
  /** 제품DB '원가(부가세포함)'·'최근쿠팡공급가'(부가세 포함). 없으면 null. 마진 = 공급가 − 원가 (2026-12-19 신고 요청). */
  cost: number | null; supplyPrice: number | null; margin: number | null;
}
export interface OpportunityView {
  capturedAt: string | null; dataBasis: OpportunitySnapshot["dataBasis"]; totalCount: number;
  rows: OpportunityRow[]; endedRows: { skuId: string; name: string }[]; unlinkedCount: number; excludedCount: number; slowStock: number; defaultRate: number;
}

const BLOB_PATH = "noidb-wms/marketing-opportunity/v1/latest.json";
const LOCAL_PATH = process.env.WMS_MARKETING_OPPORTUNITY_FILE || path.join(process.cwd(), ".secrets", "marketing-opportunity.json");
const useBlob = () => Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);

export async function readOpportunitySnapshot(): Promise<OpportunitySnapshot | null> {
  let text: string | null = null;
  if (useBlob()) {
    const result = await get(BLOB_PATH, { access: "private", useCache: false }).catch(() => null);
    if (result && result.statusCode === 200) text = await new Response(result.stream).text();
  } else {
    text = await fs.readFile(LOCAL_PATH, "utf8").catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; });
  }
  if (!text) return null;
  const value = JSON.parse(text) as OpportunitySnapshot;
  return value && Array.isArray(value.items) ? value : null;
}
export async function writeOpportunitySnapshot(value: OpportunitySnapshot): Promise<void> {
  const body = JSON.stringify(value);
  if (useBlob()) { await put(BLOB_PATH, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" }); return; }
  await fs.mkdir(path.dirname(LOCAL_PATH), { recursive: true });
  await fs.writeFile(LOCAL_PATH, body, "utf8");
}

const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const text = (value: unknown, max: number) => String(value ?? "").slice(0, max);
/** 확장이 보낸 자료를 검사해 필요한 칸만 남긴다. */
export function cleanOpportunityPayload(raw: unknown): Omit<OpportunitySnapshot, "capturedAt" | "rates" | "supplyEnded"> {
  const value = raw as { items?: unknown; totalCount?: unknown; dataBasis?: { startDate?: unknown; endDate?: unknown } | null };
  if (!value || !Array.isArray(value.items) || !value.items.length || value.items.length > 20000) throw new Error("상품 기회 탐색 자료가 비어 있거나 너무 큽니다.");
  const items = value.items.map(item => {
    const v = item as Record<string, unknown>;
    return { vendorItemId: text(v.vendorItemId, 20), productId: text(v.productId, 20), itemId: text(v.itemId, 20), name: text(v.name, 200),
      price: num(v.price), stock: num(v.stock), soldOut: v.soldOut === true, search7: num(v.search7), clicks7: num(v.clicks7), cart7: num(v.cart7),
      sales7: num(v.sales7), sales14: num(v.sales14), reviews: num(v.reviews), rating: num(v.rating), isAd: v.isAd === true, image: text(v.image, 300) };
  }).filter(item => /^\d+$/.test(item.vendorItemId));
  if (!items.length) throw new Error("옵션ID가 있는 상품이 없습니다.");
  const basis = value.dataBasis && typeof value.dataBasis === "object" ? { startDate: text(value.dataBasis.startDate, 10), endDate: text(value.dataBasis.endDate, 10) } : null;
  return { items, totalCount: num(value.totalCount) || items.length, dataBasis: basis };
}

const norm = (value: unknown) => String(value ?? "").trim();
const head = (value: unknown) => norm(value).replace(/\s/g, "").toLowerCase();
interface DbRow { skuId: string; modelName: string; productName: string; status: string; cost: number | null; supplyPrice: number | null }
const money = (value: unknown): number | null => { const n = Number(String(value ?? "").replace(/[,\s원₩]/g, "")); return Number.isFinite(n) && n > 0 ? n : null; };
/** 제품DB에서 옵션ID(또는 제품링크의 vendorItemId) → SKU 줄. */
async function productDbByOptionId(): Promise<Map<string, DbRow>> {
  const rows = await fetchSheetRows("제품DB", { valueRenderOption: "FORMULA" });
  const h = (rows[0] || []).map(head);
  const col = (...names: string[]) => h.findIndex(name => names.includes(name));
  const sku = col("skuid"); if (sku < 0) throw new Error("제품DB의 SKU ID 열을 찾지 못했습니다.");
  const options = h.flatMap((name, index) => ["옵션id", "vendoritemid"].includes(name) ? [index] : []);
  const links = h.flatMap((name, index) => ["제품링크", "상품링크", "쿠팡url", "url", "링크"].includes(name) ? [index] : []);
  const model = col("모델명/품번", "모델명", "품번"), product = col("상품명", "제품명"), status = col("현재상태");
  const costCol = col("원가(부가세포함)", "원가(부가세포함)"), supplyCol = col("최근쿠팡공급가");
  const map = new Map<string, DbRow>();
  for (const row of rows.slice(1)) {
    const skuId = norm(row[sku]); if (!skuId) continue;
    const ids = new Set<string>();
    for (const index of options) { const id = norm(row[index]).replace(/\.0+$/, ""); if (/^\d+$/.test(id)) ids.add(id); }
    for (const index of links) { const found = norm(row[index]).match(/vendorItemId=(\d+)/i); if (found) ids.add(found[1]); }
    const value = { skuId, modelName: model >= 0 ? norm(row[model]) : "", productName: product >= 0 ? norm(row[product]) : "", status: status >= 0 ? norm(row[status]) : "", cost: costCol >= 0 ? money(row[costCol]) : null, supplyPrice: supplyCol >= 0 ? money(row[supplyCol]) : null };
    for (const id of ids) if (!map.has(id)) map.set(id, value);
  }
  return map;
}

export function classifyOpportunity(item: OpportunityItem): { group: OpportunityGroup; note: string } {
  if (item.sales14 > 0) return { group: "hot", note: item.soldOut || item.stock <= 0 ? "판매로 품절 · 발주 늘리기" : item.stock < SLOW_STOCK ? "잘 팔림 · 재고 적음" : "잘 팔림" };
  if (item.stock >= SLOW_STOCK) return { group: "slow", note: item.clicks7 > 0 ? `클릭 ${item.clicks7}·판매 0` : "노출만·클릭 0" };
  return { group: "rest", note: item.soldOut || item.stock <= 0 ? "품절·판매 없음" : "재고 적고 판매 없음" };
}

export async function buildOpportunityView(snapshot: OpportunitySnapshot | null): Promise<OpportunityView> {
  const base = { slowStock: SLOW_STOCK, defaultRate: DEFAULT_COUPON_RATE };
  if (!snapshot) return { capturedAt: null, dataBasis: null, totalCount: 0, rows: [], endedRows: [], unlinkedCount: 0, excludedCount: 0, ...base };
  const [db, workspace] = await Promise.all([productDbByOptionId(), readWeeklyWorkspace().catch(() => null)]);
  const dbRows = [...new Map([...db.values()].map(row => [row.skuId, row])).values()];
  const excluded = expandMarketingExclusions(dbRows, marketingExcludedListed(workspace?.marketingExcludedSkuIds)).skuIds;
  const endedSet = new Set((workspace?.supplyEndedSkuIds || []).map(item => item.skuId));
  let unlinked = 0, excludedCount = 0;
  const rows: OpportunityRow[] = [];
  const endedRows: { skuId: string; name: string }[] = [];
  for (const item of snapshot.items) {
    const row = db.get(item.vendorItemId);
    if (!row) { unlinked++; continue; }
    // 업무 규칙: 단종 분류·마케팅 제외(같은 모델 전부)는 쿠폰 대상에서 뺀다. 제품DB 줄만 본다(재등록·단종 탭 SKU는 여기 안 나옴).
    if (/단종/.test(row.status) || excluded.has(row.skuId)) { excludedCount++; continue; }
    // 공급종료 표시(2026-12-18): 거래처에서 단종됐지만 창고 재고가 남은 SKU. 잘 팔림·쿠폰(소진용 포함) 어디에도 안 나온다. 해제는 화면 위 '공급종료 N개'에서.
    if (endedSet.has(row.skuId)) { if (!endedRows.some(e => e.skuId === row.skuId)) endedRows.push({ skuId: row.skuId, name: item.name }); continue; }
    const { group, note } = classifyOpportunity(item);
    const saved = snapshot.rates?.[row.skuId];
    const rate = Number.isInteger(saved) ? saved! : group === "slow" ? DEFAULT_COUPON_RATE : 0;
    const margin = row.cost !== null && row.supplyPrice !== null ? row.supplyPrice - row.cost : null;
    rows.push({ ...item, ...row, name: item.name, group, rate, note, supplyEnded: false, margin });
  }
  const order: Record<OpportunityGroup, number> = { hot: 0, slow: 1, rest: 2 };
  rows.sort((a, b) => order[a.group] - order[b.group] || (a.group === "slow" ? b.stock - a.stock : b.sales14 - a.sales14) || b.search7 - a.search7);
  return { capturedAt: snapshot.capturedAt, dataBasis: snapshot.dataBasis, totalCount: snapshot.totalCount, rows, endedRows, unlinkedCount: unlinked, excludedCount, ...base };
}
