import { normalizeCoupangImage } from "@/lib/image/normalize-coupang";
import { buildSkuRows, colorCode as skuColorCode } from "@/lib/excel/common";

export type ProductDbFile = {
  folder: string;
  filename: string;
  blob: Blob;
  path: string;
};

export type CollectResult = {
  files: ProductDbFile[];
  skipped: string[];
  readyFiles: string[];
  missingFiles: string[];
};

export function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, data] = dataUrl.split(",");
  const mime = meta.match(/data:(.*?);/)?.[1] || "application/octet-stream";
  if (meta.includes(";base64")) {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(data)], { type: mime });
}

export function colorCode(option: string) {
  return skuColorCode(option);
}

export function ringSizeNumber(size: string) {
  return size.replace(/[^0-9]/g, "");
}

export function buildSkuThumbFilenames(
  model: string,
  category: string,
  option: string,
  sizesCsv: string
) {
  return buildSkuRows({
    model,
    product: { category, colors: option, sizes: sizesCsv },
  }).map(row => row.thumbFile);
}

export type ImageOnlyInput = {
  category: string;
  model: string;
  sizesCsv: string;
  colorsCsv?: string;
  optionThumbs: Record<string, string>;
  /** 모델SKU별 사진이 명시되면 색상별 사진은 사용하지 않습니다. */
  skuImages?: Record<string, string>;
  additionalImages: (string | undefined)[];
  customImages?: { filename: string; dataUrl: string }[];
};

/** Builds only Coupang thumbnails and additional images. No quote, label, sheet, or DB side effects. */
export function collectProductImageFiles(input: ImageOnlyInput): ProductDbFile[] {
  if (!input.model) return [];
  const files: ProductDbFile[] = [];
  if (input.skuImages !== undefined) {
    const colors = input.colorsCsv ?? Object.keys(input.optionThumbs || {}).join(",");
    const skus = colors ? buildSkuRows({ model: input.model, product: { category: input.category, colors, sizes: input.sizesCsv } }).map(row => row.sku) : Object.keys(input.skuImages || {});
    for (const sku of skus) {
      const dataUrl = input.skuImages?.[sku];
      if (sku.startsWith(input.model) && dataUrl?.startsWith("data:image/")) pushFlat(files, `${sku}.jpg`, dataUrlToBlob(dataUrl));
    }
  } else {
    for (const [option, dataUrl] of Object.entries(input.optionThumbs || {})) {
      if (!dataUrl?.startsWith("data:image/")) continue;
      const blob = dataUrlToBlob(dataUrl);
      for (const filename of buildSkuThumbFilenames(input.model, input.category, option, input.sizesCsv)) {
        pushFlat(files, filename, blob);
      }
    }
  }
  input.additionalImages.forEach((dataUrl, index) => {
    if (!dataUrl?.startsWith("data:image/")) return;
    const filename = `${input.model}-${String(index + 1).padStart(2, "0")}.jpg`;
    pushFlat(files, filename, dataUrlToBlob(dataUrl));
  });
  for (const item of input.customImages || []) {
    if (!item.filename || !item.dataUrl?.startsWith("data:image/")) continue;
    pushFlat(files, item.filename, dataUrlToBlob(item.dataUrl));
  }
  return files;
}

export type ProductLabelInput = {
  model: string;
  manufactureYearMonth?: string;
  manufacturerName?: string;
  importerName?: string;
};

export type GoogleSheetSyncResult = {
  ok: boolean;
  message: string;
};

export function buildProductLabelLines(input: ProductLabelInput, now = new Date()): string[] {
  const model = input.model.trim();
  if (!model) throw new Error("라벨 모델명을 입력해주세요.");
  const ym = input.manufactureYearMonth?.trim() || `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}`;
  const manufacturerName = input.manufacturerName?.trim() || "프리스타일 협력사";
  const importerName = input.importerName?.trim() || "프리스타일";
  return [
    `1. 모델명 : ${model}`,
    `2. 제조연월 : ${ym}`,
    `3. 제조자명 : ${manufacturerName}`,
    `4. 수입자명 : ${importerName}`,
    "5. 주소 및 전화번호 : 경기도 고양시 탄현동 1559-1 / 010-5769-5602",
    "6. 제조국명 : 중국",
    "7. 사용연령 : 14세 이상",
    "8. 주의사항 : 분실, 파손주의",
  ];
}

