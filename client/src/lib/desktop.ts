/**
 * The desktop (Tauri) side of the client. The shell injects `window.__VELOCITY_DESKTOP__` before any script
 * runs; in a browser it is missing and everything here is inert.
 */
interface DesktopConfig {
  /** Origin and secret path of the local server, e.g. `http://127.0.0.1:41233/<token>`. */
  apiBase: string
}

declare global {
  interface Window {
    __VELOCITY_DESKTOP__?: DesktopConfig
  }
}

export function desktopConfig(): DesktopConfig | null {
  return typeof window === 'undefined' ? null : (window.__VELOCITY_DESKTOP__ ?? null)
}

const POLL_MS = 25
/** Quiet polls in a row before the queues count as empty: a finished write may start a follow-up. */
const QUIET_POLLS = 3

/** Counts writes (not reads, not event streams) going through `window.fetch`. */
export function trackWrites(target: Pick<Window, 'fetch'> = window): () => number {
  const original = target.fetch.bind(target)
  let active = 0
  target.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method === 'GET' || method === 'HEAD') return original(input, init)
    active += 1
    try {
      return await original(input, init)
    } finally {
      active -= 1
    }
  }) as typeof fetch
  return () => active
}

/**
 * Sends everything unsaved and waits for it. Closing a native window destroys the page without `pagehide`,
 * so this raises the events the save queues already flush on. Gives up after `timeoutMs` so the app can always quit.
 */
export async function flushBeforeClose(activeWrites: () => number, timeoutMs = 3000): Promise<void> {
  window.dispatchEvent(new Event('beforeunload'))
  window.dispatchEvent(new Event('pagehide'))
  const deadline = Date.now() + timeoutMs
  for (let quiet = 0; quiet < QUIET_POLLS && Date.now() < deadline; ) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    quiet = activeWrites() === 0 ? quiet + 1 : 0
  }
}

export async function installDesktop(): Promise<void> {
  if (!desktopConfig()) return
  const activeWrites = trackWrites()
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  // Tauri destroys the window once this handler resolves.
  await getCurrentWindow().onCloseRequested(() => flushBeforeClose(activeWrites))
}
