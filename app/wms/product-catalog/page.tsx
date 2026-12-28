"use client";

import { readLastView, saveLastView } from "@/lib/wms/last-view-cache";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { wmsColors } from "@/lib/wms/ui-tokens";
import { categoryNames, normalizeProductOptions } from "@/lib/product-options/defaults";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { resolveDisplayNameAndOption } from "@/lib/wms/display-name";
import type { ProductCatalogItem } from "@/lib/wms/product-catalog";
import { MAX_SELECTED_PHOTOS, clearPhotoSearch, connectPhotoFolder, FOLDER_TIER_LABELS, loadPhotoSearch, loadSavedThumbnail, saveThumbnail, openPhotoFolders, openModelFolderDirect, openSavedPhotos, photoFolderName, photoFolderReady, photoSearchStage, setPhotoSearchStage, savePhotoSearch, searchPhotoFolder, savePreparedPhotos, photoScanIssues, noteScanIssue, inspectPhotoFolders, type FolderInspectRow, type FolderTier, type LocalPhoto, withPrepareTimeout, PrepareTimeoutError } from "@/lib/image-search/browser-folder";
import { finishWaitingFolder, modelsInFolderName } from "@/lib/image-search/browser-folder";
import { ensureReadWritePermission, loadDirectoryHandle, resolveProductDbRoot } from "@/lib/product-db/idb";
import { findNewProductFolders, loadWaitingFolders, openNewProductFolder, readProductInfoText, refreshWaitingFolders, type NewProductFolder, type WaitingFolders } from "@/lib/image-search/browser-folder";
import { deletePhotoFiles, loadPreparedDetail, reopenPhotoUrl, requestPhotoDeletePermission, savePreparedDetail } from "@/lib/image-search/browser-folder";
import { identifyPhoto, modelFolderOf, photoPriority, photoTier, type PhotoIdentity, type PhotoTier } from "@/lib/image-search/photo-kind";
import type { WimsRegistrationRow, WimsRegistrationSnapshot } from "@/lib/wms/wims-registration";
import type { ReregistrationExclusion } from "@/lib/wms/reregistration-exclusions";
import { REREGISTRATION_TAB_TIER } from "@/lib/wms/reregistration-tab-tier";
import LegacySkuCandidates from "./LegacySkuCandidates";
import ProductInfoBox from "./ProductInfoBox";
import { FolderInstallLink, openPhotoLocation } from "../OpenFolderButton";
import { PRODUCT_INFO_STORAGE_KEY } from "@/lib/product-info";
import { ADD_PHOTOS_CHANNEL, fileToDataUrl, type AddPhotosAck, type AddPhotosRequest } from "@/lib/registration-photo-channel";

type PhotoHit = LocalPhoto & { fileName: string; preview: string; selected: boolean; identity: PhotoIdentity };
/** 2026-11-17 모델명 폴더 보기: 폴더 하나(이름·경로·바로 든 사진·하위 폴더). 하위 폴더 안에 또 하위 폴더가 있어도 같은 모양으로 이어진다. */
type FolderNode = { name: string; id: string; photos: { hit: PhotoHit; index: number }[]; children: Map<string, FolderNode> };
/**
 * analysisId: AI 분석용으로 지정한 사진 1장(선택한 사진 중 하나). source: 사진을 어디서 가져왔는지.
 * level: 어디까지 열었는지 — 1~3 = 연결표 폴더 단계(FolderTier), 4 = 사진 폴더 전체 검색.
 * grouped: 확정 폴더가 여러 모델 묶음 폴더인지(아니면 2·3차가 없다). hasFolders: 연결표 확정 폴더가 있는지.
 */
type PhotoDecision = { kind: "product" | "wear" | "exclude"; reason: string };
type PhotoState = { loading: boolean; hits: PhotoHit[]; analysisId: string; level: number; grouped: boolean; hasFolders: boolean; hiddenIds?: string[]; visualGroups?: Record<string, string>; photoDecisions?: Record<string, PhotoDecision>; source?: string; error?: string; note?: string };
type LinkTableResult = { folders: string[]; modelKeys: string[] };
const FULL_SEARCH_LEVEL = 4;
const THUMBNAIL_PAGE = 60;
const LEVEL_NAMES: Record<number, string> = { 2: "2차", 3: "3차", 4: "전체 폴더 검색" };
const LEVEL_BUTTON_LABELS: Record<number, string> = {
  2: "2차: 같은 폴더의 착용컷·공용 사진 더 보기",
  3: "3차: 같은 폴더의 다른 모델 폴더 더 보기 (섞여 있을 수 있음 · 30초 이상 걸릴 수 있음)",
  4: "전체 폴더 검색",
};

/** 다음에 열 단계. 없으면 0. 묶음 폴더가 아니면 1차 다음이 바로 전체 검색이다. */
function nextPhotoLevel(state: PhotoState): number {
  if (!state.hasFolders || state.level >= FULL_SEARCH_LEVEL) return 0;
  if (state.level === 1 && !state.grouped) return FULL_SEARCH_LEVEL;
  return state.level + 1;
}
const SNAPSHOT_KEY = "noidb_wims_registration_snapshot_v1";
const REREGISTRATION_PREP_KEY = "noidb_reregistration_prep_v1";
const VIEW_KEY = "noidb_product_catalog_view_v1";

function readSnapshot(): WimsRegistrationSnapshot | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY) || "null");
    const snapshot = parsed?.snapshot ?? parsed;
    if (!snapshot || !Array.isArray(snapshot.rows)) return null;
    return snapshot as WimsRegistrationSnapshot;
  } catch {
    return null;
  }
}

function clean(value: string): string {
  return String(value || "").trim().toLowerCase();
}

type RocketPendingItem = ProductCatalogItem & { rocketPending: true; modelSource: string; exposedProductId?: string; wingProductId?: string };
/** 검색칸이 찾는 값 — Wing 상품은 등록상품ID·노출상품ID로도 찾는다. */
function searchTextOf(item: ProductCatalogItem): string {
  const wing = item as Partial<RocketPendingItem>;
  return [item.modelName, item.modelSku, item.skuId, item.barcode, item.productName, item.optionLabel, wing.wingProductId || "", wing.exposedProductId || ""].map(clean).join(" ");
}
function isRocketPendingItem(item: ProductCatalogItem): item is RocketPendingItem {
  return Boolean((item as Partial<RocketPendingItem>).rocketPending);
}

