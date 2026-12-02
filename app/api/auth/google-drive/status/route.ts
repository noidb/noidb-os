import { NextResponse } from "next/server";
import { isDriveOAuthConfigured, isDriveConnectionUsable } from "@/lib/wms/google-drive-oauth";
import { getStoredRefreshToken, getConnectedAt, hasEnvRefreshToken } from "@/lib/wms/google-drive-oauth-store";
import { verifyImageDriveFolder } from "@/lib/image-generator/google-drive-storage";

/**
 * Google Drive OAuth 연결 상태만 반환한다. client secret, refresh token, access token은
 * 절대 이 응답에 포함하지 않는다(2026-08-20 신규).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const configured = isDriveOAuthConfigured();
  const refreshToken = configured ? await getStoredRefreshToken() : null;
  const connected = Boolean(refreshToken);
  const connectedAt = connected ? await getConnectedAt() : null;
  // 토큰이 저장돼 있어도 구글이 거부하면 "만료"로 알린다(화면이 재연결 버튼을 보여 주도록).
  const expired = connected ? !(await isDriveConnectionUsable()) : false;
  let folderReady = false;
  if (connected && !expired) {
    try {
      await verifyImageDriveFolder();
      folderReady = true;
    } catch {
      folderReady = false;
    }
  }

  return NextResponse.json({
    configured,
    connected: connected && !expired,
    expired,
    connectedAt,
    folderReady,
    usingEnvRefreshToken: connected && hasEnvRefreshToken(),
  }, { headers: { "Cache-Control": "no-store" } });
}
