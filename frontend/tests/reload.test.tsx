import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, identities } from '@/lib/db';
import { decryptText, deriveKeyFromPassword, encryptText, getInMemoryKey, zeroKey } from '@/lib/crypto';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LoginForm } from '@/components/auth/LoginForm';
import { dictionary, type Language } from '@/lib/dictionary';

let language: Language = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language] }) }));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));

const { post, get, setAuthToken, revokeRefresh } = vi.hoisted(() => ({
  post: vi.fn(), get: vi.fn(), setAuthToken: vi.fn(), revokeRefresh: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: { get, post }, endAuthSession: vi.fn(), setAuthToken, revokeRefresh }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/hooks/useIdleTimer', () => ({ useIdleTimer: () => ({ updateLastActive: vi.fn() }) }));

const email = 'reload-student@example.org';
let auth!: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

// A reload drops every in-memory secret but keeps IndexedDB and this tab's sessionStorage.
async function reload(root?: ReactTestRenderer, child?: React.ReactNode): Promise<ReactTestRenderer> {
  if (root) await act(async () => root.unmount());
  zeroKey();
  setAuthToken.mockClear();
  let next!: ReactTestRenderer;
  await act(async () => { next = create(<AuthProvider><Probe />{child}</AuthProvider>); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  return next;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  for (const key of ['localStorage', 'sessionStorage']) {
    const map = new Map();
    vi.stubGlobal(key, { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v),
      key: (i: number) => [...map.keys()][i], removeItem: (k: string) => map.delete(k), clear: () => map.clear(),
      get length() { return map.size; } });
  }
  await identities.userSession.clear();
  get.mockResolvedValue({ data: { id: 'student-1', email, full_name: 'Student', role: 'student' } });
  post.mockResolvedValue({ data: { access_token: 'access-1', refresh_token: 'refresh-1' } });
});

afterEach(() => {
  zeroKey();
  activateAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the session through a reload of the same tab and resumes rotated tokens', async () => {
  let root = await reload();
  expect(auth.user).toBeNull();
  await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(true); });

  const raw = JSON.stringify(await identities.userSession.toArray());
  expect(raw).not.toContain('access-1');
  expect(raw).not.toContain('refresh-1');

  root = await reload(root);
  expect(auth.user?.id).toBe('student-1');
  expect(auth.isAuthenticated).toBe(true);
  expect(auth.isReAuthModalOpen).toBe(false);
  expect(setAuthToken).toHaveBeenLastCalledWith('access-1', 'refresh-1');

  await act(async () => {
    window.dispatchEvent(new CustomEvent('asala:tokens-rotated', { detail: { accessToken: 'access-2', refreshToken: 'refresh-2' } }));
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  root = await reload(root);
  expect(setAuthToken).toHaveBeenLastCalledWith('access-2', 'refresh-2');
  await act(async () => root.unmount());
}, 15000);

it('keeps an inactivity lock across a reload and asks for the password in a new tab', async () => {
  let root = await reload();
  await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(true); });
  await act(async () => auth.openReAuthModal('inactivity'));

  root = await reload(root);
  expect(auth.user?.id).toBe('student-1');
  expect(auth.isReAuthModalOpen).toBe(true);
  await act(async () => { expect(await auth.renewSession('test-only')).toBe(true); });

  root = await reload(root);
  expect(auth.isReAuthModalOpen).toBe(false);

  sessionStorage.clear(); // the tab or browser was closed
  root = await reload(root);
  expect(auth.user).toBeNull();
  expect(setAuthToken).not.toHaveBeenCalled();

  await act(async () => { await auth.logout(); });
  root = await reload(root);
  expect(auth.user).toBeNull();
  await act(async () => root.unmount());
}, 15000);

it('derives the same key as before so existing encrypted work still opens', async () => {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode('test-only'), 'PBKDF2', false, ['deriveKey']);
  const legacy = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('AsalaHub_Salt_v2_2026_Intranet_Sec:' + email), iterations: 310000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sealed = await encryptText('older draft', legacy);
  expect(await decryptText(sealed, await deriveKeyFromPassword('test-only', undefined, email))).toBe('older draft');
});

