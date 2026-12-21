// 鸟。
//
// 鸟的鸣管几乎是一个纯音振荡器：一声鸟叫 = 若干“音节”，每个音节是一条带音高轮廓的近似正弦，
// 外加一个光滑的响度包络。物种的区别在于音区、音节的长短、滑动的方向和节奏。
// 这里的几种都是按“这类鸟大致怎么叫”写的原创音型，没有采样，也不摹写任何一段具体录音：
//   warbler 柳莺一类：一串又高又快、一路往下掉的碎音
//   oriole  黄鹂一类：几个圆润的笛音，在音之间流畅地滑
//   cuckoo  布谷一类：两声，高—低，隔着一个小三度（特意落在本作的五声音阶上：徵→角）
//   tit     山雀一类：两三声极高极短的“唧”
//   dove    斑鸠一类：低低的三声“咕”，带着喉音的颤
//   owl     夜里远处的两声低鸣

import { Biquad, TAU, clamp, fadeEdges, jit, makeRng, normalizePeak, rr, type Rng } from './dsp'

export type BirdSpecies = 'warbler' | 'oriole' | 'cuckoo' | 'tit' | 'dove' | 'owl'

export interface BirdSpec {
  kind: 'bird'
  species: BirdSpecies
  v: number
}

interface Syllable {
  at: number
  dur: number
  /** 起止频率（Hz）与中途的弯曲（正 = 先冲高再回落） */
  f0: number
  f1: number
  bend?: number
  amp: number
  /** 包络峰的位置 0..1 */
  peak?: number
  /** 二次、三次泛音的量 */
  h2?: number
  h3?: number
  /** 幅度颤动：频率（Hz）与深度 */
  trem?: [number, number]
}

function synth(syls: Syllable[], sr: number): Float32Array {
  let end = 0
  for (const s of syls) end = Math.max(end, s.at + s.dur)
  const out = new Float32Array(Math.floor((end + 0.03) * sr))
  for (const s of syls) {
    const i0 = Math.floor(s.at * sr)
    const len = Math.floor(s.dur * sr)
    const peak = s.peak ?? 0.35
    let phase = 0
    for (let i = 0; i < len; i++) {
      const u = i / len
      // 对数插值的音高轨迹，bend 在中段加一个鼓包
      const f = s.f0 * Math.pow(s.f1 / s.f0, u) * (1 + (s.bend ?? 0) * Math.sin(Math.PI * u))
      phase += (TAU * f) / sr
      const v = u < peak ? (0.5 * u) / peak : 0.5 + (0.5 * (u - peak)) / (1 - peak)
      let e = 0.5 - 0.5 * Math.cos(TAU * v)
      if (s.trem) e *= 1 - s.trem[1] * (0.5 + 0.5 * Math.sin(TAU * s.trem[0] * (i / sr)))
      out[i0 + i] +=
        (Math.sin(phase) + (s.h2 ?? 0) * Math.sin(2 * phase) + (s.h3 ?? 0) * Math.sin(3 * phase)) * e * s.amp
    }
  }
  return out
}

function warbler(r: Rng): Syllable[] {
  const count = Math.round(rr(r, 7, 11))
  const top = rr(r, 5600, 6600)
  const bottom = rr(r, 3500, 4200)
  const syls: Syllable[] = []
  let t = 0
  for (let k = 0; k < count; k++) {
    const u = k / (count - 1)
    const f = top * Math.pow(bottom / top, u)
    const dur = rr(r, 0.045, 0.07)
    syls.push({ at: t, dur, f0: f * 1.08, f1: f * 0.9, amp: 0.4 + 0.6 * Math.sin(Math.PI * (0.15 + 0.8 * u)), peak: 0.3 })
    t += dur + rr(r, 0.022, 0.04) * (1 + 0.5 * u)
  }
  return syls
}

/** 五声音阶（F 宫）在鸟的音区里的几个音，黄鹂的笛音从这里取 */
const ORIOLE_TONES = [1396.9, 1568.0, 1760.0, 2093.0, 2349.3, 2793.8]

