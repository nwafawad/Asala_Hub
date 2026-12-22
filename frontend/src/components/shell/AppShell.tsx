'use client';

import React, { useState, useEffect } from 'react';
import { Header } from './Header';
import { Sidebar } from './Sidebar';
import { GuidedTour } from '@/components/tour/GuidedTour';
import { ToastContainer } from '@/components/ui/Toast';
import { startViewTransition } from '@/lib/view-transition';
import { useStorage } from '@/context/StorageContext';
import { useSync } from '@/context/SyncContext';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { isEducatorUser } from '@/lib/utils';
import { AlertTriangle, HardDrive, RefreshCw, WifiOff } from 'lucide-react';

interface AppShellProps {
  currentTab?: string;
  onTabChange?: (tab: string) => void;
  children: (activeTab: string, setActiveTab: (tab: string) => void, startTour: () => void) => React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ currentTab, children, onTabChange }) => {
  const { direction, t } = useI18n();
  const { user } = useAuth();
  const isEducator = isEducatorUser(user);
  const defaultTab = isEducator ? 'curriculum' : 'dashboard';
  const [activeTab, setActiveTabState] = useState<string>(currentTab || defaultTab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const { isNearFull, isQueueFull, usedMb, quotaMb, queueSize } = useStorage();
  // The storage warning can be put off for the rest of the session; it reappears if the
  // situation changes from "storage low" to "queue full" (F-09).
  const [dismissedWarning, setDismissedWarning] = useState<'queue' | 'storage' | null>(null);
  const { syncNow, isOnline } = useSync();

  const effectiveActiveTab = currentTab || activeTab;

  useEffect(() => {
    if (currentTab) {
      setActiveTabState(currentTab);
    }
  }, [currentTab]);

  const handleSetActiveTab = (tab: string) => {
    if (onTabChange) onTabChange(tab);
    startViewTransition(() => {
      setActiveTabState(tab);
    });
    setMobileMenuOpen(false);
  };

  // Desktop Keyboard Shortcuts (Alt+1 .. Alt+6) for power navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const keyNum = parseInt(e.key, 10);
        if (keyNum >= 1 && keyNum <= 6) {
          e.preventDefault();
          const educatorTabs = ['curriculum', 'gradeBook', 'roster', 'analytics', 'syncQueue', 'settings'];
          const studentTabs = ['courses', 'assignments', 'progress', 'syncQueue', 'settings', 'myWork'];
          const targetTabs = isEducator ? educatorTabs : studentTabs;
          const target = targetTabs[keyNum - 1];
          if (target) {
            handleSetActiveTab(target);
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEducator]);

  useEffect(() => {
    const mainEl = document.getElementById('main-content');
    if (mainEl) {
      // preventScroll keeps the page heading from sliding under the sticky header (F-17).
      mainEl.focus({ preventScroll: true });
      mainEl.scrollTop = 0;
    }
  }, [effectiveActiveTab]);

  const warningKind: 'queue' | 'storage' | null = isQueueFull ? 'queue' : isNearFull ? 'storage' : null;
  const showBlockingModal = warningKind !== null && dismissedWarning !== warningKind;

  return (
    <div dir={direction} className="min-h-screen bg-background text-foreground flex antialiased selection:bg-primary/20 selection:text-primary transition-colors relative">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:start-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-xl focus:shadow-lg focus:outline-none"
      >
        {t.ui.skipToContent}
      </a>

      {/* Backdrop overlay for mobile drawer */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden animate-in fade-in duration-200"
          aria-hidden="true"
        />
      )}

      <Sidebar
        activeTab={effectiveActiveTab}
        setActiveTab={handleSetActiveTab}
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Header onMenuToggle={() => setMobileMenuOpen(prev => !prev)} menuOpen={mobileMenuOpen}
          onHelp={() => handleSetActiveTab('help')} />

        {!isOnline && (
          <div role="status" className="bg-amber-500/15 text-amber-900 dark:text-amber-300 border-b border-amber-500/30 px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 text-xs font-semibold animate-in slide-in-from-top duration-300">
            <div className="flex items-center gap-2.5">
              <WifiOff className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                <strong>{t.ui.offlineTitle}</strong> {t.ui.offlineBody}
              </span>
            </div>
            <button
              onClick={() => handleSetActiveTab('syncQueue')}
              className="inline-flex items-center justify-center max-sm:min-h-11 gap-1 px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-900 dark:text-amber-200 text-[11px] font-bold shrink-0 transition-colors cursor-pointer"
            >
              <span>{t.ui.inspectQueue}</span>
            </button>
          </div>
        )}

        <main id="main-content" className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto" tabIndex={-1}>
          <GuidedTour key={user?.id} blocked={mobileMenuOpen || showBlockingModal}>
            {startTour => children(activeTab, handleSetActiveTab, startTour)}
          </GuidedTour>
        </main>
      </div>
      <ToastContainer />

      {/* Blocking Storage / Queue Governance Overlay Modal (FR 2.2 Transaction Log Queueing & NFR 1 Local Offline Data Security) */}
      {showBlockingModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="storage-warning-title"
            aria-describedby="storage-warning-body"
            className="max-w-md w-full p-6 rounded-2xl bg-card border border-destructive/30 shadow-2xl flex flex-col gap-4 text-center">
            <div className="p-3.5 rounded-full bg-destructive/10 text-destructive w-14 h-14 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-8 h-8" />
            </div>
            <div className="flex flex-col gap-1">
              <h3 id="storage-warning-title" className="text-lg font-bold font-heading text-foreground">
                {isQueueFull ? t.ui.storage.queueFullTitle : t.ui.storage.lowTitle}
              </h3>
              <p id="storage-warning-body" className="text-xs text-muted-foreground leading-relaxed">
                {isQueueFull
                  ? t.ui.storage.queueFullBody.replace('{count}', String(queueSize))
                  : t.ui.storage.lowBody}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-muted/30 border border-border text-xs font-mono flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <HardDrive className="w-4 h-4 text-primary" />
                {t.ui.storage.usage}
              </span>
              <span className="font-bold text-foreground">
                {usedMb} MB / {quotaMb} MB
              </span>
            </div>

            <button
              autoFocus
              onClick={() => syncNow(true)}
              disabled={!isOnline}
              className="inline-flex items-center justify-center gap-2 w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{t.ui.storage.syncNow}</span>
            </button>
            <button
              onClick={() => setDismissedWarning(warningKind)}
              className="inline-flex items-center justify-center w-full py-2.5 rounded-xl border border-border bg-muted text-xs font-semibold text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
            >
              {t.ui.storage.dismiss}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
