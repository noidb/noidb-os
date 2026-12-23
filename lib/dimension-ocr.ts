// 기존 상세페이지 글자인식(OCR) 결과에서 '사이즈' 줄의 실제 치수만 골라내는 순수 함수 모음.
// 화면(app/page.tsx)의 '기존 상세페이지에서 치수 자동입력' 버튼이 사용한다. 테스트: scripts/test-dimension-ocr.mjs

// 안내·면책 문구(※ 모든 사이즈와 중량은 … 오차가 있을 수 있습니다 등)는 절대 치수로 넣지 않는다.
const DISCLAIMER = /[※＊]|오차|재는|측정|디테일|모니터|해상도|참고|차이가|방법에|개인차|레터링|음각/;
const SIZE_LABEL = /사\s*이\s*즈|size/i;
// 다른 정보표 항목이 시작되면 사이즈 줄의 이어짐이 아니다.
const OTHER_ROW = /^[^가-힣A-Za-z0-9]*(제\s*품\s*명|모\s*델\s*명|분\s*류|컬\s*러|색\s*상|소\s*재|원\s*산\s*지|제\s*조|중\s*량|무\s*게|구\s*성|주\s*의|세\s*탁|배\s*송)/;
// 치수 이름으로 자주 쓰는 말. 한 글자짜리 이름은 이 목록에 있을 때만 남긴다(OCR이 '길이'를 '가'처럼 잘못 읽는 경우가 많다).
const KNOWN_LABEL = /길이|너비|넓이|가로|세로|폭|두께|지름|직경|내경|외경|높이|둘레|총|체인|펜던트|팬던트|큐빅|장식|알|링|볼|진주|참|메달|프레임|헤드|와이어|밴드|연장|고리|핀|침|스톤|보석|하트|리본|줄/;
const UNIT = "cm|mm|호|인치|kg|g|m";
const VALUE_WITH_UNIT = new RegExp(`(\\d+(?:\\.\\d+)?(?:\\s*[~\\-x×*]\\s*\\d+(?:\\.\\d+)?)*)\\s*(${UNIT})(?![a-z])`, "gi");
const BARE_NUMBER = /(\d+(?:\.\d+)?(?:\s*[~\-x×*]\s*\d+(?:\.\d+)?)*)/g;

export type DimensionParse = {
  /** 치수 칸에 넣을 글자. 예) "길이 83cm, 너비 10cm, 진주장식 지름 6cm" */
  text: string;
  /** 단위(cm 등)가 안 읽혀 확인이 필요한 항목 */
  uncertain: string[];
  /** 여러 번 읽은 결과 중 가장 믿을 만한 것을 고를 때 쓰는 점수 */
  score: number;
  /** cm·mm 같은 단위까지 제대로 읽힌 항목 수 */
  confirmed: number;
};

/** 치수 칸에 넣을 때 맨 앞에 '약 '을 붙인다(이미 '약'으로 시작하면 중복하지 않는다). */
export function withApproxPrefix(text: string) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return "";
  return /^약(?:\s|$)/.test(trimmed) ? trimmed : `약 ${trimmed}`;
}

