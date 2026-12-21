"use client";

import { useState } from "react";
import { FolderInstallLink, openPhotoLocation } from "./wms/OpenFolderButton";

/**
 * 2026-12-15 도매꾹 대량등록 파일 만들기.
 * 1) '도매꾹 등록파일 만들기' → 재고과다 탭 '도매꾹 파일생성' 줄을 점검만 한다.
 * 2) 점검 결과를 보고 '파일 만들기' → 모델별 파일 + 통합 파일을 드라이브에 저장, 통합 파일 다운로드, 현재상태 '도매꾹 등록완료'.
 */
type Candidate = { code: string; path: string };
type ModelCheck = {
  model: string; category: string; title: string; skus: string[]; colors: string[]; problems: string[]; notes: string[];
  categoryText?: string;
  categoryDetails?: { key: string; material: string; weight: string; volume: string };
  categoryChoice?: { key: string; label: string; candidates: Candidate[] };
};
type Skipped = { sku: string; model: string; reason: string };
type CreateResult = {
  made: { model: string; file: string; folder: string }[];
  combined: { name: string; folder: string; base64: string; saved?: boolean; error?: string };
  failed: { model: string; error: string }[];
  statusChanged: number;
  statusError: string;
  madePublic: number;
};

function downloadBase64(base64: string, name: string) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.ms-excel" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// 2026-12-16 드라이브(G:) 기준 전체 경로. 드라이브 글자(G:)는 사이트에서 쓰는 기준 표기로 만든 추정값.
const DRIVE_PREFIX = "G:\\내 드라이브\\";
const fullPath = (folder: string, name: string) => `${DRIVE_PREFIX}${folder}${name ? `\\${name}` : ""}`;

/** 폴더 열기: 기존 사진 폴더 열기(noidbphoto) 방식 재사용. 안 열리면 설치 안내 링크가 나타난다. */
function OpenFolderLinkButton({ folder }: { folder: string }) {
  const [help, setHelp] = useState(false);
  const open = async () => {
    const ok = await openPhotoLocation(folder.replace(/\\/g, "/"));
    if (!ok) setHelp(true);
    else setTimeout(() => setHelp(true), 4000);
  };
  return (
    <>
      <button className="secondaryButton" type="button" style={{ padding: "8px 16px", borderRadius: 10, fontSize: 13, marginLeft: 8 }} onClick={() => void open()}>폴더 열기</button>
      {help && <div style={{ marginTop: 6 }}><FolderInstallLink /></div>}
    </>
  );
}

function CopyPathButton({ text, label = "경로 복사" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 2000);
  };
  return (
    <button className="secondaryButton" type="button" style={{ padding: "8px 16px", borderRadius: 10, fontSize: 13 }} onClick={() => void copy()}>
      {done ? "복사했습니다" : label}
    </button>
  );
}

