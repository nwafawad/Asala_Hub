'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useSync } from '@/context/SyncContext';
import { db, type AsalaHubDatabase } from '@/lib/db';
import {
  readCourseRoster, readOwnedCourses, refreshCourseRoster, refreshOwnedCourses, rosterDenial,
} from '@/lib/roster';

type Snapshot<T> = {
  store: AsalaHubDatabase;
  key: string;
  data?: T;
  loading?: boolean;
  error?: boolean;
  disabled?: boolean;
};

function useSnapshot<T>(key: string, read: (store: AsalaHubDatabase, key: string) => Promise<T | undefined>,
  request: (store: AsalaHubDatabase, key: string) => Promise<T>) {
  const store = db;
  const { user, isOfflineSession, isReAuthModalOpen } = useAuth();
  const { isOnline } = useSync();
  const enabled = !!key && user?.role === 'educator' && user.id === store.ownerId && !isReAuthModalOpen;
  const offline = !isOnline || !!isOfflineSession || (typeof navigator !== 'undefined' && !navigator.onLine);
  const [snapshot, setSnapshot] = useState<Snapshot<T>>();
  const run = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const id = ++run.current;
    const current = () => id === run.current && db === store && !store.abort.signal.aborted;
    const state: Snapshot<T> = { store, key };
    setSnapshot(old => ({ ...state, data: old?.store === store && old.key === key ? old.data : undefined, loading: true }));
    try {
      // A corrupt or unreadable cache can still be repaired by a full online read.
      const saved = await read(store, key).catch(() => undefined);
      if (!current()) return;
      state.data = saved;
      if (!offline) {
        if (saved) setSnapshot({ ...state, loading: true });
        state.data = await request(store, key);
      }
    } catch (error) {
      const denial = rosterDenial(error);
      if (denial) {
        // Never fall back to a cached copy after a denial or a disabled register.
        state.data = undefined;
        state.disabled = denial === 'disabled';
        state.error = !state.disabled;
      } else {
        state.error = true;
        // Another tab may have committed while this request was in flight.
        // Show the current cache, which still holds the last good copy otherwise.
        if (current()) state.data = await read(store, key).catch(() => state.data);
      }
    }
    if (current()) setSnapshot(state);
  }, [enabled, key, offline, read, request, store]);

  useEffect(() => {
    void refresh();
    return () => { run.current++; };
  }, [refresh]);

  const active = enabled && snapshot?.store === store && snapshot.key === key ? snapshot : undefined;
  return { data: active?.data, loading: enabled && (!active || !!active.loading), error: !!active?.error,
    disabled: !!active?.disabled, offline, refresh };
}

export function useOwnedCourses() {
  const { data, ...status } = useSnapshot('courses', readOwnedCourses, refreshOwnedCourses);
  const [selected, setCourseId] = useState('');
  const courses = data ?? [];
  const courseId = courses.some(course => course.id === selected) ? selected : courses[0]?.id ?? '';
  // Once the initial list is complete, keep the course even if a refresh
  // inserts a newer one at the top of the list.
  useEffect(() => {
    if (!status.loading && courseId) setCourseId(courseId);
  }, [status.loading, courseId]);
  return { ...status, courses, courseId, setCourseId };
}

export function useCourseRoster(courseId = '') {
  const { data: roster, ...status } = useSnapshot(courseId, readCourseRoster, refreshCourseRoster);
  const [selected, select] = useState({ courseId, id: '' });
  const cohortId = selected.courseId === courseId && roster?.cohorts.some(c => c.id === selected.id)
    ? selected.id : '';
  const setCohortId = useCallback((id: string) => select({ courseId, id }), [courseId]);
  const students = useMemo(() => roster?.students.filter(student =>
    !cohortId || student.cohort_ids.includes(cohortId)) ?? [], [roster, cohortId]);
  return { ...status, roster, cohortId, setCohortId, students };
}
