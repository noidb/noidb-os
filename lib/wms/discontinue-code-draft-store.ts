import { promises as fs } from "node:fs";
import path from "node:path";
import { put } from "@vercel/blob";
import { getFreshPrivateBlob } from "./fresh-blob-get";

/**
 * "바코드·SKU로 단종서류 만들기" 입력칸 누적 저장소 (2026-10-19 사용자 요청).
 *
 * 단종할 바코드·SKU가 생길 때마다 입력칸에 붙여넣어 두고, 모이면 한 번에 단종서류를 만든다.
 * 회사 PC·집 PC·모바일 어디서 넣어도 같은 목록이 이어지도록 서버에 입력 내용을 그대로 저장한다.
 * 화면 입력 초안이라 마지막 저장이 이기는 단순 덮어쓰기로 충분하다.
 */

const BLOB_PATH = "noidb-wms/discontinue-code-draft/v1/draft.json";
const LOCAL_PATH = path.join(process.cwd(), ".secrets", "discontinue-code-draft.json");

export interface DiscontinueCodeDraft { text: string; savedAt: string }

function useBlobStore(): boolean {
  return Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);
}

function normalize(value: unknown): DiscontinueCodeDraft {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<DiscontinueCodeDraft>;
  return { text: typeof raw.text === "string" ? raw.text : "", savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "" };
}

async function readStrict(): Promise<DiscontinueCodeDraft> {
  if (useBlobStore()) {
    const result = await getFreshPrivateBlob(BLOB_PATH);
    if (!result || result.statusCode !== 200) return normalize(null);
    return normalize(JSON.parse(await new Response(result.stream).text()));
  }
  return readDiscontinueCodeDraft();
}

/**
 * 거래처 발주서의 '단종으로 이동'(2026-10-21): SKU를 단종 신청 목록 직접 입력칸 맨 아래에 붙인다.
 * 이미 있는 코드는 다시 넣지 않는다. 읽기에 실패하면 모아 둔 목록을 덮어쓰지 않도록 멈춘다.
 */
export async function appendDiscontinueCodes(codes: string[]): Promise<{ added: string[]; draft: DiscontinueCodeDraft }> {
  const current = await readStrict();
  const lines = current.text.split(/\r?\n/);
  const existing = new Set(current.text.split(/[\s,]+/).map(value => value.trim()).filter(Boolean));
  const added = [...new Set(codes.map(code => String(code || "").trim()).filter(Boolean))].filter(code => !existing.has(code));
  if (!added.length) return { added, draft: current };
  const base = lines.join("\n").replace(/\s+$/, "");
  return { added, draft: await writeDiscontinueCodeDraft([base, ...added].filter(Boolean).join("\n")) };
}

/**
 * 발주제품보기의 '단종' 되돌리기(2026-10-29): 직접 입력칸에서 그 SKU 줄만 뺀다.
 * 읽기에 실패하면 모아 둔 목록을 덮어쓰지 않도록 멈춘다.
 */
export async function removeDiscontinueCodes(codes: string[]): Promise<{ removed: string[]; draft: DiscontinueCodeDraft }> {
  const current = await readStrict();
  const drop = new Set(codes.map(code => String(code || "").trim()).filter(Boolean));
  const lines = current.text.split(/\r?\n/);
  const kept = lines.filter(line => !drop.has(line.trim()));
  const removed = [...drop].filter(code => lines.some(line => line.trim() === code));
  if (!removed.length) return { removed, draft: current };
  return { removed, draft: await writeDiscontinueCodeDraft(kept.join("\n").replace(/\s+$/, "")) };
}

export async function readDiscontinueCodeDraft(): Promise<DiscontinueCodeDraft> {
  if (useBlobStore()) {
    const result = await getFreshPrivateBlob(BLOB_PATH).catch(() => null);
    if (!result || result.statusCode !== 200) return normalize(null);
    return normalize(JSON.parse(await new Response(result.stream).text()));
  }
  try {
    return normalize(JSON.parse(await fs.readFile(LOCAL_PATH, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return normalize(null);
    throw error;
  }
}

export async function writeDiscontinueCodeDraft(text: string): Promise<DiscontinueCodeDraft> {
  const draft = { text, savedAt: new Date().toISOString() };
  const body = JSON.stringify(draft);
  if (useBlobStore()) {
    await put(BLOB_PATH, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return draft;
  }
  await fs.mkdir(path.dirname(LOCAL_PATH), { recursive: true });
  const temporaryPath = `${LOCAL_PATH}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, body, "utf8");
  await fs.rename(temporaryPath, LOCAL_PATH);
  return draft;
}

/**
 * 단종 신청 목록에서 체크를 푼 SKU(2026-12-30 사용자 요청: 재고가 남아 입고 후 단종할 것은 목록에 두고 이번 서류·완료에서만 뺌).
 * 어느 PC에서 열어도 같게 서버에 둔다. 입력칸 저장과 서로 덮어쓰지 않도록 파일을 따로 둔다.
 */
const HELD_BLOB_PATH = "noidb-wms/discontinue-code-draft/v1/held.json";
const HELD_LOCAL_PATH = path.join(process.cwd(), ".secrets", "discontinue-held.json");

const skuList = (value: unknown) => [...new Set((Array.isArray(value) ? value : []).filter((id): id is string => typeof id === "string" && /^\d{1,20}$/.test(id)))].slice(0, 5000);

export async function readDiscontinueHeld(): Promise<string[]> {
  if (useBlobStore()) {
    const result = await getFreshPrivateBlob(HELD_BLOB_PATH);
    if (!result || result.statusCode !== 200) return [];
    return skuList(JSON.parse(await new Response(result.stream).text()));
  }
  try {
    return skuList(JSON.parse(await fs.readFile(HELD_LOCAL_PATH, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function writeDiscontinueHeld(skuIds: unknown): Promise<string[]> {
  const held = skuList(skuIds);
  const body = JSON.stringify(held);
  if (useBlobStore()) {
    await put(HELD_BLOB_PATH, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return held;
  }
  await fs.mkdir(path.dirname(HELD_LOCAL_PATH), { recursive: true });
  await fs.writeFile(HELD_LOCAL_PATH, body, "utf8");
  return held;
}
