import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { AutoVaultSimulatorEngine } from './engine/vaultEngine';
import { BrowserSimulator } from './components/BrowserSimulator';
import { ExtensionPopup } from './components/ExtensionPopup';
import { TestMatrixView } from './components/TestMatrixView';
import { ExtensionFilesView } from './components/ExtensionFilesView';

type StudioTab = 'simulator' | 'matrix' | 'files';

export default function App() {
  const engine = useMemo(() => new AutoVaultSimulatorEngine(), []);
  const [activeView, setActiveView] = useState<StudioTab>('simulator');
  const [selectedOrigin, setSelectedOrigin] = useState('https://example.com');
  const [vaultVersion, setVaultVersion] = useState(0);
  const [verifiedEvents, setVerifiedEvents] = useState<Set<string>>(() => new Set());

  const bumpVault = useCallback(() => {
    setVaultVersion((v) => v + 1);
  }, []);

  const recordTestEvent = useCallback((eventId: string) => {
    setVerifiedEvents((prev) => {
      if (prev.has(eventId)) return prev;
      const next = new Set(prev);
      next.add(eventId);
      return next;
    });
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1' && !engine.isInitialized()) {
      engine.setupMasterPassword('AutoVault!2026', 'AutoVault!2026').then((res) => {
        if (res.ok) bumpVault();
      });
    }
  }, [engine, bumpVault]);

  const handleOpenWebsite = useCallback((origin: string) => {
    setSelectedOrigin(origin);
    setActiveView('simulator');
  }, []);

  return (
    <div className="min-h-screen bg-[#090E1A] text-slate-100 flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-slate-800/90 bg-[#0D1322]">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-8 gap-y-3">
          <a
            href="#simulator"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('simulator');
            }}
            className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0 order-1"
          >
            AutoVault
          </a>

          <nav
            className="w-full md:w-auto flex items-center justify-between md:justify-center gap-4 sm:gap-7 text-sm font-medium text-slate-400 order-3 md:order-2 border-t border-slate-800/80 pt-2.5 md:border-t-0 md:pt-0"
            aria-label="Primary navigation"
          >
            <button
              type="button"
              onClick={() => setActiveView('simulator')}
              className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'simulator' ? 'text-slate-100 underline underline-offset-8 decoration-blue-500' : 'hover:text-slate-200'
              }`}
            >
              Live Simulator
            </button>
            <button
              type="button"
              onClick={() => setActiveView('matrix')}
              className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'matrix' ? 'text-slate-100 underline underline-offset-8 decoration-blue-500' : 'hover:text-slate-200'
              }`}
            >
              Test Matrix
            </button>
            <button
              type="button"
              onClick={() => setActiveView('files')}
              className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'files' ? 'text-slate-100 underline underline-offset-8 decoration-blue-500' : 'hover:text-slate-200'
              }`}
            >
              Extension Files
            </button>
          </nav>

          <a
            href="/autovault-extension.zip"
            download="autovault-extension.zip"
            className="px-3.5 sm:px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 order-2 md:order-3"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download ZIP</span>
          </a>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/70 pb-5">
          <div className="space-y-1.5 max-w-2xl">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-100 [text-wrap:balance]">
              Local-First Chrome Extension Password Manager
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              Test the Manifest V3 authorization modal, native form resumption, AES-256-GCM encryption, and duplicate-prevention rules side by side, or download the extension archive to load unpacked in Chrome.
            </p>
          </div>
          <div className="text-xs text-slate-400 flex items-center gap-2 whitespace-nowrap shrink-0">
            <span>Manifest V3</span>
            <span aria-hidden="true">·</span>
            <span>AES-256-GCM</span>
            <span aria-hidden="true">·</span>
            <span>PBKDF2 310,000 iter</span>
          </div>
        </div>

        {activeView === 'simulator' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 xl:col-span-8 min-w-0">
              <BrowserSimulator
                engine={engine}
                selectedOrigin={selectedOrigin}
                onSelectOrigin={setSelectedOrigin}
                vaultVersion={vaultVersion}
                onVaultChanged={bumpVault}
                onTestEvent={recordTestEvent}
              />
            </div>

            <div className="lg:col-span-5 xl:col-span-4 flex justify-center lg:justify-end">
              <ExtensionPopup
                engine={engine}
                vaultVersion={vaultVersion}
                onVaultChanged={bumpVault}
                onOpenWebsite={handleOpenWebsite}
                onTestEvent={recordTestEvent}
              />
            </div>
          </div>
        )}

        {activeView === 'matrix' && (
          <TestMatrixView engine={engine} verifiedEvents={verifiedEvents} />
        )}

        {activeView === 'files' && <ExtensionFilesView />}
      </main>
    </div>
  );
}