/** 2026-12-19 서버(구글드라이브 API)에서 모델명 폴더의 사진을 받아 LocalPhoto로 만든다(브라우저 폴더 검색 대체). */
async function fetchDrivePhotos(modelName: string): Promise<LocalPhoto[]> {
  const listing = await fetch(`/api/wms/photo-search-drive?model=${encodeURIComponent(modelName)}`, { signal: AbortSignal.timeout(25000) });
  const data = await listing.json().catch(() => ({}));
  if (!listing.ok) throw new Error(data?.error || `HTTP ${listing.status}`);
  const entries = (data.photos || []) as { id: string; name: string; path: string }[];
  const out: (LocalPhoto | null)[] = new Array(entries.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index];
      try {
        const response = await fetch(`/api/wms/photo-search-drive/file?id=${encodeURIComponent(entry.id)}`, { signal: AbortSignal.timeout(25000) });
        if (!response.ok) continue;
        const blob = await response.blob();
        out[index] = { id: `구글드라이브/${entry.path}/${entry.name}`, name: entry.name, file: new File([blob], entry.name, { type: blob.type }), matchedBy: ["구글드라이브 서버 검색"] };
      } catch { /* 한 장 실패는 건너뜀 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, entries.length) }, worker));
  return out.filter((photo): photo is LocalPhoto => Boolean(photo));
}

function quickGroupKey(item: RocketPendingItem): string {
  const model = clean(item.modelName);
  return model ? `model:${model}` : `product:${item.productName}`;
}

function QuickProductImage({ url, name }: { url: string; name: string }) {
  const [failedUrl, setFailedUrl] = useState("");
  const imageUrl = getWmsDisplayImageUrl(externalUrl(url));
  const style = { width: 68, height: 68, minWidth: 68, borderRadius: 8, border: `1px solid ${wmsColors.border}`, background: wmsColors.surface };
  if (!imageUrl || failedUrl === imageUrl) return <span style={{ ...style, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: wmsColors.muted }}>이미지 없음</span>;
  return <a href={imageUrl} target="_blank" rel="noreferrer" aria-label={`${name} 이미지 크게 보기`} style={{ display: "inline-flex", flexShrink: 0 }}><img src={imageUrl} alt={`${name} 상품 이미지`} width={68} height={68} loading="lazy" onError={() => setFailedUrl(imageUrl)} style={{ ...style, objectFit: "contain" }} /></a>;
}

function ProductLinkCopy({ url, name }: { url: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setManualCopy(false);
    } catch {
      setManualCopy(true);
    }
  };
  return <>
    <button type="button" aria-label={`${name} 쿠팡 주소 복사`} onClick={() => void copy()} style={{ minHeight: 32, padding: "0 10px", border: `1px solid ${wmsColors.border}`, borderRadius: 6, background: "#fff", color: wmsColors.slate, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{copied ? "주소 복사됨" : "주소 복사"}</button>
    {manualCopy && <label style={{ flexBasis: "100%", fontSize: 11 }}>주소를 선택해 Ctrl+C로 복사하세요.<input aria-label={`${name} 쿠팡 주소`} type="text" readOnly value={url} autoFocus onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} style={{ display: "block", width: "100%", minHeight: 32, marginTop: 4, border: `1px solid ${wmsColors.border}`, borderRadius: 6, padding: "0 8px" }} /></label>}
  </>;
}

function namedModelGroupKey(item: ProductCatalogItem): string | null {
  const modelName = clean(item.modelName);
  return modelName || null;
}

/** 제품DB '재등록구분' 값 기준 판단. 이 열이 없어진 뒤로는 API가 재등록SKU 탭의 대기 SKU를 '재등록SKU탭'으로 채워 준다. */
function reregistrationTierOf(item: ProductCatalogItem): string {
  return String(item.reregistrationTier || "").trim();
}

function isPermanentlyExcluded(item: ProductCatalogItem): boolean {
  return reregistrationTierOf(item).startsWith("영구제외");
}

function isReregistrationTier(item: ProductCatalogItem): boolean {
  const tier = reregistrationTierOf(item);
  return tier.startsWith("1차") || tier.startsWith("2차") || tier.startsWith(REREGISTRATION_TAB_TIER);
}

/** 제품DB 현재상태가 판매중지인 상품(2026-10-21 '판매중지 상품' 목록). */
function isSalesStopped(item: ProductCatalogItem): boolean {
  return String(item.currentStatus || "").includes("판매중지");
}

/** 2026-10-22: 옛 SKU 탭(API가 붙여 줌). 제품DB 줄이면 "". */
function sourceTabOf(item: ProductCatalogItem): string {
  return String((item as ProductCatalogItem & { sourceTab?: string }).sourceTab || "");
}
const TAB_LOW = "실적저조SKU", TAB_LOW_LEGACY = "재등록SKU", TAB_OTHER = "그 외 재등록SKU", TAB_STOPPED = "판매중지SKU";

/** 제품링크의 노출상품ID(…/vp/products/숫자). 같은 링크를 쓰는 옵션끼리 묶는 데 쓴다. */
function exposedProductIdOf(item: ProductCatalogItem): string {
  return String(item.productLink || "").match(/\/products\/(\d+)/)?.[1] || "";
}
/** 판매중지SKU 탭 줄, 또는 어느 탭이든 현재상태가 판매중지인 줄(예: 실적저조SKU 탭의 판매중지 4개). */
function isStoppedItem(item: ProductCatalogItem): boolean {
  return sourceTabOf(item) === TAB_STOPPED || isSalesStopped(item);
}

/** 모델 묶음으로 보여 주는 목록(실적저조·그 외 재등록·판매중지 탭). */
const MODEL_LIST_STATUSES = new Set(["reregister", "other-rereg", "stopped"]);

function isRocketRegistered(item: ProductCatalogItem): boolean {
  return /^R/i.test(String(item.barcode || "").trim());
}

function externalUrl(value: string): string {
  const trimmed = String(value || "").trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

function findWimsRow(item: ProductCatalogItem, rows: WimsRegistrationRow[]): WimsRegistrationRow | null {
  const skuId = clean(item.skuId);
  const modelSku = clean(item.modelSku);
  const matches = skuId
    ? rows.filter(row => clean(row.skuId) === skuId && (!row.modelSku || clean(row.modelSku) === modelSku))
    : rows.filter(row => modelSku && clean(row.modelSku) === modelSku);
  return matches.length === 1 ? matches[0] : null;
}

/** 2026-11-10 제품DB에 없는 신상품(사진 폴더에서 찾은 모델)을 기존 모델 카드로 보여 주기 위한 빈 항목. */
function newProductItem(model: string, folder: { name: string; path: string }): ProductCatalogItem {
  return {
    skuId: "", modelSku: "", modelName: model, category: "", gender: "", productName: folder.name, optionLabel: "", imageUrl: "",
    warehouseNumber: "", boxNumber: "", currentStock: "", currentStatus: "신상품(제품DB 없음)", orderableStatus: "", costVatIncluded: "",
    vendorName: "", barcode: "", countryOfOrigin: "", productLink: "", productCode: "", reregistrationTier: "", photoFolder: folder.path,
    jewelrySize: "", dimension: "", salePrice: "", cumulativeInbound: "",
  };
}

type ModelGroup = { key: string; modelName: string; productName: string; items: ProductCatalogItem[]; topInbound: number };
/** 위쪽 진행 섹션에 올라간 모델. 여기 있는 모델은 아래 재등록 목록에서 빠진다. */
type StagedGroup = { group: ModelGroup; kind: "rejected" | "progress"; step: number; label: string; wimsRows: WimsRegistrationRow[]; dbStatuses: string[] };

/** 등록파일을 만들었지만 아직 WIMS 검수 결과가 없는 상태. */
const FILE_CREATED_STATUSES = new Set(["재등록파일생성", "등록파일생성"]);
/** WIMS에 올려 검수(승인)를 기다리는 상태. */
const AWAITING_APPROVAL_STATUSES = new Set(["기존상품승인대기", "신상승인대기"]);
/** 반려를 받고 제품DB에 처리 결과를 적어 둔 상태. */
const REJECTED_DB_STATUSES = new Set(["재등록시도", "등록불가"]);
const PROGRESS_STEPS = ["등록파일 생성", "WIMS 검수중(승인대기)", "WIMS 승인완료"];

function compactSku(value: string): string {
  return String(value || "").trim().toUpperCase().replace(/[\s_-]+/g, "");
}

/** 모델번호 부분만: mn011236SG · mn011236-GO → MN011236. 옵션 표기가 달라도 같은 모델로 잇는다. */
function modelNumberOf(value: string): string {
  const match = String(value || "").trim().match(/^[A-Za-z]{1,8}\d{3,}/);
  return match ? match[0].toUpperCase() : "";
}

function registeredStamp(row: WimsRegistrationRow): number {
  const match = String(row.registeredAt || "").trim().match(/^(\d{4})[\/.-](\d{2})[\/.-](\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!match) return 0;
  const stamp = Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4] || "00"}:${match[5] || "00"}:${match[6] || "00"}+09:00`);
  return Number.isFinite(stamp) ? stamp : 0;
}

/** 모델의 가장 최근 WIMS 등록 건(같은 날 여러 옵션이 올라가면 그 묶음 전체). */
function latestWimsBatch(rows: WimsRegistrationRow[]): WimsRegistrationRow[] {
  if (!rows.length) return [];
  const top = Math.max(...rows.map(registeredStamp));
  const day = (row: WimsRegistrationRow) => String(row.registeredAt || "").slice(0, 10);
  const topRow = rows.find(row => registeredStamp(row) === top) || rows[0];
  return rows.filter(row => day(row) === day(topRow));
}

/**
 * 제품DB 현재상태와 WIMS 등록 결과로 모델이 지금 어디까지 왔는지 판단한다.
 * - 최근 WIMS 건이 반려이거나 DB가 재등록시도·등록불가 → 반려 · 보완 후 재등록
 * - 반려 뒤 다시 등록파일을 만들었으면(재등록파일생성) → 진행 중 1단계
 * - 승인대기 → 진행 중 2단계, 최근 WIMS 건이 검수완료면 3단계(제품DB 반영 필요)
 */
function stageOf(group: ModelGroup, wimsRows: WimsRegistrationRow[]): StagedGroup | null {
  const dbStatuses = [...new Set(group.items.map(item => String(item.currentStatus || "").trim()).filter(Boolean))];
  const latest = latestWimsBatch(wimsRows);
  const latestRejected = latest.some(row => row.status === "rejected");
  const base = { group, wimsRows, dbStatuses };
  if (dbStatuses.some(value => FILE_CREATED_STATUSES.has(value))) {
    return { ...base, kind: "progress", step: 0, label: latestRejected ? "반려 후 보완 등록파일 생성 · WIMS 등록 대기" : "등록파일 생성 · WIMS 등록 대기" };
  }
  if (latestRejected) return { ...base, kind: "rejected", step: -1, label: "WIMS 반려" };
  if (dbStatuses.some(value => REJECTED_DB_STATUSES.has(value))) return { ...base, kind: "rejected", step: -1, label: `제품DB ${dbStatuses.filter(value => REJECTED_DB_STATUSES.has(value)).join("·")}` };
  if (dbStatuses.some(value => AWAITING_APPROVAL_STATUSES.has(value))) {
    if (latest.length && latest.every(row => row.status === "approved")) return { ...base, kind: "progress", step: 2, label: "WIMS 승인완료 · 제품DB 반영 필요" };
    return { ...base, kind: "progress", step: 1, label: latest.some(row => row.status === "reviewing") ? "WIMS 검수중" : "승인대기 · WIMS 결과 미확인" };
  }
  return null;
}

const ROCKET_CATEGORIES = ["귀걸이", "목걸이", "반지", "팔찌", "발찌", "피어싱", "기타"];

/** 2026-12-11 카테고리 칸은 '카테고리 목록 관리'에 저장된 목록(머플러 등 새 카테고리 포함)을 보여 준다. 카드마다 다시 받지 않게 한 번만 읽는다. 못 읽으면 위 기본 목록. */
let rocketCategoryRequest: Promise<string[]> | null = null;
function useRocketCategories(current: string): string[] {
  const [names, setNames] = useState<string[]>(ROCKET_CATEGORIES);
  useEffect(() => {
    let active = true;
    rocketCategoryRequest ??= fetch("/api/product-options", { cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(data => data?.config ? categoryNames(normalizeProductOptions(data.config)) : [])
      .catch(() => { rocketCategoryRequest = null; return []; });
    void rocketCategoryRequest.then(list => { if (active && list.length) setNames([...new Set([...list, "기타"])]); });
    return () => { active = false; };
  }, []);
  return current && !names.includes(current) ? [...names, current] : names;
}

/** 로켓 미등록 상품의 모델명·카테고리·성별을 직접 넣거나 고친다. 저장하면 회사·집·모바일 어디서나 같은 값으로 연결된다. */
function RocketModelEditor({ items, onSaved, compact }: { items: RocketPendingItem[]; onSaved: () => void; compact?: boolean }) {
  const first = items[0];
  const [open, setOpen] = useState(!compact);
  const [modelName, setModelName] = useState(first?.modelName || "");
  const [category, setCategory] = useState(first?.category || "");
  const [gender, setGender] = useState(first?.gender === "공용" ? "남녀공용" : first?.gender || "여성");
  const categoryOptions = useRocketCategories(category);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const edited = items.some(item => item.modelSource === "직접 입력");
  const send = async (body: Record<string, unknown>) => {
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/wms/rocket-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds: items.map(item => item.skuId), ...body }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || "저장하지 못했습니다.");
      setMessage("저장했습니다.");
      onSaved();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally { setSaving(false); }
  };
  const field: React.CSSProperties = { minHeight: 32, border: "1px solid #d8d3cc", borderRadius: 8, padding: "0 8px", fontSize: 12, background: "#fff" };
  const button = (tone: "sage" | "beige"): React.CSSProperties => ({ minHeight: 32, padding: "0 12px", borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: saving ? "wait" : "pointer", border: `1px solid ${tone === "sage" ? "#b9cbbc" : "#c7b9a8"}`, background: tone === "sage" ? "#e3ede6" : "#e9ddcf", color: tone === "sage" ? "#3f574b" : "#4b4744" });
  if (!open) return <button type="button" onClick={() => setOpen(true)} style={button("beige")}>모델명·DB 수정</button>;
  return <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
    <input value={modelName} onChange={event => setModelName(event.target.value)} placeholder="모델명 (예: we00130)" aria-label="모델명" style={{ ...field, width: 150 }} />
    <select value={category} onChange={event => setCategory(event.target.value)} aria-label="카테고리" style={field}><option value="">카테고리</option>{categoryOptions.map(value => <option key={value}>{value}</option>)}</select>
    <select value={gender} onChange={event => setGender(event.target.value)} aria-label="성별" style={field}><option>여성</option><option>남성</option><option>남녀공용</option></select>
    <button type="button" disabled={saving || !modelName.trim()} onClick={() => void send({ modelName, category, gender })} style={button("sage")}>{saving ? "저장 중…" : "저장"}</button>
    {edited && <button type="button" disabled={saving} onClick={() => void send({ reset: true })} title="직접 넣은 값을 지우고 Wing에서 이은 원래 값으로 되돌립니다." style={button("beige")}>원래대로</button>}
    {compact && <button type="button" onClick={() => setOpen(false)} style={button("beige")}>닫기</button>}
    {message && <span style={{ fontSize: 11, color: message === "저장했습니다." ? "#3f574b" : "#7f4032" }}>{message}</span>}
  </div>;
}

/** Wing 등록검토 상품을 이 목록에서 뺀다(쿠팡·Wing 상품은 그대로). 되살리기는 목록 맨 아래 "삭제한 상품"에서 한다. */
function RocketDeleteButton({ items, onDone, restore }: { items: RocketPendingItem[]; onDone: () => void; restore?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async () => {
    if (!restore && !window.confirm(`${items[0]?.productName || "이 상품"} (옵션 ${items.length}개)을 Wing 등록검토 목록에서 삭제할까요?\n쿠팡·Wing 상품은 지워지지 않고, 아래 "삭제한 상품"에서 되살릴 수 있습니다.`)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/wms/rocket-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds: items.map(item => item.skuId), deleted: !restore }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({})))?.error || "처리하지 못했습니다.");
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "처리하지 못했습니다.");
    } finally { setBusy(false); }
  };
  return <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
    <button type="button" disabled={busy} onClick={() => void run()} style={{ minHeight: 32, padding: "0 12px", borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: busy ? "wait" : "pointer", border: `1px solid ${restore ? "#b9cbbc" : "#dfbdb2"}`, background: restore ? "#e3ede6" : "#f2dfd8", color: restore ? "#3f574b" : "#7f4032" }}>{busy ? "처리 중…" : restore ? "되살리기" : "삭제"}</button>
    {error && <span style={{ fontSize: 11, color: "#7f4032" }}>{error}</span>}
  </span>;
}

export default function ProductCatalogPage() {
  const [folderName, setFolderName] = useState("");
  const [folderMessage, setFolderMessage] = useState("");
  // 등록 준비 뒤 새 탭이 막혔을 때 직접 눌러 여는 등록 화면 주소(비어 있으면 안 보임).
  const [openRegistrationHref, setOpenRegistrationHref] = useState("");
  // 2026-11-10 제품DB에 없는 신상품: 검색 결과가 0건이면 사진 폴더(신상등록대기 등)에서 같은 이름 폴더를 찾는다.
  const [newFolders, setNewFolders] = useState<{ query: string; loading: boolean; wide: boolean; folders: NewProductFolder[]; error: string } | null>(null);
  const newFolderAbort = useRef<AbortController | null>(null);
  // 2026-11-10 신상등록대기 폴더 목록: 폴더 이름 그대로 카드로 보여 주고, 읽은 목록은 저장해 두었다가 새로고침을 누를 때만 다시 읽는다.
  const [waiting, setWaiting] = useState<WaitingFolders | null>(null);
  const [waitingLoading, setWaitingLoading] = useState(false);
  const [waitingError, setWaitingError] = useState("");
  const [waitingLimit, setWaitingLimit] = useState(30);
  const [waitingCatOpen, setWaitingCatOpen] = useState<Record<string, boolean>>({});
  /** 신상품 모델 → 찾은 사진 폴더 경로. 이 모델 카드의 '사진검색'은 연결표 대신 이 폴더를 연다. */
  const newModelFolders = useRef<Record<string, string>>({});
  const [preparing, setPreparing] = useState("");
  const [prepareStep, setPrepareStep] = useState("");
  const preparingRef = useRef("");
  // 2026-11-10 신상등록대기 '등록완료 정리' 진행 중인 폴더 / 카드별 안내
  const [finishing, setFinishing] = useState("");
  const [finishMessages, setFinishMessages] = useState<Record<string, string>>({});
  const photoUrls = useRef<string[]>([]);
  useEffect(() => {
    void loadWaitingFolders().then(saved => { if (saved) setWaiting(saved); });
  }, []);
  // 2026-11-13 폴더 이름에 모델이 여러 개(예: "wn00321 wn00322 코인 세트")면 모델명마다 같은 폴더를 연결한다.
  // 폴더 전체 이름으로만 등록돼 있으면 wn00321·wn00322 어느 쪽으로 사진검색해도 폴더를 못 찾는다.
  useEffect(() => {
    (waiting?.categories || []).forEach(category => {
      const folders = category.children.length ? category.children : [{ name: category.name, path: category.path }];
      folders.forEach(folder => {
        modelsInFolderName(folder.name).forEach(model => {
          if (!newModelFolders.current[model]) newModelFolders.current[model] = folder.path;
        });
      });
    });
  }, [waiting]);
  useEffect(() => {
    void photoFolderName().then(setFolderName).catch(() => {});
    return () => { photoUrls.current.forEach(url => URL.revokeObjectURL(url)); };
  }, []);
  const [items, setItems] = useState<ProductCatalogItem[]>([]);
  const quickImagesByProductId = useMemo(() => {
    const images = new Map<string, string>();
    for (const item of items) {
      const productId = externalUrl(item.productLink).match(/^https?:\/\/(?:www\.)?coupang\.com\/vp\/products\/(\d+)/i)?.[1];
      const imageUrl = externalUrl(item.imageUrl);
      if (productId && imageUrl && !images.has(productId)) images.set(productId, imageUrl);
    }
    return images;
  }, [items]);
  /** 로켓 미등록(제품DB에 없는) 상품 — 상품공급상태·Wing 다운로드로 만든 목록. "로켓 미등록" 보기를 처음 열 때 읽는다. */
  const [rocketItems, setRocketItems] = useState<RocketPendingItem[] | null>(null);
  const [rocketError, setRocketError] = useState("");
  const [unnamedLimit, setUnnamedLimit] = useState(50);
  const [deletedRocketItems, setDeletedRocketItems] = useState<RocketPendingItem[] | null>(null);
  const loadDeletedRocketItems = useCallback(async () => {
    try {
      const response = await fetch("/api/wms/rocket-pending?deleted=1", { cache: "no-store" });
      const data = await response.json();
      if (response.ok && Array.isArray(data.items)) setDeletedRocketItems(data.items);
    } catch { /* 목록은 다음에 다시 연다 */ }
  }, []);
  const loadRocketItems = useCallback(async () => {
    try {
      const response = await fetch("/api/wms/rocket-pending", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.items)) throw new Error(data?.error || "로켓 미등록 목록을 읽지 못했습니다.");
      setRocketItems(data.items);
      setRocketError("");
    } catch (cause) {
      setRocketError(cause instanceof Error ? cause.message : "로켓 미등록 목록을 읽지 못했습니다.");
    }
  }, []);
  // 저장 뒤에는 화면을 비우지 않고 목록만 새로 받아 바꾼다(스크롤 위치 유지).
  const deletedOpenedRef = useRef(false);
  const [quickLimit, setQuickLimit] = useState(100);
  const [quickQuery, setQuickQuery] = useState("");
  const [lastDeleted, setLastDeleted] = useState<{ name: string; skuIds: string[] } | null>(null);
  const quickDeleteQueue = useRef<Promise<void>>(Promise.resolve());
  const [quickDeleting, setQuickDeleting] = useState<Set<string>>(new Set());
  const [undoingQuickDelete, setUndoingQuickDelete] = useState(false);
  const [quickSelectedProducts, setQuickSelectedProducts] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  /** 여러 번 연속 삭제해도 서버 저장은 순서대로 처리하고, 성공한 상품만 목록에서 뺀다. */
  const quickDelete = useCallback((key: string, name: string, productItems: RocketPendingItem[]) => {
    const skuIds = productItems.map(item => item.skuId);
    setQuickDeleting(current => new Set(current).add(key));
    setRocketError("");
    const request = quickDeleteQueue.current.then(async () => {
      const response = await fetch("/api/wms/rocket-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds, deleted: true }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error || "삭제를 저장하지 못했습니다.");
      setRocketItems(current => current ? current.filter(item => !skuIds.includes(item.skuId)) : current);
      setQuickSelectedProducts(current => { const next = new Set(current); next.delete(key); return next; });
      setLastDeleted({ name, skuIds });
      setDeletedRocketItems(current => current ? [...current.filter(item => !skuIds.includes(item.skuId)), ...productItems] : current);
    }).catch(error => {
      setRocketError(error instanceof Error && error.message.includes("저장하지 못했습니다") ? error.message : "삭제를 저장하지 못했습니다. 다시 눌러 주세요.");
    }).finally(() => {
      setQuickDeleting(current => { const next = new Set(current); next.delete(key); return next; });
    });
    quickDeleteQueue.current = request;
  }, []);
  const bulkDelete = useCallback((selectedItems: RocketPendingItem[], productCount: number) => {
    if (!selectedItems.length || bulkDeleting || quickDeleting.size || undoingQuickDelete) return;
    const skuIds = selectedItems.map(item => item.skuId);
    const selectedSkuIds = new Set(skuIds);
    setBulkDeleting(true);
    setRocketError("");
    const request = quickDeleteQueue.current.then(async () => {
      const response = await fetch("/api/wms/rocket-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds, deleted: true }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error || "선택 상품 삭제를 저장하지 못했습니다.");
      setRocketItems(current => current ? current.filter(item => !selectedSkuIds.has(item.skuId)) : current);
      setDeletedRocketItems(current => current ? [...current.filter(item => !selectedSkuIds.has(item.skuId)), ...selectedItems] : current);
      setQuickSelectedProducts(new Set());
      setLastDeleted({ name: `${productCount.toLocaleString()}개 묶음`, skuIds });
    }).catch(error => {
      setRocketError(error instanceof Error && error.message.includes("저장하지 못했습니다") ? error.message : "선택 상품 삭제를 저장하지 못했습니다. 다시 눌러 주세요.");
    }).finally(() => setBulkDeleting(false));
    quickDeleteQueue.current = request;
  }, [bulkDeleting, quickDeleting, undoingQuickDelete]);
  const undoQuickDelete = useCallback(() => {
    if (!lastDeleted || undoingQuickDelete) return;
    const target = lastDeleted;
    setUndoingQuickDelete(true);
    setRocketError("");
    const request = quickDeleteQueue.current.then(async () => {
      const response = await fetch("/api/wms/rocket-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds: target.skuIds, deleted: false }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error || "되돌리기를 저장하지 못했습니다.");
      setLastDeleted(current => current?.skuIds.join("|") === target.skuIds.join("|") ? null : current);
      setDeletedRocketItems(current => current ? current.filter(item => !target.skuIds.includes(item.skuId)) : current);
      void loadRocketItems();
    }).catch(error => {
      setRocketError(error instanceof Error && error.message.includes("저장하지 못했습니다") ? error.message : "되돌리기를 저장하지 못했습니다. 다시 눌러 주세요.");
    }).finally(() => setUndoingQuickDelete(false));
    quickDeleteQueue.current = request;
  }, [lastDeleted, undoingQuickDelete, loadRocketItems]);
  const reloadRocketItems = useCallback(() => {
    void loadRocketItems();
    if (deletedOpenedRef.current) void loadDeletedRocketItems();
  }, [loadRocketItems, loadDeletedRocketItems]);
  const [manualExclusions, setManualExclusions] = useState<Record<string, ReregistrationExclusion> | null>(null);
  const [exclusionError, setExclusionError] = useState("");
  const [savingExclusion, setSavingExclusion] = useState("");
  const [exclusionReasons, setExclusionReasons] = useState<Record<string, string>>({});
  const [exclusionMemos, setExclusionMemos] = useState<Record<string, string>>({});
  const [openTiers, setOpenTiers] = useState<Record<string, boolean>>({});
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [snapshot, setSnapshot] = useState<WimsRegistrationSnapshot | null>(null);
  const [query, setQuery] = useState("");
  // 2026-11-04 "등록 진행 중" 목록은 길어서 기본으로 접어 둔다. 검색어를 넣으면 자동으로 펼친다.
  const [progressOpen, setProgressOpen] = useState(false);
  // 2026-11-04 "반려 · 보완 후 재등록" 목록도 기본 접힘. 검색어를 넣으면 자동으로 펼친다.
  const [rejectedOpen, setRejectedOpen] = useState(false);
  const [status, setStatus] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [photoStates, setPhotoStates] = useState<Record<string, PhotoState>>({});
  const photoStatesRef = useRef(photoStates);
  // 2026-11-04 '검색 멈춤': 모델별 검색 번호. 멈추면 번호가 바뀌어, 늦게 도착한 검색 결과는 버린다.
  const photoSearchTokens = useRef<Record<string, number>>({});
  photoStatesRef.current = photoStates;
  /** 새로고침 뒤 폴더 권한이 아직 없을 때 "저장된 결과가 있다"는 안내용 (모델명 → 선택 사진 수). */
  const [savedHints, setSavedHints] = useState<Record<string, number>>({});
  const [viewer, setViewer] = useState<{ model: string; index: number } | null>(null);
  const [deletingPhotos, setDeletingPhotos] = useState("");
  /** 모델별로 화면에 그리는 사진 수. 큰 원본 사진을 한 번에 수백 장 그리면 느려서 60장씩 늘린다. */
  const [shownCounts, setShownCounts] = useState<Record<string, number>>({});
  const [detailChoices, setDetailChoices] = useState<Record<string, string>>({});
  const [brokenPhotoIds, setBrokenPhotoIds] = useState<Set<string>>(new Set());
  // 2026-10-23 사진 드래그 선택: 끌고 있는 네모 영역(화면 좌표)과 20장 초과 안내.
  const [dragBox, setDragBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [dragNotice, setDragNotice] = useState("");
  const [folderDiag, setFolderDiag] = useState<Record<string, { loading: boolean; rows: FolderInspectRow[]; error?: string }>>({});
  const [showHiddenPhotos, setShowHiddenPhotos] = useState<Record<string, boolean>>({});
  const savedSearchJson = useRef<Record<string, string>>({});

  // 재등록 대상·영구제외는 모델 단위로 판단한다: 옵션 하나라도 1차·2차면 모델 전체 대상,
  // 옵션 하나라도 영구제외(가품·금은시세)면 그 모델은 항상 제외한다(영구제외가 우선).
  const { reregisterModelKeys, excludedModelKeys } = useMemo(() => {
    const target = new Set<string>();
    const excluded = new Set<string>();
    for (const item of items) {
      const key = namedModelGroupKey(item);
      if (!key) continue;
      if (isReregistrationTier(item)) target.add(key);
      if (isPermanentlyExcluded(item)) excluded.add(key);
    }
    for (const key of Object.keys(manualExclusions || {})) excluded.add(key);
    return { reregisterModelKeys: target, excludedModelKeys: excluded };
  }, [items, manualExclusions]);

  // 2026-10-22: 탭별 모델 묶음(같은 모델의 제품DB 옵션도 함께 보여 모델 전체를 재등록한다).
  const { otherModelKeys, stoppedModelKeys } = useMemo(() => {
    const other = new Set<string>(), stopped = new Set<string>();
    for (const item of items) {
      const key = namedModelGroupKey(item);
      if (!key) continue;
      const tab = sourceTabOf(item);
      if (tab === TAB_OTHER) other.add(key);
      if (tab === TAB_STOPPED || (!tab && isSalesStopped(item))) stopped.add(key);
    }
    return { otherModelKeys: other, stoppedModelKeys: stopped };
  }, [items]);

  const isReregistrationTarget = useCallback((item: ProductCatalogItem) => {
    const key = namedModelGroupKey(item);
    if (!manualExclusions || (key && excludedModelKeys.has(key))) return false;
    return key ? reregisterModelKeys.has(key) : isReregistrationTier(item);
  }, [reregisterModelKeys, excludedModelKeys, manualExclusions]);

  const loadExclusions = useCallback(async () => {
    try {
      const response = await fetch("/api/wms/reregistration-exclusions", { cache: "no-store" });
      if (!response.ok) throw new Error("재등록 제외 목록을 읽지 못했습니다.");
      const data = await response.json();
      setManualExclusions(data.entries || {});
      setExclusionError("");
    } catch {
      setManualExclusions(null);
      setExclusionError("재등록 제외 목록을 읽지 못해 등록 준비를 중단했습니다. 새로고침해 주세요.");
    }
  }, []);

  async function changeExclusion(modelName: string, reason: string | null) {
    setSavingExclusion(modelName);
    setExclusionError("");
    try {
      const response = await fetch("/api/wms/reregistration-exclusions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelName, reason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "재등록 제외 상태를 저장하지 못했습니다.");
      setManualExclusions(data.entries);
      if (reason !== null) {
        try {
          const prepared = JSON.parse(window.localStorage.getItem(REREGISTRATION_PREP_KEY) || "null");
          if (clean(prepared?.modelName) === clean(modelName)) window.localStorage.removeItem(REREGISTRATION_PREP_KEY);
        } catch {}
      }
    } catch (error) {
      setExclusionError(error instanceof Error ? error.message : "재등록 제외 상태를 저장하지 못했습니다.");
    } finally { setSavingExclusion(""); }
  }

  const loadCatalog = useCallback(async (activeRef?: { current: boolean }) => {
    setLoading(true);
    setError("");
    // 2026-10-21: 열 때마다 제품DB 전체를 다시 읽는 동안 빈 화면이었다 → 마지막으로 본 목록을 먼저 보여 주고, 새 자료가 오면 바꾼다.
    let freshArrived = false;
    void readLastView<{ items: typeof items; configured: boolean }>("product-registration-catalog").then(cached => {
      if (freshArrived || !cached?.data?.items?.length || (activeRef && !activeRef.current)) return;
      setItems(current => current.length ? current : cached.data.items);
      setConfigured(current => current || cached.data.configured);
    });
    try {
      const response = await fetch("/api/wms/product-registration-catalog", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "상품 연결 대장을 읽지 못했습니다.");
      freshArrived = true;
      if (Array.isArray(data.items)) void saveLastView("product-registration-catalog", { items: data.items, configured: Boolean(data.configured) });
      if (!activeRef || activeRef.current) {
        setItems(Array.isArray(data.items) ? data.items : []);
        setConfigured(Boolean(data.configured));
        setSnapshot(readSnapshot());
      }
    } catch (cause) {
      if (!activeRef || activeRef.current) setError(cause instanceof Error ? cause.message : "상품 연결 대장을 읽지 못했습니다.");
    } finally {
      if (!activeRef || activeRef.current) setLoading(false);
    }
  }, []);

  // 등록도우미에서 돌아오거나(?status=reregister&model=…) 뒤로 가기로 와도 보던 상태·검색어를 되살린다.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    let saved: { status?: string; query?: string } = {};
    try { saved = JSON.parse(window.sessionStorage.getItem(VIEW_KEY) || "{}"); } catch {}
    const model = params.get("model")?.trim();
    // 기본은 '전체 상태'. 예전에 고른 '재등록 필요'를 되살리면 검색해도 대부분 안 나와서 되살리지 않는다.
    const nextStatus = params.get("status") || saved.status;
    if (nextStatus && !MODEL_LIST_STATUSES.has(nextStatus)) setStatus(nextStatus);
    if (model) setQuery(model);
    else if (saved.query) setQuery(saved.query);
  }, []);
  useEffect(() => {
    try { window.sessionStorage.setItem(VIEW_KEY, JSON.stringify({ status, query })); } catch {}
  }, [status, query]);

  useEffect(() => {
    const active = { current: true };
    void loadCatalog(active);
    void loadExclusions();
    return () => { active.current = false; };
  }, [loadCatalog, loadExclusions]);

  useEffect(() => {
    let lastRefresh = 0;
    const refreshCatalog = () => {
      // 탭을 오갈 때마다 Sheets를 읽지 않고, 20초 이상 지난 경우에만 다시 읽는다.
      if (Date.now() - lastRefresh < 20_000) return;
      lastRefresh = Date.now();
      void loadCatalog();
    };
    const refreshSnapshot = () => setSnapshot(readSnapshot());
    window.addEventListener("focus", refreshCatalog);
    window.addEventListener("focus", refreshSnapshot);
    window.addEventListener("storage", refreshSnapshot);
    return () => {
      window.removeEventListener("focus", refreshCatalog);
      window.removeEventListener("focus", refreshSnapshot);
      window.removeEventListener("storage", refreshSnapshot);
    };
  }, [loadCatalog]);

  useEffect(() => {
    // 전체 상태에서 검색할 때도 Wing 상품을 함께 찾는다(등록상품ID 검색 등).
    if (rocketItems || (status !== "rocket-new" && !(status === "all" && query.trim()))) return;
    void loadRocketItems();
  }, [status, query, rocketItems, loadRocketItems]);

  const filteredItems = useMemo(() => {
    const needle = clean(query);
    if (status === "rocket-new") {
      return (rocketItems || []).filter(item => !needle
        || searchTextOf(item).includes(needle));
    }
    const wingMatches = status === "all" && needle ? (rocketItems || []).filter(item => searchTextOf(item).includes(needle)) : [];
    return [...items.filter(item => {
      const wims = snapshot ? findWimsRow(item, snapshot.rows) : null;
      const searchable = searchTextOf(item);
      const matchesQuery = !needle || searchable.includes(needle);
      const reregistration = isReregistrationTarget(item);
      const inDb = !sourceTabOf(item);
      const rocketPending = inDb && !isRocketRegistered(item);
      const modelKey = namedModelGroupKey(item) || "";
      const matchesStatus = status === "all"
        || (status === "pending" && inDb && !item.skuId)
        || (status === "issued" && inDb && Boolean(item.skuId))
        || (status === "wims" && Boolean(wims))
        || (status === "reregister" && reregistration)
        || (status === "other-rereg" && otherModelKeys.has(modelKey) && !excludedModelKeys.has(modelKey))
        || (status === "stopped" && stoppedModelKeys.has(modelKey) && !excludedModelKeys.has(modelKey))
        || (status === "rocket-pending" && rocketPending);
      return matchesQuery && matchesStatus;
    }), ...wingMatches].sort((a, b) => (Number(b.cumulativeInbound) || 0) - (Number(a.cumulativeInbound) || 0)
      || Number(isReregistrationTarget(b)) - Number(isReregistrationTarget(a)));
  }, [items, rocketItems, query, snapshot, status, isReregistrationTarget, excludedModelKeys, otherModelKeys, stoppedModelKeys]);

  /** 모델명 기준 전체 모델 묶음(검색·상태 필터와 무관). */
  const allModelGroups = useMemo(() => {
    const map = new Map<string, ProductCatalogItem[]>();
    // 로켓 미등록 상품도 같은 모델 묶음으로 쓴다(제품DB에 같은 모델이 있으면 한 묶음).
    for (const item of [...items, ...(rocketItems || [])]) {
      const key = namedModelGroupKey(item);
      if (key) map.set(key, [...(map.get(key) || []), item]);
    }
    return new Map([...map].map(([key, groupItems]) => {
      const representative = groupItems[0];
      return [key, {
        key,
        modelName: representative?.modelName || "모델명 없음",
        productName: representative ? resolveDisplayNameAndOption(representative.productName || "", representative.optionLabel).name : "상품명 없음",
        items: groupItems,
        topInbound: Math.max(0, ...groupItems.map(item => Number(item.cumulativeInbound) || 0)),
      } satisfies ModelGroup];
    }));
  }, [items, rocketItems]);

  // 반려·진행 중인 모델은 위쪽 섹션에만 띄우고 아래 목록에서는 뺀다(위아래 중복 방지).
  const { stagedGroups, stagedKeys, unmatchedRejectedRows } = useMemo(() => {
    const groups = [...allModelGroups.values()];
    const wimsByGroup = new Map<string, WimsRegistrationRow[]>();
    const unmatched: WimsRegistrationRow[] = [];
    for (const row of snapshot?.rows || []) {
      const exact = groups.filter(group => compactSku(row.modelSku) && group.items.some(item => compactSku(item.modelSku) === compactSku(row.modelSku)));
      const number = modelNumberOf(row.modelSku);
      const targets = exact.length ? exact : number ? groups.filter(group => modelNumberOf(group.modelName) === number || group.items.some(item => modelNumberOf(item.modelSku) === number)) : [];
      if (!targets.length) { if (row.status === "rejected") unmatched.push(row); continue; }
      for (const group of targets) wimsByGroup.set(group.key, [...(wimsByGroup.get(group.key) || []), row]);
    }
    const needle = clean(query);
    const matchesQuery = (group: ModelGroup, rows: WimsRegistrationRow[]) => !needle
      || group.items.some(item => searchTextOf(item).includes(needle))
      || rows.some(row => [row.productName, row.modelSku].map(clean).join(" ").includes(needle));
    const staged: StagedGroup[] = [];
    const keys = new Set<string>();
    for (const group of groups) {
      if (excludedModelKeys.has(group.key)) continue;
      const stage = stageOf(group, wimsByGroup.get(group.key) || []);
      if (!stage) continue;
      keys.add(group.key);
      if (matchesQuery(group, stage.wimsRows)) staged.push(stage);
    }
    staged.sort((a, b) => a.step - b.step || b.group.topInbound - a.group.topInbound);
    return {
      stagedGroups: staged,
      stagedKeys: keys,
      unmatchedRejectedRows: unmatched.filter(row => !needle || [row.productName, row.modelSku].map(clean).join(" ").includes(needle)),
    };
  }, [allModelGroups, snapshot, query, excludedModelKeys]);
  const rejectedGroups = useMemo(() => stagedGroups.filter(stage => stage.kind === "rejected"), [stagedGroups]);
  const progressGroups = useMemo(() => stagedGroups.filter(stage => stage.kind === "progress"), [stagedGroups]);

  /**
   * 2026-10-22 사용자 확정
   * - 판매중지: 링크가 죽어서 같은 노출상품ID를 쓰는 옵션 전부가 재등록 대상 → 그 옵션을 모두(제품DB·실적저조 등) 한 묶음으로.
   * - 실적저조·그 외 재등록: 링크는 살아 있고 다른 옵션은 정상 입고 중이라 그 탭의 SKU만.
   *   단, 같은 노출상품ID(또는 같은 모델)가 판매중지에도 있으면 판매중지 쪽에 모두 나오고 여기서는 뺀다.
   */
  const tabGroups = useMemo(() => {
    const stoppedIds = new Set(items.filter(isStoppedItem).map(exposedProductIdOf).filter(Boolean));
    const stoppedSkus = new Set(items.filter(isStoppedItem).map(item => clean(item.skuId)).filter(Boolean));
    const inStopped = (item: ProductCatalogItem) => isStoppedItem(item) || stoppedSkus.has(clean(item.skuId))
      || (Boolean(exposedProductIdOf(item)) && stoppedIds.has(exposedProductIdOf(item)));
    const toGroups = (list: ProductCatalogItem[]) => {
      const map = new Map<string, ProductCatalogItem[]>();
      for (const item of list) {
        const key = namedModelGroupKey(item) || `sku:${item.skuId}`;
        map.set(key, [...(map.get(key) || []), item]);
      }
      return [...map].map(([key, groupItems]) => ({
        key, modelName: groupItems[0]?.modelName || "모델명 없음",
        productName: groupItems[0] ? resolveDisplayNameAndOption(groupItems[0].productName || "", groupItems[0].optionLabel).name : "상품명 없음",
        items: groupItems, topInbound: Math.max(0, ...groupItems.map(item => Number(item.cumulativeInbound) || 0)),
      } satisfies ModelGroup));
    };
    const tabOf = (item: ProductCatalogItem) => sourceTabOf(item) === TAB_LOW_LEGACY ? TAB_LOW : sourceTabOf(item);
    return {
      stopped: toGroups(items.filter(inStopped)),
      low: toGroups(items.filter(item => tabOf(item) === TAB_LOW && !inStopped(item))),
      other: toGroups(items.filter(item => tabOf(item) === TAB_OTHER && !inStopped(item))),
    };
  }, [items]);

  const summary = useMemo(() => {
    const dbItems = items.filter(item => !sourceTabOf(item));
    const countModels = (keys: Set<string>) => [...keys].filter(key => !excludedModelKeys.has(key) && !stagedKeys.has(key)).length;
    return {
    total: dbItems.length,
    issued: dbItems.filter(item => item.skuId).length,
    pending: dbItems.filter(item => !item.skuId).length,
    models: new Set(dbItems.map(item => item.modelName).filter(Boolean)).size,
    otherModels: tabGroups.other.filter(group => !excludedModelKeys.has(group.key) && !stagedKeys.has(group.key)).length,
    reregisterModels: tabGroups.low.filter(group => !excludedModelKeys.has(group.key) && !stagedKeys.has(group.key)).length,
    reregisterCandidates: items.filter(item => isReregistrationTarget(item)).length,
    rocketPending: dbItems.filter(item => !isRocketRegistered(item)).length,
    stoppedModels: tabGroups.stopped.filter(group => !excludedModelKeys.has(group.key) && !stagedKeys.has(group.key)).length,
  };
  }, [items, isReregistrationTarget, excludedModelKeys, stagedKeys, tabGroups]);

  // 그 외 재등록 목록이 비어 선택지를 숨겼는데 예전에 그 목록을 보던 상태가 남아 있으면 '전체 상태'로 돌린다.
  useEffect(() => {
    if (status === "other-rereg" && items.length > 0 && summary.otherModels === 0) setStatus("all");
  }, [status, items.length, summary.otherModels]);

  const reregistrationGroups = useMemo(() => {
    if (status === "reregister" || status === "other-rereg" || status === "stopped") {
      const needle = clean(query);
      const list = status === "stopped" ? tabGroups.stopped : status === "other-rereg" ? tabGroups.other : tabGroups.low;
      return list.filter(group => !excludedModelKeys.has(group.key) && !stagedKeys.has(group.key)
        && (!needle || group.items.some(item => searchTextOf(item).includes(needle))))
        .sort((a, b) => b.topInbound - a.topInbound);
    }
    const matchedKeys = new Set<string>();
    for (const item of filteredItems) {
      const key = namedModelGroupKey(item);
      if (key && !stagedKeys.has(key)) matchedKeys.add(key);
    }
    return [...matchedKeys].map(key => allModelGroups.get(key)).filter((group): group is ModelGroup => Boolean(group))
      // 같은 입고량(로켓 미등록은 모두 0)이면 쿠팡 발주가능상태 "정상"인 모델을 먼저 보여준다.
      .sort((a, b) => b.topInbound - a.topInbound
        || Number(b.items.some(item => item.orderableStatus === "정상")) - Number(a.items.some(item => item.orderableStatus === "정상")));
  }, [filteredItems, allModelGroups, stagedKeys, status, query, tabGroups, excludedModelKeys]);
  const unnamedItems = useMemo(() => filteredItems.filter(item => !namedModelGroupKey(item)), [filteredItems]);
  const [groupLimit, setGroupLimit] = useState(100);
  useEffect(() => { setGroupLimit(100); }, [status, query]);

  /** 2026-12-11 상세페이지 후보를 이 모델 것으로만 좁히는 이름들: 모델명·모델SKU의 모델번호·SKU ID(현재·과거). */
  // 저장된 검색 되살리기(useCallback)에서도 최신 목록을 쓰도록 ref로 읽는다.
  const photoKeySource = useRef({ items, snapshot });
  photoKeySource.current = { items, snapshot };
  function photoModelKeys(modelName: string, relatedItems?: ProductCatalogItem[]) {
    const model = clean(modelName);
    const source = photoKeySource.current;
    const related = relatedItems?.length ? relatedItems : source.items.filter(item => clean(item.modelName) === model);
    const modelSkus = new Set(related.map(item => clean(item.modelSku)).filter(Boolean));
    const history = (source.snapshot?.rows || []).filter(row => modelSkus.has(clean(row.modelSku))).map(row => row.skuId);
    return [...new Set([
      modelName,
      ...related.map(item => clean(item.modelSku).match(/^[a-z]{2,3}\d+/i)?.[0] || ""),
      ...related.map(item => item.skuId),
      ...history,
    ].map(value => String(value || "").trim()).filter(value => value.length >= 4 && !/^wing:/i.test(value)))];
  }

  async function toHits(found: LocalPhoto[], selectedIds: Set<string>, modelKeys: string[] = []): Promise<PhotoHit[]> {
    // 사진 종류 확인(파일 앞부분 읽기)을 한 장씩 차례로 하면 구글드라이브 폴더에서 수십 장이 줄줄이 기다린다 → 8장씩 동시에.
    setPhotoSearchStage(`사진 ${found.length}장 파일 읽는 중`);
    const hits: PhotoHit[] = new Array(found.length);
    let next = 0;
    const worker = async () => {
      while (next < found.length) {
        const index = next++;
        const hit = found[index];
        const preview = URL.createObjectURL(hit.file);
        photoUrls.current.push(preview);
        const identity = await identifyPhoto(hit.id, hit.file, modelKeys);
        if (identity.otherModelDetail) { noteScanIssue(hit.id, "다른 모델 상세페이지라 제외(경로에 이 모델명·SKU ID 없음)"); continue; }
        hits[index] = { ...hit, fileName: hit.name, preview, selected: identity.kind !== "detail" && selectedIds.has(hit.id), identity };
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, found.length) }, worker));
    return sortPhotoHits(hits.filter(Boolean));
  }

  function sortPhotoHits(hits: PhotoHit[]): PhotoHit[] {
    return hits.sort((a, b) => photoPriority(a.identity.kind) - photoPriority(b.identity.kind) || a.id.localeCompare(b.id, "ko"));
  }

  // 저장해 둔 검색 결과(경로·선택·분석용·단계)를 검색 없이 다시 연다. 파일이 모두 사라졌으면 null.
  const restoreSavedSearch = useCallback(async (model: string): Promise<PhotoState | null> => {
    const saved = await loadPhotoSearch(model);
    if (!saved?.hits.length) return null;
    // 빠르게 되살리려고 1차 사진과 고른 사진만 다시 연다. 2·3·4차는 필요하면 버튼으로 다시 연다.
    const firstTier = FOLDER_TIER_LABELS[1];
    const picked = new Set(saved.selectedIds);
    // 기존 상세페이지 후보도 함께 연다 — 빼면 등록 준비 때 "기존상세페이지 사용"이 사라진다.
    // 상세페이지는 대부분 "모델명.jpg"·"SKU.jpg"라 이름으로는 알 수 없어서, 검색 때 긴 이미지로 판별한 사진을 저장해 두고 그대로 다시 연다.
    const details = new Set(saved.detailIds || []);
    const quick = saved.hasFolders === false ? saved.hits : saved.hits.filter(hit => hit.matchedBy.includes(firstTier) || picked.has(hit.id) || details.has(hit.id) || /상세|detail/i.test(hit.id));
    const found = await openSavedPhotos(quick.length ? quick : saved.hits.slice(0, 60));
    if (!found.length) return null;
    const selectedIds = new Set(saved.selectedIds.slice(0, MAX_SELECTED_PHOTOS));
    const hits = await toHits(found, selectedIds, photoModelKeys(model));
    return {
      loading: false,
      hits,
      analysisId: hits.some(hit => hit.selected && hit.id === saved.analysisId) ? saved.analysisId : "",
      level: saved.hasFolders === false ? (saved.level ?? FULL_SEARCH_LEVEL) : 1,
      grouped: saved.grouped ?? true,
      hasFolders: saved.hasFolders ?? true,
      hiddenIds: saved.hiddenIds || [],
      visualGroups: saved.visualGroups || {},
      photoDecisions: saved.photoDecisions || {},
      source: "저장된 검색 결과",
    };
  }, []);

  // 검색 결과·선택이 바뀔 때마다 이 브라우저에 경로만 저장 → 새로고침·화면 이동 후에도 다시 검색하지 않는다.
  useEffect(() => {
    for (const [model, state] of Object.entries(photoStates)) {
      if (state.loading || !state.hits.length) continue;
      const saved = { hits: state.hits.map(hit => ({ id: hit.id, matchedBy: hit.matchedBy })), selectedIds: state.hits.filter(hit => hit.selected).map(hit => hit.id), analysisId: state.analysisId, level: state.level, grouped: state.grouped, hasFolders: state.hasFolders, hiddenIds: state.hiddenIds || [], detailIds: state.hits.filter(hit => hit.identity.kind === "detail").map(hit => hit.id), visualGroups: state.visualGroups || {}, photoDecisions: state.photoDecisions || {} };
      const json = JSON.stringify(saved);
      if (savedSearchJson.current[model] === json) continue;
      savedSearchJson.current[model] = json;
      void savePhotoSearch(model, { ...saved, savedAt: new Date().toISOString() }).catch(() => {});
    }
  }, [photoStates]);

  // 재등록 묶음을 열면 저장된 결과를 자동으로 되살린다. 폴더 권한은 클릭 없이 요청할 수 없으므로,
  // 권한이 아직 없으면 안내만 표시하고 "이 모델 사진 검색"을 누를 때 검색 없이 불러온다.
  // 위쪽 반려·진행 카드(등록파일 생성·검수중 등)에 있는 모델도 똑같이 되살린다 — 예전에는 아래 목록만 되살려
  // 등록도우미에서 다시 사진선택으로 오면 고른 화면 대신 "사진검색" 버튼만 보였다.
  const restoreTargets = useMemo(() => {
    const seen = new Set<string>();
    return [...stagedGroups.map(stage => stage.group), ...reregistrationGroups].filter(group => {
      if (!group.modelName || seen.has(group.modelName)) return false;
      seen.add(group.modelName);
      return true;
    });
  }, [stagedGroups, reregistrationGroups]);
  // 되살리는 중인 모델. 목록이 다시 계산돼도(제품DB 새로고침 등) 진행 중인 되살리기를 버리고 처음부터 다시 하지 않는다.
  const restoringModels = useRef(new Set<string>());
  useEffect(() => {
    if ((!MODEL_LIST_STATUSES.has(status) && status !== "rocket-new") || !restoreTargets.length) return;
    // 사진이 커서(1장 약 8MB) 여러 모델을 한꺼번에 되살리면 화면이 느려진다 — 3개 모델 이하일 때만 자동으로 연다.
    const autoOpen = restoreTargets.length <= 3;
    void (async () => {
      const ready = await photoFolderReady().catch(() => false);
      for (const group of restoreTargets) {
        const model = group.modelName;
        if (photoStatesRef.current[model] || restoringModels.current.has(model)) continue;
        if (!ready || !autoOpen) {
          const saved = await loadPhotoSearch(model).catch(() => undefined);
          if (saved?.hits.length) setSavedHints(current => ({ ...current, [model]: saved.selectedIds.length }));
          continue;
        }
        restoringModels.current.add(model);
        setPhotoStates(current => current[model] ? current : { ...current, [model]: { loading: true, hits: [], analysisId: "", level: 1, grouped: false, hasFolders: false } });
        const restored = await restoreSavedSearch(model).catch(() => null);
        restoringModels.current.delete(model);
        setPhotoStates(current => {
          if (current[model] && !current[model].loading) return current;
          if (restored) return { ...current, [model]: restored };
          const next = { ...current };
          delete next[model];
          return next;
        });
      }
    })();
  }, [status, restoreTargets, restoreSavedSearch]);

  /**
   * 사진 폴더 정보는 이제 제품DB '사진폴더(확정)' 열(연결표 v8 병합, 2026-09-22)에서 바로 읽는다.
   * 제품DB를 새로고침할 때 이미 받아 둔 relatedItems에서 뽑으므로 별도 요청이 필요 없다.
   */
  function fetchLinkTable(modelName: string, relatedItems: ProductCatalogItem[]): LinkTableResult {
    const folders = [...new Set(relatedItems.flatMap(related =>
      String(related.photoFolder || "").split(/\r?\n/).map(path => path.trim()).filter(Boolean)))];
    // 확정 폴더가 여러 모델을 담은 묶음 폴더일 때 하위 폴더를 좁히는 데 쓴다.
    // 모델SKU의 모델번호 부분(예: we011623-1의 모델SKU we011623RG → we011623)만 쓴다.
    const modelKeys = [...new Set([
      modelName,
      ...relatedItems.map(related => clean(related.modelSku).match(/^[a-z]{2,3}\d+/i)?.[0] || "").filter(Boolean),
    ])];
    return { folders, modelKeys };
  }

  // 한 단계의 사진을 읽는다. 1~3차 = 연결표 폴더, 4차 = 사진 폴더 전체 검색(모델명·SKU ID).
  async function loadPhotoLevel(level: number, modelName: string, relatedItems: ProductCatalogItem[], link: LinkTableResult, existing: LocalPhoto[], refresh = false) {
    if (level < FULL_SEARCH_LEVEL) return openPhotoFolders(link.folders, link.modelKeys, level as FolderTier, existing);
    const relatedModelSkus = new Set(relatedItems.map(related => clean(related.modelSku)).filter(Boolean));
    const historicalSkuIds = (snapshot?.rows || []).filter(row => relatedModelSkus.has(clean(row.modelSku))).map(row => row.skuId);
    // 2026-12-14 모델명과 사진 폴더 이름이 전혀 다른 옛 상품(m2019121 ↔ wg00413)은 카드 상품명으로도 찾는다.
    const productNames = [relatedItems[0]?.productName || ""].filter(Boolean);
    const photos = await searchPhotoFolder([modelName, ...relatedItems.map(related => related.skuId), ...historicalSkuIds], existing, refresh, productNames);
    return { photos, grouped: false };
  }

  function levelSource(level: number, hasFolders: boolean) {
    if (level >= FULL_SEARCH_LEVEL) return hasFolders ? "전체 폴더 검색까지" : "사진 폴더 전체 검색 (연결표 확정 폴더 없음)";
    return `${FOLDER_TIER_LABELS[level as FolderTier]}까지`;
  }

  /**
   * 사진을 읽는다. 연결표 폴더가 있으면 1차(확정 폴더)만 읽고, 2·3·4차는 사용자가 버튼을 눌러야 연다.
   * target(다시 검색 때 이전 단계)이 2 이상이면 그 단계까지만 차례로 읽는다. 연결표 폴더가 없으면 전체 검색.
   */
  async function loadPhotoLevels(target: number, modelName: string, relatedItems: ProductCatalogItem[], link: LinkTableResult, refresh = false) {
    const hasFolders = link.folders.length > 0;
    let found: LocalPhoto[] = [];
    let grouped = false;
    // 2026-11-04 연결표 폴더가 없으면 사진 폴더 전체를 훑기 전에 전체제품사진/01/_제품별/모델명 폴더를 이름으로 바로 연다(몇 초).
    // 찾으면 1차로 보여 주고, 더 필요하면 '더 보기'로 전체 검색을 한다.
    if (!hasFolders) {
      const direct = await openModelFolderDirect([modelName]).catch(() => []);
      if (direct.length) return { found: direct, grouped: false, level: 1, hasFolders: true };
    }
    let level = hasFolders ? 1 : FULL_SEARCH_LEVEL;
    while (true) {
      const result = await loadPhotoLevel(level, modelName, relatedItems, link, found, refresh);
      if (level === 1) grouped = result.grouped;
      found = [...found, ...result.photos];
      const next = level === 1 && !grouped ? FULL_SEARCH_LEVEL : level + 1;
      if (level >= target || next >= FULL_SEARCH_LEVEL) break;
      level = next;
    }
    return { found, grouped, level, hasFolders };
  }

  /**
   * 사진 검색. 저장된 결과가 있으면 그대로 되살리고, 없으면 연결표 1차 확정 폴더만 연다.
   * fresh(다시 검색)는 1차부터 새로 읽는다. 이미 고른 사진은 1차에 없어도 맨 뒤에 남겨 선택·분석용을 유지한다.
   */
  async function searchPhotos(item: ProductCatalogItem, relatedItems: ProductCatalogItem[] = [item], fresh = false) {
    // 사진 폴더는 모델 단위이므로 같은 모델의 옵션들이 검색 결과를 공유한다.
    const key = item.modelName || item.modelSku || item.productName;
    if (!key || photoStates[key]?.loading) return;
    const previous = photoStates[key];
    const token = (photoSearchTokens.current[key] || 0) + 1;
    photoSearchTokens.current[key] = token;
    const stopped = () => photoSearchTokens.current[key] !== token;
    setPhotoStates(current => ({ ...current, [key]: { ...(current[key] || { hits: [], analysisId: "", level: 1, grouped: false, hasFolders: false }), loading: true, error: undefined, note: undefined } }));
    try {
      const modelName = item.modelName.trim();
      if (!modelName) throw new Error("모델명이 없어 사진 검색을 진행할 수 없습니다. 모델명과 SKU 식별정보를 먼저 확인해주세요.");
      if (!fresh) {
        const restored = await restoreSavedSearch(modelName).catch(() => null);
        if (stopped()) return;
        if (restored) { setPhotoStates(current => ({ ...current, [key]: restored })); return; }
      }
      const newFolder = newModelFolders.current[modelName.toLowerCase()];
      if (newFolder) {
        const found = await openNewProductFolder(newFolder);
        if (stopped()) return;
        const keep = new Set((previous?.hits || []).filter(hit => hit.selected).map(hit => hit.id));
        const hits = await toHits(found, keep, photoModelKeys(modelName, relatedItems));
        if (stopped()) return;
        const analysisId = hits.some(hit => hit.selected && hit.id === previous?.analysisId) ? previous!.analysisId : (hits.find(hit => hit.selected)?.id || "");
        setPhotoStates(current => ({ ...current, [key]: { loading: false, hits, analysisId, level: 3, grouped: false, hasFolders: true, hiddenIds: previous?.hiddenIds || [], visualGroups: previous?.visualGroups || {}, photoDecisions: previous?.photoDecisions || {}, source: "신상품 폴더", note: found.length ? undefined : "이 폴더에 사진(jpg·png·webp)이 없습니다." } }));
        return;
      }
      const link = fetchLinkTable(modelName, relatedItems);
      setPhotoSearchStage("시작");
      // 2026-12-19 브라우저가 G: 폴더를 훑다 멈추면(30초) 서버가 구글드라이브 API로 모델명 폴더 사진을 찾아 대신 보여 준다.
      let found: LocalPhoto[]; let grouped = false; let level = 1; let hasFolders = false; let viaServer = false;
      let localTimer: ReturnType<typeof setTimeout> | undefined;
      const localSlow = new Promise<never>((_, reject) => { localTimer = setTimeout(() => reject(new Error(`브라우저 폴더 검색이 30초 넘게 끝나지 않았습니다(멈춘 단계: ${photoSearchStage}).`)), 30000); });
      try {
        ({ found, grouped, level, hasFolders } = await Promise.race([loadPhotoLevels(1, modelName, relatedItems, link, fresh), localSlow]));
        clearTimeout(localTimer);
      } catch (localError) {
        clearTimeout(localTimer);
        if (stopped()) return;
        setPhotoSearchStage("구글드라이브 서버에서 사진 찾기");
        console.error(`브라우저 사진검색 실패 ${modelName} (단계: ${photoSearchStage}), 서버 검색으로 대체:`, localError);
        const fromServer = await fetchDrivePhotos(modelName).catch(serverError => { console.error("서버 사진검색 실패:", serverError); return [] as LocalPhoto[]; });
        if (!fromServer.length) throw localError;
        found = fromServer; viaServer = true;
      }
      let slowTimer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, reject) => { slowTimer = setTimeout(() => reject(new Error(`사진 파일을 읽는 데 60초 넘게 걸려 멈췄습니다(멈춘 단계: ${photoSearchStage}). 위쪽 '사진 원본 폴더 연결'로 폴더를 다시 선택한 뒤 다시 검색해 주세요.`)), 60000); });
      const keepSelected = new Set((previous?.hits || []).filter(hit => hit.selected).map(hit => hit.id));
      const foundIds = new Set(found.map(hit => hit.id));
      const keptSelected = (previous?.hits || []).filter(hit => hit.selected && !foundIds.has(hit.id));
      if (stopped()) return;
      const hits = sortPhotoHits([...await Promise.race([toHits(found, keepSelected, photoModelKeys(modelName, relatedItems)), slow]), ...keptSelected]);
      clearTimeout(slowTimer);
      if (stopped()) return;
      const analysisId = hits.some(hit => hit.selected && hit.id === previous?.analysisId) ? previous!.analysisId : "";
      const recovered = found.some(photo => photo.matchedBy.includes("1차 · 이동된 모델 폴더"));
      const note = viaServer ? "내 PC 폴더(G:)가 느려 구글드라이브 서버에서 모델명 폴더 사진을 대신 찾았습니다." : recovered ? "폴더 통합 후 이동된 모델 폴더에서 사진을 찾았습니다. 제품DB의 확정 폴더 경로는 옛 경로입니다." : hasFolders && !found.length ? "1차 확정 폴더에서 사진을 찾지 못했습니다. 아래 버튼으로 범위를 넓혀 주세요." : undefined;
      setPhotoStates(current => ({ ...current, [key]: { loading: false, hits, analysisId, level, grouped, hasFolders, hiddenIds: previous?.hiddenIds || [], visualGroups: previous?.visualGroups || {}, photoDecisions: previous?.photoDecisions || {}, source: recovered ? "1차 · 이동된 모델 폴더" : levelSource(level, hasFolders), note } }));
    } catch (cause) {
      if (stopped()) return;
      console.error(`사진검색 실패 ${key} (단계: ${photoSearchStage}):`, cause);
      setPhotoStates(current => ({ ...current, [key]: { loading: false, hits: [], analysisId: "", level: 1, grouped: false, hasFolders: false, error: cause instanceof Error ? cause.message : "사진 후보를 찾지 못했습니다." } }));
    }
  }

  // "더 보기": 다음 단계 사진을 뒤에 붙인다. 이미 고른 사진·분석용은 그대로 둔다.
  async function expandPhotos(item: ProductCatalogItem, relatedItems: ProductCatalogItem[]) {
    const key = item.modelName;
    const state = photoStates[key];
    const level = state ? nextPhotoLevel(state) : 0;
    if (!state || !level || state.loading) return;
    const token = (photoSearchTokens.current[key] || 0) + 1;
    photoSearchTokens.current[key] = token;
    const stopped = () => photoSearchTokens.current[key] !== token;
    setPhotoStates(current => ({ ...current, [key]: { ...current[key], loading: true, error: undefined, note: undefined } }));
    try {
      const link = fetchLinkTable(key.trim(), relatedItems);
      const result = await loadPhotoLevel(level, key.trim(), relatedItems, link, state.hits);
      const added = await toHits(result.photos, new Set(), photoModelKeys(key.trim(), relatedItems));
      if (stopped()) return;
      const note = added.length ? `${LEVEL_NAMES[level]}에서 ${added.length}장을 뒤에 추가했습니다.` : `${LEVEL_NAMES[level]}에는 추가할 사진이 없습니다.`;
      setPhotoStates(current => ({ ...current, [key]: { ...current[key], loading: false, level, hits: sortPhotoHits([...current[key].hits, ...added]), source: levelSource(level, current[key].hasFolders), note } }));
    } catch (cause) {
      if (stopped()) return;
      setPhotoStates(current => ({ ...current, [key]: { ...current[key], loading: false, error: cause instanceof Error ? cause.message : "사진을 더 찾지 못했습니다." } }));
    }
  }

  // 2026-11-04 검색 멈춤: 지금까지 찾은 사진은 그대로 두고 검색만 끝낸다(바로 등록 준비 가능).
  function stopPhotoSearch(key: string) {
    photoSearchTokens.current[key] = (photoSearchTokens.current[key] || 0) + 1;
    setPhotoStates(current => current[key] ? { ...current, [key]: { ...current[key], loading: false, note: current[key].hits.length ? "사진 검색을 멈췄습니다. 지금까지 찾은 사진으로 등록 준비할 수 있습니다." : "사진 검색을 멈췄습니다." } } : current);
  }

  // 검색 초기화: 화면과 이 브라우저에 저장된 결과·선택·분석용·단계를 모두 지워 검색 전 상태로 되돌린다.
  async function resetPhotoSearch(model: string) {
    if (!window.confirm(`${model}의 사진 검색 결과와 선택을 모두 지우고 처음 상태로 되돌릴까요?\n(사진 파일은 지워지지 않습니다.)`)) return;
    await clearPhotoSearch(model).catch(() => {});
    delete savedSearchJson.current[model];
    setPhotoStates(current => { const next = { ...current }; delete next[model]; return next; });
    setSavedHints(current => { const next = { ...current }; delete next[model]; return next; });
    setViewer(current => current?.model === model ? null : current);
  }

  // 전체 선택: 화면 순서대로 빈자리(최대 20장)만큼 선택한다. 등록도우미가 20장까지만 받는다.
  function selectAllPhotos(model: string) {
    setPhotoStates(current => {
      const state = current[model];
      if (!state) return current;
      const usable = (photo: PhotoHit) => photo.identity.kind !== "detail" && !state.hiddenIds?.includes(photo.id) && !brokenPhotoIds.has(photo.id);
      // 1000 폴더 편집본이 있으면 그것만, 없으면 보정본 폴더, 그것도 없으면 원본에서 고른다.
      const tier: PhotoTier = (["primary", "edited", "original"] as PhotoTier[]).find(candidate => state.hits.some(photo => usable(photo) && photoTier(photo.identity.kind) === candidate)) || "original";
      let room = MAX_SELECTED_PHOTOS - state.hits.filter(photo => photo.selected).length;
      const selectedHits = state.hits.map(photo => !usable(photo) || photoTier(photo.identity.kind) !== tier || photo.selected || room <= 0 ? photo : (room--, { ...photo, selected: true }));
      const analysisId = selectedHits.some(photo => photo.selected && photo.id === state.analysisId) ? state.analysisId : (selectedHits.find(photo => photo.selected)?.id || "");
      return { ...current, [model]: { ...state, analysisId, hits: selectedHits } };
    });
  }

  function clearPhotoSelection(model: string) {
    setPhotoStates(current => current[model] ? { ...current, [model]: { ...current[model], analysisId: "", hits: current[model].hits.map(photo => ({ ...photo, selected: false })) } } : current);
  }

  // 2026-11-10 폴더 묶음(보정본·원본)마다 그 폴더 사진만 전체 선택/해제. 선택은 최대 20장까지만 채우고 넘으면 안내한다.
  function selectTierPhotos(model: string, tier: PhotoTier, on: boolean) {
    // 모델명 폴더 칸에 따로 보여주는 사진은 아래 폴더 묶음에 넣지 않으므로 그 사진은 뺀다.
    selectPhotosWhere(model, photo => photoTier(photo.identity.kind) === tier && !modelFolderOf(photo.id, model), on);
  }

  // 2026-11-17 폴더 하나(모델명 폴더·하위 폴더)의 사진만 전체 선택/해제. 선택은 최대 20장까지만 채우고 넘으면 안내한다.
  function selectPhotosWhere(model: string, inTier: (photo: PhotoHit) => boolean, on: boolean) {
    const state = photoStatesRef.current[model];
    if (!state) return;
    const usable = (photo: PhotoHit) => photo.identity.kind !== "detail" && !state.hiddenIds?.includes(photo.id) && !brokenPhotoIds.has(photo.id);
    if (on) {
      const wanted = state.hits.filter(photo => usable(photo) && inTier(photo) && !photo.selected).length;
      const room = MAX_SELECTED_PHOTOS - state.hits.filter(photo => photo.selected).length;
      setDragNotice(wanted > room ? `사진은 최대 ${MAX_SELECTED_PHOTOS}장까지만 선택됩니다. ${Math.max(room, 0)}장만 선택했고 나머지 ${wanted - Math.max(room, 0)}장은 선택하지 않았습니다.` : "");
    } else setDragNotice("");
    setPhotoStates(current => {
      const now = current[model];
      if (!now) return current;
      let left = MAX_SELECTED_PHOTOS - now.hits.filter(photo => photo.selected).length;
      const hits = now.hits.map(photo => {
        if (!inTier(photo)) return photo;
        if (!on) return photo.selected ? { ...photo, selected: false } : photo;
        if (!usable(photo) || photo.selected || left <= 0) return photo;
        left--;
        return { ...photo, selected: true };
      });
      const analysisId = hits.some(photo => photo.selected && photo.id === now.analysisId) ? now.analysisId : (hits.find(photo => photo.selected)?.id || "");
      return { ...current, [model]: { ...now, analysisId, hits } };
    });
  }

  function hidePhoto(model: string, photoId: string, hidden: boolean) {
    setPhotoStates(current => {
      const state = current[model];
      if (!state) return current;
      const ids = new Set(state.hiddenIds || []);
      if (hidden) ids.add(photoId); else ids.delete(photoId);
      return { ...current, [model]: { ...state, hiddenIds: [...ids], analysisId: hidden && state.analysisId === photoId ? "" : state.analysisId, hits: state.hits.map(hit => hit.id === photoId && hidden ? { ...hit, selected: false } : hit) } };
    });
  }

  /**
   * 2026-10-23 불필요한 사진을 구글드라이브 동기화 폴더에서 바로 삭제한다(구글드라이브에서도 지워짐).
   * 수정 권한은 클릭 직후에만 받을 수 있어 확인창보다 먼저 요청한다.
   */
  async function deletePhotos(model: string, ids: string[]) {
    const state = photoStatesRef.current[model];
    const targets = (state?.hits || []).filter(hit => ids.includes(hit.id));
    if (!targets.length || deletingPhotos) return;
    let root: FileSystemDirectoryHandle;
    try { root = await requestPhotoDeletePermission(); } catch (error) { window.alert(error instanceof Error ? error.message : "사진 삭제 권한을 받지 못했습니다."); return; }
    const names = targets.slice(0, 5).map(hit => `· ${hit.fileName}`).join("\n") + (targets.length > 5 ? `\n외 ${targets.length - 5}장` : "");
    if (!window.confirm(`사진 ${targets.length}장을 구글드라이브에서 삭제합니다.\n\n${names}\n\n삭제할까요?`)) return;
    setDeletingPhotos(model);
    try {
      const { deleted, failed } = await deletePhotoFiles(root, targets.map(hit => hit.id));
      const gone = new Set(deleted);
      setPhotoStates(current => {
        const now = current[model];
        if (!now) return current;
        const hits = now.hits.filter(hit => !gone.has(hit.id));
        const analysisId = gone.has(now.analysisId) ? (hits.find(hit => hit.selected)?.id || "") : now.analysisId;
        return { ...current, [model]: { ...now, hits, analysisId, hiddenIds: (now.hiddenIds || []).filter(id => !gone.has(id)) } };
      });
      setViewer(current => {
        if (!current || current.model !== model) return current;
        const left = (photoStatesRef.current[model]?.hits || []).filter(hit => !gone.has(hit.id)).length;
        return left ? { ...current, index: Math.min(current.index, left - 1) } : null;
      });
      if (failed.length) window.alert(`${failed.length}장은 삭제하지 못했습니다.\n${failed.slice(0, 5).map(item => `· ${item.id.split("/").pop()} (${item.reason})`).join("\n")}`);
    } finally {
      setDeletingPhotos("");
    }
  }

  // 처음 선택한 사진이 자동으로 분석용(★)이 된다. 2026-11-10부터 사진마다 '분석용으로' 버튼으로 언제든 바꿀 수 있다.
  // 그 사진의 선택을 풀면 남은 선택 중 화면 순서상 첫 사진으로 넘어간다.
  /** 2026-11-10 분석용 사진을 언제든 바꾼다. 선택 안 된 사진이면 선택하면서 분석용으로 정한다. */
  function setAnalysisPhoto(model: string, photoId: string) {
    setPhotoStates(current => {
      const state = current[model];
      const target = state?.hits.find(photo => photo.id === photoId);
      if (!state || !target || target.identity.kind === "detail" || brokenPhotoIds.has(photoId) || state.hiddenIds?.includes(photoId)) return current;
      if (!target.selected && state.hits.filter(photo => photo.selected).length >= MAX_SELECTED_PHOTOS) return current;
      return { ...current, [model]: { ...state, analysisId: photoId, hits: state.hits.map(photo => photo.id === photoId ? { ...photo, selected: true } : photo) } };
    });
  }

  function setPhotoSelected(model: string, photoId: string, selected: boolean) {
    setPhotoStates(current => {
      const state = current[model];
      if (!state) return current;
      if (brokenPhotoIds.has(photoId) || state.hiddenIds?.includes(photoId) || state.hits.find(photo => photo.id === photoId)?.identity.kind === "detail" || (selected && state.hits.filter(photo => photo.selected).length >= MAX_SELECTED_PHOTOS)) return current;
      const hits = state.hits.map(photo => photo.id === photoId ? { ...photo, selected } : photo);
      const analysisStillSelected = hits.some(photo => photo.selected && photo.id === state.analysisId);
      const analysisId = analysisStillSelected ? state.analysisId : (hits.find(photo => photo.selected)?.id || "");
      return { ...current, [model]: { ...state, analysisId, hits } };
    });
  }

  /**
   * 2026-10-23 드래그로 사진 여러 장 선택/해제.
   * - 빈 곳이나 선택 안 된 사진에서 끌면 네모 안 사진이 선택(최대 20장), 이미 선택된 사진에서 끌기 시작하면 해제.
   * - 5px 미만 움직임은 그냥 클릭(크게 보기 등)으로 둔다. 버튼·체크박스·링크에서는 시작하지 않는다.
   * - 마우스·펜만 처리(터치는 화면 스크롤과 겹치므로 제외).
   */
  function startPhotoDrag(model: string, event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.pointerType !== "mouse" && event.pointerType !== "pen")) return;
    const target = event.target as HTMLElement;
    // 2026-10-23: 체크칸(label·input)에서도 끌기를 시작할 수 있게 했다. 5px 미만이면 그냥 클릭(체크 켜기/끄기)으로 남고, 끌었을 때만 드래그로 처리한다(끝난 뒤 클릭 한 번은 막음).
    if (target.closest("a, select, textarea, [data-no-drag]")) return;
    if (target.closest("button") && !target.closest("[data-photo-zoom]")) return;
    const container = event.currentTarget;
    const startX = event.clientX + window.scrollX;
    const startY = event.clientY + window.scrollY;
    const base = new Set((photoStatesRef.current[model]?.hits || []).filter(hit => hit.selected).map(hit => hit.id));
    const startedOn = (target.closest("[data-photo-id]") as HTMLElement | null)?.dataset.photoId;
    const removing = Boolean(startedOn && base.has(startedOn));
    let moved = false;
    let lastKey = "";

    const applyBox = (clientX: number, clientY: number) => {
      const x = clientX + window.scrollX, y = clientY + window.scrollY;
      const left = Math.min(startX, x), right = Math.max(startX, x), top = Math.min(startY, y), bottom = Math.max(startY, y);
      setDragBox({ left: left - window.scrollX, top: top - window.scrollY, width: right - left, height: bottom - top });
      const inside: string[] = [];
      container.querySelectorAll<HTMLElement>("[data-photo-id]").forEach(node => {
        const box = node.getBoundingClientRect();
        const nl = box.left + window.scrollX, nr = box.right + window.scrollX, nt = box.top + window.scrollY, nb = box.bottom + window.scrollY;
        if (nl < right && nr > left && nt < bottom && nb > top) inside.push(node.dataset.photoId || "");
      });
      const key = `${inside.join("|")}`;
      if (key === lastKey) return;
      lastKey = key;
      const chosen = new Set(base);
      let overflow = false;
      if (removing) inside.forEach(id => chosen.delete(id));
      else for (const id of inside) {
        if (chosen.has(id)) continue;
        if (chosen.size >= MAX_SELECTED_PHOTOS) { overflow = true; break; }
        chosen.add(id);
      }
      setDragNotice(overflow ? `사진은 최대 ${MAX_SELECTED_PHOTOS}장까지만 선택할 수 있어 넘는 사진은 선택하지 않았습니다.` : "");
      setPhotoStates(current => {
        const state = current[model];
        if (!state) return current;
        const hits = state.hits.map(photo => photo.selected === chosen.has(photo.id) ? photo : { ...photo, selected: chosen.has(photo.id) });
        const analysisStillSelected = hits.some(photo => photo.selected && photo.id === state.analysisId);
        const analysisId = analysisStillSelected ? state.analysisId : (hits.find(photo => photo.selected)?.id || "");
        return { ...current, [model]: { ...state, analysisId, hits } };
      });
    };

    const onMove = (move: PointerEvent) => {
      if (!moved) {
        if (Math.abs(move.clientX + window.scrollX - startX) < 5 && Math.abs(move.clientY + window.scrollY - startY) < 5) return;
        moved = true;
        document.body.style.userSelect = "none";
      }
      if (move.clientY < 60) window.scrollBy(0, -24); else if (move.clientY > window.innerHeight - 60) window.scrollBy(0, 24);
      applyBox(move.clientX, move.clientY);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.style.userSelect = "";
      setDragBox(null);
      if (moved) {
        // 드래그 끝에 사진이 '크게 보기'로 열리지 않게 이번 클릭 한 번을 막는다.
        const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        window.setTimeout(() => setDragNotice(""), 4000);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }

  const viewerState = viewer ? photoStates[viewer.model] : undefined;
  const viewerHit = viewer ? viewerState?.hits[viewer.index] : undefined;
  /** 화면 표시용 preview(blob URL)에 기대지 않고, 원본 File을 다시 읽어 강제로 저장한다.
   *  <a download>만 쓰면 파일명에 따라 일부 환경에서 다운로드 대신 새 탭 열기로 빠지는 경우가
   *  있어(2026-09-23 사용자 확인: 흐릿하게 보임 신고), 항상 확실히 저장되도록 직접 클릭시킨다. */
  function downloadOriginal(photo: PhotoHit) {
    const url = URL.createObjectURL(photo.file);
    const link = document.createElement("a");
    link.href = url;
    link.download = photo.fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  // 2026-11-30 사진선택 확대 화면에서 Ctrl+C를 누르면 지금 보이는 사진 원본을 바로 복사한다(오른쪽 마우스 '이미지 복사' 없이).
  // 크롬은 이미지 복사를 PNG만 허용하므로 PNG로 바꿔 복사하고, 이미지 Promise를 그대로 넘겨 복사 권한이 유지되게 한다.
  const [viewerCopyMessage, setViewerCopyMessage] = useState("");
  const viewerCopy = () => {
    const hit = viewer ? photoStatesRef.current[viewer.model]?.hits[viewer.index] : undefined;
    if (!hit) return;
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      setViewerCopyMessage("이 브라우저는 이미지 복사를 지원하지 않습니다. 오른쪽 마우스로 복사해 주세요.");
      return;
    }
    const makePngBlob = async (): Promise<Blob> => {
      if (hit.file.type === "image/png") return hit.file;
      const bitmap = await createImageBitmap(hit.file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas failed");
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png"));
    };
    setViewerCopyMessage("복사 중...");
    void navigator.clipboard.write([new ClipboardItem({ "image/png": makePngBlob() })])
      .then(() => setViewerCopyMessage("복사됨 — 붙여넣기(Ctrl+V) 하세요"))
      .catch(() => setViewerCopyMessage("복사하지 못했습니다. 다시 Ctrl+C를 눌러 주세요."));
  };
  const viewerCopyRef = useRef(viewerCopy);
  viewerCopyRef.current = viewerCopy;
  useEffect(() => { setViewerCopyMessage(""); }, [viewer?.model, viewer?.index]);
  useEffect(() => {
    if (!viewerCopyMessage || viewerCopyMessage === "복사 중...") return;
    const timer = window.setTimeout(() => setViewerCopyMessage(""), 2500);
    return () => window.clearTimeout(timer);
  }, [viewerCopyMessage]);
  function moveViewer(step: number) {
    setViewer(current => {
      const count = current ? photoStatesRef.current[current.model]?.hits.length || 0 : 0;
      if (!current) return current;
      return { ...current, index: Math.min(Math.max(current.index + step, 0), Math.max(count - 1, 0)) };
    });
  }
  useEffect(() => {
    if (!viewer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setViewer(null);
      else if (event.key === "ArrowLeft") moveViewer(-1);
      else if (event.key === "ArrowRight") moveViewer(1);
      else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "c") {
        // 글자를 드래그해서 선택한 상태면 평소처럼 글자 복사가 되도록 그대로 둔다.
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        viewerCopyRef.current();
      }
      else if (event.key === "Delete") {
        const hit = photoStatesRef.current[viewer.model]?.hits[viewer.index];
        if (hit) void deletePhotos(viewer.model, [hit.id]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer]);

  async function prepareModel(modelName: string, groupItems: ProductCatalogItem[]) {
    if (!manualExclusions || excludedModelKeys.has(clean(modelName))) {
      setExclusionError("제외된 모델이거나 제외 목록을 확인하지 못해 등록 준비를 진행할 수 없습니다.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    let state = photoStates[modelName];
    if (state?.loading) {
      setFolderMessage(`${modelName}: 사진 검색이 아직 끝나지 않았습니다. 끝날 때까지 기다리거나 '검색 멈춤'을 누른 뒤 등록 준비를 눌러주세요.`);
      return;
    }
    if (preparingRef.current) {
      setFolderMessage(`${preparingRef.current}: 등록 준비가 아직 진행 중입니다. 잠시 기다려주세요.`);
      return;
    }
    // 2026-10-23 사용자 요청: 등록 화면은 이 화면을 바꾸지 않고 새 탭으로 연다.
    // 크롬은 버튼을 누른 직후가 아니면 새 탭을 막을 수 있어, 준비하는 동안 쓸 빈 탭을 먼저 열어 둔다(아래 await들보다 앞).
    let registrationTab: Window | null = null;
    try { registrationTab = window.open("about:blank", "_blank"); } catch { registrationTab = null; }
    const closeRegistrationTab = () => { try { registrationTab?.close(); } catch { /* 이미 닫힘 */ } };
    // 2026-12-28 준비가 오래 걸리면 눌리지 않은 것처럼 보였다 → 버튼·아래 안내·새 탭에 진행 상황을 보여 준다.
    preparingRef.current = modelName;
    setPreparing(modelName);
    const showStep = (step: string) => {
      setPrepareStep(step);
      setFolderMessage(`${modelName}: 등록 준비 중입니다. ${step}`);
      try {
        if (registrationTab) {
          registrationTab.document.title = "등록 준비 중";
          registrationTab.document.body.textContent = `${modelName} 등록 준비 중입니다. ${step} (이 탭은 닫지 말고 기다려 주세요)`;
        }
      } catch { /* 표시만 못 해도 준비는 계속한다 */ }
    };
    const finishPreparing = () => { preparingRef.current = ""; setPreparing(""); setPrepareStep(""); };
    showStep("저장한 사진을 확인하는 중…");
    // 새로고침 뒤에는 화면의 검색 결과가 비어 있으므로, 이 브라우저에 저장해 둔 검색 결과·선택을 먼저 되살린다.
    if (!state) {
      let restoreError = "";
      const restored = await withPrepareTimeout(restoreSavedSearch(modelName), "저장해 둔 사진 검색 결과").catch(error => { restoreError = error instanceof Error ? error.message : ""; return null; });
      if (!restored) {
        finishPreparing();
        closeRegistrationTab();
        setFolderMessage(restoreError
          ? `${modelName}: ${restoreError}`
          : `${modelName}: 저장된 사진 검색 결과가 없습니다. 먼저 "사진검색"을 눌러 기존 상세페이지·보정본 여부를 확인해주세요.`);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      state = restored;
      setPhotoStates(current => ({ ...current, [modelName]: restored }));
    }
    const details = (state?.hits || []).filter(hit => hit.identity.kind === "detail" && !state?.hiddenIds?.includes(hit.id));
    const chosenDetail = detailChoices[modelName] === "none" ? undefined : details.find(hit => hit.id === detailChoices[modelName]) || details[0];
    const selectedPhotos = (state?.hits || []).filter(hit => hit.selected && !brokenPhotoIds.has(hit.id) && !state?.hiddenIds?.includes(hit.id));
    const analysisId = selectedPhotos.some(hit => hit.id === state?.analysisId) ? state?.analysisId : selectedPhotos[0]?.id;
    try {
      const skippedPhotos = await savePreparedPhotos(modelName, selectedPhotos, analysisId, (done, total) => showStep(total ? `사진 ${done}/${total}장 읽는 중…` : "등록 화면을 여는 중…"));
      showStep("등록 화면을 여는 중…");
      let skippedDetail = "";
      // 다시 열 때 기존 상세페이지 후보를 못 찾았으면, 전에 골라 둔 상세페이지를 지우지 않고 그대로 둔다.
      // ("사용하지 않음"을 고른 경우에만 비운다.)
      const keepPrevious = !chosenDetail && detailChoices[modelName] !== "none" && Boolean(await loadPreparedDetail(modelName).catch(() => null));
      if (!keepPrevious) skippedDetail = await withPrepareTimeout(savePreparedDetail(modelName, chosenDetail), "기존 상세페이지 파일");
      const skippedNote = [skippedPhotos.length ? `파일을 못 찾아 건너뛴 사진 ${skippedPhotos.length}장(${skippedPhotos.slice(0, 3).join(", ")}${skippedPhotos.length > 3 ? " 등" : ""})` : "", skippedDetail ? `상세페이지 ${skippedDetail} 건너뜀` : ""].filter(Boolean).join(" · ");
      window.localStorage.setItem(REREGISTRATION_PREP_KEY, JSON.stringify({ modelName, items: groupItems }));
      // 제품DB에 없는 로켓 미등록 모델은 신규 등록으로 연다(제품DB가 아니라 로켓 미등록 목록에서 기본정보를 채운다).
      const rocketOnly = groupItems.length > 0 && groupItems.every(isRocketPendingItem);
      // 재등록 탭에서 선택한 SKU만 등록 화면으로 넘긴다.
      // 등록 화면이 같은 모델의 제품DB 전체 옵션(예: 골드)을 다시 섞지 않게 한다.
      const selectedSkuParams = [...new Set(groupItems
        .map(item => String(item.modelSku || item.skuId || "").trim())
        .filter(Boolean))]
        .map(sku => `reregisterSku=${encodeURIComponent(sku)}`)
        .join("&");
      const reregisterHref = `/?reregisterModel=${encodeURIComponent(modelName)}${selectedSkuParams ? `&${selectedSkuParams}` : ""}`;
      const newProduct = Boolean(newModelFolders.current[modelName.toLowerCase()]);
      // 2026-11-10 신상품이면 폴더의 상품정보.txt를 읽어 등록 화면이 기본정보 칸을 채우게 넘긴다(없거나 못 읽으면 그냥 빈 칸으로 연다).
      if (newProduct) {
        try {
          const infoText = await readProductInfoText(newModelFolders.current[modelName.toLowerCase()]);
          if (infoText) window.localStorage.setItem(PRODUCT_INFO_STORAGE_KEY, JSON.stringify({ modelName: modelName.toLowerCase(), text: infoText, savedAt: Date.now() }));
          else window.localStorage.removeItem(PRODUCT_INFO_STORAGE_KEY);
        } catch { /* 상품정보.txt를 못 읽어도 등록 준비는 계속한다 */ }
      }
      const targetHref = newProduct ? `/?newPhotoModel=${encodeURIComponent(modelName.toLowerCase())}` : rocketOnly ? `/?rocketModel=${encodeURIComponent(modelName)}` : reregisterHref;
      // 먼저 열어 둔 새 탭에 등록 화면을 연다. 새 탭을 못 열었으면(팝업 차단) 다시 한 번 열어 보고, 그래도 안 되면 이 창에서 연다.
      // 2026-11-18 수정: 이 창(사진선택)은 어떤 경우에도 등록 화면으로 바꾸지 않는다(검색·선택 상태가 접히며 사라지는 문제).
      // 크롬이 .closed를 잘못 알려 줘도 빈 탭이 남지 않게, 닫힘 여부를 믿지 않고 먼저 주소 이동을 시도한다.
      let opened = false;
      if (registrationTab) {
        try { registrationTab.location.href = targetHref; opened = true; } catch { opened = false; }
      }
      if (!opened) {
        closeRegistrationTab();
        try { opened = Boolean(window.open(targetHref, "_blank", "noopener") || true); } catch { opened = false; }
      }
      if (opened) {
        setOpenRegistrationHref("");
        setFolderMessage(`${modelName}: 등록 준비를 마치고 새 탭에서 등록 화면을 열었습니다.${skippedNote ? ` (${skippedNote})` : ""}`);
      } else {
        // 팝업이 막힌 경우: 아래 "등록 화면 열기"를 직접 누르면 새 탭으로 열린다(이 창은 그대로).
        setOpenRegistrationHref(targetHref);
        setFolderMessage(`${modelName}: 등록 준비를 마쳤습니다. 새 탭이 막혀 있으니 아래 "등록 화면 열기"를 눌러주세요.${skippedNote ? ` (${skippedNote})` : ""}`);
      }
    } catch (error) {
      closeRegistrationTab();
      console.error("등록 준비 실패", error);
      setFolderMessage(error instanceof PrepareTimeoutError ? `${modelName}: ${error.message}` : `등록 준비를 저장하지 못했습니다. 브라우저 저장공간과 선택한 사진을 확인해주세요.${error instanceof Error && error.message ? ` (${error.message})` : ""}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally { finishPreparing(); }
  }

  /** 등록·제품DB 반영이 끝난 신상품 폴더의 사진을 상품등록자동저장/카테고리/모델/원본 으로 옮기고 신상등록대기에서 뺀다. */
  async function finishWaiting(folder: { name: string; path: string }) {
    if (finishing) return;
    const models = modelsInFolderName(folder.name);
    if (!window.confirm(`${folder.name}\n\n이 폴더의 사진을 상품등록자동저장의 ${models.join(", ")} 모델 폴더 안 '원본'으로 옮기고, 신상등록대기에서는 지웁니다. 진행할까요?`)) return;
    setFinishing(folder.path);
    setFinishMessages(current => ({ ...current, [folder.path]: "" }));
    try {
      const dbRoot = await loadDirectoryHandle();
      if (!dbRoot) throw new Error("상품등록자동저장 폴더가 이 컴퓨터에 연결되어 있지 않습니다. 메인(상품등록) 화면에서 상품등록자동저장 폴더를 먼저 선택해주세요.");
      if (!(await ensureReadWritePermission(dbRoot))) throw new Error("상품등록자동저장 폴더에 쓰기 권한이 필요합니다. 허용을 눌러주세요.");
      const result = await finishWaitingFolder(folder.path, await resolveProductDbRoot(dbRoot));
      setFolderMessage(`저장완료 · ${folder.name}: ${result.targets.map(target => `${target.folder} ${target.copied}장`).join(" · ")} (신상등록대기에서 정리됨)`);
      window.scrollTo({ top: 0, behavior: "smooth" });
      void reloadWaitingFolders();
    } catch (cause) {
      setFinishMessages(current => ({ ...current, [folder.path]: cause instanceof Error ? cause.message : "정리하지 못했습니다." }));
    } finally { setFinishing(""); }
  }

  async function reloadWaitingFolders() {
    if (waitingLoading) return;
    setWaitingLoading(true);
    setWaitingError("");
    try {
      const result = await refreshWaitingFolders();
      setWaiting(result);
    } catch (cause) {
      setWaitingError(cause instanceof Error ? cause.message : "신상등록대기 폴더를 읽지 못했습니다.");
    } finally { setWaitingLoading(false); }
  }

  async function searchNewProductFolders(text: string, wide = false) {
    const term = text.trim();
    if (!term) return;
    newFolderAbort.current?.abort();
    const controller = new AbortController();
    newFolderAbort.current = controller;
    setNewFolders({ query: term, loading: true, wide, folders: [], error: "" });
    try {
      const folders = await findNewProductFolders(term, { wide, signal: controller.signal });
      if (newFolderAbort.current !== controller) return;
      setNewFolders({ query: term, loading: false, wide, folders, error: "" });
      // 찾은 폴더는 기존 모델 카드로 보여 주고, 사진을 바로 연다(사진 선택·분석용·상세페이지·등록 준비 모두 기존과 같음).
      if (folders[0]) {
        const model = term.toLowerCase();
        newModelFolders.current[model] = folders[0].path;
        const item = newProductItem(model, folders[0]);
        void searchPhotos(item, [item], true);
      }
    } catch (cause) {
      if (newFolderAbort.current === controller) setNewFolders({ query: term, loading: false, wide, folders: [], error: cause instanceof Error ? cause.message : "사진 폴더를 찾지 못했습니다." });
    }
  }

  // 2026-11-13 체크한 사진을 지금 열어 둔 AI상품등록 화면의 5번 사진 목록 맨 앞에 바로 보낸다.
  const [addingToRegistration, setAddingToRegistration] = useState("");
  const [addNotice, setAddNotice] = useState<Record<string, string>>({});
  async function addSelectedToRegistration(modelName: string) {
    const state = photoStates[modelName];
    if (!state || addingToRegistration) return;
    const picked = state.hits.filter(hit => hit.selected && !brokenPhotoIds.has(hit.id) && !state.hiddenIds?.includes(hit.id));
    if (!picked.length) return;
    if (typeof BroadcastChannel === "undefined") { setAddNotice(current => ({ ...current, [modelName]: "이 브라우저는 화면 사이 사진 전달을 지원하지 않습니다." })); return; }
    setAddingToRegistration(modelName);
    setAddNotice(current => ({ ...current, [modelName]: "" }));
    const channel = new BroadcastChannel(ADD_PHOTOS_CHANNEL);
    try {
      // 분석용(★) 사진을 먼저, 나머지는 화면에 보이는 순서대로.
      const ordered = [...picked.filter(hit => hit.id === state.analysisId), ...picked.filter(hit => hit.id !== state.analysisId)];
      const photos = await Promise.all(ordered.map(async hit => ({ fileName: hit.fileName, dataUrl: await fileToDataUrl(hit.file) })));
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const ack = await new Promise<AddPhotosAck | null>(resolve => {
        const timer = window.setTimeout(() => resolve(null), 2000);
        channel.onmessage = (event: MessageEvent<AddPhotosAck>) => {
          if (event.data?.type !== "ack" || event.data.requestId !== requestId) return;
          window.clearTimeout(timer);
          resolve(event.data);
        };
        const request: AddPhotosRequest = { type: "add", requestId, photos };
        channel.postMessage(request);
      });
      if (!ack) {
        setAddNotice(current => ({ ...current, [modelName]: "열려 있는 AI상품등록 화면이 없습니다. 먼저 AI상품등록을 열어 주세요." }));
      } else {
        setAddNotice(current => ({ ...current, [modelName]: ack.added ? `${ack.added}장을 AI상품등록 4번 사진 목록 맨 앞에 추가했습니다.${ack.skipped ? ` (이미 있는 ${ack.skipped}장은 건너뜀)` : ""}` : "선택한 사진이 이미 모두 들어 있어 추가하지 않았습니다." }));
        clearPhotoSelection(modelName);
      }
    } catch (error) {
      setAddNotice(current => ({ ...current, [modelName]: error instanceof Error ? `사진 추가 실패: ${error.message}` : "사진 추가 실패" }));
    } finally {
      channel.close();
      setAddingToRegistration("");
    }
  }

  const [downloading, setDownloading] = useState("");
  // 선택한 사진을 바로 내려받는다. 1장이면 그대로, 여러 장이면 모델명 zip 하나로.
  /** 2026-11-16 선택한 사진(없으면 첫 사진)이 있는 폴더를 PC 탐색기로 열고 그 파일을 선택 표시한다. 다운로드를 받지 않아도 된다. */
  async function openSelectedPhotoFolder(modelName: string) {
    const state = photoStates[modelName];
    const usable = (state?.hits || []).filter(hit => !brokenPhotoIds.has(hit.id) && !state?.hiddenIds?.includes(hit.id));
    const target = usable.find(hit => hit.selected) || usable[0];
    if (!target) return;
    await openPhotoFolderOf(modelName, target.id);
  }

  /** 2026-11-17 사진 한 장(id)이 들어 있는 폴더를 탐색기로 연다. 폴더 줄의 "이 폴더 열기"와 사진 카드의 폴더 이름이 같이 쓴다. */
  async function openPhotoFolderOf(modelName: string, photoId: string) {
    const ok = await openPhotoLocation(photoId);
    setAddNotice(current => ({ ...current, [modelName]: ok ? "탐색기를 여는 중입니다. 안 열리거나 예전 N:(마이박스)로 열리면 위 '폴더 열기가 안 되면' 설정 파일을 PC에서 한 번 다시 실행해 주세요." : "경로 복사가 막혀 폴더를 열지 못했습니다. 브라우저의 클립보드 허용을 확인해 주세요." }));
  }

  async function downloadSelectedPhotos(modelName: string) {
    const state = photoStates[modelName];
    const picked = (state?.hits || []).filter(hit => hit.selected && !brokenPhotoIds.has(hit.id) && !state?.hiddenIds?.includes(hit.id));
    if (!picked.length || downloading) return;
    const save = (blob: Blob, name: string) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = name;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    };
    setDownloading(modelName);
    try {
      if (picked.length === 1) { save(picked[0].file, picked[0].fileName); return; }
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const used = new Set<string>();
      for (const hit of picked) {
        let name = hit.fileName;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = hit.fileName.replace(/(\.[^.]+)?$/, ext => `(${n})${ext}`);
        used.add(name.toLowerCase());
        zip.file(name, hit.file);
      }
      save(await zip.generateAsync({ type: "blob" }), `${modelName.replace(/[\\/:*?"<>|]/g, "_")}_선택사진.zip`);
    } catch (error) {
      setFolderMessage(error instanceof Error ? `사진 다운로드 실패: ${error.message}` : "사진 다운로드 실패");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setDownloading("");
    }
  }
  const pillStyle: React.CSSProperties = { display: "inline-flex", alignItems: "center", minHeight: 30, padding: "0 12px", borderRadius: 8, border: "1px solid #b9cbbc", background: "#e3ede6", color: "#3f574b", fontWeight: 800, fontSize: 12, textDecoration: "none", whiteSpace: "nowrap", cursor: "pointer" };
  const primaryPillStyle: React.CSSProperties = { ...pillStyle, background: "#60766a", borderColor: "#60766a", color: "#fff" };
  const neutralPillStyle: React.CSSProperties = { ...pillStyle, background: "#f4f1ec", borderColor: "#d8d3cc", color: "#4b4744" };
  const dangerPillStyle: React.CSSProperties = { ...pillStyle, background: "#f6e3de", borderColor: "#dfbdb2", color: "#7f4032" };

  /** 모델 카드(제목·등록 준비·사진검색·재등록 제외·사진 선택). 목록과 위쪽 반려·진행 섹션이 같은 카드를 쓴다. */
  const renderGroupCard = (group: ModelGroup, extra?: React.ReactNode, borderColor?: string) => {
                const first = group.items[0];
                const photos = photoStates[group.modelName];
                const detailHits = photos?.hits.filter(hit => hit.identity.kind === "detail" && !photos.hiddenIds?.includes(hit.id)) || [];
                const visibleHits = (photos?.hits || []).map((hit, index) => ({ hit, index })).filter(({ hit }) => !(photos?.hiddenIds?.includes(hit.id) && !showHiddenPhotos[group.modelName]));
                // 2026-11-17 모델명 폴더(예: we00486) 안의 사진은 종류와 상관없이 맨 앞 칸에 폴더 모양 그대로 보여준다.
                // 하위 폴더(보정원본 등)는 줄을 누르면 펼쳐지고, 그 안에 또 하위 폴더가 있어도 같은 방식이다.
                const modelRoots = new Map<string, FolderNode>();
                // 2026-12-08 파일명이 모델명과 같은 사진(wb00267.jpg)은 크기를 못 읽어 일반 사진으로 분류돼도 맨 위 상세페이지 후보 구역에 함께 보인다.
                const isTopHit = (hit: PhotoHit) => hit.identity.kind === "detail" || (hit.fileName.replace(/\.[^.]+$/, "").toLowerCase() === group.modelName.trim().toLowerCase() && (!hit.identity.width || !hit.identity.height || hit.identity.height / hit.identity.width >= 2));
                for (const entry of visibleHits) {
                  // 2026-11-30 상세페이지 사진은 폴더 줄에 넣지 않는다(다른 경로의 같은 이름 폴더에 있어도 그 폴더 사진이 아니다). 위쪽 상세페이지 묶음에서 보인다.
                  if (isTopHit(entry.hit)) continue;
                  const placed = modelFolderOf(entry.hit.id, group.modelName);
                  if (!placed) continue;
                  let root = modelRoots.get(placed.folderId);
                  if (!root) { root = { name: placed.folderId.slice(placed.folderId.lastIndexOf("/") + 1), id: placed.folderId, photos: [], children: new Map() }; modelRoots.set(placed.folderId, root); }
                  let node: FolderNode = root;
                  for (const part of placed.relative) {
                    let child = node.children.get(part);
                    if (!child) { child = { name: part, id: `${node.id}/${part}`, photos: [], children: new Map() }; node.children.set(part, child); }
                    node = child;
                  }
                  node.photos.push(entry);
                }
                const byName = (a: { hit: PhotoHit }, b: { hit: PhotoHit }) => a.hit.fileName.localeCompare(b.hit.fileName, "ko", { numeric: true });
                const nodeAll = (node: FolderNode): { hit: PhotoHit; index: number }[] => [...node.photos, ...[...node.children.values()].flatMap(nodeAll)];
                const sortedChildren = (node: FolderNode) => [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
                const modelIds = new Set([...modelRoots.values()].flatMap(root => nodeAll(root).map(({ hit }) => hit.id)));
                // 모델명 폴더 줄은 처음부터 펼치고, 하위 폴더 줄은 누르면 펼친다.
                const folderOpen = (node: FolderNode, isRoot: boolean) => {
                  const chosen = openTiers[`${group.key}|folder|${node.id}`];
                  return chosen !== undefined ? chosen : isRoot;
                };
                const shownInNode = (node: FolderNode, isRoot: boolean): { hit: PhotoHit; index: number }[] => !folderOpen(node, isRoot) ? [] : [...sortedChildren(node).flatMap(child => shownInNode(child, false)), ...[...node.photos].sort(byName)];
                const modelShown = [...modelRoots.values()].flatMap(root => shownInNode(root, true));
                const tierHits = (tier: PhotoTier) => visibleHits.filter(({ hit }) => !modelIds.has(hit.id) && !isTopHit(hit) && photoTier(hit.identity.kind) === tier);
                // 2026-12-08 상세페이지 후보는 맨 위 전용 구역에 따로 모은다(폴더 줄·60장 제한에 밀려 안 보이던 문제). 아래 묶음에서는 뺀다.
                const detailTopHits = visibleHits.filter(({ hit }) => isTopHit(hit));
                const primaryHits = tierHits("primary").filter(({ hit }) => hit.identity.kind !== "detail");
                const editedHits = tierHits("edited");
                const originalHits = tierHits("original");
                // 모델명 폴더가 있으면 그 칸이 먼저이므로 나머지 묶음은 접어 둔다. 없으면 예전처럼: 상세페이지·1000 폴더 편집본이 없을 때만 보정본 폴더, 그것도 없을 때만 원본 폴더를 처음부터 펼친다.
                const tierOpen = (tier: "edited" | "original") => {
                  const chosen = openTiers[`${group.key}|${tier}`];
                  if (chosen !== undefined) return chosen;
                  if (modelIds.size > 0) return false;
                  return tier === "edited" ? primaryHits.length === 0 : primaryHits.length === 0 && editedHits.length === 0;
                };
                const shownFlat = [...modelShown, ...primaryHits, ...(tierOpen("edited") ? editedHits : []), ...(tierOpen("original") ? originalHits : [])];
                const shownLimit = shownCounts[group.modelName] || THUMBNAIL_PAGE;
                const limited = new Set(shownFlat.slice(0, shownLimit).map(({ hit }) => hit.id));
                const primarySlice = primaryHits.filter(({ hit }) => limited.has(hit.id));
                const editedSlice = editedHits.filter(({ hit }) => limited.has(hit.id));
                const originalSlice = originalHits.filter(({ hit }) => limited.has(hit.id));
                // 2026-11-30 폴더 펼침/접힘 화살표: 크게(22px) + 열림은 진한 세이지 바탕 흰 ▼, 닫힘은 샌드 바탕 ▶ 로 한눈에 구분한다.
                const foldArrow = (isOpen: boolean) => (
                  <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, marginRight: 8, borderRadius: 6, flexShrink: 0, verticalAlign: "middle", fontSize: 13, lineHeight: 1, background: isOpen ? "#60766a" : "#e9ddcf", color: isOpen ? "#ffffff" : "#4b4744", border: isOpen ? "1px solid #60766a" : "1px solid #cfc2b2" }}>{isOpen ? "▼" : "▶"}</span>
                );
                const tierHeader = (tier: "edited" | "original", label: string, count: number) => (
                  <div key={`tier-${tier}`} data-no-drag style={{ flexBasis: "100%", display: "flex", gap: 8, alignItems: "stretch" }}>
                    <button type="button" onClick={() => setOpenTiers(current => ({ ...current, [`${group.key}|${tier}`]: !tierOpen(tier) }))}
                      style={{ flex: 1, textAlign: "left", minHeight: 30, padding: "6px 10px", border: "1px solid #d8d3cc", borderRadius: 8, background: "#f4f1ec", color: "#4b4744", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
                      {foldArrow(tierOpen(tier))}{label} · {!tierOpen(tier) ? `접힘 · 전체 ${count}장` : (() => { const shown = (tier === "edited" ? editedSlice : originalSlice).length; return shown < count ? `표시 ${shown}장/전체 ${count}장` : `전체 ${count}장 모두 표시`; })()}
                    </button>
                    <button type="button" className="softSageButton" onClick={() => selectTierPhotos(group.modelName, tier, true)} title="이 폴더 사진을 선택합니다(전체 최대 20장)" style={{ minHeight: 30, padding: "0 12px", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" }}>이 폴더 전체 선택</button>
                    <button type="button" className="softBeigeButton" onClick={() => selectTierPhotos(group.modelName, tier, false)} title="이 폴더 사진의 선택을 모두 풉니다" style={{ minHeight: 30, padding: "0 12px", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" }}>이 폴더 전체 해제</button>
                  </div>
                );
                // 모델명 폴더·하위 폴더 줄: 누르면 펼침/접힘, "이 폴더 열기"는 탐색기로 그 폴더를 연다(그 폴더에 바로 든 사진이 있을 때만).
                const folderHeader = (node: FolderNode, isRoot: boolean) => {
                  const open = folderOpen(node, isRoot);
                  // 2026-11-30 장수·전체 선택/해제는 하위 폴더를 빼고 이 폴더에 바로 든 사진만 센다.
                  const ids = new Set(node.photos.map(({ hit }) => hit.id));
                  const direct = node.photos.find(({ hit }) => !brokenPhotoIds.has(hit.id));
                  const small: React.CSSProperties = { minHeight: 30, padding: "0 12px", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" };
                  return (
                    <div key={`folder-${node.id}`} data-no-drag style={{ flexBasis: "100%", display: "flex", gap: 8, alignItems: "stretch" }}>
                      <button type="button" onClick={() => setOpenTiers(current => ({ ...current, [`${group.key}|folder|${node.id}`]: !open }))}
                        style={{ flex: 1, textAlign: "left", minHeight: 30, padding: "6px 10px", border: `1px solid ${isRoot ? "#b9cbbc" : "#d8d3cc"}`, borderRadius: 8, background: isRoot ? "#e3ede6" : "#f4f1ec", color: isRoot ? "#3f574b" : "#4b4744", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
                        {foldArrow(open)}{isRoot ? `모델명 폴더 · ${node.name}` : node.name} · {!open ? `접힘 · 전체 ${ids.size}장` : (() => { const shown = node.photos.filter(({ hit }) => limited.has(hit.id)).length; return shown < ids.size ? `표시 ${shown}장/전체 ${ids.size}장 (나머지 ${ids.size - shown}장은 아래 더 보기)` : `전체 ${ids.size}장 모두 표시`; })()}
                      </button>
                      {direct && <button type="button" className="softBeigeButton" onClick={() => void openPhotoFolderOf(group.modelName, direct.hit.id)} title="이 폴더를 이 PC 탐색기로 엽니다." style={small}>이 폴더 열기</button>}
                      <button type="button" className="softSageButton" onClick={() => selectPhotosWhere(group.modelName, photo => ids.has(photo.id), true)} title="이 폴더 사진을 선택합니다(전체 최대 20장)" style={small}>이 폴더 전체 선택</button>
                      <button type="button" className="softApricotButton" onClick={() => selectPhotosWhere(group.modelName, photo => ids.has(photo.id), false)} title="이 폴더 사진의 선택을 모두 풉니다" style={small}>이 폴더 전체 해제</button>
                    </div>
                  );
                };
                // 2026-11-30 폴더를 열면 그 폴더의 내용(하위 폴더 줄 + 바로 든 사진)이 왼쪽 세로선이 있는 들여쓴 칸 안에만 들어간다.
                // 그래서 하위 폴더(1000 등)를 펼치면 그 폴더 사진은 그 폴더 칸 안에만, 상위 폴더에 바로 든 사진은 상위 폴더 칸에 보인다.
                const renderNode = (node: FolderNode, isRoot: boolean): React.ReactNode[] => {
                  const out: React.ReactNode[] = [folderHeader(node, isRoot)];
                  if (!folderOpen(node, isRoot)) return out;
                  const body: React.ReactNode[] = [];
                  for (const child of sortedChildren(node)) body.push(...renderNode(child, false));
                  for (const item of [...node.photos].sort(byName)) if (limited.has(item.hit.id)) body.push(renderHit(item));
                  if (body.length > 0) out.push(
                    <div key={`body-${node.id}`} style={{ flexBasis: "calc(100% - 14px)", boxSizing: "border-box", marginLeft: 14, paddingLeft: 10, borderLeft: `3px solid ${isRoot ? "#b9cbbc" : "#d8d3cc"}`, display: "flex", flexWrap: "wrap", gap: 8 }}>{body}</div>
                  );
                  return out;
                };
                const renderHit = ({ hit, index: hitIndex }: { hit: PhotoHit; index: number }) => {
                  const photos = photoStates[group.modelName];
                  if (!photos) return null;
                      const isAnalysis = photos.analysisId === hit.id;
                    const full = !hit.selected && photos.hits.filter(photo => photo.selected).length >= MAX_SELECTED_PHOTOS;
                    const dragSelectable = hit.identity.kind !== "detail" && !brokenPhotoIds.has(hit.id) && !photos.hiddenIds?.includes(hit.id);
                    return <div key={hit.id} data-photo-id={dragSelectable ? hit.id : undefined} style={{ width: 104, fontSize: 11, overflowWrap: "anywhere", border: `2px solid ${isAnalysis ? wmsColors.greenDark : hit.selected ? wmsColors.slate : "transparent"}`, borderRadius: 8, padding: 2 }}>
                      <button type="button" data-photo-zoom onClick={() => setViewer({ model: group.modelName, index: hitIndex })} title="크게 보기" style={{ display: "block", padding: 0, border: 0, background: "none", cursor: "zoom-in" }}>
                         <Thumbnail photoId={hit.id} file={hit.file} alt={hit.fileName} onBroken={() => setBrokenPhotoIds(current => new Set(current).add(hit.id))} />
                      </button>
                       {hit.identity.kind !== "detail" && <label title={isAnalysis ? "AI 분석에 쓰는 사진 (처음 선택한 사진)" : "선택"} style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 3, padding: "5px 6px", border: `1px solid ${hit.selected ? wmsColors.slate : wmsColors.border}`, borderRadius: 6, background: hit.selected ? wmsColors.surface : "#fff", cursor: full || brokenPhotoIds.has(hit.id) || photos.hiddenIds?.includes(hit.id) ? "not-allowed" : "pointer", fontSize: 13, fontWeight: 700 }}><input type="checkbox" checked={hit.selected} disabled={full || brokenPhotoIds.has(hit.id) || photos.hiddenIds?.includes(hit.id)} onChange={event => setPhotoSelected(group.modelName, hit.id, event.target.checked)} style={{ width: 20, height: 20, margin: 0, cursor: "inherit" }} />{isAnalysis && <span style={{ color: wmsColors.greenDark }}>★</span>}</label>}
                       {hit.identity.kind !== "detail" && <button type="button" className={isAnalysis ? "softSageButton" : "softApricotButton"} onClick={() => setAnalysisPhoto(group.modelName, hit.id)} disabled={isAnalysis || brokenPhotoIds.has(hit.id) || Boolean(photos.hiddenIds?.includes(hit.id))} title="AI 분석에 이 사진을 씁니다" style={{ width: "100%", marginTop: 3, minHeight: 26, padding: "2px 0", borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: isAnalysis ? "default" : "pointer" }}>{isAnalysis ? "★ 분석용" : "분석용으로"}</button>}
                       {brokenPhotoIds.has(hit.id) && <div style={{ color: wmsColors.warnText }}>미리보기를 열지 못해 선택을 막았습니다.</div>}
                       <div>{hit.fileName}</div><div style={{ color: wmsColors.muted }}>{hit.identity.folder ? <button type="button" onClick={() => void openPhotoFolderOf(group.modelName, hit.id)} title="이 사진이 있는 폴더를 이 PC 탐색기로 엽니다." style={{ border: 0, background: "none", padding: 0, font: "inherit", color: "inherit", textAlign: "left", textDecoration: "underline", textUnderlineOffset: 2, cursor: "pointer", overflowWrap: "anywhere" }}>{hit.identity.folder}</button> : null} · {hit.identity.width && hit.identity.height ? `${hit.identity.width}×${hit.identity.height}` : "크기 미확인"}</div>
                       <button type="button" onClick={() => void deletePhotos(group.modelName, [hit.id])} disabled={Boolean(deletingPhotos)} title="이 사진을 구글드라이브에서 삭제합니다" style={{ width: "100%", marginTop: 3, padding: "3px 0", border: `1px solid ${wmsColors.warnSoftBorder}`, borderRadius: 6, background: wmsColors.warnSoft, color: wmsColors.warnText, fontSize: 11, fontWeight: 700, cursor: deletingPhotos ? "wait" : "pointer" }}>삭제</button>
                       {photos.hiddenIds?.includes(hit.id) && <button type="button" onClick={() => hidePhoto(group.modelName, hit.id, false)} style={{ border: 0, background: "none", color: wmsColors.warnText, padding: 0, cursor: "pointer", textAlign: "left" }}>다시 사용</button>}
                    </div>;
                };
                return <article key={group.key} style={{ border: `1px solid ${borderColor || wmsColors.warnSoftBorder}`, background: "#fff", borderRadius: 10, padding: 12 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "start", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ flex: "1 1 320px", minWidth: 0 }}>
                      {/* 2026-12-08 상품명은 한 줄로(길면 …, 마우스를 올리면 전체 이름) */}
                      <div title={resolveDisplayNameAndOption(group.productName || "", first.optionLabel).name || group.productName || group.modelName} style={{ color: wmsColors.ink, fontSize: 14, fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{resolveDisplayNameAndOption(group.productName || "", first.optionLabel).name || group.productName || group.modelName}</div>
                      {group.items.some(isRocketPendingItem) && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4, fontSize: 11 }}>
                        <span style={{ padding: "2px 8px", borderRadius: 999, background: "#e9ddcf", color: "#4b4744", fontWeight: 800 }}>Wing 등록검토 · {group.modelName} · 옵션 {group.items.length}개</span>
                        {group.items.some(item => isRocketPendingItem(item) && item.modelSource.includes("확인 필요")) && <span style={{ padding: "2px 8px", borderRadius: 999, background: "#f2dfd8", color: "#7f4032", fontWeight: 800 }} title="Wing에서 상품명이 비슷한 상품의 모델번호로 이었습니다. 사진이 이 상품이 맞는지 확인하세요.">확인 필요</span>}
                        {group.items.some(item => isRocketPendingItem(item) && item.modelSource === "직접 입력") && <span style={{ padding: "2px 8px", borderRadius: 999, background: "#e3ede6", color: "#3f574b", fontWeight: 800 }}>직접 입력</span>}
                      </div>}
                      {group.items.some(isRocketPendingItem) && <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}><RocketModelEditor compact items={group.items.filter(isRocketPendingItem)} onSaved={reloadRocketItems} /><RocketDeleteButton items={group.items.filter(isRocketPendingItem)} onDone={reloadRocketItems} /></div>}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>{photos && !photos.loading && (() => { const count = photos.hits.filter(hit => hit.selected && !brokenPhotoIds.has(hit.id) && !photos.hiddenIds?.includes(hit.id)).length; return <button type="button" onClick={() => void downloadSelectedPhotos(group.modelName)} disabled={!count || Boolean(downloading)} title={count ? "선택한 사진을 내려받습니다. 여러 장이면 zip 하나로 받습니다." : "다운로드할 사진을 먼저 선택하세요."} style={{ ...neutralPillStyle, cursor: !count ? "not-allowed" : downloading ? "wait" : "pointer", opacity: count ? 1 : 0.55 }}>{downloading === group.modelName ? "내려받는 중…" : `선택 사진 다운로드 (${count}장)`}</button>; })()}{photos && !photos.loading && photos.hits.length > 0 && <button type="button" onClick={() => void openSelectedPhotoFolder(group.modelName)} title="선택한 사진(없으면 첫 사진)이 있는 폴더를 이 PC 탐색기로 엽니다. 다운로드가 필요 없습니다." style={{ ...neutralPillStyle, cursor: "pointer" }}>사진 폴더 열기</button>}<Link href={`/?reregisterModel=${encodeURIComponent(group.modelName)}`} onClick={event => { event.preventDefault(); void prepareModel(group.modelName, group.items); }} aria-disabled={Boolean(preparing)} style={primaryPillStyle}>{preparing === group.modelName ? `준비 중… ${prepareStep.match(/\d+\/\d+장/)?.[0] ?? ""}` : "등록 준비"}</Link>{photos?.loading ? <button type="button" onClick={() => stopPhotoSearch(group.modelName)} title="지금까지 찾은 사진은 그대로 두고 검색을 멈춥니다." style={neutralPillStyle}>검색 멈춤</button> : <button type="button" onClick={() => void searchPhotos(first, group.items)} disabled={!group.modelName} style={{ ...pillStyle, cursor: "pointer" }}>사진검색</button>}{(photos || savedHints[group.modelName] !== undefined) && !photos?.loading && <button type="button" onClick={() => void resetPhotoSearch(group.modelName)} title="저장된 검색 결과와 선택을 모두 지웁니다. 사진 파일은 그대로입니다." style={neutralPillStyle}>사진 검색 초기화</button>}</div>
                      {excludedModelKeys.has(group.key) && manualExclusions?.[clean(group.modelName)] ? <div style={{ display: "inline-flex", alignItems: "center", gap: 8, border: "1px solid #dfbdb2", borderRadius: 8, background: "#f6e3de", color: "#7f4032", fontWeight: 800, fontSize: 12, minHeight: 30, padding: "0 4px 0 12px" }}>
                        <span>✓ 재등록 제외됨 · {manualExclusions[clean(group.modelName)].reason}</span>
                        <button type="button" onClick={() => void changeExclusion(group.modelName, null)} disabled={Boolean(savingExclusion)} style={{ ...neutralPillStyle, minHeight: 24 }}>{savingExclusion === group.modelName ? "해제 중…" : "제외 해제"}</button>
                      </div> : <div style={{ display: "inline-flex", alignItems: "stretch", border: "1px solid #dfbdb2", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
                        <select aria-label={`${group.modelName} 제외 사유`} value={exclusionReasons[group.key] || "상표·디자인 위험"} onChange={event => setExclusionReasons(current => ({ ...current, [group.key]: event.target.value }))} style={{ border: 0, outline: "none", background: "#f4f1ec", color: "#4b4744", fontWeight: 700, fontSize: 12, minHeight: 30, padding: "0 8px" }}><option>상표·디자인 위험</option><option>거래처 생산종료</option><option>직접입력</option></select>
                        {(exclusionReasons[group.key] || "") === "직접입력" && <input value={exclusionMemos[group.key] || ""} onChange={event => setExclusionMemos(current => ({ ...current, [group.key]: event.target.value }))} placeholder="메모" maxLength={60} aria-label={`${group.modelName} 제외 메모`} style={{ border: 0, borderLeft: "1px solid #dfbdb2", outline: "none", minHeight: 30, width: 150, padding: "0 8px", fontSize: 12 }} />}
                        <button type="button" onClick={() => { const chosen = exclusionReasons[group.key] || "상표·디자인 위험"; void changeExclusion(group.modelName, chosen === "직접입력" ? `직접입력 · ${(exclusionMemos[group.key] || "").trim()}` : chosen); }} disabled={Boolean(savingExclusion) || ((exclusionReasons[group.key] || "") === "직접입력" && !(exclusionMemos[group.key] || "").trim())} style={{ border: 0, borderLeft: "1px solid #dfbdb2", background: "#f6e3de", color: "#7f4032", fontWeight: 800, fontSize: 12, minHeight: 30, padding: "0 12px", cursor: savingExclusion ? "wait" : "pointer", whiteSpace: "nowrap" }}>{savingExclusion === group.modelName ? "저장 중…" : "재등록 제외"}</button>
                      </div>}
                    </div>
                  </div>
                  {extra}
                  <div style={{ display: "grid", gap: 4, marginTop: 6, fontSize: 12 }}>{group.items.map((item, itemIndex) => {
                    const itemLink = externalUrl(item.productLink);
                    const field = (label: string, value: string) => <span style={{ whiteSpace: "nowrap" }}>{label} <b>{value}</b></span>;
                    const sku = isRocketPendingItem(item) ? "" : item.modelSku || "미확인";
                    return <div key={`${item.skuId}|${item.modelSku}|${item.optionLabel}|${itemIndex}`} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 12px", color: wmsColors.muted }}>
                      {itemLink ? <a href={itemLink} target="_blank" rel="noreferrer" title="제품링크 열기" style={{ color: wmsColors.ink, fontWeight: 800, whiteSpace: "nowrap", textDecoration: "underline", textUnderlineOffset: 2 }}>{sku}</a> : <b style={{ color: wmsColors.ink, whiteSpace: "nowrap" }}>{sku}</b>}
                      {isRocketPendingItem(item) ? <>{field("Wing 옵션ID", item.skuId.replace(/^wing:/, ""))}{field("옵션", item.optionLabel || "미확인")}{field("Wing 판매상태", item.orderableStatus || "미확인")}</> : <>{field("SKU ID", item.skuId || "미확인")}{field("바코드", item.barcode || "미확인")}{field("옵션", item.optionLabel || "미확인")}{field("누적입고", item.cumulativeInbound ? `${(Number(item.cumulativeInbound) || 0).toLocaleString()}개` : "미확인")}{field("발주가능상태", item.orderableStatus || "미확인")}{field("DB 상태", item.currentStatus || "미입력")}{sourceTabOf(item) && field("탭", sourceTabOf(item) === TAB_LOW_LEGACY ? TAB_LOW : sourceTabOf(item))}</>}{item.skuId && !isRocketPendingItem(item) && <Link href={`/wms/products/${encodeURIComponent(item.skuId)}`} style={{ color: wmsColors.slate, fontWeight: 700, whiteSpace: "nowrap", textDecoration: "underline", textUnderlineOffset: 2 }}>상세 보기</Link>}
                    </div>;
                  })}</div>
                  {photos?.error && <div style={{ color: wmsColors.warnText, fontSize: 11, marginTop: 7 }}>{photos.error}</div>}
                  {photos && (photos.hiddenIds?.length || 0) > 0 && <button type="button" onClick={() => setShowHiddenPhotos(current => ({ ...current, [group.modelName]: !current[group.modelName] }))} style={{ marginTop: 6 }}>{showHiddenPhotos[group.modelName] ? "숨긴 사진 접기" : `패키지·기타로 숨긴 사진 ${photos.hiddenIds?.length}장 보기`}</button>}
                  {detailHits.length > 1 && <div style={{ marginTop: 6, fontSize: 12 }}><label>상세페이지 후보: <select value={detailChoices[group.modelName] || detailHits[0].id} onChange={event => setDetailChoices(current => ({ ...current, [group.modelName]: event.target.value }))}>{detailHits.map(hit => <option key={hit.id} value={hit.id}>{hit.fileName} ({hit.identity.width}×{hit.identity.height})</option>)}<option value="none">사용하지 않음</option></select></label></div>}
                  {photos && photos.hits.length > 0 && <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                    <button type="button" className="softSageButton" onClick={() => selectAllPhotos(group.modelName)} disabled={photos.hits.filter(hit => hit.selected).length >= MAX_SELECTED_PHOTOS} style={{ minHeight: 36, padding: "0 14px", borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: "pointer" }}>전체 선택 (최대 {MAX_SELECTED_PHOTOS}장)</button>
                    <button type="button" className="softBeigeButton" onClick={() => { setDragNotice(""); clearPhotoSelection(group.modelName); }} disabled={!photos.hits.some(hit => hit.selected)} style={{ minHeight: 36, padding: "0 14px", borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: "pointer" }}>전체 해제</button>
                    {(() => { const count = photos.hits.filter(hit => hit.selected && !brokenPhotoIds.has(hit.id) && !photos.hiddenIds?.includes(hit.id)).length; const adding = addingToRegistration === group.modelName; return <button type="button" className="softPinkButton" onClick={() => void addSelectedToRegistration(group.modelName)} disabled={!count || Boolean(addingToRegistration)} title="체크한 사진을 지금 열어 둔 AI상품등록 4번 사진 목록 맨 앞에 넣습니다." style={{ minHeight: 36, padding: "0 14px", borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: !count ? "not-allowed" : adding ? "wait" : "pointer", opacity: count ? 1 : 0.55 }}>{adding ? "추가하는 중…" : `현재 등록사진에 추가 (${count}장)`}</button>; })()}
                    {(() => { const ids = photos.hits.filter(hit => hit.selected).map(hit => hit.id); return <button type="button" onClick={() => void deletePhotos(group.modelName, ids)} disabled={!ids.length || Boolean(deletingPhotos)} style={{ border: `1px solid ${wmsColors.warnSoftBorder}`, borderRadius: 8, background: wmsColors.warnSoft, padding: "7px 12px", cursor: ids.length ? "pointer" : "not-allowed", fontWeight: 700, fontSize: 13, color: wmsColors.warnText, opacity: ids.length ? 1 : 0.55 }}>{deletingPhotos === group.modelName ? "삭제 중…" : `선택 사진 삭제 (${ids.length}장)`}</button>; })()}
                  </div>}
                  {addNotice[group.modelName] && <div role="status" style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: wmsColors.ink }}>{addNotice[group.modelName]}</div>}
                  {photos && photos.hits.length > 0 && <div style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: photos.hits.filter(hit => hit.selected).length >= MAX_SELECTED_PHOTOS ? wmsColors.warnText : wmsColors.muted }}>
                    {photos.hits.filter(hit => hit.selected).length >= MAX_SELECTED_PHOTOS ? `선택 ${MAX_SELECTED_PHOTOS}장이 가득 찼습니다. 더 고르려면 먼저 선택을 풀어 주세요. ` : ""}{dragNotice ? `${dragNotice} ` : ""}
                    <span style={{ fontWeight: 500, color: wmsColors.muted }}>사진 위에서 마우스를 누른 채 끌면 여러 장 선택 · 이미 선택된 사진에서 끌기 시작하면 해제</span>
                  </div>}
                  {photos && photos.hits.length > 0 && <div onPointerDown={event => startPhotoDrag(group.modelName, event)} onDragStart={event => event.preventDefault()} title="빈 곳에서 마우스를 누른 채 끌면 여러 장이 한꺼번에 선택됩니다. 이미 선택된 사진에서 끌면 해제됩니다." style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8, paddingBottom: 6 }}>
                     {detailTopHits.length > 0 && <div data-no-drag style={{ flexBasis: "100%", boxSizing: "border-box", border: "1px solid #dfc9a8", borderRadius: 8, background: "#fbf5ea", padding: "8px 10px" }}>
                       <div style={{ fontSize: 12, fontWeight: 800, color: "#7a5a2b", marginBottom: 6 }}>상세페이지 후보 · {detailTopHits.length}장 <span style={{ fontWeight: 500 }}>(세로로 아주 긴 이미지를 자동으로 모았습니다. 사진을 누르면 크게 봅니다)</span></div>
                       <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{detailTopHits.map(item => <div key={item.hit.id} style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>{renderHit(item)}<div style={{ fontSize: 11, color: wmsColors.muted, textAlign: "center" }}>{item.hit.identity.width}×{item.hit.identity.height} · {(item.hit.file.size / 1048576).toFixed(1)}MB</div></div>)}</div>
                     </div>}
                     <div data-no-drag style={{ flexBasis: "100%" }}>
                       <button type="button" className="softBeigeButton" disabled={folderDiag[group.modelName]?.loading} title="이 모델 폴더와 하위 폴더의 실제 파일을 전부 나열하고, 사진 목록에서 빠진 파일의 이유를 보여 줍니다." style={{ minHeight: 30, padding: "0 12px", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer" }}
                         onClick={async () => {
                           setFolderDiag(current => ({ ...current, [group.modelName]: { loading: true, rows: [] } }));
                           try {
                             const folderIds = [...modelRoots.keys()];
                             if (!folderIds.length) throw new Error("이 모델의 폴더를 찾지 못했습니다.");
                             const rows = await inspectPhotoFolders(folderIds, photos.hits.map(hit => ({ id: hit.id, name: hit.fileName, size: hit.file.size })));
                             setFolderDiag(current => ({ ...current, [group.modelName]: { loading: false, rows } }));
                           } catch (error) {
                             setFolderDiag(current => ({ ...current, [group.modelName]: { loading: false, rows: [], error: error instanceof Error ? error.message : "폴더를 열지 못했습니다." } }));
                           }
                         }}>{folderDiag[group.modelName]?.loading ? "폴더 읽는 중…" : "폴더 파일 전부 보기"}</button>
                       {folderDiag[group.modelName] && !folderDiag[group.modelName].loading && (() => {
                         const diag = folderDiag[group.modelName];
                         if (diag.error) return <div style={{ marginTop: 6, fontSize: 12, color: wmsColors.warnText }}>{diag.error}</div>;
                         const files = diag.rows.filter(row => row.kind === "file");
                         const missing = files.filter(row => row.state === "excluded");
                         return <div style={{ marginTop: 6, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#fff", padding: "6px 10px", fontSize: 12 }}>
                           <div style={{ fontWeight: 800 }}>실제 파일 {files.length}개 중 사진 목록에 없는 파일 {missing.length}개 (아래 빨간 줄)</div>
                           <div style={{ maxHeight: 360, overflow: "auto", marginTop: 4 }}>
                             {diag.rows.map(row => <div key={row.path} style={{ overflowWrap: "anywhere", padding: "2px 0", color: row.state === "excluded" ? "#a1342a" : row.kind === "folder" ? wmsColors.muted : wmsColors.ink, fontWeight: row.state === "excluded" ? 700 : 400 }}>
                               {row.kind === "folder" ? "📁 " : ""}{row.path.split("/").slice(-4).join("/")}{row.kind === "file" ? ` · ${row.size >= 0 ? `${row.size.toLocaleString()}바이트(${(row.size / 1048576).toFixed(1)}MB)` : "크기 읽기 실패"}` : ""} — {row.reason}
                             </div>)}
                           </div>
                         </div>;
                       })()}
                     </div>
                     {(() => {
                       const key = group.modelName.trim().toLowerCase();
                       const issues = key ? photoScanIssues.filter(item => item.id.toLowerCase().includes(key)) : [];
                       if (!issues.length) return null;
                       return <div data-no-drag role="status" style={{ flexBasis: "100%", boxSizing: "border-box", border: "1px solid #d9822b", borderRadius: 8, background: "#fff8ef", padding: "6px 10px", fontSize: 12, color: "#7a3d00" }}>
                         <b>읽지 못했거나 중복으로 빠진 파일 {issues.length}개</b>
                         {issues.slice(0, 10).map(item => <div key={item.id} style={{ overflowWrap: "anywhere" }}>· {item.id.split("/").slice(-3).join("/")} — {item.reason}</div>)}
                         {issues.length > 10 && <div>외 {issues.length - 10}개</div>}
                       </div>;
                     })()}
                     {(() => {
                       const totalPhotos = visibleHits.filter(({ hit }) => !isTopHit(hit)).length;
                       const shownPhotos = Math.min(shownLimit, shownFlat.length);
                       const closedPhotos = totalPhotos - shownFlat.length;
                       const cutPhotos = Math.max(shownFlat.length - shownLimit, 0);
                       if (cutPhotos <= 0 && closedPhotos <= 0 && photos.hits.length < 400) return null;
                       return <div data-no-drag role="status" style={{ flexBasis: "100%", boxSizing: "border-box", border: "2px solid #d9822b", borderRadius: 8, background: "#fff1df", padding: "8px 12px", fontSize: 13, fontWeight: 800, color: "#7a3d00", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                         <span>{cutPhotos > 0 ? `⚠ 총 ${totalPhotos}장 중 ${shownPhotos}장만 표시 중 (${cutPhotos}장이 가려져 있습니다)` : `총 ${totalPhotos}장 중 ${shownPhotos}장 표시 중`}{closedPhotos > 0 ? ` · 접힌 폴더에 ${closedPhotos}장 더 있음(폴더 줄을 누르면 펼쳐집니다)` : ""}{photos.hits.length >= 400 ? " · 사진 찾기 한도(400장)에 도달해 그보다 뒤의 사진은 찾지 못했을 수 있습니다" : ""}</span>
                         {cutPhotos > 0 && <button type="button" onClick={() => setShownCounts(current => ({ ...current, [group.modelName]: shownLimit + THUMBNAIL_PAGE }))} style={{ border: "1px solid #d9822b", borderRadius: 8, background: "#fff", padding: "6px 12px", cursor: "pointer", fontWeight: 700, fontSize: 12 }}>더 보기 (다음 {Math.min(THUMBNAIL_PAGE, cutPhotos)}장)</button>}
                         {cutPhotos > 0 && <button type="button" onClick={() => setShownCounts(current => ({ ...current, [group.modelName]: shownFlat.length }))} style={{ border: "1px solid #d9822b", borderRadius: 8, background: "#d9822b", color: "#fff", padding: "6px 12px", cursor: "pointer", fontWeight: 700, fontSize: 12 }}>전체 보기 ({totalPhotos}장)</button>}
                       </div>;
                     })()}
                     {[...modelRoots.values()].flatMap(root => renderNode(root, true))}
                     {modelRoots.size > 0 && primarySlice.length + editedHits.length + originalHits.length > 0 && <div style={{ flexBasis: "100%", fontSize: 12, fontWeight: 700, color: wmsColors.muted }}>그 외 폴더 사진 · 사진 아래 폴더 이름을 누르면 그 폴더가 열립니다</div>}
                     {primarySlice.map(item => renderHit(item))}
                     {editedHits.length > 0 && tierHeader("edited", "보정본 폴더 (EVOTO 등)", editedHits.length)}
                     {tierOpen("edited") && editedSlice.map(item => renderHit(item))}
                     {originalHits.length > 0 && tierHeader("original", "원본 폴더 (폴더 바깥·보정원본)", originalHits.length)}
                     {tierOpen("original") && originalSlice.map(item => renderHit(item))}
                     {shownFlat.length > shownLimit && <button type="button" onClick={() => setShownCounts(current => ({ ...current, [group.modelName]: shownLimit + THUMBNAIL_PAGE }))} style={{ alignSelf: "center", border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#fff", padding: "10px 14px", cursor: "pointer", fontWeight: 700, color: wmsColors.ink }}>사진 {Math.min(THUMBNAIL_PAGE, shownFlat.length - shownLimit)}장 더 표시 ({shownFlat.length - shownLimit}장 남음)</button>}
                     {shownFlat.length > shownLimit && <button type="button" onClick={() => setShownCounts(current => ({ ...current, [group.modelName]: shownFlat.length }))} style={{ alignSelf: "center", border: "1px solid #d9822b", borderRadius: 8, background: "#d9822b", color: "#fff", padding: "10px 14px", cursor: "pointer", fontWeight: 700 }}>전체 보기 ({shownFlat.length - shownLimit}장 모두)</button>}
                    {photos.hits.length >= 400 && <p style={{ color: "#7a3d00", fontWeight: 700 }}>⚠ 사진이 많아 처음 400장만 찾았습니다. 필요한 사진이 없으면 연결표의 사진폴더 지정을 고쳐야 하니 알려주세요.</p>}
                  </div>}
                  {photos?.note && <div style={{ color: wmsColors.ink, fontSize: 12, marginTop: 7 }}>{photos.note}</div>}
                  {photos && !photos.error && nextPhotoLevel(photos) > 0 && <div style={{ marginTop: 8 }}><button type="button" onClick={() => photos.loading ? stopPhotoSearch(group.modelName) : void expandPhotos(first, group.items)} title={photos.loading ? "지금까지 찾은 사진은 그대로 두고 검색을 멈춥니다." : undefined} style={{ border: `1px solid ${wmsColors.slate}`, borderRadius: 8, background: "#fff", padding: "8px 12px", cursor: "pointer", fontWeight: 700, fontSize: 13, color: wmsColors.slate }}>{photos.loading ? "사진 찾는 중… (누르면 검색 멈춤)" : `${LEVEL_BUTTON_LABELS[nextPhotoLevel(photos)]} →`}</button></div>}
                  {photos && !photos.loading && <div style={{ color: wmsColors.muted, fontSize: 11, marginTop: 7 }}>사진 후보 {photos.hits.length}개{photos.source ? ` · ${photos.source}` : ""} · 선택 {photos.hits.filter(hit => hit.selected).length}/{MAX_SELECTED_PHOTOS}장</div>}
                </article>;
  };

  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: "16px 16px 32px", fontFamily: "sans-serif" }}>
      {dragBox && <div aria-hidden style={{ position: "fixed", left: dragBox.left, top: dragBox.top, width: dragBox.width, height: dragBox.height, border: `1px solid ${wmsColors.slate}`, background: "rgba(90, 110, 100, 0.18)", pointerEvents: "none", zIndex: 50 }} />}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, color: wmsColors.ink, fontSize: 26 }}>상품등록 사진선택</h1>
        </div>
        <Link href="/" style={{ display: "inline-flex", alignItems: "center", minHeight: 48, padding: "0 28px", borderRadius: 10, border: "1px solid #b9cbbc", background: "#e3ede6", color: "#3f574b", fontWeight: 800, fontSize: 20, textDecoration: "none", whiteSpace: "nowrap" }}>AI 상품등록</Link>
      </div>

      {/* 등록 준비 등 결과 안내가 화면 맨 위에만 떠서 아래쪽 카드에서는 '무반응'처럼 보이던 문제: 어디서든 보이게 아래 고정 안내를 띄운다. */}
      {(folderMessage || openRegistrationHref) && (
        <div role="status" style={{ position: "fixed", left: "50%", bottom: 24, transform: "translateX(-50%)", zIndex: 1000, maxWidth: "min(720px, 92vw)", padding: "12px 18px", borderRadius: 12, background: "#2f3e36", color: "#fff", fontSize: 14, fontWeight: 700, boxShadow: "0 6px 24px rgba(0,0,0,.3)", display: "flex", gap: 12, alignItems: "center" }}>
          <span>{folderMessage}</span>
          {openRegistrationHref && <a href={openRegistrationHref} target="_blank" rel="noopener" onClick={() => setOpenRegistrationHref("")} style={{ color: "#fff", textDecoration: "underline", whiteSpace: "nowrap" }}>등록 화면 열기</a>}
          <button type="button" onClick={() => { setFolderMessage(""); setOpenRegistrationHref(""); }} style={{ background: "transparent", border: 0, color: "#fff", fontSize: 18, cursor: "pointer" }} aria-label="닫기">×</button>
        </div>
      )}

      <div style={{ marginBottom: 14 }}>
        <button type="button" onClick={() => void connectPhotoFolder().then(name => { setFolderName(name); setFolderMessage(""); }).catch(error => { if (error?.name !== "AbortError") setFolderMessage(error instanceof Error ? error.message : "사진 폴더 연결 실패"); })}>사진 원본 폴더 연결</button>
        <span style={{ marginLeft: 8, fontSize: 12 }}>{folderName ? `연결: ${folderName}` : "PC에서 구글드라이브 동기화 사진 폴더를 한 번 선택해주세요."}</span><span style={{ marginLeft: 12 }}><FolderInstallLink /></span>
        {folderMessage && <p role="status">{folderMessage}</p>}
        {openRegistrationHref && <a href={openRegistrationHref} target="_blank" rel="noopener" onClick={() => setOpenRegistrationHref("")} style={{ display: "inline-block", margin: "4px 0", padding: "8px 16px", fontWeight: 800, textDecoration: "none", border: "1px solid currentColor", borderRadius: 8 }}>등록 화면 열기</a>}
      </div>

      <div style={{ border: `1px solid ${wmsColors.border}`, background: "#fff", borderRadius: 14, padding: 16, marginBottom: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
          {/* 2026-10-23 사용자 요청: '그 외 재등록SKU' 탭에 남은 모델이 없으면 칸·선택지를 숨긴다(탭은 그대로 두고, 현재상태에 '재등록'을 적어 다시 옮기면 다시 보인다). */}
          {([["제품DB 행", summary.total], ["실적저조 모델", summary.reregisterModels], ...(summary.otherModels > 0 ? [["그 외 재등록 모델", summary.otherModels]] : []), ["판매중지 모델", summary.stoppedModels], ["로켓 등록 증빙 확인", summary.rocketPending]] as [string, number][]).map(([label, value]) => (
            <div key={String(label)} style={{ background: wmsColors.surface, borderRadius: 10, padding: "10px 12px" }}><div style={{ color: wmsColors.muted, fontSize: 11 }}>{label}</div><strong style={{ color: wmsColors.ink, fontSize: 20 }}>{value}</strong></div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <input value={query} onChange={event => { setQuery(event.target.value); if (event.target.value.trim() && MODEL_LIST_STATUSES.has(status)) setStatus("all"); }} placeholder="모델명·모델SKU·SKU ID·바코드·상품명·Wing 등록상품ID 검색" style={{ flex: "1 1 340px", minHeight: 42, border: `1px solid ${wmsColors.border}`, borderRadius: 9, padding: "0 12px" }} />
          {query && <button type="button" onClick={() => { setQuery(""); try { window.sessionStorage.setItem(VIEW_KEY, JSON.stringify({ status, query: "" })); } catch {} }} title="검색어를 지웁니다." style={{ minHeight: 42, border: `1px solid ${wmsColors.border}`, borderRadius: 9, padding: "0 12px", background: "#fff", color: wmsColors.ink, fontWeight: 700, cursor: "pointer" }}>검색 초기화</button>}
          <button type="button" onClick={() => void loadCatalog()} disabled={loading} style={{ minHeight: 42, border: `1px solid ${wmsColors.border}`, borderRadius: 9, padding: "0 12px", background: "#fff", color: wmsColors.ink, fontWeight: 700, cursor: loading ? "wait" : "pointer" }}>{loading ? "새로 읽는 중…" : "제품DB 새로고침"}</button>
          <select value={status} onChange={event => setStatus(event.target.value)} style={{ minHeight: 42, border: `1px solid ${wmsColors.border}`, borderRadius: 9, padding: "0 10px", background: "#fff" }}>
            <option value="all">전체 상태</option><option value="waiting">신상등록대기 (사진 폴더)</option><option value="reregister">실적저조 SKU (실적저조SKU 탭)</option>{summary.otherModels > 0 && <option value="other-rereg">그 외 재등록 SKU (그 외 재등록SKU 탭)</option>}<option value="stopped">판매중지 SKU (판매중지SKU 탭)</option><option value="rocket-pending">로켓 등록 증빙 확인 필요</option><option value="rocket-new">Wing 등록검토 (Wing에만 있음)</option><option value="pending">DB에 SKU 없음</option><option value="issued">DB에 SKU 있음</option><option value="wims">WIMS 대조 후보 있음</option>
          </select>
        </div>
      </div>

      {!configured && !loading && <div style={{ border: `1px solid ${wmsColors.warn}`, background: wmsColors.warnSoft, borderRadius: 12, padding: 14, marginBottom: 14 }}>Google Sheets 연결 설정이 없어 상품을 읽지 못했습니다.</div>}
      {error && <div style={{ border: `1px solid ${wmsColors.warnSoftBorder}`, background: wmsColors.warnSoft, borderRadius: 12, padding: 14, marginBottom: 14 }}>{error}</div>}
      {exclusionError && <div role="alert" style={{ border: `1px solid ${wmsColors.warnSoftBorder}`, background: wmsColors.warnSoft, borderRadius: 12, padding: 14, marginBottom: 14 }}>{exclusionError}</div>}

      {/* 2026-11-10 신상등록대기: 상태 선택에서 고르면 카테고리 폴더와 그 안의 개별 제품 폴더를 이름 그대로 보여 준다. */}
      {status === "waiting" && (() => {
        const needle = clean(query);
        const categories = (waiting?.categories || []).map(category => {
          const categoryHit = !needle || clean(category.name).includes(needle);
          const children = categoryHit ? category.children : category.children.filter(child => clean(child.name).includes(needle));
          return { ...category, children, show: categoryHit || children.length > 0 };
        }).filter(category => category.show);
        const total = (waiting?.categories || []).reduce((sum, category) => sum + (category.children.length || 1), 0);
        (waiting?.categories || []).forEach(category => {
          if (category.children.length === 0) newModelFolders.current[category.name.toLowerCase()] = category.path;
          category.children.forEach(child => { newModelFolders.current[child.name.toLowerCase()] = child.path; });
        });
        const productCard = (folder: { name: string; path: string }) => renderGroupCard({ key: `wait:${folder.path}`, modelName: folder.name, productName: folder.name, items: [newProductItem(folder.name, folder)], topInbound: 0 }, <><div style={{ color: wmsColors.muted, fontSize: 12, marginTop: 4, overflowWrap: "anywhere" }}>신상품 폴더: {folder.path}</div><ProductInfoBox folderPath={folder.path} />{(() => {
          const models = modelsInFolderName(folder.name);
          const registered = models.length > 0 && models.every(model => items.some(item => clean(item.modelName).toLowerCase() === model || clean(item.modelSku).toLowerCase().startsWith(model)));
          return <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
            <button type="button" className="softSageButton" disabled={!registered || Boolean(finishing)} onClick={() => void finishWaiting(folder)} title={registered ? "사진을 상품등록자동저장 모델 폴더의 원본으로 옮기고 이 목록에서 뺍니다." : "제품DB에 모델이 모두 올라간 뒤에 누를 수 있습니다."} style={{ minHeight: 36, padding: "0 14px", borderRadius: 8, fontWeight: 700, cursor: finishing ? "wait" : registered ? "pointer" : "not-allowed" }}>{finishing === folder.path ? "옮기는 중…" : "등록완료 정리"}</button>
            <span style={{ fontSize: 12, color: registered ? wmsColors.greenDark : wmsColors.muted }}>{registered ? "제품DB 등록됨" : "제품DB에 아직 없음"}</span>
            {finishMessages[folder.path] && <span role="alert" style={{ fontSize: 12, color: wmsColors.warnText, fontWeight: 700 }}>{finishMessages[folder.path]}</span>}
          </div>;
        })()}</>, wmsColors.slate);
        return <section style={{ border: `2px solid ${wmsColors.slate}`, background: wmsColors.surface, borderRadius: 14, padding: 16, marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ color: wmsColors.ink, fontWeight: 900, fontSize: 18 }}>신상등록대기 · {waiting ? `${waiting.categories.length}개 카테고리 · ${total}개 폴더` : "목록 없음"}</div>
            <button type="button" className="softSageButton" disabled={waitingLoading} onClick={() => void reloadWaitingFolders()} style={{ minHeight: 36, minWidth: 110, padding: "0 14px", borderRadius: 8, fontWeight: 700, cursor: waitingLoading ? "wait" : "pointer" }}>{waitingLoading ? "읽는 중…" : waiting ? "목록 새로고침" : "목록 불러오기"}</button>
          </div>
          {/* 2026-11-11 목록은 컴퓨터마다 따로 저장되므로, 읽은 지 12시간이 넘었으면 새로고침을 누르라고 안내한다. */}
          {waiting && (() => {
            const readAt = new Date(waiting.readAt);
            const old = Date.now() - waiting.readAt > 12 * 60 * 60 * 1000;
            const label = `${readAt.getMonth() + 1}월 ${readAt.getDate()}일 ${String(readAt.getHours()).padStart(2, "0")}:${String(readAt.getMinutes()).padStart(2, "0")}`;
            return <p role={old ? "alert" : undefined} style={{ margin: "6px 0 0", color: old ? wmsColors.warnText : wmsColors.muted, fontSize: 12, fontWeight: old ? 700 : 400 }}>{old ? `이 컴퓨터에서 ${label}에 읽은 목록입니다. 그 뒤 폴더가 바뀌었을 수 있으니 '목록 새로고침'을 눌러 주세요.` : `이 컴퓨터에서 ${label}에 읽은 목록입니다.`}</p>;
          })()}
          <p style={{ margin: "6px 0 0", color: wmsColors.muted, fontSize: 12 }}>{waiting ? <>{waiting.base} 폴더 안의 카테고리를 누르면 그 안의 폴더가 이름 그대로 나옵니다. 새 폴더를 넣었으면 &apos;목록 새로고침&apos;을 누르세요.</> : "신상등록대기 폴더 안의 폴더 목록을 아직 읽지 않았습니다. '목록 불러오기'를 눌러주세요."}</p>
          {waitingError && <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
            <p role="alert" style={{ color: wmsColors.warnText, fontSize: 13, fontWeight: 700, margin: 0 }}>{waitingError}</p>
            <p style={{ color: wmsColors.ink, fontSize: 13, margin: 0 }}>{folderName ? <>지금 이 컴퓨터에 연결된 사진 폴더: <b>{folderName}</b></> : "이 컴퓨터에는 사진 폴더가 아직 연결되지 않았습니다."}</p>
            <button type="button" className="softBeigeButton" style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer", maxWidth: 260 }}
              onClick={() => void connectPhotoFolder().then(name => { setFolderName(name); setWaitingError(""); void reloadWaitingFolders(); }).catch(error => { if (error?.name !== "AbortError") setWaitingError(error instanceof Error ? error.message : "사진 폴더 연결 실패"); })}>사진 폴더 다시 연결</button>
          </div>}
          {waiting && <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
            {categories.length === 0 && <p style={{ color: wmsColors.muted, fontSize: 13, margin: 0 }}>{waiting.categories.length ? "검색어에 맞는 폴더가 없습니다." : "신상등록대기 폴더 안에 폴더가 없습니다."}</p>}
            {categories.map(category => {
              if (category.children.length === 0) return <div key={category.path}>{productCard(category)}</div>;
              const expanded = waitingCatOpen[category.path] ?? Boolean(needle);
              return <div key={category.path} style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                  <div style={{ color: wmsColors.ink, fontWeight: 900, fontSize: 16 }}>{category.name} · {category.children.length}개 폴더</div>
                  <button type="button" className="softBeigeButton" onClick={() => setWaitingCatOpen(current => ({ ...current, [category.path]: !expanded }))} style={{ minHeight: 36, minWidth: 90, padding: "0 14px", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>{expanded ? "접기" : "펼치기"}</button>
                </div>
                {expanded && <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                  {category.children.slice(0, waitingLimit).map(child => <div key={child.path}>{productCard(child)}</div>)}
                  {category.children.length > waitingLimit && <button type="button" className="softBeigeButton" onClick={() => setWaitingLimit(limit => limit + 30)} style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>더 보기 ({category.children.length - waitingLimit}개 남음)</button>}
                </div>}
              </div>;
            })}
          </div>}
        </section>;
      })()}

      {status !== "waiting" && rejectedGroups.length > 0 && <section style={{ border: `2px solid ${wmsColors.warn}`, background: wmsColors.warnSoft, borderRadius: 14, padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div style={{ color: wmsColors.warnText, fontWeight: 900, fontSize: 18 }}>반려 · 보완 후 재등록 · {rejectedGroups.length}건</div>
          {!query.trim() && <button type="button" className="softBeigeButton" onClick={() => setRejectedOpen(open => !open)} style={{ minHeight: 36, minWidth: 90, padding: "0 14px", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>{rejectedOpen ? "접기" : "펼치기"}</button>}
        </div>
        <p style={{ margin: "6px 0 4px", color: wmsColors.ink, fontSize: 12 }}>여기 있는 모델은 아래 재등록 목록에서 빠집니다. 이 카드에서 바로 등록 준비·사진검색·재등록 제외를 하세요.</p>
        <p style={{ margin: "0", color: wmsColors.muted, fontSize: 12 }}>등록일은 반려일이 아닙니다. 상세 반려 사유와 반려일은 쿠팡 반려 안내에서 확인해 주세요.</p>
        {(rejectedOpen || Boolean(query.trim())) && <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {/* 2026-10-21: 반려 카드마다 쿠팡에 남아 있는 예전 SKU 후보를 찾아 바로 단종 신청 목록에 넣게 한다. */}
          {rejectedGroups.map(stage => renderGroupCard(stage.group, <><StageInfo stage={stage} /><LegacySkuCandidates names={[...stage.group.items.map(item => item.productName), ...stage.wimsRows.map(row => row.productName)].filter(Boolean)} /></>, wmsColors.warn))}
        </div>}
      </section>}
      {/* 모델SKU가 없어 제품DB 모델과 연결되지 않은 WIMS 반려 기록 — 대부분 사이트 사용 전 반려 후 이미 다시 올린 상품이라
          조치 대상이 아니다(2026-10-07 사용자 확인). 지우지 않고 접어서만 보관한다. */}
      {status !== "waiting" && unmatchedRejectedRows.length > 0 && <details style={{ marginBottom: 16, border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", padding: "10px 14px" }}>
        <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 800, color: wmsColors.muted }}>지난 WIMS 반려 기록 {unmatchedRejectedRows.length}건 보기 (모델 미연결 · 이미 다시 올린 상품)</summary>
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {unmatchedRejectedRows.map((row, index) => <article key={`${row.modelSku}|${row.estimateId}|${index}`} style={{ border: `1px solid ${wmsColors.warnSoftBorder}`, background: "#fff", borderRadius: 10, padding: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "start" }}>
              <div style={{ color: wmsColors.ink, fontWeight: 800 }}>{row.productName || "상품명 미확인"}</div>
              <span style={{ color: wmsColors.muted, fontWeight: 800, fontSize: 12 }}>지난 반려 · 모델 미연결</span>
            </div>
            <WimsRowLine row={row} />
          </article>)}
        </div>
      </details>}

      {status !== "waiting" && progressGroups.length > 0 && <section style={{ border: `2px solid ${wmsColors.slate}`, background: wmsColors.surface, borderRadius: 14, padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div style={{ color: wmsColors.ink, fontWeight: 900, fontSize: 18 }}>등록 진행 중 · {progressGroups.length}개 모델</div>
          {!query.trim() && <button type="button" className="softBeigeButton" onClick={() => setProgressOpen(open => !open)} style={{ minHeight: 36, minWidth: 90, padding: "0 14px", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>{progressOpen ? "접기" : "펼치기"}</button>}
        </div>
        <p style={{ margin: "6px 0 0", color: wmsColors.muted, fontSize: 12 }}>이미 등록파일을 만들었거나 WIMS 승인을 기다리는 모델입니다. 아래 재등록 목록에는 나오지 않습니다. 진행 상태는 제품DB 현재상태와 마지막으로 가져온 WIMS 등록 결과 기준입니다.</p>
        {(progressOpen || Boolean(query.trim())) && <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {progressGroups.map(stage => renderGroupCard(stage.group, <StageInfo stage={stage} />, wmsColors.slate))}
        </div>}
      </section>}

      {/* 창을 다시 누를 때의 자동 새로고침은 목록을 그대로 둔 채 뒤에서 읽는다(처음 한 번만 로딩 화면). */}
      {status === "waiting" ? null : loading && !items.length ? <p style={{ color: wmsColors.muted }}>상품 연결 대장을 읽는 중입니다.</p> : (
        <div style={{ display: "grid", gap: 10 }}>
          {(MODEL_LIST_STATUSES.has(status) || reregistrationGroups.length > 0) && <section style={{ border: `2px solid ${wmsColors.warnSoftBorder}`, background: wmsColors.warnSoft, borderRadius: 14, padding: 16, marginBottom: 2 }}>
            <div style={{ color: wmsColors.warnText, fontWeight: 900, fontSize: 16 }}>{status === "reregister" ? "실적저조 SKU · 재등록 작업 묶음" : status === "other-rereg" ? "그 외 재등록 SKU · 재등록 작업 묶음" : status === "stopped" ? "판매중지 SKU · 재등록 작업 묶음" : status === "rocket-new" ? "Wing 등록검토 · Wing에만 있는 상품" : "모델별 목록"} · {reregistrationGroups.length}개 모델</div>
            {status === "rocket-new" && <p style={{ margin: "6px 0 10px", fontSize: 12, color: wmsColors.ink }}>쿠팡 Wing에만 있고 로켓(Supplier Hub)에는 없는 상품입니다. 로켓에 같은 상품이나 같은 모델이 있는 것은 중복 반려를 막으려고 뺐어요. 오래돼 등록하지 않을 상품은 "삭제"로 목록에서 빼세요(쿠팡·Wing 상품은 그대로). 사진검색은 구글드라이브 사진 폴더 전체에서 모델명으로 찾아서 처음 한 번은 오래 걸릴 수 있어요.</p>}
            {!manualExclusions && <p style={{ fontSize: 12 }}>재등록 제외 목록을 확인하는 중입니다. 확인 전에는 등록 준비를 할 수 없습니다.</p>}
            {manualExclusions && (() => {
              const shownExclusions = Object.values(manualExclusions).map(entry => ({ entry, productName: allModelGroups.get(clean(entry.modelName))?.productName || "" })).filter(({ entry, productName }) => !query || clean(`${entry.modelName} ${productName}`).includes(clean(query)));
              if (!shownExclusions.length) return null;
              // 평소에는 접어 두고 제목 줄만 보여 준다(누르면 펼쳐짐).
              return <details style={{ margin: "8px 0 12px", padding: 12, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#fff" }}>
                <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 900 }}>재등록 제외 모델 {shownExclusions.length}개 ▸ (눌러서 펼치기)</summary>
                {shownExclusions.map(({ entry, productName }) => <div key={clean(entry.modelName)} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 7, fontSize: 12 }}><b>{entry.modelName}</b><span style={{ color: wmsColors.ink, fontWeight: 700 }}>{productName || "상품명 없음(제품DB에 없음)"}</span><span>사유: {entry.reason}</span><button type="button" onClick={() => void changeExclusion(entry.modelName, null)} disabled={Boolean(savingExclusion)} style={neutralPillStyle}>제외 해제</button></div>)}
              </details>;
            })()}
            <div style={{ display: "grid", gap: 8 }}>
              {reregistrationGroups.slice(0, groupLimit).map(group => renderGroupCard(group))}
            </div>
            {reregistrationGroups.length > groupLimit && <button type="button" onClick={() => setGroupLimit(current => current + 100)} style={{ ...neutralPillStyle, marginTop: 10 }}>모델 100개 더 보기 ({reregistrationGroups.length - groupLimit}개 남음)</button>}
          </section>}
          {status === "rocket-new" && rocketItems && (() => {
            const byProduct = new Map<string, RocketPendingItem[]>();
            const matchedGroupKeys = new Set(filteredItems.filter(isRocketPendingItem).map(quickGroupKey));
            for (const item of rocketItems) {
              const key = quickGroupKey(item);
              if (matchedGroupKeys.has(key)) byProduct.set(key, [...(byProduct.get(key) || []), item]);
            }
            const quickNeedle = clean(quickQuery);
            const products = [...byProduct.entries()].filter(([, productItems]) => !quickNeedle || productItems.some(item =>
              searchTextOf(item).includes(quickNeedle)));
            const shownProducts = quickNeedle ? products : products.slice(0, quickLimit);
            const selectedGroups = products.filter(([key]) => quickSelectedProducts.has(key));
            const selectedItems = selectedGroups.flatMap(([, productItems]) => productItems);
            const selectedProductCount = selectedGroups.length;
            const allShownSelected = shownProducts.length > 0 && shownProducts.every(([name]) => quickSelectedProducts.has(name));
            return <details open style={{ border: `1px solid ${wmsColors.border}`, background: "#fff", borderRadius: 14, padding: "12px 16px" }}>
              <summary style={{ cursor: "pointer", color: wmsColors.ink, fontWeight: 900, fontSize: 15 }}>빠른 정리 · {products.length.toLocaleString()}개 묶음</summary>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
                <input type="search" aria-label="빠른 정리 상품 검색" placeholder="삭제할 상품 검색 · 상품명, 모델명, SKU, 옵션" value={quickQuery} disabled={bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onChange={event => {
                  setQuickQuery(event.target.value);
                  setQuickSelectedProducts(new Set());
                  setQuickLimit(100);
                }} style={{ flex: "1 1 280px", minWidth: 0, minHeight: 44, padding: "0 12px", border: `1px solid ${wmsColors.border}`, borderRadius: 8, fontSize: 14 }} />
                {quickQuery && <button type="button" disabled={bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onClick={() => { setQuickQuery(""); setQuickSelectedProducts(new Set()); setQuickLimit(100); }} style={{ ...neutralPillStyle, minHeight: 44 }}>검색 초기화</button>}
              </div>
              {quickNeedle && <p role="status" style={{ margin: "6px 0", fontSize: 12, color: wmsColors.muted }}>검색 결과 {products.length.toLocaleString()}개 묶음을 모두 표시합니다. 검색어를 바꾸면 선택이 초기화됩니다.</p>}
              <p style={{ margin: "6px 0 10px", fontSize: 12, color: wmsColors.muted }}>모델명 기준으로 옵션을 묶고, 모델명이 없으면 상품명으로 묶습니다. 삭제하면 묶음의 모든 옵션이 Wing 등록검토 관련 목록에서 제외됩니다. 현재 표시된 묶음만 전체 선택됩니다.</p>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10, fontSize: 12 }}>
                <label style={{ display: "inline-flex", gap: 8, alignItems: "center", minHeight: 44, padding: "0 10px", border: `1px solid ${wmsColors.border}`, borderRadius: 8, fontWeight: 800, cursor: "pointer" }}>
                  <input type="checkbox" style={{ width: 24, height: 24, margin: 0, accentColor: wmsColors.slate, cursor: "pointer" }} checked={allShownSelected} disabled={bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onChange={event => {
                    const checked = event.target.checked;
                    setQuickSelectedProducts(current => {
                      const next = new Set(current);
                      for (const [name] of shownProducts) if (checked) next.add(name); else next.delete(name);
                      return next;
                    });
                  }} /> {quickNeedle ? "검색 결과" : "현재 표시된"} {shownProducts.length.toLocaleString()}개 묶음 전체 선택
                </label>
                <span>삭제 선택 {selectedProductCount.toLocaleString()}개 묶음 · 옵션 {selectedItems.length.toLocaleString()}개</span>
                <button type="button" disabled={!selectedProductCount || bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onClick={() => setQuickSelectedProducts(new Set())} style={{ ...neutralPillStyle, minHeight: 44 }}>선택 초기화</button>
                <button type="button" disabled={!selectedProductCount || bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onClick={() => bulkDelete(selectedItems, selectedProductCount)} style={{ minHeight: 34, padding: "0 14px", borderRadius: 8, border: "1px solid #dfbdb2", background: "#f2dfd8", color: "#7f4032", fontWeight: 800, fontSize: 12, cursor: bulkDeleting ? "wait" : "pointer" }}>{bulkDeleting ? "선택 상품 저장 중…" : `선택 ${selectedProductCount.toLocaleString()}개 삭제`}</button>
              </div>
              {rocketError && <p role="alert" style={{ margin: "6px 0 10px", color: wmsColors.warnText, fontWeight: 700, fontSize: 12 }}>{rocketError}</p>}
              {lastDeleted && <div role="status" style={{ position: "sticky", top: 0, zIndex: 5, display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", padding: "8px 12px", marginBottom: 8, borderRadius: 8, background: "#f2dfd8", color: "#7f4032", fontSize: 12, fontWeight: 700 }}>
                <span>삭제했어요 · {lastDeleted.name}</span>
                <button type="button" onClick={() => void undoQuickDelete()} disabled={undoingQuickDelete || bulkDeleting} style={{ minHeight: 30, padding: "0 12px", borderRadius: 8, border: "1px solid #c7b9a8", background: "#e9ddcf", color: "#4b4744", fontWeight: 800, fontSize: 12, cursor: undoingQuickDelete ? "wait" : "pointer" }}>{undoingQuickDelete ? "되돌리는 중…" : "되돌리기"}</button>
              </div>}
              <div style={{ display: "grid", gap: 4 }}>
                {shownProducts.map(([key, productItems]) => {
                  const first = productItems[0];
                  const name = first.productName || "상품명 없음";
                  const groupName = first.modelName ? `${first.modelName} · ${name}` : name;
                  const link = first.exposedProductId ? `https://www.coupang.com/vp/products/${encodeURIComponent(first.exposedProductId)}` : "";
                  const imageUrl = productItems.map(item => item.imageUrl || quickImagesByProductId.get(item.exposedProductId || "")).find(Boolean) || "";
                    return <div key={key} style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr) auto", gap: 10, alignItems: "center", padding: "6px 8px", borderBottom: `1px solid ${wmsColors.border}` }}>
                      <label style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 44, height: 44, cursor: "pointer" }}>
                        <input type="checkbox" aria-label={`${groupName} 삭제 선택`} style={{ width: 24, height: 24, margin: 0, accentColor: wmsColors.slate, cursor: "pointer" }} checked={quickSelectedProducts.has(key)} disabled={bulkDeleting || quickDeleting.size > 0 || undoingQuickDelete} onChange={event => {
                          const checked = event.target.checked;
                          setQuickSelectedProducts(current => { const next = new Set(current); if (checked) next.add(key); else next.delete(key); return next; });
                        }} />
                      </label>
                    <div style={{ minWidth: 0, display: "flex", gap: 10, alignItems: "center" }}>
                      <QuickProductImage url={imageUrl} name={name || "상품명 없음"} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: wmsColors.ink, overflowWrap: "anywhere" }}>{name || "상품명 없음"}</div>
                      <div style={{ fontSize: 11, color: wmsColors.muted, display: "flex", gap: "2px 10px", flexWrap: "wrap" }}>
                        <span>{first.modelName || "모델명 없음"}</span>
                        <span>옵션 {productItems.length}개{productItems.some(item => item.optionLabel) ? ` · ${productItems.map(item => item.optionLabel).filter(Boolean).slice(0, 4).join(", ")}${productItems.length > 4 ? " …" : ""}` : ""}</span>
                        <span>Wing {first.orderableStatus || "상태 미확인"}</span>
                        {link && <a href={link} target="_blank" rel="noreferrer" style={{ color: wmsColors.slate, fontWeight: 700 }}>쿠팡에서 보기 ↗</a>}
                        {link && <ProductLinkCopy url={link} name={name || "상품명 없음"} />}
                      </div>
                      </div>
                    </div>
                    <button type="button" onClick={() => void quickDelete(key, `${groupName} (옵션 ${productItems.length}개)`, productItems)} disabled={quickDeleting.has(key) || bulkDeleting} style={{ minHeight: 34, padding: "0 14px", borderRadius: 8, border: "1px solid #dfbdb2", background: "#f2dfd8", color: "#7f4032", fontWeight: 800, fontSize: 12, cursor: quickDeleting.has(key) ? "wait" : "pointer" }}>{quickDeleting.has(key) ? "저장 중…" : "삭제"}</button>
                  </div>;
                })}
              </div>
              {!quickNeedle && products.length > quickLimit && <button type="button" onClick={() => setQuickLimit(current => current + 100)} style={{ ...neutralPillStyle, marginTop: 10 }}>묶음 100개 더 보기 ({(products.length - quickLimit).toLocaleString()}개 남음)</button>}
            </details>;
          })()}
          {status === "rocket-new" && !rocketItems && <p style={{ color: rocketError ? wmsColors.warnText : wmsColors.muted }}>{rocketError || "로켓 미등록 목록을 읽는 중입니다."}</p>}
          {status === "rocket-new" && rocketItems && unnamedItems.length > 0 && (() => {
            const byProduct = new Map<string, RocketPendingItem[]>();
            for (const item of unnamedItems) if (isRocketPendingItem(item)) byProduct.set(item.productName, [...(byProduct.get(item.productName) || []), item]);
            const products = [...byProduct.entries()].sort((a, b) => Number(b[1].some(item => item.orderableStatus === "정상")) - Number(a[1].some(item => item.orderableStatus === "정상")));
            return <section style={{ border: `1px solid ${wmsColors.border}`, background: "#fff", borderRadius: 14, padding: 16 }}>
              <div style={{ color: wmsColors.ink, fontWeight: 900, fontSize: 15 }}>모델명 연결 필요 · {products.length.toLocaleString()}개 상품 ({unnamedItems.length.toLocaleString()}개 SKU)</div>
              <p style={{ margin: "6px 0 10px", fontSize: 12, color: wmsColors.muted }}>모델명을 넣고 저장하면 위 목록으로 올라가서 사진검색·등록 준비를 할 수 있어요. 같은 상품의 옵션(SKU)에는 한 번에 들어가요.</p>
              <div style={{ display: "grid", gap: 8 }}>
                {products.slice(0, unnamedLimit).map(([name, productItems]) => <div key={name} style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", border: `1px solid ${wmsColors.border}`, borderRadius: 10, padding: 10 }}>
                  <div style={{ minWidth: 0, flex: "1 1 320px" }}>
                    <div style={{ fontWeight: 800, fontSize: 13, color: wmsColors.ink }}>{name || "상품명 없음"}</div>
                    <div style={{ fontSize: 11, color: wmsColors.muted, marginTop: 3 }}>SKU {productItems.length}개 · 옵션 {productItems.map(item => item.optionLabel).filter(Boolean).slice(0, 6).join(", ") || "단일"}{productItems.length > 6 ? " …" : ""} · 발주가능 {productItems.some(item => item.orderableStatus === "정상") ? "정상" : productItems[0].orderableStatus || "미확인"}</div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}><RocketModelEditor items={productItems} onSaved={reloadRocketItems} /><RocketDeleteButton items={productItems} onDone={reloadRocketItems} /></div>
                </div>)}
              </div>
              {products.length > unnamedLimit && <button type="button" onClick={() => setUnnamedLimit(current => current + 50)} style={{ ...neutralPillStyle, marginTop: 10 }}>상품 50개 더 보기 ({(products.length - unnamedLimit).toLocaleString()}개 남음)</button>}
            </section>;
          })()}
          {status === "rocket-new" && rocketItems && <details onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) { deletedOpenedRef.current = true; void loadDeletedRocketItems(); } }} style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", padding: "10px 14px" }}>
            <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 800, color: wmsColors.muted }}>삭제한 상품 보기{deletedRocketItems ? ` · ${new Set(deletedRocketItems.map(item => item.productName)).size.toLocaleString()}개` : ""}</summary>
            {!deletedRocketItems ? <p style={{ fontSize: 12, color: wmsColors.muted }}>읽는 중입니다.</p> : deletedRocketItems.length === 0 ? <p style={{ fontSize: 12, color: wmsColors.muted }}>삭제한 상품이 없습니다.</p> : <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
              {[...deletedRocketItems.reduce((map, item) => map.set(item.productName, [...(map.get(item.productName) || []), item]), new Map<string, RocketPendingItem[]>())].map(([name, productItems]) => <div key={name} style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", border: `1px solid ${wmsColors.border}`, borderRadius: 8, padding: "6px 10px", fontSize: 12 }}>
                <span>{name || "상품명 없음"} <span style={{ color: wmsColors.muted }}>· 옵션 {productItems.length}개{productItems[0].modelName ? ` · ${productItems[0].modelName}` : ""}</span></span>
                <RocketDeleteButton restore items={productItems} onDone={reloadRocketItems} />
              </div>)}
            </div>}
          </details>}
          {!MODEL_LIST_STATUSES.has(status) && status !== "rocket-new" && unnamedItems.slice(0, 200).map((item, index) => {
            const rowKey = `${item.skuId}|${item.modelSku}|${item.modelName}|${index}`;
            const wims = snapshot ? findWimsRow(item, snapshot.rows) : null;
            const photoKey = item.modelName || item.modelSku || item.productName;
            const photos = photoStates[photoKey];
            const imageUrl = getWmsDisplayImageUrl(externalUrl(item.imageUrl));
            const productLink = externalUrl(item.productLink);
            const reregistration = isReregistrationTarget(item);
            const rocketPending = !isRocketRegistered(item);
            const identityNeedsChecking = reregistration && !namedModelGroupKey(item);
            return <article key={rowKey} style={{ border: `1px solid ${wmsColors.border}`, background: "#fff", borderRadius: 12, padding: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12 }}>
                <div>
                  <div style={{ color: wmsColors.ink, fontWeight: 800 }}>{item.modelName || "모델명 없음"}</div>
                  <div style={{ color: wmsColors.muted, fontSize: 12, marginTop: 4 }}>{resolveDisplayNameAndOption(item.productName || "", item.optionLabel).name || "상품명 없음"}</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 9, fontSize: 12 }}><span>옵션: <b>{item.optionLabel || "미확인"}</b></span><span>모델SKU: <b>{item.modelSku || "미확인"}</b></span><span>기존 SKU ID: <b>{item.skuId || "미확인"}</b></span><span>바코드: <b>{item.barcode || "미확인"}</b></span><span>누적입고: <b>{item.cumulativeInbound ? `${(Number(item.cumulativeInbound) || 0).toLocaleString()}개` : "미확인"}</b></span><span>발주가능상태: <b>{item.orderableStatus || "미확인"}</b></span></div>
                  {wims && <div style={{ marginTop: 6, fontSize: 12, color: wmsColors.muted }}>WIMS 대조 후보 · {wims.statusLabel || "상태 미확인"} · SKU {wims.skuId || "미확인"} · 바코드 {wims.barcode || "미확인"} · 등록일 {wims.registeredAt || "미확인"} (DB 연결 확정 전)</div>}
                </div>
                <div style={{ textAlign: "right", minWidth: 150 }}><div style={{ color: reregistration ? wmsColors.warnText : item.skuId ? wmsColors.greenDark : wmsColors.warn, fontWeight: 800, fontSize: 12 }}>{identityNeedsChecking ? "식별정보 확인 필요" : reregistration ? "모델 전체 재등록 대상" : item.skuId ? "DB에 SKU 있음" : "승인정보 연결 필요"}</div><div style={{ color: wmsColors.muted, fontSize: 11, marginTop: 5 }}>DB 상태: {item.currentStatus || "미입력"}</div>{rocketPending && <div style={{ color: wmsColors.warnText, fontSize: 11, marginTop: 3 }}>R 바코드 미확인 · 등록 증빙 확인 필요</div>}</div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
                <button type="button" onClick={() => photos?.loading ? stopPhotoSearch(photoKey) : void searchPhotos(item)} disabled={!photoKey} style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#fff", padding: "7px 10px", cursor: "pointer", fontWeight: 700, color: wmsColors.ink }}>{photos?.loading ? "검색 멈춤" : "사진 후보 검색"}</button>
                {imageUrl && <a href={imageUrl} target="_blank" rel="noreferrer" aria-label="대표이미지 크게 보기" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: wmsColors.slate }}><img src={imageUrl} alt="대표이미지" width={42} height={42} loading="lazy" style={{ width: 42, height: 42, objectFit: "contain", border: `1px solid ${wmsColors.border}`, borderRadius: 6, background: wmsColors.surface }} /><span>대표이미지 원본 열기 ↗</span></a>}
                {productLink ? <>
                  <a href={productLink} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: wmsColors.slate }}>쿠팡 제품페이지 열기 ↗</a>
                  <span style={{ color: wmsColors.muted, fontSize: 11 }}>쿠팡이 자동 확인을 막아 상태를 대신 알려드릴 수 없습니다. 위 링크를 직접 열어 확인해주세요.</span>
                </> : <span style={{ color: wmsColors.muted, fontSize: 11 }}>쿠팡 제품주소: 미등록 · 해당 SKU를 광고센터에서 SKU ID로 검색해야 합니다.</span>}
                {item.skuId && <Link href={`/wms/products/${encodeURIComponent(item.skuId)}`} style={{ fontSize: 12, color: wmsColors.slate }}>SKU 상세 보기</Link>}
                {photos?.error && <span style={{ color: wmsColors.warnText, fontSize: 11 }}>{photos.error}</span>}
                {photos && !photos.loading && !photos.error && <span style={{ color: wmsColors.muted, fontSize: 11 }}>사진 후보 {photos.hits.length}개</span>}
              </div>
              {photos && photos.hits.length > 0 && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 6, marginTop: 10 }}>{photos.hits.slice(0, 8).map(hit => <div key={hit.id} style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 8, padding: 7, fontSize: 10, overflow: "hidden" }}><div style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{hit.fileName}</div><div style={{ color: wmsColors.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{hit.id}</div></div>)}</div>}
            </article>;
          })}
          {!MODEL_LIST_STATUSES.has(status) && status !== "rocket-new" && unnamedItems.length > 200 && <p style={{ color: wmsColors.muted, fontSize: 12 }}>검색 결과가 많아 처음 200개만 표시합니다. 검색어를 좁혀 주세요.</p>}
          {!MODEL_LIST_STATUSES.has(status) && (status !== "rocket-new" || rocketItems) && filteredItems.length === 0 && <div>
            <p style={{ color: wmsColors.muted, margin: "0 0 8px" }}>조건에 맞는 상품이 없습니다.{query.trim() ? " 제품DB에 없는 신상품이면 사진 폴더에서 찾아 바로 등록할 수 있습니다." : ""}</p>
            {query.trim().length >= 3 && <div style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", padding: 12, display: "grid", gap: 8 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 260px))", gap: 8 }}>
                {newFolders?.loading
                  ? <><span style={{ display: "flex", alignItems: "center", fontWeight: 700, color: wmsColors.ink }}>{newFolders.wide ? "전체 사진 폴더 찾는 중…" : "신상 폴더 찾는 중…"}</span><button type="button" className="softApricotButton" onClick={() => newFolderAbort.current?.abort()} style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>찾기 멈춤</button></>
                  : <><button type="button" className="softSageButton" onClick={() => void searchNewProductFolders(query)} style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>신상 폴더에서 &apos;{query.trim()}&apos; 찾기</button><button type="button" className="softBeigeButton" onClick={() => void searchNewProductFolders(query, true)} title="연결한 사진 폴더 전체를 찾습니다. 구글드라이브라 몇 분 걸릴 수 있습니다." style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>전체 사진 폴더에서 찾기(느림)</button></>}
              </div>
              {newFolders && !newFolders.loading && newFolders.query === query.trim() && (newFolders.error
                ? <p style={{ color: wmsColors.warnText, fontSize: 13, fontWeight: 700, margin: 0 }}>{newFolders.error}</p>
                : newFolders.folders.length === 0
                  ? <div style={{ display: "grid", gap: 8 }}>
                    <p style={{ color: wmsColors.muted, fontSize: 13, margin: 0 }}>{newFolders.wide ? "전체 사진 폴더(4단계 아래까지)" : "이름에 '신상'이 들어간 폴더"}에 &apos;{newFolders.query}&apos;가 들어간 폴더가 없습니다. 다른 곳에 있으면 '전체 사진 폴더에서 찾기'를 눌러주세요.</p>
                    {/* 2026-11-10 사진 검색은 이 컴퓨터에 연결한 폴더 안만 찾는다. 컴퓨터마다 결과가 다른 이유를 바로 알 수 있게 연결 폴더를 보여 준다. */}
                    <p style={{ color: wmsColors.ink, fontSize: 13, margin: 0 }}>{folderName ? <>지금 이 컴퓨터에 연결된 사진 폴더: <b>{folderName}</b>. 사진 검색은 이 컴퓨터에서 연결한 폴더 안만 찾습니다. 다른 컴퓨터와 결과가 다르면 같은 맨 위 폴더로 다시 연결해 주세요.</> : "이 컴퓨터에는 사진 폴더가 아직 연결되지 않았습니다. 아래 버튼으로 연결해 주세요."}</p>
                    <button type="button" className="softBeigeButton" style={{ minHeight: 40, borderRadius: 8, fontWeight: 700, cursor: "pointer", maxWidth: 260 }}
                      onClick={() => void connectPhotoFolder().then(name => { setFolderName(name); setFolderMessage(""); }).catch(error => { if (error?.name !== "AbortError") setFolderMessage(error instanceof Error ? error.message : "사진 폴더 연결 실패"); })}>사진 폴더 다시 연결</button>
                    {folderMessage && <p role="status" style={{ color: wmsColors.warnText, fontSize: 13, margin: 0 }}>{folderMessage}</p>}
                  </div>
                  : newFolders.folders.map((folder, index) => index === 0
                    ? <div key={folder.path}>{renderGroupCard({ key: `new:${folder.path}`, modelName: newFolders.query.toLowerCase(), productName: folder.name, items: [newProductItem(newFolders.query.toLowerCase(), folder)], topInbound: 0 }, <><div style={{ color: wmsColors.muted, fontSize: 12, marginTop: 4, overflowWrap: "anywhere" }}>신상품 폴더: {folder.path}</div><ProductInfoBox folderPath={folder.path} /></>, wmsColors.slate)}</div>
                    : <div key={folder.path} style={{ color: wmsColors.muted, fontSize: 12, overflowWrap: "anywhere" }}>같은 번호 폴더가 더 있습니다: {folder.path}</div>))}
            </div>}
          </div>}
        </div>
      )}
      {viewerHit && viewerState && viewer && <div role="dialog" aria-modal="true" aria-label="사진 크게 보기" onClick={() => setViewer(null)} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.82)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div onClick={event => event.stopPropagation()} style={{ display: "flex", alignItems: "center", gap: 12, maxWidth: "100%" }}>
          <button type="button" onClick={() => moveViewer(-1)} disabled={viewer.index === 0} aria-label="이전 사진" style={{ fontSize: 28, padding: "8px 14px", borderRadius: 8, border: 0, cursor: "pointer" }}>‹</button>
          <ZoomableImage src={viewerHit.preview} alt={viewerHit.fileName} photoId={viewerHit.id} />
          <button type="button" onClick={() => moveViewer(1)} disabled={viewer.index >= viewerState.hits.length - 1} aria-label="다음 사진" style={{ fontSize: 28, padding: "8px 14px", borderRadius: 8, border: 0, cursor: "pointer" }}>›</button>
        </div>
        <div onClick={event => event.stopPropagation()} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "center", marginTop: 12, color: "#fff", fontSize: 13 }}>
          <span>{viewer.index + 1} / {viewerState.hits.length} · {viewerHit.fileName} · {viewerHit.identity.folder}</span>
          {viewerCopyMessage && <span role="status" style={{ fontWeight: 700 }}>{viewerCopyMessage}</span>}
          {viewerHit.identity.kind !== "detail" && <label style={{ display: "flex", gap: 6, alignItems: "center", padding: "6px 12px", borderRadius: 6, background: "#fff", color: wmsColors.ink, fontWeight: 700, cursor: "pointer" }}><input type="checkbox" checked={viewerHit.selected} disabled={brokenPhotoIds.has(viewerHit.id) || viewerState.hiddenIds?.includes(viewerHit.id)} onChange={event => setPhotoSelected(viewer.model, viewerHit.id, event.target.checked)} style={{ width: 20, height: 20, margin: 0 }} />{viewerState.analysisId === viewerHit.id && <span style={{ color: wmsColors.greenDark }}>★</span>}</label>}
          {viewerHit.identity.kind !== "detail" && <button type="button" onClick={() => setAnalysisPhoto(viewer.model, viewerHit.id)} disabled={viewerState.analysisId === viewerHit.id} style={{ border: 0, borderRadius: 8, padding: "6px 12px", background: viewerState.analysisId === viewerHit.id ? "#e3ede6" : "#fff", color: wmsColors.ink, fontWeight: 700, cursor: "pointer" }}>{viewerState.analysisId === viewerHit.id ? "★ 분석용 사진" : "이 사진을 분석용으로"}</button>}
          <button type="button" onClick={() => downloadOriginal(viewerHit)} style={{ border: 0, borderRadius: 6, padding: "6px 12px", background: "#fff", color: wmsColors.ink, fontWeight: 700, cursor: "pointer" }}>이 파일 저장 ({(viewerHit.file.size / 1024 / 1024).toFixed(1)}MB)</button>
          <button type="button" onClick={() => void deletePhotos(viewer.model, [viewerHit.id])} disabled={Boolean(deletingPhotos)} style={{ border: 0, borderRadius: 6, padding: "6px 12px", background: wmsColors.warnSoft, color: wmsColors.warnText, fontWeight: 700, cursor: deletingPhotos ? "wait" : "pointer" }}>{deletingPhotos ? "삭제 중…" : "이 사진 삭제 (Del)"}</button>
          <button type="button" onClick={() => setViewer(null)} style={{ border: 0, borderRadius: 6, padding: "6px 12px", cursor: "pointer" }}>닫기 (Esc)</button>
        </div>
      </div>}
    </main>
  );
}

