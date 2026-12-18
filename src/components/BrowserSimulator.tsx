import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Globe, RotateCw, Shield } from 'lucide-react';
import { AutoVaultSimulatorEngine, getDisplayDomain } from '../engine/vaultEngine';

export interface SimulatedSite {
  origin: string;
  path: string;
  title: string;
  subtitle: string;
  mode: 'standard-form' | 'ajax-non-form';
}

export const SIMULATED_SITES: SimulatedSite[] = [
  {
    origin: 'https://example.com',
    path: '/login',
    title: 'Example Cloud Sign In',
    subtitle: 'Standard HTML5 form with native validation and submit interception',
    mode: 'standard-form',
  },
  {
    origin: 'https://portal.acme.dev',
    path: '/signin',
    title: 'Acme Developer Portal',
    subtitle: 'Standard HTML5 form on an independent origin',
    mode: 'standard-form',
  },
  {
    origin: 'https://bank.demo.test',
    path: '/auth',
    title: 'Demo Trust Banking',
    subtitle: 'Multi-account login form with strict origin policy',
    mode: 'standard-form',
  },
  {
    origin: 'https://spa.example.org',
    path: '/ajax-login',
    title: 'SPA Custom AJAX Login',
    subtitle: 'Non-form button click handler demonstrating safe best-effort handling',
    mode: 'ajax-non-form',
  },
];

interface BrowserSimulatorProps {
  engine: AutoVaultSimulatorEngine;
  selectedOrigin: string;
  onSelectOrigin: (origin: string) => void;
  vaultVersion: number;
  onVaultChanged: () => void;
  onTestEvent: (eventId: string) => void;
}

interface ConsentModalState {
  origin: string;
  domain: string;
  username: string;
  password: string;
  initialNotice: string;
}

