"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { addAiResult } from "@/lib/image-generator/ai-results";
import { announceAiResults } from "@/lib/image-generator/ai-results-tabs";
import { extendToSquareCanvas } from "@/lib/thumbnail/fit";
import { wmsColors } from "@/lib/wms/ui-tokens";
import type { Shoot3dRequest } from "@/lib/wms/shoot3d-store";

/**
 * 2026-12-29 '3D 촬영 맡기기'. 사진 2장을 맡기면 Claude가 직접 3D로 만들어 올린다(바로 나오지 않음).
 * 완성본은 이 화면을 열 때 이 PC의 AI 편집 사진 보관함에 넣어, 상품등록 등록 이미지 칸의 사진 목록에 같은 모델명으로 뜨게 한다.
 */
const API = "/api/wms/shoot-3d";
const CACHE_KEY = "noidb-shoot3d-cache";
const IMPORTED_KEY = "noidb-shoot3d-imported";
type SlotKey = "ruler" | "close";
const SLOTS: Array<{ key: SlotKey; label: string; hint: string }> = [
  { key: "ruler", label: "① 자 사진", hint: "자와 함께 전체가 보이게" },
  { key: "close", label: "② 가까이 찍은 사진", hint: "모양·색이 잘 보이게" },
];
const fileUrl = (id: string, file: string) => `${API}?id=${encodeURIComponent(id)}&file=${file}`;

function readImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("사진을 읽지 못했습니다. JPG나 PNG 사진을 골라 주세요."));
    image.src = src;
  });
}

