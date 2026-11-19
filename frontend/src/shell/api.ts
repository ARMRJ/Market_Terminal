import { nativeApi } from './bridge'

/** Header the backend checks on every /api request (see backend app.py). */
const TOKEN_HEADER = 'X-MT-Token'

let tokenPromise: Promise<string> | null = null

/** Session token from the desktop launcher; empty in browser dev, where the backend has none. */
function sessionToken(): Promise<string> {
  tokenPromise ??= nativeApi().then((api) => (api ? api.get_token() : ''))
  return tokenPromise
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const token = await sessionToken()
  const response = await fetch(`/api${path}`, {
    headers: token ? { [TOKEN_HEADER]: token } : {},
    signal,
  })
  if (!response.ok) throw new Error(`GET ${path} failed: ${response.status}`)
  return (await response.json()) as T
}
