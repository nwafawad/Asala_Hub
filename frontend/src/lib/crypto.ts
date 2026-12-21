/**
 * At-Rest AES-GCM Encryption Utility (NFR-11, BR-7)
 * Uses Web Crypto API with PBKDF2 (310,000 iterations) to derive an AES-256-GCM key from user credentials.
 * The derived CryptoKey lives in memory and is zeroed upon logout. lib/tabSession.ts lets the
 * same browser tab reopen it after a reload without keeping it readable at rest.
 */

let activeInMemoryKey: CryptoKey | null = null;

export function setInMemoryKey(key: CryptoKey | null): void {
  activeInMemoryKey = key;
}

export function getInMemoryKey(): CryptoKey | null {
  return activeInMemoryKey;
}

export function zeroKey(): void {
  activeInMemoryKey = null;
}

const SALT_STRING = 'AsalaHub_Salt_v2_2026_Intranet_Sec';

/**
 * Derives the 256-bit PBKDF2 (SHA-256, 310,000 iterations) key material for a password.
 * If userEmail is provided it is mixed into the salt to produce per-user unique key material (Security #1).
 * Callers must zero the returned bytes once they have imported or sealed them.
 */
export async function deriveKeyMaterial(
  password: string,
  customSalt?: string,
  userEmail?: string
): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder();
  const passwordBytes = enc.encode(password);
  // Build per-user salt: base string + optional user-scoped discriminator
  const saltBase = customSalt || SALT_STRING;
  const saltString = userEmail
    ? `${saltBase}:${userEmail.toLowerCase().trim()}`
    : saltBase;
  const saltBytes = enc.encode(saltString);

  const baseKey = await crypto.subtle.importKey(
    'raw',
    passwordBytes,
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 310000,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

/** Imports raw AES-256 key material as a non-extractable AES-GCM key. */
export function importAesKey(material: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Derives an AES-GCM 256-bit CryptoKey from a password. Same key as importing deriveKeyMaterial().
 */
export async function deriveKeyFromPassword(
  password: string,
  customSalt?: string,
  userEmail?: string
): Promise<CryptoKey> {
  const material = await deriveKeyMaterial(password, customSalt, userEmail);
  try {
    return await importAesKey(material);
  } finally {
    material.fill(0);
  }
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encrypts a UTF-8 string into an AES-GCM ciphertext payload format: "enc:<iv_b64>:<ciphertext_b64>"
 */
export async function encryptText(plaintext: string, key?: CryptoKey | null): Promise<string> {
  const targetKey = key || activeInMemoryKey;
  if (!targetKey) {
    // If no key active (e.g. unauthenticated or pre-login), return plaintext with fallback prefix or as-is
    return plaintext;
  }

  try {
    const enc = new TextEncoder();
    const encodedText = enc.encode(plaintext);
    const iv = crypto.getRandomValues(new Uint8Array(12));

    const encryptedBuffer = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      targetKey,
      encodedText
    );

    const ivB64 = uint8ToBase64(iv);
    const cipherB64 = uint8ToBase64(new Uint8Array(encryptedBuffer));

    return `enc:${ivB64}:${cipherB64}`;
  } catch (err) {
    console.error('Encryption failed:', err);
    return plaintext;
  }
}

/**
 * Decrypts an encrypted payload formatted as "enc:<iv_b64>:<ciphertext_b64>".
 * If text is not encrypted or decryption fails, safely returns the input text.
 */
export async function decryptText(encryptedPayload: string, key?: CryptoKey | null): Promise<string> {
  if (!encryptedPayload || !encryptedPayload.startsWith('enc:')) {
    return encryptedPayload;
  }

  const targetKey = key || activeInMemoryKey;
  if (!targetKey) {
    return '[ENCRYPTED DATA - PLEASE SIGN IN TO DECRYPT]';
  }

  try {
    return await openCiphertext(encryptedPayload, targetKey);
  } catch (err) {
    console.warn('Decryption failed (key mismatch or corrupt data):', err);
    return '[DECRYPTION FAILED - SECURE DATA LOCKED]';
  }
}

// Recovery needs authenticated plaintext, never the display fallback from decryptText.
export async function openCiphertext(value: string, key: CryptoKey) {
  const parts = value.split(':');
  if (parts.length !== 3 || parts[0] !== 'enc') throw new Error('Invalid ciphertext');
  const algorithm = { name: 'AES-GCM', iv: base64ToUint8Array(parts[1]) };
  const ciphertext = base64ToUint8Array(parts[2]);
  const decrypt = () => crypto.subtle.decrypt(algorithm, key, ciphertext);
  // A transient failure is not evidence that the password changed.
  let bytes: ArrayBuffer;
  try { bytes = await decrypt(); }
  catch { bytes = await decrypt(); }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export async function sealChecked(plain: string, key: CryptoKey) {
  const sealed = await encryptText(plain, key);
  if (sealed === plain || !sealed.startsWith('enc:') || await openCiphertext(sealed, key) !== plain)
    throw new Error('Encryption unavailable');
  return sealed;
}
