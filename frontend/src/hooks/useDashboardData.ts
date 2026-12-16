import { useState, useEffect, useCallback, useRef } from 'react';
import { readStudentCatalog } from '@/lib/studentCatalog';
import { db, isAssignmentModule, type CachedCourse, type CachedModule, type TransactionLogItem } from '@/lib/db';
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

  const ticket = useRef(0);
  const loadData = useCallback(async (localOnly = false) => {
    const store = db;
    const id = ++ticket.current;
    try {
      const [{ courses, modules }, logs, accepted] = await Promise.all([
        readStudentCatalog(store),
        store.transactionLogs.reverse().filter(log => log.status !== 'superseded').limit(3).toArray(),
        store.cachedSubmissions.where('syncStatus').equals('synced').toArray(),
      ]);
      if (store !== db || id !== ticket.current) return;
      const tasks = modules.filter(isAssignmentModule);
      const generations = new Map(tasks.map(task => [task.assignmentId ?? task.id, task.assessmentGeneration ?? 0]));
      const completed = modules.filter(m => m.isCompleted).length;
      setCourses(courses);
      setAssignments(tasks);
      setRecentLogs(logs);
      setStats({
        courseCount: courses.length,
        completedModules: completed,
        totalModules: modules.length,
        submissionCount: accepted.filter(item => generations.get(item.assignmentId) === (item.assessmentGeneration ?? 0)).length,
        completionRate: modules.length ? Math.round((completed / modules.length) * 100) : 0,
      });
      if (!localOnly && navigator.onLine) void rehydrateStorage();
    } catch {
      if (id === ticket.current) {
        setCourses([]);
        setAssignments([]);
      }
    } finally {
      if (id === ticket.current) setIsLoading(false);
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
