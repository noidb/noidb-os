import * as XLSX from "xlsx";

/**
 * 2026-12-15 도매꾹 대량등록(엑셀 업로드) 파일 만들기.
 * 규칙은 별도 Claude 채팅(도매꾹 대량등록 자동화)의 build_multi.py 인수인계를 그대로 옮겼다.
 * 등록 성공한 파일(도매꾹_신규등록_5개통합_20261214.xls)과 같은 61칸·같은 글자 형식(모든 칸 문자열)으로 만든다.
 */

export const DOMEGGOOK_HEADERS = [
  "상품번호", "판매채널", "판매방식", "비공개상품", "상품명", "키워드", "카테고리고유번호", "원산지", "모델명", "제조사",
  "안전인증정보", "성인인증필요여부", "부피", "무게", "공급사상품코드", "대표이미지", "상품상세 / 상품정보",
  "상품상세 / 배송,교환,반품,A/S 정보", "상품상세 / 이벤트, 사은품 등 상품홍보", "상품상세 / 내 다른 판매상품 홍보",
  "상세이미지 사용 허용", "상세이미지 사용 허용 추가 텍스트", "상품정보제공고시 구분코드", "상품정보제공고시 세부항목",
  "거래조건에 관한 정보", "도매꾹 / 사업자전용상품", "도매꾹 / 판매단가", "도매꾹 / 최대판매수량", "도매꾹 / 배수단위판매",
  "도매꾹 / 가격흥정 허용", "도매매 / 판매단가", "도매매 / 최저판매준수가격", "도매매 / 추천판매준수가격",
  "주문옵션 / 사용여부", "주문옵션 / 유형", "주문옵션 / 옵션명", "주문옵션 / 옵션값", "주문옵션 / 도매꾹 옵션추가금액",
  "주문옵션 / 도매매 옵션추가금액", "주문옵션 / 재고 초기값", "재고수량", "과세유형", "판매자지급포인트", "배송방법",
  "전세계배송 가능", "통관고유부호", "배송준비기간", "도매꾹 / 배송비부과기준", "도매꾹 / 배송금액", "도매매 / 배송비부과기준",
  "도매매 / 배송금액", "묶음배송 설정", "반품배송지", "반품배송금액", "무료배송시 왕복부과", "상품등록기간", "즉시진열여부",
  "도매꾹 / 할인전단가", "도매매 / 할인전단가", "단위가격 \n사용여부 ", "단위가격정보",
] as const;

export const DOMEGGOOK_SHEET_NAME = "엑셀 업로드 데이터";

/** 고정값(인수인계 '작업 규칙'). */
export const DOMEGGOOK_FIXED = {
  origin: "수입산_아시아_중국",
  maker: "노이드비 협력사",
  material: "폴리에스터",
  stock: "200",
  shippingFee: "3000",
  shippingRule: "선결제:수량별비례",
  shippingAmount: "50:3000\n50:3000",
  addressCode: "SA0049372",
  minDomemaePrice: "9900",
  care: "세탁 시 손세탁 권장, 직사광선 피하기",
  warranty: "제품 이상 시 공정거래위원회 고시 소비자분쟁해결기준에 의거 보상",
  afterService: "노이드비 고객센터 (도매꾹 1대1 문의로 접수)",
  returnTerms: [
    "상품 수령 후 7일 이내 청약철회 가능(단순변심 시 왕복배송비 구매자 부담)",
    "상품 하자 시 교환/반품 배송비 판매자 부담, 환불은 반품 확인 후 3영업일 이내",
    "소비자분쟁해결기준(공정거래위원회 고시)에 따름",
    "도매꾹 이용약관에 따름",
  ],
};

/** 카테고리별 도매꾹 카테고리번호·포장·종류. 여기에 없는 카테고리는 파일을 만들지 않고 알려 준다. */
export const DOMEGGOOK_CATEGORY: Record<string, { code: string; volume: string; weight: string; kind: string }> = {
  모자: { code: "4479", volume: "20 x 20 x 5", weight: "150g", kind: "모자" },
  머플러: { code: "4512", volume: "20 x 60 x 5", weight: "150g", kind: "목도리/머플러" },
  목도리: { code: "4512", volume: "20 x 60 x 5", weight: "150g", kind: "목도리/머플러" },
};

export function domeggookCategory(category: string) {
  const key = category.replace(/\s+/g, "");
  if (DOMEGGOOK_CATEGORY[key]) return DOMEGGOOK_CATEGORY[key];
  if (/모자|햇|캡|비니|벙거지/.test(key)) return DOMEGGOOK_CATEGORY["모자"];
  if (/머플러|목도리|스카프|숄/.test(key)) return DOMEGGOOK_CATEGORY["머플러"];
  return null;
}

/** 상품명에서 '울' 글자 제거(겨울의 울은 남김), 이중 공백 정리. */
export function cleanDomeggookTitle(title: string) {
  return title.replace(/(?<!겨)울/g, "").replace(/\s+/g, " ").trim();
}

