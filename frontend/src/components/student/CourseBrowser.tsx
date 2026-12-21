'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { startViewTransition } from '@/lib/view-transition';
import { db, type CachedCourse, type CachedModule } from '@/lib/db';
import { assertStudentCourseCurrent } from '@/lib/studentCatalog';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { useStorage } from '@/context/StorageContext';
import { useSync } from '@/context/SyncContext';
import { useStudentCatalog } from '@/hooks/useStudentCatalog';
import { SkeletonCard } from '@/components/ui/Skeletons';
import { CourseDetail } from '@/components/student/CourseDetail';
import { ModuleViewerModal } from '@/components/student/ModuleViewerModal';
import { BookOpen, Download, FolderOpen, RefreshCw, Search, Trash2, User } from 'lucide-react';

interface CourseBrowserProps {
  onOpenAssignment?: (assignmentId: string) => void;
}

export const CourseBrowser: React.FC<CourseBrowserProps> = ({ onOpenAssignment }) => {
  const { t, language } = useI18n();
  const text = t.studentAccess;
  const { showToast } = useOverlay();
  const { usedMb, quotaMb, daysSinceLastSync, refreshStorageEstimate } = useStorage();
  const { isOnline, syncNow, refreshAccess, refreshingAccess, accessError, clearSyncedLogs } = useSync();
  const { access, courses, modules, loading, error, reload } = useStudentCatalog();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('code');
  const [selectedId, setSelectedId] = useState<string>();
  const [lessonId, setLessonId] = useState<string>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [removed, setRemoved] = useState(false);
  const store = db;

  const catalog = useMemo(() => {
    const byCourse = new Map<string, CachedModule[]>();
    for (const lesson of modules) {
      if (!byCourse.has(lesson.courseId)) byCourse.set(lesson.courseId, []);
      byCourse.get(lesson.courseId)!.push(lesson);
    }
    return courses.map(course => {
      const lessons = byCourse.get(course.id) ?? [];
      const done = lessons.filter(m => m.isCompleted).length;
      const cached = lessons.filter(m => m.isCachedOffline).length;
      const total = lessons.length || course.moduleCount;
      return { course, lessons, done, cached, total, progress: total ? done / total : 0 };
    });
  }, [courses, modules]);
  const selected = catalog.find(item => item.course.id === selectedId);
  const lesson = selected?.lessons.find(m => m.id === lessonId);
  useEffect(() => {
    if (loading) return;
    if (selectedId && !selected) setSelectedId(undefined);
    if (lessonId && !lesson) setLessonId(undefined);
    if ((selectedId && !selected) || (lessonId && !lesson)) setRemoved(true);
  }, [loading, selected, selectedId, lessonId, lesson]);

  const refresh = async () => {
    setRefreshFailed(false);
    try {
      if (refreshAccess) await refreshAccess();
      else await syncNow(true);
      await reload();
    } catch {
      setRefreshFailed(true);
    }
  };

  const setCache = async (id: string, enabled: boolean, moduleId?: string) => {
    if (store !== db) return;
    try {
      await store.transaction('rw', store.privateCache, store.cachedCourses, store.cachedModules, async () => {
        await assertStudentCourseCurrent(store, access, id);
        if (moduleId) {
          await store.cachedModules.update(moduleId, { isCachedOffline: enabled });
        } else {
          await store.cachedCourses.update(id, { isCachedOffline: enabled });
          await store.cachedModules.where('courseId').equals(id).modify({ isCachedOffline: enabled });
        }
      });
      await reload();
      await refreshStorageEstimate();
    } catch {
      showToast(t.syncStatus.saveFailed, 'error');
    }
  };
  const toggleCourse = (course: CachedCourse) => setCache(course.id, !course.isCachedOffline);
  const toggleModule = (module: CachedModule) => setCache(module.courseId, !module.isCachedOffline, module.id);
  const refreshButton = (
    <button type="button" onClick={refresh} disabled={!isOnline || refreshingAccess}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">
      <RefreshCw aria-hidden className="size-4" />
      {refreshingAccess ? text.checking : text.refresh}
    </button>
  );
  const missing = access?.mode === 'enforce' && courses.length < access.courses.length;
  const status = (
    <div role="status" className="space-y-1 text-sm text-muted-foreground">
      {access && <p>{text.verified} <time dateTime={access.verifiedAt}>
        {new Date(access.verifiedAt).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}
      </time></p>}
      {!isOnline && access && <p>{text.offline}</p>}
      {(error || (isOnline && (accessError || refreshFailed))) && <p className="text-destructive">{text.failed}</p>}
      {missing && !refreshingAccess && <p>{text.missing}</p>}
      {removed && <p>{text.removed}</p>}
    </div>
  );

  if (selected) return (
    <div className="space-y-4">
      {status}
      <CourseDetail course={selected.course} modules={selected.lessons}
        onBack={() => { setSelectedId(undefined); setLessonId(undefined); }}
        onSelectModule={item => { setRemoved(false); setLessonId(item.id); }}
        onToggleModuleCache={toggleModule} onToggleCourseCache={toggleCourse} />
      {lesson && <ModuleViewerModal key={lesson.id + '/' + (lesson.assessmentGeneration ?? 0)}
        module={lesson} modulesList={selected.lessons} isOpen
        onClose={() => { setLessonId(undefined); void reload(); }}
        onSelectModule={item => setLessonId(item.id)} onDownloadModule={toggleModule}
        onOpenAssignment={onOpenAssignment} />}
    </div>
  );

  const query = search.trim().toLocaleLowerCase();
  const visible = catalog.filter(({ course, progress, cached }) => {
    if (filter === 'downloaded' && !cached && !course.isCachedOffline) return false;
    if (filter === 'started' && (progress === 0 || progress === 1)) return false;
    if (filter === 'complete' && progress !== 1) return false;
    return [course.title, course.titleAr, course.code, course.educatorName, ...course.cohorts.map(c => c.name)]
      .some(value => value?.toLocaleLowerCase().includes(query));
  }).sort((a, b) => {
    if (sort === 'progress') return b.progress - a.progress;
    if (sort === 'size') return b.course.sizeMb - a.course.sizeMb;
    if (sort === 'title') return a.course.title.localeCompare(b.course.title, language);
    return a.course.code.localeCompare(b.course.code);
  });
  const checking = loading || (refreshingAccess && !courses.length);
  const empty = !access ? text.unconfirmed : access.mode === 'enforce' ? text.empty : text.openEmpty;
  const hint = !access ? text.unconfirmedHelp : access.mode === 'enforce' ? text.emptyHelp : text.openHelp;

  return (
    <div className="mx-auto flex max-w-7xl min-w-0 flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="min-w-0 space-y-2">
          <h2 className="flex items-center gap-2 font-heading text-xl font-bold">
            <BookOpen className="size-5 text-primary" aria-hidden />{text.title}
          </h2>
          {status}
        </div>
        {refreshButton}
      </header>
      {courses.length > 0 && <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap">
        <label className="relative min-w-0 flex-1 sm:basis-60">
          <span className="sr-only">{text.search}</span>
          <Search aria-hidden className="absolute start-3 top-3.5 size-4 text-muted-foreground" />
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={text.search}
            className="min-h-11 w-full rounded-xl border border-border bg-card pe-3 ps-9 text-sm" />
        </label>
        <select aria-label={text.filters} value={filter} onChange={e => setFilter(e.target.value)}
          className="min-h-11 rounded-xl border border-border bg-card px-3 text-sm">
          <option value="all">{text.all} ({catalog.length})</option>
          <option value="downloaded">{text.downloaded}</option>
          <option value="started">{text.started}</option>
          <option value="complete">{text.complete}</option>
        </select>
        <select aria-label={text.sort} value={sort} onChange={e => setSort(e.target.value)}
          className="min-h-11 rounded-xl border border-border bg-card px-3 text-sm">
          <option value="code">{text.code}</option>
          <option value="title">{text.name}</option>
          <option value="progress">{t.coursesPage.academicProgress}</option>
          <option value="size">{text.size}</option>
        </select>
      </div>}
      {error ? null : checking ? <div role="status"><span className="sr-only">{text.checking}</span><SkeletonCard /></div>
        : !visible.length ? (
          <div role="status" className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-6 text-center">
            <FolderOpen aria-hidden className="size-9 text-muted-foreground" />
            {courses.length ? <>
              <h3 className="font-bold">{text.noResults}</h3>
              <button className="min-h-11 font-semibold text-primary underline" onClick={() => { setSearch(''); setFilter('all'); }}>
                {text.clear}
              </button>
            </> : !missing && <>
              <h3 className="font-bold">{empty}</h3>
              <p className="max-w-sm text-sm text-muted-foreground">{hint}</p>
            </>}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {visible.map(({ course, cached, total, done, progress }) => (
              <article key={course.id} style={{ viewTransitionName: 'course-card-' + course.id }}
                className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-4 shadow-xs">
                <div className="space-y-2 [overflow-wrap:anywhere]">
                  <span className="text-xs font-semibold text-primary"><bdi>{course.code}</bdi></span>
                  <h3 className="font-heading text-lg font-bold">
                    <button className="min-h-11 w-full text-start hover:text-primary hover:underline"
                      onClick={() => startViewTransition(() => { setRemoved(false); setSelectedId(course.id); })}>
                      <bdi>{language === 'ar' && course.titleAr ? course.titleAr : course.title}</bdi>
                    </button>
                  </h3>
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <User aria-hidden className="size-4 shrink-0" /><span className="sr-only">{text.educator}</span>
                    <bdi>{course.educatorName}</bdi>
                  </p>
                  {course.cohorts.length > 0 && <ul aria-label={text.cohort} className="flex flex-wrap gap-2">
                    {course.cohorts.map(label => <li key={label.id} className="rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
                      <bdi>{label.name}</bdi>
                    </li>)}
                  </ul>}
                </div>
                <div className="space-y-2">
                  <p className="text-xs">{t.coursesPage.academicProgress} <bdi>{done}/{total}</bdi></p>
                  <progress aria-label={t.coursesPage.academicProgress} max={1} value={progress} className="h-2 w-full accent-primary" />
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
                    <span>{text.saved} <bdi>{cached}/{total}</bdi></span>
                    {cached < total && <button className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary"
                      onClick={() => setCache(course.id, true)}><Download aria-hidden className="size-4" />{t.coursesPage.downloadOffline}</button>}
                    {cached > 0 && <button className="inline-flex size-11 items-center justify-center rounded-xl bg-muted"
                      onClick={() => setCache(course.id, false)} aria-label={t.coursesPage.evictCache + ' ' + course.title}>
                      <Trash2 aria-hidden className="size-4" />
                    </button>}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      <details className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer">{text.storage} <bdi>{usedMb} MB / {quotaMb} MB</bdi></summary>
        <p className="pt-2">{text.cacheHelp}</p>
        {daysSinceLastSync > 30 && <p>{text.reconnect}</p>}
        <button type="button" className="min-h-11 text-primary underline" onClick={clearSyncedLogs}>{text.clean}</button>
      </details>
    </div>
  );
};
