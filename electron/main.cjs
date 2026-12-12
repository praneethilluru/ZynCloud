const { app, BrowserWindow, Tray, Menu, dialog, ipcMain, globalShortcut, nativeImage, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { CustomFile } = require("telegram/client/uploads");

const ROOT = path.resolve(__dirname, "..");
let mainWindow = null;
let tray = null;
let isQuitting = false;
let syncPaused = false;
let minimizeToTray = true;
const watchers = new Map();

// Active Telegram MTProto session state
let tgClient = null;
let pendingTgAuth = null;

function userDataFile(name) {
  return path.join(app.getPath("userData"), name);
}

function vaultBlobsDir() {
  const dir = userDataFile("vault-blobs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function loadWindowState() {
  try {
    return JSON.parse(fs.readFileSync(userDataFile("window-state.json"), "utf8"));
  } catch {
    return { width: 1320, height: 840 };
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getBounds();
    fs.writeFileSync(
      userDataFile("window-state.json"),
      JSON.stringify({ ...bounds, isMaximized: mainWindow.isMaximized() }),
      "utf8"
    );
  } catch {
    // ignore
  }
}

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(userDataFile("desktop-settings.json"), "utf8"));
  } catch {
    return { watchedFolders: [], minimizeToTray: true, launchAtLogin: false };
  }
}

function saveSettings(next) {
  fs.writeFileSync(userDataFile("desktop-settings.json"), JSON.stringify(next, null, 2), "utf8");
}

function loadTgSessionData() {
  try {
    return JSON.parse(fs.readFileSync(userDataFile("tg-session.json"), "utf8"));
  } catch {
    return null;
  }
}

function saveTgSessionData(data) {
  fs.writeFileSync(userDataFile("tg-session.json"), JSON.stringify(data, null, 2), "utf8");
}

function clearTgSessionData() {
  const fp = userDataFile("tg-session.json");
  if (fs.existsSync(fp)) fs.unlinkSync(fp);
}

function serializeTgUser(me) {
  if (!me) return null;
  return {
    id: me.id ? String(me.id) : "",
    firstName: me.firstName || "",
    lastName: me.lastName || "",
    username: me.username || "",
    phone: me.phone || "",
  };
}

async function ensureTgClientConnected() {
  if (tgClient && tgClient.connected) return tgClient;
  const saved = loadTgSessionData();
  if (!saved || !saved.sessionString || !saved.apiId || !saved.apiHash) {
    return null;
  }
  const client = new TelegramClient(
    new StringSession(saved.sessionString),
    Number(saved.apiId),
    saved.apiHash,
    { connectionRetries: 3 }
  );
  client.setLogLevel("none");
  await client.connect();
  const authorized = await client.checkAuthorization();
  if (!authorized) {
    await client.disconnect().catch(() => {});
    return null;
  }
  tgClient = client;
  return tgClient;
}

function emitRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function startWatcherForFolder(folderPath) {
  if (watchers.has(folderPath) || !fs.existsSync(folderPath)) return;
  const debounceTimers = new Map();

  try {
    const watcher = fs.watch(folderPath, { recursive: true }, (_eventType, filename) => {
      if (syncPaused || !filename) return;
      const fullPath = path.join(folderPath, filename);
      if (debounceTimers.has(fullPath)) clearTimeout(debounceTimers.get(fullPath));
      debounceTimers.set(
        fullPath,
        setTimeout(() => {
          debounceTimers.delete(fullPath);
          try {
            if (!fs.existsSync(fullPath)) return;
            const st = fs.statSync(fullPath);
            if (!st.isFile() || st.size > 50 * 1024 * 1024) return;
            const data = fs.readFileSync(fullPath);
            const sha256 = crypto.createHash("sha256").update(data).digest("hex");
            emitRenderer("zyncloud:sync-file", {
              folderPath,
              filePath: fullPath,
              name: path.basename(fullPath),
              size: st.size,
              sha256,
              base64: data.toString("base64"),
              modifiedAt: st.mtimeMs,
            });
          } catch {
            // ignore transient file lock
          }
        }, 450)
      );
    });
    watchers.set(folderPath, watcher);
  } catch {
    // fallback if platform lacks recursive watch
  }
}

function stopWatcherForFolder(folderPath) {
  const w = watchers.get(folderPath);
  if (w) {
    w.close();
    watchers.delete(folderPath);
  }
}