export async function createLabelBlob(input: string | ProductLabelInput): Promise<Blob> {
  const values = typeof input === "string" ? { model: input } : input;
  const canvas = document.createElement("canvas");
  canvas.width = 900;
  canvas.height = 1200;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("라벨 캔버스를 만들 수 없습니다.");

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "#111111";
  ctx.lineWidth = 3;
  ctx.strokeRect(35, 35, 830, 1130);

  ctx.fillStyle = "#111111";
  ctx.textAlign = "center";
  ctx.font = "bold 32px Arial, sans-serif";
  ctx.fillText("전기용품 및 생활용품 안전관리법에 의한표시", 450, 105);

  const lines = buildProductLabelLines(values);

  ctx.textAlign = "left";
  ctx.font = "26px Arial, sans-serif";
  let y = 210;
  for (const line of lines) {
    if (line.length > 42) {
      const mid = line.indexOf(" / ");
      if (mid > 0) {
        ctx.fillText(line.slice(0, mid), 70, y);
        y += 48;
        ctx.fillText(line.slice(mid + 1).trim(), 70, y);
        y += 88;
        continue;
      }
    }
    ctx.fillText(line, 70, y);
    y += 100;
  }

  return dataUrlToBlob(canvas.toDataURL("image/jpeg", 0.96));
}

function pushFlat(files: ProductDbFile[], filename: string, blob: Blob) {
  if (files.some(file => file.path.toLowerCase() === filename.toLowerCase())) {
    throw new Error(`파일명이 중복되었습니다: ${filename}. 색상 옵션과 추가이미지 파일명을 확인해주세요.`);
  }
  files.push({ folder: "", filename, blob, path: filename });
}

function pushToFolder(files: ProductDbFile[], folder: string, filename: string, blob: Blob) {
  files.push({ folder, filename, blob, path: `${folder}/${filename}` });
}

export type CollectInput = {
  category: string;
  model: string;
  title: string;
  tags: string;
  product: Record<string, string>;
  analysis: unknown;
  ready: boolean;
  /** Reference product photos → 원본_01.jpg … */
  photos: string[];
  /** option → approved thumbnail dataUrl */
  optionThumbs: Record<string, string>;
  /** 모델SKU별 사진이 명시되면 색상별 사진은 사용하지 않습니다. */
  skuImages?: Record<string, string>;
  /** 전체옵션 → model-00.jpg */
  allOptionsImage?: string;
  /** include all-options in quote extras? default false */
  includeAllOptionsInQuote?: boolean;
  /** 추가이미지 01~04 */
  extra01?: string;
  extra02?: string;
  extra03?: string;
  extra04?: string;
  detailCut?: string;
  wear01?: string;
  wear02?: string;
  customImages?: { filename: string; dataUrl: string }[];
  detailPreview: string;
  sourcingUrl?: string;
  label?: Omit<ProductLabelInput, "model">;
};

function buildGoogleSheetPayload(input: CollectInput, optionImages: Record<string, string>, skuImages = input.skuImages) {
  const extras = [input.extra01, input.extra02, input.extra03, input.extra04];
  const customImages = (input.customImages || []).filter(item => item.dataUrl?.startsWith("data:image/") && item.filename);
  const additionalImageNames = [
    ...buildAdditionalImagesCsv(input.model, extras).split(",").filter(Boolean),
    ...customImages.map(item => item.filename),
  ];
  const additionalImagesCsv = additionalImageNames.join(",");
  return {
    product: input.product,
    model: input.model,
    title: input.title,
    tags: input.tags,
    additionalImages: additionalImageNames,
    additionalImagesCsv,
    sourcingUrl: input.sourcingUrl || "",
    optionImages,
    ...(skuImages !== undefined ? { skuImages } : {}),
  };
}

