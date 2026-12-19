import { NextRequest, NextResponse } from "next/server";
import { getValidDriveAccessToken, invalidateDriveAccessToken } from "@/lib/wms/google-drive-oauth";

/** 사진검색 대체 경로용: 구글드라이브 사진 한 장을 서버가 받아 전달한다(이미지 파일만). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const id = (request.nextUrl.searchParams.get("id") || "").trim();
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) return NextResponse.json({ error: "파일 ID 형식이 올바르지 않습니다." }, { status: 400 });
  try {
    let token = await getValidDriveAccessToken();
    let headers = { Authorization: `Bearer ${token}` };
    let meta = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType`, { headers, cache: "no-store" });
    if (meta.status === 401) {
      invalidateDriveAccessToken();
      token = await getValidDriveAccessToken();
      headers = { Authorization: `Bearer ${token}` };
      meta = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType`, { headers, cache: "no-store" });
    }
    const mimeType = meta.ok ? String((await meta.json()).mimeType || "") : "";
    if (!mimeType.startsWith("image/")) return NextResponse.json({ error: "이미지 파일이 아닙니다." }, { status: 400 });
    const media = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers, cache: "no-store" });
    if (!media.ok) return NextResponse.json({ error: `파일 조회 실패 (HTTP ${media.status})` }, { status: 502 });
    return new NextResponse(await media.arrayBuffer(), { headers: { "Content-Type": mimeType, "Cache-Control": "private, max-age=600" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "파일 조회 실패" }, { status: 502 });
  }
}
