import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { generatedDriveSaveHeaders } from "@/lib/wms/google-drive-oauth-writer";
import {
  buildHanjinUploadXlsx, checkDomeggookOrders, decodeDomeggookCsv, groupDomeggookOrders, parseDomeggookOrderCsv,
} from "@/lib/domeggook/order-process";

/**
 * 2026-12-19 7번 도매꾹 발주서 처리 1단계: 확장이 받아 온 도매꾹 주문 csv → 한진 업로드 파일(xlsx) 생성.
 * 입력 { csvBase64 } 또는 { csvText }. 결과: 주문 요약·문제 목록·한진 업로드 파일(base64)·드라이브 저장 결과.
 * 드라이브 저장 위치: 쿠팡외발주관리\도매꾹 (원본 csv도 함께 보관).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const DRIVE_FOLDER = ["쿠팡외발주관리", "도매꾹"];
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { csvBase64?: unknown; csvText?: unknown; sourceName?: unknown; previewOnly?: unknown; onlyOrderNos?: unknown };
    const buffer = typeof body.csvBase64 === "string" && body.csvBase64
      ? Buffer.from(body.csvBase64, "base64")
      : typeof body.csvText === "string" ? Buffer.from(body.csvText, "utf8") : null;
    if (!buffer || !buffer.length) throw new Error("도매꾹 주문 파일 내용이 비어 있습니다.");
    if (buffer.length > 5 * 1024 * 1024) throw new Error("도매꾹 주문 파일이 너무 큽니다.");
    const lines = parseDomeggookOrderCsv(decodeDomeggookCsv(buffer));
    const previewOnly = body.previewOnly === true;
    const only = Array.isArray(body.onlyOrderNos) ? new Set(body.onlyOrderNos.map(value => String(value))) : null;
    const orders = groupDomeggookOrders(lines).filter(order => !only || only.has(String(order.orderNo)));
    if (!orders.length) return NextResponse.json({ ok: true, orderCount: 0, orders: [], problems: [], message: "처리할 도매꾹 주문이 없습니다." }, { headers });
    const problems = checkDomeggookOrders(orders);
    const summary = orders.map(order => ({ orderNo: order.orderNo, receiver: order.receiver, itemName: order.fullItemName, totalQuantity: order.totalQuantity }));
    // 주문 확인(미리보기)은 목록만 돌려주고 파일은 만들지 않는다. 한진 업로드 파일은 '발송처리'를 누를 때 체크한 주문만으로 만든다.
    if (previewOnly) return NextResponse.json({ ok: true, orderCount: orders.length, lineCount: lines.length, orders: summary, problems }, { headers });
    const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const xlsx = await buildHanjinUploadXlsx(orders);
    const saveName = `한진택배_업로드_도매꾹_${stamp}_${orders.length}건.xlsx`;
    const save = await generatedDriveSaveHeaders(xlsx, saveName, XLSX_MIME, DRIVE_FOLDER);
    const csvSource = typeof body.sourceName === "string" && body.sourceName ? body.sourceName.replace(/[\\/:*?"<>|]/g, "_") : `도매꾹주문_${stamp}.csv`;
    await generatedDriveSaveHeaders(buffer, csvSource, "text/csv", DRIVE_FOLDER);
    const driveSaved = save["X-NOIDB-Drive-Saved"] === "true";
    return NextResponse.json({
      ok: true,
      orderCount: orders.length,
      lineCount: lines.length,
      orders: orders.map(order => ({ orderNo: order.orderNo, receiver: order.receiver, itemName: order.fullItemName, totalQuantity: order.totalQuantity })),
      problems,
      fileName: saveName,
      fileBase64: xlsx.toString("base64"),
      driveSaved,
      driveFileName: driveSaved ? decodeURIComponent(save["X-NOIDB-Drive-File-Name"] || saveName) : "",
      driveWarning: driveSaved ? "" : decodeURIComponent(save["X-NOIDB-Drive-Save-Warning"] || ""),
    }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "도매꾹 주문을 처리하지 못했습니다." }, { status: 400, headers });
  }
}
