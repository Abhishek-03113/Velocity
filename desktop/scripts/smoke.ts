/**
 * Drives the real desktop binary on Linux through WebDriver, in a throwaway home folder.
 *
 *   bun run build --no-bundle && xvfb-run -a dbus-run-session bun run test:smoke
 *
 * Pass another binary, such as the AppImage, as the first argument.
 * Needs `cargo install tauri-driver --locked` and the webkit2gtk-driver, openbox and wmctrl packages.
 */
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const binary = path.resolve(process.argv[2] ?? path.join(import.meta.dir, '../src-tauri/target/release/velocity'))
const shots = process.env.SMOKE_SHOTS_DIR
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'velocity-smoke-'))
const dataDir = path.join(home, '.local/share/io.github.abhishek-03113.velocity')
const DRIVER = 'http://127.0.0.1:4444'
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'

const windowManager = Bun.spawn(['openbox'], { stdout: 'ignore', stderr: 'ignore' })
const driver = Bun.spawn(['tauri-driver'], {
  stdout: 'ignore',
  stderr: 'inherit',
  env: {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
  },
})

async function wd<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`${DRIVER}${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = (await res.json()) as { value: T & { error?: string; message?: string } }
  if (!res.ok) throw new Error(`${method} ${url}: ${json.value?.error} ${json.value?.message}`)
  return json.value
}

async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 15_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value as NonNullable<T>
    } catch (err) {
      last = err
    }
    await Bun.sleep(100)
  }
  throw new Error(`Timed out: ${what}${last ? ` (${String(last)})` : ''}`)
}

async function launch() {
  const { sessionId } = await wd<{ sessionId: string }>('POST', '/session', {
    capabilities: { alwaysMatch: { 'tauri:options': { application: binary } } },
  })
  const s = `/session/${sessionId}`
  return {
    js: <T>(script: string, ...args: unknown[]) => wd<T>('POST', `${s}/execute/async`, {
      script: `const done = arguments[arguments.length - 1]; (async (...args) => { ${script} })(...arguments).then(done, (e) => done('ERR ' + e))`,
      args,
    }),
    async type(selector: string, text: string) {
      const el = await until(selector, () => wd<Record<string, string>>('POST', `${s}/element`, { using: 'css selector', value: selector }))
      await wd('POST', `${s}/element/${el[ELEMENT]}/click`, {})
      await wd('POST', `${s}/element/${el[ELEMENT]}/value`, { text })
    },
    async shot(name: string) {
      if (!shots) return
      fs.mkdirSync(shots, { recursive: true })
      fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(await wd<string>('GET', `${s}/screenshot`), 'base64'))
    },
    /**
     * Closes through the window manager, as the title bar button does. WebDriver's own close would unload the
     * page the browser way, with a `pagehide` that a native close never sends.
     */
    close: () => assert.equal(Bun.spawnSync(['wmctrl', '-F', '-c', 'Velocity']).exitCode, 0, 'wmctrl found no window'),
    end: () => wd('DELETE', s).catch(() => undefined),
  }
}

/** The running sidecar of this test's app (its working directory is the data folder). */
function sidecarPid(): number | null {
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (fs.readlinkSync(`/proc/${pid}/cwd`) === dataDir && fs.readlinkSync(`/proc/${pid}/exe`).includes('velocity-server')) return Number(pid)
    } catch {
      // gone, or not ours
    }
  }
  return null
}

function savedNotes(): string[] {
  const db = new Database(path.join(dataDir, 'velocity.db'), { readonly: true })
  try {
    return (db.query('SELECT content FROM pastes').all() as { content: string | null }[]).map((r) => r.content ?? '')
  } finally {
    db.close()
  }
}

async function step(name: string, run: () => Promise<void>) {
  const started = Date.now()
  await run()
  console.log(`ok  ${name} (${Date.now() - started} ms)`)
}

let app: Awaited<ReturnType<typeof launch>> | null = null
try {
  await until('tauri-driver', () => wd('GET', '/status'))
  app = await until('the app window', launch, 30_000)

  let base = ''
  await step('the page runs on its own origin and reaches the bundled server', async () => {
    base = await app!.js<string>('return window.__VELOCITY_DESKTOP__.apiBase')
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}$/)
    assert.equal(await app!.js('return location.origin'), 'tauri://localhost')
    assert.equal(await app!.js(`return (await fetch(args[0] + '/api/pastes')).status`, base), 200)
    assert.equal((await fetch(new URL('/api/pastes', base))).status, 404)
  })

  await step('typing in the editor reaches the data folder', async () => {
    await app!.js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: 'n', ctrlKey: true, altKey: true, bubbles: true }))`)
    await app!.type('.cm-content', 'Saved by autosave')
    await until('the autosaved note', () => savedNotes().some((n) => n.includes('Saved by autosave')))
    await app!.shot('editor')
  })

  await step('images uploaded to a note load from the bundled server', async () => {
    const size = await app!.js(
      `const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
       const res = await fetch(args[0] + '/api/assets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data_url: png }) })
       const img = new Image()
       img.src = args[0] + (await res.json()).data.url
       await img.decode()
       return img.naturalWidth`,
      base,
    )
    assert.equal(size, 1)
  })

  await step('a crashed server comes back on the same address', async () => {
    const pid = sidecarPid()
    assert.ok(pid)
    process.kill(pid, 'SIGKILL')
    await until('a new server', () => {
      const next = sidecarPid()
      return next && next !== pid
    })
    await until('the API', async () => (await app!.js(`return (await fetch(args[0] + '/api/pastes')).status`, base)) === 200)
  })

  await step('an edit made right before closing is saved, and the server stops', async () => {
    await app!.type('.cm-content', ' then closed at once')
    app!.close()
    await until('the server to stop', () => sidecarPid() === null)
    assert.ok(savedNotes().some((n) => n.includes('then closed at once')), `saved: ${JSON.stringify(savedNotes())}`)
  })
  await app.end()

  await step('a second start shows the same notes', async () => {
    app = await until('the app window', launch, 30_000)
    await until('the note', () => app!.js<boolean>(`return document.body.innerText.includes('then closed at once')`))
    await app.shot('reopened')
  })

  await step('killing the app also stops the server', async () => {
    const pid = sidecarPid()
    assert.ok(pid)
    const parent = Number(/^PPid:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))![1])
    process.kill(parent, 'SIGKILL')
    await until('the server to stop', () => sidecarPid() === null)
  })
} catch (err) {
  await app?.shot('failure').catch(() => undefined)
  const log = path.join(dataDir, 'logs/server.log')
  if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8'))
  throw err
} finally {
  driver.kill()
  windowManager.kill()
  fs.rmSync(home, { recursive: true, force: true })
}
