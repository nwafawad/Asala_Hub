# 02. Architecture

## Summary

Asala Hub is a **decoupled, local-first** system. The browser client is a full application with its own database (IndexedDB via Dexie.js) and keeps working with no network. The server is a FastAPI service over PostgreSQL 16 that acts as the authoritative store and arbiter of conflicts. The two meet at one narrow seam: the client's **transaction log** is pushed in batches to `POST /sync`, and read models are pulled back through ordinary REST `GET` endpoints.

The Compose stack runs four containers, `db`, `backend`, `frontend` and `db-backup`. The [hosted split](08-deployment.md#3-hosted-split-render--vercel) uses a separate backup runner.

## System context

```mermaid
flowchart TB
    subgraph Device["Client device (browser)"]
        UI["Next.js 15 / React 19 UI<br/>frontend/src/components"]
        CTX["React contexts<br/>Auth, Sync, I18n, Storage, Overlay"]
        DEX[("IndexedDB via Dexie 4<br/>AsalaHubDB for identity and session<br/>AsalaHubDB:user UUID for account data")]
        SW["Service worker<br/>frontend/public/sw.js"]
        CACHE[("Cache Storage<br/>asala-lms-v11, asala-audio-v1")]
        UI <--> CTX
        CTX <--> DEX
        SW <--> CACHE
    end

    subgraph Server["Docker host (cloud VM or campus PC)"]
        FE["frontend container<br/>Next.js :3000"]
        BE["backend container<br/>FastAPI + Uvicorn :8000"]
        PG[("db container<br/>PostgreSQL 16 :5432")]
        BK["db-backup container<br/>cron 02:00 UTC pg_dump"]
        VOL[("backups volume<br/>*.sql.gz + last_backup_status.json")]
        UP[("uploads volume<br/>module media")]
        BE <--> PG
        BK --> PG
        BK --> VOL
        BE -. reads status .-> VOL
        BE <--> UP
    end

    CLOUD["Central cloud backend<br/>CAMPUS_MODE=false"]

    Device -- "HTML/JS/CSS" --> FE
    CTX -- "REST JSON + Bearer/cookie JWT<br/>gzip POST /sync" --> BE
    CTX -- "Refresh course access and grades every 30 s" --> BE
    BE -- "If CAMPUS_MODE=true, POST /sync/campus to cloud" --> CLOUD
```

The browser calls the backend directly at `NEXT_PUBLIC_API_URL` (default `http://localhost:8000`). Next.js serves the UI. See `frontend/src/lib/api.ts`.

## Technology stack (as installed)

| Layer | Technology | Where declared |
| :--- | :--- | :--- |
| UI framework | Next.js 15.5.22 App Router, React 19.2.8, TypeScript 5.9.3 (strict) | `frontend/package-lock.json`, `frontend/tsconfig.json` |
| Styling | Tailwind CSS 4, `tw-animate-css`, `class-variance-authority`, `tailwind-merge`, `next-themes` | `frontend/package.json`, `frontend/src/app/globals.css` |
| UI primitives | Radix Dialog/Dropdown/Tooltip, `lucide-react` icons, `react-virtuoso` for long lists | `frontend/package.json` |
| Local DB | Dexie 4 over IndexedDB, per-account schema version 11 | `frontend/src/lib/db.ts` |
| HTTP client | Axios with auth and silent-refresh interceptors | `frontend/src/lib/api.ts` |
| Sanitisation | DOMPurify / isomorphic-dompurify | `frontend/src/lib/sanitize.ts` |
| Offline shell | **Hand-written** service worker (not Workbox / `next-pwa`) | `frontend/public/sw.js` |
| API framework | FastAPI, Uvicorn (`uvicorn[standard]`) | `backend/requirements.txt` |
| ORM / models | SQLModel on SQLAlchemy 2.0, Pydantic v2, `pydantic-settings` | `backend/requirements.txt` |
| Migrations | Alembic, linear revisions, run at container startup | `backend/alembic/versions/`, `backend/entrypoint.sh` |
| Auth | `python-jose` HS256 JWT, `bcrypt`, SHA-256 hashed refresh tokens | `backend/app/core/security.py` |
| Database | PostgreSQL 16 Alpine. Most tests use SQLite, with opt-in PostgreSQL tests for migrations and concurrency. | `docker-compose.yml`, `backend/tests/conftest.py`, `backend/tests/test_sync_postgres.py` |
| Media | FFmpeg subprocess (optional, falls back to placeholder) | `backend/app/services/media_service.py` |
| Containers | Docker multi-stage images, Compose dev and prod files | `backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose*.yml` |
| Hosted options | Render (backend, `render.yaml`), Vercel (frontend, `frontend/vercel.json`) | repo root, `frontend/` |

The compatible SQLModel, SQLAlchemy and FastAPI ranges are in `backend/requirements.txt`. See [testing](10-testing.md).

## Repository layout

```
asala_hub/
├── AGENTS.md                  # Rules and commands for AI agents (read first)
├── CLAUDE.md                  # Points Claude-based agents at AGENTS.md
├── README.md                  # Quick start + links into docs/
├── sprint_progress_report.md  # Historical Sprint 1-3 tracker (Jul-Aug 2026)
├── docker-compose.yml         # Dev stack: db, backend (reload), db-backup, frontend (next dev)
├── docker-compose.prod.yml    # Prod stack: standalone Next, uvicorn --workers 4, closed DB port
├── render.yaml                # Render blueprint for the backend only
├── .env.example               # Template for the root .env used by Compose
├── pyrightconfig.json         # Python type checking config
├── scripts/
│   ├── backup.sh              # pg_dump | gzip, status JSON, retention purge
│   └── restore.sh             # Restore a .sql or .sql.gz into Postgres
├── docs/                      # This documentation set
├── backend/
│   ├── Dockerfile, entrypoint.sh, requirements.txt, alembic.ini
│   ├── alembic/versions/      # linear migrations
│   ├── app/
│   │   ├── main.py            # App factory, middleware, /health, /healthz, routers, /uploads
│   │   ├── core/              # config, database, security, dependencies (RBAC), middleware, exceptions
│   │   ├── models/            # 17 SQLModel tables including cohort links, receipts and first sign-in
│   │   ├── schemas/           # Pydantic request/response DTOs
│   │   ├── crud/              # Queries, persistence and admin conflict resolution
│   │   ├── services/          # Accounts, placement, curriculum, submissions, sync, relay and media
│   │   ├── routers/           # auth, access, courses, modules, assignments, sync, admin, cohorts, media
│   │   └── scripts/           # Admin seeding, cohort inventory and readiness, campus queue recovery
│   └── tests/                 # SQLite tests plus isolated PostgreSQL migration and concurrency checks
└── frontend/
    ├── Dockerfile             # base → deps → dev | builder → runner (standalone)
    ├── next.config.ts         # reactStrictMode, output: 'standalone' (no PWA plugin)
    ├── public/sw.js, manifest.json
    └── src/
        ├── app/               # layout.tsx (providers), page.tsx (guests, students and educators), admin/page.tsx
        ├── components/        # landing/, shell/, auth/, student/, educator/, educator/studio/, admin/, ui/
        ├── context/           # AuthContext, SyncContext, I18nContext, StorageContext, OverlayContext
        ├── hooks/             # data hooks, drafts, idle timer, admin API
        ├── lib/               # db, api, crypto, compress, rehydrate, mappers, dictionary, ...
        └── types/             # API and admin DTO types
```

## Key architectural decisions

| # | Decision | Why | Consequence |
| :--- | :--- | :--- | :--- |
| AD-1 | **Client is the primary write path** for learning data. Students and educators write to IndexedDB first and enqueue a transaction log row. | Connectivity is the exception, not the rule. | Most domain writes reach the server only via `POST /sync`, not via REST `POST/PUT`. The REST write endpoints exist and are tested but the UI barely uses them. |
| AD-2 | Client sync accepts batches of typed transactions. | Heterogeneous writes travel together. | Unknown entities are rejected per item. |
| AD-3 | Database-backed idempotency and unique server sequences. | Retrying the same mutation is safe. | Sequence allocation and commit order may differ. |
| AD-4 | Educators grade a reviewed version. Graded work stays locked to students (BR-4). | Preserve the link between content and grade. | Only ungraded work can use the [BR-6 merge policy](06-sync-engine.md#conflict-policy). Changing an answer in admin review clears its grade unless explicitly regraded. |
| AD-5 | Short-lived access tokens and rotating refresh tokens. | Authenticated API requests can resume after rotation. | A bearer header takes precedence over the access cookie. |
| AD-6 | Compose runs migrations at boot and backs up PostgreSQL with a sidecar. | A campus can run the stack on a single host. | The Render and Vercel setup needs separate backup scheduling and receipt monitoring. |
| AD-7 | Campus mode uses the same image with `CAMPUS_MODE=true`. | The local server accepts work during WAN outages. | [One-way push](06-sync-engine.md#campus-mode-cloud-push) orders each submission by revision. A campus receipt confirms local acceptance only. |
| AD-8 | Administrators manage [cohort placement](cohorts.md) online. The server derives distinct student and course pairs in `backend/app/crud/enrollment.py`. | A learner can reach a course through several cohorts. | Removing one link preserves the other grants. Enforcement defaults to off and requires a single server authority because the campus relay does not replicate placements. |

## Runtime request paths

| Path | Mechanism |
| :--- | :--- |
| App shell | The service worker caches public shell assets and Next.js chunks. Pages load from the network first, with the cached shell as fallback. API reads bypass shared caches. |
| Login | Successful `POST /auth/login` returns the profile alongside the tokens. An outstanding first-login challenge requires `POST /auth/first-password` and a new login. [Older servers](07-api-reference.md#login-response-compatibility) require one extra profile request. |
| Reconnection | The [sync provider](06-sync-engine.md#reconnecting-with-queued-work) gates uploads on connectivity, session state and queue ownership. The browser can restore credentials without reopening the coursework database. |
| Session recovery | `AuthContext.tsx` uses the tab key and the sealed IndexedDB record to [restore a valid session](09-security.md#offline-login) on reload. |
| Course access | `GET /auth/me/course-access` returns a [complete account snapshot](06-sync-engine.md#refreshing-course-access). Only a verified snapshot in enforced mode can remove withdrawn material from the student cache. |
| Read data | `lib/rehydrate.ts` pages through courses, full modules and visible submissions while protecting local edits. |
| Course register | `lib/roster.ts` reads `GET /courses/{course_id}/roster` for an owned course and encrypts the complete register separately from submissions. |
| Write data | `lib/offline.ts` commits the snapshot and log together. `lib/sync.ts` sends due work and verifies receipts. |
| Grades to students | The provider polls `GET /assignments/my-submissions/metadata` every 30 seconds while online and enabled. It requests changed submissions through `GET /assignments/my-submissions/batch`. |
| Campus to cloud | The campus API stores a delivery record with each accepted submission, grade or admin decision. The relay waits for earlier revisions, then sends eligible work to `POST /sync/campus`. [Delivery checks](05-data-model.md#campus-decisions-and-failed-delivery) determine which rows can be acknowledged. |
| Admin | `hooks/useAdminApi.ts` calls `/admin/*` online. The dashboard, directory and user details offer retries after failed reads. |

## Cross-cutting concerns

- **Configuration:** backend `pydantic-settings` (`backend/app/core/config.py`), reads env and an optional `.env` in the working directory; frontend only `NEXT_PUBLIC_API_URL` (inlined at build time).
- **Errors:** domain exceptions (`backend/app/core/exceptions.py`) map to JSON `{"detail": "..."}`; the client turns them into strings with `extractErrorMessage` (`frontend/src/lib/api.ts`).
- **Logging:** backend logs every request with latency (`security_and_logging_middleware`); frontend uses `lib/debug.ts` and console.
- **i18n:** `lib/dictionary.ts` (`en` and `ar`), `I18nContext` sets `<html dir>`; the server reads the `asala_lang` cookie in `app/layout.tsx` so the first paint already has the right direction.
- **Compression:** gzip both ways (`GZipMiddleware` for responses over 500 B, `gzip_request_decompression_middleware` for request bodies). Submission snapshots in IndexedDB use AES-GCM.
