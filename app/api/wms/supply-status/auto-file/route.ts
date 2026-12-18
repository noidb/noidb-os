import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { uploadGeneratedFileToDrive } from "@/lib/wms/google-drive-oauth-writer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };

/**
 * 2026-12-18 매일 자동 업데이트 1번: 확장이 쿠팡 상품공급상태 조회로 읽은 전체 SKU를
 * 쿠팡 다운로드 파일과 같은 제목줄(SKU ID·상품명·바코드·발주가능상태)의 엑셀로 만들어 드라이브 '쿠팡데이터/상품공급상태관리 다운로드'에 넣는다.
 * 그다음 반영은 기존 '최신파일 확인'(audit·apply)이 그대로 한다. 값이 하나도 없는 열은 넣지 않아 기존 값을 비우지 않는다.
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { rows?: unknown };
    if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 50000) throw new Error("상품공급상태 자료가 비었거나 너무 많습니다.");
    const rows = (body.rows as Array<Record<string, unknown>>).map(row => ({
      skuId: String(row?.skuId ?? "").replace(/\D/g, ""),
      name: String(row?.name ?? "").trim(),
      barcode: String(row?.barcode ?? "").trim(),
      orderStatus: String(row?.orderStatus ?? "").trim(),
    })).filter(row => row.skuId);
    if (!rows.some(row => row.orderStatus === "정상")) throw new Error("발주가능상태 값을 알아보지 못해 파일을 만들지 않았습니다.");
    const columns: Array<{ header: string; key: "skuId" | "name" | "barcode" | "orderStatus" }> = [
      { header: "SKU ID", key: "skuId" }, { header: "상품명", key: "name" }, { header: "바코드", key: "barcode" }, { header: "발주가능상태", key: "orderStatus" },
    ];
    const used = columns.filter(column => column.key === "skuId" || column.key === "orderStatus" || rows.some(row => row[column.key]));
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("상품공급상태");
    sheet.addRow(used.map(column => column.header));
    for (const row of rows) sheet.addRow(used.map(column => row[column.key]));
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const stamp = new Date(Date.now() + 9 * 3600000).toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const saved = await uploadGeneratedFileToDrive(buffer, `noidb2017_sku_download_자동_${stamp}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ["쿠팡데이터", "상품공급상태관리 다운로드"]);
    return NextResponse.json({ ok: true, fileName: saved.fileName, rowCount: rows.length, columns: used.map(column => column.header) }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "상품공급상태 파일을 저장하지 못했습니다." }, { status: 400, headers });
  }
}
