import { evaluatePasswordStrength } from './lib/crypto.js';
import { filterAndSortCredentials, getDisplayDomain } from './lib/vault-rules.js';

const AUTO_HIDE_PASSWORD_MS = 15000;

const state = {
  credentials: [],
  authorizedWebsites: [],
  stats: { totalAccounts: 0, totalAuthorizedWebsites: 0, recentlyUpdated: 0 },
  activeTab: 'passwords',
  inSettings: false,
  search: '',
  websiteFilter: 'all',
  sortBy: 'updated',
  revealedPasswords: new Map(), // id -> { password, expiresAt, intervalId }
  confirmHandler: null,
};

const els = {
  viewLoading: document.getElementById('view-loading'),
  viewSetup: document.getElementById('view-setup'),
  viewUnlock: document.getElementById('view-unlock'),
  viewDashboard: document.getElementById('view-dashboard'),

  formSetup: document.getElementById('form-setup'),
  setupPassword: document.getElementById('setup-password'),
  setupConfirm: document.getElementById('setup-confirm'),
  setupError: document.getElementById('setup-error'),
  strengthLabel: document.getElementById('strength-label'),
  strengthBar: document.getElementById('strength-bar'),

  formUnlock: document.getElementById('form-unlock'),
  unlockPassword: document.getElementById('unlock-password'),
  unlockError: document.getElementById('unlock-error'),

  statAccounts: document.getElementById('stat-accounts'),
  statWebsites: document.getElementById('stat-websites'),
  statRecent: document.getElementById('stat-recent'),

  tabPasswords: document.getElementById('tab-passwords'),
  tabWebsites: document.getElementById('tab-websites'),
  panelPasswords: document.getElementById('panel-passwords'),
  panelWebsites: document.getElementById('panel-websites'),
  panelSettings: document.getElementById('panel-settings'),

  btnLock: document.getElementById('btn-lock'),
  btnSettings: document.getElementById('btn-settings'),
  btnBackDashboard: document.getElementById('btn-back-dashboard'),
  btnOpenOptions: document.getElementById('btn-open-options'),

  searchInput: document.getElementById('search-input'),
  filterWebsite: document.getElementById('filter-website'),
  sortSelect: document.getElementById('sort-select'),
  credentialsList: document.getElementById('credentials-list'),
  websitesList: document.getElementById('websites-list'),
  settingAutolock: document.getElementById('setting-autolock'),
  toast: document.getElementById('dashboard-toast'),

  modalEdit: document.getElementById('modal-edit'),
  formEdit: document.getElementById('form-edit'),
  editId: document.getElementById('edit-id'),
  editWebsite: document.getElementById('edit-website'),
  editUsername: document.getElementById('edit-username'),
  editPassword: document.getElementById('edit-password'),
  editError: document.getElementById('edit-error'),
  btnEditCancel: document.getElementById('btn-edit-cancel'),

  modalConfirm: document.getElementById('modal-confirm'),
  confirmTitle: document.getElementById('confirm-title'),
  confirmMessage: document.getElementById('confirm-message'),
  btnConfirmCancel: document.getElementById('btn-confirm-cancel'),
  btnConfirmProceed: document.getElementById('btn-confirm-proceed'),
};

let toastTimer = null;

function sendMessage(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, payload });
}

function showView(name) {
  els.viewLoading.classList.toggle('hidden', name !== 'loading');
  els.viewSetup.classList.toggle('hidden', name !== 'setup');
  els.viewUnlock.classList.toggle('hidden', name !== 'unlock');
  els.viewDashboard.classList.toggle('hidden', name !== 'dashboard');
}

function showBanner(el, message) {
  el.textContent = message;
  el.classList.remove('hidden');
}

function hideBanner(el) {
  el.textContent = '';
  el.classList.add('hidden');
}

function showToast(message, isError = false) {
  if (toastTimer) clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', isError);
  els.toast.classList.remove('hidden');
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2600);
}

function clearRevealedPasswords() {
  for (const entry of state.revealedPasswords.values()) {
    clearInterval(entry.intervalId);
  }
  state.revealedPasswords.clear();
}

function hideRevealedPassword(id) {
  const entry = state.revealedPasswords.get(id);
  if (entry) {
    clearInterval(entry.intervalId);
    state.revealedPasswords.delete(id);
    renderCredentialsList();
  }
}

