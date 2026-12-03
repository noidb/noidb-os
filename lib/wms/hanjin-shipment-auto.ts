import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import {
  downloadDriveFile,
  isDriveReaderConfigured,
  listDriveFilesFromEnv,
  shouldRequireDriveReader,
} from "./google-drive-reader";
import {
  buildShipmentCreationUploadFile,
  formatMonthDay,
  groupRequestsByCenterAndDate,
  normalizeCenterName,
  type HanjinShipmentRequest,
  type ParsedTrackingRow,
} from "./hanjin-upload";
import { normalizeSkuId } from "./sku-normalize";
import type { PickingWaveStoreSnapshot } from "./picking-wave/shared-store-types";
import type { PurchaseOrderSourceRecord } from "./purchase-order-source/types";

/**
 * "쉽먼트파일 생성" 자동화(2026-08-24 9차) — 사용자가 매번 파일을 직접 골라 올리던 2단계(운송장번호
 * 입력 파일 불러오기)를 없애고, 버튼 하나로 다음을 자동으로 한다:
 *   1) 한진택배 "재출력 세부내역"(운송장번호별 1행, 내품명1에 우리가 1단계에서 쓴 K열 문구가
 *      그대로 찍혀 있음)에서 발주번호↔운송장번호를 알아낸다.
 *   2) 연결된 확정수량 파일 또는 발주서업로드양식 원본(발주번호별 SKU 행 — 상품목록 시트에
 *      필요한 A~H 컬럼의 진짜 출처)에서 SKU 단위 행을 가져온다.
 *   3) 현재 웨이브의 (발주번호+물류센터+입고예정일)과 정확히 일치할 때만 두 데이터를 합쳐
 *      buildShipmentCreationUploadFile(1·3단계와 완전히 같은, 기존 로직 그대로)에 넘긴다.
 * 재출력 세부내역과 앱이 다시 저장한 확정수량 파일은 ExcelJS로 읽고, 헤더명으로 실제 열을 찾는다.
 * 파일 선택은 저장된 정확한 파일명 또는 PO+SKU가 유일하게 일치하는 양식 원본으로만 하며
 * 최신 파일을 임의로 고르지 않는다.
 */

const REPRINT_DETAIL_ENV = "GOOGLE_DRIVE_HANJIN_SHIPMENT_FOLDER_ID";
const REPRINT_DETAIL_LOCAL_DIR = process.env.WMS_HANJIN_SHIPMENT_DIR || "G:\\내 드라이브\\쿠팡데이터\\한진택배 송장파일";
// 기존 운영 배포에는 같은 발주확정 완료 폴더가 이전 이름으로 연결돼 있다. 한진 결과파일은
// 위의 전용 폴더만 사용하고, 확정수량 원본만 두 이름 중 실제 연결된 쪽을 읽는다.
const CONFIRMED_QUANTITY_ENV = process.env.GOOGLE_DRIVE_PO_CONFIRMED_QUANTITY_FOLDER_ID?.trim()
  ? "GOOGLE_DRIVE_PO_CONFIRMED_QUANTITY_FOLDER_ID"
  : "GOOGLE_DRIVE_CONFIRMED_ORDER_FOLDER_ID";
const CONFIRMED_QUANTITY_LOCAL_DIR =
  process.env.WMS_PO_CONFIRMED_QUANTITY_DIR || "G:\\내 드라이브\\쿠팡데이터\\발주서업로드완성";
const PO_UPLOAD_TEMPLATE_ENV = "GOOGLE_DRIVE_PO_FOR_CONFIRM_FOLDER_ID";
const PO_UPLOAD_TEMPLATE_LOCAL_DIR = "G:\\내 드라이브\\쿠팡데이터\\발주서업로드양식";

function normalizedFileName(value: string): string {
  return value.trim().normalize("NFC");
}

export interface ReprintDetailRow {
  trackingNumber: string;
  fulfillmentCenter: string;
  kLabel: string;
}

async function listMatchingDriveOrLocalFiles(
  envName: string,
  localDir: string,
  namePattern: RegExp,
  exactNames?: ReadonlySet<string>,
): Promise<{ name: string; buffer: Buffer; modifiedTime: string }[]> {
  if (isDriveReaderConfigured() || shouldRequireDriveReader()) {
    const files = (await listDriveFilesFromEnv(envName))
      .filter(f => namePattern.test(f.name) && (!exactNames || exactNames.has(normalizedFileName(f.name))))
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
    const results: { name: string; buffer: Buffer; modifiedTime: string }[] = [];
    for (const file of files) results.push({ name: file.name, buffer: await downloadDriveFile(file.id), modifiedTime: file.modifiedTime });
    return results;
  }

  let fileNames: string[];
  try {
    fileNames = (await readdir(localDir)).filter(name => namePattern.test(name) && (!exactNames || exactNames.has(normalizedFileName(name))));
  } catch {
    return [];
  }
  const withStat = await Promise.all(
    fileNames.map(async name => {
      const filePath = path.join(localDir, name);
      const fileStat = await stat(filePath);
      return { name, filePath, mtimeMs: fileStat.mtimeMs };
    })
  );
  withStat.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const results: { name: string; buffer: Buffer; modifiedTime: string }[] = [];
  for (const file of withStat) results.push({ name: file.name, buffer: await readFile(file.filePath), modifiedTime: new Date(file.mtimeMs).toISOString() });
  return results;
}

/** 재출력 세부내역 "상세내역" 시트를 헤더명 기준으로 읽는다 — 열 번호를 하드코딩하지 않는다.
 *  "받는분" 헤더가 보내는분/받는분 두 블록에 걸쳐 반복되므로, 1행(그룹 헤더)에서 "받는분" 블록을
 *  찾고 그 안에서 2행(세부 헤더) "이름"을 찾아 실제 열을 가려낸다. 필수 헤더(운송장번호/내품명1/
 *  받는분·이름)가 하나라도 없으면 null — 다른 파일에서 찾을 수도 있으니 조용히 건너뛴다. */
async function parseReprintDetailRowsFromBuffer(buffer: Buffer): Promise<ReprintDetailRow[] | null> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    return null;
  }
  const sheet = workbook.getWorksheet("상세내역") ?? workbook.worksheets[0];
  if (!sheet) return null;

  const header1: string[] = [];
  const header2: string[] = [];
  for (let c = 1; c <= sheet.columnCount; c++) {
    header1.push(String(sheet.getCell(1, c).value ?? "").trim());
    header2.push(String(sheet.getCell(2, c).value ?? "").trim());
  }

  const trackingCol = header1.indexOf("운송장번호") + 1;
  // 2026-12-03: 한진이 문구 열 이름을 '내품명1' 대신 '품목명'으로 내려주기 시작해 둘 다 읽는다.
  const kLabelCol = (header1.indexOf("내품명1") + 1) || (header1.indexOf("품목명") + 1);
  const receiverBlockCols = header1.reduce<number[]>((acc, h, i) => {
    if (h === "받는분") acc.push(i + 1);
    return acc;
  }, []);
  const receiverNameCol = receiverBlockCols.find(col => header2[col - 1] === "이름") ?? -1;

  if (trackingCol === 0 || kLabelCol === 0 || receiverNameCol === -1) return null;

  const rows: ReprintDetailRow[] = [];
  for (let r = 3; r <= sheet.rowCount; r++) {
    const trackingNumber = String(sheet.getCell(r, trackingCol).value ?? "").trim();
    const kLabel = String(sheet.getCell(r, kLabelCol).value ?? "").trim();
    if (!trackingNumber && !kLabel) continue;
    const recipientRaw = String(sheet.getCell(r, receiverNameCol).value ?? "").trim();
    const centerMatch = recipientRaw.match(/^로켓배송\*(.+)$/);
    rows.push({ trackingNumber, fulfillmentCenter: centerMatch ? centerMatch[1] : recipientRaw, kLabel });
  }
  return rows;
}

