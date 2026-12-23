'use client';

import React, { useState } from 'react';
import { Eye, FileCheck, Paperclip, Search, User } from 'lucide-react';
import { db, type CachedSubmission, type TransactionLogItem } from '@/lib/db';
import { generateUUID } from '@/lib/uuid';
import { hasConfirmedGrade, queueSubmission } from '@/lib/offline';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { useAuth } from '@/context/AuthContext';
import { AssessmentFilters, AssignmentSummary, useAssessmentReports } from './AssessmentReports';
import { SubmissionGrader } from './SubmissionGrader';

export const GradeBook: React.FC = () => {
  const { t, language } = useI18n();
  const labels = t.educator.gradeBook;
  const { user } = useAuth();
  const { showToast } = useOverlay();
  const data = useAssessmentReports();
  const [history, setHistory] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'graded'>('all');
  const [activeGraderSubmission, setActiveGraderSubmission] = useState<CachedSubmission | null>(null);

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
        data.reload();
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
        labels.gradeSavedToast
      );

      setActiveGraderSubmission(null);
      data.reload();
    } catch (err) {
      console.error('Error saving grade:', err);
      showToast(t.syncStatus.saveFailed, 'error');
    }
  };

  // Unlinked legacy answers and students who left the course remain gradable.
  // Without an active roster the normal grade queue stays available.
  const fallback = data.register.disabled || data.owned.disabled ||
    (!data.owned.loading && !data.owned.error && !data.owned.courseId);
  const showHistory = history || fallback;
  const submissions = showHistory ? data.submissions.filter(sub => sub.syncStatus !== 'draft')
    : data.visible.flatMap(report => report.rows);
  const students = new Map(data.register.students.map(student => [student.student_id, student]));
  const identity = (sub: CachedSubmission) => !showHistory && sub.studentId ? students.get(sub.studentId) : undefined;
  const query = searchQuery.trim().toLocaleLowerCase();
  const filteredSubmissions = submissions.filter(sub => {
    const student = identity(sub);
    if (query && ![sub.studentName, sub.assignmentTitle, student?.full_name, student?.email]
      .some(text => text?.toLocaleLowerCase().includes(query))) return false;
    const graded = hasConfirmedGrade(sub);
    return statusFilter === 'all' || (statusFilter === 'graded' ? graded : !graded);
  });
  const gradedCount = submissions.filter(hasConfirmedGrade).length;
  const filters = [
    ['all', labels.all, submissions.length],
    ['pending', labels.awaiting, submissions.length - gradedCount],
    ['graded', labels.confirmedCount, gradedCount],
  ] as const;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      <header className="space-y-2 rounded-2xl border border-border bg-card p-5 shadow-xs">
        <h2 className="font-heading text-2xl font-bold">{labels.title}</h2>
        <p className="text-sm text-muted-foreground">{labels.subtitle} {labels.precedenceBanner}</p>
      </header>

      {!fallback && <div className="grid grid-cols-2 gap-2 rounded-2xl border border-border bg-muted p-1.5 sm:self-start">
        {[false, true].map(show => (
          <button type="button" key={String(show)} aria-pressed={history === show}
            onClick={() => setHistory(show)}
            className="min-h-11 rounded-xl px-3 text-xs font-semibold text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs">
            {show ? labels.history : labels.current}
          </button>
        ))}
      </div>}
      {!history && <AssessmentFilters data={data} />}
      {!showHistory && !data.current && data.register.offline && !data.register.loading && (
        <p role="status" className="text-sm text-muted-foreground">{labels.offlineHistory}</p>
      )}
      {showHistory && <p className="text-xs text-muted-foreground">
        {fallback && <strong className="me-2">{labels.history}</strong>}
        {labels.historyHint}
      </p>}
      {!showHistory && data.selected && <AssignmentSummary key={data.selected.item.id} report={data.selected}
        certainty={data.missingCertainty(data.selected)} />}

      {(showHistory || data.current) && <>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 lg:flex-row lg:items-center">
        <label className="relative min-w-0 flex-1">
          <Search aria-hidden className="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input type="search" aria-label={labels.search} placeholder={labels.search} value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            className="min-h-11 w-full rounded-xl border border-border bg-background ps-9 pe-3 text-xs" />
        </label>
        <div role="group" aria-label={labels.filterStatus} className="grid grid-cols-3 gap-1 text-xs lg:max-w-2xl">
          {filters.map(([key, label, count]) => <button key={key} type="button"
            aria-pressed={statusFilter === key} onClick={() => setStatusFilter(key)}
            className="flex min-h-11 flex-col items-center justify-center gap-1 rounded-xl bg-muted/50 p-2 text-balance font-semibold wrap-anywhere aria-pressed:bg-action aria-pressed:text-primary-foreground">
            {label} <span className="tabular-nums">{count}</span>
          </button>)}
        </div>
      </div>

      {/* Submissions Master Table */}
      <div className="p-5 rounded-2xl bg-card border border-border overflow-hidden">
        {data.failed ? <p role="alert">{labels.failed}</p> :
          data.loading ? <p role="status">{labels.loading}</p> : filteredSubmissions.length === 0 ? (
          <div className="py-8 text-center flex flex-col items-center justify-center gap-3">
            <FileCheck className="w-10 h-10 text-muted-foreground/40" />
            <p className="text-xs text-muted-foreground">{labels.empty}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start border-collapse max-xl:block">
              <thead className="max-xl:sr-only">
                <tr className="border-b border-border text-muted-foreground font-semibold">
                  <th className="py-3 px-4 text-start">{labels.studentName}</th>
                  <th className="py-3 px-4 text-start">{labels.assignment}</th>
                  <th className="py-3 px-4 text-start">{labels.submittedAt}</th>
                  <th className="py-3 px-4 text-center">{labels.attachments}</th>
                  <th className="py-3 px-4 text-center">{labels.score}</th>
                  <th className="py-3 px-4 text-center">{labels.gradeStatus}</th>
                  <th className="py-3 px-4 text-end">{labels.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border max-xl:block">
                {filteredSubmissions.map(sub => {
                  const student = identity(sub);
                  const isGraded = hasConfirmedGrade(sub);
                  const status = sub.syncStatus === 'pending' ? labels.awaitingSync :
                    sub.syncStatus === 'failed' && sub.pendingId ? labels.gradeRejected :
                    sub.syncStatus === 'failed' ? labels.inConflict :
                    labels.needsReview;
                  const hasAttachments = sub.attachments && sub.attachments.length > 0;

                  return (
                    <tr key={sub.id} className="hover:bg-muted/30 transition-colors max-xl:grid max-xl:grid-cols-2 max-xl:items-center max-xl:gap-2 max-xl:wrap-anywhere max-xl:py-4 max-xl:first:pt-0 max-xl:last:pb-0">
                      <td className="col-span-2 xl:py-3.5 xl:px-4 font-bold text-foreground">
                        <span className="inline-flex items-center gap-2">
                          <User className="size-4 shrink-0 text-primary" />
                          <span className="min-w-0 wrap-anywhere">
                            <bdi>{student?.full_name ?? sub.studentName}</bdi>
                            {student && <bdi className="block font-normal text-muted-foreground">{student.email}</bdi>}
                          </span>
                        </span>
                      </td>
                      <td className="col-span-2 xl:py-3.5 xl:px-4 font-medium text-foreground">{sub.assignmentTitle}</td>
                      <td className="xl:py-3.5 xl:px-4 text-muted-foreground font-mono text-[11px]">
                        {new Date(sub.submittedAt).toLocaleDateString(language)}
                      </td>
                      <td className="xl:py-3.5 xl:px-4 text-end xl:text-center font-mono">
                        {hasAttachments ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold">
                            <Paperclip className="w-3 h-3" />
                            {sub.attachments?.length} {labels.files}
                          </span>
                        ) : (
                          <span className="hidden xl:inline text-muted-foreground/60 dark:text-muted-foreground">—</span>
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
                            {labels.needsRevision}
                          </span>
                        ) : isGraded ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            {labels.confirmed}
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
                          <span>{labels.gradeAction}</span>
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

      </>}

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
