// 拨弦的共用部分：扩展的 Karplus–Strong 弦环。古琴、琵琶都建在它上面。
//
// 弦 = 一条延迟线（长度 = 一个周期）+ 环内一阶低通（高频每绕一圈多损失一点，
// 所以高次泛音先消失——真弦正是如此）+ 一个略小于 1 的损耗系数（整体余音长度）。
// 延迟线用三阶拉格朗日插值读出，音高可以逐采样连续变化（滑音、揉弦）；
// 环路低通自身的相位延迟按当前频率补偿，否则高音会偏低。

import { TAU, clamp, onePoleCoef, type Rng } from './dsp'

/** 一阶低通 y += (1-p)(x-y) 在角频率 w 处的幅度 */
export function lpMag(pole: number, w: number): number {
  return (1 - pole) / Math.sqrt(1 - 2 * pole * Math.cos(w) + pole * pole)
}

/** 同一个滤波器在 w 处的相位延迟（采样数） */
export function lpDelay(pole: number, w: number): number {
  return Math.atan2(pole * Math.sin(w), 1 - pole * Math.cos(w)) / w
}

/**
 * 求环路低通的极点，使基频处余音为 t60lo、参考高频 fHi 处余音为 t60hi（秒）。
 * 极点越大高频掉得越快，单调，所以二分。
 */
export function solvePole(sr: number, f0: number, fHi: number, t60lo: number, t60hi: number): number {
  const w0 = (TAU * f0) / sr
  const w1 = (TAU * Math.min(fHi, sr * 0.4)) / sr
  // 每绕一圈，高频相对基频多损失的量（自然对数）
  const want = (-3 / f0) * (1 / t60hi - 1 / t60lo) * Math.LN10
  let lo = 0
  let hi = 0.995
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    const got = Math.log(lpMag(mid, w1) / lpMag(mid, w0))
    if (got > want) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** 环路损耗系数：让基频的余音正好是 t60（并保证直流处不发散） */
export function loopGain(sr: number, f0: number, pole: number, t60: number): number {
  const w0 = (TAU * f0) / sr
  return Math.min(0.99995, Math.pow(10, -3 / (f0 * t60)) / lpMag(pole, w0))
}

export interface PluckShape {
  /** 脉冲宽度（秒）：指肉宽而钝，指甲 / 义甲窄而尖 */
  width: number
  /** 摩擦噪声的时长（秒）与相对量 */
  noiseDur: number
  noise: number
  /** “力度低通”的截止频率：拨得越重越亮 */
  bright: number
  /** 低通的阶数：2 = 指肉（-12 dB/倍频程），1 = 指甲 */
  order: 1 | 2
  /** 拨弦点在弦长上的比例：第 1/beta 次泛音附近被削弱 */
  beta: number
}

/** 生成一次拨弦的激励信号（峰值约 1） */
export function makePluck(sr: number, f0: number, p: PluckShape, r: Rng): Float32Array {
  const pulseLen = Math.max(3, Math.floor(p.width * sr))
  const noiseLen = Math.floor(p.noiseDur * sr)
  const comb = Math.max(1, Math.round((clamp(p.beta, 0.03, 0.5) * sr) / f0))
  const n = Math.max(pulseLen, noiseLen) + comb + Math.ceil((6 * sr) / Math.max(200, p.bright)) + 8
  const exc = new Float32Array(n)
  for (let i = 0; i < pulseLen; i++) exc[i] += 0.5 - 0.5 * Math.cos((TAU * i) / pulseLen)
  for (let i = 0; i < noiseLen; i++) {
    const e = Math.sin((Math.PI * i) / noiseLen)
    exc[i] += (r() * 2 - 1) * e * e * p.noise
  }
  const a = onePoleCoef(sr, p.bright)
  let e1 = 0
  let e2 = 0
  for (let i = 0; i < n; i++) {
    e1 += a * (exc[i] - e1)
    e2 += a * (e1 - e2)
    exc[i] = p.order === 1 ? e1 : e2
  }
  for (let i = n - 1; i >= comb; i--) exc[i] -= exc[i - comb]
  // 尾部收到零，免得截断处留下台阶
  const tail = Math.min(n, 32)
  for (let i = 0; i < tail; i++) exc[n - 1 - i] *= i / tail
  let peak = 1e-9
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(exc[i]))
  for (let i = 0; i < n; i++) exc[i] /= peak
  return exc
}

export interface StringRun {
  sr: number
  /** 输出长度（采样） */
  n: number
  f0: number
  pole: number
  rho: number
  /**
   * 各次拨弦：at = 起点（采样），data = 激励，gain = 幅度。
   * touch：拨之前手指先碰到弦，把已有的振动压到原来的 touch 倍（轮指、同弦重拨）。
   */
  plucks: { at: number; data: Float32Array; gain: number; touch?: number }[]
  /** 相对 f0 的半音偏移轨迹（滑音、揉弦）。缺省 = 音高不变 */
  semi?: Float32Array
}

/** 跑弦环，返回弦在琴码处的输出 */
export function runString(o: StringRun): Float32Array {
  const { sr, n, f0, pole, rho } = o
  let fMin = f0
  if (o.semi) {
    let lo = 0
    for (let i = 0; i < o.semi.length; i += 16) if (o.semi[i] < lo) lo = o.semi[i]
    fMin = f0 * Math.pow(2, (lo - 0.7) / 12)
  }
  let size = 64
  while (size < sr / fMin + 16) size <<= 1
  const mask = size - 1
  const line = new Float64Array(size)
  const out = new Float32Array(n)

  // 把各次拨弦摊平成一条激励轨，以及一条“触弦阻尼”轨
  const exc = new Float32Array(n)
  let touchGain: Float32Array | null = null
  const period = sr / f0
  for (const p of o.plucks) {
    const len = Math.min(p.data.length, n - p.at)
    for (let i = 0; i < len; i++) exc[p.at + i] += p.data[i] * p.gain
    if (p.touch !== undefined && p.touch < 1 && p.at > 0) {
      touchGain ??= new Float32Array(n).fill(1)
      // 触弦持续约 4 毫秒；期间每绕一圈多乘一个系数，合计压到 touch 倍
      const len2 = Math.min(p.at, Math.max(8, Math.floor(0.004 * sr)))
      const per = Math.pow(Math.max(1e-3, p.touch), 1 / Math.max(1, len2 / period))
      for (let i = p.at - len2; i < p.at; i++) touchGain[i] = per
    }
  }

  const w0 = (TAU * f0) / sr
  let L = period - lpDelay(pole, w0)
  let lp = 0
  let wi = 0
  const semi = o.semi
  const k = 1 - pole
  for (let i = 0; i < n; i++) {
    if (semi) {
      const f = f0 * Math.pow(2, semi[i] / 12)
      L = sr / f - lpDelay(pole, (TAU * f) / sr)
    }
    const rp = wi - L
    const ip = Math.floor(rp)
    const fr = rp - ip
    const xm = line[(ip - 1) & mask]
    const x0 = line[ip & mask]
    const x1 = line[(ip + 1) & mask]
    const x2 = line[(ip + 2) & mask]
    const y =
      (-fr * (fr - 1) * (fr - 2) * xm) / 6 +
      ((fr + 1) * (fr - 1) * (fr - 2) * x0) / 2 -
      ((fr + 1) * fr * (fr - 2) * x1) / 2 +
      ((fr + 1) * fr * (fr - 1) * x2) / 6
    lp += k * (y - lp)
    let v = rho * lp
    if (touchGain) v *= touchGain[i]
    line[wi & mask] = v + exc[i]
    out[i] = v
    wi++
  }
  return out
}
