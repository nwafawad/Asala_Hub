'use client';

import React, { useState, useEffect } from 'react';
import { db, CachedCourse, CachedModule, TransactionLogItem, isAssignmentModule } from '@/lib/db';
import { liveQuery } from 'dexie';
import { assertAuthoringCourse, authoringCatalog } from '@/lib/authoringCourses';
import { ASALA_STORAGE_UPDATED_EVENT } from '@/lib/events';
import { generateUUID } from '@/lib/uuid';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { enqueue } from '@/lib/offline';
import { ModuleEditor } from './ModuleEditor';
import { ModuleStudio } from './ModuleStudio';
import { AssignmentStudio } from './AssignmentStudio';
import {
  BookOpen,
  Plus,
  FileText,
  Mic,
  FileQuestion,
  BookMarked,
  Edit,
  Trash2,
  CheckCircle2,
  Clock,
  HardDrive,
  Layers,
  Sparkles,
  ClipboardList,
  Calendar,
  Award,
  AlertCircle,
} from 'lucide-react';
import { StatusPill } from '@/components/ui/StatusPill';
import { InfoTooltip } from '@/components/ui/InfoTooltip';

export const CourseBuilder: React.FC = () => {
  const { t, language } = useI18n();
  const curriculum = t.educator.curriculum;
  const { showToast } = useOverlay();
  const store = db;

  const [courses, setCourses] = useState<CachedCourse[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [isCreatingCourse, setIsCreatingCourse] = useState<boolean>(false);

  const handleSaveCourse = async (courseTitle: string, courseCode: string, titleAr?: string) => {
    try {
      const courseId = generateUUID();
      const timestamp = new Date().toISOString();

      const newCourse: CachedCourse = {
        id: courseId,
        title: courseTitle,
        titleAr: titleAr || undefined,
        code: courseCode,
        educatorName: 'Prof. Educator',
        moduleCount: 0,
        isCachedOffline: true,
        sizeMb: 0.1,
        updatedAt: timestamp,
      };

      // Log UPDATE_COURSE transaction (FR-9, FR-14)
      const logItem: TransactionLogItem = {
        offlineId: generateUUID(),
        action: 'UPDATE_COURSE',
        entityType: 'course',
        entityId: courseId,
        payload: {
          ...newCourse,
          description: courseCode ? `[${courseCode}] ${courseTitle}` : courseTitle,
        } as unknown as Record<string, unknown>,
        timestamp,
        status: 'pending',
      };
      await enqueue(store, logItem, () => store.cachedCourses.put(newCourse));

      showToast('Course Created', 'success', 'New course saved locally and queued for backend sync.');
      setIsCreatingCourse(false);
      handleSelectCourse(courseId);
    } catch (err) {
      console.error('Error creating new course:', err);
      showToast('Course Creation Error', 'error', 'Failed to save course locally.');
    }
  };
  const [modules, setModules] = useState<CachedModule[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [activeEditorState, setActiveEditorState] = useState<{
    mode: 'module' | 'assignment';
    module: CachedModule | null | 'new';
  } | null>(null);

  const [confirmed, setConfirmed] = useState(false);
  // The selected course left the authoring catalog while an editor was open.
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const editorOpen = activeEditorState !== null;

  useEffect(() => {
    // SyncContext fetches and verifies access. Re-read this account's data
    // after every committed manifest, hydration or local course write.
    let retry: (() => void) | undefined;
    const subscription = liveQuery(() => authoringCatalog(store, selectedCourseId)).subscribe({
      next: result => {
        if (store !== db) return;
        setCourses(result.courses);
        setConfirmed(result.confirmed);
        setIsLoading(false);
        if (result.preferredMissing && editorOpen) {
          // Keep the author's unsaved editor. Saving rechecks ownership and
          // fails without closing it; the course returns after a new grant.
          setUnavailable(true);
          return;
        }
        setUnavailable(false);
        setModules(result.modules);
        if (result.selectedId !== selectedCourseId) setSelectedCourseId(result.selectedId);
      },
      error: () => {
        if (store !== db) return;
        // Fail closed for the list, but never discard an open editor.
        setCourses([]);
        setModules([]);
        setConfirmed(false);
        setUnavailable(editorOpen);
        setIsLoading(false);
        retry = () => setAttempt(n => n + 1);
        window.addEventListener(ASALA_STORAGE_UPDATED_EVENT, retry, { once: true });
      },
    });
    return () => {
      subscription.unsubscribe();
      if (retry) window.removeEventListener(ASALA_STORAGE_UPDATED_EVENT, retry);
    };
  }, [store, selectedCourseId, editorOpen, attempt]);

  const handleSelectCourse = (id: string) => {
    if (id === selectedCourseId) return;
    setActiveEditorState(null);
    setModules([]);
    setSelectedCourseId(id);
  };

  const handleSaveModule = async (moduleData: Partial<CachedModule>) => {
    const targetCourseId = selectedCourseId;
    if (!targetCourseId || (moduleData.courseId && targetCourseId !== moduleData.courseId)) {
      throw new Error('The active course has changed');
    }

    const isNew = !moduleData.id;
    const moduleId = moduleData.id || generateUUID();
    const timestamp = new Date().toISOString();

    const isAssignment = moduleData.type === 'assignment' || Boolean(moduleData.quizSchema?.isGradedAssignment);

    const newModule: CachedModule = {
      id: moduleId,
      courseId: targetCourseId,
      title: moduleData.title || (isAssignment ? 'Untitled Assignment' : 'Untitled Module'),
      titleAr: moduleData.titleAr,
      type: moduleData.type || (isAssignment ? 'assignment' : 'reading'),
      sequenceOrder: moduleData.sequenceOrder ?? modules.length + 1,
      isCachedOffline: true,
      sizeMb: moduleData.sizeMb ?? 0.5,
      content: moduleData.content || '',
      audioUrl: moduleData.audioUrl || '',
      audioArrayBuffer: moduleData.audioArrayBuffer,
      videoUrl: moduleData.videoUrl,
      videoOfflineText: moduleData.videoOfflineText,
      attachmentFile: moduleData.attachmentFile,
      durationMinutes: moduleData.durationMinutes ?? (isNew ? 10 : undefined),
      assignmentId: isAssignment ? moduleId : undefined,
      dueDate: moduleData.dueDate,
      points: moduleData.points ?? (isNew && isAssignment ? 100 : undefined),
      quizSchema: moduleData.quizSchema,
      assignmentSchema: moduleData.assignmentSchema,
      userNotes: moduleData.userNotes,
      isCompleted: moduleData.isCompleted ?? false,
    };

    // 2. Prepare clean JSON payload for sync transaction log (omit raw ArrayBuffers)
    const { audioArrayBuffer, attachmentFile, userNotes, ...cleanPayload } = newModule;
    const cleanAttachment = attachmentFile
      ? { name: attachmentFile.name, size: attachmentFile.size, type: attachmentFile.type }
      : undefined;

    const actionType: TransactionLogItem['action'] = isAssignment
      ? (isNew ? 'CREATE_ASSIGNMENT' : 'UPDATE_ASSIGNMENT')
      : (isNew ? 'CREATE_MODULE' : 'UPDATE_MODULE');

    const logItem: TransactionLogItem = {
      offlineId: generateUUID(),
      action: actionType,
      entityType: isAssignment ? 'assignment' : 'module',
      entityId: moduleId,
      payload: {
        ...cleanPayload,
        dueDate: cleanPayload.dueDate ?? null,
        quizSchema: cleanPayload.quizSchema && {
          ...cleanPayload.quizSchema,
          timeLimitMinutes: cleanPayload.quizSchema.timeLimitMinutes ?? null,
        },
        attachmentFile: cleanAttachment,
      } as Record<string, unknown>,
      timestamp,
      status: 'pending',
    };
    try {
      await enqueue(store, logItem, async () => {
        await store.cachedModules.put(newModule);
        await store.cachedCourses.update(targetCourseId, {
          moduleCount: await store.cachedModules.where('courseId').equals(targetCourseId).count(),
          updatedAt: timestamp,
        });
      }, () => assertAuthoringCourse(store, targetCourseId));
    } catch (err) {
      if (err instanceof Error && err.message === 'Course unavailable') {
        showToast(curriculum.courseUnavailableTitle, 'error', curriculum.courseUnavailable);
      }
      throw err;
    }

    showToast(
      isAssignment
        ? (isNew ? 'Assignment Created & Published' : 'Assignment Updated')
        : (isNew ? 'Module Created & Published' : 'Module Updated'),
      'success',
      'Saved locally and queued for offline sync.'
    );

    setActiveEditorState(null);
  };

  const getModuleIcon = (mod: CachedModule) => {
    if (isAssignmentModule(mod)) {
      return <ClipboardList className="w-4 h-4 text-primary" />;
    }
    switch (mod.type) {
      case 'audio':
        return <Mic className="w-4 h-4 text-primary" />;
      case 'video':
        return <FileText className="w-4 h-4 text-primary" />;
      case 'syllabus':
        return <BookMarked className="w-4 h-4 text-primary" />;
      case 'quiz':
        return <FileQuestion className="w-4 h-4 text-primary" />;
    }
  };

  const activeCourse = courses.find(c => c.id === selectedCourseId);

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto animate-in fade-in duration-200">
      {/* Header Banner */}
      <div className="@container p-5 sm:p-6 rounded-2xl bg-card border border-border shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold font-heading text-foreground">
              {curriculum.title}
            </h2>
            <InfoTooltip
              title="Offline Authoring Mode"
              content="Create and edit course modules and assignments locally. Changes auto-save to IndexedDB and sync when online."
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Author learning modules (readings, lectures, voice notes) and graded assignments (essays, file submissions, quizzes).
          </p>

          {/* Course Selection Awareness Badge */}
          {activeCourse ? (
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className="text-xs font-bold text-foreground">{curriculum.activeCourse}</span>
              <span className="text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-2.5 py-0.5 rounded-lg flex items-center gap-1.5 wrap-anywhere [&>svg]:shrink-0">
                <BookOpen className="w-3.5 h-3.5 text-primary" />
                <span>[{activeCourse.code}] {language === 'ar' && activeCourse.titleAr ? activeCourse.titleAr : activeCourse.title}</span>
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className="text-xs font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2.5 py-0.5 rounded-lg flex items-center gap-1.5 wrap-anywhere [&>svg]:shrink-0">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>{curriculum.chooseCourse}</span>
              </span>
            </div>
          )}
        </div>

        <div className="grid auto-rows-fr gap-2 @lg:grid-cols-3 xl:flex xl:shrink-0">
          <button
            onClick={() => setIsCreatingCourse(true)}
            className="inline-flex min-h-11 items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-primary/30 bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 transition-colors cursor-pointer"
          >
            <BookOpen className="size-4 shrink-0" />
            <span>{curriculum.newCourse}</span>
          </button>
          
          <button
            disabled={!activeCourse}
            onClick={() => {
              if (!activeCourse) {
                showToast(curriculum.noCourse, 'error', curriculum.chooseCourse);
                return;
              }
              setActiveEditorState({ mode: 'module', module: 'new' });
            }}
            title={!activeCourse ? curriculum.chooseCourse : curriculum.addLearningModule}
            className={`inline-flex min-h-11 items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-action text-primary-foreground text-xs font-semibold shadow-xs transition-all cursor-pointer ${
              !activeCourse ? 'opacity-40 cursor-not-allowed' : 'hover:opacity-90'
            }`}
          >
            <Plus className="size-4 shrink-0" />
            <span>{curriculum.addLearningModule}</span>
          </button>

          <button
            disabled={!activeCourse}
            onClick={() => {
              if (!activeCourse) {
                showToast(curriculum.noCourse, 'error', curriculum.chooseCourse);
                return;
              }
              setActiveEditorState({ mode: 'assignment', module: 'new' });
            }}
            title={!activeCourse ? curriculum.chooseCourse : curriculum.addAssignment}
            className={`inline-flex min-h-11 items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-500 text-white dark:text-amber-950 text-xs font-semibold shadow-xs transition-all cursor-pointer ${
              !activeCourse ? 'opacity-40 cursor-not-allowed' : 'hover:bg-amber-600'
            }`}
          >
            <Plus className="size-4 shrink-0" />
            <span>{curriculum.addAssignment}</span>
          </button>
        </div>
      </div>

      {/* Main Grid: Left Course Selector, Right Module List */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Course Selection Column */}
        <div className="p-5 rounded-2xl bg-card border border-border flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold font-heading text-foreground flex items-center gap-2">
              <BookOpen className="size-4 shrink-0 text-primary" />
              <span>{curriculum.assignedCourses}</span>
            </h3>
            <button
              onClick={() => setIsCreatingCourse(true)}
              className="inline-flex min-h-11 min-w-11 shrink-0 lg:min-h-0 items-center justify-center gap-1 text-[11px] font-bold text-primary hover:underline cursor-pointer"
            >
              <Plus className="size-3.5 shrink-0" /> {curriculum.newCourse}
            </button>
          </div>

          <div className="flex flex-col gap-2">
            {!isLoading && !confirmed && (
              <p role="status" className="text-xs text-muted-foreground">{curriculum.confirmOwnership}</p>
            )}
            {unavailable && (
              <p role="alert" className="text-xs text-destructive">{curriculum.courseUnavailable}</p>
            )}
            {courses.map(course => {
              const isSelected = course.id === selectedCourseId;
              const titleToShow = language === 'ar' && course.titleAr ? course.titleAr : course.title;
              return (
                <button
                  key={course.id}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectCourse(course.id)}
                  className={`p-3.5 rounded-xl text-start flex flex-col gap-1.5 transition-all cursor-pointer border ${
                    isSelected
                      ? 'bg-primary/10 border-primary/30 text-foreground font-semibold shadow-xs'
                      : 'bg-muted/30 border-transparent hover:bg-muted text-muted-foreground'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded wrap-anywhere bg-background text-primary font-mono border border-border">
                      {course.code}
                    </span>
                    <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                      <Layers className="w-3 h-3 text-muted-foreground" />
                      {course.moduleCount} items
                    </span>
                  </div>
                  <span className="text-xs font-bold text-foreground line-clamp-1">{titleToShow}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Modules Hierarchy Column */}
        <div className="lg:col-span-2 p-5 rounded-2xl bg-card border border-border flex flex-col gap-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-bold font-heading text-foreground wrap-anywhere">
                {activeCourse ? activeCourse.title : curriculum.sequence}
              </h3>
              <p className="text-xs text-muted-foreground">
                Manage learning materials and graded assignment tasks in chronological sequence.
              </p>
            </div>
            <span className="text-xs text-muted-foreground font-mono shrink-0">
              {modules.length} {t.coursesPage?.modules || 'Items'}
            </span>
          </div>

          {!activeCourse ? (
            <div className="p-4 sm:p-8 rounded-xl border border-amber-500/30 bg-amber-500/5 text-center flex flex-col items-center justify-center gap-3">
              <AlertCircle className="w-8 h-8 text-amber-500" />
              <h4 className="text-sm font-bold text-foreground">{curriculum.noCourse}</h4>
              <p className="text-xs text-muted-foreground max-w-sm">
                {curriculum.chooseCourse}
              </p>
              <button
                onClick={() => setIsCreatingCourse(true)}
                className="max-sm:w-full min-h-11 px-4 py-2 rounded-xl bg-action text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity"
              >
                {curriculum.newCourse}
              </button>
            </div>
          ) : modules.length === 0 ? (
            <div className="p-4 sm:p-8 rounded-xl border border-dashed border-border text-center flex flex-col items-center justify-center gap-4">
              <FileText className="w-8 h-8 text-muted-foreground/50" />
              <p className="text-xs text-muted-foreground">No content items added yet for this course.</p>
              <div className="grid w-full gap-2 sm:grid-cols-2 sm:w-auto">
                <button
                  onClick={() => setActiveEditorState({ mode: 'module', module: 'new' })}
                  className="min-h-11 px-3.5 py-2 rounded-lg bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 transition-colors"
                >
                  {curriculum.addLearningModule}
                </button>
                <button
                  onClick={() => setActiveEditorState({ mode: 'assignment', module: 'new' })}
                  className="min-h-11 px-3.5 py-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-semibold hover:bg-amber-500/20 transition-colors"
                >
                  {curriculum.addAssignment}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {modules.map((mod, idx) => {
                const titleToShow = language === 'ar' && mod.titleAr ? mod.titleAr : mod.title;
                const isAssign = isAssignmentModule(mod);

                return (
                  <div
                    key={mod.id}
                    className={`p-3 sm:p-4 rounded-xl border flex items-center justify-between gap-2 sm:gap-4 transition-all ${
                      isAssign
                        ? 'bg-amber-500/5 border-amber-500/20 hover:border-amber-500/40'
                        : 'bg-muted/20 border-border hover:border-primary/20'
                    }`}
                  >
                    <div className="flex items-start gap-2 sm:gap-3.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-lg border flex items-center justify-center font-mono text-xs font-bold shrink-0 ${
                          isAssign
                            ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                            : 'bg-card text-muted-foreground border-border'
                        }`}
                      >
                        {idx + 1}
                      </div>
                      <div className="flex flex-col min-w-0 gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-2 text-xs font-bold text-foreground wrap-anywhere [&>svg]:shrink-0">
                            {getModuleIcon(mod)}
                            {titleToShow}
                          </span>
                          {isAssign && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                              Graded Assignment
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span className="capitalize">{isAssign ? 'Assignment' : mod.type}</span>
                          {!isAssign && mod.durationMinutes && (
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3 text-muted-foreground" />
                              {mod.durationMinutes} mins
                            </span>
                          )}
                          {isAssign && mod.dueDate && (
                            <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                              <Calendar className="w-3 h-3" />
                              Due: {new Date(mod.dueDate).toLocaleDateString()}
                            </span>
                          )}
                          {mod.points && (
                            <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-bold">
                              <Award className="w-3 h-3" />
                              {mod.points} pts
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() =>
                          setActiveEditorState({
                            mode: isAssign ? 'assignment' : 'module',
                            module: mod,
                          })
                        }
                        className="inline-flex size-11 items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                        title={isAssign ? 'Edit Assignment' : 'Edit Module'}
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Course Creator Modal */}
      {isCreatingCourse && (
        <CreateCourseModal
          onSave={handleSaveCourse}
          onClose={() => setIsCreatingCourse(false)}
        />
      )}

      {/* Learning Module Studio Overlay */}
      {activeEditorState?.mode === 'module' && (
        <ModuleStudio
          courseId={selectedCourseId || ''}
          courseTitle={activeCourse?.title}
          courseCode={activeCourse?.code}
          initialModule={activeEditorState.module === 'new' ? null : activeEditorState.module}
          onSave={handleSaveModule}
          onClose={() => setActiveEditorState(null)}
        />
      )}

      {/* Assignment Studio Overlay */}
      {activeEditorState?.mode === 'assignment' && (
        <AssignmentStudio
          courseId={selectedCourseId || ''}
          courseTitle={activeCourse?.title}
          courseCode={activeCourse?.code}
          initialModule={activeEditorState.module === 'new' ? null : activeEditorState.module}
          onSave={handleSaveModule}
          onClose={() => setActiveEditorState(null)}
        />
      )}
    </div>
  );
};

interface CreateCourseModalProps {
  onSave: (title: string, code: string, titleAr?: string) => Promise<void>;
  onClose: () => void;
}

const CreateCourseModal: React.FC<CreateCourseModalProps> = ({ onSave, onClose }) => {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [titleAr, setTitleAr] = useState('');
  const [code, setCode] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !code.trim()) return;
    setIsSaving(true);
    await onSave(title, code, titleAr);
    setIsSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="max-w-md w-full max-h-full overflow-y-auto p-5 sm:p-6 rounded-2xl bg-card border border-border shadow-2xl flex flex-col gap-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <h3 className="text-base font-bold font-heading text-foreground">Author New Course</h3>
          <button onClick={onClose} aria-label={t.ui.close} className="size-11 shrink-0 rounded hover:bg-muted text-muted-foreground cursor-pointer">
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-foreground">Course Code *</label>
            <input
              type="text"
              value={code}
              onChange={e => setCode(e.target.value)}
              placeholder="e.g. CS301"
              required
              className="px-3.5 py-2 rounded-xl bg-background border border-border text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground font-mono uppercase"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-foreground">Course Title (EN) *</label>
            <input
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="e.g. Advanced Operating Systems"
              required
              className="px-3.5 py-2 rounded-xl bg-background border border-border text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-foreground">Arabic Title (Optional)</label>
            <input
              type="text"
              value={titleAr}
              onChange={e => setTitleAr(e.target.value)}
              placeholder="أنظمة التشغيل المتقدمة"
              dir="rtl"
              className="px-3.5 py-2 rounded-xl bg-background border border-border text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground"
            />
          </div>

          <div className="grid gap-2 sm:flex sm:justify-end sm:gap-3 pt-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 px-4 py-2 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="min-h-11 px-4 py-2 rounded-xl bg-action text-primary-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {isSaving ? 'Creating...' : 'Create Course Offline'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
