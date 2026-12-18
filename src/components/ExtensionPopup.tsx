import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
  Search,
  Settings,
  Shield,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  AuthorizedWebsiteRecord,
  AutoVaultSimulatorEngine,
  CredentialSummary,
  VaultStats,
  getDisplayDomain,
} from '../engine/vaultEngine';

interface ExtensionPopupProps {
  engine: AutoVaultSimulatorEngine;
  vaultVersion: number;
  onVaultChanged: () => void;
  onOpenWebsite: (origin: string) => void;
  onTestEvent: (eventId: string) => void;
}

const AUTO_HIDE_MS = 15000;

function formatDate(ts: number): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ts));
}

export const ExtensionPopup: React.FC<ExtensionPopupProps> = ({
  engine,
  vaultVersion,
  onVaultChanged,
  onOpenWebsite,
  onTestEvent,
}) => {
  const [initialized, setInitialized] = useState(() => engine.isInitialized());
  const [unlocked, setUnlocked] = useState(() => engine.isUnlocked());
  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
  const [authorizedWebsites, setAuthorizedWebsites] = useState<AuthorizedWebsiteRecord[]>([]);
  const [stats, setStats] = useState<VaultStats>(() => engine.getStats());
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(() => engine.getSettings().autoLockMinutes);

  // Setup state
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [showSetupPw, setShowSetupPw] = useState(false);
  const [showSetupConfirm, setShowSetupConfirm] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);

  // Unlock state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [showUnlockPw, setShowUnlockPw] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Dashboard state
  const [activeTab, setActiveTab] = useState<'passwords' | 'websites'>('passwords');
  const [inSettings, setInSettings] = useState(false);
  const [search, setSearch] = useState('');
  const [websiteFilter, setWebsiteFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'updated' | 'alpha'>('updated');
  const [toast, setToast] = useState<{ message: string; isError?: boolean } | null>(null);

  // Revealed passwords map: id -> { password, expiresAt }
  const [revealed, setRevealed] = useState<Record<string, { password: string; expiresAt: number }>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Edit modal
  const [editingItem, setEditingItem] = useState<{
    id: string;
    website: string;
    username: string;
    password: string;
  } | null>(null);
  const [showEditPw, setShowEditPw] = useState(false);
  const [editError, setEditError] = useState('');

  // Confirm modal
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    proceedLabel: string;
    onProceed: () => Promise<void> | void;
  } | null>(null);

  const strength = useMemo(() => engine.evaluateStrength(setupPassword), [engine, setupPassword]);

  const showToast = (message: string, isError = false) => {
    setToast({ message, isError });
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  // Countdown tick for revealed passwords auto-hide
  useEffect(() => {
    const keys = Object.keys(revealed);
    if (keys.length === 0) return;

    const timer = setInterval(() => {
      const current = Date.now();
      setNowTick(current);
      setRevealed((prev) => {
        let changed = false;
        const next: Record<string, { password: string; expiresAt: number }> = {};
        for (const [id, entry] of Object.entries(prev)) {
          if (entry.expiresAt > current) {
            next[id] = entry;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 500);

    return () => clearInterval(timer);
  }, [revealed]);

  // Sync popup view whenever vaultVersion changes
  useEffect(() => {
    let active = true;
    async function sync() {
      const init = engine.isInitialized();
      const unl = engine.isUnlocked();
      if (!active) return;
      setInitialized(init);
      setUnlocked(unl);
      setStats(engine.getStats());
      setAutoLockMinutes(engine.getSettings().autoLockMinutes);

      if (init && unl) {
        const res = await engine.listVaultData();
        if (!active) return;
        if (res.ok) {
          setCredentials(res.credentials || []);
          setAuthorizedWebsites(res.authorizedWebsites || []);
          if (res.stats) setStats(res.stats);
        }
      } else {
        setCredentials([]);
        setAuthorizedWebsites([]);
        setRevealed({});
      }
    }
    sync();
    return () => {
      active = false;
    };
  }, [engine, vaultVersion]);

  const uniqueWebsites = useMemo(() => {
    return Array.from(new Set(credentials.map((c) => c.website))).sort((a, b) =>
      getDisplayDomain(a).localeCompare(getDisplayDomain(b))
    );
  }, [credentials]);

  const filteredCredentials = useMemo(() => {
    return engine.filterCredentials(credentials, {
      search,
      websiteFilter,
      sortBy,
    });
  }, [engine, credentials, search, websiteFilter, sortBy]);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSetupError('');
    setSetupBusy(true);
    const res = await engine.setupMasterPassword(setupPassword, setupConfirm);
    setSetupBusy(false);
    if (!res.ok) {
      setSetupError(res.error || 'Setup failed.');
      return;
    }
    setSetupPassword('');
    setSetupConfirm('');
    onVaultChanged();
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError('');
    setUnlockBusy(true);
    const res = await engine.unlock(unlockPassword);
    setUnlockBusy(false);
    if (!res.ok) {
      setUnlockError(res.error || 'Incorrect Master Password.');
      onTestEvent('wrong-master-password');
      return;
    }
    setUnlockPassword('');
    onVaultChanged();
  };

  const handleLock = () => {
    engine.lock();
    setRevealed({});
    setInSettings(false);
    onTestEvent('lock-vault');
    onVaultChanged();
  };

  const handleToggleReveal = async (id: string) => {
    if (revealed[id]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    const res = await engine.revealPassword(id);
    if (!res.ok || !res.password) {
      showToast(res.error || 'Could not decrypt password.', true);
      onVaultChanged();
      return;
    }
    const expiresAt = Date.now() + AUTO_HIDE_MS;
    setNowTick(Date.now());
    setRevealed((prev) => ({
      ...prev,
      [id]: { password: res.password!, expiresAt },
    }));
  };

  const handleCopyUsername = async (username: string, domain: string) => {
    try {
      await navigator.clipboard.writeText(username);
      showToast(`Copied username for ${domain}`);
    } catch {
      showToast('Clipboard access blocked in browser.', true);
    }
  };

  const handleCopyPassword = async (id: string, domain: string) => {
    const cached = revealed[id]?.password;
    let pw = cached;
    if (!pw) {
      const res = await engine.revealPassword(id);
      if (!res.ok || !res.password) {
        showToast(res.error || 'Could not decrypt password.', true);
        return;
      }
      pw = res.password;
    }
    try {
      await navigator.clipboard.writeText(pw);
      showToast(`Copied password for ${domain}`);
    } catch {
      showToast('Clipboard access blocked in browser.', true);
    }
  };

  const handleOpenEdit = async (item: CredentialSummary) => {
    setEditError('');
    const res = await engine.revealPassword(item.id);
    if (!res.ok || !res.password) {
      showToast(res.error || 'Failed to load credential.', true);
      return;
    }
    setShowEditPw(false);
    setEditingItem({
      id: item.id,
      website: item.website,
      username: item.username,
      password: res.password,
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    setEditError('');
    const res = await engine.editCredential(
      editingItem.id,
      editingItem.website,
      editingItem.username,
      editingItem.password
    );
    if (!res.ok) {
      setEditError(res.error || 'Could not update credential.');
      return;
    }
    setRevealed((prev) => {
      const next = { ...prev };
      delete next[editingItem.id];
      return next;
    });
    setEditingItem(null);
    showToast('Credential updated.');
    onVaultChanged();
  };

  const strengthPercent = Math.min(100, (strength.score / 5) * 100);
  const strengthBarColor =
    strength.score >= 4
      ? 'bg-emerald-500'
      : strength.score >= 3 && strength.isAcceptable
      ? 'bg-blue-500'
      : strength.score >= 2
      ? 'bg-amber-500'
      : 'bg-red-500';

  return (
    <div
      className="w-full max-w-[400px] min-h-[580px] bg-[#0B1120] border border-slate-800 rounded-xl overflow-hidden flex flex-col relative shadow-2xl"
      data-testid="extension-popup"
    >
      {/* Popup Top Chrome Bar */}
      <div className="px-3.5 py-2.5 bg-[#111827] border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#182235] border border-slate-700 flex items-center justify-center text-blue-400 shrink-0">
            <Shield className="w-4 h-4" />
          </div>
          <span className="text-sm font-semibold text-slate-100 tracking-tight whitespace-nowrap">
            AutoVault
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`text-xs font-medium ${
              !initialized ? 'text-slate-400' : unlocked ? 'text-emerald-400' : 'text-amber-400'
            }`}
            data-testid="popup-vault-status"
          >
            {!initialized ? 'Setup' : unlocked ? 'Unlocked' : 'Locked'}
          </span>

          {initialized && unlocked && (
            <>
              <button
                type="button"
                onClick={handleLock}
                aria-label="Lock Vault"
                title="Lock Vault"
                className="w-8 h-8 rounded-lg bg-[#182235] border border-slate-700/80 text-slate-300 hover:text-white hover:border-slate-600 flex items-center justify-center transition-colors cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setInSettings((v) => !v)}
                aria-label="Vault Settings"
                title="Settings"
                className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                  inSettings
                    ? 'bg-blue-600/20 border-blue-500/60 text-blue-300'
                    : 'bg-[#182235] border-slate-700/80 text-slate-300 hover:text-white hover:border-slate-600'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* View 1: First-Launch Setup */}
      {!initialized && (
        <div className="flex-1 p-5 flex flex-col justify-center gap-5">
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold text-slate-100">Create Master Password</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Your Master Password derives a 256-bit AES-GCM key locally using PBKDF2 with 310,000 iterations. It is never stored in plain text.
            </p>
          </div>

          <form onSubmit={handleSetupSubmit} className="space-y-3.5" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="popup-setup-pw" className="block text-xs font-medium text-slate-300">
                Master Password
              </label>
              <div className="relative">
                <input
                  id="popup-setup-pw"
                  type={showSetupPw ? 'text' : 'password'}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder="Enter strong Master Password"
                  className="w-full bg-[#111827] border border-slate-700 rounded-lg px-3 py-2 pr-14 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowSetupPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {showSetupPw ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            <div className="bg-[#111827] border border-slate-800 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Password strength</span>
                <span className="font-semibold text-slate-200">{strength.label}</span>
              </div>
              <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${strengthBarColor}`}
                  style={{ width: `${strengthPercent}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400">
                Use 8+ characters combining uppercase, lowercase, numbers, or symbols.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="popup-setup-confirm" className="block text-xs font-medium text-slate-300">
                Confirm Master Password
              </label>
              <div className="relative">
                <input
                  id="popup-setup-confirm"
                  type={showSetupConfirm ? 'text' : 'password'}
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter Master Password"
                  className="w-full bg-[#111827] border border-slate-700 rounded-lg px-3 py-2 pr-14 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowSetupConfirm((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {showSetupConfirm ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            {setupError && (
              <div role="alert" className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs rounded-lg px-3 py-2">
                {setupError}
              </div>
            )}

            <button
              type="submit"
              disabled={setupBusy}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              {setupBusy ? 'Deriving Key...' : 'Create Vault & Unlock'}
            </button>
          </form>
        </div>
      )}

      {/* View 2: Unlock Screen */}
      {initialized && !unlocked && (
        <div className="flex-1 p-5 flex flex-col justify-center gap-5">
          <div className="space-y-1.5">
            <div className="w-10 h-10 rounded-lg bg-[#182235] border border-slate-700 flex items-center justify-center text-amber-400 mb-2">
              <Lock className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-semibold text-slate-100">Vault Locked</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Enter your Master Password to derive the encryption key in memory and access your saved credentials.
            </p>
          </div>

          <form onSubmit={handleUnlockSubmit} className="space-y-3.5" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="popup-unlock-pw" className="block text-xs font-medium text-slate-300">
                Master Password
              </label>
              <div className="relative">
                <input
                  id="popup-unlock-pw"
                  type={showUnlockPw ? 'text' : 'password'}
                  value={unlockPassword}
                  onChange={(e) => setUnlockPassword(e.target.value)}
                  placeholder="Enter Master Password"
                  className="w-full bg-[#111827] border border-slate-700 rounded-lg px-3 py-2 pr-14 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowUnlockPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {showUnlockPw ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            {unlockError && (
              <div role="alert" className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs rounded-lg px-3 py-2">
                {unlockError}
              </div>
            )}

            <button
              type="submit"
              disabled={unlockBusy}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <Unlock className="w-4 h-4" />
              <span>{unlockBusy ? 'Verifying...' : 'Unlock Vault'}</span>
            </button>
          </form>

          <p className="text-[11px] text-slate-500">
            Encrypted records remain intact on disk: {stats.totalAccounts} account{stats.totalAccounts === 1 ? '' : 's'} · {stats.totalAuthorizedWebsites} authorized site{stats.totalAuthorizedWebsites === 1 ? '' : 's'}.
          </p>
        </div>
      )}

      {/* View 3: Unlocked Dashboard */}
      {initialized && unlocked && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Stats Row */}
          <div className="grid grid-cols-3 border-b border-slate-800 bg-[#0E1526]">
            <div className="px-3 py-2.5 border-r border-slate-800">
              <div className="text-[11px] text-slate-400">Saved Accounts</div>
              <div className="text-base font-bold text-slate-100 tabular-nums" data-testid="stat-saved-accounts">
                {stats.totalAccounts}
              </div>
            </div>
            <div className="px-3 py-2.5 border-r border-slate-800">
              <div className="text-[11px] text-slate-400">Authorized Sites</div>
              <div className="text-base font-bold text-slate-100 tabular-nums" data-testid="stat-authorized-sites">
                {stats.totalAuthorizedWebsites}
              </div>
            </div>
            <div className="px-3 py-2.5">
              <div className="text-[11px] text-slate-400">Updated (7d)</div>
              <div className="text-base font-bold text-slate-100 tabular-nums">
                {stats.recentlyUpdated}
              </div>
            </div>
          </div>

          {/* Segmented Tabs */}
          {!inSettings && (
            <div className="grid grid-cols-2 gap-1.5 px-3.5 py-2 border-b border-slate-800 bg-[#0B1120]">
              <button
                type="button"
                onClick={() => setActiveTab('passwords')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'passwords'
                    ? 'bg-[#182235] text-white border border-slate-700'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Saved Passwords
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('websites')}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'websites'
                    ? 'bg-[#182235] text-white border border-slate-700'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Authorized Websites
              </button>
            </div>
          )}

          {toast && (
            <div
              role="status"
              className={`mx-3.5 mt-2.5 px-3 py-2 rounded-lg text-xs border ${
                toast.isError
                  ? 'bg-red-950/60 border-red-800 text-red-200'
                  : 'bg-blue-950/60 border-blue-800 text-blue-100'
              }`}
            >
              {toast.message}
            </div>
          )}

          {/* Settings Panel */}
          {inSettings ? (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">Vault Settings</h3>
                <button
                  type="button"
                  onClick={() => setInSettings(false)}
                  className="px-2.5 py-1 rounded-md bg-[#182235] border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
                >
                  Back
                </button>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-3 space-y-2">
                <label htmlFor="popup-autolock" className="block text-xs font-medium text-slate-300">
                  Auto-Lock Inactivity Timeout
                </label>
                <select
                  id="popup-autolock"
                  value={autoLockMinutes}
                  onChange={(e) => {
                    const mins = Number(e.target.value);
                    setAutoLockMinutes(mins);
                    const res = engine.updateSettings(mins);
                    if (res.ok) showToast('Auto-lock preference saved.');
                  }}
                  className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
                >
                  <option value={5}>5 minutes</option>
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={60}>60 minutes</option>
                  <option value={0}>Never (manual lock or worker restart)</option>
                </select>
                <p className="text-[11px] text-slate-400">
                  Encryption key stays in memory only and clears automatically when locked.
                </p>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-3 space-y-1.5">
                <div className="text-xs font-medium text-slate-300">Security Controls</div>
                <p className="text-[11px] text-slate-400">
                  AES-256-GCM · 12-byte random IV per record · PBKDF2-HMAC-SHA256 (310,000 iterations)
                </p>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-xl p-3 space-y-2.5">
                <div className="text-xs font-medium text-slate-300">Service Worker & Reset Controls</div>
                <button
                  type="button"
                  onClick={() => {
                    engine.simulateServiceWorkerRestart();
                    onTestEvent('sw-restart');
                    onVaultChanged();
                  }}
                  className="w-full py-2 px-3 rounded-lg bg-[#182235] border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
                >
                  Simulate Service Worker Restart
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Reset AutoVault',
                      message: 'Erase all saved credentials, authorized websites, and your Master Password?',
                      proceedLabel: 'Erase Vault',
                      onProceed: () => {
                        engine.resetVault();
                        setInSettings(false);
                        onVaultChanged();
                      },
                    })
                  }
                  className="w-full py-2 px-3 rounded-lg bg-red-950/60 border border-red-900 text-xs font-medium text-red-200 hover:bg-red-900/60 cursor-pointer"
                >
                  Reset Vault Data
                </button>
              </div>
            </div>
          ) : activeTab === 'passwords' ? (
            /* Passwords Tab */
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              <div className="space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by website or username..."
                    aria-label="Search saved passwords"
                    className="w-full bg-[#111827] border border-slate-700/90 rounded-lg pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={websiteFilter}
                    onChange={(e) => setWebsiteFilter(e.target.value)}
                    aria-label="Filter by website"
                    className="bg-[#111827] border border-slate-700/90 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="all">All websites</option>
                    {uniqueWebsites.map((site) => (
                      <option key={site} value={site}>
                        {getDisplayDomain(site)}
                      </option>
                    ))}
                  </select>

                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'updated' | 'alpha')}
                    aria-label="Sort credentials"
                    className="bg-[#111827] border border-slate-700/90 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="updated">Recently updated</option>
                    <option value="alpha">Alphabetical (A-Z)</option>
                  </select>
                </div>
              </div>

              {filteredCredentials.length === 0 ? (
                <div className="border border-dashed border-slate-700 rounded-xl p-6 text-center text-xs text-slate-400 leading-relaxed">
                  {credentials.length === 0
                    ? 'No saved accounts yet. Log in on a website in the simulator and click Allow & Continue.'
                    : 'No saved accounts match your search or filter.'}
                </div>
              ) : (
                <div className="space-y-2.5" data-testid="popup-credentials-list">
                  {filteredCredentials.map((item) => {
                    const rev = revealed[item.id];
                    const remainingSec = rev ? Math.max(1, Math.ceil((rev.expiresAt - nowTick) / 1000)) : 0;
                    return (
                      <article
                        key={item.id}
                        className="bg-[#111827] border border-slate-800 rounded-xl p-3 space-y-2"
                        data-testid="credential-card"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-lg bg-[#182235] border border-slate-700 flex items-center justify-center text-xs font-bold text-blue-400 shrink-0">
                            {item.domain.slice(0, 1).toUpperCase()}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-slate-100 truncate">{item.domain}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {item.username} · Updated {formatDate(item.updatedAt)}
                            </div>
                          </div>
                        </div>

                        <div className="bg-[#0B1120] border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
                          <span className="font-mono text-xs text-slate-200 truncate" data-testid={`pw-value-${item.username}`}>
                            {rev ? rev.password : '•'.repeat(Math.min(14, Math.max(8, item.passwordLength)))}
                          </span>
                          {rev && (
                            <span className="text-[11px] text-blue-400 tabular-nums shrink-0">
                              Hides in {remainingSec}s
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleToggleReveal(item.id)}
                            aria-label={`${rev ? 'Hide' : 'View'} password for ${item.username}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {rev ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            <span>{rev ? 'Hide' : 'View'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleCopyUsername(item.username, item.domain)}
                            aria-label={`Copy username for ${item.username}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Copy User</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleCopyPassword(item.id, item.domain)}
                            aria-label={`Copy password for ${item.username}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Copy Pass</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleOpenEdit(item)}
                            aria-label={`Edit credential for ${item.username}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenWebsite(item.website)}
                            aria-label={`Open ${item.domain}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                title: 'Delete Credential',
                                message: `Remove saved login for ${item.username} on ${item.domain}?`,
                                proceedLabel: 'Delete',
                                onProceed: () => {
                                  const res = engine.deleteCredential(item.id);
                                  if (res.ok) {
                                    showToast('Credential deleted.');
                                    onTestEvent('delete-credential');
                                    onVaultChanged();
                                  } else {
                                    showToast(res.error || 'Delete failed.', true);
                                  }
                                },
                              })
                            }
                            aria-label={`Delete credential for ${item.username}`}
                            className="px-2 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-[11px] font-medium text-red-300 hover:bg-red-950/60 hover:border-red-900 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Authorized Websites Tab */
            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Authorized websites save or update login credentials automatically. Revoking access stops future automatic saving without deleting existing credentials.
              </p>

              {authorizedWebsites.length === 0 ? (
                <div className="border border-dashed border-slate-700 rounded-xl p-6 text-center text-xs text-slate-400 leading-relaxed">
                  No authorized websites yet. Authorize a website on first login by clicking Allow & Continue.
                </div>
              ) : (
                authorizedWebsites.map((site) => (
                  <article
                    key={site.website}
                    className="bg-[#111827] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2.5"
                    data-testid="authorized-site-card"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate">{site.domain}</div>
                      <div className="text-[11px] text-slate-400">
                        {site.accountCount === 1 ? '1 saved account' : `${site.accountCount || 0} saved accounts`} · Authorized{' '}
                        {formatDate(site.authorizedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          title: 'Revoke Website Access',
                          message: `Stop automatic credential saving for ${site.domain}? Saved credentials will remain in your vault.`,
                          proceedLabel: 'Revoke Access',
                          onProceed: () => {
                            const res = engine.revokeWebsite(site.website);
                            if (res.ok) {
                              showToast(`Revoked access for ${site.domain}`);
                              onTestEvent('revoke-website');
                              onVaultChanged();
                            }
                          },
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-[#182235] border border-red-900/70 text-[11px] font-semibold text-red-300 hover:bg-red-950/60 shrink-0 cursor-pointer"
                    >
                      Revoke Access
                    </button>
                  </article>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Edit Modal */}
      {editingItem && (
        <div
          className="absolute inset-0 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4 z-30"
          role="dialog"
          aria-modal="true"
          aria-label="Edit Credential"
        >
          <div className="w-full bg-[#111827] border border-slate-700 rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">Edit Credential</h3>
            <form onSubmit={handleSaveEdit} className="space-y-3" noValidate>
              <div className="space-y-1">
                <label htmlFor="edit-site" className="block text-xs text-slate-300">
                  Website Origin
                </label>
                <input
                  id="edit-site"
                  type="url"
                  value={editingItem.website}
                  onChange={(e) => setEditingItem({ ...editingItem, website: e.target.value })}
                  className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-user" className="block text-xs text-slate-300">
                  Username
                </label>
                <input
                  id="edit-user"
                  type="text"
                  value={editingItem.username}
                  onChange={(e) => setEditingItem({ ...editingItem, username: e.target.value })}
                  className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-pass" className="block text-xs text-slate-300">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="edit-pass"
                    type={showEditPw ? 'text' : 'password'}
                    value={editingItem.password}
                    onChange={(e) => setEditingItem({ ...editingItem, password: e.target.value })}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-2.5 py-1.5 pr-12 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowEditPw((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    {showEditPw ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              {editError && (
                <div role="alert" className="text-xs text-red-300 bg-red-950/60 border border-red-800 rounded-lg px-2.5 py-1.5">
                  {editError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="px-3 py-1.5 rounded-lg bg-[#182235] border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmState && (
        <div
          className="absolute inset-0 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4 z-40"
          role="dialog"
          aria-modal="true"
          aria-label={confirmState.title}
        >
          <div className="w-full bg-[#111827] border border-slate-700 rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">{confirmState.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{confirmState.message}</p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="px-3 py-1.5 rounded-lg bg-[#182235] border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = confirmState.onProceed;
                  setConfirmState(null);
                  await fn();
                }}
                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white cursor-pointer"
              >
                {confirmState.proceedLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
