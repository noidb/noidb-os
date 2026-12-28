const DB_NAME = "laura-product-drafts";
const LEGACY_DB_NAME = ["noi", "db-product-drafts"].join("");
const STORE_NAME = "drafts";
const DB_VERSION = 1;
const MAX_DRAFTS = 200;
/** 2026-12-17 '전체 파일 저장' 순간의 화면 보관본. 임시저장과 같은 저장소를 쓰되 이름표로 구분하고, 임시저장 목록·개수 제한에는 넣지 않는다. */
const SNAPSHOT_PREFIX = "__quote_snapshot__:";
const PREVIOUS_PREFIX = "__quote_prev__:";
/** 2026-12-22 자동 임시저장이 사진 칸을 비운 채 덮어쓰기 직전의 저장본. 임시저장 목록에는 안 넣고 '이전 저장본'으로만 보여 준다. */
const BACKUP_PREFIX = "__draft_prev__:";
/** 2026-12-28 제품사진선택에 다녀오는 동안만 쓰는 보관 칸(1개). 임시저장 목록에 안 나오고, 사용자가 저장한 임시저장도 덮어쓰지 않는다. */
const PHOTO_RETURN_KEY = "__photo_return__";
const isSnapshotKey = (model: string) => model === PHOTO_RETURN_KEY || model.startsWith(SNAPSHOT_PREFIX) || model.startsWith(PREVIOUS_PREFIX) || model.startsWith(BACKUP_PREFIX);

/** 저장본 안의 사진 장수(칸·옵션 사진·5번 목록). */
export function countDraftImages(data: unknown): number {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, any>;
  const has = (value: any) => (value && typeof value === "object" && value.dataUrl ? 1 : 0);
  let n = has(d.mainWear) + has(d.allOptions) + has(d.detailCut) + has(d.wear01) + has(d.wear02);
  if (Array.isArray(d.customSlots)) n += d.customSlots.reduce((sum: number, item: any) => sum + has(item?.slot), 0);
  for (const map of [d.variantThumbs, d.optionThumbs]) {
    if (map && typeof map === "object") n += Object.values(map).reduce((sum: number, item: any) => sum + has(item), 0);
  }
  return n;
}
const lastImageCounts = new Map<string, number>();

export type ProductDraftRecord = {
  model: string;
  savedAt: number;
  data: unknown;
};

function openNamedDraftDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "model" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDraftDb() {
  return openNamedDraftDb(DB_NAME);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let legacyMigration: Promise<void> | null = null;
function migrateLegacyDraftDb() {
  if (legacyMigration) return legacyMigration;
  legacyMigration = (async () => {
    const legacy = await openNamedDraftDb(LEGACY_DB_NAME);
    const legacyRows = await requestResult(legacy.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll()) as ProductDraftRecord[];
    legacy.close();
    if (legacyRows.length) {
      const current = await openDraftDb();
      const existingKeys = await requestResult(current.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys());
      const known = new Set(existingKeys.map(String));
      const tx = current.transaction(STORE_NAME, "readwrite");
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      legacyRows.forEach(row => { if (!known.has(row.model)) tx.objectStore(STORE_NAME).put(row); });
      await done;
      current.close();
    }
    indexedDB.deleteDatabase(LEGACY_DB_NAME);
  })().catch(() => undefined);
  return legacyMigration;
}

/**
 * 2026-12-20 메모리 절약: 예전에는 getAll()로 임시저장·'저장 당시 화면'·이전 보관본(모두 사진 포함)을 한꺼번에 메모리에 올렸다.
 * 이제 이름표(키)만 먼저 읽고, 필요한 건만 한 건씩 읽는다. slim을 주면 한 건 읽을 때마다 가벼운 사본으로 바꿔 전체 사진을 쌓아 두지 않는다.
 */
async function listDraftKeys(db: IDBDatabase): Promise<string[]> {
  const keys = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys());
  return keys.map(String);
}

export async function listProductDrafts(slim?: (record: ProductDraftRecord) => ProductDraftRecord): Promise<ProductDraftRecord[]> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const out: ProductDraftRecord[] = [];
    for (const key of (await listDraftKeys(db)).filter(key => !isSnapshotKey(key))) {
      const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key)) as ProductDraftRecord | undefined;
      if (row) out.push(slim ? slim(row) : row);
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  } finally {
    db.close();
  }
}

