import { NextRequest, NextResponse } from "next/server";
import {
  buildDomeggookRow, buildDomeggookXls, cleanDomeggookTitle, domeggookDateStamp, domeggookKeywords,
  domeggookTierPrice, domemaePrice, type DomeggookModelInput,
} from "@/lib/domeggook/bulk-file";
import { resolveDomeggookCategory, type CategoryCandidate } from "@/lib/domeggook/category-codes";
import { readProductOptions } from "@/lib/product-options/store";
import { getValidDriveAccessToken } from "@/lib/wms/google-drive-oauth";
import { listOAuthDriveFolderFiles, resolveDriveFolderPath, type OAuthDriveFileInfo } from "@/lib/wms/google-drive-oauth-reader";
import { appendSheetRows, ensureHiddenSheet, fetchSheetRows, isWmsGoogleSheetsConfigured, updateSheetCells } from "@/lib/wms/google-sheets";

/**
 * 2026-12-15 도매꾹 대량등록 파일 만들기(버튼 한 번).
 * - 대상: 재고과다 탭 현재상태 '도매꾹 파일생성' 줄 전부(모델명별로 묶음). 도매꾹 판매가(AK) 빈 줄은 건너뛰고 알림.
 * - 사진: 드라이브 전체제품사진\상품등록자동저장\카테고리\모델명\도매꾹 의 모델명_썸네일.jpg·모델명_01~NN.jpg.
 * - preview: 읽기만 하고 점검 결과를 돌려준다. create: 파일 저장 → 저장된 줄만 현재상태 '도매꾹 등록완료'.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

const OVERSTOCK_TAB = "재고과다";
const STATUS_READY = "도매꾹 파일생성";
const STATUS_DONE = "도매꾹 등록완료";
const LOG_TAB = "재고과다_덮어쓰기기록";
const LOG_HEADERS = ["기록시각", "모델명", "모델SKU", "행번호", "칸", "이전 값", "새 값"];
const PHOTO_ROOT = "전체제품사진";
const DB_ROOT = "상품등록자동저장";
const DOME_FOLDER = "도매꾹";
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const XLS_MIME = "application/vnd.ms-excel";

type SheetRow = { row: number; sku: string; values: Record<string, string> };
type ModelCheck = {
  model: string;
  category: string;
  title: string;
  skus: string[];
  rows: number[];
  colors: string[];
  /** 파일을 만들 수 없는 이유(있으면 만들지 않음) */
  problems: string[];
  /** 만들 수는 있지만 확인하면 좋은 점 */
  notes: string[];
  /** 자동으로 정한(또는 사용자가 정해 둔) 카테고리와 그 근거 */
  categoryText?: string;
  /** 소재·무게·부피 현재 값과 저장 이름표(화면에서 고칠 수 있음) */
  categoryDetails?: { key: string; material: string; weight: string; volume: string };
  /** 번호를 못 정했을 때 사용자가 고를 후보 */
  categoryChoice?: { key: string; label: string; candidates: CategoryCandidate[] };
  folderId?: string;
  input?: DomeggookModelInput;
  imageIds?: string[];
};

/** 드라이브 최상위 폴더 이름이 '전체제품사진'으로 바뀌었지만 아직 '★전체제품사진'인 PC도 있어 둘 다 찾는다. */
async function resolveDbRoot() {
  try { return await resolveDriveFolderPath([PHOTO_ROOT, DB_ROOT]); } catch { return await resolveDriveFolderPath([`★${PHOTO_ROOT}`, DB_ROOT]); }
}

