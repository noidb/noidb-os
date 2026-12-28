/**
 * 2026-12-28 돈을 내고 만든 AI 편집 사진은 모델명별로 전부 이 PC에 남겨, 4번 사진 목록에 자동으로 다시 띄운다.
 * 목록에서 ×로 지우거나 '전체 파일 저장'으로 AI편집본 폴더에 저장한 사진만 여기서 빠진다.
 */
import { getKeptPhoto, listKeptPhotos } from "./kept-photos";
import { getQuickDraft, LATEST_DRAFT_ID, listQuickDrafts } from "./quick-drafts";

export type AiResult = {
  id: string;
  modelKey: string;
  savedAt: string;
  fileName: string;
  /** 사진 목록에 넣는 정사각형 모양 */
  dataUrl: string;
  /** AI 편집 결과 원본 */
  source: string;
  kind?: "product" | "wear";
};

const DB_NAME = "noidb-ai-results";
const STORE = "results";
const MIGRATED_KEY = "noidb-ai-results-migrated";
const AUTO_MIGRATED_KEY = "noidb-ai-results-migrated-auto";
export const AI_RESULTS_CHANGED_EVENT = "noidb-ai-results-changed";

export const aiModelKey = (modelName: string) => modelName.trim().toLowerCase();
/** 모델명이 비어 있을 때 편집한 사진의 저장 이름. 모델명을 나중에 넣어도 사라지지 않게 어느 모델에서나 함께 보여 준다. */
export const UNNAMED_AI_KEY = "noid-b";

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "id" }).createIndex("modelKey", "modelKey");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("AI 편집 사진 저장 공간을 열지 못했습니다."));
  });
}

async function write(run: (store: IDBObjectStore) => void) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("AI 편집 사진을 저장하지 못했습니다."));
      transaction.onabort = () => reject(transaction.error || new Error("저장 공간이 부족해 AI 편집 사진을 남기지 못했습니다."));
      run(transaction.objectStore(STORE));
    });
  } finally {
    db.close();
  }
}

/** 같은 모델의 같은 사진은 한 번만 남도록 내용으로 id를 만든다. */
function contentId(modelKey: string, data: string) {
  let hash = 2166136261;
  for (let index = 0; index < data.length; index += 1) hash = Math.imul(hash ^ data.charCodeAt(index), 16777619);
  return `${modelKey}|${data.length}|${(hash >>> 0).toString(36)}`;
}

export async function addAiResult(input: { modelName: string; fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; savedAt?: string }, notify = true) {
  const modelKey = aiModelKey(input.modelName);
  if (!modelKey || !input.source) return;
  const row: AiResult = { id: contentId(modelKey, input.source), modelKey, savedAt: input.savedAt || new Date().toISOString(), fileName: input.fileName, dataUrl: input.dataUrl, source: input.source, kind: input.kind };
  await write(store => { store.put(row); });
  // 크롬이 저장 공간이 모자랄 때 마음대로 지우지 않도록 요청한다.
  void navigator.storage?.persist?.().catch(() => undefined);
  if (notify) window.dispatchEvent(new Event(AI_RESULTS_CHANGED_EVENT));
}

/** 새것이 앞에 오도록 돌려준다. */
export async function listAiResults(modelName: string): Promise<AiResult[]> {
  const modelKey = aiModelKey(modelName);
  const keys = [...new Set([modelKey, UNNAMED_AI_KEY].filter(Boolean))];
  const db = await open();
  try {
    const rows = (await Promise.all(keys.map(key => new Promise<AiResult[]>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).index("modelKey").getAll(key);
      request.onsuccess = () => resolve(request.result as AiResult[]);
      request.onerror = () => reject(request.error || new Error("AI 편집 사진을 읽지 못했습니다."));
    })))).flat();
    return rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } finally {
    db.close();
  }
}

export async function deleteAiResults(ids: string[]) {
  if (!ids.length) return;
  await write(store => { for (const id of ids) store.delete(id); });
}

/**
 * 이 기능 전에 만들어 아직 남아 있는 AI 편집본(방금 작업·자동 보관·예전 작업·보관한 사진)을 한 번만 옮겨 담는다.
 * toListImage: AI 결과를 사진 목록 모양(정사각형)으로 바꾸는 함수.
 */
export async function migrateOldAiResults(toListImage: (source: string) => Promise<string>) {
  // 2026-12-29 자동 보관 목록을 없애면서, 첫 이관 뒤에 생긴 '방금 작업·자동 보관'의 AI 사진도 한 번 더 확인해 빠진 것만 옮긴다.
  const first = !localStorage.getItem(MIGRATED_KEY);
  if (!first && localStorage.getItem(AUTO_MIGRATED_KEY)) return;
  let failed = false;
  const save = async (modelName: string, source: string, fileName: string, savedAt: string, kind?: "product" | "wear") => {
    const name = modelName.trim() || "NOID-B";
    try {
      // 이미 목록에 있는 사진은 이름·순서를 바꾸지 않는다.
      if ((await listAiResults(name)).some(row => row.source === source)) return;
      await addAiResult({ modelName: name, source, dataUrl: await toListImage(source), fileName, savedAt, kind }, false);
    }
    catch { failed = true; }
  };
  for (const light of await listQuickDrafts()) {
    if (!first && light.id !== LATEST_DRAFT_ID && !light.id.startsWith("auto-")) continue;
    const draft = await getQuickDraft(light.id);
    if (!draft) continue;
    const originals = new Map(draft.originalSections.map(item => [item.id, item.dataUrl]));
    const edits = [...draft.editedSections, ...Object.values(draft.previousEdits || {})];
    let index = 0;
    for (const section of edits) {
      if (!section.dataUrl || originals.get(section.id) === section.dataUrl) continue;
      index += 1;
      await save(draft.modelName, section.dataUrl, `${draft.modelName || "NOID-B"}-ai-${index}.jpg`, draft.savedAt, section.kind === "wear" || section.kind === "product" ? section.kind : undefined);
    }
  }
  for (const item of first ? await listKeptPhotos() : []) {
    const full = await getKeptPhoto(item.id);
    if (full) await save(full.modelName, full.source || full.dataUrl, full.fileName, full.savedAt, full.kind);
  }
  if (!failed) {
    localStorage.setItem(MIGRATED_KEY, "1");
    localStorage.setItem(AUTO_MIGRATED_KEY, "1");
  }
  window.dispatchEvent(new Event(AI_RESULTS_CHANGED_EVENT));
}
