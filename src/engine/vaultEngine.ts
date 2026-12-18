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
} from '../../extension/lib/crypto.js';
import {
  authorizeWebsiteList,
  computeVaultStats,
  filterAndSortCredentials,
  getDisplayDomain,
  isOriginAuthorized,
  normalizeOrigin,
  normalizeUsername,
  planCredentialUpsert,
  revokeWebsiteFromList,
} from '../../extension/lib/vault-rules.js';

export interface EncryptedPayload {
  iv: string;
  ciphertext: string;
}

export interface StoredVaultConfig {
  version: number;
  salt: string;
  iterations: number;
  verificationPayload: EncryptedPayload;
  createdAt: number;
}

export interface StoredCredentialRecord {
  id: string;
  website: string;
  encryptedData: EncryptedPayload;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number;
}

export interface CredentialSummary {
  id: string;
  website: string;
  domain: string;
  username: string;
  passwordLength: number;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number;
}

export interface AuthorizedWebsiteRecord {
  website: string;
  domain: string;
  authorizedAt: number;
  accountCount?: number;
}

export interface VaultSettings {
  autoLockMinutes: number;
}

export interface VaultStats {
  totalAccounts: number;
  totalAuthorizedWebsites: number;
  recentlyUpdated: number;
}

const STORAGE_KEYS = {
  CONFIG: 'autovault_sim_config',
  CREDENTIALS: 'autovault_sim_credentials',
  AUTHORIZED: 'autovault_sim_authorized',
  SETTINGS: 'autovault_sim_settings',
} as const;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

/**
 * In-browser AutoVault runtime mirroring Chrome MV3 background.js security boundaries:
 * - CryptoKey lives strictly in JS memory (`unlockedKey`) and clears on lock/reload.
 * - Encrypted payloads + non-secret config persist in localStorage (simulating chrome.storage.local).
 */
export class AutoVaultSimulatorEngine {
  private unlockedKey: CryptoKey | null = null;
  private lastActivityAt = 0;

  isInitialized(): boolean {
    const cfg = readJson<StoredVaultConfig | null>(STORAGE_KEYS.CONFIG, null);
    return Boolean(cfg && cfg.salt && cfg.verificationPayload);
  }

  isUnlocked(): boolean {
    if (!this.unlockedKey) return false;
    const settings = this.getSettings();
    if (settings.autoLockMinutes > 0 && Date.now() - this.lastActivityAt >= settings.autoLockMinutes * 60_000) {
      this.lock();
      return false;
    }
    return true;
  }

  getSettings(): VaultSettings {
    const stored = readJson<Partial<VaultSettings> | null>(STORAGE_KEYS.SETTINGS, null);
    const autoLockMinutes =
      stored && typeof stored.autoLockMinutes === 'number' && stored.autoLockMinutes >= 0
        ? stored.autoLockMinutes
        : 15;
    return { autoLockMinutes };
  }

  updateSettings(autoLockMinutes: number): { ok: boolean; error?: string } {
    if (!this.isUnlocked()) {
      return { ok: false, error: 'Vault is locked.' };
    }
    if (!Number.isFinite(autoLockMinutes) || autoLockMinutes < 0 || autoLockMinutes > 1440) {
      return { ok: false, error: 'Invalid auto-lock duration.' };
    }
    writeJson(STORAGE_KEYS.SETTINGS, { autoLockMinutes: Math.round(autoLockMinutes) });
    this.touch();
    return { ok: true };
  }

  private touch(): void {
    this.lastActivityAt = Date.now();
  }

  lock(): void {
    this.unlockedKey = null;
    this.lastActivityAt = 0;
  }

  /**
   * Simulate Chrome Service Worker suspension: wipes in-memory CryptoKey while keeping
   * encrypted credentials and configuration untouched in storage.
   */
  simulateServiceWorkerRestart(): void {
    this.lock();
  }

  resetVault(): void {
    this.lock();
    localStorage.removeItem(STORAGE_KEYS.CONFIG);
    localStorage.removeItem(STORAGE_KEYS.CREDENTIALS);
    localStorage.removeItem(STORAGE_KEYS.AUTHORIZED);
    localStorage.removeItem(STORAGE_KEYS.SETTINGS);
  }

