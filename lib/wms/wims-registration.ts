export type WimsRegistrationStatus = "reviewing" | "approved" | "rejected" | "unknown";

export interface WimsRegistrationRow {
  productName: string;
  modelSku: string;
  estimateId: string;
  skuId: string;
  barcode: string;
  status: WimsRegistrationStatus;
  statusLabel: string;
  registeredAt: string;
}

export interface WimsRegistrationSnapshot {
  rows: WimsRegistrationRow[];
  reviewingCount: number;
  approvedCount: number;
  rejectedCount: number;
  unknownCount: number;
}

const HEADER_ALIASES = {
  productName: ["상품명"],
  registeredAt: ["상품등록일", "상품 등록일"],
  barcode: ["바코드"],
  estimateId: ["견적서ID", "견적서 ID"],
  skuId: ["SKUID", "SKU ID"],
  status: ["상태"],
} as const;

function compact(value: string): string {
  return value.replace(/\s+/g, "").trim().toUpperCase();
}

function findColumn(headers: string[], aliases: readonly string[]): number {
  const normalized = headers.map(compact);
  return normalized.findIndex(header => aliases.some(alias => header === compact(alias)));
}

function cleanCell(value: string | undefined): string {
  return String(value ?? "").replace(/\r/g, "").trim();
}

function normalizeStatus(raw: string): WimsRegistrationStatus {
  const value = compact(raw);
  if (value.includes("등록불가") || value.includes("반려")) return "rejected";
  if (value.includes("검수완료") || value.includes("등록완료")) return "approved";
  if (value.includes("검수중") || value.includes("등록진행") || value.includes("승인대기")) return "reviewing";
  return "unknown";
}

/**
 * 상품명 끝의 모델SKU를 꺼낸다. 새 표기는 하이픈 없이 색상코드가 바로 붙는다(we00193BK, wn011140SI).
 * 2026-10-23: 예전 규칙은 숫자 뒤에 글자가 바로 붙으면 못 읽어, 오늘 등록한 건이 전부 '제품DB에 없음'으로 나왔다.
 */
/** 2026-12-11: 색상코드 뒤 사이즈 숫자(wb011425SI1621)까지 모델SKU로 읽는다. 전에는 빈칸이 되어 제품DB 연결이 빠졌다. */
export function extractModelSku(productName: string): string {
  const tokens = productName.match(/\b[A-Za-z]{1,8}\d{3,}(?:[A-Za-z]{1,6}\d*)?(?:[-_][A-Za-z0-9]+)*\b/g) || [];
  return tokens.length > 0 ? tokens[tokens.length - 1] : "";
}

function cleanBarcode(raw: string): string {
  const match = raw.toUpperCase().match(/\bR[0-9A-Z-]+\b/);
  return match?.[0] || "";
}

/** WIMS 표를 브라우저에서 복사했을 때 생성되는 탭 구분 텍스트를 읽는다. */
export function parseWimsClipboard(text: string): WimsRegistrationSnapshot {
  const lines = text.split(/\n/).map(line => line.replace(/\r/g, "").trim()).filter(Boolean);
  const headerLineIndex = lines.findIndex(line => {
    const cells = line.split("\t");
    return findColumn(cells, HEADER_ALIASES.productName) >= 0 && findColumn(cells, HEADER_ALIASES.status) >= 0;
  });
  if (headerLineIndex < 0) throw new Error("WIMS 표 머리글(상품명·상태)을 찾지 못했습니다. 표의 머리글부터 행까지 복사해주세요.");

  const headers = lines[headerLineIndex].split("\t").map(cleanCell);
  const indexes = {
    productName: findColumn(headers, HEADER_ALIASES.productName),
    registeredAt: findColumn(headers, HEADER_ALIASES.registeredAt),
    barcode: findColumn(headers, HEADER_ALIASES.barcode),
    estimateId: findColumn(headers, HEADER_ALIASES.estimateId),
    skuId: findColumn(headers, HEADER_ALIASES.skuId),
    status: findColumn(headers, HEADER_ALIASES.status),
  };

  const tabularLines = lines.slice(headerLineIndex + 1).filter(line => line.includes("\t"));
  const tabularRows = tabularLines.map(line => line.split("\t")).filter(cells => cleanCell(cells[indexes.productName])).map(cells => {
    const productName = cleanCell(cells[indexes.productName]);
    const statusLabel = cleanCell(cells[indexes.status]);
    const skuRaw = indexes.skuId >= 0 ? cleanCell(cells[indexes.skuId]) : "";
    return {
      productName,
      modelSku: extractModelSku(productName),
      estimateId: indexes.estimateId >= 0 ? cleanCell(cells[indexes.estimateId]) : "",
      skuId: /^\d+$/.test(skuRaw) ? skuRaw : "",
      barcode: indexes.barcode >= 0 ? cleanBarcode(cleanCell(cells[indexes.barcode])) : "",
      status: normalizeStatus(statusLabel),
      statusLabel,
      registeredAt: indexes.registeredAt >= 0 ? cleanCell(cells[indexes.registeredAt]) : "",
    } satisfies WimsRegistrationRow;
  });

  const rows = tabularRows.length > 0 ? tabularRows : parseVerticalWimsRows(lines.slice(headerLineIndex + 1));

  if (rows.length === 0) throw new Error("복사한 내용에서 상품 행을 찾지 못했습니다.");
  return {
    rows,
    reviewingCount: rows.filter(row => row.status === "reviewing").length,
    approvedCount: rows.filter(row => row.status === "approved").length,
    rejectedCount: rows.filter(row => row.status === "rejected").length,
    unknownCount: rows.filter(row => row.status === "unknown").length,
  };
}

