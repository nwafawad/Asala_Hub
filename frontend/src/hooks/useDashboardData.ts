import { useState, useEffect, useCallback } from 'react';
import { db, isAssignmentModule, seedInitialMockData, type CachedCourse, type CachedModule, type TransactionLogItem } from '@/lib/db';
import { DashboardStats } from '@/types/dashboard';
import { rehydrateStorage } from '@/lib/rehydrate';
import { useStorageUpdateListener } from './useStorageUpdateListener';

export function useDashboardData() {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [stats, setStats] = useState<DashboardStats>({
    courseCount: 0,
    completedModules: 0,
    totalModules: 0,
    submissionCount: 0,
    completionRate: 0,
  });
  const [courses, setCourses] = useState<CachedCourse[]>([]);
  const [assignments, setAssignments] = useState<CachedModule[]>([]);
  const [recentLogs, setRecentLogs] = useState<TransactionLogItem[]>([]);

  const loadData = useCallback(async (localOnly = false) => {
    try {
      await seedInitialMockData();
      // 1. Instant Load from IndexedDB cache
      let [cList, mList, logsList, subCount] = await Promise.all([
        db.cachedCourses.toArray(),
        db.cachedModules.toArray(),
        db.transactionLogs.reverse().filter(log => log.status !== 'superseded').limit(3).toArray(),
        db.cachedSubmissions.where('syncStatus').equals('synced').count(),
      ]);

      let completedCount = mList.filter(m => m.isCompleted).length;
      let totalCount = mList.length;
      let rate = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

      setCourses(cList);
      setAssignments(mList.filter(isAssignmentModule));
      setRecentLogs(logsList);
      setStats({
        courseCount: cList.length,
        completedModules: completedCount,
        totalModules: totalCount,
        submissionCount: subCount,
        completionRate: rate,
      });

      // 2. Background sync with backend API if online
      if (!localOnly && navigator.onLine) {
        try {
          await rehydrateStorage();
          // Re-fetch updated IndexedDB data for UI
          const [updatedCourses, updatedSubCount] = await Promise.all([
            db.cachedCourses.toArray(),
            db.cachedSubmissions.where('syncStatus').equals('synced').count(),
          ]);

          setCourses(updatedCourses);
          setStats(prev => ({
            ...prev,
            courseCount: updatedCourses.length,
            submissionCount: updatedSubCount,
          }));
        } catch (syncErr) {
          // Suppress sync errors in background
        }
      }
    } catch (err) {
      console.error('Error loading dashboard data:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useStorageUpdateListener(useCallback(() => { void loadData(true); }, [loadData]));

  return {
    isLoading,
    stats,
    courses,
    assignments,
    recentLogs,
    refreshDashboard: loadData,
  };
}
