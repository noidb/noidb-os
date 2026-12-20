import ExcelJS from "exceljs";
import * as XLSX from "xlsx";

/**
 * 2026-12-19 7번 '도매꾹 발주서 처리'.
 * 도매꾹 발주·발송 화면 '엑셀다운로드' csv(ORDER_PROCESS, 한 주문이 옵션별로 여러 줄) → 주문번호 1건당 송장 1개로 묶는다.
 * 한진 n-Focus 출력자료등록(신규) '한진-기본' 양식(A받는분 B전화 C담당자 D핸드폰 E우편번호 F주소 G수량 H품목명 I운임Type J지불조건 K출고번호 L특기사항 M~P메모)에 맞춰 업로드 파일을 만들고,
 * 송장번호를 받으면 도매꾹 sellDelivery 양식(주문번호·택배사코드명·송장번호)으로 돌려준다.
 */
export type DomeggookOrderLine = {
  orderNo: string;
  status: string;
  productName: string;
  modelName: string;
  option: string;
  quantity: number;
  receiver: string;
  address: string;
  zip: string;
  phone: string;
  mobile: string;
  request: string;
  carrier: string;
  trackingNo: string;
};
export type DomeggookOrder = {
  orderNo: string;
  receiver: string;
  address: string;
  zip: string;
  phone: string;
  mobile: string;
  request: string;
  itemName: string;
  fullItemName: string;
  totalQuantity: number;
  lines: DomeggookOrderLine[];
};

export const HANJIN_UPLOAD_HEADERS = ["받는분", "전화번호", "담당자", "핸드폰", "우편번호", "주소", "수량", "품목명", "운임Type", "지불조건", "출고번호", "특기사항", "메모1", "메모2", "메모3", "메모4"] as const;
export const SELL_DELIVERY_HEADERS = ["주문번호", "택배사코드명", "송장번호"] as const;
export const SELL_DELIVERY_CARRIER = "한진택배";
const MAX_ITEM_NAME = 60;

/** csv 바이트 → 글자. 도매꾹 csv는 cp949이고, UTF-8로 읽히면 그대로 쓴다. */
export function decodeDomeggookCsv(buffer: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("euc-kr").decode(buffer);
  }
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some(value => value !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(value => value !== "")) rows.push(row);
  return rows;
}

const clean = (value: string | undefined) => String(value ?? "").replace(/^'+|'+$/g, "").replace(/\s+/g, " ").trim();

export function parseDomeggookOrderCsv(text: string): DomeggookOrderLine[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const head = rows[0].map(value => value.replace(/^\uFEFF/, "").trim());
  const col = (name: string) => head.indexOf(name);
  const need = ["주문번호", "수취인명", "배송주소", "우편번호"];
  const missing = need.filter(name => col(name) < 0);
  if (missing.length) throw new Error(`도매꾹 주문 파일에서 '${missing.join("', '")}' 칸을 찾지 못했습니다. 파일 양식이 바뀌었는지 확인해 주세요.`);
  const at = (row: string[], name: string) => (col(name) >= 0 ? row[col(name)] : "");
  return rows.slice(1).map(row => {
    const count = Number(clean(at(row, "주문옵션구매개수")) || clean(at(row, "주문수량")) || 0);
    return {
      orderNo: clean(at(row, "주문번호")),
      status: clean(at(row, "주문상태")),
      productName: clean(at(row, "상품명")),
      modelName: clean(at(row, "모델명")),
      option: clean(at(row, "상품주문옵션")),
      quantity: Number.isFinite(count) && count > 0 ? count : 1,
      receiver: clean(at(row, "수취인명")),
      address: clean(at(row, "배송주소")),
      zip: clean(at(row, "우편번호")),
      phone: clean(at(row, "유선전화")),
      mobile: clean(at(row, "휴대전화")),
      request: clean(at(row, "배송요청사항")),
      carrier: clean(at(row, "배송사명")),
      trackingNo: clean(at(row, "송장번호")),
    };
  }).filter(line => line.orderNo);
}

