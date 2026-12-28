import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const { withReviewNote, unreviewed } = await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(read("lib/image-generator/review-note.ts"))).toString("base64"));

const section = { id: "a", dataUrl: "original", kind: "product" };
const flagged = withReviewNote(section, "result", false, ["광택", "배경 연출"]);
assert.equal(flagged.dataUrl, "result");
assert.equal(flagged.review, "광택 · 배경 연출");
assert.equal(withReviewNote(flagged, "again", true).review, undefined);
assert.equal(withReviewNote(section, "result", false).review, "제품·배경 점검 불합격");
assert.equal(unreviewed(flagged), undefined);
assert.equal(unreviewed(section), section);

// '확인 필요' 결과를 버리거나 미완료로 남기면 저장·다음 단계가 다시 막힌다.
const editor = read("app/QuickDetailRemake.tsx");
assert.match(editor, /return withReviewNote\(section, data\.imageDataUrl, data\.approved, data\.warnings\);/);
assert.doesNotMatch(editor, /data\.approved === false\)\s*\{[\s\S]{0,400}?return null/);
assert.doesNotMatch(editor, /rejectedResultsRef/);
// 칸의 빨간 표시는 안내용이라 버튼 잠금·저장 조건에 쓰지 않는다.
const page = read("app/page.tsx");
assert.doesNotMatch(page, /disabled=\{[^}]*\.review\b/);
assert.doesNotMatch(page, /if \([^)]*(slot|value)\??\.review\b/);

console.log("'확인 필요' 결과가 저장·다음 단계를 막지 않는 것 확인");
