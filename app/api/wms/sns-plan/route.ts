import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { buildOpportunityView, readOpportunitySnapshot } from "@/lib/wms/marketing-opportunity";
import { DAY_SLOTS, KIND_LABEL, askModel, finalText, normalCoupangLink, parseJson, pickProducts, readSnsState, writeSnsState, type SnsDraft, type SnsSettings } from "@/lib/wms/sns-plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const fail = (error: unknown, status = 400) => NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status, headers });
const kstDate = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

const withFinal = (state: Awaited<ReturnType<typeof readSnsState>>) => ({
  ...state,
  drafts: state.drafts.map(d => { const f = finalText(d, state.settings); return { ...d, final: f.text, skipped: f.skipped }; }),
});

export async function GET() {
  try { return NextResponse.json({ ok: true, state: withFinal(await readSnsState()), kindLabel: KIND_LABEL }, { headers }); }
  catch (error) { return fail(error, 500); }
}

/**
 * action generate : 오늘의 하루 계획표(6개)와 글 초안 만들기
 * action settings : 링크 방식(일반/파트너스)·파트너스 링크·가족 표시 저장
 * action done     : 글 '올렸어요' 표시 { id, done }
 * action reply    : 댓글 답글 초안 { comment, context? }
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return fail("허용되지 않은 요청입니다.", 403);
  try {
    const body = await request.json() as { action?: string; settings?: Partial<SnsSettings>; id?: string; done?: boolean; comment?: unknown; context?: unknown };
    const state = await readSnsState();
    if (body.action === "settings") {
      const s = body.settings || {};
      const links: Record<string, string> = {};
      for (const [k, v] of Object.entries(s.partnersLinks || state.settings.partnersLinks)) {
        const link = String(v || "").trim();
        if (!link) continue;
        if (!/^\d+$/.test(k) || !/^https:\/\/(link\.coupang\.com|coupa\.ng)\//.test(link)) throw new Error("파트너스 링크는 https://link.coupang.com/ 또는 https://coupa.ng/ 으로 시작해야 합니다.");
        links[k] = link.slice(0, 300);
      }
      state.settings = { linkMode: s.linkMode === "partners" ? "partners" : "normal", partnersLinks: links, familyAccount: s.familyAccount !== false, tone: String(s.tone ?? state.settings.tone).slice(0, 120) };
      await writeSnsState(state);
      return NextResponse.json({ ok: true, state: withFinal(state) }, { headers });
    }
    if (body.action === "done") {
      state.drafts = state.drafts.map(d => d.id === body.id ? { ...d, done: body.done === true } : d);
      await writeSnsState(state);
      return NextResponse.json({ ok: true, state: withFinal(state) }, { headers });
    }
    if (body.action === "reply") {
      const comment = String(body.comment ?? "").trim().slice(0, 500);
      if (!comment) throw new Error("답글을 달 댓글 내용을 붙여 넣어 주세요.");
      const out = await askModel(`주얼리 쇼핑몰 운영자의 SNS 댓글에 답글 초안 3개를 써 주세요. 말투: ${state.settings.tone}. 각 100자 이내. 광고 문구·링크·과장 금지. 악의적·스팸 댓글이면 답하지 말고 첫 항목에 "무시 권장"이라고만 쓰세요.
${body.context ? `원 글: ${String(body.context).slice(0, 300)}\n` : ""}댓글: ${comment}
JSON 문자열 배열 하나로만 답하세요. 예: ["감사합니다 :)","..."]`, 500);
      return NextResponse.json({ ok: true, replies: parseJson<string[]>(out, "[").map(String).slice(0, 3) }, { headers });
    }
    if (body.action !== "generate") throw new Error("알 수 없는 요청입니다.");

    const snapshot = await readOpportunitySnapshot();
    const view = snapshot ? await buildOpportunityView(snapshot) : null;
    const today = kstDate();
    const seed = Number(today.replace(/-/g, "")) % 997;
    const productSlots = DAY_SLOTS.filter(s => s.kind === "product");
    const products = pickProducts(view?.rows || [], productSlots.length, seed);
    const plan = DAY_SLOTS.map((s, i) => ({ ...s, n: i + 1 }));
    let pi = 0;
    const lines = plan.map(s => {
      if (s.kind !== "product") return `${s.n}. [${KIND_LABEL[s.kind]}] ${s.platform}`;
      const p = products[pi++];
      return p ? `${s.n}. [상품] ${s.platform} · 상품명: ${p.productName || p.name} · 가격 ${p.price}원` : `${s.n}. [상품 없음→일상 글로 대체] ${s.platform}`;
    });
    const out = await askModel(`한국 주얼리(써지컬스틸) 쇼핑몰 '노이드비' 운영자의 SNS 글 ${plan.length}개를 써 주세요. 목표: 팔로워 늘리기·댓글 많이 달리기·판매.
말투: ${state.settings.tone}. 규칙:
- 스레드는 500자 이내, 인스타 캡션은 300자 이내+해시태그 5개 이하.
- 질문 글은 댓글로 답하기 쉬운 가벼운 질문 1개. 투표 글은 선택지 2~4개를 "1) … 2) …" 형태로 넣고 댓글로 번호를 달게 유도.
- 팁은 주얼리 관리·알레르기·코디·선물 같은 실제로 도움이 되는 내용.
- 상품 글은 광고 티가 덜 나게 쓰고 쓰임새·상황 위주. 가격은 언급해도 되지만 과장·'최저가'·효능 단정 금지. 링크와 대가성 문구는 쓰지 마세요(시스템이 붙임). 글 끝에 {LINK} 자리표시만 넣으세요.
- 같은 문장·표현 반복 금지. 사람 사진 설명 금지.
글 목록:
${lines.join("\n")}
JSON 배열 하나로만 답하세요(번호 순서 그대로): [{"n":1,"text":"…"}]`, 2400);
    const written = parseJson<{ n: number; text: string }[]>(out, "[");
    pi = 0;
    state.drafts = plan.map((s): SnsDraft => {
      const text = String(written.find(w => Number(w.n) === s.n)?.text || "").trim().slice(0, 900);
      const base: SnsDraft = { id: `${today}-${s.n}`, time: s.time, platform: s.platform, kind: s.kind, text };
      if (s.kind !== "product") return base;
      const p = products[pi++];
      if (!p) return { ...base, kind: "daily" };
      return { ...base, skuId: p.skuId, productId: p.productId, productName: p.productName || p.name, image: p.image, normalLink: normalCoupangLink(p) };
    }).filter(d => d.text);
    if (!state.drafts.length) throw new Error("글을 만들지 못했습니다. 다시 눌러 주세요.");
    state.date = today;
    await writeSnsState(state);
    return NextResponse.json({ ok: true, state: withFinal(state), noProducts: products.length === 0 }, { headers });
  } catch (error) { return fail(error, 500); }
}
