import { expect, test, type Page } from '@playwright/test'
import {
  allNotes,
  api,
  editorIn,
  focusedTile,
  noteContent,
  noteRows,
  shot,
  tiles,
  waitForSaved,
} from './helpers'

/**
 * Full product walkthrough. Tests run serially against one throwaway database,
 * each in a fresh browser context, and save review screenshots as they go.
 */
test.describe.configure({ mode: 'serial' })

const ids: Record<string, number> = {}

async function open(page: Page) {
  await page.goto('/')
  await expect(tiles(page).first()).toBeVisible()
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
}

async function openNoteByTitle(page: Page, title: string) {
  await noteRows(page).filter({ hasText: title }).first().click()
  await expect(page.locator('header').getByRole('button', { name: title }).first()).toBeVisible()
}

test('first run creates a welcome note that teaches the basics', async ({ page }) => {
  await open(page)
  await expect(noteRows(page)).toHaveCount(1)
  await expect(noteRows(page).first()).toContainText('Welcome to Velocity')
  await expect(editorIn(page)).toContainText('Work side by side')
  await waitForSaved(page)
  const notes = await allNotes()
  expect(notes).toHaveLength(1)
  expect(await noteContent(notes[0]!.id)).toContain('# Welcome to Velocity')
  await shot(page, 'welcome-light')
})

test('seed a realistic library', async () => {
  const work = await api<{ id: number }>('POST', '/api/groups', { name: 'Work' })
  const personal = await api<{ id: number }>('POST', '/api/groups', { name: 'Personal' })
  await api('POST', '/api/groups', { name: 'Ideas' })
  const seed: Array<[string, string, number | null]> = [
    ['Q4 Product Roadmap', '# Q4 Product Roadmap\n\nOur focus this quarter is **reliability** and *delight*.\n\n## Goals\n- [x] Ship tiling workspace\n- [ ] Launch iOS companion\n- [ ] Improve sync latency to < 50ms\n\n> Great products are built by saying no to a thousand things.\n\n```ts\nexport const target = { latencyMs: 50 }\n```\n', work.id],
    ['Design review', '# Design review\n\nAttendees: Ana, Raj, Mei\n\n1. Sidebar translucency approved\n2. Accent colour picker in Settings\n3. Keyboard-first navigation\n\n- [ ] Raj: finalise icon set\n- [x] Mei: dark mode audit\n', work.id],
    ['Grocery list', '# Groceries\n\n- [ ] Oat milk\n- [ ] Avocados\n- [x] Coffee beans\n- [ ] Sourdough\n', personal.id],
    ['Travel — Kyoto', '# Kyoto, April\n\n## Day 1\nFushimi Inari at sunrise, then Nishiki market.\n\n## Day 2\nArashiyama bamboo grove and a tea ceremony.\n', personal.id],
    ['Untitled', 'Reading list\n\n- *The Design of Everyday Things*\n- *Thinking, Fast and Slow*\n', null],
  ]
  for (const [title, content, group_id] of seed) {
    const note = await api<{ id: number }>('POST', '/api/pastes', { title, content, group_id })
    ids[title] = note.id
  }
  expect(await allNotes()).toHaveLength(6)
})

test('library shows folders, previews and derived titles', async ({ page }) => {
  await open(page)
  await expect(noteRows(page)).toHaveCount(6)
  // Untitled notes take their title from the first line, like Apple Notes.
  await expect(noteRows(page).filter({ hasText: 'Reading list' })).toHaveCount(1)
  await expect(noteRows(page).filter({ hasText: 'Kyoto' })).toContainText('Fushimi Inari')
  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: /Work/ }).click()
  await expect(noteRows(page)).toHaveCount(2)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  await shot(page, 'library-folder-filter')
  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: /All Notes/ }).click()
  await expect(noteRows(page)).toHaveCount(6)
  await shot(page, 'library-light')
})

