// 船上的几种声音：篙、船帮拍水、船板吱呀、伞面兜风，还有鱼在水面上亲一下。
// 写法同 foley.ts：每个声音是几层（layers.ts），注释说它在模仿什么。

import { Biquad, fadeEdges, jit, makeRng, mtof, normalizePeak, type Rng } from './dsp'
import { renderLayers, type Layer } from './layers'

export interface BoatFxSpec {
  kind: 'boatfx'
  name: 'pole' | 'lap' | 'creak' | 'flap' | 'kiss'
  /** 变体序号 */
  v: number
}

type Recipe = (r: Rng, v: number) => Layer[]
const J = jit

const pole: Recipe = (r) => [
  // 竹篙磕在船帮上：空心的竹子，一声短而亮的“笃”，带一个高一点的泛音
  { type: 'mode', f: 330 * J(r, 0.08), t60: 0.09, gain: 0.8 },
  { type: 'mode', f: 910 * J(r, 0.08), t60: 0.04, gain: 0.35 },
  { type: 'noise', color: 'pink', bp: 2400, q: 1.2, shape: 'perc', attack: 0.001, t60: 0.02, dur: 0.04, gain: 0.5 },
  // 紧跟着篙插进水里：一声闷闷的“噗”，几个气泡
  { type: 'noise', at: 0.05, sweep: [1600 * J(r, 0.15), 500], q: 0.9, shape: 'perc', attack: 0.01, t60: 0.18, dur: 0.3, gain: 1.4 },
  { type: 'mode', at: 0.05, f: 150 * J(r, 0.1), t60: 0.07, gain: 0.3, drop: 0.5, dropT: 0.02 },
  { type: 'bubbles', at: 0.08, dur: 0.3, count: 7, band: [600, 1800], ms: [15, 40], gain: 0.25, density: 'decay' },
]

const lap: Recipe = (r) => [
  // 船帮拍水：船身一起一落，水在船底下“啪嗒”一下，又软又低
  { type: 'noise', color: 'brown', lp: 700 * J(r, 0.15), shape: 'hann', peak: 0.3, dur: 0.32 * J(r, 0.15), gain: 1.4 },
  { type: 'noise', at: 0.04, sweep: [900, 2200 * J(r, 0.15)], q: 0.7, shape: 'hann', peak: 0.35, dur: 0.22, gain: 0.5 },
  { type: 'bubbles', at: 0.06, dur: 0.3, count: 5, band: [400, 1100], ms: [20, 50], gain: 0.18, density: 'decay' },
]

const creak: Recipe = (r) => [
  // 船板、篙架吱呀一声：木头和木头一卡一滑，一串很密的小“咔”，共鸣在木板的几个低音上
  { type: 'grains', dur: 0.36 * J(r, 0.2), count: 34, band: [260, 820], q: 6, ms: [3, 7], gain: 0.6, density: 'hann' },
  { type: 'mode', at: 0.05, f: 210 * J(r, 0.1), t60: 0.22, gain: 0.25 },
  { type: 'mode', at: 0.05, f: 470 * J(r, 0.1), t60: 0.12, gain: 0.12 },
]

const flap: Recipe = (r) => [
  // 油纸伞面兜住一阵风：绷紧的纸“嘭”地一鼓，纸边哗啦啦抖几下
  { type: 'mode', f: 170 * J(r, 0.1), t60: 0.08, gain: 0.7, drop: 0.6, dropT: 0.015 },
  { type: 'noise', color: 'pink', bp: 1300 * J(r, 0.15), q: 0.8, shape: 'perc', attack: 0.004, t60: 0.1, dur: 0.15, gain: 1.0 },
  { type: 'grains', at: 0.05, dur: 0.3, count: 26, band: [1800, 6500], ms: [2, 6], gain: 0.3, density: 'decay' },
]

// 鱼亲一下水面：一声很轻的“啵”，音高落在五声音阶上（宫商角徵羽）
const KISS_MIDI = [79, 81, 84, 86, 88]
const kiss: Recipe = (r, v) => [
  { type: 'mode', f: mtof(KISS_MIDI[v % KISS_MIDI.length]) * J(r, 0.01), t60: 0.07, gain: 0.8, drop: -0.25, dropT: 0.03 },
  { type: 'noise', color: 'pink', lp: 3000, shape: 'perc', attack: 0.002, t60: 0.02, dur: 0.03, gain: 0.25 },
  { type: 'bubbles', at: 0.01, dur: 0.08, count: 2, band: [1500, 2600], ms: [12, 25], rise: 0.4, gain: 0.2 },
]

const RECIPES: Record<BoatFxSpec['name'], Recipe> = { pole, lap, creak, flap, kiss }

export function renderBoatFx(s: BoatFxSpec, sr: number): Float32Array[] {
  const recipe = RECIPES[s.name]
  if (!recipe) return [new Float32Array(8)]
  const r = makeRng(9001 + s.name.length * 977 + s.name.charCodeAt(0) * 131 + s.v * 7919)
  const out = renderLayers(recipe(r, s.v), sr, r)
  Biquad.hp(sr, 45, 0.7).run(out)
  fadeEdges(out, sr, 0.0004, 0.015)
  return normalizePeak([out])
}
