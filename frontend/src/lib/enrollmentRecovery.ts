import type { AssignmentReadDTO, ModuleReadDTO, SubmissionFileDTO, SubmissionReadDTO } from '@/types/api';
import { api } from './api';
import { readCourseAccess, type CourseAccess } from './courseAccess';
import { isAssignmentModule, type AsalaHubDatabase, type TransactionLogItem } from './db';
import { mapModuleReadToCached } from './mappers';
import { assertActive, openSubmission, unseal } from './offline';

export type RecoveryBlock = 'enrollment_required' | 'enrollment_check' | 'enrollment_changed' |
  'graded' | 'stale_assessment';

export type EnrollmentReview = {
  log: TransactionLogItem;
  moduleId: string;
  courseId: string;
  generation: number;
  title: string;
  titleAr?: string;
  answer?: string;
  files: string[];
  completed?: boolean;
  quizScore?: number;
  version?: number;
};

function granted(store: AsalaHubDatabase, access: CourseAccess | undefined, courseId: string) {
  return access?.complete && access.actor_id === store.ownerId &&
    (access.mode !== 'enforce' || access.courses.some(c => c.id === courseId));
}

// The queue view omits payloads. Read only the selected account's original sealed
// log, and keep the preview in memory until the student closes the dialog.
export async function reviewEnrollment(store: AsalaHubDatabase, item: TransactionLogItem):
    Promise<EnrollmentReview | RecoveryBlock> {
  assertActive(store);
  const log = item.id && await store.transactionLogs.get(item.id);
  if (!log || log.ownerId !== store.ownerId || item.ownerId !== store.ownerId || log.offlineId !== item.offlineId ||
      log.status !== 'failed' || log.errorMessage !== 'enrollment_required') return 'enrollment_changed';
  const payload = await unseal<Record<string, unknown>>(log.payload.sealed);
  const submission = log.entityType.toLowerCase() === 'submission';
  const moduleId = submission ? String(payload.assignment_id ?? '').replace(/^assign-/, '') : log.entityId;
  const module = await store.cachedModules.get(moduleId);
  if (!module || !granted(store, await readCourseAccess(store, 'student'), module.courseId)) return 'enrollment_required';
  const generation = module.assessmentGeneration ?? 0;
  const review: EnrollmentReview = { log, moduleId, courseId: module.courseId, generation,
    title: module.title, titleAr: module.titleAr, files: [] };

  if (submission) {
    const row = await store.cachedSubmissions.get(log.entityId);
    if (!row || row.pendingId !== log.offlineId || row.syncStatus !== 'failed' ||
        row.assignmentId !== moduleId || log.action !== 'CREATE_SUBMISSION') return 'enrollment_changed';
    const local = await openSubmission(row);
    if (local.score != null || local.gradeStatus === 'graded' || local.gradeStatus === 'needs_revision') return 'graded';
    const submittedGeneration = (log.schemaVersion ?? 2) < 4 ? 0 : payload.assessment_generation ?? 0;
    if (!isAssignmentModule(module) || generation !== submittedGeneration ||
        generation !== (local.assessmentGeneration ?? 0)) return 'stale_assessment';
    review.answer = String(payload.content ?? payload.body ?? '');
    review.files = (payload.attachments as SubmissionFileDTO[] | undefined)?.map(file => file.name) ?? [];
    review.version = Number(payload.version ?? payload.ver ?? 1);
  } else {
    if ((payload.courseId && payload.courseId !== module.courseId) || (payload.moduleId && payload.moduleId !== moduleId))
      return 'enrollment_changed';
    if (log.action === 'COMPLETE_MODULE' && typeof payload.isCompleted === 'boolean') {
      review.completed = payload.isCompleted;
    } else if (log.entityType === 'quiz_attempt' && module.type === 'quiz' && typeof payload.scorePercentage === 'number') {
      review.quizScore = payload.scorePercentage;
    } else return 'stale_assessment';
  }
  assertActive(store);
  return review;
}

// A cached grant or local grade alone cannot establish current eligibility.
// Recheck after the review, immediately before scheduling the original transaction.
export async function verifyEnrollmentRetry(store: AsalaHubDatabase, review: EnrollmentReview) {
  assertActive(store);
  if (!navigator.onLine) return 'enrollment_check';
  const access = await readCourseAccess(store, 'student');
  if (!access || !granted(store, access, review.courseId)) return 'enrollment_required';
  const { log, moduleId, courseId, generation, version } = review;
  const course = '/courses/' + encodeURIComponent(courseId);
  const id = encodeURIComponent(moduleId);
  const options = { headers: { 'X-Asala-Actor': store.ownerId }, signal: store.abort.signal };
  try {
    const { data } = await api.get<ModuleReadDTO>(course + '/modules/' + id, options);
    assertActive(store);
    if (data.id !== moduleId || data.course_id !== courseId || data.assessment_generation !== generation ||
        (review.quizScore != null && data.content_type !== 'quiz')) return 'stale_assessment';
    if (log.entityType.toLowerCase() === 'submission') {
      if (!isAssignmentModule(mapModuleReadToCached(data))) return 'stale_assessment';
      const [assignment, batch] = await Promise.all([
        api.get<AssignmentReadDTO>(course + '/assignments/' + id, options),
        api.get<SubmissionReadDTO[]>('/assignments/my-submissions/batch', {
          ...options, params: { ids: log.entityId },
        }),
      ]);
      assertActive(store);
      if (assignment.data.id !== moduleId || assignment.data.course_id !== courseId) return 'stale_assessment';
      if (!Array.isArray(batch.data) || batch.data.length > 1 || (batch.data.length && !batch.data[0]))
        return 'enrollment_check';
      const remote = batch.data[0];
      if (remote) {
        if (remote.id !== log.entityId || remote.student_id !== store.ownerId || remote.assignment_id !== moduleId ||
            remote.assessment_generation !== generation || remote.is_deleted) return 'enrollment_changed';
        if (remote.grade != null || remote.grade_status === 'graded' || remote.grade_status === 'needs_revision') return 'graded';
        if (remote.grade !== null || remote.sync_status !== 'synced' || remote.version !== version) return 'enrollment_changed';
      } else if (version !== 0 && !((log.schemaVersion ?? 2) < 3 && version === 1)) return 'enrollment_changed';
    }
    return access;
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return status === 403 ? 'enrollment_required' : status === 404 ? 'stale_assessment' : 'enrollment_check';
  }
}
