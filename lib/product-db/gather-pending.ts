/**
 * 2026-12-29 전체제품사진이 연결되지 않아 건너뛴 '사진 모으기'를 잊지 않도록 적어 두고 나중에 모은다.
 * 목록은 상품등록자동저장 안(.사진모으기대기 폴더, 모델 1개 = 파일 1개)에 있어 구글드라이브로 다른 PC에도 전달된다.
 */
import { assertProductDbRoot } from "./idb";
import { ensureProductFolderTree } from "./fs";
import { moveOriginals, safeModelFolderName, scanOriginals } from "./domeggook-folder";

const PENDING_DIR = ".사진모으기대기";
const EMPTY_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export async function markGatherPending(dbRoot: FileSystemDirectoryHandle, category: string, model: string) {
  assertProductDbRoot(dbRoot);
  const name = safeModelFolderName(model);
  if (!name || !category) return;
  const dir = await dbRoot.getDirectoryHandle(PENDING_DIR, { create: true });
  const file = await dir.getFileHandle(`${name}.txt`, { create: true });
  const writable = await file.createWritable();
  await writable.write(`${category}\n${model.trim()}\n`);
  await writable.close();
}

export async function clearGatherPending(dbRoot: FileSystemDirectoryHandle, model: string) {
  const dir = await dbRoot.getDirectoryHandle(PENDING_DIR).catch(() => null);
  await dir?.removeEntry(`${safeModelFolderName(model)}.txt`).catch(() => undefined);
}

export async function listGatherPending(dbRoot: FileSystemDirectoryHandle) {
  const list: { category: string; model: string; markedAt: number }[] = [];
  const dir = await dbRoot.getDirectoryHandle(PENDING_DIR).catch(() => null);
  if (!dir) return list;
  for await (const [name, entry] of (dir as any).entries()) {
    if (entry.kind !== "file" || !name.endsWith(".txt")) continue;
    const file = await (entry as FileSystemFileHandle).getFile();
    const [category, model] = (await file.text()).split("\n").map(line => line.trim());
    if (category && model) list.push({ category, model, markedAt: file.lastModified });
  }
  return list;
}

/**
 * 적어 둔 모델의 사진을 모은다. 이름이 정확히 같은 01 폴더 사진만 있으면 바로 옮기고, 02·옛 폴더가 섞이면 confirm으로 묻는다.
 * 이름이 비슷하기만 한 폴더는 옮기지 않고 목록에 남긴다. 옮기지 못한 모델도 남긴다.
 */
export async function gatherPendingOriginals(
  photoRoot: FileSystemDirectoryHandle,
  dbRoot: FileSystemDirectoryHandle,
  options: { skip?: string; confirm: (message: string) => boolean; progress: (message: string) => void }
): Promise<{ note: string; log: string[] }> {
  const notes: string[] = [];
  const log: string[] = [];
  const skip = (options.skip || "").trim().toLowerCase();
  for (const { category, model, markedAt } of await listGatherPending(dbRoot)) {
    if (model.toLowerCase() === skip) continue;
    try {
      options.progress(`밀린 사진을 찾고 있습니다... ${model}`);
      const scan = await scanOriginals(photoRoot, model);
      log.push(...scan.review.map(line => `${model} 확인 필요(옮기지 않음): ${line}`));
      if (scan.similar.length && !scan.items.some(item => item.source === "01")) {
        notes.push(`${model} 이름이 비슷한 폴더만 있어 남겨 둠`);
        continue;
      }
      if (!scan.items.length) {
        // 다른 PC의 사진이 구글드라이브에 아직 안 올라왔을 수 있어 며칠은 남겨 둔다.
        if (!scan.review.length && Date.now() - markedAt > EMPTY_KEEP_MS) await clearGatherPending(dbRoot, model);
        continue;
      }
      if (!scan.items.every(item => item.source === "01") && !options.confirm(
        `밀린 사진 모으기: ${model} 사진 ${scan.items.length}개를 상품등록자동저장\\${category}\\${model} 안으로 옮길까요?\n출처: ${scan.folders.join(" / ")}\n\n(취소하면 옮기지 않고 목록에서 뺍니다.)`
      )) {
        await clearGatherPending(dbRoot, model);
        notes.push(`${model} 옮기지 않음`);
        continue;
      }
      const dir = await ensureProductFolderTree(dbRoot, category, model);
      const report = await moveOriginals({ dir, rel: `${category}\\${model}` }, scan.items, (done, total) => options.progress(`밀린 사진을 모으고 있습니다... ${model} ${done}/${total}`), scan.review, scan.legacyDirs);
      log.push(
        ...report.moved.map(line => `이동: ${line}`),
        ...report.duplicates.map(line => `중복정리: ${line}`),
        ...report.failed.map(line => `실패(원본 그대로): ${line}`),
      );
      notes.push(`${model} 이동 ${report.moved.length}${report.failed.length ? ` · 실패 ${report.failed.length}` : ""}`);
      if (!report.failed.length) await clearGatherPending(dbRoot, model);
    } catch (e) {
      notes.push(`${model} 실패(${e instanceof Error ? e.message : "알 수 없는 오류"})`);
    }
  }
  return { note: notes.length ? `밀린 사진 모으기: ${notes.join(", ")}` : "", log };
}
