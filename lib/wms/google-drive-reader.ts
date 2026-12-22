import { createSign } from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

export interface DriveFileInfo {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  createdTime?: string;
  size?: string;
}

export class DriveReaderNotConfiguredError extends Error {
  constructor(missing: string[]) {
    super(`Google Drive 읽기 설정이 없습니다: ${missing.join(", ")}`);
    this.name = "DriveReaderNotConfiguredError";
  }
}

function base64url(input: Buffer | string): string {
  const buffer = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function normalizePrivateKey(key: string): string {
  return key.includes("\\n") ? key.replace(/\\n/g, "\n") : key;
}

export function isDriveReaderConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_READER_CLIENT_EMAIL?.trim() &&
      process.env.GOOGLE_DRIVE_READER_PRIVATE_KEY?.trim()
  );
}

export function shouldRequireDriveReader(): boolean {
  return Boolean(process.env.VERCEL) || process.env.NODE_ENV === "production";
}

let cachedToken: { accessToken: string; expiresAt: number } | null = null;

async function getDriveReaderAccessToken(): Promise<string> {
  const clientEmail = process.env.GOOGLE_DRIVE_READER_CLIENT_EMAIL?.trim();
  const privateKey = process.env.GOOGLE_DRIVE_READER_PRIVATE_KEY?.trim();
  const missing = [
    !clientEmail ? "GOOGLE_DRIVE_READER_CLIENT_EMAIL" : "",
    !privateKey ? "GOOGLE_DRIVE_READER_PRIVATE_KEY" : "",
  ].filter(Boolean);
  if (!clientEmail || !privateKey) throw new DriveReaderNotConfiguredError(missing);

  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > now + 30) return cachedToken.accessToken;

  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64url(
    JSON.stringify({ iss: clientEmail, scope: DRIVE_READONLY_SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claimSet}`);
  signer.end();
  const signature = base64url(signer.sign(normalizePrivateKey(privateKey)));
  const assertion = `${header}.${claimSet}.${signature}`;

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok || !data.access_token) {
    throw new Error(`Google Drive 읽기 인증 실패: ${data?.error_description || data?.error || `HTTP ${response.status}`}`);
  }
  cachedToken = { accessToken: data.access_token, expiresAt: now + Number(data.expires_in || 3600) };
  return cachedToken.accessToken;
}

async function driveFetch(url: string): Promise<Response> {
  const token = await getDriveReaderAccessToken();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) {
    const data = await response.json().catch(() => ({} as any));
    throw new Error(`Google Drive 조회 실패: ${data?.error?.message || `HTTP ${response.status}`}`);
  }
  return response;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export async function listDriveFolderFiles(folderId: string): Promise<DriveFileInfo[]> {
  if (!folderId.trim()) throw new Error("Google Drive 폴더 ID가 비어 있습니다.");
  const files: DriveFileInfo[] = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: `'${escapeDriveQuery(folderId.trim())}' in parents and trashed=false`,
      fields: "nextPageToken,files(id,name,mimeType,modifiedTime,createdTime,size)",
      orderBy: "modifiedTime desc,name",
      pageSize: "1000",
      spaces: "drive",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await driveFetch(`${DRIVE_API_BASE}/files?${params}`);
    const data = await response.json();
    files.push(...((data.files || []) as DriveFileInfo[]));
    pageToken = String(data.nextPageToken || "");
  } while (pageToken);
  return files;
}

export async function downloadDriveFile(fileId: string): Promise<Buffer> {
  const response = await driveFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`);
  return Buffer.from(await response.arrayBuffer());
}

export async function listDriveFilesFromEnv(envName: string): Promise<DriveFileInfo[]> {
  const folderId = process.env[envName]?.trim();
  if (!folderId) throw new DriveReaderNotConfiguredError([envName]);
  return listDriveFolderFiles(folderId);
}

/** 서비스 계정에 공유된 Drive 범위에서 파일명으로 검색한다. 상품등록자동저장의 하위 폴더도 검색 대상이다. */
export async function searchDriveFilesByName(nameFragment: string): Promise<DriveFileInfo[]> {
  const fragment = nameFragment.trim();
  if (!fragment) return [];
  const params = new URLSearchParams({
    q: `name contains '${escapeDriveQuery(fragment)}' and trashed=false`,
    fields: "files(id,name,mimeType,modifiedTime,createdTime,size)",
    orderBy: "modifiedTime desc,name",
    pageSize: "100",
    spaces: "drive",
  });
  const response = await driveFetch(`${DRIVE_API_BASE}/files?${params}`);
  const data = await response.json();
  return (data.files || []) as DriveFileInfo[];
}

function hasExactModelName(name: string, model: string): boolean {
  const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(name);
}

/**
 * 모델명이 사진 파일명에 없더라도, 정확한 모델명이 들어간 제품 폴더 안의 사진을 찾는다.
 * 예: "wh011658 투톤니트모자" 폴더의 "1.jpg".
 * 다른 모델 폴더로 잘못 들어가지 않도록 모델명은 구분자까지 정확히 일치해야 한다.
 */
export async function findDriveImageByModel(model: string): Promise<DriveFileInfo | null> {
  const matches = await searchDriveFilesByName(model);
  const directImage = matches.find(file => file.mimeType.startsWith("image/") && hasExactModelName(file.name, model));
  if (directImage) return directImage;

  const modelFolders = matches.filter(file => file.mimeType === DRIVE_FOLDER_MIME_TYPE && hasExactModelName(file.name, model));
  for (const folder of modelFolders) {
    const contents = await listDriveFolderFiles(folder.id);
    const image = contents.find(file => file.mimeType.startsWith("image/"));
    if (image) return image;
  }

  return null;
}
