import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 300;

function parseDataUrl(dataUrl: string) {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) throw new Error("올바른 이미지 파일이 아닙니다.");
  return { mime: match[1], buffer: Buffer.from(match[2], "base64") };
}

/**
 * 2026-12-22 마스크 부분 편집(시험판): 사진 전체와 '바꿀 곳' 마스크(PNG, 투명한 곳이 바꿀 곳)를 AI에 보내 새로 그린 사진을 받는다.
 * AI는 마스크 밖도 조금 바꿀 수 있어서, 화면(브라우저)에서 칠한 곳만 이 결과를 쓰고 나머지는 원본 픽셀을 그대로 합성한다.
 */
export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "서버에 이미지 생성 API 키가 설정되지 않았습니다." }, { status: 500 });
    const body = await request.json() as { image?: string; mask?: string; prompt?: string; width?: number; height?: number };
    const ask = String(body.prompt || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
    const width = Math.round(Number(body.width) || 0), height = Math.round(Number(body.height) || 0);
    if (!body.image || !body.mask || !ask) return NextResponse.json({ error: "사진·칠한 영역·바꿀 내용이 모두 필요합니다." }, { status: 400 });
    if (width < 256 || height < 256 || width > 2048 || height > 2048 || width % 16 || height % 16) return NextResponse.json({ error: "사진 크기가 올바르지 않습니다." }, { status: 400 });
    const image = parseDataUrl(body.image);
    const mask = parseDataUrl(body.mask);
    const form = new FormData();
    form.append("model", "gpt-image-2");
    form.append("prompt", `Edit ONLY the masked (transparent) area of this photo: ${ask}. Everything outside the mask must stay exactly as it is, pixel for pixel: the same person, pose, jewelry or product, hands, framing, lighting and background. Never change, move, resize or redraw the jewelry or product. Blend the edited area naturally with its surroundings (matching light, shadow and skin tone at the borders). No text, logo or watermark.`);
    form.append("size", `${width}x${height}`);
    form.append("quality", "medium");
    form.append("output_format", "jpeg");
    form.append("image[]", new Blob([new Uint8Array(image.buffer)], { type: image.mime }), "image.jpg");
    form.append("mask", new Blob([new Uint8Array(mask.buffer)], { type: "image/png" }), "mask.png");
    const response = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form });
    const raw = await response.text();
    let data: { data?: Array<{ b64_json?: string }>; error?: { message?: string } } = {};
    try { data = JSON.parse(raw) as typeof data; } catch { /* JSON이 아님 */ }
    const encoded = data.data?.[0]?.b64_json;
    if (!response.ok || !encoded) return NextResponse.json({ error: data.error?.message ? `AI 편집 실패: ${data.error.message}` : `AI 편집에 실패했습니다(${response.status}).` }, { status: 502 });
    return NextResponse.json({ imageDataUrl: `data:image/jpeg;base64,${encoded}` });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "부분 편집 중 문제가 생겼습니다." }, { status: 500 });
  }
}
