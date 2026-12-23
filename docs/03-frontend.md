# 03. Frontend (Next.js PWA)

Location: `frontend/`. Next.js 15 App Router, React 19, TypeScript strict, Tailwind 4. The app is effectively a **single-page client app**: the student/educator experience is one route (`/`) whose content is switched by a `?tab=` query parameter, and admins use `/admin`.

## Commands

```bash
cd frontend
npm ci                     # install (package-lock.json is committed)
npm test                   # Vitest and fake IndexedDB
npx tsc --noEmit --incremental false
npm run dev                # local development server
npm run lint               # can skip TS/TSX files (P-17)
npm run build              # standalone output, see frontend/Dockerfile for runtime assets
```

Environment: only `NEXT_PUBLIC_API_URL` (default `http://localhost:8000`). It is inlined at build time, so the production Docker image takes it as a build `ARG` (`frontend/Dockerfile`).

## Routes

| Route | File | Notes |
| :--- | :--- | :--- |
| `/` | `src/app/page.tsx` → `components/HomeEntry.tsx`, then `components/HomeContent.tsx` (loaded on demand) for signed-in users | Shows the public page for guests and `LoginForm` at `/#sign-in`, otherwise `AppShell` with the tab view for the user's role. Admins are redirected to `/admin` |
| `/admin` | `src/app/admin/page.tsx` → `components/admin/AdminContent.tsx` | Admin console inside `AdminShell` |

Sign-in uses a fragment on `/`. There are no separate `/login`, `/register` or `/dashboard` pages. Administrators create accounts in the console or through the API.

### Tabs in `HomeContent`

| `?tab=` | Student view | Educator view |
| :--- | :--- | :--- |
| `dashboard` | `student/DashboardView` | Redirects to Curriculum |
| `courses` | Default. `student/CourseBrowser` → `CourseDetail` → `ModuleViewerModal` | Redirects to Curriculum |
| `assignments` | `student/AssignmentListView` → `AssignmentWorkspace` | |
| `myWork` | `student/MyWork` shows private drafts, deliveries, review items, grades and files | Redirects to Curriculum |
| `progress` | `student/ProgressTracker` (4.0 GPA scale) | |
| `syncQueue` | `student/SyncQueueView` | same |
| `settings` | `shell/SettingsView` (language, theme, PIN, storage metrics) | same |
| `help` | `help/HelpView` with student guidance and tour replay | Same component with educator guidance |
| `curriculum` | Redirects to Courses | Default. `educator/CourseBuilder` → `ModuleStudio` / `AssignmentStudio` |
| `gradeBook` | | `educator/GradeBook` → `SubmissionGrader` |
| `roster` | | `educator/CohortRoster` |
| `analytics` | | `educator/PerformanceDashboard` |

