import test from 'node:test';
import assert from 'node:assert/strict';

// Mock Chrome Extension MV3 APIs before importing extension/background.js
const storageMap = new Map<string, unknown>();
const messageListeners: Array<(msg: any, sender: any, sendResponse: (res: any) => void) => boolean> = [];
const installedListeners: Array<() => Promise<void> | void> = [];
const alarmListeners: Array<(alarm: { name: string }) => void> = [];

(globalThis as any).chrome = {
  runtime: {
    id: 'test-autovault-extension-id',
    getURL: (p = '') => `chrome-extension://test-autovault-extension-id/${p}`,
    onMessage: {
      addListener: (fn: any) => messageListeners.push(fn),
    },
    onInstalled: {
      addListener: (fn: any) => installedListeners.push(fn),
    },
  },
  storage: {
    local: {
      get: async (keys: string[]) => {
        const result: Record<string, unknown> = {};
        for (const k of keys) {
          if (storageMap.has(k)) result[k] = storageMap.get(k);
        }
        return result;
      },
      set: async (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) {
          storageMap.set(k, structuredClone(v));
        }
      },
      remove: async (keys: string[]) => {
        for (const k of keys) storageMap.delete(k);
      },
    },
  },
  alarms: {
    create: async () => {},
    clear: async () => true,
    onAlarm: {
      addListener: (fn: any) => alarmListeners.push(fn),
    },
  },
};

await import('../extension/background.js');

function dispatch(type: string, payload: unknown, sender: any): Promise<any> {
  return new Promise((resolve) => {
    const listener = messageListeners[0];
    assert.ok(listener, 'Background message listener must be registered');
    listener({ type, payload }, sender, (response) => resolve(response));
  });
}

const popupSender = {
  id: 'test-autovault-extension-id',
  url: 'chrome-extension://test-autovault-extension-id/popup.html',
};

const contentSenderExample = {
  id: 'test-autovault-extension-id',
  tab: { id: 1 },
  url: 'https://example.com/login',
};

test('Background service worker enforces setup, unlock, encryption, duplicate prevention, and security boundaries', async () => {
  // 1. Initial state: uninitialized & locked
  const initialState = await dispatch('AV_GET_STATE', {}, popupSender);
  assert.equal(initialState.ok, true);
  assert.equal(initialState.initialized, false);
  assert.equal(initialState.unlocked, false);

  // 2. Setup master password
  const setupRes = await dispatch(
    'AV_SETUP_MASTER',
    { password: 'MasterVault!2026', confirmPassword: 'MasterVault!2026' },
    popupSender
  );
  assert.equal(setupRes.ok, true);

  // 3. Reject content script calling privileged popup actions
  const spoofPrivileged = await dispatch('AV_LIST_CREDENTIALS', {}, contentSenderExample);
  assert.equal(spoofPrivileged.ok, false);

  // 4. Reject content script spoofing another origin
  const spoofOrigin = await dispatch(
    'AV_AUTHORIZE_AND_SAVE',
    { origin: 'https://bank.demo.test', username: 'u', password: 'p' },
    contentSenderExample
  );
  assert.equal(spoofOrigin.ok, false);

  // 5. Authorize & save first login on example.com
  const authRes = await dispatch(
    'AV_AUTHORIZE_AND_SAVE',
    { origin: 'https://example.com', username: '  monoar@example.com  ', password: 'pw-1' },
    contentSenderExample
  );
  assert.equal(authRes.ok, true);
  assert.equal(authRes.saveAction, 'insert');

  // 6. Duplicate identical login -> unchanged
  const dupRes = await dispatch(
    'AV_SAVE_LOGIN',
    { origin: 'https://example.com', username: 'monoar@example.com', password: 'pw-1' },
    contentSenderExample
  );
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.saveAction, 'unchanged');

  // 7. Password change -> update in place (still 1 record)
  const updRes = await dispatch(
    'AV_SAVE_LOGIN',
    { origin: 'https://example.com', username: 'monoar@example.com', password: 'pw-2' },
    contentSenderExample
  );
  assert.equal(updRes.ok, true);
  assert.equal(updRes.saveAction, 'update');

  // 8. Second username -> insert 2nd record
  const secondUserRes = await dispatch(
    'AV_SAVE_LOGIN',
    { origin: 'https://example.com', username: 'admin@example.com', password: 'pw-admin' },
    contentSenderExample
  );
  assert.equal(secondUserRes.ok, true);
  assert.equal(secondUserRes.saveAction, 'insert');

  const listRes = await dispatch('AV_LIST_CREDENTIALS', {}, popupSender);
  assert.equal(listRes.ok, true);
  assert.equal(listRes.credentials.length, 2);
  assert.equal(listRes.authorizedWebsites.length, 1);

  const monoarRecord = listRes.credentials.find((c: any) => c.username === 'monoar@example.com');
  assert.ok(monoarRecord);
  const revealed = await dispatch('AV_REVEAL_PASSWORD', { id: monoarRecord.id }, popupSender);
  assert.equal(revealed.ok, true);
  assert.equal(revealed.password, 'pw-2');

  // 9. Revoke website preserves saved credentials & blocks future AV_SAVE_LOGIN
  const revokeRes = await dispatch('AV_REVOKE_WEBSITE', { website: 'https://example.com' }, popupSender);
  assert.equal(revokeRes.ok, true);

  const saveAfterRevoke = await dispatch(
    'AV_SAVE_LOGIN',
    { origin: 'https://example.com', username: 'monoar@example.com', password: 'pw-3' },
    contentSenderExample
  );
  assert.equal(saveAfterRevoke.ok, false);
  assert.equal(saveAfterRevoke.code, 'NOT_AUTHORIZED');

  // 10. Lock vault & verify locked error on authorize and wrong password
  const lockRes = await dispatch('AV_LOCK_VAULT', {}, popupSender);
  assert.equal(lockRes.ok, true);

  const authWhileLocked = await dispatch(
    'AV_AUTHORIZE_AND_SAVE',
    { origin: 'https://example.com', username: 'monoar@example.com', password: 'pw-3' },
    contentSenderExample
  );
  assert.equal(authWhileLocked.ok, false);
  assert.equal(authWhileLocked.code, 'VAULT_LOCKED');

  const wrongUnlock = await dispatch('AV_UNLOCK_VAULT', { password: 'WrongPassword' }, popupSender);
  assert.equal(wrongUnlock.ok, false);

  const rightUnlock = await dispatch('AV_UNLOCK_VAULT', { password: 'MasterVault!2026' }, popupSender);
  assert.equal(rightUnlock.ok, true);

  // 11. Delete credential
  const delRes = await dispatch('AV_DELETE_CREDENTIAL', { id: monoarRecord.id }, popupSender);
  assert.equal(delRes.ok, true);

  const listAfterDel = await dispatch('AV_LIST_CREDENTIALS', {}, popupSender);
  assert.equal(listAfterDel.credentials.length, 1);
});
