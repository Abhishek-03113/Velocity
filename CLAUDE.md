# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

## Project Overview

**Velocity** is a self-hosted notes manager with a **local-first architecture**. The guiding philosophy is _"Backend stores. Frontend thinks."_ — the UI never waits for the server; all interactions resolve instantly in Zustand state, with async debounced persistence to a SQLite backend.

---

## Commands

All commands run from the project root unless noted.

```bash
# Install all dependencies (root + client + server)
bun run install:all

# Start both client and server in development (concurrently)
bun run dev

# Desktop app (Tauri; needs Rust) — see docs/desktop.md
bun run dev:desktop
bun run build:desktop

# Start only the server
bun run dev:server

# Start only the client
bun run dev:client

# Build the client for production
bun run build

# Lint the client
cd client && bun run lint

# Marketing landing page (static, landing/) on http://localhost:4173
bun run landing                # defaults to Gruvbox Light Hard; nav toggle → Dark Hard
bun run test:landing           # Playwright checks + screenshots → docs/screenshots/landing

# Tests
cd client && bun run test         # Vitest unit tests
cd server && bun run test         # bun test (node:test API) — API + export worker tests
cd client && bun run test:e2e  # Playwright E2E — CI only, see below
```

**Testing in agent sessions.** The full suites are slow, so they run in CI (`.github/workflows/ci.yml`), not in local agent sessions:

- **Never run Playwright E2E locally** (`bun run test:e2e`, `bunx playwright test`, `bun run test:landing`). CI runs the whole E2E suite on every PR. Write or update the spec, and let CI run it. If the user explicitly asks for screenshots, run only the single spec that produces them.
- **Never run the full unit/API suites.** Run only the test files your change touches, e.g. `cd client && bun --bun vitest run src/lib/foo.test.ts` or `cd server && bun test tests/foo.test.ts`.
- Lint and typecheck are cheap: `cd client && bun run lint && bun run typecheck`.

New code, scripts and tests are TypeScript (`.ts`/`.tsx`), run directly with `bun` (no `tsx` step). Fixture generators: `cd client && bun run fixtures:books`; typecheck the E2E folder with `bun run typecheck:e2e`.

Server runs on `http://localhost:3000`, client on `http://localhost:5173`.

Environment: copy `.env.example` to `.env` and set `PORT` and `CLIENT_URL`.

---

## Architecture

### Monorepo Structure

```
Velocity/
├── client/          # Vite + React frontend
│   └── src/
│       ├── components/   # UI components
│       ├── store/        # Zustand state slices
│       └── lib/          # API client, utilities
├── desktop/         # Tauri shell + sidecar build
├── server/          # Hono + Bun backend
│   ├── index.ts
│   ├── routes/
│   ├── db/              # SQLite client (bun:sqlite)
│   └── middleware/
└── data/            # SQLite database file lives here
```

### Frontend (client/)

