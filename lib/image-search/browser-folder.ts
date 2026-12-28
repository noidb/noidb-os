import { decodeTextFile, PRODUCT_INFO_FILE_NAMES } from "@/lib/product-info";
// The photo root is local to this browser. No files are uploaded or moved.
export type LocalPhoto = { id: string; name: string; file: File; matchedBy: string[] };
export type PreparedPhoto = { id: string; name: string; dataUrl: string };
export type PreparedDetail = { id: string; name: string; file: File };
const DB = "noidb-photo-folder";
/** 2026-12-19 사진검색이 멈췄을 때 어느 단계에서 멈췄는지 화면에 알리려고 단계를 기록한다. */
export let photoSearchStage = "";
export function setPhotoSearchStage(stage: string) { photoSearchStage = stage; }

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("values");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function read<T>(key: string): Promise<T | undefined> {
  const db = await database();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction("values").objectStore("values").get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

async function write(key: string, value: unknown) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("values", "readwrite");
      tx.objectStore("values").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function connectPhotoFolder() {
  if (!("showDirectoryPicker" in window)) throw new Error("사진 폴더 연결은 PC Chrome 또는 Edge에서 열어주세요.");
  const handle = await (window as any).showDirectoryPicker({ mode: "read", id: "noidb-photo-root" }) as FileSystemDirectoryHandle;
  await write("root", handle);
  return handle.name;
}

/** 권한 요청 없이(사용자 클릭 없이도) 연결 폴더를 바로 읽을 수 있는지만 확인한다. */
export async function photoFolderReady() {
  const root = await read<FileSystemDirectoryHandle>("root").catch(() => undefined);
  return Boolean(root) && await root!.queryPermission({ mode: "read" }) === "granted";
}

export async function photoFolderName() {
  return (await read<FileSystemDirectoryHandle>("root"))?.name || "";
}

async function connectedRoot() {
  setPhotoSearchStage("저장된 폴더 연결 읽기");
  const root = await read<FileSystemDirectoryHandle>("root");
  if (!root) throw new Error("먼저 ‘사진 원본 폴더 연결’을 눌러 구글드라이브 동기화 폴더를 선택해주세요.");
  if (await root.queryPermission({ mode: "read" }) !== "granted" && await root.requestPermission({ mode: "read" }) !== "granted") {
    throw new Error("사진 폴더 읽기 권한이 필요합니다. 사진 원본 폴더를 다시 연결해주세요.");
  }
  setPhotoSearchStage("연결 폴더가 있는지 확인");
  await assertFolderExists(root, "사진 원본 폴더", "사진 원본 폴더 연결");
  return root;
}

/**
 * 2026-12-17: 연결한 폴더 이름을 바꾸거나 옮기면(★전체제품사진→전체제품사진) 기억해 둔 폴더가 죽어도
 * 권한은 'granted'로 나와, 검색이 조용히 '후보 0개'를 냈다. 첫 항목을 실제로 읽어 보고 폴더가 없으면 알린다.
 * 폴더가 없을 때(NotFoundError)만 멈추고, 다른 읽기 문제는 예전처럼 그대로 진행한다.
 */
export async function assertFolderExists(handle: FileSystemDirectoryHandle, label: string, button: string) {
  try {
    await (handle as any).values().next();
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") {
      throw new Error(`연결된 ${label}(${handle.name})를 찾을 수 없습니다. 폴더 이름이 바뀌었거나 다른 곳으로 옮겨졌습니다. ‘${button}’을 눌러 폴더를 다시 선택해주세요.`);
    }
  }
}

const LEGACY_MODEL_PARENT = "_제품별";
/** 상품DB(등록 저장) 폴더 이름. 전체제품사진 안에 있다. */
const DB_FOLDER_NAME = "상품등록자동저장";

const IMAGE_FILE = /\.(jpe?g|png|webp)$/i;

async function descend(root: FileSystemDirectoryHandle, segments: string[]) {
  let dir = root;
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment);
  return dir;
}

/** 모델번호 경계 일치: we011623은 "we011623 귀걸이"와 맞고 "we0116230"과는 맞지 않는다. */
function termMatcher(terms: string[]) {
  const needles = [...new Set(terms.map(term => term.trim().toLowerCase()).filter(Boolean))];
  return (value: string) => {
    const name = value.toLowerCase();
    return needles.filter(needle => {
      let at = name.indexOf(needle);
      while (at >= 0) {
        if (!/[a-z0-9]/i.test(name[at - 1] || "") && !/\d/.test(name[at + needle.length] || "")) return true;
        at = name.indexOf(needle, at + 1);
      }
      return false;
    });
  };
}

/** 파일명과 크기가 완전히 같은 사진(중복 저장본)은 처음 것 하나만 남긴다. */
function duplicateKey(file: File) {
  return `${file.name.toLowerCase()}|${file.size}`;
}

const MAX_PHOTOS = 400;

/**
 * 2026-12-08 사진 폴더를 읽다가 목록에서 빠진 파일(읽기 실패·같은 이름+같은 크기 중복본)을 기록해 화면에 보여 준다.
 * 조용히 빠져서 "파일이 있는데 안 보이는" 문제를 찾기 위한 것이다.
 */
export type PhotoScanIssue = { id: string; reason: string };
export const photoScanIssues: PhotoScanIssue[] = [];
export function noteScanIssue(id: string, reason: string) {
  if (photoScanIssues.some(item => item.id === id)) return;
  photoScanIssues.push({ id, reason });
  if (photoScanIssues.length > 300) photoScanIssues.shift();
  console.warn(`[사진선택] ${reason}: ${id}`);
}
/** 등록 도우미로 한 번에 넘길 수 있는 선택 사진 수(옵션이 많은 상품까지 고려해 20장). */
export const MAX_SELECTED_PHOTOS = 20;
/** 다른 모델번호(예: wb011625, mn0009)가 이름에 들어간 폴더 — 맨 뒤로 보낸다. */
const OTHER_MODEL_FOLDER = /(^|[^a-z0-9])[mw][a-z]\d{3,}/i;

/** 연결표 폴더를 여는 단계. 1차 확정(이 모델) → 2차 같은 폴더 공용(착용컷 등) → 3차 같은 폴더의 다른 모델 폴더. */
/**
 * 2026-12-11 상품등록자동저장\카테고리\모델명 폴더를 이름(대소문자 무시)으로 찾는다. 카테고리 폴더 수십 개만 확인하므로 빠르다.
 * 연결한 폴더가 전체제품사진이든 그 위(내 드라이브)든 모두 처리한다.
 */
async function findDbModelDirs(root: FileSystemDirectoryHandle, modelNames: string[]): Promise<{ dir: FileSystemDirectoryHandle; id: string }[]> {
  const wanted = new Set(modelNames.map(name => name.trim().toLowerCase()).filter(Boolean));
  const result: { dir: FileSystemDirectoryHandle; id: string }[] = [];
  if (!wanted.size) return result;
  for (const segments of [[DB_FOLDER_NAME], ["전체제품사진", DB_FOLDER_NAME]]) {
    const dbDir = await descend(root, segments).catch(() => null);
    if (!dbDir) continue;
    for await (const [categoryName, category] of (dbDir as any).entries()) {
      if (category.kind !== "directory" || categoryName.startsWith(".")) continue;
      for await (const [name, entry] of (category as any).entries()) {
        if (entry.kind === "directory" && wanted.has(name.toLowerCase())) result.push({ dir: entry, id: [root.name, ...segments, categoryName, name].join("/") });
      }
    }
    if (result.length) break;
  }
  return result;
}

export type FolderTier = 1 | 2 | 3;
export const FOLDER_TIER_LABELS: Record<FolderTier, string> = {
  1: "1차 · 연결표 확정 폴더",
  2: "2차 · 같은 폴더 공용(착용컷 등)",
  3: "3차 · 같은 폴더의 다른 모델 폴더",
};

/**
 * 상품 연결표의 확정 폴더(예: G:\내 드라이브\전체제품사진\we00290)를 전체 검색 없이 바로 연다.
 * 연결한 폴더가 경로의 어느 단계인지 모르므로, 긴 경로부터 줄여가며 처음 열리는 위치를 쓴다.
 * 확정 폴더가 여러 모델을 담은 묶음 폴더(grouped)이면 tier로 나눠 연다:
 * 1차 = modelKeys와 맞는 하위 폴더, 2차 = 모델번호 없는 사진·폴더, 3차 = 다른 모델번호 하위 폴더.
 * 묶음 폴더가 아니면 1차에 폴더 전체가 들어가고 2·3차는 비어 있다.
 * existing(이미 보여준 사진)과 같은 경로·같은 파일명+크기는 다시 넣지 않는다.
 */
