import { NextRequest, NextResponse } from "next/server";
import { buildSkuRows, dimensionText, parseNumber, supplierLabel, supplyPrice } from "@/lib/excel/common";
import type { ExportPayload } from "@/lib/excel/types";
import { resolveMinComplyPrice } from "@/lib/domeggook/min-price";
import { OTHER_REREGISTRATION_TAB, STOPPED_TAB, pickLowPerformanceTab } from "@/lib/wms/retired-sku-tabs";
import { appendSheetRows, ensureHiddenSheet, ensureSheetColumns, fetchSheetRows, fetchSpreadsheetTabs, isWmsGoogleSheetsConfigured, updateSheetCells } from "@/lib/wms/google-sheets";

export const runtime = "nodejs";

async function callWebhook(body: unknown) {
  const webhookUrl = process.env.GOOGLE_SHEETS_WEB_APP_URL;
  if (!webhookUrl) return { configured: false, result: null };
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let result: any = {};
  try { result = JSON.parse(text); } catch { result = { raw: text }; }
  if (!response.ok) {
    const detail = String(result?.error || result?.raw || text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
    throw new Error(`Google 시트 응답 오류 (${response.status})${detail ? ` · ${detail}` : ""}`);
  }
  if (result?.ok === false) {
    const reason = String(result.error || "Apps Script 처리 실패");
    if (reason === "unauthorized") {
      throw new Error("Apps Script 비밀번호와 Vercel 환경변수 비밀번호가 서로 다릅니다.");
    }
    throw new Error(reason);
  }
  return { configured: true, result };
}

function productDbRow(values: {
  supplier: string; gender: string; category: string; model: string; modelSku: string; warehouse: string;
  image: string; title: string; color: string; size: string; dimension: string;
  cost: number; sale: number; supply: number; sourcingUrl: string;
}) {
  return [
    "", values.supplier, values.gender, values.category, values.model, values.modelSku,
    values.warehouse, "", values.image, values.title, values.color, values.size, values.dimension,
    values.cost || "", values.sale || "", values.supply,
    "", values.sourcingUrl || "", values.supply - values.cost, "", 0, 0,
    "", "", "", "", "", "", "", "", "", "", "", "",
  ];
}

const OVERSTOCK_TAB = "재고과다";
const OVERSTOCK_LOG_TAB = "재고과다_덮어쓰기기록";
const OVERSTOCK_LOG_HEADERS = ["기록시각", "모델명", "모델SKU", "행번호", "칸", "이전 값", "새 값"];
const OVERSTOCK_NUMBER_COLUMNS = ["원가(부가세포함)", "쿠팡 판매가", "공급가", "마진", "도매매 판매가", "최저판매준수가격"];

function sameOverstockValue(name: string, before: string, after: string) {
  if (OVERSTOCK_NUMBER_COLUMNS.includes(name)) {
    const a = Number(before.replace(/[^\d.-]/g, "")), b = Number(after.replace(/[^\d.-]/g, ""));
    if (Number.isFinite(a) && Number.isFinite(b) && before.trim() !== "" ) return a === b;
  }
  return before.replace(/\s+/g, " ").trim() === after.replace(/\s+/g, " ").trim();
}

/**
 * 2026-12-14 재고과다 탭(서비스 계정으로 읽기만)에서 같은 모델SKU 행을 찾아, Apps Script가 실제로 덮어쓸 칸 중 값이 달라지는 칸만 돌려준다.
 * Apps Script 규칙과 같게: 빈 값은 쓰지 않음, 이미지 칸은 사진 수식이라 비교하지 않음, 제조국명은 기존 값이 있으면 유지.
 */
async function compareOverstockRows(rows: Record<string, string | number>[]) {
  if (!isWmsGoogleSheetsConfigured()) return { checked: false, existing: [] as OverstockExisting[], newSkus: [] as string[] };
  const sheet = await fetchSheetRows(OVERSTOCK_TAB);
  const headers = (sheet[0] || []).map(h => String(h || "").trim());
  const skuCol = headers.indexOf("모델SKU");
  if (skuCol < 0) throw new Error("재고과다 탭 1행에서 '모델SKU' 열을 찾지 못했습니다.");
  const existing: OverstockExisting[] = [];
  const newSkus: string[] = [];
  for (const source of rows) {
    const sku = String(source["모델SKU"] || "").trim();
    const index = sheet.findIndex((row, i) => i > 0 && String(row[skuCol] || "").trim() === sku);
    if (index < 0) { newSkus.push(sku); continue; }
    const current = sheet[index];
    const changes: { name: string; before: string; after: string }[] = [];
    for (const [name, value] of Object.entries(source)) {
      const c = headers.indexOf(name);
      if (c < 0 || name === "모델SKU" || name === "이미지") continue;
      const after = String(value ?? "");
      if (!after.trim()) continue;
      const before = String(current[c] ?? "");
      if (name === "제조국명" && before.trim()) continue;
      if (!sameOverstockValue(name, before, after)) changes.push({ name, before, after });
    }
    existing.push({ sku, row: index + 1, status: String(current[headers.indexOf("현재상태")] ?? "").trim(), changes });
  }
  return { checked: true, existing, newSkus };
}

/** 재고과다 탭 1행에 머리글이 없으면 마지막 머리글 오른쪽에 추가한다(값·다른 칸은 건드리지 않음). */
async function ensureOverstockHeader(name: string) {
  const header = (await fetchSheetRows(OVERSTOCK_TAB))[0] || [];
  if (header.map(h => String(h || "").trim()).includes(name)) return;
  const tab = (await fetchSpreadsheetTabs()).find(t => t.title === OVERSTOCK_TAB);
  if (!tab) return;
  const col = header.length + 1;
  await ensureSheetColumns(tab.sheetId, tab.gridColumnCount || 0, col);
  await updateSheetCells(OVERSTOCK_TAB, [{ row: 1, col, value: name }]);
}

// 2026-12-29 '빈 번호 넣기': 모델명 앞 글자(예: wb)로 이미 쓴 번호를 모든 상품 탭에서 모아 돌려준다(읽기만 함).
// 자릿수가 달라도(wb0001·wb00001) 같은 번호로 본다. 판매중지·실적저조·재등록·비관리·재고과다·견적서대기도 사용 중이다.
async function usedModelNumbers(prefix: string) {
  const titles = (await fetchSpreadsheetTabs()).map(tab => tab.title);
  const tabs = ["제품DB", OVERSTOCK_TAB, "비관리SKU", STOPPED_TAB, pickLowPerformanceTab(titles), OTHER_REREGISTRATION_TAB, "견적서대기"]
    .filter((title): title is string => Boolean(title) && titles.includes(title!));
  if (!tabs.includes("제품DB")) throw new Error("제품DB 탭을 찾지 못했습니다.");
  const sheets = await Promise.all(tabs.map(title => fetchSheetRows(title)));
  const pattern = new RegExp(`^\\s*${prefix}(\\d+)`, "i");
  const used = new Set<number>();
  for (const rows of sheets) for (const row of rows) for (const cell of row) {
    const match = String(cell ?? "").match(pattern);
    if (match) used.add(Number(match[1]));
  }
  return [...used];
}

type OverstockExisting = { sku: string; row: number; status: string; changes: { name: string; before: string; after: string }[] };

export async function GET(req: NextRequest) {
  try {
    const action = req.nextUrl.searchParams.get("action") || "";
    if (action === "cloudDraftList" || action === "quoteQueueList" || action === "supplierList") {
      const called = await callWebhook({
        secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
        action,
      });
      if (action === "quoteQueueList") {
        return NextResponse.json({ configured: called.configured, records: called.result?.records || [] });
      }
      if (action === "supplierList") {
        return NextResponse.json({ configured: called.configured, suppliers: called.result?.suppliers || [] });
      }
      return NextResponse.json({ configured: called.configured, drafts: called.result?.drafts || [] });
    }
    if (action === "usedModelNumbers") {
      const prefix = req.nextUrl.searchParams.get("prefix")?.trim().toLowerCase() || "";
      if (!/^[a-z]{2,3}$/.test(prefix)) throw new Error("모델명 앞 글자를 알 수 없습니다.");
      if (!isWmsGoogleSheetsConfigured()) throw new Error("Google DB가 연결되어 있지 않습니다.");
      return NextResponse.json({ configured: true, used: await usedModelNumbers(prefix) }, { headers: { "Cache-Control": "no-store" } });
    }
    const model = req.nextUrl.searchParams.get("model")?.trim() || "";
    if (!model) return NextResponse.json({ configured: true, duplicate: false });
    const called = await callWebhook({
      secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
      action: "checkModel",
      model,
    });
    return NextResponse.json({
      configured: called.configured,
      duplicate: Boolean(called.result?.duplicate),
      reregisterable: called.result?.reregisterable === true,
      existingSkus: Array.isArray(called.result?.existingSkus) ? called.result.existingSkus.map((sku: unknown) => String(sku)) : [],
      reason: String(called.result?.reason || ""),
      rowCount: Number(called.result?.rowCount || 0),
    });
  } catch (error) {
    return NextResponse.json({ configured: true, duplicate: false, error: error instanceof Error ? error.message : "중복 확인 실패" });
  }
}

export async function POST(req: NextRequest) {
  try {
    const webhookUrl = process.env.GOOGLE_SHEETS_WEB_APP_URL;
    if (!webhookUrl) return NextResponse.json({ configured: false, synced: false });

    const raw = await req.json() as any;
    if (raw?.action === "linkReplacementExisting" && raw?.payload) {
      const payload = raw.payload as ExportPayload;
      const sale = parseNumber(payload.product.price);
      // 등록화면 원가 칸은 '부가세포함' 값이다(구글시트 원가(부가세포함)와 같음). 부가세를 다시 붙이지 않는다.
      const cost = parseNumber(payload.product.cost);
      const supply = supplyPrice(sale);
      const supplier = supplierLabel(payload.product.supplier, payload.product.gender);
      const dimension = dimensionText(payload.product);
      const skus = buildSkuRows(payload);
      const productDbRows = skus.map(sku => productDbRow({
        supplier, gender: payload.product.gender, category: payload.product.category, model: payload.model,
        modelSku: sku.sku, warehouse: payload.product.warehouse || "", image: sku.thumbFile,
        // 2026-11-13 제품DB 색상 칸에는 색상 이름만 넣는다(쿠팡 등록 엑셀의 '모델SKU | 색상' 옵션명은 그대로).
        title: payload.title, color: sku.color, size: sku.size, dimension, cost, sale, supply,
        sourcingUrl: payload.sourcingUrl || "",
      }));
      const called = await callWebhook({
        action: "linkReplacementExisting",
        model: raw.model || payload.model,
        replacementSku: raw.replacementSku || payload.product.replacementSku || "",
        forceLegacyOptions: Boolean(raw.forceLegacyOptions),
        productDbRows,
        secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
      });
      return NextResponse.json({ configured: called.configured, ...called.result });
    }
    if (["cloudDraftSave", "cloudDraftDelete", "quoteQueueClear", "quoteQueueDeleteModel", "linkReplacementExisting", "deleteReplacementLegacyRows", "undoReplacementLink", "normalizeCatalogIds", "repairSkuUploadDuplicates", "migrateInventoryTracking"].includes(raw?.action)) {
      const called = await callWebhook({
        ...raw,
        secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
      });
      return NextResponse.json({ configured: called.configured, ...called.result });
    }
    const payload = raw as ExportPayload;
    const sale = parseNumber(payload.product.price);
    // 등록화면 원가 칸은 '부가세포함' 값이다. 부가세를 다시 붙이지 않는다.
    const cost = parseNumber(payload.product.cost);
    const supply = supplyPrice(sale);
    const supplier = supplierLabel(payload.product.supplier, payload.product.gender);
    const dimension = dimensionText(payload.product);
    const skus = buildSkuRows(payload);

    const productInputRow = [
      "등록", supplier, payload.product.gender, payload.product.category, payload.model,
      payload.title, payload.product.colors, payload.product.sizes, cost || "", sale || "", dimension,
      payload.product.warehouse || "",
    ];
    const productDbRows = skus.map(sku => productDbRow({
      supplier, gender: payload.product.gender, category: payload.product.category, model: payload.model,
      modelSku: sku.sku, warehouse: payload.product.warehouse || "", image: sku.thumbFile,
      // 2026-11-13 제품DB 색상 칸에는 색상 이름만 넣는다(쿠팡 등록 엑셀의 '모델SKU | 색상' 옵션명은 그대로).
      title: payload.title, color: sku.color, size: sku.size, dimension, cost, sale, supply,
      sourcingUrl: payload.sourcingUrl || "",
    }));
    // 등록화면은 옵션(SKU)별 썸네일을 skuImages(모델SKU 기준)로 보낸다. 예전 방식(optionImages, 색상 기준)도 계속 받는다.
    const productImages = skus.flatMap(sku => {
      const dataUrl = payload.skuImages !== undefined ? payload.skuImages?.[sku.sku] : payload.optionImages?.[sku.color];
      return dataUrl?.startsWith("data:image/") ? [{ filename: sku.thumbFile, dataUrl }] : [];
    });
    // 2026-12-08 도매꾹용: 제품DB가 아니라 '재고과다' 탭에 저장한다. 시트 머리글 이름으로 열을 맞추므로 숨은 열도 채워진다.
    // 견적서(quoteRecord)는 보내지 않는다. 같은 모델SKU 행이 있으면 Apps Script가 그 행을 덮어쓴다.
    if (raw.syncMode === "overstock" || raw.syncMode === "overstockPreview") {
      const wholesalePrice = String((payload.product as { wholesalePrice?: string }).wholesalePrice ?? "").trim() || "5:3500, 50:3000, 100:2500";
      const domemaePrice = String((payload.product as { domemaePrice?: string }).domemaePrice ?? "").replace(/[^\d]/g, "") || "4000";
      const overstockRows: Record<string, string | number>[] = productDbRows.map(row => ({
        "현재상태": "도매꾹 파일생성",
        "거래처": row[1], "성별": row[2], "카테고리": row[3], "모델명/품번": row[4], "모델SKU": row[5],
        "창고번호": row[6], "이미지": row[8], "상품명": row[9], "색상": row[10], "주얼리사이즈": row[11], "치수": row[12],
        "원가(부가세포함)": row[13], "쿠팡 판매가": row[14], "공급가": row[15], "제품링크": row[17], "마진": row[18],
        "제조국명": "중국", "도매꾹 판매가": wholesalePrice, "도매매 판매가": domemaePrice,
        // 2026-12-21 직접 입력값이 없으면 도매매가×3(100원 올림)
        "최저판매준수가격": resolveMinComplyPrice((payload.product as { minComplyPrice?: string }).minComplyPrice, domemaePrice) || "",
        // 2026-12-15 도매꾹 등록파일 만들기에서 키워드로 쓴다(없으면 상품명 단어로 채움).
        "검색태그": String(payload.tags || "").trim(),
      }));
      // 2026-12-14 덮어쓰기 안전장치: 이미 있는 모델SKU 행과 비교해 바뀌는 칸만 알려준다(읽기만 함).
      if (raw.syncMode === "overstockPreview") {
        const check = await compareOverstockRows(overstockRows);
        return NextResponse.json({ configured: true, ok: true, ...check });
      }
      // 실제 저장 직전에 다시 비교해서, 바뀌는 칸의 이전 값을 숨은 탭 '재고과다_덮어쓰기기록'에 먼저 남긴다. 기록을 못 남기면 저장하지 않는다.
      let backedUp = 0;
      if (isWmsGoogleSheetsConfigured()) {
        const check = await compareOverstockRows(overstockRows);
        const stamp = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
        const logRows = check.existing.flatMap(item => item.changes.map(change => [stamp, payload.model, item.sku, String(item.row), change.name, change.before, change.after]));
        if (logRows.length) {
          try {
            await ensureHiddenSheet(OVERSTOCK_LOG_TAB, OVERSTOCK_LOG_HEADERS);
            await appendSheetRows(OVERSTOCK_LOG_TAB, logRows);
            backedUp = logRows.length;
          } catch (error) {
            throw new Error(`덮어쓰기 전 기존 값 기록에 실패해 재고과다 탭을 저장하지 않았습니다 (${error instanceof Error ? error.message : "기록 실패"})`);
          }
        }
      }
      // 재고과다 탭에 '검색태그' 칸이 없으면 맨 끝에 머리글만 추가한다(Apps Script는 있는 머리글에만 씀).
      if (isWmsGoogleSheetsConfigured()) { await ensureOverstockHeader("검색태그"); await ensureOverstockHeader("최저판매준수가격"); }
      const calledOverstock = await callWebhook({
        secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
        action: "saveOverstock",
        model: payload.model,
        overstockRows,
        productImages,
        operationId: String(raw.operationId || ""),
      });
      return NextResponse.json({
        configured: calledOverstock.configured,
        synced: calledOverstock.configured && calledOverstock.result?.ok !== false,
        duplicate: false,
        result: calledOverstock.result,
        backedUp,
      });
    }
    // 견적서 대기목록에는 이미지가 필요 없고, 시트 셀 용량을 넘지 않도록 이미지 데이터는 빼고 저장한다.
    const quotePayload: ExportPayload = { ...payload, optionImages: {}, skuImages: undefined };

    const called = await callWebhook({
      secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
      productInputRow,
      productDbRows,
      productImages,
      quoteRecord: {
        model: payload.model,
        gender: payload.product.gender,
        category: payload.product.category,
        skuCount: skus.length,
        payload: quotePayload,
      },
      replacementSku: payload.product.replacementSku || "",
      syncMode: raw.syncMode || "upsert",
      // Apps Script는 재등록(reregisterStopped) 요청마다 중복 실행 방지용 작업번호를 요구한다.
      operationId: String(raw.operationId || ""),
    });
    return NextResponse.json({
      configured: called.configured,
      synced: called.configured && called.result?.ok !== false && !called.result?.duplicate,
      duplicate: Boolean(called.result?.duplicate),
      result: called.result,
    });
  } catch (error) {
    return NextResponse.json(
      { configured: true, synced: false, error: error instanceof Error ? error.message : "Google 시트 누적 실패" },
      { status: 500 }
    );
  }
}
