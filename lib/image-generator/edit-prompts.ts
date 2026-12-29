/**
 * AI 편집(제품컷·착용컷) gpt-image-2 지시문.
 * 2026-12-28 길고 서로 충돌하던 지시문을 사용자가 정한 사양으로 교체했다. 이전 원문: docs/prompt-backup-20261228/
 * 조합 순서: 공통 → 카테고리 → 배경 → 사용자가 고른 옵션. 선택하지 않은 옵션 문장은 넣지 않는다.
 * 소재·광택은 '자동'(원본 소재대로)이 기본이며 공통 지시문에 이미 들어 있어 따로 덧붙이지 않는다.
 */

export type EditPromptInput = {
  body: Record<string, unknown>;
  /** 색을 바꿀 대상 상품(영어). */
  recolorTarget: string;
  /** '모델 요청' 글(한 줄로 정리한 것). */
  modelNote: string;
  /** 모델 요청에 포즈를 직접 적었는지. */
  poseRequested: boolean;
};

// 2026-12-29 사용자: 여자 상품은 원본 피부가 붉거나 노래도 그 기를 빼고 항상 흰 피부톤으로.
export const NATURAL_FAIR_SKIN = "SKIN TONE (always applies, even when the input or reference skin is reddish or yellowish): give all visible skin a clean, clear, fair white complexion with a neutral porcelain-ivory tone. Completely remove red, pink, yellow, orange and peach casts and blotchy redness, including on knuckles, fingers, wrists, elbows, ears and neck, evenly across the whole body part. Keep it real skin with fine pores, natural texture and soft dimensional shadows; never flat paper-white, gray, waxy, plastic or clipped. This correction applies to skin only: keep the jewelry’s exact color and lighting independent of it.";
export const NATURAL_MALE_SKIN = "Use clean, bright natural neutral skin without yellow or orange studio-light cast. Preserve real pores and natural complexion, subtle color and dimensional shadows; no whitening filter, plastic smoothing or clipped highlights. Keep product color independent of skin correction.";

const retouchProduct = (colors: string) => `Retouch ONLY the existing product surface as premium studio photography: the product must be noticeably cleaner, crisper and more dimensional at normal viewing size, without changing ${colors} or the true material. Use local sharpening and contrast on existing contours, engraving and metal reflections, not global smoothing or exposure. Remove dust, fingerprints, smudges, temporary surface debris and photographic haze even on tiny metal parts and inside hoops, retaining actual construction, grain, seams and engraving. Recover blown-out highlights and weak edges where the original or same-product reference provides identifiable detail; never invent missing engraving or hardware. Preserve clean dark outlines, black inlays and dark metal reflections. Restore existing natural sparkle; on genuinely polished metal or gemstones add a few tiny, physically plausible optical glints with subtle short light rays at bright reflection points if missing. Preserve the original bright, narrow specular reflection lines and every identifiable optical glint; make the polished metal look visibly lustrous, with distinct bright highlights against deeper metal reflections. Do not dim or blur existing sparkle or turn polished metal satin/matte. Add restrained pinpoint glints where appropriate, never add glitter, floating stars, fake stones, broad glow, clipped whites or an artificial filter. Matte metal and fabric retain their true finish and texture; never make matte surfaces glossy. Keep hues accurate and improve natural tonal separation.`;

// 2026-12-28 사용자가 가장 싫어하는 배경: 광택 있는 천(새틴·실크). 기준 사진이나 원본에 있어도 배경·소품으로 쓰지 않는다. 파는 상품의 원단은 그대로 둔다.
export const NO_GLOSSY_FABRIC = "NO GLOSSY FABRIC (overrides every reference image and every other styling line): the backdrop, surfaces and props must never be satin, silk or any shiny, sheeny, draped or wrinkled cloth, and must not imitate its soft wavy folds. If the input or a reference shows such cloth, replace it with a smooth matte surface such as matte stone, matte paper or plain plaster. The model's clothing must also be matte fabric (cotton, knit or similar), never satin, silk or shiny cloth, even if a reference photo shows it. This never changes the material of the item for sale.";

const productCommon = (colors: string, trueColors: string) => `Edit the input photograph, not the product design.

PRODUCT FIDELITY — Highest priority:
Preserve the exact product geometry, size, count, proportions, position, camera angle, ${colors}, materials, textures, patterns, stitching, hardware, engravings and physical logos. Preserve the original crop and all visible product details. Never redesign or reconstruct intact product areas. FIRST IMAGE is the ONLY authority for geometry: lock every individual item's silhouette, center position, apparent size, orientation, perspective, tilt, hoop opening, hinge, clasp, visible inner and outer surfaces and how parts overlap. Never straighten, line up, rotate, flip, open/close or rearrange a group, even if a reference looks more attractive. Treat the original product as a fixed photographic cutout: edit its lighting and surface only, not its contours or placement.

SELECTIVE RETOUCH:
${retouchProduct(trueColors)} Restore only clearly identifiable details obscured by glare or blur, following the original geometry.

NON-PRODUCT SCENE — REPLACE, DO NOT RECOLOR THE OLD SET:
Only the actual item(s) for sale, their integral labels, and any packaging explicitly sold as part of the item are locked. Everything else is a replaceable studio element, including cups, glasses, bottles, crystal ornaments, plates, trays, blocks, risers, display stands, loose cards, decorative tags, paper, cloth, and the background plane, even when white or clear or physically supporting the product. Remove the original decorative objects or substitute visibly different shapes, materials and styling; never preserve the original prop design merely because the product rests on it. Replace a printed transparent cup with a new plain unprinted white ceramic or frosted neutral support, for example. Remove every non-product logo, colored text, print, graphic and colored decoration, even if printed on a physical prop. Use only restrained neutral white, ivory or gray studio elements consistent with the selected backdrop tone; no distracting colors. Preserve the exact product silhouette and contact positions: when changing a support, create a new support of compatible height/contact geometry, keeping any occluded product parts occluded, without repositioning or reconstructing the product. New support contours and reflections must be physically plausible. Create soft directional contact shadows and natural cast shadows even when absent originally; avoid floating products, harsh shadows and fake reflections. Never reposition the product to fit the new scene.

OUTPUT:
Professional e-commerce photography, sharp and realistic, without haze, added text, decorative effects or borders. Preserve the original framing.`;

