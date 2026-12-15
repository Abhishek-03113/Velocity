/**
 * Books in the browser-only build (`VITE_APP_ENV=production`, see lib/runtime.ts).
 *
 * There is no server, so the routes of `/api/plugins/books` are answered here from IndexedDB:
 * book rows, the EPUB / PDF files (as Blobs, which the browser keeps on disk rather than in
 * memory) and annotations. Books are far too large for the localStorage database the rest of the
 * browser-only build uses (lib/local/), so they live in their own IndexedDB database.
 *
 * The contract mirrors server/plugins/books (index.ts, store.ts, annotations.ts): same shapes,
 * same ordering, same duplicate rule (one row per SHA-256) and the same bookmark de-duplication.
 * `file_url` is a `blob:` URL made once per book, so epub.js, pdf.js and downloads read it like any
 * other URL. Covers are kept on the row as a scaled JPEG data URL.
 */
import type { Book, BookAnnotation, BookStatus } from './types'
import type { BookFormat } from './reader/types'

const DB_NAME = 'velocity-books'
const DB_VERSION = 1
const BOOKS = 'books'
const FILES = 'files'
const ANNOTATIONS = 'annotations'

export const LOCAL_MAX_BYTES = 200 * 1024 * 1024

/** A stored row: a Book without its runtime `file_url`. */
type BookRow = Omit<Book, 'file_url'>

export class LocalBooksError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'LocalBooksError'
    this.status = status
  }
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new LocalBooksError('This browser has no IndexedDB, so books can’t be stored', 500))
        return
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(BOOKS)) {
          const books = db.createObjectStore(BOOKS, { keyPath: 'id', autoIncrement: true })
          books.createIndex('sha256', 'sha256', { unique: true })
        }
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES)
        if (!db.objectStoreNames.contains(ANNOTATIONS)) {
          const notes = db.createObjectStore(ANNOTATIONS, { keyPath: 'id', autoIncrement: true })
          notes.createIndex('book_id', 'book_id', { unique: false })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        // Another tab upgraded the schema: let it, and reopen on next use.
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => {
        dbPromise = null
        reject(req.error ?? new LocalBooksError('Couldn’t open the books database', 500))
      }
      req.onblocked = () => {
        dbPromise = null
        reject(new LocalBooksError('Close other Velocity tabs to finish updating the books database', 500))
      }
    })
  }
  return dbPromise
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new LocalBooksError('Storage write was cancelled', 500))
  })
}

function quotaAware(err: unknown): never {
  if (err instanceof LocalBooksError) throw err
  const name = (err as { name?: string } | null)?.name
  if (name === 'QuotaExceededError') {
    throw new LocalBooksError('Browser storage is full. Remove a book or free up space and try again', 507)
  }
  throw new LocalBooksError('Couldn’t save to browser storage', 500)
}

/** SQLite-style UTC timestamp, 'YYYY-MM-DD HH:MM:SS', as the server writes it (parseServerTime reads it). */
export function sqlNow(date = new Date()): string {
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

// ── file URLs ──

/** book id -> blob: URL. One per book for the life of the page; revoked when the book is removed. */
const fileUrls = new Map<number, string>()

async function fileUrlFor(row: BookRow): Promise<string> {
  const cached = fileUrls.get(row.id)
  if (cached) return cached
  const db = await openDb()
  const blob = (await done(db.transaction(FILES).objectStore(FILES).get(row.id))) as Blob | undefined
  if (!blob) return ''
  const typed = blob.type ? blob : new Blob([blob], { type: mimeFor(row.format) })
  const url = URL.createObjectURL(typed)
  fileUrls.set(row.id, url)
  return url
}

function forgetFileUrl(id: number): void {
  const url = fileUrls.get(id)
  if (!url) return
  fileUrls.delete(id)
  URL.revokeObjectURL(url)
}

async function toBook(row: BookRow): Promise<Book> {
  return { ...row, file_url: await fileUrlFor(row) }
}

const mimeFor = (format: BookFormat) => (format === 'pdf' ? 'application/pdf' : 'application/epub+zip')

// ── helpers that mirror server/plugins/books/files.ts ──

/** 'pdf' | 'epub' from the first bytes, or null (same test as the server's sniffFile). */
export function sniffBytes(head: Uint8Array): BookFormat | null {
  const latin1 = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to))
  const text = latin1(0, Math.min(head.length, 1024))
  if (text.includes('%PDF-')) return 'pdf'
  if (
    head.length >= 58 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    head[2] === 0x03 &&
    head[3] === 0x04 &&
    latin1(30, 38) === 'mimetype' &&
    latin1(38, 58) === 'application/epub+zip'
  ) {
    return 'epub'
  }
  return null
}

