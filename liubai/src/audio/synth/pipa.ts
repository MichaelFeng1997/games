// 琵琶式的弹拨（只在朱砂的晕色里出现）。
//
// 与古琴相比：弦短而紧，义甲在很靠近琴码处弹，起音又尖又亮，余音两秒不到；
// 梨形的薄面板共鸣偏高（三四百赫兹往上），所以声音“脆”。
// 标志性的技法是轮指：五个手指依次弹同一根弦，每秒十来下——每一下都先碰停上一下的余振再弹。
// 一个缓冲 = 同一根弦上的一串弹拨（可以是一下，也可以是一整段由慢到快的轮指）。

import { Biquad, clamp, fadeEdges, jit, makeRng, mtof, normalizePeak } from './dsp'
import { loopGain, makePluck, runString, solvePole } from './string'

export interface PipaSpec {
  kind: 'pipa'
  midi: number
  /** 各次弹拨：t = 秒，vel = 力度 0..1 */
  plucks: { t: number; vel: number }[]
  /** 最后一次弹拨之后留多长的余音（秒），缺省 1.8 */
  ring?: number
  seed: number
}

const BODY: [number, number, number][] = [
  [330, 5, 0.42],
  [540, 5, 0.4],
  [980, 4, 0.34],
  [1900, 3.5, 0.26],
  [3100, 3, 0.16],
]

export function renderPipa(s: PipaSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const f0 = mtof(s.midi)
  const reg = clamp((s.midi - 48) / 36, 0, 1)
  const t60lo = 2.6 - 1.2 * reg
  const pole = solvePole(sr, f0, Math.max(3000, f0 * 5), t60lo, 0.42)
  const rho = loopGain(sr, f0, pole, t60lo)
  const last = s.plucks.reduce((m, p) => Math.max(m, p.t), 0)
  const ring = s.ring ?? 1.8
  const n = Math.floor((last + ring) * sr)

  const plucks = s.plucks.map((p, i) => {
    const vel = clamp(p.vel, 0.02, 1)
    return {
      at: Math.floor(p.t * sr),
      gain: 0.25 + 0.75 * vel,
      // 轮指时每一下之前手指先碰到弦
      touch: i === 0 ? undefined : 0.3,
      data: makePluck(
        sr,
        f0,
        {
          width: 0.00022 / (0.7 + 0.6 * vel),
          noiseDur: 0.0022,
          noise: 0.4,
          bright: clamp(f0 * (5 + 12 * vel), 1200, 11000),
          order: 1,
          beta: clamp(0.075 * jit(r, 0.25), 0.04, 0.14),
        },
        r,
      ),
    }
  })
  const str = runString({ sr, n, f0, pole, rho, plucks })

  // 义甲敲在弦和面板上的“嗒”
  for (const p of plucks) {
    const len = Math.min(p.data.length, n - p.at)
    for (let i = 0; i < len; i++) str[p.at + i] += p.data[i] * p.gain * 0.5
  }
  const out = new Float32Array(n)
  const tmp = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = str[i] * 0.5
  for (const [f, q, g] of BODY) {
    tmp.set(str)
    Biquad.bp(sr, f, q).run(tmp)
    for (let i = 0; i < n; i++) out[i] += tmp[i] * g
  }
  Biquad.hp(sr, 110, 0.7).run(out)
  Biquad.highShelf(sr, 6500, -5).run(out)
  fadeEdges(out, sr, 0.0008, Math.min(0.4, ring * 0.3))
  return normalizePeak([out])
}
