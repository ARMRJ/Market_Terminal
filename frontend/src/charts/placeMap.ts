/** A small regional map around one place, for WX's radar. */
import { NavigationControl } from 'maplibre-gl'
import type { RadarLayers } from '@/radar/radar'
import { createBaseMap } from './baseMap'
import type { ChartTheme } from './theme'

const PLACE = 'place'
/** Shows a few hundred kilometres around the place: what could arrive in the next hours. */
const REGION_ZOOM = 6

export interface PlaceMap {
  setRadar(radar: RadarLayers | null): void
  destroy(): void
}

export function createPlaceMap(
  container: HTMLElement,
  theme: ChartTheme,
  place: { lat: number; lon: number },
  onBasemapError: (message: string) => void,
): PlaceMap {
  const center: [number, number] = [place.lon, place.lat]
  // The panel scrolls, so the wheel must not zoom the map: use the buttons or double-click.
  const base = createBaseMap(container, theme, {
    center,
    zoom: REGION_ZOOM,
    scrollZoom: false,
    onBasemapError,
  })
  base.map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
  base.map.on('load', () => {
    base.map.addSource(PLACE, { type: 'geojson', data: { type: 'Point', coordinates: center } })
    base.map.addLayer({
      id: PLACE,
      type: 'circle',
      source: PLACE,
      paint: {
        'circle-radius': 5,
        'circle-color': theme.accent,
        'circle-stroke-color': theme.background,
        'circle-stroke-width': 2,
      },
    })
    base.startRadar(PLACE)
  })
  return { setRadar: base.setRadar, destroy: base.destroy }
}
