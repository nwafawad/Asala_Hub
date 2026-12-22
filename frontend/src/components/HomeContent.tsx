'use client';

import React, { useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { HelpView } from '@/components/help/HelpView';
import { AppShell } from '@/components/shell/AppShell';
import { AppShellSkeleton, SkeletonCard } from '@/components/ui/Skeletons';
import { MyWork } from '@/components/student/MyWork';
import { CourseBrowser } from '@/components/student/CourseBrowser';
import { AssignmentListView } from '@/components/student/AssignmentListView';
import { AssignmentWorkspace } from '@/components/student/AssignmentWorkspace';
import { ProgressTracker } from '@/components/student/ProgressTracker';
import { DashboardView } from '@/components/student/DashboardView';
import { SyncQueueView } from '@/components/student/SyncQueueView';
import { SettingsView } from '@/components/shell/SettingsView';

const CourseBuilder = dynamic(() => import('@/components/educator/CourseBuilder').then(m => m.CourseBuilder), {
  loading: () => <SkeletonCard />,
});
const GradeBook = dynamic(() => import('@/components/educator/GradeBook').then(m => m.GradeBook), {
  loading: () => <SkeletonCard />,
});
const CohortRoster = dynamic(() => import('@/components/educator/CohortRoster').then(m => m.CohortRoster), {
  loading: () => <SkeletonCard />,
});
const PerformanceDashboard = dynamic(() => import('@/components/educator/PerformanceDashboard').then(m => m.PerformanceDashboard), {
  loading: () => <SkeletonCard />,
});
import { useI18n } from '@/context/I18nContext';
import { useSync } from '@/context/SyncContext';
import { useAuth } from '@/context/AuthContext';
import { isEducatorUser } from '@/lib/utils';

export function HomeContent() {
  const { t } = useI18n();
  const { user, isRestoring, extendSession } = useAuth();
  const { isOnline } = useSync();
  const searchParams = useSearchParams();
  const router = useRouter();

  const [overrideTab, setOverrideTabState] = useState<string | null>(null);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);

  const isEducator = isEducatorUser(user);

  // Admin Role Guard: redirect to /admin console
  useEffect(() => {
    if (user && user.role === 'admin') {
      router.replace('/admin');
    }
  }, [user, router]);

  useEffect(() => {
    if (typeof window !== 'undefined' && !searchParams.get('tab')) {
      try {
        const savedTab = localStorage.getItem(isEducator ? 'asala_educator_tab' : 'asala_student_tab');
        if (savedTab) setOverrideTabState(savedTab);
      } catch { /* Use the role default if browser storage is disabled. */ }
    }
  }, [isEducator, searchParams]);

  const handleTabNavigate = (tab: string, setActiveTab?: (t: string) => void) => {
    if (setActiveTab) setActiveTab(tab);
    if (extendSession) extendSession();
    try {
      localStorage.setItem(isEducator ? 'asala_educator_tab' : 'asala_student_tab', tab);
    } catch { /* The current tab still works without saved preferences. */ }
    setOverrideTabState(tab);
    // Help is already in the shell. Avoid a Next server request on entry.
    if (tab === 'help') window.history.replaceState(null, '', '/?tab=help');
    else router.replace(`/?tab=${tab}`, { scroll: false });
  };

  // Restoring & Zero-FOUC Guard
  if (isRestoring && !user) {
    return <AppShellSkeleton />;
  }

  // Admin Role Guard render check
  if (user && user.role === 'admin') {
    return null;
  }

  // HomeEntry shows the public page to guests.
  if (!user) return null;

  const rawTab = searchParams.get('tab');
  const defaultTab = isEducator ? 'curriculum' : 'courses';
  let currentTab = overrideTab || rawTab || defaultTab;

  // Role Sanitization Guard
  if (isEducator && ['courses', 'dashboard', 'myWork', 'assignments', 'progress'].includes(currentTab)) {
    currentTab = 'curriculum';
  } else if (
    !isEducator &&
    (currentTab === 'curriculum' || currentTab === 'gradeBook' || currentTab === 'roster' || currentTab === 'analytics')
  ) {
    currentTab = 'courses';
  }

  return (
    <AppShell
      currentTab={currentTab}
      onTabChange={tab => handleTabNavigate(tab)}
    >
      {(activeTab, setActiveTab, startTour) => {
        const effectiveTab = currentTab || activeTab;

        switch (effectiveTab) {
          case 'curriculum':
            return <CourseBuilder />;
          case 'gradeBook':
            return <GradeBook />;
          case 'roster':
            return <CohortRoster />;
          case 'analytics':
            return <PerformanceDashboard />;
          case 'courses':
            return (
              <CourseBrowser
                onOpenAssignment={id => {
                  setSelectedAssignmentId(id);
                  handleTabNavigate('assignments', setActiveTab);
                }}
              />
            );
          case 'assignments':
            return selectedAssignmentId ? (
              <AssignmentWorkspace
                assignmentId={selectedAssignmentId}
                onBack={() => setSelectedAssignmentId(null)}
              />
            ) : (
              <AssignmentListView
                onSelectAssignment={assignId => setSelectedAssignmentId(assignId)}
              />
            );
          case 'myWork':
            return <MyWork onReview={() => handleTabNavigate('syncQueue', setActiveTab)} />;
          case 'progress':
            return <ProgressTracker />;
          case 'syncQueue':
            return <SyncQueueView />;
          case 'help':
            return <HelpView role={isEducator ? 'educator' : 'student'}
              onNavigate={setActiveTab} onStartTour={startTour} />;
          case 'settings':
            return <SettingsView />;
          case 'dashboard':
          default:
            return isEducator ? (
              <CourseBuilder />
            ) : (
              <DashboardView
                user={user}
                isOnline={isOnline}
                t={t}
                onNavigate={tab => handleTabNavigate(tab, setActiveTab)}
              />
            );
        }
      }}
    </AppShell>
  );
}