function createTray() {
  const iconPath = path.join(ROOT, "build", "icon.png");
  let img = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (!img.isEmpty()) {
    img = img.resize({ width: 18, height: 18 });
  }
  tray = new Tray(img);
  tray.setToolTip("ZynCloud — Telegram Unlimited Drive");

  const rebuildMenu = () => {
    const menu = Menu.buildFromTemplate([
      {
        label: "Open ZynCloud",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: "Quick Upload (Ctrl/Cmd+Shift+U)",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
            emitRenderer("zyncloud:quick-upload", {});
          }
        },
      },
      {
        label: syncPaused ? "Resume Folder Sync" : "Pause Folder Sync",
        click: () => {
          syncPaused = !syncPaused;
          emitRenderer("zyncloud:sync-state", { paused: syncPaused });
          rebuildMenu();
        },
      },
      {
        label: "Open Local Vault Folder",
        click: () => shell.openPath(vaultBlobsDir()),
      },
      { type: "separator" },
      {
        label: "Quit ZynCloud",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on("double-click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  const state = loadWindowState();
  const isMac = process.platform === "darwin";

  mainWindow = new BrowserWindow({
    width: state.width || 1320,
    height: state.height || 840,
    x: state.x,
    y: state.y,
    minWidth: 940,
    minHeight: 620,
    title: "ZynCloud",
    icon: path.join(ROOT, "build", "icon.png"),
    backgroundColor: "#0f0f12",
    titleBarStyle: isMac ? "hiddenInset" : "default",
    trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (state.isMaximized) mainWindow.maximize();

  mainWindow.loadFile(path.join(ROOT, "src", "index.html"));

  mainWindow.on("close", (e) => {
    saveWindowState();
    if (!isQuitting && minimizeToTray && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("resize", saveWindowState);
  mainWindow.on("move", saveWindowState);
}

app.whenReady().then(() => {
  const settings = loadSettings();
  minimizeToTray = settings.minimizeToTray !== false;
  for (const folder of settings.watchedFolders || []) {
    startWatcherForFolder(folder);
  }

  createWindow();
  createTray();

  try {
    globalShortcut.register("CommandOrControl+Shift+U", () => {
      if (mainWindow) {
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.focus();
        emitRenderer("zyncloud:quick-upload", {});
      }
    });
  } catch {
    // ignore if shortcut held elsewhere
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (mainWindow) mainWindow.show();
  });
});

app.on("before-quit", async () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  for (const watcher of watchers.values()) watcher.close();
  watchers.clear();
  if (tgClient) await tgClient.disconnect().catch(() => {});
  if (pendingTgAuth?.client) await pendingTgAuth.client.disconnect().catch(() => {});
});

// Core desktop IPC handlers
ipcMain.handle("zyncloud:info", () => ({
  platform: process.platform,
  arch: process.arch,
  version: app.getVersion(),
  vaultDir: vaultBlobsDir(),
  settings: loadSettings(),
  syncPaused,
}));

ipcMain.handle("zyncloud:pick-files", async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
  });
  if (res.canceled) return [];
  return res.filePaths.map((fp) => {
    const data = fs.readFileSync(fp);
    const st = fs.statSync(fp);
    return {
      name: path.basename(fp),
      size: st.size,
      sha256: crypto.createHash("sha256").update(data).digest("hex"),
      base64: data.toString("base64"),
      sourcePath: fp,
    };
  });
});

ipcMain.handle("zyncloud:save-blob", (_evt, { id, base64 }) => {
  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  const dest = path.join(vaultBlobsDir(), `${safeId}.bin`);
  fs.writeFileSync(dest, Buffer.from(base64, "base64"));
  return dest;
});

ipcMain.handle("zyncloud:read-blob", (_evt, { id }) => {
  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  const dest = path.join(vaultBlobsDir(), `${safeId}.bin`);
  if (!fs.existsSync(dest)) return null;
  return fs.readFileSync(dest).toString("base64");
});

ipcMain.handle("zyncloud:delete-blob", (_evt, { id }) => {
  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  const dest = path.join(vaultBlobsDir(), `${safeId}.bin`);
  if (fs.existsSync(dest)) fs.unlinkSync(dest);
  return true;
});

ipcMain.handle("zyncloud:export-file", async (_evt, { name, base64 }) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: name,
  });
  if (res.canceled || !res.filePath) return false;
  fs.writeFileSync(res.filePath, Buffer.from(base64, "base64"));
  return res.filePath;
});

