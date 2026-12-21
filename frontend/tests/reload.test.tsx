import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, AsalaHubDatabase, db, identities, type CachedSubmission } from '@/lib/db';
import { decryptText, deriveKeyFromPassword, encryptText, getInMemoryKey, setInMemoryKey, zeroKey } from '@/lib/crypto';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LoginForm } from '@/components/auth/LoginForm';
import { dictionary, type Language } from '@/lib/dictionary';

import { confirmCourses, seedAssignment } from './studentCatalogFixture';
import { SettingsView } from '@/components/shell/SettingsView';
import { protectSubmission, queueSubmission, readSubmissions, saveDraft, seal, submissionId, unseal } from '@/lib/offline';
import { readCourseRoster } from '@/lib/roster';
import { readStudentCatalog } from '@/lib/studentCatalog';
import { readCourseAccess, readModuleState, refreshCourseAccess, saveLessonNotes } from '@/lib/courseAccess';
import { readWorkHistory } from '@/components/student/MyWork';
import { finishWorkspaceScan, holdIfUnchanged, holdStray, holdUnreadable, lockedCounts } from '@/lib/passwordRecovery';
import { syncPage } from '@/lib/sync';

vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));

let language: Language = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language] }) }));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));

const { post, get, setAuthToken, revokeRefresh } = vi.hoisted(() => ({
  post: vi.fn(), get: vi.fn(), setAuthToken: vi.fn(), revokeRefresh: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: { get, post }, endAuthSession: vi.fn(), setAuthToken, revokeRefresh }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: toast }) }));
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

