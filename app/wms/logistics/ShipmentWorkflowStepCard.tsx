import { Children, useState, type ReactNode } from "react";
import { wmsColors } from "@/lib/wms/ui-tokens";

export type ShipmentWorkflowStepStatus = "done" | "current" | "wait";

/**
 * 입고예정일 화면의 작업 단계 한 줄(2026-12-31 화면 정리).
 * 지금 할 단계(current)는 펼치고, 끝났거나 아직인 단계는 한 줄로 접는다. 접힌 줄은 눌러서 볼 수 있고,
 * 안내·오류가 생기면(forceOpen) 저절로 펼쳐진다.
 */
export default function ShipmentWorkflowStepCard({ step, title, status, summary, hint, forceOpen = false, children }: {
  step: number;
  title: string;
  status: ShipmentWorkflowStepStatus;
  /** 접힌 줄 오른쪽 글 */
  summary?: string;
  /** 펼친 줄 오른쪽 글 */
  hint?: string;
  forceOpen?: boolean;
  children?: ReactNode;
}) {
  const [userOpen, setUserOpen] = useState(false);
  const current = status === "current";
  const hasBody = Children.toArray(children).some(child => child !== "");
  const expandable = !current && !forceOpen && hasBody;
  const open = hasBody && (current || forceOpen || userOpen);
  const done = status === "done";
  const head = <>
    <span style={{ width: 22, height: 22, borderRadius: "50%", flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, background: current ? wmsColors.green : done ? wmsColors.greenSoft : wmsColors.surfaceBeige, color: current ? "#fff" : done ? wmsColors.greenDark : wmsColors.muted }}>{done ? "✓" : step}</span>
    <strong style={{ fontSize: 14, color: status === "wait" && !open ? wmsColors.muted : wmsColors.ink }}>{step}. {title}</strong>
    <span style={{ marginLeft: "auto", fontWeight: 400, fontSize: 12, color: current ? wmsColors.greenDark : wmsColors.muted, textAlign: "right" }}>{current ? hint ?? "지금 할 일" : summary}{expandable ? (open ? " ▾" : " ▸") : ""}</span>
  </>;
  const headStyle = { display: "flex", width: "100%", alignItems: "center", gap: 10, padding: 0, background: "none", textAlign: "left" as const, minHeight: 24 };
  return <section style={{ border: current ? `2px solid ${wmsColors.green}` : `1px solid ${wmsColors.border}`, borderRadius: 10, padding: current ? 11 : 12, marginBottom: 8, background: "#fff", scrollMarginTop: 12 }}>
    {expandable
      ? <button type="button" aria-expanded={open} onClick={() => setUserOpen(value => !value)} style={{ ...headStyle, border: "none", cursor: "pointer" }}>{head}</button>
      : <div style={headStyle}>{head}</div>}
    {open && <div style={{ marginTop: 10 }}>{children}</div>}
  </section>;
}
