import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  PBKDF2_ITERATIONS,
  createVerificationPayload,
  decryptJson,
  deriveMasterKey,
  encryptJson,
  evaluatePasswordStrength,
  generateSalt,
  verifyMasterKey,
} from '../extension/lib/crypto.js';

import {
  authorizeWebsiteList,
  computeVaultStats,
  filterAndSortCredentials,
  isOriginAuthorized,
  normalizeOrigin,
  normalizeUsername,
  planCredentialUpsert,
  revokeWebsiteFromList,
} from '../extension/lib/vault-rules.js';

test('PBKDF2 uses at least 310,000 iterations and verifies master password without plaintext storage', async () => {
  assert.ok(PBKDF2_ITERATIONS >= 310000);

  const salt = generateSalt();
  const key = await deriveMasterKey('CorrectHorse!2026', salt, PBKDF2_ITERATIONS);
  const verification = await createVerificationPayload(key);

  assert.equal(await verifyMasterKey(key, verification), true);

  const wrongKey = await deriveMasterKey('WrongPassword!2026', salt, PBKDF2_ITERATIONS);
  assert.equal(await verifyMasterKey(wrongKey, verification), false);
});

test('AES-GCM produces distinct IVs and ciphertexts for identical plaintext', async () => {
  const salt = generateSalt();
  const key = await deriveMasterKey('StrongVaultKey#99', salt, 310000);

  const enc1 = await encryptJson(key, { username: 'monoar@example.com', password: 'secret' });
  const enc2 = await encryptJson(key, { username: 'monoar@example.com', password: 'secret' });

  assert.notEqual(enc1.iv, enc2.iv);
  assert.notEqual(enc1.ciphertext, enc2.ciphertext);

  const dec1 = await decryptJson(key, enc1);
  const dec2 = await decryptJson(key, enc2);
  assert.deepEqual(dec1, { username: 'monoar@example.com', password: 'secret' });
  assert.deepEqual(dec2, { username: 'monoar@example.com', password: 'secret' });
});

test('Password strength validator rejects weak passwords and accepts strong ones', () => {
  assert.equal(evaluatePasswordStrength('12345').isAcceptable, false);
  assert.equal(evaluatePasswordStrength('password').isAcceptable, false);
  assert.equal(evaluatePasswordStrength('AutoVault!2026').isAcceptable, true);
});

test('Origin normalization enforces strict http/https scheme and host boundary', () => {
  assert.equal(normalizeOrigin('https://Example.COM/login?next=/home'), 'https://example.com');
  assert.equal(normalizeOrigin('https://app.example.com:8443/auth'), 'https://app.example.com:8443');
  assert.equal(normalizeOrigin('javascript:alert(1)'), null);
  assert.equal(normalizeOrigin('chrome://extensions'), null);
});

test('Duplicate prevention rules handle all 4 credential cases accurately', () => {
  const existing = [
    {
      id: 'rec-1',
      website: 'https://example.com',
      username: 'monoar@example.com',
      password: 'password-one',
      createdAt: 1000,
      updatedAt: 1000,
      lastUsedAt: 1000,
    },
  ];

  // Case 1: Same website + same trimmed username + same password -> unchanged
  const case1 = planCredentialUpsert(
    existing,
    { website: 'https://example.com/login', username: '  monoar@example.com ', password: 'password-one' },
    2000
  );
  assert.equal(case1.action, 'unchanged');
  assert.equal(case1.existingId, 'rec-1');

  // Case 2: Same website + same username + different password -> update preserving id
  const case2 = planCredentialUpsert(
    existing,
    { website: 'https://example.com', username: 'monoar@example.com', password: 'password-two' },
    3000
  );
  assert.equal(case2.action, 'update');
  assert.equal(case2.existingId, 'rec-1');
  assert.equal(case2.createdAt, 1000);
  assert.equal(case2.updatedAt, 3000);

  // Case 3: Same website + different username -> insert new record
  const case3 = planCredentialUpsert(
    existing,
    { website: 'https://example.com', username: 'admin@example.com', password: 'password-one' },
    4000
  );
  assert.equal(case3.action, 'insert');

  // Case 4: Different website + same username -> insert new record
  const case4 = planCredentialUpsert(
    existing,
    { website: 'https://portal.acme.dev', username: 'monoar@example.com', password: 'password-one' },
    5000
  );
  assert.equal(case4.action, 'insert');
});

test('Website authorization policy matches exact origin and revokes cleanly', () => {
  const { list, added } = authorizeWebsiteList([], 'https://example.com/login', 1000);
  assert.equal(added, true);
  assert.equal(isOriginAuthorized(list, 'https://example.com/dashboard'), true);
  assert.equal(isOriginAuthorized(list, 'https://evil-example.com'), false);
  assert.equal(isOriginAuthorized(list, 'https://sub.example.com'), false);

  const revoked = revokeWebsiteFromList(list, 'https://example.com');
  assert.equal(isOriginAuthorized(revoked, 'https://example.com'), false);
});

test('Filter, sort, and vault stats behave deterministically', () => {
  const items = [
    { id: '1', website: 'https://zeta.org', username: 'b@zeta.org', updatedAt: 1000 },
    { id: '2', website: 'https://alpha.org', username: 'a@alpha.org', updatedAt: Date.now() },
  ];
  const alpha = filterAndSortCredentials(items, { sortBy: 'alpha' });
  assert.equal(alpha[0].id, '2');

  const searched = filterAndSortCredentials(items, { search: 'zeta' });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].id, '1');

  const stats = computeVaultStats(items, [{ website: 'https://alpha.org' }], Date.now());
  assert.equal(stats.totalAccounts, 2);
  assert.equal(stats.totalAuthorizedWebsites, 1);
  assert.equal(stats.recentlyUpdated, 1);
  assert.equal(normalizeUsername('  user@test.com  '), 'user@test.com');
});

test('Chrome Extension manifest, icons, and scripts are valid and complete', () => {
  const extDir = path.resolve(process.cwd(), 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'AutoVault');
  assert.ok(manifest.background?.service_worker);
  assert.ok(manifest.action?.default_popup);
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1);

  for (const iconPath of Object.values(manifest.icons)) {
    const full = path.join(extDir, String(iconPath));
    assert.ok(fs.existsSync(full), `Missing icon: ${iconPath}`);
    const bytes = fs.readFileSync(full);
    assert.equal(bytes[0], 0x89);
    assert.equal(bytes[1], 0x50); // 'P'
  }

  // Verify content.js parses cleanly with zero syntax errors
  const contentSource = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');
  assert.ok(contentSource.includes("autovault-consent"));
  assert.ok(contentSource.includes('requestSubmit'));
  new vm.Script(contentSource);
});