  evaluateStrength(password: string) {
    return evaluatePasswordStrength(password);
  }

  async setupMasterPassword(password: string, confirmPassword: string): Promise<{ ok: boolean; error?: string }> {
    if (this.isInitialized()) {
      return { ok: false, error: 'Master Password is already configured.' };
    }
    if (password !== confirmPassword) {
      return { ok: false, error: 'Master Passwords do not match.' };
    }
    const strength = evaluatePasswordStrength(password);
    if (!strength.isAcceptable) {
      return {
        ok: false,
        error: 'Master Password is too weak. Use at least 8 characters with uppercase, lowercase, numbers, or symbols.',
      };
    }

    const salt = generateSalt();
    const key = await deriveMasterKey(password, salt, PBKDF2_ITERATIONS);
    const verificationPayload = await createVerificationPayload(key);

    const config: StoredVaultConfig = {
      version: 1,
      salt,
      iterations: PBKDF2_ITERATIONS,
      verificationPayload,
      createdAt: Date.now(),
    };

    writeJson(STORAGE_KEYS.CONFIG, config);
    writeJson(STORAGE_KEYS.CREDENTIALS, []);
    writeJson(STORAGE_KEYS.AUTHORIZED, []);
    writeJson(STORAGE_KEYS.SETTINGS, { autoLockMinutes: 15 });

    this.unlockedKey = key;
    this.touch();
    return { ok: true };
  }

  async unlock(password: string): Promise<{ ok: boolean; error?: string }> {
    if (!password) {
      return { ok: false, error: 'Enter your Master Password to unlock.' };
    }
    const config = readJson<StoredVaultConfig | null>(STORAGE_KEYS.CONFIG, null);
    if (!config || !config.salt || !config.verificationPayload) {
      return { ok: false, error: 'Vault is not initialized yet.' };
    }

    const candidate = await deriveMasterKey(password, config.salt, config.iterations || PBKDF2_ITERATIONS);
    const valid = await verifyMasterKey(candidate, config.verificationPayload);
    if (!valid) {
      this.unlockedKey = null;
      return { ok: false, error: 'Incorrect Master Password.' };
    }

    this.unlockedKey = candidate;
    this.touch();
    return { ok: true };
  }

  getStats(): VaultStats {
    const credentials = readJson<StoredCredentialRecord[]>(STORAGE_KEYS.CREDENTIALS, []);
    const authorized = readJson<AuthorizedWebsiteRecord[]>(STORAGE_KEYS.AUTHORIZED, []);
    return computeVaultStats(credentials, authorized);
  }

  getRawEncryptedRecords(): StoredCredentialRecord[] {
    return readJson<StoredCredentialRecord[]>(STORAGE_KEYS.CREDENTIALS, []);
  }

  isSiteAuthorized(origin: string): boolean {
    const authorized = readJson<AuthorizedWebsiteRecord[]>(STORAGE_KEYS.AUTHORIZED, []);
    return isOriginAuthorized(authorized, origin);
  }

  private async decryptAll(): Promise<{
    rawRecords: StoredCredentialRecord[];
    decrypted: Array<{
      id: string;
      website: string;
      username: string;
      password: string;
      createdAt: number;
      updatedAt: number;
      lastUsedAt: number;
    }>;
  }> {
    if (!this.unlockedKey) {
      throw new Error('VAULT_LOCKED');
    }
    const rawRecords = readJson<StoredCredentialRecord[]>(STORAGE_KEYS.CREDENTIALS, []);
    const decrypted = [];
    for (const record of rawRecords) {
      const secret = (await decryptJson(this.unlockedKey, record.encryptedData)) as {
        username: string;
        password: string;
      };
      decrypted.push({
        id: record.id,
        website: record.website,
        username: normalizeUsername(secret.username),
        password: String(secret.password || ''),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        lastUsedAt: record.lastUsedAt,
      });
    }
    return { rawRecords, decrypted };
  }

