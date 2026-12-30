import { beforeEach, expect, it, vi } from 'vitest'
import type { Paste } from '../types'
import { useEditorStore } from './editorStore'
import { cachedContent, searchNotes, useSearchStore } from './searchStore'

beforeEach(async () => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }))))
  await useSearchStore.getState().ensureReady()
})

it('renaming a note that was never opened keeps its text searchable', () => {
  useSearchStore.getState().indexPaste({ id: 7, title: 'Old', content: 'the harbour woke slowly' })
  useEditorStore.setState({ pastes: [{ id: 7, title: 'Old', content: undefined, group_id: null } as unknown as Paste] })

  useEditorStore.getState().setTitle(7, 'New')

  expect(cachedContent(7)).toBe('the harbour woke slowly')
  expect(searchNotes('harbour').map((r) => r.id)).toEqual([7])
})
