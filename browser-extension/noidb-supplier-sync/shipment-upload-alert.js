// 자동 접수 때 쿠팡의 '업로드 성공' 알림창이 떠 있으면 다음 단계가 멈춘다(2026-12-30). 그 성공 알림만 띄우지 않고, 다른 알림은 그대로 둔다.
(() => {
  if (location.hash !== "#noidb-upload") return;
  const native = window.alert.bind(window);
  window.alert = message => {
    if (/업로드\s*성공/.test(String(message))) { console.log("NOID-B:", message); return; }
    native(message);
  };
})();
