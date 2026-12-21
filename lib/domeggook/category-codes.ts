import table from "./category-table.json";

/**
 * 2026-12-16 도매꾹 카테고리 고유번호 자동 찾기.
 * 코드표 원본: 구글드라이브 '도매꾹 상세이미지' 폴더의 excelCode_v4.11_20261208.xlsx → '카테고리 고유번호 (20260626)' 시트(4,360줄)를
 * category-table.json 으로 옮겨 담았다(도매꾹이 코드표를 새로 내면 이 json 만 바꾸면 된다).
 *
 * 고르는 순서
 *  1) 사용자가 저장해 둔 선택(모델명 > 카테고리 이름)
 *  2) 기본 등록값(모자·머플러 — 예전부터 쓰던 번호)
 *  3) 카테고리 이름(+동의어)과 코드표 맨 끝 이름이 같은 후보가 '패션잡화' 안에서 딱 1개 → 자동
 *  4) 그 밖(후보 여럿·없음·'기타')은 상품명 단어로 후보 목록만 만들어 사용자가 한 번 고르게 한다.
 */

export const CODE_TABLE_SOURCE = "도매꾹 코드표 excelCode_v4.11_20261208.xlsx '카테고리 고유번호' 시트";

export type CategoryCandidate = { code: string; path: string };

export type DomeggookCategoryInfo = {
  code: string;
  path: string;
  volume: string;
  weight: string;
  kind: string;
  /** 상품정보고시 소재(사용자가 정하지 않았으면 기본 '폴리에스터') */
  material: string;
  /** 저장·수정에 쓰는 이름표(cat:… 또는 model:…) */
  key: string;
  /** 점검 목록에 보여 줄 근거 */
  basis: string;
};

export type CategoryResolution =
  | { ok: true; info: DomeggookCategoryInfo }
  | { ok: false; key: string; label: string; candidates: CategoryCandidate[] };

const ROWS: CategoryCandidate[] = (table as string[][]).map(([code, path]) => ({ code, path }));
const BY_CODE = new Map(ROWS.map(row => [row.code, row]));
const leafOf = (path: string) => path.split(" → ").pop() || path;
const topOf = (path: string) => path.split(" → ")[0];

export const DEFAULT_VOLUME = "20 x 20 x 5";
export const DEFAULT_WEIGHT = "150g";
export const DEFAULT_MATERIAL = "폴리에스터";

export function normalizeVolume(v: string) {
  return v.replace(/\s+/g, "").replace(/[X×]/g, "x");
}

export type CategoryDetails = Record<string, { material?: string; weight?: string; volume?: string }>;

/** 소재·무게·부피 입력 검사. 문제가 있으면 안내 글, 없으면 빈 글자. */
export function categoryDetailsProblem(d: { material?: string; weight?: string; volume?: string }) {
  if (d.material && (d.material.includes(":") || d.material.length > 30)) return "소재에는 콜론(:)을 쓸 수 없고 30자까지만 됩니다.";
  if (d.weight && !/^\d+(\.\d+)?\s?(g|kg)$/i.test(d.weight.trim())) return "무게는 숫자 뒤에 g 또는 kg을 붙여 주세요. 예) 50g";
  if (d.volume && !/^\d+(\.\d+)?(\s?x\s?\d+(\.\d+)?){2}$/i.test(d.volume.trim())) return "부피는 가로 x 세로 x 높이(cm)로 적어 주세요. 예) 10 x 10 x 5";
  return "";
}

/** 예전부터 쓰던 값(등록 성공 이력 있음). */
const PRESETS: Record<string, { code: string; volume: string; weight: string; kind: string }> = {
  모자: { code: "4479", volume: "20 x 20 x 5", weight: "150g", kind: "모자" },
  머플러: { code: "4512", volume: "20 x 60 x 5", weight: "150g", kind: "목도리/머플러" },
};

/** 우리 카테고리 이름·상품명 단어 → 코드표 맨 끝 이름. 필요할 때 여기에 한 줄씩 추가. */
const SYNONYMS: [RegExp, string[]][] = [
  [/집게핀|머리핀|헤어핀|핀$|클립|집게/, ["헤어핀"]],
  [/헤어끈|머리끈|곱창|슈슈|스크런치/, ["헤어끈"]],
  [/헤어밴드|머리띠|카챠|밴드/, ["헤어밴드"]],
  [/키링|키홀더|열쇠고리/, ["키홀더"]],
  [/브로치/, ["패션브로치"]],
  [/장갑/, ["장갑"]],
  [/양말/, ["양말"]],
  [/벨트/, ["벨트"]],
];

const NOISE = new Set(["기타", "일반", "기본", "여성용", "남성용", "공용", "세트", "소품"]);
const TITLE_TOPS = ["패션잡화", "화장품", "생활용품"];
const TOP_RANK = (path: string) => { const i = ["패션잡화", "화장품", "생활용품"].indexOf(topOf(path)); return i < 0 ? 9 : i; };

function sortCandidates(list: CategoryCandidate[]) {
  return [...list].sort((a, b) => TOP_RANK(a.path) - TOP_RANK(b.path) || a.path.length - b.path.length);
}

