import { gunzipSync } from 'node:zlib';
import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { SyncProvider } from '@/context/SyncContext';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { canPrintReceipt, queueSubmission, readSubmissions } from '@/lib/offline';
import type { SyncTransactionInDTO } from '@/types/api';

const { post, student } = vi.hoisted(() => ({ post: vi.fn(), student: { id: crypto.randomUUID() } }));
vi.mock('@/lib/api', () => ({ api: { post } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: student, token: 'test' }) }));
vi.mock('@/hooks/useSystemMessage', () => ({ useSystemMessage: () => ({ showSystemMessage: vi.fn() }) }));
vi.mock('@/components/ui/SystemModal', () => ({ SystemModal: () => null }));

afterEach(() => {
  zeroKey();
  activateAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('resends the identical encrypted queue entry after reconnecting and losing the first reply', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  const network = { onLine: false };
  vi.stubGlobal('navigator', network);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  activateAccount(student.id);
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));

  const received: { actor_id: string; transactions: SyncTransactionInDTO[] }[] = [];
  post.mockImplementation(async (path, payload) => {
    const body = payload instanceof Uint8Array ? JSON.parse(gunzipSync(payload).toString()) : payload;
    received.push(body);
    if (received.length === 1) throw new Error('Reply lost after commit');
    return { data: { results: [{
      transaction_id: received[0].transactions[0].transaction_id, status: 'accepted',
      submission_version: 1, server_sequence: 42, attachment_refs: [],
    }] } };
  });

  let root!: ReactTestRenderer;
  await act(async () => { root = create(<SyncProvider><div /></SyncProvider>); });
  const connect = async (online: boolean) => {
    network.onLine = online;
    await act(async () => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
  };
  const waitForStatus = async (status: 'pending' | 'synced') => {
    for (let step = 0; step < 100; step++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
      const [log] = await db.transactionLogs.toArray();
      if (log.status === status && (status === 'synced' || log.retryCount === 1)) return log;
    }
    throw new Error('Queue did not reach ' + status);
  };

  try {
    await act(async () => {
      await queueSubmission(db, {
        id: crypto.randomUUID(), assignmentId: crypto.randomUUID(), submittedAt: new Date().toISOString(),
        syncStatus: 'draft', version: 0, content: 'Offline answer', assignmentTitle: 'Essay', studentName: 'Student',
      });
    });
    const [original] = await db.transactionLogs.toArray();
    expect(original.payload.sealed).toMatch(/^enc:/);
    expect(post).not.toHaveBeenCalled();
    await connect(true);
    const failed = await waitForStatus('pending');
    await connect(false);
    expect(post).toHaveBeenCalledTimes(1);
    expect(failed.payload).toEqual(original.payload);
    expect(canPrintReceipt((await readSubmissions())[0])).toBe(false);

    // Advance just the wall clock past durable backoff. React, IndexedDB and
    // the provider's scheduling timers still run normally.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(failed.nextRetryAt!) + 100);
    await connect(true);
    const confirmed = await waitForStatus('synced');
    expect(post.mock.calls.map(([url]) => url)).toEqual(['/sync', '/sync']);
    expect(received[1]).toEqual(received[0]);
    expect(received[0]).toMatchObject({ actor_id: student.id, transactions: [{
      transaction_id: original.offlineId, payload: { version: 0, content: 'Offline answer' },
    }] });
    expect(confirmed).toMatchObject({ offlineId: original.offlineId, serverSeqNum: 42 });
    expect(await db.transactionLogs.count()).toBe(1);
    expect(canPrintReceipt((await readSubmissions())[0])).toBe(true);
  } finally {
    vi.useRealTimers();
    await act(async () => { root.unmount(); });
  }
}, 10000);
