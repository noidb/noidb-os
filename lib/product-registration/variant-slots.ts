/**
 * 2026-12-28 3번 기본정보(옵션명·색상·사이즈 등)를 고쳐도 5번 옵션 칸의 사진이 그 자리에 남게 한다.
 * 옵션 칸 키는 [카테고리, 색상, 사이즈]라 이름을 한 글자만 고쳐도 키가 바뀐다. 그때 사진을 새 키의 같은 칸으로 옮긴다.
 */
export const SINGLE_THUMB_KEY = "__single_thumb__";

type Row = { key: string; color: string; size: string };

export type VariantSlotMemory<T> = {
  /** 옵션 칸 키 → 몇 번째 색상·사이즈였는지 */
  positions: Map<string, string>;
  liveKeys: Set<string>;
  colors: string[];
  /** 지우고 다시 쓰는 중이라 칸이 잠깐 없어진 사진(자리별) */
  parked: Map<string, { key: string; slot: T }>;
  /** 옛 키 → 새 키 (이름을 바꾸기 전에 시작한 AI 편집 결과가 새 칸을 찾아가게) */
  alias: Map<string, string>;
};

export const createVariantSlotMemory = <T>(): VariantSlotMemory<T> => ({
  positions: new Map(), liveKeys: new Set(), colors: [], parked: new Map(), alias: new Map(),
});

export function resolveVariantKey<T>(memory: VariantSlotMemory<T>, key: string): string {
  const seen = new Set<string>();
  let current = key;
  while (!memory.liveKeys.has(current) && !seen.has(current)) {
    seen.add(current);
    const next = memory.alias.get(current);
    if (!next) break;
    current = next;
  }
  return current;
}

export function remapVariantSlots<T extends { dataUrl: string }>({ memory, rows, colors, sizes, thumbs, legacy, inPool }: {
  memory: VariantSlotMemory<T>;
  rows: Row[];
  colors: string[];
  sizes: string[];
  thumbs: Record<string, T | null>;
  /** 옛 임시저장의 색상별 사진 */
  legacy: Record<string, T | null>;
  /** 4번 이미지 목록에 아직 그대로 있는 사진인지 */
  inPool: (slot: T) => boolean;
}) {
  const uniqueColors = [...new Set(colors)];
  const uniqueSizes = [...new Set(sizes)];
  const positionOf = (row: Row) => `${uniqueColors.indexOf(row.color)}|${Math.max(0, uniqueSizes.indexOf(row.size))}`;
  const live = new Set(rows.map(row => row.key));
  if (!rows.length) live.add(SINGLE_THUMB_KEY);
  const next: Record<string, T | null> = { ...thumbs };
  const liveColors = new Set(rows.map(row => row.color));
  const empty = (row: Row) => !next[row.key]?.dataUrl && !legacy[row.color]?.dataUrl;
  const fresh = (row: Row) => !memory.liveKeys.has(row.key);
  const moves: Array<[string, string]> = [];
  const toPool: T[] = [];
  const restored: T[] = [];
  const removedColors: string[] = [];
  let changed = false;
  const move = (from: string, to: string) => {
    moves.push([from, to]);
    memory.alias.delete(to);
    memory.alias.set(from, to);
  };
  const place = (from: string, position: string | undefined, sameName: Row | undefined, slot: T) => {
    if (from === SINGLE_THUMB_KEY) {
      const target = rows.find(empty);
      if (target) { next[target.key] = slot; move(from, target.key); } else toPool.push(slot);
      return;
    }
    // 1) 같은 색상·사이즈(카테고리만 바꿈) 2) 같은 자리의 새 이름 칸(옵션명 수정)
    const target = sameName || rows.find(row => fresh(row) && positionOf(row) === position && empty(row));
    if (target) { next[target.key] = slot; move(from, target.key); return; }
    // 색상을 모두 지운 동안에는 '썸네일' 한 칸에 계속 보여 준다.
    if (!rows.length && !next[SINGLE_THUMB_KEY]?.dataUrl) { next[SINGLE_THUMB_KEY] = slot; move(from, SINGLE_THUMB_KEY); return; }
    if (position) memory.parked.set(position, { key: from, slot });
    toPool.push(slot);
  };

  for (const key of Object.keys(thumbs)) {
    const slot = thumbs[key];
    if (!slot?.dataUrl || live.has(key)) continue;
    delete next[key];
    changed = true;
    let color = "", size = "";
    try { const parsed = JSON.parse(key); color = String(parsed?.[1] ?? ""); size = String(parsed?.[2] ?? ""); } catch { /* 예전 형식 키 */ }
    place(key, memory.positions.get(key), rows.find(row => row.color === color && row.size === size && empty(row)), slot);
  }
  for (const color of Object.keys(legacy)) {
    const slot = legacy[color];
    if (!slot?.dataUrl || liveColors.has(color)) continue;
    removedColors.push(color);
    const index = memory.colors.indexOf(color);
    place(`legacy:${color}`, index < 0 ? undefined : `${index}|0`, undefined, slot);
    changed = true;
  }
  // 지웠다가 다시 쓴 옵션명: 목록에 잠깐 돌아갔던 사진을 원래 자리 칸으로 다시 가져온다.
  for (const row of rows) {
    if (!fresh(row) || !empty(row)) continue;
    const position = positionOf(row);
    const parked = memory.parked.get(position);
    if (!parked || !inPool(parked.slot)) continue;
    next[row.key] = parked.slot;
    move(parked.key, row.key);
    memory.parked.delete(position);
    restored.push(parked.slot);
    changed = true;
  }

  rows.forEach(row => memory.positions.set(row.key, positionOf(row)));
  memory.liveKeys = live;
  memory.colors = uniqueColors;
  return { changed, thumbs: next, moves, toPool, restored, removedColors };
}
