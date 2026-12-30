import { create } from 'zustand'
import {
  DEFAULT_THEME_FAMILY,
  LEGACY_THEME_FAMILIES,
  getThemeFamily,
  resolveAppearance,
  resolveVariant,
  sanitizeAppearancePref,
  sanitizeThemeFamily,
  sanitizeThemeVariants,
  swatchFor,
  variantsFor,
  type Appearance,
  type ThemeVariantPrefs,
} from '../lib/themes'
import { setUserReducedMotion } from '../lib/motion'
import type { PanelSpec, PickSpec, PromptSpec } from '../plugins/types'

export type ThemePref = 'system' | 'light' | 'dark'
/** 'theme' follows the active theme family's natural accent. */
export type Accent = 'theme' | 'blue' | 'purple' | 'pink' | 'red' | 'orange' | 'yellow' | 'green' | 'graphite'
export type EditorFont = 'system' | 'serif' | 'mono'
export type Measure = 'narrow' | 'medium' | 'wide' | 'full'
export type SortOrder = 'updated' | 'title'

export const ACCENTS: Accent[] = ['theme', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'graphite']

export interface Preferences {
  themeFamily: string
  /** Chosen variant per family and appearance (see ThemeFamily.variants); missing = family default. */
  themeVariants: ThemeVariantPrefs
  theme: ThemePref
  accent: Accent
  editorFont: EditorFont
  editorSize: number
  measure: Measure
  tileGaps: boolean
  sort: SortOrder
  spellcheck: boolean
  /** Sidebar column widths in px (dragged at their right edge; see SIDEBAR_WIDTHS for limits). */
  foldersWidth: number
  notesWidth: number
  /** Skip interface animations even when the OS allows them (lib/motion.ts). */
  reduceMotion: boolean
}

/** Default and limits of the two resizable sidebar columns, in px. */
export const SIDEBAR_WIDTHS = {
  folders: { initial: 212, min: 160, max: 360 },
  notes: { initial: 288, min: 220, max: 560 },
} as const

export function clampSidebarWidth(which: keyof typeof SIDEBAR_WIDTHS, px: number): number {
  const { min, max, initial } = SIDEBAR_WIDTHS[which]
  return Number.isFinite(px) ? Math.round(Math.min(max, Math.max(min, px))) : initial
}

export const DEFAULT_PREFS: Preferences = {
  themeFamily: DEFAULT_THEME_FAMILY,
  themeVariants: {},
  theme: 'system',
  accent: 'theme',
  editorFont: 'system',
  editorSize: 16,
  measure: 'medium',
  tileGaps: true,
  sort: 'updated',
  spellcheck: true,
  foldersWidth: SIDEBAR_WIDTHS.folders.initial,
  notesWidth: SIDEBAR_WIDTHS.notes.initial,
  reduceMotion: false,
}

const PREFS_KEY = 'velocity.prefs.v1'
const CHROME_KEY = 'velocity.chrome.v1'

export type PaletteMode = 'notes' | 'commands' | 'move' | 'prompt' | 'pick'
export type SettingsSection = 'plugins'

export interface AlertSpec {
  title: string
  message?: string
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
}

interface UiState {
  prefs: Preferences
  resolvedTheme: Appearance
  sidebarOpen: boolean
  foldersOpen: boolean
  paletteOpen: boolean
  paletteMode: PaletteMode
  settingsOpen: boolean
  shortcutsOpen: boolean
  /** Group Settings should scroll to when it opens (consumed by the sheet). */
  settingsSection: SettingsSection | null
  /** Active plugin text prompt, shown by the palette in 'prompt' mode. */
  prompt: PromptSpec | null
  /** Active plugin pick list, shown by the palette in 'pick' mode. */
  pick: PickSpec | null
  /** A plugin's large panel over the workspace (one at a time). */
  pluginPanel: (PanelSpec & { pluginId: string }) | null
  /** The tile that fills the window with the app's own bars hidden, while it is focused (see useImmersiveTile). */
  immersiveTileId: string | null
  alert: AlertSpec | null
  /** Brief status message in the status bar ("Saved", "Exported…") — not a toast. */
  flash: string | null
  /** 'success' flashes (a deliberate save that worked) get the check and a short pulse. */
  flashTone: 'neutral' | 'success'
  /** Longer-lived status-bar activity ("Fetching…"); a flash takes precedence while it shows. */
  activity: string | null

