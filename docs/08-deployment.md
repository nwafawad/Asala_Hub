# 08. Deployment and Operations

Asala Hub ships as Docker images orchestrated by Docker Compose. There are three supported shapes: **local development**, **single-host production** (cloud VM or campus PC), and an experimental **hosted split** (backend on Render, frontend on Vercel).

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

    subgraph C["2. Campus edge + cloud (design intent)"]
        direction TB
        B2[Campus browsers on LAN] -->|http://10.x:8000| K2[campus backend<br/>CAMPUS_MODE=true]
        K2 --> D2[(campus db)]
        K2 -->|POST /sync over WAN| K3[cloud backend]
        K3 --> D3[(cloud db)]
    end

    subgraph H["3. Hosted split"]
        direction TB
        B3[Browser] --> V[Vercel: Next.js<br/>frontend/vercel.json]
        B3 --> R[Render: backend Docker<br/>render.yaml]
        R --> P[(managed Postgres<br/>DATABASE_URL set by hand)]
    end
```

Topology 2 is the SRS's multi-site target (FR 7.2); the push path is not functional yet (gap G-3 in [06-sync-engine.md](06-sync-engine.md#campus-mode-cloud-push)).

## 1. Local development

```bash
git clone https://github.com/nwafawad/asala_hub.git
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

Default admin after seeding: `admin@asalahub.org` / `AdminPassword123!` (override with `ADMIN_EMAIL`/`ADMIN_PASSWORD`; these two are not passed by Compose, so set them with `docker compose exec -e ...` or edit the Compose file). The old README value `AdminPass123!` is wrong.

Without Docker, see the commands in [03-frontend.md](03-frontend.md#commands) and [04-backend.md](04-backend.md#commands).

## 2. Production on a single host

```bash
cp .env.example .env    # then edit: strong POSTGRES_PASSWORD, JWT_SECRET_KEY, ALLOWED_HOSTS, NEXT_PUBLIC_API_URL
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml exec backend python -m app.scripts.seed_admin
```

Differences from dev (`docker-compose.prod.yml`):

- Container names end in `_prod`; DB port **not** published.
- Backend: no source mount, `ENVIRONMENT=production` (forces Secure cookies), `uvicorn --workers 4`, volumes `backend_uploads_prod`, `backups_prod`.
- Frontend: `runner` stage (Next standalone `server.js`, non-root `nextjs` user). `NEXT_PUBLIC_API_URL` is a **build arg**; rebuild the image when it changes.
- Volumes: `postgres_data_prod`, `backend_uploads_prod`, `backups_prod`.

Production checklist (none of this is automated today):

- [ ] `JWT_SECRET_KEY` set; the Compose fallback `asala_hub_prod_secret_key_928374928374` is public in the repo.
- [ ] `POSTGRES_PASSWORD` changed from `postgres` (the backup sidecar and `DATABASE_URL` must match).
- [ ] `ALLOWED_HOSTS` is the exact frontend origin, never `*`.
- [ ] Put a TLS-terminating reverse proxy (Caddy, Nginx, Traefik) in front of ports 3000 and 8000; none is included. Secure cookies require HTTPS.
- [ ] `AUTO_SEED=false` after the first admin exists, and change the admin password.
- [ ] Copy `backups_prod` off the host (the sidecar only writes locally).
- [ ] Install FFmpeg in the backend image if media transcoding is wanted (`apt-get install ffmpeg`).
- [ ] Note: `/auth/register` is public and accepts `role=admin` (gap S-1). Block it at the proxy until fixed.

### Campus (LAN) server

Same as production, on a desktop tower (Ubuntu 22.04/24.04, ≥8 GB RAM). Set the machine's LAN address:

```env
NEXT_PUBLIC_API_URL=http://192.168.1.50:8000
ALLOWED_HOSTS=http://192.168.1.50:3000,http://localhost:3000
CAMPUS_MODE=true            # starts the upstream push loop (see gap G-3)
```

For the push loop you must also pass `CLOUD_SYNC_ENDPOINT` (for example `https://api.example.org/sync`) and `CAMPUS_SERVICE_ACCOUNT_TOKEN` into the backend container; neither Compose file forwards them today. Service workers require a secure context except on `localhost`, so over plain `http://192.168.x.x` browsers will **not** register the service worker; plan for local TLS (a local CA or a real domain with DNS challenge) on campus.

## 3. Hosted split (Render + Vercel)

- `render.yaml` deploys only the backend (`asala-hub-backend`, Docker, free plan, Oregon). It sets `ENVIRONMENT=production`, `AUTO_SEED="true"`, `ALLOWED_HOSTS="*"`, generates `JWT_SECRET_KEY`, and leaves `DATABASE_URL` to be set manually. The Dockerfile honours Render's `$PORT`.
- With `ALLOWED_HOSTS="*"`, CORS allows **any `https://` origin with credentials** (`allow_origin_regex=https://.*`). Replace with the real Vercel domain. `AUTO_SEED=true` re-runs the seeder on every boot (idempotent, but it keeps the default admin password alive if never changed).
- `frontend/vercel.json` is a standard Next.js config; set `NEXT_PUBLIC_API_URL` to the Render URL in the Vercel project. `*.vercel.app` origins are always allowed by CORS.
- Render's free plan sleeps; the first request after idle can take tens of seconds, which the client preflight (3 s) treats as offline.
- There is no backup sidecar on Render; use the managed Postgres provider's backups.

## Environment variables

| Variable | Used by | Passed by dev Compose | Passed by prod Compose | Notes |
| :--- | :--- | :---: | :---: | :--- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | db, db-backup | ✓ | ✓ | |
| `DATABASE_URL` | backend | ✓ | ✓ | host `db` inside Compose, `localhost` outside |
| `ALLOWED_HOSTS` | backend | ✓ | ✓ | CORS |
| `JWT_SECRET_KEY` | backend | ✓ | ✓ | Compose has insecure fallbacks |
| `ENVIRONMENT` | backend | ✓ | fixed `production` | |
| `CAMPUS_MODE` | backend | ✓ | ✓ | |
| `AUTO_SEED` | backend entrypoint | ✓ | ✓ | |
| `RETENTION_DAYS` | db-backup | ✓ | ✓ | default 14 |
| `NEXT_PUBLIC_API_URL` | frontend | ✓ | ✓ (build arg + env) | |
| `CLOUD_SYNC_ENDPOINT`, `CAMPUS_SERVICE_ACCOUNT_TOKEN`, `CAMPUS_SYNC_*` | backend | ✗ | ✗ | add to Compose to use |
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
- Restore: `./scripts/restore.sh backups/asalahub_backup_<ts>.sql.gz` (defaults to `localhost:5432`, so run it from the host with the DB port published, i.e. the dev stack, or pass the host).
- A stale or missing backup is **logged** as `HEALTH ALERT` but `/healthz` still returns 200; nothing pages anyone.
- Targets: RPO 24 h; RTO 4 h cloud, 24 h campus. Step-by-step playbooks: [disaster-recovery.md](disaster-recovery.md).

## Resource notes

- NFR 2 (server under 8 GB) is plausible for the four containers but has no Compose `mem_limit`/`deploy.resources` set; the old README claim of "Docker resource limits" is not backed by config.
- NFR 5 (500 concurrent sync requests): `/sync` is a **sync** (`def`) endpoint, so it runs in Starlette's threadpool (40 threads by default) per worker, and each request holds a DB connection (pool 20 + overflow 10 per worker). With 4 workers that is roughly 120 concurrent DB-bound requests; the rest queue. No load test exists yet.
