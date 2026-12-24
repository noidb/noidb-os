"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { wmsColors } from "@/lib/wms/ui-tokens";
import AppNavigation from "@/app/AppNavigation";
import { usePickingWaveRepository } from "@/lib/wms/picking-wave/context";
import { useVendorOrderRepository } from "@/lib/wms/vendor-order/context";
import { UNASSIGNED_VENDOR_NAME } from "@/lib/wms/vendor-order/types";
import { useInvoiceGroupRepositoryState } from "@/lib/wms/invoice-group/context";
import { readLocalInvoiceGroupSnapshot } from "@/lib/wms/invoice-group/local-repository";
import { INVOICE_GROUP_STAGE_LABEL, INVOICE_GROUP_STAGE_ORDER, canMarkInvoiceGroupDispatched, isVisibleDispatchedInvoiceGroup, type InvoiceGroup } from "@/lib/wms/invoice-group/types";
import styles from "./work-center.module.css";
import { readReceiptTabCounts, type ReceiptTabCounts } from "@/lib/wms/receipt-tab-counts";
import DailyRoutine from "./DailyRoutine";
import ExtensionDownloads from "./ExtensionDownloads";

/**
 * 작업센터 첫 화면의 "부족분 거래처별 발주서" 진입 배너 (2026-08-19 신규).
 * 새 화면을 따로 만들지 않고, 기존 웨이브별 거래처 발주서 저장소(lib/wms/vendor-order)를
 * 그대로 스캔해 합산한다. 웨이브가 1개뿐이면 그 웨이브의 거래처 발주서 화면으로 바로 이동하고,
 * 여러 개면 기존 웨이브 목록 화면으로 보낸다(웨이브를 가로지르는 통합 목록 화면은 아직 없음).
 */
function ShortageVendorOrdersBanner() {
  const waveRepository = usePickingWaveRepository();
  const vendorOrderRepository = useVendorOrderRepository();
  const [summary, setSummary] = useState<{ vendorCount: number; skuCount: number; totalShortage: number; waveIds: string[] } | null>(null);

  useEffect(() => {
    (async () => {
      const waves = await waveRepository.listWaves();
      const relevantWaves = waves.filter(wave => wave.status !== "in_progress");
      const vendorNames = new Set<string>();
      let skuCount = 0;
      let totalShortage = 0;
      const waveIds: string[] = [];

      for (const wave of relevantWaves) {
        const lines = await vendorOrderRepository.listLines(wave.id);
        if (lines.length === 0) continue;
        waveIds.push(wave.id);
        for (const line of lines) {
          vendorNames.add(line.vendorName || UNASSIGNED_VENDOR_NAME);
          skuCount += 1;
          totalShortage += line.shortageQuantity;
        }
      }
      setSummary({ vendorCount: vendorNames.size, skuCount, totalShortage, waveIds });
    })();
  }, [waveRepository, vendorOrderRepository]);

  // 부족분이 없으면 배너 자체를 표시하지 않는다(2026-09-18 — "현재 부족분이 없습니다" 박스 제거).
  if (!summary || summary.vendorCount === 0) return null;

  const href = summary.waveIds.length === 1 ? `/wms/picking/waves/${summary.waveIds[0]}/vendor-orders` : "/wms/picking/waves";

  return (
    <Link href={href} style={{ display: "block", textDecoration: "none", marginBottom: "20px" }}>
      <div
        style={{
          border: `1px solid ${wmsColors.warn}`,
          background: wmsColors.warnSoft,
          borderRadius: "14px",
          padding: "12px",
        }}
      >
        <div style={{ fontSize: "13px", fontWeight: 800, color: wmsColors.warn }}>부족분 거래처별 발주서 {summary.vendorCount}건</div>
        <div style={{ fontSize: "11px", color: wmsColors.ink, marginTop: "2px" }}>
          부족 SKU {summary.skuCount}개 · 총 부족수량 {summary.totalShortage}개
        </div>
      </div>
    </Link>
  );
}

/**
 * 상품등록 검수 대기 배너 (2026-11-11 신규).
 * 다른 사용자가 AI상품등록에서 '검수 요청'을 하면 대기 건수를 보여 주고 검수 화면으로 보낸다.
 * 서버 조회는 뒤에서만 하고(화면을 막지 않음), 대기가 없으면 아무것도 그리지 않는다.
 */