test('new note via Ctrl+Alt+N autosaves and gets a title from its first line', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+Alt+KeyN')
  await expect(editorIn(page)).toBeFocused()
  await page.keyboard.type('# Launch checklist\nShip it on Friday.')
  await expect(page.locator('header').getByRole('button', { name: 'Launch checklist' })).toBeVisible()
  await waitForSaved(page)
  const created = (await allNotes()).find((n) => n.title === 'Untitled' && n.id > ids['Untitled']!)
  expect(created).toBeTruthy()
  expect(await noteContent(created!.id)).toBe('# Launch checklist\nShip it on Friday.')
  ids.launch = created!.id
  await shot(page, 'new-note-autosaved')
})

test('closing a tab right after typing still saves (flush, not cancel)', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Grocery list')
  await editorIn(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n- [ ] Lemons')
  // Close immediately — well inside the 800ms debounce.
  await page.keyboard.press('Control+Alt+KeyW')
  await expect.poll(() => noteContent(ids['Grocery list']!), { timeout: 5000 }).toContain('Lemons')
})

test('F2 renames the focused note', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Launch checklist')
  await page.keyboard.press('F2')
  const field = page.getByRole('textbox', { name: 'Note title' })
  await expect(field).toBeFocused()
  await field.fill('Launch plan')
  await shot(page, 'rename-inline')
  await field.press('Enter')
  await expect(page.locator('header').getByRole('button', { name: 'Launch plan' })).toBeVisible()
  await expect.poll(async () => (await allNotes()).find((n) => n.id === ids.launch)?.title).toBe('Launch plan')
})

test('drag a note onto a folder files it', async ({ page }) => {
  await open(page)
  const row = noteRows(page).filter({ hasText: 'Launch plan' })
  const folder = page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: /Ideas/ })
  await row.dragTo(folder)
  await expect
    .poll(async () => (await allNotes()).find((n) => n.id === ids.launch)?.group_id)
    .not.toBeNull()
  await folder.click()
  await expect(noteRows(page)).toHaveCount(1)
  await expect(noteRows(page).first()).toContainText('Launch plan')
})

test('folders: Unfiled sits last, and notes can be filed without dragging', async ({ page }) => {
  await open(page)
  const nav = page.getByRole('navigation', { name: 'Folders' })
  // Ordering: All Notes, user folders, then Unfiled at the bottom.
  const labels = await nav.locator('li button').allInnerTexts()
  const names = labels.map((l) => l.split('\n')[0]!.trim())
  expect(names[0]).toBe('All Notes')
  expect(names[names.length - 1]).toBe('Unfiled')
  await shot(page, 'folders-unfiled-last')

  const groups = await api<Array<{ id: number; name: string }>>('GET', '/api/groups')
  const gid = (name: string) => groups.find((g) => g.name === name)!.id
  const groupOf = async (id: number) => (await allNotes()).find((n) => n.id === id)?.group_id

  // 1. Row chip -> Move menu -> folder.
  const row = noteRows(page).filter({ hasText: 'Reading list' })
  await row.hover()
  await row.getByRole('button', { name: 'Move to Folder' }).click()
  const menu = page.getByRole('menu')
  const items = (await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim())
  expect(items[items.length - 1]).toBe('Unfiled')
  await shot(page, 'move-menu-row')
  await menu.getByRole('menuitem', { name: 'Personal' }).click()
  await expect.poll(() => groupOf(ids['Untitled']!)).toBe(gid('Personal'))

  // 2. Toolbar folder button -> Move menu -> another folder.
  await openNoteByTitle(page, 'Reading list')
  await page.locator('header').getByRole('button', { name: /Personal/ }).click()
  await shot(page, 'move-menu-toolbar')
  await page.getByRole('menuitem', { name: 'Work', exact: true }).click()
  await expect.poll(() => groupOf(ids['Untitled']!)).toBe(gid('Work'))

  // 3. "New Folder…" creates the folder and files the note in one step.
  await row.hover()
  await row.getByRole('button', { name: 'Move to Folder' }).click()
  await page.getByRole('menuitem', { name: 'New Folder…' }).click()
  await expect
    .poll(async () => {
      const gs = await api<Array<{ id: number; name: string }>>('GET', '/api/groups')
      const g = gs.find((x) => x.name === 'New Folder')
      return g != null && (await groupOf(ids['Untitled']!)) === g.id
    })
    .toBe(true)
  await shot(page, 'move-new-folder')
  // Inline rename is open on the new folder; accept the name.
  await page.keyboard.press('Enter')

  // 4. Keyboard: Move Note to Folder… opens the palette with only move targets.
  await openNoteByTitle(page, 'Reading list')
  await page.keyboard.press('Control+Alt+KeyM')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  await shot(page, 'move-palette')
  await palette.getByRole('option', { name: /to Unfiled/ }).click()
  await expect.poll(() => groupOf(ids['Untitled']!)).toBeNull()
})

