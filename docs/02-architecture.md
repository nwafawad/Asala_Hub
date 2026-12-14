# 02. Architecture

## Summary

Asala Hub is a **decoupled, local-first** system. The browser client is a full application with its own database (IndexedDB via Dexie.js) and keeps working with no network. The server is a FastAPI service over PostgreSQL 16 that acts as the authoritative store and arbiter of conflicts. The two meet at one narrow seam: the client's **transaction log** is pushed in batches to `POST /sync`, and read models are pulled back through ordinary REST `GET` endpoints.

Everything server-side runs as four Docker containers: `db`, `backend`, `frontend` and `db-backup`.

## System context

```mermaid
flowchart TB
    subgraph Device["Client device (browser)"]
        UI["Next.js 15 / React 19 UI<br/>frontend/src/components"]
        CTX["React contexts<br/>Auth, Sync, I18n, Storage, Overlay"]
        DEX[("IndexedDB 'AsalaHubDB'<br/>Dexie 4: frontend/src/lib/db.ts")]
        SW["Service worker<br/>frontend/public/sw.js"]
        CACHE[("Cache Storage<br/>asala-lms-v1, asala-audio-v1")]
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

    CLOUD["Central cloud backend<br/>(only when CAMPUS_MODE=true)"]

    Device -- "HTML/JS/CSS" --> FE
    CTX -- "REST JSON + Bearer/cookie JWT<br/>gzip POST /sync" --> BE
    BE -- "SSE /assignments/my-submissions-stream" --> CTX
    BE -- "campus push: POST {CLOUD_SYNC_ENDPOINT}" --> CLOUD
```

Note that the browser talks to the backend **directly** on `NEXT_PUBLIC_API_URL` (default `http://localhost:8000`). The Next.js server only serves the UI; it does not proxy API calls (`frontend/src/lib/api.ts`). The old README diagram showing an "Nginx" hop does not match any file in the repo.

## Technology stack (as installed)

| Layer | Technology | Where declared |
| :--- | :--- | :--- |
| UI framework | Next.js `^15.2` App Router, React 19, TypeScript 5.7 (strict) | `frontend/package.json`, `frontend/tsconfig.json` |
| Styling | Tailwind CSS 4, `tw-animate-css`, `class-variance-authority`, `tailwind-merge`, `next-themes` | `frontend/package.json`, `frontend/src/app/globals.css` |
| UI primitives | Radix Dialog/Dropdown/Tooltip, `lucide-react` icons, `react-virtuoso` for long lists | `frontend/package.json` |
| Local DB | Dexie 4 over IndexedDB, schema version 7 | `frontend/src/lib/db.ts` |
| HTTP client | Axios with auth and silent-refresh interceptors | `frontend/src/lib/api.ts` |
| Sanitisation | DOMPurify / isomorphic-dompurify | `frontend/src/lib/sanitize.ts` |
| Offline shell | **Hand-written** service worker (not Workbox / `next-pwa`) | `frontend/public/sw.js` |
| API framework | FastAPI, Uvicorn (`uvicorn[standard]`) | `backend/requirements.txt` |
| ORM / models | SQLModel on SQLAlchemy 2.0, Pydantic v2, `pydantic-settings` | `backend/requirements.txt` |
| Migrations | Alembic, 9 revisions, auto-run at container start | `backend/alembic/versions/`, `backend/entrypoint.sh` |
| Auth | `python-jose` HS256 JWT, `bcrypt`, SHA-256 hashed refresh tokens | `backend/app/core/security.py` |
| Database | PostgreSQL 16 Alpine (SQLite in-memory for tests) | `docker-compose.yml`, `backend/tests/conftest.py` |
| Media | FFmpeg subprocess (optional, falls back to placeholder) | `backend/app/services/media_service.py` |
| Containers | Docker multi-stage images, Compose dev and prod files | `backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose*.yml` |
| Hosted options | Render (backend, `render.yaml`), Vercel (frontend, `frontend/vercel.json`) | repo root, `frontend/` |

