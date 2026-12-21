'use client';

import React, { useState, useMemo } from 'react';
import { retryItem } from '@/lib/sync';
import { reviewEnrollment, type EnrollmentReview } from '@/lib/enrollmentRecovery';
import { Modal } from '@/components/ui/Modal';
import { failureText, syncErrorText } from '@/lib/syncErrors';
import { useSync } from '@/context/SyncContext';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { StatCard } from '@/components/ui/StatCard';
import { StatusPill } from '@/components/ui/StatusPill';
import { type TransactionLogItem, db } from '@/lib/db';
import {
  RefreshCw,
  Trash2,
  Database,
  CheckCircle2,
  AlertCircle,
  Clock,
  ChevronDown,
  ChevronUp,
  Filter,
  Layers,
  LayoutList,
  LayoutGrid,
} from 'lucide-react';

export const SyncQueueView: React.FC = () => {
  const { t, language } = useI18n();
  const recovery = t.enrollmentRecovery;
  const [review, setReview] = useState<EnrollmentReview>();
  const {
    pendingLogs,
    pendingCount,
    hasLockedWork,
    isOnline,
    syncState,
    syncNow,
    clearSyncedLogs,
    refreshAccess,
  } = useSync();
  const { showToast } = useOverlay();

  const [filterStatus, setFilterStatus] = useState<'all' | 'pending' | 'synced' | 'failed'>('all');
  const [viewMode, setViewMode] = useState<'table' | 'card'>('table');
  const [expandedLogId, setExpandedLogId] = useState<number | string | null>(null);
  const [isActionLoading, setIsActionLoading] = useState(false);

  const syncedCount = useMemo(
    () => pendingLogs.filter(l => l.status === 'synced').length,
    [pendingLogs]
  );
  const failedCount = useMemo(
    () => pendingLogs.filter(l => l.status === 'failed').length,
    [pendingLogs]
  );

  const filteredLogs = useMemo(() => {
    if (filterStatus === 'all') return pendingLogs;
    return pendingLogs.filter(l => l.status === filterStatus);
  }, [pendingLogs, filterStatus]);

  const handleManualSync = async () => {
    setIsActionLoading(true);
    try {
      const failure = await syncNow(true);
      if (failure) showToast(t.syncErrors.toastTitle, 'error', failureText(t, failure));
    } catch (err) {
      showToast('Sync Error', 'error', 'Failed to execute manual sync.');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleClearSynced = async () => {
    setIsActionLoading(true);
    try {
      await clearSyncedLogs();
      showToast('Queue Cleared', 'success', 'Removed all synced transaction records.');
    } catch (err) {
      showToast('Error', 'error', 'Failed to clear synced logs.');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleRetryItem = async (log: TransactionLogItem, confirmed?: EnrollmentReview) => {
    if (!log.id || isActionLoading) return;
    const store = db;
    setIsActionLoading(true);
    try {
      if (log.errorMessage === 'enrollment_required' && !confirmed) {
        if (!navigator.onLine) return showToast(recovery.review, 'warning', t.syncErrors.enrollment_check);
        await refreshAccess();
        if (store !== db) return;
        const preview = await reviewEnrollment(store, log);
        if (store !== db) return;
        if (typeof preview === 'string') showToast(recovery.review, 'warning', t.syncErrors[preview]);
        else setReview(preview);
        return;
      }
      const blocked = await retryItem(store, log, confirmed);
      if (blocked && store === db) showToast(t.syncErrors.toastTitle, 'warning', t.syncErrors[blocked]);
    } catch {
      if (store === db) showToast(t.syncErrors.toastTitle, 'error',
        confirmed || log.errorMessage === 'enrollment_required' ? t.syncErrors.enrollment_check : t.syncErrors.unknown);
    } finally {
      if (confirmed) setReview(undefined);
      setIsActionLoading(false);
    }
  };

  const retryLabel = (log: TransactionLogItem) => log.errorMessage === 'enrollment_required'
    ? recovery.review : t.syncStatus.retry;

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto animate-in fade-in duration-200">
      {review && (
        <Modal isOpen onClose={() => setReview(undefined)} title={recovery.review} description={recovery.help}>
          <div className="flex flex-col gap-4 text-sm wrap-anywhere">
            <h3 className="font-semibold">{language === 'ar' && review.titleAr || review.title}</h3>
            {review.answer && <p dir="auto" className="whitespace-pre-wrap rounded-xl bg-muted p-3">{review.answer}</p>}
            {review.files.length > 0 && (
              <div>
                <h4 className="font-medium">{recovery.files}</h4>
                <ul className="list-disc ps-5">
                  {review.files.map((name, i) => <li key={i} dir="auto">{name}</li>)}
                </ul>
              </div>
            )}
            {review.completed != null && <p>{review.completed ? recovery.completed : recovery.incomplete}</p>}
            {review.quizScore != null && <p>{recovery.quiz} {review.quizScore}%</p>}
            <button type="button" disabled={isActionLoading || !isOnline}
              onClick={() => handleRetryItem(review.log, review)}
              className="min-h-11 rounded-xl bg-primary text-primary-foreground font-semibold disabled:opacity-50">
              {isActionLoading ? recovery.checking : recovery.send}
            </button>
          </div>
        </Modal>
      )}

      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-card border border-border shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold font-heading text-foreground flex items-center gap-2">
              <Database className="w-5 h-5 shrink-0 text-primary" />
              {t.syncStatus.queueDrawerTitle || 'Offline Transaction Queue'}
            </h2>
            <StatusPill
              label={isOnline ? 'Online — Auto Sync Active' : 'Offline — Queueing Locally'}
              variant={isOnline ? 'success' : 'warning'}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t.syncStatus.queueDrawerSubtitle ||
              'Itemized transaction logs stored in IndexedDB awaiting backend synchronization.'}
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-col sm:flex-row sm:items-center shrink-0 gap-2">
          <button
            onClick={handleManualSync}
            disabled={isActionLoading || syncState === 'syncing' || pendingCount === 0}
            title={pendingCount === 0 ? 'Queue is clean — Nothing to sync' : 'Trigger Sync'}
            className="inline-flex items-center justify-center min-h-[44px] gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncState === 'syncing' ? 'animate-spin' : ''}`} />
            <span>{t.syncStatus.syncNow || 'Trigger Sync'}</span>
          </button>

          {syncedCount > 0 && (
            <button
              onClick={handleClearSynced}
              disabled={isActionLoading}
              className="inline-flex items-center justify-center min-h-[44px] gap-2 px-4 py-2.5 rounded-xl bg-destructive/10 text-destructive border border-destructive/20 text-xs font-semibold hover:bg-destructive/20 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t.syncStatus.clearCompleted || 'Clear Synced'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
        <StatCard
          title="Total Queue Items"
          value={pendingLogs.length}
          subtitle="IndexedDB transactionLogs"
          icon={Layers}
        />
        <StatCard
          title="Pending Sync"
          value={pendingCount}
          subtitle="Awaiting server ACK"
          icon={Clock}
          trend={{ value: `${pendingCount} queued`, isPositive: pendingCount === 0 }}
        />
        <StatCard
          title="Synced Successfully"
          value={syncedCount}
          subtitle="Acknowledged by backend"
          icon={CheckCircle2}
          trend={{ value: 'Synced', isPositive: true }}
        />
        <StatCard
          title="Failed / Rejections"
          value={failedCount}
          subtitle="Conflict or validation fail"
          icon={AlertCircle}
          trend={{ value: `${failedCount} failed`, isPositive: failedCount === 0 }}
        />
      </div>

      {/* Queue Inspector Table / List Section */}
      <div className="p-6 rounded-2xl border border-border bg-card shadow-xs flex flex-col gap-4">
        {/* Table Toolbar / Filter & View Switcher */}
        <div className="flex flex-col lg:flex-row lg:flex-wrap lg:items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex flex-col lg:flex-row lg:items-center gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Filter className="w-4 h-4 text-muted-foreground" />
              <span className="text-xs font-semibold text-foreground">Filter:</span>
              <div className="grid grid-cols-2 min-[360px]:grid-cols-4 w-full lg:w-auto lg:flex gap-1 bg-muted p-1 rounded-xl">
                {(['all', 'pending', 'synced', 'failed'] as const).map(st => (
                  <button
                    key={st}
                    onClick={() => setFilterStatus(st)}
                    className={`max-lg:min-h-11 px-1 lg:px-3 py-1 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                      filterStatus === st
                        ? 'bg-background text-foreground shadow-xs font-bold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {/* FR 3.2 (Delta Payload Transmission) View Mode Switcher */}
            <div className="grid grid-cols-2 lg:flex gap-1 bg-muted p-1 rounded-xl">
              <button
                onClick={() => setViewMode('table')}
                className={`flex items-center justify-center max-lg:min-h-11 gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                title="Table View"
              >
                <LayoutList className="w-3.5 h-3.5 text-primary" />
                <span>Table</span>
              </button>
              <button
                onClick={() => setViewMode('card')}
                className={`flex items-center justify-center max-lg:min-h-11 gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'card'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                title="Card Inspector View"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-primary" />
                <span>Cards</span>
              </button>
            </div>
          </div>

          <span className="text-xs text-muted-foreground font-mono">
            Showing {filteredLogs.length} of {pendingLogs.length} records
          </span>
        </div>

        {/* Itemized Display */}
        {filteredLogs.length === 0 ? (
          <div className="py-12 px-4 rounded-xl border border-dashed border-border bg-muted/20 text-center flex flex-col items-center justify-center gap-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-500/60" />
            <p className="text-xs font-semibold text-foreground">
              {hasLockedWork ? t.auth.lockedWork : filterStatus === 'all'
                ? t.syncStatus.emptyQueue || 'No transaction logs found in local storage.'
                : `No transaction logs matching status "${filterStatus}".`}
            </p>
            <p className="text-[11px] text-muted-foreground">
              New user edits will automatically create collision-safe UUID v4 transaction records.
            </p>
          </div>
        ) : viewMode === 'table' ? (
          /* FR 3.2 (Delta Payload Transmission) HTML Table View Structure */
          <div className="overflow-x-auto border border-border rounded-xl">
            <table className="w-full text-start border-collapse max-xl:block">
              <thead className="max-xl:sr-only">
                <tr className="bg-muted/50 border-b border-border text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  <th className="py-3 px-4">Action Type</th>
                  <th className="py-3 px-4">Target Item</th>
                  <th className="py-3 px-4">Queued At</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs max-xl:block">
                {filteredLogs.map(log => {
                  const logKey = log.id ?? log.offlineId ?? log.timestamp;
                  const isExpanded = expandedLogId === logKey;
                  const isPendingOrFailed = log.status === 'pending' || log.status === 'failed';

                  return (
                    <React.Fragment key={logKey}>
                      <tr className="hover:bg-muted/30 transition-colors max-xl:grid max-xl:grid-cols-[minmax(0,1fr)_auto] max-xl:items-center max-xl:gap-2 max-xl:p-3 max-xl:wrap-anywhere">
                        <td className="col-span-2 xl:py-3.5 xl:px-4 font-mono font-bold text-foreground">
                          <div className="flex items-center gap-2">
                            <span className="p-1 rounded bg-primary/10 text-primary">
                              <Database className="w-3.5 h-3.5" />
                            </span>
                            <span>{log.action}</span>
                          </div>
                        </td>
                        <td className="col-span-2 xl:py-3.5 xl:px-4 text-muted-foreground font-mono">
                          <span className="px-2 py-0.5 rounded bg-muted text-foreground font-medium">
                            {log.entityType}: {log.entityId.slice(0, 14)}
                          </span>
                        </td>
                        <td className="xl:py-3.5 xl:px-4 font-mono text-muted-foreground text-[11px]">
                          {new Date(log.timestamp).toLocaleString()}
                        </td>
                        <td className="xl:py-3.5 xl:px-4">
                          <StatusPill
                            label={log.status}
                            variant={
                              log.status === 'synced'
                                ? 'success'
                                : log.status === 'failed'
                                ? 'danger'
                                : 'warning'
                            }
                          />
                          {log.errorMessage && (
                            <p className={`mt-1 max-w-xs text-[11px] ${log.status === 'failed' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'}`}>
                              {syncErrorText(t, log)}
                            </p>
                          )}
                        </td>
                        <td className="col-span-2 xl:py-3.5 xl:px-4 text-end">
                          <div className="grid grid-flow-col auto-cols-fr sm:flex sm:justify-end gap-2">
                            {isPendingOrFailed && (
                              <button
                                onClick={() => handleRetryItem(log)}
                                className="inline-flex items-center justify-center max-xl:min-h-11 gap-1 px-1 sm:px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-[11px] font-semibold hover:opacity-90 transition-opacity cursor-pointer shadow-xs"
                                disabled={isActionLoading}
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>{retryLabel(log)}</span>
                              </button>
                            )}

                            <button
                              onClick={() => setExpandedLogId(isExpanded ? null : logKey)}
                              className="inline-flex items-center justify-center max-xl:min-h-11 gap-1 px-1 sm:px-2.5 py-1 rounded-lg border border-border bg-background text-muted-foreground hover:text-foreground text-[11px] font-medium transition-colors cursor-pointer"
                            >
                              <span>{isExpanded ? 'Hide Payload' : 'Inspect'}</span>
                              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-muted/20 border-b border-border max-xl:block">
                          <td colSpan={5} className="p-4 max-xl:block wrap-anywhere">
                            <div className="flex flex-col gap-2 font-mono text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className="font-bold text-foreground">
                                  Payload Inspection (Offline UUID: {log.offlineId || 'N/A'})
                                </span>
                                {log.nextRetryAt && (
                                  <span className="text-amber-600 dark:text-amber-400 font-semibold">
                                    Next Retry Schedule: {new Date(log.nextRetryAt).toLocaleTimeString()}
                                  </span>
                                )}
                              </div>
                              <pre className="p-3 rounded-lg bg-card border border-border text-[11px] font-mono text-foreground whitespace-pre-wrap overflow-x-auto leading-relaxed">
                                {log.errorMessage ? syncErrorText(t, log) : t.syncStatus.protected}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {filteredLogs.map(log => {
              const logKey = log.id ?? log.offlineId ?? log.timestamp;
              const isExpanded = expandedLogId === logKey;

              return (
                <div
                  key={logKey}
                  className={`p-4 rounded-xl border transition-all ${
                    log.status === 'failed'
                      ? 'border-destructive/30 bg-destructive/5'
                      : log.status === 'pending'
                      ? 'border-amber-500/30 bg-amber-500/5'
                      : 'border-border bg-background hover:bg-muted/30'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex min-w-0 items-start lg:items-center gap-3">
                      <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0 mt-0.5 sm:mt-0">
                        <Database className="w-4 h-4" />
                      </div>
                      <div className="flex flex-col min-w-0 wrap-anywhere gap-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-mono font-bold text-foreground">
                            {log.action}
                          </span>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground">
                            {log.entityType} ({log.entityId.slice(0, 12)})
                          </span>
                          <StatusPill
                            label={log.status}
                            variant={
                              log.status === 'synced'
                                ? 'success'
                                : log.status === 'failed'
                                ? 'danger'
                                : 'warning'
                            }
                          />
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-muted-foreground font-mono flex-wrap">
                          <span>ID: {log.offlineId ? log.offlineId.slice(0, 18) + '...' : `pk:${log.id}`}</span>
                          <span>Time: {new Date(log.timestamp).toLocaleString()}</span>
                          {log.serverSeqNum != null && (
                            <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                              Seq #{log.serverSeqNum}
                            </span>
                          )}
                          {(log.retryCount ?? 0) > 0 && (
                            <span className="text-amber-600 dark:text-amber-400">
                              Retries: {log.retryCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid sm:flex gap-2 shrink-0 sm:self-end lg:self-center">
                      {(log.status === 'failed' || log.status === 'pending') && (
                        <button
                          onClick={() => handleRetryItem(log)}
                          className="inline-flex items-center justify-center max-lg:min-h-11 gap-1 px-2.5 py-1 rounded-lg bg-muted text-foreground text-[11px] font-medium hover:bg-muted/80 transition-colors cursor-pointer"
                          disabled={isActionLoading}
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>{retryLabel(log)}</span>
                        </button>
                      )}

                      <button
                        onClick={() => setExpandedLogId(isExpanded ? null : logKey)}
                        className="inline-flex items-center justify-center max-lg:min-h-11 gap-1 px-2.5 py-1 rounded-lg bg-muted/60 text-muted-foreground text-[11px] font-medium hover:text-foreground transition-colors cursor-pointer"
                      >
                        <span>{isExpanded ? 'Hide Payload' : 'Inspect Payload'}</span>
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  {log.errorMessage && (
                    <div className="mt-3 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20 text-xs text-destructive flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{syncErrorText(t, log)}</span>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="mt-3 pt-3 border-t border-border flex flex-col gap-2">
                      <span className="text-[11px] font-semibold text-foreground flex items-center justify-between">
                        <span>Payload JSON Inspection:</span>
                        <span className="text-muted-foreground font-mono text-[10px]">
                          {log.nextRetryAt ? `Next Retry At: ${new Date(log.nextRetryAt).toLocaleTimeString()}` : ''}
                        </span>
                      </span>
                      <pre className="p-3.5 rounded-xl bg-muted/60 border border-border text-[11px] font-mono text-foreground whitespace-pre-wrap wrap-anywhere overflow-x-auto max-h-60">
                        {log.errorMessage ? syncErrorText(t, log) : t.syncStatus.protected}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
