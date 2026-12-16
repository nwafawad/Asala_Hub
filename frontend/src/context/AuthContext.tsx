'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import { api, endAuthSession, revokeRefresh, setAuthToken } from '@/lib/api';
import { identities as db, db as account, activateAccount, type IndexedDBUser, type UserSession } from '@/lib/db';
import { deriveKeyFromPassword, deriveKeyMaterial, importAesKey, setInMemoryKey, getInMemoryKey, zeroKey, encryptText, decryptText } from '@/lib/crypto';
import { isTabLocked, openTabSeal, sealForTab, setTabLocked } from '@/lib/tabSession';
import { useOverlay } from './OverlayContext';

import { notifyStorageUpdated } from '@/lib/events';


import { useIdleTimer } from '@/hooks/useIdleTimer';

export type ReAuthReason = 'inactivity' | 'session_expired' | 'manual';

type LoginResult = { success: true; role: IndexedDBUser['role'] } | { success: false; error: string };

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

export type ReconnectResult = 'ok' | 'invalid' | 'unavailable' | 'suspended' | 'mismatch' | 'password_changed';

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
async function persistTokens(accessToken: string, refreshToken?: string | null, profile?: IndexedDBUser,
  expected?: string) {
  const store = account;
  const key = getInMemoryKey();
  if (!key || !store.ownerId) return false;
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
  if (profile) changes.user = profile;
  return db.transaction('rw', db.userSession, async () => {
    const saved = await db.userSession.get('current_session');
    if (store !== account || key !== getInMemoryKey() || saved?.user.id !== store.ownerId ||
        (before && saved?.token !== before.token)) return false;
    await db.userSession.update('current_session', changes);
    return true;
  });
}

// Another tab can rotate the shared session first. Its tokens are saved under the same key.
async function newerSavedSession(failed: string) {
  const store = account;
  const key = getInMemoryKey();
  const saved = await db.userSession.get('current_session');
  if (!key || !store.ownerId || saved?.user.id !== store.ownerId || !saved.refreshToken?.startsWith('enc:')) return null;
  const access = await decryptText(saved.token, key);
  const refresh = await decryptText(saved.refreshToken, key);
  if (store !== account || !isPlainSecret(access) || !isPlainSecret(refresh) ||
      access === failed || access.startsWith('offline-token-')) return null;
  return { access, refresh };
}

