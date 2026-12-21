'use client';

import { setAuthToken } from '@/lib/api';
import { liveQuery } from 'dexie';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { db, type TransactionLogItem } from '@/lib/db';
import { SyncSignIn } from '@/components/auth/SyncSignIn';
import { useAuth } from './AuthContext';
import { notifyStorageUpdated } from '@/lib/events';
import { lockedCounts } from '@/lib/passwordRecovery';
import { QUEUE_CHANGED } from '@/lib/offline';
import { makeDue, nextDue, syncPage } from '@/lib/sync';
import type { SyncFailure } from '@/lib/syncErrors';
import { refreshCourseAccess } from '@/lib/courseAccess';
import { catalogIncomplete, rehydrateStorage } from '@/lib/rehydrate';
import { useSystemMessage } from '@/hooks/useSystemMessage';
import { SystemModal } from '@/components/ui/SystemModal';

export type SyncState = 'synced' | 'offline' | 'pending' | 'syncing' | 'error';

interface SyncContextType {
  isOnline: boolean;
  syncState: SyncState;
  accessError: boolean;
  refreshingAccess: boolean;
  refreshAccess: () => Promise<void>;
  pendingLogs: TransactionLogItem[];
  pendingCount: number;
  hasLockedWork: boolean;
  stale: boolean;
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
  const { user, isOfflineSession, isReAuthModalOpen } = useAuth();
  const role = user?.role;
  const [accessError, setAccessError] = useState(false);
  const [refreshingAccess, setRefreshingAccess] = useState(false);
  const accessTask = useRef<Promise<void> | null>(null);
  const [prompt, setPrompt] = useState(false);
  useEffect(() => {
    if (!isOfflineSession || isReAuthModalOpen) setPrompt(false);
  }, [isOfflineSession, isReAuthModalOpen]);
  const [isOnline, setOnline] = useState(true);
  const [syncState, setSyncState] = useState<SyncState>('synced');
  const [pendingLogs, setLogs] = useState<TransactionLogItem[]>([]);
  const [hasLockedWork, setLocked] = useState(false);
  const [pendingCount, setCount] = useState(0);
  const [pendingSubmissionsCount, setSubCount] = useState(0);
  const [due, setDue] = useState<number>();
  const [lastFailure, setLastFailure] = useState<SyncFailure>();
  const running = useRef(false);
  const epoch = useRef(0);
  const { showSystemMessage, blockingMessage, closeBlockingMessage } = useSystemMessage();

  const [stale, setStale] = useState(false);
  const current = useCallback(async () => {
    if (store !== db || !store.ownerId) return false;
    const verifier = store.verifier;
    const valid = await store.currentVerifier().catch(() => undefined);
    if (store !== db || verifier !== store.verifier || valid === undefined) return false;
    setStale(!valid);
    if (!valid) {
      // Invalidate outstanding token refreshes without signing the other tab out.
      setAuthToken(null);
      setDue(undefined);
      setSyncState('error');
      setPrompt(false);
    }
    return valid;
  }, [store]);

  const refreshLogs = useCallback(async () => {
    const id = ++epoch.current;
    if (!store.ownerId || store !== db) return;
    try {
      if (!await current() || id !== epoch.current) return;
      const held = await lockedCounts(store);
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
      setLocked(!!held.locked);
      setCount(count + held.pending);
      setSubCount(subs + held.submissions);
      setDue(retry ? Date.parse(retry) : undefined);
      if (!count && !subs) setLastFailure(undefined);
      setSyncState(running.current ? 'syncing' : failed ? 'error' : !navigator.onLine ? 'offline' :
        count || subs || held.locked ? (retry && Date.parse(retry) > Date.now() ? 'error' : 'pending') : 'synced');
    } catch {
      if (store === db) {
        setDue(undefined);
        setSyncState('error');
      }
    }
  }, [store, current]);