export function sanitizeFileName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]+/g, '_').trim().slice(0, 255)
}

export function titleFromFileName(name: string): string {
  const base = name.replace(/\.(epub|pdf)$/i, '').trim()
  return (base || 'Untitled book').slice(0, 300)
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Ask the browser not to evict our storage under pressure. Best effort, once per page. */
let persistAsked = false
function askPersist(): void {
  if (persistAsked) return
  persistAsked = true
  try {
    void navigator.storage?.persist?.().catch(() => {})
  } catch {
    /* not supported */
  }
}

// ── books ──

function sortBooks(rows: BookRow[]): BookRow[] {
  // ORDER BY last_opened_at IS NULL, last_opened_at DESC, created_at DESC, id DESC
  return rows.sort((a, b) => {
    if ((a.last_opened_at === null) !== (b.last_opened_at === null)) return a.last_opened_at === null ? 1 : -1
    if (a.last_opened_at !== b.last_opened_at) return (b.last_opened_at ?? '') < (a.last_opened_at ?? '') ? -1 : 1
    if (a.created_at !== b.created_at) return b.created_at < a.created_at ? -1 : 1
    return b.id - a.id
  })
}

async function allRows(): Promise<BookRow[]> {
  const db = await openDb()
  return (await done(db.transaction(BOOKS).objectStore(BOOKS).getAll())) as BookRow[]
}

async function getRow(id: number): Promise<BookRow | undefined> {
  const db = await openDb()
  return (await done(db.transaction(BOOKS).objectStore(BOOKS).get(id))) as BookRow | undefined
}

export async function listLocalBooks(): Promise<Book[]> {
  return Promise.all(sortBooks(await allRows()).map(toBook))
}

async function requireRow(id: number): Promise<BookRow> {
  const row = Number.isInteger(id) && id > 0 ? await getRow(id) : undefined
  if (!row) throw new LocalBooksError('Book not found', 404)
  return row
}

export async function getLocalBook(id: number): Promise<Book> {
  return toBook(await requireRow(id))
}

const PATCH_KEYS = ['title', 'author', 'cover_url', 'position', 'progress', 'status', 'page_count', 'settings'] as const
const STATUSES: BookStatus[] = ['unread', 'reading', 'finished']

function validatePatch(patch: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (key !== 'opened' && !(PATCH_KEYS as readonly string[]).includes(key)) throw new LocalBooksError(`Unknown field: ${key}`, 400)
  }
  if (patch.title !== undefined && (typeof patch.title !== 'string' || !patch.title.trim())) throw new LocalBooksError('title is required', 400)
  if (patch.progress !== undefined && (typeof patch.progress !== 'number' || patch.progress < 0 || patch.progress > 1)) {
    throw new LocalBooksError('progress must be between 0 and 1', 400)
  }
  if (patch.status !== undefined && !STATUSES.includes(patch.status as BookStatus)) throw new LocalBooksError('Invalid status', 400)
  if (patch.settings != null) {
    let ok = false
    try {
      const parsed: unknown = JSON.parse(String(patch.settings))
      ok = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    } catch {
      ok = false
    }
    if (!ok) throw new LocalBooksError('settings must be a JSON object', 400)
  }
}

