(() => {
  const desktop = window.zyncloudDesktop || null;
  const isDesktop = Boolean(desktop && desktop.isDesktop);

  // ---------- State & Storage ----------
  const META_KEY = "zyncloud_meta_v2";
  const PREFS_KEY = "zyncloud_prefs_v2";

  const THEMES = [
    { id: "clean-light", shortLabel: "Light", name: "Crisp Light" },
    { id: "studio-dark", shortLabel: "Dark", name: "Studio Dark" },
    { id: "midnight-blue", shortLabel: "Midnight", name: "Midnight Blue" },
  ];

  const DEFAULT_FOLDERS = [
    { id: "all", name: "All Files", system: true },
    { id: "starred", name: "Starred", system: true },
    { id: "docs", name: "Documents", system: false },
    { id: "media", name: "Media & Captures", system: false },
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
      tgAccountAutoMirror: true,
      tgToken: "",
      tgChatId: "",
      tgAutoMirror: false,
      minimizeToTray: true,
      launchAtLogin: false,
    };
  }

  function savePrefs() {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }

  // ---------- IndexedDB Blob Store (Web fallback & cache) ----------
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("zyncloud_blobs_v2", 1);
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

  async function getBlob(id) {
    if (isDesktop) {
      return await desktop.readBlob(id);
    }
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

  // ---------- Starter Demo Seed (if empty) ----------
  async function ensureStarterSamples(force = false) {
    if (!force && state.files.length > 0) return;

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
      <text x="115" y="242" fill="rgba(255,255,255,0.84)" font-family="sans-serif" font-size="22">Telegram MTProto + AES-256-GCM · Windows, macOS &amp; Web</text>
      <rect x="115" y="280" width="230" height="40" rx="12" fill="#ffffff"/>
      <text x="142" y="306" fill="#0D44E8" font-family="sans-serif" font-size="16" font-weight="700">Unlimited Cloud Ready</text>
    </svg>`;

    const readmeTxt = `# ZynCloud Architecture Note\n\n- Storage Mode: Telegram Account Saved Messages (MTProto) / Bot Channel + Local Disk Vault\n- Encryption: WebCrypto PBKDF2 (100,000 iterations, SHA-256) + AES-256-GCM\n- Desktop Platforms: Windows (.exe) & macOS (.dmg)\n- Developer: Praneeth Reddy Illuru\n`;

    const manifestJson = JSON.stringify({
      vault: "ZynCloud",
      version: "2.0.0",
      cipher: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      backend: "Telegram MTProto + Bot API",
      dedup: "SHA-256",
    }, null, 2);

    const items = [
      {
        name: "zyncloud-studio-card.svg",
        mime: "image/svg+xml",
        folderId: "media",
        starred: true,
        b64: btoa(unescape(encodeURIComponent(svgBanner))),
      },
      {
        name: "architecture-guide.md",
        mime: "text/markdown",
        folderId: "docs",
        starred: true,
        b64: btoa(unescape(encodeURIComponent(readmeTxt))),
      },
      {
        name: "vault-policy.json",
        mime: "application/json",
        folderId: "docs",
        starred: false,
        b64: btoa(unescape(encodeURIComponent(manifestJson))),
      },
    ];

    for (const item of items) {
      const bytes = base64ToUint8(item.b64);
      const hash = await sha256Hex(bytes);
      const existing = state.files.find((f) => f.sha256 === hash && !f.trashed);
      if (existing) continue;
      const id = uid();
      await putBlob(id, item.b64);
      state.files.unshift({
        id,
        name: item.name,
        mime: item.mime,
        category: detectCategory(item.name, item.mime),
        size: bytes.length,
        sha256: hash,
        folderId: item.folderId,
        starred: item.starred,
        encrypted: false,
        trashed: false,
        telegramMirrored: false,
        createdAt: Date.now(),
      });
    }
    saveMeta();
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
  }

  // ---------- Telegram Connection State & Auth UI ----------
  function syncTelegramInputs() {
    const tokenEl = document.getElementById("tgTokenInput");
    const chatEl = document.getElementById("tgChatInput");
    const autoEl = document.getElementById("tgAutoMirrorCheck");
    const mToken = document.getElementById("modalBotTokenInput");
    const mChat = document.getElementById("modalBotChatInput");
    const mAuto = document.getElementById("modalBotMirrorCheck");
    if (tokenEl) tokenEl.value = prefs.tgToken || "";
    if (chatEl) chatEl.value = prefs.tgChatId || "";
    if (autoEl) autoEl.checked = Boolean(prefs.tgAutoMirror);
    if (mToken) mToken.value = prefs.tgToken || "";
    if (mChat) mChat.value = prefs.tgChatId || "";
    if (mAuto) mAuto.checked = Boolean(prefs.tgAutoMirror);

    const apiEl = document.getElementById("tgApiIdInput");
    const phoneEl = document.getElementById("tgPhoneInput");
    const accAutoEl = document.getElementById("tgAccountAutoMirrorCheck");
    if (apiEl && !apiEl.value && prefs.tgApiId) apiEl.value = prefs.tgApiId;
    if (phoneEl && !phoneEl.value && prefs.tgPhone) phoneEl.value = prefs.tgPhone;
    if (accAutoEl) accAutoEl.checked = prefs.tgAccountAutoMirror !== false;
  }

  function updateTelegramUI() {
    const navBtn = document.getElementById("tgAccountBtn");
    const navLbl = document.getElementById("tgAccountBtnLabel");
    const heroLbl = document.getElementById("heroConnectTgLabel");
    const bentoBadge = document.getElementById("bentoTgBadge");
    const bentoBtn = document.getElementById("bentoConnectTgBtn");
    const settingsBox = document.getElementById("settingsTgAccountSummary");
    const tierEl = document.getElementById("sidebarCloudTier");
    const connectedCard = document.getElementById("tgAccountConnectedCard");
    const loginForm = document.getElementById("tgAccountLoginForm");
    const webNotice = document.getElementById("tgWebNotice");

    const hasAccount = Boolean(tgAccountState.connected && tgAccountState.user);
    const hasBot = Boolean(prefs.tgToken && prefs.tgChatId);
    const userDisplay = hasAccount
      ? (tgAccountState.user.username ? `@${tgAccountState.user.username}` : tgAccountState.user.firstName || tgAccountState.user.phone || "Telegram User")
      : "";

    if (hasAccount) {
      navBtn.classList.add("connected");
      navLbl.textContent = userDisplay;
      heroLbl.textContent = `Connected: ${userDisplay} (Manage)`;
      bentoBadge.textContent = "Account Connected";
      bentoBadge.classList.add("online");
      bentoBtn.textContent = "Manage Saved Messages →";
      settingsBox.innerHTML = `<strong style="color:var(--success);">● Signed in as ${escapeHtml(tgAccountState.user.firstName || "User")}</strong> ${tgAccountState.user.username ? `(@${escapeHtml(tgAccountState.user.username)})` : ""} · <span class="mono">${escapeHtml(tgAccountState.user.phone || "")}</span>. Uploads mirror directly to your <strong>Saved Messages</strong>.`;
      if (tierEl) tierEl.textContent = `Synced to ${userDisplay} (Saved Messages)`;
    } else if (hasBot) {
      navBtn.classList.add("connected");
      navLbl.textContent = "Bot Cloud Linked";
      heroLbl.textContent = "Bot Channel Connected (Manage)";
      bentoBadge.textContent = "Bot Connected";
      bentoBadge.classList.add("online");
      bentoBtn.textContent = "Manage Telegram Bridge →";
      settingsBox.innerHTML = `<strong style="color:var(--success);">● Bot Channel Active</strong> (Chat ID: <span class="mono">${escapeHtml(prefs.tgChatId)}</span>). Sign in with Phone OTP in Desktop App anytime for personal Saved Messages.`;
      if (tierEl) tierEl.textContent = `Telegram Bot Channel (${prefs.tgChatId})`;
    } else {
      navBtn.classList.remove("connected");
      navLbl.textContent = "Connect Telegram";
      heroLbl.textContent = "Connect Telegram Account";
      bentoBadge.textContent = "Not Connected";
      bentoBadge.classList.remove("online");
      bentoBtn.textContent = "Sign In to Telegram →";
      settingsBox.textContent = "Not connected yet. Click below to sign in with Phone + OTP or Bot Token.";
      if (tierEl) tierEl.textContent = "Connect Telegram for Cloud Sync";
    }

    if (connectedCard && loginForm) {
      connectedCard.style.display = hasAccount ? "block" : "none";
      loginForm.style.display = hasAccount ? "none" : "block";
      if (hasAccount) {
        const u = tgAccountState.user;
        document.getElementById("tgConnectedIdentity").textContent = `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.phone || "Telegram Account";
        document.getElementById("tgConnectedSub").textContent = `${u.username ? "@" + u.username + " · " : ""}${u.phone || ""} · Saved Messages ("me")`;
      }
    }

    if (webNotice) {
      webNotice.style.display = isDesktop ? "none" : "block";
    }
  }

  async function refreshTgStatus() {
    if (!isDesktop) {
      updateTelegramUI();
      return;
    }
    try {
      const res = await desktop.tgStatus();
      tgAccountState = res || { connected: false, user: null };
    } catch {
      tgAccountState = { connected: false, user: null };
    }
    updateTelegramUI();
  }

  function switchTgModalTab(tab) {
    const isAcc = tab === "account";
    document.getElementById("tgSegAccountBtn").classList.toggle("active", isAcc);
    document.getElementById("tgSegBotBtn").classList.toggle("active", !isAcc);
    document.getElementById("tgAuthPanelAccount").style.display = isAcc ? "block" : "none";
    document.getElementById("tgAuthPanelBot").style.display = isAcc ? "none" : "block";
  }

  function openTgAuthModal(segment = "account") {
    syncTelegramInputs();
    updateTelegramUI();
    switchTgModalTab(segment);
    document.getElementById("tgAuthModal").classList.add("open");
  }

  function closeTgAuthModal() {
    document.getElementById("tgAuthModal").classList.remove("open");
  }

  async function loadSavedMessagesIntoModal() {
    const listEl = document.getElementById("tgSavedList");
    if (!isDesktop || !tgAccountState.connected) {
      openTgAuthModal("account");
      return;
    }
    listEl.innerHTML = `<div style="font-size:12px; color:var(--ink-muted);">Loading files from Telegram Saved Messages...</div>`;
    const res = await desktop.tgListSaved();
    if (!res.ok) {
      listEl.innerHTML = `<div style="font-size:12px; color:var(--danger);">${escapeHtml(res.error || "Could not load Saved Messages.")}</div>`;
      return;
    }
    if (!res.items.length) {
      listEl.innerHTML = `<div style="font-size:12px; color:var(--ink-muted);">No documents found in recent Saved Messages.</div>`;
      return;
    }
    listEl.innerHTML = "";
    for (const item of res.items) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 10px; border-radius:10px; background:var(--surface); border:1px solid var(--ring);";
      row.innerHTML = `
        <div style="min-width:0;">
          <div style="font-size:12.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(item.name)}</div>
          <div class="mono" style="font-size:11px; color:var(--ink-muted);">${fmtBytes(item.size)} · Msg #${item.messageId}</div>
        </div>
        <button type="button" class="mini-btn act-import">Import</button>
      `;
      row.querySelector(".act-import").addEventListener("click", async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = "Pulling...";
        const dl = await desktop.tgDownloadSaved(item.messageId);
        if (!dl.ok) {
          btn.disabled = false;
          btn.textContent = "Retry";
          showToast(dl.error || "Download failed.");
          return;
        }
        await ingestFilePayload({
          name: item.name,
          mime: item.mimeType,
          size: item.size,
          base64: dl.base64,
          skipMirror: true,
          preMirrored: true,
        });
        btn.textContent = "Imported ✓";
        renderAll();
        showToast(`Imported ${item.name} from Telegram Saved Messages!`);
      });
      listEl.appendChild(row);
    }
  }

  // ---------- Telegram Bridge Mirror ----------
  async function mirrorToTelegram(fileRecord, base64Data) {
    let mirrored = false;

    // 1) Priority: Signed-in Telegram Account (Saved Messages "me")
    if (isDesktop && tgAccountState.connected) {
      try {
        const res = await desktop.tgUploadSaved({
          name: fileRecord.encrypted ? `${fileRecord.name}.zyncloud` : fileRecord.name,
          base64: base64Data,
        });
        if (res && res.ok) {
          fileRecord.telegramMirrored = true;
          saveMeta();
          mirrored = true;
        }
      } catch {
        // fallback below
      }
    }

    // 2) Secondary / Web mode: Bot Token + Private Channel ID
    if (!mirrored && prefs.tgToken && prefs.tgChatId) {
      try {
        let json;
        if (isDesktop) {
          json = await desktop.telegramRequest({
            token: prefs.tgToken,
            method: "sendDocument",
            chatId: prefs.tgChatId,
            filename: fileRecord.encrypted ? `${fileRecord.name}.zyncloud` : fileRecord.name,
            base64: base64Data,
          });
        } else {
          const form = new FormData();
          form.append("chat_id", prefs.tgChatId);
          form.append("document", new Blob([base64ToUint8(base64Data)]), fileRecord.name);
          const resp = await fetch(`https://api.telegram.org/bot${prefs.tgToken}/sendDocument`, { method: "POST", body: form });
          json = await resp.json();
        }
        if (json && json.ok) {
          fileRecord.telegramMirrored = true;
          saveMeta();
          mirrored = true;
        }
      } catch {
        // ignore offline
      }
    }

    return mirrored;
  }

  // ---------- Ingestion ----------
  async function ingestFilePayload({ name, mime, base64, size, sha256, folderId = null, skipMirror = false, preMirrored = false }) {
    const bytes = base64ToUint8(base64);
    const hash = sha256 || (await sha256Hex(bytes));
    const targetFolder = folderId || (["all", "starred", "trash"].includes(currentFolder) ? "docs" : currentFolder);

    const existing = state.files.find((f) => f.sha256 === hash && !f.trashed);
    if (existing) {
      showToast(`Skipped duplicate (SHA-256 match): ${name}`);
      return existing;
    }

    const id = uid();
    await putBlob(id, base64);
    const rec = {
      id,
      name,
      mime: mime || "application/octet-stream",
      category: detectCategory(name, mime),
      size: size || bytes.length,
      sha256: hash,
      folderId: targetFolder,
      starred: false,
      encrypted: false,
      trashed: false,
      telegramMirrored: Boolean(preMirrored),
      createdAt: Date.now(),
    };
    state.files.unshift(rec);
    saveMeta();

    const shouldMirror =
      !skipMirror &&
      ((isDesktop && tgAccountState.connected && prefs.tgAccountAutoMirror !== false) ||
        (prefs.tgAutoMirror && prefs.tgToken && prefs.tgChatId));

    if (shouldMirror) {
      await mirrorToTelegram(rec, base64);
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
      showToast(`Added ${picked.length} file(s) to ZynCloud Vault`);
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
    showToast(`Uploaded ${arr.length} file(s) to ZynCloud`);
    if (currentTab === "overview") switchTab("drive");
    else renderAll();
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
      el.textContent = `${matching.length} matching item(s) · ${totalSz} indexed cleanly in ZynCloud Vault.`;
    }
  }

  function renderFolders() {
    const sidebar = document.getElementById("folderSidebar");
    const activeFiles = state.files.filter((f) => !f.trashed);
    const trashedFiles = state.files.filter((f) => f.trashed);

    sidebar.innerHTML = state.folders
      .map((folder) => {
        let count = 0;
        if (folder.id === "all") count = activeFiles.length;
        else if (folder.id === "starred") count = activeFiles.filter((f) => f.starred).length;
        else if (folder.id === "trash") count = trashedFiles.length;
        else count = activeFiles.filter((f) => f.folderId === folder.id).length;

        return `<button class="folder-item ${currentFolder === folder.id ? "active" : ""}" data-folder="${escapeHtml(folder.id)}">
          <span>${escapeHtml(folder.name)}</span>
          <span class="folder-count">${count}</span>
        </button>`;
      })
      .join("");

    sidebar.querySelectorAll(".folder-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentFolder = btn.dataset.folder;
        renderDrive();
        renderFolders();
      });
    });

    const totalSize = activeFiles.reduce((s, f) => s + f.size, 0);
    document.getElementById("sidebarTotalSize").textContent = fmtBytes(totalSize);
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
    const b64 = await getBlob(f.id);
    if (!b64) return;
    imgEl.src = `data:${f.mime || "image/png"};base64,${b64}`;
  }

  function buildFileCard(f, opts = {}) {
    const card = document.createElement("article");
    card.className = opts.listMode ? "file-row" : "file-card";

    if (opts.listMode) {
      card.innerHTML = `
        <div style="font-size:20px; text-align:center;">${fileIconFor(f)}</div>
        <div class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
        <div style="font-size:12px; color:var(--ink-muted);">${fmtBytes(f.size)}</div>
        <div style="font-size:12px; color:var(--ink-muted);">${f.encrypted ? "AES-256" : escapeHtml(f.category)}</div>
        <div class="mono" style="font-size:11px; color:var(--ink-soft);">${escapeHtml(f.sha256.slice(0, 10))}…</div>
        <div class="file-actions">
          <button class="mini-btn act-preview">Open</button>
          <button class="mini-btn act-lock">${f.encrypted ? "Unlock" : "Encrypt"}</button>
          <button class="mini-btn act-dl">Save</button>
          <button class="mini-btn danger act-del">${f.trashed ? "Purge" : "Trash"}</button>
        </div>`;
    } else {
      card.innerHTML = `
        <div class="file-thumb">
          ${f.category === "image" && !f.encrypted ? `<img alt="${escapeHtml(f.name)}" />` : `<span style="font-size:34px;">${fileIconFor(f)}</span>`}
          ${f.encrypted ? `<span class="file-badge-lock">🔒 AES-256</span>` : ""}
          ${f.telegramMirrored ? `<span class="file-badge-cloud">✈ Telegram</span>` : ""}
        </div>
        <div>
          <div class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
          <div class="file-meta">
            <span>${fmtBytes(f.size)} · ${escapeHtml(f.category)}</span>
            <span class="mono">${escapeHtml(f.sha256.slice(0, 7))}</span>
          </div>
        </div>
        <div class="file-actions">
          <button class="mini-btn act-preview">Preview</button>
          <button class="mini-btn act-star">${f.starred ? "★" : "☆"}</button>
          <button class="mini-btn act-lock">${f.encrypted ? "Unlock" : "Lock"}</button>
          <button class="mini-btn act-dl">Save</button>
          ${f.trashed ? `<button class="mini-btn act-restore">Restore</button>` : ""}
          <button class="mini-btn danger act-del">${f.trashed ? "Purge" : "Trash"}</button>
        </div>`;
      const img = card.querySelector("img");
      if (img) void hydrateImageThumb(img, f);
    }

    card.querySelector(".file-thumb, .file-name")?.addEventListener("click", () => openPreview(f));
    card.querySelector(".act-preview")?.addEventListener("click", () => openPreview(f));
    card.querySelector(".act-star")?.addEventListener("click", () => {
      f.starred = !f.starred;
      saveMeta();
      renderAll();
    });
    card.querySelector(".act-lock")?.addEventListener("click", () => toggleEncryptFile(f));
    card.querySelector(".act-dl")?.addEventListener("click", () => downloadOrSaveFile(f));
    card.querySelector(".act-restore")?.addEventListener("click", () => {
      f.trashed = false;
      saveMeta();
      renderAll();
      showToast(`Restored ${f.name}`);
    });
    card.querySelector(".act-del")?.addEventListener("click", async () => {
      if (!f.trashed) {
        f.trashed = true;
        saveMeta();
        showToast(`Moved ${f.name} to Trash`);
      } else {
        state.files = state.files.filter((x) => x.id !== f.id);
        await removeBlob(f.id);
        saveMeta();
        showToast(`Permanently deleted ${f.name}`);
      }
      renderAll();
    });

    return card;
  }

  function renderDrive() {
    renderFolders();
    const container = document.getElementById("filesContainer");
    const q = (document.getElementById("driveSearchInput").value || "").trim().toLowerCase();
    const sort = document.getElementById("driveSortSelect").value;

    let items = state.files.filter((f) => {
      if (currentFolder === "trash") return f.trashed;
      if (f.trashed) return false;
      if (currentFolder === "starred" && !f.starred) return false;
      if (!["all", "starred", "trash"].includes(currentFolder) && f.folderId !== currentFolder) return false;
      if (currentTypeFilter !== "all" && f.category !== currentTypeFilter) return false;
      if (q && !f.name.toLowerCase().includes(q) && !f.sha256.toLowerCase().includes(q)) return false;
      return true;
    });

    if (sort === "name") items.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "size") items.sort((a, b) => b.size - a.size);
    else items.sort((a, b) => b.createdAt - a.createdAt);

    container.className = currentViewMode === "list" ? "files-list" : "files-grid";
    container.innerHTML = "";
    if (!items.length) {
      container.innerHTML = `<div class="panel-card" style="grid-column:1/-1; text-align:center; padding:34px; color:var(--ink-muted);">
        No files match this view. Drop files above or click Upload Files.
      </div>`;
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
        No encrypted items yet. Click <strong>Lock</strong> on any file in Cloud Drive to encrypt it with AES-256-GCM.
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

    document.getElementById("analyticsStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-label">Total Active Files</div><div class="stat-val">${active.length}</div></div>
      <div class="stat-card"><div class="stat-label">Vault Storage</div><div class="stat-val">${fmtBytes(totalBytes)}</div></div>
      <div class="stat-card"><div class="stat-label">AES-256 Locked</div><div class="stat-val">${encCount}</div></div>
      <div class="stat-card"><div class="stat-label">Telegram Synced</div><div class="stat-val">${cloudCount}</div></div>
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
        : `<div style="font-size:13px; color:var(--ink-muted);">No folders watched yet. Click <strong>+ Add Watched Folder</strong> to auto-sync files from Windows/macOS.</div>`;

      listEl.querySelectorAll(".rm-watch").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await desktop.removeWatchFolder(btn.dataset.dir);
          renderSyncView();
        });
      });
    } else {
      rtEl.textContent = "Browser Preview";
      countEl.textContent = "0 (Desktop Only)";
      listEl.innerHTML = `<div style="font-size:13px; color:var(--ink-muted);">Native OS recursive folder watchers run inside the <strong>ZynCloud Windows &amp; macOS Desktop App</strong> (<code class="mono">npm run dev</code>). Manual drag-and-drop uploads work in both Web &amp; Desktop modes.</div>`;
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
          const packed = await getBlob(f.id);
          const plain = await decryptBase64(packed, pass);
          await putBlob(f.id, plain);
          f.encrypted = false;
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

    const b64 = await getBlob(f.id);
    if (!b64) {
      body.innerHTML = `<p>Blob data missing from local vault.</p>`;
      return;
    }

    let mediaHtml = `<div style="padding:20px; border-radius:12px; background:var(--surface-alt); text-align:center;">Binary asset (${fmtBytes(f.size)})</div>`;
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
        <div><strong>Size:</strong> ${fmtBytes(f.size)} · <strong>Type:</strong> ${escapeHtml(f.mime)}</div>
        <div class="mono"><strong>SHA-256:</strong> ${escapeHtml(f.sha256)}</div>
      </div>
      <div style="margin-top:14px; display:flex; gap:8px; flex-wrap:wrap;">
        <button id="modalSaveBtn" class="cs-btn cs-btn-sm cs-btn-primary">Save Copy</button>
        <button id="modalTgBtn" class="cs-btn cs-btn-sm cs-btn-secondary">Upload to Telegram</button>
      </div>`;

    body.querySelector("#modalSaveBtn").addEventListener("click", () => downloadOrSaveFile(f));
    body.querySelector("#modalTgBtn").addEventListener("click", async () => {
      if (!tgAccountState.connected && (!prefs.tgToken || !prefs.tgChatId)) {
        closePreview();
        openTgAuthModal("account");
        showToast("Connect your Telegram account or bot first.");
        return;
      }
      const ok = await mirrorToTelegram(f, b64);
      showToast(ok ? `Synced ${f.name} to Telegram!` : "Telegram upload failed (check connection/credentials).");
      renderAll();
    });
  }

  async function toggleEncryptFile(f) {
    const modal = document.getElementById("previewModal");
    const title = document.getElementById("modalTitle");
    const body = document.getElementById("modalBody");
    title.textContent = f.encrypted ? `Decrypt ${f.name}` : `Encrypt ${f.name} (AES-256-GCM)`;
    modal.classList.add("open");

    body.innerHTML = `<p style="font-size:13px; color:var(--ink-muted); margin-top:0;">Enter passphrase (${f.encrypted ? "used to lock this file" : "remember it — ZynCloud does not store passphrases"}):</p>
      <div style="display:flex; gap:8px;">
        <input id="cryptoPassInput" class="cs-input" type="password" placeholder="Passphrase..." style="flex:1;" />
        <button id="cryptoConfirmBtn" class="cs-btn cs-btn-sm cs-btn-primary">${f.encrypted ? "Unlock" : "Lock File"}</button>
      </div>`;

    body.querySelector("#cryptoConfirmBtn").addEventListener("click", async () => {
      const pass = body.querySelector("#cryptoPassInput").value;
      if (!pass) return;
      try {
        const cur = await getBlob(f.id);
        const next = f.encrypted ? await decryptBase64(cur, pass) : await encryptBase64(cur, pass);
        await putBlob(f.id, next);
        f.encrypted = !f.encrypted;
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
      showToast("Unlock the file before saving.");
      toggleEncryptFile(f);
      return;
    }
    const b64 = await getBlob(f.id);
    if (!b64) return;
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
      { label: "Connect / Manage Telegram Account", action: () => openTgAuthModal("account") },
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

    await ensureStarterSamples();
    await refreshTgStatus();
    renderAll();

    // Navigation & Theme Toggle Icon
    document.querySelectorAll("[data-tab]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.tab)));
    document.querySelectorAll("[data-nav]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.nav)));
    document.querySelectorAll("[data-jump]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.jump)));

    document.getElementById("themeToggleBtn").addEventListener("click", cycleTheme);
    document.getElementById("navUploadBtn").addEventListener("click", handleUploadFlow);
    document.getElementById("driveUploadBtn").addEventListener("click", handleUploadFlow);
    document.getElementById("dropzone").addEventListener("click", handleUploadFlow);
    document.getElementById("fileInputHidden").addEventListener("change", (e) => {
      void handleWebFileList(e.target.files);
      e.target.value = "";
    });

    // Telegram Modal Triggers
    document.getElementById("tgAccountBtn").addEventListener("click", () => openTgAuthModal("account"));
    document.getElementById("heroConnectTgBtn").addEventListener("click", () => openTgAuthModal("account"));
    document.getElementById("bentoConnectTgBtn").addEventListener("click", () => openTgAuthModal("account"));
    document.getElementById("settingsOpenTgModalBtn").addEventListener("click", () => openTgAuthModal("account"));
    document.getElementById("driveSyncSavedBtn").addEventListener("click", () => {
      openTgAuthModal("account");
      if (isDesktop && tgAccountState.connected) void loadSavedMessagesIntoModal();
    });
    document.getElementById("closeTgModalBtn").addEventListener("click", closeTgAuthModal);
    document.getElementById("tgAuthModal").addEventListener("click", (e) => {
      if (e.target.id === "tgAuthModal") closeTgAuthModal();
    });
    document.getElementById("tgSegAccountBtn").addEventListener("click", () => switchTgModalTab("account"));
    document.getElementById("tgSegBotBtn").addEventListener("click", () => switchTgModalTab("bot"));
    document.getElementById("openMyTelegramBtn").addEventListener("click", () => {
      if (isDesktop) void desktop.openExternal("https://my.telegram.org/apps");
      else window.open("https://my.telegram.org/apps", "_blank", "noopener");
    });

    // Telegram Phone OTP Handlers
    document.getElementById("tgSendOtpBtn").addEventListener("click", async () => {
      const statusEl = document.getElementById("tgAccountStatusMsg");
      if (!isDesktop) {
        statusEl.textContent = "Phone MTProto login requires the ZynCloud Desktop App (Windows/macOS). Switch to 'Bot Token + Channel' for browser uploads.";
        return;
      }
      const apiId = document.getElementById("tgApiIdInput").value.trim();
      const apiHash = document.getElementById("tgApiHashInput").value.trim();
      const phoneNumber = document.getElementById("tgPhoneInput").value.trim();
      prefs.tgApiId = apiId;
      prefs.tgPhone = phoneNumber;
      savePrefs();

      statusEl.textContent = "Connecting to Telegram MTProto & requesting OTP...";
      const res = await desktop.tgSendCode({ apiId, apiHash, phoneNumber });
      if (!res.ok) {
        statusEl.textContent = `Error: ${res.error}`;
        return;
      }
      document.getElementById("tgOtpStepBox").style.display = "block";
      statusEl.textContent = res.isCodeViaApp
        ? "Code sent inside your Telegram app! Enter it above."
        : "SMS verification code sent! Enter it above.";
      document.getElementById("tgOtpCodeInput").focus();
    });

    document.getElementById("tgVerifyOtpBtn").addEventListener("click", async () => {
      const statusEl = document.getElementById("tgAccountStatusMsg");
      if (!isDesktop) return;
      const phoneCode = document.getElementById("tgOtpCodeInput").value.trim();
      const password = document.getElementById("tg2faPassInput").value;
      statusEl.textContent = "Verifying OTP with Telegram...";
      const res = await desktop.tgSignIn({ phoneCode, password });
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
      updateTelegramUI();
      showToast(`Signed in to Telegram (${res.user?.firstName || "Account"})!`);
    });

    document.getElementById("tgLogoutBtn").addEventListener("click", async () => {
      if (!isDesktop) return;
      await desktop.tgLogout();
      tgAccountState = { connected: false, user: null };
      document.getElementById("tgSavedList").innerHTML = "";
      updateTelegramUI();
      showToast("Disconnected Telegram account.");
    });

    document.getElementById("tgAccountAutoMirrorCheck").addEventListener("change", (e) => {
      prefs.tgAccountAutoMirror = e.target.checked;
      savePrefs();
    });

    document.getElementById("tgImportSavedBtn").addEventListener("click", () => {
      void loadSavedMessagesIntoModal();
    });

    // Modal Bot Token Sync
    document.getElementById("modalSaveBotBtn").addEventListener("click", () => {
      prefs.tgToken = document.getElementById("modalBotTokenInput").value.trim();
      prefs.tgChatId = document.getElementById("modalBotChatInput").value.trim();
      prefs.tgAutoMirror = document.getElementById("modalBotMirrorCheck").checked;
      savePrefs();
      syncTelegramInputs();
      updateTelegramUI();
      document.getElementById("modalBotStatusMsg").textContent = "Bot Bridge saved locally.";
      showToast("Saved Telegram Bot Channel Bridge.");
    });

    document.getElementById("modalTestBotBtn").addEventListener("click", async () => {
      const token = document.getElementById("modalBotTokenInput").value.trim();
      const out = document.getElementById("modalBotStatusMsg");
      if (!token) {
        out.textContent = "Enter a Bot Token first.";
        return;
      }
      out.textContent = "Testing api.telegram.org...";
      try {
        const res = isDesktop
          ? await desktop.telegramRequest({ token, method: "getMe" })
          : await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json();
        out.textContent = res.ok ? `Connected Bot: @${res.result.username}` : `Error: ${res.description || "Unauthorized"}`;
      } catch {
        out.textContent = "Network error reaching api.telegram.org.";
      }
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

    document.getElementById("newFolderBtn").addEventListener("click", () => {
      const name = prompt("New folder name:");
      if (!name || !name.trim()) return;
      state.folders.splice(state.folders.length - 1, 0, { id: uid(), name: name.trim(), system: false });
      saveMeta();
      renderFolders();
    });

    // Desktop sync actions
    document.getElementById("addWatchFolderBtn").addEventListener("click", async () => {
      if (!isDesktop) {
        showToast("Launch the ZynCloud Desktop App (npm run dev) to attach local OS folders.");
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
      else showToast("Disk vault directory is managed inside Desktop app.");
    });

    // Settings
    document.getElementById("saveTgBtn").addEventListener("click", () => {
      prefs.tgToken = document.getElementById("tgTokenInput").value.trim();
      prefs.tgChatId = document.getElementById("tgChatInput").value.trim();
      prefs.tgAutoMirror = document.getElementById("tgAutoMirrorCheck").checked;
      savePrefs();
      syncTelegramInputs();
      updateTelegramUI();
      showToast("Saved Telegram Cloud Bridge settings.");
    });
    document.getElementById("testTgBtn").addEventListener("click", async () => {
      const token = document.getElementById("tgTokenInput").value.trim();
      const out = document.getElementById("tgTestResult");
      if (!token) {
        out.textContent = "Enter a Bot Token first.";
        return;
      }
      out.textContent = "Connecting to api.telegram.org...";
      try {
        const res = isDesktop
          ? await desktop.telegramRequest({ token, method: "getMe" })
          : await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json();
        out.textContent = res.ok ? `Connected: @${res.result.username}` : `Error: ${res.description || "Unauthorized"}`;
      } catch {
        out.textContent = "Network error reaching api.telegram.org.";
      }
    });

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
      a.download = "zyncloud-vault-index.json";
      a.click();
    });
    document.getElementById("resetDemoBtn").addEventListener("click", async () => {
      await ensureStarterSamples(true);
      renderAll();
      showToast("Restored starter sample files.");
    });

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
