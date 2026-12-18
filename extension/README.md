# AutoVault — Chrome Extension (Manifest V3)

AutoVault is a local-first personal password manager built on Chrome Manifest V3 and the Web Crypto API. All credentials are encrypted locally using AES-256-GCM with keys derived via PBKDF2-HMAC-SHA256 (310,000 iterations). No external servers, analytics, or cloud databases are used.

## Installation (Load Unpacked in Chrome)

1. Download or extract the `extension/` folder (or unzip `autovault-extension.zip`).
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked**.
5. Select the folder containing `manifest.json`.
6. Pin **AutoVault** to the Chrome toolbar and click its icon to create your Master Password.

## Core Architecture

- `manifest.json` — Manifest V3 configuration with minimal permissions (`storage`, `alarms`) and strict extension CSP (`script-src 'self'; object-src 'self';`).
- `background.js` — Service worker holding the derived `CryptoKey` exclusively in memory, handling PBKDF2 key derivation, AES-GCM encryption/decryption, duplicate prevention, website authorization, and strict runtime message validation.
- `content.js` — Capture-phase form interception (`preventDefault()` for unauthorized websites), Shadow DOM `#autovault-consent` authorization modal, submission state machine, and one-time `form.requestSubmit(originalSubmitter)` resumption.
- `lib/crypto.js` — Web Crypto PBKDF2 (310,000 iterations) and AES-256-GCM with fresh 12-byte IVs.
- `lib/vault-rules.js` — Origin normalization, whitespace username normalization, duplicate detection rules, and dashboard sorting/filtering.
- `popup.html`, `popup.css`, `popup.js` — Vault setup, unlock/lock, dashboard stats, search/filter/sort, reveal-with-auto-hide, copy, edit, delete, and Authorized Websites management.
- `options.html`, `options.css`, `options.js` — Auto-lock inactivity configuration and vault reset.

## Duplicate Prevention Rules

One encrypted record is maintained per normalized website origin (`https://domain`) and trimmed username:

1. **Same website + same username + same password**: Keeps the existing record unchanged and updates `lastUsedAt`.
2. **Same website + same username + different password**: Replaces the encrypted credential, updates `updatedAt`, and preserves the original record `id`.
3. **Same website + different username**: Saved as a separate account record.
4. **Different website + same username**: Saved as a separate account record.

## AJAX & JavaScript-Driven Login Limitations

Standard HTML `<form>` logins are reliably intercepted in the capture phase and resumed via `form.requestSubmit(originalSubmitter)` after authorization, preserving native HTML5 validation.

For websites that handle authentication purely with non-form `<button type="button">` click handlers (`fetch()` / XHR without a `<form>` `submit` event):
- AutoVault performs safe, best-effort credential capture on **already-authorized** websites without interfering with the site's click listeners.
- Because non-form JavaScript handlers do not expose a native `requestSubmit()` boundary, AutoVault does not block or spoof non-form clicks on unauthorized websites, avoiding broken single-page login flows.

## Testing Checklist

1. **First-time login**: Submit a standard login form on an unauthorized site -> `#autovault-consent` modal opens before the site receives the submission.
2. **Cancel**: Click **Cancel** -> modal closes, nothing is saved, site does not receive login.
3. **Allow & Continue**: Click **Allow & Continue** -> button disables, credential encrypts & saves, site is authorized, modal closes, and `form.requestSubmit(originalSubmitter)` submits the form once.
4. **Double-click guard**: Rapidly clicking **Allow & Continue** results in a single save and single submission.
5. **Modal isolation**: Clicks inside `#autovault-consent` never trigger login detection.
6. **Repeat login / Password change / Second account**: Verifies no duplicates, password update in place, and separate records for distinct usernames.
7. **Lock & Service Worker restart**: Locking or restarting the service worker clears the in-memory `CryptoKey` while keeping encrypted records intact.
8. **Revoke website**: Revoking access stops automatic saving on future logins while preserving previously saved credentials.
