"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useInvoiceGroupRepositoryState } from "@/lib/wms/invoice-group/context";
import { applyOutputSetRecord, pendingDispatchRequirements } from "@/lib/wms/invoice-group/output-set";
import { fetchOutputSetLink, saveCurrentBarcodeToDrive, saveOutputSetToDrive, type OutputSetLinkKind } from "@/lib/wms/output-set-drive-save";
import type { SupplierHubPurchaseOrder } from "@/lib/wms/supplier-hub-orders";
import { isAsideCompletedDispatchPurchaseOrder } from "@/lib/wms/logistics-aside-dispatch";
import { INVOICE_GROUP_STAGE_LABEL, isVisibleDispatchedInvoiceGroup, missingInvoiceGroupDispatchRequirements, type InvoiceGroup } from "@/lib/wms/invoice-group/types";
import type { ShipmentOutputPreview } from "@/lib/wms/shipment-output-context";
import { DEFAULT_MAX_INVOICE_QUANTITY } from "@/lib/wms/shipment-output-split";
import { closeReservedDownloadTarget, downloadBlobPreservingPage, reserveDownloadTarget } from "@/lib/wms/download-client";
import { WMS_MOBILE_WIDTH, wmsColors, wmsGhostButton, wmsPrimaryButton, wmsSecondaryButton } from "@/lib/wms/ui-tokens";
import ShipmentWorkflowStepCard from "../../ShipmentWorkflowStepCard";
import { loadShipmentPrintGroupsByDate, detectShipmentNumbersByDate } from "@/lib/wms/load-shipment-print-groups";
import { buildCombinedShipmentDocumentsPdf, buildLogisticsBarTenderWorkbook, buildShipmentPrintZip } from "@/lib/wms/shipment-print-client";

/**
 * 입고예정일 단위 처리 화면 (2026-09-18 — 그룹(물류센터) 하나씩 따로 열어야 했던 문제 수정).
 *
 * 같은 입고예정일에 물류센터가 여러 개면 발주묶음(InvoiceGroup)도 여러 개로 나뉘는데, 실제
 * 업무는 "이 날짜 전체"를 한 번에 처리한다(EDD로 검색해 전체선택하는 식). 다행히 송장·쉽먼트·
 * 바코드 엔진(buildShipmentOutputContext)은 발주번호를 한 번에 여러 개 넣으면 내부적으로
 * 센터·주소별로 알아서 나눠 처리하므로, 이 화면은 그 날짜의 모든 발주묶음을 합쳐 발주번호
 * 전체를 한 번에 API에 넘긴다 — 그룹마다 따로 누를 필요가 없다.
 */
