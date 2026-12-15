import { UserRoleType, AccountStatusType } from './admin';

export const CURRENT_SCHEMA_VERSION = 4;
export const MIN_SUPPORTED_SCHEMA_VERSION = 1;

// User & Auth DTOs
export interface UserReadDTO {
  id: string;
  full_name: string;
  email: string;
  role: UserRoleType;
  status: AccountStatusType;
  must_change_password: boolean;
  preferred_language: string;
  requires_guardian_consent: boolean;
  guardian_email?: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserAuthClaimsDTO {
  user_id: string;
  role: UserRoleType;
  email?: string | null;
}

export interface TokenResponseDTO {
  access_token: string;
  refresh_token?: string | null;
  token_type: string;
}

export interface RoleSwitchRequestDTO {
  role: UserRoleType;
}

// Course DTOs
export interface CourseReadDTO {
  id: string;
  title: string;
  description: string;
  educator_id: string;
  created_at: string;
  updated_at: string;
}

export interface CourseReadWithModulesDTO extends CourseReadDTO {
  modules: ModuleReadDTO[];
}

export interface CourseCreateDTO {
  title: string;
  description?: string;
}

export interface CourseUpdateDTO {
  title?: string | null;
  description?: string | null;
}

// Module DTOs
export type ContentTypeDTO = 'reading' | 'audio' | 'video' | 'quiz' | 'assignment' | 'pdf' | 'syllabus';

export interface ModuleReadDTO {
  assessment_generation?: number;
  id: string;
  course_id: string;
  title: string;
  title_ar?: string | null;
  content_type: ContentTypeDTO;
  content: string;
  order_index: number;
  duration_minutes?: number | null;
  points?: number | null;
  due_date?: string | null;
  media_url?: string | null;
  video_offline_text?: string | null;
  quiz_schema?: import('@/lib/db').QuizSchema;
  assignment_schema?: import('@/lib/db').AssignmentSchema;
  media_variants?: Record<string, any> | null;
  created_at: string;
  updated_at: string;
}

export interface ModuleSyllabusReadDTO {
  id: string;
  course_id: string;
  title: string;
  title_ar?: string | null;
  content_type: ContentTypeDTO;
  order_index: number;
  duration_minutes?: number | null;
  points?: number | null;
  due_date?: string | null;
  created_at: string;
  updated_at: string;
}


export interface ModuleCreateDTO {
  title: string;
  content_type: ContentTypeDTO;
  content: string;
  order_index: number;
}

export interface ModuleUpdateDTO {
  title?: string | null;
  content_type?: ContentTypeDTO | null;
  content?: string | null;
  order_index?: number | null;
}

// Assignment & Submission DTOs
export interface AssignmentReadDTO {
  id: string;
  course_id: string;
  title: string;
  description: string;
  due_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssignmentCreateDTO {
  title: string;
  description?: string;
  due_date: string;
}

export interface GradeUpdateDTO {
  grade: number;
  grade_status?: 'graded' | 'needs_revision';
  version?: number;
  feedback?: string | null;
}

export interface SubmissionReadDTO {
  assessment_generation?: number;
  id: string;
  assignment_id: string;
  student_id: string;
  content: string;
  submitted_at: string;
  sync_status: 'synced' | 'pending' | 'failed' | 'conflict';
  grade?: number | null;
  feedback?: string | null;
  /** Educator's verdict. Scored work stays locked whichever value it has (BR-4). */
  grade_status?: 'pending' | 'graded' | 'needs_revision' | null;
  /** Sequence of the accepted transaction behind this answer. A receipt for another sequence is not this answer's. */
  answer_sequence?: number | null;
  student_name?: string;
  assignment_title?: string;
  attachments?: SubmissionFileDTO[] | null;
  version: number;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
}

// Sync DTOs
export interface SubmissionFileDTO {
  name: string;
  type: string;
  size: number;
  data: string;
  sha256: string;
}

export interface SubmissionContentPayloadDTO {
  assessment_generation?: number;
  attachments?: SubmissionFileDTO[];
  assignment_id: string;
  content?: string;
  /** Schema v3 uses 0 for first drafts and a positive reviewed version for edits. */
  version: number;
  /** Transaction whose text this edit builds on while that transaction's server merge is unfetched. */
  derived_from?: string;
}

export interface GradePayloadDTO {
  grade: number;
  grade_status?: 'graded' | 'needs_revision';
  feedback?: string | null;
  version?: number | null;
}

export interface SyncTransactionInDTO {
  transaction_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  payload: Record<string, any>;
  client_timestamp: string;
  schema_version?: number;
}

export interface SyncBatchRequestDTO {
  actor_id?: string;
  client_last_acked_id?: number;
  transactions: SyncTransactionInDTO[];
}

export interface SyncTransactionResultDTO {
  transaction_id: string;
  status: 'accepted' | 'rejected' | 'skipped' | 'unsupported_schema_version';
  server_sequence?: number | null;
  synced_at?: string | null;
  error?: string | null;
  retryable?: boolean;
  code?: string | null;
  server_content?: string | null;
  submission_version?: number | null;
  attachment_refs?: string[];
}

export interface SyncBatchResponseDTO {
  results: SyncTransactionResultDTO[];
  synced_count: number;
  error_count: number;
}

// FastAPI 422 Error Items
export interface ApiValidationErrorItem {
  loc: (string | number)[];
  msg: string;
  type: string;
}