export function normalizeOcrLine(line: string) {
  return line
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/㎝/g, "cm").replace(/㎜/g, "mm")
    // 숫자 뒤에 붙은 cm 오인식(c m, crn, cn, em, om, cmn)을 cm로
    .replace(/(\d)\s*(?:c\s*m|crn|cnn|cmn|cn|em|om)(?![a-z])/gi, "$1cm")
    .replace(/(\d)\s*(?:m\s*m|rnm|mrn)(?![a-z])/gi, "$1mm")
    .replace(/(\d)\s*[,.]\s*(\d)(?=\s*(?:cm|mm))/g, "$1.$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** OCR 줄 목록에서 정보표의 '사이즈' 줄을 찾는다. 안내문(※ 모든 사이즈와…)의 '사이즈'는 건너뛴다. */
export function findSizeLineIndex(lines: string[]) {
  const candidates = lines.map((line, index) => ({ line, index, head: line.split(/[※＊]/)[0] }))
    .filter(({ head }) => SIZE_LABEL.test(head) && !DISCLAIMER.test(head));
  const withNumber = candidates.find(({ head }) => /\d/.test(head));
  if (withNumber) return withNumber.index;
  const labelFirst = candidates.find(({ line }) => new RegExp(`^[^가-힣A-Za-z0-9]*(?:${SIZE_LABEL.source})`, "i").test(line));
  if (labelFirst) return labelFirst.index;
  // '사이즈' 글자 자체를 못 읽은 경우: cm·mm 치수가 두 개 이상 있는 줄(안내문·다른 항목·모델 착용 정보 제외)을 사이즈 줄로 본다.
  let best = -1;
  let bestCount = 1;
  lines.forEach((line, index) => {
    const head = line.split(/[※＊]/)[0];
    if (DISCLAIMER.test(head) || OTHER_ROW.test(head) || /키|착용|모델|체중/.test(head)) return;
    const count = (normalizeOcrLine(head).match(/\d\s*(?:cm|mm)(?![a-z])/gi) || []).length;
    if (count > bestCount) { best = index; bestCount = count; }
  });
  return best;
}

function cleanLabel(raw: string) {
  const korean = raw.replace(/[^가-힣\s]/g, " ").replace(/\s+/g, " ").trim()
    .replace(new RegExp(`^(?:${SIZE_LABEL.source})\\s*`, "i"), "").trim();
  if (!korean) return "";
  // OCR이 '진 주 장 식'처럼 한 글자씩 띄워 읽은 경우 이어 붙인다.
  const merged: string[] = [];
  let run = "";
  for (const word of korean.split(" ")) {
    if (word.length === 1) { run += word; continue; }
    if (run) { merged.push(run); run = ""; }
    merged.push(word);
  }
  if (run) merged.push(run);
  // 한 글자 조각(OCR 잔재)은 버리고, 남은 말 중 아는 치수 이름이 있거나 두 글자 이상인 말만 남긴다.
  const words = merged.filter(word => word.length >= 2 || KNOWN_LABEL.test(word));
  const label = words.join(" ");
  if (!label) return "";
  if (label.replace(/\s/g, "").length === 1 && !KNOWN_LABEL.test(label)) return "";
  return label;
}

function parsePart(part: string, defaultUnit: string): { text: string; uncertain: boolean; guessed: boolean; labeled: boolean } | null {
  const withUnit = [...part.matchAll(VALUE_WITH_UNIT)];
  if (withUnit.length) {
    const last = withUnit[withUnit.length - 1];
    const label = cleanLabel(part.slice(0, last.index));
    const value = `${last[1].replace(/\s+/g, "").replace(/[×*]/g, "x")}${last[2].toLowerCase()}`;
    return { text: label ? `${label} ${value}` : value, uncertain: false, guessed: false, labeled: Boolean(label) };
  }
  const numbers = [...part.matchAll(BARE_NUMBER)];
  if (!numbers.length) return null;
  const last = numbers[numbers.length - 1];
  const label = cleanLabel(part.slice(0, last.index));
  // 단위가 없는 숫자: 짧은 숫자(예: '지름 6')는 다른 항목 단위를 붙이고, 길게 늘어난 숫자(예: 6cm→'607')는 확인 필요로 둔다.
  const digits = last[1].replace(/\s+/g, "");
  const plain = /^\d{1,2}(?:\.\d{1,2})?$/.test(digits);
  if (!label && !plain) return null;
  return {
    text: `${label ? `${label} ` : ""}${digits}${plain ? defaultUnit : ""}`,
    uncertain: !plain,
    guessed: plain,
    labeled: Boolean(label),
  };
}

/** '사이즈' 줄 글자(라벨 포함 가능)에서 실제 치수만 'cm' 형식으로 정리한다. */
export function parseDimensionLine(raw: string): DimensionParse {
  let text = normalizeOcrLine(raw);
  // ※ 뒤 안내문은 통째로 버린다.
  text = text.split(/[※＊]/)[0];
  // '(*0.5~1.0cm 오차있음)'처럼 오차 안내는 치수가 아니다: 괄호째, 또는 '*'부터 끝까지 버린다.
  text = text.replace(/[(（][^()（）]*(?:오차|[*＊])[^()（）]*[)）]?/g, " ").replace(/[*＊][^,，;]*$/, " ").replace(/[(（][^)）]*오차[^)）]*$/, " ").trim();
  // '사이즈 :' 앞부분(라벨)은 버린다.
  const labelMatch = text.match(new RegExp(`^.*?(?:${SIZE_LABEL.source})\\s*[:：]?\\s*`, "i"));
  if (labelMatch) text = text.slice(labelMatch[0].length);
  const parts = text.split(/\s*[,，;]\s*|\s+\/\s+/).map(part => part.trim()).filter(Boolean)
    .filter(part => !DISCLAIMER.test(part));
  // 쉼표 없이 '가로 8cm 세로 4.5cm 너비 3cm'처럼 한 줄에 여러 치수가 이어진 경우, 단위(cm 등)가 나올 때마다 항목을 나눈다.
  const groupOf: number[] = [];
  const expanded = parts.flatMap((part, partIndex) => {
    const matches = [...part.matchAll(VALUE_WITH_UNIT)];
    if (matches.length < 2) { groupOf.push(partIndex); return [part]; }
    const pieces: string[] = [];
    let from = 0;
    for (const match of matches) {
      const end = (match.index ?? 0) + match[0].length;
      pieces.push(part.slice(from, end).trim());
      from = end;
    }
    const rest = part.slice(from).trim();
    if (rest) pieces.push(rest);
    pieces.forEach(() => groupOf.push(partIndex));
    return pieces;
  });
  parts.length = 0;
  parts.push(...expanded);
  const units = parts.map(part => [...part.matchAll(VALUE_WITH_UNIT)].pop()?.[2]?.toLowerCase()).filter(Boolean) as string[];
  const defaultUnit = units.filter(unit => unit === "mm").length > units.filter(unit => unit === "cm").length ? "mm" : "cm";
  const picked: string[] = [];
  const uncertain: string[] = [];
  let score = 0;
  let confirmed = 0;
  const pickedGroup: number[] = [];
  for (const [partIndex, part] of parts.entries()) {
    const parsed = parsePart(part, defaultUnit);
    if (!parsed) continue;
    if (picked.includes(parsed.text)) continue;
    picked.push(parsed.text);
    pickedGroup.push(groupOf[partIndex]);
    // 단위가 제대로 읽힌 항목 10점, 단위를 짐작해 붙인 항목 3점, 확인이 필요한 항목 -5점
    if (parsed.uncertain) { uncertain.push(parsed.text); score -= 5; } else score += parsed.guessed ? 3 : 10;
    if (!parsed.uncertain && !parsed.guessed) confirmed += 1;
    if (parsed.labeled) score += 2;
  }
  // 쉼표 없이 이어 쓴 치수는 원래처럼 공백으로, 쉼표로 나뉜 항목은 ', '로 잇는다.
  let joined = "";
  picked.forEach((item, index) => {
    if (index === 0) { joined = item; return; }
    const sameGroup = pickedGroup[index] === pickedGroup[index - 1];
    joined += `${sameGroup ? " " : ", "}${item}`;
  });
  return { text: joined, uncertain, score, confirmed };
}