interface ReprintDetailFile {
  name: string;
  modifiedTime: string;
  rows: ReprintDetailRow[];
}

async function loadReprintDetailFiles(): Promise<ReprintDetailFile[]> {
  const files = await listMatchingDriveOrLocalFiles(REPRINT_DETAIL_ENV, REPRINT_DETAIL_LOCAL_DIR, /^재출력_세부내역_.*\.xlsx$/i);
  const parsedFiles: ReprintDetailFile[] = [];
  for (const file of files) {
    const parsed = await parseReprintDetailRowsFromBuffer(file.buffer);
    if (!parsed) continue;
    parsedFiles.push({ name: file.name, modifiedTime: file.modifiedTime, rows: parsed });
  }
  return parsedFiles;
}

/** 2026-11-05: 한진이 '내품명1'(K열 문구)을 비워서 돌려주는 경우가 있다(운송장번호·받는분 센터는 정상).
 *  이때 발주번호를 못 읽어 쉽먼트 연결이 막히므로, 아래 조건이 모두 맞을 때만 센터 이름으로 문구를 채운다(애매하면 그대로 둔다).
 *  - 문구가 빈 줄이고 운송장번호가 있다
 *  - 그 센터의 요청 발주가 입고예정일 하나, 송장 묶음 하나뿐이다
 *  - 이 파일에서 그 센터의 문구 빈 줄이 정확히 하나이고, 같은 센터의 문구 있는 줄은 없다 */
export function fillBlankLabelRows(requests: HanjinShipmentRequest[], rows: ReprintDetailRow[], invoiceGroups?: string[][]): ReprintDetailRow[] {
  const blankIndexes = rows.map((row, index) => (!row.kLabel.trim() && row.trackingNumber.trim() ? index : -1)).filter(index => index >= 0);
  if (blankIndexes.length === 0) return rows;
  const byCenter = new Map<string, HanjinShipmentRequest[]>();
  for (const request of requests) {
    const key = normalizeCenterName(request.fulfillmentCenter);
    byCenter.set(key, [...(byCenter.get(key) || []), request]);
  }
  const next = rows.slice();
  for (const [centerKey, centerRequests] of byCenter) {
    const dates = new Set(centerRequests.map(request => request.expectedDate));
    if (dates.size !== 1) continue;
    const pos = [...new Set(centerRequests.map(request => normalizeSkuId(request.purchaseOrderNumber)))];
    if (invoiceGroups) {
      const touching = invoiceGroups.filter(group => group.some(po => pos.includes(normalizeSkuId(po))));
      if (touching.length !== 1) continue;
    }
    const sameCenterIndexes = rows.map((row, index) => (normalizeCenterName(row.fulfillmentCenter) === centerKey ? index : -1)).filter(index => index >= 0);
    const blanksOfCenter = sameCenterIndexes.filter(index => blankIndexes.includes(index));
    if (blanksOfCenter.length !== 1 || sameCenterIndexes.length !== 1) continue;
    const request = centerRequests[0];
    next[blanksOfCenter[0]] = { ...rows[blanksOfCenter[0]], kLabel: `${request.fulfillmentCenter} / ${formatMonthDay(request.expectedDate)} / 발주서 번호 ${pos.join(", ")}` };
  }
  return next;
}

function indexReprintRowsByPurchaseOrder(rows: ReprintDetailRow[]) {
  const result = new Map<string, { trackingNumber: string; fulfillmentCenter: string; monthDayText: string }[]>();
  for (const row of rows) {
    const parsed = parseShipmentLabel(row.kLabel);
    if (!parsed) continue;
    for (const po of parsed.purchaseOrderNumbers) {
      const key = normalizeSkuId(po);
      if (!result.has(key)) result.set(key, []);
      result.get(key)!.push({ trackingNumber: row.trackingNumber, fulfillmentCenter: parsed.fulfillmentCenter, monthDayText: parsed.monthDayText });
    }
  }
  return result;
}

export interface AutoShipmentTrackingPreview {
  requestedPurchaseOrderCount: number;
  matchedPurchaseOrderCount: number;
  missingPurchaseOrderNumbers: string[];
  conflictPurchaseOrderNumbers: string[];
  candidateFiles?: AutoShipmentTrackingCandidate[];
  selectedReprintFileName?: string;
  selectionRequired?: boolean;
  canGenerate: boolean;
}

export interface AutoShipmentTrackingCandidate {
  fileName: string;
  modifiedTime?: string;
  matchedPurchaseOrderCount: number;
  missingPurchaseOrderNumbers: string[];
  conflictPurchaseOrderNumbers: string[];
  unexpectedPurchaseOrderNumbers: string[];
  exactMatch: boolean;
}

/** 현재 generation의 PO 집합만 운송장 원본과 대조한다. 웨이브의 다른 PO는 검사하지 않는다. */
export function inspectAutoShipmentTrackingRows(requests: HanjinShipmentRequest[], rows: ReprintDetailRow[]): AutoShipmentTrackingPreview {
  const uniqueRequests = [...new Map(requests.map(request => [normalizeSkuId(request.purchaseOrderNumber), request])).values()];
  const reprintByPo = indexReprintRowsByPurchaseOrder(rows);
  const matched: string[] = [];
  const missing: string[] = [];
  const conflicts: string[] = [];

  for (const request of uniqueRequests) {
    const po = normalizeSkuId(request.purchaseOrderNumber);
    const exactMatches = (reprintByPo.get(po) || []).filter(entry =>
      normalizeCenterName(entry.fulfillmentCenter) === normalizeCenterName(request.fulfillmentCenter)
      && entry.monthDayText === formatMonthDay(request.expectedDate)
      && Boolean(entry.trackingNumber)
    );
    const trackingNumbers = new Set(exactMatches.map(entry => entry.trackingNumber));
    if (trackingNumbers.size === 1) matched.push(po);
    else if (trackingNumbers.size > 1) conflicts.push(po);
    else missing.push(po);
  }

  return {
    requestedPurchaseOrderCount: uniqueRequests.length,
    matchedPurchaseOrderCount: matched.length,
    missingPurchaseOrderNumbers: missing,
    conflictPurchaseOrderNumbers: conflicts,
    canGenerate: uniqueRequests.length > 0 && missing.length === 0 && conflicts.length === 0,
  };
}

export function matchesInvoiceTrackingGroups(invoiceGroups: string[][] | undefined, rows: ReprintDetailRow[]): boolean {
  if (!invoiceGroups) return true;
  const index = indexReprintRowsByPurchaseOrder(rows), used = new Set<string>();
  for (const group of invoiceGroups) {
    const tracking = new Set(group.flatMap(po => (index.get(normalizeSkuId(po)) || []).map(row => row.trackingNumber)));
    if (tracking.size !== 1 || ![...tracking][0] || group.some(po => !index.has(normalizeSkuId(po)))) return false;
    const number = [...tracking][0]; if (used.has(number)) return false; used.add(number);
  }
  return true;
}