const DEFAULT_COMPOSITION = "Keep the original crop, camera angle, distance, body pose, head orientation, gaze, expression and hand position. Preserve body scale and product contact, visibility and occlusion, not the original facial anatomy or hairstyle. Lock the product position and projected dimensions in the original frame. Do not reveal hidden product or body parts.";

const wearCommon = (slot: { colors: string; trueColors: string; composition: string; model: string; posing?: boolean }) => `Edit the input wear photograph while preserving the exact product.

PRODUCT FIDELITY — Highest priority:
Preserve the product's exact shape, size, count, thickness, proportions, ${slot.posing ? "attachment to the body" : "position, wearing angle"}, ${slot.colors}, materials, finish, patterns, hardware, engravings and physical logos. Preserve all original coverage and contact points. ${slot.posing ? "The product may move and turn only together with the body part that wears it, at the same spot on that body part. Never resize, redesign or redraw it." : "Never move, resize, redesign or redraw intact product areas."} Keep the product itself in tack-sharp optical focus and preserve its crisp original edges, metal reflections and glints independently of soft model lighting. Keep the source item's exact metal hue, saturation and depth (for example rose gold stays rich rose gold, yellow gold stays yellow gold, silver stays neutral silver, black inlay remains deep black), unless the explicit product-color option says otherwise. Do not turn rich warm metal pale beige, muddy, silver, or dull because the skin is made fairer. Restore edge contrast, engraving legibility and fine polished highlights at the same small actual dimensions; the jewelry must stand out, not blend into the skin. Localized true-metal sparkle must remain visible at normal viewing size, without enlarging the item. Never apply skin smoothing, whitening, diffusion or portrait blur to jewelry.

PRODUCT SCALE AND FIT LOCK:
Preserve the product's exact apparent size, proportions and scale relative to the model's body and relevant body parts. Maintain the original fit, wearing position, contact points, coverage, chain thickness, component dimensions and body-to-product size ratio. Keep the original camera distance, zoom and framing${slot.posing ? "" : " and angle"}. Never enlarge, shrink, stretch, shorten or reposition the product for aesthetic improvement. ${slot.posing ? "A new pose is requested: the product's frame coordinates may shift with the body, but its size relative to the body and the spot where it is worn must not change." : "In the default fixed-pose edit, lock the original product's exact absolute position AND width/height in the image frame, not just its relative body-to-product size: the product center, top, bottom, and left/right edge coordinates stay fixed. Never zoom the photo or move the product down, up or sideways."} A larger ear with a proportionally larger earring is still incorrect. Changes to the model's appearance must not alter the product's scale or fit.

COMPOSITION:
${slot.composition}
VISIBLE ANATOMY LOCK — Never add any hand, finger, arm, shoulder, head, face, limb or other body part that is not visible in the FIRST original photo, even INSIDE the existing crop. If no hand is visible, there must be zero hands or fingers in the result: never add a hand holding the collar, touching the chest or presenting jewelry. Preserve the original visible body-part count and coverage. Do not reveal hidden anatomy or product links. This overrides styling, clothing, pose and reference-model instructions.

MODEL REPLACEMENT — REQUIRED (not a beauty retouch):
${slot.model}
The first photo is a reference for the product, ${slot.posing ? "" : "pose, "}crop and wearing scale, not a template for the original model’s facial features or hair. Redesign the visible non-product face and freely editable hair; preserve the product and its contact area exactly. A face or hairstyle that is merely retouched or recolored is not acceptable.

BACKGROUND:
Replace all non-product surroundings and shooting props with a visibly new coordinated studio setting, not merely a recolored original background. Remove colored lettering, logos and patterns on unrelated props, or replace them with plain neutral white, ivory or gray objects. Keep genuine product details and all contact points. Maintain clear separation between clothing and the background through natural directional lighting and soft physically plausible shadows, creating them when absent. Keep the model and jewelry unobstructed.

PRODUCT RETOUCH:
${retouchProduct(slot.trueColors)} Restore only clearly identifiable details obscured by glare or blur. Preserve chain thickness and exact wearing dimensions.

OUTPUT:
Crisp, realistic premium e-commerce photography. No added text, borders or decorative effects. Product accuracy takes precedence over every aesthetic change.`;

