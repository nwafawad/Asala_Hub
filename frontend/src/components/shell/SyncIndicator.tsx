'use client';

import React, { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useSync, type SyncState } from '@/context/SyncContext';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { StatusPill, type StatusVariant } from '@/components/ui/StatusPill';
import { RefreshCw, Database, Trash2, AlertCircle } from 'lucide-react';
import { failureText, syncErrorText } from '@/lib/syncErrors';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

const syncVariantMap: Record<SyncState, { variant: StatusVariant; key: string; animate: boolean }> = {
  synced: { variant: 'success', key: 'synced', animate: false },
  offline: { variant: 'warning', key: 'offline', animate: false },
  pending: { variant: 'info', key: 'pending', animate: true },
  syncing: { variant: 'info', key: 'syncing', animate: true },
  error: { variant: 'danger', key: 'error', animate: false },
};

export const SyncIndicator: React.FC = () => {
  const { isOfflineSession } = useAuth();
  const { isOnline, syncState, pendingCount, pendingLogs, hasLockedWork, lastFailure, syncNow, clearSyncedLogs } = useSync();
  const { t } = useI18n();
  const { showToast } = useOverlay();
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);

  const { variant, key, animate } = syncVariantMap[syncState];
  const needsLogin = isOnline && isOfflineSession;
  const labelText = needsLogin ? t.syncStatus.signIn : syncState === 'pending' ? `${t.syncStatus.pending} (${pendingCount})` : t.syncStatus[key as keyof typeof t.syncStatus];
  // Explain why queued work is still waiting: offline, server asleep, sign-in expired and so on.
  const reason = needsLogin ? undefined : !isOnline && pendingCount ? failureText(t, 'offline')
    : lastFailure && pendingCount ? failureText(t, lastFailure) : undefined;

  const handleSyncClick = async () => {
    if (needsLogin) setIsDrawerOpen(false);
    else showToast(t.syncStatus.syncing, 'info');
    const failure = await syncNow(true);
    if (failure && !needsLogin) showToast(t.syncErrors.toastTitle, 'error', failureText(t, failure));
  };

  return (
    <>
      <button
        onClick={() => needsLogin ? void syncNow() : setIsDrawerOpen(true)}
        className="inline-flex items-center justify-center min-w-0 sm:shrink-0 max-lg:min-h-11 cursor-pointer hover:opacity-80 transition-opacity"
        title={reason ?? t.syncStatus.statusTitle}
      >
        <StatusPill
          label={labelText}
          variant={needsLogin ? 'warning' : variant}
          dotAnimation={animate}
          className="min-w-0 max-sm:px-1.5 max-sm:gap-1 max-sm:text-[11px] [&>span]:shrink-0"
        />
      </button>

      <Dialog.Root open={isDrawerOpen} onOpenChange={setIsDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs animate-in fade-in-0" />
          <Dialog.Content className="fixed inset-y-0 end-0 z-50 w-full max-w-md overflow-y-auto bg-card border-s border-border p-6 shadow-2xl flex flex-col gap-5 animate-in slide-in-from-right rtl:slide-in-from-left duration-200">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 shrink-0 text-primary" />
                <Dialog.Title className="text-lg font-semibold font-heading text-foreground">
                  {t.syncStatus.queueDrawerTitle}
                </Dialog.Title>
              </div>
              <Dialog.Close aria-label={t.ui.close} className="inline-flex items-center justify-center shrink-0 max-lg:size-11 rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="w-5 h-5" />
              </Dialog.Close>
            </div>

            <Dialog.Description className="text-xs text-muted-foreground">
              {t.syncStatus.queueDrawerSubtitle}
            </Dialog.Description>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-muted/50 p-3 rounded-xl sm:border border-border">
              <div className="flex items-center justify-center gap-2">
                <span className="text-xs font-medium text-foreground">
                  Status:
                </span>
                <StatusPill label={labelText} variant={needsLogin ? 'warning' : variant} />
              </div>
              <button
                onClick={handleSyncClick}
                disabled={!isOnline || syncState === 'syncing' || (!needsLogin && pendingCount === 0)}
                title={needsLogin ? t.syncStatus.signInHelp : pendingCount === 0 ? t.syncStatus.queueClean : t.syncStatus.triggerSync}
                className="inline-flex items-center justify-center shrink-0 max-lg:min-h-11 gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncState === 'syncing' ? 'animate-spin' : ''}`} />
                {needsLogin ? t.syncStatus.signIn : t.syncStatus.syncNow}
              </button>
            </div>

            {reason && (
              <div role="status" className="flex items-start gap-2 p-3 rounded-xl border border-destructive/20 bg-destructive/10 text-xs text-destructive">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{reason}</span>
              </div>
            )}

            <div className="flex sm:justify-end max-sm:px-3">
              <button
                onClick={async () => {
                  await clearSyncedLogs();
                  showToast('Queue cleaned', 'info');
                }}
                className="inline-flex items-center justify-center max-sm:w-full max-lg:min-h-11 gap-1.5 px-3 py-2 rounded-lg border border-border bg-background text-xs text-muted-foreground hover:text-destructive hover:bg-muted transition-colors cursor-pointer"
                title={t.syncStatus.clearCompleted}
              >
                <Trash2 className="w-4 h-4" />
                <span>{t.syncStatus.clearCompleted}</span>
              </button>
            </div>

            <div className="flex-1 min-h-32 overflow-y-auto flex flex-col gap-2 pe-1">
              {pendingLogs.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  {hasLockedWork ? t.auth.lockedWork : t.syncStatus.emptyQueue}
                </div>
              ) : (
                pendingLogs.map(log => (
                  <div
                    key={log.id}
                    className="p-3 rounded-xl border border-border bg-background flex flex-col gap-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs wrap-anywhere font-semibold text-foreground">
                        {log.action}
                      </span>
                      <StatusPill
                        label={log.status}
                        variant={log.status === 'synced' ? 'success' : 'warning'}
                      />
                    </div>
                    <p className={`text-xs ${!log.errorMessage ? 'text-muted-foreground truncate'
                      : log.status === 'failed' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'}`}>
                      {log.errorMessage ? syncErrorText(t, log) : t.syncStatus.protected}
                    </p>
                    <span className="text-[10px] text-muted-foreground/70">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};
