// 晕色的底：颜色漫过整个世界的那十几秒里，垫在前景乐器下面的一片持续的和声。
//
// 五种颜料对应五声，依的是五行旧说——
//   赭石 = 土 = 宫（F）   泥金 = 金 = 商（G）   石绿 = 木 = 角（A）
//   朱砂 = 火 = 徵（C）   石青 = 水 = 羽（D）
// 每种颜色有自己的和弦（只用五声里的音）和自己的质地：
//   石绿  气——一组极窄的噪声带，像风吹过一排竹管（四度叠置，空而不定）
//   赭石  弦——暗而厚的泛音列，像琴箱里的共鸣（大三和弦，暖）
//   石青  金石——带拍的非整数分音，玻璃一样冷（小三和弦）
//   朱砂  亮——泛音丰富，越涨越亮（根音、五度、九度：开阔，向上）
//   泥金  以上全部：F–C–G–D–A 五度相叠，正是三分损益生出五声的次序。全曲唯一的一次合奏。
//
// 响度的走向照着画面：颜色先在脚下慢慢洇开，再越来越快地铺满群山（见 game/pigments.ts 的缓动），
// 所以这里也是慢起、越涨越快，铺满的那一刻到顶。之后不是一下收掉，而是像颜色在绢上慢慢干透：
// 高处的分音先暗下去，根音留得最久，八九秒才散尽（余韵）。声部一个一个进来，越往后越亮。

import { Biquad, TAU, clamp, fadeEdges, makeRng, mtof, peakOf, rr, scale, smooth01, type Rng } from './dsp'

export interface PadSpec {
  kind: 'pad'
  /** 颜料序号：0 石绿 1 赭石 2 石青 3 朱砂 4 泥金 */
  pigment: number
  seed: number
}

/** 从底开始到颜色铺满的秒数（底在“研色”快结束时开始，所以比 16 秒短一点） */
export const PAD_RISE = 14.2
/** 整个缓冲的长度：上涨 14.2 秒 + 余韵约 9.8 秒 */
export const PAD_DUR = 24

type Timbre = 'air' | 'string' | 'bell' | 'bright'

interface PadVoice {
  midi: number
  timbre: Timbre
  gain: number
  /** 在上涨过程的哪个位置（0..1）开始进入 */
  enter: number
}

const PADS: PadVoice[][] = [
  // 石绿 · 角：A3 D4 A4 C5
  [
    { midi: 57, timbre: 'air', gain: 1, enter: 0 },
    { midi: 62, timbre: 'air', gain: 0.8, enter: 0.25 },
    { midi: 69, timbre: 'air', gain: 0.8, enter: 0.45 },
    { midi: 72, timbre: 'air', gain: 0.5, enter: 0.65 },
    { midi: 57, timbre: 'string', gain: 0.25, enter: 0.3 },
  ],
  // 赭石 · 宫：F2 C3 F3 A3 C4
  [
    { midi: 41, timbre: 'string', gain: 1, enter: 0 },
    { midi: 48, timbre: 'string', gain: 0.8, enter: 0.2 },
    { midi: 53, timbre: 'string', gain: 0.7, enter: 0.4 },
    { midi: 57, timbre: 'string', gain: 0.5, enter: 0.6 },
    { midi: 60, timbre: 'string', gain: 0.4, enter: 0.75 },
  ],
  // 石青 · 羽：D3 A3 D4 F4 A4
  [
    { midi: 50, timbre: 'bell', gain: 1, enter: 0 },
    { midi: 57, timbre: 'bell', gain: 0.8, enter: 0.2 },
    { midi: 62, timbre: 'bell', gain: 0.8, enter: 0.4 },
    { midi: 65, timbre: 'bell', gain: 0.6, enter: 0.6 },
    { midi: 69, timbre: 'bell', gain: 0.5, enter: 0.75 },
  ],
  // 朱砂 · 徵：C3 G3 C4 D4 G4
  [
    { midi: 48, timbre: 'bright', gain: 1, enter: 0 },
    { midi: 55, timbre: 'bright', gain: 0.8, enter: 0.2 },
    { midi: 60, timbre: 'bright', gain: 0.7, enter: 0.4 },
    { midi: 62, timbre: 'bright', gain: 0.55, enter: 0.6 },
    { midi: 67, timbre: 'bright', gain: 0.5, enter: 0.75 },
  ],
  // 泥金 · 五度相叠：F2 C3 G3 D4 A4，各用本色的质地；商（G）是金，居中，最后再叠一层高处的金石
  [
    { midi: 41, timbre: 'string', gain: 1, enter: 0 },
    { midi: 48, timbre: 'bright', gain: 0.75, enter: 0.15 },
    { midi: 55, timbre: 'bell', gain: 0.9, enter: 0.3 },
    { midi: 62, timbre: 'bell', gain: 0.7, enter: 0.45 },
    { midi: 69, timbre: 'air', gain: 0.9, enter: 0.6 },
    { midi: 67, timbre: 'bell', gain: 0.45, enter: 0.78 },
    { midi: 79, timbre: 'air', gain: 0.4, enter: 0.85 },
  ],
]

