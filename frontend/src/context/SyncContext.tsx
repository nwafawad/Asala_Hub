'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { db, type TransactionLogItem } from '@/lib/db';
import { SyncSignIn } from '@/components/auth/SyncSignIn';
import { useAuth } from './AuthContext';
import { notifyStorageUpdated } from '@/lib/events';
import { QUEUE_CHANGED } from '@/lib/offline';
import { makeDue, nextDue, syncPage } from '@/lib/sync';
import type { SyncFailure } from '@/lib/syncErrors';
import { rehydrateStorage } from '@/lib/rehydrate';
import { useSystemMessage } from '@/hooks/useSystemMessage';
import { SystemModal } from '@/components/ui/SystemModal';

export type SyncState = 'synced' | 'offline' | 'pending' | 'syncing' | 'error';

interface SyncContextType {
  isOnline: boolean;
  syncState: SyncState;
  pendingLogs: TransactionLogItem[];
  pendingCount: number;
  pendingSubmissionsCount: number;
  /** Why the last sync attempt failed, while changes are still waiting. */
  lastFailure?: SyncFailure;
  /** Resolves with the reason the attempt failed, if it did. `manual` skips the retry delay. */
  syncNow: (manual?: boolean) => Promise<SyncFailure | undefined>;
  clearSyncedLogs: () => Promise<void>;
  refreshLogs: () => Promise<void>;
}

const SyncContext = createContext<SyncContextType | undefined>(undefined);

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { user, token, isOfflineSession, isRestoring, isReAuthModalOpen } = useAuth();
  const enabled = !!token && !isRestoring && !isOfflineSession && !isReAuthModalOpen &&
    !token.startsWith('offline-token-') && user?.id === db.ownerId;
  return <AccountSync key={user?.id ?? 'guest'} enabled={enabled}>{children}</AccountSync>;
}

function AccountSync({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const store = db;
  const { isOfflineSession, isReAuthModalOpen } = useAuth();
  const [prompt, setPrompt] = useState(false);
  useEffect(() => {
    if (!isOfflineSession || isReAuthModalOpen) setPrompt(false);
  }, [isOfflineSession, isReAuthModalOpen]);
  const [isOnline, setOnline] = useState(true);
  const [syncState, setSyncState] = useState<SyncState>('synced');
  const [pendingLogs, setLogs] = useState<TransactionLogItem[]>([]);
  const [pendingCount, setCount] = useState(0);
  const [pendingSubmissionsCount, setSubCount] = useState(0);
  const [due, setDue] = useState<number>();
  const [lastFailure, setLastFailure] = useState<SyncFailure>();
  const running = useRef(false);
  const epoch = useRef(0);
  const { showSystemMessage, blockingMessage, closeBlockingMessage } = useSystemMessage();

  const refreshLogs = useCallback(async () => {
    const id = ++epoch.current;
    if (!store.ownerId || store !== db) return;
    try {
      const history: TransactionLogItem[] = [];
      const append = (item: TransactionLogItem) => {
        history.push({ ...item, payload: {} });
      };
      const [count, failed, subs, , retry] = await Promise.all([
        store.transactionLogs.where('status').equals('pending').count(),
        store.transactionLogs.where('status').equals('failed').count(),
        store.cachedSubmissions.where('syncStatus').equals('pending').count(),
        store.transactionLogs.where('status').equals('failed').reverse().each(append).then(() =>
          store.transactionLogs.reverse().filter(row => row.status !== 'failed' && row.status !== 'superseded')
            .limit(100).each(append)),
        nextDue(store),
      ]);
      if (store !== db || id !== epoch.current) return;
      setLogs(history);
      setCount(count);
      setSubCount(subs);
      setDue(retry ? Date.parse(retry) : undefined);
      if (!count && !subs) setLastFailure(undefined);
      setSyncState(running.current ? 'syncing' : failed ? 'error' : !navigator.onLine ? 'offline' :
        count || subs ? (retry && Date.parse(retry) > Date.now() ? 'error' : 'pending') : 'synced');
    } catch {
      if (store === db) setSyncState('error');
    }
  }, [store]);

  const syncNow = useCallback(async (manual = false): Promise<SyncFailure | undefined> => {
    if (running.current || store !== db || !store.ownerId) return undefined;
    if (!navigator.onLine) return 'offline';
    if (!enabled) {
      if (isOfflineSession && !isReAuthModalOpen) setPrompt(true);
      return undefined;
    }
    running.current = true;
    setSyncState('syncing');
    let failure: SyncFailure | undefined;
    try {
      if (manual) await makeDue(store);
      failure = await syncPage(store);
      if (store === db) setLastFailure(failure);
    } catch {
      if (store === db) showSystemMessage('SYNC_FAILED');
    } finally {
      running.current = false;
      await refreshLogs();
    }
    return failure;
  }, [enabled, store, showSystemMessage, refreshLogs, isOfflineSession, isReAuthModalOpen]);

  useEffect(() => {
    function update() {
      setOnline(navigator.onLine);
      void refreshLogs();
    }
    const background = (event: MessageEvent) => {
      if (event.data?.type === 'ASALA_TRIGGER_BACKGROUND_SYNC') update();
    };
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    window.addEventListener(QUEUE_CHANGED, update);
    navigator.serviceWorker?.addEventListener('message', background);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.removeEventListener(QUEUE_CHANGED, update);
      navigator.serviceWorker?.removeEventListener('message', background);
    };
  }, [refreshLogs, enabled]);

  useEffect(() => {
    if (!enabled || !isOnline || due === undefined || syncState === 'syncing') return;
    const timer = setTimeout(() => void syncNow(), Math.max(100, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, enabled, isOnline, syncNow, syncState, pendingCount]);

  useEffect(() => {
    if (!enabled || !isOnline || !store.ownerId) return;
    const poll = setInterval(() => void rehydrateStorage(false, true), 30000);
    return () => clearInterval(poll);
  }, [enabled, isOnline, store]);

  const clearSyncedLogs = useCallback(async () => {
    if (store !== db || !store.ownerId) return;
    await store.transactionLogs.where('status').equals('synced').delete();
    await refreshLogs();
    notifyStorageUpdated();
  }, [refreshLogs, store]);

  const value = useMemo(() => ({ isOnline, syncState, pendingLogs, pendingCount,
    pendingSubmissionsCount, lastFailure, syncNow, clearSyncedLogs, refreshLogs }),
  [isOnline, syncState, pendingLogs, pendingCount, pendingSubmissionsCount, lastFailure, syncNow, clearSyncedLogs, refreshLogs]);

  return <SyncContext.Provider value={value}>
    {children}
    {prompt && isOfflineSession && !isReAuthModalOpen && <SyncSignIn onClose={() => setPrompt(false)} />}
    {blockingMessage && <SystemModal isOpen={blockingMessage.isOpen} onClose={closeBlockingMessage}
      title={blockingMessage.title} body={blockingMessage.body} type={blockingMessage.type} />}
  </SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSync must be used within a SyncProvider');
  return ctx;
}
