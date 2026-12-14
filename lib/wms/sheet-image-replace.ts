import { colorCode } from "@/lib/excel/common";
import { uploadImageToDriveOAuth } from "./google-drive-user";
import { appendSheetRows, ensureHiddenSheet, fetchSpreadsheetTabs, PROTECTED_REREGISTRATION_TABS, updateSheetCells } from "./google-sheets";
import { batchGet } from "./product-row-lookup";

/**
 * 2026-12-14 구글시트 이미지 변경(전 탭): 등록화면 5번 옵션 사진(모델SKU별)으로, 같은 상품 줄의 '이미지' 칸만 모든 탭에서 바꾼다.
 * - 다른 칸은 절대 쓰지 않는다. 새 행 추가·행 이동·삭제 없음.
 * - 먼저 미리보기(읽기만)로 바뀔 탭·행·이전 사진을 보여 주고, 사용자가 체크한 줄만 바꾼다.
 * - 재등록 목록 탭(판매중지·실적저조·그 외 재등록)은 기본 체크 해제. 사용자가 체크해야만 바뀐다.
 * - 바꾸기 직전 행의 모델SKU·모델명이 미리보기 때와 같은지 다시 확인하고, 이전 이미지 수식을 숨은 탭에 먼저 기록한다(기록 실패 시 중단).
 */

export const IMAGE_LOG_TAB = "이미지변경기록";
const IMAGE_LOG_HEADERS = ["기록시각", "탭", "행번호", "모델SKU(시트)", "SKU ID", "새 사진 기준 모델SKU", "이전 이미지", "새 이미지"];
const SKIP_TABS = new Set([IMAGE_LOG_TAB, "재고과다_덮어쓰기기록"]);
const HEADER_SCAN_ROWS = 5;

export type ImageTarget = { modelSku: string; color: string; size?: string };

export type ImageReplaceCandidate = {
  tab: string;
  row: number;
  rowSku: string;
  rowModel: string;
  rowColor: string;
  skuId: string;
  targetSku: string;
  reason: string;
  before: string;
  protectedTab: boolean;
  ambiguous: boolean;
  /** 미리보기 화면에서 처음부터 체크할지 */
  checked: boolean;
};

type TabInfo = { tab: string; rows: string[][]; headerRow: number; col: Record<"image" | "sku" | "model" | "color" | "size" | "skuId", number> };

const norm = (value: unknown) => String(value ?? "").trim();
const low = (value: unknown) => norm(value).toLowerCase();

function readTab(tab: string, rows: string[][]): TabInfo | null {
  for (let index = 0; index < Math.min(HEADER_SCAN_ROWS, rows.length); index++) {
    const headers = (rows[index] || []).map(norm);
    const image = headers.indexOf("이미지");
    const sku = headers.indexOf("모델SKU");
    const model = headers.indexOf("모델명/품번");
    if (image < 0 || (sku < 0 && model < 0)) continue;
    const size = ["주얼리사이즈", "사이즈"].map(name => headers.indexOf(name)).find(c => c >= 0) ?? -1;
    return { tab, rows, headerRow: index, col: { image, sku, model, color: headers.indexOf("색상"), size, skuId: headers.indexOf("SKU ID") } };
  }
  return null;
}

/** um2019121 → [um2019121, m2019121(앞 글자 뺀 예전 이름)], 재등록 전 모델명도 함께. */
export function modelAliases(model: string, extra: string[] = []) {
  const base = low(model);
  const out = new Set<string>([base, ...extra.map(low)].filter(Boolean));
  if (/^[a-z]{2}\d{4,}$/.test(base)) out.add(base.slice(1));
  return [...out];
}

/** 옛 색상 코드(S·SS=실버, SG=골드)도 새 코드로 읽는다. */
function codeFromSkuTail(tail: string) {
  const t = tail.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (/^SS/.test(t) || (/^S(?![A-Z])/.test(t) && !/^SI/.test(t))) return "SI";
  if (/^SG/.test(t)) return "GO";
  return t.replace(/\d+$/, "");
}