ipcMain.handle("zyncloud:add-watch-folder", async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
  });
  if (res.canceled || !res.filePaths[0]) return loadSettings().watchedFolders || [];
  const folder = res.filePaths[0];
  const s = loadSettings();
  const list = Array.from(new Set([...(s.watchedFolders || []), folder]));
  s.watchedFolders = list;
  saveSettings(s);
  startWatcherForFolder(folder);
  return list;
});

ipcMain.handle("zyncloud:remove-watch-folder", (_evt, folder) => {
  const s = loadSettings();
  s.watchedFolders = (s.watchedFolders || []).filter((f) => f !== folder);
  saveSettings(s);
  stopWatcherForFolder(folder);
  return s.watchedFolders;
});

ipcMain.handle("zyncloud:scan-watch-folders", () => {
  const s = loadSettings();
  const found = [];
  for (const dir of s.watchedFolders || []) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fp = path.join(dir, entry.name);
      const st = fs.statSync(fp);
      if (st.size > 50 * 1024 * 1024) continue;
      const data = fs.readFileSync(fp);
      found.push({
        folderPath: dir,
        filePath: fp,
        name: entry.name,
        size: st.size,
        sha256: crypto.createHash("sha256").update(data).digest("hex"),
        base64: data.toString("base64"),
      });
    }
  }
  return found;
});

ipcMain.handle("zyncloud:update-prefs", (_evt, prefs) => {
  const s = { ...loadSettings(), ...prefs };
  if (typeof s.minimizeToTray === "boolean") minimizeToTray = s.minimizeToTray;
  if (typeof prefs.launchAtLogin === "boolean") {
    try {
      app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin });
    } catch {
      // ignore on dev unpackaged
    }
  }
  saveSettings(s);
  return s;
});

ipcMain.handle("zyncloud:open-vault-dir", () => shell.openPath(vaultBlobsDir()));
ipcMain.handle("zyncloud:open-external", (_evt, url) => shell.openExternal(url));

ipcMain.handle("zyncloud:telegram-request", async (_evt, { token, method, chatId, filename, base64 }) => {
  const endpoint = `https://api.telegram.org/bot${token}/${method}`;
  if (method === "sendDocument") {
    const form = new FormData();
    form.append("chat_id", chatId);
    const blob = new Blob([Buffer.from(base64, "base64")]);
    form.append("document", blob, filename);
    const resp = await fetch(endpoint, { method: "POST", body: form });
    return resp.json();
  }
  const resp = await fetch(endpoint);
  return resp.json();
});

// Telegram Account MTProto handlers (phone + OTP + optional 2FA -> Saved Messages)
ipcMain.handle("zyncloud:tg-status", async () => {
  const saved = loadTgSessionData();
  if (!saved || !saved.sessionString) {
    return { connected: false, user: null, apiId: saved?.apiId || "" };
  }
  try {
    const client = await ensureTgClientConnected();
    if (!client) return { connected: false, user: null, apiId: saved.apiId || "" };
    const me = await client.getMe();
    const user = serializeTgUser(me);
    saveTgSessionData({ ...saved, user });
    return { connected: true, user, apiId: saved.apiId };
  } catch (err) {
    return { connected: false, user: saved.user || null, apiId: saved.apiId || "", error: err?.message || "Offline" };
  }
});

ipcMain.handle("zyncloud:tg-send-code", async (_evt, { apiId, apiHash, phoneNumber }) => {
  try {
    const numId = Number(apiId);
    const cleanHash = String(apiHash || "").trim();
    const cleanPhone = String(phoneNumber || "").trim();
    if (!numId || !cleanHash || !cleanPhone) {
      return { ok: false, error: "API ID, API Hash, and Phone Number are required." };
    }

    if (pendingTgAuth?.client) {
      await pendingTgAuth.client.disconnect().catch(() => {});
      pendingTgAuth = null;
    }

    const client = new TelegramClient(new StringSession(""), numId, cleanHash, { connectionRetries: 3 });
    client.setLogLevel("none");
    await client.connect();
    const res = await client.sendCode({ apiId: numId, apiHash: cleanHash }, cleanPhone);
    pendingTgAuth = {
      client,
      apiId: numId,
      apiHash: cleanHash,
      phoneNumber: cleanPhone,
      phoneCodeHash: res.phoneCodeHash,
      needsPassword: false,
    };
    return { ok: true, isCodeViaApp: Boolean(res.isCodeViaApp) };
  } catch (err) {
    return { ok: false, error: err?.errorMessage || err?.message || "Failed to send OTP code." };
  }
});