function WimsRowLine({ row }: { row: WimsRegistrationRow }) {
  const tone = row.status === "rejected" ? wmsColors.warnText : row.status === "approved" ? wmsColors.greenDark : wmsColors.ink;
  return <div style={{ display: "flex", gap: "2px 12px", flexWrap: "wrap", marginTop: 4, color: wmsColors.muted, fontSize: 12 }}>
    <span style={{ whiteSpace: "nowrap" }}>WIMS <b style={{ color: tone }}>{row.statusLabel || "상태 미확인"}</b></span>
    <span style={{ whiteSpace: "nowrap" }}>모델SKU <b>{row.modelSku || "-"}</b></span>
    <span style={{ whiteSpace: "nowrap" }}>견적서ID <b>{row.estimateId || "-"}</b></span>
    {row.skuId && <span style={{ whiteSpace: "nowrap" }}>SKU ID <b>{row.skuId}</b></span>}
    <span style={{ whiteSpace: "nowrap" }}>등록일 <b>{row.registeredAt || "미확인"}</b></span>
  </div>;
}

/** 위쪽 반려·진행 카드에 붙는 진행 단계와 WIMS 등록 건. */
function StageInfo({ stage }: { stage: StagedGroup }) {
  const rows = [...stage.wimsRows].sort((a, b) => registeredStamp(b) - registeredStamp(a));
  return <div style={{ marginTop: 8, padding: "8px 10px", borderRadius: 8, background: stage.kind === "rejected" ? wmsColors.warnSoft : wmsColors.surface }}>
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
      {stage.kind === "rejected"
        ? <b style={{ color: wmsColors.warnText }}>반려 · {stage.label}</b>
        : PROGRESS_STEPS.map((name, index) => <span key={name} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {index > 0 && <span style={{ color: wmsColors.muted }}>→</span>}
          <span style={{ padding: "3px 8px", borderRadius: 999, fontWeight: 800, background: index === stage.step ? wmsColors.slate : index < stage.step ? "#e3ede6" : "#fff", color: index === stage.step ? "#fff" : index < stage.step ? "#3f574b" : wmsColors.muted, border: `1px solid ${index === stage.step ? wmsColors.slate : wmsColors.border}` }}>{index + 1}. {name}</span>
        </span>)}
      {stage.kind === "progress" && <span style={{ color: wmsColors.ink, fontWeight: 700 }}>· {stage.label}</span>}
      <span style={{ color: wmsColors.muted }}>· 제품DB 상태 {stage.dbStatuses.join(", ") || "미입력"}</span>
    </div>
    {rows.slice(0, 6).map((row, index) => <WimsRowLine key={`${row.modelSku}|${row.estimateId}|${index}`} row={row} />)}
    {rows.length > 6 && <div style={{ color: wmsColors.muted, fontSize: 11, marginTop: 4 }}>이전 WIMS 등록 {rows.length - 6}건 더 있음</div>}
  </div>;
}

