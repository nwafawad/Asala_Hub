'use client';

import { readSubmissions } from '@/lib/offline';

import React, { useState, useEffect, useMemo } from 'react';
import { isAssignmentModule, type CachedSubmission } from '@/lib/db';
import { useStudentCatalog } from '@/hooks/useStudentCatalog';
import { useI18n } from '@/context/I18nContext';
import { InfoTooltip } from '@/components/ui/InfoTooltip';
import {
  FileText,
  Clock,
  CheckCircle2,
  AlertCircle,
  Search,
  BookOpen,
  Calendar,
  Award,
  ChevronRight,
  ChevronLeft,
  Paperclip,
  Plus,
} from 'lucide-react';

interface AssignmentItem {
  id: string;
  assignmentId: string;
  needsRevision?: boolean;
  title: string;
  courseCode: string;
  courseTitle: string;
  points: number;
  dueDate: string;
  status: 'drafting' | 'queued' | 'failed' | 'submitted' | 'graded';
  score?: number;
  submittedAt?: string;
  hasAttachments?: boolean;
}

interface AssignmentListViewProps {
  onSelectAssignment: (assignmentId: string) => void;
}

export const AssignmentListView: React.FC<AssignmentListViewProps> = ({ onSelectAssignment }) => {
  const { t, language } = useI18n();
  const { access, courses, modules, loading: isLoading, error } = useStudentCatalog();
  const [submissions, setSubmissions] = useState<CachedSubmission[]>([]);
  const [filterTab, setFilterTab] = useState<'all' | 'pending' | 'submitted'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const ChevronIcon = language === 'ar' ? ChevronLeft : ChevronRight;

  useEffect(() => {
    let cancelled = false;
    if (modules.length) readSubmissions().then(rows => {
      if (!cancelled) setSubmissions(rows);
    }).catch(() => { if (!cancelled) setSubmissions([]); });
    return () => { cancelled = true; };
  }, [modules]);

  const assignments = useMemo<AssignmentItem[]>(() => {
    const coursesMap = new Map(courses.map(c => [c.id, c]));
    const submissionsMap = new Map<string, CachedSubmission>(
      submissions.map(s => [s.assignmentId + '/' + (s.assessmentGeneration ?? 0), s])
    );

    const assignmentModules = modules.filter(isAssignmentModule);

    return assignmentModules.map(m => {
      const parentCourse = coursesMap.get(m.courseId);
      const sub = submissionsMap.get(m.id + '/' + (m.assessmentGeneration ?? 0));

      let status: 'drafting' | 'queued' | 'failed' | 'submitted' | 'graded' = 'drafting';
      if (sub) {
        if (sub.score !== undefined) status = 'graded';
        else if (sub.syncStatus === 'synced') status = 'submitted';
        else if (sub.syncStatus === 'pending') status = 'queued';
        else if (sub.syncStatus === 'failed') status = 'failed';
      }

      return {
        id: m.id,
        assignmentId: m.id,
        title: m.title,
        courseCode: parentCourse?.code ?? '',
        courseTitle: parentCourse?.title ?? '',
        points: m.points || 100,
        dueDate: m.dueDate || '',
        status,
        needsRevision: sub?.gradeStatus === 'needs_revision',
        score: sub?.score,
        submittedAt: sub?.syncStatus === 'synced' ? sub.submittedAt : undefined,
        hasAttachments: Boolean(sub?.attachments && sub.attachments.length > 0),
      };
    });
  }, [courses, modules, submissions]);

  const filteredAssignments = useMemo(() => {
    return assignments.filter(item => {
      const matchesSearch =
        item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.courseCode.toLowerCase().includes(searchQuery.toLowerCase());

      if (filterTab === 'pending' && ['submitted', 'graded'].includes(item.status)) return false;
      if (filterTab === 'submitted' && !['submitted', 'graded'].includes(item.status)) return false;

      return matchesSearch;
    });
  }, [assignments, searchQuery, filterTab]);

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto animate-in fade-in duration-200">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-card border border-border shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold font-heading text-foreground flex items-center gap-2">
              <FileText className="w-6 h-6 text-primary" />
              <span>{t.studentAccess.assignments}</span>
            </h2>
            <InfoTooltip
              title="Assignment Selection Hub"
              content="Select an assignment to draft content, attach files, and submit offline. All progress auto-saves to IndexedDB."
              position="bottom"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t.assignmentPage.subtitle}
          </p>
        </div>
      </div>

      {/* Filter Tabs & Search Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
        {/* Filter Tabs */}
        <div className="flex items-center gap-1 p-1 rounded-xl border border-border bg-card overflow-x-auto">
          <button
            onClick={() => setFilterTab('all')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              filterTab === 'all'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.studentAccess.assignments} ({assignments.length})
          </button>
          <button
            onClick={() => setFilterTab('pending')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              filterTab === 'pending'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.studentAccess.pending} ({assignments.filter(a => !['submitted', 'graded'].includes(a.status)).length})
          </button>
          <button
            onClick={() => setFilterTab('submitted')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              filterTab === 'submitted'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.studentAccess.submitted} ({assignments.filter(a => ['submitted', 'graded'].includes(a.status)).length})
          </button>
        </div>

        {/* Search Input */}
        <div className="relative sm:w-64">
          <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            aria-label={t.studentAccess.searchAssignments}
            placeholder={t.studentAccess.searchAssignments}
            className="w-full h-10 ps-9 pe-3 rounded-xl border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
          />
        </div>
      </div>

      {/* Assignment Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-40 rounded-2xl bg-muted/40 animate-pulse" />
          <div className="h-40 rounded-2xl bg-muted/40 animate-pulse" />
        </div>
      ) : filteredAssignments.length === 0 ? (
        <div className="p-12 rounded-2xl bg-card border border-border flex flex-col items-center justify-center text-center gap-3">
          <FileText className="w-10 h-10 text-muted-foreground" />
          <h3 role="status" className="text-base font-bold text-foreground">
            {error ? t.studentAccess.failed : !access && !courses.length ? t.studentAccess.unconfirmed
              : assignments.length ? t.studentAccess.noAssignmentMatch : t.studentAccess.noAssignments}
          </h3>
          {assignments.length > 0 && <button className="min-h-11 text-primary underline"
            onClick={() => { setFilterTab('all'); setSearchQuery(''); }}>{t.studentAccess.clear}</button>}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredAssignments.map(item => {
            return (
              <div
                key={item.id}
                onClick={() => onSelectAssignment(item.assignmentId)}
                className="p-6 rounded-2xl bg-card border border-border hover:border-primary/40 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between gap-5 group"
              >
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-primary/10 text-primary uppercase">
                      {item.courseCode}
                    </span>
                    {item.status === 'graded' ? (
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        {item.needsRevision ? t.educator.gradeBook.needsRevision : t.educator.gradeBook.confirmed} ({item.score}/100)
                      </span>
                    ) : item.status === 'submitted' ? (
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-primary/15 text-primary flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {t.syncStatus.submitted}
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {item.status === 'queued' ? t.syncStatus.queued : item.status === 'failed' ? t.syncStatus.failed : t.syncStatus.draft}
                      </span>
                    )}
                  </div>

                  <h3 className="text-lg font-bold font-heading text-foreground group-hover:text-primary transition-colors">
                    {item.title}
                  </h3>

                  <div className="flex items-center gap-4 text-xs text-muted-foreground flex-wrap pt-1">
                    <span className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-primary" />
                      {item.dueDate ? `Due: ${item.dueDate}` : 'No due date set'}
                    </span>
                    {item.points != null && (
                      <span className="flex items-center gap-1">
                        <Award className="w-3.5 h-3.5 text-primary" />
                        {item.points} Points
                      </span>
                    )}
                    {item.hasAttachments && (
                      <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                        <Paperclip className="w-3.5 h-3.5" />
                        Attachments Attached
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-border/60">
                  <span className="text-xs font-medium text-muted-foreground">
                    {item.submittedAt
                      ? `Submitted ${new Date(item.submittedAt).toLocaleDateString()}`
                      : 'Saved locally in IndexedDB'}
                  </span>
                  <button type="button" className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-primary"
                    aria-label={item.title}>
                    <span>{t.assignmentPage.title}</span>
                    <ChevronIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
