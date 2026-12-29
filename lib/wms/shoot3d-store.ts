import { promises as fs } from "node:fs";
import path from "node:path";
import { del, put } from "@vercel/blob";
import { getFreshPrivateBlob } from "./fresh-blob-get";

/**
 * 2026-12-29 '3D 촬영 맡기기' 저장소.
 * - 목록(JSON 하나): noidb-wms/shoot-3d/v1/index.json (Vercel Blob, 비공개)
 * - 사진(JPEG): noidb-wms/shoot-3d/v1/files/<접수id>/<파일>.jpg (비공개, 사이트 API로만 열림)
 * - 로컬 개발: .secrets/shoot-3d/ 아래 같은 이름으로 저장.
 * 무료 저장 한도(1GB)를 사이트 전체가 같이 쓰므로 접수는 40건까지만 두고, 넘치면 오래된 '완성' 건부터 지운다.
 */
export type Shoot3dStatus = "올리는 중" | "접수" | "만드는 중" | "완성";
/** slot: 상품등록 화면에서 자동으로 들어갈 칸. "color:골드"(그 색 썸네일) | "all"(전체옵션)·"all:2"(전체옵션 2) | "detail:1"~"detail:9"(디테일컷 순서) | "wear:1"~"wear:9"(1=메인착용컷, 2=착용컷 01 …). 칸이 없는 착용컷은 남은 착용컷 칸에 차례로, 그 밖은 사진 목록에만. */
export type Shoot3dResult = { file: string; shot: "product" | "wear"; slot?: string };
export type Shoot3dKind = "팔찌" | "세트 썸네일";
/** 세트 썸네일 접수에만 있는 값. 예전 접수에는 없다. */
export type Shoot3dSet = { colors?: string[]; memo?: string; itemModels?: string[] };
export type Shoot3dRequest = Shoot3dSet & {
  id: string;
  modelName: string;
  kind: Shoot3dKind;
  createdAt: string;
  updatedAt: string;
  status: Shoot3dStatus;
  inputs: string[];
  results: Shoot3dResult[];
};
type Index = { schemaVersion: 1; requests: Shoot3dRequest[] };

export const SHOOT3D_INPUTS = ["ruler", "close"];
/** 선택 참고 사진(착용컷 샘플·펜던트·체인 디테일 등). */
export const SHOOT3D_REF_FILE = /^ref-[1-6]$/;
/** 세트 썸네일의 구성품 사진. */
export const SHOOT3D_ITEM_FILE = /^item-[1-6]$/;
export const isShoot3dInput = (file: string) => SHOOT3D_INPUTS.includes(file) || SHOOT3D_REF_FILE.test(file) || SHOOT3D_ITEM_FILE.test(file);
export const SHOOT3D_RESULT_FILE = /^result-([1-9]|1[0-2])$/;
export const SHOOT3D_SLOT = /^(all(:[2-9])?|detail:[1-9]|wear:[1-9]|color:[^:]{1,20})$/;
export const SHOOT3D_ID = /^[a-z0-9-]{6,64}$/i;
const MAX_REQUESTS = 40;
const ROOT = "noidb-wms/shoot-3d/v1";
const INDEX_PATH = `${ROOT}/index.json`;
const filePath = (id: string, file: string) => `${ROOT}/files/${id}/${file}.jpg`;
const filesOf = (r: Shoot3dRequest) => [...r.inputs, ...r.results.map(item => item.file)].map(file => filePath(r.id, file));
const useBlob = () => Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);
const localFile = (pathname: string) => path.join(process.cwd(), ".secrets", "shoot-3d", pathname.slice(ROOT.length + 1));
let queue: Promise<unknown> = Promise.resolve();

async function readIndex(): Promise<{ value: Index; etag?: string }> {
  const empty: Index = { schemaVersion: 1, requests: [] };
  let text: string;
  let etag: string | undefined;
  if (useBlob()) {
    const result = await getFreshPrivateBlob(INDEX_PATH);
    if (!result) return { value: empty };
    if (result.statusCode !== 200) throw new Error("접수 목록을 읽지 못했습니다.");
    text = await new Response(result.stream).text();
    etag = result.blob.etag;
  } else {
    try { text = await fs.readFile(localFile(INDEX_PATH), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { value: empty }; throw error; }
  }
  const value = JSON.parse(text) as Index;
  if (!Array.isArray(value.requests)) throw new Error("접수 목록이 깨졌습니다.");
  return { value, etag };
}

async function writeFile(pathname: string, body: string | Buffer, contentType: string, etag?: string | null) {
  if (useBlob()) {
    await put(pathname, body, {
      access: "private", addRandomSuffix: false, contentType,
      allowOverwrite: etag !== null,
      ...(etag ? { ifMatch: etag.replace(/^W\//, "").replace(/^"|"$/g, "") } : {}),
    });
    return;
  }
  const file = localFile(pathname);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
}

async function removeFiles(pathnames: string[]) {
  if (!pathnames.length) return;
  if (useBlob()) { await del(pathnames).catch(() => undefined); return; }
  await Promise.all(pathnames.map(p => fs.unlink(localFile(p)).catch(() => undefined)));
}

async function mutate<T>(change: (index: Index) => T): Promise<T> {
  const task = queue.then(async () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { value, etag } = await readIndex();
      const result = change(value);
      try {
        await writeFile(INDEX_PATH, JSON.stringify(value), "application/json", etag ?? (useBlob() ? null : undefined));
        return result;
      } catch (error) {
        if (!useBlob() || attempt === 5 || !/precondition|conflict|etag|already exists|mismatch/i.test(String(error))) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1) + Math.floor(Math.random() * 100)));
      }
    }
    throw new Error("동시에 저장된 접수가 있습니다. 다시 시도해 주세요.");
  });
  queue = task.catch(() => undefined);
  return task;
}

