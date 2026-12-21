import { confirmCourses, seedAssignment } from './studentCatalogFixture';
import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { activateAccount, AsalaHubDatabase, db, identities, type CachedSubmission, type TransactionLogItem } from '@/lib/db';
import { Header } from '@/components/shell/Header';
import { encryptText, setInMemoryKey, zeroKey } from '@/lib/crypto';
import { canPrintReceipt, enqueue, openSubmissionForEditing, queueSubmission, readSubmissions, saveDraft, submissionId, unseal } from '@/lib/offline';
import { makeDue, nextDue, retryItem, syncPage } from '@/lib/sync';
import { classifyFailure, syncErrorText } from '@/lib/syncErrors';
import { rehydrateStorage } from '@/lib/rehydrate';
import { dictionary } from '@/lib/dictionary';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { SyncProvider, useSync } from '@/context/SyncContext';
import { AssignmentWorkspace } from '@/components/student/AssignmentWorkspace';
import type { SyncTransactionInDTO } from '@/types/api';

const { post, get, toast, revoke } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), toast: vi.fn(), revoke: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get, post }, endAuthSession: vi.fn(), setAuthToken: vi.fn(), revokeRefresh: revoke }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHtml: (value: string) => value }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: toast }) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: dictionary.en }) }));
vi.mock('@/hooks/useIdleTimer', () => ({ useIdleTimer: () => ({ updateLastActive: vi.fn() }) }));
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
const modal = vi.hoisted(() => vi.fn(() => null));
vi.mock('@/components/ui/SystemModal', () => ({ SystemModal: modal }));
vi.mock('@radix-ui/react-dropdown-menu', () => ({ Root: () => null, Trigger: () => null, Portal: () => null,
  Content: () => null, Item: () => null }));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@/components/auth/ReAuthModal', () => ({ ReAuthModal: () => null }));

const now = () => new Date().toISOString();
const submission = (id = crypto.randomUUID() as string): CachedSubmission => ({
  id, assignmentId: 'work', assignmentTitle: 'Essay', studentName: 'Student', content: 'private answer',
  submittedAt: now(), syncStatus: 'draft', draftHistory: [{ id: '1', timestamp: now(), content: 'draft secret',
    wordCount: 2, sizeKb: 1 }],
});
const item = (): TransactionLogItem => ({ offlineId: crypto.randomUUID(), action: 'UPDATE_COURSE',
  entityId: crypto.randomUUID(), entityType: 'course', payload: { title: 'Test' }, timestamp: now(), status: 'pending' });
const receipt = (tx: SyncTransactionInDTO) => ({
  transaction_id: tx.transaction_id, status: 'accepted', server_sequence: 18, submission_version: 1,
  attachment_refs: tx.payload.attachments?.map((a: { sha256: string }) => a.sha256),
});
const accept = async (_path: string, body: { transactions: SyncTransactionInDTO[] }) =>
  ({ data: { results: body.transactions.map(receipt) } });
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  for (const key of ['localStorage', 'sessionStorage']) {
    const map = new Map();
    vi.stubGlobal(key, { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v),
      key: (i: number) => [...map.keys()][i], removeItem: (k: string) => map.delete(k),
      get length() { return map.size; } });
  }
  get.mockReset().mockResolvedValue({ data: [] });
  post.mockReset().mockImplementation(accept);
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
});

afterEach(async () => {
  zeroKey();
  activateAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('rolls back cache and log together on a failed insert and ignores a late draft', async () => {
  const sub = submission();
  await saveDraft(db, sub, () => true);
  vi.spyOn(db.transactionLogs, 'add').mockRejectedValueOnce(new Error('full'));
  await expect(queueSubmission(db, sub)).rejects.toThrow('full');
  expect(await db.transactionLogs.count()).toBe(0);
  expect((await readSubmissions())[0].syncStatus).toBe('draft');
  await queueSubmission(db, sub);
  await saveDraft(db, { ...sub, content: 'late' }, () => false);
  expect((await readSubmissions())[0].syncStatus).toBe('pending');
  const raw = JSON.stringify([await db.transactionLogs.toArray(), await db.cachedSubmissions.toArray()]);
  expect(raw).not.toContain('private answer');
  expect(raw).not.toContain('draft secret');
  zeroKey();
  await expect(queueSubmission(db, sub)).rejects.toThrow('Locked');
});

it('requires matching file digests and replays the same ID after an incomplete acknowledgement', async () => {
  const sub = submission();
  sub.attachments = [{ name: 'essay', type: 'text/plain', size: 3, arrayBuffer: new Uint8Array([1, 2, 3]).buffer }];
  await queueSubmission(db, sub);
  post.mockImplementationOnce(async (_, body) => ({ data: { results: [
    { ...receipt(body.transactions[0]), attachment_refs: [] },
  ] } }));
  await syncPage(db);
  const log = (await db.transactionLogs.toArray())[0];
  expect(log.status).toBe('pending');
  expect(canPrintReceipt((await readSubmissions())[0])).toBe(false);
  expect(canPrintReceipt({ ...sub, syncStatus: 'synced' })).toBe(false);
  expect(post.mock.calls[0][1].transactions[0].payload.attachments[0].data).toBe('AQID');
  await retryItem(db, log);
  await syncPage(db);
  expect(post.mock.calls[1][1].transactions[0].transaction_id).toBe(log.offlineId);
  expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'synced', serverSeqNum: 18 });
  expect(canPrintReceipt((await readSubmissions())[0])).toBe(true);
});