function formatDate(ts) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ts));
  } catch {
    return '—';
  }
}

function updateStrengthMeter() {
  const result = evaluatePasswordStrength(els.setupPassword.value);
  els.strengthLabel.textContent = result.label;
  const pct = Math.min(100, (result.score / 5) * 100);
  els.strengthBar.style.width = `${pct}%`;

  if (result.score >= 4) {
    els.strengthBar.style.backgroundColor = '#10b981';
  } else if (result.score >= 3 && result.isAcceptable) {
    els.strengthBar.style.backgroundColor = '#3b82f6';
  } else if (result.score >= 2) {
    els.strengthBar.style.backgroundColor = '#f59e0b';
  } else {
    els.strengthBar.style.backgroundColor = '#ef4444';
  }
}

function switchDashboardSection() {
  if (state.inSettings) {
    els.panelPasswords.classList.add('hidden');
    els.panelWebsites.classList.add('hidden');
    els.panelSettings.classList.remove('hidden');
    return;
  }

  els.panelSettings.classList.add('hidden');
  const showPasswords = state.activeTab === 'passwords';
  els.panelPasswords.classList.toggle('hidden', !showPasswords);
  els.panelWebsites.classList.toggle('hidden', showPasswords);

  els.tabPasswords.classList.toggle('active', showPasswords);
  els.tabPasswords.setAttribute('aria-selected', String(showPasswords));
  els.tabWebsites.classList.toggle('active', !showPasswords);
  els.tabWebsites.setAttribute('aria-selected', String(!showPasswords));
}

function populateWebsiteFilter() {
  const current = state.websiteFilter;
  const uniqueSites = Array.from(new Set(state.credentials.map((c) => c.website))).sort((a, b) =>
    getDisplayDomain(a).localeCompare(getDisplayDomain(b))
  );

  els.filterWebsite.replaceChildren();
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All websites';
  els.filterWebsite.appendChild(allOpt);

  for (const site of uniqueSites) {
    const opt = document.createElement('option');
    opt.value = site;
    opt.textContent = getDisplayDomain(site);
    els.filterWebsite.appendChild(opt);
  }

  if (uniqueSites.includes(current)) {
    els.filterWebsite.value = current;
  } else {
    state.websiteFilter = 'all';
    els.filterWebsite.value = 'all';
  }
}

function buildFaviconElement(website, domain) {
  const box = document.createElement('div');
  box.className = 'favicon-box';

  const fallbackLetter = (domain || '?').slice(0, 1).toUpperCase();
  const img = document.createElement('img');
  img.className = 'favicon-img';
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.src = `${website}/favicon.ico`;
  img.addEventListener('error', () => {
    box.textContent = fallbackLetter;
  });

  box.appendChild(img);
  return box;
}

