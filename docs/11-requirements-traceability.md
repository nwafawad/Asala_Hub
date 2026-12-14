# 11. Requirements Traceability

Maps every requirement in **SRS v3.0** (31 Jul 2026, sections 4 and 5) to code, tests and **current status as verified in the code on 14 Dec 2026**. This replaces the older table in the root README, which used pre-v3.0 numbering (FR 6.1 "Portfolio Studio", FR 7 "Marketplace") and marked everything 100%.

Status legend: ✅ implemented and tested · 🟡 implemented with known gaps · 🟠 partial / prototype · 🔴 not implemented or broken · ⚪ not verified (no test or measurement)

## Functional requirements

| ID | Requirement (SRS v3.0) | Priority | Backend | Frontend | Tests | Status | Notes / gaps |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| FR 1.1 | Local static asset caching: SW intercepts requests, shell loads from cache | High | n/a | `public/sw.js`, `ServiceWorkerRegister.tsx`, `SyncContext.tsx` | none | 🟡 | Hand-written SW, not Workbox. Cache-first after first visit; only 3 URLs pre-cached. SW needs a secure context (HTTPS) on campus LANs. P-1, P-2 |
| FR 1.2 | Offline course navigation of cached modules | High | `GET /courses/`, `/courses/{id}/modules` | `CourseBrowser.tsx`, `CourseDetail.tsx`, `ModuleViewerModal.tsx`, `lib/rehydrate.ts`, `lib/audioCache.ts` | `test_courses.py`, `test_modules.py` (server only) | ✅ | |
| FR 2.1 | Local IndexedDB write of student answers | High | n/a | `lib/db.ts`, `AssignmentWorkspace.tsx`, `useAssignmentDraft.ts` | none (client) | ✅ | Drafts compressed + encrypted |
| FR 2.2 | Unique timestamped transaction log per offline action | High | `transactionlog` table | `db.transactionLogs` (UUID `offlineId`) | `test_sync.py` | ✅ | |
| FR 3.1 | Network status detection and automatic sync | High | `GET /health` | `SyncContext.tsx`, `SyncIndicator.tsx` | none (client) | 🟡 | `online` event + manual + backoff timer. SW Background Sync never registered |
| FR 3.2 | Compressed flat JSON delta to FastAPI | High | `POST /sync`, gzip middleware | `SyncContext.tsx`, `lib/compress.ts` | `test_sync_gzipped_payload_accepted` | ✅ | gzip via `CompressionStream` (LZ is used for local drafts only) |
| FR 3.3 | Server conflict resolution, Last-Write-Wins by timestamps | High | `services/sync_service.py` | `SyncContext.tsx`, `AssignmentWorkspace.tsx` | 5 tests in `test_sync.py` | 🟡 | Implemented as arrival-order + version merge + educator-wins, not timestamp LWW. Submission identity bug G-6, FK mismatch G-7 |
| FR 4.1 | Automated interception of uploaded lecture video | Medium | `POST /courses/{cid}/modules/{mid}/media`, `media_service.py` | `MediaVariantPanel.tsx` (does not call upload) | `test_media.py` | 🟠 | Backend only; UI not wired to the endpoint. SRS marks partial |
| FR 4.2 | FFmpeg video → MP3 + Markdown transcript | Medium | `media_service.py` | `ModuleViewerModal.tsx` plays audio | `test_media.py` | 🟠 | FFmpeg not in image; placeholder MP3 and placeholder summary text; no transcript |
| FR 5.1 | Offline lesson, module and quiz authoring | High | `/sync` course/module branches; REST CRUD | `CourseBuilder.tsx`, `ModuleStudio.tsx`, `ModuleEditor.tsx`, `QuizBuilder.tsx`, `AssignmentStudio.tsx` | `test_sync_offline_course_and_module_authoring_educator` | 🟡 | No ownership check on sync upserts (S-6). Assignments authored as modules (G-5) |
| FR 5.2 | Educator grading saved locally and streamed to students via SSE | High | `PUT .../grade`, `/sync` GRADE_ASSIGNMENT, SSE `/assignments/my-submissions-stream` | `GradeBook.tsx`, `SubmissionGrader.tsx` | `test_assignments.py`, `test_sync_educator_grade_write_br4` | 🟡 | SSE exists but no client consumer; client polls a missing endpoint (G-2). Feedback not persisted (G-12) |
| FR 6.1 | Account lifecycle: create, CSV import, reset, suspend/reactivate, force logout | High | `routers/admin.py`, `crud/admin.py` | `components/admin/*`, `useAdminApi.ts` | `test_admin_user_management.py` | ✅ | Suspension not enforced on live access tokens (S-3) |
| FR 6.2 | Conflict list/resolve and audit trail review | Medium | `/admin/conflicts*`, `/admin/audit-events` | `AdminDashboardView.tsx` | `test_admin.py` | 🟡 | No conflict-resolution screen found in the admin UI; resolutions not audit-logged |
| FR 7.1 | Daily gzip `pg_dump`, retention, freshness on health endpoint | High | `/healthz`, `scripts/backup.sh`, `scripts/restore.sh` | admin health card | `test_backup_health.py` | ✅ | Stale backup only logs; off-host copy not automated |
| FR 7.2 | Campus mode periodic push to cloud | Medium | `campus_sync_service.py`, `main.py` lifespan | n/a | `test_campus_sync.py` | 🔴 | Tests pass with hand-made unsynced rows, but real rows are always written with `synced_at` set, so nothing is pushed (G-3) |

