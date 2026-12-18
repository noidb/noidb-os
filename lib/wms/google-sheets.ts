import { getWmsGoogleAccessToken, isWmsGoogleConfigured, WmsGoogleNotConfiguredError } from "./google-service-account";

/**
 * NOID WMS 전용 Google Sheets 클라이언트.
 *
 * 기존 app/api/google-sheet/route.ts(Apps Script 웹훅) 방식과는 완전히 분리된
 * 별도 연동입니다. 서비스 계정으로 Google Sheets API v4를 직접 호출합니다.
 *
 * 2026-08-19까지: 읽기 전용(fetchSheetRows)만 존재했습니다.
 * 2026-08-19부터: 상품 상세 화면에서 사용자가 명시적으로 저장을 누른 항목만 지정된 셀에
 * targeted로 쓰는 updateSheetCells 함수가 추가되었습니다 — 이 함수는 사용자가 화면에서 직접
 * 트리거할 때만 호출되며, 시트 전체를 덮어쓰거나 임의의 범위를 자동으로 수정하지 않습니다.
 * 자세한 사용처는 lib/wms/product-catalog-write.ts 참고. 인증 토큰 발급은
 * lib/wms/google-service-account.ts가 전담한다.
 *
 * 2026-08-20부터: 이 서비스 계정은 Sheets 전용이다. 이미지 업로드는 서비스 계정의 Drive 저장
 * 할당량이 0이라 별도로 사용자 OAuth(lib/wms/google-drive-oauth.ts)로 옮겼다 — 더 이상
 * 이 모듈과 스코프를 공유하지 않는다.
 *
 * 설정 방법: docs/GOOGLE_SHEETS_SETUP.md 참고.
 */

const SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

/** 사용자가 안내받은 스프레드시트("노이드비 상품DB")의 기본 ID. 환경변수로 덮어쓸 수 있다. */
const DEFAULT_SPREADSHEET_ID = "15JXGpVzk4xiwCCcGRKwCPbI7gnIcmVyvffdumbCyFpA";

export const WmsGoogleSheetsNotConfiguredError = WmsGoogleNotConfiguredError;
export const isWmsGoogleSheetsConfigured = isWmsGoogleConfigured;

export type SheetValueRenderOption = "FORMATTED_VALUE" | "UNFORMATTED_VALUE" | "FORMULA";

export function getWmsSpreadsheetId(): string {
  return process.env.GOOGLE_SHEETS_WMS_SPREADSHEET_ID?.trim() || DEFAULT_SPREADSHEET_ID;
}

/** 지정한 시트 탭의 전체 값을 2차원 배열로 읽어온다 (읽기 전용). */
export async function fetchSheetRows(
  sheetName: string,
  options?: { valueRenderOption?: SheetValueRenderOption; spreadsheetId?: string }
): Promise<string[][]> {
  const accessToken = await getWmsGoogleAccessToken();
  // spreadsheetId를 주면 상품DB 대신 그 시트(예: 상품 연결표)를 읽는다. 기본값은 기존과 동일.
  const spreadsheetId = options?.spreadsheetId || getWmsSpreadsheetId();
  const range = encodeURIComponent(`'${sheetName}'`);
  const renderOption = options?.valueRenderOption || "FORMATTED_VALUE";
  const url = `${SHEETS_API_BASE}/${spreadsheetId}/values/${range}?valueRenderOption=${renderOption}`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) {
    const detail = data?.error?.message || `HTTP ${response.status}`;
    throw new Error(`[${sheetName}] 구글시트 조회 실패: ${detail}`);
  }
  return (data.values as string[][]) || [];
}

export interface SheetCellUpdate {
  /** 1-based 행 번호 (헤더 행 포함, 시트에 보이는 행 번호 그대로) */
  row: number;
  /** 1-based 열 번호 (A=1, B=2, ...) */
  col: number;
  /** 숫자를 넣으면 시트에 숫자로 들어간다(쉼표 서식 등 그대로 적용). */
  value: string | number;
}

export interface SheetBackupResult {
  sheetName: string;
  sheetId: number;
  sourceSheetId: number;
}

export interface SheetTabProperties {
  sheetId: number;
  title: string;
  hidden: boolean;
  gridColumnCount?: number;
}

