/**
 * The map FLY and WX share, on MapLibre GL: dark basemap with a plain fallback, radar layers,
 * and the session token on requests to our own API (docs/adr/0005, 0008).
 */
import { Map as MapLibre, type StyleSpecification, setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre looks for its worker next to its own bundle, which Vite moves (pre-bundling in
// dev, hashing in builds). Hand it the worker file's real URL instead.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { isOwnApi, RADAR_BOUNDS, type RadarLayers } from '@/radar/radar'
import { sessionToken, TOKEN_HEADER } from '@/shell/api'
import type { ChartTheme } from './theme'

/** Free dark vector basemap (CARTO, OpenStreetMap data); no key. */
const BASEMAP_URL = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
setWorkerUrl(workerUrl)

/** Radar sources and layers are named after their tile address. */
const RADAR_PREFIX = 'radar:'
const RADAR_OPACITY = 0.6

export interface BaseMapOptions {
  center: [lon: number, lat: number]
  zoom: number
  /** False where the wheel should scroll the panel instead. */
  scrollZoom?: boolean
  /** The basemap couldn't load (offline): the rest shows on a plain background. */
  onBasemapError?(message: string): void
}

export interface BaseMap {
  map: MapLibre
  /** Radar to show, or null for none. Can be called before the map has loaded. */
  setRadar(radar: RadarLayers | null): void
  /** Call once the caller's own layers exist: radar goes under `beforeId`. */
  startRadar(beforeId: string): void
  destroy(): void
}

function fallbackStyle(theme: ChartTheme): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': theme.background } },
    ],
  }
}

export function createBaseMap(
  container: HTMLElement,
  theme: ChartTheme,
  options: BaseMapOptions,
): BaseMap {
  const map = new MapLibre({
    container,
    style: BASEMAP_URL,
    center: options.center,
    zoom: options.zoom,
    scrollZoom: options.scrollZoom ?? true,
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    // Our API wants the session token; nobody else may see it.
    transformRequest: (url) =>
      isOwnApi(url, window.location.origin)
        ? sessionToken().then((token) => ({
            url,
            headers: token ? { [TOKEN_HEADER]: token } : {},
          }))
        : undefined,
  })
  map.touchZoomRotate.disableRotation()

  let radar: RadarLayers | null = null
  let radarBefore: string | null = null
  let loaded = false
  let fellBack = false
  map.on('load', () => {
    loaded = true
  })

  /** Every kept frame is its own layer, loaded but transparent, so playing doesn't flicker. */
  function applyRadar() {
    if (radarBefore === null) return
    const wanted = new Set(radar?.tiles.map((t) => RADAR_PREFIX + t))
    for (const id of Object.keys(map.getStyle().sources)) {
      if (!id.startsWith(RADAR_PREFIX) || wanted.has(id)) continue
      map.removeLayer(id)
      map.removeSource(id)
    }
    if (!radar) return
    for (const tiles of radar.tiles) {
      const id = RADAR_PREFIX + tiles
      const opacity = tiles === radar.current ? RADAR_OPACITY : 0
      if (map.getLayer(id)) {
        map.setPaintProperty(id, 'raster-opacity', opacity)
        continue
      }
      map.addSource(id, {
        type: 'raster',
        tiles: [tiles],
        tileSize: 256,
        maxzoom: radar.maxZoom,
        bounds: RADAR_BOUNDS,
      })
      map.addLayer(
        {
          id,
          type: 'raster',
          source: id,
          paint: {
            'raster-opacity': opacity,
            'raster-opacity-transition': { duration: 0 },
            'raster-fade-duration': 0,
          },
        },
        radarBefore,
      )
    }
  }

  map.on('error', (e) => {
    const source = (e as { sourceId?: string }).sourceId
    if (source?.startsWith(RADAR_PREFIX)) {
      radar?.onTileError()
      return
    }
    // The basemap style itself failed (offline, blocked): carry on without it. Errors for
    // other URLs (a tile, a sprite) aren't fatal; a network failure carries no URL.
    const url = (e.error as { url?: string } | undefined)?.url
    if (url && url !== BASEMAP_URL) return
    if (!map.isStyleLoaded() && !fellBack && !loaded) {
      fellBack = true
      options.onBasemapError?.(e.error?.message || 'Basemap unavailable')
      map.setStyle(fallbackStyle(theme))
    }
  })

  // Follow the panel's size: the workspace grid resizes panels without a window resize.
  const resize = new ResizeObserver(() => map.resize())
  resize.observe(container)

  return {
    map,
    setRadar(next) {
      radar = next
      applyRadar()
    },
    startRadar(beforeId) {
      radarBefore = beforeId
      applyRadar()
    },
    destroy() {
      resize.disconnect()
      map.remove()
    },
  }
}
