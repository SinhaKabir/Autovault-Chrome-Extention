# AutoVault — Chrome Extension & Interactive Verification Studio

This repository contains:

1. **`/extension/`** — The complete, production-ready Google Chrome Extension (Manifest V3).
2. **`/public/autovault-extension.zip`** — Ready-to-extract ZIP archive of `/extension/` for Chrome **Load unpacked**.
3. **`/src/`** — An interactive web testbed running on port `3000` that lets you run the AutoVault Extension Popup side-by-side with live simulated login forms (`#autovault-consent` interception + `form.requestSubmit()` resumption + real Web Crypto AES-256-GCM encryption), inspect every extension file, and download the ZIP package.

## Quick Start (Chrome Extension)

1. Unzip `public/autovault-extension.zip` (or use `/extension/` directly).
2. Open `chrome://extensions` in Google Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Click the AutoVault toolbar icon to create your Master Password.

See `/extension/README.md` for full architecture, security guarantees, duplicate rules, and testing instructions.