function rowMatches(info: TabInfo, index: number, target: ImageTarget, aliases: string[]) {
  const row = info.rows[index] || [];
  const rowSku = info.col.sku >= 0 ? low(row[info.col.sku]) : "";
  const rowModel = info.col.model >= 0 ? low(row[info.col.model]) : "";
  if (rowSku && rowSku === low(target.modelSku)) return "모델SKU 일치";
  const alias = aliases.find(name => rowModel === name || (rowSku && rowSku.startsWith(name) && !/^\d/.test(rowSku.slice(name.length))));
  if (!alias) return "";
  const want = colorCode(target.color);
  const rowColor = info.col.color >= 0 ? norm(row[info.col.color]) : "";
  const tail = rowSku.startsWith(alias) ? rowSku.slice(alias.length) : "";
  const have = rowColor ? colorCode(rowColor) : tail ? codeFromSkuTail(tail) : "";
  if (!have || have !== want) return "";
  if (target.size && info.col.size >= 0) {
    const rowSize = norm(row[info.col.size]).replace(/[^0-9a-z]/gi, "").toLowerCase();
    if (rowSize && rowSize !== target.size.replace(/[^0-9a-z]/gi, "").toLowerCase()) return "";
  }
  return alias === low(target.modelSku).slice(0, alias.length) ? "같은 모델·색상 일치" : `예전 모델명(${alias})·색상 일치`;
}

async function loadTabs() {
  // '_'로 시작하는 숨은 이력·백업 탭과 기록 탭은 보지 않는다(백업 사진까지 바꾸면 되돌릴 수 없음).
  const tabs = (await fetchSpreadsheetTabs()).map(tab => tab.title).filter(title => !SKIP_TABS.has(title) && !title.startsWith("_") && !/백업|기록|이력/.test(title));
  const values = await batchGet(tabs, "FORMULA");
  return tabs.map(tab => readTab(tab, values.get(tab) || [])).filter((info): info is TabInfo => Boolean(info));
}

export async function previewSheetImageReplace(model: string, targets: ImageTarget[], extraModels: string[] = []) {
  const aliases = modelAliases(model, extraModels);
  const candidates: ImageReplaceCandidate[] = [];
  const notFound = new Set(targets.map(target => target.modelSku));
  for (const info of await loadTabs()) {
    for (const target of targets) {
      const hits: { index: number; reason: string }[] = [];
      for (let index = info.headerRow + 1; index < info.rows.length; index++) {
        const reason = rowMatches(info, index, target, aliases);
        if (reason) hits.push({ index, reason });
      }
      // 모델SKU가 똑같은 줄이 있으면 그 줄만 쓴다. 색상으로만 맞춘 후보가 여러 줄이면 애매하다고 표시하고 체크하지 않는다.
      const exact = hits.filter(hit => hit.reason === "모델SKU 일치");
      const chosen = exact.length ? exact : hits;
      const ambiguous = !exact.length && chosen.length > 1;
      for (const hit of chosen) {
        const row = info.rows[hit.index] || [];
        const protectedTab = PROTECTED_REREGISTRATION_TABS.has(info.tab);
        notFound.delete(target.modelSku);
        candidates.push({
          tab: info.tab, row: hit.index + 1,
          rowSku: info.col.sku >= 0 ? norm(row[info.col.sku]) : "",
          rowModel: info.col.model >= 0 ? norm(row[info.col.model]) : "",
          rowColor: info.col.color >= 0 ? norm(row[info.col.color]) : "",
          skuId: info.col.skuId >= 0 ? norm(row[info.col.skuId]) : "",
          targetSku: target.modelSku,
          reason: ambiguous ? `${hit.reason} · 후보 ${chosen.length}줄(직접 확인)` : hit.reason,
          before: norm(row[info.col.image]),
          protectedTab, ambiguous,
          checked: !protectedTab && !ambiguous,
        });
      }
    }
  }
  return { candidates, notFound: [...notFound] };
}

