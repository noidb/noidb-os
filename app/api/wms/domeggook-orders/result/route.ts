import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { downloadOAuthDriveFile, listOAuthDriveFolderFiles, resolveDriveFolderPath } from "@/lib/wms/google-drive-oauth-reader";

/**
 * 2026-12-19 7번 도매꾹 발주서 처리: 한진 PC 도우미가 출력 뒤 드라이브(쿠팡외발주관리\도매꾹)에 남긴 '한진송장결과_*.json'을 읽는다.
 * GET ?since=<ISO 시각> : 그 시각 이후 가장 최근 결과 파일을 돌려준다(없으면 pending).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  // GET 요청은 브라우저가 Origin 머리글을 보내지 않으므로 Sec-Fetch-Site(같은 출처)만 확인한다.
  if (request.headers.get("sec-fetch-site") !== "same-origin" && !isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const since = Date.parse(request.nextUrl.searchParams.get("since") || "") || 0;
    const folderId = await resolveDriveFolderPath(["쿠팡외발주관리", "도매꾹"]);
    const files = (await listOAuthDriveFolderFiles(folderId)).filter(file => /^한진송장결과_.*\.json$/.test(file.name) && Date.parse(file.modifiedTime) >= since - 60_000);
    const latest = files.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime))[0];
    if (!latest) return NextResponse.json({ ok: true, pending: true }, { headers });
    const result = JSON.parse((await downloadOAuthDriveFile(latest.id)).toString("utf8").replace(/^\uFEFF/, "")) as {
      ok?: boolean; note?: string; trackings?: Array<{ orderNo?: string; trackingNo?: string }>; debug?: unknown;
    };
    return NextResponse.json({ ok: true, pending: false, printOk: result.ok === true, note: result.note || "", trackings: result.trackings || [], debug: result.debug ?? null, fileName: latest.name }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "한진 결과를 읽지 못했습니다." }, { status: 400, headers });
  }
}