export const BrowserSimulator: React.FC<BrowserSimulatorProps> = ({
  engine,
  selectedOrigin,
  onSelectOrigin,
  vaultVersion,
  onVaultChanged,
  onTestEvent,
}) => {
  const site = SIMULATED_SITES.find((s) => s.origin === selectedOrigin) || SIMULATED_SITES[0];

  const [username, setUsername] = useState('monoar@example.com');
  const [password, setPassword] = useState('12345678');
  const [loggedInSession, setLoggedInSession] = useState<{
    origin: string;
    username: string;
    submitCount: number;
    method: string;
    timestamp: string;
  } | null>(null);

  const [consentModal, setConsentModal] = useState<ConsentModalState | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState('');
  const [siteNotice, setSiteNotice] = useState('');

  // Submission state machine mirroring content.js: 'idle' | 'pending' | 'bypass'
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);
  const submitStateRef = useRef<'idle' | 'pending' | 'bypass'>('idle');
  const originalSubmitterRef = useRef<HTMLElement | null>(null);
  const submitCounterRef = useRef(0);

  const isAuthorized = engine.isSiteAuthorized(site.origin);

  // Reset website view when switching sites or refreshing
  const resetPageSession = () => {
    setLoggedInSession(null);
    setConsentModal(null);
    setConsentError('');
    setConsentBusy(false);
    setSiteNotice('');
    submitStateRef.current = 'idle';
    originalSubmitterRef.current = null;
  };

  useEffect(() => {
    resetPageSession();
  }, [site.origin]);

  // Attach genuine capture-phase submit listener onto persistent viewport container,
  // faithfully reproducing content.js's document-level preventDefault() + requestSubmit() flow.
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    const handleCaptureSubmit = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (form.closest('#autovault-consent')) return;

      const state = submitStateRef.current;
      if (state === 'bypass') {
        submitStateRef.current = 'idle';
        return;
      }

      if (state === 'pending') {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      // Let HTML5 native validation run if inputs are invalid
      if (!form.checkValidity()) {
        return;
      }

      const formData = new FormData(form);
      const userVal = String(formData.get('username') || '').trim();
      const passVal = String(formData.get('password') || '');
      if (!userVal || !passVal) return;

      if (engine.isSiteAuthorized(site.origin)) {
        if (engine.isUnlocked()) {
          engine.saveLoginForAuthorizedSite(site.origin, userVal, passVal).then((res) => {
            if (res.ok) {
              if (res.saveAction === 'unchanged') onTestEvent('duplicate-unchanged');
              if (res.saveAction === 'update') onTestEvent('password-updated');
              if (res.saveAction === 'insert') {
                onTestEvent('second-username');
              }
              onTestEvent('authorized-no-modal');
              onVaultChanged();
            }
          });
        } else {
          onTestEvent('authorized-no-modal');
        }
        return;
      }

      // Unauthorized website: synchronously pause native submission!
      event.preventDefault();
      event.stopImmediatePropagation();
      submitStateRef.current = 'pending';
      originalSubmitterRef.current = (event.submitter as HTMLElement) || submitBtnRef.current;

      let initialNotice = '';
      if (!engine.isInitialized()) {
        initialNotice =
          'AutoVault is not initialized yet. Create your Master Password in the extension popup, then click Allow & Continue.';
      } else if (!engine.isUnlocked()) {
        initialNotice =
          'AutoVault is currently locked. Unlock your vault in the extension popup, then click Allow & Continue.';
      }

      onTestEvent('first-time-modal');
      setConsentError('');
      setConsentBusy(false);
      setConsentModal({
        origin: site.origin,
        domain: getDisplayDomain(site.origin),
        username: userVal,
        password: passVal,
        initialNotice,
      });
    };

    container.addEventListener('submit', handleCaptureSubmit, true);
    return () => {
      container.removeEventListener('submit', handleCaptureSubmit, true);
    };
  }, [engine, site.origin, vaultVersion, onTestEvent, onVaultChanged]);

  // Native website form submit handler (runs ONLY when submission is allowed or resumed via requestSubmit)
  const handleWebsiteNativeSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    submitCounterRef.current += 1;
    setLoggedInSession({
      origin: site.origin,
      username: username.trim(),
      submitCount: submitCounterRef.current,
      method: 'Native form.requestSubmit()',
      timestamp: new Date().toLocaleTimeString(),
    });
  };

  const handleConsentCancel = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (consentBusy) return;
    setConsentModal(null);
    setConsentError('');
    submitStateRef.current = 'idle';
    originalSubmitterRef.current = null;
    onTestEvent('modal-cancel');
  };

  const handleConsentAllow = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!consentModal || consentBusy) return;

    setConsentBusy(true);
    setConsentError('');

    const res = await engine.authorizeAndSave(
      consentModal.origin,
      consentModal.username,
      consentModal.password
    );

    if (!res.ok) {
      setConsentBusy(false);
      setConsentError(res.error || 'Could not save credentials.');
      if (res.code === 'VAULT_LOCKED') {
        onTestEvent('locked-during-auth');
      }
      return;
    }

    onTestEvent('allow-and-continue');
    if (site.origin !== 'https://example.com') {
      onTestEvent('different-website');
    }
    onVaultChanged();

    // Close modal first, then resume original submission via requestSubmit() once
    setConsentBusy(false);
    setConsentModal(null);

    const form = formRef.current;
    const submitter = originalSubmitterRef.current;
    if (form) {
      submitStateRef.current = 'bypass';
      queueMicrotask(() => {
        try {
          if (submitter && form.contains(submitter) && !(submitter as HTMLButtonElement).disabled) {
            form.requestSubmit(submitter);
          } else {
            form.requestSubmit();
          }
        } catch {
          form.requestSubmit();
        } finally {
          queueMicrotask(() => {
            if (submitStateRef.current === 'bypass') {
              submitStateRef.current = 'idle';
            }
          });
        }
      });
    }
  };

  const handleAjaxClick = async () => {
    if (!username.trim() || !password) {
      setSiteNotice('Enter both username and password.');
      return;
    }

    if (engine.isSiteAuthorized(site.origin) && engine.isUnlocked()) {
      await engine.saveLoginForAuthorizedSite(site.origin, username.trim(), password);
      onVaultChanged();
    }

    submitCounterRef.current += 1;
    setLoggedInSession({
      origin: site.origin,
      username: username.trim(),
      submitCount: submitCounterRef.current,
      method: 'AJAX fetch() click handler',
      timestamp: new Date().toLocaleTimeString(),
    });
  };

  return (
    <div className="bg-[#0F1629] border border-slate-800 rounded-xl overflow-hidden flex flex-col relative shadow-2xl">
      {/* Simulated Chrome Address Bar */}
      <div className="px-4 py-3 bg-[#111827] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[240px]">
          <Globe className="w-4 h-4 text-slate-400 shrink-0" />
          <label htmlFor="sim-site-select" className="sr-only">
            Select simulated website
          </label>
          <select
            id="sim-site-select"
            value={site.origin}
            onChange={(e) => onSelectOrigin(e.target.value)}
            className="flex-1 bg-[#0B1120] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {SIMULATED_SITES.map((s) => (
              <option key={s.origin} value={s.origin}>
                {s.origin}
                {s.path}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              resetPageSession();
              onTestEvent('page-refresh');
            }}
            aria-label="Refresh simulated website"
            title="Refresh page"
            className="w-8 h-8 rounded-lg bg-[#182235] border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="text-xs text-slate-400 flex items-center gap-2 whitespace-nowrap">
          <span>{getDisplayDomain(site.origin)}</span>
          <span aria-hidden="true">·</span>
          <span
            className={isAuthorized ? 'text-emerald-400 font-medium' : 'text-amber-400 font-medium'}
            data-testid="sim-site-auth-status"
          >
            {isAuthorized ? 'Authorized website' : 'Not yet authorized'}
          </span>
        </div>
      </div>

      {/* Quick Test Presets Bar */}
      <div className="px-4 py-2 bg-[#0C1222] border-b border-slate-800/80 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-400 mr-1">Test presets:</span>
        <button
          type="button"
          onClick={() => {
            setUsername('monoar@example.com');
            setPassword('12345678');
            resetPageSession();
          }}
          className="px-2.5 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          Primary account
        </button>
        <button
          type="button"
          onClick={() => {
            setUsername('monoar@example.com');
            setPassword('987654321');
            resetPageSession();
          }}
          className="px-2.5 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          Changed password
        </button>
        <button
          type="button"
          onClick={() => {
            setUsername('admin@example.com');
            setPassword('AdminPass!2026');
            resetPageSession();
          }}
          className="px-2.5 py-1 rounded-md bg-[#182235] border border-slate-700/80 text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          Second account
        </button>
      </div>

      {/* Simulated Webpage Viewport */}
      <div
        ref={viewportRef}
        className="p-6 sm:p-8 min-h-[450px] flex items-center justify-center bg-[#0A0F1D] relative"
      >
        {!loggedInSession ? (
          <div className="w-full max-w-sm bg-[#111827] border border-slate-800 rounded-xl p-6 space-y-5">
            <div className="space-y-1">
              <div className="text-xs font-mono text-blue-400">{getDisplayDomain(site.origin)}</div>
              <h3 className="text-lg font-semibold text-slate-100">{site.title}</h3>
              <p className="text-xs text-slate-400">{site.subtitle}</p>
            </div>

            {site.mode === 'standard-form' ? (
              <form ref={formRef} onSubmit={handleWebsiteNativeSubmit} className="space-y-3.5" data-testid="sim-login-form">
                <div className="space-y-1.5">
                  <label htmlFor="sim-username" className="block text-xs font-medium text-slate-300">
                    Username or Email
                  </label>
                  <input
                    id="sim-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="sim-password" className="block text-xs font-medium text-slate-300">
                    Password
                  </label>
                  <input
                    id="sim-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <button
                  ref={submitBtnRef}
                  type="submit"
                  className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Log In</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            ) : (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="sim-ajax-username" className="block text-xs font-medium text-slate-300">
                    Username or Email
                  </label>
                  <input
                    id="sim-ajax-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="sim-ajax-password" className="block text-xs font-medium text-slate-300">
                    Password
                  </label>
                  <input
                    id="sim-ajax-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                {siteNotice && <p className="text-xs text-red-300">{siteNotice}</p>}
                <button
                  type="button"
                  onClick={handleAjaxClick}
                  className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors cursor-pointer"
                >
                  Sign In (AJAX Handler)
                </button>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Non-form JS login handlers execute directly without blocking. AutoVault captures credentials on authorized websites automatically.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div
            className="w-full max-w-md bg-[#111827] border border-emerald-800/70 rounded-xl p-6 space-y-4"
            data-testid="sim-logged-in-state"
          >
            <div className="space-y-1">
              <div className="text-xs font-medium text-emerald-400">Website login succeeded</div>
              <h3 className="text-lg font-semibold text-slate-100">
                Signed in to {getDisplayDomain(loggedInSession.origin)}
              </h3>
              <p className="text-xs text-slate-400">
                The website received the form submission and completed authentication.
              </p>
            </div>

            <dl className="bg-[#0B1120] border border-slate-800 rounded-lg p-3 space-y-2 text-xs">
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Account</dt>
                <dd className="font-mono text-slate-100">{loggedInSession.username}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Dispatch mechanism</dt>
                <dd className="font-mono text-slate-200">{loggedInSession.method}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Submission count</dt>
                <dd className="font-mono text-slate-200 tabular-nums">{loggedInSession.submitCount}</dd>
              </div>
            </dl>

            <button
              type="button"
              onClick={resetPageSession}
              className="w-full py-2 px-4 rounded-lg bg-[#182235] border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-100 cursor-pointer"
            >
              Sign Out & Return to Login Form
            </button>
          </div>
        )}

        {/* #autovault-consent Authorization Modal */}
        {consentModal && (
          <div
            id="autovault-consent"
            role="dialog"
            aria-modal="true"
            aria-labelledby="autovault-consent-title"
            className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 z-40"
          >
            <div className="w-full max-w-md bg-[#0F172A] border border-slate-700 rounded-xl p-6 space-y-4 shadow-2xl">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#1E293B] border border-slate-700 flex items-center justify-center text-blue-400">
                  <Shield className="w-4 h-4" />
                </div>
                <span className="text-xs font-semibold text-slate-400">AutoVault</span>
              </div>

              <div className="space-y-1.5">
                <h3 id="autovault-consent-title" className="text-lg font-semibold text-slate-100">
                  Authorize this website
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  AutoVault wants your permission to save login credentials for this website.
                </p>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-lg p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-400">Website</span>
                  <span className="font-mono font-medium text-slate-100" data-testid="consent-website">
                    {consentModal.domain}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-400">Username</span>
                  <span className="font-mono font-medium text-slate-100" data-testid="consent-username">
                    {consentModal.username}
                  </span>
                </div>
              </div>

              {(consentError || consentModal.initialNotice) && (
                <div
                  role="alert"
                  className="bg-red-950/60 border border-red-800 text-red-200 text-xs rounded-lg p-3 leading-relaxed"
                >
                  {consentError || consentModal.initialNotice}
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={consentBusy}
                  onClick={handleConsentCancel}
                  className="px-4 py-2 rounded-lg bg-[#1E293B] border border-slate-700 hover:bg-slate-800 disabled:opacity-60 text-sm font-semibold text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={consentBusy}
                  onClick={handleConsentAllow}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-semibold text-white cursor-pointer"
                >
                  {consentBusy ? 'Saving...' : 'Allow & Continue'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
