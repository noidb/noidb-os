"use client";

import { createVariantSlotMemory, remapVariantSlots, resolveVariantKey, SINGLE_THUMB_KEY } from "@/lib/product-registration/variant-slots";
import { copyImageToClipboard, isCopyKey } from "@/lib/copy-image";
import DomeggookBulkPanel from "./DomeggookBulkPanel";
import { createPortal } from "react-dom";
import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AppNavigation from "./AppNavigation";
import {
  ensureReadWritePermission,
  loadDirectoryHandle,
  PRODUCT_DB_FOLDER_NAME,
  resolveProductDbRoot,
  saveDirectoryHandle,
  supportsDirectoryPicker,
} from "@/lib/product-db/idb";
import {
  buildAdditionalImagesCsv,
  collectProductImageFiles,
  collectProductDbFiles,
  syncProductDbToGoogleSheet,
  previewOverstockSheet,
  createLabelBlob,
} from "@/lib/product-db/files";
import { splitList, buildSkuRows, costWithVat, missingColorCodeMessage, missingColorCodes, parseNumber, setCustomColorCodes, stripWrappingQuotes } from "@/lib/excel/common";
import type { SkuRow } from "@/lib/excel/types";
import { assertProductDbFilesWritable, ensureProductFolderTree, rootFolderFileExists, writeCategoryFile, writeProductDbFiles, writeRootFolderFile } from "@/lib/product-db/fs";
import { dataUrlToBlob } from "@/lib/product-db/files";
import { AI_RESULTS_CHANGED_EVENT, aiModelKey, deleteAiResults, listAiResults, UNNAMED_AI_KEY, type AiResult } from "@/lib/image-generator/ai-results";
import { listenAiResultsFromOtherTabs } from "@/lib/image-generator/ai-results-tabs";
import { answerShoot3dAsk, type Shoot3dPhoto } from "@/lib/shoot3d-handoff";
import { productFillCrop } from "@/lib/thumbnail/product-crop";
import { addKeptPhoto, getKeptPhoto, listKeptPhotos } from "@/lib/image-generator/kept-photos";
import ProductPatchModal, { type PatchCandidate } from "./ProductPatchModal";
import ProductProtectionModal from "@/lib/image-generator/ProductProtectionModal";
import { runBundleRegistration, readRegisteredModels, clearRegisteredModel, syncRegisteredModels } from "@/lib/supplier/bundle-register";
import { clearGatherPending, gatherPendingOriginals, markGatherPending } from "@/lib/product-db/gather-pending";
import { deleteSaveJob, jobKey, listSaveJobs, putSaveJob, saveKeptAiPhotos, writeSheetAndFiles, type ProductSaveJob } from "@/lib/product-db/batch-queue";
import { backupModelFiles, diffModelFiles, DOMEGGOOK_SUBFOLDER_NAME, EDIT_SUBFOLDER_NAME, ensureDbModelDir, findDbModelDir, moveOriginals, prepareDomeggookRoot, recordedModelFolders, recordedOutsideFolders, domeThumbName, findEmptyModelFolders, makeDomeThumbBlob, removeEmptyModelFolders, type EmptyFolder, removeStaleDetailPieces, scanOriginals, splitDetailImage, writeModelFiles, type ModelDirResult } from "@/lib/product-db/domeggook-folder";
import { autoMinComplyPrice } from "@/lib/domeggook/min-price";
import { legacyModelSkuKey } from "@/lib/wms/sku-normalize";
import { buildProductDbZip } from "@/lib/product-db/zip";
import { compressImageDataUrl } from "@/lib/image/compress";
import { splitDetailPage, type QuickDetailSection } from "@/lib/image-generator/quick-detail";
import QuickDetailRemake, { ensureMinWidth, prependHeader } from "./QuickDetailRemake";
import { normalizeCoupangImage } from "@/lib/image/normalize-coupang";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { assertFolderExists, loadPreparedDetail, loadPreparedPhotos, recordedPhotoPaths, type PreparedDetail } from "@/lib/image-search/browser-folder";
import { brushToSourceFrac, canvasToSource, cropQuality, defaultFitAdjust, extendToSquareCanvas, fitToWhiteCanvas, drawSquareCrop, makePreviewSource, maxZoomForQuality, removeBlemishes, renderSquareCrop, sharpenAmount, sourceToCanvas, type BlemishStroke, type FitAdjust, type SquareCrop } from "@/lib/thumbnail/fit";
import { deleteDraftBackup, deleteAllDraftBackups, getDraftBackup, listDraftBackups, archiveQuotePrevious, deleteProductDraft, deleteQuoteSnapshots, getQuotePrevious, getQuoteSnapshot, getProductDraft, listProductDrafts, listQuotePreviousModels, saveProductDraft, saveQuoteSnapshot, getPhotoReturnDraft, savePhotoReturnDraft, type ProductDraftRecord } from "@/lib/drafts/idb";
import { DRIVE_DRAFT_FOLDER, rememberDraftDelete, syncDraftsWithDrive, uploadDraftToDrive } from "@/lib/drafts/drive";
import { mergeProductDrafts, readDraftResponse, type ListedProductDraft } from "@/lib/drafts/records";
import { ensureNoidbActionSession } from "@/lib/wms/noidb-action-session-client";
import { submitReview } from "@/lib/review/client";
import type { ReviewListItem } from "@/lib/review/types";
import { CategoryExtraFields, CategoryManager, ColorCodeFields, ColorFamilyFields, ManageLink, OptionListManager, OptionSelect, useProductOptions, useTemplateInfo } from "./ProductOptionsPanel";
import { BUILTIN_CATEGORIES, DEFAULT_GENDERS, DEFAULT_MATERIALS, DEFAULT_SUPPLIER, canonicalSupplierName, categoryLetter, categoryNames } from "@/lib/product-options/defaults";
import { PRODUCT_INFO_STORAGE_KEY, parseProductInfo, parseProductTitle } from "@/lib/product-info";
import { lowercaseUnits } from "@/lib/unit-case";
import { extractDimensionFromOcrText, findSizeLineIndex, orderStripsForOcr, parseDimensionLine, pickBestDimension, planOcrStrips, textLikeScore, withApproxPrefix, type DimensionParse } from "@/lib/dimension-ocr";
import type { ImageReplaceCandidate as SheetImageCandidate } from "@/lib/wms/sheet-image-replace";
import type { OptionListKey, ProductOptionsConfig } from "@/lib/product-options/types";
import { syncLatestQuoteTemplates } from "@/lib/product-options/latest-template";
import { ACTIVE_REGISTRATION_TAB_KEY, ADD_PHOTOS_CHANNEL, type AddPhotosAck, type AddPhotosRequest } from "@/lib/registration-photo-channel";
import { openProblemReport } from "./ProblemReportButton";

type Product = {
  supplier: string;
  category: string;
  gender: string;
  material: string;
  colors: string;
  sizes: string;
  modelNo: string;
  modelName?: string;
  warehouse: string;
  replacementSku: string;
  keyword: string;
  coupangTitle?: string;
  searchTags?: string;
  dimension: string;
  cost: string;
  price: string;
  /** 도매꾹용 저장 때 구글시트 재고과다 탭 '도매꾹 판매가'(AK열)에 넣는 값 */
  wholesalePrice?: string;
  /** 도매꾹용 저장 때 구글시트 재고과다 탭 '도매매 판매가'(AL열)에 넣는 값(숫자만) */
  domemaePrice?: string;
  /** 도매매 최저판매준수가격 직접 입력(숫자만). 비우면 도매매가×3(100원 올림) 자동 */
  minComplyPrice?: string;
  /** 카테고리 전용 쿠팡 양식 칸(칸 이름 → 이 상품만의 값) */
  extraFields?: Record<string, string>;
  /** 색상옵션 → 쿠팡 색상계열(상품마다 고친 값) */
  colorFamilies?: Record<string, string>;
  /** 2026-12-20 실제로 없는 옵션 조합("색상|사이즈"). 5번 칸·저장에서 뺀다. */
  excludedOptions?: string[];
};

type Analysis = {
  visualFeatures?: string[];
  engraving?: string;
  counterfeitRisk?: string;
  counterfeitReason?: string;
  confidence?: number;
};

// crop: 1번 카드에서 휠로 확대·끌어 옮긴 보기(zoom 1~8, x·y는 칸 한 변 대비 이동 비율). 이 보기 그대로 잘라 AI 분석에 보낸다.
type PhotoView = { zoom: number; x: number; y: number };
type ProductPhoto = { id: string; name: string; dataUrl: string; crop?: PhotoView };

// 2026-12-18 1번 카드 보기 → 원본 사진에서 잘라낼 정사각형(픽셀). 카드는 사진을 정사각형으로 꽉 채워(cover) 보여 준다.
function photoViewRect(view: PhotoView, w: number, h: number) {
  const m = Math.min(w, h);
  const side = m / view.zoom;
  const cx = Math.max(side / 2, Math.min(w - side / 2, w / 2 - (view.x * m) / view.zoom));
  const cy = Math.max(side / 2, Math.min(h - side / 2, h / 2 - (view.y * m) / view.zoom));
  return { sx: cx - side / 2, sy: cy - side / 2, side };
}
function clampPhotoView(view: PhotoView, w: number, h: number): PhotoView {
  const zoom = Math.max(1, Math.min(8, view.zoom));
  // 카드는 가운데 정사각형만 보여 주므로 그 안에서만 옮길 수 있다(바깥 빈칸이 보이지 않게).
  void w; void h;
  const limit = (zoom - 1) / 2;
  return { zoom, x: Math.max(-limit, Math.min(limit, view.x)), y: Math.max(-limit, Math.min(limit, view.y)) };
}
function isDefaultPhotoView(view?: PhotoView) {
  return !view || (view.zoom <= 1.001 && Math.abs(view.x) < 0.001 && Math.abs(view.y) < 0.001);
}
/** AI 분석·검색어 분석에 보낼 사진: 카드에서 확대·이동했으면 보이는 부분만 잘라서, 아니면 원본 전체. */
async function analysisPhotoDataUrl(photo: ProductPhoto): Promise<string> {
  if (isDefaultPhotoView(photo.crop)) return photo.dataUrl;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = photo.dataUrl;
    });
    const w = img.naturalWidth, h = img.naturalHeight;
    const { sx, sy, side } = photoViewRect(clampPhotoView(photo.crop!, w, h), w, h);
    const out = Math.max(1, Math.round(Math.min(1600, side)));
    const canvas = document.createElement("canvas");
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext("2d");
    if (!ctx) return photo.dataUrl;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
    return canvas.toDataURL("image/jpeg", 0.92);
  } catch {
    return photo.dataUrl;
  }
}
// originDataUrl: 위 이미지 목록에서 칸으로 끌어올 때의 "목록 모양" 그대로의 사진. 삭제하면 편집본이 아니라 이걸로 목록에 돌아간다.
// kind: AI 사진편집에서 확인한 제품컷·착용컷 구분(빈 칸 자동 채우기에 쓴다).
type SlotImage = { prePatch?: string; aiResult?: { dataUrl: string; source?: string; crop?: SquareCrop; preEnhance?: string; originDataUrl?: string; ai?: boolean }; beforeAi?: string; beforeAiCrop?: SquareCrop; preEnhance?: string; review?: string; ai?: boolean; keepDup?: boolean; aiAuto?: string; dataUrl: string; fileName: string; source?: string; crop?: SquareCrop; locked?: boolean; originDataUrl?: string; kind?: "product" | "wear"; preEraseSource?: string };
// preEraseSource: 잡티 지우기를 처음 하기 직전의 원본 사진. 크게 보기(전/후)의 '보정 전'에 쓴다. 다른 사진으로 바꾸면 사라진다(임시저장에는 함께 저장).

// 2026-11-10 칸 → 칸 복사. 칸 위에서 Ctrl+C 하면 그 칸 사진을(원본·확대 위치까지) 이 앱 안에 담아 두고,
// 시스템 클립보드에는 확인용 표시 글자만 넣는다. 다른 칸에서 Ctrl+V 하면 복사본이 들어간다.
// 그 뒤에 화면 캡처 등 다른 이미지를 복사하면 표시 글자가 사라지므로, 평소 붙여넣기는 그대로 동작한다.
/**
 * 2026-11-11 썸네일 칸: 원본을 그대로 보관하고, 가운데 정사각형(여백 없이 꽉 차게) 위치만 정해 둔다.
 * 예전에는 칸에 넣는 순간 1000×1000으로 줄인 복사본만 남겨, 확대하면 줄인 사진을 늘려 흐려졌다.
 * 저장 파일(dataUrl)만 원본에서 잘라 1000×1000으로 만든다.
 */
async function coverSquareSlot(slot: SlotImage): Promise<SlotImage> {
  if (slot.crop) return slot;
  const source = slot.source || slot.dataUrl;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("이미지를 읽지 못했습니다."));
    image.src = source;
  });
  const w = img.naturalWidth, h = img.naturalHeight;
  if (w === 1000 && h === 1000) return { ...slot, source };
  const crop: SquareCrop = { zoom: Math.max(w, h) / Math.max(1, Math.min(w, h)), x: 0, y: 0 };
  return { ...slot, dataUrl: await renderSquareCrop(source, crop), source, crop };
}

const SLOT_CLIP_MARK = "noidb-slot-copy:";
let slotClipboard: { id: string; slot: SlotImage } | null = null;
let slotCopyCounter = 0;
function setSlotClipboard(slot: SlotImage) {
  slotClipboard = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, slot };
  return slotClipboard.id;
}
/** 복사본: 원본(source)과 확대·위치는 그대로 가져가고, 칸마다 따로 조절할 수 있게 잠금은 푼다. */
function makeSlotCopy(slot: SlotImage): SlotImage {
  const base = slot.fileName.replace(/\.[^.]+$/, "").replace(/_복사\d+$/, "");
  return { ...slot, fileName: `${base}_복사${++slotCopyCounter}.jpg`, locked: false };
}
type VariantOption = SkuRow & { key: string; label: string };
type DetailImage = { id: string; name: string; dataUrl: string; zoom?: number; focusX?: number; focusY?: number; frameHeight?: number; caption?: string };
type CustomSlot = { id: string; type: "all" | "detail" | "wear"; slot: SlotImage | null };
type QuoteQueueRecord = { model: string; gender: string; category: string; skuCount: number; savedAt: number | string; payload: any };
/** 2026-10-27 카테고리 목록·모델명 글자는 사용자가 화면에서 관리한다(목록 관리). 마지막으로 받은 설정을 여기 둔다. */
let productOptionsSnapshot: ProductOptionsConfig | null = null;

const BASE_CATEGORY_WORDS = ["반지", "귀걸이", "목걸이", "팔찌", "발찌", "피어싱", "브로치", "세트"];
function isCategoryWord(token: string) {
  return BASE_CATEGORY_WORDS.includes(token) || categoryNames(productOptionsSnapshot).includes(token);
}
const GENDER_WORDS = new Set(["여성", "남성", "남녀공용", "여성용", "남성용"]);
const FEMALE_RING_SIZES = "9호,11호,14호,17호,20호";
const MALE_RING_SIZES = "20호,22호,25호";
const UNISEX_RING_SIZES = "9호,11호,14호,17호,20호,22호,25호";
const MAX_PHOTOS = 20;
/** 쿠팡 추가이미지는 최대 9장(고정 01~04 + 사용자 추가 05~09). 그 뒤 추가 칸은 상세페이지 전용이라 파일로 저장하지 않는다. */
const MAX_FILE_CUSTOM_SLOTS = 5;
const ACCEPTED = ["image/jpeg", "image/jpg", "image/png"];
const DEFAULT_DETAIL_HEADER = "/노이드비-상단이미지.jpg";
const DRAFT_STORAGE_KEY = "noidb-product-draft";
/** 제품사진선택으로 나갈 때 작업 중이던 모델명. 돌아오면 따로 보관해 둔 화면(임시저장 목록에는 없음)을 다시 연다. */
// 2026-11-04 '등록 준비'가 새 탭으로 열리므로 탭끼리 공유되는 localStorage에 {model, at}로 남긴다(6시간 안에서만 이어 열기).
const PHOTO_SELECT_RETURN_KEY = "noidb-photo-select-return";
const PHOTO_SELECT_RETURN_MAX_MS = 6 * 60 * 60 * 1000;
/** 모델명을 정하기 전에 제품사진선택으로 갔을 때 작업을 보관하는 표시. */
const PHOTO_RETURN_NO_MODEL = "(모델명 없음)";
function readPhotoSelectReturn(): string {
  try {
    const raw = localStorage.getItem(PHOTO_SELECT_RETURN_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { model?: string; at?: number };
    if (!parsed?.model || !parsed.at || Date.now() - parsed.at > PHOTO_SELECT_RETURN_MAX_MS) { localStorage.removeItem(PHOTO_SELECT_RETURN_KEY); return ""; }
    return parsed.model;
  } catch { return ""; }
}
const PRODUCT_DB_PATH_KEY = "noidb-product-db-path";
const NO_EXTENSION_MESSAGE = "이 컴퓨터 크롬에서는 자동 입력 확장이 응답하지 않아 쿠팡에 아무것도 올리지 않았습니다. 확장이 있는 회사 PC에서 '대기목록 불러오기' → '쿠팡에 자동 입력'을 눌러 주세요(집에서는 크롬 원격 데스크톱으로 접속).";
// 2026-12-17 연결한 폴더 이름이 '상품등록자동저장'이면 경로를 직접 입력하지 않아도 이 기본 경로를 쓴다(틀리면 확장이 알려 주고 그때만 입력).
const DEFAULT_PRODUCT_DB_PATH = "G:\\내 드라이브\\전체제품사진\\상품등록자동저장";
// 2026-12-17 자동 임시저장: 마지막으로 작업하던 모델명(새로고침하면 이어서 연다. '전체 초기화'를 누르면 지움).
const LAST_OPEN_MODEL_KEY = "noidb-last-open-model";
const LAURA_DRAFT_STORAGE_KEY = "laura-product-draft";
const LEGACY_DRAFT_STORAGE_KEY = ["noi", "db-product-draft"].join("");
const DEFAULT_LABEL_YEAR_MONTH = (() => {
  const now = new Date();
  return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}`;
})();
const DEFAULT_SUPPLIERS = [
  "비에이블리", "JK인터내셔널", "닝구네", "단종", "모건쥬얼리", "블루",
  "샬롬", "세븐", "스콜피온", "실버데이", "아트피어싱", "자체제작", "제작", "쥬얼리김",
  "창성", "캐럿", "케이원", "태양사", "팝비즈도매", "피어싱도매닷컴", "한나도매", "현", "기타",
];

function normalizeSupplierName(value: string) {
  let supplier = String(value || "").trim();
  supplier = supplier.replace(/\s*\((?:여성|남성|여자|남자|남녀공용)\)\s*$/u, "").trim();
  if (!supplier || /^(?:부산|여성 거래처|남성 거래처|공용 거래처|공용거래처)$/u.test(supplier)) return DEFAULT_SUPPLIER;
  return canonicalSupplierName(supplier);
}

function mergeSupplierOptions(values: string[]) {
  const unique = [...new Set(values.map(normalizeSupplierName).filter(Boolean))];
  return [
    DEFAULT_SUPPLIER,
    ...unique.filter(value => value !== DEFAULT_SUPPLIER && value !== "기타").sort((a, b) => a.localeCompare(b, "ko")),
    ...(unique.includes("기타") ? ["기타"] : []),
  ];
}

/**
 * 견적서(쿠팡 등록 엑셀) 요청. 쿠팡 필수 칸이 비어 있으면 어느 칸인지 보여주고,
 * 그래도 만들겠다고 하면 비운 채로 만든다(2026-10-27).
 */
let quoteTemplateNote = "";
/** 최신견적서 폴더에서 새 양식을 적용했으면 그 안내를 완료 문구 앞에 붙인다(2026-12-17). */
function withQuoteTemplateNote(text: string) {
  return quoteTemplateNote ? `${quoteTemplateNote} · ${text}` : text;
}

async function requestQuote(body: Record<string, unknown>): Promise<Response> {
  // 2026-12-17: 견적서를 만들기 전에 상품등록자동저장\최신견적서 폴더의 새 쿠팡 양식을 자동 적용한다.
  const payloads = Array.isArray(body.payloads) ? body.payloads as { product?: { category?: string } }[] : [];
  const categories = [...payloads.map(item => item?.product?.category || ""), (body.product as { category?: string } | undefined)?.category || ""];
  quoteTemplateNote = await syncLatestQuoteTemplates(categories).catch(() => "");
  const send = (extra: Record<string, unknown> = {}) => fetch("/api/export-quote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, ...extra }),
  });
  const response = await send();
  if (response.status !== 422) return response;
  const data = await response.clone().json().catch(() => ({}));
  const missing: string[] = Array.isArray(data.missingRequired) ? data.missingRequired : [];
  if (!missing.length) return response;
  const ok = window.confirm(`쿠팡 필수 칸이 비어 있습니다.\n\n- ${missing.join("\n- ")}\n\n기본정보의 '카테고리 전용 칸'이나 카테고리 기본값에서 채울 수 있습니다.\n비운 채로 엑셀을 만들까요? (쿠팡에서 반려될 수 있습니다)`);
  if (!ok) throw new Error(`필수 칸을 채운 뒤 다시 눌러주세요: ${missing.join(", ")}`);
  return send({ allowMissingRequired: true });
}

function openExternalUrl(url: string) {
  const standalone = window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
  if (standalone) {
    window.location.assign(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

const DEFAULT_WHOLESALE_PRICE = "5:3500, 50:3000, 100:2500";
const DEFAULT_DOMEMAE_PRICE = "4000";
/** 도매매 판매가 → 도매꾹 판매가(5개 -500, 50개 -1000, 100개 -1500). 1,500원 이하이면 빈 값 */
function wholesaleFromDomemae(domemae: string): string {
  const base = Number(String(domemae ?? "").replace(/[^\d]/g, ""));
  if (!Number.isFinite(base) || base <= 1500) return "";
  return `5:${base - 500}, 50:${base - 1000}, 100:${base - 1500}`;
}

/** 색상 입력 전 '썸네일' 한 칸의 키(옵션 칸 키는 JSON 배열이라 겹치지 않는다) */

const DEFAULT_PRODUCT: Product = {
  supplier: DEFAULT_SUPPLIER,
  category: "반지",
  gender: "여성",
  material: "써지컬스틸",
  // 2026-12-14 사용자 요청: 처음·초기화 때 색상은 비워 둔다(옵션 썸네일 칸 15개 대신 '썸네일' 한 칸만). 색상을 입력하면 옵션 칸이 생긴다.
  colors: "",
  sizes: "9호,11호,14호,17호,20호",
  // 2026-12-29 사용자 요청: 번호를 정하기 전에는 모델명을 비워 둔다(예전에는 "1"이라 wr0001이 저절로 들어갔음). 번호를 넣으면 자동으로 만들어진다.
  modelNo: "",
  warehouse: "",
  replacementSku: "",
  keyword: "체인패턴 볼드",
  coupangTitle: "",
  searchTags: "",
  dimension: "",
  cost: "2090", // 부가세포함 (부가세 미포함 1,900원)
  price: "14900",
  wholesalePrice: DEFAULT_WHOLESALE_PRICE,
  domemaePrice: DEFAULT_DOMEMAE_PRICE,
};

function defaultRingSizes(gender: string) {
  if (gender === "남성") return MALE_RING_SIZES;
  if (gender === "여성") return FEMALE_RING_SIZES;
  return UNISEX_RING_SIZES;
}

function defaultSizes(gender: string, category: string) {
  if (category === "반지") return defaultRingSizes(gender);
  // 목걸이는 쿠팡에서 사이즈 필수 → 성별과 관계없이 FREE로 시작한다(길이는 치수 칸에 적는다).
  if (category === "목걸이") return "FREE";
  if (gender === "여성" && category === "발찌") return "약 20~26cm";
  if (gender === "여성" && category === "팔찌") return "약 16~21cm";
  if (gender === "남성" && category === "팔찌") return "약 22cm";
  return "";
}

function defaultDimension(category: string) {
  if (category === "피어싱") return "바길이 6바, 바두께 1.2cm, 총길이 5cm";
  if (category === "귀걸이") return "링너비 0.5cm, 링지름 1.3cm";
  return "";
}

// 2026-12-22 사용자가 직접 입력했거나 이미 채워진 값(기본값이 아닌 값)이면 true → 자동 채우기가 덮어쓰지 않는다.
function keepTyped(current: string | undefined, defaultValue: string) {
  const value = (current || "").trim();
  return !!value && value !== (defaultValue || "").trim();
}

function buildAutoModel(product: Pick<Product, "category" | "gender" | "modelNo">) {
  const no = product.modelNo.replace(/\D/g, "").padStart(4, "0");
  if (!product.modelNo) return "";
  const letter = categoryLetter(productOptionsSnapshot, product.category);
  const genderPrefix = product.gender === "남성" ? "m" : product.gender === "남녀공용" ? "u" : "w";
  return `${genderPrefix}${letter}${no}`;
}

function normalizeKeyword(value: string, product: Product) {
  const banned = new Set([
    product.category, product.gender, product.material,
    "여성용", "남성용", "남녀공용", "주얼리", "쥬얼리",
    ...BASE_CATEGORY_WORDS, ...categoryNames(productOptionsSnapshot),
  ]);
  return [...new Set(
    value.replace(/[,.，、/|+()[\]{}:;·_-]+/g, " ").split(/\s+/)
      .map(v => v.trim()).filter(Boolean).filter(v => !banned.has(v))
  )].join(" ");
}

function normalizeCompare(value: string) {
  return value.toLowerCase().replace(/\s/g, "");
}

function buildProductTitle(product: Product, cleanedKeyword: string) {
  const material = product.material.trim();
  const gender = product.gender.trim();
  const category = product.category.trim();
  const seen = new Set<string>();
  const parts: string[] = [];
  const addPart = (word: string) => {
    const t = word.trim();
    if (!t) return;
    const key = normalizeCompare(t);
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(t);
  };
  addPart(material);
  for (const token of cleanedKeyword.replace(/[,.，、/|+()[\]{}:;·_\-]+/g, " ").split(/\s+/).map(v => v.trim()).filter(Boolean)) {
    if (token === material || token === gender || token === category || GENDER_WORDS.has(token) || isCategoryWord(token)) continue;
    if (!token || isCategoryWord(token)) continue;
    addPart(token);
  }
  addPart(gender);
  addPart(category);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function isAccepted(file: File) {
  return ACCEPTED.includes(file.type) || /\.(jpe?g|png)$/i.test(file.name);
}

// 치수 자동입력 속도(2026-12-14): 글자인식 일꾼(워커)을 누를 때마다 새로 만들지 않고 잠시 보관해 다시 쓴다.
// 5분 동안 안 쓰면 정리해 메모리를 돌려준다. 버튼에 마우스를 올리면 미리 준비해 둔다.
type DimensionOcrWorker = Awaited<ReturnType<typeof import("tesseract.js")["createWorker"]>>;
let dimensionOcrPages: Promise<DimensionOcrWorker[]> | null = null;
let dimensionOcrNumber: Promise<DimensionOcrWorker> | null = null;
let dimensionOcrReleaseTimer: ReturnType<typeof setTimeout> | null = null;
function holdDimensionOcrWorkers() {
  if (dimensionOcrReleaseTimer) clearTimeout(dimensionOcrReleaseTimer);
  dimensionOcrReleaseTimer = null;
}
function releaseDimensionOcrWorkersLater() {
  holdDimensionOcrWorkers();
  dimensionOcrReleaseTimer = setTimeout(() => {
    const pages = dimensionOcrPages, number = dimensionOcrNumber;
    dimensionOcrPages = null;
    dimensionOcrNumber = null;
    void pages?.then(list => list.forEach(worker => void worker.terminate())).catch(() => undefined);
    void number?.then(worker => worker.terminate()).catch(() => undefined);
  }, 5 * 60 * 1000);
}
function getDimensionPageWorkers() {
  if (!dimensionOcrPages) {
    // 컴퓨터 코어가 넉넉하면 2개를 동시에 돌린다(구역 두 개를 같이 읽음).
    const count = typeof navigator !== "undefined" && (navigator.hardwareConcurrency || 2) >= 4 ? 2 : 1;
    dimensionOcrPages = import("tesseract.js").then(({ createWorker }) => Promise.all(Array.from({ length: count }, () => createWorker("kor+eng", 1))));
    dimensionOcrPages.catch(() => { dimensionOcrPages = null; });
  }
  return dimensionOcrPages;
}
function getDimensionNumberWorker() {
  if (!dimensionOcrNumber) {
    dimensionOcrNumber = import("tesseract.js").then(async ({ createWorker, PSM }) => {
      const worker = await createWorker("eng", 1);
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_WORD, tessedit_char_whitelist: "0123456789.cm~x-," });
      return worker;
    });
    dimensionOcrNumber.catch(() => { dimensionOcrNumber = null; });
  }
  return dimensionOcrNumber;
}
function prewarmDimensionOcr() {
  void getDimensionPageWorkers().then(() => { if (!dimensionOcrReleaseTimer) releaseDimensionOcrWorkersLater(); }).catch(() => undefined);
}
/** 상세페이지 한 구역을 OCR용 그림으로 자르고(원래 크기), 읽는 순서를 정할 점수도 계산한다. */
function cutOcrStrip(image: HTMLImageElement, y: number, h: number) {
  const width = image.naturalWidth;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, h);
  ctx.drawImage(image, 0, y, width, h, 0, 0, width, h);
  const sw = Math.min(215, width);
  const sh = Math.max(1, Math.round(h * sw / width));
  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext("2d", { willReadFrequently: true });
  let score = 0;
  if (sctx) {
    sctx.drawImage(canvas, 0, 0, sw, sh);
    score = textLikeScore(sctx.getImageData(0, 0, sw, sh).data, sw, sh);
  }
  return { canvas, score };
}

// 치수 자동입력: 상세페이지에서 사이즈 줄(또는 숫자 한 칸)만 잘라 크게 키운다(작은 글씨 오인식 방지).
type OcrBox = { x0: number; y0: number; x1: number; y1: number };
function loadOcrImage(src: string) {
  return new Promise<HTMLImageElement | null>(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function cropForOcr(image: HTMLImageElement | HTMLCanvasElement, box: OcrBox, scale: number, padX: number, padY: number, margin = 20) {
  const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
  const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  const x0 = Math.max(0, box.x0 - padX);
  const y0 = Math.max(0, box.y0 - padY);
  const x1 = Math.min(width, box.x1 + padX);
  const y1 = Math.min(height, box.y1 + padY);
  if (x1 <= x0 || y1 <= y0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((x1 - x0) * scale) + margin * 2;
  canvas.height = Math.round((y1 - y0) * scale) + margin * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.filter = "grayscale(1)";
  ctx.drawImage(image, x0, y0, x1 - x0, y1 - y0, margin, margin, canvas.width - margin * 2, canvas.height - margin * 2);
  return canvas;
}

// 2026-12-20 크롬 메모리 부족 대책: 사진 칸에 넣는 사진은 긴 변 3000px 이하로 줄여서 읽는다(최종 사진은 1000~1600px라 화질 차이 없음).
async function readPhotoFile(file: File): Promise<string> {
  const MAX_SIDE = 3000;
  try {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1_500_000) return await readFile(file);
    const bitmap = await createImageBitmap(file);
    const long = Math.max(bitmap.width, bitmap.height);
    if (long <= MAX_SIDE) { bitmap.close(); return await readFile(file); }
    const scale = MAX_SIDE / long;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) { bitmap.close(); return await readFile(file); }
    const png = file.type === "image/png";
    if (!png) { ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const out = canvas.toDataURL(png ? "image/png" : "image/jpeg", 0.92);
    canvas.width = 0; canvas.height = 0;
    return out;
  } catch { return await readFile(file); }
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** 임시저장 목록 한 줄에 보여 줄 사진·상품명. 썸네일로 넣은 사진 → 1번 분석용 제품사진 → 다른 칸 사진 순서로 고른다. */
function draftPreview(record: ProductDraftRecord): { image: string; title: string } {
  const data = (record.data || {}) as any;
  const firstUrl = (value: unknown): string => {
    const item = value as { dataUrl?: unknown } | null | undefined;
    return item && typeof item.dataUrl === "string" ? item.dataUrl : "";
  };
  const fromMap = (map: unknown) => Object.values((map && typeof map === "object" ? map : {}) as Record<string, unknown>).map(firstUrl).find(Boolean) || "";
  const image = fromMap(data.variantThumbs) || fromMap(data.optionThumbs)
    || (Array.isArray(data.photos) ? data.photos.map(firstUrl).find(Boolean) : "") || ""
    || firstUrl(data.mainWear) || firstUrl(data.allOptions) || firstUrl(data.detailCut) || firstUrl(data.wear01) || firstUrl(data.wear02)
    || (Array.isArray(data.uploadPool) ? data.uploadPool.map(firstUrl).find(Boolean) : "") || "";
  return { image, title: typeof data.title === "string" ? data.title.trim() : "" };
}

function slimDraft(record: ProductDraftRecord): ProductDraftRecord {
  if (!record?.data || (record.data as any).cloudOnly || (record.data as any).__slim) return record;
  const info = draftPreview(record);
  return { model: record.model, savedAt: record.savedAt, data: { title: info.title, photos: info.image ? [{ id: "preview", name: "preview", dataUrl: info.image }] : [], __slim: true, __savedBy: (record.data as any).__savedBy } as any };
}
function slimDraftList(list: ListedProductDraft[]): ListedProductDraft[] {
  return list.map(item => ({ ...slimDraft(item), ...(item.localCopy ? { localCopy: slimDraft(item.localCopy) } : {}) }));
}

/** 2026-12-17 대기목록(저장 당시)의 값과 지금 값을 비교해 달라진 항목을 '이름: 전 → 후' 줄로 돌려준다. 사진은 대기목록에 없어 비교하지 않는다. */
const QUOTE_DIFF_PRODUCT_FIELDS: [string, string][] = [
  ["거래처", "supplier"], ["성별", "gender"], ["카테고리", "category"], ["소재", "material"], ["색상", "colors"], ["사이즈", "sizes"],
  ["키워드", "keyword"], ["검색태그(상품)", "searchTags"], ["치수", "dimension"], ["원가", "cost"], ["판매가", "price"],
  ["도매꾹 도매가", "wholesalePrice"], ["도매매가", "domemaePrice"],
];
function diffQuotePayload(saved: any, current: { title?: unknown; tags?: unknown; product?: any }): string[] {
  const norm = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
  const cut = (value: string) => (value.length > 50 ? `${value.slice(0, 50)}…` : value || "(비어 있음)");
  const lines: string[] = [];
  const check = (label: string, before: unknown, after: unknown) => {
    const a = norm(before), b = norm(after);
    if (a !== b) lines.push(`${label}: "${cut(a)}" → "${cut(b)}"`);
  };
  check("상품명", saved?.title, current.title);
  check("검색태그", saved?.tags, current.tags);
  for (const [label, key] of QUOTE_DIFF_PRODUCT_FIELDS) check(label, saved?.product?.[key], current.product?.[key]);
  return lines;
}

async function postGoogleSheet(body: unknown, signal?: AbortSignal): Promise<Response> {
  if (!await ensureNoidbActionSession()) throw new Error("관리자 잠금 해제를 취소했습니다.");
  return fetch("/api/google-sheet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function imageUrlToDataUrl(url: string): Promise<string> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`대표이미지 조회 실패 (${response.status})`);
  const blob = await response.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("대표이미지 변환 실패"));
    reader.readAsDataURL(blob);
  });
}

/** 2026-12-21 시트 줄(제품DB·재고과다·옛 SKU 탭)에서 카테고리·성별·소재·모델명을 뽑는다. 카테고리는 '여성모자'처럼 성별이 붙어 있으면 떼고, 못 맞추면 상품명 끝 글자로 찾는다. */
function sheetIdentityFields(row: any, model: string): Partial<Product> {
  const config = productOptionsSnapshot;
  const categories = categoryNames(config);
  const genders = config?.genders || DEFAULT_GENDERS;
  const rawGender = String(row.gender || "") === "공용" ? "남녀공용" : String(row.gender || "");
  const rawCategory = String(row.category || "").trim();
  const stripped = rawCategory.replace(/^(여성|남성|남녀공용|공용)/, "").trim();
  const parsed = parseProductTitle(String(row.productName || "").split(",")[0].trim(), { genders, materials: config?.materials || DEFAULT_MATERIALS, categories });
  const category = categories.find(name => name === rawCategory) || categories.find(name => name === stripped) || parsed.category || stripped;
  const out: Partial<Product> = { modelName: model, modelNo: model.match(/\d+/)?.[0] || "" };
  if (category) out.category = category;
  const gender = rawGender || parsed.gender || "";
  if (gender) out.gender = gender;
  if (parsed.material) out.material = parsed.material;
  return out;
}

export default function Home() {
  const [product, setProduct] = useState<Product>({ ...DEFAULT_PRODUCT });
  // 신상품 등록용 보조 입력: 부가세 미포함 단가를 넣으면 원가(부가세포함)가 자동으로 채워진다. 저장되는 값은 원가(부가세포함) 하나뿐.
  const [costExVatInput, setCostExVatInput] = useState("");
  // 쿠팡 공급가 = 쿠팡 판매가×0.58(반올림, 구글시트 공급가 수식과 동일), 마진 = 공급가 − 원가(부가세포함)
  const couponSupply = parseNumber(product.price) > 0 ? Math.round(parseNumber(product.price) * 0.58) : null;
  const couponMargin = couponSupply !== null && parseNumber(product.cost) > 0 ? couponSupply - parseNumber(product.cost) : null;
  const [supplierOptions, setSupplierOptions] = useState<string[]>(DEFAULT_SUPPLIERS);
  const productOptions = useProductOptions();
  productOptionsSnapshot = productOptions.config;
  const [manageList, setManageList] = useState<OptionListKey | null>(null);
  const [categoryManagerFor, setCategoryManagerFor] = useState<string | null>(null);

  const [photos, setPhotos] = useState<ProductPhoto[]>([]);
  const [photoMessage, setPhotoMessage] = useState("");
  const [draggingPhotos, setDraggingPhotos] = useState(false);
  const photoAreaRef = useRef<HTMLElement | null>(null);
  const photoAreaHovered = useRef(false);
  const photoAreaArmed = useRef(false);
  const [dragPhotoIndex, setDragPhotoIndex] = useState<number | null>(null);

  const [analysis, setAnalysis] = useState<Analysis>({});
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const sizesUserEditedRef = useRef(false);
  // 시트(DB) 값으로 채운 모델은 사진분석이 카테고리·치수·사이즈·소재·모델명을 덮지 않는다.
  const sheetFilledRef = useRef(false);

  const [mainWear, setMainWear] = useState<SlotImage | null>(null);
  const [allOptions, setAllOptions] = useState<SlotImage | null>(null);
  const [optionThumbs, setOptionThumbs] = useState<Record<string, SlotImage | null>>({});
  const [variantThumbs, setVariantThumbs] = useState<Record<string, SlotImage | null>>({});
  const variantSlotMemory = useRef(createVariantSlotMemory<SlotImage>());
  /** 도매꾹 썸네일로 지정한 옵션 칸(variant.key). 한 장만, 다시 누르면 해제. */
  const [domeThumbKey, setDomeThumbKey] = useState<string | null>(null);
  const [sheetImagePick, setSheetImagePick] = useState<{ candidates: SheetImageCandidate[]; selected: number[]; notFound: string[] } | null>(null);
  const [domeQuickMessage, setDomeQuickMessage] = useState("");
  const [domeQuickBusy, setDomeQuickBusy] = useState(false);
  const variantUploadRevision = useRef<Record<string, number>>({});
  const [extra01, setExtra01] = useState<SlotImage | null>(null);
  const [extra02, setExtra02] = useState<SlotImage | null>(null);
  const [extra03, setExtra03] = useState<SlotImage | null>(null);
  const [detailCut, setDetailCut] = useState<SlotImage | null>(null);
  const [wear01, setWear01] = useState<SlotImage | null>(null);
  const [wear02, setWear02] = useState<SlotImage | null>(null);
  const [customSlots, setCustomSlots] = useState<CustomSlot[]>([]);
  const [includeAllOptionsInDetail] = useState(true);
  const [adjustKey, setAdjustKey] = useState("");
  const [adjust, setAdjust] = useState<FitAdjust>(defaultFitAdjust());
  const [adjustPreview, setAdjustPreview] = useState("");
  const [adjustResult, setAdjustResult] = useState("");
  const [lightbox, setLightbox] = useState("");
  const [lightboxInfo, setLightboxInfo] = useState("");
  const [lightboxCaption, setLightboxCaption] = useState("");
  // 2026-11-11 사진 목록에서 연 확대 보기는 ◀ ▶(키보드 ← →)로 다음 사진을 본다.
  const [lightboxList, setLightboxList] = useState<string[]>([]);
  const closeLightbox = () => { setLightbox(""); setLightboxInfo(""); setLightboxCaption(""); setLightboxList([]); };
  const lightboxIndex = lightbox ? lightboxList.indexOf(lightbox) : -1;
  const lightboxStep = (direction: number) => {
    if (lightboxIndex < 0 || lightboxList.length < 2) return;
    setLightboxInfo("");
    setLightbox(lightboxList[(lightboxIndex + direction + lightboxList.length) % lightboxList.length]);
  };
  const lightboxStepRef = useRef(lightboxStep);
  lightboxStepRef.current = lightboxStep;
  const closeLightboxRef = useRef(closeLightbox);
  closeLightboxRef.current = closeLightbox;
  // 2026-11-17 확대 화면에서 Ctrl+C를 누르면 지금 보이는 사진(원본)을 바로 복사한다(오른쪽 마우스 '이미지 복사' 없이).
  // 크롬은 이미지 복사를 PNG만 허용하므로 PNG로 바꿔 복사하고, 이미지 Promise를 그대로 넘겨 복사 권한이 유지되게 한다.
  const [lightboxCopyMessage, setLightboxCopyMessage] = useState("");
  const lightboxCopy = () => {
    if (!lightbox) return;
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      setLightboxCopyMessage("이 브라우저는 이미지 복사를 지원하지 않습니다. 오른쪽 마우스로 복사해 주세요.");
      return;
    }
    const src = lightbox;
    const makePngBlob = async (): Promise<Blob> => {
      let response: Response;
      try {
        response = await fetch(src);
        if (!response.ok) throw new Error("fetch failed");
      } catch {
        // 구글드라이브·쿠팡 사진 등 다른 사이트 주소는 우리 서버 이미지 프록시로 받아 온다.
        response = await fetch(`/api/wms/image-proxy?url=${encodeURIComponent(src)}`);
        if (!response.ok) throw new Error("proxy failed");
      }
      const original = await response.blob();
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
    setLightboxCopyMessage("복사 중...");
    void navigator.clipboard.write([new ClipboardItem({ "image/png": makePngBlob() })])
      .then(() => setLightboxCopyMessage("복사됨 — 붙여넣기(Ctrl+V) 하세요"))
      .catch(() => setLightboxCopyMessage("복사하지 못했습니다. 다시 Ctrl+C를 눌러 주세요."));
  };
  const lightboxCopyRef = useRef(lightboxCopy);
  lightboxCopyRef.current = lightboxCopy;
  useEffect(() => { setLightboxCopyMessage(""); }, [lightbox]);
  useEffect(() => {
    if (!lightboxCopyMessage || lightboxCopyMessage === "복사 중...") return;
    const timer = window.setTimeout(() => setLightboxCopyMessage(""), 2500);
    return () => window.clearTimeout(timer);
  }, [lightboxCopyMessage]);
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") { event.preventDefault(); lightboxStepRef.current(-1); }
      else if (event.key === "ArrowRight") { event.preventDefault(); lightboxStepRef.current(1); }
      else if (event.key === "Escape") closeLightboxRef.current();
      else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c") {
        // 글자를 드래그해서 선택한 상태면 평소처럼 글자 복사가 되도록 그대로 둔다.
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        lightboxCopyRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const [detailImages, setDetailImages] = useState<DetailImage[]>([]);
  // 2026-11-04 사진 아래 글 칸은 평소엔 숨기고, 그 사진의 '텍스트 넣기'를 누를 때만 연다(이미 글이 있으면 계속 보임).
  const [captionOpenIds, setCaptionOpenIds] = useState<string[]>([]);
  const [detailHeader, setDetailHeader] = useState<SlotImage | null>(null);
  const [detailFooter, setDetailFooter] = useState<SlotImage | null>(null);
  const [detailPreview, setDetailPreview] = useState("");
  // 상단 로고를 붙인 결과 그대로면 같은 로고가 두 번 붙지 않게 버튼을 막는다.
  const [logoAppliedPreview, setLogoAppliedPreview] = useState("");
  /** 개별 다운로드 메시지를 버튼이 있는 칸에만 보여준다(5번 이미지 · 6번 상세 · 8번 기타). */
  const [exportArea, setExportArea] = useState<"images" | "detail" | "etc" | "thumb" | "quote">("etc");
  const [detailMessage, setDetailMessage] = useState("");
  const [detailShareUrl, setDetailShareUrl] = useState("");
  const [detailShareLoading, setDetailShareLoading] = useState(false);
  const [detailShareError, setDetailShareError] = useState("");
  useEffect(() => {
    setDetailShareUrl("");
    setDetailShareError("");
  }, [detailPreview]);
  const [incomingDetailFile, setIncomingDetailFile] = useState<File | null>(null);
  const [incomingDetailToken, setIncomingDetailToken] = useState(0);
  const [preparedDetail, setPreparedDetail] = useState<PreparedDetail | null>(null);
  // 2026-11-17 5번 안의 AI 사진편집 칸 열림 상태. 마지막 상태를 기억해 다시 열 때 바로 같은 모양으로 보인다.
  // 사진 카드 바로 위의 1·2번 설정은 항상 보이게 한다. 사진은 여기로 복제하지 않는다.
  const [aiPanelOpen, setAiPanelOpen] = useState(true);
  useEffect(() => {
    try { if (window.localStorage.getItem("noidb-ai-panel-open") === "1") setAiPanelOpen(true); } catch { /* 저장 공간 없음 */ }
  }, []);
  const setAiPanel = (open: boolean) => {
    setAiPanelOpen(open);
    try { window.localStorage.setItem("noidb-ai-panel-open", open ? "1" : "0"); } catch { /* 저장 공간 없음 */ }
  };
  // 2026-11-17 칸마다 [AI 편집] / 체크한 칸 한꺼번에 AI 편집. 결과는 같은 칸으로 돌아온다.
  const [aiCheckedSlots, setAiCheckedSlots] = useState<string[]>([]);
  const [aiWorkingSlots, setAiWorkingSlots] = useState<string[]>([]);
  const [aiRequest, setAiRequest] = useState<{ token: number; append?: boolean; shapeRef?: string; images: Array<{ dataUrl: string; name: string; slotKey: string; anchor?: boolean; role?: string; productProtectionMask?: string }> } | null>(null);
  const [aiSectionCount, setAiSectionCount] = useState(0);
  const [aiEditorHost, setAiEditorHost] = useState<HTMLElement | null>(null);
  /** 2026-12-24 칸의 '기준' 버튼으로 정한 사진 칸: AI 편집할 때 편집하지 않고 배경·톤(착용컷이면 얼굴·옷) 기준으로만 함께 보낸다. */
  const [aiAnchorKey, setAiAnchorKey] = useState<string | null>(null);
  useEffect(() => { setAiEditorHost(document.getElementById("ai-editor-host")); }, []);
  useEffect(() => {
    const onNotice = (event: Event) => { const text = (event as CustomEvent<string>).detail; if (text) setPhotoMessage(text); };
    window.addEventListener("noidb-slot-notice", onNotice);
    return () => window.removeEventListener("noidb-slot-notice", onNotice);
  }, []);
  const [quoteQueueHost, setQuoteQueueHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setQuoteQueueHost(document.getElementById("quote-queue-host")); }, []);
  const [dragDetailIndex, setDragDetailIndex] = useState<number | null>(null);

  const [uploadPool, setUploadPool] = useState<SlotImage[]>([]);
  const [slotCopyMessage, setSlotCopyMessage] = useState("");
  /** 2026-12-24 이미 목록에 있다는 걸 알릴 때 잠깐 강조하는 사진(dataUrl). */
  const [flashPool, setFlashPool] = useState<Set<string>>(new Set());
  const [dupPrompt, setDupPrompt] = useState<{ items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slotKey?: string; ai?: boolean }>; inPool: boolean } | null>(null);
  const aiAddRef = useRef<((items: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slotKey?: string; ai?: boolean; review?: string; preEnhance?: string; allowDup?: boolean }>) => void) | null>(null);

  const [exportLoading, setExportLoading] = useState("");
  const [exportMessage, setExportMessage] = useState("");
  // 8번 "썸네일만 다운로드": 캡처한 이미지를 붙여넣고 SKU ID로 저장한다(2026-10-19).
  const [thumbOnlySku, setThumbOnlySku] = useState("");
  const [thumbOnlyModel, setThumbOnlyModel] = useState("");
  const [thumbOnlySlot, setThumbOnlySlot] = useState<SlotImage | null>(null);
  const thumbOnlyPanelRef = useRef<HTMLDivElement>(null);
  const thumbOnlyArmed = useRef(false);
  const thumbOnlyPasteRef = useRef<(file: File) => void>(() => {});
  // SKU ID를 입력하면 제품DB에서 모델명을 찾아 모델명 칸에 자동으로 넣는다(2026-10-19).
  // 자동으로 넣은 모델명은 SKU ID를 고치면 바로 비워 다른 상품의 라벨이 나가지 않게 하고, 직접 입력한 모델명은 덮어쓰지 않는다.
  const [thumbOnlyHint, setThumbOnlyHint] = useState("");
  /** 8번 썸네일·라벨을 넣는 "상품수정" 폴더(상품등록자동저장 폴더와 따로 기억). 그 안에 모델명 폴더를 만들어 넣는다. */
  /** 마지막으로 저장한 모델명 폴더 — 폴더 바로가기를 누르면 이 폴더부터 연다. */
  const [editLastModelFolder, setEditLastModelFolder] = useState("");
  const thumbOnlyModelRef = useRef("");
  const thumbOnlyModelAuto = useRef(false);
  useEffect(() => {
    const sku = thumbOnlySku.trim();
    if (!/^\d{5,}$/.test(sku)) { setThumbOnlyHint(""); return; }
    let cancelled = false;
    setThumbOnlyHint("제품DB에서 모델명을 찾는 중...");
    // 입력이 멈춘 뒤에 한 번만 찾는다(타이핑 중 매 글자마다 시트를 읽지 않게).
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/wms/product-catalog/model-by-sku?skuId=${encodeURIComponent(sku)}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (cancelled) return;
        if (!response.ok) { setThumbOnlyHint(`모델명 자동 검색 실패: ${data.error || "제품DB를 읽지 못했습니다."} 모델명을 직접 입력해주세요.`); return; }
        if (!data.found) { setThumbOnlyHint("제품DB에서 이 SKU ID를 찾지 못했습니다. 모델명을 직접 입력해주세요."); return; }
        if (!data.modelName) { setThumbOnlyHint("제품DB에 이 SKU ID의 모델명이 비어 있습니다. 모델명을 직접 입력해주세요."); return; }
        if (!thumbOnlyModelRef.current.trim() || thumbOnlyModelAuto.current) {
          thumbOnlyModelAuto.current = true;
          setThumbOnlyModel(data.modelName);
          setThumbOnlyHint("제품DB에서 모델명을 자동으로 넣었습니다.");
        } else {
          setThumbOnlyHint(`제품DB 모델명은 ${data.modelName}입니다. 직접 입력한 모델명은 그대로 뒀습니다.`);
        }
      } catch {
        if (!cancelled) setThumbOnlyHint("모델명 자동 검색에 실패했습니다. 모델명을 직접 입력해주세요.");
      }
    }, 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [thumbOnlySku]);
  thumbOnlyModelRef.current = thumbOnlyModel;
  useEffect(() => {
    // 이 패널을 마지막으로 눌렀거나 패널 안(SKU ID 칸 등)에 커서가 있을 때만 이미지 붙여넣기를 받는다. 다른 칸의 붙여넣기는 건드리지 않는다.
    const onPointerDown = (event: PointerEvent) => { thumbOnlyArmed.current = Boolean(thumbOnlyPanelRef.current?.contains(event.target as Node)); };
    const onPaste = (event: ClipboardEvent) => {
      const image = Array.from(event.clipboardData?.files || []).find(file => file.type.startsWith("image/"));
      if (!image) return;
      if (!thumbOnlyPanelRef.current?.contains(event.target as Node) && !thumbOnlyArmed.current) return;
      event.preventDefault();
      thumbOnlyPasteRef.current(image);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("paste", onPaste);
    };
  }, []);
  const [labelManufactureYearMonth, setLabelManufactureYearMonth] = useState(DEFAULT_LABEL_YEAR_MONTH);
  const [labelManufacturerName, setLabelManufacturerName] = useState("프리스타일 협력사");
  const [labelImporterName, setLabelImporterName] = useState("프리스타일");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStatus, setBatchStatus] = useState("");
  const [domeMoveLog, setDomeMoveLog] = useState<string[]>([]);
  // 확인창이 취소(또는 크롬이 다른 탭에 있다고 자동 차단)됐을 때, 화면 버튼으로 원본 이동을 다시 할 수 있게 보관한다.
  // 2026-12-14 '빈 폴더 정리': 01·01\\_제품별 아래 사실상 빈 모델 폴더 목록(확인 후 삭제).
  const [emptyFolders, setEmptyFolders] = useState<EmptyFolder[] | null>(null);
  const [emptyBusy, setEmptyBusy] = useState(false);
  const [emptyStatus, setEmptyStatus] = useState("");
  const [emptyLog, setEmptyLog] = useState<string[]>([]);
  const [pendingDomeMove, setPendingDomeMove] = useState<{ dbModel: ModelDirResult; scan: Awaited<ReturnType<typeof scanOriginals>>; base: string } | null>(null);
  // 2026-12-14 이름이 비슷한 원본 폴더(예: wm011335 ↔ 01\_제품별\wg011335 진주셔링퍼)를 찾았을 때 사용자가 체크해서 고르는 목록.
  const [similarPick, setSimilarPick] = useState<{ root: FileSystemDirectoryHandle; dbModel: ModelDirResult; base: string; model: string; similar: { rel: string; fileCount: number; recorded: boolean }[]; selected: string[] } | null>(null);
  const [batchMode, setBatchMode] = useState<"practice" | "actual" | "edit" | "domeggook">("actual");
  const [quoteQueue, setQuoteQueue] = useState<QuoteQueueRecord[]>([]);
  const [quoteQueueBusy, setQuoteQueueBusy] = useState("");
  /** 2026-12-11 묶음 견적서 칩에 보일 대표 사진(모델명 소문자 → 제품DB 이미지 URL). 마지막 값을 기억해 바로 보여 준다. */
  const [quoteThumbs, setQuoteThumbs] = useState<Record<string, string>>({});
  // 제품DB에 아직 없는 모델(방금 저장)은 '전체 파일 저장 당시 화면'·임시저장에 든 사진을 칩 사진으로 쓴다(이 컴퓨터에만 있음).
  const [quoteSnapThumbs, setQuoteSnapThumbs] = useState<Record<string, string>>({});
  const [quoteExpanded, setQuoteExpanded] = useState<Record<string, boolean>>({});
  const [quotePrevModels, setQuotePrevModels] = useState<string[]>([]);
  const [drafts, setDraftsFull] = useState<ListedProductDraft[]>([]);
  // 2026-12-20 메모리 절약: 임시저장 목록 상태에는 사진 전체를 두지 않고 미리보기 한 장만 둔다(불러올 때 이 기기 저장소에서 전체를 다시 읽는다).
  const setDrafts = (next: ListedProductDraft[] | ((current: ListedProductDraft[]) => ListedProductDraft[])) =>
    setDraftsFull(current => slimDraftList(typeof next === "function" ? next(current) : next));
  const [showDrafts, setShowDrafts] = useState(false);
  const [draftStatus, setDraftStatus] = useState("");
  /** 2026-11-17 임시저장 목록에서 체크한 모델명(선택 삭제용). */
  const [selectedDrafts, setSelectedDrafts] = useState<string[]>([]);
  const [draftSaving, setDraftSaving] = useState(false);
  const draftSavingRef = useRef(false);
  // 2026-11-11 따라다니는 저장 메뉴를 내용 칸 바로 옆에 붙인다: 내용 칸 오른쪽 끝을 재서 그 옆 위치를 정한다(자리가 없으면 null → 화면 오른쪽 끝).
  const mainRef = useRef<HTMLElement>(null);
  const [saveBarLeft, setSaveBarLeft] = useState<number | null>(null);
  useEffect(() => {
    const place = () => {
      const card = mainRef.current?.querySelector(".card") as HTMLElement | null;
      const edge = (card || mainRef.current)?.getBoundingClientRect().right;
      if (!edge || window.innerWidth <= 760) { setSaveBarLeft(null); return; }
      const left = Math.round(edge + 10);
      setSaveBarLeft(left + 108 <= window.innerWidth - 4 ? left : null);
    };
    place();
    window.addEventListener("resize", place);
    const timer = window.setTimeout(place, 800);
    const observer = typeof ResizeObserver !== "undefined" && mainRef.current ? new ResizeObserver(place) : null;
    if (observer && mainRef.current) observer.observe(mainRef.current);
    return () => { window.removeEventListener("resize", place); window.clearTimeout(timer); observer?.disconnect(); };
  }, []);
  // 2026-11-11 검수 요청: 다른 사용자가 저장한 상품을 사장님이 검수한다(사진까지 서버에 올림).
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewMessage, setReviewMessage] = useState("");
  const [reviewItems, setReviewItems] = useState<ReviewListItem[]>([]);
  const draftRefreshRef = useRef(0);
  const restoringDraftRef = useRef(false);
  /** 상세페이지 사진 목록을 직접 끌어 순서를 바꿨는지. 바꾸기 전에는 5번 칸 순서를 그대로 따른다. */
  const detailOrderEditedRef = useRef(false);
  const leavingForPhotosRef = useRef(false);
  const router = useRouter();
  const detailImagesRef = useRef<DetailImage[]>([]);
  detailImagesRef.current = detailImages;
  const detailPreviewRef = useRef("");
  detailPreviewRef.current = detailPreview;
  // 상세페이지 목록에서 사용자가 지운 5번 칸 사진(id → 그때의 이미지). 같은 사진은 자동으로 다시 넣지 않는다.
  const dismissedDetailSlotsRef = useRef(new Map<string, string>());
  const [draftRestoreRevision, setDraftRestoreRevision] = useState(0);
  // 2026-11-10 상세페이지 목록에서 실수로 지운 사진을 '지운 사진 되살리기'로 다시 넣을 때 동기화를 다시 돌리는 번호.
  const [detailRestoreRevision, setDetailRestoreRevision] = useState(0);
  const detailForceSyncRef = useRef(false);
  const [modelDuplicate, setModelDuplicate] = useState(false);
  const [modelCheckMessage, setModelCheckMessage] = useState("");
  const [modelReregisterable, setModelReregisterable] = useState(false);
  // 2026-11-11 기존 모델에 컬러만 추가: 제품DB·재등록 목록·비관리 탭에 이미 있는 모델SKU(대문자) 목록
  const [modelExistingSkus, setModelExistingSkus] = useState<string[]>([]);
  const [reregistrationMessage, setReregistrationMessage] = useState("");
  const [dimensionOcrBusy, setDimensionOcrBusy] = useState(false);
  const [dimensionOcrMessage, setDimensionOcrMessage] = useState("");
  const [titleBackup, setTitleBackup] = useState("");
  const [tagsBackup, setTagsBackup] = useState("");
  const [reregisterModelName, setReregisterModelName] = useState("");
  /** 2026-12-18 재등록으로 불러온 옛 상품명. 저장 전에 새 상품명이 옛것 그대로인지 확인하는 데만 쓴다(임시저장에도 보관). */
  const [reregisterOldTitle, setReregisterOldTitle] = useState("");
  /** 제품DB에 없는 로켓 미등록 모델을 신규 등록 중 — 모델명은 고정하되, 채울 값이 없으므로 AI 분석 결과로 기본정보를 채운다. */
  const [rocketNewModel, setRocketNewModel] = useState(false);
  // 2026-12-14 진짜 재등록(제품DB 기존 줄)만 모델명을 잠근다. Wing 등록검토(로켓 미등록)는 신규 등록이라 고칠 수 있다.
  const modelLocked = Boolean(reregisterModelName) && !rocketNewModel;

  const [dbSupported, setDbSupported] = useState(false);
  const [dbHandle, setDbHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [dbFolderName, setDbFolderName] = useState("");
  const [folderPathMessage, setFolderPathMessage] = useState("");
  const [autoRegisterMessage, setAutoRegisterMessage] = useState("");
  /** 2026-12-17 묶음 자동 입력이 확장의 마지막 상태(done/error)를 기다리는 중이면 그 요청 번호와 결과 전달 함수 */
  const bundleWaitRef = useRef<{ requestId: string; resolve: (r: { status: string; message: string }) => void } | null>(null);
  /** 확장이 10초 안에 첫 응답을 안 주면 이 컴퓨터에는 확장이 없는 것으로 보고 알려 준다. */
  const registerAckTimerRef = useRef(0);
  const [dbStatus, setDbStatus] = useState("");
  const [dbSavedFiles, setDbSavedFiles] = useState<string[]>([]);
  const [registrationUploadReady, setRegistrationUploadReadyState] = useState<{ model: string; files: string[] } | null>(null);
  // 2026-12-09 '전체 파일 저장' 결과를 임시저장에 함께 넣어, 새로고침 후 불러와도 '실제 등록파일 준비 완료' 카드가 다시 보이게 한다.
  // 저장 직후 saveDraft가 바로 읽어야 해서 화면 값과 별도로 ref에도 즉시 담아 둔다.
  const registrationUploadReadyRef = useRef<{ model: string; files: string[] } | null>(null);
  const setRegistrationUploadReady = (value: { model: string; files: string[] } | null) => {
    registrationUploadReadyRef.current = value;
    setRegistrationUploadReadyState(value);
  };
  const uploadPoolInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onRegisterStatus = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin || event.data?.type !== "NOIDB_REGISTER_STATUS") return;
      window.clearTimeout(registerAckTimerRef.current);
      const lines = Array.isArray(event.data.lines) ? ` · ${event.data.lines.join(" / ")}` : "";
      const waiter = bundleWaitRef.current;
      if (waiter && event.data.requestId === waiter.requestId) {
        let text = `${event.data.status === "error" ? "오류: " : ""}${String(event.data.message || "")}`;
        if (event.data.status === "error" && /could not be found|NotFoundError/i.test(lines)) {
          try { localStorage.removeItem(PRODUCT_DB_PATH_KEY); } catch { /* 무시 */ }
          text += " (PC에서 파일을 찾지 못해 저장된 상품등록자동저장 경로를 지웠습니다. 모델 칸의 '폴더 경로 복사'로 다시 입력해 주세요.)";
        }
        setExportArea("quote");
        setExportMessage(event.data.status === "error" ? text : text + lines);
        if (event.data.status === "done" || event.data.status === "error") { bundleWaitRef.current = null; waiter.resolve({ status: event.data.status, message: text + (event.data.status === "error" ? lines : "") }); }
        return;
      }
      setAutoRegisterMessage(`${event.data.status === "error" ? "오류: " : ""}${String(event.data.message || "")}${lines}`);
      // 확장이 PC에서 파일을 못 찾았으면 저장된 상품등록자동저장 폴더 경로가 틀린 것이므로 지워서, 다음 '폴더 경로 복사' 때 다시 입력받는다.
      if (/could not be found|NotFoundError/i.test(lines)) {
        try { localStorage.removeItem(PRODUCT_DB_PATH_KEY); } catch { /* 무시 */ }
        setAutoRegisterMessage("PC에서 이 모델 폴더의 파일을 찾지 못했습니다. 저장된 상품등록자동저장 폴더 경로가 실제와 달라 지웠습니다. 쿠팡 창을 닫고, 파일 탐색기에서 상품등록자동저장 폴더를 열어 주소칸을 복사한 뒤 '폴더 경로 복사'를 눌러 붙여넣고 다시 '쿠팡에 자동 입력'을 눌러 주세요.");
      }
    };
    window.addEventListener("message", onRegisterStatus);
    return () => window.removeEventListener("message", onRegisterStatus);
  }, []);

  useEffect(() => {
    // 마지막으로 저장한 모델 폴더 이름은 새로고침해도 기억한다(폴더 바로가기가 그 폴더로 열리게).
    try { const last = window.localStorage.getItem("noidb-edit-last-model-folder"); if (last) setEditLastModelFolder(last); } catch { /* 저장 공간 없음 */ }
  }, []);

  useEffect(() => {
    setDbSupported(supportsDirectoryPicker());
    (async () => {
      try {
        const saved = await loadDirectoryHandle();
        if (!saved) return;
        if (!(await ensureReadWritePermission(saved))) {
          setDbStatus("저장된 폴더 권한이 없습니다. 다시 선택해주세요.");
          return;
        }
        // 전체제품사진으로 연결돼 있으면 그 안의 상품등록자동저장을 쓴다(카테고리 폴더가 엉뚱한 곳에 생기지 않게).
        const handle = await resolveProductDbRoot(saved);
        setDbHandle(handle);
        setDbFolderName(handle.name);
        // 2026-12-17: 폴더 이름이 바뀌어 기억한 폴더가 죽었으면 '연결 완료' 대신 다시 연결하라고 알린다.
        const missing = await assertFolderExists(handle, "상품DB 저장 폴더", "저장 폴더 바꾸기").then(() => "", error => error instanceof Error ? error.message : "");
        setDbStatus(missing ? `오류: ${missing}` : `저장폴더 연결 완료: ${handle.name}`);
      } catch {
        setDbStatus("저장된 폴더 연결을 복원하지 못했습니다.");
      }
    })();

    try {
      if (["reregisterModel", "rocketModel", "newPhotoModel"].some(key => new URLSearchParams(window.location.search).has(key))) return;
      // 제품사진선택에서 등록 준비 없이(뒤로 가기 등) 돌아온 경우에도 나가기 전 작업을 다시 연다.
      if (readPhotoSelectReturn()) {
        void restoreWorkAfterPhotoSelect();
        return;
      }
      const legacyKey = localStorage.getItem(LAURA_DRAFT_STORAGE_KEY) ? LAURA_DRAFT_STORAGE_KEY : LEGACY_DRAFT_STORAGE_KEY;
      const legacyRaw = localStorage.getItem(legacyKey);
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY) || legacyRaw;
      if (!raw) return;
      if (legacyRaw) {
        localStorage.setItem(DRAFT_STORAGE_KEY, raw);
        localStorage.removeItem(legacyKey);
      }
      const draft = JSON.parse(raw);
      if (draft.product) setProduct((prev: Product) => ({
        ...prev,
        ...draft.product,
        supplier: normalizeSupplierName(draft.product.supplier || prev.supplier),
      }));
      if (draft.analysis) setAnalysis(draft.analysis);
      if (Array.isArray(draft.photos) && draft.photos.length) {
        setPhotos(
          draft.photos.map((p: any, i: number) => ({
            id: p.id || `p-${i}`,
            name: p.name || `사진${i + 1}.jpg`,
            dataUrl: p.dataUrl,
            crop: p.crop && typeof p.crop.zoom === "number" ? { zoom: p.crop.zoom, x: Number(p.crop.x) || 0, y: Number(p.crop.y) || 0 } : undefined,
          })).filter((p: ProductPhoto) => p.dataUrl?.startsWith("data:image/")).slice(0, 1)
        );
      } else if (typeof draft.imageDataUrl === "string" && draft.imageDataUrl.startsWith("data:image/")) {
        setPhotos([{ id: "legacy", name: "기존사진.jpg", dataUrl: draft.imageDataUrl }]);
      }
      if (draft.mainWear) setMainWear(draft.mainWear);
      if (draft.allOptions) setAllOptions(draft.allOptions);
      if (draft.optionThumbs) setOptionThumbs(draft.optionThumbs);
      if (draft.variantThumbs) setVariantThumbs(draft.variantThumbs);
      if (draft.extra01) setExtra01(draft.extra01);
      if (draft.extra02) setExtra02(draft.extra02);
      if (draft.extra03) setExtra03(draft.extra03);
      if (draft.detailCut) setDetailCut(draft.detailCut);
      if (draft.wear01) setWear01(draft.wear01);
      if (draft.wear02) setWear02(draft.wear02);
      if (Array.isArray(draft.detailImages)) setDetailImages(draft.detailImages);
      if (typeof draft.detailPreview === "string") setDetailPreview(draft.detailPreview);
      setMessage("임시저장된 정보를 불러왔습니다.");
    } catch {
      /* ignore */
    }
  }, []);

  // 2026-11-10 사진선택 화면에서 제품DB에 없는 신상품 폴더를 보낸 경우: 새 상품으로 시작하고 그 폴더 사진을 업로드 풀에 넣는다.
  useEffect(() => {
    const model = new URLSearchParams(window.location.search).get("newPhotoModel")?.trim().toLowerCase() || "";
    if (!model) return;
    let active = true;
    void (async () => {
      // 2026-12-22 새로고침이면 처음 상태로 다시 채우지 않고 새로고침 전 임시저장을 그대로 다시 연다(주소에 ?newPhotoModel이 남아 있어 매번 기본값으로 덮였다).
      if (await restoreDraftOnReload(model)) return;
      // 2026-12-21 사진(용량 큼)을 읽는 동안 기본정보 칸이 비어 보이지 않게, 기본정보 채우기를 먼저 하고 사진은 마지막에 읽는다.
      const letters = model.match(/^([wmu])([a-z]+?)\d/);
      const gender = letters?.[1] === "m" ? "남성" : letters?.[1] === "u" ? "남녀공용" : "여성";
      const category = (productOptionsSnapshot?.categories || BUILTIN_CATEGORIES).find(item => item.letter === letters?.[2])?.name || DEFAULT_PRODUCT.category;
      // 2026-11-10 신상품 폴더의 상품정보.txt(거래처·원가(부가세 미포함)·판매가·상품명·치수)가 넘어왔으면 기본정보 칸을 채운다.
      let info: ReturnType<typeof parseProductInfo> | null = null;
      try {
        const saved = JSON.parse(window.localStorage.getItem(PRODUCT_INFO_STORAGE_KEY) || "null");
        if (saved?.modelName === model && typeof saved.text === "string") info = parseProductInfo(saved.text);
      } catch { /* 저장된 정보가 없거나 깨졌으면 예전처럼 빈 상품으로 시작 */ }
      const config = productOptionsSnapshot;
      const titleParts = info?.titleText
        ? parseProductTitle(info.titleText, { genders: config?.genders || DEFAULT_GENDERS, materials: config?.materials || DEFAULT_MATERIALS, categories: categoryNames(config) })
        : null;
      const nextGender = titleParts?.gender || gender;
      const nextCategory = titleParts?.category || category;
      const supplierName = info?.supplier ? normalizeSupplierName(info.supplier) : "";
      const knownSupplier = supplierName ? [...(config?.suppliers || []), ...DEFAULT_SUPPLIERS].some(name => normalizeSupplierName(name) === supplierName) : false;
      // 'vat포함'이라 적힌 원가는 그대로 원가(부가세포함)로, 그 외(미포함·표기 없음)는 ×1.1.
      const costVat = info?.costIncVat ? info.costIncVat : info?.costExVat ? String(costWithVat(parseNumber(info.costExVat))) : "";
      setCostExVatInput(info?.costExVat || "");
      setProduct({
        ...DEFAULT_PRODUCT,
        supplier: supplierName || DEFAULT_PRODUCT.supplier,
        gender: nextGender,
        category: nextCategory,
        material: titleParts?.material || DEFAULT_PRODUCT.material,
        modelNo: model.match(/\d+/)?.[0] || "",
        sizes: defaultSizes(nextGender, nextCategory),
        keyword: titleParts?.keyword || DEFAULT_PRODUCT.keyword,
        dimension: info?.dimension || defaultDimension(nextCategory),
        cost: costVat || DEFAULT_PRODUCT.cost,
        price: info?.price || DEFAULT_PRODUCT.price,
        // 2026-11-11 txt에 적은 상품명은 그대로 고정한다(자동 조립·사진 분석이 바꾸지 않게). '자동 상품명 사용' 버튼으로 풀 수 있다.
        coupangTitle: info?.titleText || "",
      });
      if (info) {
        const notes = [`상품정보 파일로 ${[supplierName && "거래처", costVat && "원가", info.price && "판매가", titleParts && "상품명(성별·소재·카테고리·키워드)", info.dimension && "치수"].filter(Boolean).join("·")}을 채웠습니다.`];
        if (supplierName && !knownSupplier) notes.push(`거래처 '${supplierName}'는 목록에 없습니다. 맞는지 확인해주세요.`);
        if (info.problems.length) notes.push(`상품정보 파일 형식 확인 필요: ${info.problems.join(" ")}`);
        setMessage(notes.join(" "));
      }
      // 2026-12-21 이미 쿠팡에 등록된 모델(제품DB·옛 SKU 탭에 줄이 있음)이 신상품 폴더로 열린 경우: 모델명·상품명·사이즈·치수·원가·판매가를 DB값으로 채운다.
      // 상품정보.txt에 적은 값이 있으면 그 값이 우선이다.
      try {
        const lookup = await fetch(`/api/wms/product-registration-catalog?model=${encodeURIComponent(model)}`, { cache: "no-store" });
        const found = lookup.ok ? await lookup.json() : null;
        const rows: any[] = Array.isArray(found?.items) ? found.items : [];
        if (active && rows.length) {
          const first = rows[0];
          const colorList = [...new Set(rows.map((item: any) => {
            const label = String(item.optionLabel || "").split("|").pop()?.trim() || "";
            return label === String(item.modelSku || "").trim() ? "" : label.replace(/^\[색상\]\s*/, "").replace(/\s*\d+(?:\.\d+)?\s*호\s*$/u, "").trim();
          }).filter(Boolean))];
          const dbGender = String(first.gender || "") === "공용" ? "남녀공용" : String(first.gender || "");
          setProduct(prev => ({
            ...prev,
            supplier: info?.supplier ? prev.supplier : String(first.vendorName || prev.supplier),
            category: titleParts?.category ? prev.category : String(first.category || prev.category),
            gender: titleParts?.gender ? prev.gender : (dbGender || prev.gender),
            ...sheetIdentityFields(first, model),
            colors: colorList.length ? colorList.join(",") : prev.colors,
            sizes: keepTyped(prev.sizes, defaultSizes(prev.gender, prev.category)) ? prev.sizes : (String(first.jewelrySize || "").trim() || prev.sizes),
            coupangTitle: info?.titleText ? prev.coupangTitle : (String(first.productName || "").split(",")[0].trim() || prev.coupangTitle),
            dimension: info?.dimension || keepTyped(prev.dimension, defaultDimension(prev.category)) ? prev.dimension : (String(first.dimension || "").trim() || prev.dimension),
            cost: info?.costExVat || info?.costIncVat ? prev.cost : (String(first.costVatIncluded || "") || prev.cost),
            price: info?.price ? prev.price : (String(first.salePrice || "") || prev.price),
            warehouse: String(first.warehouseNumber || "") || prev.warehouse,
          }));
          setReregisterOldTitle(String(first.productName || "").split(",")[0].trim());
          setReregisterModelName(model);
          sheetFilledRef.current = true;
          setMessage(`${model}는 이미 등록된 모델이라 제품DB의 모델명·상품명·사이즈·치수·가격을 채웠습니다. 3번에서 확인해주세요.`);
        }
      } catch { /* DB 조회 실패는 기존처럼 빈 칸으로 시작 */ }
      const prepared = await loadPreparedPhotos(model).catch(() => []);
      if (!active) return;
      if (!prepared.length) { setPhotoMessage(`${model} 사진을 찾지 못했습니다. 사진선택 화면에서 다시 보내주세요.`); return; }
      setPhotos([{ id: prepared[0].id, name: prepared[0].name, dataUrl: prepared[0].dataUrl }]);
      setUploadPool(prepared.map(photo => ({ dataUrl: photo.dataUrl, fileName: photo.name })));
      setPhotoMessage(`${model} 신상품 폴더 사진 ${prepared.length}장을 업로드 풀에 넣었습니다. 첫 장으로 분석하고, 슬롯은 직접 지정해주세요.`);
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // rocketModel = 제품DB에 없는 로켓 미등록 모델(사진선택 "로켓 미등록" 보기에서 등록 준비). 신규 등록으로 연다.
    const rocketModel = params.get("rocketModel")?.trim() || "";
    const requestedModel = params.get("reregisterModel")?.trim() || rocketModel;
    // 재등록SKU 탭에서 고른 행의 식별값. 없으면 기존처럼 모델 전체를 연다.
    const requestedSkuKeys = new Set(params.getAll("reregisterSku")
      .map(value => value.trim().toLowerCase()).filter(Boolean));
    if (!requestedModel) return;
    let active = true;
    void (async () => {
      // 2026-12-22 새로고침이면 제품DB 값으로 다시 채우지 않고 새로고침 전 임시저장을 그대로 다시 연다.
      if (await restoreDraftOnReload(requestedModel)) return;
      try {
        const exclusionsResponse = await fetch("/api/wms/reregistration-exclusions", { cache: "no-store" });
        if (!exclusionsResponse.ok) throw new Error("재등록 제외 목록을 확인하지 못했습니다.");
        const exclusions = await exclusionsResponse.json();
        if (exclusions.entries?.[requestedModel.toLowerCase()]) throw new Error(`${requestedModel}은 재등록 제외 모델입니다: ${exclusions.entries[requestedModel.toLowerCase()].reason}`);
        const response = await fetch(rocketModel ? `/api/wms/rocket-pending?model=${encodeURIComponent(rocketModel)}` : "/api/wms/product-registration-catalog", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.items)) throw new Error(data?.error || "재등록 대상 조회 실패");
        const modelItems = data.items.filter((item: any) =>
          String(item.modelName || "").trim().toLowerCase() === requestedModel.toLowerCase()
        );
        // ‘그 외 재등록SKU’ 등에서 특정 옵션만 선택했다면 제품DB에 있는 같은 모델의
        // 다른 색상·옵션은 끼워 넣지 않는다. 예: 실버만 선택 → 실버만 등록 준비.
        const group = requestedSkuKeys.size
          ? modelItems.filter((item: any) => {
              const modelSku = String(item.modelSku || "").trim().toLowerCase();
              const skuId = String(item.skuId || "").trim().toLowerCase();
              return requestedSkuKeys.has(modelSku) || requestedSkuKeys.has(skuId);
            })
          : modelItems;
        if (!group.length) throw new Error(requestedSkuKeys.size
          ? `${requestedModel}에서 선택한 재등록 SKU를 제품DB에서 찾지 못했습니다.`
          : `${requestedModel} 모델을 ${rocketModel ? "로켓 미등록 목록" : "제품DB"}에서 찾지 못했습니다.`);
        if (active) setRocketNewModel(Boolean(rocketModel));
        if (group.some((item: any) => String(item.reregistrationTier || "").startsWith("영구제외"))) throw new Error(`${requestedModel}은 제품DB에서 영구제외된 모델입니다.`);
        if (active) setReregisterModelName(requestedModel);
        const first = group[0];
        const optionText = group.map((item: any) => {
          const label = String(item.optionLabel || "").split("|").pop()?.trim() || "";
          return label === String(item.modelSku || "").trim() ? "" : label.replace(/^\[색상\]\s*/, "");
        });
        const colors = [...new Set(optionText.map((value: string) => value.replace(/\s*\d+(?:\.\d+)?\s*호\s*$/u, "").trim()).filter(Boolean))];
        const digits = requestedModel.match(/\d+/)?.[0] || "";
        if (!active) return;
        // 작업하다 제품사진선택으로 나갔다가 돌아온 경우: 입력·이미지를 처음 상태로 덮지 않고
        // 나가기 전 임시저장을 다시 연 뒤, 새로 고른 사진만 업로드 풀 뒤에 붙인다.
        const returned = await restoreWorkAfterPhotoSelect(requestedModel);
        if (!active) return;
        if (returned) {
          const added = await loadPreparedPhotos(requestedModel).catch(() => []);
          if (!active) return;
          if (added.length) {
            setUploadPool(current => {
              const known = new Set(current.map(image => image.dataUrl));
              const fresh = added.filter(photo => !known.has(photo.dataUrl)).map(photo => ({ dataUrl: photo.dataUrl, fileName: photo.name }));
              setPhotoMessage(fresh.length ? `제품사진선택에서 고른 사진 ${fresh.length}장을 업로드 풀 뒤에 추가했습니다. 슬롯에 넣어 쓰세요.` : "제품사진선택에서 새로 추가된 사진은 없습니다.");
              return [...current, ...fresh];
            });
          }
          return;
        }
        setCostExVatInput("");
        setReregisterOldTitle(String(first.productName || "").split(",")[0].trim());
        setProduct({
          ...DEFAULT_PRODUCT,
          supplier: String(first.vendorName || ""),
          category: String(first.category || ""),
          gender: String(first.gender || "") === "공용" ? "남녀공용" : String(first.gender || ""),
          modelName: requestedModel,
          modelNo: digits,
          colors: colors.join(","),
          // 제품DB에 사이즈가 비어 있으면 카테고리 기본값(목걸이 = FREE)을 넣는다.
          sizes: String(first.jewelrySize || "").trim() || defaultSizes(String(first.gender || ""), String(first.category || "")),
          // 제품DB 상품명 끝에 붙은 옵션(", 유광골드" 등)은 빼고 첫 번째 쉼표 앞의 상품명만 가져온다.
          coupangTitle: String(first.productName || "").split(",")[0].trim(),
          dimension: String(first.dimension || ""),
          cost: String(first.costVatIncluded || ""),
          price: String(first.salePrice || ""),
          warehouse: String(first.warehouseNumber || ""),
          keyword: "", searchTags: "", replacementSku: "",
        });
        // 2026-12-21 Wing 등록검토(로켓 미등록) 카드로 연 모델은 Wing 자료에 사이즈·치수·가격이 없다. 시트(제품DB·재고과다·옛 SKU 탭)에 그 모델 줄이 있으면 빈 칸만 채운다.
        if (rocketModel) {
          try {
            const lookup = await fetch(`/api/wms/product-registration-catalog?model=${encodeURIComponent(requestedModel.toLowerCase())}`, { cache: "no-store" });
            const found = lookup.ok ? await lookup.json() : null;
            const sheetRow = Array.isArray(found?.items) ? found.items[0] : null;
            if (active && sheetRow) {
              setProduct(prev => ({
                ...prev,
                ...sheetIdentityFields(sheetRow, requestedModel.toLowerCase()),
                supplier: prev.supplier || String(sheetRow.vendorName || ""),
                sizes: keepTyped(prev.sizes, defaultSizes(prev.gender, prev.category)) ? prev.sizes : (String(sheetRow.jewelrySize || "").trim() || prev.sizes),
                dimension: prev.dimension || String(sheetRow.dimension || "").trim(),
                cost: prev.cost || String(sheetRow.costVatIncluded || ""),
                price: prev.price || String(sheetRow.salePrice || ""),
                coupangTitle: String(sheetRow.productName || "").split(",")[0].trim() || prev.coupangTitle,
              }));
              sheetFilledRef.current = true; setReregisterOldTitle(String(sheetRow.productName || "").split(",")[0].trim()); setMessage(`${requestedModel}: 시트에 있는 상품명·사이즈·치수·가격을 채웠습니다. 3번에서 확인해주세요.`);
            }
          } catch { /* 조회 실패는 기존처럼 둔다 */ }
        }
        const selectedPhotos = await loadPreparedPhotos(requestedModel).catch(() => []);
        if (!active) return;
        if (selectedPhotos.length) {
          // 첫 장 = 연결 대장에서 '분석용'으로 지정한 사진(savePreparedPhotos가 맨 앞에 둔다).
          // 분석에는 그 1장만 쓰고, 선택한 전체 사진(분석용 포함)은 업로드 풀로 보내 슬롯은 사용자가 지정한다.
          const preparedSlots = selectedPhotos.map(photo => ({ dataUrl: photo.dataUrl, fileName: photo.name }));
          setPhotos([{ id: selectedPhotos[0].id, name: selectedPhotos[0].name, dataUrl: selectedPhotos[0].dataUrl }]);
          setUploadPool(preparedSlots);
          setPhotoMessage("");
          return;
        }
        const imageUrl = getWmsDisplayImageUrl(String(first.imageUrl || ""));
        if (imageUrl) {
          try {
            const dataUrl = await imageUrlToDataUrl(imageUrl);
            if (active && dataUrl.startsWith("data:image/")) {
              const fallbackName = `${requestedModel}-기존대표이미지`;
              setPhotos([{ id: `catalog:${requestedModel}`, name: fallbackName, dataUrl }]);
              setUploadPool([{ dataUrl, fileName: fallbackName }]);
              setPhotoMessage("기존 대표이미지를 업로드 풀에 준비했습니다. 슬롯은 사용자가 직접 지정해주세요.");
            }
          } catch {
            if (active) setPhotoMessage("기존 대표이미지를 불러오지 못했습니다. 사진 후보에서 직접 선택해주세요.");
          }
        }
      } catch (error) {
        if (active) setReregistrationMessage(`재등록 대상 불러오기 실패: ${error instanceof Error ? error.message : "제품DB 조회 실패"}`);
      }
    })();
    return () => { active = false; };
  }, []);

  // 재등록 모델이 정해지면(재등록 목록에서 열었거나 재등록 임시저장을 불러왔을 때) 사진선택에서
  // 골라 둔 기존 상세페이지를 다시 찾아 "기존상세페이지 사용" 버튼을 보여준다.
  // 2026-12-08 재등록 표시(reregisterModelName)가 비어 있어도(사진선택에서 돌아오거나 임시저장을 연 경우 등)
  // 모델명으로 사진선택에서 고른 기존 상세페이지를 찾는다. 그래야 치수 자동입력 버튼이 항상 동작한다.
  const preparedDetailModel = reregisterModelName || product.modelName?.trim() || "";
  useEffect(() => {
    setPreparedDetail(null);
    if (!preparedDetailModel) return;
    let active = true;
    void loadPreparedDetail(preparedDetailModel)
      .then(detail => { if (active) setPreparedDetail(detail); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [preparedDetailModel]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`/api/google-sheet?action=supplierList&t=${Date.now()}`, { cache: "no-store" });
        const data = await response.json();
        if (response.ok && Array.isArray(data.suppliers)) {
          setSupplierOptions(mergeSupplierOptions([...DEFAULT_SUPPLIERS, ...data.suppliers]));
        }
      } catch {
        setSupplierOptions(mergeSupplierOptions(DEFAULT_SUPPLIERS));
      }
    })();
  }, []);

  const model = useMemo(() => {
    return product.modelName?.trim() || buildAutoModel(product);
  }, [product.category, product.gender, product.modelNo, product.modelName]);

  // 2026-11-04 목록 관리에서 카테고리 모델명 글자를 바꾸면, 지금 작성 중인 상품의 자동 모델명도 새 글자로 바꾼다(직접 고친 모델명·재등록 모델은 그대로).
  const currentCategoryLetter = categoryLetter(productOptions.config, product.category);
  // 2026-12-29 모델명 둘째 글자(카테고리)가 고른 카테고리와 다르면 알린다(예: 팔찌인데 we). 막지는 않는다 — 기존 상품은 옛 모델명 유지.
  const modelLetter = model.trim().match(/^[wmu]([a-z])\d/i)?.[1]?.toLowerCase() || "";
  const modelLetterMismatch = Boolean(modelLetter && currentCategoryLetter && modelLetter !== currentCategoryLetter);
  useEffect(() => {
    if (modelLocked || !product.modelNo || !product.modelName) return;
    const auto = buildAutoModel(product);
    if (!auto || auto === product.modelName) return;
    if (product.modelName.replace(/^[a-z]+/, "") !== auto.replace(/^[a-z]+/, "")) return;
    setProduct(prev => prev.modelName === product.modelName ? { ...prev, modelName: auto } : prev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCategoryLetter]);

  // 대부분 실제 등록이므로 기본은 실제 등록용이다. 테스트·교육용은 그 상품에서만 쓰고, 다른 상품으로 바뀌면 실제 등록용으로 돌아간다.
  useEffect(() => {
    setBatchMode("actual");
  }, [model, product.category]);

  useEffect(() => {
    let active = true;
    setModelReregisterable(false);
    setModelExistingSkus([]);
    setModelCheckMessage("");
    if (!model) {
      setModelDuplicate(false);
      setModelCheckMessage("");
      return;
    }
    const timer = window.setTimeout(async () => {
      const result = await checkModelInGoogleDb(model);
      if (!active) return;
      setModelDuplicate(result.duplicate);
      setModelReregisterable(result.reregisterable);
      setModelExistingSkus(result.existingSkus);
      setModelCheckMessage(result.message);
    }, 450);
    return () => { active = false; window.clearTimeout(timer); };
  }, [model]);

  const cleanedKeyword = useMemo(() => normalizeKeyword(product.keyword, product), [product]);
  const generatedTitle = useMemo(() => buildProductTitle(product, cleanedKeyword), [product, cleanedKeyword]);
  const generatedTags = useMemo(() => {
    const designWords = cleanedKeyword.split(/\s+/).filter(Boolean);
    const colors = product.colors.split(",").map(v => v.trim()).filter(Boolean);
    return [...new Set([
      `${product.material}${product.category}`,
      `${product.gender}${product.category}`,
      ...designWords.map(w => `${w}${product.category}`),
      `데일리${product.category}`,
      `패션${product.category}`,
      `선물용${product.category}`,
      ...colors.map(c => `${c}${product.category}`),
    ].filter(Boolean))].slice(0, 10).join(",");
  }, [product, cleanedKeyword]);
  const title = product.coupangTitle?.trim() || generatedTitle;
  const tags = product.searchTags?.trim() || generatedTags;
  const availableSuppliers = useMemo(() => {
    // 목록 관리에서 지운 거래처는 구글시트에 있어도 빼고, 목록 관리 순서를 따른다(지금 상품에 적힌 거래처는 남김).
    const removed = new Set(productOptions.config.removedSuppliers);
    const fromSheet = supplierOptions.filter(name => !removed.has(normalizeSupplierName(name)));
    const configured = productOptions.config.suppliers;
    const merged = [...new Set([...configured, ...mergeSupplierOptions(fromSheet).filter(name => !removed.has(name))])];
    return product.supplier && !merged.includes(product.supplier) ? [...merged, product.supplier] : merged;
  }, [supplierOptions, product.supplier, productOptions.config]);

  const ready = Boolean(
    product.supplier && product.category && product.material && product.colors &&
    product.sizes && product.modelNo && product.keyword && product.price
  );

  // 2026-11-13 사이즈 칸이 필수인지는 카테고리별 쿠팡 양식의 '필수' 표시를 따른다(목걸이·팔찌·발찌 등 카테고리 이름을 코드에 적지 않는다).
  // 양식 정보를 아직 못 읽었을 때만 예전처럼 목걸이를 필수로 본다.
  const sizeTemplate = useTemplateInfo(productOptions.config, product.category);
  const sizeRequired = sizeTemplate.info
    ? sizeTemplate.info.fields.some(field => (field.header === "사이즈" || field.header === "주얼리 사이즈") && field.required)
    : product.category === "목걸이";

  // 2026-12-15 사용자가 정한 색상 약자(서버 설정). 화면에서 만드는 모델SKU·파일명(lib/excel/common)이 이 값을 쓴다.
  const userColorCodes = productOptions.config.colorCodes;
  useMemo(() => setCustomColorCodes(userColorCodes || {}), [userColorCodes]);
  const variantOptions = useMemo(() => {
    // 코드표에 없는 색상은 옵션 칸은 그대로 보여 주되(사진 유지) 약자를 정하기 전에는 저장·파일 만들기를 막는다.
    const missingCodes = missingColorCodes(product.colors, userColorCodes);
    const codeError = missingCodes.length ? missingColorCodeMessage(missingCodes) : "";
    try {
      const rows: VariantOption[] = buildSkuRows({ model: "", product: { ...product, colorCodes: userColorCodes } }, { allowMissingCode: true }).map(row => ({
        ...row, key: JSON.stringify([product.category, row.color, row.size]), label: `${row.color} ${row.size}`,
      }));
      return { rows, error: "", missingCodes, codeError };
    } catch (error) {
      return { rows: [] as VariantOption[], error: error instanceof Error ? error.message : "색상과 사이즈를 확인해주세요.", missingCodes, codeError };
    }
  }, [product.category, product.colors, product.sizes, product.excludedOptions, userColorCodes]);
  const variants = variantOptions.rows;
  // 판매중지가 아닌 기존 모델은 일괄 저장 대신 '새 컬러만 추가'로 저장한다(batchSave 참고).
  const colorAddReady = batchMode === "actual" && modelDuplicate && !modelReregisterable && modelExistingSkus.length > 0;
  const activeVariantThumbs = useMemo(() => Object.fromEntries(variants.map(variant => [
    variant.key,
    Object.prototype.hasOwnProperty.call(variantThumbs, variant.key)
      ? variantThumbs[variant.key]
      : variants.filter(item => item.color === variant.color).length === 1 ? optionThumbs[variant.color] || null : null,
  ])), [variants, variantThumbs, optionThumbs]);
  // 색상이 아직 비어 있으면(처음·초기화) 옵션 칸 대신 '썸네일' 한 칸만 보여 준다. 색상을 넣으면 이 칸 사진은 첫 옵션 칸으로 옮겨진다.
  const singleThumbMode = !variants.length && !variantOptions.error;
  const slotVariants: VariantOption[] = singleThumbMode
    ? [{ ...({} as VariantOption), key: SINGLE_THUMB_KEY, label: "", color: "", size: "", sku: "", thumbFile: ".jpg" }]
    : variants;
  const slotThumbs: Record<string, SlotImage | null> = singleThumbMode
    ? { ...activeVariantThumbs, [SINGLE_THUMB_KEY]: variantThumbs[SINGLE_THUMB_KEY] || null }
    : activeVariantThumbs;
  // 2026-12-11 3번 기본정보에서 카테고리·성별·색상·사이즈를 바꾸면 옵션 칸 이름이 바뀌어, 칸에 넣어 둔 사진이 화면과 목록에서 모두 사라졌다(wh011196).
  // 2026-12-28 옵션명 자체를 고칠 때도(AI 편집 중 포함) 사진은 그 칸에 남는다. 옵션을 정말 없앤 경우에만 4번 이미지 목록으로 되돌린다.
  useEffect(() => {
    if (variantOptions.error) return;
    const result = remapVariantSlots<SlotImage>({
      memory: variantSlotMemory.current, rows: variants, colors: splitList(product.colors), sizes: splitList(product.sizes),
      thumbs: variantThumbs, legacy: optionThumbs,
      inPool: slot => uploadPool.some(item => item.dataUrl === poolOriginal(slot).dataUrl),
    });
    if (result.moves.length) {
      // 칸 키로 기억하던 값(AI 편집 체크·진행 표시·기준·도매꾹썸네일·상품 보호)도 새 칸으로 함께 옮긴다.
      const renamed = new Map(result.moves.map(([from, to]) => [`opt:${from}`, `opt:${to}`]));
      const rename = (key: string) => renamed.get(key) || key;
      setAiCheckedSlots(prev => prev.map(rename));
      setAiWorkingSlots(prev => prev.map(rename));
      setAiAnchorKey(prev => prev && rename(prev));
      setDomeThumbKey(prev => prev && rename(prev));
      setSlotProtection(prev => Object.fromEntries(Object.entries(prev).map(([key, value]) => [rename(key), value])));
    }
    if (!result.changed) return;
    setVariantThumbs(result.thumbs);
    if (result.removedColors.length) {
      setOptionThumbs(prev => Object.fromEntries(Object.entries(prev).filter(([color]) => !result.removedColors.includes(color))));
    }
    if (result.toPool.length || result.restored.length) {
      const restored = new Set(result.restored.map(slot => poolOriginal(slot).dataUrl));
      setUploadPool(prev => result.toPool.reduce((list, slot) => insertIntoPool(list, poolOriginal(slot)), prev.filter(item => !restored.has(item.dataUrl))));
      if (result.toPool.length) setMessage(`옵션이 바뀌어 칸이 없어진 사진 ${result.toPool.length}장을 4번 이미지 목록으로 되돌렸습니다. 옵션명을 다시 쓰면 칸으로 돌아옵니다.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants, variantThumbs, optionThumbs, variantOptions.error]);

  const legacyColorThumbs = Object.entries(optionThumbs).filter(([color, slot]) =>
    slot?.dataUrl && variants.filter(variant => variant.color === color).length > 1);
  const requireVariantImages = (options?: { skipPhotos?: boolean }) => {
    if (variantOptions.error) throw new Error(variantOptions.error);
    if (variantOptions.codeError) throw new Error(variantOptions.codeError);
    if (!variants.length) throw new Error("색상과 사이즈 옵션을 먼저 입력해주세요.");
    // 2026-12-16 도매꾹용 저장은 썸네일 한 장만 있으면 되므로 옵션 사진 전부를 요구하지 않는다.
    if (options?.skipPhotos) return;
    const missing = variants.filter(variant => !activeVariantThumbs[variant.key]?.dataUrl);
    if (missing.length) throw new Error(`옵션 사진을 모두 올려주세요: ${missing.map(variant => variant.label).join(", ")}`);
  };
  // 2026-12-17 쿠팡에 이미 올린 모델(칩을 회색 '등록됨'으로 표시, 다음 묶음 자동 입력에서 제외)
  const [registeredModels, setRegisteredModels] = useState<Record<string, string>>({});
  useEffect(() => {
    setRegisteredModels(readRegisteredModels());
    void syncRegisteredModels().then(setRegisteredModels).catch(() => undefined);
  }, []);

  // 2026-12-29 묶음에서 아직 쿠팡에 안 올린 것만 세고 만든다('✓등록됨'은 뺀다).
  const notRegistered = <T extends { model: string }>(records: T[], registered: Record<string, string>) =>
    records.filter(record => !(record.model.trim().toLowerCase() in registered));
  const modelCount = (records: { model: string }[]) => new Set(records.map(record => record.model.trim().toLowerCase())).size;

  const quoteGroups = useMemo(() => {
    const groups = new Map<string, { key: string; gender: string; category: string; models: number; modelNames: string[]; skuCount: number; records: QuoteQueueRecord[] }>();
    quoteQueue.forEach(record => {
      const key = `${record.gender}\u0000${record.category}`;
      const group = groups.get(key) || { key, gender: record.gender, category: record.category, models: 0, modelNames: [], skuCount: 0, records: [] };
      if (record.model && !group.modelNames.includes(record.model)) group.modelNames.push(record.model);
      group.models = group.modelNames.length;
      group.skuCount += Number(record.skuCount || 0);
      group.records.push(record);
      groups.set(key, group);
    });
    return [...groups.values()].sort((a, b) => `${a.gender}${a.category}`.localeCompare(`${b.gender}${b.category}`, "ko"));
  }, [quoteQueue]);

  useEffect(() => {
    const forced = detailForceSyncRef.current;
    detailForceSyncRef.current = false;
    if (restoringDraftRef.current) {
      restoringDraftRef.current = false;
      if (!forced) return;
    }
    const automatic: DetailImage[] = [];
    const add = (id: string, name: string, slot: SlotImage | null | undefined) => {
      if (slot?.dataUrl) automatic.push({ id: `slot:${id}`, name, dataUrl: slot.dataUrl });
    };
    add("mainWear", "메인착용컷", mainWear);
    add("all", "전체옵션", allOptions);
    variants.forEach(variant => add(`variant:${variant.key}`, `${variant.label} 썸네일`, activeVariantThumbs[variant.key]));
    add("detail", "디테일컷", detailCut);
    add("wear01", "착용컷 01", wear01);
    add("wear02", "착용컷 02", wear02);
    customSlots.forEach((item, index) => add(`custom:${item.id}`, `${item.type === "all" ? "전체옵션" : item.type === "detail" ? "디테일컷" : "착용컷"} 추가 ${index + 1}`, item.slot));
    // 상세페이지를 한 번 만든 뒤에도 5번 칸에 새로 넣은 사진이 목록에 들어오도록 항상 동기화한다.
    // 사용자가 정한 순서는 유지하고, 새 사진만 뒤에 붙이며, 사용자가 목록에서 지운 사진은 다시 넣지 않는다.
    const prev = detailImagesRef.current;
    if (!forced && reregisterModelName && prev.some(item => !item.id.startsWith("slot:"))) return;
    let changed = false;
    {
      const byId = new Map(automatic.map(item => [item.id, item]));
      const kept: DetailImage[] = [];
      prev.forEach(item => {
        if (!item.id.startsWith("slot:")) { kept.push(item); return; }
        const current = byId.get(item.id);
        if (!current) { changed = true; return; }
        if (current.dataUrl !== item.dataUrl || current.name !== item.name) {
          changed = true;
          kept.push({ ...item, name: current.name, dataUrl: current.dataUrl });
        } else kept.push(item);
      });
      const existing = new Set(prev.map(item => item.id));
      const added = automatic.filter(item =>
        !existing.has(item.id) && dismissedDetailSlotsRef.current.get(item.id) !== item.dataUrl);
      if (added.length) changed = true;
      // 목록을 직접 끌어 순서를 바꾸기 전에는 항상 5번 칸 순서(메인착용컷 → 전체옵션 → 옵션 썸네일 → 디테일컷 → 착용컷 → 추가 칸)를 따른다.
      // 직접 바꾼 뒤에는 그 순서를 지키고, 새 사진은 칸 순서상 바로 앞 사진 뒤에 끼워 넣는다.
      const slotOrder = new Map(automatic.map((item, index) => [item.id, index]));
      let next: DetailImage[];
      if (!detailOrderEditedRef.current) {
        const slotItems = [...kept.filter(item => item.id.startsWith("slot:")), ...added].sort((a, b) => (slotOrder.get(a.id) ?? 0) - (slotOrder.get(b.id) ?? 0));
        next = [...slotItems, ...kept.filter(item => !item.id.startsWith("slot:"))];
      } else {
        next = [...kept];
        for (const item of added) {
          const order = slotOrder.get(item.id) ?? 0;
          let at = 0;
          next.forEach((existingItem, index) => { if ((slotOrder.get(existingItem.id) ?? -1) < order && existingItem.id.startsWith("slot:")) at = index + 1; });
          next.splice(at, 0, item);
        }
      }
      if (!changed && next.some((item, index) => item.id !== prev[index]?.id)) changed = true;
      if (changed) {
        detailImagesRef.current = next;
        setDetailImages(next);
      }
    }
    if (changed && detailPreviewRef.current) {
      setDetailMessage("상세페이지 사진 목록이 바뀌었습니다. 반영하려면 780px 상세페이지 만들기를 다시 눌러주세요.");
    }
  }, [mainWear, allOptions, activeVariantThumbs, variants, detailCut, wear01, wear02, customSlots, draftRestoreRevision, detailRestoreRevision, reregisterModelName]);

  const update = (key: keyof Product, rawValue: string) => {
    const value = key === "dimension" || key === "sizes" ? lowercaseUnits(rawValue) : rawValue;
    setProduct(prev => {
      const next = { ...prev, [key]: value };
      if (key === "gender" || key === "category") {
        // 2026-12-22 사용자가 직접 입력한 사이즈·소재·치수는 카테고리·성별을 바꿔도 지우지 않는다.
        // 비어 있거나 이전 카테고리의 '기본값 그대로'일 때만 새 기본값으로 바꾼다.
        const prevSizes = (prev.sizes || "").trim();
        if (!prevSizes || prevSizes === defaultSizes(prev.gender, prev.category).trim()) {
          sizesUserEditedRef.current = false;
          next.sizes = defaultSizes(next.gender, next.category);
        }
        if (!(prev.material || "").trim()) next.material = "써지컬스틸";
      }
      if (key === "category") {
        const prevDim = (prev.dimension || "").trim();
        if (!prevDim || prevDim === defaultDimension(prev.category).trim()) next.dimension = defaultDimension(value);
        next.extraFields = {};
        // colorFamilies는 색상 이름 기준이라 카테고리와 무관 → 유지
      }
      if (key === "gender" && value === "남성") {
        next.colors = "실버";
      }
      // 2026-12-14 성별·카테고리·번호를 바꾸면 모델명 앞 글자(w/m/u+카테고리)를 새로 맞춘다.
      // 직접 다른 형태로 고쳐 둔 모델명(자동 모델명과 숫자 부분이 다름)은 덮어쓰지 않는다.
      const prevAutoTail = buildAutoModel(prev).replace(/^[a-z]+/, "");
      const autoShaped = !prev.modelName?.trim() || prev.modelName.trim().toLowerCase().replace(/^[a-z]+/, "") === prevAutoTail;
      if (!modelLocked && autoShaped && (key === "gender" || key === "category" || key === "modelNo")) {
        next.modelName = buildAutoModel(next);
      }
      return next;
    });
  };

  // 2026-12-29 '빈 번호 넣기': 시트의 모든 상품 탭 + 이 PC의 '저장해 두기' 목록에서 안 쓴 가장 낮은 번호를 넣는다.
  const [nextNoBusy, setNextNoBusy] = useState(false);
  const [nextNoMessage, setNextNoMessage] = useState("");
  const fillNextModelNo = async () => {
    const prefix = buildAutoModel({ ...product, modelNo: "1" }).replace(/\d+$/, "");
    setNextNoBusy(true);
    setNextNoMessage("");
    try {
      const res = await fetch(`/api/google-sheet?action=usedModelNumbers&prefix=${encodeURIComponent(prefix)}`, { cache: "no-store", signal: AbortSignal.timeout(30000) });
      const data = await res.json();
      if (data.error || !Array.isArray(data.used)) throw new Error(data.error || "번호 확인 실패");
      const used = new Set<number>(data.used);
      for (const job of await listSaveJobs().catch(() => [] as ProductSaveJob[])) {
        const match = job.key.match(/^([a-z]+)(\d+)/);
        if (match?.[1] === prefix) used.add(Number(match[2]));
      }
      let next = 1;
      while (used.has(next)) next++;
      setProduct(prev => {
        const filled = { ...prev, modelNo: String(next) };
        return { ...filled, modelName: buildAutoModel(filled) };
      });
    } catch (error) {
      setNextNoMessage(`빈 번호를 확인하지 못했어요. 다시 눌러 주세요. (${error instanceof Error ? error.message : "오류"})`);
    } finally {
      setNextNoBusy(false);
    }
  };

  const updateModel = (value: string) => {
    setProduct(prev => {
      const digits = value.match(/\d+/)?.[0];
      return {
        ...prev,
        modelName: value,
        modelNo: digits || prev.modelNo,
      };
    });
  };

  const updateSizes = (value: string) => {
    sizesUserEditedRef.current = true;
    setProduct(prev => ({ ...prev, sizes: lowercaseUnits(value) }));
  };

  // 2026-12-17 임시저장 불러오기·제품DB·자동입력 등 어디서 들어온 값이든 치수·사이즈의 CM/MM은 소문자로 맞춘다.
  useEffect(() => {
    const dimension = lowercaseUnits(product.dimension || "");
    const sizes = lowercaseUnits(product.sizes || "");
    if (dimension !== (product.dimension || "") || sizes !== (product.sizes || "")) {
      setProduct(prev => ({ ...prev, dimension: lowercaseUnits(prev.dimension || ""), sizes: lowercaseUnits(prev.sizes || "") }));
    }
  }, [product.dimension, product.sizes]);

  // 입력 중 대문자 단위를 소문자로 바꿀 때 글자 수가 같으므로 커서 위치를 그대로 유지한다.
  const keepCaretLowercaseUnits = (input: HTMLInputElement) => {
    const next = lowercaseUnits(input.value);
    if (next !== input.value) {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      input.value = next;
      if (start !== null && end !== null) input.setSelectionRange(start, end);
    }
    return next;
  };

  const fillDimensionFromExistingDetail = async () => {
    const source = detailPreview || (preparedDetail ? await readFile(preparedDetail.file) : "");
    if (!source) {
      setDimensionOcrMessage("기존 상세페이지를 먼저 불러온 뒤 다시 눌러주세요.");
      return;
    }
    setDimensionOcrBusy(true);
    setDimensionOcrMessage("상세페이지에서 치수를 읽고 있습니다...");
    holdDimensionOcrWorkers();
    try {
      const { PSM } = await import("tesseract.js");
      const [workers, image] = await Promise.all([getDimensionPageWorkers(), loadOcrImage(source)]);
      if (!image) throw new Error("상세페이지 그림을 열 수 없습니다.");
      // 2026-12-14 속도: 예전에는 상세페이지 전체(사진 포함)를 한 번에 읽어 오래 걸렸다.
      // 이제 가로 구역으로 나눠 정보표처럼 보이는 구역부터 읽고, 사이즈 치수를 찾으면 나머지 구역은 읽지 않는다.
      const strips = planOcrStrips(image.naturalHeight)
        .map(strip => ({ ...strip, cut: cutOcrStrip(image, strip.y, strip.h) }))
        .filter(strip => strip.cut);
      const order = orderStripsForOcr(strips.map(strip => strip.cut!.score));
      type StripHit = { worker: DimensionOcrWorker; first: ReturnType<typeof extractDimensionFromOcrText>; sizeLine?: { bbox: OcrBox }; y: number; h: number; last: boolean };
      const scan: { hit: StripHit | null; labelOnly: StripHit | null } = { hit: null, labelOnly: null };
      let next = 0;
      let done = 0;
      const readStrip = async (worker: DimensionOcrWorker, canvas: HTMLCanvasElement) => {
        const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
        const lines = (data.blocks || []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
        const sizeLine = lines[findSizeLineIndex(lines.map(line => String(line.text || "").replace(/\s+/g, " ").trim()))];
        return { first: extractDimensionFromOcrText(String(data.text || "")), sizeLine };
      };
      await Promise.all(workers.map(async worker => {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "0" });
        while (!scan.hit && next < order.length) {
          const strip = strips[order[next++]];
          const read = await readStrip(worker, strip.cut!.canvas);
          done += 1;
          if (!scan.hit) setDimensionOcrMessage(`상세페이지에서 치수를 읽고 있습니다... (${done}/${strips.length} 구역)`);
          if (scan.hit) break;
          const found: StripHit = { worker, ...read, y: strip.y, h: strip.h, last: strip.y + strip.h >= image.naturalHeight };
          if (read.first.text) scan.hit = found;
          else if ((read.first.found || read.sizeLine) && !scan.labelOnly) scan.labelOnly = found;
        }
      }).map(run => run.catch(error => { if (!scan.hit) throw error; })));
      const chosen = scan.hit || scan.labelOnly;
      // 사이즈 줄이 구역 아래 끝에 걸쳤으면 다음 줄이 잘렸을 수 있으니 그 주변만 한 번 더 읽는다.
      if (chosen?.sizeLine && !chosen.last && chosen.sizeLine.bbox.y1 > chosen.h - 80) {
        const top = Math.max(0, chosen.y + chosen.sizeLine.bbox.y0 - 80);
        const around = cutOcrStrip(image, top, Math.min(400, image.naturalHeight - top));
        if (around) {
          const reread = await readStrip(chosen.worker, around.canvas);
          if (reread.first.text || reread.sizeLine) Object.assign(chosen, reread, { y: top, h: around.canvas.height });
        }
      }
      const worker = chosen?.worker || workers[0];
      const first = chosen?.first || extractDimensionFromOcrText("");
      const sizeLine = chosen?.sizeLine ? { bbox: { ...chosen.sizeLine.bbox, y0: chosen.sizeLine.bbox.y0 + chosen.y, y1: chosen.sizeLine.bbox.y1 + chosen.y } } : undefined;
      // 상세페이지 전체를 한 번에 읽으면 작은 글씨가 잘못 읽힌다('길이'→'20]', '6cm'→'607').
      // 그래서 사이즈 줄만 잘라 크게 키워 다시 읽고, 단위가 제대로 붙은 결과를 고른다(필요할 때만).
      const results: DimensionParse[] = first.text ? [first] : [];
      // 첫 OCR 결과가 단위까지 그럴듯해도 숫자는 틀릴 수 있다(예: 6cm→8cm).
      // 사이즈 줄은 항상 여러 배율로 다시 읽어 서로 비교한다.
      if (sizeLine) {
        // 숫자 칸('83cm', '6cm')은 한글 글자인식이 cm를 '07'·'00'으로 잘못 읽기 쉬워서, 숫자만 영어 글자인식으로 한 번 더 읽는다.
        const numberWorker = await getDimensionNumberWorker();
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1" });
        for (const scale of [3, 4, 2, 5]) {
          const lineHeight = sizeLine.bbox.y1 - sizeLine.bbox.y0;
          const crop = cropForOcr(image, { ...sizeLine.bbox, x1: image.naturalWidth }, scale, 12, Math.max(6, Math.round(lineHeight * 0.35)));
          if (!crop) break;
          const { data: zoomed } = await worker.recognize(crop, {}, { text: true, blocks: true });
          const zoomedLines = (zoomed.blocks || []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
          const lineTexts = await Promise.all(zoomedLines.map(async line => {
            const words = await Promise.all(line.words.map(async word => {
              if (!/\d/.test(word.text)) return word.text;
              const wordCrop = cropForOcr(crop, word.bbox, 1, 8, 8, 15);
              if (!wordCrop) return word.text;
              const { data: numberData } = await numberWorker.recognize(wordCrop);
              const reread = String(numberData.text || "").trim().replace(/-+$/, "");
              return /^\d+(?:\.\d+)?(?:[~x-]\d+(?:\.\d+)?)*(?:cm|mm),?$/.test(reread) ? reread : word.text;
            }));
            return words.join(" ").replace(/\s+/g, " ").trim();
          }));
          const line = lineTexts[findSizeLineIndex(lineTexts)] || lineTexts.find(item => /\d/.test(item)) || "";
          const parsed = parseDimensionLine(line);
          if (parsed.text) results.push(parsed);
        }
        await worker.setParameters({ preserve_interword_spaces: "0" });
      }
      const best = pickBestDimension(results);
      if (!first.found && !sizeLine) {
        setDimensionOcrMessage("상세페이지에 ‘사이즈’ 항목이 없습니다(색상만 다른 상품 등). 치수 칸은 그대로 두었습니다.");
        return;
      }
      if (!best?.text) {
        setDimensionOcrMessage("사이즈 항목에 cm 같은 치수 숫자가 없어 치수 칸은 그대로 두었습니다. 필요하면 직접 입력해주세요.");
        return;
      }
      const dimensionText = withApproxPrefix(best.text);
      update("dimension", dimensionText);
      setDimensionOcrMessage(best.uncertain.length
        ? `인식 완료: ${dimensionText} · 확인 필요: ${best.uncertain.join(", ")} (글씨가 흐려 숫자를 정확히 못 읽었습니다)`
        : `인식 완료: ${dimensionText}`);
    } catch (error) {
      setDimensionOcrMessage(`치수 인식 실패: ${error instanceof Error ? error.message : "다시 시도해주세요."}`);
    } finally {
      releaseDimensionOcrWorkersLater();
      setDimensionOcrBusy(false);
    }
  };

  const addPhotoFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter(isAccepted);
    if (!files.length) {
      setPhotoMessage("JPG/JPEG/PNG만 업로드할 수 있습니다.");
      return;
    }
    // 2026-12-18 분석 사진은 한 장만 쓴다 → 새 사진이 들어오면 기존 사진을 대신한다.
    const file = files[0];
    const item: ProductPhoto = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      dataUrl: await readPhotoFile(file),
    };
    const replaced = photos.length > 0;
    setPhotos([item]);
    setPhotoMessage(replaced ? "사진을 바꿨습니다." : "");
  };

  // 2026-11-30 칸 어디에 놓아도 받는다. 파일은 그대로, 인터넷 창의 이미지는 주소로 가져온다(막힌 사이트는 안내).
  const dropPhotoData = async (data: DataTransfer) => {
    if (data.files?.length) { await addPhotoFiles(data.files); return; }
    const html = data.getData("text/html");
    const src = html.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] || data.getData("text/uri-list").split("\n").find(line => line && !line.startsWith("#")) || "";
    if (!src) return;
    try {
      const blob = await (await fetch(src)).blob();
      if (!blob.type.startsWith("image/")) throw new Error("not image");
      await addPhotoFiles([new File([blob], `끌어온사진_${Date.now()}.${blob.type === "image/jpeg" ? "jpg" : "png"}`, { type: blob.type })]);
    } catch {
      setPhotoMessage("이 이미지는 끌어오기가 막혀 있습니다. 이미지를 오른쪽 클릭 → '이미지 복사' 후 이 칸에서 Ctrl+V 해주세요.");
    }
  };

  const setPhotoCrop = (id: string, crop: PhotoView) => {
    setPhotos(prev => prev.map(p => p.id === id ? { ...p, crop: isDefaultPhotoView(crop) ? undefined : crop } : p));
  };

  const reorderPhoto = (from: number, to: number) => {
    if (from === to) return;
    setPhotos(prev => {
      const next = [...prev];
      const [m] = next.splice(from, 1);
      next.splice(to, 0, m);
      return next;
    });
  };

  const analyzeImage = async () => {
    if (!photos[0]) {
      setMessage("AI 분석용으로 사용할 제품사진을 먼저 올려주세요. (첫 번째 사진)");
      return;
    }
    setLoading(true);
    setMessage("AI가 첫 번째 사진을 분석하고 있습니다...");
    try {
      const compressed = await compressImageDataUrl(await analysisPhotoDataUrl(photos[0]), 1600, 0.82);
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl: compressed, current: product, categories: categoryNames(productOptions.config) }),
      });
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok) {
        setMessage(
          res.status === 413
            ? "AI 분석용 사진 1장을 지정해주세요. (요청 용량 초과)"
            : `오류: ${data?.error || "AI 분석에 실패했습니다."}`
        );
        return;
      }
      if (!data) {
        setMessage("오류: AI 분석 결과를 해석하지 못했습니다.");
        return;
      }
      setProduct(prev => {
        // 재등록은 제품DB의 실제 값(치수·사이즈·성별·카테고리)을 이미 채워뒀으니, AI의 일반적인
        // 추정값으로 덮어쓰지 않는다. 검색어(keyword)만 참고용으로 갱신한다.
        if ((reregisterModelName && !rocketNewModel) || sheetFilledRef.current) {
          return {
            ...prev,
            keyword: normalizeKeyword(data.keyword || prev.keyword, prev),
          };
        }
        const analyzedGender = data.gender || prev.gender;
        const next = {
          ...prev,
          category: data.category || prev.category,
          gender: analyzedGender,
          material: "써지컬스틸",
          colors: analyzedGender === "남성" ? "실버" : (prev.colors.trim() ? prev.colors : (data.colors || prev.colors)),
          keyword: normalizeKeyword(data.keyword || prev.keyword, {
            ...prev,
            category: data.category || prev.category,
            gender: analyzedGender,
            material: "써지컬스틸",
          }),
          dimension: data.category && data.category !== prev.category && (!(prev.dimension || "").trim() || prev.dimension.trim() === defaultDimension(prev.category).trim())
            ? defaultDimension(data.category)
            : prev.dimension,
        };
        next.modelName = buildAutoModel(next);
        if (!sizesUserEditedRef.current && (!(prev.sizes || "").trim() || prev.sizes.trim() === defaultSizes(prev.gender, prev.category).trim())) {
          next.sizes = defaultSizes(next.gender, next.category);
        }
        return next;
      });
      setAnalysis(data);
      setMessage("AI 사진분석이 완료되었습니다. 기본정보를 확인하세요.");
    } catch (e) {
      setMessage(`오류: ${e instanceof Error ? e.message : "분석 실패"}`);
    } finally {
      setLoading(false);
    }
  };

  // 7번(등록파일 저장 확인)에서 쓴다. 안내 문구는 누른 칸에 보여준다.
  const openModelFolder = async (setStatus: (message: string) => void) => {
    if (!dbHandle) return setStatus("먼저 상품등록자동저장 폴더를 선택해주세요.");
    if (!model || !product.category) return setStatus("카테고리와 모델명을 먼저 확인해주세요.");
    try {
      // 상품등록자동저장\카테고리\모델명 을 연다. 이미 있는 모델 폴더(대소문자 무시)를 먼저 찾는다.
      const existing = await findDbModelDir(dbHandle, model.trim());
      const modelDir = existing?.dir || await ensureProductFolderTree(dbHandle, product.category, model);
      const picker = (window as any).showOpenFilePicker;
      if (typeof picker !== "function") {
        setStatus("이 브라우저에서는 파일 목록 바로가기를 지원하지 않습니다.");
        return;
      }
      await picker({ startIn: modelDir, multiple: false });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setStatus(`오류: ${e instanceof Error ? e.message : "폴더 열기 실패"}`);
    }
  };

  /** 도매꾹 단독 저장용: 상품등록자동저장\\카테고리\\모델명 폴더를 찾거나 만든다(버튼을 누른 직후 맨 처음 불러야 권한 창이 열린다). */
  const getDomeModelDir = async (): Promise<ModelDirResult> => {
    if (!model.trim()) throw new Error("모델명을 먼저 입력해주세요.");
    if (!dbHandle) throw new Error("먼저 상품등록자동저장 폴더를 선택해주세요.");
    if (!(await ensureReadWritePermission(dbHandle))) throw new Error("상품등록자동저장 폴더 쓰기 권한이 필요합니다.");
    const dbRoot = await resolveProductDbRoot(dbHandle);
    if (dbRoot.name !== PRODUCT_DB_FOLDER_NAME) throw new Error(`저장 폴더가 '${PRODUCT_DB_FOLDER_NAME}'가 아닙니다(현재 ${dbRoot.name}). '저장 폴더 바꾸기'에서 전체제품사진 안의 ${PRODUCT_DB_FOLDER_NAME} 폴더를 골라주세요.`);
    const dbModel = await ensureDbModelDir(dbRoot, model.trim(), product.category);
    if (!dbModel) throw new Error("카테고리를 먼저 선택해주세요(모델 폴더를 만들 수 없습니다).");
    return dbModel;
  };

  /** 도매꾹 썸네일만 저장: 지정한 옵션 사진 → 모델명\\도매꾹\\모델명_썸네일.jpg. 시트 저장·원본 이동 없음. */
  const saveDomeThumbOnly = async () => {
    if (domeQuickBusy) return;
    setDomeQuickBusy(true);
    try {
      const dbModel = await getDomeModelDir();
      const slot = domeThumbKey ? getSlotValue(domeThumbKey) : null;
      if (!slot?.dataUrl) throw new Error("먼저 4번 이미지 칸의 사진 카드에서 '도매꾹썸네일'을 눌러 한 장을 골라주세요.");
      const blob = await makeDomeThumbBlob(slot.dataUrl);
      const savedAt = await writeModelFiles(dbModel, DOMEGGOOK_SUBFOLDER_NAME, [{ name: domeThumbName(model.trim()), blob }]);
      setDomeQuickMessage(`도매꾹 썸네일 저장 완료 → ${savedAt}\\${domeThumbName(model.trim())} (다른 파일·시트는 건드리지 않음)`);
    } catch (e) {
      setDomeQuickMessage(`오류: ${e instanceof Error ? e.message : "도매꾹 썸네일 저장 실패"}`);
    } finally {
      setDomeQuickBusy(false);
    }
  };

  /**
   * 2026-12-14 구글시트 이미지 변경(전 탭): 5번 옵션 사진 칸(색상별 'OO 썸네일' 카드, 제품컷)으로
   * 제품DB·재고과다 등 모든 탭에서 같은 상품 줄의 '이미지' 칸만 바꾼다. 먼저 바뀔 줄 목록을 보여 주고 체크한 줄만 바꾼다.
   * 사이트(패킹·피킹·거래처발주)는 제품DB 탭 이미지를 읽으므로 여기서 바꾸면 따라 바뀐다. 도매꾹 썸네일은 건드리지 않는다.
   */
  const sheetImageTargets = () => variants
    .filter(variant => activeVariantThumbs[variant.key]?.dataUrl)
    .map(variant => ({ key: variant.key, modelSku: `${model.trim()}${variant.sku}`, color: variant.color, size: variant.size || "" }));
  const previewSheetImages = async () => {
    if (domeQuickBusy) return;
    if (!model.trim()) return setDomeQuickMessage("오류: 모델명을 먼저 입력해주세요.");
    const targets = sheetImageTargets();
    if (!targets.length) return setDomeQuickMessage("오류: 4번 옵션 사진 칸(색상별 'OO 썸네일' 카드)이 비어 있습니다. 시트에 넣을 제품컷을 넣어 주세요.");
    setDomeQuickBusy(true);
    setSheetImagePick(null);
    setDomeQuickMessage("구글시트 전 탭에서 바꿀 줄을 찾고 있습니다(아직 아무것도 바꾸지 않음)...");
    try {
      const res = await fetch("/api/wms/sheet-image-replace", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", model: model.trim(), targets: targets.map(({ key: _key, ...rest }) => rest), extraModels: [reregisterModelName.trim()].filter(Boolean) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const candidates: SheetImageCandidate[] = data.candidates || [];
      if (!candidates.length) return setDomeQuickMessage(`오류: 구글시트 어느 탭에서도 ${targets.map(t => t.modelSku).join(", ")} 줄을 찾지 못했습니다. 시트는 변경하지 않았습니다.`);
      setSheetImagePick({ candidates, selected: candidates.map((item, index) => item.checked ? index : -1).filter(index => index >= 0), notFound: data.notFound || [] });
      setDomeQuickMessage("아래 목록에서 바꿀 줄을 확인·체크한 뒤 '체크한 줄 이미지 바꾸기'를 눌러 주세요.");
    } catch (e) {
      setDomeQuickMessage(`오류: 구글시트 줄 찾기 실패 (${e instanceof Error ? e.message : "알 수 없는 오류"}) · 시트는 변경하지 않았습니다.`);
    } finally {
      setDomeQuickBusy(false);
    }
  };
  const applySheetImages = async () => {
    const pick = sheetImagePick;
    if (!pick || domeQuickBusy) return;
    const chosen = pick.selected.map(index => pick.candidates[index]).filter(Boolean);
    if (!chosen.length) return setDomeQuickMessage("오류: 바꿀 줄을 하나 이상 체크해 주세요.");
    setDomeQuickBusy(true);
    setDomeQuickMessage(`체크한 ${chosen.length}줄의 이미지 칸만 바꾸고 있습니다...`);
    try {
      const targets = sheetImageTargets();
      const images: Record<string, string> = {};
      for (const sku of [...new Set(chosen.map(item => item.targetSku))]) {
        const target = targets.find(t => t.modelSku === sku);
        const source = target ? activeVariantThumbs[target.key]?.dataUrl : "";
        if (source) images[sku] = await normalizeCoupangImage(source, 1000);
      }
      const res = await fetch("/api/wms/sheet-image-replace", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", model: model.trim(), images, picks: chosen.map(item => ({ tab: item.tab, row: item.row, rowSku: item.rowSku, rowModel: item.rowModel, targetSku: item.targetSku })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setSheetImagePick(null);
      setDomeQuickMessage(`구글시트 이미지 변경 완료 · ${(data.changed || []).join(", ")} · 다른 칸·폴더 파일·도매꾹 썸네일은 그대로 · 바뀌기 전 사진은 숨은 탭 '이미지변경기록'에 보관` + ((data.skipped || []).length ? ` · 건너뜀: ${data.skipped.join(", ")}` : ""));
    } catch (e) {
      setDomeQuickMessage(`오류: ${e instanceof Error ? e.message : "구글시트 이미지 변경 실패"}`);
    } finally {
      setDomeQuickBusy(false);
    }
  };

  /** 도매꾹 분할만 저장: 불러온 기존 상세페이지를 모델명_01.jpg … 조각으로만 도매꾹 폴더에 저장한다. 모델명.jpg·시트·원본 이동 없음. */
  const saveDomeSplitOnly = async (file: File): Promise<string> => {
    try {
      const dbModel = await getDomeModelDir();
      const pieces = await splitDetailImage(file, model.trim());
      const savedAt = await writeModelFiles(dbModel, DOMEGGOOK_SUBFOLDER_NAME, pieces);
      const removed = await removeStaleDetailPieces(dbModel, DOMEGGOOK_SUBFOLDER_NAME, model.trim(), pieces.length);
      return `분할 저장 완료: ${pieces.length}조각(${pieces[0]?.name} ~ ${pieces[pieces.length - 1]?.name}) → ${savedAt}` + (removed.length ? ` · 줄어든 예전 조각 삭제: ${removed.join(", ")}` : "");
    } catch (e) {
      return `오류: ${e instanceof Error ? e.message : "분할 저장 실패"}`;
    }
  };

  // 2026-12-10 도매꾹용 폴더 바로가기: 상품등록자동저장\카테고리\모델명\도매꾹 을 연다(없으면 모델명 폴더, 그것도 없으면 안내만 하고 새로 만들지 않는다).
  const openDomeggookFolder = async (setStatus: (message: string) => void) => {
    const picker = (window as any).showOpenFilePicker;
    if (typeof picker !== "function") return setStatus("이 브라우저에서는 파일 목록 바로가기를 지원하지 않습니다.");
    if (!model.trim()) return setStatus("모델명을 먼저 입력해주세요.");
    if (!dbHandle) return setStatus("먼저 상품등록자동저장 폴더를 선택해주세요.");
    try {
      if (!(await ensureReadWritePermission(dbHandle))) return setStatus("상품등록자동저장 폴더 권한이 필요합니다.");
      const modelDir = await findDbModelDir(dbHandle, model.trim());
      if (!modelDir) return setStatus(`아직 폴더가 없어요. 도매꾹용으로 저장하면 ${product.category || "카테고리"}\\${safeFolderName(model.trim())}\\${DOMEGGOOK_SUBFOLDER_NAME} 폴더가 만들어집니다.`);
      const startIn = await modelDir.dir.getDirectoryHandle(DOMEGGOOK_SUBFOLDER_NAME).catch(() => modelDir.dir);
      await picker({ startIn, multiple: false });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setStatus(`오류: ${e instanceof Error ? e.message : "폴더 열기 실패"}`);
    }
  };

  // 웹페이지는 윈도우 탐색기를 직접 열 수 없어서, 모델 폴더의 전체 경로를 복사해 탐색기·업로드 창 주소칸에 붙여넣게 한다.
  // 브라우저는 선택한 상품등록자동저장 폴더의 전체 경로를 알려주지 않으므로 처음 한 번만 사용자가 입력한다.
  // 쿠팡 대량상품등록 자동 입력: 확장이 견적서·이미지·라벨을 올리고 체크한 뒤 '파일 검증하기'까지 누른다(최종 제출은 직접).
  // 2026-12-17 저장해 둔 경로가 없으면 연결한 폴더가 '상품등록자동저장'일 때 기본 경로를 쓴다(경로 복사 버튼을 먼저 안 눌러도 됨).
  const readProductDbBase = () => {
    let base = "";
    try { base = localStorage.getItem(PRODUCT_DB_PATH_KEY) || ""; } catch { /* 저장공간을 못 쓰면 기본 경로 */ }
    if (!base && (dbHandle?.name || dbFolderName) === "상품등록자동저장") base = DEFAULT_PRODUCT_DB_PATH;
    return base;
  };

  const startAutoRegister = () => {
    if (!model || !product.category || !registrationUploadReady || registrationUploadReady.model !== model) return setAutoRegisterMessage("먼저 '전체 파일 저장'을 끝내 주세요.");
    const base = readProductDbBase();
    if (!base) return setAutoRegisterMessage("먼저 '폴더 경로 복사'를 한 번 눌러 상품등록자동저장 폴더 경로를 입력해 주세요(한 번만).");
    const requestId = `reg_${Date.now()}`;
    const names = registrationUploadReady.files.filter(path => !path.includes("/")).map(path => path.split("/").pop() || path);
    setAutoRegisterMessage("확장에 요청을 보냈습니다. 쿠팡 화면이 새 창으로 열립니다. 견적서를 자동으로 못 넣으면 쿠팡 화면 위 안내대로 직접 놓아 주세요...");
    window.clearTimeout(registerAckTimerRef.current);
    registerAckTimerRef.current = window.setTimeout(() => setAutoRegisterMessage(`오류: ${NO_EXTENSION_MESSAGE}`), 10000);
    window.postMessage({ type: "NOIDB_REGISTER_REQUEST", requestId, folder: `${base.replace(/[\\/]+$/, "")}\\${product.category}\\${model}`, model, files: names }, window.location.origin);
  };

  const copyModelFolderPath = async () => {
    if (!model || !product.category) return setFolderPathMessage("카테고리와 모델명을 먼저 확인해주세요.");
    let base = "";
    try { base = localStorage.getItem(PRODUCT_DB_PATH_KEY) || ""; } catch { /* 저장공간을 못 쓰면 매번 입력 */ }
    const matchesFolder = (path: string) => !dbFolderName || path.split(/[\\/]/).pop() === dbFolderName;
    if (!base || !matchesFolder(base)) {
      const entered = window.prompt(
        `상품등록자동저장 폴더(${dbFolderName || "연결한 폴더"})의 전체 경로를 한 번만 입력해주세요.\n탐색기에서 그 폴더를 열고 주소칸을 복사해 붙여넣으면 됩니다.\n예: G:\\내 드라이브\\전체제품사진\\상품등록자동저장`,
        base,
      );
      const cleaned = String(entered || "").trim().replace(/^"|"$/g, "").replace(/[\\/]+$/, "");
      if (!cleaned) return;
      if (!matchesFolder(cleaned)) return setFolderPathMessage(`입력한 경로의 마지막 폴더가 연결된 상품등록자동저장 폴더(${dbFolderName})와 다릅니다. 다시 눌러 입력해주세요.`);
      base = cleaned;
      try { localStorage.setItem(PRODUCT_DB_PATH_KEY, base); } catch { /* 이번만 사용 */ }
    }
    const fullPath = `${base}\\${product.category}\\${model}`;
    try {
      await navigator.clipboard.writeText(fullPath);
      setFolderPathMessage(`경로를 복사했습니다: ${fullPath} · 업로드 창이나 탐색기(Win+E) 주소칸에 붙여넣으세요.`);
    } catch {
      setFolderPathMessage(`복사하지 못했습니다. 이 경로를 직접 복사해주세요: ${fullPath}`);
    }
  };

  const addUploadPoolFiles = async (fileList: FileList | File[]) => {
    const items: SlotImage[] = [];
    for (const file of Array.from(fileList).filter(isAccepted)) {
      items.push({ dataUrl: await readPhotoFile(file), fileName: file.name });
    }
    setUploadPool(prev => [...prev, ...items]);
  };
  // 2026-11-04 칸 위가 아닌 곳에서 Ctrl+V 하면 복사한 이미지를 5번 사진 목록에 넣는다(입력칸·다른 붙여넣기 패널은 건드리지 않음).
  const addUploadPoolFilesRef = useRef(addUploadPoolFiles);
  addUploadPoolFilesRef.current = addUploadPoolFiles;

  // 2026-11-13 사진선택 화면에서 '현재 등록사진에 추가'를 누르면 5번 사진 목록 맨 앞에 바로 넣는다(이미 있는 사진은 건너뜀).
  // 2026-12-24 목록 안에 내용이 완전히 같은 사진이 여러 장이면 한 장만 남긴다(칸에 들어간 사진은 건드리지 않음). 임시저장을 불러올 때도 적용된다.
  useEffect(() => {
    const seen = new Set<string>();
    const next = uploadPool.filter(item => {
      const key = item.source || item.dataUrl;
      if (!key || item.keepDup) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (next.length !== uploadPool.length) setUploadPool(next);
  }, [uploadPool]);
  const uploadPoolRef = useRef(uploadPool);
  uploadPoolRef.current = uploadPool;
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const tabId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const markActive = () => { try { window.localStorage.setItem(ACTIVE_REGISTRATION_TAB_KEY, tabId); } catch { /* 저장 불가면 무시 */ } };
    const onVisible = () => { if (document.visibilityState === "visible") markActive(); };
    markActive();
    window.addEventListener("focus", markActive);
    document.addEventListener("visibilitychange", onVisible);
    const channel = new BroadcastChannel(ADD_PHOTOS_CHANNEL);
    channel.onmessage = (event: MessageEvent<AddPhotosRequest>) => {
      const request = event.data;
      if (request?.type !== "add" || !Array.isArray(request.photos)) return;
      let active = tabId;
      try { active = window.localStorage.getItem(ACTIVE_REGISTRATION_TAB_KEY) || tabId; } catch { /* 저장 불가면 이 탭이 받는다 */ }
      if (active !== tabId) return;
      const existing = new Set(uploadPoolRef.current.map(item => item.dataUrl));
      const fresh: SlotImage[] = [];
      for (const photo of request.photos) {
        if (!photo?.dataUrl || existing.has(photo.dataUrl)) continue;
        existing.add(photo.dataUrl);
        fresh.push({ dataUrl: photo.dataUrl, fileName: photo.fileName });
      }
      const skipped = request.photos.length - fresh.length;
      if (fresh.length) {
        const freshUrls = new Set(fresh.map(item => item.dataUrl));
        setUploadPool(prev => [...fresh, ...prev.filter(item => !freshUrls.has(item.dataUrl))]);
        setPhotoMessage(`사진선택에서 ${fresh.length}장을 4번 사진 목록 맨 앞에 추가했습니다.${skipped ? ` (이미 있는 ${skipped}장은 건너뜀)` : ""}`);
      }
      const ack: AddPhotosAck = { type: "ack", requestId: request.requestId, added: fresh.length, skipped };
      channel.postMessage(ack);
    };
    return () => {
      window.removeEventListener("focus", markActive);
      document.removeEventListener("visibilitychange", onVisible);
      channel.close();
    };
  }, []);
  // 2026-11-30 1번 제품사진(AI 분석용) 칸: 이 칸 위에 마우스가 있거나 이 칸을 마지막으로 눌렀을 때 Ctrl+V 하면 여기로 들어간다.
  // 아래 업로드풀 붙여넣기보다 먼저 등록되어 있어야 하므로(둘 다 document 이벤트) 반드시 그 앞에 둔다.
  const addPhotoFilesRef = useRef(addPhotoFiles);
  addPhotoFilesRef.current = addPhotoFiles;
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => { photoAreaArmed.current = Boolean(photoAreaRef.current?.contains(event.target as Node)); };
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return;
      if (!photoAreaHovered.current && !photoAreaArmed.current) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest("input,textarea,select,[contenteditable='true']")) return;
      const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith("image/"));
      if (!images.length) return;
      event.preventDefault();
      const named = images.map((file, index) => file.name && !/^image\.(png|jpe?g)$/i.test(file.name) ? file : new File([file], `붙여넣기_${Date.now()}_${index + 1}.${file.type === "image/jpeg" ? "jpg" : "png"}`, { type: file.type }));
      void addPhotoFilesRef.current(named);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("paste", onPaste);
    };
  }, []);
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.closest("input,textarea,select,[contenteditable='true']"))) return;
      const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith("image/"));
      if (!images.length) return;
      event.preventDefault();
      const named = images.map((file, index) => file.name && !/^image\.(png|jpe?g)$/i.test(file.name) ? file : new File([file], `붙여넣기_${Date.now()}_${index + 1}.${file.type === "image/jpeg" ? "jpg" : "png"}`, { type: file.type }));
      void addUploadPoolFilesRef.current(named);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const openUploadPoolPicker = async () => {
    try {
      if (dbHandle && model && product.category) {
        const modelDir = await ensureProductFolderTree(dbHandle, product.category, model);
        const picker = (window as any).showOpenFilePicker;
        if (typeof picker === "function") {
          const handles = await picker({
            startIn: modelDir,
            multiple: true,
            types: [{ description: "상품 이미지", accept: { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"] } }],
          });
          const files = await Promise.all(handles.map((handle: any) => handle.getFile()));
          await addUploadPoolFiles(files);
          return;
        }
      }
      uploadPoolInputRef.current?.click();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setPhotoMessage(`오류: ${e instanceof Error ? e.message : "이미지 선택 실패"}`);
    }
  };

  const resetCoupangImages = () => {
    setDraftRestoreRevision(value => value + 1);
    setMainWear(null);
    setAllOptions(null);
    variantSlotMemory.current = createVariantSlotMemory<SlotImage>();
    setOptionThumbs({});
    setVariantThumbs({});
    Object.keys(variantUploadRevision.current).forEach(key => { variantUploadRevision.current[key] += 1; });
    setExtra01(null);
    setExtra02(null);
    setExtra03(null);
    setDetailCut(null);
    setWear01(null);
    setWear02(null);
    setCustomSlots([]);
    setUploadPool([]);
    setAdjustKey("");
    setAdjustPreview("");
    setDetailPreview("");
    setMessage("쿠팡 등록 이미지를 초기화했습니다.");
  };

  const resetAll = () => {
    if (!window.confirm("기본값을 제외한 입력값과 업로드 이미지를 모두 초기화할까요?")) return;
    try { localStorage.removeItem(LAST_OPEN_MODEL_KEY); localStorage.removeItem(PHOTO_SELECT_RETURN_KEY); localStorage.removeItem(PRODUCT_INFO_STORAGE_KEY); } catch { /* 무시 */ }
    // 2026-12-24 주소의 ?newPhotoModel·reregisterModel·rocketModel이 남아 있으면 새로고침 때 같은 상품 사진·정보가 다시 채워져 초기화가 안 됐다. 주소에서 뺀다.
    try {
      const url = new URL(window.location.href);
      ["newPhotoModel", "reregisterModel", "reregisterSku", "rocketModel", "openDraft"].forEach(key => url.searchParams.delete(key));
      window.history.replaceState(null, "", url.pathname + (url.search || "") + url.hash);
    } catch { /* 무시 */ }
    setProduct({ ...DEFAULT_PRODUCT });
    setTitleBackup("");
    setTagsBackup("");
    sizesUserEditedRef.current = false;
    setPhotos([]);
    setPhotoMessage("");
    setAnalysis({});
    resetCoupangImages();
    setDetailImages([]);
    detailOrderEditedRef.current = false;
    dismissedDetailSlotsRef.current.clear();
    setDetailMessage("");
    setExportMessage("");
    setBatchStatus("");
    setBatchMode("actual");
    setDbSavedFiles([]);
    localStorage.removeItem(DRAFT_STORAGE_KEY);
    localStorage.removeItem(LAURA_DRAFT_STORAGE_KEY);
    localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
    setMessage("전체 입력값을 기본값으로 초기화했습니다.");
  };

  const loadQuoteQueue = async () => {
    setQuoteQueueBusy("목록");
    try {
      const response = await fetch("/api/google-sheet?action=quoteQueueList", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "견적서 대기목록 조회 실패");
      const records: QuoteQueueRecord[] = Array.isArray(data.records) ? data.records : [];
      setQuoteQueue(records);
      if (data.configured === false) setExportMessage("Google 시트 연결 후 견적서 대기목록을 사용할 수 있습니다.");
      void loadQuoteThumbs(records);
    } catch (error) {
      setExportMessage(`오류: ${error instanceof Error ? error.message : "견적서 대기목록 조회 실패"}`);
    } finally {
      setQuoteQueueBusy("");
    }
  };

  // 대기목록 모델의 대표 사진을 제품DB 이미지 칸에서 찾는다(사진이 아직 없는 모델만, 화면은 기다리지 않음).
  const loadQuoteThumbs = async (records: QuoteQueueRecord[]) => {
    const wanted = new Set(records.map(record => String(record.model || "").trim().toLowerCase()).filter(Boolean));
    const known: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem("noidb-quote-thumbs") || "{}"); } catch { return {}; } })();
    if (![...wanted].some(model => !known[model])) return;
    try {
      const response = await fetch("/api/wms/product-catalog", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.items)) return;
      const next: Record<string, string> = {};
      for (const item of data.items as { modelName?: string; imageUrl?: string }[]) {
        const model = String(item.modelName || "").trim().toLowerCase();
        if (wanted.has(model) && !next[model] && item.imageUrl) next[model] = String(item.imageUrl);
      }
      wanted.forEach(model => { if (!next[model] && known[model]) next[model] = known[model]; });
      localStorage.setItem("noidb-quote-thumbs", JSON.stringify(next));
      setQuoteThumbs(next);
    } catch { /* 사진은 없어도 상품명으로 구분할 수 있다 */ }
  };

  useEffect(() => {
    const missing = quoteQueue.map(record => String(record.model || "").trim()).filter(model => model && !quoteThumbs[model.toLowerCase()] && !quoteSnapThumbs[model.toLowerCase()]);
    if (!missing.length) return;
    let cancelled = false;
    void (async () => {
      const found: Record<string, string> = {};
      for (const model of missing) {
        try {
          const record = (await getQuoteSnapshot(model)) || (await getProductDraft(model));
          const image = record ? draftPreview(record).image : "";
          if (image) found[model.toLowerCase()] = image;
        } catch { /* 이 컴퓨터에 보관본이 없으면 '사진 없음'으로 둔다 */ }
      }
      if (!cancelled && Object.keys(found).length) setQuoteSnapThumbs(current => ({ ...current, ...found }));
    })();
    return () => { cancelled = true; };
  }, [quoteQueue, quoteThumbs, quoteSnapThumbs]);

  // 페이지를 다시 열어도 마지막 대기목록을 자동으로 표시한다. 버튼은 수동 새로고침용으로 남긴다.
  useEffect(() => {
    try { setQuoteThumbs(JSON.parse(localStorage.getItem("noidb-quote-thumbs") || "{}")); } catch { /* 없으면 새로 찾는다 */ }
    void listQuotePreviousModels().then(setQuotePrevModels).catch(() => undefined);
    void loadQuoteQueue();
  // 최초 화면 진입 시 한 번만 불러온다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const downloadQuoteGroup = async (group: { key: string; gender: string; category: string; skuCount: number; records: QuoteQueueRecord[] }) => {
    setQuoteQueueBusy(group.key);
    setExportArea("quote");
    setExportMessage(`${group.gender} ${group.category} 최신 대기목록을 확인하고 있습니다...`);
    try {
      // 화면에 표시된 목록이 오래되었더라도 항상 Google 시트의 최신 내용으로 생성합니다.
      const queueResponse = await fetch(`/api/google-sheet?action=quoteQueueList&t=${Date.now()}`, { cache: "no-store" });
      const queueData = await queueResponse.json();
      if (!queueResponse.ok || queueData.error) {
        throw new Error(queueData.error || "최신 견적서 대기목록 조회 실패");
      }
      const latestRecords = (Array.isArray(queueData.records) ? queueData.records : [])
        .filter((record: QuoteQueueRecord) => record.gender === group.gender && record.category === group.category);
      if (!latestRecords.length) throw new Error("이 카테고리의 견적서 대기목록이 비어 있습니다.");
      setQuoteQueue(Array.isArray(queueData.records) ? queueData.records : []);
      const registered = await syncRegisteredModels().catch(() => readRegisteredModels());
      setRegisteredModels(registered);
      const todo: QuoteQueueRecord[] = notRegistered<QuoteQueueRecord>(latestRecords, registered);
      if (!todo.length) throw new Error("이 묶음은 모두 '✓등록됨'이라 견적서에 넣을 상품이 없습니다.");
      const skipped = modelCount(latestRecords) - modelCount(todo);
      const skippedNote = skipped ? ` (등록됨 ${skipped}모델은 뺐습니다)` : "";
      const latestSkuCount = todo.reduce(
        (sum: number, record: QuoteQueueRecord) => sum + Number(record.skuCount || 0),
        0
      );
      setExportMessage(`${group.gender} ${group.category} 최신 정보로 묶음 견적서를 만들고 있습니다...`);
      const response = await requestQuote({ payloads: todo.map((record: QuoteQueueRecord) => record.payload), saveToDrive: true });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "묶음 견적서 생성 실패");
      }
      const encodedName = response.headers.get("X-Download-Name") || "";
      const name = encodedName ? decodeURIComponent(encodedName) : `견적서_${group.gender}_${group.category}.${latestSkuCount > 1000 ? "zip" : "xlsx"}`;
      const blob = await response.blob();
      const summary = `${group.gender} ${group.category} · ${modelCount(todo)}모델 · ${latestSkuCount.toLocaleString()} SKU${skippedNote}`;
      // 2026-11-13: 서버가 G:\내 드라이브\전체제품사진\상품등록자동저장\<카테고리> 폴더에 자동 저장했으면 저장창·다운로드 없이 완료 문구만 보여 준다.
      if (response.headers.get("X-NOIDB-Drive-Saved") === "true") {
        const driveFolder = decodeURIComponent(response.headers.get("X-NOIDB-Drive-Folder") || `전체제품사진\\상품등록자동저장\\${group.category}`);
        const savedName = decodeURIComponent(response.headers.get("X-NOIDB-Drive-File-Name") || name);
        setExportMessage(withQuoteTemplateNote(`${summary} 묶음 견적서가 G:\\내 드라이브\\${driveFolder} 에 자동저장되었습니다. (${savedName})`));
        return;
      }
      const driveWarning = response.headers.get("X-NOIDB-Drive-Save-Warning");
      if (driveWarning) setExportMessage(withQuoteTemplateNote(`${decodeURIComponent(driveWarning)} 대신 아래 방식으로 저장합니다.`));
      if (dbHandle && await ensureReadWritePermission(dbHandle)) {
        const savedPath = await writeCategoryFile(dbHandle, group.category, name, blob);
        // 카테고리 폴더 원본 저장과 별도로 검수용 사본을 브라우저 다운로드에도 보냅니다.
        // 브라우저 다운로드 목록에서 누르면 Excel로 바로 열 수 있습니다.
        downloadBlobFile(blob, name);
        setExportMessage(withQuoteTemplateNote(`${group.gender} ${group.category} · ${modelCount(todo)}모델 · ${latestSkuCount.toLocaleString()} SKU 최신 묶음 견적서 저장 완료${skippedNote} → ${savedPath} · 검수용 파일도 다운로드했습니다. 브라우저 다운로드 목록에서 눌러 Excel로 여세요.`));
      } else {
        downloadBlobFile(blob, name);
        setExportMessage(withQuoteTemplateNote(`${group.gender} ${group.category} · ${modelCount(todo)}모델 · ${latestSkuCount.toLocaleString()} SKU 최신 묶음 견적서 다운로드 완료${skippedNote} · 상품등록자동저장 폴더를 선택하면 ${group.category} 폴더에 바로 저장됩니다.`));
      }
    } catch (error) {
      setExportMessage(`오류: ${error instanceof Error ? error.message : "묶음 견적서 생성 실패"}`);
    } finally {
      setQuoteQueueBusy("");
    }
  };

  /** 2026-12-17 묶음 견적서로 쿠팡 대량등록 자동 입력: 묶음에 든 모든 모델의 이미지·라벨을 올리고 '파일 검증하기'까지 확장이 진행한다. */
  const autoRegisterGroup = async (group: { key: string; gender: string; category: string; models: number; skuCount: number; records: QuoteQueueRecord[] }, skipConfirm = false, only?: Set<string>): Promise<{ ok: boolean; message: string }> => {
    const fail = (message: string) => { setExportMessage(message); return { ok: false, message }; };
    setExportArea("quote");
    if (!dbHandle) return fail("먼저 상품등록자동저장 폴더를 선택해주세요.");
    const base = readProductDbBase();
    if (!base) return fail("먼저 모델 화면의 '폴더 경로 복사'를 한 번 눌러 상품등록자동저장 폴더 경로(예: G:\\내 드라이브\\전체제품사진\\상품등록자동저장)를 입력해 주세요(한 번만).");
    setQuoteQueueBusy(group.key);
    try {
      if (!(await ensureReadWritePermission(dbHandle))) throw new Error("상품등록자동저장 폴더 권한이 필요합니다.");
      const root = await resolveProductDbRoot(dbHandle);
      setExportMessage(`${group.gender} ${group.category} 최신 대기목록을 확인하고 있습니다...`);
      const queueResponse = await fetch(`/api/google-sheet?action=quoteQueueList&t=${Date.now()}`, { cache: "no-store" });
      const queueData = await queueResponse.json();
      if (!queueResponse.ok || queueData.error) throw new Error(queueData.error || "최신 견적서 대기목록 조회 실패");
      const latest: QuoteQueueRecord[] = (Array.isArray(queueData.records) ? queueData.records : []).filter((record: QuoteQueueRecord) => record.gender === group.gender && record.category === group.category && (!only || only.has(jobKey(record.model))));
      if (!latest.length) throw new Error("이 카테고리의 견적서 대기목록이 비어 있습니다.");
      // 2026-12-17 이미 쿠팡에 올린 모델은 빼고 새 모델만 올린다(중복 등록 방지).
      // 다른 PC에서 올린 기록까지 확인하지 못하면 중복 등록을 막기 위해 멈춘다.
      const alreadyRegistered = await syncRegisteredModels().catch(() => { throw new Error("다른 PC의 등록 기록을 확인하지 못해 멈췄습니다. 잠시 뒤 다시 눌러 주세요."); });
      setRegisteredModels(alreadyRegistered);
      const todo: QuoteQueueRecord[] = notRegistered<QuoteQueueRecord>(latest, alreadyRegistered);
      if (!todo.length) throw new Error("올릴 것이 없습니다. 이 묶음은 모두 쿠팡에 올린 모델이에요(회색 '✓등록됨'). 다시 올리려면 그 모델을 저장 당시 화면에서 다시 저장해 주세요.");
      const skipped = modelCount(latest) - modelCount(todo);
      const rows = todo.reduce((sum, record) => sum + Number(record.skuCount || 0), 0);
      if (!skipConfirm && !window.confirm(`${group.gender} ${group.category} 새 상품 ${modelCount(todo).toLocaleString()}모델 · ${rows.toLocaleString()} SKU행을 쿠팡 대량등록에 자동으로 올립니다.\n${skipped ? `(✓등록됨 ${skipped.toLocaleString()}모델은 빼고 올립니다)\n` : ""}마지막에 '파일 검증하기'까지 눌러, 검증이 끝나면 실제 등록이 진행됩니다.\n계속할까요?`)) {
        return fail("쿠팡 자동 입력을 취소했습니다.");
      }
      const result = await runBundleRegistration({
        gender: group.gender, category: group.category, base, root,
        records: todo.map(record => ({ model: record.model, skuCount: Number(record.skuCount || 0), payload: record.payload })),
        makeQuote: payloads => requestQuote({ payloads, saveToDrive: true }),
        progress: message => setExportMessage(message),
        sendToExtension: request => new Promise(resolve => {
          const requestId = `reg_${Date.now()}`;
          const timer = window.setTimeout(() => { if (bundleWaitRef.current?.requestId === requestId) { bundleWaitRef.current = null; resolve({ status: "error", message: "40분 안에 끝나지 않아 기다리기를 멈췄습니다. 쿠팡 창 상태를 확인해 주세요." }); } }, 40 * 60 * 1000);
          bundleWaitRef.current = { requestId, resolve: r => { window.clearTimeout(timer); resolve(r); } };
          window.clearTimeout(registerAckTimerRef.current);
          registerAckTimerRef.current = window.setTimeout(() => {
            if (bundleWaitRef.current?.requestId !== requestId) return;
            window.clearTimeout(timer);
            bundleWaitRef.current = null;
            resolve({ status: "error", message: NO_EXTENSION_MESSAGE });
          }, 10000);
          window.postMessage({ type: "NOIDB_REGISTER_REQUEST", requestId, ...request }, window.location.origin);
        }),
      });
      setRegisteredModels(readRegisteredModels());
      setExportMessage(`${result.ok ? "" : "오류: "}${result.message}`);
      return result;
    } catch (error) {
      return fail(`오류: ${error instanceof Error ? error.message : "묶음 자동 입력 실패"}`);
    } finally {
      bundleWaitRef.current = null;
      setQuoteQueueBusy("");
    }
  };

  // 2026-12-29 올릴 것이 있는 묶음을 확인 한 번 뒤 차례로 올린다('✓등록됨'은 뺀다).
  const [autoAllRunning, setAutoAllRunning] = useState(false);
  // only를 주면 그 모델들만 올린다('모두 파일 만들기' 뒤 화면의 '쿠팡에 올리기' 버튼이 확인이라 확인창은 띄우지 않는다).
  const autoRegisterAll = async (only?: Set<string>) => {
    let groups = quoteGroups.filter(group => notRegistered(group.records, registeredModels).length);
    setExportArea("quote");
    const done = (message: string) => { setExportMessage(message); return message; };
    if (only) {
      try {
        const response = await fetch(`/api/google-sheet?action=quoteQueueList&t=${Date.now()}`, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.records)) throw new Error(data.error || "견적서 대기목록 조회 실패");
        const map = new Map<string, (typeof groups)[number]>();
        for (const record of data.records as QuoteQueueRecord[]) {
          if (!only.has(jobKey(record.model))) continue;
          const key = `${record.gender}\u0000${record.category}`;
          const group = map.get(key) || { key, gender: record.gender, category: record.category, models: 0, modelNames: [], skuCount: 0, records: [] };
          group.records.push(record);
          map.set(key, group);
        }
        groups = [...map.values()];
      } catch (e) {
        return done(`오류: ${e instanceof Error ? e.message : "견적서 대기목록 조회 실패"}`);
      }
    }
    if (!groups.length) return done(only ? "오류: 방금 만든 상품이 견적서 대기목록에 없습니다. '대기목록 불러오기'로 확인해 주세요." : "올릴 것이 없습니다. 모두 '✓등록됨'입니다.");
    if (!only && !window.confirm(`아래 ${groups.length}개 묶음을 차례로 쿠팡 대량등록에 올립니다.\n\n${groups.map(group => `· ${group.gender} ${group.category}: ${modelCount(notRegistered(group.records, registeredModels))}모델`).join("\n")}\n\n묶음마다 '파일 검증하기'까지 눌러, 검증이 끝나면 실제 등록이 진행됩니다.\n계속할까요?`)) return "";
    setAutoAllRunning(true);
    const results: string[] = [];
    let failed = false;
    try {
      for (const [index, group] of groups.entries()) {
        const result = await autoRegisterGroup(group, true, only);
        results.push(`${group.gender} ${group.category}: ${result.ok ? "올림" : result.message}`);
        if (result.ok) continue;
        failed = true;
        // 쿠팡에 올리기 전에 멈춘 묶음(사진·견적서 문제)만 건너뛰고 다음으로 간다. 쿠팡 창에서 멈춘 것은 확인이 필요해 여기서 그친다.
        if (/올리기 전에 멈췄|견적서 생성 실패|견적서를 드라이브에|90초 안에|이미 제출한 묶음|올릴 것이 없습니다/.test(result.message)) continue;
        const rest = groups.slice(index + 1);
        if (rest.length) results.push(`남은 묶음 ${rest.length}개는 올리지 않았습니다(${rest.map(item => `${item.gender} ${item.category}`).join(", ")}). 쿠팡 창을 확인한 뒤 다시 눌러 주세요.`);
        break;
      }
      return done(`${failed ? "오류: " : ""}${results.join(" / ")}`);
    } finally {
      setAutoAllRunning(false);
    }
  };

  // 2026-12-29 '모두 파일 만들기'는 끝나면 바로 쿠팡에 올린다. 여기에는 올리지 못하고 남은 상품만 보인다(다시 올리기 버튼).
  const [uploadReady, setUploadReady] = useState<{ models: string[]; excluded: string[] } | null>(null);
  const uploadMade = async (models: string[], keep: string[], excluded: string[], summary = "") => {
    const before = summary ? `${summary} · ` : "";
    setUploadReady(null);
    setBatchStatus(`${before}쿠팡에 올리고 있습니다... 진행 상황은 아래 묶음 견적서 칸에 보입니다.`);
    const message = await autoRegisterAll(new Set(models.map(jobKey)));
    const registered = readRegisteredModels();
    const left = [...new Set([...keep, ...models])].filter(name => !(jobKey(name) in registered));
    setUploadReady(left.length ? { models: left, excluded } : null);
    setBatchStatus(`${before}${message}`);
  };

  const openQuoteCategoryFolder = async (group: { category: string }) => {
    setExportArea("quote");
    if (!dbHandle) {
      setExportMessage("먼저 상품등록자동저장 폴더를 선택해주세요.");
      return;
    }
    try {
      if (!(await ensureReadWritePermission(dbHandle))) throw new Error("상품등록자동저장 폴더 권한이 필요합니다.");
      // 2026-12-11: 폴더를 새로 만들지 않는다. 상품등록자동저장\카테고리 를 열고, 없으면 상품등록자동저장을 연다.
      const root = await resolveProductDbRoot(dbHandle);
      if (root !== dbHandle) setDbHandle(root);
      const categoryDir = await root.getDirectoryHandle(group.category).catch(() => null);
      if (!categoryDir) setExportMessage(`${root.name} 안에 아직 ${group.category} 폴더가 없어 ${root.name} 폴더를 엽니다. 묶음 견적서를 다운로드하면 ${group.category} 폴더가 생깁니다.`);
      const picker = (window as any).showOpenFilePicker;
      if (typeof picker !== "function") {
        setExportMessage("이 브라우저에서는 폴더 파일 목록 바로가기를 지원하지 않습니다.");
        return;
      }
      const handles = await picker({
        startIn: categoryDir || root,
        multiple: false,
        types: [{
          description: "Excel 견적서",
          accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] },
        }],
      });
      const selected = handles?.[0] as FileSystemFileHandle | undefined;
      if (!selected) return;
      const file = await selected.getFile();
      // 브라우저 보안상 로컬 Excel을 직접 실행할 수 없으므로, 선택한 파일을 다운로드 목록에
      // 전달합니다. 사용자는 브라우저 다운로드 항목을 눌러 Excel로 바로 열 수 있습니다.
      downloadBlobFile(file, file.name);
      setExportMessage(`${file.name}을(를) 열 수 있도록 다운로드했습니다. 브라우저의 다운로드 항목에서 파일을 누르면 Excel로 열립니다.`);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setExportMessage(`오류: ${error instanceof Error ? error.message : "견적서 저장 폴더 열기 실패"}`);
    }
  };

  const clearQuoteGroup = async (group: { key: string; gender: string; category: string; records: QuoteQueueRecord[] }) => {
    if (!window.confirm(`${group.gender} ${group.category} 대기목록 ${group.records.length}모델을 비울까요? 견적서를 다운로드하고 쿠팡 업로드까지 확인한 뒤 비우세요.`)) return;
    setQuoteQueueBusy(group.key);
    try {
      const response = await postGoogleSheet({ action: "quoteQueueClear", gender: group.gender, category: group.category });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "견적서 대기목록 비우기 실패");
      setExportMessage(`${group.gender} ${group.category} 대기목록 ${Number(data.cleared || 0).toLocaleString()}모델을 비웠습니다.`);
      void deleteQuoteSnapshots(group.records.map(record => record.model)).catch(() => undefined);
      await loadQuoteQueue();
    } catch (error) {
      setExportMessage(`오류: ${error instanceof Error ? error.message : "견적서 대기목록 비우기 실패"}`);
    } finally {
      setQuoteQueueBusy("");
    }
  };

  // 2026-11-11 묶음 견적서 대기목록 전체 삭제: 모든 성별·카테고리 묶음을 한 번에 비운다(상품DB 제품 정보는 그대로).
  const clearAllQuoteGroups = async () => {
    if (!quoteGroups.length) return;
    const modelTotal = quoteGroups.reduce((sum, group) => sum + group.models, 0);
    if (!window.confirm(`묶음 견적서 대기목록 전체(${quoteGroups.length}개 묶음 · ${modelTotal.toLocaleString()}모델)를 비울까요?\n견적서를 다운로드하고 쿠팡 업로드까지 확인한 뒤 비우세요. 상품DB의 제품 정보는 삭제되지 않습니다.`)) return;
    setQuoteQueueBusy("전체삭제");
    try {
      let cleared = 0;
      for (const group of quoteGroups) {
        const response = await postGoogleSheet({ action: "quoteQueueClear", gender: group.gender, category: group.category });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(`${group.gender} ${group.category}: ${data.error || "비우기 실패"}`);
        cleared += Number(data.cleared || 0);
      }
      setExportMessage(`묶음 견적서 대기목록 전체를 비웠습니다. (${cleared.toLocaleString()}모델)`);
      void deleteQuoteSnapshots(quoteGroups.flatMap(group => group.records.map(record => record.model))).catch(() => undefined);
    } catch (error) {
      setExportMessage(`오류: ${error instanceof Error ? error.message : "대기목록 전체 삭제 실패"}`);
    } finally {
      try { await loadQuoteQueue(); } catch { /* 불러오기 실패는 무시 */ }
      setQuoteQueueBusy("");
    }
  };

  /** 2026-12-17 묶음 견적서 칩의 상품명을 누르면 그 모델을 '전체 파일 저장'하던 순간의 화면을 다시 연다. 보관본이 없으면 임시저장을 열고 대기목록과 달라진 항목을 알려 준다. previous=true면 덮어쓰기 직전의 이전 보관본을 연다. */
  const openQuoteSnapshot = async (modelName: string, previous = false) => {
    const show = (text: string) => { setExportArea("quote"); setExportMessage(text); };
    if (batchBusy) { show("전체 파일 저장이 진행 중이에요. 저장이 끝난 뒤에 눌러 주세요. (저장 도중에 화면을 바꾸면 다른 모델 정보가 섞일 수 있어요.)"); return; }
    try {
      const snapshot = previous ? await getQuotePrevious(modelName) : await getQuoteSnapshot(modelName);
      const fallback = snapshot || previous ? null : await getProductDraft(modelName).catch(() => null);
      const target = snapshot || fallback;
      if (!target) {
        show(`${modelName}: ${previous ? "이전 보관본" : "저장 당시 화면도 임시저장도"} 이 컴퓨터에서 찾지 못해 화면을 바꾸지 않았어요. 다른 컴퓨터에서 저장한 상품이면 그 컴퓨터에서 눌러 주세요.`);
        return;
      }
      // 지금 작업하던 화면이 있으면 사라지지 않게 먼저 이 기기 임시저장에 넣어 둔다.
      if (model) { try { await saveProductDraft(buildDraftRecord("견적서·이전 보관본 열기 직전 자동 보관")); void refreshDrafts(); } catch { /* 저장이 안 돼도 불러오기는 계속 */ } }
      loadDraft(target);
      let note = "";
      if (!snapshot) {
        // 보관본이 없는 옛 저장: 임시저장 값을 대기목록(저장 당시 내용)과 비교해 알려 준다.
        const saved = quoteQueue.find(item => String(item.model || "").trim().toLowerCase() === modelName.trim().toLowerCase())?.payload;
        const data = target.data as any;
        const diffs = saved ? diffQuotePayload(saved, { title: data?.title, tags: data?.tags, product: data?.product }) : [];
        note = !saved ? " (대기목록에서 비교할 내용을 찾지 못했어요.)"
          : diffs.length ? `\n대기목록(저장 당시)과 달라진 항목 ${diffs.length}개:\n- ${diffs.join("\n- ")}\n(사진은 비교하지 않았어요.)`
          : " 대기목록 내용과 같아요(사진은 비교하지 않았어요).";
      }
      setDraftStatus(snapshot
        ? `${modelName} ${previous ? "덮어쓰기 직전(이전)" : "전체 파일 저장 당시"} 화면을 불러왔습니다. (지금까지 작업하던 화면은 임시저장 목록에 넣어 두었습니다.)`
        : `${modelName}: 저장 당시 보관본이 아직 없어(이전에 저장한 상품) 임시저장을 열었습니다.${note}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      show(`저장 당시 화면 불러오기 실패: ${error instanceof Error ? error.message : "다시 시도해주세요."}`);
    }
  };

  const deleteQuoteModel = async (modelName: string) => {
    if (!window.confirm(`${modelName}을(를) 묶음 견적서 대기목록에서 삭제할까요?\n상품DB의 제품 정보는 삭제되지 않습니다.`)) return;
    setQuoteQueueBusy(`삭제:${modelName}`);
    try {
      const response = await postGoogleSheet({ action: "quoteQueueDeleteModel", model: modelName });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "모델 삭제 실패");
      setExportMessage(`${modelName}을(를) 묶음 견적서 대기목록에서 삭제했습니다.`);
      void deleteQuoteSnapshots([modelName]).catch(() => undefined);
      await loadQuoteQueue();
    } catch (error) {
      setExportMessage(`오류: ${error instanceof Error ? error.message : "모델 삭제 실패"}`);
    } finally {
      setQuoteQueueBusy("");
    }
  };

  /** 칸에서 빠진 사진(삭제·덮어쓰기·칸 삭제)은 지우지 않고 위쪽 이미지 목록으로 되돌린다. */
  // 2026-11-13 칸에서 편집(확대·이동·밝기)하던 중 삭제하면 편집본이 아니라 맨 처음 원본이 목록으로 돌아간다.
  const poolOriginal = (slot: SlotImage): SlotImage => {
    const dataUrl = slot.originDataUrl || slot.source || slot.dataUrl;
    const original: SlotImage = { dataUrl, fileName: slot.fileName };
    if (slot.source && slot.source !== dataUrl) original.source = slot.source;
    return original;
  };

  // 2026-11-30 목록에서 칸으로 끌어간 사진이 다시 목록으로 돌아올 때 맨 끝이 아니라 원래 자리로 돌아가게 한다.
  // 끌어갈 때 "원래 몇 번째였고 바로 다음 사진이 무엇이었는지"를 사진별로 기억해 둔다.
  const poolOriginRef = useRef<Map<string, { index: number; nextUrl?: string }>>(new Map());
  const insertIntoPool = (list: SlotImage[], original: SlotImage): SlotImage[] => {
    if (list.some(item => item.dataUrl === original.dataUrl)) return list;
    const origin = poolOriginRef.current.get(original.dataUrl);
    if (!origin) return [...list, original];
    let at = origin.nextUrl ? list.findIndex(item => item.dataUrl === origin.nextUrl) : -1;
    if (at < 0) at = Math.min(origin.index, list.length);
    return [...list.slice(0, at), original, ...list.slice(at)];
  };

  /** 2026-12-24 '보관' 버튼: 누른 사진 한 장만 이 PC에 보관한다. 전체 파일 저장 때 모델명 폴더\\AI편집본에 저장된다. */
  const keepPhoto = async (slot: SlotImage | null | undefined) => {
    if (!slot?.dataUrl) return;
    if (!model.trim()) { setPhotoMessage("모델명을 먼저 입력해 주세요. 보관한 사진은 그 모델명 폴더의 AI편집본에 저장됩니다."); return; }
    try {
      await addKeptPhoto({ modelName: model.trim(), fileName: slot.fileName, dataUrl: slot.dataUrl, source: slot.source || slot.dataUrl, kind: slot.kind });
      setPhotoMessage(`${slot.fileName} 사진을 보관했습니다. 사진 칸 아래 '보관한 AI 사진'에 모이고, 전체 파일 저장 때 ${model.trim()} 폴더의 AI편집본에 저장됩니다.`);
    } catch (e) {
      setPhotoMessage(`보관하지 못했습니다: ${e instanceof Error ? e.message : "알 수 없는 오류"}`);
    }
  };

  const returnToPool = (slot: SlotImage | null | undefined) => {
    if (!slot?.dataUrl) return;
    const original = poolOriginal(slot);
    setUploadPool(prev => insertIntoPool(prev, original));
  };

  const assignPoolItem = (index: number, key: string) => {
    let slot = uploadPool[index];
    // 2026-12-24 '이어서 작업'에서 옛 방식으로 불러온 AI 사진(dataUrl=편집본, source=원본)은 칸에 넣으면 원본이 들어가 안 바뀐 것처럼 보였다 → 목록에 보이는 모습(편집본)을 그대로 쓴다.
    if (slot && slot.kind && slot.source && slot.source !== slot.dataUrl && !slot.crop && !slot.originDataUrl) slot = { ...slot, source: slot.dataUrl };
    if (!slot) { setPhotoMessage("끌어온 사진을 위 사진 목록에서 찾지 못했습니다. 목록이 바뀌었을 수 있으니 한 번 더 끌어 주세요."); return; }
    poolOriginRef.current.set(slot.dataUrl, { index, nextUrl: uploadPool[index + 1]?.dataUrl });
    const previous = getSlotValue(key);
    // 목록에 따로 원본(source)이 있던 사진은 목록 모양(dataUrl)을 기억해 둔다.
    setSlotValue(key, slot.source && slot.source !== slot.dataUrl && !slot.originDataUrl ? { ...slot, originDataUrl: slot.dataUrl } : slot);
    setPhotoMessage(`${slot.fileName} 사진을 칸에 넣었습니다.${previous?.dataUrl ? " 원래 칸에 있던 사진은 위쪽 사진 목록으로 돌려놓았습니다." : ""}`);
    setUploadPool(prev => {
      const next = prev.filter((_, i) => i !== index);
      if (!previous?.dataUrl) return next;
      return insertIntoPool(next, poolOriginal(previous));
    });
  };

  const getSlotValue = (key: string): SlotImage | null => {
    if (key === "mainWear") return mainWear;
    if (key === "all") return allOptions;
    if (key === "detail") return detailCut;
    if (key === "wear01") return wear01;
    if (key === "wear02") return wear02;
    if (key.startsWith("opt:")) return slotThumbs[key.slice(4)] || null;
    if (key.startsWith("legacy:")) return optionThumbs[key.slice(7)] || null;
    if (key.startsWith("custom:")) return customSlots.find(item => item.id === key.slice(7))?.slot || null;
    return null;
  };

  const setSlotValue = (key: string, value: SlotImage | null) => {
    if (key === "mainWear") setMainWear(value);
    else if (key === "all") setAllOptions(value);
    else if (key === "detail") setDetailCut(value);
    else if (key === "wear01") setWear01(value);
    else if (key === "wear02") setWear02(value);
    else if (key.startsWith("opt:")) void setOptionThumbCovered(key.slice(4), value);
    else if (key.startsWith("custom:")) {
      setCustomSlots(prev => prev.map(item => item.id === key.slice(7) ? { ...item, slot: value } : item));
    }
  };

  // 칸의 사진을 AI 사진편집으로 보내 바로 편집을 시작한다. 결과는 같은 칸으로 들어온다.
  // 2026-11-17 칸에서 맞춘 확대·위치·각도·밝기·선명도가 그대로 AI에 가도록, 원본이 아니라 맞춘 모습을 다시 그려 보낸다(예전에는 원본을 보내 조정이 모두 사라졌다).
  // 보호 마스크는 그릴 때 사용한 정확한 원본/확대 좌표에만 적용한다. 사진이나 확대가 바뀌면 다시 선택한다.
  const [slotProtection, setSlotProtection] = useState<Record<string, { source: string; cropKey: string; dataUrl: string; mask: string }>>({});
  const [protectSlot, setProtectSlot] = useState<{ key: string; source: string; cropKey: string; dataUrl: string; initialMask?: string } | null>(null);
  const protectionSource = (slot: SlotImage) => {
    const source = slot.beforeAi || slot.source || slot.dataUrl;
    const crop = slot.beforeAi && slot.source !== slot.beforeAi ? slot.beforeAiCrop : slot.crop;
    return { source, crop, cropKey: JSON.stringify(crop || null) };
  };
  const currentProtection = (key: string, slot: SlotImage | null) => {
    const saved = slotProtection[key]; if (!slot || !saved) return undefined;
    const { source, cropKey } = protectionSource(slot);
    return saved.source === source && saved.cropKey === cropKey ? saved : undefined;
  };
  const openProductProtection = async (key: string) => {
    const slot = getSlotValue(key); if (!slot?.dataUrl) return;
    const { source, crop, cropKey } = protectionSource(slot);
    try {
      const saved = currentProtection(key, slot);
      const dataUrl = saved?.dataUrl || (crop ? await renderSquareCrop(source, crop, 1600) : source);
      setProtectSlot({ key, source, cropKey, dataUrl, initialMask: saved?.mask });
    } catch { setPhotoMessage("원본 보호 사진을 열지 못했습니다."); }
  };
  const requestAiEdit = async (keys: string[], append = false) => {
    const images: Array<{ dataUrl: string; name: string; slotKey: string; anchor?: boolean; role?: string; productProtectionMask?: string }> = [];
    // 2026-12-28 전체옵션·디테일컷 칸은 AI 지시문이 달라지므로 어떤 칸인지 함께 보낸다.
    const slotRole = (key: string) => key === "all" || key === "detail" ? key : customSlots.find(item => `custom:${item.id}` === key)?.type;
    for (const key of keys) {
      if (key === aiAnchorKey) continue;
      const slot = getSlotValue(key);
      if (!slot?.dataUrl) continue;
      const locked = currentProtection(key, slot);
      if (locked) { images.push({ dataUrl: locked.dataUrl, name: slot.fileName, slotKey: key, role: slotRole(key), productProtectionMask: locked.mask }); continue; }
      // Re-edit from the original photograph rather than progressively redrawing an AI result.
      const original = protectionSource(slot);
      let dataUrl = slot.beforeAi ? original.source : slot.dataUrl;
      if (original.crop) {
        try { dataUrl = await renderSquareCrop(original.source, original.crop, 1600); } catch { /* keep the source, do not use the previous AI result */ }
      }
      images.push({ dataUrl, name: slot.fileName, slotKey: key, role: slotRole(key) });
    }
    if (!images.length) return;
    // 기준으로 정한 칸의 사진은 편집 대상이 아니라 기준으로만 함께 보낸다.
    if (aiAnchorKey) {
      const anchorSlot = getSlotValue(aiAnchorKey);
      if (anchorSlot?.dataUrl) {
        let anchorUrl = anchorSlot.dataUrl;
        if (anchorSlot.source && anchorSlot.crop) {
          try { anchorUrl = await renderSquareCrop(anchorSlot.source, anchorSlot.crop, 1600); } catch { /* 보이는 사진 그대로 */ }
        }
        images.push({ dataUrl: anchorUrl, name: anchorSlot.fileName, slotKey: aiAnchorKey, anchor: true });
      }
    }
    // 2026-12-24 착용컷 편집용 '상품 모양 참고': 편집 대상이 아닌 제품 칸(썸네일·옵션·디테일·전체옵션) 중 사진이 있는 첫 칸을 자동으로 고른다.
    let shapeRef = "";
    const shapeCandidates = [...slotVariants.map(variant => `opt:${variant.key}`), "detail", "all"].filter(key => !keys.includes(key) && key !== aiAnchorKey);
    for (const key of shapeCandidates) {
      const slot = getSlotValue(key);
      if (!slot?.dataUrl) continue;
      shapeRef = slot.dataUrl;
      break;
    }
    setAiPanel(true);
    setAiWorkingSlots(images.filter(image => !image.anchor).map(image => image.slotKey));
    setAiRequest(prev => ({ token: (prev?.token || 0) + 1, append, images, ...(shapeRef ? { shapeRef } : {}) }));
    setAiCheckedSlots([]);
    // 사진 칸 위의 고정 설정 영역은 그대로 두고, 선택한 칸만 바로 편집한다.
    // 카드의 AI 편집은 위 고정 1·2번 설정으로 바로 실행된다.
  };
  /** 2026-12-16 사진이 들어 있는 모든 칸(메인착용컷·전체옵션·옵션별·디테일·착용컷·추가칸) 키. 빈 칸은 제외. */
  const allFilledAiSlotKeys = (): string[] => [
    "mainWear", "all", ...slotVariants.map(variant => `opt:${variant.key}`), "detail", "wear01", "wear02", ...customSlots.map(item => `custom:${item.id}`),
  ].filter(key => getSlotValue(key)?.dataUrl);
  // 2026-12-28 고정 줄 '전체 선택/해제': 사진이 있는 칸 전부(기준으로 정한 칸은 편집 대상이 아니라 제외).
  const selectableAiKeys = allFilledAiSlotKeys().filter(key => key !== aiAnchorKey);
  const allAiChecked = selectableAiKeys.length > 0 && selectableAiKeys.every(key => aiCheckedSlots.includes(key));
  // 2026-12-28 고정 줄 '저장': 체크한 카드마다 카드의 '저장' 버튼을 누른 것과 같게 처리한다(이미 저장된 카드는 그대로).
  const [bulkSavedCount, setBulkSavedCount] = useState(0);
  const bulkSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveCheckedSlots = () => {
    let count = 0;
    for (const key of aiCheckedSlots) {
      const slot = getSlotValue(key);
      if (!slot?.dataUrl) continue;
      count += 1;
      if (!slot.locked) setSlotValue(key, { ...slot, locked: true });
    }
    setAiCheckedSlots([]);
    setBulkSavedCount(count);
    if (bulkSavedTimer.current) clearTimeout(bulkSavedTimer.current);
    bulkSavedTimer.current = setTimeout(() => setBulkSavedCount(0), 4000);
  };
  const toggleAiChecked = (key: string) => setAiCheckedSlots(prev => prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]);
  // 2026-12-24 상품 붙이기: 가져올 사진 후보(다른 칸·보관한 AI 사진·위쪽 사진 목록)를 모아 창을 연다.
  const [patchState, setPatchState] = useState<{ key: string; candidates: PatchCandidate[] } | null>(null);
  const openPatch = async (key: string) => {
    const candidates: PatchCandidate[] = [];
    const keys = ["mainWear", "all", ...slotVariants.map(variant => `opt:${variant.key}`), "detail", "wear01", "wear02", ...customSlots.map(item => `custom:${item.id}`)];
    for (const slotKey of keys) {
      if (slotKey === key) continue;
      const slot = getSlotValue(slotKey);
      if (!slot?.dataUrl) continue;
      candidates.push({ key: `slot:${slotKey}`, label: slot.fileName || slotKey, thumb: slot.dataUrl, load: async () => slot.source || slot.dataUrl });
    }
    try {
      const kept = await listKeptPhotos();
      for (const item of kept) candidates.push({ key: `kept:${item.id}`, label: `보관 ${item.modelName}`, thumb: item.thumb, load: async () => { const full = await getKeptPhoto(item.id); return full?.source || full?.dataUrl || null; } });
    } catch { /* 보관한 사진을 못 읽어도 나머지는 쓴다 */ }
    uploadPool.forEach((item, index) => candidates.push({ key: `pool:${index}`, label: item.fileName, thumb: item.dataUrl, load: async () => item.source || item.dataUrl }));
    setPatchState({ key, candidates });
  };
  const savePatch = async (dataUrl: string) => {
    const key = patchState?.key;
    setPatchState(null);
    if (!key) return;
    const previous = getSlotValue(key);
    if (!previous) return;
    const reset = { zoom: 1, x: 0, y: 0, brightness: 0, sharpness: 0, angle: 0 };
    const rendered = await renderSquareCrop(dataUrl, previous.crop || reset);
    setSlotValue(key, { ...previous, dataUrl: rendered, source: dataUrl, crop: previous.crop || reset, prePatch: previous.prePatch || previous.source || previous.dataUrl, preEnhance: undefined });
  };
  const aiSlotProps = (key: string) => ({
    aiEdit: { checked: aiCheckedSlots.includes(key), working: aiWorkingSlots.includes(key), onToggle: () => toggleAiChecked(key), onEdit: () => requestAiEdit([key]) },
    domeThumb: { selected: domeThumbKey === key, onToggle: () => setDomeThumbKey(prev => prev === key ? null : key) },
    aiAnchor: { selected: aiAnchorKey === key, onToggle: () => setAiAnchorKey(prev => prev === key ? null : key) },
    patch: { open: () => void openPatch(key) },
    protect: { selected: Boolean(currentProtection(key, getSlotValue(key))), open: () => void openProductProtection(key) },
  });

  const swapSlots = (sourceKey: string, targetKey: string) => {
    if (!sourceKey || sourceKey === targetKey) return;
    const source = getSlotValue(sourceKey);
    const target = getSlotValue(targetKey);
    if (!sourceKey.startsWith("legacy:")) setSlotValue(sourceKey, target);
    setSlotValue(targetKey, source);
  };

  const addCustomSlot = (type: CustomSlot["type"]) => {
    // 2026-11-03 칸 수 제한 없음. 쿠팡 추가이미지는 9장까지라 6번째 추가 칸(10장째)부터는 상세페이지 전용(파일 저장 안 함).
    setCustomSlots(prev => {
      return [...prev, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type, slot: null }];
    });
  };

  const customSlotTitle = (item: CustomSlot, index: number) => {
    const sameTypeBefore = customSlots.slice(0, index).filter(slot => slot.type === item.type).length;
    if (item.type === "wear") return `착용컷 ${String(3 + sameTypeBefore).padStart(2, "0")}`;
    if (item.type === "detail") return `디테일컷 ${2 + sameTypeBefore}`;
    return `전체옵션 이미지 ${2 + sameTypeBefore}`;
  };

  // 2026-11-10 복사 버튼: 같은 사진을 다음 빈 칸(메인착용컷 → 착용컷 01·02 → 디테일컷 → 추가 칸)에 넣는다.
  // 빈 칸이 없으면 착용컷 칸을 하나 더 만든다. 복사본은 원본·확대 위치를 그대로 가져가 칸마다 따로 조절할 수 있다.
  const copyToNextSlot =(sourceKey: string) => {
    const source = getSlotValue(sourceKey);
    if (!source) return;
    const extra = customSlots.map((item, index) => ({ key: `custom:${item.id}`, title: customSlotTitle(item, index), skip: item.type === "all" }));
    const order = [
      { key: "mainWear", title: "메인착용컷" }, { key: "wear01", title: "착용컷 01" },
      { key: "wear02", title: "착용컷 02" }, { key: "detail", title: "디테일컷" },
      ...extra.filter(item => !item.skip),
    ];
    const target = order.find(item => item.key !== sourceKey && !getSlotValue(item.key));
    const copy = makeSlotCopy(source);
    if (target) {
      setSlotValue(target.key, copy);
      setSlotCopyMessage(`${target.title} 칸에 복사했습니다. 그 칸에서 확대·위치를 따로 맞추세요.`);
      return;
    }
    const wearCount = customSlots.filter(item => item.type === "wear").length;
    setCustomSlots(prev => [...prev, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type: "wear", slot: copy }]);
    setSlotCopyMessage(`빈 칸이 없어 착용컷 ${String(3 + wearCount).padStart(2, "0")} 칸을 새로 만들어 복사했습니다.`);
  };

  const slotFromFile = async (file: File): Promise<SlotImage | null> => {
    if (!isAccepted(file)) return null;
    return { dataUrl: await readPhotoFile(file), fileName: file.name };
  };

  const setOptionThumb = (option: string, slot: SlotImage | null) => {
    // 편집하는 동안 옵션명이 바뀌었으면 새 이름 칸에 넣는다.
    setVariantThumbs(prev => ({ ...prev, [resolveVariantKey(variantSlotMemory.current, option)]: slot }));
  };

  const setOptionThumbCovered = async (option: string, slot: SlotImage | null) => {
    const revision = (variantUploadRevision.current[option] || 0) + 1;
    variantUploadRevision.current[option] = revision;
    if (!slot) {
      setOptionThumb(option, null);
      return;
    }
    let covered: SlotImage;
    try { covered = await coverSquareSlot(slot); } catch (error) {
      setPhotoMessage(`사진을 칸에 넣지 못했습니다: ${error instanceof Error ? error.message : "이미지를 읽지 못했습니다."} 다른 사진으로 다시 끌어 주세요.`);
      return;
    }
    if (variantUploadRevision.current[option] === revision) setOptionThumb(option, covered);
  };

  const openAdjust = (key: string, dataUrl: string) => {
    setAdjustKey(key);
    setAdjust(defaultFitAdjust());
    setAdjustPreview(dataUrl);
    setAdjustResult("");
  };

  const previewAdjust = async () => {
    if (!adjustPreview) return;
    try {
      const out = await fitToWhiteCanvas(adjustPreview, adjust);
      setAdjustResult(out);
    } catch {
      /* ignore */
    }
  };

  const confirmAdjust = async () => {
    if (!adjustKey || !adjustPreview) return;
    const fitted = await fitToWhiteCanvas(adjustPreview, adjust);
    const slot: SlotImage = { dataUrl: fitted, fileName: "fitted.jpg" };
    if (adjustKey.startsWith("opt:")) {
      setOptionThumb(adjustKey.slice(4), slot);
    } else if (adjustKey === "all") setAllOptions(slot);
    else if (adjustKey === "detail") setDetailCut(slot);
    else if (adjustKey === "wear01") setWear01(slot);
    else if (adjustKey === "wear02") setWear02(slot);
    setAdjustKey("");
    setAdjustPreview("");
    setAdjustResult("");
  };

  const pushDetail = (name: string, dataUrl: string) => {
    setDetailImages(prev => [
      ...prev,
      { id: `${Date.now()}-${Math.random()}`, name, dataUrl },
    ]);
    setDetailPreview("");
    setDetailMessage(`${name}을(를) 상세페이지 목록에 추가했습니다.`);
  };

  const changeDetailBrandImage = async (position: "header" | "footer", file: File | undefined) => {
    if (!file || !isAccepted(file)) {
      setDetailMessage("JPG/JPEG/PNG 이미지를 선택해주세요.");
      return;
    }
    const slot = { dataUrl: await readPhotoFile(file), fileName: file.name };
    if (position === "header") setDetailHeader(slot);
    else setDetailFooter(slot);
    setDetailPreview("");
    setDetailMessage(`${position === "header" ? "상단" : "하단"} 이미지를 변경했습니다: ${file.name}`);
  };

  const composeDetailPage = async () => {
    if (!detailImages.length) {
      throw new Error("상세페이지에 사용할 사진을 추가해주세요.");
    }
    const width = 780;
    const gap = 60;
    const header = await loadImage(detailHeader?.dataUrl || DEFAULT_DETAIL_HEADER);
    const footer = detailFooter ? await loadImage(detailFooter.dataUrl) : null;
    const headerHeight = Math.max(1, Math.round((header.height / header.width) * width));
    const footerHeight = footer ? Math.max(1, Math.round((footer.height / footer.width) * width)) : 0;
    const prepared = await Promise.all(
      detailImages.map(async item => {
        const img = await loadImage(item.dataUrl);
        const naturalHeight = Math.max(1, Math.round((img.height / img.width) * width));
        const height = naturalHeight;
        const zoom = 1;
        const sourceWidth = img.width / zoom;
        const sourceHeight = sourceWidth * height / width;
        if (sourceWidth < width || sourceHeight > img.height + 2) {
          throw new Error(`${item.name}: 확대하면 화질이 낮아집니다. 보정 폴더의 고해상도 사진을 사용해주세요.`);
        }
        return { img, height, sourceWidth, sourceHeight: Math.min(img.height, sourceHeight),
          focusX: Math.max(0, Math.min(1, item.focusX ?? 0.5)),
          focusY: Math.max(0, Math.min(1, item.focusY ?? 0.5)),
          lines: [] as string[], textHeight: 0 };
      })
    );
    // 사진 아래 글(2026-11-04): 사진마다 적은 글을 사진 바로 밑에 가운데 정렬로 넣는다. 글이 없는 사진은 예전과 똑같다.
    const CAPTION_FONT = '700 30px "Pretendard", "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
    const CAPTION_LINE = 46;
    const CAPTION_PAD = 40;
    try { await document.fonts?.ready; } catch { /* 글꼴 준비를 못 기다려도 기본 글꼴로 진행 */ }
    const measure = document.createElement("canvas").getContext("2d");
    if (measure) {
      measure.font = CAPTION_FONT;
      prepared.forEach((item, index) => {
        const text = (detailImages[index].caption || "").replace(/\r/g, "").trim();
        if (!text) return;
        const maxWidth = width - 120;
        const lines: string[] = [];
        for (const paragraph of text.split("\n")) {
          if (!paragraph.trim()) { lines.push(""); continue; }
          let line = "";
          for (const char of paragraph) {
            if (line && measure.measureText(line + char).width > maxWidth) { lines.push(line.trimEnd()); line = char === " " ? "" : char; }
            else line += char;
          }
          if (line) lines.push(line.trimEnd());
        }
        item.lines = lines;
        item.textHeight = CAPTION_PAD + lines.length * CAPTION_LINE;
      });
    }
    const totalHeight =
      headerHeight + gap + prepared.reduce((s, i) => s + i.height + i.textHeight, 0) + gap * Math.max(0, prepared.length - 1) + gap + footerHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = totalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("캔버스를 만들 수 없습니다.");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, totalHeight);
    ctx.drawImage(header, 0, 0, width, headerHeight);
    let y = headerHeight + gap;
    for (const item of prepared) {
      const sourceX = Math.max(0, Math.min(item.img.width - item.sourceWidth, item.img.width * item.focusX - item.sourceWidth / 2));
      const sourceY = Math.max(0, Math.min(item.img.height - item.sourceHeight, item.img.height * item.focusY - item.sourceHeight / 2));
      ctx.drawImage(item.img, sourceX, sourceY, item.sourceWidth, item.sourceHeight, 0, y, width, item.height);
      if (item.lines.length) {
        ctx.fillStyle = "#252525";
        ctx.font = CAPTION_FONT;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        item.lines.forEach((line, lineIndex) => ctx.fillText(line, width / 2, y + item.height + CAPTION_PAD + lineIndex * CAPTION_LINE + CAPTION_LINE / 2 - 8));
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
      }
      y += item.height + item.textHeight + gap;
    }
    if (footer) ctx.drawImage(footer, 0, y, width, footerHeight);
    return { dataUrl: canvas.toDataURL("image/jpeg", 0.97), totalHeight };
  };

  const attachDetailLogo = async () => {
    try {
      const next = await prependHeader(detailPreview, detailHeader?.dataUrl || DEFAULT_DETAIL_HEADER);
      setDetailPreview(next);
      setLogoAppliedPreview(next);
      setDetailMessage("상세페이지 맨 위에 상단 로고를 붙였습니다.");
    } catch (error) {
      setDetailMessage(`오류: ${error instanceof Error ? error.message : "상단 로고를 붙이지 못했습니다."}`);
    }
  };

  const buildDetailPage = async () => {
    setDetailMessage("780px 상세페이지를 만들고 있습니다...");
    try {
      const built = await composeDetailPage();
      setDetailPreview(built.dataUrl);
      // 2026-11-17 직접 만든 780px 상세페이지에는 상단 로고가 이미 들어 있다(로고 붙이기를 또 누르면 로고가 두 번 들어간다).
      setLogoAppliedPreview(built.dataUrl);
      setDetailMessage(`상세페이지 완성 · ${detailImages.length}장 · ${built.totalHeight}px`);
    } catch (e) {
      setDetailMessage(`오류: ${e instanceof Error ? e.message : "상세페이지 실패"}`);
    }
  };

  const downloadDetailPageOnly = async () => {
    if (!model) {
      setExportMessage("모델명을 먼저 확인해주세요.");
      return;
    }
    setExportLoading("detail");
    try {
      setExportMessage("상세이미지만 만들고 있습니다...");
      // 2026-11-04 쿠팡 상세페이지 최소 가로 780px — 어떤 경로로 만든 상세페이지든 내려받기 직전에 한 번 더 맞춘다.
      const hadLogo = Boolean(detailPreview) && detailPreview === logoAppliedPreview;
      const composedNow = !detailPreview;
      const dataUrl = await ensureMinWidth(detailPreview || (await composeDetailPage()).dataUrl);
      setDetailPreview(dataUrl);
      // 780px로 키우거나 새로 만들어도 로고 상태는 그대로 이어간다.
      if (hadLogo || composedNow) setLogoAppliedPreview(dataUrl);
      downloadDataUrl(dataUrl, `${model}.jpg`);
      setExportMessage("상세이미지 다운로드 완료");
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "상세이미지 다운로드 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  const shareDetailPreview = async () => {
    if (!detailPreview || !model) return;
    setDetailShareLoading(true);
    setDetailShareError("");
    try {
      const response = await fetch("/api/detail-preview-share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, dataUrl: detailPreview }),
      });
      const result = await response.json() as { url?: string; error?: string };
      if (!response.ok || !result.url) throw new Error(result.error || "링크를 만들지 못했습니다.");
      setDetailShareUrl(result.url);
    } catch (error) {
      setDetailShareError(error instanceof Error ? error.message : "링크를 만들지 못했습니다.");
    } finally {
      setDetailShareLoading(false);
    }
  };

  const downloadDataUrl = (dataUrl: string, filename: string) => {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    a.click();
  };

  const downloadBlobFile = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPayload = () => {
    if (variantOptions.error) throw new Error(variantOptions.error);
    if (variantOptions.codeError) throw new Error(variantOptions.codeError);
    return {
    // 2026-12-08 '기존상품 재등록 SKU ID' 기능 삭제: 옛 임시저장에 값이 남아 있어도 보내지 않는다.
    product: { ...product, replacementSku: "", colorCodes: userColorCodes || {} },
    model,
    title,
    tags,
    skuImages: Object.fromEntries(
      variants.flatMap(variant => {
        const dataUrl = activeVariantThumbs[variant.key]?.dataUrl;
        return dataUrl ? [[`${model}${variant.sku}`, dataUrl]] : [];
      })
    ),
    additionalImagesCsv: [
      ...buildAdditionalImagesCsv(model, [allOptions?.dataUrl, detailCut?.dataUrl, wear01?.dataUrl, wear02?.dataUrl])
        .split(",").filter(Boolean),
      ...customSlots.slice(0, MAX_FILE_CUSTOM_SLOTS).filter(item => item.slot?.dataUrl)
        .map((_, index) => `${model}-${String(index + 5).padStart(2, "0")}.jpg`),
    ].join(","),
    additionalImages: [
      ...buildAdditionalImagesCsv(model, [allOptions?.dataUrl, detailCut?.dataUrl, wear01?.dataUrl, wear02?.dataUrl])
        .split(",").filter(Boolean),
      ...customSlots.slice(0, MAX_FILE_CUSTOM_SLOTS).filter(item => item.slot?.dataUrl)
        .map((_, index) => `${model}-${String(index + 5).padStart(2, "0")}.jpg`),
    ],
  };
  };

  /** 임시저장 사본을 두는 구글드라이브 폴더. ask=true는 버튼을 누른 순간에만(크롬이 허용 창을 띄운다). */
  const openDraftDriveDir = async (ask: boolean): Promise<FileSystemDirectoryHandle | null> => {
    if (!supportsDirectoryPicker()) return null;
    const saved = dbHandle || await loadDirectoryHandle();
    if (!saved) return null;
    const granted = ask ? await ensureReadWritePermission(saved) : await saved.queryPermission({ mode: "readwrite" }) === "granted";
    if (!granted) return null;
    const root = await resolveProductDbRoot(saved);
    if (root.name !== "상품등록자동저장") return null;
    if (!dbHandle) { setDbHandle(root); setDbFolderName(root.name); setDbStatus(`저장폴더 연결 완료: ${root.name}`); }
    return root.getDirectoryHandle(DRIVE_DRAFT_FOLDER, { create: true });
  };
  const DRIVE_NOT_CONNECTED = "다른 컴퓨터에서 사진까지 열려면 '상품등록자동저장' 폴더를 연결(허용)해 주세요.";

  const syncDrafts = async (ask: boolean) => {
    try {
      const dir = await openDraftDriveDir(ask);
      if (!dir) { if (ask) setDraftStatus(DRIVE_NOT_CONNECTED); return; }
      const { pulled, pushed, waiting, failed } = await syncDraftsWithDrive(dir, setDraftStatus);
      if (pulled || pushed) await refreshDrafts();
      const notes = [
        pulled ? `다른 컴퓨터 저장본 ${pulled}개를 가져왔습니다.` : "",
        pushed ? `${pushed}개를 구글드라이브에 올렸습니다. 드라이브 동기화가 끝날 때까지 컴퓨터를 켜 두세요.` : "",
        waiting ? `${waiting}개는 드라이브 동기화가 덜 끝났습니다. 잠시 뒤 '임시저장 목록'을 다시 눌러 주세요.` : "",
        failed ? `${failed}개는 옮기지 못했습니다. 다시 눌러 주세요(이 컴퓨터 저장본은 그대로입니다).` : "",
      ].filter(Boolean).join(" ");
      if (notes) setDraftStatus(notes); else if (ask) setDraftStatus("임시저장이 구글드라이브와 맞춰져 있습니다.");
    } catch (error) {
      if (ask) setDraftStatus(`구글드라이브 임시저장 확인 실패: ${error instanceof Error ? error.message : "폴더 연결을 확인해주세요."}`);
    }
  };
  // 폴더 허용이 남아 있으면 화면을 열기만 해도 주고받는다(허용 창은 띄우지 않는다).
  useEffect(() => { void syncDrafts(false); }, []);

  const refreshDrafts = async () => {
    const revision = ++draftRefreshRef.current;
    const results = await Promise.allSettled([
      listProductDrafts(slimDraft).then(local => {
        if (revision === draftRefreshRef.current) setDrafts(current => mergeProductDrafts(current, local));
        return local;
      }),
      fetch("/api/google-sheet?action=cloudDraftList", { cache: "no-store", signal: AbortSignal.timeout(15000) })
        .then(readDraftResponse).then(data => {
          if (!Array.isArray(data.drafts)) throw new Error("동기화 목록 응답이 올바르지 않습니다.");
          return data.drafts as ProductDraftRecord[];
        }),
    ]);
    if (revision !== draftRefreshRef.current) return;
    const available = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    if (results.every(result => result.status === "fulfilled")) {
      setDrafts(mergeProductDrafts(available));
    } else if (results.some(result => result.status === "fulfilled")) {
      setDrafts(current => mergeProductDrafts(current, available));
    } else {
      setDraftStatus("임시저장 목록을 불러오지 못했습니다. 저장 공간과 연결을 확인해주세요.");
    }
  };

  /**
   * 2026-11-17 임시저장 삭제를 빠르게: 누르는 즉시 화면 목록에서 먼저 빼고, 서버(다른 기기)·이 기기 삭제는 뒤에서 처리한다.
   * 예전에는 서버 응답을 기다린 뒤 사진이 든 전체 목록을 다시 읽어 매우 느렸다. 실패한 항목만 목록에 되돌린다.
   */
  const removeDrafts = async (models: string[]) => {
    const targets = drafts.filter(draft => models.includes(draft.model));
    if (!targets.length) return;
    try {
      if (!await ensureNoidbActionSession()) {
        setDraftStatus("관리자 잠금 해제를 취소해서 삭제하지 않았습니다.");
        return;
      }
    } catch (error) {
      setDraftStatus(`임시저장 삭제 실패: ${error instanceof Error ? error.message : "다시 시도해주세요."}`);
      return;
    }
    // 진행 중이던 목록 새로고침 결과가 지운 항목을 다시 살리지 못하게 한다.
    draftRefreshRef.current += 1;
    const removed = new Set(targets.map(target => target.model));
    setDrafts(current => current.filter(draft => !removed.has(draft.model)));
    setSelectedDrafts(current => current.filter(model => !removed.has(model)));
    const results = await Promise.all(targets.map(async record => {
      try {
        const response = await postGoogleSheet({ action: "cloudDraftDelete", model: record.model });
        await readDraftResponse(response);
        await deleteProductDraft(record.model);
        rememberDraftDelete([record.model]);
        return null;
      } catch (error) {
        return { record, message: error instanceof Error ? error.message : "다시 시도해주세요." };
      }
    }));
    void syncDrafts(false);
    const failed = results.filter((item): item is { record: ListedProductDraft; message: string } => item !== null);
    if (failed.length) {
      setDrafts(current => mergeProductDrafts(current, failed.map(item => item.record)));
      setDraftStatus(`임시저장 삭제 실패(${failed.map(item => item.record.model).join(", ")}): ${failed[0].message}`);
    } else {
      setDraftStatus(targets.length > 1 ? `임시저장 ${targets.length}개를 삭제했습니다.` : `${targets[0].model} 임시저장을 삭제했습니다.`);
    }
  };

  const buildDraftRecord = (source = ""): ProductDraftRecord => ({
    model,
    savedAt: Date.now(),
    data: {
      product, analysis, photos, mainWear, allOptions, optionThumbs, variantThumbs, detailCut, wear01, wear02, customSlots,
      detailImages, detailHeader, detailFooter, detailPreview,
      uploadPool, title, tags,
      labelManufactureYearMonth, labelManufacturerName, labelImporterName, reregisterModelName, reregisterOldTitle, rocketNewModel, logoAppliedPreview,
      registrationUploadReady: registrationUploadReadyRef.current?.model === model ? registrationUploadReadyRef.current : null,
      costExVatInput, extra01, extra02, extra03, titleBackup, tagsBackup,
      __savedBy: source,
    },
  });

  const saveDraft = async (revealList = true) => {
    if (draftSavingRef.current) return;
    if (!model) {
      setDraftStatus("모델명을 먼저 입력해주세요.");
      return;
    }
    const hasWork = Boolean(product.modelName?.trim() || product.colors?.trim() || product.coupangTitle?.trim() || product.dimension?.trim() || photos.length || uploadPool.length
      || mainWear || allOptions || detailCut || wear01 || wear02 || extra01 || extra02 || extra03 || customSlots.length || detailImages.length
      || Object.keys(variantThumbs).length || Object.keys(optionThumbs).length);
    if (!hasWork) {
      setDraftStatus("아직 입력한 내용이 없어서 임시저장하지 않았습니다.");
      return;
    }
    draftSavingRef.current = true;
    setDraftSaving(true);
    setDraftStatus("이 기기에 임시저장 중...");
    // 크롬의 폴더 허용 창은 버튼을 누른 직후에만 뜨므로 저장보다 먼저 연다.
    const driveDir = await openDraftDriveDir(revealList).catch(() => null);
    const record = buildDraftRecord(revealList ? "임시저장 버튼" : "전체 파일 저장 끝");
    try {
      await saveProductDraft(record);
    } catch (error) {
      setDraftStatus(`이 기기 임시저장 실패: ${error instanceof Error ? error.message : "저장 공간을 확인해주세요."}`);
      draftSavingRef.current = false;
      setDraftSaving(false);
      return;
    }
    const revision = ++draftRefreshRef.current;
    setDrafts(current => mergeProductDrafts(current, [record]));
    void listProductDrafts(slimDraft).then(local => {
      if (revision === draftRefreshRef.current) setDrafts(current => mergeProductDrafts(current, local));
    }).catch(() => undefined);
    if (revealList) setShowDrafts(true);
    setDraftStatus(`${record.model} · 이 기기에 이미지와 입력내용을 저장했습니다. 다른 기기 동기화 중...`);
    let driveNote = DRIVE_NOT_CONNECTED;
    if (driveDir) {
      setDraftStatus(`${record.model} · 이 기기에 저장했습니다. 사진을 구글드라이브에 올리는 중...`);
      try {
        driveNote = await uploadDraftToDrive(driveDir, record)
          ? "사진까지 구글드라이브에 저장했습니다. 드라이브 동기화가 끝나면 다른 컴퓨터에서 열 수 있습니다."
          : "구글드라이브에 더 새로운 저장본이 있어 덮지 않았습니다.";
      } catch (error) {
        driveNote = `구글드라이브 저장 실패: ${error instanceof Error ? error.message : "폴더 연결을 확인해주세요."}`;
      }
    }
    try {
      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
        localStorage.removeItem(LAURA_DRAFT_STORAGE_KEY);
        localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
      } catch { /* IndexedDB has already committed the complete draft. */ }
      const cloudResponse = await postGoogleSheet({
        action: "cloudDraftSave",
        record: {
          model: record.model,
          savedAt: record.savedAt,
          data: { product, analysis, title, tags,
            labelManufactureYearMonth, labelManufacturerName, labelImporterName, reregisterModelName, rocketNewModel, cloudOnly: true },
        },
      }, AbortSignal.timeout(15000));
      const cloudResult = await readDraftResponse(cloudResponse);
      if (cloudResult.ok !== true) throw new Error("동기화 저장 완료를 확인하지 못했습니다.");
      setDraftStatus(`${record.model} 임시저장 완료 · ${driveNote}`);
    } catch (error) {
      setDraftStatus(`${record.model} · 이 기기에 임시저장 완료. 임시저장 목록에서 다시 불러올 수 있습니다. ${driveNote} 기본정보 동기화 실패: ${error instanceof Error ? error.message : "연결을 확인해주세요."}`);
    } finally {
      draftSavingRef.current = false;
      setDraftSaving(false);
    }
  };

  const refreshReviewItems = () => {
    void fetch("/api/review", { cache: "no-store" }).then(response => response.ok ? response.json() : null)
      .then(data => { if (Array.isArray(data?.items)) setReviewItems(data.items); }).catch(() => undefined);
  };

  /** 검수 요청: 이 기기에 임시저장한 뒤 사진·입력 내용을 서버에 올린다. 사장님이 검수 화면에서 자동 검사 결과와 사진을 본다. */
  const requestReview = async () => {
    if (reviewBusy) return;
    if (!model) { setReviewMessage("모델명을 먼저 입력해주세요."); return; }
    let payload: Record<string, unknown>;
    try { payload = { ...exportPayload(), skuImages: {} }; }
    catch (error) { setReviewMessage(error instanceof Error ? error.message : "색상과 사이즈를 확인해주세요."); return; }
    setReviewBusy(true);
    setReviewMessage("이 기기에 임시저장하는 중...");
    try {
      const record = buildDraftRecord("검수 요청");
      try { await saveProductDraft(record); } catch { /* 이 기기 저장이 안 돼도 검수 요청은 계속한다 */ }
      const slot = (label: string, image: SlotImage | null) => ({ group: "slots" as const, label, dataUrl: image?.dataUrl || null });
      const item = await submitReview({
        model,
        summary: {
          title, category: product.category, gender: product.gender, supplier: product.supplier, colors: product.colors,
          sizes: product.sizes, cost: product.cost, price: product.price, tags, dimension: product.dimension,
        },
        payload,
        labeled: [
          ...variants.map(variant => ({ group: "thumbs" as const, label: `${variant.label} 썸네일`, dataUrl: activeVariantThumbs[variant.key]?.dataUrl || null })),
          slot("전체옵션", allOptions), slot("상세컷", detailCut), slot("착용컷1", wear01), slot("착용컷2", wear02),
          ...customSlots.filter(entry => entry.slot?.dataUrl).map((entry, index) => slot(`추가이미지 ${index + 5}`, entry.slot)),
          ...detailImages.map((image, index) => ({ group: "details" as const, label: `상세 사진 ${index + 1}`, dataUrl: image.dataUrl })),
        ],
        detailPreview,
        data: record.data,
        onProgress: setReviewMessage,
      });
      const notes = [item.failCount ? `고칠 곳 ${item.failCount}개` : "", item.warnCount ? `확인할 곳 ${item.warnCount}개` : ""].filter(Boolean).join(" · ");
      setReviewMessage(`${model} 검수 요청 완료${notes ? ` · 자동 검사: ${notes}` : " · 자동 검사 통과"}. 사장님 검수 화면에 올라갔습니다.`);
      refreshReviewItems();
    } catch (error) {
      setReviewMessage(`검수 요청 실패: ${error instanceof Error ? error.message : "연결을 확인하고 다시 눌러주세요."}`);
    } finally {
      setReviewBusy(false);
    }
  };

  /**
   * 2026-12-09 임시저장에 '전체 파일 저장' 결과가 있으면 '실제 등록파일 준비 완료' 카드를 다시 띄운다.
   * 저장폴더가 연결돼 있으면 카테고리/모델 폴더가 실제로 있는지 확인하고, 없으면 카드를 숨기고 안내한다.
   */
  const restoreRegistrationReady = (saved: unknown, category: string, draftModel: string) => {
    const value = saved as { model?: unknown; files?: unknown } | null | undefined;
    const files = Array.isArray(value?.files) ? value.files.filter((file): file is string => typeof file === "string") : [];
    const readyModel = typeof value?.model === "string" ? value.model : "";
    if (!readyModel || !files.length || readyModel.trim().toLowerCase() !== draftModel.trim().toLowerCase()) {
      setRegistrationUploadReady(null);
      return;
    }
    const ready = { model: readyModel, files };
    setRegistrationUploadReady(ready);
    setAutoRegisterMessage("");
    setFolderPathMessage("");
    if (!dbHandle || !category) return;
    void (async () => {
      try {
        const folder = await (await dbHandle.getDirectoryHandle(category)).getDirectoryHandle(readyModel);
        for await (const _entry of (folder as any).values()) return; // 파일이 하나라도 있으면 그대로 둔다.
        throw new DOMException("empty", "NotFoundError");
      } catch (error) {
        if (!(error instanceof DOMException && (error.name === "NotFoundError" || error.name === "TypeMismatchError"))) return;
        if (registrationUploadReadyRef.current !== ready) return;
        setRegistrationUploadReady(null);
        setDraftStatus(`${readyModel} 임시저장을 불러왔습니다. 저장폴더에 ${category}/${readyModel} 파일이 없어 '전체 파일 저장'을 다시 해주세요.`);
      }
    })();
  };

  const loadDraft = (record: ProductDraftRecord) => {
    const data = record.data as any;
    Object.keys(variantUploadRevision.current).forEach(key => { variantUploadRevision.current[key] += 1; });
    restoringDraftRef.current = true;
    setDraftRestoreRevision(value => value + 1);
    if (data.product) setProduct({
      ...DEFAULT_PRODUCT,
      ...data.product,
      supplier: normalizeSupplierName(data.product.supplier || DEFAULT_PRODUCT.supplier),
    });
    setAnalysis(data.analysis || {});
    setLabelManufactureYearMonth(data.labelManufactureYearMonth ?? DEFAULT_LABEL_YEAR_MONTH);
    setLabelManufacturerName(data.labelManufacturerName ?? "프리스타일 협력사");
    setLabelImporterName(data.labelImporterName ?? "프리스타일");
    setPhotos(Array.isArray(data.photos) ? data.photos : []);
    setMainWear(data.mainWear || null);
    setAllOptions(data.allOptions || null);
    variantSlotMemory.current = createVariantSlotMemory<SlotImage>();
    setOptionThumbs(data.optionThumbs || {});
    setVariantThumbs(data.variantThumbs || {});
    setDetailCut(data.detailCut || null);
    setWear01(data.wear01 || null);
    setWear02(data.wear02 || null);
    setCustomSlots(Array.isArray(data.customSlots) ? data.customSlots : []);
    setDetailImages(Array.isArray(data.detailImages) ? data.detailImages : []);
    // 임시저장에 들어 있던 순서는 사용자가 정한 순서일 수 있으니 그대로 지킨다.
    detailOrderEditedRef.current = Array.isArray(data.detailImages) && data.detailImages.length > 0;
    dismissedDetailSlotsRef.current.clear();
    // 2026-11-10 불러온 직후에도 5번 칸에 있는데 임시저장 목록에서 빠진 사진을 자동으로 다시 넣는다(순서는 그대로 지킴).
    detailForceSyncRef.current = true;
    setDetailRestoreRevision(value => value + 1);
    setDetailHeader(data.detailHeader || null);
    setDetailFooter(data.detailFooter || null);
    setDetailPreview(data.detailPreview || "");
    setLogoAppliedPreview(data.logoAppliedPreview && data.logoAppliedPreview === data.detailPreview ? data.detailPreview : "");
    // 재등록 화면에서 저장한 임시저장은 불러와도 재등록 화면(모델명 고정)을 유지한다.
    // 예전 임시저장에는 이 값이 없으므로, 재등록 목록에서 연 같은 모델이면 현재 재등록 표시를 그대로 둔다.
    const draftModel = String(data.product?.modelName || record.model || "").trim().toLowerCase();
    setRocketNewModel(Boolean(data.rocketNewModel));
    setReregisterOldTitle(prev => typeof data.reregisterOldTitle === "string" ? data.reregisterOldTitle : prev);
    setReregisterModelName(prev => data.reregisterModelName
      ? String(data.reregisterModelName)
      : prev && prev.trim().toLowerCase() === draftModel ? prev : "");
    setUploadPool(Array.isArray(data.uploadPool) ? data.uploadPool : []);
    setCostExVatInput(typeof data.costExVatInput === "string" ? data.costExVatInput : "");
    setExtra01(data.extra01 || null);
    setExtra02(data.extra02 || null);
    setExtra03(data.extra03 || null);
    setTitleBackup(typeof data.titleBackup === "string" ? data.titleBackup : "");
    setTagsBackup(typeof data.tagsBackup === "string" ? data.tagsBackup : "");
    // 저장해 둔 사이즈는 사용자가 정한 값이니 AI 분석이 기본값으로 덮지 않게 한다.
    sizesUserEditedRef.current = Boolean((data.product?.sizes || "").trim());
    restoreRegistrationReady(data.registrationUploadReady, String(data.product?.category || ""), String(data.product?.modelName || record.model || ""));
    setShowDrafts(false);
    setDraftStatus(data.cloudOnly
      ? `${record.model} 기본정보만 불러왔습니다. 사진은 저장한 컴퓨터에서 '임시저장 목록'을 한 번 연 뒤, 드라이브 동기화가 끝나면 여기서 '임시저장 목록'을 다시 눌러 주세요.`
      : `${record.model} 임시저장을 불러왔습니다.`);
  };

  /**
   * 제품사진선택에서 돌아왔을 때 나가기 전 작업을 다시 연다. expectedModel(등록 준비한 모델)이 있으면
   * 같은 모델일 때만 연다 — 다른 모델을 등록 준비했으면 그 모델로 새로 시작한다(이전 작업은 '임시저장'을 누른 것만 목록에 남는다).
   */
  const restoreWorkAfterPhotoSelect = async (expectedModel = "") => {
    let draftModel = "";
    try {
      draftModel = readPhotoSelectReturn();
      localStorage.removeItem(PHOTO_SELECT_RETURN_KEY);
    } catch { /* 저장공간을 못 쓰면 되살릴 작업도 없다 */ }
    if (!draftModel) return false;
    const record = await getPhotoReturnDraft().catch(() => null);
    if (!record || record.model !== draftModel) return false;
    const data = record.data as any;
    const expected = expectedModel.trim().toLowerCase();
    const sameModel = [record.model, data?.product?.modelName, data?.reregisterModelName]
      .some(value => String(value || "").trim().toLowerCase() === expected);
    if (expected && !sameModel) return false;
    const noModel = record.model === PHOTO_RETURN_NO_MODEL;
    loadDraft(noModel ? { ...record, model: "" } : record);
    setDraftStatus(`${noModel ? "" : `${record.model} `}작업하던 내용을 그대로 다시 열었습니다.`);
    return true;
  };

  /**
   * 2026-12-22 주소에 ?newPhotoModel·reregisterModel·rocketModel이 남은 채 F5 새로고침하면, 처음 열 때처럼 기본값·제품DB값으로 다시 채워
   * 임시저장한 입력(색상·사이즈·창고번호·상품명 수정 등)이 사라지고 곧이어 자동 임시저장이 그 빈 상태로 덮어썼다.
   * 새로고침·뒤로가기일 때만, 같은 모델의 임시저장이 있으면 그것을 그대로 연다(등록 준비 버튼으로 새로 연 경우는 예전처럼 새로 채운다).
   */
  const restoreDraftOnReload = async (requestedModel: string) => {
    try {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (!nav || (nav.type !== "reload" && nav.type !== "back_forward")) return false;
    } catch { return false; }
    const wanted = requestedModel.trim().toLowerCase();
    let record = await getProductDraft(requestedModel).catch(() => null);
    if (!record) {
      let last = "";
      try { last = localStorage.getItem(LAST_OPEN_MODEL_KEY) || ""; } catch { /* 무시 */ }
      const lastRecord = last ? await getProductDraft(last).catch(() => null) : null;
      const d = lastRecord?.data as any;
      if (lastRecord && [lastRecord.model, d?.product?.modelName, d?.reregisterModelName].some(value => String(value || "").trim().toLowerCase() === wanted)) record = lastRecord;
    }
    if (!record) return false;
    loadDraft(record);
    setDraftStatus(`${record.model} 새로고침 전에 작업하던 내용을 그대로 다시 열었습니다.`);
    return true;
  };

  const openDraftFull = async (record: ProductDraftRecord) => {
    if (!(record.data as any)?.__slim) { loadDraft(record); return; }
    const full = await getProductDraft(record.model).catch(() => null);
    if (full) loadDraft(full); else setDraftStatus("이 기기 저장본을 읽지 못했습니다. 다시 눌러 주세요.");
  };
  // 2026-12-22 사진 칸이 비워진 채 덮어쓰기 직전에 보관된 '이전 저장본' 목록(임시저장 목록을 열 때 읽는다).
  const [draftBackups, setDraftBackups] = useState<ProductDraftRecord[]>([]);
  useEffect(() => {
    if (!showDrafts) return;
    void listDraftBackups(slimDraft).then(setDraftBackups).catch(() => setDraftBackups([]));
  }, [showDrafts]);
  const removeDraftBackups = async (name?: string) => {
    if (!name && !window.confirm("이전 저장본을 모두 삭제할까요?")) return;
    try {
      if (name) await deleteDraftBackup(name); else await deleteAllDraftBackups();
      setDraftBackups(current => name ? current.filter(item => item.model !== name) : []);
      setDraftStatus(name ? `${name} 이전 저장본을 삭제했습니다.` : "이전 저장본을 모두 삭제했습니다.");
    } catch { setDraftStatus("이전 저장본 삭제에 실패했습니다. 다시 눌러 주세요."); }
  };
  const openDraftBackup = async (name: string) => {
    const full = await getDraftBackup(name).catch(() => null);
    if (full) { loadDraft(full); setDraftStatus(`${name} 덮어쓰기 전 저장본을 불러왔습니다. 맞으면 '임시저장'을 눌러 다시 저장하세요.`); }
    else setDraftStatus("이전 저장본을 읽지 못했습니다. 다시 눌러 주세요.");
  };
  // 2026-12-24 자동 임시저장은 모두 껐다. 사용자가 '임시저장' 버튼을 누를 때만 그 화면 상태를 통째로 저장한다.

  // 2026-11-11 검수 화면의 '이 컴퓨터에서 열기'가 임시저장 목록에 넣어 둔 상품을 바로 연다(주소 ?openDraft=모델명).
  useEffect(() => {
    const open = new URLSearchParams(window.location.search).get("openDraft")?.trim();
    if (!open) return;
    try { window.history.replaceState(null, "", window.location.pathname); } catch { /* 주소를 못 바꿔도 동작 */ }
    void (async () => {
      const record = await getProductDraft(open).catch(() => null);
      if (!record) { setDraftStatus(`${open} 임시저장을 이 기기에서 찾지 못했습니다. 검수 화면에서 다시 열어주세요.`); return; }
      loadDraft(record);
      setDraftStatus(`${open} 검수 요청 내용을 불러왔습니다. 사진까지 그대로 들어 있습니다.`);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 제품사진선택으로 나가기 전에 지금 작업을 이 기기에 잠깐 보관한다(사진까지, 임시저장 목록에는 안 남김). 돌아오면 자동으로 다시 연다.
  // AI 상세페이지 새로 만들기에서 고를 수 있는 사진: 5번 쿠팡 등록이미지 목록 + 이미 칸에 넣은 사진(중복 제외).
  const quickRemakePool = useMemo(() => {
    const seen = new Set<string>();
    const all: Array<SlotImage | null | undefined> = [
      ...uploadPool, mainWear, allOptions, detailCut, wear01, wear02, ...customSlots.map(item => item.slot),
    ];
    return all.filter((image): image is SlotImage => Boolean(image?.dataUrl) && !seen.has(image!.dataUrl) && Boolean(seen.add(image!.dataUrl)))
      .map(image => ({ dataUrl: image.source || image.dataUrl, fileName: image.fileName }));
  }, [uploadPool, mainWear, allOptions, detailCut, wear01, wear02, customSlots]);

  // 2026-12-11 AI 사진편집이 '이미 추가됨'을 판단할 때 지금 5번 목록·모든 칸에 실제로 있는 사진만 인정한다.
  const presentImages = useMemo(() => {
    const set = new Set<string>();
    const all: Array<SlotImage | null | undefined> = [
      ...uploadPool, mainWear, allOptions, detailCut, wear01, wear02, extra01, extra02, extra03,
      ...customSlots.map(item => item.slot), ...Object.values(variantThumbs), ...Object.values(optionThumbs),
    ];
    all.forEach(image => { [image?.dataUrl, image?.source, image?.originDataUrl].forEach(value => { if (value) set.add(value); }); });
    return set;
  }, [uploadPool, mainWear, allOptions, detailCut, wear01, wear02, extra01, extra02, extra03, customSlots, variantThumbs, optionThumbs]);

  // 2026-12-28 이 모델에서 AI 편집한 사진은 칸에 들어가 있지 않는 한 4번 사진 목록에 항상 떠 있게 한다.
  const [aiResults, setAiResults] = useState<AiResult[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => { void listAiResults(model).then(rows => { if (alive) setAiResults(rows); }).catch(() => undefined); };
    load();
    window.addEventListener(AI_RESULTS_CHANGED_EVENT, load);
    const stopListening = listenAiResultsFromOtherTabs();
    return () => { alive = false; stopListening(); window.removeEventListener(AI_RESULTS_CHANGED_EVENT, load); };
  }, [model]);
  useEffect(() => {
    const key = aiModelKey(model) || UNNAMED_AI_KEY;
    const inSlots = new Set<string>();
    // 2026-12-29 화면에 보이는 칸만 '칸에 있음'으로 친다. 예전 옵션 이름에 남은 숨은 칸·안 쓰는 칸의 AI 사진은 목록에 띄운다.
    [mainWear, allOptions, detailCut, wear01, wear02, ...customSlots.map(item => item.slot), ...Object.values(slotThumbs), ...legacyColorThumbs.map(([, slot]) => slot)]
      .forEach(image => { [image?.dataUrl, image?.source, image?.originDataUrl].forEach(value => { if (value) inSlots.add(value); }); });
    // 다른 모델에서 자동으로 띄운 사진, 칸에 다시 들어간 사진은 목록에서 뺀다.
    const stays = uploadPool.filter(item => !item.aiAuto || (item.aiAuto === key && !inSlots.has(item.dataUrl) && !(item.source && inSlots.has(item.source))));
    const inPool = new Set<string>();
    stays.forEach(item => { [item.dataUrl, item.source, item.originDataUrl].forEach(value => { if (value) inPool.add(value); }); });
    const missing: SlotImage[] = aiResults
      .filter(row => (row.modelKey === key || row.modelKey === UNNAMED_AI_KEY) && ![row.dataUrl, row.source].some(value => inSlots.has(value) || inPool.has(value)))
      .map(row => ({ fileName: row.fileName, dataUrl: row.dataUrl, source: row.source, kind: row.kind, ai: true, aiAuto: key }));
    if (missing.length || stays.length !== uploadPool.length) setUploadPool([...missing, ...stays]);
  }, [model, aiResults, uploadPool, mainWear, allOptions, detailCut, wear01, wear02, customSlots, variants, variantThumbs, optionThumbs]);
  const findAiResults = (image: { dataUrl: string; source?: string }) => aiResults.filter(row => [image.dataUrl, image.source].some(value => value && (value === row.dataUrl || value === row.source)));
  const forgetAiResults = async (ids: string[]) => {
    await deleteAiResults(ids);
    setAiResults(prev => prev.filter(row => !ids.includes(row.id)));
  };
  const removePoolItem = async (index: number) => {
    const item = uploadPool[index];
    if (!item) return;
    const rows = findAiResults(item);
    if (rows.length) {
      if (!window.confirm("AI 편집 사진입니다. 지우면 다시 불러올 수 없습니다. 지울까요?")) return;
      try { await forgetAiResults(rows.map(row => row.id)); }
      catch (e) { setPhotoMessage(`지우지 못했습니다: ${e instanceof Error ? e.message : "알 수 없는 오류"}`); return; }
    }
    setUploadPool(prev => prev.filter(other => other !== item && !(rows.length && rows.some(row => other.dataUrl === row.dataUrl || other.source === row.source))));
  };

  const [shoot3dIncoming, setShoot3dIncoming] = useState<Shoot3dPhoto[]>([]);
  // 2026-12-29 '3D 촬영 맡기기' 탭이 물어보면 지금 사진 목록·모델명·카테고리를 알려 준다(읽기만).
  const shoot3dSourceRef = useRef({ model: "", category: "", pool: [] as SlotImage[] });
  shoot3dSourceRef.current = { model: model.trim(), category: product.category, pool: uploadPool };
  useEffect(() => answerShoot3dAsk(() => {
    const { model: name, category, pool } = shoot3dSourceRef.current;
    return { model: name, category, photos: pool.map(item => ({ fileName: item.fileName, dataUrl: item.dataUrl })) };
  }, photos => {
    // 2026-12-29 직접 올린 사진처럼 넣는다: 신상은 모델명을 적는 중이라, 모델명이 바뀌어도 목록에 남아야 한다.
    setUploadPool(prev => {
      const sent = new Set(photos.map(photo => photo.dataUrl));
      return [...photos.map(photo => ({ ...photo, ai: true })), ...prev.filter(item => !sent.has(item.dataUrl))];
    });
    setPhotoMessage(`3D 촬영 사진 ${photos.length}장을 사진 목록에 넣었어요.`);
    setShoot3dIncoming(photos);
  }), []);

  // 2026-12-29 3D 사진 중 칸이 정해진 것(색 썸네일·전체옵션·디테일컷)은 빈 칸에 넣는다. 이미 사진이 있는 칸은 건드리지 않고 목록에 남긴다.
  useEffect(() => {
    if (!shoot3dIncoming.length) return;
    setShoot3dIncoming([]);
    void (async () => {
      const placed = new Set<string>();
      let count = 0;
      const used = new Set([mainWear, allOptions, detailCut, wear01, wear02, ...customSlots.map(item => item.slot), ...Object.values(slotThumbs)]
        .flatMap(slot => (slot ? [slot.dataUrl, slot.source] : [])));
      const toSlot = (photo: Shoot3dPhoto): SlotImage => ({ fileName: photo.fileName, dataUrl: photo.dataUrl, source: photo.dataUrl, kind: photo.kind, ai: true });
      const fresh = shoot3dIncoming.filter(photo => {
        if (used.has(photo.dataUrl)) placed.add(photo.dataUrl);
        return !used.has(photo.dataUrl);
      });
      const plain = (text: string) => text.replace(/\s/g, "");
      for (const photo of fresh.filter(item => item.slot?.startsWith("color:"))) {
        const color = plain(photo.slot!.slice(6));
        const targets = variants.filter(variant => plain(variant.color) === color && !activeVariantThumbs[variant.key]?.dataUrl);
        if (!targets.length) continue;
        try {
          const crop = await productFillCrop(photo.dataUrl);
          const slot: SlotImage = { ...toSlot(photo), crop, dataUrl: await renderSquareCrop(photo.dataUrl, crop) };
          setVariantThumbs(prev => ({ ...prev, ...Object.fromEntries(targets.filter(variant => !prev[variant.key]?.dataUrl).map(variant => [variant.key, slot])) }));
          placed.add(photo.dataUrl);
          count += targets.length;
        } catch { /* 못 넣은 사진은 목록에 남는다 */ }
      }
      // 착용컷·디테일컷·전체옵션: 빈 기본 칸부터 채우고, 남으면 빈 추가 칸(없으면 새로 만든다). 만드는 순서대로 화면에 놓인다.
      const groups = [
        { type: "wear" as const, fixed: [[mainWear, setMainWear], [wear01, setWear01], [wear02, setWear02]] as const },
        { type: "detail" as const, fixed: [[detailCut, setDetailCut]] as const },
        { type: "all" as const, fixed: [[allOptions, setAllOptions]] as const },
      ];
      for (const { type, fixed } of groups) {
        // 번호가 없는 착용컷은 번호가 있는 것 뒤에 받은 순서대로.
        const rank = (photo: Shoot3dPhoto) => Number(photo.slot?.split(":")[1] || (photo.slot ? 1 : 10));
        const queue = fresh.filter(item => (item.slot ? item.slot.split(":")[0] : item.kind) === type).sort((a, b) => rank(a) - rank(b));
        if (!queue.length) continue;
        queue.forEach(photo => placed.add(photo.dataUrl));
        count += queue.length;
        for (const [current, set] of fixed) {
          if (current?.dataUrl || !queue.length) continue;
          const slot = toSlot(queue.shift()!);
          set(prev => prev?.dataUrl ? prev : slot);
        }
        setCustomSlots(prev => {
          const rest = [...queue];
          const filled = prev.map(item => item.type === type && !item.slot?.dataUrl && rest.length ? { ...item, slot: toSlot(rest.shift()!) } : item);
          return [...filled, ...rest.map((photo, index) => ({ id: `${Date.now()}-3d-${type}${index}`, type, slot: toSlot(photo) }))];
        });
      }
      if (placed.size) setUploadPool(prev => prev.filter(item => !placed.has(item.dataUrl)));
      setPhotoMessage(`3D 촬영 사진 ${shoot3dIncoming.length}장을 받았어요. ${count}칸에 자동으로 넣었고, 나머지는 사진 목록에 있어요.`);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shoot3dIncoming]);

  const openPhotoSelect = async (event: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    const hasWork = Boolean(product.modelNo?.trim() || product.modelName?.trim() || photos.length || uploadPool.length);
    if (!hasWork) return;
    event.preventDefault();
    if (leavingForPhotosRef.current) return;
    leavingForPhotosRef.current = true;
    try {
      const returnModel = model || PHOTO_RETURN_NO_MODEL;
      await savePhotoReturnDraft({ ...buildDraftRecord("제품사진선택으로 이동"), model: returnModel });
      localStorage.setItem(PHOTO_SELECT_RETURN_KEY, JSON.stringify({ model: returnModel, at: Date.now() }));
    } catch (error) {
      if (!window.confirm(`작업 내용을 보관하지 못했습니다(${error instanceof Error ? error.message : "저장 공간 확인"}).\n그래도 제품사진선택으로 이동할까요? 이동하면 입력한 내용이 사라집니다.`)) {
        leavingForPhotosRef.current = false;
        return;
      }
    }
    router.push(href);
  };

  const pickFolder = async () => {
    if (!supportsDirectoryPicker()) {
      setDbStatus("이 브라우저는 폴더 선택을 지원하지 않습니다. ZIP을 사용하세요.");
      return;
    }
    try {
      const picked = await window.showDirectoryPicker({ mode: "readwrite" });
      if (!(await ensureReadWritePermission(picked))) {
        setDbStatus("폴더 쓰기 권한이 필요합니다.");
        return;
      }
      await saveDirectoryHandle(picked);
      // 전체제품사진을 골랐으면 그 안의 상품등록자동저장으로 자동 전환한다.
      const handle = await resolveProductDbRoot(picked);
      setDbHandle(handle);
      setDbFolderName(handle.name);
      setDbStatus(`저장폴더 연결 완료: ${handle.name}`);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setDbStatus(`오류: ${e instanceof Error ? e.message : "폴더 선택 실패"}`);
    }
  };

  // colorAddExisting가 있으면(기존 모델에 컬러만 추가) 이미 등록된 모델SKU는 빼고 새 컬러 옵션만으로 파일·시트 입력을 만든다.
  const buildCollectInput = async (detailOverride?: string, colorAddExisting?: string[]) => {
    const collectVariants = colorAddExisting ? variants.filter(variant => !modelSkuExists(`${model}${variant.sku}`, model, colorAddExisting)) : variants;
    if (variantOptions.codeError) throw new Error(variantOptions.codeError);
    const collectProduct = colorAddExisting
      ? { ...product, colors: [...new Set(collectVariants.map(variant => variant.color))].join(","), colorCodes: userColorCodes || {} }
      : { ...product, colorCodes: userColorCodes || {} };
    const thumbs: Record<string, string> = {};
    await Promise.all(collectVariants.map(async variant => {
      const source = activeVariantThumbs[variant.key]?.dataUrl;
      if (source) thumbs[`${model}${variant.sku}`] = await normalizeCoupangImage(source);
    }));
    const normalizeOptional = async (source?: string) => source ? normalizeCoupangImage(source) : undefined;
    const [normalizedAll, normalizedDetail, normalizedWear01, normalizedWear02] = await Promise.all([
      normalizeOptional(allOptions?.dataUrl),
      normalizeOptional(detailCut?.dataUrl),
      normalizeOptional(wear01?.dataUrl),
      normalizeOptional(wear02?.dataUrl),
    ]);
    const customImages = customSlots
      .slice(0, MAX_FILE_CUSTOM_SLOTS)
      .filter(item => item.slot?.dataUrl)
      .map(async (item, index) => ({
        filename: `${model}-${String(index + 5).padStart(2, "0")}.jpg`,
        dataUrl: await normalizeCoupangImage(item.slot!.dataUrl),
      }));
    return {
      category: product.category,
      model,
      title,
      tags,
      product: collectProduct as unknown as Record<string, string>,
      analysis,
      ready,
      photos: photos.map(p => p.dataUrl),
      optionThumbs: {},
      skuImages: thumbs,
      allOptionsImage: undefined,
      includeAllOptionsInQuote: false,
      extra01: normalizedAll,
      extra02: normalizedDetail,
      extra03: normalizedWear01,
      extra04: normalizedWear02,
      detailCut: undefined,
      wear01: undefined,
      wear02: undefined,
      customImages: await Promise.all(customImages),
      detailPreview: detailOverride ?? detailPreview,
      label: {
        manufactureYearMonth: labelManufactureYearMonth,
        manufacturerName: labelManufacturerName,
        importerName: labelImporterName,
      },
    };
  };

  const collectInput = async (detailOverride?: string, syncGoogleSheet = true, editOnly = false, colorAddExisting?: string[]) =>
    collectProductDbFiles(await buildCollectInput(detailOverride, colorAddExisting), { syncGoogleSheet, editOnly });

  const migrateExistingDbToGoogle = async () => {
    if (!dbHandle) {
      setBatchStatus("먼저 상품등록자동저장 폴더를 선택해주세요.");
      return;
    }
    if (!window.confirm("기존 상품정보 JSON을 찾아 Google 상품DB에 중복 없이 이전할까요?")) return;
    setBatchBusy(true);
    setBatchStatus("기존 상품DB를 확인하고 있습니다...");
    let migrated = 0;
    let duplicates = 0;
    let failed = 0;
    let found = 0;
    let lastError = "";
    try {
      if (!await ensureNoidbActionSession()) {
        setBatchStatus("기존 DB 이전을 취소했습니다. 제품DB는 변경하지 않았습니다.");
        return;
      }
      async function* findInfoFiles(dir: FileSystemDirectoryHandle): AsyncGenerator<FileSystemFileHandle> {
        for await (const [name, handle] of (dir as any).entries()) {
          if (handle.kind === "directory") {
            yield* findInfoFiles(handle as FileSystemDirectoryHandle);
          } else if (handle.kind === "file" && /^상품정보_.*\.json$/i.test(name)) {
            yield handle as FileSystemFileHandle;
          }
        }
      }

      for await (const fileHandle of findInfoFiles(dbHandle)) {
        found += 1;
        try {
          const info = JSON.parse(await (await fileHandle.getFile()).text());
          // 예전 파일은 product 안이 아니라 최상위에 상품 필드가 저장되어 있습니다.
          const legacyProduct = info?.product || info;
          const oldModel = String(info?.model || "").trim();
          const oldTitle = String(info?.title || "").trim();
          if (!oldModel || !oldTitle || !legacyProduct?.category) {
            failed += 1;
            lastError = "필수 정보(모델명·상품명·카테고리)가 없는 JSON 파일";
            continue;
          }
          const res = await fetch("/api/google-sheet", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              product: { ...DEFAULT_PRODUCT, ...legacyProduct },
              model: oldModel,
              title: oldTitle,
              tags: info.tags || "",
              sourcingUrl: info.sourcingUrl || "",
              syncMode: "skipDuplicate",
              operationId: globalThis.crypto?.randomUUID?.() || `migration-${Date.now()}-${found}`,
            }),
          });
          const result = await res.json().catch(() => ({}));
          if (result.duplicate) duplicates += 1;
          else if (res.ok && result.synced) migrated += 1;
          else {
            failed += 1;
            lastError = result.error || (result.configured === false ? "Google 시트 연동 미설정" : "Google 시트 저장 실패");
          }
        } catch (error) {
          failed += 1;
          lastError = error instanceof Error ? error.message : "JSON 읽기 실패";
        }
      }
      if (!found) {
        setBatchStatus("기존 DB 이전 실패 · 선택한 폴더 안에서 상품정보_*.json 파일을 찾지 못했습니다.");
      } else {
        setBatchStatus(
          `기존 DB 이전 완료 · 발견 ${found}개 · 신규 ${migrated}개 · 중복 건너뜀 ${duplicates}개 · 실패 ${failed}개` +
          (lastError ? ` · 마지막 오류: ${lastError}` : "")
        );
      }
    } catch (e) {
      setBatchStatus(`오류: ${e instanceof Error ? e.message : "기존 DB 이전 실패"}`);
    } finally {
      setBatchBusy(false);
    }
  };

  // 2026-10-27 상품수정용: 이미 등록된 상품의 이미지만 고칠 때. 견적서·제품DB·등록 폴더는 건드리지 않고,
  // 올린 썸네일·추가이미지·상세페이지·라벨 중 있는 것만 상품등록자동저장\카테고리\모델명\수정\ 에 한 번에 저장한다(없는 것은 건너뜀).
  const saveForEdit = async () => {
    const folderModel = model.trim();
    if (!folderModel) {
      setBatchStatus("모델명을 먼저 입력해주세요.");
      return;
    }
    setBatchBusy(true);
    setBatchStatus("수정용 파일을 만들고 있습니다...");
    let stage = "상세페이지 만들기";
    try {
      let preview = detailPreview;
      if (!preview && detailImages.length) {
        try {
          const built = await composeDetailPage();
          preview = built.dataUrl;
          setDetailPreview(preview);
          setLogoAppliedPreview(preview);
        } catch { /* 상세페이지를 못 만들어도 나머지는 저장한다 */ }
      }
      stage = "이미지·라벨 파일 만들기";
      const { files } = await collectInput(preview, false, true);
      if (!files.length) {
        setBatchStatus("저장할 파일이 없습니다. 썸네일·추가이미지·상세페이지 중 하나 이상을 넣어주세요.");
        return;
      }
      stage = "모델명\\수정 폴더에 저장";
      const savedAt = await saveThumbOnlyFiles(folderModel, files.map(file => ({ name: file.filename, blob: file.blob })), setBatchStatus);
      if (!savedAt) {
        setBatchStatus("저장하지 못했습니다. 위 메시지를 확인해 주세요.");
        return;
      }
      const extraCount = files.filter(file => new RegExp(`^${folderModel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+\\.jpg$`, "i").test(file.filename)).length;
      const hasDetail = files.some(file => file.filename.toLowerCase() === `${folderModel}.jpg`.toLowerCase());
      const hasLabel = files.some(file => file.filename.startsWith("라벨_"));
      const thumbCount = Math.max(0, files.length - extraCount - (hasDetail ? 1 : 0) - (hasLabel ? 1 : 0));
      setDbSavedFiles(files.map(file => file.filename));
      setBatchStatus(
        `상품수정 파일 저장 완료 · ${files.length}개 → ${savedAt}\\` +
        ` (썸네일 ${thumbCount} · 추가이미지 ${extraCount} · 상세페이지 ${hasDetail ? "있음" : "없음"} · 라벨 ${hasLabel ? "있음" : "없음"})`
      );
    } catch (e) {
      setBatchStatus(`오류(${stage} 단계): ${e instanceof Error ? e.message : "저장 실패"}`);
    } finally {
      setBatchBusy(false);
    }
  };

  // 2026-12-08 도매꾹용: 제품DB가 아니라 구글시트 '재고과다' 탭에 저장한다(모델SKU가 이미 있으면 그 행을 덮어씀).
  // 현재상태는 '도매꾹 파일생성'으로 자동 입력(실제 도매꾹 등록 후 '도매꾹 등록완료'는 사용자가 직접 바꿈). 견적서만 빼고 대표이미지·썸네일·상세페이지·라벨 등은
  // 전체제품사진\01\모델명\도매꾹\ 에 저장하고, 같은 모델의 기존 사진은 01\모델명 안 '원본'(예전 수정·도매꾹 폴더 파일은 '수정'·'도매꾹')으로 모은다.
  const saveForDomeggook = async () => {
    const required: string[] = [];
    if (!model) required.push("모델명");
    if (!product.category) required.push("카테고리");
    if (!product.dimension.trim()) required.push("치수");
    if (sizeRequired && !product.sizes.trim()) required.push("사이즈");
    if (required.length) {
      setBatchStatus(`필수 항목 부족: ${required.join(", ")}`);
      return;
    }
    try {
      requireVariantImages({ skipPhotos: true });
    } catch (error) {
      setBatchStatus(`오류: ${error instanceof Error ? error.message : "옵션 사진을 확인해주세요."}`);
      return;
    }
    if (!dbHandle) {
      setBatchStatus("먼저 상품등록자동저장 폴더를 선택해주세요. 구글시트와 파일은 아무것도 변경하지 않았습니다.");
      return;
    }
    setDomeMoveLog([]);
    setPendingDomeMove(null);
    setSimilarPick(null);
    // 폴더 선택·권한 창은 버튼을 누른 직후에만 열리므로 다른 작업보다 먼저 확인한다.
    if (!(await ensureReadWritePermission(dbHandle))) {
      setBatchStatus("오류: 상품등록자동저장 폴더 쓰기 권한이 필요합니다. 구글시트와 파일은 아무것도 변경하지 않았습니다.");
      return;
    }
    setBatchStatus("전체제품사진 폴더를 확인하고 있습니다...");
    const connected = await prepareDomeggookRoot();
    if ("cancelled" in connected) {
      setBatchStatus("폴더 선택을 취소했습니다. 구글시트와 파일은 아무것도 변경하지 않았습니다. (처음 한 번: 저장 버튼을 다시 누르고 G:\\내 드라이브\\전체제품사진 폴더를 골라주세요.)");
      return;
    }
    if ("error" in connected) {
      setBatchStatus(`오류: ${connected.error} 구글시트와 파일은 아무것도 변경하지 않았습니다.`);
      return;
    }
    const domeRoot = connected.root;
    // 2026-12-14 도매꾹 썸네일을 깜빡하고 저장하는 일을 막는다.
    if (!(domeThumbKey && getSlotValue(domeThumbKey)?.dataUrl) && !window.confirm(
      "도매꾹 썸네일이 지정되지 않았습니다. 그래도 저장할까요?\n\n" +
      "· 확인 = 그래도 저장(도매꾹 썸네일 파일 없이 저장)\n" +
      "· 취소 = 저장 안 함 → 4번 사진 카드에서 '도매꾹썸네일'을 누른 뒤 다시 저장"
    )) {
      setBatchStatus("저장하지 않았습니다. 4번 이미지 칸의 사진 카드에서 '도매꾹썸네일'을 누른 뒤 다시 저장해 주세요. 구글시트와 파일은 아무것도 변경하지 않았습니다.");
      // 2026-12-15 취소하면 5번 이미지 칸으로 화면을 옮기고 '도매꾹썸네일' 버튼을 잠깐 깜빡여 알려 준다.
      window.setTimeout(() => {
        const section = document.getElementById("coupang-images-section");
        if (!section) return;
        section.scrollIntoView({ behavior: "smooth", block: "start" });
        section.classList.remove("domeThumbAttention");
        void section.offsetWidth;
        section.classList.add("domeThumbAttention");
        window.setTimeout(() => section.classList.remove("domeThumbAttention"), 2600);
      }, 100);
      return;
    }
    setBatchBusy(true);
    let stage = "준비";
    try {
      if (!await ensureNoidbActionSession()) {
        setBatchStatus("도매꾹용 저장을 취소했습니다. 구글시트는 변경하지 않았습니다.");
        return;
      }
      stage = "기존 원본 사진 찾기";
      setBatchStatus("이 모델의 기존 원본 사진을 찾고 있습니다...");
      // 2026-12-14 원본 찾기에서 폴더·파일이 사라져 있어도(이동·정리 직후, 구글드라이브 동기화 중) 저장은 멈추지 않는다. 원본 이동만 건너뛴다.
      const scan = await scanOriginals(domeRoot, model.trim(), [], await recordedOriginFolders()).catch(error => ({
        folders: [], items: [], legacyDirs: [], similar: [],
        review: [`기존 원본 사진 찾기를 건너뜀(${error instanceof Error ? error.message : "폴더를 찾지 못함"}) · 원본은 옮기지 않았습니다`],
      }) as Awaited<ReturnType<typeof scanOriginals>>);
      stage = "상세페이지·파일 만들기";
      setBatchStatus("도매꾹용 파일을 만들고 있습니다...");
      let preview = detailPreview;
      if (!preview && detailImages.length) {
        try {
          const built = await composeDetailPage();
          preview = built.dataUrl;
          setDetailPreview(preview);
          setLogoAppliedPreview(preview);
        } catch { /* 상세페이지를 못 만들어도 나머지는 저장한다 */ }
      }
      const { files } = await collectProductDbFiles(await buildCollectInput(preview), { syncGoogleSheet: false, skipQuote: true });
      if (!files.length) throw new Error("저장할 파일이 없습니다. 썸네일·추가이미지·상세페이지 중 하나 이상을 넣어주세요.");
      // 연결 폴더가 전체제품사진이면 그 안 상품등록자동저장으로 바꾼다. 상품등록자동저장이 아니면 시트·파일 모두 저장하지 않는다.
      const dbRoot = await resolveProductDbRoot(dbHandle);
      if (dbRoot.name !== PRODUCT_DB_FOLDER_NAME) throw new Error(`저장 폴더가 '${PRODUCT_DB_FOLDER_NAME}'가 아닙니다(현재 ${dbRoot.name}). '저장 폴더 바꾸기'에서 전체제품사진 안의 ${PRODUCT_DB_FOLDER_NAME} 폴더를 골라주세요. 구글시트와 파일은 아무것도 변경하지 않았습니다.`);
      const dbModel = await ensureDbModelDir(dbRoot, model.trim(), product.category);
      if (!dbModel) throw new Error("상품등록자동저장의 모델 폴더를 만들지 못했습니다.");
      // 상세페이지(모델명.jpg)는 그대로 두고, 세로 1200px 조각(모델명_01.jpg …)을 같은 폴더에 추가한다.
      const detailFile = files.find(file => file.filename.toLowerCase() === `${model.trim()}.jpg`.toLowerCase());
      let pieces: { name: string; blob: Blob }[] = [];
      let splitNote = "상세 분할 없음(상세페이지 미생성)";
      if (detailFile) {
        pieces = await splitDetailImage(detailFile.blob, model.trim());
        splitNote = `상세 분할 ${pieces.length}조각(${pieces.map(piece => piece.name).join(", ")})`;
      }
      const domeThumbSlot = domeThumbKey ? getSlotValue(domeThumbKey) : null;
      const domeThumbFile = domeThumbSlot?.dataUrl ? [{ name: domeThumbName(model.trim()), blob: await makeDomeThumbBlob(domeThumbSlot.dataUrl) }] : [];
      const writeList = [...files.map(file => ({ name: file.filename, blob: file.blob })), ...pieces, ...domeThumbFile];

      // 2026-12-14 덮어쓰기 안전장치: 이미 저장한 적 있는 상품이면 시트에서 바뀌는 칸과 바뀌는 파일을 먼저 보여 주고 확인받는다.
      stage = "기존 저장 내용 비교";
      setBatchStatus("이미 저장된 재고과다 행·도매꾹 파일과 비교하고 있습니다(아직 아무것도 바꾸지 않음)...");
      const sheetCheck = await previewOverstockSheet(await buildCollectInput(preview));
      const fileDiff = await diffModelFiles(dbModel, DOMEGGOOK_SUBFOLDER_NAME, writeList, model.trim(), detailFile ? pieces.length : null);
      const sheetChanges = sheetCheck.existing.flatMap(item => item.changes.map(change => ({ sku: item.sku, ...change })));
      const doneSkus = sheetCheck.existing.filter(item => item.status.includes("등록완료")).map(item => item.sku);
      const short = (value: string) => { const v = value.replace(/\s+/g, " ").trim(); return v ? (v.length > 30 ? `${v.slice(0, 30)}…` : v) : "(빈칸)"; };
      if (sheetChanges.length || fileDiff.changed.length || fileDiff.stale.length) {
        const lines = sheetChanges.slice(0, 12).map(change => `· ${change.sku} ${change.name}: ${short(change.before)} → ${short(change.after)}`);
        if (sheetChanges.length > 12) lines.push(`· …외 ${sheetChanges.length - 12}칸`);
        const askedAt = Date.now();
        const ok = window.confirm(
          `⚠ 이미 저장한 적 있는 상품입니다. 아래 내용이 바뀝니다.\n\n` +
          (doneSkus.length ? `※ 이미 '도매꾹 등록완료'인 옵션: ${doneSkus.join(", ")}\n\n` : "") +
          (sheetChanges.length ? `[구글시트 재고과다 탭] 바뀌는 칸 ${sheetChanges.length}개\n${lines.join("\n")}\n\n` : `[구글시트 재고과다 탭] 바뀌는 칸 없음${sheetCheck.newSkus.length ? ` (새 옵션 ${sheetCheck.newSkus.length}행 추가)` : ""}\n\n`) +
          `[파일: ${dbModel.rel}\\도매꾹]\n` +
          `· 내용이 바뀌어 덮어쓸 파일 ${fileDiff.changed.length}개${fileDiff.changed.length ? `: ${fileDiff.changed.slice(0, 6).join(", ")}${fileDiff.changed.length > 6 ? " …" : ""}` : ""}\n` +
          (fileDiff.stale.length ? `· 조각 수가 줄어 지울 예전 조각 ${fileDiff.stale.length}개: ${fileDiff.stale.join(", ")}\n` : "") +
          `· 새 파일 ${fileDiff.added.length}개 · 똑같은 파일 ${fileDiff.same.length}개(그대로)\n\n` +
          `바뀌기 전 시트 값은 숨은 탭 '재고과다_덮어쓰기기록'에, 바뀌기 전 파일은 '${model.trim()}\\도매꾹_이전파일' 폴더에 먼저 보관합니다.\n\n` +
          `화면 내용(사진·가격·옵션)이 맞으면 확인, 아니면 취소를 누르세요. 취소하면 아무것도 바꾸지 않습니다.`
        );
        if (!ok) {
          const blocked = Date.now() - askedAt < 300;
          setBatchStatus(blocked
            ? "확인창이 크롬에서 자동으로 막혔습니다(저장 중 다른 탭·창을 보고 있었던 것 같습니다). 구글시트와 파일은 아무것도 변경하지 않았습니다. 이 화면을 보면서 다시 저장해 주세요."
            : `저장을 취소했습니다. 구글시트와 파일은 아무것도 변경하지 않았습니다.${sheetChanges.length ? ` (바뀔 뻔한 칸: ${sheetChanges.slice(0, 5).map(change => `${change.sku} ${change.name}`).join(", ")}${sheetChanges.length > 5 ? " …" : ""})` : ""}`);
          return;
        }
      }
      stage = "구글시트 재고과다 탭 저장";
      setBatchStatus("구글시트 재고과다 탭에 저장하고 있습니다...");
      const sync = await syncProductDbToGoogleSheet(await buildCollectInput(preview), { overstock: true });
      if (!sync.ok) throw new Error(`${sync.message} · 파일과 원본 사진은 변경하지 않았습니다.`);
      stage = "모델명\\도매꾹 폴더에 저장";
      setBatchStatus("상품등록자동저장의 모델 폴더(도매꾹)에 파일을 저장하고 있습니다...");
      const backupStamp = new Date().toLocaleString("sv-SE").replace(/[: ]/g, "-").slice(0, 16);
      const backedUpAt = await backupModelFiles(dbModel, DOMEGGOOK_SUBFOLDER_NAME, [...fileDiff.changed, ...fileDiff.stale], backupStamp);
      const savedAt = await writeModelFiles(dbModel, DOMEGGOOK_SUBFOLDER_NAME, writeList);
      const removedStale = pieces.length ? await removeStaleDetailPieces(dbModel, DOMEGGOOK_SUBFOLDER_NAME, model.trim(), pieces.length) : [];
      setDbSavedFiles(writeList.map(item => item.name));
      const base = `${sync.message} · 파일 ${files.length}개 + ${splitNote}${domeThumbFile.length ? ` + 도매꾹 썸네일(${domeThumbFile[0].name})` : " · 도매꾹 썸네일 없음"} 저장 → ${savedAt}\\ (견적서 제외)` + (removedStale.length ? ` · 줄어든 예전 조각 삭제: ${removedStale.join(", ")}` : "") + (backedUpAt ? ` · 바뀌기 전 파일 ${fileDiff.changed.length + fileDiff.stale.length}개 보관 → ${backedUpAt}` : "");
      if (scan.similar.length && !scan.items.some(item => item.source === "01")) {
        setDomeMoveLog(scan.review.map(line => `확인 필요(옮기지 않음): ${line}`));
        setSimilarPick({ root: domeRoot, dbModel, base, model: model.trim(), similar: scan.similar, selected: defaultSimilarPick(scan.similar) });
        setBatchStatus(`${base} · ${model.trim()}와 이름이 똑같은 원본 폴더는 없고, 이름이 비슷한 폴더 ${scan.similar.length}개를 찾았습니다(예전 모델명·뒤에 이름 붙음). 아직 아무것도 옮기지 않았습니다. 아래에서 이 상품 원본이 맞는 폴더를 체크하고 '이동하기'를 눌러 주세요.`);
        return;
      }
      if (!scan.items.length) {
        setDomeMoveLog(scan.review.map(line => `확인 필요(옮기지 않음): ${line}`));
        setBatchStatus(`${base} · 이동할 기존 원본 파일을 찾지 못했습니다(01·02·예전 폴더에 ${model.trim()} 없음). 원본은 아무것도 옮기지 않았습니다.` + (scan.review.length ? ` 확인 필요 ${scan.review.length}건은 아래 목록을 보세요.` : ""));
        return;
      }
      const count01 = scan.items.filter(item => item.source === "01").length;
      const count02 = scan.items.filter(item => item.source === "02").length;
      const countLegacy = scan.items.length - count01 - count02;
      const sizeMb = Math.round(scan.items.reduce((sum, item) => sum + item.size, 0) / 1048576);
      const askedAt = Date.now();
      if (!window.confirm(
        `기존 원본 파일 ${scan.items.length}개(약 ${sizeMb}MB)를 이동합니다.\n` +
        `· 01 모델 폴더: ${count01}개\n· 02 복합촬영 자료: ${count02}개\n· 신상등록대기·예전 제품이미지수정·도매꾹 상세이미지 폴더: ${countLegacy}개\n` +
        `출처: ${scan.folders.join(" / ")}\n` +
        (scan.review.length ? `※ 다른 모델명이 함께 든 ${scan.review.length}건은 옮기지 않고 '확인 필요'로만 표시합니다.\n` : "") +
        `→ ` +
        `상품등록자동저장\\${dbModel.rel} 안의 원본·수정·도매꾹 폴더로 '이동'합니다.\n\n` +
        `복사해서 같은지 확인한 파일만 원래 자리에서 지우고, 같은 파일이 이미 있으면 중복으로 정리합니다.\n` +
        `(드라이브 휴지통에서 30일간 복구할 수 있습니다.) 이동할까요?\n\n취소하면 원본은 그대로 두고, 위에서 저장한 파일과 구글시트만 유지합니다.`
      )) {
        // 0.3초 안에 취소로 끝나면 사람이 누른 게 아니라 크롬이 확인창을 막은 것(저장 중 다른 탭·창을 보고 있었을 때 등)이다.
        const blocked = Date.now() - askedAt < 300;
        setPendingDomeMove({ dbModel, scan, base });
        setDomeMoveLog(scan.review.map(line => `확인 필요(옮기지 않음): ${line}`));
        setBatchStatus(blocked
          ? `${base} · 원본 이동 확인창이 크롬에서 자동으로 막혔습니다(저장 중 다른 탭·창을 보고 있었던 것 같습니다). 원본 ${scan.items.length}개는 그대로입니다. 아래 '원본 ${scan.items.length}개 이동하기' 버튼을 누르면 이동합니다.`
          : `${base} · 원본 이동은 취소했습니다(원본 ${scan.items.length}개 그대로). 옮기려면 아래 '원본 ${scan.items.length}개 이동하기' 버튼을 누르세요.`);
        return;
      }
      stage = "원본 사진 이동";
      await runDomeMove(dbModel, scan, base);
    } catch (e) {
      setBatchStatus(`오류(${stage} 단계): ${e instanceof Error ? e.message : "저장 실패"}`);
    } finally {
      setBatchBusy(false);
    }
  };

  /** 도매꾹용 저장 뒤 원본 사진 이동(확인창 또는 화면 버튼에서 호출). */
  const runDomeMove = async (dbModel: ModelDirResult, scan: Awaited<ReturnType<typeof scanOriginals>>, base: string) => {
      setPendingDomeMove(null);
      const report = await moveOriginals(dbModel, scan.items, (done, total) => setBatchStatus(`원본 사진을 이동하고 있습니다... ${done}/${total}`), scan.review, scan.legacyDirs);
      setDomeMoveLog([
        ...report.moved.map(line => `이동: ${line}`),
        ...report.duplicates.map(line => `중복정리: ${line}`),
        ...report.failed.map(line => `실패(원본 그대로): ${line}`),
        ...report.review.map(line => `확인 필요(옮기지 않음): ${line}`),
        ...report.removedFolders.map(line => `빈 원래 폴더 삭제: ${line}`),
        ...report.keptFolders.map(line => `원래 폴더 남김: ${line}`),
      ]);
      const summary = `원본 이동 ${report.moved.length}개 · 중복정리 ${report.duplicates.length}개 · 실패 ${report.failed.length}개 · 확인 필요 ${report.review.length}건 · 빈 폴더 ${report.removedFolders.length}개 정리 → ${report.target} (기록: 모델명 폴더의 원본이동기록.txt)`;
      setBatchStatus(report.failed.length ? `오류: ${summary} · 실패한 파일은 원래 자리에 그대로 있습니다. 아래 목록을 확인하세요. · ${base}` : `${summary} · ${base}`);
  };

  /** 2026-12-14 '빈 폴더 찾기' 버튼: 지우지 않고 목록만 보여준다. */
  const findEmptyFolders = async () => {
    if (emptyBusy || batchBusy) return;
    const connected = await prepareDomeggookRoot();
    if (!("root" in connected)) { setEmptyStatus("cancelled" in connected ? "폴더 연결을 취소했습니다. 아무것도 지우지 않았습니다." : `오류: ${connected.error}`); return; }
    setEmptyBusy(true);
    setEmptyFolders(null);
    setEmptyLog([]);
    try {
      const list = await findEmptyModelFolders(connected.root, checked => setEmptyStatus(`빈 폴더를 찾고 있습니다... 모델 폴더 ${checked}개 확인`));
      setEmptyFolders(list);
      setEmptyStatus(list.length ? `빈 폴더 ${list.length}개를 찾았습니다. 아직 아무것도 지우지 않았습니다. 아래 목록을 확인하고 '삭제' 버튼을 눌러 주세요.` : "빈 모델 폴더가 없습니다. 지울 것이 없습니다.");
    } catch (e) {
      setEmptyStatus(`오류: ${e instanceof Error ? e.message : "빈 폴더 찾기 실패"}`);
    } finally {
      setEmptyBusy(false);
    }
  };

  /** 2026-12-14 찾은 빈 폴더 삭제(확인창 필수). 지우기 직전에 다시 비었는지 본다. */
  const deleteEmptyFolders = async () => {
    if (!emptyFolders?.length || emptyBusy) return;
    if (!window.confirm(`빈 폴더 ${emptyFolders.length}개를 삭제합니다.\n사진 등 파일이 하나라도 들어 있는 폴더는 지우지 않고 건너뜁니다.\n(구글드라이브 휴지통에서 30일간 복구할 수 있습니다.)\n삭제할까요?`)) {
      setEmptyStatus("삭제를 취소했습니다. 아무것도 지우지 않았습니다.");
      return;
    }
    setEmptyBusy(true);
    try {
      const result = await removeEmptyModelFolders(emptyFolders, (done, total) => setEmptyStatus(`빈 폴더를 지우고 있습니다... ${done}/${total}`));
      setEmptyLog([...result.removed.map(line => `삭제: ${line}`), ...result.skipped.map(line => `건너뜀: ${line}`)]);
      setEmptyStatus(`빈 폴더 ${result.removed.length}개 삭제 · 건너뜀 ${result.skipped.length}개`);
      setEmptyFolders(null);
    } catch (e) {
      setEmptyStatus(`오류: ${e instanceof Error ? e.message : "빈 폴더 삭제 실패"}`);
    } finally {
      setEmptyBusy(false);
    }
  };

  /** 화면의 '원본 N개 이동하기' 버튼. 버튼을 누른 것 자체가 확인이므로 확인창을 다시 띄우지 않는다. */
  const movePendingDomeOriginals = async () => {
    if (!pendingDomeMove || batchBusy) return;
    if (dbHandle && !(await ensureReadWritePermission(dbHandle))) {
      setBatchStatus("폴더 쓰기 권한이 없어 원본을 옮기지 않았습니다. 다시 눌러 권한을 허용해주세요.");
      return;
    }
    setBatchBusy(true);
    try {
      await runDomeMove(pendingDomeMove.dbModel, pendingDomeMove.scan, pendingDomeMove.base);
    } catch (e) {
      setBatchStatus(`오류(원본 사진 이동 단계): ${e instanceof Error ? e.message : "이동 실패"} · 실패한 파일은 원래 자리에 그대로 있습니다.`);
    } finally {
      setBatchBusy(false);
    }
  };

  /** 2026-12-14 사진선택 '등록 준비' 기록에서 이 모델(또는 예전 모델명 wg↔wm)의 원본 폴더(01\...) 목록을 읽는다. */
  const recordedOriginFolders = async (target?: string) => {
    const names = target ? [target] : [model.trim(), reregisterModelName.trim()];
    const paths = await recordedPhotoPaths(names).catch(() => []);
    // 2026-12-16 사진선택 기록이 01 밖(03 등)이어도 모델번호 맞는 폴더를 체크 목록 후보로 올린다.
    return [...recordedModelFolders(paths), ...recordedOutsideFolders(paths, names)];
  };
  /** 목록에서 미리 체크할 폴더: 사진선택 기록에 있는 폴더, 없으면 후보가 하나일 때만 그 폴더. */
  const defaultSimilarPick = (similar: { rel: string; recorded: boolean }[]) => {
    const recorded = similar.filter(item => item.recorded).map(item => item.rel);
    return recorded.length ? recorded : similar.length === 1 ? [similar[0].rel] : [];
  };

  /** 이름이 비슷한 폴더 중 체크한 폴더의 원본을 옮긴다. 버튼을 누른 것이 확인이다(같은 이름 파일은 덮어쓰지 않고 _2로 저장, 같은 내용은 중복 정리). */
  const moveSimilarPicked = async () => {
    if (!similarPick || batchBusy) return;
    if (!similarPick.selected.length) {
      setBatchStatus("옮길 폴더를 하나 이상 체크해 주세요. 아무것도 옮기지 않았습니다.");
      return;
    }
    if (dbHandle && !(await ensureReadWritePermission(dbHandle))) {
      setBatchStatus("폴더 쓰기 권한이 없어 원본을 옮기지 않았습니다. 다시 눌러 권한을 허용해주세요.");
      return;
    }
    if (!(await ensureReadWritePermission(similarPick.root))) {
      setBatchStatus("전체제품사진 폴더 쓰기 권한이 없어 원본을 옮기지 않았습니다. 다시 눌러 권한을 허용해주세요.");
      return;
    }
    const pick = similarPick;
    setBatchBusy(true);
    try {
      setBatchStatus("고른 폴더의 원본 사진을 확인하고 있습니다...");
      const scan = await scanOriginals(pick.root, pick.model, pick.selected, pick.selected);
      if (!scan.items.length) {
        setBatchStatus("고른 폴더에 옮길 파일이 없습니다. 아무것도 옮기지 않았습니다.");
        return;
      }
      setSimilarPick(null);
      await runDomeMove(pick.dbModel, scan, pick.base);
      showNextSimilar();
    } catch (e) {
      setBatchStatus(`오류(원본 사진 이동 단계): ${e instanceof Error ? e.message : "이동 실패"} · 실패한 파일은 원래 자리에 그대로 있습니다.`);
      showNextSimilar();
    } finally {
      setBatchBusy(false);
    }
  };

  /**
   * 2026-12-10 AI상품등록 저장 때: 전체제품사진(01\모델명·제품이미지수정·도매꾹 상세이미지·02 복합촬영)에 흩어진 이 모델 사진을
   * 상품등록자동저장\카테고리\모델명\원본(수정·도매꾹) 으로 이동한다. 확인창을 거치고, 복사→내용 비교→원본 삭제 순서. 결과 문구를 돌려준다.
   */
  const gatherOriginalsToDb = async (photoRoot: FileSystemDirectoryHandle, dbModel: ModelDirResult): Promise<string> => {
    setBatchStatus("전체제품사진에서 이 모델의 사진을 찾고 있습니다...");
    setSimilarPick(null);
    const scan = await scanOriginals(photoRoot, model.trim(), [], await recordedOriginFolders());
    setDomeMoveLog(scan.review.map(line => `확인 필요(옮기지 않음): ${line}`));
    if (scan.similar.length && !scan.items.some(item => item.source === "01")) {
      const base = "등록 저장 완료";
      setSimilarPick({ root: photoRoot, dbModel, base, model: model.trim(), similar: scan.similar, selected: defaultSimilarPick(scan.similar) });
      return `사진 모으기: 이름이 똑같은 원본 폴더는 없고 비슷한 폴더 ${scan.similar.length}개를 찾았습니다. 아직 옮기지 않았습니다. 아래에서 맞는 폴더를 체크하고 '이동하기'를 눌러 주세요.`;
    }
    if (!scan.items.length) return `전체제품사진에서 옮길 ${model.trim()} 사진을 찾지 못했습니다.` + (scan.review.length ? ` 확인 필요 ${scan.review.length}건은 아래 목록을 보세요.` : "");
    const count = (source: string) => scan.items.filter(item => item.source === source).length;
    const sizeMb = Math.round(scan.items.reduce((sum, item) => sum + item.size, 0) / 1048576);
    // 2026-12-17 이름이 정확히 같은 01 모델 폴더의 사진만 있으면(02·옛 폴더 없음) 묻지 않고 바로 모은다. 복사 비교 후 지우는 안전장치는 그대로.
    const onlyExact01 = scan.items.every(item => item.source === "01");
    if (!onlyExact01 && !window.confirm(
      `${model.trim()} 기존 사진 ${scan.items.length}개(약 ${sizeMb}MB)를 상품등록자동저장\\${dbModel.rel} 안으로 모읍니다.\n` +
      `· 01 모델 폴더: ${count("01")}개 → 원본\n· 02 복합촬영 자료: ${count("02")}개 → 원본\n· 신상등록대기: ${count("waiting")}개 → 원본\n· 예전 제품이미지수정·도매꾹 상세이미지 폴더: ${count("legacy")}개 → 수정·도매꾹·원본\n` +
      `출처: ${scan.folders.join(" / ")}\n` +
      (scan.review.length ? `※ 다른 모델명이 함께 든 ${scan.review.length}건은 옮기지 않고 '확인 필요'로만 표시합니다.\n` : "") +
      `\n복사해서 같은지 확인한 파일만 원래 자리에서 지우고, 같은 파일이 이미 있으면 중복으로 정리합니다. 이동할까요?\n(취소하면 아무것도 옮기지 않습니다. 위 등록 저장은 이미 끝났습니다.)`
    )) return "사진 모으기는 취소했습니다(아무것도 옮기지 않음).";
    const report = await moveOriginals(dbModel, scan.items, (done, total) => setBatchStatus(`사진을 모으고 있습니다... ${done}/${total}`), scan.review, scan.legacyDirs);
    setDomeMoveLog([
      ...report.moved.map(line => `이동: ${line}`),
      ...report.duplicates.map(line => `중복정리: ${line}`),
      ...report.failed.map(line => `실패(원본 그대로): ${line}`),
      ...report.review.map(line => `확인 필요(옮기지 않음): ${line}`),
    ]);
    return `사진 모으기: 이동 ${report.moved.length} · 중복정리 ${report.duplicates.length} · 실패 ${report.failed.length}${report.failed.length ? "(실패한 파일은 원래 자리에 그대로)" : ""} · 확인 필요 ${report.review.length} · 빈 폴더 ${report.removedFolders.length}개 정리 → ${report.target}`;
  };

  // 2026-12-29 사진 모으기를 건너뛴 모델(값이 있으면 '폴더 연결하고 지금 모으기' 버튼을 보인다).
  const [gatherSkipped, setGatherSkipped] = useState<{ category: string; model: string } | null>(null);

  /** 적어 둔 밀린 모델을 모아 결과 문구에 덧붙일 글을 돌려준다. 실패해도 저장 결과에는 영향이 없다. */
  const gatherPendingNote = async (photoRoot: FileSystemDirectoryHandle, skip: string) => {
    if (!dbHandle) return "";
    try {
      const result = await gatherPendingOriginals(photoRoot, await resolveProductDbRoot(dbHandle), { skip, confirm: message => window.confirm(message), progress: setBatchStatus });
      if (result.log.length) setDomeMoveLog(prev => [...prev, ...result.log]);
      return result.note;
    } catch (e) {
      return `밀린 사진 모으기 실패: ${e instanceof Error ? e.message : "알 수 없는 오류"}`;
    }
  };

  const connectAndGather = async () => {
    if (!gatherSkipped || !dbHandle || batchSaveRunning.current) return;
    batchSaveRunning.current = true;
    setBatchBusy(true);
    try {
      const connected = await prepareDomeggookRoot();
      if (!("root" in connected)) {
        setBatchStatus("error" in connected ? connected.error : "폴더 고르기를 취소했습니다. 밀린 목록에는 남아 있습니다.");
        return;
      }
      if (!(await ensureReadWritePermission(dbHandle))) { setBatchStatus("상품등록자동저장 폴더 쓰기 권한을 허용해 주세요."); return; }
      setGatherSkipped(null);
      setDomeMoveLog([]);
      const dbRoot = await resolveProductDbRoot(dbHandle);
      let note = "";
      // 지금 화면의 모델이면 비슷한 폴더 고르기까지 되는 원래 방식으로 모은다.
      if (gatherSkipped.model === model.trim()) {
        note = await gatherOriginalsToDb(connected.root, { dir: await ensureProductFolderTree(dbRoot, gatherSkipped.category, gatherSkipped.model), rel: `${gatherSkipped.category}\\${gatherSkipped.model}` });
        if (!/ 실패 [1-9]/.test(note)) await clearGatherPending(dbRoot, gatherSkipped.model);
      }
      const pendingNote = await gatherPendingNote(connected.root, "");
      setBatchStatus([note, pendingNote].filter(Boolean).join(" · ") || "모을 사진이 없습니다.");
    } catch (e) {
      setBatchStatus(`오류(사진 모으기): ${e instanceof Error ? e.message : "알 수 없는 오류"}`);
    } finally {
      setBatchBusy(false);
      batchSaveRunning.current = false;
    }
  };

  // 2026-12-29 저장해 둔 상품을 차례로 만든다. 하나가 실패해도 나머지는 계속하고, 실패한 것만 이유와 함께 남긴다.
  // 물어볼 것(02·옛 폴더 사진, 이름이 비슷한 폴더)은 다 만든 뒤 마지막에 모아서 묻는다.
  const similarRestRef = useRef<NonNullable<typeof similarPick>[]>([]);
  const showNextSimilar = () => setSimilarPick(similarRestRef.current.shift() || null);
  const [batchFailures, setBatchFailures] = useState<string[]>([]);
  const runSaveJobs = async () => {
    if (batchSaveRunning.current || !saveJobs.length) return;
    if (!dbHandle) return setBatchStatus("먼저 상품등록자동저장 폴더를 선택해주세요.");
    batchSaveRunning.current = true;
    setBatchBusy(true);
    setBatchFailures([]);
    const previousReady = uploadReady?.models || [];
    setUploadReady(null);
    let upload: { models: string[]; keep: string[]; excluded: string[]; summary: string } | null = null;
    try {
      if (!(await ensureReadWritePermission(dbHandle))) throw new Error("상품등록자동저장 폴더 쓰기 권한을 허용해 주세요.");
      // 폴더 선택 창은 버튼을 누른 직후에만 열린다.
      const connected = await prepareDomeggookRoot();
      const photoRoot = "root" in connected ? connected.root : null;
      if (!(await ensureNoidbActionSession())) throw new Error("취소했습니다. 아무것도 바꾸지 않았습니다.");
      const jobs = await listSaveJobs();
      const dbRoot = await resolveProductDbRoot(dbHandle);
      const failures: string[] = [];
      const done: ProductSaveJob[] = [];
      const moveNotes: string[] = [];
      const picks: NonNullable<typeof similarPick>[] = [];
      const ask: { model: string; dbModel: ModelDirResult; scan: Awaited<ReturnType<typeof scanOriginals>> }[] = [];
      setSimilarPick(null);
      similarRestRef.current = [];
      setDomeMoveLog([]);
      const later = async (job: ProductSaveJob, why: string) => {
        await markGatherPending(dbRoot, job.category, job.model).catch(() => undefined);
        setGatherSkipped({ category: job.category, model: job.model });
        moveNotes.push(`${job.model} ${why}`);
      };
      const move = async (model: string, dbModel: ModelDirResult, scan: Awaited<ReturnType<typeof scanOriginals>>) => {
        const report = await moveOriginals(dbModel, scan.items, (n, total) => setBatchStatus(`${model} 사진을 모으고 있습니다... ${n}/${total}`), scan.review, scan.legacyDirs);
        setDomeMoveLog(prev => [...prev, ...report.moved.map(line => `이동: ${line}`), ...report.duplicates.map(line => `중복정리: ${line}`), ...report.failed.map(line => `실패(원본 그대로): ${line}`)]);
        return report.failed.length;
      };
      for (const [index, job] of jobs.entries()) {
        setBatchStatus(`${index + 1}/${jobs.length} ${job.model} 파일을 만들고 있습니다...`);
        try {
          // 저장해 둔 뒤 시트가 바뀌었을 수 있으니 '전체 파일 저장'과 같은 조건으로 다시 확인한다.
          if (!job.sheetDone) {
            const check = await checkModelInGoogleDb(job.model);
            if (!(check.message === "사용 가능한 모델명" || check.reregisterable || (job.colorAdd && check.duplicate))) {
              throw new Error(`지금은 저장할 수 없는 모델입니다(${check.message}). 상품을 다시 열어 확인해 주세요.`);
            }
          }
          await writeSheetAndFiles(dbHandle, job, message => { job.sheetDone = message; return putSaveJob(job); });
          await deleteSaveJob(job.model);
          done.push(job);
          clearRegisteredModel(job.model);
          if (job.snapshot) await saveQuoteSnapshot(job.snapshot).catch(() => undefined);
        } catch (e) {
          const reason = e instanceof Error ? e.message : "저장 실패";
          failures.push(`${job.model}: ${reason}`);
          await putSaveJob({ ...job, error: reason }).catch(() => undefined);
          continue;
        }
        if (job.colorAdd) { moveNotes.push(`${job.model} 새 컬러 추가는 쿠팡에 직접 올려 주세요`); continue; }
        const kept = await saveKeptAiPhotos(dbHandle, job.category, job.model);
        if (kept.note) moveNotes.push(`${job.model} ${kept.note}`);
        if (!photoRoot) { await later(job, "사진 모으기는 나중에(전체제품사진 폴더 미연결)"); continue; }
        try {
          const scan = await scanOriginals(photoRoot, job.model, [], await recordedOriginFolders(job.model));
          const dbModel = { dir: await ensureProductFolderTree(dbHandle, job.category, job.model), rel: `${job.category}\\${job.model}` };
          setDomeMoveLog(prev => [...prev, ...scan.review.map(line => `${job.model} 확인 필요(옮기지 않음): ${line}`)]);
          if (scan.similar.length && !scan.items.some(item => item.source === "01")) {
            picks.push({ root: photoRoot, dbModel, base: `${job.model} 저장 완료`, model: job.model, similar: scan.similar, selected: defaultSimilarPick(scan.similar) });
          } else if (scan.items.length && !scan.items.every(item => item.source === "01")) {
            ask.push({ model: job.model, dbModel, scan });
          } else {
            if (scan.items.length && await move(job.model, dbModel, scan)) await later(job, "사진 일부를 못 옮겨 적어 둠");
            else await clearGatherPending(dbRoot, job.model).catch(() => undefined);
          }
        } catch (e) {
          await later(job, `사진 모으기 실패(${e instanceof Error ? e.message : "알 수 없는 오류"})`);
        }
      }
      if (ask.length && window.confirm(`아래 ${ask.length}개 상품은 02·예전 폴더에도 사진이 있어요. 상품등록자동저장의 모델 폴더로 옮길까요?\n\n${ask.map(item => `· ${item.model}: ${item.scan.items.length}개 (${item.scan.folders.join(" / ")})`).join("\n")}\n\n(취소하면 옮기지 않습니다. 파일 저장은 이미 끝났습니다.)`)) {
        for (const item of ask) {
          try {
            if (await move(item.model, item.dbModel, item.scan)) moveNotes.push(`${item.model} 사진 일부를 못 옮김`);
          } catch (e) {
            moveNotes.push(`${item.model} 사진 모으기 실패(${e instanceof Error ? e.message : "알 수 없는 오류"})`);
          }
        }
      }
      if (photoRoot) {
        const pendingNote = await gatherPendingNote(photoRoot, "");
        if (pendingNote) moveNotes.push(pendingNote);
      }
      const needPick = picks.length > 0;
      setSimilarPick(picks.shift() || null);
      similarRestRef.current = picks;
      setBatchFailures(failures);
      // 새 컬러만 추가한 상품은 사진이 따로 저장돼 자동 올리기에서 뺀다. 실패한 상품도 뺀다.
      const made = done.filter(job => !job.colorAdd).map(job => job.model);
      const excluded = [...failures, ...done.filter(job => job.colorAdd).map(job => `${job.model}: 새 컬러 추가는 직접 올려 주세요(${job.category}\\${job.model}_컬러추가 폴더)`)];
      const failedKeys = new Set(failures.map(line => jobKey(line.split(":")[0])));
      const keep = previousReady.filter(name => !failedKeys.has(jobKey(name)));
      await refreshSaveJobs();
      await loadQuoteQueue();
      setRegisteredModels(readRegisteredModels());
      const summary = `${failures.length ? "오류: " : ""}${done.length}개 상품 파일 생성 완료${failures.length ? ` · 실패 ${failures.length}개는 빼고, 저장해 둔 목록에 남겼습니다` : ""}${moveNotes.length ? ` · ${moveNotes.join(" · ")}` : ""}${needPick ? " · 아래에서 원본 폴더를 확인해 주세요" : ""}`;
      setBatchStatus(summary);
      if (made.length) upload = { models: made, keep, excluded, summary };
      else setUploadReady(keep.length ? { models: keep, excluded } : null);
    } catch (e) {
      setBatchStatus(`오류: ${e instanceof Error ? e.message : "모두 만들기 실패"}`);
      await refreshSaveJobs();
    } finally {
      setBatchBusy(false);
      batchSaveRunning.current = false;
    }
    if (upload) await uploadMade(upload.models, upload.keep, upload.excluded, upload.summary);
  };

  const goToBasicInfo = () => document.getElementById("basic-info-section")?.scrollIntoView({ behavior: "smooth", block: "start" });

  // 2026-12-18 저장 버튼이 두 번 눌려(아래 버튼+떠있는 버튼) 저장·원본 이동이 동시에 돌면 늦은 쪽이 '파일 없음'으로 실패 표시되던 문제: 클릭 즉시 잠근다.
  const batchSaveRunning = useRef(false);
  const batchSave = async () => {
    if (batchSaveRunning.current) return;
    batchSaveRunning.current = true;
    try { await batchSaveInner(); } finally { batchSaveRunning.current = false; }
  };

  // 2026-12-29 '저장해 두기': '전체 파일 저장'과 같은 확인을 지금 끝내고, 시트·파일 저장은 '모두 파일 만들기' 때 한다.
  const queueSave = async () => {
    if (batchSaveRunning.current) return;
    batchSaveRunning.current = true;
    try { await batchSaveInner(true); } finally { batchSaveRunning.current = false; }
  };
  const [saveJobs, setSaveJobs] = useState<ProductSaveJob[]>([]);
  const refreshSaveJobs = () => listSaveJobs().then(setSaveJobs).catch(() => undefined);
  useEffect(() => { void refreshSaveJobs(); }, []);

  const batchSaveInner = async (queueOnly = false) => {
    if (!queueOnly && batchMode === "edit") { await saveForEdit(); return; }
    if (!queueOnly && batchMode === "domeggook") { await saveForDomeggook(); return; }
    const isActual = batchMode === "actual";
    if (queueOnly && (!isActual || !dbHandle)) {
      setBatchStatus("저장해 두기는 '실제 등록'에서 상품등록자동저장 폴더를 연결해야 쓸 수 있어요.");
      return;
    }
    if (isActual) setRegistrationUploadReady(null);
    const required: string[] = [];
    if (!model) required.push("모델명");
    if (!product.category) required.push("카테고리");
    // 2026-11-04 치수는 화면에 '필수입력'으로 표시돼 있으므로 비어 있으면 저장 전에 막는다.
    if (!product.dimension.trim()) required.push("치수");
    // 2026-11-13 쿠팡 양식에서 사이즈가 필수인 카테고리(목걸이·팔찌·발찌 등)는 비어 있으면 저장 전에 막는다.
    if (sizeRequired && !product.sizes.trim()) required.push("사이즈");
    if (isActual && !dbHandle && dbSupported) required.push("상품등록자동저장 폴더 연결");
    if (required.length) {
      setBatchStatus(`필수 항목 부족: ${required.join(", ")}`);
      if (required.some(item => item === "치수" || item === "사이즈" || item === "카테고리")) goToBasicInfo();
      return;
    }
    // 폴더 선택·권한 창은 버튼을 누른 직후에만 열리므로 다른 확인보다 먼저 전체제품사진 연결을 확인한다(처음 한 번만 고르면 기억). 취소하면 사진 모으기만 건너뛴다.
    let photoRoot: FileSystemDirectoryHandle | null = null;
    let photoRootNote = "";
    setGatherSkipped(null);
    if (isActual && dbHandle && !queueOnly) {
      const connectedPhoto = await prepareDomeggookRoot();
      if ("root" in connectedPhoto) photoRoot = connectedPhoto.root;
      else photoRootNote = `전체제품사진 폴더를 연결하지 않아 사진 모으기는 건너뛰었습니다${"error" in connectedPhoto ? `(${connectedPhoto.error.replace(" · 아무것도 저장하지 않았습니다.", "")})` : ""}.`;
    }

    let check = { duplicate: modelDuplicate, reregisterable: modelReregisterable, message: modelCheckMessage, existingSkus: modelExistingSkus };
    // 화면의 중복확인은 모델명이 정해진 뒤 몇 초 늦게 끝나거나 Google 일시 오류로 실패할 수 있다.
    // 확인이 아직 안 끝났거나 실패한 상태로 저장을 누르면 막지 않고, 저장 직전에 Google DB를 다시 조회한다.
    // 중복·재등록 불가 결과도 다시 조회한다. 화면을 연 뒤 구글시트 상태(판매중지 등)를 고쳤을 수 있고,
    // 재등록 화면은 모델명이 잠겨 있어 모델명을 다시 입력해 재확인할 방법이 없다.
    if (isActual && (!check.message || check.message.startsWith("중복확인 실패") || check.message.endsWith("...") || (check.duplicate && !check.reregisterable))) {
      setBatchStatus("Google DB에서 모델명을 다시 확인하고 있습니다...");
      check = await checkModelInGoogleDb(model);
      setModelDuplicate(check.duplicate);
      setModelReregisterable(check.reregisterable);
      setModelExistingSkus(check.existingSkus);
      setModelCheckMessage(check.message);
    }
    const reregisterable = check.reregisterable;
    // 2026-11-11 판매중지가 아닌 기존 모델이라도 새 컬러(모델SKU)만 추가하는 등록은 허용한다.
    // 기존 행은 건드리지 않고, 어느 탭에도 없는 새 모델SKU 행만 제품DB에 붙이며 등록파일도 새 컬러분만 만든다.
    const colorAdd = isActual && check.duplicate && !reregisterable && check.existingSkus.length > 0;
    const colorAddExisting = colorAdd ? check.existingSkus : undefined;

    if (isActual && check.duplicate && !reregisterable && !colorAdd) {
      setBatchStatus("기존 모델의 일괄 저장은 안전을 위해 차단했습니다. 필요한 파일만 개별 다운로드하세요.");
      return;
    }
    if (isActual && check.message !== "사용 가능한 모델명" && !reregisterable && !colorAdd) {
      setBatchStatus("실제 등록은 Google DB에서 사용 가능한 모델명 확인이 끝난 뒤에만 저장할 수 있습니다.");
      return;
    }

    try {
      if (colorAddExisting) {
        if (variantOptions.error) throw new Error(variantOptions.error);
        if (variantOptions.codeError) throw new Error(variantOptions.codeError);
        const newVariants = variants.filter(variant => !modelSkuExists(`${model}${variant.sku}`, model, colorAddExisting));
        if (!newVariants.length) throw new Error("이 모델에 추가할 새 컬러가 없습니다. 색상 칸에 새 컬러를 입력해주세요. 제품DB는 변경하지 않았습니다.");
        const missing = newVariants.filter(variant => !activeVariantThumbs[variant.key]?.dataUrl);
        if (missing.length) throw new Error(`새 컬러 옵션 사진을 올려주세요: ${missing.map(variant => variant.label).join(", ")}`);
      } else {
        requireVariantImages();
      }
    } catch (error) {
      setBatchStatus(`오류: ${error instanceof Error ? error.message : "옵션 사진을 확인해주세요."}`);
      return;
    }
    const recommended: string[] = [];
    if (!allOptions || !detailCut || !wear01) recommended.push("전체옵션·디테일컷·착용컷 01");
    if (!detailImages.length && !detailPreview) recommended.push("상세페이지 이미지");

    // 2026-12-17 권장 항목 부족은 저장을 멈추지 않고(확인창 없음) 저장 결과 줄 끝에 참고로만 알린다.
    const recommendedNote = recommended.length ? ` · 참고: ${recommended.join(", ")} 없이 저장했어요` : "";

    // 2026-12-18 저장 직전 기본정보 점검: 문제가 있을 때만 확인창 하나로 알린다(덮어쓰기 확인창이 뜨면 그 안에 합친다).
    const basicWarnings: string[] = [];
    if (isActual) {
      const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
      const dim = product.dimension.trim();
      const sampleDim = defaultDimension(product.category).trim();
      if (dim && sampleDim && normalizeText(dim) === normalizeText(sampleDim)) basicWarnings.push(`치수가 자동 견본 그대로예요: ${dim}`);
      else if (dim && !/\d/.test(dim)) basicWarnings.push(`치수에 숫자가 없어요: ${dim}`);
      if (DEFAULT_PRODUCT.keyword && title.includes(DEFAULT_PRODUCT.keyword)) basicWarnings.push(`상품명에 기본 키워드 '${DEFAULT_PRODUCT.keyword}'가 남아 있어요`);
      if (reregisterModelName && reregisterOldTitle && normalizeText(title) === normalizeText(reregisterOldTitle)) basicWarnings.push(`상품명이 옛 상품명 그대로예요: ${reregisterOldTitle}`);
    }
    const basicWarnText = basicWarnings.length ? `※ 3번 기본정보를 확인해 주세요\n- ${basicWarnings.join("\n- ")}\n\n` : "";
    let basicWarnShown = false;
    let overwriteApproved = false;
    // 2026-12-17 이미 대기목록에 있는 모델을 다시 '전체 파일 저장'하면, 바뀌는 항목을 먼저 보여 주고 덮어쓸지 묻는다(새 모델·새 컬러만 추가는 묻지 않음).
    if (isActual && !colorAddExisting) {
      try {
        let records: QuoteQueueRecord[] = quoteQueue;
        try {
          const fresh = await fetch(`/api/google-sheet?action=quoteQueueList&t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
          const freshData = await fresh.json();
          if (fresh.ok && Array.isArray(freshData.records)) records = freshData.records;
        } catch { /* 조회가 안 되면 화면에 있는 목록으로 비교한다 */ }
        const existing = records.find(item => String(item.model || "").trim().toLowerCase() === model.trim().toLowerCase());
        if (existing?.payload) {
          const diffs = diffQuotePayload(existing.payload, { title, tags, product });
          if (diffs.length) {
            const shown = diffs.slice(0, 12).join("\n- ");
            const more = diffs.length > 12 ? `\n- 그 밖에 ${diffs.length - 12}개` : "";
            basicWarnShown = true;
            if (!window.confirm(`${basicWarnText}${model}은(는) 이미 저장되어 묶음 견적서 대기목록에 있어요.\n지금 저장하면 아래 ${diffs.length}개 항목이 바뀝니다:\n- ${shown}${more}\n\n(사진은 비교하지 않아요)\n확인 = 덮어쓰기 / 취소 = 저장하지 않음${basicWarnings.length ? "\n(취소하면 3번 기본정보로 이동해요)" : ""}`)) {
              setBatchStatus("덮어쓰기를 취소했습니다. 상품 폴더와 Google 제품DB는 변경하지 않았습니다.");
              if (basicWarnings.length) goToBasicInfo();
              return;
            }
            overwriteApproved = true; // 같은 이름 파일 덮어쓰기 확인창을 한 번 더 띄우지 않는다.
            // 덮어쓰기 직전 이전 값 기록(이 컴퓨터) + 이전 보관본 남기기
            try {
              const log = JSON.parse(localStorage.getItem("noidb-quote-overwrite-log") || "[]");
              log.unshift({ at: Date.now(), model, changes: diffs });
              localStorage.setItem("noidb-quote-overwrite-log", JSON.stringify(log.slice(0, 40)));
            } catch { /* 기록 실패는 저장에 영향 없음 */ }
            try {
              await Promise.race([archiveQuotePrevious(model), new Promise<void>(resolve => setTimeout(resolve, 5000))]);
              void listQuotePreviousModels().then(setQuotePrevModels).catch(() => undefined);
            } catch { /* 이전 보관본이 없어도 저장은 계속 */ }
          }
        }
      } catch { /* 비교 오류가 저장을 막지 않게 한다 */ }
    }

    if (basicWarnings.length && !basicWarnShown && !window.confirm(`${basicWarnText}확인 = 그대로 저장 / 취소 = 저장하지 않고 3번 기본정보로 이동`)) {
      setBatchStatus("기본정보 확인을 위해 저장을 멈췄습니다. 상품 폴더와 Google 제품DB는 변경하지 않았습니다.");
      goToBasicInfo();
      return;
    }

    if (queueOnly && saveJobs.some(job => job.key === jobKey(model)) && !window.confirm(`${model}은(는) 이미 저장해 둔 상품이에요. 지금 화면 내용으로 바꿀까요?`)) return;

    setBatchBusy(true);
    setBatchStatus(queueOnly ? "나중에 한 번에 만들 수 있게 보관하고 있습니다..." : "등록파일을 생성·저장하고 있습니다...");
    try {
      if (isActual && !await ensureNoidbActionSession()) {
        setBatchStatus("실제 등록을 취소했습니다. 상품 폴더와 Google 제품DB는 변경하지 않았습니다.");
        return;
      }
      let preview = detailPreview;
      if (!preview && detailImages.length) {
        const built = await composeDetailPage();
        preview = built.dataUrl;
        setDetailPreview(preview);
        setLogoAppliedPreview(preview);
      }

      const { files, skipped, readyFiles } = await collectInput(preview, false, false, colorAddExisting);
      if (!isActual) {
        const blob = await buildProductDbZip(product.category, model, files);
        downloadBlobFile(blob, `연습용_상품DB_${model}.zip`);
        setDbSavedFiles(readyFiles);
        setBatchStatus("테스트·교육용 ZIP 생성 완료 · 실제 상품 폴더와 Google 제품DB는 변경하지 않았습니다.");
      } else if (dbHandle) {
        // 2026-11-04 같은 모델 파일이 이미 있으면(임시저장·이전 저장) 바로 막지 않고, 덮어쓸지 물어본다. 취소하면 아무것도 바꾸지 않는다.
        let overwriteFiles = reregisterable;
        if (!reregisterable && !colorAddExisting) {
          try {
            await assertProductDbFilesWritable(dbHandle, product.category, model, files);
          } catch (conflict) {
            const text = conflict instanceof Error ? conflict.message : "";
            if (!text.startsWith("기존 파일")) throw conflict;
            if (!overwriteApproved && !window.confirm(`${text}\n\n같은 이름의 파일을 새 내용으로 덮어쓸까요?\n(취소하면 아무것도 저장하지 않습니다.)`)) {
              setBatchStatus("덮어쓰기를 취소했습니다. 상품 폴더와 Google 제품DB는 변경하지 않았습니다.");
              return;
            }
            overwriteFiles = true;
          }
        }
        const fileSkips = skipped.filter(item => !item.startsWith("Google 시트"));
        const job = { model, category: product.category, colorAdd: Boolean(colorAddExisting), overwrite: overwriteFiles, input: await buildCollectInput(preview, colorAddExisting), files };
        if (queueOnly) {
          const quoteProblem = fileSkips.find(item => item.startsWith("견적서 미저장"));
          if (quoteProblem) throw new Error(`${quoteProblem} · 저장해 두지 않았습니다. 고친 뒤 다시 눌러 주세요.`);
          // 시트 저장에 쓰지 않는 큰 사진은 빼고 보관한다.
          await putSaveJob({ ...job, key: jobKey(model), savedAt: Date.now(), input: { ...job.input, photos: [], detailPreview: "" }, skipped: fileSkips, snapshot: buildDraftRecord("저장해 두기") });
          await refreshSaveJobs();
          await saveDraft(false);
          setBatchStatus(`${model} 저장해 두었습니다. 아직 시트·폴더는 바꾸지 않았어요. 다음 상품을 시작하고, 다 모이면 아래 '모두 파일 만들고 쿠팡에 등록'을 눌러 주세요.` + (fileSkips.length ? ` · 빠진 것: ${fileSkips.join(", ")}` : "") + recommendedNote);
          return;
        }
        const { saved, folder, syncMessage } = await writeSheetAndFiles(dbHandle, job);
        await deleteSaveJob(model).then(refreshSaveJobs).catch(() => undefined);
        setDbSavedFiles(saved);
        if (colorAddExisting) {
          setBatchStatus(
            `새 컬러 등록 완료 · ${saved.length}개 저장 → ${product.category}/${folder}/` +
              (fileSkips.length ? ` · 미저장: ${fileSkips.join(", ")}` : "") +
              ` · ${syncMessage}`
          );
        } else {
          let gatherNote = photoRootNote;
          if (photoRoot) {
            try {
              gatherNote = await gatherOriginalsToDb(photoRoot, { dir: await ensureProductFolderTree(dbHandle, product.category, model), rel: `${product.category}\\${model}` });
            } catch (e) {
              gatherNote = `사진 모으기 실패: ${e instanceof Error ? e.message : "알 수 없는 오류"}(저장한 파일은 그대로입니다)`;
            }
          }
          if (isActual) {
            try {
              const dbRoot = await resolveProductDbRoot(dbHandle);
              if (photoRoot && !/^사진 모으기 실패| 실패 [1-9]/.test(gatherNote)) {
                await clearGatherPending(dbRoot, model);
                const pendingNote = await gatherPendingNote(photoRoot, model);
                if (pendingNote) gatherNote = [gatherNote, pendingNote].filter(Boolean).join(" · ");
              } else {
                await markGatherPending(dbRoot, product.category, model);
                setGatherSkipped({ category: product.category, model: model.trim() });
                gatherNote = `${gatherNote} 나중에 모으도록 적어 두었습니다.`;
              }
            } catch { /* 밀린 목록을 못 써도 저장 결과는 그대로 */ }
          }
          const kept = await saveKeptAiPhotos(dbHandle, product.category, model);
          if (kept.savedImages.size) setUploadPool(prev => prev.filter(item => !kept.savedImages.has(item.dataUrl) && !(item.source && kept.savedImages.has(item.source))));
          if (kept.forgottenIds.length) setAiResults(prev => prev.filter(row => !kept.forgottenIds.includes(row.id)));
          if (kept.note) gatherNote = gatherNote ? `${gatherNote} · ${kept.note}` : kept.note;
          const quoteSkip = fileSkips.find(item => item.startsWith("견적서 미저장"));
          setBatchStatus(
            (quoteSkip ? `오류: ${quoteSkip} · 다른 파일 ${saved.length}개는 저장했습니다. 견적서는 아래 '견적서만 다운로드'로 만드세요. · ` : "") +
            `상품 생성 완료 · ${saved.length}개 저장 → ${product.category}/${model}/` +
              (fileSkips.length ? ` · 미저장: ${fileSkips.join(", ")}` : "") +
              ` · ${syncMessage}` + (gatherNote ? ` · ${gatherNote}` : "")
          );
        }
      } else {
        const blob = await buildProductDbZip(product.category, model, files);
        downloadBlobFile(blob, colorAddExisting ? `상품DB_${model}_컬러추가.zip` : `상품DB_${model}.zip`);
        setDbSavedFiles(readyFiles);
        const sync = await syncProductDbToGoogleSheet((await buildCollectInput(preview, colorAddExisting)), { addColorsOnly: Boolean(colorAddExisting) });
        if (!sync.ok) throw new Error(`${sync.message} · ZIP은 다운로드됐지만 Google 제품DB는 변경되지 않았습니다. 같은 모델로 다시 실행할 수 있습니다.`);
        setBatchStatus(`상품 생성 완료 · ZIP 다운로드 (${files.length}개 파일) · ${sync.message}`);
      }
      if (isActual) { clearRegisteredModel(model); setRegisteredModels(readRegisteredModels()); }
      if (recommendedNote) setBatchStatus(prev => prev.startsWith("오류") ? prev : prev + recommendedNote);
      if (isActual) {
        setRegistrationUploadReady({ model, files: files.map(file => file.path) });
        // 2026-12-17 묶음 견적서 목록에서 '저장 당시 화면'을 다시 열 수 있게, 전체 파일 저장 순간의 화면을 임시저장과 따로 보관한다.
        try { await Promise.race([saveQuoteSnapshot(buildDraftRecord()), new Promise<void>(resolve => setTimeout(resolve, 5000))]); } catch { /* 보관 실패는 저장 결과에 영향 없음 */ }
        await saveDraft(false);
        await loadQuoteQueue();
      }
    } catch (e) {
      setBatchStatus(`오류: ${e instanceof Error ? e.message : "저장 실패"}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const downloadQuote = async () => {
    if (!model || !title) {
      setExportMessage("모델명과 상품명을 먼저 완성해주세요.");
      return;
    }
    setExportLoading("quote");
    try {
      const res = await requestQuote({ ...exportPayload(), skuImages: {} });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "견적서 실패");
      }
      const quoteBlob = await res.blob();
      const quoteName = `견적서_${model}_${product.category}.xlsx`;
      // 2026-11-06: 상품등록자동저장 폴더가 선택돼 있으면 카테고리/모델명 폴더에 저장(같은 이름은 확인 없이 덮어씀).
      if (dbHandle && await ensureReadWritePermission(dbHandle)) {
        try {
          await writeProductDbFiles(dbHandle, product.category, model, [{ folder: "", filename: quoteName, blob: quoteBlob, path: quoteName }], { overwriteExisting: true });
          setExportMessage(withQuoteTemplateNote(`저장완료 · ${quoteName} → ${product.category}/${model}/ (같은 이름이 있으면 덮어씀)`));
          return;
        } catch (saveError) {
          downloadBlobFile(quoteBlob, quoteName);
          setExportMessage(withQuoteTemplateNote(`오류: 모델 폴더에 저장하지 못해 내려받았습니다. ${saveError instanceof Error ? saveError.message : ""}`));
          return;
        }
      }
      downloadBlobFile(quoteBlob, quoteName);
      setExportMessage(withQuoteTemplateNote("상품등록자동저장 폴더가 선택되지 않아 내려받았습니다. 상단에서 상품등록자동저장 폴더를 선택하면 모델 폴더에 자동 저장됩니다."));
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "견적서 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  const downloadAutomation = async () => {
    if (!model || !title) {
      setExportMessage("모델명과 상품명을 먼저 완성해주세요.");
      return;
    }
    setExportLoading("auto");
    try {
      const payload = exportPayload();
      payload.skuImages = Object.fromEntries(await Promise.all(
        Object.entries(payload.skuImages).map(async ([option, dataUrl]) => [
          option,
          await normalizeCoupangImage(dataUrl),
        ])
      ));
      const res = await fetch("/api/export-automation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "자동화 실패");
      }
      downloadBlobFile(await res.blob(), "상품DB.xlsx");
      setExportMessage("상품DB 다운로드 완료");
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "자동화 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  const downloadLabel = async () => {
    if (!model) {
      setExportMessage("모델명을 먼저 확인해주세요.");
      return;
    }
    setExportLoading("label");
    try {
      const fileName = `라벨_${model}.jpg`;
      const labelBlob = await createLabelBlob({
        model,
        manufactureYearMonth: labelManufactureYearMonth,
        manufacturerName: labelManufacturerName,
        importerName: labelImporterName,
      });
      if (dbHandle) {
        const existing = await rootFolderFileExists(dbHandle, "라벨", fileName);
        if (existing && !window.confirm(`${fileName}이 이미 있습니다.\n\n기존 라벨을 새 내용으로 교체할까요?`)) {
          setExportMessage("기존 라벨을 유지했습니다.");
          return;
        }
        const savedPath = await writeRootFolderFile(dbHandle, "라벨", fileName, labelBlob, { overwriteExisting: existing });
        setExportMessage(`라벨 저장 완료 → ${savedPath}`);
      } else {
        downloadBlobFile(labelBlob, fileName);
        setExportMessage("라벨 다운로드 완료");
      }
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "라벨 다운로드 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  const downloadProductImagesOnly = async () => {
    if (!model || !product.category) {
      setExportMessage("모델명과 카테고리를 먼저 확인해주세요.");
      return;
    }
    setExportLoading("images");
    try {
      requireVariantImages();
      const normalizedThumbs = Object.fromEntries(await Promise.all(
        variants.flatMap(variant => {
          const dataUrl = activeVariantThumbs[variant.key]?.dataUrl;
          return dataUrl ? [[`${model}${variant.sku}`, normalizeCoupangImage(dataUrl)]] : [];
        }).map(async ([option, pending]) => [option, await pending])
      ));
      const normalizedExtras = await Promise.all(
        [allOptions?.dataUrl, detailCut?.dataUrl, wear01?.dataUrl, wear02?.dataUrl]
          .map(async dataUrl => dataUrl ? normalizeCoupangImage(dataUrl) : undefined)
      );
      const normalizedCustom = await Promise.all(
        customSlots.slice(0, MAX_FILE_CUSTOM_SLOTS).filter(item => item.slot?.dataUrl).map(async (item, index) => ({
          filename: `${model}-${String(index + 5).padStart(2, "0")}.jpg`,
          dataUrl: await normalizeCoupangImage(item.slot!.dataUrl),
        }))
      );
      const files = collectProductImageFiles({
        category: product.category,
        model,
        sizesCsv: product.sizes,
        excludedOptions: product.excludedOptions,
        colorsCsv: product.colors,
        optionThumbs: {},
        skuImages: normalizedThumbs,
        additionalImages: normalizedExtras,
        customImages: normalizedCustom,
      });
      if (!files.length) throw new Error("다운로드할 썸네일 또는 추가이미지가 없습니다.");
      const zip = await buildProductDbZip(product.category, model, files);
      downloadBlobFile(zip, `썸네일_추가이미지_${model}.zip`);
      setExportMessage(`썸네일 + 추가이미지 다운로드 완료 · ${files.length}개 파일`);
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "이미지 다운로드 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  // 캡처 이미지를 붙여넣으면 5번 썸네일 칸과 같이 가운데 정사각형으로 맞춘 뒤 칸에서 확대·축소·밝기·선명도를 조절한다.
  const pasteThumbOnlyImage = async (file: File) => {
    setExportArea("thumb");
    if (!isAccepted(file)) {
      setExportMessage("오류: JPG·PNG 이미지만 붙여넣을 수 있습니다.");
      return;
    }
    try {
      // 붙여넣은 이미지는 파일 이름이 항상 같아서(image.png) 칸이 새 이미지로 바뀌도록 이름을 매번 다르게 한다.
      setThumbOnlySlot(await coverSquareSlot({ dataUrl: await readFile(file), fileName: `붙여넣기_${Date.now()}.png` }));
      setExportMessage("");
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "이미지를 붙여넣지 못했습니다."}`);
    }
  };
  thumbOnlyPasteRef.current = file => { void pasteThumbOnlyImage(file); };

  // 8번 썸네일·라벨은 "상품수정" 폴더 안 모델명 폴더에 바로 저장한다(2026-10-19).
  // 폴더는 처음 한 번만 고르면 기억하고, 폴더 저장을 못 하는 브라우저(모바일 등)는 예전처럼 다운로드한다.
  const safeFolderName = (name: string) => name.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").trim();

  // 2026-12-10 사진 수정 저장 위치는 상품등록자동저장(상품등록자동저장 폴더)의 카테고리\모델명\수정. 모델 폴더가 이미 있으면 그 안에 넣어 중복 폴더가 생기지 않는다.
  const pickEditFolder = async () => { await pickFolder(); };

  /** 파일들을 상품등록자동저장\카테고리\모델명\수정\ 에 저장한다. 저장한 위치 문구를 돌려주고, 저장하지 못했으면 null. */
  const saveThumbOnlyFiles = async (folderModel: string, files: { name: string; blob: Blob }[], notify: (message: string) => void = setExportMessage): Promise<string | null> => {
    if (!dbHandle || !supportsDirectoryPicker()) {
      if (supportsDirectoryPicker()) { notify("먼저 상품등록자동저장 폴더를 선택해주세요. 위쪽 '상품등록자동저장 폴더 선택'을 누르면 됩니다."); return null; }
      for (const [index, file] of files.entries()) {
        if (index) await new Promise(resolve => setTimeout(resolve, 400));
        downloadBlobFile(file.blob, file.name);
      }
      return "다운로드 폴더";
    }
    if (!(await ensureReadWritePermission(dbHandle))) { notify("오류: 상품등록자동저장 폴더 쓰기 권한이 필요합니다."); return null; }
    const folderName = safeFolderName(folderModel);
    let modelDir: ModelDirResult | null = await findDbModelDir(dbHandle, folderName);
    if (!modelDir) {
      const category = folderName.toLowerCase() === model.trim().toLowerCase() ? product.category : "";
      if (!category) {
        notify(`오류: 상품등록자동저장에서 ${folderName} 폴더를 찾지 못했습니다. 먼저 AI상품등록으로 저장하거나, 이 모델을 위쪽에 입력한 상태에서 저장해 주세요. 아무것도 저장하지 않았습니다.`);
        return null;
      }
      if (!window.confirm(`상품등록자동저장에 ${folderName} 폴더가 아직 없습니다.\n${category}\\${folderName}\\수정 폴더를 새로 만들어 저장할까요?`)) return null;
      modelDir = await ensureDbModelDir(dbHandle, folderName, category);
    }
    if (!modelDir) return null;
    const savedAt = await writeModelFiles(modelDir, EDIT_SUBFOLDER_NAME, files);
    setEditLastModelFolder(folderName);
    try { window.localStorage.setItem("noidb-edit-last-model-folder", folderName); } catch { /* 저장 공간 없음 */ }
    return `${dbHandle.name}\\${savedAt}`;
  };

  // 다른 칸의 "폴더 바로가기"와 같이 파일 선택 창으로 폴더를 연다(브라우저는 탐색기를 직접 열 수 없다).
  // 입력한 모델명의 카테고리\모델명\수정 → 마지막에 저장한 모델명 → 상품등록자동저장 폴더 순으로 연다.
  const openEditFolder = async (modelHint: string = thumbOnlyModel, notify: (message: string) => void = setExportMessage) => {
    if (notify === setExportMessage) setExportArea("thumb");
    const picker = (window as any).showOpenFilePicker;
    if (typeof picker !== "function") {
      notify("이 브라우저에서는 폴더 바로가기를 지원하지 않습니다.");
      return;
    }
    try {
      if (!dbHandle) return notify("먼저 상품등록자동저장 폴더를 선택해주세요.");
      if (!(await ensureReadWritePermission(dbHandle))) return notify("상품등록자동저장 폴더 권한이 필요합니다.");
      let startIn: FileSystemDirectoryHandle = dbHandle;
      for (const name of [safeFolderName(modelHint.trim()), editLastModelFolder]) {
        if (!name) continue;
        const modelDir = await findDbModelDir(dbHandle, name);
        if (!modelDir) continue;
        startIn = await modelDir.dir.getDirectoryHandle(EDIT_SUBFOLDER_NAME).catch(() => modelDir.dir);
        break;
      }
      await picker({ startIn, multiple: false });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      notify(`오류: ${e instanceof Error ? e.message : "폴더 열기 실패"}`);
    }
  };

  const downloadThumbnailOnly = async () => {
    setExportArea("thumb");
    const skuId = thumbOnlySku.trim();
    const folderModel = thumbOnlyModel.trim();
    if (!/^\d{5,}$/.test(skuId)) {
      setExportMessage("오류: SKU ID를 숫자로 입력해주세요.");
      return;
    }
    if (!thumbOnlySlot) {
      setExportMessage("오류: 썸네일 이미지를 먼저 붙여넣거나 넣어주세요.");
      return;
    }
    if (!folderModel) {
      setExportMessage("오류: 저장할 폴더 이름이 될 모델명을 입력해주세요.");
      return;
    }
    setExportLoading("thumb");
    try {
      const jpeg = await normalizeCoupangImage(thumbOnlySlot.dataUrl);
      const savedAt = await saveThumbOnlyFiles(folderModel, [{ name: `${skuId}.jpg`, blob: dataUrlToBlob(jpeg) }]);
      if (!savedAt) return;
      setExportMessage(`썸네일 저장 완료 · ${savedAt}\\${skuId}.jpg`);
      // 다음 SKU를 바로 이어서 할 수 있게 비운다. 모델명은 라벨도 받을 수 있게 남긴다.
      setThumbOnlySku("");
      setThumbOnlySlot(null);
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "썸네일 저장 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  // 썸네일을 고칠 때 라벨도 함께 필요하므로, 같은 칸에서 모델명으로 라벨만 따로 받는다(2026-10-19).
  // 제조연월·제조자명·수입자명은 위 "라벨 정보" 칸의 값을 쓴다.
  const downloadThumbnailLabel = async () => {
    setExportArea("thumb");
    const labelModel = thumbOnlyModel.trim();
    if (!labelModel) {
      setExportMessage("오류: 라벨에 넣을 모델명을 입력해주세요.");
      return;
    }
    setExportLoading("thumbLabel");
    try {
      const labelBlob = await createLabelBlob({
        model: labelModel,
        manufactureYearMonth: labelManufactureYearMonth,
        manufacturerName: labelManufacturerName,
        importerName: labelImporterName,
      });
      const fileName = `라벨_${labelModel}.jpg`;
      const savedAt = await saveThumbOnlyFiles(labelModel, [{ name: fileName, blob: labelBlob }]);
      if (!savedAt) return;
      setExportMessage(`라벨 저장 완료 · ${savedAt}\\${fileName}`);
      // 다음 모델을 바로 이어서 할 수 있게 비운다.
      setThumbOnlyModel("");
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "라벨 저장 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  // 썸네일과 라벨을 한 번에 받는다. 둘 중 하나라도 입력이 빠졌으면 아무것도 받지 않고 먼저 알려, 한쪽만 받아지는 일이 없게 한다.
  const downloadThumbnailAndLabel = async () => {
    setExportArea("thumb");
    const skuId = thumbOnlySku.trim();
    const labelModel = thumbOnlyModel.trim();
    if (!/^\d{5,}$/.test(skuId)) {
      setExportMessage("오류: SKU ID를 숫자로 입력해주세요.");
      return;
    }
    if (!thumbOnlySlot) {
      setExportMessage("오류: 썸네일 이미지를 먼저 붙여넣거나 넣어주세요.");
      return;
    }
    if (!labelModel) {
      setExportMessage("오류: 라벨에 넣을 모델명을 입력해주세요.");
      return;
    }
    setExportLoading("thumbBoth");
    try {
      const jpeg = await normalizeCoupangImage(thumbOnlySlot.dataUrl);
      const labelBlob = await createLabelBlob({
        model: labelModel,
        manufactureYearMonth: labelManufactureYearMonth,
        manufacturerName: labelManufacturerName,
        importerName: labelImporterName,
      });
      const labelFileName = `라벨_${labelModel}.jpg`;
      const savedAt = await saveThumbOnlyFiles(labelModel, [
        { name: `${skuId}.jpg`, blob: dataUrlToBlob(jpeg) },
        { name: labelFileName, blob: labelBlob },
      ]);
      if (!savedAt) return;
      setExportMessage(`저장 완료 · ${savedAt} 폴더에 ${skuId}.jpg + ${labelFileName}`);
      // 다음 SKU를 바로 이어서 할 수 있게 모두 비운다.
      setThumbOnlySku("");
      setThumbOnlyModel("");
      setThumbOnlySlot(null);
    } catch (e) {
      setExportMessage(`오류: ${e instanceof Error ? e.message : "저장 실패"}`);
    } finally {
      setExportLoading("");
    }
  };

  const counterfeitAlert = ["확인필요", "높음"].includes(analysis.counterfeitRisk?.trim() || "");

  const photoSelectHref = `/wms/product-catalog?status=${rocketNewModel ? "rocket-new" : "reregister"}${reregisterModelName ? `&model=${encodeURIComponent(reregisterModelName)}` : ""}`;

  // 2026-11-11 따라다니는 메뉴 동작
  // 제품사진선택: 새 탭에서 연다. 지금 작업 탭은 그대로 남으므로 따로 저장·이동하지 않는다.
  const openPhotoSelectInNewTab = () => { window.open(photoSelectHref, "_blank"); };
  // 임시저장 불러오기: 목록을 열고(항상 열림) 그 위치로 화면을 옮긴다.
  const openDraftsAndScroll = () => {
    setShowDrafts(true);
    void refreshDrafts();
    void syncDrafts(true);
    refreshReviewItems();
    window.setTimeout(() => document.getElementById("product-draft-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
  };
  // 전체 파일 저장: 저장이 끝나면 '실제 등록파일 준비 완료' 칸(없으면 저장된 파일 목록, 오류면 오류 문구)으로 화면을 옮긴다.
  const saveAllAndGo = async () => {
    await batchSave();
    window.setTimeout(() => {
      const status = document.getElementById("batch-status");
      const failed = Boolean(status?.textContent?.startsWith("오류"));
      const target = failed ? status : (document.getElementById("registration-next-step") || document.getElementById("db-saved-files") || status);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 200);
  };

  return (
    <main className="shell" ref={mainRef}>
      {reregistrationMessage && <p role="status" className="message">{reregistrationMessage}</p>}
      <AppNavigation active="product-registration" />
      <header className="hero">
        <div className="heroBrandArea">
          <h1>AI 상품등록 도우미</h1>
          <div className="heroUtilityActions">
            <Link className="imageGeneratorLink" href={photoSelectHref} onClick={event => void openPhotoSelect(event, photoSelectHref)}>제품사진선택</Link>
            <button className="draftLoadButton" type="button" onClick={() => {
              setShowDrafts(value => !value);
              if (!showDrafts) { void refreshDrafts(); void syncDrafts(true); refreshReviewItems(); }
            }}>임시저장 불러오기</button>
            <button className="resetAllButton" type="button" onClick={resetAll}>전체 초기화</button>
            <a className="imageGeneratorLink" style={{ gridColumn: "1 / -1" }} href={`/shoot-3d?model=${encodeURIComponent(model.trim())}&category=${encodeURIComponent(product.category)}`} target="_blank" rel="noreferrer">3D 촬영 · 세트 썸네일 맡기기</a>
          </div>
        </div>
      </header>
      {showDrafts && (
        <section id="product-draft-list" className="card full draftPanel">
          <h2>임시저장 목록 ({drafts.length}/20)</h2>
          {!drafts.length && <p className="note">임시저장된 상품이 없습니다.</p>}
          {drafts.length > 0 && (
            <div className="draftBulkBar">
              <button type="button" className="softApricotButton" onClick={() => setSelectedDrafts(selectedDrafts.length === drafts.length ? [] : drafts.map(draft => draft.model))}>
                {selectedDrafts.length === drafts.length ? "선택 해제" : "전체 선택"}
              </button>
              <button type="button" className="softPinkButton" disabled={!selectedDrafts.length} onClick={() => void removeDrafts(selectedDrafts)}>
                선택 삭제{selectedDrafts.length ? ` (${selectedDrafts.length})` : ""}
              </button>
            </div>
          )}
          <div className="draftList">
            {drafts.map(record => (
              <div className="draftItem" key={record.model}>
                <input
                  type="checkbox"
                  className="draftCheck"
                  aria-label={`${record.model} 선택`}
                  checked={selectedDrafts.includes(record.model)}
                  onChange={event => setSelectedDrafts(current => event.target.checked ? [...current, record.model] : current.filter(model => model !== record.model))}
                />
                {(() => {
                  const info = draftPreview(record.localCopy || record);
                  const thumb = info.image || getWmsDisplayImageUrl(quoteThumbs[record.model.trim().toLowerCase()] || "");
                  return thumb
                    ? <button type="button" className="draftThumbButton" title="누르면 사진을 크게 봅니다" aria-label={`${record.model} 사진 크게 보기`}
                        onClick={() => { setLightboxList([]); setLightboxInfo(""); setLightboxCaption(`${record.model}${info.title ? ` · ${info.title}` : ""}`); setLightbox(thumb); }}>
                        <img src={thumb} alt="" loading="lazy" />
                      </button>
                    : <span className="draftThumbEmpty" aria-hidden="true">사진 없음</span>;
                })()}
                <div><strong>{record.model}</strong>{draftPreview(record.localCopy || record).title && <span className="draftTitleLine">{draftPreview(record.localCopy || record).title}</span>}<span>{new Date(record.savedAt).toLocaleString("ko-KR")}</span>
                  <span>저장 경로: {String(((record.localCopy || record).data as any)?.__savedBy || "기록 없음(이전 버전 저장)")}</span>
                  {record.localCopy && <span>다른 기기에 더 최신 기본정보가 있습니다. 이 기기 저장본에는 이미지가 포함됩니다.</span>}
                  {(() => {
                    const review = reviewItems.find(item => item.model === record.model);
                    if (!review) return null;
                    if (review.status === "revise") return <span style={{ color: "#d92d20", fontWeight: 700 }}>보완요청: {review.memo}</span>;
                    return <span>{review.status === "approved" ? "검수완료" : "검수 대기 중"}</span>;
                  })()}
                </div>
                <button type="button" className="green" onClick={() => void openDraftFull(record.localCopy || record)}>{record.localCopy ? "이 기기 저장본 불러오기" : "불러오기"}</button>
                {record.localCopy && <button type="button" className="secondaryButton" onClick={() => loadDraft(record)}>다른 기기 기본정보 불러오기</button>}
                <button type="button" className="removeButton" onClick={() => void removeDrafts([record.model])}>삭제</button>
              </div>
            ))}
          </div>
          {draftBackups.length > 0 && (
            <div className="draftList">
              <p className="detailMessage">사진 칸이 비워진 채 덮어써지기 직전의 저장본이에요. 사진이 사라졌다면 여기서 되살리세요.</p>
              <button type="button" className="removeButton" onClick={() => void removeDraftBackups()}>이전 저장본 전체 삭제</button>
              {draftBackups.map(record => {
                const info = draftPreview(record);
                return (
                  <div className="draftItem" key={`prev:${record.model}`}>
                    {info.image ? <img className="draftThumbButton" src={info.image} alt="" loading="lazy" /> : <span className="draftThumbEmpty" aria-hidden="true">사진 없음</span>}
                    <div><strong>{record.model}</strong><span>이전 저장본 · {new Date(record.savedAt).toLocaleString("ko-KR")}</span></div>
                    <button type="button" className="green" onClick={() => void openDraftBackup(record.model)}>이전 저장본 불러오기</button>
                    <button type="button" className="removeButton" onClick={() => void removeDraftBackups(record.model)}>삭제</button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
      {draftStatus && <p className="detailMessage draftStatus">{draftStatus}</p>}

      {/* 1. AI 상품분석 */}
      <section
        className="card full"
        ref={photoAreaRef}
        onMouseEnter={() => { photoAreaHovered.current = true; }}
        onMouseLeave={() => { photoAreaHovered.current = false; }}
        onDragOver={e => { if (dragPhotoIndex !== null) return; e.preventDefault(); setDraggingPhotos(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDraggingPhotos(false); }}
        onDrop={e => {
          if (dragPhotoIndex !== null) return;
          e.preventDefault();
          setDraggingPhotos(false);
          void dropPhotoData(e.dataTransfer);
        }}
      >
        <h2>1. AI 상품분석</h2>
        {photoMessage && <p className="detailMessage">{photoMessage}</p>}
        {/* 2026-12-18 분석 사진은 한 장 → 입력칸을 카드 안으로 합침. 사진이 없으면 카드가 입력칸, 있으면 클릭 후 휠로 확대·축소. */}
        <div className="photoAnalysisLayout">
          <div className="analysisPhotoColumn">
            <div className="photoGrid">
              <AnalysisPhotoCard
                photo={photos[0] || null}
                dragging={draggingPhotos}
                onFiles={files => { void addPhotoFiles(files); }}
                onCrop={crop => { if (photos[0]) setPhotoCrop(photos[0].id, crop); }}
              />
            </div>
            <button className="aiButton" type="button" disabled={loading} onClick={analyzeImage}>
              {loading ? "분석 중..." : "AI 사진분석"}
            </button>
          </div>
          <div className="analysisResultPanel">
            <h3>AI 분석 결과</h3>
            <dl className="analysisTable">
              <dt>사진 특징</dt><dd>{analysis.visualFeatures?.join(", ") || "-"}</dd>
              <dt>각인</dt><dd className={counterfeitAlert ? "dangerAlert" : ""}>{analysis.engraving || "-"}</dd>
              <dt>가품 위험도</dt><dd className={counterfeitAlert ? "dangerAlert" : ""}>{counterfeitAlert
                ? "⚠ 확인필요 — 상표·로고·디자인을 꼼꼼히 확인하세요."
                : analysis.counterfeitRisk || "-"}</dd>
              <dt>검토 이유</dt><dd className={counterfeitAlert ? "dangerAlert" : ""}>{analysis.counterfeitReason || "-"}</dd>
              <dt>신뢰도</dt><dd>{analysis.confidence != null ? `${analysis.confidence}%` : "-"}</dd>
            </dl>
          </div>
        </div>
        {message && <p className={message.startsWith("오류") ? "error" : "message"} style={{ margin: "6px 0 0" }}>{message}</p>}
      </section>

      {manageList && (
        <OptionListManager list={manageList} config={productOptions.config} send={productOptions.send} onClose={() => setManageList(null)} />
      )}
      {categoryManagerFor !== null && (
        <CategoryManager config={productOptions.config} send={productOptions.send} setConfig={productOptions.setConfig}
          initialCategory={categoryManagerFor} onClose={() => setCategoryManagerFor(null)} />
      )}
      {/* 2. 기본정보 */}
      <section className="card full basicInfoCard" id="basic-info-section">
        <h2>2. 기본정보 확인</h2>
        <div className="formGrid">
          <Field className="shortField" label={<>거래처<ManageLink onClick={() => setManageList("suppliers")} /></>}>
            <OptionSelect label="거래처" value={product.supplier} items={availableSuppliers}
              onChange={value => update("supplier", value)}
              onAdd={async value => { await productOptions.send({ action: "addItem", list: "suppliers", value }); }} />
          </Field>
          <Field className="shortField" label={<>카테고리<ManageLink onClick={() => setCategoryManagerFor(product.category)} /></>}>
            {/* 새 카테고리는 모델명 글자·쿠팡 양식이 필요해서 카테고리 설정 창에서 추가한다 */}
            <select value={product.category} onChange={e => {
              if (e.target.value === "__add_category__") { setCategoryManagerFor(""); return; }
              update("category", e.target.value);
            }}>
              {[...new Set([...categoryNames(productOptions.config), product.category].filter(Boolean))].map(c => <option key={c}>{c}</option>)}
              <option value="__add_category__">+ 새 카테고리 추가</option>
            </select>
          </Field>
          <Field className="shortField" label={<>성별<ManageLink onClick={() => setManageList("genders")} /></>}>
            <OptionSelect label="성별" value={product.gender} items={productOptions.config.genders}
              onChange={value => update("gender", value)}
              onAdd={async value => { await productOptions.send({ action: "addItem", list: "genders", value }); }} />
          </Field>
          <Field className="shortField" label={<>소재<ManageLink onClick={() => setManageList("materials")} /></>}>
            <OptionSelect label="소재" value={product.material} items={productOptions.config.materials}
              onChange={value => update("material", value)}
              onAdd={async value => { await productOptions.send({ action: "addItem", list: "materials", value }); }} />
          </Field>
          <div className="formGroupLine" aria-hidden="true" />
          <Field className="shortField" label="색상옵션">
            <input value={product.colors} onChange={e => update("colors", e.target.value)} />
          </Field>
          <Field className="shortField" label={<>사이즈{sizeRequired && <span className="requiredMark">(필수입력)</span>}</>}>
            <input value={product.sizes} onChange={e => updateSizes(keepCaretLowercaseUnits(e.target))} />
            {sizeRequired && !product.sizes.trim() && (
              <small style={{ color: "#d92d20", fontWeight: 700 }}>
                {product.category}은(는) 사이즈가 비어 있으면 쿠팡에서 반려됩니다.
              </small>
            )}
          </Field>
          <Field className="shortField" label={<>치수<span className="requiredMark">(필수입력)</span></>}>
            <input value={product.dimension} onChange={e => { const typed = keepCaretLowercaseUnits(e.target); update("dimension", typed.startsWith("\"") || typed.startsWith("“") ? stripWrappingQuotes(typed) : typed); }}
              placeholder="예: 폭 8mm, 길이 42cm" />
            <button type="button" className="registrationActionButton dimensionAutoButton" disabled={dimensionOcrBusy || (!detailPreview && !preparedDetail)}
              onClick={() => void fillDimensionFromExistingDetail()}
              onPointerEnter={prewarmDimensionOcr} onFocus={prewarmDimensionOcr}
              title="기존 상세페이지의 ‘사이즈’ 항목을 읽어 치수 칸에 넣습니다.">
              {dimensionOcrBusy ? "치수 읽는 중..." : "치수 자동입력"}
            </button>
            {!detailPreview && !preparedDetail && !dimensionOcrMessage && <small>상세페이지를 불러오면 누를 수 있어요.</small>}
            {dimensionOcrMessage && <small className="modelAvailable">{dimensionOcrMessage}</small>}
          </Field>
          <Field className="shortField" label="창고번호">
            <input value={product.warehouse || ""} onChange={e => update("warehouse", e.target.value)}
              placeholder="예: 711(592) · 미정이면 비워두세요" />
          </Field>
          
          <div className="formGroupLine" aria-hidden="true" />
          <Field className="shortField" label="모델번호 숫자">
            <input value={product.modelNo} placeholder="예: 193" readOnly={modelLocked} onChange={e => update("modelNo", e.target.value)} />
            {!modelLocked && (
              <button type="button" className="registrationActionButton softBeigeButton" disabled={nextNoBusy} onClick={() => void fillNextModelNo()}
                title="안 쓴 번호 중 가장 낮은 번호를 넣습니다.">
                {nextNoBusy ? "번호 찾는 중..." : "빈 번호 넣기"}
              </button>
            )}
            {nextNoMessage && <small className="duplicateModel">{nextNoMessage}</small>}
            {modelLocked && (
              <button type="button" className="registrationActionButton registrationNewProductButton"
                onClick={() => {
                  if (!window.confirm(`지금 모델 ${reregisterModelName}의 기존 상품을 덮어쓰지 않고, 모델번호를 바꿔 새 상품으로 등록합니다. 계속할까요?`)) return;
                  setReregisterModelName("");
                  setReregisterOldTitle("");
                  setMessage("새 상품으로 등록합니다. 모델번호 숫자를 바꿔 주세요(모델명은 자동으로 바뀝니다).");
                }}>
                새 상품으로 등록 (모델번호 바꾸기)
              </button>
            )}
          </Field>
          <Field className="shortField" label="모델명">
            <input value={model} placeholder="번호를 넣으면 자동" readOnly={modelLocked} onChange={e => updateModel(e.target.value)} />
            {modelCheckMessage && <small className={modelDuplicate && !modelReregisterable ? "duplicateModel" : "modelAvailable"}>{modelCheckMessage}</small>}
            {modelLetterMismatch && (modelLocked
              ? <small className="duplicateModel">모델명 글자({modelLetter})가 카테고리({product.category}={currentCategoryLetter})와 달라요. 기존 상품이라 옛 모델명을 그대로 씁니다.</small>
              : <>
                <small className="duplicateModel">모델명 글자({modelLetter})가 카테고리({product.category}={currentCategoryLetter})와 달라요. 저장 전에 확인해 주세요.</small>
                <button type="button" className="registrationActionButton"
                  onClick={() => updateModel(model.trim().replace(/^([wmu])[a-z]/i, `$1${currentCategoryLetter}`))}>
                  {product.category} 글자({currentCategoryLetter})로 바꾸기
                </button>
              </>)}
          </Field>
          <Field className="titleField" label="쿠팡 상품명">
            <input value={product.coupangTitle || generatedTitle} onChange={e => update("coupangTitle", e.target.value)} />
            <button className="existingDetailUseButton compactFieldButton" type="button" disabled={!product.coupangTitle && !titleBackup}
              onClick={() => {
                if (product.coupangTitle) { setTitleBackup(product.coupangTitle); update("coupangTitle", ""); }
                else { update("coupangTitle", titleBackup); setTitleBackup(""); }
              }}>{product.coupangTitle ? "자동 상품명 사용" : titleBackup ? "직접 입력값 복구" : "자동 상품명 사용 중"}</button>
          </Field>
          <div className="formGroupLine" aria-hidden="true" />
          <Field label="핵심키워드">
            <input value={product.keyword} onChange={e => update("keyword", e.target.value)} />
          </Field>
          <Field label="검색태그" className="tagsField">
            <textarea className="searchTagsArea" rows={1} value={product.searchTags || generatedTags}
              ref={el => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
              onChange={e => update("searchTags", e.target.value.replace(/[\r\n]+/g, ""))} />
            <button className="existingDetailUseButton compactFieldButton" type="button" disabled={!product.searchTags && !tagsBackup}
              onClick={() => {
                if (product.searchTags) { setTagsBackup(product.searchTags); update("searchTags", ""); }
                else { update("searchTags", tagsBackup); setTagsBackup(""); }
              }}>{product.searchTags ? "자동 검색태그 사용" : tagsBackup ? "직접 입력값 복구" : "자동 검색태그 사용 중"}</button>
          </Field>
          
          
          
          
          
          <div className="formGroupLine" aria-hidden="true" />
          <div className="priceRow">
          <Field label="부가세 미포함 입력 (×1.1)">
            <input inputMode="numeric" placeholder="단가(미포함) 입력 시 원가 자동"
              value={costExVatInput}
              onChange={e => {
                const digits = e.target.value.replace(/[^\d]/g, "");
                setCostExVatInput(digits);
                update("cost", digits ? String(costWithVat(parseNumber(digits))) : "");
              }} />
          </Field>
          <Field label="원가 (부가세포함)">
            <input inputMode="numeric" value={product.cost} onChange={e => { setCostExVatInput(""); update("cost", e.target.value); }} />
          </Field>
          <Field label="쿠팡 판매가">
            <input className="redPriceInput" inputMode="numeric" value={product.price} onChange={e => update("price", e.target.value)} />
          </Field>
          <Field label="쿠팡 공급가 (판매가×0.58, 자동)">
            <div className="calcReadout">{couponSupply !== null ? `${couponSupply.toLocaleString("ko-KR")}원` : "-"}</div>
          </Field>
          <Field label="마진 (공급가−원가, 자동)">
            <div className="calcReadout marginReadout">
              {couponMargin !== null ? `${couponMargin.toLocaleString("ko-KR")}원${couponSupply ? ` (${((couponMargin / couponSupply) * 100).toFixed(1)}%)` : ""}` : "-"}
            </div>
          </Field>
          </div>
          <div className="priceRow priceRowWholesale">
          <Field label="도매매 판매가">
            <input inputMode="numeric" value={product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE} placeholder={DEFAULT_DOMEMAE_PRICE}
              onChange={e => {
                const digits = e.target.value.replace(/[^\d]/g, "");
                const prevAuto = wholesaleFromDomemae(product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE);
                const currentWholesale = (product.wholesalePrice ?? DEFAULT_WHOLESALE_PRICE).trim();
                update("domemaePrice", digits);
                // 도매꾹 판매가를 직접 고치지 않았을 때(이전 자동값 그대로이거나 비어 있을 때)만 자동으로 바꿈
                if (!currentWholesale || currentWholesale === prevAuto) update("wholesalePrice", wholesaleFromDomemae(digits));
              }} />
          </Field>
          <Field label="최저판매준수가격">
            <input inputMode="numeric" value={product.minComplyPrice ?? ""} placeholder={autoMinComplyPrice(product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE) ?? ""}
              onChange={e => update("minComplyPrice", e.target.value.replace(/[^\d]/g, ""))} />
          </Field>
          <Field label="도매꾹 판매가">
            <input value={product.wholesalePrice ?? DEFAULT_WHOLESALE_PRICE} placeholder={wholesaleFromDomemae(product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE) || DEFAULT_WHOLESALE_PRICE}
              onChange={e => update("wholesalePrice", e.target.value)} />
            {(() => {
              const auto = wholesaleFromDomemae(product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE);
              const current = (product.wholesalePrice ?? DEFAULT_WHOLESALE_PRICE).trim();
              if (!auto && (product.domemaePrice ?? "").trim()) return <small style={{ color: "#b45309" }}>도매매 판매가가 1,500원보다 커야 자동으로 채워집니다.</small>;
              if (auto && current && current !== auto) return <button type="button" className="secondaryButton" style={{ marginTop: 4 }} onClick={e => { e.preventDefault(); update("wholesalePrice", auto); }}>자동값으로 바꾸기 ({auto})</button>;
              return null;
            })()}
          </Field>
          </div>
          <ColorCodeFields missing={variantOptions.missingCodes} config={productOptions.config} send={productOptions.send} />
          <ColorFamilyFields config={productOptions.config} category={product.category} colors={product.colors}
            values={product.colorFamilies || {}}
            onChange={(color, value) => setProduct(prev => ({ ...prev, colorFamilies: { ...(prev.colorFamilies || {}), [color]: value } }))} />
          <CategoryExtraFields config={productOptions.config} category={product.category}
            values={product.extraFields || {}}
            onChange={(header, value) => setProduct(prev => ({ ...prev, extraFields: { ...(prev.extraFields || {}), [header]: value } }))}
            onOpenSettings={() => setCategoryManagerFor(product.category)} />
        </div>
        <div className="results statusLineResults" style={{ marginTop: 6 }}>
          <Result label="등록상태" value={ready ? "등록가능" : "판매가·키워드 확인"} status={ready} />
        </div>
      </section>

      {/* 3. 등록 이미지 */}
      <section className="card full" id="coupang-images-section" style={{ scrollMarginTop: 16 }}>
        <div className="sectionTitleRow">
          <h2>3. 등록 이미지</h2>
          <div className="sectionTitleActions">
            <button className="pillButtonBeige" type="button" disabled={Boolean(exportLoading)}
              onClick={() => { setExportArea("images"); void downloadProductImagesOnly(); }}>
              {exportLoading === "images" ? "이미지 묶는 중..." : "썸네일 + 추가이미지만 다운로드"}
            </button>
            <button className="pillButtonBeige" type="button" disabled={domeQuickBusy} onClick={() => void saveDomeThumbOnly()} title="'도매꾹썸네일'로 고른 사진 한 장만 모델명 폴더의 도매꾹 폴더에 모델명_썸네일.jpg로 저장합니다. 시트 저장·원본 이동은 하지 않습니다.">{domeQuickBusy ? "저장 중..." : "도매꾹 썸네일만 저장"}</button>
            <button className="pillButtonBeige" type="button" disabled={domeQuickBusy} onClick={() => void previewSheetImages()} title="4번 색상별 썸네일 카드(제품컷)로 제품DB·재고과다 등 구글시트 모든 탭의 이미지 칸만 바꿉니다. 바꿀 줄을 먼저 보여 주고 체크한 줄만 바꿉니다.">{domeQuickBusy ? "처리 중..." : "구글시트 이미지 변경"}</button>
            <button className="resetImagesButton" type="button" onClick={resetCoupangImages} title="4번의 사진 목록과 모든 칸의 사진을 비웁니다.">이미지 초기화</button>
          </div>
        </div>
        {domeQuickMessage && <p className={domeQuickMessage.startsWith("오류") ? "error" : "detailMessage"}>{domeQuickMessage}</p>}
        {sheetImagePick && (
          <div className="dbFileList" role="group" aria-label="구글시트 이미지 바꿀 줄">
            <h3>이미지 칸을 바꿀 줄을 체크하세요 (이미지 칸만 바뀜)</h3>
            <p className="saveExplain">4번 색상별 썸네일 카드 사진으로 바꿉니다. 재등록 목록 탭(판매중지·실적저조·그 외 재등록)과 후보가 여러 줄인 경우는 처음에 체크하지 않았습니다. 필요할 때만 직접 체크하세요.{sheetImagePick.notFound.length ? ` · 시트에서 못 찾은 옵션: ${sheetImagePick.notFound.join(", ")}` : ""}</p>
            <ul>
              {sheetImagePick.candidates.map((item, index) => (
                <li key={`${item.tab}-${item.row}-${item.targetSku}`}>
                  <label>
                    <input type="checkbox" checked={sheetImagePick.selected.includes(index)}
                      onChange={event => setSheetImagePick(prev => prev && ({ ...prev, selected: event.target.checked ? [...prev.selected, index] : prev.selected.filter(i => i !== index) }))} />{" "}
                    [{item.tab}] {item.row}행 · {item.rowSku || item.rowModel}{item.rowColor ? ` ${item.rowColor}` : ""}{item.skuId ? ` · SKU ID ${item.skuId}` : ""} ← {item.targetSku} 사진 · {item.reason}{item.protectedTab ? " · 재등록 목록 탭" : ""}{item.before ? "" : " · 지금 사진 없음"}
                  </label>
                </li>
              ))}
            </ul>
            <div className="finalSaveActions">
              <button className="finalSaveAll" type="button" disabled={domeQuickBusy || !sheetImagePick.selected.length} onClick={() => void applySheetImages()}>
                {domeQuickBusy ? "바꾸는 중..." : `체크한 ${sheetImagePick.selected.length}줄 이미지 바꾸기`}
              </button>
              <button type="button" disabled={domeQuickBusy} onClick={() => { setSheetImagePick(null); setDomeQuickMessage("구글시트 이미지 변경을 취소했습니다. 아무것도 바꾸지 않았습니다."); }}>취소</button>
            </div>
          </div>
        )}
        {exportArea === "images" && exportMessage && <p className={exportMessage.startsWith("오류") ? "error" : "detailMessage"}>{exportMessage}</p>}
        <div className="multiUpload imagePoolUpload" onClick={() => void openUploadPoolPicker()}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault();
            if (e.dataTransfer.files?.length) void addUploadPoolFiles(e.dataTransfer.files);
          }}>
          <input ref={uploadPoolInputRef} type="file" accept="image/jpeg,image/jpg,image/png" multiple hidden
            onClick={e => e.stopPropagation()}
            onChange={e => {
              if (e.target.files?.length) void addUploadPoolFiles(e.target.files);
              e.target.value = "";
            }} />
          <strong>여러 이미지를 한 번에 업로드</strong>
          <span>클릭하거나 이미지를 이곳으로 드래그한 뒤 각 등록 칸에 배치하세요.</span>
        </div>
        <div className="uploadPoolSticky" title="4번 안에서 아래로 내려도 이 사진 목록과 추가 버튼은 화면 위에 붙어 있습니다.">
        {!!uploadPool.length && (
          <div className="uploadPool">
            {uploadPool.map((item, index) => (
              <div className="uploadPoolItem" key={`${item.fileName}-${index}`} draggable style={flashPool.has(item.dataUrl) ? { outline: "3px solid #60766a", outlineOffset: 1, borderRadius: 8 } : undefined}
                onDragStart={e => { e.dataTransfer.effectAllowed = "copyMove"; e.dataTransfer.setData("application/x-laura-pool-index", String(index)); }}
                onDragEnd={e => { if (e.dataTransfer.dropEffect === "none") setPhotoMessage("사진이 칸에 놓이지 않았습니다. 사진 칸(큰 사진 그림 위)에서 마우스를 놓아 주세요."); }}>
                <button type="button" className="poolRemoveButton" aria-label={`${item.fileName} 목록에서 삭제`} title="이 사진만 목록에서 삭제" onClick={event => { event.stopPropagation(); void removePoolItem(index); }}>×</button>
                <PoolThumb src={item.dataUrl} alt={item.fileName} onOpen={() => { setLightboxList(uploadPool.map(pool => pool.dataUrl)); setLightboxInfo(""); setLightbox(item.dataUrl); }} />
                {item.ai && <em className="poolAiBadge">AI</em>}
                <span>{item.fileName}</span>
                {/* 2026-11-17 분석용 사진은 제품사진선택에서 정하고, 안 쓸 사진은 칸에 넣지 않으므로 이 목록에는 사진·크기·파일명만 둔다. */}
              </div>
            ))}
          </div>
        )}

        {slotCopyMessage && <p className="note">{slotCopyMessage}</p>}
        <div id="ai-editor-host" />
        </div>

        {variantOptions.error && <p className="error">{variantOptions.error} 색상에는 블랙,화이트처럼 색상만, 사이즈에는 S,M처럼 사이즈만 입력해주세요.</p>}
        {!variantOptions.error && variantOptions.codeError && <p className="error">{variantOptions.codeError}</p>}
        {!!legacyColorThumbs.length && <div>
          <p className="note">이전에 저장한 색상 사진입니다. 사용할 옵션 칸으로 직접 끌어놓으세요.</p>
          <div className="uploadPool">{legacyColorThumbs.map(([color, slot]) => <div className="uploadPoolItem" key={color} draggable
            onDragStart={event => event.dataTransfer.setData("application/x-laura-slot-key", `legacy:${color}`)}>
            <img loading="lazy" decoding="async" src={slot!.dataUrl} alt={`이전 ${color} 사진`} /><span>이전 {color} 사진</span>
          </div>)}</div>
        </div>}

        <div className="imageSlotGrid" key={draftRestoreRevision}>
          <ImageSlot
            slotKey="mainWear"
            {...aiSlotProps("mainWear")}
            title="메인착용컷"
            subtitle="상세페이지 전용"
            filename=""
            value={mainWear}
            onChange={setMainWear}
            onPoolDrop={index => assignPoolItem(index, "mainWear")}
            onCopy={() => copyToNextSlot("mainWear")}
            onReturnToPool={returnToPool}
              onKeep={keepPhoto}
            onSlotSwap={swapSlots}
            onExpand={setLightbox}
          />
          <ImageSlot
            slotKey="all"
            {...aiSlotProps("all")}
            title="전체옵션 이미지"
            subtitle="추가이미지 01"
            filename={model ? `${model}-01.jpg` : "모델명-01.jpg"}
            value={allOptions}
            onChange={setAllOptions}
            onPoolDrop={index => assignPoolItem(index, "all")}
            onReturnToPool={returnToPool}
              onKeep={keepPhoto}
            onSlotSwap={swapSlots}
            onExpand={setLightbox}
            onAddDetail={
              includeAllOptionsInDetail && allOptions
                ? () => pushDetail("전체옵션", allOptions.dataUrl)
                : undefined
            }
          />

          {slotVariants.map(variant => (
            <ImageSlot
              slotKey={`opt:${variant.key}`}
              {...aiSlotProps(`opt:${variant.key}`)}
              key={variant.key}
              title={variant.label ? `${variant.label} 썸네일` : "썸네일"}
              filename={`${model || "모델명"}${variant.thumbFile}`}
              value={slotThumbs[variant.key] || null}
              onChange={slot => void setOptionThumbCovered(variant.key, slot)}
              onPoolDrop={index => assignPoolItem(index, `opt:${variant.key}`)}
              onReturnToPool={returnToPool}
              onKeep={keepPhoto}
              coverSquare
              onSlotSwap={swapSlots}
              onExpand={setLightbox}
              onAddDetail={
                slotThumbs[variant.key]
                  ? () => pushDetail(variant.label ? `${variant.label} 썸네일` : "썸네일", slotThumbs[variant.key]!.dataUrl)
                  : undefined
              }
              removeLabel="이 조합 없음"
              onRemoveSlot={!singleThumbMode && !slotThumbs[variant.key]?.dataUrl && variants.length > 1
                ? () => setProduct(prev => ({ ...prev, excludedOptions: [...new Set([...(prev.excludedOptions || []), `${variant.color}|${variant.size}`])] }))
                : undefined}
            />
          ))}
          {(product.excludedOptions || []).length > 0 && (
            <div className="slotHintShort" style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <strong>없는 조합(저장에서 제외됨):</strong>
              {(product.excludedOptions || []).map(item => (
                <button key={item} type="button" className="softBeigeButton"
                  onClick={() => setProduct(prev => ({ ...prev, excludedOptions: (prev.excludedOptions || []).filter(value => value !== item) }))}>
                  {item.replace("|", " ")} 되돌리기
                </button>
              ))}
            </div>
          )}

          <ImageSlot
            slotKey="detail"
            {...aiSlotProps("detail")}
            title="디테일컷"
            subtitle="추가이미지 02"
            filename={model ? `${model}-02.jpg` : "모델명-02.jpg"}
            value={detailCut}
            onChange={setDetailCut}
            onPoolDrop={index => assignPoolItem(index, "detail")}
            onCopy={() => copyToNextSlot("detail")}
            onReturnToPool={returnToPool}
              onKeep={keepPhoto}
            onSlotSwap={swapSlots}
            onExpand={setLightbox}
            onAddDetail={detailCut ? () => pushDetail("디테일컷", detailCut.dataUrl) : undefined}
          />
          <ImageSlot
            slotKey="wear01"
            {...aiSlotProps("wear01")}
            title="착용컷 01"
            subtitle="추가이미지 03"
            filename={model ? `${model}-03.jpg` : "모델명-03.jpg"}
            value={wear01}
            onChange={setWear01}
            onPoolDrop={index => assignPoolItem(index, "wear01")}
            onCopy={() => copyToNextSlot("wear01")}
            onReturnToPool={returnToPool}
              onKeep={keepPhoto}
            onSlotSwap={swapSlots}
            onExpand={setLightbox}
            onAddDetail={wear01 ? () => pushDetail("착용컷 01", wear01.dataUrl) : undefined}
          />
          <ImageSlot
            slotKey="wear02"
            {...aiSlotProps("wear02")}
            title="착용컷 02"
            subtitle="추가이미지 04"
            filename={model ? `${model}-04.jpg` : "모델명-04.jpg"}
            value={wear02}
            onChange={setWear02}
            onPoolDrop={index => assignPoolItem(index, "wear02")}
            onCopy={() => copyToNextSlot("wear02")}
            onReturnToPool={returnToPool}
              onKeep={keepPhoto}
            onSlotSwap={swapSlots}
            onExpand={setLightbox}
            onAddDetail={wear02 ? () => pushDetail("착용컷 02", wear02.dataUrl) : undefined}
          />
          {customSlots.map((item, index) => (
            <ImageSlot
              key={item.id}
              slotKey={`custom:${item.id}`}
              {...aiSlotProps(`custom:${item.id}`)}
              title={customSlotTitle(item, index)}
              subtitle={index < MAX_FILE_CUSTOM_SLOTS ? `사용자 추가 이미지 ${String(index + 5).padStart(2, "0")}` : "상세페이지 전용"}
              detailOnly={index >= MAX_FILE_CUSTOM_SLOTS}
              filename={index >= MAX_FILE_CUSTOM_SLOTS ? "상세페이지 전용" : model ? `${model}-${String(index + 5).padStart(2, "0")}.jpg` : `모델명-${String(index + 5).padStart(2, "0")}.jpg`}
              value={item.slot}
              onChange={slot => setSlotValue(`custom:${item.id}`, slot)}
              onPoolDrop={poolIndex => assignPoolItem(poolIndex, `custom:${item.id}`)}
              onCopy={item.type === "all" ? undefined : () => copyToNextSlot(`custom:${item.id}`)}
              onReturnToPool={returnToPool}
              onKeep={keepPhoto}
              onSlotSwap={swapSlots}
              onExpand={setLightbox}
              onAddDetail={item.slot ? () => pushDetail(customSlotTitle(item, index), item.slot!.dataUrl) : undefined}
              onRemoveSlot={() => { returnToPool(item.slot); setCustomSlots(prev => prev.filter(slot => slot.id !== item.id)); }}
            />
          ))}
        </div>
        <div id="ai-drafts-host" />
        {protectSlot && createPortal(<ProductProtectionModal key={protectSlot.key} src={protectSlot.dataUrl} initialMask={protectSlot.initialMask} onClose={() => setProtectSlot(null)} onClear={() => { const key = protectSlot.key; setSlotProtection(prev => { const next = { ...prev }; delete next[key]; return next; }); setProtectSlot(null); }} onSave={mask => {
          const { key, source, cropKey, dataUrl } = protectSlot;
          setSlotProtection(prev => ({ ...prev, [key]: { source, cropKey, dataUrl, mask } }));
          setAiCheckedSlots(prev => prev.includes(key) ? prev : [...prev, key]);
          setProtectSlot(null); setPhotoMessage("상품 보호 영역을 저장했습니다. 원본 유지로 AI 편집하면 상품만 고정하고 나머지를 바꿉니다.");
        }} />, document.body)}
        {patchState && getSlotValue(patchState.key)?.dataUrl && <ProductPatchModal targetUrl={getSlotValue(patchState.key)!.source || getSlotValue(patchState.key)!.dataUrl} candidates={patchState.candidates} onSave={url => void savePatch(url)} onClose={() => setPatchState(null)} />}
        {dupPrompt && <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,.35)", display: "grid", placeItems: "center" }}>
          <div style={{ background: "#fff", borderRadius: 12, padding: "22px 24px", width: "min(420px, 92vw)", display: "grid", gap: 14, boxShadow: "0 8px 30px rgba(0,0,0,.25)" }}>
            <strong style={{ fontSize: 16 }}>이미 목록에 추가되었습니다.</strong>
            <span style={{ fontSize: 14, color: "#4b4744" }}>{dupPrompt.items.length}장이 {dupPrompt.inPool ? "위쪽 사진 목록" : "사진 칸"}에 이미 있는 사진입니다. 다시 추가할까요?</span>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <button type="button" className="softBeigeButton" style={{ borderRadius: 8, padding: "10px 0", fontWeight: 800 }} onClick={() => setDupPrompt(null)}>취소</button>
              <button type="button" className="softSageButton" style={{ borderRadius: 8, padding: "10px 0", fontWeight: 800 }} onClick={() => { const list = dupPrompt.items.map(item => ({ ...item, allowDup: true })); setDupPrompt(null); aiAddRef.current?.(list); }}>추가</button>
            </div>
          </div>
        </div>}
        {aiPanelOpen && aiEditorHost && createPortal(<div id="aiPanelBox">
          <QuickDetailRemake
            headerUrl={detailHeader?.dataUrl || DEFAULT_DETAIL_HEADER}
            footerUrl={detailFooter?.dataUrl || ""}
            modelName={model}
            category={product.category}
            productGender={product.gender}
            poolImages={quickRemakePool}
            presentImages={presentImages}
            incomingFile={incomingDetailFile}
            incomingToken={incomingDetailToken}
            preparedDetail={preparedDetail}
            onDomeSplitOnly={saveDomeSplitOnly}
            onComplete={({ dataUrl, logoApplied }) => {
              setDetailPreview(dataUrl);
              setLogoAppliedPreview(logoApplied ? dataUrl : "");
              setDetailMessage(logoApplied ? "자른 상세페이지에 상단 로고를 붙여 5번 상세페이지 칸에 넣었습니다." : "새 상세페이지를 5번 상세페이지 칸에 넣었습니다.");
            }}
            request={aiRequest}
            onProtectionNeeded={key => { if (key) void openProductProtection(key); }}
            slotAnchorSelected={Boolean(aiAnchorKey)}
            onEditingChange={editing => { if (!editing) setAiWorkingSlots([]); }}
            onSectionCount={setAiSectionCount}
            slotMode
            slotButtons={<><button type="button" onClick={() => addCustomSlot("all")}>+ 전체옵션 이미지</button><button type="button" onClick={() => addCustomSlot("detail")}>+ 디테일컷</button><button type="button" onClick={() => addCustomSlot("wear")}>+ 착용컷</button><button type="button" disabled={!selectableAiKeys.length} onClick={() => setAiCheckedSlots(allAiChecked ? [] : selectableAiKeys)} title={allAiChecked ? "체크한 사진 카드를 모두 해제합니다." : "사진이 있는 카드를 모두 체크합니다. 기준으로 정한 사진은 빼고 체크합니다."}>{allAiChecked ? "전체 해제" : "전체 선택"}</button><button type="button" className="slotSaveAllButton" disabled={(!aiCheckedSlots.length && !bulkSavedCount) || aiWorkingSlots.length > 0} onClick={saveCheckedSlots} title="체크한 사진 카드의 '저장'을 한 번에 누릅니다.">{bulkSavedCount ? `✓ ${bulkSavedCount}장 저장` : "저장"}</button><button type="button" className="slotRunAiButton" disabled={!aiCheckedSlots.length || aiWorkingSlots.length > 0} onClick={() => void requestAiEdit(aiCheckedSlots)} title="사진 카드 왼쪽 위 체크박스를 체크한 사진을 한꺼번에 AI 편집합니다.">선택한 {aiCheckedSlots.length}장 AI 편집</button><button type="button" className="slotDomeThumbButton" disabled={!aiCheckedSlots.length} onClick={() => { if (aiCheckedSlots.length !== 1) { window.alert("도매꾹 썸네일은 한 장만 지정할 수 있습니다. 사진 카드 체크박스를 한 장만 체크해 주세요."); return; } const key = aiCheckedSlots[0]; setDomeThumbKey(prev => prev === key ? null : key); setAiCheckedSlots([]); }} title="체크한 사진 한 장을 도매꾹 썸네일로 지정합니다(모델명_썸네일.jpg로 저장). 이미 지정된 사진을 체크하고 누르면 해제됩니다.">{domeThumbKey && getSlotValue(domeThumbKey)?.dataUrl ? "✓ 도매꾹썸네일" : "도매꾹썸네일"}</button></>}
            onAddToList={aiAddRef.current = (incoming: Array<{ fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slotKey?: string; ai?: boolean; review?: string; preEnhance?: string; allowDup?: boolean }>) => {
              // 2026-12-24 이미 위쪽 목록이나 칸에 있는 사진(내용이 같은 사진)은 다시 넣지 않고 잠깐 강조만 한다. 파일 이름은 비교하지 않는다.
              const seenNew = new Set<string>();
              const items: typeof incoming = [];
              const dupKeys = new Set<string>();
              const dupItems: typeof incoming = [];
              // 2026-12-28 편집 중에 자동으로 먼저 뜬 같은 사진은 '이미 있음'으로 치지 않고, 이번에 들어오는 것으로 바꿔 넣는다.
              const incomingImages = new Set(incoming.flatMap(item => [item.source, item.dataUrl]).filter(Boolean));
              const isAutoCopy = (pool: SlotImage) => Boolean(pool.aiAuto) && (incomingImages.has(pool.dataUrl) || Boolean(pool.source && incomingImages.has(pool.source)));
              const autoImages = new Set(uploadPool.filter(isAutoCopy).flatMap(pool => [pool.dataUrl, pool.source]).filter(Boolean));
              for (const item of incoming) {
                if (item.slotKey || item.allowDup) { items.push(item); continue; }
                const keys = [item.source, item.dataUrl].filter(Boolean) as string[];
                if (keys.some(key => (presentImages.has(key) && !autoImages.has(key)) || seenNew.has(key))) { keys.forEach(key => dupKeys.add(key)); dupItems.push(item); continue; }
                keys.forEach(key => seenNew.add(key));
                items.push(item);
              }
              if (dupItems.length) {
                // 이미 있는 사진은 창을 한 번만 띄워 물어본다. '추가'를 누를 때만 겹쳐 넣고, 취소하면 새 사진만 넣는다.
                const flash = uploadPool.filter(pool => dupKeys.has(pool.dataUrl) || (pool.source && dupKeys.has(pool.source))).map(pool => pool.dataUrl);
                if (flash.length) { setFlashPool(new Set(flash)); window.setTimeout(() => setFlashPool(new Set()), 4000); }
                setDupPrompt({ items: dupItems, inPool: flash.length > 0 });
                if (!items.length) return;
              }
              // 2026-11-17 칸에서 시작한 AI 편집(slotKey 있음)은 같은 칸에 넣고, 원래 사진은 목록으로 되돌린다.
              const toSlots = items.filter(item => item.slotKey);
              const toPool = items.filter(item => !item.slotKey).map(({ allowDup, ...rest }) => (allowDup ? { ...rest, keepDup: true } : rest));
              const returned: SlotImage[] = [];
              for (const { slotKey, ...image } of toSlots) {
                const previous = getSlotValue(slotKey!);
                // 2026-12-24 크게 보기 왼쪽에 'AI 편집 전 원본'을 보여 주려고 최초 원본을 보관한다(여러 번 편집해도 처음 것 유지).
                const beforeAi = previous?.beforeAi || previous?.source || previous?.dataUrl;
                // 2026-12-28 전/후 비교의 왼쪽을 AI 편집 전에 칸에서 확대·이동해 둔 모습으로 보여 주려고 그 값도 보관한다.
                // 칸에 원본이 있으면(처음이거나 ↩로 되돌린 뒤) 지금 확대한 모습을, AI 결과가 있으면 전에 기억한 값을 쓴다.
                const beforeAiCrop = previous?.source && (!previous.beforeAi || previous.source === previous.beforeAi) ? previous.crop : previous?.beforeAiCrop;
                setSlotValue(slotKey!, { ...(image.source && image.source !== image.dataUrl ? { ...image, originDataUrl: image.dataUrl } : image), ...(beforeAi ? { beforeAi, ...(beforeAiCrop ? { beforeAiCrop } : {}) } : {}) });
                if (previous?.dataUrl) returned.push(poolOriginal(previous));
              }
              // 2026-11-17 새로 넣은 사진을 바로 확인할 수 있게 목록 맨 앞에 넣는다.
              setUploadPool(prev => {
                let next = [...toPool, ...prev.filter(pool => !isAutoCopy(pool))];
                for (const image of returned) next = insertIntoPool(next, image);
                return next;
              });
              setPhotoMessage(toSlots.length
                ? `AI 편집 사진 ${toSlots.length}장을 해당 칸에 넣었습니다. 원래 사진은 위쪽 사진 목록으로 되돌렸습니다.${toPool.length ? ` 나머지 ${toPool.length}장은 목록 맨 앞에 추가했습니다.` : ""}`
                : `${items.length}장을 위쪽 사진 목록 맨 앞에 추가했습니다. 썸네일·추가이미지 칸으로 끌어 넣으세요.`);
              setAiWorkingSlots([]);
            }}
          />
        </div>, aiEditorHost)}

      </section>

      {/* 4. 상세페이지 */}
      <section className="card full">
        <div className="sectionTitleRow">
          <h2>4. 상세페이지</h2>
        </div>
        <QuickDetailRemake
          sourceOnly
          headerUrl={detailHeader?.dataUrl || DEFAULT_DETAIL_HEADER}
          footerUrl={detailFooter?.dataUrl || ""}
          modelName={model}
          category={product.category}
          productGender={product.gender}
          poolImages={quickRemakePool}
          incomingFile={incomingDetailFile}
          incomingToken={incomingDetailToken}
          preparedDetail={preparedDetail}
          onDomeSplitOnly={saveDomeSplitOnly}
          onComplete={({ dataUrl, logoApplied }) => {
            setDetailPreview(dataUrl);
            setLogoAppliedPreview(logoApplied ? dataUrl : "");
            setDetailMessage(logoApplied ? "자른 상세페이지에 상단 로고를 붙여 5번 상세페이지 칸에 넣었습니다." : "새 상세페이지를 5번 상세페이지 칸에 넣었습니다.");
          }}
          onAddToList={items => {
            setUploadPool(prev => [...items, ...prev]);
            setPhotoMessage(`${items.length}장을 위쪽 사진 목록에 추가했습니다. 썸네일·추가이미지 칸으로 끌어 넣으세요.`);
          }}
        />
        <div className="detailListHeader">
          <strong>상세페이지에 들어갈 사진 <span>{detailImages.length}장 · 4번 칸의 사진이 자동으로 들어옵니다</span></strong>
          <button type="button" className="softSageButton" onClick={() => {
            dismissedDetailSlotsRef.current.clear();
            detailForceSyncRef.current = true;
            setDetailRestoreRevision(value => value + 1);
            setDetailPreview("");
            setDetailMessage("4번 칸에 있는 사진 중 목록에 빠진 것을 다시 넣었습니다.");
          }}>빠진 사진 다시 넣기</button>
        </div>
        <div className="detailList">
          {detailImages.map((item, index) => (
            <div
              key={item.id}
              className="detailItem draggableDetail"
              draggable
              onDragStart={() => setDragDetailIndex(index)}
              onDragOver={e => e.preventDefault()}
              onDrop={() => {
                if (dragDetailIndex === null || dragDetailIndex === index) return;
                detailOrderEditedRef.current = true;
                setDetailImages(prev => {
                  const next = [...prev];
                  const [m] = next.splice(dragDetailIndex, 1);
                  next.splice(index, 0, m);
                  return next;
                });
                setDragDetailIndex(null);
                setDetailPreview("");
              }}
            >
              <img loading="lazy" decoding="async" src={item.dataUrl} alt={item.name} />
              <div className="detailItemInfo">
                <strong>{item.name}</strong>
                {(Boolean(item.caption) || captionOpenIds.includes(item.id)) && <textarea className="detailCaptionInput" rows={2} placeholder="이 사진 아래에 넣을 글 (비워 두면 사진만)"
                  autoFocus={!item.caption}
                  value={item.caption || ""}
                  onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}
                  onChange={e => {
                    const value = e.target.value;
                    setDetailImages(prev => prev.map(d => d.id === item.id ? { ...d, caption: value } : d));
                    setDetailPreview("");
                  }} />}
                <div className="detailItemButtons">
                  {!item.caption && <button type="button" onClick={() => setCaptionOpenIds(prev => prev.includes(item.id) ? prev.filter(id => id !== item.id) : [...prev, item.id])}>{captionOpenIds.includes(item.id) ? "글 칸 닫기" : "텍스트 넣기"}</button>}
                  <button type="button" onClick={() => setLightbox(item.dataUrl)}>확대</button>
                  <button type="button" className="removeButton"
                    onClick={() => {
                      if (item.id.startsWith("slot:")) dismissedDetailSlotsRef.current.set(item.id, item.dataUrl);
                      setDetailImages(prev => prev.filter(d => d.id !== item.id));
                      setDetailPreview("");
                    }}>삭제</button>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="detailActions">
          <button type="button" className="purpleButton" title="위 사진 목록으로 780px 상세페이지(상단 로고 포함)를 만들어 확인합니다. 6번에서 저장할 때는 없으면 자동으로 만들어집니다."
            onClick={() => void buildDetailPage()}>
            상세페이지 미리보기 (780px)
          </button>
          <button type="button" className="pillButtonBeige" disabled={!detailPreview || detailShareLoading}
            title={detailPreview ? "휴대폰에서 상세페이지를 볼 수 있는 링크를 만듭니다." : "상세페이지를 먼저 만들어주세요."}
            onClick={() => void shareDetailPreview()}>
            {detailShareLoading ? "링크 만드는 중..." : "모바일 링크 만들기"}
          </button>
          <button type="button" className="pillButtonBeige" disabled={Boolean(exportLoading)}
            onClick={() => { setExportArea("detail"); void downloadDetailPageOnly(); }}>
            {exportLoading === "detail" ? "상세이미지 생성 중..." : "상세이미지만 다운로드"}
          </button>
          {detailPreview && detailPreview !== logoAppliedPreview && (
            <button type="button" className="pillButtonBeige"
              title="기존 상세페이지처럼 상단 로고가 없는 상세페이지 맨 위에 위의 상단 로고 이미지를 붙입니다."
              onClick={() => void attachDetailLogo()}>
              상단 로고 붙이기
            </button>
          )}
        </div>
        {detailMessage && <p className="detailMessage">{detailMessage}</p>}
        {exportArea === "detail" && exportMessage && <p className={exportMessage.startsWith("오류") ? "error" : "detailMessage"}>{exportMessage}</p>}
        {detailPreview && (
          <div className="detailResult">
            {detailShareUrl && <p className="detailMessage"><a href={detailShareUrl} target="_blank" rel="noopener noreferrer">{detailShareUrl}</a></p>}
            {detailShareError && <p className="error">{detailShareError}</p>}
            <div className="detailPreviewFrame">
              <img loading="lazy" decoding="async" src={detailPreview} alt="상세페이지" />
            </div>
          </div>
        )}
        <details className="detailBrandDetails">
          <summary>상단·하단 로고 이미지 설정</summary>
          <div className="detailBrandImages">
            <div className="detailBrandBlock">
              <strong>상단 로고 이미지</strong>
              <img loading="lazy" decoding="async" src={detailHeader?.dataUrl || DEFAULT_DETAIL_HEADER} alt="상단 로고 이미지" />
              <label className="detailBrandUpload"
                onDragOver={event => event.preventDefault()}
                onDrop={event => { event.preventDefault(); void changeDetailBrandImage("header", event.dataTransfer.files?.[0]); }}>
                이미지 변경하기
                <input type="file" accept="image/jpeg,image/jpg,image/png" onChange={event => { void changeDetailBrandImage("header", event.target.files?.[0]); event.target.value = ""; }} />
              </label>
              {detailHeader && <button type="button" className="secondaryButton" onClick={() => { setDetailHeader(null); setDetailPreview(""); }}>NOID-B 기본 로고로 되돌리기</button>}
            </div>
            <div className="detailBrandBlock">
              <strong>하단 로고·안내 이미지 (선택)</strong>
              {detailFooter ? <img loading="lazy" decoding="async" src={detailFooter.dataUrl} alt="하단 이미지" /> : <span>올리지 않으면 흰 여백으로 끝납니다.</span>}
              <label className="detailBrandUpload"
                onDragOver={event => event.preventDefault()}
                onDrop={event => { event.preventDefault(); void changeDetailBrandImage("footer", event.dataTransfer.files?.[0]); }}>
                하단 이미지 올리기
                <input type="file" accept="image/jpeg,image/jpg,image/png" onChange={event => { void changeDetailBrandImage("footer", event.target.files?.[0]); event.target.value = ""; }} />
              </label>
              {detailFooter && <button type="button" className="secondaryButton" onClick={() => { setDetailFooter(null); setDetailPreview(""); }}>하단 이미지 빼기</button>}
            </div>
          </div>
        </details>
      </section>

      {/* 5. 등록파일 생성 */}
      <section className="card full dbSetupCard">
        <h2>5. 등록파일 생성</h2>
        <div className="exportActions">
          {dbSupported && <button className="folderPickButton" type="button" onClick={pickFolder}>폴더 선택</button>}
          {dbSupported && <button className="folderPickButton" type="button" onClick={() => void (batchMode === "edit" ? openEditFolder(model, setBatchStatus) : batchMode === "domeggook" ? openDomeggookFolder(setBatchStatus) : openModelFolder(setDbStatus))}>폴더 바로가기</button>}
          {dbSupported && <button className="folderPickButton" type="button" disabled={emptyBusy || batchBusy} onClick={() => void findEmptyFolders()} title="전체제품사진 안(01·02·03 등)에서 원본을 옮기고 남은 빈 폴더를 찾습니다. 찾기만 하고 지우지 않습니다.">{emptyBusy && !emptyFolders ? "찾는 중..." : "빈 폴더 정리"}</button>}
          <button className="finalSaveDraft" type="button" disabled={draftSaving} onClick={() => void saveDraft()}>
            {draftSaving ? "임시저장 중..." : "임시저장"}
          </button>
          {/* 2026-12-17 '검수 요청' 버튼은 안 써서 숨김(코드·검수 화면은 그대로) */}
        </div>
        {reviewMessage && <p className="detailMessage">{reviewMessage}</p>}
        {dbFolderName &&<p className="detailMessage">연결: {dbFolderName}</p>}
        {batchMode === "edit" && <p className="detailMessage">수정 저장 위치: {dbHandle ? `${dbHandle.name} › 카테고리 › ${model || "모델명"} › 수정` : "먼저 상품등록자동저장 폴더를 골라주세요"}</p>}
        {dbStatus && !dbStatus.startsWith("저장폴더 연결 완료") && <p className="note">{dbStatus}</p>}
        <div className="batchModePanel" role="group" aria-label="일괄 생성 용도">
          <button type="button" className={batchMode === "actual" ? "selected" : ""} onClick={() => setBatchMode("actual")}>
            <strong>실제 등록용</strong><span>새 모델 등록 · 판매중지 모델은 기존 행 재사용</span>
          </button>
          <button type="button" className={batchMode === "edit" ? "selected" : ""} onClick={() => setBatchMode("edit")}>
            <strong>상품수정용</strong><span>견적서 없음 · 있는 이미지만 수정 폴더\모델명에 저장</span>
          </button>
          <button type="button" className={batchMode === "practice" ? "selected" : ""} onClick={() => setBatchMode("practice")}>
            <strong>테스트·교육용</strong><span>ZIP만 생성 · 폴더와 제품DB 변경 없음</span>
          </button>
          <button type="button" className={batchMode === "domeggook" ? "selected" : ""} onClick={() => setBatchMode("domeggook")}>
            <strong>도매꾹용</strong><span>제품DB 말고 재고과다 탭에 저장 · 같은 모델SKU는 덮어씀</span>
          </button>
        </div>
        {batchMode === "domeggook" && <p className="detailMessage">도매꾹용: 구글시트 '재고과다' 탭에 옵션(모델SKU)별 1행씩 저장합니다. 같은 모델SKU가 이미 있으면 그 행을 덮어쓰고, 제품DB는 변경하지 않습니다. 도매꾹 판매가: {product.wholesalePrice ?? DEFAULT_WHOLESALE_PRICE} · 도매매 판매가: {product.domemaePrice ?? DEFAULT_DOMEMAE_PRICE}</p>}
        {batchMode === "domeggook" && <DomeggookBulkPanel />}
        {batchMode === "actual" && modelDuplicate && !modelReregisterable && (colorAddReady
          ? <p className="detailMessage">기존 모델입니다. 새 컬러만 제품DB에 추가합니다. 기존 행은 바꾸지 않고, 파일은 새 컬러분만 &apos;{model}_컬러추가_월일&apos; 폴더에 저장합니다.</p>
          : <p className="dangerAlert">기존 모델입니다. 판매중지 상태가 아닌 모델의 일괄 등록은 차단됩니다.</p>)}
        <div className="finalSaveActions">
          <button className="finalSaveAll" type="button" disabled={batchBusy} onClick={batchSave}>
            {batchBusy ? "저장 중..." : batchMode === "practice" ? "테스트 ZIP 생성" : batchMode === "edit" ? "수정 파일 저장" : batchMode === "domeggook" ? "재고과다 탭에 저장" : colorAddReady ? "새 컬러만 저장" : "전체 파일 저장"}
          </button>
          {batchMode === "actual" && dbSupported && (
            <button className="finalSaveAll softSageButton" type="button" disabled={batchBusy} onClick={() => void queueSave()}>저장해 두기 (나중에 한번에)</button>
          )}
        </div>
        {(saveJobs.length > 0 || batchFailures.length > 0) && (
          <div className="dbFileList" role="group" aria-label="저장해 둔 상품">
            <h3>저장해 둔 상품 {saveJobs.length}개</h3>
            <ul>
              {saveJobs.map(job => (
                <li key={job.key}>
                  <b>{job.model}</b> · {job.category} · {new Date(job.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  {job.error && <span className="error"> · 실패: {job.error}</span>}{" "}
                  <button type="button" className="dangerTextButton" disabled={batchBusy} aria-label={`${job.model} 저장해 둔 목록에서 빼기`}
                    onClick={() => { if (window.confirm(`${job.model}을(를) 저장해 둔 목록에서 뺄까요? 임시저장은 남아 있습니다.`)) void deleteSaveJob(job.model).then(refreshSaveJobs); }}>빼기</button>
                </li>
              ))}
            </ul>
            {saveJobs.length > 0 && (
              <div className="finalSaveActions">
                <button className="finalSaveAll softPinkButton" type="button" disabled={batchBusy || autoAllRunning || Boolean(quoteQueueBusy)} onClick={() => void runSaveJobs()}>{batchBusy ? "만드는 중..." : autoAllRunning ? "올리는 중..." : `모두 파일 만들고 쿠팡에 등록 (${saveJobs.length}개)`}</button>
              </div>
            )}
          </div>
        )}
        {draftStatus && (
          <div className="draftStatusRow">
            <p className="detailMessage" role="status" aria-live="polite">{draftStatus}</p>
          </div>
        )}
        {!dbSupported && <p className="saveExplain">모바일에서는 상품DB ZIP이 다운로드됩니다. 다운로드 완료 후 공유 또는 파일 앱에서 Google Drive에 저장하세요.</p>}
        {batchStatus && <p id="batch-status" className={batchStatus.startsWith("오류") ? "error" : "detailMessage"}>{batchStatus}</p>}
        {uploadReady && (
          <div className="dbFileList" role="group" aria-label="쿠팡에 올릴 상품">
            <h3>쿠팡에 못 올린 상품 {uploadReady.models.length}개</h3>
            <p className="detailMessage">{uploadReady.models.join(", ")}</p>
            {uploadReady.excluded.length > 0 && <><p className="error">자동 올리기에서 뺀 상품</p><ul>{uploadReady.excluded.map(line => <li key={line} className="error">{line}</li>)}</ul></>}
            <p className="saveExplain">누르면 &apos;파일 검증하기&apos;까지 진행되고, 검증이 끝나면 실제 등록됩니다.</p>
            <div className="finalSaveActions">
              <button className="finalSaveAll softPinkButton" type="button" disabled={batchBusy || autoAllRunning || Boolean(quoteQueueBusy)} onClick={() => void uploadMade(uploadReady.models, [], uploadReady.excluded)}>{autoAllRunning ? "올리는 중..." : `위 상품 ${uploadReady.models.length}개 다시 올리기`}</button>
              <button type="button" className="softApricotButton" disabled={autoAllRunning} onClick={() => setUploadReady(null)}>지금은 안 올리기</button>
            </div>
          </div>
        )}
        {gatherSkipped && (
          <div className="finalSaveActions">
            <button className="finalSaveAll" type="button" disabled={batchBusy} onClick={() => void connectAndGather()}>
              {batchBusy ? "모으는 중..." : "폴더 연결하고 지금 모으기"}
            </button>
          </div>
        )}
        {pendingDomeMove && (
          <div className="finalSaveActions">
            <button className="finalSaveAll" type="button" disabled={batchBusy} onClick={movePendingDomeOriginals}>
              {batchBusy ? "이동 중..." : `원본 ${pendingDomeMove.scan.items.length}개 이동하기 → 상품등록자동저장\\${pendingDomeMove.dbModel.rel}`}
            </button>
          </div>
        )}
        {similarPick && (
          <div className="dbFileList" role="group" aria-label="이름이 비슷한 원본 폴더">
            <h3>{similarPick.model} 원본으로 옮길 폴더를 체크하세요</h3>
            <p className="saveExplain">이름이 정확히 같지 않은 폴더라 자동으로 옮기지 않았습니다. 이 상품의 원본이 맞는 폴더만 체크하세요. 옮길 곳: 상품등록자동저장\{similarPick.dbModel.rel}\원본 · 같은 이름 파일은 덮어쓰지 않습니다.</p>
            <ul>
              {similarPick.similar.map(item => (
                <li key={item.rel}>
                  <label>
                    <input
                      type="checkbox"
                      checked={similarPick.selected.includes(item.rel)}
                      onChange={event => setSimilarPick(prev => prev && ({ ...prev, selected: event.target.checked ? [...prev.selected, item.rel] : prev.selected.filter(rel => rel !== item.rel) }))}
                    />{" "}
                    전체제품사진\{item.rel} (파일 {item.fileCount}개){item.recorded ? " · 사진선택에서 가져온 폴더" : ""}
                  </label>
                </li>
              ))}
            </ul>
            <div className="finalSaveActions">
              <button className="finalSaveAll" type="button" disabled={batchBusy || !similarPick.selected.length} onClick={moveSimilarPicked}>
                {batchBusy ? "이동 중..." : `체크한 폴더 ${similarPick.selected.length}개 원본 이동하기`}
              </button>
              <button type="button" disabled={batchBusy} onClick={() => { showNextSimilar(); setBatchStatus("원본은 옮기지 않았습니다(이름이 비슷한 폴더 그대로)."); }}>옮기지 않기</button>
            </div>
          </div>
        )}
        {domeMoveLog.length > 0 && (
          <details className="dbFileList" open={domeMoveLog.some(line => line.startsWith("실패"))}><summary>원본 이동 결과 {domeMoveLog.length}건</summary><ul>{domeMoveLog.slice(0, 200).map((line, index) => <li key={index}>{line}</li>)}</ul></details>
        )}
        {dbSupported && (emptyFolders || emptyStatus || emptyLog.length > 0) && (
          <div className="dbFileList" role="group" aria-label="빈 폴더 정리">
            <div className="emptyCleanActions">
              {emptyFolders && emptyFolders.length > 0 && (
                <>
                  <button className="softPinkButton" type="button" disabled={emptyBusy} onClick={() => void deleteEmptyFolders()}>{emptyBusy ? "삭제 중..." : `빈 폴더 ${emptyFolders.length}개 삭제`}</button>
                  <button className="softApricotButton" type="button" disabled={emptyBusy} onClick={() => { setEmptyFolders(null); setEmptyStatus("삭제하지 않았습니다."); }}>지우지 않기</button>
                </>
              )}
            </div>
            {emptyStatus && <p className={emptyStatus.startsWith("오류") ? "error" : "detailMessage"}>{emptyStatus}</p>}
            {emptyFolders && emptyFolders.length > 0 && (
              <details open><summary>지울 빈 폴더 {emptyFolders.length}개(파일 없음)</summary><ul>{emptyFolders.slice(0, 300).map(item => <li key={item.rel}>전체제품사진\{item.rel}</li>)}</ul>{emptyFolders.length > 300 && <p className="saveExplain">…외 {emptyFolders.length - 300}개</p>}</details>
            )}
            {emptyLog.length > 0 && (
              <details open={emptyLog.some(line => line.startsWith("건너뜀"))}><summary>빈 폴더 정리 결과 {emptyLog.length}건</summary><ul>{emptyLog.slice(0, 300).map((line, index) => <li key={index}>{line}</li>)}</ul></details>
            )}
          </div>
        )}
        {dbSavedFiles.length > 0 && (
          <div id="db-saved-files" className="dbFileList"><h3>저장된 파일</h3><ul>{dbSavedFiles.slice(0, 40).map(f => <li key={f}>{f}</li>)}</ul></div>
        )}
        {registrationUploadReady?.model === model && (
          <div id="registration-next-step" className="registrationNextStep" role="status">
            <div>
              <strong>실제 등록파일 준비 완료</strong>
              <span>{model} · {registrationUploadReady.files.length.toLocaleString()}개 파일 · Google 제품DB 반영 완료</span>
              <span>다음은 쿠팡 대량등록에 올리는 단계입니다. 같은 카테고리 모델이 더 있으면 모아서 한 번에 올려도 됩니다.</span>
            </div>
            <div className="registrationNextActions">
              {(() => {
                // 2026-12-17 저장한 모델이 든 묶음이 있으면 아래 '묶음 견적서'와 같은 방식(묶음 전체 자동 입력) 버튼 하나만 보인다. 묶음을 못 찾을 때만 옛 방식.
                const bundle = quoteGroups.find(group => group.modelNames.some(name => name.trim().toLowerCase() === model.trim().toLowerCase()));
                return bundle ? (
                  <button type="button" className="softPinkButton" disabled={Boolean(quoteQueueBusy)} onClick={() => void autoRegisterGroup(bundle)}
                    title="이 모델이 든 묶음 견적서·이미지·라벨을 쿠팡 대량등록에 자동으로 올리고 '파일 검증하기'까지 누릅니다.">
                    {bundle.gender} {bundle.category} 새 상품 {modelCount(notRegistered(bundle.records, registeredModels)).toLocaleString()}모델 쿠팡에 자동 입력
                  </button>
                ) : (
                  <>
                    <button type="button" className="secondaryButton" onClick={() => void copyModelFolderPath()}>폴더 경로 복사</button>
                    <button type="button" className="secondaryButton" onClick={startAutoRegister}>쿠팡에 자동 입력(검증까지)</button>
                    <a href="https://supplier.coupang.com/qvt/registration" target="_blank" rel="noreferrer">Supplier Hub 대량상품등록 열기</a>
                  </>
                );
              })()}
            </div>
            {autoRegisterMessage && <span className="registrationPathMessage">{autoRegisterMessage}</span>}
            {folderPathMessage && <span className="registrationPathMessage">{folderPathMessage}</span>}
          </div>
        )}
        <div id="quote-queue-host" />
      </section>

      {/* 6. 기타파일 생성 */}
      <section className="card full dbSetupCard">
        <h2>6. 기타파일 생성</h2>
        <div className="labelQuickPanel">
          <strong>라벨 정보</strong>
          <p>현재 상품 정보를 기본값으로 사용합니다. 바꿔야 하는 항목만 수정하세요.</p>
          <div className="labelQuickFields">
            <Field label="모델명"><input value={model} placeholder="번호를 넣으면 자동" readOnly={modelLocked} onChange={e => updateModel(e.target.value)} /></Field>
            <Field label="제조연월"><input value={labelManufactureYearMonth} onChange={e => setLabelManufactureYearMonth(e.target.value)} placeholder="2026.09" /></Field>
            <Field label="제조자명"><input value={labelManufacturerName} onChange={e => setLabelManufacturerName(e.target.value)} /></Field>
            <Field label="수입자명"><input value={labelImporterName} onChange={e => setLabelImporterName(e.target.value)} /></Field>
          </div>
          <span>{dbHandle ? "라벨만 실행하면 연결된 상품등록자동저장/라벨 폴더에 JPG로 저장됩니다." : "저장 폴더가 연결되지 않은 환경에서는 JPG로 다운로드됩니다."}</span>
        </div>
        <details>
        <summary className="saveExplain" style={{ cursor: "pointer", margin: "8px 0" }}>견적서·라벨 개별 파일 받기 (전체 파일 저장이 이미 만들어 두는 파일이라 필요할 때만)</summary>
        <div className="individualDownloadGrid">
          <button className="secondaryButton" type="button" disabled={Boolean(exportLoading)} onClick={() => { setExportArea("etc"); void downloadQuote(); }}>
            {exportLoading === "quote" ? "견적서 생성 중..." : "견적서만 다운로드"}
          </button>
          <button className="secondaryButton" type="button" disabled={Boolean(exportLoading)} onClick={() => { setExportArea("etc"); void downloadLabel(); }}>
            {exportLoading === "label" ? "라벨 생성 중..." : dbHandle ? "라벨만 저장" : "라벨만 다운로드"}
          </button>
        </div>
        </details>
        {exportArea === "etc" && exportMessage && <p className={exportMessage.startsWith("오류") ? "error" : "detailMessage"}>{exportMessage}</p>}
        <div className="labelQuickPanel" ref={thumbOnlyPanelRef}>
          <strong>썸네일·라벨 저장</strong>
          <p>캡처한 이미지를 이 영역에서 Ctrl+V로 붙여넣으세요. 4번 썸네일 칸처럼 끌어서 위치 이동 · 확대/축소 · 밝기 · 선명도를 조절하고, 입력한 SKU ID가 파일 이름이 됩니다. 라벨은 모델명을 입력해 필요할 때 함께 받으세요(제조연월·제조자명·수입자명은 위 라벨 정보 값). 파일은 상품등록자동저장\카테고리\모델명\수정 폴더에 저장됩니다.</p>
          <div className="thumbOnlyFolderRow"><span>저장 위치: {dbHandle ? `${dbHandle.name} › 카테고리 › 모델명 › 수정` : "아직 고르지 않음"}</span><button className="softBeigeButton" type="button" disabled={Boolean(exportLoading)} onClick={() => void openEditFolder()}>폴더 바로가기</button><button className="softApricotButton" type="button" disabled={Boolean(exportLoading)} onClick={() => { setExportArea("thumb"); void pickEditFolder(); }}>{dbHandle ? "저장 폴더 바꾸기" : "저장 폴더 고르기"}</button></div>
          <div className="thumbOnlyRow">
            <ImageSlot
              slotKey="thumbOnly"
              title="썸네일"
              subtitle={thumbOnlySku.trim() ? `${thumbOnlySku.trim()}.jpg` : "SKU ID.jpg"}
              filename=""
              value={thumbOnlySlot}
              onChange={setThumbOnlySlot}
              onExpand={setLightbox}
              coverSquare
              pickOnClick={false}
            />
            <div className="thumbOnlyActions">
              <div className="thumbOnlyInputRow">
                <Field label="SKU ID">
                  <input value={thumbOnlySku} inputMode="numeric" placeholder="예: 38921609"
                    onChange={e => {
                      // 앞 SKU ID로 자동 입력된 모델명이 남아 다른 상품의 라벨이 나가지 않게, SKU ID를 고치면 자동 입력분은 바로 비운다.
                      if (thumbOnlyModelAuto.current) { thumbOnlyModelAuto.current = false; setThumbOnlyModel(""); }
                      setThumbOnlySku(e.target.value.replace(/\D/g, ""));
                    }}
                    onKeyDown={e => { if (e.key === "Enter") void downloadThumbnailOnly(); }} />
                </Field>
                <button className="softSageButton" type="button" disabled={Boolean(exportLoading)} onClick={() => void downloadThumbnailOnly()}>
                  {exportLoading === "thumb" ? "썸네일 저장 중..." : "썸네일 저장"}
                </button>
              </div>
              <div className="thumbOnlyInputRow">
                <Field label="모델명">
                  <input value={thumbOnlyModel} placeholder="예: we011623"
                    onChange={e => { thumbOnlyModelAuto.current = false; setThumbOnlyModel(e.target.value); }}
                    onKeyDown={e => { if (e.key === "Enter") void downloadThumbnailLabel(); }} />
                </Field>
                <button className="softBeigeButton" type="button" disabled={Boolean(exportLoading)} onClick={() => void downloadThumbnailLabel()}>
                  {exportLoading === "thumbLabel" ? "라벨 저장 중..." : "라벨 저장"}
                </button>
              </div>
              {thumbOnlyHint && <p className={thumbOnlyHint.includes("실패") || thumbOnlyHint.includes("찾지 못") || thumbOnlyHint.includes("비어") ? "error" : "note"}>{thumbOnlyHint}</p>}
              {exportArea === "thumb" && exportMessage && <p className={exportMessage.startsWith("오류") ? "error" : "detailMessage"}>{exportMessage}</p>}
              {(() => {
                // 쿠팡 등록 화면에 붙여넣을 "수입자명(제조자명)" — 위 라벨 정보 값으로 만든다(2026-10-19).
                const makerText = `${labelImporterName.trim()}(${labelManufacturerName.trim()})`;
                return (
                  <div className="thumbOnlyInputRow thumbOnlyCopyRow">
                    <input readOnly value={makerText} onFocus={e => e.currentTarget.select()} aria-label="수입자명(제조자명)" />
                    <button className="softApricotButton" type="button" onClick={() => {
                      setExportArea("thumb");
                      void navigator.clipboard.writeText(makerText)
                        .then(() => setExportMessage(`복사 완료 · ${makerText}`))
                        .catch(() => setExportMessage("오류: 복사하지 못했습니다. 칸을 눌러 Ctrl+C로 복사해주세요."));
                    }}>복사</button>
                  </div>
                );
              })()}
              <button className="softInkButton thumbOnlyBoth" type="button" disabled={Boolean(exportLoading)} onClick={() => void downloadThumbnailAndLabel()}>
                {exportLoading === "thumbBoth" ? "썸네일·라벨 저장 중..." : "썸네일 + 라벨 동시 저장"}
              </button>
            </div>
          </div>
        </div>
        {quoteQueueHost && createPortal(<div className="quoteQueuePanel">
          <div className="quoteQueueHeader">
            <div><h3>카테고리별 묶음 견적서</h3><p>등록할 때 자동 누적되며 같은 성별·카테고리끼리 최대 1,000 SKU행으로 나뉩니다.</p></div>
            <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
              <button type="button" className="softSageButton" disabled={Boolean(quoteQueueBusy)} onClick={() => void loadQuoteQueue()} style={{ flexShrink: 0, minWidth: "160px", padding: "12px 22px", whiteSpace: "nowrap", fontSize: "16px" }}>
                {quoteQueueBusy === "목록" ? "불러오는 중..." : "대기목록 불러오기"}
              </button>
              {quoteGroups.length > 0 && (
                <button type="button" className="softSageButton" disabled={Boolean(quoteQueueBusy) || autoAllRunning} onClick={() => void autoRegisterAll()} style={{ flexShrink: 0, minWidth: "160px", padding: "12px 22px", whiteSpace: "nowrap", fontSize: "16px" }}>
                  {autoAllRunning ? "올리는 중..." : "모두 쿠팡에 올리기"}
                </button>
              )}
              {quoteGroups.length > 0 && (
                <button type="button" className="softPinkButton" disabled={Boolean(quoteQueueBusy)} onClick={() => void clearAllQuoteGroups()} style={{ flexShrink: 0, minWidth: "160px", padding: "12px 22px", whiteSpace: "nowrap", fontSize: "16px" }}>
                  {quoteQueueBusy === "전체삭제" ? "삭제 중..." : "목록 전체 삭제"}
                </button>
              )}
              <a href="https://supplier.coupang.com/qvt/registration" target="_blank" rel="noopener noreferrer" className="softBeigeButton" title="쿠팡 대량상품등록 화면을 새 탭으로 엽니다." style={{ flexShrink: 0, minWidth: "160px", padding: "12px 22px", whiteSpace: "nowrap", fontSize: "16px", fontWeight: 800, textDecoration: "none", boxSizing: "border-box", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                대략상품등록
              </a>
            </div>
          </div>
          {exportArea === "quote" && exportMessage && <p className={exportMessage.startsWith("오류") ? "error" : "detailMessage"}>{exportMessage}</p>}
          <div className="quoteGroupList">
            {quoteGroups.map(group => (
              <div className="quoteGroupItem" key={group.key}>
                <div>
                  <strong>{group.gender} · {group.category}</strong>
                  <span>{group.models.toLocaleString()}모델 · {group.skuCount.toLocaleString()} SKU행{modelCount(notRegistered(group.records, registeredModels)) < group.models && ` · 올릴 것 ${modelCount(notRegistered(group.records, registeredModels)).toLocaleString()}모델`}</span>
                  <span className="quoteModelNames quoteModelHead">
                    포함 모델 {group.modelNames.length.toLocaleString()}개
                    {group.modelNames.length > 6 && (
                      <button type="button" className="quoteChipsToggle" onClick={() => setQuoteExpanded(current => ({ ...current, [group.key]: !current[group.key] }))}>
                        {quoteExpanded[group.key] ? "접기" : "전체 펼치기"}
                      </button>
                    )}
                  </span>
                  <span className={`quoteModelChips${quoteExpanded[group.key] ? "" : " quoteModelChipsLimited"}`}>
                    {group.modelNames.map(modelName => {
                      const record = group.records.find(item => item.model === modelName);
                      const title = String(record?.payload?.title || "").trim();
                      const thumb = getWmsDisplayImageUrl(quoteThumbs[modelName.trim().toLowerCase()] || "") || quoteSnapThumbs[modelName.trim().toLowerCase()] || "";
                      return (
                      <span className={"quoteModelChip" + (modelName.trim().toLowerCase() in registeredModels ? " quoteModelChipDone" : "")} key={modelName} title={modelName.trim().toLowerCase() in registeredModels ? "쿠팡에 올린 모델(등록됨)" : undefined}>
                        {thumb
                          ? <button type="button" className="quoteChipThumbButton" title="누르면 사진을 크게 봅니다" aria-label={`${modelName} 사진 크게 보기`}
                              onClick={() => { setLightboxList([]); setLightboxInfo(""); setLightboxCaption(`${modelName}${title ? ` · ${title}` : ""}`); setLightbox(thumb); }}>
                              <img className="quoteModelThumb" src={thumb} alt="" loading="lazy" />
                            </button>
                          : <span className="quoteModelThumb quoteModelThumbEmpty" aria-hidden="true">사진 없음</span>}
                        <button type="button" className="quoteChipTextButton" title={`${modelName}${title ? ` · ${title}` : ""}\n누르면 전체 파일 저장 당시 화면을 불러옵니다.`}
                          onClick={() => void openQuoteSnapshot(modelName)}>
                          <b>{modelName}{modelName.trim().toLowerCase() in registeredModels ? " ✓등록됨" : ""}</b>{title && <em>{title}</em>}
                        </button>
                        <span className="quoteChipSide">
                        {quotePrevModels.includes(modelName.trim().toLowerCase()) && (
                          <button type="button" className="quoteChipPrev" title="덮어쓰기 직전(이전) 저장 화면 열기" aria-label={`${modelName} 이전 저장 화면 열기`}
                            onClick={() => void openQuoteSnapshot(modelName, true)}>이전</button>
                        )}
                        <button
                          type="button"
                          className="quoteChipDelete"
                          aria-label={`${modelName} 대기목록에서 삭제`}
                          title="이 모델만 대기목록에서 삭제"
                          disabled={Boolean(quoteQueueBusy)}
                          onClick={() => void deleteQuoteModel(modelName)}
                        >×</button>
                        </span>
                      </span>
                      );
                    })}
                  </span>
                </div>
                <div className="quoteGroupActions">
                  <button type="button" disabled={Boolean(quoteQueueBusy)} onClick={() => void downloadQuoteGroup(group)}>묶음 견적서 다운로드</button>
                  <button type="button" className="secondaryButton" disabled={Boolean(quoteQueueBusy) || autoAllRunning} title="쿠팡 대량등록에 견적서·이미지·라벨을 자동으로 올리고 '파일 검증하기'까지 누릅니다." onClick={() => void autoRegisterGroup(group)}>쿠팡에 자동 입력</button>
                  <button type="button" className="secondaryButton" onClick={() => void openQuoteCategoryFolder(group)}>폴더 바로가기</button>
                  <button type="button" className="dangerTextButton" disabled={Boolean(quoteQueueBusy)} onClick={() => void clearQuoteGroup(group)}>목록 비우기</button>
                </div>
              </div>
            ))}
          </div>
        </div>, quoteQueueHost)}
      </section>

      {/* 2026-10-21: '9. 등록 진행상황(WIMS 상품등록상태)'은 입고센터 '최신정보 업데이트' 5번으로 옮겨 여기서는 뺐다. */}

      {lightbox && (
        <div className="lightbox" onClick={closeLightbox}>
          {/* 2026-11-11: 화살표를 화면 끝이 아니라 사진 바로 옆에 둔다(사진·화살표를 한 묶음으로). */}
          <div className="lightboxStage">
            {lightboxIndex >= 0 && lightboxList.length > 1 && (
              <button type="button" className="lightboxArrow lightboxPrev" aria-label="이전 사진" onClick={e => { e.stopPropagation(); lightboxStep(-1); }}>‹</button>
            )}
            <img loading="lazy" decoding="async" src={lightbox} alt="확대" onClick={e => e.stopPropagation()}
              onLoad={e => {
                const image = e.currentTarget;
                setLightboxInfo(`${image.naturalWidth}×${image.naturalHeight}${lightbox.startsWith("data:") ? ` · ${formatBytes(dataUrlBytes(lightbox))}` : ""}`);
              }} />
            {lightboxIndex >= 0 && lightboxList.length > 1 && (
              <button type="button" className="lightboxArrow lightboxNext" aria-label="다음 사진" onClick={e => { e.stopPropagation(); lightboxStep(1); }}>›</button>
            )}
          </div>
          {(lightboxInfo || lightboxIndex >= 0) && <span className="lightboxInfo">{lightboxIndex >= 0 && lightboxList.length > 1 ? `${lightboxIndex + 1} / ${lightboxList.length}` : ""}{lightboxInfo && lightboxIndex >= 0 && lightboxList.length > 1 ? " · " : ""}{lightboxInfo ? `원본 ${lightboxInfo}` : ""}</span>}
          {lightboxCaption && <span className="lightboxInfo">{lightboxCaption}</span>}
          {lightboxCopyMessage && <span className="lightboxInfo" role="status">{lightboxCopyMessage}</span>}
        </div>
      )}

      {/* 2026-11-11 자주 쓰는 저장 메뉴: 스크롤 위치와 상관없이 화면에 따라다닌다(7번 칸의 같은 버튼과 같은 동작). */}
      <nav className={"floatingSaveBar" + (saveBarLeft !== null ? " floatingSaveBarBeside" : "")} style={saveBarLeft !== null ? { left: saveBarLeft } : undefined} aria-label="자주 쓰는 저장 메뉴">
        <button type="button" className="softBeigeButton" onClick={() => router.push("/wms/work-center")} title="작업센터 홈으로 갑니다">🏠 홈</button>
        <button type="button" className="softBeigeButton" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} title="화면 맨 위로 부드럽게 올라갑니다">▲ 맨 위로</button>
        <button type="button" className="softBeigeButton" onClick={openPhotoSelectInNewTab} title="새 탭에서 제품사진선택 화면을 엽니다">제품사진선택</button>
        <button type="button" className="softSageButton" disabled={draftSaving} onClick={() => void saveDraft()}>
          {draftSaving ? "저장 중..." : "임시저장"}
        </button>
        <button type="button" className="softApricotButton" onClick={openDraftsAndScroll} title="임시저장 목록을 열고 그 위치로 이동합니다">임시저장 불러오기</button>
        {batchMode === "actual" && dbSupported && <button type="button" className="softSageButton" disabled={batchBusy} onClick={() => void queueSave()} title="시트·파일 저장은 미루고 보관합니다">저장해 두기</button>}
        <button type="button" className="softPinkButton" disabled={batchBusy} onClick={() => void saveAllAndGo()}>
          {batchBusy ? "저장 중..." : batchMode === "practice" ? "테스트 ZIP" : batchMode === "edit" ? "수정 파일 저장" : batchMode === "domeggook" ? "재고과다 탭에 저장" : colorAddReady ? "새 컬러만 저장" : "전체 파일 저장"}
        </button>
        <button type="button" className="softApricotButton" data-problem-report-ui="" onClick={openProblemReport} title="지금 화면과 최근 오류를 신고함에 저장합니다">🚨 문제 신고</button>
      </nav>
      <div className="floatingSaveSpacer" aria-hidden="true" />
    </main>
  );
}

function Field({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return <label className={className ? `field ${className}` : "field"}><span>{label}</span>{children}</label>;
}

function Result({ label, value, status, alert }: { label: string; value: string; status?: boolean; alert?: boolean }) {
  return (
    <div className="result">
      <span>{label}</span>
      <strong className={alert ? "dangerAlert" : status === undefined ? "" : status ? "good" : "warn"}>{value}</strong>
    </div>
  );
}

// 모델SKU가 이미 등록돼 있는지(옛 표기 S·SS·SG는 SI·GO와 같은 옵션으로 본다). Apps Script의 legacySkuKey_와 같은 규칙.
function modelSkuExists(sku: string, model: string, existing: string[]) {
  const key = sku.trim().toUpperCase();
  const legacy = legacyModelSkuKey(key, model);
  // 2026-12-11: 새 SKU는 사이즈가 하나면 숫자 꼬리를 안 붙이므로(wb011425SI), 예전에 붙여 만든 기존 SKU(wb011425SI1621)도 같은 옵션으로 본다.
  const sizeTailed = /[A-Z]$/.test(key) && /^[A-Z0-9]+$/.test(key) ? new RegExp(`^${key}\\d+$`) : null;
  return existing.some(item => item === key || legacyModelSkuKey(item, model) === legacy || Boolean(sizeTailed?.test(item)));
}

// Google DB(Apps Script)는 가끔 일시적으로 404·지연을 내므로 한 번 더 시도한 뒤 실패로 본다.
async function checkModelInGoogleDb(model: string): Promise<{ duplicate: boolean; reregisterable: boolean; message: string; existingSkus: string[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`/api/google-sheet?model=${encodeURIComponent(model)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "중복확인 실패");
      return {
        existingSkus: Array.isArray(data.existingSkus) ? data.existingSkus.map((sku: unknown) => String(sku).toUpperCase()) : [],
        duplicate: Boolean(data.duplicate),
        reregisterable: Boolean(data.reregisterable),
        message: data.reregisterable ? (data.reason || "기존 행 재등록 가능") : data.duplicate ? (data.reason || "중복번호") : data.configured === false ? "Google DB 연결 후 중복확인" : "사용 가능한 모델명",
      };
    } catch (error) {
      if (attempt < 1) {
        await new Promise(resolve => window.setTimeout(resolve, 1500));
        continue;
      }
      // Apps Script 오류 본문(HTML)은 길어서 첫 구간만 보여준다.
      const detail = error instanceof Error ? error.message.split(" · ")[0].trim() : "";
      return { duplicate: false, reregisterable: false, existingSkus: [], message: detail && detail !== "중복확인 실패" ? `중복확인 실패 · ${detail}` : "중복확인 실패" };
    }
  }
}

// 2026-11-10 사진 목록은 수천 px 원본을 그대로 띄우면 화면을 내리거나 끌 때 느려진다 → 작은 미리보기만 보여준다(원본은 그대로 보관).
// 2026-11-11 목록 사진을 누르면 원본을 크게 보고, 사진마다 픽셀·용량을 보여준다(미리보기는 480px·품질 0.88로 올림).
type PoolThumbInfo = { thumb: string; w: number; h: number };
const poolThumbCache = new Map<string, PoolThumbInfo>();
const poolThumbKey = (src: string) => `${src.length}:${src.slice(32, 96)}:${src.slice(-64)}`;
function dataUrlBytes(src: string) {
  const comma = src.indexOf(",");
  return Math.round((comma >= 0 ? src.length - comma - 1 : src.length) * 3 / 4);
}
function formatBytes(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;
}
// 2026-12-18 1번 제품사진 카드: 사진이 없으면 클릭·끌어놓기·Ctrl+V 입력칸, 있으면 한 번 클릭한 뒤 휠로 확대·축소하고 끌어서 옮긴다(5번 칸과 같은 방식).
function AnalysisPhotoCard({ photo, dragging, onFiles, onCrop }: {
  photo: ProductPhoto | null; dragging: boolean; onFiles: (files: FileList) => void;
  onCrop: (crop: PhotoView) => void;
}) {
  const [active, setActive] = useState(false);
  const [view, setView] = useState<PhotoView>(photo?.crop || { zoom: 1, x: 0, y: 0 });
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const onCropRef = useRef(onCrop);
  onCropRef.current = onCrop;
  const dragRef = useRef<{ px: number; py: number; vx: number; vy: number; moved: boolean } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const photoId = photo?.id || "";

  // 사진이 바뀌면 그 사진의 보기로 돌아간다.
  useEffect(() => {
    setView(photo?.crop || { zoom: 1, x: 0, y: 0 });
    setSize(null);
    setActive(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoId]);

  const apply = (next: PhotoView) => {
    const dims = sizeRef.current;
    const v = dims ? clampPhotoView(next, dims.w, dims.h) : { ...next, zoom: Math.max(1, Math.min(8, next.zoom)) };
    viewRef.current = v;
    setView(v);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => onCropRef.current(viewRef.current), 250);
  };

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!activeRef.current) return;
      event.preventDefault();
      const v = viewRef.current;
      apply({ ...v, zoom: v.zoom * (event.deltaY < 0 ? 1.06 : 1 / 1.06) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoId]);

  // 카드 바깥을 누르면 휠 확대·축소를 끈다.
  useEffect(() => {
    if (!active) return;
    const onOutside = (event: PointerEvent) => {
      if (frameRef.current && !frameRef.current.contains(event.target as Node)) setActive(false);
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [active]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const fileInput = (
    <input ref={fileRef} type="file" accept="image/jpeg,image/jpg,image/png,.jpg,.jpeg,.png" hidden
      onChange={e => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = ""; }} />
  );

  if (!photo) {
    return (
      <div className={"photoCard primary analysisPhotoEmpty" + (dragging ? " dragging" : "")}
        role="button" tabIndex={0}
        onClick={() => fileRef.current?.click()}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}>
        {fileInput}
        <strong>클릭 · 드래그앤드롭 · Ctrl+V 붙여넣기</strong>
        <span>제품이 가장 잘 나온 사진 한 장으로 분석합니다</span>
      </div>
    );
  }

  return (
    <div className={"photoCard primary" + (dragging ? " dragging" : "")}>
      <span className="badgePrimary">AI분석</span>
      <div ref={frameRef} className={"analysisPhotoFrame" + (active ? " active" : "")}
        title={active ? "휠: 확대·축소 / 끌기: 위치 이동" : "클릭하면 휠로 확대·축소할 수 있습니다"}
        onPointerDown={event => {
          if (event.button !== 0) return;
          setActive(true);
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { px: event.clientX, py: event.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false };
        }}
        onPointerMove={event => {
          const start = dragRef.current;
          if (!start) return;
          const side = event.currentTarget.getBoundingClientRect().width || 1;
          const dx = event.clientX - start.px, dy = event.clientY - start.py;
          if (!start.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          start.moved = true;
          apply({ ...viewRef.current, x: start.vx + dx / side, y: start.vy + dy / side });
        }}
        onPointerUp={() => { dragRef.current = null; }}
        onPointerCancel={() => { dragRef.current = null; }}>
        <img loading="lazy" decoding="async" src={photo.dataUrl} alt={photo.name} draggable={false}
          style={{ transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.zoom})` }}
          onLoad={e => {
            const dims = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight };
            sizeRef.current = dims;
            setSize(dims);
          }} />
        {active && <span className="analysisPhotoHint">휠로 확대·축소</span>}
      </div>
    </div>
  );
}

function PoolThumb({ src, alt, onOpen }: { src: string; alt: string; onOpen?: () => void }) {
  const [info, setInfo] = useState<PoolThumbInfo | null>(() => poolThumbCache.get(poolThumbKey(src)) || null);
  useEffect(() => {
    const key = poolThumbKey(src);
    const cached = poolThumbCache.get(key);
    if (cached) { setInfo(cached); return; }
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      const longSide = Math.max(img.naturalWidth, img.naturalHeight);
      let result = src;
      if (longSide > 480) {
        const ratio = 480 / longSide;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(makePreviewSource(img, 1280), 0, 0, canvas.width, canvas.height);
          result = canvas.toDataURL("image/jpeg", 0.88);
        }
      }
      const next = { thumb: result, w: img.naturalWidth, h: img.naturalHeight };
      if (poolThumbCache.size > 120) poolThumbCache.delete(poolThumbCache.keys().next().value as string);
      poolThumbCache.set(key, next);
      setInfo(next);
    };
    img.src = src;
    return () => { alive = false; };
  }, [src]);
  // 결과 이미지는 1000×1000이라, 긴 변이 1000px보다 작은 원본은 늘려 쓰게 되어 흐려진다.
  const low = info ? Math.max(info.w, info.h) < 1000 : false;
  return (
    <>
      <img loading="lazy" decoding="async" src={info?.thumb || undefined} alt={alt} className={onOpen ? "poolThumbImg" : undefined} onClick={onOpen}
        title={onOpen ? "누르면 원본을 크게 봅니다." : undefined} />
      {info && <small className={low ? "poolInfo poolInfoLow" : "poolInfo"} title={low ? "원본이 1000px보다 작아 1000×1000 결과로 늘려 쓰면 흐려집니다." : undefined}>
        {info.w}×{info.h} · {formatBytes(dataUrlBytes(src))}{low ? " · 화질 낮음" : ""}
      </small>}
    </>
  );
}

// 2026-11-17 보정 전/후 나란히 크게 보기: 휠로 확대·끌어서 이동하면 두 사진이 같은 위치로 함께 움직인다.
function SlotCompareModal({ before, after, title, beforeLabel, afterLabel, onClose }: { before: string; after: string; title: string; beforeLabel?: string; afterLabel?: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 }); // 사진 한 변 대비 비율
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ px: number; py: number; size: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const downInsideRef = useRef(false);
  const movedRef = useRef(false);
  const afterRef = useRef(after);
  afterRef.current = after;

  const apply = (nextZoom: number, nextPan: { x: number; y: number }) => {
    const z = Math.max(1, Math.min(8, nextZoom));
    const limit = (z - 1) / 2;
    const p = { x: Math.max(-limit, Math.min(limit, nextPan.x)), y: Math.max(-limit, Math.min(limit, nextPan.y)) };
    zoomRef.current = z;
    panRef.current = z === 1 ? { x: 0, y: 0 } : p;
    setZoom(z);
    setPan(panRef.current);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
      else if (isCopyKey(event)) { event.preventDefault(); void copyImageToClipboard(afterRef.current); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // 휠은 화면 뒤쪽이 같이 내려가지 않게 막고 확대·축소에만 쓴다.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      apply(zoomRef.current * (event.deltaY < 0 ? 1.15 : 1 / 1.15), panRef.current);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const transform = `translate(${pan.x * 100}%, ${pan.y * 100}%) scale(${zoom})`;
  const box = (label: string, src: string) => (
    <div className="slotCompareCol">
      <span className="slotCompareLabel">{label}</span>
      <div className="slotCompareBox"><img loading="lazy" decoding="async" src={src} alt={label} draggable={false} style={{ transform }} /></div>
    </div>
  );

  return (
    <div ref={rootRef} className="slotCompare"
      // 2026-12-24 사진·버튼 바깥(어두운 곳, 두 사진 사이·위아래 여백)을 누르면 닫는다. 사진 위에서 누르고 끌다 바깥에서 놓은 경우는 닫지 않는다.
      onPointerDownCapture={event => { downInsideRef.current = Boolean((event.target as HTMLElement).closest(".slotCompareBox, button, .slotCompareLabel")); movedRef.current = false; }}
      onClick={event => {
        if (downInsideRef.current || movedRef.current) return;
        if ((event.target as HTMLElement).closest(".slotCompareBox, button, .slotCompareLabel")) return;
        onClose();
      }}>
      <div className="slotCompareTitle">{title} · 보정 전/후 비교</div>
      <div className="slotCompareStage"
        onPointerDown={event => {
          if (zoomRef.current <= 1) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { px: event.clientX, py: event.clientY, size: event.currentTarget.querySelector(".slotCompareBox")?.getBoundingClientRect().width || 1 };
        }}
        onPointerMove={event => {
          const start = dragRef.current;
          if (!start) return;
          const p = panRef.current;
          if (Math.abs(event.clientX - start.px) + Math.abs(event.clientY - start.py) > 0) movedRef.current = true;
          dragRef.current = { ...start, px: event.clientX, py: event.clientY };
          apply(zoomRef.current, { x: p.x + (event.clientX - start.px) / start.size, y: p.y + (event.clientY - start.py) / start.size });
        }}
        onPointerUp={() => { dragRef.current = null; }}
        onPointerCancel={() => { dragRef.current = null; }}
        onDoubleClick={() => apply(1, { x: 0, y: 0 })}>
        {box(beforeLabel || "보정 전 (잡티 지우기·확대·밝기·선명도·각도 적용 전)", before)}
        {box(afterLabel || "보정 후 (지금 보정한 결과)", after)}
      </div>
      <div className="slotCompareFoot">
        <span>{zoom === 1 ? "마우스 휠로 확대하면 두 사진이 같이 커집니다" : `${zoom.toFixed(1)}배 · 끌어서 이동 · 더블클릭하면 처음 크기`}</span>
        <button type="button" className="softApricotButton" disabled={zoom === 1} onClick={() => apply(1, { x: 0, y: 0 })}>처음 크기</button>
        <button type="button" className="softBeigeButton" onClick={onClose}>닫기 (ESC)</button>
      </div>
    </div>
  );
}

// 2026-12-24 잡티 지우기 큰 화면: 켜면 사진이 큰 화면으로 열리고, 지울 크기와 똑같은 동그라미 브러시로 칠한다.
// 큰 화면은 카드와 같은 확대·위치·밝기·각도로 그리고, 칠한 자리는 같은 좌표식(canvasToSource)으로 원본 사진 위치로 바꾼다.
const ERASE_SIZE = 1200;
function SlotEraseModal({ img, beforeSrc, baseView, title, busy, undoCount, onStroke, onUndo, onClose }: {
  img: HTMLImageElement | null;
  beforeSrc: string;
  baseView: SquareCrop;
  title: string;
  busy: boolean;
  undoCount: number;
  onStroke: (stroke: BlemishStroke) => Promise<boolean>;
  onUndo: () => void;
  onClose: () => void;
}) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<SquareCrop>({ ...baseView });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [brush, setBrush] = useState(8); // 큰 화면 그림(1200px) 기준 반지름
  const brushRef = useRef(8);
  brushRef.current = brush;
  const [paint, setPaint] = useState<BlemishStroke | null>(null);
  const strokeRef = useRef<BlemishStroke | null>(null);
  const panRef = useRef<{ px: number; py: number } | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const imgRef = useRef(img);
  imgRef.current = img;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [cursorOn, setCursorOn] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const spaceRef = useRef(false);

  const changeView = (next: SquareCrop) => {
    const clamped = { ...next, zoom: Math.max(0.3, Math.min(40, next.zoom)), x: Math.max(-40, Math.min(40, next.x)), y: Math.max(-40, Math.min(40, next.y)) };
    viewRef.current = clamped;
    setView(clamped);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
      if (event.code === "Space" && !(event.target instanceof HTMLInputElement)) { event.preventDefault(); spaceRef.current = event.type === "keydown"; setSpaceDown(event.type === "keydown"); }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("keyup", onKey); };
  }, []);

  // '누르고 있는 동안 지우기 전 보기': 큰 화면을 연 때의 사진을 같은 확대·위치로 잠깐 보여 준다.
  const [beforeImg, setBeforeImg] = useState<HTMLImageElement | null>(null);
  const [showBefore, setShowBefore] = useState(false);
  const showBeforeRef = useRef(false);
  useEffect(() => {
    let alive = true;
    const im = new Image();
    im.onload = () => { if (alive) setBeforeImg(im); };
    im.src = beforeSrc;
    return () => { alive = false; };
  }, [beforeSrc]);

  // 그림 그리기(확대·위치·밝기·각도가 바뀔 때만)
  useEffect(() => {
    const canvas = baseRef.current;
    const shown = showBefore && beforeImg ? beforeImg : img;
    if (!canvas || !shown) return;
    const frame = requestAnimationFrame(() => drawSquareCrop(canvas, shown, view, ERASE_SIZE, { width: shown.naturalWidth, height: shown.naturalHeight }));
    return () => cancelAnimationFrame(frame);
  }, [img, view, showBefore, beforeImg]);

  // 칠한 곳을 붉게(화면 전용)
  useEffect(() => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    canvas.width = ERASE_SIZE;
    canvas.height = ERASE_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx || !img || !paint) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const radius = paint.radiusFrac * w * Math.min(ERASE_SIZE / w, ERASE_SIZE / h) * view.zoom;
    ctx.fillStyle = "rgba(220,40,70,0.45)";
    for (const p of paint.points) {
      const c = sourceToCanvas(view, w, h, ERASE_SIZE, p.fx, p.fy);
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [paint, view, img]);

  // 사진이 새로 바뀌면(지우기·되돌리기 끝) 붉은 칠은 지운다.
  useEffect(() => { setPaint(null); }, [img]);

  const cssScale = () => (stageRef.current?.getBoundingClientRect().width || ERASE_SIZE) / ERASE_SIZE;
  const toCanvas = (event: { clientX: number; clientY: number }) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return { cx: ((event.clientX - rect.left) / (rect.width || 1)) * ERASE_SIZE, cy: ((event.clientY - rect.top) / (rect.height || 1)) * ERASE_SIZE };
  };
  const moveCursor = (event: { clientX: number; clientY: number }) => {
    const el = cursorRef.current;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!el || !rect) return;
    const d = Math.max(2, brushRef.current * 2 * cssScale());
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.left = `${event.clientX - rect.left}px`;
    el.style.top = `${event.clientY - rect.top}px`;
  };
  const pointToSource = (event: { clientX: number; clientY: number }) => {
    const im = imgRef.current;
    if (!im) return null;
    const { cx, cy } = toCanvas(event);
    return canvasToSource(viewRef.current, im.naturalWidth, im.naturalHeight, ERASE_SIZE, cx, cy);
  };

  // 휠 확대: 마우스가 가리키는 자리를 기준으로 커진다. 칠하는 중에는 막는다.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (strokeRef.current) return;
      const v = viewRef.current;
      const nz = Math.max(0.3, Math.min(40, v.zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
      const ratio = nz / v.zoom;
      const rect = el.getBoundingClientRect();
      const cx = ((event.clientX - rect.left) / (rect.width || 1)) * ERASE_SIZE - ERASE_SIZE / 2;
      const cy = ((event.clientY - rect.top) / (rect.height || 1)) * ERASE_SIZE - ERASE_SIZE / 2;
      changeView({ ...v, zoom: nz, x: (cx - (cx - v.x * ERASE_SIZE) * ratio) / ERASE_SIZE, y: (cy - (cy - v.y * ERASE_SIZE) * ratio) / ERASE_SIZE });
      moveCursor(event);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishStroke = async () => {
    const stroke = strokeRef.current;
    strokeRef.current = null;
    if (!stroke) return;
    const changed = await onStroke(stroke);
    if (!changed) setPaint(null);
  };

  return (
    <div className="slotErase" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="slotEraseTitle">{title} · 잡티 지우기</div>
      <div
        ref={stageRef}
        className={"slotEraseStage" + (spaceDown ? " slotEraseMove" : "")}
        onContextMenu={event => event.preventDefault()}
        onPointerEnter={() => setCursorOn(true)}
        onPointerLeave={() => setCursorOn(false)}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          moveCursor(event);
          if (event.button === 1 || event.button === 2 || spaceRef.current) {
            panRef.current = { px: event.clientX, py: event.clientY };
            return;
          }
          if (event.button !== 0 || busyRef.current || showBeforeRef.current || !imgRef.current) return;
          const p = pointToSource(event);
          const im = imgRef.current;
          const stroke: BlemishStroke = { points: p ? [p] : [], radiusFrac: brushToSourceFrac(viewRef.current, im.naturalWidth, im.naturalHeight, ERASE_SIZE, brushRef.current) };
          strokeRef.current = stroke;
          setPaint({ ...stroke, points: [...stroke.points] });
        }}
        onPointerMove={event => {
          moveCursor(event);
          const pan = panRef.current;
          if (pan) {
            const size = stageRef.current?.getBoundingClientRect().width || 1;
            const v = viewRef.current;
            panRef.current = { px: event.clientX, py: event.clientY };
            changeView({ ...v, x: v.x + (event.clientX - pan.px) / size, y: v.y + (event.clientY - pan.py) / size });
            return;
          }
          const stroke = strokeRef.current;
          if (!stroke) return;
          const p = pointToSource(event);
          if (p) { stroke.points.push(p); setPaint({ ...stroke, points: [...stroke.points] }); }
        }}
        onPointerUp={() => { panRef.current = null; void finishStroke(); }}
        onPointerCancel={() => { panRef.current = null; strokeRef.current = null; setPaint(null); }}
      >
        <canvas ref={baseRef} className="slotEraseCanvas" width={ERASE_SIZE} height={ERASE_SIZE} />
        <canvas ref={overlayRef} className="slotEraseCanvas slotEraseOverlay" width={ERASE_SIZE} height={ERASE_SIZE} />
        <div ref={cursorRef} className="slotEraseCursor" style={{ display: cursorOn && !spaceDown ? "block" : "none" }} />
        {busy && <div className="slotEraseBusy">지우는 중…</div>}
      </div>
      <div className="slotEraseFoot">
        <label className="slotEraseBrush">브러시 크기 {brush}
          <input type="range" min={1} max={80} step={1} value={brush} onChange={event => { setBrush(Number(event.target.value)); brushRef.current = Number(event.target.value); }} />
        </label>
        <button type="button" className="softBeigeButton" disabled={undoCount === 0 || busy} onClick={onUndo}>지우기 되돌리기</button>
        <button type="button" className="softBeigeButton" onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); showBeforeRef.current = true; setShowBefore(true); }} onPointerUp={() => { showBeforeRef.current = false; setShowBefore(false); }} onPointerCancel={() => { showBeforeRef.current = false; setShowBefore(false); }}>누르는 동안 지우기 전 보기</button>
        <button type="button" className="softApricotButton" onClick={() => changeView({ ...baseView })}>처음 크기</button>
        <button type="button" className="softBeigeButton" onClick={onClose}>닫기 (ESC)</button>
      </div>
      <div className="slotEraseHint">지울 곳을 끌어 칠하면 손을 떼는 순간 지워집니다 · 휠로 확대/축소 · 오른쪽 버튼(또는 스페이스를 누른 채) 끌면 이동 · {view.zoom.toFixed(1)}배</div>
    </div>
  );
}

function SlotCropEditor({ value, title, onChange, tuneHost, toolsHost, patch }: { value: SlotImage; title: string; onChange: (v: SlotImage | null) => void; tuneHost: HTMLElement | null; toolsHost: HTMLElement | null; patch?: { open: () => void } }) {
  const source = value.source || value.dataUrl;
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  // 2026-11-10 화면에서 끌 때는 줄여 둔 미리보기로 그려 빠르게 하고, 저장 파일은 원본에서 만든다.
  const [previewImg, setPreviewImg] = useState<HTMLImageElement | HTMLCanvasElement | null>(null);
  const loadedImgRef = useRef<HTMLImageElement | null>(null);
  loadedImgRef.current = loadedImg;
  // 흐려지는 구간에서는 더 확대되지 않게 막는 선택(이 컴퓨터에 기억).
  // 2026-12-24 '흐려지면 확대 막기' 체크박스 삭제: 항상 막지 않음(20배까지 자유 확대).
  const [zoomLimit] = useState<boolean>(false);
  const zoomLimitRef = useRef(zoomLimit);
  zoomLimitRef.current = zoomLimit;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<SquareCrop>(value.crop || { zoom: 1, x: 0, y: 0 });
  const [tuneOpen, setTuneOpen] = useState(false);
  // 2026-11-17 크게 보기: 보정 전(처음 확대·위치 그대로)과 보정 후(지금 결과)를 같은 크기로 만들어 나란히 보여 준다.
  const [compare, setCompare] = useState<{ before: string; after: string; ai?: boolean } | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  // 마우스가 지나가기만 해도 휠로 확대·축소되면 화면을 내리다 사진이 바뀐다 → 칸을 한 번 클릭한 뒤에만 휠 확대·축소.
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  activeRef.current = active;
  const viewRef = useRef(view);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ px: number; py: number } | null>(null);
  // 2026-12-22 화면 미리보기 선명도: 칸에 보이는 크기에 맞춰 그린다(540px 그림을 230px로 줄여 보이면 뿌옇게 보임). 저장 파일과는 무관.
  const [previewSize, setPreviewSize] = useState(540);
  useEffect(() => {
    const el = frameRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = el.clientWidth;
      if (!w) return;
      const px = Math.round((w * (window.devicePixelRatio || 1)) / 20) * 20;
      setPreviewSize(Math.max(240, Math.min(1000, px)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const locked = Boolean(value.locked);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const sourceRef = useRef(source);
  sourceRef.current = source;

  // 2026-11-17 잡티 지우기: 켜면 사진 위를 끌어 칠한 곳을 둘레 색으로 지운다(원본 사진을 고침). 끄면 평소처럼 끌어서 위치 이동.
  const [eraseOn, setEraseOn] = useState(false);
  const [eraseStartSrc, setEraseStartSrc] = useState("");
  const eraseRef = useRef(false);
  eraseRef.current = eraseOn;
  const [retouchBusy, setRetouchBusy] = useState(false);
  const retouchBusyRef = useRef(false);
  retouchBusyRef.current = retouchBusy;
  // 지우기 되돌리기용: 지우기 전 원본을 최대 3개까지 기억
  const undoRef = useRef<string[]>([]);
  const [undoCount, setUndoCount] = useState(0);

  useEffect(() => {
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      setPreviewImg(makePreviewSource(img));
      setLoadedImg(img);
    };
    img.src = source;
    return () => { alive = false; };
  }, [source]);

  // 2026-12-28 ↩·↪·AI 결과처럼 사진이 바깥에서 바뀌면 화면의 확대·위치도 그 사진에 저장된 값으로 맞춘다(예전에는 앞 사진의 값이 남아 확대가 풀렸다).
  useEffect(() => {
    const next = valueRef.current.crop || { zoom: 1, x: 0, y: 0 };
    if (timerRef.current) clearTimeout(timerRef.current);
    viewRef.current = next;
    setView(next);
  }, [source]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  // 칸에 처음 들어온 사진이 1000×1000이 아니면, 화면에 보이는 그대로(가장자리 자연스럽게 채움) 1000×1000으로 바로 만든다.
  // 예전에는 손대지 않으면 원본 비율 그대로 남아, 저장할 때 흰 여백이 붙고 상세페이지에서는 모양이 달라졌다.
  useEffect(() => {
    if (!loadedImg || lockedRef.current || valueRef.current.crop) return;
    if (loadedImg.naturalWidth === 1000 && loadedImg.naturalHeight === 1000) return;
    commit(viewRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedImg]);

  const commit = (next: SquareCrop) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      try {
        const dataUrl = await renderSquareCrop(sourceRef.current, next);
        onChange({ ...valueRef.current, dataUrl, source: sourceRef.current, crop: next });
      } catch { /* ignore */ }
    }, 250);
  };

  const update = (next: SquareCrop) => {
    const img = loadedImgRef.current;
    // 2026-11-16 확대 상한을 5배 고정에서 올림: 큰 원본(예 5500px)은 5배에서 막혀 더 못 키웠다.
    // 흐려짐 막기가 꺼져 있으면 20배까지, 켜져 있으면 화질이 흐려지기 직전까지(5배 고정 상한 없음).
    const maxZoom = zoomLimitRef.current && img ? Math.min(20, maxZoomForQuality(img.naturalWidth, img.naturalHeight)) : 20;
    const clamped = {
      zoom: Math.max(0.3, Math.min(maxZoom, next.zoom)),
      x: Math.max(-1.5, Math.min(1.5, next.x)),
      y: Math.max(-1.5, Math.min(1.5, next.y)),
      brightness: Math.max(-60, Math.min(60, next.brightness || 0)),
      sharpness: Math.max(0, Math.min(1, next.sharpness || 0)),
      angle: Math.max(-45, Math.min(45, next.angle || 0)),
    };
    viewRef.current = clamped;
    setView(clamped);
    commit(clamped);
  };

  // 2026-12-28 ✦ 자동 선명 보정은 없앰(배경이 모자이크처럼 깨짐). 이미 보정된 칸은 보정 전 사진으로 자동으로 되돌린다.
  // 보정 뒤에 잡티를 지운 칸(preEraseSource)은 지운 작업이 사라지지 않게 그대로 둔다.
  useEffect(() => {
    if (!value.preEnhance || value.preEraseSource || value.locked) return;
    let alive = true;
    void renderSquareCrop(value.preEnhance, viewRef.current).then(dataUrl => {
      const current = valueRef.current;
      if (!alive || !current.preEnhance) return;
      const { preEnhance, ...rest } = current;
      onChange({ ...rest, dataUrl, source: preEnhance, crop: viewRef.current });
    }).catch(() => { /* 되돌리지 못하면 지금 사진을 둔다 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.preEnhance]);

  // 2026-12-24 AI 편집 결과가 별로면 ↻ 자리의 ↩ 버튼으로 AI 편집 전 원본으로 되돌리고(보정·확대도 초기화), 다시 누르면(↪) AI 결과(돈 낸 것)를 되살린다.
  const toggleAiOriginal = async () => {
    const current = valueRef.current;
    if (current.aiResult) {
      const saved = current.aiResult;
      const { aiResult: _drop, ...rest } = current;
      // 원본을 보는 동안 다시 확대·이동한 값은 기억해 두었다가 다음 ↩ 때 그대로 보여 준다.
      const beforeAiCrop = current.source === current.beforeAi ? current.crop || current.beforeAiCrop : current.beforeAiCrop;
      onChange({ ...rest, beforeAiCrop, dataUrl: saved.dataUrl, source: saved.source, crop: saved.crop, preEnhance: saved.preEnhance, originDataUrl: saved.originDataUrl, ai: saved.ai, preEraseSource: undefined });
      return;
    }
    if (!current.beforeAi) return;
    // 2026-12-28 AI 편집 전에 확대·이동해 둔 모습이 있으면 그 모습으로 되돌린다(다시 편집할 때 같은 부분이 간다).
    const reset = current.beforeAiCrop || { zoom: 1, x: 0, y: 0, brightness: 0, sharpness: 0, angle: 0 };
    const dataUrl = await renderSquareCrop(current.beforeAi, reset);
    onChange({ ...current, dataUrl, source: current.beforeAi, crop: reset, originDataUrl: dataUrl, ai: false, preEnhance: undefined, preEraseSource: undefined, review: undefined, aiResult: { dataUrl: current.dataUrl, source: current.source, crop: current.crop, preEnhance: current.preEnhance, originDataUrl: current.originDataUrl, ai: current.ai } });
  };

  const undoPatch = async () => {
    const current = valueRef.current;
    if (!current.prePatch) return;
    const dataUrl = await renderSquareCrop(current.prePatch, viewRef.current);
    const { prePatch: _drop, ...rest } = current;
    onChange({ ...rest, dataUrl, source: current.prePatch, crop: viewRef.current });
  };

  // 칠한 길을 받아 원본 사진에서 지우고, 같은 확대·위치·각도로 다시 만든다.
  const swapSource = async (nextSource: string, keepOriginal?: string) => {
    const dataUrl = await renderSquareCrop(nextSource, viewRef.current);
    const preEraseSource = valueRef.current.preEraseSource || keepOriginal;
    onChange({ ...valueRef.current, dataUrl, source: nextSource, crop: viewRef.current, ...(preEraseSource ? { preEraseSource } : {}) });
  };

  const applyStroke = async (stroke: BlemishStroke): Promise<boolean> => {
    setRetouchBusy(true);
    let changed = false;
    try {
      const before = sourceRef.current;
      const after = await removeBlemishes(before, [stroke]);
      if (after !== before) {
        undoRef.current = [...undoRef.current, before].slice(-3);
        setUndoCount(undoRef.current.length);
        await swapSource(after, before);
        changed = true;
      }
    } catch { /* 지우기에 실패하면 사진은 그대로 둔다 */ }
    setRetouchBusy(false);
    return changed;
  };

  const undoRetouch = async () => {
    const before = undoRef.current[undoRef.current.length - 1];
    if (!before || retouchBusyRef.current) return;
    setRetouchBusy(true);
    try {
      undoRef.current = undoRef.current.slice(0, -1);
      setUndoCount(undoRef.current.length);
      await swapSource(before);
    } catch { /* 무시 */ }
    setRetouchBusy(false);
  };

  const openCompare = async () => {
    if (compareBusy) return;
    setCompareBusy(true);
    try {
      // 250ms 늦게 저장되는 값이 아니라, 지금 화면의 보정값으로 바로 만든다.
      const [after, before] = await Promise.all([
        renderSquareCrop(sourceRef.current, viewRef.current),
        renderSquareCrop(valueRef.current.beforeAi || valueRef.current.preEraseSource || sourceRef.current, (valueRef.current.beforeAi && valueRef.current.beforeAiCrop) || { zoom: 1, x: 0, y: 0 }),
      ]);
      setCompare({ before, after, ai: Boolean(valueRef.current.beforeAi) });
    } catch { /* 만들지 못하면 열지 않는다 */ }
    setCompareBusy(false);
  };

  // 사진 위 마우스 위치 → 원본 사진 위 위치(비율)
  const pointToSource = (event: { clientX: number; clientY: number }) => {
    const box = frameRef.current;
    const img = loadedImgRef.current;
    if (!box || !img) return null;
    const rect = box.getBoundingClientRect();
    const cx = ((event.clientX - rect.left) / (rect.width || 1)) * previewSize;
    const cy = ((event.clientY - rect.top) / (rect.height || 1)) * previewSize;
    return canvasToSource(viewRef.current, img.naturalWidth, img.naturalHeight, previewSize, cx, cy);
  };

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (lockedRef.current || !activeRef.current) return;
      event.preventDefault();
      const v = viewRef.current;
      update({ ...v, zoom: v.zoom * (event.deltaY < 0 ? 1.06 : 1 / 1.06) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 칸 바깥을 누르면 휠 확대·축소를 끈다.
  useEffect(() => {
    if (!active) return;
    const onOutside = (event: PointerEvent) => {
      if (frameRef.current && !frameRef.current.contains(event.target as Node)) setActive(false);
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [active]);

  const sharp = sharpenAmount(view.sharpness || 0);

  // 끄는 동안 마우스 이동마다 다시 그리지 않고 화면 한 장(프레임)에 한 번만 그린다.
  useEffect(() => {
    if (!canvasRef.current || !previewImg || !loadedImg) return;
    const canvas = canvasRef.current;
    const frame = requestAnimationFrame(() => {
      drawSquareCrop(canvas, previewImg, view, previewSize, { width: loadedImg.naturalWidth, height: loadedImg.naturalHeight });
    });
    return () => cancelAnimationFrame(frame);
  }, [previewImg, loadedImg, view, previewSize]);

  const quality = loadedImg ? cropQuality(loadedImg.naturalWidth, loadedImg.naturalHeight, view.zoom) : null;
  const qualityText = quality
    ? quality.level === "ok" ? `화질 충분 · 원본 ${loadedImg!.naturalWidth}×${loadedImg!.naturalHeight}`
      : `${quality.level === "warn" ? "화질 주의" : "화질 흐려짐"} · 원본 ${quality.regionPx}px`
    : "";
  const sourceSizeText = loadedImg ? `(원본 ${loadedImg.naturalWidth}×${loadedImg.naturalHeight}) ` : "";
  const qualityHint = quality && quality.level !== "ok"
    ? `${sourceSizeText}잘라 쓰는 원본 부분이 ${quality.regionPx}px라 1000px로 늘려 쓰는 중입니다. 선명하게 쓰려면 확대를 줄이거나 더 큰 원본·Upscayl로 키운 사진을 쓰세요.`
    : `${sourceSizeText}원본 사진 점이 충분해서 선명하게 저장됩니다.`;

  return (
    <>
    {eraseOn && !locked && createPortal(<SlotEraseModal img={loadedImg} beforeSrc={eraseStartSrc} baseView={view} title={title} busy={retouchBusy} undoCount={undoCount} onStroke={applyStroke} onUndo={() => void undoRetouch()} onClose={() => setEraseOn(false)} />, document.body)}
    {compare && createPortal(<SlotCompareModal before={compare.before} after={compare.after} title={title} beforeLabel={compare.ai ? "AI 편집 전 원본" : undefined} afterLabel={compare.ai ? "지금 사진 (AI 편집·보정 후)" : undefined} onClose={() => setCompare(null)} />, document.body)}
    <div
      ref={frameRef}
      className={"slotCropFrame" + (active && !locked ? " slotCropActive" : "") + ""}
      onPointerDown={event => {
        if (lockedRef.current) return;
        setActive(true);
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { px: event.clientX, py: event.clientY };
      }}
      onPointerMove={event => {
        const start = dragRef.current;
        const box = frameRef.current;
        if (!start || !box) return;
        const size = box.getBoundingClientRect().width || 1;
        const v = viewRef.current;
        dragRef.current = { px: event.clientX, py: event.clientY };
        update({ ...v, x: v.x + (event.clientX - start.px) / size, y: v.y + (event.clientY - start.py) / size });
      }}
      onPointerUp={() => {
        dragRef.current = null;
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onDoubleClick={() => { if (!lockedRef.current && !eraseRef.current) update({ zoom: 1, x: 0, y: 0 }); }}
      title={locked ? "저장됨 · 수정 버튼을 누르면 다시 조절할 수 있습니다." : eraseOn ? "지울 곳을 끌어서 칠하세요 · 손을 떼면 바로 지워집니다 · 끄려면 ☀ 안의 '잡티 지우기'를 다시 누르세요." : active ? "끌어서 위치 이동 · 마우스 휠로 확대/축소 · 더블클릭으로 처음 상태 · 칸 바깥을 누르면 휠 확대 끔" : "사진을 한 번 클릭하면 마우스 휠로 확대/축소할 수 있습니다."}
    >
      <canvas ref={canvasRef} className="slotCropCanvas" aria-label={title} />
      <button type="button" className="slotExpandCorner" disabled={compareBusy} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onClick={() => void openCompare()} title="크게 보기 — 보정 전/후를 큰 화면에 나란히 봅니다(휠로 확대, 끌어서 이동)" aria-label="크게 보기">
        <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 1.5h4v4M5.5 12.5h-4v-4M12.5 1.5 8 6M1.5 12.5 6 8" />
        </svg>
      </button>
      {/* 2026-11-11: 화질 배지와 ↻ ☀ － ＋ 버튼이 사진을 가려서, 사진 바로 아래 줄(저장·삭제 버튼 위)로 옮김 */}
      {toolsHost && (quality || !locked) && createPortal(
        <div className="slotToolsRow" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
          {quality && <span className={`slotQuality slotQuality-${quality.level}`} title={qualityHint}>{qualityText}</span>}
          <div className="slotCropTools">
            {!locked && <>
              {value?.beforeAi || value?.aiResult
                ? <button type="button" className={value?.aiResult ? "slotEnhanceOn" : ""} onClick={() => void toggleAiOriginal()} title={value?.aiResult ? "지금은 AI 편집 전 원본입니다. 누르면 AI 편집 결과를 다시 살립니다." : "AI 편집 결과가 별로면 눌러서 AI 편집 전 원본으로 되돌립니다(보정·확대도 초기화). 다시 누르면 AI 결과가 돌아옵니다."}>{value?.aiResult ? "↪" : "↩"}</button>
                : <button type="button" onClick={() => update({ zoom: 1, x: 0, y: 0, brightness: 0, sharpness: 0, angle: 0 })} title="처음 상태로 되돌리기(확대·위치·밝기·선명도·각도)">↻</button>}
              {(view.zoom !== 1 || view.x !== 0 || view.y !== 0) && <button type="button" style={{ width: "auto", padding: "0 7px", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap" }} onClick={() => update({ ...viewRef.current, zoom: 1, x: 0, y: 0 })} title={value.beforeAi && !value.aiResult ? "확대·이동만 풉니다. 자르기 전 완전한 원본은 ↩를 누른 뒤 이 버튼을 누르세요." : "확대·이동을 풀어 사진 전체를 다시 보여 줍니다."}>확대 풀기</button>}
              <button type="button" onClick={() => setTuneOpen(open => !open)} title="밝기·선명도·각도·잡티 지우기">☀</button>
            </>}
          </div>
        </div>,
        toolsHost
      )}
      {!locked && tuneOpen && tuneHost && createPortal(
        <div className="slotCropTune" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
          <label>밝기 {view.brightness || 0}
            <input type="range" min={-60} max={60} step={1} value={view.brightness || 0}
              onChange={event => update({ ...viewRef.current, brightness: Number(event.target.value) })} />
          </label>
          <label>선명도 {Math.round(sharp * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={sharp}
              onChange={event => update({ ...viewRef.current, sharpness: Number(event.target.value) })} />
          </label>
          <label>각도 {view.angle || 0}°
            <input type="range" min={-45} max={45} step={1} value={view.angle || 0}
              onChange={event => update({ ...viewRef.current, angle: Number(event.target.value) })}
              onDoubleClick={() => update({ ...viewRef.current, angle: 0 })} />
          </label>
          <div className="slotRetouch">
            {patch && value?.dataUrl && <button type="button" className="softSageButton" onClick={patch.open} title="잘 나온 사진의 상품을 오려 이 사진 위에 붙입니다(AI 비용 없음)">상품 붙이기</button>}
            {patch && value?.prePatch && <button type="button" className="softBeigeButton" onClick={() => void undoPatch()} title="붙이기 전 사진으로 되돌립니다">붙이기 되돌리기</button>}
            <button type="button" className="softApricotButton" style={{ gridColumn: "1 / -1" }} onClick={() => update({ zoom: 1, x: 0, y: 0, brightness: 0, sharpness: 0, angle: 0 })} title="확대·위치·밝기·선명도·각도를 처음 상태로">보기 초기화</button>
            <button type="button" className={"softApricotButton" + (eraseOn ? " slotRetouchOn" : "")}
              onClick={() => { if (!eraseOn) setEraseStartSrc(valueRef.current.preEraseSource || sourceRef.current); setEraseOn(on => !on); }}>
              {eraseOn ? "잡티 지우기 끄기" : "잡티 지우기 켜기"}
            </button>
            <button type="button" className="softBeigeButton" disabled={undoCount === 0 || retouchBusy} onClick={() => void undoRetouch()}>
              지우기 되돌리기
            </button>
          </div>
          {eraseOn && <span className="slotRetouchHint">큰 화면에서 칠하는 중입니다. 끝나면 큰 화면의 '닫기'를 누르세요.</span>}
        </div>,
        tuneHost
      )}
    </div>
    </>
  );
}

function ImageSlot({
  slotKey,
  title,
  subtitle,
  filename,
  value,
  onChange,
  onExpand,
  onAddDetail,
  onPoolDrop,
  onReturnToPool,
  onKeep,
  onSlotSwap,
  onRemoveSlot,
  removeLabel,
  onCopy,
  aiEdit,
  coverSquare = false,
  pickOnClick = true,
  detailOnly = false,
  domeThumb,
  aiAnchor,
  patch,
  protect,
}: {
  slotKey: string;
  title: string;
  subtitle?: string;
  filename: string;
  value: SlotImage | null;
  onChange: (v: SlotImage | null) => void;
  onExpand: (url: string) => void;
  onAddDetail?: () => void;
  onPoolDrop?: (index: number) => void;
  /** 칸에서 빠지는 사진을 이미지 목록으로 되돌린다. */
  onReturnToPool?: (slot: SlotImage) => void;
  /** 2026-12-24 이 사진을 '보관'(AI편집본 폴더 저장 대상)으로 표시. */
  onKeep?: (slot: SlotImage) => void;
  onSlotSwap?: (sourceKey: string, targetKey: string) => void;
  onRemoveSlot?: () => void;
  removeLabel?: string;
  /** 이 칸의 사진을 다음 빈 칸에 복사한다(복사 버튼). */
  onCopy?: () => void;
  /** 2026-11-17 AI 선택 체크와 [AI 편집] 버튼. 편집 결과는 이 칸으로 돌아온다. */
  aiAnchor?: { selected: boolean; onToggle: () => void };
  patch?: { open: () => void };
  protect?: { selected: boolean; open: () => void };
  aiEdit?: { checked: boolean; showCheck?: boolean; working?: boolean; onToggle: () => void; onEdit: () => void };
  coverSquare?: boolean;
  /** false면 빈 칸을 눌러도 파일 선택 창(탐색기)을 열지 않는다. 붙여넣기 전용 칸에서 칸을 눌러 붙여넣기를 준비할 때 창이 뜨지 않게 한다. */
  pickOnClick?: boolean;
  /** 상세페이지 전용 칸(쿠팡 추가이미지 9장을 넘는 칸). 파일로 저장하지 않는다. */
  detailOnly?: boolean;
  /** 옵션 썸네일 칸 전용: 도매꾹 썸네일로 지정/해제 버튼. */
  domeThumb?: { selected: boolean; onToggle: () => void };
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [tuneHost, setTuneHost] = useState<HTMLDivElement | null>(null);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const pendingFileRevision = useRef(0);
  const displaySubtitle = slotKey.startsWith("opt:") ? filename : subtitle;
  useEffect(() => () => { pendingFileRevision.current += 1; }, []);
  // 2026-11-04 칸 위에 마우스를 올리고 Ctrl+V 하면 복사한 이미지를 이 칸에 넣는다.
  const hovered = useRef(false);
  const applyFileRef = useRef<(file: File | undefined) => Promise<void>>(async () => {});
  const valueRef = useRef(value);
  valueRef.current = value;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const returnRef = useRef(onReturnToPool);
  returnRef.current = onReturnToPool;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!hovered.current) return;
      // 2026-11-10 칸에서 복사한 사진(표시 글자가 있는 경우)은 원본·확대 위치까지 그대로 이 칸에 넣는다.
      const text = event.clipboardData?.getData("text/plain") || "";
      if (text.startsWith(SLOT_CLIP_MARK)) {
        if (slotClipboard && text === SLOT_CLIP_MARK + slotClipboard.id) {
          event.preventDefault();
          if (valueRef.current) returnRef.current?.(valueRef.current);
          changeRef.current(makeSlotCopy(slotClipboard.slot));
        }
        return;
      }
      const image = Array.from(event.clipboardData?.files || []).find(file => file.type.startsWith("image/"));
      if (!image) return;
      event.preventDefault();
      void applyFileRef.current(image);
    };
    // 칸 위에 마우스를 올리고 Ctrl+C 하면 그 칸 사진을 복사한다(입력칸·글자 선택 복사는 건드리지 않음).
    const onCopyKey = (event: ClipboardEvent) => {
      if (!hovered.current || !valueRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest("input,textarea,select,[contenteditable='true']")) return;
      if (window.getSelection()?.toString()) return;
      const id = setSlotClipboard(valueRef.current);
      event.clipboardData?.setData("text/plain", SLOT_CLIP_MARK + id);
      event.preventDefault();
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("copy", onCopyKey);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("copy", onCopyKey);
    };
  }, []);

  const applyFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ACCEPTED.includes(file.type) && !/\.(jpe?g|png)$/i.test(file.name)) return;
    const revision = ++pendingFileRevision.current;
    const sourceDataUrl = await readFile(file);
    const next = coverSquare ? await coverSquareSlot({ dataUrl: sourceDataUrl, fileName: file.name }) : { dataUrl: sourceDataUrl, fileName: file.name };
    if (pendingFileRevision.current !== revision) return;
    if (value) onReturnToPool?.(value);
    onChange(next);
  };
  applyFileRef.current = applyFile;

  return (
    <div onMouseEnter={() => { hovered.current = true; }} onMouseLeave={() => { hovered.current = false; }}
      className={"imageSlot" + (value ? " imageSlotFilled" : " imageSlotEmpty") + (dragging ? " dragging" : "")}>
      <div className="imageSlotHeader"
        draggable={Boolean(value)}
        title={value ? "제목을 끌어 다른 칸과 위치를 바꿀 수 있습니다." : undefined}
        onDragStart={e => {
          if (!value) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-laura-slot-key", slotKey);
        }}>
        <h3>{title}</h3>
        {displaySubtitle && <p className={detailOnly ? "slotAlias detailOnlyAlias" : "slotAlias"} title={detailOnly ? "쿠팡 추가이미지는 9장까지라 이 칸은 파일로 저장되지 않고 상세페이지에만 쓰입니다." : displaySubtitle}>{displaySubtitle}</p>}
      </div>
      <div
        className={"slotDrop" + (value && !value.locked ? " slotDropEdit" : "")}
        onClick={() => { if (!value && pickOnClick) inputRef.current?.click(); }}
        draggable={Boolean(value?.locked)}
        onDragStart={e => {
          if (!value?.locked) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-laura-slot-key", slotKey);
        }}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => {
          e.preventDefault();
          setDragging(false);
          pendingFileRevision.current += 1;
          const poolIndex = e.dataTransfer.getData("application/x-laura-pool-index");
          if (poolIndex !== "" && onPoolDrop) {
            onPoolDrop(Number(poolIndex));
            return;
          }
          const sourceKey = e.dataTransfer.getData("application/x-laura-slot-key");
          if (sourceKey && onSlotSwap) {
            onSlotSwap(sourceKey, slotKey);
            return;
          }
          const droppedFile = e.dataTransfer.files?.[0];
          if (!droppedFile) {
            window.dispatchEvent(new CustomEvent("noidb-slot-notice", { detail: "놓은 사진 정보를 읽지 못했습니다(칸에 닿기 전에 끌기가 끊겼을 수 있습니다). 위 목록의 사진 그림 부분을 누른 채 칸까지 끌어서 놓아 주세요." }));
            return;
          }
          void applyFile(droppedFile);
        }}
      >
        {value ? (
          <SlotCropEditor key={value.fileName} value={value} title={title} onChange={onChange} tuneHost={tuneHost} toolsHost={toolsHost} patch={patch} />
        ) : (
          <div className="slotPlaceholder">
            <strong>{title}</strong>
            <span className="slotHintLong">{pickOnClick ? "이미지를 끌어놓거나 클릭하세요. (마우스를 올리고 Ctrl+V로 붙여넣기)" : "Ctrl+V로 붙여넣거나 이미지를 끌어놓으세요."}</span>
            <span className="slotHintShort">{pickOnClick ? "끌어놓기·클릭·Ctrl+V" : "Ctrl+V·끌어놓기"}</span>
          </div>
        )}
      </div>
      <div ref={setToolsHost} />
      <div ref={setTuneHost} />
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/jpg,image/png"
        hidden
        onChange={e => {
          void applyFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {value && aiEdit?.working && <div className="slotWorkingOverlay" aria-live="polite"><span>AI 편집 중…</span></div>}
      <div className="slotActions">
        {value && aiEdit && aiEdit.showCheck !== false && <label className="slotAiCheck" title="체크한 칸을 위쪽 '선택한 N장 AI 편집' 또는 '도매꾹썸네일' 버튼으로 처리합니다."><input type="checkbox" aria-label="AI 선택" checked={aiEdit.checked} disabled={aiEdit.working} onChange={aiEdit.onToggle} /></label>}
        {value?.review && <button type="button" className="slotReviewBadge" onClick={() => onChange({ ...value, review: undefined })} title="안내 표시입니다. 그대로 저장·진행해도 됩니다. 누르면 표시만 지워집니다.">⚠ 확인 필요 · {value.review} (안내 · 누르면 지움)</button>}
        {value && domeThumb?.selected && <button type="button" className="softSageButton slotDomeThumb slotDomeBadge" onClick={domeThumb.onToggle} title="도매꾹 썸네일로 지정된 사진입니다. 누르면 해제됩니다.">✓ 도매꾹썸네일</button>}
        {value && protect && <button type="button" className={protect.selected ? "softSageButton" : "softBeigeButton"} disabled={aiEdit?.working} onClick={protect.open} title="원본 상품만 대략 칠해서 자동 윤곽을 찾고 고정합니다. 윤곽 선택은 무료입니다.">{protect.selected ? "✓ 상품 보호" : "상품 보호"}</button>}
        {value && aiEdit && aiAnchor && <button type="button" className={(aiAnchor.selected ? "softSageButton" : "softBeigeButton") + " slotAiAnchor"} onClick={aiAnchor.onToggle} title="이 사진을 기준으로 정합니다. 다른 칸을 AI 편집할 때 이 사진의 배경·조명·톤(착용컷이면 얼굴·옷)을 따라가고, 이 사진은 편집하지 않습니다. 다시 누르면 해제됩니다.">{aiAnchor.selected ? "✓ 기준" : "기준"}</button>}
        {value && <button type="button" className={value.locked ? "secondaryButton" : "green"} onClick={() => onChange({ ...value, locked: !value.locked })}>{value.locked ? "수정" : "저장"}</button>}
        {value && onCopy && <button type="button" onClick={onCopy} title="같은 사진을 다음 빈 칸에 복사합니다. 복사본은 확대·위치를 따로 조절할 수 있습니다. (칸 위에서 Ctrl+C → 다른 칸 위에서 Ctrl+V도 됩니다)">복사</button>}
        {value && onKeep && <button type="button" className="softBeigeButton" onClick={() => onKeep(value)} title="이 사진을 보관합니다. 전체 파일 저장 때 모델명 폴더의 AI편집본에 저장됩니다.">보관</button>}
        {value && <button type="button" className="removeButton" onClick={() => { pendingFileRevision.current += 1; onReturnToPool?.(value); onChange(null); }} title="칸에서 빼서 위쪽 이미지 목록으로 되돌립니다.">삭제</button>}
        {onRemoveSlot && <button type="button" className="removeButton slotRemoveCorner" title="이 추가 칸 자체를 삭제합니다." onClick={onRemoveSlot}>{removeLabel || "칸 삭제"}</button>}
      </div>
    </div>
  );
}