/** 카테고리 추가 문장. product는 제품컷용(착용 조건 제외), wear는 착용컷용. 위에서부터 먼저 맞는 것 하나만 쓴다. */
const CATEGORY_LINES: Array<{ match: RegExp; product: string; wear: string }> = [
  { match: /귀걸이|이어링|이어커프|피어싱/, product: "Preserve the exact post, clasp, hoop thickness, drop length, stone count and spacing.", wear: "Preserve the exact post, clasp, hoop thickness, drop length, stone count, spacing and original wearing position." },
  { match: /목걸이|네크리스/, product: "Preserve every individual visible link, connector, gap, clasp and end point at its original frame coordinates, exact chain thickness, link count, drape, length, pendant size, bail shape, dark outlines and pendant details. For multiple gold/silver/options, preserve each separate chain, original color, trajectory, connections, overlaps and ends; never merge, join, split, cross, reroute, shorten or rearrange chains. Replace support objects around the existing trajectories instead of moving the product to a new support.", wear: "Preserve every visible individual chain link, connector and gap at its original image coordinates, exact chain thickness, link count, length, drape, pendant size, bail shape, dark outlines and pendant details. Fit the new neckline and clothing around the original necklace; never shorten, tighten, flatten or raise the chain or expose previously hidden links." },
  { match: /반지/, product: "Preserve the exact band width, thickness, profile, stone setting and engravings.", wear: "Preserve the exact band width, thickness, profile, stone setting, engravings and fit." },
  { match: /발찌/, product: "Preserve the exact chain structure, thickness, charm count, spacing and drape.", wear: "Preserve the exact chain structure, thickness, charm count, spacing, drape and fit." },
  { match: /팔찌/, product: "Preserve the exact link count, chain thickness, clasp, charm placement and curvature.", wear: "Preserve the exact link count, chain thickness, clasp, charm placement, curvature and fit." },
  { match: /머플러|목도리|스카프|넥워머|숄/, product: "Preserve the exact fabric weave, thickness, pattern, folds, drape, fringe and visible length.", wear: "Preserve the exact fabric weave, thickness, pattern, folds, drape, fringe and visible length." },
  { match: /장갑/, product: "Preserve the exact finger lengths, glove shape, cuff length, seams and knit texture.", wear: "Preserve the exact finger lengths, glove shape, cuff length, seams, knit texture and original fit." },
  { match: /헤어|머리띠|머리핀|집게/, product: "Preserve the exact clip, pin or band geometry, teeth and hinge.", wear: "Preserve the exact clip, pin or band geometry, teeth, hinge, placement and supporting hairstyle." },
  { match: /모자|버킷|비니|캡|베레|햇|벙거지/, product: "Preserve the exact crown shape, brim curvature, depth, seams and fabric texture.", wear: "Preserve the exact crown shape, brim curvature, depth, seams, fabric texture and original coverage." },
  { match: /가방|백팩|숄더백|크로스백|토트|파우치/, product: "Preserve the exact bag silhouette, dimensions, strap width and length, stitching, hardware, closures and material grain.", wear: "Preserve the exact bag silhouette, dimensions, strap width and length, stitching, hardware, closures and material grain." },
];

export function categoryLine(category: unknown, wear: boolean) {
  const value = String(category || "").trim();
  const found = value ? CATEGORY_LINES.find(item => item.match.test(value)) : undefined;
  return found ? (wear ? found.wear : found.product) : "";
}

export function backgroundLine(style: string) {
  const tone = style === "ivory"
    ? "Use a luxurious almost-white ivory studio backdrop (#FAFAF8), visually very close to neutral white. Absolutely no visible yellow, cream, beige, orange, brown or warm vintage cast; only imperceptible ivory warmth."
    : style === "modern"
      ? "Use a very pale, neutral light gray studio backdrop (#ECEEF0), without blue or dark tones."
      : "Use a bright, clean, neutral white studio backdrop (#FFFFFF), with zero visible yellow, cream, beige, orange or brown tint.";
  return `${tone} Use daylight-neutral white balance on all non-product surfaces, cloth, supports and shadows; preserve natural soft dimensional shadows without warm color cast. The selected theme overrides any conflicting backdrop color in the input or reference. The backdrop color must not tint the product.`;
}

const METALS: Record<string, string> = {
  rosegold: "rose gold (warm pinkish copper-gold)",
  silver: "real stainless-steel silver (neutral light-to-medium gray metal, not blue or warm; clean bright highlights with crisp dark reflections along the edges and side faces, clearly metallic; never chalky white or a flat dull gray)",
  gold: "warm classic yellow gold",
  black: "glossy jet-black plated metal",
  white: "glossy pearl-white plated metal",
};
const FABRIC = /머플러|목도리|스카프|넥워머|모자|버킷|비니|캡|베레|장갑|가방/;

type ColorTarget = { product: string; multi?: boolean; bg?: string };

