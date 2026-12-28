import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { mergeRegistered, type RegisteredMap } from "@/lib/wms/bundle-registered-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** 이 PC의 '등록됨' 기록을 보내면 서버 기록과 합쳐 전체를 돌려준다. */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { models?: Record<string, { at?: unknown; on?: unknown }> };
    const incoming: RegisteredMap = {};
    for (const [model, entry] of Object.entries(body.models || {}).slice(0, 20000)) {
      const at = String(entry?.at || "");
      if (model && model.length <= 80 && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(at)) incoming[model] = { at, on: entry.on !== false };
    }
    return NextResponse.json({ ok: true, models: await mergeRegistered(incoming) }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "등록 기록을 확인하지 못했습니다." }, { status: 500, headers });
  }
}
