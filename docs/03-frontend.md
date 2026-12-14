# 03. Frontend (Next.js PWA)

Location: `frontend/`. Next.js 15 App Router, React 19, TypeScript strict, Tailwind 4. The app is effectively a **single-page client app**: the student/educator experience is one route (`/`) whose content is switched by a `?tab=` query parameter, and admins use `/admin`.

## Commands

```bash
cd frontend
npm ci                     # install (package-lock.json is committed)
npm test                   # Vitest and fake IndexedDB
npx tsc --noEmit --incremental false
npx tsc --noEmit           # type check (clean as of 14 Dec 2026)
npm run lint               # next lint with @next/eslint-plugin-next rules
npm run build && npm start # production build (output: 'standalone')
```

Environment: only `NEXT_PUBLIC_API_URL` (default `http://localhost:8000`). It is inlined at build time, so the production Docker image takes it as a build `ARG` (`frontend/Dockerfile`).

## Routes

| Route | File | Notes |
| :--- | :--- | :--- |
| `/` | `src/app/page.tsx` → `components/HomeContent.tsx` (dynamic, `ssr: false`) | Shows `LoginForm` when unauthenticated, otherwise `AppShell` with the tab view for the user's role. Admins are redirected to `/admin` |
| `/admin` | `src/app/admin/page.tsx` → `components/admin/AdminContent.tsx` | Admin console inside `AdminShell` |

There are **no** `/login`, `/register`, `/dashboard` routes or `app/manifest.ts` any more (the old README and sprint report still mention them). Self-registration has no UI; accounts are created by admins or through the API.

### Tabs in `HomeContent`

| `?tab=` | Student view | Educator view |
| :--- | :--- | :--- |
| `dashboard` (default) | `student/DashboardView` | `student/DashboardView` (educator variant via `useDashboardData`) |
| `courses` | `student/CourseBrowser` → `CourseDetail` → `ModuleViewerModal` | |
| `assignments` | `student/AssignmentListView` → `AssignmentWorkspace` | |
| `progress` | `student/ProgressTracker` (4.0 GPA scale) | |
| `syncQueue` | `student/SyncQueueView` | same |
| `settings` | `shell/SettingsView` (language, theme, PIN, storage metrics) | same |
| `curriculum` | | `educator/CourseBuilder` → `ModuleStudio` / `ModuleEditor` / `AssignmentStudio` |
| `gradeBook` | | `educator/GradeBook` → `SubmissionGrader` |
| `roster` | | `educator/CohortRoster` |
| `analytics` | | `educator/PerformanceDashboard` |

The last tab is persisted per role in `localStorage` (`asala_student_tab` / `asala_educator_tab`). Educator views are code-split with `next/dynamic`.

> **Role detection caveat:** `isEducatorUser()` in `src/lib/utils.ts` treats a user as an educator if the role is `educator` **or the email contains `educator`, `prof` or `teacher`**, and `initializeDatabase()` in `src/lib/db.ts` rewrites the cached session role to `educator` on the same heuristic. This is a prototype convenience; the server still enforces the real role, but the UI can show educator screens to a student. Tracked as gap S-5.

## Provider tree

`src/app/layout.tsx` wraps every page in this order (outermost first):

```mermaid
flowchart TB
    HTML["&lt;html lang dir&gt; (from asala_lang cookie)"] --> TP[ThemeProvider<br/>next-themes, light default]
    TP --> I18N[I18nProvider<br/>context/I18nContext.tsx]
    I18N --> OV[OverlayProvider<br/>toasts, modals, drawers]
    OV --> AUTH[AuthProvider<br/>context/AuthContext.tsx]
    AUTH --> ST[StorageProvider<br/>quota and usage]
    ST --> SY[SyncProvider<br/>context/SyncContext.tsx]
    SY --> SWR[ServiceWorkerRegister]
    SY --> PAGE[page content]
```

