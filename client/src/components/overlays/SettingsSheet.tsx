import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useLayoutStore } from '../../store/layoutStore'
import { ACCENTS, useUiStore, type Accent } from '../../store/uiStore'
import {
  THEME_FAMILIES,
  getThemeFamily,
  resolveVariant,
  swatchFor,
  variantsFor,
  type Appearance,
  type ThemeFamily,
} from '../../lib/themes'
import { BROWSER_ONLY } from '../../lib/runtime'
import { setThemeVariant } from '../../lib/workspace'
import { PLUGINS } from '../../plugins/registry'
import type { PluginSetting, VelocityPlugin } from '../../plugins/types'
import { pluginUnavailable, usePluginStore } from '../../store/pluginStore'
import { usage } from '../../lib/local/kv'
import { reportUsage, useStorageStore } from '../../store/storageStore'
import { Icon } from '../Icon'
import { Kbd } from '../ui/Kbd'
import { Segmented } from '../ui/Segmented'
import { Sheet } from './Sheet'
import styles from './Overlays.module.css'

const ACCENT_LABELS: Record<Accent, string> = {
  theme: 'Theme default',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  graphite: 'Graphite',
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className={styles.settingRow}>
      <div className={styles.settingLabel}>
        <span>{label}</span>
        {hint && <span className={styles.settingHint}>{hint}</span>}
      </div>
      <div className={styles.settingControl}>{children}</div>
    </div>
  )
}