## Non-functional requirements

| ID | Requirement | Evidence in code | Measured? | Status | Notes |
| :--- | :--- | :--- | :--- | :---: | :--- |
| NFR 1 | IndexedDB data encrypted at rest with AES-GCM 256 / PBKDF2 310k; XSS isolation | `lib/crypto.ts`, `lib/sanitize.ts` | n/a | 🟡 | Only token and draft content encrypted; logs, cache and Web Storage token in plain text (S-7); offline login weakness (S-4) |
| NFR 2 | Server under 8 GB RAM | Four slim containers | No | ⚪ | No memory limits configured |
| NFR 3 | EN/AR switch under 200 ms, no layout breakage | `I18nContext.tsx`, `dictionary.ts`, cookie-driven `dir` | No | ⚪ | Recent commit `ae12249` fixed RTL layout issues |
| NFR 4 | PWA static cache under 20 MB | Standalone build, code splitting | No | ⚪ | Add a CI size check |
| NFR 5 | 500 concurrent sync requests without gateway timeouts | Sync endpoint, 4 workers, pool 20+10 | No | ⚪ | Likely bounded near ~120 concurrent DB-bound requests; needs load test |
| NFR 6 | 15% packet loss with exponential backoff, no lost rows | `SyncContext.tsx` backoff (2 s → 60 s, 5 tries), idempotent server | No | 🟡 | Logic present; never chaos-tested (Sprint 3 bug bash unchecked) |
| NFR 7 | `docker compose up` on cloud and campus, separate dev/prod configs | `docker-compose.yml`, `docker-compose.prod.yml`, Dockerfiles | Manual | 🟡 | Works; unpinned Python deps can break fresh builds (D-1) |

## Constraints and other SRS items

| Item | Status | Notes |
| :--- | :---: | :--- |
| Client memory under 256 MB (§2.5) | ⚪ | Not measured; audio buffers stored in IndexedDB as `ArrayBuffer` |
| IndexedDB up to 50 MB (§6.1) | 🟡 | Storage metrics panel; budget shown as 500 MB in `StorageContext` |
| 8 server tables (§6.1) | ✅ | Matches `backend/app/models` |
| WCAG AA | ⚪ | No audit or automated a11y tests |
| Documentation in English and Arabic | 🔴 | Docs are English only |
| Creative Marketplace / Portfolio | n/a | Descoped in v3.0. Nothing in code; keep it that way unless re-scoped |

## Business rules referenced in code

| Rule | Meaning | Code |
| :--- | :--- | :--- |
| BR-4 | Educator grade writes win; students cannot grade; graded submissions are frozen | `sync_service.py`, `schemas/sync.py` (`SubmissionContentPayload` has no grade) |
| BR-6 | Non-overlapping stale edits merge line-wise, overlapping ones become conflicts | `merge_submission_content` |
| BR-7 | At-rest encryption (cited in `crypto.ts` header) | `lib/crypto.ts` |
| FR-8, FR-13 to FR-20, NFR-11, NFR-13, NFR-16 | IDs from an older SRS numbering still cited in code comments and in `disaster-recovery.md` | Map them by meaning: FR-8 ≈ FR 4.2, FR-14/15/16/20 ≈ FR 2.2/3.2/3.3 and NFR 6, NFR-11 ≈ NFR 1, NFR-16 ≈ FR 7.1 |