function oriole(r: Rng): Syllable[] {
  const count = Math.round(rr(r, 3, 4.4))
  const syls: Syllable[] = []
  let idx = Math.floor(rr(r, 1, 4))
  let t = 0
  for (let k = 0; k < count; k++) {
    let next = clamp(idx + (r() < 0.5 ? -1 : 1) * (r() < 0.7 ? 1 : 2), 0, ORIOLE_TONES.length - 1)
    if (next === idx) next = idx > 2 ? idx - 1 : idx + 1
    const dur = rr(r, 0.16, 0.3)
    syls.push({
      at: t,
      dur,
      f0: ORIOLE_TONES[idx] * jit(r, 0.01),
      f1: ORIOLE_TONES[next] * jit(r, 0.01),
      bend: rr(r, -0.02, 0.05),
      amp: rr(r, 0.7, 1),
      peak: 0.4,
      h2: 0.14,
      h3: 0.04,
    })
    idx = next
    t += dur + rr(r, 0.03, 0.09)
  }
  return syls
}

function cuckoo(r: Rng, v: number): Syllable[] {
  const hi = 523.25 * jit(r, 0.006)
  const lo = 440 * jit(r, 0.006)
  const one = (at: number): Syllable[] => [
    { at, dur: 0.21, f0: hi * 1.01, f1: hi * 0.985, amp: 1, peak: 0.3, h2: 0.2, h3: 0.06 },
    { at: at + 0.33, dur: 0.3, f0: lo * 1.005, f1: lo * 0.975, amp: 0.85, peak: 0.25, h2: 0.2, h3: 0.06 },
  ]
  return v % 2 === 1 ? [...one(0), ...one(rr(r, 1.1, 1.3))] : one(0)
}

function tit(r: Rng, v: number): Syllable[] {
  const count = Math.round(rr(r, 2, 4))
  const f = rr(r, 5400, 7000)
  const syls: Syllable[] = []
  let t = 0
  for (let k = 0; k < count; k++) {
    const dur = rr(r, 0.035, 0.055)
    syls.push({ at: t, dur, f0: f * 0.9, f1: f * 0.96, bend: 0.12, amp: rr(r, 0.7, 1), peak: 0.25 })
    t += dur + rr(r, 0.09, 0.14)
  }
  // 有时以一个低一些的长音收尾
  if (v % 3 === 2) syls.push({ at: t + 0.02, dur: 0.13, f0: f * 0.62, f1: f * 0.58, amp: 0.8, peak: 0.3, h2: 0.1 })
  return syls
}

function dove(r: Rng): Syllable[] {
  const f = rr(r, 465, 520)
  const tr: [number, number] = [rr(r, 26, 31), 0.28]
  return [
    { at: 0, dur: 0.19, f0: f * 0.97, f1: f, bend: 0.03, amp: 0.8, peak: 0.45, h2: 0.1, trem: tr },
    { at: 0.29, dur: 0.44, f0: f * 1.02, f1: f * 0.95, bend: 0.04, amp: 1, peak: 0.35, h2: 0.1, trem: tr },
    { at: 0.9, dur: 0.2, f0: f * 0.96, f1: f * 0.93, amp: 0.7, peak: 0.4, h2: 0.1, trem: tr },
  ]
}

function owl(r: Rng): Syllable[] {
  const f = rr(r, 330, 365)
  return [
    { at: 0, dur: 0.32, f0: f, f1: f * 0.97, bend: 0.02, amp: 0.9, peak: 0.4, h2: 0.08 },
    { at: 0.85, dur: 0.5, f0: f * 1.01, f1: f * 0.94, bend: 0.02, amp: 1, peak: 0.3, h2: 0.08 },
  ]
}

export function renderBird(s: BirdSpec, sr: number): Float32Array[] {
  const r = makeRng(s.species.length * 7717 + s.species.charCodeAt(0) * 131 + s.v * 9173)
  let syls: Syllable[]
  switch (s.species) {
    case 'warbler':
      syls = warbler(r)
      break
    case 'oriole':
      syls = oriole(r)
      break
    case 'cuckoo':
      syls = cuckoo(r, s.v)
      break
    case 'tit':
      syls = tit(r, s.v)
      break
    case 'dove':
      syls = dove(r)
      break
    default:
      syls = owl(r)
  }
  const out = synth(syls, sr)
  // 鸟在几十米外的树上：极高频被空气吃掉一点
  Biquad.lp(sr, 9000, 0.7).run(out)
  fadeEdges(out, sr, 0.002, 0.01)
  return normalizePeak([out])
}
