/* Sneaks4Seek – gemeinsamer Upload-Baustein für Video-Fenster und Onboarding
   Spricht mit apps-script/Code.gs + Video.gs. Videos gehen in 4-MB-Stücken raus
   und machen nach einer Unterbrechung an derselben Stelle weiter.
   APPS_SCRIPT_URL kommt aus assets/js/api.js. */
window.S4SUpload = (function () {
  "use strict";

  const MAX_VIDEOS = 3;                 // gleich wie VIDEO_MAX_COUNT in Video.gs
  const MAX_VIDEO_MB = 300;             // gleich wie VIDEO_MAX_MB
  const CHUNK_BYTES = 4 * 1024 * 1024;  // gleich wie VIDEO_CHUNK
  const RETRY_WAITS = [1000, 3000, 8000, 15000]; // Pausen bei Funkloch (ms)

  const TYPES = {
    mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm",
    mkv: "video/x-matroska", "3gp": "video/3gpp", avi: "video/x-msvideo",
  };

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Video-Typ einer Datei, oder undefined, wenn es kein Video ist. */
  function videoType(file) {
    return /^video\//.test(file.type) ? file.type.split(";")[0] : TYPES[file.name.split(".").pop().toLowerCase()];
  }

  /** Server-Aufruf. err.server = true heißt: klare Absage, nicht wiederholen. */
  async function api(action, payload) {
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // vermeidet CORS-Preflight
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await res.json();
    if (data && data.error) {
      const old = action.startsWith("pubVideo") && /Zugangscode/.test(data.error); // alter Server kennt die Aktion nicht
      const err = new Error(old ? "Der Video-Upload ist auf dem Server noch nicht freigeschaltet." : data.error);
      err.server = true;
      throw err;
    }
    return data;
  }

  /** Bei Verbindungsproblemen mit Pausen wiederholen, klare Absagen sofort melden. */
  async function withRetry(fn, onWait) {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (err) {
        if (err.server) throw err;
        if (i >= RETRY_WAITS.length) {
          const lost = new Error("Keine Verbindung. Beim nächsten Versuch geht es an derselben Stelle weiter.");
          lost.offline = true;
          throw lost;
        }
        if (onWait) onWait();
        await pause(RETRY_WAITS[i]);
      }
    }
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(",")[1]);
      r.onerror = () => {
        const err = new Error("Eine Datei konnte nicht gelesen werden. Bitte neu auswählen.");
        err.server = true; // Wiederholen hilft hier nicht
        reject(err);
      };
      r.readAsDataURL(blob);
    });
  }

  /** Upload-Stand eines Videos zurücksetzen (v = { file, mime, uploadId, next, done }). */
  function resetVideo(v) {
    return Object.assign(v, { uploadId: null, next: 0, done: false });
  }

  /** Lädt ein Video in Stücken hoch. v merkt sich den Stand für einen neuen Versuch. */
  async function sendVideo(session, v, onProgress, onWait) {
    if (v.done) return;
    if (!v.uploadId) {
      const start = await api("pubVideoStart", {
        ...session, file: { filename: v.file.name, mimeType: v.mime, size: v.file.size },
      });
      v.uploadId = start.uploadId;
    }
    let stuck = 0;
    while (!v.done) {
      const before = v.next;
      const res = await withRetry(async () => api("pubVideoChunk", {
        ...session, uploadId: v.uploadId, offset: v.next,
        base64: await toBase64(v.file.slice(v.next, v.next + CHUNK_BYTES)),
      }), onWait);
      v.next = res.next;
      v.done = !!res.done;
      onProgress();
      // Drive nimmt gerade nichts an: kurz warten, nicht endlos weiterprobieren
      if (!v.done && v.next <= before) {
        if (++stuck > RETRY_WAITS.length) throw new Error("Google Drive antwortet gerade nicht. Bitte gleich noch einmal versuchen.");
        await pause(RETRY_WAITS[stuck - 1]);
      } else {
        stuck = 0;
      }
    }
  }

  /** true, wenn die Anfrage auf dem Server nicht mehr gilt und neu beginnen muss. */
  function isExpired(err) {
    return !!err.server && /abgelaufen|abgebrochen/.test(err.message);
  }

  return { MAX_VIDEOS, MAX_VIDEO_MB, videoType, api, withRetry, toBase64, resetVideo, sendVideo, isExpired };
})();
