import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { generatedDriveSaveHeaders } from "@/lib/wms/google-drive-oauth-writer";
import { buildSellDeliveryXls } from "@/lib/domeggook/order-process";

/**
 * 2026-12-19 7번 3단계 준비: 한진에서 나온 송장번호 → 도매꾹 송장 엑셀일괄입력 양식(sellDelivery.xls).
 * 입력 { trackings: [{ orderNo, trackingNo }] }. 숫자만 남긴 송장번호, 중복 주문번호는 마지막 값.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const DRIVE_FOLDER = ["쿠팡외발주관리", "도매꾹"];

export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { trackings?: unknown };
    if (!Array.isArray(body.trackings) || !body.trackings.length || body.trackings.length > 500) throw new Error("송장번호 목록을 확인해 주세요.");
    const map = new Map<string, string>();
    for (const item of body.trackings as Array<{ orderNo?: unknown; trackingNo?: unknown }>) {
      const orderNo = String(item?.orderNo ?? "").trim();
      const trackingNo = String(item?.trackingNo ?? "").replace(/\D/g, "");
      if (!/^\d{5,}$/.test(orderNo)) throw new Error(`주문번호를 확인해 주세요: ${orderNo || "비어 있음"}`);
      if (!/^[1-9]\d{11}$/.test(trackingNo)) throw new Error(`주문 ${orderNo}의 송장번호(한진 12자리)가 올바르지 않습니다: ${trackingNo}`);
      map.set(orderNo, trackingNo);
    }
    const rows = [...map.entries()].map(([orderNo, trackingNo]) => ({ orderNo, trackingNo }));
    const xls = buildSellDeliveryXls(rows);
    const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const fileName = `sellDelivery_${stamp}_${rows.length}건.xls`;
    const save = await generatedDriveSaveHeaders(xls, fileName, "application/vnd.ms-excel", DRIVE_FOLDER);
    return NextResponse.json({ ok: true, count: rows.length, fileName, fileBase64: xls.toString("base64"), driveSaved: save["X-NOIDB-Drive-Saved"] === "true" }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "송장 파일을 만들지 못했습니다." }, { status: 400, headers });
  }
}
