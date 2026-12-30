import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Sheet } from '../components/overlays/Sheet'
import { useUiStore } from '../store/uiStore'
import { useGlobalShortcuts } from './useGlobalShortcuts'

let root: Root
const animate = Element.prototype.animate

/** An exit that never ends by itself: whatever happens next happens while the sheet is closing. */
function endlessAnimation() {
  return { cancel() {}, play() {}, updatePlaybackRate() {}, playState: 'running', effect: { updateTiming() {} } } as unknown as Animation
}

function App() {
  useGlobalShortcuts()
  const open = useUiStore((s) => s.settingsOpen)
  return open ? createElement(Sheet, { title: 'Settings', onClose: () => useUiStore.getState().setSettingsOpen(false), children: null }) : null
}

const press = (init: KeyboardEventInit, target: EventTarget = window) =>
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
const sheet = () => document.querySelector('[role="dialog"]')

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.animate = endlessAnimation
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useUiStore.setState({ settingsOpen: true, paletteOpen: false })
  act(() => root.render(createElement(App)))
})
afterEach(() => {
  act(() => root.unmount())
  Element.prototype.animate = animate
  useUiStore.setState({ settingsOpen: false, paletteOpen: false })
  document.body.innerHTML = ''
})

it('ignores shortcuts while a sheet is open', () => {
  press({ code: 'KeyP', key: 'p', ctrlKey: true, shiftKey: true })
  expect(useUiStore.getState().paletteOpen).toBe(false)
})

it('opens the palette when its shortcut follows Escape at once', () => {
  press({ key: 'Escape' }, sheet()!)
  expect(sheet()).not.toBeNull()
  press({ code: 'KeyP', key: 'p', ctrlKey: true, shiftKey: true })
  expect(useUiStore.getState()).toMatchObject({ settingsOpen: false, paletteOpen: true })
})

it('reopens the same sheet afresh instead of letting it finish closing', () => {
  const closing = sheet()!
  press({ key: 'Escape' }, closing)
  press({ code: 'Comma', key: ',', ctrlKey: true })
  expect(useUiStore.getState().settingsOpen).toBe(true)
  expect(sheet()).not.toBe(closing)
})
