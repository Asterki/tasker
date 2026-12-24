You are an expert full-stack developer. Build an end-to-end, fully functional, production-ready todo web application named "Tasker". Follow the instructions below precisely, avoiding any placeholders, mock implementations, or shortcuts.

### Design System Reference (DESIGN.md Alignment)
- Incorporate a clean Nordic aesthetic: crisp typography, generous functional whitespace, and high-contrast readable states.
- Color Palette: Ice blue/slate accents, cool gray backgrounds, distinct muted tones for low priority, and sharp accents for high priority.
- Desktop UI: Implement a cohesive global menu layout optimized for large viewports, adhering to a clean, left-aligned window control scheme.
- Mobile UI: Implement a swipe-to-close bottom sheet drawer for creation and details panel interfaces, optimized entirely for thumb zone interactions.

### Architecture & Runtime Environment
- Framework & Deployment: Built as a TypeScript Single Page Application (SPA). The app is explicitly configured for deployment to Vercel. 
- Multi-Environment Support: Provide a robust production configuration natively within the build pipeline config (e.g., angular.json, vite.config.ts, or next.config.js as applicable) to handle environment replacements seamlessly.
- Data Ownership & Performance: Single-user architecture with no account registration or authentication middleware. The application is completely local-first. All task, project, and subscription configurations must be stored locally on the client device using IndexedDB for high-throughput, structured data persistence.
- Offline Capability & PWA: Fully installable Progressive Web App (PWA). Configure a custom service worker (`sw.js`) that handles network caching for true offline-first operations.
- Data Portability: Provide direct, easy-to-use JSON export and import options in the UI to backup or restore the entire application state.

### Core Features & Views
1. Project & Categorization Engine: Users can create and manage isolated Projects. Each project supports its own set of custom tags.
2. Cross-Sectional Views:
   - "Tasks" View: A clean list layout emphasizing quick sorting, debounced live-filtering, and task manipulation.
   - Calendar View: An interactive calendar displaying task distribution across days and weeks.
   - Roadmap View: A timeline displaying tasks grouped by execution sequences and deadlines.
3. Metadata Engine: Support Priorities (1 to 4), physical/contextual Places, absolute Dates, absolute Times, and granular time settings (All-day events vs. micro-scheduled timeframes).
4. Recurrence Engine: Robust handling for recurring criteria, supporting both straightforward cycles (e.g., daily, weekly) and highly customized recurring patterns.
5. Inline Natural Language Parsing (Todoist-Style): 
   - Implement an intelligent, instantaneous input parser. As the user types, it visually reflects parsed metrics.
   - Example Input: "Create a new feature in the app @work tomorrow !1 #UNAH"
   - Expected Output: A task with title "Create a new feature in the app", dated for the exact next calendar day, assigned Context/Place: "work", Priority: "1", and mapped to Project: "UNAH".