function renderCredentialsList() {
  const filtered = filterAndSortCredentials(state.credentials, {
    search: state.search,
    websiteFilter: state.websiteFilter,
    sortBy: state.sortBy,
  });

  els.credentialsList.replaceChildren();

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      state.credentials.length === 0
        ? 'No saved passwords yet. Log in on any website and click Allow & Continue in the AutoVault prompt to save your credentials securely.'
        : 'No saved accounts match your search or website filter.';
    els.credentialsList.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'record-card';

    const top = document.createElement('div');
    top.className = 'record-top';

    const favicon = buildFaviconElement(item.website, item.domain);

    const identity = document.createElement('div');
    identity.className = 'record-identity';

    const domainEl = document.createElement('div');
    domainEl.className = 'record-domain';
    domainEl.textContent = item.domain;

    const metaEl = document.createElement('div');
    metaEl.className = 'record-meta';
    metaEl.textContent = `${item.username} · Updated ${formatDate(item.updatedAt)}`;

    identity.append(domainEl, metaEl);
    top.append(favicon, identity);

    const secretRow = document.createElement('div');
    secretRow.className = 'record-secret-row';

    const revealed = state.revealedPasswords.get(item.id);
    const pwEl = document.createElement('span');
    pwEl.className = 'password-display';
    pwEl.textContent = revealed
      ? revealed.password
      : '•'.repeat(Math.min(16, Math.max(8, item.passwordLength || 10)));

    secretRow.appendChild(pwEl);

    if (revealed) {
      const remainingSec = Math.max(1, Math.ceil((revealed.expiresAt - Date.now()) / 1000));
      const timerEl = document.createElement('span');
      timerEl.className = 'reveal-timer';
      timerEl.textContent = `Hides in ${remainingSec}s`;
      secretRow.appendChild(timerEl);
    }

    const actions = document.createElement('div');
    actions.className = 'record-actions';

    const btnView = document.createElement('button');
    btnView.type = 'button';
    btnView.className = 'mini-btn';
    btnView.textContent = revealed ? 'Hide' : 'View';
    btnView.addEventListener('click', () => toggleRevealPassword(item.id));

    const btnCopyUser = document.createElement('button');
    btnCopyUser.type = 'button';
    btnCopyUser.className = 'mini-btn';
    btnCopyUser.textContent = 'Copy User';
    btnCopyUser.addEventListener('click', async () => {
      await navigator.clipboard.writeText(item.username);
      showToast(`Copied username for ${item.domain}`);
    });

    const btnCopyPass = document.createElement('button');
    btnCopyPass.type = 'button';
    btnCopyPass.className = 'mini-btn';
    btnCopyPass.textContent = 'Copy Pass';
    btnCopyPass.addEventListener('click', () => copyCredentialPassword(item.id, item.domain));

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'mini-btn';
    btnEdit.textContent = 'Edit';
    btnEdit.addEventListener('click', () => openEditModal(item));

    const btnOpen = document.createElement('button');
    btnOpen.type = 'button';
    btnOpen.className = 'mini-btn';
    btnOpen.textContent = 'Open';
    btnOpen.addEventListener('click', () => {
      chrome.tabs.create({ url: item.website });
    });

    const btnDelete = document.createElement('button');
    btnDelete.type = 'button';
    btnDelete.className = 'mini-btn mini-btn-danger';
    btnDelete.textContent = 'Delete';
    btnDelete.addEventListener('click', () => {
      openConfirmModal({
        title: 'Delete Credential',
        message: `Remove saved login for ${item.username} on ${item.domain}? This cannot be undone.`,
        proceedLabel: 'Delete Credential',
        onConfirm: async () => {
          const res = await sendMessage('AV_DELETE_CREDENTIAL', { id: item.id });
          if (res && res.ok) {
            hideRevealedPassword(item.id);
            showToast('Credential deleted.');
            await loadDashboardData();
          } else {
            showToast((res && res.error) || 'Could not delete credential.', true);
          }
        },
      });
    });

    actions.append(btnView, btnCopyUser, btnCopyPass, btnEdit, btnOpen, btnDelete);
    card.append(top, secretRow, actions);
    els.credentialsList.appendChild(card);
  }
}

function renderWebsitesList() {
  els.websitesList.replaceChildren();

  if (state.authorizedWebsites.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      'No websites authorized yet. When you submit a login form and click Allow & Continue, the website appears here.';
    els.websitesList.appendChild(empty);
    return;
  }

  const sorted = [...state.authorizedWebsites].sort((a, b) => (b.authorizedAt || 0) - (a.authorizedAt || 0));

  for (const site of sorted) {
    const card = document.createElement('article');
    card.className = 'record-card';

    const top = document.createElement('div');
    top.className = 'record-top';

    const domain = site.domain || getDisplayDomain(site.website);
    const favicon = buildFaviconElement(site.website, domain);

    const identity = document.createElement('div');
    identity.className = 'record-identity';

    const domainEl = document.createElement('div');
    domainEl.className = 'record-domain';
    domainEl.textContent = domain;

    const countLabel = site.accountCount === 1 ? '1 saved account' : `${site.accountCount || 0} saved accounts`;
    const metaEl = document.createElement('div');
    metaEl.className = 'record-meta';
    metaEl.textContent = `${countLabel} · Authorized ${formatDate(site.authorizedAt)}`;

    identity.append(domainEl, metaEl);

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'mini-btn mini-btn-danger';
    revokeBtn.textContent = 'Revoke Access';
    revokeBtn.addEventListener('click', () => {
      openConfirmModal({
        title: 'Revoke Website Authorization',
        message: `Stop automatic credential saving for ${domain}? Existing saved credentials will be preserved.`,
        proceedLabel: 'Revoke Access',
        onConfirm: async () => {
          const res = await sendMessage('AV_REVOKE_WEBSITE', { website: site.website });
          if (res && res.ok) {
            showToast(`Revoked access for ${domain}`);
            await loadDashboardData();
          } else {
            showToast((res && res.error) || 'Failed to revoke access.', true);
          }
        },
      });
    });

    top.append(favicon, identity, revokeBtn);
    card.appendChild(top);
    els.websitesList.appendChild(card);
  }
}

