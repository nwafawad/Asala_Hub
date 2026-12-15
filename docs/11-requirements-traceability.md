# 11. Requirements Traceability

This matrix maps the functional and non-functional requirements in SRS v3.0 (31 July 2026, sections 4 and 5) to the code and [test inventory](10-testing.md) reviewed on 15 December 2026. See the [roadmap](12-roadmap-and-known-gaps.md) for open issues.

Status legend: ✅ implemented and tested · 🟡 implemented with known gaps · 🟠 partial / prototype · 🔴 not implemented or broken · ⚪ not verified (no test or measurement)

## Functional requirements

| ID | Requirement (SRS v3.0) | Priority | Backend | Frontend | Tests | Status | Notes / gaps |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| FR 1.1 | Offline shell | High | n/a | `public/sw.js`, `ServiceWorkerRegister.tsx` | `session.test.ts` | 🟡 | Private API caches excluded. Install icons added. Full shell precaching remains P-1. |
| FR 1.2 | Offline course navigation | High | `GET /courses/`, `/courses/{id}/modules/full` | `lib/rehydrate.ts`, `CourseBrowser.tsx` | `test_sync_integrity.py`, `sync.test.tsx` | 🟡 | Refresh preserves local edits. Download and evict controls only change flags (P-9). |
| FR 2.1 | Local IndexedDB answers | High | n/a | `lib/offline.ts`, `AssignmentWorkspace.tsx` | `sync.test.tsx` | ✅ | Encrypted draft and submission snapshots. |
| FR 2.2 | One timestamped mutation per action | High | `transactionlog` | `lib/offline.ts` | `test_sync_integrity.py`, `sync.test.tsx` | ✅ | Atomic cache and queue writes. |
| FR 3.1 | Automatic sync | High | `GET /health` | `SyncContext.tsx`, `lib/sync.ts` | `sync.test.tsx` | 🟡 | Active session, enqueue, due timer, reconnect and worker notifications. Device testing remains. |
| FR 3.2 | Compressed JSON batches | High | `POST /sync`, gzip middleware | `lib/sync.ts`, `lib/compress.ts` | `test_sync.py` | ✅ | Browser gzip when supported. |
| FR 3.3 | Server conflict resolution by timestamp | High | `services/sync_service.py` | `AssignmentWorkspace.tsx` | `test_sync_integrity.py`, `test_sync_postgres.py` | 🟡 | Version-based merge and grade locks. Timestamp policy remains G-14. |
| FR 4.1 | Automated interception of uploaded lecture video | Medium | `POST /courses/{cid}/modules/{mid}/media`, `media_service.py` | `MediaVariantPanel.tsx` (does not call upload) | `test_media.py` | 🟠 | Backend only; UI not wired to the endpoint. SRS marks partial |
| FR 4.2 | FFmpeg video → MP3 + Markdown transcript | Medium | `media_service.py` | `ModuleViewerModal.tsx` plays audio | `test_media.py` | 🟠 | FFmpeg not in image; placeholder MP3 and placeholder summary text; no transcript |
| FR 5.1 | Offline curriculum authoring | High | `/sync`, module mirrors | `CourseBuilder.tsx` | `test_sync_postgres.py`, `test_sync_integrity.py` | 🟡 | Owner checks and shared assignment UUIDs. Generation checks protect reused targets. Media upload remains separate. |
| FR 5.2 | Offline grading and student SSE | High | Grade sync, metadata and batch reads under `/assignments/my-submissions` | `SubmissionGrader.tsx`, `GradeBook.tsx`, `SyncContext.tsx` | `test_sync_integrity.py`, `test_sync_postgres.py`, `test_submission_polling.py`, `submissionPolling.test.ts` | 🟡 | The grader validates scores and preserves revision requests. Replacing an answer invalidates the previous grade. Students receive grades and feedback by checking metadata every 30 seconds and fetching changed work. |
| FR 6.1 | Account creation, CSV import, password reset, suspension, reactivation and forced logout | High | `routers/admin.py`, `crud/admin.py` | `components/admin/*`, `useAdminApi.ts` | `test_admin_user_management.py` | 🟡 | Account changes require server confirmation. Import replay withholds obsolete credentials. Suspension blocks protected requests and refresh. |
| FR 6.2 | Conflict list/resolve and audit trail review | Medium | `/admin/conflicts*`, `/admin/audit-events` | `AdminDashboardView.tsx` | `test_admin.py`, `test_submission_revisions.py` | 🟡 | Decisions match the reviewed transaction. The admin UI still lacks a conflict screen and resolutions have no separate audit event. |
| FR 7.1 | Daily `pg_dump`, retention, file or external receipt freshness | High | `/healthz`, `scripts/backup.sh`, `scripts/restore.sh` | Monitor `/healthz` outside the admin console | `test_backup_health.py` | 🟡 | Compose runs daily. Hosted deployments need a scheduled external runner and monitoring (B-1). |
| FR 7.2 | Campus push | Medium | `campus_sync_service.py`, `POST /sync/campus` | n/a | `test_campus_sync.py`, `test_campus_decisions.py` | 🟡 | Local paired tests cover out-of-order commits, REST grading, answer verification and delayed decisions. Live paired deployment remains unverified. |

