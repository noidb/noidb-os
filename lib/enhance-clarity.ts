// 2026-12-24 AI 편집 결과 대비·선명도 자동 보정(브라우저에서만 계산, AI 비용 0원).
// - 밝기(휘도)에만 S자 곡선을 적용해 색은 그대로 두고, 검정은 더 깊게, 중간 톤은 또렷하게 한다.
// - 밝은 쪽(흰 배경·각인 판의 밝은 부분)은 곡선을 걸지 않아 하얗게 날아가거나 배경이 회색이 되지 않는다.
// - 마지막에 휘도만 언샵 마스크로 선명하게 한다(색 번짐 없음, 후광은 제한).
export type EnhanceOptions = { contrast?: number; sharpen?: number; sparkle?: boolean; deepBlack?: boolean; cleanWhite?: boolean };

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

/** 2026-12-24 어두운 무채색(회색으로 뜬 검정)을 진짜 검정 쪽으로 내리는 곡선. 0.42 아래만 움직이고 위쪽(은색·각인·흰 배경)은 그대로다. */
export function blackToe(t: number): number {
  const knee = 0.42;
  if (t >= knee) return t;
  return t * Math.pow(t / knee, 1.35);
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
    // 2026-12-24 흰 배경 맑게: 사진 가장자리에서 이어지는 '밝고 색 없는' 영역(=배경)만 찾아 더 하얗게 올린다.
    // 은색 판·각인은 가장자리와 이어지지 않아 건드리지 않고, 부드러운 접지 그림자(어두운 쪽)는 그대로 둔다.
    let bgMask: Uint8Array | null = null;
    if (options.cleanWhite !== false) {
      const near = new Uint8Array(w * h);
      for (let i = 0, n = 0; i < px.length; i += 4, n += 1) {
        const r = px[i], g = px[i + 1], b = px[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 0 && 0.299 * r + 0.587 * g + 0.114 * b >= 178 && (mx - mn) / mx <= 0.14) near[n] = 1;
      }
      const seen = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      let head = 0, tail = 0;
      // 2026-12-28 배경에서 은색 금속 안으로 번져 하얗게 뜨던 문제: 밝기가 갑자기 바뀌는 곳(상품 가장자리)은 넘어가지 않는다.
      const luma = (n: number) => 0.299 * px[n * 4] + 0.587 * px[n * 4 + 1] + 0.114 * px[n * 4 + 2];
      const push = (n: number, from = -1) => { if (near[n] && !seen[n] && (from < 0 || Math.abs(luma(n) - luma(from)) <= 7)) { seen[n] = 1; queue[tail++] = n; } };
      for (let x = 0; x < w; x += 1) { push(x); push((h - 1) * w + x); }
      for (let y = 0; y < h; y += 1) { push(y * w); push(y * w + w - 1); }
      while (head < tail) {
        const n = queue[head++]; const x = n % w; const y = (n - x) / w;
        if (x > 0) push(n - 1, n); if (x < w - 1) push(n + 1, n); if (y > 0) push(n - w, n); if (y < h - 1) push(n + w, n);
      }
      // 배경이 사진의 일부(5%~99%)일 때만 쓴다(전체가 하얀 사진 등은 건드리지 않음)
      if (tail > w * h * 0.05 && tail < w * h * 0.99) bgMask = seen;
    }
    const deepBlack = options.deepBlack !== false;
    const toeLut = new Float32Array(256);
    for (let v = 0; v < 256; v += 1) toeLut[v] = blackToe(lut[v] / 255) * 255;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (y < 1) continue;
      let target = lut[Math.round(y)];
      if (bgMask && bgMask[i >> 2]) {
        const t01 = y / 255;
        target = (t01 + (1 - t01) * 0.7 * smooth(0.7, 0.9, t01)) * 255;
      } else if (deepBlack) {
        // 색이 있는 어두운 부분(네이비·와인 등)은 건드리지 않고, 무채색에 가까운 어두운 부분만 검정으로 내린다
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const sat = mx > 0 ? (mx - mn) / mx : 0;
        const w = 1 - smooth(0.25, 0.5, sat);
        target = target + (toeLut[Math.round(y)] - target) * w;
      }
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
    if (options.sparkle !== false) addSparkles(ctx, base, w, h, bgMask);
    return canvas.toDataURL("image/jpeg", 0.95);
  } catch {
    return dataUrl;
  }
}

