import path from "path";
import type { ExportPayload, SkuRow } from "./types";
export { formatCoupangOptionName } from "../coupang-option-name";

export const ALT_TEXT_FOOTER =
  "저희 악세사리는 일반 악세사리에 비해 변색과 알러지가 적고\n심플하면서도 개성있는 감각있는 디자인이 특징입니다.\n아름다운 컬러와 디자인, 가격 또한 훌륭합니다.\n사랑하는 사람에게 선물하세요";

export function colorCode(option: string) {
  const normalized = option.trim().toLowerCase();
  const codes: string[] = [];
  if (normalized.includes("로즈") || normalized.includes("rose gold") || normalized.includes("rosegold")) codes.push("RG");
  else if (normalized.includes("골드") || normalized.includes("gold")) codes.push("GO");
  else if (normalized.includes("실버") || normalized.includes("silver")) codes.push("SI");
  if ((normalized.includes("화이트") || normalized.includes("white")) && !codes.includes("WH")) codes.push("WH");
  if ((normalized.includes("블랙") || normalized.includes("black")) && !codes.includes("BK")) codes.push("BK");
  if (codes.length) return codes.join("");
  // 2026-10-23 사용자 지침: 색상 이름은 정해진 영문 코드로 (그 외 색상도 한글 두 글자 대신 코드로)
  const others: [RegExp, string][] = [
    [/레드|빨강|red/, "RD"], [/핑크|pink/, "PK"], [/블루|파랑|blue/, "BL"], [/그린|초록|green/, "GR"],
    [/퍼플|보라|purple/, "PP"], [/브라운|brown/, "BR"], [/베이지|beige/, "BE"], [/네이비|navy/, "NV"],
    [/그레이|회색|gray|grey/, "GY"], [/아이보리|ivory/, "IV"], [/민트|mint/, "MT"]
  ];
  const other = others.find(([pattern]) => pattern.test(normalized));
  if (other) return other[1];
  return normalized.replace(/[^a-z0-9가-힣]/g, "").slice(0, 2).toUpperCase() || "OP";
}

export function ringSizeNumber(size: string) {
  return size.replace(/[^0-9]/g, "");
}

export function sizeOptionCodes(sizes: string[]) {
  const used = new Set<string>();
  return sizes.map((size, index) => {
    const numeric = ringSizeNumber(size);
    const base = numeric || colorCode(size) || `SZ${index + 1}`;
    let code = base;
    let suffix = 2;
    while (used.has(code)) code = `${base}${suffix++}`;
    used.add(code);
    return code;
  });
}

export function splitList(value: string) {
  return value
    .split(/[,，]/)
    .map(v => v.trim())
    .filter(Boolean);
}

export function buildSkuRows(payload: {
  model: string;
  product: Pick<ExportPayload["product"], "category" | "colors" | "sizes">;
}): SkuRow[] {
  const { product, model } = payload;
  const colors = [...new Set(splitList(product.colors))];
  const sizes = [...new Set(splitList(product.sizes))];
  // 2026-12-11 사용자 확정: 사이즈 숫자는 사이즈 옵션이 실제로 여러 개일 때만 모델SKU에 붙인다.
  // 모든 옵션이 같은 사이즈(예: 16~21cm 하나)면 붙이지 않는다(wb011425SI1621 같은 불필요한 꼬리 방지).
  const useSizeCombo = sizes.length >= 2;
  const sizeCodes = sizeOptionCodes(sizes);

  const rows: SkuRow[] = [];
  for (const color of colors) {
    const code = colorCode(color);
    if (useSizeCombo && sizes.length) {
      for (let sizeIndex = 0; sizeIndex < sizes.length; sizeIndex++) {
        const size = sizes[sizeIndex];
        const sku = `${model}${code}${sizeCodes[sizeIndex]}`;
        rows.push({
          color,
          size,
          colorCode: code,
          sku,
          thumbFile: `${sku}.jpg`,
          detailFile: `${model}.jpg`,
          labelFile: `라벨_${model}.jpg`,
        });
      }
    } else {
      const sku = `${model}${code}`;
      rows.push({
        color,
        size: sizes[0] || "",
        colorCode: code,
        sku,
        thumbFile: `${sku}.jpg`,
        detailFile: `${model}.jpg`,
        labelFile: `라벨_${model}.jpg`,
      });
    }
  }
  const generated = new Set<string>();
  rows.forEach(row => {
    if (generated.has(row.sku)) throw new Error(`모델SKU가 중복 생성되었습니다: ${row.sku}`);
    generated.add(row.sku);
  });
  return rows;
}

export function templateFileForCategory(category: string) {
  if (category === "귀걸이" || category === "피어싱") return "귀걸이(피어싱).xlsx";
  if (category === "목걸이") return "목걸이.xlsx";
  if (category === "반지") return "반지.xlsx";
  if (category === "발찌") return "발찌.xlsx";
  if (category === "팔찌") return "팔찌.xlsx";
  return null;
}

export function templatesDir() {
  return path.join(process.cwd(), "templates");
}

