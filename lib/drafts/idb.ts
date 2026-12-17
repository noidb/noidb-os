const DB_NAME = "laura-product-drafts";
const LEGACY_DB_NAME = ["noi", "db-product-drafts"].join("");
const STORE_NAME = "drafts";
const DB_VERSION = 1;
const MAX_DRAFTS = 20;
/** 2026-12-17 '전체 파일 저장' 순간의 화면 보관본. 임시저장과 같은 저장소를 쓰되 이름표로 구분하고, 임시저장 목록·개수 제한에는 넣지 않는다. */
const SNAPSHOT_PREFIX = "__quote_snapshot__:";
const PREVIOUS_PREFIX = "__quote_prev__:";
const isSnapshotKey = (model: string) => model.startsWith(SNAPSHOT_PREFIX) || model.startsWith(PREVIOUS_PREFIX);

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

export async function listProductDrafts(): Promise<ProductDraftRecord[]> {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  const rows = await requestResult(tx.objectStore(STORE_NAME).getAll());
  db.close();
  return (rows as ProductDraftRecord[]).filter(row => !isSnapshotKey(row.model)).sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveProductDraft(record: ProductDraftRecord) {
  await migrateLegacyDraftDb();
  const db = await openDraftDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const store = tx.objectStore(STORE_NAME);
  await requestResult(store.put(record));
  const rows = (await requestResult(store.getAll()) as ProductDraftRecord[])
    .filter(row => !isSnapshotKey(row.model))
    .sort((a, b) => b.savedAt - a.savedAt);
  for (const old of rows.slice(MAX_DRAFTS)) {
    await requestResult(store.delete(old.model));
  }
  await done;
  db.close();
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