export default function DomeggookBulkPanel() {
  const [busy, setBusy] = useState<"" | "preview" | "create">("");
  const [error, setError] = useState("");
  const [models, setModels] = useState<ModelCheck[] | null>(null);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [result, setResult] = useState<CreateResult | null>(null);

  const ready = (models || []).filter(m => !m.problems.length);
  const blocked = (models || []).filter(m => m.problems.length);

  const call = async (body: unknown) => {
    const res = await fetch("/api/domeggook/bulk-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  };

  const preview = async () => {
    setBusy("preview"); setError(""); setResult(null);
    try {
      const data = await call({ action: "preview" });
      setModels(data.models || []);
      setSkipped(data.skipped || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "점검 실패");
    } finally {
      setBusy("");
    }
  };

  // 2026-12-16 후보 중 하나를 고르면 서버 설정에 저장하고 다시 점검한다(다음부터 자동).
  const chooseCategory = async (key: string, candidate: Candidate) => {
    setBusy("preview"); setError("");
    try {
      const res = await fetch("/api/product-options", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveDomeggookCategory", value: key, code: candidate.code }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `저장 실패 (${res.status})`);
      setBusy("");
      await preview();
    } catch (e) {
      setError(e instanceof Error ? e.message : "카테고리 저장 실패");
      setBusy("");
    }
  };

  // 2026-12-16 카테고리별 소재·무게·부피 저장(같은 카테고리는 다음부터 자동).
  const saveDetails = async (key: string, form: HTMLFormElement) => {
    const f = new FormData(form);
    setBusy("preview"); setError("");
    try {
      const res = await fetch("/api/product-options", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "saveDomeggookDetails", value: key, material: f.get("material"), weight: f.get("weight"), volume: f.get("volume") }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `저장 실패 (${res.status})`);
      setBusy("");
      await preview();
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장 실패");
      setBusy("");
    }
  };

  const create = async () => {
    if (!ready.length) return;
    setBusy("create"); setError("");
    try {
      const data = await call({ action: "create", models: ready.map(m => m.model) }) as CreateResult & { skipped: Skipped[] };
      setResult(data);
      setSkipped(data.skipped || []);
      setModels(null);
      // 드라이브에 저장됐으면 다운로드(=탐색기 '다른 이름으로 저장' 창)를 하지 않는다. 저장 실패 때만 다운로드로 대신한다.
      if (data.combined?.base64 && data.combined.saved === false) downloadBase64(data.combined.base64, data.combined.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "파일 만들기 실패");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="detailMessage" style={{ marginTop: 12, padding: 12, border: "1px solid var(--brand-sand)", borderRadius: 10, background: "#fffaf2" }}>
      <strong>도매꾹 대량등록 파일</strong>
      <p style={{ margin: "6px 0" }}>재고과다 탭에서 현재상태가 &apos;도매꾹 파일생성&apos;인 상품을 모두 모아 도매꾹 업로드용 엑셀을 만듭니다. 먼저 점검 결과를 보여 드리고, 확인을 누르면 만듭니다.</p>
      <button className="secondaryButton" type="button" style={{ padding: "14px 24px", minHeight: 48, borderRadius: 12, cursor: busy ? "default" : "pointer" }} disabled={!!busy} onClick={() => void preview()}>
        {busy === "preview" ? "점검 중... (상품 수에 따라 10초~1분)" : "도매꾹 등록파일 만들기"}
      </button>
      {error && <p className="dangerAlert">오류: {error}</p>}

      {models && (
        <div style={{ marginTop: 10 }}>
          {!models.length && <p>&apos;도매꾹 파일생성&apos; 상태인 상품이 없습니다.</p>}
          {ready.length > 0 && (
            <>
              <p><b>만들 수 있는 상품 {ready.length}개</b></p>
              <ul style={{ margin: "4px 0 8px 18px" }}>
                {ready.map(m => (
                  <li key={m.model}>
                    {m.model} · {m.title} · 색상 {m.colors.join(", ") || "없음"}
                    {m.categoryText && <div style={{ color: "var(--brand-sage-dark)", fontSize: 13 }}>· {m.categoryText}</div>}
                    {m.categoryDetails && (
                      <form key={m.categoryDetails.key + m.categoryDetails.material + m.categoryDetails.weight + m.categoryDetails.volume} style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 13, margin: "3px 0" }}
                        onSubmit={e => { e.preventDefault(); void saveDetails(`model:${m.model}`, e.currentTarget); }}>
                        <span>소재(이 상품만)</span><input name="material" defaultValue={m.categoryDetails.material} style={{ width: 110 }} />
                        <span>무게</span><input name="weight" defaultValue={m.categoryDetails.weight} style={{ width: 60 }} />
                        <span>부피(cm)</span><input name="volume" defaultValue={m.categoryDetails.volume} style={{ width: 100 }} />
                        <button className="secondaryButton" type="submit" disabled={!!busy} style={{ padding: "4px 10px", fontSize: 13 }}>이 상품 값 저장</button>
                      </form>
                    )}
                    {m.notes.map(note => <div key={note} style={{ color: "var(--brand-bronze)", fontSize: 13 }}>· {note}</div>)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {blocked.length > 0 && (
            <>
              <p className="dangerAlert">확인이 필요해 이번에 만들지 않는 상품 {blocked.length}개</p>
              <ul style={{ margin: "4px 0 8px 18px" }}>
                {blocked.map(m => (
                  <li key={m.model}>
                    {m.model} · {m.title}
                    {m.problems.map(problem => <div key={problem} style={{ color: "var(--brand-clay)", fontSize: 13 }}>· {problem}</div>)}
                    {m.categoryChoice && m.categoryChoice.candidates.length > 0 && (
                      <div style={{ marginTop: 4, display: "grid", gap: 4 }}>
                        {m.categoryChoice.candidates.map(candidate => (
                          <button key={candidate.code} className="secondaryButton" type="button" disabled={!!busy} style={{ textAlign: "left", fontSize: 13, padding: "6px 10px" }}
                            onClick={() => void chooseCategory(m.categoryChoice!.key, candidate)}>
                            {candidate.code} · {candidate.path} → 이 번호로 정하기
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {ready.length > 0 && (
            <div style={{ display: "flex", justifyContent: "center", margin: "12px 0" }}>
            <button className="finalSaveAll" type="button" style={{ padding: "14px 28px", minHeight: 48, borderRadius: 12, fontWeight: 700, cursor: busy ? "default" : "pointer" }} disabled={!!busy} onClick={() => void create()}>
              {busy === "create" ? "파일 만드는 중..." : `${ready.length}개 상품 파일 만들기`}
            </button>
          </div>
          )}
          {ready.length > 0 && <p style={{ fontSize: 13 }}>만들면 그 상품 줄의 현재상태가 &apos;도매꾹 등록완료&apos;로 바뀝니다(바뀌기 전 값은 &apos;재고과다_덮어쓰기기록&apos; 탭에 남음).</p>}
        </div>
      )}

      {skipped.length > 0 && (
        <p style={{ fontSize: 13 }}>건너뛴 줄 {skipped.length}개: {skipped.map(s => `${s.sku || s.model}(${s.reason})`).join(", ")}</p>
      )}

      {result && (
        <div style={{ marginTop: 10 }}>
          <p><b>완료: {result.made.length}개 상품</b></p>
          {result.combined.saved === false ? (
            <p className="dangerAlert">통합 파일을 드라이브에 저장하지 못해 다운로드로 대신 받았습니다(이유: {result.combined.error || "알 수 없음"}). 브라우저 다운로드 폴더를 확인해 주세요.</p>
          ) : (
            <div style={{ padding: 10, border: "1px solid var(--brand-sand)", borderRadius: 10, background: "#fffaf2", margin: "6px 0" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--brand-sage-dark)" }}>자동 저장됨 ✓ (직접 저장하지 않아도 됩니다)</div>
              <div style={{ fontSize: 15, margin: "4px 0 8px", wordBreak: "break-all" }}>{fullPath(result.combined.folder, result.combined.name)}</div>
              <CopyPathButton text={fullPath(result.combined.folder, result.combined.name)} />
              <OpenFolderLinkButton folder={result.combined.folder} />
              <span style={{ fontSize: 12, marginLeft: 8, color: "#666" }}>드라이브 동기화로 PC의 G: 폴더에 나타나기까지 잠시 걸릴 수 있어요.</span>
            </div>
          )}
          <button className="secondaryButton" type="button" onClick={() => downloadBase64(result.combined.base64, result.combined.name)}>통합 파일 따로 받기(필요할 때만)</button>
          <ul style={{ margin: "6px 0 6px 18px", fontSize: 13 }}>
            {result.made.map(m => <li key={m.model} style={{ margin: "4px 0" }}>{m.model} → {m.folder}\{m.file} <CopyPathButton text={fullPath(m.folder, m.file)} /></li>)}
          </ul>
          {result.madePublic > 0 && <p style={{ fontSize: 13 }}>도매꾹이 읽을 수 있게 비공개였던 사진 {result.madePublic}장을 &apos;링크가 있는 사용자 보기&apos;로 바꿨습니다. 반영에 10~20분 걸릴 수 있어요.</p>}
          {result.failed.length > 0 && <p className="dangerAlert">실패: {result.failed.map(f => `${f.model}(${f.error})`).join(", ")}</p>}
          {result.statusError ? <p className="dangerAlert">{result.statusError}</p> : <p style={{ fontSize: 13 }}>현재상태 &apos;도매꾹 등록완료&apos;로 바꾼 줄: {result.statusChanged}개</p>}
          <p style={{ fontSize: 13 }}>다음: 도매꾹 &gt; 엑셀 대량등록에 통합 파일을 올려 주세요. 실패한 상품이 있으면 그 줄 현재상태를 &apos;도매꾹 파일생성&apos;으로 되돌린 뒤 다시 누르면 됩니다.</p>
        </div>
      )}
    </div>
  );
}