/**
 * 크게 보기 화면의 사진. 마우스 휠로 가리킨 곳을 확대/축소하고, 확대한 상태에서는 끌어서 옮긴다.
 * 더블클릭하면 그 자리를 3배로 확대(다시 더블클릭하면 전체 보기). 상세페이지 글씨 확인용.
 */
function ZoomableImage({ src: originalSrc, alt, photoId }: { src: string; alt: string; photoId: string }) {
  // 2026-11-13: 폴더를 열 때 받아 둔 파일 사본이 읽히지 않으면(원본 변경·권한 끊김) 폴더에서 원본을 다시 열어 한 번 더 시도한다.
  // 그래도 안 되면 빈 화면 대신 안내 문구를 보여 준다.
  const [retried, setRetried] = useState<{ from: string; url: string; failed: boolean } | null>(null);
  const reopening = useRef("");
  useEffect(() => () => { if (retried?.url) URL.revokeObjectURL(retried.url); }, [retried?.url]);
  const current = retried?.from === originalSrc ? retried : null;
  const src = current?.url || originalSrc;
  const loadFailed = Boolean(current?.failed);
  const handleBroken = () => {
    if (current || reopening.current === originalSrc) return;
    reopening.current = originalSrc;
    void reopenPhotoUrl(photoId).then(url => setRetried({ from: originalSrc, url: url || "", failed: !url }));
  };
  const boxRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const fit = natural && box.w && box.h ? Math.min(box.w / natural.w, box.h / natural.h) : 0;
  const view = useRef({ zoom, fit, natural, box });
  view.current = { zoom, fit, natural, box };

  useEffect(() => { setZoom(1); setNatural(null); }, [src]);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // (ox, oy) = 상자 안 마우스 위치. 확대 전후로 그 지점이 같은 자리에 머물도록 스크롤을 맞춘다.
  const zoomAt = useCallback((next: number, ox: number, oy: number) => {
    const el = boxRef.current;
    const { zoom: old, fit: base, natural: size, box: area } = view.current;
    if (!el || !size || !base) return;
    const target = Math.min(Math.max(next, 1), 12);
    if (target === old) return;
    const offset = (scale: number) => ({ x: Math.max((area.w - size.w * base * scale) / 2, 0), y: Math.max((area.h - size.h * base * scale) / 2, 0) });
    const before = offset(old), after = offset(target);
    const imageX = (el.scrollLeft + ox - before.x) / (base * old);
    const imageY = (el.scrollTop + oy - before.y) / (base * old);
    setZoom(target);
    requestAnimationFrame(() => {
      el.scrollLeft = imageX * base * target + after.x - ox;
      el.scrollTop = imageY * base * target + after.y - oy;
    });
  }, []);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(view.current.zoom * (event.deltaY < 0 ? 1.25 : 0.8), event.clientX - rect.left, event.clientY - rect.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const width = natural ? natural.w * fit * zoom : undefined;
  const height = natural ? natural.h * fit * zoom : undefined;
  const center = () => zoomAt(0, box.w / 2, box.h / 2);
  const step = (factor: number) => zoomAt(zoom * factor, box.w / 2, box.h / 2);
  return <div style={{ display: "grid", gap: 6, justifyItems: "center" }}>
    <div
      ref={boxRef}
      onMouseDown={event => { const el = boxRef.current; if (el && zoom > 1) { event.preventDefault(); drag.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop }; } }}
      onMouseMove={event => { const el = boxRef.current; if (el && drag.current) { el.scrollLeft = drag.current.left - (event.clientX - drag.current.x); el.scrollTop = drag.current.top - (event.clientY - drag.current.y); } }}
      onMouseUp={() => { drag.current = null; }}
      onMouseLeave={() => { drag.current = null; }}
      onDoubleClick={event => { const rect = event.currentTarget.getBoundingClientRect(); zoomAt(zoom > 1 ? 1 : 3, event.clientX - rect.left, event.clientY - rect.top); }}
      style={{ width: "min(80vw, 1200px)", height: "74vh", overflow: "auto", background: "#fff", borderRadius: 8, cursor: zoom > 1 ? (drag.current ? "grabbing" : "grab") : "zoom-in" }}
    >
      <div style={{ minWidth: "100%", minHeight: "100%", width: width, height: height, display: "flex", alignItems: "center", justifyContent: "center" }}>
        {loadFailed
          ? <div style={{ padding: 24, textAlign: "center", color: wmsColors.warnText, fontSize: 14, fontWeight: 700, lineHeight: 1.6 }}>원본 사진을 불러오지 못했습니다.<br /><span style={{ color: wmsColors.muted, fontWeight: 400 }}>사진 폴더 연결이 끊겼거나 구글드라이브가 파일을 동기화 중일 수 있습니다.<br />닫고 &apos;사진 폴더 다시 연결&apos;을 누른 뒤 다시 열어 주세요.</span></div>
          : /* eslint-disable-next-line @next/next/no-img-element */
            <img src={src} alt={alt} draggable={false} onError={handleBroken} onLoad={event => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} style={{ width, height, maxWidth: "none", display: "block", userSelect: "none" }} />}
      </div>
    </div>
    <div style={{ display: "flex", gap: 6, alignItems: "center", color: "#fff", fontSize: 12 }}>
      <button type="button" onClick={() => step(0.8)} style={{ border: 0, borderRadius: 6, padding: "4px 10px", cursor: "pointer" }}>－</button>
      <span style={{ minWidth: 48, textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
      <button type="button" onClick={() => step(1.25)} style={{ border: 0, borderRadius: 6, padding: "4px 10px", cursor: "pointer" }}>＋</button>
      <button type="button" onClick={center} style={{ border: 0, borderRadius: 6, padding: "4px 10px", cursor: "pointer" }}>전체 보기</button>
      <span>마우스 휠: 확대·축소 · 확대 후 끌어서 이동 · 더블클릭: 3배 확대</span>
    </div>
  </div>;
}

/*
 * 목록용 작은 사진. 한 번 만든 것은 브라우저에 기억해 두고, 처음에는 파일 안의 작은 미리보기를 쓰거나 원본을 3장씩 200px로 줄여 만든다.
 * 줄인 사진은 경로별로 기억해 두고, 크게 보기·다운로드·등록 준비는 원본 파일을 그대로 쓴다.
 */
const thumbnailCache = new Map<string, string>();
const thumbnailQueue: (() => void)[] = [];
let thumbnailsRunning = 0;

function queueThumbnail<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      thumbnailsRunning++;
      task().then(resolve, reject).finally(() => { thumbnailsRunning--; thumbnailQueue.shift()?.(); });
    };
    if (thumbnailsRunning < 3) run(); else thumbnailQueue.push(run);
  });
}