/**
 * 큐빅·금속의 아주 밝고 작은 점(주변보다 훨씬 밝은 뾰족한 점)을 찾아 그 자리에만 작은 십자 반짝임을 얹는다.
 * 넓게 밝은 곳(흰 배경·천)은 '주변보다 밝은 점'이 아니라서 찾지 않는다. 최대 8곳, 점 크기에 맞춘 작은 크기만 쓴다.
 */
function addSparkles(ctx: CanvasRenderingContext2D, data: ImageData, w: number, h: number, background: Uint8Array | null) {
  const px = data.data;
  const cell = Math.max(6, Math.round(w / 70));
  const lum = (i: number) => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  const around = Math.max(4, Math.round(w / 220));
  const peaks: Array<{ x: number; y: number; score: number }> = [];
  for (let cy = 0; cy < h; cy += cell) {
    for (let cx = 0; cx < w; cx += cell) {
      let best = 0, bx = -1, by = -1;
      for (let y = cy; y < Math.min(h, cy + cell); y += 1) {
        for (let x = cx; x < Math.min(w, cx + cell); x += 1) {
          const v = lum((y * w + x) * 4);
          if (v > best) { best = v; bx = x; by = y; }
        }
      }
      // 2026-12-28 흰 배경 위 은색에도 반짝임이 보이도록: 배경이 아닌 점만 고르고 기준을 조금 낮춘다.
      if (best < 228 || bx < 0 || background?.[by * w + bx]) continue;
      // 둘레(반지름 around*2) 평균과 비교: 주변이 어두울수록 '반짝이는 점'
      let sum = 0, count = 0;
      const rr = around * 2;
      for (let a = 0; a < 8; a += 1) {
        const ang = (a * Math.PI) / 4;
        const x = Math.round(bx + Math.cos(ang) * rr), y = Math.round(by + Math.sin(ang) * rr);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        sum += lum((y * w + x) * 4); count += 1;
      }
      if (!count) continue;
      const score = best - sum / count;
      if (score > 40) peaks.push({ x: bx, y: by, score });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  const chosen: typeof peaks = [];
  for (const peak of peaks) {
    if (chosen.length >= 6) break;
    if (chosen.every(other => Math.hypot(other.x - peak.x, other.y - peak.y) > cell * 3)) chosen.push(peak);
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const peak of chosen) {
    const len = Math.max(5, Math.min(w / 110, around * 2 + peak.score / 30));
    const glow = ctx.createRadialGradient(peak.x, peak.y, 0, peak.x, peak.y, len * 0.45);
    glow.addColorStop(0, "rgba(255,255,255,0.35)");
    glow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(peak.x - len, peak.y - len, len * 2, len * 2);
    ctx.lineCap = "round";
    for (const [dx, dy, scale] of [[1, 0, 1], [0, 1, 1], [0.7, 0.7, 0.55], [0.7, -0.7, 0.55]] as Array<[number, number, number]>) {
      const l = len * scale;
      const g = ctx.createLinearGradient(peak.x - dx * l, peak.y - dy * l, peak.x + dx * l, peak.y + dy * l);
      g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(0.5, "rgba(255,255,255,0.7)"); g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.strokeStyle = g;
      ctx.lineWidth = Math.max(1, len / 9);
      ctx.beginPath(); ctx.moveTo(peak.x - dx * l, peak.y - dy * l); ctx.lineTo(peak.x + dx * l, peak.y + dy * l); ctx.stroke();
    }
  }
  ctx.restore();
}
