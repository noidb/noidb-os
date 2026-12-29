import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { buildEditPrompt } from "../lib/image-generator/edit-prompts.ts";
import { parseWearAppearanceReview, wearAppearanceWarnings } from "../lib/image-generator/wear-appearance.ts";
import { orderShotSet, resolveShotRole } from "../lib/image-generator/shot-set.ts";

const prompt = (body = {}, modelNote = "", poseRequested = false) =>
  buildEditPrompt({ body: { sectionKind: "wear", category: "귀걸이", ...body }, recolorTarget: "earrings", modelNote, poseRequested });

const original = prompt({ originalHair: "dark", originalHairShape: "pinned" });
assert.match(original, /MODEL REPLACEMENT — REQUIRED/);
assert.match(original, /VISIBLE ANATOMY LOCK/);
assert.match(prompt({faceVisibleRead:false,category:"목걸이"}), /zero hands or fingers/);
assert.match(prompt({category:"목걸이"}), /never shorten, tighten, flatten or raise the chain/);
assert.match(prompt({category:"목걸이",sectionKind:"product"}), /never merge, join, split, cross, reroute/);
assert.match(original, /Korean woman in her early 20s/);
assert.match(original, /naturally fair, bright neutral skin/);
assert.match(original, /not yellow, orange, peach/);
assert.match(original, /Do not bleach the skin to pure white/);
assert.match(original, /realistic pores, fine skin texture/);
assert.match(prompt({ faceVisibleRead: false }), /including ears, neck and hands/);
assert.match(prompt({ hasLookReference: true, look: { skin: "warm beige" } }), /correcting any unwanted warm color cast consistently/);
assert.match(prompt({ modelGender: "male" }), /young Korean man in his 20s/);
assert.match(original, /redesign the visible eye and eyebrow shapes, nose profile, lips, cheek and jaw/);
assert.match(original, /visibly different natural brown tone/);
assert.match(original, /different tied or swept-back arrangement/);
assert.match(original, /PRODUCT SCALE AND FIT LOCK/);
assert.match(original, /Preserve the product's exact apparent size/);
assert.doesNotMatch(original, /preserving hair length, shape/);
assert.match(prompt({ originalHairShape: "straight" }), /different soft, natural wavy style/);
assert.match(prompt({ originalHairShape: "wavy" }), /different smooth straight style/);
assert.match(prompt({ modelGender: "male", originalHairShape: "short" }), /different natural cut/);
assert.match(prompt({ faceVisibleRead: false }), /never add a face/);
assert.match(prompt({ category: "헤어핀" }), /Keep only the hair shape and strands necessary to hold the product/);
assert.match(prompt({ category: "모자" }), /preserve its exact contact points/);
assert.match(prompt({ hasLookReference: true }), /match the reference model’s hair color and hairstyle/);
assert.match(prompt({ lookFromReference: true, look: { hair: "black", hairstyle: "side-parted bun", face: "defined lips" } }), /black; side-parted bun/);
assert.match(prompt({ hasFaceReference: true }), /SECOND input image, a new model/);
assert.match(prompt({ poseVary: true }), /POSE VARIATION — REQUIRED: do not copy the original pose\. Change the finger shapes, arm angle, gaze/);
assert.match(prompt({}, "측면", true), /Follow the head direction/);
assert.doesNotMatch(prompt({ sectionKind: "product" }), /MODEL REPLACEMENT|PRODUCT SCALE AND FIT LOCK/);
assert.match(prompt({ color: "gold" }), /only the metal parts of the product/);

const productPrompt = prompt({ sectionKind: "product" });
assert.match(productPrompt, /Restore existing natural sparkle/);
assert.match(productPrompt, /physically plausible optical glints/);
assert.match(productPrompt, /Remove dust, fingerprints, smudges/);
assert.match(productPrompt, /SCENE DESIGN — THIS PHOTO ONLY/);
assert.doesNotMatch(productPrompt, /seamless background|backdrop \(#FFFFFF\)/);
// 사진마다 다른 연출. 옵션 대표 썸네일은 흰 배경 그대로, '기준'을 누르면 기준 사진을 따른다.
const scenes = new Set([0,1,2,3,4,5,6].map(sceneIndex => prompt({ sectionKind: "product", sceneIndex }).match(/SCENE DESIGN[^\n]*/)[0]));
assert.equal(scenes.size, 7);
for (const scene of scenes) assert.doesNotMatch(scene, /satin|silk|fabric|cloth|linen/i);
assert.doesNotMatch(prompt({ sectionKind: "product", slotRole: "thumbnail", sceneIndex: 2 }), /SCENE DESIGN/);
assert.match(prompt({ sectionKind: "product", slotRole: "thumbnail" }), /pure neutral white seamless background/);
assert.doesNotMatch(prompt({ sectionKind: "product", hasStyleReference: true }), /SCENE DESIGN/);
assert.match(productPrompt, /Never use bouquets/);
assert.match(productPrompt, /contact shadows.*even when absent/);
assert.match(prompt({ sectionKind: "product", slotRole: "thumbnail", hasStyleReference: true }), /THUMBNAIL: pure neutral white seamless background/);
assert.match(prompt({ sectionKind: "product", slotRole: "detail" }), /same magnification/);
assert.match(prompt({ sectionKind: "product", hasStyleReference: true }), /SAME PRODUCT PHOTO SET/);
assert.match(prompt({ hasLookReference: true, look: {skin: "fair neutral skin"} }), /fair neutral skin/);
assert.match(prompt({ hasLookReference: true, lookReferenceFaceVisible: false }), /Replace the visible face/);
assert.match(prompt({ sectionKind: "wear" }), /physically plausible optical glints/);
assert.equal(resolveShotRole("opt:BK", ""), "thumbnail");
assert.equal(resolveShotRole("custom:1", "detail"), "detail");
const shots = [{id:"crop",kind:"wear"},{id:"thumb",kind:"product"},{id:"main",kind:"wear"},{id:"all",kind:"product"},{id:"detail",kind:"product"}];
assert.deepEqual(orderShotSet(shots, id => id === "main" ? "mainWear" : id, id => id === "thumb" ? "thumbnail" : id).map(s => s.id), ["all","main","crop","detail","thumb"]);
const both = parseWearAppearanceReview("FACE_APPEARANCE: changed\nHAIR_APPEARANCE: changed");
assert.deepEqual(wearAppearanceWarnings(both, true), []);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: unchanged\nHAIR_APPEARANCE: unchanged"), true).length, 2);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: changed\nHAIR_APPEARANCE: unchanged"), true).length, 1);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: changed"), true).length, 1);
assert.equal(wearAppearanceWarnings(undefined).length, 1);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: not_visible")).length, 0);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: not_visible"), true).length, 1);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: changed\nHAIR_APPEARANCE: constrained"), true, true).length, 0);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: changed\nHAIR_APPEARANCE: constrained"), true, false).length, 1);
assert.equal(wearAppearanceWarnings(parseWearAppearanceReview("FACE_APPEARANCE: invalid\nHAIR_APPEARANCE: changed"), true).length, 1);
const route = fs.readFileSync(new URL("../app/api/image-generator/generate/route.ts", import.meta.url), "utf8");
assert.match(route, /MAX_EXTRA_EDITS = 0/);
assert.match(route, /wearAppearanceWarnings\(check\.appearance/);
assert.match(route, /warnings = \[\.\.\.checkWarnings\(check\), \.\.\.appearanceWarnings/);
assert.match(route, /faceReusable = !protectionFailed && !productOnlyInWearSlot && !check\.anatomy && !check\.gender && !appearanceWarnings\.length/);
assert.match(route, /approved = warnings\.length === 0/);

// API route integration: substitute server-only imports and intercept every request locally.
const promptUrl = new URL("../lib/image-generator/edit-prompts.ts", import.meta.url).href;
const reviewUrl = new URL("../lib/image-generator/wear-appearance.ts", import.meta.url).href;
const testRoute = route
  .replace('import { makeProductProtection, compositeProtectedProduct, type ProtectedPhoto } from "@/lib/image-generator/product-protection";', "const makeProductProtection = (...args) => globalThis.__mockProtection(...args); const compositeProtectedProduct = (...args) => globalThis.__mockComposite(...args);")
  .replace('import sharp from "sharp";', "const sharp = () => ({ rotate() { return this; }, extract() { return this; }, resize() { return this; }, jpeg() { return this; }, async toBuffer() { return Buffer.from([1,2,3]); }, async metadata() { return { width: 1000, height: 1000 }; } });")
  .replace('import { NextRequest, NextResponse } from "next/server";', "const NextResponse = { json: (payload, options) => ({ payload, status: options?.status || 200 }) };")
  .replace('import { categoryProfile } from "@/lib/image-generator/category-profiles";', "const categoryProfile = () => { throw new Error('unexpected categoryProfile call'); };")
  .replace('import { recolorPearls, type NormCircle } from "@/lib/image-generator/pearl-recolor";', "const recolorPearls = () => { throw new Error('unexpected recolorPearls call'); };")
  .replace('"@/lib/image-generator/edit-prompts"', JSON.stringify(promptUrl))
  .replace('"@/lib/image-generator/wear-appearance"', JSON.stringify(reviewUrl));
const { POST } = await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(testRoute)).toString("base64"));
const originalFetch = globalThis.fetch;
const previousKey = process.env.OPENAI_API_KEY;
process.env.OPENAI_API_KEY = "local-test-only";
try {
  async function simulate({ appearance, failReview = false, noFace = false, poseVary = false, sectionKind = "wear", anchor = false, anchorFace = true, setLook = "same", slotRole = "", skinTone = "natural", finish = "ok", scene = "new", props = "ok", placement = "same", geometry = "same", poseStatus = "same", human = "yes", saveMode = false, productBox = "none", maskFailure = false, compositeFailure = false, manual = false, color = "original", anatomy = "same", backdropTone = "ok", style = "clean", styleReadFailure = false }) {
    const calls = [];
    let maskCalls = 0, compositeCalls = 0;
    globalThis.__mockProtection = async (_source, mask) => { maskCalls++; assert.equal(Boolean(mask), manual); return maskFailure ? null : { source: Buffer.from([1,2,3]), apiMask: Buffer.from([4,5,6]), alpha: Buffer.from([255]), side: 1, method: manual ? "manual" : "automatic" }; };
    globalThis.__mockComposite = async (_photo,_generated,_side,tone) => { assert.equal(tone, sectionKind === "wear" && human !== "no" ? undefined : slotRole === "thumbnail" ? "clean" : style); compositeCalls++; if (compositeFailure) throw new Error("mock composite failure"); return Buffer.from([9,8,7]); };
    const shouldProtect = manual && color === "original" && !(sectionKind === "wear" && human !== "no" && poseVary);
    globalThis.fetch = async (url, options) => {
      calls.push(url);
      if (url.endsWith("/images/edits")) {
        assert.equal(options.body.get("model"), "gpt-image-2");
        if(anchor && sectionKind === "product"){assert.equal(options.body.getAll("image[]").length,1,"ordinary product edit must not receive another product photo"); if(!styleReadFailure)assert.match(options.body.get("prompt"),/TEXT ONLY/); assert.doesNotMatch(options.body.get("prompt"),/the SECOND input image is a finished photo/);}
        if (human === "no") { assert.match(options.body.get("prompt"), /PRODUCT FIDELITY/); assert.doesNotMatch(options.body.get("prompt"), /MODEL REPLACEMENT/); assert.equal(options.body.getAll("image[]").length, 1); }
        if (anchor && sectionKind === "wear" && human !== "no") {
          assert.match(options.body.get("prompt"), /fair neutral/);
          if (noFace) { assert.match(options.body.get("prompt"), /never add a face/); assert.match(options.body.get("prompt"), /side-parted bun/); assert.equal(options.body.getAll("image[]").length, 2); assert.match(options.body.get("prompt"), /ONLY a clothing, hair and backdrop reference/); }
          if (!anchorFace && !noFace) assert.match(options.body.get("prompt"), /Replace the visible face/);
        }
        if (shouldProtect) { assert.ok(options.body.get("mask")); assert.match(options.body.get("prompt"), /PRODUCT PROTECTION MASK/); assert.doesNotMatch(options.body.get("prompt"), /is an enlarged crop/); assert.equal(options.body.getAll("image[]")[0].type,"image/png"); }
        else { assert.equal(options.body.get("mask"), null); assert.doesNotMatch(options.body.get("prompt"), /PRODUCT PROTECTION MASK/); }
        if (!shouldProtect && productBox !== "none" && human !== "no") {
          if (saveMode || productBox === "0,0,900,900") assert.doesNotMatch(options.body.get("prompt"), /is an enlarged crop/);
          else { assert.match(options.body.get("prompt"), /INPUT IMAGE 2 is an enlarged crop/); assert.equal(options.body.getAll("image[]").length, 2); }
        }
        return Response.json({ data: [{ b64_json: "AQID" }] });
      }
      if (url.endsWith("/responses")) {
        const payload = JSON.parse(options.body);
        const instruction = payload.input[0].content[0].text;
        if (instruction.startsWith("Describe only the non-product studio styling")) { if(styleReadFailure)return new Response(null,{status:502}); return Response.json({output:[{content:[{text:"SURFACE: stone\nACCENT: ceramic\nLIGHT: left\nSHADOW: soft"}]}]}); }
        if (instruction.startsWith("Look at this photo.")) {
          return Response.json({ output: [{ content: [{ text: `FACE: ${noFace ? "no" : "yes"}\nHAIR: ${noFace ? "none" : "dark"}\nBODY: upper\nGENDER: female\nTATTOO: no\nFacing left.\nHAIRSHAPE: pinned\nHUMAN_VISIBLE: ${human}\nPRODUCT_BOX: ${productBox}` }] }] });
        }
        if (instruction.startsWith("Describe the model in this photo")) {
          return Response.json({ output: [{ content: [{ text: `CLOTHING_COLOR: white\nGARMENT: white knit\nHAIR: chestnut\nBACKGROUND: pale white studio\nHAIRSTYLE: side-parted bun\nFACE: ${anchorFace ? "oval face" : ""}\nSKIN: fair neutral\nFACE_VISIBLE: ${anchorFace ? "yes" : "no"}` }] }] });
        }
        if (instruction.startsWith("Image 1 is the ORIGINAL")) {
          if (failReview) return new Response(null, { status: 502 });
          if (sectionKind === "wear" && human !== "no") {
            assert.match(instruction, anchor ? /Answer exactly 14 lines/ : /Answer exactly 13 lines/);
            assert.match(instruction, /SKIN_TONE/);
            assert.match(instruction, /ANATOMY: added/);
            if (anchor) assert.match(instruction, /SET_LOOK/);
            assert.match(instruction, /FACE_APPEARANCE/);
            assert.match(instruction, /HAIR_APPEARANCE/);
          }
          assert.match(instruction, /FINISH:/);
          assert.match(instruction, /BACKDROP_TONE:/);
          assert.match(instruction, /if gold and silver options become connected/);
          assert.match(instruction, /PROPS: retained/);
          assert.equal(payload.input[0].content[1].detail, "high");
          return Response.json({ output: [{ content: [{ text: `WATERMARK: no\nPRODUCT: ${geometry}\nPOSE: ${poseStatus}\nGENDER: same\nTATTOO: no\n` + (appearance || "") + (anchor ? "\nSET_LOOK: " + setLook + "\nBACKGROUND: same" : "") + (sectionKind === "wear" ? "\nSKIN_TONE: " + skinTone : "") + "\nFINISH: " + finish + "\nSCENE: " + scene + "\nPROPS: " + props + "\nPLACEMENT: " + placement + "\nANATOMY: " + anatomy + "\nBACKDROP_TONE: " + backdropTone }] }] });
        }
      }
      throw new Error("Unexpected external request: " + url);
    };
    const response = await POST({ json: async () => ({ kind: "quick-detail", sectionKind, style, category: "귀걸이", poseVary, slotRole, saveMode, color, ...(manual ? {productProtectionMask:"data:image/png;base64,AQID"} : {}), hasLookReference: anchor && sectionKind === "wear", hasStyleReference: anchor && sectionKind === "product", references: [{ dataUrl: "data:image/jpeg;base64,AQID", role: sectionKind }, ...(anchor ? [{dataUrl:"data:image/jpeg;base64,AQIE",role: sectionKind === "wear" ? "approved-look" : "style-reference"}] : [])] }) });
    if (maskFailure && shouldProtect) { assert.equal(response.status,422); assert.equal(response.payload.needsProtectionMask,true); assert.equal(calls.filter(url=>url.endsWith("/images/edits")).length,0); return response.payload; }
    assert.equal(response.status, 200, JSON.stringify(response.payload));
    assert.equal(maskCalls, shouldProtect ? 1 : 0);
    assert.equal(compositeCalls, shouldProtect ? 1 : 0);
    assert.equal(response.payload.productProtected, shouldProtect && !compositeFailure);
    assert.equal(calls.filter(url => url.endsWith("/images/edits")).length, 1);
    assert.equal(calls.length, sectionKind === "wear" ? (anchor ? 4 : 3) : (anchor ? 3 : 2));
    return response.payload;
  }
  const same = await simulate({ appearance: "FACE_APPEARANCE: unchanged\nHAIR_APPEARANCE: unchanged" });
  assert.equal(same.approved, false);
  assert.equal(same.faceReusable, false);
  assert.equal(same.warnings.length, 2);
  const changed = await simulate({ appearance: "FACE_APPEARANCE: changed\nHAIR_APPEARANCE: changed" });
  assert.equal(changed.approved, true);
  assert.equal(changed.faceReusable, true);
  const failed = await simulate({ failReview: true });
  assert.equal(failed.approved, false);
  assert.equal(failed.faceReusable, false);
  const cropped = await simulate({ noFace: true, appearance: "FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: not_visible" });
  assert.equal(cropped.approved, true);
  const pose = await simulate({ poseVary: true, appearance: "FACE_APPEARANCE: unchanged\nHAIR_APPEARANCE: changed" });
  assert.equal(pose.approved, false);
  const product = await simulate({ sectionKind: "product" });
  assert.equal(product.approved, true);
  const matcher = "FACE_APPEARANCE: changed\nHAIR_APPEARANCE: changed";
  assert.equal((await simulate({ appearance: matcher, anchor: true })).approved, true);
  const mismatch = await simulate({ appearance: matcher, anchor: true, setLook: "different" });
  assert.equal(mismatch.approved, false);
  assert.equal(mismatch.faceReusable, false);
  const partial = await simulate({ appearance: "FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: not_visible", anchor: true, noFace: true });
  assert.equal(partial.approved, true);
  assert.equal((await simulate({ appearance: matcher, anchor: true, anchorFace: false })).lookReferenceFaceVisible, false);
  assert.equal((await simulate({ sectionKind: "product", anchor: true })).approved, true);
  assert.equal((await simulate({ sectionKind: "product", anchor: true, slotRole: "thumbnail" })).approved, true);
  assert.equal((await simulate({ sectionKind:"product", anchor:true, styleReadFailure:true })).approved,true);
  assert.equal((await simulate({sectionKind:"product",style:"ivory",backdropTone:"wrong"})).approved,false);
  assert.equal((await simulate({sectionKind:"product",style:"clean",backdropTone:"unknown"})).approved,false);
  assert.equal((await simulate({appearance:matcher,style:"ivory",backdropTone:"wrong"})).approved,false);
  assert.match(prompt({sectionKind:"product",style:"ivory",styleTextOnly:true,studioStyleText:"surface material: satin"}),/Absolutely no visible yellow/);
  const badFinish = await simulate({ sectionKind: "product", finish: "insufficient" });
  assert.equal(badFinish.approved, false);
  assert.ok(badFinish.warnings.some(w => w.includes("광택")));
  const badScene = await simulate({ sectionKind: "product", slotRole: "detail", scene: "unchanged" });
  assert.equal(badScene.approved, false);
  assert.ok(badScene.warnings.some(w => w.includes("배경 연출")));
  assert.equal((await simulate({ sectionKind: "product", slotRole: "thumbnail", scene: "unchanged" })).approved, true);
  const unchangedProps = await simulate({ sectionKind: "product", slotRole: "detail", scene: "new", props: "retained" });
  assert.equal(unchangedProps.approved, false);
  assert.ok(unchangedProps.warnings.some(w => w.includes("촬영 소품")));
  assert.equal((await simulate({ sectionKind: "product", slotRole: "thumbnail", props: "retained" })).approved, false);
  assert.equal((await simulate({ appearance: matcher, props: "retained" })).approved, false);
  assert.match(productPrompt, /Remove every non-product logo, colored text/);
  assert.match(productPrompt, /even when white or clear or physically supporting the product/);
  assert.match(productPrompt, /Do not just change the old object/);
  const earScale = await simulate({ noFace: true, appearance: "FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: changed", placement: "scaled" });
  assert.equal(earScale.approved, false);
  assert.ok(earScale.warnings.some(w => w.includes("화면상 크기")));
  const earShift = await simulate({ noFace: true, appearance: "FACE_APPEARANCE: not_visible\nHAIR_APPEARANCE: changed", placement: "shifted" });
  assert.equal(earShift.approved, false);
  assert.ok(earShift.warnings.some(w => w.includes("화면상 위치")));
  assert.match(prompt({ faceVisibleRead: false }), /not a retouch or zoom of the original/);
  assert.match(prompt({ faceVisibleRead: false }), /exact absolute position AND width\/height/);
  // '포즈 약간 바꾸기'는 기준 사진이 있거나 얼굴이 안 보여도 착용컷에 들어가고, 제품컷에는 들어가지 않는다.
  for (const extra of [{}, {faceVisibleRead:false}, {hasLookReference:true}, {anchorUsed:true}, {hasFaceReference:true}]) {
    assert.match(prompt({ ...extra, poseVary: true }), /POSE VARIATION — REQUIRED/);
    assert.doesNotMatch(prompt(extra), /POSE VARIATION/);
    assert.doesNotMatch(prompt({ ...extra, poseVary: true }), /Pose, gaze, (face size and )?crop/);
  }
  assert.doesNotMatch(prompt({ faceVisibleRead: false, poseVary: true }), /arm angle, gaze, head tilt/);
  assert.doesNotMatch(prompt({ sectionKind: "product", poseVary: true }), /POSE VARIATION/);
  // '자동' 의상은 흰 옷이 아니라 다른 종류·색의 옷으로 바꾸고, 소매만 보여도 바뀌어야 한다.
  const auto = prompt({ look: { clothing: "pale sage green", garment: "button-up shirt" } });
  // '자동'은 원본 옷 종류·소매 길이 유지, 디자인·색·소재만 변경.
  assert.match(auto, /SAME TYPE of garment/);
  assert.match(auto, /SAME SLEEVE LENGTH/);
  assert.match(auto, /in plain ivory/);
  assert.match(auto, /clean V neckline/);
  assert.match(prompt({ hasLookReference: true }), /REPLACE the FIRST photo/);
  assert.match(prompt(), /V or deeper neckline may show more/);
  assert.match(prompt({ hasLookReference: true, outfitNote: "깊은 브이넥" }), /overrides the reference garment wherever they differ: "깊은 브이넥"/);
  assert.match(prompt({ hasLookReference: true, faceVisibleRead: false }), /ONLY a clothing, hair and backdrop reference/);
  assert.doesNotMatch(prompt({ hasLookReference: true }), /Make a visible styling change/);
  // 견본이 있으면 얼굴 없는 컷(글로만 전달)도 같은 옷 디자인.
  const faceless = prompt({ lookFromReference: true, look: { clothing: "light gray", garment: "fine knit sweater with a V neckline" } });
  assert.match(faceless, /exact same garment as the set reference: light gray fine knit sweater with a V neckline/);
  assert.match(prompt({ hasLookReference: true }), /exact same non-product garment/);
  assert.doesNotMatch(auto, /pale sage green/);
  assert.match(prompt({ look: { clothing: "light beige" } }), /in plain light beige/);
  assert.doesNotMatch(auto, /DIFFERENT TYPE|matte button-up shirt/);
  assert.match(prompt({ outfit: "winter" }), /DIFFERENT TYPE of garment/);
  assert.match(auto, /Even if only a sleeve or cuff is visible/);
  assert.doesNotMatch(auto, /elegant plain white/);
  assert.match(prompt({ outfitNote: "검정 코트" }), /exactly as requested: "검정 코트"/);
  assert.match(prompt(), /CLOTHING STYLE: very simple, elegant quiet-luxury/);
  assert.doesNotMatch(prompt({ look: { garment: "blouse with loose gathered cuffs" } }), /gathered cuffs/);
  // 나시·탑은 '여름'(또는 직접 요청)일 때만.
  for (const extra of [{}, { outfit: "auto" }, { outfit: "winter" }, { hasLookReference: true }]) assert.match(prompt(extra), /SLEEVES REQUIRED/);
  assert.doesNotMatch(prompt({ outfit: "summer" }), /SLEEVES REQUIRED/);
  assert.doesNotMatch(prompt({ outfitNote: "흰 나시" }), /SLEEVES REQUIRED/);
  assert.doesNotMatch(prompt({ look: { garment: "plain sleeveless top" } }), /plain sleeveless top/);
  // 포즈를 바꿀 때는 '상품 좌표 고정' 문장이 함께 가지 않는다(끄면 그대로 고정).
  assert.doesNotMatch(prompt({ poseVary: true }), /Never move, resize|coordinates stay fixed/);
  assert.match(prompt(), /Never move, resize/);
  assert.match(prompt(), /coordinates stay fixed/);
  const editor = fs.readFileSync(new URL("../app/QuickDetailRemake.tsx", import.meta.url), "utf8");
  assert.match(editor, /saved\.source === source && !saved\.used/);
  const rotated = await simulate({ sectionKind: "product", geometry: "changed", poseStatus: "changed" });
  assert.equal(rotated.approved, false);
  const mislabeled = await simulate({ sectionKind: "wear", human: "no", anchor: true });
  assert.equal(mislabeled.approved, true);
  assert.equal(mislabeled.faceReusable, false);
  assert.equal(mislabeled.faceVisible, false);
  assert.equal((await simulate({ sectionKind: "product", failReview: true })).approved, false);
  assert.match(productPrompt, /Never straighten, line up, rotate/);
  // 광택 있는 천은 제품컷·착용컷·썸네일 어디에도 배경·소품으로 권하지 않는다.
  for (const body of [{sectionKind:"product"},{sectionKind:"product",slotRole:"detail"},{sectionKind:"product",slotRole:"thumbnail"},{sectionKind:"product",hasStyleReference:true},{sectionKind:"wear"},{sectionKind:"wear",hasLookReference:true}]) {
    assert.match(prompt(body), /NO GLOSSY FABRIC/);
    assert.match(prompt(body), /clothing must also be matte fabric/);
    assert.doesNotMatch(prompt(body), /silk or linen folds|silk folds|cloth fold/);
  }
  assert.match(prompt({ sectionKind: "product", slotRole: "detail" }), /RESTYLING REQUIRED/);
  assert.match(prompt({ detailCropIndex: 3 }), /INPUT IMAGE 3 is an enlarged crop/);
  assert.equal((await simulate({ appearance: matcher, productBox: "600,400,650,470" })).approved, true);
  assert.equal((await simulate({ appearance: matcher, productBox: "600,400,650,470", saveMode: true })).approved, true);
  assert.equal((await simulate({ appearance: matcher, productBox: "0,0,900,900" })).approved, true);
  assert.equal((await simulate({ sectionKind: "product", maskFailure: true })).productProtected,false, "no saved mask: edit proceeds without automatic protection");
  assert.equal((await simulate({ appearance: matcher, maskFailure: true })).productProtected,false, "no saved mask: wearing edit proceeds");
  assert.equal((await simulate({appearance:matcher,anatomy:"added",poseVary:true})).approved,false);
  assert.equal((await simulate({appearance:matcher,anatomy:"unknown"})).approved,false);
  assert.ok((await simulate({appearance:matcher,anatomy:"added"})).warnings.some(w=>w.includes("손·신체 부위")));
  assert.equal((await simulate({ sectionKind: "product", manual: true, maskFailure: true })).needsProtectionMask,true);
  assert.equal((await simulate({ sectionKind: "product", manual: true })).protectionMethod,"manual");
  assert.equal((await simulate({ appearance: matcher, manual: true })).productProtected,true);
  assert.equal((await simulate({ appearance: matcher, manual: true, productBox: "600,400,650,470" })).productProtected,true);
  assert.equal((await simulate({ sectionKind: "product", manual: true, compositeFailure: true })).approved,false);
  assert.equal((await simulate({ sectionKind: "product", color: "gold" })).productProtected,false);
  const yellow = await simulate({ appearance: matcher, skinTone: "yellow" });
  assert.equal(yellow.approved, false);
  assert.equal(yellow.faceReusable, false);
  assert.ok(yellow.warnings.some(w => w.includes("노란색")));
  const bleached = await simulate({ appearance: matcher, skinTone: "overprocessed" });
  assert.equal(bleached.approved, false);
  assert.equal(bleached.faceReusable, false);
  assert.ok(bleached.warnings.some(w => w.includes("지나치게 하얗거나")));
} finally {
  delete globalThis.__mockProtection; delete globalThis.__mockComposite;
  globalThis.fetch = originalFetch;
  if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousKey;
}
console.log("상품 보정·촬영 세트·착용컷 회귀 테스트 및 모의 API 20개 이상 시나리오 통과 (실제 API 호출 없음)");
