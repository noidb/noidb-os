import { redirect } from "next/navigation";

/** 2026-12-18 '광고분석' 탭은 '마케팅' 탭 맨 아래로 옮겼습니다. 옛 주소로 들어오면 새 위치로 보냅니다. */
export default function CoupangAdsPage() {
  redirect("/marketing#ads");
}
