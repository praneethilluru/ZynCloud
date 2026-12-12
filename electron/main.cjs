const { app, BrowserWindow, Tray, Menu, dialog, ipcMain, globalShortcut, nativeImage, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createTelegramService } = require("./tg-service.cjs");

const ROOT = path.resolve(__dirname, "..");
let mainWindow = null;
let tray = null;
let isQuitting = false;
let syncPaused = false;
let minimizeToTray = true;
const watchers = new Map();

function userDataFile(name) {
  return path.join(app.getPath("userData"), name);
}

const tgService = createTelegramService(() => userDataFile("tg-session.json"));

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
        label: "Open Local Cache Folder",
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
  await tgService.disconnect();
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
ipcMain.handle("zyncloud:tg-status", () => tgService.getStatus());
ipcMain.handle("zyncloud:tg-send-code", (_evt, payload) => tgService.sendCode(payload));
ipcMain.handle("zyncloud:tg-sign-in", (_evt, payload) => tgService.signIn(payload));
ipcMain.handle("zyncloud:tg-logout", () => tgService.logout());
ipcMain.handle("zyncloud:tg-upload-saved", (_evt, payload) => tgService.uploadToSaved(payload));
ipcMain.handle("zyncloud:tg-list-saved", () => tgService.listSaved());
ipcMain.handle("zyncloud:tg-download-saved", (_evt, { messageId }) => tgService.downloadSaved(messageId));