/** 긴 변 2800px 이하 JPEG로 줄인다(서버가 받는 크기 4MB 이하). */
async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = await readImage(url);
    let side = Math.min(2800, Math.max(image.naturalWidth, image.naturalHeight));
    for (;;) {
      const scale = side / Math.max(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
      if (blob && blob.size <= 2_500_000) return blob;
      if (side < 1000) throw new Error("사진이 너무 큽니다.");
      side = Math.round(side * 0.8);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function call(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; id?: string; requests?: Shoot3dRequest[] };
  if (!response.ok || !data.ok) throw new Error(data.error || "처리하지 못했습니다. 다시 해 주세요.");
  return data;
}
const send = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const readImported = (): string[] => { try { const v = JSON.parse(localStorage.getItem(IMPORTED_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const importKey = (r: Shoot3dRequest) => `${r.id}@${r.updatedAt}`;

async function importResults(r: Shoot3dRequest) {
  for (let index = r.results.length - 1; index >= 0; index -= 1) {
    const result = r.results[index];
    const response = await fetch(`${fileUrl(r.id, result.file)}&v=${encodeURIComponent(r.updatedAt)}`);
    if (!response.ok) throw new Error("완성 사진을 받지 못했습니다.");
    const blob = await response.blob();
    const source = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("완성 사진을 읽지 못했습니다."));
      reader.readAsDataURL(blob);
    });
    const image = await readImage(source);
    const size = Math.max(1000, Math.min(2000, Math.max(image.naturalWidth, image.naturalHeight)));
    await addAiResult({ modelName: r.modelName, fileName: `${r.modelName}-3d-${index + 1}.jpg`, dataUrl: await extendToSquareCanvas(source, size), source, kind: result.shot });
  }
}

export default function Shoot3dPage() {
  const [modelName, setModelName] = useState("");
  const [photos, setPhotos] = useState<Partial<Record<SlotKey, { blob: Blob; preview: string }>>>({});
  const [requests, setRequests] = useState<Shoot3dRequest[]>([]);
  const [imported, setImported] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [zoom, setZoom] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const importing = useRef(new Set<string>());

  const put = useCallback(async (r: Shoot3dRequest) => {
    const key = importKey(r);
    if (importing.current.has(key)) return;
    importing.current.add(key);
    try {
      await importResults(r);
      const next = [...readImported().filter(item => item !== key), key].slice(-200);
      localStorage.setItem(IMPORTED_KEY, JSON.stringify(next));
      setImported(next);
      announceAiResults();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "상품 사진에 넣지 못했습니다.");
    } finally {
      importing.current.delete(key);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const list = (await call(API)).requests || [];
      setRequests(list);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* 저장 공간 부족은 무시 */ }
      const done = readImported();
      for (const r of list) if (r.status === "완성" && !done.includes(importKey(r))) await put(r);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "접수 목록을 불러오지 못했습니다.");
    }
  }, [put]);

  useEffect(() => {
    setModelName(new URLSearchParams(window.location.search).get("model") || "");
    setImported(readImported());
    try { const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]"); if (Array.isArray(cached)) setRequests(cached); } catch { /* 없음 */ }
    void load();
  }, [load]);

  const pick = async (key: SlotKey, file?: File | null) => {
    if (!file) return;
    try {
      const blob = await shrink(file);
      setPhotos(prev => ({ ...prev, [key]: { blob, preview: URL.createObjectURL(blob) } }));
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 읽지 못했습니다.");
    }
  };

  const submit = async () => {
    if (!modelName.trim()) { setMessage("모델명을 입력해 주세요."); return; }
    if (!photos.ruler || !photos.close) { setMessage("사진 2장을 모두 골라 주세요."); return; }
    setBusy(true);
    setMessage("사진을 올리는 중이에요…");
    try {
      const { id } = await call(API, send("POST", { modelName }));
      for (const slot of SLOTS) await call(fileUrl(id!, slot.key), { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: photos[slot.key]!.blob });
      await call(API, send("PATCH", { id, status: "접수" }));
      setPhotos({});
      setModelName("");
      setMessage("맡겼어요. 완성되면 아래 목록에 사진이 나타나요.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "맡기지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmDelete("");
    try { await call(API, send("DELETE", { id })); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "지우지 못했어요."); }
  };

  const card = { border: `1px solid ${wmsColors.border}`, borderRadius: 12, padding: 10, background: "#fff", display: "grid", gap: 6 } as const;
  const thumb = (src: string, alt: string) => <button key={src} type="button" onClick={() => setZoom(src)} style={{ padding: 0, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#f7f3ee", cursor: "zoom-in", aspectRatio: "1", overflow: "hidden" }}>
    <img src={src} alt={alt} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
  </button>;

  return <main style={{ maxWidth: 760, margin: "0 auto", padding: 12, boxSizing: "border-box", color: wmsColors.ink, display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 6 }}>
    <a href="/" style={{ color: wmsColors.slateDark, fontSize: 13 }}>← 상품등록</a>
    <h1 style={{ margin: 0, fontSize: 24 }}>3D 촬영 맡기기</h1>
    <p style={{ margin: 0, color: wmsColors.muted, fontSize: 13 }}>사진 2장을 맡기면 Claude가 3D로 제품컷·착용컷 6장을 만들어요. 바로 나오지는 않아요.</p>

    <section style={card}>
      <input value={modelName} onChange={e => setModelName(e.target.value)} placeholder="모델명" aria-label="모델명" style={{ padding: 11, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, font: "inherit", width: "100%", boxSizing: "border-box" }} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6 }}>
        <button type="button" className="softSageButton" aria-pressed="true">팔찌</button>
        {["목걸이", "귀걸이"].map(name => <button key={name} type="button" className="softApricotButton" disabled style={{ opacity: 0.55, cursor: "default", flexDirection: "column", lineHeight: 1.3, fontSize: 13 }}>{name}<br />준비 중</button>)}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        {SLOTS.map(slot => <label key={slot.key} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void pick(slot.key, e.dataTransfer.files[0]); }}
          style={{ border: `2px dashed ${wmsColors.borderStrong}`, borderRadius: 10, height: "min(42vw, 220px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4, cursor: "pointer", overflow: "hidden", background: wmsColors.surface }}>
          <input type="file" accept="image/*" hidden onChange={e => { void pick(slot.key, e.target.files?.[0]); e.target.value = ""; }} />
          {photos[slot.key]
            ? <img src={photos[slot.key]!.preview} alt={slot.label} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            : <><strong style={{ fontSize: 14 }}>{slot.label}</strong><span style={{ fontSize: 12, color: wmsColors.muted, padding: "0 6px" }}>{slot.hint}</span></>}
        </label>)}
      </div>
      <button type="button" className="softPinkButton" disabled={busy} onClick={() => void submit()} style={{ width: "100%" }}>{busy ? "올리는 중…" : "맡기기"}</button>
    </section>

    {message && <p role="status" style={{ margin: 0, padding: "8px 10px", borderRadius: 8, background: wmsColors.surfaceBeige, fontSize: 13 }}>{message}</p>}

    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>맡긴 목록</h2>
      <button type="button" className="softBeigeButton" style={{ minHeight: 36, padding: "6px 12px" }} onClick={() => void load()}>새로 확인</button>
    </div>
    {!requests.length && <p style={{ margin: 0, fontSize: 13, color: wmsColors.muted }}>아직 맡긴 것이 없어요.</p>}
    {requests.map(r => <article key={r.id} style={card}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 13 }}>
        <strong style={{ fontSize: 15 }}>{r.modelName}</strong>
        <span style={{ padding: "2px 8px", borderRadius: 999, fontWeight: 800, background: r.status === "완성" ? wmsColors.greenSoft : wmsColors.bronzeSoft, color: r.status === "완성" ? wmsColors.greenDark : wmsColors.bronze }}>{r.status}</span>
        <span style={{ color: wmsColors.muted }}>{r.kind} · {new Date(r.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
        <button type="button" onClick={() => confirmDelete === r.id ? void remove(r.id) : setConfirmDelete(r.id)} className={confirmDelete === r.id ? "softPinkButton" : "softApricotButton"} style={{ marginLeft: "auto", minHeight: 30, padding: "4px 10px", fontSize: 12 }}>{confirmDelete === r.id ? "정말 지우기" : "지우기"}</button>
      </div>
      {r.status === "완성"
        ? <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 6 }}>{r.results.map((item, i) => thumb(`${fileUrl(r.id, item.file)}&v=${encodeURIComponent(r.updatedAt)}`, `완성 ${i + 1}`))}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 13 }}>
            <span>{imported.includes(importKey(r)) ? "✓ 상품등록 3번 등록 이미지 칸에 넣었어요 (모델명을 넣으면 보여요)" : "상품 사진에 넣는 중…"}</span>
            <button type="button" className="softBeigeButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }} onClick={() => void put(r)}>다시 넣기</button>
          </div>
        </>
        : <div style={{ display: "grid", gridTemplateColumns: "repeat(5,minmax(0,1fr))", gap: 6 }}>{SLOTS.map(slot => thumb(fileUrl(r.id, slot.key), slot.label))}</div>}
    </article>)}

    {zoom && <div role="dialog" aria-modal="true" onClick={() => setZoom("")} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, cursor: "zoom-out" }}>
      <img src={zoom} alt="크게 보기" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", background: "#fff", borderRadius: 8 }} />
    </div>}
  </main>;
}
