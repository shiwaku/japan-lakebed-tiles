import maplibregl, { type StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { FetchSource, PMTiles } from 'pmtiles'
import { fitBest, freeAreas } from './fit.js'
import { parseView, viewHash } from './view-hash.js'
import { visibleRanges } from './ranges.js'
import { archiveUrl, baseUrl } from './config.js'
import { sites } from './lakes.js'
import {
  decodeImage, createProtocol, source, LAKE_ZOOM, MIN_ZOOM, MAX_DEM_ZOOM,
  alignTerrain, jumpCamera, releaseElevation, updateSources,
} from './lake.js'
import { mountPale } from './names.js'
import { mountProfile } from './profile-view.js'
import { mountStory } from './story-view.js'
import { mapCredits, mountSources } from './sources'
import { createReadout } from './readout'
import { legend } from './legend'
import './pwa.js'
import './style.css'
import './story.css'

const lake = document.querySelector<HTMLSelectElement>('#lake')!
const ground = document.querySelector<HTMLInputElement>('#ground')!
const lakebed = document.querySelector<HTMLInputElement>('#lakebed')!
const relief = document.querySelector<HTMLSelectElement>('#relief')!
const terrain = document.querySelector<HTMLInputElement>('#terrain')!
const names = document.querySelector<HTMLInputElement>('#names')!
const toggle = document.querySelector<HTMLButtonElement>('#toggle')!
const settings = document.querySelector<HTMLElement>('#settings')!
const key = document.querySelector<HTMLDetailsElement>('#key')!
const target = document.querySelector<HTMLElement>('#target')!
const warning = document.querySelector('#warning')!
const container = document.querySelector<HTMLElement>('#map')!
const groups = new Map<string, HTMLOptGroupElement>()
for (const [i, site] of sites.entries()) {
  let group = groups.get(site.region)
  if (!group) {
    group = document.createElement('optgroup')
    group.label = site.region
    groups.set(site.region, group)
    lake.append(group)
  }
  group.append(new Option(site.name + '（' + site.prefecture + '）', String(i)))
}

const initial = parseView(location.hash)
lake.selectedIndex = initial ? sites.indexOf(initial.lake) : sites.findIndex(s => s.name === '田沢湖')
terrain.checked = initial?.terrain ?? true
names.checked = initial?.names ?? true
relief.value = initial?.relief ?? 'auto'
function setLayers(layers = 'both') {
  ground.checked = layers === 'both' || layers === 'ground'
  lakebed.checked = layers === 'both' || layers === 'lake'
}
setLayers(initial?.layers)
function layers() {
  if (ground.checked) return lakebed.checked ? 'both' : 'ground'
  return lakebed.checked ? 'lake' : 'none'
}
const tileModes = { both: 'static', ground: 'base', lake: 'lake', none: 'none' }
const mode = () => tileModes[layers()]
const hasTerrain = () => ground.checked || lakebed.checked
const currentLake = () => sites[Number(lake.value)]
const compact = matchMedia('(max-width: 740px), (max-height: 540px)')
function showSettings(open: boolean) {
  toggle.setAttribute('aria-expanded', String(open))
  settings.hidden = !open
  if (open) settings.scrollTop = 0
}
showSettings(!compact.matches)
key.open = !compact.matches
compact.addEventListener('change', () => showSettings(!compact.matches))
toggle.onclick = () => showSettings(settings.hidden)
settings.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    showSettings(false)
    toggle.focus()
  }
})
mountSources(currentLake, ground, lakebed, names)

// A cached partial response can truncate a range request in Chrome on macOS too.
const remote = new FetchSource(archiveUrl)
remote.chromeWindowsNoCache = true
const archive = new PMTiles(remote)
const readout = createReadout(ground, lakebed)
function showLayers() {
  readout.reset()
  relief.disabled = !ground.checked
  terrain.disabled = !hasTerrain()
  key.hidden = !hasTerrain()
  document.querySelector<HTMLElement>('#ground-key')!.hidden = !ground.checked
  document.querySelector<HTMLElement>('#lakebed-key')!.hidden = !lakebed.checked
  target.hidden = !hasTerrain()
}
showLayers()
const warn = (error: unknown) => {
  console.error(error)
  warning.textContent = '地形の取得に失敗しました。接続を確認し、再読み込みしてください。'
}
const protocol = createProtocol({
  base: baseUrl,
  async readArchive(z, x, y, signal) {
    const hit = await archive.getZxy(z, x, y, signal)
    signal.throwIfAborted()
    if (!hit) return null
    return decodeImage(new Blob([hit.data], { type: 'image/webp' }), 512, archiveUrl)
  },
  onError(error) {
    if (lakebed.checked) warn(error)
  },
  onLake(requested, key, lake, ground, depths, level) {
    if (requested !== mode()) return
    readout.remember(map, key, { lake, ground, depths, level })
  },
})
maplibregl.addProtocol('lakebed', protocol)