function ProductReviewBanner() {
  const [pending, setPending] = useState(0);
  useEffect(() => {
    let active = true;
    void fetch("/api/review", { cache: "no-store" }).then(response => response.ok ? response.json() : null)
      .then(data => { if (active && typeof data?.pending === "number") setPending(data.pending); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  if (!pending) return null;
  return (
    <Link href="/wms/review" style={{ display: "block", textDecoration: "none", marginBottom: "20px" }}>
      <div style={{ border: `1px solid ${wmsColors.green}`, background: wmsColors.greenSoft, borderRadius: "14px", padding: "12px" }}>
        <div style={{ fontSize: "13px", fontWeight: 800, color: wmsColors.greenDark }}>상품등록 검수 대기 {pending}건</div>
        <div style={{ fontSize: "11px", color: wmsColors.ink, marginTop: "2px" }}>빠진 칸·사진은 자동 검사해 두었습니다. 눌러서 확인하세요.</div>
      </div>
    </Link>
  );
}

/**
 * "진행 중 발주" 섹션 (2026-09-18 신규 — 사용자 요청).
 *
 * 데이터/그룹핑 로직은 app/wms/logistics/new-orders/page.tsx의 "진행 중인 발주묶음"(입고예정일별
 * 그룹핑)과 완전히 동일하게 재사용한다 — 새 계산식을 만들지 않았다. 스타일은 예전 "오늘 할 일"
 * 화면(work-center/OutboundWorkCenter.tsx, 지금은 안 쓰는 화면이지만 CSS 모듈은 그대로 남아있는
 * work-center.module.css)의 "작업 중 · N개" 섹션과 동일한 클래스(section/row/workGrid/work/
 * badge/metrics/muted)를 그대로 쓴다. 카드를 누르면 신규발주서 검색 화면을 거치지 않고 바로
 * 그 날짜의 처리 화면(/wms/logistics/dates/[expectedDate])으로 이동한다 — "바로 이어서" 요구사항.
 */
/** "9월 14일입고" 같은 친숙한 표기 — 예전 "오늘 할 일" 화면 실측 기준(2026-09-18). 형식이
 *  안 맞으면 원본 날짜 문자열을 그대로 돌려준다(추측 변환 금지). */
function formatInboundDateTitle(expectedDate: string): string {
  const match = expectedDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return expectedDate;
  return `${Number(match[2])}월 ${Number(match[3])}일입고`;
}

/** "10-15(목) 16:40" — 출고완료 시각 표시용. */
function formatSeoulShort(value: string): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.month}-${parts.day}(${parts.weekday}) ${parts.hour}:${parts.minute}`;
}

function groupInProgressByDate(all: InvoiceGroup[]): Array<[string, InvoiceGroup[]]> {
  // 2026-10-15: 출고완료한 묶음도 사용자가 "삭제"를 누를 때까지 카드에 남긴다.
  const inProgress = all.filter(group => !group.supersededByGroupId && !group.cancelledAt && ((group.stage !== "shipment_closed" && group.stage !== "dispatched") || isVisibleDispatchedInvoiceGroup(group)));
  const map = new Map<string, InvoiceGroup[]>();
  for (const group of inProgress) map.set(group.expectedDate, [...(map.get(group.expectedDate) || []), group]);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * 입고센터 첫 화면 공용 발주묶음 상태 (2026-10-02 — 사용자 요청: 회사 PC·집 PC·모바일 이어보기).
 * ① 이 기기에 남은 마지막 상태(로컬 미러)를 즉시 보여주고 ② 뒤에서 서버 최신본을 한 번만 가볍게
 * 읽어 다른 기기에서 바뀐 게 있으면 화면만 갱신한다. "불러오는 중"으로 화면을 막지 않는다.
 * 진행 중 발주 칸과 쉽먼트마감 배너가 이 한 번의 조회를 같이 쓴다.
 */
function useInvoiceGroupsLive() {
  const { repository, ready, fixture } = useInvoiceGroupRepositoryState();
  const [groups, setGroups] = useState<InvoiceGroup[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!ready) return;
    if (!fixture) setGroups(readLocalInvoiceGroupSnapshot());
    let cancelled = false;
    setRefreshing(true);
    repository.list()
      .then(latest => { if (!cancelled) setGroups(latest); })
      .catch(() => { /* 오프라인 등 — 이 기기 저장본으로 계속 */ })
      .finally(() => { if (!cancelled) setRefreshing(false); });
    return () => { cancelled = true; };
  }, [ready, fixture, repository]);

  async function refresh() {
    setRefreshing(true);
    try { setGroups(await repository.list()); } catch { /* 이 기기 저장본 유지 */ } finally { setRefreshing(false); }
  }

  return { repository, fixture, groups, setGroups, refreshing, refresh };
}

type InvoiceGroupsLive = ReturnType<typeof useInvoiceGroupsLive>;

function InProgressOrdersSection({ live }: { live: InvoiceGroupsLive }) {
  const { repository: invoiceGroupRepository, fixture, refreshing, refresh } = live;
  const groupsByDate = useMemo(() => (live.groups ? groupInProgressByDate(live.groups) : null), [live.groups]);

  const [dispatchingDate, setDispatchingDate] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<{ date: string; message: string } | null>(null);

  /** 출고완료 — 출력세트까지 끝난(출고준비완료) 묶음만 기록한다. 같은 날짜에 나중에 추가된 신규 묶음은 그대로 남는다. */
  async function markDispatched(expectedDate: string) {
    if (dispatchingDate) return;
    if (!window.confirm(`${formatInboundDateTitle(expectedDate)} 발주를 출고완료로 기록할까요?`)) return;
    setDispatchingDate(expectedDate);
    setDispatchError(null);
    try {
      // 저장 직전에만 서버 최신본으로 확인한다(다른 PC에서 바뀐 내용을 덮어쓰지 않도록).
      const latest = (await invoiceGroupRepository.list()).filter(group => !group.supersededByGroupId && group.expectedDate === expectedDate && group.stage !== "dispatched" && group.stage !== "shipment_closed");
      const ready = latest.filter(canMarkInvoiceGroupDispatched);
      if (!ready.length) throw new Error("출고준비완료(출력세트까지 끝남)인 발주묶음이 없습니다.");
      const now = new Date().toISOString();
      await invoiceGroupRepository.saveMany(ready.map(group => ({ ...group, stage: "dispatched" as const, dispatchedAt: now, updatedAt: now })));
      live.setGroups(fixture ? await invoiceGroupRepository.list() : readLocalInvoiceGroupSnapshot());
    } catch (error) {
      setDispatchError({ date: expectedDate, message: error instanceof Error ? error.message : "출고완료로 기록하지 못했습니다." });
    } finally {
      setDispatchingDate(null);
    }
  }

  const [cancellingDate, setCancellingDate] = useState<string | null>(null);
  const cancelledDates = useMemo(() => {
    const map = new Map<string, number>();
    for (const group of live.groups || []) if (!group.supersededByGroupId && group.cancelledAt && group.stage !== "dispatched" && group.stage !== "shipment_closed") map.set(group.expectedDate, (map.get(group.expectedDate) || 0) + 1);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [live.groups]);

  /** 2026-12-22: 거래처에 못 보내 취소한 발주 — 카드만 숨긴다(기록은 남고 '되돌리기'로 다시 나타낸다). */
  async function setCancelled(expectedDate: string, cancel: boolean) {
    if (cancellingDate) return;
    if (cancel && !window.confirm(`${formatInboundDateTitle(expectedDate)} 발주를 취소 처리하고 이 카드를 없앨까요? 기록은 지우지 않고 숨기기만 하며, 나중에 되돌릴 수 있습니다.`)) return;
    setCancellingDate(expectedDate);
    setDispatchError(null);
    const before = live.groups;
    try {
      const now = new Date().toISOString();
      const targets = (before || []).filter(group => group.expectedDate === expectedDate && !group.supersededByGroupId && group.stage !== "dispatched" && group.stage !== "shipment_closed" && (cancel ? !group.cancelledAt : Boolean(group.cancelledAt)));
      if (!targets.length) throw new Error("처리할 발주묶음이 없습니다.");
      const changed = targets.map(group => {
        const next = { ...group, updatedAt: now };
        if (cancel) next.cancelledAt = now; else delete next.cancelledAt;
        return next;
      });
      const ids = new Set(changed.map(group => group.id));
      live.setGroups((before || []).map(group => ids.has(group.id) ? changed.find(item => item.id === group.id)! : group));
      try {
        await invoiceGroupRepository.saveMany(changed);
      } catch (saveError) {
        live.setGroups(before);
        void refresh();
        throw saveError;
      }
    } catch (error) {
      setDispatchError({ date: expectedDate, message: error instanceof Error ? error.message : "취소 처리하지 못했습니다." });
    } finally {
      setCancellingDate(null);
    }
  }

  const [hidingDate, setHidingDate] = useState<string | null>(null);

  /** 출고완료 자료를 다 본 뒤 "삭제" — 카드에서만 빼고, 입고결과처리에 쓰는 기록은 남긴다. */
  async function hideDispatched(expectedDate: string) {
    if (hidingDate) return;
    if (!window.confirm(`${formatInboundDateTitle(expectedDate)} 출고완료 자료를 화면에서 삭제할까요? 입고결과 처리에 쓰는 기록은 남습니다.`)) return;
    setHidingDate(expectedDate);
    setDispatchError(null);
    try {
      // 2026-11-25: 서버를 다시 조회하지 않고 화면에 있는 목록으로 바로 처리하고, 화면은 먼저 바꾼다(저장 1번).
      const latest = (live.groups || []).filter(group => group.expectedDate === expectedDate && isVisibleDispatchedInvoiceGroup(group));
      const now = new Date().toISOString();
      const hidden = latest.map(group => ({ ...group, hiddenAt: now, updatedAt: now }));
      const hiddenIds = new Set(hidden.map(group => group.id));
      const before = live.groups;
      live.setGroups((before || []).map(group => hiddenIds.has(group.id) ? { ...group, hiddenAt: now, updatedAt: now } : group));
      try {
        await invoiceGroupRepository.saveMany(hidden);
      } catch (saveError) {
        live.setGroups(before);
        void refresh();
        throw saveError;
      }
    } catch (error) {
      setDispatchError({ date: expectedDate, message: error instanceof Error ? error.message : "삭제하지 못했습니다." });
    } finally {
      setHidingDate(null);
    }
  }

  if (!groupsByDate) return null;

  if (groupsByDate.length === 0 && cancelledDates.length === 0) return null;

  return (
    <section className={`${styles.panel} ${styles.panelGreen}`} aria-labelledby="in-progress-orders-title">
      <div className={styles.panelHead}>
        <h2 id="in-progress-orders-title" className={styles.panelTitle}>진행 중 발주 · {groupsByDate.length}개</h2>
        <button type="button" disabled={refreshing} onClick={() => void refresh()} className={`${styles.btnSecondary} ${styles.panelHeadBtn}`}>
          {refreshing ? "최신 확인 중…" : "새로 조회"}
        </button>
      </div>
      <div className={styles.cardGrid}>
        {groupsByDate.map(([expectedDate, groups]) => {
          const poCount = groups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0);
          const skuCount = groups.reduce((sum, group) => sum + group.skuCount, 0);
          const totalQuantity = groups.reduce((sum, group) => sum + group.totalQuantity, 0);
          const centers = [...new Set(groups.map(group => group.fulfillmentCenter))];
          const activeGroups = groups.filter(group => group.stage !== "dispatched");
          const doneGroups = groups.filter(group => group.stage === "dispatched");
          const lastDispatchedAt = doneGroups.map(group => group.dispatchedAt || "").sort().slice(-1)[0] || "";
          const currentStage = activeGroups.length ? activeGroups.map(group => group.stage).sort((a, b) => INVOICE_GROUP_STAGE_ORDER.indexOf(a) - INVOICE_GROUP_STAGE_ORDER.indexOf(b))[0] : "dispatched";
          return (
            <div key={expectedDate} className={styles.card}>
              <div className={styles.row}>
                <h3 className={styles.cardTitle}>{formatInboundDateTitle(expectedDate)}</h3>
                <span className={styles.badge}>● {INVOICE_GROUP_STAGE_LABEL[currentStage]}</span>
              </div>
              <p className={`${styles.cardLine} ${styles.strong}`}>발주 {poCount}건 · SKU {skuCount}종 · 총수량 {totalQuantity}개 · 센터 {centers.length}곳</p>
              <p className={styles.cardLine}>입고예정일 {expectedDate}{doneGroups.length ? ` · 출고완료 발주 ${doneGroups.reduce((sum, group) => sum + group.purchaseOrderNumbers.length, 0)}건 ${formatSeoulShort(lastDispatchedAt)}` : ""}</p>
              {activeGroups.length > 0 && (() => {
                // 2026-12-03: 날짜별 진행 상태 한 줄 — 이미 저장된 단계 기록만 읽어 보여 준다(서버 조회 추가 없음).
                const steps = [
                  { label: "발주확정", done: activeGroups.every(group => { const confirmed = new Set((group.poConfirmations || []).map(entry => entry.purchaseOrderNumber)); return group.purchaseOrderNumbers.every(po => confirmed.has(po)); }) },
                  { label: "송장", done: activeGroups.every(group => !!group.invoiceGeneratedAt) },
                  { label: "쉽먼트", done: activeGroups.every(group => !!group.shipmentFileName) },
                  { label: "출력세트", done: activeGroups.every(group => !!group.outputSetGeneratedAt) },
                ];
                return (
                  <p style={{ margin: "8px 0 0", fontSize: "12px", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {steps.map((step, index) => (
                      <span key={step.label} style={{ color: step.done ? wmsColors.greenDark : wmsColors.muted }}>
                        {index > 0 ? " · " : ""}{step.label} {step.done ? "✓" : "–"}
                      </span>
                    ))}
                  </p>
                );
              })()}
              {currentStage === "dispatched" ? (
                // 2026-10-15: 출고완료해도 카드는 남기고 출고완료 버튼만 잠근다. 다 보고 나면 삭제로 뺀다.
                <>
                  <div className={styles.cardActions}>
                    <button type="button" className={styles.btnPink} disabled>
                      출고완료 {formatSeoulShort(lastDispatchedAt)}
                    </button>
                    <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}/sku-summary`} className={styles.btnSecondary}>
                    발주제품보기
                    </Link>
                  </div>
                <div className={styles.cardActions}>
                  {/* 2026-11-05: 이 PC의 G:\내 드라이브\쿠팡데이터\쉽먼트업로드완성\쉽먼트출력세트 를 탐색기로 연다(PC마다 설정 파일 1회 설치 필요). */}
                  <a href="noidbfolder://open" className={styles.btnSage}>
                    출력 폴더 열기
                  </a>
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}#output-set-step`} className={styles.btnSecondary}>
                    출력세트 화면
                  </Link>
                </div>
                <a href="/noidb-folder-install.reg" download="출력폴더열기_설치.reg" className={`${styles.btnSecondary} ${styles.btnSmall} ${styles.btnWide}`} >처음 한 번: 폴더 열기 설정 파일 받기</a>
                  <button type="button" className={`${styles.btnSecondary} ${styles.btnWide}`} disabled={hidingDate === expectedDate} onClick={() => void hideDispatched(expectedDate)} style={{ marginTop: "8px" }}>
                    {hidingDate === expectedDate ? "삭제 중…" : "출고완료 자료 삭제"}
                  </button>
                </>
              ) : currentStage === "shipment_completed" ? (
                // 2026-10-02: 출력세트까지 끝난(출고준비완료) 날짜는 처리 화면으로 갈 필요 없이
                // 여기서 바로 출고완료 처리 + 피킹용 쉽먼트별 SKU리스트를 연다.
                <>
                <div className={styles.cardActions}>
                  <button type="button" className={styles.btnPink} disabled={dispatchingDate === expectedDate} onClick={() => void markDispatched(expectedDate)}>
                    {dispatchingDate === expectedDate ? "기록 중…" : "출고완료"}
                  </button>
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}/sku-summary`} className={styles.btnSecondary}>
                    발주제품보기
                  </Link>
                </div>
                <div className={styles.cardActions}>
                  {/* 2026-11-05: 이 PC의 G:\내 드라이브\쿠팡데이터\쉽먼트업로드완성\쉽먼트출력세트 를 탐색기로 연다(PC마다 설정 파일 1회 설치 필요). */}
                  <a href="noidbfolder://open" className={styles.btnSage}>
                    출력 폴더 열기
                  </a>
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}#output-set-step`} className={styles.btnSecondary}>
                    출력세트 화면
                  </Link>
                </div>
                <a href="/noidb-folder-install.reg" download="출력폴더열기_설치.reg" className={`${styles.btnSecondary} ${styles.btnSmall} ${styles.btnWide}`} >처음 한 번: 폴더 열기 설정 파일 받기</a>
                </>
              ) : (
                <>
                  <div className={styles.cardStack}>
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}`} className={`${styles.btnPink} ${styles.btnWide}`}>
                    발주확정 및 쉽먼트생성 →
                  </Link>
                  {/* 2026-12-19: 발주서가 다 나온 날짜에 누르면 발주확정 기록 + 송장파일 생성 + 한진 송장 자동 출력까지 자동으로 진행한다. */}
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}?autoStart=1`} className={`${styles.btnSecondary} ${styles.btnWide}`}>
                    오늘 발주서 다 나왔어요 (자동 진행)
                  </Link>
                  {/* 2026-10-02: 쉽먼트 생성 전이라 쉽먼트별 목록 대신 발주 SKU별 총수량을 본다. */}
                  <Link href={`/wms/logistics/dates/${encodeURIComponent(expectedDate)}/sku-summary`} className={`${styles.btnSecondary} ${styles.btnWide}`}>
                    발주제품보기
                  </Link>
                  {/* 2026-12-22: 거래처에 못 보내 발주를 취소한 경우 — 카드만 숨긴다(되돌리기 가능). */}
                  <button type="button" className={`${styles.btnSecondary} ${styles.btnWide}`} disabled={cancellingDate === expectedDate} onClick={() => void setCancelled(expectedDate, true)}>
                    {cancellingDate === expectedDate ? "처리 중…" : "발주 취소 — 이 카드 없애기"}
                  </button>
                  </div>
                </>
              )}
              {dispatchError?.date === expectedDate && <p style={{ margin: "8px 0 0", fontSize: "12px", color: wmsColors.warn }}>{dispatchError.message}</p>}
            </div>
          );
        })}
      </div>
      {cancelledDates.length > 0 && (
        <div className={styles.cancelledBar}>
          <span>취소 처리한 발주</span>
          {cancelledDates.map(([date, count]) => (
            <span key={date} className={styles.cancelledItem}>
              {formatInboundDateTitle(date)} {count}건
              <button type="button" className={`${styles.btnSecondary} ${styles.btnSmall}`} disabled={cancellingDate === date} onClick={() => void setCancelled(date, false)}>되돌리기</button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * "쉽먼트마감된 발주묶음" 안내 배너 (2026-09-18 신규).
 *
 * InProgressOrdersSection은 "쉽먼트마감" 전 단계까지만 보여주고, 쉽먼트마감된 묶음은 목록에서
 * 빠진다(더 이상 "진행 중"이 아니므로 — lib/wms/invoice-group/types.ts 주석 참고). 하지만 그
 * 묶음들은 입고결과 처리(거래처발주·단종·미납재발주)가 아직 안 끝난 채로 남아 있으므로, "입고결과
 * 처리" 카드가 실제로 무엇을 가리키는지 여기서 개수로 명시한다. 새 화면을 만들지 않고 기존
 * /wms/vendor-orders(구형 3카드 허브)로 그대로 연결한다 — 그 화면 자체를 바꾸는 건 별도 작업.
 */
function ShipmentClosedGroupsBanner({ groups }: { groups: InvoiceGroup[] | null }) {
  // 2026-10-02: 진행 중 발주 칸과 같은 공용 상태(useInvoiceGroupsLive)를 쓴다 — 서버를 따로 부르지 않는다.
  const count = (groups || []).filter(group => !group.supersededByGroupId && group.stage === "shipment_closed").length;

  if (!count) return null;

  return (
    <Link href="/wms/vendor-orders" style={{ display: "block", textDecoration: "none", marginBottom: "20px" }}>
      <div style={{ border: `1px solid ${wmsColors.green}`, background: wmsColors.greenSoft, borderRadius: "14px", padding: "12px" }}>
        <div style={{ fontSize: "13px", fontWeight: 800, color: wmsColors.greenDark }}>쉽먼트마감된 발주묶음 {count}건 · 입고결과 처리 대기</div>
        <div style={{ fontSize: "11px", color: wmsColors.ink, marginTop: "2px" }}>거래처발주·단종처리·미납분재발주를 마무리해 주세요.</div>
      </div>
    </Link>
  );
}

export default function WmsWorkCenterPage() {
  const live = useInvoiceGroupsLive();
  // 입고결과 화면을 마지막으로 열었을 때의 할 일 숫자(이 브라우저 기준). 서버를 다시 조회하지 않는다.
  const [counts, setCounts] = useState<ReceiptTabCounts | null>(null);
  useEffect(() => { setCounts(readReceiptTabCounts()); }, []);
  return (
    <main className={`shell wms-work-center-shell ${styles.shell}`} style={{ fontFamily: "sans-serif" }}>
      <AppNavigation active="work-center" />
      {/* 2026-10-21 사용자 요청: 매일·수시로 하는 일을 한곳에 모아 잊지 않게 */}
      <DailyRoutine />
      <InProgressOrdersSection live={live} />
      <ShipmentClosedGroupsBanner groups={live.groups} />

      {/* 상단 메뉴 4개 — 예전 "오늘 할 일" 화면의 .tasks(태스크 카드) 패턴 재사용. 4칸은
       *  2열 격자로 같은 크기(2×2)로 놓인다. */}
      {/* 2026-10-11 사용자 요청: 진행 중 발주 카드와 메뉴 카드가 똑같아 헷갈려서 제목·구분선으로 나눈다. */}
      <section className={styles.panel} aria-labelledby="work-menu-title">
        <div className={styles.panelHead}>
          <h2 id="work-menu-title" className={styles.panelTitle}>작업 메뉴</h2>
        </div>
        <div className={styles.cardGrid}>
          {/* 2026-10-21: '발주서작업' 칸은 위 '최신정보 업데이트' 2번(발주서작업 버튼)과 겹쳐서 뺐다. */}
          {/* 2026-10-20 사용자 요청: 하는 시점에 맞춰 수시 처리(거래처 발주·단종·단종해제)와 입고결과 처리(미납분 재발주·쿠폰광고)로 나눔. */}
          {/* 2026-12-24: 색 띠 없이 진행 중 발주 카드와 같은 카드 모양·버튼 한 가지로 통일. */}
          <section className={`${styles.card} ${styles.menuCard} ${styles.sage}`}>
            <h3 className={styles.cardTitle}>거래처발주</h3>
            <p className={styles.cardText}>거래처별 발주서를 확인하고 카톡으로 보내 답변을 처리합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnSecondary} ${styles.btnWide}`} href="/wms/vendor-orders/manage">거래처발주{counts?.vendor ? <span className={styles.countBadge}>{counts.vendor}건</span> : null}</Link></div>
          </section>
          <section className={`${styles.card} ${styles.menuCard} ${styles.sand}`}>
            <h3 className={styles.cardTitle}>단종/해제 관리</h3>
            <p className={styles.cardText}>단종 신청과 단종해제를 언제든 진행합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnSecondary} ${styles.btnWide}`} href="/wms/vendor-orders?tab=anytime">단종/해제 관리{counts?.anytime ? <span className={styles.countBadge}>{counts.anytime}건</span> : null}</Link></div>
          </section>
          <section className={`${styles.card} ${styles.menuCard} ${styles.clay}`}>
            <h3 className={styles.cardTitle}>입고결과 처리</h3>
            <p className={styles.cardText}>입고결과를 가져온 뒤 미납분 재발주요청과 쿠폰·광고를 처리합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnBeige} ${styles.btnWide}`} href="/wms/vendor-orders?tab=results">입고결과 처리{counts?.results ? <span className={styles.countBadge}>{counts.results}건</span> : null}</Link></div>
          </section>
          <section className={`${styles.card} ${styles.menuCard} ${styles.clay}`}>
            <h3 className={styles.cardTitle}>마케팅</h3>
            <p className={styles.cardText}>쿠폰 자동 분류·쿠폰 파일 만들기를 한곳에서 합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnBeige} ${styles.btnWide}`} href="/marketing">마케팅 열기</Link></div>
          </section>
          <section className={`${styles.card} ${styles.menuCard} ${styles.sage}`}>
            <h3 className={styles.cardTitle}>제품 검색·수정</h3>
            <p className={styles.cardText}>SKU·상품명·모델명으로 찾고, 사진 등 정보를 바로 고쳐 구글시트에 저장합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnSecondary} ${styles.btnWide}`} href="/wms/products">제품 검색·수정</Link></div>
          </section>
          <section className={`${styles.card} ${styles.menuCard} ${styles.gray}`}>
            <h3 className={styles.cardTitle}>입고결과 누적</h3>
            <p className={styles.cardText}>SKU별 누적 입고 수량을 월별로 조회합니다.</p>
            <div className={styles.cardStack}><Link className={`${styles.btnSecondary} ${styles.btnWide}`} href="/wms/inbound/cumulative">누적 조회</Link></div>
          </section>
        </div>
      </section>

      <ProductReviewBanner />
      <ShortageVendorOrdersBanner />
      {/* 2026-11-03 사용자 요청: 가장 자주 쓰지 않는 크롬 확장 프로그램 칸은 PC·모바일 모두 맨 아래로 */}
      <ExtensionDownloads />
    </main>
  );
}
