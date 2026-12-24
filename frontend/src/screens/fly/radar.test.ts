import { describe, expect, it } from 'vitest'
import { isOwnApi, isStale, LOOP_FRAMES, radarMode, radarTileUrl, shownFrames } from './radar'

const ORIGIN = 'http://127.0.0.1:8765'

describe('radar', () => {
  it('reads saved modes', () => {
    expect(radarMode('snow')).toBe('snow')
    expect(radarMode('hail')).toBe('off')
  })

  it('sends the token to our API only', () => {
    expect(isOwnApi(radarTileUrl(ORIGIN, 'rain', 5), ORIGIN)).toBe(true)
    expect(isOwnApi('https://basemaps.cartocdn.com/api/x', ORIGIN)).toBe(false)
    expect(isOwnApi(`${ORIGIN}.evil.example/api/x`, ORIGIN)).toBe(false)
    expect(isOwnApi(`https://evil.example/?${ORIGIN}/api/`, ORIGIN)).toBe(false)
  })

  it('shows the newest frame, or the last hour when playing', () => {
    const frames = Array.from({ length: 31 }, (_, i) => i)
    expect(shownFrames(frames, false)).toEqual([30])
    expect(shownFrames(frames, true)).toHaveLength(LOOP_FRAMES)
    expect(shownFrames(frames, true).at(-1)).toBe(30)
    expect(shownFrames([], true)).toEqual([])
  })

  it('flags old images', () => {
    expect(isStale(1000, 1000 + 29 * 60)).toBe(false)
    expect(isStale(1000, 1000 + 31 * 60)).toBe(true)
  })
})
