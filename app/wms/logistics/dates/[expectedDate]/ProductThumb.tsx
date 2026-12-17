"use client";

import { useState } from "react";
import type { ProductCatalogItem } from "@/lib/wms/product-catalog";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { wmsColors } from "@/lib/wms/ui-tokens";

/**
 * SKU리스트 화면 2종(sku-list, sku-summary) 공용 제품 썸네일.
 * 2026-12-17 사용자 확정: 구글시트(제품DB 이미지 칸) 사진만 보여 준다. 사진이 없거나 안 열리면 드라이브에서
 * 추정한 사진을 대신 띄우지 않고 '이미지 없음'만 보인다(잘못된 사진 → 잘못된 출고 방지).
 * 사진·'이미지 없음' 칸을 누르면 '상품정보 확인·수정' 화면이 열려 바로 시트 사진을 고칠 수 있다.
 */
/** 발주제품보기 목록용 큰 사진 크기(2026-10-22): PC는 116px, 좁은 화면은 84px까지 줄어든다. */
export const LARGE_THUMB = "clamp(84px, 24vw, 116px)";

export default function ProductThumb({ catalog, skuId, alt, size = "64px" }: { catalog?: ProductCatalogItem; skuId: string; alt: string; size?: string }) {
  const sheetUrl = getWmsDisplayImageUrl(catalog?.imageUrl);
  const [failed, setFailed] = useState(false);
  const editHref = `/wms/products/${encodeURIComponent(skuId)}`;

  if (!sheetUrl || failed) {
    return <a href={editHref} title="사진 넣으러 가기" style={{ width: size, height: size, borderRadius: "10px", background: "#f2f2f2", fontSize: "11px", color: wmsColors.muted, display: "grid", placeItems: "center", textDecoration: "none", textAlign: "center", lineHeight: 1.3 }}>이미지 없음<br />눌러서 넣기</a>;
  }
  return (
    <a href={editHref} title="상품정보 확인·사진 수정" style={{ lineHeight: 0 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={sheetUrl}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        style={{ width: size, height: size, objectFit: "cover", borderRadius: "10px", display: "block", background: "#f2f2f2" }}
      />
    </a>
  );
}
