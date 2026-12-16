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
| **Campus reconciliation** | Receives paired submissions and decisions | One-way push to `POST /sync/campus` |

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
5. The sidecar and API share `/backups`. Development binds `./backups` from the host. Production uses the `backups_prod` named volume. The API reads the status file for `GET /healthz`.

---

## 3. Disaster Recovery Scenarios & Playbooks

### Recovering a cohort deployment

Apply these checks to both Compose dumps and encrypted external archives. PostgreSQL backups include the cohort tables once migration `s93fa5e23456` has run. They exclude the backend environment, uploaded lesson media and device queues. Save the deployment settings and media separately. Preserve the original browser stores on shared devices.

1. Block learner traffic while restoring. Reapply the prior `COHORT_MODE` before starting any application worker. The default `off` and preparation mode both reopen the catalog and serve public uploads. For an already restricted installation keep `enforce` on every worker, with campus forwarding disabled and no paired secret.
2. Restore using the matching revision. If the backup predates cohort tables, [migrate the isolated database](08-deployment.md#upgrading-the-sync-engine) before checking placements. An older backup can restore withdrawn memberships or omit recent changes. Check account suspensions, pending first sign-ins, course links, placement receipts and audit history.
3. For a restricted site, run the [readiness comparison](cohort-pilot.md#readiness-command) against the latest approved CSV. Resolve differences and require exit 0. Verify the mode through `GET /admin/cohort-mode` as an administrator. Check that a granted student can open a lesson and that a student who lost the last grant cannot retrieve it or its protected media. Confirm retained submissions and grades remain available to the correct accounts.
4. Reopen traffic only after verification. If a compatible restricted release is unavailable, keep learners out at the proxy or host and follow the [rollback procedure](cohort-pilot.md#restore-and-rollback).

### Before restoring a Compose backup

Use `scripts/restore.sh` on a trusted operator host with Bash, gzip, matching PostgreSQL clients and a Python 3.11 environment containing `backend/requirements.txt`. The Compose backup sidecar and API image alone do not include all these tools. Use the checkout matching the backup's Alembic revision. For an older release, first restore in isolation using that release, then rehearse the migrations. Encrypted custom-format backups use the [external recovery procedure](#external-backup-runner).

1. Accept only trusted single-database, plain SQL dumps from `scripts/backup.sh`. SQL dumps execute code. The checks detect incomplete or incompatible data, but cannot establish provenance.
2. Stop clients and scheduled jobs before cutover. Keep the original volume and allow disk space for a second database and a temporary uncompressed dump. Choose a protected `TMPDIR` if necessary.
3. The restore account needs access to the `postgres` maintenance database, database creation permission, ownership of the target and permission to restore all dump objects. Use a protected libpq password file or supply `POSTGRES_PASSWORD` securely. Check `PGHOST`, `PGPORT` and `PGUSER` or pass the host, port, role and database explicitly. Development Compose exposes localhost port 5432. Production Compose needs a trusted host with private DB network access.
4. Run `./scripts/restore.sh backup.sql.gz host port role database`. With no arguments after the file, the target defaults to `POSTGRES_DB` or `asalahub`. The script validates gzip, the dump footer, every model column, the current migration revision and the presence of a user in a private staging database. A running client can block the swap. The script leaves it connected and aborts the transaction.
5. The two database renames commit together. On success, record the printed `asala_previous_…` name. Retain that database until you confirm the restored accounts, courses, submissions and grades. The restored database belongs to the restore role and has no public connection grant. Reapply any separate application role grants and database settings before restarting clients. If recovery is interrupted, inspect the database names and server logs before retrying.

Run `PYTHONPATH=. pytest -q tests/test_restore.py` in `backend/` with local PostgreSQL server and client binaries on PATH as a non-root user. This rehearsal creates a private, temporary, Unix-socket-only cluster and never selects the configured application database.

### Scenario A: Cloud Deployment Recovery (RTO 4h, RPO 24h)

Use this procedure after losing a cloud database or host. For an encrypted hosted archive follow the [external backup runner](#external-backup-runner) procedure. For a Compose dump, use the following steps.

1. Provision the replacement host with the release that produced the backup. Retrieve the trusted archive and verify the intended host, database and timestamp. Keep incoming traffic and scheduled jobs paused.
2. Start only PostgreSQL. For production Compose, run `docker compose -f docker-compose.prod.yml up -d db`. The database port is private. Use an operator environment with access to that network.
3. Follow the [staged restore procedure](#before-restoring-a-compose-backup). Record the preserved database name if replacing a target. Check role grants, accounts, courses, submissions and grades before reconnecting clients.
4. Start the matching release. If upgrading, follow the [receiver-first checklist](08-deployment.md#upgrading-the-sync-engine). The entrypoint runs migrations on startup.
5. Check `/healthz` and verify a sign-in, a course read and a test submission with its receipt. Confirm the backup schedule resumes and verify the next backup independently.

### Scenario B: Campus Edge Deployment Recovery (RTO 24h, RPO 24h)

After local hardware or volume loss, restore the campus backup using steps 1–3 above. Keep forwarding paused. The relay has no cloud-to-campus pull (G-3).

1. Compare restored transaction IDs and answer revisions with the cloud. Preserve any unsent work still on student and educator devices.
2. Review historical REST grades without delivery records and grades without proof of the reviewed answer. Follow [blocked delivery recovery](05-data-model.md#campus-decisions-and-failed-delivery). Keep disputed rows on hold.
3. Verify the schema, paired accounts and cloud receiver before restarting the campus application and relay. Confirm a test submission and grade reach both sites in order, then check backup freshness.

## 4. Manual Operations & Verification Playbook

Run the following from the production Compose project. For local development omit `-f docker-compose.prod.yml`.

```bash
docker compose -f docker-compose.prod.yml exec db-backup /scripts/backup.sh
docker compose -f docker-compose.prod.yml exec db-backup ls -lh /backups
docker compose -f docker-compose.prod.yml exec db-backup cat /backups/last_backup_status.json
```

For a restoration rehearsal, choose an isolated target and follow [Before restoring a Compose backup](#before-restoring-a-compose-backup). The restore command can replace an existing database.

## 5. Health Monitoring & Stale Backup Alerts

`GET /healthz` returns HTTP 503 if the database check fails. A connected database can return 200 with a backup alert. Monitor `last_backup.stale` separately.

- A valid successful report up to 24 hours old returns `status: "ok"` and `stale: false`.
- Older successful reports return `status: "stale"`. The statuses `missing`, `failed`, `invalid`, `unverified` and `error` also set `stale: true`. Check the configured [backup source](08-deployment.md#backups-and-health) before investigating the runner.

### Troubleshooting stale backup alerts

1. For Compose, inspect the `db-backup` service logs and free space on its `/backups` mount. For the external runner, check the last job's exit status and database receipt.
2. Correct the reported error and trigger a fresh backup with the configured runner.
3. Confirm a new archive exists, check its timestamp and size, then verify `last_backup.stale` is false. Rehearse recovery on an isolated host.
