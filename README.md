<div align="center">

<img src="./src/assets/zyncloud-logo.png" alt="ZynCloud Logo" width="112" height="112" />

# ZynCloud

**Infinite Cloud Space. Zero Monthly Limits.**  
An unlimited private cloud workspace &amp; encrypted desktop drive powered by your own Telegram Account — featuring **Windows**, **macOS**, and **Web Studio** support.

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-0D44E8.svg?style=for-the-badge)](./LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Web-0F0F12?style=for-the-badge)](#windows--macos-desktop-installers)
[![Telegram MTProto](https://img.shields.io/badge/Storage-Telegram%20Saved%20Messages-26A5E4?style=for-the-badge)](#how-telegram-account-storage-works)
[![WebCrypto](https://img.shields.io/badge/Encryption-AES--256--GCM-14B65B?style=for-the-badge)](#security--privacy)

<p>
  <a href="#key-features">Features</a> •
  <a href="#how-telegram-account-storage-works">Telegram Login</a> •
  <a href="#getting-started">Quick Start</a> •
  <a href="#windows--macos-desktop-installers">Desktop Builds</a> •
  <a href="#project-architecture">Architecture</a> •
  <a href="#license">License</a>
</p>

</div>

---

## Overview

**ZynCloud** turns your personal **Telegram Saved Messages (`"me"`)** into a full-featured, organized cloud drive and media vault. Instead of paying recurring cloud subscriptions or hitting artificial storage caps, all uploads are streamed directly to your connected Telegram account via **GramJS MTProto** while giving you a refined **macOS/Windows Studio UI** with folders, instant previews, bulk actions, and zero-knowledge client-side AES-256-GCM encryption.

---

## Key Features

### Unlimited Single-Account Telegram Storage
- **Direct Phone + OTP Login (`MTProto`):** Sign in securely using your Telegram Phone Number (+ optional 2FA password) in both the **Desktop App** and **Web Studio**. Once signed in, your live **Telegram Account Name** appears across the header, workspace banner, and storage sidebar.
- **Telegram-Only Zero-Disk Mode:** Automatically purges local duplicate copies after confirmed upload to Telegram Saved Messages and fetches media on demand whenever you preview or download.
- **Two-Way Saved Messages Sync:** Pull previously uploaded documents straight from your Telegram Saved Messages back into your ZynCloud index with one click.

### Smart Cloud Workspace
- **`+ New` Creation Menu:** Upload multiple files at once, create nested folders (including custom folder removal), or write **Cloud Notes (`.md`)** directly inside ZynCloud.
- **Locations & Breadcrumbs:** Dedicated views for **My Drive**, **Recent**, **Starred**, **Shared Links**, custom folders, and **Trash** (with one-click restore or **Empty Trash**).
- **Bulk Selection & File Context Menu (`⋮`):** Multi-select files for batch move, star, Telegram upload, or trash — plus single-file **Rename**, **Move to Folder**, **Share Metadata Copy**, **Encrypt/Decrypt**, **Preview Lightbox**, and **Download**.
- **Lightbox & Media Gallery:** Preview images, video, audio, Markdown, and JSON cleanly alongside live SHA-256 checksums.

### Studio Design, Themes & Shortcuts
- **Custom Typography & Micro-Animations:** Built with *Plus Jakarta Sans*, *Inter*, and *JetBrains Mono*, staggered Bento cards, and smooth view transitions.
- **Animated Theme Switcher:** Toggle seamlessly between **Crisp Light** (Sun), **Studio Dark** (Moon), and **Midnight Blue** (Sparkles).
- **Command Palette (`Ctrl/Cmd + K`):** Instantly jump to any view, switch themes, open Telegram login, create notes, or search files by name, SHA-256 digest, or Telegram Message ID.

### Native Windows & macOS Desktop Companion
- **System Tray / Menu Bar App:** Persistent background tray icon, saved window bounds, minimize-to-tray, and optional launch-at-login.
- **Global Quick-Drop Shortcut:** Trigger instant uploads from anywhere with `Ctrl/Cmd + Shift + U`.
- **Recursive OS Folder Auto-Sync:** Watch local directories with SHA-256 deduplication so newly added desktop files automatically mirror into your Telegram account.

---

## How Telegram Account Storage Works

1. Visit [my.telegram.org/apps](https://my.telegram.org/apps) and create an app once to obtain your personal `API ID` and `API Hash`.
2. Launch ZynCloud and click **Connect Telegram** in the navbar or Overview hero.
3. Enter your `API ID`, `API Hash`, and phone number (with country code), then click **Send OTP**.
4. Enter the verification code sent to your Telegram app (and your 2FA password if enabled).
5. ZynCloud stores your `StringSession` locally on your machine (`userData/tg-session.json` on Desktop or `~/.zyncloud/tg-web-session.json` in Web Studio) and displays your **Telegram Account Name** across the UI.
6. Every file or Cloud Note you upload is sent straight into your private **Saved Messages (`"me"`)**.

---

## Security & Privacy

- **Client-Side Encryption Vault:** Lock sensitive files before upload using **PBKDF2 (100,000 iterations, SHA-256)** key derivation and **WebCrypto AES-256-GCM** encryption. Passphrases never leave your device.
- **Zero Central Server / Telemetry:** ZynCloud communicates solely between your machine and Telegram's official MTProto data centers. No external analytics, accounts, or proprietary servers sit in between.

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) v20+ (v22 recommended)
- npm v10+

### Run Locally

```bash
# 1. Clone your repository
git clone https://github.com/praneethilluru/UnlimCloud.git
cd UnlimCloud

# 2. Install dependencies
npm install

# 3. Launch the Desktop App (Windows or macOS)
npm run dev

# 4. Or launch the Browser Web Studio with the local Telegram MTProto bridge
npm run web
```

Open `http://127.0.0.1:4173/` when running `npm run web`.

---

## Windows & macOS Desktop Installers

Pre-configured **Electron Builder** scripts output installers into `./release`:

```bash
# Windows NSIS Installer (.exe) + Portable Executable (.exe)
npm run build:win

# macOS Universal Disk Image (.dmg) + Archive (.zip) — runs on macOS
npm run build:mac
```

### Automated Cross-Platform Releases (GitHub Actions)
Push a Git tag (for example `v2.0.0`) or run the **Build Windows & macOS Desktop Apps** workflow manually in GitHub Actions (`.github/workflows/build-desktop.yml`) to generate both:
- `zyncloud-windows-latest`: `ZynCloud Setup *.exe` and Portable `.exe`
- `zyncloud-macos-latest`: Universal Apple Silicon + Intel `.dmg` and `.zip`

---

## Project Architecture

```text
├── .github/workflows/
│   └── build-desktop.yml     # Automated Windows & macOS Electron builds
├── build/
│   ├── icon.ico              # Multi-resolution Windows app icon
│   └── icon.png              # 512px PNG icon for tray & macOS bundles
├── electron/
│   ├── main.cjs              # Electron main process, tray, shortcuts & FS watcher
│   ├── preload.cjs           # Context-isolated desktop IPC bridge
│   └── tg-service.cjs        # Shared GramJS Telegram MTProto auth & Saved Messages service
├── scripts/
│   └── serve-web.mjs         # Local static web server + /api/tg/* Telegram bridge
├── src/
│   ├── assets/
│   │   ├── zyncloud-logo.png # High-res ZynCloud emblem
│   │   └── zyncloud-logo.svg # Vector ZynCloud emblem
│   ├── app.js                # Drive workspace, crypto vault, lightbox & Telegram client logic
│   ├── index.html            # CleanShot-inspired multi-view shell
│   └── styles.css            # Light / Studio Dark / Midnight themes & micro-animations
├── LICENSE                   # GNU General Public License v3.0
├── NOTICE                    # Third-party upstream MIT attribution
└── package.json              # Scripts, Electron & Electron Builder config
```

---

## Author & License

- **Author & Maintainer:** **Praneeth Reddy Illuru**
- **License:** Distributed under the **GNU General Public License v3.0 (GPL-3.0)**. See [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE) for details.
