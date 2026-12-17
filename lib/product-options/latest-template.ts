import JSZip from "jszip";
import { loadDirectoryHandle, resolveProductDbRoot } from "@/lib/product-db/idb";

/**
 * 2026-12-17: 쿠팡 견적서 양식이 바뀔 때마다 파일을 따로 전달하지 않도록,
 * 상품등록자동저장\최신견적서 폴더에 넣어 둔 양식(zip·xlsx·압축 푼 폴더)을 사이트가 직접 읽어
 * 지금 쓰는 양식보다 Version 번호가 높으면 카테고리 양식으로 자동 등록한다.
 */

export const LATEST_QUOTE_FOLDER_NAME = "최신견적서";
const SEEN_KEY = "noidb-latest-quote-seen";

type Candidate = { label: string; signature: string; load: () => Promise<File | Blob> };

/** 양식 xlsx 안의 'Retail_Categorized_Excel:...:Version191' 글자에서 번호를 읽는다. */
export async function templateVersionOf(data: Blob | ArrayBuffer): Promise<number | null> {
  try {
    const zip = await JSZip.loadAsync(data);
    const shared = await zip.file("xl/sharedStrings.xml")?.async("string");
    const match = shared?.match(/Retail_Categorized_Excel[^<]*?Version(\d+)/) || shared?.match(/Version(\d{2,})/);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * 고른 파일이 쿠팡에서 받은 zip이면 안의 견적서 xlsx를 꺼낸다(여러 개면 Version이 가장 높은 것).
 * xlsx면 그대로 돌려준다.
 */
export async function templateXlsxFromFile(file: File): Promise<File> {
  if (/\.xlsx$/i.test(file.name)) return file;
  if (!/\.zip$/i.test(file.name)) throw new Error("쿠팡 양식은 엑셀(.xlsx) 또는 쿠팡에서 받은 압축(.zip) 파일만 올릴 수 있습니다.");
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(file); } catch { throw new Error("압축 파일을 열지 못했습니다. 쿠팡에서 받은 견적서 zip 파일인지 확인해주세요."); }
  // 고른 zip 자체가 엑셀 파일(확장자만 zip)인 경우
  if (zip.file("xl/workbook.xml")) return new File([file], file.name.replace(/\.zip$/i, ".xlsx"), { type: XLSX_TYPE });
  const entries = Object.values(zip.files).filter(entry => !entry.dir && /\.xlsx$/i.test(entry.name) && !/(^|\/)(__MACOSX|~\$)/.test(entry.name));
  if (!entries.length) throw new Error("압축 파일 안에 견적서 엑셀(.xlsx)이 없습니다.");
  let best: { file: File; version: number } | null = null;
  for (const entry of entries) {
    const blob = await entry.async("blob");
    const version = (await templateVersionOf(blob)) ?? -1;
    if (!best || version > best.version) best = { file: new File([blob], entry.name.split("/").pop() || "견적서.xlsx", { type: XLSX_TYPE }), version };
  }
  return best!.file;
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function compact(value: string) {
  return value.replace(/\s+/g, "").normalize("NFC");
}

/** 파일·폴더 이름이 이 카테고리 양식인지(이름이 카테고리로 시작). 피어싱은 귀걸이 양식도 받는다. */
function matchesCategory(name: string, category: string) {
  const text = compact(name);
  const names = category === "피어싱" ? ["피어싱", "귀걸이"] : [category];
  return names.some(item => text.startsWith(compact(item)));
}

async function listCandidates(folder: FileSystemDirectoryHandle, category: string): Promise<Candidate[]> {
  const result: Candidate[] = [];
  for await (const [name, handle] of (folder as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (!matchesCategory(name, category)) continue;
    if (handle.kind === "file") {
      if (!/\.(zip|xlsx)$/i.test(name) || name.startsWith("~$")) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      result.push({ label: name, signature: `${name}|${file.size}|${file.lastModified}`, load: async () => file });
    } else {
      // 압축을 푼 폴더(예: 집게핀_카테고리_견적서_A00166219_2026-11-04T164702) 안의 xlsx
      for await (const [inner, innerHandle] of (handle as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
        if (innerHandle.kind !== "file" || !/\.xlsx$/i.test(inner) || inner.startsWith("~$")) continue;
        const file = await (innerHandle as FileSystemFileHandle).getFile();
        result.push({ label: `${name}\\${inner}`, signature: `${name}/${inner}|${file.size}|${file.lastModified}`, load: async () => file });
      }
    }
  }
  return result;
}

function readSeen(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") || {}; } catch { return {}; }
}
function writeSeen(seen: Record<string, string>) {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* 저장 못해도 다음에 다시 확인할 뿐 */ }
}

async function latestQuoteFolder(): Promise<FileSystemDirectoryHandle | null> {
  const handle = await loadDirectoryHandle().catch(() => null);
  if (!handle) return null;
  const opts = { mode: "read" as const };
  let state = await handle.queryPermission(opts).catch(() => "denied" as PermissionState);
  if (state !== "granted") state = await handle.requestPermission(opts).catch(() => "denied" as PermissionState);
  if (state !== "granted") return null;
  const root = await resolveProductDbRoot(handle);
  try { return await root.getDirectoryHandle(LATEST_QUOTE_FOLDER_NAME); } catch { return null; }
}

/** 지금 사이트가 이 카테고리에 쓰는 양식의 Version(모르면 null). */
async function currentVersion(category: string): Promise<number | null> {
  const response = await fetch(`/api/product-options?templateInfo=${encodeURIComponent(category)}&t=${Date.now()}`, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  const version = data?.info?.version;
  return typeof version === "number" ? version : null;
}

/**
 * 견적서를 만들기 직전에 부른다. 새 양식을 적용했으면 알림 문구를 돌려준다(없으면 빈 문자열).
 * 폴더가 없거나 권한이 없으면 아무것도 하지 않는다. 실패해도 견적서 만들기는 막지 않는다.
 */
export async function syncLatestQuoteTemplates(categories: string[]): Promise<string> {
  const unique = [...new Set(categories.map(item => String(item || "").trim()).filter(Boolean))];
  if (!unique.length || typeof window === "undefined") return "";
  let folder: FileSystemDirectoryHandle | null = null;
  try { folder = await latestQuoteFolder(); } catch { return ""; }
  if (!folder) return "";
  const seen = readSeen();
  const notes: string[] = [];
  for (const category of unique) {
    try {
      const candidates = await listCandidates(folder, category);
      if (!candidates.length) continue;
      const signature = candidates.map(item => item.signature).sort().join("||");
      if (seen[category] === signature) continue; // 지난번 확인 뒤로 폴더 파일이 그대로면 다시 열지 않는다
      let best: { file: File; version: number; label: string } | null = null;
      for (const candidate of candidates) {
        const raw = await candidate.load();
        const name = candidate.label.split("\\").pop() || candidate.label;
        const file = await templateXlsxFromFile(raw instanceof File ? raw : new File([raw], name));
        const version = await templateVersionOf(file);
        if (version != null && (!best || version > best.version)) best = { file, version, label: candidate.label };
      }
      if (!best) { seen[category] = signature; continue; }
      const now = await currentVersion(category);
      if (now != null && best.version <= now) { seen[category] = signature; continue; }
      const body = new FormData();
      body.append("category", category);
      body.append("file", best.file);
      const response = await fetch("/api/product-options", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "양식을 올리지 못했습니다.");
      seen[category] = signature;
      notes.push(`${category} 쿠팡 양식을 최신견적서 폴더의 새 버전으로 바꿨습니다(${now != null ? `Version${now} → ` : ""}Version${best.version})`);
    } catch (error) {
      notes.push(`${category} 최신 양식 자동 적용 실패: ${error instanceof Error ? error.message : "알 수 없는 오류"} — 카테고리 설정의 '양식 바꾸기'로 올려주세요`);
    }
  }
  writeSeen(seen);
  return notes.join(" · ");
}