/** 整体响度曲线：t 秒处的 0..1 */
function swell(t: number): number {
  if (t < PAD_RISE) {
    const u = t / PAD_RISE
    // 与画面同形：先慢后快
    return u * u * (0.35 + 0.65 * u)
  }
  const d = t - PAD_RISE
  // 铺满之后停留片刻，再慢慢散：T60 九秒（高次分音按 swell 的幂次衰得更快，所以是先暗、后弱）
  return d < 0.6 ? 1 : Math.pow(10, (-3 * (d - 0.6)) / 9)
}

const BLOCK = 64

/**
 * 往左右声道各加一个持续的正弦分音。幅度每 64 个采样算一次再线性插值（省掉逐采样的包络计算）；
 * 左右略微失谐（不到一个音分），于是声像会极慢地游移。
 */
function addPartial(
  L: Float32Array,
  R: Float32Array,
  sr: number,
  freq: number,
  amp: (t: number) => number,
  r: Rng,
  beat = 0.35,
): void {
  if (freq > sr * 0.4) return
  const n = L.length
  const det = beat / 2 / freq
  const chans: [Float32Array, number][] = [
    [L, freq * (1 - det)],
    [R, freq * (1 + det)],
  ]
  // 每个分音自己的慢起伏，让和声“呼吸”
  const lfoRate = rr(r, 0.07, 0.23)
  const lfoPhase = r() * TAU
  const lfoDepth = rr(r, 0.15, 0.35)
  for (const [out, f] of chans) {
    const w = (TAU * f) / sr
    const k = 2 * Math.cos(w)
    const ph = r() * TAU
    let y1 = Math.sin(ph - w)
    let y2 = Math.sin(ph - 2 * w)
    let a0 = 0
    for (let b = 0; b < n; b += BLOCK) {
      const t = (b + BLOCK) / sr
      const a1 = amp(t) * (1 - lfoDepth * (0.5 + 0.5 * Math.sin(TAU * lfoRate * t + lfoPhase)))
      const end = Math.min(n, b + BLOCK)
      const step = (a1 - a0) / BLOCK
      let a = a0
      for (let i = b; i < end; i++) {
        const y = k * y1 - y2
        y2 = y1
        y1 = y
        out[i] += y * a
        a += step
      }
      a0 = a1
    }
  }
}

