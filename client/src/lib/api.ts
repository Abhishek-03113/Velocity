import type { ApiResponse, Asset } from '../types'
import { desktopConfig } from './desktop'

/** API origin (no trailing slash): the desktop shell's local server, else the one from env. Empty ⇒ same-origin / proxy. */
export function apiBaseUrl(): string {
  const desktop = desktopConfig()
  if (desktop) return desktop.apiBase
  const raw = import.meta.env.VITE_API_URL
  if (typeof raw !== 'string' || !raw.trim()) return ''
  return raw.trim().replace(/\/$/, '')
}

const BASE_URL = apiBaseUrl()

async function request<T>(path: string, options: RequestInit = {}): Promise<ApiResponse<T>> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
  })
  const json = await res.json() as ApiResponse<T>
  if (!res.ok) throw new Error((json.error) ?? `HTTP ${res.status}`)
  return json
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
}

/** Portable path stored in markdown — never bake host/port into paste content. */
export function assetMarkdownUrl(asset: Pick<Asset, 'url' | 'id'>): string {
  if (asset.url.startsWith('/')) return asset.url
  return `/api/assets/${asset.id}`
}

/**
 * Resolve a media href for the browser using `VITE_API_URL`.
 * Relative `/api/...` paths stay same-origin when possible (Vite proxy / client
 * nginx both forward `/api`), so <img> loads don't depend on a second host/port.
 */
export function resolveMediaUrl(href: string): string {
  const trimmed = href.trim()
  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('velocity-pending:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    return trimmed
  }
  const path = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  // Browser: prefer same-origin /api so docker client (:37801) and vite proxy work.
  // The desktop webview has no proxy, so it needs the full URL.
  if (typeof window !== 'undefined' && path.startsWith('/api/') && !desktopConfig()) {
    return path
  }
  const base = apiBaseUrl()
  return base ? `${base}${path}` : path
}

/** Upload a data URL and return the stored asset row. */
export async function uploadAssetDataUrl(dataUrl: string): Promise<Asset> {
  const res = await api.post<Asset>('/api/assets', { data_url: dataUrl })
  if (!res.success || !res.data) {
    throw new Error(res.error ?? 'Asset upload failed')
  }
  return res.data
}