export async function patchLocalBook(id: number, patch: Record<string, unknown>): Promise<Book> {
  validatePatch(patch)
  const db = await openDb()
  const tx = db.transaction(BOOKS, 'readwrite')
  const store = tx.objectStore(BOOKS)
  const row = (await done(store.get(id))) as BookRow | undefined
  if (!row) throw new LocalBooksError('Book not found', 404)
  const next: BookRow = { ...row }
  for (const key of PATCH_KEYS) {
    const v = patch[key]
    if (v !== undefined) (next as Record<string, unknown>)[key] = key === 'title' ? String(v).trim() : v
  }
  const now = sqlNow()
  if (patch.opened === true) next.last_opened_at = now
  next.updated_at = now
  store.put(next)
  await committed(tx).catch(quotaAware)
  return toBook(next)
}

export async function deleteLocalBook(id: number): Promise<{ id: number }> {
  const db = await openDb()
  const tx = db.transaction([BOOKS, FILES, ANNOTATIONS], 'readwrite')
  const books = tx.objectStore(BOOKS)
  const row = (await done(books.get(id))) as BookRow | undefined
  if (!row) throw new LocalBooksError('Book not found', 404)
  books.delete(id)
  tx.objectStore(FILES).delete(id)
  const notes = tx.objectStore(ANNOTATIONS)
  const keys = await done(notes.index('book_id').getAllKeys(id))
  for (const key of keys) notes.delete(key)
  await committed(tx)
  forgetFileUrl(id)
  return { id }
}

export interface LocalUpload {
  book: Book
  duplicate: boolean
}

/** Store a dropped or picked file. Progress is reported as the file is read (0..1). */
export async function uploadLocalBook(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<LocalUpload> {
  if (signal?.aborted) throw new LocalBooksError('Cancelled', 0)
  if (file.size > LOCAL_MAX_BYTES) throw new LocalBooksError('Too large', 413)
  if (file.size === 0) throw new LocalBooksError('Empty file', 400)
  const format = sniffBytes(new Uint8Array(await file.slice(0, 1024).arrayBuffer()))
  if (!format) throw new LocalBooksError('Only EPUB and PDF files are supported', 415)
  onProgress(0.2)
  const data = await file.arrayBuffer()
  if (signal?.aborted) throw new LocalBooksError('Cancelled', 0)
  onProgress(0.5)
  const sha256 = await sha256Hex(data)
  onProgress(0.7)

  const db = await openDb()
  const existing = (await done(db.transaction(BOOKS).objectStore(BOOKS).index('sha256').get(sha256))) as BookRow | undefined
  if (existing) {
    onProgress(1)
    return { book: await toBook(existing), duplicate: true }
  }
  if (signal?.aborted) throw new LocalBooksError('Cancelled', 0)

  askPersist()
  const name = sanitizeFileName(file.name)
  const now = sqlNow()
  const row: Omit<BookRow, 'id'> = {
    format,
    title: titleFromFileName(name),
    author: null,
    file_name: name || `book.${format}`,
    byte_size: file.size,
    sha256,
    cover_url: null,
    position: null,
    progress: 0,
    status: 'unread',
    page_count: null,
    settings: null,
    last_opened_at: null,
    created_at: now,
    updated_at: now,
  }
  const tx = db.transaction([BOOKS, FILES], 'readwrite')
  const id = Number(await done(tx.objectStore(BOOKS).add(row)))
  tx.objectStore(FILES).put(new Blob([data], { type: mimeFor(format) }), id)
  await committed(tx).catch(quotaAware)
  onProgress(1)
  return { book: await toBook({ ...row, id }), duplicate: false }
}

// ── annotations (mirror server/plugins/books/annotations.ts) ──

const KINDS = ['highlight', 'bookmark', 'quote'] as const
const COLORS = ['yellow', 'green', 'blue', 'pink', 'orange'] as const
const STYLES = ['highlight', 'underline', 'strike', 'squiggle', 'sketch', 'double', 'dotted', 'dashed', 'curly'] as const

function sortAnnotations(rows: BookAnnotation[]): BookAnnotation[] {
  // ORDER BY progress ASC, created_at ASC, id ASC
  return rows.sort((a, b) => a.progress - b.progress || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) || a.id - b.id)
}

