// 拟音的“小语言”：一个短促的声音 = 若干层的叠加。
//   noise   一段经过滤波、带包络的噪声（摩擦、气流、泼溅的主体）
//   mode    一个衰减的正弦（物体自身的共鸣：木板、石头、鼓起的纸面）
//   grains  一把随机撒开的极短噪声粒（草叶、沙砾、纸的褶皱——“质感”的来源）
//   bubbles 一把音高上滑的衰减正弦（水里的气泡，每个气泡都是一个小共鸣腔）
// 脚步、落地、伞、水花、界面音都用这几种层拼出来，参数里写的就是物理直觉：
// 多硬（瞬态多短多亮）、多大（共鸣多低）、多松散（颗粒多少）。

import { Biquad, Svf, TAU, brown, clamp, pink, rr, white, type Rng } from './dsp'

export type Shape = 'perc' | 'hann' | 'swell'

export interface NoiseLayer {
  type: 'noise'
  at?: number
  dur: number
  color?: 'white' | 'pink' | 'brown'
  hp?: number
  lp?: number
  /** 固定带通：中心频率与 Q */
  bp?: number
  q?: number
  /** 扫频带通：从 sweep[0] 扫到 sweep[1]（Hz），Q 用 q */
  sweep?: [number, number]
  /** perc：attack 后按 t60 衰减；hann：整段一个鼓包（peak 指定峰的位置 0..1）；swell：慢起快收 */
  shape?: Shape
  attack?: number
  t60?: number
  peak?: number
  gain: number
}

export interface ModeLayer {
  type: 'mode'
  at?: number
  f: number
  t60: number
  gain: number
  attack?: number
  /** 起音时频率高出的比例（随后在 dropT 秒内落回 f）：绷紧的膜、落下的重物 */
  drop?: number
  dropT?: number
}

export interface GrainLayer {
  type: 'grains'
  at?: number
  dur: number
  count: number
  /** 颗粒中心频率的范围（对数均匀） */
  band: [number, number]
  q?: number
  /** 每粒时长范围（毫秒） */
  ms: [number, number]
  gain: number
  /** 颗粒在时间上的疏密：flat 均匀；decay 先密后疏；swell 先疏后密；hann 中间密 */
  density?: 'flat' | 'decay' | 'swell' | 'hann'
}

export interface BubbleLayer {
  type: 'bubbles'
  at?: number
  dur: number
  count: number
  band: [number, number]
  ms: [number, number]
  /** 音高上滑的比例 */
  rise?: number
  gain: number
  density?: 'flat' | 'decay' | 'swell' | 'hann'
}

export type Layer = NoiseLayer | ModeLayer | GrainLayer | BubbleLayer

function envAt(shape: Shape, t: number, dur: number, attack: number, t60: number, peak: number): number {
  if (t < 0 || t >= dur) return 0
  if (shape === 'perc') {
    if (t < attack) return 0.5 - 0.5 * Math.cos((Math.PI * t) / attack)
    return Math.pow(10, (-3 * (t - attack)) / t60)
  }
  const u = t / dur
  if (shape === 'hann') {
    // 把峰挪到 peak 处的升余弦鼓包
    const v = u < peak ? (0.5 * u) / peak : 0.5 + (0.5 * (u - peak)) / (1 - peak)
    return 0.5 - 0.5 * Math.cos(TAU * v)
  }
  // swell：按平方慢慢涨到 peak，再很快收掉
  if (u < peak) return (u / peak) * (u / peak)
  const d = (u - peak) / (1 - peak)
  return (1 - d) * (1 - d)
}

function pickTime(density: GrainLayer['density'], r: Rng): number {
  const u = r()
  switch (density) {
    case 'decay':
      return u * u
    case 'swell':
      return 1 - u * u
    case 'hann':
      return 0.5 + (r() - 0.5) * (0.4 + 0.6 * u)
    default:
      return u
  }
}

function logPick(r: Rng, lo: number, hi: number): number {
  return lo * Math.pow(hi / lo, r())
}