it('preserves the original offline key, verifier and session when cancelling reset recovery', async () => {
  const root = await reload();
  try {
    await act(async () => { expect((await auth.login(email, 'test-only', false)).success).toBe(true); });
    const oldKey = getInMemoryKey();
    const oldSession = await identities.userSession.get('current_session');
    const oldUser = await identities.users.get('student-1');
    const sealed = await encryptText('unsent work');
    await saveLessonNotes(db, 'lesson', 'unsent work');
    const tabKey = sessionStorage.getItem('asala_tab_key');
    post.mockResolvedValueOnce({ data: { access_token: 'other', refresh_token: 'discard' } });
    await act(async () => {
      const result = await auth.login(email, 'recent-reset', false);
      if (result.success || !result.recovery) throw new Error('Expected recovery prompt');
      result.recovery.cancel();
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

async function student(child?: React.ReactNode) {
  const id = crypto.randomUUID();
  const address = id + '@example.org';
  const root = await reload(undefined, child);
  get.mockResolvedValue({ data: { id, email: address, role: 'student' } });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  const login = async (password: string) => {
    let result!: Awaited<ReturnType<typeof auth.login>>;
    await act(async () => { result = await auth.login(address, password, false); });
    return result;
  };
  expect((await login('original')).success).toBe(true);
  const answer: CachedSubmission = {
    id: await submissionId(id, 'essay'), assignmentId: 'essay', assignmentTitle: 'Essay',
    studentName: 'Student', content: 'original answer', submittedAt: new Date().toISOString(), syncStatus: 'draft',
    attachments: [{ name: 'file', type: 'text/plain', size: 3, arrayBuffer: new Uint8Array([1, 2, 3]).buffer }],
  };
  const prompt = async (password = 'replacement') => {
    const result = await login(password);
    if (result.success || !result.recovery) throw new Error('Expected recovery prompt');
    return result.recovery;
  };
  const reset = async (previous?: string, password?: string) => {
    const recovery = await prompt(password);
    await act(async () => { expect((await recovery.finish(previous)).success).toBe(true); });
  };
  return { address, id, root, login, prompt, reset, answer };
}

it('retries a wrong previous password, restores files, nested conflicts, drafts and notes and delivers once', async () => {
  const { root, id, login, prompt, answer } = await student();
  await queueSubmission(db, answer);
  const [log] = await db.transactionLogs.toArray();
  await saveDraft(db, { ...answer, id: 'draft', assignmentId: 'other', content: 'unfinished',
    encryptedConflict: await seal('nested') }, () => true);
  await db.cachedSubmissions.update(answer.id, { encryptedConflict: await seal('server copy') });
  await saveLessonNotes(db, 'lesson', 'my notes');
  const session = await identities.userSession.get('current_session');
  const recovery = await prompt();
  await act(async () => { expect((await recovery.finish('wrong')).success).toBe(false); });
  expect(await identities.userSession.get('current_session')).toEqual(session);
  expect(await db.transactionLogs.toArray()).toEqual([log]);
  await act(async () => { expect((await recovery.finish('original')).success).toBe(true); });
  const refreshed = await reload(root);
  expect(auth.user?.id).toBe(id);
  await act(async () => auth.logout());
  vi.stubGlobal('navigator', { onLine: false });
  expect((await login('original')).success).toBe(false);
  expect((await login('replacement')).success).toBe(true);
  const all = await readSubmissions();
  expect(all.find(s => s.id === answer.id)?.attachments).toEqual(answer.attachments);
  expect(await unseal(all.find(s => s.id === answer.id)?.encryptedConflict)).toBe('server copy');
  expect(all.find(s => s.id === 'draft')?.content).toBe('unfinished');
  expect(await unseal(all.find(s => s.id === 'draft')?.encryptedConflict)).toBe('nested');
  expect((await readModuleState(db, ['lesson'])).get('lesson')?.userNotes).toBe('my notes');
  vi.stubGlobal('navigator', { onLine: true });
  await act(async () => { expect(await auth.reconnect('replacement')).toBe('ok'); });
  post.mockClear().mockImplementationOnce(async (_, body) => ({ data: { results: [{
    transaction_id: log.offlineId, status: 'accepted', server_sequence: 7, submission_version: 1,
    attachment_refs: [body.transactions[0].payload.attachments[0].sha256],
  }] } }));
  await syncPage(db);
  await syncPage(db);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toMatchObject({ actor_id: id, transactions: [{ transaction_id: log.offlineId,
    payload: { content: answer.content, attachments: [{ data: 'AQID' }] } }] });
  expect((await db.transactionLogs.get(log.id!))?.status).toBe('synced');
  await act(async () => refreshed.unmount());
}, 15000);

it('keeps skipped work separate, then shows both answers without replaying the older upload', async () => {
  const { root, answer, reset } = await student();
  await queueSubmission(db, answer);
  await saveLessonNotes(db, 'lesson', 'retained');
  await reset();
  expect(await readSubmissions()).toEqual([]);
  post.mockClear();
  await syncPage(db);
  expect(post).not.toHaveBeenCalled();
  await queueSubmission(db, { ...answer, content: 'newer answer' });
  await act(async () => { expect(await auth.recoverWork('wrong')).toBe(false); });
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readSubmissions())[0].content).toBe('newer answer');
  const history = await readWorkHistory();
  expect(history.records.map(r => r.content)).toEqual(expect.arrayContaining(['original answer', 'newer answer']));
  expect(history.records.find(r => r.content === answer.content)?.attachments).toEqual(answer.attachments);
  await syncPage(db);
  expect(post.mock.calls[0][1].transactions.map((tx: any) => tx.payload.content)).toEqual(['newer answer']);
  await act(async () => root.unmount());
}, 15000);

it('preserves two skipped generations and serializes competing recoveries without Web Locks', async () => {
  const { root, answer, reset } = await student();
  await queueSubmission(db, answer);
  await reset();
  await saveLessonNotes(db, 'second', 'second note');
  await reset(undefined, 'third-password');
  await act(async () => {
    await Promise.all([auth.recoverWork('original'), auth.recoverWork('original')]);
    expect(await auth.recoverWork('replacement')).toBe(true);
  });
  expect(await db.transactionLogs.count()).toBe(1);
  expect((await readSubmissions())[0].content).toBe(answer.content);
  expect((await readModuleState(db, ['second'])).get('second')?.userNotes).toBe('second note');
  await act(async () => root.unmount());
}, 15000);

it('rejects a delayed old-tab write even after a reset with no old work', async () => {
  const { root, id, login, answer } = await student();
  const stale = new AsalaHubDatabase(id);
  stale.verifier = auth.user!.offlineVerifier;
  const sealed = await seal(answer);
  expect((await login('replacement')).success).toBe(true);
  await saveDraft(db, { ...answer, content: 'current' }, () => true);
  await expect(stale.cachedSubmissions.put({ ...answer, content: sealed })).rejects.toThrow();
  expect((await readSubmissions())[0].content).toBe('current');
  stale.close();
  await act(async () => root.unmount());
}, 15000);

it.each(['account', 'identity'])('resumes after an interrupted %s commit', async phase => {
  const { root, login, prompt, answer } = await student();
  await queueSubmission(db, answer);
  const recovery = await prompt();
  if (phase === 'identity') vi.spyOn(identities.users, 'put').mockRejectedValueOnce(new Error('quota'));
  else vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(new Error('crypto unavailable'));
  await act(async () => { expect((await recovery.finish('original')).success).toBe(false); });
  const refreshed = await reload(root);
  const retry = await login('replacement');
  if (!retry.success && retry.recovery) {
    await act(async () => { expect((await retry.recovery!.finish('original')).success).toBe(true); });
  } else expect(retry.success).toBe(true);
  expect((await readSubmissions())[0].content).toBe(answer.content);
  expect(await db.transactionLogs.count()).toBe(1);
  await act(async () => refreshed.unmount());
}, 15000);

it.each(['en', 'ar'] as const)('labels and focuses reset recovery and announces errors (%s)', async lang => {
  language = lang;
  const success = vi.fn();
  const { root, address } = await student(<LoginForm onSuccess={success} />);
  try {
    await saveLessonNotes(db, 'lesson', 'my notes');
    await act(async () => auth.logout());
    const input = (id: string, value: string) => act(async () => {
      root.root.findByProps({ id }).props.onChange({ target: { value } });
    });
    const submit = () => act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });
    await input('login-email', address);
    await input('login-password', 'replacement');
    await submit();
    const t = dictionary[lang].auth;
    expect(root.root.findByProps({ htmlFor: 'previous-password' }).children).toContain(t.previousPassword);
    expect(root.root.findByProps({ id: 'previous-password' }).props.autoFocus).toBe(true);
    expect(JSON.stringify(root.toJSON())).toContain(t.recoverLater);
    await input('previous-password', 'wrong');
    await submit();
    expect(root.root.findByProps({ role: 'alert' }).children).toContain(t.previousWrong);
    await input('previous-password', 'original');
    await submit();
    expect(success).toHaveBeenCalledWith('student');
  } finally {
    language = 'en';
    await act(async () => root.unmount());
  }
}, 15000);

it('reconnects with the unlocked old key, resets the PIN and restores the new session on reload', async () => {
  const { root, answer, login } = await student();
  await queueSubmission(db, answer);
  await act(async () => auth.logout());
  vi.stubGlobal('navigator', { onLine: false });
  await login('original');
  await act(async () => auth.setQuickPin('1234'));
  vi.stubGlobal('navigator', { onLine: true });
  await act(async () => { expect(await auth.reconnect('replacement')).toBe('ok'); });
  expect(auth.hasPinConfigured).toBe(false);
  const refreshed = await reload(root);
  expect(auth.token).toBe('access-1');
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => refreshed.unmount());
}, 15000);

