// 2026-12-17 묶음 견적서로 쿠팡 대량등록 자동 입력.
// 묶음 안 모델 폴더의 이미지·라벨을 모두 모아 확장(noidb-supplier-sync 1.5.0~)에 한 번에 맡긴다. 1,000 SKU행이 넘으면 묶음을 나눠 차례로 진행한다.
import { findDbModelDir } from "@/lib/product-db/domeggook-folder";

export type BundleRecord = { model: string; skuCount?: number; payload: unknown };
export type BundleResult = { ok: boolean; message: string };
type ExtStatus = { status: string; message: string };

const SENT_KEY = "noidb-bundle-registered";
const IMAGE_RE = /\.(jpe?g|png)$/i;
const LABEL_RE = /^라벨_.+\.(jpe?g|png)$/i;
const MAX_ROWS = 1000;

function readSent(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SENT_KEY) || "{}") || {}; } catch { return {}; }
}
function markSent(sig: string, models: string[] = []) {
  try { const all = readSent(); all[sig] = new Date().toISOString(); localStorage.setItem(SENT_KEY, JSON.stringify(all)); } catch { /* 기록을 못 남겨도 진행 결과에는 영향 없음 */ }
  try {
    const byModel = readRegisteredModels();
    const removed = readMap(REMOVED_KEY);
    for (const model of models) { byModel[model.trim().toLowerCase()] = new Date().toISOString(); delete removed[model.trim().toLowerCase()]; }
    localStorage.setItem(MODELS_KEY, JSON.stringify(byModel));
    localStorage.setItem(REMOVED_KEY, JSON.stringify(removed));
  } catch { /* 무시 */ }
  void syncRegisteredModels().catch(() => undefined);
}

// 2026-12-17 쿠팡 대량등록에 올린(검증 버튼까지 누른) 모델 기록. 목록 칩을 회색 '등록됨'으로 보이고 다음 묶음에서 자동 제외한다.
const MODELS_KEY = "noidb-bundle-registered-models";
// 2026-12-29 지운 기록도 남겨야 다른 PC의 예전 기록이 되살아나지 않는다.
const REMOVED_KEY = "noidb-bundle-registered-removed";
function readMap(key: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch { return {}; }
}
export function readRegisteredModels(): Record<string, string> {
  return readMap(MODELS_KEY);
}
/** 회사 PC·집 PC의 '등록됨' 기록을 서버에서 합친다. 실패하면 오류를 던진다. */
export async function syncRegisteredModels(): Promise<Record<string, string>> {
  const send: Record<string, { at: string; on: boolean }> = {};
  for (const [model, at] of Object.entries(readMap(MODELS_KEY))) send[model] = { at, on: true };
  for (const [model, at] of Object.entries(readMap(REMOVED_KEY))) if (!send[model] || send[model].at < at) send[model] = { at, on: false };
  const response = await fetch("/api/wms/bundle-registered", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ models: send }), cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || "등록 기록을 확인하지 못했습니다.");
  const on: Record<string, string> = {}, off: Record<string, string> = {};
  for (const [model, entry] of Object.entries(data.models as Record<string, { at: string; on: boolean }>)) (entry.on ? on : off)[model] = entry.at;
  try { localStorage.setItem(MODELS_KEY, JSON.stringify(on)); localStorage.setItem(REMOVED_KEY, JSON.stringify(off)); } catch { /* 무시 */ }
  return on;
}
/** 같은 모델을 다시 저장(수정)하면 다시 올릴 수 있게 기록을 지운다. */
export function clearRegisteredModel(model: string) {
  try {
    const byModel = readRegisteredModels();
    delete byModel[model.trim().toLowerCase()];
    localStorage.setItem(MODELS_KEY, JSON.stringify(byModel));
    localStorage.setItem(REMOVED_KEY, JSON.stringify({ ...readMap(REMOVED_KEY), [model.trim().toLowerCase()]: new Date().toISOString() }));
    void syncRegisteredModels().catch(() => undefined);
  } catch { /* 무시 */ }
}

