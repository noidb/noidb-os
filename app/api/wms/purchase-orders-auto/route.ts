import { NextRequest, NextResponse } from "next/server";
import { isSameOriginActionRequest } from "@/lib/wms/noidb-action-auth";
import { trashDriveFile, uploadGeneratedFileToDrive } from "@/lib/wms/google-drive-oauth-writer";
import { listOAuthDriveFolderFiles, resolveDriveFolderPath } from "@/lib/wms/google-drive-oauth-reader";
import { importLatestPurchaseOrders } from "@/lib/wms/import-latest-purchase-orders";
import { loadSupplierHubPurchaseOrdersWithSnapshotTimes } from "@/lib/wms/supplier-hub-orders";
import { buildInvoiceGroupDrafts } from "@/lib/wms/invoice-group/build-groups";
import { mutateInvoiceGroupStore, readInvoiceGroupStore } from "@/lib/wms/invoice-group/server-store";
import { isAsideCompletedDispatchPurchaseOrder } from "@/lib/wms/logistics-aside-dispatch";
import type { InvoiceGroup } from "@/lib/wms/invoice-group/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store" };
const AUTO_PREFIX = "발주서리스트_자동_";
const FOLDER = ["쿠팡데이터", "발주서리스트다운"];

/**
 * 2026-12-18 매일 자동 업데이트 2번: 확장이 쿠팡 '발주서' 버튼과 같은 zip(발주확정·매입용 제외·입고예정일 오늘 이후)을 받아 넘기면
 * ① 드라이브 '쿠팡데이터/발주서리스트다운'에 저장하고 ② 기존 '발주서리스트 파일 불러오기'(importLatestPurchaseOrders)로 반영한 뒤
 * ③ 이 파일에 든 발주서 중 아직 묶이지 않은 것을 입고예정일·물류센터별 발주묶음(신규)으로 만든다.
 * 같은 날짜·센터에 아직 아무 작업도 안 한 신규 묶음이 있으면 합쳐서 다시 만든다(늦게 나온 발주서도 합배송).
 * 쉽먼트 이후 단계는 여기서 하지 않는다(사용자 결정: '오늘 발주서 다 나왔어요'를 누른 뒤에만).
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginActionRequest(request)) return NextResponse.json({ ok: false, error: "사이트 화면에서 다시 진행해 주세요." }, { status: 403, headers });
  try {
    const body = await request.json() as { base64?: unknown; purchaseOrderNumbers?: unknown; templates?: unknown };
    const poNumbers = Array.isArray(body.purchaseOrderNumbers) ? [...new Set(body.purchaseOrderNumbers.map(String).filter(po => /^\d+$/.test(po)))] : [];
    if (typeof body.base64 !== "string" || !body.base64 || !poNumbers.length) throw new Error("발주서 파일이 비었습니다.");
    const buffer = Buffer.from(body.base64, "base64");
    if (buffer.length < 100 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer.length > 30 * 1024 * 1024) throw new Error("발주서 파일 형식이 올바르지 않습니다.");

    const stamp = new Date(Date.now() + 9 * 3600000).toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const saved = await uploadGeneratedFileToDrive(buffer, `${AUTO_PREFIX}${stamp}.zip`, "application/zip", FOLDER);
    // 자동으로 만든 파일은 최근 10개만 남긴다(직접 받은 파일은 건드리지 않음). 실패해도 계속.
    try {
      const files = (await listOAuthDriveFolderFiles(await resolveDriveFolderPath(FOLDER))).filter(file => file.name.startsWith(AUTO_PREFIX)).sort((a, b) => b.name.localeCompare(a.name));
      for (const file of files.slice(10)) await trashDriveFile(file.id);
    } catch { /* 정리 실패는 무시 */ }

    // 쉽먼트 파일의 SKU 행 출처인 '발주서 업로드 양식'을 발주서마다 PO_FOR_CONFIRM(발주번호).xlsx로 둔다(이미 있으면 그대로).
    let templatesSaved = 0;
    const templateErrors: string[] = [];
    if (Array.isArray(body.templates) && body.templates.length) {
      try {
        const templateFolder = ["쿠팡데이터", "발주서업로드양식"];
        const existingNames = new Set((await listOAuthDriveFolderFiles(await resolveDriveFolderPath(templateFolder))).map(file => file.name.normalize("NFC")));
        for (const item of body.templates.slice(0, 80) as Array<{ seq?: unknown; base64?: unknown }>) {
          const seq = String(item?.seq ?? "");
          if (!/^\d+$/.test(seq) || typeof item?.base64 !== "string") continue;
          const name = `PO_FOR_CONFIRM(${seq}).xlsx`;
          if (existingNames.has(name)) continue;
          const bytes = Buffer.from(item.base64, "base64");
          if (bytes.length < 100 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) { templateErrors.push(seq); continue; }
          await uploadGeneratedFileToDrive(bytes, name, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", templateFolder);
          templatesSaved += 1;
        }
      } catch (error) {
        templateErrors.push(error instanceof Error ? error.message : "양식 저장 실패");
      }
    }

    const imported = await importLatestPurchaseOrders();
    if (imported.sourceFileName !== saved.fileName) throw new Error(`방금 저장한 파일(${saved.fileName}) 대신 ${imported.sourceFileName}을 읽었습니다. 잠시 뒤 다시 시도해 주세요.`);

    // ③ 발주묶음
    const [{ orders }, snapshot] = await Promise.all([loadSupplierHubPurchaseOrdersWithSnapshotTimes(), readInvoiceGroupStore()]);
    const wanted = new Set(poNumbers);
    const active = snapshot.groups.filter(group => !group.supersededByGroupId);
    const grouped = new Set(active.flatMap(group => group.purchaseOrderNumbers));
    const excluded = new Set(Object.keys(snapshot.excludedPurchaseOrderNumbers || {}));
    const fresh = orders.filter(order => wanted.has(order.purchaseOrderNumber) && !grouped.has(order.purchaseOrderNumber) && !excluded.has(order.purchaseOrderNumber) && !isAsideCompletedDispatchPurchaseOrder(order.purchaseOrderNumber));
    const missing = poNumbers.filter(po => !orders.some(order => order.purchaseOrderNumber === po));
    const now = new Date().toISOString();
    const created: string[] = [];
    const merged: string[] = [];
    // 아직 아무 기록이 없는 신규 묶음만 합칠 수 있다(발주확정 기록·송장 등 작업이 시작된 묶음은 그대로 두고 따로 만든다).
    const untouched = (group: InvoiceGroup) => group.stage === "new" && !group.cancelledAt && !group.poConfirmations.length && !group.invoiceFileName && !group.shipmentFileName && !group.outputSetGeneratedAt;
    const byKey = new Map<string, typeof fresh>();
    for (const order of fresh) {
      const key = JSON.stringify([order.expectedDate, order.fulfillmentCenter]);
      byKey.set(key, [...(byKey.get(key) || []), order]);
    }
    for (const list of byKey.values()) {
      const { expectedDate, fulfillmentCenter } = list[0];
      const old = active.find(group => group.expectedDate === expectedDate && group.fulfillmentCenter === fulfillmentCenter && untouched(group));
      const oldOrders = old ? orders.filter(order => old.purchaseOrderNumbers.includes(order.purchaseOrderNumber)) : [];
      if (old && oldOrders.length !== old.purchaseOrderNumbers.length) continue; // 원본을 다 못 찾으면 건드리지 않는다
      const [draft] = buildInvoiceGroupDrafts([...oldOrders, ...list]);
      if (!draft) continue;
      if (old) await mutateInvoiceGroupStore({ action: "delete", id: old.id, deletedAt: now });
      const group: InvoiceGroup = {
        id: crypto.randomUUID(),
        purchaseOrderNumbers: draft.purchaseOrderNumbers,
        expectedDate: draft.expectedDate,
        fulfillmentCenter: draft.fulfillmentCenter,
        mergedFromMultiplePo: draft.mergedFromMultiplePo,
        stage: "new",
        fulfillmentCenterPhone: draft.fulfillmentCenterPhone,
        fulfillmentCenterZip: old?.fulfillmentCenterZip || "",
        fulfillmentCenterAddress: draft.fulfillmentCenterAddress,
        poConfirmations: [],
        skuCount: draft.skuCount,
        totalQuantity: draft.totalQuantity,
        shipmentInvoiceNumbers: [],
        shipmentNumbers: [],
        notes: old?.notes || "",
        createdAt: old?.createdAt || now,
        updatedAt: now,
      };
      await mutateInvoiceGroupStore({ action: "save", group });
      (old ? merged : created).push(`${draft.expectedDate} ${draft.fulfillmentCenter}(${draft.purchaseOrderNumbers.length}건)`);
    }
    return NextResponse.json({
      ok: true,
      fileName: saved.fileName,
      added: imported.addedPurchaseOrderNumbers.length,
      updated: imported.updatedPurchaseOrderNumbers.length,
      created,
      merged,
      missing,
      templatesSaved,
      templateErrors,
    }, { headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "발주서를 반영하지 못했습니다." }, { status: 400, headers });
  }
}
