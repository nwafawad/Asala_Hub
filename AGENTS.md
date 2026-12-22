# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository. Read this file first, then the doc for the area you are changing in [`docs/`](docs/README.md).

## What this project is

Asala Hub is an **offline-first LMS** for Sudanese institutions disrupted by conflict. Students and educators work in a Next.js PWA that stores everything in IndexedDB and queues every mutation in a transaction log; a FastAPI + PostgreSQL backend accepts those logs in batches at `POST /sync` and is the source of truth. Admins manage users, conflicts, backups and health. Requirements baseline: SRS v3.0 (31 Jul 2026), summarised in [docs/01-product-overview.md](docs/01-product-overview.md).

Current phase: MVP built (Sprints 1 to 3); next is **pilot hardening**. The prioritised backlog with stable IDs is [docs/12-roadmap-and-known-gaps.md](docs/12-roadmap-and-known-gaps.md). Check it before starting work so you do not rediscover a known issue, and update it when you fix one.

## Map

| Path | What |
| :--- | :--- |
| `backend/app/main.py` | FastAPI app, middleware, `/health`, `/healthz`, router registration |
| `backend/app/core/` | settings, DB engine, JWT/bcrypt, RBAC dependencies, middleware, exceptions |
| `backend/app/models/` | 17 SQLModel tables |
| `backend/app/schemas/` | Pydantic DTOs (`sync.py` is the sync wire contract) |
| `backend/app/crud/` | data access |
| `backend/app/services/sync_service.py` | **sync engine**: idempotency, sequences, batch processing |
| `backend/app/services/submission_service.py` | REST and sync grading, submission revisions, BR-4/BR-6 |
| `backend/app/services/cohorts.py`, `backend/app/crud/enrollment.py` | Placement previews, atomic changes and course grants |
| `backend/app/services/curriculum_service.py` | Module and assignment identity and lifecycle |
| `backend/app/routers/` | `auth`, `access`, `courses`, `modules`, `assignments`, `sync`, `admin`, `cohorts` and mode-dependent `media` (no `/api/v1` prefix) |
| `backend/alembic/versions/` | linear migrations |
| `backend/tests/` | SQLite fixtures plus opt-in migrated PostgreSQL tests |
| `frontend/src/context/SyncContext.tsx`, `frontend/src/lib/sync.ts`, `frontend/src/lib/offline.ts` | Client scheduling, receipts, encrypted storage and retry |
| `frontend/src/context/AuthContext.tsx` | online/offline login, encrypted session, PIN re-auth |
| `frontend/src/lib/db.ts` | Account-scoped Dexie schema (version 11) |
| `frontend/src/lib/courseAccess.ts`, `frontend/src/lib/enrollmentRecovery.ts` | Verified course access, retained notes and reviewed retries |
| `frontend/src/lib/api.ts` | Axios client, auth + silent refresh |
| `frontend/src/lib/dictionary.ts` | all UI strings, `en` and `ar` |
| `frontend/public/sw.js` | hand-written service worker |
| `scripts/backup.sh`, `scripts/restore.sh` | DB backup/restore |
| `docker-compose.yml`, `docker-compose.prod.yml`, `render.yaml` | deployment |

## Commands

```bash
# Full stack
cp .env.example .env && docker compose up -d --build
docker compose exec backend python -m app.scripts.seed_admin   # admin@asalahub.org / AdminPassword123!

# Backend
cd backend
pip install -r requirements.txt
PYTHONPATH=. pytest -q                       # Set ASALA_TEST_POSTGRES_URL for migration tests
alembic revision --autogenerate -m "msg"     # after model changes; review the file

# Frontend
cd frontend
npm ci
npm test
npx tsc --noEmit --incremental false        # must stay clean
npm run lint
npm run dev
```

Running `npx tsc` rewrites `frontend/tsconfig.tsbuildinfo`, which is tracked; do not commit that change.

## Rules

