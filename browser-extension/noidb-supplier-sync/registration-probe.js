// 쿠팡 서플라이허브 '대량 상품 등록'(/qvt/registration) 화면 구조를 읽기만 하는 진단 도구.
// 아무것도 올리거나 누르거나 바꾸지 않는다. 오른쪽 아래 버튼을 누르면 화면 정보를 글로 보여 주고 복사한다.
(() => {
  "use strict";
  if (window.top !== window || document.getElementById("noidb-reg-probe-btn")) return;

  const clean = s => (s || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const attrs = el => {
    const out = {};
    for (const a of el.attributes) if (a.name !== "value" || el.type !== "password") out[a.name] = clean(a.value);
    return out;
  };
  // 가까운 윗쪽 칸의 글자(번호·제목)를 찾아 어느 칸인지 알려 준다.
  function context(el) {
    let node = el, hops = 0;
    while (node && node !== document.body && hops < 8) {
      node = node.parentElement; hops += 1;
      const text = clean(node && node.innerText);
      if (text && text.length < 400) return { hops, text };
    }
    return { hops, text: clean(node && node.innerText).slice(0, 150) };
  }
  function labelOf(el) {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return clean(l.innerText); }
    const wrap = el.closest("label"); if (wrap) return clean(wrap.innerText);
    return clean(el.getAttribute("aria-label") || (el.parentElement && el.parentElement.innerText));
  }
  function collect() {
    const data = { url: location.href, time: new Date().toISOString(), fileInputs: [], radios: [], checkboxes: [], buttons: [], dropzones: [], sections: [] };
    document.querySelectorAll('input[type="file"]').forEach((el, i) => {
      data.fileInputs.push({ index: i, attrs: attrs(el), visible: visible(el), disabled: el.disabled, nearText: context(el) });
    });
    document.querySelectorAll('input[type="radio"]').forEach((el, i) => {
      data.radios.push({ index: i, name: el.name, label: labelOf(el), checked: el.checked, visible: visible(el), attrs: attrs(el), nearText: context(el) });
    });
    document.querySelectorAll('input[type="checkbox"]').forEach((el, i) => {
      data.checkboxes.push({ index: i, label: labelOf(el), checked: el.checked, visible: visible(el), attrs: attrs(el), nearText: context(el) });
    });
    document.querySelectorAll('button, [role="button"], a.btn, input[type="button"], input[type="submit"]').forEach((el, i) => {
      if (!visible(el)) return;
      data.buttons.push({ index: i, tag: el.tagName, text: clean(el.innerText || el.value), disabled: el.disabled || el.getAttribute("aria-disabled") === "true", attrs: attrs(el) });
    });
    document.querySelectorAll("div, section, label, span").forEach(el => {
      if (el.children.length > 6) return;
      const t = clean(el.innerText);
      if (t.includes("파일을 여기에 옮기거나") && t.length < 60 && visible(el)) {
        data.dropzones.push({ tag: el.tagName, cls: clean(el.className), text: t, hasFileInputInside: !!el.querySelector('input[type="file"]'), hasFileInputInParent: !!(el.parentElement && el.parentElement.querySelector('input[type="file"]')) });
      }
    });
    document.querySelectorAll("h1, h2, h3, h4, strong, b").forEach(el => {
      const t = clean(el.innerText);
      if (t && t.length < 60 && visible(el)) data.sections.push(t);
    });
    return data;
  }

  function show(text) {
    let box = document.getElementById("noidb-reg-probe-box");
    if (!box) {
      box = document.createElement("div");
      box.id = "noidb-reg-probe-box";
      box.style.cssText = "position:fixed;right:16px;bottom:64px;width:560px;max-width:90vw;z-index:2147483647;background:#fff;border:2px solid #7a5c3e;border-radius:8px;padding:10px;box-shadow:0 4px 16px rgba(0,0,0,.3);font:13px sans-serif";
      box.innerHTML = '<div id="noidb-reg-probe-msg" style="margin-bottom:6px;font-weight:700"></div><textarea id="noidb-reg-probe-ta" style="width:100%;height:220px;font:11px monospace" readonly></textarea><div style="text-align:right;margin-top:6px"><button id="noidb-reg-probe-close" type="button">닫기</button></div>';
      document.body.appendChild(box);
      box.querySelector("#noidb-reg-probe-close").addEventListener("click", () => box.remove());
    }
    box.querySelector("#noidb-reg-probe-ta").value = text;
    return box;
  }

  const btn = document.createElement("button");
  btn.id = "noidb-reg-probe-btn";
  btn.type = "button";
  btn.textContent = "NOID-B 화면 구조 읽기 (읽기만)";
  btn.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 14px;background:#7a5c3e;color:#fff;border:0;border-radius:8px;font:700 13px sans-serif;cursor:pointer";
  btn.addEventListener("click", async () => {
    const text = JSON.stringify(collect(), null, 1);
    const box = show(text);
    const msg = box.querySelector("#noidb-reg-probe-msg");
    try { await navigator.clipboard.writeText(text); msg.textContent = "복사 완료! 채팅창에 붙여넣기(Ctrl+V) 해 주세요."; }
    catch { box.querySelector("#noidb-reg-probe-ta").select(); msg.textContent = "아래 글을 Ctrl+A → Ctrl+C로 복사해 채팅창에 붙여넣어 주세요."; }
  });
  document.body.appendChild(btn);
})();