  async listVaultData(): Promise<{
    ok: boolean;
    error?: string;
    credentials?: CredentialSummary[];
    authorizedWebsites?: AuthorizedWebsiteRecord[];
    stats?: VaultStats;
  }> {
    if (!this.isUnlocked()) {
      return { ok: false, error: 'Vault is locked.' };
    }
    this.touch();
    const { decrypted } = await this.decryptAll();
    const authorized = readJson<AuthorizedWebsiteRecord[]>(STORAGE_KEYS.AUTHORIZED, []);

    const accountCounts = new Map<string, number>();
    for (const item of decrypted) {
      accountCounts.set(item.website, (accountCounts.get(item.website) || 0) + 1);
    }

    const credentials: CredentialSummary[] = decrypted.map((item) => ({
      id: item.id,
      website: item.website,
      domain: getDisplayDomain(item.website),
      username: item.username,
      passwordLength: item.password.length,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      lastUsedAt: item.lastUsedAt,
    }));

    const authorizedWebsites: AuthorizedWebsiteRecord[] = authorized.map((site) => ({
      ...site,
      domain: site.domain || getDisplayDomain(site.website),
      accountCount: accountCounts.get(site.website) || 0,
    }));

    return {
      ok: true,
      credentials,
      authorizedWebsites,
      stats: computeVaultStats(decrypted, authorized),
    };
  }

  async revealPassword(id: string): Promise<{ ok: boolean; password?: string; username?: string; error?: string }> {
    if (!this.isUnlocked() || !this.unlockedKey) {
      return { ok: false, error: 'Vault is locked.' };
    }
    this.touch();
    const rawRecords = readJson<StoredCredentialRecord[]>(STORAGE_KEYS.CREDENTIALS, []);
    const target = rawRecords.find((r) => r.id === id);
    if (!target) {
      return { ok: false, error: 'Credential not found.' };
    }
    const secret = (await decryptJson(this.unlockedKey, target.encryptedData)) as {
      username: string;
      password: string;
    };
    return {
      ok: true,
      username: normalizeUsername(secret.username),
      password: String(secret.password || ''),
    };
  }

