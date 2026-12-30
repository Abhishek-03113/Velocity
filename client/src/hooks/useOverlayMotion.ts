import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { EASE, animate, flipFrom, recentPointer, reducedMotion, reversible, type Reversible } from '../lib/motion'

/** Panels playing their exit: they still count as open until it ends. */
const exits = new Set<() => void>()

/** Complete every running exit now, so a shortcut pressed right after Escape isn't swallowed by a panel that is leaving. */
export function finishExits(): void {
  if (exits.size > 0) flushSync(() => exits.forEach((finish) => finish()))
}

/**
 * Entrance and exit for a modal panel (sheet, alert):
 * - Origin awareness: opened by a pointer press, it grows out of that point
 *   (the button that was clicked) and returns there on close. Opened from the
 *   keyboard, it keeps the centred pop.
 * - Interruptible: closing mid-open plays the same animation backwards from its
 *   current frame. `requestClose(done)` calls `done` once the exit has finished
 *   (immediately under reduced motion).
 */
export function useOverlayMotion(
  panel: RefObject<HTMLElement | null>,
  backdrop: RefObject<HTMLElement | null>,
  key: unknown = true,
): { requestClose: (done: () => void) => void; closing: () => boolean } {
  const motion = useRef<Reversible | null>(null)
  const isClosing = useRef(false)
  const fade = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !key) return
    isClosing.current = false
    motion.current?.animation?.cancel()
    // The next alert reuses the backdrop of one that may still be fading out: bring it back.
    fade.current?.cancel()
    if (backdrop.current) backdrop.current.style.pointerEvents = ''
    const origin = recentPointer()
    if (origin) {
      const rect = el.getBoundingClientRect()
      const f = flipFrom({ left: origin.x - 14, top: origin.y - 14, width: 28, height: 28 }, rect)
      const s = Math.max(0.06, Math.min(f.sx, f.sy))
      motion.current = reversible(
        el,
        [
          { transform: `translate(${f.dx}px, ${f.dy}px) scale(${s})`, opacity: 0 },
          { opacity: 1, offset: 0.35 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 260, easing: EASE.spring },
      )
    } else {
      motion.current = reversible(
        el,
        [
          { transform: 'translateY(-6px) scale(0.98)', opacity: 0 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 200, easing: EASE.spring },
      )
    }
  }, [panel, backdrop, key])

  const requestClose = useCallback(
    (done: () => void) => {
      if (isClosing.current) return
      isClosing.current = true
      const m = motion.current
      if (!m?.animation || reducedMotion()) {
        done()
        return
      }
      const bd = backdrop.current
      if (bd) {
        const from = getComputedStyle(bd).opacity
        fade.current = animate(bd, [{ opacity: from }, { opacity: 0 }], { duration: 180, easing: EASE.inOut, fill: 'forwards' })
        bd.style.pointerEvents = 'none'
      }
      const finish = () => {
        if (exits.delete(finish)) done()
      }
      exits.add(finish)
      m.reverse(finish, 1.4)
    },
    [backdrop],
  )

  return { requestClose, closing: () => isClosing.current }
}
