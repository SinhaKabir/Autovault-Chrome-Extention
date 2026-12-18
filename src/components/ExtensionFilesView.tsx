import React, { useState } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import { EXTENSION_FILES } from '../engine/extensionCatalog';

export const ExtensionFilesView: React.FC = () => {
  const [selectedPath, setSelectedPath] = useState(EXTENSION_FILES[0].path);
  const [copied, setCopied] = useState(false);

  const selectedFile = EXTENSION_FILES.find((f) => f.path === selectedPath) || EXTENSION_FILES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selectedFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#0F1629] border border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">Load AutoVault in Google Chrome</h2>
          <p className="text-xs text-slate-400 leading-relaxed max-w-2xl">
            Download the ready-to-load Manifest V3 extension archive, extract it, open{' '}
            <code className="text-slate-200">chrome://extensions</code>, enable Developer Mode, and click Load unpacked.
          </p>
        </div>
        <a
          href="/autovault-extension.zip"
          download="autovault-extension.zip"
          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          <span>Download Extension ZIP</span>
        </a>
      </div>

      <div className="bg-[#0F1629] border border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12">
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#111827] divide-y divide-slate-800/70">
          {EXTENSION_FILES.map((file) => {
            const active = file.path === selectedFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-4 py-3 flex items-start gap-2.5 transition-colors cursor-pointer ${
                  active ? 'bg-[#182235] text-white' : 'text-slate-300 hover:bg-[#151E30]'
                }`}
              >
                <FileCode2 className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-mono font-medium truncate">{file.path}</div>
                  <div className="text-[11px] text-slate-400 truncate">{file.role}</div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-8 flex flex-col min-w-0">
          <div className="px-4 py-3 bg-[#111827] border-b border-slate-800 flex items-center justify-between gap-2">
            <span className="text-xs font-mono text-slate-200 truncate">{selectedFile.path}</span>
            <button
              type="button"
              onClick={handleCopy}
              className="px-2.5 py-1 rounded-md bg-[#182235] border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="p-4 text-xs font-mono text-slate-300 overflow-auto max-h-[520px] bg-[#090E1A] leading-relaxed">
            {selectedFile.content}
          </pre>
        </div>
      </div>
    </div>
  );
};
