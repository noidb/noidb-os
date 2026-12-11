export type PhotoKind = "detail" | "edited-1000" | "edited" | "editing-original" | "unspecified";

export type PhotoIdentity = {
  kind: PhotoKind;
  label: string;
  folder: string;
  width: number;
  height: number;
  duplicateName: string;
  /** 2026-12-11 상세페이지처럼 보이지만 경로·파일명 어디에도 이 모델명(또는 SKU ID)이 없는 사진 — 다른 모델 상세페이지라 목록에서 뺀다. */
  otherModelDetail?: boolean;
};

/** 경로 안에 검색어(모델명·SKU ID)가 앞은 글자·숫자가 아니고 뒤는 숫자가 아닌 경계로 들어 있는지 본다(we01151 ≠ we011519). */
export function pathHasModelKey(id: string, keys: string[]) {
  const value = id.toLowerCase();
  return keys.map(key => key.trim().toLowerCase()).filter(Boolean).some(key => {
    let at = value.indexOf(key);
    while (at >= 0) {
      if (!/[a-z0-9]/.test(value[at - 1] || "") && !/\d/.test(value[at + key.length] || "")) return true;
      at = value.indexOf(key, at + 1);
    }
    return false;
  });
}

function jpegDimensions(bytes: Uint8Array): [number, number] | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) { at += 1; continue; }
    while (bytes[at] === 0xff) at += 1;
    const marker = bytes[at++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = (bytes[at] << 8) | bytes[at + 1];
    if (length < 2 || at + length > bytes.length) break;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return [(bytes[at + 5] << 8) | bytes[at + 6], (bytes[at + 3] << 8) | bytes[at + 4]];
    }
    at += length;
  }
  return null;
}

async function dimensions(file: File): Promise<[number, number]> {
  const bytes = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes.length >= 24) {
    const view = new DataView(bytes.buffer);
    return [view.getUint32(16), view.getUint32(20)];
  }
  // 2026-12-08 EXIF·미리보기가 큰 JPEG는 크기 정보가 앞 256KB 밖에 있을 수 있어, 못 읽으면 앞 4MB까지 다시 읽는다.
  const first = jpegDimensions(bytes);
  if (first || file.size <= 262144) return first || [0, 0];
  return jpegDimensions(new Uint8Array(await file.slice(0, 4194304).arrayBuffer())) || [0, 0];
}

function browserDimensions(file: File): Promise<[number, number]> {
  if (typeof Image === "undefined" || typeof URL === "undefined") return Promise.resolve([0, 0]);
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    const done = (value: [number, number]) => { URL.revokeObjectURL(url); resolve(value); };
    image.onload = () => done([image.naturalWidth, image.naturalHeight]);
    image.onerror = () => done([0, 0]);
    image.src = url;
  });
}

/**
 * modelKeys(이 모델의 모델명·모델번호·SKU ID)를 주면, 상세페이지 후보는 경로(폴더·파일명)에 그중 하나가 들어 있는 사진만 인정한다.
 * 2026-12-11 경로 어딘가에 '상세'만 있어도, 또는 다른 모델번호 이름(we011517.jpg)이어도 후보가 되어 관계없는 상세페이지가 188장씩 섞이던 문제 수정.
 */
