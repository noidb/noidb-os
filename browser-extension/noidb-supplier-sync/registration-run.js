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
  // 업로드 칸(input)이 속한 '파일을 여기에 옮기거나…' 끌어놓기 영역의 화면 좌표
  function dropzonePoint(index) {
    const input = document.querySelectorAll('input[type="file"]')[index];
    if (!input) return null;
    let node = input.parentElement, zone = null;
    for (let i = 0; node && i < 8 && !zone; i++, node = node.parentElement) {
      zone = [...node.querySelectorAll("*")].filter(el => /파일을\s*여기에\s*옮기거나/.test(el.textContent || "") && visible(el)).pop() || null;
      if (zone) { let z = zone; while (z.parentElement && node.contains(z.parentElement) && z.parentElement !== node && z.parentElement.getBoundingClientRect().height < 120) z = z.parentElement; zone = z; }
    }
    if (!zone) return null;
    zone.scrollIntoView({ block: "center" });
    const r = zone.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const at = document.elementFromPoint(x, y);
    return { x, y, hit: !!at && (zone.contains(at) || at.contains(zone)) };
  }
  // 화면에 올라간 파일 줄(이름 옆 ⊗)의 지우기 버튼을 누른다
  function clearFile(name) {
    if (!name) return { ok: false, how: "이름 없음" };
    // 파일 이름이 들어 있는 가장 작은 요소(아이콘 글자가 섞여 있어도 찾게 '포함'으로 찾는다)
    const holders = [...document.querySelectorAll("body *")].filter(el => visible(el) && (el.innerText || "").includes(name) && (el.innerText || "").length < name.length + 40);
    holders.sort((x, y) => (x.innerText || "").length - (y.innerText || "").length);
    const label = holders[0];
    if (!label) return { ok: false, how: "파일 줄을 못 찾음" };
    let row = label;
    for (let i = 0; row && i < 6; i++, row = row.parentElement) {
      if (row.getBoundingClientRect().height > 80) break;
      const cands = [...row.querySelectorAll("*")].filter(el => !el.contains(label) && !label.contains(el) && visible(el) && !/파일명\s*복사/.test(txt(el)) && (getComputedStyle(el).cursor === "pointer" || el.tagName === "BUTTON" || el.tagName === "svg" || /cancel|close|clear|highlight_off|remove|delete/i.test(`${el.className?.baseVal ?? el.className} ${txt(el)}`)));
      const btn = cands.filter(el => !cands.some(o => o !== el && el.contains(o))).pop();
      if (btn) {
        const target = btn.closest("button,[role=button]") || btn;
        for (const type of ["mousedown", "mouseup", "click"]) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        return { ok: true, how: `${target.tagName.toLowerCase()} ${String(target.className?.baseVal ?? target.className).slice(0, 30)} ${txt(target).slice(0, 15)}`.trim() };
      }
    }
    return { ok: false, how: "지우기(⊗) 버튼을 못 찾음" };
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
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || r.bottom < 0 || r.top > innerHeight) return false;
      // 부모 중 하나라도 숨김·투명이면 실제로 보이는 로딩이 아니다(쿠팡이 숨겨 둔 로딩 문구를 로딩 중으로 착각하지 않게).
      for (let n = el; n && n !== document.body; n = n.parentElement) { const st = getComputedStyle(n); if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) return false; }
      return true;
    });
  }
  // 로딩이 사라지고(1.5초 연속) 올린 파일 이름이 화면에 보일 때까지 기다린다(최대 limitMs, 이름은 10초 뒤부터 필수 아님).
  async function waitIdle(names = [], limitMs = 120000, strict = false) {
    const started = Date.now(); let calm = 0, sawBusy = false;
    while (Date.now() - started < limitMs) {
      const b = busy(); if (b) sawBusy = true;
      const body = document.body.innerText || "";
      const shown = names.every(n => body.includes(n));
      // 파일 이름이 화면에 안 나오는 칸도 있을 수 있어, 10초가 지나면 로딩만 없으면 다음으로 넘어간다.
      // 파일 이름이 이미 보이는데 로딩 문구만 20초 넘게 남아 있으면, 남은 표시로 보고 넘어간다.
      const lingering = b && shown && names.length > 0 && Date.now() - started > 20000;
      calm = (!b || lingering) && (shown || (!strict && Date.now() - started > 10000)) ? calm + 1 : 0;
      if (calm >= 3) return { ok: true, waitedSec: Math.round((Date.now() - started) / 1000), sawBusy };
      await sleep(500);
    }
    const missing = names.filter(n => !(document.body.innerText || "").includes(n));
    return { ok: false, waitedSec: Math.round(limitMs / 1000), busy: busy(), missing };
  }
  // 화면에 보이는 라디오를 이름(name)별로 묶는다
  function radioGroups() {
    const groups = new Map();
    for (const r of document.querySelectorAll('input[type="radio"]')) {
      if (!r.name || !visible(r.closest("label") || r.parentElement)) continue;
      if (!groups.has(r.name)) groups.set(r.name, []);
      groups.get(r.name).push(r);
    }
    return groups;
  }
  function groupBox(list) {
    let box = list[0].parentElement;
    for (let i = 0; box && i < 8 && txt(box).length < 12; i++) box = box.parentElement;
    for (let i = 0; box && i < 8 && !list.every(r => box.contains(r)); i++) box = box.parentElement;
    return box;
  }
  // 사용자 확정(2026-12-09): '카테고리별 공문 또는 확약서 자동 생성'의 동의 질문(KC 사전확인서, 시험성적서 이행확약서 등)은 모두 '예'.
  // 한 항목씩: '예'를 누르고 → 쿠팡이 그 문서를 다 만들(로딩이 사라질) 때까지 기다린 뒤 → 다음 항목. 이미 고른 항목은 다시 누르지 않는다.
  // 같은 항목은 최대 2번까지만 누른다(문서 생성 중에 다시 누르면 생성이 처음부터 다시 시작돼 로딩이 길어졌음).
  const yesClicks = new Map();
  async function pickAutoDocYes(lines) {
    const picked = [];
    for (const [name, list] of radioGroups()) {
      if (list.some(r => r.checked)) continue;
      const box = groupBox(list);
      if (!/자동\s*생성/.test(txt(box)) || !/동의하시겠습니까/.test(txt(box))) continue;
      const title = txt(box).split("?")[0].slice(0, 30);
      const count = yesClicks.get(name) || 0;
      if (count >= 2) { lines?.push(`'${title}' 이미 ${count}번 눌러서 더 누르지 않음`); continue; }
      if (busy()) await waitIdle([], 20000);
      const yes = list.find(r => txt(r.closest("label") || r.parentElement) === "예");
      if (!yes || !clickInput(yes)) continue;
      yesClicks.set(name, count + 1);
      const t = Date.now();
      await sleep(800);
      const idle = await waitIdle([], 15000);
      const sec = Math.round((Date.now() - t) / 1000);
      picked.push(`${title}(${count + 1}번째 클릭, 문서 생성 ${idle.ok ? `${sec}초` : "15초 넘게 로딩 중"})`);
    }
    return picked;
  }
  // 사용자 확정(2026-12-09): 04 법적 필수서류의 '해당함/해당없음' 항목(상품 개별법령, 라이선스, 귀금속 공문, 병행수입면장, 품질보증서 등)은 모두 '해당없음'.
  function pickAllNotApplicable() {
    const picked = [];
    for (const list of radioGroups().values()) {
      const labels = list.map(r => txt(r.closest("label") || r.parentElement));
      if (!labels.includes("해당함") || !labels.includes("해당없음")) continue;
      const no = list[labels.indexOf("해당없음")];
      if (no.checked) continue; // 쿠팡이 처음부터 '해당함'을 골라 둔 칸도 '해당없음'으로 바꾼다.
      if (clickInput(no)) picked.push((txt(groupBox(list)).split(/\s{2}|▶|해당함/)[0] || "").trim().slice(0, 20));
    }
    return picked;
  }
  function unansweredGroups() {
    const titles = [];
    for (const list of radioGroups().values()) {
      if (list.some(r => r.checked)) continue;
      const box = groupBox(list);
      titles.push((txt(box).split(/[?*]|\s{2}|▶/)[0] || "제목 모름").replace(/\s*(해당함|해당없음|예|아니오)\s*/g, " ").trim().slice(0, 40));
    }
    return titles;
  }
  // 견적서를 올린 뒤 쿠팡이 카테고리별 공문·서류 항목을 만들어 냈는지(직접 올릴 때 나타나는 그 항목)
  function categoryItemsShown() { return /카테고리별\s*공문|확약서\s*자동\s*생성|귀금속\s*공문/.test(document.body.innerText || ""); }
  async function waitQuoteItems(limitMs) {
    const started = Date.now();
    do { if (categoryItemsShown()) return true; if (limitMs > 1) await sleep(1000); } while (Date.now() - started < limitMs);
    return categoryItemsShown();
  }
  // 견적서 칸에 change 이벤트를 한 번 더 보내 쿠팡의 견적서 분석을 다시 시도하게 한다.
  function refireQuote(index) {
    const el = document.querySelectorAll('input[type="file"]')[index];
    if (!el?.files?.length) return false;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  function clickInput(el) { if (el && !el.checked) el.click(); return !!el && el.checked; }
  function radioByLabel(group, label) {
    return [...document.querySelectorAll(`input[type="radio"]`)].find(r => (!group || r.name === group) && txt(r.closest("label") || r.parentElement) === label);
  }
  const visible = el => { if (!el) return false; const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
  // 글자 사이 띄어쓰기·줄바꿈은 무시하고 찾는다. 보이는 버튼을 먼저, 없으면 화면 밖에 있는 것도.
  const findButton = label => {
    const want = label.replace(/\s+/g, "");
    const all = [...document.querySelectorAll("button, a, [role=button], [class*='btn' i]")].filter(b => (b.innerText || b.textContent || "").replace(/\s+/g, "") === want);
    // 진짜 <button>을 먼저(바깥 감싸는 칸을 버튼으로 착각하지 않게)
    all.sort((a, b) => (b.tagName === "BUTTON") - (a.tagName === "BUTTON"));
    return all.find(visible) || all[0] || null;
  };
  // 버튼이 정말 눌릴 수 있는 상태인지(속성·클래스·투명도까지) 확인한다. 쿠팡은 disabled 속성 없이 흐린 모양으로만 막아 두기도 한다.
  function buttonState(btn) {
    if (!btn) return { ready: false, info: "버튼 없음" };
    const st = getComputedStyle(btn);
    const blocked = btn.disabled || btn.getAttribute("aria-disabled") === "true" || /disabled|inactive/i.test(String(btn.className)) || st.pointerEvents === "none" || Number(st.opacity) < 0.75;
    return { ready: !blocked, info: `disabled=${btn.disabled}, class=${String(btn.className).slice(0, 80)}, 투명도=${st.opacity}` };
  }
  function centerOf(el) { el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
  const popupNodes = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [class*="modal" i], [class*="dialog" i], [class*="popup" i], [class*="alert" i]')].filter(el => visible(el) && txt(el).length > 1);
  let popupsBefore = new Set(), targetBtn = null, targetHit = false;
  // 체크·선택까지 하고, 누를 위치만 돌려준다(누르기는 확장이 '진짜 마우스 클릭'으로 한다).
  async function prepare(lines = []) {
    const idle = await waitIdle([], 120000);
    if (!idle.ok) return { ok: false, error: "쿠팡 '잠시만 기다려주세요' 로딩이 2분 넘게 안 끝남(체크 단계 전)", lines };
    // 04 법적 필수서류(맨 위 '상품 개별법령' 한 줄): 해당없음
    const legalN = document.getElementById("undefined-N");
    lines.push(clickInput(legalN) ? "법적 필수서류: 해당없음 선택" : "법적 필수서류 '해당없음'을 못 찾음");
    // 로켓설치상품: 아니오
    const rocketN = document.getElementById("rocket-install-select-N");
    lines.push(clickInput(rocketN) ? "로켓설치상품: 아니오 선택" : "로켓설치상품 '아니오'를 못 찾음");
    await sleep(800);
    // 견적서 카테고리에 따라 생긴 항목 중 '자동 생성 동의' 질문만 사용자가 정한 대로 '예'. 서류 해당함/해당없음(라이선스, 귀금속 공문 등)은 임의로 고르지 않는다.
    // 그래도 안 고른 필수 항목이 있으면 '파일 검증하기'가 켜지지 않으므로, 목록을 알려 주고 사용자가 고른 뒤 직접 누르게 한다.
    const noPicked = pickAllNotApplicable();
    if (noPicked.length) lines.push(`법적 필수서류 '해당없음' ${noPicked.length}곳: ${noPicked.join(" / ")}`);
    const yesPicked = await pickAutoDocYes(lines);
    lines.push(yesPicked.length ? `공문·확약서 자동 생성 동의 '예' ${yesPicked.length}곳: ${yesPicked.join(" / ")}` : "공문·확약서 자동 생성 동의 질문 없음(또는 이미 선택됨)");
    ["msrpAgreement", "labelContactAgreement"].forEach(id => clickInput(document.getElementById(id)));
    await sleep(1500);
    // 버튼이 켜졌으면 남은 선택 항목은 필수가 아닌 것이므로 그대로 진행, 안 켜졌고 안 고른 항목이 있으면 사용자에게 넘긴다.
    let early = false;
    for (let i = 0; i < 10 && !early; i++) { early = buttonState(findButton("파일 검증하기")).ready; if (!early) await sleep(1000); }
    const open = early ? [] : unansweredGroups();
    if (open.length) {
      lines.push(`직접 골라야 할 항목 ${open.length}개: ${open.join(" / ")}`);
      return { ok: false, needsUser: true, error: `쿠팡 화면 아래쪽 공문·서류 항목 ${open.length}개를 직접 고른 뒤 '파일 검증하기'를 눌러 주세요`, lines };
    }
    await waitIdle([], 60000);
    // 동의 체크(누르기 직전에 다시 확인: 쿠팡이 화면을 다시 그리며 풀리는 경우가 있었음)
    const agree = () => ["msrpAgreement", "labelContactAgreement"].map(id => [id, document.getElementById(id)]);
    for (let round = 0; round < 3; round++) { agree().forEach(([, el]) => clickInput(el)); await sleep(700); }
    const notChecked = agree().filter(([, el]) => !el?.checked).map(([id]) => id);
    lines.push(notChecked.length ? `동의 체크가 안 됨: ${notChecked.join(", ")}` : "동의 체크 2곳 확인");
    if (notChecked.length) return { ok: false, error: "동의 체크박스가 체크되지 않음", lines };
    // 파일 검증하기 버튼이 정말 켜질 때까지(최대 90초)
    let btn = null, state = null;
    for (let i = 0; i < 90; i++) {
      btn = findButton("파일 검증하기"); state = buttonState(btn); if (state.ready) break;
      // 쿠팡이 분석을 마치며 화면을 다시 그리면 동의 체크가 풀릴 수 있어, 기다리는 동안 계속 다시 체크한다.
      // 단, 쿠팡이 문서를 만드는 중(로딩 중)에는 아무것도 건드리지 않는다.
      if (i % 5 === 4 && !busy()) {
        const off = agree().filter(([, el]) => el && !el.checked).map(([id]) => id);
        if (off.length) { lines.push(`기다리는 중 동의 체크 풀림 → 다시 체크: ${off.join(", ")}`); agree().forEach(([, el]) => clickInput(el)); }
        const again = await pickAutoDocYes(lines);
        if (again.length) lines.push(`기다리는 중 '예'가 풀려 다시 누름: ${again.join(" / ")}`);
      }
      await sleep(1000);
    }
    if (agree().some(([, el]) => !el?.checked)) { agree().forEach(([, el]) => clickInput(el)); await sleep(1000); state = buttonState(findButton("파일 검증하기")); }
    lines.push(`'파일 검증하기' 상태: ${state.ready ? "켜짐" : "꺼짐"} (${state.info})`);
    if (!state.ready) return { ok: false, error: "'파일 검증하기' 버튼이 켜지지 않음(업로드·동의 상태를 화면에서 확인해 주세요)", lines };
    // 1.4.16: 확장이 직접 누른다(사용자 결정 2026-12-09). 누르는 위치만 돌려주고, 누르기는 확장이 진짜 마우스 클릭으로 한다.
    popupsBefore = new Set(popupNodes());
    targetBtn = btn; targetHit = false;
    btn.addEventListener("click", () => { targetHit = true; }, { capture: true, once: true });
    showGuide("자동 입력이 끝나 '파일 검증하기'를 누릅니다. 화면을 건드리지 말아 주세요.");
    return { ok: true, lines, point: centerOf(btn) };
  }
  // 누른 뒤 새로 뜬 쿠팡 안내창을 읽는다. '검증' 확인을 묻는 창이면 '확인' 버튼 위치도 돌려준다.
  function afterClick() {
    // 마우스 클릭이 버튼에 안 닿았으면(화면 확대 배율 등) 스크립트 클릭으로 한 번 더 누른다.
    let fallback = false;
    if (targetBtn && !targetHit) { targetBtn.click(); fallback = true; targetHit = true; }
    const fresh = popupNodes().filter(el => !popupsBefore.has(el) && ![...popupsBefore].some(p => p.contains(el)));
    const top = fresh.filter(el => !fresh.some(o => o !== el && o.contains(el)));
    const texts = top.map(el => txt(el).slice(0, 200));
    let confirm = null;
    for (const el of top) {
      if (!/검증/.test(txt(el)) || /삭제|취소하시/.test(txt(el))) continue;
      const b = [...el.querySelectorAll("button")].filter(visible).find(x => /^(확인|예|검증하기|검증 요청)$/.test(txt(x)));
      if (b) { confirm = { point: centerOf(b), label: txt(b) }; break; }
    }
    return { texts, confirm, busy: busy(), fallback };
  }
  // '검증 진행상태' 목록을 열어(새로고침 포함) 방금 올린 견적서가 새로 들어왔는지 확인한다.
  async function verify(quoteName, sinceMs) {
    const esc = quoteName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`${esc}\\s*(\\d{4}-\\d{2}-\\d{2})\\s*(\\d{2}:\\d{2}:\\d{2})([^\\n]*\\n?[^\\n]*)`, "g");
    const lines = [];
    for (let i = 0; i < 8; i++) {
      if (i === 0) {
        // 검증 클릭 직후 쿠팡 안내창이 버튼을 가리고 있을 수 있어 최대 15초 찾아본다.
        let open = null;
        for (let k = 0; k < 15 && !open; k++) { open = findButton("검증 진행상태 확인하기"); if (!open) await sleep(1000); }
        if (!open) return { found: false, lines: ["'검증 진행상태 확인하기' 버튼을 못 찾음", `화면 버튼들: ${[...document.querySelectorAll("button")].map(b => txt(b)).filter(Boolean).slice(-12).join(" | ")}`] };
        open.scrollIntoView({ block: "center" }); open.click();
      }
      else { const r = findButton("새로고침"); if (r) r.click(); }
      await sleep(i === 0 ? 3000 : 5000);
      const body = document.body.innerText || "";
      for (const m of body.matchAll(re)) {
        const t = new Date(`${m[1]}T${m[2]}`).getTime();
        if (t >= sinceMs - 180000) return { found: true, row: `${quoteName} ${m[1]} ${m[2]} ${txt({ innerText: m[3] })}`.trim(), lines };
      }
    }
    lines.push("목록을 40초 동안 새로고침해도 방금 올린 견적서가 안 보임");
    return { found: false, lines };
  }
  // 1.4.13: 확장 전용 임시 칸 → 메모리 복사본 → 쿠팡 칸. 경로로 연결된 파일은 제출 때 크롬이 못 읽는 경우가 있었다(ERR_FILE_NOT_FOUND).
  let lastCopy = null;
  function makeScratch() {
    document.getElementById("noidb-scratch-file")?.remove();
    const el = document.createElement("input");
    el.type = "file"; el.multiple = true; el.id = "noidb-scratch-file"; el.style.display = "none";
    document.documentElement.appendChild(el);
    return { ok: true };
  }
  async function copyFiles(index) {
    const scratch = document.getElementById("noidb-scratch-file");
    const target = document.querySelectorAll('input[type="file"]')[index];
    if (!scratch?.files?.length) return { ok: false, error: "임시 칸에 파일이 없음" };
    if (!target) return { ok: false, error: "쿠팡 업로드 칸을 못 찾음" };
    const dt = new DataTransfer(); let bytes = 0;
    for (const f of scratch.files) {
      const buf = await f.arrayBuffer();
      bytes += buf.byteLength;
      dt.items.add(new File([buf], f.name, { type: f.type || "application/octet-stream", lastModified: Date.now() }));
    }
    scratch.remove();
    lastCopy = dt;
    const total = dt.files.length;
    target.files = dt.files;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, count: total, kb: Math.round(bytes / 1024), multiple: target.multiple, accepted: target.files.length };
  }
  // 1.4.17: 칸을 비운 뒤 같은 메모리 복사본을 칸에 다시 넣는다(쿠팡이 첫 견적서를 무시해도 지우고 다시 넣으면 받아들였음).
  function putCopy(index) {
    const target = document.querySelectorAll('input[type="file"]')[index];
    if (!lastCopy) return { ok: false, error: "복사본 없음" };
    if (!target) return { ok: false, error: "쿠팡 업로드 칸을 못 찾음" };
    target.files = lastCopy.files;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }
  function dropCopy(index) {
    if (!lastCopy) return { ok: false, error: "복사본 없음" };
    const p = dropzonePoint(index);
    const zone = p && document.elementFromPoint(p.x, p.y);
    if (!zone) return { ok: false, error: "끌어놓기 영역 못 찾음" };
    for (const type of ["dragenter", "dragover", "drop"]) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: lastCopy }));
    return { ok: true };
  }
  // 견적서 자동 넣기가 실패했을 때 칸을 비운다: ⊗ 버튼(파일 줄 옆 글자 없는 버튼) → 그래도 남으면 칸의 파일을 빈 목록으로.
  function clearQuoteSlot(index, name) {
    const input = document.querySelectorAll('input[type="file"]')[index];
    let how = "";
    const first = clearFile(name);
    if (first.ok) how = `⊗ 누름(${first.how})`;
    else if (input) {
      let sec = input.parentElement;
      for (let i = 0; sec && i < 14 && !KEYS.quote.test(txt(sec)); i++) sec = sec.parentElement;
      const btn = sec && [...sec.querySelectorAll("button")].find(b => visible(b) && !txt(b) && !b.contains(input));
      if (btn) { btn.click(); how = "칸 옆 지우기 버튼 누름"; }
    }
    if (input && (!how || (document.body.innerText || "").includes(name))) {
      input.files = new DataTransfer().files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      how = `${how ? `${how} + ` : ""}칸 파일 비움`;
    }
    return { ok: true, how: how || "지울 것 없음" };
  }
  // 쿠팡 화면 위쪽에 사용자가 할 일을 크게 띄운다(빈 글이면 지운다).
  function showGuide(text) {
    let box = document.getElementById("noidb-reg-guide");
    if (!text) { box?.remove(); return; }
    if (!box) {
      box = document.createElement("div");
      box.id = "noidb-reg-guide";
      box.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:720px;padding:14px 18px;border-radius:8px;background:#252525;color:#fff;font-size:15px;line-height:1.5;white-space:pre-line;box-shadow:0 4px 16px rgba(0,0,0,.3)";
      document.body.appendChild(box);
    }
    box.textContent = `NOID-B 자동 입력: ${text}`;
  }
  // 체크 단계는 화면 쪽에서 혼자 진행하고, 확장은 진행 상황만 묻는다(오래 기다리는 한 번의 대화는 크롬이 끊었음).
  let prepJob = null;
  // 1.4.18: 화면 쪽 오류가 나도 '응답 없음' 대신 오류 내용을 돌려준다.
  const safe = fn => { try { return fn(); } catch (e) { return { ok: false, error: `화면 오류: ${String(e?.message || e).slice(0, 80)}`, how: `화면 오류: ${String(e?.message || e).slice(0, 80)}` }; } };
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "NOIDB_REG_CLEAR_QUOTE_SLOT") { sendResponse(safe(() => clearQuoteSlot(Number(message.index), String(message.name || "")))); return false; }
    if (message?.type === "NOIDB_REG_SCRATCH") { sendResponse(makeScratch()); return false; }
    if (message?.type === "NOIDB_REG_COPY_FILES") { copyFiles(Number(message.index)).then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_REG_PUT_COPY") { sendResponse(safe(() => putCopy(Number(message.index)))); return false; }
    if (message?.type === "NOIDB_REG_DROP_COPY") { sendResponse(safe(() => dropCopy(Number(message.index)))); return false; }
    if (message?.type === "NOIDB_REG_GUIDE") { showGuide(String(message.text || "")); sendResponse({ ok: true }); return false; }
    if (message?.type === "NOIDB_REG_PREPARE_START") {
      if (!prepJob || prepJob.done) {
        const job = { done: false, lines: [], result: null };
        prepJob = job;
        prepare(job.lines).then(r => { job.result = r; }).catch(e => { job.result = { ok: false, error: String(e?.message || e), lines: job.lines }; }).finally(() => { job.done = true; });
      }
      sendResponse({ started: true }); return false;
    }
    if (message?.type === "NOIDB_REG_PREPARE_STATUS") { sendResponse(prepJob ? { done: prepJob.done, result: prepJob.result, lines: prepJob.lines.slice(-3) } : { done: true, result: null }); return false; }
    if (message?.type === "NOIDB_REG_MAP") { sendResponse(map()); return false; }
    if (message?.type === "NOIDB_REG_WAIT_IDLE") { waitIdle(Array.isArray(message.names) ? message.names : [], Number(message.limitMs) || 120000, message.strict === true).then(sendResponse); return true; }
    if (message?.type === "NOIDB_REG_QUOTE_ITEMS") { waitQuoteItems(Number(message.limitMs) || 40000).then(shown => sendResponse({ shown })); return true; }
    if (message?.type === "NOIDB_REG_REFIRE_QUOTE") { sendResponse({ ok: refireQuote(Number(message.index)) }); return false; }
    if (message?.type === "NOIDB_REG_ERRORS") {
      // 화면의 빨간 글씨 안내(오류 문구)를 모은다
      const red = [...document.querySelectorAll("body *")].filter(el => el.children.length === 0 && visible(el) && txt(el).length > 3 && txt(el).length < 120 && (() => { const m = getComputedStyle(el).color.match(/\d+/g) || []; return +m[0] > 180 && +m[1] < 90 && +m[2] < 90; })()).map(el => txt(el));
      sendResponse({ texts: [...new Set(red)].filter(t => !/위 내용에 동의하지 않는 경우/.test(t)).slice(0, 6) }); return false;
    }
    if (message?.type === "NOIDB_REG_BUTTON_POINT") { const b = findButton("파일 검증하기"); const st = buttonState(b); sendResponse({ ready: st.ready, point: b && st.ready ? centerOf(b) : null }); return false; }
    if (message?.type === "NOIDB_REG_CLEAR_QUOTE") { sendResponse(clearFile(String(message.name || ""))); return false; }
    if (message?.type === "NOIDB_REG_DROPZONE") { const p = dropzonePoint(Number(message.index)); sendResponse({ point: p && { x: p.x, y: p.y }, hit: !!p?.hit }); return false; }
    if (message?.type === "NOIDB_REG_MARK") { sendResponse({ now: performance.now() }); return false; }
    if (message?.type === "NOIDB_REG_NET") {
      // 진단: 견적서를 올린 뒤 쿠팡 페이지가 서버에 보낸 요청 주소(경로만, 최근 6개)
      const since = Number(message.since) || 0;
      const paths = performance.getEntriesByType("resource").filter(e => e.startTime >= since && /xmlhttprequest|fetch/.test(e.initiatorType)).map(e => { try { return new URL(e.name).pathname.slice(0, 60); } catch { return "?"; } });
      sendResponse({ paths: [...new Set(paths)].slice(-6) }); return false;
    }
    if (message?.type === "NOIDB_REG_PREPARE") { prepare().then(sendResponse).catch(e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_REG_AFTER_CLICK") { sendResponse(afterClick()); return false; }
    if (message?.type === "NOIDB_REG_VERIFY") { verify(String(message.quoteName || ""), Number(message.since) || Date.now()).then(sendResponse).catch(e => sendResponse({ found: false, lines: [String(e?.message || e)] })); return true; }
    return false;
  });
})();