export async function openPhotoFolders(folderPaths: string[], modelKeys: string[] = [], tier: FolderTier = 1, existing: LocalPhoto[] = []): Promise<{ photos: LocalPhoto[]; grouped: boolean }> {
  const root = await connectedRoot();
  const matches = termMatcher(modelKeys);
  let label = FOLDER_TIER_LABELS[tier];
  const found: LocalPhoto[] = [];
  const seen = new Set(existing.map(photo => duplicateKey(photo.file)));
  const existingIds = new Set(existing.map(photo => photo.id));
  let grouped = false;
  async function add(entry: any, id: string, name: string) {
    if (existing.length + found.length >= MAX_PHOTOS || !IMAGE_FILE.test(name) || existingIds.has(id)) return;
    let file: File;
    try { file = await entry.getFile() as File; } catch { noteScanIssue(id, "파일을 읽지 못함"); return; }
    if (seen.has(duplicateKey(file))) { noteScanIssue(id, "같은 이름·같은 크기 파일이 이미 있어 제외(중복본)"); return; }
    seen.add(duplicateKey(file));
    found.push({ id, name, file, matchedBy: [label] });
  }
  async function collect(dir: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, entry] of (dir as any).entries()) {
      if (name.startsWith(".")) continue;
      if (entry.kind === "directory") await collect(entry, `${prefix}/${name}`);
      else await add(entry, `${prefix}/${name}`, name);
    }
  }
  for (const path of folderPaths) {
    const segments = path.split(/[\\/]+/).filter(segment => segment && !/^[a-z]:$/i.test(segment));
    for (let start = 0; start < segments.length; start++) {
      const rest = segments.slice(start);
      // 연결표에 옛 경로(01/_제품별/모델명)가 적혀 있어도, 폴더를 한 단계 줄여 옮긴 뒤(01/모델명) 그대로 열린다.
      let usedRest = rest;
      let dir = await descend(root, rest).catch(() => null);
      if (!dir && rest.includes(LEGACY_MODEL_PARENT)) {
        usedRest = rest.filter(segment => segment !== LEGACY_MODEL_PARENT);
        dir = await descend(root, usedRest).catch(() => null);
      }
      if (!dir) continue;
      const prefix = [root.name, ...usedRest].join("/");
      const entries: [string, any][] = [];
      for await (const pair of (dir as any).entries()) if (!pair[0].startsWith(".")) entries.push(pair);
      const isModelFolder = ([name, entry]: [string, any]) => entry.kind === "directory" && matches(name).length > 0;
      if (!entries.some(isModelFolder)) {
        if (tier === 1) await collect(dir, prefix);
      } else {
        grouped = true;
        for (const [name, entry] of entries) {
          const id = `${prefix}/${name}`;
          if (isModelFolder([name, entry])) { if (tier === 1) await collect(entry, id); }
          else if (entry.kind === "directory") {
            if (tier === (OTHER_MODEL_FOLDER.test(name) ? 3 : 2)) await collect(entry, id);
          } else if (tier === 2) await add(entry, id, name);
        }
      }
      break;
    }
  }
  // 폴더 통합 후 예전 확정 경로가 사라졌다면, 새 분류 위치의 정확한 모델 폴더만 확인한다.
  // 복합 촬영 자료는 해당 모델명이 붙은 하위 폴더가 있을 때만 연다.
  if (tier === 1 && !found.length && root.name === "전체제품사진") {
    const exactNames = new Set(modelKeys.map(key => key.trim().toLowerCase()).filter(Boolean));
    const isModelFolderName = (name: string) => [...exactNames].some(key => {
      const lower = name.toLowerCase();
      return lower.startsWith(key) && !/[a-z0-9]/.test(lower[key.length] || "");
    });
    // 2026-12-11 연결표에 옛 경로(N:\개인\전체제품사진\모델명 등)가 남아 있어도 새 구조 모델 폴더를 먼저 연다.
    for (const model of await findDbModelDirs(root, [...exactNames])) {
      label = "1차 · 이동된 모델 폴더";
      await collect(model.dir, model.id);
    }
    for (const segments of [["01"], ["01", LEGACY_MODEL_PARENT], ["02", "_복합촬영·작업자료"]]) {
      if (found.length) break;
      const parent = await descend(root, segments).catch(() => null);
      if (!parent) continue;
      for await (const [name, entry] of (parent as any).entries()) {
        if (entry.kind !== "directory") continue;
        // 2026-12-29: 01 쪽 폴더는 "mb011347 엑스연결"처럼 모델명 뒤에 설명이 붙은 이름도 그 모델 폴더로 본다.
        if (exactNames.has(name.toLowerCase()) || (segments[0] === "01" && isModelFolderName(name))) {
          label = "1차 · 이동된 모델 폴더";
          await collect(entry, [root.name, ...segments, name].join("/"));
        } else if (segments[0] === "02" && matches(name).length) {
          // 복합 촬영 폴더 안에서는 모델명이 붙은 하위 폴더만 연다.
          for await (const [childName, child] of (entry as any).entries()) {
            if (child.kind !== "directory" || !isModelFolderName(childName)) continue;
            label = "1차 · 이동된 모델 폴더";
            await collect(child, [root.name, ...segments, name, childName].join("/"));
          }
        }
      }
      if (found.length) break;
    }
  }
  return { photos: found.sort((a, b) => a.id.localeCompare(b.id, "ko")), grouped };
}

/**
 * 2026-11-04 속도 개선: 전체제품사진/01/_제품별/모델명 폴더를 이름으로 바로 열어 그 안(_통합원본_xx 등 하위 폴더 포함) 사진을 읽는다.
 * 사진 폴더 전체를 훑지 않으므로 몇 초면 끝난다. 폴더가 없으면 빈 목록을 돌려주고, 호출한 쪽이 전체 검색으로 넘어간다.
 * 연결한 폴더가 전체제품사진이든 그 위 폴더든 모두 처리한다. 대소문자(WH011195/wh011195)는 둘 다 시도한다.
 */
export async function openModelFolderDirect(modelNames: string[], existing: LocalPhoto[] = []): Promise<LocalPhoto[]> {
  const root = await connectedRoot();
  setPhotoSearchStage("모델 폴더 바로 열기");
  const names = [...new Set(modelNames.map(name => name.trim()).filter(Boolean).flatMap(name => [name, name.toUpperCase(), name.toLowerCase()]))];
  if (!names.length) return [];
  // 2026-12-10 폴더 구조: 전체제품사진/01/모델명 (예전 01/_제품별/모델명도 옮기기 전까지는 함께 찾는다)
  const baseSets: string[][] = root.name === "전체제품사진" ? [["01"], ["01", LEGACY_MODEL_PARENT]] : [["전체제품사진", "01"], ["01"], ["전체제품사진", "01", LEGACY_MODEL_PARENT], ["01", LEGACY_MODEL_PARENT]];
  const seen = new Set(existing.map(photo => duplicateKey(photo.file)));
  const existingIds = new Set(existing.map(photo => photo.id));
  const found: LocalPhoto[] = [];
  const label = "1차 · 모델명 폴더";
  async function collect(dir: FileSystemDirectoryHandle, prefix: string) {
    const entries: [string, any][] = [];
    for await (const pair of (dir as any).entries()) if (!pair[0].startsWith(".")) entries.push(pair);
    for (const [name, entry] of entries) {
      if (existing.length + found.length >= MAX_PHOTOS) return;
      const id = `${prefix}/${name}`;
      if (entry.kind === "directory") { await collect(entry, id); continue; }
      if (!IMAGE_FILE.test(name) || existingIds.has(id)) continue;
      let file: File;
      try { file = await entry.getFile() as File; } catch { noteScanIssue(id, "파일을 읽지 못함"); continue; }
      if (seen.has(duplicateKey(file))) { noteScanIssue(id, "같은 이름·같은 크기 파일이 이미 있어 제외(중복본)"); continue; }
      seen.add(duplicateKey(file));
      found.push({ id, name, file, matchedBy: [label] });
    }
  }
  // 2026-12-11 새 구조(상품등록자동저장\카테고리\모델명\{원본,수정,도매꾹})를 먼저 연다. 아직 옮기지 않은 01 사진은 그다음에 함께 보여 준다.
  for (const model of await findDbModelDirs(root, names)) await collect(model.dir, model.id);
  for (const segments of baseSets) {
    const parent = await descend(root, segments).catch(() => null);
    if (!parent) continue;
    const before = found.length;
    const opened = new Set<string>();
    for (const name of names) {
      const dir = await parent.getDirectoryHandle(name).catch(() => null);
      if (!dir || opened.has(dir.name.toLowerCase())) continue;
      opened.add(dir.name.toLowerCase());
      await collect(dir, [root.name, ...segments, dir.name].join("/"));
    }
    if (found.length > before) break;
  }
  return found.sort((a, b) => a.id.localeCompare(b.id, "ko"));
}

/** 저장해 둔 검색 결과(id = 연결 폴더 기준 경로)를 검색 없이 다시 연다. 사라진 파일은 건너뛴다. */
export async function openSavedPhotos(saved: { id: string; matchedBy: string[] }[]): Promise<LocalPhoto[]> {
  const root = await connectedRoot();
  const photos = await Promise.all(saved.map(async item => {
    const segments = item.id.split("/");
    if (segments[0] !== root.name || segments.length < 2) return null;
    try {
      const dir = await descend(root, segments.slice(1, -1));
      const file = await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
      return { id: item.id, name: file.name, file, matchedBy: item.matchedBy } as LocalPhoto;
    } catch { return null; }
  }));
  return photos.filter((photo): photo is LocalPhoto => Boolean(photo));
}

