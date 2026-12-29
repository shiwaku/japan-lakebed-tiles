import { scales, elevationGradient } from './colors.js'
import { lakeRange } from './ranges.js'
import type { sites } from './lakes.js'

function ticks(ramp: HTMLElement, [min, max]: number[]) {
  const decimals = max - min < 0.4 ? 3 : 2
  const count = Math.max(Math.abs(max), Math.abs(min)) >= 1000 && max - min < 100 ? 2 : 4
  ramp.nextElementSibling!.replaceChildren(...Array.from({ length: count + 1 }, (_, i) => {
    const tick = document.createElement('span')
    tick.textContent = String(Number((min + (max - min) * i / count).toFixed(decimals)))
    if (i === count) tick.style.right = '0'
    else tick.style.left = i * 100 / count + '%'
    return tick
  }))
}

const ground = document.querySelector<HTMLElement>('#ground-ramp')!
const water = document.querySelector<HTMLElement>('#lake-ramp')!
ground.style.background = elevationGradient(true)
water.style.background = 'linear-gradient(90deg,' + scales.depth.map(s => s[1]).join(',') + ')'

export function legend(lake: (typeof sites)[number], range: number[] | null) {
  const land = range ?? [0, 3776]
  const depth = lakeRange(lake, 'depth')
  ticks(ground, land)
  ticks(water, depth)
  document.querySelector('#land-source')!.textContent = range ? ' · 画面内' : ' · 全国'
  document.querySelector('#water-source')!.textContent = ' · ' + lake.name
  return [...land, ...depth]
}
