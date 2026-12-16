import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db, type CachedSubmission, type TransactionLogItem } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { enqueue, queueSubmission, readSubmissions, saveDraft } from '@/lib/offline';
import { makeDue, nextDue, retryItem, syncPage } from '@/lib/sync';
import { syncErrorText } from '@/lib/syncErrors';
import { reviewEnrollment } from '@/lib/enrollmentRecovery';
import { refreshCourseAccess } from '@/lib/courseAccess';
import { dictionary } from '@/lib/dictionary';
import { SyncQueueView } from '@/components/student/SyncQueueView';

const { post, get, refreshAccess, useSync } = vi.hoisted(() => ({
  post: vi.fn(), get: vi.fn(), refreshAccess: vi.fn(), useSync: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: { get, post } }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));
vi.mock('@/context/SyncContext', () => ({ useSync }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ language: 'ar', t: dictionary.ar }) }));
vi.mock('@/components/ui/Modal', () => ({ Modal: ({ children }: {children: React.ReactNode}) => children }));

const work = (): CachedSubmission => ({
  id: crypto.randomUUID(), assignmentId: 'task', assignmentTitle: 'Essay', studentName: 'Student',
  assessmentGeneration: 2, version: 0, content: 'private answer', syncStatus: 'draft',
  submittedAt: new Date().toISOString(),
  draftHistory: [{ id: '1', content: 'early draft', timestamp: '', wordCount: 2, sizeKb: 1 }],
  attachments: [{ name: 'personal.txt', size: 3, type: 'text/plain', arrayBuffer: new Uint8Array([1, 2, 3]).buffer }],
});
const moduleDto = { id: 'task', course_id: 'course', content_type: 'assignment', assessment_generation: 2 };
const now = () => new Date().toISOString();

async function access(granted: boolean) {
  const courses = granted ? [{ id: 'course', educator_name: 'Teacher', cohorts: [{ id: 'A', name: 'A' }] }] : [];
  const bytes = new TextEncoder().encode(JSON.stringify([db.ownerId, 'enforce', courses]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const revision = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
  get.mockResolvedValueOnce({ data: { actor_id: db.ownerId, mode: 'enforce', complete: true, revision, courses } });
  await refreshCourseAccess(db, 'student');
  if (granted) await db.cachedModules.put({
    id: 'task', title: 'Essay', titleAr: 'مقال', courseId: 'course', type: 'assignment', assessmentGeneration: 2,
    sequenceOrder: 1, sizeMb: 0, isCachedOffline: true, isCompleted: true,
  });
}

async function reject(submission = work()) {
  await queueSubmission(db, submission);
  const [pending] = await db.transactionLogs.toArray();
  await syncPage(db);
  const [held] = await db.transactionLogs.toArray();
  return { submission, pending, held };
}

async function reviewed(held: TransactionLogItem) {
  const result = await reviewEnrollment(db, held);
  if (typeof result === 'string') throw new Error(result);
  return result;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  post.mockReset().mockImplementation(async (_, body) => ({ data: { results: [{
    transaction_id: body.transactions[0].transaction_id, status: 'rejected', code: 'enrollment_required',
    retryable: true, // Even a contradictory retry hint must not spin the scheduler.
  }] } }));
  get.mockReset().mockImplementation(async path => ({ data: path.endsWith('/batch') ? [] : moduleDto }));
});

afterEach(() => {
  activateAccount(null);
  zeroKey();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('holds encrypted rejected files, drafts and answers through withdrawal and manual sync', async () => {
  await access(true);
  const { pending, held } = await reject();
  expect(held).toMatchObject({ status: 'failed', errorMessage: 'enrollment_required', payload: pending.payload });
  expect(held.nextRetryAt).toBeUndefined();
  await access(false);
  expect(await reviewEnrollment(db, held)).toBe('enrollment_required');
  expect(await retryItem(db, pending)).toBe('enrollment_required');
  await makeDue(db);
  expect(await nextDue(db)).toBeUndefined();
  await syncPage(db);
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([held, await db.cachedSubmissions.toArray()])).not.toMatch(/private answer|personal.txt|early draft/);
  const [sub] = await readSubmissions();
  expect(sub).toMatchObject({ syncStatus: 'failed', content: 'private answer', draftHistory: [{ content: 'early draft' }] });
  expect(new Uint8Array(sub.attachments![0].arrayBuffer!)).toEqual(new Uint8Array([1, 2, 3]));
  for (const t of [dictionary.en, dictionary.ar]) expect(syncErrorText(t, held)).toBe(t.syncErrors.enrollment_required);
});

it('replays the original ID and payload only after explicit review of the restored task', async () => {
  const { held } = await reject();
  await access(true);
  useSync.mockReturnValue({ pendingLogs: [{ ...held, payload: {} }], pendingCount: 0, isOnline: true, refreshAccess });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<SyncQueueView />); });
  try {
    const labels = dictionary.ar.enrollmentRecovery;
    const click = (text: string) => act(async () => {
      const button = root.root.findAllByType('button').find(b =>
        b.children.includes(text) || b.findAllByType('span').some(s => s.children.includes(text)));
      await button!.props.onClick();
    });
    expect(JSON.stringify(root.toJSON())).not.toContain('private answer');
    await click(labels.review);
    expect(refreshAccess).toHaveBeenCalled();
    const preview = JSON.stringify(root.toJSON());
    expect(preview).toContain('مقال');
    expect(preview).toContain('private answer');
    expect(preview).toContain('personal.txt');
    expect(await nextDue(db)).toBeUndefined();
    await click(labels.send);
    expect(await nextDue(db)).toBeDefined();
    const tx = post.mock.calls[0][1].transactions[0];
    post.mockResolvedValueOnce({ data: { results: [{ transaction_id: held.offlineId, status: 'accepted',
      server_sequence: 25, submission_version: 1, attachment_refs: [tx.payload.attachments[0].sha256] }] } });
    await syncPage(db);
    expect(post.mock.calls[1][1].transactions[0]).toEqual(tx);
    expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'synced', serverSeqNum: 25 });
  } finally {
    await act(async () => root.unmount());
  }
});

