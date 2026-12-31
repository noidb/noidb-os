import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { fetchProductCatalog } from "@/lib/wms/product-catalog";
import { mutateWeeklyWorkspace, readWeeklyWorkspace } from "@/lib/wms/weekly-work-store";
import { buildStatusLists } from "@/lib/wms/discontinue-lists";
import { loadReregistrationLookup } from "@/lib/wms/reregistration-lookup";
import { loadStatusSourceItems } from "@/lib/wms/status-list-sources";
import { koreaDateParts } from "@/lib/wms/discontinue-files";
import { RELEASE_MAIL_FROM, RELEASE_MAIL_RESEND_HOURS, RELEASE_MAIL_TO, releaseMailSubject, releaseMailText, releaseMailWorkbook } from "@/lib/wms/release-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

const password = () => (process.env.NAVER_SMTP_PASSWORD || "").replace(/\s/g, "");

/** 비밀번호가 설정돼 있는지만 알려 준다(값은 내보내지 않음). */
export async function GET() {
  return NextResponse.json({ ok: true, configured: Boolean(password()) }, { headers });
}

/** 화면에서 '보내기'를 눌렀을 때만 보낸다. SKU는 서버가 단종해제 대상에 있는 것만 받고, 상품명도 서버 값을 쓴다. */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "단종해제 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    if (!password()) throw new Error("네이버 메일 비밀번호가 아직 사이트에 설정되지 않아 보내지 않았습니다.");
    const body = await request.json().catch(() => ({})) as { skuIds?: unknown };
    const wanted = new Set(Array.isArray(body.skuIds) ? body.skuIds.filter((id): id is string => typeof id === "string" && /^\d{1,20}$/.test(id)).slice(0, 500) : []);
    if (!wanted.size) throw new Error("보낼 SKU를 체크해 주세요.");
    const [catalog, workspace, rereg] = await Promise.all([fetchProductCatalog(), readWeeklyWorkspace(), loadReregistrationLookup()]);
    if (!catalog.configured) throw new Error("제품DB를 읽지 못해 보내지 않았습니다. 잠시 후 다시 해 주세요.");
    const items = buildStatusLists((await loadStatusSourceItems(catalog.items)).items, {
      cleared: workspace.statusListCleared,
      releaseFromScreen: Object.fromEntries(Object.entries(workspace.supplyStatusChecks || {}).filter(([, check]) => check.decision === "release" && !check.releasedListClearedAt)),
      nameFallback: { ...rereg.names, ...Object.fromEntries((workspace.logisticsReceipts?.shipments || []).flatMap(shipment => shipment.lines.map(line => [line.skuId, line.productName]))) },
      reregisteredSkuIds: rereg.reregisteredSkuIds,
    }).release.filter(row => wanted.has(row.skuId)).map(row => ({ skuId: row.skuId, productName: row.productName }));
    if (items.length !== wanted.size) throw new Error("목록이 바뀌어 보내지 않았습니다. 새로고침한 뒤 다시 체크해 주세요.");

    // 먼저 '보냄' 자리를 잡아 두 번 눌러도 한 번만 나가게 하고, 실패하면 되돌린다.
    const at = new Date().toISOString();
    const previous = await mutateWeeklyWorkspace(current => {
      const sent = current.releaseMailSent || {};
      const recent = items.filter(item => sent[item.skuId] && Date.parse(at) - Date.parse(sent[item.skuId]) < RELEASE_MAIL_RESEND_HOURS * 3600_000);
      if (recent.length) throw new Error(`24시간 안에 이미 메일을 보낸 SKU가 있어 보내지 않았습니다: ${recent.map(item => item.skuId).join(", ")}`);
      const before = Object.fromEntries(items.map(item => [item.skuId, sent[item.skuId] || ""]));
      current.releaseMailSent = { ...sent, ...Object.fromEntries(items.map(item => [item.skuId, at])) };
      return before;
    });
    try {
      const transport = nodemailer.createTransport({ host: "smtp.naver.com", port: 465, secure: true, auth: { user: RELEASE_MAIL_FROM, pass: password() }, connectionTimeout: 15_000, socketTimeout: 30_000 });
      await transport.sendMail({
        from: { name: "노이드비", address: RELEASE_MAIL_FROM },
        to: RELEASE_MAIL_TO,
        bcc: RELEASE_MAIL_FROM, // 보낸 내용이 업체 메일함에도 남게
        subject: releaseMailSubject(items.length),
        text: releaseMailText(items),
        attachments: [{ filename: `노이드비_단종해제_SKU리스트_${koreaDateParts(new Date()).compact}.xlsx`, content: await releaseMailWorkbook(items) }],
      });
    } catch (error) {
      await mutateWeeklyWorkspace(current => {
        const sent = { ...(current.releaseMailSent || {}) };
        for (const [skuId, before] of Object.entries(previous)) { if (before) sent[skuId] = before; else delete sent[skuId]; }
        current.releaseMailSent = sent;
      });
      const code = (error as { code?: string }).code;
      throw new Error(code === "EAUTH" ? "네이버가 로그인을 거절해 보내지 않았습니다. 네이버 메일의 IMAP/SMTP 사용 설정과 비밀번호를 확인해 주세요."
        : `메일을 보내지 못했습니다. 네이버 보낸메일함을 확인한 뒤 다시 해 주세요. (${code || "오류"})`);
    }

    // 보낸 뒤 '신청 완료' 표시. 여기서 실패해도 메일은 이미 나갔으므로 성공으로 알린다.
    const skuIds = items.map(item => item.skuId);
    const requested = await mutateWeeklyWorkspace(current => {
      current.statusListRequested = { ...(current.statusListRequested || {}), release: { ...(current.statusListRequested?.release || {}), ...Object.fromEntries(skuIds.map(id => [id, at])) } };
      return current.statusListRequested;
    }).catch(() => null);
    return NextResponse.json({ ok: true, count: items.length, statusListRequested: requested }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "메일을 보내지 못했습니다." }, { status: 400, headers });
  }
}
