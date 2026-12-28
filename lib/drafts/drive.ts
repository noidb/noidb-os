import { getProductDraft, listProductDrafts, saveProductDraft, type ProductDraftRecord } from "./idb";

/**
 * 2026-12-29 임시저장을 다른 컴퓨터에서도 사진까지 열 수 있게, 상품등록자동저장 폴더(구글드라이브) 안 '_임시저장'에 사본을 둔다.
 * 모델마다 <모델>.json(내용+사진), <모델>.info.json(저장 시각·크기), <모델>.prev.json(덮어쓰기 직전 것 1개).
 * 더 새로운 저장본은 옛 것으로 덮지 않는다. 지운 것은 info에 삭제 시각을 남겨 다른 컴퓨터가 다시 올리지 않게 한다.
 */
export const DRIVE_DRAFT_FOLDER = "_임시저장";
const PENDING_DELETE_KEY = "noidb-draft-drive-deletes";
const IMAGE_REF = "__draftimg__:";

type Info = { model: string; savedAt: number; size: number; deletedAt?: number };
export type DriveSyncResult = { pulled: number; pushed: number; waiting: number; failed: number };

const fileKey = (model: string) => model.trim().toLowerCase().replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+/, "_");

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => undefined);
  return next;
}

function packDraft(record: ProductDraftRecord): string {
  const images: string[] = [];
  const seen = new Map<string, number>();
  const data = JSON.parse(JSON.stringify(record.data, (_key, value) => {
    if (typeof value !== "string" || value.length < 500 || !value.startsWith("data:")) return value;
    let index = seen.get(value);
    if (index === undefined) { index = images.push(value) - 1; seen.set(value, index); }
    return `${IMAGE_REF}${index}`;
  }));
  return JSON.stringify({ model: record.model, savedAt: record.savedAt, data, images });
}

function unpackDraft(text: string): ProductDraftRecord {
  const { model, savedAt, data, images } = JSON.parse(text) as ProductDraftRecord & { images: string[] };
  const restored = JSON.parse(JSON.stringify(data), (_key, value) =>
    typeof value === "string" && value.startsWith(IMAGE_REF) ? images[Number(value.slice(IMAGE_REF.length))] : value);
  return { model, savedAt, data: restored };
}

async function readFile(dir: FileSystemDirectoryHandle, name: string): Promise<File | null> {
  try { return await (await dir.getFileHandle(name)).getFile(); }
  catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return null;
    throw error;
  }
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, body: Blob) {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(body);
  await writable.close();
}

async function readInfo(dir: FileSystemDirectoryHandle, key: string): Promise<Info | null> {
  const file = await readFile(dir, `${key}.info.json`);
  if (!file) return null;
  try { return JSON.parse(await file.text()) as Info; } catch { return null; }
}

const writeInfo = (dir: FileSystemDirectoryHandle, key: string, info: Info) =>
  writeFile(dir, `${key}.info.json`, new Blob([JSON.stringify(info)]));

async function upload(dir: FileSystemDirectoryHandle, record: ProductDraftRecord): Promise<boolean> {
  const key = fileKey(record.model);
  const info = await readInfo(dir, key);
  if (info && (info.savedAt >= record.savedAt || (info.deletedAt || 0) >= record.savedAt)) return false;
  const body = new Blob([packDraft(record)], { type: "application/json" });
  const previous = await readFile(dir, `${key}.json`);
  if (previous) await writeFile(dir, `${key}.prev.json`, previous);
  await writeFile(dir, `${key}.json`, body);
  await writeInfo(dir, key, { model: record.model, savedAt: record.savedAt, size: body.size });
  return true;
}

/** 임시저장 한 건을 드라이브에 올린다. 드라이브에 더 새 것이 있으면 false. */
export function uploadDraftToDrive(dir: FileSystemDirectoryHandle, record: ProductDraftRecord) {
  return serial(() => upload(dir, record));
}

function readPendingDeletes(): Record<string, { model: string; deletedAt: number }> {
  try { return JSON.parse(localStorage.getItem(PENDING_DELETE_KEY) || "{}"); } catch { return {}; }
}

/** 지운 임시저장을 적어 둔다. 드라이브에는 다음 동기화 때 반영한다(지금 폴더를 못 열어도 빠지지 않게). */
export function rememberDraftDelete(models: string[]) {
  const pending = readPendingDeletes();
  for (const model of models) pending[fileKey(model)] = { model, deletedAt: Date.now() };
  try { localStorage.setItem(PENDING_DELETE_KEY, JSON.stringify(pending)); } catch { /* 저장공간 부족 */ }
}

async function applyDeletes(dir: FileSystemDirectoryHandle) {
  const pending = readPendingDeletes();
  for (const [key, { model, deletedAt }] of Object.entries(pending)) {
    const info = await readInfo(dir, key);
    if (!info || info.savedAt < deletedAt) {
      await writeInfo(dir, key, { model, savedAt: info?.savedAt || 0, size: 0, deletedAt });
      for (const name of [`${key}.json`, `${key}.prev.json`]) await dir.removeEntry(name).catch(() => undefined);
    }
    delete pending[key];
    localStorage.setItem(PENDING_DELETE_KEY, JSON.stringify(pending));
  }
}

/** 드라이브의 새 저장본은 이 컴퓨터로 가져오고, 이 컴퓨터에만 있거나 더 새 것은 드라이브로 올린다. */
export function syncDraftsWithDrive(dir: FileSystemDirectoryHandle, onProgress: (text: string) => void): Promise<DriveSyncResult> {
  return serial(async () => {
    const result: DriveSyncResult = { pulled: 0, pushed: 0, waiting: 0, failed: 0 };
    await applyDeletes(dir);
    // 목록에는 저장 시각만 필요하므로 사진은 메모리에 쌓지 않는다.
    const local = new Map((await listProductDrafts(record => ({ model: record.model, savedAt: record.savedAt, data: null })))
      .map(record => [fileKey(record.model), record]));
    const infos = new Map<string, Info>();
    for await (const [name, handle] of (dir as any).entries()) {
      if (handle.kind !== "file" || !name.endsWith(".info.json")) continue;
      const key = name.slice(0, -".info.json".length);
      const info = await readInfo(dir, key).catch(() => null);
      if (info) infos.set(key, info); else result.waiting += 1;
    }
    for (const [key, info] of infos) {
      const mine = local.get(key);
      if (info.deletedAt || (mine && mine.savedAt >= info.savedAt)) continue;
      try {
        const file = await readFile(dir, `${key}.json`);
        if (!file || file.size !== info.size) { result.waiting += 1; continue; }
        onProgress(`다른 컴퓨터의 임시저장을 가져오는 중... ${info.model}`);
        const record = unpackDraft(await file.text());
        await saveProductDraft({ ...record, model: mine?.model || record.model });
        result.pulled += 1;
      } catch { result.failed += 1; }
    }
    for (const [key, mine] of local) {
      const info = infos.get(key);
      if (info && (info.savedAt >= mine.savedAt || (info.deletedAt || 0) >= mine.savedAt)) continue;
      try {
        const record = await getProductDraft(mine.model);
        if (!record || (record.data as { cloudOnly?: boolean } | null)?.cloudOnly) continue;
        onProgress(`이 컴퓨터의 임시저장을 구글드라이브에 올리는 중... ${record.model}`);
        if (await upload(dir, record)) result.pushed += 1;
      } catch { result.failed += 1; }
    }
    return result;
  });
}
