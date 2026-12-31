// 쿠팡 서플라이허브 '영구적 생산 중단에 의한 발주 중단 요청' 자동 접수(2026-12-30 사용자 요청).
// 흐름: 사유 '리뉴얼 상품 없음(nro)' → 계속하기 → 일괄 업로드 창에 공문 PDF·엑셀 넣기 → (첫 접수만 확인) 요청 등록 → 요청 목록에서 접수 확인.
// 화면이 예상과 다르면 접수하지 않고 멈춘다. 같은 SKU 묶음은 한 번만 접수한다.
(() => {
  "use strict";
  const KEY = "noidbDiscontinue";
  const RESULT_KEY = "noidbDiscontinueResult";
  const DONE_KEY = "noidbDiscontinueSubmitted";
  const AUTO_KEY = "noidbDiscontinueAuto";
  const LIST_URL = "/plan/ticket/issueManagement";
  const REASON = "리뉴얼 상품 없음";
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const load = async () => (await chrome.storage.local.get(KEY))[KEY];
  const save = value => chrome.storage.local.set({ [KEY]: value });
  const report = (status, message) => chrome.storage.local.set({ [RESULT_KEY]: { status, message, at: Date.now() } });
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const textOf = el => (el.textContent || "").replace(/\s+/g, " ").trim();

  function panel(text, color = "#3f574b", buttons = []) {
    let box = document.getElementById("noidb-discontinue-panel");
    if (!box) {
      box = document.createElement("div");
      box.id = "noidb-discontinue-panel";
      box.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:2147483647;width:360px;padding:16px;border-radius:10px;background:#fff;box-shadow:0 4px 24px rgba(0,0,0,.25);font:14px/1.6 sans-serif;white-space:pre-line;color:#252525";
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.style.border = `2px solid ${color}`;
    if (buttons.length) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:8px;margin-top:12px;white-space:normal";
      for (const { label, primary, onClick } of buttons) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText = `flex:1;padding:12px;border-radius:8px;border:0;font:700 15px sans-serif;cursor:pointer;background:${primary ? "#3f574b" : "#e8e4de"};color:${primary ? "#fff" : "#252525"}`;
        b.addEventListener("click", onClick);
        row.appendChild(b);
      }
      box.appendChild(row);
    }
    return box;
  }
  async function waitFor(find, ms = 15000) {
    for (let end = Date.now() + ms; Date.now() < end; await sleep(300)) { const el = find(); if (el) return el; }
    return null;
  }
  const buttonByText = (re, root = document) => [...root.querySelectorAll("button, a, [role=button]")].find(el => visible(el) && re.test(textOf(el)));
  function click(el) {
    for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }
  const fail = async (message, job) => {
    if (job) await save({ ...job, status: "failed" });
    await report("failed", message);
    panel(`NOID-B: ${message}\n접수하지 않았습니다.`, "#c0392b");
  };
  const toFile = (name, base64, type) => new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], name, { type });

  // 사유 칸은 react-select(기본값 '리뉴얼 상품 있음(renewal)'). 칸을 눌러 열고 '리뉴얼 상품 없음(nro)' 항목을 누른다(2026-12-30 실화면 확인).
  async function selectReason() {
    const box = await waitFor(() => document.querySelector(".customized_select"), 10000);
    if (!box) return false;
    const chosen = () => { const v = box.querySelector("[class*=singleValue]"); const t = textOf(v || box); return t.includes("(nro)") && !t.includes("(renewal)"); };
    if (chosen()) return true;
    for (let attempt = 0; attempt < 4; attempt++) {
      // 홀수 번째는 화살표 키로 연다. 탭이 뒤에 있거나 창에 포커스가 없으면 마우스 방식은 목록이 안 열린다(2026-12-31 실패).
      if (attempt % 2 === 0) box.querySelector("[class*=-control]")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      else box.querySelector("input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
      const option = await waitFor(() => [...document.querySelectorAll("[class*=-option]")].find(el => textOf(el).startsWith(REASON)), 3000);
      if (option) { option.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); await sleep(600); if (chosen()) return true; }
    }
    // 그래도 안 되면 멈추지 않고, 사용자가 사유만 고르면 나머지를 이어서 한다.
    panel(`NOID-B: '사유' 칸에서 '${REASON}(nro)'만 직접 골라 주세요.\n고르면 나머지는 자동으로 이어집니다.`, "#8a6d3b");
    return Boolean(await waitFor(chosen, 180000));
  }

  async function fill(job) {
    panel(`NOID-B ${chrome.runtime.getManifest().version}: 쿠팡 단종신청 화면을 준비하는 중…`);
    if (!(await selectReason())) return fail("사유 코드 '리뉴얼 상품 없음'을 고르지 못했어요.", job);
    const next = await waitFor(() => buttonByText(/^계속하기$/), 8000);
    if (!next) return fail("'계속하기' 버튼을 찾지 못했어요.", job);
    click(next);
    const bulk = await waitFor(() => buttonByText(/^일괄\s*업로드$/), 15000);
    if (!bulk) return fail("'일괄 업로드' 버튼을 찾지 못했어요.", job);
    click(bulk);
    // 일괄 업로드 창: 생산중단공문(첨부파일) + 일괄 업로드(엑셀) + 요청 등록.
    const modal = await waitFor(() => {
      const heads = [...document.querySelectorAll("div")].filter(el => visible(el) && textOf(el).includes("생산중단공문") && textOf(el).includes("엑셀 업로드") && el.querySelector("button"));
      const inner = heads.sort((a, b) => textOf(a).length - textOf(b).length)[0];
      return inner ? (inner.closest("[role=dialog], .modal") || inner) : null;
    }, 10000);
    if (!modal) return fail("일괄 업로드 창을 찾지 못했어요.", job);
    const put = (selector, fileName, base64, mime) => new Promise(resolve => {
      const id = `${Date.now()}${Math.random()}`;
      const onMessage = event => { if (event.source === window && event.data?.type === "NOIDB_DISC_PUTFILE_ACK" && event.data.id === id) { window.clearTimeout(timer); window.removeEventListener("message", onMessage); resolve(event.data); } };
      const timer = window.setTimeout(() => { window.removeEventListener("message", onMessage); resolve({ ok: false, error: "화면 도우미 응답 없음" }); }, 8000);
      window.addEventListener("message", onMessage);
      window.postMessage({ type: "NOIDB_DISC_PUTFILE", id, selector, fileName, base64, mime }, window.location.origin);
    });
    // 공문: '첨부파일 클릭' → 파일 업로드 창(PDF 칸 생김) → 파일 넣기 → '완료'(2026-12-30 실화면 확인).
    const attach = [...modal.querySelectorAll("button")].find(b => visible(b) && /첨부파일\s*클릭/.test(textOf(b)));
    if (!attach) return fail("'첨부파일 클릭' 버튼을 찾지 못했어요.", job);
    click(attach);
    const pdfInput = await waitFor(() => document.querySelector("input[type=file][accept*='pdf' i]"), 8000);
    if (!pdfInput) return fail("공문 파일 칸을 찾지 못했어요.", job);
    const pdfPut = await put("input[type=file][accept*='pdf' i]", job.pdfFileName, job.pdfBase64, "application/pdf");
    if (!pdfPut.ok) return fail(`공문 파일을 넣지 못했어요. ${pdfPut.error || ""}`, job);
    const doneButton = await waitFor(() => [...document.querySelectorAll("button")].find(b => visible(b) && textOf(b) === "완료"), 8000);
    if (!doneButton) return fail("공문 업로드 창의 '완료' 버튼을 찾지 못했어요.", job);
    await sleep(800);
    click(doneButton);
    await waitFor(() => ![...document.querySelectorAll("button")].some(b => visible(b) && textOf(b) === "완료"), 5000);
    if (!(await waitFor(() => textOf(modal).includes(job.pdfFileName), 5000))) return fail("공문 파일 이름이 창에 나타나지 않았어요.", job);
    // 엑셀: 창 안 file 칸(id=bulk_report).
    const xlsInput = modal.querySelector("input[type=file]#bulk_report") || document.querySelector("input[type=file]#bulk_report");
    if (!xlsInput) return fail("엑셀 파일 칸을 찾지 못했어요.", job);
    const xlsPut = await put("input[type=file]#bulk_report", job.xlsxFileName, job.xlsxBase64, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    if (!xlsPut.ok) return fail(`엑셀 파일을 넣지 못했어요. ${xlsPut.error || ""}`, job);
    await sleep(1500);
    const submit = [...modal.querySelectorAll("button")].find(b => visible(b) && /^요청\s*등록$/.test(textOf(b)));
    if (!submit) return fail("창 안의 '요청 등록' 버튼을 찾지 못했어요.", job);
    const summary = `SKU ${job.count}건\n공문: ${job.pdfFileName}\n엑셀: ${job.xlsxFileName}`;
    const go = async () => {
      const current = await load();
      if (!current || current.status !== "ready" || current.jobId !== job.jobId) return panel("NOID-B: 다른 곳에서 처리 중이라 접수하지 않았습니다.", "#c0392b");
      const signature = [...job.skuIds].sort().join(",");
      const done = (await chrome.storage.local.get(DONE_KEY))[DONE_KEY] || [];
      if (done.some(entry => entry.signature === signature && Date.now() - entry.at < 20 * 3600 * 1000)) return fail("같은 SKU 묶음을 이미 접수한 기록이 있어요. 쿠팡 '요청 목록'을 먼저 확인해 주세요.", job);
      // 누르기 전에 기록해 두 번 접수를 막는다.
      await chrome.storage.local.set({ [DONE_KEY]: [...done, { signature, at: Date.now() }].slice(-100) });
      const submittedAt = Date.now();
      await save({ ...current, status: "submitted", submittedAt });
      panel(`NOID-B: 쿠팡에 접수합니다…\n${summary}`);
      click(submit);
      // 쿠팡은 접수에 성공하면 'Upload successfully!' 알림을 띄우고 요청 목록 화면(이력 창)으로 스스로 넘어간다(2026-12-30 실화면).
      // 실패일 때만 오류 알림이 뜬다. 알림 글자에 successfully가 들어 있으면 성공이다.
      for (let end = Date.now() + 90000; Date.now() < end; await sleep(500)) {
        if (location.pathname === LIST_URL) return; // 넘어간 새 화면에서 이어서 확인한다(run → check)
        const toast = [...document.querySelectorAll("[role=alert], [class*=toast], [class*=Toast], [class*=notif]")].filter(visible).map(textOf).filter(Boolean).join(" / ");
        if (/success/i.test(toast)) { await sleep(3000); window.location.assign(LIST_URL); return; }
        if (/fail|error|실패|오류|올바르지/i.test(toast)) { await report("failed", `쿠팡 화면에 오류가 떴어요: ${toast.slice(0, 120)}`); return panel(`NOID-B: 쿠팡 화면 오류: ${toast.slice(0, 160)}\n요청 목록을 확인해 주세요.`, "#c0392b"); }
      }
      await report("failed", "접수 결과를 90초 안에 확인하지 못했어요. 쿠팡 '요청 목록'을 직접 확인해 주세요. 다시 접수하지 마세요.");
      return panel("NOID-B: 접수 결과를 확인하지 못했어요. 요청 목록을 확인하세요. 다시 접수하지 마세요.", "#c0392b");
    };
    if ((await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] !== false) return go(); // 2026-12-30 첫 접수 성공 확인됨 → 이제 확인 없이 접수
    panel(`NOID-B: 쿠팡 입력을 마쳤어요. 이대로 접수할까요?\n${summary}\n(첫 접수만 확인합니다. 잘 되면 다음부터는 묻지 않아요.)`, "#3f574b", [
      { label: "접수하기", primary: true, onClick: () => { void go(); } },
      { label: "취소", onClick: async () => { await save({ ...job, status: "cancelled" }); await report("cancelled", "접수를 취소했습니다."); panel("NOID-B: 취소했어요. 접수하지 않았습니다.", "#8a6d3b"); } },
    ]);
  }

  // 접수 확인: 요청 목록 화면의 '이력' 창(티켓 등록 업로드 내역)에서 방금 올린 줄의 성공·실패 건수를 읽는다.
  async function check(job) {
    const since = job.submittedAt - 90 * 1000;
    panel("NOID-B: 쿠팡에서 접수 결과를 확인하는 중…");
    const stamp = t => { const m = t.match(/(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0; };
    const historyRow = () => [...document.querySelectorAll("tr")].find(tr => { const t = textOf(tr); return /Report Ticket Upload/.test(t) && stamp(t) >= since; });
    let opened = false;
    for (let end = Date.now() + 120000; Date.now() < end; await sleep(1500)) {
      let row = historyRow();
      if (!row && !opened) { // 이력 창이 자동으로 안 열렸으면 '이력' 버튼을 눌러 연다
        const history = buttonByText(/^이력$/);
        if (history) { click(history); opened = true; }
      }
      row = row || historyRow();
      if (!row) continue;
      const t = textOf(row);
      if (!t.includes("완료")) continue; // 처리 중이면 더 기다린다
      const num = re => Number((t.match(re) || [])[1] || 0);
      const total = num(/전체:\s*(\d+)/), ok = num(/성공:\s*(\d+)/), bad = num(/실패:\s*(\d+)/);
      if (ok >= 1 && bad === 0) {
        const note = `쿠팡 접수 완료: SKU ${total}건 중 성공 ${ok}건.`;
        await save({ ...job, status: "done", xlsxBase64: "", pdfBase64: "" });
        await report("done", note);
        panel(`NOID-B: ${note}\n사이트 단종 목록은 자동으로 비워집니다.\n5초 뒤 이 창을 닫습니다.`);
        await sleep(5000);
        window.close(); // 2026-12-31 사용자 요청: 접수 성공하면 쿠팡 창 닫기(실패하면 그대로 둠)
        return;
      }
      const note = `쿠팡 접수 결과: 전체 ${total}건, 성공 ${ok}건, 실패 ${bad}건. 실패한 SKU는 쿠팡 이력의 결과 파일에서 확인해 주세요.`;
      await save({ ...job, status: "failed" });
      await report("failed", note);
      return panel(`NOID-B: ${note}`, "#c0392b");
    }
    await report("failed", "2분 안에 접수 결과를 확인하지 못했어요. 쿠팡 '요청 목록'의 이력을 직접 확인해 주세요. 다시 접수하지 마세요.");
    panel("NOID-B: 접수 결과를 확인하지 못했어요. 이력을 확인하세요. 다시 접수하지 마세요.", "#c0392b");
  }

  async function run() {
    if (location.pathname === LIST_URL) {
      const job = await load();
      if (job?.status === "submitted" && Date.now() - job.submittedAt < 15 * 60 * 1000) return check(job);
      return;
    }
    if (!location.pathname.includes("/reportIssue/OBSOLETE_V2")) return;
    // 파일은 사이트가 만든 뒤에 넘어온다. 최대 3분 기다린다.
    const opened = performance.timeOrigin - 5000; // 이 탭을 연 뒤에 사이트가 넘긴 파일만 쓴다(옛 파일 방지)
    let job = null;
    for (let end = Date.now() + 180000; Date.now() < end && !job; await sleep(1000)) {
      const j = await load();
      if (j && j.status === "ready" && j.createdAt >= opened) job = j;
    }
    if (!job) return; // 사람이 직접 연 화면이면 아무것도 하지 않는다
    return fill(job);
  }
  void run();
})();
