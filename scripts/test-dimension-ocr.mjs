// 치수 자동입력(기존 상세페이지 OCR) 정리 규칙 테스트: node scripts/test-dimension-ocr.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("../lib/dimension-ocr.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const module = { exports: {} };
vm.runInNewContext(`(function(exports,module){${compiled}\n})(module.exports,module)`, { module });
const { extractDimensionFromOcrText, parseDimensionLine, pickBestDimension, withApproxPrefix, planOcrStrips, textLikeScore, orderStripsForOcr } = module.exports;

// 속도: 긴 상세페이지는 겹치는 구역으로 나누고, 끝까지 빠짐없이 덮는다.
{
  const strips = planOcrStrips(12800);
  assert.equal(strips[0].y, 0);
  assert.equal(strips.at(-1).y + strips.at(-1).h, 12800);
  strips.slice(1).forEach((s, i) => assert.ok(s.y < strips[i].y + strips[i].h, "구역이 겹쳐야 함"));
  assert.equal(JSON.stringify(planOcrStrips(900)), JSON.stringify([{ y: 0, h: 900 }]));
  // 흰 바탕+글씨 구역이 사진(색 있는 구역)보다 먼저 읽힌다.
  const make = (fn) => { const w = 40, h = 20, d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); d.set([r, g, b, 255], (y * w + x) * 4); } return textLikeScore(d, w, h); };
  const photo = make((x, y) => [180 + (x * 7 % 40), 120 + (y * 5 % 50), 90]);
  const text = make((x, y) => (y % 5 === 2 && x % 3 === 0) ? [20, 20, 20] : [255, 255, 255]);
  assert.ok(text > photo);
  assert.equal(orderStripsForOcr([photo, text, photo]).join(","), "1,2,0");
}

const disclaimer = "※ 모든 사이즈와 중량은 재는 위치, 방법에 따라 오차가 있을 수 있습니다.\n※ 모든 제품의 레터링 / 음각 / 체인 / 팬던트 등의 디테일은 모니터에 따라 다를 수 있습니다.";
const page = sizeLine => `제품명 고급 풍성한 인조 밍크퍼 원형진주고리 머플러\n모델명 wg011334\n분 류 목도리\n컬 러 블랙,화이트\n소 재 인조퍼,메탈\n${sizeLine}\n${disclaimer}`;

