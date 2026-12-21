# 08. Deployment and Operations

Asala Hub ships as Docker images orchestrated by Docker Compose. There are three supported shapes: **local development**, **single-host production** (cloud VM or campus PC), and an experimental **hosted split** (backend on Render, frontend on Vercel).

## Cohort rollout

**Leave `COHORT_MODE=off` for the initial upgrade of an open deployment.** Both Compose files default to `off`. The Render blueprint leaves this setting to the backend default in `backend/app/core/config.py`. Check for overrides in the service environment. An authenticated administrator can verify the running value at `GET /admin/cohort-mode`. An already restricted site must retain `enforce` during upgrades and [recovery](disaster-recovery.md#recovering-a-cohort-deployment).

Follow the [pilot runbook](cohort-pilot.md) to reconcile a restored copy, upgrade clients and verify access. `COHORT_MODE` applies to the **whole server**. Use one institution per authority. Keep campus forwarding and paired secrets disabled during enforcement. Pause placement changes during the final comparison and block learner traffic during a rolling restart so no open worker serves restricted content. Verify every process runs the same mode before readmitting users.

## Topologies

```mermaid
flowchart LR
    subgraph A["1. Single host (cloud VM or campus PC)"]
        direction TB
        B1[Browser] -->|:3000| F1[frontend]
        B1 -->|:8000| K1[backend]
        K1 --> D1[(db)]
        X1[db-backup] --> D1
    end

    subgraph C["2. Paired campus and cloud"]
        direction TB
        B2[Campus browsers on LAN] -->|HTTPS| K2[campus backend<br/>CAMPUS_MODE=true]
        K2 --> D2[(campus db)]
        K2 -->|POST /sync/campus over WAN| K3[cloud backend]
        K3 --> D3[(cloud db)]
    end

    subgraph H["3. Hosted split"]
        direction TB
        B3[Browser] --> V[Vercel: Next.js<br/>frontend/vercel.json]
        B3 --> R[Render: backend Docker<br/>render.yaml]
        R --> P[(managed Postgres<br/>DATABASE_URL set by hand)]
    end
```

Campus mode supports [one-way forwarding](06-sync-engine.md#campus-mode-cloud-push). Provision matching user IDs at each site. Cloud-to-campus replication is still open (G-3).

## Upgrading the sync engine

**Upgrade the server before the clients.** For paired deployments, upgrade the cloud receiver before the campus relay and leave cohort enforcement disabled on both. This release uses sync v4 and Dexie 11. The [migration history](04-backend.md#migrations) ends at `s93fa5e23456`, which adds five empty tables. Authentication reads `firstlogin` even in `off`, so every installation needs the migration.

1. **Rehearse recovery.** Record each site's current revision. Restore a verified backup in isolation using the matching checkout and rehearse the upgrade there. Preserve queued work and review it with its author before changing shared devices. Unowned v7 queues remain isolated.
2. **Review legacy data.** Older upgrades can stop at `i7d38e90123a` for duplicate student and assignment pairs, duplicate server sequences or cross-course ID collisions. Review these records with their owners. Check refresh-session columns and uniqueness rules. Identify assignment IDs already reused for different tasks. The new generation counter starts at zero and cannot reconstruct that history.
3. **Migrate the servers.** Stop old writers and pause campus delivery. Take a final backup. The container entrypoint runs `alembic upgrade head` at startup. For a manual installation run it from `backend/` with the target site's settings. Check `alembic current` against `alembic heads` on each server before proceeding.
4. **Reconcile deliveries.** Compare previously forwarded transactions with cloud receipts. Review blocked rows, historical REST grades without outbound records and grades missing answer proof. Follow [campus recovery](05-data-model.md#campus-decisions-and-failed-delivery) before releasing reviewed rows. Restart forwarding only with the paired receiver ready.
5. **Verify before releasing clients.** With a student account, confirm `GET /auth/me/course-access` returns `complete: true` and the expected mode. Both open modes return an empty `courses` array. Verify that an [upgraded student device](cohorts.md#upgrading-a-learner-device) can open cached lessons offline before its first check. On a test pair, deliver an answer, resolve a conflict and grade the chosen work. Compare the stored text, attachment hashes, revision, score, status and feedback on both sites. Confirm that the related queue drains. Run the [pilot smoke test](10-testing.md#pilot-smoke-test). Sign in online for each account on shared devices.

If a migration or reconciliation fails, keep affected writers paused and preserve new work. Investigate the reported records before retrying. Downgrades can discard submission, grading and relay metadata. For full recovery follow the [staged restore procedure](disaster-recovery.md#before-restoring-a-compose-backup) with the matching release.

## 1. Local development

```bash
git clone https://github.com/nwafawad/Asala_Hub.git asala_hub
cd asala_hub
cp .env.example .env
docker compose up -d --build
docker compose exec backend python -m app.scripts.seed_admin   # or AUTO_SEED=true in .env
```

| Container | Image / target | Port | Health check | Mounts |
| :--- | :--- | :--- | :--- | :--- |
| `asala_db` | `postgres:16-alpine` | 5432 (published) | `pg_isready` | volume `postgres_data` |
| `asala_backend` | `backend/Dockerfile` | 8000 | `curl -f /healthz` | `./backend:/app` (live code), `./backups:/backups`, `./backend/uploads:/app/uploads` |
| `asala_db_backup` | `postgres:16-alpine` | none | none | `./backups:/backups`, `./scripts/backup.sh` (ro) |
| `asala_frontend` | `frontend/Dockerfile` target `dev` (`next dev --turbo`) | 3000 | `curl -f /` | `./frontend:/app` with anonymous `node_modules` and `.next` |

Start order: `db` healthy → `backend` (waits for DB, migrates) and `db-backup` → `frontend` after backend is healthy.

URLs: app http://localhost:3000, API http://localhost:8000, Swagger http://localhost:8000/docs, health http://localhost:8000/healthz.

Development seeding defaults to `admin@asalahub.org` / `AdminPassword123!`. Compose omits `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the backend environment. To override them, export both in the operator shell and pass them by name with `docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD backend python -m app.scripts.seed_admin`.

Without Docker, see the commands in [03-frontend.md](03-frontend.md#commands) and [04-backend.md](04-backend.md#commands).

## 2. Production on a single host

```bash
# Configure .env using the checklist below before starting the services.
docker compose -f docker-compose.prod.yml up -d --build
```

Differences from dev (`docker-compose.prod.yml`):

- Container names end in `_prod`; DB port **not** published.
- Backend: no source mount, `ENVIRONMENT=production` (forces Secure cookies), `uvicorn --workers 4`, volumes `backend_uploads_prod`, `backups_prod`.
- Frontend: `runner` stage (Next standalone `server.js`, non-root `nextjs` user). `NEXT_PUBLIC_API_URL` is a **build arg**; rebuild the image when it changes.
- Volumes: `postgres_data_prod`, `backend_uploads_prod`, `backups_prod`.

Before the first production restart, check the following settings. Invalid production defaults now stop startup before migrations.

- [ ] `JWT_SECRET_KEY` set to a fresh random secret of at least 32 characters.
- [ ] `POSTGRES_PASSWORD` changed from `postgres` (the backup sidecar and `DATABASE_URL` must match).
- [ ] `ALLOWED_HOSTS` is a comma-separated list of exact HTTPS frontend origins without trailing slashes. Add individual preview domains only when needed.
- [ ] Put a TLS-terminating reverse proxy (Caddy, Nginx, Traefik) in front of ports 3000 and 8000; none is included. Secure cookies require HTTPS.
- [ ] Set `NEXT_PUBLIC_API_URL` to the HTTPS API origin reachable by browsers. Rebuild the frontend when it changes.
- [ ] Keep auto-seeding disabled. After startup, export a distinct `ADMIN_EMAIL` and private `ADMIN_PASSWORD` of 12 to 72 UTF-8 bytes in the operator shell. Run `docker compose -f docker-compose.prod.yml exec -e ADMIN_EMAIL -e ADMIN_PASSWORD backend python -m app.scripts.seed_admin`, then unset both. Existing admins keep their passwords. A non-admin address stops provisioning.
- [ ] Copy `backups_prod` off the host (the sidecar only writes locally).
- [ ] Install FFmpeg in the backend image if media transcoding is wanted (`apt-get install ffmpeg`).
- [ ] Provision educator and admin accounts through the admin console. Public registration creates students only.

### Campus (LAN) server

Same as production, on a desktop tower (Ubuntu 22.04/24.04, ≥8 GB RAM). Configure HTTPS for both LAN origins. The worker and Web Crypto need a secure context outside localhost.

```env
NEXT_PUBLIC_API_URL=https://api.campus.example.org
ALLOWED_HOSTS=https://campus.example.org
CAMPUS_MODE=true
CLOUD_SYNC_ENDPOINT=https://api.example.org/sync/campus
```

Set the same strong `CAMPUS_SERVICE_ACCOUNT_TOKEN` in the backend secret configuration at both sites. Leave `CAMPUS_MODE=false` on the cloud receiver. Both Compose files pass the endpoint and secret. Keep the secret out of browser variables, logs and commits. Missing credentials disable relay. Check for outstanding campus work with `SELECT count(*) FROM transactionlog WHERE synced_at IS NULL`. A campus receipt alone does not confirm cloud delivery.

On the single-host Linux deployment, the Uvicorn workers share a nonblocking file lock while forwarding a batch. The relay releases its database connection before HTTP requests and retry delays, then records confirmed receipts in a short transaction. The lock file defaults to the system temporary directory. Set `CAMPUS_SYNC_LOCK_FILE` in the backend environment to choose a writable local path shared by all workers. Keep one relay host per campus database. Separate containers need a shared lock file on a filesystem supporting flock. On platforms without flock, run one worker. See `backend/app/services/campus_sync_service.py`.

## 3. Hosted split (Render + Vercel)

- The Render blueprint disables seeding and generates a JWT secret. Supply `DATABASE_URL` and `ALLOWED_HOSTS` before deployment. Update existing services separately.
- In production the backend refuses to start without a private `JWT_SECRET_KEY` of at least 32 characters, a PostgreSQL URL with a non-default password and exact HTTPS origins in `ALLOWED_HOSTS` (no `*`). With `AUTO_SEED=true` the seed script also needs a private `ADMIN_PASSWORD`, so keep seeding off on an existing service. A start that fails keeps the previous build live, but Vercel still ships the new frontend, which then sends sync entries the old server refuses. After merging backend changes, confirm the Render deploy reached `live`.
- The entrypoint migrates before the app starts. A deploy that migrates and then fails leaves the previous build unable to restart (`Can't locate revision`), so fix the setting and redeploy promptly.
- `frontend/vercel.json` is a standard Next.js config; set `NEXT_PUBLIC_API_URL` to the Render URL in the Vercel project. List each approved Vercel origin explicitly.
- A [free Render web service](https://render.com/docs/free#spinning-down-on-idle) can sleep after 15 minutes without inbound traffic. Starting it again can take about a minute. The browser may report a connection before the API is ready.
- Render runs without a shared backup volume. `BACKUP_STATUS_SOURCE=database` reads the external runner’s durable receipt. Configure the [encrypted backup runner](disaster-recovery.md#external-backup-runner) on an approved host. Until its first report, `last_backup.status` is `unverified` and `stale` is true. Provider recovery settings are independent.

### Diagnosing a slow sign-in

Compare the first request after an idle period with a repeat sign-in while the same deployment is running. A login response that includes the profile removes one network round trip. Server startup, network latency, password verification and database work still take time.

```mermaid
flowchart TD
    Delay["Slow sign-in or pending upload"] --> Route{"Which request stalled?"}
    Route -->|POST /auth/login| Logs{"Was the app starting?"}
    Logs -->|Yes| Start["Compare startup logs with a warm sign-in"]
    Logs -->|No| Time["Compare browser timing with API handling time"]
    Route -->|GET /auth/me after login| Version["Check client and server versions"]
    Route -->|GET /health timeout| Probe["Sync probe exceeded 3 seconds"]
    Probe --> Retry["Leave work queued for the next attempt"]
    Route -->|POST /auth/refresh| Result{"HTTP 401?"}
    Result -->|Yes| Auth["Unlock and verify the account password"]
    Result -->|Network timeout| Retry
```

| Signal | Interpretation |
| --- | --- |
| Long browser wait before the first application log | Check service startup, DNS and connectivity. `backend/entrypoint.sh` checks the database and runs migrations before starting the API. Middleware timing begins only after the application receives the request. |
| Login request times out | `frontend/src/lib/api.ts` sets 10 seconds per Axios request. A cached account can fall back to [offline sign-in](03-frontend.md#choosing-a-session-offline). A new device needs a successful online login. |
| Sync health check times out | `frontend/src/lib/sync.ts` allows three seconds for `GET /health`. It leaves due work pending for retry. This probe runs before a sync batch, outside the login flow. |
| Login succeeds and a profile read follows | A previous client or a server without the embedded profile may still use the [compatibility path](07-api-reference.md#login-response-compatibility). |

### Rolling out login and reconnect recovery

1. Follow the [existing upgrade order](#upgrading-the-sync-engine) for installations with pending migrations. The added login response field itself requires no database migration or sync version change.
2. Deploy the backend and verify the login response schema in `/openapi.json`. Confirm `LoginResponse.user` references `UserRead`. Keep `GET /auth/me` available to older clients.
3. Publish the frontend with the intended API origin. Check that the updated worker controls the page and the shell cache is `asala-lms-v10`. Reopen the app normally. Preserve IndexedDB on devices with pending work.
4. Run the [login and reconnect checks](10-testing.md#login-and-reconnect-checks) in both languages. Record route, status and duration only. Do not collect passwords, tokens, cookies or response bodies.

The client can fetch a profile separately after a token-only login response. That fallback cannot supply a missing course access endpoint. Before rolling back, check compatibility with the database revision, access snapshots and pending first sign-ins. On a restricted site follow the [restricted rollback procedure](cohort-pilot.md#restore-and-rollback). Keep queued work on the original device.

## Environment variables

| Variable | Used by | Passed by dev Compose | Passed by prod Compose | Notes |
| :--- | :--- | :---: | :---: | :--- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | db, db-backup | ✓ | ✓ | |
| `DATABASE_URL` | backend | ✓ | ✓ | host `db` inside Compose, `localhost` outside |
| `ALLOWED_HOSTS` | backend | ✓ | ✓ | CORS |
| `JWT_SECRET_KEY` | backend | ✓ | ✓ | Required in production |
| `ENVIRONMENT` | backend | ✓ | fixed `production` | |
| `COHORT_MODE` | backend | ✓ | ✓ | Defaults to `off`. Both `off` and `prepare` expose the catalog. Only `enforce` restricts student access. |
| `CAMPUS_MODE` | backend | ✓ | ✓ | |
| `AUTO_SEED` | backend entrypoint | ✓ | fixed false | |
| `RETENTION_DAYS` | db-backup | ✓ | ✓ | default 14 |
| `NEXT_PUBLIC_API_URL` | frontend | ✓ | ✓ (build arg + env) | |
| `CLOUD_SYNC_ENDPOINT`, `CAMPUS_SERVICE_ACCOUNT_TOKEN` | backend | ✓ | ✓ | Paired relay settings |
| `CAMPUS_SYNC_INTERVAL_SECONDS`, `CAMPUS_SYNC_BATCH_SIZE`, `CAMPUS_SYNC_MAX_RETRIES` | backend | ✗ | ✗ | Defaults 30, 50 and 3. Set in backend environment to override. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | seed script | ✗ | ✗ | |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`, `POOL_*`, `COOKIE_*`, `MEDIA_UPLOAD_DIR` | backend | ✗ | ✗ | defaults in `config.py` |
| `PORT` | backend CMD | ✗ | ✗ | Render sets it |

## Backups and health

```mermaid
flowchart LR
    CRON["db-backup: crond<br/>0 2 * * * (UTC)<br/>+ one run at container start"] --> SH[scripts/backup.sh]
    SH -->|pg_dump gzip| F["/backups/asalahub_backup_YYYYMMDD_HHMMSS.sql.gz"]
    SH --> J["/backups/last_backup_status.json<br/>{status, timestamp, file, size_bytes}"]
    SH -->|find -mtime +RETENTION_DAYS -delete| F
    J --> HZ["backend GET /healthz<br/>last_backup.stale if age > 24 h"]
    HZ --> DC[Docker healthcheck / monitoring]
    REST[scripts/restore.sh file.sql.gz host port user db] --> PG[(Postgres)]
    F --> REST
```

- Manual backup: `docker exec -it asala_db_backup /scripts/backup.sh`.
- For a restore, verify the target database and use the [staged restore procedure](disaster-recovery.md#before-restoring-a-compose-backup) from an operator host with database access. Production Compose keeps its database port private.
- Monitor `last_backup.stale` separately from HTTP readiness. A missing, unverified, failed, malformed, future-dated or older-than-24-hour report needs attention even when the database is connected and `/healthz` returns 200.
- Targets: RPO 24 h; RTO 4 h cloud, 24 h campus. Step-by-step playbooks: [disaster-recovery.md](disaster-recovery.md).

## Resource notes

- NFR 2 (server under 8 GB) is plausible for the four containers but has no Compose `mem_limit`/`deploy.resources` set; the old README claim of "Docker resource limits" is not backed by config.
- NFR 5 targets 500 concurrent sync requests. The [local reconnect test](sync-resilience.md) and [loopback experiment](backend-hardening.md#verification-at-merge) exercised that burst. The production gateway and sustained traffic still need measurement. Each worker's database pool permits 20 connections plus 10 overflow. Allow for up to 120 application connections across four workers when sizing PostgreSQL, plus other database clients.