/** 전체 OCR 글자에서 사이즈 줄을 찾아 정리한다. 사이즈 줄이 없거나 치수가 없으면 text가 빈 값이다. */
export function extractDimensionFromOcrText(fullText: string): DimensionParse & { found: boolean; line: string } {
  const lines = String(fullText || "").replace(/\r/g, "").split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const at = findSizeLineIndex(lines);
  if (at < 0) return { text: "", uncertain: [], score: 0, confirmed: 0, found: false, line: "" };
  let line = lines[at];
  // 사이즈 값이 다음 줄로 넘어간 경우만 이어 붙인다(다른 항목·안내문 줄은 제외).
  const next = lines[at + 1];
  if (next && !OTHER_ROW.test(next) && !DISCLAIMER.test(next) && !SIZE_LABEL.test(next)
    && /\d\s*(?:cm|mm|호)/i.test(normalizeOcrLine(next)) && /[,，]\s*$/.test(line)) {
    line = `${line} ${next}`;
  }
  return { ...parseDimensionLine(line), found: true, line };
}

/** 여러 번 읽은 결과 중 가장 믿을 만한 것을 고른다(단위가 제대로 붙은 항목이 많은 쪽). */
export function pickBestDimension<T extends DimensionParse>(results: T[]): T | undefined {
  // 단위(cm 등)가 하나도 제대로 안 읽힌 결과는 쓰지 않는다(예: 'FREE'를 '66'으로 잘못 읽음).
  const usable = results.filter(result => result.text && result.confirmed > 0);
  const frequency = new Map<string, number>();
  usable.forEach(result => frequency.set(result.text, (frequency.get(result.text) || 0) + 1));
  return usable.sort((a, b) => {
    const repeat = (frequency.get(b.text) || 0) - (frequency.get(a.text) || 0);
    return repeat || b.score - a.score;
  })[0];
}

// ── 속도 개선(2026-12-14): 상세페이지 전체를 한 번에 읽지 않고 가로 구역으로 나눠, 정보표처럼 보이는 구역부터 읽다가 치수를 찾으면 멈춘다.

/** 긴 상세페이지를 OCR용 가로 구역으로 나눈다(구역끼리 조금 겹쳐 줄이 잘리지 않게 한다). */
export function planOcrStrips(height: number, stripHeight = 1200, overlap = 120) {
  const strips: { y: number; h: number }[] = [];
  if (height <= stripHeight + overlap) return [{ y: 0, h: height }];
  for (let y = 0; y < height; y += stripHeight - overlap) {
    const h = Math.min(stripHeight, height - y);
    strips.push({ y, h });
    if (y + h >= height) break;
  }
  return strips;
}

/**
 * 구역이 '흰 바탕 위 작은 글씨(정보표)'에 가까운 정도. 사진 구역은 낮게 나온다.
 * rgba: 작게 줄인 구역 그림의 픽셀(ImageData.data). 읽는 순서만 정하므로 정확할 필요는 없다.
 */
export function textLikeScore(rgba: ArrayLike<number>, width: number, height: number) {
  if (!width || !height) return 0;
  let background = 0;
  let edges = 0;
  for (let y = 0; y < height; y++) {
    let prevDark = false;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 225 && sat < 25) background++;
      const dark = lum < 160 && sat < 80;
      if (x > 0 && dark !== prevDark) edges++;
      prevDark = dark;
    }
  }
  const area = width * height;
  const bgRatio = background / area;
  // 바탕이 거의 흰색이고(정보표) 글자 경계가 많을수록 높다.
  return bgRatio * bgRatio * (edges / area) * 1000;
}

/** 읽을 구역 순서: 글씨가 많아 보이는 구역 먼저, 같으면 아래쪽(정보표는 보통 아래) 먼저. */
export function orderStripsForOcr(scores: number[]) {
  return scores.map((score, index) => ({ score, index }))
    .sort((a, b) => (b.score - a.score) || (b.index - a.index))
    .map(item => item.index);
}
