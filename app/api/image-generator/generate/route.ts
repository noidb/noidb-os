import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { makeProductProtection, compositeProtectedProduct, type ProtectedPhoto } from "@/lib/image-generator/product-protection";
import { categoryProfile } from "@/lib/image-generator/category-profiles";
import { restoreProductColor } from "@/lib/image-generator/product-color-restore";
import { recolorPearls, type NormCircle } from "@/lib/image-generator/pearl-recolor";
import { buildEditPrompt, NATURAL_FAIR_SKIN, NATURAL_MALE_SKIN } from "@/lib/image-generator/edit-prompts";
import { parseWearAppearanceReview, wearAppearanceWarnings, WEAR_APPEARANCE_REVIEW, type WearAppearanceReview } from "@/lib/image-generator/wear-appearance";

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
async function describeLookReference(dataUrl: string, apiKey: string): Promise<{ clothing: string; garment: string; hair: string; background: string; hairstyle: string; face: string; skin: string; faceVisible: boolean | null } | null> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 320,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Describe the model in this photo in English, ignoring any scarf, jewelry, hat or other accessory she or he wears. Answer exactly eight lines. CLOTHING_COLOR: the main color of the clothing (for example deep black). GARMENT: the clothing design in at most 25 words, always naming the exact neckline shape, width and depth and any slit or collar, plus the fabric texture (for example a fine smooth knit sweater with a wide deep V neckline reaching below the collarbones; if a hand or arm hides part of the neckline, infer the full shape from the visible edges). HAIR: the hair color in at most 5 words. BACKGROUND: the background color, tone and lighting in at most 15 words (for example a plain soft warm gray studio wall, soft daylight). HAIRSTYLE: length, parting, fringe, waves or straightness and volume in at most 15 words. FACE: visible face shape, eyebrows, eye shape, nose, lips and overall impression in at most 25 words. SKIN: visible skin tone, undertone, brightness and texture in at most 15 words. FACE_VISIBLE: yes if enough facial features are visible to serve as a face reference, otherwise no. Describe only visible features; if hair, clothing or face is not visible, leave that field empty." },
          { type: "input_image", image_url: dataUrl, detail: "high" },
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    const pick = (key: string) => (text.match(new RegExp(`^[ \\t]*${key}:[ \\t]*(.*)$`, "im"))?.[1] || "").replace(/[`"]+/g, "").trim().slice(0, 200);
    const faceVisible = pick("FACE_VISIBLE").toLowerCase();
    const result = { clothing: pick("CLOTHING_COLOR"), garment: pick("GARMENT"), hair: pick("HAIR"), background: pick("BACKGROUND"), hairstyle: pick("HAIRSTYLE"), face: pick("FACE"), skin: pick("SKIN"), faceVisible: faceVisible === "yes" ? true : faceVisible === "no" ? false : null };
    return result.clothing || result.background || result.skin || result.hair ? result : null;
  } catch {
    return null;
  }
}

type ProductBox = [number, number, number, number];

function parseProductBox(text: string, maxSide = 320): ProductBox | undefined {
  const m = text.match(/^[ \t]*PRODUCT_BOX:[ \t]*(\d{1,4})\s*,\s*(\d{1,4})\s*,\s*(\d{1,4})\s*,\s*(\d{1,4})[ \t]*$/im);
  if (!m) return;
  const [x1, y1, x2, y2] = m.slice(1).map(Number);
  if (x1 < 0 || y1 < 0 || x2 > 1000 || y2 > 1000 || x2 - x1 < 8 || y2 - y1 < 8 || Math.max(x2 - x1, y2 - y1) > maxSide) return;
  return [x1, y1, x2, y2];
}

async function makeDetailCrop(dataUrl: string, box: ProductBox): Promise<Reference | undefined> {
  try {
    const buffer = await sharp(parseDataUrl(dataUrl).buffer).rotate().toBuffer();
    const { width, height } = await sharp(buffer).metadata();
    if (!width || !height) return;
    const [x1, y1, x2, y2] = box;
    const pad = Math.max(18, Math.round(Math.max(x2 - x1, y2 - y1) * 0.3));
    const left = Math.floor(Math.max(0, x1 - pad) * width / 1000);
    const top = Math.floor(Math.max(0, y1 - pad) * height / 1000);
    const right = Math.min(width, Math.ceil((x2 + pad) * width / 1000));
    const bottom = Math.min(height, Math.ceil((y2 + pad) * height / 1000));
    if (right - left < 12 || bottom - top < 12) return;
    const crop = await sharp(buffer).extract({ left, top, width: right - left, height: bottom - top }).resize({ width: 512, height: 512, fit: "inside" }).jpeg({ quality: 95 }).toBuffer();
    return { role: "original-detail-crop", dataUrl: `data:image/jpeg;base64,${crop.toString("base64")}` };
  } catch { return; }
}

async function describeWearPose(dataUrl: string, apiKey: string, target: string): Promise<{ humanVisible?: boolean; productBox?: ProductBox; colorBox?: ProductBox; faceVisible: boolean | null; pose: string; hair: "dark" | "light" | null; fullBody: boolean; gender: "male" | "female" | ""; tattoo: boolean; hairShape: "straight" | "wavy" | "pinned" | "short" | "" }> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: 290,
        input: [{ role: "user", content: [
          { type: "input_text", text: "Look at this photo. Line 1: write exactly FACE: yes if the person's face (eyes, nose and mouth) is visible in the frame, otherwise write exactly FACE: no. Line 2: write exactly HAIR: dark if the person's hair is black or dark brown, HAIR: light if it is light brown, blonde or another light color, or HAIR: none if no hair is visible. Line 3: write exactly BODY: full if the photo shows the body down to the knees, the skirt or coat hem, or the feet, otherwise BODY: upper. Line 4: write exactly GENDER: male if the person is a man, GENDER: female if a woman, or GENDER: unknown. Line 5: write exactly TATTOO: yes if any tattoo is visible on the skin, otherwise TATTOO: no. Line 6: in at most two short English sentences, describe the body pose that must be preserved: which way the head or neck is turned or tilted (say viewer's left or right and roughly how many degrees away from facing the camera straight on), the angle and tilt of the shoulders and collarbones, whether the collar or neckline opening is symmetric or shifted to one side, and where the hair falls if it is visible. Line 7: write exactly HAIRSHAPE: pinned if the hair is pinned up, tied or clipped (updo, bun, ponytail, braid, claw clip), HAIRSHAPE: short if the hair is shorter than chin length (a man's cut, pixie or very short cut) or not visible, HAIRSHAPE: straight if it is loose, chin length or longer and straight or sleek, or HAIRSHAPE: wavy if it is loose, chin length or longer and wavy, curly or permed. Line 8: HUMAN_VISIBLE: no only if clearly a product-only photo with no real person or body part visible; yes if any real skin, hair, hand, ear or other worn body part is visible; unknown if uncertain. Line 9: for the " + target + " only, write PRODUCT_BOX: x1,y1,x2,y2 using integer coordinates 0 to 1000 normalized to the entire image, tightly enclosing the visible product (not the ear, face or other body part). If product is not clearly localized or several pieces are far apart, write PRODUCT_BOX: none. No other details." },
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
    const humanVisible = /HUMAN_VISIBLE:\s*no\b/i.test(text) ? false : /HUMAN_VISIBLE:\s*yes\b/i.test(text) ? true : undefined;
    const productBox = parseProductBox(text);
    // 색 복원은 팔찌·목걸이처럼 큰 상자도 쓴다.
    const colorBox = parseProductBox(text, 750);
    const pose = text.replace(/^\s*(?:HUMAN_VISIBLE|PRODUCT_BOX):[^\r\n]*/gim, "").replace(/FACE:\s*(yes|no)/i, "").replace(/HAIR:\s*(dark|light|none)/i, "").replace(/BODY:\s*(full|upper)/i, "").replace(/GENDER:\s*(male|female|unknown)/i, "").replace(/TATTOO:\s*(yes|no)/i, "").replace(/HAIRSHAPE:\s*(straight|wavy|pinned|short)/i, "").replace(/[`"\n\r]+/g, " ").trim().slice(0, 400);
    return { humanVisible, productBox, colorBox, faceVisible: face ? face[1].toLowerCase() === "yes" : null, pose, hair, fullBody, gender, tattoo, hairShape };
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
/** Extract only a fixed vocabulary of studio attributes. No product description or image
 * from this reference is sent to the generator for ordinary product edits. */
async function describeStudioStyle(imageUrl:string,apiKey:string):Promise<string> {
  try {
    const response=await fetch("https://api.openai.com/v1/responses",{
      method:"POST",headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json"},
      body:JSON.stringify({model:"gpt-4.1-mini",max_output_tokens:80,input:[{role:"user",content:[
        {type:"input_text",text:"Describe only the non-product studio styling. Ignore all jewelry, products, layout, placement, angles and option colors. Return exactly four lines with one of the listed values: SURFACE: matte|stone|paper; ACCENT: ceramic|plain-support|none; LIGHT: left|right|top|diffuse; SHADOW: soft|medium. Do not describe the color cast, product, object count, crop or composition."},
        {type:"input_image",image_url:imageUrl,detail:"low"}]}]}),
      signal:AbortSignal.timeout(15000)
    });
    if(!response.ok)return "";
    const data=await response.json() as {output?:Array<{content?:Array<{text?:string}>}>};
    const t=data.output?.flatMap(i=>i.content||[]).map(p=>p.text||"").join("\n")||"";
    const surface=t.match(/^SURFACE:\s*(matte|stone|paper)\s*$/mi)?.[1]?.toLowerCase();
    const accent=t.match(/^ACCENT:\s*(ceramic|plain-support|none)\s*$/mi)?.[1]?.toLowerCase();
    const light=t.match(/^LIGHT:\s*(left|right|top|diffuse)\s*$/mi)?.[1]?.toLowerCase();
    const shadow=t.match(/^SHADOW:\s*(soft|medium)\s*$/mi)?.[1]?.toLowerCase();
    return [surface&&`surface material: ${surface}`,accent&&`accent theme: ${accent}`,light&&`lighting direction: ${light}`,shadow&&`shadow softness: ${shadow}`].filter(Boolean).join("; ");
  }catch{return "";}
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
type EditCheck = { backdropTone?: "wrong" | "unknown"; productUnknown?: boolean; anatomy?: "added" | "unknown"; watermark: boolean; changed: boolean; pose: boolean; gender?: boolean; tattoo?: boolean; bg?: boolean; color?: boolean; engrave?: boolean; appearance?: WearAppearanceReview; setLook?: "same" | "different" | "unknown"; skinTone?: "yellow" | "overprocessed"; finish?: "insufficient" | "unknown"; scene?: "unchanged" | "unknown"; props?: "retained" | "unknown"; placement?: "scaled" | "shifted" | "unknown" };

async function checkEditedResult(originalUrl: string, editedUrl: string, apiKey: string, wear = false, expectedColor = "", target = "product", colorRefUrl = "", backgroundRefUrl = "", outfitAsk = "", lookRefUrl = "", requireRestyle = false, selectedStyle = "clean"): Promise<EditCheck> {
  // 2026-12-24 배경 기준 사진이 3번째로 먼저 가므로, 색 견본이 다른 사진이면 4번째다(문장의 'image 3'을 맞춘다).
  if (expectedColor && backgroundRefUrl && colorRefUrl && colorRefUrl !== backgroundRefUrl) expectedColor = expectedColor.replace(/image 3/g, "image 4");
  const lookRefIndex = 3 + (backgroundRefUrl ? 1 : 0) + (colorRefUrl && colorRefUrl !== backgroundRefUrl ? 1 : 0);
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        max_output_tokens: wear ? (lookRefUrl ? 420 : 380) : 240,
        input: [{ role: "user", content: [
          { type: "input_text", text: `Image 1 is the ORIGINAL product photo and image 2 is its AI-edited version. Answer exactly ${(wear ? (lookRefUrl ? 9 : 8) : backgroundRefUrl ? 5 : 4) + 3 + (wear ? 2 : 0) + (requireRestyle ? 1 : 0)} lines. Line 1: WATERMARK: yes if image 2 still shows any visible trace of an overlaid watermark, including very faint, low-contrast, semi-transparent ghost letters or shapes (for example a large faint 'NOID-B', 'O-B', 'N' or 'D' across the middle of the product or fabric), lighter or darker letter-shaped patches, shop name or logo text overlaid on the photo (text physically printed on the actual item or on a prop is NOT an overlaid watermark; check unwanted prop text separately in PROPS). Look carefully at the center of the product and at plain fabric areas. Otherwise WATERMARK: no. ${expectedColor ? `Line 2: only the ${target} in image 2 was intentionally recolored to ${expectedColor}. PRODUCT: changed if its shape, edge line, size, texture, pattern or design clearly differs from image 1, or if its main color is NOT ${expectedColor} (for example far too dark or nearly black), or if chain links look thinner or simpler than the reference photo's finish or the dark gaps between links are missing, or if any OTHER worn item that is not the ${target} (such as a hat, scarf or bag) changed color; otherwise PRODUCT: same. ` : `Line 2: PRODUCT: changed if the product itself (hat, jewelry or other item for sale) differs in shape, brim or edge line, size, the number of pearls, stones or pieces, the diameter of any pearl or stone or the size ratio between parts, the length of any post, bar, chain or drop, chain links that became thinner, simpler or flatter, or dark gaps between links that vanished or turned bright, the spacing or angle between parts, a solid black part that turned gray or brown, silver metal that turned copper, rose or brown, engraved or printed letters replaced by clearly different letters, color (for example rose gold turned pale beige, dull yellow or silver, gold turned copper or beige, black became lighter, or metal hue/saturation visibly shifted because of skin whitening; evaluate the product independently of the model or backdrop), pattern or design between image 1 and image 2, otherwise PRODUCT: same. `}${wear ? "" : "Brighter cleaner lighting on the same metal hue is NOT a change. "}For PRODUCT, judge only actual sale items of the requested category, not incidental cups, glasses, stones, trays, risers, blocks, fabric, display cards, background text or any photography support. Changing those props is required and not a product change. For PRODUCT, compare every item individually in image 1 and image 2: any changed hoop opening, clasp, hinge, profile, inner/outer metal surface, front/back orientation, missing visible part, or changed angle or tilt counts as changed, even if the output is attractive and the item count matches. Count an extra or duplicate item, extra chain or link, falsely revealed hidden product, or jewelry redrawn beyond the original outline as changed. For multiple necklaces or chain options, trace every link path and endpoint separately: mark changed if any chains are joined or separated differently, if gold and silver options become connected, if a strand changes color along its path, if terminal clasps disappear, or if any visible chain segment shifts, crosses, is rerouted or changes thickness, even if the overall silhouette looks similar. Compare the entire frame, not just the largest object. Ignore differences in the model\'s face, hair, clothing and background.${wear ? " For PRODUCT, also check the visible item’s size relative to the relevant body part (ear, finger, neck, head or wrist), wearing contact points and coverage: mark changed if they differ, even when a pose change was requested." : ""}${wear ? " Line 3: POSE: changed if the person in image 2 clearly differs from image 1 in head orientation (for example frontal turned to a side, or side turned to frontal), gaze direction (looking at the camera versus looking away), camera distance or zoom, or where the photo crops the head and body (for example the top of the head is cut off in image 1 but fully visible in image 2, or image 1 is a full-body photo showing the body down to the knees, hem or feet but image 2 shows only the upper body cut at the waist or chest), or image 2 shows the eyes, nose or whole face or head of the person while image 1 does not show them (for example image 1 is a close-up of hands, a wrist or the chest cut below the mouth, but image 2 zooms out to show the face), or the hands and product are clearly smaller in the frame of image 2 than in image 1, or image 1 shows worn clothing but the clothing in image 2 is clearly NOT what the user requested (" + (outfitAsk ? "requested outfit: " + JSON.stringify(outfitAsk) : "no outfit requested") + "; only judge this when an outfit was requested and clothing is visible in image 1), or image 2 shows clothing, a sleeve, a torso or a dark fabric area that does not exist in image 1 (for example image 1 shows only bare skin against a plain wall but image 2 has a shirt or sleeve), or the forearm, wrist or hand points in a clearly different direction or angle than in image 1 (for example a wrist bent downward in image 1 but an arm rising diagonally in image 2), otherwise POSE: same. Ignore face identity, hair color, clothing and background. Line 4: GENDER: changed if the person in image 2 is clearly a different gender than in image 1 (a man turned into a woman or a woman into a man), otherwise GENDER: same. Line 5: TATTOO: yes if any tattoo (ink drawing, lettering or pattern on the skin) is visible on the person's skin in image 2, otherwise TATTOO: no." : " Line 3: POSE: changed if image 2 shows the product at a clearly different zoom or crop than image 1: for example image 1 is a close-up or detail shot showing only part of the product (texture, a held edge) and image 2 shows the whole product, or parts of the product that were outside the frame in image 1 are now visible, or the product is rotated or turned differently: the direction each post, pin or bar points in image 2 shows any clear rotation compared with image 1, or the pieces (for example four earrings) shift clearly in position, size, relative height, spacing, staggered arrangement, orientation or visible perspective (including items being straightened into a line, turned face-on, or tilted differently); otherwise POSE: same. Ignore background, props, lighting changes and other items beside the product that were erased and filled with background. ENGRAVING: faded if image 1 shows engraved, stamped or printed letters on the product and in image 2 they are clearly harder to read (lower contrast against their plate, washed out, plate blown out to white, or letters merged into the surface); otherwise ENGRAVING: ok."}${!wear && backgroundRefUrl ? " Line 4: BACKGROUND: image 3 is the STYLE REFERENCE photo. BACKGROUND: different if the backdrop and surface of image 2 clearly differ from image 3 in material, pattern or tone, or is clearly more gray, dull or muddy than the brightly lit part of image 3 (judge image 3 by its brightest clean backdrop area, not its shaded folds; soft contact shadows are fine) (for example image 2 keeps a lace, patterned, busy or dark backdrop while image 3 is a plain bright one); otherwise BACKGROUND: same. Judge only backdrop material, broad styling and lighting quality, never product geometry or layout. Ignore yellow/cream/beige cast in the reference; the selected BACKDROP_TONE takes precedence and should be corrected." : ""}${wear ? WEAR_APPEARANCE_REVIEW : ""}${wear && lookRefUrl ? ` Line 8: SET_LOOK: same if image 2 matches image ${lookRefIndex}, the approved set reference, in comparable visible facial features, hairstyle and hair color, skin tone, clothing design and color, backdrop tone, studio light and shadows; different if any comparable element is clearly inconsistent, or unknown if uncertain. Ignore pose, crop, product, correction of unwanted yellow lighting cast, and elements not visible in both images (do not require a face in a faceless crop).` : ""}${wear ? ` Line ${lookRefUrl ? 9 : 8}: SKIN_TONE: yellow if the result has a clearly unwanted yellow, orange or red/pink cast on visible skin, overprocessed if skin is unnaturally bleached, flat pure white or plastic from heavy smoothing, natural if skin is naturally bright neutral with texture and dimensional shadows, or not_visible if there is no comparable exposed skin. Do not flag slight natural undertone, natural warm shadow or an ivory backdrop alone.` : ""} FINISH: insufficient if image 2 leaves visible removable dust, fingerprints, grime, haze or weak recoverable edge detail, has less sharp product contours or engraving, visibly weaker existing glints, duller polished metal, faded or blurred miniature engraving on a wearing shot (do not excuse soft jewelry because the surrounding skin is soft), or broader washed-out white glare that erases product edges. For genuinely polished jewelry, require crisp bright specular reflection lines and natural localized sparkle, not a hazy or matte finish; do not require sparkle on genuinely matte items. Mark ok if product is clean, crisp and has the original or improved appropriate finish; unknown if too small or unclear to judge. ${requireRestyle ? "SCENE: unchanged if the non-product set is essentially the original setup, including when background color changes but original props or support designs remain, or only fabric is added around original props. New means visibly new background surface, changed prop composition and new prop designs wherever original props existed, while preserving product contact and visibility. For a tight crop without props accept a visible change of clean surface or lighting. Unknown if unclear." : ""} PROPS: retained if any identifiable original non-product cup, dish, glass, block, ornament, display card or studio prop remains recognizably the same design even after recoloring, removing lettering or adding a new fabric, or if any non-product prop has visible text, logos, prints or distracting colored decoration. Mark ok when original props are removed or visibly replaced with different plain white, ivory or neutral gray props, or there were no props and there are no unwanted new props. A replacement of compatible contact height is fine; do not mistake true sold item or genuine product engraving, integral label, or packaging sold with the item for a prop. ${!wear && !requireRestyle ? "For a thumbnail, decorative props are not allowed; only a minimal plain unprinted support physically needed to hold the exact original product geometry is permitted." : ""} Unknown if unclear. BACKDROP_TONE: judge only non-product studio background and decorative props, not skin, hair, clothing, or the product. The selected theme is ${requireRestyle || wear ? (selectedStyle === "modern" ? "very pale neutral gray" : selectedStyle === "ivory" ? "near-white luxury ivory with only a barely perceptible warmth" : "bright neutral white") : "pure neutral white"}; mark wrong if the visible clean backdrop or white props show noticeable yellow, cream, beige, orange or brown cast, or differ from the selected theme. Neutral natural cast shadows and darker neutral folds are fine. Mark ok if the selected color is maintained or no non-product background is visible; unknown if uncertain. ${wear ? "PLACEMENT: Compare the original and edited wearing product in normalized image coordinates, ignoring any necessary square-format background padding. Check its bounding box width AND height and center relative to the whole frame, not just its size relative to the ear or other body part. Mark scaled if it is measurably larger or smaller (roughly 10% or more), even when the ear or body is enlarged with it; mark shifted if the product center is clearly moved (roughly 3% of the full frame or more) but not scaled; mark same if the original dimensions and position are maintained; unknown if too unclear. Example: earring shifted downward and enlarged while surrounding ear looks similar is scaled, not same. ANATOMY: added if any hand, finger, arm, face, head, shoulder, body part or other person not visible in the original appears in the edited photo, including a new hand INSIDE the original crop holding or touching the collar, chest or product; also flag extra or missing fingers/hands, newly revealed hidden body parts, or duplicated anatomy. Distinguish an existing hand changing position from an entirely new hand. Mark same only if the visible body parts and their count are preserved, even if the face, skin or hair is redrawn. Mark unknown if unclear. This rule also applies when pose changes were requested." : ""}` },
          { type: "input_image", image_url: originalUrl, detail: "high" },
          // 흐린 반투명 워터마크는 저해상도로 보면 안 보여서 편집본만 자세히(high) 본다.
          { type: "input_image", image_url: editedUrl, detail: "high" },
          // 2026-12-14 기준컬러: 세 번째 사진은 색 견본(색만 비교).
          // 기준 배경은 상품 색상 맞춤을 끈 경우에도 반드시 세 번째 사진으로 보낸다.
          ...(backgroundRefUrl ? [{ type: "input_image", image_url: backgroundRefUrl, detail: "low" }] : []),
          ...(colorRefUrl && colorRefUrl !== backgroundRefUrl ? [{ type: "input_image", image_url: colorRefUrl, detail: "low" }] : []),
          ...(wear && lookRefUrl ? [{ type: "input_image", image_url: lookRefUrl, detail: "high" }] : []),
        ] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { backdropTone: "unknown", productUnknown: true, anatomy: wear ? "unknown" : undefined, watermark: false, changed: false, pose: false, finish: "unknown", props: "unknown", placement: wear ? "unknown" : undefined, scene: requireRestyle ? "unknown" : undefined };
    const data = await response.json() as { output?: Array<{ content?: Array<{ text?: string }> }> };
    const text = data.output?.flatMap(item => item.content || []).map(part => part.text || "").join("\n") || "";
    return { backdropTone: /BACKDROP_TONE:\s*wrong/i.test(text) ? "wrong" : /BACKDROP_TONE:\s*ok/i.test(text) ? undefined : "unknown", productUnknown: !/PRODUCT:\s*(?:same|changed)\b/i.test(text), anatomy: wear ? (/ANATOMY:\s*added/i.test(text) ? "added" : /ANATOMY:\s*same/i.test(text) ? undefined : "unknown") : undefined, watermark: /WATERMARK:\s*yes/i.test(text), changed: /PRODUCT:\s*changed/i.test(text), pose: /POSE:\s*changed/i.test(text), gender: wear && /GENDER:\s*changed/i.test(text), tattoo: wear && /TATTOO:\s*yes/i.test(text), bg: !wear && Boolean(backgroundRefUrl) && /BACKGROUND:\s*different/i.test(text), engrave: !wear && /ENGRAVING:\s*faded/i.test(text), appearance: wear ? parseWearAppearanceReview(text) : undefined, setLook: wear && lookRefUrl ? (/SET_LOOK:\s*same/i.test(text) ? "same" : /SET_LOOK:\s*different/i.test(text) ? "different" : "unknown") : undefined, finish: /FINISH:\s*insufficient/i.test(text) ? "insufficient" : /FINISH:\s*ok/i.test(text) ? undefined : "unknown", scene: requireRestyle ? (/SCENE:\s*unchanged/i.test(text) ? "unchanged" : /SCENE:\s*new/i.test(text) ? undefined : "unknown") : undefined, props: /PROPS:\s*retained/i.test(text) ? "retained" : /PROPS:\s*ok/i.test(text) ? undefined : "unknown", placement: wear ? (/PLACEMENT:\s*scaled/i.test(text) ? "scaled" : /PLACEMENT:\s*shifted/i.test(text) ? "shifted" : /PLACEMENT:\s*same/i.test(text) ? undefined : "unknown") : undefined, skinTone: wear ? (/SKIN_TONE:\s*yellow/i.test(text) ? "yellow" : /SKIN_TONE:\s*overprocessed/i.test(text) ? "overprocessed" : undefined) : undefined };
  } catch {
    return { backdropTone: "unknown", productUnknown: true, anatomy: wear ? "unknown" : undefined, watermark: false, changed: false, pose: false, finish: "unknown", props: "unknown", placement: wear ? "unknown" : undefined, scene: requireRestyle ? "unknown" : undefined };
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
  if (check.backdropTone === "wrong") warnings.push("선택한 배경톤과 다르거나 배경·소품에 노란색/베이지색이 남았습니다");
  if (check.backdropTone === "unknown") warnings.push("선택한 배경톤 유지 여부를 확인하지 못했습니다");
  if (check.productUnknown) warnings.push("상품이 원본과 동일한지 확인하지 못했습니다");
  if (check.anatomy === "added") warnings.push("원본에 없던 손·신체 부위가 추가되었거나 신체 부위 수가 달라졌습니다");
  if (check.anatomy === "unknown") warnings.push("원본에 없는 신체 부위가 추가되지 않았는지 확인하지 못했습니다");
  if (check.pose) warnings.push("구도(방향·시선·확대·자르는 위치)가 원본과 달라진 것 같습니다");
  if (check.color) warnings.push("상품 색이 기준 사진과 다른 것 같습니다");
  if (check.bg) warnings.push("배경이 기준 사진과 다른 것 같습니다");
  if (check.engrave) warnings.push("각인·글자가 원본보다 흐려진 것 같습니다");
  if (check.finish === "insufficient") warnings.push("상품의 선명도·광택·스파클링 또는 잡티 보정이 충분하지 않습니다");
  if (check.finish === "unknown") warnings.push("상품 보정 품질을 확인하지 못했습니다");
  if (check.scene === "unchanged") warnings.push("상품 외 배경 연출이 원본과 충분히 다르지 않습니다");
  if (check.scene === "unknown") warnings.push("배경 연출 변경 여부를 확인하지 못했습니다");
  if (check.props === "retained") warnings.push("기존 촬영 소품이 그대로 남았거나 소품에 글자·로고·컬러 장식이 남았습니다");
  if (check.props === "unknown") warnings.push("촬영 소품 교체·글자 제거 여부를 확인하지 못했습니다");
  if (check.placement === "scaled") warnings.push("착용 상품의 화면상 크기가 원본과 달라졌습니다");
  if (check.placement === "shifted") warnings.push("착용 상품의 화면상 위치가 원본과 달라졌습니다");
  if (check.placement === "unknown") warnings.push("착용 상품의 크기·위치 유지 여부를 확인하지 못했습니다");
  if (check.gender) warnings.push("모델 성별이 원본과 달라진 것 같습니다");
  if (check.tattoo) warnings.push("문신이 남은 것 같습니다");
  if (check.skinTone === "yellow") warnings.push("피부톤에 붉은기·노란기가 남은 것 같습니다");
  if (check.skinTone === "overprocessed") warnings.push("피부톤이 지나치게 하얗거나 인위적으로 보정된 것 같습니다");
  return warnings;
}

/** 2026-12-14 점검에서 워터마크가 남았다고 나오면 편집본을 한 번 더 다듬는다(워터마크만 지우고 나머지는 그대로). */
const WATERMARK_CLEANUP_PROMPT = `This photo is already finished. Change NOTHING except one thing: remove every remaining trace of an overlaid watermark. Look very carefully, especially across the middle of the product: there may be a very faint, low-contrast, semi-transparent ghost of large letters or a logo (for example "NOID-B", "O-B", "N" or "D"), visible only as slightly lighter or darker letter-shaped patches or outlines in the knit, fabric, skin, hair or background. Erase it completely so that area has exactly the same color, brightness, knit or fabric texture, stitch pattern and shading as the surrounding area, with no ghost, outline, patch, blur or smudge left.

Keep everything else pixel-identical: the product's exact shape, silhouette, brim and edge lines, size, position, color, lightness, texture and folds; the model, pose, face, background, props, lighting, crop and composition. Do not add anything. Letters, logos or engravings physically printed, sewn or engraved on the product stay as they are. Paper tags, display cards and packages in the scene, with all their printed text (including NOID-B and web addresses), are real objects, not watermarks: leave them completely unchanged.`;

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
    // 2026-12-28 지시문은 lib/image-generator/edit-prompts.ts에서 조합한다.
    return buildEditPrompt({ body, recolorTarget: recolorTargetNoun(body.category), modelNote: modelNoteOf(body), poseRequested: wantsPoseChange(body) });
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
      // 2026-12-28 모델은 무조건 20대 한국인(남성 상품만 남성).
      const menOnly = String(body.productGender || "") === "남성" ? " The model MUST be a young Korean man in his 20s, whatever the description says." : " The model MUST be a young adult Korean woman in her early 20s, whatever the description says.";
      const facePrompt = `A realistic studio portrait photo of a model for a Korean online jewelry shop. The model is described by the shop owner as: "${note}".${menOnly} Use ONLY the parts of that description about who the person is (gender, age, nationality or ethnicity, face, hair length and style); ignore any part about pose, hands, clothing or background. Show the head and shoulders, facing the camera straight on with a calm natural expression, a plain white crew-neck top, a plain light gray studio background and soft even lighting. Bare ears, no earrings, no necklace, no hat, no glasses and no other accessory. ${String(body.productGender || "") === "남성" ? NATURAL_MALE_SKIN : NATURAL_FAIR_SKIN} Natural professional retouching, correct anatomy. No text, logo, border or watermark.`;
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
    // 2026-12-28 전체옵션 이미지는 옵션마다 색이 다르므로 제품 컬러 선택·같은 상품 색 맞춤을 적용하지 않는다.
    if (body.slotRole === "all" && body.sectionKind !== "wear") { body.color = "original"; body.matchProductColor = false; }
    const colorRef = String(body.color || "") === "reference" ? allReferences.find(item => item.role === "color-reference") : undefined;
    const faceRef = allReferences.find(item => item.role === "model-face");
    let shapeRef = body.sectionKind === "wear" ? allReferences.find(item => item.role === "shape-reference") : undefined;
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
    const checkStyleRef = body.slotRole === "thumbnail" ? "" : styleRefImg?.dataUrl || "";
    const anchorColors: ColorRead | null = styleRefImg?.dataUrl && body.matchProductColor === true && kind === "quick-detail" ? await readProductColors(styleRefImg.dataUrl, apiKey) : null;
    if (anchorColors) body.matchHex = anchorColors;
    // Ordinary style references are text-only. Only an explicit same-product COLOR match retains its reference image.
    const textOnlyStyle = kind === "quick-detail" && body.sectionKind !== "wear" && !!styleRefImg?.dataUrl && body.matchProductColor !== true;
    body.studioStyleText = textOnlyStyle ? await describeStudioStyle(styleRefImg!.dataUrl!, apiKey) : "";
    body.styleTextOnly = textOnlyStyle;
    if (textOnlyStyle) body.hasStyleReference = false;
    if (kind !== "model-template" && !references.length) return NextResponse.json({ error: "생성에 사용할 승인 이미지나 제품 사진이 없습니다." }, { status: 400 });
    if (allReferences.some(item => (item.dataUrl?.length || 0) > 8_000_000)) return NextResponse.json({ error: "참고 사진 용량이 너무 큽니다." }, { status: 413 });
    let response: Response;
    let redoEdit: ((dropRef?: boolean, dropLook?: boolean) => Promise<string | null>) | null = null;
    // 2026-12-17 절약 모드: 결과를 1024px로 만들어 1장 비용을 약 30% 줄인다(추가 편집도 같은 크기).
    // 2026-12-22 고화질 모드: 한 장을 2880px(이 모델 최대 정사각형)로 만들어 부분 잘라쓰기에 쓴다.
    const editSize = kind === "quick-detail" && body.hiRes === true ? "2880x2880" : kind === "quick-detail" && body.saveMode !== true ? "1536x1536" : "1024x1024";
    const spend: Spend = { usd: 0, edits: 0 };
    let mainInputs = 0;
    let productOnlyInWearSlot = false;
    let protection: ProtectedPhoto | null = null;
    let locatedProduct: ProductBox | undefined;
    let colorBox: ProductBox | undefined;
    delete body.detailCropIndex;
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
      let sendRefs = textOnlyStyle ? references.filter((item,index) => index === 0 || item !== styleRefImg) : references;
      if (kind === "quick-detail" && body.sectionKind === "wear" && references[0]?.dataUrl) {
        const [read, refLook] = await Promise.all([
          describeWearPose(references[0].dataUrl, apiKey, recolorTargetNoun(body.category)),
          body.hasLookReference === true && references[1]?.dataUrl ? describeLookReference(references[1].dataUrl, apiKey) : Promise.resolve(null),
        ]);
        if (read.humanVisible === false) {
          // 칸 이름과 실제 사진이 다를 때 모델 생성이나 착용컷 참고를 강제하지 않는다.
          productOnlyInWearSlot = true;
          body.sectionKind = "product";
          body.slotRole = "detail";
          body.hasLookReference = false;
          body.anchorUsed = false;
          body.hasFaceReference = false;
          body.hasShapeReference = false;
          body.faceVisibleRead = false;
          shapeRef = undefined;
          sendRefs = references.slice(0, 1);
        } else {
        // 기준 사진의 옷·머리색·배경을 글로도 넣어 둔다. 기준 사진을 빼고 보내는 경우(얼굴 가림·재편집)에도 이 글로 같은 모습을 유지한다.
        if (refLook) {
          const base = (body.look || {}) as Record<string, unknown>;
          body.look = { ...base, ...(refLook.clothing ? { clothing: refLook.clothing } : {}), ...(refLook.garment ? { garment: refLook.garment } : {}), ...(refLook.hair ? { hair: refLook.hair } : {}), ...(refLook.background ? { background: refLook.background } : {}), ...(refLook.hairstyle ? { hairstyle: refLook.hairstyle } : {}), ...(refLook.face ? { face: refLook.face } : {}), ...(refLook.skin ? { skin: refLook.skin } : {}) };
          if (refLook.faceVisible !== null) body.lookReferenceFaceVisible = refLook.faceVisible;
          body.lookFromReference = true;
        }
        if (body.hasFaceReference === true && faceRef?.dataUrl) {
          // 얼굴이 안 보이는 사진(목 아래 컷)에는 얼굴 참고 사진을 보내지 않는다.
          if (read.faceVisible === false) body.hasFaceReference = false;
          else sendRefs = [references[0], faceRef];
        }
        body.faceVisibleRead = read.faceVisible;
        locatedProduct = read.productBox;
        colorBox = read.colorBox;
        body.headPose = read.pose;
        body.originalHair = read.hair || "";
        body.originalHairShape = read.hairShape || "";
        body.fullBody = read.fullBody;
        const productGender = String(body.productGender || "");
        body.modelGender = productGender === "남성" ? "male" : read.gender || (productGender === "여성" ? "female" : "");
        // 2026-12-02 얼굴이 없는 사진(목 아래 컷)은 두 번째 참고 사진을 보내지 않는다. 같은 모델 느낌은 글(look)로 이미 통일되고,
        // 참고 사진을 같이 보내면 AI가 그 사진의 옷 모양·어깨 각도·구도를 그대로 베껴서 원본의 정면/측면 차이가 사라졌다.
        // 2026-12-15 전신 사진에 상반신 기준 사진을 같이 보내면 AI가 기준 사진의 자르기를 따라 상반신으로 만들었다.
        // 얼굴이 있는 전신 사진은 새 모델을 유지하기 위해 기준 사진을 함께 보내고, 원본 구도는 검수한다.
        // 2026-12-29 글로만 보내면 옷이 원본 그대로 남았다. 전신이 아니면 얼굴 없는 컷에도 기준 사진을 '옷·머리 견본'으로 보낸다.
        if (body.hasLookReference === true && read.faceVisible === false && read.fullBody && refLook) {
          body.hasLookReference = false;
          sendRefs = references.slice(0, 1);
        }
        // 확대 참고는 원본에서 잘라낸 동일 상품만 사용한다. 절약 모드에서는 추가 이미지 입력 비용을 만들지 않는다.
        if (read.productBox && body.saveMode !== true) {
          const crop = await makeDetailCrop(references[0].dataUrl, read.productBox);
          if (crop) {
            body.detailCropIndex = sendRefs.length + 1;
            sendRefs = [...sendRefs, crop];
          }
        }
        }
      }
      // 2026-12-28 상품 보호는 선택 기능: 사용자가 '상품 보호'에서 저장한 영역이 있는 사진만 고정한다. 저장하지 않으면 바로 편집한다(자동 윤곽 확인 실패로 멈추지 않는다).
      // Explicit product recolor / pose change uses the existing workflow, not the fixed-position composite.
      const poseChange = body.sectionKind === "wear" && (wantsPoseChange(body) || body.poseVary === true);
      const protectEligible = kind === "quick-detail" && (!body.color || body.color === "original") && body.matchProductColor !== true && !poseChange;
      const manualMask = typeof body.productProtectionMask === "string" && body.productProtectionMask ? body.productProtectionMask : undefined;
      if (kind === "quick-detail" && manualMask && !protectEligible) return NextResponse.json({ error: "상품 보호 영역을 적용하려면 제품 컬러를 원본 유지로 선택하고 포즈 변경·같은 상품 색 맞춤을 꺼 주세요." }, { status: 422 });
      if (protectEligible && manualMask) {
        try { protection = await makeProductProtection(references[0].dataUrl!, manualMask, recolorTargetNoun(body.category), apiKey, locatedProduct); } catch { protection = null; }
        if (!protection) return NextResponse.json({ error: "저장한 상품 보호 영역을 적용하지 못했습니다. '상품 보호'에서 다시 저장하거나 보호를 해제한 뒤 편집해 주세요. 유료 이미지 편집은 시작하지 않았습니다.", needsProtectionMask: true }, { status: 422 });
        // Extra crop reference is no longer needed when the true product is supplied by a mask.
        sendRefs = sendRefs.filter(item => item.role !== "original-detail-crop");
        delete body.detailCropIndex;
        form.append("mask", new Blob([new Uint8Array(protection.apiMask)], {type:"image/png"}), "product-protection.png");
      }
      form.append("prompt", promptFor(body) + (protection ? "\n\nPRODUCT PROTECTION MASK: opaque pixels are the original protected sale item(s), transparent pixels are editable surroundings. Use the FIRST image's precise coordinates. Do not draw any replacement or duplicate jewelry anywhere. Change the model, props and background in the transparent regions; align the new body's product contact or new display support to the unchanged product. Never create any jewelry or product pixels outside the protected original product silhouette, including in holes or around the edges. Never reveal original hidden links or move the neckline so that formerly hidden product areas are exposed. The product will be composited from the original source after generation, so keep the mask boundary and occlusion natural." : ""));
      if (shapeRef) sendRefs = [...sendRefs, shapeRef];
      if (colorRef) sendRefs = [...sendRefs, colorRef];
      mainInputs = sendRefs.length;
      sendRefs.forEach((item, index) => {
        if (index === 0 && protection) {
          form.append("image[]", new Blob([new Uint8Array(protection.source)], {type:"image/png"}), "reference-1.png");
        } else {
          const parsed = parseDataUrl(item.dataUrl!);
          form.append("image[]", new Blob([parsed.buffer], { type: parsed.mime }), `reference-${index + 1}.jpg`);
        }
      });
      response = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form });
      redoEdit = async (dropRef = false, dropLook = false) => {
        // 2026-12-14 상품 색·모양이 바뀌었을 때 1회 다시 편집.
        // 2026-12-28 착용컷 모델 참고 사진은 구도·성별·문신 때문에 다시 할 때는 함께 보내 같은 얼굴을 지킨다. 상품이 바뀐 경우만 뺀다(다른 색 옵션을 베끼는 원인).
        const lookPhoto = !dropLook && body.sectionKind === "wear" && body.hasLookReference === true ? sendRefs[1]?.dataUrl : undefined;
        // 2026-12-20 기준 사진은 재편집에도 항상 보낸다(배경·색 맞춤). 단 모양·각도가 바뀐 경우는 기준 사진의 배치를 베끼는 것이 원인일 수 있어 기준 없이 다시 한다(모양 우선).
        const keepStyle = !textOnlyStyle && !dropRef && body.hasStyleReference === true && !!styleRefImg;
        const retryBody = { ...body, detailCropIndex: undefined, hasLookReference: Boolean(lookPhoto), hasStyleReference: keepStyle, matchProductColor: keepStyle && body.matchProductColor === true, hexOnly: !keepStyle && body.matchProductColor === true };
        const retry = new FormData();
        retry.append("model", "gpt-image-2");
        retry.append("size", editSize);
        retry.append("quality", "medium");
        retry.append("output_format", "jpeg");
        retry.append("prompt", promptFor(retryBody) + (body.sectionKind === "wear" ? "\n\nSECOND ATTEMPT: the previous result changed the product or the framing, or missed a model rule. " + (body.poseVary === true ? "Keep the product, crop and zoom of the FIRST input photo exactly, keep the slight pose variation described above" : "Keep the product and the composition of the FIRST input photo exactly (same angle, gaze, crop and zoom)") + ", and still apply every model change described above (face, hair, clothing, background)." + (lookPhoto ? " The SECOND input image is only the model identity reference: never copy its pose, crop or product." : "") : "\n\nSECOND ATTEMPT: the previous result changed the product, the framing, or failed to match the style reference. Copy the product from the FIRST input photo pixel for pixel: the same number of pearls, the same size of every pearl, the same post length, engraving, metal color and angles. If a SECOND input is present, copy its backdrop material, brightness and lighting only (never glossy or draped fabric). Never replace it with a generic white studio backdrop and never copy its product. Replace original photography props, even supports, with different unprinted neutral props that keep the product contact geometry; preserve only the actual sale items. Change the background, brightness and (if requested) product color."));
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
    let extraLeft = protection ? 0 : MAX_EXTRA_EDITS;
    if (!response.ok) return NextResponse.json({ error: "이미지를 만들지 못했습니다. 완성된 다른 이미지는 그대로 보관됩니다." }, { status: response.status });
    const encoded = data.data?.[0]?.b64_json;
    if (!encoded) throw new Error("생성된 이미지가 없습니다.");
    let imageDataUrl = `data:image/jpeg;base64,${encoded}`;
    let protectionFailed = false;
    if (protection) {
      try {
        const composited = await compositeProtectedProduct(protection, Buffer.from(encoded, "base64"), Number(editSize.split("x")[0]), body.sectionKind !== "wear" ? (body.slotRole === "thumbnail" ? "clean" : String(body.style || "clean")) : undefined);
        imageDataUrl = `data:image/jpeg;base64,${composited.toString("base64")}`;
      } catch { protectionFailed = true; }
    }
    // 2026-12-29 착용컷은 피부를 희게 보정하면서 상품 색(로즈골드 등)이 끌려가지 않게, 상품 부분만 원본 색으로 되돌린다(계산만, 추가 비용 없음).
    // 컬러를 일부러 바꾼 편집과 상품 보호(원본 픽셀 합성) 결과에는 적용하지 않는다. 불확실하면 그대로 둔다.
    if (colorBox && !protection && !colorRef && body.sectionKind === "wear" && (!body.color || body.color === "original") && references[0]?.dataUrl) {
      try {
        const restored = await restoreProductColor(parseDataUrl(references[0].dataUrl).buffer, parseDataUrl(imageDataUrl).buffer, colorBox);
        if (restored) imageDataUrl = `data:image/jpeg;base64,${restored.buffer.toString("base64")}`;
      } catch { /* 복원 실패 시 편집 결과 그대로 */ }
    }
    let warnings: string[] = [];
    let approved = true;
    let faceReusable = !productOnlyInWearSlot;
    const isWearEdit = kind === "quick-detail" && body.sectionKind === "wear";
    const requireRestyle = !isWearEdit && body.slotRole !== "thumbnail";
    // 2026-12-14 제품컷도 구도(확대·자름)가 바뀌면 1회 다시 편집한다(점검의 POSE 줄).
    const expectedColor = matchRef ? "the same hue, saturation and brightness as the same product in image 3 (a well-lit photo of the same product; the output should NOT stay dull, dark or muddy if image 3 is bright and clean)" : colorRef ? "the same color as the product in image 3 (the color reference)" : String(body.color || "") === "navy" ? "a muted steel-blue navy (grayish slate blue, not dark midnight navy)" : "";
    const checkTarget = recolorTargetNoun(body.category);
    const outfitAsk = String(body.outfitNote || "").replace(/[\r\n"]+/g, " ").trim().slice(0, 120);
    if (kind === "quick-detail" && references[0]?.dataUrl) {
      // 2026-12-16 모델 요청에 포즈를 적은 착용컷은 구도(POSE) 점검을 무시한다(요청대로 바뀐 것이므로 재편집·경고 안 함).
      const poseAsked = isWearEdit && (wantsPoseChange(body) || body.poseVary === true);
      const lookRefUrl = isWearEdit && body.anchorUsed === true ? references[1]?.dataUrl || "" : "";
      let check = await checkEditedResult(references[0].dataUrl, imageDataUrl, apiKey, isWearEdit, expectedColor, checkTarget, colorRef?.dataUrl || matchRef?.dataUrl || "", !isWearEdit ? checkStyleRef : "", outfitAsk, lookRefUrl, requireRestyle, String(body.style || "clean"));
      if (poseAsked) check = { ...check, pose: false, placement: check.placement === "shifted" ? undefined : check.placement };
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
          const recheck = await checkEditedResult(references[0].dataUrl, redone, apiKey, isWearEdit, droppedRef ? "" : expectedColor, checkTarget, droppedRef ? "" : (colorRef?.dataUrl || matchRef?.dataUrl || ""), !droppedRef && !isWearEdit ? checkStyleRef : "", outfitAsk, lookRefUrl, requireRestyle, String(body.style || "clean"));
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
      if (isWearEdit && body.faceVisibleRead !== false && !wantsPoseChange(body) && !(body.poseVary === true && body.anchorUsed !== true) && extraLeft > 0 && Date.now() - startedAt < 150000) {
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
            if (!faceCheck.changed && (poseAsked || !faceCheck.pose) && !faceCheck.gender && nowSame !== true) { imageDataUrl = faceRedone; check = { ...check, watermark: faceCheck.watermark }; }
            else faceExtraWarnings.push(faceCheck.changed ? "얼굴을 바꾸려다 상품이 달라져 1차 결과를 그대로 썼어요. 모델 요청 칸에 얼굴 특징을 적고 '다시 편집'을 눌러 보세요." : "얼굴이 원본과 거의 같게 나왔어요. 모델 요청 칸에 얼굴 특징(예: 눈은 크고 동그랗게, 입술은 작게)을 적고 '다시 편집'을 눌러 보세요.");
          }
        }
      }
      // 2026-12-14 워터마크가 남았고 상품 모양은 그대로일 때만 1회 다시 다듬는다(남은 사진만 편집 1번 추가 비용).
      if (check.watermark && !check.changed && extraLeft > 0 && Date.now() - startedAt < 150000) {
        extraLeft -= 1;
        const cleaned = await cleanupWatermark(imageDataUrl, editSize, apiKey, spend);
        if (cleaned) {
          const recheck = await checkEditedResult(references[0].dataUrl, cleaned, apiKey, isWearEdit, expectedColor, checkTarget, colorRef?.dataUrl || matchRef?.dataUrl || "", !isWearEdit ? checkStyleRef : "", outfitAsk, lookRefUrl, requireRestyle, String(body.style || "clean"));
          // 다시 다듬다가 상품 모양이 바뀌었다고 나오면 첫 결과를 그대로 쓴다.
          if (poseAsked) recheck.pose = false;
          if (!recheck.changed && !recheck.pose && !recheck.gender) { imageDataUrl = cleaned; check = recheck; }
        }
      }
      const hairCanBeConstrained = /헤어|머리띠|머리핀|집게|머리끈|모자|버킷|비니|캡|베레|햇|벙거지/.test(String(body.category || ""));
      const appearanceWarnings = isWearEdit ? wearAppearanceWarnings(check.appearance, body.faceVisibleRead === true, hairCanBeConstrained) : [];
      const setWarnings = lookRefUrl && check.setLook !== "same" ? [check.setLook === "different" ? "같은 상품 착용컷의 모델·헤어·의상·피부·배경 분위기가 기준과 다릅니다" : "같은 상품 착용컷의 모델·배경 일치 여부를 확인하지 못했습니다"] : [];
      warnings = [...checkWarnings(check), ...appearanceWarnings, ...faceExtraWarnings, ...setWarnings, ...(protectionFailed ? ["원본 상품 보호 합성에 실패했습니다. 이 사진은 완료본으로 사용할 수 없습니다."] : [])];
      // 얼굴이나 헤어스타일 변경 실패·검수 불가 결과를 다음 착용컷 기준 모델로 사용하지 않는다.
      faceReusable = !protectionFailed && !productOnlyInWearSlot && !check.anatomy && !check.gender && !appearanceWarnings.length && !faceExtraWarnings.length && !setWarnings.length && !check.skinTone;
      // 배경 기준을 썼다면 제품·구도·배경 중 하나라도 기준에서 벗어난 결과는 완료본으로 올리지 않는다.
      // 사용자가 못 본 채 등록 이미지에 섞이는 것보다 원본을 유지하고 다시 편집하게 하는 편이 안전하다.
      // 점검에 걸린 결과는 버리지 않고 approved=false로 보내 화면에서 해당 칸에 '⚠ 확인 필요'와 이유로 표시한다.
      approved = warnings.length === 0;
    }
    return NextResponse.json({ imageDataUrl, approved, productProtected: Boolean(protection && !protectionFailed), protectionMethod: protection?.method, usage: data.usage || null, warnings, costKrw: Math.round(spend.usd * KRW_PER_USD), editCount: spend.edits, faceVisible: body.faceVisibleRead !== false, faceReusable, lookReferenceFaceVisible: body.lookReferenceFaceVisible });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "이미지 생성 중 문제가 생겼습니다." }, { status: 500 });
  }
}
