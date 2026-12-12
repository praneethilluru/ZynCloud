<div align="center">

<img src="./src/assets/zynsilo-logo.svg" alt="ZynSilo Logo" width="88" height="88" />

# ZynSilo

**Unlimited private cloud drive, AES-256-GCM media vault, and real-time Windows & macOS desktop sync.**

[![License: MIT](https://img.shields.io/badge/License-MIT-0D44E8.svg?style=flat-square)](./LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Web-0F0F12?style=flat-square)](#windows--macos-desktop-builds)
[![Encryption](https://img.shields.io/badge/Crypto-WebCrypto%20AES--256--GCM-14B65B?style=flat-square)](#key-features)

</div>

---

## Key Features

- **CleanShot-Inspired Studio UI & Multi-Theme Engine:** Switch smoothly between **Crisp Light**, **Studio Dark**, **Midnight Blue**, and **System** modes with frosted glass navigation, Bento grids, and `Ctrl/Cmd+K` Command Palette.
- **Full Cloud Drive & Media Gallery:** Drag-and-drop multi-file upload, custom folder hierarchy, grid/list views, instant media lightbox previews (images, video, audio, markdown, JSON), starring, and Trash/Restore.
- **Client-Side AES-256-GCM Vault:** Lock sensitive files locally with PBKDF2-SHA256 passphrases before saving or syncing.
- **Windows & macOS Native Desktop App:** Built with Electron + native system tray / menu bar companion, global quick-drop hotkey (`Ctrl/Cmd+Shift+U`), persistent window bounds, native file/folder dialogs, and real-time recursive **Folder Auto-Sync** with SHA-256 deduplication.
- **Optional Telegram Unlimited Cloud Bridge:** Connect your `@BotFather` token and private channel ID in Settings to automatically mirror encrypted chunks to Telegram Cloud.

---

## Getting Started

```bash
# Install dependencies
npm install

# Launch the Desktop App (Windows & macOS)
npm run dev

# Or launch the standalone Web Studio UI on http://localhost:4173
npm run web
```

---

## Windows & macOS Desktop Builds

```bash
# Build Windows NSIS installer (.exe) + Portable binary into ./release
npm run build:win

# Build macOS Universal (.dmg + .zip for Apple Silicon & Intel) into ./release
npm run build:mac
```

A GitHub Actions workflow (`.github/workflows/build-desktop.yml`) is included to automatically produce Windows and macOS artifacts on release tags (`v*`) or manual dispatch.

---

## License

Developed by **Praneeth Reddy Illuru** and licensed under the [MIT License](./LICENSE).
