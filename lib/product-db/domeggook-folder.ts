import { assertProductDbRoot, ensureReadWritePermission, loadDomeggookRoot, saveDomeggookRoot } from "./idb";

/**
 * 2026-12-10 한 모델의 이미지는 상품등록자동저장(상품DB 폴더)의 카테고리\\모델명 한 곳에 모은다.
 *   카테고리\\모델명\\{원본, 수정, 도매꾹} + 등록 저장 파일
 *  - 전체제품사진 안에 흩어진 그 모델 사진(01\\모델명, 01\\_제품별\\모델명, 제품이미지수정\\모델명, 도매꾹 상세이미지\\모델명, 02 복합촬영)을
 *    모델 폴더 안 원본(수정·도매꾹)으로 '이동'한다.
 * 이동은 복사 → 크기·내용 확인 → 원본 삭제 순서이며, 확인이 끝난 파일만 지운다.
 */
// 2026-12-15 사용자가 폴더 이름에서 ★를 뺐다. 예전 기록 경로(★전체제품사진/…)도 같은 폴더로 본다.
export const PHOTO_ROOT_NAME = "전체제품사진";
/** 예전(옛) 도매꾹 저장 폴더. 지금은 취합 때 읽기만 한다. */
export const DOMEGGOOK_FOLDER_NAME = "도매꾹 상세이미지";
/** 예전 사진 수정 저장 폴더. 지금은 취합 때 읽기만 한다. */
export const LEGACY_EDIT_FOLDER_NAME = "제품이미지수정";
export const MODEL_PARENT_NAME = "01";
/** 예전에 01 안에 한 단계 더 있던 폴더. 있으면 같이 찾는다(폴더를 아직 안 옮긴 동안에도 중복 폴더가 안 생기게). */
export const LEGACY_MODEL_PARENT_NAME = "_제품별";
export const ORIGINAL_FOLDER_NAME = "원본";
export const EDIT_SUBFOLDER_NAME = "수정";
export const DOMEGGOOK_SUBFOLDER_NAME = "도매꾹";
const MODEL_SUBFOLDERS = new Set([ORIGINAL_FOLDER_NAME, EDIT_SUBFOLDER_NAME, DOMEGGOOK_SUBFOLDER_NAME]);
const LOG_FILE_NAME = "원본이동기록.txt";
const IGNORED_FILES = new Set(["desktop.ini", "thumbs.db", ".ds_store"]);

export function safeModelFolderName(name: string) {
  return name.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").trim();
}

export type DomeggookRootResult = { root: FileSystemDirectoryHandle } | { cancelled: true } | { error: string };

/** 클릭 직후 맨 처음에 불러야 한다(폴더 선택·권한 창은 사용자가 누른 직후에만 열린다). */
export async function prepareDomeggookRoot(forcePick = false): Promise<DomeggookRootResult> {
  try {
    const stored = forcePick ? null : await loadDomeggookRoot().catch(() => null);
    if (stored && stored.name === PHOTO_ROOT_NAME && await ensureReadWritePermission(stored)) return { root: stored };
    if (!("showDirectoryPicker" in window)) return { error: "폴더 연결은 PC의 Chrome 또는 Edge에서만 됩니다." };
    const picked = await (window as any).showDirectoryPicker({ mode: "readwrite", id: "noidb-domeggook-root" }) as FileSystemDirectoryHandle;
    if (picked.name !== PHOTO_ROOT_NAME) {
      return { error: `'${PHOTO_ROOT_NAME}' 폴더를 골라야 합니다. 방금 고른 폴더: ${picked.name} · 아무것도 저장하지 않았습니다.` };
    }
    if (!await ensureReadWritePermission(picked)) return { error: "폴더 쓰기 권한이 필요합니다. 다시 눌러 '허용'을 선택해주세요." };
    await saveDomeggookRoot(picked);
    return { root: picked };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return { cancelled: true };
    return { error: e instanceof Error ? e.message : "폴더 연결 실패" };
  }
}

async function descend(root: FileSystemDirectoryHandle, segments: string[]) {
  let dir = root;
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment);
  return dir;
}

export type OriginalItem = {
  name: string;
  relPath: string;
  parent: FileSystemDirectoryHandle;
  handle: FileSystemFileHandle;
  size: number;
  lastModified: number;
  /** 01 = 01\\모델명 폴더, 02 = 02 복합촬영·작업자료, legacy = 예전 폴더(제품이미지수정·도매꾹 상세이미지) */
  source: "01" | "02" | "legacy" | "waiting";
  /** 옮겨 담을 모델 폴더 안 하위 폴더(원본·수정·도매꾹). 없으면 원본. */
  dest?: string;
};

export type ModelDirResult = { dir: FileSystemDirectoryHandle; rel: string };

async function findChildDir(parent: FileSystemDirectoryHandle, key: string) {
  for await (const [name, entry] of (parent as any).entries()) {
    if (entry.kind === "directory" && name.toLowerCase() === key) return { name, handle: entry as FileSystemDirectoryHandle };
  }
  return null;
}

/** 상품등록자동저장(상품DB 폴더) 안에서 카테고리\\모델명 폴더를 찾는다. 이름이 정확히 같은(대소문자만 무시) 폴더만 인정한다. 없으면 null. */
export async function findDbModelDir(dbRoot: FileSystemDirectoryHandle, model: string): Promise<ModelDirResult | null> {
  const key = safeModelFolderName(model).toLowerCase();
  if (!key) return null;
  for await (const [categoryName, category] of (dbRoot as any).entries()) {
    if (category.kind !== "directory" || categoryName.startsWith(".")) continue;
    const found = await findChildDir(category, key);
    if (found) return { dir: found.handle, rel: `${categoryName}\\${found.name}` };
  }
  return null;
}

/** 상품DB 폴더 안 카테고리\\모델명 폴더를 돌려준다. 없으면 category 아래에 새로 만든다(category가 없으면 null). */
export async function ensureDbModelDir(dbRoot: FileSystemDirectoryHandle, model: string, category?: string): Promise<ModelDirResult | null> {
  const found = await findDbModelDir(dbRoot, model);
  if (found) return found;
  const name = safeModelFolderName(model);
  const cat = safeModelFolderName(category || "");
  if (!name || !cat) return null;
  assertProductDbRoot(dbRoot);
  const categoryDir = await dbRoot.getDirectoryHandle(cat, { create: true });
  return { dir: await categoryDir.getDirectoryHandle(name, { create: true }), rel: `${cat}\\${name}` };
}

