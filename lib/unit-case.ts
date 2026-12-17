// 2026-12-17 치수·사이즈 칸의 길이 단위(CM·MM 등)는 항상 소문자로 맞춘다.
// 숫자 바로 뒤(공백 허용)에 오는 cm·mm만(뒤에 곱하기 x는 허용) 바꾸고, 사이즈 'M'·'L' 같은 다른 글자는 그대로 둔다.
const UNIT_AFTER_NUMBER = /(\d\s*)([cCmM][mM])(?![A-WYZa-wyz])/g;

export function lowercaseUnits(value: string) {
  if (!value) return value;
  return value.replace(UNIT_AFTER_NUMBER, (_, lead: string, unit: string) => lead + unit.toLowerCase());
}