it('keeps missing, duplicate and malformed results retryable and surfaces an outdated server and rejection', async () => {
  for (let i = 0; i < 6; i++) await enqueue(db, item());
  post.mockImplementationOnce(async (_, { transactions: t }) => ({ data: { results: [
    { ...receipt(t[0]), status: 'unsupported_schema_version' },
    { ...receipt(t[1]), status: 'rejected' }, receipt(t[2]), receipt(t[2]),
    { ...receipt(t[3]), server_sequence: null }, receipt(t[4]),
  ] } }));
  expect(await syncPage(db)).toBe('server_outdated');
  const logs = await db.transactionLogs.toArray();
  expect(logs.map(l => l.status)).toEqual(['pending', 'failed', 'pending', 'pending', 'synced', 'pending']);
  // The newest schema was refused, so the server is behind: wait for it instead of failing the work.
  expect(logs[0].errorMessage).toBe('server_outdated');
  expect(Date.parse(logs[0].nextRetryAt!)).toBeGreaterThan(Date.now() + 4 * 60000);
  expect(logs[2].errorMessage).toBe('unconfirmed');
  await retryItem(db, logs[1]);
  await syncPage(db);
  expect(post.mock.calls[1][1].transactions.map((t: SyncTransactionInDTO) => t.transaction_id)).toEqual([logs[1].offlineId]);
  expect((await db.transactionLogs.get(logs[1].id!))?.status).toBe('synced');
});

it('guards concurrent preflights and schedules failed health checks independently of recent history', async () => {
  for (let i = 0; i < 151; i++) await enqueue(db, item());
  vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);
  await Promise.all([syncPage(db), syncPage(db)]);
  expect(fetch).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 3; i++) await syncPage(db);
  expect(post.mock.calls.map(([, body]) => body.transactions.length)).toEqual([50, 50, 1]);
  expect((await db.transactionLogs.reverse().limit(100).toArray()).every(i => !i.nextRetryAt)).toBe(true);
  expect(Date.parse((await nextDue(db))!)).toBeGreaterThan(Date.now());
  expect(await db.transactionLogs.where('status').equals('pending').count()).toBe(50);
});

it('never sends a preflight started under another account or adopts an unowned legacy item', async () => {
  const previous = db;
  await identities.transactionLogs.add(item());
  await enqueue(previous, item());
  vi.mocked(fetch).mockImplementationOnce(async () => {
    activateAccount(crypto.randomUUID());
    return { ok: true } as Response;
  });
  await syncPage(previous);
  await syncPage(db);
  expect(await db.transactionLogs.count()).toBe(0);
  expect(await identities.transactionLogs.count()).toBe(1);
  expect(post).not.toHaveBeenCalled();
  expect(await submissionId(previous.ownerId!, 'work')).not.toBe(await submissionId(db.ownerId!, 'work'));
});

it('keeps the server conflict copy encrypted and scopes the event to this submission', async () => {
  const sub = submission();
  await queueSubmission(db, sub);
  const onConflict = vi.fn();
  window.addEventListener('asala:version-conflict', onConflict);
  post.mockImplementationOnce(async (_, body) => ({ data: { results: [{
    transaction_id: body.transactions[0].transaction_id, status: 'rejected', code: 'version_conflict',
    server_content: 'server answer', submission_version: 3,
  }] } }));
  await syncPage(db);
  const cached = (await readSubmissions())[0];
  expect(cached.syncStatus).toBe('failed');
  expect(cached.version).toBe(3);
  expect(await unseal(cached.encryptedConflict)).toBe('server answer');
  expect(onConflict.mock.calls[0][0].detail.entityId).toBe(sub.id);
  const failed = (await db.transactionLogs.toArray())[0];
  await queueSubmission(db, { ...cached, content: 'combined answer' });
  await syncPage(db);
  await retryItem(db, failed);
  expect((await db.transactionLogs.toArray()).map(log => log.status)).toEqual(['superseded', 'synced']);
  expect((await readSubmissions())[0].content).toBe('combined answer');
});

it('retains rejected content until a newer server resolution arrives and keeps its encrypted archive', async () => {
  const sub = submission();
  await queueSubmission(db, sub);
  const log = (await db.transactionLogs.toArray())[0];
  post.mockResolvedValueOnce({ data: { results: [{ transaction_id: log.offlineId, status: 'rejected',
    code: 'version_conflict', server_content: 'server', submission_version: 2 }] } });
  await syncPage(db);
  const refresh = async (version: number) => {
    const metadata = { id: sub.id, version, updated_at: now(), sync_status: 'synced' };
    get.mockImplementation(async path => ({ data: [path.endsWith('/metadata') ? metadata : {
      ...metadata, assignment_id: sub.assignmentId, submitted_at: now(), content: 'resolved',
    }] }));
    await rehydrateStorage(true, true);
  };
  await refresh(2);
  expect((await readSubmissions())[0].content).toBe(sub.content);
  await refresh(3);
  expect((await readSubmissions())[0]).toMatchObject({ content: 'resolved', version: 3 });
  const archived = await db.transactionLogs.get(log.id!);
  expect(archived?.status).toBe('superseded');
  expect(await unseal(archived?.payload.sealed)).toMatchObject({ content: sub.content });
});

it('protects pending local changes while mapping full quiz and assignment schemas', async () => {
  const mutation = { ...item(), entityType: 'module' };
  await enqueue(db, mutation, () => db.cachedModules.put({ id: mutation.entityId, courseId: 'course',
    title: 'edited', type: 'quiz', sequenceOrder: 1, isCachedOffline: true, sizeMb: 1 }));
  get.mockImplementation(async path => ({ data: path === '/courses/' ? [{ id: 'course' }] :
    path.endsWith('/full') ? [{ id: mutation.entityId, title: 'old' },
      { id: 'quiz', quiz_schema: { passing_score_percentage: 80, questions: [] },
        assignment_schema: { instructions: 'read', max_file_size_mb: 7 } }] : [] }));
  await rehydrateStorage(true);
  expect((await db.cachedModules.get(mutation.entityId))?.title).toBe('edited');
  expect(await db.cachedModules.get('quiz')).toMatchObject({ quizSchema: { passingScorePercentage: 80 },
    assignmentSchema: { maxFileSizeMb: 7 } });
});

