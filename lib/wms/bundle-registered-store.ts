import { promises as fs } from "node:fs";
import path from "node:path";
import { put } from "@vercel/blob";
import { getFreshPrivateBlob } from "./fresh-blob-get";

/**
 * 2026-12-29 '쿠팡에 올린 모델(등록됨)' 기록. 회사 PC·집 PC가 같은 기록을 봐야 중복 등록이 안 된다.
 * on=false는 '다시 저장해서 기록을 지움'. 같은 모델은 at(시각)이 더 늦은 쪽이 이긴다.
 */
export type RegisteredEntry = { at: string; on: boolean };
export type RegisteredMap = Record<string, RegisteredEntry>;

const PATHNAME = "noidb-wms/bundle-registered/v1.json";
const useBlob = () => Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);
const localFile = () => path.join(process.cwd(), ".secrets", "bundle-registered.json");

async function read(): Promise<{ models: RegisteredMap; etag?: string }> {
  if (useBlob()) {
    const result = await getFreshPrivateBlob(PATHNAME);
    if (!result) return { models: {} };
    if (result.statusCode !== 200) throw new Error("등록 기록을 읽지 못했습니다.");
    return { models: JSON.parse(await new Response(result.stream).text()).models || {}, etag: result.blob.etag };
  }
  try { return { models: JSON.parse(await fs.readFile(localFile(), "utf8")).models || {} }; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { models: {} }; throw error; }
}

export async function mergeRegistered(incoming: RegisteredMap): Promise<RegisteredMap> {
  for (let attempt = 0; ; attempt++) {
    const { models, etag } = await read();
    let changed = false;
    for (const [model, entry] of Object.entries(incoming)) {
      if (!models[model] || models[model].at < entry.at) { models[model] = entry; changed = true; }
    }
    if (!changed) return models;
    const body = JSON.stringify({ models });
    try {
      if (useBlob()) {
        await put(PATHNAME, body, {
          access: "private", addRandomSuffix: false, contentType: "application/json", allowOverwrite: Boolean(etag),
          ...(etag ? { ifMatch: etag.replace(/^W\//, "").replace(/^"|"$/g, "") } : {}),
        });
      } else {
        await fs.mkdir(path.dirname(localFile()), { recursive: true });
        await fs.writeFile(localFile(), body);
      }
      return models;
    } catch (error) {
      // 다른 PC가 동시에 저장한 경우 다시 읽어 합친다.
      if (attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
}