/** 묶음 모델을 SKU행 1,000개 이하로 나눈다(서버 견적서 분할과 같은 규칙). */
export function splitBundle(records: BundleRecord[]): BundleRecord[][] {
  const chunks: BundleRecord[][] = [];
  let current: BundleRecord[] = [], rows = 0;
  for (const record of records) {
    const count = Number(record.skuCount || 0);
    if (current.length && rows + count > MAX_ROWS) { chunks.push(current); current = []; rows = 0; }
    current.push(record); rows += count;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** 모델 폴더 바로 아래의 이미지·라벨 파일(예: 귀걸이\wg00123\파일.jpg 형태의 상대 경로). */
async function modelFiles(root: FileSystemDirectoryHandle, model: string) {
  const found = await findDbModelDir(root, model.trim());
  if (!found) return { error: `${model}: 상품등록자동저장 안에 모델 폴더가 없습니다`, images: [] as string[], labels: [] as string[] };
  const images: string[] = [], labels: string[] = [];
  for await (const [name, entry] of (found.dir as any).entries()) {
    if (entry.kind !== "file") continue;
    if (LABEL_RE.test(name)) labels.push(`${found.rel}\\${name}`);
    else if (IMAGE_RE.test(name)) images.push(`${found.rel}\\${name}`);
  }
  images.sort(); labels.sort();
  if (!images.length) return { error: `${model}: 이미지 파일이 없습니다`, images, labels };
  if (!labels.length) return { error: `${model}: 라벨_${model}.jpg 파일이 없습니다`, images, labels };
  return { error: "", images, labels };
}

/** 서버가 드라이브에 저장한 견적서가 G: 폴더에 내려올 때까지 기다린다(최대 90초). */
async function waitForQuoteFile(root: FileSystemDirectoryHandle, category: string, fileName: string, progress: (m: string) => void) {
  for (let i = 0; i < 45; i++) {
    try {
      const dir = await root.getDirectoryHandle(category);
      const file = await (await dir.getFileHandle(fileName)).getFile();
      if (file.size > 0) return true;
    } catch { /* 아직 안 내려옴 */ }
    if (i % 5 === 0) progress(`묶음 견적서가 G: 드라이브에 내려오기를 기다리는 중... (${i * 2}초)`);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  return false;
}

export async function runBundleRegistration(o: {
  gender: string;
  category: string;
  records: BundleRecord[];
  base: string;
  root: FileSystemDirectoryHandle;
  makeQuote: (payloads: unknown[]) => Promise<Response>;
  sendToExtension: (request: { folder: string; model: string; files: string[]; bundle: true }) => Promise<ExtStatus>;
  progress: (message: string) => void;
}): Promise<BundleResult> {
  const chunks = splitBundle(o.records);
  const sigOf = (chunk: BundleRecord[]) => `${o.gender}|${o.category}|${chunk.map(r => r.model.trim().toLowerCase()).sort().join(",")}`;
  const sentBefore = chunks.map(sigOf).map(sig => readSent()[sig]).filter(Boolean);
  if (sentBefore.length && !window.confirm(`이 묶음은 이미 쿠팡에 제출한 기록이 있어요(${new Date(sentBefore[0]).toLocaleString("ko-KR")}).\n또 올리면 같은 상품이 중복 등록될 수 있어요.\n그래도 다시 올릴까요?`)) {
    return { ok: false, message: "이미 제출한 묶음이라 취소했습니다." };
  }
  const done: string[] = [];
  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index];
    const label = chunks.length > 1 ? `${index + 1}/${chunks.length}번째 묶음 · ` : "";
    // 1) 이 묶음의 이미지·라벨 목록을 먼저 모은다. 하나라도 빠지면 쿠팡에 아무것도 올리기 전에 멈춘다.
    o.progress(`${label}모델 ${chunk.length}개의 이미지·라벨 폴더를 읽는 중...`);
    const images: string[] = [], labels: string[] = [], problems: string[] = [];
    for (const record of chunk) {
      const found = await modelFiles(o.root, record.model);
      if (found.error) problems.push(found.error);
      images.push(...found.images); labels.push(...found.labels);
    }
    if (problems.length) return { ok: false, message: `${label}쿠팡에 올리기 전에 멈췄습니다. ${problems.slice(0, 8).join(" / ")}${problems.length > 8 ? ` 외 ${problems.length - 8}건` : ""}` };
    // 2) 최신 묶음 견적서를 만들어 드라이브(상품등록자동저장\카테고리)에 저장한다.
    o.progress(`${label}최신 묶음 견적서를 만드는 중...`);
    const response = await o.makeQuote(chunk.map(r => r.payload));
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      return { ok: false, message: `${label}견적서 생성 실패: ${data.error || response.status}` };
    }
    const saved = response.headers.get("X-NOIDB-Drive-Saved") === "true";
    const fileName = decodeURIComponent(response.headers.get("X-NOIDB-Drive-File-Name") || "");
    if (!saved || !/\.xlsx$/i.test(fileName)) {
      const warn = response.headers.get("X-NOIDB-Drive-Save-Warning");
      return { ok: false, message: `${label}견적서를 드라이브에 엑셀 1개로 저장하지 못했습니다.${warn ? ` ${decodeURIComponent(warn)}` : ""}` };
    }
    if (!(await waitForQuoteFile(o.root, o.category, fileName, o.progress))) {
      return { ok: false, message: `${label}견적서(${fileName})가 90초 안에 G: 드라이브에 내려오지 않았습니다. 잠시 뒤 다시 눌러 주세요.` };
    }
    const files = [`${o.category}\\${fileName}`, ...labels, ...images];
    if (files.length > 5000) return { ok: false, message: `${label}파일이 ${files.length}개라 한 번에 올리기엔 너무 많습니다(5,000개 한도).` };
    // 3) 확장에 맡긴다(쿠팡 새 창 → 견적서·이미지·라벨 → 체크 → 파일 검증하기).
    o.progress(`${label}쿠팡에 자동 입력 시작 · 모델 ${chunk.length}개 · 이미지 ${images.length.toLocaleString()}장 · 라벨 ${labels.length}장`);
    const result = await o.sendToExtension({ folder: o.base.replace(/[\\/]+$/, ""), model: `${o.category}_묶음`, files, bundle: true });
    if (result.status === "done" && /검증 접수 확인됨|검증 버튼 누름 완료/.test(result.message)) {
      markSent(sigOf(chunk), chunk.map(record => record.model));
      done.push(`${label || ""}${result.message}`);
      continue;
    }
    return { ok: false, message: `${label}${result.message}${done.length ? ` (앞선 ${done.length}개 묶음은 제출 완료)` : ""}` };
  }
  return { ok: true, message: `${o.gender} ${o.category} 묶음 ${chunks.length}개를 쿠팡에 제출했습니다. ${done[done.length - 1] || ""}` };
}