async function annotationsOf(bookId: number): Promise<BookAnnotation[]> {
  const db = await openDb()
  return (await done(db.transaction(ANNOTATIONS).objectStore(ANNOTATIONS).index('book_id').getAll(bookId))) as BookAnnotation[]
}

export async function listLocalAnnotations(bookId: number): Promise<BookAnnotation[]> {
  await requireRow(bookId)
  return sortAnnotations(await annotationsOf(bookId))
}

function str(v: unknown, max: number, field: string, required: boolean): string | null {
  if (v === undefined || v === null) {
    if (required) throw new LocalBooksError(`${field} is required`, 400)
    return null
  }
  if (typeof v !== 'string') throw new LocalBooksError(`${field} must be text`, 400)
  if (required && v.length === 0) throw new LocalBooksError(`${field} is required`, 400)
  if (v.length > max) throw new LocalBooksError(`${field} is too long`, 400)
  return v
}

export async function addLocalAnnotation(bookId: number, body: Record<string, unknown>): Promise<BookAnnotation> {
  await requireRow(bookId)
  const kind = body.kind
  if (!(KINDS as readonly unknown[]).includes(kind)) throw new LocalBooksError('kind must be highlight, bookmark or quote', 400)
  const locator = str(body.locator, 4000, 'locator', true)!
  const progress = body.progress
  if (typeof progress !== 'number' || progress < 0 || progress > 1) throw new LocalBooksError('progress must be between 0 and 1', 400)
  const page = body.page
  if (page != null && (typeof page !== 'number' || !Number.isInteger(page) || page < 1)) throw new LocalBooksError('page must be 1 or more', 400)
  const text = str(body.text, 10000, 'text', kind !== 'bookmark')
  let color: BookAnnotation['color'] = null
  let style: BookAnnotation['style'] = null
  if (kind === 'highlight') {
    if (!(COLORS as readonly unknown[]).includes(body.color)) throw new LocalBooksError('color is required for highlights', 400)
    if (!(STYLES as readonly unknown[]).includes(body.style)) throw new LocalBooksError('style is required for highlights', 400)
    color = body.color as BookAnnotation['color']
    style = body.style as BookAnnotation['style']
  }

  if (kind === 'bookmark') {
    const existing = (await annotationsOf(bookId))
      .filter((a) => a.kind === 'bookmark' && a.locator === locator)
      .sort((a, b) => a.id - b.id)[0]
    if (existing) return existing
  }

  const now = sqlNow()
  const row: Omit<BookAnnotation, 'id'> = {
    book_id: bookId,
    kind: kind as BookAnnotation['kind'],
    locator,
    text,
    note: str(body.note, 10000, 'note', false),
    color,
    style,
    chapter: str(body.chapter, 300, 'chapter', false),
    progress,
    page: (page as number | null | undefined) ?? null,
    created_at: now,
    updated_at: now,
  }
  const db = await openDb()
  const tx = db.transaction(ANNOTATIONS, 'readwrite')
  const id = Number(await done(tx.objectStore(ANNOTATIONS).add(row)))
  await committed(tx).catch(quotaAware)
  return { ...row, id }
}

async function requireAnnotation(bookId: number, id: number): Promise<BookAnnotation> {
  await requireRow(bookId)
  const db = await openDb()
  const row = (await done(db.transaction(ANNOTATIONS).objectStore(ANNOTATIONS).get(id))) as BookAnnotation | undefined
  if (!row || row.book_id !== bookId) throw new LocalBooksError('Annotation not found', 404)
  return row
}