// True only when the candidate key opens the saved session exactly as the in-memory key does,
// meaning both derive from the password that protects this account's unsent work.
async function opensWorkspace(candidate: CryptoKey, ownerId: string) {
  const key = getInMemoryKey();
  const saved = await db.userSession.get('current_session');
  if (!key || saved?.user.id !== ownerId || !saved.token.startsWith('enc:')) return false;
  const opened = await decryptText(saved.token, candidate);
  return isPlainSecret(opened) && opened === await decryptText(saved.token, key);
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
      if (!getInMemoryKey()) {
        const key = await openTabSeal(saved.tabSeal);
        if (!key) return;
        setInMemoryKey(key);
      }
      const restored = await decryptText(saved.token);
      if (!isPlainSecret(restored)) {
        zeroKey();
        return;
      }
      const refresh = saved.refreshToken ? await decryptText(saved.refreshToken) : null;
      activateAccount(saved.user.id);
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
        await persistTokens(local, null, undefined, failed).catch(() => false);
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

  // Login handler connecting to FastAPI REST API with IndexedDB fallback
  const login = useCallback(
    async (emailInput: string, passInput: string, rememberMe: boolean): Promise<LoginResult> => {
      const cleanEmail = cleanLoginField(emailInput).toLowerCase();
      const cleanPassword = cleanLoginField(passInput);
      let keyMaterial: Uint8Array<ArrayBuffer> | undefined;
      let unusedRefresh: string | undefined;
      try {
        const SEVEN_DAYS_MS = 3600000 * 24 * 7;
        let online: Awaited<ReturnType<typeof authenticate>> | undefined;
        if (navigator.onLine) {
          try {
            online = await authenticate(cleanEmail, cleanPassword);
            unusedRefresh = online.refreshToken;
          } catch (apiErr: any) {
            if (apiErr instanceof ProfileMismatch) {
              unusedRefresh = apiErr.refresh;
              return { success: false, error: 'OFFLINE_LOCKED' };
            }
            if (needsFirstPassword(apiErr)) return { success: false, error: 'PASSWORD_CHANGE_REQUIRED' };
            if (isSuspended(apiErr)) return { success: false, error: 'ACCOUNT_SUSPENDED' };
            if (apiErr?.response?.status === 401 || apiErr?.response?.status === 400) {
              return { success: false, error: 'INVALID_CREDENTIALS' };
            }
            console.warn('API auth unreachable, checking offline access.');
          }
        }

        // A challenged temporary credential must never establish an offline identity.
        keyMaterial = await deriveKeyMaterial(cleanPassword, undefined, cleanEmail);
        const derivedCryptoKey = await importAesKey(keyMaterial);
        if (online) {
          const { accessToken, refreshToken, profile } = online;
          const existing = await db.users.get(profile.id);
          if (existing?.offlineVerifier && (!existing.offlineVerifier.startsWith('enc:') ||
              await decryptText(existing.offlineVerifier, derivedCryptoKey) !== profile.id)) {
            return { success: false, error: 'PASSWORD_CHANGED' };
          }
          purgeAllSessionStorage();
          setInMemoryKey(derivedCryptoKey);
          const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
          const encryptedToken = await encryptText(accessToken);
          if (!encryptedToken.startsWith('enc:')) throw new Error('Encryption unavailable');
          const encryptedRefresh = refreshToken ? await encryptText(refreshToken) : undefined;
          const sessionObj: UserSession = {
            id: 'current_session',
            token: encryptedToken,
            refreshToken: encryptedRefresh?.startsWith('enc:') ? encryptedRefresh : undefined,
            tabSeal: (await sealForTab(keyMaterial)) ?? undefined,
            user: profile,
            rememberMe,
            expiresAt,
            lastLoginAt: new Date().toISOString(),
            hasAcceptedConsent: true,
          };

          profile.offlineVerifier = await encryptText(profile.id);
          if (!profile.offlineVerifier.startsWith('enc:')) throw new Error('Encryption unavailable');
          await db.transaction('rw', db.userSession, db.users, async () => {
            const latest = await db.users.get(profile.id);
            if (latest?.offlineVerifier !== existing?.offlineVerifier) throw new Error('Account changed');
            await db.userSession.put(sessionObj);
            await db.users.put(profile);
          });
          activateAccount(profile.id);

          if (rememberMe) localStorage.setItem('asala_email', profile.email);

          setUser(profile);
          setToken(accessToken);
          setAuthToken(accessToken, refreshToken ?? null);
          unusedRefresh = undefined;
          setIsOfflineSession(false);
          notifyStorageUpdated();
          return { success: true, role: profile.role };
        }

        // Offline / Fallback Mode: Validate credentials against IndexedDB db.users
        const matchUser = await db.users.where('email').equalsIgnoreCase(cleanEmail).first();
        if (!matchUser) {
          return { success: false, error: 'OFFLINE_LOCKED' };
        }

        if (!matchUser.offlineVerifier || !matchUser.offlineVerifier.startsWith('enc:') ||
            await decryptText(matchUser.offlineVerifier, derivedCryptoKey) !== matchUser.id) {
          return { success: false, error: 'OFFLINE_LOCKED' };
        }
        if (matchUser) {
          purgeAllSessionStorage();
          setInMemoryKey(derivedCryptoKey);
          const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
          // Reopen only this verified account's unexpired session. The usual 401
          // interceptor rotates its refresh token on the first request after reconnect.
          const saved = await db.userSession.get('current_session');
          if (saved?.user.id === matchUser.id && Date.parse(saved.expiresAt) > Date.now() &&
              saved.token.startsWith('enc:')) {
            const access = await decryptText(saved.token);
            const refresh = saved.refreshToken?.startsWith('enc:') ? await decryptText(saved.refreshToken) : null;
            if (isPlainSecret(access) && !access.startsWith('offline-token-')) {
              const tabSeal = (await sealForTab(keyMaterial)) ?? undefined;
              await db.userSession.put({ ...saved, rememberMe, tabSeal });
              activateAccount(matchUser.id);
              if (rememberMe) localStorage.setItem('asala_email', matchUser.email);
              setUser(matchUser);
              setHasPinConfigured(!!saved.pinCode);
              setToken(access);
              setAuthToken(access, isPlainSecret(refresh) ? refresh : null);
              setIsOfflineSession(false);
              notifyStorageUpdated();
              return { success: true, role: matchUser.role };
            }
          }
          const offlineToken = `offline-token-${Date.now()}`;
          const encryptedOfflineToken = await encryptText(offlineToken);
          if (!encryptedOfflineToken.startsWith('enc:')) throw new Error('Encryption unavailable');
          const sessionObj: UserSession = {
            id: 'current_session',
            token: encryptedOfflineToken,
            tabSeal: (await sealForTab(keyMaterial)) ?? undefined,
            user: matchUser,
            rememberMe,
            expiresAt,
            lastLoginAt: new Date().toISOString(),
            hasAcceptedConsent: true,
          };

          activateAccount(matchUser.id);
          await db.userSession.put(sessionObj);

          if (rememberMe) localStorage.setItem('asala_email', matchUser.email);
          setUser(matchUser);
          setToken(offlineToken);
          setAuthToken(offlineToken, null);
          setIsOfflineSession(true);
          showToast('Signed in Offline', 'warning', `Signed in as ${matchUser.role} (${matchUser.fullName}).`);
          notifyStorageUpdated();
          return { success: true, role: matchUser.role };
        }

        return { success: false, error: 'Invalid email or password.' };
      } catch (err) {
        zeroKey();
        return { success: false, error: 'Authentication failed.' };
      } finally {
        if (unusedRefresh) revokeRefresh(unusedRefresh);
        keyMaterial?.fill(0);
      }
    },
    [showToast]
  );

  // Upgrade the open account in place. Never replace the key protecting unsent work.
  // `verifiedKey` is the key an unlock already derived from this password.
  const reconnect = useCallback<AuthContextType['reconnect']>(async (password, verifiedKey) => {
    const store = account;
    if (!user || !isOfflineSession || store.ownerId !== user.id || !navigator.onLine || isTabLocked()) return 'unavailable';
    // Any server session that is not adopted below is revoked in `finally`.
    let unused: string | undefined;
    try {
      const email = user.email.toLowerCase();
      const clean = cleanLoginField(password);
      const { accessToken, refreshToken, profile } = await authenticate(email, clean, store.abort.signal);
      unused = refreshToken;
      if (profile.id !== user.id || profile.role !== user.role) return 'mismatch';
      // The server accepted the password, but unsent work stays under the key of the password
      // that created it. After a reset it is not uploaded with new credentials (G-15).
      const key = verifiedKey ?? await deriveKeyFromPassword(clean, undefined, email);
      if (!await opensWorkspace(key, user.id)) return 'password_changed';
      const kept: IndexedDBUser = { ...profile, offlineVerifier: user.offlineVerifier };
      if (store !== account || isTabLocked() ||
          !await persistTokens(accessToken, refreshToken ?? null, kept) || store !== account) return 'unavailable';
      unused = undefined;
      // Keep the offline profile current. The verifier and role stay as checked.
      await db.users.update(user.id, {
        fullName: profile.fullName, preferredLanguage: profile.preferredLanguage, status: profile.status,
      }).catch(() => undefined);
      setAuthToken(accessToken, refreshToken ?? null);
      setToken(accessToken);
      setUser(kept);
      setIsOfflineSession(false);
      return 'ok';
    } catch (error: any) {
      if (error instanceof ProfileMismatch) {
        unused = error.refresh;
        return 'mismatch';
      }
      if (needsFirstPassword(error)) return 'password_changed';
      const status = error?.response?.status;
      return status === 401 || status === 400 ? 'invalid' : isSuspended(error) ? 'suspended' : 'unavailable';
    } finally {
      revokeRefresh(unused);
    }
  }, [user, isOfflineSession]);

  const logout = useCallback(async () => {
    endAuthSession();
    purgeAllSessionStorage();
    zeroKey(); // Zero in-memory crypto key on logout (BR-7)
    activateAccount(null);
    await db.userSession.clear();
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
        if (!activeSession || activeSession.user.id !== user?.id) return false;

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
          const previousKey = getInMemoryKey();
          try {
            const candidateKey = await deriveKeyFromPassword(
              inputClean,
              undefined,
              activeSession.user.email
            );
            setInMemoryKey(candidateKey);

            // Cryptographic test: decryption succeeds only if AES-GCM auth tag matches candidate key
            const testToken = await decryptText(activeSession.token);
            if (testToken && !testToken.startsWith('[') && !testToken.startsWith('enc:')) {
              isValid = true;
              decryptedToken = testToken;
              passwordKey = candidateKey;
            } else {
              if (previousKey) setInMemoryKey(previousKey);
            }
          } catch {
            if (previousKey) setInMemoryKey(previousKey);
          }
        }

        if (!isValid || !decryptedToken || decryptedToken.startsWith('[') || decryptedToken.startsWith('enc:')) {
          showToast('Authentication Failed', 'error', 'Incorrect PIN code or password entered.');
          return false;
        }

        const SEVEN_DAYS_MS = 3600000 * 24 * 7;
        const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
        await db.userSession.update('current_session', { expiresAt });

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
      await db.userSession.update('current_session', { expiresAt });
    } catch (err) {
      console.error('Error extending session:', err);
    }
  }, []);

  const setQuickPin = useCallback(
    async (pin: string | null) => {
      if (pin) {
        await db.userSession.update('current_session', { pinCode: pin });
        setHasPinConfigured(true);
        showToast('PIN Configured', 'success', '4-digit PIN set for quick re-auth.');
      } else {
        await db.userSession.update('current_session', { pinCode: undefined });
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
