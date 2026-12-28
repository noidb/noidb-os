import sharp from "sharp";
import { smartSelectRegion, maskBounds } from "./smart-mask";

export type ProductBox = [number, number, number, number];
export type ProtectedPhoto = { source: Buffer; alpha: Buffer; apiMask: Buffer; side: number; method: "manual" | "automatic" };

function readImage(url: string): Buffer {
  const m = url.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
  if (!m || m[1].length > 8_000_000) throw new Error("올바른 보호 영역 이미지가 아닙니다.");
  return Buffer.from(m[1], "base64");
}
function validBox(value: unknown): value is ProductBox {
  if(!Array.isArray(value)||value.length!==4||!value.every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=1000))return false;
  return value[2]-value[0]>=5&&value[3]-value[1]>=5;
}
export function parseProtectionBoxes(text: string): ProductBox[] | null {
  try {
    const o=JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,""));
    if(o?.confidence!=="high"||!Array.isArray(o.boxes)||o.boxes.length<1||o.boxes.length>24||!o.boxes.every(validBox))return null;
    return o.boxes;
  } catch { return null; }
}

async function readBoxes(source: Buffer, target: string, apiKey: string): Promise<ProductBox[] | null> {
  try {
    const response=await fetch("https://api.openai.com/v1/responses",{
      method:"POST", headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json"},
      body:JSON.stringify({model:"gpt-4.1-mini",max_output_tokens:500,input:[{role:"user",content:[
        {type:"input_text",text:`Locate ONLY the actual items for sale of category ${target}. Return JSON only: {"confidence":"high","boxes":[[x1,y1,x2,y2]]}. Use 0–1000 normalized coordinates of the entire square image, tight bounding rectangle for each individual item including all its visible hardware, no skin, hair, cups, props, or shadows. Include all visible option pieces. Do not infer hidden parts. If tiny, complex, uncertain or not reliably locatable, return {"confidence":"low","boxes":[]}. Do not give boxes for non-product objects.`},
        {type:"input_image",image_url:`data:image/png;base64,${source.toString("base64")}`,detail:"high"}
      ]}]}), signal:AbortSignal.timeout(20000)
    });
    if(!response.ok)return null;
    const data=await response.json() as {output?:Array<{content?:Array<{text?:string}>}>};
    return parseProtectionBoxes(data.output?.flatMap(i=>i.content||[]).map(p=>p.text||"").join("\n")||"");
  } catch {return null;}
}

async function prepareSource(url:string) {
  const rotated=await sharp(readImage(url),{limitInputPixels:20_000_000}).rotate().png().toBuffer();
  const {width,height}=await sharp(rotated).metadata();
  if(!width||!height)throw new Error("원본 사진 크기를 읽지 못했습니다.");
  // Preserve original geometry. The longer side determines square padding; no stretch.
  const side=Math.max(256,Math.min(1536,Math.max(width,height)));
  const source=await sharp(rotated).resize(side,side,{fit:"contain",background:"#ffffff",position:"centre"}).removeAlpha().png().toBuffer();
  return {source,side,width,height};
}
function squareBox(box:ProductBox,width:number,height:number):ProductBox {
  const max=Math.max(width,height),dx=(max-width)/2/max*1000,dy=(max-height)/2/max*1000;
  return [dx+box[0]*width/max,dy+box[1]*height/max,dx+box[2]*width/max,dy+box[3]*height/max];
}

