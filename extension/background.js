import {
  PBKDF2_ITERATIONS,
  createVerificationPayload,
  decryptJson,
  deriveMasterKey,
  encryptJson,
  evaluatePasswordStrength,
  generateRecordId,
  generateSalt,
  verifyMasterKey,
} from './lib/crypto.js';
import {
  authorizeWebsiteList,
  computeVaultStats,
  getDisplayDomain,
  isOriginAuthorized,
  normalizeOrigin,
  normalizeUsername,
  planCredentialUpsert,
  revokeWebsiteFromList,
} from './lib/vault-rules.js';

const STORAGE_KEYS = {
  CONFIG: 'autovault_config',
  CREDENTIALS: 'autovault_credentials',
  AUTHORIZED: 'autovault_authorized_websites',
  SETTINGS: 'autovault_settings',
};

const DEFAULT_SETTINGS = {
  autoLockMinutes: 15,
};

const AUTO_LOCK_ALARM = 'autovault_inactivity_lock';

const EXTENSION_PAGE_ACTIONS = new Set([
  'AV_GET_STATE',
  'AV_SETUP_MASTER',
  'AV_UNLOCK_VAULT',
  'AV_LOCK_VAULT',
  'AV_LIST_CREDENTIALS',
  'AV_REVEAL_PASSWORD',
  'AV_EDIT_CREDENTIAL',
  'AV_DELETE_CREDENTIAL',
  'AV_REVOKE_WEBSITE',
  'AV_UPDATE_SETTINGS',
  'AV_RESET_VAULT',
]);

const CONTENT_ACTIONS = new Set([
  'AV_CHECK_AUTH_STATUS',
  'AV_AUTHORIZE_AND_SAVE',
  'AV_SAVE_LOGIN',
]);

// Key lives strictly in Service Worker memory while unlocked. Never persisted to storage.
let unlockedKey = null;
let lastActivityAt = 0;

// Serialize write operations to prevent duplicate race conditions.
let mutationQueue = Promise.resolve();
function enqueueMutation(task) {
  const next = mutationQueue.then(task, task);
  mutationQueue = next.catch(() => {});
  return next;
}

async function readStorage(keys) {
  return chrome.storage.local.get(keys);
}

async function writeStorage(data) {
  return chrome.storage.local.set(data);
}

async function getSettings() {
  const data = await readStorage([STORAGE_KEYS.SETTINGS]);
  const stored = data[STORAGE_KEYS.SETTINGS];
  const autoLockMinutes =
    stored && typeof stored.autoLockMinutes === 'number' && stored.autoLockMinutes >= 0
      ? stored.autoLockMinutes
      : DEFAULT_SETTINGS.autoLockMinutes;
  return { autoLockMinutes };
}

async function touchActivity() {
  lastActivityAt = Date.now();
  const { autoLockMinutes } = await getSettings();
  await chrome.alarms.clear(AUTO_LOCK_ALARM);
  if (unlockedKey && autoLockMinutes > 0) {
    chrome.alarms.create(AUTO_LOCK_ALARM, {
      delayInMinutes: Math.max(1, autoLockMinutes),
    });
  }
}

function lockVaultNow() {
  unlockedKey = null;
  lastActivityAt = 0;
  chrome.alarms.clear(AUTO_LOCK_ALARM).catch(() => {});
}

async function checkInactivityTimeout() {
  if (!unlockedKey) return false;
  const { autoLockMinutes } = await getSettings();
  if (autoLockMinutes <= 0) return false;
  const elapsedMs = Date.now() - lastActivityAt;
  if (elapsedMs >= autoLockMinutes * 60 * 1000) {
    lockVaultNow();
    return true;
  }
  return false;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === AUTO_LOCK_ALARM) {
    checkInactivityTimeout().catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await readStorage([STORAGE_KEYS.SETTINGS]);
  if (!existing[STORAGE_KEYS.SETTINGS]) {
    await writeStorage({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS });
  }
});

function isExtensionPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (typeof sender.url !== 'string') return false;
  const extensionOrigin = chrome.runtime.getURL('');
  return sender.url.startsWith(extensionOrigin);
}

function isValidContentSender(sender, claimedOrigin) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!sender.tab || typeof sender.url !== 'string') return false;
  const senderOrigin = normalizeOrigin(sender.url);
  const targetOrigin = normalizeOrigin(claimedOrigin);
  if (!senderOrigin || !targetOrigin) return false;
  return senderOrigin === targetOrigin;
}