/** 옵션 '아이보리 (5개) ' → '아이보리5' 처럼 짧게. 괄호가 없으면 그대로. */
function shortOption(option: string, quantity: number): string {
  const name = option.replace(/\s*\(\s*\d+\s*개\s*\)\s*$/, "").trim();
  return name ? `${name}${quantity}` : `${quantity}개`;
}

export function groupDomeggookOrders(lines: DomeggookOrderLine[]): DomeggookOrder[] {
  const map = new Map<string, DomeggookOrderLine[]>();
  for (const line of lines) map.set(line.orderNo, [...(map.get(line.orderNo) || []), line]);
  return [...map.entries()].map(([orderNo, group]) => {
    const first = group[0];
    const totalQuantity = group.reduce((sum, line) => sum + line.quantity, 0);
    const options = group.map(line => shortOption(line.option, line.quantity)).join("/");
    const base = first.productName || first.modelName;
    const fullItemName = `${base} ${options}`;
    const itemName = fullItemName.slice(0, MAX_ITEM_NAME);
    return {
      orderNo, receiver: first.receiver, address: first.address, zip: first.zip, phone: first.phone, mobile: first.mobile, request: first.request,
      itemName, fullItemName, totalQuantity, lines: group,
    };
  });
}

/** 한진 업로드 전에 사람이 못 보고 지나치면 곤란한 문제를 미리 잡는다. */
export function checkDomeggookOrders(orders: DomeggookOrder[]): string[] {
  const problems: string[] = [];
  for (const order of orders) {
    const label = `주문 ${order.orderNo}(${order.receiver || "수취인 없음"})`;
    if (!order.receiver) problems.push(`${label}: 수취인명이 비어 있습니다.`);
    if (!order.address) problems.push(`${label}: 배송주소가 비어 있습니다.`);
    if (!/^\d{5}$/.test(order.zip)) problems.push(`${label}: 우편번호가 5자리 숫자가 아닙니다(${order.zip || "비어 있음"}).`);
    if (!(order.mobile || order.phone)) problems.push(`${label}: 연락처가 없습니다.`);
    const done = order.lines.find(line => line.trackingNo);
    if (done) problems.push(`${label}: 이미 송장번호(${done.trackingNo})가 있습니다.`);
  }
  return problems;
}

/** 한진 '출력자료등록(신규)' 한진-기본 양식, 첫 줄은 머리글(행생략 1). 출고번호 칸에 도매꾹 주문번호를 넣어 송장번호를 되돌려 맞춘다. */
export async function buildHanjinUploadXlsx(orders: DomeggookOrder[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");
  sheet.addRow([...HANJIN_UPLOAD_HEADERS]);
  for (const order of orders) {
    const phone = order.mobile || order.phone;
    sheet.addRow([
      order.receiver, phone, "", order.mobile || order.phone, order.zip, order.address,
      1, order.itemName, "A", "신용", order.orderNo,
      `도매꾹 ${order.orderNo}${order.request ? ` / ${order.request}` : ""}`.slice(0, 80), "", "", "", "",
    ]);
  }
  // 우편번호·전화는 앞자리 0이 사라지지 않게 글자로 저장
  for (const colNo of [2, 4, 5, 11]) sheet.getColumn(colNo).numFmt = "@";
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** 도매꾹 송장 엑셀일괄입력 양식(sellDelivery.xls): 주문번호 · 택배사코드명 · 송장번호. */
export function buildSellDeliveryXls(rows: Array<{ orderNo: string; trackingNo: string }>): Buffer {
  const sheet = XLSX.utils.aoa_to_sheet([[...SELL_DELIVERY_HEADERS], ...rows.map(row => [row.orderNo, SELL_DELIVERY_CARRIER, row.trackingNo])]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
  return XLSX.write(book, { type: "buffer", bookType: "biff8", bookSST: true }) as Buffer;
}