export async function identifyPhoto(id: string, file: File, modelKeys: string[] = []): Promise<PhotoIdentity> {
  const normalized = id.replace(/\\/g, "/").toLowerCase();
  const folder = id.split("/").slice(-2, -1)[0] || "";
  let [width, height] = await dimensions(file).catch(() => [0, 0] as [number, number]);
  // 2026-12-08 파일 앞부분(256KB)에서 크기를 못 읽은 큰 JPEG(EXIF가 큰 경우 등)는 브라우저로 직접 크기를 읽는다. 그래서 긴 상세페이지가 일반 사진으로 빠지던 문제를 막는다.
  if (!width || !height) [width, height] = await browserDimensions(file);
  // 세로가 가로의 2.5배 이상이고 1500px 이상이면 상세페이지 후보(일반 사진은 보통 1.5배 이하).
  // 2026-12-08 상세페이지는 대개 "모델명.jpg"·"SKU.jpg"·"…_end.jpg"·"…상세.jpg"로 저장된다. 이런 이름이면 기준을 낮추고(세로가 가로의 2배 이상·1000px 이상),
  // 크기를 못 읽은 큰 파일(2MB 이상)도 후보로 둔다. 아주 가늘고 긴 이미지(가로의 4배 이상·800px 이상)는 이름과 상관없이 후보다.
  const baseName = (id.split("/").pop() || "").replace(/\.[^.]+$/, "");
  const detailName = /상세|detail/i.test(baseName) || /(^|[_\-\s])end$/i.test(baseName) || /^[a-z]{2}\d{5,}[a-z]{0,3}$/i.test(baseName);
  const looksDetail = /상세|detail/i.test(id)
    || (width > 0 && ((height >= 1200 && height / width >= 3) || (height >= 1500 && height / width >= 2.5) || (height >= 800 && height / width >= 4) || (detailName && height >= 1000 && height / width >= 2)))
    || ((!width || !height) && detailName && file.size >= 1024 * 1024);
  const otherModelDetail = looksDetail && modelKeys.length > 0 && !pathHasModelKey(id, modelKeys);
  const detail = looksDetail && !otherModelDetail;
  // 1000 폴더: 보정원본을 1000×1000으로 편집해 둔 사진. 상세페이지 다음으로 우선한다.
  const in1000Folder = /(^|\/)1000(x1000|px)?\//.test(normalized);
  const evoto = normalized.includes("evoto");
  const kind: PhotoKind = detail ? "detail"
    : in1000Folder ? "edited-1000"
    : normalized.includes("/보정/보정원본/") ? "editing-original"
    : normalized.includes("/보정/") || evoto ? "edited"
    : "unspecified";
  const label = kind === "detail" ? "기존 상세페이지 후보"
    : kind === "edited-1000" ? "1000 폴더 편집본"
    : kind === "edited" ? "보정본 폴더"
    : kind === "editing-original" ? "보정 전 원본 폴더"
    : "일반 폴더 · 보정 여부 미확인";
  const duplicateName = file.name.toLowerCase().replace(/[_ ]?\(\d+\)(?=\.[^.]+$)/i, "");
  return { kind, label, folder, width, height, duplicateName, otherModelDetail };
}

export function photoPriority(kind: PhotoKind): number {
  return kind === "detail" ? 0 : kind === "edited-1000" ? 1 : kind === "edited" ? 2 : kind === "unspecified" ? 3 : 4;
}

/**
 * 2026-11-17 사진 경로(id)에서 '모델명 폴더'(예: .../큐빅 묶음 폴더/we00486/보정원본/2.jpg 의 we00486)를 찾는다.
 * 폴더 이름이 모델명 그대로이거나 "we00486 귀걸이"처럼 모델명 뒤에 글자·숫자가 붙지 않고 이어지면 모델명 폴더로 본다.
 * 여러 모델이 한 폴더 이름에 들어 있는 묶음 폴더("… wn00486 we00486 ws00486")는 모델명 폴더가 아니다.
 * 찾으면 그 폴더의 경로(folderId)와 그 아래 하위 폴더 이름들(relative)을 돌려준다. 없으면 null.
 */
export function modelFolderOf(id: string, modelName: string): { folderId: string; relative: string[] } | null {
  const key = modelName.trim().toLowerCase();
  if (!key) return null;
  const folders = id.replace(/\\/g, "/").split("/").slice(0, -1);
  // 하위 폴더 이름에 같은 모델명이 또 있어도 가장 위쪽(바깥) 모델명 폴더를 기준으로 삼는다.
  const at = folders.findIndex((name, index) => index > 0 && name.toLowerCase().startsWith(key) && !/[a-z0-9]/.test(name.toLowerCase()[key.length] || ""));
  if (at < 0) return null;
  return { folderId: folders.slice(0, at + 1).join("/"), relative: folders.slice(at + 1) };
}

/** 화면 묶음: 바로 보여줄 사진(상세페이지·1000 폴더 편집본) / 보정본 폴더 / 원본 폴더(폴더 바깥 사진 포함). */
export type PhotoTier = "primary" | "edited" | "original";
export function photoTier(kind: PhotoKind): PhotoTier {
  return kind === "detail" || kind === "edited-1000" ? "primary" : kind === "edited" ? "edited" : "original";
}
