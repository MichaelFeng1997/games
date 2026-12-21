// 逐采样的信号处理小件：随机数、噪声、滤波器、包络、归一化。
// 整个 synth/ 目录都是纯函数（只依赖采样率），所以同一份代码可以在主线程、Worker、
// OfflineAudioContext 的测试里跑，结果逐位相同。

export type Rng = () => number

export const TAU = Math.PI * 2

/** 确定性伪随机数（mulberry32）。每个声音的每个变体各有自己的种子。 */
export function makeRng(seed: number): Rng {
  let a = (seed | 0) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** [a, b) 上的均匀随机 */
export function rr(r: Rng, a: number, b: number): number {
  return a + (b - a) * r()
}

/** 以 1 为中心、相对幅度 ±amt 的随机倍率 */
export function jit(r: Rng, amt: number): number {
  return 1 + (r() * 2 - 1) * amt
}

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function smooth01(t: number): number {
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return t * t * (3 - 2 * t)
}

export function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

/** 每采样的衰减系数：经过 t60 秒衰减 60 dB */
export function decayCoef(t60: number, sr: number): number {
  return Math.pow(10, -3 / Math.max(1e-4, t60 * sr))
}

// ───────────────────────────── 噪声 ─────────────────────────────

export function white(n: number, r: Rng): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = r() * 2 - 1
  return out
}

/** 粉红噪声（Paul Kellet 的滤波近似，-3 dB/倍频程），输出大致落在 ±1 内 */
export function pink(n: number, r: Rng): Float32Array {
  const out = new Float32Array(n)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let b4 = 0
  let b5 = 0
  let b6 = 0
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1
    b0 = 0.99886 * b0 + w * 0.0555179
    b1 = 0.99332 * b1 + w * 0.0750759
    b2 = 0.969 * b2 + w * 0.153852
    b3 = 0.8665 * b3 + w * 0.3104856
    b4 = 0.55 * b4 + w * 0.5329522
    b5 = -0.7616 * b5 - w * 0.016898
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
    b6 = w * 0.115926
  }
  return out
}

/** 棕噪声（-6 dB/倍频程），带一点泄漏防止漂移 */
export function brown(n: number, r: Rng): Float32Array {
  const out = new Float32Array(n)
  let y = 0
  for (let i = 0; i < n; i++) {
    y = y * 0.997 + (r() * 2 - 1) * 0.06
    out[i] = y
  }
  return out
}

/**
 * 平滑的慢速随机曲线（值域约 ±1）：以 rateHz 的速度取随机目标，用三次样条连起来。
 * 用来做阵风、气息抖动、音高微漂这类“活”的慢变化。
 */
export function slowNoise(n: number, sr: number, rateHz: number, r: Rng): Float32Array {
  const out = new Float32Array(n)
  const step = Math.max(2, Math.floor(sr / rateHz))
  let p0 = r() * 2 - 1
  let p1 = r() * 2 - 1
  let p2 = r() * 2 - 1
  let p3 = r() * 2 - 1
  let k = 0
  for (let i = 0; i < n; i++) {
    if (k >= step) {
      k = 0
      p0 = p1
      p1 = p2
      p2 = p3
      p3 = r() * 2 - 1
    }
    const t = k / step
    // Catmull-Rom
    const a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3
    const b = p0 - 2.5 * p1 + 2 * p2 - 0.5 * p3
    const c = -0.5 * p0 + 0.5 * p2
    out[i] = ((a * t + b) * t + c) * t + p1
    k++
  }
  return out
}

// ───────────────────────────── 滤波器 ─────────────────────────────

/** 双二阶滤波器（RBJ 公式，转置直接 II 型）。系数固定时用它。 */
export class Biquad {
  b0 = 1
  b1 = 0
  b2 = 0
  a1 = 0
  a2 = 0
  z1 = 0
  z2 = 0

  static lp(sr: number, f: number, q = 0.7071): Biquad {
    return new Biquad().setLp(sr, f, q)
  }
  static hp(sr: number, f: number, q = 0.7071): Biquad {
    return new Biquad().setHp(sr, f, q)
  }
  static bp(sr: number, f: number, q = 1): Biquad {
    return new Biquad().setBp(sr, f, q)
  }
  static peak(sr: number, f: number, q: number, db: number): Biquad {
    return new Biquad().setPeak(sr, f, q, db)
  }
  static highShelf(sr: number, f: number, db: number): Biquad {
    return new Biquad().setHighShelf(sr, f, db)
  }
  static lowShelf(sr: number, f: number, db: number): Biquad {
    return new Biquad().setLowShelf(sr, f, db)
  }