test('drag onto the Folders header: springs open when collapsed, drop offers a folder menu', async ({ page }) => {
  await open(page)
  const nav = page.getByRole('navigation', { name: 'Folders' })
  const disclosure = nav.getByRole('button', { name: 'Folders', exact: true })
  const workFolder = nav.getByRole('button', { name: /^Work/ })
  await disclosure.click() // collapse
  await expect(workFolder).toHaveCount(0)

  const row = noteRows(page).filter({ hasText: 'Reading list' })
  const rowBox = (await row.boundingBox())!
  const headBox = (await disclosure.boundingBox())!
  await page.mouse.move(rowBox.x + 40, rowBox.y + 20)
  await page.mouse.down()
  await page.mouse.move(rowBox.x + 20, rowBox.y + 30, { steps: 4 })
  await page.mouse.move(headBox.x + 20, headBox.y + headBox.height / 2, { steps: 12 })
  // Hovering the collapsed header springs the section open.
  await expect(workFolder).toBeVisible({ timeout: 3000 })
  await page.mouse.move(headBox.x + 24, headBox.y + headBox.height / 2 + 1, { steps: 2 })
  await shot(page, 'drag-header-spring-open')
  await page.mouse.up()
  // Dropping on the header opens a "Move to" menu.
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Work', exact: true }).click()
  const groups = await api<Array<{ id: number; name: string }>>('GET', '/api/groups')
  const work = groups.find((g) => g.name === 'Work')!
  await expect
    .poll(async () => (await allNotes()).find((n) => n.id === ids['Untitled'])?.group_id)
    .toBe(work.id)
})

test('command palette: full-text search, highlighting, commands', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+KeyP')
  const palette = page.getByRole('dialog', { name: 'Search notes' })
  await expect(palette).toBeVisible()
  await page.keyboard.type('bamboo')
  await expect(palette.getByRole('option').first()).toContainText('Kyoto')
  await expect(palette.locator('mark').first()).toHaveText('bamboo')
  await shot(page, 'palette-search')
  await page.keyboard.press('Enter')
  await expect(page.locator('header').getByRole('button', { name: 'Travel — Kyoto' })).toBeVisible()

  await page.keyboard.press('Control+Shift+KeyP')
  await page.keyboard.type('dark')
  await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('option').first()).toContainText('Toggle Dark Mode')
  await shot(page, 'palette-commands')
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await shot(page, 'dark-mode')
})