export default function InvoiceGroupsByDatePage({ params }: { params: { expectedDate: string } }) {
  const { repository: invoiceGroupRepository, ready: repositoryReady, fixture: fixtureMode } = useInvoiceGroupRepositoryState();
  const expectedDate = decodeURIComponent(params.expectedDate);
  const [groups, setGroups] = useState<InvoiceGroup[] | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [completedGroupCount, setCompletedGroupCount] = useState(0);
  /** 출고완료했지만 아직 "삭제"를 누르지 않은 묶음 — 같은 화면 아래에 그대로 보여준다(2026-10-15). */
  const [doneGroups, setDoneGroups] = useState<InvoiceGroup[]>([]);
  const [hiding, setHiding] = useState(false);
  const [hideError, setHideError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [preview, setPreview] = useState<ShipmentOutputPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [invoiceMessage, setInvoiceMessage] = useState<string | null>(null);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  // 2026-12-09: 'hanjinprint' 연결이 이 컴퓨터에 없으면 링크를 눌러도 아무 일도 안 일어난다. 몇 초 뒤에도 화면이 그대로면 설치 안내·일반 크롬 대체 열기를 보여 준다.
  const [hanjinOpenHint, setHanjinOpenHint] = useState(false);
  const hanjinOpenTimerRef = useRef<number | null>(null);
  useEffect(() => () => { if (hanjinOpenTimerRef.current !== null) window.clearTimeout(hanjinOpenTimerRef.current); }, []);
  function handleHanjinPrintClick() {
    writeAutoState(""); // 직접 출력하면 이전 '중단' 상태를 푼다
    setHanjinOpenHint(false);
    if (hanjinOpenTimerRef.current !== null) window.clearTimeout(hanjinOpenTimerRef.current);
    let left = false;
    const onLeave = () => { left = true; };
    window.addEventListener("blur", onLeave, { once: true });
    document.addEventListener("visibilitychange", onLeave, { once: true });
    hanjinOpenTimerRef.current = window.setTimeout(() => {
      window.removeEventListener("blur", onLeave);
      document.removeEventListener("visibilitychange", onLeave);
      if (!left && document.visibilityState === "visible" && document.hasFocus()) setHanjinOpenHint(true);
    }, 4000);
  }

  const [postalCodeDrafts, setPostalCodeDrafts] = useState<Record<string, string>>({});
  const [savingPostalCode, setSavingPostalCode] = useState(false);
  const [postalCodeError, setPostalCodeError] = useState<string | null>(null);

  const [generatingShipment, setGeneratingShipment] = useState(false);
  const [shipmentMessage, setShipmentMessage] = useState<string | null>(null);
  const [shipmentError, setShipmentError] = useState<string | null>(null);
  const [shipmentReasons, setShipmentReasons] = useState<string[] | null>(null);

  const [generatingBarcode, setGeneratingBarcode] = useState(false);
  const [barcodeMessage, setBarcodeMessage] = useState<string | null>(null);
  const [barcodeError, setBarcodeError] = useState<string | null>(null);

  const [generatingOutputSet, setGeneratingOutputSet] = useState(false);
  const [outputSetMessage, setOutputSetMessage] = useState<string | null>(null);
  const [outputSetError, setOutputSetError] = useState<string | null>(null);
  const [openingLink, setOpeningLink] = useState<OutputSetLinkKind | null>(null);
  const [detectingShipmentNumbers, setDetectingShipmentNumbers] = useState(false);

  const [advancing, setAdvancing] = useState(false);
  const [advanceError, setAdvanceError] = useState<string | null>(null);

  const [savingShipmentNumbers, setSavingShipmentNumbers] = useState(false);
  const [shipmentNumberDrafts, setShipmentNumberDrafts] = useState<Record<string, string>>({});
  /** 쉽먼트번호 칸은 평소 접어 두고, 자동으로 못 찾았을 때만 펼친다(2026-10-21). */
  const [shipmentNumbersOpen, setShipmentNumbersOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shipmentNumberSaveMessage, setShipmentNumberSaveMessage] = useState<string | null>(null);
  const [shipmentNumberSaveError, setShipmentNumberSaveError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"confirm" | "dispatched" | null>(null);
  // 2026-12-03: 2번 칸의 합친 버튼(발주확정 기록 + 송장파일 생성)에서 확정 기록 뒤 이어서 송장파일을 만들지 표시.
  const [invoiceAfterConfirm, setInvoiceAfterConfirm] = useState(false);
  // 2026-12-17: '기록 → 송장파일 생성'을 한 번에 이어 갈 때 버튼 글자가 저장 중/기록 중/생성 중으로 바뀌며 세 번 기다리는 것처럼 보이던 것을 하나의 진행 표시로 합친다.
  const [invoiceChainRunning, setInvoiceChainRunning] = useState(false);
  /** 2026-11-18: 최근 추가한 발주서번호가 이 날짜 목록에 제대로 들어갔는지 복붙으로 확인하는 검색칸. */
  const [poSearch, setPoSearch] = useState("");
  const initialLoadKey = useRef<string | null>(null);
  const initialLoadRepository = useRef<typeof invoiceGroupRepository | null>(null);
  const loadRequestId = useRef(0);
  const refreshRequestId = useRef(0);
  const pendingActionPanelRef = useRef<HTMLElement | null>(null);

  async function loadGroups(): Promise<InvoiceGroup[] | null> {
    const requestId = ++loadRequestId.current;
    try {
      const all = await invoiceGroupRepository.list();
      if (requestId !== loadRequestId.current) return null;
      const allDateGroups = all.filter(group => !group.supersededByGroupId && group.expectedDate === expectedDate);
      const dateGroups = allDateGroups.filter(group => group.stage !== "dispatched" && group.stage !== "shipment_closed");
      setCompletedGroupCount(allDateGroups.length - dateGroups.length);
      setDoneGroups(allDateGroups.filter(isVisibleDispatchedInvoiceGroup));
      setGroups(dateGroups);
      setLoadError(null);
      return dateGroups;
    } catch (error) {
      if (requestId !== loadRequestId.current) return null;
      setLoadError(error instanceof Error ? error.message : "발주묶음을 불러오지 못했습니다.");
      return null;
    }
  }

  const purchaseOrderNumbers = useMemo(() => (groups || []).flatMap(group => group.purchaseOrderNumbers), [groups]);
  /** 같은 센터 합배송 송장 단위. 쉽먼트도 이 단위로 1건이므로 쉽먼트번호도 이 단위로 하나만 입력한다. */
  const shipmentBins = useMemo(() => mergeGroupsByCenter(groups || []), [groups]);
  const invoiceGroups = useMemo(() => shipmentBins.map(bin => bin.flatMap(group => group.purchaseOrderNumbers)), [shipmentBins]);
  const fulfillmentCenters = useMemo(() => [...new Set((groups || []).map(group => group.fulfillmentCenter))], [groups]);
  const skuCount = useMemo(() => (groups || []).reduce((sum, group) => sum + group.skuCount, 0), [groups]);
  const totalQuantity = useMemo(() => (groups || []).reduce((sum, group) => sum + group.totalQuantity, 0), [groups]);

  async function handlePreview(targetGroups = groups) {
    const requestId = loadRequestId.current;
    const targetPurchaseOrderNumbers = (targetGroups || []).flatMap(group => group.purchaseOrderNumbers);
    const targetInvoiceGroups = mergeInvoiceGroupsByCenter(targetGroups || []);
    if (!targetPurchaseOrderNumbers.length) { setPreview(null); return; }
    if (fixtureMode) {
      setPreview({ requestedPurchaseOrderCount: targetPurchaseOrderNumbers.length, matchedPurchaseOrderCount: targetPurchaseOrderNumbers.length, missingPurchaseOrderNumbers: [], duplicatePurchaseOrderCount: 0, conflictPurchaseOrderNumbers: [], fulfillmentCenterCount: new Set((targetGroups || []).map(group => group.fulfillmentCenter)).size, shippingGroupCount: targetGroups?.length || 0, shippingGroups: [], expectedInvoiceRowCount: targetGroups?.length || 0, missingAddressPurchaseOrders: [], missingPhonePurchaseOrders: [], missingPostalCodeCenters: [], destinationResolutions: [], missingSkuRows: [], missingBarcodeRows: [], quantityErrorRows: [], oversizedPurchaseOrderNumbers: [], sourceRecordCount: (targetGroups || []).reduce((sum, group) => sum + group.skuCount, 0), totalOrderedQuantity: (targetGroups || []).reduce((sum, group) => sum + group.totalQuantity, 0), blockingReasons: [], canGenerate: true });
      setPreviewError(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const response = await fetch("/api/wms/hanjin-upload/preview", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ purchaseOrderNumbers: targetPurchaseOrderNumbers, invoiceGroups: targetInvoiceGroups, rebalanceOversizedInvoiceGroups: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "송장 완전성 검사에 실패했습니다.");
      if (requestId === loadRequestId.current) setPreview(data.preview as ShipmentOutputPreview);
    } catch (cause) {
      if (requestId === loadRequestId.current) setPreviewError(cause instanceof Error ? cause.message : "송장 완전성 검사에 실패했습니다.");
    } finally { if (requestId === loadRequestId.current) setPreviewLoading(false); }
  }

  /** 자동 주소검색으로 못 찾은 센터의 우편번호를 사용자가 직접 입력해 센터주소 원장에 저장한다. 다음부터는 원장 값을 그대로 쓴다. */
  async function handleSaveManualPostalCode(fulfillmentCenterName: string, sourceAddress: string) {
    const key = `${fulfillmentCenterName}\0${sourceAddress}`;
    const postalCode = (postalCodeDrafts[key] || "").trim();
    if (!/^\d{5}$/.test(postalCode) || savingPostalCode) return;
    setSavingPostalCode(true);
    setPostalCodeError(null);
    try {
      const response = await fetch("/api/wms/center-address/manual", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fulfillmentCenterName, sourceAddress, postalCode }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "우편번호를 저장하지 못했습니다.");
      setPostalCodeDrafts(current => { const next = { ...current }; delete next[key]; return next; });
      await handlePreview(groups);
    } catch (error) {
      setPostalCodeError(error instanceof Error ? error.message : "우편번호를 저장하지 못했습니다.");
    } finally { setSavingPostalCode(false); }
  }

  async function handleRefresh(force = false) {
    if (loadingGroups && !force) return;
    const refreshId = ++refreshRequestId.current;
    setLoadingGroups(true);
    try {
      const dateGroups = await loadGroups();
      if (dateGroups?.length) {
        setShipmentNumberDrafts({});
        await handlePreview(dateGroups);
      }
    } finally { if (refreshId === refreshRequestId.current) setLoadingGroups(false); }
  }

  useEffect(() => {
    if (initialLoadRepository.current !== invoiceGroupRepository) {
      initialLoadRepository.current = invoiceGroupRepository;
      initialLoadKey.current = null;
    }
    const key = `${expectedDate}:ready`;
    if (!repositoryReady || initialLoadKey.current === key) return;
    initialLoadKey.current = key;
    loadRequestId.current += 1;
    setGroups(null);
    setCompletedGroupCount(0);
    setPreview(null);
    setShipmentNumberDrafts({});
    void handleRefresh(true);
  }, [repositoryReady, expectedDate, invoiceGroupRepository]); // exactly once for each ready repository/date pair

  useEffect(() => {
    if (!pendingAction) return;
    pendingActionPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    pendingActionPanelRef.current?.focus();
  }, [pendingAction]);

  // 2026-10-21: 쿠팡 확장이 이 날짜 Label·내역서를 다 받은 뒤 '?autoOutput=1'로 이 화면을 열면 출력세트를 자동으로 한 번 만든다.
  const autoOutputRef = useRef<(() => void) | null>(null);
  const autoOutputStarted = useRef(false);
  useEffect(() => {
    if (autoOutputStarted.current || !groups?.length) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("autoOutput") !== "1") return;
    autoOutputStarted.current = true;
    params.delete("autoOutput");
    window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    window.setTimeout(() => autoOutputRef.current?.(), 0);
  }, [groups]);

  // 2026-12-19: '오늘 발주서 다 나왔어요' — 발주확정 기록 + 송장파일 생성 + 한진 송장 자동 출력(hanjinauto:run) 후 결과를 기다려 쉽먼트파일까지 이어간다.
  // 2026-12-28: 작업센터 카드에서 이 화면 안으로 옮기고, 송장이 실제 출력되기 전에 한 번 확인한다.
  const [autoStartMessage, setAutoStartMessage] = useState<string | null>(null);
  const autoHanjinWaitingRef = useRef(false);
  const shipmentNextUrlRef = useRef("https://supplier.coupang.com/ibs/asn/active");
  // 2026-12-31 사용자 요청: 쉽먼트 자동실행 '중단'. 쿠팡을 다녀와 화면이 다시 열려도 알 수 있게 브라우저에 남긴다(30분이 지나면 무시).
  const autoKey = `noidb-shipment-auto-${expectedDate}`;
  const [autoState, setAutoState] = useState("");
  const readAutoState = () => {
    const [state, at] = (window.localStorage.getItem(autoKey) || "").split(":");
    return Date.now() - Number(at) < 30 * 60 * 1000 ? state : "";
  };
  const writeAutoState = (state: "run" | "stop" | "") => {
    if (state) window.localStorage.setItem(autoKey, `${state}:${Date.now()}`); else window.localStorage.removeItem(autoKey);
    setAutoState(state);
  };
  useEffect(() => { setAutoState(readAutoState()); }, [autoKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2026-11-05: 같은 입고예정일인데 아직 어떤 발주묶음에도 담기지 않은 발주서(나중에 추가로 나온 발주)를 찾아 경고한다.
  // 출력세트(송장·바코드·동봉내역서)는 이미 담긴 묶음만 쓰므로, 이런 발주는 말없이 빠진다(11/3 15:18 발주 2건이 11/6 출력세트에서 빠진 사례).
  const [missedOrders, setMissedOrders] = useState<SupplierHubPurchaseOrder[]>([]);
  useEffect(() => {
    if (groups === null || fixtureMode || !repositoryReady) return;
    let cancelled = false;
    void (async () => {
      try {
        const [response, allGroups, excluded] = await Promise.all([
          fetch("/api/wms/supplier-hub-orders", { cache: "no-store" }),
          invoiceGroupRepository.list(),
          invoiceGroupRepository.listExcludedPurchaseOrderNumbers().catch(() => [] as string[]),
        ]);
        const data = await response.json();
        if (cancelled || !response.ok) return;
        const grouped = new Set(allGroups.filter(group => !group.supersededByGroupId).flatMap(group => group.purchaseOrderNumbers));
        const excludedSet = new Set(excluded);
        const missed = (data.orders as SupplierHubPurchaseOrder[]).filter(order => order.expectedDate === expectedDate && !grouped.has(order.purchaseOrderNumber) && !excludedSet.has(order.purchaseOrderNumber) && !isAsideCompletedDispatchPurchaseOrder(order.purchaseOrderNumber));
        setMissedOrders(missed);
      } catch { /* 경고용 확인 — 실패해도 화면 작업은 계속 */ }
    })();
    return () => { cancelled = true; };
  }, [groups, expectedDate, repositoryReady, fixtureMode, invoiceGroupRepository]);

  if (groups === null) return <main style={{ maxWidth: WMS_MOBILE_WIDTH, margin: "0 auto", padding: "24px 16px", fontFamily: "sans-serif" }}><p>이 날짜 작업을 불러오는 중...</p>{loadError && <><p style={{ color: "#c0392b", fontSize: "13px" }}>{loadError}</p><button type="button" disabled={loadingGroups} onClick={() => void handleRefresh()} style={{ ...wmsPrimaryButton, width: "100%", opacity: loadingGroups ? 0.5 : 1 }}>다시 시도</button></>}</main>;
  if (!groups.length && !doneGroups.length) return <main style={{ maxWidth: WMS_MOBILE_WIDTH, margin: "0 auto", padding: "24px 16px", fontFamily: "sans-serif" }}><h1 style={{ margin: "0 0 8px", fontSize: "20px" }}>{expectedDate}</h1>{fixtureMode && <p style={{ padding: "10px", background: "#fff4d8", color: "#7a4d00", fontSize: "12px" }}>개발용 예시자료의 출고완료 결과입니다. 실제 출고 기록은 변경하지 않았습니다.</p>}<p>{completedGroupCount ? `이 날짜의 발주묶음 ${completedGroupCount}건은 출고완료 기록으로 남아 있습니다. 새 생성이나 번호 변경 없이 완료 이력으로 유지됩니다.` : loadError || "이 날짜의 발주묶음을 찾지 못했습니다."}</p><a href={`/wms/logistics/new-orders${fixtureMode ? "?logisticsFixture=1" : ""}`}>신규발주서 검색으로</a></main>;
  if (groups.length && groups.every(group => group.stage === "dispatched" || group.stage === "shipment_closed")) return <main style={{ maxWidth: WMS_MOBILE_WIDTH, margin: "0 auto", padding: "24px 16px", fontFamily: "sans-serif" }}><h1 style={{ margin: "0 0 8px", fontSize: "20px" }}>{expectedDate}</h1>{fixtureMode && <p style={{ padding: "10px", background: "#fff4d8", color: "#7a4d00", fontSize: "12px" }}>개발용 예시자료의 출고완료 결과입니다. 실제 출고 기록은 변경하지 않았습니다.</p>}<p>발주묶음 {groups.length}건 · 발주 {groups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건 출고완료 기록이 저장되었습니다. 이 화면에서는 생성·번호변경을 잠급니다.</p><a href={`/wms/logistics/new-orders${fixtureMode ? "?logisticsFixture=1" : ""}`}>신규발주서 검색으로</a></main>;

  const isConfirmed = (group: InvoiceGroup, po: string) => group.poConfirmations.some(entry => entry.purchaseOrderNumber === po);
  const confirmedCount = groups.reduce((sum, group) => sum + group.purchaseOrderNumbers.filter(po => isConfirmed(group, po)).length, 0);
  // 발주서번호 검색: 여러 개를 줄바꿈·띄어쓰기·쉼표로 붙여넣어도 번호마다 결과를 보여 준다.
  const poSearchTokens = Array.from(new Set(poSearch.split(/[\s,;]+/).map(token => token.trim()).filter(Boolean)));
  const poMatches = (po: string, token: string) => po === token || (token.length >= 5 && po.includes(token));
  const poSearchResults = poSearchTokens.map(token => {
    for (const group of groups) {
      const po = group.purchaseOrderNumbers.find(item => poMatches(item, token));
      if (po) return { token, po, kind: "found" as const, center: group.fulfillmentCenter, confirmed: isConfirmed(group, po) };
    }
    for (const group of doneGroups) {
      const po = group.purchaseOrderNumbers.find(item => poMatches(item, token));
      if (po) return { token, po, kind: "done" as const, center: group.fulfillmentCenter, confirmed: true };
    }
    const missed = missedOrders.find(order => poMatches(order.purchaseOrderNumber, token));
    if (missed) return { token, po: missed.purchaseOrderNumber, kind: "missed" as const, center: missed.fulfillmentCenter, confirmed: false };
    return { token, po: token, kind: "none" as const, center: "", confirmed: false };
  });
  const poSearchHitSet = new Set(poSearchResults.filter(result => result.kind === "found").map(result => result.po));
  const hasUnsavedShipmentNumbers = groups.some(group => (shipmentNumberDrafts[group.id] ?? group.shipmentNumbers[0] ?? "").trim() !== (group.shipmentNumbers[0] ?? ""));

  /** base: 방금 저장한 최신 묶음이 있으면 그것을 기준으로(렌더 시점 groups는 낡았을 수 있음). */
  async function updateAllGroups(patch: (group: InvoiceGroup) => InvoiceGroup, base?: InvoiceGroup[]) {
    for (const group of base || groups || []) {
      // 2026-11-18: 저장 직전에 서버의 최신 기록을 받아 그 위에 변경을 얹는다. 화면의 묶음이 낡으면(단계가 먼저 바뀐 경우)
      // 서버가 "발주묶음 단계는 한 단계씩만 명시적으로 변경할 수 있습니다"로 거부하기 때문이다.
      const latest = (await invoiceGroupRepository.get(group.id)) ?? group;
      const next = patch(latest);
      if (next === latest) continue;
      await invoiceGroupRepository.save(next);
      setGroups(previous => (previous || []).map(item => item.id === group.id ? next : item));
    }
  }

  async function handleFillFixture() {
    if (!fixtureMode || !groups) return;
    const now = new Date().toISOString();
    await updateAllGroups(group => ({
      ...group,
      poConfirmations: group.purchaseOrderNumbers.map(purchaseOrderNumber => ({ purchaseOrderNumber, confirmedFileName: "TEST_CONFIRM.xlsx", confirmedFilePath: "development-memory", confirmedAt: now })),
      invoiceFileName: "TEST_HANJIN.xlsx", invoiceGeneratedAt: now,
      shipmentInvoiceNumbers: group.purchaseOrderNumbers.map((purchaseOrderNumber, index) => ({ purchaseOrderNumber, invoiceNumber: `TEST-${purchaseOrderNumber}-${index + 1}` })),
      shipmentFileName: "TEST_SHIPMENT.xlsx", shipmentFileGeneratedAt: now, shipmentRegisteredAt: now,
      shipmentNumbers: [`80${group.id.replace(/\D/g, "").slice(-6).padStart(6, "0")}`],
      barcodeFileName: "TEST_BARCODE.xlsx", barcodeGeneratedAt: now, outputSetGeneratedAt: now, stage: "shipment_completed", updatedAt: now,
    }));
    setShipmentNumberDrafts({});
  }

  async function handleConfirmAll() {
    if (confirming) return;
    const missingCount = (groups || []).reduce((sum, group) => sum + group.purchaseOrderNumbers.filter(po => !isConfirmed(group, po)).length, 0);
    if (!missingCount) return;
    setPendingAction("confirm");
  }

  async function executeConfirmAll(): Promise<boolean> {
    setConfirming(true);
    setConfirmError(null);
    try {
      const now = new Date().toISOString();
      await updateAllGroups(group => {
        const missing = group.purchaseOrderNumbers.filter(po => !isConfirmed(group, po));
        if (!missing.length) return group;
        return { ...group, poConfirmations: [...group.poConfirmations, ...missing.map(po => ({ purchaseOrderNumber: po, confirmedFileName: "", confirmedFilePath: "", confirmedAt: now }))], updatedAt: now };
      });
    } catch (error) {
      setConfirmError(error instanceof Error ? error.message : "발주확정 기록을 저장하지 못했습니다.");
      return false;
    } finally {
      setConfirming(false);
      setPendingAction(null);
    }
    return true;
  }

  /** 2026-12-03: 합친 버튼. 이미 전부 확정이면 바로 송장파일을 만들고, 아니면 확인 창을 거쳐 확정 기록 뒤 이어서 만든다. */
  async function handleConfirmAndGenerateInvoice(): Promise<boolean> {
    if (confirming || generatingInvoice || !preview?.canGenerate) return false;
    if (confirmedCount === purchaseOrderNumbers.length) return await handleGenerateInvoice();
    // 2026-12-17 버튼 이름이 '발주확정 기록 + 송장파일 생성'이라 확인 칸을 한 번 더 띄우지 않고 바로 기록 후 이어서 만든다(기록만 하는 단계라 되돌릴 수 있음).
    if (confirming) return false;
    setInvoiceChainRunning(true);
    try {
      const ok = await executeConfirmAll();
      return ok ? await handleGenerateInvoice(true) : false;
    } finally {
      setInvoiceChainRunning(false);
    }
  }

  async function handleConfirmPanelOk() {
    const continueInvoice = invoiceAfterConfirm;
    setInvoiceAfterConfirm(false);
    if (continueInvoice) setInvoiceChainRunning(true);
    try {
      const ok = await executeConfirmAll();
      if (ok && continueInvoice) await handleGenerateInvoice(true);
    } finally {
      setInvoiceChainRunning(false);
    }
  }

  function responseFileName(response: Response, fallback: string): string {
    const disposition = response.headers.get("Content-Disposition") || "";
    const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if (!encoded) return fallback;
    try { return decodeURIComponent(encoded); } catch { return fallback; }
  }

  function responsePoNumbers(response: Response, header: string): Set<string> {
    const raw = response.headers.get(header);
    return new Set(raw ? decodeURIComponent(raw).split(",").map(value => value.trim()).filter(Boolean) : []);
  }

  function hasExactPoSet(actual: Set<string>): boolean {
    return actual.size === purchaseOrderNumbers.length && purchaseOrderNumbers.every(po => actual.has(po));
  }

  async function handleGenerateInvoice(justConfirmed = false): Promise<boolean> {
    // justConfirmed: 방금 확정을 기록했으면 화면 숫자(confirmedCount)가 아직 낡았으므로 확정 검사를 건너뛴다.
    if (generatingInvoice || !preview?.canGenerate || (!justConfirmed && confirmedCount !== purchaseOrderNumbers.length)) return false;
    if (fixtureMode) { setInvoiceError("개발용 데이터에서는 실제 파일 생성 API를 호출하지 않습니다. ‘테스트 단계 기록 채우기’를 사용하세요."); return false; }
    const downloadTarget = reserveDownloadTarget();
    setGeneratingInvoice(true);
    setInvoiceError(null);
    setInvoiceMessage(null);
    try {
      const response = await fetch("/api/wms/hanjin-upload/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purchaseOrderNumbers, invoiceGroups, rebalanceOversizedInvoiceGroups: true }),
      });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "한진택배 업로드파일 생성에 실패했습니다."); }
      const included = responsePoNumbers(response, "X-Added-Po-Numbers");
      if (!hasExactPoSet(included)) throw new Error("한진 파일에 이 날짜의 모든 발주서가 정확히 포함되지 않았습니다. 일부만 기록하지 않았습니다.");
      const fileName = responseFileName(response, "한진택배_업로드.xlsx");
      const driveSaved = response.headers.get("X-NOIDB-Drive-Saved") === "true";
      if (driveSaved) closeReservedDownloadTarget(downloadTarget);
      else downloadBlobPreservingPage(await response.blob(), fileName, downloadTarget);
      const now = new Date().toISOString();
      await updateAllGroups(group => ({ ...group, invoiceFileName: fileName, invoiceGeneratedAt: now, barcodeFileName: undefined, barcodeGeneratedAt: undefined, outputSetGeneratedAt: undefined, outputSetFiles: undefined, updatedAt: now }));
      setInvoiceMessage(`송장파일 생성 완료 · ${fileName}${driveSaved ? " · Drive 자동저장 완료" : ""} · 물류센터 ${fulfillmentCenters.length}곳 전체 포함`);
      return true;
    } catch (error) {
      closeReservedDownloadTarget(downloadTarget);
      setInvoiceError(error instanceof Error ? error.message : "송장파일 생성 중 오류가 발생했습니다.");
      return false;
    } finally {
      setGeneratingInvoice(false);
    }
  }

  function handoffShipmentFile(bytes: Uint8Array, fileName: string): Promise<string> {
    const requestId = `${Date.now()}`;
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...Array.from(bytes.subarray(index, index + 0x8000)));
    return new Promise(resolve => {
      const finish = (url: string) => { window.clearTimeout(timer); window.removeEventListener("message", onMessage); resolve(url); };
      const onMessage = (event: MessageEvent) => {
        if (event.source === window && event.data?.type === "NOIDB_SHIPMENT_UPLOAD_ACK" && event.data.requestId === requestId) {
          finish(event.data.ok ? "https://supplier.coupang.com/ibs/shipment/parcel/bulk-creation/upload#noidb-upload" : `https://supplier.coupang.com/ibs/asn/active`);
        }
      };
      const timer = window.setTimeout(() => finish("https://supplier.coupang.com/ibs/asn/active"), 3000);
      window.addEventListener("message", onMessage);
      window.postMessage({ type: "NOIDB_SHIPMENT_UPLOAD_PUT", requestId, fileName, base64: window.btoa(binary), expectedDate, orderKey: `${expectedDate}|${[...purchaseOrderNumbers].sort().join(",")}` }, window.location.origin);
    });
  }

  async function handleGenerateShipment({ openCoupang = false }: { openCoupang?: boolean } = {}): Promise<boolean> {
    if (generatingShipment || !groups?.every(group => group.invoiceFileName)) return false;
    if (openCoupang) writeAutoState("");
    if (fixtureMode) { setShipmentError("개발용 데이터에서는 실제 파일 생성 API를 호출하지 않습니다. ‘테스트 단계 기록 채우기’를 사용하세요."); return false; }
    const downloadTarget = reserveDownloadTarget();
    // 2026-12-03: 클릭하는 순간 쿠팡 쉽먼트 탭을 먼저 연다(파일 생성이 끝난 뒤 열면 브라우저가 팝업으로 막는다). 생성이 실패하면 닫는다.
    let coupangTab: Window | null = null;
    if (openCoupang) {
      coupangTab = window.open("https://supplier.coupang.com/ibs/asn/active", "_blank");
    }
    setGeneratingShipment(true);
    setShipmentError(null);
    setShipmentReasons(null);
    setShipmentMessage(null);
    try {
      const response = await fetch("/api/wms/logistics/build-shipment", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purchaseOrderNumbers, invoiceGroups, rebalanceOversizedInvoiceGroups: true }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setShipmentReasons(Array.isArray(data.reasons) ? data.reasons : null);
        throw new Error(data.error || "쉽먼트파일 생성에 실패했습니다.");
      }
      const included = responsePoNumbers(response, "X-Included-Po-Numbers");
      if (!hasExactPoSet(included)) throw new Error("쉽먼트 파일에 이 날짜의 모든 발주서가 정확히 포함되지 않았습니다. 일부만 기록하지 않았습니다.");
      const trackingByPo = JSON.parse(decodeURIComponent(response.headers.get("X-Po-Tracking-Numbers") || "{}")) as Record<string, string>;
      if (!purchaseOrderNumbers.every(po => typeof trackingByPo[po] === "string" && trackingByPo[po].trim())) {
        throw new Error("쉽먼트 생성 결과의 PO별 한진 송장번호가 모두 확인되지 않아 기록과 다운로드를 중단했습니다.");
      }
      const fileName = responseFileName(response, "쉽먼트생성_업로드파일.xlsx");
      const workbookBytes = new Uint8Array(await response.clone().arrayBuffer());
      const driveSaved = response.headers.get("X-NOIDB-Drive-Saved") === "true";
      const trackingNumbers = decodeURIComponent(response.headers.get("X-Tracking-Numbers-Used") || "");
      if (driveSaved) closeReservedDownloadTarget(downloadTarget);
      else downloadBlobPreservingPage(await response.blob(), fileName, downloadTarget);
      const now = new Date().toISOString();
      await updateAllGroups(group => ({ ...group, shipmentFileName: fileName, shipmentFileGeneratedAt: now, shipmentInvoiceNumbers: group.purchaseOrderNumbers.map(purchaseOrderNumber => ({ purchaseOrderNumber, invoiceNumber: trackingByPo[purchaseOrderNumber] || "" })), barcodeFileName: undefined, barcodeGeneratedAt: undefined, outputSetGeneratedAt: undefined, outputSetFiles: undefined, updatedAt: now }));
      setShipmentMessage(`쉽먼트파일 생성 완료 · ${fileName}${trackingNumbers ? ` · 송장번호 ${trackingNumbers}` : ""}${driveSaved ? " · Drive 자동저장 완료" : ""}`);
      // 2026-12-30: 확장이 있으면 쿠팡 일괄등록 화면에 파일을 자동으로 넣는다. 없으면 예전처럼 쉽먼트 화면을 연다.
      shipmentNextUrlRef.current = await handoffShipmentFile(workbookBytes, fileName);
      // opener를 먼저 끊으면 다른 주소로 보낼 권한이 없어지므로, 이동시킨 뒤에 끊는다.
      if (coupangTab && !coupangTab.closed) {
        try { coupangTab.location.href = shipmentNextUrlRef.current; coupangTab.opener = null; }
        catch { window.open(shipmentNextUrlRef.current, "_blank", "noopener"); }
      }
      return true;
    } catch (error) {
      closeReservedDownloadTarget(downloadTarget);
      if (coupangTab && !coupangTab.closed) coupangTab.close();
      setShipmentError(error instanceof Error ? error.message : "쉽먼트파일 생성 중 오류가 발생했습니다.");
      return false;
    } finally {
      setGeneratingShipment(false);
    }
  }

  /** 한진 전용 크롬이 만든 재출력 세부내역이 Drive에 올라오면, 안전 검증 뒤 쉽먼트·쿠팡 PDF 단계로 이어 간다. */
  async function continueAfterHanjinPrint() {
    if (autoHanjinWaitingRef.current) return;
    autoHanjinWaitingRef.current = true;
    const deadline = Date.now() + 15 * 60 * 1000;
    try {
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 5000));
        if (readAutoState() === "stop") return;
        const response = await fetch("/api/wms/hanjin-upload/shipment-preview", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ purchaseOrderNumbers, invoiceGroups }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) continue;
        if (!data.preview?.canGenerate) {
          setAutoStartMessage(`한진 결과를 확인 중… 송장번호 ${data.preview?.matchedPurchaseOrderCount || 0}/${purchaseOrderNumbers.length}건`);
          continue;
        }
        setAutoStartMessage("한진 결과 확인 완료 · 쉽먼트 업로드파일을 만드는 중…");
        if (!await handleGenerateShipment()) { writeAutoState(""); return; }
        if (readAutoState() === "stop") return;
        setAutoStartMessage("쉽먼트파일 생성 완료 · 쿠팡 화면으로 이동합니다.");
        window.location.assign(shipmentNextUrlRef.current);
        return;
      }
      writeAutoState("");
      setAutoStartMessage("15분 안에 한진 결과파일을 찾지 못했습니다. 한진 전용 크롬의 출력 상태를 확인한 뒤 3번 ‘쉽먼트파일 생성’을 눌러 주세요.");
    } finally {
      autoHanjinWaitingRef.current = false;
    }
  }

  /** 물류센터+입고예정일 → 쉽먼트번호. lib/wms/shipment-output-files.ts의 logisticsBarcodeGroupKey와
   *  같은 형식("센터 날짜")을 클라이언트에서 그대로 맞춘다 — 그 파일은 exceljs를 물고 있어
   *  클라이언트 번들에 넣고 싶지 않아 문자열 포맷만 복제했다. */
  function shipmentNumberGroupKey(fulfillmentCenter: string, date: string) {
    return `${fulfillmentCenter} ${date}`;
  }

  async function handleSaveShipmentNumbers() {
    if (savingShipmentNumbers || !groups) return;
    // 같은 센터로 합배송되는 발주묶음들은 쉽먼트 1건 → 같은 쉽먼트번호를 함께 저장한다.
    const binValues = shipmentBins.map(bin => [...new Set(bin.map(group => (shipmentNumberDrafts[group.id] ?? group.shipmentNumbers[0] ?? "").trim()).filter(Boolean))]);
    const mixedBin = binValues.findIndex(list => list.length > 1);
    if (mixedBin >= 0) { setShipmentNumberSaveMessage(null); setShipmentNumberSaveError(`${shipmentBins[mixedBin][0].fulfillmentCenter} 합배송 묶음에 서로 다른 쉽먼트번호가 있습니다. 하나로 맞춰 주세요. 저장하지 않았습니다.`); return; }
    const binIndexByGroupId = new Map(shipmentBins.flatMap((bin, index) => bin.map(group => [group.id, index] as const)));
    const values = groups.map(group => ({ group, value: binValues[binIndexByGroupId.get(group.id) ?? -1]?.[0] ?? "" }));
    const invalid = values.find(entry => !/^\d{8}$/.test(entry.value));
    if (invalid) { setShipmentNumberSaveMessage(null); setShipmentNumberSaveError(`${invalid.group.fulfillmentCenter} 쉽먼트번호를 8자리 숫자로 입력해 주세요. 저장하지 않았습니다.`); return; }
    // 한 센터가 200개를 넘어 송장이 여러 건으로 나뉘어도 쿠팡 쉽먼트는 센터당 1건 → 같은 센터끼리는 같은 번호가 맞다.
    // 서로 다른 물류센터에 같은 번호가 들어간 경우만 막는다.
    const centerByNumber = new Map<string, string>();
    const sharedNumber = shipmentBins.map((bin, index) => ({ center: bin[0].fulfillmentCenter, value: binValues[index][0] })).find(({ center, value }) => {
      const existing = centerByNumber.get(value);
      if (existing && existing !== center) return true;
      centerByNumber.set(value, center);
      return false;
    });
    if (sharedNumber) { setShipmentNumberSaveMessage(null); setShipmentNumberSaveError(`쉽먼트번호 ${sharedNumber.value}가 ${centerByNumber.get(sharedNumber.value)}·${sharedNumber.center} 두 물류센터에 들어가 있습니다. 저장하지 않았습니다.`); return; }
    const sameCenterBins = shipmentBins.filter((bin, index) => shipmentBins.findIndex(other => other[0].fulfillmentCenter === bin[0].fulfillmentCenter) !== index);
    const sameCenterMismatch = sameCenterBins.find(bin => { const index = shipmentBins.indexOf(bin); const firstIndex = shipmentBins.findIndex(other => other[0].fulfillmentCenter === bin[0].fulfillmentCenter); return binValues[index][0] !== binValues[firstIndex][0]; });
    if (sameCenterMismatch) { setShipmentNumberSaveMessage(null); setShipmentNumberSaveError(`${sameCenterMismatch[0].fulfillmentCenter}는 송장이 나뉘어도 쉽먼트는 1건입니다. 같은 쉽먼트번호로 맞춰 주세요. 저장하지 않았습니다.`); return; }
    const pending = values.filter(({ group, value }) => group.shipmentNumbers[0] !== value || !group.shipmentRegisteredAt);
    if (!pending.length) { setShipmentNumberSaveError(null); setShipmentNumberSaveMessage("변경된 쉽먼트번호가 없습니다. 이미 저장된 기록을 유지합니다."); return; }
    setSavingShipmentNumbers(true);
    setShipmentNumberSaveMessage(null);
    setShipmentNumberSaveError(null);
    let saved = 0;
    try {
      for (const { group, value } of pending) {
        // 2026-11-18: 화면이 들고 있는 묶음은 낡았을 수 있다(다른 화면·다른 PC에서 단계가 먼저 바뀐 경우).
        // 낡은 단계를 그대로 보내면 서버가 "한 단계씩만 변경" 오류로 0건 저장 후 중단하므로, 저장 직전에 서버의 최신 기록을 받아 그 위에 번호만 얹는다.
        const latest = (await invoiceGroupRepository.get(group.id)) ?? group;
        if (latest.shipmentNumbers[0] === value && latest.shipmentRegisteredAt) {
          saved += 1;
          setGroups(previous => (previous || []).map(item => item.id === group.id ? latest : item));
          continue;
        }
        const now = new Date().toISOString();
        const updated: InvoiceGroup = { ...latest, shipmentNumbers: [value], shipmentRegisteredAt: now, barcodeFileName: undefined, barcodeGeneratedAt: undefined, outputSetGeneratedAt: undefined, outputSetFiles: undefined, updatedAt: now };
        await invoiceGroupRepository.save(updated);
        saved += 1;
        setGroups(previous => (previous || []).map(item => item.id === group.id ? updated : item));
      }
      setShipmentNumberSaveMessage(`쉽먼트번호 ${saved}건을 저장했습니다.`);
    } catch (error) {
      setShipmentNumberSaveError(`${saved}건 저장 후 중단되었습니다. 저장하지 못한 번호를 확인해 다시 전체 저장하세요. ${error instanceof Error ? error.message : ""}`.trim());
    } finally { setSavingShipmentNumbers(false); }
  }

  /** 저장해 둔 Label PDF에서 합배송 송장(센터)별 쉽먼트번호를 읽어 입력칸을 채운다. 저장은 사용자가 누른다. */
  async function handleDetectShipmentNumbers() {
    if (detectingShipmentNumbers || !groups) return;
    const shipmentFileName = groups.find(group => group.shipmentFileName)?.shipmentFileName;
    if (!shipmentFileName) { setShipmentNumberSaveMessage(null); setShipmentNumberSaveError("먼저 쉽먼트 업로드파일을 생성해 주세요."); return; }
    setDetectingShipmentNumbers(true);
    setShipmentNumberSaveMessage(null);
    setShipmentNumberSaveError(null);
    try {
      const byPo = await detectShipmentNumbersByDate(expectedDate, purchaseOrderNumbers, shipmentFileName);
      const drafts: Record<string, string> = {};
      const missingCenters: string[] = [];
      const mixedCenters: string[] = [];
      for (const bin of shipmentBins) {
        const found = [...new Set(bin.flatMap(group => group.purchaseOrderNumbers).map(po => byPo.get(po)).filter((value): value is string => Boolean(value)))];
        if (found.length === 1) for (const group of bin) drafts[group.id] = found[0];
        else (found.length ? mixedCenters : missingCenters).push(bin[0].fulfillmentCenter);
      }
      setShipmentNumberDrafts(previous => ({ ...previous, ...drafts }));
      const filled = shipmentBins.length - missingCenters.length - mixedCenters.length;
      const problems = [missingCenters.length ? `Label에서 찾지 못함: ${missingCenters.join(", ")}` : "", mixedCenters.length ? `번호가 여러 개: ${mixedCenters.join(", ")}` : ""].filter(Boolean).join(" · ");
      if (problems) setShipmentNumberSaveError(`${filled}/${shipmentBins.length}곳 자동 입력 · ${problems} — 이 칸은 직접 입력해 주세요.`);
      setShipmentNumberSaveMessage(filled ? `Label PDF에서 쉽먼트번호 ${filled}곳을 채웠습니다. 확인 후 "이 날짜 쉽먼트번호 전체 저장"을 눌러 주세요.` : null);
    } catch (error) {
      setShipmentNumberSaveError(error instanceof Error ? error.message : "Label PDF에서 쉽먼트번호를 읽지 못했습니다.");
    } finally { setDetectingShipmentNumbers(false); }
  }

  async function handleGenerateBarcode() {
    if (generatingBarcode || !groups?.every(group => group.shipmentNumbers.some(value => value.trim()))) return;
    if (fixtureMode) { setBarcodeError("개발용 데이터에서는 실제 파일 생성 API를 호출하지 않습니다. ‘테스트 단계 기록 채우기’를 사용하세요."); return; }
    const downloadTarget = reserveDownloadTarget();
    setGeneratingBarcode(true);
    setBarcodeError(null);
    setBarcodeMessage(null);
    try {
      const shipmentNumbersByGroupKey = Object.fromEntries(
        (groups || [])
          .filter(group => group.shipmentNumbers[0])
          .map(group => [shipmentNumberGroupKey(group.fulfillmentCenter, group.expectedDate), group.shipmentNumbers[0]])
      );
      const response = await fetch("/api/wms/generation-barcode-output", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purchaseOrderNumbers, shipmentNumbersByGroupKey }),
      });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "바코드 파일 생성에 실패했습니다."); }
      const fileName = responseFileName(response, "바코드출력_최종.xlsx");
      downloadBlobPreservingPage(await response.blob(), fileName, downloadTarget);
      const now = new Date().toISOString();
      await updateAllGroups(group => ({ ...group, barcodeFileName: fileName, barcodeGeneratedAt: now, updatedAt: now }));
      setBarcodeMessage(`바코드 파일 생성 완료 · ${fileName}`);
    } catch (error) {
      closeReservedDownloadTarget(downloadTarget);
      setBarcodeError(error instanceof Error ? error.message : "바코드 파일 생성 중 오류가 발생했습니다.");
    } finally {
      setGeneratingBarcode(false);
    }
  }

  /** ④ 출력세트 생성 — Supplier Hub 물류>쉽먼트에서 다운로드해 이미 저장해 둔 Label·내역서 PDF를
   *  기준으로 부착문서·동봉내역서·바코드 3종을 만든다. PDF 원본이 아직 저장 전이면 auto-source API가
   *  안내 메시지를 그대로 돌려준다. */
  /**
   * 2026-10-21 사용자 요청: '출력세트 생성' 한 번에 쉽먼트번호까지 채운다.
   * 쉽먼트번호가 빈 묶음이 있으면 저장된 Label PDF에서 합배송 송장(센터)별 번호를 읽어 검사한 뒤 저장한다.
   * 못 찾거나 번호가 맞지 않으면 아무것도 저장하지 않고, 쉽먼트번호 칸을 펼쳐 직접 입력하게 한다.
   */
  async function autoFillShipmentNumbers(current: InvoiceGroup[], shipmentFileName: string): Promise<InvoiceGroup[]> {
    const valid = (group: InvoiceGroup) => /^\d{8}$/.test((group.shipmentNumbers[0] || "").trim());
    if (current.every(valid)) return current;
    setOutputSetMessage("Label PDF에서 쉽먼트번호를 찾는 중…");
    const byPo = await detectShipmentNumbersByDate(expectedDate, purchaseOrderNumbers, shipmentFileName);
    const bins = mergeGroupsByCenter(current);
    const missing: string[] = [], mixed: string[] = [];
    const numberByGroupId = new Map<string, string>();
    for (const bin of bins) {
      const saved = [...new Set(bin.map(group => (group.shipmentNumbers[0] || "").trim()).filter(value => /^\d{8}$/.test(value)))];
      const found = [...new Set(bin.flatMap(group => group.purchaseOrderNumbers).map(po => byPo.get(po)).filter((value): value is string => Boolean(value)))];
      const numbers = saved.length ? saved : found;
      if (numbers.length === 1) for (const group of bin) numberByGroupId.set(group.id, numbers[0]);
      else (numbers.length ? mixed : missing).push(bin[0].fulfillmentCenter);
    }
    // 같은 센터는 송장이 나뉘어도 쉽먼트 1건, 다른 센터끼리 같은 번호는 안 됨.
    const centerByNumber = new Map<string, string>();
    for (const group of current) {
      const value = numberByGroupId.get(group.id);
      if (!value) continue;
      const center = centerByNumber.get(value);
      if (center && center !== group.fulfillmentCenter) mixed.push(`${center}·${group.fulfillmentCenter}(같은 번호 ${value})`);
      centerByNumber.set(value, group.fulfillmentCenter);
    }
    const sameCenterNumbers = new Map<string, Set<string>>();
    for (const group of current) { const value = numberByGroupId.get(group.id); if (value) sameCenterNumbers.set(group.fulfillmentCenter, new Set([...(sameCenterNumbers.get(group.fulfillmentCenter) || []), value])); }
    for (const [center, values] of sameCenterNumbers) if (values.size > 1) mixed.push(`${center}(번호 ${values.size}개)`);
    if (missing.length || mixed.length) {
      setShipmentNumbersOpen(true);
      throw new Error([
        "쉽먼트번호를 모두 자동으로 채우지 못해 출력세트를 만들지 않았습니다.",
        missing.length ? `Label PDF에서 찾지 못함: ${missing.join(", ")} — 쿠팡에서 이 센터의 Label·내역서 PDF를 받아 지정 폴더에 저장했는지 확인해 주세요.` : "",
        mixed.length ? `번호가 맞지 않음: ${[...new Set(mixed)].join(", ")}` : "",
        "아래 '더보기'의 '센터별 상세'에서 직접 입력·저장한 뒤 다시 눌러도 됩니다.",
      ].filter(Boolean).join("\n"));
    }
    const now = new Date().toISOString();
    const next: InvoiceGroup[] = [];
    for (const group of current) {
      const value = numberByGroupId.get(group.id)!;
      if (group.shipmentNumbers[0] === value && group.shipmentRegisteredAt) { next.push(group); continue; }
      const updated: InvoiceGroup = { ...group, shipmentNumbers: [value], shipmentRegisteredAt: now, barcodeFileName: undefined, barcodeGeneratedAt: undefined, outputSetGeneratedAt: undefined, outputSetFiles: undefined, updatedAt: now };
      await invoiceGroupRepository.save(updated);
      next.push(updated);
    }
    setGroups(next);
    setShipmentNumberDrafts({});
    return next;
  }

  // 2026-11-05: 출력 폴더·파일 바로 열기. 팝업 차단을 피하려고 빈 탭을 먼저 열고, 주소를 받으면 그 탭을 옮긴다.
  async function handleOpenOutputLink(kind: OutputSetLinkKind) {
    if (openingLink) return;
    const tab = window.open("about:blank", "_blank");
    setOpeningLink(kind);
    setOutputSetError(null);
    try {
      const url = await fetchOutputSetLink(expectedDate, kind);
      if (tab) tab.location.href = url; else window.location.href = url;
    } catch (error) {
      tab?.close();
      setOutputSetError(error instanceof Error ? error.message : "G드라이브 주소를 받지 못했습니다.");
    } finally {
      setOpeningLink(null);
    }
  }

  // 2026-12-30: 송장 없이 출력세트만 인쇄. PC 도우미가 클립보드의 요청을 읽고 내역서·라벨(삼성)·바코드(TSC)만 인쇄한다.
  async function handlePrintOutputSet() {
    setOutputSetError(null);
    try {
      await navigator.clipboard.writeText(`NOIDB_PRINT_ONLY:${expectedDate.replace(/-/g, "")}:${Date.now()}`);
    } catch {
      setOutputSetError("인쇄 요청을 전달하지 못했습니다. 화면을 한 번 누른 뒤 다시 눌러 주세요.");
      return;
    }
    setOutputSetMessage("회사 PC에 인쇄를 요청했습니다.");
    window.location.href = "hanjinauto:run";
  }

  async function handleGenerateOutputSet() {
    if (generatingOutputSet) return;
    if (hasUnsavedShipmentNumbers) { setOutputSetError("변경한 쉽먼트번호를 전체 저장한 뒤 출력세트를 생성하세요."); return; }
    if (fixtureMode) { setOutputSetError("개발용 데이터에서는 실제 파일 생성 API를 호출하지 않습니다. ‘테스트 단계 기록 채우기’를 사용하세요."); return; }
    const shipmentFileName = groups?.find(group => group.shipmentFileName)?.shipmentFileName;
    if (!shipmentFileName) { setOutputSetError("먼저 쉽먼트 업로드파일을 생성해 주세요."); return; }
    const downloadTarget = reserveDownloadTarget();
    setGeneratingOutputSet(true);
    setOutputSetError(null);
    setOutputSetMessage(null);
    try {
      const filledGroups = await autoFillShipmentNumbers(groups || [], shipmentFileName);
      setOutputSetMessage("한 번에 출력할 부착문서·동봉내역서와 바코드를 만드는 중…");
      const { groups: printGroups } = await loadShipmentPrintGroupsByDate(expectedDate, purchaseOrderNumbers, shipmentFileName, {
        expectedShipmentNumbers: filledGroups.flatMap(group => group.shipmentNumbers),
      });
      const [documentsPdf, barcodeXlsx] = await Promise.all([
        buildCombinedShipmentDocumentsPdf(printGroups), buildLogisticsBarTenderWorkbook(printGroups),
      ]);
      const outputDateToken = expectedDate.replace(/-/g, "");
      const outputFiles = [
        { name: "01_부착문서_동봉내역서_통합.pdf", bytes: documentsPdf },
        { name: `02_바코드출력_${outputDateToken}_최종.xlsx`, bytes: barcodeXlsx },
      ];
      // 2026-11-05: 컴퓨터로 내려받지 않고(탐색기 저장 창 없이) G드라이브 '쉽먼트출력세트/입고예정일' 폴더에 바로 저장한다.
      // 저장에 실패하면 파일을 잃지 않도록 그때만 예전처럼 ZIP으로 내려받게 한다.
      let resultMessage: string;
      try {
        const saved = await saveOutputSetToDrive(expectedDate, outputFiles, message => setOutputSetMessage(message));
        const savedAtText = new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
        resultMessage = `${savedAtText}에 G드라이브 쉽먼트출력세트/${saved.folder} 폴더에 저장되었습니다 · ${saved.fileNames.join(", ")}`;
        // 2026-12-03: 바텐더가 늘 같은 파일을 열도록 '현재/바코드출력.xlsx'에도 덮어쓴다. 실패해도 출력세트 저장은 그대로 성공으로 둔다.
        try {
          await saveCurrentBarcodeToDrive(barcodeXlsx);
          resultMessage += " · 바텐더용 현재/바코드출력.xlsx 갱신됨";
        } catch (currentError) {
          resultMessage += ` · 바텐더용 현재/바코드출력.xlsx는 갱신하지 못했습니다(${currentError instanceof Error ? currentError.message : "저장 오류"})`;
        }
      } catch (saveError) {
        const zip = await buildShipmentPrintZip(outputFiles);
        const fileName = `Shipment_출력세트_${outputDateToken}.zip`;
        downloadBlobPreservingPage(zip, fileName, downloadTarget);
        resultMessage = `출력세트 생성 완료 · G드라이브에 저장하지 못해 ${fileName}을 컴퓨터로 받았습니다 (${saveError instanceof Error ? saveError.message : "저장 오류"})`;
      }
      const now = new Date().toISOString();
      // 쉽먼트번호를 채운 최신 묶음(filledGroups)에 기록을 얹는다 — 낡은 groups에 얹으면 번호·등록기록이 지워진다.
      await updateAllGroups(group => applyOutputSetRecord(group, `02_바코드출력_${outputDateToken}_최종.xlsx`, now), filledGroups);
      setOutputSetMessage(resultMessage);
      writeAutoState("");
    } catch (error) {
      closeReservedDownloadTarget(downloadTarget);
      setOutputSetMessage(null);
      setOutputSetError(error instanceof Error ? error.message : "출력세트 생성 중 오류가 발생했습니다.");
    } finally {
      setGeneratingOutputSet(false);
    }
  }

  async function handleMarkDispatched() {
    if (advancing) return;
    if (!groups) return;
    if (hasUnsavedShipmentNumbers) { setAdvanceError("변경한 쉽먼트번호를 전체 저장한 뒤 단계 기록을 진행하세요."); return; }
    if (!groups.some(group => missingInvoiceGroupDispatchRequirements(group).length === 0)) { setAdvanceError(`출고완료할 수 있는 묶음이 없습니다. 필요한 항목: ${[...new Set(groups.flatMap(missingInvoiceGroupDispatchRequirements))].join(", ")}`); return; }
    setPendingAction("dispatched");
  }

  async function executeStageAction() {
    if (!groups || !pendingAction || pendingAction === "confirm") return;
    if (hasUnsavedShipmentNumbers) { setAdvanceError("변경한 쉽먼트번호를 전체 저장한 뒤 단계 기록을 진행하세요."); setPendingAction(null); return; }
    setAdvancing(true);
    setAdvanceError(null);
    try {
      const now = new Date().toISOString();
      // 2026-10-15: 같은 날짜에 추가 발주가 들어와도, 출력세트까지 끝난 묶음만 먼저 출고완료할 수 있게 한다.
      const ready = groups.filter(group => missingInvoiceGroupDispatchRequirements(group).length === 0);
      if (!ready.length) throw new Error("출고완료할 수 있는 묶음이 없습니다.");
      for (const group of ready) {
        let current = group;
        if (current.stage === "new") {
          current = { ...current, stage: "shipment_completed", updatedAt: now };
          await invoiceGroupRepository.save(current);
          setGroups(previous => (previous || []).map(item => item.id === current.id ? current : item));
        }
        if (current.stage === "shipment_completed") {
          const dispatched = { ...current, stage: "dispatched" as const, dispatchedAt: now, updatedAt: now };
          await invoiceGroupRepository.save(dispatched);
          setGroups(previous => (previous || []).filter(item => item.id !== dispatched.id));
          setDoneGroups(previous => [...previous.filter(item => item.id !== dispatched.id), dispatched]);
        }
      }
    } catch (error) {
      setAdvanceError(error instanceof Error ? error.message : "단계를 변경하지 못했습니다.");
    } finally {
      setAdvancing(false);
      setPendingAction(null);
    }
  }

  /** 출고완료 자료를 다 본 뒤 "삭제" — 화면에서만 빼고, 입고결과처리에 쓰는 기록은 그대로 둔다. */
  async function handleHideDone() {
    if (hiding || !doneGroups.length) return;
    if (!window.confirm(`출고완료 ${doneGroups.length}묶음(발주 ${doneGroups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건)을 화면에서 삭제할까요? 입고결과 처리에 쓰는 기록은 남습니다.`)) return;
    setHiding(true);
    setHideError(null);
    try {
      const now = new Date().toISOString();
      // 2026-11-25: 묶음마다 저장하지 않고 한 번에 저장한다(서버 저장 1번).
      await invoiceGroupRepository.saveMany(doneGroups.map(group => ({ ...group, hiddenAt: now, updatedAt: now })));
      setDoneGroups([]);
    } catch (error) {
      setHideError(error instanceof Error ? error.message : "삭제하지 못했습니다.");
    } finally { setHiding(false); }
  }

  const readyForDispatchCount = groups.filter(group => missingInvoiceGroupDispatchRequirements(group).length === 0).length;
  const canDispatchAll = readyForDispatchCount > 0;
  const invoiceGeneratedForAll = groups.every(group => group.invoiceGeneratedAt);
  const lastInvoiceGroup = groups.filter(group => group.invoiceGeneratedAt).sort((left, right) => String(right.invoiceGeneratedAt).localeCompare(String(left.invoiceGeneratedAt)))[0];
  const lastInvoiceGeneratedLabel = lastInvoiceGroup?.invoiceGeneratedAt ? formatSeoulDateTime(lastInvoiceGroup.invoiceGeneratedAt) : "";
  const shipmentGeneratedForAll = groups.every(group => group.shipmentFileName);
  autoOutputRef.current = () => {
    document.getElementById("output-set-step")?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (readAutoState() === "stop") { setAutoStartMessage("자동실행을 중단한 상태라 출력세트를 만들지 않았습니다."); return; }
    if (shipmentGeneratedForAll && !hasUnsavedShipmentNumbers) void handleGenerateOutputSet();
    else setOutputSetError("쉽먼트파일을 먼저 생성해야 출력세트를 자동으로 만들 수 있습니다.");
  };
  /** 중단: 사이트의 다음 단계를 멈추고, 회사 PC 도우미에도 중단 요청(클립보드)을 보낸다. 이미 끝난 일은 되돌리지 않는다. */
  const handleAutoStop = async () => {
    writeAutoState("stop");
    try {
      await navigator.clipboard.writeText(`NOIDB_STOP:${Date.now()}`);
      window.location.href = "hanjinauto:run";
    } catch { /* 클립보드를 못 쓰면 사이트 단계만 멈춘다 */ }
    setAutoStartMessage("중단했습니다. 이미 나간 인쇄와 이미 만든 파일·접수는 그대로입니다.");
  };
  const handleAutoStart = async () => {
    // 2026-12-31 사용자 요청: 확인하고 누르므로 "발주서가 다 나왔나요?"는 묻지 않는다. 송장을 이미 만든 날짜를 다시 누를 때만 중복 출력을 막으려고 묻는다.
    if (invoiceGeneratedForAll && !window.confirm("이 날짜는 송장파일을 이미 만들었어요.\n계속하면 한진 송장이 또 출력될 수 있어요. 계속할까요?")) return;
    writeAutoState("run");
    if (invoiceGeneratedForAll) {
      setAutoStartMessage("송장파일이 이미 있어 한진 출력부터 다시 이어갑니다.");
      window.location.href = "hanjinauto:run";
      void continueAfterHanjinPrint();
      return;
    }
    if (!preview?.canGenerate) { writeAutoState(""); setAutoStartMessage("송장 생성 전 확인이 필요해서 자동으로 진행하지 못했어요. 아래 안내를 확인해 주세요."); return; }
    setAutoStartMessage("발주확정 기록 + 송장파일 생성 중…");
    const ok = await handleConfirmAndGenerateInvoice();
    if (readAutoState() === "stop") return;
    if (!ok) { writeAutoState(""); setAutoStartMessage("자동 진행이 중간에 멈췄어요. 아래 빨간 안내를 확인해 주세요."); return; }
    setAutoStartMessage("송장파일을 만들었어요. 한진 출력 결과를 기다린 뒤 쉽먼트·PDF·통합 출력문서까지 자동으로 이어갑니다.");
    window.location.href = "hanjinauto:run";
    void continueAfterHanjinPrint();
  };
  const outputSetGeneratedForAll = groups.every(group => group.outputSetGeneratedAt);
  const allConfirmed = confirmedCount === purchaseOrderNumbers.length;
  const previewBlocked = !previewLoading && !preview?.canGenerate;
  const invoiceButtonDisabled = invoiceChainRunning || confirming || generatingInvoice || previewLoading || !preview?.canGenerate;
  const shipmentButtonDisabled = generatingShipment || !groups.every(group => group.invoiceFileName);
  const outputSetButtonDisabled = generatingOutputSet || hasUnsavedShipmentNumbers || !shipmentGeneratedForAll;
  // 2026-12-03: 날짜를 주소 뒤(#noidb-date)에 실어 보내면 확장(0.9.17)이 그 날짜를 고르고 Label·내역서 받기를 자동으로 시작한다.
  const labelPdfUrl = `https://supplier.coupang.com/ibs/asn/active#noidb-date=${encodeURIComponent(expectedDate)}`;
  const errorText = { color: "#c0392b", fontSize: "12px", margin: "0 0 8px" };
  const okText = { color: wmsColors.greenDark, fontSize: "12px", margin: "0 0 8px" };
  const groupLabel = { margin: "12px 0 6px", fontSize: "11px", fontWeight: 700, color: wmsColors.muted };
  const buttonGrid = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "8px" };
  const linkButton = { width: "100%", textDecoration: "none", boxSizing: "border-box" as const };
  const previewBlock = (
      <div style={{ padding: "9px", marginBottom: "8px", borderRadius: "8px", background: preview?.canGenerate ? "#f0f7f3" : "#fff4f1", fontSize: "11px", lineHeight: 1.6 }}>
          {previewLoading ? "발주서·주소·우편번호 자동 확인 중…" : preview ? `센터 ${preview.fulfillmentCenterCount} · 예상 송장 ${preview.shippingGroupCount}건` : previewError || "확인 대기 중"}
          {preview && <span style={{ display: "block", color: preview.canGenerate ? wmsColors.greenDark : wmsColors.warnText }}>{preview.canGenerate ? "송장 생성 준비 완료" : "송장 생성 전 확인이 필요합니다"}</span>}
          {preview?.blockingReasons?.length ? <div style={{ color: "#b33f35", marginTop: "4px" }}>{preview.blockingReasons.join(" · ")}</div> : null}
          {preview?.destinationResolutions?.filter(item => item.status !== "approved").map(item => (
            <div key={`${item.fulfillmentCenterName}\0${item.sourceAddress}`} style={{ color: "#b33f35", marginTop: "6px", fontSize: "13px" }}>
              우편번호 미등록: {item.fulfillmentCenterName} · {item.sourceAddress}{item.reason ? ` (${item.reason})` : ""}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginTop: "6px" }}>
                <input
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="우편번호 5자리"
                  value={postalCodeDrafts[`${item.fulfillmentCenterName}\0${item.sourceAddress}`] ?? ""}
                  onChange={event => { const value = event.target.value.replace(/\D/g, "").slice(0, 5); setPostalCodeDrafts(current => ({ ...current, [`${item.fulfillmentCenterName}\0${item.sourceAddress}`]: value })); }}
                  style={{ minHeight: "44px", padding: "0 10px", borderRadius: "8px", border: "1px solid #d8d3cc", fontSize: "15px", background: "#fff", color: "#252525", minWidth: 0 }}
                />
                <button type="button" className="softPinkButton" disabled={savingPostalCode || !/^\d{5}$/.test(postalCodeDrafts[`${item.fulfillmentCenterName}\0${item.sourceAddress}`] ?? "")} onClick={() => void handleSaveManualPostalCode(item.fulfillmentCenterName, item.sourceAddress)}>
                  {savingPostalCode ? "저장 중…" : "우편번호 저장"}
                </button>
              </div>
            </div>
          ))}
          {postalCodeError && <div style={{ color: "#b33f35", marginTop: "4px" }}>{postalCodeError}</div>}
        </div>
  );

  return (
    <main style={{ maxWidth: WMS_MOBILE_WIDTH, margin: "0 auto", padding: "12px 12px calc(20px + env(safe-area-inset-bottom))", fontFamily: "sans-serif", color: wmsColors.ink, background: wmsColors.background, minHeight: "100vh" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", margin: "2px 0 4px" }}>
        <h1 style={{ margin: 0, fontSize: "20px" }}>입고예정일 {expectedDate}</h1>
        {groups.length > 0 && <button type="button" className="softApricotButton" disabled={previewLoading || loadingGroups} onClick={() => void handleRefresh()} style={{ minHeight: "36px", padding: "6px 12px", fontSize: "12px", flex: "none" }}>{previewLoading || loadingGroups ? "확인 중..." : "새로고침"}</button>}
      </div>
      <p style={{ margin: "0 0 12px", color: wmsColors.muted, fontSize: "12px", lineHeight: 1.6 }}>
        {groups.length ? <>{fulfillmentCenters.join(", ")} · 진행 중 발주 {purchaseOrderNumbers.length}건 · SKU {skuCount}종 · 총수량 {totalQuantity}개</> : "진행 중인 발주 없음"}
        {doneGroups.length ? ` · 출고완료 발주 ${doneGroups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건` : ""}
      </p>
      {missedOrders.length > 0 && <section role="alert" style={{ margin: "0 0 16px", padding: "12px", border: "2px solid #c0392b", borderRadius: "10px", background: "#fff4f1", fontSize: "12px", lineHeight: 1.6 }}>
        <strong style={{ display: "block", fontSize: "14px", color: "#c0392b" }}>⚠ 이 날짜 발주 {missedOrders.length}건이 아직 담기지 않았습니다</strong>
        <p style={{ margin: "6px 0 8px" }}>아래 발주는 입고예정일이 {expectedDate}인데 이 화면의 발주묶음에 없어서, 지금 만드는 쉽먼트·송장·바코드·동봉내역서에 들어가지 않습니다.</p>
        <ul style={{ margin: "0 0 8px", paddingLeft: "18px" }}>
          {missedOrders.map(order => <li key={order.purchaseOrderNumber}>{order.purchaseOrderNumber} · {order.fulfillmentCenter} · {order.items.length}종 {order.items.reduce((sum, item) => sum + item.orderedQuantity, 0)}개</li>)}
        </ul>
        <a href="/wms/logistics/new-orders" className="softSageButton" style={{ display: "block", textAlign: "center", padding: "10px", borderRadius: "8px", textDecoration: "none", color: wmsColors.ink }}>신규발주서 검색에서 이 발주 담으러 가기</a>
      </section>}
      {fixtureMode && <div style={{ margin: "0 0 16px", padding: "12px", borderRadius: "10px", background: "#fff4d8", color: "#7a4d00", fontSize: "12px", fontWeight: 800 }}>개발용 테스트 데이터입니다. 생성 버튼은 실제 파일 API를 호출하지 않습니다.<button type="button" onClick={() => void handleFillFixture()} style={{ ...wmsSecondaryButton, display: "block", width: "100%", marginTop: "8px" }}>테스트 단계 기록 채우기</button></div>}
      {pendingAction && <section ref={pendingActionPanelRef} tabIndex={-1} role="alert" style={{ margin: "0 0 16px", padding: "14px", border: `2px solid ${wmsColors.slateDark}`, borderRadius: "12px", background: wmsColors.surfaceBeige }}>
        <strong style={{ display: "block", fontSize: "14px" }}>{pendingAction === "confirm" ? "발주확정 기록을 저장할까요?" : "출고완료로 기록할까요?"}</strong>
        <p style={{ margin: "7px 0 12px", fontSize: "12px", lineHeight: 1.6 }}>{expectedDate} · {pendingAction === "confirm" ? `발주 ${purchaseOrderNumbers.length}건 · 묶음 ${groups.length}건` : `출고준비 완료된 묶음 ${readyForDispatchCount}건 · 발주 ${groups.filter(group => missingInvoiceGroupDispatchRequirements(group).length === 0).reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건`}. {pendingAction === "confirm" ? `Supplier Hub에서 실제 발주확정을 마친 경우에만 확인하세요.${invoiceAfterConfirm ? " 기록 뒤 이어서 송장파일을 만듭니다." : ""}` : "실제 출고를 확인한 뒤에만 저장하세요."}</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
          <button type="button" onClick={() => { setPendingAction(null); setInvoiceAfterConfirm(false); }} style={wmsGhostButton}>취소</button>
          <button type="button" disabled={invoiceChainRunning || confirming || advancing} onClick={() => void (pendingAction === "confirm" ? handleConfirmPanelOk() : executeStageAction())} style={{ ...wmsPrimaryButton, opacity: invoiceChainRunning || confirming || advancing ? 0.5 : 1 }}>{invoiceChainRunning ? "기록 + 송장파일 생성 중..." : confirming || advancing ? "저장 중..." : pendingAction === "confirm" && invoiceAfterConfirm ? "확인하고 기록 + 송장파일 생성" : "확인하고 기록"}</button>
        </div>
      </section>}
      {groups.length > 0 && <>
      {autoState === "run" && !outputSetGeneratedForAll && <button type="button" className="softPinkButton" onClick={() => void handleAutoStop()} style={{ width: "100%", marginBottom: "10px" }}>자동실행 중단</button>}
      {!shipmentGeneratedForAll && autoState !== "run" && <button type="button" className="softInkButton" disabled={previewLoading || loadingGroups || invoiceChainRunning || confirming || generatingInvoice || generatingShipment || (!invoiceGeneratedForAll && !preview?.canGenerate)} onClick={() => void handleAutoStart()} style={{ width: "100%", marginBottom: "10px" }}>
        쉽먼트 자동실행
      </button>}
      {autoStartMessage && <p style={{ margin: "0 0 10px", padding: "10px", borderRadius: "8px", background: "#f0f7f3", fontSize: "13px", fontWeight: 700 }}>{autoStartMessage}</p>}

      <ShipmentWorkflowStepCard step={1} title="발주확정" status={allConfirmed ? "done" : "current"} summary={`${confirmedCount}/${purchaseOrderNumbers.length}건`} forceOpen={Boolean(confirmError)}>
        {!allConfirmed && <>
          {previewBlocked && previewBlock}
          {invoiceError && <p style={errorText}>{invoiceError}</p>}
          <p style={{ margin: "0 0 8px", fontSize: "12px", color: wmsColors.muted }}>위의 '쉽먼트 자동실행'을 누르면 자동으로 기록됩니다.</p>
        </>}
        <details>
          <summary style={{ cursor: "pointer", fontSize: "12px", color: wmsColors.muted }}>발주서 검색 · 목록 ({purchaseOrderNumbers.length}건)</summary>
          <div style={{ marginTop: "8px" }}>
        <div style={{ margin: "0 0 8px" }}>
          <textarea
            value={poSearch}
            onChange={event => setPoSearch(event.target.value)}
            placeholder="확인할 발주서번호를 붙여넣으세요 (여러 개도 가능)"
            rows={2}
            style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: "8px", border: "1px solid #d8d3cc", fontSize: "14px", background: "#fff", color: "#252525", resize: "vertical", fontFamily: "inherit" }}
          />
          {poSearchResults.length > 0 && <>
            <ul style={{ margin: "6px 0 0", padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "4px" }}>
              {poSearchResults.map(result => (
                <li key={result.token} style={{ padding: "7px 9px", borderRadius: "8px", fontSize: "12px", lineHeight: 1.5, border: `1px solid ${result.kind === "found" || result.kind === "done" ? "#60766a" : "#dfbdb2"}`, background: result.kind === "found" || result.kind === "done" ? "#e3ede6" : "#f2dfd8", color: wmsColors.ink }}>
                  <strong>{result.po}</strong>
                  {" · "}
                  {result.kind === "found" && `✓ 있음 · ${result.center} · ${result.confirmed ? "발주확정 완료" : "발주확정 전"}`}
                  {result.kind === "done" && `✓ 출고완료로 이동됨 · ${result.center}`}
                  {result.kind === "missed" && `⚠ 아직 담기지 않음 (${result.center}) — 위 경고에서 담아야 합니다`}
                  {result.kind === "none" && "✗ 이 날짜 목록에 없습니다"}
                </li>
              ))}
            </ul>
            <button type="button" className="softApricotButton" onClick={() => setPoSearch("")} style={{ width: "100%", marginTop: "6px" }}>검색 지우기</button>
          </>}
        </div>
        <details style={{ margin: "0 0 8px" }}>
          <summary style={{ cursor: "pointer", fontSize: "12px", color: wmsColors.muted }}>포함된 발주서 목록 ({purchaseOrderNumbers.length}건)</summary>
          <ul style={{ margin: "6px 0 0", padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "4px" }}>
            {groups.flatMap(group => group.purchaseOrderNumbers.map(po => (
              <li key={`${group.id}-${po}`} style={{ display: "flex", justifyContent: "space-between", gap: "8px", padding: "6px 9px", border: `1px solid ${poSearchHitSet.has(po) ? "#60766a" : wmsColors.border}`, background: poSearchHitSet.has(po) ? "#e3ede6" : undefined, borderRadius: "8px", fontSize: "11px", color: wmsColors.muted }}>
                <span><strong style={{ color: wmsColors.ink }}>{po}</strong> · {group.fulfillmentCenter}</span>
                <span style={{ color: isConfirmed(group, po) ? wmsColors.greenDark : wmsColors.warnText, fontWeight: 700, whiteSpace: "nowrap" }}>{isConfirmed(group, po) ? "확정" : "미확정"}</span>
              </li>
            )))}
          </ul>
        </details>
          </div>
        </details>
        {confirmError && <p style={errorText}>{confirmError}</p>}
      </ShipmentWorkflowStepCard>

      <ShipmentWorkflowStepCard step={2} title="송장" status={shipmentGeneratedForAll ? "done" : allConfirmed ? "current" : "wait"} summary={shipmentGeneratedForAll ? lastInvoiceGeneratedLabel : preview ? `센터 ${preview.fulfillmentCenterCount} · 송장 ${preview.shippingGroupCount}건` : ""} forceOpen={Boolean(invoiceMessage || hanjinOpenHint || (allConfirmed && (invoiceError || previewBlocked && !invoiceGeneratedForAll)))}>
        {allConfirmed && previewBlocked && !invoiceGeneratedForAll && previewBlock}
        {invoiceError && <p style={errorText}>{invoiceError}</p>}
        {invoiceMessage && <p style={okText}>{invoiceMessage}</p>}
        {lastInvoiceGeneratedLabel && <p style={{ margin: "0 0 8px", fontSize: "12px", color: wmsColors.muted }}>송장파일 {lastInvoiceGeneratedLabel} 생성</p>}
        {!shipmentGeneratedForAll && invoiceGeneratedForAll && <a href="hanjinauto:run" onClick={handleHanjinPrintClick} className="softPinkButton" style={linkButton}>송장 자동 출력</a>}
        {hanjinOpenHint && (
          <div style={{ marginTop: "6px", padding: "8px 10px", borderRadius: "8px", background: "#fff7f4", border: "1px solid #dfbdb2", fontSize: "12px", color: "#7f4032", lineHeight: 1.6 }}>
            자동 출력이 시작되지 않았나요? 크롬 위쪽에 &apos;열기&apos; 창이 보이면 &apos;항상 허용&apos;에 체크하고 &apos;열기&apos;를 눌러 주세요. 창이 안 보이면 이 컴퓨터에 아직 연결이 안 된 것이니 <a href="/downloads/hanjin-auto-setup.cmd" download style={{ color: "#7f4032", fontWeight: 700 }}>자동 출력 설정 파일</a>을 받아 한 번 실행한 뒤 다시 눌러 주세요.
            <div style={{ marginTop: "4px", display: "flex", gap: "10px", justifyContent: "flex-end" }}>
              <a href="https://focus.hanjin.com/" target="_blank" rel="noreferrer" onClick={() => setHanjinOpenHint(false)} style={{ color: "#7f4032" }}>일반 크롬으로 열기(오류가 날 수 있음)</a>
              <button type="button" onClick={() => setHanjinOpenHint(false)} style={{ background: "none", border: "none", color: wmsColors.muted, cursor: "pointer", fontSize: "12px", padding: 0 }}>닫기</button>
            </div>
          </div>
        )}
      </ShipmentWorkflowStepCard>

      <ShipmentWorkflowStepCard step={3} title="쉽먼트" status={shipmentGeneratedForAll ? "done" : invoiceGeneratedForAll ? "current" : "wait"} hint="송장 출력이 끝나면" summary={shipmentGeneratedForAll ? "파일 생성됨" : ""} forceOpen={Boolean(shipmentError || shipmentMessage)}>
        {shipmentError || shipmentMessage || (invoiceGeneratedForAll && !shipmentGeneratedForAll) ? <>
          {shipmentError && <div style={{ fontSize: "12px", color: "#c0392b" }}><p style={{ margin: "0 0 4px" }}>{shipmentError}</p>{shipmentReasons?.length ? <ul style={{ margin: "0 0 8px", paddingLeft: "18px" }}>{shipmentReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}</div>}
          {shipmentMessage && <p style={okText}>{shipmentMessage}</p>}
          {!shipmentGeneratedForAll && invoiceGeneratedForAll && <button type="button" className="softSageButton" disabled={shipmentButtonDisabled} onClick={() => void handleGenerateShipment({ openCoupang: true })} style={{ width: "100%" }}>
            {generatingShipment ? "생성 중..." : "쉽먼트파일 생성 + 쿠팡 열기"}
          </button>}
        </> : null}
      </ShipmentWorkflowStepCard>

      <ShipmentWorkflowStepCard step={4} title="PDF 받기" status={outputSetGeneratedForAll ? "done" : shipmentGeneratedForAll ? "current" : "wait"} summary={outputSetGeneratedForAll ? "받음" : ""}>
        {shipmentGeneratedForAll && !outputSetGeneratedForAll ? <a href={labelPdfUrl} target="_blank" rel="noreferrer" className="softBeigeButton" style={linkButton}>Label·내역서 PDF 받기</a> : null}
      </ShipmentWorkflowStepCard>

      <span id="output-set-step" />
      <ShipmentWorkflowStepCard step={5} title="출력" status={shipmentGeneratedForAll ? "current" : "wait"} hint={outputSetGeneratedForAll ? "지금 할 일" : "PDF를 받으면 자동"} forceOpen={Boolean(outputSetError || outputSetMessage)}>
        {outputSetError && <p style={{ ...errorText, whiteSpace: "pre-wrap" }}>{outputSetError}</p>}
        {outputSetMessage && <p style={okText}>{outputSetMessage}</p>}
        {shipmentGeneratedForAll && hasUnsavedShipmentNumbers && <p style={errorText}>아래 '더보기'에서 쉽먼트번호 전체 저장을 먼저 눌러 주세요.</p>}
        {outputSetGeneratedForAll
          ? <button type="button" className="softPinkButton" onClick={() => void handlePrintOutputSet()} style={{ width: "100%" }}>내역서·라벨·바코드 인쇄 (회사 PC)</button>
          : shipmentGeneratedForAll && <button type="button" className="softApricotButton" disabled={outputSetButtonDisabled} onClick={() => void handleGenerateOutputSet()} style={{ width: "100%" }}>{generatingOutputSet ? "생성 중..." : "출력세트 직접 만들기"}</button>}
      </ShipmentWorkflowStepCard>

      <ShipmentWorkflowStepCard step={6} title="출고완료" status={canDispatchAll ? "current" : "wait"} hint="실제로 보낸 뒤" forceOpen={Boolean(advanceError)}>
        {advanceError && <p style={errorText}>{advanceError}</p>}
        {hasUnsavedShipmentNumbers && <p style={errorText}>변경한 쉽먼트번호를 전체 저장해주세요.</p>}
        {readyForDispatchCount > 0 && <p style={okText}>출고 준비 {readyForDispatchCount}/{groups.length}건</p>}
        {readyForDispatchCount < groups.length && <p style={{ ...errorText, color: canDispatchAll ? "#c0392b" : wmsColors.muted }}>남은 항목({groups.length - readyForDispatchCount}묶음): {pendingDispatchRequirements(groups).join(", ")}</p>}
        {canDispatchAll && <button type="button" className="softSageButton" disabled={advancing || hasUnsavedShipmentNumbers} onClick={() => void handleMarkDispatched()} style={{ width: "100%" }}>
          {advancing ? "기록 중..." : readyForDispatchCount === groups.length ? "이 날짜 전체 출고완료" : `끝난 ${readyForDispatchCount}묶음만 출고완료`}
        </button>}
      </ShipmentWorkflowStepCard>

      <details style={{ margin: "14px 0 0", borderTop: `1px solid ${wmsColors.border}`, paddingTop: "12px" }} open={moreOpen || shipmentNumbersOpen} onToggle={event => { const open = (event.currentTarget as HTMLDetailsElement).open; setMoreOpen(open); if (!open) setShipmentNumbersOpen(false); }}>
        <summary style={{ cursor: "pointer", fontSize: "13px", color: wmsColors.muted }}>더보기 (다시 만들기 · 폴더)</summary>
        <>
          <p style={groupLabel}>직접 하기 · 다시 하기</p>
          <div style={buttonGrid}>
            <button type="button" className="softApricotButton" disabled={invoiceButtonDisabled} onClick={() => void handleConfirmAndGenerateInvoice()}>{invoiceChainRunning || confirming || generatingInvoice ? "생성 중..." : invoiceGeneratedForAll ? "송장파일 다시 생성" : "송장파일만 만들기"}</button>
            {invoiceGeneratedForAll && <a href="hanjinauto:run" onClick={handleHanjinPrintClick} className="softApricotButton" style={linkButton}>송장 다시 출력</a>}
            {shipmentGeneratedForAll && <button type="button" className="softApricotButton" disabled={shipmentButtonDisabled} onClick={() => void handleGenerateShipment({ openCoupang: true })}>{generatingShipment ? "생성 중..." : "쉽먼트 다시 생성 + 쿠팡"}</button>}
            {shipmentGeneratedForAll && <a href={labelPdfUrl} target="_blank" rel="noreferrer" className="softApricotButton" style={linkButton}>PDF 다시 받기</a>}
            {outputSetGeneratedForAll && <button type="button" className="softApricotButton" disabled={outputSetButtonDisabled} onClick={() => void handleGenerateOutputSet()}>{generatingOutputSet ? "생성 중..." : "출력세트 다시 생성"}</button>}
          </div>
        </>
        {outputSetGeneratedForAll && <button type="button" className="softApricotButton" disabled={Boolean(openingLink)} onClick={() => void handleOpenOutputLink("folder")} style={{ width: "100%", marginTop: "8px" }}>{openingLink === "folder" ? "여는 중..." : "출력 폴더 열기"}</button>}
      <details style={{ margin: "12px 0 0" }} open={shipmentNumbersOpen} onToggle={event => setShipmentNumbersOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary style={{ cursor: "pointer", fontSize: "12px", color: wmsColors.muted }}>센터별 상세 · 쉽먼트번호 직접 입력 ({groups.length})</summary>
        <p style={{ fontSize: "11px", color: wmsColors.muted, lineHeight: 1.6, margin: "6px 0" }}>
          쉽먼트번호는 Supplier Hub에 쉽먼트를 등록해야 발급됩니다. 각 묶음의 8자리 번호를 입력한 뒤 아래에서 전체 저장하면 출력세트를 만들 수 있습니다.
        </p>
        <button type="button" disabled={detectingShipmentNumbers || savingShipmentNumbers} onClick={() => void handleDetectShipmentNumbers()} style={{ ...wmsSecondaryButton, width: "100%", margin: "4px 0 8px", opacity: detectingShipmentNumbers || savingShipmentNumbers ? 0.5 : 1 }}>{detectingShipmentNumbers ? "Label PDF 읽는 중..." : "다운로드한 Label PDF에서 쉽먼트번호 자동 채우기"}</button>
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {shipmentBins.map(bin => {
            const first = bin[0];
            const purchaseOrders = bin.flatMap(group => group.purchaseOrderNumbers);
            const savedNumber = bin.map(group => group.shipmentNumbers[0]).find(Boolean) ?? "";
            const ready = bin.every(group => missingInvoiceGroupDispatchRequirements(group).length === 0);
            const trackingCount = bin.reduce((sum, group) => sum + group.shipmentInvoiceNumbers.length, 0);
            return (
            <div key={first.id} style={{ padding: "8px 10px", border: `1px solid ${wmsColors.border}`, borderRadius: "9px", fontSize: "11px", color: wmsColors.muted }}>
              <strong style={{ color: wmsColors.ink }}>{first.fulfillmentCenter}</strong>{bin.length > 1 ? ` · 합배송 ${bin.length}묶음` : ""} · 발주 {purchaseOrders.join(", ")} · 상태 {ready ? "출고준비 완료" : INVOICE_GROUP_STAGE_LABEL[first.stage]}
              <p style={{ margin: "8px 0", fontSize: "11px" }}>한진 송장번호 {trackingCount}/{purchaseOrders.length}건은 쉽먼트 파일 생성 결과에서 PO·날짜·센터를 검증한 뒤 자동 기록됩니다.</p>
              <div style={{ marginTop: "6px" }}>
                <input
                  type="text"
                  value={shipmentNumberDrafts[first.id] ?? savedNumber}
                  placeholder="쉽먼트번호 입력"
                  disabled={savingShipmentNumbers}
                  onChange={event => { const value = event.target.value; setShipmentNumberDrafts(previous => ({ ...previous, ...Object.fromEntries(bin.map(group => [group.id, value])) })); }}
                  style={{ width: "100%", minHeight: "36px", boxSizing: "border-box", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: "7px", padding: "0 8px", fontSize: "12px" }}
                />
              </div>
            </div>
            );
          })}
        </div>
        {shipmentNumberSaveError && <p style={{ color: "#c0392b", fontSize: "12px", margin: "10px 0 0" }}>{shipmentNumberSaveError}</p>}
        {shipmentNumberSaveMessage && <p style={{ color: wmsColors.greenDark, fontSize: "12px", margin: "10px 0 0" }}>{shipmentNumberSaveMessage}</p>}
        <button type="button" disabled={savingShipmentNumbers} onClick={() => void handleSaveShipmentNumbers()} style={{ ...wmsSecondaryButton, width: "100%", marginTop: "10px", opacity: savingShipmentNumbers ? 0.5 : 1 }}>{savingShipmentNumbers ? "쉽먼트번호 전체 저장 중..." : "이 날짜 쉽먼트번호 전체 저장"}</button>
      </details>

      </details>
      </>}

      {doneGroups.length > 0 && (
        <section style={{ marginTop: "18px", padding: "12px", border: `1px solid ${wmsColors.border}`, borderRadius: "12px", background: "#fff" }}>
          <strong style={{ fontSize: "14px" }}>출고완료 · {doneGroups.length}묶음 · 발주 {doneGroups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건</strong>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "8px" }}>
            {[...doneGroups].sort((a, b) => a.fulfillmentCenter.localeCompare(b.fulfillmentCenter)).map(group => (
              <div key={group.id} style={{ padding: "8px 10px", border: `1px solid ${wmsColors.border}`, borderRadius: "9px", fontSize: "11px", color: wmsColors.muted, lineHeight: 1.6 }}>
                <strong style={{ color: wmsColors.ink }}>{group.fulfillmentCenter}</strong> · 쉽먼트 {group.shipmentNumbers[0] || "-"} · SKU {group.skuCount}종 · {group.totalQuantity}개
                <div>발주 {group.purchaseOrderNumbers.join(", ")}</div>
                <div>한진 송장 {[...new Set(group.shipmentInvoiceNumbers.map(entry => entry.invoiceNumber).filter(Boolean))].join(", ") || "-"}</div>
                <div>출고완료 {group.dispatchedAt ? formatSeoulDateTime(group.dispatchedAt) : "-"}</div>
              </div>
            ))}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "10px" }}>
            <button type="button" disabled className="softSageButton" style={{ fontSize: "12px" }}>출고완료 {formatSeoulDateTime([...doneGroups].map(group => group.dispatchedAt || "").sort().slice(-1)[0]).slice(5)}</button>
            <button type="button" disabled={hiding} onClick={() => void handleHideDone()} className="softPinkButton" style={{ opacity: hiding ? 0.5 : 1 }}>{hiding ? "삭제 중..." : "출고완료 자료 삭제"}</button>
          </div>
          {hideError && <p style={{ color: "#c0392b", fontSize: "12px" }}>{hideError}</p>}
        </section>
      )}

      {/* 2026-10-26: 맨 아래 버튼은 신규발주서 검색이 아니라 메인화면과 같은 '발주제품보기'로 바로 간다. */}
      <a href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}/sku-summary`} style={{ display: "block", marginTop: "16px" }}>
        <button type="button" className="softSageButton" style={{ width: "100%" }}>발주제품보기</button>
      </a>
    </main>
  );
}

/** 같은 입고예정일·같은 물류센터의 발주묶음은 나중에 추가로 확정된 것까지 한 송장(합배송)으로 합친다.
 *  송장 1건당 총수량 200개를 넘으면 넘지 않는 단위로만 나눠 담는다(발주묶음 단위, 큰 것부터 first-fit). */
function mergeInvoiceGroupsByCenter(list: readonly InvoiceGroup[], max = DEFAULT_MAX_INVOICE_QUANTITY): string[][] {
  return mergeGroupsByCenter(list, max).map(bin => bin.flatMap(group => group.purchaseOrderNumbers));
}

function mergeGroupsByCenter(list: readonly InvoiceGroup[], max = DEFAULT_MAX_INVOICE_QUANTITY): InvoiceGroup[][] {
  const byCenter = new Map<string, InvoiceGroup[]>();
  for (const group of list) byCenter.set(group.fulfillmentCenter, [...(byCenter.get(group.fulfillmentCenter) || []), group]);
  const result: InvoiceGroup[][] = [];
  for (const centerGroups of byCenter.values()) {
    const bins: { quantity: number; groups: InvoiceGroup[] }[] = [];
    for (const group of [...centerGroups].sort((a, b) => b.totalQuantity - a.totalQuantity)) {
      const bin = bins.find(item => item.quantity + group.totalQuantity <= max);
      if (bin) { bin.quantity += group.totalQuantity; bin.groups.push(group); }
      else bins.push({ quantity: group.totalQuantity, groups: [group] });
    }
    result.push(...bins.map(bin => bin.groups));
  }
  return result;
}

function formatSeoulDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}(${parts.weekday}) ${parts.hour}:${parts.minute}`;
}
