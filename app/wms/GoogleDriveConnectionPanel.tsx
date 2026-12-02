"use client";

import { useEffect, useState } from "react";
import { wmsColors, wmsSageButton, wmsGhostButton } from "@/lib/wms/ui-tokens";

interface StatusResponse {
  configured: boolean;
  connected: boolean;
  /** 토큰은 저장돼 있지만 구글이 거부한 상태(만료·취소) — 재연결 필요. */
  expired?: boolean;
  connectedAt: string | null;
  folderReady: boolean;
  usingEnvRefreshToken: boolean;
}

interface Props {
  /** 연결 상태가 바뀔 때마다(최초 조회 포함) 알려준다 — 업로드 버튼 활성화 여부에 쓴다. */
  onStatusChange?: (connected: boolean) => void;
  compact?: boolean;
}

/**
 * Google Drive 이미지 업로드용 사용자 OAuth 연결 상태를 보여주고 연결/재확인/해제를 할 수 있는
 * 패널 (2026-08-20 신규). 이미지 변경창(ImageEditSheet)에서 재사용한다.
 *
 * 연결/재연결 버튼은 vercel 주소에서도 보인다(2026-12-02) — 창고 PC에서 토큰이 만료돼도 집 PC까지
 * 가지 않고 바로 재연결한다. 서버(app/api/auth/google-drive/start)가 origin을 검증하고, 허용되지
 * 않은 주소에서 누르면 등록된 주소(vercel)로 보내 준다. 토큰이 만료됐는지는 status API가 구글에
 * 직접 물어 확인한다.
 */
export default function GoogleDriveConnectionPanel({ onStatusChange, compact }: Props) {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [disconnecting, setDisconnecting] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const response = await fetch("/api/auth/google-drive/status");
      const data: StatusResponse = await response.json();
      setStatus(data);
      onStatusChange?.(data.connected);
    } catch {
      setStatus(null);
      onStatusChange?.(false);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleDisconnect() {
    if (!window.confirm("Google Drive 연결을 해제할까요? 기존에 올라간 이미지나 제품DB의 이미지 URL은 삭제되지 않습니다.")) return;
    setDisconnecting(true);
    setActionMessage(null);
    try {
      const response = await fetch("/api/auth/google-drive/disconnect", { method: "POST" });
      const data = await response.json();
      if (data.note) setActionMessage(data.note);
      await refresh();
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading && !status) {
    return <p style={{ fontSize: "11px", color: wmsColors.muted, margin: compact ? "0 0 8px" : "0 0 12px" }}>Google Drive 연결 상태 확인 중...</p>;
  }

  if (!status || !status.configured) {
    return (
      <p style={{ fontSize: "11px", color: wmsColors.warnText, background: wmsColors.warnSoft, borderRadius: "8px", padding: "8px 10px", margin: compact ? "0 0 8px" : "0 0 12px" }}>
        Google Drive 연결이 아직 설정되지 않았습니다(관리자 설정 필요) — 이미지 업로드를 쓸 수 없습니다.
      </p>
    );
  }

  if (status.connected) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: compact ? "8px" : "12px", fontSize: "11px" }}>
        <span style={{ color: wmsColors.greenDark, fontWeight: 700 }}>
          ✅ Google Drive 연결됨{!status.folderReady ? " (업로드 폴더는 첫 업로드 때 준비됩니다)" : ""}
        </span>
        <div style={{ display: "flex", gap: "6px" }}>
          <button type="button" onClick={() => void refresh()} style={{ ...wmsGhostButton, padding: "4px 8px", fontSize: "10px" }}>
            연결 다시 확인
          </button>
          <button type="button" onClick={handleDisconnect} disabled={disconnecting} style={{ ...wmsGhostButton, padding: "4px 8px", fontSize: "10px", opacity: disconnecting ? 0.6 : 1 }}>
            연결 해제
          </button>
        </div>
        {actionMessage && <p style={{ fontSize: "10px", color: wmsColors.muted, margin: 0 }}>{actionMessage}</p>}
      </div>
    );
  }

  return (
    <div style={{ marginBottom: compact ? "8px" : "12px" }}>
      <p style={{ fontSize: "11px", color: wmsColors.warnText, background: wmsColors.warnSoft, borderRadius: "8px", padding: "8px 10px", margin: "0 0 8px" }}>
        {status.expired ? "Google Drive 연결이 만료되었습니다. 다시 연결해 주세요." : "Google Drive 연결이 필요합니다."}
      </p>
      <a href="/api/auth/google-drive/start" target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
        <button type="button" style={{ ...wmsSageButton, width: "100%" }}>
          {status.expired ? "Google Drive 다시 연결" : "Google Drive 연결"}
        </button>
      </a>
      <p style={{ fontSize: "10px", color: wmsColors.muted, margin: "6px 0 0" }}>
        새 창에서 noidb2017@gmail.com으로 로그인해 허용한 뒤, 이 창으로 돌아와 아래 "연결 다시 확인"을 눌러 주세요.
      </p>
      <button type="button" onClick={() => void refresh()} style={{ ...wmsGhostButton, padding: "4px 8px", fontSize: "10px", marginTop: "6px" }}>
        연결 다시 확인
      </button>
    </div>
  );
}