/**
 * 크게 보기용: 연결 폴더에서 원본을 지금 다시 읽어 새 사진 주소(blob URL)를 만든다.
 * 폴더를 열 때 받아 둔 파일 사본은 그 뒤 원본이 바뀌거나(구글드라이브 동기화 등) 권한이 끊기면 읽히지 않아 빈 화면이 된다.
 * 목록 작은 사진은 저장해 둔 것이라 그대로 보이므로, 크게 보기만 안 열리는 증상이 생겼다(2026-11-13).
 * 읽기까지 끝낸 뒤 만들어서, 읽기에 실패하면 null을 돌려준다.
 */
export async function reopenPhotoUrl(id: string): Promise<string | null> {
  try {
    const [photo] = await openSavedPhotos([{ id, matchedBy: [] }]);
    if (!photo) return null;
    const type = photo.file.type || (/\.png$/i.test(photo.name) ? "image/png" : /\.webp$/i.test(photo.name) ? "image/webp" : "image/jpeg");
    const blob = new Blob([await photo.file.arrayBuffer()], { type });
    return URL.createObjectURL(blob);
  } catch { return null; }
}

/** 모델별 사진 검색 결과·선택 상태. 사진 파일이 아니라 경로만 이 브라우저에 저장한다. */
/** level: 어디까지 열었는지(1~3 = 연결표 폴더 단계, 4 = 사진 폴더 전체 검색). 예전 저장본에는 없다. */
export type SavedPhotoSearch = { hits: { id: string; matchedBy: string[] }[]; selectedIds: string[]; analysisId: string; savedAt: string; level?: number; grouped?: boolean; hasFolders?: boolean; hiddenIds?: string[]; detailIds?: string[]; visualGroups?: Record<string, string>; photoDecisions?: Record<string, { kind: "product" | "wear" | "exclude"; reason: string }> };

export async function savePhotoSearch(model: string, state: SavedPhotoSearch) {
  await write(`search-v2:${model}`, state);
}

/**
 * 목록용 작은 사진(약 200px) 기억. 사진 폴더 읽기가 느려서, 한 번 만든 작은 사진을 이 브라우저에 저장해
 * 두 번째부터는 파일을 읽지 않고 바로 보여준다. 키 = 경로 + 크기 + 수정 시각이라 사진이 바뀌면 새로 만든다.
 * 목록 표시용일 뿐이고, 크게 보기·다운로드·등록 준비는 항상 원본 파일을 쓴다.
 */
const THUMB_DB = "noidb-photo-thumbnails";

function thumbnailKey(id: string, file: File) {
  return `${id}|${file.size}|${file.lastModified}`;
}