### Notification Engine (ntfy)
- Delivery is handled by [ntfy](https://ntfy.sh) — there are no Vercel functions, cron jobs, or Web Push subscriptions.
- The browser computes a rolling two-day window of scheduled reminders and publishes them to the user's ntfy topic with deterministic sequence IDs, so edits and completions cancel or replace pending messages.
- Exact-time reminders and daily date-only reminders (1–5 per day) are scheduled using the configured IANA timezone.
- No task data is mirrored to Vercel; reminder configuration lives in local settings and syncs with the rest of the encrypted app state.

### Implementation Constraints
- STRICTLY FORBIDDEN: Do not create a separate shared function utility library. All code must reside systematically within its structural domain.
- STRICTLY FORBIDDEN: Do not write extensive unit, integration, or E2E tests. Focus purely on clean, production-grade application code.
- KEEP IT SIMPLE: Avoid overengineering. Optimize code for maintenance, readable code paths, and performant UI updates.

### Required Deliverables
1. Complete, functional code files containing the complete implementation for the frontend app, service worker, serverless API endpoint, and deployment config files.
2. An inline Markdown User Manual explaining the application layout, shortcuts, natural language syntax tokens (`@`, `!`, `#`), backup instructions, and how notifications are initialized.

---

## Implementation Log — 2026-12-24

Working record for the mobile nav, recurrence, calendar density and polish stages.
Read this after completing the stages to verify what shipped.

- [x] Stage 1 — Mobile workspace drawer (Sidebar embedded in More sheet)
- [x] Stage 5 — Recurring task controls (skip / detach / scoped delete)
- [x] Stage 6 — Mobile month density (priority bars, count badge, day drawer intact)
- [x] Stage 7a — Command palette (Ctrl/Cmd+K quick jump)
- [x] Stage 7b — Saved task filters/views
- [x] Stage 7c — Touch drag sorting (manual order)
- [x] Stage 7d — Backup reminder


### Completion notes

- **Stage 1:** `Sidebar` gained an `embedded` mode and renders inside the mobile
  More bottom sheet with full smart lists, views, categories/projects/places,
  management actions, Settings and User manual. Selecting an entry closes the
  sheet; category/project management opens the existing dialogs. A Quick jump
  button sits at the top of the sheet.
- **Stage 5:** Store actions `skipOccurrence`, `detachOccurrence` and
  `deleteTaskWithScope` added. `TaskDetail` exposes Skip / Detach actions and a
  scoped delete dialog for recurring tasks (this occurrence, this and future,
  entire series). No schema bump required.
- **Stage 6:** Mobile month cells now render compact priority-coloured bars
  (max 3 + `+N`) with the existing count badge; desktop and mobile day/3-day/week
  views keep text chips. Day drawer with inline task details remains intact.
- **Stage 7a:** New `CommandPalette` component opened by `Ctrl/Cmd+K`, the topbar
  palette button, or Quick jump in the mobile More sheet. Searches views,
  projects, categories, places, open tasks and actions (new task, export backup,
  manual) with keyboard navigation.
- **Stage 7b:** `SavedView` added to settings (normalized in `normalizeSettings`
  and included in sync/backup). Tasks view shows saved-view chips, save prompt,
  apply, and delete. Search/sort/group/priority/done state persists.
- **Stage 7c:** `moveTaskTo` store action reorders manual order. `TaskRow`
  displays a drag handle when manual sort is active; pointer/touch listeners in
  `TasksView` hit-test rows and move before/after with drop indicators.
- **Stage 7d:** Settings Data card tracks `tasker-last-backup-at` in
  localStorage, shows a 14-day backup reminder with Back up now, and both the
  Settings export and palette export action update the timestamp.
- **Verification:** `pnpm typecheck` and `pnpm build` pass; mobile and recurrence
  flows were smoke-checked with a temporary browser profile (More drawer
  navigation, palette jump, compact month bars, day drawer, saved view
  persistence, drag handles, backup reminder/export, recurrence skip/detach).


---

## Follow-up — Calendar gesture navigation (2026-12-24)

- [x] Calendar day grid supports drag/swipe gestures with live translate feedback:
  - Horizontal drag/swipe moves to the previous/next period (adaptive to 1D, 3D,
    Week, Month) with snap-back animation.
  - Vertical swipe up zooms finer (`Month → Week → 3D → 1D`); swipe down zooms
    out (`1D → 3D → Week → Month`).
  - Taps still open the day drawer; drags suppress accidental cell clicks.
  - Works with touch pointers and mouse drag. Toolbar buttons remain available.
- Docs updated in `USER_MANUAL.md`; verified with typecheck, build, and browser
  gesture smoke checks (period navigation, zoom in/out, tap-to-open drawer).


### Follow-up — Calendar carousel refinement (2026-12-24)

- Replaced the flat drag-then-switch transform with a real 3-pane carousel track
  (previous / current / next period) inside `.calendar__viewport`.
- Dragging horizontally now physically reveals the adjacent month/period; release
  snaps to the chosen pane (220ms cubic-bezier) before committing the cursor, or
  snaps back to the centre for small drags.
- Panes include their own weekday headers and cells; inactive panes are
  `aria-hidden`, unfocusable and pointer-events disabled.
- Vertical swipe up/down still zooms between Month / Week / 3D / 1D; taps still
  open the day drawer; drags suppress accidental clicks.
- Verified with typecheck, build and browser checks of live drag transform,
  snap-to-next/previous, snap-back on small drags, and tap-to-open drawer.


### Follow-up — Full-fledged hardening pass (2026-12-24)

- [x] ntfy reliability: token normalization (`Bearer ` stripped), 32-char `tk_` validation warning, token-change republish with same sequence ID, old server/topic cancellation, self-host guidance, unique test sequence IDs. Multi-device check: deterministic sequence IDs per task/date/slot make publishes idempotent upserts; each device keeps its own ledger and reconciles deletion/edit changes after sync.
- [x] Delete undo / Trash: DB v6 `trash` store, store actions `restoreTrash/removeTrash/clearTrash`, trash snapshots for tasks/projects/categories, generalized undo pill in Celebration, Settings Trash UI with restore/delete/empty.
- [x] Bulk task actions: Select mode in Tasks view with select-all, complete, priority, move project, reschedule, delete + undo.
- [x] Recurrence series model: `RecurrenceSeriesTemplate` on tasks, normalized for old data, `updateOccurrence` vs series-propagating `updateTask`, edit-scope toggle in TaskDetail, next occurrences materialized from the series baseline.
- [x] Sync observability: `SyncStatus` push/pull timestamps and conflict count, local sync event log, seen-device map, `getSyncPreview` queued-change preview, Settings Sync card preview/log/devices.
- [x] Polish: configurable backup reminder interval, PWA shortcuts (`/?quickadd=1`, `/?view=calendar`), JSON import Merge vs Replace dialog using `mergeBackup` with progress union, saved views scoped by current list/project/category/place context.
- Verification: `pnpm typecheck` and `pnpm build` pass; smoke-tested recurrence series/occurrence edit scope, undoable delete + restore, bulk select/delete, Trash/Settings UI, backup reminder, quick-add shortcut sheet.
