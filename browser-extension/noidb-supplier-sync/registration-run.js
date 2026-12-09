// 쿠팡 '대량 상품 등록' 화면에서 확장의 지시대로 칸을 찾고 체크한다. 최종 등록 제출 버튼은 절대 누르지 않는다.
(() => {
  "use strict";
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const txt = el => (el?.innerText || "").replace(/\s+/g, " ").trim();
  const KEYS = {
    quote: /견적서\s*Excel/i,
    image: /상품\s*이미지를\s*업로드/,
    label: /제품\s*필수\s*표시사항을\s*업로드/,
    legal: /법적\s*필수\s*서류를\s*업로드/,
  };
  function sectionOf(input) {
    let node = input.parentElement;
    for (let i = 0; node && node !== document.body && i < 14; i++, node = node.parentElement) {
      const t = txt(node);
      const hit = Object.keys(KEYS).filter(k => KEYS[k].test(t));
      if (hit.length === 1) return hit[0];
      if (hit.length > 1) return null;
    }
    return null;
  }
  function map() {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    const indexes = {}; const lines = [];
    inputs.forEach((el, i) => { const s = sectionOf(el); lines.push(`입력칸 ${i} → ${s || "알 수 없음"}`); if (s && !(s in indexes)) indexes[s] = i; });
    for (const need of ["quote", "image", "label"]) if (!(need in indexes)) return { ok: false, error: `'${need}' 업로드 칸을 찾지 못했습니다.`, lines };
    return { ok: true, indexes, lines };
  }
  // 쿠팡이 업로드·검사 중에 띄우는 '잠시만 기다려주세요' 로딩이 화면에 보이는지
  function busy() {
    if (!/잠시만\s*기다려/.test(document.body.innerText || "")) return false;
    return [...document.querySelectorAll("body *")].some(el => {
      if (el.children.length > 3 || !/잠시만\s*기다려/.test(el.textContent || "")) return false;
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    });
  }
  // 로딩이 사라지고(1.5초 연속) 올린 파일 이름이 화면에 보일 때까지 기다린다(최대 limitMs, 이름은 10초 뒤부터 필수 아님).
  async function waitIdle(names = [], limitMs = 120000) {
    const started = Date.now(); let calm = 0, sawBusy = false;
    while (Date.now() - started < limitMs) {
      const b = busy(); if (b) sawBusy = true;
      const body = document.body.innerText || "";
      const shown = names.every(n => body.includes(n));
      // 파일 이름이 화면에 안 나오는 칸도 있을 수 있어, 10초가 지나면 로딩만 없으면 다음으로 넘어간다.
      calm = !b && (shown || Date.now() - started > 10000) ? calm + 1 : 0;
      if (calm >= 3) return { ok: true, waitedSec: Math.round((Date.now() - started) / 1000), sawBusy };
      await sleep(500);
    }
    const missing = names.filter(n => !(document.body.innerText || "").includes(n));
    return { ok: false, waitedSec: Math.round(limitMs / 1000), busy: busy(), missing };
  }
  function clickInput(el) { if (el && !el.checked) el.click(); return !!el && el.checked; }
  function radioByLabel(group, label) {
    return [...document.querySelectorAll(`input[type="radio"]`)].find(r => (!group || r.name === group) && txt(r.closest("label") || r.parentElement) === label);
  }
  async function finish() {
    const lines = [];
    const idle = await waitIdle([], 120000);
    if (!idle.ok) return { ok: false, error: "쿠팡 '잠시만 기다려주세요' 로딩이 2분 넘게 안 끝남(체크 단계 전)", lines };
    // 04 법적 필수서류: 해당없음
    const legalN = document.getElementById("undefined-N") || radioByLabel("", "해당없음");
    lines.push(clickInput(legalN) ? "법적 필수서류: 해당없음 선택" : "법적 필수서류 '해당없음'을 못 찾음");
    // 로켓설치상품: 아니오
    const rocketN = document.getElementById("rocket-install-select-N");
    lines.push(clickInput(rocketN) ? "로켓설치상품: 아니오 선택" : "로켓설치상품 '아니오'를 못 찾음");
    await sleep(800);
    // 공문 PDF 등: 견적서 카테고리에 따라 새로 생기는 '예' 라디오를 모두 선택(최대 30초, 4번 연속 새 항목이 없으면 끝)
    const yesRadios = () => [...document.querySelectorAll('input[type="radio"]')].filter(r => r.name !== "rocket-install-select" && txt(r.closest("label") || r.parentElement) === "예");
    let picked = 0, quiet = 0;
    for (let i = 0; i < 30 && quiet < 4; i++) {
      const fresh = yesRadios().filter(r => !r.checked);
      if (fresh.length) { fresh.forEach(r => r.click()); picked += fresh.length; quiet = 0; } else if (picked > 0) quiet += 1;
      await sleep(1000);
    }
    lines.push(picked ? `견적서 카테고리 필수서류(공문 등) '예' ${picked}곳 선택(총 ${yesRadios().filter(r => r.checked).length}곳 선택됨)` : "'예' 항목이 30초 안에 나타나지 않아 건드리지 않음(해당 없는 카테고리이거나 화면 모양이 다를 수 있음)");
    // 동의 체크
    for (const id of ["msrpAgreement", "labelContactAgreement"]) {
      const el = document.getElementById(id);
      lines.push(clickInput(el) ? `동의 체크: ${id}` : `동의 체크박스를 못 찾음: ${id}`);
    }
    // 파일 검증하기
    const findBtn = () => [...document.querySelectorAll("button")].find(b => txt(b) === "파일 검증하기");
    let btn = null;
    for (let i = 0; i < 90; i++) { btn = findBtn(); if (btn && !btn.disabled) break; await sleep(1000); }
    if (!btn || btn.disabled) { lines.push("'파일 검증하기' 버튼이 켜지지 않았습니다(업로드·동의 상태를 화면에서 확인해 주세요)."); return { ok: false, error: "검증 버튼이 켜지지 않음", lines }; }
    btn.click();
    lines.push("'파일 검증하기'를 눌렀습니다.");
    await sleep(8000);
    const around = txt(document.body).split(/(?<=[.!?다요])\s/).filter(s => /검증|오류|실패|성공|완료|진행/.test(s) && s.length < 160).slice(0, 8);
    around.forEach(s => lines.push(`화면: ${s}`));
    return { ok: true, lines };
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "NOIDB_REG_MAP") { sendResponse(map()); return false; }
    if (message?.type === "NOIDB_REG_WAIT_IDLE") { waitIdle(Array.isArray(message.names) ? message.names : [], Number(message.limitMs) || 120000).then(sendResponse); return true; }
    if (message?.type === "NOIDB_REG_FINISH") { finish().then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    return false;
  });
})();
