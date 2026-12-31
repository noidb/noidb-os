"use client";

import { useState, type ReactNode } from "react";
import { wmsColors } from "@/lib/wms/ui-tokens";

/** 당분간 안 쓰는 칸은 접어 둡니다(2026-12-31). 펼칠 때만 안쪽 내용을 불러옵니다. */
export default function Fold({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ margin: "0 0 8px" }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
        style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center", padding: "12px 20px", background: "#fff", border: `1px solid ${wmsColors.border}`, borderRadius: 14, color: wmsColors.ink, fontSize: 17, fontWeight: 700, cursor: "pointer" }}>
        <span>{title}</span>
        <span style={{ color: wmsColors.muted, fontSize: 14, fontWeight: 500 }}>{open ? "▼ 접기" : "▶ 펼치기"}</span>
      </button>
      {open ? <div className="marketingFoldBody">{children}</div> : null}
    </div>
  );
}
