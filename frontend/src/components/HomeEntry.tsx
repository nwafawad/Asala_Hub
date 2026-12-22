'use client';

import React, { useEffect, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { GuestEntry } from '@/components/landing/GuestEntry';
import { AppShellSkeleton, SkeletonCard } from '@/components/ui/Skeletons';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { confirmShellReady } from '@/lib/appShell';
import { hasTabKey } from '@/lib/tabSession';

// Keep the placeholder up through a brief signal loss before showing an error.
async function retry<T>(load: () => Promise<T>, attempts = 4): Promise<T> {
  try { return await load(); }
  catch (error) {
    if (attempts <= 1) throw error;
    await new Promise(resolve => setTimeout(resolve, 3000));
    return retry(load, attempts - 1);
  }
}

// The signed-in app and the sign-in form stay out of the landing page's scripts.
const loadApp = () => retry(() => import('@/components/HomeContent'));
const loadLogin = () => retry(() => import('@/components/auth/LoginForm'));
const HomeContent = dynamic(() => loadApp().then(m => m.HomeContent), {
  loading: () => <AppShellSkeleton />,
});
const LoginForm = dynamic(() => loadLogin().then(m => m.LoginForm), {
  loading: () => <div className="mx-auto max-w-md px-4 pt-20"><SkeletonCard /></div>,
});

const never = () => () => {};

// Fetch both after the page has loaded, so a later visit can sign in and work offline.
function usePrefetchApp() {
  useEffect(() => {
    const load = () => { Promise.all([loadApp(), loadLogin()]).then(confirmShellReady, () => {}); };
    const schedule = () => {
      if (window.requestIdleCallback) window.requestIdleCallback(load, { timeout: 3000 });
      else window.setTimeout(load, 1500);
    };
    if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, { once: true });
    return () => window.removeEventListener('load', schedule);
  }, []);
}

export function HomeEntry() {
  const { t } = useI18n();
  const { user, isRestoring } = useAuth();
  const { showToast } = useOverlay();
  const router = useRouter();
  // False on the server and during hydration, where everyone gets the landing markup.
  const hydrated = useSyncExternalStore(never, () => true, () => false);
  usePrefetchApp();

  useEffect(() => {
    if (hydrated) document.documentElement.removeAttribute('data-boot');
  }, [hydrated]);

  if (hydrated && (user || (isRestoring && hasTabKey()))) return <HomeContent />;

  return <>
    <div className="in-data-boot:hidden">
      <GuestEntry>
        <LoginForm
          onSuccess={role => {
            showToast(t.auth.success, 'success', t.auth.welcome);
            if (role === 'admin') {
              router.replace('/admin', { scroll: false });
            } else {
              const targetTab = role === 'student' ? 'courses' : 'curriculum';
              router.replace(`/?tab=${targetTab}`, { scroll: false });
            }
          }}
        />
      </GuestEntry>
    </div>
    {!hydrated && <div className="hidden in-data-boot:block"><AppShellSkeleton /></div>}
  </>;
}