/** 모델명 → 성별 글자·숫자 부분(wm011335 → w, 011335). 모양이 다르면 null. */
/** 2026-12-22 숫자가 같거나, 남녀공용(un)처럼 줄어든 숫자(6자리 이상)가 긴 숫자의 끝과 같으면(25041107 ↔ 041107) 같은 모델번호로 본다. */
function sameModelNumber(a: string, b: string) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 6 && long.endsWith(short);
}

const WAITING_FOLDER_NAME = "신상등록대기";

function sameModelParts(a: { gender: string; number: string }, b: { gender: string; number: string }) {
  if (a.number === b.number) return a.gender === b.gender;
  // 남녀공용 저장 때 성별 글자도 u로 바뀐다(mb → un).
  return sameModelNumber(a.number, b.number) && (a.gender === b.gender || a.gender === "u" || b.gender === "u");
}

function modelParts(value: string) {
  const m = value.trim().toLowerCase().match(/^([a-z])([a-z])(\d{4,})/);
  return m ? { gender: m[1], letter: m[2], number: m[3], code: m[0] } : null;
}

/**
 * 2026-12-14 이름이 정확히 같지 않지만 같은 모델일 수 있는 폴더인지.
 *  - 뒤에 이름이 붙음: "wm011335 진주셔링퍼"
 *  - 카테고리 글자만 다름(예전 모델명): "wg011335", "wg011335 진주셔링퍼" (머플러가 예전 잡화 g로 저장된 경우)
 * 성별 글자와 숫자 부분은 같아야 하고, 숫자 바로 뒤에 숫자가 더 붙으면(0113350) 아니다. 다른 모델번호가 함께 든 이름도 뺀다.
 */
