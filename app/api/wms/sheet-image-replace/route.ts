import { NextRequest, NextResponse } from "next/server";
import { applySheetImageReplace, previewSheetImageReplace, type ImageReplacePick, type ImageTarget } from "@/lib/wms/sheet-image-replace";

/**
 * 2026-12-14 구글시트 이미지 변경(전 탭). 등록화면 5번 '구글시트 이미지 변경' 버튼에서만 호출된다.
 * action "preview": 바뀔 탭·행·이전 사진 목록만 돌려준다(읽기만). action "apply": 사용자가 체크한 줄의 '이미지' 칸만 바꾼다.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const model = String(body.model || "").trim();
    if (!model) return NextResponse.json({ ok: false, error: "모델명이 없습니다." }, { status: 400 });
    if (body.action === "preview") {
      const targets: ImageTarget[] = (Array.isArray(body.targets) ? body.targets : [])
        .map((t: any) => ({ modelSku: String(t?.modelSku || "").trim(), color: String(t?.color || "").trim(), size: String(t?.size || "").trim() || undefined }))
        .filter((t: ImageTarget) => t.modelSku);
      if (!targets.length) return NextResponse.json({ ok: false, error: "5번 옵션 사진 칸이 비어 있습니다." }, { status: 400 });
      const extra = (Array.isArray(body.extraModels) ? body.extraModels : []).map((v: unknown) => String(v || "")).filter(Boolean);
      return NextResponse.json({ ok: true, ...(await previewSheetImageReplace(model, targets, extra)) });
    }
    if (body.action === "apply") {
      const picks: ImageReplacePick[] = (Array.isArray(body.picks) ? body.picks : []).map((p: any) => ({
        tab: String(p?.tab || ""), row: Number(p?.row || 0), rowSku: String(p?.rowSku || ""), rowModel: String(p?.rowModel || ""), targetSku: String(p?.targetSku || ""),
      })).filter((p: ImageReplacePick) => p.tab && p.row > 1 && p.targetSku);
      const images: Record<string, string> = body.images && typeof body.images === "object" ? body.images : {};
      return NextResponse.json({ ok: true, ...(await applySheetImageReplace(picks, images)) });
    }
    return NextResponse.json({ ok: false, error: "알 수 없는 요청입니다." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "구글시트 이미지 변경 실패" }, { status: 500 });
  }
}