function candidatesFromName(name: string): CategoryCandidate[] {
  const key = name.replace(/\s+/g, "");
  if (!key || NOISE.has(key)) return [];
  const leaves = new Set<string>([key]);
  for (const [pattern, mapped] of SYNONYMS) if (pattern.test(key)) mapped.forEach(item => leaves.add(item));
  return ROWS.filter(row => leaves.has(leafOf(row.path).replace(/\s+/g, "")));
}

function candidatesFromTitle(title: string): CategoryCandidate[] {
  const text = title.replace(/\s+/g, "");
  if (!text) return [];
  const found = ROWS.filter(row => {
    if (!TITLE_TOPS.includes(topOf(row.path))) return false;
    const leaf = leafOf(row.path).replace(/\s+/g, "");
    return leaf.length >= 2 && !NOISE.has(leaf) && text.includes(leaf);
  });
  const out = [...found];
  // 화장품 케이스류: 상품명에 '화장품'이 있으면 코드표의 화장품케이스도 후보에 넣는다.
  if (/화장품|메이크업|코스메틱/.test(text)) for (const row of ROWS) if (leafOf(row.path) === "화장품케이스" && !out.includes(row)) out.push(row);
  return sortCandidates(out).slice(0, 8);
}

function toInfo(row: CategoryCandidate, basis: string, preset: { volume: string; weight: string; kind: string } | undefined, key: string, details: CategoryDetails, model: string): DomeggookCategoryInfo {
  const own = { ...(details[key] || {}), ...(details[`model:${model}`] || {}) };
  const pick = (v?: string) => (v || "").trim();
  return {
    code: row.code, path: row.path, basis, key,
    volume: pick(own.volume) || preset?.volume || DEFAULT_VOLUME, weight: pick(own.weight) || preset?.weight || DEFAULT_WEIGHT,
    kind: preset?.kind || leafOf(row.path), material: pick(own.material) || DEFAULT_MATERIAL,
  };
}

/** 사용자가 정한 번호를 저장할 때 쓰는 이름표: '기타'·빈 카테고리는 모델별, 나머지는 카테고리별. */
export function categoryChoiceKey(category: string, model: string) {
  const name = category.replace(/\s+/g, "");
  return !name || name === "기타" ? `model:${model}` : `cat:${name}`;
}

export function categoryLabel(path: string) { return path; }
export function categoryByCode(code: string) { return BY_CODE.get(code) || null; }

export function resolveDomeggookCategory(category: string, title: string, model: string, saved: Record<string, string> = {}, details: CategoryDetails = {}): CategoryResolution {
  const name = category.replace(/\s+/g, "");
  const key = categoryChoiceKey(category, model);

  for (const k of [`model:${model}`, key]) {
    const row = saved[k] ? BY_CODE.get(saved[k]) : null;
    if (row) return { ok: true, info: toInfo(row, `사용자가 정해 둔 번호 ${row.code} (${row.path})`, PRESETS[name], key, details, model) };
  }

  const presetKey = PRESETS[name] ? name : /모자|햇|캡|비니|벙거지/.test(name) ? "모자" : /머플러|목도리|스카프|숄/.test(name) ? "머플러" : "";
  if (presetKey) {
    const preset = PRESETS[presetKey];
    const row = BY_CODE.get(preset.code) || { code: preset.code, path: presetKey };
    return { ok: true, info: toInfo(row, `기본 등록값 ${row.code} (${row.path})`, preset, key, details, model) };
  }

  // 2026-12-21 일반 방한·패션 장갑: 코드표 '패션잡화 → 장갑 → 여성장갑/남성장갑'(끝 이름이 '장갑'이 아니라서 자동으로 못 찾던 것). 상품명에 남성·남자가 있으면 남성, 아니면 여성.
  if (/^(방한|니트|털)?(벙어리)?장갑$/.test(name)) {
    const male = /남성|남자|맨즈|남여공용|남녀공용/.test(title.replace(/\s+/g, ""));
    const row = BY_CODE.get(male ? "4484" : "4486");
    if (row) return { ok: true, info: toInfo(row, `카테고리 '${category}' → 코드표 '${row.path}' 자동 선택 (${CODE_TABLE_SOURCE})`, undefined, key, details, model) };
  }

  const byName = candidatesFromName(name);
  const fashion = byName.filter(row => topOf(row.path) === "패션잡화");
  if (fashion.length === 1) {
    return { ok: true, info: toInfo(fashion[0], `카테고리 '${category}' → 코드표 '${fashion[0].path}' 자동 선택 (${CODE_TABLE_SOURCE})`, undefined, key, details, model) };
  }
  if (!fashion.length && byName.length === 1) {
    return { ok: true, info: toInfo(byName[0], `카테고리 '${category}' → 코드표 '${byName[0].path}' 자동 선택 (${CODE_TABLE_SOURCE})`, undefined, key, details, model) };
  }
  const candidates = sortCandidates(byName.length ? byName : []).slice(0, 8);
  const fromTitle = candidatesFromTitle(title).filter(row => !candidates.some(item => item.code === row.code));
  return { ok: false, key, label: key.startsWith("model:") ? `${model}(카테고리 '${category || "없음"}')` : `카테고리 '${category}'`, candidates: [...candidates, ...fromTitle].slice(0, 10) };
}