it('protects the new tab session and queue from a stale key and a delayed prompt', async () => {
  const { root, id, answer, prompt } = await student();
  await queueSubmission(db, answer);
  const staleKey = getInMemoryKey()!;
  const stale = await prompt('intermediate');
  const latest = await prompt('latest');
  await act(async () => { expect((await latest.finish('original')).success).toBe(true); });
  const saved = await identities.userSession.get('current_session');
  const current = getInMemoryKey()!;
  const logs = await db.transactionLogs.toArray();
  await act(async () => { expect((await stale.finish()).success).toBe(false); });
  expect((await db.users.get(id))?.offlineVerifier).toBe(saved?.user.offlineVerifier);
  setInMemoryKey(staleKey);
  await expect(saveDraft(db, answer, () => true)).rejects.toThrow();
  await act(async () => {
    window.dispatchEvent(new CustomEvent('asala:tokens-rotated', {
      detail: { accessToken: 'late', refreshToken: 'late-refresh' },
    }));
    await new Promise(resolve => setTimeout(resolve, 40));
  });
  await syncPage(db).catch(() => undefined);
  expect(await db.transactionLogs.toArray()).toEqual(logs);
  expect(await identities.userSession.get('current_session')).toEqual(saved);
  setInMemoryKey(current);
  await act(async () => root.unmount());
}, 15000);

it('upgrades an account with no local marker offline and repairs a malformed verifier online', async () => {
  const { root, id, answer, login } = await student();
  await db.users.delete(id);
  await act(async () => auth.logout());
  vi.stubGlobal('navigator', { onLine: false });
  expect((await login('original')).success).toBe(true);
  await queueSubmission(db, answer);
  await act(async () => auth.logout());
  await identities.users.update(id, { offlineVerifier: id });
  expect((await login('wrong')).success).toBe(false);
  vi.stubGlobal('navigator', { onLine: true });
  expect((await login('original')).success).toBe(true);
  expect((await identities.users.get(id))?.offlineVerifier).toMatch(/^enc:/);
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => root.unmount());
}, 15000);

it('rolls back a partially rotated queue when encryption fails and retries with mixed keys', async () => {
  const { root, answer, prompt, reset, address } = await student();
  await queueSubmission(db, answer);
  const key = await deriveKeyFromPassword('replacement', undefined, address);
  await db.privateCache.put({ id: 'module-state:lesson', sealed: await encryptText('{"userNotes":"mixed"}', key) });
  const logs = await db.transactionLogs.toArray();
  const snapshots = await db.cachedSubmissions.toArray();
  const recovery = await prompt();
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(encrypt)
    .mockImplementationOnce(encrypt).mockRejectedValueOnce(new Error('quota'));
  await act(async () => { expect((await recovery.finish('original')).success).toBe(false); });
  spy.mockRestore();
  expect(await db.transactionLogs.toArray()).toEqual(logs);
  expect(await db.cachedSubmissions.toArray()).toEqual(snapshots);
  await reset('original');
  expect((await readModuleState(db, ['lesson'])).get('lesson')?.userNotes).toBe('mixed');
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => root.unmount());
}, 15000);

it('holds an older upload behind a newer locked draft across two skips', async () => {
  const { root, answer, reset } = await student();
  await queueSubmission(db, answer);
  const [log] = await db.transactionLogs.toArray();
  await reset();
  expect(await lockedCounts(db)).toMatchObject({ pending: 1, submissions: 1 });
  await saveDraft(db, { ...answer, content: 'second draft' }, () => true);
  await reset(undefined, 'third-password');
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  post.mockClear();
  await syncPage(db);
  expect(post).not.toHaveBeenCalled();
  await act(async () => { expect(await auth.recoverWork('replacement')).toBe(true); });
  expect((await readSubmissions())[0].content).toBe('second draft');
  expect((await readWorkHistory()).records.some(r => r.content === answer.content)).toBe(true);
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(log.offlineId);
  await act(async () => root.unmount());
}, 15000);

it('keeps literal answer text starting with enc: and uses a Web Lock for recovery', async () => {
  const { root, answer, reset } = await student();
  const request = vi.fn(async (_name, task) => task());
  vi.stubGlobal('navigator', { onLine: true, locks: { request } });
  await queueSubmission(db, { ...answer, content: 'enc: literal text' });
  await reset('original');
  expect(request).toHaveBeenCalled();
  expect((await readSubmissions())[0].content).toBe('enc: literal text');
  await act(async () => root.unmount());
}, 15000);

it('can finish a skipped reset offline after the identity commit fails', async () => {
  const { root, answer, login, prompt } = await student();
  await queueSubmission(db, answer);
  const [old] = await db.transactionLogs.toArray();
  const recovery = await prompt();
  vi.spyOn(identities.userSession, 'put').mockRejectedValueOnce(new Error('interrupted'));
  await act(async () => { expect((await recovery.finish()).success).toBe(false); });
  const refreshed = await reload(root);
  expect(auth.user).toBeNull();
  vi.stubGlobal('navigator', { onLine: false });
  expect((await login('replacement')).success).toBe(true);
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(old.payload.sealed);
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await db.transactionLogs.toArray())[0].offlineId).toBe(old.offlineId);
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => refreshed.unmount());
}, 15000);

