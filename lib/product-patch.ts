// 2026-12-24 '상품 붙이기'(AI 비용 0원): 잘 나온 사진의 상품(펜던트 등)을 네모로 고른 뒤 배경을 자동으로 지우고,
// 대상 사진 위에 위치·크기·회전·밝기를 맞춰 붙인다. 브라우저에서만 계산한다.
export type Rect = { x: number; y: number; w: number; h: number };
export type Place = { cx: number; cy: number; scale: number; angle: number; gain: number };

export function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("사진을 불러오지 못했습니다."));
    image.src = url;
  });
}

/**
 * 고른 네모 안에서 가장자리와 이어진 '배경'(색이 부드럽게 이어지고 경계선이 약한 곳)을 지워 상품만 남긴다.
 * tolerance 0~100: 클수록 배경을 더 많이 지운다. 결과는 투명 배경 캔버스(가장자리 1.2px 부드럽게).
 */
export function cutOutProduct(image: HTMLImageElement, rect: Rect, tolerance = 50): HTMLCanvasElement {
  const maxSide = 1100;
  const k = Math.min(1, maxSide / Math.max(rect.w, rect.h));
  const w = Math.max(2, Math.round(rect.w * k)), h = Math.max(2, Math.round(rect.h * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i += 1) luma[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  // 경계선 세기(Sobel)
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const gx = -luma[i - w - 1] - 2 * luma[i - 1] - luma[i + w - 1] + luma[i - w + 1] + 2 * luma[i + 1] + luma[i + w + 1];
      const gy = -luma[i - w - 1] - 2 * luma[i - w] - luma[i - w + 1] + luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1];
      grad[i] = Math.hypot(gx, gy) / 4;
    }
  }
  // 배경 기준색: 네모 테두리 픽셀의 중앙값
  const ring: number[][] = [[], [], []];
  const take = (x: number, y: number) => { const i = (y * w + x) * 4; ring[0].push(px[i]); ring[1].push(px[i + 1]); ring[2].push(px[i + 2]); };
  for (let x = 0; x < w; x += 1) { take(x, 0); take(x, h - 1); }
  for (let y = 0; y < h; y += 1) { take(0, y); take(w - 1, y); }
  const med = (list: number[]) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const bg = [med(ring[0]), med(ring[1]), med(ring[2])];
  const dist = (i: number, r: number, g: number, b: number) => Math.max(Math.abs(px[i * 4] - r), Math.abs(px[i * 4 + 1] - g), Math.abs(px[i * 4 + 2] - b));
  const neighborLimit = 5 + tolerance * 0.14;
  const farLimit = 40 + tolerance * 0.9;
  const gradLimit = 26 - tolerance * 0.12;
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const seed = (x: number, y: number) => {
    const i = y * w + x;
    if (!seen[i] && dist(i, bg[0], bg[1], bg[2]) <= farLimit && grad[i] < gradLimit * 1.5) { seen[i] = 1; queue[tail++] = i; }
  };
  for (let x = 0; x < w; x += 1) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y += 1) { seed(0, y); seed(w - 1, y); }
  while (head < tail) {
    const i = queue[head++];
    const x = i % w, y = (i - x) / w;
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const tryNext = (j: number) => {
      if (seen[j] || grad[j] >= gradLimit) return;
      if (dist(j, r, g, b) > neighborLimit || dist(j, bg[0], bg[1], bg[2]) > farLimit) return;
      seen[j] = 1; queue[tail++] = j;
    };
    if (x > 0) tryNext(i - 1); if (x < w - 1) tryNext(i + 1); if (y > 0) tryNext(i - w); if (y < h - 1) tryNext(i + w);
  }
  // 알파: 배경으로 지워진 곳 0, 나머지 255. 작은 점(먼지)은 큰 덩어리만 남기고 지운다.
  let alpha = new Float32Array(n);
  for (let i = 0; i < n; i += 1) alpha[i] = seen[i] ? 0 : 255;
  const label = new Int32Array(n);
  const sizes: number[] = [0];
  let comp = 0;
  const stack = new Int32Array(n);
  for (let s0 = 0; s0 < n; s0 += 1) {
    if (alpha[s0] === 0 || label[s0]) continue;
    comp += 1; let sp = 0, size = 0; stack[sp++] = s0; label[s0] = comp;
    while (sp) {
      const i = stack[--sp]; size += 1;
      const x = i % w, y = (i - x) / w;
      const push = (j: number) => { if (alpha[j] !== 0 && !label[j]) { label[j] = comp; stack[sp++] = j; } };
      if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (y > 0) push(i - w); if (y < h - 1) push(i + w);
    }
    sizes.push(size);
  }
  const biggest = Math.max(0, ...sizes);
  for (let i = 0; i < n; i += 1) if (alpha[i] !== 0 && sizes[label[i]] < Math.max(30, biggest * 0.02)) alpha[i] = 0;
  // 1px 깎고 가장자리를 부드럽게(상자 흐림 2번)
  const erode = new Float32Array(n);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const i = y * w + x;
    erode[i] = alpha[i] === 0 ? 0 : Math.min(alpha[i], x > 0 ? alpha[i - 1] : 0, x < w - 1 ? alpha[i + 1] : 0, y > 0 ? alpha[i - w] : 0, y < h - 1 ? alpha[i + w] : 0);
  }
  alpha = erode;
  for (let pass = 0; pass < 2; pass += 1) {
    const tmp = new Float32Array(n);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      let sum = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        sum += alpha[yy * w + xx]; cnt += 1;
      }
      tmp[y * w + x] = sum / cnt;
    }
    alpha = tmp;
  }
  for (let i = 0; i < n; i += 1) px[i * 4 + 3] = Math.round(alpha[i]);
  ctx.putImageData(data, 0, 0);
  return canvas;
}

