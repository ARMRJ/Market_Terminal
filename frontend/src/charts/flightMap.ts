/**
 * Live aircraft map for FLY, on MapLibre GL (docs/adr/0005). Everything MapLibre-specific
 * lives in this module; the screen speaks in Flight and View.
 *
 * Planes are one GeoJSON symbol layer (WebGL, fine for the ~10k aircraft of a world view),
 * rotated to their track and coloured by altitude band. Between polls their positions are
 * dead-reckoned a few times a second so they move instead of jumping every poll.
 */
import {
  type GeoJSONSource,
  type LayerSpecification,
  Map as MapLibre,
  type StyleSpecification,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { FeatureCollection, Point } from 'geojson'
// MapLibre looks for its worker next to its own bundle, which Vite moves (pre-bundling in
// dev, hashing in builds). Hand it the worker file's real URL instead.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import {
  ALTITUDE_BANDS,
  altitudeBand,
  type BandId,
  extrapolate,
  type Flight,
  type View,
} from '@/screens/fly/flights'
import { isOwnApi } from '@/screens/fly/radar'
import { sessionToken, TOKEN_HEADER } from '@/shell/api'
import type { ChartTheme } from './theme'

/** Free dark vector basemap (CARTO, OpenStreetMap data); no key. */
const BASEMAP_URL = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
setWorkerUrl(workerUrl)

const SOURCE = 'flights'
const PLANES = 'flights-planes'
const SELECTED = 'flights-selected'
const LABELS = 'flights-labels'
/** Radar sources and layers are named after their tile address. */
const RADAR_PREFIX = 'radar:'
const RADAR_OPACITY = 0.6
/** Roughly the area of the North American composite: no requests for tiles outside it. */
const RADAR_BOUNDS: [number, number, number, number] = [-180, 10, -40, 85]
/** How often planes are moved between polls; slower when there are many. */
const TICK_MS = 250
const TICK_MS_BUSY = 1000
const BUSY = 3000

export interface FlightMapOptions {
  center?: [lon: number, lat: number]
  zoom?: number
  onSelect(icao24: string | null): void
  /** The visible area, after each pan or zoom (and once loaded). */
  onView(view: View): void
  /** The basemap couldn't load (offline): planes still show on a plain background. */
  onBasemapError?(message: string): void
  /** A radar tile couldn't load. */
  onRadarError?(): void
}

export interface RadarLayers {
  /** Tile addresses of the frames to keep loaded, with {z}/{x}/{y}. */
  tiles: string[]
  /** The one to show. */
  current: string
  maxZoom: number
}

export interface FlightMap {
  setFlights(flights: readonly Flight[]): void
  select(icao24: string | null): void
  /** Radar under the planes, or null for none. */
  setRadar(radar: RadarLayers | null): void
  /** Fly the map to a position, zooming in to at least `minZoom`. */
  focus(lon: number, lat: number, minZoom?: number): void
  destroy(): void
}

/** Band colours from the theme's series tokens, low to high. */
function bandColors(theme: ChartTheme): Record<BandId, string> {
  const [blue, orange, teal, purple] = theme.series
  return {
    ground: theme.subtle,
    low: orange ?? theme.accent,
    mid: teal ?? theme.accent,
    high: blue ?? theme.accent,
    cruise: purple ?? theme.accent,
  }
}

export function altitudeLegend(theme: ChartTheme): { label: string; color: string }[] {
  const colors = bandColors(theme)
  return [
    { label: 'Ground', color: colors.ground },
    ...ALTITUDE_BANDS.map((b) => ({ label: b.label, color: colors[b.id] })),
  ]
}

