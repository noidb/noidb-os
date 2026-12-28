/** 2026-12-28 '확인 필요'는 안내일 뿐이다. 점검에 걸린 AI 결과도 완성본과 똑같이 칸·목록에 넣고 저장·다음 단계를 막지 않는다. */
export function withReviewNote<T extends { dataUrl: string; review?: string }>(section: T, dataUrl: string, approved: boolean | undefined, warnings?: string[]): T {
  const review = approved === false ? (warnings?.length ? warnings.join(" · ").slice(0, 120) : "제품·배경 점검 불합격") : undefined;
  return { ...section, dataUrl, review };
}

/** '확인 필요' 결과는 다른 사진의 자동 기준(모델·배경)으로는 쓰지 않는다. 사용자가 직접 '기준'으로 고른 원본 사진은 그대로 쓴다. */
export function unreviewed<T extends { review?: string }>(section: T | undefined): T | undefined {
  return section && !section.review ? section : undefined;
}