export async function syncProductDbToGoogleSheet(input: CollectInput, options: { addColorsOnly?: boolean; overstock?: boolean } = {}): Promise<GoogleSheetSyncResult> {
  if (!input.title) return { ok: false, message: "Google 시트 (상품명 없음)" };
  try {
    // 2026-11-25 옵션 사진을 240px로 줄여 보내서 거래처 발주서(984px 카드)에서 흐렸다. 1000px로 보내고,
    // 한 번에 보내는 양이 서버 요청 한도(약 4.5MB)에 가까우면 700px → 480px 순서로 자동으로 줄인다.
    const sheetImageSource = Object.entries(input.skuImages !== undefined ? input.skuImages || {} : input.optionThumbs || {});
    const SHEET_IMAGE_SIZES = [1000, 700, 480];
    const SHEET_IMAGE_MAX_CHARS = 3_000_000;
    let sheetImages: Record<string, string> = {};
    for (const size of SHEET_IMAGE_SIZES) {
      sheetImages = Object.fromEntries(await Promise.all(
        sheetImageSource.map(async ([option, dataUrl]) => [
          option,
          dataUrl?.startsWith("data:image/") ? await normalizeCoupangImage(dataUrl, size) : dataUrl,
        ])
      ));
      const totalChars = Object.values(sheetImages).reduce((sum, value) => sum + (value?.length || 0), 0);
      if (totalChars <= SHEET_IMAGE_MAX_CHARS) break;
    }
    const operationId = globalThis.crypto?.randomUUID?.() || `registration-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const requestBody = JSON.stringify({ ...buildGoogleSheetPayload(input, input.skuImages !== undefined ? {} : sheetImages, input.skuImages !== undefined ? sheetImages : undefined), syncMode: options.overstock ? "overstock" : options.addColorsOnly ? "addColors" : "reregisterStopped", operationId });
    let syncRes: Response | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        syncRes = await fetch("/api/google-sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: requestBody,
        });
        if (syncRes.status < 500 || attempt === 1) break;
      } catch (error) {
        lastError = error;
        if (attempt === 1) throw error;
      }
    }
    if (!syncRes) throw lastError instanceof Error ? lastError : new Error("Google 시트 연결 실패");
    const sync = await syncRes.json().catch(() => ({}));
    if (!syncRes.ok || sync?.error) return { ok: false, message: `Google 시트 (${sync?.error || "누적 실패"})` };
    if (!sync?.configured) return { ok: false, message: "Google 시트 연동 미설정" };
    if (sync?.duplicate) return { ok: false, message: "Google 시트 (중복 모델명이라 건너뜀)" };
    if (!sync?.synced) return { ok: false, message: "Google 시트 (저장 결과를 확인하지 못함)" };
    if (options.overstock) {
      const overstock = sync?.result || {};
      return { ok: true, message: `재고과다 탭 저장 완료 · 새 행 ${Number(overstock.added || 0)}개 · 덮어쓴 행 ${Number(overstock.updated || 0)}개${Number(sync?.backedUp || 0) ? ` (바뀌기 전 값 ${Number(sync.backedUp)}칸은 '재고과다_덮어쓰기기록' 탭에 보관)` : ""} · 제품DB는 변경하지 않음${overstock.missingHeaders?.length ? ` · 시트에 없는 열: ${overstock.missingHeaders.join(", ")}` : ""}` };
    }
    const staged = Number(sync?.registrationStage?.updatedRows || 0);
    if (sync?.result?.colorsAdded) return { ok: true, message: `Google 제품DB에 새 컬러 ${Number(sync.result.added || 0)}행 추가 완료 · 기존 행은 변경하지 않음` };
    if (sync?.reregistered) return { ok: true, message: `Google 시트 기존 ${staged}행 재등록 완료 · 누적정보 보존 · SKU/바코드/발주가능상태/제품링크/노출상품ID/옵션ID 초기화` };
    return { ok: true, message: staged > 0 ? `Google 시트 상품DB 누적 완료 · 등록파일생성 ${staged}행` : "Google 시트 상품DB 누적 완료" };
  } catch (error) {
    return { ok: false, message: `Google 시트 (${error instanceof Error ? error.message : "누적 실패"})` };
  }
}

/**
 * 2026-12-14 제품DB(재고과다 탭) 썸네일만 바꾸기: 5번 옵션 사진(모델SKU별)만 보내 이미 있는 행의 '이미지' 칸만 바꾼다.
 * 다른 칸·파일·도매꾹 썸네일은 건드리지 않는다. 바뀌기 전 이미지 수식은 '재고과다_덮어쓰기기록' 탭에 남는다.
 */
export async function replaceOverstockThumbsOnly(input: CollectInput): Promise<{ ok: boolean; message: string }> {
  try {
    const source = Object.entries(input.skuImages !== undefined ? input.skuImages || {} : {}).filter(([, dataUrl]) => dataUrl?.startsWith("data:image/"));
    if (!source.length) return { ok: false, message: "5번 옵션 사진 칸이 비어 있습니다. 제품DB에 넣을 제품컷을 옵션 칸에 넣어 주세요. 시트는 변경하지 않았습니다." };
    let skuImages: Record<string, string> = {};
    for (const size of [1000, 700, 480]) {
      skuImages = Object.fromEntries(await Promise.all(source.map(async ([sku, dataUrl]) => [sku, await normalizeCoupangImage(dataUrl, size)])));
      if (Object.values(skuImages).reduce((sum, value) => sum + value.length, 0) <= 3_000_000) break;
    }
    const operationId = globalThis.crypto?.randomUUID?.() || `thumb-only-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const res = await fetch("/api/google-sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...buildGoogleSheetPayload(input, {}, skuImages), syncMode: "overstockImageOnly", operationId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) return { ok: false, message: `제품DB 썸네일 바꾸기 실패 (${data?.error || res.status})` };
    if (!data?.configured) return { ok: false, message: "Google 시트 연동 미설정" };
    const updated: string[] = data?.imageOnly?.updated || [];
    const missing: string[] = data?.imageOnly?.missing || [];
    return { ok: true, message: `제품DB(재고과다 탭) 썸네일만 바꿈 · ${updated.length}개 옵션(${updated.join(", ")}) · 다른 칸·파일·도매꾹 썸네일은 그대로 · 바뀌기 전 사진은 '재고과다_덮어쓰기기록' 탭에 기록${missing.length ? ` · 재고과다 탭에 행이 없어 건너뜀: ${missing.join(", ")}` : ""}` };
  } catch (error) {
    return { ok: false, message: `제품DB 썸네일 바꾸기 실패 (${error instanceof Error ? error.message : "알 수 없는 오류"})` };
  }
}

export type OverstockPreview = {
  checked: boolean;
  existing: { sku: string; row: number; status: string; changes: { name: string; before: string; after: string }[] }[];
  newSkus: string[];
};

/** 2026-12-14 도매꾹용 저장 전에 재고과다 탭의 같은 모델SKU 행과 비교만 한다(시트는 바꾸지 않음, 사진은 보내지 않음). */
export async function previewOverstockSheet(input: CollectInput): Promise<OverstockPreview> {
  const body = JSON.stringify({ ...buildGoogleSheetPayload(input, {}, input.skuImages !== undefined ? {} : undefined), syncMode: "overstockPreview" });
  const res = await fetch("/api/google-sheet", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw new Error(`재고과다 탭 기존 행 확인 실패 (${data?.error || res.status}) · 구글시트와 파일은 아무것도 변경하지 않았습니다`);
  return { checked: Boolean(data?.checked), existing: Array.isArray(data?.existing) ? data.existing : [], newSkus: Array.isArray(data?.newSkus) ? data.newSkus : [] };
}

export function buildAdditionalImagesCsv(model: string, extras: (string | undefined)[]) {
  const names: string[] = [];
  extras.forEach((url, i) => {
    if (url?.startsWith("data:image/")) {
      names.push(`${model}-${String(i + 1).padStart(2, "0")}.jpg`);
    }
  });
  return names.join(",");
}

export async function collectProductDbFiles(
  input: CollectInput,
  collectOptions: { syncGoogleSheet?: boolean; editOnly?: boolean; skipQuote?: boolean } = {}
): Promise<CollectResult> {
  const files: ProductDbFile[] = [];
  const skipped: string[] = [];
  const readyFiles: string[] = [];
  const missingFiles: string[] = [];
  const { model, category } = input;

  if (!model) {
    return {
      files: [],
      skipped: ["모델명 없음"],
      readyFiles: [],
      missingFiles: ["모델명", "썸네일", "추가이미지", "상세", "라벨", "견적서"],
    };
  }

  // 2026-10-23 사용자 요청: 상품 생성 때 '원본' 폴더(원본_01.jpg …)는 저장하지 않는다.

  if (input.allOptionsImage?.startsWith("data:image/")) {
    const name = `${model}-00.jpg`;
    pushFlat(files, name, dataUrlToBlob(input.allOptionsImage));
    readyFiles.push(name);
  }

  const options = Object.keys(input.optionThumbs || {});
  if (input.skuImages !== undefined) {
    const skus = buildSkuRows({ model, product: { category, colors: input.product.colors || "", sizes: input.product.sizes || "" } });
    for (const sku of skus) {
      const dataUrl = input.skuImages?.[sku.sku];
      if (!dataUrl?.startsWith("data:image/")) {
        missingFiles.push(sku.thumbFile);
        skipped.push(`SKU 썸네일 없음: ${sku.sku}`);
        continue;
      }
      pushFlat(files, sku.thumbFile, dataUrlToBlob(dataUrl));
      readyFiles.push(sku.thumbFile);
    }
  } else if (options.length) {
    for (const option of options) {
      const dataUrl = input.optionThumbs[option];
      if (!dataUrl) continue;
      const blob = dataUrlToBlob(dataUrl);
      for (const filename of buildSkuThumbFilenames(
        model,
        category,
        option,
        input.product.sizes || ""
      )) {
        pushFlat(files, filename, blob);
        readyFiles.push(filename);
      }
    }
  } else {
    skipped.push("옵션별 썸네일 없음");
    missingFiles.push("옵션별 썸네일 SKU");
  }

  const customImages = (input.customImages || []).filter(
    item => item.dataUrl?.startsWith("data:image/") && item.filename
  );
  const extras = [input.extra01, input.extra02, input.extra03, input.extra04];
  extras.forEach((url, i) => {
    if (!url?.startsWith("data:image/")) {
      missingFiles.push(`${model}-${String(i + 1).padStart(2, "0")}.jpg`);
      return;
    }
    const name = `${model}-${String(i + 1).padStart(2, "0")}.jpg`;
    pushFlat(files, name, dataUrlToBlob(url));
    readyFiles.push(name);
  });

  if (input.detailCut?.startsWith("data:image/")) {
    const name = `${model}-detail.jpg`;
    pushFlat(files, name, dataUrlToBlob(input.detailCut));
    readyFiles.push(name);
  }
  if (input.wear01?.startsWith("data:image/")) {
    const name = `${model}-wear01.jpg`;
    pushFlat(files, name, dataUrlToBlob(input.wear01));
    readyFiles.push(name);
  }
  if (input.wear02?.startsWith("data:image/")) {
    const name = `${model}-wear02.jpg`;
    pushFlat(files, name, dataUrlToBlob(input.wear02));
    readyFiles.push(name);
  }

  if (input.detailPreview?.startsWith("data:image/")) {
    pushFlat(files, `${model}.jpg`, dataUrlToBlob(input.detailPreview));
    readyFiles.push(`${model}.jpg`);
  } else {
    skipped.push("상세페이지 미생성");
    missingFiles.push(`${model}.jpg`);
  }

  try {
    const labelBlob = await createLabelBlob({ model, ...input.label });
    pushFlat(files, `라벨_${model}.jpg`, labelBlob);
    readyFiles.push(`라벨_${model}.jpg`);
  } catch {
    skipped.push("라벨 생성 실패");
    missingFiles.push(`라벨_${model}.jpg`);
  }

  for (const item of customImages) {
    pushFlat(files, item.filename, dataUrlToBlob(item.dataUrl));
    readyFiles.push(item.filename);
  }

  const additionalImageNames = [
    ...buildAdditionalImagesCsv(model, extras).split(",").filter(Boolean),
    ...customImages.map(item => item.filename),
  ];
  const additionalImagesCsv = additionalImageNames.join(",");
  const payload = buildGoogleSheetPayload(input, input.optionThumbs || {});

  // 2026-11-04 견적서는 쿠팡 양식이 있는 모든 카테고리에서 만든다(사용자가 목록 관리에서 추가한 새 카테고리 포함).
  // 예전에는 6개 카테고리만 만들어서 여성모자 등은 견적서가 조용히 빠졌다. 못 만들면 이유를 알린다.
  if (collectOptions.editOnly || collectOptions.skipQuote) {
    // 2026-10-27 상품수정용 / 2026-12-08 도매꾹용: 견적서는 만들지 않는다.
  } else if (input.title) {
    try {
      // 견적서에는 옵션 이미지가 들어가지 않는다. 원본 data URL까지 보내면
      // 이미지가 많은 상품에서 Vercel 요청 용량을 초과해 견적서만 누락될 수 있다.
      const { optionImages: _unusedOptionImages, skuImages: _unusedSkuImages, ...quotePayload } = payload;
      const send = (extra: Record<string, unknown> = {}) => fetch("/api/export-quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...quotePayload, ...extra }),
      });
      let res = await send();
      if (res.status === 422) {
        // 쿠팡 필수 칸이 비어 있음 → 어느 칸인지 보여주고, 그래도 만들지 확인한다.
        const data = await res.clone().json().catch(() => ({}));
        const missing: string[] = Array.isArray(data.missingRequired) ? data.missingRequired : [];
        const ok = missing.length > 0 && window.confirm(
          `쿠팡 필수 칸이 비어 있습니다.\n\n- ${missing.join("\n- ")}\n\n기본정보의 '카테고리 전용 칸'이나 카테고리 기본값에서 채울 수 있습니다.\n비운 채로 견적서를 만들까요? (쿠팡에서 반려될 수 있습니다)`,
        );
        if (!ok) throw new Error(`필수 칸이 비어 있습니다: ${missing.join(", ")}`);
        res = await send({ allowMissingRequired: true });
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "견적서 생성 실패");
      }
      const quoteName = `견적서_${model}_${category}.xlsx`;
      pushFlat(files, quoteName, await res.blob());
      readyFiles.push(quoteName);
    } catch (error) {
      skipped.push(`견적서 미저장: ${error instanceof Error ? error.message : "실패"}`);
      missingFiles.push(`견적서_${model}_${category}.xlsx`);
    }
  } else {
    missingFiles.push("견적서");
  }

  if (input.title && collectOptions.syncGoogleSheet !== false) {
    const sync = await syncProductDbToGoogleSheet(input);
    if (sync.ok) readyFiles.push(sync.message);
    else skipped.push(sync.message);
  }
  if (input.sourcingUrl?.trim() && !collectOptions.editOnly) {
    pushFlat(
      files,
      "sourcing-url.txt",
      new Blob([input.sourcingUrl.trim()], { type: "text/plain;charset=utf-8" })
    );
    readyFiles.push("sourcing-url.txt");
  }

  return { files, skipped, readyFiles, missingFiles };
}

export const PRODUCT_DB_SUBFOLDERS = [] as const;