/** 모델명 하나의 임시저장만 읽는다(대소문자·앞뒤 공백 무시). 없으면 null. */
export async function getProductDraft(model: string): Promise<ProductDraftRecord | null> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const wanted = model.trim().toLowerCase();
    const key = (await listDraftKeys(db)).filter(item => !isSnapshotKey(item)).find(item => item === model) || (await listDraftKeys(db)).filter(item => !isSnapshotKey(item)).find(item => item.trim().toLowerCase() === wanted);
    if (!key) return null;
    return (await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key)) as ProductDraftRecord | undefined) || null;
  } finally {
    db.close();
  }
}

async function backupBeforeShrink(record: ProductDraftRecord) {
  const key = record.model.trim().toLowerCase();
  const count = countDraftImages(record.data);
  let prevCount = lastImageCounts.get(key);
  lastImageCounts.set(key, count);
  try {
    const db = await openDraftDb();
    try {
      const store = () => db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME);
      let existing: ProductDraftRecord | undefined;
      {
        existing = await requestResult(store().get(record.model)) as ProductDraftRecord | undefined;
        if (prevCount === undefined) prevCount = existing ? countDraftImages(existing.data) : 0;
      }
      if (!existing) return;
      const old = await requestResult(store().get(BACKUP_PREFIX + key)) as ProductDraftRecord | undefined;
      if (old && countDraftImages(old.data) > countDraftImages(existing.data)) return;
      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
      tx.objectStore(STORE_NAME).put({ model: BACKUP_PREFIX + key, savedAt: existing.savedAt, data: existing.data });
      await done;
    } finally { db.close(); }
  } catch { /* 백업 실패가 저장을 막지 않게 한다 */ }
}

/** 덮어쓰기 직전에 보관된 '이전 저장본' 목록(모델명은 원래 이름으로 돌려준다). */
export async function listDraftBackups(slim?: (record: ProductDraftRecord) => ProductDraftRecord): Promise<ProductDraftRecord[]> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const out: ProductDraftRecord[] = [];
    for (const key of (await listDraftKeys(db)).filter(item => item.startsWith(BACKUP_PREFIX))) {
      const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key)) as ProductDraftRecord | undefined;
      if (!row) continue;
      const named = { model: key.slice(BACKUP_PREFIX.length), savedAt: row.savedAt, data: row.data };
      out.push(slim ? slim(named) : named);
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  } finally { db.close(); }
}

export async function getDraftBackup(model: string): Promise<ProductDraftRecord | null> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const key = BACKUP_PREFIX + model.trim().toLowerCase();
    const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key)) as ProductDraftRecord | undefined;
    return row ? { model, savedAt: row.savedAt, data: row.data } : null;
  } finally { db.close(); }
}

export async function saveProductDraft(record: ProductDraftRecord) {
  await migrateLegacyDraftDb();
  await backupBeforeShrink(record);
  const db = await openDraftDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const store = tx.objectStore(STORE_NAME);
  await requestResult(store.put(record));
  // 개수가 한도를 넘을 때만 오래된 것을 찾는다(저장할 때마다 모든 사진을 읽던 부분 제거).
  const draftKeys = (await requestResult(store.getAllKeys())).map(String).filter(key => !isSnapshotKey(key));
  if (draftKeys.length > MAX_DRAFTS) {
    const dated: { model: string; savedAt: number }[] = [];
    await new Promise<void>((resolve, reject) => {
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) { resolve(); return; }
        const value = cursor.value as ProductDraftRecord;
        if (!isSnapshotKey(value.model)) dated.push({ model: value.model, savedAt: value.savedAt });
        cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
    dated.sort((a, b) => b.savedAt - a.savedAt);
    for (const old of dated.slice(MAX_DRAFTS)) {
      await requestResult(store.delete(old.model));
    }
  }
  await done;
  db.close();
}

/** 제품사진선택으로 나가기 직전 화면을 보관한다(다음에 나갈 때 새것으로 바뀐다). */
export async function savePhotoReturnDraft(record: ProductDraftRecord) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    tx.objectStore(STORE_NAME).put({ model: PHOTO_RETURN_KEY, savedAt: record.savedAt, data: { model: record.model, data: record.data } });
    await done;
  } finally { db.close(); }
}