/**
 * 카메라 JPEG 앞부분(Exif)에 들어 있는 작은 미리보기를 꺼낸다. 파일 앞 128KB만 읽어서 매우 빠르다.
 * (이 PC의 사진 폴더는 브라우저에서 원본 전체를 읽는 속도가 초당 2~3MB 정도라 원본을 줄이는 방식은 느리다.)
 */
async function exifThumbnail(file: File): Promise<Blob | null> {
  if (!/\.jpe?g$/i.test(file.name)) return null;
  const bytes = new Uint8Array(await file.slice(0, 131072).arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const end = Math.min(at + 2 + length, bytes.length);
    const isExif = marker === 0xe1 && String.fromCharCode(...bytes.slice(at + 4, at + 8)) === "Exif";
    if (isExif) {
      for (let i = at + 10; i + 3 < end; i++) {
        if (bytes[i] !== 0xff || bytes[i + 1] !== 0xd8 || bytes[i + 2] !== 0xff) continue;
        for (let j = end - 2; j > i; j--) {
          if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) return new Blob([bytes.slice(i, j + 2)], { type: "image/jpeg" });
        }
        return null;
      }
      return null;
    }
    if (marker === 0xda) return null;
    at = end;
  }
  return null;
}

async function makeThumbnail(file: File): Promise<Blob | null> {
  const bitmap = await createImageBitmap(file, { resizeWidth: 200, resizeQuality: "medium" });
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.8));
}

