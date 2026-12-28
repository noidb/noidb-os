import sharp from "sharp";

/**
 * AI 편집 뒤 상품 색 원본 복원(2026-12-29). AI를 다시 부르지 않고 계산만 한다.
 * 1) 원본의 상품 영역이 결과의 어디로 갔는지 윤곽선 일치로 찾고(조금 옮겨지거나 커져도 됨)
 * 2) 주변(피부·배경) 색과 다른 픽셀만 상품으로 골라
 * 3) 상품 픽셀의 평균 색·밝기를 원본에 맞춘다. 피부·배경 픽셀은 건드리지 않는다.
 * 조금이라도 불확실하면 null(=결과 그대로).
 */
type Box = [number, number, number, number]; // 원본 기준 0~1000
type Img = { data: Buffer; w: number; h: number };

async function load(input: Buffer, width?: number, height?: number): Promise<Img> {
  let s = sharp(input).rotate().removeAlpha().toColourspace("srgb");
  if (width && height) s = s.resize(width, height, { fit: "fill" });
  const { data, info } = await s.raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

const LINEAR = Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const labF = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
function toLab(r: number, g: number, b: number): [number, number, number] {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const x = labF((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = labF(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = labF((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function toRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (f: number) => (f ** 3 > 0.008856 ? f ** 3 : (f - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047, y = inv(fy), z = inv(fz) * 1.08883;
  const gamma = (c: number) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
  return [gamma(3.2406 * x - 1.5372 * y - 0.4986 * z), gamma(-0.9689 * x + 1.8758 * y + 0.0415 * z), gamma(0.0557 * x - 0.204 * y + 1.057 * z)];
}

function edges(img: Img) {
  const { data, w, h } = img;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    out[i] = Math.min(80, Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + w] - lum[i - w]));
  }
  return out;
}

type Fit = { score: number; scale: number; dx: number; dy: number };

/** 원본 상품 영역 (x0,y0)-(x1,y1)이 결과에서는 p' = (p - 영역 중심) * scale + 중심 + (dx,dy) 위치라고 보고 가장 잘 맞는 값을 찾는다. */
function register(src: Img, dst: Img, x0: number, y0: number, x1: number, y1: number): Fit {
  const a = edges(src), b = edges(dst), W = src.w;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const points: Array<[number, number, number]> = [];
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) points.push([x - cx, y - cy, a[y * W + x]]);
  const mean = points.reduce((s, p) => s + p[2], 0) / points.length;
  const norm = Math.sqrt(points.reduce((s, p) => s + (p[2] - mean) ** 2, 0));
  const score = (scale: number, dx: number, dy: number, step: number) => {
    let n = 0, sb = 0, sbb = 0, sab = 0, sa = 0, saa = 0;
    for (let k = 0; k < points.length; k += step) {
      const x = Math.round(cx + points[k][0] * scale + dx), y = Math.round(cy + points[k][1] * scale + dy);
      if (x < 0 || y < 0 || x >= dst.w || y >= dst.h) continue;
      const v = b[y * dst.w + x], u = points[k][2];
      n++; sa += u; saa += u * u; sb += v; sbb += v * v; sab += u * v;
    }
    if (n < points.length / step * 0.8) return -1;
    const den = Math.sqrt((saa - sa * sa / n) * (sbb - sb * sb / n));
    return den > 0 && norm > 0 ? (sab - sa * sb / n) / den : -1;
  };
  let best: Fit = { score: -1, scale: 1, dx: 0, dy: 0 };
  const reach = Math.round(W * 0.14);
  for (let scale = 0.84; scale <= 1.17; scale += 0.04) for (let dy = -reach; dy <= reach; dy += 2) for (let dx = -reach; dx <= reach; dx += 2) {
    const s = score(scale, dx, dy, 5);
    if (s > best.score) best = { score: s, scale, dx, dy };
  }
  const coarse = best;
  best = { ...best, score: -1 };
  for (let scale = coarse.scale - 0.03; scale <= coarse.scale + 0.031; scale += 0.01) for (let dy = coarse.dy - 2; dy <= coarse.dy + 2; dy++) for (let dx = coarse.dx - 2; dx <= coarse.dx + 2; dx++) {
    const s = score(scale, dx, dy, 1);
    if (s > best.score) best = { score: s, scale, dx, dy };
  }
  return best;
}

/** 영역 테두리(피부·옷·배경)의 대표 색들과 충분히 다른 픽셀만 상품으로 본다. 반환: 상품이면 1. */
function productMask(img: Img, x0: number, y0: number, x1: number, y1: number) {
  const w = x1 - x0, h = y1 - y0;
  const lab = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = ((y + y0) * img.w + x + x0) * 3;
    lab.set(toLab(img.data[o], img.data[o + 1], img.data[o + 2]), (y * w + x) * 3);
  }
  const rim = Math.max(3, Math.round(Math.min(w, h) * 0.09));
  const samples: number[] = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (x < rim || y < rim || x >= w - rim || y >= h - rim) samples.push(y * w + x);
  // 밝기 차이는 피부의 음영이라 색 차이보다 덜 센다.
  const dist = (i: number, c: number[]) => Math.hypot((lab[i * 3] - c[0]) * 0.6, lab[i * 3 + 1] - c[1], lab[i * 3 + 2] - c[2]);
  const sorted = [...samples].sort((p, q) => lab[p * 3] - lab[q * 3]);
  let centers = [0.05, 0.25, 0.5, 0.75, 0.95].map(f => { const i = sorted[Math.floor(f * (sorted.length - 1))]; return [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]]; });
  let counts: number[] = [];
  for (let iter = 0; iter < 8; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const i of samples) {
      let k = 0, d = Infinity;
      centers.forEach((c, n) => { const v = dist(i, c); if (v < d) { d = v; k = n; } });
      sums[k][0] += lab[i * 3]; sums[k][1] += lab[i * 3 + 1]; sums[k][2] += lab[i * 3 + 2]; sums[k][3]++;
    }
    counts = sums.map(s => s[3]);
    centers = sums.map((s, n) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[n]));
  }
  // 테두리를 지나가는 상품 조각(소수)은 배경 색으로 치지 않는다.
  const background = centers.filter((_, n) => counts[n] > samples.length * 0.1);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = background.every(c => dist(i, c) > 9) ? 1 : 0;
  return { mask, lab, w, h };
}

