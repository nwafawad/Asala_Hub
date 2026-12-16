import { confirmCourses, seedAssignment } from './studentCatalogFixture';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { AssignmentWorkspace } from '@/components/student/AssignmentWorkspace';
import { GradeBook } from '@/components/educator/GradeBook';
import { dictionary } from '@/lib/dictionary';
import { canPrintReceipt, openSubmissionForEditing, queueSubmission, readSubmissions, saveDraft, unseal } from '@/lib/offline';
import { mapSubmissionReadToCached } from '@/lib/mappers';
import { rehydrateStorage } from '@/lib/rehydrate';
import { syncPage } from '@/lib/sync';
import type { SubmissionReadDTO } from '@/types/api';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get, post } }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));

vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
const user = { id: '', fullName: 'Student' };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true, pendingLogs: [] }) }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHtml: (value: string) => value }));

const full = '/assignments/my-submissions';
const metadata = full + '/metadata';
const batch = full + '/batch';
const poll = () => rehydrateStorage(false, true);
const timestamp = '2026-12-14T11:11:11';
function submission(): SubmissionReadDTO {
  return {
    id: crypto.randomUUID(), assignment_id: crypto.randomUUID(), student_id: crypto.randomUUID(),
    content: 'private answer', assignment_title: 'Essay', student_name: 'Student', version: 1,
    submitted_at: timestamp, created_at: timestamp, updated_at: timestamp, is_deleted: false, sync_status: 'synced',
  };
}
function marker({ id, version, updated_at, sync_status, student_name, assignment_title }: SubmissionReadDTO) {
  return { id, version, updated_at, sync_status, student_name, assignment_title };
}

beforeEach(async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  get.mockReset().mockResolvedValue({ data: [] });
  post.mockReset();
  user.id = crypto.randomUUID();
  activateAccount(user.id);
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
});

afterEach(() => {
  zeroKey();
  activateAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('hydrates once, skips unchanged files and downloads only a same-version grade edit', async () => {
  const row = submission(), other = submission();
  row.attachments = [{ name: 'essay', size: 3, type: 'text/plain', data: 'AQID', sha256: 'example' }];
  get.mockImplementation(async path => ({ data: path === full ? [row, other] :
    path === metadata ? [marker(row), marker(other)] : path === batch ? [row] : [] }));
  await rehydrateStorage(true);
  expect(get.mock.calls.map(([path]) => path)).toEqual(['/courses/', full]);
  const snapshot = await db.cachedSubmissions.get(row.id);
  get.mockClear();
  await poll();
  expect(get.mock.calls.map(([path]) => path)).toEqual([metadata]);
  expect(await db.cachedSubmissions.get(row.id)).toEqual(snapshot);

  row.grade = 0;
  row.feedback = 'private feedback';
  row.updated_at = timestamp + '.014000';
  await poll();
  expect(get.mock.calls.map(([path]) => path)).toEqual([metadata, metadata, batch]);
  const options = get.mock.calls[2][1];
  expect(options.params.getAll('ids')).toEqual([row.id]);
  expect(options.headers['X-Asala-Actor']).toBe(db.ownerId);
  expect(options.signal).toBe(db.abort.signal);
  const cached = (await readSubmissions()).find(value => value.id === row.id);
  expect(cached).toMatchObject({ score: 0, feedback: row.feedback, version: 1 });
  expect(cached?.attachments?.[0].arrayBuffer).toEqual(new Uint8Array([1, 2, 3]).buffer);
  const raw = JSON.stringify(await db.cachedSubmissions.get(row.id));
  expect(raw).not.toContain('private');
  expect(raw).not.toContain('AQID');
  await poll();
  expect(get.mock.calls.filter(([path]) => path === batch)).toHaveLength(1);
});

it('protects pending and draft answers and retries a detail when the write failed', async () => {
  const draft = submission(), pending = submission(), remote = submission();
  await saveDraft(db, { ...mapSubmissionReadToCached(draft), content: 'draft' }, () => true);
  await queueSubmission(db, { ...mapSubmissionReadToCached(pending), content: 'queued' });
  get.mockImplementation(async path => ({ data: path === metadata ?
    [draft, pending, remote].map(marker) : [remote, submission()] }));
  vi.spyOn(db.cachedSubmissions, 'put').mockRejectedValueOnce(new Error('quota'));
  await poll();
  expect(await db.cachedSubmissions.get(remote.id)).toBeUndefined();
  await poll();
  const requests = get.mock.calls.filter(([path]) => path === batch);
  expect(requests.map(([, config]) => config.params.getAll('ids'))).toEqual([[remote.id], [remote.id]]);
  expect((await readSubmissions()).map(row => row.content).sort()).toEqual(['draft', 'private answer', 'queued']);
});

it('fetches a merged server answer after a matching receipt, even at a known version', async () => {
  const row = submission();
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(row)] : [row] }));
  await poll();
  await queueSubmission(db, { ...mapSubmissionReadToCached(row), content: 'local answer' });
  post.mockImplementationOnce(async (_, { transactions }) => ({ data: { results: [{
    transaction_id: transactions[0].transaction_id, status: 'accepted', server_sequence: 1, submission_version: 1,
  }] } }));
  await syncPage(db);
  expect((await readSubmissions())[0]).toMatchObject({ content: 'local answer', syncStatus: 'synced' });
  await poll();
  expect((await readSubmissions())[0].content).toBe(row.content);
});

