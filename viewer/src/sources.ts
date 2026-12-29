import { archiveUrl, generated, local } from './config.js'
import type { sites } from './lakes.js'

type Lake = (typeof sites)[number]

// The terrain and the GSI labels live in separate maps. Attribute the visible
// layers once, on the interactive map, even when the terrain is hidden.
export function mapCredits(ground: boolean, lakebed: boolean, pale: boolean) {
  const link = (url: string, label: string) =>
    `<a href="${url}" target="_blank" rel="noopener">${label}</a>`
  const credits = [link('https://maplibre.org/', 'MapLibre')]
  if (ground) credits.push(link('https://mapterhorn.com/attribution/', '© Mapterhorn'))
  const gsi = []
  if (lakebed) {
    gsi.push(link('https://maps.gsi.go.jp/development/ichiran.html#lakedepth', '湖水深タイル'))
    gsi.push(link('https://maps.gsi.go.jp/development/ichiran.html#lakedepth_standard', '基準水面標高タイル'))
  }
  if (pale) gsi.push(link('https://github.com/gsi-cyberjapan/optimal_bvmap', '最適化ベクトルタイル'))
  if (gsi.length) credits.push(`国土地理院（${gsi.join('・')}）`)
  return credits
}

export function mountSources(currentLake: () => Lake, ground: HTMLInputElement, lakebed: HTMLInputElement, names: HTMLInputElement) {
  const dialog = document.querySelector<HTMLDialogElement>('#sources')!
  const trigger = document.querySelector<HTMLButtonElement>('#sources-open')!
  const archive = dialog.querySelector<HTMLAnchorElement>('#archive')!
  const body = dialog.querySelector<HTMLElement>('#sources-body')!

  archive.href = archiveUrl
  archive.textContent = generated
    ? '生成した湖底 PMTiles'
    : local ? 'ローカルの湖底 PMTiles' : '全国版の湖底 PMTiles（R2 配信）'

  trigger.addEventListener('click', () => {
    const lake = currentLake()
    dialog.querySelector('#sources-lake')!.textContent = lake.name + '（' + lake.prefecture + '）'
    dialog.querySelector('#sources-year')!.textContent = lake.surveyYears + '年'
    dialog.querySelector('#sources-depth')!.textContent = lake.maxDepth + ' m'
    for (const [id, input] of Object.entries({ ground, lakebed, pale: names })) {
      dialog.querySelector('#sources-' + id)!.textContent = input.checked ? 'オン' : 'オフ'
    }
    trigger.focus({ preventScroll: true })
    dialog.showModal()
    body.scrollTop = 0
  })

  // The profile and the settings also handle Escape. Close only the top dialog.
  dialog.addEventListener('keydown', event => event.stopPropagation())
}
