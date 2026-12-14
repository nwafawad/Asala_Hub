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
| Suspension | Login rejects suspended accounts. The sync processor also checks the active account before processing. Other routes using only `get_current_user` still have the access-token expiry window (S-3). |

### Online login and token rotation

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (AuthContext + api.ts)
    participant A as FastAPI /auth
    participant DB as Postgres
    B->>B: Derive AES-GCM key from password and email salt (PBKDF2, 310k iterations)
    B->>A: POST /auth/login (form)
    A->>DB: user by email, bcrypt check, status check
    A->>DB: insert RefreshToken(sha256)
    A-->>B: {access, refresh} + Set-Cookie x2
    B->>A: GET /auth/me (Bearer)
    B->>B: Encrypt tokens and verifier, seal key material for this tab
    Note over B,A: ...15 minutes later...
    B->>A: GET /courses/ → 401
    B->>A: POST /auth/refresh with the session refresh token
    A->>DB: revoke old, insert new
    A-->>B: new pair + cookies
    B->>B: Re-encrypt the rotated tokens in IndexedDB
    B->>A: retry original request
```

## RBAC

| Capability | Student | Educator | Admin |
| :--- | :---: | :---: | :---: |
| Read courses, modules, assignments | ✓ | ✓ | ✓ |
| Create/edit/delete own courses, modules, assignments (REST) | | ✓ (owner) | |
| Course/module/assignment upsert via `/sync` | | ✓ (owner) | ✓ |
| Create/edit own submission via `/sync` | ✓ | | |
| Grade via REST | | ✓ (owner) | |
| Grade via `/sync` | | ✓ (owner, reviewed version) | |
| `/admin/*` | | | ✓ |
| `/admin/consent/guardian-notify` | | ✓ | |

Guards: `backend/app/core/dependencies.py`. Ownership helpers in `routers/modules.py` and `routers/assignments.py`.

## Client-side protection

| Element | Implementation | File |
| :--- | :--- | :--- |
| Key derivation | PBKDF2-SHA256, 310,000 iterations, salt `AsalaHub_Salt_v2_2026_Intranet_Sec` + `:` + lower-cased email. The active AES-GCM 256-bit key is non-extractable. The tab stores a separate random key to reopen sealed key material on reload. | `frontend/src/lib/crypto.ts`, `frontend/src/lib/tabSession.ts` |
| Encrypted at rest | Session and refresh tokens, offline verifier, transaction payloads, submission snapshots including files, grades, history and remote conflict text | `AuthContext.tsx`, `lib/offline.ts` |
| Visible database fields | Lookup and delivery metadata, course and module caches, user profiles, cohorts and PIN. Older v7 shared data stays isolated in the original store. | `lib/db.ts` |
| Re-auth | Idle timer (educator 30 min, student 60 min) opens `ReAuthModal`; unlock with a 4-digit PIN (stored in plain text in `userSession.pinCode`) or the password (validated by trying to decrypt the token) | `useIdleTimer.ts`, `ReAuthModal.tsx` |
| XSS | Educator HTML passed through DOMPurify (`lib/sanitize.ts`); no CSP header is set | |
| Logout | Clears the active session and key, aborts requests and closes the account store. Encrypted pending work stays available to its owner. | `AuthContext.tsx` |

### Offline login

An online login creates a verifier by encrypting the authenticated UUID under the password-derived key. Offline login must decrypt it to the matching UUID. Accounts without a verifier must first sign in online. Remembering the email is optional. Offline changes can queue until an online login succeeds. Protect unsent work before resetting passwords because the encryption key depends on the password.

On reload, `restoreSession` in `frontend/src/context/AuthContext.tsx` checks the session expiry. It uses the random key in `sessionStorage` to open `userSession.tabSeal` in IndexedDB and recover the key needed to decrypt the token. A missing or mismatched tab key requires a fresh sign-in. Inactivity and expiry locks survive a reload.

Signing out clears the tab key and session, leaving local coursework on the device. [Clearing local data](03-frontend.md#storage-warnings-and-local-data) also deletes the active account database, including drafts and unsent transactions.

The PWA keeps live tokens in memory and stores them only encrypted under the password-derived key. A late refresh cannot attach a previous account’s token to a new session. `/sync` checks the supplied actor and the browser pins read requests with `X-Asala-Actor`. The service worker excludes API responses from shared caches. Campus relay uses a separate backend secret and retains the original actor’s permissions.

## HTTP hardening

Security headers on every response (`core/middleware.py`): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`. No `Content-Security-Policy`. CORS with credentials as described in [04-backend.md](04-backend.md#middleware-coremiddlewarepy).

## Audit trail

`AdminAuditEvent` rows are written for account creation, bulk import, password reset, suspension, reactivation and force logout (`backend/app/crud/admin.py`). Conflict resolutions are recorded on the `Submission` row (`resolved_by`, `resolved_at`, `resolution_note`), not as audit events. Sync transactions are fully recorded in `transactionlog`.

## Known weaknesses (prioritised)

| ID | Severity | Issue | Where | Suggested fix |
| :--- | :--- | :--- | :--- | :--- |
| S-1 | Critical | Public `POST /auth/register` accepts `role: "admin"` (or educator) | `schemas/auth.py`, `crud/user.py` | Force `student` on public registration or disable it; admins provision accounts |
| S-2 | High | `POST /auth/switch-role` lets any student become an educator | `routers/auth.py` | Remove, or restrict to admins / users with multiple granted roles |
| S-3 | High | Some non-sync routes still accept a suspended user’s unexpired access token | `core/dependencies.py` | Check account status for all protected routes |
| S-5 | Medium | Email substrings can affect educator routing and the post-login fallback when a cached role is unavailable | `frontend/src/lib/utils.ts`, `frontend/src/components/auth/LoginForm.tsx` | Use the authenticated role only |
| S-7 | Medium | The quick PIN and several local caches remain readable and the salt prefix is fixed | client | Protect PIN storage and review remaining cached fields |
| S-8 | Medium | Default secrets in Compose (`asala_hub_dev_secret_key_...`, `asala_hub_prod_secret_key_...`), default DB password, seeded admin password in docs | Compose, README | Fail fast at startup in production if defaults are detected |
| S-9 | Medium | `render.yaml` sets `ALLOWED_HOSTS="*"` → any HTTPS origin may make credentialed CORS requests | `render.yaml`, `core/middleware.py` | Exact origins only |
| S-10 | Low | Refresh-token reuse only logs; no family revocation | `services/auth_service.py` | Revoke all user tokens on reuse |
| S-11 | Low | No rate limiting on login | | Add a limiter at the proxy or app |
| S-12 | Low | Media upload has no size or type limit; files served publicly under `/uploads` | `routers/modules.py`, `main.py` | Validate and authorise media access |
| S-13 | Low | No CSP | middleware / Next config | Add a CSP compatible with Next.js |
