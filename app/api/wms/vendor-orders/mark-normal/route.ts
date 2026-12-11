import { NextRequest, NextResponse } from "next/server";
import { readPickingWaveStore } from "@/lib/wms/picking-wave/server-store";
import { buildVendorOrderHistory } from "@/lib/wms/vendor-order/order-history";
import { markVendorOrderedSkusNormal } from "@/lib/wms/vendor-order/mark-normal";

/**
 * 거래처 발주한 SKU의 제품DB 현재상태를 '정상'으로 바꾼다(2026-12-11).
 * - { skuIds: [...] }: 방금 주문완료한 SKU(발주 화면이 저장 성공 뒤 자동 호출).
 * - { allHistory: true, dryRun: true|false }: 지금까지 거래처 발주한 모든 SKU(월별 발주내역 화면 버튼, 먼저 미리보기).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const dryRun = Boolean(body.dryRun);
    let skuIds: string[] = Array.isArray(body.skuIds) ? body.skuIds.filter((value: unknown): value is string => typeof value === "string") : [];
    if (body.allHistory === true) skuIds = [...new Set(buildVendorOrderHistory(await readPickingWaveStore()).map(row => row.skuId))];
    if (!skuIds.length) return NextResponse.json({ success: false, error: "바꿀 SKU가 없습니다." }, { status: 400 });
    const result = await markVendorOrderedSkusNormal(skuIds, dryRun);
    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "제품DB 현재상태를 바꾸지 못했습니다." }, { status: 500 });
  }
}
