// 2026-12-29 '저장해 두기' → '모두 파일 만들기': 화면에서 확인을 끝낸 상품을 이 컴퓨터에 보관했다가 한 번에 저장한다.
// '전체 파일 저장'도 같은 writeSheetAndFiles·saveKeptAiPhotos를 쓴다(저장 방식은 한 곳).
import { dataUrlToBlob, syncProductDbToGoogleSheet, type CollectInput, type ProductDbFile } from "./files";
import { assertProductDbFilesWritable, ensureProductFolderTree, writeProductDbFiles } from "./fs";
import type { ProductDraftRecord } from "@/lib/drafts/idb";
import { deleteKeptPhotos, getKeptPhotosForModel } from "@/lib/image-generator/kept-photos";
import { deleteAiResults, listAiResults } from "@/lib/image-generator/ai-results";

export type ProductSaveJob = {
  /** 모델명 소문자(대기목록에서 한 모델은 하나) */
  key: string;
  model: string;
  category: string;
  savedAt: number;
  /** 기존 모델에 새 컬러만 추가 */
  colorAdd: boolean;
  /** 같은 이름 파일 덮어쓰기(재등록이거나 확인창에서 승인) */
  overwrite: boolean;
  input: CollectInput;
  files: ProductDbFile[];
  skipped: string[];
  snapshot?: ProductDraftRecord;
  /** 시트 저장까지 끝났으면 그 결과 문구. 다시 실행할 때 시트는 건너뛴다. */
  sheetDone?: string;
  error?: string;
};

const DB_NAME = "noidb-batch-save";
const STORE = "jobs";

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: "key" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const jobKey = (model: string) => model.trim().toLowerCase();
export async function listSaveJobs() {
  const jobs = await run<ProductSaveJob[]>("readonly", store => store.getAll());
  return jobs.sort((a, b) => a.savedAt - b.savedAt);
}
export const putSaveJob = (job: ProductSaveJob) => run("readwrite", store => store.put(job));
export const deleteSaveJob = (model: string) => run("readwrite", store => store.delete(jobKey(model)));

/** 구글시트 → 상품 폴더 순서로 저장한다. 실패하면 오류를 던진다. */
export async function writeSheetAndFiles(
  root: FileSystemDirectoryHandle,
  job: Pick<ProductSaveJob, "model" | "category" | "colorAdd" | "overwrite" | "input" | "files" | "sheetDone">,
  onSheetDone?: (message: string) => Promise<unknown>,
) {
  const { model, category, files } = job;
  const today = new Date();
  // 새 컬러만 추가: 기존 모델 폴더의 파일은 덮어쓰지 않도록 새 폴더(모델명_컬러추가_월일)에 저장한다.
  const folder = job.colorAdd ? `${model}_컬러추가_${String(today.getMonth() + 1).padStart(2, "0")}${String(today.getDate()).padStart(2, "0")}` : model;
  // 파일 충돌 여부를 Google 시트 변경보다 먼저 확인하여 기존 상품과 시트가 모두 보존되게 한다.
  if (!job.colorAdd && !job.overwrite && !job.sheetDone) await assertProductDbFilesWritable(root, category, model, files);
  let syncMessage = job.sheetDone || "";
  if (!syncMessage) {
    const sync = await syncProductDbToGoogleSheet(job.input, job.colorAdd ? { addColorsOnly: true } : {});
    if (!sync.ok) throw new Error(`${sync.message} · 상품 폴더는 변경하지 않았습니다.`);
    syncMessage = sync.message;
    await onSheetDone?.(syncMessage);
  }
  const saved = await writeProductDbFiles(root, category, folder, files, job.colorAdd ? {} : { overwriteExisting: job.overwrite || Boolean(job.sheetDone) });
  return { saved, folder, syncMessage };
}

/**
 * 2026-12-24 보관한 AI 사진을 모델명 폴더\AI편집본에 저장한다. 파일이 실제로 써진 것을 확인한 사진만 보관 목록에서 지우고, 실패한 사진은 남긴다.
 */
export async function saveKeptAiPhotos(root: FileSystemDirectoryHandle, category: string, model: string) {
  const savedImages = new Set<string>();
  let note = "";
  let forgottenIds: string[] = [];
  try {
    const keptList = await getKeptPhotosForModel(model);
    if (keptList.length) {
      const modelDir = await ensureProductFolderTree(root, category, model);
      const target = await modelDir.getDirectoryHandle("AI편집본", { create: true });
      const used = new Set<string>();
      for await (const [name] of (target as any).entries()) used.add(String(name).toLowerCase());
      const okIds: string[] = [];
      const failed: string[] = [];
      let seq = 0;
      for (const item of keptList) {
        try {
          const blob = dataUrlToBlob(item.source || item.dataUrl);
          const ext = blob.type.includes("png") ? "png" : blob.type.includes("webp") ? "webp" : "jpg";
          let name = "";
          do { seq += 1; name = `${model.trim()}_AI편집_${String(seq).padStart(2, "0")}.${ext}`; } while (used.has(name.toLowerCase()));
          used.add(name.toLowerCase());
          const handle = await target.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          const written = await handle.getFile();
          if (written.size !== blob.size) throw new Error("크기 확인 실패");
          okIds.push(item.id);
        } catch (e) {
          failed.push(`${item.fileName}(${e instanceof Error ? e.message : "저장 실패"})`);
        }
      }
      await deleteKeptPhotos(okIds);
      // 2026-12-28 AI편집본에 저장한 사진은 자동 목록에서도 뺀다.
      for (const value of keptList.filter(item => okIds.includes(item.id)).flatMap(item => [item.dataUrl, item.source])) if (value) savedImages.add(value);
      const doneRows = (await listAiResults(model)).filter(row => savedImages.has(row.dataUrl) || savedImages.has(row.source));
      forgottenIds = doneRows.map(row => row.id);
      await deleteAiResults(forgottenIds);
      note = `AI편집본 ${okIds.length}장 저장 → ${category}/${model}/AI편집본/` + (failed.length ? ` · 저장 못한 ${failed.length}장은 보관 목록에 남겼습니다: ${failed.join(", ")}` : " · 보관 목록에서는 지웠습니다");
    }
  } catch (e) {
    note = `AI편집본 저장 실패: ${e instanceof Error ? e.message : "알 수 없는 오류"}(보관한 사진은 목록에 그대로 있습니다)`;
  }
  return { note, savedImages, forgottenIds };
}
