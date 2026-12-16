import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { activateAccount, db, type CachedSubmission } from '@/lib/db';
import { dictionary } from '@/lib/dictionary';
import { protectSubmission, queueSubmission, saveDraft } from '@/lib/offline';
import { MyWork, readWorkHistory } from '@/components/student/MyWork';

let language: 'ar' | 'en' = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language], language }) }));

function answer(content: string): CachedSubmission {
  return { id: crypto.randomUUID(), assignmentId: crypto.randomUUID(), studentName: 'Me',
    submittedAt: new Date().toISOString(), assignmentTitle: 'Essay', content, syncStatus: 'draft' };
}

beforeEach(async () => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { onLine: false });
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
});

afterEach(() => {
  zeroKey();
  activateAccount(null);
  vi.unstubAllGlobals();
});

it('keeps both the blocked upload and a later draft, including the original encrypted file', async () => {
  const work = answer('earlier');
  await queueSubmission(db, { ...work, attachments: [
    { name: 'essay.txt', type: 'text/plain', size: 2, arrayBuffer: new Uint8Array([1,2]).buffer },
  ] });
  expect((await readWorkHistory()).records).toHaveLength(1);
  await db.transactionLogs.toCollection().modify({ status: 'failed', errorMessage: 'enrollment_required' });
  await saveDraft(db, { ...work, content: 'later' }, () => true);
  const { records, incomplete } = await readWorkHistory();
  expect(incomplete).toBe(false);
  expect(records.find(row => row.syncStatus === 'draft')?.content).toBe('later');
  const blocked = records.find(row => row.syncStatus === 'failed');
  expect(blocked?.content).toBe('earlier');
  expect(blocked?.attachments?.[0].arrayBuffer).toEqual(new Uint8Array([1,2]).buffer);
  expect(JSON.stringify(await db.transactionLogs.toArray())).not.toContain('essay.txt');
  activateAccount(crypto.randomUUID());
  expect((await readWorkHistory()).records).toHaveLength(0);
});

it.each(['en', 'ar'] as const)('shows personal history and zero grades without course content (%s)', async locale => {
  language = locale;
  const copy = dictionary[locale].myWork;
  await db.cachedSubmissions.put(await protectSubmission({ ...answer('accepted history'), syncStatus: 'synced',
    score: 0, feedback: 'Revise', serverSeqNum: 91 }));
  await db.cachedSubmissions.put(answer('unreadable row'));
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<MyWork onReview={() => {}} />); });
  try {
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
      const screen = JSON.stringify(root.toJSON());
      expect(screen).toContain('accepted history');
      expect(screen).toContain(copy.unavailable);
      expect(screen).toContain('0');
      expect(screen).toContain(copy.grade);
      expect(screen).toContain('Revise');
      expect(screen).toContain(copy.receipt);
      expect(screen).not.toContain('unreadable row');
    });
  } finally {
    await act(async () => root.unmount());
  }
});
