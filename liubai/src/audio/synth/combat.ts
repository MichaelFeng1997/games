// 打斗的声音：全是合成的，和别的拟音一样由几层（低频的“身体”、噪声、颗粒、气泡）叠成。
//
// 道理：这一卷画里的打斗是墨和纸的事。打中一只疵不是“砍到肉”，是一笔饱墨按在湿纸上——
// 先是笔肚子压下去的一记闷响（身体），再是墨溅开的湿声（质地）：两层各自取变体，合起来每一下都不一样。
// 伞（桐油纸、竹骨）的挡、扇，人的让、坠，墨猪的咕嘟和湿纸拍地，还有板（拍板）、堂鼓——都在这里。
// 磬（接、挡、扇、让、坠、点化的那一声音高）不在这里：用鸣石的同一套磬（bells.ts 的 renderQing），同一个 F 宫五声。

import { renderQing } from './bells'
import { clamp, makeRng, normalizePeak, fadeEdges, Biquad, type Rng } from './dsp'
import { renderLayers, type Layer } from './layers'

export interface CombatSpec {
  kind: 'combat'
  name: string
  v: number
  /** 强度 0..1（重击、气尽……） */
  p?: number
  /** name = 'qing'（接、挡、扇、让、坠、点化的磬）：音高（midi）与音色——就是鸣石的那一套磬，只是记在打斗的名下 */
  midi?: number
  voice?: 'stone' | 'ting'
}

type Recipe = (r: Rng, p: number, v: number) => Layer[]

/** 乘一个 1 ± amt 的随机量 */
const J = (r: Rng, amt: number): number => 1 + (r() * 2 - 1) * amt

// ───────────────────────────── 命中 ─────────────────────────────

/** 第一层：笔肚子压下去的闷响（重击更低、更长） */
// 变体之间差得太少（三个变体的重心 106/102/103 Hz），抖动放宽到 ±15%
const hitBody: Recipe = (r, p) => [
  { type: 'mode', f: (78 - 18 * p) * J(r, 0.15), t60: 0.13 + 0.12 * p, gain: 1, drop: 0.7 + 0.4 * p, dropT: 0.025 },
  { type: 'mode', f: (150 - 25 * p) * J(r, 0.15), t60: 0.07, gain: 0.45, drop: 0.3, dropT: 0.02 },
  { type: 'noise', color: 'pink', lp: 900 - 300 * p, shape: 'perc', attack: 0.002, t60: 0.08 + 0.06 * p, dur: 0.18 + 0.1 * p, gain: 0.7 },
]

/** 第二层：墨溅开的湿声——一口“啪”，往下滑的一抹，几颗墨点 */
// “啪”的带通 ±35%，滑下去的起止、墨点颗数每个变体各取（原来三个变体的重心差不到 3%）
const hitInk: Recipe = (r, p) => [
  { type: 'noise', bp: 1500 * J(r, 0.35), q: 0.9, shape: 'perc', attack: 0.001, t60: 0.035, dur: 0.06, gain: 1.1 },
  { type: 'noise', sweep: [2400 * J(r, 0.25), 520 * J(r, 0.3)], q: 0.8, shape: 'hann', peak: 0.12, dur: 0.24 + 0.12 * p, gain: 1.2 },
  { type: 'bubbles', at: 0.01, dur: 0.18 + 0.1 * p, count: 4 + Math.round(5 * p + 3 * r()), band: [500, 1600], ms: [6, 18], rise: 0.25, gain: 0.22, density: 'decay' },
  { type: 'grains', at: 0.02, dur: 0.3, count: 9 + Math.round(14 * p + 7 * r()), band: [900, 5000], ms: [2, 7], gain: 0.16, density: 'decay' },
]

/** 主角挨打：布衣上一记闷的，纸皱了一下——轻，不刺耳 */
const hitPlayer: Recipe = (r, p) => [
  { type: 'mode', f: 115 * J(r, 0.1), t60: 0.09 + 0.05 * p, gain: 1, drop: 0.5, dropT: 0.02 },
  { type: 'noise', bp: 820 * J(r, 0.15), q: 1.1, shape: 'perc', attack: 0.003, t60: 0.06, dur: 0.1, gain: 0.7 },
  { type: 'noise', at: 0.02, sweep: [1900, 3200 * J(r, 0.1)], q: 1.6, shape: 'hann', peak: 0.3, dur: 0.16, gain: 0.35 },
  { type: 'grains', at: 0.03, dur: 0.14, count: 8, band: [1500, 4500], ms: [2, 5], gain: 0.12, density: 'decay' },
]

// ───────────────────────────── 伞与身法 ─────────────────────────────

