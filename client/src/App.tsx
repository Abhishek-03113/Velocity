import { startEmptyNoteCleanup } from './lib/emptyNoteCleanup'
import { lazy, Suspense, useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import StatusBar from './components/chrome/StatusBar'
import TabBar from './components/chrome/TabBar'
import Toolbar from './components/chrome/Toolbar'
import Alert from './components/overlays/Alert'
import CommandPalette from './components/overlays/CommandPalette'
import PluginPanel from './components/overlays/PluginPanel'
import Sidebar from './components/sidebar/Sidebar'
import Workspace from './components/workspace/Workspace'
import { startPlugins } from './plugins/host'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import { useImmersiveTile } from './hooks/useImmersiveTile'
import { useEditorStore } from './store/editorStore'
import { useGroupStore } from './store/groupStore'
import { useUiStore } from './store/uiStore'
import styles from './App.module.css'

// Sheets and read mode are split out of the startup bundle and prefetched once
// the app is idle. The palette stays eager: keys typed right after ⌘P must land.
const loadSettings = () => import('./components/overlays/SettingsSheet')
const loadShortcuts = () => import('./components/overlays/ShortcutsSheet')
const SettingsSheet = lazy(loadSettings)
const ShortcutsSheet = lazy(loadShortcuts)

function prefetchOnIdle() {
  const run = () => {
    void loadSettings()
    void loadShortcuts()
    void import('./components/MarkdownPreview')
  }
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 3000 })
  else setTimeout(run, 1500)
}

function LaunchState() {
  return (
    <div className={styles.launch} aria-busy="true" aria-label="Loading your notes">
      <div className={styles.launchMark} />
    </div>
  )
}

export default function App() {
  const loaded = useEditorStore((s) => s.loaded)
  const { paletteOpen, settingsOpen, shortcutsOpen, pluginPanelOpen } = useUiStore(
    useShallow((s) => ({
      paletteOpen: s.paletteOpen,
      settingsOpen: s.settingsOpen,
      shortcutsOpen: s.shortcutsOpen,
      pluginPanelOpen: s.pluginPanel !== null,
    })),
  )

  useEffect(() => {
    void useEditorStore.getState().initialize()
    void useGroupStore.getState().initialize()
    prefetchOnIdle()
  }, [])

  // Prune empty, unnamed, inactive notes (LRU, keep 5) once the library is loaded.
  useEffect(() => {
    if (!loaded) return
    return startEmptyNoteCleanup()
  }, [loaded])

  // Activate enabled plugins once the library is loaded; follow later toggles.
  useEffect(() => {
    if (!loaded) return
    return startPlugins()
  }, [loaded])

  useGlobalShortcuts()
  // Hidden, not unmounted: the sidebar keeps its scroll position and the reader its page.
  const chrome = useImmersiveTile() ? styles.chromeHidden : styles.chrome

  return (
    <div className={styles.app}>
      <div className={chrome}>
        <Sidebar />
      </div>
      <main className={styles.main}>
        <div className={chrome}>
          <Toolbar />
          <TabBar />
        </div>
        {loaded ? <Workspace /> : <LaunchState />}
        <div className={chrome}>
          <StatusBar />
        </div>
      </main>
      <Suspense fallback={null}>
        {pluginPanelOpen && <PluginPanel />}
        {paletteOpen && <CommandPalette />}
        {settingsOpen && <SettingsSheet />}
        {shortcutsOpen && <ShortcutsSheet />}
      </Suspense>
      <Alert />
    </div>
  )
}