it('falls back only for missing polling routes and discards a response after an account switch', async () => {
  const row = submission();
  get.mockRejectedValueOnce({ response: { status: 403 } });
  await poll();
  expect(get.mock.calls.map(([path]) => path)).toEqual([metadata]);
  get.mockRejectedValueOnce({ response: { status: 404 } }).mockResolvedValueOnce({ data: [row] });
  await poll();
  expect(get.mock.calls.map(([path]) => path)).toEqual([metadata, metadata, full]);
  expect((await readSubmissions())[0].content).toBe(row.content);
  get.mockImplementationOnce(async () => {
    user.id = crypto.randomUUID();
  activateAccount(user.id);
    return { data: [marker(submission())] };
  });
  await poll();
  expect(get.mock.calls.at(-1)?.[0]).toBe(metadata);
  expect(await db.cachedSubmissions.count()).toBe(0);
});

it('pages metadata, bounds batches and finds a late commit with an older timestamp', async () => {
  const all = Array.from({ length: 201 }, submission);
  get.mockImplementation(async (path, { params }) => {
    if (path === metadata) return { data: all.slice(params.skip, params.skip + 200).map(marker) };
    const ids = params.getAll('ids');
    return { data: all.filter(row => ids.includes(row.id)) };
  });
  await poll();
  expect(get.mock.calls.filter(([path]) => path === metadata).map(([, options]) => options.params.skip))
    .toEqual([0, 200]);
  const sizes = get.mock.calls.filter(([path]) => path === batch).map(([, options]) => options.params.getAll('ids').length);
  expect(sizes).toEqual([...Array(20).fill(10), 1]);
  expect(await db.cachedSubmissions.count()).toBe(all.length);

  get.mockClear();
  const late = { ...submission(), updated_at: '2026-12-13T11:11:11' };
  all.unshift(late);
  await poll();
  expect(get.mock.calls.map(([path]) => path)).toEqual([metadata, metadata, batch]);
  expect(get.mock.calls[2][1].params.getAll('ids')).toEqual([late.id]);
  expect(await db.cachedSubmissions.count()).toBe(all.length);
});

it('reloads a rejected stale grade even when the server marker has not changed', async () => {
  const row = { ...submission(), grade: 55 };
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(row)] : [row] }));
  await poll();
  await queueSubmission(db, { ...mapSubmissionReadToCached(row), score: 70 }, {
    action: 'GRADE_ASSIGNMENT', status: 'pending', offlineId: crypto.randomUUID(),
    entityId: row.id, entityType: 'submission', payload: { version: 1, grade: 70 }, timestamp,
  });
  post.mockImplementationOnce(async (_, { transactions }) => ({ data: { results: [{
    transaction_id: transactions[0].transaction_id, status: 'rejected', code: 'stale_grade',
  }] } }));
  await syncPage(db);
  expect((await readSubmissions())[0]).toMatchObject({ score: 70, syncStatus: 'failed' });
  await poll();
  expect((await readSubmissions())[0]).toMatchObject({ score: 55, syncStatus: 'synced' });
});

function accept(version?: number) {
  post.mockImplementationOnce(async (_, { transactions: [item] }) => ({
    data: { results: [{ transaction_id: item.transaction_id, status: 'accepted',
      submission_version: version, server_sequence: 37 }] },
  }));
}

