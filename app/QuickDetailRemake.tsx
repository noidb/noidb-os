"use client";

import { copyImageToClipboard, isCopyKey } from "@/lib/copy-image";
import { ChangeEvent, ClipboardEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { extendToSquareCanvas } from "@/lib/thumbnail/fit";
import { readImageFile, shrinkForUpload, splitDetailPage, type QuickDetailColor, type QuickDetailSection, type QuickDetailStyle } from "@/lib/image-generator/quick-detail";
import ProductProtectionModal from "@/lib/image-generator/ProductProtectionModal";
import { orderShotSet, resolveShotRole } from "@/lib/image-generator/shot-set";
import { unreviewed, withReviewNote } from "@/lib/image-generator/review-note";
import { deleteQuickDraft, getQuickDraft, LATEST_DRAFT_ID, lightQuickDraft, listQuickDrafts, saveQuickDraft, type QuickDetailDraft } from "@/lib/image-generator/quick-drafts";
import { addAiResult, migrateOldAiResults } from "@/lib/image-generator/ai-results";
import { deleteKeptPhotos, getKeptPhoto, KEPT_CHANGED_EVENT, listKeptPhotos, type KeptPhoto } from "@/lib/image-generator/kept-photos";
import styles from "./quick-detail.module.css";

const STYLE_OPTIONS: Array<{ value: QuickDetailStyle; title: string; description: string }> = [
  { value: "clean", title: "밝은 주얼리 화이트", description: "밝고 깨끗한 쇼핑몰 제품사진 분위기" },
  { value: "ivory", title: "고급 아이보리", description: "따뜻하고 부드러운 고급 주얼리 분위기" },
  { value: "modern", title: "모던 그레이", description: "차분하고 세련된 현대적인 분위기" },
];

/** 제품 컬러 견본. swatch는 화면에 보이는 동그란 색(금속 느낌의 그라데이션). */
const COLOR_OPTIONS: Array<{ value: QuickDetailColor; title: string; swatch: string }> = [
  { value: "original", title: "원본 유지", swatch: "#ffffff" },
  { value: "rosegold", title: "로즈골드", swatch: "linear-gradient(135deg,#f3d2c4,#d9a28f)" },
  { value: "silver", title: "실버", swatch: "linear-gradient(135deg,#f2f3f4,#b9bcc0)" },
  { value: "gold", title: "골드", swatch: "linear-gradient(135deg,#f3e2a6,#d4b04a)" },
  { value: "black", title: "블랙", swatch: "linear-gradient(135deg,#5a5a5a,#1c1c1c)" },
  { value: "white", title: "화이트", swatch: "linear-gradient(135deg,#ffffff,#e9e9e9)" },
  // 2026-12-14 원단 상품(머플러·모자 등) 색 자체를 네이비로 바꾼다.
  { value: "navy", title: "네이비", swatch: "linear-gradient(135deg,#6a84a8,#4f6a8f)" },
  // 2026-12-14 기준컬러: 아래 '사진별 확인'에서 고른 사진(상품만 크게 나온 사진)의 상품 색으로 모두 맞춘다.
  { value: "reference", title: "기준컬러", swatch: "conic-gradient(#d9a28f,#d4b04a,#9fb7a4,#6a84a8,#b79fc0,#d9a28f)" },
];

type Result = { dataUrl: string; sectionCount: number; width: number; height: number };
type CutHole = { from: number; to: number };
type CutSnapshot = { top: number; bottom: number; holes: CutHole[]; dataUrl?: string };
/** holes: 가운데 잘라내기로 뺄 구간(0~1 비율). holeStart: 가운데 잘라내기에서 첫 번째 클릭 위치. */
type CutState = { dataUrl: string; name: string; top: number; bottom: number; holes: CutHole[]; holeStart: number | null; mode: "top" | "bottom" | "hole" | "erase"; history: CutSnapshot[]; origUrl: string };
type EraseBox = { x0: number; y0: number; x1: number; y1: number };

/** 가운데 구간을 빼낼 때 사진 사이에 남기는 간격. 상세페이지 만들기의 기본 간격(780px 기준 90px)과 같은 비율. */
const HOLE_GAP_PER_780 = 90;

/** 위·아래 자름선 안쪽에서 holes 구간을 뺀 나머지 조각들. */
function keptRanges(top: number, bottom: number, holes: CutHole[]): Array<[number, number]> {
  const sorted = holes
    .map(hole => ({ from: Math.max(top, hole.from), to: Math.min(bottom, hole.to) }))
    .filter(hole => hole.to > hole.from)
    .sort((a, b) => a.from - b.from);
  const ranges: Array<[number, number]> = [];
  let cursor = top;
  for (const hole of sorted) {
    if (hole.from > cursor) ranges.push([cursor, hole.from]);
    cursor = Math.max(cursor, hole.to);
  }
  if (cursor < bottom) ranges.push([cursor, bottom]);
  return ranges;
}

/** 2026-11-17 5번 목록에 넣는 정사각형 크기. 예전엔 1000px로 고정해 큰 원본도 작게 줄어 확대하면 깨졌다. 원본 긴 변을 따르되 1000~2000px로 한다(원본보다 키우지는 않는다). */
async function listSquareSize(dataUrl: string): Promise<number> {
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("사진을 불러오지 못했습니다."));
      element.src = dataUrl;
    });
    return Math.max(1000, Math.min(2000, Math.max(image.naturalWidth, image.naturalHeight)));
  } catch {
    return 1000;
  }
}

type Props = {
  headerUrl: string;
  footerUrl: string;
  modelName: string;
  /** 상품 카테고리(귀걸이일 때만 AI에 귀 노출 지시를 넣는다). */
  category?: string;
  productGender?: string;
  incomingFile: File | null;
  incomingToken: number;
  /** 2026-11-30 재등록 상품에서 사진선택 때 골라 둔 기존 상세페이지 후보. 있으면 1번 칸에 "기존상세페이지 사용" 버튼이 보인다. */
  preparedDetail?: { name: string; file: File } | null;
  /** 불러온 기존 상세페이지를 도매꾹 폴더에 모델명_01.jpg … 조각으로만 저장한다(결과 문구를 돌려준다). */
  onDomeSplitOnly?: (file: File) => Promise<string>;
  onComplete: (result: { dataUrl: string; sections: QuickDetailSection[]; logoApplied?: boolean }) => void;
  /** slotKey가 있으면 그 사진은 목록이 아니라 해당 칸(같은 칸)으로 들어간다. */
  onAddToList: (items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slotKey?: string; ai?: boolean; review?: string; preEnhance?: string }>) => void;
  /** 2026-11-17 칸의 [AI 편집] 버튼: 고른 칸 사진을 바로 가져와 AI 편집까지 시작한다. 결과는 slotKey 칸으로 돌아간다. */
  /** 칸에서 '기준' 버튼으로 기준 사진을 골랐는지(편집 요청 전에도 '같은 상품' 스위치를 보여 준다). */
  slotAnchorSelected?: boolean;
  /** AI 편집이 시작·끝날 때 알려 준다(칸의 '편집 중' 표시를 끄기 위해). */
  onEditingChange?: (editing: boolean) => void;
  request?: { token: number; append?: boolean; shapeRef?: string; images: Array<{ dataUrl: string; name: string; slotKey?: string; anchor?: boolean; role?: string; productProtectionMask?: string }> } | null;
  onProtectionNeeded?: (slotKey?: string) => void;
  /** 2026-12-22 아래 '사진별 확인'에 사진이 몇 장 있는지(위 칸의 버튼이 '추가'로 바뀌는 데 쓴다). */
  onSectionCount?: (count: number) => void;
  /** 2026-11-17 "사진별 확인"을 그릴 자리(요소 id). 칸 아래에 두려고 쓴다. 없으면 이 자리에 그대로 그린다. */
  reviewHostId?: string;
  /** 4번 사진 칸에서 바로 편집할 때: 사진을 아래에 복제하지 않고, 1·2번 설정만 사진 목록 위에 보여 준다. */
  slotMode?: boolean;
  /** 5번 상세페이지에서 기존 상세페이지를 가져오고 자르는 1번 작업만 따로 보여 준다. */
  sourceOnly?: boolean;
  slotButtons?: React.ReactNode;
  /** 5번 쿠팡 등록이미지(목록·칸)의 사진. 상세페이지 없이 여기서 골라 바로 AI 편집을 시작할 수 있다. */
  poolImages?: Array<{ dataUrl: string; fileName: string }>;
  /** 2026-12-11 지금 5번 이미지 목록·칸에 실제로 있는 사진(dataUrl·source). 여기서 빠진 사진은 '추가됨'으로 보지 않고 다시 넣을 수 있게 한다. */
  presentImages?: Set<string>;
};

/** 2026-11-04 쿠팡은 상세페이지 가로 780px 미만을 반려한다. 기존 상세페이지를 자르거나 로고를 붙인 결과가 더 좁으면 780px로 키운다(780 이상이면 그대로). */
const MIN_DETAIL_WIDTH = 780;
export async function ensureMinWidth(dataUrl: string): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("상세페이지를 불러오지 못했습니다."));
    element.src = dataUrl;
  });
  if (image.naturalWidth >= MIN_DETAIL_WIDTH) return dataUrl;
  const canvas = document.createElement("canvas");
  canvas.width = MIN_DETAIL_WIDTH;
  canvas.height = Math.max(1, Math.round(image.naturalHeight * MIN_DETAIL_WIDTH / image.naturalWidth));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.97);
}

/** 2026-12-16 부분 지우기: 네모 영역(0~1 비율)을 테두리 바깥 가로 양쪽 색을 줄마다 이어서 채운다. AI 호출 없음. */
async function eraseRegionDataUrl(dataUrl: string, box: EraseBox): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("상세페이지를 불러오지 못했습니다."));
    element.src = dataUrl;
  });
  const W = image.naturalWidth, H = image.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
  ctx.drawImage(image, 0, 0);
  const x0 = Math.max(0, Math.round(Math.min(box.x0, box.x1) * W)), x1 = Math.min(W, Math.round(Math.max(box.x0, box.x1) * W));
  const y0 = Math.max(0, Math.round(Math.min(box.y0, box.y1) * H)), y1 = Math.min(H, Math.round(Math.max(box.y0, box.y1) * H));
  if (x1 - x0 < 2 || y1 - y0 < 2) throw new Error("지울 영역이 너무 작습니다. 조금 더 크게 드래그해 주세요.");
  const band = 4, smooth = 3;
  const median = (values: number[]) => { const a = [...values].sort((m, n) => m - n); return a[Math.floor(a.length / 2)]; };
  const sideColor = (xs: number, xe: number, y: number): [number, number, number] | null => {
    if (xe - xs < 1) return null;
    const ya = Math.max(0, y - smooth), yb = Math.min(H - 1, y + smooth);
    const data = ctx.getImageData(xs, ya, xe - xs, yb - ya + 1).data;
    const r: number[] = [], g: number[] = [], b: number[] = [];
    for (let i = 0; i < data.length; i += 4) { r.push(data[i]); g.push(data[i + 1]); b.push(data[i + 2]); }
    return [median(r), median(g), median(b)];
  };
  const out = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  for (let y = y0; y < y1; y += 1) {
    const left = sideColor(Math.max(0, x0 - band), x0, y);
    const right = sideColor(x1, Math.min(W, x1 + band), y);
    const a = left || right || [255, 255, 255];
    const c = right || left || [255, 255, 255];
    for (let x = x0; x < x1; x += 1) {
      const t = (x - x0) / Math.max(1, x1 - x0 - 1);
      const i = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
      out.data[i] = Math.round(a[0] + (c[0] - a[0]) * t);
      out.data[i + 1] = Math.round(a[1] + (c[1] - a[1]) * t);
      out.data[i + 2] = Math.round(a[2] + (c[2] - a[2]) * t);
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, x0, y0);
  return canvas.toDataURL("image/jpeg", 0.95);
}

async function cropDataUrl(dataUrl: string, top: number, bottom: number, holes: CutHole[] = []): Promise<string> {
  return ensureMinWidth(await cropDataUrlRaw(dataUrl, top, bottom, holes));
}

async function cropDataUrlRaw(dataUrl: string, top: number, bottom: number, holes: CutHole[] = []): Promise<string> {
  if (top <= 0 && bottom >= 1 && !holes.length) return dataUrl;
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("상세페이지를 불러오지 못했습니다."));
    element.src = dataUrl;
  });
  const ranges = keptRanges(top, bottom, holes).map(([from, to]) => {
    const y = Math.round(image.naturalHeight * from);
    return { y, h: Math.max(1, Math.round(image.naturalHeight * to) - y) };
  });
  if (!ranges.length) throw new Error("사용할 구간이 없습니다. 가운데 잘라내기를 되돌려주세요.");
  // 빼낸 자리에는 사이트 기본 간격(흰색)을 한 번만 넣는다.
  const gap = ranges.length > 1 ? Math.round(image.naturalWidth * HOLE_GAP_PER_780 / 780) : 0;
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = ranges.reduce((sum, range) => sum + range.h, 0) + gap * (ranges.length - 1);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let offset = 0;
  for (const range of ranges) {
    ctx.drawImage(image, 0, range.y, image.naturalWidth, range.h, 0, offset, image.naturalWidth, range.h);
    offset += range.h + gap;
  }
  return canvas.toDataURL("image/jpeg", 0.97);
}

// 위를 잘라 로고가 없어진 상세페이지 맨 위에 6번 상단 로고 이미지를 같은 폭으로 붙인다(6번 상단 로고 칸의 "상세페이지 사용").
export async function prependHeader(dataUrl: string, headerUrl: string): Promise<string> {
  return ensureMinWidth(await prependHeaderRaw(dataUrl, headerUrl));
}

async function prependHeaderRaw(dataUrl: string, headerUrl: string): Promise<string> {
  const load = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("상단 로고 이미지를 불러오지 못했습니다."));
    element.src = src;
  });
  const [page, header] = await Promise.all([load(dataUrl), load(headerUrl)]);
  const width = page.naturalWidth;
  const headerHeight = Math.round(header.naturalHeight * (width / header.naturalWidth));
  // 새로 만드는 상세페이지와 같은 비율(780px 기준 90px)로 로고 아래 여백을 둔다.
  const gap = Math.round(width * 90 / 780);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = headerHeight + gap + page.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(header, 0, 0, width, headerHeight);
  ctx.drawImage(page, 0, headerHeight + gap);
  return canvas.toDataURL("image/jpeg", 0.97);
}