it('keeps the latest lesson notes and makes earlier notes reviewable after a skip', async () => {
  const { root, reset } = await student();
  await saveLessonNotes(db, 'lesson', 'earlier notes');
  await reset();
  await saveLessonNotes(db, 'lesson', 'current notes');
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readModuleState(db, ['lesson'])).get('lesson')?.userNotes).toBe('current notes');
  expect((await readWorkHistory()).notes).toContain('earlier notes');
  await act(async () => root.unmount());
}, 15000);

it('rotates a legacy double seal and preserves authenticated access and roster entries', async () => {
  const { root, reset, id } = await student();
  const snapshot = await confirmCourses('prepare');
  await saveLessonNotes(db, 'lesson', 'unsent');
  await db.privateCache.bulkPut([
    { id: 'course-roster:course', sealed: await seal({ actor: id, data: { course_id: 'course', total: 0 } }) },
    { id: 'legacy', sealed: await seal(await seal('legacy text')) },
  ]);
  await reset('original');
  expect((await readCourseAccess(db))?.actor_id).toBe(id);
  expect(await readCourseAccess(db)).toEqual(snapshot);
  expect((await readCourseRoster(db, 'course'))?.total).toBe(0);
  expect(await unseal(await unseal((await db.privateCache.get('legacy'))?.sealed))).toBe('legacy text');
  await act(async () => root.unmount());
}, 15000);

it('review: detects stray old-key rows on a matching login and recovers them alongside current work', async () => {
  const { root, login, answer } = await student();
  await queueSubmission(db, answer);
  await saveLessonNotes(db, 'late', 'late notes');
  const [log] = await db.transactionLogs.toArray();
  const [old] = await db.cachedSubmissions.toArray();
  const [note] = await db.privateCache.toArray();
  await db.transactionLogs.clear();
  await db.cachedSubmissions.clear();
  await db.privateCache.clear();
  expect((await login('replacement')).success).toBe(true);
  await saveDraft(db, { ...answer, id: 'current', content: 'new work' }, () => true);
  // An older build can put the original ciphertext back without participating in the guard.
  await db.cachedSubmissions.put(old);
  await db.transactionLogs.put(log);
  await db.privateCache.put(note);
  expect((await login('replacement')).success).toBe(true);
  expect((await readSubmissions()).map(row => row.content)).toEqual(['new work']);
  expect((await lockedCounts(db)).locked).toBeGreaterThan(0);
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readSubmissions()).map(row => row.content).sort()).toEqual(['new work', answer.content]);
  expect((await db.transactionLogs.get(log.id!))?.offlineId).toBe(log.offlineId);
  expect((await readModuleState(db, ['late'])).get('late')?.userNotes).toBe('late notes');
  await act(async () => root.unmount());
});

it('review: recovers a stray draft directly before a reader has noticed it', async () => {
  const { root, login, answer } = await student();
  const old = await protectSubmission(answer);
  await login('replacement');
  await db.cachedSubmissions.put(old);
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => root.unmount());
});

it('review: a late old-key draft survives a new edit at the same ID', async () => {
  const { root, login, answer } = await student();
  const old = await protectSubmission(answer);
  await login('replacement');
  await db.cachedSubmissions.put(old);
  await saveDraft(db, { ...answer, content: 'new edit' }, () => true);
  expect((await lockedCounts(db)).locked).toBeGreaterThan(0);
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readWorkHistory()).records.map(row => row.content).sort()).toEqual(['new edit', answer.content]);
  await act(async () => root.unmount());
});

it('review: adopts a new server role online and remembers it offline without losing the draft', async () => {
  const { root, id, address, login, answer } = await student();
  await saveDraft(db, answer, () => true);
  get.mockResolvedValue({ data: { id, email: address, role: 'educator' } });
  expect(await login('original')).toEqual({ success: true, role: 'educator' });
  await act(async () => auth.logout());
  vi.stubGlobal('navigator', { onLine: false });
  expect(await login('original')).toEqual({ success: true, role: 'educator' });
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => root.unmount());
});

it.each([true, false])('review: uses the original email salt after an email change (skip %s)', async skip => {
  const { root, id, answer } = await student();
  await queueSubmission(db, answer);
  const email = 'renamed-' + id + '@example.org';
  get.mockResolvedValue({ data: { id, email, role: 'student' } });
  await act(async () => {
    const result = await auth.login(email, 'replacement', false);
    if (result.success || !result.recovery) throw new Error('Expected recovery after email change');
    expect((await result.recovery.finish(skip ? undefined : 'original')).success).toBe(true);
  });
  await act(async () => auth.logout());
  vi.stubGlobal('navigator', { onLine: false });
  await act(async () => { expect((await auth.login(email, 'replacement', false)).success).toBe(true); });
  if (skip) await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readSubmissions())[0].content).toBe(answer.content);
  await act(async () => root.unmount());
});

it('review: isolates a foreign log without blocking rotation or later recovery', async () => {
  const { root, login, reset, answer } = await student();
  await queueSubmission(db, answer);
  const [log] = await db.transactionLogs.toArray();
  await db.transactionLogs.update(log.id!, { ownerId: 'someone-else' });
  await db.cachedSubmissions.clear();
  expect((await login('replacement')).success).toBe(true);
  expect(await db.transactionLogs.count()).toBe(0);
  await saveLessonNotes(db, 'second', 'secret');
  await reset(undefined, 'third-password');
  await act(async () => { expect(await auth.recoverWork('replacement')).toBe(true); });
  expect(await db.transactionLogs.count()).toBe(0);
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(log.payload.sealed);
  expect((await lockedCounts(db)).locked).toBe(0);
  await act(async () => root.unmount());
});