export async function fetchSpreadsheetTabs(): Promise<SheetTabProperties[]> {
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}?fields=sheets.properties`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`Google Sheet 탭 조회 실패: ${data?.error?.message || response.status}`);
  return (data.sheets || []).map((sheet: any) => ({
    sheetId: Number(sheet?.properties?.sheetId || 0),
    title: String(sheet?.properties?.title || ""),
    hidden: Boolean(sheet?.properties?.hidden),
    gridColumnCount: Number(sheet?.properties?.gridProperties?.columnCount || 0),
  }));
}

/** 이력 저장용 숨김 탭이 없을 때만 만들고, 기존 탭이면 헤더가 정확한지 검증한다. */
export async function ensureHiddenSheet(sheetName: string, headers: string[]): Promise<SheetTabProperties> {
  const tabs = await fetchSpreadsheetTabs();
  const existing = tabs.find(tab => tab.title === sheetName);
  if (existing) {
    const rows = await fetchSheetRows(sheetName);
    const actual = (rows[0] || []).slice(0, headers.length).map(value => String(value || "").trim());
    if (actual.length < headers.length || headers.some((header, index) => actual[index] !== header)) {
      throw new Error(`[${sheetName}] 예상 헤더와 달라 이력 쓰기를 중단했습니다.`);
    }
    return existing;
  }

  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: sheetName, hidden: true, gridProperties: { rowCount: 1000, columnCount: headers.length } } } }],
    }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`[${sheetName}] 이력 탭 생성 실패: ${data?.error?.message || response.status}`);
  const sheetId = Number(data?.replies?.[0]?.addSheet?.properties?.sheetId || 0);
  await updateSheetCells(sheetName, headers.map((value, index) => ({ row: 1, col: index + 1, value })));
  return { sheetId, title: sheetName, hidden: true };
}

/** 기존 행을 건드리지 않고 한 행만 append한다. 호출 전에 ensureHiddenSheet로 헤더를 검증한다. */
export async function appendSheetRow(sheetName: string, values: Array<string | number>): Promise<void> {
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const range = encodeURIComponent(`'${sheetName}'!A:A`);
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: [values] }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`[${sheetName}] 이력 추가 실패: ${data?.error?.message || response.status}`);
}

/** 2026-12-14 기존 행을 건드리지 않고 여러 행을 한 번에 append한다. 호출 전에 ensureHiddenSheet로 헤더를 검증한다. */
export async function appendSheetRows(sheetName: string, rows: Array<Array<string | number>>): Promise<void> {
  if (!rows.length) return;
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const range = encodeURIComponent(`'${sheetName}'!A:A`);
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: rows }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`[${sheetName}] 이력 추가 실패: ${data?.error?.message || response.status}`);
}

/** 탭마다 남길 자동 백업 수(새로 만든 것 포함) */
export const BACKUP_KEEP = 5;

/** 같은 스프레드시트 안에 원본 탭 전체를 숨김 백업 탭으로 원자 복제한다. 원본 행은 건드리지 않는다. */
export async function backupSheetWithinSpreadsheet(sheetName: string): Promise<SheetBackupResult> {
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const metadataUrl = `${SHEETS_API_BASE}/${spreadsheetId}?fields=sheets.properties`;
  const metadataResponse = await fetch(metadataUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const metadata = await metadataResponse.json().catch(() => ({} as any));
  if (!metadataResponse.ok) throw new Error(`Google Sheet 백업 메타데이터 조회 실패: ${metadata?.error?.message || metadataResponse.status}`);
  const source = (metadata.sheets || []).map((sheet: any) => sheet.properties).find((properties: any) => properties?.title === sheetName);
  if (!source?.sheetId) throw new Error(`백업할 시트 탭을 찾지 못했습니다: ${sheetName}`);

  const existingIds = new Set<number>((metadata.sheets || []).map((sheet: any) => Number(sheet?.properties?.sheetId || 0)));
  let backupSheetId = Math.floor(Date.now() % 1_900_000_000) + 100_000_000;
  while (existingIds.has(backupSheetId)) backupSheetId += 1;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "_");
  const backupSheetName = `_백업_${sheetName}_${stamp}`;
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [
        { duplicateSheet: { sourceSheetId: source.sheetId, newSheetId: backupSheetId, newSheetName: backupSheetName } },
        { updateSheetProperties: { properties: { sheetId: backupSheetId, hidden: true }, fields: "hidden" } },
      ],
    }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`Google Sheet 전체 백업 실패: ${data?.error?.message || response.status}`);
  // 2026-10-23 사용자 요청: 백업이 쌓여 시트 칸 한도(1,000만 칸)에 가까워지지 않게, 같은 탭의 자동 백업은 최근 BACKUP_KEEP개만 남긴다.
  // 이름이 '_백업_<탭>_YYYYMMDD_HHMMSS…'인 것만 대상(직접 이름 붙인 백업은 그대로). 지우기에 실패해도 백업 자체는 성공으로 둔다.
  try {
    const prefix = `_백업_${sheetName}_`;
    const old = (metadata.sheets || []).map((sheet: any) => sheet.properties)
      .filter((properties: any) => typeof properties?.title === "string" && properties.title.startsWith(prefix) && /^\d{8}_\d{6}/.test(properties.title.slice(prefix.length)))
      .sort((a: any, b: any) => String(b.title).localeCompare(String(a.title)))
      .slice(BACKUP_KEEP - 1);
    if (old.length) {
      await fetch(`${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ requests: old.map((properties: any) => ({ deleteSheet: { sheetId: Number(properties.sheetId) } })) }),
      });
    }
  } catch { /* 오래된 백업 정리는 다음 백업 때 다시 */ }
  return { sheetName: backupSheetName, sheetId: backupSheetId, sourceSheetId: Number(source.sheetId) };
}