function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`${styles.switch} ${checked ? styles.switchOn : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.switchKnob} />
    </button>
  )
}

function TilingModeRow() {
  const mode = useLayoutStore((s) => s.mode)
  return (
    <Row
      label="Tiling"
      hint={mode === 'sliding' ? 'Columns on a scrolling strip' : 'Splits that halve the focused tile'}
    >
      <Segmented
        label="Tiling mode"
        value={mode}
        onChange={(v) => useLayoutStore.getState().setTilingMode(v)}
        options={[
          { value: 'dwindle', label: 'Dwindle' },
          { value: 'sliding', label: 'Sliding' },
        ]}
      />
    </Row>
  )
}

/** Mini window drawn in the theme's own colours: sidebar, text lines and an accent pill. */
function ThemeCard({
  family,
  appearance,
  variantId,
  selected,
  onSelect,
}: {
  family: ThemeFamily
  appearance: Appearance
  variantId?: string
  selected: boolean
  onSelect: () => void
}) {
  const sw = swatchFor(family, appearance, variantId)
  const modes = family.appearances.length === 2 ? 'Light & Dark' : family.appearances[0] === 'dark' ? 'Dark only' : 'Light only'
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={family.name}
      title={`${family.name} · ${modes} · ${family.accentName} accent`}
      className={`${styles.themeCard} ${selected ? styles.themeCardSelected : ''}`}
      data-theme-card={family.id}
      onClick={onSelect}
    >
      <span className={styles.themePreview} style={{ background: sw.bg, color: sw.text }} aria-hidden="true">
        <span className={styles.themePreviewSidebar} style={{ background: sw.sidebar }}>
          <i style={{ background: sw.accent }} />
          <i />
          <i />
        </span>
        <span className={styles.themePreviewBody}>
          <b />
          <i />
          <i />
          <em style={{ background: sw.accent }} />
        </span>
      </span>
      <span className={styles.themeName}>{family.name}</span>
      <span className={styles.themeModes}>{modes}</span>
    </button>
  )
}

/**
 * Variant chips ("Flavour: Frappé · Macchiato · Mocha") for the selected family. One row for the
 * current appearance; in Auto, a Light and a Dark row when either appearance offers a choice.
 */
function VariantRows({ family, appearance, auto }: { family: ThemeFamily; appearance: Appearance; auto: boolean }) {
  const variantPrefs = useUiStore((s) => s.prefs.themeVariants)
  const shown: Appearance[] = auto
    ? family.appearances.filter((a) => variantsFor(family, a).length > 0)
    : family.appearances.includes(appearance)
      ? [appearance]
      : []
  const hasChoice = shown.some((a) => variantsFor(family, a).length > 1)
  if (!hasChoice) return null
  const noun = family.variantLabel ?? 'Variant'
  return (
    <div className={styles.variantBlock} data-variant-rows={family.id}>
      {shown.map((a) => {
        const label = auto ? `${a === 'light' ? 'Light' : 'Dark'} ${noun.toLowerCase()}` : noun
        const current = resolveVariant(family, a, variantPrefs)
        return (
          <div key={a} className={styles.variantRow}>
            <span className={styles.variantLabel}>{label}</span>
            <div className={styles.variantChips} role="radiogroup" aria-label={label}>
              {variantsFor(family, a).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="radio"
                  aria-checked={v.id === current}
                  data-variant={v.id}
                  className={`${styles.variantChip} ${v.id === current ? styles.variantChipSelected : ''}`}
                  onClick={() => setThemeVariant(family.id, a, v.id)}
                >
                  <span
                    className={styles.variantDot}
                    style={{ background: `linear-gradient(135deg, ${v.swatch.bg} 50%, ${v.swatch.accent} 50%)` }}
                    aria-hidden="true"
                  />
                  {v.name}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function PluginSettingRow({ pluginId, setting }: { pluginId: string; setting: PluginSetting }) {
  const value = usePluginStore((s) => {
    const stored = s.settings[pluginId]?.[setting.key]
    return typeof stored === typeof setting.default ? stored : undefined
  })
  const set = usePluginStore((s) => s.setSetting)
  const current = value ?? setting.default
  return (
    <Row label={setting.label} hint={setting.hint}>
      {setting.type === 'toggle' ? (
        <Toggle label={setting.label} checked={current as boolean} onChange={(v) => set(pluginId, setting.key, v)} />
      ) : setting.type === 'choice' ? (
        <Segmented
          label={setting.label}
          value={current as string}
          onChange={(v) => set(pluginId, setting.key, v)}
          options={setting.options}
          size="small"
        />
      ) : (
        <input
          type={setting.secret ? 'password' : 'text'}
          autoComplete={setting.secret ? 'off' : undefined}
          className={styles.textInput}
          aria-label={setting.label}
          placeholder={setting.placeholder}
          value={current as string}
          spellCheck={false}
          onChange={(e) => set(pluginId, setting.key, e.target.value)}
        />
      )}
    </Row>
  )
}

function PluginRow({ plugin }: { plugin: VelocityPlugin }) {
  const { id, name, description, icon, version } = plugin.manifest
  const unavailable = pluginUnavailable(id)
  const on = usePluginStore((s) => !unavailable && s.enabled[id] !== false)
  const setEnabled = usePluginStore((s) => s.setEnabled)
  return (
    <div data-plugin-row={id}>
      <div className={styles.pluginRow}>
        <span className={`${styles.pluginIcon} ${on ? '' : styles.pluginIconOff}`} aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <div className={styles.pluginText}>
          <span className={styles.pluginName}>{name}</span>
          <span className={styles.settingHint}>
            {unavailable ? 'Needs the Velocity server (self-hosted)' : `${description} · v${version}`}
          </span>
        </div>
        <Toggle label={`Enable ${name}`} checked={on} disabled={unavailable} onChange={(v) => setEnabled(id, v)} />
      </div>
      {on && plugin.settings && plugin.settings.length > 0 && (
        <div className={styles.pluginSettings}>
          {plugin.settings.map((s) => (
            <PluginSettingRow key={s.key} pluginId={id} setting={s} />
          ))}
        </div>
      )}
    </div>
  )
}

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)
}

/** Browser-only build: usage meter plus whole-library backup / restore. */
function StorageGroup() {
  const bytes = useStorageStore((s) => s.bytes)
  const quota = useStorageStore((s) => s.quota)
  const full = useStorageStore((s) => s.full)
  const fileRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  // The store only learns usage after a write; seed it with the real figure when the group opens.
  useEffect(() => {
    const u = usage()
    reportUsage(u.bytes, u.quota)
  }, [])
  const ratio = quota > 0 ? Math.min(1, bytes / quota) : 0

  const exportFile = async () => {
    setError(null)
    try {
      const { exportBackup } = await import('../../lib/local/backup')
      const blob = new Blob([exportBackup()], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `velocity-backup-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      // Released right after the click; the download has already captured the blob.
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      setError('Couldn’t create the backup.')
    }
  }

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    try {
      const text = await file.text()
      const { validateBackup, importBackup } = await import('../../lib/local/backup')
      const count = validateBackup(text)
      useUiStore.getState().confirm({
        title: 'Replace all notes with this backup?',
        message: `This replaces every note, folder and image in this browser with the ${count} ${count === 1 ? 'note' : 'notes'} from the backup. This can’t be undone.`,
        confirmLabel: 'Replace',
        destructive: true,
        onConfirm: () => {
          try {
            importBackup(text)
            window.location.reload()
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Couldn’t import the backup.')
          }
        },
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t read the backup.')
    }
  }

  return (
    <>
      <h3 className={styles.groupHeading}>Storage</h3>
      <div className={styles.group} data-storage-group>
        <div className={styles.storageBlock}>
          <div className={styles.settingLabel}>
            <span data-storage-usage>
              {formatMb(bytes)} MB of ~{formatMb(quota)} MB used in this browser
            </span>
          </div>
          <div
            className={styles.storageMeter}
            role="progressbar"
            aria-label="Browser storage used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(ratio * 100)}
          >
            <div
              className={`${styles.storageMeterFill} ${full || ratio > 0.9 ? styles.storageMeterFull : ''}`}
              style={{ width: `${ratio * 100}%` }}
            />
          </div>
        </div>
        <Row label="Backup" hint="Every note, folder, whiteboard and image as one JSON file">
          <div className={styles.storageActions}>
            <button type="button" className={styles.button} onClick={() => void exportFile()}>
              Export backup
            </button>
            <button type="button" className={styles.button} onClick={() => fileRef.current?.click()}>
              Import backup…
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label="Import backup file"
              onChange={(e) => void onPick(e)}
            />
          </div>
        </Row>
        {error && (
          <div className={styles.storageBlock}>
            <span className={styles.storageError} role="alert">
              {error}
            </span>
          </div>
        )}
      </div>
      <p className={styles.sheetFoot}>
        Notes are stored only in this browser. Clearing site data deletes them — export a backup regularly.
      </p>
    </>
  )
}