it('uses the server profile in one login request and rejects an unrelated profile', async () => {
  const root = await reload();
  try {
    get.mockClear();
    const user = { id: 'student-1', email, role: 'student', status: 'active' };
    post.mockResolvedValueOnce({ data: { access_token: 'new', refresh_token: 'rotated', user } });
    await act(async () => { expect(await auth.login(email, 'test-only', false)).toEqual({ success: true, role: 'student' }); });
    expect(get).not.toHaveBeenCalled();
    expect(auth.user?.id).toBe(user.id);
    await act(async () => auth.logout());
    post.mockResolvedValueOnce({ data: { access_token: 'bad', user: { ...user, email: 'other@example.org' } } });
    await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(false); });
    expect(auth.user).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it('adopts a session another tab rotated and never overwrites one it cannot adopt', async () => {
  const root = await reload();
  try {
    await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(true); });
    const save = async (token: string, refresh?: string) => identities.userSession.update('current_session', {
      token: await encryptText(token), refreshToken: refresh ? await encryptText(refresh) : undefined,
    });
    const expire = (token: string) => act(async () => {
      window.dispatchEvent(new CustomEvent('asala:session-expired', { detail: { token } }));
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    // Another tab rotated the shared refresh token first.
    await save('access-2', 'refresh-2');
    setAuthToken.mockClear();
    await expire('access-1');
    expect(auth.isReAuthModalOpen).toBe(false);
    expect(auth.isOfflineSession).toBe(false);
    expect(auth.token).toBe('access-2');
    expect(setAuthToken).toHaveBeenCalledWith('access-2', 'refresh-2');
    // The stored session cannot be adopted. Lock this tab but leave the other tab's record.
    await save('access-3');
    await expire('access-2');
    expect(auth.isReAuthModalOpen).toBe(true);
    expect(auth.isOfflineSession).toBe(true);
    expect(await decryptText((await identities.userSession.get('current_session'))!.token)).toBe('access-3');
  } finally {
    await act(async () => root.unmount());
  }
});

it('reports suspension only for a suspended account and revokes a rejected profile session', async () => {
  const root = await reload();
  try {
    post.mockRejectedValueOnce({ response: { status: 403, data: { detail: 'Your account has been suspended.' } } });
    await act(async () => { expect(await auth.login(email, 'test-only', false)).toEqual({ success: false, error: 'ACCOUNT_SUSPENDED' }); });
    // A proxy or firewall 403 is not a suspension. Fall back to the cached account check.
    post.mockRejectedValueOnce({ response: { status: 403, data: {} } });
    await act(async () => { expect(await auth.login(email, 'test-only', false)).not.toEqual({ success: false, error: 'ACCOUNT_SUSPENDED' }); });
    post.mockResolvedValueOnce({ data: { access_token: 'a', refresh_token: 'issued', user: { id: 'x', email: 'other@example.org', role: 'student' } } });
    await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(false); });
    expect(revokeRefresh).toHaveBeenCalledWith('issued');
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(['en', 'ar'] as const)('requires a personal password online before enabling offline sign-in (%s)', async lang => {
  language = lang;
  const t = dictionary[lang].auth;
  const onSuccess = vi.fn();
  const id = crypto.randomUUID();
  const address = id + '@example.org';
  const root = await reload(undefined, <LoginForm onSuccess={onSuccess} />);
  const input = (id: string, value: string) => act(async () => {
    root.root.findByProps({ id }).props.onChange({ target: { value } });
  });
  const submit = () => act(async () => {
    await root.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
  });
  const rendered = () => JSON.stringify(root.toJSON());

  try {
    post.mockClear().mockRejectedValueOnce({ response: { status: 409, data: { detail: 'PASSWORD_CHANGE_REQUIRED' } } });
    await input('login-email', address);
    await input('login-password', 'temporary');
    await submit();
    expect(rendered()).toContain(t.firstTitle);
    expect(rendered()).toContain(t.newPassword);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(await identities.users.get(id)).toBeUndefined();
    expect(await identities.userSession.count()).toBe(0);
    expect(getInMemoryKey()).toBeFalsy();
    expect(sessionStorage.getItem('asala_tab_key')).toBeNull();

    await input('new-password', 'personal');
    await input('confirm-password', 'typo');
    await submit();
    expect(rendered()).toContain(t.passwordMismatch);
    await input('confirm-password', 'personal');
    vi.stubGlobal('navigator', { onLine: false });
    await submit();
    expect(rendered()).toContain(t.passwordOffline);
    expect(post).toHaveBeenCalledTimes(1);

    vi.stubGlobal('navigator', { onLine: true });
    post.mockResolvedValueOnce({ status: 204 }).mockResolvedValueOnce({ data: {
      access_token: 'new-access', refresh_token: 'new-refresh',
      user: { id, email: address, role: 'educator', status: 'active' },
    } });
    await submit();
    expect(post).toHaveBeenNthCalledWith(2, '/auth/first-password', {
      email: address, temporary_password: 'temporary', new_password: 'personal',
    });
    expect(post.mock.calls[2][0]).toBe('/auth/login');
    expect(post.mock.calls[2][1].get('password')).toBe('personal');
    expect(onSuccess).toHaveBeenCalledWith('educator');
    expect(await decryptText((await identities.users.get(id))!.offlineVerifier!)).toBe(id);
    await act(async () => auth.logout());
    vi.stubGlobal('navigator', { onLine: false });
    await act(async () => {
      expect((await auth.login(address, 'temporary', false)).success).toBe(false);
      expect(await auth.login(address, 'personal', false)).toEqual({ success: true, role: 'educator' });
    });
  } finally {
    await act(async () => root.unmount());
    language = 'en';
  }
}, 15000);

it('preserves the original offline key, verifier and session when a reset password cannot open saved work', async () => {
  const root = await reload();
  try {
    await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(true); });
    const oldKey = getInMemoryKey();
    const oldSession = await identities.userSession.get('current_session');
    const oldUser = await identities.users.get('student-1');
    const sealed = await encryptText('unsent work');
    const tabKey = sessionStorage.getItem('asala_tab_key');
    post.mockResolvedValueOnce({ data: { access_token: 'other', refresh_token: 'discard' } });
    await act(async () => {
      expect(await auth.login(email, 'recent-reset', false)).toEqual({ success: false, error: 'PASSWORD_CHANGED' });
    });
    expect(revokeRefresh).toHaveBeenCalledWith('discard');
    expect(getInMemoryKey()).toBe(oldKey);
    expect(await decryptText(sealed)).toBe('unsent work');
    expect(sessionStorage.getItem('asala_tab_key')).toBe(tabKey);
    expect(await identities.userSession.get('current_session')).toEqual(oldSession);
    expect(await identities.users.get('student-1')).toEqual(oldUser);
  } finally {
    await act(async () => root.unmount());
  }
}, 15000);
