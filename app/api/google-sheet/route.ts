import { NextRequest, NextResponse } from "next/server";
import { buildSkuRows, dimensionText, parseNumber, supplierLabel, supplyPrice } from "@/lib/excel/common";
import type { ExportPayload } from "@/lib/excel/types";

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
    if (raw.syncMode === "overstock") {
      const wholesalePrice = String((payload.product as { wholesalePrice?: string }).wholesalePrice ?? "").trim() || "5:3500, 50:3000, 100:2500";
      const domemaePrice = String((payload.product as { domemaePrice?: string }).domemaePrice ?? "").replace(/[^\d]/g, "") || "4000";
      const overstockRows = productDbRows.map(row => ({
        "현재상태": "도매꾹 등록완료",
        "거래처": row[1], "성별": row[2], "카테고리": row[3], "모델명/품번": row[4], "모델SKU": row[5],
        "창고번호": row[6], "이미지": row[8], "상품명": row[9], "색상": row[10], "주얼리사이즈": row[11], "치수": row[12],
        "원가(부가세포함)": row[13], "쿠팡 판매가": row[14], "공급가": row[15], "제품링크": row[17], "마진": row[18],
        "제조국명": "중국", "도매꾹 판매가": wholesalePrice, "도매매 판매가": domemaePrice,
      }));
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
