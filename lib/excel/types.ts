export type ExportProduct = {
  supplier: string;
  category: string;
  gender: string;
  material: string;
  colors: string;
  sizes: string;
  modelNo: string;
  warehouse: string;
  replacementSku: string;
  keyword: string;
  dimension: string;
  cost: string;
  price: string;
  /** 카테고리 전용 쿠팡 양식 칸(칸 이름 → 값). 화면 '카테고리 전용 칸'에서 상품마다 고친 값. */
  extraFields?: Record<string, string>;
  /** 색상옵션 → 쿠팡 '색상계열' 값(상품마다 고친 것). 없으면 색상 이름으로 자동 선택. */
  colorFamilies?: Record<string, string>;
  /** 2026-12-15 코드표에 없는 색상에 사용자가 정한 영문 약자(색상 이름 → 코드). 서버가 모델SKU를 만들 때 쓴다. */
  colorCodes?: Record<string, string>;
  /** 2026-12-20 실제로 없는 옵션 조합("색상|사이즈"). 칸·모델SKU·시트·견적서·파일에서 뺀다. */
  excludedOptions?: string[];
};

export type ExportPayload = {
  product: ExportProduct;
  model: string;
  title: string;
  tags: string;
  /** Extra image filenames list */
  additionalImages?: string[];
  /** Comma-joined extras for one cell: wr0001-01.jpg,wr0001-02.jpg,wr0001-03.jpg */
  additionalImagesCsv?: string;
  sourcingUrl?: string;
  /** 색상 옵션명 → 실제 썸네일 data URL */
  optionImages?: Record<string, string>;
  /** 모델SKU → 실제 썸네일. 명시된 경우 색상 이미지로 대체하지 않습니다. */
  skuImages?: Record<string, string>;
};

export type SkuRow = {
  color: string;
  size: string;
  colorCode: string;
  sku: string;
  thumbFile: string;
  detailFile: string;
  labelFile: string;
};
