import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { queueSubmission, readSubmissions, saveDraft } from '@/lib/offline';
import { mapSubmissionReadToCached } from '@/lib/mappers';
import { rehydrateStorage } from '@/lib/rehydrate';
import { syncPage } from '@/lib/sync';
import type { SubmissionReadDTO } from '@/types/api';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get, post } }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));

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
  activateAccount(crypto.randomUUID());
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
    activateAccount(crypto.randomUUID());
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