function escapeQuery(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function driveJson(url: string, init: RequestInit = {}) {
  const token = await getValidDriveAccessToken();
  const response = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` }, cache: "no-store" });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`Google Drive 요청 실패: ${data?.error?.message || `HTTP ${response.status}`}`);
  return data;
}

async function childFolders(parentId: string, name: string): Promise<string[]> {
  const q = `'${escapeQuery(parentId)}' in parents and name='${escapeQuery(name)}' and mimeType='${FOLDER_MIME}' and trashed=false`;
  const data = await driveJson(`${DRIVE_FILES}?${new URLSearchParams({ q, fields: "files(id)", pageSize: "10", spaces: "drive" })}`);
  return (data.files || []).map((f: { id: string }) => String(f.id));
}

/** 카테고리 경로로 먼저 찾고, 없으면 드라이브 전체에서 모델명 폴더(안에 도매꾹 폴더가 있는 것)를 찾는다. 둘 이상이면 고르지 않는다. */
async function findDomeFolder(category: string, model: string, dbRootId: string | null): Promise<{ id?: string; problem?: string }> {
  if (dbRootId && category) {
    for (const categoryId of await childFolders(dbRootId, category)) {
      for (const modelId of await childFolders(categoryId, model)) {
        const dome = await childFolders(modelId, DOME_FOLDER);
        if (dome.length === 1) return { id: dome[0] };
      }
    }
  }
  const q = `name='${escapeQuery(model)}' and mimeType='${FOLDER_MIME}' and trashed=false`;
  const data = await driveJson(`${DRIVE_FILES}?${new URLSearchParams({ q, fields: "files(id)", pageSize: "20", spaces: "drive" })}`);
  const found: string[] = [];
  for (const file of data.files || []) found.push(...await childFolders(String(file.id), DOME_FOLDER));
  if (found.length === 1) return { id: found[0] };
  if (found.length > 1) return { problem: `'${model}\\도매꾹' 폴더가 드라이브에 ${found.length}개 있어 자동으로 고르지 않았습니다. 하나로 정리해 주세요.` };
  return { problem: `드라이브에서 '${category}\\${model}\\도매꾹' 폴더를 찾지 못했습니다. 사이트에서 '도매꾹용 저장'을 먼저 해 주세요.` };
}

function pickImages(files: OAuthDriveFileInfo[], model: string, colorCodes: string[]) {
  const lower = model.toLowerCase();
  const images = files.filter(file => /\.(jpe?g|png)$/i.test(file.name));
  const byName = (name: string) => images.find(file => file.name.toLowerCase() === name.toLowerCase());
  const thumb = byName(`${model}_썸네일.jpg`) || colorCodes.map(code => byName(`${model}${code}_썸네일.jpg`)).find(Boolean)
    || images.find(file => file.name.toLowerCase().startsWith(lower) && /_썸네일\.(jpe?g|png)$/i.test(file.name));
  const details = images
    .map(file => ({ file, match: new RegExp(`^${lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_(\\d+)\\.(jpe?g|png)$`, "i").exec(file.name) }))
    .filter(item => item.match)
    .sort((a, b) => Number(a.match![1]) - Number(b.match![1]))
    .map(item => item.file);
  return { thumb, details };
}

async function readReadyRows() {
  const sheet = await fetchSheetRows(OVERSTOCK_TAB);
  const headers = (sheet[0] || []).map(h => String(h || "").trim());
  const col = (name: string) => headers.indexOf(name);
  for (const name of ["현재상태", "모델명/품번", "모델SKU", "도매꾹 판매가"]) {
    if (col(name) < 0) throw new Error(`재고과다 탭 1행에서 '${name}' 칸을 찾지 못했습니다.`);
  }
  const rows: SheetRow[] = [];
  sheet.forEach((line, index) => {
    if (index === 0) return;
    const values: Record<string, string> = {};
    headers.forEach((name, c) => { if (name) values[name] = String(line[c] ?? "").trim(); });
    if (values["현재상태"] !== STATUS_READY) return;
    rows.push({ row: index + 1, sku: values["모델SKU"], values });
  });
  return { headers, rows };
}

const COLOR_CODES: Record<string, string> = {
  블랙: "BK", 화이트: "WH", 로즈골드: "RG", 골드: "GO", 실버: "SI", 레드: "RD", 핑크: "PK", 블루: "BL", 그린: "GR", 퍼플: "PP",
  브라운: "BR", 베이지: "BE", 네이비: "NV", 그레이: "GY", 아이보리: "IV", 민트: "MT", 옐로우: "YE", 옐로: "YE",
};

async function checkModels(): Promise<{ checks: ModelCheck[]; skipped: { sku: string; model: string; reason: string }[] }> {
  const { rows } = await readReadyRows();
  const skipped: { sku: string; model: string; reason: string }[] = [];
  const groups = new Map<string, SheetRow[]>();
  for (const row of rows) {
    const model = row.values["모델명/품번"];
    if (!row.values["도매꾹 판매가"]) { skipped.push({ sku: row.sku, model, reason: "도매꾹 판매가(AK) 빈칸" }); continue; }
    if (!row.values["현재고"]) { skipped.push({ sku: row.sku, model, reason: "현재고 빈칸" }); continue; }
    if (!(Number(row.values["현재고"].replace(/[^\d.-]/g, "")) > 0)) { skipped.push({ sku: row.sku, model, reason: "현재고 0" }); continue; }
    if (!model) { skipped.push({ sku: row.sku, model: "", reason: "모델명 빈칸" }); continue; }
    groups.set(model, [...(groups.get(model) || []), row]);
  }
  const savedConfig = await readProductOptions().catch(() => null);
  const savedCategories = savedConfig?.domeggookCategories || {};
  const savedDetails = savedConfig?.domeggookCategoryDetails || {};
  let dbRootId: string | null = null;
  try { dbRootId = await resolveDbRoot(); } catch { dbRootId = null; }
  const checks: ModelCheck[] = [];
  for (const [model, group] of groups) {
    const first = group[0].values;
    const pick = (name: string) => group.map(r => r.values[name]).find(Boolean) || "";
    const category = first["카테고리"] || "";
    const title = pick("상품명");
    const colors = Array.from(new Set(group.map(r => r.values["색상"]).filter(Boolean)));
    const check: ModelCheck = { model, category, title, skus: group.map(r => r.sku), rows: group.map(r => r.row), colors, problems: [], notes: [] };
    checks.push(check);
    const title0 = pick("상품명");
    const resolved = resolveDomeggookCategory(category, title0, model, savedCategories, savedDetails);
    if (resolved.ok) check.categoryDetails = { key: resolved.info.key, material: resolved.info.material, weight: resolved.info.weight, volume: resolved.info.volume };
    if (resolved.ok) check.categoryText = `카테고리번호 ${resolved.info.code} · ${resolved.info.path} — ${resolved.info.basis}`;
    else {
      check.categoryChoice = { key: resolved.key, label: resolved.label, candidates: resolved.candidates };
      check.problems.push(resolved.candidates.length
        ? `${resolved.label}의 도매꾹 카테고리번호를 코드표에서 하나로 정하지 못했습니다. 아래 후보 중 골라 주세요(한 번 고르면 다음부터 자동).`
        : `${resolved.label}과 맞는 도매꾹 카테고리를 코드표에서 찾지 못했습니다. 개발 쪽에 알려 주세요.`);
    }
    if (!title) check.problems.push("상품명이 비어 있습니다.");
    const dimension = pick("치수");
    if (!dimension) check.problems.push("치수가 비어 있습니다.");
    else if (!/\d/.test(dimension)) check.notes.push(`치수에 숫자가 없어 '${dimension}' 글자 그대로 넣습니다(약·오차 문구 없음).`);
    if (!domeggookTierPrice(pick("도매꾹 판매가"))) check.problems.push(`도매꾹 판매가 형식이 이상합니다(${pick("도매꾹 판매가")}).`);
    if (!domemaePrice(pick("도매매 판매가"))) check.problems.push("도매매 판매가(AL)가 비어 있습니다.");
    const prices = new Set(group.map(r => `${r.values["도매꾹 판매가"]}|${r.values["도매매 판매가"]}`));
    if (prices.size > 1) check.notes.push("옵션마다 판매가가 달라 첫 줄 가격을 씁니다.");
    const tags = pick("검색태그");
    if (domeggookKeywords(tags, cleanDomeggookTitle(title)).fromTitle) check.notes.push("검색태그가 없어 상품명 단어로 채웁니다.");
    if (cleanDomeggookTitle(title) !== title.replace(/\s+/g, " ").trim()) check.notes.push(`상품명 '울' 제거 → ${cleanDomeggookTitle(title)}`);
    try {
      const folder = await findDomeFolder(category, model, dbRootId);
      if (!folder.id) { check.problems.push(folder.problem || "도매꾹 폴더를 찾지 못했습니다."); continue; }
      check.folderId = folder.id;
      const files = await listOAuthDriveFolderFiles(folder.id);
      const codes = check.skus.map(sku => sku.slice(model.length)).concat(colors.map(c => COLOR_CODES[c] || "")).filter(Boolean);
      const { thumb, details } = pickImages(files, model, codes);
      if (!thumb) check.problems.push(`대표이미지(${model}_썸네일.jpg)가 도매꾹 폴더에 없습니다.`);
      if (!details.length) check.problems.push(`상세 이미지(${model}_01.jpg~)가 도매꾹 폴더에 없습니다.`);
      if (details.length > 25) check.notes.push(`상세 조각이 ${details.length}장으로 많습니다.`);
      if (thumb && details.length && resolved.ok) {
        check.imageIds = [thumb.id, ...details.map(d => d.id)];
        check.input = {
          model, category, categoryInfo: resolved.info, title, tags, dimension, colors,
          wholesalePrice: pick("도매꾹 판매가"), domemaePrice: pick("도매매 판매가"), minComplyPrice: pick("최저판매준수가격"),
          thumbnailId: thumb.id, detailIds: details.map(d => d.id),
        };
        try { buildDomeggookRow(check.input); } catch (error) { check.problems.push(error instanceof Error ? error.message : String(error)); }
      }
    } catch (error) {
      check.problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { checks, skipped };
}

/** 도매꾹이 사진을 읽으려면 '링크가 있는 모든 사용자'로 공개돼 있어야 한다(2026-12-14 '이미지소스 없음' 실패 원인). 안 돼 있으면 그 사진만 공개한다. */
async function ensurePublic(fileIds: string[]) {
  let added = 0;
  for (const id of fileIds) {
    const data = await driveJson(`${DRIVE_FILES}/${encodeURIComponent(id)}?fields=permissions(type,role)`);
    if ((data.permissions || []).some((p: { type: string }) => p.type === "anyone")) continue;
    await driveJson(`${DRIVE_FILES}/${encodeURIComponent(id)}/permissions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "reader", type: "anyone" }),
    });
    added++;
  }
  return added;
}

