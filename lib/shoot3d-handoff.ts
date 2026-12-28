/**
 * 2026-12-29 '3D 촬영 맡기기' 화면이, 열려 있는 AI상품등록 화면의 사진 목록·모델명·카테고리를 읽어 온다.
 * 같은 브라우저 탭끼리 BroadcastChannel로만 주고받는다(서버를 거치지 않음, 등록 화면 내용은 바꾸지 않음).
 */
const CHANNEL = "noidb-shoot3d-photos";

export type Shoot3dSource = { model: string; category: string; photos: { fileName: string; dataUrl: string }[] };
type Ask = { type: "ask"; requestId: string };
type Reply = { type: "reply"; requestId: string; visibleAt: number; source: Shoot3dSource };

/** 등록 화면 쪽: 물어보면 지금 상태를 알려 준다. */
export function answerShoot3dAsk(read: () => Shoot3dSource) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  let visibleAt = Date.now();
  const onVisible = () => { if (document.visibilityState === "visible") visibleAt = Date.now(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  channel.onmessage = (event: MessageEvent<Ask>) => {
    if (event.data?.type !== "ask") return;
    const reply: Reply = { type: "reply", requestId: event.data.requestId, visibleAt, source: read() };
    channel.postMessage(reply);
  };
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    channel.close();
  };
}

/** 3D 화면 쪽: 등록 탭이 여러 개면 같은 모델명, 그다음 가장 최근에 본 탭을 고른다. */
export function askShoot3dSource(model: string): Promise<Shoot3dSource | null> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    const channel = new BroadcastChannel(CHANNEL);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const replies: Reply[] = [];
    channel.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data?.type === "reply" && event.data.requestId === requestId) replies.push(event.data);
    };
    channel.postMessage({ type: "ask", requestId } satisfies Ask);
    window.setTimeout(() => {
      channel.close();
      const same = (reply: Reply) => Boolean(model) && reply.source.model.toLowerCase() === model.toLowerCase();
      replies.sort((a, b) => Number(same(b)) - Number(same(a)) || Number(b.source.photos.length > 0) - Number(a.source.photos.length > 0) || b.visibleAt - a.visibleAt);
      // 주소에 모델명이 있는데 다른 상품을 작성 중인 탭이면 그 사진은 섞지 않는다.
      const best = replies[0];
      resolve(best && (!model || !best.source.model || same(best)) ? best.source : null);
    }, 1500);
  });
}