## Non-functional requirements

| ID | Requirement | Evidence in code | Measured? | Status | Notes |
| :--- | :--- | :--- | :--- | :---: | :--- |
| NFR 1 | Encryption at rest and XSS isolation | `lib/crypto.ts`, `lib/tabSession.ts`, `lib/offline.ts`, `lib/sanitize.ts` | `sync.test.tsx`, `reload.test.tsx` | 🟡 | Protected submissions, logs and tokens. Remaining caches and PIN tracked in S-7. |
| NFR 2 | Server under 8 GB RAM | Four slim containers | No | ⚪ | No memory limits configured |
| NFR 3 | EN/AR switch under 200 ms, no layout breakage | `I18nContext.tsx`, `dictionary.ts`, cookie-driven `dir` | No timing test | ⚪ | The landing page and admin navigation support RTL. Other screens still contain English literals (P-8). |
| NFR 4 | PWA static cache under 20 MB | Standalone build, code splitting | No | ⚪ | Add a CI size check |
| NFR 5 | 500 concurrent sync requests without gateway timeouts | Sync endpoint, 4 workers, pool 20+10 | [Local ASGI test](sync-resilience.md) | 🟡 | 500 concurrent requests on PostgreSQL. Production gateway remains untested. |
| NFR 6 | 15% packet loss and recovery | Durable retries, 2–60 seconds, idempotent receipts | 75 of 500 replies withheld | 🟡 | All replayed once. Physical network impairment remains untested. |
| NFR 7 | Cloud and campus deployment | Both Compose files | Manual | 🟡 | Repeat a clean paired deployment before rollout. |

## Constraints and other SRS items

| Item | Status | Notes |
| :--- | :---: | :--- |
| Client memory under 256 MB (§2.5) | ⚪ | Not measured; audio buffers stored in IndexedDB as `ArrayBuffer` |
| IndexedDB up to 50 MB (§6.1) | 🟡 | `StorageContext.tsx` uses a 500 MB budget cap for [warnings](03-frontend.md#storage-warnings-and-local-data). It does not enforce a 50 MB allocation limit. |
| 8 server tables (§6.1) | 🟡 | The [data model](05-data-model.md) has twelve application tables including `backup_status`, `submissionconflict`, `curriculumdeletion` and `importreceipt` (G-16). |
| WCAG AA | ⚪ | [Landing checks](10-testing.md#landing-page-checks) cover a subset of interactions. Keyboard access and focus management gaps remain (P-15). |
| Documentation in English and Arabic | 🔴 | Docs are English only |
| Creative Marketplace / Portfolio | n/a | Descoped in v3.0. Nothing in code; keep it that way unless re-scoped |

## Business rules referenced in code

| Rule | Meaning | Code |
| :--- | :--- | :--- |
| BR-4 | Educator grade writes win; students cannot grade; graded submissions are frozen | `sync_service.py`, `schemas/sync.py` (`SubmissionContentPayload` has no grade) |
| BR-6 | Non-overlapping stale edits merge line-wise, overlapping ones become conflicts | `merge_submission_content` |
| BR-7 | At-rest encryption (cited in `crypto.ts` header) | `lib/crypto.ts` |
| FR-8, FR-13 to FR-20, NFR-11, NFR-13, NFR-16 | IDs from an older SRS numbering still cited in code comments and in `disaster-recovery.md` | Map them by meaning: FR-8 ≈ FR 4.2, FR-14/15/16/20 ≈ FR 2.2/3.2/3.3 and NFR 6, NFR-11 ≈ NFR 1, NFR-16 ≈ FR 7.1 |
