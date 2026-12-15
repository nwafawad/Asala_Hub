import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { canPrintReceipt, openSubmissionForEditing, queueSubmission, readSubmissions, unseal } from '@/lib/offline';
import { mapSubmissionReadToCached } from '@/lib/mappers';
import { rehydrateStorage } from '@/lib/rehydrate';
import { syncPage } from '@/lib/sync';
import type { SubmissionReadDTO } from '@/types/api';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get, post } }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));

const metadata = '/assignments/my-submissions/metadata';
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

function accept(version: number) {
  post.mockImplementationOnce(async (_, { transactions: [item] }) => ({
    data: { results: [{ transaction_id: item.transaction_id, status: 'accepted',
      submission_version: version, server_sequence: 37 }] },
  }));
}

async function mergedAnswer() {
  const row = { ...submission(), content: 'base\nlocal' };
  await queueSubmission(db, mapSubmissionReadToCached(row));
  accept(3);
  await syncPage(db);
  return { ...row, content: 'base\nremote\nlocal\n', version: 3 };
}

async function readAfterPoll(dto: SubmissionReadDTO) {
  get.mockImplementation(async path => ({ data: path === metadata ? [marker(dto)] : [dto] }));
  await rehydrateStorage(false, true);
  return (await readSubmissions())[0];
}

it('keeps the receipt through a grade only when the server names the same accepted answer', async () => {
  const merged = await mergedAnswer();
  const graded = await readAfterPoll({ ...merged, version: 4, grade: 80, grade_status: 'graded', answer_sequence: 37 });
  expect(graded).toMatchObject({ score: 80, serverSeqNum: 37 });
  expect(canPrintReceipt(graded)).toBe(true);
});

it.each([0, 41])('drops the receipt when the answer comes from sequence %s, even if its lines survive', async sequence => {
  const merged = await mergedAnswer();
  // The replacement contains every line of the receipted text, so only the identifier can tell them apart.
  const replaced = { ...merged, version: 4, grade: 72, content: merged.content + 'extra\n', answer_sequence: sequence };
  const observed = await readAfterPoll(replaced);
  expect(observed.content).toBe(replaced.content);
  expect(canPrintReceipt(observed)).toBe(false);
});

it('maps the educator verdict and defaults an older server to graded', () => {
  const scored = { ...submission(), grade: 55 };
  expect(mapSubmissionReadToCached({ ...scored, grade_status: 'needs_revision' }).gradeStatus).toBe('needs_revision');
  expect(mapSubmissionReadToCached(scored).gradeStatus).toBe('graded');
  expect(mapSubmissionReadToCached({ ...submission(), grade_status: 'pending' }).gradeStatus).toBe('pending');
});

it('names the merged transaction when a correction is queued before the merge is fetched', async () => {
  const row = { ...submission(), content: 'base\n10' };
  await queueSubmission(db, mapSubmissionReadToCached(row));
  const first = (await db.transactionLogs.orderBy('id').first())!;
  accept(3);
  await syncPage(db);
  const original = await openSubmissionForEditing(db, (await db.cachedSubmissions.get(row.id))!);
  expect(original.derivedFrom).toBe(first.offlineId);
  await queueSubmission(db, { ...original, content: 'base\n100' });
  const queued = (await db.transactionLogs.orderBy('id').last())!;
  expect(queued.schemaVersion).toBe(4);
  expect(await unseal(queued.payload.sealed)).toMatchObject({
    version: 1, content: 'base\n100', derived_from: first.offlineId,
  });
});

it('sends no derivation for an ordinary edit', async () => {
  const row = submission();
  await queueSubmission(db, mapSubmissionReadToCached({ ...row, version: 0 }));
  accept(1);
  await syncPage(db);
  const original = await openSubmissionForEditing(db, (await db.cachedSubmissions.get(row.id))!);
  expect(original.derivedFrom).toBeUndefined();
  await queueSubmission(db, { ...original, content: 'edited' });
  const queued = (await db.transactionLogs.orderBy('id').last())!;
  expect(await unseal<Record<string, unknown>>(queued.payload.sealed)).not.toHaveProperty('derived_from');
});