it('review: access, roster and delivered copies alone need no prompt or warning', async () => {
  const { root, login, answer } = await student();
  await confirmCourses('prepare');
  await db.privateCache.put({ id: 'course-roster:one', sealed: await seal({ students: [] }) });
  await queueSubmission(db, answer);
  const [log] = await db.transactionLogs.toArray();
  await db.transactionLogs.update(log.id!, { status: 'synced' });
  await db.cachedSubmissions.update(answer.id, { syncStatus: 'synced', pendingId: undefined, serverSeqNum: 1 });
  expect((await login('replacement')).success).toBe(true);
  expect(await lockedCounts(db)).toMatchObject({ locked: 0, pending: 0 });
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(log.payload.sealed);
  await act(async () => root.unmount());
});

it('review: synced conflict and unsent edit metadata still require recovery', async () => {
  const { root, reset, answer } = await student();
  await db.cachedSubmissions.bulkPut([
    { ...await protectSubmission({ ...answer, syncStatus: 'synced' }), encryptedConflict: await seal('conflict') },
    { ...await protectSubmission({ ...answer, id: 'edit', syncStatus: 'synced' }), pendingId: 'edit-id' },
  ]);
  await reset();
  expect(await lockedCounts(db)).toMatchObject({ submissions: 2, pending: 2 });
  await act(async () => root.unmount());
});

it('review: a rehydrated graded answer stays a single delivered record after recovery', async () => {
  const { root, reset, answer } = await student();
  await saveLessonNotes(db, 'lesson', 'unsent');
  const graded: CachedSubmission = { ...answer, syncStatus: 'synced', gradeStatus: 'graded', score: 90, version: 2 };
  await db.cachedSubmissions.put(await protectSubmission(graded));
  await reset();
  await db.cachedSubmissions.put(await protectSubmission({ ...graded, score: 95, version: 3 }));
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  const history = await readWorkHistory();
  expect(history.records).toHaveLength(1);
  expect(history.records[0]).toMatchObject({ score: 95, syncStatus: 'synced' });
  await act(async () => root.unmount());
});

async function recoverCollisions(child?: React.ReactNode) {
  const { root, reset, answer } = await student(child);
  await queueSubmission(db, answer);
  await saveLessonNotes(db, 'lesson', 'original notes');
  await reset();
  await saveDraft(db, { ...answer, content: 'current' }, () => true);
  await saveLessonNotes(db, 'lesson', 'current notes');
  toast.mockClear();
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  return { root, reset };
}

it('review: warns about the two older unsent copies in Settings without double-counting the upload', async () => {
  const { root } = await recoverCollisions(<SettingsView />);
  await act(async () => root.root.findAllByType('button').find(b => b.findAllByType('span').some(el => el.children.includes('Device Storage & Privacy')))!.props.onClick());
  await act(async () => root.root.findAllByType('button').find(b => b.props.onClick?.name === 'openClearConfirm')!.props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(dictionary.en.ui.clearData.pendingWarning.replace('{count}', '2'));
  await act(async () => root.unmount());
});

it('review: review-only work retains its classification across another reset', async () => {
  const { root, reset } = await recoverCollisions();
  await db.cachedSubmissions.clear();
  await db.privateCache.delete('module-state:lesson');
  await reset(undefined, 'third-password');
  expect(await lockedCounts(db)).toMatchObject({ pending: 2, submissions: 1 });
  await act(async () => root.unmount());
});

it.each(['en', 'ar'] as const)('review: tells the student where to review the earlier answer (%s)', async lang => {
  language = lang;
  const { root } = await recoverCollisions();
  try {
    expect(toast).toHaveBeenCalledWith(dictionary[lang].auth.reviewRecovered, 'warning');
  } finally {
    await act(async () => root.unmount());
    language = 'en';
  }
});

it('review: a full-device rotation retries by keeping original ciphertext locked', async () => {
  const { root, prompt, answer } = await student();
  await queueSubmission(db, answer);
  const [old] = await db.transactionLogs.toArray();
  const recovery = await prompt();
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('storage full', 'QuotaExceededError');
  });
  try {
    await act(async () => { expect((await recovery.finish('original')).success).toBe(true); });
    expect(JSON.stringify(await db.privateCache.toArray())).toContain(old.payload.sealed);
    expect((await lockedCounts(db)).pending).toBe(1);
  } finally {
    put.mockRestore();
    await act(async () => root.unmount());
  }
});

it('review: a late note does not hide readable notes or get replaced by the next edit', async () => {
  const { root, login } = await student();
  await saveLessonNotes(db, 'late', 'old text');
  const [late] = await db.privateCache.toArray();
  await db.privateCache.clear();
  await login('replacement');
  await saveLessonNotes(db, 'current', 'readable');
  await db.privateCache.put(late);
  expect((await readModuleState(db, ['late', 'current'])).get('current')?.userNotes).toBe('readable');
  await saveLessonNotes(db, 'late', 'new text');
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect((await readWorkHistory()).notes).toContain('old text');
  expect((await readModuleState(db, ['late'])).get('late')?.userNotes).toBe('new text');
  await act(async () => root.unmount());
});

