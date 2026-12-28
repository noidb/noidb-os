/**
 * Browser/server quick selection: rough brush bounds seed a local graph cut.
 * No network, no generative pixels. The result is a candidate, not a semantic guarantee.
 */
export type SmartMask = { alpha: Uint8Array; confidence: number; pixels: number };
type Bounds = { x0: number; y0: number; x1: number; y1: number };

export function maskBounds(alpha: Uint8Array, width: number, height: number): Bounds | null {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 127) {
    const x = i % width, y = Math.floor(i / width);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

type RGB = [number, number, number];
function dist(a: RGB, b: RGB) { return (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2; }
function palette(samples: RGB[], count = 6): RGB[] {
  if (!samples.length) return [];
  const centers: RGB[] = [samples[Math.floor(samples.length / 2)]];
  while (centers.length < Math.min(count, samples.length)) {
    let best = -1, chosen = samples[0];
    for (const s of samples) {
      const d = Math.min(...centers.map(c => dist(c,s)));
      if (d > best) { best = d; chosen = s; }
    }
    if (best < 25) break;
    centers.push(chosen);
  }
  for (let iter=0; iter<5; iter++) {
    const sums = centers.map(() => [0,0,0,0]);
    for (const s of samples) {
      let k = 0, best = Infinity;
      for (let i=0; i<centers.length; i++) { const d=dist(s,centers[i]); if (d<best) { best=d;k=i; } }
      sums[k][0]+=s[0]; sums[k][1]+=s[1]; sums[k][2]+=s[2]; sums[k][3]++;
    }
    for (let i=0;i<centers.length;i++) if (sums[i][3]) centers[i] = [sums[i][0]/sums[i][3],sums[i][1]/sums[i][3],sums[i][2]/sums[i][3]];
  }
  return centers;
}

type Edge = { to: number; rev: number; cap: number };
/** Dinic min-cut. Grid is limited to <= 192px per side to bound runtime. */
function cut(graph: Edge[][], source: number, sink: number): Uint8Array {
  const n=graph.length, levels=new Int32Array(n), q=new Int32Array(n), next=new Int32Array(n);
  function bfs() {
    levels.fill(-1); levels[source]=0; let h=0,t=0; q[t++]=source;
    while (h<t) { const v=q[h++]; for (const e of graph[v]) if (e.cap>0.0001 && levels[e.to]<0) {levels[e.to]=levels[v]+1;q[t++]=e.to;} }
    return levels[sink]>=0;
  }
  function flow(v:number, f:number):number {
    if(v===sink)return f;
    for(;next[v]<graph[v].length;next[v]++) {
      const e=graph[v][next[v]];
      if(e.cap>0.0001 && levels[e.to]===levels[v]+1) {
        const d=flow(e.to,Math.min(f,e.cap));
        if(d>0.0001){e.cap-=d;graph[e.to][e.rev].cap+=d;return d;}
      }
    }
    return 0;
  }
  while(bfs()){next.fill(0);while(flow(source,1e6)>0.0001) {/* drain */}}
  const seen=new Uint8Array(n);let h=0,t=0;q[t++]=source;seen[source]=1;
  while(h<t){const v=q[h++];for(const e of graph[v])if(e.cap>0.0001&&!seen[e.to]){seen[e.to]=1;q[t++]=e.to;}}
  return seen;
}

/** RGBA source and one-byte rough hint, same geometry. Output 0..255 protection alpha. */
export function smartSelectRegion(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, hint: Uint8Array): SmartMask | null {
  if(width<8||height<8||rgba.length!==width*height*4||hint.length!==width*height)return null;
  const b=maskBounds(hint,width,height);if(!b)return null;
  const bw=b.x1-b.x0+1,bh=b.y1-b.y0+1;
  if(bw<4||bh<4)return null;
  const pad=Math.max(5, Math.round(Math.max(bw,bh)*0.15));
  const left=Math.max(0,b.x0-pad),top=Math.max(0,b.y0-pad);
  const rw=Math.min(width-1,b.x1+pad)-left+1,rh=Math.min(height-1,b.y1+pad)-top+1;
  const scale=Math.min(1,192/Math.max(rw,rh)),w=Math.max(2,Math.round(rw*scale)),h=Math.max(2,Math.round(rh*scale));
  const n=w*h, rgb:RGB[]=new Array(n), inside=new Uint8Array(n), marked=new Uint8Array(n);
  const fg:RGB[]=[],bg:RGB[]=[];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x, sx=Math.min(width-1,left+Math.floor((x+.5)*rw/w)), sy=Math.min(height-1,top+Math.floor((y+.5)*rh/h)),k=(sy*width+sx)*4;
    rgb[i]=[rgba[k],rgba[k+1],rgba[k+2]];
    inside[i]=+(sx>=b.x0&&sx<=b.x1&&sy>=b.y0&&sy<=b.y1);
    marked[i]=+(hint[sy*width+sx]>127);
  }
  // Closed rough strokes are lassos, not foreground pixels. Fill their interiors
  // to get a spatial prior; a filled brush stroke also narrows the search.
  const exterior=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
  function enqueue(i:number){if(!marked[i]&&!exterior[i]){exterior[i]=1;queue[tail++]=i;}}
  for(let x=0;x<w;x++){enqueue(x);enqueue((h-1)*w+x);}
  for(let y=0;y<h;y++){enqueue(y*w);enqueue(y*w+w-1);}
  while(head<tail){const i=queue[head++],x=i%w,y=Math.floor(i/w);if(x>0)enqueue(i-1);if(x+1<w)enqueue(i+1);if(y>0)enqueue(i-w);if(y+1<h)enqueue(i+w);}
  const support=new Uint8Array(n),d=new Float32Array(n);
  let markCount=0,boxCount=0,closedCount=0;
  for(let i=0;i<n;i++){markCount+=marked[i];boxCount+=inside[i];if(!marked[i]&&!exterior[i])closedCount++;}
  const shaped=markCount<boxCount*.9;
  const closed=shaped&&closedCount>Math.max(8,boxCount*.035);
  for(let i=0;i<n;i++){support[i]=shaped?+(marked[i]===1||(closed&&!exterior[i])):inside[i];d[i]=support[i]?0:1e6;}
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;if(x)d[i]=Math.min(d[i],d[i-1]+1);if(y)d[i]=Math.min(d[i],d[i-w]+1);}
  for(let y=h-1;y>=0;y--)for(let x=w-1;x>=0;x--){const i=y*w+x;if(x+1<w)d[i]=Math.min(d[i],d[i+1]+1);if(y+1<h)d[i]=Math.min(d[i],d[i+w]+1);}
  const band=Math.max(3,Math.min(14,Math.round(Math.min(bw,bh)*scale*.13)));
  for(let i=0;i<n;i++)if(i%3===0){
    if(shaped?d[i]>Math.max(1,band*.35):!inside[i])bg.push(rgb[i]);
    if(support[i])fg.push(rgb[i]);
  }
  if(bg.length<8||fg.length<8)return null;
  const bp=palette(bg);
  const bdist=(c:RGB)=>Math.min(...bp.map(v=>dist(c,v)));
  // A loose stroke commonly includes background. Do not train foreground colors from colors already explained by the surrounding background.
  const distinct=fg.filter(c=>bdist(c)>320);
  if(distinct.length<3)return null;
  const fp=palette(distinct);
  const fdist=(c:RGB)=>Math.min(...fp.map(v=>dist(c,v)));
  // A strong foreground seed must demonstrably differ from nearby background.
  let best=-1,bestI=-1;
  for(let i=0;i<n;i++) if(support[i]){
    const score=bdist(rgb[i])-fdist(rgb[i])+(marked[i]?60:0);
    if(score>best){best=score;bestI=i;}
  }
  if(bestI<0||best<160)return null;
  const s=n,t=n+1,graph:Edge[][]=Array.from({length:n+2},()=>[]);
  function add(a:number,b:number,c:number){const e={to:b,rev:graph[b].length,cap:c};const f={to:a,rev:graph[a].length,cap:0};graph[a].push(e);graph[b].push(f);}
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x,c=rgb[i];
    const fc=Math.min(35,fdist(c)/450)+(!inside[i]?2.2:0)+(shaped?Math.min(12,d[i]*.6):0);
    const bc=Math.min(35,bdist(c)/450)+(inside[i]?.18:0)+(support[i]?.28:0)+(closed&&support[i]?.8:0);
    const outsideBorder=(shaped&&d[i]>band)||(!inside[i]&&(x===0||y===0||x===w-1||y===h-1));
    add(s,i,i===bestI?1e5:bc);add(i,t,outsideBorder?1e5:fc);
    for(const j of [x+1<w?i+1:-1,y+1<h?i+w:-1])if(j>=0){
      const cap=.25+3.2*Math.exp(-dist(c,rgb[j])/2400);
      add(i,j,cap);add(j,i,cap);
    }
  }
  const side=cut(graph,s,t);
  const seen=new Uint8Array(n);
  for(let k=0;k<n;k++)if(side[k]&&!seen[k]){
    head=0;tail=0;queue[tail++]=k;seen[k]=1;let overlap=0;
    while(head<tail){const i=queue[head++],x=i%w,y=Math.floor(i/w);overlap+=support[i];for(const j of [x>0?i-1:-1,x+1<w?i+1:-1,y>0?i-w:-1,y+1<h?i+w:-1])if(j>=0&&side[j]&&!seen[j]){seen[j]=1;queue[tail++]=j;}}
    if(overlap===0||tail<Math.max(3,n*.0002))for(let j=0;j<tail;j++)side[queue[j]]=0;
  }
  let selected=0,edgeCount=0,edgeStrong=0,outsideCount=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;if(!side[i])continue;selected++;if(!inside[i])outsideCount++;
    for(const j of [x>0?i-1:-1,x+1<w?i+1:-1,y>0?i-w:-1,y+1<h?i+w:-1])if(j>=0&&!side[j]){
      edgeCount++;if(dist(rgb[i],rgb[j])>320)edgeStrong++;
    }
  }
  if(selected<4||selected>n*.85||edgeCount<3)return null;
  const alpha=new Uint8Array(width*height);let pixels=0;
  for(let y=top;y<top+rh;y++)for(let x=left;x<left+rw;x++){
    const xx=Math.min(w-1,Math.floor((x-left)*w/rw)),yy=Math.min(h-1,Math.floor((y-top)*h/rh));
    if(side[yy*w+xx]){alpha[y*width+x]=255;pixels++;}
  }
  const confidence=Math.max(0,(edgeStrong/edgeCount)*.8+Math.min(1,best/1600)*.2-Math.min(.6,outsideCount/selected));
  return {alpha,confidence,pixels};
}
