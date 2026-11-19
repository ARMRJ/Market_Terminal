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
}

declare global {
  interface Window {
    pywebview?: { api: NativeApi }
  }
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
