(() => {
  'use strict';

  if (window.__AUTOVAULT_CONTENT_INITIALIZED__) {
    return;
  }
  window.__AUTOVAULT_CONTENT_INITIALIZED__ = true;

  const CONSENT_HOST_ID = 'autovault-consent';
  const PAGE_ORIGIN = window.location.origin;

  // Per-form submission state machine: 'idle' | 'pending' | 'bypass'
  const formStateMap = new WeakMap();

  // Cached authorization status kept synchronized with background storage
  let authCache = {
    loaded: false,
    authorized: false,
    unlocked: false,
    initialized: false,
  };

  let activeModalContext = null;

  function isInsideConsentModal(node) {
    if (!node || typeof node.closest !== 'function') return false;
    return Boolean(node.closest(`#${CONSENT_HOST_ID}`));
  }

  function isVisibleInput(el) {
    if (!el || el.disabled) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isNonLoginField(input) {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    const name = (input.getAttribute('name') || '').toLowerCase();
    const id = (input.getAttribute('id') || '').toLowerCase();
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    const placeholder = (input.getAttribute('placeholder') || '').toLowerCase();

    if (
      type === 'hidden' ||
      type === 'submit' ||
      type === 'button' ||
      type === 'reset' ||
      type === 'checkbox' ||
      type === 'radio' ||
      type === 'file' ||
      type === 'search'
    ) {
      return true;
    }

    if (autocomplete.startsWith('cc-') || /card|cvv|cvc|search|query|otp|totp|captcha/.test(`${name} ${id} ${placeholder}`)) {
      return true;
    }

    return false;
  }

  function scoreUsernameCandidate(input) {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    const name = (input.getAttribute('name') || '').toLowerCase();
    const id = (input.getAttribute('id') || '').toLowerCase();
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    const placeholder = (input.getAttribute('placeholder') || '').toLowerCase();
    const combined = `${name} ${id} ${placeholder}`;

    if (autocomplete === 'username' || autocomplete === 'email') return 100;
    if (type === 'email') return 90;
    if (/email|e-mail/.test(combined)) return 80;
    if (/user|login|account|uname|identifier|member|handle/.test(combined)) return 75;
    if (type === 'text' || type === 'tel') return 40;
    return 0;
  }

  /**
   * Detect username/email and password inputs within a form or container.
   */
  function detectLoginFields(container) {
    if (!container || isInsideConsentModal(container)) return null;

    const allInputs = Array.from(container.querySelectorAll('input'));
    const passwordFields = allInputs.filter((input) => {
      if (isInsideConsentModal(input) || input.disabled) return false;
      const type = (input.getAttribute('type') || '').toLowerCase();
      const ac = (input.getAttribute('autocomplete') || '').toLowerCase();
      return (type === 'password' || ac === 'current-password' || ac === 'new-password') && isVisibleInput(input);
    });

    if (passwordFields.length === 0) return null;

    // Prefer the first non-empty password field, or the first visible password field
    const passwordInput = passwordFields.find((f) => f.value.length > 0) || passwordFields[0];
    const passwordIndex = allInputs.indexOf(passwordInput);

    let bestUserInput = null;
    let bestScore = -1;

    for (let i = 0; i < allInputs.length; i += 1) {
      const input = allInputs[i];
      if (input === passwordInput || isInsideConsentModal(input) || isNonLoginField(input)) continue;
      if (!isVisibleInput(input)) continue;
      const type = (input.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password') continue;

      let score = scoreUsernameCandidate(input);
      if (score <= 0) continue;
      // Favor inputs appearing before the password field
      if (i < passwordIndex) score += 20;
      if (input.value && input.value.trim().length > 0) score += 15;

      if (score > bestScore) {
        bestScore = score;
        bestUserInput = input;
      }
    }

    if (!bestUserInput) return null;

    const username = bestUserInput.value.trim();
    const password = passwordInput.value;

    return {
      usernameInput: bestUserInput,
      passwordInput,
      username,
      password,
    };
  }

  async function sendBackgroundMessage(type, payload) {
    return chrome.runtime.sendMessage({ type, payload });
  }

  async function refreshAuthStatus() {
    try {
      const res = await sendBackgroundMessage('AV_CHECK_AUTH_STATUS', { origin: PAGE_ORIGIN });
      if (res && res.ok) {
        authCache = {
          loaded: true,
          authorized: Boolean(res.authorized),
          unlocked: Boolean(res.unlocked),
          initialized: Boolean(res.initialized),
        };
      }
      return res;
    } catch {
      return null;
    }
  }

  // Keep authorization cache synchronized if user revokes access in popup
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.autovault_authorized_websites) {
        const list = changes.autovault_authorized_websites.newValue;
        authCache.authorized = Array.isArray(list) && list.some((entry) => entry && entry.website === PAGE_ORIGIN.toLowerCase());
        authCache.loaded = true;
      }
    });
  }

  function closeConsentModal() {
    const existing = document.getElementById(CONSENT_HOST_ID);
    if (existing) {
      existing.remove();
    }
    if (activeModalContext && activeModalContext.keydownHandler) {
      document.removeEventListener('keydown', activeModalContext.keydownHandler, true);
    }
    activeModalContext = null;
  }

  /**
   * Resume a paused HTML form submission exactly once using requestSubmit().
   */
  function resumeFormSubmission(form, submitter) {
    if (!form || !form.isConnected) return;

    formStateMap.set(form, 'bypass');

    try {
      if (
        submitter &&
        form.contains(submitter) &&
        !submitter.disabled &&
        (submitter.tagName === 'BUTTON' || submitter.tagName === 'INPUT')
      ) {
        form.requestSubmit(submitter);
      } else {
        form.requestSubmit();
      }
    } catch {
      // Fallback if original submitter became invalid in the DOM
      form.requestSubmit();
    } finally {
      // Clear bypass state synchronously after requestSubmit dispatches submit event
      queueMicrotask(() => {
        if (formStateMap.get(form) === 'bypass') {
          formStateMap.set(form, 'idle');
        }
      });
    }
  }

  function getConsentStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .av-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(6, 10, 20, 0.72);
        backdrop-filter: blur(4px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .av-modal {
        width: 100%;
        max-width: 420px;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid #1e293b;
        border-radius: 14px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
        padding: 24px;
        box-sizing: border-box;
      }
      .av-brand {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-bottom: 14px;
      }
      .av-icon {
        width: 32px;
        height: 32px;
        border-radius: 8px;
        background: #1e293b;
        border: 1px solid #334155;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #60a5fa;
        flex-shrink: 0;
      }
      .av-brand-name {
        font-size: 13px;
        font-weight: 600;
        color: #94a3b8;
        letter-spacing: 0.01em;
      }
      .av-title {
        margin: 0 0 8px 0;
        font-size: 19px;
        font-weight: 650;
        color: #f8fafc;
        line-height: 1.3;
      }
      .av-desc {
        margin: 0 0 18px 0;
        font-size: 14px;
        line-height: 1.5;
        color: #cbd5e1;
      }
      .av-details {
        background: #111827;
        border: 1px solid #1e293b;
        border-radius: 10px;
        padding: 12px 14px;
        margin-bottom: 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .av-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        font-size: 13px;
      }
      .av-label {
        color: #94a3b8;
        flex-shrink: 0;
      }
      .av-value {
        color: #f1f5f9;
        font-weight: 500;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: right;
      }
      .av-error {
        display: none;
        background: rgba(127, 29, 29, 0.45);
        border: 1px solid #991b1b;
        color: #fecaca;
        border-radius: 8px;
        padding: 10px 12px;
        font-size: 13px;
        line-height: 1.45;
        margin-bottom: 16px;
      }
      .av-error[data-visible="true"] {
        display: block;
      }
      .av-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
      }
      .av-btn {
        appearance: none;
        border-radius: 8px;
        padding: 10px 16px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid transparent;
        transition: background-color 140ms ease, opacity 140ms ease, border-color 140ms ease;
      }
      .av-btn:focus-visible {
        outline: 2px solid #60a5fa;
        outline-offset: 2px;
      }
      .av-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .av-btn-cancel {
        background: #1e293b;
        border-color: #334155;
        color: #e2e8f0;
      }
      .av-btn-cancel:hover:not(:disabled) {
        background: #273549;
      }
      .av-btn-allow {
        background: #3b82f6;
        color: #ffffff;
      }
      .av-btn-allow:hover:not(:disabled) {
        background: #2563eb;
      }
    `;
  }

  function showAuthorizationModal({ form, submitter, domain, origin, username, password, initialNotice }) {
    closeConsentModal();

    const host = document.createElement('div');
    host.id = CONSENT_HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = getConsentStyles();

    const backdrop = document.createElement('div');
    backdrop.className = 'av-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'av-modal-title');

    const modal = document.createElement('div');
    modal.className = 'av-modal';

    const brand = document.createElement('div');
    brand.className = 'av-brand';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'av-icon';
    iconWrap.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><circle cx="12" cy="11" r="2"/><path d="M12 13v3"/></svg>';

    const brandName = document.createElement('span');
    brandName.className = 'av-brand-name';
    brandName.textContent = 'AutoVault';

    brand.append(iconWrap, brandName);

    const title = document.createElement('h2');
    title.className = 'av-title';
    title.id = 'av-modal-title';
    title.textContent = 'Authorize this website';

    const desc = document.createElement('p');
    desc.className = 'av-desc';
    desc.textContent = 'AutoVault wants your permission to save login credentials for this website.';

    const details = document.createElement('div');
    details.className = 'av-details';

    const siteRow = document.createElement('div');
    siteRow.className = 'av-row';
    const siteLabel = document.createElement('span');
    siteLabel.className = 'av-label';
    siteLabel.textContent = 'Website';
    const siteValue = document.createElement('span');
    siteValue.className = 'av-value';
    siteValue.textContent = domain;
    siteRow.append(siteLabel, siteValue);

    const userRow = document.createElement('div');
    userRow.className = 'av-row';
    const userLabel = document.createElement('span');
    userLabel.className = 'av-label';
    userLabel.textContent = 'Username';
    const userValue = document.createElement('span');
    userValue.className = 'av-value';
    userValue.textContent = username;
    userRow.append(userLabel, userValue);

    details.append(siteRow, userRow);

    const errorBox = document.createElement('div');
    errorBox.className = 'av-error';
    errorBox.setAttribute('role', 'alert');
    if (initialNotice) {
      errorBox.textContent = initialNotice;
      errorBox.dataset.visible = 'true';
    }

    const actions = document.createElement('div');
    actions.className = 'av-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'av-btn av-btn-cancel';
    cancelBtn.textContent = 'Cancel';

    const allowBtn = document.createElement('button');
    allowBtn.type = 'button';
    allowBtn.className = 'av-btn av-btn-allow';
    allowBtn.textContent = 'Allow & Continue';

    actions.append(cancelBtn, allowBtn);
    modal.append(brand, title, desc, details, errorBox, actions);
    backdrop.append(modal);
    shadow.append(styleEl, backdrop);

    let submittingConsent = false;

    function handleCancel(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (submittingConsent) return;
      closeConsentModal();
      if (form) {
        formStateMap.set(form, 'idle');
      }
    }

    async function handleAllow(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (submittingConsent) return;

      submittingConsent = true;
      allowBtn.disabled = true;
      cancelBtn.disabled = true;
      allowBtn.textContent = 'Saving...';
      errorBox.dataset.visible = 'false';
      errorBox.textContent = '';

      try {
        const res = await sendBackgroundMessage('AV_AUTHORIZE_AND_SAVE', {
          origin,
          username,
          password,
        });

        if (!res || !res.ok) {
          submittingConsent = false;
          allowBtn.disabled = false;
          cancelBtn.disabled = false;
          allowBtn.textContent = 'Allow & Continue';
          errorBox.textContent =
            (res && res.error) ||
            'Unable to save credentials. Please verify your AutoVault vault is unlocked.';
          errorBox.dataset.visible = 'true';
          return;
        }

        authCache.loaded = true;
        authCache.authorized = true;
        authCache.unlocked = true;

        closeConsentModal();

        if (form) {
          resumeFormSubmission(form, submitter);
        }
      } catch {
        submittingConsent = false;
        allowBtn.disabled = false;
        cancelBtn.disabled = false;
        allowBtn.textContent = 'Allow & Continue';
        errorBox.textContent = 'Communication with AutoVault failed. Please try again.';
        errorBox.dataset.visible = 'true';
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        handleCancel(e);
      }
    }

    cancelBtn.addEventListener('click', handleCancel);
    allowBtn.addEventListener('click', handleAllow);
    document.addEventListener('keydown', onKeyDown, true);

    activeModalContext = { keydownHandler: onKeyDown };

    (document.body || document.documentElement).appendChild(host);
    allowBtn.focus();
  }

  /**
   * Capture-phase native form submit handler.
   */
  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (isInsideConsentModal(form)) return;

      const currentState = formStateMap.get(form) || 'idle';
      if (currentState === 'bypass') {
        formStateMap.set(form, 'idle');
        return;
      }

      if (currentState === 'pending') {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      const detected = detectLoginFields(form);
      if (!detected || !detected.username || !detected.password) {
        return;
      }

      // If we already know the website is authorized, let the native submission proceed and save async
      if (authCache.loaded && authCache.authorized) {
        sendBackgroundMessage('AV_SAVE_LOGIN', {
          origin: PAGE_ORIGIN,
          username: detected.username,
          password: detected.password,
        }).catch(() => {});
        return;
      }

      // Unauthorized or unknown status: synchronously pause native submission before page receives it
      event.preventDefault();
      event.stopImmediatePropagation();
      formStateMap.set(form, 'pending');

      const originalSubmitter = event.submitter || null;
      const capturedUsername = detected.username;
      const capturedPassword = detected.password;

      refreshAuthStatus().then((status) => {
        if (status && status.ok && status.authorized) {
          if (status.unlocked) {
            sendBackgroundMessage('AV_SAVE_LOGIN', {
              origin: PAGE_ORIGIN,
              username: capturedUsername,
              password: capturedPassword,
            }).catch(() => {});
          }
          resumeFormSubmission(form, originalSubmitter);
          return;
        }

        let initialNotice = '';
        if (status && status.ok && !status.initialized) {
          initialNotice =
            'AutoVault is not initialized yet. Open the AutoVault extension icon to create your Master Password, then click Allow & Continue.';
        } else if (status && status.ok && !status.unlocked) {
          initialNotice =
            'AutoVault is currently locked. Unlock AutoVault from the extension toolbar, then click Allow & Continue.';
        }

        showAuthorizationModal({
          form,
          submitter: originalSubmitter,
          domain: window.location.host,
          origin: PAGE_ORIGIN,
          username: capturedUsername,
          password: capturedPassword,
          initialNotice,
        });
      });
    },
    true
  );

  /**
   * Best-effort safe listener for non-form AJAX / JS-driven logins.
   * Only runs on already-authorized sites without interfering with site click handlers,
   * and strictly excludes #autovault-consent.
   */
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (isInsideConsentModal(target)) return;

      const trigger = target.closest('button, [role="button"], input[type="button"]');
      if (!trigger || isInsideConsentModal(trigger)) return;
      if (trigger.closest('form')) return; // Standard forms are handled reliably by submit capture

      const labelText = (trigger.textContent || trigger.getAttribute('value') || '').toLowerCase();
      if (!/log\s*in|sign\s*in|continue|submit|enter/.test(labelText)) return;

      const container = trigger.closest('section, main, div') || document.body;
      const detected = detectLoginFields(container);
      if (!detected || !detected.username || !detected.password) return;

      if (authCache.loaded && authCache.authorized) {
        sendBackgroundMessage('AV_SAVE_LOGIN', {
          origin: PAGE_ORIGIN,
          username: detected.username,
          password: detected.password,
        }).catch(() => {});
      }
    },
    true
  );

  // Warm authorization cache once DOM starts loading
  refreshAuthStatus().catch(() => {});
})();
