/** 2026-12-24 확대창에서 Ctrl+C: 지금 보는 사진을 이미지로 클립보드에 복사하고 짧은 안내를 띄운다. */
function showCopyNotice(text: string) {
  const el = document.createElement("div");
  el.textContent = text;
  el.setAttribute("role", "status");
  el.style.cssText = "position:fixed;left:50%;bottom:60px;transform:translateX(-50%);z-index:9999;background:#252525;color:#fff;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:700;pointer-events:none";
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 1600);
}

async function toPngBlob(src: string): Promise<Blob> {
  const blob = await (await fetch(src)).blob();
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error("png"))), "image/png"));
}

export async function copyImageToClipboard(src: string): Promise<void> {
  if (!src) return;
  try {
    // 키를 누른 순간에 클립보드 쓰기를 시작해야 허용되므로 사진 변환은 약속(Promise)으로 넘긴다.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": toPngBlob(src) })]);
    showCopyNotice("사진을 복사했어요");
  } catch {
    showCopyNotice("복사하지 못했어요");
  }
}

/** Ctrl+C(또는 ⌘C) 키 이벤트인가. 글자를 드래그해 선택한 상태면 그 글자 복사를 방해하지 않는다. */
export function isCopyKey(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return false;
  return !String(window.getSelection() || "");
}
