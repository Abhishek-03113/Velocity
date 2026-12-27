import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'a1'.repeat(16)
const ORIGIN = 'tauri://localhost'
const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

function spawnSidecar(dir: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(['bun', path.resolve(import.meta.dir, '../desktop.ts')], {
    cwd: dir,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      VELOCITY_TOKEN: TOKEN,
      CLIENT_URL: ORIGIN,
      DB_PATH: path.join(dir, 'velocity.db'),
      ASSETS_DIR: path.join(dir, 'assets'),
      BOOKS_DIR: path.join(dir, 'books'),
      DOCS_SYNC: 'off',
      ...env,
    },
  })
  cleanups.push(() => proc.kill('SIGKILL'))
  return proc
}

async function readPort(proc: ReturnType<typeof spawnSidecar>): Promise<number> {
  const reader = proc.stdout.getReader()
  let out = ''
  while (!out.includes('\n')) {
    const { done, value } = await reader.read()
    if (done) throw new Error(`exited before it was ready: ${out}`)
    out += new TextDecoder().decode(value)
  }
  const match = /^VELOCITY_READY (\{.*\})\n/.exec(out)
  assert.ok(match, `unexpected first line: ${out}`)
  return (JSON.parse(match[1]!) as { port: number }).port
}

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velocity-desktop-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('serves the API only under the token, and allows the webview origin', async () => {
  const proc = spawnSidecar(tempDir())
  const base = `http://127.0.0.1:${await readPort(proc)}`

  assert.equal((await fetch(`${base}/api/pastes`)).status, 404)
  assert.equal((await fetch(`${base}/${'b2'.repeat(16)}/api/pastes`)).status, 404)

  const res = await fetch(`${base}/${TOKEN}/api/pastes`, { headers: { Origin: ORIGIN } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN)
  assert.equal((await fetch(`${base}/${TOKEN}/api/plugins/books`)).status, 200)
})

test('exits when stdin closes and keeps the notes for the next start', async () => {
  const dir = tempDir()
  const first = spawnSidecar(dir)
  const port = await readPort(first)
  await fetch(`http://127.0.0.1:${port}/${TOKEN}/api/pastes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Kept', content: 'still here' }),
  })
  first.stdin.end()
  assert.equal(await first.exited, 0)

  const second = spawnSidecar(dir, { VELOCITY_PORT: String(port) })
  assert.equal(await readPort(second), port)
  const list = (await (await fetch(`http://127.0.0.1:${port}/${TOKEN}/api/pastes`)).json()) as { data: { title: string }[] }
  assert.deepEqual(list.data.map((p) => p.title), ['Kept'])
})

test('refuses to start without a strong token', async () => {
  assert.equal(await spawnSidecar(tempDir(), { VELOCITY_TOKEN: 'short' }).exited, 1)
})
