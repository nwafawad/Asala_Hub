'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { api, endAuthSession, revokeRefresh, setAuthToken } from '@/lib/api';
import { identities as db, db as account, activateAccount, type IndexedDBUser, type UserSession } from '@/lib/db';
import { deriveKeyFromPassword, deriveKeyMaterial, importAesKey, setInMemoryKey, getInMemoryKey, zeroKey, encryptText, decryptText, sealChecked } from '@/lib/crypto';
import { useI18n } from './I18nContext';
import { accountProfile, changeWorkspace, observeWorkspace, previousKeys, IncorrectPassword, matchesVerifier, PreviousPasswordRequired } from '@/lib/passwordRecovery';
import { QUEUE_CHANGED } from '@/lib/offline';
import { isTabLocked, openTabSeal, prepareTabSeal, setTabLocked } from '@/lib/tabSession';
import { useOverlay } from './OverlayContext';

import { notifyStorageUpdated } from '@/lib/events';


import { useIdleTimer } from '@/hooks/useIdleTimer';

export type ReAuthReason = 'inactivity' | 'session_expired' | 'manual';

export interface LoginRecovery {
  finish: (previous?: string) => Promise<LoginResult>;
  cancel: () => void;
}

type LoginResult = { success: true; role: IndexedDBUser['role'] } | { success: false; error: string; recovery?: LoginRecovery };

interface AuthContextType {
  user: IndexedDBUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isOfflineSession: boolean;
  isReAuthModalOpen: boolean;
  reAuthReason: ReAuthReason;
  isRestoring: boolean;
  hasPinConfigured: boolean;
  login: (email: string, pass: string, rememberMe: boolean) => Promise<LoginResult>;
  recoverWork: (password: string) => Promise<boolean>;
  reconnect: (password: string, verifiedKey?: CryptoKey) => Promise<ReconnectResult>;
  logout: () => Promise<void>;
  renewSession: (pinOrPassword: string) => Promise<boolean>;
  setQuickPin: (pin: string | null) => Promise<void>;
  extendSession: () => Promise<void>;
  openReAuthModal: (reason?: ReAuthReason) => void;
  closeReAuthModal: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const isPlainSecret = (value: string | null | undefined): value is string =>
  !!value && !value.startsWith('[') && !value.startsWith('enc:');

export type ReconnectResult = 'ok' | 'invalid' | 'unavailable' | 'suspended' | 'mismatch' | 'first_password';

// Carries the refresh token the server issued so the caller can revoke it.
class ProfileMismatch extends Error {
  constructor(readonly refresh?: string) { super('Profile mismatch'); }
}

const isSuspended = (error: any) => error?.response?.status === 403 &&
  (String(error.response.data?.detail ?? '').toLowerCase().includes('suspended') ||
    error.response.data?.error_code === 'ACCOUNT_SUSPENDED');

// Some RTL keyboards attach invisible direction marks when pasting credentials.
const cleanLoginField = (value: string) => value.replace(/[\u200B-\u200F\uFEFF\u202A-\u202E]/g, '').trim();

const needsFirstPassword = (error: any) =>
  error?.response?.status === 409 && error.response.data?.detail === 'PASSWORD_CHANGE_REQUIRED';

export async function setFirstPassword(email: string, temporary: string, password: string) {
  if (!navigator.onLine) return 'offline';
  const initial = cleanLoginField(temporary);
  if (password === initial || cleanLoginField(password) !== password || [...password].length < 6 ||
      new TextEncoder().encode(password).length > 72) return 'invalid';
  try {
    await api.post('/auth/first-password', {
      email: cleanLoginField(email).toLowerCase(), temporary_password: initial, new_password: password,
    });
    return 'ok';
  } catch (error: any) {
    if (isSuspended(error)) return 'suspended';
    if (error?.response?.status === 422) return 'invalid';
    return 'unconfirmed';
  }
}

async function authenticate(email: string, password: string, signal?: AbortSignal) {
  const { data } = await api.post('/auth/login', new URLSearchParams({ username: email, password }), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal,
  });
  const accessToken: string = data.access_token;
  if (!accessToken) throw new ProfileMismatch(data.refresh_token);
  // Older campus servers still return only tokens.
  const me = data.user ?? (await api.get('/auth/me', {
    headers: { Authorization: 'Bearer ' + accessToken }, signal,
  }).catch(error => {
    revokeRefresh(data.refresh_token);
    throw error;
  })).data;
  if (!me.id || me.email?.toLowerCase() !== email || (me.status && me.status !== 'active') ||
      !['admin', 'educator', 'student'].includes(me.role)) throw new ProfileMismatch(data.refresh_token);
  const profile: IndexedDBUser = {
    id: me.id, email: me.email, fullName: me.full_name || email.split('@')[0],
    role: me.role, preferredLanguage: me.preferred_language || 'en', status: me.status || 'active',
  };
  return { accessToken, refreshToken: data.refresh_token as string | undefined, profile };
}