/** 색 관련 옵션(하나만 적용). 색을 바꾸지 않으면 null. */
function colorOption(body: Record<string, unknown>, target: string, wear: boolean) {
  const color = String(body.color || "original");
  if (body.hasColorReference === true) {
    const finish = FABRIC.test(String(body.category || "")) ? "" : " For jewelry metal, also match the sample's matte and polished balance, contrast and dark gaps between links.";
    return `COLOR OPTION: recolor only the ${target} to match the product color in the LAST input image. That image is a color sample only: never copy its shape, items, composition, background, tag, lighting, exposure or white balance.${finish} This is the only permitted PRODUCT color change; surrounding non-product elements must still be restyled. It is a local change to the product, not a filter: the backdrop, props, shadows${wear ? ", skin, hair, clothing" : ""} and overall brightness stay as bright and clean as they would be without it.`;
  }
  if (METALS[color]) return `COLOR OPTION: recolor only the metal parts of the product to ${METALS[color]}, keeping every link and part shape, finish, reflections and dark gaps. Stones, pearls, enamel, leather and black decoration keep their own colors. This is the only permitted PRODUCT color change; surrounding non-product elements must still be restyled. It is a local change to the metal, not a filter: the backdrop, dish, shadows${wear ? ", skin, hair, clothing" : ""} and overall white balance stay exactly as bright, clean and colored as they would be without it; never gray, darken or desaturate the rest of the image.`;
  if (color === "navy") return `COLOR OPTION: recolor only the ${target} to a soft muted steel-blue navy (about #4F6A8F; not dark, royal or purple), keeping its texture, folds and shading. Other actual sale items keep their colors. This is the only permitted PRODUCT color change; surrounding non-product elements must still be restyled.`;
  const measured = body.matchHex as ColorTarget | undefined;
  const hex = measured && !measured.multi ? ` The measured product body color is about ${measured.product}.` : "";
  if (body.matchProductColor === true && !wear) return `COLOR OPTION: the SECOND input image shows the same product in better light. Match each part's true color, brightness and gloss to it; which part has which color, and all geometry, come from the FIRST image. If the second image shows a different color option of a part, keep the FIRST image's color.${hex}`;
  if (body.hexOnly === true && measured && !wear) return `COLOR OPTION: recolor the product body to about ${measured.product}; metal parts keep their own color.`;
  return "";
}

const SQUARE_RULE = "The output is square: if the input is not square, extend only the background; never stretch, rescale or crop the product.";
const WATERMARK_RULE = "These are shop-owned photos: remove watermarks and overlaid text completely, including very faint semi-transparent ones, and remove all decorative prop lettering and logos, including text physically printed on a cup, display card or backdrop; preserve genuine lettering on the actual product and integral labels or packaging explicitly sold with it.";

// 2026-12-28 사용자: 흰 바탕만 반복돼 밋밋하고 재미없다. 옵션 대표 썸네일(흰 배경 필수)을 뺀 제품컷은 사진마다 다른 무광 연출을 돌려 쓴다.
export const PRODUCT_SCENES = [
  "WINDOW LIGHT AND LEAF SHADOW: a fine-grained matte plaster surface with a clearly visible soft shadow of leaves or a branch falling diagonally across the empty area (shadow only, never over the product).",
  "STONE SLAB: a pale matte stone slab with natural grain and speckle; its edge crosses one corner as a clear diagonal step, with a crisp directional side light and a defined soft shadow.",
  "LAYERED PAPER: two or three sheets of textured matte paper overlapping at angles, with clearly visible paper grain, edges and thin layered shadows.",
  "CERAMIC TRAY: a matte unglazed ceramic tray or dish with its curved rim sweeping through the free space, showing depth and a soft shadow inside the rim.",
  "ARCHITECTURAL BLOCKS: one or two matte plaster blocks or an arch shape at the edge of the frame, with strong but soft-edged geometric light and shadow.",
  "FLOWER ACCENT: a textured matte surface with one small dried white flower sprig or a few petals near a far corner, never touching or covering the product.",
  "SUNLIT STRIPES: a matte limewash surface crossed by two or three soft bands of window-frame sunlight and shadow.",
];

export function productSceneLine(index: unknown) {
  const i = Number.isInteger(index) ? Math.abs(index as number) : 0;
  return `SCENE DESIGN — THIS PHOTO ONLY (must be clearly visible, never a flat empty white or plain gray sweep): ${PRODUCT_SCENES[i % PRODUCT_SCENES.length]} The product stays the clear main subject with its original position, angle, size and true color; place every accent only in free space. If the crop is too tight for objects, show this scene through the surface texture and the light and shadow pattern.`;
}

function sceneToneLine(style: string) {
  const tone = style === "ivory" ? "near-white ivory with no yellow or beige cast" : style === "modern" ? "very pale neutral gray to white, without blue or dark tones" : "bright neutral white to very pale gray, with no yellow, cream, beige or brown tint";
  return `Keep the overall palette ${tone}. Do not flatten it to pure #FFFFFF: surface texture, depth, light and shadow must stay clearly visible. Use daylight-neutral white balance; the backdrop color must not tint the product.`;
}