let landRange: number[] | null = null
let needsRange = true
function tintUrl() {
  if (!hasTerrain()) return ''
  const range = legend(currentLake(), landRange)
  return 'lakebed://depth/' + mode() + '/{z}/{x}/{y}?relief=' + relief.value + '&range=' + range.join(',')
}
let currentUrl = tintUrl()
function refreshTint() {
  const url = tintUrl()
  if (url === currentUrl) return
  currentUrl = url
  if (hasTerrain()) updateSources(map, style(), 'metric')
}
function style(): StyleSpecification {
  const paper = { id: 'paper', type: 'background', paint: { 'background-color': '#ffffff' } } as const
  if (!hasTerrain()) return { version: 8, sources: {}, layers: [paper] }
  return {
    version: 8,
    sources: {
      dem: source(mode()),
      tint: {
        type: 'raster', tileSize: 512, minzoom: MIN_ZOOM, maxzoom: MAX_DEM_ZOOM,
        tiles: [currentUrl],
      },
    },
    layers: [
      paper,
      { id: 'hypsometry', type: 'raster', source: 'tint', paint: { 'raster-fade-duration': 0 } },
    ],
    ...(terrain.checked ? { terrain: { source: 'dem', exaggeration: 1 } } : {}),
  }
}

const defaultAngle = { bearing: -15, pitch: 44 }
const centered = { left: 0, right: 0, top: 0, bottom: 0 }
function fitView({ bearing, pitch }: typeof defaultAngle) {
  const { clientWidth: width, clientHeight: height } = container
  const lake = currentLake()
  // fitBest uses positions inside the map, excluding the toolbar and safe area.
  const origin = container.getBoundingClientRect()
  const box = (selector: string) => {
    const rect = document.querySelector(selector)!.getBoundingClientRect()
    return new DOMRect(rect.x - origin.x, rect.y - origin.y, rect.width, rect.height)
  }
  const small = () => { warning.textContent = '画面が小さいため、湖全体を表示できません。' }
  let areas
  try {
    areas = freeAreas({
      panel: box('.panel'),
      buttons: box('#map .maplibregl-ctrl-top-right'),
      footer: box('#map .maplibregl-ctrl-bottom-right'),
    }, width, height)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    small()
    return { bearing, pitch, center: lake.center, zoom: LAKE_ZOOM, padding: centered }
  }
  const { center, zoom, padding, fits } = fitBest({
    center: lake.center, bounds: lake.bounds, width, height, areas, bearing, pitch,
    maxDepth: terrain.checked && lakebed.checked ? lake.maxDepth : 0, minZoom: MIN_ZOOM,
  })
  if (!fits) small()
  return { center, zoom, bearing, pitch, padding }
}

const camera = initial?.camera
const [lng, lat] = camera?.center ?? currentLake().center
const map = new maplibregl.Map({
  container: 'map', style: style(), minZoom: MIN_ZOOM, maxZoom: 17, maxPitch: 60,
  renderWorldCopies: false, maxBounds: [[122, 20], [154, 46]], attributionControl: false,
  locale: { 'AttributionControl.ToggleAttribution': '地図の出典を開閉' },
  ...defaultAngle, ...camera, center: [lng, lat], zoom: camera?.zoom ?? LAKE_ZOOM,
})
let attribution: maplibregl.AttributionControl | undefined
function updateAttribution() {
  // MapLibre has no setter for customAttribution. Preserve the user's choice
  // when replacing the standard control, including after a map drag.
  const collapsed = attribution && !container.querySelector('.maplibregl-compact-show')
  if (attribution) map.removeControl(attribution)
  attribution = new maplibregl.AttributionControl({
    compact: true,
    customAttribution: mapCredits(ground.checked, lakebed.checked, names.checked),
  })
  map.addControl(attribution, 'bottom-right')
  if (collapsed) container.querySelector<HTMLElement>('.maplibregl-ctrl-attrib-button')?.click()
}
updateAttribution()
map.addControl(new maplibregl.NavigationControl())
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }))
let styleReady = false
map.once('style.load', () => {
  styleReady = true
  alignTerrain(map)
})
const pale = mountPale(map, maplibregl, style)
pale.setVisible(names.checked)
const refreshProfile = mountProfile(map,
  (x: number, y: number, signal: AbortSignal) => protocol.profileTile(mode(), x, y, signal), hasTerrain)