export type ImageReplacePick = { tab: string; row: number; rowSku: string; rowModel: string; targetSku: string };

function dataUrlParts(dataUrl: string) {
  const match = dataUrl.match(/^data:(image\/[a-z+.-]+);base64,(.+)$/i);
  if (!match) return null;
  return { mimeType: match[1], buffer: Buffer.from(match[2], "base64") };
}

export async function applySheetImageReplace(picks: ImageReplacePick[], images: Record<string, string>) {
  if (!picks.length) throw new Error("바꿀 줄을 하나 이상 체크해 주세요.");
  const tabs = new Map((await loadTabs()).map(info => [info.tab, info]));
  const ready: (ImageReplacePick & { info: TabInfo; before: string; skuId: string })[] = [];
  const skipped: string[] = [];
  for (const pick of picks) {
    const info = tabs.get(pick.tab);
    const row = info?.rows[pick.row - 1];
    if (!info || !row || pick.row - 1 <= info.headerRow) { skipped.push(`${pick.tab} ${pick.row}행(탭·행 없음)`); continue; }
    const nowSku = info.col.sku >= 0 ? norm(row[info.col.sku]) : "";
    const nowModel = info.col.model >= 0 ? norm(row[info.col.model]) : "";
    if (low(nowSku) !== low(pick.rowSku) || low(nowModel) !== low(pick.rowModel)) { skipped.push(`${pick.tab} ${pick.row}행(확인 뒤 줄이 바뀜)`); continue; }
    if (!images[pick.targetSku]) { skipped.push(`${pick.tab} ${pick.row}행(${pick.targetSku} 사진 없음)`); continue; }
    ready.push({ ...pick, info, before: norm(row[info.col.image]), skuId: info.col.skuId >= 0 ? norm(row[info.col.skuId]) : "" });
  }
  if (!ready.length) throw new Error(`바꿀 수 있는 줄이 없습니다. 시트는 변경하지 않았습니다. (${skipped.join(", ")})`);

  // 같은 사진은 한 번만 드라이브(NOID-B WMS 상품이미지)에 올린다.
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "_");
  const formulas: Record<string, string> = {};
  for (const sku of [...new Set(ready.map(item => item.targetSku))]) {
    const parts = dataUrlParts(images[sku]);
    if (!parts) throw new Error(`${sku} 사진 형식이 올바르지 않습니다. 시트는 변경하지 않았습니다.`);
    const uploaded = await uploadImageToDriveOAuth(parts.buffer, `${sku}_${stamp}.jpg`, parts.mimeType);
    formulas[sku] = `=IMAGE("${uploaded.url}",4,80,80)`;
  }

  const logStamp = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
  try {
    await ensureHiddenSheet(IMAGE_LOG_TAB, IMAGE_LOG_HEADERS);
    await appendSheetRows(IMAGE_LOG_TAB, ready.map(item => [logStamp, item.tab, String(item.row), item.rowSku, item.skuId, item.targetSku, item.before, formulas[item.targetSku]]));
  } catch (error) {
    throw new Error(`바뀌기 전 사진 기록에 실패해 시트를 바꾸지 않았습니다 (${error instanceof Error ? error.message : "기록 실패"})`);
  }

  const changed: string[] = [];
  for (const [tab, items] of groupBy(ready, item => item.tab)) {
    const info = items[0].info;
    // 재등록 목록 탭은 사용자가 확인창에서 직접 체크한 줄만 여기까지 온다 → 그 칸만 쓴다(userEditedThisSku).
    await updateSheetCells(tab, items.map(item => ({ row: item.row, col: info.col.image + 1, value: formulas[item.targetSku] })), { userEditedThisSku: PROTECTED_REREGISTRATION_TABS.has(tab) });
    changed.push(`${tab} ${items.length}줄`);
  }
  return { changed, count: ready.length, skipped };
}

function groupBy<T>(items: T[], key: (item: T) => string) {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) || []), item]);
  return map;
}