async function decryptAllRecords(key) {
  const data = await readStorage([STORAGE_KEYS.CREDENTIALS]);
  const records = Array.isArray(data[STORAGE_KEYS.CREDENTIALS]) ? data[STORAGE_KEYS.CREDENTIALS] : [];
  const decrypted = [];

  for (const record of records) {
    if (!record || !record.id || !record.website || !record.encryptedData) continue;
    const secret = await decryptJson(key, record.encryptedData);
    decrypted.push({
      id: record.id,
      website: record.website,
      username: normalizeUsername(secret.username),
      password: String(secret.password || ''),
      createdAt: record.createdAt || Date.now(),
      updatedAt: record.updatedAt || Date.now(),
      lastUsedAt: record.lastUsedAt || record.updatedAt || Date.now(),
    });
  }

  return { rawRecords: records, decrypted };
}

async function handleGetState() {
  await checkInactivityTimeout();
  const data = await readStorage([
    STORAGE_KEYS.CONFIG,
    STORAGE_KEYS.CREDENTIALS,
    STORAGE_KEYS.AUTHORIZED,
    STORAGE_KEYS.SETTINGS,
  ]);
  const config = data[STORAGE_KEYS.CONFIG] || null;
  const credentials = Array.isArray(data[STORAGE_KEYS.CREDENTIALS]) ? data[STORAGE_KEYS.CREDENTIALS] : [];
  const authorizedWebsites = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];
  const settings = await getSettings();

  return {
    ok: true,
    initialized: Boolean(config && config.salt && config.verificationPayload),
    unlocked: Boolean(unlockedKey),
    settings,
    stats: computeVaultStats(credentials, authorizedWebsites),
  };
}

async function handleSetupMaster(payload) {
  const password = payload && typeof payload.password === 'string' ? payload.password : '';
  const confirmPassword = payload && typeof payload.confirmPassword === 'string' ? payload.confirmPassword : '';

  const data = await readStorage([STORAGE_KEYS.CONFIG]);
  if (data[STORAGE_KEYS.CONFIG]) {
    return { ok: false, error: 'Master Password is already configured.' };
  }

  if (password !== confirmPassword) {
    return { ok: false, error: 'Master Passwords do not match.' };
  }

  const strength = evaluatePasswordStrength(password);
  if (!strength.isAcceptable) {
    return {
      ok: false,
      error: 'Master Password is too weak. Use at least 8 characters with mixed uppercase, lowercase, numbers, or symbols.',
    };
  }

  const salt = generateSalt();
  const iterations = PBKDF2_ITERATIONS;
  const key = await deriveMasterKey(password, salt, iterations);
  const verificationPayload = await createVerificationPayload(key);

  await writeStorage({
    [STORAGE_KEYS.CONFIG]: {
      version: 1,
      salt,
      iterations,
      verificationPayload,
      createdAt: Date.now(),
    },
    [STORAGE_KEYS.CREDENTIALS]: [],
    [STORAGE_KEYS.AUTHORIZED]: [],
    [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS,
  });

  unlockedKey = key;
  await touchActivity();

  return { ok: true, unlocked: true };
}

async function handleUnlockVault(payload) {
  const password = payload && typeof payload.password === 'string' ? payload.password : '';
  if (!password) {
    return { ok: false, error: 'Enter your Master Password to unlock.' };
  }

  const data = await readStorage([STORAGE_KEYS.CONFIG]);
  const config = data[STORAGE_KEYS.CONFIG];
  if (!config || !config.salt || !config.verificationPayload) {
    return { ok: false, error: 'Vault is not initialized yet.' };
  }

  const candidateKey = await deriveMasterKey(
    password,
    config.salt,
    config.iterations || PBKDF2_ITERATIONS
  );
  const isValid = await verifyMasterKey(candidateKey, config.verificationPayload);
  if (!isValid) {
    unlockedKey = null;
    return { ok: false, error: 'Incorrect Master Password.' };
  }

  unlockedKey = candidateKey;
  await touchActivity();
  return { ok: true, unlocked: true };
}

async function handleListCredentials() {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  await touchActivity();

  const data = await readStorage([STORAGE_KEYS.AUTHORIZED]);
  const authorizedWebsites = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];
  const { decrypted } = await decryptAllRecords(unlockedKey);

  // Never send plaintext passwords in bulk list response; reveal only on explicit user action.
  const summaries = decrypted.map((item) => ({
    id: item.id,
    website: item.website,
    domain: getDisplayDomain(item.website),
    username: item.username,
    passwordLength: item.password.length,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    lastUsedAt: item.lastUsedAt,
  }));

  const accountCounts = new Map();
  for (const item of decrypted) {
    accountCounts.set(item.website, (accountCounts.get(item.website) || 0) + 1);
  }

  const authorizedWithCounts = authorizedWebsites.map((site) => ({
    ...site,
    domain: site.domain || getDisplayDomain(site.website),
    accountCount: accountCounts.get(site.website) || 0,
  }));

  return {
    ok: true,
    credentials: summaries,
    authorizedWebsites: authorizedWithCounts,
    stats: computeVaultStats(decrypted, authorizedWebsites),
  };
}

