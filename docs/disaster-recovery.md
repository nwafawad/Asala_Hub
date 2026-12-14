# Asala Hub — Disaster Recovery & Backup Operating Procedures

> **Note (Dec 2026):** requirement IDs in this document predate SRS v3.0. "NFR-16" here corresponds to **FR 7.1 Automated Database Backup** in SRS v3.0. See [11-requirements-traceability.md](11-requirements-traceability.md) and the operations overview in [08-deployment.md](08-deployment.md#backups-and-health).

## 1. Executive Summary & Traceability Objectives

This document establishes the official Disaster Recovery (DR) standard operating procedures for **Asala Hub**, traced directly to **SRS §2.5** (*Offline Intranet Communication*), **SRS §3.4** (*Communications Interfaces*), **NFR 1** (*Local Offline Data Security*), and **NFR 7** (*Multi-Environment Dockerization*). The system architecture is designed to meet strict non-functional recovery requirements across both Cloud and On-Campus edge deployments.

### Service Level Objectives (SLOs) & Targets

| Target Metric | Cloud Deployment (NFR-16) | Campus Edge Deployment (NFR-16) |
| :--- | :--- | :--- |
| **Recovery Point Objective (RPO)** | **24 Hours** | **24 Hours** |
| **Recovery Time Objective (RTO)** | **4 Hours** | **24 Hours** |
| **Backup Frequency** | Daily (02:00 UTC sidecar cron) | Daily (02:00 UTC sidecar cron) |
| **Retention Policy** | 14 Daily Backups (Automated) | 14 Daily Backups (Automated) |
| **Primary Data Store** | PostgreSQL 16 (Volume-backed) | PostgreSQL 16 (Local volume-backed) |
| **Edge Reconciliation** | Real-time / Scheduled Sync Client | Server-to-Server `/sync` Client |

---

## External backup runner

Render has no Compose sidecar. After `alembic upgrade head`, use `BACKUP_STATUS_SOURCE=database`. The API reads one row from `backup_status`. It never treats an unanswered backup check as proof of recovery.

1. On a trusted host with an approved durable destination, install Bash, GnuPG and the same major PostgreSQL client version as the server. A PostgreSQL 18 plain dump can contain settings that PostgreSQL 16 rejects.
2. Provide libpq connection settings including `PGDATABASE`, `PGHOST`, `PGUSER`, TLS and a protected password file. The runner needs read access for the dump and permission to insert and update `backup_status`. Keep secrets out of command lines and Git.
3. Set `BACKUP_DIR` to a dedicated directory and `BACKUP_RECIPIENT` to a trusted encryption key fingerprint. The runner needs noninteractive decryption for verification. Keep a separate protected recovery key copy.
4. Run `bash scripts/backup-external.sh` and schedule it daily at 02:00 UTC on that host. The script streams a custom dump into GPG, reads it back through `pg_restore`, then publishes the file and records UTC completion time, success and encrypted size. It removes matching archives older than 14 full days. Failure records an unhealthy result when PostgreSQL is reachable. Monitor job exit status as well as `/healthz`.
5. Test recovery into an empty isolated database with `set -o pipefail` and `gpg --decrypt "$ARCHIVE" | pg_restore --exit-on-error --no-owner --no-privileges -d "$RESTORE_DB"`. Validate the migration revision and application data. The archive excludes receipt rows so a restored database starts unverified.

The Compose sidecar uses the separate gzip workflow below. It checks the dump exit code and gzip stream before publishing the archive and atomically replacing the status file.

## 2. Backup Architecture & Sidecar Container (SRS §2.5 & §3.4)

Backups and local campus edge node snapshots are handled by a dedicated Docker sidecar container (`asala_db_backup`) running `postgres:16-alpine` (traced to SRS §2.5 *Offline Intranet Communication*, SRS §3.4 *Communications Interfaces*, and NFR 7 *Multi-Environment Dockerization*).

### Key System Characteristics:
1. **Cron Automation**: Executes `/scripts/backup.sh` daily at `02:00 UTC`.
2. **Gzip Compression**: Compresses raw PostgreSQL database dumps to `/backups/asalahub_backup_YYYYMMDD_HHMMSS.sql.gz`.
3. **Retention Policy Enforcement**: Automatically purges backups older than **14 days** using POSIX file modification time (`find /backups -name "asalahub_backup_*.sql.gz" -mtime +14 -delete`).
4. **Metadata State Tracking**: Writes backup metadata to `/backups/last_backup_status.json` containing ISO 8601 timestamps, file paths, size in bytes, and execution status (`"success"` or `"failed"`).
5. **Shared Mount**: The `./backups` host volume is mounted read-only inside the `asala_backend` container to enable real-time backup health monitoring via the `GET /healthz` endpoint.

---

## 3. Disaster Recovery Scenarios & Playbooks

### Before restoring a Compose backup

Use `scripts/restore.sh` on a trusted operator host with Bash, gzip, matching PostgreSQL clients and a Python 3.11 environment containing `backend/requirements.txt`. The Compose backup sidecar and API image alone do not include all these tools. Use the checkout matching the backup's Alembic revision. For an older release, first restore in isolation using that release, then rehearse the migrations. Encrypted custom-format backups use the [external recovery procedure](#external-backup-runner).

1. Accept only trusted single-database, plain SQL dumps from `scripts/backup.sh`. SQL dumps execute code. The checks detect incomplete or incompatible data, but cannot establish provenance.
2. Stop clients and scheduled jobs before cutover. Keep the original volume and allow disk space for a second database and a temporary uncompressed dump. Choose a protected `TMPDIR` if necessary.
3. The restore account needs access to the `postgres` maintenance database, database creation permission, ownership of the target and permission to restore all dump objects. Use a protected libpq password file or supply `POSTGRES_PASSWORD` securely. Check `PGHOST`, `PGPORT` and `PGUSER` or pass the host, port, role and database explicitly. Development Compose exposes localhost port 5432. Production Compose needs a trusted host with private DB network access.
4. Run `./scripts/restore.sh backup.sql.gz host port role database`. With no arguments after the file, the target defaults to `POSTGRES_DB` or `asalahub`. The script validates gzip, the dump footer, every model column, the current migration revision and the presence of a user in a private staging database. A running client can block the swap. The script leaves it connected and aborts the transaction.
5. The two database renames commit together. On success, record the printed `asala_previous_…` name. Retain that database until you confirm the restored accounts, courses, submissions and grades. The restored database belongs to the restore role and has no public connection grant. Reapply any separate application role grants and database settings before restarting clients. If recovery is interrupted, inspect the database names and server logs before retrying.

Run `PYTHONPATH=. pytest -q tests/test_restore.py` in `backend/` with local PostgreSQL server and client binaries on PATH as a non-root user. This rehearsal creates a private, temporary, Unix-socket-only cluster and never selects the configured application database.

### Scenario A: Cloud Deployment Recovery (RTO 4h, RPO 24h)

#### Trigger Conditions:
* Catastrophic cloud infrastructure failure, primary node volume corruption, or region outage.

#### Recovery Procedure:
1. **Provision Fresh Cloud Instance**:
   ```bash
   git clone https://github.com/nwafawad/asala_hub.git /opt/asala_hub
   cd /opt/asala_hub
   ```
2. **Retrieve Latest Backup**:
   Fetch the most recent valid backup file (`asalahub_backup_YYYYMMDD_HHMMSS.sql.gz`) from cloud cold storage / volume snapshots to `/opt/asala_hub/backups/`.
3. **Spin Up Core Database Container**:
   ```bash
   docker compose up -d db
   ```
4. **Execute Restoration Playbook**:
   ```bash
   ./scripts/restore.sh ./backups/asalahub_backup_YYYYMMDD_HHMMSS.sql.gz
   ```
5. **Start Full Application Stack & Verify Health**:
   ```bash
   docker compose up -d
   curl -f http://localhost:8000/healthz
   ```

---

### Scenario B: Campus Edge Deployment Recovery (RTO 24h, RPO 24h)

#### Trigger Conditions:
* Edge server hardware replacement or local database corruption at an on-campus node.

#### Recovery Procedure:
1. **Deploy Replacement Campus Hardware**:
   Install Docker & Docker Compose on the replacement server.
2. **Clone Codebase & Mount Local Storage**:
   ```bash
   git clone https://github.com/nwafawad/asala_hub.git /opt/asala_hub
   cd /opt/asala_hub
   ```
3. **Restore Last Daily Local Backup**:
   If local backups are intact on external storage:
   ```bash
   docker compose up -d db
   ./scripts/restore.sh ./backups/asalahub_backup_YYYYMMDD_HHMMSS.sql.gz
   ```
4. **Reconcile pending work**
   Campus mode only pushes to the cloud (G-3). If the campus volume was lost, recover from a verified backup before enabling forwarding. Cloud-to-campus recovery requires manual reconciliation.
5. **Verify Edge Health**:
   ```bash
   curl -f http://localhost:8000/healthz
   ```

---

## 4. Manual Operations & Verification Playbook

### Triggering a Manual Backup
To create an immediate ad-hoc database backup:
```bash
docker exec -it asala_db_backup /scripts/backup.sh
```

### Listing Available Backups & Retention Status
```bash
ls -lh ./backups/asalahub_backup_*.sql.gz
cat ./backups/last_backup_status.json
```

### Restoring to a Fresh Database Instance
```bash
./scripts/restore.sh ./backups/asalahub_backup_20260728_170000.sql.gz
```

---

## 5. Health Monitoring & Stale Backup Alerts

The FastAPI backend exposes the `/healthz` endpoint. In addition to database connection pool readiness, it monitors backup freshness:

* **Fresh Backup (< 24h)**: Returns HTTP 200 OK with `"last_backup": {"status": "ok", "age_hours": X.X}`.
* **Stale Backup (> 24h or missing)**: Emits a high-priority log alert (`HEALTH ALERT: Database backup is stale or missing`) and sets `"last_backup": {"status": "stale", "stale": true}`.

### Troubleshooting Stale Backup Alerts:
1. Inspect backup container logs: `docker logs asala_db_backup`.
2. Verify disk space on `./backups` volume: `df -h ./backups`.
3. Manually execute `/scripts/backup.sh` and inspect error outputs.
