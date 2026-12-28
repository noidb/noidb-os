/** Visual appearance review is part of the existing wear-image QA call; no extra generation. */
export type AppearanceStatus = "changed" | "unchanged" | "not_visible" | "constrained" | "unknown";
export type WearAppearanceReview = { faceAppearance: AppearanceStatus; hairAppearance: AppearanceStatus };

export const WEAR_APPEARANCE_REVIEW = " Line 6: FACE_APPEARANCE: changed if the visible facial features (eyes, eyebrows, nose profile, lips, cheeks, jaw or chin) are clearly redesigned rather than just retouched, unchanged if they are mostly copied, not_visible only if no comparable facial features are visible in the original, or unknown if uncertain. Do not use hair or skin brightness as evidence of changed facial features. Line 7: HAIR_APPEARANCE: changed if the visible hairstyle, parting, fringe, arrangement or texture is clearly restyled, unchanged if it is substantially the original style or merely recolored, not_visible if no hair is visible in the original, constrained only if the product itself (e.g. hat or hair clip) leaves no freely editable visible hair, or unknown if uncertain. These appearance checks are independent of the product and pose checks.";

export function parseWearAppearanceReview(text: string): WearAppearanceReview {
  const read = (label: string, allowed: AppearanceStatus[]): AppearanceStatus => {
    const value = text.match(new RegExp(`^\\s*${label}:\\s*([a-z_]+)\\s*$`, "im"))?.[1]?.toLowerCase() as AppearanceStatus | undefined;
    return value && allowed.includes(value) ? value : "unknown";
  };
  return {
    faceAppearance: read("FACE_APPEARANCE", ["changed", "unchanged", "not_visible", "unknown"]),
    hairAppearance: read("HAIR_APPEARANCE", ["changed", "unchanged", "not_visible", "constrained", "unknown"]),
  };
}

export function wearAppearanceWarnings(review?: WearAppearanceReview, faceExpected = false, hairCanBeConstrained = false): string[] {
  if (!review) return ["모델 얼굴·헤어스타일 변경 여부를 확인하지 못했습니다"];
  const warnings: string[] = [];
  if (review.faceAppearance === "unchanged") warnings.push("모델 얼굴의 이목구비가 원본과 거의 같습니다");
  if (review.hairAppearance === "unchanged") warnings.push("헤어스타일이 원본과 거의 같습니다");
  if (review.faceAppearance === "unknown" || (faceExpected && review.faceAppearance === "not_visible")) warnings.push("모델 얼굴 변경 여부를 확인하지 못했습니다");
  if (review.hairAppearance === "unknown" || (!hairCanBeConstrained && review.hairAppearance === "constrained")) warnings.push("헤어스타일 변경 여부를 확인하지 못했습니다");
  return warnings;
}
