import { base64ToUint8Array } from './crypto';
import {
  UserReadDTO,
  CourseReadDTO,
  ModuleReadDTO,
  SubmissionReadDTO,
} from '@/types/api';
import {
  IndexedDBUser,
  CachedCourse,
  CachedModule,
  CachedSubmission,
} from '@/lib/db';

/**
 * Map backend UserReadDTO (snake_case) to IndexedDBUser entity (camelCase).
 */
export function mapUserReadToIndexedDB(dto: UserReadDTO): IndexedDBUser {
  return {
    id: dto.id,
    email: dto.email,
    fullName: dto.full_name,
    role: dto.role,
    preferredLanguage: (dto.preferred_language as 'en' | 'ar') || 'en',
    status: dto.status,
    requiresGuardianConsent: dto.requires_guardian_consent,
    guardianEmail: dto.guardian_email || undefined,
  };
}

/**
 * Map backend CourseReadDTO (snake_case) to CachedCourse entity (camelCase).
 */
export function mapCourseReadToCached(
  dto: CourseReadDTO,
  educatorName = 'Faculty',
  moduleCount = 0
): CachedCourse {
  return {
    id: dto.id,
    title: dto.title,
    code: dto.id.slice(0, 8).toUpperCase(),
    educatorName,
    moduleCount,
    isCachedOffline: true,
    sizeMb: 0.5,
    updatedAt: dto.updated_at || dto.created_at,
  };
}

/**
 * Map backend ModuleReadDTO (snake_case) to CachedModule entity (camelCase).
 */
function camelize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) =>
    [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), camelize(v)]));
}

export function mapModuleReadToCached(dto: ModuleReadDTO): CachedModule {
  // Uploaded audio already has a playable original. The derived MP3 may
  // only be a placeholder on servers without a transcoder.
  const original = dto.media_variants?.original;
  const originalAudio = original && /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|webm)(?:[?#]|$)/i.test(original)
    ? original : undefined;
  const quizSchema = camelize(dto.quiz_schema ?? undefined) as CachedModule['quizSchema'];
  return {
    id: dto.id,
    courseId: dto.course_id,
    assessmentGeneration: dto.assessment_generation ?? 0,
    assignmentId: dto.content_type === 'assignment' || quizSchema?.isGradedAssignment ? dto.id : undefined,
    quizSchema,
    assignmentSchema: camelize(dto.assignment_schema ?? undefined) as CachedModule['assignmentSchema'],
    videoOfflineText: dto.video_offline_text ?? undefined,
    title: dto.title,
    titleAr: dto.title_ar || undefined,
    type: (dto.content_type as CachedModule['type']) || 'reading',
    sequenceOrder: dto.order_index,
    isCachedOffline: true,
    sizeMb: 0.2,
    content: dto.content,
    durationMinutes: dto.duration_minutes ?? undefined,
    points: dto.points ?? undefined,
    dueDate: dto.due_date || undefined,
    audioUrl: dto.content_type === 'audio' ? dto.media_url || originalAudio || dto.media_variants?.audio || undefined : undefined,
    videoUrl: dto.content_type === 'video' ? dto.media_url || original || undefined : undefined,
  };
}

/**
 * Map backend SubmissionReadDTO (snake_case) to CachedSubmission entity (camelCase).
 */
export function mapSubmissionReadToCached(
  dto: SubmissionReadDTO,
  assignmentTitle = 'Assignment',
  studentName = 'Student'
): CachedSubmission {
  return {
    id: dto.id,
    assignmentId: dto.assignment_id,
    assessmentGeneration: dto.assessment_generation ?? 0,
    assignmentTitle: dto.assignment_title ?? assignmentTitle,
    studentId: dto.student_id,
    studentName: dto.student_name ?? studentName,
    feedback: dto.feedback ?? undefined,
    attachments: dto.attachments?.map(f => ({ name: f.name, type: f.type, size: f.size,
      arrayBuffer: base64ToUint8Array(f.data).buffer })),
    content: dto.content,
    submittedAt: dto.submitted_at,
    syncStatus: dto.sync_status === 'conflict' ? 'failed' : (dto.sync_status as 'synced' | 'pending' | 'failed'),
    score: dto.grade ?? undefined,
    // An older server sends no status. A score then means 'graded'.
    gradeStatus: dto.grade === null || dto.grade === undefined ? 'pending'
      : dto.grade_status === 'needs_revision' ? 'needs_revision' : 'graded',
    version: dto.version,
  };
}
