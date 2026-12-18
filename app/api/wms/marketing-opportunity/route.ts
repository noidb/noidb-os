import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { buildCouponWorkbook } from "@/lib/wms/inbound-output-files";
import { mutateWeeklyWorkspace } from "@/lib/wms/weekly-work-store";
import { buildOpportunityView, cleanOpportunityPayload, readOpportunitySnapshot, writeOpportunitySnapshot } from "@/lib/wms/marketing-opportunity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const fail = (error: unknown, status = 400) => NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status, headers });

/** 2026-12-18 쿠폰 자동 분류: 마지막으로 읽은 상품 기회 탐색 + 제품DB로 나눈 세 묶음. */
export async function GET() {
  try { return NextResponse.json({ ok: true, view: await buildOpportunityView(await readOpportunitySnapshot()) }, { headers }); }
  catch (error) { return fail(error, 500); }
}

/**
 * action save   : 확장이 읽은 자료 저장(이전에 고친 할인율은 유지)
 * action rates  : 할인율 저장 { rates: { SKU: 0~100 } } (0 = 쿠폰 안 검)
 * action supply-ended: 공급종료 표시/해제 { skuId, ended }
 * action coupon : 쿠폰 파일(쿠팡 프로모션쿠폰 양식) 만들기 { skuIds: [...] } — 저장된 할인율로 SKU별
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("허용되지 않은 요청입니다.", 403);
  try {
    const body = await request.json() as { action?: string; skuId?: unknown; ended?: unknown; name?: unknown; payload?: unknown; rates?: Record<string, unknown>; skuIds?: unknown };
    if (body.action === "supply-ended") {
      const skuId = String(body.skuId ?? "");
      if (!/^\d+$/.test(skuId)) throw new Error("SKU ID가 올바르지 않습니다.");
      const name = typeof body.name === "string" ? body.name.slice(0, 200) : "";
      await mutateWeeklyWorkspace(workspace => {
        const next = (workspace.supplyEndedSkuIds || []).filter(item => item.skuId !== skuId);
        if (body.ended === true) next.push({ skuId, productName: name, at: new Date().toISOString() });
        workspace.supplyEndedSkuIds = next;
      });
      return NextResponse.json({ ok: true, view: await buildOpportunityView(await readOpportunitySnapshot()) }, { headers });
    }
    const current = await readOpportunitySnapshot();
    if (body.action === "save") {
      const clean = cleanOpportunityPayload(body.payload);
      await writeOpportunitySnapshot({ ...clean, capturedAt: new Date().toISOString(), rates: current?.rates || {} });
      return NextResponse.json({ ok: true, view: await buildOpportunityView(await readOpportunitySnapshot()) }, { headers });
    }
    if (!current) throw new Error("먼저 '쿠팡에서 읽기'를 눌러 주세요.");
    if (body.action === "rates") {
      const rates = { ...(current.rates || {}) };
      for (const [skuId, value] of Object.entries(body.rates || {})) {
        const rate = Number(value);
        if (!/^\d+$/.test(skuId) || !Number.isInteger(rate) || rate < 0 || rate > 90) throw new Error(`할인율은 0~90 사이 정수로 넣어 주세요(SKU ${skuId}).`);
        rates[skuId] = rate;
      }
      await writeOpportunitySnapshot({ ...current, rates });
      return NextResponse.json({ ok: true, view: await buildOpportunityView({ ...current, rates }) }, { headers });
    }
    if (body.action === "coupon") {
      const wanted = new Set(Array.isArray(body.skuIds) ? body.skuIds.map(String) : []);
      const view = await buildOpportunityView(current);
      const items = view.rows.filter(row => wanted.has(row.skuId) && row.rate > 0);
      if (!items.length) throw new Error("쿠폰을 걸 상품(할인율 1% 이상)을 골라 주세요.");
      const unique = [...new Map(items.map(row => [row.skuId, row])).values()];
      const rateOf = new Map(unique.map(row => [row.skuId, row.rate]));
      const buffer = await buildCouponWorkbook(unique.map(row => ({ skuId: row.skuId, productName: row.productName || row.name, productLink: "" })), item => rateOf.get(item.skuId)!);
      const rates = [...new Set(unique.map(row => row.rate))].sort((a, b) => a - b).join("·");
      const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
      const fileName = `쿠폰발행_${rates}퍼센트_재고소진_${day}.xlsx`;
      return new NextResponse(new Uint8Array(buffer), { headers: { ...headers, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="coupon_${day}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}` } });
    }
    throw new Error("모르는 요청입니다.");
  } catch (error) { return fail(error); }
}