- **React + Vite** — framework and build tool
- **CodeMirror 6** — editor engine (multi-cursor, Markdown, keymaps)
- **Zustand** — client-side state (primary source of truth during runtime)
- **FlexSearch** — full-text search index, serialized to `localStorage` for persistence across page loads
- **CSS Modules + design tokens** — scoped styles, zero runtime cost. `src/styles/tokens.css` defines Apple HIG semantic colours (light/dark), accent colours, the type ramp, radii and motion. Components consume tokens only, never raw hex values
- **Tiling workspace** — `lib/tiling.ts` holds the pure binary split-tree engine and `store/layoutStore.ts` the state. Tiles are absolutely positioned and keyed by tile id, so editors never remount. Geometry changes animate with transforms (FLIP in `Workspace.tsx`), never by transitioning `left/top/width/height`. Tile headers are draggable. `lib/dropPlan.ts` plans every drop (edges split, the middle replaces or swaps, the ring between is `auto`, the dwindle rule) and the workspace previews the exact resulting rectangle; drag handlers are delegated to the strip in the capture phase. Sliding-mode panning writes the strip transform directly and commits `scrollX` when the gesture settles. `e2e/z-tiling-budget.spec.ts` holds the layout-pass budget. `lib/noteViews.ts` resolves what a note opens as: a plugin can claim notes with `noteView` (a book note opens the reader everywhere a note opens); `raw` opens the editor
- **Sliding tiling** — `lib/sliding.ts` is a second pure engine (scrolling columns of stacked tiles, niri/PaperWM style). `layoutStore` picks a per-mode strategy (dwindle or sliding) and persists to `velocity.layout.v3`, migrating from v2. Tile contents stay in the shared tree, so everything else is mode-agnostic
- **Themes** — `lib/themes.ts` is the registry of theme families: Apple, Catppuccin, Gruvbox, Everforest, Nord and Solarized, each Light and Dark. A family can also have per-appearance **variants**: Catppuccin has Latte (light) and Frappé / Macchiato / Mocha (dark, Mocha default); Gruvbox and Everforest have Hard / Medium / Soft in both appearances. The chosen variant is stored per family and appearance in the preferences and applied as `<html data-theme-variant>`, which is only present when the family has variants for the current appearance. Settings shows a chip row for it ("Flavour" or "Contrast"), the command palette gets one "Theme: <Family> <Variant>" command per variant, and the retired `catppuccin-macchiato` family migrates to `catppuccin` + `macchiato`. Each non-Apple family is one file in `styles/themes/` that overrides semantic tokens and the per-theme `--syntax-*` variables (variant families write one block per appearance and variant). A "Theme default" accent uses the family's own accent. To add a theme: one CSS file, an `@import` in `themes/index.css`, a registry entry (plus `variants` and `defaultVariants` if it has any), and the pre-paint `var THEMES = ...` line in `client/index.html`, regenerated from `themeIndex()` (`themes.test.ts` fails until it matches)
- **Whiteboards** — scenes live in SQLite, not `localStorage`. `lib/boardSync.ts` is the save queue; `lib/boardMigration.ts` uploads legacy `localStorage` boards once. Excalidraw is pre-bundled via `optimizeDeps.include` in `vite.config.ts`
- **Empty-note cleanup** — `lib/emptyNoteCleanup.ts` holds the policy and runner. Empty = untitled, blank content, no whiteboard. Inactive = not in a tab or tile, not dirty, older than 30 s. The 5 most recently used are kept. Deletes use the guarded `DELETE ?only_if_empty=1`
- **Plugins** — `plugins/registry.ts` is the one additive list; `plugins/host.ts` activates enabled plugins and feeds their commands (palette section "Plugins", global keys, shortcuts sheet), palette prompts, quick-open URL handlers and sidebar note badges (`noteBadgeFor`) to the core. Settings → Plugins toggles them (`store/pluginStore.ts`, `velocity.plugins.v1`). Core files never import a specific plugin. First plugin: **Blog Reader** (`plugins/blogReader/`, Readability + DOM→Markdown, lazy-loaded). Second: **Herdr** (`plugins/herdr/`): shares the open note with a coding agent running in herdr and shows every conversation on the **Agents board** (a plugin panel: Shared → Working → Blockers → Completed, from herdr's state), with each turn's summary and "Add summary to note". Third: **LaTeX** (`plugins/latex/`): a live preview **tile** beside a LaTeX note (`render.ts`, a forgiving LaTeX→HTML renderer with KaTeX, lazy-loaded), PDF compile on the server with clickable TeX errors, `.tex` / PDF export (print fallback without a TeX engine), LaTeX syntax for `\documentclass` notes, TeX badges. Fourth: **Books** (`plugins/books/`): EPUB and PDF reading. A **Bookshelf** workspace view opened from the Books folder (`views` + `folderAction`: note-less `view` tiles) with covers, sort / filter / search and drag-and-drop import, a lazy **Reader** tile (epub.js / pdf.js, sandboxed EPUB iframe incl. the page-turn snapshot, local-first position sync). Reader v2 (`reader-ui/*`, `paper.ts`, `annotations.ts`, `highlights.ts`, `highlightsNote.ts`): paged (Curl / Slide / Fade / None, tap zones, swipe, keys) or continuous scroll for EPUB and PDF, a **Paper** theme derived from the active Velocity theme, a **Visual Options** sheet, a selection toolbar (4 styles × 5 colours, note, quote), bookmarks, a Contents / Bookmarks / Highlights drawer, exact reopen on the first visible text, per-book annotations in SQLite (highlights in 9 styles incl. wavy, hand-drawn sketch, curly, double, dotted and dashed; bookmarks; quotes from Quote in Notes; the drawer reads them and the highlights note is only written when the user opens it), per-book reader settings on the book row (`plugin_books.settings`, `bookSettings.ts`), mouse-wheel paging in Pages mode, a warm reusable page-turn ghost and neighbour-chapter prefetch, a per-book **`<Book> — Highlights`** note (marker `<!-- velocity-book-highlights:<id> -->`) whose `velocity://book/<id>?at=<locator>` links open the reader at that place through the plugin `linkHandler` (Read mode click, editor Ctrl/⌘+click), a per-book note marked `<!-- velocity-book:<id> -->` that takes **Quote in Notes**, and notes-list badges. Plugins can also open palette pick lists (`ctx.pick`), panels (`ctx.panel`), workspace tiles (`tiles` views + `ctx.tiles`; tile content `{ kind: 'plugin', pluginId, view, noteId }`, so they persist, follow note remaps and close with their note), an editor mode for matching notes (`editorMode`, replaces Markdown via a CodeMirror compartment), stream SSE with headers (`ctx.api.stream`), hand the user a file (`ctx.files.download`) and export a note's whiteboard as PNG (`ctx.boards.exportPng`). Authoring guide: `docs/plugins.md`
- **Command registry** — `lib/commands.ts` is the single source of truth for shortcuts, the command palette, the shortcuts sheet and tooltips. One capture-phase key handler lives in `hooks/useGlobalShortcuts.ts` With `>` and nothing else typed, the palette lists Recent commands (`lib/recentCommands.ts`, `velocity.commands.recent.v1`) and up to 3 context Suggestions before "Show all N commands"
- **Motion** — `lib/motion.ts` is the one place for durations (tiers hot / warm / cool / rare by frequency of use, clamped to 300 ms), easings (`EASE`, mirrored by `--ease-*` tokens), rubber banding, pointer origins, reversible WAAPI entrances, FLIP lists and `[data-press]` press feedback. `reducedMotion()` honours the OS and Settings → "Reduce interface motion" (`prefs.reduceMotion`, `<html data-reduce-motion>`). Menus grow from the click, sheets and alerts from the pressed button (`hooks/useOverlayMotion.ts`) and reverse on close; tile swaps get anticipation, arcs, a landing squash and title follow-through inside the FLIP pass; deletes animate out; the status bar ends saves on a clear "Saved" / "All changes saved" moment (`DirtyDot`). Transform and opacity only. Guide: `docs/motion.md`

The entire UX interaction loop is client-side. Writes to the backend are **async and debounced** by the auto-save worker (`lib/syncEngine.ts`). It tracks a revision per note and keeps a single request in flight. It debounces for 800 ms with a 5 s max-wait and sends only the changed fields. It flushes on tab close and on `pagehide`, and retries with exponential back-off up to 3 attempts. After that the note is parked as "offline" and retried when the browser comes back online, the window regains focus, or the user presses ⌘S.

### Backend (server/)

- **Hono** on Bun (`Bun.serve`) — thin REST API
- **bun:sqlite** — Bun's built-in synchronous SQLite driver (no native addon)
- The server is a **persistence layer only** — no business logic in the critical path
- **Whiteboard routes** — `GET/PUT/DELETE /api/pastes/:id/whiteboard`, 10 MB cap (413). `GET /api/pastes` rows include `has_whiteboard`, `is_empty` and `content_length`
- **Plugins** — `server/plugins/index.ts` mounts each `ServerPlugin` at `/api/plugins/<id>` (`GET /api/plugins` lists them). `shared/fetchPage.ts` is the SSRF-guarded fetch (http(s) only, private hosts blocked unless `PLUGIN_FETCH_ALLOW_PRIVATE=on`, redirects re-checked, 15 s / 5 MB caps). Blog Reader: `GET /api/plugins/blog-reader/fetch?url=`. `ServerPlugin` may set `migrate()` (own tables) and `dispose()`
- **Books** — `server/plugins/books/`: `/api/plugins/books` stores uploaded EPUB / PDF files (raw body + `X-File-Name`, sniffed, hashed while streaming, `BOOKS_MAX_BYTES` 200 MB cap, `BOOKS_DIR`, Range + ETag file route) and one `plugin_books` row per book (title, author, cover asset, opaque position, progress, status); parsing, covers and reading position logic stay in the browser. `annotations.ts` adds `GET/POST /:id/annotations`, `PATCH/DELETE /:id/annotations/:aid` and `DELETE /:id/annotations?kind=` over `plugin_book_annotations` (highlights and bookmarks: locator, text, note, colour, style, chapter, progress, page; cascade with the book; Zod limits on every field)
- **Herdr connector** — `server/plugins/herdr/`: a client of herdr's local socket (`socket.ts`, NDJSON, method allow-list), off until `HERDR_CONNECTOR_TOKEN` is set (every route then needs `Authorization: Bearer`). `service.ts` sends with `agent.prompt` + wait, tracks Needs you, recovers open turns after a restart and polls `agent.list` while anyone watches. Each send asks for a `<velocity-summary id>` block, read back whole from Claude Code's transcript or the agent's screen (`summary.ts`, `transcript.ts`); only fingerprints of sent paragraphs and the summary are stored (`plugin_herdr_conversations`, `plugin_herdr_turns`). Embedded images and the whiteboard are written to `<agent cwd>/.velocity/attachments/<turn>/` (`attachments.ts`)
- **LaTeX compile** — `server/plugins/latex/`: `POST /api/plugins/latex/compile` runs a TeX engine installed on the host (latexmk, pdflatex, xelatex, lualatex or tectonic; `LATEX_ENGINE`, `LATEX_BIN_DIR`) in a throwaway temp folder: shell escape off, kpathsea `openin_any`/`openout_any=p`, latexmk `-norc`, Tectonic `--untrusted`, `LATEX_TIMEOUT_MS` (30 s, kills the process group), 2 MB source / `LATEX_MAX_PDF_BYTES` caps, `LATEX_MAX_CONCURRENT` runs. TeX errors come back as `issues` with lines (`log.ts`), not as HTTP errors. `LATEX_COMPILE=off` disables it. Nothing is stored
- **Empty-note sweep** — `workers/emptyNoteCleanup.ts` runs at startup and hourly, never touches notes edited in the last 10 minutes, and is disabled with `EMPTY_NOTE_CLEANUP=off`. `DELETE /api/pastes/:id?only_if_empty=1` returns 409 if the note gained content
- **Desktop app** — `desktop/` is a Tauri 2 shell around the same client and server. `server/desktop.ts` (compiled with `bun build --compile`) runs as a sidecar on a random loopback port under a per-launch token path; `src-tauri/src/sidecar.rs` starts, restarts and stops it. The client learns the address from `window.__VELOCITY_DESKTOP__` (`lib/desktop.ts`), so build every API or media URL with `apiBaseUrl()` / `resolveMediaUrl()`, hand files over with `lib/saveFile.ts`, and flush unsaved work on `pagehide`. Never point the desktop `DOCS_DIR` at `~/velocity_docs`: the exporter deletes files of notes it doesn't know. Guide: `docs/desktop.md`

### Database Schema

```sql
CREATE TABLE groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE pastes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT,
  content    TEXT,
  group_id   INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE whiteboards (
  paste_id   INTEGER PRIMARY KEY REFERENCES pastes(id) ON DELETE CASCADE,
  scene      TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

- A paste has at most one whiteboard. Deleting a paste cascades to its whiteboard.
- A paste belongs to at most one group (flat/tag-style, no nesting).
- Deleting a group sets `group_id = NULL` on its pastes; pastes are never cascade-deleted.

---

## Key Design Constraints

- **No IndexedDB** — SQLite on the filesystem is the sole durability guarantee.
- **No toast notifications.** Backend write failures are logged server-side only. The status-bar save state ("Edited" / "Saving…" / "Offline") and the per-note dirty dots are the only user-facing signals.
- **1 MB soft cap per paste** — warn in the editor status bar; no hard enforcement.
- **Sub-50ms interaction latency** — never block the UI on a network call.
- **Search latency < 10ms** — FlexSearch index is hydrated from `localStorage` on startup, never rebuilt cold.

---

## Keyboard Shortcuts

Defined in `client/src/lib/commands.ts`. `Mod` is ⌘ on macOS and Ctrl elsewhere. Browser-reserved combos (`Mod+N/W/T/1–9`) always have a working `Ctrl+Alt` alternative.

| Action | Shortcut |
|---|---|
| New Note | `Ctrl+Alt+N` (`Mod+N` best-effort) |
| Search notes / quick open | `Mod+P`, `Mod+Shift+F` |
| Command palette | `Mod+Shift+P`, `F1` |
| Find in note | `Mod+F` |
| Toggle Sidebar | `Ctrl+Alt+S` (`Mod+1` best-effort) |
| Move note to folder | `Ctrl+Alt+M` |
| Toggle tiling mode (dwindle / sliding) | `Ctrl+Alt+T` |
| Cycle column width (sliding) | `Ctrl+Alt+C` |
| Split tile / right / down | `Mod+\` / `Ctrl+Alt+\` / `Ctrl+Alt+-` |
| Focus / swap tiles | `Ctrl+Alt+Arrows` / `Ctrl+Alt+Shift+Arrows` |
| Zoom / close tile | `Ctrl+Alt+Enter` / `Ctrl+Alt+Q` |
| Blog Reader: open a blog post (plugin) | `Ctrl+Alt+B` |
| Blog Reader: mark as read / unread (plugin) | `Ctrl+Alt+Shift+B` |
| Books: open Bookshelf / add books (plugin) | `Ctrl+Alt+O` / `Ctrl+Alt+Shift+O` |
| Books reader: bookmark this page / highlight the selection (reader focused) | `B` / `H` |
| Books reader: immersive mode, hides the app's own bars (plugin) | `F` (reader focused) / `Ctrl+Alt+F` |
| Herdr: share note with agent / another agent (plugin) | `Ctrl+Alt+G` / `Ctrl+Alt+Shift+G` |
| Herdr: Agents board (plugin) | `Ctrl+Alt+A` |
| LaTeX: toggle live preview / compile to PDF (plugin) | `Ctrl+Alt+X` / `Ctrl+Alt+Shift+X` |
| Multi-cursor | `Alt + Click` (CodeMirror 6 native) |

---

## Implementation Checklist

Track feature development status here. Update each item as work is completed.

### Infrastructure
- [x] Monorepo scaffold (root `package.json` with `concurrently`)
- [x] Vite + React client bootstrap
- [x] Hono server with CORS and logger middleware
- [x] SQLite client (bun:sqlite) wired up
- [x] `.env` / `.env.example` configuration
- [x] Docker Compose setup (client + server + nginx proxy)
- [x] Makefile (`up`, `down`, `restart`)
- [x] Desktop app (Tauri 2 shell, Bun server sidecar, save on close, CI builds for macOS / Windows / Linux)
- [ ] Desktop: signed builds and automatic updates
- [x] Database schema migration (groups + pastes tables)
- [x] API routes: pastes CRUD (`/api/pastes`)
- [x] API routes: groups CRUD (`/api/groups`)

### Core Editor
- [x] CodeMirror 6 integration
- [x] Plain text mode (Markdown treated as plain text, no syntax highlighting)
- [x] Markdown edit mode with CodeMirror Markdown language support
- [x] "Read Mode" Markdown preview toggle (renders via `marked`)
- [x] 1MB soft cap warning in editor status bar

### UI Shell
- [x] Browser-style tab bar (open pastes as tabs)
- [x] Tab creation via `+` button (immediately right of last tab)
- [x] Tab close (`×`) — closes tab only, paste stays in sidebar; closing last tab auto-creates a new Untitled
- [x] Inline tab rename on double-click (Enter/blur confirms, Escape cancels)
- [x] Active tab visual distinction
- [x] Sidebar paste list (live from Zustand state)
- [x] Active paste highlighted in sidebar
- [x] Sidebar paste click opens paste as a new tab
- [x] Named pastes always preserved in sidebar after tab close
- [x] Up to 5 MRU unnamed local pastes persisted in sidebar
- [x] Sidebar toggle (`Ctrl/Cmd + 1`) with animation
- [x] Delete paste from sidebar (discard `×` button on each paste item)
- [x] Group list in sidebar
- [x] Create / rename / delete group
- [x] Assign paste to group
- [x] Filter sidebar by group

### State & Sync
- [x] Zustand store: pastes slice (title, content, open tabs, activeId)
- [x] openTabIds slice tracks open tabs independently of full pastes list
- [x] Tab-local state: each paste holds independent content
- [x] Lazy content fetch — content loaded on first tab open, not on startup
- [x] Zustand store: groups slice
- [x] Dirty state flag per paste
- [x] Unsynced indicator (dot in tab title)
- [x] On-startup: load all pastes from API into Zustand
- [x] Debounced persistence (write to backend after idle, ~800ms)
- [x] Retry queue: exponential backoff, max 3 attempts
- [x] Server-side write failure logging (paste ID + timestamp)

### Whiteboards
- [x] `whiteboards` table in SQLite (cascade on note delete) and `/api/pastes/:id/whiteboard` routes
- [x] Client save queue (`boardSync.ts`) and one-time `localStorage` migration
- [x] Excalidraw pre-bundled for dev (`optimizeDeps.include`)

### Search
- [x] FlexSearch index on title + content
- [x] Index serialization to `localStorage` on each write
- [x] Index hydration from `localStorage` on startup, preserving cached content documents
- [x] Inline search (`Ctrl/Cmd + F`) — CodeMirror built-in panel
- [x] Global search (`Ctrl/Cmd + Shift + F`) across all pastes

### Keyboard Shortcuts
- [x] `Ctrl/Cmd + N` — new paste (new tab)
- [x] `Ctrl/Cmd + F` — inline search (CodeMirror built-in)
- [x] `Ctrl/Cmd + Shift + F` — global search
- [x] `Ctrl/Cmd + 1` — toggle sidebar
- [ ] `Alt + Click` — multi-cursor (CodeMirror 6 native, no custom binding needed)

### UX Polish
- [ ] Multi-cursor editing verified (CodeMirror 6 native API)
- [x] Apple HIG redesign (tokens, light/dark, accent colours, vibrancy, alerts, sheets)
- [x] Tiling workspace (dwindle splits, directional focus, swap, zoom, drag-to-tile)
- [x] Sliding tiling mode (columns, width presets, stacking, pan/resize, minimap, v3 layout migration)
- [x] Modular colour themes (6 families, light/dark, per-family variants: Catppuccin flavours, Gruvbox and Everforest contrast levels; per-theme syntax tokens, theme-default accent)
- [x] Folders: Unfiled last, Move to Folder (row chip, toolbar, `Ctrl+Alt+M`, New Folder…), forgiving drag-and-drop
- [x] Fountain-pen logo and favicon
- [x] Empty-note cleanup (client LRU policy + server sweep + guarded delete)
- [x] Command palette + single command registry
- [x] Plugin system (commands, settings, palette prompts, URL handlers; server plugin routes)
- [x] Blog Reader plugin (fetch → Readability → Markdown note in Blogs folder, side-by-side Read mode, dedupe, refresh)
- [x] Blog Reader read status (blue Unread / green Read badges in the notes list via the plugin `noteBadge` hook; pill, context menu, `Ctrl+Alt+Shift+B`)
- [x] Herdr connector (share notes with agents in herdr; attachments incl. whiteboard; summaries; Agents board panel; badges)
- [x] Book notes open the reader everywhere (notes list, tabs, drag); tile headers draggable; FLIP tile animation; iframes don't swallow drags
- [ ] Herdr: Agents board as a workspace tile beside the editor, margin marks on sent paragraphs, Docker Desktop host bridge
- [x] Plugin workspace tiles (`plugin` tile kind, `ctx.tiles`) and plugin editor modes (`editorMode`)
- [x] Plugins switch off and on cleanly (commands, keys, badges, panels, editor mode; tiles offer Turn On / Close Tile); overlays don't take focus back from an overlay opened on top
- [x] LaTeX plugin (live preview tile with KaTeX, server PDF compile with clickable errors and auto-recompile, `.tex` / PDF export, LaTeX syntax mode, TeX badges)
- [x] Books plugin (EPUB + PDF reader tile, Bookshelf view from the Books folder, local-first reading position, quote to note)
- [x] Books v2 reader: paged (Curl / Slide / Fade) or scroll, Paper theme per Velocity theme, Visual Options, tap zones / swipe / keys, exact reopen
- [x] Books v2 annotations: highlights in 4 styles and 5 colours with notes, bookmarks, drawer, `plugin_book_annotations` + API, local-first sync
- [x] Books highlights note (`<Book> — Highlights`) with `velocity://book/` links back into the book; in-note plugin links (`linkHandler`)
- [x] Books v2 E2E (`books-reading.spec.ts`), docs and screenshots (`docs/screenshots/books-v2/`)
- [x] Note-less workspace views and folder actions for plugins
- [x] Layout and tab restore across reloads
- [x] Sidebar toggle animation
- [x] Resizable sidebar columns (drag the folders / notes edge; double-click resets; arrow keys; `prefs.foldersWidth` / `notesWidth`)
- [x] CSS Modules applied to all components (global CSS limited to tokens + app reset/base styles)
- [x] Responsive layout
- [x] Motion system (`lib/motion.ts`): origin-aware reversible menus and sheets, rubber banding, cancellable presses and bigger tab targets, save-state peak-end, tile arcs/squash/follow-through, palette Recent / Suggested, delete motion, Reduce interface motion setting

### Quality & Reliability
- [x] API response envelope (`{ success, data?, error? }`) on all routes
- [x] Input validation on all API routes (Zod)
- [x] Unit tests: auto-save worker (dirty flag, revisions, retry queue), tiling engine, command registry, motion helpers, recent commands
- [x] Integration tests: API routes (paste CRUD, group CRUD), whiteboards, empty-note cleanup + Markdown export worker
- [x] E2E tests: paste creation, search, group assignment, tiling, offline sync (Playwright)

---

## Current Durability Status

The current UI is durable across reloads. Migrations run at server startup, paste and group CRUD APIs are wired, client bootstrap loads pastes/groups into Zustand, paste creation/deletion use server IDs, and `setContent` / `setTitle` / group assignment sync through debounced `PUT /api/pastes/:id` calls.

Remaining intentionally incomplete areas are tracked above: rich text mode is not implemented and multi-cursor behaviour has not been manually verified. Whiteboards are now durable in SQLite (synced across devices). Preferences (including theme) and the tile layout are still stored per browser in `localStorage`.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **Velocity** (7511 symbols, 21393 relationships, 655 execution flows).

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/Velocity/context` | Codebase overview, check index freshness |
| `gitnexus://repo/Velocity/clusters` | All functional areas |
| `gitnexus://repo/Velocity/processes` | All execution flows |
| `gitnexus://repo/Velocity/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
