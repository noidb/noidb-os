import { promises as fs } from "node:fs";
import path from "node:path";
import { del, put } from "@vercel/blob";
import { getFreshPrivateBlob } from "./fresh-blob-get";

/**
 * 2026-12-18 '문제 신고' 저장소.
 * - 목록(JSON 하나): noidb-wms/problem-reports/v1/index.json (Vercel Blob, 비공개)
 * - 화면 캡처(JPEG): noidb-wms/problem-reports/v1/shots/<id>.jpg (비공개, 사이트 API로만 열림)
 * - 로컬 개발: .secrets/problem-reports/ 아래 같은 이름으로 저장.
 * 최근 300건만 남기고 오래된 신고·캡처는 지운다.
 */
export type ProblemReportError = { at: string; type: string; text: string };
export type ProblemReport = {
  id: string;
  kind: "manual" | "auto";
  createdAt: string;
  url: string;
  title: string;
  note: string;
  errors: ProblemReportError[];
  userAgent: string;
  viewport: string;
  hasShot: boolean;
  status: "open" | "done";
  doneAt?: string;
};
type ReportIndex = { schemaVersion: 1; reports: ProblemReport[] };

const ROOT = "noidb-wms/problem-reports/v1";
const INDEX_PATH = `${ROOT}/index.json`;
const shotPath = (id: string) => `${ROOT}/shots/${id}.jpg`;
const MAX_REPORTS = 300;
const useBlob = () => Boolean(process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN);
const localFile = (pathname: string) => path.join(process.cwd(), ".secrets", "problem-reports", pathname.slice(ROOT.length + 1));
let queue: Promise<unknown> = Promise.resolve();

async function readIndex(): Promise<{ value: ReportIndex; etag?: string }> {
  const empty: ReportIndex = { schemaVersion: 1, reports: [] };
  let text: string;
  let etag: string | undefined;
  if (useBlob()) {
    const result = await getFreshPrivateBlob(INDEX_PATH);
    if (!result) return { value: empty };
    if (result.statusCode !== 200) throw new Error("신고함을 읽지 못했습니다.");
    text = await new Response(result.stream).text();
    etag = result.blob.etag;
  } else {
    try { text = await fs.readFile(localFile(INDEX_PATH), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { value: empty }; throw error; }
  }
  const value = JSON.parse(text) as ReportIndex;
  if (!Array.isArray(value.reports)) return { value: empty, etag };
  return { value, etag };
}

async function writeFile(pathname: string, body: string | Buffer, contentType: string, etag?: string | null) {
  if (useBlob()) {
    await put(pathname, body, {
      access: "private", addRandomSuffix: false, contentType,
      allowOverwrite: etag !== null,
      ...(etag ? { ifMatch: etag.replace(/^W\//, "").replace(/^"|"$/g, "") } : {}),
    });
    return;
  }
  const file = localFile(pathname);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
}

async function removeFiles(pathnames: string[]) {
  if (!pathnames.length) return;
  if (useBlob()) { await del(pathnames).catch(() => undefined); return; }
  await Promise.all(pathnames.map(p => fs.unlink(localFile(p)).catch(() => undefined)));
}

/** 목록을 바꿔 저장한다. 동시에 저장되면 잠깐 기다렸다가 최신본 위에 다시 저장한다. */
async function mutate<T>(change: (index: ReportIndex) => T): Promise<T> {
  const task = queue.then(async () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { value, etag } = await readIndex();
      const result = change(value);
      try {
        await writeFile(INDEX_PATH, JSON.stringify(value), "application/json", etag ?? (useBlob() ? null : undefined));
        return result;
      } catch (error) {
        if (!useBlob() || attempt === 5 || !/precondition|conflict|etag|already exists|mismatch/i.test(String(error))) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1) + Math.floor(Math.random() * 100)));
      }
    }
    throw new Error("동시에 저장된 신고가 있습니다. 다시 시도해 주세요.");
  });
  queue = task.catch(() => undefined);
  return task;
}

export async function listProblemReports(): Promise<ProblemReport[]> {
  return (await readIndex()).value.reports;
}

export async function addProblemReport(report: Omit<ProblemReport, "hasShot" | "status">, shot: Buffer | null): Promise<ProblemReport> {
  if (shot) await writeFile(shotPath(report.id), shot, "image/jpeg");
  const saved: ProblemReport = { ...report, hasShot: Boolean(shot), status: "open" };
  const removed = await mutate(index => {
    index.reports.unshift(saved);
    return index.reports.splice(MAX_REPORTS);
  });
  await removeFiles(removed.filter(r => r.hasShot).map(r => shotPath(r.id)));
  return saved;
}

export async function setProblemReportStatus(ids: string[], done: boolean): Promise<number> {
  const wanted = new Set(ids);
  return mutate(index => {
    let changed = 0;
    for (const report of index.reports) {
      if (!wanted.has(report.id)) continue;
      report.status = done ? "done" : "open";
      if (done) report.doneAt = new Date().toISOString(); else delete report.doneAt;
      changed++;
    }
    return changed;
  });
}

export async function deleteProblemReports(ids: string[]): Promise<number> {
  const wanted = new Set(ids);
  const removed = await mutate(index => {
    const gone = index.reports.filter(r => wanted.has(r.id));
    index.reports = index.reports.filter(r => !wanted.has(r.id));
    return gone;
  });
  await removeFiles(removed.filter(r => r.hasShot).map(r => shotPath(r.id)));
  return removed.length;
}

export async function readProblemReportShot(id: string): Promise<Buffer | null> {
  if (!/^[a-z0-9-]{6,64}$/i.test(id)) return null;
  if (useBlob()) {
    const result = await getFreshPrivateBlob(shotPath(id)).catch(() => null);
    if (!result || result.statusCode !== 200) return null;
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  }
  try { return await fs.readFile(localFile(shotPath(id))); } catch { return null; }
}