> **Dependency pinning warning.** `backend/requirements.txt` uses only `>=` bounds. A fresh install on 14 Dec 2026 resolved SQLAlchemy 2.1 / SQLModel 0.0.50 and **39 of 43 tests errored** (naive datetimes rejected, `postgresql://` now defaulting to the `psycopg` v3 driver). Pinning `sqlmodel==0.0.24`, `sqlalchemy<2.1`, `fastapi<0.116` makes all 43 pass. See [10-testing.md](10-testing.md).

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
│   ├── alembic/versions/      # 9 linear migrations (16da51baf570 → h6c27d89012f)
│   ├── app/
│   │   ├── main.py            # App factory, middleware, /health, /healthz, routers, /uploads
│   │   ├── core/              # config, database, security, dependencies (RBAC), middleware, exceptions
│   │   ├── models/            # SQLModel tables (8)
│   │   ├── schemas/           # Pydantic request/response DTOs
│   │   ├── crud/              # Pure data-access functions
│   │   ├── services/          # sync, auth, media, campus_sync business logic
│   │   ├── routers/           # auth, courses, modules, assignments, sync, admin
│   │   └── scripts/seed_admin.py
│   └── tests/                 # 43 pytest tests over in-memory SQLite
└── frontend/
    ├── Dockerfile             # base → deps → dev | builder → runner (standalone)
    ├── next.config.ts         # reactStrictMode, output: 'standalone' (no PWA plugin)
    ├── public/sw.js, manifest.json
    └── src/
        ├── app/               # layout.tsx (providers), page.tsx (student/educator), admin/page.tsx
        ├── components/        # shell/, auth/, student/, educator/, educator/studio/, admin/, ui/
        ├── context/           # AuthContext, SyncContext, I18nContext, StorageContext, OverlayContext
        ├── hooks/             # data hooks, drafts, idle timer, admin API
        ├── lib/               # db, api, crypto, compress, rehydrate, mappers, dictionary, ...
        └── types/             # API and admin DTO types
```

## Key architectural decisions

| # | Decision | Why | Consequence |
| :--- | :--- | :--- | :--- |
| AD-1 | **Client is the primary write path** for learning data. Students and educators write to IndexedDB first and enqueue a transaction log row. | Connectivity is the exception, not the rule. | Most domain writes reach the server only via `POST /sync`, not via REST `POST/PUT`. The REST write endpoints exist and are tested but the UI barely uses them. |
| AD-2 | **One generic sync endpoint** taking typed transactions (`entity_type`, `action`, `payload`). | Lets the client batch many heterogeneous mutations into one compressed request. | Server must interpret loosely typed payloads; unknown `entity_type`s are logged and accepted without effect (see [06-sync-engine.md](06-sync-engine.md#entity-coverage)). |
| AD-3 | **Server-assigned sequence numbers** (`tx_log_server_seq`) and **idempotency by transaction UUID**. | Safe retries over lossy links; total ordering for audit. | Duplicate retries return `accepted` with the original sequence. |
| AD-4 | **Educator grade writes always win; graded submissions are frozen** (business rule BR-4). Stale student edits go through a **line-based three-way merge** (BR-6). | Protect grading integrity. | Not pure timestamp LWW as the SRS words it; see [06-sync-engine.md](06-sync-engine.md#conflict-policy). |
| AD-5 | **Stateless JWT access tokens (15 min) + rotating DB-backed refresh tokens (7 days)**, accepted from either an HttpOnly cookie or a Bearer header. | Works for cookie-based browsers and for service-to-service (campus) calls. | Suspension takes effect at next refresh, not instantly. |
| AD-6 | **Docker Compose everywhere**, migrations at boot, backup as a sidecar. | Campus IT staff can run one command on a PC tower. | No orchestrator, no horizontal scaling story yet. |
| AD-7 | **Campus mode** is the same backend image with `CAMPUS_MODE=true`, pushing its log upstream. | One codebase for cloud and edge. | Only push is implemented, and it currently finds nothing to push (gap G-3). |

## Runtime request paths

| Path | Mechanism |
| :--- | :--- |
| App shell | Next.js page `/` (student/educator) or `/admin`. `HomeContent` is loaded client-only (`ssr: false`). SW caches `/`, `/manifest.json`, `/favicon.ico` and later every successful GET |
| Read data | `lib/rehydrate.ts` and data hooks call `GET /courses/`, `GET /courses/{id}/modules`, and map DTOs into Dexie tables (`lib/mappers.ts`) |
| Write data | Components write Dexie rows + `db.transactionLogs.add(...)`; `SyncContext.syncNow()` gzips and posts to `/sync` |
| Grades to students | Server exposes SSE at `/assignments/my-submissions-stream`, but the client currently polls a non-existent `/assignments/my-submissions` every 30 s instead (gap G-2) |
| Admin | `hooks/useAdminApi.ts` calls `/admin/*` directly, online only |

## Cross-cutting concerns

- **Configuration:** backend `pydantic-settings` (`backend/app/core/config.py`), reads env and an optional `.env` in the working directory; frontend only `NEXT_PUBLIC_API_URL` (inlined at build time).
- **Errors:** domain exceptions (`backend/app/core/exceptions.py`) map to JSON `{"detail": "..."}`; the client turns them into strings with `extractErrorMessage` (`frontend/src/lib/api.ts`).
- **Logging:** backend logs every request with latency (`security_and_logging_middleware`); frontend uses `lib/debug.ts` and console.
- **i18n:** `lib/dictionary.ts` (`en` and `ar`), `I18nContext` sets `<html dir>`; the server reads the `asala_lang` cookie in `app/layout.tsx` so the first paint already has the right direction.
- **Compression:** gzip both ways (`GZipMiddleware` for responses over 500 B, `gzip_request_decompression_middleware` for request bodies). Drafts in IndexedDB are LZ-compressed (`lib/compress.ts`).