it('review: discovers a stray conflict even when the answer itself opens', async () => {
  const { root, login, answer } = await student();
  const conflict = await seal('older conflict');
  await login('replacement');
  await db.cachedSubmissions.put({ ...await protectSubmission({ ...answer, syncStatus: 'synced' }),
    encryptedConflict: conflict });
  await finishWorkspaceScan(db);
  expect((await lockedCounts(db)).submissions).toBe(1);
  await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
  expect(await unseal((await readSubmissions())[0].encryptedConflict)).toBe('older conflict');
  await act(async () => root.unmount());
});

it('review: late access and roster caches do not grant access or prevent a fresh confirmation', async () => {
  const { root, login, id } = await student();
  const snapshot = await confirmCourses('prepare');
  await db.privateCache.put({ id: 'course-roster:c', sealed: await seal({ actor: id, data: { course_id: 'c' } }) });
  const rows = await db.privateCache.toArray();
  await db.privateCache.clear();
  await login('replacement');
  await db.privateCache.bulkPut(rows);
  await finishWorkspaceScan(db);
  expect((await lockedCounts(db)).locked).toBe(0);
  const manifest = rows.find(row => row.id === 'course-access')!;
  await expectClosed(manifest);
  await expect(readCourseRoster(db, 'c')).rejects.toThrow();
  get.mockResolvedValueOnce({ data: snapshot });
  expect((await refreshCourseAccess(db, 'student')).changed).toBe(true);
  expect((await readCourseAccess(db))?.actor_id).toBe(id);
  expect(await readCourseRoster(db, 'c')).toBeUndefined();
  const held = JSON.stringify(await db.privateCache.toArray());
  expect(held).toContain(rows.find(row => row.id === 'course-roster:c')!.sealed);
  expect(held).not.toContain(manifest.sealed);
  await act(async () => root.unmount());
});

it('review: keeps an unresolved edit inside a delivered snapshot discoverable', async () => {
  const { root, reset, answer } = await student();
  await db.cachedSubmissions.put(await protectSubmission({ ...answer, syncStatus: 'synced',
    deviceConflictDrafts: [{ id: 'local', timestamp: answer.submittedAt, content: 'unsent', wordCount: 1, sizeKb: 1 }] }));
  await reset();
  expect((await lockedCounts(db)).submissions).toBe(1);
  await act(async () => root.unmount());
});

it('review: counts existing review-only rows saved with the earlier cache prefix', async () => {
  const { root, answer } = await student();
  const row = await protectSubmission(answer);
  const old = { id: 'recovery:locked:cache:1', order: 1, generation: 1, kind: 'submission',
    state: 'locked', reviewOnly: true, row };
  const note = { id: 'recovery:review:2', order: 2, generation: 1, kind: 'cache',
    state: 'review', row: { id: 'module-state:one', sealed: await seal({ userNotes: 'kept' }) } };
  await db.table('privateCache').bulkAdd([old, note]);
  expect(await lockedCounts(db)).toMatchObject({ locked: 1, submissions: 1, review: 1 });
  expect(await db.privateCache.get(old.id)).toEqual(old);
  expect(await db.privateCache.get(note.id)).toEqual(note);
  await act(async () => root.unmount());
});

async function archiveCurrentAnswer() {
  const setup = await student();
  await queueSubmission(db, setup.answer);
  const [log] = await db.transactionLogs.toArray();
  const [snapshot] = await db.cachedSubmissions.toArray();
  await db.transaction('rw', [db.privateCache, db.transactionLogs, db.cachedSubmissions], async () => {
    await db.transactionLogs.clear();
    await db.cachedSubmissions.clear();
    const shared = { generation: 1, state: 'locked' };
    const prefix = 'recovery:locked:submission:' + log.offlineId + ':';
    await db.table('privateCache').bulkAdd([
      { ...shared, id: prefix + '1', order: 1, kind: 'log', row: log },
      { ...shared, id: prefix + '2', order: 2, kind: 'submission', row: snapshot },
    ]);
  });
  return { ...setup, log, snapshot };
}

it('scan: activation automatically releases held rows the current key opens', async () => {
  const { root, login, log, snapshot } = await archiveCurrentAnswer();
  expect((await login('original')).success).toBe(true);
  await vi.waitFor(async () => expect(await db.transactionLogs.toArray()).toEqual([log]));
  expect(await db.cachedSubmissions.toArray()).toEqual([snapshot]);
  expect((await lockedCounts(db)).locked).toBe(0);
  await act(async () => root.unmount());
});

it('scan: an unrelated previous password cannot roll back an active-key restore', async () => {
  const { root, log, snapshot } = await archiveCurrentAnswer();
  await act(async () => { await auth.recoverWork('does-not-match'); });
  expect(await db.transactionLogs.toArray()).toEqual([log]);
  expect(await db.cachedSubmissions.toArray()).toEqual([snapshot]);
  await act(async () => root.unmount());
});

it('scan: auto-release keeps an older answer for review behind a newer draft', async () => {
  const { root, answer, login } = await archiveCurrentAnswer();
  await saveDraft(db, { ...answer, content: 'current' }, () => true);
  await login('original');
  await vi.waitFor(async () => expect((await lockedCounts(db)).review).toBe(1));
  expect((await readSubmissions())[0].content).toBe('current');
  expect(await db.transactionLogs.count()).toBe(0);
  expect((await readWorkHistory()).records.map(r => r.content).sort()).toEqual(['current', answer.content]);
  await act(async () => root.unmount());
});

