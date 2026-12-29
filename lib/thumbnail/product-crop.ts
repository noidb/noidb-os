/**
 * 2026-12-29 3D 원형컷을 옵션 썸네일 칸에 '제품이 칸에 꽉 차게' 넣기 위한 자르기 위치 계산.
 * 흰 배경에서 제품 덩어리를 찾되, 가는 꼬리 체인·택은 빼고(깎아내기) 본체에 맞춘다.
 */
import type { SquareCrop } from "./fit";

const N = 200;

/** radius 안이 하나라도 켜졌으면 켜고(grow), 전부 켜졌을 때만 켠다(!grow). */
function morph(mask: Uint8Array, radius: number, grow: boolean) {
  const pass = (input: Uint8Array, step: number, horizontal: boolean) => {
    const out = new Uint8Array(N * N);
    for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) {
      let value = grow ? 0 : 1;
      for (let d = -radius; d <= radius; d += 1) {
        const at = (horizontal ? x : y) + d;
        const on = at >= 0 && at < N ? input[y * N + x + d * step] : 0;
        if (grow ? on : !on) { value = grow ? 1 : 0; break; }
      }
      out[y * N + x] = value;
    }
    return out;
  };
  return pass(pass(mask, 1, true), N, false);
}

type Box = { left: number; top: number; right: number; bottom: number; count: number };

function largestBox(mask: Uint8Array): Box | null {
  const seen = new Uint8Array(N * N);
  let best: Box | null = null;
  for (let start = 0; start < N * N; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const box = { left: N, top: N, right: 0, bottom: 0, count: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % N, y = (index - x) / N;
      box.count += 1;
      box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
      for (const next of [x > 0 ? index - 1 : -1, x < N - 1 ? index + 1 : -1, index - N, index + N]) {
        if (next >= 0 && next < N * N && mask[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
      }
    }
    if (!best || box.count > best.count) best = box;
  }
  return best;
}

/** 정사각형 흰 배경 제품 사진의 자르기 값. 제품을 못 찾으면 그대로(확대 없음). */
export async function productFillCrop(dataUrl: string): Promise<SquareCrop> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("이미지를 읽지 못했습니다."));
    element.src = dataUrl;
  });
  const none = { zoom: 1, x: 0, y: 0 };
  const canvas = document.createElement("canvas");
  canvas.width = N; canvas.height = N;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || image.naturalWidth !== image.naturalHeight) return none;
  context.drawImage(image, 0, 0, N, N);
  const data = context.getImageData(0, 0, N, N).data;
  const mask = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i += 1) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const min = Math.min(r, g, b);
    mask[i] = min < 235 || Math.max(r, g, b) - min > 30 ? 1 : 0;
  }
  const closed = morph(morph(mask, 2, true), 2, false);
  const erode = 4;
  let box = largestBox(morph(closed, erode, false));
  let grow = erode;
  // 가는 제품이라 깎고 나면 거의 안 남으면, 깎지 않은 전체 모양에 맞춘다.
  if (!box || Math.max(box.right - box.left, box.bottom - box.top) < N * 0.35) { box = largestBox(closed); grow = 0; }
  if (!box) return none;
  const side = (Math.max(box.right - box.left, box.bottom - box.top) + 1 + grow * 2) / N;
  const zoom = Math.max(1, Math.min(2, 1 / (side * 1.06)));
  if (zoom === 1) return none;
  const cx = (box.left + box.right + 1) / 2 / N, cy = (box.top + box.bottom + 1) / 2 / N;
  return { zoom, x: (0.5 - cx) * zoom, y: (0.5 - cy) * zoom };
}
