// 재등록SKU 탭(판매중지SKU·실적저조SKU·그 외 재등록SKU)에서 가져온 모델은 판매중지 검사 없이 재등록 가능한지 확인한다.
// 구글시트 스크립트(templates/구글시트_상품DB_연동.gs)를 가짜 시트로 실행해 본다. 실행: node scripts/verify-reregistration-from-tab.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "templates", "구글시트_상품DB_연동.gs"), "utf8");
const sandbox = { console, Date, Math, JSON, String, Number, Object, Array, Boolean, Error, RegExp, Set, Map };
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "gs" });

const HEADERS = ["현재상태", "모델명/품번", "모델SKU", "SKU ID", "바코드", "발주가능상태", "제품링크", "노출상품ID", "옵션ID", "기본순서", "패키지", "상품명"];
const row = (state, sku, extra = {}) => HEADERS.map(name => {
  if (name in extra) return extra[name];
  return ({ "현재상태": state, "모델명/품번": "we20240406", "모델SKU": sku, "SKU ID": "1", "바코드": "B", "발주가능상태": "정상", "제품링크": "L", "노출상품ID": "N", "옵션ID": "O", "기본순서": 1, "패키지": "", "상품명": "써지컬스틸 귀걸이" })[name];
});

function fakeSheet(headers, rows) {
  return {
    getLastRow: () => rows.length + 1,
    getLastColumn: () => headers.length,
    getRange: (r, c, nRows, nCols) => {
      const data = r === 1 ? [headers] : rows.slice(r - 2, r - 2 + nRows);
      const cut = data.map(line => line.slice(c - 1, c - 1 + nCols));
      return { getDisplayValues: () => cut, getValues: () => cut, getFormulas: () => cut.map(line => line.map(() => "")) };
    },
  };
}
function fakeDb(dbRows, tabs) {
  const db = fakeSheet(HEADERS, dbRows);
  const sheets = {};
  Object.keys(tabs).forEach(name => { sheets[name] = fakeSheet(HEADERS, tabs[name]); });
  db.getParent = () => ({ getSheetByName: name => sheets[name] || null });
  return db;
}
const check = (dbRows, tabs) => sandbox.reregistrationEligibility_(fakeDb(dbRows, tabs), "we20240406");

// 1) 탭 줄 + 제품DB에 정상으로 남은 같은 모델 줄 → 예전에는 막혔지만 이제는 재등록 가능
for (const tab of ["판매중지SKU", "실적저조SKU", "그 외 재등록SKU"]) {
  const r = check([row("정상", "we20240406SI")], { [tab]: [row("재등록대상", "we20240406GO")] });
  assert.equal(r.reregisterable, true, `${tab}: 탭에서 온 모델은 재등록 가능해야 함 (${r.reason})`);
  // 대상 범위: 판매중지는 같은 모델 전 옵션(2줄), 실적저조·그 외 재등록은 그 탭 줄만(1줄) — 제품DB의 정상 옵션은 건드리지 않는다.
  assert.equal(r.rowCount, tab === "판매중지SKU" ? 2 : 1, `${tab}: 재등록 대상 줄 수`);
}
// 1-2) 실제 사례 wn011140: 탭에는 실버 1줄, 제품DB에는 골드가 정상 → 대상은 실버 1줄뿐
{
  const silver = row("재등록대상", "wn011140SI", { "모델명/품번": "wn011140" });
  const gold = row("정상", "wn011140G", { "모델명/품번": "wn011140" });
  const db = fakeDb([gold], { "그 외 재등록SKU": [silver] });
  const data = sandbox.readReregistrationDb_(db, "wn011140");
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].values[data.columns["모델SKU"]], "wn011140SI");
  assert.equal(sandbox.reregistrationEligibility_(db, "wn011140").reregisterable, true);
  // 탭 줄을 제품DB로 옮긴 직후(현재상태 '재등록대상')에도 골드는 대상이 아니다.
  const moved = fakeDb([gold, silver], {});
  const after = sandbox.readReregistrationDb_(moved, "wn011140");
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0].values[after.columns["모델SKU"]], "wn011140SI");
  assert.equal(sandbox.reregistrationEligibility_(moved, "wn011140", { pulledFromTab: true }).reregisterable, true);
}
// 2) 탭에서 온 줄이 패키지 표시여도 막지 않는다
const other = row("정상", "other1SI", { "모델명/품번": "other1" });
const pack = check([other], { "실적저조SKU": [row("재등록대상", "we20240406GO", { "패키지": "2개입" })] });
assert.equal(pack.reregisterable, true, "탭 줄은 패키지 검사를 건너뜀");
// 3) 탭에 없고 제품DB에만 정상으로 있는 모델은 그대로 막는다(다른 경로는 검사 유지)
const dbOnly = check([row("정상", "we20240406SI")], {});
assert.equal(dbOnly.reregisterable, false);
assert.match(dbOnly.reason, /판매중지 기본 옵션만/);
// 4) 제품DB에 원래 있던 패키지 줄은 탭 줄이 있어도 막는다
const dbPack = check([row("정상", "we20240406SI", { "패키지": "2개입" })], { "판매중지SKU": [row("판매중지", "we20240406GO")] });
assert.equal(dbPack.reregisterable, false, "제품DB 패키지 줄은 계속 차단");
// 5) 탭 줄을 제품DB로 옮긴 직후 두 번째 확인(pulledFromTab)은 통과
const second = sandbox.reregistrationEligibility_(fakeDb([row("정상", "we20240406SI"), row("재등록대상", "we20240406GO", { "패키지": "2개입" })], {}), "we20240406", { pulledFromTab: true });
assert.equal(second.reregisterable, true, "옮긴 직후 재확인 통과");


