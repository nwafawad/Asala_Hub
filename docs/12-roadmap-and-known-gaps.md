# 12. Roadmap and Known Gaps

This is the working backlog for anyone (human or agent) picking up Asala Hub. Items are grouped by theme with stable IDs that other docs reference. When you fix one, delete it here and update [11-requirements-traceability.md](11-requirements-traceability.md).

All items below were found by reading the code at commit `9f847e3` (14 Dec 2026). Items marked *(verify)* are strongly suggested by the code but were not reproduced against a running PostgreSQL stack.

## Where the project is

- **Sprints 1 to 3 (13 Jul to 2 Aug 2026)** delivered the foundation, the offline sync engine, the grading loop, the admin console, backups and campus mode scaffolding. Sprint 3 stretch items were left open: media transcoding, i18n buffer, packet-loss bug bash, clean deploy plus backup demo video ([`sprint_progress_report.md`](../sprint_progress_report.md)).
- **After Sprint 3** commits focused on performance (Dexie indexes, memoisation, LZ compression, code-splitting the admin), Arabic RTL fixes and auth token synchronisation on account switch.
- **SRS v3.0** descoped the Creative Marketplace and realigned FR 6 and FR 7 with admin and operations.

## Recommended next phase: "pilot-ready"

Ordered so that each step unblocks the next.

```mermaid
flowchart LR
    P0["Phase 0<br/>Stabilise the build<br/>D-1, D-2, T-1"] --> P1["Phase 1<br/>Fix data integrity in sync<br/>G-5, G-6, G-7, G-8, G-9"]
    P1 --> P2["Phase 2<br/>Close security holes<br/>S-1…S-6"]
    P2 --> P3["Phase 3<br/>Complete the loops<br/>G-2, G-4, G-12, FR 6.2 UI"]
    P3 --> P4["Phase 4<br/>Prove the NFRs<br/>T-2…T-5"]
    P4 --> P5["Phase 5<br/>Campus mode + media<br/>G-3, M-1…M-3"]
```

## Build, dependencies and tooling (D)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| D-1 | `backend/requirements.txt` is unpinned; a fresh install breaks 39/43 tests (SQLModel naive datetimes, SQLAlchemy 2.1 `psycopg` default) | Pin exact versions (`sqlmodel==0.0.24`, `sqlalchemy>=2.0,<2.1`, `fastapi<0.116` known good) or commit a lock file |
| D-2 | No CI | GitHub Actions: backend pytest on Postgres service + `alembic upgrade head`; frontend `npm ci && npx tsc --noEmit && npm run lint && npm run build` |
| D-3 | `frontend/tsconfig.tsbuildinfo` is committed and changes on every type check | Remove from git, add to `.gitignore` |
| D-4 | `pytest` and `httpx` are in runtime `requirements.txt` | Split into `requirements-dev.txt` |
| D-5 | Python 3.11 is the target but nothing enforces it locally | Add `.python-version` / `pyproject.toml` |

## Sync and data integrity (G)

| ID | Issue | Where | Fix |
| :--- | :--- | :--- | :--- |
| G-2 | Client polls `GET /assignments/my-submissions` (404). SSE endpoint exists but is unused, so grades never reach students automatically | `SyncContext.tsx`, `rehydrate.ts`, `useDashboardData.ts`, `routers/assignments.py` | Add `GET /assignments/my-submissions` (and an educator list endpoint for GradeBook) and/or consume the SSE stream with `EventSource` (cookie auth) |
| G-3 | Campus push finds no rows (`synced_at` always set), forwards as the service user, env vars not wired | `campus_sync_service.py`, `sync_service.py`, Compose | Separate "applied locally" from "forwarded upstream" (e.g. `forwarded_at` column), forward with original `user_id`, add a service-account auth path, wire env vars, add cloud→campus pull |
| G-4 | No server→client delta pull; devices only see others' changes via full REST rehydrate of courses/modules | `crud/sync.py:get_sync_delta` exists, unused | Expose `GET /sync?since=<server_sequence>` filtered by what the user may see |
| G-5 | Two assignment models: `Assignment` table (REST, FK for submissions) vs `Module(content_type='assignment')` (UI and sync) | models, `CourseBuilder.tsx`, `sync_service.py` | Pick one. Simplest: make `Submission` reference `module.id` for module-assignments, or have sync create `Assignment` rows |
| G-6 | Submission id is `sub-<assignmentId>` → same server UUID for every student; server does not check submission owner | `AssignmentWorkspace.tsx`, `sync_service.py` | Per-student id; enforce `student_id == caller` on edit |
| G-7 *(verify)* | Submissions point at module ids; FK to `assignment.id` should fail on Postgres | as above | Resolved by G-5 |
| G-8 | Student `COMPLETE_MODULE` (`entity_type='module'`) is rejected by the RBAC branch; progress never syncs | `ModuleViewerModal.tsx`, `sync_service.py` | New `module_progress` entity and table |
| G-9 | `handleBatchSuccess` compares `entityType === 'Submission'`; logs use `'submission'`, so cached submissions stay `pending` | `SyncContext.tsx` | Case-insensitive compare |
| G-10 | `failed` logs are terminal; no automatic re-queue | `SyncContext.tsx`, `SyncQueueView.tsx` | Retry policy per error class; "retry" action |
| G-11 | Server sorts a batch by entity, not by client order | `sync_service.py` | Sort by `(entity, client order)` or keep input order within an entity |
| G-12 | `GradeUpdate.feedback` and GradeBook feedback are never stored | `schemas/assignments.py`, models | Add `feedback` column + migration |
| G-13 | `quiz_attempt` and `cohort_enrollment` transactions are accepted but only logged; cohorts exist only on one device | sync, `CohortRoster.tsx` | Decide whether cohorts/quiz attempts are server entities; add tables |
| G-14 | `client_timestamp` is not used for conflict decisions, unlike the SRS wording of LWW | `sync_service.py` | Either implement timestamp LWW for course/module edits or update the SRS to describe the version-based policy |

