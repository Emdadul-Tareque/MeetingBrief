import { MAX_BACKUP_BYTES } from "./backup.js";

const DRIVE = "https://www.googleapis.com";
const FILES = "/drive/v3/files";
export const driveConfigured = () => Boolean(chrome.runtime.getManifest?.().oauth2?.client_id);

export function backupName() {
  return "MeetingBrief-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
}

async function token() {
  if (!driveConfigured()) throw new Error("Set up Google sign-in first, or use a backup file.");
  try {
    const result = await chrome.identity.getAuthToken({ interactive: true });
    if (result.token) return result.token;
  } catch (error) {
    throw new Error("Google sign-in failed. Check your OAuth setup and account.", { cause: error });
  }
  throw new Error("Google sign-in failed. Check your OAuth setup and account.");
}

async function request(access, path, options = {}) {
  const response = await fetch(DRIVE + path, {
    ...options,
    redirect: "error",
    headers: { ...options.headers, Authorization: "Bearer " + access },
  });
  if (response.status === 401) {
    await chrome.identity.removeCachedAuthToken({ token: access });
    throw new Error("Google sign-in expired. Try again to reconnect.");
  }
  if (response.status === 403 || response.status === 429) throw new Error("Google Drive refused the request. Check permissions or available quota.");
  if (!response.ok) throw new Error("Google Drive request failed. Try again.");
  return response;
}

export async function saveToDrive(createBackup) {
  const access = await token();
  const blob = await createBackup();
  const name = backupName();
  const metadata = JSON.stringify({ name, mimeType: "application/json", appProperties: { meetingbrief: "backup-v1" } });
  if (blob.size > 5 * 1024 * 1024) {
    const session = await request(access, "/upload" + FILES + "?uploadType=resumable&fields=id,name", {
      method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": blob.type, "X-Upload-Content-Length": String(blob.size) },
      body: metadata,
    });
    const location = session.headers.get("Location");
    const upload = location ? new URL(location, DRIVE) : null;
    if (!upload || upload.origin !== DRIVE || upload.pathname !== "/upload" + FILES || !upload.searchParams.has("upload_id")) {
      throw new Error("Google Drive request failed. Try again.");
    }
    const result = await request(access, upload.pathname + upload.search, {
      method: "PUT", headers: { "Content-Type": blob.type }, body: blob,
    });
    return result.json();
  }
  const boundary = "meetingbrief-" + crypto.randomUUID();
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n`, blob, `\r\n--${boundary}--\r\n`,
  ]);
  const response = await request(access, "/upload" + FILES + "?uploadType=multipart&fields=id,name", {
    method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body,
  });
  return response.json();
}

export async function driveBackups() {
  const access = await token();
  const files = [];
  let next;
  do {
    const params = new URLSearchParams({
      q: "trashed = false and appProperties has { key='meetingbrief' and value='backup-v1' }",
      fields: "nextPageToken,files(id,name,size,createdTime)", orderBy: "createdTime desc", pageSize: "100",
    });
    if (next) params.set("pageToken", next);
    const data = await (await request(access, FILES + "?" + params)).json();
    files.push(...(data.files ?? []));
    next = data.nextPageToken;
  } while (next);
  return files;
}

export async function readFromDrive(file) {
  if (Number(file.size) > MAX_BACKUP_BYTES) throw new Error("This backup exceeds 512 MB. Try backing up without audio.");
  const access = await token();
  const response = await request(access, FILES + "/" + encodeURIComponent(file.id) + "?alt=media");
  return response.blob();
}
