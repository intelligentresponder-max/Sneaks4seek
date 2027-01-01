// Sneaks4Seek - große Videos in Stücken nach Google Drive
// Ein Apps-Script-Aufruf fasst höchstens ca. 50 MB. pubVideoStart öffnet deshalb
// bei Drive einen fortsetzbaren Upload, pubVideoChunk reicht ihn stückweise weiter.
// Die Upload-Adresse bleibt auf dem Server. Aufruf kommt aus doPost in Code.gs.
// Voraussetzung: Das Skript-Konto darf im Upload-Ordner schreiben.
const VIDEO_MAX_COUNT = 3;
const VIDEO_MAX_MB = 300;
const VIDEO_MAX_MB_6H = 3000;
const VIDEO_CHUNK = 4 * 1024 * 1024;
const VIDEO_API = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true";
const VIDEO_EXPIRED = "Anfrage abgelaufen. Bitte Seite neu laden und noch einmal senden.";

function handleVideo(body, props) {
  if (body.action === "pubVideoStart") return videoStart(body, props);
  if (body.action === "pubVideoChunk") return videoChunk(body);
  if (body.action === "pubFinalize") return videoAlreadyDone(body);
  return null;
}

// Antwort ging verloren und der Browser fragt noch einmal: keine zweite Zeile schreiben
function videoAlreadyDone(body) {
  const s = videoRead("sub:" + body.submissionId);
  return s && s.done && s.token === body.token ? { ref: body.submissionId } : null;
}

function videoStart(body, props) {
  const s = pubLoad(body);
  if (!s) return { error: VIDEO_EXPIRED };
  const f = body.file || {};
  const mime = String(f.mimeType || "");
  const size = Number(f.size);
  if (!/^video\/[\w.+-]+$/.test(mime)) return { error: "Bitte nur Videos hochladen." };
  if (!(size > 0) || Math.floor(size) !== size) return { error: "Die Videodatei ist leer." };
  if (size > VIDEO_MAX_MB * 1048576) return { error: "Das Video ist größer als " + VIDEO_MAX_MB + " MB." };
  if ((s.videos || 0) >= VIDEO_MAX_COUNT) return { error: "Maximal " + VIDEO_MAX_COUNT + " Videos pro Anfrage." };

  const root = DriveApp.getFolderById(props.getProperty("DRIVE_FOLDER_ID"));
  const folders = root.getFoldersByName(body.submissionId);
  if (!folders.hasNext()) return { error: "Unbekannte Submission-ID." };
  if (!videoBudget(Math.ceil(size / 1048576))) return { error: "Gerade werden zu viele Videos hochgeladen. Bitte später noch einmal versuchen." };

  const meta = {
    name: String(f.filename || "video").replace(/[\u0000-\u001f]/g, " ").slice(0, 100),
    mimeType: mime,
    parents: [folders.next().getId()],
  };
  const res = UrlFetchApp.fetch(VIDEO_API, {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    headers: {
      Authorization: "Bearer " + ScriptApp.getOAuthToken(),
      "X-Upload-Content-Type": mime,
      "X-Upload-Content-Length": String(size),
    },
    payload: JSON.stringify(meta),
    muteHttpExceptions: true,
  });
  const url = videoHeader(res, "Location");
  if (res.getResponseCode() !== 200 || !url) {
    console.error("Drive-Upload-Start: " + res.getResponseCode() + " " + res.getContentText());
    return { error: "Google Drive hat den Upload nicht angenommen (HTTP " + res.getResponseCode() + ")." };
  }

  s.videos = (s.videos || 0) + 1;
  pubSave(body.submissionId, s);
  const uploadId = Utilities.getUuid();
  videoWrite("vid:" + uploadId, { sub: body.submissionId, url: url, size: size, next: 0, done: false });
  return { uploadId: uploadId, next: 0 };
}

function videoChunk(body) {
  const key = "vid:" + body.uploadId;
  const v = pubLoad(body) ? videoRead(key) : null;
  if (!v || v.sub !== body.submissionId) return { error: VIDEO_EXPIRED };

  // Stück ist schon da (Antwort ging im Funkloch verloren): nur den Stand melden
  if (v.done || body.offset !== v.next) return { next: v.next, done: v.done };

  const b64 = String(body.base64 || "");
  if (b64.length > Math.ceil(VIDEO_CHUNK / 3) * 4) return { error: "Videostück ist zu groß." };
  const bytes = Utilities.base64Decode(b64);
  if (bytes.length !== Math.min(VIDEO_CHUNK, v.size - v.next)) return { error: "Videostück ist unvollständig." };

  const last = v.next + bytes.length - 1;
  let res = videoPut(v.url, "bytes " + v.next + "-" + last + "/" + v.size, bytes);
  // Drive hat gepatzt: nachfragen, wie viel angekommen ist
  if (res.getResponseCode() >= 500) res = videoPut(v.url, "bytes */" + v.size, null);

  const code = res.getResponseCode();
  if (code === 200 || code === 201) {
    v.next = v.size;
    v.done = true;
  } else if (code === 308) {
    const range = videoHeader(res, "Range");
    v.next = range ? Number(range.split("-")[1]) + 1 : 0;
  } else if (code < 500) {
    console.error("Drive-Upload-Stück: " + code + " " + res.getContentText());
    return { error: "Google Drive hat den Upload abgebrochen (HTTP " + code + ")." };
  }
  videoWrite(key, v);
  return { next: v.next, done: v.done };
}

// followRedirects aus: 308 heißt hier "weiter", nicht "Umleitung"
function videoPut(url, range, bytes) {
  const opt = { method: "put", headers: { "Content-Range": range }, followRedirects: false, muteHttpExceptions: true };
  if (bytes) {
    opt.contentType = "application/octet-stream";
    opt.payload = bytes;
  }
  return UrlFetchApp.fetch(url, opt);
}

function videoHeader(res, name) {
  const h = res.getHeaders();
  const key = Object.keys(h).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? String(h[key]) : "";
}

// Alle Videos zusammen höchstens VIDEO_MAX_MB_6H in 6 Stunden, schützt den Drive-Speicher
function videoBudget(mb) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  const used = videoRead("rl:videomb") || 0;
  const ok = used + mb <= VIDEO_MAX_MB_6H;
  if (ok) videoWrite("rl:videomb", used + mb);
  lock.releaseLock();
  return ok;
}

function videoRead(key) {
  const raw = CacheService.getScriptCache().get(key);
  return raw ? JSON.parse(raw) : null;
}

function videoWrite(key, value) {
  CacheService.getScriptCache().put(key, JSON.stringify(value), 21600);
}