export async function inspectAutoShipmentTracking(requests: HanjinShipmentRequest[], invoiceGroups?: string[][]): Promise<AutoShipmentTrackingPreview> {
  const files = await loadReprintDetailFiles();
  const filledNames = new Set<string>();
  const candidates = files.map(file => {
    const rows = fillBlankLabelRows(requests, file.rows, invoiceGroups);
    if (rows !== file.rows) filledNames.add(file.name);
    return inspectAutoShipmentTrackingCandidate(requests, file.name, rows, file.modifiedTime, invoiceGroups);
  });
  // 문구를 직접 읽어 맞춘 파일이 하나라도 있으면, 센터 이름으로 채워 맞춘 파일은 후보에서 뺀다(같은 발주의 옛 송장과 헷갈리지 않게).
  const allExact = candidates.filter(candidate => candidate.exactMatch);
  const labelExact = allExact.filter(candidate => !filledNames.has(candidate.fileName));
  const exactCandidates = labelExact.length ? labelExact : allExact;
  const selected = exactCandidates.length === 1 ? exactCandidates[0] : undefined;
  const best = selected ?? [...candidates].sort((a, b) =>
    b.matchedPurchaseOrderCount - a.matchedPurchaseOrderCount
    || a.missingPurchaseOrderNumbers.length - b.missingPurchaseOrderNumbers.length
    || a.unexpectedPurchaseOrderNumbers.length - b.unexpectedPurchaseOrderNumbers.length
  )[0];

  return {
    requestedPurchaseOrderCount: new Set(requests.map(request => normalizeSkuId(request.purchaseOrderNumber))).size,
    matchedPurchaseOrderCount: best?.matchedPurchaseOrderCount ?? 0,
    missingPurchaseOrderNumbers: best?.missingPurchaseOrderNumbers ?? requests.map(request => normalizeSkuId(request.purchaseOrderNumber)),
    conflictPurchaseOrderNumbers: best?.conflictPurchaseOrderNumbers ?? [],
    candidateFiles: candidates,
    selectedReprintFileName: selected?.fileName,
    selectionRequired: exactCandidates.length > 1,
    canGenerate: Boolean(selected),
  };
}

export function inspectAutoShipmentTrackingCandidate(
  requests: HanjinShipmentRequest[],
  fileName: string,
  rows: ReprintDetailRow[],
  modifiedTime?: string,
  invoiceGroups?: string[][]
): AutoShipmentTrackingCandidate {
  const preview = inspectAutoShipmentTrackingRows(requests, rows);
  const requestedPoSet = new Set(requests.map(request => normalizeSkuId(request.purchaseOrderNumber)));
  const filePoSet = new Set<string>();
  for (const row of rows) {
    const parsed = parseShipmentLabel(row.kLabel);
    for (const po of parsed?.purchaseOrderNumbers ?? []) filePoSet.add(normalizeSkuId(po));
  }
  const unexpectedPurchaseOrderNumbers = [...filePoSet].filter(po => !requestedPoSet.has(po)).sort();
  return {
    fileName,
    modifiedTime,
    matchedPurchaseOrderCount: preview.matchedPurchaseOrderCount,
    missingPurchaseOrderNumbers: preview.missingPurchaseOrderNumbers,
    conflictPurchaseOrderNumbers: preview.conflictPurchaseOrderNumbers,
    unexpectedPurchaseOrderNumbers,
    exactMatch: matchesInvoiceTrackingGroups(invoiceGroups, rows) && preview.canGenerate && unexpectedPurchaseOrderNumbers.length === 0 && filePoSet.size === requestedPoSet.size,
  };
}

function selectExactReprintFile(
  requests: HanjinShipmentRequest[],
  files: ReprintDetailFile[],
  selectedFileName?: string,
  invoiceGroups?: string[][]
): ReprintDetailFile {
  const filledNames = new Set<string>();
  const candidates = files.map(source => {
    const file = { ...source, rows: fillBlankLabelRows(requests, source.rows, invoiceGroups) };
    if (file.rows !== source.rows) filledNames.add(file.name);
    return { file, preview: inspectAutoShipmentTrackingCandidate(requests, file.name, file.rows, file.modifiedTime, invoiceGroups) };
  });
  // 문구를 직접 읽어 맞춘 파일이 있으면 센터 이름으로 채워 맞춘 파일은 뺀다(같은 발주의 옛 송장과 헷갈리지 않게).
  const allExact = candidates.filter(candidate => candidate.preview.exactMatch);
  const labelExact = allExact.filter(candidate => !filledNames.has(candidate.file.name));
  const exact = labelExact.length ? labelExact : allExact;
  if (selectedFileName) {
    const selected = candidates.find(candidate => candidate.file.name === selectedFileName);
    if (!selected) throw new AutoShipmentBlockedError([`선택한 한진 결과파일을 찾지 못했습니다: ${selectedFileName}`]);
    if (!selected.preview.exactMatch) {
      throw new AutoShipmentBlockedError([`선택한 한진 결과파일의 발주번호 집합이 현재 묶음과 정확히 일치하지 않습니다: ${selectedFileName}`]);
    }
    return selected.file;
  }
  if (exact.length === 1) return exact[0].file;
  if (exact.length > 1) {
    throw new AutoShipmentBlockedError([`정확히 일치하는 한진 결과파일이 ${exact.length}개입니다. 화면에서 사용할 파일을 선택해 주세요.`]);
  }
  const best = [...candidates].sort((a, b) => b.preview.matchedPurchaseOrderCount - a.preview.matchedPurchaseOrderCount)[0]?.preview;
  const detail = best
    ? `${best.fileName} (일치 ${best.matchedPurchaseOrderCount}, 누락 ${best.missingPurchaseOrderNumbers.length}, 다른 발주 ${best.unexpectedPurchaseOrderNumbers.length})`
    : "후보 없음";
  throw new AutoShipmentBlockedError([`현재 묶음의 발주번호 집합과 정확히 일치하는 한진 결과파일이 없습니다. 가장 가까운 후보: ${detail}`]);
}

/** 우리가 1단계에서 buildShipmentLabel로 만든 K열 문구를 되읽어 물류센터/입고예정일 표시문구/
 *  발주번호(들)로 되돌린다. 한 줄 형식("... / 발주서 번호 A, B")과 너무 길어 두 줄로 나뉜 형식
 *  ("...\n발주서 번호 A / B")을 둘 다 지원한다(구분자가 다르다 — 실제 buildShipmentLabel 규칙
 *  그대로). 형식을 못 알아보면 null(추측 금지). */
export function parseShipmentLabel(kLabel: string): { fulfillmentCenter: string; monthDayText: string; purchaseOrderNumbers: string[] } | null {
  // 2026-11-05: 문구 끝의 "/ 총수량 N"은 발주번호 읽기에 끼지 않도록 먼저 떼어낸다(옛 파일은 이 부분이 없어도 된다).
  const lines = kLabel.replace(/\s*\/\s*총수량\s*\d+\s*$/, "").split("\n").map(line => line.trim());
  const firstLineMatch = lines[0]?.match(/^(.+?)\s*\/\s*(\d+월\d+일)(?:\s*\/\s*발주서\s*번호\s*(.+))?$/);
  if (!firstLineMatch) return null;
  const [, fulfillmentCenter, monthDayText, inlinePoText] = firstLineMatch;

  let poText: string | null = inlinePoText ?? null;
  if (!poText && lines[1]) {
    const secondLineMatch = lines[1].match(/^발주서\s*번호\s*(.+)$/);
    if (secondLineMatch) poText = secondLineMatch[1];
  }
  if (!poText) return null;

  const separator = inlinePoText ? /,\s*/ : /\s*\/\s*/;
  const purchaseOrderNumbers = poText
    .split(separator)
    .map(token => token.trim())
    .filter(token => /^\d+$/.test(token));
  if (purchaseOrderNumbers.length === 0) return null;

  return { fulfillmentCenter: fulfillmentCenter.trim(), monthDayText, purchaseOrderNumbers };
}

