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
| Suspension | Login, refresh and protected requests check the current account status. A suspended account cannot use an unexpired access token on a new request. Offline devices can still hold cached data. |

### Online login and token rotation

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (AuthContext + api.ts)
    participant A as FastAPI /auth
    participant DB as Postgres
    B->>A: POST /auth/login (form)
    A->>DB: user by email, bcrypt check, status check
    opt Account has a FirstLogin row
        A-->>B: 409 PASSWORD_CHANGE_REQUIRED
        B->>A: POST /auth/first-password
        A->>DB: Verify again, replace password and consume FirstLogin
        A-->>B: 204
        B->>A: POST /auth/login with personal password
        A->>DB: Verify credentials and status
    end
    A->>DB: insert RefreshToken(sha256)
    A-->>B: {access, refresh, user} + Set-Cookie x2
    opt Older server omitted user
        B->>A: GET /auth/me (Bearer)
    end
    B->>B: Derive AES-GCM key from password and email salt (PBKDF2, 310k iterations)
    B->>B: Check any existing offline verifier before replacing the session
    B->>B: Encrypt tokens and verifier, seal key material for this tab
    Note over B,A: ...15 minutes later...
    B->>A: GET /courses/ → 401
    B->>A: POST /auth/refresh with the session refresh token
    A->>DB: Lock user then refresh row, revoke old and insert new in one transaction
    A-->>B: new pair + cookies
    B->>B: Re-encrypt the rotated tokens in IndexedDB
    B->>A: retry original request