/** 폴더에 파일 저장. 같은 이름이 있으면 덮어쓰지 않고 _02를 붙인다. */
async function uploadToFolder(folderId: string, requested: string, buffer: Buffer) {
  const existing = new Set((await listOAuthDriveFolderFiles(folderId)).map(f => f.name));
  let name = requested;
  const dot = requested.lastIndexOf(".");
  for (let i = 2; existing.has(name); i++) name = `${requested.slice(0, dot)}_${String(i).padStart(2, "0")}${requested.slice(dot)}`;
  const boundary = `noidb-dome-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: ${XLS_MIME}\r\n\r\n`),
    buffer,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  await driveJson(`${DRIVE_UPLOAD}?uploadType=multipart&fields=id,name`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
  return name;
}

function publicCheck(check: ModelCheck) {
  return { model: check.model, category: check.category, title: check.title, skus: check.skus, colors: check.colors, problems: check.problems, notes: check.notes, categoryText: check.categoryText, categoryDetails: check.categoryDetails, categoryChoice: check.categoryChoice };
}

export async function POST(req: NextRequest) {
  try {
    if (!isWmsGoogleSheetsConfigured()) throw new Error("구글시트 연결(서비스 계정)이 설정되지 않았습니다.");
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "preview");
    const { checks, skipped } = await checkModels();
    if (action === "preview") {
      return NextResponse.json({ ok: true, models: checks.map(publicCheck), skipped });
    }
    if (action !== "create") throw new Error("알 수 없는 요청입니다.");

    // 화면에서 확인한 모델만 만든다(확인 뒤 시트가 바뀌었으면 다시 점검한 결과를 따름).
    const wanted = new Set<string>(Array.isArray(body?.models) ? body.models.map(String) : []);
    const ready = checks.filter(c => wanted.has(c.model) && !c.problems.length && c.input && c.folderId);
    if (!ready.length) throw new Error("만들 수 있는 상품이 없습니다. 다시 점검해 주세요.");

    const stamp = domeggookDateStamp();
    const made: { model: string; file: string; row: string[]; check: ModelCheck }[] = [];
    const failed: { model: string; error: string }[] = [];
    let madePublic = 0;
    for (const check of ready) {
      try {
        const row = buildDomeggookRow(check.input!);
        madePublic += await ensurePublic(check.imageIds || []);
        const file = await uploadToFolder(check.folderId!, `도매꾹_신규등록_${check.model}_${stamp}.xls`, buildDomeggookXls([row]));
        made.push({ model: check.model, file, row, check });
      } catch (error) {
        failed.push({ model: check.model, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!made.length) return NextResponse.json({ ok: false, error: "파일을 하나도 만들지 못했습니다.", failed }, { status: 500 });

    const combined = buildDomeggookXls(made.map(m => m.row));
    const combinedRequested = `도매꾹_신규등록_${made.length}개통합_${stamp}.xls`;
    const dbRootId = await resolveDbRoot();
    // 2026-12-16 통합 파일 저장 실패는 전체 실패로 만들지 않고 알려서, 화면이 다운로드로 대신하게 한다.
    let combinedName = "";
    let combinedError = "";
    try {
      combinedName = await uploadToFolder(dbRootId, combinedRequested, combined);
    } catch (error) {
      combinedError = error instanceof Error ? error.message : String(error);
    }

    // 파일이 저장된 모델의 줄만 '도매꾹 등록완료'로 바꾼다. 바꾸기 직전에 다시 읽어, 그사이 상태가 바뀐 줄은 건드리지 않는다.
    const sheet = await fetchSheetRows(OVERSTOCK_TAB);
    const headers = (sheet[0] || []).map(h => String(h || "").trim());
    const statusCol = headers.indexOf("현재상태"), skuCol = headers.indexOf("모델SKU");
    const madeSkus = new Map(made.flatMap(m => m.check.skus.map(sku => [sku, m.model] as const)));
    const updates: { row: number; col: number; value: string }[] = [];
    const logRows: string[][] = [];
    const logStamp = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
    sheet.forEach((line, index) => {
      if (index === 0) return;
      const sku = String(line[skuCol] ?? "").trim();
      if (!madeSkus.has(sku) || String(line[statusCol] ?? "").trim() !== STATUS_READY) return;
      updates.push({ row: index + 1, col: statusCol + 1, value: STATUS_DONE });
      logRows.push([logStamp, madeSkus.get(sku)!, sku, String(index + 1), "현재상태", STATUS_READY, STATUS_DONE]);
    });
    let statusError = "";
    try {
      if (logRows.length) {
        await ensureHiddenSheet(LOG_TAB, LOG_HEADERS);
        await appendSheetRows(LOG_TAB, logRows);
      }
      await updateSheetCells(OVERSTOCK_TAB, updates);
    } catch (error) {
      statusError = `파일은 저장했지만 현재상태를 바꾸지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
    }

    return NextResponse.json({
      ok: true,
      made: made.map(m => ({ model: m.model, file: m.file, folder: `${PHOTO_ROOT}\\${DB_ROOT}\\${m.check.category}\\${m.model}\\${DOME_FOLDER}` })),
      combined: { name: combinedName || combinedRequested, folder: `${PHOTO_ROOT}\\${DB_ROOT}`, base64: combined.toString("base64"), saved: !combinedError, error: combinedError },
      failed,
      skipped,
      statusChanged: updates.length,
      statusError,
      madePublic,
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