export interface ConfirmedQuantitySourceRow extends ParsedTrackingRow {
  orderedQuantity: string;
}

export interface ConfirmedQuantitySourceFile {
  name: string;
  modifiedTime?: string;
  contentHash?: string;
  rows: ConfirmedQuantitySourceRow[] | null;
}

const CONFIRMED_QUANTITY_HEADERS = {
  purchaseOrderNumber: "발주번호",
  fulfillmentCenter: "물류센터",
  transportType: "입고유형",
  skuId: "상품번호",
  barcode: "상품바코드",
  productName: "상품이름",
  orderedQuantity: "발주수량",
  confirmedQuantity: "확정수량",
  expectedDate: "입고예정일",
} as const;

/** 앱이 만든 PO_FOR_CONFIRM 확정파일을 헤더명으로 다시 읽는다. 파일의 SKU/수량은 아래의
 *  발주서리스트다운 원본 대조를 통과하기 전까지 신뢰하지 않는다. */
export async function parseConfirmedQuantityRowsFromBuffer(buffer: Buffer): Promise<ConfirmedQuantitySourceRow[] | null> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    return null;
  }
  const sheet = workbook.getWorksheet("상품목록") ?? workbook.worksheets[0];
  if (!sheet) return null;

  const requiredHeaders = Object.values(CONFIRMED_QUANTITY_HEADERS);
  let headerRowNumber = 0;
  let columns = new Map<string, number>();
  for (let rowNumber = 1; rowNumber <= Math.min(10, sheet.rowCount); rowNumber += 1) {
    const candidate = new Map<string, number>();
    sheet.getRow(rowNumber).eachCell((cell, column) => candidate.set(cell.text.trim(), column));
    if (requiredHeaders.every(header => candidate.has(header))) {
      headerRowNumber = rowNumber;
      columns = candidate;
      break;
    }
  }
  if (!headerRowNumber) return null;

  const textAt = (rowNumber: number, header: string) => sheet.getCell(rowNumber, columns.get(header)!).text.trim();
  const rows: ConfirmedQuantitySourceRow[] = [];
  for (let rowNumber = headerRowNumber + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const purchaseOrderNumber = textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.purchaseOrderNumber);
    if (!purchaseOrderNumber) continue;
    const confirmedQuantity = textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.confirmedQuantity);
    rows.push({
      purchaseOrderNumber,
      fulfillmentCenter: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.fulfillmentCenter),
      transportType: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.transportType),
      expectedDate: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.expectedDate),
      skuId: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.skuId),
      barcode: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.barcode),
      productName: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.productName),
      orderedQuantity: textAt(rowNumber, CONFIRMED_QUANTITY_HEADERS.orderedQuantity),
      confirmedQuantity,
      trackingNumber: "",
      shippedQuantity: confirmedQuantity,
    });
  }
  return rows;
}

export async function loadConfirmedQuantityFiles(expectedFileNames?: readonly string[]): Promise<ConfirmedQuantitySourceFile[]> {
  const exactNames = expectedFileNames ? new Set(expectedFileNames.map(normalizedFileName).filter(Boolean)) : undefined;
  const files = await listMatchingDriveOrLocalFiles(
    CONFIRMED_QUANTITY_ENV,
    CONFIRMED_QUANTITY_LOCAL_DIR,
    /^PO_FOR_CONFIRM.*\.xlsx$/i,
    exactNames,
  );
  return Promise.all(files.map(async file => ({
    name: file.name,
    modifiedTime: file.modifiedTime,
    contentHash: createHash("sha256").update(file.buffer).digest("hex"),
    rows: await parseConfirmedQuantityRowsFromBuffer(file.buffer),
  })));
}

/** 발주확정서류 생성 단계를 건너뛴 경우, 사용자가 그대로 업로드한 양식을 읽는다. */
async function loadPoUploadTemplateFiles(): Promise<ConfirmedQuantitySourceFile[]> {
  const files = await listMatchingDriveOrLocalFiles(
    PO_UPLOAD_TEMPLATE_ENV,
    PO_UPLOAD_TEMPLATE_LOCAL_DIR,
    /^PO_FOR_CONFIRM.*\.xlsx$/i,
  );
  return Promise.all(files.map(async file => ({
    name: file.name,
    modifiedTime: file.modifiedTime,
    contentHash: createHash("sha256").update(file.buffer).digest("hex"),
    rows: await parseConfirmedQuantityRowsFromBuffer(file.buffer),
  })));
}

/** 파일 이름 괄호 안 발주번호 — 발주확정 단계(po-confirm.ts)가 파일을 찾는 규칙과 같다. 예) PO_FOR_CONFIRM(143933096).xlsx */
function poNumberFromFileName(fileName: string): string {
  return fileName.match(/\((\d+)\)/)?.[1] ?? "";
}

/** 2026-10-28 수정: 예전에는 파일 '내용'에서 발주번호를 찾아 후보가 정확히 1개일 때만 연결했고, 아니면
 *  아무 말 없이 건너뛰어 "파일명이 저장되어 있지 않습니다"로 막혔다. 이제는 ① 내용 후보가 1개면 그것,
 *  ② 내용 후보가 없거나 여럿이면 파일 이름의 발주번호가 정확히 같은 파일이 1개일 때 그것을 쓴다.
 *  연결한 뒤의 검증(SKU·수량·바코드·센터·입고예정일 대조)은 그대로라서 엉뚱한 파일이 쓰이지는 않는다. */
function inferTemplateFileNamesByPo(
  purchaseOrderNumbers: readonly string[],
  files: readonly ConfirmedQuantitySourceFile[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawPo of purchaseOrderNumbers) {
    const po = normalizeSkuId(rawPo);
    const byContent = files.filter(file => file.rows?.some(row => normalizeSkuId(row.purchaseOrderNumber) === po));
    if (byContent.length === 1) { result[po] = normalizedFileName(byContent[0].name); continue; }
    const byName = files.filter(file => poNumberFromFileName(file.name) === po);
    const pool = byContent.length > 1 ? byContent.filter(file => byName.includes(file)) : byName;
    if (pool.length === 1) result[po] = normalizedFileName(pool[0].name);
  }
  return result;
}