  setPref: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void
  /** Switch colour theme family; the accent resets to the theme's own. */
  setThemeFamily: (id: string) => void
  /** Remember the variant (e.g. Catppuccin "Mocha") to use for a family in an appearance. */
  setThemeVariant: (familyId: string, appearance: Appearance, variantId: string) => void
  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  toggleFolders: () => void
  openPalette: (mode?: PaletteMode) => void
  closePalette: () => void
  openPrompt: (spec: PromptSpec) => void
  openPick: (spec: PickSpec) => void
  openPluginPanel: (spec: PanelSpec & { pluginId: string }) => void
  closePluginPanel: () => void
  setImmersiveTile: (tileId: string | null) => void
  openSettings: (section?: SettingsSection) => void
  setSettingsOpen: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  confirm: (spec: AlertSpec) => void
  dismissAlert: () => void
  showFlash: (message: string, tone?: 'neutral' | 'success') => void
  setActivity: (message: string | null) => void
}

function readJson<T>(key: string): Partial<T> {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as Partial<T>) : {}
  } catch {
    return {}
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage unavailable (private mode / quota) — preferences stay in memory.
  }
}

export function sanitizePrefs(raw: Partial<Preferences>): Preferences {
  const p = { ...DEFAULT_PREFS }
  const legacy = typeof raw.themeFamily === 'string' ? LEGACY_THEME_FAMILIES[raw.themeFamily] : undefined
  p.themeFamily = sanitizeThemeFamily(legacy ? legacy.family : raw.themeFamily)
  p.themeVariants = sanitizeThemeVariants(raw.themeVariants)
  if (legacy?.variants) {
    // Migrated family: carry over the variants its old id implied (without overriding explicit choices).
    p.themeVariants = sanitizeThemeVariants({
      ...p.themeVariants,
      [legacy.family]: { ...legacy.variants, ...p.themeVariants[legacy.family] },
    })
  }
  p.theme = sanitizeAppearancePref(raw.theme, DEFAULT_PREFS.theme)
  if (raw.accent && ACCENTS.includes(raw.accent)) p.accent = raw.accent
  if (raw.editorFont === 'system' || raw.editorFont === 'serif' || raw.editorFont === 'mono') {
    p.editorFont = raw.editorFont
  }
  if (typeof raw.editorSize === 'number' && raw.editorSize >= 12 && raw.editorSize <= 24) {
    p.editorSize = Math.round(raw.editorSize)
  }
  if (raw.measure && ['narrow', 'medium', 'wide', 'full'].includes(raw.measure)) p.measure = raw.measure
  if (typeof raw.tileGaps === 'boolean') p.tileGaps = raw.tileGaps
  if (raw.sort === 'updated' || raw.sort === 'title') p.sort = raw.sort
  if (typeof raw.spellcheck === 'boolean') p.spellcheck = raw.spellcheck
  if (typeof raw.foldersWidth === 'number') p.foldersWidth = clampSidebarWidth('folders', raw.foldersWidth)
  if (typeof raw.notesWidth === 'number') p.notesWidth = clampSidebarWidth('notes', raw.notesWidth)
  if (typeof raw.reduceMotion === 'boolean') p.reduceMotion = raw.reduceMotion
  return p
}

const darkQuery =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

function resolveTheme(prefs: Pick<Preferences, 'themeFamily' | 'theme'>): Appearance {
  return resolveAppearance(prefs.themeFamily, prefs.theme, !!darkQuery?.matches)
}

const MEASURES: Record<Measure, string> = {
  narrow: '600px',
  medium: '720px',
  wide: '920px',
  full: '100%',
}

const FONTS: Record<EditorFont, string> = {
  system: 'var(--font-system)',
  serif: 'var(--font-serif)',
  mono: 'var(--font-mono)',
}

/** Push preferences onto <html> so CSS tokens (and CodeMirror) pick them up. */
export function applyPreferences(prefs: Preferences, theme: Appearance): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const family = getThemeFamily(prefs.themeFamily)
  const variant = resolveVariant(family, theme, prefs.themeVariants)
  root.dataset.themeFamily = prefs.themeFamily
  root.dataset.theme = theme
  if (variant) root.dataset.themeVariant = variant
  else delete root.dataset.themeVariant
  root.dataset.accent = prefs.accent
  root.style.setProperty('--editor-font', FONTS[prefs.editorFont])
  root.style.setProperty('--editor-size', `${prefs.editorSize}px`)
  root.style.setProperty('--editor-measure', MEASURES[prefs.measure])
  root.style.setProperty('--tile-gap', prefs.tileGaps ? '8px' : '0px')
  if (prefs.reduceMotion) root.dataset.reduceMotion = ''
  else delete root.dataset.reduceMotion
  setUserReducedMotion(prefs.reduceMotion)
  const meta = document.querySelector('meta[name="theme-color"]')
  meta?.setAttribute('content', swatchFor(family, theme, variant).bg)
}

