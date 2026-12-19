// 1.8.0(2026-12-19) 도매꾹 판매자센터 화면 도우미. 확장 배경이 시키면 사람이 하는 순서 그대로 누른다.
// - NOIDB_DOME_REQUEST_XLS: 발주·발송 화면에서 '엑셀다운로드' → 안내창 '데이터 파일 생성 요청' → 요청 완료 확인 → 닫기
// - NOIDB_DOME_READ_LIST: 엑셀다운로드 관리(주문관리) 표에서 파일 줄(상태·다운받기 주소)을 읽어 돌려줌
(() => {
  "use strict";
  if (window.top !== window) return;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const text = el => (el?.innerText || el?.value || "").replace(/\s+/g, " ").trim();
  async function until(fn, ms, step = 250) {
    for (const t0 = Date.now(); Date.now() - t0 < ms;) { const v = fn(); if (v) return v; await sleep(step); }
    return null;
  }
  const layerDoc = () => { try { return document.querySelector("iframe[name=gLayerIframe]")?.contentDocument || null; } catch { return null; } };

  async function requestXls() {
    const link = await until(() => [...document.querySelectorAll("a")].find(a => text(a) === "엑셀다운로드"), 15000);
    if (!link) return { ok: false, error: "도매꾹 발주·발송 화면에 '엑셀다운로드' 칸이 없습니다(로그인이 풀렸는지 확인해 주세요)." };
    link.click();
    const submit = await until(() => layerDoc()?.getElementById("lXlsReqNoticeBtnSubmit"), 15000);
    if (!submit) return { ok: false, error: "'데이터 파일 생성 요청' 안내창이 열리지 않았습니다." };
    submit.click();
    const done = await until(() => /요청\s*완료/.test(text(layerDoc()?.body)), 20000);
    if (!done) return { ok: false, error: "엑셀 파일 생성 요청이 완료로 확인되지 않았습니다." };
    layerDoc()?.getElementById("lXlsReqNoticeBtnClose")?.click();
    return { ok: true };
  }

  async function readList() {
    // 표는 화면을 연 뒤 따로 채워진다. 파일 줄이나 '없음' 안내가 나타날 때까지 기다린다.
    await until(() => document.querySelectorAll("table tr").length > 6 || document.querySelector("a[href*='scExcelList']"), 15000);
    await sleep(800);
    const rows = [];
    for (const tr of document.querySelectorAll("table tr")) {
      const t = text(tr);
      if (!/주문관리|발주발송|ORDER/.test(t) || !/\d{4}-\d{2}-\d{2}/.test(t)) continue;
      const a = [...tr.querySelectorAll("a")].find(x => /scExcelList/.test(x.getAttribute("href") || ""));
      rows.push({ text: t.slice(0, 200), done: /생성\s*완료/.test(t), href: a ? a.href : "" });
    }
    return { ok: true, rows };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_DOME_REQUEST_XLS") { requestXls().then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_DOME_READ_LIST") { readList().then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    return false;
  });
})();
