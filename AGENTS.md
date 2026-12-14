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
| `backend/app/models/` | 8 SQLModel tables |
| `backend/app/schemas/` | Pydantic DTOs (`sync.py` is the sync wire contract) |
| `backend/app/crud/` | data access |
| `backend/app/services/sync_service.py` | **sync engine**: idempotency, sequences, BR-4/BR-6 |
| `backend/app/routers/` | `auth`, `courses`, `modules`, `assignments`, `sync`, `admin` (no `/api/v1` prefix) |
| `backend/alembic/versions/` | 9 linear migrations |
| `backend/tests/` | 43 pytest tests on in-memory SQLite |
| `frontend/src/context/SyncContext.tsx` | **client sync engine**: triggers, batching, gzip, backoff |
| `frontend/src/context/AuthContext.tsx` | online/offline login, encrypted session, PIN re-auth |
| `frontend/src/lib/db.ts` | Dexie schema (version 7) |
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
pip install -r requirements.txt "sqlmodel==0.0.24" "sqlalchemy<2.1" "fastapi<0.116"   # pins needed until D-1 is fixed
PYTHONPATH=. pytest -q                       # expect 43 passed
alembic revision --autogenerate -m "msg"     # after model changes; review the file

# Frontend
cd frontend
npm ci
npx tsc --noEmit                             # must stay clean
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
8. **i18n:** every user-visible string goes in `frontend/src/lib/dictionary.ts` for both `en` and `ar`. Use logical CSS (`ms-`, `me-`, `ps-`, `start-`) so RTL works.
9. **Security:** never log tokens or passwords; never weaken RBAC to make a UI work; sanitise educator HTML with `lib/sanitize.ts`; encrypt any new sensitive IndexedDB field with `lib/crypto.ts`.
10. **Timestamps** on the server are naive UTC via `get_naive_utc_now()`; keep it consistent.
11. **Docs:** update the relevant file in `docs/` in the same change. Cite repo-relative paths.

## Traps (read before debugging)

- Routes have **no `/api/v1` prefix**, whatever older text says.
- `GET /assignments/my-submissions` is called by the frontend but does not exist (G-2).
- The UI's "assignments" are `Module` rows with `content_type='assignment'`; the `Assignment` table is a separate REST-only model (G-5).
- Submission ids from the workspace are `sub-<assignmentId>` and collide across students (G-6).
- Student `COMPLETE_MODULE` sync transactions are rejected by RBAC (G-8).
- Campus mode push never finds rows to send (G-3).
- Tests run on SQLite with `create_all`; they do not enforce FKs or run migrations.
- `isEducatorUser()` treats emails containing `educator`/`prof`/`teacher` as educators in the UI.
- The seed script creates only the admin, with password `AdminPassword123!`.
- FFmpeg is not in the backend image; media "transcoding" writes a placeholder file and still reports success.

## Git

- Default branch `main`. Keep commits focused and use conventional prefixes seen in history (`feat`, `fix`, `perf`, `docs`, `chore`) with a scope, e.g. `fix(sync): ...`.
- Do not commit `.env`, `backups/`, `backend/uploads/`, `node_modules/`, or `tsconfig.tsbuildinfo` changes.
