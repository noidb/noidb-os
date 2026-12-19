import { NextRequest, NextResponse } from "next/server";
import { getValidDriveAccessToken, invalidateDriveAccessToken } from "@/lib/wms/google-drive-oauth";

/**
 * 2026-12-19 사진검색 대체 경로: 브라우저가 G: 폴더를 훑다가 멈출 때, 서버가 구글드라이브 API로
 * 모델명이 들어간 폴더(이름 contains)와 그 안의 사진 목록을 바로 찾아 준다.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const API = "https://www.googleapis.com/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const MAX_PHOTOS = 60;
const MAX_FOLDERS = 6;

type DriveItem = { id: string; name: string; mimeType: string; size?: string };

function esc(value: string) { return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

async function list(tokenRef: { value: string }, q: string, pageSize = 200): Promise<DriveItem[]> {
  const params = new URLSearchParams({ q, fields: "files(id,name,mimeType,size)", pageSize: String(pageSize), spaces: "drive", orderBy: "name" });
  let response = await fetch(`${API}?${params}`, { headers: { Authorization: `Bearer ${tokenRef.value}` }, cache: "no-store" });
  if (response.status === 401) {
    // 접근 토큰이 거부되면 새로 받아 한 번 더 시도한다.
    invalidateDriveAccessToken();
    tokenRef.value = await getValidDriveAccessToken();
    response = await fetch(`${API}?${params}`, { headers: { Authorization: `Bearer ${tokenRef.value}` }, cache: "no-store" });
  }
  if (!response.ok) throw new Error(`구글드라이브 조회 실패 (HTTP ${response.status})`);
  return ((await response.json()).files || []) as DriveItem[];
}

export async function GET(request: NextRequest) {
  const model = (request.nextUrl.searchParams.get("model") || "").trim();
  if (!/^[A-Za-z0-9._-]{4,40}$/.test(model)) return NextResponse.json({ error: "모델명 형식이 올바르지 않습니다." }, { status: 400 });
  try {
    const token = { value: await getValidDriveAccessToken() };
    const folders = (await list(token, `name contains '${esc(model)}' and mimeType='${FOLDER}' and trashed=false`, 20)).slice(0, MAX_FOLDERS);
    const photos: { id: string; name: string; path: string }[] = [];
    const seen = new Set<string>();
    async function walk(folder: DriveItem, path: string, depth: number) {
      if (photos.length >= MAX_PHOTOS) return;
      const children = await list(token, `'${esc(folder.id)}' in parents and trashed=false`, 200);
      for (const child of children) {
        if (photos.length >= MAX_PHOTOS) return;
        if (child.mimeType === FOLDER) { if (depth < 3) await walk(child, `${path}/${child.name}`, depth + 1); continue; }
        if (!child.mimeType.startsWith("image/") || seen.has(child.id)) continue;
        seen.add(child.id);
        photos.push({ id: child.id, name: child.name, path });
      }
    }
    await Promise.all(folders.map(folder => walk(folder, folder.name, 0)));
    return NextResponse.json({ photos, folders: folders.map(folder => folder.name) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "구글드라이브 사진 검색 실패" }, { status: 502 });
  }
}
