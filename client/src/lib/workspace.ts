/**
 * Workspace actions — the glue between the tiling layout, the note store and
 * DOM focus. UI components and keyboard commands both call these so behaviour
 * is identical no matter how an action is triggered.
 */
import { WIDE_QUERY } from '../hooks/useMediaQuery'
import { openSearchPanel } from '@codemirror/search'
import { useEditorStore } from '../store/editorStore'
import { useGroupStore } from '../store/groupStore'
import { focusedNoteId, useLayoutStore, type SplitRequest } from '../store/layoutStore'
import { useUiStore } from '../store/uiStore'
import { focusEditor, getEditor } from './editorRegistry'
import { isBlankBody } from './emptyNoteCleanup'
import { displayTitle, hasExplicitTitle } from './noteMeta'
import { saveFile } from './saveFile'
import { getThemeFamily, variantsFor, type Appearance } from './themes'
import { boardLeafFor, findLeaf, leaves, noteLeafFor, tileNoteId, type Direction, type LayoutNode } from './tiling'
import { contentForNote, primaryLeafFor } from './noteViews'

const narrow = () => typeof window !== 'undefined' && window.innerWidth < 760

function afterOpenOnNarrow() {
  // On phones the sidebar is an overlay — get it out of the way once a note opens.
  if (narrow()) useUiStore.getState().setSidebarOpen(false)
}

export function openNote(id: number, opts: { split?: SplitRequest | false; focus?: boolean; raw?: boolean } = {}) {
  void useEditorStore.getState().setActiveId(id, opts)
  afterOpenOnNarrow()
}

export function newNote(opts: { split?: SplitRequest | false; groupId?: number | null } = {}) {
  const { activeGroupId } = useGroupStore.getState()
  const groupId =
    opts.groupId !== undefined ? opts.groupId : typeof activeGroupId === 'number' ? activeGroupId : null
  useEditorStore.getState().addPaste(groupId, { split: opts.split ?? false })
  afterOpenOnNarrow()
}

/**
 * Put a note into a specific tile. A note shows in at most one editor tile,
 * so if it is already visible elsewhere it *moves* here (Hyprland-style).
 */
export function placeNoteInTile(tileId: string, noteId: number, opts: { raw?: boolean } = {}) {
  const layout = useLayoutStore.getState()
  const raw = opts.raw === true
  const existing = primaryLeafFor(layout.root, noteId, raw)
  if (existing?.id === tileId) {
    focusTile(tileId, { dom: true })
    return
  }
  if (existing && leaves(layout.root).length > 1) layout.close(existing.id)
  const target = useLayoutStore.getState()
  if (!findLeaf(target.root, tileId)) return
  target.setContent(tileId, contentForNote(noteId, 'edit', raw))
  target.focus(tileId)
  void useEditorStore.getState().setActiveId(noteId, { raw })
}

/** An untouched note: no text and no title. Another view may take its tile, since there is nothing to keep beside it. */
export function isBlankNote(id: number): boolean {
  const paste = useEditorStore.getState().pastes.find((p) => p.id === id)
  return paste != null && !hasExplicitTitle(paste.title) && isBlankBody(paste)
}

export function currentNoteId(): number | null {
  return focusedNoteId(useLayoutStore.getState()) ?? useEditorStore.getState().activeId
}

/** Focus a tile (and the DOM inside it) — used by clicks and directional keys. */
export function focusTile(tileId: string, opts: { dom?: boolean } = {}) {
  const layout = useLayoutStore.getState()
  layout.focus(tileId)
  const tile = findLeaf(useLayoutStore.getState().root, tileId)
  if (!tile || tile.content.kind === 'empty' || tile.content.kind === 'view') {
    if (opts.dom) document.querySelector<HTMLElement>(`[data-tile-id="${tileId}"] input`)?.focus()
    return
  }
  // A whiteboard has its own tab, so focusing it doesn't bring back its note's.
  useEditorStore.getState().activateNote(tile.content.noteId, { openTab: tile.content.kind !== 'board' })
  if (opts.dom) {
    if (tile.content.kind === 'note' && tile.content.mode === 'edit') focusEditor(tile.content.noteId)
    else document.querySelector<HTMLElement>(`[data-tile-id="${tileId}"] [data-tile-body]`)?.focus()
  }
}

export function focusDirection(dir: Direction) {
  const target = useLayoutStore.getState().focusDirection(dir)
  if (target) focusTile(target, { dom: true })
}

export function swapDirection(dir: Direction) {
  useLayoutStore.getState().swapDirection(dir)
  focusTile(useLayoutStore.getState().focusedId, { dom: true })
}

export function splitTile(request: SplitRequest) {
  useLayoutStore.getState().split(request, { kind: 'empty' })
  focusTile(useLayoutStore.getState().focusedId, { dom: true })
}

