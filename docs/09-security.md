# 09. Security

This page describes the security model as implemented, then lists the weaknesses that must be fixed before a real pilot. Do not treat the "Known weaknesses" list as optional reading.

## Threat model in one paragraph

Devices are shared, may be lost, and are often offline for days. Networks are hostile or absent. The server is run by small institutional IT teams, sometimes on a campus PC. The assets are student identities and work, grades, and the integrity of the grade record. The SRS asks for encryption at rest on the device (NFR 1), RBAC, and an audit trail of admin actions (FR 6.2).

## Server-side authentication

| Element | Implementation |
| :--- | :--- |
| Password hashing | `bcrypt.hashpw` with `gensalt()` (12 rounds), `core/security.py`. Unknown users are checked against a dummy hash to equalise timing |
| Access token | JWT HS256, claims `sub` (user UUID), `role`, `iat`, `exp`; 15 min |
| Refresh token | 48-byte `secrets.token_urlsafe`, stored as SHA-256 in `refreshtoken`, 7 days |
| Transport | HttpOnly cookies `access_token` and `refresh_token` (`SameSite=lax`, `Secure` in production) **and** returned in the JSON body |
| Rotation | Every refresh revokes the presented token and issues a new pair. Reusing a revoked token logs a security alert (but does not revoke the family) |
| Logout / force logout | Revoke one token / all of a user's tokens |
| Suspension | Login returns 403; existing sessions revoked; already-issued access tokens stay valid until expiry (≤15 min) because `get_current_user` does not check status |

### Online login and token rotation

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (AuthContext + api.ts)
    participant A as FastAPI /auth
    participant DB as Postgres
    B->>B: key = PBKDF2(password, salt+email, 310k) → AES-GCM (memory only)
    B->>A: POST /auth/login (form)
    A->>DB: user by email, bcrypt check, status check
    A->>DB: insert RefreshToken(sha256)
    A-->>B: {access, refresh} + Set-Cookie x2
    B->>A: GET /auth/me (Bearer)
    B->>B: userSession.token = AES-GCM(access), Web Storage = access
    Note over B,A: ...15 minutes later...
    B->>A: GET /courses/ → 401
    B->>A: POST /auth/refresh (cookie) [single-flight, queued requests wait]
    A->>DB: revoke old, insert new
    A-->>B: new pair + cookies
    B->>A: retry original request
