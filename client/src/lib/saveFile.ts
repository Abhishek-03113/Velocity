import { desktopConfig } from './desktop'

/** Hands the user a file: a browser download, or a native save dialog on desktop. False when cancelled or failed. */
export async function saveFile(filename: string, data: Blob | string, mime = 'application/octet-stream'): Promise<boolean> {
  const blob = typeof data === 'string' ? new Blob([data], { type: mime }) : data
  if (desktopConfig()) {
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      return await invoke<boolean>('save_file', new Uint8Array(await blob.arrayBuffer()), {
        headers: { 'x-file-name': encodeURIComponent(filename) },
      })
    } catch (err) {
      console.error('[saveFile] could not write the file:', err)
      return false
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke later: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return true
}
