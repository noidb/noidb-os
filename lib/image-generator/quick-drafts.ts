import type { QuickDetailColor, QuickDetailSection, QuickDetailStyle } from "./quick-detail";

export type QuickDraftResult = {
  dataUrl: string;
  sectionCount: number;
  width: number;
  height: number;
};

export type QuickDetailDraft = {
  id: string;
  savedAt: string;
  modelName: string;
  source: string;
  sourceName: string;
  headerUrl: string;
  headerName: string;
  footerUrl: string;
  footerName: string;
  style: QuickDetailStyle;
  /** 예전 보관 작업에는 없을 수 있다(없으면 원본 유지). */
  color?: QuickDetailColor;
  /** 2026-12-16 '옷 추가 요청'·'모델 요청' 입력칸 글. 예전 보관 작업에는 없다. */
  outfitNote?: string;
  modelNote?: string;
  poseVary?: boolean;
  originalSections: QuickDetailSection[];
  editedSections: QuickDetailSection[];
  /** 2026-12-14 '다시 편집'으로 지운 이전 AI 결과(사진 id별). 예전 보관 작업에는 없다. */
  previousEdits?: Record<string, QuickDetailSection>;
  finalSections: QuickDetailSection[];
  sectionActions: Record<string, "edit" | "original">;
  result: QuickDraftResult | null;
  scanSummary: { found: number; kept: number; excluded: number } | null;
  preview: string;
};

const DB_NAME = "noidb-quick-detail-drafts";
const STORE_NAME = "drafts";
const DB_VERSION = 1;
export const MAX_QUICK_DRAFTS = 10;
/** 2026-12-24 자동 보관은 이 id 하나('방금 작업')만 계속 덮어쓴다. */
export const LATEST_DRAFT_ID = "latest-temp";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("임시저장 공간을 열지 못했습니다."));
  });
}

function waitForTransaction(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("임시저장 중 문제가 생겼습니다."));
    transaction.onabort = () => reject(transaction.error || new Error("임시저장이 중단되었습니다."));
  });
}

/**
 * 2026-12-20 메모리 절약: 목록 화면에는 사진 데이터 없이 장수만 가진 '가벼운 사본'을 쓴다.
 * 사진 칸은 id만 남기고 dataUrl을 비운다(장수 표시용). 불러오기를 누를 때 getQuickDraft로 전체를 읽는다.
 */
export function lightQuickDraft(draft: QuickDetailDraft): QuickDetailDraft {
  const hollow = (list: QuickDetailSection[]) => list.map(item => ({ ...item, dataUrl: "" }));
  return {
    ...draft,
    source: "", preview: "", headerUrl: "", footerUrl: "",
    originalSections: hollow(draft.originalSections), editedSections: hollow(draft.editedSections),
    finalSections: [], previousEdits: undefined,
    result: draft.result ? { ...draft.result, dataUrl: "" } : null,
  };
}

/** 저장소에서 한 건씩만 읽어 가벼운 사본으로 바꾼다(전체를 한꺼번에 메모리에 올리지 않는다). */
export async function listQuickDrafts() {
  const db = await openDatabase();
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("임시저장 목록을 읽지 못했습니다."));
    });
    const out: QuickDetailDraft[] = [];
    for (const key of keys) {
      const row = await new Promise<QuickDetailDraft | undefined>((resolve, reject) => {
        const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
        request.onsuccess = () => resolve(request.result as QuickDetailDraft | undefined);
        request.onerror = () => reject(request.error || new Error("임시저장 목록을 읽지 못했습니다."));
      });
      if (row) out.push(lightQuickDraft(row));
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } finally {
    db.close();
  }
}

export async function getQuickDraft(id: string): Promise<QuickDetailDraft | null> {
  const db = await openDatabase();
  try {
    return await new Promise<QuickDetailDraft | null>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
      request.onsuccess = () => resolve((request.result as QuickDetailDraft | undefined) || null);
      request.onerror = () => reject(request.error || new Error("임시저장을 읽지 못했습니다."));
    });
  } finally {
    db.close();
  }
}

export async function deleteQuickDraft(id: string) {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    await waitForTransaction(transaction);
  } finally {
    db.close();
  }
}

/** 저장하고, 개수 제한 때문에 지운 작업 id 목록을 돌려준다. 개수가 한도 이하면 다른 작업은 읽지 않는다. */
export async function saveQuickDraft(draft: QuickDetailDraft, options: { prune?: boolean } = {}): Promise<string[]> {
  const db = await openDatabase();
  let count = 0;
  try {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.put(draft);
    const keysRequest = store.getAllKeys();
    keysRequest.onsuccess = () => { count = keysRequest.result.length; };
    await waitForTransaction(transaction);
  } finally {
    db.close();
  }
  // 2026-12-24 '방금 작업' 임시 보관은 예전 보관 작업을 지우지 않는다(prune=false).
  if (options.prune === false || count <= MAX_QUICK_DRAFTS) return [];
  const drafts = await listQuickDrafts();
  const removed = drafts.slice(MAX_QUICK_DRAFTS).map(item => item.id);
  await Promise.all(removed.map(id => deleteQuickDraft(id)));
  return removed;
}