/** 挡：桐油纸面一记“嘭”（膜：音高下落），竹骨一阵细响；气尽（p=1）时纸面撕开一道、骨架哗啦 */
const guard: Recipe = (r, p) => {
  const L: Layer[] = [
    { type: 'mode', f: 230 * J(r, 0.08), t60: 0.09, gain: 1, drop: 0.45, dropT: 0.018 },
    { type: 'mode', f: 372 * J(r, 0.08), t60: 0.06, gain: 0.5, drop: 0.3, dropT: 0.015 },
    { type: 'noise', bp: 2400 * J(r, 0.15), q: 0.7, shape: 'perc', attack: 0.001, t60: 0.05, dur: 0.08, gain: 0.7 },
    { type: 'grains', at: 0.008, dur: 0.12, count: 9, band: [1800, 6000], ms: [1.5, 4], gain: 0.28, density: 'decay' },
  ]
  if (p > 0.5) {
    L.push({ type: 'noise', at: 0.03, sweep: [3400, 900], q: 0.9, shape: 'hann', peak: 0.2, dur: 0.32, gain: 1.2 })
    L.push({ type: 'grains', at: 0.05, dur: 0.4, count: 26, band: [700, 3500], ms: [2, 8], gain: 0.35, density: 'decay' })
    L.push({ type: 'mode', at: 0.06, f: 1650 * J(r, 0.1), t60: 0.03, gain: 0.3 })
  }
  return L
}

/** 接：两块硬木对上的一声“笃”，干、脆、短（后面的磬由 Sfx 另加） */
const parry: Recipe = (r) => [
  { type: 'mode', f: 880 * J(r, 0.05), t60: 0.05, gain: 1 },
  { type: 'mode', f: 1460 * J(r, 0.05), t60: 0.035, gain: 0.55 },
  { type: 'mode', f: 2390 * J(r, 0.06), t60: 0.02, gain: 0.3 },
  { type: 'noise', bp: 3000, q: 0.8, shape: 'perc', attack: 0.0005, t60: 0.012, dur: 0.02, gain: 0.6 },
]

/** 扇：伞面横扫过去——兜风的一口气，从低到高再落下，纸面微微颤 */
const shan: Recipe = (r, p) => [
  { type: 'noise', color: 'pink', sweep: [380, 1300 * J(r, 0.15)], q: 0.7, shape: 'hann', peak: 0.45, dur: 0.32 + 0.1 * p, gain: 2.0 },
  { type: 'noise', at: 0.12, color: 'pink', sweep: [1300, 600], q: 0.8, shape: 'hann', peak: 0.3, dur: 0.24, gain: 1.0 },
  { type: 'grains', at: 0.08, dur: 0.25, count: 10, band: [1500, 4000], ms: [3, 8], gain: 0.12, density: 'hann' },
]

/** 让：衣袖带起的一阵风，脚下一擦 */
const dodge: Recipe = (r, p) => [
  { type: 'noise', color: 'pink', sweep: [700, 2100 * J(r, 0.15)], q: 0.6, shape: 'hann', peak: 0.35, dur: 0.2 + 0.08 * p, gain: 1.6 },
  { type: 'noise', at: 0.09, bp: 1400, q: 1.2, shape: 'perc', attack: 0.004, t60: 0.05, dur: 0.08, gain: 0.35 },
]

/** 出招（笔）：一笔挥出去的风，轻的短而亮，重的长而沉 */
const swing: Recipe = (r, p) => [
  { type: 'noise', color: 'pink', sweep: [900 - 400 * p, (3000 - 1200 * p) * J(r, 0.12)], q: 0.75, shape: 'hann', peak: 0.55, dur: 0.13 + 0.17 * p, gain: 1.8 },
]

/** 坠：从高处连人带笔砸下来——很低的一记，墨四溅 */
const plunge: Recipe = (r, p) => [
  { type: 'mode', f: 46 * J(r, 0.06), t60: 0.3 + 0.15 * p, gain: 1, drop: 1.2, dropT: 0.05 },
  { type: 'mode', f: 92 * J(r, 0.08), t60: 0.16, gain: 0.5, drop: 0.6, dropT: 0.03 },
  { type: 'noise', color: 'pink', lp: 650, shape: 'hann', peak: 0.12, dur: 0.55, gain: 1.1 },
  { type: 'noise', sweep: [2000, 380], q: 0.7, shape: 'hann', peak: 0.1, dur: 0.6, gain: 1.3 },
  { type: 'bubbles', at: 0.04, dur: 0.4, count: 12, band: [300, 1200], ms: [8, 24], rise: 0.3, gain: 0.25, density: 'decay' },
  { type: 'grains', at: 0.03, dur: 0.6, count: 46, band: [600, 4500], ms: [3, 12], gain: 0.2, density: 'decay' },
]

// ───────────────────────────── 墨猪 ─────────────────────────────