async function staleMerged() {
  const row = { ...submission(), content: 'base\nlocal' };
  await queueSubmission(db, mapSubmissionReadToCached(row));
  accept(3);
  await syncPage(db);
  return { ...row, content: 'base\nremote\nlocal\n', version: 3 };
}

it('sends the reviewed base on a rapid edit while retaining the actual receipt revision', async () => {
  const merged = await staleMerged();
  const stored = (await db.cachedSubmissions.get(merged.id))!;
  expect(stored).toMatchObject({ version: 3, syncStatus: 'synced', serverSeqNum: 37 });
  const local = await openSubmissionForEditing(db, stored);
  expect(local).toMatchObject({ version: 1, content: 'base\nlocal' });
  await queueSubmission(db, { ...local, content: local.content + '\nnew' });
  const queued = (await db.transactionLogs.orderBy('id').last())!;
  expect(await unseal(queued.payload.sealed)).toMatchObject({ version: 1, content: 'base\nlocal\nnew' });
});

it('keeps the reviewed version when the workspace stays open through a merge', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const original = { ...submission(), content: 'base\nlocal' };
  await confirmCourses();
  await seedAssignment(original.assignment_id);
  await queueSubmission(db, mapSubmissionReadToCached(original));
  let root!: ReactTestRenderer;
  const input = () => root.root.findByType('textarea');
  await act(async () => {
    root = create(React.createElement(AssignmentWorkspace, { assignmentId: original.assignment_id }));
  });
  try {
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    await settle();
    expect(input().props.disabled).toBe(true);
    accept(3);
    await act(async () => { await syncPage(db); });
    await settle();
    expect(input().props.disabled).toBe(false);
    expect(input().props.value).toBe(original.content);
    const content = original.content + '\nnew';
    await act(async () => { input().props.onChange({ target: { value: content } }); });
    const submit = root.root.findAllByType('button').find(button => button.props.onClick?.name === 'handleSubmit')!;
    await act(async () => { await submit.props.onClick(); });
    await settle();
    const queued = (await db.transactionLogs.orderBy('id').last())!;
    expect(await unseal(queued.payload.sealed)).toMatchObject({ content, version: 1 });
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('advances the reviewed version once the merged body is available', async () => {
  const merged = await staleMerged();
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(merged)] : [merged] }));
  await poll();
  const [reviewed] = await readSubmissions();
  expect(reviewed).toMatchObject({ content: merged.content, version: 3, serverSeqNum: 37 });
  await queueSubmission(db, { ...reviewed, content: reviewed.content + 'new' });
  const queued = (await db.transactionLogs.orderBy('id').last())!;
  expect(await unseal(queued.payload.sealed)).toMatchObject({ version: 3, content: merged.content + 'new' });
});

it('keeps the receipt if a grade lands immediately after a stale merge', async () => {
  const merged = await staleMerged();
  expect(canPrintReceipt((await readSubmissions())[0])).toBe(true);
  const graded = { ...merged, version: 4, grade: 0 };
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(graded)] : [graded] }));
  await poll();
  const [observed] = await readSubmissions();
  expect(observed).toMatchObject({ version: 4, score: 0, content: graded.content, serverSeqNum: 37 });
  expect(canPrintReceipt(observed)).toBe(true);
});

it.each([undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  'keeps a submission pending after invalid receipt revision %s', async version => {
    await queueSubmission(db, { ...mapSubmissionReadToCached(submission()), version: 0 });
    accept(version);
    await syncPage(db);
    const [cached] = await readSubmissions();
    expect(cached).toMatchObject({ syncStatus: 'pending', version: 0 });
    expect(canPrintReceipt(cached)).toBe(false);
    expect((await db.transactionLogs.toArray())[0].status).toBe('pending');
  });

async function queueGrade() {
  const [existing] = await readSubmissions();
  await queueSubmission(db, { ...existing, score: 99 }, {
    action: 'GRADE_ASSIGNMENT', status: 'pending', offlineId: crypto.randomUUID(), entityId: existing.id,
    entityType: 'submission', payload: { grade: 99, version: existing.version }, timestamp,
  });
}

it('never counts a grade as confirmed if its receipt lacks the applied revision', async () => {
  const row = submission();
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(row)] : [row] }));
  await poll();
  await queueGrade();
  accept(undefined);
  await syncPage(db);
  expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'pending', score: 99, version: 1 });
  expect((await db.transactionLogs.toArray())[0]).toMatchObject({ status: 'pending', errorMessage: 'unconfirmed' });
});