export function categoryPath(category: string, gender: string) {
  const g = gender === "남성" ? "남성" : gender === "남녀공용" ? "남녀공용" : "여성";

  const map: Record<string, Record<string, string>> = {
    반지: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>반지>여성패션반지 (71594)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>반지>남성패션반지 (71641)",
      남녀공용: "패션의류잡화>여성패션>여성쥬얼리>반지>여성패션반지 (71594)",
    },
    귀걸이: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>귀걸이>여성패션귀걸이 (71579)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>귀걸이>남성패션귀걸이 (71627)",
      남녀공용: "패션의류잡화>유니섹스/남녀공용 패션>공용 쥬얼리>귀걸이>남녀공용패션귀걸이 (71659)",
    },
    피어싱: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>귀걸이>여성피어싱 (109077)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>귀걸이>남성피어싱 (109019)",
      남녀공용: "패션의류잡화>유니섹스/남녀공용 패션>공용 쥬얼리>남녀공용피어싱 (79358)",
    },
    목걸이: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>목걸이/팬던트>여성패션목걸이 (71586)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>목걸이/팬던트>남성패션목걸이 (71633)",
      남녀공용: "패션의류잡화>유니섹스/남녀공용 패션>공용 쥬얼리>목걸이/팬던트>남녀공용패션목걸이 (71665)",
    },
    팔찌: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>팔찌/발찌>여성패션팔찌 (71601)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>팔찌/발찌>남성패션팔찌 (71648)",
      남녀공용: "패션의류잡화>유니섹스/남녀공용 패션>공용 쥬얼리>팔찌/발찌>남녀공용패션 팔찌 (71680)",
    },
    발찌: {
      여성: "패션의류잡화>여성패션>여성쥬얼리>팔찌/발찌>여성패션발찌 (71607)",
      남성: "패션의류잡화>남성패션>남성쥬얼리>팔찌/발찌>남성패션발찌 (71654)",
      남녀공용: "패션의류잡화>유니섹스/남녀공용 패션>공용 쥬얼리>팔찌/발찌>남녀공용패션발찌 (71686)",
    },
  };

  return map[category]?.[g] || map[category]?.["여성"] || "";
}

export function genderTarget(gender: string) {
  if (gender === "남성") return "남성용";
  if (gender === "남녀공용") return "남녀공용";
  return "여성용";
}

export function kindLabel(gender: string, category: string) {
  // 카테고리 이름에 성별이 이미 들어 있으면(예: 여성모자) 한 번 더 붙이지 않는다.
  const name = String(category || "").trim();
  if (!gender || name.startsWith(gender)) return name;
  return `${gender} ${name}`;
}

/**
 * 2026-11-13 구글시트의 여러 줄 칸을 복사해 붙여넣으면 앞뒤에 큰따옴표(")가 붙어 온다.
 * 치수 칸 앞뒤에 감싸진 따옴표(직선·둥근 따옴표)만 지우고 안쪽 글자는 그대로 둔다.
 */
export function stripWrappingQuotes(value: string) {
  return String(value ?? "").replace(/^[\s"“”]+/u, "").replace(/[\s"“”]+$/u, "");
}

export function dimensionText(product: ExportPayload["product"]) {
  const pasted = stripWrappingQuotes(product.dimension || "");
  if (pasted) return pasted;
  const sizes = product.sizes || "";
  if (product.category === "반지") {
    return `반지너비 약 1cm, 한국사이즈 ${sizes || "9호,11호,14호,17호,20호,22호,25호"}`;
  }
  if (sizes) return `${product.category} 사이즈 ${sizes}`;
  return "Free";
}

export function supplyPrice(salePrice: number) {
  return Math.round(salePrice * 0.58);
}

export function costWithVat(costPrice: number) {
  return Math.round(costPrice * 1.1);
}

export function msrpPrice(salePrice: number) {
  return Math.ceil((salePrice * 1.5) / 1000) * 1000;
}

/** 2026-11-04 사용자 지침: 이미지 대체 텍스트에는 상품명만 넣는다(예전 '악세사리' 안내 문구 삭제). */
export function altText(title: string) {
  return String(title || "").trim();
}

export function supplierLabel(supplier: string, gender: string) {
  void gender;
  const normalized = String(supplier || "").trim()
    .replace(/\s*\((?:여성|남성|여자|남자|남녀공용)\)\s*$/u, "")
    .trim();
  if (!normalized || /^(?:부산|여성 거래처|남성 거래처|공용 거래처|공용거래처)$/u.test(normalized)) {
    return "비에이블리";
  }
  return normalized === "프리스타일" ? "비에이블리" : normalized;
}

export function detectStone(keyword: string) {
  if (/큐빅|지르콘|cz/i.test(keyword)) return "큐빅";
  if (/진주|펄/i.test(keyword)) return "진주";
  if (/다이아/i.test(keyword)) return "다이아몬드";
  return "";
}

export function parseNumber(value: string) {
  const n = Number(String(value).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}
