import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** 2026-12-22 지금 배포된 버전(커밋 번호). 열려 있는 화면의 버전과 비교해 '새 버전' 안내를 띄우는 데 쓴다. */
export function GET() {
  return NextResponse.json({ version: process.env.VERCEL_GIT_COMMIT_SHA || "" }, { headers: { "Cache-Control": "no-store" } });
}
