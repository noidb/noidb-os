"use client";

import { useEffect, useState } from "react";
import type { ProductCatalogItem } from "@/lib/wms/product-catalog";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { wmsColors } from "@/lib/wms/ui-tokens";

/**
 * SKU리스트 화면 2종(sku-list, sku-summary) 공용 제품 썸네일.
 * 2026-12-17 사용자 확정: 구글시트(제품DB 이미지 칸) 사진만 보여 준다. 사진이 없거나 안 열리면 드라이브에서
 * 추정한 사진을 대신 띄우지 않고 '이미지 없음'만 보인다(잘못된 사진 → 잘못된 출고 방지).
 * 2026-12-22: 사진을 누르면 제품정보로 가지 않고 크게 확대해서 보여 준다(닫기: 바깥 클릭·X·ESC).
 * 제품정보 이동은 SKU 번호를 누르면 된다(ProductInfo). 사진이 없을 땐 '이미지 없음' 칸이 수정 화면으로 간다.
 */
/** 발주제품보기 목록용 큰 사진 크기(2026-10-22): PC는 116px, 좁은 화면은 84px까지 줄어든다. */
export const LARGE_THUMB = "clamp(84px, 24vw, 116px)";

export default function ProductThumb({ catalog, skuId, alt, size = "64px" }: { catalog?: ProductCatalogItem; skuId: string; alt: string; size?: string }) {
  const sheetUrl = getWmsDisplayImageUrl(catalog?.imageUrl);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const editHref = `/wms/products/${encodeURIComponent(skuId)}`;

  if (!sheetUrl || failed) {
    return <a href={editHref} title="사진 넣으러 가기" style={{ width: size, height: size, borderRadius: "10px", background: "#f2f2f2", fontSize: "11px", color: wmsColors.muted, display: "grid", placeItems: "center", textDecoration: "none", textAlign: "center", lineHeight: 1.3 }}>이미지 없음<br />눌러서 넣기</a>;
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="눌러서 크게 보기" style={{ lineHeight: 0, padding: 0, border: 0, background: "none", cursor: "zoom-in" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={sheetUrl}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          style={{ width: size, height: size, objectFit: "cover", borderRadius: "10px", display: "block", background: "#f2f2f2" }}
        />
      </button>
      {open && <Lightbox src={sheetUrl} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={alt} onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.82)", display: "grid", placeItems: "center", padding: "16px", cursor: "zoom-out" }}>
      <button type="button" onClick={onClose} aria-label="닫기" style={{ position: "fixed", top: "12px", right: "14px", width: "44px", height: "44px", borderRadius: "22px", border: 0, background: "#fff", fontSize: "22px", fontWeight: 700, cursor: "pointer" }}>×</button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} onClick={event => event.stopPropagation()} style={{ maxWidth: "min(96vw, 1000px)", maxHeight: "90vh", objectFit: "contain", borderRadius: "10px", background: "#fff", cursor: "default" }} />
    </div>
  );
}
