import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Paste } from '../types'
import { useEditorStore } from '../store/editorStore'
import { useLayoutStore } from '../store/layoutStore'
import { createContext } from '../plugins/host'
import { closeTile, focusTile, toggleBoard } from './workspace'
import { leaf, leaves, splitLeaf, type LayoutNode, type TileContent } from './tiling'

const note = (id: number, content = '', title = 'Untitled'): Paste => ({ id, title, content, group_id: null, created_at: '', updated_at: '' }) as Paste
const editor = (noteId: number): TileContent => ({ kind: 'note', noteId, mode: 'edit' })
const board = (noteId: number): TileContent => ({ kind: 'board', noteId })
const shelf: TileContent = { kind: 'view', pluginId: 'books', view: 'shelf' }

const onScreen = () => leaves(useLayoutStore.getState().root).map((l) => l.content)
const tabs = () => useEditorStore.getState().openTabIds
const openShelf = () => createContext('books').views.open('shelf')

function setup(pastes: Paste[], openTabIds: number[], root: LayoutNode, focusedId: string) {
  useEditorStore.setState({ pastes, openTabIds, activeId: openTabIds[0] ?? null, initialized: true, loaded: true })
  useLayoutStore.setState({ root, focusedId, zoomedId: null, columns: [], mode: 'dwindle' })
}
const beside = (left: TileContent, right: TileContent) => splitLeaf(leaf(left, 'L'), 'L', 'row', leaf(right, 'R'), 'after')

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }))))
})

describe('the Bookshelf without a note', () => {
  it('takes the place of an untouched note and its tab', () => {
    setup([note(1)], [1], leaf(editor(1), 'L'), 'L')
    openShelf()
    expect(onScreen()).toEqual([shelf])
    expect(tabs()).toEqual([])
    expect(useEditorStore.getState().activeId).toBeNull()
  })

  it('opens beside a note with text, and stays alone when that note is closed', () => {
    setup([note(1, 'text')], [1], leaf(editor(1), 'L'), 'L')
    openShelf()
    expect(onScreen()).toEqual([editor(1), shelf])
    useEditorStore.getState().closeTab(1)
    expect(onScreen()).toEqual([shelf])
    expect(useEditorStore.getState().pastes).toHaveLength(1)
  })

  it('does not bring up another open note when one is closed', () => {
    setup([note(1, 'a'), note(2, 'b')], [1, 2], beside(editor(1), shelf), 'R')
    useEditorStore.getState().closeTab(1)
    expect(onScreen()).toEqual([shelf])
    expect(tabs()).toEqual([2])
  })

  it('stays alone when the last open note is deleted', () => {
    setup([note(1, 'a'), note(2, 'b')], [1], beside(editor(1), shelf), 'R')
    useEditorStore.getState().deletePaste(1)
    expect(onScreen()).toEqual([shelf])
  })
})

describe('a whiteboard without its note', () => {
  it('fills the tile of an untouched note, and gives it back', () => {
    setup([note(1)], [1], leaf(editor(1), 'L'), 'L')
    toggleBoard()
    expect(onScreen()).toEqual([board(1)])
    toggleBoard()
    expect(onScreen()).toEqual([editor(1)])
  })

  it('stays open, without a note tab, when its note is closed', () => {
    setup([note(1, 'text')], [1], leaf(editor(1), 'L'), 'L')
    toggleBoard()
    expect(onScreen()).toEqual([editor(1), board(1)])
    useEditorStore.getState().closeTab(1)
    expect(onScreen()).toEqual([board(1)])
    focusTile(useLayoutStore.getState().focusedId)
    expect(tabs()).toEqual([])
    closeTile()
    expect(onScreen()).toEqual([{ kind: 'empty' }])
  })

  it('closes when its note is deleted', () => {
    setup([note(1, 'a'), note(2, 'b')], [1, 2], beside(editor(1), board(1)), 'R')
    useEditorStore.getState().deletePaste(1)
    expect(onScreen()).toEqual([editor(2)])
  })
})

it('closing the last note still starts a new one when nothing else is open', () => {
  setup([note(1, 'a')], [1], leaf(editor(1), 'L'), 'L')
  useEditorStore.getState().closeTab(1)
  expect(onScreen()).toEqual([editor(tabs()[0]!)])
  expect(tabs()[0]).not.toBe(1)
})

it('a reload brings the Bookshelf back on its own', async () => {
  localStorage.setItem('velocity.layout.v3', JSON.stringify({ v: 3, mode: 'dwindle', root: leaf(shelf, 'L'), focusedId: 'L', columns: [] }))
  setup([], [], leaf({ kind: 'empty' }, 'x'), 'x')
  useEditorStore.setState({ initialized: false, loaded: false })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data: String(url).endsWith('/api/pastes') ? [note(1, 'a')] : null }))))
  await useEditorStore.getState().initialize()
  expect(onScreen()).toEqual([shelf])
  expect(tabs()).toEqual([])
})