| Context | Responsibility | Key exports |
| :--- | :--- | :--- |
| `I18nContext` | Language (`en`/`ar`), `dir` on `<html>`, `t` dictionary; persists to `localStorage` and `asala_lang` cookie | `useI18n()` → `language`, `direction`, `t`, `setLanguage`, `toggleLanguage` |
| `OverlayContext` | Global toast and overlay stack | `useOverlay()` → `showToast(...)` |
| `AuthContext` | Account activation, online and verified offline login, encrypted session, PIN quick re-auth and idle timeout | `useAuth()` |
| `StorageContext` | `navigator.storage.estimate()` usage against a 500 MB app budget; "near full" flag at 80% or under 50 MB free | `useStorage()` |
| `SyncContext` | Online/offline detection, pending log counts, `syncNow()`, backoff retries, SW message listener, 30 s grade poll | `useSync()` → `isOnline`, `syncState`, `pendingCount`, `syncNow`, ... |

## Component map

```mermaid
flowchart LR
    subgraph shell["components/shell"]
        AppShell --> Header & Sidebar & SyncIndicator
        SettingsView --> SecuritySettingsPanel & StorageMetricsPanel
    end
    subgraph student["components/student"]
        DashboardView
        CourseBrowser --> CourseDetail --> ModuleViewerModal
        AssignmentListView --> AssignmentWorkspace --> DraftHistoryModal
        ProgressTracker
        SyncQueueView
    end
    subgraph educator["components/educator"]
        CourseBuilder --> ModuleStudio & ModuleEditor & AssignmentStudio
        ModuleStudio --> QuizBuilder & MediaVariantPanel & StudioToolbar
        GradeBook --> SubmissionGrader
        CohortRoster
        PerformanceDashboard
    end
    subgraph admin["components/admin"]
        AdminShell --> AdminSidebar
        AdminContent --> AdminDashboardView & UserManagementView
        UserManagementView --> UserDetailDrawer & CreateUserModal & BulkUserImportModal & PasswordResetModal & SuspendConfirmModal
    end
    subgraph auth["components/auth"]
        LoginForm
        ReAuthModal
    end
    subgraph ui["components/ui"]
        Modal & SystemModal & Toast & StatusPill & StatCard & Skeletons & InfoTooltip
    end
```

Largest and most behaviour-heavy files (read before editing): `student/ModuleViewerModal.tsx` (~1,000 lines: module rendering, quiz engine, audio caching, completion logging), `student/AssignmentWorkspace.tsx` (~900: drafting, encryption, attachments, submission receipt), `educator/ModuleStudio.tsx` (~900), `educator/CourseBuilder.tsx` (~700), `student/CourseBrowser.tsx` (~630).

## Local database (Dexie)

