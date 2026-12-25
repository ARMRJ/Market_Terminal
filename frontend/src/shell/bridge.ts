/**
 * Typed access to the pywebview JS bridge (desktop/launcher.py `Bridge`).
 * The bridge is only for native actions; all data goes through the HTTP API.
 * In a plain browser (`make dev`) there is no bridge and every call is a no-op.
 */

export interface NativeApi {
  get_token(): Promise<string>
  minimize(): Promise<void>
  /** Resolves to whether the window is now maximized. */
  toggle_maximize(): Promise<boolean>
  close(): Promise<void>
  /** Opens an http(s) link in the system browser. Resolves to whether it did. */
  open_url(url: string): Promise<boolean>
  /** Asks where to save an Excel export and downloads it there. `query` is the query string
   * of /api/export/series.xlsx. Resolves to the path written, or null if cancelled. */
  save_export(query: string, filename: string): Promise<string | null>
}

declare global {
  interface Window {
    pywebview?: { api: NativeApi }
  }
}

/** Open a web link outside the app: the system browser on desktop, a new tab in a browser.
 * Anything but http(s) is ignored (links can come from outside sources such as feeds). */
export function openExternal(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  // Synchronous on purpose: browsers block window.open outside the click that caused it.
  const native = window.pywebview?.api
  if (native?.open_url) void native.open_url(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

// pywebview injects its API after page load and then fires `pywebviewready`.
// In a browser that event never comes, so give up after a short wait.
const BRIDGE_WAIT_MS = 1500

let nativePromise: Promise<NativeApi | null> | null = null

export function nativeApi(): Promise<NativeApi | null> {
  nativePromise ??= new Promise((resolve) => {
    if (window.pywebview?.api?.get_token) {
      resolve(window.pywebview.api)
      return
    }
    const timer = window.setTimeout(() => resolve(null), BRIDGE_WAIT_MS)
    window.addEventListener(
      'pywebviewready',
      () => {
        window.clearTimeout(timer)
        resolve(window.pywebview?.api ?? null)
      },
      { once: true },
    )
  })
  return nativePromise
}