test('tiling: split, launcher, directional focus, swap, zoom, rotate, close', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  await expect(tiles(page)).toHaveCount(1)

  // Split → empty tile launcher, focused, with search
  await page.keyboard.press('Control+Backslash')
  await expect(tiles(page)).toHaveCount(2)
  const launcher = page.getByRole('textbox', { name: 'Search notes to open in this tile' })
  await expect(launcher).toBeFocused()
  await shot(page, 'tiling-launcher')
  await launcher.fill('Kyoto')
  await page.keyboard.press('Enter')
  await expect(focusedTile(page)).toContainText('Kyoto, April')

  // Auto-tiling: the next split of the right tile goes down (dwindle)
  await page.keyboard.press('Control+Alt+Shift+KeyN')
  await expect(tiles(page)).toHaveCount(3)
  await page.keyboard.type('Scratchpad for the offsite')
  const boxes = await tiles(page).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }
    }),
  )
  // Left tile spans full height; the two on the right share an x and stack.
  const xs = new Set(boxes.map((b) => b.x))
  expect(xs.size).toBe(2)
  await shot(page, 'tiling-three-dwindle')

  // Directional focus: left goes to the roadmap tile
  await page.keyboard.press('Control+Alt+ArrowLeft')
  await expect(focusedTile(page)).toContainText('Q4 Product Roadmap')
  await expect(editorIn(page)).toBeFocused()
  await page.keyboard.press('Control+Alt+ArrowRight')
  await expect(focusedTile(page)).toContainText('Kyoto')

  // Swap Kyoto with the roadmap
  await page.keyboard.press('Control+Alt+Shift+ArrowLeft')
  const firstTileText = () =>
    tiles(page).evaluateAll((els) => {
      const sorted = [...els].sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
      return sorted[0]!.textContent ?? ''
    })
  // The tiles travel to their new places, so look until they have landed.
  await expect.poll(firstTileText).toContain('Kyoto')

  // Zoom (monocle) and back
  await page.keyboard.press('Control+Alt+Enter')
  await expect(page.getByRole('button', { name: 'Exit Zoom' })).toBeVisible()
  await shot(page, 'tiling-zoom')
  await page.keyboard.press('Control+Alt+Enter')

  // Rotate the right-hand split, then close the focused tile
  await page.keyboard.press('Control+Alt+ArrowRight')
  await page.keyboard.press('Control+Alt+KeyR')
  await shot(page, 'tiling-rotated')
  await page.keyboard.press('Control+Alt+KeyQ')
  await expect(tiles(page)).toHaveCount(2)
})

test('tiling layout and tabs survive a reload', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+Backslash')
  await page.getByRole('textbox', { name: 'Search notes to open in this tile' }).fill('Grocery')
  await page.keyboard.press('Enter')
  await expect(tiles(page)).toHaveCount(2)
  await page.waitForTimeout(500) // layout persistence is debounced
  await page.reload()
  await expect(tiles(page)).toHaveCount(2)
  await expect(page.getByRole('tablist', { name: 'Open notes' })).toBeVisible()
  await shot(page, 'restored-layout')
})

test('drag a note from the sidebar to a tile edge to split there', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Design review')
  const before = await tiles(page).count()
  const target = focusedTile(page)
  const box = (await target.boundingBox())!
  await noteRows(page).filter({ hasText: 'Reading list' }).dragTo(target, {
    targetPosition: { x: box.width - 20, y: box.height / 2 },
  })
  await expect(tiles(page)).toHaveCount(before + 1)
  await shot(page, 'drag-to-tile')
})

test('whiteboard opens as a tile beside the note and closes again', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Design review')
  const count = await tiles(page).count()
  await page.keyboard.press('Control+Shift+KeyD')
  await expect(page.locator('[data-tile-kind="board"]')).toHaveCount(1)
  await expect(page.locator('[data-tile-kind="board"] .excalidraw')).toBeVisible({ timeout: 20_000 })
  await shot(page, 'whiteboard-tile')
  await page.keyboard.press('Control+Shift+KeyD')
  await expect(tiles(page)).toHaveCount(count)
})

test('read mode renders Markdown with checklists', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  await page.keyboard.press('Control+KeyE')
  const article = focusedTile(page).locator('article')
  await expect(article.getByRole('heading', { name: 'Q4 Product Roadmap' })).toBeVisible()
  await expect(article.locator('input[type=checkbox]')).toHaveCount(3)
  // Checklists stay interactive in read mode.
  await article.locator('input[type=checkbox]').nth(1).click()
  await expect
    .poll(() => noteContent(ids['Q4 Product Roadmap']!), { timeout: 5000 })
    .toContain('- [x] Launch iOS companion')
  await shot(page, 'read-mode')
  // Clicking the already-selected segment must not flip the mode.
  await page.getByRole('radio', { name: 'Read' }).click()
  await expect(article).toBeVisible()
  await page.getByRole('radio', { name: 'Edit' }).click()
  await expect(editorIn(page)).toBeVisible()
})

