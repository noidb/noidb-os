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
assert.match(prompt({ hasLookReference: true }), /match the reference model’s hair color and distinctive hairstyle/);
assert.match(prompt({ lookFromReference: true, look: { hair: "black", hairstyle: "side-parted bun", face: "defined lips" } }), /black; side-parted bun/);
assert.match(prompt({ hasFaceReference: true }), /SECOND input image, a new model/);
assert.match(prompt({ poseVary: true }), /Change the head angle, gaze and hand position only slightly/);
assert.match(prompt({}, "측면", true), /Follow the head direction/);
assert.doesNotMatch(prompt({ sectionKind: "product" }), /MODEL REPLACEMENT|PRODUCT SCALE AND FIT LOCK/);
assert.match(prompt({ color: "gold" }), /only the metal parts of the product/);

const productPrompt = prompt({ sectionKind: "product" });
assert.match(productPrompt, /Restore existing natural sparkle/);
assert.match(productPrompt, /physically plausible optical glints/);
assert.match(productPrompt, /Remove dust, fingerprints, smudges/);
assert.match(productPrompt, /one restrained white or ivory accent/);
assert.match(productPrompt, /Never use bouquets/);
assert.match(productPrompt, /contact shadows.*even when absent/);
assert.match(prompt({ sectionKind: "product", slotRole: "thumbnail", hasStyleReference: true }), /THUMBNAIL: pure neutral white seamless background/);
assert.doesNotMatch(prompt({ sectionKind: "product", slotRole: "thumbnail" }), /one restrained white or ivory accent/);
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
assert.match(route, /faceReusable = !check\.gender && !appearanceWarnings\.length/);
assert.match(route, /approved = warnings\.length === 0/);

// API route integration: substitute server-only imports and intercept every request locally.
const promptUrl = new URL("../lib/image-generator/edit-prompts.ts", import.meta.url).href;
const reviewUrl = new URL("../lib/image-generator/wear-appearance.ts", import.meta.url).href;
const testRoute = route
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
  async function simulate({ appearance, failReview = false, noFace = false, poseVary = false, sectionKind = "wear", anchor = false, anchorFace = true, setLook = "same", slotRole = "", skinTone = "natural" }) {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push(url);
      if (url.endsWith("/images/edits")) {
        assert.equal(options.body.get("model"), "gpt-image-2");
        if (anchor && sectionKind === "wear") {
          assert.match(options.body.get("prompt"), /fair neutral/);
          if (noFace) { assert.match(options.body.get("prompt"), /never add a face/); assert.match(options.body.get("prompt"), /side-parted bun/); assert.equal(options.body.getAll("image[]").length, 1); }
          if (!anchorFace && !noFace) assert.match(options.body.get("prompt"), /Replace the visible face/);
        }
        return Response.json({ data: [{ b64_json: "AQID" }] });
      }
      if (url.endsWith("/responses")) {
        const payload = JSON.parse(options.body);
        const instruction = payload.input[0].content[0].text;
        if (instruction.startsWith("Look at this photo.")) {
          return Response.json({ output: [{ content: [{ text: `FACE: ${noFace ? "no" : "yes"}\nHAIR: ${noFace ? "none" : "dark"}\nBODY: upper\nGENDER: female\nTATTOO: no\nFacing left.\nHAIRSHAPE: pinned` }] }] });
        }
        if (instruction.startsWith("Describe the model in this photo")) {
          return Response.json({ output: [{ content: [{ text: `CLOTHING_COLOR: white\nGARMENT: white knit\nHAIR: chestnut\nBACKGROUND: pale white studio\nHAIRSTYLE: side-parted bun\nFACE: ${anchorFace ? "oval face" : ""}\nSKIN: fair neutral\nFACE_VISIBLE: ${anchorFace ? "yes" : "no"}` }] }] });
        }
        if (instruction.startsWith("Image 1 is the ORIGINAL")) {
          if (failReview) return new Response(null, { status: 502 });
          if (sectionKind === "wear") {
            assert.match(instruction, anchor ? /Answer exactly nine lines/ : /Answer exactly eight lines/);
            assert.match(instruction, /SKIN_TONE/);
            if (anchor) assert.match(instruction, /SET_LOOK/);
            assert.match(instruction, /FACE_APPEARANCE/);
            assert.match(instruction, /HAIR_APPEARANCE/);
          }
          return Response.json({ output: [{ content: [{ text: "WATERMARK: no\nPRODUCT: same\nPOSE: same\nGENDER: same\nTATTOO: no\n" + (appearance || "") + (anchor ? "\nSET_LOOK: " + setLook + "\nBACKGROUND: same" : "") + (sectionKind === "wear" ? "\nSKIN_TONE: " + skinTone : "") }] }] });
        }
      }
      throw new Error("Unexpected external request: " + url);
    };
    const response = await POST({ json: async () => ({ kind: "quick-detail", sectionKind, category: "귀걸이", poseVary, slotRole, hasLookReference: anchor && sectionKind === "wear", hasStyleReference: anchor && sectionKind === "product", references: [{ dataUrl: "data:image/jpeg;base64,AQID", role: sectionKind }, ...(anchor ? [{dataUrl:"data:image/jpeg;base64,AQIE",role: sectionKind === "wear" ? "approved-look" : "style-reference"}] : [])] }) });
    assert.equal(response.status, 200, JSON.stringify(response.payload));
    assert.equal(calls.filter(url => url.endsWith("/images/edits")).length, 1);
    assert.equal(calls.length, sectionKind === "wear" ? (anchor ? 4 : 3) : 2);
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
  const yellow = await simulate({ appearance: matcher, skinTone: "yellow" });
  assert.equal(yellow.approved, false);
  assert.equal(yellow.faceReusable, false);
  assert.ok(yellow.warnings.some(w => w.includes("노란색")));
  const bleached = await simulate({ appearance: matcher, skinTone: "overprocessed" });
  assert.equal(bleached.approved, false);
  assert.equal(bleached.faceReusable, false);
  assert.ok(bleached.warnings.some(w => w.includes("지나치게 하얗거나")));
} finally {
  globalThis.fetch = originalFetch;
  if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousKey;
}
console.log("상품 보정·촬영 세트·착용컷 회귀 테스트 및 모의 API 14개 시나리오 통과 (실제 API 호출 없음)");