it('scan: a transient decrypt error does not replace lesson completion or move the note', async () => {
  const { root } = await student();
  const id = 'module-state:lesson';
  await db.privateCache.put({ id, sealed: await seal({ isCompleted: true, userNotes: 'first' }) });
  await finishWorkspaceScan(db);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(() => Promise.reject(new Error('busy')));
  await saveLessonNotes(db, 'lesson', 'second');
  expect((await readModuleState(db, ['lesson'])).get('lesson')).toEqual({ isCompleted: true, userNotes: 'second' });
  expect(await db.privateCache.count()).toBe(1);
  await act(async () => root.unmount());
});

it('scan: rotation handles an immediately rejected native promise midway through multiple logs', async () => {
  const { root, answer, prompt } = await student();
  for (let i = 0; i < 3; i++)
    await queueSubmission(db, { ...answer, id: 'answer-' + i, content: String(i).repeat(18000) });
  const recovery = await prompt();
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  const native = Promise;
  let large = 0;
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((algorithm, key, bytes) => {
    if (bytes.byteLength > 16000 && ++large === 2) return native.reject(new Error('busy'));
    return original(algorithm, key, bytes);
  });
  await act(async () => { expect((await recovery.finish('original')).success).toBe(true); });
  expect(large).toBeGreaterThan(2);
  expect(await db.transactionLogs.count()).toBe(3);
  expect(await db.cachedSubmissions.count()).toBe(3);
  expect((await lockedCounts(db)).locked).toBe(0);
  await act(async () => root.unmount());
});

it('scan: a blocked old-key check allows a newer write and cannot archive its replacement', async () => {
  const { root, answer, login } = await student();
  const late = await protectSubmission({ ...answer, content: 'x'.repeat(20000) });
  await login('replacement');
  const fresh = await protectSubmission({ ...answer, content: 'current' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (algorithm, key, bytes) => {
    if (bytes.byteLength > 15000) { started = true; await gate; }
    return original(algorithm, key, bytes);
  });
  await db.cachedSubmissions.put(late);
  const reading = finishWorkspaceScan(db);
  try {
    await vi.waitFor(() => expect(started).toBe(true));
    let finished = false;
    const write = db.cachedSubmissions.put(fresh).then(() => { finished = true; });
    await vi.waitFor(() => expect(finished).toBe(true), { timeout: 350 });
    await write;
  } finally {
    release();
    await reading;
    await act(async () => root.unmount());
  }
  expect(await db.cachedSubmissions.get(answer.id)).toEqual(fresh);
  expect(await db.privateCache.count()).toBe(0);
});

it('scan: counts return while a large decrypt is stalled and activation retries one transient failure', async () => {
  const { root, answer } = await student();
  const snapshot = await protectSubmission({ ...answer, content: 'A'.repeat(20000) });
  const native = Promise;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  let attempts = 0;
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((algorithm, key, bytes) => {
    if (bytes.byteLength < 16000) return decrypt(algorithm, key, bytes);
    if (++attempts === 1) return native.reject(new Error('busy'));
    return gate.then(() => decrypt(algorithm, key, bytes));
  });
  try {
    await db.cachedSubmissions.put(snapshot);
    await vi.waitFor(() => expect(attempts).toBe(2));
    let counted = false;
    const result = lockedCounts(db).then(counts => { counted = counts.locked === 0; });
    await vi.waitFor(() => expect(counted).toBe(true), { timeout: 300 });
    await result;
    release();
    expect(await db.cachedSubmissions.get(snapshot.id)).toEqual(snapshot);
    expect(await db.privateCache.count()).toBe(0);
  } finally {
    release();
    await act(async () => root.unmount());
  }
});

it('scan: a damaged held upload that cannot decode stays out of the queue after reactivation', async () => {
  const { root, login, answer } = await student();
  await queueSubmission(db, answer);
  const [log] = await db.transactionLogs.toArray();
  await db.transactionLogs.clear();
  await db.cachedSubmissions.clear();
  const bad = { ...log, payload: { sealed: await seal({ file: { __asalaBytes: '!' } }) } };
  const record = { id: 'recovery:locked:submission:' + log.offlineId + ':1', order: 1,
    generation: 1, state: 'locked', kind: 'log', row: bad };
  await db.table('privateCache').put(record);
  await login('original');
  await finishWorkspaceScan(db);
  expect((await lockedCounts(db)).locked).toBe(1);
  expect(await db.transactionLogs.count()).toBe(0);
  expect(await db.privateCache.get(record.id)).toEqual(record);
  await act(async () => root.unmount());
});

it('scan: a large auto-restored upload is checked only once in the new activation', async () => {
  const { root, login, log } = await archiveCurrentAnswer();
  const id = 'recovery:locked:submission:' + log.offlineId + ':1';
  const sealed = await seal({ content: 'a'.repeat(200000) });
  await db.table('privateCache').update(id, { row: { ...log, payload: { sealed } } });
  await finishWorkspaceScan(db);
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  let checks = 0;
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((algorithm, key, bytes) => {
    if (bytes.byteLength > 150000) checks++;
    return decrypt(algorithm, key, bytes);
  });
  await login('original');
  await finishWorkspaceScan(db);
  expect((await db.transactionLogs.get(log.id!))?.payload.sealed).toBe(sealed);
  expect(checks).toBe(1);
  await act(async () => root.unmount());
});

async function expectClosed(row: { id: string; sealed: string }) {
  expect(await db.privateCache.get('course-access')).toEqual(row);
  await expect(db.transaction('r', db.privateCache, () => readCourseAccess(db))).rejects.toThrow();
  await expect(readCourseAccess(db)).rejects.toThrow();
  await expect(readStudentCatalog(db)).rejects.toThrow();
  expect(await db.privateCache.get('course-access')).toEqual(row);
}

async function unreadableAccess() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { id: 'course-access', sealed: await encryptText(JSON.stringify({ actor_id: db.ownerId }), key) };
}