/** 기억해 둔 작은 사진 → 파일 안 미리보기 → 원본 축소(3장씩) 순서. 새로 만든 것은 기억해 둔다. */
async function thumbnailBlob(photoId: string, file: File, stillWanted: () => boolean): Promise<Blob | null> {
  const saved = await loadSavedThumbnail(photoId, file).catch(() => undefined);
  if (saved) return saved;
  const made = await exifThumbnail(file).catch(() => null)
    ?? await queueThumbnail(async () => stillWanted() ? makeThumbnail(file) : null);
  if (made) void saveThumbnail(photoId, file, made).catch(() => {});
  return made;
}

function Thumbnail({ photoId, file, alt, onBroken }: { photoId: string; file: File; alt: string; onBroken: () => void }) {
  const [url, setUrl] = useState(() => thumbnailCache.get(photoId) || "");
  const [fallback, setFallback] = useState(0);
  const [broken, setBroken] = useState(false);
  // 2026-12-08 화면 근처에 온 사진만 미리보기를 만든다(전체 보기로 수백 장을 펼쳐도 느려지지 않게).
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => thumbnailCache.has(photoId) || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near) return;
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setNear(true); observer.disconnect(); } }, { rootMargin: "800px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (thumbnailCache.has(photoId)) { setUrl(thumbnailCache.get(photoId)!); return; }
    if (!near) return;
    let alive = true;
    void thumbnailBlob(photoId, file, () => alive)
      .then(blob => {
        const made = URL.createObjectURL(blob || file);
        thumbnailCache.set(photoId, made);
        if (alive) setUrl(made);
      })
      .catch(() => { if (alive) setUrl(URL.createObjectURL(file)); });
    return () => { alive = false; };
  }, [photoId, file, near]);
  if (broken) return <div style={{ width: 100, height: 100, display: "flex", alignItems: "center", justifyContent: "center", background: wmsColors.surface, color: wmsColors.warnText, fontSize: 11 }}>미리보기 오류</div>;
  if (!url) return <div ref={holder} style={{ width: 100, height: 100, display: "flex", alignItems: "center", justifyContent: "center", background: wmsColors.surface, color: wmsColors.muted, fontSize: 11 }}>불러오는 중…</div>;
  // eslint-disable-next-line @next/next/no-img-element
  // 2026-10-23: draggable={false} — 선택된 사진 위에서 끌기를 시작해도 브라우저 기본 '이미지 끌기'가 가로채지 않게 한다(드래그 해제용).
  return <img src={url} alt={alt} draggable={false} onError={() => {
    thumbnailCache.delete(photoId);
    if (fallback === 0) {
      setFallback(1);
      void queueThumbnail(() => makeThumbnail(file)).then(blob => setUrl(URL.createObjectURL(blob || file))).catch(() => setUrl(URL.createObjectURL(file)));
    } else if (fallback === 1) {
      setFallback(2);
      setUrl(URL.createObjectURL(file));
    } else { setBroken(true); onBroken(); }
  }} style={{ width: 100, height: 100, objectFit: "contain", userSelect: "none", WebkitUserDrag: "none" } as React.CSSProperties} />;
}