// Keeps the stored session in step with the live tokens so a reload resumes the same session.
// With `expected`, replace the stored session only while it still holds that token, so a
// tab never overwrites a newer session that another tab saved.
async function persistTokens(accessToken: string, refreshToken?: string | null, expected?: string) {
  const store = account;
  const key = getInMemoryKey();
  if (!key || !store.ownerId || !store.acceptsKey(key)) return false;
  const before = expected ? await db.userSession.get('current_session') : undefined;
  if (expected && (!before || await decryptText(before.token, key) !== expected)) return false;
  const token = await encryptText(accessToken, key);
  if (!token.startsWith('enc:')) return false;
  const changes: Partial<UserSession> = { token };
  if (refreshToken !== undefined) {
    const sealed = refreshToken ? await encryptText(refreshToken, key) : undefined;
    if (refreshToken && !sealed?.startsWith('enc:')) return false;
    changes.refreshToken = sealed;
  }
  return db.transaction('rw', db.userSession, async () => {
    const saved = await db.userSession.get('current_session');
    if (store !== account || key !== getInMemoryKey() || !saved || saved.user.id !== store.ownerId ||
        saved.user.offlineVerifier !== store.verifier || (before && saved?.token !== before.token)) return false;
    await db.userSession.update('current_session', changes);
    return true;
  });
}

// Another tab can rotate the shared session first. Its tokens are saved under the same key.
async function newerSavedSession(failed: string) {
  const store = account;
  const key = getInMemoryKey();
  const saved = await db.userSession.get('current_session');
  if (!key || !store.ownerId || saved?.user.id !== store.ownerId || saved.user.offlineVerifier !== store.verifier ||
      !saved.refreshToken?.startsWith('enc:')) return null;
  const access = await decryptText(saved.token, key);
  const refresh = await decryptText(saved.refreshToken, key);
  if (store !== account || !isPlainSecret(access) || !isPlainSecret(refresh) ||
      access === failed || access.startsWith('offline-token-')) return null;
  return { access, refresh };
}

async function newSession(user: IndexedDBUser, key: CryptoKey, rememberMe: boolean,
  access: string, refresh?: string, tabSeal?: string): Promise<UserSession> {
  return {
    id: 'current_session', user, rememberMe, tabSeal, hasAcceptedConsent: true,
    token: await sealChecked(access, key),
    refreshToken: refresh ? await sealChecked(refresh, key) : undefined,
    expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    lastLoginAt: new Date().toISOString(),
  };
}

async function commitSession(session: UserSession, before: IndexedDBUser | undefined, current: () => boolean) {
  await db.transaction('rw', db.userSession, db.users, async () => {
    const latest = await db.users.get(session.user.id);
    if (!current() || latest?.offlineVerifier !== before?.offlineVerifier) throw new Error('Account changed');
    await db.userSession.put(session);
    await db.users.put(session.user);
  });
}

