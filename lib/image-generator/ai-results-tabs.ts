/** 2026-12-29 다른 탭(3D 촬영 맡기기)에서 넣은 사진도 열려 있는 상품등록 화면의 사진 목록에 바로 뜨게 알린다. */
import { AI_RESULTS_CHANGED_EVENT } from "./ai-results";

const CHANNEL = "noidb-ai-results";

export function announceAiResults() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage("changed");
  channel.close();
}

export function listenAiResultsFromOtherTabs() {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => window.dispatchEvent(new Event(AI_RESULTS_CHANGED_EVENT));
  return () => channel.close();
}
