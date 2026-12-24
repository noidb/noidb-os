// 2026-12-24 AI 편집 결과 대비·선명도 자동 보정(브라우저에서만 계산, AI 비용 0원).
// - 밝기(휘도)에만 S자 곡선을 적용해 색은 그대로 두고, 검정은 더 깊게, 중간 톤은 또렷하게 한다.
// - 밝은 쪽(흰 배경·각인 판의 밝은 부분)은 곡선을 걸지 않아 하얗게 날아가거나 배경이 회색이 되지 않는다.
// - 마지막에 휘도만 언샵 마스크로 선명하게 한다(색 번짐 없음, 후광은 제한).
export type EnhanceOptions = { contrast?: number; sharpen?: number };

const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * 0~1 밝기를 받아 보정한 밝기를 돌려준다.
 * 어두운 쪽은 눌러 깊게, 중간은 S자 대비, 밝은 금속 판(0.65~0.9)은 살짝 눌러 하얗게 날아간 판을 되살리고,
 * 0.94 이상(흰 배경·점 하이라이트)은 그대로 둔다.
 */
export function clarityCurve(t: number, contrast = 0.3): number {
  const sCurve = -contrast * Math.sin(2 * Math.PI * t) / (2 * Math.PI) * 1.0;
  const fadeTop = 1 - smooth(0.7, 0.93, t);
  const plate = smooth(0.55, 0.78, t) * (1 - smooth(0.86, 0.94, t)); // 밝은 금속 판 구간
  const out = t + sCurve * fadeTop - contrast * 0.18 * plate;
  return Math.max(0, Math.min(1, out));
}

export async function enhanceClarity(dataUrl: string, options: EnhanceOptions = {}): Promise<string> {
  const contrast = options.contrast ?? 0.3;
  const sharpen = options.sharpen ?? 0.8;
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("load"));
      element.src = dataUrl;
    });
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h) return dataUrl;
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return dataUrl;
    ctx.drawImage(image, 0, 0);
    const base = ctx.getImageData(0, 0, w, h);
    const px = base.data;
    // 1) 휘도 곡선(색 비율 유지)
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v += 1) lut[v] = clarityCurve(v / 255, contrast) * 255;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (y < 1) continue;
      const target = lut[Math.round(y)];
      const k = target / y;
      px[i] = Math.max(0, Math.min(255, r * k));
      px[i + 1] = Math.max(0, Math.min(255, g * k));
      px[i + 2] = Math.max(0, Math.min(255, b * k));
    }
    // 2) 휘도 언샵 마스크: 흐린 복사본과의 차이만 더한다(차이는 ±28로 제한해 후광 방지)
    if (sharpen > 0) {
      const blurCanvas = document.createElement("canvas");
      blurCanvas.width = w; blurCanvas.height = h;
      const bctx = blurCanvas.getContext("2d", { willReadFrequently: true });
      if (bctx) {
        const tmp = document.createElement("canvas");
        tmp.width = w; tmp.height = h;
        tmp.getContext("2d")!.putImageData(base, 0, 0);
        bctx.filter = `blur(${Math.max(1, Math.round(w / 900))}px)`;
        bctx.drawImage(tmp, 0, 0);
        const bl = bctx.getImageData(0, 0, w, h).data;
        for (let i = 0; i < px.length; i += 4) {
          const y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          const yb = 0.299 * bl[i] + 0.587 * bl[i + 1] + 0.114 * bl[i + 2];
          let d = (y - yb) * sharpen;
          if (Math.abs(d) < 2) continue; // 잔 노이즈는 키우지 않는다
          d = Math.max(-28, Math.min(28, d));
          // 이미 거의 흰 곳(배경·판)은 더 밝히지 않는다
          if (d > 0 && y > 235) d *= Math.max(0, (250 - y) / 15);
          px[i] = Math.max(0, Math.min(255, px[i] + d));
          px[i + 1] = Math.max(0, Math.min(255, px[i + 1] + d));
          px[i + 2] = Math.max(0, Math.min(255, px[i + 2] + d));
        }
      }
    }
    ctx.putImageData(base, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.95);
  } catch {
    return dataUrl;
  }
}
