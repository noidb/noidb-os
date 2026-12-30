// 쿠팡 쉽먼트 '일괄등록 양식 업로드' 자동 입력·접수(2026-12-30 사용자 결정: 확인 없이 접수). 같은 발주는 한 번만 접수한다.
// 접수 뒤에는 내역에서 '완료'를 확인하고 Label·내역서 받기 화면으로 넘어간다.
(() => {
  "use strict";
  const KEY = "noidbShipmentUpload";
  const BASE = "/ibs/shipment/parcel/bulk-creation";
  const CARRIER = "한진택배";
  const DONE_KEY = "noidbShipmentSubmitted";
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const load = async () => (await chrome.storage.local.get(KEY))[KEY];
  const save = value => chrome.storage.local.set({ [KEY]: value });
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  function panel(text, color = "#3f574b") {
    let box = document.getElementById("noidb-ship-upload");
    if (!box) {
      box = document.createElement("div");
      box.id = "noidb-ship-upload";
      box.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:2147483647;width:340px;padding:16px;border-radius:10px;background:#fff;box-shadow:0 4px 24px rgba(0,0,0,.25);font:14px/1.6 sans-serif;white-space:pre-line";
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.style.border = `2px solid ${color}`;
    box.style.color = "#252525";
    return box;
  }

  async function waitFor(find, ms = 15000) {
    for (let end = Date.now() + ms; Date.now() < end; await sleep(300)) { const el = find(); if (el) return el; }
    return null;
  }
  function setValue(el, value) {
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    for (const type of ["input", "change", "blur"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  }
  const submitButton = () => [...document.querySelectorAll("button, input[type=submit]")].find(el => /쉽먼트\s*일괄등록/.test(el.textContent || el.value || "") && el.id !== "uploadShipmentsBtn" && el.getBoundingClientRect().width > 0);

  async function fill(job) {
    panel("NOID-B: 쉽먼트 파일을 넣는 중…");
    const carrier = await waitFor(() => document.querySelector("select[name=carrierCode]"));
    const file = document.querySelector("input[type=file][name=uploadFile]");
    const date = document.querySelector("#shipDate");
    const time = document.querySelector("#shipTime");
    if (!carrier || !file || !date || !time) return panel("NOID-B: 업로드 화면의 칸을 찾지 못했어요. 접수하지 않았습니다.", "#c0392b");
    const option = [...carrier.options].find(o => o.textContent.trim() === CARRIER);
    if (!option) return panel(`NOID-B: 택배사 목록에 ${CARRIER}가 없어요. 접수하지 않았습니다.`, "#c0392b");
    // 택배사는 검색형 목록(chosen)이라, 화면 목록에서 눌러 골라야 쿠팡 화면에도 반영된다.
    const list = carrier.nextElementSibling;
    list?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const item = await waitFor(() => [...(list?.querySelectorAll("li.active-result") || [])].find(el => el.textContent.trim() === CARRIER), 5000);
    if (!item) return panel(`NOID-B: 택배사 ${CARRIER}를 고르지 못했어요. 접수하지 않았습니다.`, "#c0392b");
    item.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    item.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await sleep(500);
    setValue(date, today());
    // 택배 픽업 시각: 평소 15:48, 그 시각이 가까우면 한 시간 뒤(최대 23시).
    const now = new Date();
    const pickup = now.getHours() < 15 ? "15:48" : `${String(Math.min(now.getHours() + 1, 23)).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    setValue(time, pickup);
    const bytes = Uint8Array.from(atob(job.base64), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], job.fileName, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    file.files = transfer.files;
    file.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(1000);

    const origin = document.querySelector("select[name=shipLocationSeq]")?.selectedOptions[0]?.textContent.trim() || "";
    const summary = [`택배사: ${option.textContent.trim()}`, `발송일: ${date.value} ${time.value}`, `출고지: ${origin || "?"}`, `파일: ${job.fileName}`, `입고예정일: ${job.expectedDate}`].join("\n");
    const stop = reason => panel(`NOID-B: ${reason} 접수하지 않았습니다.\n${summary}`, "#c0392b");
    if (carrier.value !== option.value || date.value !== today() || time.value !== pickup || file.files.length !== 1 || !origin.includes("노이드비")) return stop("입력값이 예상과 달라");
    const button = await waitFor(() => { const el = submitButton(); return el && !el.disabled ? el : null; }, 10000);
    if (!button) return stop("쿠팡 '쉽먼트 일괄등록' 버튼이 눌리지 않아");
    const current = await load();
    if (!current || current.status !== "ready" || current.createdAt !== job.createdAt) return stop("다른 탭에서 처리 중이거나 새 파일이 있어");
    const done = (await chrome.storage.local.get(DONE_KEY))[DONE_KEY] || [];
    // 뒤늦게 발주가 추가돼 묶음이 달라져도, 이미 접수한 발주가 하나라도 섞여 있으면 접수하지 않는다(중복 쉽먼트 방지).
    const orders = key => String(key).split("|")[1]?.split(",") || [];
    const sent = new Set(done.flatMap(orders));
    const repeated = orders(job.orderKey).filter(po => sent.has(po));
    if (done.includes(job.orderKey) || repeated.length) return stop(`이미 접수한 발주${repeated.length ? `(${repeated.join(", ")})` : ""}가 들어 있어`);
    // 누르기 전에 기록해, 새로고침·여러 탭에서도 두 번 접수하지 않는다.
    await chrome.storage.local.set({ [DONE_KEY]: [...done, job.orderKey].slice(-200) });
    await save({ ...current, status: "submitted", submittedAt: Date.now() });
    panel(`NOID-B: 쿠팡에 접수합니다…\n${summary}`);
    button.click();
    await sleep(8000);
    window.location.assign(`${BASE}/jobs`);
  }

  async function watchResult(job) {
    if (location.pathname !== `${BASE}/jobs`) { await sleep(8000); window.location.assign(`${BASE}/jobs`); return; }
    const row = await waitFor(() => [...document.querySelectorAll("table tbody tr")].find(tr => tr.textContent.includes(job.fileName)), 8000);
    const text = row?.textContent || "";
    if (text.includes("실패 사유")) { await save({ ...job, status: "failed" }); return panel("NOID-B: 쿠팡 접수가 실패했어요. '실패 사유 조회'를 눌러 확인해 주세요.", "#c0392b"); }
    if (text.includes("완료")) {
      await save({ ...job, status: "done", base64: "" });
      panel("NOID-B: 접수 완료. Label·내역서를 받으러 갑니다…");
      await sleep(1500);
      window.location.assign(`/ibs/asn/active#noidb-date=${encodeURIComponent(job.expectedDate)}`);
      return;
    }
    if (Date.now() - job.submittedAt > 3 * 60 * 1000) return panel("NOID-B: 3분 안에 접수 결과를 확인하지 못했어요. 이 내역 화면을 확인해 주세요. 다시 접수하지 마세요.", "#c0392b");
    panel("NOID-B: 쿠팡 처리 중… 잠시 뒤 다시 확인합니다.");
    await sleep(5000);
    window.location.reload();
  }

  // Label·내역서 받기 화면: 쉽먼트가 10건을 넘어도 다 받도록 '확인할 쪽'을 5쪽까지로 맞춘다(그 날짜가 끝나면 거기서 멈춘다).
  function widenPdfPages() {
    if (location.pathname !== "/ibs/asn/active" || !location.hash.includes("noidb-date=")) return;
    const apply = () => { const select = document.querySelector("select[data-pdf-pages]"); if (select) select.value = "5"; return Boolean(select); };
    if (apply()) return;
    const observer = new MutationObserver(() => { if (apply()) observer.disconnect(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  async function run() {
    widenPdfPages();
    const job = await load();
    if (!job) return;
    if (job.status === "submitted" && Date.now() - job.submittedAt < 5 * 60 * 1000) return watchResult(job);
    if (job.status === "ready" && location.pathname === `${BASE}/upload` && location.hash === "#noidb-upload" && Date.now() - job.createdAt < 30 * 60 * 1000) return fill(job);
  }
  void run();
})();
