/**
 * 2026-12-29 '3D 촬영 맡기기' 화면이, 열려 있는 AI상품등록 화면의 사진 목록·모델명·카테고리를 읽어 온다.
 * 같은 브라우저 탭끼리 BroadcastChannel로만 주고받는다(서버를 거치지 않음, 등록 화면 내용은 바꾸지 않음).
 */
const CHANNEL = "noidb-shoot3d-photos";

export type Shoot3dSource = { model: string; category: string; photos: { fileName: string; dataUrl: string }[] };
export type Shoot3dPhoto = { fileName: string; dataUrl: string; source: string; kind?: "product" | "wear"; slot?: string };
export type Shoot3dTarget = { tabId: string; model: string };
type Ask = { type: "ask"; requestId: string };
type Reply = { type: "reply"; requestId: string; tabId: string; visibleAt: number; source: Shoot3dSource };
type Add = { type: "add"; requestId: string; tabId: string; photos: Shoot3dPhoto[] };
type Added = { type: "added"; requestId: string };
type Message = Ask | Reply | Add | Added;

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** 등록 화면 쪽: 물어보면 지금 상태를 알려 주고, 3D 화면이 보낸 사진을 사진 목록에 받는다. */
export function answerShoot3dAsk(read: () => Shoot3dSource, add: (photos: Shoot3dPhoto[]) => void) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  const tabId = newId();
  let visibleAt = Date.now();
  const onVisible = () => { if (document.visibilityState === "visible") visibleAt = Date.now(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  channel.onmessage = (event: MessageEvent<Message>) => {
    const data = event.data;
    if (data?.type === "ask") channel.postMessage({ type: "reply", requestId: data.requestId, tabId, visibleAt, source: read() } satisfies Reply);
    if (data?.type === "add" && data.tabId === tabId) {
      add(data.photos);
      channel.postMessage({ type: "added", requestId: data.requestId } satisfies Added);
    }
  };
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    channel.close();
  };
}

/** 열려 있는 등록 탭들의 대답을 1.5초 동안 모은다. */
function collectReplies(): Promise<Reply[]> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve([]);
  return new Promise(resolve => {
    const channel = new BroadcastChannel(CHANNEL);
    const requestId = newId();
    const replies: Reply[] = [];
    channel.onmessage = (event: MessageEvent<Message>) => {
      if (event.data?.type === "reply" && event.data.requestId === requestId) replies.push(event.data);
    };
    channel.postMessage({ type: "ask", requestId } satisfies Ask);
    window.setTimeout(() => { channel.close(); resolve(replies); }, 1500);
  });
}

const sameModel = (model: string) => (reply: Reply) => Boolean(model) && reply.source.model.toLowerCase() === model.toLowerCase();

/** 3D 화면 쪽: 등록 탭이 여러 개면 같은 모델명, 그다음 가장 최근에 본 탭을 고른다. */
export async function askShoot3dSource(model: string): Promise<Shoot3dSource | null> {
  const same = sameModel(model);
  const replies = await collectReplies();
  replies.sort((a, b) => Number(same(b)) - Number(same(a)) || Number(b.source.photos.length > 0) - Number(a.source.photos.length > 0) || b.visibleAt - a.visibleAt);
  // 주소에 모델명이 있는데 다른 상품을 작성 중인 탭이면 그 사진은 섞지 않는다.
  const best = replies[0];
  return best && (!model || !best.source.model || same(best)) ? best.source : null;
}

/** 완성 사진을 넣을 등록 탭: 같은 모델명, 없으면 가장 최근에 본 탭(신상을 직접 적는 중이면 모델명이 다를 수 있다). */
export async function findShoot3dTarget(model: string): Promise<Shoot3dTarget | null> {
  const same = sameModel(model);
  // 새로고침 전의 옛 등록 탭은 사진을 받지 못하므로 뺀다.
  const replies = (await collectReplies()).filter(reply => reply.tabId);
  replies.sort((a, b) => Number(same(b)) - Number(same(a)) || b.visibleAt - a.visibleAt);
  const best = replies[0];
  return best?.tabId ? { tabId: best.tabId, model: best.source.model } : null;
}

/** 고른 탭의 사진 목록에 넣는다. 받았다는 대답이 없으면 false. */
export function addToShoot3dTarget(target: Shoot3dTarget, photos: Shoot3dPhoto[]): Promise<boolean> {
  return new Promise(resolve => {
    const channel = new BroadcastChannel(CHANNEL);
    const requestId = newId();
    const done = (ok: boolean) => { window.clearTimeout(timer); channel.close(); resolve(ok); };
    const timer = window.setTimeout(() => done(false), 5000);
    channel.onmessage = (event: MessageEvent<Message>) => {
      if (event.data?.type === "added" && event.data.requestId === requestId) done(true);
    };
    channel.postMessage({ type: "add", requestId, tabId: target.tabId, photos } satisfies Add);
  });
}
