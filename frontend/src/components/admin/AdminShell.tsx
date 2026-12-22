'use client';

import React, { useState, useEffect } from 'react';
import { Header } from '@/components/shell/Header';
import { AdminSidebar } from './AdminSidebar';
import { GuidedTour } from '@/components/tour/GuidedTour';
import { ToastContainer } from '@/components/ui/Toast';
import { startViewTransition } from '@/lib/view-transition';
import { useI18n } from '@/context/I18nContext';

interface AdminShellProps {
  currentTab?: string;
  cohortsEnabled: boolean;
  onTabChange?: (tab: string) => void;
  children: (activeTab: string, setActiveTab: (tab: string) => void, startTour: () => void) => React.ReactNode;
}

export const AdminShell: React.FC<AdminShellProps> = ({ currentTab, children, onTabChange, cohortsEnabled }) => {
  const [activeTab, setActiveTabState] = useState<string>(currentTab || 'adminDashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const { t, direction } = useI18n();

  const effectiveActiveTab = currentTab || activeTab;

  useEffect(() => {
    if (currentTab) {
      setActiveTabState(currentTab);
    }
  }, [currentTab]);

  const handleSetActiveTab = React.useCallback((tab: string) => {
    if (onTabChange) onTabChange(tab);
    else startViewTransition(() => setActiveTabState(tab));
    setMobileMenuOpen(false);
  }, [onTabChange]);

  // Close the mobile drawer with Escape.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  // Alt+3 is available only when the server enables cohort management.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const keyNum = parseInt(e.key, 10);
        if (keyNum >= 1 && keyNum <= (cohortsEnabled ? 3 : 2)) {
          e.preventDefault();
          const adminTabs = [
            'adminDashboard',
            'userManagement',
            'cohorts',
          ];
          const target = adminTabs[keyNum - 1];
          if (target) {
            handleSetActiveTab(target);
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cohortsEnabled, handleSetActiveTab]);

  return (
    <div dir={direction} className="min-h-screen bg-background text-foreground flex antialiased selection:bg-primary/20 selection:text-primary transition-colors">
      <a
        href="#admin-main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:start-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-xl focus:shadow-lg focus:outline-none"
      >
        {t.ui.skipToContent}
      </a>

      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden animate-in fade-in duration-200"
          aria-hidden="true"
        />
      )}

      <AdminSidebar
        activeTab={effectiveActiveTab}
        cohortsEnabled={cohortsEnabled}
        setActiveTab={handleSetActiveTab}
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Header onMenuToggle={() => setMobileMenuOpen(prev => !prev)} menuOpen={mobileMenuOpen}
          onHelp={() => handleSetActiveTab('help')} />

        <main id="admin-main-content" className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto" tabIndex={-1}>
          <GuidedTour cohortsEnabled={cohortsEnabled} blocked={mobileMenuOpen}>
            {startTour => children(effectiveActiveTab, handleSetActiveTab, startTour)}
          </GuidedTour>
        </main>
      </div>

      <ToastContainer />
    </div>
  );
};