On initial entry, `HomeContent.tsx` uses `?tab=` if supplied, otherwise it restores `asala_student_tab` or `asala_educator_tab` from `localStorage` before falling back to the role default. Selecting a tab sets a local override and uses `router.replace`, except for [Help](#help-and-guided-tours). Browser Back does not replay every tab change. The selected assignment lives only in component state. Educator views use `next/dynamic`.

> **Role detection (S-5).** Online login uses the server profile returned by `/auth/login` or, on older servers, `/auth/me`. Offline login uses the verified local profile. `frontend/src/lib/utils.ts` and `frontend/src/components/auth/LoginForm.tsx` route users by role.

### Help and guided tours

Choose **Help** in the sidebar or use the question mark in the header. Below 375 CSS px, open the profile menu and choose **Help**. These entries leave Alt+1 through Alt+6 unchanged for students and educators. Administrators can also open `/admin?tab=help`. The admin console uses its existing cohort mode check for both Help and the tour.

`frontend/src/components/HomeContent.tsx` and `frontend/src/components/admin/AdminContent.tsx` import `frontend/src/components/help/HelpView.tsx` directly and pass the role, tab navigation and tour replay callback. Both shells import `frontend/src/components/tour/GuidedTour.tsx` directly. Opening Help uses `history.replaceState` to update the current URL without requesting a new page.

For a general explanation, administrators can open **How Asala Hub works** from the sidebar. Its **Help** button opens the step-by-step instructions. Both tabs use `history.replaceState` in the admin console.

Help, tour replay and the admin overview work offline in the loaded shell. Keep the console open before disconnecting. `frontend/public/sw.js` sends `/admin` to the network, so a fresh visit or reload needs a connection. Dashboard refreshes and account or cohort operations still require a server session.

The tour starts after sign-in or session restoration. It waits during screen locks, storage warnings, recovery notices and other dialogs. Steps highlight visible controls without opening drawers or changing tabs. **Finish**, **Skip** and Escape mark the tour seen for this account in this browser under `asala:tour:v1:<user-id>`. Sign-out preserves that key. If storage is blocked, an in-memory flag lasts for the current page session. **Take the tour** in Help starts again from the first step.

### Mobile controls

The menu, language, theme and profile buttons in `frontend/src/components/shell/Header.tsx` use 44 px square targets on phones. `frontend/src/components/ui/InfoTooltip.tsx` opens help outside the scrolling page and keeps it within the viewport.

In `frontend/src/components/educator/CourseBuilder.tsx`, the three creation buttons stack when the banner has less than 32 rem of available width. The module and assignment editors give the preview tabs and save actions separate rows on phones. The grade book, student register and sync queue place row actions below the details on narrow screens. See the [mobile smoke checks](10-testing.md#frontend-smoke-checks).

### Theme colors

`frontend/src/app/globals.css` defines the light and dark palettes. Dark mode uses a cool slate background with a muted green. Use these tokens instead of fixed colors:

- `bg-action` with `text-primary-foreground` for solid buttons, and `hover:bg-action-hover` for their hover state. Do not put text on `bg-primary`: in dark mode it is a light green meant for text, icons and progress bars.
- `text-primary` for green text and icons.
- `bg-destructive` with `text-destructive-foreground` for destructive buttons.

In dark mode the Tailwind `emerald` 300 to 700 shades map to the same greens. Give amber and rose text a `dark:` shade. `frontend/tests/theme.test.ts` checks that the dark tokens meet WCAG AA. The landing page has its own light palette and ignores the theme.

## Assignments and grading

- In `frontend/src/components/student/AssignmentWorkspace.tsx`, Arabic layouts prefer `assignmentSchema.instructionsAr`. The fallback order is the default instructions, module content and a translated empty state.
- Saving a draft stores it encrypted on the device. Submit requires non-whitespace text or an attachment and waits for file reading to finish. Offline submissions stay in the account queue until a matching [sync receipt](06-sync-engine.md) confirms delivery.
- **Needs Revision** records the educator's feedback on scored work. The status survives reopening the grader and appears in the student's assignment list. The score still locks the answer. Replacing it requires [admin review](06-sync-engine.md#answer-lineage-deletion-and-grade-status).
- A printed receipt belongs to the accepted answer. If an admin selects different work, the replacement cannot inherit the old receipt. A quick correction before the merged text downloads identifies the original transaction so the server can preserve the other device's edits.
- In `frontend/src/components/educator/SubmissionGrader.tsx`, an ungraded score starts blank. Existing scores, including zero, are preserved. Blank, nonnumeric and out-of-range scores show an inline error. The upper limit is the submission maximum, defaulting to 100. `GradeBook.tsx` queues the score and feedback. Its status labels distinguish a pending grade, a rejected grade and an unresolved submission. The verified count, grade filter and performance metrics include scores only after confirmation.
- Initial hydration uses `GET /assignments/my-submissions` for complete encrypted offline copies. Every 30 seconds while online and enabled, `frontend/src/context/SyncContext.tsx` polls `/assignments/my-submissions/metadata`. The client scans all visible IDs each time so a late commit is picked up on a later poll.
- `frontend/src/lib/hydrationReads.ts` compares each version, update timestamp, sync status, student name and assignment title with the last successfully stored response. These markers live in memory for the active account. After accepted local work the client fetches the server copy again, even at the same version. It downloads new or changed work and files through `/assignments/my-submissions/batch` in groups of up to ten. HTTP 404 or 405 from an older server restores full-list polling.
- `frontend/src/lib/rehydrate.ts` checks drafts, pending edits and unresolved conflicts again before committing. Failed downloads and failed IndexedDB writes leave changes eligible for retry. Storage notifications reload the grade book, dashboard, course browser, assignment list and progress tracker from IndexedDB. They do not initiate a second full download after a changed grade.

## Admin console

`frontend/src/components/admin/AdminContent.tsx` shows the dashboard (`adminDashboard`, Alt+1) and user management (`userManagement`, Alt+2) at `/admin`. [Cohorts](#admin-cohort-setup) (`cohorts`, Alt+3) appears only when `GET /admin/cohort-mode` confirms `prepare` or `enforce`. A failed check hides this tab until a successful check on reconnect or reload.

The console checks `?tab=` and otherwise restores `asala_admin_tab`, defaulting to the dashboard. **How Asala Hub works** (`/admin?tab=about`) and [Help](#help-and-guided-tours) (`help`) are available in all modes without numbered shortcuts. `AdminShell.tsx` provides a skip link. Below the `md` breakpoint the sidebar becomes a drawer that closes on selection, Escape, backdrop click or the close button.

`frontend/src/components/admin/AdminContent.tsx` imports `frontend/src/components/admin/PlatformOverview.tsx` directly. The overview receives only `cohortsEnabled`. When true it explains both preparation and enforcement and links to **Cohorts**. When false it hides cohort guidance and describes open access conditionally because the mode check may still be pending or unavailable.

Account operations require the API. `frontend/src/hooks/useAdminApi.ts` propagates request failures. The dashboard, user list and user detail drawer show `ui/LoadErrorBanner.tsx` with a Retry action. Failed dashboard counts display dashes. Local directory updates follow server confirmation.

If the response to a CSV import is lost, keep the dialog open and retry the same selected file within 15 minutes. The [import recovery service](04-backend.md#recovering-a-lost-import-response) checks the administrator and file. If a password has since changed, the dialog marks that account and excludes it from **Copy Credentials (CSV)**. Check the directory before resetting credentials.

The dashboard shows counts and recent audit events. Use the [API](07-api-reference.md) for conflict resolution, system metrics (`/admin/health`) and backup freshness (`last_backup` on `/healthz`).

## Storage warnings and local data

`frontend/src/context/StorageContext.tsx` uses the browser's storage estimate with a 500 MB budget cap. It warns when rounded usage exceeds 80% or less than 50 MB remains. A queue of at least 150 pending transactions takes priority over the storage warning. `shell/AppShell.tsx` lets the user dismiss the current warning and disables **Sync now** offline.

**Clearing local data can permanently lose unsent work.** `shell/SettingsView.tsx` counts pending and failed transactions, locked work and recovered review copies of unsent answers and notes. A snapshot and its matching upload count once. Ordinary local drafts are outside this count. Clearing is blocked if counting fails or unsent work remains locked. Check drafts and confirm delivery before clearing. Escape cancels the dialog. Confirming signs out and deletes the account database without uploading it first. Ordinary sign-out keeps local coursework.

## Public landing page

The server renders the landing page for everyone, so it is readable before JavaScript runs and without it. Signing in still needs JavaScript. `frontend/src/components/HomeEntry.tsx` shows `landing/GuestEntry.tsx` to guests. It does not wait for session restoration.

A session can only be restored after a reload if the tab holds its key in `sessionStorage`. A short script in `frontend/src/app/page.tsx` checks for that key and for `#sign-in` before the page paints. It shows the app skeleton instead of the landing page until React takes over. The hero image loads lazily, so the hidden page does not request it. A key that no longer opens a session ends on the landing page.

The signed-in app and the sign-in form are separate script chunks. After the page has loaded, the browser fetches both when idle. It then calls `confirmShellReady()` from `frontend/src/lib/appShell.ts`.

The re-auth flow and admin redirects are unchanged. The `#sign-in` fragment opens the login form without another document request. The small shared mark in `frontend/src/components/BrandMark.tsx` is also used in the app. The footer links to the project and the author's GitHub profile. Pilot figures describe objectives.

### Artwork and motion

- The visitor can use the navigation, sign-in and audience controls independently of the artwork. `Hero.tsx` uses a native picture with a lazy Next Image and pre-encoded sources under `frontend/public/landing/`. The browser selects one poster at a time. Through 759 CSS pixels it uses a portrait crop, otherwise a landscape crop. Each has AVIF and WebP versions. The Next optimizer is bypassed to preserve art direction and avoid a second encode. Both posters already include the complete stationary scene, figures, boats and vegetation.
- `Scenery.tsx` lays a WebGL canvas over the loaded picture and loads the renderer, `livingArt.ts`, on demand. The renderer draws the picture itself on a 16-pixel mesh and bends that mesh, so no cut-out copies of plants move over the painting. `scenes.ts` lists the moving parts of each illustration in its own pixels: swaying plants, grass, small boats and flowing water. Movement fades to nothing at the edge of each part, and `still` areas keep faces steady. Update `scenes.ts` when an illustration is replaced or cropped.
- In the hero, two boats sail toward the viewer. They come from behind the far bank, grow as they near, pass behind the student and start again, 95 seconds for the whole route on desktop and 75 on phones. `boats-desktop.webp` and `boats-mobile.webp` hold the boat with its reflection, the scenery behind the two painted boats, and the shapes the boats pass behind. The `fleet` entries in `scenes.ts` describe the route and the sheet layout. The first frame matches the painting. Redraw the sheets when a poster changes. The river surface slides downstream with light on its crests.
- One shared breeze crosses the scene, so neighbouring plants lean together. The scene draws at 30 frames per second, eases in from the still picture and slows to a stop when paused. Without WebGL, after a lost graphics context, or when a device stays below about 12 frames per second, the canvas is removed and the picture stays. If the poster itself fails, the heading and actions stay available. The figures, buildings and mountains never animate. The Arabic layout reverses controls while the art keeps its coordinates. The pause control stores only the preference `asala_pause_scenery` on the device.
- The walkthrough illustration moves only while the walkthrough plays, under the same pause button. The mission illustration has no pause button, so it moves once for 4.4 seconds, inside the five-second limit of WCAG 2.2.2. The leaves beside the final sign-in link sway once for 3.8 seconds with CSS.
- `frontend/src/components/landing/useMotion.ts` shares document visibility, connection and accessibility preferences across the guest page. The scenery and walkthrough each track their own visibility and pause off-screen or in a hidden tab. Offline mode, reduced motion, reduced data and Save-Data keep the page static. The same fallback applies when media queries or Intersection Observer are unavailable.
- One additional Intersection Observer handles one-time entrances. After React mounts, elements marked with `data-reveal` are readable even if the observer never fires. On first entry the observer sets `data-entered` and stops observing that element. The hero copy, audience controls, walkthrough artwork, features, mission, pilot goals, FAQ, sign-in prompt and footer use short opacity and transform animations. Desktop rows stagger in reading order. Keyboard focus skips the delay. Opening the sign-in screen disconnects the observer.
- The hero starts by itself unless the device reports at most two CPU threads or 2 GB of memory. Those devices get **Play motion** instead. Connection speed does not matter because the motion adds only about 35 KB. Save-Data turns it off. A native image load listener tracks changes to the selected picture source when the viewport crosses the mobile breakpoint.
- The controls use short CSS transitions: the audience underline slides to the chosen tab, FAQ answers and the phone menu open and close in about 0.2 seconds, and the walkthrough illustration darkens during the offline step. Browsers without `interpolate-size` or `@starting-style` switch at once.
- The walkthrough in `GuestEntry.tsx` starts when at least 35% of the section is visible. **See how it works** restarts it. Each six-second CSS progress animation advances one step on completion, so pausing preserves the remaining time. The illustration shows a saved lesson, a queued submission and a delivery receipt. Playback stops at the receipt until replay. Choosing a step stops automatic progression. All steps work manually with motion disabled. The transitions use local CSS and icons, require no motion download and never write data or call the sync API. English and Arabic labels live in `frontend/src/lib/dictionary.ts`.
- Landing typography is scoped to `landing.module.css`. At the default 16 px root size, the English hero heading caps at 60 px on desktop and 44 px in the portrait layout. Supporting text caps at 18 px and section headings at 40 px. The sign-in form and course screens use their own styles.
- Supporting illustrations wait until within 100 pixels of the viewport where observation is available. The Arabic font loads on demand. `frontend/next.config.ts` allows ordinary HTTP caching for one day. Decorative files stay outside the service worker shell cache and IndexedDB, so they can be absent offline. See [landing checks](10-testing.md#landing-page-checks).

## Provider tree

`src/app/layout.tsx` wraps every page in this order (outermost first):

```mermaid
flowchart TB
    HTML["&lt;html lang dir&gt; (from asala_lang cookie or Accept-Language)"] --> TP[ThemeProvider<br/>next-themes, light default]
    TP --> I18N[I18nProvider<br/>context/I18nContext.tsx]
    I18N --> OV[OverlayProvider<br/>toasts, modals, drawers]
    OV --> AUTH[AuthProvider<br/>context/AuthContext.tsx]
    AUTH --> ST[StorageProvider<br/>quota and usage]
    ST --> SY[SyncProvider<br/>context/SyncContext.tsx]
    SY --> SWR[ServiceWorkerRegister]
    SY --> PAGE[page content]
```

The server picks the language with `preferredLanguage` in `frontend/src/lib/language.ts`. The `asala_lang` cookie wins. Without it, the browser's `Accept-Language` header decides between Arabic and English. English is the fallback. A detected language is not saved. A choice saved in `localStorage` wins after the page loads and restores the cookie.

| Context | Responsibility | Key exports |
| :--- | :--- | :--- |
| `I18nContext` | Language (`en`/`ar`), `dir` on `<html>`, `t` dictionary; saves only an explicit switch to `localStorage` and the `asala_lang` cookie | `useI18n()` → `language`, `direction`, `t`, `setLanguage`, `toggleLanguage` |
| `OverlayContext` | Global toast and overlay stack | `useOverlay()` → `showToast(...)` |
| `AuthContext` | Account activation, online and verified offline login, encrypted session, PIN quick re-auth and idle timeout | `useAuth()` |
| `StorageContext` | Storage estimate, budget and pending queue thresholds described in [Storage warnings and local data](#storage-warnings-and-local-data) | `useStorage()` |
| `SyncContext` | Online/offline detection, pending log counts, `syncNow()`, backoff retries, SW message listener, 30 s course access and grade refresh | `useSync()` → `isOnline`, `syncState`, `pendingCount`, `lastFailure`, `refreshAccess`, `syncNow` (resolves with the failure kind), ... |

## Component map

```mermaid
flowchart LR
    subgraph shell["components/shell"]
        AppShell --> Header & Sidebar
        Header --> SyncIndicator
        SettingsView
    end
    subgraph student["components/student"]
        DashboardView
        CourseBrowser --> CourseDetail --> ModuleViewerModal
        AssignmentListView -->|selection via HomeContent| AssignmentWorkspace
        ProgressTracker
        MyWork -->|Review failed upload| SyncQueueView
    end
    subgraph educator["components/educator"]
        CourseBuilder --> ModuleStudio & AssignmentStudio
        ModuleStudio --> QuizBuilder & MediaVariantPanel
        GradeBook --> SubmissionGrader
        CohortRoster
        PerformanceDashboard
    end
    subgraph admin["components/admin"]
        AdminShell --> AdminSidebar
        AdminContent --> AdminDashboardView & UserManagementView & CohortManagement
        CohortManagement --> PlacementPicker
        UserManagementView --> UserDetailDrawer & CreateUserModal & BulkUserImportModal & PasswordResetModal & SuspendConfirmModal
    end
    subgraph landing["components/landing"]
        HomeEntry & GuestEntry
    end
    subgraph auth["components/auth"]
        LoginForm
        ReAuthModal
    end
    subgraph ui["components/ui"]
        Modal & SystemModal & Toast & StatusPill & StatCard & Skeletons & InfoTooltip
        LoadErrorBanner
    end
    HomeEntry --> GuestEntry --> LoginForm
    HomeEntry --> HomeContent --> AppShell
    AdminContent --> AdminShell
    HomeContent & AdminContent --> HelpView
    AppShell & AdminShell --> GuidedTour
    HelpView -->|Replay| GuidedTour
    AdminDashboardView & UserManagementView & UserDetailDrawer --> LoadErrorBanner
```

For offline lesson rendering, quizzes, cached audio and completion logs, start with `student/ModuleViewerModal.tsx`. For authoring, start with `educator/CourseBuilder.tsx` and `educator/ModuleStudio.tsx`.

Title inputs stop at 200 characters, the server limit. If the latest create for a local item was refused as `invalid`, saving it again queues a fresh `CREATE_*` under the same ID, and the refused row becomes `superseded` once the replacement is accepted. Studios send `instructionsAr: null` to clear a removed translation, because an omitted field keeps the old text.

## Local database (Dexie)

`src/lib/db.ts` declares `AsalaHubDatabase` version 11. The student workspace keeps the assessment generation with the draft. Work for an earlier task stays separate after a module is ungraded and used again. `identities` opens the shared identity store and `db` points at the active user’s store. Capture the current store before asynchronous work. See the [schema](05-data-model.md#client-indexeddb-dexie).

- Bump the Dexie version and **repeat every store definition** when you change indexes; never edit an old version block.
- Primary keys are client UUIDs (`lib/uuid.ts`) except `transactionLogs`, which uses an auto-increment `id` plus a UUID `offlineId` that becomes the server `transaction_id`.
- Use `lib/offline.ts` to seal and read submission snapshots, including attachments, grade data and history. Send changes through `enqueue` so the snapshot and encrypted mutation commit together.
- After writes, call `notifyStorageUpdated()` (`lib/events.ts`) so views listening with `useStorageUpdateListener` refresh.

## Data flow in the client

```mermaid
flowchart LR
    API[(FastAPI)] -- "GET /auth/me/course-access" --> AC[lib/courseAccess.ts]
    AC -- "Verify and encrypt" --> DEX
    API -- "GET /courses/, /courses/{id}/modules/full" --> RH[lib/rehydrate.ts<br/>throttled, batches of 5]
    RH -- "lib/mappers.ts DTO → Cached*" --> DEX[(Dexie tables)]
    DEX --> HOOKS[hooks/useDashboardData] --> VIEWS[Views]
    VIEWS -- "user action" --> W[enqueue cache change and log atomically]
    W --> DEX
    DEX -- "status = pending" --> SC[SyncContext.syncNow]
    SC -- "gzip POST /sync" --> API
```

`rehydrate.ts` preserves pending edits, drafts, local media, notes and completion flags. It checks the queue again before applying responses.

## Student access and history

`frontend/src/lib/studentCatalog.ts` supplies My Courses, assignments, progress and the dashboard. Before the first successful access check, students can open their account’s cached lessons and queue work offline. An unreadable or invalid snapshot blocks course access. A confirmed open catalog retains the previous browsing behavior. In enforced mode the browser shows the educator and cohort labels associated with each grant. A verified empty list, a missing download and a network failure have different meanings.

`src/components/student/MyWork.tsx` is a read-only view of personal history. The original blocked upload remains available even if a later draft occupies the editor. After the administrator restores access, follow the [saved work recovery steps](sign-in-and-sync.md#if-course-access-ended-before-delivery) to review the upload online. See [offline access](06-sync-engine.md#refreshing-course-access).

## Service worker and offline shell

`public/sw.js` is hand-written (there is **no** `next-pwa` or Workbox dependency, despite older docs). Behaviour:

| Event | Behaviour |
| :--- | :--- |
| `install` | Precache `/`, `/icon-32.png`, `/asala.webp` and `/manifest.json` individually in `asala-lms-v11`. An existing shell and its chunks are carried over and `/` is not fetched again. |
| `activate` | Remove obsolete `asala-lms-*` caches, including old private responses, and claim clients. |
| API GET or Authorization header | Network only with `no-store`. IndexedDB provides the account-specific offline copy. |
| Document navigation | Network first. The cached copy answers after 3 seconds, on a network failure or on a server error. Every home tab shares the `/` entry. |
| Next.js RSC request for `/` | Network first, then the cached exact request. Never stored as the `/` document. |
| Static chunks, icon, logo and manifest | Cache first. |
| `message` `ASALA_SHELL_READY` | Save the listed assets and those the new home page names, then make that page the offline shell. |
| `sync` with tag `asala-bg-sync` | Notify open windows to recheck due work. |

`ServiceWorkerRegister` registers the worker once in production. Offline enqueue requests Background Sync when supported. Startup and reconnect events also schedule work.

A new release reaches a returning visitor without editing `sw.js`. A fresh home page is first stored as `/?asala-pending`. The page calls `confirmShellReady()` in `lib/appShell.ts` with its webpack runtime path and loaded assets. The worker replaces `/` only when the pending page uses that runtime and all its scripts and stylesheets are cached. Until then, offline visits open the previous release. After the switch it removes chunks that only the previous release used. Bump `CACHE_NAME` when precached assets change.

Public audio can use `lib/audioCache.ts` and `asala-audio-v1`. An authenticated recording uses a short-lived object URL. Activation purges earlier copies under `/uploads/` from the audio cache.

`public/manifest.json` declares `standalone` display, theme `#1b4d3e`, background `#faf9f6`, 192 px and 512 px PNG icons and a separate 512 px maskable icon. The root layout supplies favicon and Apple touch icon links.

## Authentication on the client

When an administrator creates or imports a student or educator in `prepare` or `enforce`, the [first sign-in](07-api-reference.md#first-sign-in-for-issued-accounts) needs a connection. After `PASSWORD_CHANGE_REQUIRED`, `auth/LoginForm.tsx` asks the user to choose and confirm a personal password. **Save password and sign in** submits the change and starts a new login with the personal password. The temporary password never opens a session for these accounts.

See [09-security.md](09-security.md) for session handling.

1. `login()` derives an AES-GCM key from the password with PBKDF2 (310,000 iterations, salt includes the email). `lib/tabSession.ts` seals the key material under a random key in `sessionStorage`. A same-tab reload can restore an unexpired session with the matching key. Without that key, a fresh sign-in is required. A reload preserves an existing screen lock.
2. Online login checks the returned profile and records the access token, refresh token and password verifier encrypted under that key. `api.ts` fires `asala:tokens-rotated` after a refresh so the stored tokens stay current. Remembering the email is opt-in.
3. Offline login verifies the password against the cached account. A matching unexpired encrypted session allows automatic sync on reconnect. Without one, the header offers **Sign in to sync** when online. `frontend/src/components/auth/SyncSignIn.tsx` accepts the account password without leaving the workspace. Closing it leaves the queue intact.
4. `lib/api.ts` rotates a token once for concurrent 401 responses. A session change invalidates outstanding refreshes. If the refresh is rejected because another tab rotated first, `AuthContext` adopts the newer stored session instead of locking.
5. `ReAuthModal` lets the user unlock with a 4-digit PIN or the password after idle timeout. A password unlock in a local-only session also attempts sync sign-in with the key it already derived.

`auth/LoginForm.tsx` uses browser autocomplete and labelled checkboxes. Remembering the email is opt-in. The consent box is still checked by default (P-15). `ui/Toast.tsx` announces errors as alerts and other messages as status updates.

### Choosing a session offline

A browser can report that it is online while the server is still starting. `frontend/src/context/AuthContext.tsx` can check cached credentials after a connection failure. A server rejection for an incorrect password or suspended account ends the online sign-in attempt.

```mermaid
flowchart TD
    Start["Offline or login request unreachable"] --> Check{"Password opens the cached verifier for this UUID?"}
    Check -->|No| Stop["Require a valid sign-in"]
    Check -->|Yes| Saved{"Same owner, unexpired record and readable server token?"}
    Saved -->|Yes| Reuse["Reopen the saved server session"]
    Saved -->|No| Local["Create a local-only session"]
    Reuse --> Ready["Schedule due uploads when online and unlocked"]
    Local --> Work["Keep work in the encrypted account queue"]
    Work -->|Online| Prompt["Offer Sign in to sync"]
    Prompt -->|Verified password and matching account| Ready
    Prompt -->|Cancel or fail| Work
```

A saved session can contain an expired access token. [Refresh and retry](06-sync-engine.md#reconnecting-with-queued-work) happen on a protected request. An offline-only marker cannot authorize an upload.

`frontend/src/components/shell/SyncIndicator.tsx` routes the header action to the sync sign-in dialog when needed. `frontend/src/components/auth/SyncSignIn.tsx` shows the current email and clears the password field on submit. Recovery uses the active store’s abort signal. It checks the server identity and uses the unlocked account key to recover work when the password has changed. A session that cannot be adopted is revoked. The current page, drafts and pending transaction IDs stay in place.

After a reset, `frontend/src/components/auth/RecoverWork.tsx` accepts the previous password at sign-in or from the signed-in header. **Continue and recover later** keeps the work encrypted on this device. The header offers recovery while unsent work remains locked. A warning directs students to **My work** when a newer answer occupies the editor. Older notes are also available there. A delivered answer already restored from the server appears once with its current grade. See [reset recovery](09-security.md#recovering-work-after-a-reset).

## Window events used as an app bus

| Event | Fired by | Consumed by |
| :--- | :--- | :--- |
| `asala:storage-updated` | `notifyStorageUpdated()` after Dexie writes | `useStorageUpdateListener` consumers |
| `asala:session-expired` | `api.ts` when a 401 has no refresh token or refresh returns 401. `detail.token` names the rejected access token. | `AuthContext` adopts a newer session another tab saved, or else locks the tab and records a local session only if the stored session is still the rejected one |
| `asala:tokens-rotated` | `api.ts` after a successful refresh | `AuthContext` (re-encrypts the stored tokens) |
| `asala:permission-denied` | `api.ts` on 403 | Toasts |
| `asala:version-conflict` | `lib/sync.ts` after saving the encrypted server copy | Matching assignment workspace |

## Internationalisation and RTL

- Add user-visible text to both the `en` and `ar` objects in `frontend/src/lib/dictionary.ts`. Keep short Help, tour and overview labels there. Import longer bilingual text only from signed-in code. Use `frontend/src/lib/helpContent.ts` for Help, `frontend/src/lib/tourContent.ts` for tours and `frontend/src/lib/platformContent.ts` for the admin overview. Some existing screens still contain hard-coded English (P-8).
- `I18nContext` sets `document.documentElement.dir`; layout code should use logical Tailwind utilities (`ms-*`, `me-*`, `ps-*`, `start-*`) rather than `left/right` so RTL flips for free.
- Fonts: Geist (UI), Lora (serif headings), Noto Sans Arabic (`--font-arabic`), loaded via `next/font/google` in `layout.tsx`.
- Module content supports Arabic titles, assignment instructions and quiz text (`titleAr`, `instructionsAr`, `promptAr`, `textAr`).
- `student/CourseDetail.tsx` and `student/ModuleViewerModal.tsx` use `formatDueDate` in `src/lib/dictionary.ts` to preserve calendar dates across time zones. For timestamps the lesson viewer also shows local time.
- NFR 3 (switch under 200 ms) has not been measured by an automated test.

## Conventions

- `'use client'` at the top of every interactive component; most of the app is client-rendered.
- Path alias `@/` → `src/`.
- Sanitize any HTML authored by educators with `lib/sanitize.ts` before `dangerouslySetInnerHTML`.
- Use `extractErrorMessage()` for API errors and `useSystemMessage` / `lib/messages.ts` for blocking system messages.
- Prefer Dexie compound indexes already declared (`[status+id]`, `[assignmentId+syncStatus]`, `[courseId+sequenceOrder]`) for queries.

## Admin cohort setup

**Cohorts** is hidden by default. In `prepare` and `enforce`, administrators can [assign multiple courses in one operation](cohorts.md#assigning-several-courses-to-one-cohort). Only courses already synced to the server appear in the picker. In `prepare`, activating a cohort updates the register while the catalog stays open.

If every student already gets a course through another cohort, adding the link can show zero courses gained. Each student keeps that course until the final grant ends.

After creating accounts or importing a CSV, use **Add created students to a cohort** to carry successful student identities into a draft or active cohort. For existing accounts, match an email CSV in **Add students**. Review any skipped rows before selecting matches.

In **Admin → Cohorts**, select membership rows to transfer, suspend, restore, complete or withdraw. Select linked subjects to [unlink courses](cohorts.md#unlinking-a-course-before-deletion). Restore an archive to draft before changing memberships or course links.

`frontend/src/components/admin/PlacementPicker.tsx` keeps selections across pages. `frontend/src/components/admin/CohortManagement.tsx` reuses the same operation and review on a lost reply. These administrative actions require a server connection.

## Educator register and reports

With `COHORT_MODE=off`, the register is unavailable and **Grade Book & Grader** still shows **All grading history**. In `prepare` and `enforce`, open **Student Register**, choose an owned course and filter by cohort, student name or email. The register is read-only. An administrator can change membership in **Admin → Cohorts**. Use **All grading history** to grade previously received submissions after a student leaves.

`frontend/src/lib/roster.ts` collects the authenticated pages, checks IDs, total and revision, then encrypts the complete result in the active account. A timeout or inconsistent page retains the last complete snapshot. Check its confirmation time when offline. A denied or removed roster invalidates that copy. `frontend/src/hooks/useCourseRoster.ts` supplies the same scoped data to the register, Grade Book and Analytics.

Reports use account IDs and assessment generations. Current enrollment includes learners with no activity. A locally queued grade remains provisional. A confirmed zero is graded. Read historical work separately. The [report definitions](cohorts.md#report-definitions) explain what can be inferred from these counts.

`frontend/src/components/educator/AssessmentReports.tsx` shows **Not confirmed** instead of a missing count, and hides the list of names, until this screen has refreshed the register and downloaded every submission while online. This also applies offline, after a failed or partial download, and while a saved register is shown after a refresh error. A saved answer with no student identity also withholds the claim for that assessment. Totals, grades and grading history stay visible from the saved copy. Use **Refresh roster** to try again.

### Course authoring ownership

`frontend/src/lib/authoringCourses.ts` decides which cached courses **Curriculum** can open and edit. `CourseBuilder.tsx` reads them through a Dexie `liveQuery`, so a new access snapshot, hydration, or another tab's write updates the list without a reload.

| Access snapshot | Courses shown |
| :--- | :--- |
| `off` or `prepare` | Every cached course, as before |
| `enforce` | Courses in the educator's verified manifest, plus courses this account created that the snapshot cannot confirm yet: an unsent or refused creation, a creation accepted after the snapshot, or a course that still has this author's unsent lessons |
| None yet (upgraded device) | Only this account's own creations. The pre-upgrade cache that holds other teachers' courses stays hidden until the first verified snapshot. |

Saving a lesson repeats the check inside the queue transaction. If the course becomes unavailable while an editor is open, the editor remains open with the author's changes, and saving reports **Course unavailable** without writing. Save again after the next grant, or copy the text. Hidden courses and lessons stay in IndexedDB for educators. Only student snapshots remove withdrawn material.