it('access: scans leave the unreadable manifest in place without decrypting it or counting it', async () => {
  const { root, login } = await student();
  try {
    await confirmCourses('prepare');
    const row = (await db.privateCache.get('course-access'))!;
    expect((await login('replacement')).success).toBe(true);
    await finishWorkspaceScan(db);
    const spy = vi.spyOn(crypto.subtle, 'decrypt');
    await db.privateCache.put(row);
    await finishWorkspaceScan(db);
    await db.privateCache.put(row);
    await finishWorkspaceScan(db);
    expect(spy).not.toHaveBeenCalled();
    expect(await lockedCounts(db)).toMatchObject({ locked: 0, pending: 0, review: 0 });
    expect(await db.privateCache.count()).toBe(1);
    await expectClosed(row);
  } finally { await act(async () => root.unmount()); }
});

it('access: skip and a wrong previous password keep courses closed until deferred recovery', async () => {
  const { root, answer, reset } = await student();
  try {
    await saveDraft(db, answer, () => true);
    const snapshot = await confirmCourses('prepare');
    const row = (await db.privateCache.get('course-access'))!;
    await reset();
    await finishWorkspaceScan(db);
    expect((await lockedCounts(db)).locked).toBe(1);
    await expectClosed(row);
    await act(async () => { expect(await auth.recoverWork('wrong')).toBe(false); });
    await expectClosed(row);
    await act(async () => { expect(await auth.recoverWork('original')).toBe(true); });
    expect(await readCourseAccess(db)).toEqual(snapshot);
    expect((await db.privateCache.get(row.id))?.sealed).not.toBe(row.sealed);
    expect((await lockedCounts(db)).locked).toBe(0);
  } finally { await act(async () => root.unmount()); }
});

it('access: a partial previous key recovers the draft but cannot remove a differently sealed manifest', async () => {
  const { root, answer, reset } = await student();
  try {
    await saveDraft(db, answer, () => true);
    const row = await unreadableAccess();
    await db.privateCache.put(row);
    await reset('original');
    expect((await readSubmissions())[0].content).toBe(answer.content);
    expect((await lockedCounts(db)).locked).toBe(0);
    await expectClosed(row);
  } finally { await act(async () => root.unmount()); }
});

it.each(['reader', 'writer', 'direct'])('access: the %s hold path cannot remove course-access', async path => {
  const { root } = await student();
  try {
    const row = await unreadableAccess();
    const work = { kind: 'cache', row } as const;
    await db.privateCache.put(row);
    if (path === 'reader') await holdIfUnchanged(db, work);
    else await db.transaction('rw', db.privateCache, async () => {
      if (path === 'writer') await holdUnreadable(db, work);
      else await holdStray(db, work);
    });
    await finishWorkspaceScan(db);
    expect(await db.privateCache.toArray()).toEqual([row]);
    expect((await lockedCounts(db)).locked).toBe(0);
  } finally { await act(async () => root.unmount()); }
});

it('access: an archived grant can never replace an unreadable active manifest', async () => {
  const { root, login } = await student();
  try {
    await confirmCourses('prepare');
    const saved = await db.privateCache.get('course-access');
    const row = await unreadableAccess();
    await db.privateCache.put(row);
    await db.table('privateCache').put({ id: 'recovery:locked:cache::1', kind: 'cache',
      row: saved, order: 1, generation: 1, state: 'locked' });
    await login('original');
    await finishWorkspaceScan(db);
    await expectClosed(row);
    expect((await lockedCounts(db)).locked).toBe(0);
    expect(JSON.stringify(await db.privateCache.toArray())).toContain(saved!.sealed);
  } finally { await act(async () => root.unmount()); }
});

it('access: only a verified refresh reopens the courses granted by the server', async () => {
  const { root } = await student();
  try {
    await seedAssignment('allowed', 'one');
    await seedAssignment('denied', 'two');
    const snapshot = await confirmCourses('enforce', [
      { id: 'one', educator_name: 'Teacher', cohorts: [{ id: 'group', name: 'Class' }] },
    ]);
    const row = await unreadableAccess();
    await db.privateCache.put(row);
    get.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { ...snapshot, courses: [] } })
      .mockResolvedValueOnce({ data: snapshot });
    for (let i = 0; i < 2; i++) {
      await expect(refreshCourseAccess(db, 'student')).rejects.toThrow();
      await expectClosed(row);
      expect(await db.cachedModules.count()).toBe(2);
    }
    expect((await refreshCourseAccess(db, 'student')).changed).toBe(true);
    expect((await db.privateCache.get(row.id))?.sealed).not.toBe(row.sealed);
    expect((await readStudentCatalog(db)).courses.map(c => c.id)).toEqual(['one']);
    expect((await readStudentCatalog(db)).modules.map(m => m.id)).toEqual(['allowed']);
    expect((await lockedCounts(db)).locked).toBe(0);
  } finally { await act(async () => root.unmount()); }
});

it('access: a stored snapshot with a bad revision fails closed even if its ciphertext opens', async () => {
  const { root } = await student();
  try {
    const snapshot = await confirmCourses('prepare');
    const row = { id: 'course-access', sealed: await seal({ ...snapshot, revision: 'incorrect' }) };
    await db.privateCache.put(row);
    await expectClosed(row);
  } finally { await act(async () => root.unmount()); }
});