/** 把若干层渲染成一段单声道信号。total 缺省时取各层的最远结束点。 */
export function renderLayers(layers: Layer[], sr: number, r: Rng, total?: number): Float32Array {
  let end = total ?? 0
  if (total === undefined) {
    for (const l of layers) {
      const at = l.at ?? 0
      const d = l.type === 'mode' ? l.t60 * 1.1 : l.dur + (l.type === 'noise' ? 0 : 0.06)
      end = Math.max(end, at + d)
    }
    end += 0.01
  }
  const n = Math.max(8, Math.floor(end * sr))
  const out = new Float32Array(n)

  for (const l of layers) {
    const i0 = Math.floor((l.at ?? 0) * sr)
    if (l.type === 'noise') {
      const len = Math.min(n - i0, Math.floor(l.dur * sr))
      if (len <= 0) continue
      const src = l.color === 'pink' ? pink(len, r) : l.color === 'brown' ? brown(len, r) : white(len, r)
      if (l.color === 'pink') for (let i = 0; i < len; i++) src[i] *= 3
      if (l.color === 'brown') for (let i = 0; i < len; i++) src[i] *= 2.5
      if (l.hp) Biquad.hp(sr, l.hp, 0.7).run(src)
      if (l.lp) Biquad.lp(sr, l.lp, 0.7).run(src)
      if (l.bp) Biquad.bp(sr, l.bp, l.q ?? 1).run(src)
      let svf: Svf | null = null
      if (l.sweep) svf = new Svf()
      const shape = l.shape ?? 'perc'
      const attack = l.attack ?? 0.002
      const t60 = l.t60 ?? l.dur
      const peak = l.peak ?? 0.5
      const q = l.q ?? 1.2
      for (let i = 0; i < len; i++) {
        const t = i / sr
        let x = src[i]
        if (svf && l.sweep) {
          if ((i & 15) === 0) svf.set(sr, l.sweep[0] * Math.pow(l.sweep[1] / l.sweep[0], t / l.dur), q)
          svf.tick(x)
          x = svf.bp / q
        }
        out[i0 + i] += x * envAt(shape, t, l.dur, attack, t60, peak) * l.gain
      }
    } else if (l.type === 'mode') {
      const len = Math.min(n - i0, Math.ceil(l.t60 * 1.1 * sr))
      const attack = l.attack ?? 0.0015
      const drop = l.drop ?? 0
      const dropT = l.dropT ?? 0.03
      let phase = 0
      for (let i = 0; i < len; i++) {
        const t = i / sr
        const f = l.f * (1 + drop * Math.exp(-t / dropT))
        phase += (TAU * f) / sr
        const a = t < attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attack) : 1
        out[i0 + i] += Math.sin(phase) * a * Math.pow(10, (-3 * t) / l.t60) * l.gain
      }
    } else if (l.type === 'grains') {
      const bp = new Biquad()
      for (let k = 0; k < l.count; k++) {
        const at = i0 + Math.floor(clamp(pickTime(l.density, r), 0, 1) * l.dur * sr)
        const len = Math.floor((rr(r, l.ms[0], l.ms[1]) / 1000) * sr)
        const amp = (0.3 + 0.7 * r()) * l.gain
        bp.setBp(sr, logPick(r, l.band[0], l.band[1]), l.q ?? 2)
        bp.z1 = 0
        bp.z2 = 0
        for (let i = 0; i < len && at + i < n; i++) {
          const e = Math.sin((Math.PI * i) / len)
          out[at + i] += bp.tick(r() * 2 - 1) * e * e * amp * 2.5
        }
      }
    } else {
      const rise = l.rise ?? 0.25
      for (let k = 0; k < l.count; k++) {
        const at = i0 + Math.floor(clamp(pickTime(l.density, r), 0, 1) * l.dur * sr)
        const dur = rr(r, l.ms[0], l.ms[1]) / 1000
        const len = Math.floor(dur * sr)
        const f = logPick(r, l.band[0], l.band[1])
        const amp = (0.3 + 0.7 * r()) * l.gain
        let phase = 0
        for (let i = 0; i < len && at + i < n; i++) {
          const u = i / len
          phase += (TAU * f * (1 + rise * u)) / sr
          // 气泡：起得快（约 1 毫秒），指数衰减
          const a = Math.min(1, (i / sr) * 900) * Math.exp(-u * 5) * (1 - u)
          out[at + i] += Math.sin(phase) * a * amp
        }
      }
    }
  }
  return out
}
