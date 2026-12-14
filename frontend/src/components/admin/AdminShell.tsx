'use client';

import React, { useState, useEffect } from 'react';
import { Header } from '@/components/shell/Header';
import { AdminSidebar } from './AdminSidebar';
import { ToastContainer } from '@/components/ui/Toast';
import { startViewTransition } from '@/lib/view-transition';
import { useI18n } from '@/context/I18nContext';

interface AdminShellProps {
  currentTab?: string;
  onTabChange?: (tab: string) => void;
  children: (activeTab: string, setActiveTab: (tab: string) => void) => React.ReactNode;
}

export const AdminShell: React.FC<AdminShellProps> = ({ currentTab, children, onTabChange }) => {
  const [activeTab, setActiveTabState] = useState<string>(currentTab || 'adminDashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const { t, direction } = useI18n();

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

  // Close the mobile drawer with Escape.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  // Keyboard Shortcuts (Alt+1 .. Alt+2)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const keyNum = parseInt(e.key, 10);
        if (keyNum >= 1 && keyNum <= 2) {
          e.preventDefault();
          const adminTabs = [
            'adminDashboard',
            'userManagement',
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
  }, []);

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
        setActiveTab={handleSetActiveTab}
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Header onMenuToggle={() => setMobileMenuOpen(prev => !prev)} menuOpen={mobileMenuOpen} />

        <main id="admin-main-content" className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto" tabIndex={-1}>
          {children(effectiveActiveTab, handleSetActiveTab)}
        </main>
      </div>

      <ToastContainer />
    </div>
  );
};
