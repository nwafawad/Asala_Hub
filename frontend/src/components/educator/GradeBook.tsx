'use client';

import { hasConfirmedGrade, readSubmissions, queueSubmission } from '@/lib/offline';

import React, { useState, useEffect } from 'react';
import { db, CachedSubmission, TransactionLogItem } from '@/lib/db';
import { generateUUID } from '@/lib/uuid';
import { rehydrateStorage } from '@/lib/rehydrate';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { useAuth } from '@/context/AuthContext';
import { useStorageUpdateListener } from '@/hooks/useStorageUpdateListener';
import { SubmissionGrader } from './SubmissionGrader';
import {
  FileCheck,
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertCircle,
  Search,
  Filter,
  Eye,
  Award,
  User,
  Paperclip,
} from 'lucide-react';
import { StatusPill } from '@/components/ui/StatusPill';
import { InfoTooltip } from '@/components/ui/InfoTooltip';

export const GradeBook: React.FC = () => {
  const { t } = useI18n();
  const { user } = useAuth();
  const { showToast } = useOverlay();
  const [submissions, setSubmissions] = useState<CachedSubmission[]>([]);
  const [moduleMetrics, setModuleMetrics] = useState({ avgCompletion: 0, cacheReadiness: 0 });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<'assignments' | 'modules'>('assignments');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'graded'>('all');
  const [activeGraderSubmission, setActiveGraderSubmission] = useState<CachedSubmission | null>(null);

  const loadSubmissions = async () => {
    const subList = await readSubmissions();
    setSubmissions(subList);
  };

  const [triggerRefresh, setTriggerRefresh] = useState(0);

  useStorageUpdateListener(React.useCallback(() => {
    setTriggerRefresh(prev => prev + 1);
  }, []));

  useEffect(() => {
    let isMounted = true;

    async function init() {
      try {
        setIsLoading(true);
        // 1. Instant Load from IndexedDB cache
        const [subList, moduleList] = await Promise.all([
          readSubmissions(),
          db.cachedModules.toArray(),
        ]);
        if (isMounted) {
          setSubmissions(subList);

          const totalModules = moduleList.length;
          if (totalModules > 0) {
            const completedCount = moduleList.filter(m => m.isCompleted).length;
            const cachedCount = moduleList.filter(m => m.isCachedOffline).length;
            setModuleMetrics({
              avgCompletion: Math.round((completedCount / totalModules) * 100),
              cacheReadiness: Math.round((cachedCount / totalModules) * 100),
            });
          } else {
            setModuleMetrics({ avgCompletion: 0, cacheReadiness: 0 });
          }
          setIsLoading(false);
        }

        // Storage notifications already reflect the latest local data. Hydrate only on entry.
        if (triggerRefresh === 0 && navigator.onLine) {
          await rehydrateStorage();
          if (isMounted) {
            const updatedSubList = await readSubmissions();
            setSubmissions(updatedSubList);
          }
        }
      } catch (err) {
        console.error('Error loading submissions for GradeBook:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    init();

    return () => {
      isMounted = false;
    };
  }, [triggerRefresh]);

  const handleSaveGrade = async (
    submissionId: string,
    score: number,
    feedback: string,
    gradeStatus: 'graded' | 'pending' | 'needs_revision'
  ) => {
    try {
      const store = db;
      const row = await store.cachedSubmissions.get(submissionId);
      const sub = activeGraderSubmission;
      if (!sub || !row || sub.id !== submissionId || sub.version !== row.version ||
          sub.syncStatus !== row.syncStatus || sub.pendingId !== row.pendingId) {
        setActiveGraderSubmission(null);
        showToast(t.syncStatus.staleGrade, 'warning');
        await loadSubmissions();
        return;
      }

      const timestamp = new Date().toISOString();

      const updatedSub: CachedSubmission = {
        ...sub,
        score,
        maxScore: sub.maxScore || 100,
        feedback,
        gradeStatus,
        gradedAt: timestamp,
        educatorId: user?.id,
        syncStatus: 'pending', // Re-queued for sync to send grade delta to central server
      };

      // Write GRADE_ASSIGNMENT transaction log (BR-4, FR-7, FR-14, FR-15)
      const logItem: TransactionLogItem = {
        offlineId: generateUUID(),
        action: 'GRADE_ASSIGNMENT',
        entityType: 'submission',
        entityId: submissionId,
        payload: {
          submissionId,
          assignmentId: sub.assignmentId,
          studentName: sub.studentName,
          version: sub.version ?? 1,
          grade: score, // Standard backend key for GradePayload validation
          score,
          feedback,
          gradeStatus,
          gradedAt: timestamp,
          serverPrecedenceOverride: true, // BR-4 Educator precedence flag
        },
        timestamp,
        status: 'pending',
      };
      await queueSubmission(store, updatedSub, logItem);

      showToast(
        t.educator.gradeBook.awaitingSync,
        'success',
        t.educator?.gradeBook?.gradeSavedToast || 'Grade saved locally. Logged for server sync.'
      );

      setActiveGraderSubmission(null);
      await loadSubmissions();
    } catch (err) {
      console.error('Error saving grade:', err);
      showToast(t.syncStatus.saveFailed, 'error');
    }
  };

  const filteredSubmissions = React.useMemo(() => {
    return submissions.filter(sub => {
      const matchesSearch =
        sub.studentName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        sub.assignmentTitle.toLowerCase().includes(searchQuery.toLowerCase());

      const isGraded = hasConfirmedGrade(sub);
      if (statusFilter === 'pending' && isGraded) return false;
      if (statusFilter === 'graded' && !isGraded) return false;

      return matchesSearch;
    });
  }, [submissions, searchQuery, statusFilter]);

  const totalCount = submissions.length;
  const gradedCount = submissions.filter(hasConfirmedGrade).length;
  const pendingCount = totalCount - gradedCount;

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto animate-in fade-in duration-200">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-card border border-border shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold font-heading text-foreground">
              {t.educator?.gradeBook?.title || 'Offline Grade Book & Submissions Grader'}
            </h2>
            <InfoTooltip
              title={t.educator?.gradeBook?.title}
              content={t.educator?.gradeBook?.precedenceBanner}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t.educator?.gradeBook?.subtitle ||
              'Review student submissions and record authoritative grades locally.'}
          </p>
        </div>
      </div>

      {/* Sub-tab Navigation Bar */}
      <div className="grid grid-cols-2 lg:flex lg:self-start gap-2 p-1.5 rounded-2xl bg-muted border border-border">
        <button
          onClick={() => setActiveTab('assignments')}
          className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 max-lg:min-h-11 px-2 sm:px-4 py-2 rounded-xl text-xs font-bold text-balance transition-all cursor-pointer ${
            activeTab === 'assignments'
              ? 'bg-card text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <FileCheck className="size-4 shrink-0 text-amber-500" />
          <span>Assignments & Graded Work</span>
        </button>

        <button
          onClick={() => setActiveTab('modules')}
          className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 max-lg:min-h-11 px-2 sm:px-4 py-2 rounded-xl text-xs font-bold text-balance transition-all cursor-pointer ${
            activeTab === 'modules'
              ? 'bg-card text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
          <span>Module Completion & Reading Progress</span>
        </button>
      </div>

      {activeTab === 'assignments' ? (
        <>
          {/* Prominent Educator Precedence Banner */}
          <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs flex items-center gap-3">
            <ShieldCheck className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="font-medium leading-relaxed">
              {t.educator?.gradeBook?.precedenceBanner}
            </span>
          </div>

          {/* Stats Summary Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="p-5 rounded-2xl bg-card border border-border flex items-center justify-between">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Total Submissions</span>
                <span className="text-2xl font-bold font-heading text-foreground">{totalCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-primary/10 text-primary">
                <FileCheck className="w-5 h-5" />
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-card border border-border flex items-center justify-between">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Pending Review</span>
                <span className="text-2xl font-bold font-heading text-amber-600 dark:text-amber-400">
                  {pendingCount}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-amber-500/10 text-amber-500">
                <Clock className="w-5 h-5" />
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-card border border-border flex items-center justify-between">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Graded & Verified</span>
                <span className="text-2xl font-bold font-heading text-emerald-600 dark:text-emerald-400">
                  {gradedCount}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-500">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Module Completion & Reading Progress Sub-view */
        <div className="p-6 rounded-2xl bg-card border border-border flex flex-col gap-6">
          <div className="flex flex-col gap-3 items-start sm:flex-row sm:items-center justify-between">
            <div>
              <h3 className="text-base font-bold text-foreground">Learning Content Reading & Consumption Progress</h3>
              <p className="text-xs text-muted-foreground">
                Track offline caching readiness and reading/listening completion across all enrolled students.
              </p>
            </div>
            <span className="px-3 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 text-xs font-bold">
              Completion Tracking Active
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-muted/30 border border-border flex flex-col gap-2">
              <span className="text-xs font-semibold text-muted-foreground">Average Module Completion Rate</span>
              <div className="flex items-center justify-between">
                <span className="text-2xl font-bold text-foreground">{moduleMetrics.avgCompletion}%</span>
                <div className="w-24 bg-muted rounded-full h-2 overflow-hidden">
                  <div className="bg-emerald-500 h-full transition-all duration-300" style={{ width: `${moduleMetrics.avgCompletion}%` }} />
                </div>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-muted/30 border border-border flex flex-col gap-2">
              <span className="text-xs font-semibold text-muted-foreground">Offline Audio & Media Cache Readiness</span>
              <div className="flex items-center justify-between">
                <span className="text-2xl font-bold text-foreground">{moduleMetrics.cacheReadiness}%</span>
                <div className="w-24 bg-muted rounded-full h-2 overflow-hidden">
                  <div className="bg-primary h-full transition-all duration-300" style={{ width: `${moduleMetrics.cacheReadiness}%` }} />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="p-4 rounded-2xl bg-card border border-border flex flex-col lg:flex-row items-center justify-between gap-4">
        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground rtl:left-auto rtl:right-3.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search by student or assignment..."
            className="w-full max-lg:min-h-11 ps-9 pe-4 py-2 rounded-xl bg-background border border-border text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground"
          />
        </div>

        <div className="grid grid-cols-3 w-full gap-1 sm:gap-2 lg:flex lg:w-auto lg:shrink-0">
          <button
            onClick={() => setStatusFilter('all')}
            className={`max-lg:min-h-11 px-1 sm:px-3.5 py-1.5 rounded-xl text-xs font-semibold text-balance transition-colors cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted/50 text-muted-foreground hover:bg-muted'
            }`}
          >
            All Submissions
          </button>
          <button
            onClick={() => setStatusFilter('pending')}
            className={`max-lg:min-h-11 px-1 sm:px-3.5 py-1.5 rounded-xl text-xs font-semibold text-balance transition-colors cursor-pointer ${
              statusFilter === 'pending'
                ? 'bg-amber-500 text-white'
                : 'bg-muted/50 text-muted-foreground hover:bg-muted'
            }`}
          >
            Needs Grading
          </button>
          <button
            onClick={() => setStatusFilter('graded')}
            className={`max-lg:min-h-11 px-1 sm:px-3.5 py-1.5 rounded-xl text-xs font-semibold text-balance transition-colors cursor-pointer ${
              statusFilter === 'graded'
                ? 'bg-emerald-600 text-white'
                : 'bg-muted/50 text-muted-foreground hover:bg-muted'
            }`}
          >
            Graded
          </button>
        </div>
      </div>

      {/* Submissions Master Table */}
      <div className="p-5 rounded-2xl bg-card border border-border overflow-hidden">
        {filteredSubmissions.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center justify-center gap-3">
            <FileCheck className="w-10 h-10 text-muted-foreground/40" />
            <p className="text-xs text-muted-foreground">No submissions found matching your filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start border-collapse max-xl:block">
              <thead className="max-xl:sr-only">
                <tr className="border-b border-border text-muted-foreground font-semibold">
                  <th className="py-3 px-4 text-start">{t.educator?.gradeBook?.studentName || 'Student Name'}</th>
                  <th className="py-3 px-4 text-start">{t.educator?.gradeBook?.assignment || 'Assignment'}</th>
                  <th className="py-3 px-4 text-start">{t.educator?.gradeBook?.submittedAt || 'Submitted At'}</th>
                  <th className="py-3 px-4 text-center">Attachments</th>
                  <th className="py-3 px-4 text-center">{t.educator?.gradeBook?.score || 'Score'}</th>
                  <th className="py-3 px-4 text-center">{t.educator?.gradeBook?.gradeStatus || 'Status'}</th>
                  <th className="py-3 px-4 text-end">{t.educator?.gradeBook?.actions || 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border max-xl:block">
                {filteredSubmissions.map(sub => {
                  const isGraded = hasConfirmedGrade(sub);
                  const status = sub.syncStatus === 'pending' ? t.educator?.gradeBook?.awaitingSync :
                    sub.syncStatus === 'failed' && sub.pendingId ? t.educator?.gradeBook?.gradeRejected :
                    sub.syncStatus === 'failed' ? t.educator?.gradeBook?.inConflict :
                    t.educator?.gradeBook?.needsReview;
                  const hasAttachments = sub.attachments && sub.attachments.length > 0;

                  return (
                    <tr key={sub.id} className="hover:bg-muted/30 transition-colors max-xl:grid max-xl:grid-cols-2 max-xl:items-center max-xl:gap-2 max-xl:wrap-anywhere max-xl:py-4 max-xl:first:pt-0 max-xl:last:pb-0">
                      <td className="col-span-2 xl:py-3.5 xl:px-4 font-bold text-foreground">
                        <span className="inline-flex items-center gap-2">
                          <User className="size-4 shrink-0 text-primary" />
                          {sub.studentName}
                        </span>
                      </td>
                      <td className="col-span-2 xl:py-3.5 xl:px-4 font-medium text-foreground">{sub.assignmentTitle}</td>
                      <td className="xl:py-3.5 xl:px-4 text-muted-foreground font-mono text-[11px]">
                        {new Date(sub.submittedAt).toLocaleDateString()}
                      </td>
                      <td className="xl:py-3.5 xl:px-4 text-end xl:text-center font-mono">
                        {hasAttachments ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold">
                            <Paperclip className="w-3 h-3" />
                            {sub.attachments?.length} files
                          </span>
                        ) : (
                          <span className="hidden xl:inline text-muted-foreground/60">—</span>
                        )}
                      </td>
                      <td className="xl:py-3.5 xl:px-4 xl:text-center font-bold text-foreground">
                        <span className="xl:hidden me-1 font-medium text-muted-foreground">{t.educator.gradeBook.score}</span>
                        {isGraded ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-mono text-sm">
                            {sub.score} / {sub.maxScore || 100}
                          </span>
                        ) : (
                          <span className="text-muted-foreground font-normal">—</span>
                        )}
                      </td>
                      <td className="xl:py-3.5 xl:px-4 text-end xl:text-center [&>span]:inline-block">
                        {isGraded && sub.gradeStatus === 'needs_revision' ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400">
                            {t.educator?.gradeBook?.needsRevision}
                          </span>
                        ) : isGraded ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            {t.educator?.gradeBook?.confirmed}
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400">
                            {status}
                          </span>
                        )}
                      </td>
                      <td className="col-span-2 xl:py-3.5 xl:px-4 text-end">
                        <button
                          disabled={sub.syncStatus === 'pending' || (sub.syncStatus === 'failed' && !sub.pendingId)}
                          onClick={() => setActiveGraderSubmission(sub)}
                          className="inline-flex items-center justify-center max-xl:w-full max-xl:min-h-11 gap-1.5 px-3 py-1.5 rounded-xl bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{t.educator?.gradeBook?.gradeAction || 'Inspect & Grade'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Submission Grader Drawer / Modal */}
      {activeGraderSubmission && (
        <SubmissionGrader
          submission={activeGraderSubmission}
          onSaveGrade={handleSaveGrade}
          onClose={() => setActiveGraderSubmission(null)}
        />
      )}
    </div>
  );
};