```

## RBAC

| Capability | Student | Educator | Admin |
| :--- | :---: | :---: | :---: |
| Read courses, modules, assignments | ✓ | ✓ | ✓ |
| Create/edit/delete own courses, modules, assignments (REST) | | ✓ (owner) | |
| Course/module/assignment upsert via `/sync` | | ✓ (no owner check) | ✓ |
| Create/edit own submission via `/sync` | ✓ | ✓ | ✓ |
| Grade via REST | | ✓ (owner) | |
| Grade via `/sync` | | ✓ (any submission) | |
| `/admin/*` | | | ✓ |
| `/admin/consent/guardian-notify` | | ✓ | |

Guards: `backend/app/core/dependencies.py`. Ownership helpers in `routers/modules.py` and `routers/assignments.py`.

## Client-side protection

| Element | Implementation | File |
| :--- | :--- | :--- |
| Key derivation | PBKDF2-SHA256, 310,000 iterations, salt = constant `AsalaHub_Salt_v2_2026_Intranet_Sec` + `:` + lower-cased email; AES-GCM 256, non-extractable, kept in a module variable, zeroed on logout | `frontend/src/lib/crypto.ts` |
| What is encrypted | The session token in `db.userSession` and submission/draft `content` in `db.cachedSubmissions` (`enc:<iv>:<ct>`, 12-byte random IV) | `AuthContext.tsx`, `AssignmentWorkspace.tsx`, `useAssignmentDraft.ts` |
| What is **not** encrypted | `transactionLogs.payload` (including submission text and grades), `cachedModules`, `cachedCourses`, `users`, cohorts, and the **plain access token** in `localStorage`/`sessionStorage` | |
| Re-auth | Idle timer (educator 30 min, student 60 min) opens `ReAuthModal`; unlock with a 4-digit PIN (stored in plain text in `userSession.pinCode`) or the password (validated by trying to decrypt the token) | `useIdleTimer.ts`, `ReAuthModal.tsx` |
| XSS | Educator HTML passed through DOMPurify (`lib/sanitize.ts`); no CSP header is set | |
| Logout purge | Clears `asala_*` keys from both storages, the session row, cached data and synced logs | `AuthContext.tsx` |

### Offline login

When the API is unreachable, `login()` looks up the email in `db.users` and, if found, creates a session with a synthetic `offline-token-<timestamp>`. **The password is not verified against anything**: it only derives the AES key, so with a wrong password the user gets in but encrypted drafts show `[DECRYPTION FAILED - SECURE DATA LOCKED]`. Any person holding the device and knowing a previously used email can browse cached courses and write new (unencrypted) log rows under that identity. Sync then refuses to run with an offline token until the user logs in online. A proper fix stores a password verifier (for example an encrypted known plaintext) at online login and checks it offline.

## HTTP hardening

Security headers on every response (`core/middleware.py`): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`. No `Content-Security-Policy`. CORS with credentials as described in [04-backend.md](04-backend.md#middleware-coremiddlewarepy).

## Audit trail

`AdminAuditEvent` rows are written for account creation, bulk import, password reset, suspension, reactivation and force logout (`backend/app/crud/admin.py`). Conflict resolutions are recorded on the `Submission` row (`resolved_by`, `resolved_at`, `resolution_note`), not as audit events. Sync transactions are fully recorded in `transactionlog`.

## Known weaknesses (prioritised)

| ID | Severity | Issue | Where | Suggested fix |
| :--- | :--- | :--- | :--- | :--- |
| S-1 | Critical | Public `POST /auth/register` accepts `role: "admin"` (or educator) | `schemas/auth.py`, `crud/user.py` | Force `student` on public registration or disable it; admins provision accounts |
| S-2 | High | `POST /auth/switch-role` lets any student become an educator | `routers/auth.py` | Remove, or restrict to admins / users with multiple granted roles |
| S-3 | High | Suspended users keep working until access token expiry; `get_current_user` ignores `status` | `core/dependencies.py` | Check `status` in `get_current_user` |
| S-4 | High | Offline login does not verify the password | `context/AuthContext.tsx` | Store and check a verifier |
| S-5 | Medium | UI role inferred from email substrings (`educator`, `prof`, `teacher`) and session role rewritten | `lib/utils.ts`, `lib/db.ts` | Use the server role only |
| S-6 | Medium | `/sync` course/module upserts do not check course ownership; any educator can overwrite another's course or module by id; grade writes via sync ignore course ownership | `services/sync_service.py` | Reuse ownership checks from the REST routers |
| S-7 | Medium | Plain access token in Web Storage, PIN in plain text, logs unencrypted, static salt prefix | client | Keep tokens in memory + cookie only; encrypt log payloads; hash the PIN |
| S-8 | Medium | Default secrets in Compose (`asala_hub_dev_secret_key_...`, `asala_hub_prod_secret_key_...`), default DB password, seeded admin password in docs | Compose, README | Fail fast at startup in production if defaults are detected |
| S-9 | Medium | `render.yaml` sets `ALLOWED_HOSTS="*"` → any HTTPS origin may make credentialed CORS requests | `render.yaml`, `core/middleware.py` | Exact origins only |
| S-10 | Low | Refresh-token reuse only logs; no family revocation | `services/auth_service.py` | Revoke all user tokens on reuse |
| S-11 | Low | No rate limiting on login | | Add a limiter at the proxy or app |
| S-12 | Low | Media upload has no size or type limit; files served publicly under `/uploads` | `routers/modules.py`, `main.py` | Validate and authorise media access |
| S-13 | Low | No CSP | middleware / Next config | Add a CSP compatible with Next.js |