const initialPrefs = sanitizePrefs(readJson<Preferences>(PREFS_KEY))
const initialChrome = readJson<{ sidebarOpen: boolean; foldersOpen: boolean }>(CHROME_KEY)
const narrowViewport = typeof window !== 'undefined' && window.innerWidth < 760

export const useUiStore = create<UiState>((set, get) => ({
  prefs: initialPrefs,
  resolvedTheme: resolveTheme(initialPrefs),
  sidebarOpen: narrowViewport ? false : initialChrome.sidebarOpen ?? true,
  foldersOpen: initialChrome.foldersOpen ?? true,
  paletteOpen: false,
  paletteMode: 'notes',
  settingsOpen: false,
  shortcutsOpen: false,
  settingsSection: null,
  prompt: null,
  pick: null,
  pluginPanel: null,
  immersiveTileId: null,
  alert: null,
  flash: null,
  flashTone: 'neutral',
  activity: null,

  setPref: (key, value) => {
    const prefs = { ...get().prefs, [key]: value }
    writeJson(PREFS_KEY, prefs)
    set({ prefs, resolvedTheme: resolveTheme(prefs) })
  },
  setThemeFamily: (id) => {
    const prefs = { ...get().prefs, themeFamily: sanitizeThemeFamily(id), accent: 'theme' as Accent }
    writeJson(PREFS_KEY, prefs)
    set({ prefs, resolvedTheme: resolveTheme(prefs) })
  },
  setThemeVariant: (familyId, appearance, variantId) => {
    const family = getThemeFamily(familyId)
    if (!variantsFor(family, appearance).some((v) => v.id === variantId)) return
    const current = get().prefs.themeVariants
    const prefs = {
      ...get().prefs,
      themeVariants: { ...current, [family.id]: { ...current[family.id], [appearance]: variantId } },
    }
    writeJson(PREFS_KEY, prefs)
    set({ prefs, resolvedTheme: resolveTheme(prefs) })
  },

  toggleSidebar: () => get().setSidebarOpen(!get().sidebarOpen),
  setSidebarOpen: (open) => {
    set({ sidebarOpen: open })
    if (window.innerWidth >= 760) {
      writeJson(CHROME_KEY, { sidebarOpen: open, foldersOpen: get().foldersOpen })
    }
  },
  toggleFolders: () => {
    const foldersOpen = !get().foldersOpen
    set({ foldersOpen })
    writeJson(CHROME_KEY, { sidebarOpen: get().sidebarOpen, foldersOpen })
  },

  openPalette: (mode = 'notes') => set({ paletteOpen: true, paletteMode: mode }),
  closePalette: () => set({ paletteOpen: false, prompt: null, pick: null }),
  openPrompt: (spec) => set({ paletteOpen: true, paletteMode: 'prompt', prompt: spec }),
  openPick: (spec) => set({ paletteOpen: true, paletteMode: 'pick', pick: spec }),
  openPluginPanel: (spec) => {
    const previous = get().pluginPanel
    if (previous && previous.pluginId !== spec.pluginId) previous.onClose?.()
    set({ pluginPanel: spec })
  },
  setImmersiveTile: (immersiveTileId) => set({ immersiveTileId }),
  closePluginPanel: () => {
    const previous = get().pluginPanel
    set({ pluginPanel: null })
    previous?.onClose?.()
  },
  openSettings: (section) => set({ settingsOpen: true, settingsSection: section ?? null }),
  setSettingsOpen: (open) => set(open ? { settingsOpen: true } : { settingsOpen: false, settingsSection: null }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  confirm: (spec) => set({ alert: spec }),
  dismissAlert: () => set({ alert: null }),

  showFlash: (message, tone = 'neutral') => {
    set({ flash: message, flashTone: tone })
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => set({ flash: null }), 2200)
  },
  setActivity: (message) => set({ activity: message }),
}))

let flashTimer: ReturnType<typeof setTimeout> | null = null

applyPreferences(initialPrefs, resolveTheme(initialPrefs))

useUiStore.subscribe((state, prev) => {
  if (state.prefs !== prev.prefs || state.resolvedTheme !== prev.resolvedTheme) {
    applyPreferences(state.prefs, state.resolvedTheme)
  }
})

darkQuery?.addEventListener('change', () => {
  const { prefs } = useUiStore.getState()
  useUiStore.setState({ resolvedTheme: resolveTheme(prefs) })
})