export function isSimilarModelFolder(folderName: string, model: string) {
  const want = modelParts(model);
  const lower = folderName.trim().toLowerCase();
  const have = modelParts(lower);
  if (!want || !have || lower === model.trim().toLowerCase()) return false;
  if (!sameModelParts(have, want)) return false;
  const rest = lower.slice(have.code.length);
  if (/^[0-9]/.test(rest)) return false;
  if (rest && !/^[\s_\-(.]/.test(rest)) return false;
  return !(rest.match(MODEL_CODE) || []).length;
}

type PhotoModelDir = { dir: FileSystemDirectoryHandle; rel: string; parent: FileSystemDirectoryHandle; name: string };

/**
 * 2026-12-14 사진선택 기록 경로(예: 전체제품사진/01/_제품별/wg011335 진주셔링퍼/1000/a.jpg)에서 01 아래 모델 폴더(01\_제품별\wg011335 진주셔링퍼)를 뽑는다.
 * 01 바로 아래(또는 01\_제품별 아래) 폴더만 인정한다. 02 복합촬영 같은 공용 폴더는 여기서 쓰지 않는다.
 */
export function recordedModelFolders(paths: string[]) {
  const out = new Map<string, string>();
  for (const path of paths) {
    const segments = path.split(/[\\/]+/).filter(Boolean);
    const at = segments.findIndex((segment, index) => segment === MODEL_PARENT_NAME && (index === 0 || segments[index - 1].replace(/^★/, "") === PHOTO_ROOT_NAME));
    if (at < 0) continue;
    const legacy = segments[at + 1] === LEGACY_MODEL_PARENT_NAME;
    const folderAt = at + (legacy ? 2 : 1);
    if (segments.length <= folderAt + 1) continue;
    const rel = [...segments.slice(at, folderAt + 1)].join("\\");
    out.set(rel.toLowerCase(), rel);
  }
  return [...out.values()];
}

/**
 * 2026-12-16 사진선택 기록 경로가 01 밖(예: 03\\_모음·분류자료\\재고 떨이 상품\\집게핀\\겨울퍼집게핀 모음\\ws011290 틴틴…)에 있을 때,
 * 모델번호(성별 글자+숫자)가 맞는 '맨 아래' 폴더 하나를 뽑는다. 폴더 이름에 다른 모델번호가 함께 든 공용 폴더, 02·예전 폴더(별도로 찾음)는 뺀다.
 * 돌려주는 값은 전체제품사진 기준 상대 경로(\\로 구분). 자동으로 옮기지 않고 체크 목록에만 올린다.
 */
export function recordedOutsideFolders(paths: string[], models: string[]) {
  const wanted = models.map(modelParts).filter((part): part is NonNullable<ReturnType<typeof modelParts>> => Boolean(part));
  const out = new Map<string, string>();
  if (!wanted.length) return [];
  for (const path of paths) {
    const all = path.split(/[\\/]+/).filter(Boolean);
    const segments = all.length && all[0].replace(/^★/, "") === PHOTO_ROOT_NAME ? all.slice(1) : all;
    if (segments.length < 2) continue;
    const top = segments[0];
    if (top === MODEL_PARENT_NAME || top === "02" || top === DOMEGGOOK_FOLDER_NAME || top === LEGACY_EDIT_FOLDER_NAME) continue;
    // 파일 이름(마지막)은 빼고, 가장 깊은 폴더부터 모델번호가 맞는 폴더를 찾는다.
    for (let i = segments.length - 2; i >= 0; i -= 1) {
      const name = segments[i];
      const have = modelParts(name);
      if (!have || !wanted.some(want => sameModelParts(want, have))) continue;
      const rest = name.toLowerCase().slice(have.code.length);
      if (/^[0-9]/.test(rest) || (rest && !/^[\s_\-(.]/.test(rest)) || (rest.match(MODEL_CODE) || []).length) break;
      const rel = segments.slice(0, i + 1).join("\\");
      out.set(rel.toLowerCase(), rel);
      break;
    }
  }
  return [...out.values()];
}

async function findPhotoModelDirs(root: FileSystemDirectoryHandle, key: string, recorded: Set<string>, recordedRaw: string[] = []) {
  const out: PhotoModelDir[] = [];
  const similar: (PhotoModelDir & { recorded: boolean; outside?: boolean })[] = [];
  for (const segments of [[MODEL_PARENT_NAME], [MODEL_PARENT_NAME, LEGACY_MODEL_PARENT_NAME]]) {
    const parent = await descend(root, segments).catch(() => null);
    if (!parent) continue;
    for await (const [name, entry] of (parent as any).entries()) {
      if (entry.kind !== "directory" || name.startsWith(".")) continue;
      const item = { dir: entry as FileSystemDirectoryHandle, rel: [...segments, name].join("\\"), parent, name };
      const isRecorded = recorded.has(item.rel.toLowerCase());
      if (name.toLowerCase() === key) out.push(item);
      else if (isRecorded || isSimilarModelFolder(name, key)) similar.push({ ...item, recorded: isRecorded });
    }
  }
  // 2026-12-16 사진선택 기록이 01 밖(03 등)을 가리키면 그 폴더도 후보로 올린다(항상 체크 목록, 자동 이동 없음).
  for (const rel of recordedRaw) {
    const segments = rel.split("\\").filter(Boolean);
    if (segments.length < 2 || segments[0] === MODEL_PARENT_NAME) continue;
    const dir = await descend(root, segments).catch(() => null);
    if (!dir) continue;
    const parent = await descend(root, segments.slice(0, -1)).catch(() => null);
    if (!parent) continue;
    const name = dir.name;
    if (similar.some(item => item.rel.toLowerCase() === segments.join("\\").toLowerCase())) continue;
    similar.push({ dir, rel: segments.join("\\"), parent, name, recorded: true, outside: true });
  }
  return { exact: out, similar };
}

const MODEL_CODE = /[mw][a-z]\d{3,}/gi;

/** 모델번호 경계 일치: wb011425는 "wb011425 귀걸이"와 맞고 "wb0114250"과는 맞지 않는다. */
function hasModel(value: string, key: string) {
  const name = value.toLowerCase();
  let at = name.indexOf(key);
  while (at >= 0) {
    if (!/[a-z0-9]/.test(name[at - 1] || "") && !/\d/.test(name[at + key.length] || "")) return true;
    at = name.indexOf(key, at + 1);
  }
  return false;
}

/** 이름에 이 모델이 아닌 다른 모델번호도 들어 있으면 true(여러 모델 공용 자료). */
function hasOtherModel(value: string, key: string) {
  return (value.toLowerCase().match(MODEL_CODE) || []).some(code => code !== key && !code.startsWith(key) && !key.startsWith(code));
}

export type ScanResult = {
  folders: string[];
  items: OriginalItem[];
  review: string[];
  /** ups: 이 폴더의 윗단계 폴더(가까운 순, 맨 위 폴더·_제품별 제외). 옮긴 뒤 그 폴더가 비었을 때만 위로 올라가며 지운다. */
  legacyDirs: { parent: FileSystemDirectoryHandle; name: string; ups?: { parent: FileSystemDirectoryHandle; name: string }[] }[];
  /** 2026-12-14 이름이 비슷한 01 폴더(앞 글자 다름·뒤에 이름 붙음). 자동으로 옮기지 않고, 사용자가 고른 것(includeSimilar)만 옮긴다. */
  similar: { rel: string; fileCount: number; recorded: boolean }[];
};

/**
 * 이동 대상 찾기(읽기만 함).
 * 01\모델명(예전 01\_제품별\모델명 포함): 이름이 모델명과 정확히 같은(대소문자만 무시) 폴더의 파일 전부 → 원본(수정·도매꾹 하위 폴더는 같은 이름으로).
 * 제품이미지수정\모델명 → 수정, 도매꾹 상세이미지\모델명(\원본) → 원본, 그 밖의 파일 → 도매꾹.
 * 02\_복합촬영·작업자료: 폴더명·파일명에 모델명이 경계까지 맞게 들어간 것만. 다른 모델번호가 함께 든 이름은 옮기지 않고 review(확인 필요)로 돌려준다.
 */
export async function scanOriginals(root: FileSystemDirectoryHandle, model: string, includeSimilar: string[] = [], recordedFolders: string[] = []): Promise<ScanResult> {
  const folders: string[] = [];
  const items: OriginalItem[] = [];
  const review: string[] = [];
  const legacyDirs: ScanResult["legacyDirs"] = [];
  const similar: ScanResult["similar"] = [];
  const key = model.trim().toLowerCase();
  if (!key) return { folders, items, review, legacyDirs, similar };
  const chosen = new Set(includeSimilar.map(rel => rel.toLowerCase()));
  // 2026-12-14 목록에 보였다가 사라진 폴더·파일(방금 이동·빈 폴더 정리·구글드라이브 동기화 중)은 오류로 멈추지 않고 건너뛴다.
  const skipped = (path: string, error: unknown) => review.push(`${path} (찾지 못해 건너뜀: ${error instanceof Error ? error.message : "없음"})`);
  async function collect(dir: FileSystemDirectoryHandle, prefix: string, source: OriginalItem["source"], dest: string, skipTop = new Set<string>()) {
    try {
      for await (const [name, entry] of (dir as any).entries()) {
        if (name.startsWith(".") || IGNORED_FILES.has(name.toLowerCase())) continue;
        if (entry.kind === "directory") {
          if (skipTop.has(name)) continue;
          await collect(entry, `${prefix}/${name}`, source, dest);
          continue;
        }
        const file = await (entry as FileSystemFileHandle).getFile().catch(error => { skipped(`${prefix}/${name}`, error); return null; });
        if (!file) continue;
        items.push({ name, relPath: `${prefix}/${name}`, parent: dir, handle: entry, size: file.size, lastModified: file.lastModified, source, dest });
      }
    } catch (error) {
      skipped(prefix, error);
    }
  }
  const photoDirs = await findPhotoModelDirs(root, key, new Set(recordedFolders.map(rel => rel.toLowerCase())), recordedFolders)
    .catch(error => { skipped("01", error); return { exact: [] as PhotoModelDir[], similar: [] as (PhotoModelDir & { recorded: boolean })[] }; });
  // 사진선택 '등록 준비' 기록에 남은 폴더가 딱 하나면(이름이 같은 폴더가 없을 때) 그 폴더를 바로 쓴다. 여러 개면 목록에서 고르게 한다.
  const recordedDirs = photoDirs.similar.filter(item => item.recorded && !("outside" in item && item.outside));
  if (!photoDirs.exact.length && recordedDirs.length === 1) chosen.add(recordedDirs[0].rel.toLowerCase());
  for (const found of photoDirs.similar) {
    if (chosen.has(found.rel.toLowerCase())) continue;
    let fileCount = 0;
    async function count(dir: FileSystemDirectoryHandle) {
      for await (const [name, entry] of (dir as any).entries()) {
        if (name.startsWith(".") || IGNORED_FILES.has(name.toLowerCase())) continue;
        if (entry.kind === "directory") await count(entry); else fileCount += 1;
      }
    }
    await count(found.dir).catch(() => undefined);
    similar.push({ rel: found.rel, fileCount, recorded: found.recorded });
  }
  for (const found of [...photoDirs.exact, ...photoDirs.similar.filter(item => chosen.has(item.rel.toLowerCase()))]) {
    folders.push("recorded" in found && found.recorded ? `${found.rel}(사진선택 기록)` : found.rel);
    const relSegments = found.rel.split("\\").filter(Boolean);
    const ups: { parent: FileSystemDirectoryHandle; name: string }[] = [];
    for (let i = relSegments.length - 2; i >= 1; i -= 1) {
      if (PROTECTED_01_NAMES.has(relSegments[i].toLowerCase())) break;
      const upParent = await descend(root, relSegments.slice(0, i)).catch(() => null);
      if (!upParent) break;
      ups.push({ parent: upParent, name: relSegments[i] });
    }
    legacyDirs.push({ parent: found.parent, name: found.name, ups });
    const prefix = found.rel.replace(/\\/g, "/");
    // 01\모델명 직속 파일 → 원본. 이미 '수정'·'도매꾹' 하위 폴더가 있으면 그 이름 그대로 옮긴다.
    await collect(found.dir, prefix, "01", ORIGINAL_FOLDER_NAME, new Set([EDIT_SUBFOLDER_NAME, DOMEGGOOK_SUBFOLDER_NAME]));
    for (const sub of [EDIT_SUBFOLDER_NAME, DOMEGGOOK_SUBFOLDER_NAME]) {
      const subDir = await found.dir.getDirectoryHandle(sub).catch(() => null);
      if (subDir) await collect(subDir, `${prefix}/${sub}`, "01", sub);
    }
  }
  const editRoot = await root.getDirectoryHandle(LEGACY_EDIT_FOLDER_NAME).catch(() => null);
  const editDir = editRoot ? await findChildDir(editRoot, key).catch(() => null) : null;
  if (editRoot && editDir) {
    folders.push(`${LEGACY_EDIT_FOLDER_NAME}\\${editDir.name}`);
    legacyDirs.push({ parent: editRoot, name: editDir.name });
    await collect(editDir.handle, `${LEGACY_EDIT_FOLDER_NAME}/${editDir.name}`, "legacy", EDIT_SUBFOLDER_NAME);
  }
  const domeRoot = await root.getDirectoryHandle(DOMEGGOOK_FOLDER_NAME).catch(() => null);
  const domeDir = domeRoot ? await findChildDir(domeRoot, key).catch(() => null) : null;
  if (domeRoot && domeDir) {
    folders.push(`${DOMEGGOOK_FOLDER_NAME}\\${domeDir.name}`);
    legacyDirs.push({ parent: domeRoot, name: domeDir.name });
    const prefix = `${DOMEGGOOK_FOLDER_NAME}/${domeDir.name}`;
    const originSub = await findChildDir(domeDir.handle, ORIGINAL_FOLDER_NAME).catch(() => null);
    if (originSub) await collect(originSub.handle, `${prefix}/${originSub.name}`, "legacy", ORIGINAL_FOLDER_NAME);
    await collect(domeDir.handle, prefix, "legacy", DOMEGGOOK_SUBFOLDER_NAME, new Set([ORIGINAL_FOLDER_NAME]));
  }
  // 2026-12-22 신상등록대기(\카테고리)\모델 폴더: 사진선택으로 가져온 신상품 사진이 여기 있다. 폴더 이름이 모델명과 같거나(남녀공용 un041107 ↔ mb25041107 포함) 이름 앞에 모델명이 든 폴더의 사진 파일만 원본으로 옮긴다.
  try {
    const wantParts = modelParts(key);
    const matchesWaiting = (name: string) => {
      const lower = name.trim().toLowerCase();
      if (hasModel(lower, key)) return !hasOtherModel(lower, key);
      const have = modelParts(lower);
      if (!have || !wantParts || !sameModelParts(have, wantParts)) return false;
      const rest = lower.slice(have.code.length);
      return !/^[0-9]/.test(rest) && (!rest || /^[\s_\-(.]/.test(rest)) && !(rest.match(MODEL_CODE) || []).length;
    };
    const bases: { dir: FileSystemDirectoryHandle; prefix: string }[] = [];
    const direct = await root.getDirectoryHandle(WAITING_FOLDER_NAME).catch(() => null);
    if (direct) bases.push({ dir: direct, prefix: WAITING_FOLDER_NAME });
    else for await (const [name, entry] of (root as any).entries()) {
      if (entry.kind !== "directory" || name.startsWith(".") || name === MODEL_PARENT_NAME) continue;
      const inner = await (entry as FileSystemDirectoryHandle).getDirectoryHandle(WAITING_FOLDER_NAME).catch(() => null);
      if (inner) { bases.push({ dir: inner, prefix: `${name}/${WAITING_FOLDER_NAME}` }); break; }
    }
    for (const base of bases) {
      const candidates: { parent: FileSystemDirectoryHandle; name: string; dir: FileSystemDirectoryHandle; path: string }[] = [];
      for await (const [name, entry] of (base.dir as any).entries()) {
        if (entry.kind !== "directory" || name.startsWith(".")) continue;
        if (matchesWaiting(name)) { candidates.push({ parent: base.dir, name, dir: entry, path: `${base.prefix}/${name}` }); continue; }
        // 카테고리 폴더(귀걸이·목걸이 …) 한 단계 아래
        for await (const [childName, child] of (entry as any).entries()) {
          if (child.kind === "directory" && !childName.startsWith(".") && matchesWaiting(childName)) candidates.push({ parent: entry, name: childName, dir: child, path: `${base.prefix}/${name}/${childName}` });
        }
      }
      for (const found of candidates) {
        const before = items.length;
        await collect(found.dir, found.path, "waiting", ORIGINAL_FOLDER_NAME);
        // 사진이 아닌 파일(상품정보.txt 등)은 옮기지 않고 그대로 둔다.
        for (let i = items.length - 1; i >= before; i -= 1) if (!/\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(items[i].name)) items.splice(i, 1);
        if (items.length > before) { folders.push(found.path.replace(/\//g, "\\")); legacyDirs.push({ parent: found.parent, name: found.name }); }
      }
    }
  } catch (error) { skipped("신상등록대기", error); }
  const root02 = await descend(root, ["02", "_복합촬영·작업자료"]).catch(() => null);
  if (root02) {
    const found = new Set<string>();
    async function walk(dir: FileSystemDirectoryHandle, prefix: string) {
      try { await walkInner(dir, prefix); } catch (error) { skipped(prefix, error); }
    }
    async function walkInner(dir: FileSystemDirectoryHandle, prefix: string) {
      for await (const [name, entry] of (dir as any).entries()) {
        if (name.startsWith(".") || IGNORED_FILES.has(name.toLowerCase())) continue;
        const path = `${prefix}/${name}`;
        if (entry.kind === "directory") {
          if (!hasModel(name, key)) { await walk(entry, path); continue; }
          if (hasOtherModel(name, key)) { review.push(`폴더 ${path} (다른 모델명도 들어 있음)`); continue; }
          found.add(prefix);
          await collect(entry, path, "02", ORIGINAL_FOLDER_NAME);
        } else if (hasModel(name, key)) {
          if (hasOtherModel(name, key)) { review.push(`파일 ${path} (다른 모델명도 들어 있음)`); continue; }
          const file = await (entry as FileSystemFileHandle).getFile().catch(error => { skipped(path, error); return null; });
          if (!file) continue;
          found.add(prefix);
          items.push({ name, relPath: path, parent: dir, handle: entry, size: file.size, lastModified: file.lastModified, source: "02", dest: ORIGINAL_FOLDER_NAME });
        }
      }
    }
    await walk(root02, "02/_복합촬영·작업자료");
    for (const path of found) folders.push(path.replace(/\//g, "\\"));
  }
  return { folders, items, review, legacyDirs, similar };
}

/** 두 파일의 내용이 완전히 같은지 8MB씩 끊어 비교한다. */
async function sameContent(a: File, b: File) {
  if (a.size !== b.size) return false;
  const CHUNK = 8 * 1024 * 1024;
  for (let at = 0; at < a.size; at += CHUNK) {
    const [x, y] = await Promise.all([a.slice(at, at + CHUNK).arrayBuffer(), b.slice(at, at + CHUNK).arrayBuffer()]);
    const xa = new Uint8Array(x);
    const ya = new Uint8Array(y);
    if (xa.length !== ya.length) return false;
    for (let i = 0; i < xa.length; i++) if (xa[i] !== ya[i]) return false;
  }
  return true;
}

function uniqueName(taken: Set<string>, name: string) {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** 파일을 모델 폴더(카테고리\\모델명) 안 하위 폴더(수정·도매꾹 등)에 저장한다. 같은 이름은 새 내용으로 덮어쓴다. */
export async function writeModelFiles(model: ModelDirResult, subfolder: string, files: { name: string; blob: Blob }[]) {
  const target = await model.dir.getDirectoryHandle(subfolder, { create: true });
  for (const file of files) {
    try {
      const handle = await target.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.blob);
      await writable.close();
    } catch (e) {
      throw new Error(`${file.name} 저장 실패 (${e instanceof Error ? e.message : "알 수 없는 오류"})`);
    }
  }
  return `${model.rel}\\${subfolder}`;
}

export type MoveReport = { moved: string[]; duplicates: string[]; failed: string[]; target: string; review: string[]; removedFolders: string[]; keptFolders: string[] };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 2026-12-14 폴더가 '사실상 비었는지' 본다(읽기만 함). 윈도우가 몰래 만드는 desktop.ini·Thumbs.db 같은 숨은 파일만 있거나
 * 빈 하위 폴더만 있으면 빈 폴더로 본다. 사진 등 다른 파일이 하나라도 있으면 그 이름을 돌려준다(지우지 않음).
 */
async function emptyCheck(dir: FileSystemDirectoryHandle, prefix = ""): Promise<{ empty: boolean; leftover: string[] }> {
  const leftover: string[] = [];
  for await (const [name, entry] of (dir as any).entries()) {
    if (entry.kind === "directory") {
      const child = await emptyCheck(entry, `${prefix}${name}/`);
      leftover.push(...child.leftover);
    } else if (!IGNORED_FILES.has(name.toLowerCase())) {
      leftover.push(`${prefix}${name}`);
    }
    if (leftover.length >= 5) break;
  }
  return { empty: !leftover.length, leftover };
}

/** 사실상 빈 폴더 안의 숨은 파일·빈 하위 폴더를 지우고 폴더 자신도 지운다. 지우기 직전에 다시 확인한다. */
async function removeEmptyTree(parent: FileSystemDirectoryHandle, name: string) {
  const dir = await parent.getDirectoryHandle(name);
  for await (const [childName, entry] of (dir as any).entries()) {
    if (entry.kind === "directory") await removeEmptyTree(dir, childName);
    else if (IGNORED_FILES.has(childName.toLowerCase())) await dir.removeEntry(childName);
    else throw new Error(`파일이 있어 지우지 않음: ${childName}`);
  }
  await parent.removeEntry(name);
}

/** 폴더 안에 사진 등 파일이 하나라도 있는지(첫 파일에서 바로 멈춤). 폴더를 못 열면 있는 것으로 본다. */
async function hasAnyFile(parent: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  async function scan(dir: FileSystemDirectoryHandle): Promise<boolean> {
    for await (const [childName, entry] of (dir as any).entries()) {
      if (entry.kind === "directory") { if (await scan(entry as FileSystemDirectoryHandle)) return true; }
      else if (!IGNORED_FILES.has(childName.toLowerCase())) return true;
    }
    return false;
  }
  try { return await scan(await parent.getDirectoryHandle(name)); } catch (e) { return !(e instanceof DOMException && e.name === "NotFoundError"); }
}

/**
 * 비어 있는 폴더만 지운다(사진 등 파일이 하나라도 있으면 그대로 둔다). 지웠으면 removed: true.
 * 구글드라이브(G:)는 파일을 지운 뒤 목록에서 사라지기까지 잠깐 걸릴 수 있어 1.5초씩 최대 3번 다시 본다.
 */
async function removeIfEmpty(parent: FileSystemDirectoryHandle, name: string, tries = 3): Promise<{ removed: boolean; reason?: string }> {
  let reason = "";
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await sleep(1500);
    try {
      const dir = await parent.getDirectoryHandle(name);
      const check = await emptyCheck(dir);
      if (!check.empty) { reason = `파일이 남아 있음: ${check.leftover.join(", ")}`; continue; }
      await removeEmptyTree(parent, name);
      return { removed: true };
    } catch (e) {
      if (e instanceof DOMException && e.name === "NotFoundError") return { removed: true };
      reason = e instanceof Error ? e.message : "알 수 없는 오류";
    }
  }
  return { removed: false, reason };
}

/** 01 아래에서 지우면 안 되는 이름(공용·상위 폴더). */
const PROTECTED_01_NAMES = new Set([LEGACY_MODEL_PARENT_NAME.toLowerCase()]);

export type EmptyFolder = { parent: FileSystemDirectoryHandle; name: string; rel: string };

/**
 * 2026-12-14 '빈 폴더 정리': 01\ 와 01\_제품별\ 바로 아래 모델 폴더 중 사실상 빈 것(숨은 파일·빈 하위 폴더만)을 찾는다. 읽기만 함.
 * 01·_제품별 자체와 02 공용 폴더는 대상이 아니다.
 */
export async function findEmptyModelFolders(root: FileSystemDirectoryHandle, progress: (checked: number) => void = () => {}): Promise<EmptyFolder[]> {
  const out: EmptyFolder[] = [];
  let checked = 0;
  for (const segments of [[MODEL_PARENT_NAME], [MODEL_PARENT_NAME, LEGACY_MODEL_PARENT_NAME]]) {
    const parent = await descend(root, segments).catch(() => null);
    if (!parent) continue;
    for await (const [name, entry] of (parent as any).entries()) {
      if (entry.kind !== "directory" || name.startsWith(".")) continue;
      if (segments.length === 1 && PROTECTED_01_NAMES.has(name.toLowerCase())) continue;
      checked += 1;
      if (checked % 20 === 0) progress(checked);
      const check = await emptyCheck(entry as FileSystemDirectoryHandle).catch(() => ({ empty: false, leftover: [] }));
      if (check.empty) out.push({ parent, name, rel: [...segments, name].join("\\") });
    }
  }
  // 2026-12-16 01 밖(02·03 등)도 본다. 맨 위 폴더(01·02·03…)와 상품등록자동저장은 대상이 아니고, 그 아래에서 '안이 전부 비어 있는' 가장 큰 폴더만 올린다.
  const SKIP_TOP = new Set([MODEL_PARENT_NAME, "상품등록자동저장"]);
  async function walkEmpty(dir: FileSystemDirectoryHandle, parent: FileSystemDirectoryHandle, name: string, segments: string[], isTop: boolean): Promise<boolean> {
    let allEmpty = true;
    const emptyKids: { dir: FileSystemDirectoryHandle; name: string }[] = [];
    for await (const [childName, entry] of (dir as any).entries()) {
      if (entry.kind === "directory") {
        if (childName.startsWith(".")) { allEmpty = false; continue; }
        const childEmpty = await walkEmpty(entry as FileSystemDirectoryHandle, dir, childName, [...segments, childName], false);
        if (childEmpty) emptyKids.push({ dir: entry as FileSystemDirectoryHandle, name: childName }); else allEmpty = false;
      } else if (!IGNORED_FILES.has(childName.toLowerCase())) {
        allEmpty = false;
      }
    }
    if (allEmpty && !isTop) return true;
    // 이 폴더에 내용이 있으면, 안에서 비어 있던 하위 폴더를 각각 목록에 올린다.
    for (const kid of emptyKids) out.push({ parent: dir, name: kid.name, rel: [...segments, kid.name].join("\\") });
    return false;
  }
  try {
    for await (const [name, entry] of (root as any).entries()) {
      if (entry.kind !== "directory" || name.startsWith(".") || SKIP_TOP.has(name)) continue;
      checked += 1;
      progress(checked);
      await walkEmpty(entry as FileSystemDirectoryHandle, root, name, [name], true).catch(() => false);
    }
  } catch { /* 01 쪽 결과는 그대로 돌려준다 */ }
  progress(checked);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** 찾은 빈 폴더를 지운다. 지우기 직전에 다시 비었는지 확인하고, 그 사이 파일이 생겼으면 건너뛴다. */
export async function removeEmptyModelFolders(list: EmptyFolder[], progress: (done: number, total: number) => void = () => {}) {
  const removed: string[] = [];
  const skipped: string[] = [];
  let done = 0;
  for (const item of list) {
    progress(done, list.length);
    done += 1;
    try {
      const dir = await item.parent.getDirectoryHandle(item.name);
      const check = await emptyCheck(dir);
      if (!check.empty) { skipped.push(`${item.rel} (파일이 생겨 건너뜀: ${check.leftover.join(", ")})`); continue; }
      await removeEmptyTree(item.parent, item.name);
      removed.push(item.rel);
    } catch (e) {
      if (e instanceof DOMException && e.name === "NotFoundError") { removed.push(`${item.rel} (이미 없음)`); continue; }
      skipped.push(`${item.rel} (${e instanceof Error ? e.message : "알 수 없는 오류"})`);
    }
  }
  progress(list.length, list.length);
  return { removed, skipped };
}

/**
 * 파일을 모델 폴더(카테고리\\모델명)의 (원본|수정|도매꾹) 으로 이동한다(항목의 dest 기준, 없으면 원본).
 * 복사본 크기·내용이 같다고 확인된 파일만 원본을 지운다. 하나라도 실패하면 그 파일의 원본은 그대로 둔다.
 * 예전 폴더(제품이미지수정·도매꾹 상세이미지)는 안이 완전히 비었을 때만 지운다.
 */
export async function moveOriginals(
  modelResult: ModelDirResult,
  items: OriginalItem[],
  progress: (done: number, total: number) => void = () => {},
  review: string[] = [],
  legacyDirs: ScanResult["legacyDirs"] = []
): Promise<MoveReport> {
  const { dir: modelDir, rel } = modelResult;
  type Dest = { dir: FileSystemDirectoryHandle; existing: { name: string; size: number; handle: FileSystemFileHandle }[]; taken: Set<string> };
  const dests = new Map<string, Dest>();
  async function destFor(name: string): Promise<Dest> {
    const cached = dests.get(name);
    if (cached) return cached;
    const dir = await modelDir.getDirectoryHandle(name, { create: true });
    const existing: Dest["existing"] = [];
    for await (const [entryName, entry] of (dir as any).entries()) {
      if (entry.kind === "file") existing.push({ name: entryName, size: (await (entry as FileSystemFileHandle).getFile()).size, handle: entry });
    }
    const made = { dir, existing, taken: new Set(existing.map(item => item.name.toLowerCase())) };
    dests.set(name, made);
    return made;
  }
  const report: MoveReport = { moved: [], duplicates: [], failed: [], target: `${rel}\\(${[...new Set(items.map(item => item.dest || ORIGINAL_FOLDER_NAME))].join("·") || ORIGINAL_FOLDER_NAME})`, review, removedFolders: [], keptFolders: [] };
  let done = 0;
  for (const item of items) {
    progress(done, items.length);
    done += 1;
    const destName = item.dest || ORIGINAL_FOLDER_NAME;
    try {
      const target = await destFor(destName);
      const source = await item.handle.getFile();
      if (source.size !== item.size || source.lastModified !== item.lastModified) throw new Error("확인 뒤에 원본이 바뀌어 건너뜀(그대로 둠)");
      let duplicateOf: string | null = null;
      for (const other of target.existing) {
        if (other.size === source.size && await sameContent(source, await other.handle.getFile())) { duplicateOf = other.name; break; }
      }
      if (duplicateOf) {
        const again = await item.handle.getFile();
        if (again.size !== source.size || again.lastModified !== source.lastModified) throw new Error("확인 중 원본이 바뀌어 지우지 않음");
        await item.parent.removeEntry(item.name);
        report.duplicates.push(`${item.relPath} (${destName}/${duplicateOf}와 같은 파일이라 중복 정리)`);
        continue;
      }
      const targetName = uniqueName(target.taken, item.name);
      const targetHandle = await target.dir.getFileHandle(targetName, { create: true });
      const writable = await targetHandle.createWritable();
      await writable.write(source);
      await writable.close();
      const written = await targetHandle.getFile();
      if (!await sameContent(source, written)) {
        await target.dir.removeEntry(targetName).catch(() => undefined);
        throw new Error("복사본 확인에 실패해 원본을 그대로 둠");
      }
      const again = await item.handle.getFile();
      if (again.size !== source.size || again.lastModified !== source.lastModified) throw new Error("복사 중 원본이 바뀌어 원본을 지우지 않음(복사본은 남음)");
      await item.parent.removeEntry(item.name);
      target.taken.add(targetName.toLowerCase());
      target.existing.push({ name: targetName, size: source.size, handle: targetHandle });
      report.moved.push(targetName === item.name ? `${item.relPath} → ${destName}` : `${item.relPath} → ${destName}/${targetName}`);
    } catch (e) {
      // 2026-12-18 원본 파일이 사라졌는데 같은 이름·크기 파일이 이미 도착 폴더에 있으면 실패가 아니라 '이미 옮겨짐'(다른 저장이 먼저 옮김)으로 본다.
      if (e instanceof DOMException && e.name === "NotFoundError") {
        const target = dests.get(destName);
        let present = false;
        try {
          const fresh = target ? await target.dir.getFileHandle(item.name).catch(() => null) : null;
          if (fresh && (await fresh.getFile()).size === item.size) present = true;
          else if (target && [...target.taken].some(name => name.startsWith(item.name.replace(/\.[^.]+$/, "").toLowerCase() + "_"))) {
            for await (const [entryName, entry] of (target.dir as any).entries()) {
              if (entry.kind === "file" && entryName.toLowerCase().startsWith(item.name.replace(/\.[^.]+$/, "").toLowerCase()) && (await (entry as FileSystemFileHandle).getFile()).size === item.size) { present = true; break; }
            }
          }
        } catch { /* 확인 실패는 실패로 둔다 */ }
        if (present) { report.duplicates.push(`${item.relPath} (이미 ${destName}에 옮겨져 있음)`); continue; }
      }
      report.failed.push(`${item.relPath}: ${e instanceof Error ? e.message : "알 수 없는 오류"}`);
    }
  }
  progress(items.length, items.length);
  // 2026-12-14 원래 폴더(01 모델 폴더·예전 폴더)는 사진이 하나도 안 남았을 때만 지운다. 남았으면 이유를 기록한다.
  for (const legacy of legacyDirs) {
    if (PROTECTED_01_NAMES.has(legacy.name.toLowerCase()) || [MODEL_PARENT_NAME, "02"].includes(legacy.name)) continue;
    const result = await removeIfEmpty(legacy.parent, legacy.name);
    if (result.removed) report.removedFolders.push(legacy.name);
    else report.keptFolders.push(`${legacy.name} (${result.reason || "비어 있지 않음"})`);
    // 2026-12-16 방금 비운 폴더의 윗단계 폴더가 완전히 비었을 때만 위로 올라가며 지운다(맨 위 폴더·_제품별은 대상 아님, 파일이 있으면 바로 멈춤).
    if (result.removed) {
      for (const up of legacy.ups || []) {
        if (await hasAnyFile(up.parent, up.name)) break;
        const upResult = await removeIfEmpty(up.parent, up.name, 1);
        if (!upResult.removed) break;
        report.removedFolders.push(`${up.name} (윗단계)`);
      }
    }
  }
  await appendMoveLog(modelDir, report).catch(() => undefined);
  return report;
}

async function appendMoveLog(modelDir: FileSystemDirectoryHandle, report: MoveReport) {
  const handle = await modelDir.getFileHandle(LOG_FILE_NAME, { create: true });
  const before = await (await handle.getFile()).text();
  const stamp = new Date().toLocaleString("ko-KR");
  const lines = [
    `[${stamp}] 이미지 정리 · 이동 ${report.moved.length} · 중복정리 ${report.duplicates.length} · 실패 ${report.failed.length}`,
    ...report.moved.map(line => `  이동: ${line}`),
    ...report.duplicates.map(line => `  중복: ${line}`),
    ...report.failed.map(line => `  실패(원본 그대로): ${line}`),
    ...report.review.map(line => `  확인 필요(옮기지 않음): ${line}`),
    ...report.removedFolders.map(line => `  빈 원래 폴더 삭제: ${line}`),
    ...report.keptFolders.map(line => `  원래 폴더 남김: ${line}`),
    "",
  ];
  const writable = await handle.createWritable();
  await writable.write(before + lines.join("\n") + "\n");
  await writable.close();
}

/** 도매꾹용 상세이미지 분할: 세로 조각 높이(px)와 JPEG 화질. */
export const DETAIL_SPLIT_HEIGHT = 1200;
export const DETAIL_SPLIT_QUALITY = 0.95;

/** 조각 경계 계산(테스트용으로 따로 둔다): [시작 y, 높이] 목록. 마지막 조각은 남은 높이만큼. */
export function detailSplitRanges(totalHeight: number, pieceHeight = DETAIL_SPLIT_HEIGHT): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < totalHeight; y += pieceHeight) out.push([y, Math.min(pieceHeight, totalHeight - y)]);
  return out;
}

export function detailSplitName(model: string, index: number) {
  return `${model}_${String(index + 1).padStart(2, "0")}.jpg`;
}

/**
 * 2026-12-11 긴 상세이미지(모델명.jpg)를 가로 그대로, 세로 1200px씩 잘라 모델명_01.jpg, 모델명_02.jpg … 로 만든다.
 * 브라우저 캔버스에서 JPEG 95로 만든다. 원본 blob은 바꾸지 않는다.
 */
export async function splitDetailImage(blob: Blob, model: string, pieceHeight = DETAIL_SPLIT_HEIGHT): Promise<{ name: string; blob: Blob }[]> {
  const bitmap = await createImageBitmap(blob);
  try {
    const pieces: { name: string; blob: Blob }[] = [];
    const ranges = detailSplitRanges(bitmap.height, pieceHeight);
    for (let i = 0; i < ranges.length; i++) {
      const [y, h] = ranges[i];
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, y, bitmap.width, h, 0, 0, bitmap.width, h);
      const piece = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", DETAIL_SPLIT_QUALITY));
      if (!piece) throw new Error(`${detailSplitName(model, i)} 만들기 실패`);
      pieces.push({ name: detailSplitName(model, i), blob: piece });
    }
    return pieces;
  } finally {
    bitmap.close();
  }
}

/** 모델 폴더의 하위 폴더에서 파일 하나를 읽는다(이름 대소문자 무시). 없으면 null. */
export async function readModelFile(model: ModelDirResult, subfolder: string, fileName: string): Promise<File | null> {
  const dir = await model.dir.getDirectoryHandle(subfolder).catch(() => null);
  if (!dir) return null;
  const key = fileName.toLowerCase();
  for await (const [name, entry] of (dir as any).entries()) {
    if (entry.kind === "file" && name.toLowerCase() === key) return (entry as FileSystemFileHandle).getFile();
  }
  return null;
}

/** 다시 저장해 조각 수가 줄었을 때 남는 예전 조각(모델명_NN.jpg, NN > keep)을 지운다. 지운 파일 이름을 돌려준다. */
async function listStaleDetailPieces(dir: FileSystemDirectoryHandle, modelName: string, keep: number) {
  const prefix = `${modelName.toLowerCase()}_`;
  const stale: string[] = [];
  for await (const [name, entry] of (dir as any).entries()) {
    if (entry.kind !== "file") continue;
    const lower = name.toLowerCase();
    if (!lower.startsWith(prefix) || !lower.endsWith(".jpg")) continue;
    const num = lower.slice(prefix.length, -4);
    if (/^\d{2,}$/.test(num) && Number(num) > keep) stale.push(name);
  }
  return stale;
}

export async function removeStaleDetailPieces(model: ModelDirResult, subfolder: string, modelName: string, keep: number) {
  const dir = await model.dir.getDirectoryHandle(subfolder).catch(() => null);
  if (!dir) return [];
  const stale = await listStaleDetailPieces(dir, modelName, keep);
  for (const name of stale) await dir.removeEntry(name).catch(() => undefined);
  return stale;
}

/** 2026-12-14 덮어쓰기 전에 바뀌기 전 파일을 보관하는 폴더(모델 폴더 안). */
export const DOMEGGOOK_BACKUP_FOLDER_NAME = "도매꾹_이전파일";

export type ModelFileDiff = { added: string[]; changed: string[]; same: string[]; stale: string[] };

async function sameBlob(a: Blob, b: Blob) {
  if (a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const ua = new Uint8Array(x), ub = new Uint8Array(y);
  for (let i = 0; i < ua.length; i += 1) if (ua[i] !== ub[i]) return false;
  return true;
}

/**
 * 2026-12-14 저장하기 전에(읽기만 함) 폴더에 이미 있는 파일과 비교한다.
 * added=새 파일, changed=같은 이름인데 내용이 다름(덮어씀), same=똑같음, stale=조각 수가 줄어 지워질 예전 조각.
 */
export async function diffModelFiles(model: ModelDirResult, subfolder: string, files: { name: string; blob: Blob }[], modelName: string, keepPieces: number | null): Promise<ModelFileDiff> {
  const diff: ModelFileDiff = { added: [], changed: [], same: [], stale: [] };
  const dir = await model.dir.getDirectoryHandle(subfolder).catch(() => null);
  if (!dir) { diff.added = files.map(file => file.name); return diff; }
  for (const file of files) {
    const handle = await dir.getFileHandle(file.name).catch(() => null);
    if (!handle) { diff.added.push(file.name); continue; }
    const existing = await handle.getFile().catch(() => null);
    if (existing && await sameBlob(existing, file.blob)) diff.same.push(file.name);
    else diff.changed.push(file.name);
  }
  if (keepPieces !== null) diff.stale = await listStaleDetailPieces(dir, modelName, keepPieces);
  return diff;
}

/** 2026-12-14 덮어쓰거나 지울 파일을 먼저 모델명\도매꾹_이전파일\시각\ 에 복사해 둔다. 복사한 폴더 경로를 돌려준다. */
export async function backupModelFiles(model: ModelDirResult, subfolder: string, names: string[], stamp: string) {
  if (!names.length) return "";
  const dir = await model.dir.getDirectoryHandle(subfolder);
  const backupRoot = await model.dir.getDirectoryHandle(DOMEGGOOK_BACKUP_FOLDER_NAME, { create: true });
  const target = await backupRoot.getDirectoryHandle(stamp, { create: true });
  for (const name of names) {
    const file = await (await dir.getFileHandle(name)).getFile();
    const handle = await target.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(file);
    await writable.close();
  }
  return `${model.rel}\\${DOMEGGOOK_BACKUP_FOLDER_NAME}\\${stamp}`;
}

/** 도매꾹 썸네일 파일 이름: 모델명_썸네일.jpg */
export function domeThumbName(model: string) {
  return `${model}_썸네일.jpg`;
}

/** 사진을 정사각형(최소 1000×1000, 더 크면 그 크기 유지)으로 만들고 남는 여백은 흰색으로 채운다. 사진은 잘리지 않는다. JPEG 95. */
export async function makeDomeThumbBlob(dataUrl: string): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("썸네일 사진을 읽지 못했습니다."));
    el.src = dataUrl;
  });
  const side = Math.max(1000, img.naturalWidth, img.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, side, side);
  const scale = Math.min(side / img.naturalWidth, side / img.naturalHeight);
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  ctx.drawImage(img, Math.round((side - w) / 2), Math.round((side - h) / 2), w, h);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", DETAIL_SPLIT_QUALITY));
  if (!blob) throw new Error("썸네일 만들기 실패");
  return blob;
}