export function toggleTilingMode() {
  const layout = useLayoutStore.getState()
  layout.toggleTilingMode()
  const mode = useLayoutStore.getState().mode
  useUiStore.getState().showFlash(mode === 'sliding' ? 'Sliding tiling: tiles are columns' : 'Dwindle tiling')
}

export function setFocusedColumnWidth(width: number) {
  const { columns, focusedId, setColumnWidth } = useLayoutStore.getState()
  const col = columns.find((c) => c.tiles.includes(focusedId))
  if (col) setColumnWidth(col.id, width, true)
}

export function closeTile(tileId?: string) {
  const layout = useLayoutStore.getState()
  const id = tileId ?? layout.focusedId
  if (leaves(layout.root).length <= 1) {
    // Last tile: closing it means closing its note tab (a fresh one replaces it).
    const tile = findLeaf(layout.root, id)
    const noteId = tile ? tileNoteId(tile.content) : null
    if (noteId != null && tile?.content.kind === 'board') hideBoard(layout.root, noteId)
    else if (noteId != null) useEditorStore.getState().closeTab(noteId)
    else if (tile?.content.kind === 'view') layout.setContent(id, { kind: 'empty' })
    return
  }
  layout.close(id)
  focusTile(useLayoutStore.getState().focusedId, { dom: true })
}

export function toggleReadMode(tileId?: string) {
  const layout = useLayoutStore.getState()
  const tile = findLeaf(layout.root, tileId ?? layout.focusedId)
  if (!tile || tile.content.kind !== 'note') return
  const mode = tile.content.mode === 'edit' ? 'read' : 'edit'
  layout.setMode(tile.id, mode)
  if (mode === 'edit') focusEditor(tile.content.noteId)
}

export function toggleBoard() {
  const id = currentNoteId()
  if (id == null) return
  const layout = useLayoutStore.getState()
  if (boardLeafFor(layout.root, id)) {
    hideBoard(layout.root, id)
    return
  }
  const content = { kind: 'board' as const, noteId: id }
  const note = noteLeafFor(layout.root, id)
  if (note && isBlankNote(id)) {
    layout.setContent(note.id, content)
    layout.focus(note.id)
  } else {
    layout.split('row', content, { targetId: note?.id })
  }
}

/** Close a whiteboard. Its note comes back in its place when the note's tab is still open but has no tile. */
function hideBoard(root: LayoutNode, noteId: number) {
  const layout = useLayoutStore.getState()
  const board = boardLeafFor(root, noteId)
  if (!board) return
  if (useEditorStore.getState().openTabIds.includes(noteId) && !primaryLeafFor(root, noteId)) {
    layout.setContent(board.id, contentForNote(noteId))
    focusTile(board.id, { dom: true })
  } else if (leaves(root).length === 1) {
    layout.setContent(board.id, { kind: 'empty' })
  } else {
    layout.close(board.id)
    focusTile(useLayoutStore.getState().focusedId)
  }
}

export function findInNote() {
  const layout = useLayoutStore.getState()
  const tile = findLeaf(layout.root, layout.focusedId)
  if (!tile || tile.content.kind !== 'note') {
    useUiStore.getState().openPalette('notes')
    return
  }
  const noteId = tile.content.noteId
  if (tile.content.mode === 'read') layout.setMode(tile.id, 'edit')
  requestAnimationFrame(() => {
    const view = getEditor(noteId)
    if (view) {
      openSearchPanel(view)
    }
  })
}

export function cycleTab(delta: 1 | -1) {
  const { openTabIds, activeId } = useEditorStore.getState()
  if (openTabIds.length === 0) return
  const idx = activeId == null ? -1 : openTabIds.indexOf(activeId)
  const next = openTabIds[(idx + delta + openTabIds.length) % openTabIds.length]
  if (next != null) openNote(next)
}

export function goToTab(n: number) {
  const { openTabIds } = useEditorStore.getState()
  // ⌃⌥9 always means "last tab", like browsers.
  const id = n >= 9 ? openTabIds[openTabIds.length - 1] : openTabIds[n - 1]
  if (id != null) openNote(id)
}

export function requestDelete(id: number | null = currentNoteId()) {
  if (id == null) return
  const paste = useEditorStore.getState().pastes.find((p) => p.id === id)
  if (!paste) return
  const title = displayTitle(paste)
  const doDelete = () => useEditorStore.getState().deletePaste(id)
  // Empty notes go without ceremony; anything with content asks first.
  if (!paste.content?.trim() && paste.content !== undefined) {
    doDelete()
    return
  }
  useUiStore.getState().confirm({
    title: `Delete “${title}”?`,
    message: 'This note will be permanently deleted. This action can’t be undone.',
    confirmLabel: 'Delete',
    destructive: true,
    onConfirm: doDelete,
  })
}

