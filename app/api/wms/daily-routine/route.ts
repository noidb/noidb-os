import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { mutateWeeklyWorkspace, readWeeklyWorkspace } from "@/lib/wms/weekly-work-store";
import { syncSettlementInboundFromDrive } from "@/lib/wms/settlement-inbound-drive";
import { mergeSettlementInbound, settlementRowsFromTable, type SettlementInboundStore } from "@/lib/wms/settlement-inbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const ROUTINE_IDS = new Set(["new-orders", "receipts", "supply-status", "sheet-cleanup", "wims", "settlement-inbound", "domeggook-order"]);
const SETTLEMENT_ID = "settlement-inbound";

/**
 * 2026-12-15: 6번 '입고상세내역 다운'은 Drive 쿠팡데이터/입고상세내역 폴더에서 새 파일을 마지막으로 읽은 시각(settlementInbound.uploadedAt)과
 * 사용자가 '처리했어요'를 누른 시각 중 늦은 쪽을 마지막 처리로 보여 준다.
 */
function withSettlement(doneAt: Record<string, string>, store: SettlementInboundStore | undefined) {
  const next = { ...doneAt };
  const uploadedAt = store?.uploadedAt;
  if (uploadedAt && (!next[SETTLEMENT_ID] || Date.parse(uploadedAt) > Date.parse(next[SETTLEMENT_ID]))) next[SETTLEMENT_ID] = uploadedAt;
  return next;
}
function settlementSummary(store: SettlementInboundStore | undefined) {
  if (!store) return null;
  return { fileCount: Object.keys(store.files || {}).length || (store.fileName ? 1 : 0), firstDate: store.firstDate || "", lastDate: store.lastDate || "", uploadedAt: store.uploadedAt };
}

/** 작업센터 '매일 할 일'(2026-10-21): 항목별 마지막 완료 시각을 저장·조회한다. 회사·집·모바일에서 같은 값을 본다. */
export async function GET() {
  try {
    const workspace = await readWeeklyWorkspace();
    return NextResponse.json({ ok: true, doneAt: withSettlement(workspace.dailyRoutineDoneAt || {}, workspace.settlementInbound), settlement: settlementSummary(workspace.settlementInbound) }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "매일 할 일 기록을 읽지 못했습니다." }, { status: 500, headers });
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { id?: unknown; done?: unknown; table?: { headers?: unknown; rows?: unknown; startDate?: unknown; endDate?: unknown; collectedAt?: unknown } };
    const id = typeof body.id === "string" ? body.id : "";
    if (!ROUTINE_IDS.has(id)) throw new Error("항목을 확인해 주세요.");
    // 2026-12-18 매일 자동 업데이트: 확장이 쿠팡 입고상세내역 표를 직접 읽어 보낸 경우(엑셀·드라이브 없이) 바로 합친다.
    if (id === SETTLEMENT_ID && body.table) {
      const table = body.table;
      if (!Array.isArray(table.headers) || !Array.isArray(table.rows) || table.rows.length > 10000) throw new Error("입고상세내역 표 형식이 올바르지 않습니다.");
      const rows = settlementRowsFromTable(table.headers.map(String), (table.rows as unknown[]).map(row => (Array.isArray(row) ? row : []).map(String)));
      const now = new Date().toISOString();
      const name = `쿠팡화면 자동수집 ${String(table.startDate || "")}~${String(table.endDate || "")}`;
      const result = await mutateWeeklyWorkspace(workspace => {
        workspace.settlementInbound = mergeSettlementInbound(workspace.settlementInbound, [{ id: "auto-extension", name, signature: String(table.collectedAt || now), rows }], now);
        const next = { ...(workspace.dailyRoutineDoneAt || {}), [id]: now };
        workspace.dailyRoutineDoneAt = next;
        return { doneAt: withSettlement(next, workspace.settlementInbound), settlement: settlementSummary(workspace.settlementInbound) };
      });
      return NextResponse.json({ ok: true, ...result, settlementChanged: true, settlementRows: rows.length }, { headers });
    }
    // 6번 '처리했어요': Drive 입고상세내역 폴더를 바로 읽어 새 엑셀을 반영한다(바뀐 파일만 내려받음). 실패해도 처리 시각은 남긴다.
    let sync: Awaited<ReturnType<typeof syncSettlementInboundFromDrive>> | null = null;
    if (id === SETTLEMENT_ID && body.done !== false) sync = await syncSettlementInboundFromDrive((await readWeeklyWorkspace()).settlementInbound, new Date().toISOString());
    const result = await mutateWeeklyWorkspace(workspace => {
      const next = { ...(workspace.dailyRoutineDoneAt || {}) };
      if (body.done === false) delete next[id]; else next[id] = new Date().toISOString();
      workspace.dailyRoutineDoneAt = next;
      if (sync?.changed && sync.store) workspace.settlementInbound = sync.store;
      return { doneAt: withSettlement(next, workspace.settlementInbound), settlement: settlementSummary(workspace.settlementInbound) };
    });
    return NextResponse.json({ ok: true, ...result, ...(sync ? { settlementChanged: sync.changed, settlementError: sync.error || "" } : {}) }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "저장하지 못했습니다." }, { status: 400, headers });
  }
}
