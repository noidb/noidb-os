import { fetchSheetRows, updateSheetCells } from "../google-sheets";
import { FIELD_HEADER_CANDIDATES, PRODUCT_DB_SHEET_NAME, normalizeSkuId } from "../product-catalog";

/**
 * 거래처 발주를 한 번이라도 한 SKU는 제품DB 현재상태를 '정상'으로 바꾼다(사용자 요청 2026-12-11).
 * - 제품DB 탭만 고친다. 판매중지SKU·실적저조SKU·그 외 재등록SKU 등 다른 탭은 읽지도 쓰지도 않는다(줄 이동 없음).
 * - 현재상태가 과재고·마케팅필요(글자 포함)·빈칸인 줄만 바꾼다. 단종·판매중지·재등록파일생성·승인대기 등은 그대로 둔다.
 */
export interface MarkNormalResult {
  success: boolean;
  dryRun: boolean;
  changed: { skuId: string; productName: string; before: string }[];
  alreadyNormal: number;
  skipped: { skuId: string; productName: string; status: string }[];
  notInProductDb: string[];
  error?: string;
}

const squash = (value: string) => value.replace(/\s+/g, "");
export const NORMAL_STATUS = "정상";
export function shouldBecomeNormal(status: string): boolean {
  const value = squash(status);
  return !value || value.includes("과재고") || value.includes("마케팅");
}

export async function markVendorOrderedSkusNormal(skuIds: readonly string[], dryRun: boolean): Promise<MarkNormalResult> {
  const wanted = new Set(skuIds.map(normalizeSkuId).filter(Boolean));
  const empty: MarkNormalResult = { success: true, dryRun, changed: [], alreadyNormal: 0, skipped: [], notInProductDb: [] };
  if (!wanted.size) return empty;
  const rows = await fetchSheetRows(PRODUCT_DB_SHEET_NAME, { valueRenderOption: "FORMATTED_VALUE" });
  if (!rows.length) return { ...empty, success: false, error: "제품DB를 읽을 수 없습니다." };
  const headerRowIndex = rows.slice(0, 5).findIndex(row => (row || []).some(cell => String(cell ?? "").trim() === "SKU ID"));
  if (headerRowIndex < 0) return { ...empty, success: false, error: "제품DB에서 'SKU ID' 열을 찾지 못했습니다." };
  const headers = rows[headerRowIndex].map(value => String(value ?? "").trim());
  const skuColumn = headers.indexOf("SKU ID");
  const statusColumn = headers.findIndex(h => FIELD_HEADER_CANDIDATES.currentStatus.includes(h));
  const nameColumn = headers.findIndex(h => FIELD_HEADER_CANDIDATES.productName.includes(h));
  if (statusColumn < 0) return { ...empty, success: false, error: "제품DB에 '현재상태' 열이 없습니다." };
  const result: MarkNormalResult = { ...empty };
  const found = new Set<string>();
  const updates: { row: number; col: number; value: string }[] = [];
  rows.forEach((row, index) => {
    if (index <= headerRowIndex) return;
    const skuId = normalizeSkuId(row?.[skuColumn]);
    if (!skuId || !wanted.has(skuId)) return;
    found.add(skuId);
    const status = String(row?.[statusColumn] ?? "").trim();
    const productName = nameColumn >= 0 ? String(row?.[nameColumn] ?? "").trim() : "";
    if (squash(status) === NORMAL_STATUS) { result.alreadyNormal += 1; return; }
    if (!shouldBecomeNormal(status)) { result.skipped.push({ skuId, productName, status }); return; }
    result.changed.push({ skuId, productName, before: status });
    updates.push({ row: index + 1, col: statusColumn + 1, value: NORMAL_STATUS });
  });
  result.notInProductDb = [...wanted].filter(skuId => !found.has(skuId));
  if (!dryRun && updates.length) await updateSheetCells(PRODUCT_DB_SHEET_NAME, updates);
  return result;
}