async function handleRevealPassword(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  if (!id) {
    return { ok: false, error: 'Credential ID is required.' };
  }
  await touchActivity();

  const data = await readStorage([STORAGE_KEYS.CREDENTIALS]);
  const records = Array.isArray(data[STORAGE_KEYS.CREDENTIALS]) ? data[STORAGE_KEYS.CREDENTIALS] : [];
  const match = records.find((r) => r && r.id === id);
  if (!match) {
    return { ok: false, error: 'Credential not found.' };
  }

  const secret = await decryptJson(unlockedKey, match.encryptedData);
  return {
    ok: true,
    id: match.id,
    username: normalizeUsername(secret.username),
    password: String(secret.password || ''),
  };
}

async function handleEditCredential(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  const nextWebsite = normalizeOrigin(payload && payload.website);
  const nextUsername = normalizeUsername(payload && payload.username);
  const nextPassword = payload && typeof payload.password === 'string' ? payload.password : '';

  if (!id || !nextWebsite || !nextUsername || !nextPassword) {
    return { ok: false, error: 'Website, username, and password are all required.' };
  }
  await touchActivity();

  const { rawRecords, decrypted } = await decryptAllRecords(unlockedKey);
  const targetIndex = rawRecords.findIndex((r) => r && r.id === id);
  if (targetIndex === -1) {
    return { ok: false, error: 'Credential not found.' };
  }

  // Enforce 1 record per website + username rule when editing.
  const collision = decrypted.find(
    (item) => item.id !== id && item.website === nextWebsite && item.username === nextUsername
  );
  if (collision) {
    return {
      ok: false,
      error: 'Another record already exists for this website and username.',
    };
  }

  const encryptedData = await encryptJson(unlockedKey, {
    username: nextUsername,
    password: nextPassword,
  });

  const existing = rawRecords[targetIndex];
  const updatedRecords = [...rawRecords];
  updatedRecords[targetIndex] = {
    ...existing,
    website: nextWebsite,
    encryptedData,
    updatedAt: Date.now(),
  };

  await writeStorage({ [STORAGE_KEYS.CREDENTIALS]: updatedRecords });
  return { ok: true };
}

async function handleDeleteCredential(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  if (!id) {
    return { ok: false, error: 'Credential ID is required.' };
  }
  await touchActivity();

  const data = await readStorage([STORAGE_KEYS.CREDENTIALS]);
  const records = Array.isArray(data[STORAGE_KEYS.CREDENTIALS]) ? data[STORAGE_KEYS.CREDENTIALS] : [];
  const filtered = records.filter((r) => r && r.id !== id);
  if (filtered.length === records.length) {
    return { ok: false, error: 'Credential not found.' };
  }

  await writeStorage({ [STORAGE_KEYS.CREDENTIALS]: filtered });
  return { ok: true };
}

async function handleRevokeWebsite(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  const origin = normalizeOrigin(payload && payload.website);
  if (!origin) {
    return { ok: false, error: 'Invalid website origin.' };
  }
  await touchActivity();

  const data = await readStorage([STORAGE_KEYS.AUTHORIZED]);
  const current = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];
  const updated = revokeWebsiteFromList(current, origin);
  await writeStorage({ [STORAGE_KEYS.AUTHORIZED]: updated });
  return { ok: true };
}

