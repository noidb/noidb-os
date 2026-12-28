"use client";
import { useEffect, useRef, useState } from "react";
import { smartSelectRegion } from "./smart-mask";

type Point={x:number;y:number};
export default function ProductProtectionModal({src,initialMask,onClose,onSave,onClear}:{src:string;initialMask?:string;onClose:()=>void;onSave:(mask:string)=>void;onClear?:()=>void}) {
  const base=useRef<HTMLCanvasElement>(null),paint=useRef<HTMLCanvasElement>(null),last=useRef<Point|null>(null);
  const [dims,setDims]=useState<{w:number;h:number}|null>(null);
  const [stage,setStage]=useState<"rough"|"review">("rough");
  const [brush,setBrush]=useState(32),[erase,setErase]=useState(false),[zoom,setZoom]=useState(1);
  const [note,setNote]=useState("상품을 대략 칠하거나 외곽에 동그라미를 그린 다음 자동 윤곽 잡기를 누르세요.");
  const [working,setWorking]=useState(false);
  const imgRef=useRef<HTMLImageElement|null>(null);
  useEffect(()=>{
    let alive=true;const img=new Image();
    img.onload=()=>{if(!alive)return;imgRef.current=img;const s=Math.min(1,1536/Math.max(img.naturalWidth,img.naturalHeight));setDims({w:Math.max(1,Math.round(img.naturalWidth*s)),h:Math.max(1,Math.round(img.naturalHeight*s))});};
    img.onerror=()=>setNote("원본 사진을 불러오지 못했습니다.");img.src=src;return()=>{alive=false;};
  },[src]);
  useEffect(()=>{
    if(!dims||!base.current||!paint.current||!imgRef.current)return;
    base.current.getContext("2d")!.drawImage(imgRef.current,0,0,dims.w,dims.h);
    if(initialMask){
      let alive=true;const img=new Image();img.onload=()=>{if(!alive||!paint.current)return;paint.current.getContext("2d")!.drawImage(img,0,0,dims.w,dims.h);setStage("review");setNote("기존 보호 영역입니다. 빠진 부분은 추가하고 바깥은 지운 뒤 저장하세요.");};img.src=initialMask;return()=>{alive=false;};
    }
  },[dims,initialMask]);
  const pos=(e:React.PointerEvent<HTMLCanvasElement>)=>{const r=e.currentTarget.getBoundingClientRect();return {x:(e.clientX-r.left)/r.width*e.currentTarget.width,y:(e.clientY-r.top)/r.height*e.currentTarget.height};};
  function stroke(a:Point,b:Point){
    const c=paint.current?.getContext("2d");if(!c)return;
    c.globalCompositeOperation=erase?"destination-out":"source-over";c.strokeStyle="#d42c2c";c.fillStyle="#d42c2c";c.lineWidth=brush;c.lineCap="round";c.lineJoin="round";c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();if(a.x===b.x&&a.y===b.y){c.beginPath();c.arc(a.x,a.y,brush/2,0,Math.PI*2);c.fill();}
  }
  function alpha(){if(!dims||!paint.current)return null;const raw=paint.current.getContext("2d")!.getImageData(0,0,dims.w,dims.h).data;return Uint8Array.from({length:dims.w*dims.h},(_,i)=>raw[i*4+3]);}
  function reset(){paint.current?.getContext("2d")?.clearRect(0,0,dims?.w||0,dims?.h||0);setStage("rough");setErase(false);setNote("상품 주변을 다시 대략 칠하세요.");}
  function select(){
    if(!dims||!base.current||!paint.current)return;
    const hint=alpha();if(!hint?.some(x=>x>127)){setNote("상품을 먼저 대략 칠하세요.");return;}
    setWorking(true);
    // Give the UI a chance to show the progress label before local computation.
    setTimeout(()=>{try{
      const rgba=base.current!.getContext("2d")!.getImageData(0,0,dims.w,dims.h).data;
      const result=smartSelectRegion(rgba,dims.w,dims.h,hint);
      if(!result){setNote("자동 윤곽을 찾지 못했습니다. 상품을 조금 더 넓게 또는 여러 번 칠해 다시 시도하세요. 정밀 칠하기도 가능합니다.");return;}
      const ctx=paint.current!.getContext("2d")!,out=ctx.createImageData(dims.w,dims.h);
      for(let i=0;i<result.alpha.length;i++){out.data[i*4]=212;out.data[i*4+1]=44;out.data[i*4+2]=44;out.data[i*4+3]=result.alpha[i];}
      ctx.putImageData(out,0,0);setStage("review");setErase(false);setBrush(10);
      setNote(result.confidence<.78?"윤곽이 불확실합니다. 확대해서 빠진 상품은 추가하고 피부·배경은 지운 뒤 저장하세요.":"빨간 영역이 상품과 정확히 맞는지 확인하세요. 빠진 부분은 추가하고 바깥은 지우세요.");
    }catch{setNote("자동 윤곽을 찾지 못했습니다. 정밀 칠하기로 보완하세요.");}finally{setWorking(false);}},20);
  }
  function save(){
    const a=alpha();if(!a||!a.some(x=>x>127)){setNote("보호할 상품 영역을 먼저 선택하세요.");return;}
    onSave(paint.current!.toDataURL("image/png"));
  }
  return <div role="dialog" aria-modal="true" aria-label="상품 영역 보호" style={{position:"fixed",inset:0,zIndex:2100,background:"rgba(0,0,0,.72)",padding:12,overflow:"auto",display:"flex",alignItems:"flex-start",justifyContent:"center"}}>
    <div style={{background:"#fff",borderRadius:8,padding:12,width:"min(850px,100%)",boxSizing:"border-box"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:8}}><strong>상품 영역 보호</strong><button type="button" className="softBeigeButton" disabled={working} onClick={onClose} style={{borderRadius:8,padding:"8px 16px"}}>닫기</button></div>
      <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:8}}>
        <button type="button" className="softSageButton" disabled={!dims||working} onClick={select} style={{borderRadius:8,padding:"8px 12px"}}>{working?"윤곽 찾는 중…":"자동 윤곽 잡기"}</button>
        <button type="button" className="softApricotButton" disabled={working} onClick={()=>{setStage("review");setBrush(10);setNote("정밀 칠하기: 빨간 부분의 원본 상품을 보호합니다.");}} style={{borderRadius:8,padding:"8px 12px"}}>정밀 칠하기</button>
        <button type="button" className={erase?"softBeigeButton":"softSageButton"} disabled={working} onClick={()=>setErase(!erase)} style={{borderRadius:8,padding:"8px 12px"}}>{erase?"지우기":"추가 칠하기"}</button>
        <button type="button" className="softApricotButton" disabled={working} onClick={reset} style={{borderRadius:8,padding:"8px 12px"}}>처음부터</button>
        <label style={{display:"flex",alignItems:"center",gap:4,fontSize:12}}>브러시 <input type="range" min={2} max={90} value={brush} onChange={e=>setBrush(Number(e.target.value))}/>{brush}</label>
        <label style={{display:"flex",alignItems:"center",gap:4,fontSize:12}}>확대 <select value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={1}>1배</option><option value={2}>2배</option><option value={3}>3배</option></select></label>
      </div>
      <p role="status" style={{fontSize:13,color:"#4b4744",margin:"6px 0"}}>{note}</p>
      {dims&&<div style={{overflow:"auto",maxHeight:"60vh",borderRadius:8,background:"#eee"}}>
        <div style={{position:"relative",width:`${zoom*100}%`,aspectRatio:`${dims.w}/${dims.h}`}}>
          <canvas ref={base} width={dims.w} height={dims.h} style={{display:"block",width:"100%",height:"100%"}}/>
          <canvas ref={paint} width={dims.w} height={dims.h} style={{position:"absolute",inset:0,width:"100%",height:"100%",opacity:.48,cursor:"crosshair",touchAction:"none"}}
            onPointerDown={e=>{if(working)return;e.currentTarget.setPointerCapture(e.pointerId);const p=pos(e);last.current=p;stroke(p,p);}}
            onPointerMove={e=>{if(working||!last.current)return;const p=pos(e);stroke(last.current,p);last.current=p;}}
            onPointerUp={()=>{last.current=null;}} onPointerCancel={()=>{last.current=null;}}/>
        </div>
      </div>}
      <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",marginTop:8}}>
        <small>윤곽 확인·저장은 무료입니다. 실제 AI 편집은 기존 버튼에서 시작합니다.</small>
        {initialMask && onClear && <button type="button" className="softApricotButton" disabled={working} onClick={onClear} style={{borderRadius:8,padding:"8px 12px"}}>보호 해제</button>}
        <button type="button" className="softSageButton" disabled={working||stage!=="review"} onClick={save} style={{borderRadius:8,padding:"9px 16px",fontWeight:800}}>보호 영역 저장</button>
      </div>
    </div>
  </div>;
}
