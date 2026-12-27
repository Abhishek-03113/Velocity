/** Compiles server/desktop.ts to the binary Tauri bundles as `externalBin`. */
import path from 'node:path'
import { $ } from 'bun'

const BUN_TARGETS: Record<string, string> = {
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
}

// Tauri sets this for the before* commands, so `tauri build --target` is honoured.
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || (await $`rustc --print host-tuple`.text()).trim()
const target = BUN_TARGETS[triple]
if (!target) throw new Error(`No sidecar target for ${triple}. Known: ${Object.keys(BUN_TARGETS).join(', ')}`)

const root = path.resolve(import.meta.dir, '../..')
const outfile = path.join(root, 'desktop/src-tauri/binaries', `velocity-server-${triple}${triple.includes('windows') ? '.exe' : ''}`)
// `.env` stays on: the sidecar runs in the data folder, where a `.env` holds optional server settings.
await $`bun build --compile --minify --target=${target} --no-compile-autoload-bunfig --outfile=${outfile} ${path.join(root, 'server/desktop.ts')}`
