import { promises as fs } from "node:fs";
import path from "node:path";
import { get, put } from "@vercel/blob";
import type { OpportunityRow } from "./marketing-opportunity";

/**
 * 2026-12-18 SNS 자동화 1단계: 하루 계획표·글 초안·댓글 답글 초안(자동 게시는 다음 단계).
 * 링크는 처음엔 일반 쿠팡 링크, 파트너스 링크를 넣고 '파트너스 모드'로 바꾸면 그때만 대가성 문구를 글 맨 앞에 자동으로 붙인다.
 */
export type PostKind = "question" | "poll" | "tip" | "daily" | "product";
export type SnsPlatform = "threads" | "instagram";
export interface SnsDraft {
  id: string; time: string; platform: SnsPlatform; kind: PostKind; text: string;
  skuId?: string; productId?: string; productName?: string; image?: string; normalLink?: string; done?: boolean;
}
export interface SnsSettings {
  linkMode: "normal" | "partners";
  /** 파트너스 링크(상품ID별). 비어 있는 상품은 파트너스 모드에서 글에 링크를 넣지 않고 제외한다. */
  partnersLinks: Record<string, string>;
  /** 남편 계정(판매자 가족)이 올리는 글이면 true → 가족 표시 문구 자동 삽입(파트너스 모드에서만). */
  familyAccount: boolean;
  tone: string;
}
export interface SnsState { settings: SnsSettings; date: string; drafts: SnsDraft[]; updatedAt: string | null }

export const KIND_LABEL: Record<PostKind, string> = { question: "질문", poll: "투표", tip: "팁", daily: "일상", product: "상품" };
export const DISCLOSURE = "이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.";
export const FAMILY_NOTICE = "(판매자의 가족이 운영하는 계정입니다)";
export const DEFAULT_SETTINGS: SnsSettings = { linkMode: "normal", partnersLinks: {}, familyAccount: true, tone: "친근하고 짧게, 존댓말, 이모지는 1~2개만" };

/** 하루 계획표: 시간·종류·플랫폼. 소통 글 70%·상품 글 30%. 처음엔 하루 6개(계정 제재 방지로 적게). */
export const DAY_SLOTS: { time: string; kind: PostKind; platform: SnsPlatform }[] = [
  { time: "08:30", kind: "daily", platform: "threads" },
  { time: "11:00", kind: "question", platform: "threads" },
  { time: "12:30", kind: "product", platform: "threads" },
  { time: "15:00", kind: "tip", platform: "threads" },
  { time: "18:30", kind: "product", platform: "instagram" },
  { time: "21:00", kind: "poll", platform: "threads" },
];

const BLOB_PATH = "noidb-wms/sns-plan/v1/state.json";
const LOCAL_PATH = process.env.WMS_SNS_PLAN_FILE || path.join(process.cwd(), ".secrets", "sns-plan.json");
const useBlob = () => Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);

export async function readSnsState(): Promise<SnsState> {
  let text: string | null = null;
  if (useBlob()) {
    const result = await get(BLOB_PATH, { access: "private", useCache: false }).catch(() => null);
    if (result && result.statusCode === 200) text = await new Response(result.stream).text();
  } else text = await fs.readFile(LOCAL_PATH, "utf8").catch(() => null);
  const empty: SnsState = { settings: DEFAULT_SETTINGS, date: "", drafts: [], updatedAt: null };
  if (!text) return empty;
  try {
    const v = JSON.parse(text) as Partial<SnsState>;
    return { settings: { ...DEFAULT_SETTINGS, ...(v.settings || {}) }, date: v.date || "", drafts: Array.isArray(v.drafts) ? v.drafts : [], updatedAt: v.updatedAt || null };
  } catch { return empty; }
}
export async function writeSnsState(state: SnsState): Promise<void> {
  const body = JSON.stringify({ ...state, updatedAt: new Date().toISOString() });
  if (useBlob()) { await put(BLOB_PATH, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" }); return; }
  await fs.mkdir(path.dirname(LOCAL_PATH), { recursive: true });
  await fs.writeFile(LOCAL_PATH, body, "utf8");
}

export const normalCoupangLink = (row: Pick<OpportunityRow, "productId" | "itemId" | "vendorItemId">) =>
  `https://www.coupang.com/vp/products/${row.productId}?itemId=${row.itemId}&vendorItemId=${row.vendorItemId}`;

/** 완성된 글(링크·문구 포함). 파트너스 모드: 파트너스 링크가 있을 때만 링크+대가성 문구(글 맨 앞). 일반 모드: 일반 링크, 문구 없음. */
export function finalText(draft: SnsDraft, settings: SnsSettings): { text: string; skipped?: string } {
  if (draft.kind !== "product") return { text: draft.text };
  const body = draft.text.replace(/\{LINK\}/g, "").trim();
  if (settings.linkMode === "partners") {
    const link = draft.productId ? settings.partnersLinks[draft.productId] : "";
    if (!link) return { text: body, skipped: "파트너스 링크가 없어 링크 없이 보여 줍니다(올리지 마세요)." };
    const head = settings.familyAccount ? `${DISCLOSURE} ${FAMILY_NOTICE}` : DISCLOSURE;
    return { text: `${head}\n\n${body}\n\n${link}` };
  }
  return { text: draft.normalLink ? `${body}\n\n${draft.normalLink}` : body };
}

/** 글 만들 때 AI에 보낼 상품 후보: 잘 팔림 우선, 재고 있는 것만, 오늘 날짜로 돌려 쓴다. */
export function pickProducts(rows: OpportunityRow[], count: number, seed: number): OpportunityRow[] {
  const ok = rows.filter(r => r.productId && r.itemId && !r.soldOut && r.stock > 0 && !r.supplyEnded);
  const hot = ok.filter(r => r.group === "hot"), rest = ok.filter(r => r.group !== "hot");
  const pool = [...hot, ...rest.slice(0, 20)];
  if (!pool.length) return [];
  return Array.from({ length: Math.min(count, pool.length) }, (_, i) => pool[(seed + i) % pool.length]);
}

const textOf = (data: Record<string, unknown>): string => {
  if (typeof data.output_text === "string") return data.output_text;
  for (const item of Array.isArray(data.output) ? data.output : []) {
    for (const part of Array.isArray((item as { content?: unknown[] }).content) ? (item as { content: unknown[] }).content : []) {
      if ((part as { type?: string }).type === "output_text") return String((part as { text?: string }).text || "");
    }
  }
  return "";
};
/** 짧은 글 생성용 OpenAI 호출(gpt-4.1-mini, 글 6개 한 번에 약 1~2원). */
export async function askModel(prompt: string, maxTokens = 1800): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("서버에 OPENAI_API_KEY가 설정되지 않았습니다.");
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model: "gpt-4.1-mini", input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }], max_output_tokens: maxTokens }),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(`글 작성 AI 호출 실패(${res.status})`);
  return textOf(data);
}
export function parseJson<T>(text: string, open: "[" | "{"): T {
  const clean = text.replace(/```json|```/g, "").trim();
  const close = open === "[" ? "]" : "}";
  const s = clean.indexOf(open), e = clean.lastIndexOf(close);
  if (s < 0 || e <= s) throw new Error("AI 답을 읽지 못했습니다. 다시 눌러 주세요.");
  return JSON.parse(clean.slice(s, e + 1)) as T;
}