function parseVerticalWimsRows(lines: string[]): WimsRegistrationRow[] {
  const dateIndexes = lines.map((line, index) => (/^\d{4}\/\d{2}\/\d{2}$/.test(line) ? index : -1)).filter(index => index >= 1);
  return dateIndexes.map((dateIndex, position) => {
    const productIndex = dateIndex - 1;
    const nextProductIndex = position + 1 < dateIndexes.length ? dateIndexes[position + 1] - 1 : lines.length;
    const segment = lines.slice(productIndex, nextProductIndex);
    const productName = segment[0] || "";
    const statusLabel = segment.find(line => ["상품 등록 불가", "상품 검수 완료", "상품 검수중", "상품 등록 진행중"].includes(line)) || "";
    const statusIndex = statusLabel ? segment.indexOf(statusLabel) : segment.length;
    const barcode = cleanBarcode(segment.find(line => /^R[0-9A-Z-]+$/i.test(line)) || "");
    const openParenIndex = segment.indexOf("(");
    const estimateId = openParenIndex >= 0 && /^\d+$/.test(segment[openParenIndex + 1] || "") ? segment[openParenIndex + 1] : "";
    let skuId = "";
    for (let index = statusIndex - 1; index >= 0; index -= 1) {
      if (/^\d{6,}$/.test(segment[index])) {
        if (segment[index] !== estimateId) skuId = segment[index];
        break;
      }
      if (segment[index] === "-") break;
    }
    const time = /^\d{2}:\d{2}:\d{2}$/.test(segment[2] || "") ? segment[2] : "";
    return {
      productName,
      modelSku: extractModelSku(productName),
      estimateId,
      skuId,
      barcode,
      status: normalizeStatus(statusLabel),
      statusLabel,
      registeredAt: [segment[1], time].filter(Boolean).join(" "),
    } satisfies WimsRegistrationRow;
  }).filter(row => row.productName && row.statusLabel);
}

/** 2026-11-04: 지난 전송과 비교해 '새 결과'를 찾기 위한 행 식별자(모델SKU + 등록일시). 상태는 비교 대상이라 넣지 않는다. */
export function wimsRowKey(row: Pick<WimsRegistrationRow, "modelSku" | "productName" | "registeredAt">): string {
  return `${row.modelSku || row.productName}|${String(row.registeredAt || "").trim()}`;
}

export function wimsStatusMap(rows: Pick<WimsRegistrationRow, "modelSku" | "productName" | "registeredAt" | "status">[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const row of rows) map[wimsRowKey(row)] = row.status;
  return map;
}

/** 2026-11-11: 지난 수집본과 비교해 바뀐 것. 서버가 저장하는 상태 표(wimsStatusMap)와 같은 식별자로 맞춰, 같은 식별자가 겹쳐도 가짜 변경이 생기지 않게 한다. */
export interface WimsChanges {
  /** 지난 수집본에 없던 새 등록건 */
  added: WimsRegistrationRow[];
  /** 반려로 바뀐 건 */
  rejected: WimsRegistrationRow[];
  /** 검수완료로 바뀐 건 */
  approved: WimsRegistrationRow[];
  /** 그 밖의 상태 변화(예: 반려 → 검수중) */
  other: { row: WimsRegistrationRow; before: string }[];
  total: number;
}

export function diffWimsStatuses(rows: WimsRegistrationRow[], before: Record<string, string>): WimsChanges {
  const latest = new Map<string, WimsRegistrationRow>();
  for (const row of rows) latest.set(wimsRowKey(row), row);
  const changes: WimsChanges = { added: [], rejected: [], approved: [], other: [], total: 0 };
  for (const [key, row] of latest) {
    const old = before[key];
    if (old === undefined) changes.added.push(row);
    else if (old === row.status) continue;
    else if (row.status === "rejected") changes.rejected.push(row);
    else if (row.status === "approved") changes.approved.push(row);
    else changes.other.push({ row, before: old });
  }
  changes.total = changes.added.length + changes.rejected.length + changes.approved.length + changes.other.length;
  return changes;
}