/** 파일을 연결하지 못했을 때 사용자가 무엇을 확인할지 알 수 있도록 이유를 구체적으로 만든다. */
function explainMissingConfirmedFile(po: string, files: readonly ConfirmedQuantitySourceFile[]): string {
  const base = `발주번호 ${po}: 확정 완료된 수량 파일을 찾지 못했습니다.`;
  if (files.length === 0) return `${base} 발주서업로드양식 폴더에서 PO_FOR_CONFIRM 파일을 하나도 읽지 못했습니다(Drive 폴더 연결 확인 필요).`;
  const byName = files.filter(file => poNumberFromFileName(file.name) === po);
  const byContent = files.filter(file => file.rows?.some(row => normalizeSkuId(row.purchaseOrderNumber) === po));
  const unreadable = files.filter(file => !file.rows).length;
  if (byName.length > 1) return `${base} 이름에 ${po}가 들어간 파일이 ${byName.length}개입니다: ${byName.map(file => file.name).join(", ")}. 하나만 남겨 주세요.`;
  if (byContent.length > 1) return `${base} 내용에 ${po}가 들어 있는 파일이 ${byContent.length}개입니다: ${byContent.map(file => file.name).join(", ")}. 하나만 남겨 주세요.`;
  return `${base} 폴더의 파일 ${files.length}개(구조를 못 읽은 파일 ${unreadable}개) 중 ${po}가 이름이나 내용에 있는 파일이 없습니다.`;
}

export class AutoShipmentBlockedError extends Error {
  reasons: string[];
  constructor(reasons: string[]) {
    super(reasons.join(" | "));
    this.name = "AutoShipmentBlockedError";
    this.reasons = reasons;
  }
}

export function resolveStoredAutoShipmentGeneration(
  snapshot: Pick<PickingWaveStoreSnapshot, "waves" | "shipments" | "poConfirmationRecords">,
  ownerId: string,
  generationId: string,
  requestedPurchaseOrderNumbers: readonly string[],
): { purchaseOrderNumbers: string[]; invoiceGroups?: string[][]; confirmedQuantityFileNameByPo: Record<string, string>; confirmedQuantityFileHashByName: Record<string, string> } {
  const normalizedOwnerId = ownerId.trim();
  const normalizedGenerationId = generationId.trim();
  const requested = requestedPurchaseOrderNumbers.map(normalizeSkuId).filter(Boolean);
  const requestedSet = new Set(requested);
  const candidates = [
    snapshot.waves.find(wave => wave.id === normalizedOwnerId)?.outputGenerations?.find(generation => generation.generationId === normalizedGenerationId),
    snapshot.shipments.find(shipment => shipment.id === normalizedOwnerId && shipment.outputGeneration?.generationId === normalizedGenerationId)?.outputGeneration,
  ].filter((generation): generation is NonNullable<typeof generation> => Boolean(generation));

  const reasons: string[] = [];
  if (!normalizedOwnerId || !normalizedGenerationId) reasons.push("Shipment 묶음 식별값이 없습니다.");
  if (requested.length === 0 || requestedSet.size !== requested.length) reasons.push("요청 발주번호가 비어 있거나 중복됐습니다.");
  if (candidates.length !== 1) {
    reasons.push(candidates.length === 0
      ? "공용 저장소에서 현재 Shipment 묶음을 찾지 못했습니다. 화면을 새로고침해 주세요."
      : "같은 Shipment 묶음 식별값이 중복되어 생성을 차단했습니다.");
  }
  const generation = candidates[0];
  if (generation?.supersededByGenerationId) reasons.push("새 송장파일로 대체된 이전 대상입니다. 작업센터에서 현재 대상을 열어 주세요.");
  const stored = generation?.purchaseOrderNumbers.map(normalizeSkuId).filter(Boolean) || [];
  const storedSet = new Set(stored);
  if (generation && (stored.length === 0 || storedSet.size !== stored.length)) reasons.push("저장된 Shipment 묶음의 발주번호가 비어 있거나 중복됐습니다.");
  if (generation && (storedSet.size !== requestedSet.size || [...storedSet].some(po => !requestedSet.has(po)))) {
    reasons.push("공용 저장소의 Shipment 묶음과 요청 발주번호 집합이 정확히 일치하지 않습니다.");
  }

  const confirmedQuantityFileNameByPo: Record<string, string> = {};
  const confirmedQuantityFileHashByName: Record<string, string> = {};
  for (const po of stored) {
    const records = snapshot.poConfirmationRecords.filter(record => normalizeSkuId(record.poNumber) === po);
    if (records.length > 1) {
      reasons.push(`발주번호 ${po}: 발주확정 파일 연결 기록이 중복됐습니다.`);
      continue;
    }
    // 연결 기록이 없으면 발주서업로드양식에서 PO+SKU를 검증해 자동 선택한다.
    if (records.length === 0) continue;
    const record = records[0];
    // stage는 쿠팡에서 실제 승인됐는지의 별도 상태다. 여기서는 수량 원본을 특정하는
    // generatedFileName과 원본 검사 메타데이터만 사용하고, stage를 생성 완료로 바꾸지 않는다.
    const fileName = normalizedFileName(record.generatedFileName || "");
    if (!fileName) reasons.push(`발주번호 ${po}: 생성한 발주확정 파일명이 저장되어 있지 않습니다.`);
    if (!record.sourceFileHash || record.selectedRowCount <= 0) reasons.push(`발주번호 ${po}: 발주확정 원본 검사 정보가 없어 생성을 차단했습니다.`);
    if (fileName) confirmedQuantityFileNameByPo[po] = fileName;
    if (fileName && record.generatedFileHash) {
      if (confirmedQuantityFileHashByName[fileName] && confirmedQuantityFileHashByName[fileName] !== record.generatedFileHash) reasons.push(`발주번호 ${po}: 확정파일 연결 내용이 충돌합니다.`);
      confirmedQuantityFileHashByName[fileName] = record.generatedFileHash;
    }
  }

  if (reasons.length > 0) throw new AutoShipmentBlockedError([...new Set(reasons)]);
  return { purchaseOrderNumbers: generation!.purchaseOrderNumbers, invoiceGroups: generation!.invoiceGroups, confirmedQuantityFileNameByPo, confirmedQuantityFileHashByName };
}

