import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useUiStore } from '../../store/uiStore'
import Alert from './Alert'

let root: Root
const animate = Element.prototype.animate
const cancelled: Element[] = []

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Exits never end by themselves, so the second alert opens while the first is closing.
  Element.prototype.animate = function (this: Element) {
    return { cancel: () => cancelled.push(this), play() {}, updatePlaybackRate() {}, playState: 'running', effect: { updateTiming() {} } } as unknown as Animation
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<Alert />))
})
afterEach(() => {
  act(() => useUiStore.getState().dismissAlert())
  act(() => root.unmount())
  Element.prototype.animate = animate
  document.body.innerHTML = ''
})

const ask = (title: string, onConfirm = vi.fn()) => act(() => useUiStore.getState().confirm({ title, confirmLabel: 'Delete', onConfirm }))
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!
const pressDelete = () => act(() => [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click())

it('an alert opened while another is closing can be seen and used', () => {
  ask('First')
  pressDelete()
  const backdrop = dialog().parentElement!
  expect(backdrop.style.pointerEvents).toBe('none')

  const onConfirm = vi.fn()
  ask('Second', onConfirm)
  expect(dialog().textContent).toContain('Second')
  expect(backdrop.style.pointerEvents).toBe('')
  expect(cancelled).toContain(backdrop)
  pressDelete()
  expect(onConfirm).toHaveBeenCalledOnce()
})
