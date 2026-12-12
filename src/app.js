(() => {
  const desktop = window.zyncloudDesktop || null;
  const isDesktop = Boolean(desktop && desktop.isDesktop);

  // ---------- Unified Telegram Account Transport (Electron IPC + Web Bridge) ----------
  async function apiJson(url, method = "GET", body = null) {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    if (body !== null) opts.body = JSON.stringify(body);
    const resp = await fetch(url, opts);
    return resp.json();
  }

  const tgApi = {
    status: () => (isDesktop ? desktop.tgStatus() : apiJson("/api/tg/status")),
    sendCode: (payload) => (isDesktop ? desktop.tgSendCode(payload) : apiJson("/api/tg/send-code", "POST", payload)),
    signIn: (payload) => (isDesktop ? desktop.tgSignIn(payload) : apiJson("/api/tg/sign-in", "POST", payload)),
    logout: () => (isDesktop ? desktop.tgLogout() : apiJson("/api/tg/logout", "POST", {})),
    upload: (payload) => (isDesktop ? desktop.tgUploadSaved(payload) : apiJson("/api/tg/upload", "POST", payload)),
    list: () => (isDesktop ? desktop.tgListSaved() : apiJson("/api/tg/list")),
    download: (messageId) => (isDesktop ? desktop.tgDownloadSaved(messageId) : apiJson("/api/tg/download", "POST", { messageId })),
  };

  // ---------- State & Storage ----------
  const META_KEY = "zyncloud_meta_v3";
  const PREFS_KEY = "zyncloud_prefs_v3";

  const THEMES = [
    { id: "clean-light", shortLabel: "Light", name: "Crisp Light" },
    { id: "studio-dark", shortLabel: "Dark", name: "Studio Dark" },
    { id: "midnight-blue", shortLabel: "Midnight", name: "Midnight Blue" },
  ];

  const DEFAULT_FOLDERS = [
    { id: "all", name: "My Drive", system: true },
    { id: "recent", name: "Recent", system: true },
    { id: "starred", name: "Starred", system: true },
    { id: "shared", name: "Shared Links", system: true },
    { id: "docs", name: "Documents", system: false },
    { id: "media", name: "Photos & Media", system: false },
    { id: "backups", name: "Desktop Sync", system: false },
    { id: "trash", name: "Trash", system: true },
  ];

  let state = loadMeta();
  let prefs = loadPrefs();
  let currentTab = "overview";
  let currentFolder = "all";
  let currentTypeFilter = "all";
  let currentGalleryFilter = "all";
  let currentViewMode = "grid"; // grid | list
  let heroFilter = "all";
  let syncLogs = [];
  let tgAccountState = { connected: false, user: null, apiId: "" };
  const selectedIds = new Set();
  let openPopoverId = null;

  function loadMeta() {
    try {
      const parsed = JSON.parse(localStorage.getItem(META_KEY) || "null");
      if (parsed && Array.isArray(parsed.files) && Array.isArray(parsed.folders)) {
        return parsed;
      }
    } catch {}
    return { folders: [...DEFAULT_FOLDERS], files: [] };
  }

  function saveMeta() {
    localStorage.setItem(META_KEY, JSON.stringify(state));
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
      if (p) return p;
    } catch {}
    return {
      theme: "clean-light",
      tgApiId: "",
      tgPhone: "",
      tgOnlyMode: true,
      minimizeToTray: true,
      launchAtLogin: false,
    };
  }

  function savePrefs() {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }

  // ---------- Local IndexedDB Cache / Desktop Blobs ----------
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("zyncloud_blobs_v3", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("blobs")) {
          req.result.createObjectStore("blobs");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function putBlob(id, base64) {
    if (isDesktop) {
      await desktop.saveBlob(id, base64);
      return;
    }
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("blobs", "readwrite");
      tx.objectStore("blobs").put(base64, id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getLocalBlob(id) {
    if (isDesktop) return await desktop.readBlob(id);
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("blobs", "readonly");
      const req = tx.objectStore("blobs").get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function removeBlob(id) {
    if (isDesktop) {
      await desktop.deleteBlob(id);
      return;
    }
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction("blobs", "readwrite");
      tx.objectStore("blobs").delete(id);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  async function getFileBase64(f) {
    const local = await getLocalBlob(f.id);
    if (local) return local;
    if (f.tgMessageId) {
      const res = await tgApi.download(f.tgMessageId);
      if (res && res.ok && res.base64) {
        if (!prefs.tgOnlyMode) await putBlob(f.id, res.base64);
        return res.base64;
      }
    }
    return null;
  }

  // ---------- Helpers ----------
  function uid() {
    return "zc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function fmtBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
  }

  function detectCategory(name, mime) {
    const ext = (name.split(".").pop() || "").toLowerCase();
    if ((mime && mime.startsWith("image/")) || ["png", "jpg", "jpeg", "webp", "svg", "gif"].includes(ext)) return "image";
    if ((mime && mime.startsWith("video/")) || ["mp4", "webm", "mov", "mkv"].includes(ext)) return "video";
    if ((mime && mime.startsWith("audio/")) || ["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) return "audio";
    if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) return "archive";
    return "document";
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  async function sha256Hex(uint8) {
    const digest = await crypto.subtle.digest("SHA-256", uint8);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function deriveAesKey(passphrase, salt) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function encryptBase64(plainB64, passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(passphrase, salt);
    const plain = base64ToUint8(plainB64);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
    const combined = new Uint8Array(salt.length + iv.length + cipher.length);
    combined.set(salt, 0);
    combined.set(iv, 16);
    combined.set(cipher, 28);
    return arrayBufferToBase64(combined.buffer);
  }

  async function decryptBase64(packedB64, passphrase) {
    const all = base64ToUint8(packedB64);
    const salt = all.slice(0, 16);
    const iv = all.slice(16, 28);
    const cipher = all.slice(28);
    const key = await deriveAesKey(passphrase, salt);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
    return arrayBufferToBase64(plain);
  }

  function showToast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove("show"), 3000);
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function formatAccountName(user) {
    if (!user) return "";
    const full = `${user.firstName || ""} ${user.lastName || ""}`.trim();
    if (full) return full;
    if (user.username) return `@${user.username}`;
    return user.phone || "Telegram User";
  }

  // ---------- Optional Starter Samples (User-Triggered Only) ----------
  async function loadStarterSamples() {
    const svgBanner = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="800" height="450">
      <defs>
        <linearGradient id="g1" x1="0" y1="0" x2="800" y2="450" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#0D44E8"/>
          <stop offset="55%" stop-color="#174EF2"/>
          <stop offset="100%" stop-color="#0F0F12"/>
        </linearGradient>
      </defs>
      <rect width="800" height="450" fill="url(#g1)"/>
      <circle cx="630" cy="120" r="145" fill="#42AEF7" fill-opacity="0.25"/>
      <rect x="70" y="90" width="660" height="270" rx="24" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>
      <text x="115" y="190" fill="#ffffff" font-family="sans-serif" font-size="44" font-weight="700">ZynCloud Drive</text>
      <text x="115" y="242" fill="rgba(255,255,255,0.84)" font-family="sans-serif" font-size="22">Stored inside your Telegram Saved Messages · AES-256-GCM Ready</text>
      <rect x="115" y="280" width="230" height="40" rx="12" fill="#ffffff"/>
      <text x="142" y="306" fill="#0D44E8" font-family="sans-serif" font-size="16" font-weight="700">Unlimited Cloud Ready</text>
    </svg>`;

    const readmeTxt = `# ZynCloud Drive Guide\n\n- Storage Backend: Your Connected Telegram Account (Saved Messages)\n- Optional Encryption: Client-side WebCrypto AES-256-GCM\n- Developer: Praneeth Reddy Illuru\n`;

    const items = [
      {
        name: "zyncloud-welcome-card.svg",
        mime: "image/svg+xml",
        folderId: "media",
        starred: true,
        b64: btoa(unescape(encodeURIComponent(svgBanner))),
      },
      {
        name: "drive-welcome-note.md",
        mime: "text/markdown",
        folderId: "docs",
        starred: true,
        b64: btoa(unescape(encodeURIComponent(readmeTxt))),
      },
    ];

    for (const item of items) {
      await ingestFilePayload({
        name: item.name,
        mime: item.mime,
        base64: item.b64,
        folderId: item.folderId,
        starred: item.starred,
      });
    }
    renderAll();
    showToast("Loaded 2 starter sample files.");
  }

  // ---------- Animated Theme & Navigation ----------
  function applyTheme(themeId, announce = false) {
    const valid = THEMES.find((t) => t.id === themeId) || THEMES[0];
    prefs.theme = valid.id;
    document.documentElement.setAttribute("data-theme", valid.id);

    const lbl = document.getElementById("themeToggleLabel");
    const btn = document.getElementById("themeToggleBtn");
    if (lbl) lbl.textContent = valid.shortLabel;
    if (btn) btn.title = `Theme: ${valid.name} (click to switch)`;

    savePrefs();
    if (announce) showToast(`Theme: ${valid.name}`);
  }

  function cycleTheme() {
    const idx = THEMES.findIndex((t) => t.id === prefs.theme);
    const next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next.id, true);
  }

  function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll(".cs-nav-tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === tab));
    document.querySelectorAll(".view-panel").forEach((el) => el.classList.toggle("active", el.id === `view-${tab}`));
    renderAll();
    if (window.scrollY > 40) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  // ---------- Telegram Single-Account State & Auth UI ----------
  function syncTelegramInputs() {
    const apiEl = document.getElementById("tgApiIdInput");
    const phoneEl = document.getElementById("tgPhoneInput");
    const onlyChecks = [
      document.getElementById("tgOnlyModeCheck"),
      document.getElementById("settingsTgOnlyCheck"),
      document.getElementById("tgAccountOnlyModalCheck"),
    ];
    if (apiEl && !apiEl.value && (tgAccountState.apiId || prefs.tgApiId)) apiEl.value = tgAccountState.apiId || prefs.tgApiId;
    if (phoneEl && !phoneEl.value && prefs.tgPhone) phoneEl.value = prefs.tgPhone;
    onlyChecks.forEach((chk) => {
      if (chk) chk.checked = prefs.tgOnlyMode !== false;
    });
  }

  function setTgOnlyMode(val) {
    prefs.tgOnlyMode = Boolean(val);
    savePrefs();
    syncTelegramInputs();
  }

  function updateTelegramUI() {
    const navBtn = document.getElementById("tgAccountBtn");
    const navLbl = document.getElementById("tgAccountBtnLabel");
    const heroLbl = document.getElementById("heroConnectTgLabel");
    const bentoBadge = document.getElementById("bentoTgBadge");
    const bentoBtn = document.getElementById("bentoConnectTgBtn");
    const settingsBox = document.getElementById("settingsTgAccountSummary");
    const tierEl = document.getElementById("sidebarCloudTier");
    const storageLblEl = document.getElementById("sidebarStorageLabel");
    const banner = document.getElementById("driveAccountBanner");
    const bannerText = document.getElementById("driveBannerText");
    const bannerBtn = document.getElementById("driveBannerAuthBtn");
    const connectedCard = document.getElementById("tgAccountConnectedCard");
    const loginForm = document.getElementById("tgAccountLoginForm");

    const hasAccount = Boolean(tgAccountState.connected && tgAccountState.user);
    const accName = formatAccountName(tgAccountState.user);
    const accHandle = tgAccountState.user?.username ? `@${tgAccountState.user.username}` : "";

    if (hasAccount) {
      navBtn.classList.add("connected");
      navLbl.textContent = accName;
      heroLbl.textContent = `Account: ${accName}`;
      bentoBadge.textContent = accName;
      bentoBadge.classList.add("online");
      bentoBtn.textContent = "Manage Telegram Storage →";
      settingsBox.innerHTML = `<strong style="color:var(--success);">● Signed in as ${escapeHtml(accName)}</strong> ${accHandle ? `(${escapeHtml(accHandle)})` : ""} · <span class="mono">${escapeHtml(tgAccountState.user.phone || "")}</span><br/>All uploaded files store inside this Telegram account's <strong>Saved Messages</strong>.`;

      if (storageLblEl) storageLblEl.textContent = "Telegram Cloud";
      if (tierEl) tierEl.textContent = `${accName} · Unlimited Telegram`;

      if (banner) {
        banner.classList.add("connected");
        bannerText.innerHTML = `Signed in as <strong>${escapeHtml(accName)}</strong> ${accHandle ? `(${escapeHtml(accHandle)})` : ""} · Storing data directly in your Telegram Saved Messages`;
        bannerBtn.textContent = "Manage Account";
      }
    } else {
      navBtn.classList.remove("connected");
      navLbl.textContent = "Connect Telegram";
      heroLbl.textContent = "Connect Telegram Account";
      bentoBadge.textContent = "Not Connected";
      bentoBadge.classList.remove("online");
      bentoBtn.textContent = "Sign In to Telegram →";
      settingsBox.textContent = "Not connected yet. Sign in with Phone + OTP to store all your files inside your own Telegram account.";

      if (storageLblEl) storageLblEl.textContent = "Drive Storage";
      if (tierEl) tierEl.textContent = "Connect Telegram · Unlimited Free Storage";

      if (banner) {
        banner.classList.remove("connected");
        bannerText.textContent = "Connect your Telegram account so every file is stored cleanly inside your own Saved Messages.";
        bannerBtn.textContent = "Connect Telegram";
      }
    }

    if (connectedCard && loginForm) {
      connectedCard.style.display = hasAccount ? "block" : "none";
      loginForm.style.display = hasAccount ? "none" : "block";
      if (hasAccount) {
        document.getElementById("tgConnectedIdentity").textContent = accName;
        document.getElementById("tgConnectedSub").textContent = `${accHandle ? accHandle + " · " : ""}${tgAccountState.user.phone || ""} · Saved Messages ("me")`;
      }
    }
  }

  async function refreshTgStatus() {
    try {
      const res = await tgApi.status();
      tgAccountState = res || { connected: false, user: null };
    } catch {
      tgAccountState = { connected: false, user: null };
    }
    updateTelegramUI();
  }

  function openTgAuthModal() {
    syncTelegramInputs();
    updateTelegramUI();
    document.getElementById("tgAuthModal").classList.add("open");
  }

  function closeTgAuthModal() {
    document.getElementById("tgAuthModal").classList.remove("open");
  }

  async function loadSavedMessagesIntoModal() {
    const listEl = document.getElementById("tgSavedList");
    if (!tgAccountState.connected) {
      openTgAuthModal();
      return;
    }
    listEl.innerHTML = `<div style="font-size:12px; color:var(--ink-muted);">Fetching files from ${escapeHtml(formatAccountName(tgAccountState.user))}'s Saved Messages...</div>`;
    const res = await tgApi.list();
    if (!res.ok) {
      listEl.innerHTML = `<div style="font-size:12px; color:var(--danger);">${escapeHtml(res.error || "Could not list Saved Messages.")}</div>`;
      return;
    }
    if (!res.items.length) {
      listEl.innerHTML = `<div style="font-size:12px; color:var(--ink-muted);">No documents found in recent Saved Messages.</div>`;
      return;
    }
    listEl.innerHTML = "";
    for (const item of res.items) {
      const existsInDrive = state.files.some((f) => !f.trashed && f.tgMessageId === item.messageId);
      const row = document.createElement("div");
      row.style.cssText = "display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 10px; border-radius:10px; background:var(--surface); border:1px solid var(--ring);";
      row.innerHTML = `
        <div style="min-width:0;">
          <div style="font-size:12.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(item.name)}</div>
          <div class="mono" style="font-size:11px; color:var(--ink-muted);">${fmtBytes(item.size)} · Msg #${item.messageId}</div>
        </div>
        <button type="button" class="mini-btn act-import" ${existsInDrive ? "disabled" : ""}>${existsInDrive ? "In Drive ✓" : "Sync to Drive"}</button>
      `;
      row.querySelector(".act-import")?.addEventListener("click", async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = "Syncing...";
        const dl = await tgApi.download(item.messageId);
        if (!dl.ok) {
          btn.disabled = false;
          btn.textContent = "Retry";
          showToast(dl.error || "Failed to fetch file.");
          return;
        }
        await ingestFilePayload({
          name: item.name,
          mime: item.mimeType,
          size: item.size,
          base64: dl.base64,
          tgMessageId: item.messageId,
          preMirrored: true,
          skipUpload: true,
        });
        btn.textContent = "In Drive ✓";
        renderAll();
        showToast(`Synced ${item.name} into My Drive!`);
      });
      listEl.appendChild(row);
    }
  }

  // ---------- Upload directly to Connected Telegram Account ----------
  async function uploadRecordToTelegram(fileRecord, base64Data) {
    if (!tgAccountState.connected) return false;
    try {
      const uploadName = fileRecord.encrypted ? `${fileRecord.name}.zyncloud` : fileRecord.name;
      const res = await tgApi.upload({
        name: uploadName,
        base64: base64Data,
        caption: `ZynCloud · ${fileRecord.name}`,
      });
      if (res && res.ok) {
        fileRecord.telegramMirrored = true;
        fileRecord.tgMessageId = res.messageId || null;
        if (prefs.tgOnlyMode !== false) {
          fileRecord.cloudOnly = true;
          await removeBlob(fileRecord.id);
        }
        saveMeta();
        return true;
      }
    } catch {
      // keep local copy as fallback if upload fails
    }
    return false;
  }

  // ---------- Ingestion ----------
  async function ingestFilePayload({ name, mime, base64, size, sha256, folderId = null, starred = false, tgMessageId = null, preMirrored = false, skipUpload = false }) {
    const bytes = base64ToUint8(base64);
    const hash = sha256 || (await sha256Hex(bytes));
    const targetFolder = folderId || (["all", "recent", "starred", "shared", "trash"].includes(currentFolder) ? "docs" : currentFolder);

    const existing = state.files.find((f) => f.sha256 === hash && !f.trashed);
    if (existing) {
      showToast(`Skipped duplicate (SHA-256 match): ${name}`);
      return existing;
    }

    const id = uid();
    const rec = {
      id,
      name,
      mime: mime || "application/octet-stream",
      category: detectCategory(name, mime),
      size: size || bytes.length,
      sha256: hash,
      folderId: targetFolder,
      starred: Boolean(starred),
      shared: false,
      encrypted: false,
      trashed: false,
      telegramMirrored: Boolean(preMirrored),
      tgMessageId: tgMessageId || null,
      cloudOnly: Boolean(preMirrored && prefs.tgOnlyMode !== false),
      createdAt: Date.now(),
    };

    if (!rec.cloudOnly) {
      await putBlob(id, base64);
    }

    state.files.unshift(rec);
    saveMeta();

    if (!skipUpload && tgAccountState.connected) {
      const uploaded = await uploadRecordToTelegram(rec, base64);
      if (uploaded) {
        syncLogs.unshift(`[${new Date().toLocaleTimeString()}] Stored ${name} in Telegram (${formatAccountName(tgAccountState.user)})`);
      }
    }
    return rec;
  }

  async function handleUploadFlow() {
    if (isDesktop) {
      const picked = await desktop.pickFiles();
      if (!picked.length) return;
      for (const f of picked) {
        await ingestFilePayload(f);
      }
      showToast(
        tgAccountState.connected
          ? `Stored ${picked.length} file(s) in ${formatAccountName(tgAccountState.user)}'s Telegram`
          : `Added ${picked.length} file(s) to Drive`
      );
      if (currentTab === "overview") switchTab("drive");
      else renderAll();
    } else {
      document.getElementById("fileInputHidden").click();
    }
  }

  async function handleWebFileList(fileList) {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    for (const file of arr) {
      const buf = await file.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      await ingestFilePayload({
        name: file.name,
        mime: file.type,
        size: file.size,
        base64: b64,
      });
    }
    showToast(
      tgAccountState.connected
        ? `Uploaded ${arr.length} file(s) directly to Telegram Saved Messages`
        : `Added ${arr.length} file(s) to Drive`
    );
    if (currentTab === "overview") switchTab("drive");
    else renderAll();
  }

  // ---------- ZynCloud Drive Modals (New Note, Rename, Move, Share) ----------
  function openCreateNoteModal() {
    const modal = document.getElementById("previewModal");
    document.getElementById("modalTitle").textContent = "New Cloud Note (.md)";
    const body = document.getElementById("modalBody");
    body.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:10px;">
        <div>
          <label class="field-lbl">Note Title / Filename</label>
          <input id="noteNameInput" class="cs-input" type="text" placeholder="meeting-notes.md" value="cloud-note-${new Date().toISOString().slice(0, 10)}.md" style="width:100%;" />
        </div>
        <div>
          <label class="field-lbl">Content</label>
          <textarea id="noteContentInput" class="cs-input mono" rows="8" style="width:100%; height:auto; padding:12px;" placeholder="# Write your notes here..."></textarea>
        </div>
        <button id="saveNoteBtn" type="button" class="cs-btn cs-btn-sm cs-btn-primary">Save Note to Drive &amp; Telegram</button>
      </div>`;
    modal.classList.add("open");

    body.querySelector("#saveNoteBtn").addEventListener("click", async () => {
      let name = (body.querySelector("#noteNameInput").value || "").trim() || "note.md";
      if (!name.includes(".")) name += ".md";
      const content = body.querySelector("#noteContentInput").value || "";
      const b64 = btoa(unescape(encodeURIComponent(content)));
      await ingestFilePayload({ name, mime: "text/markdown", base64: b64, folderId: "docs" });
      closePreview();
      switchTab("drive");
      showToast(`Saved ${name}${tgAccountState.connected ? " to Telegram" : ""}`);
    });
  }

  function openMoveModal(targets) {
    const customFolders = state.folders.filter((fld) => !fld.system);
    const modal = document.getElementById("previewModal");
    document.getElementById("modalTitle").textContent = `Move ${targets.length} item(s) to folder`;
    const body = document.getElementById("modalBody");
    body.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${customFolders
          .map(
            (fld) => `<button type="button" class="folder-item move-dest-btn" data-dest="${escapeHtml(fld.id)}" style="background:var(--surface-alt);">
              <span>📁 ${escapeHtml(fld.name)}</span>
              <span style="font-size:11px; color:var(--accent);">Move Here</span>
            </button>`
          )
          .join("")}
      </div>`;
    modal.classList.add("open");

    body.querySelectorAll(".move-dest-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const destId = btn.dataset.dest;
        for (const f of targets) f.folderId = destId;
        selectedIds.clear();
        saveMeta();
        closePreview();
        renderAll();
        showToast(`Moved ${targets.length} item(s).`);
      });
    });
  }

  function renameFile(f) {
    const next = prompt("Rename file to:", f.name);
    if (!next || !next.trim() || next.trim() === f.name) return;
    f.name = next.trim();
    f.category = detectCategory(f.name, f.mime);
    saveMeta();
    renderAll();
    showToast(`Renamed to ${f.name}`);
  }

  function shareFile(f) {
    f.shared = true;
    saveMeta();
    const shareText = `ZynCloud File Share\nName: ${f.name}\nSize: ${fmtBytes(f.size)}\nSHA-256: ${f.sha256}\nStorage: ${f.tgMessageId ? `Telegram Saved Messages (#${f.tgMessageId})` : "ZynCloud Drive"}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(shareText).catch(() => {});
    }
    renderAll();
    showToast(`Marked "${f.name}" as Shared & copied link details!`);
  }

  // ---------- Renderers ----------
  function renderHeroBentoCount() {
    const active = state.files.filter((f) => !f.trashed);
    const matching = active.filter((f) => {
      if (heroFilter === "all") return true;
      if (heroFilter === "encrypted") return f.encrypted;
      return f.category === heroFilter;
    });
    const el = document.getElementById("heroBentoCount");
    if (el) {
      const totalSz = fmtBytes(matching.reduce((s, f) => s + f.size, 0));
      el.textContent = `${matching.length} file(s) · ${totalSz} ${tgAccountState.connected ? `in ${formatAccountName(tgAccountState.user)}'s Telegram` : "in Drive"}`;
    }
  }

  function folderIcon(id) {
    if (id === "all") return "🗂";
    if (id === "recent") return "🕒";
    if (id === "starred") return "★";
    if (id === "shared") return "🔗";
    if (id === "trash") return "🗑";
    return "📁";
  }

  function renderFolders() {
    const sidebar = document.getElementById("folderSidebar");
    const activeFiles = state.files.filter((f) => !f.trashed);
    const trashedFiles = state.files.filter((f) => f.trashed);

    sidebar.innerHTML = state.folders
      .map((folder) => {
        let count = 0;
        if (folder.id === "all") count = activeFiles.length;
        else if (folder.id === "recent") count = Math.min(activeFiles.length, 15);
        else if (folder.id === "starred") count = activeFiles.filter((f) => f.starred).length;
        else if (folder.id === "shared") count = activeFiles.filter((f) => f.shared).length;
        else if (folder.id === "trash") count = trashedFiles.length;
        else count = activeFiles.filter((f) => f.folderId === folder.id).length;

        const canDelete = !folder.system && !["docs", "media", "backups"].includes(folder.id);

        return `<div style="display:flex; align-items:center; gap:2px;">
          <button class="folder-item ${currentFolder === folder.id ? "active" : ""}" data-folder="${escapeHtml(folder.id)}">
            <span>${folderIcon(folder.id)} ${escapeHtml(folder.name)}</span>
            <span class="folder-count">${count}</span>
          </button>
          ${canDelete ? `<button type="button" class="mini-btn danger del-folder" data-folder-del="${escapeHtml(folder.id)}" title="Delete folder">×</button>` : ""}
        </div>`;
      })
      .join("");

    sidebar.querySelectorAll(".folder-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentFolder = btn.dataset.folder;
        selectedIds.clear();
        renderDrive();
        renderFolders();
      });
    });

    sidebar.querySelectorAll(".del-folder").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fid = btn.dataset.folderDel;
        state.files.forEach((f) => {
          if (f.folderId === fid) f.folderId = "docs";
        });
        state.folders = state.folders.filter((fld) => fld.id !== fid);
        if (currentFolder === fid) currentFolder = "all";
        saveMeta();
        renderAll();
        showToast("Deleted folder (files moved to Documents).");
      });
    });

    const totalSize = activeFiles.reduce((s, f) => s + f.size, 0);
    document.getElementById("sidebarTotalSize").textContent = fmtBytes(totalSize);
    const bar = document.getElementById("sidebarStorageBar");
    if (bar) {
      bar.style.width = activeFiles.length ? `${Math.min(100, Math.max(12, Math.round((activeFiles.filter((f) => f.telegramMirrored).length / activeFiles.length) * 100)))}%` : "8%";
    }
  }

  function renderBreadcrumbs() {
    const bc = document.getElementById("driveBreadcrumbs");
    const folder = state.folders.find((fld) => fld.id === currentFolder);
    const emptyTrashBtn = document.getElementById("emptyTrashBtn");
    if (emptyTrashBtn) {
      const hasTrash = state.files.some((f) => f.trashed);
      emptyTrashBtn.style.display = currentFolder === "trash" && hasTrash ? "inline-flex" : "none";
    }

    if (!folder || folder.id === "all") {
      bc.innerHTML = `<button type="button" class="crumb-btn current" data-crumb="all">My Drive</button>`;
    } else {
      bc.innerHTML = `
        <button type="button" class="crumb-btn" data-crumb="all">My Drive</button>
        <span>›</span>
        <button type="button" class="crumb-btn current">${escapeHtml(folder.name)}</button>
      `;
      bc.querySelector("[data-crumb='all']")?.addEventListener("click", () => {
        currentFolder = "all";
        renderDrive();
      });
    }
  }

  function renderBulkBar(visibleItems) {
    const bar = document.getElementById("bulkBar");
    const count = selectedIds.size;
    if (!count) {
      bar.style.display = "none";
      return;
    }
    bar.style.display = "flex";
    document.getElementById("bulkCountText").textContent = `${count} selected`;

    const selectedFiles = visibleItems.filter((f) => selectedIds.has(f.id));
    document.getElementById("bulkTrashBtn").textContent = currentFolder === "trash" ? "Delete Forever" : "Move to Trash";
    bar._targets = selectedFiles;
  }

  function renderRecentStrip() {
    const wrap = document.getElementById("recentStripWrap");
    const strip = document.getElementById("recentStrip");
    const recent = state.files.filter((f) => !f.trashed).sort((a, b) => b.createdAt - a.createdAt).slice(0, 4);

    if (currentFolder !== "all" || !recent.length) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "block";
    strip.innerHTML = "";
    for (const f of recent) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "recent-chip";
      chip.innerHTML = `
        <span style="font-size:20px;">${fileIconFor(f)}</span>
        <div style="min-width:0; flex:1;">
          <div style="font-size:12.5px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(f.name)}</div>
          <div style="font-size:11px; color:var(--ink-muted);">${fmtBytes(f.size)} · ${f.telegramMirrored ? "Telegram" : "Local"}</div>
        </div>
      `;
      chip.addEventListener("click", () => openPreview(f));
      strip.appendChild(chip);
    }
  }

  function fileIconFor(f) {
    if (f.encrypted) return "🔒";
    if (f.category === "image") return "🖼";
    if (f.category === "video") return "🎬";
    if (f.category === "audio") return "🎵";
    if (f.category === "archive") return "📦";
    return "📄";
  }

  async function hydrateImageThumb(imgEl, f) {
    if (f.encrypted || f.category !== "image") return;
    const local = await getLocalBlob(f.id);
    if (local) {
      imgEl.src = `data:${f.mime || "image/png"};base64,${local}`;
      return;
    }
    if (f.tgMessageId && f.size < 4 * 1024 * 1024) {
      const b64 = await getFileBase64(f);
      if (b64) imgEl.src = `data:${f.mime || "image/png"};base64,${b64}`;
    }
  }

  function buildFileCard(f, opts = {}) {
    const card = document.createElement("article");
    const isSel = selectedIds.has(f.id);
    card.className = `${opts.listMode ? "file-row" : "file-card"}${isSel ? " selected" : ""}`;

    const cloudBadgeLabel = f.telegramMirrored
      ? f.cloudOnly
        ? "✈ Telegram Only"
        : "✈ Telegram Synced"
      : "Local Cache";

    const menuItemsHtml = `
      <button type="button" class="dropdown-item act-preview">Open / Preview</button>
      <button type="button" class="dropdown-item act-rename">Rename</button>
      <button type="button" class="dropdown-item act-move">Move to Folder</button>
      <button type="button" class="dropdown-item act-share">${f.shared ? "Copy Share Info ✓" : "Share / Copy Info"}</button>
      <button type="button" class="dropdown-item act-star">${f.starred ? "Remove Star" : "Add to Starred"}</button>
      <button type="button" class="dropdown-item act-lock">${f.encrypted ? "Decrypt (AES-256)" : "Encrypt (AES-256)"}</button>
      <button type="button" class="dropdown-item act-tg">Store in Telegram</button>
      <button type="button" class="dropdown-item act-dl">Download</button>
      ${f.trashed ? `<button type="button" class="dropdown-item act-restore">Restore from Trash</button>` : ""}
      <button type="button" class="dropdown-item danger act-del">${f.trashed ? "Delete Forever" : "Move to Trash"}</button>
    `;

    if (opts.listMode) {
      card.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px;">
          <input type="checkbox" class="act-sel" ${isSel ? "checked" : ""} />
          <span style="font-size:18px;">${fileIconFor(f)}</span>
        </div>
        <div class="file-name" style="cursor:pointer;" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
        <div style="font-size:12px; color:var(--ink-muted);">${fmtBytes(f.size)}</div>
        <div style="font-size:11.5px; color:var(--ink-muted);">${f.telegramMirrored ? "✈ Telegram" : "Local"}</div>
        <div class="mono" style="font-size:11px; color:var(--ink-soft);">${escapeHtml(f.sha256.slice(0, 10))}…</div>
        <div class="file-actions" style="position:relative;">
          <button class="mini-btn act-preview">Open</button>
          <button class="mini-btn act-dl">Download</button>
          <button class="file-more-btn act-more" title="More actions">⋮</button>
          <div class="file-popover">${menuItemsHtml}</div>
        </div>`;
    } else {
      card.innerHTML = `
        <div class="file-thumb">
          <input type="checkbox" class="file-select-check act-sel" ${isSel ? "checked" : ""} title="Select file" />
          ${f.category === "image" && !f.encrypted ? `<img alt="${escapeHtml(f.name)}" />` : `<span style="font-size:34px;">${fileIconFor(f)}</span>`}
          ${f.encrypted ? `<span class="file-badge-lock">🔒 AES-256</span>` : ""}
          ${f.telegramMirrored ? `<span class="file-badge-cloud" style="left:auto; right:${f.encrypted ? "82px" : "8px"};">${escapeHtml(cloudBadgeLabel)}</span>` : ""}
        </div>
        <div class="file-card-top-actions">
          <div style="min-width:0; flex:1;">
            <div class="file-name" style="cursor:pointer;" title="${escapeHtml(f.name)}">${f.shared ? "🔗 " : ""}${escapeHtml(f.name)}</div>
            <div class="file-meta">
              <span>${fmtBytes(f.size)} · ${escapeHtml(f.category)}</span>
              <span class="mono">${escapeHtml(f.sha256.slice(0, 7))}</span>
            </div>
          </div>
          <button type="button" class="file-more-btn act-more" title="File options">⋮</button>
          <div class="file-popover">${menuItemsHtml}</div>
        </div>
        <div class="file-actions">
          <button class="mini-btn act-preview">Preview</button>
          <button class="mini-btn act-star">${f.starred ? "★" : "☆"}</button>
          <button class="mini-btn act-dl">Download</button>
          <button class="mini-btn danger act-del">${f.trashed ? "Purge" : "Trash"}</button>
        </div>`;
      const img = card.querySelector("img");
      if (img) void hydrateImageThumb(img, f);
    }

    card.querySelector(".act-sel")?.addEventListener("change", (e) => {
      e.stopPropagation();
      if (e.target.checked) selectedIds.add(f.id);
      else selectedIds.delete(f.id);
      renderDrive();
    });

    const pop = card.querySelector(".file-popover");
    card.querySelector(".act-more")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = pop.classList.contains("open");
      document.querySelectorAll(".file-popover.open").forEach((el) => el.classList.remove("open", "flip-up"));
      document.querySelectorAll(".popover-open").forEach((el) => el.classList.remove("popover-open"));
      if (!wasOpen) {
        const rect = e.currentTarget.getBoundingClientRect();
        if (window.innerHeight - rect.bottom < 300 && rect.top > 300) {
          pop.classList.add("flip-up");
        }
        card.classList.add("popover-open");
        pop.classList.add("open");
        openPopoverId = f.id;
      } else {
        openPopoverId = null;
      }
    });

    card.querySelector(".file-thumb")?.addEventListener("click", (e) => {
      if (e.target.classList.contains("act-sel")) return;
      openPreview(f);
    });
    card.querySelector(".file-name")?.addEventListener("click", () => openPreview(f));
    card.querySelectorAll(".act-preview").forEach((el) => el.addEventListener("click", () => openPreview(f)));
    card.querySelector(".act-rename")?.addEventListener("click", () => renameFile(f));
    card.querySelector(".act-move")?.addEventListener("click", () => openMoveModal([f]));
    card.querySelector(".act-share")?.addEventListener("click", () => shareFile(f));
    card.querySelectorAll(".act-star").forEach((el) =>
      el.addEventListener("click", () => {
        f.starred = !f.starred;
        saveMeta();
        renderAll();
      })
    );
    card.querySelector(".act-lock")?.addEventListener("click", () => toggleEncryptFile(f));
    card.querySelector(".act-tg")?.addEventListener("click", async () => {
      if (!tgAccountState.connected) {
        openTgAuthModal();
        showToast("Sign in to Telegram first to store files in your account.");
        return;
      }
      const b64 = await getFileBase64(f);
      if (!b64) {
        showToast("File data unavailable.");
        return;
      }
      const ok = await uploadRecordToTelegram(f, b64);
      renderAll();
      showToast(ok ? `Stored ${f.name} in ${formatAccountName(tgAccountState.user)}'s Telegram!` : "Upload failed.");
    });
    card.querySelectorAll(".act-dl").forEach((el) => el.addEventListener("click", () => downloadOrSaveFile(f)));
    card.querySelector(".act-restore")?.addEventListener("click", () => {
      f.trashed = false;
      saveMeta();
      renderAll();
      showToast(`Restored ${f.name}`);
    });
    card.querySelectorAll(".act-del").forEach((el) =>
      el.addEventListener("click", async () => {
        if (!f.trashed) {
          f.trashed = true;
          selectedIds.delete(f.id);
          saveMeta();
          showToast(`Moved ${f.name} to Trash`);
        } else {
          state.files = state.files.filter((x) => x.id !== f.id);
          selectedIds.delete(f.id);
          await removeBlob(f.id);
          saveMeta();
          showToast(`Permanently deleted ${f.name}`);
        }
        renderAll();
      })
    );

    return card;
  }

  function renderDrive() {
    renderFolders();
    renderBreadcrumbs();
    renderRecentStrip();

    const container = document.getElementById("filesContainer");
    const q = (document.getElementById("driveSearchInput").value || "").trim().toLowerCase();
    const sort = document.getElementById("driveSortSelect").value;

    let items = state.files.filter((f) => {
      if (currentFolder === "trash") return f.trashed;
      if (f.trashed) return false;
      if (currentFolder === "starred" && !f.starred) return false;
      if (currentFolder === "shared" && !f.shared) return false;
      if (!["all", "recent", "starred", "shared", "trash"].includes(currentFolder) && f.folderId !== currentFolder) return false;
      if (currentTypeFilter !== "all" && f.category !== currentTypeFilter) return false;
      if (q && !f.name.toLowerCase().includes(q) && !f.sha256.toLowerCase().includes(q) && !String(f.tgMessageId || "").includes(q)) return false;
      return true;
    });

    if (sort === "name") items.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "size") items.sort((a, b) => b.size - a.size);
    else items.sort((a, b) => b.createdAt - a.createdAt);

    renderBulkBar(items);

    container.className = currentViewMode === "list" ? "files-list" : "files-grid";
    container.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "panel-card";
      empty.style.cssText = "grid-column:1/-1; text-align:center; padding:38px; color:var(--ink-muted);";
      empty.innerHTML = `
        <div style="font-size:16px; font-weight:700; color:var(--ink); margin-bottom:6px;">
          ${currentFolder === "trash" ? "Trash is empty" : "Your Drive folder is empty (0 B used)"}
        </div>
        <div style="font-size:13px; margin-bottom:16px;">
          ${currentFolder === "trash" ? "Deleted items stay here until purged." : "Upload files, create a Cloud Note, or load 2 optional starter samples to preview features."}
        </div>
        ${currentFolder !== "trash" ? `<div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
          <button type="button" class="cs-btn cs-btn-sm cs-btn-primary" id="emptyUploadBtn">Upload Files</button>
          <button type="button" class="cs-btn cs-btn-sm cs-btn-secondary" id="emptyNoteBtn">+ New Cloud Note</button>
          <button type="button" class="cs-btn cs-btn-sm cs-btn-secondary" id="emptySamplesBtn">Load Starter Samples</button>
        </div>` : ""}
      `;
      container.appendChild(empty);
      empty.querySelector("#emptyUploadBtn")?.addEventListener("click", handleUploadFlow);
      empty.querySelector("#emptyNoteBtn")?.addEventListener("click", openCreateNoteModal);
      empty.querySelector("#emptySamplesBtn")?.addEventListener("click", loadStarterSamples);
      return;
    }

    for (const f of items) container.appendChild(buildFileCard(f, { listMode: currentViewMode === "list" }));
  }

  function renderGallery() {
    const container = document.getElementById("galleryContainer");
    const items = state.files.filter(
      (f) => !f.trashed && ["image", "video", "audio"].includes(f.category) && (currentGalleryFilter === "all" || f.category === currentGalleryFilter)
    );
    container.innerHTML = "";
    if (!items.length) {
      container.innerHTML = `<div class="panel-card" style="grid-column:1/-1; text-align:center; padding:34px; color:var(--ink-muted);">No media items uploaded yet.</div>`;
      return;
    }
    for (const f of items) container.appendChild(buildFileCard(f));
  }

  function renderVault() {
    const container = document.getElementById("vaultContainer");
    const locked = state.files.filter((f) => !f.trashed && f.encrypted);
    container.innerHTML = "";
    if (!locked.length) {
      container.innerHTML = `<div class="panel-card" style="grid-column:1/-1; text-align:center; padding:34px; color:var(--ink-muted);">
        No encrypted items yet. Choose <strong>Encrypt (AES-256)</strong> from any file menu in My Drive.
      </div>`;
      return;
    }
    for (const f of locked) container.appendChild(buildFileCard(f));
  }

  function renderAnalytics() {
    const active = state.files.filter((f) => !f.trashed);
    const totalBytes = active.reduce((s, f) => s + f.size, 0);
    const encCount = active.filter((f) => f.encrypted).length;
    const cloudCount = active.filter((f) => f.telegramMirrored).length;
    const cloudOnlyCount = active.filter((f) => f.cloudOnly).length;

    document.getElementById("analyticsStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-label">Active Files</div><div class="stat-val">${active.length}</div></div>
      <div class="stat-card"><div class="stat-label">Total Volume</div><div class="stat-val">${fmtBytes(totalBytes)}</div></div>
      <div class="stat-card"><div class="stat-label">In Telegram Account</div><div class="stat-val">${cloudCount}</div></div>
      <div class="stat-card"><div class="stat-label">Telegram-Only (0 Disk)</div><div class="stat-val">${cloudOnlyCount}</div></div>
      <div class="stat-card"><div class="stat-label">AES-256 Locked</div><div class="stat-val">${encCount}</div></div>
    `;

    const cats = ["image", "video", "audio", "document", "archive"];
    const rows = cats
      .map((cat) => {
        const sub = active.filter((f) => f.category === cat);
        const bytes = sub.reduce((s, f) => s + f.size, 0);
        const pct = totalBytes > 0 ? Math.round((bytes / totalBytes) * 100) : 0;
        return `<div style="margin-bottom:14px;">
          <div style="display:flex; justify-content:space-between; font-size:13px;">
            <strong style="text-transform:capitalize;">${cat}</strong>
            <span style="color:var(--ink-muted);">${sub.length} file(s) · ${fmtBytes(bytes)} (${pct}%)</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%;"></div></div>
        </div>`;
      })
      .join("");
    document.getElementById("analyticsBreakdownCard").innerHTML = `<h3 style="margin:0 0 14px;">Category Breakdown</h3>${rows}`;
  }

  async function renderSyncView() {
    const rtEl = document.getElementById("syncRuntimeVal");
    const countEl = document.getElementById("syncFoldersCount");
    const listEl = document.getElementById("watchedFoldersList");
    const logEl = document.getElementById("syncLogList");

    if (isDesktop) {
      const info = await desktop.getInfo();
      const folders = info.settings.watchedFolders || [];
      rtEl.textContent = info.platform === "darwin" ? "macOS Native App" : "Windows Native App";
      countEl.textContent = String(folders.length);
      document.getElementById("syncEngineStatus").textContent = info.syncPaused ? "Paused" : "Active";
      listEl.innerHTML = folders.length
        ? folders
            .map(
              (dir) => `<div style="display:flex; justify-content:space-between; align-items:center; padding:8px 12px; border-radius:12px; background:var(--surface-alt);">
                <span class="mono" style="font-size:12px;">${escapeHtml(dir)}</span>
                <button class="mini-btn danger rm-watch" data-dir="${escapeHtml(dir)}">Remove</button>
              </div>`
            )
            .join("")
        : `<div style="font-size:13px; color:var(--ink-muted);">No folders watched yet. Click <strong>+ Add Watched Folder</strong> to auto-sync files straight to your Telegram account.</div>`;

      listEl.querySelectorAll(".rm-watch").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await desktop.removeWatchFolder(btn.dataset.dir);
          renderSyncView();
        });
      });
    } else {
      rtEl.textContent = "Browser Studio";
      countEl.textContent = "Desktop Only";
      listEl.innerHTML = `<div style="font-size:13px; color:var(--ink-muted);">Native OS recursive folder watchers run inside the <strong>ZynCloud Windows &amp; macOS Desktop App</strong> (<code class="mono">npm run dev</code> or installed <code class="mono">.exe</code> / <code class="mono">.dmg</code>). Telegram upload &amp; Drive features work directly here too.</div>`;
    }

    logEl.innerHTML = syncLogs.length
      ? syncLogs.map((l) => `<div>${escapeHtml(l)}</div>`).join("")
      : "<div>[ready] SHA-256 deduplicating sync engine idle.</div>";
  }

  function renderAll() {
    renderHeroBentoCount();
    updateTelegramUI();
    if (currentTab === "drive") renderDrive();
    if (currentTab === "gallery") renderGallery();
    if (currentTab === "vault") renderVault();
    if (currentTab === "analytics") renderAnalytics();
    if (currentTab === "sync") void renderSyncView();
  }

  // ---------- Preview & Encrypt Modals ----------
  function closePreview() {
    document.getElementById("previewModal").classList.remove("open");
  }

  async function openPreview(f) {
    const modal = document.getElementById("previewModal");
    const title = document.getElementById("modalTitle");
    const body = document.getElementById("modalBody");
    title.textContent = f.name;
    body.innerHTML = `<div style="padding:20px; text-align:center; color:var(--ink-muted);">Loading from ${f.cloudOnly ? "Telegram Saved Messages" : "vault"}...</div>`;
    modal.classList.add("open");

    if (f.encrypted) {
      body.innerHTML = `<p style="font-size:14px; color:var(--ink-muted);">This item is encrypted with AES-256-GCM. Enter passphrase to decrypt &amp; preview:</p>
        <div style="display:flex; gap:8px;">
          <input id="unlockPassInput" class="cs-input" type="password" placeholder="Passphrase..." style="flex:1;" />
          <button id="unlockNowBtn" class="cs-btn cs-btn-sm cs-btn-primary">Decrypt</button>
        </div>`;
      body.querySelector("#unlockNowBtn").addEventListener("click", async () => {
        const pass = body.querySelector("#unlockPassInput").value;
        if (!pass) return;
        try {
          const packed = await getFileBase64(f);
          const plain = await decryptBase64(packed, pass);
          await putBlob(f.id, plain);
          f.encrypted = false;
          f.cloudOnly = false;
          saveMeta();
          renderAll();
          openPreview(f);
          showToast(`Decrypted ${f.name}`);
        } catch {
          showToast("Incorrect passphrase or corrupted cipher.");
        }
      });
      return;
    }

    const b64 = await getFileBase64(f);
    if (!b64) {
      body.innerHTML = `<p style="color:var(--ink-muted);">Unable to load file content. Ensure your Telegram account is signed in if this item is Telegram-only.</p>`;
      return;
    }

    let mediaHtml = `<div style="padding:20px; border-radius:12px; background:var(--surface-alt); text-align:center;">Binary file (${fmtBytes(f.size)})</div>`;
    if (f.category === "image") {
      mediaHtml = `<img src="data:${f.mime || "image/png"};base64,${b64}" style="max-width:100%; max-height:380px; border-radius:12px; display:block; margin:0 auto;" />`;
    } else if (f.category === "video") {
      mediaHtml = `<video controls src="data:${f.mime || "video/mp4"};base64,${b64}" style="width:100%; max-height:380px; border-radius:12px;"></video>`;
    } else if (f.category === "audio") {
      mediaHtml = `<audio controls src="data:${f.mime || "audio/mpeg"};base64,${b64}" style="width:100%;"></audio>`;
    } else if (f.mime.startsWith("text/") || ["json", "md", "txt", "js", "py"].includes(f.name.split(".").pop().toLowerCase())) {
      const txt = new TextDecoder().decode(base64ToUint8(b64));
      mediaHtml = `<pre class="mono" style="background:var(--surface-alt); padding:14px; border-radius:12px; font-size:12px; max-height:300px; overflow:auto;">${escapeHtml(txt.slice(0, 8000))}</pre>`;
    }

    body.innerHTML = `
      ${mediaHtml}
      <div style="margin-top:14px; font-size:12px; color:var(--ink-muted); display:grid; gap:4px;">
        <div><strong>Size:</strong> ${fmtBytes(f.size)} · <strong>Storage:</strong> ${f.telegramMirrored ? `Telegram Saved Messages (#${f.tgMessageId || "synced"})` : "Local Cache"}</div>
        <div class="mono"><strong>SHA-256:</strong> ${escapeHtml(f.sha256)}</div>
      </div>
      <div style="margin-top:14px; display:flex; gap:8px; flex-wrap:wrap;">
        <button id="modalSaveBtn" class="cs-btn cs-btn-sm cs-btn-primary">Download</button>
        <button id="modalTgBtn" class="cs-btn cs-btn-sm cs-btn-secondary">${f.telegramMirrored ? "Re-Upload to Telegram" : "Upload to Telegram"}</button>
      </div>`;

    body.querySelector("#modalSaveBtn").addEventListener("click", () => downloadOrSaveFile(f));
    body.querySelector("#modalTgBtn").addEventListener("click", async () => {
      if (!tgAccountState.connected) {
        closePreview();
        openTgAuthModal();
        showToast("Sign in to your Telegram account first.");
        return;
      }
      const ok = await uploadRecordToTelegram(f, b64);
      showToast(ok ? `Stored ${f.name} in ${formatAccountName(tgAccountState.user)}'s Telegram!` : "Telegram upload failed.");
      renderAll();
    });
  }

  async function toggleEncryptFile(f) {
    const modal = document.getElementById("previewModal");
    const title = document.getElementById("modalTitle");
    const body = document.getElementById("modalBody");
    title.textContent = f.encrypted ? `Decrypt ${f.name}` : `Encrypt ${f.name} (AES-256-GCM)`;
    modal.classList.add("open");

    body.innerHTML = `<p style="font-size:13px; color:var(--ink-muted); margin-top:0;">Enter passphrase (${f.encrypted ? "used to lock this file" : "ZynCloud never stores your passphrase"}):</p>
      <div style="display:flex; gap:8px;">
        <input id="cryptoPassInput" class="cs-input" type="password" placeholder="Passphrase..." style="flex:1;" />
        <button id="cryptoConfirmBtn" class="cs-btn cs-btn-sm cs-btn-primary">${f.encrypted ? "Unlock" : "Lock File"}</button>
      </div>`;

    body.querySelector("#cryptoConfirmBtn").addEventListener("click", async () => {
      const pass = body.querySelector("#cryptoPassInput").value;
      if (!pass) return;
      try {
        const cur = await getFileBase64(f);
        if (!cur) {
          showToast("Could not fetch file content to encrypt/decrypt.");
          return;
        }
        const next = f.encrypted ? await decryptBase64(cur, pass) : await encryptBase64(cur, pass);
        await putBlob(f.id, next);
        f.encrypted = !f.encrypted;
        f.cloudOnly = false;
        if (tgAccountState.connected) {
          await uploadRecordToTelegram(f, next);
        }
        saveMeta();
        closePreview();
        renderAll();
        showToast(f.encrypted ? `Encrypted ${f.name}` : `Unlocked ${f.name}`);
      } catch {
        showToast("Encryption/decryption failed (wrong passphrase).");
      }
    });
  }

  async function downloadOrSaveFile(f) {
    if (f.encrypted) {
      showToast("Decrypt the file before downloading.");
      toggleEncryptFile(f);
      return;
    }
    const b64 = await getFileBase64(f);
    if (!b64) {
      showToast("Connect your Telegram account to download Telegram-stored files.");
      return;
    }
    if (isDesktop) {
      const saved = await desktop.exportFile(f.name, b64);
      if (saved) showToast(`Saved to ${saved}`);
    } else {
      const url = URL.createObjectURL(new Blob([base64ToUint8(b64)], { type: f.mime || "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  // ---------- Command Palette ----------
  function openCmdPalette() {
    document.getElementById("cmdModal").classList.add("open");
    const inp = document.getElementById("cmdInput");
    inp.value = "";
    renderCmdResults("");
    setTimeout(() => inp.focus(), 40);
  }

  function closeCmdPalette() {
    document.getElementById("cmdModal").classList.remove("open");
  }

  function renderCmdResults(q) {
    const query = q.trim().toLowerCase();
    const res = document.getElementById("cmdResults");
    const entries = [
      { label: tgAccountState.connected ? `Telegram Account: ${formatAccountName(tgAccountState.user)}` : "Connect Telegram Account (Phone OTP)", action: openTgAuthModal },
      { label: "+ New Cloud Note (.md)", action: openCreateNoteModal },
      ...["overview", "drive", "gallery", "vault", "sync", "analytics", "settings"].map((t) => ({
        label: `Go to: ${t.toUpperCase()}`,
        action: () => switchTab(t),
      })),
      ...THEMES.map((t) => ({
        label: `Theme: ${t.name}`,
        action: () => applyTheme(t.id, true),
      })),
      ...state.files
        .filter((f) => !f.trashed)
        .map((f) => ({
          label: `File: ${f.name} (${fmtBytes(f.size)})`,
          action: () => openPreview(f),
        })),
    ].filter((item) => !query || item.label.toLowerCase().includes(query));

    res.innerHTML = "";
    for (const entry of entries.slice(0, 12)) {
      const btn = document.createElement("button");
      btn.className = "folder-item";
      btn.textContent = entry.label;
      btn.addEventListener("click", () => {
        closeCmdPalette();
        entry.action();
      });
      res.appendChild(btn);
    }
  }

  // ---------- Init & Bindings ----------
  async function init() {
    applyTheme(prefs.theme || "clean-light", false);
    syncTelegramInputs();

    if (isDesktop) {
      const info = await desktop.getInfo();
      document.getElementById("platformBadge").textContent = info.platform === "darwin" ? "macOS Desktop" : "Windows Desktop";
      document.getElementById("prefTrayCheck").checked = info.settings.minimizeToTray !== false;
      document.getElementById("prefStartupCheck").checked = Boolean(info.settings.launchAtLogin);

      desktop.onQuickUpload(() => handleUploadFlow());
      desktop.onSyncFile(async (ev) => {
        await ingestFilePayload({ ...ev, folderId: "backups" });
        syncLogs.unshift(`[${new Date().toLocaleTimeString()}] Synced ${ev.name} (${fmtBytes(ev.size)})`);
        renderAll();
      });
      desktop.onSyncState(({ paused }) => {
        syncLogs.unshift(`[${new Date().toLocaleTimeString()}] Folder sync ${paused ? "paused" : "resumed"}`);
        if (currentTab === "sync") void renderSyncView();
      });
    }

    await refreshTgStatus();
    renderAll();

    // Global click to close dropdowns/popovers
    document.addEventListener("click", () => {
      document.getElementById("newDropdown")?.classList.remove("open");
      if (openPopoverId) {
        document.querySelectorAll(".file-popover.open").forEach((el) => el.classList.remove("open", "flip-up"));
        document.querySelectorAll(".popover-open").forEach((el) => el.classList.remove("popover-open"));
        openPopoverId = null;
      }
    });

    // Navigation & Theme
    document.querySelectorAll("[data-tab]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.tab)));
    document.querySelectorAll("[data-nav]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.nav)));
    document.querySelectorAll("[data-jump]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.jump)));

    document.getElementById("themeToggleBtn").addEventListener("click", cycleTheme);
    document.getElementById("navUploadBtn").addEventListener("click", handleUploadFlow);
    document.getElementById("dropzone").addEventListener("click", handleUploadFlow);
    document.getElementById("fileInputHidden").addEventListener("change", (e) => {
      void handleWebFileList(e.target.files);
      e.target.value = "";
    });

    // + New Cloud Drive Menu
    document.getElementById("newMenuBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      document.getElementById("newDropdown").classList.toggle("open");
    });
    document.getElementById("ddUploadBtn").addEventListener("click", handleUploadFlow);
    document.getElementById("ddNewFolderBtn").addEventListener("click", () => {
      const name = prompt("New folder name:");
      if (!name || !name.trim()) return;
      state.folders.splice(state.folders.length - 1, 0, { id: uid(), name: name.trim(), system: false });
      saveMeta();
      renderFolders();
    });
    document.getElementById("ddNewNoteBtn").addEventListener("click", openCreateNoteModal);
    document.getElementById("bentoQuickNoteBtn").addEventListener("click", openCreateNoteModal);
    document.getElementById("footerNoteLink").addEventListener("click", openCreateNoteModal);

    // Empty Trash
    document.getElementById("emptyTrashBtn").addEventListener("click", async () => {
      const trashed = state.files.filter((f) => f.trashed);
      for (const f of trashed) await removeBlob(f.id);
      state.files = state.files.filter((f) => !f.trashed);
      selectedIds.clear();
      saveMeta();
      renderAll();
      showToast("Emptied Trash.");
    });

    // Bulk actions
    document.getElementById("selectAllBtn").addEventListener("click", () => {
      const cards = document.querySelectorAll("#filesContainer .act-sel");
      const allChecked = cards.length > 0 && Array.from(cards).every((c) => c.checked);
      cards.forEach((c) => {
        c.checked = !allChecked;
        c.dispatchEvent(new Event("change"));
      });
    });
    document.getElementById("bulkClearBtn").addEventListener("click", () => {
      selectedIds.clear();
      renderDrive();
    });
    document.getElementById("bulkStarBtn").addEventListener("click", () => {
      const targets = document.getElementById("bulkBar")._targets || [];
      targets.forEach((f) => (f.starred = true));
      saveMeta();
      renderAll();
      showToast(`Starred ${targets.length} item(s).`);
    });
    document.getElementById("bulkMoveBtn").addEventListener("click", () => {
      const targets = document.getElementById("bulkBar")._targets || [];
      if (targets.length) openMoveModal(targets);
    });
    document.getElementById("bulkSyncTgBtn").addEventListener("click", async () => {
      if (!tgAccountState.connected) {
        openTgAuthModal();
        showToast("Sign in to Telegram first.");
        return;
      }
      const targets = document.getElementById("bulkBar")._targets || [];
      let okCount = 0;
      for (const f of targets) {
        const b64 = await getFileBase64(f);
        if (b64 && (await uploadRecordToTelegram(f, b64))) okCount++;
      }
      renderAll();
      showToast(`Stored ${okCount}/${targets.length} item(s) in Telegram.`);
    });
    document.getElementById("bulkTrashBtn").addEventListener("click", async () => {
      const targets = document.getElementById("bulkBar")._targets || [];
      for (const f of targets) {
        if (currentFolder === "trash") {
          state.files = state.files.filter((x) => x.id !== f.id);
          await removeBlob(f.id);
        } else {
          f.trashed = true;
        }
      }
      selectedIds.clear();
      saveMeta();
      renderAll();
      showToast(currentFolder === "trash" ? "Permanently deleted selected items." : "Moved selected items to Trash.");
    });

    // Telegram-Only Checkboxes sync
    ["tgOnlyModeCheck", "settingsTgOnlyCheck", "tgAccountOnlyModalCheck"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", (e) => setTgOnlyMode(e.target.checked));
    });

    // Telegram Modal Triggers
    document.getElementById("tgAccountBtn").addEventListener("click", openTgAuthModal);
    document.getElementById("heroConnectTgBtn").addEventListener("click", openTgAuthModal);
    document.getElementById("bentoConnectTgBtn").addEventListener("click", openTgAuthModal);
    document.getElementById("settingsOpenTgModalBtn").addEventListener("click", openTgAuthModal);
    document.getElementById("driveBannerAuthBtn").addEventListener("click", openTgAuthModal);
    document.getElementById("footerConnectTgLink").addEventListener("click", openTgAuthModal);
    document.getElementById("footerSyncSavedLink").addEventListener("click", () => {
      openTgAuthModal();
      if (tgAccountState.connected) void loadSavedMessagesIntoModal();
    });
    document.getElementById("driveSyncSavedBtn").addEventListener("click", () => {
      openTgAuthModal();
      if (tgAccountState.connected) void loadSavedMessagesIntoModal();
    });
    document.getElementById("closeTgModalBtn").addEventListener("click", closeTgAuthModal);
    document.getElementById("tgAuthModal").addEventListener("click", (e) => {
      if (e.target.id === "tgAuthModal") closeTgAuthModal();
    });
    document.getElementById("openMyTelegramBtn").addEventListener("click", () => {
      if (isDesktop) void desktop.openExternal("https://my.telegram.org/apps");
      else window.open("https://my.telegram.org/apps", "_blank", "noopener");
    });

    // Footer Links
    document.getElementById("footerCmdLink").addEventListener("click", openCmdPalette);
    document.getElementById("footerGithubLink").addEventListener("click", () => {
      const url = "https://github.com/praneethilluru/UnlimCloud";
      if (isDesktop) void desktop.openExternal(url);
      else window.open(url, "_blank", "noopener");
    });

    // Telegram Phone OTP Handlers
    document.getElementById("tgSendOtpBtn").addEventListener("click", async () => {
      const statusEl = document.getElementById("tgAccountStatusMsg");
      const apiId = document.getElementById("tgApiIdInput").value.trim();
      const apiHash = document.getElementById("tgApiHashInput").value.trim();
      const phoneNumber = document.getElementById("tgPhoneInput").value.trim();
      prefs.tgApiId = apiId;
      prefs.tgPhone = phoneNumber;
      savePrefs();

      statusEl.textContent = "Connecting to Telegram MTProto & requesting OTP...";
      const res = await tgApi.sendCode({ apiId, apiHash, phoneNumber });
      if (!res.ok) {
        statusEl.textContent = `Error: ${res.error}`;
        return;
      }
      document.getElementById("tgOtpStepBox").style.display = "block";
      statusEl.textContent = res.isCodeViaApp
        ? "Code sent inside your Telegram app! Enter it above."
        : "Verification code sent! Enter it above.";
      document.getElementById("tgOtpCodeInput").focus();
    });

    document.getElementById("tgVerifyOtpBtn").addEventListener("click", async () => {
      const statusEl = document.getElementById("tgAccountStatusMsg");
      const phoneCode = document.getElementById("tgOtpCodeInput").value.trim();
      const password = document.getElementById("tg2faPassInput").value;
      statusEl.textContent = "Verifying OTP with Telegram...";
      const res = await tgApi.signIn({ phoneCode, password });
      if (!res.ok) {
        statusEl.textContent = res.needsPassword
          ? "Two-step verification enabled: enter your 2FA password above and click Verify again."
          : `Error: ${res.error}`;
        if (res.needsPassword) document.getElementById("tg2faPassInput").focus();
        return;
      }
      statusEl.textContent = "";
      document.getElementById("tgOtpStepBox").style.display = "none";
      tgAccountState = { connected: true, user: res.user };
      renderAll();
      showToast(`Signed in as ${formatAccountName(res.user)}!`);
    });

    document.getElementById("tgLogoutBtn").addEventListener("click", async () => {
      await tgApi.logout();
      tgAccountState = { connected: false, user: null };
      document.getElementById("tgSavedList").innerHTML = "";
      renderAll();
      showToast("Signed out of Telegram account.");
    });

    document.getElementById("tgImportSavedBtn").addEventListener("click", () => {
      void loadSavedMessagesIntoModal();
    });

    // Drag & Drop
    const dz = document.getElementById("dropzone");
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("drag-over");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("drag-over");
      void handleWebFileList(e.dataTransfer.files);
    });

    document.getElementById("heroBentoFilters").querySelectorAll(".filter-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        heroFilter = btn.dataset.filter;
        document.getElementById("heroBentoFilters").querySelectorAll(".filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
        renderHeroBentoCount();
      });
    });

    document.querySelectorAll("[data-type-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentTypeFilter = btn.dataset.typeFilter;
        document.querySelectorAll("[data-type-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderDrive();
      });
    });

    document.querySelectorAll("[data-gallery-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentGalleryFilter = btn.dataset.galleryFilter;
        document.querySelectorAll("[data-gallery-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderGallery();
      });
    });

    document.getElementById("driveSearchInput").addEventListener("input", renderDrive);
    document.getElementById("driveSortSelect").addEventListener("change", renderDrive);
    document.getElementById("viewToggleBtn").addEventListener("click", (e) => {
      currentViewMode = currentViewMode === "grid" ? "list" : "grid";
      e.target.textContent = currentViewMode === "grid" ? "List View" : "Grid View";
      renderDrive();
    });

    // Desktop sync actions
    document.getElementById("addWatchFolderBtn").addEventListener("click", async () => {
      if (!isDesktop) {
        showToast("Launch ZynCloud Desktop App (npm run dev or .exe) to attach local OS folders.");
        return;
      }
      await desktop.addWatchFolder();
      renderSyncView();
    });
    document.getElementById("scanNowBtn").addEventListener("click", async () => {
      if (!isDesktop) {
        showToast("Desktop watcher scanning runs inside Electron app.");
        return;
      }
      const scanned = await desktop.scanWatchFolders();
      for (const item of scanned) await ingestFilePayload({ ...item, folderId: "backups" });
      syncLogs.unshift(`[${new Date().toLocaleTimeString()}] Manual scan checked ${scanned.length} file(s).`);
      renderAll();
      showToast(`Scanned ${scanned.length} file(s) from watched folders.`);
    });
    document.getElementById("openVaultDirBtn").addEventListener("click", () => {
      if (isDesktop) void desktop.openVaultDir();
      else showToast("Disk cache folder is managed inside Desktop app.");
    });

    // Settings
    document.getElementById("prefTrayCheck").addEventListener("change", (e) => {
      if (isDesktop) void desktop.updatePrefs({ minimizeToTray: e.target.checked });
    });
    document.getElementById("prefStartupCheck").addEventListener("change", (e) => {
      if (isDesktop) void desktop.updatePrefs({ launchAtLogin: e.target.checked });
    });
    document.getElementById("exportManifestBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "zyncloud-drive-index.json";
      a.click();
    });
    document.getElementById("resetDemoBtn").addEventListener("click", loadStarterSamples);

    // Modals & shortcuts
    document.getElementById("closeModalBtn").addEventListener("click", closePreview);
    document.getElementById("previewModal").addEventListener("click", (e) => {
      if (e.target.id === "previewModal") closePreview();
    });
    document.getElementById("cmdPaletteBtn").addEventListener("click", openCmdPalette);
    document.getElementById("openCmdFromCard").addEventListener("click", openCmdPalette);
    document.getElementById("closeCmdBtn").addEventListener("click", closeCmdPalette);
    document.getElementById("cmdModal").addEventListener("click", (e) => {
      if (e.target.id === "cmdModal") closeCmdPalette();
    });
    document.getElementById("cmdInput").addEventListener("input", (e) => renderCmdResults(e.target.value));

    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openCmdPalette();
      } else if (e.key === "Escape") {
        closePreview();
        closeCmdPalette();
        closeTgAuthModal();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