`src/lib/db.ts` declares `AsalaHubDatabase` version 8. `identities` opens the shared identity store and `db` points at the active user’s store. Capture the current store before asynchronous work. See the [schema](05-data-model.md#client-indexeddb-schema).

- Bump the Dexie version and **repeat every store definition** when you change indexes; never edit an old version block.
- Primary keys are client UUIDs (`lib/uuid.ts`) except `transactionLogs`, which uses an auto-increment `id` plus a UUID `offlineId` that becomes the server `transaction_id`.
- Use `lib/offline.ts` to seal and read submission snapshots, including attachments, grade data and history. Send changes through `enqueue` so the snapshot and encrypted mutation commit together.
- After writes, call `notifyStorageUpdated()` (`lib/events.ts`) so views listening with `useStorageUpdateListener` refresh.

## Data flow in the client

```mermaid
flowchart LR
    API[(FastAPI)] -- "GET /courses/, /courses/{id}/modules" --> RH[lib/rehydrate.ts<br/>throttled, batches of 5]
    RH -- "lib/mappers.ts DTO → Cached*" --> DEX[(Dexie tables)]
    DEX --> HOOKS[hooks/useDashboardData,<br/>useCourseSearch, ...] --> VIEWS[Views]
    VIEWS -- "user action" --> W[enqueue cache change and log atomically]
    W --> DEX
    DEX -- "status = pending" --> SC[SyncContext.syncNow]
    SC -- "gzip POST /sync" --> API
```

`rehydrate.ts` preserves pending edits, drafts, local media, notes and completion flags. It checks the queue again before applying responses.

## Service worker and offline shell

`public/sw.js` is hand-written (there is **no** `next-pwa` or Workbox dependency, despite older docs). Behaviour:

| Event | Behaviour |
| :--- | :--- |
| `install` | Precache `/`, `/favicon.ico` and `/manifest.json` individually in `asala-lms-v2`. |
| `activate` | Remove obsolete `asala-lms-*` caches, including old private responses, and claim clients. |
| API GET or Authorization header | Network only with `no-store`. IndexedDB provides the account-specific offline copy. |
| Public shell and same-origin static chunks | Cache first. |
| `sync` with tag `asala-bg-sync` | Notify open windows to recheck due work. |

`ServiceWorkerRegister` registers the worker once in production. Offline enqueue requests Background Sync when supported. Startup and reconnect events also schedule work. Bump `CACHE_NAME` when changing precached assets.

Audio lectures are cached separately by `lib/audioCache.ts` in `asala-audio-v1` and played from object URLs.

`public/manifest.json` declares `standalone` display, theme `#1b4d3e`, background `#faf9f6`, and only a favicon icon. Installability on Android needs 192 px and 512 px PNG icons (gap P-2).

## Authentication on the client

Detailed in [09-security.md](09-security.md). Short version:

1. `login()` derives an AES-GCM key from the password with PBKDF2 (310k iterations, salt includes the email) and keeps it **in memory only**.
2. Online login verifies `/auth/me` and records an encrypted access token and password verifier. Live tokens stay in memory. Remembering the email is opt-in and a reload requires the password.
3. Offline login verifies the password against the cached account. Its temporary session allows local writes. Sign in online to drain the queue.
4. `lib/api.ts` rotates a token once for concurrent 401 responses. A session change invalidates outstanding refreshes.
5. `ReAuthModal` lets the user unlock with a 4-digit PIN or the password after idle timeout.

## Window events used as an app bus

| Event | Fired by | Consumed by |
| :--- | :--- | :--- |
| `asala:storage-updated` | `notifyStorageUpdated()` after Dexie writes | `useStorageUpdateListener` consumers |
| `asala:session-expired` | `api.ts` when refresh fails | `AuthContext` |
| `asala:permission-denied` | `api.ts` on 403 | Toasts |
| `asala:version-conflict` | `lib/sync.ts` after saving the encrypted server copy | Matching assignment workspace |

## Internationalisation and RTL

- All strings live in `src/lib/dictionary.ts` with parallel `en` and `ar` objects; the `ar` type must match `en`. Add keys to both.
- `I18nContext` sets `document.documentElement.dir`; layout code should use logical Tailwind utilities (`ms-*`, `me-*`, `ps-*`, `start-*`) rather than `left/right` so RTL flips for free.
- Fonts: Geist (UI), Lora (serif headings), Noto Sans Arabic (`--font-arabic`), loaded via `next/font/google` in `layout.tsx`.
- Module content supports Arabic titles and quiz text (`titleAr`, `promptAr`, `textAr`).
- NFR 3 (switch under 200 ms) has not been measured by an automated test.

## Conventions

- `'use client'` at the top of every interactive component; most of the app is client-rendered.
- Path alias `@/` → `src/`.
- Sanitize any HTML authored by educators with `lib/sanitize.ts` before `dangerouslySetInnerHTML`.
- Use `extractErrorMessage()` for API errors and `useSystemMessage` / `lib/messages.ts` for blocking system messages.
- Prefer Dexie compound indexes already declared (`[status+id]`, `[assignmentId+syncStatus]`, `[courseId+sequenceOrder]`) for queries.
