/* Sneaks4Seek – Onboarding-Formular (öffentlich, ohne Zugangscode)
   Kontakt-Pflicht (E-Mail oder Messenger), Datei-Validierung/-Vorschau,
   Upload- und Submit-Flow gegen apps-script/Code.gs + Video.gs.
   Braucht vorher api.js und upload-core.js. */
(function () {
  "use strict";

  const MAX_IMAGES = 10;
  const MAX_IMAGE_MB = 20;   // pro Bild (vor dem Verkleinern)
  const IMAGE_MAX_PX = 1600; // längste Seite nach dem Verkleinern

  const { MAX_VIDEOS, MAX_VIDEO_MB, api, withRetry, toBase64, sendVideo, resetVideo, isExpired, videoType } = window.S4SUpload;

  let session = null;     // { submissionId, token }, bleibt nach einer Unterbrechung erhalten
  let sessionFor = "";    // Kontakt, für den die Anfrage angelegt wurde
  let busy = false;
  let images = [];
  let videos = [];

  const $ = (id) => document.getElementById(id);

  // ---------- Datei-Helfer ----------
  // Bilder vor dem Upload verkleinern (schnellerer Upload am Handy). Bei Problemen
  // (z. B. HEIC) wird das Original unverändert hochgeladen.
  function resizeImage(file) {
    return new Promise((resolve) => {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { resolve(file); return; }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, IMAGE_MAX_PX / Math.max(img.width, img.height));
        if (scale === 1 && file.size < 1.5 * 1024 * 1024) { resolve(file); return; }
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (!blob) { resolve(file); return; }
          const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
          resolve(new File([blob], name, { type: "image/jpeg" }));
        }, "image/jpeg", 0.85);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  function showUploadError(msg) {
    const el = $("upload-error");
    el.textContent = msg;
    el.classList.add("show");
    setTimeout(() => el.classList.remove("show"), 4000);
  }

  function renderThumbs(list, container, kind) {
    container.innerHTML = "";
    list.forEach((entry, i) => {
      const div = document.createElement("div");
      div.className = "thumb" + (kind === "video" ? " video" : "");
      if (kind === "image") {
        const img = document.createElement("img");
        img.src = entry.previewUrl;
        div.appendChild(img);
      } else {
        div.textContent = entry.file.name;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "remove";
      btn.textContent = "×";
      btn.addEventListener("click", () => {
        if (busy) return;
        list.splice(i, 1);
        renderThumbs(list, container, kind);
      });
      div.appendChild(btn);
      container.appendChild(div);
    });
  }

  function handleFiles(fileList, list, container, kind, maxCount, maxMb) {
    if (busy) return;
    const incoming = Array.from(fileList);
    for (const file of incoming) {
      if (list.length >= maxCount) {
        showUploadError(`Maximal ${maxCount} ${kind === "image" ? "Bilder" : "Videos"} erlaubt.`);
        break;
      }
      if (file.size > maxMb * 1024 * 1024) {
        showUploadError(`"${file.name}" ist größer als ${maxMb} MB.`);
        continue;
      }
      const mime = kind === "video" ? videoType(file) : file.type;
      if (kind === "video" && (!mime || !file.size)) {
        showUploadError(`"${file.name}" ist kein lesbares Video.`);
        continue;
      }
      const entry = { file, mime, uploadId: null, next: 0, done: false, previewUrl: kind === "image" ? URL.createObjectURL(file) : null };
      list.push(entry);
    }
    renderThumbs(list, container, kind);
  }

  const imageInput = $("image-input");
  const videoInput = $("video-input");
  const imageBox = $("image-box");
  const videoBox = $("video-box");
  const imageThumbs = $("image-thumbs");
  const videoThumbs = $("video-thumbs");

  imageBox.addEventListener("click", () => imageInput.click());
  videoBox.addEventListener("click", () => videoInput.click());

  imageInput.addEventListener("change", (e) => {
    handleFiles(e.target.files, images, imageThumbs, "image", MAX_IMAGES, MAX_IMAGE_MB);
    imageInput.value = "";
  });
  videoInput.addEventListener("change", (e) => {
    handleFiles(e.target.files, videos, videoThumbs, "video", MAX_VIDEOS, MAX_VIDEO_MB);
    videoInput.value = "";
  });

  // ---------- Kontakt: E-Mail ODER Messenger ----------
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const contactError = $("contact-error");
  const messengerType = $("messenger-type");
  const messengerHandle = $("messenger-handle");

  function isPhone(s) {
    return /^\+?\d{7,15}$/.test(String(s).replace(/[\s()\/.-]/g, ""));
  }

  function validateContact() {
    const email = $("email").value.trim();
    const type = messengerType.value;
    const handle = messengerHandle.value.trim();

    if (!email && !type && !handle) return "Bitte E-Mail oder Messenger angeben, eins davon ist Pflicht.";
    if (email && !EMAIL_RE.test(email)) return "Die E-Mail-Adresse sieht nicht richtig aus.";
    if (type || handle) {
      if (!type || !handle) return "Bitte Messenger und Nummer oder Name zusammen angeben.";
      const ok = type === "Telegram"
        ? (/^@?[A-Za-z0-9_]{4,32}$/.test(handle) || isPhone(handle))
        : isPhone(handle);
      if (!ok) {
        return type === "Telegram"
          ? "Bitte @Name (mind. 4 Zeichen) oder Handynummer angeben."
          : "Bitte die Handynummer mit Vorwahl angeben, z. B. +49 170 1234567.";
      }
    }
    return "";
  }

  messengerType.addEventListener("change", () => {
    messengerHandle.placeholder = messengerType.value === "Telegram"
      ? "@name oder Handynummer"
      : "z. B. +49 170 1234567";
  });

  // ---------- Submit-Flow ----------
  const form = $("onboarding-form");
  const submitBtn = $("submit-btn");
  const progressTrack = $("progress-track");
  const progressFill = $("progress-fill");
  const statusMsg = $("status-msg");
  const submitError = $("submit-error");

  function setProgress(pct, text) {
    progressTrack.style.display = "block";
    progressFill.style.width = pct + "%";
    statusMsg.textContent = text || "";
  }

  function showThanks(ref, contact) {
    const via = [];
    if (contact.email) via.push("per E-Mail");
    if (contact.messengerType) via.push("per " + contact.messengerType);
    $("thanks-text").textContent =
      "Wir haben deine Fotos und Angaben erhalten und melden uns " + via.join(" oder ") +
      " mit Angebot und Abholung.";
    $("thanks-ref").textContent = ref;
    const tag = $("ref-tag");
    if (tag) tag.textContent = "Ref: " + ref;
    form.style.display = "none";
    $("thanks").style.display = "block";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submitError.classList.remove("show");
    contactError.classList.remove("show");

    const contactMsg = validateContact();
    if (contactMsg) {
      contactError.textContent = contactMsg;
      contactError.classList.add("show");
      contactError.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!images.length) {
      showUploadError("Bitte mindestens ein Foto hinzufügen.");
      imageBox.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const fd = Object.fromEntries(new FormData(form).entries());
    const contact = {
      name: (fd.name || "").trim(),
      email: (fd.email || "").trim(),
      messengerType: fd.messenger_type || "",
      messengerHandle: (fd.messenger_handle || "").trim(),
    };
    const details = {
      brand: fd.brand || "",
      model: fd.model || "",
      size: fd.size || "",
      price: fd.price || "",
      condition: fd.condition || "",
      notes: fd.notes || "",
    };

    busy = true;
    submitBtn.disabled = true;
    setProgress(3, "Sende Anfrage…");

    // Fortschritt nach Datenmenge, damit ein langes Video nicht bei einer Zahl stehen bleibt
    const all = [...images, ...videos];
    const total = all.reduce((n, e) => n + e.file.size, 0) || 1;
    const showSent = () => {
      const sent = all.reduce((n, e) => n + (e.done ? e.file.size : e.next), 0);
      const count = all.filter((e) => e.done).length;
      setProgress(5 + (sent / total) * 88, `${count} von ${all.length} Dateien fertig (${Math.floor((sent / total) * 100)} %)…`);
    };
    const showWaiting = () => { statusMsg.textContent = "Verbindung unterbrochen, neuer Versuch…"; };
    const startOver = () => { session = null; all.forEach(resetVideo); };

    try {
      if (session && sessionFor !== JSON.stringify(contact)) startOver(); // Kontakt wurde geändert
      if (!session) {
        const init = await api("pubInit", { contact, website: fd.website || "" });
        session = { submissionId: init.submissionId, token: init.token };
        sessionFor = JSON.stringify(contact);
      }
      showSent();
      for (const entry of images) {
        if (entry.done) continue;
        const file = await resizeImage(entry.file);
        const base64 = await toBase64(file);
        await withRetry(() => api("pubUpload", {
          ...session,
          file: { filename: file.name, mimeType: file.type || "image/jpeg", base64, kind: "image" },
        }), showWaiting);
        entry.done = true;
        showSent();
      }
      for (const entry of videos) await sendVideo(session, entry, showSent, showWaiting);

      setProgress(95, "Schließe Anfrage ab…");
      const fin = await withRetry(() => api("pubFinalize", { ...session, formData: details }), showWaiting);
      setProgress(100, "Fertig!");
      showThanks(fin.ref, contact);
    } catch (err) {
      if (isExpired(err)) startOver();
      progressTrack.style.display = "none";
      statusMsg.textContent = "";
      submitError.textContent = "Senden fehlgeschlagen: " + err.message.replace("Failed to fetch", "Keine Verbindung.");
      submitError.classList.add("show");
    } finally {
      busy = false;
      submitBtn.disabled = false;
    }
  });

  window.addEventListener("beforeunload", (e) => { if (busy) e.preventDefault(); });
})();