1. **Code is the truth.** When code and SRS disagree, document the code and record the gap in `docs/12-roadmap-and-known-gaps.md`. Do not "fix" docs to match the SRS if the code does something else.
2. **Do not rebuild descoped features** (Creative Marketplace, Culture Creator, Portfolio Studio, payments) unless the owner re-scopes them.
3. **Offline first.** Any new student or educator write must work offline: write to Dexie and enqueue a `transactionLogs` row in the same handler, then handle that `entity_type` in `sync_service.py` with explicit RBAC and ownership checks. Follow [docs/06-sync-engine.md#extending-the-protocol](docs/06-sync-engine.md#extending-the-protocol).
4. **Keep both sides of the sync contract in step.** If a payload changes shape, bump `CURRENT_SCHEMA_VERSION` in both `backend/app/schemas/sync.py` and `frontend/src/types/api.ts` and upgrade old shapes in `normalize_payload`.
5. **Schema changes** need an Alembic migration (server) and a new Dexie `version(n)` block that repeats every store (client). Never edit an existing migration or Dexie version block.
6. **Every endpoint gets a guard** (`require_role`, `require_admin`, `get_valid_course_for_educator`) and a test.
7. **Raise `DomainException` subclasses**, not `HTTPException`, in backend code.
8. **i18n:** put user-visible strings in `frontend/src/lib/dictionary.ts` for both `en` and `ar`. Keep longer Help, tour and admin overview text in the typed bilingual modules `frontend/src/lib/helpContent.ts`, `frontend/src/lib/tourContent.ts` and `frontend/src/lib/platformContent.ts`. Import these only from signed-in code so the public page stays small. Use logical CSS (`ms-`, `me-`, `ps-`, `start-`) so RTL works.
9. **Security:** never log tokens or passwords; never weaken RBAC to make a UI work; sanitise educator HTML with `lib/sanitize.ts`; encrypt any new sensitive IndexedDB field with `lib/crypto.ts`.
10. **Timestamps** on the server are naive UTC via `get_naive_utc_now()`; keep it consistent.
11. **Docs:** update the relevant file in `docs/` in the same change. Cite repo-relative paths.

## Traps (read before debugging)

- Routes have **no `/api/v1` prefix**, whatever older text says.
- `GET /assignments/my-submissions` returns the current student’s work or submissions to the educator’s courses.
- Assignment modules and graded quizzes share an ID with their `Assignment` row. Use `submissionId` from `frontend/src/lib/offline.ts` for new student work. Sync v4 carries assessment generations and merge corrections. Keep version 0 for new submissions and positive reviewed revisions for edits. Preserve queued v1, v2 and v3 transactions.
- Keep unowned legacy v7 rows isolated. New writes go through the active account’s encrypted queue.
- Student completion, quiz attempts and legacy roster events are log-only. Admin placement uses the [cohort service](docs/cohorts.md). Keep enforcement off until the [pilot runbook](docs/cohort-pilot.md) checks pass.
- Campus forwarding requires a paired service secret and a cloud `/sync/campus` endpoint.
- SQLite fixtures use `create_all`. The PostgreSQL suites exercise migrations and PostgreSQL locking.
- Use the account role for routing, including during offline login. Prefer `LoginResponse.user` and keep `GET /auth/me` as the fallback for older campus servers.
- Preserve the active account store and encryption key during [sync sign-in](docs/06-sync-engine.md#reconnecting-with-queued-work). A PIN only unlocks local work. Test expiry, reconnect and account changes before changing credentials or queue scheduling.
- The seed script creates only the admin, with password `AdminPassword123!`.
- FFmpeg is not in the backend image; media "transcoding" writes a placeholder file and still reports success.

## Git

- Default branch `main`. Keep commits focused and use conventional prefixes seen in history (`feat`, `fix`, `perf`, `docs`, `chore`) with a scope, e.g. `fix(sync): ...`.
- Do not commit `.env`, `backups/`, `backend/uploads/`, `node_modules/`, or `tsconfig.tsbuildinfo` changes.