readout.inspect(map)

const panel = document.querySelector<HTMLElement>('.panel')!
let fit: { width: number; height: number; padding: typeof centered } | undefined
let applied = centered

// Match the marker to the geographic center, including the camera's padding.
function positionTarget(padding: typeof centered) {
  applied = padding
  target.style.left = `calc(50% + ${(padding.left - padding.right) / 2}px)`
  target.style.top = `calc(50% + ${(padding.top - padding.bottom) / 2}px)`
}

function frameLake(angle: typeof defaultAngle, view?: typeof camera) {
  const next = view ? { ...view, padding: centered } : fitView(angle)
  fit = view ? undefined : {
    width: container.clientWidth, height: container.clientHeight, padding: next.padding,
  }
  positionTarget(next.padding)
  jumpCamera(map, next)
}

// A portrait settings sheet can cover a marker placed below the panel. Move
// the marker and both maps together, without changing the measured location.
function keepTargetVisible() {
  if (!fit) return
  let padding = centered
  const rect = container.getBoundingClientRect()
  const sheet = settings.getBoundingClientRect()
  if (sheet.height && getComputedStyle(settings).position === 'fixed') {
    // Keep the lake between the upper controls and the portrait settings sheet.
    // Only screen padding changes. Shared camera links have no automatic fit.
    const nav = container.querySelector('.maplibregl-ctrl-top-right')!.getBoundingClientRect()
    const top = Math.max(panel.getBoundingClientRect().bottom, nav.bottom)
    padding = { ...centered, bottom: Math.max(0, rect.top + rect.bottom - top - sheet.top) }
  } else if (container.clientWidth === fit.width && container.clientHeight === fit.height) {
    const { left, right, top, bottom } = fit.padding
    const x = rect.left + (rect.width + left - right) / 2
    const y = rect.top + (rect.height + top - bottom) / 2
    const covered = [panel, settings].some(element => {
      const box = element.getBoundingClientRect()
      return x > box.left - 10 && x < box.right + 10 && y > box.top - 10 && y < box.bottom + 10
    })
    if (!covered) padding = fit.padding
  }
  if (padding === applied || (padding.bottom === applied.bottom && padding.top === applied.top &&
    padding.left === applied.left && padding.right === applied.right)) return
  positionTarget(padding)
  map.setPadding(padding)
}
// On portrait phones the settings sheet sits above the attribution, whose
// height depends on wrapping, language and whether the user has collapsed it.
const footer = container.querySelector<HTMLElement>('.maplibregl-ctrl-bottom-right')!
function reserveCredits() {
  const height = footer.offsetHeight + 'px'
  if (settings.style.getPropertyValue('--credits-height') !== height) {
    settings.style.setProperty('--credits-height', height)
  }
}
// Reserve the new space as soon as the native details element opens. Keep
// observing the wrapper as links rewrap or MapLibre collapses it on drag.
footer.addEventListener('toggle', reserveCredits, true)
new ResizeObserver(reserveCredits).observe(footer)
const controls = new ResizeObserver(keepTargetVisible)
controls.observe(panel)
controls.observe(settings)
map.on('resize', keepTargetVisible)

// Fit after all controls are mounted. A shared camera must never be re-fitted.
if (!camera) frameLake(defaultAngle)
map.on('move', () => readout.inspect(map))
let guiding = false
function saveView() {
  if (guiding) return
  const hash = viewHash({
    center: map.getCenter().toArray(), zoom: map.getZoom(),
    bearing: map.getBearing(), pitch: map.getPitch(),
  }, currentLake(), terrain.checked, layers(), { names: names.checked, relief: relief.value })
  if (location.hash !== hash) history.replaceState(history.state, '', hash)
}
map.on('moveend', () => {
  releaseElevation(map)
  needsRange = true
  saveView()
})
saveView()
map.on('resize', () => { needsRange = true })
// Wait until both camera and DEM settle. Recoloring itself fires another idle event.
map.on('idle', () => {
  readout.inspect(map)
  if (!needsRange) return
  needsRange = false
  landRange = ground.checked ? visibleRanges(map, readout.tiles, 'depth', false).land : null
  refreshTint()
})
map.on('error', event => warn(event.error))
relief.onchange = () => {
  refreshTint()
  saveView()
}
names.onchange = () => {
  pale.setVisible(names.checked)
  updateAttribution()
  saveView()
}
function applyTerrain(changed = 'terrain') {
  if (!styleReady) {
    map.once('style.load', () => applyTerrain(changed))
    return
  }
  const view = style()
  updateSources(map, view, changed)
  pale.updateTerrain(view, changed)
}
function applyLayers() {
  showLayers()
  updateAttribution()
  refreshProfile()
  warning.textContent = ''
  landRange = null
  needsRange = true
  currentUrl = tintUrl()
  applyTerrain('mode')
  readout.inspect(map)
  if (lakebed.checked) loadMetadata()
}
ground.onchange = lakebed.onchange = () => {
  applyLayers()
  saveView()
}
terrain.onchange = () => {
  needsRange = true
  warning.textContent = ''
  applyTerrain()
  map.easeTo({ pitch: terrain.checked ? 44 : 0, duration: 400 })
}