/** 치수 숫자 앞에 '약'을 붙이고(이미 있으면 그대로, 56~58은 앞에만) 끝에 오차 문구를 붙인다. */
export function domeggookSizeText(dimension: string) {
  const base = dimension.replace(/\s*\(재는 방법에 따라 약간의 오차가 있습니다\)\s*$/, "").replace(/\s+/g, " ").trim();
  if (!base) return "";
  const withAbout = base.replace(/(^|[^\d.~\-])(\d+(?:\.\d+)?)/g, (match, before: string, num: string, offset: number, whole: string) => {
    const preceding = whole.slice(0, offset + before.length);
    if (/약\s*$/.test(preceding)) return match;
    return `${before}${before && !/\s$/.test(before) ? " " : ""}약 ${num}`;
  });
  return `${withAbout.replace(/\s+/g, " ").trim()} (재는 방법에 따라 약간의 오차가 있습니다)`;
}

/** '5:3500, 50:3000, 100:2500' → '5:3500\n50:3000\n100:2500'. 형식이 틀리면 null. */
export function domeggookTierPrice(value: string) {
  const parts = value.split(/[,\n/]+/).map(part => part.replace(/\s+/g, "").replace(/,/g, "")).filter(Boolean);
  if (!parts.length) return null;
  const tiers: string[] = [];
  for (const part of parts) {
    const match = /^(\d+):(\d+)$/.exec(part.replace(/원$/, ""));
    if (!match) return null;
    tiers.push(`${Number(match[1])}:${Number(match[2])}`);
  }
  return tiers.join("\n");
}

/** 도매매 판매가 '3,000' → '1:3000'. */
export function domemaePrice(value: string) {
  const digits = value.replace(/[^\d]/g, "");
  return digits && Number(digits) > 0 ? `1:${Number(digits)}` : null;
}