/** 一条极窄的噪声带（气声）：左右用各自独立的噪声 */
function addAir(L: Float32Array, R: Float32Array, sr: number, freq: number, amp: (t: number) => number, r: Rng): void {
  const n = L.length
  for (const out of [L, R]) {
    const bp = Biquad.bp(sr, freq, 38)
    const bp2 = Biquad.bp(sr, freq * 2, 30)
    let a0 = 0
    for (let b = 0; b < n; b += BLOCK) {
      const a1 = amp((b + BLOCK) / sr)
      const end = Math.min(n, b + BLOCK)
      const step = (a1 - a0) / BLOCK
      let a = a0
      for (let i = b; i < end; i++) {
        const w = r() * 2 - 1
        out[i] += (bp.tick(w) + 0.3 * bp2.tick(w)) * a * 9
        a += step
      }
      a0 = a1
    }
  }
}

export function renderPad(s: PadSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed + s.pigment * 977)
  const n = Math.floor(PAD_DUR * sr)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  const voices = PADS[clamp(Math.floor(s.pigment), 0, 4)]

  for (const v of voices) {
    const f = mtof(v.midi)
    // 这个声部的响度：整体曲线 × 自己的进入
    const env = (t: number) => {
      const u = t / PAD_RISE
      return swell(t) * smooth01((u - v.enter) / 0.22) * v.gain
    }
    // 第 k 个分音晚一些亮起来
    const part = (k: number, a: number) => (t: number) => {
      const e = env(t)
      return a * e * Math.pow(Math.max(1e-4, swell(t)), 0.35 * (k - 1))
    }
    switch (v.timbre) {
      case 'air':
        addAir(L, R, sr, f, env, r)
        addPartial(L, R, sr, f, part(1, 0.12), r)
        break
      case 'string':
        for (let k = 1; k <= 6; k++) addPartial(L, R, sr, f * k, part(k, 0.5 / Math.pow(k, 1.25)), r)
        break
      case 'bell': {
        const ratios = [1, 2.03, 3.01, 4.12]
        const amps = [0.5, 0.22, 0.12, 0.05]
        // 金石：每个分音左右的拍更明显
        for (let k = 0; k < ratios.length; k++) addPartial(L, R, sr, f * ratios[k], part(k + 1, amps[k]), r, rr(r, 0.6, 1.6))
        break
      }
      case 'bright':
        for (let k = 1; k <= 9; k++) addPartial(L, R, sr, f * k, part(k, 0.42 / Math.pow(k, 0.95)), r, 0.5)
        break
    }
  }

  // 湿边：颜色洇进绢丝的一层极细的“沙”，跟着涨、跟着散
  for (const out of [L, R]) {
    const hp = Biquad.hp(sr, 4200, 0.7)
    const lp = Biquad.lp(sr, 9500, 0.7)
    for (let i = 0; i < n; i++) out[i] += lp.tick(hp.tick(r() * 2 - 1)) * 0.012 * swell(i / sr)
  }

  for (const out of [L, R]) {
    Biquad.hp(sr, 55, 0.7).run(out)
    Biquad.highShelf(sr, 5000, -4).run(out)
    fadeEdges(out, sr, 0.05, 0.6)
  }
  // 重合的分音（比如 F2 的三次谐波与 C3 的二次谐波）在左右声道里的相位关系是随机定死的，
  // 可能让一边整体偏响一两分贝：把两边的能量拉平（声像的游移不受影响）
  {
    const eL = Math.sqrt(L.reduce((s, v) => s + v * v, 0))
    const eR = Math.sqrt(R.reduce((s, v) => s + v * v, 0))
    if (eL > 1e-9 && eR > 1e-9) {
      const mid = Math.sqrt(eL * eR)
      scale([L], mid / eL)
      scale([R], mid / eR)
    }
  }
  // 以铺满前后那一秒半的均方根为准，归一到 -20 dBFS
  const a = Math.floor((PAD_RISE - 0.8) * sr)
  const b = Math.floor((PAD_RISE + 0.7) * sr)
  let e = 0
  for (let i = a; i < b; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2
  const rms = Math.sqrt(e / (b - a))
  if (rms > 1e-9) scale([L, R], 0.1 / rms)
  const p = peakOf([L, R])
  if (p > 0.9) scale([L, R], 0.9 / p)
  return [L, R]
}