/** Settings (⌘,) — grouped inset rows in the style of System Settings. */
export default function SettingsSheet() {
  const { prefs, resolvedTheme, setPref, setThemeFamily, setSettingsOpen } = useUiStore(
    useShallow((s) => ({
      prefs: s.prefs,
      resolvedTheme: s.resolvedTheme,
      setPref: s.setPref,
      setThemeFamily: s.setThemeFamily,
      setSettingsOpen: s.setSettingsOpen,
    })),
  )
  const family = getThemeFamily(prefs.themeFamily)
  const close = () => setSettingsOpen(false)
  const pluginsRef = useRef<HTMLHeadingElement>(null)
  const section = useUiStore((s) => s.settingsSection)

  // "Plugins…" in the command palette opens Settings scrolled to this group.
  useEffect(() => {
    if (section !== 'plugins') return
    pluginsRef.current?.scrollIntoView({ block: 'start' })
    useUiStore.setState({ settingsSection: null })
  }, [section])

  return (
    <Sheet title="Settings" onClose={close} width={600}>
      <h3 className={styles.groupHeading}>Appearance</h3>
      <div className={styles.group}>
        <div className={styles.themeBlock}>
          <div className={styles.settingLabel}>
            <span>Theme</span>
            <span className={styles.settingHint}>{family.name} · {family.accentName} accent</span>
          </div>
          <div className={styles.themeGrid} role="radiogroup" aria-label="Theme">
            {THEME_FAMILIES.map((f) => (
              <ThemeCard
                key={f.id}
                family={f}
                appearance={resolvedTheme}
                variantId={f.id === prefs.themeFamily ? resolveVariant(f, resolvedTheme, prefs.themeVariants) : undefined}
                selected={f.id === prefs.themeFamily}
                onSelect={() => setThemeFamily(f.id)}
              />
            ))}
          </div>
          <VariantRows family={family} appearance={resolvedTheme} auto={prefs.theme === 'system'} />
        </div>
        <Row
          label="Appearance"
          hint={family.appearances.length === 1 ? `${family.name} only has a ${family.appearances[0]} appearance` : undefined}
        >
          <Segmented
            label="Appearance"
            value={prefs.theme}
            onChange={(v) => setPref('theme', v)}
            options={[
              { value: 'system', label: 'Auto', icon: 'circle.lefthalf.filled' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Row>
        <Row label="Accent colour">
          <div className={styles.swatches} role="radiogroup" aria-label="Accent colour">
            {ACCENTS.map((a) => {
              const label = a === 'theme' ? `Theme default (${family.name}: ${family.accentName})` : ACCENT_LABELS[a]
              return (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={prefs.accent === a}
                aria-label={label}
                title={label}
                className={`${styles.swatch} ${prefs.accent === a ? styles.swatchSelected : ''}`}
                data-swatch={a}
                onClick={() => setPref('accent', a)}
              >
                {prefs.accent === a && a !== 'theme' && <Icon name="checkmark" size={11} strokeWidth={2.6} />}
              </button>
              )
            })}
          </div>
        </Row>
        <Row label="Gaps between tiles" hint="Floating tiles with an accent border on the focused one">
          <Toggle label="Gaps between tiles" checked={prefs.tileGaps} onChange={(v) => setPref('tileGaps', v)} />
        </Row>
        <Row label="Reduce interface motion" hint="Menus, sheets and tiles appear without animating">
          <Toggle label="Reduce interface motion" checked={prefs.reduceMotion} onChange={(v) => setPref('reduceMotion', v)} />
        </Row>
      </div>

      <h3 className={styles.groupHeading}>Editor</h3>
      <div className={styles.group}>
        <Row label="Font">
          <Segmented
            label="Font"
            value={prefs.editorFont}
            onChange={(v) => setPref('editorFont', v)}
            options={[
              { value: 'system', label: 'System' },
              { value: 'serif', label: 'Serif' },
              { value: 'mono', label: 'Mono' },
            ]}
          />
        </Row>
        <Row label="Text size" hint={`${prefs.editorSize} pt`}>
          <div className={styles.sliderRow}>
            <span className={styles.sliderGlyph} style={{ fontSize: 11 }}>
              A
            </span>
            <input
              type="range"
              min={12}
              max={24}
              step={1}
              value={prefs.editorSize}
              aria-label="Text size"
              className={styles.slider}
              onChange={(e) => setPref('editorSize', Number(e.target.value))}
            />
            <span className={styles.sliderGlyph} style={{ fontSize: 17 }}>
              A
            </span>
          </div>
        </Row>
        <Row label="Line width">
          <Segmented
            label="Line width"
            value={prefs.measure}
            onChange={(v) => setPref('measure', v)}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'medium', label: 'Medium' },
              { value: 'wide', label: 'Wide' },
              { value: 'full', label: 'Full' },
            ]}
          />
        </Row>
        <Row label="Check spelling">
          <Toggle label="Check spelling" checked={prefs.spellcheck} onChange={(v) => setPref('spellcheck', v)} />
        </Row>
      </div>

      <h3 className={styles.groupHeading}>Tiling</h3>
      <div className={styles.group}>
        <TilingModeRow />
      </div>

      <h3 className={styles.groupHeading}>Notes list</h3>
      <div className={styles.group}>
        <Row label="Sort by">
          <Segmented
            label="Sort by"
            value={prefs.sort}
            onChange={(v) => setPref('sort', v)}
            options={[
              { value: 'updated', label: 'Date Edited' },
              { value: 'title', label: 'Title' },
            ]}
          />
        </Row>
      </div>

      {BROWSER_ONLY && <StorageGroup />}

      {PLUGINS.length > 0 && (
        <>
          <h3 className={styles.groupHeading} ref={pluginsRef} id="settings-plugins">
            Plugins
          </h3>
          <div className={styles.group}>
            {PLUGINS.map((plugin, i) => (
              <div key={plugin.manifest.id} className={i > 0 ? styles.pluginDivider : undefined}>
                <PluginRow plugin={plugin} />
              </div>
            ))}
          </div>
          <p className={styles.sheetFoot}>
            Plugins add commands to the command palette (<Kbd combo="Mod+Shift+KeyP" subtle />). They run in this
            browser; settings are stored here.
          </p>
        </>
      )}

      <p className={styles.sheetFoot}>
        {BROWSER_ONLY
          ? 'Preferences are stored in this browser.'
          : 'Preferences are stored in this browser. Your notes are saved on your Velocity server and exported as Markdown.'}
      </p>
    </Sheet>
  )
}