async function thumbnailDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(THUMB_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("thumbs");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadSavedThumbnail(id: string, file: File): Promise<Blob | undefined> {
  const db = await thumbnailDatabase();
  try {
    return await new Promise<Blob | undefined>((resolve, reject) => {
      const request = db.transaction("thumbs").objectStore("thumbs").get(thumbnailKey(id, file));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function saveThumbnail(id: string, file: File, thumbnail: Blob) {
  const db = await thumbnailDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("thumbs", "readwrite");
      tx.objectStore("thumbs").put(thumbnail, thumbnailKey(id, file));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

/** 검색 초기화: 이 모델의 저장된 검색 결과·선택을 지운다(사진 파일은 건드리지 않는다). */
export async function clearPhotoSearch(model: string) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("values", "readwrite");
      tx.objectStore("values").delete(`search-v2:${model}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

/**
 * 2026-12-14 사진선택 '등록 준비'로 실제 가져온 사진 경로 기록(가장 정확한 원본 위치).
 * 기록: prepared(마지막 등록 준비 사진), prepared-detail(상세페이지), search-v2:모델명(선택한 사진).
 * 모델명이 같거나, 성별 글자·숫자가 같은 예전 모델명(wg011335 ↔ wm011335)이면 이 모델 기록으로 본다.
 */
export async function recordedPhotoPaths(models: string[]): Promise<string[]> {
  const parts = (value: string) => value.trim().toLowerCase().match(/^([a-z])[a-z](\d{4,})$/);
  const wanted = models.map(model => model.trim().toLowerCase()).filter(Boolean);
  const same = (value: string | undefined) => {
    const lower = String(value || "").trim().toLowerCase();
    if (!lower) return false;
    if (wanted.includes(lower)) return true;
    const have = parts(lower);
    return Boolean(have) && wanted.some(model => {
      const want = parts(model);
      if (!want) return false;
      if (want[2] === have![2]) return true;
      // 2026-12-22 남녀공용(un)은 저장 때 숫자가 줄어(mb25041107 → un041107) 모델명이 바뀐다: 짧은 쪽 숫자(6자리 이상)가 긴 쪽 숫자의 끝과 같으면 같은 모델로 본다.
      const [short, long] = want[2].length <= have![2].length ? [want[2], have![2]] : [have![2], want[2]];
      return short.length >= 6 && long.endsWith(short);
    });
  };
  const paths = new Set<string>();
  const prepared = await read<{ model: string; photos: PreparedPhoto[] }>("prepared").catch(() => undefined);
  if (prepared && same(prepared.model)) for (const photo of prepared.photos || []) if (photo.id) paths.add(photo.id);
  const detail = await read<{ model: string; detail: PreparedDetail | null }>("prepared-detail").catch(() => undefined);
  if (detail?.detail?.id && same(detail.model)) paths.add(detail.detail.id);
  const db = await database();
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = db.transaction("values").objectStore("values").getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const key of keys) {
      if (typeof key !== "string" || !key.startsWith("search-v2:") || !same(key.slice("search-v2:".length))) continue;
      const saved = await new Promise<SavedPhotoSearch | undefined>((resolve, reject) => {
        const request = db.transaction("values").objectStore("values").get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const id of [...(saved?.selectedIds || []), saved?.analysisId || ""]) if (id) paths.add(id);
    }
  } catch { /* 기록을 못 읽으면 이름으로만 찾는다 */ } finally { db.close(); }
  return [...paths];
}

export async function loadPhotoSearch(model: string) {
  return read<SavedPhotoSearch>(`search-v2:${model}`);
}

/** 제품 폴더 안의 작업 단계 폴더(1000·보정·원본·상세페이지 등). 이름에 모델번호가 없다. */
const WORK_STAGE_FOLDER = /^(1000(x1000|px)?|보정|보정원본|원본|상세|상세페이지|evoto.*)$/i;
const SAME_MODEL_PARENT_LABEL = "같은 모델번호 상위 폴더";

/**
 * 사진 폴더 전체 검색용 경로 목록. 구글드라이브 폴더를 한 칸씩 열어 보며 찾으면 폴더가 수천 개라 매번 오래 걸린다.
 * 폴더를 한 번 훑어(8개씩 동시에) 사진 경로만 이 브라우저에 저장해 두고, 검색은 저장된 목록에서 한다.
 * 24시간이 지났거나 "다시 검색"을 누르면 새로 훑는다. 사진을 못 찾았는데 목록이 10분 넘게 묵었으면 한 번 새로 훑고 다시 찾는다.
 */
const INDEX_KEY = "tree-index-v1";
const INDEX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const INDEX_WAIT_MS = 20 * 1000;
function waitOrNull<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
  });
}
const INDEX_RETRY_AGE_MS = 10 * 60 * 1000;
type TreeIndex = { rootName: string; builtAt: number; files: string[] };
let memoryIndex: TreeIndex | null = null;
let indexBuilding: Promise<TreeIndex> | null = null;

async function buildTreeIndex(root: FileSystemDirectoryHandle): Promise<TreeIndex> {
  const files: string[] = [];
  const queue: { handle: FileSystemDirectoryHandle; id: string }[] = [{ handle: root, id: root.name }];
  let active = 0;
  await new Promise<void>((resolve, reject) => {
    const pump = () => {
      while (active < 8 && queue.length) {
        const { handle, id } = queue.shift()!;
        active += 1;
        (async () => {
          for await (const [name, entry] of (handle as any).entries()) {
            if (name.startsWith(".")) continue;
            const child = `${id}/${name}`;
            if (entry.kind === "directory") { queue.push({ handle: entry, id: child }); pump(); }
            else if (IMAGE_FILE.test(name)) files.push(child);
          }
        })().then(() => { active -= 1; pump(); }, reject);
      }
      if (!queue.length && active === 0) resolve();
    };
    pump();
  });
  return { rootName: root.name, builtAt: Date.now(), files };
}

function rebuildTreeIndex(root: FileSystemDirectoryHandle): Promise<TreeIndex> {
  indexBuilding ||= buildTreeIndex(root)
    .then(async built => { memoryIndex = built; await write(INDEX_KEY, built).catch(() => {}); return built; })
    .finally(() => { indexBuilding = null; });
  return indexBuilding;
}

/**
 * 2026-10-20 속도 개선: 저장된 목록이 있으면 오래됐어도 바로 쓰고, 24시간이 지났으면 뒤에서 새로 훑는다
 * (예전에는 하루에 한 번·사진을 못 찾을 때마다 사진 폴더 전체를 다 훑을 때까지 기다려 몇 분씩 걸렸다).
 * 목록이 아예 없을 때(처음 한 번)와 "다시 검색"만 끝까지 기다린다.
 */
async function treeIndex(root: FileSystemDirectoryHandle, refresh: boolean): Promise<TreeIndex> {
  if (refresh) return rebuildTreeIndex(root);
  const usable = (index: TreeIndex | null | undefined): index is TreeIndex => Boolean(index) && index!.rootName === root.name;
  let index: TreeIndex | undefined = usable(memoryIndex) ? memoryIndex : undefined;
  if (!index) {
    const saved = await read<TreeIndex>(INDEX_KEY).catch(() => undefined);
    if (usable(saved)) { memoryIndex = saved; index = saved; }
  }
  if (!index) return rebuildTreeIndex(root);
  if (Date.now() - index.builtAt > INDEX_MAX_AGE_MS) void rebuildTreeIndex(root).catch(() => {});
  return index;
}

/**
 * 저장된 목록에서 못 찾았을 때: 전체를 다시 훑지 않고 위 3단계(예: 전체제품사진/01/_제품별/모델폴더)까지만
 * 이름을 보고, 모델명·SKU가 붙은 새 폴더가 있으면 그 폴더 사진만 경로 목록에 더한다.
 */
async function quickScanNewFolders(root: FileSystemDirectoryHandle, index: TreeIndex, searchTerms: string[]): Promise<boolean> {
  const matches = termMatcher(searchTerms);
  const known = new Set(index.files);
  const added: string[] = [];
  async function collect(dir: FileSystemDirectoryHandle, id: string) {
    for await (const [name, entry] of (dir as any).entries()) {
      if (name.startsWith(".")) continue;
      const child = `${id}/${name}`;
      if (entry.kind === "directory") await collect(entry, child);
      else if (IMAGE_FILE.test(name) && !known.has(child)) { known.add(child); added.push(child); }
    }
  }
  let level: { handle: FileSystemDirectoryHandle; id: string }[] = [{ handle: root, id: root.name }];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next: { handle: FileSystemDirectoryHandle; id: string }[] = [];
    for (let at = 0; at < level.length; at += 8) {
      await Promise.all(level.slice(at, at + 8).map(async ({ handle, id }) => {
        for await (const [name, entry] of (handle as any).entries()) {
          if (name.startsWith(".")) continue;
          const child = `${id}/${name}`;
          if (entry.kind !== "directory") { if (IMAGE_FILE.test(name) && matches(name).length && !known.has(child)) { known.add(child); added.push(child); } continue; }
          if (matches(name).length) await collect(entry, child);
          else if (depth < 2) next.push({ handle: entry, id: child });
        }
      }).map(task => task.catch(() => {})));
    }
    level = next;
  }
  if (!added.length) return false;
  index.files = [...index.files, ...added];
  memoryIndex = index;
  await write(INDEX_KEY, index).catch(() => {});
  return true;
}

/**
 * 2026-11-13 작업대기 폴더(전체제품사진/03/_모음·분류자료/신상작업/2.작업대기/기존상품 수정/모델 폴더)는
 * 위쪽 3단계 확인(quickScanNewFolders)으로는 닿지 않는 깊이다. 이 위치만 바로 열어 폴더 이름에 모델명이 들어간
 * 폴더(예: "wn00321 wn00322 코인 세트")의 사진을 경로 목록에 더한다. 폴더 두 곳(2.작업대기, 그 아래 한 단계)만 열어서 빠르다.
 */
const WORK_WAITING_SEGMENTS = ["03", "_모음·분류자료", "신상작업", "2.작업대기"];
async function quickScanWorkFolders(root: FileSystemDirectoryHandle, index: TreeIndex, searchTerms: string[]): Promise<boolean> {
  const matches = termMatcher(searchTerms);
  const known = new Set(index.files);
  const added: string[] = [];
  async function collect(dir: FileSystemDirectoryHandle, id: string) {
    for await (const [name, entry] of (dir as any).entries()) {
      if (name.startsWith(".")) continue;
      const child = `${id}/${name}`;
      if (entry.kind === "directory") await collect(entry, child);
      else if (IMAGE_FILE.test(name) && !known.has(child)) { known.add(child); added.push(child); }
    }
  }
  const subfolders = async (dir: FileSystemDirectoryHandle) => {
    const list: [string, FileSystemDirectoryHandle][] = [];
    for await (const [name, entry] of (dir as any).entries() as AsyncIterable<[string, any]>) {
      if (entry.kind === "directory" && !name.startsWith(".")) list.push([name, entry]);
    }
    return list;
  };
  // 연결한 폴더가 전체제품사진이든 그 위 폴더(내 드라이브)든 모두 처리한다.
  const baseSets: string[][] = [WORK_WAITING_SEGMENTS, ["전체제품사진", ...WORK_WAITING_SEGMENTS]];
  for (const segments of baseSets) {
    const base = await descend(root, segments).catch(() => null);
    if (!base) continue;
    const baseId = [root.name, ...segments].join("/");
    for (const [name, entry] of await subfolders(base)) {
      const id = `${baseId}/${name}`;
      if (matches(name).length) { await collect(entry, id); continue; }
      for (const [child, childEntry] of await subfolders(entry).catch(() => [] as [string, FileSystemDirectoryHandle][])) {
        if (matches(child).length) await collect(childEntry, `${id}/${child}`);
      }
    }
    break;
  }
  if (!added.length) return false;
  index.files = [...index.files, ...added];
  memoryIndex = index;
  await write(INDEX_KEY, index).catch(() => {});
  return true;
}

/** 저장된 경로 목록에서 찾는다. 폴더 이름 상속·작업 단계 폴더 규칙은 예전 폴더 직접 탐색과 같다. */
async function searchTreeIndex(root: FileSystemDirectoryHandle, index: TreeIndex, searchTerms: string[], existing: LocalPhoto[]): Promise<LocalPhoto[]> {
  // Model name remains the primary term; SKU IDs are additional historical/current aliases.
  const matchingTerms = termMatcher(searchTerms);
  // 모델번호 숫자 부분(wd011917 → 011917). 접두어가 다른 모델이 같은 번호를 쓰는 경우가 많아(we011792/wr011792 등)
  // 숫자만으로는 검색하지 않고, 이 모델 사진이 실제로 들어 있는 상위 폴더를 확인할 때만 쓴다.
  const modelNumbers = new Set(searchTerms.map(term => term.trim().match(/^[a-z]{2,3}(\d{4,})$/i)?.[1]).filter(Boolean));
  const sameModelNumber = (name: string) => (name.match(/[a-z]{2,3}\d{4,}/gi) || [])
    .some(code => modelNumbers.has(code.match(/\d+$/)![0]));
  const ids = new Set(existing.map(photo => photo.id));
  const seen = new Set(existing.map(photo => duplicateKey(photo.file)));

  const nameMatches = new Map<string, string[]>();
  const ownMatches = (name: string) => {
    let value = nameMatches.get(name);
    if (!value) { value = matchingTerms(name); nameMatches.set(name, value); }
    return value;
  };
  type Ancestor = { name: string; id: string };
  type DirState = { matched: string[]; ancestors: Ancestor[] };
  const dirStates = new Map<string, DirState>([[root.name, { matched: ownMatches(root.name), ancestors: [{ name: root.name, id: root.name }] }]]);
  const stateFor = (dirId: string): DirState => {
    const cached = dirStates.get(dirId);
    if (cached) return cached;
    const cut = dirId.lastIndexOf("/");
    const parent = stateFor(dirId.slice(0, cut));
    const name = dirId.slice(cut + 1);
    const own = ownMatches(name);
    // 여러 모델을 담은 묶음 폴더 안의 다른 모델 폴더(wr011231 반지, wa011143 체인 등)는 묶음 폴더 이름의 일치를 물려받지 않는다.
    const otherModelFolder = OTHER_MODEL_FOLDER.test(name) && !own.length;
    const state = { matched: [...new Set([...(otherModelFolder ? [] : parent.matched), ...own])], ancestors: [...parent.ancestors, { name, id: dirId }] };
    dirStates.set(dirId, state);
    return state;
  };

  const direct: { id: string; matchedBy: string[] }[] = [];
  const parentIds = new Set<string>();
  for (const id of index.files) {
    if (ids.has(id)) continue;
    const cut = id.lastIndexOf("/");
    const state = stateFor(id.slice(0, cut));
    const matchedBy = [...new Set([...state.matched, ...ownMatches(id.slice(cut + 1))])];
    if (!matchedBy.length) continue;
    direct.push({ id, matchedBy });
    // 예: ws011917 실버별똑딱핀/1000/wd011917.0.jpg — 작업 단계 폴더를 거슬러 올라간 제품 폴더가
    // 같은 모델번호를 달고 있으면, 그 폴더의 보정·원본·상세페이지 사진도 함께 연다.
    const { ancestors } = state;
    let at = ancestors.length - 1;
    while (at > 0 && WORK_STAGE_FOLDER.test(ancestors[at].name)) at -= 1;
    if (at > 0 && at < ancestors.length - 1 && sameModelNumber(ancestors[at].name)) parentIds.add(ancestors[at].id);
  }
  const directIds = new Set(direct.map(item => item.id));
  const candidates = [...direct];
  for (const parentId of parentIds) {
    const prefix = `${parentId}/`;
    for (const id of index.files) if (id.startsWith(prefix) && !ids.has(id) && !directIds.has(id)) candidates.push({ id, matchedBy: [SAME_MODEL_PARENT_LABEL] });
  }

  // 2026-12-08 사진 400장 한도에 걸려 뒤쪽 파일이 잘리지 않게, 상세페이지로 보이는 이름("모델명.jpg"·"_end"·"상세")을 먼저 연다.
  const wantedNames = new Set(searchTerms.map(term => term.trim().toLowerCase()).filter(Boolean));
  const detailFirst = (id: string) => {
    const base = (id.split("/").pop() || "").replace(/\.[^.]+$/, "").toLowerCase();
    return wantedNames.has(base) || /상세|detail/.test(base) || /(^|[_\-\s])end$/.test(base) ? 0 : 1;
  };

  // 후보 경로를 실제 파일로 연다(8개씩 동시에). 사라진 파일은 건너뛰고, 이름·크기가 같은 중복 저장본은 하나만 남긴다.
  const found: LocalPhoto[] = [];
  // 같은 폴더를 매번 맨 위에서부터 다시 찾아 들어가지 않게 폴더 핸들을 기억한다.
  const dirCache = new Map<string, Promise<FileSystemDirectoryHandle>>();
  const dirFor = (segments: string[]): Promise<FileSystemDirectoryHandle> => {
    if (!segments.length) return Promise.resolve(root);
    const key = segments.join("/");
    let cached = dirCache.get(key);
    if (!cached) {
      cached = dirFor(segments.slice(0, -1)).then(parent => parent.getDirectoryHandle(segments[segments.length - 1]));
      dirCache.set(key, cached);
    }
    return cached;
  };
  // 2026-12-08 저장된 경로 목록(최대 하루 묵음)에 아직 없는 새 파일을 놓치지 않게, 사진이 잡힌 폴더는 지금 실제로 한 번 더 열어 본다.
  const liveKnown = new Set(candidates.map(item => item.id));
  for (const dirId of [...new Set(direct.map(item => item.id.slice(0, item.id.lastIndexOf("/"))))].slice(0, 60)) {
    try {
      const handle = await dirFor(dirId.split("/").slice(1));
      for await (const [name, entry] of (handle as any).entries()) {
        if (entry.kind !== "file" || name.startsWith(".") || !IMAGE_FILE.test(name)) continue;
        const id = `${dirId}/${name}`;
        if (ids.has(id) || liveKnown.has(id)) continue;
        liveKnown.add(id);
        candidates.push({ id, matchedBy: stateFor(dirId).matched });
        index.files.push(id);
      }
    } catch { /* 폴더를 못 열면 저장된 목록만 쓴다 */ }
  }
  candidates.sort((a, b) => detailFirst(a.id) - detailFirst(b.id));
  const missing: string[] = [];
  for (let at = 0; at < candidates.length && existing.length + found.length < MAX_PHOTOS; at += 16) {
    const opened = await Promise.all(candidates.slice(at, at + 16).map(async candidate => {
      try {
        const segments = candidate.id.split("/");
        const dir = await dirFor(segments.slice(1, -1));
        const file = await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
        return { id: candidate.id, name: file.name, file, matchedBy: candidate.matchedBy } as LocalPhoto;
      } catch (e) {
        // 2026-12-14 NotFoundError = 저장된 경로 목록이 묵어서(폴더 이동·이름 변경) 그 자리에 파일이 없는 것. 진짜 읽기 실패와 나눠 표시한다.
        if (e instanceof DOMException && (e.name === "NotFoundError" || e.name === "TypeMismatchError")) missing.push(candidate.id);
        else noteScanIssue(candidate.id, "파일을 읽지 못함(구글드라이브에서 내려받지 못했을 수 있음)");
        return null;
      }
    }));
    for (const photo of opened) {
      if (!photo || existing.length + found.length >= MAX_PHOTOS) continue;
      const key = duplicateKey(photo.file);
      if (seen.has(key)) { noteScanIssue(photo.id, "같은 이름·같은 크기 파일이 이미 있어 제외(중복본)"); continue; }
      seen.add(key);
      found.push(photo);
    }
  }
  if (missing.length) {
    // 사라진 경로는 목록에서 지워 다음 검색부터 다시 안 걸리게 한다.
    const gone = new Set(missing);
    index.files = index.files.filter(id => !gone.has(id));
    lastMissingPaths = missing;
    await write(INDEX_KEY, index).catch(() => {});
  }
  return found;
}

/** 2026-12-14 마지막 검색에서 '예전 경로라 파일이 없던' 경로(폴더가 옮겨졌거나 이름이 바뀜). */
let lastMissingPaths: string[] = [];

/** 2026-12-14 상품명으로 찾을 때 비교용: 확장자·'6컬러' 같은 꼬리·띄어쓰기·기호를 뺀다. */
function productNameKey(value: string) {
  return value.toLowerCase().replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\d+\s*(컬러|색|종|개입|개)/g, "").replace(/[^0-9a-z가-힣]/g, "");
}
/** 사진 파일 바로 위의 작업 단계 폴더(output·원본·1000 등)를 건너뛴 제품 폴더 이름. */
const PRODUCT_SUBFOLDER = /^(output|수정|도매꾹|썸네일|thumb.*)$/i;
export const PRODUCT_NAME_MATCH_LABEL = "상품명 일치 폴더";

/**
 * 2026-12-14 모델명이 사진 폴더 이름과 전혀 다른 상품(예: Wing 모델명 m2019121 ↔ 사진 폴더 01/_제품별/wg00413) 찾기.
 * 파일·폴더 이름이 상품명과 같으면(띄어쓰기·하이픈·'6컬러' 무시, 8글자 이상) 그 제품 폴더의 사진을 모두 연다.
 * 예: 상품명 '뽀글이 부드러운 양털목도리 양쪽매듭 6컬러' ↔ wg00413/뽀글이-부드러운-양털목도리-양쪽매듭.jpg
 */
async function searchByProductName(root: FileSystemDirectoryHandle, index: TreeIndex, productNames: string[], existing: LocalPhoto[]): Promise<LocalPhoto[]> {
  const keys = [...new Set(productNames.map(productNameKey).filter(key => key.length >= 8))];
  if (!keys.length) return [];
  const matches = (name: string) => {
    // 폴더 이름 앞의 모델번호(wg00413 …)는 빼고 비교한다.
    const key = productNameKey(name.replace(/^([a-z]{1,4}\d{3,}\s*)+/i, ""));
    return key.length >= 8 && keys.some(wanted => wanted.includes(key) || key.includes(wanted));
  };
  const folders = new Set<string>();
  for (const id of index.files) {
    const segments = id.split("/");
    // 루트 바로 아래(예: 01) 같은 큰 폴더는 통째로 열지 않는다 — 최소 2단계 아래 폴더만.
    const folderAt = segments.slice(2, -1).findIndex(matches);
    if (folderAt >= 0) { folders.add(segments.slice(0, folderAt + 3).join("/")); continue; }
    if (!matches(segments[segments.length - 1])) continue;
    let end = segments.length - 1;
    while (end > 3 && (WORK_STAGE_FOLDER.test(segments[end - 1]) || PRODUCT_SUBFOLDER.test(segments[end - 1]))) end -= 1;
    if (end > 2) folders.add(segments.slice(0, end).join("/"));
  }
  if (!folders.size || folders.size > 5) return [];
  const terms = [...folders].map(folder => folder.slice(folder.lastIndexOf("/") + 1));
  const photos = await searchTreeIndex(root, index, terms, existing);
  return photos
    .filter(photo => [...folders].some(folder => photo.id.startsWith(`${folder}/`)))
    .map(photo => ({ ...photo, matchedBy: [...new Set([PRODUCT_NAME_MATCH_LABEL, ...photo.matchedBy])] }));
}

/**
 * refresh = true(다시 검색)이면 저장된 경로 목록을 쓰지 않고 폴더를 새로 훑는다.
 * productNames: 모델명으로 사진을 못 찾았을 때 상품명과 같은 이름의 파일·폴더를 찾는다(2026-12-14).
 */
export async function searchPhotoFolder(searchTerms: string[], existing: LocalPhoto[] = [], refresh = false, productNames: string[] = []): Promise<LocalPhoto[]> {
  const root = await connectedRoot();
  if (!searchTerms.some(term => term.trim())) return [];
  // 2026-12-19 전체 폴더 목록 만들기가 구글드라이브에서 몇 분 걸리거나 멈추면 검색이 끝없이 기다렸다.
  // INDEX_WAIT_MS 안에 안 끝나면 모델 폴더만 바로 열어 보여 주고, 목록 만들기는 뒤에서 계속한다.
  setPhotoSearchStage("전체 폴더 목록 준비");
  const quick = await waitOrNull(treeIndex(root, refresh), INDEX_WAIT_MS);
  if (!quick) {
    const direct = await openModelFolderDirect(searchTerms.filter(term => term.trim()), existing).catch(() => []);
    if (direct.length) return direct;
    throw new Error("사진 폴더 전체 목록을 만드는 중입니다(구글드라이브가 느려 몇 분 걸릴 수 있어요). 잠시 뒤 '다시 검색'을 눌러 주세요. 만드는 동안에도 화면은 그대로 쓸 수 있습니다.");
  }
  let index = quick;
  setPhotoSearchStage("목록에서 사진 찾기");
  lastMissingPaths = [];
  let found = await searchTreeIndex(root, index, searchTerms, existing);
  // 2026-12-14 저장된 경로 목록이 묵어 이 모델 사진 경로가 여럿 사라졌으면(폴더 이동·이름 변경) 목록을 지금 새로 만들고 한 번 더 찾는다.
  // 예: wg011335 사진 172개가 '파일을 읽지 못함'으로 보였던 것은 옮기기 전 경로(_제품별/wg011335 원형 진주고리 등)였다.
  if (lastMissingPaths.length && !refresh) {
    const stale = lastMissingPaths;
    if (stale.length >= 5 || !found.length) {
      const rebuilt = await waitOrNull(rebuildTreeIndex(root), INDEX_WAIT_MS);
      if (rebuilt) {
        index = rebuilt;
        lastMissingPaths = [];
        found = await searchTreeIndex(root, index, searchTerms, existing);
      } else {
        lastMissingPaths = [];
        const direct = await openModelFolderDirect(searchTerms.filter(term => term.trim()), existing).catch(() => []);
        found = [...found, ...direct];
      }
    } else {
      void rebuildTreeIndex(root).catch(() => {});
    }
    const gone = new Set(stale);
    for (let at = photoScanIssues.length - 1; at >= 0; at--) if (gone.has(photoScanIssues[at].id)) photoScanIssues.splice(at, 1);
  }
  for (const id of lastMissingPaths.slice(0, 50)) noteScanIssue(id, "예전 위치에 파일 없음(폴더가 옮겨졌거나 이름이 바뀜 · 다음 검색부터 빠짐)");
  // 2026-11-13 SKU ID로 된 옛 사진만 잡히고 모델명 폴더(예: "wn00321 wn00322 코인 세트")는 목록에 없을 수 있다.
  // 사진이 하나라도 잡혔다고 새 폴더 확인을 건너뛰지 않고, 모델명(첫 검색어)으로 찾은 사진이 없으면 확인한다.
  const primary = searchTerms[0]?.trim().toLowerCase() || "";
  const modelFound = found.some(photo => photo.matchedBy.includes(primary));
  // 작업대기 폴더는 폴더 두 곳만 열어 빠르므로 목록 나이와 상관없이 확인한다.
  if (!modelFound && !refresh && await quickScanWorkFolders(root, index, searchTerms).catch(() => false)) {
    found = await searchTreeIndex(root, index, searchTerms, existing);
  }
  if ((!found.length || !found.some(photo => photo.matchedBy.includes(primary))) && !refresh && Date.now() - index.builtAt > INDEX_RETRY_AGE_MS) {
    // 그 사이 새로 동기화된 사진일 수 있다 → 전체를 다시 훑지 않고 위쪽 폴더 이름만 빠르게 확인한다.
    if (await quickScanNewFolders(root, index, searchTerms).catch(() => false)) found = await searchTreeIndex(root, index, searchTerms, existing);
  }
  // 2026-12-14 모델명·SKU ID로 이 모델 사진을 하나도 못 찾았으면 상품명과 같은 이름의 파일·폴더로 한 번 더 찾는다.
  if (productNames.length && !found.some(photo => photo.matchedBy.includes(primary))) {
    const known = [...existing, ...found];
    const byName = await searchByProductName(root, index, productNames, known).catch(() => []);
    found = [...found, ...byName];
  }
  return found.sort((a, b) => a.id.localeCompare(b.id, "ko"));
}

/** analysisId 사진을 맨 앞에 둔다 — 등록도우미는 첫 장을 AI 분석용으로, 전체를 업로드 풀로 쓴다. */
function readDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * 2026-12-21 목록에서 받아 둔 파일 사본은 원본 이동·이름 변경·동기화 뒤 NotFound로 읽히지 않는다.
 * 읽기에 실패하면 저장된 경로로 파일을 지금 다시 열어 보고, 그래도 없으면 그 사진만 건너뛰고 이름을 알려준다.
 * 돌려주는 값 = 건너뛴 사진 이름 목록.
 */
/** 구글드라이브에서 내려받는 중인 파일은 끝없이 기다릴 수 있어 시간 제한을 둔다(2026-12-28). */
export const PREPARE_WAIT_MS = 90_000;
export class PrepareTimeoutError extends Error {}
export function withPrepareTimeout<T>(task: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PrepareTimeoutError(`${what}을(를) ${PREPARE_WAIT_MS / 1000}초 안에 읽지 못했습니다. 이 PC의 구글드라이브가 켜져 있고 파일이 내려받아지는지 확인한 뒤 다시 눌러주세요.`)), PREPARE_WAIT_MS);
    task.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

export async function savePreparedPhotos(model: string, photos: LocalPhoto[], analysisId = "", onProgress?: (done: number, total: number) => void): Promise<string[]> {
  const ordered = [...photos.filter(photo => photo.id === analysisId), ...photos.filter(photo => photo.id !== analysisId)].slice(0, MAX_SELECTED_PHOTOS);
  const skipped: string[] = [];
  let done = 0;
  onProgress?.(done, ordered.length);
  const readOne = async (photo: LocalPhoto) => {
    try { return { id: photo.id, name: photo.name, dataUrl: await readDataUrl(photo.file) }; } catch { /* 아래에서 다시 연다 */ }
    try {
      const [fresh] = await openSavedPhotos([{ id: photo.id, matchedBy: photo.matchedBy }]);
      if (fresh) return { id: photo.id, name: fresh.name, dataUrl: await readDataUrl(fresh.file) };
    } catch { /* 건너뜀 */ }
    skipped.push(photo.id.split("/").slice(-2).join("/"));
    return null;
  };
  const settled = await Promise.all(ordered.map(async photo => {
    const result = await withPrepareTimeout(readOne(photo), `사진 '${photo.id.split("/").slice(-2).join("/")}'`);
    onProgress?.(++done, ordered.length);
    return result;
  }));
  const result = settled.filter((item): item is PreparedPhoto => Boolean(item));
  if (ordered.length && !result.length) throw new Error(`선택한 사진 파일을 모두 찾지 못했습니다(원본이 옮겨졌거나 이름이 바뀜): ${skipped.slice(0, 5).join(", ")}`);
  await write("prepared", { model, photos: result });
  return skipped;
}

/** 마지막으로 '등록 준비'한 모델과 사진(3D·세트 맡기기 화면의 목록용). */
export async function loadLastPreparedPhotos(): Promise<{ model: string; photos: PreparedPhoto[] } | null> {
  return (await read<{ model: string; photos: PreparedPhoto[] }>("prepared")) || null;
}

export async function loadPreparedPhotos(model: string): Promise<PreparedPhoto[]> {
  const saved = await read<{ model: string; photos: PreparedPhoto[] }>("prepared");
  return saved?.model === model ? saved.photos : [];
}

/** 돌려주는 값 = 상세페이지 파일을 못 찾아 건너뛴 경우 그 이름(아니면 빈 문자열). */
export async function savePreparedDetail(model: string, detail?: LocalPhoto): Promise<string> {
  if (!detail) { await write("prepared-detail", { model, detail: null }); return ""; }
  try {
    await write("prepared-detail", { model, detail: { id: detail.id, name: detail.name, file: detail.file } });
    return "";
  } catch { /* 파일 사본이 낡았을 수 있어 아래에서 다시 연다 */ }
  try {
    const [fresh] = await openSavedPhotos([{ id: detail.id, matchedBy: detail.matchedBy }]);
    if (fresh) { await write("prepared-detail", { model, detail: { id: fresh.id, name: fresh.name, file: fresh.file } }); return ""; }
  } catch { /* 건너뜀 */ }
  await write("prepared-detail", { model, detail: null });
  return detail.id.split("/").slice(-2).join("/");
}

export async function loadPreparedDetail(model: string): Promise<PreparedDetail | null> {
  const saved = await read<{ model: string; detail: PreparedDetail | null }>("prepared-detail");
  return saved?.model === model ? saved.detail : null;
}

/**
 * 2026-10-23 사진선택에서 불필요한 사진을 구글드라이브 동기화 폴더에서 바로 삭제한다(사용자 선택: 삭제대기 폴더 없이 바로 삭제).
 * 동기화 폴더에서 지운 파일은 구글드라이브에서도 지워진다. 윈도우 휴지통에는 남지 않는다.
 * 사진 폴더는 원래 읽기 전용으로 연결돼 있어, 처음 삭제할 때 한 번 '수정 허용'을 받아야 한다
 * — 그래서 이 함수는 반드시 버튼 클릭 직후(확인창 띄우기 전)에 불러야 한다.
 */
export async function requestPhotoDeletePermission() {
  const root = await read<FileSystemDirectoryHandle>("root");
  if (!root) throw new Error("먼저 ‘사진 원본 폴더 연결’을 눌러 구글드라이브 동기화 폴더를 선택해주세요.");
  if (await root.queryPermission({ mode: "readwrite" }) === "granted") return root;
  if (await root.requestPermission({ mode: "readwrite" }) === "granted") return root;
  throw new Error("사진을 삭제하려면 크롬 창에서 ‘수정 허용’을 눌러주세요.");
}

export async function deletePhotoFiles(root: FileSystemDirectoryHandle, ids: string[]) {
  const deleted: string[] = [];
  const failed: { id: string; reason: string }[] = [];
  for (const id of ids) {
    const segments = id.split("/");
    if (segments[0] !== root.name || segments.length < 2) { failed.push({ id, reason: "연결 폴더 밖의 사진" }); continue; }
    try {
      const dir = await descend(root, segments.slice(1, -1));
      await dir.removeEntry(segments[segments.length - 1]);
      deleted.push(id);
    } catch (error) {
      // 이미 지워진 파일은 지운 것으로 본다.
      if ((error as DOMException)?.name === "NotFoundError") deleted.push(id);
      else failed.push({ id, reason: error instanceof Error ? error.message : "삭제 실패" });
    }
  }
  if (deleted.length) {
    // 전체 검색용 경로 목록에서도 빼서, 다른 모델 검색에 지운 사진이 다시 나오지 않게 한다.
    const gone = new Set(deleted);
    const saved = memoryIndex || await read<TreeIndex>(INDEX_KEY).catch(() => undefined);
    if (saved) {
      memoryIndex = { ...saved, files: saved.files.filter(file => !gone.has(file)) };
      await write(INDEX_KEY, memoryIndex).catch(() => {});
    }
  }
  return { deleted, failed };
}

/**
 * 2026-11-10 제품DB에 없는 신상품(예: 신상등록대기 폴더) 사진 폴더를 이름으로 찾는다.
 * 연결 폴더 아래 4단계까지, 폴더 이름에 검색어(모델번호)가 들어간 폴더를 고른다(사진 파일은 열지 않음).
 * 예: "wn041713"은 "wb041708 wn041713 리본 팔찌 목걸이" 폴더와도 맞는다.
 * 아주 큰 01/_제품별 폴더는 건너뛴다(그 안은 기존 제품이라 제품DB 검색으로 찾는다).
 */
export type NewProductFolder = { path: string; name: string };

export async function findNewProductFolders(query: string, options: { wide?: boolean; signal?: AbortSignal } = {}): Promise<NewProductFolder[]> {
  const needle = query.trim().toLowerCase();
  if (needle.length < 3) return [];
  const matches = termMatcher([needle]);
  const root = await connectedRoot();
  const found: NewProductFolder[] = [];
  const stopped = () => Boolean(options.signal?.aborted) || found.length >= 20;
  const subfolders = async (dir: FileSystemDirectoryHandle) => {
    const list: [string, FileSystemDirectoryHandle][] = [];
    for await (const [name, entry] of (dir as any).entries() as AsyncIterable<[string, any]>) {
      if (entry.kind === "directory" && !name.startsWith(".")) list.push([name, entry]);
    }
    return list;
  };
  async function walk(dir: FileSystemDirectoryHandle, prefix: string[], depth: number, maxDepth: number) {
    for (const [name, entry] of await subfolders(dir)) {
      if (stopped()) return;
      if (prefix.length === 0 && name === "01") continue;
      const path = [...prefix, name];
      if (matches(name).length) { found.push({ path: path.join("/"), name }); continue; }
      if (depth + 1 < maxDepth) await walk(entry, path, depth + 1, maxDepth);
    }
  }
  if (options.wide) {
    await walk(root, [], 0, 4);
  } else {
    // 구글드라이브는 폴더를 열 때마다 느려서, 이름에 '신상'이 들어간 폴더(신상등록대기·신상 등, 2단계 안)만 먼저 깊게 찾는다.
    const starts: [string[], FileSystemDirectoryHandle][] = [];
    for (const [name, entry] of await subfolders(root)) {
      if (name === "01") continue;
      if (/신상/.test(name)) { starts.push([[name], entry]); continue; }
      if (options.signal?.aborted) break;
      for (const [child, childEntry] of await subfolders(entry)) if (/신상/.test(child)) starts.push([[name, child], childEntry]);
    }
    for (const [prefix, dir] of starts) { if (stopped()) break; await walk(dir, prefix, 0, 3); }
  }
  if (options.signal?.aborted && !found.length) throw new Error("사진 폴더 찾기를 멈췄습니다.");
  return found.sort((a, b) => a.path.localeCompare(b.path, "ko"));
}

/** 찾은 신상품 폴더의 사진(하위 폴더 포함). 보정 폴더 사진을 앞에 둔다. */
export async function openNewProductFolder(path: string): Promise<LocalPhoto[]> {
  const root = await connectedRoot();
  const dir = await descend(root, path.split("/").filter(Boolean));
  const photos: LocalPhoto[] = [];
  const seen = new Set<string>();
  async function collect(current: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, entry] of (current as any).entries() as AsyncIterable<[string, any]>) {
      if (photos.length >= MAX_PHOTOS || name.startsWith(".")) continue;
      const id = `${prefix}/${name}`;
      if (entry.kind === "directory") { await collect(entry, id); continue; }
      if (!IMAGE_FILE.test(name)) continue;
      const file = await entry.getFile() as File;
      if (seen.has(duplicateKey(file))) continue;
      seen.add(duplicateKey(file));
      photos.push({ id, name, file, matchedBy: ["신상품 폴더"] });
    }
  }
  await collect(dir, [root.name, path].join("/"));
  const corrected = (photo: LocalPhoto) => /\/보정\//.test(photo.id) ? 0 : 1;
  return photos.sort((a, b) => corrected(a) - corrected(b) || a.id.localeCompare(b.id, "ko"));
}

/**
 * 2026-11-10 신상품 모델 폴더 안의 '상품정보.txt' 내용을 읽는다(폴더를 탐색기로 열지 않고 사이트에서 보기).
 * 파일이 없으면 null. 글자 깨짐을 막으려고 UTF-8 → 안 되면 CP949 순서로 읽는다.
 */
export async function readProductInfoText(folderPath: string): Promise<string | null> {
  const root = await connectedRoot();
  const dir = await descend(root, folderPath.split("/").filter(Boolean));
  // 2026-11-11 파일 이름이 '상품설명.txt'여도 읽는다. 정해진 이름이 없고 txt가 하나뿐이면 그 파일을 쓴다.
  const texts: { name: string; entry: any }[] = [];
  for await (const [name, entry] of (dir as any).entries() as AsyncIterable<[string, any]>) {
    if (entry.kind !== "file" || !/\.txt$/i.test(name)) continue;
    texts.push({ name: name.normalize("NFC").toLowerCase(), entry });
  }
  let chosen: { name: string; entry: any } | undefined;
  for (const wanted of PRODUCT_INFO_FILE_NAMES) { chosen = texts.find(item => item.name === wanted); if (chosen) break; }
  if (!chosen && texts.length === 1) chosen = texts[0];
  if (!chosen) return null;
  const file = await chosen.entry.getFile() as File;
  return decodeTextFile(await file.arrayBuffer());
}

/**
 * 2026-11-10 신상등록대기 폴더 목록. 연결한 사진 폴더(전체제품사진) 아래 '신상등록대기' 폴더 안의
 * 카테고리 폴더(귀걸이·목걸이 …)와 그 안의 개별 제품 폴더(예: "we041114 얇은 쓰리링 귀걸이")를 이름 그대로 읽는다.
 * 사진 파일은 열지 않는다. 읽은 목록은 이 컴퓨터에 저장해 두고, 새로고침 버튼을 누를 때만 다시 읽는다.
 */
const WAITING_FOLDER = "신상등록대기";
const WAITING_KEY = "waiting-folders-v2";
export type WaitingCategory = { name: string; path: string; children: NewProductFolder[] };
export type WaitingFolders = { categories: WaitingCategory[]; base: string; readAt: number };

export async function loadWaitingFolders(): Promise<WaitingFolders | undefined> {
  return read<WaitingFolders>(WAITING_KEY).catch(() => undefined);
}

export async function refreshWaitingFolders(): Promise<WaitingFolders> {
  const root = await connectedRoot();
  // 연결한 폴더 바로 아래를 먼저 보고, 없으면 한 단계 아래까지만 찾는다(구글드라이브는 폴더를 열 때마다 느림).
  let basePath: string[] | null = null;
  let base: FileSystemDirectoryHandle | null = null;
  try { base = await root.getDirectoryHandle(WAITING_FOLDER); basePath = [WAITING_FOLDER]; } catch { /* 아래에서 계속 찾는다 */ }
  if (!base) {
    for await (const [name, entry] of (root as any).entries() as AsyncIterable<[string, any]>) {
      if (entry.kind !== "directory" || name.startsWith(".") || name === "01") continue;
      try { base = await (entry as FileSystemDirectoryHandle).getDirectoryHandle(WAITING_FOLDER); basePath = [name, WAITING_FOLDER]; break; } catch { /* 다음 폴더 */ }
    }
  }
  if (!base || !basePath) throw new Error(`연결된 사진 폴더(${root.name}) 안에서 '${WAITING_FOLDER}' 폴더를 찾지 못했습니다. 사진 폴더를 전체제품사진 폴더로 다시 연결해 주세요.`);
  const subfolders = async (dir: FileSystemDirectoryHandle) => {
    const list: [string, FileSystemDirectoryHandle][] = [];
    for await (const [name, entry] of (dir as any).entries() as AsyncIterable<[string, any]>) {
      if (entry.kind === "directory" && !name.startsWith(".")) list.push([name, entry]);
    }
    return list.sort((a, b) => a[0].localeCompare(b[0], "ko"));
  };
  const categories: WaitingCategory[] = [];
  for (const [name, entry] of await subfolders(base)) {
    const path = [...basePath, name].join("/");
    // 모델번호로 시작하는 폴더(예: we041114 …)는 카테고리가 아니라 제품 폴더 하나로 본다.
    const isProduct = /^[a-z]{1,3}\d{5,}/i.test(name);
    const children = isProduct ? [] : (await subfolders(entry)).map(([child]) => ({ name: child, path: `${path}/${child}` }));
    categories.push({ name, path, children });
  }
  const result: WaitingFolders = { categories, base: basePath.join("/"), readAt: Date.now() };
  await write(WAITING_KEY, result).catch(() => {});
  return result;
}

/**
 * 2026-11-10 신상등록대기 '등록완료 정리'.
 * 사이트에서 등록·제품DB 반영까지 끝난 신상품 폴더의 사진을 상품등록자동저장/카테고리/모델폴더/원본 으로 옮기고,
 * 다 옮겨진 것을 확인한 뒤에만 신상등록대기의 폴더를 지운다. 폴더 이름에 모델이 둘이면 두 모델 모두의 원본에 넣는다.
 * 같은 이름의 파일이 이미 있으면 덮어쓰지 않고 _02, _03을 붙인다. 상품등록자동저장에서 모델 폴더를 못 찾으면 아무것도 옮기지 않는다.
 */
export function modelsInFolderName(name: string): string[] {
  return [...new Set((name.match(/(?<![a-z0-9])[a-z]{1,3}\d{5,}(?!\d)/gi) || []).map(value => value.toLowerCase()))];
}

export type FinishWaitingResult = { targets: { model: string; folder: string; copied: number }[]; fileCount: number };

export async function finishWaitingFolder(folderPath: string, dbRoot: FileSystemDirectoryHandle): Promise<FinishWaitingResult> {
  const root = await connectedRoot();
  const write = { mode: "readwrite" as const };
  if (await (root as any).queryPermission(write) !== "granted" && await (root as any).requestPermission(write) !== "granted") {
    throw new Error("사진 폴더(전체제품사진)에 쓰기 권한이 필요합니다. 허용을 눌러주세요.");
  }
  const segments = folderPath.split("/").filter(Boolean);
  const name = segments[segments.length - 1];
  const parent = await descend(root, segments.slice(0, -1));
  const source = await parent.getDirectoryHandle(name);
  const models = modelsInFolderName(name);
  if (!models.length) throw new Error(`폴더 이름에서 모델번호를 찾지 못했습니다: ${name}`);

  // 1) 상품등록자동저장 안에서 모델 폴더 찾기(카테고리/모델폴더). 하나라도 없으면 여기서 멈춘다.
  const found = new Map<string, { handle: FileSystemDirectoryHandle; label: string }>();
  for await (const [categoryName, category] of (dbRoot as any).entries() as AsyncIterable<[string, any]>) {
    if (category.kind !== "directory" || categoryName.startsWith(".")) continue;
    for await (const [childName, child] of (category as any).entries() as AsyncIterable<[string, any]>) {
      if (child.kind !== "directory") continue;
      const lower = childName.toLowerCase();
      for (const model of models) {
        if (!found.has(model) && (lower === model || lower.startsWith(`${model} `))) found.set(model, { handle: child, label: `${categoryName}/${childName}` });
      }
    }
    if (found.size === models.length) break;
  }
  const missing = models.filter(model => !found.has(model));
  if (missing.length) throw new Error(`상품등록자동저장에서 모델 폴더를 찾지 못했습니다: ${missing.join(", ")} (아무것도 옮기지 않았습니다)`);

  // 2) 원본 폴더에 넣을 파일 모으기(하위 폴더 포함, 숨김·시스템 파일 제외)
  const files: { name: string; file: File }[] = [];
  async function collect(dir: FileSystemDirectoryHandle) {
    for await (const [entryName, entry] of (dir as any).entries() as AsyncIterable<[string, any]>) {
      if (entryName.startsWith(".") || /^(thumbs\.db|desktop\.ini)$/i.test(entryName)) continue;
      if (entry.kind === "directory") await collect(entry);
      else files.push({ name: entryName, file: await entry.getFile() as File });
    }
  }
  await collect(source);
  if (!files.length) throw new Error("옮길 파일이 없습니다. 폴더가 비어 있습니다.");

  // 3) 복사 + 크기 확인
  const targets: FinishWaitingResult["targets"] = [];
  for (const model of models) {
    const target = found.get(model)!;
    const originals = await target.handle.getDirectoryHandle("원본", { create: true });
    const existing = new Set<string>();
    for await (const [entryName] of (originals as any).entries() as AsyncIterable<[string]>) existing.add(entryName.toLowerCase());
    let copied = 0;
    for (const item of files) {
      let finalName = item.name;
      for (let n = 2; existing.has(finalName.toLowerCase()); n++) {
        const dot = item.name.lastIndexOf(".");
        const suffix = `_${String(n).padStart(2, "0")}`;
        finalName = dot > 0 ? `${item.name.slice(0, dot)}${suffix}${item.name.slice(dot)}` : `${item.name}${suffix}`;
      }
      existing.add(finalName.toLowerCase());
      const handle = await originals.getFileHandle(finalName, { create: true });
      const writable = await (handle as any).createWritable();
      await writable.write(item.file);
      await writable.close();
      if ((await handle.getFile()).size !== item.file.size) throw new Error(`복사 확인에 실패했습니다: ${finalName} (신상등록대기 폴더는 그대로 둡니다)`);
      copied++;
    }
    targets.push({ model, folder: `${target.label}/원본`, copied });
  }

  // 4) 모두 확인된 뒤에만 신상등록대기 폴더 삭제
  await (parent as any).removeEntry(name, { recursive: true });
  return { targets, fileCount: files.length };
}


/**
 * 2026-12-08 진단: 모델 폴더와 그 하위 폴더를 지금 직접 열어 모든 항목을 나열하고, 사진 목록에 들어온 파일과 못 들어온 파일(이유 포함)을 구분한다.
 * folderIds = 화면에 잡힌 모델 폴더 경로(연결 폴더 이름으로 시작), listed = 사진 목록에 있는 파일 경로.
 */
export type FolderInspectRow = { path: string; kind: "folder" | "file"; size: number; state: "listed" | "excluded" | "folder"; reason: string };
export async function inspectPhotoFolders(folderIds: string[], listed: { id: string; name: string; size: number }[]): Promise<FolderInspectRow[]> {
  const root = await connectedRoot();
  const rows: FolderInspectRow[] = [];
  const listedIds = new Set(listed.map(item => item.id));
  const listedKeys = new Set(listed.map(item => `${item.name.toLowerCase()}|${item.size}`));
  const walk = async (dir: FileSystemDirectoryHandle, id: string, depth: number) => {
    const entries: [string, any][] = [];
    for await (const pair of (dir as any).entries()) entries.push(pair);
    entries.sort((a, b) => a[0].localeCompare(b[0], "ko", { numeric: true }));
    for (const [name, entry] of entries) {
      if (rows.length >= 3000) return;
      const path = `${id}/${name}`;
      const odd = name !== name.normalize("NFC") ? " · 이름이 NFD(분리형) 글자" : /^\s|\s$/.test(name) ? " · 이름 앞뒤에 공백" : "";
      if (entry.kind === "directory") {
        rows.push({ path, kind: "folder", size: 0, state: "folder", reason: `폴더${odd}` });
        if (depth < 6) await walk(entry, path, depth + 1);
        continue;
      }
      let size = -1;
      let readError = "";
      try { size = (await entry.getFile() as File).size; } catch (error) { readError = (error as Error)?.name || "읽기 실패"; }
      if (listedIds.has(path)) { rows.push({ path, kind: "file", size, state: "listed", reason: `목록에 있음${odd}` }); continue; }
      const reason = name.startsWith(".") ? "숨김 파일(이름이 .으로 시작)"
        : !IMAGE_FILE.test(name) ? `사진 확장자가 아님(.jpg .jpeg .png .webp만 읽음)`
        : readError ? `파일을 열지 못함(${readError})`
        : listedKeys.has(`${name.toLowerCase()}|${size}`) ? "같은 이름·같은 크기 파일이 이미 있어 중복으로 제외"
        : "사진인데 목록에 없음(경로 목록이 오래됐거나 검색 한도 때문일 수 있음)";
      rows.push({ path, kind: "file", size, state: "excluded", reason: reason + odd });
    }
  };
  for (const folderId of folderIds) {
    const segments = folderId.split("/");
    if (segments[0] !== root.name) { rows.push({ path: folderId, kind: "folder", size: 0, state: "excluded", reason: "연결한 폴더 밖이라 열지 못함" }); continue; }
    try { await walk(await descend(root, segments.slice(1)), folderId, 0); }
    catch { rows.push({ path: folderId, kind: "folder", size: 0, state: "excluded", reason: "폴더를 열지 못함" }); }
  }
  return rows;
}
