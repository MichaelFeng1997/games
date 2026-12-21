// 古琴。
//
// 物理上在模仿什么：一根很长的丝弦（有效弦长一米多），在靠近岳山约 1/9 处用指肉或指甲拨动，
// 振动经岳山传到一块又长又厚、髹了大漆的木板上。丝弦内耗大——高次泛音不到一秒就没了，
// 基音却能留好几秒；面板厚，辐射弱，所以声音小、暗、带木头味。三种音色：
//   散音（open） 空弦，最饱满，余音最长；
//   按音（stop） 左手把弦按在木面上，余音短些、闷些，可以吟猱（揉弦）、绰注（滑入）、上下（拨后走手）；
//   泛音（harm） 左手虚点节点，只剩几个纯净的分音，像一粒光。
//
// 实现：散音、按音走 string.ts 的弦环；泛音直接用几个衰减正弦叠加（模态合成），最干净。
// 弦的输出再过一组并联带通模拟琴体共鸣，拨弦的冲击也直接敲一下琴体（起音那一声木头的“笃”）。

import { Biquad, TAU, addMode, clamp, fadeEdges, jit, lerp, makeRng, mtof, normalizePeak, onePoleCoef, rr } from './dsp'
import { loopGain, makePluck, runString, solvePole } from './string'

export interface GuqinSpec {
  kind: 'guqin'
  /** MIDI 音高（可带小数） */
  midi: number
  art: 'open' | 'stop' | 'harm'
  /** 力度 0..1：影响亮度（不影响归一后的峰值，响度由回放增益决定） */
  vel: number
  /** 指甲拨（剔、挑）：更亮更脆；默认指肉（勾、抹） */
  nail?: boolean
  /** 绰 / 注：起音从相对本音 grace 个半音处滑入（负 = 自下而上） */
  grace?: number
  /** 上 / 下：拨弦后不再拨，左手滑到另一个音。t = 距起音秒数，to = 目标 MIDI，dur = 滑动用时 */
  glides?: { t: number; to: number; dur: number }[]
  /** 吟猱深度（音分）。0 或缺省 = 不揉 */
  vib?: number
  /** 吟猱速度（Hz），缺省 5.2；猱更慢更宽 */
  vibRate?: number
  /** 时长上限（秒） */
  dur?: number
  seed: number
}

/** 正调定弦：一至七弦 C2 D2 F2 G2 A2 C3 D3 */
export const GUQIN_OPEN: readonly number[] = [36, 38, 41, 43, 45, 48, 50]

/** 琴体共鸣：中心频率、Q、增益。集中在 100–900 Hz 的木质中低频，高处很快收掉。 */
const BODY: [number, number, number][] = [
  [118, 9, 0.5],
  [236, 8, 0.46],
  [372, 7, 0.4],
  [548, 6, 0.3],
  [812, 5, 0.2],
  [1250, 4, 0.1],
]

function applyBody(x: Float32Array, sr: number, direct: number): Float32Array {
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] * direct
  const tmp = new Float32Array(x.length)
  for (const [f, q, g] of BODY) {
    tmp.set(x)
    Biquad.bp(sr, f, q).run(tmp)
    for (let i = 0; i < x.length; i++) out[i] += tmp[i] * g
  }
  Biquad.highShelf(sr, 3600, -7).run(out)
  Biquad.hp(sr, 48, 0.7).run(out)
  return out
}

function renderHarmonic(s: GuqinSpec, sr: number): Float32Array {
  const r = makeRng(s.seed)
  const f = mtof(s.midi)
  // 高处的泛音更短；整体比按音干净、悠长
  const reg = clamp(Math.pow(523 / f, 0.35), 0.55, 1.5)
  const dur = Math.min(s.dur ?? 6, 4.6 * reg + 0.4)
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const v = clamp(s.vel, 0, 1)
  const amps = [1, 0.3 * (0.4 + v), 0.11 * (0.3 + v), 0.035 * v]
  const t60 = [4.2, 2.3, 1.3, 0.8]
  for (let k = 0; k < 4; k++) {
    // 每个分音略微失谐成一对，带一点极慢的拍，像真弦那样“活”
    const det = 1 + (r() - 0.5) * 0.0006
    addMode(out, sr, 0, f * (k + 1), amps[k] * 0.6, t60[k] * reg, 0, 0.004)
    addMode(out, sr, 0, f * (k + 1) * det, amps[k] * 0.4, t60[k] * reg * 0.9, r() * 0.3, 0.004)
  }
  // 指甲离弦的一点点声音
  const tickLen = Math.floor(0.006 * sr)
  for (let i = 0; i < tickLen && i < n; i++) {
    const e = Math.sin((Math.PI * i) / tickLen)
    out[i] += (r() * 2 - 1) * e * e * 0.1 * (0.5 + v)
  }
  const body = applyBody(out, sr, 0.8)
  fadeEdges(body, sr, 0.0015, 0.12)
  return body
}