/** 1-based 열 번호를 A1 표기 열 문자로 바꾼다 (1→A, 27→AA). */
function columnIndexToLetter(index: number): string {
  let n = index;
  let letters = "";
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * 지정한 셀들만 정확히 골라서 업데이트한다 (values:batchUpdate, 기본 RAW · =IMAGE() 사진 수식만 USER_ENTERED).
 * 시트 전체나 범위를 덮어쓰지 않고, 호출한 쪽이 명시한 (행, 열) 좌표의 셀만 건드린다.
 * 이 함수는 어디서도 자동으로 호출되지 않으며, 사용자가 화면에서 저장을 눌렀을 때만 호출된다.
 */
/**
 * 2026-10-23 사용자 지침: 재등록 목록(판매중지SKU·실적저조SKU·그 외 재등록SKU, 예전 이름 재등록SKU)은
 * 사용자가 상품명·색상 등을 직접 고쳐 두는 새 등록용 DB다. 어떤 파일·기능으로도 이미 적힌 값을 덮어쓰지 않는다.
 * 허용: 빈 칸 채우기, 제목줄, 쿠팡에서 오는 상태·이력 칸(발주가능상태·제품링크·입고이력 등), 진행 기록 칸.
 */
export const PROTECTED_REREGISTRATION_TABS: ReadonlySet<string> = new Set(["판매중지SKU", "실적저조SKU", "그 외 재등록SKU", "재등록SKU"]);
const PROTECTED_TAB_AUTO_COLUMNS = new Set([
  "현재상태", "SKUID", "바코드", "발주가능상태", "제품링크", "노출상품ID", "옵션ID", "현재고", "창고재고", "누적입고", "미입고",
  "최근발주일", "최근입고일", "이전쿠팡공급가", "최근쿠팡공급가", "공급가차이", "공급가확인", "쿠팡노출가", "재고현황", "쿠팡재고", "기본순서",
  "기존현재상태", "기록일", "진행상태", "새SKUID", "완료일",
]);
const squashHeader = (value: unknown) => String(value ?? "").replace(/\s+/g, "");

/** 보호 탭에서 덮어쓰면 안 되는 칸(이미 값이 있는 사용자 입력 칸)을 뺀다. 순수 함수(검사용). */
export function filterProtectedTabUpdates(rows: readonly (readonly unknown[])[], updates: SheetCellUpdate[]): { allowed: SheetCellUpdate[]; blocked: SheetCellUpdate[] } {
  const headers = (rows[0] || []).map(squashHeader);
  const allowed: SheetCellUpdate[] = [], blocked: SheetCellUpdate[] = [];
  for (const update of updates) {
    const current = String(rows[update.row - 1]?.[update.col - 1] ?? "").trim();
    const header = headers[update.col - 1] || "";
    if (update.row <= 1 || !current || PROTECTED_TAB_AUTO_COLUMNS.has(header) || String(update.value ?? "").trim() === current) allowed.push(update);
    else blocked.push(update);
  }
  return { allowed, blocked };
}

export async function updateSheetCells(sheetName: string, updates: SheetCellUpdate[], options?: { userEditedThisSku?: boolean }): Promise<void> {
  if (updates.length === 0) return;
  // 사용자가 화면에서 그 SKU 칸을 직접 고쳐 저장한 경우만 보호 탭에도 그대로 쓴다.
  if (PROTECTED_REREGISTRATION_TABS.has(sheetName) && !options?.userEditedThisSku) {
    const current = await fetchSheetRows(sheetName, { valueRenderOption: "FORMULA" });
    const { allowed, blocked } = filterProtectedTabUpdates(current, updates);
    if (blocked.length) console.warn(`[${sheetName}] 재등록 목록 보호: 이미 적힌 ${blocked.length}칸은 덮어쓰지 않았습니다.`);
    return updateUnprotectedSheetCells(sheetName, allowed);
  }
  return updateUnprotectedSheetCells(sheetName, updates);
}

async function updateUnprotectedSheetCells(sheetName: string, updates: SheetCellUpdate[]): Promise<void> {
  if (updates.length === 0) return;
  // 2026-10-22: =IMAGE() 사진 수식은 RAW로 쓰면 앞에 '가 붙은 글자로 들어가 사진이 안 뜬다 → 수식으로 쓴다(USER_ENTERED).
  // 그 밖의 값은 앞자리 0·바코드 등이 바뀌지 않게 지금처럼 RAW로 쓴다.
  const isImageFormula = (update: SheetCellUpdate) => typeof update.value === "string" && /^=IMAGE\(/i.test(update.value.trim());
  const formulas = updates.filter(isImageFormula);
  const plain = updates.filter(update => !isImageFormula(update));
  if (formulas.length && plain.length) {
    await updateUnprotectedSheetCells(sheetName, plain);
    await writeSheetCells(sheetName, formulas, "USER_ENTERED");
    return;
  }
  await writeSheetCells(sheetName, updates, formulas.length ? "USER_ENTERED" : "RAW");
}

async function writeSheetCells(sheetName: string, updates: SheetCellUpdate[], valueInputOption: "RAW" | "USER_ENTERED"): Promise<void> {
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const url = `${SHEETS_API_BASE}/${spreadsheetId}/values:batchUpdate`;

  const body = {
    valueInputOption,
    data: updates.map(update => ({
      range: `'${sheetName}'!${columnIndexToLetter(update.col)}${update.row}`,
      values: [[update.value]],
    })),
  };

  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) {
    const detail = data?.error?.message || `HTTP ${response.status}`;
    throw new Error(`[${sheetName}] 구글시트 쓰기 실패: ${detail}`);
  }
}

/** 첫 행을 헤더로 사용해 각 행을 { 헤더명: 값 } 객체로 변환한다. */
export function rowsToObjects(rows: string[][]): Record<string, string>[] {
  if (!rows.length) return [];
  const headers = rows[0].map(header => String(header || "").trim());
  return rows
    .slice(1)
    .filter(row => row.some(cell => String(cell ?? "").trim()))
    .map(row => Object.fromEntries(headers.map((header, index) => [header, String(row[index] ?? "").trim()])));
}

export async function fetchExistingSheetRows(
  sheetName: string,
  options?: { expectedHeaders?: readonly string[]; valueRenderOption?: SheetValueRenderOption },
): Promise<string[][]> {
  const tabs = await fetchSpreadsheetTabs();
  if (!tabs.some(tab => tab.title === sheetName)) return [];
  const rows = await fetchSheetRows(sheetName, { valueRenderOption: options?.valueRenderOption });
  const headers = options?.expectedHeaders;
  if (headers) {
    const actual = (rows[0] || []).slice(0, headers.length).map(value => String(value || "").trim());
    if (actual.length < headers.length || headers.some((header, index) => actual[index] !== header)) {
      throw new Error("이력 목록의 열 구성이 달라 조회를 중단했습니다. 관리자에게 확인해 주세요.");
    }
  }
  return rows;
}


export async function ensureHiddenSheetOptionalColumn(sheetName: string, baseHeaders: readonly string[], optionalHeader: string): Promise<void> {
  const tabs = await fetchSpreadsheetTabs();
  const existing = tabs.find(tab => tab.title === sheetName);
  if (!existing) {
    await ensureHiddenSheet(sheetName, [...baseHeaders, optionalHeader]);
    return;
  }
  const column = baseHeaders.length;
  const inspect = (rows: string[][]) => {
    if (baseHeaders.some((header, index) => String(rows[0]?.[index] || "").trim() !== header)) throw new Error("이력 열 구성이 달라 메모 저장을 중단했습니다. 기존 데이터는 변경하지 않았습니다.");
    const header = String(rows[0]?.[column] || "").trim();
    if (header === optionalHeader) return true;
    if (header || rows.slice(1).some(row => String(row[column] || "").trim())) throw new Error("이력의 메모 위치에 다른 데이터가 있어 저장을 중단했습니다. 관리자에게 확인해 주세요.");
    return false;
  };
  if (inspect(await fetchSheetRows(sheetName))) return;
  if (!existing.gridColumnCount) throw new Error("이력의 열 크기를 확인하지 못해 메모 저장을 중단했습니다.");
  await backupSheetWithinSpreadsheet(sheetName);
  if (inspect(await fetchSheetRows(sheetName))) return;
  const requests: unknown[] = [];
  if (existing.gridColumnCount < column + 1) requests.push({ appendDimension: { sheetId: existing.sheetId, dimension: "COLUMNS", length: column + 1 - existing.gridColumnCount } });
  requests.push({ updateCells: { range: { sheetId: existing.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: column, endColumnIndex: column + 1 }, rows: [{ values: [{ userEnteredValue: { stringValue: optionalHeader } }] }], fields: "userEnteredValue" } });
  const response = await fetch(`${SHEETS_API_BASE}/${getWmsSpreadsheetId()}:batchUpdate`, { method: "POST", headers: { Authorization: `Bearer ${await getWmsGoogleAccessToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ requests }) });
  if (!response.ok) throw new Error("입고지연 메모 칸을 준비하지 못했습니다. 기존 이력은 백업되었으며 다시 시도할 수 있습니다.");
}

/** 기존 행을 건드리지 않고 한 행만 append한다. 호출 전에 ensureHiddenSheet로 헤더를 검증한다. */

/** 여러 행을 탭 끝에 붙인다. 수식(=IMAGE 등)은 수식 그대로, 앞자리 0 숫자는 글자로 지킨다(USER_ENTERED). */
export async function appendSheetRowsKeepingFormulas(sheetName: string, rows: string[][]): Promise<void> {
  if (!rows.length) return;
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const safe = rows.map(row => row.map(value => {
    const text = String(value ?? "");
    return /^0\d+$/.test(text) || /^\d{16,}$/.test(text) ? `'${text}` : text;
  }));
  const range = encodeURIComponent(`'${sheetName}'!A1`);
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: safe }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`[${sheetName}] 행 추가 실패: ${data?.error?.message || response.status}`);
  // 2026-10-23: 다른 탭·다른 줄에서 옮겨 온 줄의 같은 줄 수식(공급가 =ROUND(O375*0.58,0), 마진 =P375-N375 등)이
  // 예전 줄 번호를 가리켜 엉뚱한 값·#REF!가 되던 문제 → 붙인 줄 번호로 바꿔 다시 쓴다.
  const startRow = Number(String(data?.updates?.updatedRange || "").match(/![A-Z]+(\d+)/)?.[1] || 0);
  if (!startRow) return;
  const fixes: { range: string; values: string[][] }[] = [];
  safe.forEach((row, offset) => row.forEach((value, col) => {
    const next = retargetSameRowFormula(value, startRow + offset);
    if (next !== null) fixes.push({ range: `'${sheetName}'!${columnLetter(col + 1)}${startRow + offset}`, values: [[next]] });
  }));
  if (!fixes.length) return;
  const fix = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}/values:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ valueInputOption: "USER_ENTERED", data: fixes }),
  });
  if (!fix.ok) throw new Error(`[${sheetName}] 붙인 줄의 수식 줄 번호를 맞추지 못했습니다(${fix.status}).`);
}