  private norm(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): this {
    this.b0 = b0 / a0
    this.b1 = b1 / a0
    this.b2 = b2 / a0
    this.a1 = a1 / a0
    this.a2 = a2 / a0
    return this
  }

  setLp(sr: number, f: number, q = 0.7071): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const al = Math.sin(w) / (2 * q)
    return this.norm((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al)
  }

  setHp(sr: number, f: number, q = 0.7071): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const al = Math.sin(w) / (2 * q)
    return this.norm((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al)
  }

  /** 带通，峰值增益为 1（0 dB） */
  setBp(sr: number, f: number, q = 1): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const al = Math.sin(w) / (2 * q)
    return this.norm(al, 0, -al, 1 + al, -2 * c, 1 - al)
  }

  setPeak(sr: number, f: number, q: number, db: number): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const A = Math.pow(10, db / 40)
    const al = Math.sin(w) / (2 * q)
    return this.norm(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A)
  }

  setHighShelf(sr: number, f: number, db: number): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const A = Math.pow(10, db / 40)
    const al = (Math.sin(w) / 2) * Math.SQRT2
    const k = 2 * Math.sqrt(A) * al
    return this.norm(
      A * (A + 1 + (A - 1) * c + k),
      -2 * A * (A - 1 + (A + 1) * c),
      A * (A + 1 + (A - 1) * c - k),
      A + 1 - (A - 1) * c + k,
      2 * (A - 1 - (A + 1) * c),
      A + 1 - (A - 1) * c - k,
    )
  }

  setLowShelf(sr: number, f: number, db: number): this {
    const w = (TAU * clamp(f, 5, sr * 0.49)) / sr
    const c = Math.cos(w)
    const A = Math.pow(10, db / 40)
    const al = (Math.sin(w) / 2) * Math.SQRT2
    const k = 2 * Math.sqrt(A) * al
    return this.norm(
      A * (A + 1 - (A - 1) * c + k),
      2 * A * (A - 1 - (A + 1) * c),
      A * (A + 1 - (A - 1) * c - k),
      A + 1 + (A - 1) * c + k,
      -2 * (A - 1 + (A + 1) * c),
      A + 1 + (A - 1) * c - k,
    )
  }

  tick(x: number): number {
    const y = this.b0 * x + this.z1
    this.z1 = this.b1 * x - this.a1 * y + this.z2
    this.z2 = this.b2 * x - this.a2 * y
    return y
  }

  /** 原地处理一整段 */
  run(buf: Float32Array): Float32Array {
    const { b0, b1, b2, a1, a2 } = this
    let z1 = this.z1
    let z2 = this.z2
    for (let i = 0; i < buf.length; i++) {
      const x = buf[i]
      const y = b0 * x + z1
      z1 = b1 * x - a1 * y + z2
      z2 = b2 * x - a2 * y
      buf[i] = y
    }
    this.z1 = z1
    this.z2 = z2
    return buf
  }
}

/**
 * 状态变量滤波器（零延迟反馈 / TPT 结构）。截止频率可以逐采样改而不炸，
 * 用在需要扫频的地方（气息沿管身共鸣移动、水花由亮转暗）。
 */
export class Svf {
  private g = 0
  private k = 1
  private a1 = 0
  private a2 = 0
  private a3 = 0
  private s1 = 0
  private s2 = 0
  lp = 0
  bp = 0
  hp = 0

  set(sr: number, f: number, q: number): this {
    this.g = Math.tan((Math.PI * clamp(f, 5, sr * 0.45)) / sr)
    this.k = 1 / q
    this.a1 = 1 / (1 + this.g * (this.g + this.k))
    this.a2 = this.g * this.a1
    this.a3 = this.g * this.a2
    return this
  }

  tick(x: number): void {
    const v3 = x - this.s2
    const v1 = this.a1 * this.s1 + this.a2 * v3
    const v2 = this.s2 + this.a2 * this.s1 + this.a3 * v3
    this.s1 = 2 * v1 - this.s1
    this.s2 = 2 * v2 - this.s2
    this.lp = v2
    this.bp = v1
    this.hp = x - this.k * v1 - v2
  }
}

/** 一阶低通，系数按截止频率算 */
export function onePoleCoef(sr: number, f: number): number {
  return 1 - Math.exp((-TAU * f) / sr)
}

export function lowpass1(buf: Float32Array, sr: number, f: number): Float32Array {
  const a = onePoleCoef(sr, f)
  let y = 0
  for (let i = 0; i < buf.length; i++) {
    y += a * (buf[i] - y)
    buf[i] = y
  }
  return buf
}