async function handleUpdateSettings(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
  }
  const minutes = Number(payload && payload.autoLockMinutes);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) {
    return { ok: false, error: 'Invalid auto-lock duration.' };
  }

  await writeStorage({
    [STORAGE_KEYS.SETTINGS]: { autoLockMinutes: Math.round(minutes) },
  });
  await touchActivity();
  return { ok: true };
}

async function handleResetVault(payload) {
  const confirmation = payload && payload.confirmation;
  if (confirmation !== 'RESET_AUTOVAULT') {
    return { ok: false, error: 'Reset confirmation required.' };
  }
  lockVaultNow();
  await chrome.storage.local.remove([
    STORAGE_KEYS.CONFIG,
    STORAGE_KEYS.CREDENTIALS,
    STORAGE_KEYS.AUTHORIZED,
    STORAGE_KEYS.SETTINGS,
  ]);
  return { ok: true };
}

async function upsertEncryptedCredential({ website, username, password }) {
  const { rawRecords, decrypted } = await decryptAllRecords(unlockedKey);
  const now = Date.now();
  const plan = planCredentialUpsert(decrypted, { website, username, password }, now);

  if (plan.action === 'unchanged') {
    const updatedRecords = rawRecords.map((rec) =>
      rec.id === plan.existingId ? { ...rec, lastUsedAt: plan.lastUsedAt } : rec
    );
    await writeStorage({ [STORAGE_KEYS.CREDENTIALS]: updatedRecords });
    return { action: 'unchanged', id: plan.existingId };
  }

  const encryptedData = await encryptJson(unlockedKey, {
    username: plan.username,
    password: plan.password,
  });

  if (plan.action === 'update') {
    const updatedRecords = rawRecords.map((rec) =>
      rec.id === plan.existingId
        ? {
            ...rec,
            website: plan.website,
            encryptedData,
            updatedAt: plan.updatedAt,
            lastUsedAt: plan.lastUsedAt,
          }
        : rec
    );
    await writeStorage({ [STORAGE_KEYS.CREDENTIALS]: updatedRecords });
    return { action: 'update', id: plan.existingId };
  }

  const newRecord = {
    id: generateRecordId(),
    website: plan.website,
    encryptedData,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    lastUsedAt: plan.lastUsedAt,
  };
  await writeStorage({ [STORAGE_KEYS.CREDENTIALS]: [...rawRecords, newRecord] });
  return { action: 'insert', id: newRecord.id };
}

async function handleCheckAuthStatus(payload) {
  await checkInactivityTimeout();
  const origin = normalizeOrigin(payload && payload.origin);
  if (!origin) {
    return { ok: false, error: 'Invalid website origin.' };
  }

  const data = await readStorage([STORAGE_KEYS.CONFIG, STORAGE_KEYS.AUTHORIZED]);
  const config = data[STORAGE_KEYS.CONFIG];
  const authorizedList = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];

  return {
    ok: true,
    origin,
    initialized: Boolean(config && config.salt),
    unlocked: Boolean(unlockedKey),
    authorized: isOriginAuthorized(authorizedList, origin),
  };
}

async function handleAuthorizeAndSave(payload) {
  await checkInactivityTimeout();
  const data = await readStorage([STORAGE_KEYS.CONFIG, STORAGE_KEYS.AUTHORIZED]);
  const config = data[STORAGE_KEYS.CONFIG];
  if (!config || !config.salt) {
    return {
      ok: false,
      code: 'NOT_INITIALIZED',
      error: 'AutoVault has not been set up yet. Open the AutoVault extension icon to create your Master Password first.',
    };
  }
  if (!unlockedKey) {
    return {
      ok: false,
      code: 'VAULT_LOCKED',
      error: 'AutoVault is locked. Click the AutoVault extension icon to unlock your vault, then click Allow & Continue again.',
    };
  }

  const origin = normalizeOrigin(payload && payload.origin);
  const username = normalizeUsername(payload && payload.username);
  const password = payload && typeof payload.password === 'string' ? payload.password : '';

  if (!origin || !username || !password) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: 'Valid website origin, username, and password are required.',
    };
  }

  await touchActivity();

  // Encrypt & save credential first; only authorize the website once persistence succeeds.
  const upsertResult = await upsertEncryptedCredential({
    website: origin,
    username,
    password,
  });

  const currentAuthorized = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];
  const authUpdate = authorizeWebsiteList(currentAuthorized, origin, Date.now());
  if (authUpdate.added) {
    await writeStorage({ [STORAGE_KEYS.AUTHORIZED]: authUpdate.list });
  }

  return {
    ok: true,
    authorized: true,
    saveAction: upsertResult.action,
  };
}