/** A small airliner silhouette pointing north, in `color` with a dark outline. */
function planeImage(color: string, outline: string): ImageData {
  const size = 48 // drawn at 2x, shown at 24 px
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is not available')
  const points: [number, number][] = [
    [24, 3],
    [26.5, 8],
    [26.5, 18],
    [44, 28],
    [44, 32],
    [26.5, 27],
    [26, 38],
    [32, 43],
    [32, 46],
    [24, 43.5],
    [16, 46],
    [16, 43],
    [22, 38],
    [21.5, 27],
    [4, 32],
    [4, 28],
    [21.5, 18],
    [21.5, 8],
  ]
  ctx.beginPath()
  for (const [i, [x, y]] of points.entries()) {
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.lineJoin = 'round'
  ctx.lineWidth = 3
  ctx.strokeStyle = outline
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
  return ctx.getImageData(0, 0, size, size)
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

/** The font the basemap's own labels use, so ours load from the same glyph server. */
function basemapFont(layers: readonly LayerSpecification[]): string[] | null {
  for (const layer of layers) {
    if (layer.type !== 'symbol') continue
    const font = layer.layout?.['text-font']
    if (Array.isArray(font) && font.every((f) => typeof f === 'string')) return font as string[]
  }
  return null
}

export function createFlightMap(
  container: HTMLElement,
  theme: ChartTheme,
  options: FlightMapOptions,
): FlightMap {
  const map = new MapLibre({
    container,
    style: BASEMAP_URL,
    center: options.center ?? [-76, 45],
    zoom: options.zoom ?? 5.5,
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

  let flights: readonly Flight[] = []
  let selected: string | null = null
  let radar: RadarLayers | null = null
  let ready = false
  let fellBack = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const colors = bandColors(theme)

  function features(): FeatureCollection<Point> {
    const now = Date.now() / 1000
    return {
      type: 'FeatureCollection',
      features: flights.map((f) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: extrapolate(f, now) },
        properties: {
          id: f.icao24,
          callsign: f.callsign || f.icao24,
          track: f.true_track ?? 0,
          band: altitudeBand(f),
        },
      })),
    }
  }

  function draw() {
    if (!ready) return
    map.getSource<GeoJSONSource>(SOURCE)?.setData(features())
  }

  function tick() {
    if (!document.hidden) draw()
    timer = setTimeout(tick, flights.length > BUSY ? TICK_MS_BUSY : TICK_MS)
  }

  function reportView() {
    const b = map.getBounds()
    options.onView({
      lamin: b.getSouth(),
      lomin: b.getWest(),
      lamax: b.getNorth(),
      lomax: b.getEast(),
    })
  }

  function applySelection() {
    if (!ready) return
    map.setFilter(SELECTED, ['==', ['get', 'id'], selected ?? ''])
  }

  /** Every kept frame is its own layer, loaded but transparent, so playing doesn't flicker. */
  function applyRadar() {
    if (!ready) return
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
        SELECTED, // the lowest plane layer
      )
    }
  }

  map.on('error', (e) => {
    const source = (e as { sourceId?: string }).sourceId
    if (source?.startsWith(RADAR_PREFIX)) {
      options.onRadarError?.()
      return
    }
    // The basemap style itself failed (offline, blocked): carry on without it. Errors for
    // other URLs (a tile, a sprite) aren't fatal; a network failure carries no URL.
    const url = (e.error as { url?: string } | undefined)?.url
    if (url && url !== BASEMAP_URL) return
    if (!map.isStyleLoaded() && !fellBack && !ready) {
      fellBack = true
      options.onBasemapError?.(e.error?.message || 'Basemap unavailable')
      map.setStyle(fallbackStyle(theme))
    }
  })

  map.on('load', () => {
    for (const [band, color] of Object.entries(colors)) {
      map.addImage(`plane-${band}`, planeImage(color, theme.background), { pixelRatio: 2 })
    }
    map.addSource(SOURCE, { type: 'geojson', data: features() })
    map.addLayer({
      id: SELECTED,
      type: 'circle',
      source: SOURCE,
      filter: ['==', ['get', 'id'], ''],
      paint: {
        'circle-radius': 15,
        'circle-color': 'transparent',
        'circle-stroke-color': theme.accent,
        'circle-stroke-width': 1.5,
      },
    })
    map.addLayer({
      id: PLANES,
      type: 'symbol',
      source: SOURCE,
      layout: {
        'icon-image': ['concat', 'plane-', ['get', 'band']],
        'icon-rotate': ['get', 'track'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.55, 6, 0.8, 10, 1],
      },
    })
    const font = basemapFont(map.getStyle().layers)
    if (font) {
      map.addLayer({
        id: LABELS,
        type: 'symbol',
        source: SOURCE,
        minzoom: 7,
        layout: {
          'text-field': ['get', 'callsign'],
          'text-font': font,
          'text-size': 10,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': theme.text,
          'text-halo-color': theme.background,
          'text-halo-width': 1,
        },
      })
    }
    ready = true
    applySelection()
    applyRadar()
    draw()
    reportView()
    tick()
  })

  map.on('moveend', () => {
    if (ready) reportView()
  })

  map.on('click', (e) => {
    if (!ready) return
    const pad = 6 // planes are small: accept clicks near them
    const hits = map.queryRenderedFeatures(
      [
        [e.point.x - pad, e.point.y - pad],
        [e.point.x + pad, e.point.y + pad],
      ],
      { layers: [PLANES] },
    )
    const id = hits[0]?.properties?.id
    options.onSelect(typeof id === 'string' ? id : null)
  })
  map.on('mouseenter', PLANES, () => {
    map.getCanvas().style.cursor = 'pointer'
  })
  map.on('mouseleave', PLANES, () => {
    map.getCanvas().style.cursor = ''
  })

  // Follow the panel's size: the workspace grid resizes panels without a window resize.
  const resize = new ResizeObserver(() => map.resize())
  resize.observe(container)

  return {
    setFlights(next) {
      flights = next
      draw()
    },
    select(icao24) {
      selected = icao24
      applySelection()
    },
    setRadar(next) {
      radar = next
      applyRadar()
    },
    focus(lon, lat, minZoom = 7) {
      map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), minZoom), essential: true })
    },
    destroy() {
      clearTimeout(timer)
      resize.disconnect()
      map.remove()
    },
  }
}