ipcMain.handle("zyncloud:tg-sign-in", async (_evt, { phoneCode, password }) => {
  if (!pendingTgAuth || !pendingTgAuth.client) {
    return { ok: false, error: "No active login request. Send a verification code first." };
  }
  const { client, apiId, apiHash, phoneNumber, phoneCodeHash } = pendingTgAuth;
  try {
    if (!pendingTgAuth.needsPassword) {
      try {
        await client.invoke(
          new Api.auth.SignIn({
            phoneNumber,
            phoneCodeHash,
            phoneCode: String(phoneCode || "").trim(),
          })
        );
      } catch (err) {
        if (String(err?.errorMessage || err?.message || "").includes("SESSION_PASSWORD_NEEDED")) {
          pendingTgAuth.needsPassword = true;
          if (!password) {
            return { ok: false, needsPassword: true, error: "2FA password required to finish login." };
          }
          await client.signInWithPassword(
            { apiId, apiHash },
            {
              password: async () => String(password),
              onError: (pwErr) => {
                throw pwErr;
              },
            }
          );
        } else {
          throw err;
        }
      }
    } else {
      await client.signInWithPassword(
        { apiId, apiHash },
        {
          password: async () => String(password || ""),
          onError: (pwErr) => {
            throw pwErr;
          },
        }
      );
    }

    const me = await client.getMe();
    const user = serializeTgUser(me);
    const sessionString = client.session.save();
    saveTgSessionData({ apiId, apiHash, sessionString, user });
    if (tgClient && tgClient !== client) await tgClient.disconnect().catch(() => {});
    tgClient = client;
    pendingTgAuth = null;
    return { ok: true, user };
  } catch (err) {
    return { ok: false, error: err?.errorMessage || err?.message || "Verification failed." };
  }
});

ipcMain.handle("zyncloud:tg-logout", async () => {
  if (tgClient) {
    await tgClient.disconnect().catch(() => {});
    tgClient = null;
  }
  if (pendingTgAuth?.client) {
    await pendingTgAuth.client.disconnect().catch(() => {});
    pendingTgAuth = null;
  }
  clearTgSessionData();
  return { ok: true };
});

ipcMain.handle("zyncloud:tg-upload-saved", async (_evt, { name, base64 }) => {
  try {
    const client = await ensureTgClientConnected();
    if (!client) return { ok: false, error: "Telegram account not connected." };
    const buf = Buffer.from(base64, "base64");
    const file = new CustomFile(name, buf.length, "", buf);
    const msg = await client.sendFile("me", {
      file,
      caption: `ZynCloud · ${name}`,
      forceDocument: true,
    });
    return { ok: true, messageId: msg?.id || null };
  } catch (err) {
    return { ok: false, error: err?.message || "Upload to Saved Messages failed." };
  }
});

ipcMain.handle("zyncloud:tg-list-saved", async () => {
  try {
    const client = await ensureTgClientConnected();
    if (!client) return { ok: false, items: [], error: "Telegram account not connected." };
    const msgs = await client.getMessages("me", { limit: 40 });
    const items = [];
    for (const m of msgs) {
      if (!m || !m.document) continue;
      const attrs = m.document.attributes || [];
      const fnAttr = attrs.find((a) => a.fileName);
      items.push({
        messageId: m.id,
        name: fnAttr?.fileName || `telegram-file-${m.id}`,
        size: Number(m.document.size || 0),
        mimeType: m.document.mimeType || "application/octet-stream",
        date: (m.date || 0) * 1000,
        caption: m.message || "",
      });
    }
    return { ok: true, items };
  } catch (err) {
    return { ok: false, items: [], error: err?.message || "Failed to list Saved Messages." };
  }
});

ipcMain.handle("zyncloud:tg-download-saved", async (_evt, { messageId }) => {
  try {
    const client = await ensureTgClientConnected();
    if (!client) return { ok: false, error: "Telegram account not connected." };
    const msgs = await client.getMessages("me", { ids: [Number(messageId)] });
    if (!msgs || !msgs[0]) return { ok: false, error: "Message not found." };
    const buf = await client.downloadMedia(msgs[0], {});
    if (!buf) return { ok: false, error: "Empty download buffer." };
    return { ok: true, base64: Buffer.from(buf).toString("base64") };
  } catch (err) {
    return { ok: false, error: err?.message || "Download failed." };
  }
});
