import Dexie, { type Table } from 'dexie';

// Start native promises outside Dexie's zone. An immediate rejection in an
// already-started promise can otherwise detach later writes from the transaction.
export function waitForCrypto<T>(run: () => Promise<T>) {
  return Dexie.waitFor(Dexie.ignoreTransaction(run));
}

export interface TransactionLogItem {
  id?: number;
  ownerId?: string;
  schemaVersion?: number;
  offlineId: string; // UUID v4 collision-safe offline record ID (FR-14)
  action:
    | 'CREATE_SUBMISSION'
    | 'SUBMIT_ASSIGNMENT'
    | 'UPDATE_COURSE'
    | 'GRADE_ASSIGNMENT'
    | 'COMPLETE_MODULE'
    | 'CREATE_MODULE'
    | 'UPDATE_MODULE'
    | 'CREATE_ASSIGNMENT'
    | 'UPDATE_ASSIGNMENT'
    | 'UPDATE_ROSTER';
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  timestamp: string;
  status: 'pending' | 'synced' | 'failed' | 'superseded';
  errorMessage?: string;
  serverSeqNum?: number; // Server-authoritative conflict resolution sequence (FR-15)
  retryCount?: number;   // Exponential backoff retry counter (FR-16)
  nextRetryAt?: string;  // Next scheduled retry timestamp (FR-16)
}

export interface CachedCourse {
  id: string;
  title: string;
  titleAr?: string;
  code: string;
  educatorName: string;
  moduleCount: number;
  isCachedOffline: boolean;
  sizeMb: number;
  updatedAt: string;
}

export interface QuizOption {
  id: string;
  text: string;
  textAr?: string;
  isCorrect: boolean;
}

export interface QuizQuestion {
  id: string;
  type: 'multiple_choice' | 'true_false' | 'short_answer';
  prompt: string;
  promptAr?: string;
  options?: QuizOption[];
  correctAnswer?: string;
  points: number;
  explanation?: string;
}

export interface QuizSchema {
  questions: QuizQuestion[];
  passingScorePercentage: number;
  timeLimitMinutes?: number;
  allowRetries: boolean;
  isGradedAssignment?: boolean;
}

export interface AssignmentSchema {
  instructions: string;
  instructionsAr?: string | null; // null clears the stored translation; undefined leaves it unchanged
  submissionMethod?: 'online_text' | 'file_upload' | 'graded_quiz';
  allowedFileTypes?: string[];
  maxFileSizeMb: number;
  rubricCriteria?: Record<string, unknown>[];
}

export interface CachedModule {
  assessmentGeneration?: number;
  id: string;
  courseId: string;
  title: string;
  titleAr?: string;
  type: 'reading' | 'audio' | 'video' | 'quiz' | 'assignment' | 'pdf' | 'syllabus';
  sequenceOrder: number;
  isCachedOffline: boolean;
  sizeMb: number;
  content?: string;
  audioUrl?: string;
  audioArrayBuffer?: ArrayBuffer;
  videoUrl?: string;
  videoOfflineText?: string;
  attachmentFile?: AttachmentFile;
  durationMinutes?: number;
  assignmentId?: string;
  dueDate?: string;
  points?: number;
  quizSchema?: QuizSchema;
  assignmentSchema?: AssignmentSchema;
  isCompleted?: boolean;
  userNotes?: string;
}

/** Discriminate helper function to check if a module item is a gradable assignment */
export function isAssignmentModule(module: CachedModule): boolean {
  return module.type === 'assignment' || (module.type === 'quiz' && Boolean(module.quizSchema?.isGradedAssignment));
}

export interface AttachmentFile {
  name: string;
  size: number;
  type: string;
  dataUrl?: string;          // Legacy Base64 — kept for backward compat with existing IndexedDB records
  arrayBuffer?: ArrayBuffer; // Preferred: raw binary storage, ~33% smaller than Base64 (Perf #1)
}

export interface DraftSnapshot {
  id: string;
  timestamp: string;
  content: string;
  wordCount: number;
  sizeKb: number;
  isServerConflict?: boolean;
  label?: string;
}

export interface CachedSubmission {
  assessmentGeneration?: number;
  id: string;
  assignmentId: string;
  assignmentTitle: string;
  // Inside the sealed submission only. Older offline copies may lack this identity.
  studentId?: string;
  studentName: string;
  content: string;
  attachments?: AttachmentFile[];
  submittedAt: string;
  syncStatus: 'draft' | 'synced' | 'pending' | 'failed';
  pendingId?: string;
  version?: number;
  /** Set while the text is an unmerged edit of a transaction the server has since merged. */
  derivedFrom?: string;
  encryptedConflict?: string;
  hasLocalEdit?: boolean;
  conflictStatus?: 'none' | 'resolved_lww';
  draftHistory?: DraftSnapshot[];
  serverSeqNum?: number;
  deviceConflictDrafts?: DraftSnapshot[];
  // Educator grading extensions (FR-9, BR-4)
  score?: number;
  maxScore?: number;
  feedback?: string;
  gradeStatus?: 'graded' | 'pending' | 'needs_revision';
  gradedAt?: string;
  educatorId?: string;
}

export interface CachedCohort {
  id: string;
  name: string;
  courseId: string;
  educatorId: string;
  studentCount: number;
  updatedAt: string;
}

export interface CohortEnrollment {
  id: string; // cohortId_studentId
  cohortId: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  status: 'active' | 'suspended' | 'completed' | 'withdrawn';
  adminFlags: string[];
  gradeAverage?: number;
  lastActiveAt: string;
}