function morph(mask: Uint8Array, w: number, h: number, grow: boolean) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = grow ? 0 : 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const n = x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h ? 0 : mask[(y + dy) * w + x + dx];
      v = grow ? v | n : v & n;
    }
    out[y * w + x] = v;
  }
  return out;
}

/** 상품 픽셀의 평균(a, b)과 밝기 평균. 금속의 색을 재는 것이라 흰 반짝임·검은 틈은 뺀다. */
function stats(lab: Float32Array, pick: (i: number) => boolean, n: number) {
  let count = 0, L = 0, a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    if (!pick(i) || lab[i * 3] > 94 || lab[i * 3] < 12) continue;
    count++; L += lab[i * 3]; a += lab[i * 3 + 1]; b += lab[i * 3 + 2];
  }
  return count ? { count, L: L / count, a: a / count, b: b / count } : null;
}

export type RestoreResult = { buffer: Buffer; score: number; shift: [number, number, number] };

export async function restoreProductColor(original: Buffer, edited: Buffer, box: Box): Promise<RestoreResult | null> {
  const full = await load(edited);
  // 정사각형이 아닌 원본은 결과에서 배경만 늘어나므로 긴 변을 맞춘다.
  const meta = await sharp(await sharp(original).rotate().toBuffer()).metadata();
  if (!meta.width || !meta.height) return null;
  const WORK = 400;
  const k = WORK / Math.max(meta.width, meta.height);
  const sw = Math.round(meta.width * k), sh = Math.round(meta.height * k);
  const src = await load(original, sw, sh);
  const dst = await load(edited, WORK, Math.round(full.h * WORK / full.w));
  const pad = 0.12 * Math.max((box[2] - box[0]) * sw, (box[3] - box[1]) * sh) / 1000;
  const x0 = Math.max(1, Math.floor(box[0] * sw / 1000 - pad)), y0 = Math.max(1, Math.floor(box[1] * sh / 1000 - pad));
  const x1 = Math.min(sw - 1, Math.ceil(box[2] * sw / 1000 + pad)), y1 = Math.min(sh - 1, Math.ceil(box[3] * sh / 1000 + pad));
  if (x1 - x0 < 20 || y1 - y0 < 20) return null;
  const fit = register(src, dst, x0, y0, x1, y1);
  if (fit.score < 0.45) return null;

  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const toDst = (x: number, y: number) => [cx + (x - cx) * fit.scale + fit.dx, cy + (y - cy) * fit.scale + fit.dy];
  // 결과 원본 해상도에서 상품 영역.
  const f = full.w / WORK;
  const [ax, ay] = toDst(x0, y0), [bx, by] = toDst(x1, y1);
  const X0 = Math.max(0, Math.floor(ax * f)), Y0 = Math.max(0, Math.floor(ay * f));
  const X1 = Math.min(full.w, Math.ceil(bx * f)), Y1 = Math.min(full.h, Math.ceil(by * f));
  if (X1 - X0 < 40 || Y1 - Y0 < 40) return null;

  // 같은 영역을 원본에서도 같은 크기로 잘라 같은 방식으로 상품을 고른다.
  const sx = meta.width / sw, sy = meta.height / sh;
  const region = await sharp(await sharp(original).rotate().removeAlpha().toBuffer())
    .extract({ left: Math.floor(x0 * sx), top: Math.floor(y0 * sy), width: Math.floor((x1 - x0) * sx), height: Math.floor((y1 - y0) * sy) })
    .resize(X1 - X0, Y1 - Y0, { fit: "fill" }).toColourspace("srgb").raw().toBuffer();
  const before = productMask({ data: region, w: X1 - X0, h: Y1 - Y0 }, 0, 0, X1 - X0, Y1 - Y0);
  const after = productMask(full, X0, Y0, X1, Y1);
  const { w, h } = after;
  // 원본 상품 자리 주변(2~3픽셀 여유)에서만 결과의 상품을 인정한다. 새로 생긴 옷·그림자는 제외된다.
  let near = before.mask;
  const slack = Math.max(3, Math.round(w * 0.015));
  for (let i = 0; i < slack; i++) near = morph(near, w, h, true);
  const product = after.mask.map((v, i) => v & near[i]);
  const coreBefore = morph(before.mask, w, h, false), coreAfter = morph(product, w, h, false);
  const area = product.reduce((s, v) => s + v, 0);
  const beforeArea = before.mask.reduce((s, v) => s + v, 0);
  if (beforeArea < w * h * 0.008 || beforeArea > w * h * 0.6 || area < beforeArea * 0.5 || area > beforeArea * 1.6) return null;
  // 금색·로즈골드처럼 색이 있는 금속은 그 색 픽셀만 재고 옮긴다. 큐빅·진주 같은 무채색 부분에 색이 번지지 않게.
  const chroma = (lab: Float32Array, i: number) => Math.hypot(lab[i * 3 + 1], lab[i * 3 + 2]);
  let core = 0, colored = 0;
  for (let i = 0; i < w * h; i++) if (coreBefore[i]) { core++; if (chroma(before.lab, i) > 14) colored++; }
  const tinted = core > 0 && colored > core * 0.3;
  const want = stats(before.lab, i => coreBefore[i] === 1 && (!tinted || chroma(before.lab, i) > 14), w * h);
  const have = stats(after.lab, i => coreAfter[i] === 1 && (!tinted || chroma(after.lab, i) > 14), w * h);
  if (!want || !have || want.count < 50 || have.count < 50) return null;
  const shift: [number, number, number] = [want.L - have.L, want.a - have.a, want.b - have.b];
  // 차이가 너무 크면 상품이 아닌 것을 잡았거나 상품 자체가 달라진 것이다.
  if (Math.abs(shift[0]) > 22 || Math.hypot(shift[1], shift[2]) > 18) return null;

  // 가장자리는 부드럽게 섞는다.
  const grown = morph(product, w, h, true);
  const out = Buffer.from(full.data);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += grown[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))];
    const i = y * w + x;
    let alpha = sum / 9;
    if (!product[i]) alpha *= after.mask[i] ? 1 : 0.3;
    if (tinted) alpha *= Math.min(1, Math.max(0, (chroma(after.lab, i) - 5) / 9));
    if (alpha <= 0) continue;
    const L = after.lab[i * 3];
    // 흰 반짝임은 밝기를 덜 옮긴다.
    const light = shift[0] * (L > 90 ? Math.max(0, (100 - L) / 10) : 1);
    const rgb = toRgb(L + light * alpha, after.lab[i * 3 + 1] + shift[1] * alpha, after.lab[i * 3 + 2] + shift[2] * alpha);
    const o = ((y + Y0) * full.w + x + X0) * 3;
    out[o] = rgb[0]; out[o + 1] = rgb[1]; out[o + 2] = rgb[2];
  }
  const buffer = await sharp(out, { raw: { width: full.w, height: full.h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  return { buffer, score: fit.score, shift };
}