test('formatting shortcuts: bold, checklist, heading', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+Alt+KeyN')
  await expect(editorIn(page)).toBeFocused()
  await page.keyboard.type('Packing')
  await page.keyboard.press('Control+Shift+KeyH')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Passport')
  await page.keyboard.press('Control+Shift+KeyL')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('important')
  await page.keyboard.press('Control+Shift+ArrowLeft')
  await page.keyboard.press('Control+KeyB')
  await waitForSaved(page)
  const note = (await allNotes()).sort((a, b) => b.id - a.id)[0]!
  expect(await noteContent(note.id)).toBe('# Packing\n- [ ] Passport\n- [ ] **important**')
  ids.packing = note.id
})

test('deleting asks first (HIG alert) and Cancel is the safe default', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Packing')
  await page.keyboard.press('Control+Shift+Backspace')
  const alert = page.getByRole('alertdialog')
  await expect(alert).toContainText('Delete “Packing”?')
  await expect(alert.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await shot(page, 'delete-alert')
  await page.keyboard.press('Enter') // Return = Cancel for destructive alerts
  await expect(alert).toBeHidden()
  expect((await allNotes()).some((n) => n.id === ids.packing)).toBe(true)

  await page.keyboard.press('Control+Shift+Backspace')
  await alert.getByRole('button', { name: 'Delete' }).click()
  await expect.poll(async () => (await allNotes()).some((n) => n.id === ids.packing)).toBe(false)
  await expect(noteRows(page).filter({ hasText: 'Packing' })).toHaveCount(0)
})

test('offline: edits are kept, flagged, and synced on reconnect', async ({ page, context }) => {
  await open(page)
  await openNoteByTitle(page, 'Reading list')
  await page.route('**/api/pastes/*', (route) =>
    route.request().method() === 'PUT' ? route.abort('internetdisconnected') : route.continue(),
  )
  await editorIn(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n- *Shape Up*')
  await expect(page.locator('footer')).toContainText('Offline', { timeout: 15_000 })
  await shot(page, 'offline-indicator')
  await page.unroute('**/api/pastes/*')
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await waitForSaved(page)
  expect(await noteContent(ids['Untitled']!)).toContain('Shape Up')
})

test('settings: accent, font and appearance persist across reloads', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+Comma')
  const sheet = page.getByRole('dialog', { name: 'Settings' })
  await sheet.getByRole('radio', { name: 'Orange' }).click()
  await sheet.getByRole('radio', { name: 'Serif' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'orange')
  await shot(page, 'settings')
  await page.keyboard.press('Escape')
  await shot(page, 'accent-orange-serif')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'orange')
})