export async function getPhotoReturnDraft(): Promise<ProductDraftRecord | null> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(PHOTO_RETURN_KEY)) as ProductDraftRecord | undefined;
    const kept = row?.data as { model?: string; data?: unknown } | undefined;
    return row && kept?.model ? { model: kept.model, savedAt: row.savedAt, data: kept.data } : null;
  } finally { db.close(); }
}

export async function deleteProductDraft(model: string) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  await requestResult(tx.objectStore(STORE_NAME).delete(model));
  db.close();
}

/** 전체 파일 저장 순간의 화면을 보관한다(같은 모델을 다시 전체 파일 저장하면 새것으로 바뀐다). */
export async function saveQuoteSnapshot(record: ProductDraftRecord) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    tx.objectStore(STORE_NAME).put({ ...record, model: SNAPSHOT_PREFIX + record.model.trim().toLowerCase(), data: record.data, savedAt: record.savedAt });
    await done;
  } finally {
    db.close();
  }
}

export async function getQuoteSnapshot(model: string): Promise<ProductDraftRecord | null> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(SNAPSHOT_PREFIX + model.trim().toLowerCase())) as ProductDraftRecord | undefined;
    // 불러올 때는 원래 모델명으로 되돌려서 돌려준다. 보관 때 소문자로 맞춘 이름표만 쓰므로 모델명은 호출한 값을 쓴다.
    return row ? { model, savedAt: row.savedAt, data: row.data } : null;
  } finally {
    db.close();
  }
}

export async function deleteQuoteSnapshots(models: string[]) {
  if (!models.length) return;
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    for (const model of models) {
      tx.objectStore(STORE_NAME).delete(SNAPSHOT_PREFIX + model.trim().toLowerCase());
      tx.objectStore(STORE_NAME).delete(PREVIOUS_PREFIX + model.trim().toLowerCase());
    }
  } finally {
    db.close();
  }
}

/** 덮어쓰기 직전에, 지금 보관 중인 '저장 당시 화면'을 '이전 보관본'으로 한 번 더 남긴다(보관본이 없으면 아무것도 안 함). */
export async function archiveQuotePrevious(model: string) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const key = model.trim().toLowerCase();
    const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(SNAPSHOT_PREFIX + key)) as ProductDraftRecord | undefined;
    if (!row) return;
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    tx.objectStore(STORE_NAME).put({ model: PREVIOUS_PREFIX + key, savedAt: row.savedAt, data: row.data });
    await done;
  } finally {
    db.close();
  }
}

export async function getQuotePrevious(model: string): Promise<ProductDraftRecord | null> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const row = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(PREVIOUS_PREFIX + model.trim().toLowerCase())) as ProductDraftRecord | undefined;
    return row ? { model, savedAt: row.savedAt, data: row.data } : null;
  } finally {
    db.close();
  }
}

/** 이전 보관본이 있는 모델명(소문자) 목록. */
export async function listQuotePreviousModels(): Promise<string[]> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const keys = await requestResult(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys());
    return keys.map(String).filter(key => key.startsWith(PREVIOUS_PREFIX)).map(key => key.slice(PREVIOUS_PREFIX.length));
  } finally {
    db.close();
  }
}

/** 이전 저장본 하나 삭제(모델명은 listDraftBackups가 돌려준 이름). */
export async function deleteDraftBackup(model: string) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    tx.objectStore(STORE_NAME).delete(BACKUP_PREFIX + model.trim().toLowerCase());
    await done;
  } finally { db.close(); }
}

/** 이전 저장본 전체 삭제. */
export async function deleteAllDraftBackups() {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  try {
    const keys = (await listDraftKeys(db)).filter(key => key.startsWith(BACKUP_PREFIX));
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    keys.forEach(key => tx.objectStore(STORE_NAME).delete(key));
    await done;
  } finally { db.close(); }
}
