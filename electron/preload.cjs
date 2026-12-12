const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("zyncloudDesktop", {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("zyncloud:info"),
  pickFiles: () => ipcRenderer.invoke("zyncloud:pick-files"),
  saveBlob: (id, base64) => ipcRenderer.invoke("zyncloud:save-blob", { id, base64 }),
  readBlob: (id) => ipcRenderer.invoke("zyncloud:read-blob", { id }),
  deleteBlob: (id) => ipcRenderer.invoke("zyncloud:delete-blob", { id }),
  exportFile: (name, base64) => ipcRenderer.invoke("zyncloud:export-file", { name, base64 }),
  addWatchFolder: () => ipcRenderer.invoke("zyncloud:add-watch-folder"),
  removeWatchFolder: (folder) => ipcRenderer.invoke("zyncloud:remove-watch-folder", folder),
  scanWatchFolders: () => ipcRenderer.invoke("zyncloud:scan-watch-folders"),
  updatePrefs: (prefs) => ipcRenderer.invoke("zyncloud:update-prefs", prefs),
  openVaultDir: () => ipcRenderer.invoke("zyncloud:open-vault-dir"),
  openExternal: (url) => ipcRenderer.invoke("zyncloud:open-external", url),
  telegramRequest: (payload) => ipcRenderer.invoke("zyncloud:telegram-request", payload),
  tgStatus: () => ipcRenderer.invoke("zyncloud:tg-status"),
  tgSendCode: (payload) => ipcRenderer.invoke("zyncloud:tg-send-code", payload),
  tgSignIn: (payload) => ipcRenderer.invoke("zyncloud:tg-sign-in", payload),
  tgLogout: () => ipcRenderer.invoke("zyncloud:tg-logout"),
  tgUploadSaved: (payload) => ipcRenderer.invoke("zyncloud:tg-upload-saved", payload),
  tgListSaved: () => ipcRenderer.invoke("zyncloud:tg-list-saved"),
  tgDownloadSaved: (messageId) => ipcRenderer.invoke("zyncloud:tg-download-saved", { messageId }),
  onSyncFile: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("zyncloud:sync-file", handler);
    return () => ipcRenderer.removeListener("zyncloud:sync-file", handler);
  },
  onQuickUpload: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("zyncloud:quick-upload", handler);
    return () => ipcRenderer.removeListener("zyncloud:quick-upload", handler);
  },
  onSyncState: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("zyncloud:sync-state", handler);
    return () => ipcRenderer.removeListener("zyncloud:sync-state", handler);
  },
});
