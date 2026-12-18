import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { applyLinkfill, cleanLinkfillPayload, linkfillTargets } from "@/lib/wms/productdb-linkfill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const fail = (error: unknown, status = 400) => NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status, headers });

/** 쿠팡에서 읽어 볼 제품DB SKU ID 목록. */
export async function GET() {
  try { return NextResponse.json({ ok: true, skus: await linkfillTargets() }, { headers }); }
  catch (error) { return fail(error, 500); }
}

/** 확장이 읽은 값을 제품DB에 반영(제품링크·노출상품ID·옵션ID·쿠팡 노출가·쿠팡재고만). */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("허용되지 않은 요청입니다.", 403);
  try {
    const body = await request.json() as { payload?: unknown };
    return NextResponse.json({ ok: true, result: await applyLinkfill(cleanLinkfillPayload(body.payload)) }, { headers });
  } catch (error) { return fail(error); }
}