it('refuses stale tasks, a zero grade, loss of access, offline retries and a newer local draft', async () => {
  const { held, submission } = await reject();
  await access(true);
  const review = await reviewed(held);
  get.mockResolvedValueOnce({ data: { ...moduleDto, assessment_generation: 3 } });
  expect(await retryItem(db, held, review)).toBe('stale_assessment');
  get.mockResolvedValueOnce({ data: moduleDto }).mockResolvedValueOnce({ data: moduleDto })
    .mockResolvedValueOnce({ data: [{ id: held.entityId, student_id: db.ownerId, assignment_id: 'task',
      grade: 0, assessment_generation: 2 }] });
  expect(await retryItem(db, held, review)).toBe('graded');
  get.mockResolvedValueOnce({ data: moduleDto }).mockResolvedValueOnce({ data: moduleDto })
    .mockResolvedValueOnce({ data: [null] });
  expect(await retryItem(db, held, review)).toBe('enrollment_check');
  get.mockRejectedValueOnce({ response: { status: 403 } });
  expect(await retryItem(db, held, review)).toBe('enrollment_required');
  vi.stubGlobal('navigator', { onLine: false });
  expect(await retryItem(db, held, review)).toBe('enrollment_check');
  vi.stubGlobal('navigator', { onLine: true });
  await saveDraft(db, { ...submission, content: 'new answer' }, () => true);
  expect(await retryItem(db, held, review)).toBe('enrollment_changed');
  expect((await readSubmissions())[0].content).toBe('new answer');
  expect(await nextDue(db)).toBeUndefined();
});

it('allows receipt replay after withdrawal and holds only an explicit enrollment rejection', async () => {
  await enqueue(db, { offlineId: crypto.randomUUID(), action: 'COMPLETE_MODULE', entityType: 'module_progress',
    entityId: 'task', timestamp: now(), status: 'pending', payload: { isCompleted: true, courseId: 'course' } });
  const [log] = await db.transactionLogs.toArray();
  post.mockResolvedValueOnce({ data: { results: [] } });
  await syncPage(db);
  await access(false);
  post.mockResolvedValueOnce({ data: { results: [{ transaction_id: log.offlineId, status: 'accepted', server_sequence: 8 }] } });
  await makeDue(db);
  await syncPage(db);
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
  expect((await db.transactionLogs.get(log.id!))?.status).toBe('synced');
  await enqueue(db, { ...log, id: undefined, offlineId: crypto.randomUUID(), payload: { isCompleted: true } });
  await syncPage(db);
  const held = (await db.transactionLogs.toArray())[1];
  expect(await retryItem(db, held)).toBe('enrollment_required');
  await access(true);
  const review = await reviewed(held);
  expect(review.completed).toBe(true);
  expect(await retryItem(db, held, review)).toBeUndefined();
  expect(await nextDue(db)).toBeDefined();
});

it('rechecks changes in another tab while the grade request is pending', async () => {
  const { held } = await reject();
  await access(true);
  const review = await reviewed(held);
  get.mockResolvedValueOnce({ data: moduleDto }).mockResolvedValueOnce({ data: moduleDto })
    .mockImplementationOnce(async () => {
      await access(false);
      return { data: [] };
    });
  await expect(retryItem(db, held, review)).rejects.toThrow('Course access changed');
  expect(await nextDue(db)).toBeUndefined();
  expect(await db.transactionLogs.get(held.id!)).toEqual(held);
});
