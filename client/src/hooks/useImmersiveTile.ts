import { useLayoutStore } from '../store/layoutStore'
import { useUiStore } from '../store/uiStore'

/** The tile filling the window, if any. Moving focus to another tile (opening a note, say) brings the app back. */
export function useImmersiveTile(): string | null {
  const id = useUiStore((s) => s.immersiveTileId)
  const focusedId = useLayoutStore((s) => s.focusedId)
  return id === focusedId ? id : null
}