/** 붙일 범위: 위·아래 비율(0~0.6)만큼 잘라 낸다(고리·체인 쪽을 빼고 본체만 붙일 때). 경계는 3px 부드럽게. */
export function trimPatch(patch: HTMLCanvasElement, top: number, bottom: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = patch.width; out.height = patch.height;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(patch, 0, 0);
  const h = out.height, w = out.width;
  const t = Math.round(h * top), b = Math.round(h * (1 - bottom));
  if (t > 0 || b < h) {
    const mask = document.createElement("canvas");
    mask.width = w; mask.height = h;
    const mctx = mask.getContext("2d")!;
    const g = mctx.createLinearGradient(0, 0, 0, h);
    const f = 3 / h;
    const a = Math.max(0, Math.min(1, t / h)), c = Math.max(0, Math.min(1, b / h));
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(Math.min(1, a), "rgba(0,0,0,0)");
    g.addColorStop(Math.min(1, a + f), "rgba(0,0,0,1)");
    g.addColorStop(Math.max(0, c - f), "rgba(0,0,0,1)");
    g.addColorStop(Math.min(1, c), "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    mctx.fillStyle = g; mctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(mask, 0, 0);
  }
  return out;
}

/** 대상 사진(캔버스 크기 기준)에 조각을 붙인다. place.cx/cy는 대상 사진 가로·세로 비율, scale은 대상 가로 대비 조각 가로 비율. */
export function drawPatch(ctx: CanvasRenderingContext2D, width: number, height: number, patch: HTMLCanvasElement, place: Place) {
  const pw = place.scale * width;
  const ph = pw * (patch.height / patch.width);
  ctx.save();
  ctx.translate(place.cx * width, place.cy * height);
  ctx.rotate((place.angle * Math.PI) / 180);
  ctx.filter = `brightness(${place.gain})`;
  ctx.drawImage(patch, -pw / 2, -ph / 2, pw, ph);
  ctx.restore();
}

export async function renderComposite(targetUrl: string, patch: HTMLCanvasElement, place: Place): Promise<string> {
  const image = await loadImageElement(targetUrl);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  drawPatch(ctx, canvas.width, canvas.height, patch, place);
  return canvas.toDataURL("image/jpeg", 0.95);
}

/** 조각이 얼마나 기울었는지(세로 기준 도). 이 값의 반대로 돌리면 똑바로 선다. 긴 쪽 방향을 모양의 2차 모멘트로 구한다. */
export function estimateTilt(patch: HTMLCanvasElement): number {
  const ctx = patch.getContext("2d", { willReadFrequently: true })!;
  const { width: w, height: h } = patch;
  const data = ctx.getImageData(0, 0, w, h).data;
  let n = 0, mx = 0, my = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (data[(y * w + x) * 4 + 3] > 128) { n += 1; mx += x; my += y; }
  if (n < 50) return 0;
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (data[(y * w + x) * 4 + 3] > 128) { const dx = x - mx, dy = y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const phi = (0.5 * Math.atan2(2 * sxy, sxx - syy) * 180) / Math.PI; // 긴 축의 방향(y 아래 방향 좌표)
  let delta = phi - 90;
  while (delta > 90) delta -= 180;
  while (delta < -90) delta += 180;
  if (Math.abs(delta) > 45) return 0; // 가로로 긴 모양 등은 자동으로 돌리지 않는다
  return delta;
}

// ───────── 네 모서리 원근 맞추기 ─────────
export type Pt = { x: number; y: number };

/** dst 점 → src 점으로 가는 호모그래피(8개 값, 마지막 h8=1)를 푼다. */
export function solveHomography(dst: Pt[], src: Pt[]): number[] | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = dst[i], { x: u, y: v } = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c += 1) {
    let piv = c;
    for (let r = c + 1; r < 8; r += 1) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-9) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < 8; r += 1) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k += 1) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[8] / row[i]);
}