/**
 * 같은 줄만 가리키는 수식(같은 탭 셀, 모두 같은 줄 번호)이면 그 줄 번호를 row로 바꾼 수식을, 아니면 null.
 * 예) =ROUND(O375*0.58,0) → =ROUND(O1932*0.58,0). 다른 탭 참조·여러 줄 범위·#REF!·IMAGE("…")는 건드리지 않는다.
 */
export function retargetSameRowFormula(value: unknown, row: number): string | null {
  const text = String(value ?? "");
  if (!text.startsWith("=") || text.includes("!") || /"/.test(text)) return null;
  const refs = [...text.matchAll(/(?<![A-Za-z0-9_$])\$?([A-Z]{1,3})\$?(\d+)(?![0-9(])/g)];
  if (!refs.length) return null;
  const rows = new Set(refs.map(match => match[2]));
  if (rows.size !== 1 || rows.has(String(row))) return null;
  return text.replace(/(?<![A-Za-z0-9_$])(\$?[A-Z]{1,3}\$?)(\d+)(?![0-9(])/g, (_, col) => `${col}${row}`);
}

/** 줄 묶음을 차례로 옮긴다(moveDimension — 서식·수식·사진이 줄과 같이 간다). moves는 시트 0-based 행 번호. */
export async function moveSheetRows(sheetId: number, moves: readonly { startIndex: number; endIndex: number; destinationIndex: number }[]): Promise<void> {
  if (!moves.length) return;
  const requests = moves.map(move => ({ moveDimension: { source: { sheetId, dimension: "ROWS", startIndex: move.startIndex, endIndex: move.endIndex }, destinationIndex: move.destinationIndex } }));
  const response = await fetch(`${SHEETS_API_BASE}/${getWmsSpreadsheetId()}:batchUpdate`, { method: "POST", headers: { Authorization: `Bearer ${await getWmsGoogleAccessToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ requests }) });
  if (!response.ok) throw new Error(`줄 순서를 옮기지 못했습니다(${response.status}).`);
}

function columnLetter(index: number): string {
  let out = "";
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/** 지정한 행(1-based, 헤더 포함 시트 행 번호)들을 아래부터 지운다. */
export async function deleteSheetRows(sheetId: number, rowNumbers: number[]): Promise<void> {
  const rows = [...new Set(rowNumbers)].filter(row => row >= 2).sort((a, b) => b - a);
  if (!rows.length) return;
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  // 구글 시트는 고정 행 아래를 전부 지우는 것을 막는다("not possible to delete all non-frozen rows").
  // 탭을 통째로 비우게 되면 먼저 빈 행 1개를 끝에 붙여 두고 지운다(빈 행 1개만 남음).
  const metaResponse = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}?fields=sheets.properties(sheetId,gridProperties)`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const meta = await metaResponse.json().catch(() => ({} as any));
  const grid = (meta?.sheets || []).find((sheet: any) => Number(sheet?.properties?.sheetId || 0) === sheetId)?.properties?.gridProperties;
  const rowCount = Number(grid?.rowCount || 0);
  const frozen = Number(grid?.frozenRowCount || 0);
  const needsSpare = rowCount > 0 && rows.filter(row => row > frozen && row <= rowCount).length >= rowCount - frozen;
  const requests: object[] = rows.map(row => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } }));
  if (needsSpare) requests.unshift({ appendDimension: { sheetId, dimension: "ROWS", length: 1 } });
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`행 삭제 실패: ${data?.error?.message || response.status}`);
}

/** 탭의 열이 count보다 적으면 오른쪽에 열을 늘린다(2026-10-22 재등록SKU 탭 형식 맞추기). */
export async function ensureSheetColumns(sheetId: number, currentCount: number, count: number): Promise<void> {
  if (!currentCount || currentCount >= count) return;
  const accessToken = await getWmsGoogleAccessToken();
  const spreadsheetId = getWmsSpreadsheetId();
  const response = await fetch(`${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [{ appendDimension: { sheetId, dimension: "COLUMNS", length: count - currentCount } }] }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) throw new Error(`열 늘리기 실패: ${data?.error?.message || response.status}`);
}