export function highpass1(buf: Float32Array, sr: number, f: number): Float32Array {
  const a = onePoleCoef(sr, f)
  let y = 0
  for (let i = 0; i < buf.length; i++) {
    y += a * (buf[i] - y)
    buf[i] -= y
  }
  return buf
}

// ───────────────────────────── 模态（衰减正弦） ─────────────────────────────

/**
 * 往 out 里叠加一个指数衰减的正弦分音（模态合成的基本单元）。
 * 用二阶递推生成正弦，比逐采样调 Math.sin 快一个量级。
 * attack > 0 时起音用升余弦淡入（软槌）；否则从相位 0 起振，自然没有爆音。
 */
export function addMode(
  out: Float32Array,
  sr: number,
  start: number,
  freq: number,
  amp: number,
  t60: number,
  phase = 0,
  attack = 0,
): void {
  if (freq <= 0 || freq >= sr * 0.48 || amp === 0) return
  const i0 = Math.max(0, Math.floor(start * sr))
  const w = (TAU * freq) / sr
  const k = 2 * Math.cos(w)
  let y1 = Math.sin(phase - w)
  let y2 = Math.sin(phase - 2 * w)
  const d = decayCoef(t60, sr)
  let e = amp
  const atk = Math.floor(attack * sr)
  // 衰减到 -72 dB 就停
  const len = Math.min(out.length - i0, Math.ceil(t60 * sr * 1.2))
  for (let n = 0; n < len; n++) {
    const y = k * y1 - y2
    y2 = y1
    y1 = y
    let g = e
    if (n < atk) g *= 0.5 - 0.5 * Math.cos((Math.PI * n) / atk)
    out[i0 + n] += y * g
    e *= d
  }
}

// ───────────────────────────── 包络与整形 ─────────────────────────────

/** 两端淡入淡出（升余弦），保证缓冲首尾为零——不爆音的最后一道保险 */
export function fadeEdges(buf: Float32Array, sr: number, inSec: number, outSec: number): Float32Array {
  const n = buf.length
  const a = Math.min(n >> 1, Math.floor(inSec * sr))
  const b = Math.min(n >> 1, Math.floor(outSec * sr))
  for (let i = 0; i < a; i++) buf[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / a)
  for (let i = 0; i < b; i++) buf[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / b)
  if (n > 0) {
    buf[0] = 0
    buf[n - 1] = 0
  }
  return buf
}

export function peakOf(chs: Float32Array[]): number {
  let p = 0
  for (const c of chs) {
    for (let i = 0; i < c.length; i++) {
      const v = c[i] < 0 ? -c[i] : c[i]
      if (v > p) p = v
    }
  }
  return p
}

export function rmsOf(chs: Float32Array[]): number {
  let s = 0
  let n = 0
  for (const c of chs) {
    for (let i = 0; i < c.length; i++) s += c[i] * c[i]
    n += c.length
  }
  return n ? Math.sqrt(s / n) : 0
}

export function scale(chs: Float32Array[], g: number): Float32Array[] {
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g
  return chs
}

/** 把峰值归一到 target（线性）。一次性的短音都用它：回放增益因此就是“峰值电平”。 */
export function normalizePeak(chs: Float32Array[], target = 1): Float32Array[] {
  const p = peakOf(chs)
  if (p > 1e-9) scale(chs, target / p)
  return chs
}

/**
 * 把均方根归一到 target（线性），并保证峰值不超过 ceiling。持续的声音（循环底噪、长音）用它：
 * 回放增益因此就是“相对参考响度的偏移”。
 */
export function normalizeRms(chs: Float32Array[], target: number, ceiling = 0.98): Float32Array[] {
  const r = rmsOf(chs)
  if (r > 1e-9) scale(chs, target / r)
  const p = peakOf(chs)
  if (p > ceiling) scale(chs, ceiling / p)
  return chs
}

/**
 * 短音的响度：K 计权（高频 +4 dB 的搁架 + 38 Hz 高通，即 BS.1770 的近似）之后，
 * 最响的那 100 毫秒的均方根（线性）。人耳对短声音的响度大约就是在一百毫秒上积分——
 * 同样的峰值，一声“沙”比一声“嗒”响得多，所以拟音不能按峰值配平，要按这个量。
 * tools/audio-lib.mjs 里有同一个算法，用来核对。
 */
