import React from 'react';
import { Check, Circle } from 'lucide-react';
import { AutoVaultSimulatorEngine } from '../engine/vaultEngine';

export interface TestCaseSpec {
  id: string;
  scenario: string;
  expected: string;
}

export const TEST_SCENARIOS: TestCaseSpec[] = [
  { id: 'first-time-modal', scenario: 'First-time website login', expected: 'Authorization modal appears before submission' },
  { id: 'modal-cancel', scenario: 'Click Cancel', expected: 'Modal closes; login is not submitted' },
  { id: 'allow-and-continue', scenario: 'Click Allow & Continue', expected: 'Credential saves, modal closes, and login continues' },
  { id: 'authorized-no-modal', scenario: 'Login to authorized website', expected: 'No authorization modal appears' },
  { id: 'duplicate-unchanged', scenario: 'Submit identical credentials', expected: 'No duplicate record created' },
  { id: 'password-updated', scenario: 'Change password', expected: 'Existing record updates in place' },
  { id: 'second-username', scenario: 'Use different username', expected: 'Separate account record is created' },
  { id: 'different-website', scenario: 'Use same username on another website', expected: 'Separate account record is created' },
  { id: 'lock-vault', scenario: 'Lock the vault', expected: 'Credentials cannot be decrypted' },
  { id: 'wrong-master-password', scenario: 'Incorrect Master Password', expected: 'Vault remains locked with error' },
  { id: 'locked-during-auth', scenario: 'Vault locked during authorization', expected: 'Error shown; site not silently authorized' },
  { id: 'revoke-website', scenario: 'Revoke website authorization', expected: 'Future automatic saving stops' },
  { id: 'delete-credential', scenario: 'Delete a credential', expected: 'Correct record is deleted' },
  { id: 'page-refresh', scenario: 'Refresh the website', expected: 'Extension interception remains functional' },
  { id: 'sw-restart', scenario: 'Background service worker restarts', expected: 'Encrypted records remain intact; key requires unlock' },
];

interface TestMatrixViewProps {
  engine: AutoVaultSimulatorEngine;
  verifiedEvents: Set<string>;
}

export const TestMatrixView: React.FC<TestMatrixViewProps> = ({ engine, verifiedEvents }) => {
  const rawRecords = engine.getRawEncryptedRecords();

  return (
    <div className="space-y-6">
      <div className="bg-[#0F1629] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Interactive Verification Matrix</h2>
            <p className="text-xs text-slate-400">
              Scenarios mark as verified automatically as you exercise them in the Live Simulator and Extension Popup.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-300 tabular-nums">
            {verifiedEvents.size} / {TEST_SCENARIOS.length} exercised
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-[#111827] text-slate-400">
                <th className="py-2.5 px-4 font-medium">Scenario</th>
                <th className="py-2.5 px-4 font-medium">Expected Behavior</th>
                <th className="py-2.5 px-4 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {TEST_SCENARIOS.map((item) => {
                const done = verifiedEvents.has(item.id);
                return (
                  <tr key={item.id} className="hover:bg-[#131C31] transition-colors">
                    <td className="py-2.5 px-4 font-medium text-slate-200">{item.scenario}</td>
                    <td className="py-2.5 px-4 text-slate-400">{item.expected}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {done ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                          <Check className="w-3.5 h-3.5" />
                          <span>Verified</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-slate-500">
                          <Circle className="w-3 h-3" />
                          <span>Ready</span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Encrypted Storage Inspector */}
      <div className="bg-[#0F1629] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Encrypted Storage Payload Inspector</h2>
            <p className="text-xs text-slate-400">
              Live view of persisted AES-256-GCM records showing random 12-byte IVs and encrypted ciphertexts (no plaintext usernames or passwords stored).
            </p>
          </div>
          <span className="text-xs font-mono text-slate-300 tabular-nums">
            {rawRecords.length} record{rawRecords.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="p-4">
          {rawRecords.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">
              No encrypted credential records persisted yet. Complete a login in the Live Simulator to inspect AES-GCM ciphertexts.
            </p>
          ) : (
            <pre className="bg-[#090E1A] border border-slate-800 rounded-lg p-4 text-xs font-mono text-slate-300 overflow-x-auto max-h-72">
              {JSON.stringify(rawRecords, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
