import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { addProblemReport, deleteProblemReports, listProblemReports, readProblemReportShot, setProblemReportStatus, type ProblemReportError } from "@/lib/wms/problem-report-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const MAX_SHOT_BYTES = 3_000_000;

/**
 * 2026-12-18 '문제 신고' API.
 * 읽기(GET)는 사이트 화면 안에서 부른 요청(브라우저가 붙이는 Sec-Fetch-Site: same-origin)만 허용한다.
 * 주소창에 직접 넣거나 다른 사이트·메신저 링크로 열면 거절된다 — 캡처에 거래처 정보가 있을 수 있어서.
 * 쓰기(POST/PATCH/DELETE)는 다른 쓰기 API와 같이 같은 출처 확인.
 */
function canView(request: NextRequest) {
  return request.headers.get("sec-fetch-site") === "same-origin";
}
const denied = () => NextResponse.json({ ok: false, error: "신고함은 사이트 화면 안에서만 볼 수 있습니다." }, { status: 403, headers });
const clip = (value: unknown, max: number) => String(value ?? "").slice(0, max);

export async function GET(request: NextRequest) {
  if (!canView(request)) return denied();
  const shotId = request.nextUrl.searchParams.get("shot");
  try {
    if (shotId) {
      const bytes = await readProblemReportShot(shotId);
      if (!bytes) return NextResponse.json({ ok: false, error: "캡처가 없습니다." }, { status: 404, headers });
      return new NextResponse(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "image/jpeg" } });
    }
    const reports = await listProblemReports();
    return NextResponse.json({ ok: true, reports, openCount: reports.filter(r => r.status === "open").length }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "신고함을 읽지 못했습니다." }, { status: 500, headers });
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as Record<string, unknown>;
    let shot: Buffer | null = null;
    const dataUrl = typeof body.screenshot === "string" ? body.screenshot : "";
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (match) {
      shot = Buffer.from(match[1], "base64");
      if (shot.length > MAX_SHOT_BYTES || shot.length < 100) shot = null;
    }
    const errors: ProblemReportError[] = (Array.isArray(body.errors) ? body.errors : []).slice(-30).map(item => {
      const e = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      return { at: clip(e.at, 40), type: clip(e.type, 30), text: clip(e.text, 2000) };
    });
    const saved = await addProblemReport({
      id: `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`,
      kind: body.kind === "auto" ? "auto" : "manual",
      createdAt: new Date().toISOString(),
      url: clip(body.url, 1000),
      title: clip(body.title, 200),
      note: clip(body.note, 1000),
      errors,
      userAgent: clip(request.headers.get("user-agent"), 300),
      viewport: clip(body.viewport, 40),
    }, shot);
    return NextResponse.json({ ok: true, id: saved.id, hasShot: saved.hasShot }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "신고를 저장하지 못했습니다." }, { status: 400, headers });
  }
}

function idsFrom(body: Record<string, unknown>): string[] {
  return (Array.isArray(body.ids) ? body.ids : [body.id]).filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 300);
}

/** 처리 완료 표시(done:true) 또는 되돌리기(done:false). */
export async function PATCH(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as Record<string, unknown>;
    const changed = await setProblemReportStatus(idsFrom(body), body.done !== false);
    return NextResponse.json({ ok: true, changed }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "저장하지 못했습니다." }, { status: 400, headers });
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as Record<string, unknown>;
    const removed = await deleteProblemReports(idsFrom(body));
    return NextResponse.json({ ok: true, removed }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "삭제하지 못했습니다." }, { status: 400, headers });
  }
}
