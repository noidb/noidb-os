/**
 * 2026-12-24 사용자가 '보관'을 눌러 고른 AI 편집 사진만 이 PC에 보관한다.
 * 보관한 사진은 '전체 파일 저장' 때 모델명 폴더\AI편집본 으로 저장되고, 저장이 확인되면 이 목록에서 지운다.
 */
export type KeptPhoto = {
  id: string;
  modelName: string;
  savedAt: string;
  fileName: string;
  /** 위쪽 사진 목록에 넣을 때 쓰는 모양 */
  dataUrl: string;
  /** 폴더에 저장할 큰 사진(AI 편집 결과 그대로) */
  source: string;
  kind?: "product" | "wear";
  thumb: string;
};

const DB_NAME = "noidb-ai-kept-photos";
const STORE = "kept";
export const KEPT_CHANGED_EVENT = "noidb-kept-photos-changed";

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("보관 공간을 열지 못했습니다."));
  });
}

function done(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("보관 중 문제가 생겼습니다."));
    transaction.onabort = () => reject(transaction.error || new Error("보관이 중단되었습니다."));
  });
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(KEPT_CHANGED_EVENT));
}

export async function makeThumb(dataUrl: string, size = 120): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("사진을 읽지 못했습니다."));
    image.src = dataUrl;
  });
  const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7);
}

/** 목록용: 큰 사진 없이 미리보기만 읽는다. */
export async function listKeptPhotos(): Promise<KeptPhoto[]> {
  const db = await open();
  try {
    const rows = await new Promise<KeptPhoto[]>((resolve, reject) => {
      const out: KeptPhoto[] = [];
      const request = db.transaction(STORE, "readonly").objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve(out);
        const row = cursor.value as KeptPhoto;
        out.push({ ...row, dataUrl: "", source: "" });
        cursor.continue();
      };
      request.onerror = () => reject(request.error || new Error("보관 목록을 읽지 못했습니다."));
    });
    return rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } finally {
    db.close();
  }
}

export async function getKeptPhoto(id: string): Promise<KeptPhoto | null> {
  const db = await open();
  try {
    return await new Promise<KeptPhoto | null>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as KeptPhoto | undefined) || null);
      request.onerror = () => reject(request.error || new Error("보관 사진을 읽지 못했습니다."));
    });
  } finally {
    db.close();
  }
}

export async function addKeptPhoto(input: { modelName: string; fileName: string; dataUrl: string; source: string; kind?: "product" | "wear" }) {
  const thumb = await makeThumb(input.source || input.dataUrl);
  const row: KeptPhoto = {
    id: `kept-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    savedAt: new Date().toISOString(), thumb, ...input,
  };
  const db = await open();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(row);
    await done(transaction);
  } finally {
    db.close();
  }
  notify();
}

export async function deleteKeptPhotos(ids: string[]) {
  if (!ids.length) return;
  const db = await open();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    for (const id of ids) transaction.objectStore(STORE).delete(id);
    await done(transaction);
  } finally {
    db.close();
  }
  notify();
}

/** 이 모델명으로 보관한 사진 전체(큰 사진 포함). 대소문자는 구분하지 않는다. */
export async function getKeptPhotosForModel(modelName: string): Promise<KeptPhoto[]> {
  const key = modelName.trim().toLowerCase();
  if (!key) return [];
  const light = (await listKeptPhotos()).filter(item => item.modelName.trim().toLowerCase() === key);
  const out: KeptPhoto[] = [];
  for (const item of light) {
    const full = await getKeptPhoto(item.id);
    if (full) out.push(full);
  }
  return out.sort((a, b) => a.savedAt.localeCompare(b.savedAt));
}