it('reopens a draft, keeps A’s offline work out of B’s session and drains automatically when A returns', async () => {
  zeroKey();
  activateAccount(null);
  await identities.userSession.clear();
  let auth!: ReturnType<typeof useAuth>;
  let sync!: ReturnType<typeof useSync>;
  let current = crypto.randomUUID();
  let root!: ReactTestRenderer;
  const first = current;
  get.mockImplementation(async path => ({ data: path === '/auth/me'
    ? { id: current, full_name: 'Student', email: current + '@example.org', role: 'student' } : [] }));
  post.mockImplementation(async (path, body) => path === '/auth/login' ? { data: { access_token: 'mock' } } : accept(path, body));
  function Page({ show }: {show: boolean}) {
    auth = useAuth();
    sync = useSync();
    return show && auth.user ? <AssignmentWorkspace assignmentId="work" /> : null;
  }
  const tree = (show: boolean) => <AuthProvider><SyncProvider><Page show={show} /></SyncProvider></AuthProvider>;
  const render = async (show: boolean) => {
    await act(async () => root.update(tree(show)));
    await act(async () => { await wait(60); });
  };
  const login = async () => act(async () => {
    expect((await auth.login(current + '@example.org', 'test-only', true)).success).toBe(true);
  });
  await act(async () => { root = create(tree(false)); });
  try {
    await act(async () => { await wait(50); });
    await login();
    vi.stubGlobal('navigator', { onLine: false });
    await confirmCourses();
    await seedAssignment('work');
    await render(true);
    await act(async () => root.root.findByType('textarea').props.onChange({ target: { value: 'private answer' } }));
    await act(async () => { await wait(1700); });
    await render(false);
    await render(true);
    expect((await readSubmissions())[0].syncStatus).toBe('draft');
    expect(await db.transactionLogs.count()).toBe(0);
    const submit = () => root.root.findAllByType('button').find(b => b.props.onClick?.name === 'handleSubmit')!;
    expect(submit().props.disabled).toBe(false);
    vi.spyOn(db.transactionLogs, 'add').mockRejectedValueOnce(new Error('quota'));
    await act(async () => { await submit().props.onClick(); });
    expect(toast).toHaveBeenCalledWith(dictionary.en.syncStatus.saveFailed, 'error');
    expect((await readSubmissions())[0].syncStatus).toBe('draft');
    expect(await db.transactionLogs.count()).toBe(0);
    expect(submit().props.disabled).toBe(false);
    await act(async () => { await submit().props.onClick(); });
    expect(await db.transactionLogs.count()).toBe(1);
    await render(false);
    await act(async () => { await auth.logout(); });
    await act(async () => {
      expect((await auth.login(first + '@example.org', 'wrong', false)).success).toBe(false);
    });
    expect(db.ownerId).toBeFalsy();
    vi.stubGlobal('navigator', { onLine: true });
    current = crypto.randomUUID();
    await login();
    await act(async () => { await sync.syncNow(); });
    expect(sync.pendingCount).toBe(0);
    expect(await readSubmissions()).toEqual([]);
    expect(post.mock.calls.filter(([p]) => p === '/sync')).toHaveLength(0);
    await act(async () => { await auth.logout(); });
    current = first;
    await login();
    await act(async () => { await wait(50); });
    await act(async () => { await wait(400); });
    const requests = post.mock.calls.filter(([p]) => p === '/sync');
    expect(requests).toHaveLength(1);
    expect(requests[0][1].actor_id).toBe(first);
    expect(requests[0][1].transactions[0]).toMatchObject({
      schema_version: 3, payload: { content: 'private answer', version: 0 },
    });
    expect((await readSubmissions())[0].syncStatus).toBe('synced');
    expect(localStorage.getItem('asala_token')).toBeNull();
    await act(async () => { await enqueue(db, item()); });
    await act(async () => { await wait(50); });
    await act(async () => { await wait(350); });
    expect(post.mock.calls.filter(([p]) => p === '/sync')).toHaveLength(2);
    expect(sync.syncState).toBe('synced');
  } finally {
    await act(async () => root.unmount());
  }
}, 15000);


it('sends the reviewed revision on an edit and retains old transaction versions', async () => {
  const sub = submission();
  await queueSubmission(db, sub);
  await syncPage(db);
  const reviewed = (await readSubmissions())[0];
  expect(reviewed.version).toBe(1);
  await queueSubmission(db, { ...reviewed, content: 'edited' });
  await syncPage(db);
  expect(post.mock.calls[1][1].transactions[0]).toMatchObject({
    schema_version: 3, payload: { content: 'edited', version: 1 },
  });

  const old = item();
  await enqueue(db, old);
  await db.transactionLogs.where('offlineId').equals(old.offlineId).modify({ schemaVersion: 2 });
  await syncPage(db);
  expect(post.mock.calls[2][1].transactions[0].schema_version).toBe(2);
});

it.each([1, 2, undefined])('preserves schema %s on retry but lets a failed first attempt start fresh', async schemaVersion => {
  const sub = { ...submission(), version: 1 };
  await queueSubmission(db, sub);
  const [log] = await db.transactionLogs.toArray();
  await db.transactionLogs.update(log.id!, { schemaVersion });
  const reopen = async () => openSubmissionForEditing(db, (await db.cachedSubmissions.get(sub.id))!);
  expect((await reopen()).version).toBe(1);

  const failure = { data: { results: [{ transaction_id: log.offlineId, status: 'rejected', code: 'invalid' }] } };
  post.mockResolvedValueOnce(failure).mockResolvedValueOnce(failure);
  await syncPage(db);
  expect(await reopen()).toMatchObject({ version: 0, content: sub.content });
  await retryItem(db, log);
  await syncPage(db);
  expect(post.mock.calls[1][1].transactions[0]).toEqual(post.mock.calls[0][1].transactions[0]);
  expect(post.mock.calls[1][1].transactions[0]).toMatchObject({
    transaction_id: log.offlineId, schema_version: schemaVersion ?? 2, payload: { version: 1 },
  });

  await queueSubmission(db, { ...await reopen(), content: 'corrected' });
  await syncPage(db);
  const fresh = post.mock.calls[2][1].transactions[0];
  expect(fresh.transaction_id).not.toBe(log.offlineId);
  expect(fresh).toMatchObject({ schema_version: 3, payload: { version: 0, content: 'corrected' } });
  expect((await db.transactionLogs.get(log.id!))?.payload).toEqual(log.payload);
});