function moveToLake(angle: typeof defaultAngle, view?: typeof camera) {
  warning.textContent = ''
  readout.refit.hidden = true
  if (!view && compact.matches) showSettings(false)
  landRange = null
  needsRange = true
  frameLake(angle, view)
  saveView()
  readout.inspect(map)
}
const selectLake = () => moveToLake({ bearing: map.getBearing(), pitch: map.getPitch() })
lake.onchange = selectLake
readout.refit.onclick = () => {
  selectLake()
  map.getCanvas().focus({ preventScroll: true })
}
// Guide cameras and temporary layers must not overwrite the user's map link.
function beginStory() {
  map.stop()
  const previous = {
    center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(),
    pitch: map.getPitch(), padding: { ...centered, ...map.getPadding() },
  }
  const fitted = fit
  const hadLakebed = lakebed.checked
  const was3D = terrain.checked
  guiding = true
  fit = undefined
  lakebed.checked = terrain.checked = true
  if (!hadLakebed) applyLayers()
  else if (!was3D) applyTerrain()

  return (restore: boolean) => {
    if (restore) {
      lakebed.checked = hadLakebed
      terrain.checked = was3D
      if (!hadLakebed) applyLayers()
      else if (!was3D) applyTerrain()
      fit = fitted
      positionTarget(previous.padding)
      jumpCamera(map, previous)
      keepTargetVisible()
      readout.inspect(map)
    }
    guiding = false
    if (restore) saveView()
  }
}
const closeStory = mountStory(map, currentLake,
  (x: number, y: number, signal: AbortSignal) => protocol.profileTile('lake', x, y, signal), beginStory)

window.addEventListener('hashchange', event => {
  // Closing a profile can resize the map and save the old view over location.hash.
  const view = parseView(new URL(event.newURL).hash)
  if (!view) return
  closeStory(false)
  lake.value = String(sites.indexOf(view.lake))
  const terrainChanged = terrain.checked !== view.terrain
  const namesChanged = names.checked !== view.names
  const reliefChanged = relief.value !== view.relief
  terrain.checked = view.terrain
  names.checked = view.names
  relief.value = view.relief
  // Suspend first and resume last so a hidden overlay never requests tiles
  // for an intermediate combination of camera and terrain.
  if (namesChanged && !view.names) pale.setVisible(false)
  if (layers() !== view.layers) {
    setLayers(view.layers)
    applyLayers()
  } else {
    if (terrainChanged) applyTerrain()
    if (namesChanged) updateAttribution()
  }
  moveToLake(defaultAngle, view.camera)
  if (reliefChanged) refreshTint()
  if (namesChanged && view.names) pale.setVisible(true)
})
let requestedMetadata = false
async function loadMetadata() {
  if (requestedMetadata) return
  requestedMetadata = true
  try {
    const data = await archive.getMetadata() as Record<string, unknown> | null
    if (data?.encoding !== 'terrarium' || data.format !== 'webp' ||
      data.zoom !== LAKE_ZOOM || data.tileSize !== 512 || typeof data.tiles !== 'number') {
      throw Error('Unexpected PMTiles metadata')
    }
    document.querySelector('#count')!.textContent = '湖底 Z13 · ' + data.tiles + ' 枚'
  } catch (error) {
    requestedMetadata = false
    if (!lakebed.checked) return
    console.error(error)
    warning.textContent = '湖底データを読み込めません。接続を確認してください。'
  }
}
if (lakebed.checked) loadMetadata()