// wg011334: 정상 인식
assert.equal(extractDimensionFromOcrText(page("사이즈 길이 83cm, 너비 10cm, 진주장식 지름 6cm")).text, "길이 83cm, 너비 10cm, 진주장식 지름 6cm");
// wg011334: 사용자가 본 잘못된 결과(라벨 오인식 + cm 오인식). 안내문은 절대 안 들어가야 한다.
const bad = extractDimensionFromOcrText(page("사이즈 20] 83cm, L4H] 10cm, 진주장식 지름 607"));
assert.ok(!/※|오차|레터링|사이즈/.test(bad.text), bad.text);
assert.ok(!/20\]|L4H/.test(bad.text), bad.text);
assert.match(bad.text, /^83cm, 10cm, /);
assert.equal(bad.uncertain.length, 1, "607처럼 단위가 깨진 값은 확인 필요로 표시");
// 여러 번 읽은 결과 중 단위가 다 붙은 결과를 고른다
const best = pickBestDimension([
  parseDimensionLine("(길이 8300, 너비 10cm, 진주장식 지름 60"),
  parseDimensionLine("길이 83cm, 너비 10cm, 진주장식 지름 6cm"),
  parseDimensionLine("길이 83000, 너비 10007, 진주장식 지름 601!"),
]);
assert.equal(best.text, "길이 83cm, 너비 10cm, 진주장식 지름 6cm");
// 한 글자 OCR 잔재 라벨('(가')은 버린다
assert.equal(parseDimensionLine("(가 83cm, 너비 10cm").text, "83cm, 너비 10cm");
// cm 오인식 교정(c m, crn, ㎝)과 단위 없는 짧은 숫자
assert.equal(parseDimensionLine("사이즈 : 체인 45c m, 펜던트 1.2crn, 큐빅 3㎜").text, "체인 45cm, 펜던트 1.2cm, 큐빅 3mm");
assert.equal(parseDimensionLine("사이즈 가로 2cm, 세로 3").text, "가로 2cm, 세로 3cm");
// 범위·곱하기 표기
assert.equal(parseDimensionLine("사이즈 총길이 40~45cm / 펜던트 1.5x2cm").text, "총길이 40~45cm, 펜던트 1.5x2cm");
assert.equal(parseDimensionLine("사이즈: 지름 1.5 cm, 두께 2mm").text, "지름 1.5cm, 두께 2mm");
// 반지 호수
assert.equal(parseDimensionLine("사이즈 9호, 11호, 13호").text, "9호, 11호, 13호");
// 같은 줄 뒤에 안내문이 붙어 읽혀도 버린다
assert.equal(parseDimensionLine("사이즈 길이 50cm ※ 모든 사이즈와 중량은 재는 위치에 따라 오차가 있을 수 있습니다.").text, "길이 50cm");
assert.equal(parseDimensionLine("사이즈 길이 50cm, 모든 사이즈와 중량은 재는 위치 방법에 따라 오차가 있을 수 있습니다.").text, "길이 50cm");
// 사이즈 줄이 없는 상품(색상만 다름): 안내문의 '사이즈'를 사이즈 줄로 착각하지 않는다
const noSize = extractDimensionFromOcrText(`제품명 머플러\n컬 러 블랙,화이트\n${disclaimer}`);
assert.equal(noSize.found, false);
assert.equal(noSize.text, "");
// 사이즈 칸에 숫자가 없음(FREE)
const free = extractDimensionFromOcrText(`제품명 머플러\n사이즈 FREE\n${disclaimer}`);
assert.equal(free.found, true);
assert.equal(free.text, "");
// 사이즈 값이 다음 줄로 넘어간 경우
assert.equal(extractDimensionFromOcrText("사이즈 체인 길이 45cm,\n펜던트 1cm\n※ 모든 사이즈와 중량은 오차").text, "체인 길이 45cm, 펜던트 1cm");
// 다음 줄이 다른 항목이면 붙이지 않는다
assert.equal(extractDimensionFromOcrText("사이즈 길이 45cm,\n소 재 써지컬스틸 2cm").text, "길이 45cm");
// '사이즈' 글자를 못 읽어도 cm 치수가 여러 개 있는 줄을 사이즈 줄로 찾는다(모델 착용 정보 줄은 제외)
assert.equal(extractDimensionFromOcrText(`소 재 인조퍼\n(가 83cm, 너비 10cm, 진주장식 지름 6cm\n${disclaimer}`).text, "83cm, 너비 10cm, 진주장식 지름 6cm");
assert.equal(extractDimensionFromOcrText(`모델 키 165cm 착용 55cm\n${disclaimer}`).found, false);
// 한 글자씩 띄워 읽힌 이름은 이어 붙인다
assert.equal(parseDimensionLine("사이즈 길이 83cm, 진 주 장식 지름 6cm").text, "길이 83cm, 진주 장식 지름 6cm");
// 소수점 뒤가 길게 늘어난 숫자(1.8cm→'1.800')는 짐작하지 않고 확인 필요로 둔다
assert.equal(parseDimensionLine("사이즈 지름 1.800, 두께 2mm").uncertain.join("|"), "지름 1.800");
// 'FREE'를 '66'으로 잘못 읽은 것처럼 단위가 하나도 없는 결과는 쓰지 않는다
assert.equal(pickBestDimension([parseDimensionLine("사이즈 66")]), undefined);
// ws00493: 쉼표 없이 이어 쓴 치수는 숫자가 빠지지 않고, 오차 안내는 제외
assert.equal(parseDimensionLine("사이즈 가로 8cm 세로4.5cm 너비 3cm (*0.5~1.0cm 오차있음)").text, "가로 8cm 세로 4.5cm 너비 3cm");
assert.equal(parseDimensionLine("사이즈 가로 8cm 세로4.5cm 너비 3cm\n(*0.5~1.0cm 오차있음)".replace("\n", " ")).text, "가로 8cm 세로 4.5cm 너비 3cm");
assert.equal(parseDimensionLine("사이즈 가로 8cm 세로4.5cm 너비 3cm (*0.5~1.0cm").text, "가로 8cm 세로 4.5cm 너비 3cm");
assert.equal(extractDimensionFromOcrText(`모델명 ws00493\n사이즈 가로 8cm 세로4.5cm 너비 3cm\n(*0.5~1.0cm 오차있음)\n${disclaimer}`).text, "가로 8cm 세로 4.5cm 너비 3cm");
assert.equal(parseDimensionLine("사이즈 지름 3cm 길이 5cm").text, "지름 3cm 길이 5cm");
assert.equal(parseDimensionLine("사이즈 지름 3cm, 길이 5cm").text, "지름 3cm, 길이 5cm");
// '약' 접두어
assert.equal(withApproxPrefix("가로 8cm 세로 4.5cm 너비 3cm"), "약 가로 8cm 세로 4.5cm 너비 3cm");
assert.equal(withApproxPrefix("약 가로 8cm"), "약 가로 8cm");
assert.equal(withApproxPrefix("약가로 8cm"), "약 약가로 8cm");
assert.equal(withApproxPrefix(""), "");
console.log("치수 자동입력 정리 테스트 통과");
