/** Pure logic for FLY's radar layer: tile addresses, which frames to show, staleness. */
import type { components } from '@/api/schema'

export type RadarFrames = components['schemas']['RadarFrames']
export type RadarKind = RadarFrames['kind']
export type RadarMode = 'off' | RadarKind

/** Frames played: the last hour, at one image every 6 minutes. */
export const LOOP_FRAMES = 10
/** The newest image is normally under 15 minutes old. */
export const STALE_AFTER_S = 30 * 60

/** A saved mode, or off for anything unexpected in an old workspace. */
export function radarMode(saved: string): RadarMode {
  return saved === 'rain' || saved === 'snow' ? saved : 'off'
}

/** MapLibre's worker needs absolute addresses. */
export function radarTileUrl(origin: string, kind: RadarKind, frame: number): string {
  return `${origin}/api/weather/radar/${kind}/${frame}/{z}/{x}/{y}.png`
}

/** True for our own API's addresses: the only ones that may carry the session token. */
export function isOwnApi(url: string, origin: string): boolean {
  return url.startsWith(`${origin}/api/`)
}

/** The frames to keep on the map: just the newest, or the last hour while playing. */
export function shownFrames(frames: readonly number[], playing: boolean): number[] {
  return frames.slice(playing ? -LOOP_FRAMES : -1)
}

export function isStale(frame: number, nowS: number): boolean {
  return nowS - frame > STALE_AFTER_S
}