async function toggleRevealPassword(id) {
  if (state.revealedPasswords.has(id)) {
    hideRevealedPassword(id);
    return;
  }

  const res = await sendMessage('AV_REVEAL_PASSWORD', { id });
  if (!res || !res.ok) {
    if (res && res.code === 'VAULT_LOCKED') {
      await bootstrap();
      return;
    }
    showToast((res && res.error) || 'Failed to decrypt password.', true);
    return;
  }

  const expiresAt = Date.now() + AUTO_HIDE_PASSWORD_MS;
  const intervalId = setInterval(() => {
    if (Date.now() >= expiresAt) {
      hideRevealedPassword(id);
    } else {
      renderCredentialsList();
    }
  }, 1000);

  state.revealedPasswords.set(id, {
    password: res.password,
    expiresAt,
    intervalId,
  });
  renderCredentialsList();
}

async function copyCredentialPassword(id, domain) {
  const cached = state.revealedPasswords.get(id);
  let password = cached ? cached.password : '';
  if (!password) {
    const res = await sendMessage('AV_REVEAL_PASSWORD', { id });
    if (!res || !res.ok) {
      if (res && res.code === 'VAULT_LOCKED') {
        await bootstrap();
        return;
      }
      showToast((res && res.error) || 'Failed to decrypt password.', true);
      return;
    }
    password = res.password;
  }

  await navigator.clipboard.writeText(password);
  showToast(`Copied password for ${domain}`);
}

async function openEditModal(item) {
  hideBanner(els.editError);
  const res = await sendMessage('AV_REVEAL_PASSWORD', { id: item.id });
  if (!res || !res.ok) {
    showToast((res && res.error) || 'Could not load credential.', true);
    return;
  }

  els.editId.value = item.id;
  els.editWebsite.value = item.website;
  els.editUsername.value = item.username;
  els.editPassword.value = res.password;
  els.editPassword.type = 'password';
  els.modalEdit.classList.remove('hidden');
  els.editUsername.focus();
}

function openConfirmModal({ title, message, proceedLabel, onConfirm }) {
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.btnConfirmProceed.textContent = proceedLabel || 'Confirm';
  state.confirmHandler = onConfirm;
  els.modalConfirm.classList.remove('hidden');
}

async function loadDashboardData() {
  const stateRes = await sendMessage('AV_GET_STATE');
  if (!stateRes || !stateRes.ok || !stateRes.unlocked) {
    clearRevealedPasswords();
    await bootstrap();
    return;
  }

  els.settingAutolock.value = String(stateRes.settings?.autoLockMinutes ?? 15);

  const listRes = await sendMessage('AV_LIST_CREDENTIALS');
  if (!listRes || !listRes.ok) {
    clearRevealedPasswords();
    await bootstrap();
    return;
  }

  state.credentials = listRes.credentials || [];
  state.authorizedWebsites = listRes.authorizedWebsites || [];
  state.stats = listRes.stats || { totalAccounts: 0, totalAuthorizedWebsites: 0, recentlyUpdated: 0 };

  els.statAccounts.textContent = String(state.stats.totalAccounts);
  els.statWebsites.textContent = String(state.stats.totalAuthorizedWebsites);
  els.statRecent.textContent = String(state.stats.recentlyUpdated);

  populateWebsiteFilter();
  renderCredentialsList();
  renderWebsitesList();
  switchDashboardSection();
}

async function bootstrap() {
  const res = await sendMessage('AV_GET_STATE');
  if (!res || !res.ok) {
    showView('unlock');
    return;
  }
  if (!res.initialized) {
    showView('setup');
    els.setupPassword.focus();
    return;
  }
  if (!res.unlocked) {
    showView('unlock');
    els.unlockPassword.focus();
    return;
  }

  showView('dashboard');
  await loadDashboardData();
}

