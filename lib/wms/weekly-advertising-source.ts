import { readFile } from "node:fs/promises";
import path from "node:path";
import { fetchSheetRows } from "./google-sheets";
import { resolveWeeklyAdvertising, type VerifiedWeeklyAdvertisingOption, type WeeklyAdvertisingSelection } from "./weekly-advertising";
import { weeklySelectedCoupons } from "./weekly-work-state";
import type { WeeklyRun } from "./weekly-work-types";

/** Current Sheet cells are read fresh for preview, output and acknowledgment. */
export async function loadWeeklyAdvertisingSelection(run: WeeklyRun): Promise<WeeklyAdvertisingSelection> {
  const skuIds = weeklySelectedCoupons(run).map(item => item.skuId);
  if (!skuIds.length) return resolveWeeklyAdvertising([], []);
  const [rows, fallback] = await Promise.all([
    fetchSheetRows("제품DB", { valueRenderOption: "FORMULA" }),
    readFile(path.join(process.cwd(), "lib", "wms", "data", "weekly-advertising-option-ids.json"), "utf8").then(text => JSON.parse(text) as VerifiedWeeklyAdvertisingOption[])
      .catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }),
  ]);
  if (!Array.isArray(fallback)) throw new Error("광고 옵션 ID 연결 자료를 확인해 주세요.");
  return resolveWeeklyAdvertising(skuIds, rows, fallback);
}

export interface AdvertisingLinkDiagnosis {
  skuId: string;
  state: "linked" | "no-row" | "empty" | "link-without-option" | "conflict";
  /** 사용자에게 보여 줄 원인 한 줄. */
  reason: string;
  /** 해결 후보 한 줄. */
  suggestion: string;
  /** 제품DB에는 없고 이 탭에는 있을 때 탭 이름. */
  foundInTab?: string;
}
const OTHER_TABS = ["비관리SKU", "실적저조SKU", "판매중지SKU", "그 외 재등록SKU"];
const norm = (value: unknown) => String(value ?? "").trim();
const normHeader = (value: unknown) => norm(value).replace(/\s/g, "").toLowerCase();
/**
 * 2026-12-08: 광고 옵션ID '미연결' 원인 점검. 읽기만 한다(어떤 탭도 쓰지 않는다).
 * 제품DB에서 SKU ID로 줄을 찾고 옵션ID·제품링크 상태를 보고, 제품DB에 없으면 다른 탭에서 찾아 알려 준다.
 */
export async function diagnoseAdvertisingLinks(skuIds: string[]): Promise<AdvertisingLinkDiagnosis[]> {
  if (!skuIds.length) return [];
  const rows = await fetchSheetRows("제품DB", { valueRenderOption: "FORMULA" });
  const headings = (rows[0] || []).map(normHeader);
  const skuColumn = headings.indexOf("skuid");
  if (skuColumn < 0) throw new Error("제품DB의 SKU ID 열을 확인할 수 없습니다. 제품DB 연결을 확인해 주세요.");
  const linkColumns = headings.flatMap((name, index) => ["제품링크", "상품링크", "쿠팡url", "url", "링크"].includes(name) ? [index] : []);
  const optionColumns = headings.flatMap((name, index) => ["옵션id", "vendoritemid"].includes(name) ? [index] : []);
  const selection = resolveWeeklyAdvertising(skuIds, rows);
  const resolved = new Set(selection.resolved.map(item => item.skuId)), conflicting = new Set(selection.conflictingSkuIds);
  const wanted = new Set(skuIds);
  const dbRows = new Map<string, string[][]>();
  for (const row of rows.slice(1)) { const id = norm(row[skuColumn]); if (wanted.has(id)) dbRows.set(id, [...(dbRows.get(id) || []), row]); }
  const missingFromDb = skuIds.filter(id => !dbRows.has(id));
  const otherTab = new Map<string, string>();
  if (missingFromDb.length) {
    const results = await Promise.all(OTHER_TABS.map(tab => fetchSheetRows(tab).then(tabRows => ({ tab, tabRows })).catch(() => null)));
    for (const result of results) {
      if (!result) continue;
      const column = (result.tabRows[0] || []).map(normHeader).indexOf("skuid");
      if (column < 0) continue;
      for (const row of result.tabRows.slice(1)) { const id = norm(row[column]); if (missingFromDb.includes(id) && !otherTab.has(id)) otherTab.set(id, result.tab); }
    }
  }
  return skuIds.map(skuId => {
    if (resolved.has(skuId)) return { skuId, state: "linked" as const, reason: "옵션ID가 연결되어 있습니다.", suggestion: "" };
    if (conflicting.has(skuId)) return { skuId, state: "conflict" as const, reason: "제품DB에 서로 다른 옵션ID가 있거나 숫자가 아닌 값이 들어 있습니다.", suggestion: "제품DB에서 이 SKU의 옵션ID·제품링크를 하나로 정리해 주세요." };
    const found = dbRows.get(skuId);
    if (!found) {
      const tab = otherTab.get(skuId);
      return tab
        ? { skuId, state: "no-row" as const, foundInTab: tab, reason: `제품DB에는 없고 '${tab}' 탭에 있습니다.`, suggestion: "재등록·단종 대상이면 광고 대상이 아닙니다. 쿠폰만 받은 뒤 '광고 안 함'으로 정리하세요." }
        : { skuId, state: "no-row" as const, reason: "제품DB와 재등록·비관리 탭 어디에도 이 SKU ID가 없습니다.", suggestion: "SKU ID가 바뀌었는지 확인해 주세요. 쿠폰만 먼저 받고 광고는 나중에 처리할 수 있습니다." };
    }
    const hasLink = found.some(row => linkColumns.some(index => norm(row[index])));
    const hasOption = found.some(row => optionColumns.some(index => norm(row[index])));
    if (hasLink && !hasOption) return { skuId, state: "link-without-option" as const, reason: "제품링크는 있는데 링크에 vendorItemId(옵션ID)가 없고 옵션ID 칸도 비어 있습니다.", suggestion: "제품DB의 옵션ID 칸에 쿠팡 옵션ID를 채우거나, 옵션ID가 들어 있는 쿠팡 상품 주소로 제품링크를 갱신해 주세요." };
    return { skuId, state: "empty" as const, reason: "제품DB에 행은 있지만 옵션ID와 제품링크가 모두 비어 있습니다(신규·재등록 SKU는 쿠팡 승인 뒤에 채워집니다).", suggestion: "쿠팡 승인·제품링크 갱신 뒤 '광고 옵션ID 다시 확인'을 누르세요. 지금은 쿠폰만 받을 수 있습니다." };
  });
}