function nonNegativeInteger(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function comparableDate(value: string): string {
  return value.replace(/\D/g, "");
}

/** 각 발주가 저장 상태에 기록한 정확한 확정파일만 사용하고, 그 파일의 모든 PO+SKU를 현재
 *  발주서리스트다운 인덱스와 대조한다. 파일명이 없거나 같은 이름이 둘이거나 SKU/원수량이
 *  조금이라도 다르면 임의 선택·보정 없이 전체를 차단한다. */
export function resolveConfirmedQuantityRowsForShipment(
  requests: readonly HanjinShipmentRequest[],
  sourceRecords: readonly PurchaseOrderSourceRecord[],
  confirmedFiles: readonly ConfirmedQuantitySourceFile[],
  confirmedQuantityFileNameByPo: Readonly<Record<string, string>>,
  /** 2026-09-18 신규, 기본 false(기존 동작 그대로 유지) — true면 연결된 확정수량 파일을 못 찾은
   *  발주번호도 막지 않고 발주서 원본의 발주수량을 그대로 확정수량으로 쓴다. 실사용 확인
   *  (07_오늘작업기록_2026-09-17.md): Supplier Hub 쉽먼트 일괄등록 양식은 다운로드 시점에
   *  이미 확정수량이 프리필되어 있어, 별도 확정파일과의 대조 없이도 정확하다. 이 옵션을 켠
   *  호출부(발주묶음 전용 /api/wms/logistics/build-shipment)만 이 완화된 동작을 쓰고, 기존
   *  웨이브 기반 호출부(build-shipment-auto)는 옵션을 안 켜서 예전과 완전히 동일하게 동작한다. */
  allowUnconfirmedQuantityFallback = false,
): { rows: ParsedTrackingRow[]; fileNames: string[] } {
  const expectedPoNumbers = [...new Set(requests.map(request => normalizeSkuId(request.purchaseOrderNumber)).filter(Boolean))];
  const expectedPoSet = new Set(expectedPoNumbers);
  const blockingReasons: string[] = [];

  const linkedFileNameByPo = new Map<string, string>();
  for (const [rawPo, rawFileName] of Object.entries(confirmedQuantityFileNameByPo)) {
    const po = normalizeSkuId(rawPo);
    const fileName = normalizedFileName(rawFileName);
    if (!po || !fileName) continue;
    if (linkedFileNameByPo.has(po) && linkedFileNameByPo.get(po) !== fileName) {
      blockingReasons.push(`발주번호 ${po}의 확정수량 파일 연결이 중복됐습니다.`);
    } else {
      linkedFileNameByPo.set(po, fileName);
    }
  }

  const filesByName = new Map<string, ConfirmedQuantitySourceFile[]>();
  for (const file of confirmedFiles) {
    const name = normalizedFileName(file.name);
    const sameName = filesByName.get(name) || [];
    sameName.push(file);
    filesByName.set(name, sameName);
  }

  const sourceRowsByPo = new Map<string, PurchaseOrderSourceRecord[]>();
  for (const source of sourceRecords) {
    const po = normalizeSkuId(source.purchaseOrderNumber);
    if (!expectedPoSet.has(po)) continue;
    const rows = sourceRowsByPo.get(po) || [];
    rows.push(source);
    sourceRowsByPo.set(po, rows);
  }

  const resolvedRows: ParsedTrackingRow[] = [];
  const usedFileNames = new Set<string>();
  for (const po of expectedPoNumbers) {
    const linkedFileName = linkedFileNameByPo.get(po);
    if (!linkedFileName) {
      if (!allowUnconfirmedQuantityFallback) {
        blockingReasons.push(explainMissingConfirmedFile(po, confirmedFiles));
        continue;
      }
      const fallbackSourceRows = sourceRowsByPo.get(po) || [];
      if (fallbackSourceRows.length === 0) {
        blockingReasons.push(`현재 선택 발주번호가 발주서 원본에 없습니다: ${po}`);
        continue;
      }
      const seenSku = new Set<string>();
      for (const source of fallbackSourceRows) {
        const sku = normalizeSkuId(source.skuId);
        if (!sku) { blockingReasons.push(`발주번호 ${po}: 발주서 원본에 상품번호가 빈 행이 있습니다.`); continue; }
        if (seenSku.has(sku)) { blockingReasons.push(`발주번호 ${po}: 발주서 원본에 상품번호 ${sku}가 중복됐습니다.`); continue; }
        seenSku.add(sku);
        resolvedRows.push({
          purchaseOrderNumber: source.purchaseOrderNumber,
          fulfillmentCenter: source.fulfillmentCenterName,
          transportType: "쉽먼트",
          expectedDate: source.expectedArrivalDate,
          skuId: source.skuId,
          barcode: source.barcode,
          productName: source.optionName ? `${source.productName}, ${source.optionName}` : source.productName,
          confirmedQuantity: String(source.orderedQuantity),
          trackingNumber: "",
          shippedQuantity: String(source.orderedQuantity),
        });
      }
      continue;
    }
    const matchingFiles = filesByName.get(linkedFileName) || [];
    if (matchingFiles.length !== 1) {
      blockingReasons.push(matchingFiles.length === 0
        ? `발주번호 ${po}: 연결된 확정수량 파일을 찾지 못했습니다 — ${linkedFileName}`
        : `발주번호 ${po}: 같은 이름의 확정수량 파일이 ${matchingFiles.length}개여서 하나로 확정할 수 없습니다 — ${linkedFileName}`);
      continue;
    }
    const confirmedFile = matchingFiles[0];
    if (!confirmedFile.rows) {
      blockingReasons.push(`발주번호 ${po}: 연결된 확정수량 파일 구조를 읽지 못했습니다 — ${linkedFileName}`);
      continue;
    }
    usedFileNames.add(confirmedFile.name);

    const sourceRows = sourceRowsByPo.get(po) || [];
    if (sourceRows.length === 0) {
      blockingReasons.push(`현재 선택 발주번호가 발주서 원본에 없습니다: ${po}`);
      continue;
    }
    const sourceBySku = new Map<string, PurchaseOrderSourceRecord>();
    for (const source of sourceRows) {
      const sku = normalizeSkuId(source.skuId);
      if (!sku) blockingReasons.push(`발주번호 ${po}: 발주서 원본에 상품번호가 빈 행이 있습니다.`);
      else if (sourceBySku.has(sku)) blockingReasons.push(`발주번호 ${po}: 발주서 원본에 상품번호 ${sku}가 중복됐습니다.`);
      else sourceBySku.set(sku, source);
    }

    const fileRows = confirmedFile.rows.filter(row => normalizeSkuId(row.purchaseOrderNumber) === po);
    const confirmedBySku = new Map<string, ConfirmedQuantitySourceRow>();
    for (const row of fileRows) {
      const sku = normalizeSkuId(row.skuId);
      if (!sku) blockingReasons.push(`발주번호 ${po}: 확정수량 파일에 상품번호가 빈 행이 있습니다.`);
      else if (confirmedBySku.has(sku)) blockingReasons.push(`발주번호 ${po}: 확정수량 파일에 상품번호 ${sku}가 중복됐습니다.`);
      else confirmedBySku.set(sku, row);
    }

    for (const [sku, source] of sourceBySku) {
      const confirmed = confirmedBySku.get(sku);
      if (!confirmed) {
        blockingReasons.push(`발주번호 ${po}: 확정수량 파일에 상품번호 ${sku}가 없습니다.`);
        continue;
      }
      const orderedQuantity = nonNegativeInteger(confirmed.orderedQuantity);
      const confirmedQuantity = nonNegativeInteger(confirmed.confirmedQuantity);
      let valid = true;
      if (orderedQuantity !== source.orderedQuantity) {
        blockingReasons.push(`발주번호 ${po} 상품번호 ${sku}: 확정수량 파일의 발주수량 ${confirmed.orderedQuantity || "빈 값"}이 현재 원본 ${source.orderedQuantity}과 다릅니다.`);
        valid = false;
      }
      if (confirmedQuantity === null || confirmedQuantity > source.orderedQuantity) {
        blockingReasons.push(`발주번호 ${po} 상품번호 ${sku}: 확정수량은 0 이상 ${source.orderedQuantity} 이하의 정수여야 합니다.`);
        valid = false;
      }
      if (normalizeSkuId(confirmed.barcode) !== normalizeSkuId(source.barcode)) {
        blockingReasons.push(`발주번호 ${po} 상품번호 ${sku}: 확정수량 파일과 발주서 원본의 바코드가 다릅니다.`);
        valid = false;
      }
      if (normalizeCenterName(confirmed.fulfillmentCenter) !== normalizeCenterName(source.fulfillmentCenterName)) {
        blockingReasons.push(`발주번호 ${po} 상품번호 ${sku}: 확정수량 파일과 발주서 원본의 물류센터가 다릅니다.`);
        valid = false;
      }
      if (comparableDate(confirmed.expectedDate) !== comparableDate(source.expectedArrivalDate)) {
        blockingReasons.push(`발주번호 ${po} 상품번호 ${sku}: 확정수량 파일과 발주서 원본의 입고예정일이 다릅니다.`);
        valid = false;
      }
      if (!valid || confirmedQuantity === null) continue;
      resolvedRows.push({
        purchaseOrderNumber: source.purchaseOrderNumber,
        fulfillmentCenter: source.fulfillmentCenterName,
        transportType: "쉽먼트",
        expectedDate: source.expectedArrivalDate,
        skuId: source.skuId,
        barcode: source.barcode,
        productName: source.optionName ? `${source.productName}, ${source.optionName}` : source.productName,
        confirmedQuantity: String(confirmedQuantity),
        trackingNumber: "",
        shippedQuantity: String(confirmedQuantity),
      });
    }
    for (const sku of confirmedBySku.keys()) {
      if (!sourceBySku.has(sku)) blockingReasons.push(`발주번호 ${po}: 확정수량 파일에 현재 발주서 원본에 없는 상품번호 ${sku}가 있습니다.`);
    }
  }

  if (blockingReasons.length > 0) throw new AutoShipmentBlockedError([...new Set(blockingReasons)]);
  return { rows: resolvedRows, fileNames: [...usedFileNames] };
}

export interface AutoShipmentResult {
  buffer: Buffer;
  includedCount: number;
  includedPurchaseOrderNumbers: string[];
  trackingNumbersUsed: string[];
  reprintFileNames: string[];
  confirmedQuantityFileNames: string[];
  /** 날짜별 물류 화면이 검증 완료 후 송장번호를 채울 때 쓰는 PO별 한진 송장번호. */
  invoiceNumbersByPurchaseOrder: Record<string, string>;
}

/** 최종 검증된 쉽먼트 행에서만 PO별 송장번호를 만든다. PO가 다른 센터/날짜에 중복되거나
 * 한 PO의 행에 서로 다른 송장번호가 있으면 파일을 만들기 전에 차단한다. */
export function buildInvoiceNumbersByPurchaseOrder(
  requests: readonly HanjinShipmentRequest[],
  resolvedRows: readonly ParsedTrackingRow[],
): Record<string, string> {
  const expectedShippingKeyByPo = new Map<string, string>();
  for (const request of requests) {
    const po = normalizeSkuId(request.purchaseOrderNumber);
    if (!po) continue;
    const shippingKey = `${normalizeCenterName(request.fulfillmentCenter)}::${request.expectedDate.replace(/\D/g, "")}`;
    const previous = expectedShippingKeyByPo.get(po);
    if (previous && previous !== shippingKey) {
      throw new AutoShipmentBlockedError([`발주번호 ${po}가 서로 다른 물류센터/입고예정일 묶음에 중복되어 송장번호를 확정할 수 없습니다.`]);
    }
    expectedShippingKeyByPo.set(po, shippingKey);
  }

  const trackingByPo = new Map<string, Set<string>>();
  for (const row of resolvedRows) {
    const po = normalizeSkuId(row.purchaseOrderNumber);
    const expectedShippingKey = expectedShippingKeyByPo.get(po);
    const actualShippingKey = `${normalizeCenterName(row.fulfillmentCenter)}::${row.expectedDate.replace(/\D/g, "")}`;
    if (!expectedShippingKey || expectedShippingKey !== actualShippingKey) {
      throw new AutoShipmentBlockedError([`발주번호 ${po || "미확인"}의 최종 쉽먼트 행이 현재 물류센터/입고예정일 묶음과 다릅니다.`]);
    }
    if (!row.trackingNumber) {
      throw new AutoShipmentBlockedError([`발주번호 ${po}: 검증된 송장번호가 없어 송장번호를 확정할 수 없습니다.`]);
    }
    const values = trackingByPo.get(po) || new Set<string>();
    values.add(row.trackingNumber);
    trackingByPo.set(po, values);
  }

  const result: Record<string, string> = {};
  for (const po of [...expectedShippingKeyByPo.keys()].sort()) {
    const trackingNumbers = trackingByPo.get(po) || new Set<string>();
    if (trackingNumbers.size !== 1) {
      throw new AutoShipmentBlockedError([`발주번호 ${po}의 최종 송장번호가 ${trackingNumbers.size === 0 ? "없거나" : "여러 개여서"} 확정할 수 없습니다.`]);
    }
    result[po] = [...trackingNumbers][0];
  }
  return result;
}

export function findTrackingNumbersReusedAcrossShippingGroups(rows: readonly ParsedTrackingRow[]): string[] {
  const shippingKeysByTracking = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.trackingNumber) continue;
    const shippingKey = `${normalizeCenterName(row.fulfillmentCenter)}::${row.expectedDate.replace(/\D/g, "")}`;
    const keys = shippingKeysByTracking.get(row.trackingNumber) || new Set<string>();
    keys.add(shippingKey);
    shippingKeysByTracking.set(row.trackingNumber, keys);
  }
  return [...shippingKeysByTracking.entries()].filter(([, keys]) => keys.size > 1).map(([trackingNumber]) => trackingNumber);
}