async function rejectGrade(code: string) {
  post.mockImplementationOnce(async (_, { transactions: [item] }) => ({
    data: { results: [{ transaction_id: item.transaction_id, status: 'rejected', code, retryable: false }] },
  }));
  await syncPage(db);
}

it.each([true, false])('refreshes unresolved and stale grades and archives both rejections (poll first %s)', async pollFirst => {
  const row: SubmissionReadDTO = { ...submission(), sync_status: 'conflict' };
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(row)] :
    path === batch || path === full ? [row] : [] }));
  await poll();
  await queueGrade();
  await rejectGrade('unresolved');
  await poll();
  expect((await readSubmissions())[0].syncStatus).toBe('failed');
  Object.assign(row, { version: 2, sync_status: 'synced', content: 'admin decision' });
  if (pollFirst) {
    await poll();
    expect((await readSubmissions())[0]).toMatchObject({ version: 2, content: row.content, syncStatus: 'synced' });
  }
  await queueGrade();
  await rejectGrade('stale_grade');
  if (pollFirst) await poll();
  else await rehydrateStorage(true);
  const [observed] = await readSubmissions();
  expect(observed).toMatchObject({ version: 2, content: row.content, syncStatus: 'synced' });
  expect(observed.score).toBeUndefined();
  const logs = await db.transactionLogs.toArray();
  expect(logs.map(log => log.status)).toEqual(['superseded', 'superseded']);
  for (const log of logs) expect(await unseal(log.payload.sealed)).toMatchObject({ grade: 99 });
});

it('retires all failed candidates after an administrator resolves the newest one', async () => {
  const row = submission();
  for (const version of [0, 1]) {
    await queueSubmission(db, { ...mapSubmissionReadToCached(row), content: 'candidate ' + version, version });
    post.mockImplementationOnce(async (_, { transactions: [item] }) => ({
      data: { results: [{ transaction_id: item.transaction_id, status: 'rejected', code: 'version_conflict',
        server_content: 'device A answer', submission_version: 1 }] },
    }));
    await syncPage(db);
  }
  const final = { ...row, version: 2, content: 'teacher resolved' };
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(final)] : [final] }));
  await poll();
  expect((await readSubmissions())[0]).toMatchObject({ version: 2, syncStatus: 'synced', content: final.content });
  const logs = await db.transactionLogs.toArray();
  expect(logs.map(log => log.status)).toEqual(['superseded', 'superseded']);
  for (const [i, log] of logs.entries()) expect(await unseal(log.payload.sealed)).toMatchObject({ content: 'candidate ' + i });
});

it('shows grade delivery status and reads only changed details while GradeBook is mounted', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const row = submission();
  get.mockImplementation(async path => ({ data: path === full || path === batch ? [row] :
    path === metadata ? [marker(row)] : [] }));
  let root!: ReactTestRenderer;
  const labels = dictionary.en.educator.gradeBook;
  const status = () => root.root.findByType('tbody').findAllByType('td')[5].findByType('span').children[0];
  // The storage listener debounces notifications for 300 ms, then reads IndexedDB.
  const flushStorage = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  };
  await act(async () => { root = create(React.createElement(GradeBook)); });
  try {
    await act(async () => { await vi.waitFor(() => expect(get.mock.calls.map(([url]) => url)).toContain(full)); });
    await flushStorage();
    expect(status()).toBe(labels.needsReview);
    get.mockClear();
    const now = Date.now() + 30000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await act(queueGrade);
    await flushStorage();
    expect(status()).toBe(labels.awaitingSync);
    await act(() => rejectGrade('unresolved'));
    await flushStorage();
    expect(status()).toBe(labels.gradeRejected);
    row.grade = 87;
    row.version = 2;
    await act(poll);
    await flushStorage();
    expect(status()).toBe(labels.confirmed);
    expect(get.mock.calls.map(([url]) => url)).toEqual([metadata, batch]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('queues a replacement assessment with the generation the student opened', async () => {
  const fresh = mapSubmissionReadToCached({ ...submission(), assessment_generation: 2 });
  await queueSubmission(db, { ...fresh, version: 0 });
  const [log] = await db.transactionLogs.toArray();
  expect(log.schemaVersion).toBe(4);
  expect(await unseal(log.payload.sealed)).toMatchObject({ assessment_generation: 2, version: 0 });
  const cached = await db.cachedSubmissions.get(fresh.id);
  expect(cached?.assessmentGeneration).toBe(2);
});