function find(index: Index, id: string) {
  const found = index.requests.find(item => item.id === id);
  if (!found) throw new Error("접수를 찾지 못했습니다.");
  return found;
}

export async function listShoot3d(): Promise<Shoot3dRequest[]> {
  return (await readIndex()).value.requests;
}

export async function createShoot3d(id: string, modelName: string, kind: Shoot3dKind = "팔찌", set: Shoot3dSet = {}): Promise<void> {
  const now = new Date().toISOString();
  const removed = await mutate(index => {
    // 올리다가 끊긴 접수(하루 지남)는 버린다.
    const stale = index.requests.filter(r => r.status === "올리는 중" && Date.now() - Date.parse(r.createdAt) > 86_400_000);
    index.requests = index.requests.filter(r => !stale.includes(r));
    while (index.requests.length >= MAX_REQUESTS) {
      let oldest = -1;
      index.requests.forEach((r, i) => { if (r.status === "완성") oldest = i; });
      if (oldest < 0) throw new Error(`접수가 ${MAX_REQUESTS}건 쌓였습니다. 필요 없는 접수를 지운 뒤 다시 해 주세요.`);
      stale.push(...index.requests.splice(oldest, 1));
    }
    index.requests.unshift({ ...set, id, modelName, kind, createdAt: now, updatedAt: now, status: "올리는 중", inputs: [], results: [] });
    return stale;
  });
  await removeFiles(removed.flatMap(filesOf));
}

export async function saveShoot3dFile(id: string, file: string, shot: "product" | "wear", bytes: Buffer, slot?: string): Promise<void> {
  if (!(await listShoot3d()).some(r => r.id === id)) throw new Error("접수를 찾지 못했습니다.");
  await writeFile(filePath(id, file), bytes, "image/jpeg");
  await mutate(index => {
    const request = find(index, id);
    if (isShoot3dInput(file)) {
      if (!request.inputs.includes(file)) request.inputs.push(file);
    } else {
      request.results = [...request.results.filter(item => item.file !== file), { file, shot, ...(slot ? { slot } : {}) }]
        .sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }));
    }
    request.updatedAt = new Date().toISOString();
  });
}

export async function setShoot3dStatus(id: string, status: Exclude<Shoot3dStatus, "올리는 중">): Promise<void> {
  await mutate(index => {
    const request = find(index, id);
    const ready = request.kind === "세트 썸네일"
      ? request.inputs.some(file => SHOOT3D_ITEM_FILE.test(file))
      : SHOOT3D_INPUTS.every(file => request.inputs.includes(file));
    if (!ready) throw new Error("사진이 다 올라가지 않았습니다.");
    if (status === "완성" && !request.results.length) throw new Error("완성 사진이 없습니다.");
    request.status = status;
    request.updatedAt = new Date().toISOString();
  });
}

/** 완성본이 들어갈 칸만 고친다(사진·updatedAt은 그대로). 빈 값이면 지운다. */
export async function setShoot3dSlots(id: string, slots: Record<string, string>): Promise<void> {
  await mutate(index => {
    for (const result of find(index, id).results) {
      if (!(result.file in slots)) continue;
      if (slots[result.file]) result.slot = slots[result.file];
      else delete result.slot;
    }
  });
}

/** 접수한 모델명을 고친다. updatedAt은 그대로 둔다('보냄' 표시와 사진 주소가 유지되게). */
export async function renameShoot3d(id: string, modelName: string): Promise<void> {
  await mutate(index => { find(index, id).modelName = modelName; });
}

export async function deleteShoot3d(id: string): Promise<void> {
  const removed = await mutate(index => {
    const gone = index.requests.filter(r => r.id === id);
    index.requests = index.requests.filter(r => r.id !== id);
    return gone;
  });
  await removeFiles(removed.flatMap(filesOf));
}

export async function readShoot3dFile(id: string, file: string): Promise<Buffer | null> {
  const pathname = filePath(id, file);
  if (useBlob()) {
    const result = await getFreshPrivateBlob(pathname).catch(() => null);
    if (!result || result.statusCode !== 200) return null;
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  }
  try { return await fs.readFile(localFile(pathname)); } catch { return null; }
}