// 7) 2026-12-28 we011316: 제품DB의 '반려' 옵션만 재등록 대상, 같은 모델의 '정상' 옵션은 대상이 아니다.
for (const state of ["반려", "재등록시도"]) {
  const black = row(state, "we011316BK", { "모델명/품번": "we011316" });
  const white = row("정상", "we011316WH", { "모델명/품번": "we011316" });
  const db = fakeDb([black, white], {});
  const data = sandbox.readReregistrationDb_(db, "we011316");
  assert.deepEqual(data.items.map(item => item.values[data.columns["모델SKU"]]), ["we011316BK"]);
  const result = sandbox.reregistrationEligibility_(db, "we011316");
  assert.equal(result.reregisterable, true, `${state}: 재등록 가능 (${result.reason})`);
  assert.equal(result.rowCount, 1);
}
assert.equal(check([row("반려 단종", "we20240406SI")], {}).reregisterable, false, "단종이 같이 적힌 줄은 차단");

// 6) 2026-11-04 we011520: 실적저조 탭 줄을 제품DB로 옮길 때 현재상태를 '재등록대상'으로 표시해야 옮긴 뒤 두 번째 확인이 통과한다.
{
  sandbox.ensureSheetSize_ = () => {};
  sandbox.SpreadsheetApp = { flush: () => {} };
  const gold = row("정상", "we011520GO", { "모델명/품번": "we011520" });
  const lowSale = row("실적저조", "we011520SI", { "모델명/품번": "we011520" });
  const dbRows = [gold];
  const tabRows = [lowSale];
  const db = fakeDb(dbRows, { "실적저조SKU": tabRows });
  const ss = db.getParent();
  const tab = ss.getSheetByName("실적저조SKU");
  tab.deleteRow = index => { tabRows.splice(index - 2, 1); };
  db.getRange = ((orig) => (r, c, nRows, nCols) => {
    const range = orig(r, c, nRows, nCols);
    range.setValues = values => { values.forEach((line, i) => { dbRows[r - 2 + i] = line; }); };
    return range;
  })(db.getRange);
  ss.getSheetByName = name => (name === "실적저조SKU" ? tab : null);
  const moved = sandbox.moveReregistrationTabRowsToDb_(ss, db, "we011520", {});
  assert.equal(moved, 1);
  assert.equal(tabRows.length, 0, "탭에서 지워짐");
  assert.equal(dbRows[1][0], "재등록대상", "옮긴 줄 현재상태 표시");
  const after = sandbox.reregistrationEligibility_(db, "we011520", { pulledFromTab: true });
  assert.equal(after.reregisterable, true, "옮긴 뒤 두 번째 확인 통과: " + after.reason);
  assert.equal(after.rowCount, 1, "정상 옵션(골드)은 대상이 아님");
}
// 4) 2026-11-04 실제 사례 we011316: 판매중지SKU 탭에 BK가 2줄(SKU ID 38256587·39404616) → 최근 SKU ID 한 줄만 대상, 옛 줄은 비관리SKU로
{
  const mk = (sku, id, color) => row("판매중지", sku, { "모델명/품번": "we011316", "SKU ID": id, "상품명": "귀걸이 " + color });
  const stopped = [mk("we011316BK", "39404616", "블랙"), mk("we011316BK", "38256587", "블랙"), mk("we011316WH", "40284074", "화이트")];
  const db = fakeDb([row("정상", "xx0001", { "모델명/품번": "xx0001" })], { "판매중지SKU": stopped });
  const data = sandbox.readReregistrationDb_(db, "we011316");
  assert.equal(data.items.length, 2, "중복 BK 줄은 하나만 대상");
  const ids = data.items.map(item => item.values[data.columns["SKU ID"]]).sort();
  assert.deepEqual(ids, ["39404616", "40284074"], "SKU ID 큰 줄을 남김");
  const r = sandbox.reregistrationEligibility_(db, "we011316");
  assert.equal(r.reregisterable, true, "중복 줄이 있어도 재등록 가능: " + r.reason);
  assert.equal(r.rowCount, 2);
  const dupIds = sandbox.collectDuplicateTabSkuIds_({ getSheetByName: name => (name === "판매중지SKU" ? fakeSheet(HEADERS, stopped) : null) }, db, "we011316");
  assert.deepEqual(Array.from(dupIds), ["38256587"], "비관리로 보낼 옛 줄");
}
// 4-2) 옛 중복 줄을 먼저 치운 뒤 최근 줄만 제품DB로 옮기면, 옮긴 직후 두 번째 확인(pulledFromTab)도 통과한다.
{
  const mk = (sku, id) => row("판매중지", sku, { "모델명/품번": "we011316", "SKU ID": id });
  const afterPull = [row("정상", "xx0001", { "모델명/품번": "xx0001" }), mk("we011316BK", "39404616"), mk("we011316WH", "40284074")];
  const db = fakeDb(afterPull, { "판매중지SKU": [] });
  const r = sandbox.reregistrationEligibility_(db, "we011316", { pulledFromTab: true });
  assert.equal(r.reregisterable, true, "옛 줄을 먼저 치운 뒤 두 번째 확인 통과: " + r.reason);
  // 옛 줄을 치우지 않으면(예전 순서) 같은 모델SKU 2줄이라 막힌다 — 순서가 중요함을 확인
  const stuck = fakeDb(afterPull, { "판매중지SKU": [mk("we011316BK", "38256587")] });
  assert.equal(sandbox.reregistrationEligibility_(stuck, "we011316", { pulledFromTab: true }).reregisterable, false);
}
console.log("PASS 재등록SKU 탭에서 가져온 모델은 판매중지 검사 없이 재등록 가능, 다른 경로는 검사 유지");