it.each(['earlier receipt', 'conflict', 'v3 edit'])('keeps the reviewed version after a failed edit with %s', async kind => {
  const sub = { ...submission(), version: 1 };
  if (kind === 'earlier receipt') {
    await queueSubmission(db, { ...sub, version: 0 });
    await syncPage(db);
  }
  await queueSubmission(db, { ...sub, content: 'edit' });
  const log = (await db.transactionLogs.orderBy('id').last())!;
  if (kind !== 'v3 edit') await db.transactionLogs.update(log.id!, { schemaVersion: 2 });
  const rejection = kind === 'conflict'
    ? { code: 'version_conflict', server_content: 'server text', submission_version: 1 }
    : { code: 'invalid' };
  post.mockResolvedValueOnce({ data: { results: [{ transaction_id: log.offlineId, status: 'rejected', ...rejection }] } });
  await syncPage(db);
  const row = (await db.cachedSubmissions.get(sub.id))!;
  expect(await openSubmissionForEditing(db, row)).toMatchObject({ version: 1, content: 'edit', syncStatus: 'failed' });
});

it('upgrades ambiguous v8 drafts conservatively without reclassifying confirmed work', async () => {
  const owner = crypto.randomUUID();
  const old = new Dexie('AsalaHubDB:' + owner);
  old.version(8).stores({
    cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
  });
  await old.table('cachedSubmissions').bulkPut([
    { id: 'draft', syncStatus: 'draft', version: 1 },
    { id: 'reviewed', syncStatus: 'draft', version: 2 },
    { id: 'queued', syncStatus: 'pending', version: 1 },
    { id: 'accepted', syncStatus: 'synced', version: 1 },
  ]);
  old.close();
  const upgraded = new AsalaHubDatabase(owner);
  try {
    const rows = await upgraded.cachedSubmissions.toArray();
    expect(Object.fromEntries(rows.map(row => [row.id, row.version])))
      .toEqual({ draft: 0, reviewed: 2, queued: 1, accepted: 1 });
  } finally {
    await upgraded.delete();
  }
});

it('retains the original receipt when only a grade changes, and drops it on changed work', async () => {
  const sub = submission();
  sub.attachments = [{ name: 'essay', type: 'text/plain', size: 3, arrayBuffer: new Uint8Array([1, 2, 3]).buffer }];
  await queueSubmission(db, sub);
  await syncPage(db);
  expect(canPrintReceipt((await readSubmissions())[0])).toBe(true);
  const refresh = async (version: number, bytes: string) => {
    const row = { id: sub.id, assignment_id: sub.assignmentId, content: sub.content, version,
      submitted_at: sub.submittedAt.slice(0, -1), grade: 85, sync_status: 'synced',
      attachments: [{ name: 'essay', type: 'text/plain', size: 3, data: bytes }] };
    get.mockImplementation(async path => ({ data: path === '/assignments/my-submissions' ? [row] : [] }));
    await rehydrateStorage(true);
  };
  await refresh(2, 'AQID');
  expect((await readSubmissions())[0]).toMatchObject({ score: 85, version: 2, serverSeqNum: 18 });
  await refresh(3, 'AQIE');
  expect(canPrintReceipt((await readSubmissions())[0])).toBe(false);
});

it('keeps the receipt when the server merges text in the acknowledged revision', async () => {
  const sub = submission();
  await queueSubmission(db, sub);
  await syncPage(db);
  const row = { id: sub.id, assignment_id: sub.assignmentId, content: 'merged answer', version: 1,
    submitted_at: sub.submittedAt, sync_status: 'synced', attachments: [] };
  get.mockImplementation(async path => ({ data: path === '/assignments/my-submissions' ? [row] : [] }));
  await rehydrateStorage(true);
  expect((await readSubmissions())[0]).toMatchObject({ content: row.content, serverSeqNum: 18 });
});

it('reissues a permanently invalid create once and supersedes it after confirmation', async () => {
  const initial: TransactionLogItem = { ...item(), entityType: 'assignment', action: 'CREATE_ASSIGNMENT' };
  await enqueue(db, initial);
  post.mockResolvedValueOnce({ data: { results: [{
    transaction_id: initial.offlineId, status: 'rejected', code: 'invalid', retryable: false,
  }] } });
  await syncPage(db);
  const edit: TransactionLogItem = { ...item(), action: 'UPDATE_ASSIGNMENT', entityType: 'assignment',
    entityId: initial.entityId };
  await enqueue(db, edit);
  await enqueue(db, { ...edit, offlineId: crypto.randomUUID() });
  const logs = await db.transactionLogs.toArray();
  expect(logs.map(r => r.action)).toEqual(['CREATE_ASSIGNMENT', 'CREATE_ASSIGNMENT', 'UPDATE_ASSIGNMENT']);
  await syncPage(db);
  expect((await db.transactionLogs.toArray()).map(r => r.status)).toEqual(['superseded', 'synced', 'synced']);
});

