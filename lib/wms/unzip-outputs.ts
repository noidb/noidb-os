import JSZip from "jszip";

export type OutputFile = { fileName: string; base64: string };

/**
 * 2026-12-08: 생성 결과가 zip이면 압축을 풀어 낱개 파일(xlsx 등) 목록으로 돌려준다. zip이 아니면 그대로 1개.
 * 이력·근거 파일은 기존 zip 그대로 두고, 받기·드라이브 저장만 이 목록을 쓴다(압축을 풀 필요가 없게).
 */
export async function expandOutputFiles(fileName: string, base64: string): Promise<OutputFile[]> {
  if (!/\.zip$/i.test(fileName)) return [{ fileName, base64 }];
  const zip = await JSZip.loadAsync(Buffer.from(base64, "base64"));
  const entries = Object.values(zip.files).filter(entry => !entry.dir && !/(^|\/)__MACOSX\//.test(entry.name));
  if (!entries.length) return [{ fileName, base64 }];
  const used = new Set<string>();
  const files: OutputFile[] = [];
  for (const entry of entries) {
    let name = entry.name.split("/").pop() || entry.name;
    if (used.has(name)) name = name.replace(/(\.[^.]+)?$/, `_${used.size + 1}$1`);
    used.add(name);
    files.push({ fileName: name, base64: await entry.async("base64") });
  }
  return files;
}
