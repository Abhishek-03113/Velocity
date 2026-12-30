/**
 * Entry point of the desktop sidecar: this server compiled to one binary and run by the Tauri shell
 * (desktop/src-tauri/src/sidecar.rs), which sets every path through the environment.
 *
 * - Listens on loopback only and prints `VELOCITY_READY {"port":N}` once it accepts requests.
 * - Every route sits under `/<VELOCITY_TOKEN>/`. Other programs and web pages can reach a loopback port,
 *   and a secret in the path also covers `<img>` and PDF URLs, which can't carry a header.
 * - Exits when stdin closes, so it never outlives the shell, even when the shell is killed.
 */
import { Hono } from 'hono'
import { createApp } from './app.ts'
import { db } from './db/client.ts'
import { startServer } from './serve.ts'

const token = process.env.VELOCITY_TOKEN ?? ''
if (!/^[a-z0-9]{32,}$/.test(token)) {
  console.error('VELOCITY_TOKEN must be at least 32 lowercase letters or digits')
  process.exit(1)
}
// TeX engines started by the LaTeX plugin inherit the environment.
delete process.env.VELOCITY_TOKEN

const server = startServer({
  fetch: new Hono().route(`/${token}`, createApp({ log: false })).fetch,
  hostname: '127.0.0.1',
  port: Number(process.env.VELOCITY_PORT ?? 0),
})
console.log(`VELOCITY_READY ${JSON.stringify({ port: server.port })}`)

for await (const _ of Bun.stdin.stream()) {
  // The shell sends nothing; this waits for the pipe to close.
}
await Promise.race([server.stop(), Bun.sleep(1000)])
db.close()
process.exit(0)