it.each(['saved', 'offline', 'expired'])('recovers the %s session and sends the same encrypted queue', async mode => {
  const id = crypto.randomUUID();
  const email = id + '@example.org';
  const me = { id, email, role: 'student' };
  await identities.userSession.clear();
  let auth!: ReturnType<typeof useAuth>;
  let root!: ReactTestRenderer;
  function Probe() { auth = useAuth(); return null; }
  get.mockResolvedValue({ data: me });
  post.mockImplementation(async (path, body) => path === '/auth/login'
    ? { data: { access_token: 'server-access', refresh_token: 'server-refresh' } } : accept(path, body));
  await act(async () => { root = create(<AuthProvider><SyncProvider><Probe /></SyncProvider></AuthProvider>); });
  try {
    await act(async () => { await wait(50); });
    await act(async () => { await auth.login(email, 'test-only', false); });
    vi.stubGlobal('navigator', { onLine: false });
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      if (mode === 'offline') await auth.logout();
    });
    await act(async () => { await auth.login(email, 'test-only', false); });
    if (mode === 'expired') {
      await act(async () => {
        window.dispatchEvent(new Event('asala:session-expired'));
        await wait(50);
      });
    }
    if (mode === 'expired') {
      expect(auth.isReAuthModalOpen).toBe(true);
      await act(async () => { expect(await auth.renewSession('test-only')).toBe(true); });
    }
    expect(auth.isOfflineSession).toBe(mode !== 'saved');
    const store = db;
    await act(async () => { await enqueue(store, item()); await wait(50); });
    const pending = await store.transactionLogs.toArray();
    expect(pending).toHaveLength(1);
    vi.stubGlobal('navigator', { onLine: true });
    await act(async () => { window.dispatchEvent(new Event('online')); });
    if (mode !== 'saved') {
      post.mockRejectedValueOnce({ response: { status: 401 } });
      await act(async () => { expect(await auth.reconnect('wrong')).toBe('invalid'); });
      get.mockResolvedValueOnce({ data: { ...me, id: 'other' } });
      await act(async () => { expect(await auth.reconnect('test-only')).toBe('mismatch'); });
      expect(revoke).toHaveBeenLastCalledWith('server-refresh');
      revoke.mockClear();
      // An outstanding first-password challenge issued no credentials. Keep working locally.
      post.mockRejectedValueOnce({ response: { status: 409, data: { detail: 'PASSWORD_CHANGE_REQUIRED' } } });
      await act(async () => { expect(await auth.reconnect('temporary')).toBe('first_password'); });
      expect(revoke).not.toHaveBeenCalled();
      expect(await store.transactionLogs.toArray()).toEqual(pending);
      expect(auth.isOfflineSession).toBe(true);
      revoke.mockClear();
      await act(async () => {
        expect(await auth.reconnect('changed-password')).toBe('ok');
        const [rotated] = await store.transactionLogs.toArray();
        expect({ ...rotated, payload: pending[0].payload }).toEqual(pending[0]);
        expect(await unseal(rotated.payload.sealed)).toEqual({ title: 'Test' });
      });
      expect(revoke.mock.calls.filter(([token]) => token)).toEqual([]);
    }
    await act(async () => { await wait(60); });
    await act(async () => { await wait(400); });
    expect(db).toBe(store);
    expect(auth.token).toBe('server-access');
    expect(JSON.stringify(await identities.userSession.toArray())).not.toContain('server-refresh');
    expect(post.mock.calls.filter(([path]) => path === '/sync')).toHaveLength(1);
    expect((await store.transactionLogs.toArray())[0].status).toBe('synced');
  } finally {
    await act(async () => root.unmount());
  }
}, 15000);

it('fails only legacy-schema work as an app upgrade and keeps newest-schema work for the server', async () => {
  const sub = submission();
  await queueSubmission(db, sub);
  post.mockImplementationOnce(async (_, { transactions: t }) => ({ data: { results: [
    { transaction_id: t[0].transaction_id, status: 'unsupported_schema_version', code: 'upgrade' },
  ] } }));
  await syncPage(db);
  const [log] = await db.transactionLogs.toArray();
  expect(log.schemaVersion).toBe(3);
  expect(log).toMatchObject({ status: 'failed', errorMessage: 'upgrade' });
  expect(syncErrorText(dictionary.en, log)).toBe(dictionary.en.syncErrors.upgrade);
});

it('requeues newest-schema work an outdated server refused, unless newer work for the item follows', async () => {
  for (let i = 0; i < 2; i++) await enqueue(db, item());
  const [revived, kept] = await db.transactionLogs.toArray();
  await db.transactionLogs.bulkUpdate([revived, kept].map(log => ({ key: log.id!,
    changes: { status: 'failed', errorMessage: 'upgrade', nextRetryAt: undefined } })));
  await enqueue(db, { ...item(), entityId: kept.entityId });
  expect(syncErrorText(dictionary.en, { ...kept, errorMessage: 'upgrade' })).toBe(dictionary.en.syncErrors.retryAfterUpdate);
  await syncPage(db);
  const sent = post.mock.calls[0][1].transactions.map((t: SyncTransactionInDTO) => t.transaction_id);
  expect(sent).toContain(revived.offlineId);
  expect(sent).not.toContain(kept.offlineId);
  expect((await db.transactionLogs.get(revived.id!))?.status).toBe('synced');
  expect((await db.transactionLogs.get(kept.id!))).toMatchObject({ status: 'failed', errorMessage: 'upgrade' });
});