function newDraftId() {
  return `quick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 아직 제품컷·착용컷을 구분하지 않은 사진의 표시. AI 편집을 시작할 때 이 표시가 있는 사진만 자동으로 구분한다. */
const UNSORTED_REASON = "직접 확인해주세요.";

type WearLook = { skin: string; eyes: string; hair: string; hairstyle: string; clothing: string; garment: string; background: string; faceType: string; pose: string; neck?: string };

const WEAR_LOOK_OPTIONS: { skin: string[]; eyes: string[]; hair: string[]; hairstyle: string[]; clothing: string[]; garment: string[]; background: string[]; faceType: string[]; pose: string[] } = {
  skin: ["light warm-ivory skin tone with a soft peach undertone", "fair neutral skin tone with a faint rosy undertone", "light beige skin tone with a gentle golden undertone"],
  eyes: ["soft dark-brown eyes with a natural almond shape", "warm hazel-brown eyes with a gentle natural shape"],
  hair: ["soft chestnut brown", "natural dark brown", "warm medium brown", "soft espresso brown"],
  // 2026-12-28 연하고 차분한 색만(액세서리를 살림). 원본이 흰·크림 니트라 흰색 계열은 뺀다(바뀐 것이 안 보임). 하늘색은 사용자가 거부.
  clothing: ["white", "light beige", "light cream", "ivory", "light gray"],
  // 원본과 확실히 다른 머리 모양·옷 디자인. 한 세트에서 한 번만 정해 같은 모델로 쓴다.
  hairstyle: [
    "a low loose ponytail with a few soft face-framing strands and no fringe",
    "a neat half-up style with the forehead visible",
    "a sleek straight shoulder-length bob with a deep side part and no bangs",
    "long sleek straight hair with a clean center part, forehead visible, tucked behind both ears",
  ],
  // 니트끼리는 바뀐 것처럼 안 보여서 옷 종류(셔츠·블라우스·가디건·재킷)를 바꾼다.
  // 2026-12-29 주름 잡힌 블라우스는 사용자가 거부. 장식 없는 깔끔하고 몸에 맞는 옷만.
  garment: [
    "crisp fitted button-up shirt with a pointed collar, smooth and without gathers",
    "fine-gauge fitted cardigan with a simple V neckline and small buttons",
    "clean single-breasted tailored jacket with slim lapels over a plain round-neck inner top",
    "fitted fine-knit polo top with a neat flat collar",
  ],
  background: ["soft cream", "pale ivory", "light warm gray", "pale pink-beige"],
  faceType: [
    "a rounder soft face with large round eyes, straight soft eyebrows, a small rounded nose and fuller lips",
    "a slim oval face with long almond eyes, gently arched eyebrows, a higher nose bridge and a wider smile",
    "a heart-shaped face with bright upturned eyes, short soft eyebrows, a small straight nose and a defined cupid's-bow lip",
    "a longer elegant face with calm single-lidded eyes, flat natural eyebrows, a slender nose and thin soft lips",
  ],
  pose: [
    "turn the gaze to the camera with a gentle head tilt, and relax the fingers into a softer curl",
    "lower the chin and look down to the other side, and open the fingers more",
    "turn the head further into a three-quarter view and rotate the hand so the fingers rest near the jaw",
    "lift the chin slightly with a soft smile, and raise the forearm to a more upright angle",
  ],
};

/** '밝은 주얼리 화이트' 전용: 피부는 밝고 중립적으로(분홍·피치·베이지 기운 없이), 옷은 거의 흰색, 배경은 흰색. */
const CLEAN_WEAR_LOOK_OPTIONS: typeof WEAR_LOOK_OPTIONS = {
  skin: ["bright fair neutral skin tone, clean and luminous, with no pink, peach or beige cast", "light fair skin tone with a very faint neutral undertone, bright and even"],
  eyes: WEAR_LOOK_OPTIONS.eyes,
  hair: WEAR_LOOK_OPTIONS.hair,
  clothing: WEAR_LOOK_OPTIONS.clothing,
  hairstyle: WEAR_LOOK_OPTIONS.hairstyle,
  garment: WEAR_LOOK_OPTIONS.garment,
  background: ["pure white"],
  faceType: WEAR_LOOK_OPTIONS.faceType,
  pose: WEAR_LOOK_OPTIONS.pose,
};

function pickOne<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

// 2026-12-29 옷 색·목선은 상품(모델명·설정)마다 하나로 정해, 따로 돌리거나 새로고침해도 같은 옷이 나오게 한다.
const WEAR_NECKS = ["a plain round crew neckline", "a shallow V neckline", "a soft wide boat neckline"];

function makeWearLook(style: QuickDetailStyle = "clean", key = ""): WearLook {
  const seed = Array.from(key).reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  const options = style === "clean" ? CLEAN_WEAR_LOOK_OPTIONS : WEAR_LOOK_OPTIONS;
  return {
    skin: pickOne(options.skin),
    eyes: pickOne(options.eyes),
    hair: pickOne(options.hair),
    hairstyle: pickOne(options.hairstyle),
    clothing: options.clothing[seed % options.clothing.length],
    neck: WEAR_NECKS[Math.floor(seed / 7) % WEAR_NECKS.length],
    garment: pickOne(options.garment),
    background: pickOne(options.background),
    faceType: pickOne(options.faceType),
    pose: pickOne(options.pose),
  };
}

/** 2026-12-22 완성된(고화질) 사진에서 사각형을 드래그해 클로즈업을 여러 장 잘라 낸다. 브라우저에서만 처리(AI 비용 없음). */
function PartCropModal({ src, label, onClose, onAdd }: { src: string; label: string; onClose: () => void; onAdd: (crops: string[]) => Promise<void> }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [crops, setCrops] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState("사진 위에서 잘라 쓸 부분을 마우스로 드래그하세요. 여러 번 반복할 수 있습니다.");
  const point = (event: React.PointerEvent) => {
    const rect = boxRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) };
  };
  async function cutOut(box: { x0: number; y0: number; x1: number; y1: number }) {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => { const el = new Image(); el.onload = () => resolve(el); el.onerror = () => reject(new Error("사진을 불러오지 못했습니다.")); el.src = src; });
    const left = Math.min(box.x0, box.x1), top = Math.min(box.y0, box.y1);
    const w = Math.abs(box.x1 - box.x0), h = Math.abs(box.y1 - box.y0);
    const sw = Math.round(w * image.naturalWidth), sh = Math.round(h * image.naturalHeight);
    if (sw < 200 || sh < 200) { setNote("너무 작게 선택했습니다. 조금 더 크게 드래그하세요."); return; }
    const canvas = document.createElement("canvas");
    canvas.width = sw; canvas.height = sh;
    canvas.getContext("2d")!.drawImage(image, Math.round(left * image.naturalWidth), Math.round(top * image.naturalHeight), sw, sh, 0, 0, sw, sh);
    const url = canvas.toDataURL("image/jpeg", 0.95);
    setCrops(list => [...list, url]);
    setNote(`클로즈업 ${crops.length + 1}장 선택됨 (${sw}×${sh}px). 더 자르거나 아래 버튼으로 추가하세요.`);
  }
  return <div style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,.75)", display: "flex", flexDirection: "column", alignItems: "center", padding: 12, overflow: "auto" }}>
    <div style={{ background: "#fff", borderRadius: 8, padding: 10, maxWidth: 980, width: "100%", boxSizing: "border-box" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <strong>{label} 부분 잘라쓰기</strong>
        <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working || !crops.length}
          onClick={() => { setWorking(true); void onAdd(crops).catch(error => { setNote(error instanceof Error ? error.message : "추가하지 못했습니다."); setWorking(false); }); }}>{`잘라낸 ${crops.length}장 4번 목록에 추가`}</button>
        <button type="button" className="softApricotButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working || !crops.length} onClick={() => setCrops(list => list.slice(0, -1))}>마지막 취소</button>
        <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working} onClick={onClose}>닫기</button>
        <span style={{ fontSize: 12, color: "#4b4744" }}>{note}</span>
      </div>
      <div ref={boxRef} style={{ position: "relative", touchAction: "none", cursor: "crosshair", lineHeight: 0 }}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); const p = point(event); setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y }); }}
        onPointerMove={event => { if (!drag) return; const p = point(event); setDrag({ ...drag, x1: p.x, y1: p.y }); }}
        onPointerUp={() => { if (!drag) return; const box = drag; setDrag(null); void cutOut(box); }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="잘라낼 사진" draggable={false} style={{ width: "100%", display: "block", userSelect: "none" }} />
        {crops.length > 0 && null}
        {drag && <div style={{ position: "absolute", left: `${Math.min(drag.x0, drag.x1) * 100}%`, top: `${Math.min(drag.y0, drag.y1) * 100}%`, width: `${Math.abs(drag.x1 - drag.x0) * 100}%`, height: `${Math.abs(drag.y1 - drag.y0) * 100}%`, border: "2px solid #60766a", background: "rgba(96,118,106,.2)" }} />}
      </div>
      {crops.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
        {crops.map((url, i) => /* eslint-disable-next-line @next/next/no-img-element */ <img key={i} src={url} alt={`클로즈업 ${i + 1}`} style={{ height: 90, borderRadius: 6, border: "1px solid #d8d3cc" }} />)}
      </div>}
    </div>
  </div>;
}


/** 2026-12-22 마스크 부분 편집(시험판): 바꿀 곳만 칠하고 바꿀 내용을 적으면, AI가 다시 그린 사진에서 칠한 곳만 가져와 원본에 합성한다. */
function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => { const el = new Image(); el.onload = () => resolve(el); el.onerror = () => reject(new Error("사진을 불러오지 못했습니다.")); el.src = src; });
}
function MaskEditModal({ src, label, onClose, onApply }: { src: string; label: string; onClose: () => void; onApply: (dataUrl: string) => void }) {
  const paintRef = useRef<HTMLCanvasElement>(null);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [brush, setBrush] = useState(48);
  const [erase, setErase] = useState(false);
  const [ask, setAsk] = useState("");
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState("");
  const [note, setNote] = useState("바꿀 곳(옷·배경 등)을 마우스로 칠하고, 아래에 바꿀 내용을 적으세요. 칠하지 않은 곳은 원본 그대로 남습니다.");
  useEffect(() => {
    let alive = true;
    void loadImage(src).then(image => {
      if (!alive) return;
      const scale = 1024 / Math.max(image.naturalWidth, image.naturalHeight);
      const w = Math.max(256, Math.round(image.naturalWidth * scale / 16) * 16);
      const h = Math.max(256, Math.round(image.naturalHeight * scale / 16) * 16);
      setDims({ w, h });
    }).catch(error => setNote(error instanceof Error ? error.message : "사진을 불러오지 못했습니다."));
    return () => { alive = false; };
  }, [src]);
  const pos = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width * event.currentTarget.width, y: (event.clientY - rect.top) / rect.height * event.currentTarget.height };
  };
  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const ctx = paintRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.strokeStyle = "rgba(220,38,38,1)";
    ctx.lineWidth = brush;
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke();
  };
  const hasPaint = () => {
    const canvas = paintRef.current;
    if (!canvas) return false;
    const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4 * 7) if (data[i] > 0) return true;
    return false;
  };
  async function run() {
    const paint = paintRef.current;
    if (!paint || !dims) return;
    if (!ask.trim()) { setNote("바꿀 내용을 적어 주세요. 예: 검정 반팔 티셔츠"); return; }
    if (!hasPaint()) { setNote("바꿀 곳을 먼저 칠해 주세요."); return; }
    setWorking(true);
    setNote("AI가 칠한 곳을 다시 그리는 중입니다(30~60초).");
    try {
      const base = await loadImage(src);
      const { w, h } = dims;
      const work = document.createElement("canvas"); work.width = w; work.height = h;
      work.getContext("2d")!.drawImage(base, 0, 0, w, h);
      const maskCanvas = document.createElement("canvas"); maskCanvas.width = w; maskCanvas.height = h;
      const mctx = maskCanvas.getContext("2d")!;
      const maskData = mctx.createImageData(w, h);
      const painted = paint.getContext("2d")!.getImageData(0, 0, w, h).data;
      for (let i = 0; i < painted.length; i += 4) { maskData.data[i] = 0; maskData.data[i + 1] = 0; maskData.data[i + 2] = 0; maskData.data[i + 3] = painted[i + 3] > 20 ? 0 : 255; }
      mctx.putImageData(maskData, 0, 0);
      const response = await fetch("/api/image-generator/mask-edit", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: work.toDataURL("image/jpeg", 0.92), mask: maskCanvas.toDataURL("image/png"), prompt: ask.trim(), width: w, height: h }),
      });
      const raw = await response.text();
      let data: { imageDataUrl?: string; error?: string } = {};
      try { data = JSON.parse(raw) as typeof data; } catch { /* JSON이 아님 */ }
      if (!response.ok || !data.imageDataUrl) throw new Error(data.error || (response.status === 413 ? "사진 용량이 너무 커서 보내지 못했습니다." : `부분 편집에 실패했습니다(${response.status}).`));
      // 칠한 곳만 AI 결과를 쓰고 나머지는 원본 픽셀 그대로(경계는 부드럽게 섞음).
      const result = await loadImage(data.imageDataUrl);
      const nw = base.naturalWidth, nh = base.naturalHeight;
      const out = document.createElement("canvas"); out.width = nw; out.height = nh;
      const octx = out.getContext("2d")!;
      octx.drawImage(base, 0, 0, nw, nh);
      const layer = document.createElement("canvas"); layer.width = nw; layer.height = nh;
      const lctx = layer.getContext("2d")!;
      lctx.drawImage(result, 0, 0, nw, nh);
      const soft = document.createElement("canvas"); soft.width = nw; soft.height = nh;
      const sctx = soft.getContext("2d")!;
      sctx.filter = `blur(${Math.max(2, Math.round(nw * 0.005))}px)`;
      sctx.drawImage(paint, 0, 0, nw, nh);
      sctx.drawImage(paint, 0, 0, nw, nh);
      lctx.globalCompositeOperation = "destination-in";
      lctx.drawImage(soft, 0, 0);
      octx.drawImage(layer, 0, 0);
      setPreview(out.toDataURL("image/jpeg", 0.95));
      setNote("칠한 곳만 바뀐 결과입니다. 마음에 들면 '이 결과 적용'을 누르세요. 아니면 다시 칠하거나 내용을 바꿔 다시 시도하세요.");
    } catch (error) {
      setNote(error instanceof Error ? error.message : "부분 편집에 실패했습니다.");
    } finally {
      setWorking(false);
    }
  }
  return <div style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,.75)", display: "flex", flexDirection: "column", alignItems: "center", padding: 12, overflow: "auto" }}>
    <div style={{ background: "#fff", borderRadius: 8, padding: 10, maxWidth: 760, width: "100%", boxSizing: "border-box" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <strong>{label} 부분 편집 (시험판)</strong>
        {preview
          ? <>
            <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} onClick={() => onApply(preview)}>이 결과 적용</button>
            <button type="button" className="softApricotButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} onClick={() => { setPreview(""); setNote("다시 칠하거나 내용을 바꿔 시도하세요."); }}>다시 시도</button>
          </>
          : <>
            <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working || !dims} onClick={() => void run()}>{working ? "AI 작업 중…" : "AI로 바꾸기"}</button>
            <button type="button" className={erase ? "softSageButton" : "softApricotButton"} style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working} onClick={() => setErase(value => !value)}>{erase ? "지우개 켜짐" : "지우개"}</button>
            <button type="button" className="softApricotButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working} onClick={() => { const canvas = paintRef.current; canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height); }}>칠한 것 지우기</button>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4 }}>붓 크기<input type="range" min={12} max={140} value={brush} onChange={event => setBrush(Number(event.target.value))} /></label>
          </>}
        <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "8px 16px", fontWeight: 800 }} disabled={working} onClick={onClose}>닫기</button>
      </div>
      {!preview && <input type="text" value={ask} onChange={event => setAsk(event.target.value)} maxLength={200} placeholder="칠한 곳을 무엇으로 바꿀까요? (예: 검정 반팔 티셔츠 / 깨끗한 흰 배경)" disabled={working}
        style={{ width: "100%", boxSizing: "border-box", padding: "9px 10px", border: "1px solid #d8d3cc", borderRadius: 8, marginBottom: 8, fontSize: 14 }} />}
      <div style={{ fontSize: 12, color: "#4b4744", marginBottom: 6 }}>{note}</div>
      <div style={{ position: "relative", lineHeight: 0 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={preview || src} alt="부분 편집할 사진" draggable={false} style={{ width: "100%", display: "block", userSelect: "none" }} />
        {dims && !preview && <canvas ref={paintRef} width={dims.w} height={dims.h}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0.5, touchAction: "none", cursor: "crosshair" }}
          onPointerDown={event => { if (working) return; event.currentTarget.setPointerCapture(event.pointerId); const p = pos(event); lastRef.current = p; stroke(p, p); }}
          onPointerMove={event => { if (!lastRef.current || working) return; const p = pos(event); stroke(lastRef.current, p); lastRef.current = p; }}
          onPointerUp={() => { lastRef.current = null; }} onPointerCancel={() => { lastRef.current = null; }} />}
      </div>
    </div>
  </div>;
}

type ThumbView = { zoom: number; x: number; y: number };
const DEFAULT_THUMB_VIEW: ThumbView = { zoom: 1, x: 0, y: 0 };
function isDefaultThumbView(view?: ThumbView) {
  return !view || (view.zoom <= 1.001 && Math.abs(view.x) < 0.001 && Math.abs(view.y) < 0.001);
}
function clampThumbView(view: ThumbView): ThumbView {
  const zoom = Math.max(1, Math.min(8, view.zoom));
  const limit = (zoom - 1) / 2;
  return { zoom, x: Math.max(-limit, Math.min(limit, view.x)), y: Math.max(-limit, Math.min(limit, view.y)) };
}
/** 2026-12-22 카드에서 확대·이동한 보기(정사각형 화면)를 실제 사진으로 잘라 만든다(AI 편집·등록이미지에 이 사진이 쓰인다). */
async function bakeThumbView(dataUrl: string, view: ThumbView): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => { const el = new Image(); el.onload = () => resolve(el); el.onerror = reject; el.src = dataUrl; });
  const w = img.naturalWidth, h = img.naturalHeight;
  const v = clampThumbView(view);
  const m = Math.min(w, h);
  const side = m / v.zoom;
  const cx = Math.max(side / 2, Math.min(w - side / 2, w / 2 - (v.x * m) / v.zoom));
  const cy = Math.max(side / 2, Math.min(h - side / 2, h / 2 - (v.y * m) / v.zoom));
  const out = Math.max(1, Math.round(Math.min(1600, side)));
  const canvas = document.createElement("canvas");
  canvas.width = out; canvas.height = out;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("사진을 자르지 못했습니다.");
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, out, out);
  return canvas.toDataURL("image/jpeg", 0.92);
}

/** 사진별 확인 카드 사진: 클릭하면 휠 확대·축소, 끌어서 위치 이동(1번 사진칸과 같은 방식). 더블클릭은 크게 보기. */
function ZoomableThumb({ src, alt, view, disabled, onView, onOpen }: { src: string; alt: string; view: ThumbView; disabled: boolean; onView: (view: ThumbView) => void; onOpen: () => void }) {
  const [active, setActive] = useState(false);
  const [local, setLocal] = useState<ThumbView>(view);
  const frameRef = useRef<HTMLDivElement>(null);
  const localRef = useRef(local);
  localRef.current = local;
  const activeRef = useRef(active);
  activeRef.current = active;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{ px: number; py: number; vx: number; vy: number } | null>(null);
  const apply = (next: ThumbView) => {
    const v = clampThumbView(next);
    localRef.current = v;
    setLocal(v);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => onViewRef.current(localRef.current), 350);
  };
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!activeRef.current) return;
      event.preventDefault();
      const v = localRef.current;
      apply({ ...v, zoom: v.zoom * (event.deltaY < 0 ? 1.06 : 1 / 1.06) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!active) return;
    const onOutside = (event: PointerEvent) => { if (frameRef.current && !frameRef.current.contains(event.target as Node)) setActive(false); };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [active]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const zoomed = !isDefaultThumbView(local);
  return (
    <div ref={frameRef} title={disabled ? "" : active ? "휠: 확대·축소 / 끌기: 위치 이동 / 더블클릭: 크게 보기" : "클릭하면 휠로 확대·축소, 끌어서 위치 이동(더블클릭: 크게 보기)"}
      style={{ position: "relative", overflow: "hidden", aspectRatio: "1", display: "block", margin: 0, gridTemplateColumns: "none", background: "#f7f7f7", touchAction: "none", cursor: disabled ? "zoom-in" : active ? "grab" : "pointer", outline: active ? "2px solid #60766a" : "2px solid transparent", outlineOffset: -2 }}
      onDoubleClick={onOpen}
      onPointerDown={event => {
        if (event.button !== 0 || disabled) return;
        setActive(true);
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { px: event.clientX, py: event.clientY, vx: localRef.current.x, vy: localRef.current.y };
      }}
      onPointerMove={event => {
        const start = dragRef.current;
        if (!start) return;
        const side = event.currentTarget.getBoundingClientRect().width || 1;
        const dx = event.clientX - start.px, dy = event.clientY - start.py;
        if (Math.abs(dx) + Math.abs(dy) < 3) return;
        apply({ ...localRef.current, x: start.vx + dx / side, y: start.vy + dy / side });
      }}
      onPointerUp={() => { dragRef.current = null; }}
      onPointerCancel={() => { dragRef.current = null; }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img decoding="async" src={src} alt={alt} draggable={false} style={{ width: "100%", height: "100%", aspectRatio: "1", objectFit: zoomed ? "cover" : "contain", display: "block", userSelect: "none", transformOrigin: "center", transform: `translate(${local.x * 100}%, ${local.y * 100}%) scale(${local.zoom})` }} />
      {active && <span style={{ position: "absolute", right: 6, bottom: 6, background: "rgba(37,37,37,.72)", color: "#fff", fontSize: 11, fontWeight: 700, padding: "3px 7px", borderRadius: 999, pointerEvents: "none" }}>휠 확대·축소 · 끌어 이동</span>}
      {active && zoomed && <button type="button" style={{ position: "absolute", left: 6, bottom: 6, background: "rgba(37,37,37,.72)", color: "#fff", border: 0, fontSize: 11, fontWeight: 700, padding: "3px 8px", borderRadius: 999, cursor: "pointer" }}
        onPointerDown={event => event.stopPropagation()} onClick={() => apply(DEFAULT_THUMB_VIEW)}>원래 크기</button>}
    </div>
  );
}

type LightboxItem = { key: string; label: string; load: () => Promise<string | null> };
/** 2026-12-24 보관한 사진 크게 보기: 휠 확대, 끌어서 이동, ←/→ 넘기기, ESC·바깥 클릭으로 닫기. */
function PhotoLightbox({ items, start, onClose }: { items: LightboxItem[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const [src, setSrc] = useState("");
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const item = items[index];
  const srcRef = useRef("");
  srcRef.current = src;
  useEffect(() => {
    let alive = true;
    setSrc(""); setView({ zoom: 1, x: 0, y: 0 });
    void item?.load().then(value => { if (alive) setSrc(value || ""); });
    return () => { alive = false; };
  }, [index, item]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (isCopyKey(event)) { event.preventDefault(); void copyImageToClipboard(srcRef.current); }
      else if (event.key === "ArrowLeft") setIndex(current => Math.max(0, current - 1));
      else if (event.key === "ArrowRight") setIndex(current => Math.min(items.length - 1, current + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length, onClose]);
  if (!item) return null;
  const navButton = { position: "absolute" as const, top: "50%", transform: "translateY(-50%)", width: 44, height: 64, border: 0, borderRadius: 8, background: "rgba(255,255,255,.85)", fontSize: 24, cursor: "pointer" };
  return createPortal(
    <div role="dialog" aria-label="보관한 사진 크게 보기" onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 400, background: "rgba(20,20,20,.88)", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div onClick={event => event.stopPropagation()} onWheel={event => { event.preventDefault(); setView(current => ({ ...current, zoom: Math.max(1, Math.min(8, current.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15))) })); }}
        onPointerDown={event => { drag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { const start0 = drag.current; if (!start0) return; drag.current = { x: event.clientX, y: event.clientY }; setView(current => ({ ...current, x: current.x + event.clientX - start0.x, y: current.y + event.clientY - start0.y })); }}
        onPointerUp={() => { drag.current = null; }} onDoubleClick={() => setView({ zoom: 1, x: 0, y: 0 })}
        style={{ width: "min(92vw, 92vh)", height: "min(92vw, 92vh)", overflow: "hidden", borderRadius: 8, background: "#111", cursor: "grab", touchAction: "none", display: "flex", alignItems: "center", justifyContent: "center" }}>
        {src
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={src} alt={item.label} draggable={false} style={{ maxWidth: "100%", maxHeight: "100%", transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, userSelect: "none" }} />
          : <span style={{ color: "#ddd", fontSize: 14 }}>사진을 불러오는 중…</span>}
      </div>
      <div onClick={event => event.stopPropagation()} style={{ position: "absolute", top: 12, left: 0, right: 0, textAlign: "center", color: "#fff", fontSize: 13, fontWeight: 700 }}>{item.label} · {index + 1}/{items.length} · 휠 확대 · 끌어서 이동 · ←→ 넘기기 · ESC 닫기</div>
      {index > 0 && <button type="button" aria-label="이전 사진" onClick={event => { event.stopPropagation(); setIndex(index - 1); }} style={{ ...navButton, left: 16 }}>‹</button>}
      {index < items.length - 1 && <button type="button" aria-label="다음 사진" onClick={event => { event.stopPropagation(); setIndex(index + 1); }} style={{ ...navButton, right: 16 }}>›</button>}
      <button type="button" aria-label="닫기" onClick={onClose} style={{ position: "absolute", top: 10, right: 16, height: 34, padding: "0 14px", border: 0, borderRadius: 8, background: "#e9ddcf", fontWeight: 700, cursor: "pointer" }}>닫기 (ESC)</button>
    </div>,
    document.body,
  );
}

export default function QuickDetailRemake({ headerUrl, footerUrl, modelName, category = "", productGender = "", incomingFile, incomingToken, preparedDetail = null, onDomeSplitOnly, onComplete, onAddToList, slotAnchorSelected = false, onEditingChange, request = null, onProtectionNeeded, onSectionCount, reviewHostId, slotMode = false, sourceOnly = false, slotButtons, poolImages = [], presentImages }: Props) {
  const [domeSplitBusy, setDomeSplitBusy] = useState(false);
  const [domeSplitMessage, setDomeSplitMessage] = useState("");
  const [pickingPool, setPickingPool] = useState(false);
  /** 이미 5번 목록에 넣은 AI 사진 — "이어서 만들기"를 다시 눌러도 같은 사진이 두 번 들어가지 않게 한다. */
  const alreadyAdded = useRef(new Set<string>());
  // 2026-12-11 한 번 넣었더라도 5번 목록·칸에서 사라졌으면(옵션 변경 등) '추가됨'으로 보지 않는다 → "등록이미지에 추가"로 다시 넣을 수 있다.
  const presentRef = useRef(presentImages);
  presentRef.current = presentImages;
  const isAdded = (source: string) => alreadyAdded.current.has(source) && (!presentRef.current || presentRef.current.has(source));
  /** 같은 상세페이지의 착용컷은 모두 같은 모델 느낌(머리색·피부·옷·배경)이 되도록 한 번만 정해서 계속 쓴다. */
  const wearLookRef = useRef<WearLook | null>(null);
  const wearLookKeyRef = useRef("");
  /** 2026-11-30 사용자가 "기준 얼굴로 정하기"를 누른 착용컷. 나머지 착용컷은 이 사진의 얼굴·머리·옷을 따라 만든다(없으면 먼저 끝난 착용컷). */
  const [anchorId, setAnchorId] = useState("");
  // 2026-12-16 제품컷 '기준': 완성된 다른 제품컷의 배경·소품·조명·톤을 따라 하게 한다(착용컷 기준 얼굴과 별개, 임시저장에는 저장 안 함).
  const [productAnchorId, setProductAnchorId] = useState("");
  // 2026-12-16 제품컷 기준이 같은 상품일 때 상품 색·밝기도 기준에 맞춘다(기본 꺼짐, 임시저장 안 함).
  const [matchProductColor, setMatchProductColor] = useState(false);
  // 2026-12-16 아직 제품컷/착용컷을 구분하기 전인 사진을 '기준'으로 정한 경우: AI 편집을 시작할 때 구분 결과에 따라 착용컷 기준·제품컷 기준으로 나뉜다.
  const [unsortedAnchorId, setUnsortedAnchorId] = useState("");
  const [pickedPool, setPickedPool] = useState<string[]>([]);
  /** 가져온 사진(구역 id) → 결과를 돌려줄 칸 이름. 칸의 [AI 편집]으로 시작했을 때만 채워진다. */
  const slotKeyBySection = useRef<Record<string, string>>({});
  const slotRoleRef = useRef<Record<string, string>>({});
  const [autoRun, setAutoRun] = useState(false);
  // 2026-11-17 "사진별 확인"을 칸 아래(reviewHostId 자리)에 그린다.
  const [reviewHost, setReviewHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setReviewHost(!slotMode && reviewHostId ? document.getElementById(reviewHostId) : null); }, [reviewHostId, slotMode]);
  // 2026-11-17 AI 편집 중단하기: 진행 중인 요청을 끊고, 남은 사진은 보내지 않는다. 끝난 사진은 보관된다.
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (editing) setSlotStatusOn(true); onEditingChange?.(editing); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  /** 2026-12-22 지금 AI가 편집하고 있는 사진(카드에 '작업 중' 표시). */
  const [workingId, setWorkingId] = useState("");
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const [draftId, setDraftId] = useState("");
  const [drafts, setDrafts] = useState<QuickDetailDraft[]>([]);
  const [draftsReady, setDraftsReady] = useState(false);
  const deletedDraftIdsRef = useRef(new Set<string>());
  const [dragging, setDragging] = useState(false);
  const [cut, setCut] = useState<CutState | null>(null);
  /** 2026-12-16 "상세페이지 사용"을 눌러 편집 화면이 닫혀도 자른 구간·부분 지우기·되돌리기 기록을 기억해 두었다가 "다시 편집"으로 그대로 복원한다. */
  const [lastCut, setLastCut] = useState<CutState | null>(null);
  const [eraseBox, setEraseBox] = useState<EraseBox | null>(null);
  const [source, setSource] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [style, setStyle] = useState<QuickDetailStyle>("clean");
  const [color, setColor] = useState<QuickDetailColor>("original");
  /** 2026-12-14 '기준컬러'로 고른 사진(색 견본). 편집할 때 이 사진을 함께 보내 상품 색을 맞춘다. */
  const [colorRefId, setColorRefId] = useState("");
  // 2026-12-08 의상 선택(자동=예전 동작 그대로)과 추가 요청 입력칸. 이미 편집된 사진은 그대로 두고 다음 편집부터 적용된다.
  const [outfit, setOutfit] = useState<"auto" | "winter" | "summer">("auto");
  const [outfitNote, setOutfitNote] = useState("");
  const [modelNote, setModelNote] = useState("");
  const [poseVary, setPoseVary] = useState(false);
  // 2026-12-17 절약 모드(결과 1024px, 1장 비용 약 30%↓). 한 번 켜면 이 컴퓨터에서 계속 기억한다.
  const [saveMode, setSaveMode] = useState(false);
  useEffect(() => { try { setSaveMode(localStorage.getItem("noidb-ai-edit-save-mode") === "1"); } catch { /* 저장소 사용 불가 */ } }, []);
  const shapeRefRef = useRef("");
  // 2026-12-22 고화질 모드(2880px, 1장 약 250원). 클로즈업을 잘라 쓰려고 한 장만 크게 만들 때 켠다. 저장하지 않고 편집할 때만 적용.
  const [hiRes, setHiRes] = useState(false);
  const [cropIndex, setCropIndex] = useState<number | null>(null);
  const [maskIndex, setMaskIndex] = useState<number | null>(null);
  const [protectSection, setProtectSection] = useState<QuickDetailSection | null>(null);
  const [sectionProtection, setSectionProtection] = useState<Record<string, { source: string; mask: string }>>({});
  const [originalSections, setOriginalSections] = useState<QuickDetailSection[]>([]);
  const [editedSections, setEditedSections] = useState<QuickDetailSection[]>([]);
  /** 2026-12-14 '다시 편집'으로 지운 이전 AI 결과(사진 id별). 실수로 눌러도 '이전 결과'로 되돌릴 수 있다. */
  const [previousEdits, setPreviousEdits] = useState<Record<string, QuickDetailSection>>({});
  const [sectionActions, setSectionActions] = useState<Record<string, "edit" | "original">>({});
  const [finalSections, setFinalSections] = useState<QuickDetailSection[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  // 사진별 확인에서 사진을 누르면 크게 보는 창(몇 번째 사진인지, 닫혀 있으면 null)
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const zoomCountRef = useRef(0);
  useEffect(() => {
    if (zoomIndex === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoomIndex(null);
      else if (event.key === "ArrowLeft") setZoomIndex(current => current === null ? null : Math.max(0, current - 1));
      else if (event.key === "ArrowRight") setZoomIndex(current => current === null ? null : Math.min(zoomCountRef.current - 1, current + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomIndex]);
  // 2026-11-17 AI로 편집할 사진 고르기에서도 사진을 누르면 크게 본다(선택은 사진 왼쪽 위 원을 눌러서).
  const [poolZoomIndex, setPoolZoomIndex] = useState<number | null>(null);
  const poolZoomCountRef = useRef(0);
  useEffect(() => {
    if (poolZoomIndex === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPoolZoomIndex(null);
      else if (event.key === "ArrowLeft") setPoolZoomIndex(current => current === null ? null : Math.max(0, current - 1));
      else if (event.key === "ArrowRight") setPoolZoomIndex(current => current === null ? null : Math.min(poolZoomCountRef.current - 1, current + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [poolZoomIndex]);
  // 2026-11-30 크게 보는 창(사진별 확인·AI로 편집할 사진 고르기)에서 Ctrl+C를 누르면 지금 보이는 사진을 바로 복사한다.
  // 크롬은 이미지 복사를 PNG만 허용하므로 PNG로 바꿔 복사하고, 이미지 Promise를 그대로 넘겨 복사 권한이 유지되게 한다.
  const zoomCopySrcRef = useRef("");
  const [zoomCopyMessage, setZoomCopyMessage] = useState("");
  const copyZoomImage = () => {
    const src = zoomCopySrcRef.current;
    if (!src) return;
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      setZoomCopyMessage("이 브라우저는 이미지 복사를 지원하지 않습니다. 오른쪽 마우스로 복사해 주세요.");
      return;
    }
    const makePngBlob = async (): Promise<Blob> => {
      const original = await (await fetch(src)).blob();
      if (original.type === "image/png") return original;
      const bitmap = await createImageBitmap(original);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas failed");
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png"));
    };
    setZoomCopyMessage("복사 중...");
    void navigator.clipboard.write([new ClipboardItem({ "image/png": makePngBlob() })])
      .then(() => setZoomCopyMessage("복사됨 — 붙여넣기(Ctrl+V) 하세요"))
      .catch(() => setZoomCopyMessage("복사하지 못했습니다. 다시 Ctrl+C를 눌러 주세요."));
  };
  const copyZoomImageRef = useRef(copyZoomImage);
  copyZoomImageRef.current = copyZoomImage;
  const anyZoomOpen = zoomIndex !== null || poolZoomIndex !== null;
  useEffect(() => {
    setZoomCopyMessage("");
    if (!anyZoomOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (!((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c")) return;
      // 글자를 드래그해서 선택한 상태면 평소처럼 글자 복사가 되도록 그대로 둔다.
      if (window.getSelection()?.toString()) return;
      event.preventDefault();
      copyZoomImageRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyZoomOpen, zoomIndex, poolZoomIndex]);
  useEffect(() => {
    if (!zoomCopyMessage || zoomCopyMessage === "복사 중...") return;
    const timer = window.setTimeout(() => setZoomCopyMessage(""), 2500);
    return () => window.clearTimeout(timer);
  }, [zoomCopyMessage]);
  const [progress, setProgress] = useState(0);
  /** 2026-12-14 이번에 실제로 만드는 장수(체크한 사진 중 아직 안 끝난 것). 진행 표시가 이미 끝난 사진까지 세지 않게 한다. */
  const [runTotal, setRunTotal] = useState(0);
  // 2026-12-24 고정 패널 아래 줄에 편집 진행·결과·실패 이유를 한 줄로 보여 준다(패널 높이는 늘지 않는다).
  const [slotStatusOn, setSlotStatusOn] = useState(false);
  const [scanSummary, setScanSummary] = useState<{ found: number; kept: number; excluded: number } | null>(null);
  const [message, setMessage] = useState("상세페이지를 올리거나, 등록이미지에서 사진을 골라주세요.");
  const expectedEdits = originalSections.filter(section => (sectionActions[section.id] || "edit") === "edit").length;
  const completedEdits = editedSections.filter(section => originalSections.some(original => original.id === section.id) && (sectionActions[section.id] || "edit") === "edit").length;
  const editedById = useMemo(() => new Map(editedSections.map(section => [section.id, section])), [editedSections]);
  // 2026-11-18 체크한(편집할) 사진 중 아직 AI 편집이 안 끝난 사진 수. 3번 "AI 편집 시작"은 이 사진들만 편집한다.
  const pendingCount = originalSections.filter(section => (sectionActions[section.id] || "edit") === "edit" && !editedById.has(section.id)).length;
  const [addedVersion, setAddedVersion] = useState(0);
  // 지금 보이는 사진(AI 편집본이 있으면 편집본, 아니면 원본) 중 아직 5번 등록이미지 목록에 안 들어간 것만 센다.
  const pendingAddCount = useMemo(() => {
    void addedVersion;
    return originalSections.filter(section => {
      const edited = editedById.get(section.id);
      const source = sectionActions[section.id] !== "original" && edited ? edited.dataUrl : section.dataUrl;
      return !isAdded(source);
    }).length;
  }, [originalSections, editedById, sectionActions, addedVersion, presentImages]);

  useEffect(() => {
    void listQuickDrafts().then(items => { setDrafts(items); setDraftsReady(true); }).catch(() => setDraftsReady(true));
  }, []);

  // 2026-12-28 예전에 만들어 아직 남아 있는 AI 편집본도 모델명별 저장소로 한 번 옮긴다.
  useEffect(() => {
    if (slotMode) void migrateOldAiResults(async source => extendToSquareCanvas(source, await listSquareSize(source))).catch(() => undefined);
  }, [slotMode]);

  // 2026-12-24 AI 편집은 비용이 들기 때문에 '방금 작업' 1개만 이 PC에 임시 보관한다(계속 덮어씀, 목록이 쌓이지 않음). 필요한 사진은 사진 카드의 '보관' 버튼으로 따로 보관한다.
  useEffect(() => {
    if (!draftsReady || !originalSections.length) return;
    const timeout = window.setTimeout(() => {
      const id = LATEST_DRAFT_ID;
      const draft: QuickDetailDraft = {
        id, savedAt: new Date().toISOString(), modelName, source, sourceName, headerUrl: "", headerName: "", footerUrl: "", footerName: "",
        style, color, outfitNote, modelNote, poseVary, originalSections, editedSections, previousEdits, finalSections, sectionActions, result, scanSummary,
        preview: editedSections[0]?.dataUrl || originalSections[0]?.dataUrl || source,
      };
      void saveQuickDraft(draft, { prune: false }).then(() => {
        const light = lightQuickDraft(draft);
        setDrafts(current => [light, ...current.filter(item => item.id !== light.id)].sort((a, b) => b.savedAt.localeCompare(a.savedAt)));
      }).catch(() => undefined);
    }, 5000);
    return () => window.clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftsReady, draftId, source, sourceName, modelName, style, color, outfitNote, modelNote, poseVary, originalSections, editedSections, previousEdits, finalSections, sectionActions, result, scanSummary]);

  useEffect(() => {
    if (incomingFile) void startUpload(incomingFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingToken]);

  const panelRef = useRef<HTMLDivElement>(null);

  function resetWork() {
    setAnchorId("");
    setUnsortedAnchorId("");
    setOriginalSections([]);
    setEditedSections([]);
    setPreviousEdits({});
    setColorRefId("");
    setSectionActions({});
    setFinalSections([]);
    setResult(null);
    setProgress(0);
    setScanSummary(null);
  }

  async function startUpload(file: File) {
    if (!file.type.startsWith("image/")) {
      setMessage("JPG, PNG 또는 WEBP 이미지 파일을 올려주세요.");
      return;
    }
    try {
      const dataUrl = await readImageFile(file);
      setLastCut(null);
      setCut({ dataUrl, name: file.name, top: 0, bottom: 1, holes: [], holeStart: null, mode: "top", history: [], origUrl: dataUrl });
      setMessage("자를 부분이 있으면 위·아래 위치를 클릭해 정한 뒤, 그대로 상세페이지에 쓸지 사진별로 나눌지 선택하세요.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "이미지를 불러오지 못했습니다.");
    }
  }

  async function classifyKinds(sections: QuickDetailSection[], kindOnly = false) {
    const kinds = new Map<string, { kind: "product" | "wear"; reason: string }>();
    try {
      // 2026-11-18 칸에서 가져온 사진은 6000×4000(10MB 이상)도 있어, 그대로 보내면 서버가 받지 못해 전부 제품컷으로 처리됐다.
      // 구분에는 큰 사진이 필요 없으므로 작게 줄여서 보내고, 한 번에 보내는 장수도 줄인다.
      const step = kindOnly ? 4 : 8;
      for (let offset = 0; offset < sections.length; offset += step) {
        const batch = await Promise.all(sections.slice(offset, offset + step).map(async section => kindOnly ? { ...section, dataUrl: await shrinkForUpload(section.dataUrl, 768, 0.8) } : section));
        setMessage(`${sections.length}장의 제품컷·착용컷 구분을 확인하고 있습니다.`);
        const response = await fetch("/api/image-generator/quick-analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sections: batch, mode: kindOnly ? "kind" : undefined }) });
        const data = await response.json() as { decisions?: Array<{ id: string; keep: boolean; kind: "product" | "wear" | "exclude"; reason: string }>; error?: string };
        if (!response.ok || !data.decisions) throw new Error(data.error || "구분하지 못했습니다.");
        for (const decision of data.decisions) if (decision.kind === "product" || decision.kind === "wear") kinds.set(decision.id, { kind: decision.kind, reason: decision.reason });
      }
    } catch { /* 구분하지 못한 사진은 제품컷으로 두고 직접 바꿀 수 있게 한다. */ }
    return sections.map(section => ({ ...section, kind: kinds.get(section.id)?.kind || ("product" as const), reason: kinds.get(section.id)?.reason || UNSORTED_REASON }));
  }

  // 사진별로 나눠서 등록이미지·AI 새로 만들기에 쓴다. 자를 때마다 이전에 나눠 둔 사진은 새 사진으로 바뀐다.
  async function confirmCutForSplit() {
    if (!cut || cut.bottom - cut.top < 0.02) {
      setMessage("사용할 구간이 너무 좁습니다. 위·아래 자를 위치를 다시 정해주세요.");
      return;
    }
    setBusy(true);
    try {
      const usable = await cropDataUrl(cut.dataUrl, cut.top, cut.bottom, cut.holes);
      const found = await splitDetailPage(usable, headerUrl);
      const classified = await classifyKinds(found);
      const stamp = Date.now().toString(36);
      const sections = classified.map(section => ({ ...section, id: `${stamp}-${section.id}` }));
      setDraftId(newDraftId());
      setSource(usable);
      setSourceName(cut.name);
      resetWork();
      setOriginalSections(sections);
      setSectionActions(Object.fromEntries(sections.map(section => [section.id, "edit"])));
      setScanSummary({ found: found.length, kept: sections.length, excluded: 0 });
      setCut(null);
      setLastCut(null);
      setMessage(`${sections.length}장을 가져왔습니다. 제품컷·착용컷 구분을 확인하고 새로 만들기를 누르세요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "상세페이지를 나누지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * 상세페이지 없이 사진 몇 장으로 바로 시작한다(모델컷·제품컷만 골라 AI 편집).
   * 고른 사진이 그대로 "사진별 확인" 목록이 되고, 2·3단계는 상세페이지를 나눴을 때와 똑같다.
   */
  async function startFromPhotos(images: Array<{ dataUrl: string; name: string; slotKey?: string; anchor?: boolean; productProtectionMask?: string }>, label: string, autoStart = false, fromSlot = false) {
    if (!images.length) return;
    if (busy) { setMessage("지금 다른 AI 편집이 진행 중입니다. 끝난 뒤 다시 눌러주세요."); return; }
    // 2026-11-18 가져올 때는 제품컷·착용컷을 AI로 구분하지 않는다(예전에는 여기서 1분쯤 기다렸고, 3번 버튼이 "작업 중"으로 바뀌었다).
    // 사진은 바로 보여 주고, 구분은 3번의 "AI 편집 시작"을 눌렀을 때 체크한 사진만 한다.
    try {
      const stamp = Date.now().toString(36);
      const found = images.map((image, index) => ({ id: `${stamp}-p${index + 1}`, dataUrl: image.dataUrl }));
      const sections = found.map(item => ({ ...item, kind: "product" as const, reason: UNSORTED_REASON }));
      setDraftId(newDraftId());
      setSource("");
      setSourceName(label);
      resetWork();
      setOriginalSections(sections);
      setSectionProtection(Object.fromEntries(sections.flatMap((section, index) => images[index].productProtectionMask ? [[section.id, { source: section.dataUrl, mask: images[index].productProtectionMask! }]] : [])));
      slotKeyBySection.current = Object.fromEntries(found.flatMap((item, index) => images[index].slotKey ? [[item.id, images[index].slotKey as string]] : []));
      // 2026-12-24 칸의 '기준' 버튼으로 정한 사진은 편집하지 않고(원본 그대로) 구분 전 기준으로 쓴다.
      const anchorIndex = images.findIndex(image => image.anchor);
      setSectionActions(Object.fromEntries(sections.map((section, index) => [section.id, index === anchorIndex ? "original" : "edit"])));
      if (anchorIndex >= 0) { setUnsortedAnchorId(found[anchorIndex].id); setColorRefId(found[anchorIndex].id); /* 제품 컬러 '기준컬러'일 때 이 사진이 색 견본도 된다 */ }
      setScanSummary({ found: sections.length, kept: sections.length, excluded: 0 });
      setCut(null);
      setLastCut(null);
      setPickingPool(false);
      setPickedPool([]);
      if (autoStart) setAutoRun(true);
      setMessage(fromSlot
        ? `사진 ${sections.length}장을 가져왔습니다. 편집할 사진을 체크하고, 아래 2번에서 분위기와 제품 컬러를 고른 뒤, 3번의 "AI 편집 시작" 버튼을 눌러야 시작됩니다.`
        : `사진 ${sections.length}장을 가져왔습니다. 편집할 사진만 체크하세요. 제품컷·착용컷은 AI 편집을 시작할 때 자동으로 구분합니다.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 가져오지 못했습니다.");
    }
  }

  // 2026-11-18 칸의 [AI 편집]·[체크한 칸 AI 편집]을 누르면(요청 번호가 바뀌면) 사진만 가져온다.
  // 예전에는 곧바로 AI 편집이 시작됐지만, 분위기·제품 컬러를 고른 뒤 3번의 버튼을 눌러야 시작하도록 바꿨다.
  useEffect(() => { onSectionCount?.(originalSections.length); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalSections.length]);
  useEffect(() => {
    shapeRefRef.current = request?.shapeRef || "";
    for (const image of request?.images || []) if (image.slotKey) slotRoleRef.current[image.slotKey] = image.role || "";
    if (!request?.images.length) return;
    if (request.append && originalSections.length) {
      const have = new Set(Object.values(slotKeyBySection.current));
      const fresh = request.images.filter(image => !image.slotKey || !have.has(image.slotKey));
      if (!fresh.length) { setMessage("고른 사진은 이미 아래 편집 목록에 있습니다."); return; }
      appendSections(fresh.map(image => image.dataUrl), "위 칸에서 고른", fresh.map(image => image.slotKey), fresh.map(image => Boolean(image.anchor)), fresh.map(image => image.productProtectionMask));
      return;
    }
    void startFromPhotos(request.images, `칸에서 고른 사진 ${request.images.length}장`, slotMode, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.token]);
  useEffect(() => {
    if (autoRun && !busy && originalSections.length) {
      setAutoRun(false);
      void create();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, busy, originalSections]);

  /** 2026-12-22 지금 보이는 사진은 그대로 두고 사진만 더 붙인다(기준·색 기준·체크 상태 유지). */
  function appendSections(dataUrls: string[], from: string, slotKeys: Array<string | undefined> = [], anchors: boolean[] = [], masks: Array<string | undefined> = []) {
    if (!dataUrls.length) return;
    const stamp = Date.now().toString(36);
    const added = dataUrls.map((dataUrl, index) => ({ id: `${stamp}-a${index + 1}`, dataUrl, kind: "product" as const, reason: UNSORTED_REASON }));
    added.forEach((section, index) => { const key = slotKeys[index]; if (key) slotKeyBySection.current[section.id] = key; });
    setOriginalSections(current => [...current, ...added]);
    setSectionProtection(prev => ({ ...prev, ...Object.fromEntries(added.flatMap((section, index) => masks[index] ? [[section.id, { source: section.dataUrl, mask: masks[index]! }]] : [])) }));
    setSectionActions(current => ({ ...current, ...Object.fromEntries(added.map((section, index) => [section.id, anchors[index] ? "original" : "edit"])) }));
    const addedAnchor = added.find((_, index) => anchors[index]);
    if (addedAnchor) { setUnsortedAnchorId(addedAnchor.id); setColorRefId(addedAnchor.id); }
    setScanSummary(current => current ? { ...current, found: current.found + added.length, kept: current.kept + added.length } : current);
    invalidateResult();
    setMessage(`${from} 사진 ${added.length}장을 맨 아래에 추가했습니다. 기존 사진의 기준·체크는 그대로입니다.`);
  }

  async function addMorePhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files || [])].filter(file => file.type.startsWith("image/"));
    event.target.value = "";
    if (!files.length || busy || editing) return;
    try {
      appendSections(await Promise.all(files.map(file => readImageFile(file))), "내 컴퓨터에서 고른");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 추가하지 못했습니다.");
    }
  }

  async function choosePhotoFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files || [])].filter(file => file.type.startsWith("image/"));
    event.target.value = "";
    if (!files.length) return;
    try {
      const images = await Promise.all(files.map(async file => ({ dataUrl: await readImageFile(file), name: file.name })));
      await startFromPhotos(images, `사진 ${images.length}장`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 불러오지 못했습니다.");
    }
  }

  // 이미 완성된 상세페이지를 위·아래만 자르고 그대로 상세페이지 칸에 넣는다(로고는 자동으로 붙이지 않는다 — 기존 상세페이지에 로고가 있으면 두 번 들어가기 때문. 필요하면 6번 상세페이지 칸의 "상단 로고 붙이기").
  async function useCroppedAsDetailPage() {
    if (!cut || cut.bottom - cut.top < 0.02) {
      setMessage("사용할 구간이 너무 좁습니다. 위·아래 자를 위치를 다시 정해주세요.");
      return;
    }
    setBusy(true);
    try {
      const usable = await cropDataUrl(cut.dataUrl, cut.top, cut.bottom, cut.holes);
      onComplete({ dataUrl: usable, sections: [], logoApplied: false });
      setLastCut(cut);
      setCut(null);
      setMessage("자른 상세페이지를 로고 없이 그대로 4번 상세페이지 칸에 넣었습니다. 로고가 필요하면 4번의 \"상단 로고 붙이기\"를 누르세요.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "상세페이지를 자르지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  // 2026-11-13 기존 상세페이지를 한 번에 두 용도로 쓴다: 자른 그대로 상세페이지 칸에 넣고, 같은 사진을 사진별로 나눠 5번 등록이미지 목록에도 올린다.
  // 제품컷·착용컷 구분(AI 호출)은 하지 않아 사용량을 쓰지 않는다. 구분은 나중에 AI 편집을 할 때 확인하면 된다.
  async function useCroppedAsDetailPageAndSplit() {
    if (!cut || cut.bottom - cut.top < 0.02) {
      setMessage("사용할 구간이 너무 좁습니다. 위·아래 자를 위치를 다시 정해주세요.");
      return;
    }
    setBusy(true);
    try {
      const usable = await cropDataUrl(cut.dataUrl, cut.top, cut.bottom, cut.holes);
      const found = await splitDetailPage(usable, headerUrl);
      const stamp = Date.now().toString(36);
      const sections = found.map(section => ({ ...section, id: `${stamp}-${section.id}`, kind: "product" as const, reason: UNSORTED_REASON }));
      const base = modelName.trim() || "NOID-B";
      const items: Array<{ fileName: string; dataUrl: string; source: string }> = [];
      for (let index = 0; index < sections.length; index += 1) {
        const source = sections[index].dataUrl;
        if (isAdded(source)) continue;
        items.push({ fileName: `${base}-cut-${stamp.slice(-4)}-${String(index + 1).padStart(2, "0")}.jpg`, dataUrl: await extendToSquareCanvas(source, await listSquareSize(source)), source });
        alreadyAdded.current.add(source);
      }
      onComplete({ dataUrl: usable, sections: [], logoApplied: false });
      if (items.length) onAddToList(items);
      setDraftId(newDraftId());
      setSource(usable);
      setSourceName(cut.name);
      resetWork();
      setOriginalSections(sections);
      setSectionActions(Object.fromEntries(sections.map(section => [section.id, "edit"])));
      setScanSummary({ found: found.length, kept: sections.length, excluded: 0 });
      setAddedVersion(value => value + 1);
      setLastCut(cut);
      setCut(null);
      setMessage(`4번 상세페이지 칸에 넣고, 사진 ${items.length}장을 위쪽 등록이미지 목록에 올렸습니다. 위 목록에서 썸네일·추가이미지 칸으로 끌어 넣으세요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "상세페이지를 넣고 나누지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  function dropFile(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file && !busy) void startUpload(file);
  }

  // 2026-11-30 1번 칸 위에 마우스를 올리고 Ctrl+V로 상세페이지 사진 붙여넣기.
  function pasteFile(event: ClipboardEvent<HTMLElement>) {
    const file = [...(event.clipboardData?.files || [])].find(item => item.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    if (!busy) void startUpload(file);
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) void startUpload(file);
    event.target.value = "";
  }

  /** 카드에서 확대·이동한 보기를 실제 사진에 반영한다(원본은 보관해 두었다가 '원래 크기'로 되돌릴 수 있다). */
  const pristineRef = useRef<Record<string, string>>({});
  const [thumbViews, setThumbViews] = useState<Record<string, ThumbView>>({});
  async function changeThumbView(id: string, view: ThumbView) {
    try {
      const section = originalSections.find(item => item.id === id);
      if (!section) return;
      if (!pristineRef.current[id]) pristineRef.current[id] = section.dataUrl;
      const pristine = pristineRef.current[id];
      const dataUrl = isDefaultThumbView(view) ? pristine : await bakeThumbView(pristine, view);
      setThumbViews(current => ({ ...current, [id]: view }));
      setOriginalSections(current => current.map(item => item.id === id ? { ...item, dataUrl } : item));
      invalidateResult();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 확대·이동하지 못했습니다.");
    }
  }

  function invalidateResult() {
    setFinalSections([]);
    setResult(null);
  }

  // 2026-11-18 사진마다 체크칸: 체크한 사진만 AI 편집하고, 체크 안 한 사진은 원본 그대로 둔다(삭제 버튼 대신).
  function toggleChecked(id: string) {
    if (editing || editedById.has(id)) return;
    setSectionActions(current => ({ ...current, [id]: (current[id] || "edit") === "edit" ? "original" : "edit" }));
  }

  // 2026-12-02 전체 선택/해제: 편집이 안 끝난 사진이 전부 체크돼 있으면 모두 해제, 아니면 모두 선택한다.
  const selectableCount = originalSections.filter(section => !editedById.has(section.id)).length;
  const allChecked = selectableCount > 0 && pendingCount === selectableCount;
  function toggleAllChecked() {
    if (editing || selectableCount === 0) return;
    const next = allChecked ? "original" : "edit";
    setSectionActions(current => {
      const updated = { ...current };
      for (const section of originalSections) if (!editedById.has(section.id)) updated[section.id] = next;
      return updated;
    });
  }

  // 편집이 끝난 사진을 다시 편집할 수 있게 AI 결과만 지운다(원본 사진은 그대로).
  function redoSection(id: string) {
    if (editing) return;
    const before = editedById.get(id);
    if (before) setPreviousEdits(current => ({ ...current, [id]: before }));
    setEditedSections(current => current.filter(section => section.id !== id));
    setSectionActions(current => ({ ...current, [id]: "edit" }));
    invalidateResult();
    setMessage("이 사진을 다시 편집할 수 있게 했습니다. 컬러를 고르고 3번의 \"AI 편집 시작\"을 누르세요. 잘못 눌렀으면 사진 아래 \"이전 결과\"를 누르면 되돌아갑니다.");
  }

  // 2026-12-14 '다시 편집'으로 지운 이전 AI 결과로 되돌린다. 새로 편집한 결과가 있으면 그 결과와 서로 바꿔서, 둘 중 고를 수 있게 한다.
  function restorePrevious(id: string) {
    if (editing) return;
    const previous = previousEdits[id];
    if (!previous) return;
    const current = editedById.get(id);
    setPreviousEdits(map => {
      const next = { ...map };
      if (current) next[id] = current; else delete next[id];
      return next;
    });
    setEditedSections(list => [...list.filter(section => section.id !== id), previous]);
    setSectionActions(map => ({ ...map, [id]: "edit" }));
    invalidateResult();
    setMessage(current ? "이전 AI 결과로 바꿨습니다. 다시 \"이전 결과\"를 누르면 방금 결과로 돌아갑니다." : "이전 AI 결과로 되돌렸습니다.");
  }

  async function addToRegistrationImages() {
    if (!originalSections.length) return;
    setBusy(true);
    try {
      const stamp = Date.now().toString(36).slice(-4);
      const base = modelName.trim() || "NOID-B";
      const items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear" }> = [];
      for (let index = 0; index < originalSections.length; index += 1) {
        const section = originalSections[index];
        const edited = editedById.get(section.id);
        const useEdited = sectionActions[section.id] !== "original" && edited;
        const source = useEdited ? edited.dataUrl : section.dataUrl;
        // 이미 목록에 들어간 사진(AI 편집 후 자동 추가 포함)은 다시 넣지 않는다.
        if (isAdded(source)) continue;
        // 제품컷·착용컷을 확인한 사진만 구분을 함께 넘긴다(빈 칸 자동 채우기에 쓴다).
        items.push({ fileName: `${base}-cut-${stamp}-${String(index + 1).padStart(2, "0")}.jpg`, dataUrl: await extendToSquareCanvas(source, await listSquareSize(source)), source, kind: section.reason !== UNSORTED_REASON ? section.kind : undefined });
        alreadyAdded.current.add(source);
      }
      if (!items.length) {
        setMessage("모든 사진이 이미 4번 쿠팡 등록이미지 목록에 들어 있습니다.");
        return;
      }
      onAddToList(items);
      setAddedVersion(value => value + 1);
      setMessage(`${items.length}장을 4번 쿠팡 등록이미지 목록에 추가했습니다. 아래 이미지 목록에서 썸네일·추가이미지 칸으로 끌어 넣으세요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "등록이미지에 추가하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  function toggleSectionKind(id: string) {
    // 직접 바꾼 사진은 reason을 바꿔 두어, AI 편집 전 자동 구분이 다시 덮어쓰지 않게 한다.
    setOriginalSections(current => current.map(section => section.id === id ? { ...section, kind: section.kind === "wear" ? "product" : "wear", reason: "직접 선택했습니다." } : section));
    setEditedSections(current => current.filter(section => section.id !== id));
    invalidateResult();
    setMessage("제품컷·착용컷 구분을 바꿨습니다. 이 사진은 새 구분에 맞춰 편집합니다.");
  }

  const editWarningsRef = useRef<string[]>([]);
  // 2026-12-17 이번 AI 편집에 든 대략의 비용(원)과 편집 횟수(추가 편집 포함).
  const editCostRef = useRef({ krw: 0, edits: 0, photos: 0 });
  // 모델 요청 글 하나당 얼굴 참고 사진 한 장을 만들어 두고, 같은 세트의 다른 착용컷이 같은 얼굴을 쓴다(글이 바뀌면 새로 만든다).
  const modelFaceRef = useRef<{ note: string; promise: Promise<string | null> } | null>(null);
  function getModelFace(note: string, signal?: AbortSignal): Promise<string | null> {
    if (modelFaceRef.current?.note === note) return modelFaceRef.current.promise;
    const promise = (async () => {
      try {
        const res = await fetch("/api/image-generator/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "model-face", modelNote: note, productGender }), signal });
        const json = await res.json() as { imageDataUrl?: string; costKrw?: number };
        if (res.ok && typeof json.costKrw === "number") { editCostRef.current.krw += json.costKrw; editCostRef.current.edits += 1; }
        return res.ok && json.imageDataUrl ? await shrinkForUpload(json.imageDataUrl) : null;
      } catch { return null; }
    })();
    modelFaceRef.current = { note, promise };
    // 실패하면 다음 사진에서 다시 시도하도록 기록을 지운다.
    void promise.then(value => { if (!value && modelFaceRef.current?.promise === promise) modelFaceRef.current = null; });
    return promise;
  }

  // 2026-12-28 이 상품의 모델 얼굴. 처음 완성된 착용컷(‘확인 필요’가 떠도 포함)을 기억해 다음 사진·다시 편집에도 같은 얼굴을 보낸다.
  // 예전에는 ‘확인 필요’ 결과가 참고에서 빠지고, 칸에서 다시 편집하면 작업이 초기화돼 사진마다 새 얼굴이 만들어졌다.
  // 상품·분위기·의상·모델 요청이 바뀌면 새로 정한다(새로고침해도 초기화).
  const faceAnchorRef = useRef<{ key: string; source: string; dataUrl: string; used: boolean } | null>(null);
  const facelessIdsRef = useRef(new Set<string>());
  const faceAnchorKey = () => [modelName.trim(), category, productGender, style, outfit, outfitNote.trim(), modelNote.trim()].join("|");
  /** 기억한 얼굴. 그 사진 하나만 다시 편집하는 경우(다른 사진에 쓴 적 없음)는 빼서 새 얼굴을 받을 수 있게 한다. */
  function rememberedFace(source: string): QuickDetailSection | undefined {
    const saved = faceAnchorRef.current;
    if (!saved || saved.key !== faceAnchorKey() || (saved.source === source && !saved.used)) return undefined;
    saved.used = true;
    return { id: "face-anchor", dataUrl: saved.dataUrl, kind: "wear", reason: "" };
  }

  // 2026-12-28 제품컷 배경 연출 번호: 편집할 때마다 다음 연출을 써서 사진마다 다르게 나온다(다시 편집해도 바뀜).
  const sceneCounterRef = useRef(Math.floor(Math.random() * 1000));
  const roleForSection = (id: string) => resolveShotRole(slotKeyBySection.current[id], slotRoleRef.current[slotKeyBySection.current[id]]);
  async function editSection(section: QuickDetailSection, lookAnchor?: QuickDetailSection, signal?: AbortSignal, styleAnchor?: QuickDetailSection, explicitStyleAnchor = false): Promise<QuickDetailSection | null> {
    const isWear = section.kind === "wear";
    if (isWear && (!wearLookRef.current || wearLookKeyRef.current !== faceAnchorKey())) { wearLookRef.current = makeWearLook(style, faceAnchorKey()); wearLookKeyRef.current = faceAnchorKey(); }
    // 서버가 한 번에 받는 용량(약 4.5MB)을 넘지 않도록 보내기 전에 사진을 줄인다.
    const references: Array<{ dataUrl: string; role: string }> = [{ dataUrl: await shrinkForUpload(section.dataUrl), role: section.kind || "detail-section" }];
    // 먼저 완성된 착용컷이 있으면 두 번째 참고 사진으로 보내 같은 모델·같은 분위기로 맞춘다.
    if (isWear && lookAnchor) references.push({ dataUrl: await shrinkForUpload(lookAnchor.dataUrl), role: "approved-look" });
    // 2026-12-16 모델 요청 글이 있고 기준을 안 눌렀으면, 글로 만든 모델 얼굴 참고 사진(세트당 1장)을 두 번째 사진으로 함께 보낸다.
    if (isWear && !lookAnchor && modelNote.trim()) {
      const faceDataUrl = await getModelFace(modelNote.trim(), signal);
      if (faceDataUrl) references.push({ dataUrl: faceDataUrl, role: "model-face" });
    }
    // 2026-12-24 착용컷에는 칸에 있는 깨끗한 제품 사진 1장을 '상품 모양 참고'로 자동으로 함께 보낸다(어두운 옷에 묻힌 검정 테두리 등 부위를 알려 줌).
    if (isWear && shapeRefRef.current) references.push({ dataUrl: await shrinkForUpload(shapeRefRef.current, 896, 0.8), role: "shape-reference" });
    // 제품컷 기준: 두 번째 참고 사진으로 보낸다(배경·소품·조명·톤만 따르고 상품은 첫 번째 사진 그대로).
    // 2026-12-28 색 견본(기준컬러)으로 고른 사진은 색만 본다. 칸의 '기준'은 배경 기준까지 겸해서, 견본의 배경·밝기가 따라와 바탕이 어두워졌다.
    if (color === "reference" && styleAnchor?.id === colorRefId) styleAnchor = undefined;
    if (!isWear && styleAnchor) references.push({ dataUrl: await shrinkForUpload(styleAnchor.dataUrl), role: "style-reference" });
    const colorRefSection = color === "reference" ? originalSections.find(item => item.id === colorRefId) : undefined;
    if (colorRefSection) references.push({ dataUrl: await shrinkForUpload(colorRefSection.dataUrl), role: "color-reference" });
    const sceneIndex = !isWear && roleForSection(section.id) !== "thumbnail" ? sceneCounterRef.current++ : undefined;
    const buildBody = (refs: Array<{ dataUrl: string; role: string }>) => JSON.stringify({ kind: "quick-detail", ...(sectionProtection[section.id]?.source === section.dataUrl ? { productProtectionMask: sectionProtection[section.id].mask } : {}), style, color, outfit, outfitNote: outfitNote.trim(), modelNote: modelNote.trim(), poseVary, saveMode: saveMode && !hiRes, hiRes, category, productGender, sectionKind: section.kind, slotRole: roleForSection(section.id), sceneIndex, look: isWear ? wearLookRef.current : undefined, hasLookReference: isWear && Boolean(lookAnchor), hasStyleReference: !isWear && Boolean(styleAnchor), matchProductColor: !isWear && Boolean(styleAnchor) && explicitStyleAnchor && matchProductColor && (!color || color === "original"), references: refs });
    // 2026-12-24 서버는 요청이 약 4.5MB를 넘으면 받지 못한다(원본+기준+색 견본 3장이 함께 가면 넘을 수 있다). 크면 참고 사진을 더 줄여 다시 만든다.
    let bodyText = buildBody(references);
    for (const side of [1152, 896]) {
      if (bodyText.length <= 3_900_000) break;
      const shrunk = await Promise.all(references.map(async item => ({ ...item, dataUrl: await shrinkForUpload(item.dataUrl, side, 0.85) })));
      bodyText = buildBody(shrunk);
    }
    const response = await fetch("/api/image-generator/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyText,
      signal: typeof AbortSignal.any === "function" ? AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(330000)]) : signal,
    }).catch(error => { if (error instanceof DOMException && error.name === "TimeoutError") throw new Error("AI 편집 답이 5분이 넘도록 오지 않아 멈췄습니다. 서버가 느리거나 사진이 커서일 수 있습니다. 잠시 후 다시 눌러 주세요(이 사진 비용이 나갔는지는 OpenAI 사용량에서 확인하세요)."); throw error; });
    // 서버가 JSON이 아닌 글자(용량 초과·시간 초과 등)를 돌려줘도 알아보기 쉬운 안내가 나오게 한다.
    const raw = await response.text();
    let data: { imageDataUrl?: string; error?: string; warnings?: string[]; approved?: boolean; costKrw?: number; editCount?: number; faceVisible?: boolean; faceReusable?: boolean; lookReferenceFaceVisible?: boolean; needsProtectionMask?: boolean; productProtected?: boolean } = {};
    try { data = JSON.parse(raw) as typeof data; } catch { /* JSON이 아닌 응답 */ }
    if (!response.ok || !data.imageDataUrl) {
      if (data.needsProtectionMask) {
        if (slotMode && slotKeyBySection.current[section.id]) onProtectionNeeded?.(slotKeyBySection.current[section.id]);
        else setProtectSection(section);
      }
      if (data.error) throw new Error(data.error);
      if (response.status === 413 || /Request Entity/i.test(raw)) throw new Error("사진 용량이 너무 커서 서버가 받지 못했습니다. 더 작은 사진으로 다시 시도해주세요.");
      if (response.status === 504 || response.status === 408 || /timeout|timed out/i.test(raw)) throw new Error("AI 편집 시간이 오래 걸려 서버가 중단했습니다. 잠시 후 다시 눌러주세요.");
      throw new Error(`서버 응답이 올바르지 않습니다(${response.status}). 잠시 후 다시 눌러주세요.`);
    }
    if (typeof data.costKrw === "number") { editCostRef.current.krw += data.costKrw; editCostRef.current.edits += data.editCount || 1; editCostRef.current.photos += 1; }
    if (data.warnings?.length) editWarningsRef.current.push(`${editWarningsRef.current.length + 1}. ${section.kind === "wear" ? "착용컷" : "제품컷"} 사진: ${data.warnings.join(", ")}`);
    if (isWear) {
      if (lookAnchor && data.lookReferenceFaceVisible === false) facelessIdsRef.current.add(lookAnchor.id);
      if (data.faceVisible === false) facelessIdsRef.current.add(section.id);
      else if (data.faceReusable !== false && (faceAnchorRef.current?.key !== faceAnchorKey() || (faceAnchorRef.current.source === section.dataUrl && !faceAnchorRef.current.used))) faceAnchorRef.current = { key: faceAnchorKey(), source: section.dataUrl, dataUrl: data.imageDataUrl, used: false };
    }
    // 2026-12-28 돈을 낸 결과는 만들어지는 즉시 모델명별로 남긴다(중단·오류·점검 불합격이어도 4번 사진 목록에 뜬다).
    try {
      await addAiResult({ modelName: modelName.trim() || "NOID-B", fileName: `${modelName.trim() || "NOID-B"}-${data.approved === false ? "검수확인필요" : "ai"}-${Date.now().toString(36).slice(-6)}.jpg`, dataUrl: await extendToSquareCanvas(data.imageDataUrl, await listSquareSize(data.imageDataUrl)), source: data.imageDataUrl, kind: section.kind === "wear" || section.kind === "product" ? section.kind : undefined });
    } catch (error) {
      editWarningsRef.current.push(`${editWarningsRef.current.length + 1}. 이 사진을 목록용으로 저장하지 못했습니다. 보이는 동안 '보관'을 눌러 주세요(${error instanceof Error ? error.message : "저장 실패"}).`);
    }
    if (data.approved === false) {
      editWarningsRef.current.push(`${editWarningsRef.current.length + 1}. ${section.kind === "wear" ? "착용컷" : "제품컷"} 사진: 점검에서 '확인 필요'로 표시했습니다(안내일 뿐이며 그대로 저장·진행할 수 있습니다).`);
    }
    // 2026-12-28 결과 사진 전체를 밝게 하던 후보정은 없앰(금속 색·광택이 빠지고 뿌예짐). 흰 배경은 AI 지시문이 담당한다.
    return withReviewNote(section, data.imageDataUrl, data.approved, data.warnings);
  }

  async function create() {
    if (!originalSections.length) return setMessage("상세페이지를 먼저 올려주세요.");
    if (!pendingCount) return setMessage("편집할 사진이 없습니다. 위 \"사진별 확인\"에서 AI로 편집할 사진을 체크해주세요.");
    if (color === "reference" && !originalSections.some(item => item.id === colorRefId)) return setMessage("기준컬러를 고르셨습니다. 아래 \"사진별 확인\"에서 상품만 크게 나온 사진의 \"색 기준\" 버튼을 눌러 기준 사진을 정해주세요.");
    setBusy(true);
    setEditing(true);
    stopRef.current = false;
    setStopping(false);
    editWarningsRef.current = [];
    editCostRef.current = { krw: 0, edits: 0, photos: 0 };
    const controller = new AbortController();
    abortRef.current = controller;
    setResult(null);
    const byId = new Map(editedSections.map(section => [section.id, section]));
    const completed: QuickDetailSection[] = [];
    // 2026-12-14 진행 숫자는 이번에 만드는 사진만 센다(예: 7장 완료 + 2장 체크 → "2장 중 1번째").
    let runIndex = 0;
    let total = pendingCount;
    setRunTotal(total);
    setProgress(0);
    try {
      // 2026-11-17 가져온 사진은 모두 '제품컷'으로 시작해서, 모델 사진도 배경만 바뀌는 문제가 있었다.
      // 아직 구분하지 않은 사진만 AI 편집 전에 한 번에 구분한다(직접 바꾼 사진·이미 구분된 사진은 건드리지 않는다).
      let workingSections = originalSections;
      // 2026-12-16 구분 전 사진을 '기준'으로 누르면 그 사진은 '원본 그대로'가 되어 구분에서 빠졌고, 제품컷으로 남아 착용컷 기준이 전달되지 않았다. 기준 사진도 구분에 포함한다.
      const unsorted = originalSections.filter(section => section.reason === UNSORTED_REASON && ((sectionActions[section.id] || "edit") === "edit" || section.id === unsortedAnchorId));
      if (unsorted.length) {
        const classified = await classifyKinds(unsorted, true);
        if (stopRef.current) throw new Error("STOPPED");
        // 2026-11-17 구분에 실패한 사진을 몰래 제품컷으로 편집하면 모델 사진의 얼굴·옷이 안 바뀐다. 실패하면 멈추고 직접 확인하게 한다.
        const failedCount = classified.filter(section => section.reason === UNSORTED_REASON && section.id !== unsortedAnchorId).length;
        if (failedCount) throw new Error(`제품컷·착용컷 구분에 실패한 사진이 ${failedCount}장 있습니다. 각 사진의 "제품컷 → 착용컷으로 변경" 버튼으로 직접 확인한 뒤 새로 만들기를 다시 눌러주세요.`);
        const sorted = new Map(classified.map(section => [section.id, section]));
        workingSections = originalSections.map(section => sorted.get(section.id) || section);
        for (const section of workingSections) {
          const before = originalSections.find(item => item.id === section.id);
          // 구분이 바뀐 사진은 예전에 만든 AI 사진(배경만 바뀐 것)을 버리고 새 구분으로 다시 만든다.
          if (before && before.kind !== section.kind) byId.delete(section.id);
        }
        setOriginalSections(workingSections);
        setEditedSections(Array.from(byId.values()));
        total = workingSections.filter(section => (sectionActions[section.id] || "edit") === "edit" && !byId.has(section.id)).length;
        setRunTotal(total);
      }
      // 구분 전 사진을 기준으로 정했다면 구분 결과에 따라 착용컷 기준 또는 제품컷 기준으로 쓴다.
      let effAnchorId = anchorId;
      let effStyleId = productAnchorId;
      const unsortedAnchor = unsortedAnchorId ? workingSections.find(item => item.id === unsortedAnchorId) : undefined;
      if (unsortedAnchor) {
        if (unsortedAnchor.kind === "wear") effAnchorId = unsortedAnchor.id; else effStyleId = unsortedAnchor.id;
        if (unsortedAnchor.reason !== UNSORTED_REASON) {
          if (unsortedAnchor.kind === "wear") setAnchorId(unsortedAnchor.id); else setProductAnchorId(unsortedAnchor.id);
          setUnsortedAnchorId("");
        }
      }
      // 메인 착용컷을 먼저 만들고, 배경 연출이 있는 제품컷을 썸네일·디테일컷보다 먼저 만들어 같은 세트의 기준으로 삼는다.
      const orderedSections = orderShotSet(workingSections, id => slotKeyBySection.current[id], roleForSection);
      for (const section of orderedSections) {
        if ((sectionActions[section.id] || "edit") === "original") {
          completed.push(section);
          continue;
        }
        let edited = byId.get(section.id);
        if (!edited) {
          if (stopRef.current) throw new Error("STOPPED");
          setProgress(runIndex);
          setMessage(`체크한 사진 ${total}장 중 ${runIndex + 1}번째를 AI 편집하고 있습니다. 완성된 사진은 그대로 보관됩니다.`);
          // 기준 얼굴로 정한 착용컷이 있으면 그 사진을, 없으면 먼저 끝난 착용컷을 기준으로 삼는다.
          const chosenAnchor = effAnchorId && effAnchorId !== section.id ? (unreviewed(byId.get(effAnchorId)) ?? workingSections.find(item => item.id === effAnchorId)) : undefined;
          // 얼굴이 보이지 않는 기준컷은 배경·헤어 기준용으로만 쓰고, 첫 얼굴이 있는 편집 결과를 다음 사진의 모델 기준으로 기억한다.
          const lookAnchor = section.kind === "wear"
            ? (chosenAnchor && chosenAnchor.kind === "wear" && !facelessIdsRef.current.has(chosenAnchor.id) ? chosenAnchor : rememberedFace(section.dataUrl) ?? orderedSections.map(item => unreviewed(byId.get(item.id))).find((item): item is QuickDetailSection => Boolean(item) && item!.id !== section.id && item!.kind === "wear" && !facelessIdsRef.current.has(item!.id)) ?? orderedSections.map(item => unreviewed(byId.get(item.id))).find((item): item is QuickDetailSection => Boolean(item) && item!.id !== section.id && item!.kind === "wear") ?? (chosenAnchor?.kind === "wear" ? chosenAnchor : undefined))
            : undefined;
          const chosenStyle = effStyleId && effStyleId !== section.id ? (unreviewed(byId.get(effStyleId)) ?? workingSections.find(item => item.id === effStyleId)) : undefined;
          const explicitStyle = section.kind !== "wear" && chosenStyle && chosenStyle.kind !== "wear" ? chosenStyle : undefined;
          // 2026-12-28 앞 사진을 자동 배경 기준으로 삼지 않는다(모든 제품컷이 같은 흰 바탕이 됨). 사용자가 '기준'을 누른 사진만 따른다.
          const styleAnchor = section.kind === "wear" ? undefined : explicitStyle;
          setWorkingId(section.id);
          const generated = await editSection(section, lookAnchor, controller.signal, styleAnchor, Boolean(explicitStyle));
          if (!generated) {
            runIndex += 1;
            continue;
          }
          edited = generated;
          if (stopRef.current) { byId.set(section.id, edited); setEditedSections(Array.from(byId.values())); throw new Error("STOPPED"); }
          byId.set(section.id, edited);
          setEditedSections(Array.from(byId.values()));
          runIndex += 1;
        }
        completed.push(edited);
      }
      const originalOrder = new Map(workingSections.map((item, index) => [item.id, index]));
      completed.sort((a, b) => (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0));
      setProgress(total);
      // 상세페이지는 만들지 않는다(아래 상세페이지 칸을 덮어쓰지 않음). AI로 새로 만든 사진만 1000×1000으로
      // 5번 쿠팡 등록이미지 목록에 넣고, 썸네일·추가이미지 칸에 쓴 뒤 그 사진들로 상세페이지를 만든다.
      const newlyEdited = completed.filter(section => (sectionActions[section.id] || "edit") === "edit" && !alreadyAdded.current.has(section.dataUrl));
      if (newlyEdited.length) {
        const stamp = Date.now().toString(36).slice(-4);
        const base = modelName.trim() || "NOID-B";
        const items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slotKey?: string; ai?: boolean; preEnhance?: string; review?: string }> = [];
        for (let index = 0; index < newlyEdited.length; index += 1) {
          const rawResult = newlyEdited[index].dataUrl;
          const { review } = newlyEdited[index];
          items.push({ ...(review ? { review } : {}), fileName: `${base}-${review ? "검수확인필요" : "ai"}-${stamp}-${String(index + 1).padStart(2, "0")}.jpg`, dataUrl: await extendToSquareCanvas(rawResult, await listSquareSize(rawResult)), source: rawResult, kind: newlyEdited[index].kind, slotKey: slotKeyBySection.current[newlyEdited[index].id], ai: true });
          alreadyAdded.current.add(newlyEdited[index].dataUrl);
        }
        onAddToList(items);
        setAddedVersion(value => value + 1);
      }
      setFinalSections(completed);
      // 2026-12-24 돈을 낸 AI 결과가 새로고침·다음 편집의 '방금 작업' 덮어쓰기로 사라지지 않도록, 편집이 끝날 때마다 그 결과만 따로 보관한다(최근 8번까지, 목록의 '자동 보관').
      if (newlyEdited.length) {
        try {
          const savedAt = new Date().toISOString();
          const archive: QuickDetailDraft = {
            id: `auto-${Date.now()}`, savedAt, modelName, source, sourceName, headerUrl: "", headerName: "", footerUrl: "", footerName: "",
            style, color, outfitNote, modelNote, poseVary, originalSections, editedSections: completed.filter(section => section.dataUrl && !originalSections.some(original => original.id === section.id && original.dataUrl === section.dataUrl)), previousEdits: undefined, finalSections: [], sectionActions, result: null, scanSummary,
            preview: completed[0]?.dataUrl || source,
          };
          archive.originalSections = originalSections.filter(original => archive.editedSections.some(edited => edited.id === original.id));
          void saveQuickDraft(archive, { prune: false }).then(async () => {
            const all = await listQuickDrafts();
            const autos = all.filter(item => item.id.startsWith("auto-")).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
            await Promise.all(autos.slice(8).map(item => deleteQuickDraft(item.id)));
            setDrafts(await listQuickDrafts());
          }).catch(() => undefined);
        } catch { /* 보관 실패는 편집 결과에 영향 없음 */ }
      }
      setMessage(newlyEdited.length
        ? newlyEdited.some(section => slotKeyBySection.current[section.id])
          ? `AI 편집이 끝났습니다. 편집한 사진을 해당 칸에 넣었습니다(원래 사진은 사진 목록으로 되돌렸습니다). 제품 모양을 꼭 확인해주세요.`
          : `AI 편집 사진 ${newlyEdited.length}장을 4번 쿠팡 등록이미지 목록에 넣었습니다. 제품 모양을 꼭 확인한 뒤 썸네일·추가이미지 칸으로 끌어 넣어주세요.`
        : "새로 넣을 AI 편집 사진이 없습니다. 이미 4번 목록에 넣었습니다.");
      const cost = editCostRef.current;
      if (cost.photos) setMessage(current => `${current} (이번 편집 비용 약 ${cost.krw.toLocaleString("ko-KR")}원 · 사진 ${cost.photos}장, AI 그리기 ${cost.edits}번${hiRes ? " · 고화질 모드" : saveMode ? " · 절약 모드" : ""})`);
      if (editWarningsRef.current.length) setMessage(current => `${current} ⚠ 확인 필요: ${editWarningsRef.current.join(" / ")}. 괜찮으면 아무것도 누르지 않고 그대로 진행하면 됩니다. 필요 없는 사진은 ↩로 원본으로 되돌리거나 지우세요.`);
    } catch (error) {
      if (stopRef.current) {
        const done = byId.size;
        setMessage(`AI 편집을 중단했습니다. 칸의 사진은 바꾸지 않았습니다.${done ? ` 이미 끝난 ${done}장은 보관했고, 남은 ${Math.max(total - runIndex, 0)}장은 체크된 채로 있어서, "체크한 ○장 AI 편집"을 누르면 체크된 사진만 만듭니다. 만들지 않을 사진은 체크를 풀어주세요.` : ""}`);
      } else {
        setMessage(`${error instanceof Error ? error.message : "작업 중 문제가 생겼습니다."} 다시 누르면 완료된 AI 사진 다음부터 이어서 만듭니다.`);
      }
    } finally {
      abortRef.current = null;
      setWorkingId("");
      setStopping(false);
      setEditing(false);
      setBusy(false);
    }
  }

  /** 2026-11-17 AI 편집 중단: 지금 기다리는 요청을 끊고 남은 사진은 보내지 않는다(끝난 사진은 보관). */
  function stopEditing() {
    if (!editing) return;
    stopRef.current = true;
    setStopping(true);
    abortRef.current?.abort();
  }

  async function restoreDraft(light: QuickDetailDraft) {
    const draft = light.id === draftId && originalSections.length ? light : await getQuickDraft(light.id);
    if (!draft) { setMessage("임시저장 작업을 읽지 못했습니다. 다시 눌러 주세요."); return; }
    // 불러온 사진·안내 문구가 화면 위쪽에 있어, 눌러도 반응이 없는 것처럼 보이지 않게 위로 올려 보여 준다.
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (draft.id === draftId && originalSections.length) {
      setMessage(`${draft.modelName || "이 작업"}은(는) 지금 열려 있는 작업입니다. 위쪽 사진 목록에서 이어서 하시면 됩니다.`);
      return;
    }
    deletedDraftIdsRef.current.delete(draft.id);
    setCut(null);
    setLastCut(null);
    setDraftId(draft.id);
    setSource(draft.source);
    setSourceName(draft.sourceName);
    setStyle(draft.style);
    setColor(draft.color || "original");
    setOutfitNote(draft.outfitNote || "");
    setModelNote(draft.modelNote || "");
    setPoseVary(draft.poseVary === true);
    setOriginalSections(draft.originalSections);
    setEditedSections(draft.editedSections);
    setPreviousEdits(draft.previousEdits || {});
    setFinalSections(draft.finalSections);
    setSectionActions(draft.sectionActions);
    setResult(draft.result);
    setScanSummary(draft.scanSummary);
    setProgress(draft.editedSections.length);
    setMessage(`${draft.modelName || "임시저장한 작업"} · 사진 ${draft.originalSections.length}장 · AI 완료 ${draft.editedSections.length}장을 불러왔습니다.`);
  }

  async function removeDraft(id: string) {
    deletedDraftIdsRef.current.add(id);
    await deleteQuickDraft(id);
    setDrafts(await listQuickDrafts());
    if (draftId === id) {
      setDraftId("");
      setSource("");
      setSourceName("");
      resetWork();
      setMessage("상세페이지를 올려주세요.");
    }
  }

  // 2026-12-24 (source를 AI 편집본으로 둬야 칸에 끌어 넣을 때 원본이 아니라 편집본이 들어간다) 3번 사진 칸 아래 '이어서 작업' 목록(어제 화면 정리 때 빠진 것을 복구). 누르면 그 작업의 AI 편집본(없으면 원본)을 위쪽 사진 목록 맨 앞에 넣는다.
  const [draftsHost, setDraftsHost] = useState<HTMLElement | null>(null);
  useEffect(() => { if (slotMode) setDraftsHost(document.getElementById("ai-drafts-host")); }, [slotMode]);
  async function loadDraftToPool(light: QuickDetailDraft) {
    const draft = await getQuickDraft(light.id);
    if (!draft) { setMessage("임시저장 작업을 읽지 못했습니다. 다시 눌러 주세요."); return; }
    const edited = new Map(draft.editedSections.map(item => [item.id, item]));
    const items = draft.originalSections.map((section, index) => {
      const shown = edited.get(section.id) || section;
      const isAi = shown !== section;
      return { fileName: `${draft.modelName || "작업"}-${index + 1}${isAi ? "-AI" : ""}.jpg`, dataUrl: shown.dataUrl, source: shown.dataUrl, kind: section.kind, ai: isAi };
    });
    if (items.length) onAddToList(items);
  }
  // 2026-12-24 사용자가 '보관'을 누른 사진만 미리보기로 보여 준다. 누르면 위쪽 사진 목록에 넣는다. 전체 파일 저장 때 모델명\\AI편집본 폴더에 저장되고 목록에서 사라진다.
  const [kept, setKept] = useState<KeptPhoto[]>([]);
  useEffect(() => {
    const load = () => { void listKeptPhotos().then(setKept).catch(() => undefined); };
    load();
    window.addEventListener(KEPT_CHANGED_EVENT, load);
    return () => window.removeEventListener(KEPT_CHANGED_EVENT, load);
  }, []);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; start: number } | null>(null);
  const openKeptLightbox = (startId: string) => {
    const items: LightboxItem[] = kept.map(item => ({ key: item.id, label: `${item.modelName} ${new Date(item.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`, load: async () => { const full = await getKeptPhoto(item.id); return full?.source || full?.dataUrl || item.thumb; } }));
    setLightbox({ items, start: Math.max(0, kept.findIndex(item => item.id === startId)) });
  };
  const openDraftLightbox = async (light: QuickDetailDraft) => {
    const draft = await getQuickDraft(light.id);
    if (!draft) { setMessage("작업을 읽지 못했습니다. 다시 눌러 주세요."); return; }
    const edited = new Map(draft.editedSections.map(item => [item.id, item]));
    const items: LightboxItem[] = draft.originalSections.map((section, index) => ({ key: `${light.id}-${section.id}`, label: `${draft.modelName || "작업"} ${index + 1}${edited.has(section.id) ? " (AI 편집)" : ""}`, load: async () => (edited.get(section.id) || section).dataUrl }));
    if (items.length) setLightbox({ items, start: 0 });
  };
  async function addKeptToPool(light: KeptPhoto) {
    const full = await getKeptPhoto(light.id);
    if (!full) { setMessage("보관한 사진을 읽지 못했습니다. 다시 눌러 주세요."); return; }
    onAddToList([{ fileName: full.fileName, dataUrl: full.dataUrl, source: full.source, kind: full.kind }]);
  }
  const oldDrafts = drafts.filter(item => item.id !== LATEST_DRAFT_ID);
  const latestDraft = drafts.find(item => item.id === LATEST_DRAFT_ID);
  const slotDraftList = (
    <div style={{ marginTop: 16, display: "grid", gap: 8 }}>
      <strong style={{ fontSize: 13 }}>보관한 AI 사진 <span style={{ color: "#77716a", fontWeight: 600 }}>{kept.length}장 · 사진 카드의 '보관'을 누른 사진만 모입니다. 전체 파일 저장 때 모델명 폴더의 AI편집본에 저장되고 여기서 사라집니다.</span></strong>
      {!kept.length && <span style={{ fontSize: 12, color: "#77716a" }}>아직 보관한 사진이 없습니다.</span>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {kept.map(item => (
          <span key={item.id} style={{ display: "inline-flex", flexDirection: "column", alignItems: "stretch", gap: 4, padding: 6, border: "1px solid #d8d3cc", borderRadius: 8, background: "#f4f1ec", fontSize: 11, width: 128 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.thumb} alt={item.fileName} title="누르면 크게 봅니다(휠 확대·끌어 이동·←→ 넘기기)" style={{ width: "100%", height: 116, objectFit: "cover", borderRadius: 6, cursor: "zoom-in" }} onClick={() => openKeptLightbox(item.id)} />
            <strong style={{ wordBreak: "break-all" }}>{item.modelName}</strong>
            <span style={{ color: "#77716a" }}>{new Date(item.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
            <span style={{ display: "flex", gap: 4 }}>
              <button type="button" className="secondaryButton compactFieldButton" style={{ flex: 1 }} onClick={() => void addKeptToPool(item)} title="위쪽 사진 목록에 넣습니다">목록에 넣기</button>
              <button type="button" className="secondaryButton compactFieldButton" onClick={() => void deleteKeptPhotos([item.id])}>삭제</button>
            </span>
          </span>
        ))}
      </div>
      {(latestDraft || oldDrafts.length > 0) && <details style={{ marginTop: 4 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, color: "#77716a" }}>방금 작업·예전 자동 보관 {drafts.length}개 (이름을 누르면 AI 편집한 사진을 위쪽 사진 목록에 넣고, 🔍는 크게 봅니다)</summary>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          {[...(latestDraft ? [latestDraft] : []), ...oldDrafts].map(draft => (
            <span key={draft.id} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 10px", border: "1px solid #d8d3cc", borderRadius: 8, background: "#f4f1ec", fontSize: 12 }}>
              <button type="button" disabled={busy} className="secondaryButton compactFieldButton" onClick={() => void loadDraftToPool(draft)}>{draft.id === LATEST_DRAFT_ID ? "방금 작업(임시) · " : draft.id.startsWith("auto-") ? `자동 보관 ${new Date(draft.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ` : "예전 · "}{draft.modelName || "이름 없는 작업"} · {draft.originalSections.length}장 · AI {draft.editedSections.length}장{draft.result ? " · 완성" : ""}</button>
              <button type="button" className="secondaryButton compactFieldButton" onClick={() => void openDraftLightbox(draft)} title="이 작업의 사진을 크게 봅니다">🔍</button>
              <button type="button" disabled={busy} className="secondaryButton compactFieldButton" onClick={() => void removeDraft(draft.id)}>삭제</button>
            </span>
          ))}
        </div>
      </details>}
    </div>
  );

  // 2026-11-17 사진별 확인(+크게 보기 창). 칸 아래 자리가 있으면 거기에, 없으면 이 자리에 그린다.
  const reviewBlock = (
    <>
    {originalSections.length > 0 && (
      <div className={styles.preEditReview}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "4px 0 16px" }}>
          <h3 style={{ margin: "0 8px 0 0" }}>사진별 확인</h3>
          <button type="button" className="existingDetailUseButton" disabled={busy || pendingAddCount === 0} title={pendingAddCount === 0 ? "지금 보이는 사진이 모두 4번 쿠팡 등록이미지 목록에 들어 있습니다." : "지금 보이는 사진을 1000×1000 여백 없는 정사각형으로 만들어 4번 쿠팡 등록이미지 목록에 넣습니다. 썸네일·추가이미지·상세페이지에 모두 쓸 수 있습니다."}
            onClick={() => void addToRegistrationImages()}>{pendingAddCount === 0 ? "추가됨 ✓" : `등록이미지에 추가 (${pendingAddCount}장)`}</button>
          <label className="softApricotButton" style={{ borderRadius: 8, padding: "8px 18px", fontWeight: 800, cursor: busy || editing ? "wait" : "pointer", display: "inline-flex", alignItems: "center" }} title="내 컴퓨터의 사진을 더 붙입니다. 위 칸의 사진은 위 'AI 선택'에 체크한 뒤 '현재 AI 편집 목록에 추가' 버튼을 누르세요.">
            컴퓨터에서 추가
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple style={{ display: "none" }} disabled={busy || editing} onChange={event => void addMorePhotos(event)} />
          </label>
          <button type="button" className="softApricotButton" style={{ borderRadius: 8, padding: "8px 18px", fontWeight: 800 }} disabled={editing || selectableCount === 0} onClick={toggleAllChecked}
            title={allChecked ? "체크한 사진을 모두 해제합니다." : "AI로 편집할 사진을 모두 체크합니다."}>{allChecked ? "전체 해제" : "전체 선택"}</button>
          {editing
            ? <button type="button" className="softPinkButton" style={{ borderRadius: 8, padding: "8px 18px", fontWeight: 800 }} disabled={stopping} onClick={stopEditing}
                title="AI 편집을 멈춥니다. 끝난 사진은 보관되고 칸의 사진은 바뀌지 않습니다.">{stopping ? "중단하는 중…" : "중단하기"}</button>
            : pendingCount > 0
              ? <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "8px 18px", fontWeight: 800 }} disabled={busy} onClick={() => void create()}
                  title="체크한 사진 중 아직 AI 편집이 안 된 사진만 만듭니다(위 3번 버튼과 같은 동작).">체크한 {pendingCount}장 AI 편집</button>
              : null}
          {message && <span style={{ fontSize: 13, color: "#4b4744", flex: "1 1 240px", minWidth: 0, marginLeft: 8 }}>{message}</span>}
        </div>
        <div className={styles.reviewGrid}>
          {originalSections.map((section, index) => {
            const original = sectionActions[section.id] === "original";
            const edited = editedById.get(section.id);
            const shown = !original && edited ? edited.dataUrl : section.dataUrl;
            const done = !original && Boolean(edited);
            const unsorted = section.reason === UNSORTED_REASON;
            return <article key={section.id} style={{ position: "relative", outline: !original && !done ? "2px solid #60766a" : "none", outlineOffset: -2 }}>
              {/* 2026-12-02 "편집 완료/선택" 표시가 사진을 가리지 않게 사진 위 별도 줄에 둔다. */}
              <label title={done ? "AI 편집이 끝난 사진입니다." : "체크한 사진만 AI로 편집합니다."}
                style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 5, margin: "6px 0 6px 6px", padding: "3px 9px 3px 6px", borderRadius: 8, background: "#fff", border: "1px solid #60766a", color: "#3f4943", fontSize: 12, fontWeight: 800, cursor: done || editing ? "default" : "pointer" }}>
                {editing && !done && !original
                  ? <span aria-hidden style={{ width: 16, height: 16, borderRadius: 3, background: "#60766a", color: "#fff", display: "inline-grid", placeItems: "center", fontSize: 12, lineHeight: 1 }}>✓</span>
                  : <input type="checkbox" checked={done || !original} disabled={done || editing} onChange={() => toggleChecked(section.id)} style={{ width: 16, height: 16, margin: 0, accentColor: "#60766a" }} />}
                {done ? "편집 완료" : editing && !original ? (workingId === section.id ? "작업 중…" : "대기 중") : "선택"}
              </label>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {workingId === section.id && !done && <div style={{ position: "absolute", left: 0, right: 0, top: 36, aspectRatio: "1", zIndex: 2, background: "rgba(255,255,255,.62)", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, pointerEvents: "none", color: "#25211e", fontWeight: 800, fontSize: 14 }}><span className={styles.spinner} style={{ borderColor: "#60766a55", borderTopColor: "#60766a", width: 18, height: 18 }} />AI 편집 중…</div>}
              {done || editing
                ? <img loading="lazy" decoding="async" src={shown} alt={`사진 ${index + 1}`} title="누르면 크게 봅니다" style={{ cursor: "zoom-in" }} onClick={() => setZoomIndex(index)} />
                : <ZoomableThumb src={pristineRef.current[section.id] || section.dataUrl} alt={`사진 ${index + 1}`} view={thumbViews[section.id] || DEFAULT_THUMB_VIEW} disabled={false} onView={view => void changeThumbView(section.id, view)} onOpen={() => setZoomIndex(index)} />}
              <button type="button" className={styles.kindToggle} disabled={editing} onClick={() => toggleSectionKind(section.id)}>{unsorted ? "직접 착용컷으로 지정" : section.kind === "wear" ? "착용컷 → 제품컷으로 변경" : "제품컷 → 착용컷으로 변경"}</button>
              <strong>{index + 1}. {unsorted ? "구분 전 · 자동 판정 예정" : section.kind === "wear" ? "착용컷" : "제품컷"}{done ? " · AI 완료" : ""}{done && edited?.review ? <span title={edited.review} style={{ color: "#b3261e" }}> · 확인 필요(안내)</span> : null}</strong>
              {unsorted && !done && <small style={{ minHeight: 0 }}>AI 편집을 시작할 때 자동으로 구분합니다.</small>}
              <div className={styles.reviewActions}><button type="button" className={sectionProtection[section.id]?.source === section.dataUrl ? styles.reviewSelected : styles.reviewAnchor} disabled={editing} onClick={() => setProtectSection(section)} title="원본 상품만 대략 칠해 자동 윤곽을 찾고 보호합니다. 윤곽 선택은 무료입니다.">{sectionProtection[section.id]?.source === section.dataUrl ? "✓ 상품 보호" : "상품 보호"}</button></div>
              {color === "reference" && <div className={styles.reviewActions}>
                <button type="button" className={colorRefId === section.id ? styles.reviewSelected : styles.reviewAnchor} disabled={editing}
                  title="이 사진 속 상품 색을 기준컬러로 정합니다. 상품만 크게 나온 사진을 고르세요."
                  onClick={() => { if (colorRefId === section.id) { setColorRefId(""); invalidateResult(); setMessage("색 기준을 해제했습니다."); return; } setColorRefId(section.id); invalidateResult(); setMessage(`${index + 1}번 사진을 색 기준으로 정했습니다. AI 편집할 때 상품 색을 이 사진과 같게 맞춥니다(다른 물건 색은 그대로).`); }}>{colorRefId === section.id ? "색 기준 ✓" : "색 기준"}</button>
              </div>}
              {/* 2026-11-30 "기준"과 "다시 편집"을 한 행에 같은 크기로 둔다. */}
              {done && <div className={styles.reviewActions}>
                {section.kind === "wear" && <button type="button" className={anchorId === section.id ? styles.reviewSelected : styles.reviewAnchor} disabled={editing} title="이 사진의 얼굴·머리·옷을 기준 얼굴로 정합니다. 나머지 착용컷을 같은 모델로 맞춥니다."
                  onClick={() => { if (anchorId === section.id) { setAnchorId(""); setMessage("기준을 해제했습니다."); return; } setAnchorId(section.id); setMessage("이 사진을 기준 얼굴로 정했습니다. 얼굴이 다른 사진은 \"다시 편집\"을 누른 뒤 3번의 \"AI 편집 시작\"을 누르면 이 얼굴로 다시 만듭니다."); }}>{anchorId === section.id ? "얼굴 기준 ✓" : "얼굴 기준"}</button>}
                {section.kind !== "wear" && <button type="button" className={productAnchorId === section.id ? styles.reviewSelected : styles.reviewAnchor} disabled={editing} title="이 제품컷의 배경·소품·조명·밝기·톤을 기준으로 정합니다. 다른 제품컷을 이 사진과 비슷한 분위기로 맞춥니다(상품 색·모양은 그대로)."
                  onClick={() => { if (productAnchorId === section.id) { setProductAnchorId(""); setMessage("기준을 해제했습니다."); return; } setProductAnchorId(section.id); setMessage(`${index + 1}번 제품컷을 기준으로 정했습니다. 맞추고 싶은 제품컷은 "다시 편집"을 누른 뒤 3번의 "AI 편집 시작"을 누르면 이 사진의 배경·조명·톤으로 다시 만듭니다. 상품 색·모양은 각 사진 그대로입니다.`); }}>{productAnchorId === section.id ? "배경·톤 기준 ✓" : "배경·톤 기준"}</button>}
                {done && <button type="button" className={styles.reviewAnchor} disabled={editing} title="바꿀 곳(옷·배경 등)만 칠해서 그 부분만 AI로 다시 그립니다. 나머지는 원본 그대로입니다(시험판)." onClick={() => setMaskIndex(index)}>부분 편집</button>}
                {done && <button type="button" className={styles.reviewAnchor} disabled={editing} title="완성된 사진에서 원하는 부분을 드래그해 클로즈업 사진으로 잘라 4번 목록에 추가합니다(AI 비용 없음)." onClick={() => setCropIndex(index)}>부분 잘라쓰기</button>}
                {previousEdits[section.id] && <button type="button" className={styles.reviewAnchor} disabled={editing} title="다시 편집하기 전의 AI 결과와 지금 결과를 서로 바꿉니다." onClick={() => restorePrevious(section.id)}>이전 결과</button>}
                <button type="button" className={styles.reviewDelete} disabled={editing} title="AI 결과를 지우고 이 사진을 다시 편집할 수 있게 합니다. 지운 결과는 '이전 결과'로 되돌릴 수 있습니다." onClick={() => redoSection(section.id)}>다시 편집</button>
              </div>}
              {/* 2026-12-16 편집 전(구분 전 포함) 원본 사진도 그대로 '기준'으로 정할 수 있다. 정하면 이 사진은 편집하지 않고 원본 그대로 둔다. */}
              {!done && <div className={styles.reviewActions}>
                {(() => {
                  const selected = unsorted ? unsortedAnchorId === section.id : section.kind === "wear" ? anchorId === section.id : productAnchorId === section.id;
                  return <button type="button" className={selected ? styles.reviewSelected : styles.reviewAnchor} disabled={editing}
                    title="AI로 편집하지 않은 이 원본 사진을 그대로 기준으로 정합니다. 제품컷이면 배경·소품·조명·톤, 착용컷이면 얼굴·머리·옷·배경을 다른 사진에 맞춥니다."
                    onClick={() => {
                      if (selected) {
                        if (unsorted) setUnsortedAnchorId(""); else if (section.kind === "wear") setAnchorId(""); else setProductAnchorId("");
                        setSectionActions(current => ({ ...current, [section.id]: "edit" }));
                        invalidateResult();
                        setMessage(`${index + 1}번 사진의 기준을 해제했습니다.`);
                        return;
                      }
                      if (unsorted) setUnsortedAnchorId(section.id);
                      else if (section.kind === "wear") setAnchorId(section.id);
                      else setProductAnchorId(section.id);
                      setSectionActions(current => ({ ...current, [section.id]: "original" }));
                      invalidateResult();
                      setMessage(`${index + 1}번 원본 사진을 ${unsorted ? "기준(AI 편집을 시작할 때 제품컷·착용컷 구분에 따라 적용)" : section.kind === "wear" ? "착용컷 기준" : "제품컷 기준"}으로 정했습니다. 이 사진은 편집하지 않고 원본 그대로 둡니다. 맞추고 싶은 사진만 체크한 뒤 "AI 편집 시작"을 누르세요.`);
                    }}>{(() => { const name = unsorted ? "얼굴·배경 기준" : section.kind === "wear" ? "얼굴·옷 기준" : "배경·톤 기준"; return selected ? `${name} ✓` : name; })()}</button>;
                })()}
              </div>}
              {!done && previousEdits[section.id] && <div className={styles.reviewActions}>
                <button type="button" className={styles.reviewAnchor} disabled={editing} title="다시 편집을 누르기 전의 AI 결과로 되돌립니다." onClick={() => restorePrevious(section.id)}>이전 결과로 되돌리기</button>
              </div>}
            </article>;
          })}
        </div>
        {/* 2026-11-30 사진을 고른 자리에서 바로 시작할 수 있게 요약줄에 "AI 편집 시작"을 둔다(위 3번 버튼과 같은 동작). 현재 분위기·컬러도 함께 보여 준다. */}
        <p className={styles.reviewCost} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <span>선택 {pendingCount}장 · 예상 AI 편집 <strong>{pendingCount}회</strong> · 편집 완료 {completedEdits}장 · 원본 그대로 {originalSections.length - expectedEdits}장 · 분위기 {STYLE_OPTIONS.find(option => option.value === style)?.title} · 컬러 {COLOR_OPTIONS.find(option => option.value === color)?.title}</span>
          <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "8px 18px", fontWeight: 800 }} disabled={!originalSections.length || busy} onClick={() => void create()}>{busy ? "작업 중…" : "AI 편집 시작"}</button>
        </p>
      </div>
    )}

    {/* 2026-11-30 "이어서 작업" 목록을 사진별 확인 아래로 옮김: 위에서부터 1·2·3 칸 → 사진별 확인 → 이어서 작업 순서. */}
    {drafts.length > 0 && (
      <div style={{ marginTop: 16, display: "grid", gap: 8 }}>
        <strong style={{ fontSize: 13 }}>이어서 작업 <span style={{ color: "#77716a", fontWeight: 600 }}>{drafts.length}개</span></strong>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {drafts.map(draft => (
            <span key={draft.id} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 10px", border: "1px solid #d8d3cc", borderRadius: 8, background: draft.id === draftId ? "#e3ede6" : "#f4f1ec", fontSize: 12 }}>
              <button type="button" disabled={busy} className="secondaryButton compactFieldButton" onClick={() => void restoreDraft(draft)}>{draft.modelName || "이름 없는 작업"} · {draft.originalSections.length}장 · AI {draft.editedSections.length}장{draft.result ? " · 완성" : ""}{draft.id === draftId ? " · 열려 있음" : ""}</button>
              <button type="button" disabled={busy} className="secondaryButton compactFieldButton" onClick={() => void removeDraft(draft.id)}>삭제</button>
            </span>
          ))}
        </div>
      </div>
    )}

    {protectSection && <ProductProtectionModal key={protectSection.id} src={protectSection.dataUrl} initialMask={sectionProtection[protectSection.id]?.source === protectSection.dataUrl ? sectionProtection[protectSection.id].mask : undefined} onClose={() => setProtectSection(null)} onSave={mask => { setSectionProtection(prev => ({ ...prev, [protectSection.id]: { source: protectSection.dataUrl, mask } })); setProtectSection(null); setMessage("상품 보호 영역을 저장했습니다. 원본 유지로 AI 편집을 시작하세요."); }} onClear={() => { setSectionProtection(prev => { const next = { ...prev }; delete next[protectSection.id]; return next; }); setProtectSection(null); }} />}
    {maskIndex !== null && (() => {
      const section = originalSections[maskIndex];
      const edited = section ? editedById.get(section.id) : undefined;
      if (!section || !edited) return null;
      return <MaskEditModal src={edited.dataUrl} label={`${maskIndex + 1}번 사진`} onClose={() => setMaskIndex(null)}
        onApply={dataUrl => {
          setPreviousEdits(current => ({ ...current, [section.id]: edited }));
          setEditedSections(current => current.map(item => item.id === section.id ? { ...item, dataUrl } : item));
          invalidateResult();
          setMessage(`${maskIndex + 1}번 사진의 칠한 부분을 바꿔 적용했습니다. 마음에 안 들면 '이전 결과'로 되돌릴 수 있습니다.`);
          setMaskIndex(null);
        }} />;
    })()}

    {cropIndex !== null && (() => {
      const section = originalSections[cropIndex];
      const edited = section ? editedById.get(section.id) : undefined;
      if (!section || !edited) return null;
      return <PartCropModal src={edited.dataUrl} label={`${cropIndex + 1}번 사진`} onClose={() => setCropIndex(null)}
        onAdd={async (crops) => {
          const stamp = Date.now().toString(36).slice(-4);
          const base = modelName.trim() || "NOID-B";
          const items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear" }> = [];
          for (let i = 0; i < crops.length; i += 1) {
            items.push({ fileName: `${base}-close-${stamp}-${cropIndex + 1}-${String(i + 1).padStart(2, "0")}.jpg`, dataUrl: await extendToSquareCanvas(crops[i], await listSquareSize(crops[i])), source: crops[i], kind: section.kind === "wear" || section.kind === "product" ? section.kind : undefined });
            alreadyAdded.current.add(crops[i]);
          }
          onAddToList(items);
          setAddedVersion(value => value + 1);
          setMessage(`${cropIndex + 1}번 사진에서 클로즈업 ${items.length}장을 4번 쿠팡 등록이미지 목록에 추가했습니다.`);
          setCropIndex(null);
        }} />;
    })()}

    {(() => {
      zoomCountRef.current = originalSections.length;
      if (zoomIndex === null) return null;
      const index = Math.min(zoomIndex, originalSections.length - 1);
      const section = originalSections[index];
      if (!section) return null;
      const edited = editedById.get(section.id);
      const shown = sectionActions[section.id] !== "original" && edited ? edited.dataUrl : section.dataUrl;
      zoomCopySrcRef.current = shown;
      const navStyle = { width: 48, height: 48, borderRadius: 8, border: "none", background: "#f4f1ec", color: "#252525", fontSize: 18, cursor: "pointer", flex: "0 0 auto" } as const;
      return (
        <div role="dialog" aria-label="사진 크게 보기" onClick={() => setZoomIndex(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(37,37,37,0.82)", display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: 16 }}>
          <button type="button" title="이전 사진" disabled={index === 0} style={{ ...navStyle, opacity: index === 0 ? 0.35 : 1 }} onClick={event => { event.stopPropagation(); setZoomIndex(index - 1); }}>◀</button>
          <div onClick={event => event.stopPropagation()} style={{ display: "grid", gap: 8, justifyItems: "center", minWidth: 0 }}>
            {/* 2026-12-07 AI 편집이 끝난 사진은 원본(왼쪽)과 AI 편집본(오른쪽)을 나란히 보여 비교한다. Ctrl+C는 지금처럼 편집본을 복사. */}
            {(() => {
              const compare = shown !== section.dataUrl;
              const imgStyle = { maxWidth: compare ? "calc(50vw - 100px)" : "min(100%, calc(100vw - 160px))", maxHeight: "calc(100vh - 140px)", objectFit: "contain", borderRadius: 8, background: "#fff" } as const;
              const labelStyle = { color: "#fff", fontSize: 13, fontWeight: 800 } as const;
              return (
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "center" }}>
                  {compare && <div style={{ display: "grid", gap: 6, justifyItems: "center" }}>
                    <span style={labelStyle}>원본</span>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img loading="lazy" decoding="async" src={section.dataUrl} alt={`사진 ${index + 1} 원본`} style={imgStyle} />
                  </div>}
                  <div style={{ display: "grid", gap: 6, justifyItems: "center" }}>
                    {compare && <span style={labelStyle}>AI 편집본</span>}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img loading="lazy" decoding="async" src={shown} alt={`사진 ${index + 1} 크게 보기`} style={imgStyle} />
                  </div>
                </div>
              );
            })()}
            <div style={{ display: "flex", alignItems: "center", gap: 12, color: "#fff", fontSize: 14, fontWeight: 700 }}>
              <span>{index + 1} / {originalSections.length} · {section.kind === "wear" ? "착용컷" : "제품컷"}</span>
              {zoomCopyMessage && <span role="status">{zoomCopyMessage}</span>}
              <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "6px 16px" }} onClick={() => setZoomIndex(null)}>닫기</button>
            </div>
          </div>
          <button type="button" title="다음 사진" disabled={index === originalSections.length - 1} style={{ ...navStyle, opacity: index === originalSections.length - 1 ? 0.35 : 1 }} onClick={event => { event.stopPropagation(); setZoomIndex(index + 1); }}>▶</button>
        </div>
      );
    })()}
    </>
  );

  return <div ref={panelRef} className={`${styles.quickPanel} ${sourceOnly ? styles.detailSourcePanel : ""} ${slotMode ? styles.slotEditorPanel : ""}`} style={{ maxWidth: "none", margin: "14px 0 18px", scrollMarginTop: 12 }}>
    {!slotMode && !sourceOnly && <div className={styles.quickIntro}>
      <div><h3 style={{ fontSize: 17, margin: 0 }}>AI 사진편집</h3></div>
    </div>}
    <div className={`${styles.quickSteps} ${slotMode ? styles.slotSettingsSteps : sourceOnly ? styles.sourceOnlySteps : ""}`} onDragEnter={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={event => { event.preventDefault(); setDragging(false); }} onDrop={dropFile}>
      {(!slotMode || sourceOnly) && <article>
        <div className={styles.stepHead}><span>1</span><h3>상세페이지</h3></div>
        {/* 2026-12-14 순서: 기존 상세페이지 사용 → 상세페이지 업로드 → 도매꾹 분할저장. 세 버튼 글자 크기·굵기 통일, 업로드 설명 문구 삭제(클릭·끌어놓기·Ctrl+V 동작은 그대로). */}
        {preparedDetail && (
          <button type="button" className="softPinkButton" style={{ width: "100%", flex: "1 1 0", minHeight: 56, marginBottom: 10, boxSizing: "border-box", fontFamily: "inherit", fontSize: 15, fontWeight: 800 }} disabled={busy} title={`기존 상세페이지 후보: ${preparedDetail.name}`}
            onClick={() => void startUpload(preparedDetail.file)}>기존 상세페이지 사용</button>
        )}
        <label className={`${styles.quickUpload} ${dragging ? styles.quickUploadDragging : ""}`} style={{ width: "100%", flex: "1 1 0", minHeight: 56, marginBottom: preparedDetail && onDomeSplitOnly ? 10 : 0, padding: "6px 8px", gap: 2, boxSizing: "border-box" }} title={sourceName || "클릭해서 선택하거나, 끌어다 놓거나, 마우스를 올리고 Ctrl+V로 붙여넣으세요"}
          tabIndex={0} onMouseEnter={event => event.currentTarget.focus()} onPaste={pasteFile}>
          <strong style={{ fontSize: 15, fontWeight: 800 }}>상세페이지 업로드</strong>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={chooseFile} />
        </label>
        {preparedDetail && onDomeSplitOnly && (
          <>
            <button type="button" className="softBeigeButton" style={{ width: "100%", flex: "1 1 0", minHeight: 56, marginBottom: 10, boxSizing: "border-box", fontFamily: "inherit", fontSize: 15, fontWeight: 800 }} disabled={busy || domeSplitBusy}
              title="불러온 기존 상세페이지를 세로 1200px씩 잘라 모델명_01.jpg, _02.jpg…로 도매꾹 폴더에만 저장합니다. 모델명.jpg·시트·원본 이동은 하지 않습니다."
              onClick={async () => { setDomeSplitBusy(true); setDomeSplitMessage(""); setDomeSplitMessage(await onDomeSplitOnly(preparedDetail.file)); setDomeSplitBusy(false); }}>
              {domeSplitBusy ? "분할 저장 중..." : "도매꾹 분할저장"}
            </button>
            {domeSplitMessage && <p className={domeSplitMessage.startsWith("오류") ? "error" : "detailMessage"} style={{ margin: "0 0 10px", fontSize: 12 }}>{domeSplitMessage}</p>}
          </>
        )}
        {!cut && lastCut && (
          <button type="button" className="secondaryButton" style={{ width: "100%", marginTop: 10, padding: "12px 16px", borderRadius: 12, boxSizing: "border-box", fontFamily: "inherit", fontSize: 15, fontWeight: 800 }} disabled={busy}
            title="방금 편집하던 화면(자른 구간·부분 지우기·되돌리기 기록)을 그대로 다시 엽니다."
            onClick={() => { setCut(lastCut); setLastCut(null); setMessage("편집하던 화면을 그대로 다시 열었습니다. 수정한 뒤 다시 \"상세페이지 사용\"을 누르세요."); }}>다시 편집 (방금 편집 이어서)</button>
        )}
        <div className={styles.photoSourceButtons} style={{ flex: "0 0 auto", marginTop: 10 }}>
          <button type="button" disabled={busy || !poolImages.length}
            title={poolImages.length ? "4번 쿠팡 등록이미지에서 AI로 편집할 사진을 고릅니다." : "4번 쿠팡 등록이미지에 사진이 없습니다."}
            onClick={() => { setPickingPool(value => !value); setPickedPool([]); }}>등록이미지에서 고르기</button>
          <label style={{ cursor: busy ? "wait" : "pointer" }} title="상세페이지 없이 사진 여러 장을 바로 올립니다.">
            사진 여러 장 올리기
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple style={{ display: "none" }} disabled={busy} onChange={event => void choosePhotoFiles(event)} />
          </label>
        </div>
        {/* 2026-12-02 위 두 칸(기존상세페이지 사용·상세페이지 올리기) 높이를 20% 줄이고, 줄어든 만큼 아래 줄이 위로 올라오도록 칸 아래에 빈 공간(0.5)을 둠: 두 칸 1:1:빈공간 0.5 → 각 칸 남는 높이의 40%(기존 50%의 80%) */}
        <div aria-hidden style={{ flex: preparedDetail ? "0.5 1 0" : "0.25 1 0", minHeight: 0 }} />
      </article>}
      {!sourceOnly && <article className={slotMode ? styles.slotSettings : undefined}>
        <div className={styles.stepHead}><span>2</span><h3>{slotMode ? "AI 편집" : "분위기·컬러·의상 선택"}</h3></div>
        <div className={styles.styleChoices}>{(() => { const labels = STYLE_OPTIONS.map(option => <label key={option.value} title={option.description} className={style === option.value ? styles.selectedStyle : ""}><input type="radio" name="quick-style" value={option.value} checked={style === option.value} onChange={() => { setStyle(option.value); invalidateResult(); }} /><strong>{option.title}</strong></label>); return slotMode ? <div className={styles.styleSeg}>{labels}</div> : labels; })()}</div>
        <div className={`${styles.colorPick} ${slotMode ? styles.slotColors : ""}`}>
          <strong>제품 컬러</strong>
          <div role="radiogroup" aria-label="제품 컬러">
            {COLOR_OPTIONS.map(option => <button key={option.value} type="button" role="radio" aria-checked={color === option.value} disabled={busy}
              className={color === option.value ? styles.colorSelected : ""}
              onClick={() => { if (color === option.value) return; setColor(option.value); invalidateResult(); if (option.value === "reference") setMessage("아래 \"사진별 확인\"에서 상품만 크게 나온 사진의 \"색 기준\" 버튼을 누르면, 그 사진의 상품 색으로 모두 맞춥니다."); }}>
              <i style={{ background: option.value === "reference" && originalSections.find(item => item.id === colorRefId) ? `url(${originalSections.find(item => item.id === colorRefId)!.dataUrl}) center/cover` : option.swatch }} />{option.title}
            </button>)}
          </div>
        </div>
        <div className={`${styles.colorPick} ${slotMode ? styles.slotControls : ""}`}>
          <strong>의상</strong>
          {/* 2026-12-11 의상 선택도 '제품 컬러'처럼 칸이 보이는 카드형(아이콘 원+이름+짧은 설명)으로 바꿈. 값(auto·winter·summer)은 그대로. */}
          <div role="radiogroup" aria-label="의상 선택" className={styles.outfitChoices}>
            {/* 2026-12-14 아이콘 대신 색 동그라미만(자동 연회색·겨울 레드·여름 파랑). */}
            {([["auto", "자동", "사진에 맞춤", "#d6d3ce"], ["winter", "겨울", "니트·코트·목도리", "#c65a4e"], ["summer", "여름", "가벼운 옷", "#5b84c4"]] as const).map(([value, title, sub, dot]) => <button key={value} type="button" role="radio" aria-checked={outfit === value} disabled={busy}
              className={outfit === value ? styles.colorSelected : ""} title={`${title} (${sub})`}
              onClick={() => { if (outfit === value) return; setOutfit(value); invalidateResult(); }}>
              <i aria-hidden style={{ background: dot, borderColor: dot }} />{title}
            </button>)}
          </div>
          <div className={slotMode ? styles.slotInputs : undefined}>
            <input type="text" value={outfitNote} maxLength={200} disabled={busy} placeholder="옷 추가 요청 (예: 흰색 롱코트)" title="옷 추가 요청 (예: 흰색 롱코트에 베이지 터틀넥) · 200자까지" aria-label="의상 추가 요청"
              onChange={event => { setOutfitNote(event.target.value); invalidateResult(); }}
              style={{ marginTop: 0, width: "100%", boxSizing: "border-box", padding: "5px 8px", border: "1px solid #d8d3cc", borderRadius: 8, fontSize: 12 }} />
            {/* 2026-12-16 모델(얼굴·머리·포즈) 요청 칸. 착용컷에만 쓰이고, 기준을 누른 사진은 포즈 요청만 따른다. */}
            <input type="text" value={modelNote} maxLength={200} disabled={busy} placeholder="모델 요청 (예: 20대 초반, 단발머리)" title="모델 요청 (예: 20대 초반 한국 여성, 단발머리 · 정면, 손 내리고) · 200자까지" aria-label="모델 요청"
              onChange={event => { setModelNote(event.target.value); invalidateResult(); }}
              style={{ marginTop: 6, width: "100%", boxSizing: "border-box", padding: "5px 8px", border: "1px solid #d8d3cc", borderRadius: 8, fontSize: 12 }} />
          </div>
          <div className={slotMode ? styles.slotToggles : undefined}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12 }} title="착용컷에서 손가락 모양·팔 각도·시선·자세를 조금씩 바꿉니다. 상품은 그대로입니다. 제품컷에는 적용되지 않고, 모델 요청에 포즈를 적으면 그 요청을 따릅니다.">
              <input type="checkbox" checked={poseVary} disabled={busy} onChange={event => { setPoseVary(event.target.checked); invalidateResult(); }} />포즈 약간 바꾸기 · 착용컷만
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12 }} title="켜면 AI 결과 사진을 2880px 고화질로 만듭니다(1장 약 250원). 완성된 사진 카드의 '부분 잘라쓰기'로 클로즈업을 여러 장 잘라 쓸 수 있습니다. 끄면 원래 크기로 돌아갑니다.">
              <input type="checkbox" checked={hiRes} disabled={busy} onChange={event => setHiRes(event.target.checked)} />고화질 모드 · 2880px
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12 }} title="켜면 AI 결과 사진을 1536px 대신 1024px로 만듭니다. 1장 비용이 약 30% 줄고 사진이 조금 작아집니다. 이 컴퓨터에서 계속 기억합니다.">
              <input type="checkbox" checked={saveMode} disabled={busy} onChange={event => { const on = event.target.checked; setSaveMode(on); try { localStorage.setItem("noidb-ai-edit-save-mode", on ? "1" : "0"); } catch { /* 저장소 사용 불가 */ } }} />절약 모드 · 1024px
            </label>
            {(productAnchorId || unsortedAnchorId || slotAnchorSelected) && (
              <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12, opacity: color && color !== "original" ? 0.55 : 1 }} title={color && color !== "original" ? "같은 상품일 때 기준 사진의 상품 색·밝기에 맞춥니다. 제품 컬러를 '원본 유지'로 해야 적용됩니다(기준컬러·다른 색은 그 색 설정이 먼저입니다)." : "제품컷 '기준'으로 고른 사진이 같은 상품일 때만 켜세요. 켜면 기준 사진의 상품 색감(채도·밝기·금속 광택)에 맞춰 상품 색을 보정합니다. 모양·각도·확대·개수는 편집 사진 그대로입니다. 끄면 상품 색은 각 사진 그대로 고정합니다. 제품 컬러를 '원본 유지'로 둘 때만 적용됩니다."}>
                <input type="checkbox" checked={matchProductColor} disabled={busy || Boolean(color && color !== "original")} onChange={event => { setMatchProductColor(event.target.checked); invalidateResult(); }} />같은 상품 · 색·밝기도 맞춤
              </label>
            )}
          </div>
        </div>
      </article>}
      {!slotMode && !sourceOnly && <article>
        <div className={styles.stepHead}><span>3</span><h3>AI 사진편집</h3></div>
        <button type="button" className={styles.quickCreate} disabled={!originalSections.length || busy} onClick={() => void create()}>{busy ? `작업 중… (${Math.min(progress + 1, Math.max(runTotal, 1))}/${Math.max(runTotal, 1)})` : pendingCount > 0 && completedEdits > 0 ? `체크한 ${pendingCount}장 AI 편집` : "AI 편집 시작"}</button>
        {editing && <button type="button" className={`softPinkButton ${styles.stopButton}`} disabled={stopping} onClick={stopEditing}>{stopping ? "중단하는 중…" : "중단하기"}</button>}
        <button type="button" className={styles.splitButton} disabled={!cut || busy}
          title={cut ? "올린 상세페이지를 사진별로 나눕니다. 사진 바깥 흰 여백의 글자 줄은 잘라내고, 사진 위 글자는 그대로 둡니다." : "1단계에서 상세페이지를 먼저 올려주세요."}
          onClick={() => void confirmCutForSplit()}>{busy && cut ? "나누는 중…" : "상세페이지 분할"}</button>
        {/* 2026-11-30 사진이 있으면 안내문은 아래 "사진별 확인" 줄 한 곳에만 보인다(같은 글이 두 번 나오지 않게). 사진이 없을 때만 여기에 보인다. */}
        {message && originalSections.length === 0 && <p>{message}</p>}
      </article>}
    </div>
    {slotMode && slotButtons && <div className={styles.slotEditorButtons}>{slotButtons}
      {slotStatusOn && message && <span className="slotRunStatus" title={message} style={{ color: editing ? "#3f574b" : /문제|실패|오류|중단|못|없습니다|다시 누르/.test(message) ? "#b4554a" : "#5a544d" }}>
        {editing ? `AI 편집 중 · ${runTotal}장 중 ${Math.min(progress, runTotal)}장 완료${stopping ? " · 멈추는 중…" : ""}` : message}
      </span>}
      {editing && !stopping && <button type="button" className="slotRunStop" onClick={stopEditing} title="지금 기다리는 요청을 끊고 남은 사진은 보내지 않습니다(끝난 사진은 보관).">중단</button>}
    </div>}

    {pickingPool && (
      <div style={{ marginTop: 16, padding: 12, border: "1px solid #d8d3cc", borderRadius: 10, background: "#faf9f7" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>AI로 편집할 사진 고르기 · {pickedPool.length}장 선택</strong>
          <button type="button" className="green compactFieldButton" disabled={busy || !pickedPool.length}
            onClick={() => void startFromPhotos(poolImages.filter(image => pickedPool.includes(image.dataUrl)).map(image => ({ dataUrl: image.dataUrl, name: image.fileName })), `등록이미지 ${pickedPool.length}장`)}>
            {busy ? "가져오는 중…" : "선택한 사진으로 시작"}
          </button>
          <button type="button" className="secondaryButton compactFieldButton" onClick={() => { setPickingPool(false); setPickedPool([]); setPoolZoomIndex(null); }}>닫기</button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 8 }}>
          {poolImages.map((image, index) => {
            const picked = pickedPool.includes(image.dataUrl);
            const togglePick = () => setPickedPool(current => picked ? current.filter(url => url !== image.dataUrl) : [...current, image.dataUrl]);
            return <div key={`${image.fileName}-${index}`}
              style={{ position: "relative", border: picked ? "3px solid #60766a" : "1px solid #d8d3cc", borderRadius: 8, background: "#fff", overflow: "hidden" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img loading="lazy" decoding="async" src={image.dataUrl} alt={image.fileName} title="누르면 크게 봅니다" onClick={() => setPoolZoomIndex(index)}
                style={{ display: "block", width: "100%", aspectRatio: "1 / 1", objectFit: "contain", cursor: "zoom-in" }} />
              <button type="button" title={picked ? "선택 해제" : "이 사진 선택"} onClick={togglePick}
                style={{ position: "absolute", top: 4, left: 4, padding: 0, cursor: "pointer", background: picked ? "#60766a" : "rgba(255,255,255,0.92)", color: picked ? "#fff" : "#60766a", border: "2px solid #60766a", borderRadius: 999, minWidth: 24, height: 24, fontSize: 12, fontWeight: 800, display: "grid", placeItems: "center" }}>
                {picked ? pickedPool.indexOf(image.dataUrl) + 1 : ""}
              </button>
            </div>;
          })}
        </div>
      </div>
    )}

    {pickingPool && (() => {
      poolZoomCountRef.current = poolImages.length;
      if (poolZoomIndex === null) return null;
      const index = Math.min(poolZoomIndex, poolImages.length - 1);
      const image = poolImages[index];
      if (!image) return null;
      zoomCopySrcRef.current = image.dataUrl;
      const picked = pickedPool.includes(image.dataUrl);
      const navStyle = { width: 48, height: 48, borderRadius: 8, border: "none", background: "#f4f1ec", color: "#252525", fontSize: 18, cursor: "pointer", flex: "0 0 auto" } as const;
      return (
        <div role="dialog" aria-label="사진 크게 보기" onClick={() => setPoolZoomIndex(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(37,37,37,0.82)", display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: 16 }}>
          <button type="button" title="이전 사진" disabled={index === 0} style={{ ...navStyle, opacity: index === 0 ? 0.35 : 1 }} onClick={event => { event.stopPropagation(); setPoolZoomIndex(index - 1); }}>◀</button>
          <div onClick={event => event.stopPropagation()} style={{ display: "grid", gap: 8, justifyItems: "center", minWidth: 0 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img loading="lazy" decoding="async" src={image.dataUrl} alt={`사진 ${index + 1} 크게 보기`} style={{ maxWidth: "min(100%, calc(100vw - 160px))", maxHeight: "calc(100vh - 110px)", objectFit: "contain", borderRadius: 8, background: "#fff" }} />
            <div style={{ display: "flex", alignItems: "center", gap: 12, color: "#fff", fontSize: 14, fontWeight: 700 }}>
              <span>{index + 1} / {poolImages.length}</span>
              {zoomCopyMessage && <span role="status">{zoomCopyMessage}</span>}
              <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "6px 16px" }}
                onClick={() => setPickedPool(current => picked ? current.filter(url => url !== image.dataUrl) : [...current, image.dataUrl])}>{picked ? "선택 해제" : "이 사진 선택"}</button>
              <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "6px 16px" }} onClick={() => setPoolZoomIndex(null)}>닫기</button>
            </div>
          </div>
          <button type="button" title="다음 사진" disabled={index === poolImages.length - 1} style={{ ...navStyle, opacity: index === poolImages.length - 1 ? 0.35 : 1 }} onClick={event => { event.stopPropagation(); setPoolZoomIndex(index + 1); }}>▶</button>
        </div>
      );
    })()}

    {cut && (
      <div className="pageCutPanel" style={{ marginTop: 16 }}>
        <div className="pageCutSticky">
        <div className="detailActions">
          <button type="button" className={cut.mode === "top" ? "green" : "secondaryButton"} onClick={() => setCut(c => c && { ...c, mode: "top", holeStart: null })} style={{ padding: "9px 12px" }}>위쪽 자르기</button>
          <button type="button" className={cut.mode === "bottom" ? "green" : "secondaryButton"} onClick={() => setCut(c => c && { ...c, mode: "bottom", holeStart: null })} style={{ padding: "9px 12px" }}>아래쪽 자르기</button>
          <button type="button" className={cut.mode === "erase" ? "green" : "secondaryButton"} onClick={() => { setEraseBox(null); setCut(c => c && { ...c, mode: "erase", holeStart: null }); }} style={{ padding: "9px 12px" }} title="사진 속 작은 부분(예: 사진 사이의 + 기호)만 네모로 드래그해 주변 배경색으로 지웁니다.">부분 지우기</button>
          <button type="button" className={cut.mode === "hole" ? "green" : "secondaryButton"} onClick={() => setCut(c => c && { ...c, mode: "hole", holeStart: null })} style={{ padding: "9px 12px" }} title="지울 문구의 바로 위와 바로 아래를 클릭하면 그 사이가 빠지고, 사이트 기본 간격만 남습니다.">가운데 자르기</button>
          <button type="button" className="secondaryButton" disabled={busy} onClick={() => void confirmCutForSplit()} title="사진별로 나눠서 등록이미지에 추가하거나 AI로 새로 만들 때 씁니다.">사진분할</button>
          <button type="button" className="purpleButton" disabled={busy} onClick={() => void useCroppedAsDetailPage()} title="자른 상세페이지를 로고 없이 그대로 4번 상세페이지 칸에 넣습니다.">상세페이지 사용</button>
          <button type="button" className="lightGrayButton" disabled={busy} onClick={() => void useCroppedAsDetailPageAndSplit()} title="4번 상세페이지 칸에 넣고, 같은 사진을 사진별로 나눠 위쪽 등록이미지 목록에도 한 번에 올립니다.">{busy ? "처리 중…" : "상세페이지 사용 + 사진분할"}</button>
          <button type="button" className="secondaryButton" disabled={!cut.history.length && cut.holeStart === null} onClick={() => setCut(c => c && (c.holeStart !== null ? { ...c, holeStart: null } : c.history.length ? { ...c, ...c.history[c.history.length - 1], holeStart: null, history: c.history.slice(0, -1) } : c))}>되돌리기</button>
          <button type="button" className="secondaryButton" disabled={cut.top === 0 && cut.bottom === 1 && !cut.holes.length && cut.dataUrl === cut.origUrl} onClick={() => setCut(c => c && { ...c, dataUrl: c.origUrl, top: 0, bottom: 1, holes: [], holeStart: null, history: [...c.history, { top: c.top, bottom: c.bottom, holes: c.holes, dataUrl: c.dataUrl }] })}>초기화</button>
        </div>
        <p className="detailMessage">{cut.mode === "top" ? "사용할 부분이 시작되는 위치를 이미지에서 클릭하세요. 그 위쪽은 버려집니다. 클릭하면 바로 아래쪽 정하기로 넘어갑니다." : cut.mode === "bottom" ? "사용할 부분이 끝나는 위치를 이미지에서 클릭하세요. 그 아래쪽은 버려집니다." : cut.mode === "erase" ? "지울 부분(예: + 기호)을 마우스로 네모 모양으로 드래그하세요. 손을 떼면 주변 배경색으로 채워집니다. 잘못 지웠으면 되돌리기를 누르세요." : cut.holeStart === null ? "지울 문구의 바로 위를 클릭하세요." : "지울 문구의 바로 아래를 클릭하세요. 그 사이가 빠지고 사이트 기본 간격만 남습니다."}</p>
        </div>
        <div className="pageCutScroll">
          <div className="pageCutFrame" style={cut.mode === "erase" ? { touchAction: "none" } : undefined}
            onPointerDown={event => {
              if (cut.mode !== "erase" || busy) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
              event.currentTarget.setPointerCapture(event.pointerId);
              setEraseBox({ x0: x, y0: y, x1: x, y1: y });
            }}
            onPointerMove={event => {
              if (cut.mode !== "erase" || !eraseBox) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
              setEraseBox(b => b && { ...b, x1: x, y1: y });
            }}
            onPointerUp={() => {
              if (cut.mode !== "erase" || !eraseBox) return;
              const box = eraseBox;
              setEraseBox(null);
              if (Math.abs(box.x1 - box.x0) < 0.004 || Math.abs(box.y1 - box.y0) < 0.002) return;
              const before = cut.dataUrl;
              void eraseRegionDataUrl(before, box).then(next => {
                setCut(c => c && { ...c, dataUrl: next, history: [...c.history, { top: c.top, bottom: c.bottom, holes: c.holes, dataUrl: before }] });
                setMessage("선택한 부분을 지웠습니다. 마음에 안 들면 '되돌리기'를 누르세요.");
              }).catch(error => setMessage(error instanceof Error ? error.message : "부분 지우기에 실패했습니다."));
            }}
            onClick={event => {
            if (cut.mode === "erase") return;
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
            setCut(c => {
              if (!c) return c;
              const snapshot = { top: c.top, bottom: c.bottom, holes: c.holes };
              // 2026-11-03 가운데 잘라내기: 첫 클릭(위)·두 번째 클릭(아래) 사이를 뺀다. 순서가 바뀌어도 알아서 맞춘다.
              if (c.mode === "hole") {
                if (c.holeStart === null) return { ...c, holeStart: ratio };
                const from = Math.min(c.holeStart, ratio), to = Math.max(c.holeStart, ratio);
                if (to - from < 0.002) return { ...c, holeStart: null };
                return { ...c, holes: [...c.holes, { from, to }], holeStart: null, history: [...c.history, snapshot] };
              }
              // 2026-10-23 사용자 요청: 위쪽을 정하면 곧바로 아래쪽 모드로 넘어가 '아래쪽 자를 위치 정하기'를 따로 누르지 않아도 된다.
              return c.mode === "top"
                ? { ...c, top: Math.min(ratio, c.bottom - 0.01), mode: "bottom", history: [...c.history, snapshot] }
                : { ...c, bottom: Math.max(ratio, c.top + 0.01), history: [...c.history, snapshot] };
            });
          }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img loading="lazy" decoding="async" src={cut.dataUrl} alt="올린 상세페이지" draggable={false} />
            <div className="pageCutShade" style={{ top: 0, height: `${cut.top * 100}%` }} />
            <div className="pageCutShade" style={{ top: `${cut.bottom * 100}%`, bottom: 0 }} />
            {cut.holes.map((hole, index) => <div className="pageCutShade" key={index} style={{ top: `${hole.from * 100}%`, height: `${(hole.to - hole.from) * 100}%`, background: "rgba(225,29,72,.35)" }} />)}
            {eraseBox && <div style={{ position: "absolute", left: `${Math.min(eraseBox.x0, eraseBox.x1) * 100}%`, top: `${Math.min(eraseBox.y0, eraseBox.y1) * 100}%`, width: `${Math.abs(eraseBox.x1 - eraseBox.x0) * 100}%`, height: `${Math.abs(eraseBox.y1 - eraseBox.y0) * 100}%`, border: "2px dashed #e11d48", background: "rgba(225,29,72,.2)", pointerEvents: "none" }} />}
            {cut.holeStart !== null && <div className="pageCutLine" style={{ top: `${cut.holeStart * 100}%` }}>지울 구간 시작</div>}
            <div className="pageCutLine" style={{ top: `${cut.top * 100}%` }}>위쪽 자름선</div>
            <div className="pageCutLine" style={{ top: `${cut.bottom * 100}%` }}>아래쪽 자름선</div>
          </div>
        </div>
      </div>
    )}

    {!slotMode && !sourceOnly && (reviewHost ? createPortal(reviewBlock, reviewHost) : reviewBlock)}
    {slotMode && draftsHost && (drafts.length > 0 || kept.length > 0) && createPortal(slotDraftList, draftsHost)}
    {lightbox && <PhotoLightbox items={lightbox.items} start={lightbox.start} onClose={() => setLightbox(null)} />}
  </div>;
}