export function requestDeleteGroup(groupId: number) {
  const group = useGroupStore.getState().groups.find((g) => g.id === groupId)
  if (!group) return
  const count = useEditorStore.getState().pastes.filter((p) => p.group_id === groupId).length
  useUiStore.getState().confirm({
    title: `Delete folder “${group.name}”?`,
    message:
      count > 0
        ? `The ${count === 1 ? 'note' : `${count} notes`} inside will move to Unfiled. Notes are never deleted with a folder.`
        : 'This folder is empty.',
    confirmLabel: 'Delete Folder',
    destructive: true,
    onConfirm: () => useGroupStore.getState().deleteGroup(groupId),
  })
}

export function startRename(id: number | null = currentNoteId()) {
  if (id == null) return
  useEditorStore.getState().setEditingTitleId(id)
}

export function duplicateNote(id: number | null = currentNoteId()) {
  if (id == null) return
  const paste = useEditorStore.getState().pastes.find((p) => p.id === id)
  if (!paste) return
  const store = useEditorStore.getState()
  const copyId = store.addPaste(paste.group_id ?? null)
  store.setContent(paste.content ?? '', copyId)
  store.setTitle(copyId, `${displayTitle(paste)} copy`)
}

export async function exportMarkdown(id: number | null = currentNoteId()) {
  if (id == null) return
  const paste = useEditorStore.getState().pastes.find((p) => p.id === id)
  if (!paste) return
  const title = displayTitle(paste)
  // eslint-disable-next-line no-control-regex -- strip characters invalid in filenames
  const name = `${title.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').slice(0, 120) || 'Note'}.md`
  if (!(await saveFile(name, paste.content ?? '', 'text/markdown;charset=utf-8'))) return
  useUiStore.getState().showFlash(`Exported “${title}.md”`)
}

export async function saveNow() {
  await useEditorStore.getState().saveNow()
  const pending = Object.keys(useEditorStore.getState().syncStatus).length
  if (pending) useUiStore.getState().showFlash('Couldn’t reach the server. Will keep retrying.')
  // A deliberate save that worked gets an exaggerated acknowledgement (status bar only, never a toast).
  else useUiStore.getState().showFlash('All changes saved', 'success')
}

export function adjustTextSize(delta: number) {
  const { prefs, setPref } = useUiStore.getState()
  if (delta === 0) setPref('editorSize', 16)
  else setPref('editorSize', Math.max(12, Math.min(24, prefs.editorSize + delta)))
}

export function cycleAppearance() {
  const { prefs, resolvedTheme, setPref, showFlash } = useUiStore.getState()
  const family = getThemeFamily(prefs.themeFamily)
  const next = resolvedTheme === 'dark' ? 'light' : 'dark'
  if (!family.appearances.includes(next)) {
    showFlash(`${family.name} only has a ${resolvedTheme} appearance`)
    return
  }
  setPref('theme', next)
}

export function setThemeFamily(id: string) {
  const ui = useUiStore.getState()
  ui.setThemeFamily(id)
  ui.showFlash(`Theme: ${getThemeFamily(id).name}`)
}

/** Select a family variant (e.g. Catppuccin Mocha) and show the appearance it belongs to. */
export function setThemeVariant(familyId: string, appearance: Appearance, variantId: string) {
  const ui = useUiStore.getState()
  const family = getThemeFamily(familyId)
  const variant = variantsFor(family, appearance).find((v) => v.id === variantId)
  if (!variant) return
  if (ui.prefs.themeFamily !== family.id) ui.setThemeFamily(family.id)
  ui.setThemeVariant(family.id, appearance, variantId)
  ui.setPref('theme', appearance)
  ui.showFlash(`Theme: ${family.name} ${variant.name}`)
}

export function focusNotesList() {
  const ui = useUiStore.getState()
  if (!ui.sidebarOpen) ui.setSidebarOpen(true)
  requestAnimationFrame(() => {
    const el =
      document.querySelector<HTMLElement>('[data-note-row][aria-selected="true"]') ??
      document.querySelector<HTMLElement>('[data-note-row]')
    el?.focus()
  })
}

/**
 * Create a folder and file a note into it in one step. The folder starts with
 * the temp id; `assignGroup` defers the server write and `replaceGroupId`
 * reconciles it once the folder POST returns. When the folders column is on
 * screen the new folder opens for inline naming.
 */
export function moveNoteToNewFolder(noteId: number) {
  const ui = useUiStore.getState()
  const foldersVisible =
    ui.sidebarOpen && ui.foldersOpen && typeof window !== 'undefined' && window.matchMedia(WIDE_QUERY).matches
  const groupId = useGroupStore.getState().addGroup({ edit: foldersVisible })
  useEditorStore.getState().assignGroup(noteId, groupId)
}