export function renderGuqin(s: GuqinSpec, sr: number): Float32Array[] {
  if (s.art === 'harm') return normalizePeak([renderHarmonic(s, sr)])

  const r = makeRng(s.seed)
  const vel = clamp(s.vel, 0, 1)
  const open = s.art === 'open'
  const f0 = mtof(s.midi)

  // 余音：空弦长，按音短；音越高越短。丝弦的高频本来就留不住。
  const reg = clamp((s.midi - 36) / 36, 0, 1)
  const t60lo = open ? lerp(9.5, 5.5, clamp((s.midi - 36) / 14, 0, 1)) : lerp(5.2, 2.0, reg)
  const t60hi = (open ? 1.5 : 0.85) * (0.8 + 0.5 * vel) * (s.nail ? 1.25 : 1)
  const pole = solvePole(sr, f0, Math.max(1800, f0 * 4), t60lo, t60hi)
  const rho = loopGain(sr, f0, pole, t60lo)

  const dur = Math.min(s.dur ?? 7, t60lo * 0.95 + 0.3, 7.5)
  const n = Math.floor(dur * sr)

  // ── 音高轨迹（相对本音的半音数）：绰注、上下、吟猱 ──
  const glides = (s.glides ?? []).slice().sort((a, b) => a.t - b.t)
  const grace = s.grace ?? 0
  const graceDur = grace !== 0 ? rr(r, 0.085, 0.13) : 0
  const vibDepth = (s.vib ?? 0) / 100
  const vibRate = s.vibRate ?? 5.2
  const dynamic = grace !== 0 || glides.length > 0 || vibDepth > 0
  let semi: Float32Array | undefined
  if (dynamic) {
    semi = new Float32Array(n)
    const vibPhase = r() * TAU
    for (let i = 0; i < n; i++) {
      const t = i / sr
      let v = 0
      if (grace !== 0 && t < graceDur) {
        const u = t / graceDur
        v = grace * (1 - u * u * (3 - 2 * u))
      }
      for (const g of glides) {
        if (t <= g.t) break
        const u = clamp((t - g.t) / g.dur, 0, 1)
        v = lerp(v, g.to - s.midi, u * u * (3 - 2 * u))
      }
      if (vibDepth > 0) {
        // 吟猱在音立稳之后才起，随后慢慢收住
        const on = clamp((t - 0.28) / 0.35, 0, 1) * Math.exp(-Math.max(0, t - 0.6) / 2.2)
        v += vibDepth * on * Math.sin(TAU * vibRate * t + vibPhase)
      }
      semi[i] = v
    }
  }

  // ── 拨弦：靠近岳山（约弦长 1/9 处），指肉钝、指甲尖；拨得重就亮 ──
  const exc = makePluck(
    sr,
    f0,
    {
      width: (s.nail ? 0.00032 : 0.00085) / (0.65 + 0.7 * vel),
      noiseDur: s.nail ? 0.003 : 0.005,
      noise: s.nail ? 0.3 : 0.16,
      // 拨得越重越亮；低音弦粗，同样的力道激起的高次泛音少一些
      bright: clamp((520 + 2500 * vel) * Math.pow(f0 / 220, 0.25) * (s.nail ? 1.8 : 1), 350, 9000),
      order: s.nail ? 1 : 2,
      beta: clamp(0.115 * jit(r, 0.18), 0.07, 0.2),
    },
    r,
  )
  const str = runString({ sr, n, f0, pole, rho, plucks: [{ at: 0, data: exc, gain: 1 }], semi })

  // ── 走手音：手指在弦上滑动的丝丝声，与滑动速度成正比，跟着弦的余音一起弱下去 ──
  if (semi) {
    const bp = Biquad.bp(sr, 2400 * jit(r, 0.15), 1.6)
    let env = 0
    const envA = onePoleCoef(sr, 30)
    const strDecay = Math.pow(10, -3 / (t60lo * 0.6 * sr))
    let level = 0.02 * (0.5 + vel)
    for (let i = 1; i < n; i++) {
      const rate = Math.min(1, (Math.abs(semi[i] - semi[i - 1]) * sr) / 24)
      env += envA * (rate - env)
      str[i] += bp.tick(r() * 2 - 1) * env * level
      level *= strDecay
    }
  }

  // ── 琴体 ──
  // 拨弦的冲击直接敲在琴体上：按音更明显（手指同时落在木面上）
  const knock = open ? 0.22 : 0.34
  for (let i = 0; i < exc.length && i < n; i++) str[i] += exc[i] * knock
  const out = applyBody(str, sr, 0.55)
  fadeEdges(out, sr, 0.001, Math.min(0.5, dur * 0.2))
  return normalizePeak([out])
}
