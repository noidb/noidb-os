import { NextRequest, NextResponse } from "next/server";
import { categoryProfile } from "@/lib/image-generator/category-profiles";
import { recolorPearls, type NormCircle } from "@/lib/image-generator/pearl-recolor";

export const runtime = "nodejs";
// 2026-12-14 워터마크가 남으면 1회 다시 다듬기 때문에 시간이 더 걸릴 수 있다(120→300초).
export const maxDuration = 300;

type Reference = { dataUrl?: string; role?: string };

/**
 * 2026-12-17 비용 줄이기: 이미지 편집(gpt-image-2) 비용을 사진마다 대략 계산해 화면에 보여 준다.
 * OpenAI 공식 표가 없어 공개 계산식 기준(출력 $30/1M, 입력 사진 $8/1M, 입력 글 $5/1M) 추정값. 점검(gpt-4.1-mini)은 1원 미만이라 뺀다.
 */
const KRW_PER_USD = 1450;
type ImageUsage = { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } };
type Spend = { usd: number; edits: number };
function addImageCost(spend: Spend, usage: ImageUsage | undefined, size: string, inputImages: number) {
  spend.edits += 1;
  if (usage && typeof usage.output_tokens === "number") {
    const image = usage.input_tokens_details?.image_tokens ?? 0;
    const text = usage.input_tokens_details?.text_tokens ?? Math.max((usage.input_tokens ?? 0) - image, 0);
    spend.usd += usage.output_tokens * 30e-6 + image * 8e-6 + text * 5e-6;
    return;
  }
  spend.usd += (size === "2880x2880" ? 0.178 : size === "1536x1536" ? 0.075 : 0.053) + inputImages * 0.012 + 0.01;
}
/** 2026-12-17 점검에서 문제가 보여도 사진 1장당 자동 추가 편집은 이 횟수까지만(상품·구도 재편집 > 얼굴 다시 그리기 > 워터마크 순). */
// 2026-12-24 사용자 선택: 점검에 걸려도 다시 그리지 않는다(유료 추가 편집 없음). 걸린 이유는 warnings로 알리고 화면에서 '확인 필요'로 표시한다.
const MAX_EXTRA_EDITS = 0;

function parseDataUrl(dataUrl: string) {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) throw new Error("올바른 이미지 파일이 아닙니다.");
  return { mime: match[1], buffer: Buffer.from(match[2], "base64") };
}

/**
 * 2026-12-02 편집할 착용컷을 한 번 읽어서 (1) 얼굴이 보이는지 (2) 지켜야 할 몸 자세(고개·어깨·옷깃 기울기)를 알아낸다.
 * 목 아래만 나온 사진은 얼굴이 없어서 "고개 방향"을 읽을 수 없었고, 참고 사진의 정면 구도를 그대로 베끼는 문제가 있었다.
 * 읽기에 실패하면 faceVisible은 null(→ 기존 방식 그대로), pose는 빈 글자.
 */
/**
 * 2026-12-15 사용자가 '기준'으로 고른 착용컷의 옷·머리색·배경을 글로 읽는다.
 * 얼굴이 가려진 사진(거울셀카)이나 상품 색 재편집처럼 기준 사진을 빼고 보내는 경우에도 같은 옷·머리·배경을 유지하기 위해서다.
 */
async function describeLookReference(dataUrl: string, apiKey: string): Promise<{ clothing: string; garment: string; hair: string; background: string; hairstyle: string; face: string } | null> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 320,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Describe the model in this photo in English, ignoring any scarf, jewelry, hat or other accessory she or he wears. Answer exactly six lines. CLOTHING_COLOR: the main color of the clothing (for example deep black). GARMENT: the clothing design in at most 12 words (for example a long black wool wrap coat with notched lapels). HAIR: the hair color in at most 5 words. BACKGROUND: the background color, tone and lighting in at most 15 words (for example a plain soft warm gray studio wall, soft daylight). HAIRSTYLE: length, parting, fringe, waves or straightness and volume in at most 15 words. FACE: face shape, eyebrows, eye shape, nose, lips and overall impression in at most 25 words." },
          { type: "input_image", image_url: dataUrl, detail: "low" },
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    const pick = (key: string) => (text.match(new RegExp(`${key}:\\s*(.+)`, "i"))?.[1] || "").replace(/[`"]+/g, "").trim().slice(0, 200);
    const result = { clothing: pick("CLOTHING_COLOR"), garment: pick("GARMENT"), hair: pick("HAIR"), background: pick("BACKGROUND"), hairstyle: pick("HAIRSTYLE"), face: pick("FACE") };
    return result.clothing || result.background ? result : null;
  } catch {
    return null;
  }
}

async function describeWearPose(dataUrl: string, apiKey: string): Promise<{ faceVisible: boolean | null; pose: string; hair: "dark" | "light" | null; fullBody: boolean; gender: "male" | "female" | ""; tattoo: boolean; hairShape: "straight" | "wavy" | "pinned" | "short" | "" }> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 220,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Look at this photo. Line 1: write exactly FACE: yes if the person's face (eyes, nose and mouth) is visible in the frame, otherwise write exactly FACE: no. Line 2: write exactly HAIR: dark if the person's hair is black or dark brown, HAIR: light if it is light brown, blonde or another light color, or HAIR: none if no hair is visible. Line 3: write exactly BODY: full if the photo shows the body down to the knees, the skirt or coat hem, or the feet, otherwise BODY: upper. Line 4: write exactly GENDER: male if the person is a man, GENDER: female if a woman, or GENDER: unknown. Line 5: write exactly TATTOO: yes if any tattoo is visible on the skin, otherwise TATTOO: no. Line 6: in at most two short English sentences, describe the body pose that must be preserved: which way the head or neck is turned or tilted (say viewer's left or right and roughly how many degrees away from facing the camera straight on), the angle and tilt of the shoulders and collarbones, whether the collar or neckline opening is symmetric or shifted to one side, and where the hair falls if it is visible. Line 7: write exactly HAIRSHAPE: pinned if the hair is pinned up, tied or clipped (updo, bun, ponytail, braid, claw clip), HAIRSHAPE: short if the hair is shorter than chin length (a man's cut, pixie or very short cut) or not visible, HAIRSHAPE: straight if it is loose, chin length or longer and straight or sleek, or HAIRSHAPE: wavy if it is loose, chin length or longer and wavy, curly or permed. No other details." },
          { type: "input_image", image_url: dataUrl, detail: "low" },
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { faceVisible: null, pose: "", hair: null, fullBody: false, gender: "", tattoo: false, hairShape: "" };
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n").trim() || "";
    const face = text.match(/FACE:\s*(yes|no)/i);
    const hairMatch = text.match(/HAIR:\s*(dark|light|none)/i);
    const hair = hairMatch && hairMatch[1].toLowerCase() !== "none" ? hairMatch[1].toLowerCase() as "dark" | "light" : null;
    const fullBody = /BODY:\s*full/i.test(text);
    const genderMatch = text.match(/GENDER:\s*(male|female)/i);
    const gender = genderMatch ? genderMatch[1].toLowerCase() as "male" | "female" : "";
    const tattoo = /TATTOO:\s*yes/i.test(text);
    const shapeMatch = text.match(/HAIRSHAPE:\s*(straight|wavy|pinned|short)/i);
    const hairShape = shapeMatch ? shapeMatch[1].toLowerCase() as "straight" | "wavy" | "pinned" | "short" : "";
    const pose = text.replace(/FACE:\s*(yes|no)/i, "").replace(/HAIR:\s*(dark|light|none)/i, "").replace(/BODY:\s*(full|upper)/i, "").replace(/GENDER:\s*(male|female|unknown)/i, "").replace(/TATTOO:\s*(yes|no)/i, "").replace(/HAIRSHAPE:\s*(straight|wavy|pinned|short)/i, "").replace(/[`"\n\r]+/g, " ").trim().slice(0, 400);
    return { faceVisible: face ? face[1].toLowerCase() === "yes" : null, pose, hair, fullBody, gender, tattoo, hairShape };
  } catch {
    return { faceVisible: null, pose: "", hair: null, fullBody: false, gender: "", tattoo: false, hairShape: "" };
  }
}

/** 2026-12-14 색 바꾸기 대상 상품 이름(영어). 같이 착용한 다른 물건(모자·옷 등)과 구분하려고 쓴다. */
function recolorTargetNoun(category: unknown) {
  const value = String(category || "").trim();
  if (/머플러|목도리|스카프|넥워머|muffler|scarf/i.test(value)) return "muffler / scarf worn around the neck";
  if (/모자|버킷|비니|캡|베레|hat|cap|beanie/i.test(value)) return "hat";
  if (/장갑|glove/i.test(value)) return "gloves";
  if (/가방|백|bag/i.test(value)) return "bag";
  if (/헤어|머리띠|집게|핀|hair/i.test(value)) return "hair accessory";
  return value ? `product of the category "${value}"` : "product for sale";
}

/** 귀 노출 지시를 넣어도 되는 상품인지: 카테고리가 비었거나(옛 동작) 귀걸이·이어커프 등 귀에 다는 상품일 때만 true. */
function isEarProduct(category: unknown) {
  const value = String(category || "").trim();
  if (!value) return true;
  return /귀걸이|이어링|이어커프|피어싱|earring|ear\s*cuff/i.test(value);
}

/**
 * 2026-12-20 기준 사진의 상품 몸통 색과 배경 색을 #RRGGBB 숫자로 읽는다(저렴한 모델). "비슷한 색으로" 말 지시는 흰색·갈색 도는 회색 같은 차이가 그대로 통과해서,
 * 숫자 목표를 지시문에 넣고 결과 색도 숫자로 비교한다. 실패하면 null(기존 방식 그대로).
 */
type ColorRead = { product: string; bg: string; multi?: boolean };
async function readProductColors(imageUrl: string, apiKey: string): Promise<ColorRead | null> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 50,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Measure the colors in this product photo. Answer exactly three lines. PRODUCT_HEX: the average color of the main body of the product for sale (for a pearl earring, the pearl body, averaging over the whole pearl and ignoring tiny specular highlights; ignore the metal post) as #RRGGBB. BG_HEX: the color of the brightest, cleanly lit part of the backdrop surface as #RRGGBB (ignore shadows, shaded folds, creases and any darker or grayer areas; a white backdrop must be read as its bright white, not as an average with its shaded parts). MULTI: yes if the product has two or more clearly different main material colors that are real parts of the design (for example a silver face with a black frame, gold with black enamel, a two-tone pendant); shaded or reflective areas of one single-color material do not count; otherwise MULTI: no." },
          { type: "input_image", image_url: imageUrl, detail: "low" },
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    const product = text.match(/PRODUCT_HEX:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const bg = text.match(/BG_HEX:\s*(#[0-9a-fA-F]{6})/)?.[1];
    return product && bg ? { product, bg, multi: /MULTI:\s*yes/i.test(text) } : null;
  } catch { return null; }
}
/** 2026-12-20 진주(둥근 구슬) 위치를 대략의 원(가로 폭 대비 비율)으로 읽는다. 후보정 때 가장자리 선으로 다시 맞춘다. */
async function locatePearls(imageUrl: string, apiKey: string): Promise<NormCircle[]> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 120,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Find every round pearl or round bead body of the product in this photo (not the metal post, not the background). For each one answer one line: CIRCLE: cx, cy, r where cx is the center x as a fraction of the image width (0 to 1), cy is the center y as a fraction of the image height (0 to 1), and r is the radius as a fraction of the image width. At most 8 lines. If there is no round pearl, answer NONE." },
          { type: "input_image", image_url: imageUrl, detail: "high" },
        ] }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return [];
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    const circles: NormCircle[] = [];
    for (const m of text.matchAll(/CIRCLE:\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/g)) {
      const [cx, cy, r] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (cx > 0 && cx < 1 && cy > 0 && cy < 1 && r > 0.02 && r < 0.35) circles.push({ cx, cy, r });
    }
    return circles.slice(0, 8);
  } catch { return []; }
}

function hexDistance(a: string, b: string) {
  const v = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [v(a), v(b)];
  return Math.sqrt(x.reduce((sum, n, i) => sum + (n - y[i]) ** 2, 0));
}

/**
 * 2026-12-11 편집 결과 점검(저렴한 모델, 사진 1장당 편집의 약 1%): 워터마크가 남았는지, 상품 모양이 원본과 달라졌는지 본다.
 * 읽기에 실패하면 빈 목록(경고 없음)이라 편집 자체에는 영향이 없다.
 */
type EditCheck = { watermark: boolean; changed: boolean; pose: boolean; gender?: boolean; tattoo?: boolean; bg?: boolean; color?: boolean; engrave?: boolean };