it('records why a sync attempt failed and reports it to the caller', async () => {
  await enqueue(db, item());
  const reason = async () => (await db.transactionLogs.toArray())[0].errorMessage;
  const due = async () => {
    const [log] = await db.transactionLogs.toArray();
    await db.transactionLogs.update(log.id!, { nextRetryAt: new Date(0).toISOString() });
  };
  const timeout = Object.assign(new Error('slow'), { name: 'TimeoutError' });
  vi.mocked(fetch).mockRejectedValueOnce(timeout);
  expect(await syncPage(db)).toBe('waking');
  expect(await reason()).toBe('waking');
  await due();
  vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
  expect(await syncPage(db)).toBe('waking');
  await due();
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  expect(await syncPage(db)).toBe('unreachable');
  await due();
  post.mockRejectedValueOnce({ response: { status: 401, data: { detail: 'Expired' } } });
  expect(await syncPage(db)).toBe('session');
  expect(await reason()).toBe('session');
  await due();
  post.mockRejectedValueOnce({ code: 'ECONNABORTED', message: 'timeout of 60000ms exceeded' });
  expect(await syncPage(db)).toBe('timeout');
  await due();
  post.mockRejectedValueOnce({ response: { status: 403, data: { detail: 'Your account has been suspended. Contact your administrator.' } } });
  expect(await syncPage(db)).toBe('suspended');
  await due();
  post.mockResolvedValueOnce({ data: {} });
  expect(await syncPage(db)).toBe('unconfirmed');
  expect((await db.transactionLogs.toArray())[0].status).toBe('pending');
  expect(post.mock.calls.at(-1)?.[2]).toMatchObject({ timeout: 60000 });
  await due();
  expect(await syncPage(db)).toBeUndefined();
  const [synced] = await db.transactionLogs.toArray();
  expect(synced.status).toBe('synced');
  expect(synced.errorMessage).toBeUndefined();
  vi.stubGlobal('navigator', { onLine: false });
  expect(classifyFailure(new TypeError('Failed to fetch'))).toBe('offline');
});

it('explains every server rejection code and failure kind in English and Arabic', () => {
  const en = dictionary.en.syncErrors;
  const ar = dictionary.ar.syncErrors;
  expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  for (const value of Object.values(ar)) expect(value).toMatch(/[\u0600-\u06FF]/);
  const codes = ['offline', 'unreachable', 'waking', 'timeout', 'session', 'account', 'suspended', 'forbidden',
    'too_large', 'rate_limited', 'server', 'bad_request', 'server_outdated', 'unconfirmed', 'locked', 'upgrade',
    'version_conflict', 'graded', 'deleted_parent', 'missing_parent', 'missing_submission', 'stale_assessment',
    'stale_grade', 'unresolved', 'diverged', 'identity', 'invalid', 'invalid_version', 'unsupported_action',
    'unsupported_entity', 'unverified_grade'];
  for (const code of codes) {
    for (const t of [dictionary.en, dictionary.ar]) {
      expect(syncErrorText(t, { errorMessage: code, schemaVersion: 2 })).not.toBe(t.syncErrors.unknown);
    }
  }
  expect(syncErrorText(dictionary.ar, { errorMessage: 'something_new' })).toBe(ar.unknown);
});

it('sends waiting changes at once on a manual sync instead of waiting out the backoff', async () => {
  await enqueue(db, item());
  vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
  expect(await syncPage(db)).toBe('waking');
  expect(await syncPage(db)).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
  await makeDue(db);
  expect(await syncPage(db)).toBeUndefined();
  expect((await db.transactionLogs.toArray())[0].status).toBe('synced');
});

async function unreadableLogs(count: number) {
  const old = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const logs = await Promise.all(Array.from({ length: count }, async () => ({
    ...item(), ownerId: db.ownerId!, nextRetryAt: new Date(0).toISOString(),
    payload: { sealed: await encryptText('{"title":"old"}', old) },
  })));
  await db.transactionLogs.bulkAdd(logs);
  return logs;
}

it('review: fifty locked entries cannot starve the next readable upload', async () => {
  const held = await unreadableLogs(50);
  const ready = item();
  await enqueue(db, ready);
  await syncPage(db);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1].transactions.map((tx: SyncTransactionInDTO) => tx.transaction_id)).toEqual([ready.offlineId]);
  expect(await nextDue(db)).toBeUndefined();
  const copies = JSON.stringify(await db.privateCache.toArray());
  for (const row of held) expect(copies).toContain(row.payload.sealed);
});

async function openSyncTab() {
  await identities.userSession.clear();
  const id = crypto.randomUUID();
  const email = id + '@example.org';
  post.mockResolvedValueOnce({ data: { access_token: 'server', refresh_token: 'refresh', user: { id, email, role: 'student' } } });
  let auth!: ReturnType<typeof useAuth>;
  let sync!: ReturnType<typeof useSync>;
  function Probe() {
    auth = useAuth();
    sync = useSync();
    return auth.user && <><Header /><AssignmentWorkspace assignmentId="work" /></>;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<AuthProvider><SyncProvider><Probe /></SyncProvider></AuthProvider>); });
  await act(async () => { await wait(40); });
  await act(async () => { expect((await auth.login(email, 'password', false)).success).toBe(true); });
  await act(async () => { await seedAssignment('work'); await confirmCourses(); await wait(60); });
  post.mockClear();
  modal.mockClear();
  return { root, auth, sync: () => sync, id };
}