// Visibility toggles for password fields
document.querySelectorAll('.toggle-vis-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-target');
    const input = targetId ? document.getElementById(targetId) : null;
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.textContent = isPassword ? 'Hide' : 'Show';
  });
});

els.setupPassword.addEventListener('input', updateStrengthMeter);

els.formSetup.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideBanner(els.setupError);
  const password = els.setupPassword.value;
  const confirmPassword = els.setupConfirm.value;

  const btn = document.getElementById('btn-setup-submit');
  btn.disabled = true;
  btn.textContent = 'Deriving Key...';

  const res = await sendMessage('AV_SETUP_MASTER', { password, confirmPassword });
  btn.disabled = false;
  btn.textContent = 'Create Vault & Unlock';

  if (!res || !res.ok) {
    showBanner(els.setupError, (res && res.error) || 'Failed to initialize vault.');
    return;
  }

  els.setupPassword.value = '';
  els.setupConfirm.value = '';
  await bootstrap();
});

els.formUnlock.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideBanner(els.unlockError);
  const password = els.unlockPassword.value;
  const btn = document.getElementById('btn-unlock-submit');
  btn.disabled = true;
  btn.textContent = 'Verifying...';

  const res = await sendMessage('AV_UNLOCK_VAULT', { password });
  btn.disabled = false;
  btn.textContent = 'Unlock Vault';

  if (!res || !res.ok) {
    showBanner(els.unlockError, (res && res.error) || 'Incorrect Master Password.');
    return;
  }

  els.unlockPassword.value = '';
  await bootstrap();
});

els.btnLock.addEventListener('click', async () => {
  clearRevealedPasswords();
  await sendMessage('AV_LOCK_VAULT');
  await bootstrap();
});

els.btnSettings.addEventListener('click', () => {
  state.inSettings = !state.inSettings;
  switchDashboardSection();
});

els.btnBackDashboard.addEventListener('click', () => {
  state.inSettings = false;
  switchDashboardSection();
});

els.btnOpenOptions.addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
});

els.tabPasswords.addEventListener('click', () => {
  state.inSettings = false;
  state.activeTab = 'passwords';
  switchDashboardSection();
});

els.tabWebsites.addEventListener('click', () => {
  state.inSettings = false;
  state.activeTab = 'websites';
  switchDashboardSection();
});

els.searchInput.addEventListener('input', (e) => {
  state.search = e.target.value;
  renderCredentialsList();
});

els.filterWebsite.addEventListener('change', (e) => {
  state.websiteFilter = e.target.value;
  renderCredentialsList();
});

els.sortSelect.addEventListener('change', (e) => {
  state.sortBy = e.target.value;
  renderCredentialsList();
});

els.settingAutolock.addEventListener('change', async (e) => {
  const res = await sendMessage('AV_UPDATE_SETTINGS', {
    autoLockMinutes: Number(e.target.value),
  });
  if (res && res.ok) {
    showToast('Auto-lock preference saved.');
  } else {
    showToast((res && res.error) || 'Could not update setting.', true);
  }
});

els.btnEditCancel.addEventListener('click', () => {
  els.modalEdit.classList.add('hidden');
});

els.formEdit.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideBanner(els.editError);
  const res = await sendMessage('AV_EDIT_CREDENTIAL', {
    id: els.editId.value,
    website: els.editWebsite.value,
    username: els.editUsername.value,
    password: els.editPassword.value,
  });

  if (!res || !res.ok) {
    showBanner(els.editError, (res && res.error) || 'Failed to update credential.');
    return;
  }

  hideRevealedPassword(els.editId.value);
  els.modalEdit.classList.add('hidden');
  showToast('Credential updated.');
  await loadDashboardData();
});

els.btnConfirmCancel.addEventListener('click', () => {
  state.confirmHandler = null;
  els.modalConfirm.classList.add('hidden');
});

els.btnConfirmProceed.addEventListener('click', async () => {
  const fn = state.confirmHandler;
  state.confirmHandler = null;
  els.modalConfirm.classList.add('hidden');
  if (typeof fn === 'function') {
    await fn();
  }
});

window.addEventListener('unload', () => {
  clearRevealedPasswords();
});

bootstrap();
