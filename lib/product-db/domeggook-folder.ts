import { ensureReadWritePermission, loadDomeggookRoot, saveDomeggookRoot } from "./idb";

/**
 * 2026-12-08 도매꾹용 저장: ★전체제품사진\도매꾹 상세이미지\모델명\ 에 파일을 저장하고,
 * 같은 모델의 기존 원본 사진(★전체제품사진\01\_제품별\모델명 안)을 모델명\원본\ 으로 '이동'한다.
 * 이동은 복사 → 크기·내용 확인 → 원본 삭제 순서이며, 확인이 끝난 파일만 지운다.
 */
export const PHOTO_ROOT_NAME = "★전체제품사진";
export const DOMEGGOOK_FOLDER_NAME = "도매꾹 상세이미지";
export const ORIGINAL_FOLDER_NAME = "원본";
const LOG_FILE_NAME = "원본이동기록.txt";
const IGNORED_FILES = new Set(["desktop.ini", "thumbs.db", ".ds_store"]);

export function safeModelFolderName(name: string) {
  return name.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").trim();
}

export type DomeggookRootResult = { root: FileSystemDirectoryHandle } | { cancelled: true } | { error: string };

/** 클릭 직후 맨 처음에 불러야 한다(폴더 선택·권한 창은 사용자가 누른 직후에만 열린다). */
export async function prepareDomeggookRoot(): Promise<DomeggookRootResult> {
  try {
    const stored = await loadDomeggookRoot().catch(() => null);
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
  /** 01 = 01\\_제품별 모델 폴더, 02 = 02 복합촬영·작업자료 */
  source: "01" | "02";
};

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

export type ScanResult = { folders: string[]; items: OriginalItem[]; review: string[] };

/**
 * 이동 대상 찾기(읽기만 함).
 * 01\_제품별: 이름이 모델명과 정확히 같은(대소문자만 무시) 폴더의 파일 전부.
 * 02\_복합촬영·작업자료: 폴더명·파일명에 모델명이 경계까지 맞게 들어간 것만. 다른 모델번호가 함께 든 이름은 옮기지 않고 review(확인 필요)로 돌려준다.
 */
export async function scanOriginals(root: FileSystemDirectoryHandle, model: string): Promise<ScanResult> {
  const folders: string[] = [];
  const items: OriginalItem[] = [];
  const review: string[] = [];
  const key = model.trim().toLowerCase();
  if (!key) return { folders, items, review };
  async function collect(dir: FileSystemDirectoryHandle, prefix: string, source: "01" | "02") {
    for await (const [name, entry] of (dir as any).entries()) {
      if (name.startsWith(".") || IGNORED_FILES.has(name.toLowerCase())) continue;
      if (entry.kind === "directory") { await collect(entry, `${prefix}/${name}`, source); continue; }
      const file = await (entry as FileSystemFileHandle).getFile();
      items.push({ name, relPath: `${prefix}/${name}`, parent: dir, handle: entry, size: file.size, lastModified: file.lastModified, source });
    }
  }
  const parent01 = await descend(root, ["01", "_제품별"]).catch(() => null);
  if (parent01) {
    for await (const [name, entry] of (parent01 as any).entries()) {
      if (entry.kind !== "directory" || name.toLowerCase() !== key) continue;
      folders.push(`01\\_제품별\\${name}`);
      await collect(entry, `01/_제품별/${name}`, "01");
    }
  }
  const root02 = await descend(root, ["02", "_복합촬영·작업자료"]).catch(() => null);
  if (root02) {
    const found = new Set<string>();
    async function walk(dir: FileSystemDirectoryHandle, prefix: string) {
      for await (const [name, entry] of (dir as any).entries()) {
        if (name.startsWith(".") || IGNORED_FILES.has(name.toLowerCase())) continue;
        const path = `${prefix}/${name}`;
        if (entry.kind === "directory") {
          if (!hasModel(name, key)) { await walk(entry, path); continue; }
          if (hasOtherModel(name, key)) { review.push(`폴더 ${path} (다른 모델명도 들어 있음)`); continue; }
          found.add(prefix);
          await collect(entry, path, "02");
        } else if (hasModel(name, key)) {
          if (hasOtherModel(name, key)) { review.push(`파일 ${path} (다른 모델명도 들어 있음)`); continue; }
          const file = await (entry as FileSystemFileHandle).getFile();
          found.add(prefix);
          items.push({ name, relPath: path, parent: dir, handle: entry, size: file.size, lastModified: file.lastModified, source: "02" });
        }
      }
    }
    await walk(root02, "02/_복합촬영·작업자료");
    for (const path of found) folders.push(path.replace(/\//g, "\\"));
  }
  return { folders, items, review };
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

/** 생성한 파일(대표이미지·썸네일·상세·라벨 등)을 ★전체제품사진\도매꾹 상세이미지\모델명\ 에 저장한다. 같은 이름은 새 내용으로 덮어쓴다. */
export async function writeDomeggookFiles(root: FileSystemDirectoryHandle, model: string, files: { name: string; blob: Blob }[]) {
  const modelDir = await (await root.getDirectoryHandle(DOMEGGOOK_FOLDER_NAME, { create: true })).getDirectoryHandle(safeModelFolderName(model), { create: true });
  for (const file of files) {
    try {
      const handle = await modelDir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.blob);
      await writable.close();
    } catch (e) {
      throw new Error(`${file.name} 저장 실패 (${e instanceof Error ? e.message : "알 수 없는 오류"})`);
    }
  }
  return `${root.name}\\${DOMEGGOOK_FOLDER_NAME}\\${safeModelFolderName(model)}`;
}

export type MoveReport = { moved: string[]; duplicates: string[]; failed: string[]; target: string; review: string[] };

/** 원본을 모델명\원본\ 으로 이동한다. 복사본 크기·내용이 같다고 확인된 파일만 원본을 지운다. 하나라도 실패하면 그 파일의 원본은 그대로 둔다. */
export async function moveOriginals(
  root: FileSystemDirectoryHandle,
  model: string,
  items: OriginalItem[],
  progress: (done: number, total: number) => void = () => {},
  review: string[] = []
): Promise<MoveReport> {
  const folderName = safeModelFolderName(model);
  const modelDir = await (await root.getDirectoryHandle(DOMEGGOOK_FOLDER_NAME, { create: true })).getDirectoryHandle(folderName, { create: true });
  const originDir = await modelDir.getDirectoryHandle(ORIGINAL_FOLDER_NAME, { create: true });
  const existing: { name: string; size: number; handle: FileSystemFileHandle }[] = [];
  for await (const [name, entry] of (originDir as any).entries()) {
    if (entry.kind === "file") existing.push({ name, size: (await (entry as FileSystemFileHandle).getFile()).size, handle: entry });
  }
  const taken = new Set(existing.map(item => item.name.toLowerCase()));
  const report: MoveReport = { moved: [], duplicates: [], failed: [], target: `${root.name}\\${DOMEGGOOK_FOLDER_NAME}\\${folderName}\\${ORIGINAL_FOLDER_NAME}`, review };
  let done = 0;
  for (const item of items) {
    progress(done, items.length);
    done += 1;
    try {
      const source = await item.handle.getFile();
      if (source.size !== item.size || source.lastModified !== item.lastModified) throw new Error("확인 뒤에 원본이 바뀌어 건너뜀(그대로 둠)");
      let duplicateOf: string | null = null;
      for (const other of existing) {
        if (other.size === source.size && await sameContent(source, await other.handle.getFile())) { duplicateOf = other.name; break; }
      }
      if (duplicateOf) {
        const again = await item.handle.getFile();
        if (again.size !== source.size || again.lastModified !== source.lastModified) throw new Error("확인 중 원본이 바뀌어 지우지 않음");
        await item.parent.removeEntry(item.name);
        report.duplicates.push(`${item.relPath} (원본/${duplicateOf}와 같은 파일이라 중복 정리)`);
        continue;
      }
      const targetName = uniqueName(taken, item.name);
      const targetHandle = await originDir.getFileHandle(targetName, { create: true });
      const writable = await targetHandle.createWritable();
      await writable.write(source);
      await writable.close();
      const written = await targetHandle.getFile();
      if (!await sameContent(source, written)) {
        await originDir.removeEntry(targetName).catch(() => undefined);
        throw new Error("복사본 확인에 실패해 원본을 그대로 둠");
      }
      const again = await item.handle.getFile();
      if (again.size !== source.size || again.lastModified !== source.lastModified) throw new Error("복사 중 원본이 바뀌어 원본을 지우지 않음(복사본은 남음)");
      await item.parent.removeEntry(item.name);
      taken.add(targetName.toLowerCase());
      existing.push({ name: targetName, size: source.size, handle: targetHandle });
      report.moved.push(targetName === item.name ? item.relPath : `${item.relPath} → 원본/${targetName}`);
    } catch (e) {
      report.failed.push(`${item.relPath}: ${e instanceof Error ? e.message : "알 수 없는 오류"}`);
    }
  }
  progress(items.length, items.length);
  await appendMoveLog(modelDir, report).catch(() => undefined);
  return report;
}

async function appendMoveLog(modelDir: FileSystemDirectoryHandle, report: MoveReport) {
  const handle = await modelDir.getFileHandle(LOG_FILE_NAME, { create: true });
  const before = await (await handle.getFile()).text();
  const stamp = new Date().toLocaleString("ko-KR");
  const lines = [
    `[${stamp}] 원본 이동 · 이동 ${report.moved.length} · 중복정리 ${report.duplicates.length} · 실패 ${report.failed.length}`,
    ...report.moved.map(line => `  이동: ${line}`),
    ...report.duplicates.map(line => `  중복: ${line}`),
    ...report.failed.map(line => `  실패(원본 그대로): ${line}`),
    ...report.review.map(line => `  확인 필요(옮기지 않음): ${line}`),
    "",
  ];
  const writable = await handle.createWritable();
  await writable.write(before + lines.join("\n") + "\n");
  await writable.close();
}
