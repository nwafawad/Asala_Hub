# Asala Hub: Offline-First Learning for Disrupted Institutions

Asala Hub is an offline-first learning management system for Sudanese educational institutions disrupted by conflict. Students can revisit cached lessons, take quizzes and draft assignments in the Progressive Web App. Submitting offline queues work on that device. A matching server receipt confirms delivery. Educators can author and grade offline. An open, unlocked app resumes sync when it reconnects with a usable server session. Administrators manage accounts and review recent activity online.

- **Requirements baseline:** SRS v3.0 (31 Jul 2026) by Nawaf Ahmed, African Leadership University.
- **Status** — Pilot hardening. The [backend review and re-audit](docs/backend-hardening.md) cover the fixes merged on 14–15 December 2026, verification results and remaining [pilot work](docs/12-roadmap-and-known-gaps.md).

## Documentation

Start with the [documentation index](docs/README.md). AI agents should also read [AGENTS.md](AGENTS.md).

## Using the app

- Guests see the bilingual [landing page](docs/03-frontend.md#public-landing-page) at `/`. Use `/#sign-in` to go directly to the login form.
- Sign in online first and open the lessons you will need. A valid session can resume when you reload the same tab. A fresh tab without the session key requires your password. When you reconnect, keep the app open and unlocked. If the header shows **Sign in to sync**, enter the same account’s password without leaving your work. See [getting back online with saved work](docs/sign-in-and-sync.md).
- Students start in Courses and educators in Curriculum. A receipt confirms acceptance by the receiving server. A campus server forwards work to the cloud separately. See [assignments and grading](docs/03-frontend.md#assignments-and-grading).
- Cohort management is **off by default**. In `prepare`, an administrator can [assign several courses to a cohort](docs/cohorts.md#assigning-several-courses-to-one-cohort) and educators can check their registers while the catalog stays open. Only `enforce` restricts access. Keep enforcement disabled until the [pilot checks](docs/cohort-pilot.md) pass.
- Administrators use [the online console](docs/03-frontend.md#admin-console) at `/admin`. Conflict resolution and backup monitoring use the API.

## Contributor guides

| Topic | Doc |
| :--- | :--- |
| Product, users, scope | [docs/01-product-overview.md](docs/01-product-overview.md) |
| Architecture and repo layout | [docs/02-architecture.md](docs/02-architecture.md) |
| Frontend (Next.js PWA, Dexie, service worker) | [docs/03-frontend.md](docs/03-frontend.md) |
| Backend (FastAPI, RBAC, SSE, media) | [docs/04-backend.md](docs/04-backend.md) |
| Data model (PostgreSQL + IndexedDB, ER diagram) | [docs/05-data-model.md](docs/05-data-model.md) |
| Sync engine and conflict resolution | [docs/06-sync-engine.md](docs/06-sync-engine.md) |
| API reference | [docs/07-api-reference.md](docs/07-api-reference.md) |
| Student placement and course registers | [Cohort guide](docs/cohorts.md), [pilot runbook](docs/cohort-pilot.md) and [local rehearsal](docs/cohort-rehearsal.md) |
| Deployment, campus mode, backups | [docs/08-deployment.md](docs/08-deployment.md) |
| Security model and known weaknesses | [docs/09-security.md](docs/09-security.md) |
| Testing | [docs/10-testing.md](docs/10-testing.md) |
| SRS requirements traceability | [docs/11-requirements-traceability.md](docs/11-requirements-traceability.md) |
| Roadmap and known gaps | [docs/12-roadmap-and-known-gaps.md](docs/12-roadmap-and-known-gaps.md) |
| Disaster recovery runbook | [docs/disaster-recovery.md](docs/disaster-recovery.md) |

## Architecture at a glance

```mermaid
flowchart LR
    subgraph Browser["Browser (PWA)"]
        UI[Next.js 15 / React 19] --> DX[(IndexedDB via Dexie)]
        UI --> SW[Service worker]
        DX --> SC[SyncContext queue]
    end
    SC -- "gzip POST /sync" --> API[FastAPI :8000]
    UI -- "REST + JWT" --> API
    API --> PG[(PostgreSQL 16)]
    BK[db-backup sidecar<br/>daily pg_dump] --> PG
    API -. "CAMPUS_MODE push" .-> CLOUD[Cloud backend]
```

Four Docker containers: `db`, `backend`, `frontend`, `db-backup`. Details in [docs/02-architecture.md](docs/02-architecture.md).

## Technology stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | Next.js 15 (App Router), React 19, TypeScript 5.9, Tailwind CSS 4, Radix UI, Lucide |
| Offline storage | Dexie.js 4 (IndexedDB), transaction-log queue, AES-GCM encrypted drafts |
| PWA | Hand-written service worker (`frontend/public/sw.js`), web app manifest |
| Backend | FastAPI, Python 3.11, Uvicorn, SQLModel / SQLAlchemy 2.0, Pydantic v2 |
| Database | PostgreSQL 16 (Alpine), Alembic migrations (run automatically at container start) |
| Auth | JWT (python-jose, HS256) in HttpOnly cookies or Bearer header, bcrypt, rotating refresh tokens |
| Testing | Pytest and HTTPX, migration and concurrency tests on PostgreSQL, Vitest and fake IndexedDB |
| Ops | Docker Compose (dev and prod), daily `pg_dump` sidecar with 14-day retention, Render/Vercel configs |

## Quick start (Docker)

Prerequisites: Docker Engine 24+ with Compose v2.

```bash
git clone https://github.com/nwafawad/Asala_Hub.git asala_hub
cd asala_hub
cp .env.example .env
docker compose up -d --build
docker compose exec backend python -m app.scripts.seed_admin
```

| URL | What |
| :--- | :--- |
| http://localhost:3000 | App |
| http://localhost:8000/docs | Swagger API docs |
| http://localhost:8000/healthz | Readiness (DB + backup freshness) |

The local seed script creates one admin with development defaults `admin@asalahub.org` / `AdminPassword123!`. It leaves an existing admin unchanged and stops if the address belongs to another role. Create educators and students from the admin console. For a public deployment, follow the [production provisioning instructions](docs/08-deployment.md#2-production-on-a-single-host).

Stop with `docker compose down` (add `-v` to delete the database volume).

## Local development without Docker

```bash
# Backend (needs PostgreSQL 16 with a database named asalahub)
cd backend
python3.11 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/asalahub
export JWT_SECRET_KEY=change-me
alembic upgrade head
python -m app.scripts.seed_admin
uvicorn app.main:app --reload --port 8000

# Frontend, in a second terminal from the repository root
cd frontend
npm ci
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev
```

For an existing installation, follow the [sync upgrade checklist](docs/08-deployment.md#upgrading-the-sync-engine) before switching clients. Older shared queues are preserved separately for owner verification.

## Environment variables

Copy `.env.example` to `.env`. The main variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `postgres` / `postgres` / `asalahub` | Database credentials (also used by the backup sidecar) |
| `DATABASE_URL` | `postgresql://postgres:postgres@db:5432/asalahub` | Use `localhost` instead of `db` outside Docker |
| `ENVIRONMENT` | `development` | `production` forces Secure cookies |
| `ALLOWED_HOSTS` | `http://localhost:3000,http://127.0.0.1:3000` | CORS origins (never `*` in production) |
| `JWT_SECRET_KEY` | placeholder | **Must** be set to a strong secret in production |
| `COHORT_MODE` | `off` | Server-wide [placement and access policy](docs/cohorts.md#rollout-contract). A paired campus deployment cannot use `enforce`. |
| `CAMPUS_MODE` | `false` | Start the on-campus to cloud push loop |
| `CLOUD_SYNC_ENDPOINT` / `CAMPUS_SERVICE_ACCOUNT_TOKEN` | local relay URL / empty | Configure the cloud `/sync/campus` URL and paired backend secret before using campus push |
| `AUTO_SEED` | `false` | Run the admin seeder on every container start |
| `RETENTION_DAYS` | `14` | Days of backups to keep |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Backend URL as seen by the browser (build-time for production images) |

The complete list, including campus-mode and tuning variables, is in [docs/08-deployment.md](docs/08-deployment.md#environment-variables).

## API overview

Routes have **no `/api/v1` prefix**.

| Prefix | Purpose |
| :--- | :--- |
| `/auth/*` | Student registration, login, first-password challenges, refresh, logout, profile and course access snapshots |
| `/courses/*` | Course management and the read-only register for each course owner and administrators |
| `/courses/{id}/modules/*` | module CRUD and media upload |
| `/uploads/modules/*` | Public files in `off` and `prepare`. Course access checks apply in `enforce`. |
| `/courses/{id}/assignments/*`, `/assignments/*` | Assignment CRUD, grading, metadata polls, changed submissions and an optional SSE stream |
| `/sync` | Offline batch processing and a separately authenticated `/sync/campus` relay |
| `/admin/*` | Users, CSV import, cohort mode, placement review and confirmation, audit trail, conflicts and health |
| `/health`, `/healthz` | liveness, readiness |

Endpoint-level reference: [docs/07-api-reference.md](docs/07-api-reference.md).

## Testing

```bash
(cd backend && PYTHONPATH=. pytest -q)
(cd frontend && npm test && npx tsc --noEmit --incremental false && npm run lint)
```

These quick checks can skip PostgreSQL tests. Follow [the full test setup](docs/10-testing.md#running-the-suites) for migrations, locking, campus delivery, restore and the frontend production build. A successful lint run can skip TypeScript files (P-17).

## Production, backups and campus mode

Complete the [production settings checklist](docs/08-deployment.md#2-production-on-a-single-host) before startup. For an existing deployment, follow the [upgrade order](docs/08-deployment.md#upgrading-the-sync-engine).

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Production uses the Next.js standalone image, four Uvicorn workers, a private database port and named volumes. The backup sidecar runs `pg_dump` daily at 02:00 UTC. Follow the [staged restore procedure](docs/disaster-recovery.md#before-restoring-a-compose-backup) using the checkout that matches the backup.

For [campus deployments](docs/08-deployment.md#campus-lan-server), configure exact HTTPS origins and pair the two servers. Upgrade the cloud receiver first, then the campus relay, then clients. Sync v4 and Dexie 11 preserve older queued work. The one-way relay does not distribute cohort placements or withdrawals.

## SRS traceability summary

| Requirement | Status |
| :--- | :--- |
| FR 1 Offline content delivery | Cached content works offline. First loads and uncached media still need a connection. |
| FR 2 Local assessment staging | Implemented |
| FR 3 Automated sync and conflict resolution | Account-specific encrypted queues, verified receipts and version-based conflicts |
| FR 4 Media transcoding | Prototype (backend only, FFmpeg not packaged) |
| FR 5 Asynchronous curriculum and grading | Grade and feedback updates use polling |
| FR 6 Admin user and access management | Online account actions, optional cohort placement and audit summaries. Conflict resolution is API-only. |
| FR 7 Backups, health and campus mode | Backups and one-way campus push with explicit pairing |
| NFR 1 to 7 | Pilot measurements and security fixes remain open. See the [test inventory](docs/10-testing.md) and [known gaps](docs/12-roadmap-and-known-gaps.md). |

Full matrix with file references and evidence: [docs/11-requirements-traceability.md](docs/11-requirements-traceability.md). The Creative Marketplace and Portfolio features from earlier SRS versions were descoped in v3.0.

## Project history

- [Sprints 1–3](sprint_progress_report.md) cover the July–August 2026 MVP.
- [Backend hardening and re-audit](docs/backend-hardening.md) cover PRs #14–31, the regression results and the December 2026 rollout checklist.
