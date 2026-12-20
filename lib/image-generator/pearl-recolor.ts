import sharp from "sharp";

/**
 * 2026-12-20 편집 뒤 진주 색 후보정. AI 지시만으로 기준 색이 안 맞을 때, 진주(둥근 덩어리)에만 색을 옮긴다.
 * 진주 위치는 비전 모델이 준 대략의 원(0~1 비율)을 가장자리 선이 가장 뚜렷한 원으로 맞춘 뒤 쓰고,
 * 원이 확실하지 않거나(가장자리·안쪽 대비가 약함, 안쪽에 금색·채도 높은 색이 많음) 하면 그 원은 건너뛴다.
 * 색은 원 안쪽 평균색 → 목표색 만큼 RGB를 더해 옮기므로 밝은 하이라이트·그림자 질감은 남는다(하이라이트는 이동량을 줄임).
 */
export type NormCircle = { cx: number; cy: number; r: number };
export type RecolorResult = { buffer: Buffer; applied: number; skipped: number };

function hexToRgb(hex: string) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}
function satOf(r: number, g: number, b: number) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}
function isGold(r: number, g: number, b: number) {
  return satOf(r, g, b) > 0.3 && r > b + 30 && g > b + 15;
}

export async function recolorPearls(input: Buffer, circles: NormCircle[], targetHex: string): Promise<RecolorResult | null> {
  const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  if (ch !== 3) return null;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
  const at = (x: number, y: number) => {
    const xi = Math.min(W - 1, Math.max(0, Math.round(x))), yi = Math.min(H - 1, Math.max(0, Math.round(y)));
    return lum[yi * W + xi];
  };
  const ringScore = (cx: number, cy: number, r: number, d: number) => {
    let sum = 0;
    const n = 72;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      sum += Math.abs(at(cx + (r + d) * ca, cy + (r + d) * sa) - at(cx + (r - d) * ca, cy + (r - d) * sa));
    }
    return sum / n;
  };
  const target = hexToRgb(targetHex);
  const out = Buffer.from(data);
  let applied = 0, skipped = 0;
  for (const c of circles) {
    const r0 = c.r * W, cx0 = c.cx * W, cy0 = c.cy * H;
    if (!(r0 > W * 0.02 && r0 < W * 0.35)) { skipped++; continue; }
    // 대략의 원 주변에서 가장자리 선이 가장 뚜렷한 원을 찾는다.
    let best = { s: -1, cx: cx0, cy: cy0, r: r0 };
    const stepC = Math.max(1, Math.round(W * 0.008));
    for (let dx = -W * 0.08; dx <= W * 0.08; dx += stepC) {
      for (let dy = -W * 0.08; dy <= W * 0.08; dy += stepC) {
        for (let f = 0.75; f <= 1.25; f += 0.025) {
          const r = r0 * f;
          const s = ringScore(cx0 + dx, cy0 + dy, r, Math.max(2, r * 0.04));
          if (s > best.s) best = { s, cx: cx0 + dx, cy: cy0 + dy, r };
        }
      }
    }
    const inner = ringScore(best.cx, best.cy, best.r * 0.6, Math.max(2, best.r * 0.04));
    if (best.s < 3 || best.s < inner * 1.4) { skipped++; continue; }
    // 안쪽 평균색(금색·채도 높은 색 제외)과 확신 검사.
    let n = 0, total = 0, sr = 0, sg = 0, sb = 0;
    const ri = best.r * 0.8;
    for (let y = Math.max(0, Math.floor(best.cy - ri)); y <= Math.min(H - 1, Math.ceil(best.cy + ri)); y++) {
      for (let x = Math.max(0, Math.floor(best.cx - ri)); x <= Math.min(W - 1, Math.ceil(best.cx + ri)); x++) {
        if ((x - best.cx) ** 2 + (y - best.cy) ** 2 > ri * ri) continue;
        total++;
        const o = (y * W + x) * 3;
        const R = data[o], G = data[o + 1], B = data[o + 2];
        if (isGold(R, G, B) || satOf(R, G, B) > 0.3) continue;
        n++; sr += R; sg += G; sb += B;
      }
    }
    if (total === 0 || n / total < 0.7) { skipped++; continue; }
    const mean = [sr / n, sg / n, sb / n];
    const shift = target.map((t, i) => t - mean[i]);
    const reach = best.r + 2;
    for (let y = Math.max(0, Math.floor(best.cy - reach)); y <= Math.min(H - 1, Math.ceil(best.cy + reach)); y++) {
      for (let x = Math.max(0, Math.floor(best.cx - reach)); x <= Math.min(W - 1, Math.ceil(best.cx + reach)); x++) {
        const dist = Math.hypot(x - best.cx, y - best.cy);
        const w = Math.min(1, Math.max(0, (best.r + 1 - dist) / 2.5));
        if (w <= 0) continue;
        const o = (y * W + x) * 3;
        const R = out[o], G = out[o + 1], B = out[o + 2];
        if (isGold(R, G, B)) continue;
        const L = lum[y * W + x] / 255;
        // 아주 밝은 하이라이트는 이동량을 줄여 반짝임을 남긴다.
        const keep = 1 - 0.6 * Math.min(1, Math.max(0, (L - 0.97) / 0.03));
        for (let k = 0; k < 3; k++) out[o + k] = Math.max(0, Math.min(255, Math.round(out[o + k] + shift[k] * w * keep)));
      }
    }
    applied++;
  }
  if (!applied) return { buffer: input, applied: 0, skipped };
  const buffer = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  return { buffer, applied, skipped };
}
