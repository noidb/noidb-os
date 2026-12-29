import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import {
  SHOOT3D_ID, SHOOT3D_RESULT_FILE, SHOOT3D_SLOT, isShoot3dInput, setShoot3dSlots,
  createShoot3d, deleteShoot3d, listShoot3d, readShoot3dFile, renameShoot3d, saveShoot3dFile, setShoot3dStatus,
} from "@/lib/wms/shoot3d-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const MAX_BYTES = 4_000_000;

/**
 * 2026-12-29 '3D 촬영 맡기기' API. 보호 수준은 신고함과 같다(사이트 화면 안에서 부른 요청만).
 * GET            접수 목록
 * GET ?pending=1 아직 안 만든 접수만 짧게(작업 확인용)
 * GET ?id&file   사진
 * POST           새 접수 {modelName, kind?: "팔찌"|"세트 썸네일", colors?, memo?, itemModels?}
 * PUT ?id&file   사진 올리기(JPEG 그대로). file = ruler | close | item-1~6(세트 구성품) | ref-1~6(참고) | result-1~12, 완성본은 shot=product|wear, slot=color:색|all|all:2~9|detail:1~9|wear:1~9(선택)
 * PATCH          {id, status} 또는 {id, modelName}(모델명 고치기) 또는 {id, slots:{"result-1":"color:골드"}}
 * DELETE         {id}
 */
const fail = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status, headers });
const reason = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
const validFile = (file: string) => isShoot3dInput(file) || SHOOT3D_RESULT_FILE.test(file);

export async function GET(request: NextRequest) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") return fail("사이트 화면 안에서만 볼 수 있습니다.", 403);
  const query = request.nextUrl.searchParams;
  const id = query.get("id") || "";
  try {
    if (id) {
      const file = query.get("file") || "";
      if (!SHOOT3D_ID.test(id) || !validFile(file)) return fail("사진이 없습니다.", 404);
      const bytes = await readShoot3dFile(id, file);
      if (!bytes) return fail("사진이 없습니다.", 404);
      return new NextResponse(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "image/jpeg" } });
    }
    const requests = await listShoot3d();
    if (query.get("pending")) {
      const pending = requests.filter(r => r.status === "접수" || r.status === "만드는 중")
        .map(({ id, modelName, kind, createdAt, status, inputs, colors, memo, itemModels }) => ({ id, modelName, kind, createdAt, status, inputs, colors, memo, itemModels }));
      return NextResponse.json({ ok: true, pending }, { headers });
    }
    return NextResponse.json({ ok: true, requests: requests.filter(r => r.status !== "올리는 중") }, { headers });
  } catch (error) {
    return fail(reason(error, "접수 목록을 읽지 못했습니다."), 500);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("사이트 화면에서 다시 진행해 주세요.", 403);
  try {
    const body = await request.json() as { modelName?: unknown; kind?: unknown; colors?: unknown; memo?: unknown; itemModels?: unknown };
    const modelName = String(body.modelName ?? "").trim().slice(0, 60);
    if (!modelName) return fail("모델명을 입력해 주세요.");
    const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8)}`;
    const list = (value: unknown) => (Array.isArray(value) ? value.slice(0, 6).map(item => String(item ?? "").trim().slice(0, 30)) : []);
    if (body.kind === "세트 썸네일") {
      await createShoot3d(id, modelName, "세트 썸네일", { colors: list(body.colors).filter(Boolean), memo: String(body.memo ?? "").trim().slice(0, 200), itemModels: list(body.itemModels) });
    } else {
      await createShoot3d(id, modelName);
    }
    return NextResponse.json({ ok: true, id }, { headers });
  } catch (error) {
    return fail(reason(error, "접수하지 못했습니다."));
  }
}

export async function PUT(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("사이트 화면에서 다시 진행해 주세요.", 403);
  const query = request.nextUrl.searchParams;
  const id = query.get("id") || "";
  const file = query.get("file") || "";
  if (!SHOOT3D_ID.test(id) || !validFile(file)) return fail("잘못된 요청입니다.");
  try {
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length < 100 || bytes.length > MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return fail("JPG 사진(4MB 이하)만 올릴 수 있습니다.");
    const slot = query.get("slot") || "";
    if (slot && !SHOOT3D_SLOT.test(slot)) return fail("잘못된 칸입니다.");
    await saveShoot3dFile(id, file, query.get("shot") === "wear" ? "wear" : "product", bytes, slot);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    return fail(reason(error, "사진을 저장하지 못했습니다."));
  }
}

export async function PATCH(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("사이트 화면에서 다시 진행해 주세요.", 403);
  try {
    const body = await request.json() as { id?: unknown; status?: unknown; modelName?: unknown; slots?: unknown };
    if (body.modelName !== undefined) {
      const modelName = String(body.modelName).trim().slice(0, 60);
      if (!modelName) return fail("모델명을 입력해 주세요.");
      await renameShoot3d(String(body.id ?? ""), modelName);
      return NextResponse.json({ ok: true }, { headers });
    }
    if (body.slots !== undefined) {
      const entries = Object.entries((body.slots || {}) as Record<string, unknown>).map(([file, slot]) => [file, String(slot ?? "")]);
      if (entries.some(([, slot]) => slot && !SHOOT3D_SLOT.test(slot))) return fail("잘못된 칸입니다.");
      await setShoot3dSlots(String(body.id ?? ""), Object.fromEntries(entries));
      return NextResponse.json({ ok: true }, { headers });
    }
    const status = body.status;
    if (status !== "접수" && status !== "만드는 중" && status !== "완성") return fail("잘못된 상태입니다.");
    await setShoot3dStatus(String(body.id ?? ""), status);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    return fail(reason(error, "저장하지 못했습니다."));
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("사이트 화면에서 다시 진행해 주세요.", 403);
  try {
    const body = await request.json() as { id?: unknown };
    await deleteShoot3d(String(body.id ?? ""));
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    return fail(reason(error, "삭제하지 못했습니다."));
  }
}