function productPrompt({ body, recolorTarget }: EditPromptInput) {
  const color = colorOption(body, recolorTarget, false);
  const hasStyleReference = body.hasStyleReference === true;
  const textStyle = body.styleTextOnly === true ? oneLine(body.studioStyleText) : "";
  const thumbnail = body.slotRole === "thumbnail";
  const detail = body.slotRole === "detail";
  const measured = body.matchHex as ColorTarget | undefined;
  const note = oneLine(body.outfitNote);
  // 착용컷용 의상·모델 글이 칸에 남아 있으면 제품컷에는 보내지 않는다.
  const productNote = WEAR_ONLY_WORDS.test(note) ? "" : note;
  // 사용자가 '기준'을 눌렀으면 그 사진을 따르고, 아니면 사진마다 다른 연출.
  const varied = !thumbnail && !hasStyleReference && body.styleTextOnly !== true;
  return join([
    productCommon(color ? "original colors (except the color option below)" : "original colors", color ? "true product colors (apart from the color option below)" : "true product colors"),
    body.slotRole === "all" ? "ALL-OPTIONS SHOT: keep every item with its own color option and keep the exact number of items; never unify, swap, add or drop a color." : "",
    body.slotRole === "detail" ? "DETAIL SHOT: keep the same magnification, angle and crop; never zoom out or draw parts that are outside the frame." : "",
    categoryLine(body.category, false),
    thumbnail
      ? `THUMBNAIL: pure neutral white seamless background (#FFFFFF), no decorative props or loose display tags; if a product physically needs support to retain its original shape and placement, replace it with the least visible plain white unprinted support that maintains the exact contact geometry. Soft realistic contact shadow. ${hasStyleReference ? "Match the reference lighting direction only; the selected neutral white balance overrides the reference; never copy its background, props, product or color." : ""}`
      : hasStyleReference
        ? `STYLE REFERENCE — SAME PRODUCT PHOTO SET: the SECOND input image is a finished photo from this shop. Match its backdrop tone, surface material, restrained NEW prop theme (not the original scene), light direction, brightness, white balance and natural shadow softness${measured?.bg ? ` (clean backdrop color about ${measured.bg})` : ""}. Keep the studio set visually consistent across photos, never copy its product, arrangement, angle, crop or option color. If an older style reference contains original props, use its neutral tone and lighting only; substitute a visibly new unprinted prop design rather than copying those old props.`
        : varied ? productSceneLine(body.sceneIndex) : backgroundLine(String(body.style || "clean")),
    thumbnail ? backgroundLine("clean") : varied ? sceneToneLine(String(body.style || "clean")) : backgroundLine(String(body.style || "clean")),
    NO_GLOSSY_FABRIC,
    textStyle ? (thumbnail ? `STYLE REFERENCE (TEXT ONLY): match only the light direction and shadow softness from ${textStyle}; ignore other styling attributes. Keep pure white and no decorative props.` : `STYLE REFERENCE — SAME PRODUCT PHOTO SET (TEXT ONLY): match these studio attributes only: ${textStyle}. Never recreate a previously generated product or placement. Selected backdrop tone takes precedence. Use a new support fitted to the original product geometry.`) : "",
    thumbnail ? "" : varied
      ? "RESTYLING REQUIRED: the finished background must look obviously different from the original and follow the SCENE DESIGN above, not just a white balance change. Keep the exact original magnification, angle and crop. Never use bouquets, dense flowers, multiple competing props, busy patterns or vivid colors."
      : detail
      ? "RESTYLING REQUIRED: make the non-product backdrop visibly different from the original, not merely a white balance change. Keep exact original magnification and angle. Where there is empty space, introduce a clearly visible restrained white or ivory matte ceramic dish edge or matte stone slab edge, matching the same set’s style reference if supplied. For tight crops, visibly change the background surface texture and directional lighting without covering or moving the product."
      : "RESTYLING REQUIRED: make the background visibly different from the first input while matching the reference set’s tasteful minimal styling. In empty space use the same subtle white or ivory matte ceramic dish or matte stone theme. Preserve every original product position and angle; never copy the reference’s product arrangement or introduce clutter.",
    color,
    [
      "Preserve genuine product branding, engraving, integral labels and packaging explicitly sold with the item. Loose photo display cards, decorative tags, background text and prop labels are NOT part of the product; remove or replace them.",
      "Remove or replace ALL original photography props, including supporting decor, with a visibly different restrained neutral studio setup. Several product colors or copies arranged together as one sale set all stay.",
      "A glass cup, dish or tray used as a photography support is NOT the jewelry. Substitute a clearly different unprinted support, keeping the exact product contact height, shape, path and occlusion. Do not just change the old object's hue or erase its text while retaining its original design. If the prop itself is the actual item for sale, preserve it as the product instead.",
      WATERMARK_RULE,
      SQUARE_RULE,
    ].join("\n"),
    productNote ? `USER REQUEST (never overrides product fidelity or framing): "${productNote}"` : "",
  ]);
}

type Look = { clothing?: string; garment?: string; hair?: string; hairstyle?: string; background?: string; face?: string; skin?: string; faceType?: string; neck?: string; design?: number };