export async function patchLocalAnnotation(bookId: number, id: number, patch: Record<string, unknown>): Promise<BookAnnotation> {
  for (const key of Object.keys(patch)) {
    if (!['color', 'style', 'note'].includes(key)) throw new LocalBooksError(`Unknown field: ${key}`, 400)
  }
  if (patch.color !== undefined && !(COLORS as readonly unknown[]).includes(patch.color)) throw new LocalBooksError('invalid color', 400)
  if (patch.style !== undefined && !(STYLES as readonly unknown[]).includes(patch.style)) throw new LocalBooksError('invalid style', 400)
  const row = await requireAnnotation(bookId, id)
  if (row.kind !== 'highlight' && (patch.color !== undefined || patch.style !== undefined)) {
    throw new LocalBooksError(`${row.kind === 'quote' ? 'Quotes' : 'Bookmarks'} have no color or style`, 400)
  }
  const next: BookAnnotation = {
    ...row,
    color: (patch.color as BookAnnotation['color'] | undefined) ?? row.color,
    style: (patch.style as BookAnnotation['style'] | undefined) ?? row.style,
    note: patch.note !== undefined ? str(patch.note, 10000, 'note', false) : row.note,
    updated_at: sqlNow(),
  }
  const db = await openDb()
  const tx = db.transaction(ANNOTATIONS, 'readwrite')
  tx.objectStore(ANNOTATIONS).put(next)
  await committed(tx).catch(quotaAware)
  return next
}

export async function deleteLocalAnnotation(bookId: number, id: number): Promise<{ id: number }> {
  await requireAnnotation(bookId, id)
  const db = await openDb()
  const tx = db.transaction(ANNOTATIONS, 'readwrite')
  tx.objectStore(ANNOTATIONS).delete(id)
  await committed(tx)
  return { id }
}

export async function deleteLocalAnnotationsOfKind(bookId: number, kind: string): Promise<{ deleted: number }> {
  await requireRow(bookId)
  if (!(KINDS as readonly string[]).includes(kind)) throw new LocalBooksError('kind must be highlight, bookmark or quote', 400)
  const ids = (await annotationsOf(bookId)).filter((a) => a.kind === kind).map((a) => a.id)
  const db = await openDb()
  const tx = db.transaction(ANNOTATIONS, 'readwrite')
  for (const id of ids) tx.objectStore(ANNOTATIONS).delete(id)
  await committed(tx)
  return { deleted: ids.length }
}

// ── the route table (path relative to /api/plugins/books) ──

function parseBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== 'string' || !init.body) return {}
  try {
    const parsed: unknown = JSON.parse(init.body)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    /* fall through */
  }
  throw new LocalBooksError('Expected a JSON body', 400)
}

/** Answer one books request in-process. Resolves with the envelope's `data`; rejects with a LocalBooksError. */
export async function handleLocalBooks(path: string, init: RequestInit = {}): Promise<unknown> {
  const method = (init.method ?? 'GET').toUpperCase()
  const [pathname, query = ''] = path.split('?')
  const parts = pathname!.split('/').filter(Boolean)
  const num = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : NaN)

  if (parts.length === 0) {
    if (method === 'GET') return listLocalBooks()
  } else if (parts.length === 1) {
    const id = num(parts[0])
    if (method === 'GET') return getLocalBook(id)
    if (method === 'PATCH') return patchLocalBook(id, parseBody(init))
    if (method === 'DELETE') return deleteLocalBook(id)
  } else if (parts[1] === 'annotations') {
    const id = num(parts[0])
    if (parts.length === 2) {
      if (method === 'GET') return listLocalAnnotations(id)
      if (method === 'POST') return addLocalAnnotation(id, parseBody(init))
      if (method === 'DELETE') return deleteLocalAnnotationsOfKind(id, new URLSearchParams(query).get('kind') ?? '')
    } else if (parts.length === 3) {
      const aid = num(parts[2])
      if (method === 'PATCH') return patchLocalAnnotation(id, aid, parseBody(init))
      if (method === 'DELETE') return deleteLocalAnnotation(id, aid)
    }
  }
  throw new LocalBooksError('Not found', 404)
}

/** Every stored book's size, for the Storage sheet. */
export async function localBooksUsage(): Promise<{ count: number; bytes: number }> {
  try {
    const rows = await allRows()
    return { count: rows.length, bytes: rows.reduce((n, r) => n + r.byte_size, 0) }
  } catch {
    return { count: 0, bytes: 0 }
  }
}

/** Tests: close and forget the connection so a fresh fake IndexedDB can be used. */
export function resetLocalBooksForTests(): void {
  void dbPromise?.then((db) => db.close()).catch(() => {})
  dbPromise = null
  for (const id of [...fileUrls.keys()]) forgetFileUrl(id)
}