## Security (S)

See the full table with fixes in [09-security.md](09-security.md#known-weaknesses-prioritised). Must-fix before any real users: **S-1** (public admin registration), **S-2** (student → educator switch), **S-3** (suspension not enforced), **S-4** (offline login without password check), **S-6** (no ownership checks on sync upserts), **S-8/S-9** (default secrets, wildcard CORS on Render).

## PWA and frontend (P)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| P-1 | Only 3 URLs pre-cached; first offline load after install depends on what was visited | Generate a precache manifest at build time (Serwist / Workbox `injectManifest`), keep custom fetch logic |
| P-2 | Manifest only has a favicon; not installable on Android | Add 192/512 PNG and maskable icons |
| P-3 | Background Sync tag never registered | Call `registration.sync.register('asala-bg-sync')` when enqueueing, where supported |
| P-4 | SW registered twice | Keep one registration (`ServiceWorkerRegister`) |
| P-5 | No admin UI for conflict resolution (FR 6.2) although the API exists | Add a Conflicts view to the admin console |
| P-6 | No self-registration or "must change password" flow in the UI, though the API sets `must_change_password` | Add first-login password change |
| P-7 | Role inferred from email substrings (S-5) | Use server role |

## Media pipeline (M)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| M-1 | FFmpeg not installed in the backend image; failures produce a fake MP3 and still report success | Install FFmpeg; report real status in `media_variants` (`processing/ready/failed`) |
| M-2 | Summary is a fixed placeholder string; no transcript | Integrate a speech-to-text step (offline-capable model on campus, or a hosted API in cloud) |
| M-3 | Educator UI does not call the upload endpoint; no size/type limits | Wire `MediaVariantPanel` to `POST .../media`; validate uploads |

## Testing and NFR proof (T)

| ID | Work |
| :--- | :--- |
| T-1 | Run backend tests on Postgres with migrations (catches G-7) |
| T-2 | Contract tests that replay real frontend payloads through `/sync` |
| T-3 | Frontend unit tests (Vitest + fake-indexeddb) for SyncContext, crypto, compress, mappers |
| T-4 | Playwright offline E2E (submit offline → reconnect → server has it), with 15% loss via netem/Toxiproxy (NFR 6) |
| T-5 | k6/Locust 500 concurrent `/sync` (NFR 5); bundle size budget (NFR 4); RTL switch timing (NFR 3); memory profile (NFR 2, 256 MB client) |

## Documentation and housekeeping (H)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| H-1 | Arabic documentation required by the SRS does not exist | Translate at least the user-facing guides |
| H-2 | Code comments cite old requirement IDs (FR-8, FR-14..20, NFR-11, NFR-13, NFR-16) | Map per [11-requirements-traceability.md](11-requirements-traceability.md#business-rules-referenced-in-code) and update comments when touching files |
| H-3 | `sprint_progress_report.md` references the pre-refactor frontend layout | Kept as a historical record (banner added) |
| H-4 | No `LICENSE` file | Owner to choose a licence |

## Explicitly out of scope

- Creative Marketplace, Culture Creator, Portfolio Studio, payments (descoped in SRS v3.0).
- Native mobile apps (the PWA is the delivery vehicle).