/**
 * 원본 사진의 네 점(srcQuad)을 대상 사진의 네 점(dstQuad)에 맞춰 원근 변형한다.
 * 결과는 대상 사진 좌표계의 작은 캔버스(x,y가 그 왼쪽 위 위치). 네모 안쪽만 그리고 가장자리 1.5px는 부드럽게 한다.
 * gain은 밝기 배율. 점 순서는 두 사진 모두 왼쪽위→오른쪽위→오른쪽아래→왼쪽아래.
 */
export function warpQuad(srcImage: HTMLImageElement, srcQuad: Pt[], dstQuad: Pt[], gain = 1): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  const H = solveHomography(dstQuad, srcQuad);
  if (!H) return null;
  const pad = 2;
  const minX = Math.floor(Math.min(...dstQuad.map(p => p.x))) - pad, maxX = Math.ceil(Math.max(...dstQuad.map(p => p.x))) + pad;
  const minY = Math.floor(Math.min(...dstQuad.map(p => p.y))) - pad, maxY = Math.ceil(Math.max(...dstQuad.map(p => p.y))) + pad;
  const W = maxX - minX, Hh = maxY - minY;
  if (W < 2 || Hh < 2 || W > 6000 || Hh > 6000) return null;
  // 원본에서 필요한 부분만 읽는다(너무 크면 줄여서)
  const sMinX = Math.max(0, Math.floor(Math.min(...srcQuad.map(p => p.x))) - 2), sMaxX = Math.min(srcImage.naturalWidth, Math.ceil(Math.max(...srcQuad.map(p => p.x))) + 2);
  const sMinY = Math.max(0, Math.floor(Math.min(...srcQuad.map(p => p.y))) - 2), sMaxY = Math.min(srcImage.naturalHeight, Math.ceil(Math.max(...srcQuad.map(p => p.y))) + 2);
  const sw = sMaxX - sMinX, sh = sMaxY - sMinY;
  if (sw < 2 || sh < 2) return null;
  const sc = document.createElement("canvas"); sc.width = sw; sc.height = sh;
  const sctx = sc.getContext("2d", { willReadFrequently: true })!;
  sctx.drawImage(srcImage, sMinX, sMinY, sw, sh, 0, 0, sw, sh);
  const sp = sctx.getImageData(0, 0, sw, sh).data;
  const out = document.createElement("canvas"); out.width = W; out.height = Hh;
  const octx = out.getContext("2d")!;
  const img = octx.createImageData(W, Hh);
  const o = img.data;
  const area = dstQuad.reduce((s, p, i) => { const q = dstQuad[(i + 1) % 4]; return s + (p.x * q.y - q.x * p.y); }, 0);
  const orient = area >= 0 ? 1 : -1;
  const edgeDist = (px: number, py: number) => {
    let m = Infinity;
    for (let i = 0; i < 4; i += 1) {
      const a = dstQuad[i], b = dstQuad[(i + 1) % 4];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      m = Math.min(m, (orient * ((b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x))) / len);
    }
    return m;
  };
  for (let py = 0; py < Hh; py += 1) {
    for (let px = 0; px < W; px += 1) {
      const X = px + minX + 0.5, Y = py + minY + 0.5;
      const d = edgeDist(X, Y);
      if (d <= -0.5) continue;
      const den = H[6] * X + H[7] * Y + 1;
      const u = (H[0] * X + H[1] * Y + H[2]) / den - sMinX - 0.5;
      const v = (H[3] * X + H[4] * Y + H[5]) / den - sMinY - 0.5;
      if (u < -0.5 || v < -0.5 || u > sw - 0.5 || v > sh - 0.5) continue;
      const x0 = Math.max(0, Math.min(sw - 2, Math.floor(u))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(v)));
      const fx = Math.max(0, Math.min(1, u - x0)), fy = Math.max(0, Math.min(1, v - y0));
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      const k = (py * W + px) * 4;
      for (let c = 0; c < 3; c += 1) {
        const val = (sp[i00 + c] * (1 - fx) + sp[i10 + c] * fx) * (1 - fy) + (sp[i01 + c] * (1 - fx) + sp[i11 + c] * fx) * fy;
        o[k + c] = Math.max(0, Math.min(255, val * gain));
      }
      o[k + 3] = Math.round(255 * Math.max(0, Math.min(1, (d + 0.5) / 1.5)));
    }
  }
  octx.putImageData(img, 0, 0);
  return { canvas: out, x: minX, y: minY };
}
