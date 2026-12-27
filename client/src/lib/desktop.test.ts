import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiBaseUrl, resolveMediaUrl } from './api'
import { flushBeforeClose, trackWrites } from './desktop'

afterEach(() => {
  delete window.__VELOCITY_DESKTOP__
})

describe('API addresses', () => {
  it('keeps media on the page origin in a browser', () => {
    expect(resolveMediaUrl('/api/assets/7')).toBe('/api/assets/7')
  })

  it('points the API and media at the local server on desktop', () => {
    window.__VELOCITY_DESKTOP__ = { apiBase: 'http://127.0.0.1:4100/secret' }
    expect(apiBaseUrl()).toBe('http://127.0.0.1:4100/secret')
    expect(resolveMediaUrl('/api/assets/7')).toBe('http://127.0.0.1:4100/secret/api/assets/7')
    expect(resolveMediaUrl('https://example.com/a.png')).toBe('https://example.com/a.png')
  })
})

describe('flushBeforeClose', () => {
  it('waits for a write started on pagehide and for its follow-up', async () => {
    const finished: string[] = []
    const target = {
      fetch: vi.fn(async (url: string) => {
        await new Promise((r) => setTimeout(r, 40))
        finished.push(url)
        return new Response()
      }) as unknown as typeof fetch,
    }
    const active = trackWrites(target)
    const save = () => void target.fetch('first', { method: 'POST' }).then(() => target.fetch('second', { method: 'PUT' }))
    window.addEventListener('pagehide', save, { once: true })
    await flushBeforeClose(active)
    expect(finished).toEqual(['first', 'second'])
  })

  it('does not wait for reads such as an open event stream', async () => {
    const target = { fetch: (() => new Promise(() => undefined)) as unknown as typeof fetch }
    const active = trackWrites(target)
    void target.fetch('stream')
    expect(active()).toBe(0)
  })

  it('lets the app quit when a write never finishes', async () => {
    const started = Date.now()
    await flushBeforeClose(() => 1, 100)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