async function checkEditedResult(originalUrl: string, editedUrl: string, apiKey: string, wear = false, expectedColor = "", target = "product", colorRefUrl = "", backgroundRefUrl = "", outfitAsk = ""): Promise<EditCheck> {
  // 2026-12-24 배경 기준 사진이 3번째로 먼저 가므로, 색 견본이 다른 사진이면 4번째다(문장의 'image 3'을 맞춘다).
  if (expectedColor && backgroundRefUrl && colorRefUrl && colorRefUrl !== backgroundRefUrl) expectedColor = expectedColor.replace(/image 3/g, "image 4");
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 130,
        input: [{ role: "user", content: [
          { type: "input_text", text: `Image 1 is the ORIGINAL product photo and image 2 is its AI-edited version. Answer exactly ${wear ? "five" : backgroundRefUrl ? "five" : "four"} lines. Line 1: WATERMARK: yes if image 2 still shows any visible trace of an overlaid watermark, including very faint, low-contrast, semi-transparent ghost letters or shapes (for example a large faint 'NOID-B', 'O-B', 'N' or 'D' across the middle of the product or fabric), lighter or darker letter-shaped patches, shop name or logo text that is not physically part of the product. Look carefully at the center of the product and at plain fabric areas. Otherwise WATERMARK: no. ${expectedColor ? `Line 2: only the ${target} in image 2 was intentionally recolored to ${expectedColor}. PRODUCT: changed if its shape, edge line, size, texture, pattern or design clearly differs from image 1, or if its main color is NOT ${expectedColor} (for example far too dark or nearly black), or if chain links look thinner or simpler than the reference photo's finish or the dark gaps between links are missing, or if any OTHER worn item that is not the ${target} (such as a hat, scarf or bag) changed color; otherwise PRODUCT: same. ` : `Line 2: PRODUCT: changed if the product itself (hat, jewelry or other item for sale) differs in shape, brim or edge line, size, the number of pearls, stones or pieces, the diameter of any pearl or stone or the size ratio between parts, the length of any post, bar, chain or drop, chain links that became thinner, simpler or flatter, or dark gaps between links that vanished or turned bright, the spacing or angle between parts, a solid black part that turned gray or brown, silver metal that turned copper, rose or brown, engraved or printed letters replaced by clearly different letters, color (for example orange turned beige or brown, or a clearly paler or different hue), pattern or design between image 1 and image 2, otherwise PRODUCT: same. `}${wear ? "" : "Completing a part (such as an ear post) that was hidden behind a removed card or tag, and brighter cleaner lighting on the same metal hue, are NOT changes. "}Ignore differences in the model's face, hair, clothing and background.${wear ? " Line 3: POSE: changed if the person in image 2 clearly differs from image 1 in head orientation (for example frontal turned to a side, or side turned to frontal), gaze direction (looking at the camera versus looking away), camera distance or zoom, or where the photo crops the head and body (for example the top of the head is cut off in image 1 but fully visible in image 2, or image 1 is a full-body photo showing the body down to the knees, hem or feet but image 2 shows only the upper body cut at the waist or chest), or image 2 shows the eyes, nose or whole face or head of the person while image 1 does not show them (for example image 1 is a close-up of hands, a wrist or the chest cut below the mouth, but image 2 zooms out to show the face), or the hands and product are clearly smaller in the frame of image 2 than in image 1, or image 1 shows worn clothing but the clothing in image 2 is clearly NOT what the user requested (" + (outfitAsk ? "requested outfit: " + JSON.stringify(outfitAsk) : "no outfit requested") + "; only judge this when an outfit was requested and clothing is visible in image 1), or image 2 shows clothing, a sleeve, a torso or a dark fabric area that does not exist in image 1 (for example image 1 shows only bare skin against a plain wall but image 2 has a shirt or sleeve), or the forearm, wrist or hand points in a clearly different direction or angle than in image 1 (for example a wrist bent downward in image 1 but an arm rising diagonally in image 2), otherwise POSE: same. Ignore face identity, hair color, clothing and background. Line 4: GENDER: changed if the person in image 2 is clearly a different gender than in image 1 (a man turned into a woman or a woman into a man), otherwise GENDER: same. Line 5: TATTOO: yes if any tattoo (ink drawing, lettering or pattern on the skin) is visible on the person's skin in image 2, otherwise TATTOO: no." : " Line 3: POSE: changed if image 2 shows the product at a clearly different zoom or crop than image 1: for example image 1 is a close-up or detail shot showing only part of the product (texture, a held edge) and image 2 shows the whole product, or parts of the product that were outside the frame in image 1 are now visible, or the product is rotated or turned differently: the direction each post, pin or bar points in image 2 differs from image 1 by more than about 25 degrees, or the pieces (for example two earrings) sit at very different positions (shifted by more than about a quarter of the frame) or in a different arrangement than in image 1; otherwise POSE: same. Ignore background, props, lighting changes and other items beside the product that were erased and filled with background. Last line: ENGRAVING: faded if image 1 shows engraved, stamped or printed letters on the product and in image 2 they are clearly harder to read (lower contrast against their plate, washed out, plate blown out to white, or letters merged into the surface); otherwise ENGRAVING: ok."}${!wear && backgroundRefUrl ? " Line 4: BACKGROUND: image 3 is the STYLE REFERENCE photo. BACKGROUND: different if the backdrop and surface of image 2 clearly differ from image 3 in material, pattern or tone, or is clearly more gray, dull or muddy than the brightly lit part of image 3 (judge image 3 by its brightest clean backdrop area, not its shaded folds; soft contact shadows are fine) (for example image 2 keeps a lace, patterned, busy or dark backdrop while image 3 is a plain bright one); otherwise BACKGROUND: same. Judge only the backdrop, not the product." : ""}` },
          { type: "input_image", image_url: originalUrl, detail: "low" },
          // 흐린 반투명 워터마크는 저해상도로 보면 안 보여서 편집본만 자세히(high) 본다.
          { type: "input_image", image_url: editedUrl, detail: "high" },
          // 2026-12-14 기준컬러: 세 번째 사진은 색 견본(색만 비교).
          // 기준 배경은 상품 색상 맞춤을 끈 경우에도 반드시 세 번째 사진으로 보낸다.
          ...(backgroundRefUrl ? [{ type: "input_image", image_url: backgroundRefUrl, detail: "low" }] : []),
          ...(colorRefUrl && colorRefUrl !== backgroundRefUrl ? [{ type: "input_image", image_url: colorRefUrl, detail: "low" }] : []),
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { watermark: false, changed: false, pose: false };
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    return { watermark: /WATERMARK:\s*yes/i.test(text), changed: /PRODUCT:\s*changed/i.test(text), pose: /POSE:\s*changed/i.test(text), gender: wear && /GENDER:\s*changed/i.test(text), tattoo: wear && /TATTOO:\s*yes/i.test(text), bg: !wear && Boolean(backgroundRefUrl) && /BACKGROUND:\s*different/i.test(text), engrave: !wear && /ENGRAVING:\s*faded/i.test(text) };
  } catch {
    return { watermark: false, changed: false, pose: false };
  }
}

/** 2026-12-17 착용컷 얼굴이 원본과 같은 사람처럼 남았는지(저렴한 모델 1회). 읽기 실패면 null(=모름, 추가 편집 안 함). */
async function faceStillSame(originalUrl: string, editedUrl: string, apiKey: string): Promise<boolean | null> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 20,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Image 1 is an original photo and image 2 is an edited version. Compare ONLY the person's facial features (eye shape and size, eyebrows, nose, lips and mouth, chin and jaw, and the face outline or side profile). Ignore pose, hair, clothing and background. Answer exactly one line: FACE: same if image 2 looks like the same person as image 1 (similar eyes, mouth and profile), or FACE: different if the facial features are clearly redrawn as another person." },
          { type: "input_image", image_url: originalUrl, detail: "high" },
          { type: "input_image", image_url: editedUrl, detail: "high" },
        ] }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    if (/FACE:\s*same/i.test(text)) return true;
    if (/FACE:\s*different/i.test(text)) return false;
    return null;
  } catch { return null; }
}

/** 2026-12-17 얼굴 전용 2차 편집: 1차 결과에서 얼굴 이목구비·옆모습 윤곽만 새로 그린다(귀·귀걸이·머리·옷·배경·구도는 그대로). */
async function redrawFaceOnly(editedDataUrl: string, faceText: string, apiKey: string, size: string, spend: Spend, modelPhoto = ""): Promise<string | null> {
  try {
    const parsed = parseDataUrl(editedDataUrl);
    const form = new FormData();
    form.append("model", "gpt-image-2");
    form.append("size", size);
    form.append("quality", "medium");
    form.append("output_format", "jpeg");
    form.append("prompt", `Redraw ONLY the face of the person in this photo as a clearly DIFFERENT person. New face: ${faceText}. Change the eye shape and size, eyebrows, nose, lips and mouth (the lips must not stick out more than the new face describes), chin, jawline, cheeks and the face outline; when the face is seen from the side, redraw the side profile outline (forehead, nose, lips, chin) as well, so that someone who knew the old face would not recognize it. The face must be a natural, attractive adult with realistic skin and pores. KEEP EXACTLY THE SAME, pixel for pixel where possible: the head position, angle and tilt, the gaze direction, the crop and zoom, the ear, every earring, necklace, hat or other product (shape, size, position, color), the hair color and shape, the neck, hands, clothing, background and lighting. Do not touch anything outside the face. Never add any accessory.` + (modelPhoto ? " MODEL OF THIS SET (overrides the new face text above): the SECOND input image shows the model. The new face in the FIRST image must be exactly that same person (same face shape, eyebrows, eyes, nose, lips and jawline), seen from the angle of the FIRST image. Take ONLY the facial identity from the SECOND image: never its pose, gaze, crop, hair, clothing, background, jewelry or any product." : ""));
    form.append("image[]", new Blob([parsed.buffer], { type: parsed.mime }), "reference-1.jpg");
    if (modelPhoto) {
      const model = parseDataUrl(modelPhoto);
      form.append("image[]", new Blob([model.buffer], { type: model.mime }), "model-of-set.jpg");
    }
    const res = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(130000) });
    if (!res.ok) return null;
    const json = await res.json() as { data?: Array<{ b64_json?: string }>; usage?: ImageUsage };
    addImageCost(spend, json.usage, size, modelPhoto ? 2 : 1);
    const b64 = json.data?.[0]?.b64_json;
    return b64 ? `data:image/jpeg;base64,${b64}` : null;
  } catch { return null; }
}

/** 2026-12-16 모델 요청 글에 포즈(방향·시선·손·표정)를 직접 적었는지. 적었으면 구도 고정보다 그 요청이 우선하고 점검 POSE 줄은 무시한다. */
const POSE_WORDS = /정면|측면|옆모습|옆얼굴|옆으로|뒷모습|뒤돌|시선|바라보|쳐다|고개|턱|손|포즈|자세|표정|웃|미소|올려다|내려다|돌린|돌려|front|side|profile|gaze|pose|hand|chin|smile|looking/i;
function modelNoteOf(body: Record<string, unknown>) { return String(body.modelNote || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200); }
function wantsPoseChange(body: Record<string, unknown>) { return POSE_WORDS.test(modelNoteOf(body)); }

function checkWarnings(check: EditCheck) {
  const warnings: string[] = [];
  if (check.watermark) warnings.push("워터마크 흔적이 남은 것 같습니다");
  if (check.changed) warnings.push("상품 모양이 원본과 달라진 것 같습니다");
  if (check.pose) warnings.push("구도(방향·시선·확대·자르는 위치)가 원본과 달라진 것 같습니다");
  if (check.color) warnings.push("상품 색이 기준 사진과 다른 것 같습니다");
  if (check.bg) warnings.push("배경이 기준 사진과 다른 것 같습니다");
  if (check.engrave) warnings.push("각인·글자가 원본보다 흐려진 것 같습니다");
  if (check.gender) warnings.push("모델 성별이 원본과 달라진 것 같습니다");
  if (check.tattoo) warnings.push("문신이 남은 것 같습니다");
  return warnings;
}

/** 2026-12-14 점검에서 워터마크가 남았다고 나오면 편집본을 한 번 더 다듬는다(워터마크만 지우고 나머지는 그대로). */
const WATERMARK_CLEANUP_PROMPT = `This photo is already finished. Change NOTHING except one thing: remove every remaining trace of an overlaid watermark. Look very carefully, especially across the middle of the product: there may be a very faint, low-contrast, semi-transparent ghost of large letters or a logo (for example "NOID-B", "O-B", "N" or "D"), visible only as slightly lighter or darker letter-shaped patches or outlines in the knit, fabric, skin, hair or background. Erase it completely so that area has exactly the same color, brightness, knit or fabric texture, stitch pattern and shading as the surrounding area, with no ghost, outline, patch, blur or smudge left.

Keep everything else pixel-identical: the product's exact shape, silhouette, brim and edge lines, size, position, color, lightness, texture and folds; the model, pose, face, background, props, lighting, crop and composition. Do not add anything. Letters, logos or engravings physically printed, sewn or engraved on the product stay as they are.`;

async function cleanupWatermark(editedDataUrl: string, size: string, apiKey: string, spend: Spend): Promise<string | null> {
  try {
    const parsed = parseDataUrl(editedDataUrl);
    const form = new FormData();
    form.append("model", "gpt-image-2");
    form.append("size", size);
    form.append("quality", "medium");
    form.append("output_format", "jpeg");
    form.append("prompt", WATERMARK_CLEANUP_PROMPT);
    form.append("image[]", new Blob([parsed.buffer], { type: parsed.mime }), "edited.jpg");
    const response = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(130000) });
    if (!response.ok) return null;
    const data = await response.json() as { data?: Array<{ b64_json?: string }>; usage?: ImageUsage };
    addImageCost(spend, data.usage, size, 1);
    const encoded = data.data?.[0]?.b64_json;
    return encoded ? `data:image/jpeg;base64,${encoded}` : null;
  } catch {
    return null;
  }
}

function promptFor(body: Record<string, unknown>) {
  const kind = String(body.kind || "");
  if (kind === "quick-detail") {
    const style = String(body.style || "clean");
    const sectionKind = String(body.sectionKind || "product");
    const mood = style === "ivory"
      ? "very light off-white ivory jewelry studio, almost white, soft daylight and refined neutral styling; never beige, tan or cream-colored"
      : style === "modern"
        ? "modern pale-gray luxury studio, crisp restrained lighting and contemporary styling"
        : "bright clean white luxury jewelry studio, natural soft lighting";
    // 2026-12-16 제품컷도 분위기(ivory/modern)를 배경·소품 톤에 반영한다. 흰색·은색 상품이 묻히지 않게 아주 연하게. 'clean'은 예전 그대로.
    const studioSetting = style === "ivory"
      ? "with a barely-there ivory studio setting that is almost white (#FBF9F4, only a very faint warmth compared with pure white). It must NEVER look beige, tan, peach, yellow or cream-colored, including in shaded areas. Select at most two simple, subtle new props in the same almost-white ivory: softly folded off-white fabric, a plain off-white ceramic plate, a closed off-white book with absolutely no visible text, or an off-white pedestal. Props must stay behind or beside the product, never overlap it, and never introduce strong colors."
      : style === "modern"
        ? "with a very pale light-gray studio setting (a soft cool light gray #ECEEF0 tone, only slightly off-white so white and silver products still stand out). Select at most two simple, subtle new props in the same pale light-gray tone: softly folded light gray fabric, a plain light gray ceramic plate, a closed light gray book with absolutely no visible text, or a pale gray pedestal. Props must stay behind or beside the product, never overlap it, and never introduce strong colors."
        : "with a bright white-on-white studio setting (this replaces any gray, brown, colored or non-white background). Select at most two simple, subtle new props: sheer white curtain folds, a plain white ceramic plate, a closed white book with absolutely no visible text, a white pedestal, or softly folded white fabric. Props must stay behind or beside the product, never overlap it, and never introduce strong colors.";
    const metalName = ({ rosegold: "rose gold (a warm pinkish copper-gold)", silver: "polished silver (a cool white-gray metal)", gold: "yellow gold (a warm classic gold)", black: "glossy black metal (a deep, even jet-black plated finish with soft natural highlights, not gray or brown)", white: "glossy white metal (a bright clean pearl-white plated finish with soft natural highlights, not silver, gray or cream)" } as Record<string, string>)[String(body.color || "original")];
    // 2026-12-14 네이비: 금속이 아니라 상품(원단) 자체 색을 바꾼다(머플러·모자 등). 모양·질감은 그대로.
    // 2026-12-14 실제 상품 네이비는 채도 낮은 회청색(스틸 블루, 약 #4f6a8f). 진한 남색으로 만들면 안 된다.
    const productRecolor = body.hasColorReference === true
      ? "EXACTLY the same color as the product shown in the LAST input image (the COLOR REFERENCE swatch photo): match its hue, saturation and lightness as closely as possible. That last image is used ONLY as a color sample: never copy its shape, item, composition, background, hands or anything else from it. IF THE PRODUCT IS JEWELRY OR METAL: also copy the swatch's surface finish onto the product's metal parts: the matte versus polished balance, the contrast between bright highlights and dark areas, and the dark oxidized or shadowed gaps and recesses between links or around engraving, even if the first image's metal has none of these. Link shape, size, count, angle and position stay exactly as in the FIRST image"
      : String(body.color || "") === "navy" ? "a soft, muted STEEL-BLUE NAVY: a grayish slate or denim blue of medium-dark lightness and low saturation, close to #4F6A8F. It must NOT be dark midnight navy, ink navy or near-black, NOT bright, royal or cobalt blue, and NOT purple" : "";
    const recolorTarget = recolorTargetNoun(body.category);
    // 2026-12-16 '같은 상품이에요' 체크: 기준(두 번째 사진)이 같은 상품이므로 상품 색감·밝기를 기준에 맞춘다. 색 변경(컬러 선택)이 있으면 그쪽이 우선이라 쓰지 않는다.
    const matchColor = body.matchProductColor === true && String(body.sectionKind || "product") !== "wear" && !productRecolor && !metalName;
    const colorMatchRule = "PRODUCT COLOR MATCH (user-confirmed: the SECOND input image shows the SAME product, photographed with better lighting; this REPLACES the color part of the top priority rule and any product color lock): the true colors of this product are the colors seen in the SECOND image. The FIRST image only looks darker, duller, muddier, grayer or color-shifted because of poor lighting and camera. In the output, re-grade the product so its hue, saturation, brightness and metal shine match the product in the SECOND image: for example a dull dark brownish-red heart becomes the same bright clean red, and a dull pinkish or brassy metal becomes the same gold or rose gold as in the second image. Match each part of the product separately (stones, enamel, resin, fabric, metal parts). Everything else about the product stays exactly as in the FIRST image: shape, angle, size, position, crop, zoom, and the number and arrangement of pieces. Never copy the second image's angle, crop, composition or number of items." + (body.matchHex && !(body.matchHex as ColorRead).multi ? ` MEASURED TARGET: the product body color in the SECOND image is about ${(body.matchHex as ColorRead).product}. The product body in the output must be this color (about ${(body.matchHex as ColorRead).product}) even if the product in the FIRST image is white, cream, brownish or any other color: recolor it to this target while keeping its shape, size and the shading and highlights of its surface. Do not leave it white or brown if the target is gray.` : "");
    const colorRule = productRecolor
      ? `\n\nPRODUCT COLOR CHANGE (requested by the user; this overrides every instruction to keep the product color). TARGET: ONLY the ${recolorTarget}. Recolor ONLY that one item to ${productRecolor}, evenly on every part of it, keeping its exact shape, silhouette, size, position, folds, shading, fur, boucle or knit texture and highlights; the result should look like the same item photographed in that color, with natural light and shadow, not darker overall. Keep small trims, stitching or details that are a different color from its main body in their own original color. EVERY OTHER ITEM keeps its exact original color: if the person also wears a hat, cap, scarf, gloves, bag, clothing or jewelry that is not the ${recolorTarget}, never recolor it (a black hat stays black). Do not change the model's skin, hair, clothing or the background because of this; all other instructions still apply.`
      : metalName
      ? `\n\nCOLOR CHANGE (this overrides every earlier instruction to keep the metal color): recolor ONLY the metal parts of the jewelry to ${metalName}, evenly on every metal part (hoops, posts, chains, settings, clasps), keeping the same finish, reflections and highlights. Keep every link's shape, thickness and 3D relief exactly as in the input; only the metal color changes. Do not recolor stones, pearls, shell, enamel, leather, epoxy or black decoration. Everything else about the jewelry (shape, thickness, size, stone count and cut, engravings, position) stays identical. This "only the metal" restriction applies to the JEWELRY alone: the model's clothing color, background color, skin tone, eyes and hair must STILL be changed exactly as the appearance rules above require (for example, clothing must still become white and the background white). Changing the metal color never means keeping the original clothing, background or skin, and all other instructions above still apply.`
      : "";
    // 2026-11-17 어두운 부분·빛반사로 안 보이는 금속 테두리 보정. 색 이름을 고정하지 않고 "원본 금속 색" 또는 선택한 컬러를 따른다.
    const edgeColorText = metalName
      ? `the requested ${metalName}`
      : matchColor ? "the metal color of the product in the SECOND input image"
      : "the same metal color as in the input (rose gold stays rose gold, yellow gold stays gold, silver stays silver)";
    // 2026-12-22 장신구 '기준컬러'(실제 색 견본 사진): 색만이 아니라 마감(무광/광택, 명암, 검은 틈, 밝기)을 견본 그대로 따른다. 위 '밝고 깨끗하게·선명하게' 지시보다 우선.
    const sampleIsFabric = /머플러|목도리|스카프|넥워머|모자|버킷|비니|캡|베레|장갑|가방|muffler|scarf|hat|cap|beanie|glove|bag/i.test(String(body.category || ""));
    const sampleFinishRule = body.hasColorReference === true && !sampleIsFabric
      ? "\n\nSAMPLE FINISH PRIORITY (user-confirmed; this OVERRIDES the SHADOW AND METAL EVENNESS and SURFACE CLEANUP AND SHARPNESS paragraphs and any instruction to make the jewelry bright, clean, polished or evenly lit): the LAST input image is a photo of the REAL product in the target color. The jewelry in the output must look like that exact real product: match its overall brightness and tonal range (do NOT make it brighter, shinier, cleaner or more mirror-like chrome than the sample), its mix of satin or matte surfaces and narrow polished edges, the strong contrast between light metal and solid black, and especially the DEEP BLACK gaps, recesses and hollows between and inside the links, which must be filled with solid dark black exactly like the sample (never silver, gray or light). Link bodies must be as thick and sculpted as in the sample, not thin or flat. Balance of light and dark must match the sample: the flat top faces and inner bars of each link are LARGE areas of light silver-gray with a soft satin sheen (clearly light, never dark, never gunmetal), and each link has a broad, bright, glossy polished rim with strong white specular highlights along its edges, so the chain reads as shiny bright stainless steel. Solid black appears ONLY in the deep recesses behind and between the links, never over the link faces. Avoid a dull, flat matte or dark result. BOTH qualities are required at the same time: bright silver link faces AND clearly visible solid black gaps between every pair of neighboring links and inside each link's hollow, along the whole visible chain including the small links near the clasp. A bright chain with no black gaps is wrong, and a dark chain with no bright faces is wrong. The sample is only a finish reference: the number, size, shape, spacing, angle and position of the links and clasp stay exactly as in the FIRST image."
      : "";
    // 2026-12-24 '같은 상품' 마감 맞춤: 색만 맞추면 위의 '그림자·금속 고르게' 문단 때문에 앞면(은색)·옆면(유광 검정) 대비가 뭉개져 무광 회색이 된다. 부위별 색·광택·대비는 두 번째 사진을 따르게 하고 그 문단들보다 우선한다(모양·글자·구도는 첫 사진 그대로).
    const matchFinishRule = matchColor && !sampleIsFabric
      ? "\n\nSAME PRODUCT FINISH PRIORITY (user-confirmed; this OVERRIDES the SHADOW AND METAL EVENNESS, SURFACE CLEANUP AND SHARPNESS and COLOR AND SHINE FIDELITY paragraphs wherever they would keep the FIRST image's dull or flat look): the SECOND image is a good photo of the very same product, so the output must look like that product. Which part is silver and which part is black (or any other color) is decided ONLY by the FIRST image: a surface that is silver or light metal in the FIRST image stays silver in the output, and a surface that is black in the FIRST image stays black. Dark shading, shadows and reflections that happen to be on a silver face in the SECOND image are lighting, NOT the material color: never turn a silver face dark, gray or black because the SECOND image shows it shaded, and never copy the SECOND image's dark patches onto the output; only copy the gloss, sharpness and brightness style of each part. Copy its finish PART BY PART: for every distinct part (front face, side wall or edge, back, chain, links, engraved or raised lettering, stars or patterns, stones), use the same color, the same glossy-versus-satin-versus-matte surface, the same mirror-bright reflections and white specular highlights, and the same light-to-dark contrast as the same part in the SECOND image. A mirror-bright silver face next to a glossy black side wall must stay a bright silver face next to a glossy black side wall; never merge the parts into one uniform gray, never make the whole product matte, dull, dark or flat, and never reduce the contrast between neighboring parts. Lettering and patterns must stay crisp, with clear dark-versus-bright separation like the SECOND image. Chains and links keep bright polished faces with deep dark gaps like the SECOND image. Only the finish (color, gloss, reflection, contrast, sharpness) is copied; the shape, outline, size, thickness, letters, symbols, pattern layout, angle and position of every piece stay exactly as in the FIRST image, and nothing from the SECOND image's composition is added."
      : "";
    // 2026-12-24 뿌옇고 탁한 결과 방지: '부드러운 빛·고르게·깨끗하게·원본에 가깝게' 문단이 광택·대비를 죽여 무광 회색이 된다. 기준 사진이 있는 제품컷은 맑고 선명한 유광 마감을 요구하고 그 문단들보다 우선한다(모양·글자·구도는 그대로).
    const clarityRule = body.hasStyleReference === true && !sampleIsFabric && String(body.sectionKind || "product") !== "wear"
      ? "\n\nCLARITY AND GLOSS PRIORITY (user-confirmed; this OVERRIDES every instruction about soft lighting, soft focus, evenness, smoothing, keeping the input's look, and the NATURAL SPARKLE subtlety limit): the output must look like a crisp, high-contrast professional jewelry photograph with NO haze, NO milky or gray veil, NO low-contrast flat look and NO dull cast over the product. Polished black parts must be deep, rich, glossy jet black with crisp mirror-like reflections; polished silver parts must be clean, clear, cool bright silver with sharp white specular highlights and clear dark-to-bright separation (never muddy gray, beige, yellowish or foggy); chains must glint with bright highlights on every link. Faceted stones and cubic zirconia (only where the FIRST image already has them) must show crisp bright facet sparkle. Local contrast and edge definition must be high and clean, with fine detail sharp. Do not add glow, bloom, star-shaped flares, new stones or reflections that do not belong to the product, and do not change shape, letters, engraving layout, size, angle or position."
      : "";
    // 2026-12-24 착용컷: 작은 상품이 흰 옷·피부 반사로 물들거나(은색→갈색·로즈골드), 검정 테두리가 회색이 되거나, 각인이 다른 글자로 다시 그려지는 문제 방지.
    const wearPartRule = "\n\nWORN PRODUCT PART COLORS AND LETTERING (user-confirmed; part of the top priority product rule): even when the product is small in the frame, every part of it keeps its own exact color and finish from the FIRST image: silver or white metal stays cool silver (never copper, brown, beige or rose gold), solid black parts such as a black rim, frame, side wall or star stay solid deep black (never gray, brown or washed out), gold stays gold. The product must NOT pick up a color cast from the skin, the shirt, the new background or the lighting: never tint it warm, pink or orange because of nearby skin, and never lighten or gray out its dark parts because the new clothing or background is white. Engraved, embossed or printed letters, numbers and symbols stay exactly as they are in the FIRST image (same letters, same spelling, same layout, same readability); never redraw them as different words, never blur or erase them, never invent new text. If the lettering is too small to read, keep it as the same tiny marks in the same place rather than writing other letters.";
    // 2026-12-28 착용컷이 필터를 낀 것처럼 뿌옇고 귀걸이 색·광택이 빠지던 문제('airy'·'어두운 부분 올리기' 지시). 위 밝기 지시보다 우선.
    const wearCrispRule = `\n\nNO FILTER LOOK, TRUE PRODUCT COLOR AND GLOSS (user-confirmed; this OVERRIDES the SHADOW AND METAL EVENNESS paragraph and every 'bright', 'airy', 'luminous' or 'soft light' wording wherever they would wash the picture out): the result is a crisp, clear, natural photograph with NO haze, NO milky or white veil, NO soft-focus or bloom, NO faded or pastel grading and no lifted gray blacks. Bright means a light backdrop with correct exposure, not an overexposed picture: hair and eyes stay deep and rich, skin keeps natural tone and texture, highlights are not blown out. ${metalName || productRecolor ? "The product keeps the requested color, saturated and glossy, with real dark reflections and sharp highlights." : "The product has EXACTLY the color depth and shine of the FIRST input image: the same metal hue and saturation (rose gold stays a clear warm rose gold, never pale, whitish, cream or beige), the same darker reflections along its edges and the same crisp specular highlights. Never lighten, desaturate, whiten or flatten the product."} The product is in sharp focus with clearly defined edges against skin and hair.`;
    // 2026-12-24 착용컷 '상품 모양 참고': 어두운 옷에 묻혀 안 보이던 상품 부위(검정 테두리 등)를, 칸에 있는 깨끗한 제품 사진으로 알려 준다.
    const shapeRefRule = body.hasShapeReference === true
      ? `\n\nPRODUCT SHAPE REFERENCE (part of the top priority product rule): the ${body.shapeRefLast === false ? "second-to-last" : "LAST"} input image is a clean product-only photo of the SAME product. Use it ONLY to learn the product's true construction and the true color of each part (for example a silver front plate sitting on a black frame, a stepped top, a bail, a star, the lettering). In the worn photo some parts may be hidden or blended into dark clothing or shadow in the FIRST image; in the output draw the product with its true construction exactly as in that reference photo, seen from the worn photo's own angle: every part that the worn photo's angle makes visible must be drawn clearly, with each part in its own true color. Parts that are black in the reference (a frame or back layer peeking out around the plate, a block or shoulder where the bail attaches above the plate) must be drawn in solid black wherever the worn photo's angle shows them, so they stay readable against the new light clothing. TRACE THE REAL SILHOUETTE, do not decorate: copy the exact outline of the reference product piece by piece, never draw a generic uniform rectangular border or an even outline around the plate; keep the reference's proportions, so the black edges are as thin or thick, and as uneven, relative to the plate as in the reference, the black block above the plate keeps its own narrower width and height and its step down to the plate, and the corners keep their real small rounded radius (never razor-sharp square corners, never fully round). Where the reference shows no black (for example the plate's lit edge or the silver bail), draw none. Never copy the reference photo's angle, size, crop, background, lighting or composition, never add the reference's chain, props or a second copy of the product, and the worn product keeps the same position, scale, orientation and number of pieces as in the FIRST image.`
      : "";
    // 2026-12-24 각인·인쇄 글자: 판이 하얗게 날아가거나 밝기·광택을 기준에 맞추다 글자가 묻히지 않게 한다. '같은 상품' 마감 규칙·고르게 문단보다 우선(글자 모양·배치는 그대로).
    const engraveRule = "\n\nENGRAVING AND LETTERING LEGIBILITY (user-confirmed; this OVERRIDES the SAME PRODUCT FINISH PRIORITY, SHADOW AND METAL EVENNESS, SURFACE CLEANUP AND SHARPNESS paragraphs and any instruction to make metal brighter, shinier or cleaner): if the product has engraved, embossed, stamped or printed letters, numbers or symbols, they must be at least as easy to read in the output as in the FIRST image: keep a clear brightness difference between the letters and the plate or surface they sit on, never let the plate or the letters blow out to white, never flatten the plate to the same tone as the letters, and keep the plate a medium, readable metal tone with only small, soft highlights instead of large pure-white glare areas. Keep every letter's exact shape, spelling, size, spacing, line breaks and position as in the FIRST image: never redraw, rewrite, add, remove or invent letters.";
    // 2026-12-22 제품컷: 광택 있는 금속·보석·유리 제품은 원본 하이라이트 자리에 아주 약간의 자연스러운 반짝임을 살린다(모양·색·마감은 그대로).
    const sparkleRule = "\n\nNATURAL SPARKLE (only when the product has a glossy, polished or faceted surface, such as polished metal, gemstones, crystals, glass or pearls with a sheen; skip it completely for matte metal, fabric, leather, plastic, wood or any matte product): let the product's existing highlights glint softly and naturally, like a well-lit studio jewelry photograph: slightly crisper, brighter specular highlights and a few tiny soft glints exactly where the input already has bright highlights or facet edges, on the product only. STRICT LIMITS: never add star-shaped glitter, lens-flare stars, bokeh, light rays, glow, sparkles floating in the air or on the background, or reflections that are not already there; never change the product's shape, size, count, color, finish, engraving or stone cut because of the sparkle; the effect must be subtle enough that the product still looks exactly like the input product.";
    const toneRule = `\n\nSHADOW AND METAL EVENNESS: gently lift small dark patches, muddy shadows and dull dark spots on the jewelry itself so every part looks bright, clean and evenly lit. Where strong glare or reflection washes out a metal edge, rim or bezel, restore it: rebuild the missing, erased or hidden part of the edge as one continuous, even metal color using ${edgeColorText}, following the product's own outline exactly (continue the visible curve and thickness of the same edge, so the restored edge has the same size, thickness and position as the real product). Restoring a lost edge is required, but never move, thicken, thin, enlarge or reshape an edge that is already visible, and never change the size of any pearl or stone. Do not change the jewelry's shape, size, proportions or details, and keep every non-metal part (enamel, stone, pearl, shell, epoxy) in exactly its own color. Do not blur, and do not make the image look washed out or flat: keep natural highlights and a little depth. EXCEPTION: never lighten the dark gaps, recesses or shadow lines between chain links or in engravings, and never remove the matte-versus-polished contrast; those dark lines are real product structure (or requested finish) and must stay clearly dark.\n\nSURFACE CLEANUP AND SHARPNESS: remove small specks, dust, dots, scratches and blotchy marks on the enamel, stone, resin and other colored surfaces of the jewelry so each surface looks smooth, clean and evenly colored, while keeping that surface's exact original color (do not shift its hue or saturation). Make the whole jewelry crisp and sharp: clear, well-defined edges where the metal meets the colored surface and where the jewelry meets the background (also restoring edges that are faint, erased or hidden, along the product's true outline), fine detail preserved, with no blur, haze, soft focus or noise. Sharpening never changes the position, shape or size of an existing edge. Never invent new details, patterns or engravings that are not in the input.\n\nCOLOR AND SHINE FIDELITY: keep the metal's hue, saturation and brightness as close to the input as possible. Never shift it toward orange, yellow, red or pink: rose gold must stay a soft pinkish copper tone and must not turn orange, yellow gold must stay gold, silver must stay a cool white-gray. Keep the metal's natural specular highlights, reflections and glossy sheen visible with gentle contrast; do not flatten them into a dull, matte or plastic-looking surface.${metalName || productRecolor ? "" : "\n\nPRODUCT COLOR AND BRIGHTNESS LOCK (highest priority for the product itself): the product (the jewelry, and also any hat, cap, bag, scarf, glove or other accessory it is shown with) must keep EXACTLY the same color, lightness and darkness as in the input photo. A gray item stays the same gray with the same lightness: never lighten, whiten, wash out, fade or brighten it, and never make it paler or more silver than in the input; a dark item stays equally dark. The \"bright, airy\" look and the bright studio direction apply ONLY to the background, skin and the model's clothing, never to the product itself. Keep the product's own shading, folds, fabric texture and contrast; do not flatten or over-expose it."}`;
    // 2026-12-11 상품 형태 최우선 잠금 + 워터마크 완전 제거. 귀 노출 지시는 귀걸이일 때만 쓴다(모자·헤어악세서리 등은 귀를 가려도 그대로 둔다).
    const earProduct = isEarProduct(body.category);
    const shared = `ABSOLUTE TOP PRIORITY RULE (it overrides every other instruction below): the PRODUCT shown in the photograph (jewelry, hat, cap, hair accessory, bag, scarf or any other item for sale) is a rigid, unchangeable object. Never change its shape, silhouette, brim or edge lines, length, size, proportions, position, how it sits on the body, color, material texture, pattern, stitching, hardware, printed or engraved lettering, or logo that is physically part of the product. Never redesign, straighten, lift, shorten, reshape, add or remove any part of it. If the product covers the ears, hair, neck or any body part, it must keep covering them exactly as in the input: never expose an ear or move the product to show anything. It is always better for the output to hide an ear than to alter the product in any way.

WATERMARK REMOVAL (mandatory): any watermark, shop name or brand overlay that was added on top of the photograph (for example large semi-transparent letters such as "NOID-B", "O-B" or "N", copyright marks, corner logos, text overlays, stamps) is NOT part of the product and must be removed completely, even where it lies across the product, the model or the background. Watermarks are often VERY FAINT: a large, low-contrast, semi-transparent ghost of letters or a logo placed across the center of the photo or repeated in a grid, visible only as slightly lighter or darker letter-shaped patches in knit, fabric, skin or background. Inspect the whole photo, especially the middle of the product, and treat any such letter-shaped tonal pattern as a watermark to erase. Leave no ghost, faint outline, lighter or darker patch, blur or smudge of it: the cleaned area must have exactly the same color, brightness, knit or fabric texture, stitch pattern and shading as its surroundings. Removing the watermark must never change the product's shape, edges, color or texture. Rebuild the area underneath naturally so it continues the surrounding fabric texture, skin, hair, wall, fur or backdrop seamlessly, and never create white patches, blank areas, borders or empty margins where it was. Only letters, logos or engravings that are physically printed, sewn, stamped or engraved on the product itself stay exactly as they are.

${productRecolor ? `PRODUCT COLOR: the user asked to recolor the product to ${productRecolor}; apply exactly that color as described in the PRODUCT COLOR CHANGE rule below and keep everything else about the product identical.${body.hasColorReference === true ? " Take the color ONLY from the LAST input image (the color reference); never take it from any other input image." : " Never take the product color from any other input image."}` : matchColor ? colorMatchRule : (body.hexOnly === true && body.matchHex && !metalName && String(body.sectionKind || "product") !== "wear") ? `PRODUCT COLOR TARGET (user-confirmed; this REPLACES the color part of the top priority rule): the main body of the product (for pearls, the pearl body) must be the measured color about ${(body.matchHex as ColorRead).product}, even if the input product looks white, cream, brownish or another color. Recolor the whole product body to this target with the natural shading and highlights of its surface; metal parts keep their own color. Shape, size, angle, position, count and crop stay exactly as in the input.` : `PRODUCT COLOR LOCK (part of the top priority rule): the product keeps EXACTLY the same hue, saturation and lightness as in the FIRST input image. An orange hat stays the same orange, a gray hat stays the same gray, a black item stays black; never turn it beige, brown, camel, cream, white or any other color, and never desaturate, fade or lighten it. If another input image shows a similar product in another color, ignore that color completely. Every rule below about bright, airy, white, neutral or non-vivid colors applies ONLY to the background, skin and the model's clothing, NEVER to the product.`}

The single input image is the exact photograph to edit. The output must contain the same exact product, not a similar or redesigned item.`;
    if (sectionKind === "wear") {
    const look = (body.look || null) as { skin?: string; eyes?: string; hair?: string; hairstyle?: string; clothing?: string; garment?: string; background?: string; face?: string } | null;
    const hasLookReference = body.hasLookReference === true;
    // 2026-12-16 모델 요청 글로 먼저 만든 얼굴 참고 사진(두 번째 입력). 기준을 안 눌렀을 때만 쓰고 얼굴·피부만 따른다.
    const hasFaceReference = body.hasFaceReference === true && !hasLookReference;
    // 기준 사진에서 읽은 옷·머리·배경 글이 있으면(기준 사진을 못 보낼 때도) 그것을 계절 선택·반대 머리색·분위기보다 우선한다.
    const lookFromReference = body.lookFromReference === true;
    const isClean = style !== "ivory" && style !== "modern";
    // 2026-12-17 모델 성별 고정: 상품 성별 '남성'이면 무조건 남자, 아니면 원본 사진에서 읽은 성별. 화면의 무작위 옷·머리 후보가 여성용이라 남자 원본이 여자로 바뀌었다.
    const modelGender = String(body.modelGender || "");
    const isMan = modelGender === "male";
    // 2026-12-18 원본에 얼굴(눈·코·입)이 없는 클로즈업(손·팔찌·반지, 턱 아래 가슴 컷 등): 얼굴·머리를 바꾸라는 지시를 빼고,
    // 화면 밖의 머리·얼굴·어깨를 새로 그리지 않게 한다. 손 클로즈업에서 AI가 바꿀 얼굴을 만들려고 줌아웃해 상반신 컷이 되었다.
    const noFace = body.faceVisibleRead === false;
    const noFaceBlock = noFace
      ? "\n\nNO-FACE CLOSE-UP LOCK (second only to the product rule; it overrides every face, eyes, hair, hairstyle, model request and gender line below): the FIRST input image does NOT show the person's face (it is a close-up of hands, wrist, neck, chest or another body part, and the eyes and nose are outside the frame). The user cropped this close-up on purpose. The output must stay the SAME close-up: identical crop edges, camera distance and zoom, so the hands and the product fill the frame at exactly the same size and position as in the input. NEVER zoom out, never widen the view, and never add a face, eyes, nose, head, hair, ears, shoulders or any body part that is outside the input frame. If the chin, lips, neck or part of the jaw are visible at the edge, keep them cut by the frame at exactly the same place and do not reveal more of the face. Edit ONLY what is already visible inside the frame: the skin tone and texture of the visible skin (clean, natural, no tattoo), the clothing or sleeve color and fabric, and the background. Ignore every instruction about the face, eyes, hair color or hairstyle, because they are not in this photo. Keep the hands, fingers and arms in exactly the same pose, position and size. ARM AND SLEEVE LOCK (as strict as the composition rules): the forearm, wrist, hand and product keep exactly the same direction, angle, bend and position in the frame as in the first image (a wrist bent downward stays bent downward; never rotate, lift, straighten or mirror the arm). Only the clothing is redrawn, inside the same silhouette. When the requested clothing has shorter sleeves than the garment in the input (for example a short-sleeved T-shirt instead of a long sleeve), the sleeve cuff that covered the wrist must disappear: show natural bare skin of the forearm continuing along the SAME arm outline where the old sleeve was, and the short sleeve hem sits high up on the upper arm or outside the frame. The background clothing areas (the torso, lap or other sleeve) must become the same new garment, consistent in color, fabric and sleeve length, never a leftover of the old garment."
      : "";
    const genderLock = isMan && noFace
      ? "\n\nMODEL GENDER LOCK (second only to the product rule): the hands, wrists, arms, neck and chest visible in the input belong to an adult MAN and must stay clearly masculine (masculine hands, knuckles and wrists, men's clothing). Do not add his face, head or hair; this lock never changes the crop."
      : isMan
      ? "\n\nMODEL GENDER LOCK (second only to the product rule; it overrides every appearance line, the model request and any reference image): the model in the output MUST be a MAN, an adult Korean man with a clearly masculine face, jawline, neck, shoulders and body, a short men's hairstyle, no makeup and no feminine clothing or styling. Never draw a woman. Draw a different man's face, not the input's face."
      : modelGender === "female"
        ? "\n\nMODEL GENDER LOCK (second only to the product rule): the model in the output MUST be a WOMAN, the same gender as in the input. Never turn her into a man."
        : "";
    const tattooRule = "\n\nTATTOO REMOVAL (always): if the input shows any tattoo on the skin (arms, hands, fingers, neck, chest, shoulders or anywhere), remove every tattoo completely and draw plain, clean natural skin there with the same skin tone, texture and lighting as the surrounding skin. Leave no faint ink, outline or color patch. A tattoo is never part of the product: never change the product, the hands' pose or the composition while removing it.";
    const skinLine = isClean
      ? "skin tone: bright, clean and luminous fair skin that stays as light as the input photo or lighter; neutral and natural, with NO pink, rosy, peach, orange, yellow or beige cast and never darker or duller than the input"
      : look?.skin ? `skin tone: exactly ${look.skin}` : "skin tone: a noticeably different natural skin tone and undertone";
    const eyesLine = look?.eyes ? `eyes: ${look.eyes}, without changing where the eyes are` : "eyes: a different natural eye shape and eye color, without changing where the eyes are";
    // 2026-12-16 '모델 요청' 칸: 기준(앵커)을 쓰지 않은 사진은 얼굴·머리·나이·포즈를 따르고, 기준을 쓴 사진은 포즈 요청만 따른다.
    const anchored = hasLookReference || lookFromReference || body.anchorUsed === true;
    const modelNote = modelNoteOf(body);
    const poseOverride = Boolean(modelNote) && wantsPoseChange(body);
    const modelRequest = Boolean(modelNote) && !anchored;
    // 2026-12-16 '포즈 약간 바꾸기'(기본 꺼짐): 기준을 안 눌렀고 모델 요청에 포즈가 없을 때만 고개·시선·손 위치를 조금 바꾼다.
    const poseVary = body.poseVary === true && !anchored && !poseOverride;
    const faceLine = hasLookReference
      ? "face: IDENTICAL to the person in the SECOND input image (same face shape, forehead, eyebrow shape, eye shape and eyelid, nose bridge and tip, lip shape and fullness, jawline, cheek contour and smile style). The face of the first input image must NOT appear in the output at all. The SECOND image defines ONLY who the person is, never the pose: the head orientation (turn left or right, tilt, chin up or down), gaze direction, expression intensity and the placement of the eyes, nose and mouth must follow the FIRST image exactly, even if the SECOND image shows a frontal face"
      : hasFaceReference
      ? "face: IDENTICAL to the person in the SECOND input image, a new model made for this set (same face shape, forehead, eyebrow shape, eye shape and eyelid, nose bridge and tip, lip shape and fullness, jawline, cheek contour and skin tone). The face of the FIRST input image must NOT appear in the output at all: the person in the FIRST image is replaced by the person in the SECOND image. The SECOND image defines ONLY who the person is and never the pose, hair shape, clothing or background: the head orientation (turn, tilt, chin up or down), gaze direction, expression, face size in the frame, the hand under or near the chin and the placement of the eyes, nose, mouth and ears must follow the FIRST image exactly, even if the SECOND image is frontal. The COMPOSITION LOCK freezes placement, size and angle, not identity: redraw the face as the SECOND image's person in exactly the same place"
      : lookFromReference && look?.face ? `face: the same woman or man as the model of this set: ${look.face}. Change the facial FEATURES of the input to this face; never change the head orientation, head tilt, gaze direction, expression, face size in the frame, or where the eyes, nose and mouth are placed` : `face: a COMPLETELY DIFFERENT PERSON, a stranger who looks nothing like the input. Redraw EVERY facial feature with a clearly new design: a different face shape and jawline, forehead, eyebrow shape and thickness, eye shape, eye size and eyelid type, nose bridge, width and tip, lip shape and fullness, cheekbones and chin. Someone who knew the person in the input must NOT recognize her or him; if the output could pass for the same person, the task has failed. Still a natural, attractive adult${isMan ? " MAN with a masculine face" : modelRequest ? "" : " of the same gender and age range"}. ${poseOverride ? "The face size in the frame stays the same." : "This identity change must NEVER change the head orientation, head tilt, gaze direction, expression, face size in the frame, or where the eyes, nose and mouth are placed: those stay exactly as in the input."}`;
    // 2026-11-30 참고 사진(두 번째)의 얼굴을 따르다 보니 3장 모두 같은 정면 얼굴이 되었다. 편집할 사진의 고개 방향을 글로 읽어 따로 못 박는다.
    const headPose = String(body.headPose || "").trim();
    const poseLine = poseVary
      ? "body pose: change the pose SLIGHTLY and naturally so this photo does not look like a copy of the input: turn or tilt the head by a small amount (about 10 to 20 degrees), shift the gaze a little, and place the hands or arms differently if they are visible. The shoulders, camera distance, zoom and crop edges stay the same as the FIRST input image, and the angle must keep the product fully visible, unobstructed and unchanged (for a hat or earring never turn the head so far that the product is hidden or looks different; if a hand would hide the product, move the hand away). Never change the product to match the new pose"
      : poseOverride
      ? `body pose: as requested by the user in the MODEL REQUEST below (head direction, gaze, expression, hands and arms). Follow the requested pose instead of the input's pose; if a hand or arm in the input covers or touches the face and the request says otherwise, redraw it as requested. Keep the same camera distance, zoom and crop edges as the FIRST input image, and keep the product fully visible and unchanged`
      : hasLookReference
      ? `body pose lock: the head, neck, shoulders and collarbones must keep exactly the same orientation, tilt and angle as the FIRST input image${headPose ? ` (${headPose})` : ""}, and the collar or neckline opening must keep the same shape and the same left-right asymmetry as in the FIRST image. If the FIRST image is turned to a side or tilted, the output must be turned and tilted the same way; never turn the body toward the camera because the SECOND image is frontal. Redraw the SECOND image's identity rotated into the first image's pose, so each photo of the set shows a natural, different angle`
      : `body pose lock: keep exactly the head orientation, neck tilt, shoulder angle and gaze direction of the input${headPose ? ` (${headPose})` : ""}, and keep the same collar or neckline opening shape and the same left-right asymmetry as the input; never turn the body or head toward the camera`;
    // 2026-12-14 원본 머리색의 반대로: 검정·진갈색이면 연갈색, 밝은 색이면 검정(원본 모델과 확실히 달라 보이게). 읽기 실패 시 기존 방식.
    const originalHair = String(body.originalHair || "");
    // 2026-12-15 '기준' 착용컷(두 번째 사진)이 있으면 머리색은 원본의 반대가 아니라 기준 사진과 똑같이 한다.
    const hairLine = hasLookReference
      ? "hair color: IDENTICAL to the hair color of the person in the SECOND input image (same shade and tone); ignore any other hair color rule"
      : lookFromReference && look?.hair ? `hair color: exactly ${look.hair}, the same shade as the model of this set` : originalHair === "dark"
      ? "hair color: a DARK CHOCOLATE BROWN, only slightly lighter than black: clearly brown rather than black, but deep and dark, never light, honey, ash, caramel or golden brown; the same shade on every photo of this set"
      : originalHair === "light"
        ? "hair color: natural BLACK (deep soft black), clearly darker than the input photo's light hair, the same shade on every photo of this set"
        : look?.hair ? `hair color: exactly ${look.hair}, the same shade on every photo of this set` : "hair color: a clearly different natural hair color";
    // 2026-12-08 AI 편집 '의상 선택'(자동/겨울/봄·가을/여름)과 추가 요청 입력칸. 자동이고 입력이 없으면 예전과 똑같이 동작한다.
    const outfit = String(body.outfit || "auto");
    const outfitNote = String(body.outfitNote || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    const seasonGarment = ({
      winter: "warm winter clothing suited to cold weather, such as a cozy knit sweater, a turtleneck, a cardigan or a coat, optionally with a scarf worn so it never covers the jewelry; absolutely no sleeveless, strapless, camisole or tank tops and no bare shoulders",
      summer: "light summer clothing, such as a sleeveless or short-sleeved top",
    } as Record<string, string>)[outfit];
    const menGarment = outfit === "winter" ? "a men's knit sweater or crew-neck sweatshirt with a masculine cut" : "a plain men's crew-neck T-shirt or a simple men's shirt with a masculine cut";
    const garmentDesign = (lookFromReference && look?.garment) || (isMan ? menGarment : "") || seasonGarment || look?.garment || "a smooth top with a clean round neckline, no ruffles, frills or lace";
    const clothingLine = hasLookReference
      ? "clothing: the IDENTICAL garment as in the SECOND input image (same design, color and fabric), adapted naturally to the pose of the first image. The garment of the first input image (its ruffles, frills, straps, collar, sleeves, pattern and texture) must NOT be kept. The neckline must sit at about the same height as in the first image so the jewelry stays fully visible and unobstructed"
      : lookFromReference && look?.clothing
        ? `clothing: color exactly ${look.clothing}, drawn as ${garmentDesign}. The garment of the input photo must NOT be kept. The neckline must sit at about the same height as in the input so the product stays fully visible and unobstructed`
      : isClean
        ? `clothing: white or off-white ONLY, redrawn as ${garmentDesign}. The garment of the input photo (its ruffles, frills, straps, collar, sleeves, pattern, folds and texture) must NOT be kept: draw a clearly different garment. Any blue, floral, patterned, pink, colored or dark clothing in the input must become plain white. The neckline must sit at about the same height as in the input so the jewelry stays fully visible and unobstructed`
        : look?.clothing ? `clothing: color exactly ${look.clothing}, redrawn as ${garmentDesign}. The garment of the input photo (its ruffles, frills, straps, collar, sleeves, pattern and texture) must NOT be kept: draw a clearly different garment. The neckline must sit at about the same height as in the input so the jewelry stays fully visible and unobstructed` : "clothing: a clearly different garment design and color (the neckline must sit at about the same height as in the input so the jewelry stays fully visible)";
    // 사용자가 직접 적은 요청은 계절 선택·기본 옷 규칙보다 우선한다(착용 사진에 처음 만드는 경우만. 기준 사진이 있으면 기준 옷을 따른다).
    // 2026-12-22 사용자가 의상 요청을 적었으면 기준 사진이 있어도 요청이 우선한다(기준 사진은 얼굴·머리·배경만 따르고, 옷 색을 따라 요청이 무시되던 문제).
    const clothingBase = outfitNote
      ? `clothing: exactly as the user requested: "${outfitNote}"${seasonGarment ? `, in a style fitting ${seasonGarment}` : ""}. The garment of the input photo must NOT be kept: draw this clothing instead. ${earProduct ? "Keep the model's neck and ear area unobstructed so the jewelry stays fully visible, and never let the clothing, scarf or hair cover the jewelry" : "Never let the clothing, scarf or hair cover the product, and never change the product to make room for the clothing"}`
      : clothingLine;
    const clothingFinal = `${clothingBase}. NO NEW CLOTHING (overrides every clothing instruction above, including the user's outfit request and the season): redraw or recolor clothing ONLY in the places where the FIRST input image already shows worn clothing, with the same visible extent. If the first image shows no clothing at all (for example only a bare hand, wrist and forearm against a plain wall or backdrop), draw NO clothing, sleeve, torso or fabric anywhere: the outfit request is simply not visible in this photo, and every area of the frame that is not skin or the product shows only the plain backdrop. Never add a sleeve, shirt, jacket or dark area at any edge or corner.`
    // 2026-12-22 머리가 단발 이상으로 길면 결을 반대로: 생머리→웨이브, 웨이브→생머리. 올림·묶음은 그대로, 짧은 머리·남성은 기존대로. 기준 사진(글 포함)이 있으면 기준이 우선.
    const hairShapeRead = String(body.originalHairShape || "");
    const hairShapeFlip = isMan || lookFromReference ? "" : hairShapeRead === "straight"
      ? "the SAME length but with clearly WAVY hair: natural soft S-shaped waves or loose curls from the roots or mid-length down to the ends, visibly different from the straight input hair, never straight"
      : hairShapeRead === "wavy"
        ? "the SAME length but with clearly STRAIGHT hair: smooth, sleek, straight strands from the roots to the ends with no waves or curls, visibly different from the wavy input hair"
        : "";
    const hairstyleLine = hasLookReference
      ? `hairstyle design: If the hair in the FIRST input image is pinned up, tied or clipped (updo, bun, ponytail, claw clip, hairpin), IGNORE the restyle below and keep that exact hair shape, changing only the hair color. Otherwise: IDENTICAL to the SECOND input image (same length, parting side, fringe shape, texture and volume), adapted naturally to the head angle of the first image, never covering the jewelry; ${earProduct ? "tuck the hair behind the ear on any side where an earring is worn so the ear and the earring are fully visible. " : "do not move hair or change anything to expose the ears; the product stays exactly as it is. "}The hairstyle of the first input image must NOT be kept. Never add hair that is not there: no ponytails, buns, bangs or strands falling on the neck, shoulders or ears unless they exist in the SECOND image`
      : `hairstyle design: If the hair in the FIRST input image is pinned up, tied or clipped (updo, bun, ponytail, claw clip, hairpin), IGNORE the restyle below and keep that exact hair shape, changing only the hair color. Otherwise: restyle ONLY the hair that already exists in the input, within the same head position and never covering the jewelry, into this clearly different style: ${isMan ? "a different short, neat men's hairstyle (for example a natural two-block cut, a soft comma fringe or a short side part), clearly masculine" : hairShapeFlip || look?.hairstyle || "a different parting side, fringe shape, texture and volume"}. Keep the same hair length and roughly the same amount of hair: short hair stays short, long hair stays long. ${earProduct ? "Tuck the hair behind the ear on any side where an earring is worn so the ear and the earring are fully visible and never covered by hair. " : "Never move the product or reshape it to expose the ears. "}Never add hair that is not there: no longer hair, extensions, ponytails, buns, bangs or strands falling on the neck, shoulders or ears`;
    // 2026-12-15 '기준' 착용컷이 있으면 배경도 그 사진과 같게 한다(분위기 선택보다 우선). 기준이 없으면 예전 그대로.
    const backgroundLine = hasLookReference
      ? "background: IDENTICAL to the background of the SECOND input image: the same wall or backdrop color, the same tone and brightness, the same lighting direction and softness and the same kind of setting, as if both photos were taken in the same studio on the same day. This overrides the visual direction, the background palette and every other background rule. Never keep the background of the FIRST input image (its room, shop, clothes racks, mirror frame, wall or floor) and never invent a different wall color"
      : lookFromReference && look?.background
      ? `background: exactly ${look.background}, the same as the model photo of this set`
      : isClean
      ? "background color: bright pure white (#FFFFFF), clean and even, with no beige, pink, cream or gray tint. Only if the white clothing and the white background would be hard to tell apart, change the background alone to a very light, bright beige or light gray so the garment edge stays readable; the skin must still look bright and neutral, never darkened by that background"
      : look?.background ? `background color: exactly ${look.background}, keeping the same soft studio feel and depth` : "background color: a clearly different background color and tone, keeping the same soft studio feel and depth";
    const lookNote = look
      ? `\n\nSET CONSISTENCY: this photo belongs to the same product detail page as other wear shots, so the model must look like the SAME woman or man in every photo: use the exact appearance values below, the same overall face impression, the same hair color and texture, the same skin tone, the same clothing color and the same background tone and lighting.${hasLookReference ? " The SECOND input image is the finished MODEL IDENTITY REFERENCE of this set: the output must show the exact same woman or man as in it, with the same face, skin tone, eyes, hair color and hairstyle, the same clothing design and color, and the same background tone and lighting. It defines ONLY the face impression, hair color, clothing and background color: it may be a closer upper-body photo, but never copy its crop, framing or camera distance; if the FIRST image is a full-body photo, the output must stay full-body from the head down to the same hem or feet as the FIRST image. Never copy its composition, pose, head orientation, gaze direction, crop, jewelry, hat, cap or any other product it wears: that image may show the same product in a DIFFERENT COLOR option, so the product color, shape and texture in the output must come ONLY from the FIRST input image. The FIRST input image is only the photograph to edit for composition, pose and jewelry (keep its jewelry and composition): its person, face, hair and clothing must not be reused." : ""}`
      : "";
    const modelRequestBlock = modelNote
      ? `\n\nMODEL REQUEST from the user (applies to the model only, never to the product): "${modelNote}". ${modelRequest ? "" + (hasFaceReference ? "The SECOND input image shows the face of the requested model: use it as the face and apparent age. " : "") + "The COMPOSITION LOCK below freezes placement, size and angle of the face, ear, neck and hand, NOT who the person is: redraw the facial features as a different person while keeping them exactly in place. Apply every part of it to the person: face, apparent age, ethnicity or nationality, hair length and style, and pose. It overrides the 'same gender and age range', hairstyle and hair color lines below where they differ, but it never overrides the product rules, the HAIR SHAPE LOCK for pinned-up hair or hair-accessory products, or the BACKGROUND CLEANUP." : "This set uses a model reference, so IGNORE the parts about the face, age, hair and clothing and follow ONLY the pose, gaze, expression and hand position it asks for."}${poseOverride ? " POSE OVERRIDE: where the request names a head direction, gaze, expression or hand or arm position, the user's request OVERRIDES the COMPOSITION LOCK sentences below about head orientation, gaze, expression, pose and hand position (and the phone or hand rule), and the 'body pose' and face lines. The crop edges, camera distance and zoom of the FIRST input image still stay, and the product must stay fully visible and unchanged: when a hand would hide the product, move the hand away instead of moving the product." : ""}`
      : "";
    const poseVaryBlock = poseVary ? "\n\nPOSE VARIATION (requested by the user, small): the 'body pose' line below allows a small change of head angle, gaze and hand position, and it overrides the COMPOSITION LOCK sentences about head orientation, gaze, expression and hand position. The crop edges, camera distance, zoom and the product rules stay locked." : "";
    return `${shared}${wearPartRule}${shapeRefRule}${noFaceBlock}${genderLock}${lookNote}${modelRequestBlock}${poseVaryBlock}${tattooRule}${noFaceBlock}

This is a WEAR SHOT. COMPOSITION LOCK (second only to the product rule, and it overrides every appearance instruction and every reference image): the output must have the SAME composition as the FIRST input image. A frontal face stays frontal and looks straight into the camera; a side or three-quarter view keeps the same side and the same degree of turn; the gaze keeps the same direction; the expression keeps the same smile or mouth shape. The crop edges stay identical: if the top of the head, forehead, chin or shoulders are cut off by the frame in the input, they are cut off at exactly the same place in the output. Keep the same camera distance and zoom, so the face and the product have the same size in the frame; never zoom out to show more of the body, and never zoom in. ARM AND SLEEVE LOCK (as strict as the composition rules): the forearm, wrist, hand and product keep exactly the same direction, angle, bend and position in the frame as in the first image (a wrist bent downward stays bent downward; never rotate, lift, straighten or mirror the arm). Only the clothing is redrawn, inside the same silhouette. When the requested clothing has shorter sleeves than the garment in the input (for example a short-sleeved T-shirt instead of a long sleeve), the sleeve cuff that covered the wrist must disappear: show natural bare skin of the forearm continuing along the SAME arm outline where the old sleeve was, and the short sleeve hem sits high up on the upper arm or outside the frame. The background clothing areas (the torso, lap or other sleeve) must become the same new garment, consistent in color, fabric and sleeve length, never a leftover of the old garment. Never add earrings, necklaces, rings or any other accessory that is not in the input. FRAMING LOCK FOR FULL-BODY AND MIRROR SELFIE PHOTOS (as strict as the product rule): if the input shows the body down to the waist, hips, knees or feet, the output must show exactly the same length of body with the same top and bottom crop (for example from the head to below the knees and the skirt hem); never crop it into an upper-body or face shot, never zoom in on the face, and keep the face the same small size in the frame as in the input. Keep BOTH frame edges where they are: if the top of the head or the phone is cut by the top edge in the input, it stays cut the same way; never add empty space above the head and never shift the person down or up in the frame, because that cuts off the legs or hem at the bottom. The lowest visible part of the body or clothing (hem, knees, legs or feet) must be at the same height near the bottom edge as in the input. Draw the facial details at that same small size. PHONE OR HAND IN FRONT OF THE FACE (for example a mirror selfie): keep the phone or hand at the same position, size and angle as in the input. The face must never look half-erased or incomplete: every part of the face that is NOT behind the phone or hand (an eye, an eyebrow, the nose, the mouth, the cheek, the jawline or chin) must be fully and naturally drawn with real, recognizable features, exactly where they would be on a real face. Never leave blank, smooth, featureless skin where an eye, nose or mouth should be. If a feature would only be partly visible, either draw it naturally peeking out beside the phone or let the phone cover it completely; never an in-between missing feature. HAIR SHAPE LOCK (as strict as the product rule, overrides the hairstyle line below): keep the hair SHAPE of the FIRST input image exactly as it is: an updo, bun, ponytail, braid, half-up style or hair fixed with a claw clip, barrette, hairpin or hair tie stays pinned up in the same shape, at the same place, with the same volume, the same length, the same parting and the same angle (a back view or side view of the head stays a back or side view). Never let pinned-up hair fall loose, never turn it into a bob or loose short hair, never remove, move or redraw the clip, pin or hair tie. When the product is a hair accessory (hairpin, claw clip, barrette, hair tie, headband), changing the hair shape makes the product disappear, so this lock is the top priority: change ONLY the hair color and the face and clothing, never the hair shape. The hairstyle line below applies only to loose, unpinned hair. Keep the photograph's composition exactly as it is: the same framing, crop, camera angle and distance, the same pose, the same head and body position and orientation, the same position and scale of the face, ear, neck, hand and shoulders. Nothing may move, rotate, zoom or reframe. Only the following appearance attributes must change, and each change must be clearly visible when the output is compared side by side with the input:
- ${skinLine};${noFace ? "" : `
- ${eyesLine};
- ${faceLine};`}
- ${poseLine};
${noFace ? "- face, eyes and hair: NOT in this photo; do not draw them and do not change the crop to show them;" : `- ${hairLine};
- ${hairstyleLine};`}
- ${clothingFinal};
- ${backgroundLine}. BACKGROUND CLEANUP (always): replace the whole original background with a plain, empty studio backdrop (a seamless wall or at most a soft plain curtain). Remove every object from the original surroundings: clothes racks, hangers, hanging clothes, shelves, furniture, boxes, wall outlets, mirror frames, doors, floor clutter and any other shop or room items. Only the person, the product and her or his clothing remain. BACKDROP EDGE RULE: never invent clothing, sleeves, fabric, bags or any dark patch at the edges or corners of the frame. If the original shows no clothing at an edge, that edge of the output shows only the plain backdrop; worn clothing may appear only where the person's own body already wears it in the input, with the same extent. HELD OBJECT REPLACEMENT (the user wants the result not to look like the same photo): if the person holds an object in the hand (for example a phone, a bag, a cup, a card or a book) that is NOT the product for sale, replace it with a clearly different everyday object of a similar size held in the same way, at the same position and angle, with the same fingers wrapped around it (for example a phone becomes a small closed book, a pouch or a phone of a visibly different color and shape), and never keep the original object as it is. The hand, fingers, wrist, arm, the product and the whole composition stay unchanged; the replacement must stay inside the same area the old object occupied and never cover the product.
${hasLookReference || lookFromReference ? "Hair color, clothing and background follow the model of this set exactly as described above, even where the color rules below say otherwise (dark clothing or a dark background is allowed when the set's model has it).\n" : ""}${isClean
  ? outfitNote && !hasLookReference
    ? "Overall brightness: the whole photo must look bright, airy and clean like a white-background jewelry shop photo; exposure and white balance neutral, with a bright white background. The clothing color and design follow the user's request above, even if it is dark; never use dark or vivid backgrounds."
    : "Overall brightness: the whole photo must look bright, airy and clean like a white-background jewelry shop photo; exposure and white balance neutral, no warm, pink or beige color cast over the skin or background. Never use dark, deep, saturated, vivid or strongly colored clothing or backgrounds, and never black, brown, camel, navy, blue, red or pink."
  : outfitNote && !hasLookReference
    ? "The background color must ALWAYS be a very light, pale, low-saturation color chosen only from this palette: light beige, pale pink, light gray, cream, ivory, white, pale mint, and never dark, deep, saturated or vivid. The clothing color follows the user's request above."
    : "Both the clothing color and the background color must ALWAYS be very light, pale, low-saturation colors chosen only from this palette: light beige, pale pink, light gray, cream, ivory, white, pale mint. Never use dark, deep, saturated, vivid or strongly colored clothing or backgrounds, and never black, brown, camel, navy or red."}
Keep exactly the same gender and age range as the input. If the model is a man, he must stay clearly a man: masculine face and jawline, masculine short men's hairstyle if the hair is short, no makeup, no feminine styling. Never turn a man into a woman or a woman into a man. Keep realistic pores, natural professional retouching and correct anatomy; do not reshape the body, hands, fingers or ears.

Lock the product (jewelry, hat or any item for sale) and copy it from the input as a rigid, unchangeable object: exact design, silhouette, real-world scale, position and orientation on the body. Reproduce with pixel-level fidelity the thickness and width of every hoop, band or bar and its flat or rounded cross-section, the exact size ratio between each part, the exact shape, size and cut of every stone, and every engraved letter, initial, motif or pattern (for example an "H" shape inside or beside a stone) with the same lines and orientation. Keep the same metal color, finish and highlights. Do not thin, thicken, shrink, enlarge, blur, simplify, restyle or redraw any part. Never replace, add or remove any product. The product must stay clearly visible and unobstructed.

Fill the complete square with no embedded white border, frame, panel or letterboxing.

Visual direction: ${mood}. Keep a square 1:1 composition suitable for a Korean online jewelry shop. No text, logo, border, watermark or props that hide the product.${colorRule}${toneRule}${sampleFinishRule}${matchFinishRule}${clarityRule}${engraveRule}${wearCrispRule}`;
    }

    // 2026-12-16 제품컷에서도 '추가 요청' 칸 글을 반영한다(전에는 착용컷 의상으로만 쓰였다). NEIGHBOR CLEANUP 규칙이 항상 먼저다.
    // 2026-12-22 착용컷용 의상 글(예: '화이트 셔츠')이 칸에 남은 채 제품컷을 돌리면 배경이 그 옷이 되던 문제: 옷·모델 낱말이 있으면 제품컷에는 아예 보내지 않는다.
    const productNoteRaw = String(body.outfitNote || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    const WEAR_ONLY_WORDS = /셔츠|블라우스|니트|스웨터|가디건|원피스|드레스|코트|자켓|재킷|점퍼|패딩|티셔츠|맨투맨|후드|스카프|목도리|머플러|치마|스커트|바지|팬츠|청바지|데님|정장|수트|의상|옷|착용|모델|머리|헤어|얼굴|포즈|shirt|blouse|knit|sweater|cardigan|dress|coat|jacket|hoodie|scarf|skirt|pants|jeans|suit|outfit|wearing|model|hair|face|pose/i;
    const productNote = WEAR_ONLY_WORDS.test(productNoteRaw) ? "" : productNoteRaw;
    // 2026-12-16 제품컷 '기준': 두 번째 입력 사진(완성된 다른 제품컷)의 배경·소품·조명·톤을 따른다. 상품은 첫 번째 사진 그대로.
    const hasStyleReference = body.hasStyleReference === true;
    const styleRefBlock = hasStyleReference
      ? `\n\nSTYLE REFERENCE (user-chosen; this REPLACES the studio setting, props and visual-direction colors described elsewhere in this prompt, but never the product rules): the SECOND input image is an already finished product photo of the same shop. Make this photo look as if it was shot in the same studio, in the same session, with the same camera and lighting. Copy from the SECOND image ONLY the surroundings and photographic look: the backdrop and surface material, color and texture, the kind and color of props (a similar simple arrangement), the lighting direction and softness, the overall brightness and exposure, the contrast and shadow strength and shadow color, the white balance (warm or cool tone of the whites), and the sharpness, clarity and fine texture level. Where the first image is darker, dimmer, grayer, noisier, softer or color-tinted, correct it to match the second image's brightness, contrast, tone and crispness. ${matchColor ? "The SECOND image is a source of the product's COLOR AND BRIGHTNESS ONLY (see the PRODUCT COLOR MATCH rule): never copy or add its jewelry as an extra item, its shape, its angle, its composition or its crop; the product in the output must keep the shape, size, visible part and zoom of the FIRST image." : "The SECOND image is NEVER a source of the product: do not copy, add or merge its jewelry or any item for sale, its shape, its color, its metal, its composition or its crop; the product in the output must be exactly the product of the FIRST image (same shape, same color, same size, same visible part, same zoom)."} The NEIGHBOR CLEANUP rule still applies: erase every other product or item from the first photo, and fill that area with the second image's backdrop. The FRAMING LOCK still applies: a close-up stays the same close-up. ${body.matchHex ? `The measured backdrop color of the SECOND image is about ${(body.matchHex as ColorRead).bg}, which is the color of its brightly lit, clean part: the output backdrop must be a clean, bright, clear backdrop of this color across the whole surface, and the darker, grayer shaded folds or shadows of the SECOND image are NOT the backdrop color: never copy them as a gray or muddy cast (a white backdrop stays crisp, bright white; only a soft, light contact shadow under the product is fine). ` : ""}The grounding surface and contact shadow follow the second image's surface. LAYOUT LOCK (as strict as the product rule): the SECOND image's product pose, rotation, tilt, direction of the posts or pins and the arrangement or positions of its pieces are IRRELEVANT and must never be copied. In the output every piece of the product keeps exactly the rotation, tilt, pin direction, mutual position and distance it has in the FIRST image, at the same place in the frame; do not rotate the product, do not turn it to a diagonal, do not move one piece closer to or farther from the other.`
      : "";
    const productExtra = productNote
      ? `\n\nUSER EXTRA REQUEST for this product photo (follow it, but it never overrides the product lock, the framing lock or the NEIGHBOR CLEANUP rule, and the NEIGHBOR CLEANUP rule is always applied in full even if this request does not mention it): "${productNote}"`
      : "";
    // 2026-12-28 상품이 기대거나 걸쳐 있던 접시를 지워 공중에 뜬 구도가 되던 문제, 택을 지운 자리의 침(윗부분)이 끊긴 채 남던 문제.
    const supportRule = "\n\nSUPPORT AND HIDDEN PARTS (user-confirmed; this OVERRIDES the NEIGHBOR CLEANUP rule, the instruction to remove all original props, the STYLE REFERENCE block and the 'keep the input pixels' rule, only for the two cases below).\n1. SUPPORTING OBJECT: if the product leans against, rests on, hangs from or is draped over an object in the input (for example the rim of a glass or ceramic dish, a tray, a stand, a stone or a box), that object is what holds the product: KEEP it, with the same shape, position, size and contact points, only brightened and cleaned. COLOR OF THE SUPPORTING OBJECT: if it is already white, clear or transparent, ivory, cream or another white-family tone, keep its own color and material (clear glass stays clear glass); ONLY if it is any other color (for example black, brown, gray, pink, blue or wood), recolor it to a white tone, keeping its shape, texture and shading. This color rule applies to the supporting object only, never to the product, and it takes precedence over any rule about the color of background props. COMPLETE OUTLINE (applies to the supporting object and every other dish, fabric or prop in the background): its rim and outline must continue as one smooth, natural curve until it either closes into its whole shape or leaves the picture through the frame edge. It must NEVER stop, break off, fade out or end in a blunt cut in the middle of the picture, especially where it meets the white backdrop; if part of it was washed out, hidden by an erased object or unclear in the input, draw the rest of the rim so the shape reads naturally. Keep enough of the supporting object in the frame that the viewer clearly sees what the product is leaning on. Never leave the product tilted or raised with nothing under it. Loose decorations that do not touch or hold the product (flowers, dried branches, petals) are still erased. A paper tag, display card or price label is NOT a supporting object and is always erased.\n2. PARTS HIDDEN BY A REMOVED CARD OR TAG: when the product was mounted on or partly behind a card or tag that you erase, no piece may end abruptly, look cut off or lose its upper part. Complete the hidden part (for example the ear post or pin, its back clasp, the top of a hoop or the upper link) by following the SAME visible part of the matching piece in this photo (the other earring of the pair, or the same design in another color), with that piece's own metal color, at the same scale and a natural angle. Complete only what was hidden; every part that was already visible stays exactly as it is, and never add a stone, link or ornament that the matching piece does not have.";
    // 2026-12-28 '밝은 주얼리 화이트'인데 배경이 회색빛이고 금속이 원본처럼 탁하게 남던 문제. 기준 사진·색 변경이 있으면 그쪽이 우선.
    const cleanBackdropRule = style === "clean" && !hasStyleReference
      ? "\n\nBRIGHT WHITE BACKDROP (mandatory): the backdrop and surface must be visibly brighter and cleaner than in the input: a crisp, bright, neutral white (about #FAFAFA) evenly lit from edge to edge, with NO ivory, cream, beige or warm tint and no gray, blue, violet or yellow cast, no dull vignette and no darker corners. Any fabric, plate or prop in the background is the same neutral pure white, never ivory or cream. Keep only soft, light contact shadows so the product does not float."
      : "";
    const jewelryRetouchRule = style === "clean" && !hasStyleReference && !sampleIsFabric && !metalName && !productRecolor && !matchColor && body.hasColorReference !== true
      ? "\n\nJEWELRY LIGHTING RETOUCH (this OVERRIDES, for polished metal only, the instructions to keep the metal's brightness as close to the input as possible): re-light the metal as in a professional studio photo so the improvement is clearly visible next to the input: silver is a clean, bright, cool silver without gray or yellow cast; gold and rose gold are clear and luminous; highlights are crisp and dark reflections are not muddy. The HUE stays the same: rose gold stays a soft pinkish copper (never orange or deep red-brown), gold stays gold, silver stays silver. Do not over-darken or over-saturate. Stones, pearls, enamel and other non-metal colors, and every shape, stay unchanged."
      : "";
    // 2026-12-28 컬러를 실버 등으로 바꾸거나 밝게 보정하면 금속이 하얗게 떠서 필터 낀 것처럼 보이던 문제.
    const productCrispRule = !sampleIsFabric && !matchColor && body.hasColorReference !== true
      ? "\n\nNO FILTER LOOK (user-confirmed; this OVERRIDES any 'bright', 'airy', 'soft' or 'lift the dark areas' wording for the metal): the photo is crisp and clear with NO haze, NO milky or white veil, NO bloom and NO faded low contrast. The bright white is for the BACKDROP only. The metal keeps a full tonal range like a real polished product photo: rich mid tones, clearly dark reflections along the edges and inner sides, and small sharp white highlights, so it stands out strongly against the white backdrop. A recolored metal keeps exactly the same contrast, depth and mirror gloss as the input metal had: silver is a polished steel-like silver with darker gray reflections, never flat white, pale or chalky; gold and rose gold stay saturated."
      : "";
    return `${shared}

PRODUCT SHAPE LOCK (as strict as the top priority rule; the user's most important requirement): only the product's color, brightness and the background brightness may be adjusted. Copy the product's geometry exactly as in the input: the number of pearls, stones and pieces; the diameter of every pearl and stone and the size ratio between them; the length and thickness of every post, bar, chain, hoop and drop; the distances between parts; the angles between parts and the overall tilt and orientation. A pearl must never become bigger or smaller, an earring must never get a longer or shorter post, and the product must never become a different or similar-looking item. When in doubt, keep the input's pixels.\n\nThis is definitely a PRODUCT-ONLY SHOT. Preserve the jewelry pixels and exact identity as aggressively as possible: silhouette, engraving, grooves, facets, stone count and placement, clasp, thickness, proportions, metal and non-metal colors. Do not rotate, bend, redraw, reinterpret or generate a new camera side of the product. Keep the same product-facing angle; change only the surrounding studio background, lighting, shadows and placement.

FRAMING LOCK (2nd priority after the product rule): keep the same zoom level and the same visible part of the product as the input. If the input is a CLOSE-UP or DETAIL shot that shows only part of the product (for example the fur, knit or texture filling the frame, an edge held by fingers, a clasp or engraving up close), the output must stay the same close-up with the same crop and angle: never zoom out, never show the whole product, and never draw any part of the product that is outside the input frame. In a close-up, keep the hand or fingers holding the product as they are and only clean the small background area that is visible. Only when the input already shows the whole product may it be placed in the new studio setting below. NEIGHBOR CLEANUP (applies to close-ups, detail shots and full shots alike, and does not change the zoom, crop or position of the edited product): the edited product is the one main item in the photo. Every OTHER item that is not that product, such as a different product of another color or design, a second hair clip, accessory, tag, box or prop lying beside it, behind it or cut off at the frame edge, must be completely erased, including the part that is cut off by the frame edge, and that area filled with the plain backdrop color and surface texture. Only when two or more identical copies of the same product are shown together as one set may they stay. Never leave a sliver, corner or shadow of another item at the edges. Remove all original props and replace the whole original background ${hasStyleReference ? "Replace the whole backdrop and surface with the setting of the SECOND input image, as described in the STYLE REFERENCE block at the end." : studioSetting}

GROUNDING (the jewelry must never look like it is floating): it must clearly rest on one visible, flat surface (the white fabric, plate, book or pedestal top). Do NOT re-pose, lay down, straighten, rotate or rearrange the product to make it touch the surface: keep its exact pose and angle from the input, and only draw the surface and a soft contact shadow under it as it already stands or lies. Add a soft, realistic contact shadow directly under and along the jewelry where it touches the surface, plus a faint wider ambient shadow, both matching one consistent light direction. Keep the shadow light and neutral, never dark, hard or colored, and never let it dirty or darken the jewelry itself. Enlarge or shrink the product ONLY as one single uniform scale of the whole product (never scale one part differently from another), and only moderately: the product group should fill about 60 to 75 percent of the frame, keeping some breathing space around it (when a supporting object holds the product, keep the input's composition and only crop a little closer). No embedded margins, screenshot frames, panels or letterboxing.

Visual direction: ${mood}. Keep a square 1:1 composition suitable for a Korean online jewelry shop. No text, logo, border or watermark. This must look like a new studio setting around the exact same product.${colorRule}${toneRule}${sampleFinishRule}${matchFinishRule}${clarityRule}${engraveRule}${sparkleRule}${cleanBackdropRule}${jewelryRetouchRule}${productCrispRule}${productExtra}${styleRefBlock}${supportRule}`;
  }
  const product = (body.product || {}) as Record<string, unknown>;
  const profile = categoryProfile(String(product.category || "귀걸이"));
  const dimensions = `actual product dimensions: width ${product.widthMm || "unknown"}mm, height ${product.heightMm || "unknown"}mm, thickness ${product.thicknessMm || "unknown"}mm`;
  const count = profile.unitsPerColor === 2 ? "exactly one matching pair" : "exactly one product";
  const invariant = `Category: ${profile.label} (${profile.productNoun}). Preserve the exact real product silhouette, engraving, grooves, curves, proportions, stone count and placement, non-metal colors, thickness, front/back/side construction, clasp, orientation, and product count from the references. Never invent hidden details. No text, logo, watermark, border, or prop. Square studio product photography.`;
  if (kind === "baseline") return `${invariant} Build one clean approval reference image showing ${count} on pure white background. ${profile.baselineGuide} Preserve the real photographed metal color. Natural controlled metal shine, crisp edges, no dust, fingerprints, glare, or distortion. ${dimensions}`;
  if (kind === "color") return `${invariant} The first reference is the user-approved baseline. Derive the identical ${count} from it and change metal parts only to ${String(body.metal || body.color || "the requested metal color")}. Do not recolor stones, pearl, shell, enamel, leather, epoxy, or black decoration. Keep placement, camera angle, scale, form, and shadow identical. Pure #FFFFFF background, centered and occupying about 85-90%. ${profile.baselineGuide} ${dimensions}`;
  if (kind === "wear") {
    const variant = Number(body.variant || 1);
    const framing = profile.wearFrames[Math.max(0, Math.min(2, variant - 1))];
    return `${invariant} The references contain an approved product color image and an approved reusable NOID-B ${profile.modelGender} model template. Composite that exact product onto the same approved model. Framing: ${framing}. ${profile.wearSafety} Match the entered real-world product size and wear angle. Bright clean luxury jewelry-shop background. Do not use or imitate any customer's face, skin, hair, clothes, body, or background. ${dimensions}`;
  }
  if (kind === "model-template") return `Create a reusable, consistent NOID-B professional ${profile.modelGender} jewelry model template suitable for ${profile.productNoun}, square 1024x1024, bright clean luxury studio background, natural realistic skin, no jewelry, no text or logo. Ensure the relevant wearing area is clearly visible. This is an approval template that will be reused across products.`;
  if (kind === "detail") return `${invariant} Create a close detail view requested as ${String(body.detail || "front detail")}, using only confirmed reference structure. ${profile.detailGuide} Pure white background. ${dimensions}`;
  throw new Error("지원하지 않는 이미지 종류입니다.");
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "서버에 이미지 생성 API 키가 설정되지 않았습니다." }, { status: 500 });
    const body = await request.json() as Record<string, unknown> & { references?: Reference[] };
    const kind = String(body.kind || "");
    // 2026-12-16 '모델 요청' 글로 모델 얼굴 참고 사진 1장을 먼저 만든다(상품·액세서리 없는 정면 얼굴 사진). 한 세트의 착용컷이 이 얼굴을 함께 쓴다.
    if (kind === "model-face") {
      const note = modelNoteOf(body);
      if (!note) return NextResponse.json({ error: "모델 요청 글이 없습니다." }, { status: 400 });
      const menOnly = String(body.productGender || "") === "남성" ? " The model MUST be an adult man (this is a men's product)." : "";
      const facePrompt = `A realistic studio portrait photo of a model for a Korean online jewelry shop. The model is described by the shop owner as: "${note}".${menOnly} Use ONLY the parts of that description about who the person is (gender, age, nationality or ethnicity, face, hair length and style); ignore any part about pose, hands, clothing or background. Show the head and shoulders, facing the camera straight on with a calm natural expression, a plain white crew-neck top, a plain light gray studio background and soft even lighting. Bare ears, no earrings, no necklace, no hat, no glasses and no other accessory. Natural realistic skin with pores, natural professional retouching, correct anatomy. No text, logo, border or watermark.`;
      const faceResponse = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2", size: "1024x1024", quality: "medium", output_format: "jpeg", prompt: facePrompt }),
        signal: AbortSignal.timeout(120000),
      });
      if (!faceResponse.ok) return NextResponse.json({ error: "모델 얼굴 참고 사진을 만들지 못했습니다." }, { status: faceResponse.status });
      const faceData = await faceResponse.json() as { data?: Array<{ b64_json?: string }> };
      const faceEncoded = faceData.data?.[0]?.b64_json;
      if (!faceEncoded) return NextResponse.json({ error: "모델 얼굴 참고 사진이 비어 있습니다." }, { status: 502 });
      const faceSpend: Spend = { usd: 0, edits: 0 };
      addImageCost(faceSpend, (faceData as { usage?: ImageUsage }).usage, "1024x1024", 0);
      return NextResponse.json({ imageDataUrl: `data:image/jpeg;base64,${faceEncoded}`, costKrw: Math.round(faceSpend.usd * KRW_PER_USD) });
    }
    const allReferences = (body.references || []).filter(item => item.dataUrl?.startsWith("data:image/")).slice(0, 8);
    // 2026-12-14 기준컬러 사진(색 견본)은 따로 빼서 맨 마지막 입력 사진으로 보낸다.
    const colorRef = String(body.color || "") === "reference" ? allReferences.find(item => item.role === "color-reference") : undefined;
    const faceRef = allReferences.find(item => item.role === "model-face");
    const shapeRef = body.sectionKind === "wear" ? allReferences.find(item => item.role === "shape-reference") : undefined;
    const references = allReferences.filter(item => item.role !== "color-reference" && item.role !== "model-face" && item.role !== "shape-reference");
    body.hasShapeReference = Boolean(shapeRef);
    body.shapeRefLast = Boolean(shapeRef) && !(String(body.color || "") === "reference" && allReferences.some(item => item.role === "color-reference"));
    body.hasFaceReference = Boolean(faceRef) && body.sectionKind === "wear" && body.hasLookReference !== true && Boolean(modelNoteOf(body));
    body.hasColorReference = Boolean(colorRef);
    // 2026-12-16 기준(앵커)을 눌렀는지 기록해 둔다(아래에서 기준 사진을 빼고 보내도 '다른 사람' 강화는 적용하지 않기 위해).
    body.anchorUsed = body.hasLookReference === true;
    if (body.hasStyleReference === true && (body.sectionKind === "wear" || references.length < 2)) body.hasStyleReference = false;
    // 2026-12-16 '같은 상품이에요' 체크는 기준 사진이 실제로 보내질 때, 컬러 변경이 없을 때만 쓴다.
    body.matchProductColor = body.matchProductColor === true && body.hasStyleReference === true && body.sectionKind !== "wear" && (!body.color || String(body.color) === "original");
    const matchRef = body.matchProductColor === true ? references[1] : undefined;
    const styleRefImg = body.hasStyleReference === true ? references[1] : undefined;
    const anchorColors: ColorRead | null = styleRefImg?.dataUrl && body.matchProductColor === true && kind === "quick-detail" ? await readProductColors(styleRefImg.dataUrl, apiKey) : null;
    if (anchorColors) body.matchHex = anchorColors;
    if (kind !== "model-template" && !references.length) return NextResponse.json({ error: "생성에 사용할 승인 이미지나 제품 사진이 없습니다." }, { status: 400 });
    if (allReferences.some(item => (item.dataUrl?.length || 0) > 8_000_000)) return NextResponse.json({ error: "참고 사진 용량이 너무 큽니다." }, { status: 413 });
    let response: Response;
    let redoEdit: ((dropRef?: boolean, dropLook?: boolean) => Promise<string | null>) | null = null;
    // 2026-12-17 절약 모드: 결과를 1024px로 만들어 1장 비용을 약 30% 줄인다(추가 편집도 같은 크기).
    // 2026-12-22 고화질 모드: 한 장을 2880px(이 모델 최대 정사각형)로 만들어 부분 잘라쓰기에 쓴다.
    const editSize = kind === "quick-detail" && body.hiRes === true ? "2880x2880" : kind === "quick-detail" && body.saveMode !== true ? "1536x1536" : "1024x1024";
    const spend: Spend = { usd: 0, edits: 0 };
    let mainInputs = 0;
    if (kind === "model-template") {
      response = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2", size: "1024x1024", quality: "medium", output_format: "jpeg", prompt: promptFor(body) }),
      });
    } else {
      const form = new FormData();
      form.append("model", "gpt-image-2");
      // 2026-11-30 AI 편집 결과를 1024 → 1536px(정사각형)으로. 상세페이지 AI 편집(quick-detail)만 키운다.
      form.append("size", editSize);
      form.append("quality", "medium");
      form.append("output_format", "jpeg");
      let sendRefs = references;
      if (kind === "quick-detail" && body.sectionKind === "wear" && references[0]?.dataUrl) {
        const [read, refLook] = await Promise.all([
          describeWearPose(references[0].dataUrl, apiKey),
          body.hasLookReference === true && references[1]?.dataUrl ? describeLookReference(references[1].dataUrl, apiKey) : Promise.resolve(null),
        ]);
        // 기준 사진의 옷·머리색·배경을 글로도 넣어 둔다. 기준 사진을 빼고 보내는 경우(얼굴 가림·재편집)에도 이 글로 같은 모습을 유지한다.
        if (refLook) {
          const base = (body.look || {}) as Record<string, unknown>;
          body.look = { ...base, ...(refLook.clothing ? { clothing: refLook.clothing } : {}), ...(refLook.garment ? { garment: refLook.garment } : {}), ...(refLook.hair ? { hair: refLook.hair } : {}), ...(refLook.background ? { background: refLook.background } : {}), ...(refLook.hairstyle ? { hairstyle: refLook.hairstyle } : {}), ...(refLook.face ? { face: refLook.face } : {}) };
          body.lookFromReference = true;
        }
        if (body.hasFaceReference === true && faceRef?.dataUrl) {
          // 얼굴이 안 보이는 사진(목 아래 컷)에는 얼굴 참고 사진을 보내지 않는다.
          if (read.faceVisible === false) body.hasFaceReference = false;
          else sendRefs = [references[0], faceRef];
        }
        body.faceVisibleRead = read.faceVisible;
        body.headPose = read.pose;
        body.originalHair = read.hair || "";
        body.originalHairShape = read.hairShape || "";
        const productGender = String(body.productGender || "");
        body.modelGender = productGender === "남성" ? "male" : read.gender || (productGender === "여성" ? "female" : "");
        // 2026-12-02 얼굴이 없는 사진(목 아래 컷)은 두 번째 참고 사진을 보내지 않는다. 같은 모델 느낌은 글(look)로 이미 통일되고,
        // 참고 사진을 같이 보내면 AI가 그 사진의 옷 모양·어깨 각도·구도를 그대로 베껴서 원본의 정면/측면 차이가 사라졌다.
        // 2026-12-15 전신 사진에 상반신 기준 사진을 같이 보내면 AI가 기준 사진의 자르기를 따라 상반신으로 만들었다.
        // 전신 사진은 기준 사진을 보내지 않고, 위에서 읽어 둔 기준의 옷·머리·배경 글(look)로만 맞춘다.
        if (body.hasLookReference === true && (read.faceVisible === false || (read.fullBody && refLook))) {
          body.hasLookReference = false;
          sendRefs = references.slice(0, 1);
        }
      }
      form.append("prompt", promptFor(body));
      if (shapeRef) sendRefs = [...sendRefs, shapeRef];
      if (colorRef) sendRefs = [...sendRefs, colorRef];
      mainInputs = sendRefs.length;
      sendRefs.forEach((item, index) => {
        const parsed = parseDataUrl(item.dataUrl!);
        form.append("image[]", new Blob([parsed.buffer], { type: parsed.mime }), `reference-${index + 1}.jpg`);
      });
      response = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form });
      redoEdit = async (dropRef = false, dropLook = false) => {
        // 2026-12-14 상품 색·모양이 바뀌었을 때 1회 다시 편집.
        // 2026-12-28 착용컷 모델 참고 사진은 구도·성별·문신 때문에 다시 할 때는 함께 보내 같은 얼굴을 지킨다. 상품이 바뀐 경우만 뺀다(다른 색 옵션을 베끼는 원인).
        const lookPhoto = !dropLook && body.sectionKind === "wear" && body.hasLookReference === true ? sendRefs[1]?.dataUrl : undefined;
        // 2026-12-20 기준 사진은 재편집에도 항상 보낸다(배경·색 맞춤). 단 모양·각도가 바뀐 경우는 기준 사진의 배치를 베끼는 것이 원인일 수 있어 기준 없이 다시 한다(모양 우선).
        const keepStyle = !dropRef && body.hasStyleReference === true && !!styleRefImg;
        const retryBody = { ...body, hasLookReference: Boolean(lookPhoto), hasStyleReference: keepStyle, matchProductColor: keepStyle && body.matchProductColor === true, hexOnly: !keepStyle && body.matchProductColor === true };
        const retry = new FormData();
        retry.append("model", "gpt-image-2");
        retry.append("size", editSize);
        retry.append("quality", "medium");
        retry.append("output_format", "jpeg");
        retry.append("prompt", promptFor(retryBody) + (body.sectionKind === "wear" ? "\n\nSECOND ATTEMPT: the previous result changed the product or the framing, or missed a model rule. Keep the product and the composition of the FIRST input photo exactly (same angle, gaze, crop and zoom), and still apply every model change described above (face, hair, clothing, background)." + (lookPhoto ? " The SECOND input image is only the model identity reference: never copy its pose, crop or product." : "") : "\n\nSECOND ATTEMPT: the previous result changed the product, the framing, or failed to match the style reference. Copy the product from the FIRST input photo pixel for pixel: the same number of pearls, the same size of every pearl, the same post length, engraving, metal color and angles. If a SECOND input is present, copy its backdrop material, fabric texture, brightness and lighting only. Never replace it with a generic white studio backdrop and never copy its product. Change only the background, brightness and (if requested) color."));
        const parsed = parseDataUrl(sendRefs[0].dataUrl!);
        retry.append("image[]", new Blob([parsed.buffer], { type: parsed.mime }), "reference-1.jpg");
        if (lookPhoto) {
          const lookParsed = parseDataUrl(lookPhoto);
          retry.append("image[]", new Blob([lookParsed.buffer], { type: lookParsed.mime }), "model-of-set.jpg");
        }
        if (body.hasFaceReference === true && faceRef?.dataUrl) {
          const faceParsed = parseDataUrl(faceRef.dataUrl);
          retry.append("image[]", new Blob([faceParsed.buffer], { type: faceParsed.mime }), "model-face.jpg");
        }
        if (keepStyle && styleRefImg?.dataUrl) {
          const styleParsed = parseDataUrl(styleRefImg.dataUrl);
          retry.append("image[]", new Blob([styleParsed.buffer], { type: styleParsed.mime }), "style-reference.jpg");
        }
        if (shapeRef?.dataUrl) {
          const shapeParsed = parseDataUrl(shapeRef.dataUrl);
          retry.append("image[]", new Blob([shapeParsed.buffer], { type: shapeParsed.mime }), "shape-reference.jpg");
        }
        if (colorRef?.dataUrl) {
          const swatch = parseDataUrl(colorRef.dataUrl);
          retry.append("image[]", new Blob([swatch.buffer], { type: swatch.mime }), "color-reference.jpg");
        }
        try {
          const res = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: retry, signal: AbortSignal.timeout(130000) });
          if (!res.ok) return null;
          const json = await res.json() as { data?: Array<{ b64_json?: string }>; usage?: ImageUsage };
          addImageCost(spend, json.usage, editSize, retry.getAll("image[]").length);
          const b64 = json.data?.[0]?.b64_json;
          return b64 ? `data:image/jpeg;base64,${b64}` : null;
        } catch { return null; }
      };
    }
    const data = await response.json() as { data?: Array<{ b64_json?: string }>; error?: { message?: string }; usage?: ImageUsage };
    if (response.ok) addImageCost(spend, data.usage, kind === "model-template" ? "1024x1024" : editSize, mainInputs);
    let extraLeft = MAX_EXTRA_EDITS;
    if (!response.ok) return NextResponse.json({ error: "이미지를 만들지 못했습니다. 완성된 다른 이미지는 그대로 보관됩니다." }, { status: response.status });
    const encoded = data.data?.[0]?.b64_json;
    if (!encoded) throw new Error("생성된 이미지가 없습니다.");
    let imageDataUrl = `data:image/jpeg;base64,${encoded}`;
    let warnings: string[] = [];
    let approved = true;
    let faceReusable = true;
    const isWearEdit = kind === "quick-detail" && body.sectionKind === "wear";
    // 2026-12-14 제품컷도 구도(확대·자름)가 바뀌면 1회 다시 편집한다(점검의 POSE 줄).
    const expectedColor = matchRef ? "the same hue, saturation and brightness as the same product in image 3 (a well-lit photo of the same product; the output should NOT stay dull, dark or muddy if image 3 is bright and clean)" : colorRef ? "the same color as the product in image 3 (the color reference)" : String(body.color || "") === "navy" ? "a muted steel-blue navy (grayish slate blue, not dark midnight navy)" : "";
    const checkTarget = recolorTargetNoun(body.category);
    const outfitAsk = String(body.outfitNote || "").replace(/[\r\n"]+/g, " ").trim().slice(0, 120);
    if (kind === "quick-detail" && references[0]?.dataUrl) {
      // 2026-12-16 모델 요청에 포즈를 적은 착용컷은 구도(POSE) 점검을 무시한다(요청대로 바뀐 것이므로 재편집·경고 안 함).
      const poseAsked = isWearEdit && (wantsPoseChange(body) || (body.poseVary === true && body.anchorUsed !== true));
      let check = await checkEditedResult(references[0].dataUrl, imageDataUrl, apiKey, isWearEdit, expectedColor, checkTarget, colorRef?.dataUrl || matchRef?.dataUrl || "", !isWearEdit ? styleRefImg?.dataUrl || "" : "", outfitAsk);
      if (poseAsked) check = { ...check, pose: false };
      // 2026-12-20 기준 색을 숫자로 읽었으면 결과 상품 색도 숫자로 읽어 비교한다(거리 30 초과면 색이 다른 것).
      const colorOff = async (url: string) => {
        if (!anchorColors || anchorColors.multi || isWearEdit) return false;
        const got = await readProductColors(url, apiKey!);
        return !!got && hexDistance(got.product, anchorColors.product) > 45;
      };
      if (anchorColors && !isWearEdit) check = { ...check, color: await colorOff(imageDataUrl) };
      // 2026-12-14 상품 색·모양이 바뀌었으면 1회 다시 편집하고, 다시 한 것이 괜찮을 때만 바꿔 쓴다(바뀐 사진만 편집 1번 추가 비용).
      // 착용컷은 구도(정면·측면·시선·자르는 위치·거리)가 바뀐 경우도 같은 방식으로 1회 다시 편집한다(참고 사진 없이).
      // 2026-12-17 성별 바뀜·문신 남음도 같은 1회 재편집에 합친다(횟수는 늘리지 않음).
      if ((check.changed || check.pose || check.gender || check.tattoo || check.bg || check.color) && redoEdit && extraLeft > 0 && Date.now() - startedAt < 150000) {
        extraLeft -= 1;
        const redone = await (redoEdit as (dropRef?: boolean, dropLook?: boolean) => Promise<string | null>)(check.changed || check.pose, check.changed);
        if (redone) {
          const droppedRef = !isWearEdit && !!matchRef && (check.changed || check.pose);
          const recheck = await checkEditedResult(references[0].dataUrl, redone, apiKey, isWearEdit, droppedRef ? "" : expectedColor, checkTarget, droppedRef ? "" : (colorRef?.dataUrl || matchRef?.dataUrl || ""), !droppedRef && !isWearEdit ? styleRefImg?.dataUrl || "" : "", outfitAsk);
          if (poseAsked) recheck.pose = false;
          if (anchorColors && !isWearEdit) recheck.color = await colorOff(redone);
          if (!recheck.changed && !recheck.bg && !recheck.gender && !(check.pose && recheck.pose) && !(check.tattoo && recheck.tattoo && !check.changed && !check.pose && !check.gender)) { imageDataUrl = redone; check = recheck; }
        }
      }
      // 2026-12-20 재편집까지 했는데도 상품 색이 기준과 다르면 진주 영역에 색만 코드로 옮긴다(모양·배경은 건드리지 않음, 영역이 불확실하면 건너뜀).
      if (anchorColors && !isWearEdit && check.color && !check.changed) {
        try {
          const circles = await locatePearls(imageDataUrl, apiKey!);
          if (circles.length) {
            const fixed = await recolorPearls(parseDataUrl(imageDataUrl).buffer, circles, anchorColors.product);
            if (fixed && fixed.applied > 0) {
              const fixedUrl = `data:image/jpeg;base64,${fixed.buffer.toString("base64")}`;
              if (!(await colorOff(fixedUrl))) { imageDataUrl = fixedUrl; check = { ...check, color: false }; }
            }
          }
        } catch { /* 후보정 실패 시 편집 결과 그대로 */ }
      }
      // 2026-12-17 착용컷 얼굴이 원본과 같은 사람으로 남았으면(옆모습·클로즈업은 구도 고정 때문에 자주 그렇다) 얼굴만 다시 그리는 2차 편집 1회.
      // 상품(귀걸이)·구도가 바뀌거나 얼굴이 그래도 같으면 1차 결과를 그대로 쓰고 안내 문구를 띄운다. 사진 1장당 점검 2회+편집 1회가 추가될 수 있다.
      const faceExtraWarnings: string[] = [];
      if (isWearEdit && body.faceVisibleRead !== false && !poseAsked && extraLeft > 0 && Date.now() - startedAt < 150000) {
        // 2026-12-28 기준(모델 참고) 사진이 있으면 얼굴만 다시 그릴 때도 그 얼굴로 그린다. 이미 그 얼굴이면 다시 그리지 않는다.
        const modelPhoto = body.anchorUsed === true ? references[1]?.dataUrl || "" : "";
        const same = await faceStillSame(references[0].dataUrl, imageDataUrl, apiKey);
        if (same === true && !(modelPhoto && (await faceStillSame(modelPhoto, imageDataUrl, apiKey)) === true)) {
          const lookFace = ((body.look || {}) as { face?: string }).face || "";
          const manFace = body.modelGender === "male";
          const faceText = (manFace ? "an adult MAN with a clearly masculine face (never a woman): " : "") + (modelNoteOf(body) || (lookFace ? `the same woman or man as the model of this set: ${lookFace}` : "a soft, youthful, friendly face with large round eyes with clear double eyelids, softly curved eyebrows, a small straight nose, small closed lips that do not protrude, a gentle flat side profile and a rounded small chin"));
          extraLeft -= 1;
          const faceRedone = await redrawFaceOnly(imageDataUrl, faceText, apiKey, editSize, spend, modelPhoto);
          if (faceRedone) {
            const faceCheck = await checkEditedResult(references[0].dataUrl, faceRedone, apiKey, true, expectedColor, checkTarget, "");
            const nowSame = await faceStillSame(references[0].dataUrl, faceRedone, apiKey);
            if (!faceCheck.changed && !faceCheck.pose && !faceCheck.gender && nowSame !== true) { imageDataUrl = faceRedone; check = { ...check, watermark: faceCheck.watermark }; }
            else faceExtraWarnings.push(faceCheck.changed ? "얼굴을 바꾸려다 상품이 달라져 1차 결과를 그대로 썼어요. 모델 요청 칸에 얼굴 특징을 적고 '다시 편집'을 눌러 보세요." : "얼굴이 원본과 거의 같게 나왔어요. 모델 요청 칸에 얼굴 특징(예: 눈은 크고 동그랗게, 입술은 작게)을 적고 '다시 편집'을 눌러 보세요.");
          }
        }
      }
      // 2026-12-14 워터마크가 남았고 상품 모양은 그대로일 때만 1회 다시 다듬는다(남은 사진만 편집 1번 추가 비용).
      if (check.watermark && !check.changed && extraLeft > 0 && Date.now() - startedAt < 150000) {
        extraLeft -= 1;
        const cleaned = await cleanupWatermark(imageDataUrl, editSize, apiKey, spend);
        if (cleaned) {
          const recheck = await checkEditedResult(references[0].dataUrl, cleaned, apiKey, isWearEdit, expectedColor, checkTarget, colorRef?.dataUrl || matchRef?.dataUrl || "", !isWearEdit ? styleRefImg?.dataUrl || "" : "", outfitAsk);
          // 다시 다듬다가 상품 모양이 바뀌었다고 나오면 첫 결과를 그대로 쓴다.
          if (poseAsked) recheck.pose = false;
          if (!recheck.changed && !recheck.pose && !recheck.gender) { imageDataUrl = cleaned; check = recheck; }
        }
      }
      warnings = [...checkWarnings(check), ...faceExtraWarnings];
      // 성별이 바뀌었거나 원본 얼굴이 그대로인 결과는 모델 얼굴로 기억하지 않는다.
      faceReusable = !check.gender && !faceExtraWarnings.length;
      // 배경 기준을 썼다면 제품·구도·배경 중 하나라도 기준에서 벗어난 결과는 완료본으로 올리지 않는다.
      // 사용자가 못 본 채 등록 이미지에 섞이는 것보다 원본을 유지하고 다시 편집하게 하는 편이 안전하다.
      // 점검에 걸린 결과는 버리지 않고 approved=false로 보내 화면에서 해당 칸에 '⚠ 확인 필요'와 이유로 표시한다.
      approved = warnings.length === 0;
    }
    return NextResponse.json({ imageDataUrl, approved, usage: data.usage || null, warnings, costKrw: Math.round(spend.usd * KRW_PER_USD), editCount: spend.edits, faceVisible: body.faceVisibleRead !== false, faceReusable });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "이미지 생성 중 문제가 생겼습니다." }, { status: 500 });
  }
}
