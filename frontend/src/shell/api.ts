import { nativeApi } from './bridge'

/** Header the backend checks on every /api request (see backend app.py). */
export const TOKEN_HEADER = 'X-MT-Token'

let tokenPromise: Promise<string> | null = null

/** Session token from the desktop launcher; empty in browser dev, where the backend has none. */
export function sessionToken(): Promise<string> {
  tokenPromise ??= nativeApi().then((api) => (api ? api.get_token() : ''))
  return tokenPromise
}