export interface IndexedDBUser {
  id: string;
  email: string;
  fullName: string;
  role: 'student' | 'educator' | 'admin';
  preferredLanguage: 'en' | 'ar';
  status?: 'active' | 'suspended';
  offlineVerifier?: string;
  /** Account-local email salts needed for work created before an address change. */
  previousEmails?: string[];
  requiresGuardianConsent?: boolean;
  guardianEmail?: string;
}

export interface UserSession {
  id: string;
  token: string;
  user: IndexedDBUser;
  rememberMe: boolean;
  expiresAt: string;
  lastLoginAt: string;
  pinCode?: string;
  /** Refresh token encrypted under the password-derived key. */
  refreshToken?: string;
  /** Password-derived key sealed under a key that only this browser tab holds (lib/tabSession.ts). */
  tabSeal?: string;
  hasAcceptedConsent?: boolean;
}

export class AsalaHubDatabase extends Dexie {
  transactionLogs!: Table<TransactionLogItem, number>;
  cachedCourses!: Table<CachedCourse, string>;
  cachedSubmissions!: Table<CachedSubmission, string>;
  users!: Table<IndexedDBUser, string>;
  userSession!: Table<UserSession, string>;
  cachedModules!: Table<CachedModule, string>;
  cachedCohorts!: Table<CachedCohort, string>;
  cohortEnrollments!: Table<CohortEnrollment, string>;
  privateCache!: Table<{ id: string; sealed: string }, string>;

  verifier?: string;
  private keys = new WeakSet<CryptoKey>();

  bindKey(verifier: string | undefined, key: CryptoKey) {
    this.verifier = verifier;
    this.keys = new WeakSet([key]);
  }

  async currentVerifier() {
    return !!this.ownerId && (await this.users.get(this.ownerId))?.offlineVerifier === this.verifier;
  }

  acceptsKey(key: CryptoKey | null) {
    return !this.verifier || (!!key && this.keys.has(key));
  }

  readonly abort = new AbortController();

  constructor(readonly ownerId?: string | null) {
    super(ownerId === undefined ? 'AsalaHubDB' : 'AsalaHubDB:' + (ownerId || 'guest'));
    this.version(4).stores({
      transactionLogs: '++id, offlineId, action, entityType, entityId, timestamp, status, serverSeqNum',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum',
      users: 'id, email, role',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline',
    });

    // v5: Add [status+id] compound index for O(log n) pending-log range queries (Perf #1)
    this.version(5).stores({
      transactionLogs: '++id, offlineId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum',
      users: 'id, email, role',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline',
    });

    // v6: Add educator cohorts and cohort enrollments schema
    this.version(6).stores({
      transactionLogs: '++id, offlineId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum',
      users: 'id, email, role',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
    });

    // v7: Add compound indexes for submission status lookup, module sequence ordering, and user status index
    this.version(7).stores({
      transactionLogs: '++id, offlineId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
      users: 'id, email, role, status',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
    });

    this.version(8).stores({
      transactionLogs: '++id, offlineId, ownerId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id], [status+nextRetryAt]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
      users: 'id, email, role, status',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
    });

    // v8 first drafts and edits of server version 1 were indistinguishable.
    // Favor a reviewable collision over replacing work on another device.
    this.version(9).stores({
      transactionLogs: '++id, offlineId, ownerId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id], [status+nextRetryAt]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
      users: 'id, email, role, status',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
    }).upgrade(async tx => {
      if (!ownerId) return;
      await tx.table<CachedSubmission>('cachedSubmissions').where('syncStatus').equals('draft')
        .modify(row => {
          if (row.version === 1 && !row.serverSeqNum) row.version = 0;
        });
    });

    // Separate new tasks from queued work for a retired assessment. Legacy rows use zero.
    this.version(10).stores({
      transactionLogs: '++id, offlineId, ownerId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id], [status+nextRetryAt]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
      users: 'id, email, role, status',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
    });

    // Access, personal module state and rosters stay encrypted in the account store.
    this.version(11).stores({
      transactionLogs: '++id, offlineId, ownerId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id], [status+nextRetryAt]',
      cachedCourses: 'id, title, code, educatorName',
      cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
      users: 'id, email, role, status',
      userSession: 'id, token, rememberMe, expiresAt',
      cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
      cachedCohorts: 'id, name, courseId, educatorId',
      cohortEnrollments: 'id, cohortId, studentId, studentName, status',
      privateCache: 'id',
    });

    // Include the verifier in every account write, including implicit Dexie
    // transactions. A delayed tab must fail before it can replace newer data.
    if (ownerId) this.use({
      stack: 'dbcore',
      create: core => ({
        ...core,
        transaction: (tables, mode, options) => {
          if (mode !== 'readwrite') return core.transaction(tables, mode, options);
          const trans = core.transaction([...new Set([...tables, 'users'])], mode, options);
          const expected = this.verifier;
          const request = (trans as IDBTransaction).objectStore('users').get(ownerId);
          request.onsuccess = () => {
            if (request.result?.offlineVerifier !== expected) trans.abort();
          };
          return trans;
        },
      }),
    });
  }
}

// Only account discovery and the current session live in the original database.
// Pre-v8 work has no verifiable author. Never adopt it on the next login.
export const identities = new AsalaHubDatabase();
export let db = new AsalaHubDatabase(null);

export function activateAccount(ownerId: string | null, verifier?: string, key?: CryptoKey) {
  db.abort.abort();
  db.close();
  db = new AsalaHubDatabase(ownerId);
  if (key) db.bindKey(verifier, key);
}

export async function initializeDatabase() {
  await db.open();
}

export const seedInitialMockData = initializeDatabase;
