import { NextResponse } from "next/server";
import { loadCoupangRecords } from "@/lib/wms/vendor-order/coupang-records";

/** 월별 발주내역·중복경고용 쿠팡 발주확정·입고 수량(읽기 전용). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...(await loadCoupangRecords()) }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "쿠팡 수량을 불러오지 못했습니다." }, { status: 500 });
  }
}