/** 검색태그가 없으면 상품명 단어로 채운다(2026-12-15 사용자 선택). 최대 10개, 중복 제거. */
export function domeggookKeywords(tags: string, title: string) {
  const fromTags = tags.split(/[,\n#]+/).map(t => t.replace(/\s+/g, "").trim()).filter(Boolean);
  const source = fromTags.length ? fromTags : title.split(/\s+/).map(word => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(word => word.length >= 2);
  return { keywords: Array.from(new Set(source)).slice(0, 10).join(","), fromTitle: !fromTags.length };
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function driveImageUrl(fileId: string) {
  return `https://lh3.googleusercontent.com/d/${fileId}=s0`;
}

export type DomeggookModelInput = {
  model: string;
  category: string;
  title: string;
  tags: string;
  dimension: string;
  colors: string[];
  wholesalePrice: string;
  domemaePrice: string;
  /** 대표이미지(모델명_썸네일.jpg) 드라이브 파일 ID */
  thumbnailId: string;
  /** 상세 조각(모델명_01~NN.jpg) 드라이브 파일 ID, 순서대로 */
  detailIds: string[];
};

/** 상품정보고시 8항목(번호:내용). 내용에 콜론이 있으면 오류(도매꾹이 칸을 잘못 나눔). */
function noticeItems(kind: string, size: string) {
  return [kind, DOMEGGOOK_FIXED.material, size, DOMEGGOOK_FIXED.maker, "중국", DOMEGGOOK_FIXED.care, DOMEGGOOK_FIXED.warranty, DOMEGGOOK_FIXED.afterService];
}

const NOTICE_LABELS = ["종류", "소재", "치수", "제조자", "제조국", "취급시 주의사항", "품질보증기준", "A/S 책임자와 전화번호"];

export function buildDomeggookRow(input: DomeggookModelInput): string[] {
  const category = domeggookCategory(input.category);
  if (!category) throw new Error(`${input.model}: 도매꾹 카테고리번호가 정해지지 않은 카테고리입니다(${input.category}).`);
  const title = cleanDomeggookTitle(input.title);
  const size = domeggookSizeText(input.dimension);
  const items = noticeItems(category.kind, size);
  const colon = items.find(item => item.includes(":"));
  if (colon) throw new Error(`${input.model}: 상품정보고시에 콜론(:)이 있습니다 → '${colon}'`);
  const wholesale = domeggookTierPrice(input.wholesalePrice);
  if (!wholesale) throw new Error(`${input.model}: 도매꾹 판매가 형식이 올바르지 않습니다(${input.wholesalePrice}).`);
  const domemae = domemaePrice(input.domemaePrice);
  if (!domemae) throw new Error(`${input.model}: 도매매 판매가가 비어 있습니다.`);
  const { keywords } = domeggookKeywords(input.tags, title);
  const th = 'style="border:1px solid #ddd;padding:6px;background:#f5f5f5;width:30%"';
  const td = 'style="border:1px solid #ddd;padding:6px"';
  const detailHtml =
    `<div style="text-align:center;max-width:860px;margin:0 auto;font-family:sans-serif"><h2>${escapeHtml(title)}</h2>` +
    input.detailIds.map(id => `<img src="${driveImageUrl(id)}" style="width:100%;display:block" />`).join("") +
    `<table style="width:100%;border-collapse:collapse;margin-top:20px;font-size:14px">` +
    items.map((item, i) => `<tr><th ${th}>${NOTICE_LABELS[i]}</th><td ${td}>${escapeHtml(item)}</td></tr>`).join("") +
    `</table><p style="font-size:13px;color:#666">배송비 3,000원 / 반품배송비 3,000원 / 원산지 중국</p></div>`;
  const colors = input.colors.length ? input.colors : ["단일"];
  const zeros = colors.map(() => "0").join(",");
  const values: Record<string, string> = {
    "판매채널": "도매꾹,도매매",
    "판매방식": "직접판매",
    "비공개상품": "N",
    "상품명": title,
    "키워드": keywords,
    "카테고리고유번호": category.code,
    "원산지": DOMEGGOOK_FIXED.origin,
    "모델명": input.model,
    "제조사": DOMEGGOOK_FIXED.maker,
    "안전인증정보": "N",
    "성인인증필요여부": "N",
    "부피": category.volume,
    "무게": category.weight,
    "공급사상품코드": input.model,
    "대표이미지": driveImageUrl(input.thumbnailId),
    "상품상세 / 상품정보": detailHtml,
    "상세이미지 사용 허용": "Y",
    "상품정보제공고시 구분코드": "4",
    "상품정보제공고시 세부항목": items.map((item, i) => `${i + 1}:${item}`).join("\n"),
    "거래조건에 관한 정보": DOMEGGOOK_FIXED.returnTerms.map((item, i) => `${i + 1}:${item}`).join("\n"),
    "도매꾹 / 사업자전용상품": "N",
    "도매꾹 / 판매단가": wholesale,
    "도매꾹 / 배수단위판매": "N",
    "도매꾹 / 가격흥정 허용": "N",
    "도매매 / 판매단가": domemae,
    "도매매 / 최저판매준수가격": DOMEGGOOK_FIXED.minDomemaePrice,
    "주문옵션 / 사용여부": "Y",
    "주문옵션 / 유형": "조합형",
    "주문옵션 / 옵션명": "색상",
    "주문옵션 / 옵션값": colors.join(","),
    "주문옵션 / 도매꾹 옵션추가금액": zeros,
    "주문옵션 / 도매매 옵션추가금액": zeros,
    "주문옵션 / 재고 초기값": DOMEGGOOK_FIXED.stock,
    "과세유형": "과세",
    "배송방법": "택배",
    "배송준비기간": "2",
    "도매꾹 / 배송비부과기준": DOMEGGOOK_FIXED.shippingRule,
    "도매꾹 / 배송금액": DOMEGGOOK_FIXED.shippingAmount,
    "도매매 / 배송비부과기준": DOMEGGOOK_FIXED.shippingRule,
    "도매매 / 배송금액": DOMEGGOOK_FIXED.shippingAmount,
    "묶음배송 설정": DOMEGGOOK_FIXED.addressCode,
    "반품배송지": DOMEGGOOK_FIXED.addressCode,
    "반품배송금액": DOMEGGOOK_FIXED.shippingFee,
    "무료배송시 왕복부과": "N",
    "상품등록기간": "365",
    "즉시진열여부": "Y",
  };
  const row = DOMEGGOOK_HEADERS.map(header => values[header] ?? "");
  // 엑셀(xls) 한 칸에 너무 긴 글자는 파일이 깨진다(한글 포함 약 4,000자). 상세 사진이 너무 많을 때 미리 막는다.
  const tooLong = row.findIndex(cell => cell.length > 4000);
  if (tooLong >= 0) throw new Error(`${input.model}: '${DOMEGGOOK_HEADERS[tooLong]}' 칸이 너무 깁니다(${row[tooLong].length}자). 상세 조각 수를 줄여 주세요.`);
  return row;
}

/** 도매꾹 업로드용 .xls(BIFF8) 파일. 모든 칸을 문자열로 넣는다(성공 파일과 같은 형식). */
export function buildDomeggookXls(rows: string[][]): Buffer {
  const sheet = XLSX.utils.aoa_to_sheet([Array.from(DOMEGGOOK_HEADERS), ...rows]);
  for (const key of Object.keys(sheet)) {
    const cell = (sheet as Record<string, XLSX.CellObject>)[key];
    if (!key.startsWith("!") && cell) { cell.t = "s"; cell.v = String(cell.v ?? ""); }
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, DOMEGGOOK_SHEET_NAME);
  // bookSST: 긴 글자(상세 HTML)를 255자에서 자르지 않으려면 공유 문자열표를 써야 한다.
  return XLSX.write(book, { type: "buffer", bookType: "biff8", bookSST: true }) as Buffer;
}

export function domeggookDateStamp(date = new Date()) {
  return date.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }).replace(/-/g, "");
}