export function loud100(chs: Float32Array[], sr: number): number {
  const n = chs[0].length
  const win = Math.floor(0.1 * sr)
  const hop = Math.max(1, Math.floor(0.01 * sr))
  // 各声道 K 计权后的能量，按 hop 分块累加
  const blocks = new Float64Array(Math.ceil(n / hop) + 1)
  for (const c of chs) {
    const shelf = Biquad.highShelf(sr, 1682, 4)
    const hp = Biquad.hp(sr, 38, 0.5)
    for (let i = 0; i < n; i++) {
      const v = hp.tick(shelf.tick(c[i]))
      blocks[(i / hop) | 0] += v * v
    }
  }
  const per = Math.round(win / hop)
  let best = 0
  let run = 0
  for (let b = 0; b < blocks.length; b++) {
    run += blocks[b]
    if (b >= per) run -= blocks[b - per]
    if (run > best) best = run
  }
  return Math.sqrt(best / (win * chs.length))
}

/**
 * 把响度（见 loud100）归一到 target（线性），同时峰值不超过 ceiling。
 * 拟音、鸟叫这类一次性的噪声都用它：回放增益因此就是“相对参考响度的偏移”，
 * 而峰值不会超过那个增益——配平按响度，余量按峰值，两头都有数。
 */
export function normalizeLoud(chs: Float32Array[], sr: number, target: number, ceiling = 0.99): Float32Array[] {
  const l = loud100(chs, sr)
  if (l > 1e-9) scale(chs, target / l)
  const p = peakOf(chs)
  if (p > ceiling) scale(chs, ceiling / p)
  return chs
}

/**
 * 循环素材的归一：均方根到 target，并把偶尔冒出来的尖峰柔和地压住（超过 knee 的部分按 tanh 收向 ceiling）。
 * 由稀疏的小事件组成的素材（雨点、水泡）峰值因数很大，只按均方根归一会顶到满刻度；
 * 压掉的只是最响的那几滴的尖，听感上无损。
 */
export function normalizeLoop(chs: Float32Array[], target = 0.1, knee = 0.4, ceiling = 0.8): Float32Array[] {
  for (let pass = 0; pass < 4; pass++) {
    const r = rmsOf(chs)
    if (r > 1e-9) scale(chs, target / r)
    if (peakOf(chs) <= knee) return chs
    const span = ceiling - knee
    for (const c of chs) {
      for (let i = 0; i < c.length; i++) {
        const v = c[i]
        const a = v < 0 ? -v : v
        if (a > knee) {
          const y = knee + span * Math.tanh((a - knee) / span)
          c[i] = v < 0 ? -y : y
        }
      }
    }
  }
  // 最后再对一次均方根（压过尖峰之后它略低了）；此时峰值离满刻度还远
  const r = rmsOf(chs)
  if (r > 1e-9) scale(chs, target / r)
  const p = peakOf(chs)
  if (p > 0.95) scale(chs, 0.95 / p)
  return chs
}

/** 去直流：20 Hz 一阶高通 */
export function removeDc(buf: Float32Array, sr: number): Float32Array {
  return highpass1(buf, sr, 20)
}

/** 把 src 叠加到 dst 的 offset（采样）处 */
export function mixInto(dst: Float32Array, src: Float32Array, offset: number, gain = 1): void {
  const o = Math.max(0, Math.floor(offset))
  const n = Math.min(src.length, dst.length - o)
  for (let i = 0; i < n; i++) dst[o + i] += src[i] * gain
}

/**
 * 把一段素材做成无缝循环：把结尾 xfade 秒与开头交叉叠化（等功率），返回缩短了 xfade 的缓冲。
 * 噪声类素材相位不相关，所以用等功率曲线，接缝处响度不会塌。
 */
export function makeLoop(buf: Float32Array, sr: number, xfade: number): Float32Array {
  const x = Math.min(buf.length >> 1, Math.floor(xfade * sr))
  const n = buf.length - x
  const out = new Float32Array(n)
  out.set(buf.subarray(0, n))
  for (let i = 0; i < x; i++) {
    const t = i / x
    const a = Math.sin((t * Math.PI) / 2)
    const b = Math.cos((t * Math.PI) / 2)
    out[i] = buf[i] * a + buf[n + i] * b
  }
  return out
}

/** 柔和饱和：小信号线性，大信号渐近 ±1 */
export function softClip(buf: Float32Array, drive = 1): Float32Array {
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i] * drive) / Math.tanh(drive)
  return buf
}

/** 升余弦窗（0→1→0）在 t∈[0,1] 的值 */
export function hann(t: number): number {
  return t <= 0 || t >= 1 ? 0 : 0.5 - 0.5 * Math.cos(TAU * t)
}

/**
 * 打击类包络：attack 秒内升到 1（升余弦），之后按 t60 指数衰减。
 * t 为距起音的秒数。
 */
export function percEnv(t: number, attack: number, t60: number): number {
  if (t < 0) return 0
  if (t < attack) return 0.5 - 0.5 * Math.cos((Math.PI * t) / attack)
  return Math.pow(10, (-3 * (t - attack)) / t60)
}
