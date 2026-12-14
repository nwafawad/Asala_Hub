'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import { api, setAuthToken } from '@/lib/api';
import { identities as db, activateAccount, type IndexedDBUser, type UserSession } from '@/lib/db';
import { deriveKeyFromPassword, deriveKeyMaterial, importAesKey, setInMemoryKey, getInMemoryKey, zeroKey, encryptText, decryptText } from '@/lib/crypto';
import { isTabLocked, openTabSeal, sealForTab, setTabLocked } from '@/lib/tabSession';
import { useOverlay } from './OverlayContext';

import { notifyStorageUpdated } from '@/lib/events';


import { useIdleTimer } from '@/hooks/useIdleTimer';

export type ReAuthReason = 'inactivity' | 'session_expired' | 'manual';

interface AuthContextType {
  user: IndexedDBUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isOfflineSession: boolean;
  isReAuthModalOpen: boolean;
  reAuthReason: ReAuthReason;
  isRestoring: boolean;
  hasPinConfigured: boolean;
  login: (email: string, pass: string, rememberMe: boolean) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  renewSession: (pinOrPassword: string) => Promise<boolean>;
  setQuickPin: (pin: string | null) => Promise<void>;
  extendSession: () => Promise<void>;
  openReAuthModal: (reason?: ReAuthReason) => void;
  closeReAuthModal: () => void;
  switchRole: (newRole: 'student' | 'educator') => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const isPlainSecret = (value: string | null | undefined): value is string =>
  !!value && !value.startsWith('[') && !value.startsWith('enc:');

// Keeps the stored session in step with the live tokens so a reload resumes the same session.
async function persistTokens(accessToken: string, refreshToken?: string | null): Promise<void> {
  const saved = await db.userSession.get('current_session');
  if (!saved || !getInMemoryKey()) return;
  const token = await encryptText(accessToken);
  if (!token.startsWith('enc:')) return;
  const changes: Partial<UserSession> = { token };
  if (refreshToken !== undefined) {
    const sealed = refreshToken ? await encryptText(refreshToken) : undefined;
    changes.refreshToken = sealed?.startsWith('enc:') ? sealed : undefined;
  }
  await db.userSession.update('current_session', changes);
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
      setAuthToken(restored, isPlainSecret(refresh) ? refresh : null);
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
    const handleExpiredEvent = () => {
      setTabLocked(true);
      setReAuthReason('session_expired');
      setIsReAuthModalOpen(true);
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
    async (emailInput: string, passInput: string, rememberMe: boolean) => {
      // Strip invisible Unicode directional markers (e.g. \u200E, \u200F, \u202A-\u202E) attached by RTL keyboards
      const cleanEmail = emailInput
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u202A-\u202E]/g, '')
        .trim()
        .toLowerCase();
      const cleanPassword = passInput
        .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u202A-\u202E]/g, '')
        .trim();

      let keyMaterial: Uint8Array<ArrayBuffer> | undefined;
      try {

        const SEVEN_DAYS_MS = 3600000 * 24 * 7; // 7-Day Session Duration (FR-13)

        // Derive in-memory AES-GCM key from user password — mix in email for per-user salt (Security #1)
        keyMaterial = await deriveKeyMaterial(cleanPassword, undefined, cleanEmail);
        const derivedCryptoKey = await importAesKey(keyMaterial);
        purgeAllSessionStorage();
        setInMemoryKey(derivedCryptoKey);

        if (navigator.onLine) {
          try {
            const formData = new URLSearchParams();
            formData.append('username', cleanEmail);
            formData.append('password', cleanPassword);

            const res = await api.post('/auth/login', formData, {
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            });

            const accessToken = res.data.access_token;
            const meRes = await api.get('/auth/me', {
              headers: { Authorization: `Bearer ${accessToken}` },
            });

            const userRole: 'student' | 'educator' | 'admin' =
              meRes.data.role === 'admin' ? 'admin' : meRes.data.role === 'educator' ? 'educator' : 'student';

            if (!accessToken || !meRes.data.id || meRes.data.email?.toLowerCase() !== cleanEmail) {
              zeroKey();
              return { success: false, error: 'OFFLINE_LOCKED' };
            }
            const profile: IndexedDBUser = {
              id: meRes.data.id,
              email: meRes.data.email,
              fullName: meRes.data.full_name || cleanEmail.split('@')[0],
              role: userRole,
              preferredLanguage: meRes.data.preferred_language || 'en',
              status: meRes.data.status || 'active',
            };

            const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
            const encryptedToken = await encryptText(accessToken);
            if (!encryptedToken.startsWith('enc:')) throw new Error('Encryption unavailable');
            const refreshToken: string | null = res.data.refresh_token ?? null;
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
            activateAccount(profile.id);
            await db.userSession.put(sessionObj);

            if (rememberMe) localStorage.setItem('asala_email', profile.email);
            await db.users.put(profile);

            setUser(profile);
            setToken(accessToken);
            setAuthToken(accessToken, refreshToken);
            setIsOfflineSession(false);
            notifyStorageUpdated();
            return { success: true };
          } catch (apiErr: any) {
            // Intercept 403 ACCOUNT_SUSPENDED error from backend
            if (apiErr?.response?.status === 403 && (apiErr?.response?.data?.detail?.includes('suspended') || apiErr?.response?.data?.error_code === 'ACCOUNT_SUSPENDED')) {
              return { success: false, error: 'ACCOUNT_SUSPENDED' };
            }
            // Return invalid credentials error immediately for 401/400 online auth responses
            if (apiErr?.response?.status === 401 || apiErr?.response?.status === 400) {
              return { success: false, error: 'Invalid email or password.' };
            }
            console.warn('API auth unreachable, checking offline access.');
          }
        }

        // Offline / Fallback Mode: Validate credentials against IndexedDB db.users
        let matchUser = await db.users.where('email').equalsIgnoreCase(cleanEmail).first();
        if (!matchUser) {
          return { success: false, error: 'Account not found in local offline storage. Connect online to sign in.' };
        }

        if (!matchUser.offlineVerifier || !matchUser.offlineVerifier.startsWith('enc:') ||
            await decryptText(matchUser.offlineVerifier) !== matchUser.id) {
          zeroKey();
          return { success: false, error: 'OFFLINE_LOCKED' };
        }
        if (matchUser) {
          const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS).toISOString();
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
          setAuthToken(offlineToken);
          setIsOfflineSession(true);
          showToast('Signed in Offline', 'warning', `Signed in as ${matchUser.role} (${matchUser.fullName}).`);
          notifyStorageUpdated();
          return { success: true };
        }

        return { success: false, error: 'Invalid email or password.' };
      } catch (err) {
        zeroKey();
        return { success: false, error: 'Authentication failed.' };
      } finally {
        keyMaterial?.fill(0);
      }
    },
    [showToast]
  );

  const logout = useCallback(async () => {
    setAuthToken(null);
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
        showToast('Session Renewed', 'success', 'Saved drafts and notes preserved.');
        return true;
      } catch (err) {
        console.error('Error renewing session:', err);
        showToast('Session Error', 'error', 'Unable to renew session. Please sign in again.');
        return false;
      }
    },
    [showToast, user?.id, updateLastActive]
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

  const switchRole = useCallback(
    async (newRole: 'student' | 'educator') => {
      if (!user) return;

      if (typeof window !== 'undefined' && navigator.onLine) {
        try {
          const res = await api.post('/auth/switch-role', { role: newRole });
          const newToken = res.data.access_token;
          setToken(newToken);
          setAuthToken(newToken);
          await persistTokens(newToken);
        } catch (err) {
          console.warn('Online role switch API call failed, updating local state only:', err);
        }
      }

      const updatedUser: IndexedDBUser = {
        ...user,
        role: newRole,
      };
      setUser(updatedUser);
      if (typeof window !== 'undefined') {
        localStorage.setItem('asala_role', newRole);
      }
      await db.users.put(updatedUser);

      const activeSession = await db.userSession.get('current_session');
      if (activeSession) {
        activeSession.user = updatedUser;
        await db.userSession.put(activeSession);
      }
      showToast('Role Switched', 'info', `Active profile role updated to ${newRole}.`);
    },
    [user, showToast]
  );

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
      logout,
      renewSession,
      setQuickPin,
      extendSession,
      openReAuthModal,
      closeReAuthModal,
      switchRole,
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
      logout,
      renewSession,
      setQuickPin,
      extendSession,
      openReAuthModal,
      closeReAuthModal,
      switchRole,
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
