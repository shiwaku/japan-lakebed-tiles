import type { Map as MapView } from 'maplibre-gl'
import { height, LAKE_ZOOM } from './lake.js'
import { gridZoom } from './ranges.js'

export interface Tile {
  lake: Uint8ClampedArray | null
  ground: Uint8ClampedArray
  depths: Int32Array | null
  level: number
}

export function createReadout() {
  const depth = document.querySelector('#depth')!
  const bed = document.querySelector('#height')!
  const base = document.querySelector('#baseHeight')!
  const values = document.querySelector('.values')!
  const hint = document.querySelector('#hint')!
  const refit = document.querySelector<HTMLButtonElement>('#refit')!
  const status = document.querySelector('#status')!
  const tiles = new Map<string, Tile>()
  let centerKey: string

  function remember(map: MapView, key: string, tile: Tile) {
    tiles.delete(key)
    if (tiles.size >= 28) {
      // Evict hidden parent tiles first, but keep the center pixel available.
      const others = [...tiles.keys()].filter(k => k !== centerKey)
      const current = gridZoom(map) + '/'
      tiles.delete(others.find(k => !k.startsWith(current)) ?? others[0])
    }
    tiles.set(key, tile)
    inspect(map)
  }

  function inspect(map: MapView) {
    const { lng, lat } = map.getCenter()
    const z = gridZoom(map)
    const size = 2 ** z * 512
    const x = Math.floor((lng + 180) / 360 * size)
    const y = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * size)
    centerKey = [z, x >> 9, y >> 9].join('/')
    const tile = tiles.get(centerKey)
    const pixel = (y % 512) * 512 + x % 512
    const h = tile?.lake ? height(tile.lake, pixel * 4) : null
    const land = tile ? height(tile.ground, pixel * 4) : null
    depth.textContent = h === null || !tile?.depths ? '—' : (tile.depths[pixel] / 100).toFixed(2) + ' m'
    bed.textContent = h === null ? '—' : h.toFixed(2) + ' m'
    base.textContent = land === null ? '—' : land.toFixed(2) + ' m'

    values.classList.toggle('averaged', h !== null && z < LAKE_ZOOM)
    refit.hidden = !tile || h !== null
    const message = !tile ? '測定点の地形を読み込んでいます'
      : h === null ? '湖底データなし'
      : '地図を動かして、点を調べたい場所へ'
    if (hint.textContent !== message) hint.textContent = message
    const label = h === null ? '湖底データなし' : '湖底 Z13' + (z < LAKE_ZOOM ? ' を縮小' : '')
    status.textContent = tile ? '測定点　Mapterhorn Z' + tile.level + ' ／ ' + label : message
  }

  return { tiles, remember, inspect, refit }
}
