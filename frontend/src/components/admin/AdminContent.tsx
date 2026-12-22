'use client';

import React, { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { api } from '@/lib/api';
import type { PlacementStudent } from './PlaceStudentsButton';
import { useSearchParams, useRouter } from 'next/navigation';
import { HelpView } from '@/components/help/HelpView';
import { PlatformOverview } from '@/components/admin/PlatformOverview';
import { AdminShell } from '@/components/admin/AdminShell';
import { AdminDashboardView } from '@/components/admin/AdminDashboardView';
import { UserManagementView } from '@/components/admin/UserManagementView';
import { LoginForm } from '@/components/auth/LoginForm';
import { AppShellSkeleton } from '@/components/ui/Skeletons';
import { useAuth } from '@/context/AuthContext';
import { useOverlay } from '@/context/OverlayContext';
import { startViewTransition } from '@/lib/view-transition';

const CohortManagement = dynamic(() => import('./CohortManagement').then(m => m.CohortManagement), {
  ssr: false,
  loading: () => <AppShellSkeleton />,
});

export function AdminContent() {
  const { isAuthenticated, user, isRestoring } = useAuth();
  const { showToast } = useOverlay();
  const router = useRouter();

  // RBAC Guard Effect: Non-admin users redirected back to main portal
  useEffect(() => {
    if (user && user.role !== 'admin') {
      router.replace('/');
    }
  }, [user, router]);

  // Zero-FOUC & Hydration Guard
  if (isRestoring && !user) {
    return <AppShellSkeleton />;
  }

  // Auth Guard: Require Login
  if (!isAuthenticated && !user) {
    return (
      <LoginForm
        onSuccess={role => {
          showToast('Admin Authentication Successful', 'success', 'Welcome back, Administrator!');
          if (role === 'admin') {
            router.replace('/admin', { scroll: false });
          } else {
            router.replace('/', { scroll: false });
          }
        }}
      />
    );
  }

  // RBAC Guard: Non-admin users redirected back to main portal
  if (user?.role !== 'admin') return null;

  // Remount when the account changes so another administrator cannot inherit a selection.
  return <AdminWorkspace key={user.id} adminId={user.id} />;
}

function AdminWorkspace({ adminId }: { adminId: string }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [savedTab, setSavedTab] = useState(() => {
    try { return localStorage.getItem('asala_admin_tab'); }
    catch { return null; }
  });
  const [cohortsEnabled, setCohortsEnabled] = useState(false);
  const [imported, setImported] = useState<PlacementStudent[]>();

  useEffect(() => {
    let request: AbortController | undefined;
    const checkMode = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      api.get('/admin/cohort-mode', { signal, headers: { 'X-Asala-Actor': adminId } })
        .then(({ data }) => {
          if (!signal.aborted) setCohortsEnabled(data?.mode === 'prepare' || data?.mode === 'enforce');
        })
        .catch(() => {
          if (!signal.aborted) setCohortsEnabled(false);
        });
    };
    checkMode();
    window.addEventListener('online', checkMode);
    return () => {
      request?.abort();
      window.removeEventListener('online', checkMode);
    };
  }, [adminId]);

  const requested = searchParams.get('tab') || savedTab;
  const currentTab = requested === 'userManagement' || requested === 'about' || requested === 'help' || (requested === 'cohorts' && cohortsEnabled)
    ? requested : 'adminDashboard';

  useEffect(() => {
    if (currentTab !== 'cohorts') setImported(undefined);
  }, [currentTab]);

  const navigate = (tab: string) => {
    startViewTransition(() => {
      try { localStorage.setItem('asala_admin_tab', tab); }
      catch { /* Keep navigating even if browser storage is disabled. */ }
      setSavedTab(tab);
      // These pages are already in the shell. Avoid a Next server request on entry.
      if (tab === 'help' || tab === 'about') window.history.replaceState(null, '', `/admin?tab=${tab}`);
      else router.replace(`/admin?tab=${tab}`, { scroll: false });
    });
  };

  return (
    <AdminShell currentTab={currentTab} onTabChange={navigate} cohortsEnabled={cohortsEnabled}>
      {(activeTab, setActiveTab, startTour) => {
        switch (activeTab) {
          case 'about':
            return <PlatformOverview cohortsEnabled={cohortsEnabled} onNavigate={setActiveTab} />;
          case 'help':
            return <HelpView role="admin" cohortsEnabled={cohortsEnabled}
              onNavigate={setActiveTab} onStartTour={startTour} />;
          case 'cohorts':
            return <CohortManagement imported={imported} onImportedClear={() => setImported(undefined)} />;
          case 'userManagement':
            return <UserManagementView onPlaceStudents={cohortsEnabled ? students => {
              setImported(students);
              navigate('cohorts');
            } : undefined} />;
          default:
            return <AdminDashboardView onNavigateTab={navigate} />;
        }
      }}
    </AdminShell>
  );
}