async function handleSaveLogin(payload) {
  await checkInactivityTimeout();
  if (!unlockedKey) {
    return {
      ok: false,
      code: 'VAULT_LOCKED',
      error: 'Vault is locked.',
    };
  }

  const origin = normalizeOrigin(payload && payload.origin);
  const username = normalizeUsername(payload && payload.username);
  const password = payload && typeof payload.password === 'string' ? payload.password : '';
  if (!origin || !username || !password) {
    return { ok: false, code: 'INVALID_INPUT', error: 'Invalid credential payload.' };
  }

  const data = await readStorage([STORAGE_KEYS.AUTHORIZED]);
  const authorizedList = Array.isArray(data[STORAGE_KEYS.AUTHORIZED]) ? data[STORAGE_KEYS.AUTHORIZED] : [];
  if (!isOriginAuthorized(authorizedList, origin)) {
    return { ok: false, code: 'NOT_AUTHORIZED', error: 'Website is not authorized.' };
  }

  await touchActivity();
  const upsertResult = await upsertEncryptedCredential({
    website: origin,
    username,
    password,
  });
  return { ok: true, saveAction: upsertResult.action };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (!message || typeof message.type !== 'string') {
      sendResponse({ ok: false, error: 'Malformed message.' });
      return;
    }

    const { type, payload } = message;

    if (EXTENSION_PAGE_ACTIONS.has(type)) {
      if (!isExtensionPageSender(sender)) {
        sendResponse({ ok: false, error: 'Unauthorized sender.' });
        return;
      }

      switch (type) {
        case 'AV_GET_STATE':
          sendResponse(await handleGetState());
          return;
        case 'AV_SETUP_MASTER':
          sendResponse(await enqueueMutation(() => handleSetupMaster(payload)));
          return;
        case 'AV_UNLOCK_VAULT':
          sendResponse(await handleUnlockVault(payload));
          return;
        case 'AV_LOCK_VAULT':
          lockVaultNow();
          sendResponse({ ok: true, unlocked: false });
          return;
        case 'AV_LIST_CREDENTIALS':
          sendResponse(await handleListCredentials());
          return;
        case 'AV_REVEAL_PASSWORD':
          sendResponse(await handleRevealPassword(payload));
          return;
        case 'AV_EDIT_CREDENTIAL':
          sendResponse(await enqueueMutation(() => handleEditCredential(payload)));
          return;
        case 'AV_DELETE_CREDENTIAL':
          sendResponse(await enqueueMutation(() => handleDeleteCredential(payload)));
          return;
        case 'AV_REVOKE_WEBSITE':
          sendResponse(await enqueueMutation(() => handleRevokeWebsite(payload)));
          return;
        case 'AV_UPDATE_SETTINGS':
          sendResponse(await enqueueMutation(() => handleUpdateSettings(payload)));
          return;
        case 'AV_RESET_VAULT':
          sendResponse(await enqueueMutation(() => handleResetVault(payload)));
          return;
        default:
          sendResponse({ ok: false, error: 'Unsupported action.' });
          return;
      }
    }

    if (CONTENT_ACTIONS.has(type)) {
      const claimedOrigin = payload && typeof payload.origin === 'string' ? payload.origin : '';
      if (!isValidContentSender(sender, claimedOrigin)) {
        sendResponse({ ok: false, error: 'Origin mismatch or unauthorized sender.' });
        return;
      }

      switch (type) {
        case 'AV_CHECK_AUTH_STATUS':
          sendResponse(await handleCheckAuthStatus(payload));
          return;
        case 'AV_AUTHORIZE_AND_SAVE':
          sendResponse(await enqueueMutation(() => handleAuthorizeAndSave(payload)));
          return;
        case 'AV_SAVE_LOGIN':
          sendResponse(await enqueueMutation(() => handleSaveLogin(payload)));
          return;
        default:
          sendResponse({ ok: false, error: 'Unsupported action.' });
          return;
      }
    }

    sendResponse({ ok: false, error: 'Unknown message type.' });
  })().catch(() => {
    // Never leak credentials or stack details in error responses.
    sendResponse({ ok: false, error: 'Operation failed securely.' });
  });

  return true;
});