  // Other tabs (including older builds) do not dispatch our window events.
  useEffect(() => {
    if (!store.ownerId) return;
    const changes = liveQuery(async () => {
      await store.users.get(store.ownerId!);
      await store.transactionLogs.count();
      await store.cachedSubmissions.count();
      await store.privateCache.count();
    }).subscribe({
      next: () => {
        if (running.current) void current();
        else void refreshLogs();
      },
      error: () => setSyncState('error'),
    });
    return () => changes.unsubscribe();
  }, [store, store.verifier, refreshLogs, current]);

  const refreshAccess = useCallback(async (full = true) => {
    if (!navigator.onLine || store !== db || !store.ownerId || !role || role === 'admin' || !await current()) return;
    if (!enabled) {
      if (full && isOfflineSession && !isReAuthModalOpen) setPrompt(true);
      return;
    }
    if (accessTask.current) return accessTask.current;
    setRefreshingAccess(true);
    const task = refreshCourseAccess(store, role).then(async ({ changed }) => {
      if (!await current()) return;
      if (full || changed || catalogIncomplete(store)) {
        await rehydrateStorage(true);
        if (store === db) notifyStorageUpdated();
      } else await rehydrateStorage(false, true);
      if (store === db) setAccessError(catalogIncomplete(store));
    }).catch(async () => {
      if (!await current()) return;
      setAccessError(true);
      // Grades and personal history are independent of current access.
      await rehydrateStorage(false, true);
    }).finally(() => {
      accessTask.current = null;
      if (store === db) setRefreshingAccess(false);
    });
    accessTask.current = task;
    return task;
  }, [enabled, isOfflineSession, isReAuthModalOpen, store, role, current]);

  const syncNow = useCallback(async (manual = false): Promise<SyncFailure | undefined> => {
    if (running.current || store !== db || !store.ownerId) return undefined;
    if (!navigator.onLine) return 'offline';
    if (!await current() || running.current) return;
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
      if (manual) await refreshAccess();
      if (store === db) setLastFailure(failure);
    } catch {
      if (await current()) showSystemMessage('SYNC_FAILED');
    } finally {
      running.current = false;
      await refreshLogs();
    }
    return failure;
  }, [enabled, store, current, showSystemMessage, refreshLogs, refreshAccess, isOfflineSession, isReAuthModalOpen]);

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
    if (stale || !enabled || !isOnline || due === undefined || syncState === 'syncing') return;
    const timer = setTimeout(() => void syncNow(), Math.max(100, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, stale, enabled, isOnline, syncNow, syncState, pendingCount]);

  useEffect(() => {
    if (stale || !enabled || !isOnline || !store.ownerId) return;
    void refreshAccess();
    const poll = setInterval(() => void refreshAccess(false), 30000);
    return () => clearInterval(poll);
  }, [stale, enabled, isOnline, store, refreshAccess]);

  const clearSyncedLogs = useCallback(async () => {
    if (store !== db || !store.ownerId) return;
    await store.transactionLogs.where('status').equals('synced').delete();
    await refreshLogs();
    notifyStorageUpdated();
  }, [refreshLogs, store]);

  const value = useMemo(() => ({ stale, isOnline, syncState, pendingLogs, pendingCount, hasLockedWork,
    accessError, refreshingAccess, refreshAccess,
    pendingSubmissionsCount, lastFailure, syncNow, clearSyncedLogs, refreshLogs }),
  [stale, isOnline, syncState, pendingLogs, pendingCount, hasLockedWork, accessError, refreshingAccess, refreshAccess, pendingSubmissionsCount, lastFailure, syncNow, clearSyncedLogs, refreshLogs]);

  return <SyncContext.Provider value={value}>
    {children}
    {!stale && prompt && isOfflineSession && !isReAuthModalOpen && <SyncSignIn onClose={() => setPrompt(false)} />}
    {blockingMessage && <SystemModal isOpen={blockingMessage.isOpen} onClose={closeBlockingMessage}
      title={blockingMessage.title} body={blockingMessage.body} type={blockingMessage.type} />}
  </SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSync must be used within a SyncProvider');
  return ctx;
}
