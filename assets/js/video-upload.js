/* Sneaks4Seek – Video-Upload-Fenster
   Öffnet sich über jeden Knopf mit dem Attribut data-video-upload oder über
   den Link-Zusatz #video. Große Videos gehen in 4-MB-Stücken an
   apps-script/Code.gs + Video.gs (pubInit / pubVideoStart / pubVideoChunk / pubFinalize)
   und landen im Google-Drive-Ordner der Anfrage.
   APPS_SCRIPT_URL kommt aus assets/js/api.js. */
(function () {
  "use strict";

  const MAX_VIDEOS = 3;                 // gleich wie VIDEO_MAX_COUNT in Video.gs
  const MAX_VIDEO_MB = 300;             // gleich wie VIDEO_MAX_MB
  const CHUNK_BYTES = 4 * 1024 * 1024;  // gleich wie VIDEO_CHUNK
  const RETRY_WAITS = [1000, 3000, 8000, 15000]; // Pausen bei Funkloch (ms)

  const TYPES = {
    mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm",
    mkv: "video/x-matroska", "3gp": "video/3gpp", avi: "video/x-msvideo",
  };

  const dlg = document.createElement("dialog");
  dlg.className = "vu";
  dlg.setAttribute("aria-labelledby", "vu-title");
  dlg.innerHTML = `
    <div class="vu-head">
      <h2 id="vu-title">🎥 Video hochladen</h2>
      <button type="button" class="vu-close" data-close aria-label="Fenster schließen">×</button>
    </div>
    <div class="vu-body">
      <form novalidate>
        <fieldset>
          <h3>👟 Dein Video</h3>
          <label class="upload-box vu-drop">
            <input type="file" accept="video/*" multiple>
            <strong>Video auswählen oder aufnehmen</strong>
            <p class="upload-hint">Bis zu ${MAX_VIDEOS} Videos, je max. ${MAX_VIDEO_MB} MB. Nur der Artikel, keine Personen.</p>
          </label>
          <ul class="vu-list"></ul>

          <h3>📝 Was ist zu sehen?</h3>
          <div class="field">
            <label for="vu-notes">Kurze Notiz (optional)</label>
            <input type="text" id="vu-notes" name="notes" maxlength="500" placeholder="z. B. Air Max 90, Größe 42">
          </div>

          <h3>✉️ Dein Kontakt</h3>
          <p style="font-size:13px;">E-Mail <strong>oder</strong> Messenger, eins davon ist Pflicht.</p>
          <div class="grid">
            <div class="field">
              <label for="vu-email">E-Mail</label>
              <input type="email" id="vu-email" name="email" maxlength="120" autocomplete="email" placeholder="dein@mail.de">
            </div>
            <div class="field">
              <label for="vu-name">Name (optional)</label>
              <input type="text" id="vu-name" name="name" maxlength="80" autocomplete="name" placeholder="Vorname reicht">
            </div>
            <div class="field">
              <label for="vu-mtype">Messenger</label>
              <select id="vu-mtype" name="messengerType">
                <option value="">– keiner –</option>
                <option>WhatsApp</option><option>Telegram</option><option>Signal</option>
              </select>
            </div>
            <div class="field">
              <label for="vu-mhandle">Nummer oder @Name</label>
              <input type="text" id="vu-mhandle" name="messengerHandle" maxlength="60" autocomplete="tel" placeholder="z. B. +49 170 1234567">
            </div>
          </div>
          <div class="hp-field" aria-hidden="true">
            <label for="vu-website">Website</label>
            <input type="text" id="vu-website" name="website" tabindex="-1" autocomplete="off">
          </div>

          <h3>✅ Bestätigung</h3>
          <div class="consent"><input type="checkbox" id="vu-age" required><label for="vu-age">Ich bin 18 Jahre oder älter.</label></div>
          <div class="consent"><input type="checkbox" id="vu-rule" required><label for="vu-rule">Im Video ist nur der Artikel zu sehen, keine Personen, keine Gesichter.</label></div>
          <div class="consent"><input type="checkbox" id="vu-consent" required><label for="vu-consent">Ich bin einverstanden, dass meine Angaben und Videos zur Bearbeitung dieser Anfrage genutzt werden und ihr mich dazu kontaktieren dürft.</label></div>
        </fieldset>

        <p class="error-msg" role="alert"></p>
        <div class="progress-track" role="progressbar" aria-label="Upload-Fortschritt" aria-valuemin="0" aria-valuemax="100" hidden><div class="progress-fill"></div></div>
        <p class="status-msg" aria-live="polite"></p>
        <button type="submit" class="btn">Video absenden</button>
      </form>
      <div class="vu-done" hidden>
        <h3>🧦 Danke, dein Video ist da!</h3>
        <p>Wir melden uns bei dir. Deine Referenz: <strong class="vu-ref"></strong></p>
        <button type="button" class="btn" data-close>Schließen</button>
      </div>
    </div>`;
  document.body.appendChild(dlg);

  const $ = (sel) => dlg.querySelector(sel);
  const form = $("form"), fields = $("fieldset"), fileInput = $('input[type="file"]');
  const drop = $(".vu-drop"), list = $(".vu-list"), errorEl = $(".error-msg");
  const track = $(".progress-track"), fill = $(".progress-fill"), statusEl = $(".status-msg");
  const sendBtn = $('button[type="submit"]'), done = $(".vu-done");

  let videos = [];      // { file, mime, previewUrl, uploadId, next, done }
  let session = null;   // { submissionId, token }, bleibt für "Weiter hochladen" erhalten
  let busy = false;
  let wakeLock = null;

  // ---------- Anzeige ----------
  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.classList.toggle("show", !!msg);
    if (msg) errorEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function mb(bytes) {
    return (bytes / 1048576).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " MB";
  }

  function showProgress() {
    const total = videos.reduce((n, v) => n + v.file.size, 0);
    const sent = videos.reduce((n, v) => n + v.next, 0);
    const pct = Math.floor((sent / total) * 100);
    track.hidden = false;
    track.setAttribute("aria-valuenow", pct);
    fill.style.width = pct + "%";
    statusEl.textContent = `${pct} % hochgeladen (${mb(sent)} von ${mb(total)}). Seite bitte offen lassen.`;
  }

  function renderList() {
    list.textContent = "";
    videos.forEach((v) => {
      const li = document.createElement("li");
      const prev = document.createElement("video");
      prev.src = v.previewUrl;
      prev.muted = true;
      prev.playsInline = true;
      prev.preload = "metadata";
      prev.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "vu-name";
      name.textContent = v.file.name;
      const size = document.createElement("small");
      size.textContent = mb(v.file.size);
      name.appendChild(size);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "vu-close";
      del.textContent = "×";
      del.setAttribute("aria-label", v.file.name + " entfernen");
      del.addEventListener("click", () => {
        URL.revokeObjectURL(v.previewUrl);
        videos = videos.filter((x) => x !== v);
        renderList();
      });
      li.append(prev, name, del);
      list.appendChild(li);
    });
  }

  function addFiles(files) {
    showError("");
    for (const file of Array.from(files)) {
      const mime = /^video\//.test(file.type) ? file.type.split(";")[0] : TYPES[file.name.split(".").pop().toLowerCase()];
      if (!mime) { showError(`„${file.name}“ ist kein Video.`); continue; }
      if (!file.size) { showError(`„${file.name}“ ist leer.`); continue; }
      if (file.size > MAX_VIDEO_MB * 1048576) { showError(`„${file.name}“ ist größer als ${MAX_VIDEO_MB} MB.`); continue; }
      if (videos.length >= MAX_VIDEOS) { showError(`Maximal ${MAX_VIDEOS} Videos auf einmal.`); break; }
      videos.push({ file, mime, previewUrl: URL.createObjectURL(file), uploadId: null, next: 0, done: false });
    }
    renderList();
  }

  fileInput.addEventListener("change", () => { addFiles(fileInput.files); fileInput.value = ""; });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    if (!busy && !session) addFiles(e.dataTransfer.files);
  });

  // ---------- Server ----------
  async function api(action, payload) {
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // vermeidet CORS-Preflight
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await res.json();
    if (data && data.error) {
      const old = action.startsWith("pubVideo") && /Zugangscode/.test(data.error); // alter Code.gs kennt die Aktion nicht
      const err = new Error(old ? "Der Video-Upload ist auf dem Server noch nicht freigeschaltet." : data.error);
      err.server = true;
      throw err;
    }
    return data;
  }

  // Bei Verbindungsproblemen mit Pausen wiederholen, klare Absagen sofort melden
  async function withRetry(fn) {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (err) {
        if (err.server) throw err;
        if (i >= RETRY_WAITS.length) throw new Error("Keine Verbindung. Tippe auf „Weiter hochladen“, es geht an derselben Stelle weiter.");
        statusEl.textContent = "Verbindung unterbrochen, neuer Versuch …";
        await new Promise((r) => setTimeout(r, RETRY_WAITS[i]));
      }
    }
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(",")[1]);
      r.onerror = () => {
        const err = new Error("Das Video konnte nicht gelesen werden. Bitte neu auswählen.");
        err.server = true; // Wiederholen hilft hier nicht
        reject(err);
      };
      r.readAsDataURL(blob);
    });
  }

  async function uploadVideo(v) {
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
      }));
      v.next = res.next;
      v.done = !!res.done;
      showProgress();
      // Drive nimmt gerade nichts an: kurz warten, nicht endlos weiterprobieren
      if (!v.done && v.next <= before) {
        if (++stuck > RETRY_WAITS.length) throw new Error("Google Drive antwortet gerade nicht. Bitte gleich noch einmal versuchen.");
        await new Promise((r) => setTimeout(r, RETRY_WAITS[stuck - 1]));
      } else {
        stuck = 0;
      }
    }
  }

  // ---------- Prüfen & Absenden ----------
  function contactProblem(c) {
    const phone = /^\+?\d{7,15}$/.test(c.messengerHandle.replace(/[\s()\/.-]/g, ""));
    if (!c.email && !c.messengerType && !c.messengerHandle) return "Bitte E-Mail oder Messenger angeben.";
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email)) return "Die E-Mail-Adresse sieht nicht richtig aus.";
    if (!c.messengerType && !c.messengerHandle) return "";
    if (!c.messengerType || !c.messengerHandle) return "Bitte Messenger und Nummer oder Name zusammen angeben.";
    if (c.messengerType === "Telegram" && /^@?[A-Za-z0-9_]{4,32}$/.test(c.messengerHandle)) return "";
    return phone ? "" : "Bitte die Handynummer mit Vorwahl angeben, z. B. +49 170 1234567.";
  }

  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock.request("screen"); } catch (e) { /* nicht verfügbar */ }
  }
  document.addEventListener("visibilitychange", () => {
    if (busy && document.visibilityState === "visible") keepAwake();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    showError("");

    const val = (n) => form.elements[n].value.trim();
    const contact = {
      name: val("name"), email: val("email"),
      messengerType: val("messengerType"), messengerHandle: val("messengerHandle"),
    };
    const problem = !videos.length ? "Bitte zuerst ein Video auswählen."
      : contactProblem(contact)
      || (form.querySelectorAll('input[type="checkbox"]:not(:checked)').length ? "Bitte alle drei Punkte bestätigen." : "");
    if (problem) { showError(problem); return; }

    busy = true;
    fields.disabled = true;
    sendBtn.disabled = true;
    sendBtn.textContent = "Lädt hoch …";
    showProgress();
    keepAwake();

    try {
      if (!session) {
        const init = await api("pubInit", { contact, website: val("website") });
        session = { submissionId: init.submissionId, token: init.token };
      }
      for (const v of videos) if (!v.done) await uploadVideo(v);
      statusEl.textContent = "Fast fertig …";
      const notes = "Video-Upload (" + videos.length + ")" + (val("notes") ? ": " + val("notes") : "");
      const fin = await withRetry(() => api("pubFinalize", { ...session, formData: { notes } }));
      $(".vu-ref").textContent = fin.ref;
      form.hidden = true;
      done.hidden = false;
      done.querySelector("button").focus();
    } catch (err) {
      if (err.server && /abgelaufen|abgebrochen/.test(err.message)) {
        session = null;
        videos.forEach((v) => Object.assign(v, { uploadId: null, next: 0, done: false }));
      }
      showError(err.server || session ? err.message.replace("Failed to fetch", "Keine Verbindung.") : "Keine Verbindung. Bitte noch einmal versuchen.");
      statusEl.textContent = "";
      sendBtn.textContent = session ? "Weiter hochladen" : "Video absenden";
      fields.disabled = !!session; // Anfrage läuft schon: Angaben nicht mehr ändern
    } finally {
      busy = false;
      sendBtn.disabled = false;
      if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    }
  });

  // ---------- Öffnen & Schließen ----------
  function reset() {
    videos.forEach((v) => URL.revokeObjectURL(v.previewUrl));
    videos = [];
    session = null;
    form.reset();
    renderList();
    showError("");
    form.hidden = false;
    done.hidden = true;
    fields.disabled = false;
    track.hidden = true;
    statusEl.textContent = "";
    sendBtn.textContent = "Video absenden";
  }

  function open() {
    if (!done.hidden) reset();
    if (!dlg.open) dlg.showModal();
  }

  function close() {
    if (busy) { showError("Der Upload läuft noch. Bitte kurz warten."); return; }
    dlg.close();
  }

  dlg.addEventListener("cancel", (e) => { if (busy) { e.preventDefault(); close(); } });
  dlg.addEventListener("close", () => {
    if (location.hash === "#video") history.replaceState(null, "", location.pathname + location.search);
  });
  dlg.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  document.querySelectorAll("[data-video-upload]").forEach((b) => b.addEventListener("click", open));
  window.addEventListener("beforeunload", (e) => { if (busy) e.preventDefault(); });
  window.addEventListener("hashchange", () => { if (location.hash === "#video") open(); });
  if (location.hash === "#video") open();
})();
