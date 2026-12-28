import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes, createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const sharp = require("sharp");
import { smartSelectRegion, maskBounds } from "../lib/image-generator/smart-mask.ts";

const helperPath=new URL("../lib/image-generator/product-protection.ts",import.meta.url);
const helper=fs.readFileSync(helperPath,"utf8").replace('"./smart-mask"',JSON.stringify(new URL("../lib/image-generator/smart-mask.ts",import.meta.url).href)).replace('from "sharp"', "from "+JSON.stringify(pathToFileURL(require.resolve("sharp")).href));
const {makeProductProtection,compositeProtectedProduct,retouchProtected,parseProtectionBoxes}=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(helper)).toString("base64"));
const side=256;
const src=Buffer.alloc(side*side*4),hint=new Uint8Array(side*side),manual=Buffer.alloc(side*side*4);
let expected=0;
for(let y=0;y<side;y++)for(let x=0;x<side;x++){
 const i=y*side+x,d=Math.hypot(x-110,y-150),ring=(d>13&&d<27)||(x>=105&&x<=115&&y>=113&&y<=126);
 const bg=[223,182,165],metal=[152,91,46];
 const c=ring?metal:bg;src[i*4]=c[0];src[i*4+1]=c[1];src[i*4+2]=c[2];src[i*4+3]=255;
 if(x>75&&x<145&&y>104&&y<184)hint[i]=255;
 if(ring){manual[i*4]=255;manual[i*4+3]=255;expected++;}
}
const result=smartSelectRegion(src,side,side,hint);
assert.ok(result);
const truth=manual.filter((_,i)=>i%4===3);
let union=0,intersection=0;
for(let i=0;i<truth.length;i++){if(truth[i]||result.alpha[i])union++;if(truth[i]&&result.alpha[i])intersection++;}
console.log("synthetic hoop mask overlap",intersection/union,"confidence",result.confidence);
assert.ok(intersection/union>.90);
assert.equal(result.alpha[150*side+110],0,"open hoop center remains unprotected");
assert.equal(result.alpha[150*side+132],255);
// Closed rough lasso, not a filled rectangle, must still find the metal and leave the hole.
const lasso=new Uint8Array(side*side);
for(let y=0;y<side;y++)for(let x=0;x<side;x++){
  const d=Math.hypot(x-110,(y-145)*.86);
  if(d>31&&d<35)lasso[y*side+x]=255;
}
const loop=smartSelectRegion(src,side,side,lasso);
assert.ok(loop);
assert.equal(loop.alpha[150*side+110],0);
assert.equal(loop.alpha[150*side+132],255);

assert.equal(smartSelectRegion(src,side,side,new Uint8Array(side*side)),null);
assert.equal(parseProtectionBoxes('{"confidence":"low","boxes":[[0,0,100,100]]}'),null);
assert.deepEqual(parseProtectionBoxes('{"confidence":"high","boxes":[[10,20,100,120]]}'),[[10,20,100,120]]);
assert.equal(parseProtectionBoxes('{"confidence":"high","boxes":[[-1,0,100,100]]}'),null);
const png=await sharp(src,{raw:{width:side,height:side,channels:4}}).png().toBuffer();
const mask=await sharp(manual,{raw:{width:side,height:side,channels:4}}).png().toBuffer();
const photo=await makeProductProtection("data:image/png;base64,"+png.toString("base64"),"data:image/png;base64,"+mask.toString("base64"),"earrings","not-called");
assert.equal(photo.method,"manual");
assert.equal(photo.alpha.length,side*side);
assert.equal(photo.alpha[150*side+110],0);
assert.equal(photo.alpha[150*side+132],255);
const api=await sharp(photo.apiMask).ensureAlpha().raw().toBuffer();
assert.equal(api[(150*side+132)*4+3],255);
assert.equal(api[(150*side+110)*4+3],0);
const generated=await sharp({create:{width:side,height:side,channels:3,background:"#e9eef4"}}).jpeg().toBuffer();
const jpg=await compositeProtectedProduct(photo,generated,side);
const after=await sharp(jpg).raw().toBuffer();
assert.ok(Math.abs(after[(150*side+132)*3]-152)<5,"protected source stays at original position");
assert.ok(Math.abs(after[(150*side+110)*3]-233)<5,"hole uses new background");
assert.ok(Math.abs(after[(0)*3]-233)<5,"unprotected scene uses generated photo");
await assert.rejects(()=>compositeProtectedProduct(photo,generated,512),/크기/);
const yellowBackdrop=await sharp({create:{width:side,height:side,channels:3,background:"#f6e4b9"}}).jpeg().toBuffer();
const corrected=await compositeProtectedProduct(photo,yellowBackdrop,side,"ivory");
const correctedRgb=await sharp(corrected).raw().toBuffer();
assert.ok(Math.abs(correctedRgb[0]-correctedRgb[2])<=4,"strong yellow backdrop is neutralized");
assert.ok(Math.abs(correctedRgb[(150*side+132)*3]-152)<5,"product gold remains original");
assert.ok(Math.abs(correctedRgb[(150*side+132)*3+2]-46)<5,"gold hue is not neutralized");
const originalFetch=globalThis.fetch;
let verification="MASK: exact", verifyCalls=0;
try {
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    const body=JSON.parse(options.body),content=body.input[0].content;
    assert.match(content[0].text,/Validate the candidate protection mask/);
    assert.equal(content.filter(x=>x.type==="input_image").length,2);
    verifyCalls++;
    return Response.json({output:[{content:[{text:verification}]}]});
  };
  const box=[75/256*1000,104/256*1000,145/256*1000,184/256*1000];
  const url="data:image/png;base64,"+png.toString("base64");
  const auto=await makeProductProtection(url,undefined,"earrings","not-called",box);
  assert.equal(auto?.method,"automatic");
  assert.equal(auto?.alpha[150*side+110],0);
  assert.equal(verifyCalls,1);
  verification="MASK: reject";
  assert.equal(await makeProductProtection(url,undefined,"earrings","not-called",box),null);
  verification="uncertain";
  assert.equal(await makeProductProtection(url,undefined,"earrings","not-called",box),null);
  const blank=await sharp({create:{width:side,height:side,channels:3,background:"#eeeeee"}}).png().toBuffer();
  assert.equal(await makeProductProtection("data:image/png;base64,"+blank.toString("base64"),undefined,"earrings","not-called",[250,250,500,500]),null);
  assert.equal(verifyCalls,3);
} finally {globalThis.fetch=originalFetch;}
const rect=await sharp({create:{width:160,height:320,channels:3,background:"#aa8866"}}).png().toBuffer();
const rectMask=Buffer.alloc(160*320*4);
for(let y=100;y<120;y++)for(let x=75;x<85;x++)rectMask[(y*160+x)*4+3]=255;
const rectPng=await sharp(rectMask,{raw:{width:160,height:320,channels:4}}).png().toBuffer();
const rectPhoto=await makeProductProtection("data:image/png;base64,"+rect.toString("base64"),"data:image/png;base64,"+rectPng.toString("base64"),"earrings","not-called");
assert.equal(rectPhoto.side,320);
assert.equal(rectPhoto.alpha[110*320+160],255,"portrait centered without stretching");
assert.equal(rectPhoto.alpha[110*320+80],0,"no product in square padding");
console.log("상품 보호: 자동 윤곽·고리 안쪽 홀·수동 마스크·원본 합성·불확실 시 중단 테스트 통과 (유료 API 0회)");
