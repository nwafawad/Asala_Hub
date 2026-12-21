# 11. Requirements Traceability

This matrix maps the functional and non-functional requirements in SRS v3.0 (31 July 2026, sections 4 and 5) to the code and [test inventory](10-testing.md) reviewed on 16 December 2026. See the [backend review evidence](backend-hardening.md) and [open issues](12-roadmap-and-known-gaps.md).

Status legend: ✅ implemented and tested · 🟡 implemented with known gaps · 🟠 partial / prototype · 🔴 not implemented or broken · ⚪ not verified (no test or measurement)

## Functional requirements

| ID | Requirement (SRS v3.0) | Priority | Backend | Frontend | Tests | Status | Notes / gaps |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| FR 1.1 | Offline shell | High | n/a | `public/sw.js`, `ServiceWorkerRegister.tsx` | `session.test.ts` | 🟡 | Private API caches excluded. Install icons added. Full shell precaching remains P-1. |
| FR 1.2 | Offline course navigation | High | `GET /courses/`, `/courses/{id}/modules/full` | `lib/rehydrate.ts`, `CourseBrowser.tsx` | `test_sync_integrity.py`, `sync.test.tsx` | 🟡 | An initial online access check is required. The last verified snapshot controls offline navigation. Refresh preserves local edits. Download and evict controls only change flags (P-9). |
| FR 2.1 | Local IndexedDB answers | High | n/a | `lib/offline.ts`, `AssignmentWorkspace.tsx` | `sync.test.tsx` | ✅ | Encrypted draft and submission snapshots. |
| FR 2.2 | One timestamped mutation per action | High | `transactionlog` | `lib/offline.ts` | `test_sync_integrity.py`, `sync.test.tsx` | ✅ | Atomic cache and queue writes. |
| FR 3.1 | Automatic sync | High | `/health`, `/auth/login`, `/auth/refresh`, `/sync` | `AuthContext.tsx`, `SyncContext.tsx`, `lib/api.ts`, `lib/sync.ts` | `test_auth.py`, `sync.test.tsx`, `session.test.ts`, `reload.test.tsx` | 🟡 | [Session recovery](06-sync-engine.md#reconnecting-with-queued-work) and authenticated retry are covered locally. [Device and hosted checks](10-testing.md#login-and-reconnect-checks) remain. |
| FR 3.2 | Compressed JSON batches | High | `POST /sync`, gzip middleware | `lib/sync.ts`, `lib/compress.ts` | `test_sync.py` | ✅ | Browser gzip when supported. |
| FR 3.3 | Server conflict resolution by timestamp | High | `services/submission_service.py` | `AssignmentWorkspace.tsx`, `lib/rehydrate.ts` | `test_submission_revisions.py`, `test_answer_lineage.py`, `answerLineage.test.ts` | 🟡 | Reviewed revisions, transaction identity and grade locks determine the outcome. Timestamp policy remains G-14. |
| FR 4.1 | Automated interception of uploaded lecture video | Medium | `POST /courses/{cid}/modules/{mid}/media`, `media_service.py` | `MediaVariantPanel.tsx` (does not call upload) | `test_media.py` | 🟠 | Backend only; UI not wired to the endpoint. SRS marks partial |
| FR 4.2 | FFmpeg video → MP3 + Markdown transcript | Medium | `media_service.py` | `ModuleViewerModal.tsx` plays audio | `test_media.py` | 🟠 | FFmpeg not in image; placeholder MP3 and placeholder summary text; no transcript |
| FR 5.1 | Offline curriculum authoring | High | `/sync`, `curriculum_service.py` | `CourseBuilder.tsx`, `lib/offline.ts` | `test_curriculum.py`, `test_sync_postgres.py`, `sync.test.tsx` | 🟡 | Generation checks protect reused targets. A corrected create can recover after validation fails. Media upload remains separate. |
| FR 5.2 | Offline grading and student SSE | High | Grade sync, metadata and batch reads under `/assignments/my-submissions` | `SubmissionGrader.tsx`, `GradeBook.tsx`, `SyncContext.tsx` | `test_sync_integrity.py`, `test_sync_postgres.py`, `test_submission_polling.py`, `submissionPolling.test.ts` | 🟡 | The grader validates scores and preserves revision requests. Replacing an answer invalidates the previous grade. Students receive grades and feedback by checking metadata every 30 seconds and fetching changed work. |
| FR 6.1 | Account creation, CSV import, password reset, suspension, reactivation and forced logout | High | `routers/admin.py`, `services/admin_accounts.py`, `services/import_recovery.py` | `components/admin/*`, `useAdminApi.ts` | `test_admin_user_management.py`, `test_account_hardening.py`, `test_import_recovery.py` | 🟡 | Account changes require server confirmation. Import replay withholds obsolete credentials. [Reset recovery](09-security.md#recovering-work-after-a-reset) keeps account work on the device. Unowned v7 rows remain isolated (G-15). Suspension blocks protected requests and refresh. |
| FR 6.2 | Conflict list/resolve and audit trail review | Medium | `/admin/conflicts*`, `/admin/audit-events` | `AdminDashboardView.tsx` | `test_admin.py`, `test_submission_revisions.py` | 🟡 | Decisions match the reviewed transaction. The admin UI still lacks a conflict screen and resolutions have no separate audit event. |
| FR 7.1 | Daily `pg_dump`, retention, file or external receipt freshness | High | `/healthz`, `scripts/backup.sh`, `scripts/restore.sh` | Monitor `/healthz` outside the admin console | `test_backup_health.py`, `test_restore.py` | 🟡 | Compose runs daily. Staged restore tests cover invalid archives. Hosted deployments need a scheduled external runner and monitoring (B-1). |
| FR 7.2 | Campus push | Medium | `campus_sync_service.py`, `POST /sync/campus` | n/a | `test_campus_sync.py`, `test_campus_decisions.py` | 🟡 | Local paired tests cover out-of-order commits, REST grading, answer verification and delayed decisions. Live paired deployment remains unverified. |

## Non-functional requirements

| ID | Requirement | Evidence in code | Measured? | Status | Notes |
| :--- | :--- | :--- | :--- | :---: | :--- |
| NFR 1 | Encryption at rest and XSS isolation | `lib/crypto.ts`, `lib/tabSession.ts`, `lib/offline.ts`, `lib/sanitize.ts` | `sync.test.tsx`, `reload.test.tsx` | 🟡 | Protected submissions, logs, tokens, grant snapshots and roster caches. Remaining caches and PIN tracked in S-7. |
| NFR 2 | Server under 8 GB RAM | Four slim containers | No | ⚪ | No memory limits configured |
| NFR 3 | EN/AR switch under 200 ms, no layout breakage | `I18nContext.tsx`, `dictionary.ts`, cookie-driven `dir` | No timing test | ⚪ | The [320 px rehearsal](cohort-rehearsal.md#narrow-screen-browser-checks) exercised Arabic course, lesson, placement and register screens. English literals remain elsewhere (P-8). |
| NFR 4 | PWA static cache under 20 MB | Standalone build, code splitting | No | ⚪ | Add a CI size check |
| NFR 5 | 500 concurrent sync requests without gateway timeouts | Sync endpoint, 4 workers, pool 20+10 | [Local ASGI test](sync-resilience.md) and [loopback run](backend-hardening.md#verification-at-merge) | 🟡 | 500 requests on PostgreSQL. The production gateway remains untested. |
| NFR 6 | 15% packet loss and recovery | Durable retries, 2–60 seconds, idempotent receipts | 75 of 500 replies withheld | 🟡 | All replayed once. Physical network impairment remains untested. |
| NFR 7 | Cloud and campus deployment | Both Compose files | Manual | 🟡 | Repeat a clean paired deployment before rollout. |

## Constraints and other SRS items

| Item | Status | Notes |
| :--- | :---: | :--- |
| Client memory under 256 MB (§2.5) | ⚪ | Not measured; audio buffers stored in IndexedDB as `ArrayBuffer` |
| IndexedDB up to 50 MB (§6.1) | 🟡 | `StorageContext.tsx` uses a 500 MB budget cap for [warnings](03-frontend.md#storage-warnings-and-local-data). It does not enforce a 50 MB allocation limit. |
| 8 server tables (§6.1) | 🟡 | The [data model](05-data-model.md) has seventeen application tables including five for cohort placement, receipts and onboarding (G-16). |
| WCAG AA | ⚪ | [Landing checks](10-testing.md#landing-page-checks) cover a subset of interactions. Keyboard access and focus management gaps remain (P-15). |
| Documentation in English and Arabic | 🔴 | Docs are English only |
| Creative Marketplace / Portfolio | n/a | Descoped in v3.0. Nothing in code; keep it that way unless re-scoped |

## Business rules referenced in code

| Rule | Meaning | Code |
| :--- | :--- | :--- |
| BR-4 | The owning educator grades the reviewed revision. Scored work stays locked to students even with `needs_revision`. | `grade_submission` and `apply_submission` in `backend/app/services/submission_service.py` |
| BR-6 | Stale edits can merge by line. A rapid correction with a known base can replace the student's previous lines. Ambiguous replacements go to review. | `merge_submission_content` and `merge_correction` in `backend/app/services/submission_service.py` |
| BR-7 | At-rest encryption (cited in `crypto.ts` header) | `lib/crypto.ts` |
| FR-8, FR-13 to FR-20, NFR-11, NFR-13, NFR-16 | IDs from an older SRS numbering still cited in code comments and in `disaster-recovery.md` | Map them by meaning: FR-8 ≈ FR 4.2, FR-14/15/16/20 ≈ FR 2.2/3.2/3.3 and NFR 6, NFR-11 ≈ NFR 1, NFR-16 ≈ FR 7.1 |

## Cohort pilot extension

The [cohort guide](cohorts.md) describes the optional extension to these requirements. The default `off` keeps the catalog open. In `prepare`, administrators can reconcile placements without restricting student access. Only `enforce` limits course reads and new student work to current grants.

| Related requirement | Implementation and evidence |
| --- | --- |
| FR 1.2 and FR 3.1 | Students can use their account cache offline before the first snapshot. Stored snapshots control access thereafter. `frontend/tests/courseAccess.test.ts`, `frontend/tests/studentCourses.test.tsx` and `frontend/tests/accessHydration.test.ts` cover upgrades, offline writes, revoked access and stale responses. |
| FR 2.1 and FR 2.2 | `frontend/tests/enrollmentRecovery.test.tsx` and `backend/tests/test_cohort_sync.py` verify retained work, review and retries. |
| FR 5.2 | `backend/tests/test_course_roster_postgres.py` checks overlapping membership across pages. `frontend/tests/assessmentReports.test.tsx` checks separate submission and grading counts. |
| FR 6.1 | Account creation and placement are separate. `backend/tests/test_first_password.py` verifies the first-login marker. `backend/tests/test_cohort_pilot.py` verifies bulk placement, transfers, overlapping grants and history. `frontend/tests/placementReview.test.tsx` verifies multi-course confirmation. |
| FR 7.1 | The [local restore](cohort-rehearsal.md#reconciliation-and-recovery) compared grants before and after recovery. `backend/tests/test_cohort_readiness_postgres.py` verifies comparison against a consistent snapshot. Repeat on an institutional backup. |
| FR 7.2 | Enforced access requires one authority. Delivering grants and revocations between paired servers remains G-3. |
