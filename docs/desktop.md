# Desktop app

Velocity also runs as a desktop app for macOS, Windows and Linux. A [Tauri 2](https://tauri.app) window shows the same client, and the same Bun server runs beside it as a bundled program. There is no second backend to maintain, and nothing to install or start first.

## Build and run

You need Bun, [Rust](https://rustup.rs) and Tauri's [system packages](https://tauri.app/start/prerequisites/).

```bash
bun run install:all && bun install --cwd desktop
```

```bash
bun run dev:desktop      # the app with Vite hot reload
```

```bash
bun run build:desktop    # installers in desktop/src-tauri/target/release/bundle
```

After a server change, restart `dev:desktop`: the server is compiled once at the start. Each system builds only its own installers. `.github/workflows/desktop.yml` builds all of them.

The builds aren't signed with a developer certificate. macOS and Windows warn about that the first time the app opens.

## Where things are

| | macOS | Windows | Linux |
|---|---|---|---|
| Data folder | `~/Library/Application Support/<id>` | `%APPDATA%\<id>` | `~/.local/share/<id>` |
| Server log | `~/Library/Logs/<id>` | `%LOCALAPPDATA%\<id>\logs` | `~/.local/share/<id>/logs` |

`<id>` is `io.github.abhishek-03113.velocity`. The data folder holds `velocity.db`, `assets/` and `books/`.

Notes are also exported as Markdown to `~/velocity_docs_desktop`. The self-hosted server uses `~/velocity_docs`. The two must stay apart because the exporter deletes the files of notes it doesn't know.

### Bring your notes from a self-hosted server

The desktop app starts empty. To move existing notes, stop the server, quit the app, and copy the contents of the server's `data/` folder into the data folder. This replaces the notes already in the app. The two copies don't sync afterwards.

### Server settings

The server reads an optional `.env` file in the data folder. Use it for the settings in `.env.example`, for example `HERDR_CONNECTOR_TOKEN` or `LATEX_BIN_DIR`. The app sets the port, the paths and `CLIENT_URL` itself, and those can't be changed there.

## How it works

1. `desktop/src-tauri/src/main.rs` makes a random token and starts the server (`server/desktop.ts`, compiled by `desktop/scripts/build-sidecar.ts`).
2. The server listens on a free port on `127.0.0.1` and prints `VELOCITY_READY {"port":N}`.
3. The window opens with `window.__VELOCITY_DESKTOP__.apiBase` set to `http://127.0.0.1:N/<token>`. `apiBaseUrl()` in the client returns it, so every request goes there.

- **The page has a fixed address.** It is served from `tauri://localhost` (`http://tauri.localhost` on Windows), not from the server's port. `localStorage` holds the preferences, the layout and the search index, and belongs to an address.
- **The token is part of the path.** Any program or web page on the computer can reach a local port. Without the token the server answers 404. A path also works for images and PDFs, which can't send a header.
- **The server can't outlive the app.** It exits when its stdin closes, which the system does even if the app is killed. If the server crashes, the app restarts it on the same port and the client's save queue catches up.
- **Closing waits for saves.** A closing native window doesn't raise `pagehide`, so `client/src/lib/desktop.ts` raises it and waits up to 3 seconds for the writes.
- **Links leave the window.** Web and mail links open in the user's own programs (`navigation.rs`). Files are saved through a system dialog (`client/src/lib/saveFile.ts`).

## Tests

- `cd server && bun test tests/desktop.test.ts` checks the token, the clean stop and the restart on real processes.
- `cd desktop/src-tauri && cargo test` checks the server supervisor and the link rules.
- `desktop/scripts/smoke.ts` drives the built app on Linux through WebDriver. The commands are at the top of the file.

## Known limits

- Without a TeX engine, LaTeX export prints the preview. macOS web views may ignore that print request.
- Quitting from the Dock or logging out of macOS skips the wait for saves. Edits from the last second can be lost.
- There is no automatic update.
