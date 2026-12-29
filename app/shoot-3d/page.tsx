"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { addAiResult } from "@/lib/image-generator/ai-results";
import { announceAiResults } from "@/lib/image-generator/ai-results-tabs";
import { loadLastPreparedPhotos } from "@/lib/image-search/browser-folder";
import { addToShoot3dTarget, askShoot3dSource, findShoot3dTarget, type Shoot3dPhoto, type Shoot3dSource } from "@/lib/shoot3d-handoff";
import { categoryLetter, categoryNames } from "@/lib/product-options/defaults";
import { useProductOptions } from "@/app/ProductOptionsPanel";
import { extendToSquareCanvas } from "@/lib/thumbnail/fit";
import { wmsColors } from "@/lib/wms/ui-tokens";
import type { Shoot3dRequest } from "@/lib/wms/shoot3d-store";
import ZoomPhoto, { cropRegion, FULL_VIEW, type Region, type View } from "./ZoomPhoto";

/**
 * 2026-12-29 '3D 촬영 맡기기'. 사진 2장을 맡기면 Claude가 직접 3D로 만들어 올린다(바로 나오지 않음).
 * 완성본은 사용자가 골라 보낸 것만 이 PC의 AI 편집 사진 보관함에 넣어, 상품등록 3번 등록 이미지 목록에 같은 모델명으로 뜨게 한다.
 */