it('review: stops scheduling unreadable due work and reports it as locked', async () => {
  const { root, sync } = await openSyncTab();
  try {
    await unreadableLogs(1);
    await act(async () => { await sync().refreshLogs(); });
    for (let i = 0; i < 4; i++) await act(async () => { await wait(140); });
    expect(await nextDue(db)).toBeUndefined();
    expect(sync().hasLockedWork).toBe(true);
    expect(sync().pendingCount).toBe(1);
    expect(sync().syncState).not.toBe('syncing');
    expect(modal).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it('review: stale verifier stops sync and refresh, leaves text visible and preserves the new session', async () => {
  const { root, sync, id, auth } = await openSyncTab();
  try {
    const text = 'type just before the reset';
    await act(async () => root.root.findByType('textarea').props.onChange({ target: { value: text } }));
    const changed = { ...auth.user!, offlineVerifier: 'enc:new:verifier' };
    const saved = { ...(await identities.userSession.get('current_session'))!, user: changed, token: 'enc:new:token' };
    await act(async () => {
      await enqueue(db, item());
      await identities.userSession.put(saved);
      await db.transaction('rw', db.users, db.privateCache, async () => {
        await db.users.put(changed);
        await db.privateCache.delete('course-access');
      });
      await wait(50);
    });
    get.mockClear();
    for (let i = 0; i < 3; i++) await act(async () => {
      await sync().syncNow(true);
      await sync().refreshAccess();
      await wait(125);
    });
    expect(modal).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(JSON.stringify(root.toJSON())).toContain('Sign in again');
    expect(root.root.findByType('textarea').props.value).toBe(text);
    expect(db.ownerId).toBe(id);
    await act(async () => auth.logout());
    expect(await identities.userSession.get('current_session')).toEqual(saved);
  } finally { await act(async () => root.unmount()); }
});

it('review: a verifier change during preflight cancels delivery and clears the old tab timer', async () => {
  const { root, sync, auth } = await openSyncTab();
  try {
    await act(async () => { await enqueue(db, item()); });
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await db.users.put({ ...auth.user!, offlineVerifier: 'enc:new:verifier' });
      return { ok: true } as Response;
    });
    await act(async () => { await sync().syncNow(); });
    for (let i = 0; i < 3; i++) await act(async () => { await wait(130); });
    expect(JSON.stringify(root.toJSON())).toContain('Sign in again');
    expect(post).not.toHaveBeenCalled();
    expect(modal).not.toHaveBeenCalled();
    expect(await nextDue(db)).toBeUndefined();
  } finally { await act(async () => root.unmount()); }
});

it('review: discovers an old build writing while this tab stays open', async () => {
  const { root, sync } = await openSyncTab();
  try {
    await act(async () => { await unreadableLogs(1); await wait(180); });
    expect(sync().hasLockedWork).toBe(true);
    expect(post).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it('review: drops the stale tab’s API credentials without adopting a late expiry event', async () => {
  const { root, auth } = await openSyncTab();
  try {
    const { setAuthToken } = await import('@/lib/api');
    vi.mocked(setAuthToken).mockClear();
    await act(async () => {
      await db.users.put({ ...auth.user!, offlineVerifier: 'enc:new:verifier' });
      await wait(80);
    });
    expect(setAuthToken).toHaveBeenCalledWith(null);
    await act(async () => {
      window.dispatchEvent(new Event('asala:session-expired'));
      await wait(40);
    });
    expect(setAuthToken).toHaveBeenLastCalledWith(null);
  } finally { await act(async () => root.unmount()); }
});

it('review: a corrupted payload with the same IV cannot keep a due timer alive', async () => {
  const ready = item();
  ready.payload = { title: 'a long answer'.repeat(20) };
  await enqueue(db, ready);
  await makeDue(db);
  const [row] = await db.transactionLogs.toArray();
  const text = String(row.payload.sealed);
  const sealed = text.slice(0, 40) + (text[40] === 'a' ? 'b' : 'a') + text.slice(41);
  await db.transactionLogs.update(row.id!, { payload: { sealed } });
  await syncPage(db);
  expect(await nextDue(db)).toBeUndefined();
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(sealed);
  expect(post).not.toHaveBeenCalled();
});

it('review: a payload that opens but cannot decode cannot block the page', async () => {
  const broken = item();
  broken.payload = { file: { __asalaBytes: '!' } };
  await enqueue(db, broken);
  const [original] = await db.transactionLogs.toArray();
  await syncPage(db);
  expect(await nextDue(db)).toBeUndefined();
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(original.payload.sealed);
  expect(post).not.toHaveBeenCalled();
});

it('review: warns about a stale editor even while the network check is stalled', async () => {
  const { root, auth, sync } = await openSyncTab();
  let release!: (result: Response) => void;
  const health = new Promise<Response>(resolve => { release = resolve; });
  let inFlight: Promise<unknown> | undefined;
  try {
    vi.mocked(fetch).mockImplementationOnce(() => health);
    await act(async () => {
      await enqueue(db, item());
      inFlight = sync().syncNow();
      await wait(60);
    });
    expect(fetch).toHaveBeenCalled();
    await act(async () => {
      await db.users.put({ ...auth.user!, offlineVerifier: 'enc:new:verifier' });
      await wait(60);
    });
    expect(JSON.stringify(root.toJSON())).toContain('Sign in again');
  } finally {
    await act(async () => { release({ ok: true } as Response); await inFlight; root.unmount(); });
  }
});

it('scan: counting is read-only even after an immediate native rejection with several pending rows', async () => {
  for (let i = 0; i < 4; i++) await enqueue(db, item());
  const before = await db.transactionLogs.toArray();
  const decrypt = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async () => { throw new Error('busy'); });
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
  const { lockedCounts } = await import('@/lib/passwordRecovery');
  expect((await lockedCounts(db)).locked).toBe(0);
  expect(await db.transactionLogs.toArray()).toEqual(before);
  expect(decrypt).not.toHaveBeenCalled();
  expect(transaction.mock.calls.some(([, mode]) => mode === 'readwrite')).toBe(false);
});

it('scan: checks a large pending upload once across refreshes, failed status and other tab writes', async () => {
  const { root, sync, id } = await openSyncTab();
  const other = new AsalaHubDatabase(id);
  other.verifier = db.verifier;
  try {
    const { lockedCounts } = await import('@/lib/passwordRecovery');
    const { seal } = await import('@/lib/offline');
    const sealed = await seal({ attachments: [{ data: 'A'.repeat(256 * 1024) }] });
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const checks: (string | undefined)[] = [];
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementation((algorithm, key, bytes) => {
      if (bytes.byteLength > 200000) checks.push(Dexie.currentTransaction?.mode);
      return decrypt(algorithm, key, bytes);
    });
    await act(async () => {
      const row = await other.transactionLogs.add({ ...item(), ownerId: id, payload: { sealed },
        nextRetryAt: new Date(Date.now() + 60000).toISOString() });
      await sync().refreshLogs();
      await lockedCounts(db);
      await other.transactionLogs.update(row, { status: 'failed' });
      await other.transactionLogs.add({ ...item(), ownerId: id, payload: { sealed: await seal({}) } });
      await sync().refreshLogs();
      await sync().refreshLogs();
      await lockedCounts(db);
      await wait(60);
    });
    expect(checks).toHaveLength(1);
    expect(checks).not.toContain('readwrite');
  } finally {
    other.close();
    await act(async () => root.unmount());
  }
});

it('scan: retries an immediate rejection in delivery without losing a page or changing retry metadata', async () => {
  for (let i = 0; i < 4; i++) await enqueue(db, item());
  const rows = await db.transactionLogs.toArray();
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(() => Promise.reject(new Error('busy')));
  await syncPage(db);
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][1].transactions.map((tx: SyncTransactionInDTO) => tx.transaction_id))
    .toEqual(rows.map(row => row.offlineId));
  expect((await db.transactionLogs.toArray()).every(row => row.status === 'synced' && !row.retryCount)).toBe(true);
  expect(await db.privateCache.count()).toBe(0);
});

it('scan: retries before moving a failed item during manual retry', async () => {
  await enqueue(db, { ...item(), status: 'failed' });
  const [row] = await db.transactionLogs.toArray();
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(() => Promise.reject(new Error('busy')));
  expect(await retryItem(db, row)).toBeUndefined();
  expect(await db.transactionLogs.get(row.id!)).toMatchObject({ status: 'pending', payload: row.payload });
});

it('scan: an immediate native rejection leaves multiple pending rows unchanged on refresh', async () => {
  const { lockedCounts } = await import('@/lib/passwordRecovery');
  for (let i = 0; i < 5; i++) await enqueue(db, item());
  const before = await db.transactionLogs.toArray();
  const native = Promise;
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(() => native.reject(new Error('busy')));
  await expect(lockedCounts(db)).resolves.toMatchObject({ locked: 0 });
  expect(await db.transactionLogs.toArray()).toEqual(before);
  expect(await db.privateCache.count()).toBe(0);
});

it('scan: a native rejection cannot escape the transaction and commit a partial move', async () => {
  const { holdUnreadable } = await import('@/lib/passwordRecovery');
  for (let i = 0; i < 4; i++) await enqueue(db, item());
  const rows = await db.transactionLogs.toArray();
  const native = Promise;
  const fail = () => native.reject(new Error('busy'));
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(fail).mockImplementationOnce(fail);
  await expect(db.transaction('rw', db.transactionLogs, db.privateCache, async () => {
    for (const id of await db.transactionLogs.toCollection().primaryKeys()) {
      const row = (await db.transactionLogs.get(id))!;
      await holdUnreadable(db, { kind: 'log', row });
      expect(Dexie.currentTransaction?.mode).toBe('readwrite');
    }
    throw new Error('forced rollback');
  })).rejects.toThrow('forced rollback');
  expect(await db.transactionLogs.toArray()).toEqual(rows);
  expect(await db.privateCache.count()).toBe(0);
});

it('scan: submission and note readers isolate unreadable rows even without a tab notification', async () => {
  const { readModuleState } = await import('@/lib/courseAccess');
  const old = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sub = submission();
  const content = await encryptText(JSON.stringify(sub), old);
  const sealed = await encryptText('{"userNotes":"old"}', old);
  await db.cachedSubmissions.put({ ...sub, content });
  await db.privateCache.put({ id: 'module-state:old', sealed });
  expect(await readSubmissions()).toEqual([]);
  expect((await readModuleState(db, ['old'])).size).toBe(0);
  expect(await db.cachedSubmissions.count()).toBe(0);
  expect(await db.privateCache.get('module-state:old')).toBeUndefined();
  const archive = JSON.stringify(await db.privateCache.toArray());
  expect(archive).toContain(content);
  expect(archive).toContain(sealed);
});

it('scan: a roster reader holds late ciphertext without waiting for a tab notification', async () => {
  const { readCourseRoster } = await import('@/lib/roster');
  const old = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sealed = await encryptText('{"actor":"old"}', old);
  await db.privateCache.put({ id: 'course-roster:late', sealed });
  expect(await readCourseRoster(db, 'late')).toBeUndefined();
  expect(await db.privateCache.get('course-roster:late')).toBeUndefined();
  expect(JSON.stringify(await db.privateCache.toArray())).toContain(sealed);
});

it('access: verified refresh replaces an unreadable snapshot with the same revision', async () => {
  const { readCourseAccess, refreshCourseAccess } = await import('@/lib/courseAccess');
  const snapshot = await confirmCourses('prepare');
  const before = await db.privateCache.get('course-access');
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  get.mockResolvedValueOnce({ data: snapshot });
  expect((await refreshCourseAccess(db, 'student')).changed).toBe(true);
  expect(await db.privateCache.get('course-access')).not.toEqual(before);
  expect((await readCourseAccess(db))?.revision).toBe(snapshot.revision);
});

it('access: unreadable grants stop catalog hydration while queued work still syncs', async () => {
  await seedAssignment('essay');
  const row = { id: 'course-access', sealed: 'enc:broken' };
  await db.privateCache.put(row);
  await enqueue(db, item());
  await rehydrateStorage(true);
  expect(get).not.toHaveBeenCalled();
  await syncPage(db);
  expect(post).toHaveBeenCalledOnce();
  expect((await db.transactionLogs.toArray())[0].status).toBe('synced');
  expect(await db.privateCache.get(row.id)).toEqual(row);
  expect(await db.cachedModules.count()).toBe(1);
});
