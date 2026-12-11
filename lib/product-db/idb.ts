const DB_NAME = "laura-product-db";
const LEGACY_DB_NAME = ["noi", "db-product-db"].join("");
const DB_VERSION = 1;
const STORE = "handles";
const ROOT_KEY = "product-db-root";

function openNamedDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB 열기 실패"));
  });
}

function openDb() {
  return openNamedDb(DB_NAME);
}

let legacyMigration: Promise<void> | null = null;
function migrateLegacyHandle() {
  if (legacyMigration) return legacyMigration;
  legacyMigration = (async () => {
    const current = await openDb();
    const currentHandle = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
      const req = current.transaction(STORE, "readonly").objectStore(STORE).get(ROOT_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
      req.onerror = () => reject(req.error);
    });
    if (!currentHandle) {
      const legacy = await openNamedDb(LEGACY_DB_NAME);
      const legacyHandle = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
        const req = legacy.transaction(STORE, "readonly").objectStore(STORE).get(ROOT_KEY);
        req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
        req.onerror = () => reject(req.error);
      });
      legacy.close();
      if (legacyHandle) {
        await new Promise<void>((resolve, reject) => {
          const tx = current.transaction(STORE, "readwrite");
          tx.objectStore(STORE).put(legacyHandle, ROOT_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
    }
    current.close();
    indexedDB.deleteDatabase(LEGACY_DB_NAME);
  })().catch(() => undefined);
  return legacyMigration;
}

export async function saveDirectoryHandle(handle: FileSystemDirectoryHandle) {
  await migrateLegacyHandle();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(handle, ROOT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("핸들 저장 실패"));
  });
  db.close();
}

export async function loadDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  await migrateLegacyHandle();
  const db = await openDb();
  const handle = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(ROOT_KEY);
    req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
    req.onerror = () => reject(req.error || new Error("핸들 불러오기 실패"));
  });
  db.close();
  return handle;
}

export async function ensureReadWritePermission(
  handle: FileSystemDirectoryHandle
): Promise<boolean> {
  const opts = { mode: "readwrite" as const };
  if ((await handle.queryPermission(opts)) === "granted") return true;
  if ((await handle.requestPermission(opts)) === "granted") return true;
  return false;
}

export function supportsDirectoryPicker() {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

// 상품등록자동저장 폴더와 따로 기억하는 폴더(예: 8번 썸네일·라벨을 넣는 "상품수정" 폴더).
const EDIT_FOLDER_KEY = "product-edit-folder";

export async function saveEditFolderHandle(handle: FileSystemDirectoryHandle) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(handle, EDIT_FOLDER_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("핸들 저장 실패"));
  });
  db.close();
}

export async function loadEditFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDb();
  const handle = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(EDIT_FOLDER_KEY);
    req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
    req.onerror = () => reject(req.error || new Error("핸들 불러오기 실패"));
  });
  db.close();
  return handle;
}

// 2026-12-08 도매꾹용 저장: ★전체제품사진 폴더(G:\내 드라이브\★전체제품사진)를 쓰기 권한으로 따로 기억한다.
// 사진 검색용 '사진 원본 폴더 연결'(읽기 전용)과는 별개라 서로 영향을 주지 않는다.
const DOMEGGOOK_ROOT_KEY = "domeggook-photo-root";

export async function saveDomeggookRoot(handle: FileSystemDirectoryHandle) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(handle, DOMEGGOOK_ROOT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("핸들 저장 실패"));
  });
  db.close();
}

export async function loadDomeggookRoot(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDb();
  const handle = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(DOMEGGOOK_ROOT_KEY);
    req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
    req.onerror = () => reject(req.error || new Error("핸들 불러오기 실패"));
  });
  db.close();
  return handle;
}

/** 상품DB(상품등록자동저장)의 상위 사진 폴더 이름. 이 폴더 바로 아래에는 카테고리 폴더를 만들면 안 된다. */
export const PHOTO_TOP_FOLDER_NAME = "★전체제품사진";
export const PRODUCT_DB_FOLDER_NAME = "상품등록자동저장";

/**
 * 2026-12-11: 상품DB 폴더를 ★전체제품사진(한 칸 위)으로 연결해 두면 카테고리 폴더(귀걸이 등)가
 * ★전체제품사진 바로 아래에 계속 새로 생겼다. 연결한 폴더 안에 상품등록자동저장이 있으면 그 폴더를 대신 쓴다.
 * 권한을 받은 뒤 불러야 한다. 바꿨으면 다음부터 바로 쓰도록 저장해 둔다.
 */
export async function resolveProductDbRoot(handle: FileSystemDirectoryHandle): Promise<FileSystemDirectoryHandle> {
  if (handle.name === PRODUCT_DB_FOLDER_NAME) return handle;
  try {
    const inner = await handle.getDirectoryHandle(PRODUCT_DB_FOLDER_NAME);
    await saveDirectoryHandle(inner).catch(() => undefined);
    return inner;
  } catch {
    return handle;
  }
}

/** 카테고리 폴더를 만들기 전에 부른다. ★전체제품사진 바로 아래에 카테고리 폴더를 만들지 않도록 막는다. */
export function assertProductDbRoot(root: FileSystemDirectoryHandle) {
  if (root.name === PHOTO_TOP_FOLDER_NAME) {
    throw new Error(`저장 폴더가 ${PHOTO_TOP_FOLDER_NAME}로 연결되어 있어 저장을 멈췄습니다. '저장 폴더 바꾸기'에서 ${PHOTO_TOP_FOLDER_NAME} 안의 ${PRODUCT_DB_FOLDER_NAME} 폴더를 골라주세요.`);
  }
}