async function updateSession(changes: Partial<UserSession> | null) {
  const store = account;
  return db.transaction('rw', db.userSession, async () => {
    const saved = await db.userSession.get('current_session');
    if (!saved || saved.user.id !== store.ownerId || saved.user.offlineVerifier !== store.verifier) return false;
    if (changes) await db.userSession.update('current_session', changes);
    else await db.userSession.delete('current_session');
    return true;
  });
}

function purgeAllSessionStorage(): void {
  if (typeof window === 'undefined') return;
  setAuthToken(null);

  const localAsalaKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith('asala_')) localAsalaKeys.push(key);
  }
  localAsalaKeys.forEach(k => localStorage.removeItem(k));

  const sessionAsalaKeys: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key?.startsWith('asala_')) sessionAsalaKeys.push(key);
  }
  sessionAsalaKeys.forEach(k => sessionStorage.removeItem(k));
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isRestoring, setIsRestoring] = useState<boolean>(true);
  const [hasPinConfigured, setHasPinConfigured] = useState<boolean>(false);
  const [user, setUser] = useState<IndexedDBUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isOfflineSession, setIsOfflineSession] = useState<boolean>(false);
  const [isReAuthModalOpen, setIsReAuthModalOpen] = useState<boolean>(false);
  const [reAuthReason, setReAuthReason] = useState<ReAuthReason>('manual');
  const { showToast } = useOverlay();
  const { t } = useI18n();
  const onReview = useCallback(() => showToast(t.auth.reviewRecovered, 'warning'), [showToast, t]);

  const reviewNotice = useRef(onReview);
  useEffect(() => { reviewNotice.current = onReview; }, [onReview]);
  const workspace = account;
  useEffect(() => {
    if (user?.id === workspace.ownerId) return observeWorkspace(workspace, () => reviewNotice.current());
  }, [user?.id, workspace, workspace.verifier]);

  // Role-based idle timeout: Educator = 30 minutes, Student = 60 minutes
  const idleTimeoutMs = user?.role === 'educator' ? 30 * 60 * 1000 : 60 * 60 * 1000;

  const handleIdleTimeout = useCallback(() => {
    if (user && !isReAuthModalOpen) {
      setTabLocked(true);
      setReAuthReason('inactivity');
      setIsReAuthModalOpen(true);
    }
  }, [user, isReAuthModalOpen]);

  const handleIdleWarning = useCallback(() => {
    if (user && !isReAuthModalOpen) {
      showToast(
        'Session Inactivity Warning',
        'warning',
        'Your session will be locked in 60 seconds due to inactivity.'
      );
    }
  }, [user, isReAuthModalOpen, showToast]);

  const { updateLastActive } = useIdleTimer({
    timeoutMs: idleTimeoutMs,
    warningMs: 60 * 1000,
    onTimeout: handleIdleTimeout,
    onWarning: handleIdleWarning,
    enabled: !!user && !isReAuthModalOpen && !isRestoring,
  });

  // A reload in the same tab reopens the key from the tab seal (lib/tabSession.ts). A new tab
  // or browser has no tab key and still requires the password.
  const restoreSession = useCallback(async () => {
    try {
      const saved = await db.userSession.get('current_session');
      if (!saved || Date.parse(saved.expiresAt) <= Date.now()) return;
      const start = account;
      const key = getInMemoryKey() ?? await openTabSeal(saved.tabSeal);
      if (!key || !saved.token.startsWith('enc:') || !await matchesVerifier(saved.user, key)) return;
      const restored = await decryptText(saved.token, key);
      if (!isPlainSecret(restored)) return;
      const refresh = saved.refreshToken ? await decryptText(saved.refreshToken, key) : null;
      const profile = await accountProfile(saved.user.id);
      if (profile && profile.offlineVerifier !== saved.user.offlineVerifier) return;
      const current = () => start === account;
      const verifier = profile?.offlineVerifier ?? await changeWorkspace(saved.user, key, {
        current, expected: undefined,
      });
      if (!profile) {
        const user = { ...saved.user, offlineVerifier: verifier };
        await commitSession({ ...saved, user }, saved.user, current);
        saved.user = user;
      }
      if (!current()) return;
      setInMemoryKey(key);
      activateAccount(saved.user.id, verifier, key);
      setUser(saved.user);
      setHasPinConfigured(!!saved.pinCode);
      setToken(restored);
      if (restored.startsWith('offline-token-')) setAuthToken(restored, null);
      else setAuthToken(restored, isPlainSecret(refresh) ? refresh : null);
      setIsOfflineSession(restored.startsWith('offline-token-'));
      if (isTabLocked()) {
        setReAuthReason('inactivity');
        setIsReAuthModalOpen(true);
      }
    } catch {
      // Leave the existing session and workspace intact for a password retry.
    } finally {
      setIsRestoring(false);
    }
  }, []);

  useEffect(() => {
    restoreSession();

    // Listen to custom 401 session-expired event dispatched by Axios interceptor
    let expiring = false;
    const handleExpiredEvent = async (event: Event) => {
      if (expiring) return;
      expiring = true;
      try {
        const store = account;
        if (!await store.currentVerifier().catch(() => false) || store !== account) return;
        const failed = (event as CustomEvent<{ token?: string | null } | null>).detail?.token ?? undefined;
        // Adopt a session another tab already rotated. Queued work retries with it.
        const newer = failed ? await newerSavedSession(failed).catch(() => null) : null;
        if (newer) {
          setAuthToken(newer.access, newer.refresh);
          setToken(newer.access);
          return;
        }
        // A rejected refresh needs server credentials. A local PIN cannot renew it.
        setTabLocked(true);
        setReAuthReason('session_expired');
        setIsReAuthModalOpen(true);
        const local = 'offline-token-' + Date.now();
        setAuthToken(local, null);
        setToken(local);
        setIsOfflineSession(true);
        await persistTokens(local, null, failed).catch(() => false);
      } finally {
        expiring = false;
      }
    };
    const handleRotated = (event: Event) => {
      const { accessToken, refreshToken } = (event as CustomEvent<{ accessToken: string; refreshToken: string | null }>).detail;
      setToken(accessToken);
      persistTokens(accessToken, refreshToken).catch(() => undefined);
    };

    window.addEventListener('asala:session-expired', handleExpiredEvent);
    window.addEventListener('asala:tokens-rotated', handleRotated);
    return () => {
      window.removeEventListener('asala:session-expired', handleExpiredEvent);
      window.removeEventListener('asala:tokens-rotated', handleRotated);
    };
  }, [restoreSession]);

  const login = useCallback<AuthContextType['login']>(async (emailInput, passInput, rememberMe) => {
    const email = cleanLoginField(emailInput).toLowerCase();
    const password = cleanLoginField(passInput);
    const start = account;
    let unusedRefresh: string | undefined;
    let material: Uint8Array<ArrayBuffer> | undefined;
    const failed = { success: false, error: 'AUTH_FAILED' } as const;
    try {
      let online: Awaited<ReturnType<typeof authenticate>> | undefined;
      if (navigator.onLine) {
        try {
          online = await authenticate(email, password);
          unusedRefresh = online.refreshToken;
        } catch (error: any) {
          if (error instanceof ProfileMismatch) {
            unusedRefresh = error.refresh;
            return { success: false, error: 'OFFLINE_LOCKED' };
          }
          if (needsFirstPassword(error)) return { success: false, error: 'PASSWORD_CHANGE_REQUIRED' };
          if (isSuspended(error)) return { success: false, error: 'ACCOUNT_SUSPENDED' };
          if ([400, 401].includes(error?.response?.status)) return { success: false, error: 'INVALID_CREDENTIALS' };
        }
      }

      material = await deriveKeyMaterial(password, undefined, email);
      const key = await importAesKey(material);
      const tab = await prepareTabSeal(material);
      const existing = online ? await db.users.get(online.profile.id) :
        await db.users.where('email').equalsIgnoreCase(email).first();

      const adopt = async (session: UserSession, access: string, refresh?: string | null) => {
        await commitSession(session, existing, () => start === account);
        unusedRefresh = undefined;
        purgeAllSessionStorage();
        tab?.install();
        setInMemoryKey(key);
        activateAccount(session.user.id, session.user.offlineVerifier, key);
        if (rememberMe) localStorage.setItem('asala_email', session.user.email);
        setUser(session.user);
        setHasPinConfigured(!!session.pinCode);
        setToken(access);
        setAuthToken(access, refresh ?? null);
        setIsOfflineSession(access.startsWith('offline-token-'));
        notifyStorageUpdated();
        return { success: true, role: session.user.role } as const;
      };

      if (!online) {
        // A crash after the account commit can leave the identity copy one password behind.
        const marked = existing && await accountProfile(existing.id);
        const profile = marked ?? (existing && { ...existing });
        if (!profile || profile.email.toLowerCase() !== email || !await matchesVerifier(profile, key))
          return { success: false, error: 'OFFLINE_LOCKED' };
        delete profile.previousEmails;
        if (!marked) profile.offlineVerifier = await changeWorkspace(profile, key, {
          current: () => start === account, expected: undefined,
        });
        const saved = await db.userSession.get('current_session');
        if (saved?.user.id === profile.id && Date.parse(saved.expiresAt) > Date.now() && saved.token.startsWith('enc:')) {
          const access = await decryptText(saved.token, key);
          const refresh = saved.refreshToken?.startsWith('enc:') ? await decryptText(saved.refreshToken, key) : null;
          if (isPlainSecret(access) && !access.startsWith('offline-token-')) {
            return await adopt({ ...saved, user: profile, rememberMe, tabSeal: tab?.sealed }, access,
              isPlainSecret(refresh) ? refresh : null);
          }
        }
        const access = 'offline-token-' + Date.now();
        return await adopt(await newSession(profile, key, rememberMe, access, undefined, tab?.sealed), access);
      }

      const { profile, accessToken, refreshToken } = online;
      const marked = await accountProfile(profile.id);
      const expected = marked?.offlineVerifier;
      const session = await newSession(profile, key, rememberMe, accessToken, refreshToken, tab?.sealed);
      let active = true;
      const current = () => active && start === account;
      const complete = async (ask: boolean, previous?: CryptoKey[]) => {
        profile.offlineVerifier = await changeWorkspace(profile, key, {
          ask, previous, current, expected, previousEmail: existing?.email, onReview,
        });
        if (!current()) throw new Error('Account changed');
        return adopt(session, accessToken, refreshToken);
      };
      try {
        return await complete(true);
      } catch (error) {
        if (!(error instanceof PreviousPasswordRequired)) throw error;
      }

      // Transfer ownership of the unused session to the prompt. A wrong
      // local password can be retried without another server login.
      unusedRefresh = undefined;
      let busy = false;
      const cancel = () => {
        if (!active) return;
        active = false;
        revokeRefresh(refreshToken);
      };
      const finish: LoginRecovery['finish'] = async previous => {
        if (busy) return failed;
        if (!current()) {
          cancel();
          return failed;
        }
        busy = true;
        try {
          const old = previous === undefined ? undefined :
            await previousKeys(cleanLoginField(previous), marked ?? existing ?? profile);
          const result = await complete(false, old);
          active = false;
          return result;
        } catch (error) {
          if (error instanceof IncorrectPassword) return { success: false, error: 'INCORRECT_PREVIOUS' };
          cancel();
          return failed;
        } finally {
          busy = false;
        }
      };
      return { success: false, error: 'RECOVERY_REQUIRED', recovery: { finish, cancel } };
    } catch {
      return failed;
    } finally {
      if (unusedRefresh) revokeRefresh(unusedRefresh);
      material?.fill(0);
    }
  }, [onReview]);

  const recoverWork = useCallback(async (password: string) => {
    const store = account;
    const key = getInMemoryKey();
    if (!user || !key || store.ownerId !== user.id || isTabLocked()) return false;
    const current = () => store === account && key === getInMemoryKey() && !isTabLocked();
    const previous = await previousKeys(cleanLoginField(password), await accountProfile(user.id) ?? user);
    try {
      await changeWorkspace(user, key, { previous, recoverOnly: true, current, expected: store.verifier, onReview });
      if (!current()) return false;
      notifyStorageUpdated();
      window.dispatchEvent(new Event(QUEUE_CHANGED));
      return true;
    } catch (error) {
      if (error instanceof IncorrectPassword) return false;
      throw error;
    }
  }, [user, onReview]);

  const reconnect = useCallback<AuthContextType['reconnect']>(async (password, verifiedKey) => {
    const store = account;
    const old = getInMemoryKey();
    if (!user || !old || !isOfflineSession || store.ownerId !== user.id || !navigator.onLine || isTabLocked())
      return 'unavailable';
    const current = () => store === account && old === getInMemoryKey() && !isTabLocked();
    let unused: string | undefined;
    let material: Uint8Array<ArrayBuffer> | undefined;
    try {
      const email = user.email.toLowerCase();
      const clean = cleanLoginField(password);
      const { accessToken, refreshToken, profile } = await authenticate(email, clean, store.abort.signal);
      unused = refreshToken;
      if (profile.id !== user.id || profile.role !== user.role) return 'mismatch';
      const saved = await db.userSession.get('current_session');
      if (!current() || saved?.user.id !== user.id || saved.user.offlineVerifier !== user.offlineVerifier ||
          !await matchesVerifier(user, old)) return 'unavailable';
      let candidate = verifiedKey;
      if (!candidate || !await matchesVerifier(user, candidate)) {
        material = await deriveKeyMaterial(clean, undefined, email);
        candidate = await importAesKey(material);
      }
      const reset = !await matchesVerifier(user, candidate);
      const key = reset ? candidate : old;
      const tab = reset && material ? await prepareTabSeal(material) : undefined;
      const session = await newSession(profile, key, saved.rememberMe, accessToken, refreshToken,
        reset ? tab?.sealed : saved.tabSeal);
      if (!reset) session.pinCode = saved.pinCode;
      profile.offlineVerifier = await changeWorkspace(profile, key, {
        previous: reset ? [old] : undefined, unlocked: true, current, expected: store.verifier, onReview,
      });
      await commitSession(session, user, current);
      if (!current()) return 'unavailable';
      unused = undefined;
      store.bindKey(profile.offlineVerifier, key);
      setInMemoryKey(key);
      tab?.install();
      setHasPinConfigured(!!session.pinCode);
      setAuthToken(accessToken, refreshToken ?? null);
      setToken(accessToken);
      setUser(profile);
      setIsOfflineSession(false);
      notifyStorageUpdated();
      return 'ok';
    } catch (error: any) {
      if (error instanceof ProfileMismatch) {
        unused = error.refresh;
        return 'mismatch';
      }
      if (needsFirstPassword(error)) return 'first_password';
      const status = error?.response?.status;
      return status === 401 || status === 400 ? 'invalid' : isSuspended(error) ? 'suspended' : 'unavailable';
    } finally {
      material?.fill(0);
      if (unused) revokeRefresh(unused);
    }
  }, [user, isOfflineSession, onReview]);

  const logout = useCallback(async () => {
    endAuthSession();
    purgeAllSessionStorage();
    zeroKey(); // Zero in-memory crypto key on logout (BR-7)
    const clearing = updateSession(null);
    activateAccount(null);
    await clearing;
    setUser(null);
    setToken(null);
    setIsOfflineSession(false);
    setIsReAuthModalOpen(false);
    setHasPinConfigured(false);
    notifyStorageUpdated();
  }, []);

  const renewSession = useCallback(
    async (pinOrPassword: string) => {
      try {
        const activeSession = await db.userSession.get('current_session');
        if (!activeSession || activeSession.user.id !== user?.id || activeSession.user.offlineVerifier !== account.verifier) return false;

        const inputClean = pinOrPassword.trim();
        let isValid = false;
        let decryptedToken = '';
        let passwordKey: CryptoKey | undefined;

        // 1. If a 4-digit PIN is configured on activeSession, verify PIN first
        if (activeSession.pinCode && inputClean === activeSession.pinCode.trim()) {
          isValid = true;
          decryptedToken = await decryptText(activeSession.token);
        }

        // 2. If not matched by PIN, test AES-GCM password decryption of activeSession.token
        if (!isValid && inputClean.length >= 4) {
          try {
            const candidateKey = await deriveKeyFromPassword(
              inputClean,
              undefined,
              activeSession.user.email
            );

            // Cryptographic test: decryption succeeds only if AES-GCM auth tag matches candidate key
            const testToken = await decryptText(activeSession.token, candidateKey);
            if (testToken && !testToken.startsWith('[') && !testToken.startsWith('enc:')) {
              isValid = true;
              decryptedToken = testToken;
              passwordKey = candidateKey;
            }
          } catch { return false; }
        }

        if (!isValid || !decryptedToken || decryptedToken.startsWith('[') || decryptedToken.startsWith('enc:')) {
          showToast('Authentication Failed', 'error', 'Incorrect PIN code or password entered.');
          return false;
        }

        const SEVEN_DAYS_MS = 3600000 * 24 * 7;
        const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
        if (!await updateSession({ expiresAt })) return false;

        setTabLocked(false);
        setIsReAuthModalOpen(false);
        updateLastActive();
        // A PIN only unlocks the device. A verified password can also restore uploads,
        // reusing the key derived above instead of running PBKDF2 again.
        if (passwordKey && isOfflineSession && navigator.onLine) {
          void reconnect(inputClean, passwordKey);
        }
        showToast('Session Renewed', 'success', 'Saved drafts and notes preserved.');
        return true;
      } catch (err) {
        console.error('Error renewing session:', err);
        showToast('Session Error', 'error', 'Unable to renew session. Please sign in again.');
        return false;
      }
    },
    [showToast, user?.id, updateLastActive, isOfflineSession, reconnect]
  );

  // Bug #3: extendSession directly extends expiry without touching PIN-gated renewSession
  const extendSession = useCallback(async () => {
    try {
      const SEVEN_DAYS_MS = 3600000 * 24 * 7;
      const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
      await updateSession({ expiresAt });
    } catch (err) {
      console.error('Error extending session:', err);
    }
  }, []);

  const setQuickPin = useCallback(
    async (pin: string | null) => {
      if (pin) {
        if (!await updateSession({ pinCode: pin })) return;
        setHasPinConfigured(true);
        showToast('PIN Configured', 'success', '4-digit PIN set for quick re-auth.');
      } else {
        if (!await updateSession({ pinCode: undefined })) return;
        setHasPinConfigured(false);
        showToast('PIN Removed', 'info', 'Quick PIN authentication removed.');
      }
    },
    [showToast]
  );

  const openReAuthModal = useCallback((reason: ReAuthReason = 'manual') => {
    setTabLocked(true);
    setReAuthReason(reason);
    setIsReAuthModalOpen(true);
  }, []);
  const closeReAuthModal = useCallback(() => {
    setTabLocked(false);
    setIsReAuthModalOpen(false);
  }, []);

  const value = useMemo(
    () => ({
      user,
      token,
      isAuthenticated: !!user && !!token,
      isOfflineSession,
      isReAuthModalOpen,
      reAuthReason,
      isRestoring,
      hasPinConfigured,
      login,
      recoverWork,
      reconnect,
      logout,
      renewSession,
      setQuickPin,
      extendSession,
      openReAuthModal,
      closeReAuthModal,
    }),
    [
      user,
      token,
      isOfflineSession,
      isReAuthModalOpen,
      reAuthReason,
      isRestoring,
      hasPinConfigured,
      login,
      recoverWork,
      reconnect,
      logout,
      renewSession,
      setQuickPin,
      extendSession,
      openReAuthModal,
      closeReAuthModal,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