/** 웨이브의 (발주번호+물류센터+입고예정일)마다: (1) 확정수량 파일에서 SKU 행을 찾고, (2) 재출력
 *  세부내역에서 운송장번호를 찾아, 물류센터·입고예정일까지 전부 정확히 일치할 때만 합친다.
 *  하나라도 어긋나면 그 사유를 모아 AutoShipmentBlockedError로 던지고, 전체 생성을 만들지 않는다
 *  (부분 생성 금지 — 발주번호가 여러 개인 합배송 그룹은 grouping.ts가 아니라 여기서도
 *  groupRequestsByCenterAndDate를 그대로 재사용해 결정하므로 절대 재분리되지 않는다). 최종
 *  파일은 buildShipmentCreationUploadFile(기존 3단계 로직 그대로, 수정 없음)로 만든다. */
export async function buildAutoShipmentFile(
  requests: HanjinShipmentRequest[],
  sourceRecords: PurchaseOrderSourceRecord[],
  templateBuffer?: Buffer,
  options: { invoiceGroups?: string[][]; selectedReprintFileName?: string; confirmedQuantityFileNameByPo?: Record<string, string>; confirmedQuantityFileHashByName?: Record<string, string>; allowUnconfirmedQuantityFallback?: boolean } = {}
): Promise<AutoShipmentResult> {
  const groups = groupRequestsByCenterAndDate(requests);

  const confirmedQuantityFileNameByPo = { ...(options.confirmedQuantityFileNameByPo || {}) };
  const expectedConfirmedFileNames = [...new Set(Object.values(confirmedQuantityFileNameByPo).map(normalizedFileName).filter(Boolean))];
  const linkedFiles = await loadConfirmedQuantityFiles(expectedConfirmedFileNames);
  const missingPurchaseOrders = requests
    .map(request => normalizeSkuId(request.purchaseOrderNumber))
    .filter(po => po && !confirmedQuantityFileNameByPo[po]);
  const templateFiles = missingPurchaseOrders.length > 0 ? await loadPoUploadTemplateFiles() : [];
  const inferred = inferTemplateFileNamesByPo(missingPurchaseOrders, templateFiles);
  Object.assign(confirmedQuantityFileNameByPo, inferred);
  const confirmedFiles = [...linkedFiles, ...templateFiles];
  for (const file of confirmedFiles) {
    const expectedHash = options.confirmedQuantityFileHashByName?.[normalizedFileName(file.name)];
    if (expectedHash && expectedHash !== file.contentHash) throw new AutoShipmentBlockedError(["연결 후 확정파일의 내용이 변경되었습니다. 발주확정 수량을 다시 확인해 주세요."]);
  }
  const confirmed = resolveConfirmedQuantityRowsForShipment(requests, sourceRecords, confirmedFiles, confirmedQuantityFileNameByPo, options.allowUnconfirmedQuantityFallback);

  const reprintFiles = await loadReprintDetailFiles();
  if (reprintFiles.length === 0) {
    throw new AutoShipmentBlockedError(["현재 웨이브와 일치하는 재출력 파일을 찾지 못했습니다."]);
  }
  const selectedReprintFile = selectExactReprintFile(requests, reprintFiles, options.selectedReprintFileName, options.invoiceGroups);
  if (!matchesInvoiceTrackingGroups(options.invoiceGroups, selectedReprintFile.rows)) throw new AutoShipmentBlockedError(["이번 송장파일의 분할과 한진 재출력 결과가 다릅니다. 새 송장 업로드 결과를 확인해 주세요."]);
  const reprint = { rows: selectedReprintFile.rows, fileNames: [selectedReprintFile.name] };

  const confirmedByPo = new Map<string, ParsedTrackingRow[]>();
  for (const row of confirmed.rows) {
    const key = normalizeSkuId(row.purchaseOrderNumber);
    if (!confirmedByPo.has(key)) confirmedByPo.set(key, []);
    confirmedByPo.get(key)!.push(row);
  }

  const reprintByPo = indexReprintRowsByPurchaseOrder(reprint.rows);

  const blockingReasons: string[] = [];
  const resolvedRows: ParsedTrackingRow[] = [];
  const trackingNumbersUsed = new Set<string>();

  for (const group of groups) {
    const expectedMonthDay = formatMonthDay(group.expectedDate);
    const expectedDateDigits = group.expectedDate.replace(/[^\d]/g, "");

    for (const po of group.purchaseOrderNumbers) {
      const key = normalizeSkuId(po);

      const confirmedRows = confirmedByPo.get(key) || [];
      if (confirmedRows.length === 0) {
        blockingReasons.push(`현재 선택 발주번호가 발주서 원본에 없습니다: ${po}(${group.fulfillmentCenter})`);
        continue;
      }
      if (confirmedRows.some(row => normalizeCenterName(row.fulfillmentCenter) !== normalizeCenterName(group.fulfillmentCenter))) {
        blockingReasons.push(
          `물류센터 불일치(발주서 원본) — 발주번호 ${po}: 웨이브=${group.fulfillmentCenter}, 원본=${[...new Set(confirmedRows.map(r => r.fulfillmentCenter))].join(", ")}`
        );
        continue;
      }
      if (confirmedRows.some(row => row.expectedDate.replace(/[^\d]/g, "") !== expectedDateDigits)) {
        blockingReasons.push(
          `입고예정일 불일치(발주서 원본) — 발주번호 ${po}: 웨이브=${group.expectedDate}, 원본=${[...new Set(confirmedRows.map(r => r.expectedDate))].join(", ")}`
        );
        continue;
      }

      const reprintEntries = reprintByPo.get(key) || [];
      if (reprintEntries.length === 0) {
        blockingReasons.push(`송장번호가 없는 발주번호: ${po}(${group.fulfillmentCenter}) — 재출력 파일에서 찾지 못했습니다.`);
        continue;
      }
      const exactMatches = reprintEntries.filter(
        entry => normalizeCenterName(entry.fulfillmentCenter) === normalizeCenterName(group.fulfillmentCenter) && entry.monthDayText === expectedMonthDay
      );
      if (exactMatches.length === 0) {
        const centerMismatch = reprintEntries.some(entry => normalizeCenterName(entry.fulfillmentCenter) !== normalizeCenterName(group.fulfillmentCenter));
        const dateMismatch = reprintEntries.some(entry => entry.monthDayText !== expectedMonthDay);
        if (centerMismatch) {
          blockingReasons.push(
            `물류센터 불일치(재출력 파일) — 발주번호 ${po}: 웨이브=${group.fulfillmentCenter}, 파일=${[...new Set(reprintEntries.map(e => e.fulfillmentCenter))].join(", ")}`
          );
        }
        if (dateMismatch) {
          blockingReasons.push(
            `입고예정일 불일치(재출력 파일) — 발주번호 ${po}: 웨이브=${expectedMonthDay}, 파일=${[...new Set(reprintEntries.map(e => e.monthDayText))].join(", ")}`
          );
        }
        if (!centerMismatch && !dateMismatch) {
          blockingReasons.push(`송장번호가 없는 발주번호: ${po}(${group.fulfillmentCenter})`);
        }
        continue;
      }

      const trackingSet = new Set(exactMatches.map(entry => entry.trackingNumber).filter(Boolean));
      if (trackingSet.size > 1) {
        blockingReasons.push(`동일 발주번호에 서로 다른 운송장번호가 있습니다: ${po} → ${[...trackingSet].join(", ")}`);
        continue;
      }
      const trackingNumber = [...trackingSet][0];
      if (!trackingNumber) {
        blockingReasons.push(`송장번호가 없는 발주번호: ${po}(${group.fulfillmentCenter})`);
        continue;
      }

      trackingNumbersUsed.add(trackingNumber);
      for (const row of confirmedRows) resolvedRows.push({ ...row, trackingNumber });
    }

    // 같은 센터·날짜라도 한진 송장파일은 총수량 200개 기준으로 발주서 단위 분할될 수 있다.
    // 각 발주번호가 정확히 한 운송장에만 연결되면 여러 운송장번호를 정상으로 인정한다.
  }

  if (blockingReasons.length > 0) {
    throw new AutoShipmentBlockedError(blockingReasons);
  }

  const reusedAcrossGroups = findTrackingNumbersReusedAcrossShippingGroups(resolvedRows);
  if (reusedAcrossGroups.length > 0) {
    throw new AutoShipmentBlockedError(reusedAcrossGroups.map(trackingNumber =>
      `서로 다른 물류센터/입고예정일에 같은 운송장번호가 연결되어 생성을 차단했습니다: ${trackingNumber}`
    ));
  }

  const expectedPoSet = new Set(requests.map(request => normalizeSkuId(request.purchaseOrderNumber)));
  const resolvedPoSet = new Set(resolvedRows.map(row => normalizeSkuId(row.purchaseOrderNumber)));
  if (expectedPoSet.size !== resolvedPoSet.size || [...expectedPoSet].some(po => !resolvedPoSet.has(po))) {
    throw new AutoShipmentBlockedError(["generation 발주번호 집합과 Shipment 출력 발주번호 집합이 일치하지 않습니다."]);
  }
  const invoiceNumbersByPurchaseOrder = buildInvoiceNumbersByPurchaseOrder(requests, resolvedRows);

  const targets = requests.map(r => ({ purchaseOrderNumber: r.purchaseOrderNumber, fulfillmentCenter: r.fulfillmentCenter }));
  const result = await buildShipmentCreationUploadFile(resolvedRows, targets, templateBuffer);

  return {
    buffer: result.buffer,
    includedCount: result.includedCount,
    includedPurchaseOrderNumbers: [...resolvedPoSet].sort(),
    trackingNumbersUsed: [...trackingNumbersUsed],
    reprintFileNames: reprint.fileNames,
    confirmedQuantityFileNames: confirmed.fileNames,
    invoiceNumbersByPurchaseOrder,
  };
}
