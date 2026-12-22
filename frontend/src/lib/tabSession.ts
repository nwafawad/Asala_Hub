import { base64ToUint8Array, decryptText, sealChecked, importAesKey, uint8ToBase64 } from './crypto';

/**
 * Lets a reload in the same tab reopen the password-derived key (P-18).
 *
 * The key material is sealed with a random tab key. The sealed copy is stored with the
 * IndexedDB session and the tab key in sessionStorage, so neither store can open the data
 * alone. sessionStorage ends with the tab, so a closed tab or browser still needs the password.
 */
export const TAB_KEY = 'asala_tab_key';
const LOCKED = 'asala_locked';

/** Without a tab key a fresh load cannot restore a session, so the visitor is a guest. */
export function hasTabKey(): boolean {
  try { return !!sessionStorage.getItem(TAB_KEY); }
  catch { return false; }
}

export async function prepareTabSeal(material: Uint8Array<ArrayBuffer>) {
  const tabBytes = crypto.getRandomValues(new Uint8Array(32));
  try {
    const sealed = await sealChecked(uint8ToBase64(material), await importAesKey(tabBytes));
    const encoded = uint8ToBase64(tabBytes);
    return { sealed, install: () => {
      try { sessionStorage.setItem(TAB_KEY, encoded); }
      catch { /* Without tab storage, reload requires the password. */ }
    } };
  } catch {
    return null;
  } finally {
    tabBytes.fill(0);
  }
}

export async function openTabSeal(sealed?: string): Promise<CryptoKey | null> {
  const tabB64 = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(TAB_KEY);
  if (!sealed || !tabB64) return null;
  let tabBytes: Uint8Array<ArrayBuffer> | undefined;
  let material: Uint8Array<ArrayBuffer> | undefined;
  try {
    tabBytes = base64ToUint8Array(tabB64);
    const opened = await decryptText(sealed, await importAesKey(tabBytes));
    if (!opened || opened.startsWith('[') || opened.startsWith('enc:')) return null;
    material = base64ToUint8Array(opened);
    return material.length === 32 ? await importAesKey(material) : null;
  } catch {
    return null;
  } finally {
    tabBytes?.fill(0);
    material?.fill(0);
  }
}

/** Keeps an inactivity or expiry lock in place across a reload of this tab. */
export function setTabLocked(locked: boolean): void {
  if (typeof sessionStorage === 'undefined') return;
  if (locked) sessionStorage.setItem(LOCKED, '1');
  else sessionStorage.removeItem(LOCKED);
}

export function isTabLocked(): boolean {
  return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(LOCKED) === '1';
}
