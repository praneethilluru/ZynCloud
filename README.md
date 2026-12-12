<div align="center">

<img src="./src/assets/zyncloud-logo.svg" alt="ZynCloud Logo" width="96" height="96" />

# ZynCloud

**Unlimited private cloud drive powered by your Telegram account storage — featuring AES-256-GCM encryption, sleek studio themes, and native Windows & macOS desktop sync.**

[![License: MIT](https://img.shields.io/badge/License-MIT-0D44E8.svg?style=flat-square)](./LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Web-0F0F12?style=flat-square)](#windows--macos-desktop-builds)
[![Telegram Cloud](https://img.shields.io/badge/Backend-Telegram%20MTProto%20%2B%20Bot%20API-26A5E4?style=flat-square)](#connect-your-telegram-account)

</div>

---

## Key Features

- **Unlimited Telegram Cloud Storage:** Connect your **Telegram Account directly** (Phone + OTP verification via MTProto, storing files into *Saved Messages*) or pair a **Telegram Bot Token + Private Channel ID** to turn Telegram into a limitless cloud drive.
- **Refined Typography & Studio UI:** Powered by *Plus Jakarta Sans*, *Inter*, and *JetBrains Mono*, with staggered Bento animations, frosted glass header, `Ctrl/Cmd+K` Command Palette, and an **animated icon theme switcher** cycling **Crisp Light**, **Studio Dark**, and **Midnight Blue**.
- **Client-Side AES-256-GCM Vault:** Lock files locally with PBKDF2-SHA256 passphrases before saving or syncing to Telegram.
- **Full Drive & Media Lightbox:** Drag-and-drop multi-file upload, custom folders, Grid/List views, instant Lightbox preview (images, video, audio, markdown, JSON), starring, and Trash/Restore.
- **Windows & macOS Native Desktop App:** Built with Electron + native system tray / menu bar companion, global quick-drop hotkey (`Ctrl/Cmd+Shift+U`), persistent window bounds, native dialogs, and real-time recursive **Folder Auto-Sync** with SHA-256 deduplication.

---

## Connect Your Telegram Account

1. Launch ZynCloud (`npm run dev` or the Windows/macOS installer) and click **Connect Telegram** in the navbar or hero.
2. **Option A — Telegram Account Phone Login (Desktop App, MTProto):**
   - Get your `API ID` and `API Hash` from [my.telegram.org/apps](https://my.telegram.org/apps).
   - Enter your phone number, submit the verification code sent to your Telegram app (and 2FA password if enabled), and your session is stored locally on your machine. Uploads mirror straight to your **Saved Messages**.
3. **Option B — Telegram Bot Token + Private Channel (Desktop & Web):**
   - Create a bot via `@BotFather`, add it as Admin in a private channel, and paste your Bot Token + Chat ID.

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