function wearPrompt({ body, recolorTarget, modelNote, poseRequested }: EditPromptInput) {
  const color = colorOption(body, recolorTarget, true);
  const look = (body.look || {}) as Look;
  // 기준 착용컷을 두 번째 사진으로 보내는 경우 / 사진은 못 보내고 읽어 둔 글만 쓰는 경우.
  const anchor = body.hasLookReference === true;
  const anchorText = !anchor && body.lookFromReference === true;
  const faceRef = body.hasFaceReference === true && !anchor;
  const anchored = anchor || anchorText || body.anchorUsed === true;
  const noFace = body.faceVisibleRead === false;
  const isMan = String(body.modelGender || "") === "male";
  // 사용자 확정(2026-12-28): 모델은 무조건 20대 한국인. 원본(또는 상품)이 남성일 때만 남성.
  const person = isMan ? "a young Korean man in his 20s" : "a young adult Korean woman in her early 20s";
  const poseOverride = Boolean(modelNote) && poseRequested;
  // 2026-12-28 '포즈 약간 바꾸기'를 켜면 기준(모델) 사진이 있거나 얼굴이 안 보여도 적용한다. 예전에는 두 경우 모두 조용히 무시돼 켜도 달라지지 않았다.
  const poseVary = body.poseVary === true && !poseOverride;
  const poseIdea = noFace ? "bend and spread the fingers differently and rotate the hand and forearm" : String(((body.look || {}) as { pose?: string }).pose || "");
  const varyParts = noFace ? "the finger shapes, hand angle, arm angle and body posture" : "the finger shapes, arm angle, gaze, head tilt and body posture";

  const composition = poseOverride
    ? "Keep the original crop, camera angle, distance and body scale. Follow the head direction, gaze, expression or hand position asked in the model request; keep the product fully visible and unchanged, moving a hand away rather than the product. The product moves only as the body naturally carries it, at the same size relative to the body."
    : poseVary
      ? `POSE VARIATION — REQUIRED: do not copy the original pose. Change ${varyParts} by about 15 to 25 degrees, so anyone comparing the two photos side by side sees a different pose at once. An unchanged pose is a failed result.${poseIdea ? ` New pose (use only the body parts already visible): ${poseIdea}.` : ""} Keep the same crop, camera distance and body scale, and do not move things far from where they were. The product keeps exactly the same shape, size and amount visible; it moves or turns only as the body naturally carries it. This overrides any other line that says to keep the original pose, gaze, hand position or exact product coordinates. Never add a body part that is not in the FIRST photo.`
      : DEFAULT_COMPOSITION;

  const face = noFace
    ? `The face is not in this photo: keep the same close crop and never add a face, head, shoulders or any body part that was not visible in the FIRST photo, even inside the frame. This is still a NEW model, not a retouch or zoom of the original: recreate the visible skin and exposed ear or other body part with natural new anatomy and a coordinated fair complexion, while holding the product and the exact local contact points fixed in the frame. For an ear close-up, preserve the original earring position, size, attachment and head angle, but make the surrounding hair visibly different in strand direction, sweep, parting, texture or arrangement, following the set hairstyle where provided. Do not merely tint the original hair, smooth the ear or enlarge the ear and jewelry together.${isMan ? " The visible hands, neck and chest stay clearly masculine." : ""}`
    : anchor && body.lookReferenceFaceVisible !== false
      ? "Give the model the face of the person in the SECOND input image wherever the face is visible. Use its new facial features, not the original model’s. Pose, gaze, crop and product come from the FIRST image."
      : faceRef
        ? "Give the model the face of the person in the SECOND input image, a new model for this set, wherever the face is visible. Use its new facial features, not the original model’s. Pose, gaze, face size and crop come from the FIRST image."
        : anchorText && look.face
          ? `Give the model this face, used for every photo of the set: ${look.face}.`
          : `Replace the visible face with a distinctly different natural face of ${person}; redesign the visible eye and eyebrow shapes, nose profile, lips, cheek and jaw/chin contours. Do not trace the original facial features.${look.faceType && !isMan && !modelNote ? ` The new face: ${look.faceType}.` : ""} If it could be mistaken for the same person as in the first photo, the result is wrong.`;

  const originalHair = String(body.originalHair || "");
  const shape = String(body.originalHairShape || "");
  const hairColor = originalHair === "dark" ? "a visibly different natural brown tone (e.g. medium chestnut)"
    : originalHair === "light" ? "a natural deep black" : "a visibly different natural hair color";
  const protectedHair = /헤어|머리띠|머리핀|집게|머리끈|모자|버킷|비니|캡|베레|햇|벙거지/.test(String(body.category || ""));
  const freeHairStyle = isMan || shape === "short"
    ? "a noticeably different natural cut, parting, fringe or texture"
    : shape === "straight" ? "a visibly different soft, natural wavy style with a new parting and fringe arrangement"
      : shape === "wavy" ? "a visibly different smooth straight style with a new parting and fringe arrangement"
        : shape === "pinned" ? "a noticeably different tied or swept-back arrangement, parting and fringe"
          : "a noticeably different natural hairstyle, parting, fringe and texture";
  const hairStyle = anchor
    ? "match the reference model’s hair color and hairstyle (tied up or worn down exactly as there) in the SECOND input image instead of the original first image" + (body.lookFromReference === true && look.hairstyle ? ` (${[look.hair, look.hairstyle].filter(Boolean).join("; ")})` : "")
    : anchorText && (look.hair || look.hairstyle)
      ? `match the set model’s hair color and hairstyle: ${[look.hair, look.hairstyle].filter(Boolean).join("; ")}`
      : `change the hair color to ${hairColor} (only natural black or natural brown) and restyle the hair to ${look.hairstyle && !isMan && shape !== "short" && shape !== "pinned" && !modelNote ? look.hairstyle : freeHairStyle}; the new hairstyle outline, parting and fringe must differ at a glance, not only the color`;
  const hair = protectedHair
    ? `Where hair is visible and freely editable, ${hairStyle}. Keep only the hair shape and strands necessary to hold the product and preserve its exact contact points, coverage and fit; never move, uncover or obscure the product. Do not add unseen hair outside the original frame.`
    : `Where hair is visible, ${hairStyle}.${anchor || anchorText ? " The set reference decides the hair: hair that is tied back there is not left hanging here." : " Make a visible styling change, not just a color adjustment."} Preserve the original product visibility, contact points and coverage, and do not add unseen hair outside the original frame.`;

  const outfit = String(body.outfit || "auto");
  const outfitNote = oneLine(body.outfitNote);
  const season = outfit === "winter" ? "winter clothing such as a knit, turtleneck or coat (no bare shoulders)" : outfit === "summer" ? "light summer clothing" : "";
  const men = isMan ? "men's " : "";
  // 2026-12-29 사용자: 나시·탑은 '여름'을 골랐을 때만. 새로고침 전 화면이 보내는 옛 후보(민소매·캐미솔)도 서버에서 거른다.
  const bareWanted = outfit === "summer" || /나시|민소매|슬리브리스|캐미솔|오프\s?숄더|탑|sleeveless|camisole|tank|off.?shoulder/i.test(outfitNote);
  if (!bareWanted && /sleeveless|camisole|tank|strap|tube|off.?shoulder/i.test(look.garment || "")) look.garment = "";
  if (/gather|ruffle|frill|puff|chunky|blouse/i.test(look.garment || "")) look.garment = "";
  const neat = outfitNote ? "" : "CLOTHING STYLE: very simple, elegant quiet-luxury clothing as in a high-end jewelry brand lookbook: refined premium fabric, precise tailoring, smooth, well-fitted, clean lines, minimal or hidden buttons. Never vivid or dark colors, patterns or eye-catching details, washed-out linen, henley plackets or homewear looks. No gathers, pleats, ruffles, puffed or balloon sleeves, baggy, pajama-like or peasant styles. Exactly one clean neckline: no leftover edge of the original clothing and no odd second layer.";
  const sleeves = bareWanted || isMan ? "" : "SLEEVES REQUIRED (not a summer set): the top has sleeves and covers both shoulders. Never a tank top, camisole, sleeveless, strappy, tube or off-shoulder top, even if the original or a reference photo shows one; in that case use a sleeved top in the same color. Sleeves never cover the product.";
  // 2026-12-29 사용자: '자동'은 원본 옷 종류·소매 길이를 그대로 두고 디자인·색·소재만 바꾼다.
  const auto = !season && !outfitNote;
  const sameType = `the SAME TYPE of garment as in the FIRST input photo (shirt stays a shirt, knit stays a knit, T-shirt stays a T-shirt, jacket stays a jacket) with the SAME SLEEVE LENGTH (long sleeves stay long, short sleeves stay short${bareWanted ? "" : "; a sleeveless original gets short sleeves"})`;
  // 2026-12-29 사용자: 옷은 중립적인 흰색의 심플한 것만(연그레이·연베이지·아이보리는 뺌). 블랙·레드 등은 추가 요청에 적을 때만.
  const tone = "pure neutral white";
  // 추가 요청이 없으면 기준 사진의 옷이 베이지·아이보리여도 색은 흰색으로 맞춘다.
  const whiteOnly = outfitNote ? "" : ". The garment color is always pure neutral white with no yellow or warm cast, even if the reference or original garment looks ivory, cream, beige or gray.";
  // 2026-12-29 같은 상품의 착용컷은 같은 옷: 견본(앞 착용컷)이 있으면 그 옷 그대로, 없으면 상품마다 정해진 목선 하나로 고정.
  const neck = look.neck || "a clean V neckline";
  const setSleeve = "same neckline or collar, fabric texture, color and details, so every photo of this product looks like one shoot (only if this photo's original sleeve length is visibly different, keep this photo's sleeve length)";
  const refClothing = outfitNote ? look.clothing : "white";
  const refGarment = look.garment ? ` (${[refClothing, look.garment].filter(Boolean).join(" ")})` : "";
  const replaceRef = "REPLACE the FIRST photo’s garment completely: do not keep its neckline, knit ribbing, texture or color unless the reference has them";
  // 상품(착용컷 세트)마다 소재와 디자인을 다르게. 같은 상품은 같은 번호라 같은 옷이 된다.
  const variant = [0, 1, 2, 3, 4, 5].includes(Number(look.design)) ? Number(look.design) : 0;
  const knitFabric = [
    "a fine-gauge smooth knit",
    "soft matte cotton jersey",
    "a dense smooth merino knit",
    "a matte compact-knit with clean edge bands",
    "a lightweight matte cashmere-like knit",
    "a structured matte double-knit",
  ][variant];
  const shirtDesign = [
    "a simple pointed collar with a hidden placket in matte cotton poplin",
    "a small stand collar with a hidden placket in soft matte crepe",
    "a soft open collar with no visible buttons in matte cotton twill",
    "a collarless V neckline with a hidden placket in matte cotton poplin",
    "a slim spread collar with tiny tonal buttons in fine matte Oxford cotton",
    "a clean round collarless neckline in matte crepe",
  ][variant];
  const jacketDesign = [
    "slim notch lapels in smooth matte wool",
    "a clean collarless round front in matte crepe",
    "a slim shawl collar in matte cotton twill",
    "a collarless V front in fine smooth matte wool",
    "narrow peak lapels in matte wool-blend",
    "a small stand collar in structured matte cotton",
  ][variant];
  const garment = anchor
    ? `the exact same non-product garment as worn by the reference model${body.lookFromReference === true ? refGarment : ""}: ${setSleeve}. ${replaceRef}${whiteOnly}`
    : anchorText && look.clothing
      ? `the exact same garment as the set reference: ${refClothing} ${look.garment || "clothing"}, ${setSleeve}. ${replaceRef}${whiteOnly}`
      : outfitNote
        ? `clothing exactly as requested: "${outfitNote}"${season ? `, fitting ${season}` : ""}`
        // 2026-12-28 '자동'이 늘 '흰 옷'이라 흰 니트 원본은 옷이 그대로였다. 연하고 차분한 색으로 바꾼다.
        : `${auto ? `${sameType}, restyled as one fixed outfit for this product: a knit or T-shirt has ${neck} in ${knitFabric}, matte, with no ribbed pattern, buttons or front slit; a shirt has ${shirtDesign}; a jacket has ${jacketDesign}; all in plain ${tone}, never ivory, cream, beige or gray; the neckline, knit texture and ribbing must look clearly different from the FIRST photo` : `plain ${tone} matte ${isMan ? `men's ${season}` : season} with ${neck}, a DIFFERENT TYPE of garment from the original`} (only pure neutral white, never ivory, cream, beige, gray or a stronger color; very simple with no decoration so the jewelry stands out; sleeves never cover the product). Even if only a sleeve or cuff is visible, that sleeve and cuff must visibly be this garment. An unchanged garment is a failed result`;

  const faceText = poseVary ? face.replace("Pose, gaze, crop and product come from the FIRST image.", "Crop and product come from the FIRST image.").replace("Pose, gaze, face size and crop come from the FIRST image.", "Face size and crop come from the FIRST image.") : face;

  const model = [
    faceText,
    noFace ? "" : `The model is always ${person}.`,
    isMan && !noFace ? "The model is a man: keep a clearly masculine face, neck and hair, with no makeup or feminine styling." : "",
    anchor || anchorText
      ? (isMan
        ? `Match the set model’s complexion, brightness and natural skin texture${look.skin ? ` (${look.skin})` : ""} after correcting any unwanted warm color cast consistently across the set. Do not create a different complexion.`
        : "Match the set model’s natural skin texture consistently across the set, using the fair white SKIN TONE rule below even if the reference skin looks reddish or yellowish.")
      : "",
    isMan ? NATURAL_MALE_SKIN : NATURAL_FAIR_SKIN,
    "Remove temporary skin blemishes, tattoos and authorized photographic text overlays naturally, without removing real skin texture.",
    hair,
    "If the person holds an object that is not the product (such as a phone, cup or card), replace it with a clearly different everyday object of similar size, with the same grip, position and angle, never covering the product.",
    `Replace existing non-product clothing with ${garment} within its original visible area. Do not add clothing or accessories where none existed.`,
    // 2026-12-29 "옷은 원래 보이던 범위 안에서"·"가려진 몸을 드러내지 않기" 때문에 둥근 목 원본은 브이넥이 될 수 없었다.
    "The neckline shape and depth belong to the new garment: a V or deeper neckline may show more neck, collarbone and upper chest skin than the FIRST photo. This is allowed and overrides the lines about the original clothing area and hidden body parts.",
    // 추가 요청은 기준 사진보다 우선한다.
    (anchor || anchorText) && outfitNote ? `The shop owner's clothing request overrides the reference garment wherever they differ: "${outfitNote}".` : "",
    sleeves,
    neat,
  ].filter(Boolean).join(" ");

  const background = anchor
    ? (noFace ? "The SECOND input image is ONLY a clothing, hair and backdrop reference: copy its neckline, knit texture, color and hairstyle, but never its pose, crop, framing, hands, face or product. " : "") + "Use the same backdrop color, tone, lighting direction, shadow softness and studio atmosphere as in the SECOND input image. Keep the same model’s face, hairstyle, hair color, naturally neutralized complexion and clothing wherever visible; never copy the reference pose or crop."
    : anchorText && look.background
      ? `Use this studio backdrop, the same as the rest of the set: ${look.background}.`
      : backgroundLine(String(body.style || "clean"));

  const request = modelNote
    ? anchored
      ? `MODEL REQUEST: follow only the pose, gaze, expression or hand position in "${modelNote}".`
      : `MODEL REQUEST (applies to the person only, never to the product): "${modelNote}". Where it names face features or hair, it replaces the default styling above, but the model stays ${person} and visible facial features and freely editable hair must still be clearly changed from the original.`
    : "";

  const shapeReference = body.hasShapeReference === true
    ? `The ${body.shapeRefLast === false ? "second-to-last" : "LAST"} input image is a product-only photo of the same product: use it only to understand its true construction and part colors where the worn photo hides them. ${poseVary ? "Size stays as in the FIRST image; angle and position follow the new pose." : "Angle, size and position stay as in the FIRST image."}`
    : "";

  return join([
    wearCommon({ colors: color ? "original colors (except the color option below)" : "original colors", trueColors: color ? "original colors (apart from the color option below)" : "original colors", composition, model, posing: poseVary || poseOverride }),
    categoryLine(body.category, true),
    background,
    backgroundLine(String(body.style || "clean")),
    NO_GLOSSY_FABRIC,
    color,
    request,
    shapeReference,
    typeof body.detailCropIndex === "number" ? `INPUT IMAGE ${body.detailCropIndex} is an enlarged crop of the FIRST image, only to inspect the same product's exact shape, engraving, polished reflections and fine edges. Never copy its enlarged scale, crop, pose or background; the FIRST image controls all placement and size.` : "",
    [
      body.fullBody === true ? "This is a full-body photo: keep the same head-to-hem framing." : "",
      noFace ? "" : "If a phone or hand covers part of the face, draw every uncovered feature completely.",
      WATERMARK_RULE,
      SQUARE_RULE,
    ].filter(Boolean).join("\n"),
  ]);
}

const WEAR_ONLY_WORDS = /셔츠|블라우스|니트|스웨터|가디건|원피스|드레스|코트|자켓|재킷|점퍼|패딩|티셔츠|맨투맨|후드|스카프|목도리|머플러|치마|스커트|바지|팬츠|청바지|데님|정장|수트|의상|옷|착용|모델|머리|헤어|얼굴|포즈|shirt|blouse|knit|sweater|cardigan|dress|coat|jacket|hoodie|scarf|skirt|pants|jeans|suit|outfit|wearing|model|hair|face|pose/i;

function oneLine(value: unknown) {
  return String(value || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function join(parts: string[]) {
  return parts.filter(Boolean).join("\n\n");
}

export function buildEditPrompt(input: EditPromptInput) {
  return String(input.body.sectionKind || "product") === "wear" ? wearPrompt(input) : productPrompt(input);
}