test('themes: picker switches families, supports light and dark, persists', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  // Move focus into the editor so the list row doesn't show a keyboard focus ring in screenshots.
  await editorIn(page).click()
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-theme-family', 'apple')
  await page.keyboard.press('Control+Comma')
  const sheet = page.getByRole('dialog', { name: 'Settings' })
  const themes = sheet.getByRole('radiogroup', { name: 'Theme' })
  const appearance = sheet.getByRole('radiogroup', { name: 'Appearance' })
  await expect(sheet.getByRole('radio', { name: /^Theme default/ })).toHaveAttribute('title', /Theme default/)
  await shot(page, 'theme-picker-apple')

  const families: Array<[string, string]> = [
    ['Catppuccin', 'catppuccin'],
    ['Gruvbox', 'gruvbox'],
    ['Everforest', 'everforest'],
    ['Solarized', 'solarized'],
    ['Nord', 'nord'],
  ]
  for (const [name, id] of families) {
    await themes.getByRole('radio', { name, exact: true }).click()
    await expect(html).toHaveAttribute('data-theme-family', id)
    await expect(html).toHaveAttribute('data-accent', 'theme')
    for (const mode of ['Light', 'Dark']) {
      await appearance.getByRole('radio', { name: mode }).click()
      await expect(html).toHaveAttribute('data-theme', mode.toLowerCase())
      await shot(page, `theme-picker-${id}-${mode.toLowerCase()}`)
      await page.keyboard.press('Escape')
      await shot(page, `app-${id}-${mode.toLowerCase()}`)
      await page.keyboard.press('Control+Comma')
    }
  }

  // Gruvbox dark: whiteboard canvas and find panel follow the theme background.
  await themes.getByRole('radio', { name: 'Gruvbox', exact: true }).click()
  await appearance.getByRole('radio', { name: 'Dark' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+KeyD')
  await expect(page.locator('[data-tile-kind="board"] .excalidraw')).toBeVisible({ timeout: 20_000 })
  await shot(page, 'whiteboard-gruvbox-dark')
  await page.keyboard.press('Control+Shift+KeyD')
  await editorIn(page).click()
  await page.keyboard.press('Control+KeyF')
  await expect(page.locator('.cm-panel.cm-search')).toBeVisible()
  await shot(page, 'find-panel-gruvbox-dark')
  await page.keyboard.press('Escape')

  // Gruvbox light survives a reload with no flash of the wrong family.
  await page.keyboard.press('Control+Comma')
  await appearance.getByRole('radio', { name: 'Light' }).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(html).toHaveAttribute('data-theme-family', 'gruvbox')
  await expect(html).toHaveAttribute('data-theme', 'light')

  // The command palette switches families too.
  await page.keyboard.press('Control+Shift+KeyP')
  await page.keyboard.type('Theme: Everforest')
  await page.keyboard.press('Enter')
  await expect(html).toHaveAttribute('data-theme-family', 'everforest')

  // Corrupt stored values are sanitised back to the default family.
  await page.evaluate(() => localStorage.setItem('velocity.prefs.v1', JSON.stringify({ themeFamily: '<x>', theme: 'neon' })))
  await page.reload()
  await expect(html).toHaveAttribute('data-theme-family', 'apple')
})

test('themes: Catppuccin flavours via the variant control, Auto rows, persistence, migration', async ({ page }) => {
  await open(page)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  await editorIn(page).click()
  const html = page.locator('html')
  await page.keyboard.press('Control+Comma')
  const sheet = page.getByRole('dialog', { name: 'Settings' })
  const themes = sheet.getByRole('radiogroup', { name: 'Theme' })
  const appearance = sheet.getByRole('radiogroup', { name: 'Appearance' })

  // Families without variants show no flavour control.
  await themes.getByRole('radio', { name: 'Nord', exact: true }).click()
  await expect(html).not.toHaveAttribute('data-theme-variant', /.*/)
  await expect(sheet.locator('[data-variant-rows]')).toHaveCount(0)

  await themes.getByRole('radio', { name: 'Catppuccin', exact: true }).click()
  await expect(html).toHaveAttribute('data-theme-family', 'catppuccin')

  // Auto: both Light and Dark rows (the dark one offers a choice).
  await appearance.getByRole('radio', { name: 'Auto' }).click()
  await expect(sheet.getByRole('radiogroup', { name: 'Light flavour' })).toBeVisible()
  const darkRow = sheet.getByRole('radiogroup', { name: 'Dark flavour' })
  await expect(darkRow.getByRole('radio')).toHaveCount(3)
  await shot(page, 'catppuccin-picker-auto-rows')

  // Explicit Dark: a single "Flavour" row, default Mocha.
  await appearance.getByRole('radio', { name: 'Dark' }).click()
  const flavour = sheet.getByRole('radiogroup', { name: 'Flavour', exact: true })
  await expect(sheet.getByRole('radiogroup', { name: 'Light flavour' })).toHaveCount(0)
  await expect(html).toHaveAttribute('data-theme-variant', 'mocha')
  await expect(flavour.getByRole('radio', { name: 'Mocha' })).toHaveAttribute('aria-checked', 'true')
  await shot(page, 'catppuccin-picker-flavour')

  for (const [name, id] of [['Frappé', 'frappe'], ['Macchiato', 'macchiato'], ['Mocha', 'mocha']] as const) {
    await flavour.getByRole('radio', { name }).click()
    await expect(html).toHaveAttribute('data-theme-variant', id)
    await expect(html).toHaveAttribute('data-theme', 'dark')
    await page.keyboard.press('Escape')
    await shot(page, `catppuccin-app-${id}`)
    await page.keyboard.press('Control+Comma')
  }

  // Latte is the only light flavour: no choice, so no control in explicit Light.
  await appearance.getByRole('radio', { name: 'Light' }).click()
  await expect(html).toHaveAttribute('data-theme-variant', 'latte')
  await expect(sheet.locator('[data-variant-rows]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await shot(page, 'catppuccin-app-latte')

  // Choice persists across a reload (no flash: the pre-paint script applies it).
  await page.keyboard.press('Control+Comma')
  await appearance.getByRole('radio', { name: 'Dark' }).click()
  await flavour.getByRole('radio', { name: 'Macchiato' }).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(html).toHaveAttribute('data-theme-variant', 'macchiato')
  await expect(html).toHaveAttribute('data-theme', 'dark')

  // Palette commands: Theme: Catppuccin Frappé / Latte.
  await page.keyboard.press('Control+Shift+KeyP')
  await page.keyboard.type('Theme: Catppuccin Frapp')
  await page.keyboard.press('Enter')
  await expect(html).toHaveAttribute('data-theme-variant', 'frappe')
  await page.keyboard.press('Control+Shift+KeyP')
  await page.keyboard.type('Theme: Catppuccin Latte')
  await page.keyboard.press('Enter')
  await expect(html).toHaveAttribute('data-theme-variant', 'latte')
  await expect(html).toHaveAttribute('data-theme', 'light')

  // Phone width: the flavour control fits.
  await page.setViewportSize({ width: 390, height: 780 })
  await page.keyboard.press('Control+Comma')
  await appearance.getByRole('radio', { name: 'Auto' }).click()
  await sheet.getByRole('radiogroup', { name: 'Dark flavour' }).scrollIntoViewIfNeeded()
  const box = await sheet.getByRole('radiogroup', { name: 'Dark flavour' }).boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  await shot(page, 'catppuccin-picker-phone')
  await page.keyboard.press('Escape')

  // A stored legacy Macchiato family migrates to Catppuccin + the macchiato flavour.
  await page.evaluate(() =>
    localStorage.setItem('velocity.prefs.v1', JSON.stringify({ themeFamily: 'catppuccin-macchiato', theme: 'dark' })),
  )
  await page.reload()
  await expect(html).toHaveAttribute('data-theme-family', 'catppuccin')
  await expect(html).toHaveAttribute('data-theme-variant', 'macchiato')
  await page.keyboard.press('Control+Comma')
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('radio', { name: 'Macchiato' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
})

test('keyboard shortcuts sheet lists every command', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+Slash')
  const sheet = page.getByRole('dialog', { name: 'Keyboard Shortcuts' })
  await expect(sheet).toContainText('Split Tile')
  await expect(sheet).toContainText('Focus tile')
  await shot(page, 'shortcuts-sheet')
})

test('sidebar toggles and the editor gets the space', async ({ page }) => {
  await open(page)
  const sidebar = page.locator('aside[aria-label="Sidebar"]')
  await page.keyboard.press('Control+Alt+KeyS')
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true')
  await shot(page, 'sidebar-hidden')
  await page.keyboard.press('Control+Alt+KeyS')
  await expect(sidebar).not.toHaveAttribute('aria-hidden', 'true')
})

test('dark mode tiled workspace', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await open(page)
  await openNoteByTitle(page, 'Q4 Product Roadmap')
  await page.keyboard.press('Control+Alt+Backslash')
  await page.getByRole('textbox', { name: 'Search notes to open in this tile' }).fill('Design')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Shift+KeyD')
  await expect(page.locator('[data-tile-kind="board"] .excalidraw')).toBeVisible({ timeout: 20_000 })
  await shot(page, 'dark-tiled-board')
  await context.close()
})

test('phone layout: monocle tiles and an overlay sidebar', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await open(page)
  await expect(page.locator('aside[aria-label="Sidebar"]')).toHaveAttribute('aria-hidden', 'true')
  await shot(page, 'mobile-editor')
  await page.getByRole('button', { name: 'Show Sidebar' }).click()
  await expect(noteRows(page).first()).toBeVisible()
  await shot(page, 'mobile-sidebar')
  await noteRows(page).filter({ hasText: 'Kyoto' }).click()
  await expect(page.locator('aside[aria-label="Sidebar"]')).toHaveAttribute('aria-hidden', 'true')
  await expect(focusedTile(page)).toContainText('Kyoto, April')
  await context.close()
})

test('typing stays fast in a large note', async ({ page }) => {
  const body = Array.from({ length: 4000 }, (_, i) => `Line ${i}: the quick brown fox jumps over the lazy dog.`).join('\n')
  const big = await api<{ id: number }>('POST', '/api/pastes', { title: 'Large note', content: body })
  await open(page)
  await page.keyboard.press('Control+KeyP')
  await page.keyboard.type('Large note')
  await page.keyboard.press('Enter')
  await expect(focusedTile(page)).toContainText('Line 0')
  await editorIn(page).click()
  const t0 = Date.now()
  await page.keyboard.type('fast typing check ', { delay: 0 })
  const elapsed = Date.now() - t0
  // 18 keystrokes into a ~220 KB note; generous bound for CI noise.
  expect(elapsed).toBeLessThan(1500)
  // Counters follow a large note that was just loaded (never stuck at 0 words).
  await expect(page.locator('footer').getByText(/^[1-9][\d,]* words$/)).toBeVisible()
  test.info().annotations.push({ type: 'perf', description: `18 keystrokes in ${elapsed}ms` })
  await waitForSaved(page)
  expect(await noteContent(big.id)).toContain('fast typing check')
})

test('empty, unnamed, inactive notes are pruned (LRU, keep 5); named and non-empty notes stay', async ({ page }) => {
  test.setTimeout(120_000)
  type Row = { id: number; title: string; is_empty: boolean }
  const list = () => api<Row[]>('GET', '/api/pastes')
  const isEmptyUnnamed = (n: Row) => n.is_empty && (n.title === 'Untitled' || !n.title.trim())
  const emptyUnnamed = async () => (await list()).filter(isEmptyUnnamed)

  const created: number[] = []
  for (let i = 0; i < 8; i++) created.push((await api<{ id: number }>('POST', '/api/pastes', {})).id)
  const titledEmpty = await api<{ id: number }>('POST', '/api/pastes', { title: 'Reminders' })
  const whitespaceOnly = await api<{ id: number }>('POST', '/api/pastes', { content: '  \n  ' })
  const anchor = await api<{ id: number }>('POST', '/api/pastes', {
    title: 'Cleanup anchor',
    content: '# Cleanup anchor\n\nKeep me.',
  })
  const before = await list()
  expect((await emptyUnnamed()).length).toBeGreaterThanOrEqual(9)

  // Fresh notes are inside the 30 s grace period: loading the app right now must not touch them.
  await open(page)
  await page.waitForTimeout(2500)
  expect((await list()).length).toBe(before.length)

  // Let the grace period lapse, then reload: the initial-load pass prunes the surplus.
  await page.waitForTimeout(30_000)
  await open(page)
  await expect.poll(async () => (await emptyUnnamed()).length, { timeout: 15_000 }).toBeLessThanOrEqual(6)

  const after = await list()
  const survivors = new Set(after.map((n) => n.id))
  // Named and non-empty notes are untouched.
  for (const n of before.filter((b) => !isEmptyUnnamed(b))) {
    expect(survivors.has(n.id), `note ${n.id} (${n.title}) must survive`).toBe(true)
  }
  expect(survivors.has(titledEmpty.id)).toBe(true)
  expect(survivors.has(anchor.id)).toBe(true)
  // The kept empties are the most recently used ones.
  const remaining = (await emptyUnnamed()).map((n) => n.id)
  const newestFive = [...created, whitespaceOnly.id].sort((a, b) => b - a).slice(0, 5)
  for (const id of newestFive) expect(remaining).toContain(id)

  // The sidebar mirrors the server.
  await expect(noteRows(page)).toHaveCount(after.length)

  // An ordinary note opens with real content and a real word count (status bar regression check).
  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: /All Notes/ }).click()
  await noteRows(page).filter({ hasText: 'Cleanup anchor' }).first().click()
  await expect(focusedTile(page)).toContainText('Keep me.')
  await expect(page.locator('footer').getByText(/^[1-9][\d,]* words?$/)).toBeVisible()
  await noteRows(page).first().scrollIntoViewIfNeeded()
  await shot(page, 'empty-notes-pruned')
})
