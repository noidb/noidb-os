/** 단종해제 요청 메일(2026-12-31). 발송인은 쿠팡에 등록된 업체 메일, 받는 사람은 담당자 두 명으로 고정한다. */
export const RELEASE_MAIL_FROM = "noidb@naver.com";
export const RELEASE_MAIL_TO = ["leezing@coupang.com", "kypark183@coupang.com"];
/** 같은 SKU를 다시 보낼 수 있을 때까지의 시간(실수·중복 발송 방지). */
export const RELEASE_MAIL_RESEND_HOURS = 24;
const REASON = "공급사 공급 재개로 인한 상품 재공급";

export type ReleaseMailItem = { skuId: string; productName: string };

export function releaseMailSubject(count: number): string {
  return `[노이드비] 단종해제 요청 (SKU ${count}건)`;
}

export function releaseMailText(items: ReleaseMailItem[]): string {
  return [
    "안녕하세요, 노이드비입니다.",
    "",
    `아래 SKU ${items.length}건의 단종해제(정상 공급 전환)를 요청드립니다.`,
    `사유: ${REASON}`,
    "",
    ...items.map(item => `${item.skuId} - ${item.productName}`),
    "",
    "엑셀 파일도 함께 첨부합니다.",
    "감사합니다.",
  ].join("\n");
}

export async function releaseMailWorkbook(items: ReleaseMailItem[]): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("단종해제리스트");
  sheet.columns = [{ header: "SKU ID", width: 14 }, { header: "사유", width: 38 }, { header: "상품명", width: 90 }];
  sheet.getRow(1).font = { bold: true };
  for (const item of items) sheet.addRow([item.skuId, REASON, item.productName]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
