const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("zynsiloDesktop", {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("zynsilo:info"),
  pickFiles: () => ipcRenderer.invoke("zynsilo:pick-files"),
  saveBlob: (id, base64) => ipcRenderer.invoke("zynsilo:save-blob", { id, base64 }),
  readBlob: (id) => ipcRenderer.invoke("zynsilo:read-blob", { id }),
  deleteBlob: (id) => ipcRenderer.invoke("zynsilo:delete-blob", { id }),
  exportFile: (name, base64) => ipcRenderer.invoke("zynsilo:export-file", { name, base64 }),
  addWatchFolder: () => ipcRenderer.invoke("zynsilo:add-watch-folder"),
  removeWatchFolder: (folder) => ipcRenderer.invoke("zynsilo:remove-watch-folder", folder),
  scanWatchFolders: () => ipcRenderer.invoke("zynsilo:scan-watch-folders"),
  updatePrefs: (prefs) => ipcRenderer.invoke("zynsilo:update-prefs", prefs),
  openVaultDir: () => ipcRenderer.invoke("zynsilo:open-vault-dir"),
  openExternal: (url) => ipcRenderer.invoke("zynsilo:open-external", url),
  telegramRequest: (payload) => ipcRenderer.invoke("zynsilo:telegram-request", payload),
  onSyncFile: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("zynsilo:sync-file", handler);
    return () => ipcRenderer.removeListener("zynsilo:sync-file", handler);
  },
  onQuickUpload: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("zynsilo:quick-upload", handler);
    return () => ipcRenderer.removeListener("zynsilo:quick-upload", handler);
  },
  onSyncState: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("zynsilo:sync-state", handler);
    return () => ipcRenderer.removeListener("zynsilo:sync-state", handler);
  },
});