const API = "/api/wms/shoot-3d";
const CACHE_KEY = "noidb-shoot3d-cache";
const SENT_KEY = "noidb-shoot3d-sent";
/** "ruler" | "close"(3D 촬영), "item-1"~"item-6"(세트 구성품) */
type SlotKey = string;
type Target = SlotKey; // 참고 사진 칸은 "ref"
type Photo = { blob: Blob; preview: string };
type SlotPhoto = Photo & { file: File; width: number; height: number; view: View };
const MAX_REFS = 6;
const SLOTS: Array<{ key: SlotKey; label: string; hint: string }> = [
  { key: "ruler", label: "① 자 사진", hint: "자와 함께 전체가 보이게" },
  { key: "close", label: "② 가까이 찍은 사진", hint: "모양·색이 잘 보이게" },
];
const DRAG_TYPE = "application/x-noidb-photo";
const MAX_ITEMS = 6;
const SET_KIND = "세트 썸네일";
const SET_COLORS = ["실버", "골드", "로즈골드", "블랙"];
const itemSlots = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `item-${index + 1}`, label: `${"①②③④⑤⑥"[index]} 구성품 ${index + 1}`, hint: index ? "다른 구성품" : "함께 찍은 사진이면 1장이면 돼요" }));
const modelFromName = (name: string) => name.match(/[wmu][a-z]\d{4,}/i)?.[0]?.toLowerCase() || "";
const inputLabel = (file: string) => file === "ruler" ? "자 사진" : file === "close" ? "가까이 찍은 사진" : file.startsWith("item-") ? "구성품 사진" : "참고 사진";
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
async function shrink(file: File, maxBytes = 2_500_000, region: Region = { left: 0, top: 0, width: 1, height: 1 }): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = await readImage(url);
    const sx = region.left * image.naturalWidth, sy = region.top * image.naturalHeight;
    const sw = region.width * image.naturalWidth, sh = region.height * image.naturalHeight;
    let side = Math.min(2800, Math.max(sw, sh));
    for (;;) {
      const scale = side / Math.max(sw, sh);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
      if (blob && blob.size <= maxBytes) return blob;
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

const readSent = (): string[] => { try { const v = JSON.parse(localStorage.getItem(SENT_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const resultKey = (r: Shoot3dRequest, file: string) => `${r.id}@${r.updatedAt}/${file}`;

async function sendResult(r: Shoot3dRequest, index: number): Promise<Shoot3dPhoto> {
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
  const photo: Shoot3dPhoto = { fileName: `${r.modelName}-${r.kind === "세트 썸네일" ? "set" : "3d"}-${index + 1}.jpg`, dataUrl: await extendToSquareCanvas(source, size), source, kind: result.shot, slot: result.slot };
  // 이 PC에도 모델명별로 남겨, 등록 화면을 새로 열어도 그 모델에서 다시 뜨게 한다.
  await addAiResult({ modelName: r.modelName, fileName: photo.fileName, dataUrl: photo.dataUrl, source: photo.source, kind: photo.kind });
  return photo;
}

export default function Shoot3dPage() {
  const [modelName, setModelName] = useState("");
  const [isSet, setIsSet] = useState(false);
  const [itemCount, setItemCount] = useState(2);
  const [itemModels, setItemModels] = useState<Record<string, string>>({});
  const [colors, setColors] = useState<string[]>([]);
  const [memo, setMemo] = useState("");
  const slots = isSet ? itemSlots(itemCount) : SLOTS;
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const [photos, setPhotos] = useState<Partial<Record<SlotKey, SlotPhoto>>>({});
  const boxes = useRef<Partial<Record<SlotKey, HTMLDivElement | null>>>({});
  const [refs, setRefs] = useState<SlotPhoto[]>([]);
  const [selectedRef, setSelectedRef] = useState("");
  const refBoxes = useRef(new Map<string, HTMLDivElement>());
  const [requests, setRequests] = useState<Shoot3dRequest[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [sending, setSending] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [zoom, setZoom] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [picks, setPicks] = useState<Shoot3dSource["photos"]>([]);
  const [picksModel, setPicksModel] = useState("");
  const [active, setActive] = useState<Target | null>(null);
  const [warned, setWarned] = useState("");
  const options = useProductOptions();
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const refsRef = useRef(refs);
  refsRef.current = refs;
  const activeRef = useRef(active);
  activeRef.current = active;

  // 모델명 글자(w/m/u 다음 글자)가 팔찌와 다르면 접수 전에 알려 준다.
  const letter = modelName.trim().match(/^[wmu]([a-z])\d/i)?.[1]?.toLowerCase() || "";
  const letterName = categoryNames(options.config).find(name => categoryLetter(options.config, name) === letter) || "";
  const mismatch = !isSet && letter && letter !== categoryLetter(options.config, "팔찌")
    ? `모델명 ${modelName.trim()}의 글자 '${letter}'는 ${letterName || "팔찌가 아닌 종류"}예요. 지금은 팔찌만 맡길 수 있어요.`
    : "";

  const isSetRef = useRef(false);
  isSetRef.current = isSet;
  const modelRef = useRef(modelName);
  modelRef.current = modelName;
  /** 맡겼거나 비운 사진은 화면에 돌아와도 다시 띄우지 않는다('다시 가져오기'를 누르면 다시 뜬다). */
  const cleared = useRef(new Set<string>());
  // 팔찌 촬영은 적은 모델명과 다른 상품의 사진을 보여 주지 않는다.
  const otherModel = !isSet && Boolean(modelName.trim()) && Boolean(picksModel) && picksModel.toLowerCase() !== modelName.trim().toLowerCase();
  const shownPicks = otherModel ? [] : picks;
  const clearPicks = () => { picks.forEach(item => cleared.current.add(item.dataUrl)); setPicks([]); };

  /** 상품등록 화면의 사진(없으면 마지막으로 '등록 준비'한 사진)을 가져온다. 세트는 여러 모델을 모아야 해서 이미 뜬 사진에 더한다. */
  const loadPicks = useCallback(async () => {
    const set = isSetRef.current;
    const wanted = set ? "" : modelRef.current.trim() || new URLSearchParams(window.location.search).get("model") || "";
    const source = await askShoot3dSource(wanted);
    let list = source?.photos || [];
    let name = source?.model || wanted;
    if (!list.length) {
      const last = await loadLastPreparedPhotos().catch(() => null);
      if (last && (set || !name || last.model.toLowerCase() === name.toLowerCase())) {
        list = (last.photos || []).map(photo => ({ fileName: photo.name, dataUrl: photo.dataUrl }));
        name = name || last.model;
      }
    }
    list = list.filter(item => !cleared.current.has(item.dataUrl));
    setPicksModel(name);
    setPicks(prev => {
      if (!set) return list;
      const known = new Set(prev.map(item => item.dataUrl));
      return [...prev, ...list.filter(item => !known.has(item.dataUrl))];
    });
    if (list.length || !cleared.current.size) setModelName(prev => prev || name);
  }, []);
  useEffect(() => { if (isSet) void loadPicks(); }, [isSet, loadPicks]);
  // 다른 탭에서 사진을 고르고 이 화면으로 돌아오면 목록을 새로 가져온다.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void loadPicks(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [loadPicks]);

  /** 체크한 완성 사진만 보낸다. 목록에 1번부터 차례로 뜨도록 뒤에서부터 넣는다. */
  const sendChosen = async (r: Shoot3dRequest) => {
    setSending(r.id);
    const done: string[] = [];
    const photos: Shoot3dPhoto[] = [];
    let failed = "";
    let added = "";
    try {
      const target = await findShoot3dTarget(r.modelName);
      const otherName = target?.model && target.model.toLowerCase() !== r.modelName.toLowerCase() ? target.model : "";
      if (otherName && !window.confirm(`열려 있는 상품등록은 모델명 ${otherName}이고, 이 사진은 ${r.modelName}로 맡긴 거예요.\n${otherName} 사진 목록에 넣을까요?`)) {
        setSending("");
        return;
      }
      for (let index = r.results.length - 1; index >= 0; index -= 1) {
        const key = resultKey(r, r.results[index].file);
        if (!chosen.includes(key)) continue;
        photos.unshift(await sendResult(r, index));
        done.push(key);
      }
      if (target && photos.length && await addToShoot3dTarget(target, photos)) added = target.model || "작성 중";
    } catch (error) {
      failed = error instanceof Error ? error.message : "등록 이미지 목록으로 보내지 못했습니다.";
    }
    if (done.length) {
      const next = [...readSent().filter(item => !done.includes(item)), ...done].slice(-500);
      localStorage.setItem(SENT_KEY, JSON.stringify(next));
      setSent(next);
      setChosen(prev => prev.filter(item => !done.includes(item)));
      announceAiResults();
    }
    setMessage(failed || (added
      ? `${done.length}장을 열려 있는 상품등록(${added})의 3번 등록 이미지 목록에 넣었어요.`
      : `${done.length}장을 모델명 ${r.modelName} 앞으로 저장했어요. 상품등록 화면에서 모델명이 ${r.modelName}일 때 3번 등록 이미지 목록에 떠요.`));
    setSending("");
  };

  const load = useCallback(async () => {
    try {
      const list = (await call(API)).requests || [];
      setRequests(list);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* 저장 공간 부족은 무시 */ }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "접수 목록을 불러오지 못했습니다.");
    }
  }, []);

  useEffect(() => {
    setModelName(new URLSearchParams(window.location.search).get("model") || "");
    setSent(readSent());
    void loadPicks();
    try { const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]"); if (Array.isArray(cached)) setRequests(cached); } catch { /* 없음 */ }
    void load();
  }, [load, loadPicks]);

  const pick = async (key: SlotKey, file?: File | null) => {
    if (!file) return;
    try {
      const blob = await shrink(file);
      const preview = URL.createObjectURL(blob);
      const { naturalWidth: width, naturalHeight: height } = await readImage(preview);
      setPhotos(prev => ({ ...prev, [key]: { blob, preview, file, width, height, view: FULL_VIEW } }));
      // 사진 파일 이름에 모델명이 있으면 구성품 모델명 칸을 채운다.
      const found = key.startsWith("item-") ? modelFromName(file.name) : "";
      if (found) setItemModels(prev => prev[key] ? prev : { ...prev, [key]: found });
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 읽지 못했습니다.");
    }
  };

  const addRefs = async (files: File[]) => {
    for (const file of files) {
      try {
        // 저장 공간을 아끼려고 참고 사진은 더 작게 줄인다.
        const blob = await shrink(file, 800_000);
        if (refsRef.current.length >= MAX_REFS) { setMessage(`참고 사진은 ${MAX_REFS}장까지예요.`); return; }
        const preview = URL.createObjectURL(blob);
        const { naturalWidth: width, naturalHeight: height } = await readImage(preview);
        refsRef.current = [...refsRef.current, { blob, preview, file, width, height, view: FULL_VIEW }];
        setRefs(refsRef.current);
        setMessage("");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "사진을 읽지 못했습니다.");
      }
    }
  };

  /** 고른 칸부터, 안 골랐으면 빈 칸부터 차례로 넣고 남는 사진은 참고 사진에 넣는다. */
  const place = async (files: File[], first?: Target | null) => {
    if (first === "ref") { await addRefs(files); return; }
    const empty = slotsRef.current.map(slot => slot.key).filter(key => !photosRef.current[key]);
    const order = first ? [first, ...empty.filter(key => key !== first)] : empty;
    setActive(null);
    for (let index = 0; index < Math.min(files.length, order.length); index += 1) await pick(order[index], files[index]);
    await addRefs(files.slice(order.length));
  };
  const placeRef = useRef(place);
  placeRef.current = place;

  const useListed = async (index: number, slot?: Target) => {
    const item = shownPicks[index];
    if (!item) return;
    try {
      const blob = await (await fetch(item.dataUrl)).blob();
      await place([new File([blob], item.fileName, { type: blob.type })], slot || activeRef.current);
    } catch {
      setMessage("사진을 읽지 못했습니다.");
    }
  };

  const drop = (event: React.DragEvent, slot: Target) => {
    event.stopPropagation();
    event.preventDefault();
    const listed = event.dataTransfer.getData(DRAG_TYPE);
    if (listed) { void useListed(Number(listed), slot); return; }
    const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith("image/"));
    if (files.length) void place(files, slot);
  };

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data) return;
      let files = Array.from(data.files).filter(file => file.type.startsWith("image/"));
      if (!files.length) files = Array.from(data.items).filter(item => item.type.startsWith("image/")).map(item => item.getAsFile()).filter((file): file is File => Boolean(file));
      if (!files.length) return;
      event.preventDefault();
      void placeRef.current(files, activeRef.current);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const submit = async () => {
    if (!modelName.trim()) { setMessage("모델명을 입력해 주세요."); return; }
    const filled = slots.filter(slot => photos[slot.key]);
    if (isSet && !filled.length) { setMessage("구성품 사진을 1장 이상 골라 주세요."); return; }
    if (!isSet && filled.length < slots.length) { setMessage("사진 2장을 모두 골라 주세요."); return; }
    if (mismatch && warned !== mismatch) { setWarned(mismatch); setMessage("모델명과 종류를 확인해 주세요. 팔찌가 맞으면 '맡기기'를 한 번 더 눌러 주세요."); return; }
    setBusy(true);
    setMessage("사진을 올리는 중이에요…");
    try {
      // 확대해 둔 칸은 보이는 부분만 원본에서 잘라 올린다.
      const main: Array<[string, Blob]> = [];
      for (const [index, slot] of filled.entries()) {
        const photo = photos[slot.key]!;
        const box = boxes.current[slot.key];
        const region = box ? cropRegion(photo.view, photo, { width: box.clientWidth, height: box.clientHeight }) : undefined;
        main.push([isSet ? `item-${index + 1}` : slot.key, region ? await shrink(photo.file, 2_500_000, region) : photo.blob]);
      }
      const extra: Blob[] = [];
      for (const item of refs) {
        const box = refBoxes.current.get(item.preview);
        const region = box ? cropRegion(item.view, item, { width: box.clientWidth, height: box.clientHeight }) : undefined;
        extra.push(region ? await shrink(item.file, 800_000, region) : item.blob);
      }
      const { id } = await call(API, send("POST", isSet ? { modelName, kind: SET_KIND, colors, memo, itemModels: filled.map(slot => itemModels[slot.key] || "") } : { modelName }));
      const uploads: Array<[string, Blob]> = [...main, ...extra.map((blob, index) => [`ref-${index + 1}`, blob] as [string, Blob])];
      for (const [file, blob] of uploads) await call(fileUrl(id!, file), { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: blob });
      await call(API, send("PATCH", { id, status: "접수" }));
      setPhotos({});
      refsRef.current = [];
      setRefs([]);
      setModelName("");
      setItemModels({});
      setColors([]);
      setMemo("");
      clearPicks();
      setMessage("맡겼어요. 완성되면 아래 목록에 사진이 나타나요.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "맡기지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  /** 열려 있는 상품등록 탭의 모델명을 미리 채워 준다(직접 고쳐도 된다). */
  const startRename = async (r: Shoot3dRequest) => {
    setRenaming({ id: r.id, name: r.modelName });
    const open = (await findShoot3dTarget(r.modelName))?.model;
    if (open) setRenaming(prev => prev && prev.id === r.id && prev.name === r.modelName ? { id: r.id, name: open } : prev);
  };

  const rename = async () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) { setMessage("모델명을 입력해 주세요."); return; }
    try {
      await call(API, send("PATCH", { id: renaming.id, modelName: name }));
      setRenaming(null);
      setMessage(`모델명을 ${name}(으)로 고쳤어요. '등록 이미지로 보내기'를 누르면 ${name} 작업 중인 상품등록 탭으로 가요.`);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "모델명을 고치지 못했습니다.");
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
    <h1 style={{ margin: 0, fontSize: 24 }}>{isSet ? "세트 썸네일 맡기기" : "3D 촬영 맡기기"}</h1>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
      {[{ set: false, label: "3D 촬영" }, { set: true, label: "세트 썸네일" }].map(mode => <button key={mode.label} type="button" aria-pressed={isSet === mode.set} className={isSet === mode.set ? "softInkButton" : "softApricotButton"} onClick={() => { setIsSet(mode.set); setActive(null); setMessage(""); }}>{mode.label}</button>)}
    </div>
    <p style={{ margin: 0, color: wmsColors.muted, fontSize: 13 }}>{isSet ? "구성품 사진을 맡기면 Claude가 합성해 정사각형 썸네일 1장을 만들어요." : "사진 2장을 맡기면 Claude가 3D로 제품컷·착용컷 6장을 만들어요."} 바로 나오지는 않아요.</p>

    <section style={card}>
      <input value={modelName} onChange={e => setModelName(e.target.value)} placeholder={isSet ? "새 세트 상품의 모델명" : "모델명 (예: wb00287)"} aria-label="모델명" style={{ padding: 11, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, font: "inherit", width: "100%", boxSizing: "border-box" }} />
      {!isSet && <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6 }}>
        <button type="button" className="softSageButton" aria-pressed="true">팔찌</button>
        {["목걸이", "귀걸이"].map(name => <button key={name} type="button" className="softApricotButton" disabled style={{ opacity: 0.55, cursor: "default", flexDirection: "column", lineHeight: 1.3, fontSize: 13 }}>{name}<br />준비 중</button>)}
      </div>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        {slots.map(slot => <div key={slot.key} style={{ display: "grid", gap: 6, alignContent: "start" }}>
          <div ref={element => { boxes.current[slot.key] = element; }} role="button" tabIndex={0} aria-pressed={active === slot.key} onClick={() => setActive(slot.key)} onDragOver={e => e.preventDefault()} onDrop={e => drop(e, slot.key)}
            style={{ border: active === slot.key ? "2px solid #60766a" : `2px dashed ${wmsColors.borderStrong}`, borderRadius: 10, height: "min(42vw, 220px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4, cursor: "pointer", overflow: "hidden", background: active === slot.key ? wmsColors.greenSoft : wmsColors.surface }}>
            {photos[slot.key]
              ? <ZoomPhoto key={photos[slot.key]!.preview} src={photos[slot.key]!.preview} alt={slot.label} image={photos[slot.key]!} view={photos[slot.key]!.view} active={active === slot.key}
                onChange={view => setPhotos(prev => prev[slot.key] ? { ...prev, [slot.key]: { ...prev[slot.key]!, view } } : prev)} />
              : <><strong style={{ fontSize: 14 }}>{slot.label}</strong><span style={{ fontSize: 12, color: wmsColors.muted, padding: "0 6px" }}>{slot.hint}</span><span style={{ fontSize: 12, fontWeight: 800, color: wmsColors.greenDark, padding: "0 6px" }}>{active === slot.key ? "Ctrl+V로 붙여넣기" : "누르고 Ctrl+V · 끌어놓기"}</span></>}
          </div>
          <label className="softApricotButton touchOnly" style={{ minHeight: 34, padding: "6px 8px", fontSize: 13 }}>
            {slot.label.slice(0, 1)} 파일에서 고르기
            <input type="file" accept="image/*" hidden onChange={e => { void pick(slot.key, e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {isSet && <input value={itemModels[slot.key] || ""} onChange={e => setItemModels(prev => ({ ...prev, [slot.key]: e.target.value }))} placeholder="구성품 모델명 (선택)" aria-label={`${slot.label} 모델명`} style={{ padding: 8, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, font: "inherit", fontSize: 13, width: "100%", boxSizing: "border-box" }} />}
        </div>)}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, fontSize: 13 }}>
        <strong>고른 사진 {shownPicks.length}장</strong>
        <span style={{ display: "flex", gap: 6 }}>
          {shownPicks.length > 0 && <button type="button" className="softBeigeButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }} onClick={clearPicks}>비우기</button>}
          <button type="button" className="softBeigeButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }} onClick={() => { cleared.current.clear(); void loadPicks(); }}>다시 가져오기</button>
        </span>
      </div>
      {shownPicks.length
        ? <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(76px,1fr))", gap: 6, maxHeight: 260, overflowY: "auto" }}>
          {shownPicks.map((item, index) => <button key={`${item.fileName}-${index}`} type="button" title={item.fileName} draggable onDragStart={e => e.dataTransfer.setData(DRAG_TYPE, String(index))} onClick={() => void useListed(index)}
            style={{ padding: 0, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#f7f3ee", aspectRatio: "1", overflow: "hidden", cursor: "grab" }}>
            <img src={item.dataUrl} alt={item.fileName} draggable={false} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
          </button>)}
        </div>
        : <span style={{ fontSize: 12, color: wmsColors.muted }}>상품등록 화면에 사진이 있으면 여기에 떠요. 끌어다 놓거나 눌러서 넣어요.</span>}
      {isSet && <>
        {itemCount < MAX_ITEMS && <button type="button" className="softBeigeButton" style={{ minHeight: 34, padding: "6px 8px", fontSize: 13 }} onClick={() => setItemCount(count => Math.min(MAX_ITEMS, count + 1))}>＋ 구성품 칸 추가</button>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 6 }} role="group" aria-label="쓸 색">
          {SET_COLORS.map(color => <button key={color} type="button" aria-pressed={colors.includes(color)} className={colors.includes(color) ? "softSageButton" : "softApricotButton"} style={{ minHeight: 38, padding: "6px 4px", fontSize: 13 }} onClick={() => setColors(prev => prev.includes(color) ? prev.filter(item => item !== color) : [...prev, color])}>{colors.includes(color) ? "✓ " : ""}{color}</button>)}
        </div>
        <span style={{ fontSize: 12, color: wmsColors.muted }}>쓸 색은 여러 색이 한 장에 찍힌 사진일 때 골라요(선택).</span>
        <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="메모 (선택, 예: 목걸이를 위에)" aria-label="메모" style={{ padding: 9, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, font: "inherit", fontSize: 13, width: "100%", boxSizing: "border-box" }} />
      </>}
      {(slots.some(slot => photos[slot.key]) || refs.length > 0) && <span style={{ fontSize: 12, color: wmsColors.muted }}>사진을 누른 뒤 휠로 확대·축소, 끌어서 옮기기. 확대하면 보이는 부분만 맡겨요.</span>}
      <div role="button" tabIndex={0} aria-label="참고 사진 칸" aria-pressed={active === "ref"} onClick={() => { setActive("ref"); setSelectedRef(""); }} onDragOver={e => e.preventDefault()} onDrop={e => drop(e, "ref")}
        style={{ border: active === "ref" ? "2px solid #60766a" : `2px dashed ${wmsColors.borderStrong}`, borderRadius: 10, padding: 6, display: "grid", gap: 6, cursor: "pointer", background: active === "ref" ? wmsColors.greenSoft : wmsColors.surface }}>
        <span style={{ fontSize: 13 }}><strong>{isSet ? "" : "③ "}참고 사진 (선택, {refs.length}/{MAX_REFS})</strong> <span style={{ color: wmsColors.muted, fontSize: 12 }}>{isSet ? "원하는 느낌의 예시 사진" : "착용컷 샘플, 펜던트·체인이 잘 보이는 컷"}</span></span>
        {refs.length > 0 && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 6 }}>
          {refs.map((item, index) => {
            const selected = active === "ref" && selectedRef === item.preview;
            return <div key={item.preview} ref={element => { if (element) refBoxes.current.set(item.preview, element); else refBoxes.current.delete(item.preview); }}
              onClick={event => { event.stopPropagation(); setActive("ref"); setSelectedRef(item.preview); }}
              style={{ position: "relative", height: 180, border: selected ? "2px solid #60766a" : `1px solid ${wmsColors.border}`, borderRadius: 8, overflow: "hidden", background: "#fff" }}>
              <ZoomPhoto src={item.preview} alt={`참고 ${index + 1}`} image={item} view={item.view} active={selected}
                onChange={view => setRefs(prev => prev.map(other => other.preview === item.preview ? { ...other, view } : other))} />
              <button type="button" aria-label={`참고 ${index + 1} 빼기`} onClick={e => { e.stopPropagation(); refsRef.current = refsRef.current.filter(other => other.preview !== item.preview); setRefs(refsRef.current); }}
                style={{ position: "absolute", top: 2, right: 2, width: 24, height: 24, minHeight: 0, padding: 0, borderRadius: 8, border: `1px solid ${wmsColors.border}`, background: "#fff", cursor: "pointer", lineHeight: 1 }}>×</button>
            </div>;
          })}
        </div>}
        <span style={{ fontSize: 12, fontWeight: 800, color: wmsColors.greenDark }}>{active === "ref" ? "Ctrl+V로 붙여넣기, 아래 사진 누르기" : "누르고 Ctrl+V · 끌어놓기"}</span>
      </div>
      <label className="softApricotButton touchOnly" style={{ minHeight: 34, padding: "6px 8px", fontSize: 13 }}>
        {isSet ? "참고 사진" : "③"} 파일에서 고르기
        <input type="file" accept="image/*" multiple hidden onChange={e => { void addRefs(Array.from(e.target.files || [])); e.target.value = ""; }} />
      </label>
      {mismatch && <p role="alert" style={{ margin: 0, padding: "8px 10px", borderRadius: 8, background: wmsColors.warnSoft, color: wmsColors.warnText, fontSize: 13, fontWeight: 700 }}>{mismatch}</p>}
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
        {renaming?.id === r.id ? <>
          <input autoFocus value={renaming.name} aria-label="모델명 고치기" onChange={e => setRenaming({ id: r.id, name: e.target.value })}
            onKeyDown={e => { if (e.key === "Enter") void rename(); if (e.key === "Escape") setRenaming(null); }}
            style={{ padding: "4px 8px", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, font: "inherit", width: 150 }} />
          <button type="button" onClick={() => void rename()} className="softPinkButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }}>저장</button>
          <button type="button" onClick={() => setRenaming(null)} className="softApricotButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }}>취소</button>
        </> : <>
          <strong style={{ fontSize: 15 }}>{r.modelName}</strong>
          <button type="button" onClick={() => void startRename(r)} className="softApricotButton" style={{ minHeight: 30, padding: "4px 10px", fontSize: 12 }}>모델명 수정</button>
        </>}
        <span style={{ padding: "2px 8px", borderRadius: 999, fontWeight: 800, background: r.status === "완성" ? wmsColors.greenSoft : wmsColors.bronzeSoft, color: r.status === "완성" ? wmsColors.greenDark : wmsColors.bronze }}>{r.status}</span>
        <span style={{ color: wmsColors.muted }}>{r.kind} · {new Date(r.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
        <button type="button" onClick={() => confirmDelete === r.id ? void remove(r.id) : setConfirmDelete(r.id)} className={confirmDelete === r.id ? "softPinkButton" : "softApricotButton"} style={{ marginLeft: "auto", minHeight: 30, padding: "4px 10px", fontSize: 12 }}>{confirmDelete === r.id ? "정말 지우기" : "지우기"}</button>
      </div>
      {r.status === "완성"
        ? <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 6 }}>{r.results.map((item, i) => {
            const key = resultKey(r, item.file);
            const picked = chosen.includes(key);
            const src = `${fileUrl(r.id, item.file)}&v=${encodeURIComponent(r.updatedAt)}`;
            return <div key={item.file} style={{ position: "relative" }}>
              <button type="button" aria-pressed={picked} aria-label={`완성 ${i + 1} 고르기`} onClick={() => setChosen(prev => picked ? prev.filter(other => other !== key) : [...prev, key])}
                style={{ display: "block", width: "100%", padding: 0, minHeight: 0, border: picked ? "3px solid #60766a" : `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#f7f3ee", aspectRatio: "1", overflow: "hidden", cursor: "pointer" }}>
                <img src={src} alt={`완성 ${i + 1}`} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
              </button>
              {(picked || sent.includes(key)) && <span style={{ position: "absolute", top: 6, left: 6, padding: "2px 8px", borderRadius: 999, fontSize: 12, fontWeight: 800, pointerEvents: "none", background: picked ? "#60766a" : "#fff", color: picked ? "#fff" : wmsColors.greenDark }}>{picked ? "✓ 선택" : "보냄"}</span>}
              <button type="button" aria-label={`완성 ${i + 1} 크게 보기`} onClick={() => setZoom(src)} style={{ position: "absolute", right: 4, bottom: 4, width: 30, height: 30, minHeight: 0, padding: 0, borderRadius: 8, border: `1px solid ${wmsColors.border}`, background: "#fff", cursor: "zoom-in" }}>🔍</button>
            </div>;
          })}</div>
          {(() => {
            const keys = r.results.map(item => resultKey(r, item.file));
            const count = keys.filter(key => chosen.includes(key)).length;
            return <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 6 }}>
              <button type="button" className="softApricotButton" style={{ minHeight: 40 }} onClick={() => setChosen(prev => count === keys.length ? prev.filter(key => !keys.includes(key)) : [...prev.filter(key => !keys.includes(key)), ...keys])}>{count === keys.length ? "전체 해제" : "전체 선택"}</button>
              <button type="button" className="softPinkButton" style={{ minHeight: 40 }} disabled={!count || sending === r.id} onClick={() => void sendChosen(r)}>{sending === r.id ? "보내는 중…" : count ? `선택한 ${count}장 등록 이미지로 보내기` : "사진을 눌러 골라 주세요"}</button>
            </div>;
          })()}
        </>
        : null}
      {/* 2026-12-29 맡긴 원본은 완성 뒤에도 따로 작게 보여 준다. 고르기·보내기는 완성본(r.results)만. */}
      {r.inputs.length > 0 && <div style={{ display: "grid", gap: 4, borderTop: r.status === "완성" ? `1px solid ${wmsColors.border}` : "none", paddingTop: r.status === "완성" ? 6 : 0 }}>
        <span style={{ fontSize: 12, fontWeight: 800, color: wmsColors.muted }}>내가 넣은 원본 {r.inputs.length}장</span>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,76px)", gap: 6 }}>{r.inputs.map(file => <div key={file} style={{ display: "grid", gap: 2, textAlign: "center" }}>
          {thumb(fileUrl(r.id, file), inputLabel(file))}
          <span style={{ fontSize: 11, color: wmsColors.muted }}>{inputLabel(file).replace("가까이 찍은 사진", "가까이 사진")}</span>
        </div>)}</div>
      </div>}
    </article>)}

    {zoom && <div role="dialog" aria-modal="true" onClick={() => setZoom("")} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, cursor: "zoom-out" }}>
      <img src={zoom} alt="크게 보기" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", background: "#fff", borderRadius: 8 }} />
    </div>}
  </main>;
}