/** 咕嘟：一大缸墨在翻（低的气泡一串串冒上来） */
const gurgle: Recipe = (r, p) => [
  { type: 'bubbles', dur: 0.9 + 0.5 * p, count: 18 + Math.round(10 * p), band: [70, 320], ms: [25, 70], rise: 0.45, gain: 1, density: 'hann' },
  { type: 'bubbles', at: 0.1, dur: 0.7, count: 10, band: [260, 700], ms: [10, 30], rise: 0.3, gain: 0.35, density: 'flat' },
  { type: 'noise', color: 'brown', lp: 260 * J(r, 0.1), shape: 'swell', dur: 1.0 + 0.4 * p, gain: 0.5 },
]

/** 湿纸拍地：一整张浸透了墨的纸啪地拍在地上 */
const slap: Recipe = (r, p) => [
  { type: 'noise', bp: 1150 * J(r, 0.15), q: 0.75, shape: 'perc', attack: 0.001, t60: 0.06 + 0.04 * p, dur: 0.12, gain: 1.3 },
  { type: 'mode', f: 135 * J(r, 0.1), t60: 0.12 + 0.08 * p, gain: 0.9, drop: 0.55, dropT: 0.02 },
  { type: 'noise', color: 'pink', lp: 1600, shape: 'perc', attack: 0.002, t60: 0.1, dur: 0.2, gain: 0.6 },
  { type: 'bubbles', at: 0.02, dur: 0.3, count: 8, band: [400, 1300], ms: [6, 16], rise: 0.2, gain: 0.25, density: 'decay' },
]

// ───────────────────────────── 板与堂鼓 ─────────────────────────────

/** 板（拍板）：几块硬木合拢，“嗒”——两片前后差几毫秒 */
const ban: Recipe = (r, p) => {
  const gap = 0.006 + 0.004 * r()
  const one = (at: number, g: number): Layer[] => [
    { type: 'mode', at, f: 1180 * J(r, 0.03), t60: 0.045, gain: g },
    { type: 'mode', at, f: 2270 * J(r, 0.04), t60: 0.03, gain: g * 0.5 },
    { type: 'mode', at, f: 3480 * J(r, 0.04), t60: 0.018, gain: g * 0.25 },
    { type: 'noise', at, bp: 2600, q: 0.9, shape: 'perc', attack: 0.0004, t60: 0.012, dur: 0.02, gain: g * 0.55 },
  ]
  return [...one(0, 1), ...one(gap, 0.55 + 0.3 * p)]
}

/** 堂鼓：鼓心（v 偶数）低而圆，鼓边（v 奇数）高而干 */
const tanggu: Recipe = (r, p, v) => {
  const edge = v % 2 === 1
  if (edge)
    return [
      { type: 'mode', f: 330 * J(r, 0.05), t60: 0.07, gain: 1, drop: 0.25, dropT: 0.01 },
      { type: 'mode', f: 540 * J(r, 0.05), t60: 0.05, gain: 0.5 },
      { type: 'noise', bp: 1900, q: 0.9, shape: 'perc', attack: 0.0006, t60: 0.02, dur: 0.035, gain: 0.7 },
    ]
  return [
    { type: 'mode', f: (128 + 20 * p) * J(r, 0.03), t60: 0.32, gain: 1, drop: 0.45, dropT: 0.03 },
    { type: 'mode', f: 205 * J(r, 0.04), t60: 0.2, gain: 0.45, drop: 0.3, dropT: 0.02 },
    { type: 'mode', f: 287 * J(r, 0.05), t60: 0.12, gain: 0.25 },
    { type: 'noise', color: 'pink', lp: 1400, shape: 'perc', attack: 0.001, t60: 0.05, dur: 0.08, gain: 0.5 },
  ]
}

const RECIPES: Record<string, Recipe> = {
  'hit.body': hitBody,
  'hit.ink': hitInk,
  'hit.player': hitPlayer,
  guard,
  parry,
  shan,
  dodge,
  swing,
  plunge,
  'mozhu.gurgle': gurgle,
  'mozhu.slap': slap,
  ban,
  tanggu,
}

export const COMBAT_NAMES: readonly string[] = Object.keys(RECIPES)

function hashName(name: string): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  return h >>> 0
}

export function renderCombat(s: CombatSpec, sr: number): Float32Array[] {
  if (s.name === 'qing') {
    const midi = s.midi ?? 65
    return renderQing({ kind: 'qing', midi, vel: 0.7, voice: s.voice ?? 'ting', seed: 1700 + midi }, sr)
  }
  const recipe = RECIPES[s.name]
  if (!recipe) return [new Float32Array(8)]
  const p = clamp(s.p ?? 0, 0, 1)
  const r = makeRng(hashName('combat.' + s.name) + s.v * 7919 + Math.round(p * 16) * 104729)
  const out = renderLayers(recipe(r, p, s.v), sr, r)
  Biquad.hp(sr, 35, 0.7).run(out)
  fadeEdges(out, sr, 0.0004, 0.015)
  return normalizePeak([out])
}