/** The mask is product=opaque, everything else=transparent (OpenAI edits transparency). */
export async function makeProductProtection(original:string, manual:string|undefined, target:string, apiKey:string, located?:ProductBox):Promise<ProtectedPhoto|null> {
  const {source,side,width,height}=await prepareSource(original);
  let area:Buffer,method:ProtectedPhoto["method"];
  if(manual) {
    const decoded=readImage(manual);
    const meta=await sharp(decoded,{limitInputPixels:20_000_000}).metadata();
    if(meta.format!=="png"||!meta.hasAlpha||!meta.width||!meta.height||Math.abs((meta.width/meta.height)/(width/height)-1)>.025)return null;
    area=await sharp(decoded).resize(side,side,{fit:"contain",background:{r:0,g:0,b:0,alpha:0},position:"centre",kernel:"nearest"}).ensureAlpha().extractChannel(3).raw().toBuffer();
    method="manual";
  } else {
    const boxes=located&&validBox(located)?[squareBox(located,width,height)]:await readBoxes(source,target,apiKey);
    if(!boxes)return null;
    const rgba=await sharp(source).ensureAlpha().raw().toBuffer();
    area=Buffer.alloc(side*side);
    for(const box of boxes){
      const x0=Math.max(0,Math.floor(box[0]*side/1000)),y0=Math.max(0,Math.floor(box[1]*side/1000));
      const x1=Math.min(side-1,Math.ceil(box[2]*side/1000)),y1=Math.min(side-1,Math.ceil(box[3]*side/1000));
      // Tiny / long extremely thin objects cannot be reliably auto protected at source resolution.
      if(x1-x0<8||y1-y0<8)return null;
      const hint=new Uint8Array(side*side);
      for(let y=y0;y<=y1;y++)hint.fill(255,y*side+x0,y*side+x1+1);
      const candidate=smartSelectRegion(rgba,side,side,hint);
      if(!candidate||candidate.confidence<.78)return null;
      const b=maskBounds(candidate.alpha,side,side);
      if(!b||(b.x1-b.x0+1)<(x1-x0+1)*.65||(b.y1-b.y0+1)<(y1-y0+1)*.65)return null;
      for(let i=0;i<area.length;i++)if(candidate.alpha[i])area[i]=255;
    }
    method="automatic";
  }
  let count=0;for(const a of area)if(a>127)count++;
  if(count<12||count>side*side*.88||!maskBounds(area,side,side))return null;
  const rgb=Buffer.alloc(side*side*4);
  for(let i=0;i<area.length;i++)rgb[i*4+3]=area[i];
  const apiMask=await sharp(rgb,{raw:{width:side,height:side,channels:4}}).png().toBuffer();
  return {source,alpha:area,apiMask,side,method};
}

/** Only alter local luminance of well-inside product pixels, never invent geometry or color. */
export function retouchProtected(rgb:Buffer, alpha:Buffer, w:number,h:number):Buffer {
  const out=Buffer.from(rgb);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const i=y*w+x;
    const neighbors=[i-1,i+1,i-w,i+w];
    if(alpha[i]<250||neighbors.some(n=>alpha[n]<250))continue;
    const at=(p:number)=>.2126*rgb[p*3]+.7152*rgb[p*3+1]+.0722*rgb[p*3+2];
    const center=at(i),mean=neighbors.reduce((a,b)=>a+at(b),0)/4;
    const k=i*3;
    // Equal-channel luminance correction preserves hue; constrain highlights and black inlays.
    const delta=Math.round(Math.max(-7,Math.min(7,(center-mean)*.42)));
    const safe=Math.max(-Math.min(rgb[k],rgb[k+1],rgb[k+2]),Math.min(255-Math.max(rgb[k],rgb[k+1],rgb[k+2]),delta));
    for(let c=0;c<3;c++)out[k+c]=rgb[k+c]+safe;
  }
  return out;
}

/** Final output uses generated pixels outside and original coordinates inside the selected product. */
export async function compositeProtectedProduct(photo:ProtectedPhoto, generated:Buffer, outputSide:number):Promise<Buffer> {
  const meta=await sharp(generated,{limitInputPixels:20_000_000}).metadata();
  if(meta.width!==outputSide||meta.height!==outputSide)throw new Error("AI 결과 크기가 달라 상품 영역을 안전하게 합성하지 못했습니다.");
  const rgb=await sharp(photo.source).resize(outputSide,outputSide,{fit:"fill"}).removeAlpha().raw().toBuffer();
  const alpha=await sharp(photo.alpha,{raw:{width:photo.side,height:photo.side,channels:1}}).resize(outputSide,outputSide,{fit:"fill",kernel:"nearest"}).extractChannel(0).raw().toBuffer();
  const product=retouchProtected(rgb,alpha,outputSide,outputSide);
  const layers=Buffer.alloc(outputSide*outputSide*4);
  for(let i=0;i<alpha.length;i++){
    layers[i*4]=product[i*3];layers[i*4+1]=product[i*3+1];layers[i*4+2]=product[i*3+2];layers[i*4+3]=alpha[i];
  }
  return sharp(generated).composite([{input:layers,raw:{width:outputSide,height:outputSide,channels:4}}]).jpeg({quality:96,chromaSubsampling:"4:4:4"}).toBuffer();
}