  private async upsertCredentialInternal(origin: string, username: string, password: string): Promise<'insert' | 'update' | 'unchanged'> {
    if (!this.unlockedKey) {
      throw new Error('VAULT_LOCKED');
    }
    const { rawRecords, decrypted } = await this.decryptAll();
    const plan = planCredentialUpsert(decrypted, { website: origin, username, password }, Date.now());

    if (plan.action === 'unchanged') {
      const updated = rawRecords.map((rec) =>
        rec.id === plan.existingId ? { ...rec, lastUsedAt: plan.lastUsedAt } : rec
      );
      writeJson(STORAGE_KEYS.CREDENTIALS, updated);
      return 'unchanged';
    }

    const encryptedData = (await encryptJson(this.unlockedKey, {
      username: plan.username,
      password: plan.password,
    })) as EncryptedPayload;

    if (plan.action === 'update') {
      const updated = rawRecords.map((rec) =>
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
      writeJson(STORAGE_KEYS.CREDENTIALS, updated);
      return 'update';
    }

    const fallbackNow = Date.now();
    const created: StoredCredentialRecord = {
      id: generateRecordId(),
      website: plan.website,
      encryptedData,
      createdAt: plan.createdAt ?? fallbackNow,
      updatedAt: plan.updatedAt ?? fallbackNow,
      lastUsedAt: plan.lastUsedAt ?? fallbackNow,
    };
    writeJson(STORAGE_KEYS.CREDENTIALS, [...rawRecords, created]);
    return 'insert';
  }

  async authorizeAndSave(origin: string, username: string, password: string): Promise<{
    ok: boolean;
    code?: string;
    saveAction?: 'insert' | 'update' | 'unchanged';
    error?: string;
  }> {
    if (!this.isInitialized()) {
      return {
        ok: false,
        code: 'NOT_INITIALIZED',
        error: 'AutoVault is not initialized yet. Create your Master Password in the extension popup first.',
      };
    }
    if (!this.isUnlocked()) {
      return {
        ok: false,
        code: 'VAULT_LOCKED',
        error: 'AutoVault is locked. Unlock your vault in the extension popup, then click Allow & Continue again.',
      };
    }

    const normalized = normalizeOrigin(origin);
    const trimmedUser = normalizeUsername(username);
    if (!normalized || !trimmedUser || !password) {
      return { ok: false, code: 'INVALID_INPUT', error: 'Website, username, and password are required.' };
    }

    this.touch();
    const saveAction = await this.upsertCredentialInternal(normalized, trimmedUser, password);

    const authorized = readJson<AuthorizedWebsiteRecord[]>(STORAGE_KEYS.AUTHORIZED, []);
    const authResult = authorizeWebsiteList(authorized, normalized, Date.now());
    if (authResult.added) {
      writeJson(STORAGE_KEYS.AUTHORIZED, authResult.list);
    }

    return { ok: true, saveAction };
  }

  async saveLoginForAuthorizedSite(origin: string, username: string, password: string): Promise<{
    ok: boolean;
    code?: string;
    saveAction?: 'insert' | 'update' | 'unchanged';
    error?: string;
  }> {
    if (!this.isUnlocked()) {
      return { ok: false, code: 'VAULT_LOCKED', error: 'Vault is locked.' };
    }
    const normalized = normalizeOrigin(origin);
    if (!normalized || !this.isSiteAuthorized(normalized)) {
      return { ok: false, code: 'NOT_AUTHORIZED', error: 'Website is not authorized.' };
    }
    const trimmedUser = normalizeUsername(username);
    if (!trimmedUser || !password) {
      return { ok: false, code: 'INVALID_INPUT', error: 'Invalid credentials.' };
    }
    this.touch();
    const saveAction = await this.upsertCredentialInternal(normalized, trimmedUser, password);
    return { ok: true, saveAction };
  }

  async editCredential(id: string, website: string, username: string, password: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.isUnlocked() || !this.unlockedKey) {
      return { ok: false, error: 'Vault is locked.' };
    }
    const nextWebsite = normalizeOrigin(website);
    const nextUsername = normalizeUsername(username);
    if (!id || !nextWebsite || !nextUsername || !password) {
      return { ok: false, error: 'Website, username, and password are all required.' };
    }

    this.touch();
    const { rawRecords, decrypted } = await this.decryptAll();
    const idx = rawRecords.findIndex((r) => r.id === id);
    if (idx === -1) {
      return { ok: false, error: 'Credential not found.' };
    }

    const collision = decrypted.find(
      (item) => item.id !== id && item.website === nextWebsite && item.username === nextUsername
    );
    if (collision) {
      return { ok: false, error: 'Another record already exists for this website and username.' };
    }

    const encryptedData = (await encryptJson(this.unlockedKey, {
      username: nextUsername,
      password,
    })) as EncryptedPayload;

    const updated = [...rawRecords];
    updated[idx] = {
      ...rawRecords[idx],
      website: nextWebsite,
      encryptedData,
      updatedAt: Date.now(),
    };
    writeJson(STORAGE_KEYS.CREDENTIALS, updated);
    return { ok: true };
  }

  deleteCredential(id: string): { ok: boolean; error?: string } {
    if (!this.isUnlocked()) {
      return { ok: false, error: 'Vault is locked.' };
    }
    this.touch();
    const rawRecords = readJson<StoredCredentialRecord[]>(STORAGE_KEYS.CREDENTIALS, []);
    const filtered = rawRecords.filter((r) => r.id !== id);
    if (filtered.length === rawRecords.length) {
      return { ok: false, error: 'Credential not found.' };
    }
    writeJson(STORAGE_KEYS.CREDENTIALS, filtered);
    return { ok: true };
  }

  revokeWebsite(origin: string): { ok: boolean; error?: string } {
    if (!this.isUnlocked()) {
      return { ok: false, error: 'Vault is locked.' };
    }
    this.touch();
    const authorized = readJson<AuthorizedWebsiteRecord[]>(STORAGE_KEYS.AUTHORIZED, []);
    const updated = revokeWebsiteFromList(authorized, origin);
    writeJson(STORAGE_KEYS.AUTHORIZED, updated);
    return { ok: true };
  }

  filterCredentials(
    items: CredentialSummary[],
    options: { search?: string; websiteFilter?: string; sortBy?: string }
  ): CredentialSummary[] {
    return filterAndSortCredentials(items, options) as CredentialSummary[];
  }
}

export { getDisplayDomain, normalizeOrigin, normalizeUsername };
