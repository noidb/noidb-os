/**
 * 2026-12-18 거래처 발주 '입고완료' → 제품DB 창고재고 합산.
 * - 발주 줄(lineId)마다 "지금까지 더한 수량"을 숨은 탭에 적어 같은 입고가 두 번 더해지지 않게 한다.
 * - 이 기능 전에 이미 받은 수량(입고완료 직전 receivedQuantity)은 더하지 않고 기준으로만 삼는다.
 * - 창고재고는 사용자가 직접 고치는 칸이라 지금 적힌 값에 더하기만 한다(빈칸은 0).
 * - 재등록 목록 탭(판매중지·실적저조·그 외 재등록)은 덮어쓰기 금지 규칙에 따라 건드리지 않는다.
 */
import { appendSheetRow, ensureHiddenSheet, fetchSheetRows, updateSheetCells } from "./google-sheets";
import { findProductRowAnyTab } from "./product-row-lookup";

export const WAREHOUSE_CREDIT_SHEET = "_WMS창고재고합산이력";
export const WAREHOUSE_CREDIT_HEADERS = ["발주라인ID", "SKU ID", "합산누계", "갱신일시", "메모"] as const;
const SKIP_TABS = new Set(["판매중지SKU", "실적저조SKU", "그 외 재등록SKU"]);

export type WarehouseCreditResult =
  | { status: "added"; added: number; stock: number }
  | { status: "unchanged" | "skipped"; reason: string };

export function creditDelta(creditedQty: number | null, previousReceived: number, nowReceived: number): number {
  const base = creditedQty === null ? Math.max(0, previousReceived) : creditedQty;
  return Math.max(0, Math.round(nowReceived)) - base;
}

export function nextWarehouseStock(current: string, delta: number): number {
  const parsed = Number(String(current ?? "").replace(/,/g, "").trim() || 0);
  return Math.max(0, (Number.isFinite(parsed) ? parsed : 0) + delta);
}

export async function creditWarehouseStock(input: { lineId: string; skuId: string; previousReceived: number; nowReceived: number }): Promise<WarehouseCreditResult> {
  await ensureHiddenSheet(WAREHOUSE_CREDIT_SHEET, [...WAREHOUSE_CREDIT_HEADERS]);
  const rows = await fetchSheetRows(WAREHOUSE_CREDIT_SHEET);
  const index = rows.findIndex((row, i) => i > 0 && String(row[0] ?? "") === input.lineId);
  const credited = index > 0 ? Number(rows[index][2]) || 0 : null;
  const delta = creditDelta(credited, input.previousReceived, input.nowReceived);
  const now = new Date().toISOString();
  const record = async (total: number, memo: string) => {
    if (index > 0) await updateSheetCells(WAREHOUSE_CREDIT_SHEET, [{ row: index + 1, col: 3, value: total }, { row: index + 1, col: 4, value: now }, { row: index + 1, col: 5, value: memo }]);
    else await appendSheetRow(WAREHOUSE_CREDIT_SHEET, [input.lineId, input.skuId, total, now, memo]);
  };
  const base = credited === null ? Math.max(0, input.previousReceived) : credited;
  if (delta <= 0) {
    if (credited === null) await record(base, "기준 기록(이전 입고분은 더하지 않음)");
    return { status: "unchanged", reason: "더할 수량이 없습니다." };
  }
  const match = await findProductRowAnyTab(input.skuId);
  if (!match) return { status: "skipped", reason: "제품DB에서 SKU를 찾지 못했습니다." };
  if (SKIP_TABS.has(match.sheetName)) return { status: "skipped", reason: `${match.sheetName} 탭은 재등록 목록이라 건드리지 않습니다.` };
  const column = match.headers.indexOf("창고재고");
  if (column < 0) return { status: "skipped", reason: `${match.sheetName} 탭에 '창고재고' 열이 없습니다.` };
  const stock = nextWarehouseStock(match.values[column], delta);
  // 기록을 먼저 남겨 두 번 눌러도 중복되지 않게 하고, 시트 쓰기가 실패하면 기록을 되돌린다.
  await record(base + delta, `+${delta} 창고재고 합산`);
  try {
    await updateSheetCells(match.sheetName, [{ row: match.rowNumber, col: column + 1, value: stock }]);
  } catch (error) {
    await record(base, "합산 실패로 되돌림").catch(() => undefined);
    throw error;
  }
  return { status: "added", added: delta, stock };
}
