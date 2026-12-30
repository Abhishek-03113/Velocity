import { runMigrations } from './db/migrate.ts'
import { startMarkdownSync } from './workers/markdownSync.ts'
import { startEmptyNoteCleanup } from './workers/emptyNoteCleanup.ts'
import { maxBytes } from './plugins/books/files.ts'

/** Migrates, starts the workers and listens. Shared by the web server (index.ts) and the desktop sidecar (desktop.ts). */
export function startServer(opts: { fetch: (req: Request) => Response | Promise<Response>; port: number; hostname?: string }) {
  runMigrations()
  startMarkdownSync()
  startEmptyNoteCleanup()

  return Bun.serve({
    fetch: opts.fetch,
    port: opts.port,
    hostname: opts.hostname,
    // Bun caps request bodies at 128 MB by default; Books uploads stream up to
    // BOOKS_MAX_BYTES (200 MB) and enforce that limit themselves with a clear 413.
    maxRequestBodySize: Math.max(256 * 1024 * 1024, maxBytes() + 16 * 1024 * 1024),
    // Herdr SSE and LaTeX compiles (30 s) can sit idle longer than Bun's 10 s default.
    idleTimeout: 0,
  })
}
