// 2026-12-29 '3D 촬영 맡기기' 접수를 Claude가 처리할 때 쓰는 도구.
//   node scripts/shoot3d.mjs pending                      새 접수 목록
//   node scripts/shoot3d.mjs get <id> <폴더>              접수 내용(request.json)과 맡긴 사진 받기
//   node scripts/shoot3d.mjs start <id>                   '만드는 중' 표시
//   node scripts/shoot3d.mjs done <id> color=골드:a.png all:b.png detail=1:c.png wear:d.png ...   완성본 올리고 '완성' 표시
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const SITE = process.env.SHOOT3D_SITE || "https://noidb-os.vercel.app";
const API = `${SITE}/api/wms/shoot-3d`;

async function call(url, { method = "GET", json, body, type } = {}) {
  const response = await fetch(url, {
    method,
    headers: { "Sec-Fetch-Site": "same-origin", Origin: SITE, ...(json ? { "Content-Type": "application/json" } : type ? { "Content-Type": type } : {}) },
    body: json ? JSON.stringify(json) : body,
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return response;
}

const [command, id, ...rest] = process.argv.slice(2);
if (command === "pending") {
  console.log(JSON.stringify((await (await call(`${API}?pending=1`)).json()).pending, null, 2));
} else if (command === "get" && id && rest[0]) {
  await mkdir(rest[0], { recursive: true });
  const { requests } = await (await call(API)).json();
  const found = requests.find(item => item.id === id);
  if (!found) throw new Error("접수를 찾지 못했습니다.");
  // 종류(팔찌=3D 6컷, 세트 썸네일=1000x1000 합성 1장)·색·메모·구성품 모델명
  await writeFile(path.join(rest[0], "request.json"), JSON.stringify(found, null, 2));
  console.log(JSON.stringify(found, null, 2));
  for (const file of found.inputs) {
    const bytes = Buffer.from(await (await call(`${API}?id=${id}&file=${file}`)).arrayBuffer());
    await writeFile(path.join(rest[0], `${file}.jpg`), bytes);
  }
  console.log("받음:", rest[0]);
} else if (command === "start" && id) {
  await call(API, { method: "PATCH", json: { id, status: "만드는 중" } });
} else if (command === "done" && id && rest.length) {
  const { default: sharp } = await import("sharp");
  let number = 0;
  for (const item of rest) {
    // 색 원형컷은 color=골드:파일, 전체옵션은 all:파일(두 번째부터 all=2:파일), 디테일컷은 detail=1:파일, 착용컷 순서는 wear=1:파일(1=메인착용컷) → 상품등록 화면의 그 칸에 자동으로 들어간다.
    const match = /^(product|wear|all|all=[2-9]|color=[^:]+|detail=[1-9]|wear=[1-9]):(.+)$/.exec(item);
    if (!match) throw new Error(`product:파일 또는 wear:파일 로 적어 주세요: ${item}`);
    const bytes = await sharp(match[2]).rotate().flatten({ background: "#ffffff" }).resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    number += 1;
    await call(`${API}?id=${id}&file=result-${number}&shot=${/^wear/.test(match[1]) ? "wear" : "product"}${/^(all|color=|detail=|wear=)/.test(match[1]) ? `&slot=${encodeURIComponent(match[1].replace("=", ":"))}` : ""}`, { method: "PUT", body: bytes, type: "image/jpeg" });
  }
  await call(API, { method: "PATCH", json: { id, status: "완성" } });
  console.log(`완성 ${number}장 올림`);
} else {
  console.log("사용법: pending | get <id> <폴더> | start <id> | done <id> color=색:파일 ... all:파일 detail=1:파일 ... wear:파일 ...");
}
