/**
 * AutoVault Web Crypto Module
 * PBKDF2-HMAC-SHA256 (>= 310,000 iterations) + AES-256-GCM with 12-byte random IVs.
 */

export const PBKDF2_ITERATIONS = 310000;
export const SALT_BYTE_LENGTH = 16;
export const IV_BYTE_LENGTH = 12;
export const VERIFICATION_SENTINEL = 'AUTOVAULT_MASTER_KEY_VERIFIED_V1';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Resolve Web Crypto implementation in both browser/service-worker and Node.js test environments.
 */
function getSubtleCrypto() {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API is unavailable in this environment.');
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateRandomBytes(length) {
  const cryptoApi = getSubtleCrypto();
  const bytes = new Uint8Array(length);
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

export function generateSalt() {
  return bytesToBase64(generateRandomBytes(SALT_BYTE_LENGTH));
}

export function generateRecordId() {
  const cryptoApi = getSubtleCrypto();
  if (typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  const bytes = generateRandomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Evaluate master password strength for setup validation.
 * Requires at least 8 characters and 3 of 4 character classes (or 12+ characters with 2 classes).
 */
export function evaluatePasswordStrength(password) {
  const value = typeof password === 'string' ? password : '';
  const checks = {
    minLength: value.length >= 10,
    hasLower: /[a-z]/.test(value),
    hasUpper: /[A-Z]/.test(value),
    hasDigit: /\d/.test(value),
    hasSymbol: /[^A-Za-z0-9]/.test(value),
  };

  const classCount = [checks.hasLower, checks.hasUpper, checks.hasDigit, checks.hasSymbol].filter(Boolean).length;
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (classCount >= 2) score += 1;
  if (classCount >= 3) score += 1;
  if (value.length >= 14 && classCount === 4) score += 1;

  const isAcceptable = value.length >= 8 && ((classCount >= 3) || (value.length >= 12 && classCount >= 2));

  let label = 'Too weak';
  if (score >= 5) label = 'Very strong';
  else if (score >= 4) label = 'Strong';
  else if (score >= 3 && isAcceptable) label = 'Good';
  else if (score >= 2) label = 'Fair';

  return {
    score,
    label,
    isAcceptable,
    checks,
  };
}

/**
 * Derive a non-extractable AES-256-GCM key using PBKDF2-HMAC-SHA256.
 */
export async function deriveMasterKey(masterPassword, saltBase64, iterations = PBKDF2_ITERATIONS) {
  if (typeof masterPassword !== 'string' || masterPassword.length === 0) {
    throw new Error('Master password is required.');
  }
  const cryptoApi = getSubtleCrypto();
  const saltBytes = base64ToBytes(saltBase64);

  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    textEncoder.encode(masterPassword),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypt arbitrary JSON-serializable payload with AES-256-GCM and a fresh 12-byte IV.
 */
export async function encryptJson(key, payload) {
  const cryptoApi = getSubtleCrypto();
  const iv = generateRandomBytes(IV_BYTE_LENGTH);
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
  };
}

/**
 * Decrypt an { iv, ciphertext } payload back into JSON.
 */
export async function decryptJson(key, encryptedData) {
  if (!encryptedData || typeof encryptedData.iv !== 'string' || typeof encryptedData.ciphertext !== 'string') {
    throw new Error('Invalid encrypted payload.');
  }
  const cryptoApi = getSubtleCrypto();
  const iv = base64ToBytes(encryptedData.iv);
  const ciphertext = base64ToBytes(encryptedData.ciphertext);

  const decryptedBuffer = await cryptoApi.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return JSON.parse(textDecoder.decode(decryptedBuffer));
}

/**
 * Create verification ciphertext used to validate Master Password on unlock without storing plaintext.
 */
export async function createVerificationPayload(key) {
  return encryptJson(key, { sentinel: VERIFICATION_SENTINEL });
}

/**
 * Verify derived key against stored verification payload.
 */
export async function verifyMasterKey(key, verificationPayload) {
  try {
    const decoded = await decryptJson(key, verificationPayload);
    return Boolean(decoded && decoded.sentinel === VERIFICATION_SENTINEL);
  } catch {
    return false;
  }
}