```

### First login with a temporary password

With `COHORT_MODE=prepare` or `enforce`, `backend/app/services/admin_accounts.py` creates a `FirstLogin` row in the same transaction as each new student or educator created by an administrator, including CSV imports. Administrators, self-registered students and previously provisioned accounts keep their existing sign-in behavior. The older `must_change_password` flag alone cannot trigger this flow. Switching back to `off` leaves outstanding challenges in place.

1. Sign in online with the issued password. The server checks the credentials and account status. A pending challenge returns HTTP 409 with `detail` set to `PASSWORD_CHANGE_REQUIRED`. Login issues no tokens or cookies. Refresh and protected requests are blocked while the marker exists.
2. Choose a different password and confirm it. It must contain at least six characters, fit in 72 UTF-8 bytes and avoid leading or trailing whitespace and invisible marks stripped by the form. `POST /auth/first-password` accepts JSON fields `email`, `temporary_password` and `new_password`. The route verifies the temporary password again and checks for an active account with a pending challenge. Under the account lock, the service updates the hash, clears the flag, revokes refresh sessions and deletes the marker in one commit. It returns HTTP 204.
3. The browser signs in with the personal password. Only this successful login establishes the offline verifier and sealed session. If connectivity drops while saving, try the new password online, then the temporary password if needed. An administrator can reset the temporary password while a challenge is pending. A reset of an established account leaves that account outside the challenge flow to protect existing encrypted work.

`frontend/src/context/AuthContext.tsx` checks any saved verifier before adopting a server session. If a changed password cannot open existing work, the client requests revocation of the unused refresh token, preserves the original verifier and session and asks the user to contact the institution. Keep the original device data intact. Clearing it can permanently remove unsent work. See [G-15](12-roadmap-and-known-gaps.md#sync-and-data-integrity-g).

The credential checks live in `backend/app/routers/auth.py` and `backend/app/services/auth_service.py`. Regression tests cover challenge consumption, suspension, reset and import recovery in `backend/tests/test_first_password.py` and bilingual login and key preservation in `frontend/tests/reload.test.tsx`.

## RBAC

Public registration creates students only. Passwords must contain at least six characters, include a non-whitespace character and fit in 72 UTF-8 bytes. Legacy accounts with blank passwords require an administrator reset. An educator or admin role on `POST /auth/register` fails validation with 422. Administrators provision other roles. The deprecated `POST /auth/switch-role` rejects self-service changes with 403. Protected requests use the current database role and account status. These server checks address S-1 through S-3.

| Capability | Student | Educator | Admin |
| :--- | :---: | :---: | :---: |
| Read courses, modules, assignments in an open catalog | ✓ | ✓ | ✓ |
| Read courses, modules, assignments and hosted media in enforced mode | Active grant | Owner | ✓ |
| Fetch own [course access snapshot](07-api-reference.md#course-access) | ✓ | ✓ | |
| Read the [course register](07-api-reference.md#course-roster) in `prepare` or `enforce` | | Owner | ✓ |
| Manage cohorts and assign students or courses in `prepare` or `enforce` | | | ✓ |
| Create/edit/delete own courses, modules, assignments (REST) | | ✓ (owner) | |
| Course/module/assignment upsert via `/sync` | | ✓ (owner) | ✓ |
| Create, edit, restore or delete own submission via `/sync` | Active grant in enforced mode | | |
| Read personal submission history after withdrawal | ✓ | | |
| Grade via REST | | ✓ (owner) | |
| Grade via `/sync` | | ✓ (owner, reviewed version) | |
| `/admin/*` | | | ✓ |
| `/admin/consent/guardian-notify` | | ✓ | |

The guards in `backend/app/core/dependencies.py` and the enrollment queries in `backend/app/crud/enrollment.py` apply the [course access policy](cohorts.md#access-enforcement). In enforced mode, losing the last grant blocks new student submissions and activity. The student keeps personal history and the owner can still grade existing submissions while the course remains available.

An open catalog does not grant access to class lists. `backend/app/routers/courses.py` checks ownership or administrator status before returning names, email addresses and cohort IDs. The register is read-only. Legacy educator `UPDATE_ROSTER` events cannot grant or revoke access.

## Client-side protection

| Element | Implementation | File |
| :--- | :--- | :--- |
| Key derivation | PBKDF2-SHA256, 310,000 iterations, salt `AsalaHub_Salt_v2_2026_Intranet_Sec` + `:` + lower-cased email. The active AES-GCM 256-bit key is non-extractable. The tab stores a separate random key to reopen sealed key material on reload. | `frontend/src/lib/crypto.ts`, `frontend/src/lib/tabSession.ts` |
| Encrypted at rest | Session and refresh tokens, offline verifier, transaction payloads, submission snapshots including student IDs, files, grades, history and remote conflict text. Access snapshots, notes and completion preserved on withdrawal, owned course lists and educator rosters are sealed in `privateCache`. | `AuthContext.tsx`, `lib/offline.ts`, `lib/courseAccess.ts`, `lib/roster.ts` |
| Visible database fields | Lookup and delivery metadata, course and module caches including current lesson notes, user profiles, legacy roster stores, cache keys and PIN. Older v7 shared data stays isolated in the original store. | `lib/db.ts` |
| Re-auth | Idle timer (educator 30 min, student 60 min) opens `ReAuthModal`; unlock with a 4-digit PIN (stored in plain text in `userSession.pinCode`) or the password (validated by trying to decrypt the token) | `useIdleTimer.ts`, `ReAuthModal.tsx` |
| XSS | Educator HTML passed through DOMPurify (`lib/sanitize.ts`); no CSP header is set | |
| Logout | Clears the active session and key, aborts requests and closes the account store. Online logout also requests revocation of the active refresh token. When offline or unreachable, the server session can persist until expiry. Encrypted pending work stays available to its owner. | `AuthContext.tsx` |

### Offline login

An online login creates a verifier by encrypting the authenticated UUID under the password-derived key. Offline login must decrypt it to the matching UUID. Accounts without a verifier must first sign in online. Remembering the email is optional.

| Check | What it permits |
| --- | --- |
| Cached password verifier matches | Open local work. Reuse a saved server session only for the same UUID with a future local expiry and readable encrypted server token. |
| PIN matches | Unlock the device. A PIN cannot create server credentials. |
| Protected request outside `/auth/` returns 401 for the current bearer token | Attempt token rotation once for the active session. If another tab of the same account has already saved a rotated session, adopt it. Otherwise a missing refresh token or a 401 from refresh locks the screen and leaves work local, without overwriting a stored session that another tab saved. A network timeout keeps the queue eligible for retry. |
| Password supplied for sync | Verify the server profile against the open account’s email, UUID and role. Check that the entered password derives the same key as the in-memory key by opening the stored session with both. If the server accepts a password that cannot open local work, report a changed password (G-15). Revoke any issued refresh token that is not adopted. Update credentials only while the same account store is active. An unlock with the password reuses its derived key. |

`frontend/src/context/AuthContext.tsx` uses the existing key to protect replacement credentials. If a password reset changes the key, preserve the original device data and review [G-15](12-roadmap-and-known-gaps.md#sync-and-data-integrity-g) before attempting recovery. A new password alone cannot decrypt work saved under the previous one.

On reload, `restoreSession` in `frontend/src/context/AuthContext.tsx` checks the session expiry. It uses the random key in `sessionStorage` to open `userSession.tabSeal` in IndexedDB and recover the key needed to decrypt the token. A missing or mismatched tab key requires a fresh sign-in. Inactivity and expiry locks survive a reload.

Signing out clears the tab key and session, leaving local coursework on the device. [Clearing local data](03-frontend.md#storage-warnings-and-local-data) also deletes the active account database, including drafts and unsent transactions.

The PWA keeps live tokens in memory and stores them only encrypted under the password-derived key. A late refresh cannot attach a previous account’s token to a new session. `/sync` checks the supplied actor and the browser pins read requests with `X-Asala-Actor`.

`GET /assignments/my-submissions`, `/metadata` and `/batch` authenticate, check the role and read inside one worker and release their transaction before the response, so polling bursts cannot hold pooled connections while waiting for a worker.

A recovered bulk import withholds any temporary password that a later reset or user change replaced (`temporary_password` is empty and `credential_invalidated` is true) and never alters the reset. `seed_admin` fails when `ADMIN_EMAIL` belongs to a non-admin account and never promotes it. Migration `o5fb61a89012` refuses a legacy `refreshtoken` table with additional unique rules that include neither `id` nor `token_hash`. Review these before upgrading.

The service worker excludes API responses from shared caches. Campus relay uses a separate backend secret and retains the original actor’s permissions.

## HTTP hardening

Security headers on every response (`core/middleware.py`): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`. No `Content-Security-Policy`. CORS with credentials as described in [04-backend.md](04-backend.md#middleware-coremiddlewarepy).

Production configuration refuses default JWT and database credentials. Production Compose and Render disable automatic seeding. Supply a dedicated 12–72 byte `ADMIN_PASSWORD` when seeding in production. Set `ALLOWED_HOSTS` to exact frontend origins. Production requires HTTPS and preview domains need individual entries. Before each rollout, inspect live settings and rotate any previously used defaults.

## Audit trail

`backend/app/services/admin_accounts.py` records account creation, bulk import, password reset, suspension, reactivation and force logout in `AdminAuditEvent`. Conflict resolutions use the `Submission` fields `resolved_by`, `resolved_at` and `resolution_note`. Accepted sync transactions are recorded in `transactionlog`.

`backend/app/services/cohorts.py` records `cohort_changed` when an administrator creates or edits a group or applies a placement change. A preview makes no changes. The server binds the review token to the administrator, the proposed change, its impact and any transfer destination revision. It rechecks that token before committing the placement, previous states, audit event and operation receipt together. An identical retry by the same administrator returns the saved result without a second audit event.

Recoverable imports store a Fernet-encrypted report and a digest-derived identifier in `importreceipt`. The random recovery key stays in memory while the dialog is open. Exclude multipart bodies and response payloads from logs. The server denies recovery after 15 minutes and removes expired ciphertext on the next committed import. See [import recovery](04-backend.md#recovering-a-lost-import-response). Password resets invalidate old credentials even if a prior report remains recoverable.

## Known weaknesses (prioritised)

| ID | Severity | Issue | Where | Suggested fix |
| :--- | :--- | :--- | :--- | :--- |
| S-7 | Medium | The quick PIN and several local caches remain readable and the salt prefix is fixed | client | Protect PIN storage and review remaining cached fields |
| S-8 | Medium | Legacy deployments may still use default credentials | `backend/app/core/config.py`, Compose | Verify live settings and rotate previously exposed credentials |
| S-9 | Medium | Hosted origins need verification after upgrading | `render.yaml`, `core/middleware.py` | Verify the production allowlist with the deployed frontend and remove unused entries |
| S-10 | Low | Refresh-token reuse only logs; no family revocation | `services/auth_service.py` | Revoke all user tokens on reuse |
| S-11 | Low | No rate limiting on login | | Add a limiter at the proxy or app |
| S-12 | Low | Media uploads lack size and type limits. Files are public in `off` and `prepare`. The enforced media route checks course access. | `backend/app/routers/modules.py`, `backend/app/routers/media.py` | Validate uploads and verify that the deployment proxy and storage respect course access. |
| S-13 | Low | No CSP | middleware / Next config | Add a CSP compatible with Next.js |
