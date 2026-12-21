// 声音的“耳朵”：每改一次都从头听一遍太费事，所以用数字来量。
// 这里是 Node 端的分析工具：从页面取回采样、写 WAV、量电平 / 响度 / 频谱 / 包络 / 爆音 / 音准。

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** base64（Float32 小端字节）→ Float32Array */
export function decodeF32(b64) {
  const buf = Buffer.from(b64, 'base64')
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice()
}

/** 写 24 位 PCM 的 WAV。超出 ±1 的采样会被截断（分析用的是截断前的浮点数据）。 */
export function writeWav(path, channels, sr) {
  const nch = channels.length
  const n = channels[0].length
  const bytes = 3
  const data = Buffer.alloc(n * nch * bytes)
  let o = 0
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      let v = channels[c][i]
      if (!Number.isFinite(v)) v = 0
      v = Math.max(-1, Math.min(1, v))
      const q = Math.round(v * 8388607)
      data.writeIntLE(q, o, 3)
      o += 3
    }
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(nch, 22)
  head.writeUInt32LE(sr, 24)
  head.writeUInt32LE(sr * nch * bytes, 28)
  head.writeUInt16LE(nch * bytes, 32)
  head.writeUInt16LE(bytes * 8, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.concat([head, data]))
}

export const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity)
const pdb = (x) => (x > 0 ? 10 * Math.log10(x) : -Infinity)

function mono(channels) {
  if (channels.length === 1) return channels[0]
  const n = channels[0].length
  const out = new Float32Array(n)
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] / channels.length
  return out
}

// ───────────────────────────── FFT ─────────────────────────────

/** 原地基 2 FFT（re、im 为 Float64Array，长度为 2 的幂） */
export function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
        const ncr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = ncr
      }
    }
  }
}

/** Welch 平均功率谱。返回 { power: Float64Array(N/2), binHz } */
export function spectrum(x, sr, N = 4096) {
  const power = new Float64Array(N / 2)
  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  let frames = 0
  const hop = N / 2
  const len = Math.max(x.length, N)
  for (let s = 0; s + N <= len; s += hop) {
    for (let i = 0; i < N; i++) {
      re[i] = (s + i < x.length ? x[s + i] : 0) * win[i]
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k]
    frames++
  }
  for (let k = 0; k < N / 2; k++) power[k] /= Math.max(1, frames)
  return { power, binHz: sr / N }
}

export const BANDS = [
  ['sub', 0, 80],
  ['low', 80, 250],
  ['lowmid', 250, 800],
  ['mid', 800, 2500],
  ['high', 2500, 8000],
  ['air', 8000, 24000],
]

// ───────────────────────────── 响度（BS.1770 的简化实现） ─────────────────────────────

function biquad(x, b0, b1, b2, a1, a2) {
  const y = new Float64Array(x.length)
  let z1 = 0
  let z2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + z1
    z1 = b1 * x[i] - a1 * v + z2
    z2 = b2 * x[i] - a2 * v
    y[i] = v
  }
  return y
}

/** K 计权：高架（+4 dB @ 1.7 kHz 以上）+ 38 Hz 高通，系数按采样率现算 */
function kWeight(x, sr) {
  // 高架
  let f0 = 1681.974450955533
  const G = 3.999843853973347
  let Q = 0.7071752369554196
  let K = Math.tan((Math.PI * f0) / sr)
  const Vh = Math.pow(10, G / 20)
  const Vb = Math.pow(Vh, 0.4996667741545416)
  let a0 = 1 + K / Q + K * K
  const y = biquad(x, (Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0)
  // 高通
  f0 = 38.13547087602444
  Q = 0.5003270373238773
  K = Math.tan((Math.PI * f0) / sr)
  a0 = 1 + K / Q + K * K
  return biquad(y, 1 / a0, -2 / a0, 1 / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0)
}

/** 积分响度（LUFS）：400 ms 块、75% 重叠、绝对门限 -70、相对门限 -10 LU。短于 400 ms 的声音按整段算。 */
export function lufs(channels, sr) {
  const ws = channels.map((c) => kWeight(c, sr))
  const n = ws[0].length
  const block = Math.floor(0.4 * sr)
  const hop = Math.floor(0.1 * sr)
  const powers = []
  if (n < block) {
    let p = 0
    for (const w of ws) {
      let s = 0
      for (let i = 0; i < n; i++) s += w[i] * w[i]
      p += s / Math.max(1, n)
    }
    return -0.691 + pdb(p)
  }
  for (let s = 0; s + block <= n; s += hop) {
    let p = 0
    for (const w of ws) {
      let e = 0
      for (let i = s; i < s + block; i++) e += w[i] * w[i]
      p += e / block
    }
    powers.push(p)
  }
  const loud = (p) => -0.691 + pdb(p)
  let gated = powers.filter((p) => loud(p) > -70)
  if (!gated.length) return -Infinity
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length
  const rel = loud(mean(gated)) - 10
  gated = gated.filter((p) => loud(p) > rel)
  if (!gated.length) return -Infinity
  return loud(mean(gated))
}

/** 瞬时响度曲线（LUFS）：K 计权后每 hop 秒一个点，窗长 win 秒 */
export function momentary(channels, sr, win = 0.1, hop = 0.05) {
  const ws = channels.map((c) => kWeight(c, sr))
  const n = ws[0].length
  const w = Math.floor(win * sr)
  const h = Math.floor(hop * sr)
  const out = []
  for (let s = 0; s + w <= n; s += h) {
    let p = 0
    for (const x of ws) {
      let e = 0
      for (let i = s; i < s + w; i++) e += x[i] * x[i]
      p += e / w
    }
    out.push(-0.691 + pdb(p))
  }
  return out
}

/** 分位数（q = 0..1），忽略 -Infinity */
export function quantile(values, q) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y)
  if (!a.length) return -Infinity
  return a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))]
}

/**
 * 短音的响度：K 计权之后，最响的那 100 毫秒的均方根（dBFS）。
 * 人耳对短声音的响度大约就是在一百毫秒上积分；比峰值更接近“听起来多响”，
 * 又不像积分响度那样受尾巴长短的影响。与 src/audio/synth/dsp.ts 的 loud100 是同一个算法。
 */
export function loud100(channels, sr) {
  const ws = channels.map((c) => kWeight(c, sr))
  const n = ws[0].length
  const win = Math.floor(0.1 * sr)
  const hop = Math.floor(0.01 * sr)
  let best = 0
  for (let s = 0; s === 0 || s + win <= n; s += hop) {
    let e = 0
    for (const w of ws) for (let i = s; i < Math.min(n, s + win); i++) e += w[i] * w[i]
    e /= win * ws.length
    if (e > best) best = e
  }
  return pdb(best)
}

/**
 * 真峰值（dBTP，近似 ITU-R BS.1770-4 附录 2）：4 倍过采样（48 抽头的加窗 sinc 内插），取各声道绝对值的最大者。
 * 采样点之间的波形可能比采样点本身更高（数模转换、有损编码之后会显出来），所以峰值看它而不是采样峰值。
 * 只在采样峰值的 -6 dB 以内的地方内插（其余地方不可能超过），快。
 */
export function truePeak(channels, sr) {
  const OS = 4
  const HALF = 12
  // 各个分数位置的内插核
  const kern = []
  for (let p = 1; p < OS; p++) {
    const frac = p / OS
    const k = new Float64Array(2 * HALF)
    for (let j = -HALF + 1; j <= HALF; j++) {
      const x = j - frac
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (HALF + 0.5))
      k[j + HALF - 1] = sinc * w
    }
    kern.push(k)
  }
  let peak = 0
  for (const c of channels) for (const v of c) if (Math.abs(v) > peak) peak = Math.abs(v)
  const th = peak * 0.5
  let tp = peak
  for (const c of channels) {
    const n = c.length
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(c[i]) < th && Math.abs(c[i + 1]) < th) continue
      for (const k of kern) {
        let acc = 0
        for (let j = -HALF + 1; j <= HALF; j++) {
          const idx = i + j
          if (idx >= 0 && idx < n) acc += c[idx] * k[j + HALF - 1]
        }
        if (Math.abs(acc) > tp) tp = Math.abs(acc)
      }
    }
  }
  return db(tp)
}

// ───────────────────────────── 包络、爆音、音准 ─────────────────────────────

/** 每 hop 秒一个点的峰值包络 */
function envelope(x, sr, hopSec = 0.001) {
  const hop = Math.max(1, Math.floor(hopSec * sr))
  const out = new Float32Array(Math.ceil(x.length / hop))
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i])
    const k = (i / hop) | 0
    if (v > out[k]) out[k] = v
  }
  return out
}

/**
 * 爆音检测：找“孤立的跳变”。相邻采样之差远大于它前后各 2 毫秒内差分的典型值（两侧取大者），
 * 而且绝对值也够大，才算。有意设计的硬起音（后面跟着持续的能量）不会被算进来；
 * 缓冲首尾不归零、音符被硬切、参数跳变留下的台阶会被抓到。检测前在两头各补一段零。
 */
export function clicks(x, sr) {
  const pad = Math.floor(0.004 * sr)
  const y = new Float32Array(x.length + pad * 2)
  y.set(x, pad)
  const n = y.length
  const d = new Float32Array(n)
  for (let i = 1; i < n; i++) d[i] = y[i] - y[i - 1]
  const w = Math.floor(0.002 * sr)
  // 前缀和求局部均方
  const acc = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) acc[i + 1] = acc[i] + d[i] * d[i]
  const rms = (a, b) => Math.sqrt(Math.max(0, acc[Math.min(n, b)] - acc[Math.max(0, a)]) / Math.max(1, b - a))
  let worst = 0
  let count = 0
  let at = -1
  for (let i = 3; i < n - 3; i++) {
    const v = Math.abs(d[i])
    if (v < 0.012) continue
    const before = rms(i - 2 - w, i - 2)
    const after = rms(i + 3, i + 3 + w)
    const ref = Math.max(before, after, 1e-5)
    const ratio = v / ref
    if (ratio > 9) {
      count++
      if (ratio > worst) {
        worst = ratio
        at = (i - pad) / sr
      }
      i += w
    }
  }
  return { count, worst, at }
}

/** 基频估计（McLeod 归一化平方差函数）。seg = [起, 止] 秒。返回 Hz，估不出来返回 0。 */
export function pitch(x, sr, seg = [0.15, 0.5], fmin = 50, fmax = 2500) {
  const a = Math.floor(seg[0] * sr)
  const b = Math.min(x.length, Math.floor(seg[1] * sr))
  const n = b - a
  if (n < 512) return 0
  const maxLag = Math.min(n >> 1, Math.floor(sr / fmin))
  const minLag = Math.max(2, Math.floor(sr / fmax))
  const nsdf = new Float64Array(maxLag + 1)
  for (let lag = minLag - 1; lag <= maxLag; lag++) {
    let ac = 0
    let m = 0
    for (let i = a; i < b - lag; i++) {
      ac += x[i] * x[i + lag]
      m += x[i] * x[i] + x[i + lag] * x[i + lag]
    }
    nsdf[lag] = m > 0 ? (2 * ac) / m : 0
  }
  // 取第一个超过全局最大值 0.9 倍的峰
  let gmax = 0
  for (let lag = minLag; lag < maxLag; lag++) if (nsdf[lag] > gmax && nsdf[lag] > nsdf[lag - 1] && nsdf[lag] >= nsdf[lag + 1]) gmax = nsdf[lag]
  if (gmax < 0.3) return 0
  for (let lag = minLag; lag < maxLag; lag++) {
    if (nsdf[lag] > 0.9 * gmax && nsdf[lag] > nsdf[lag - 1] && nsdf[lag] >= nsdf[lag + 1]) {
      const y0 = nsdf[lag - 1]
      const y1 = nsdf[lag]
      const y2 = nsdf[lag + 1]
      const shift = (0.5 * (y0 - y2)) / (y0 - 2 * y1 + y2)
      return sr / (lag + shift)
    }
  }
  return 0
}

export const cents = (f, ref) => 1200 * Math.log2(f / ref)
export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12)

// ───────────────────────────── 汇总 ─────────────────────────────

/**
 * 一段声音的全部指标。
 * @param {Float32Array[]} channels
 */
export function analyze(channels, sr) {
  const n = channels[0].length
  let peak = 0
  let bad = 0
  let sum = 0
  let sq = 0
  for (const c of channels) {
    for (let i = 0; i < n; i++) {
      const v = c[i]
      if (!Number.isFinite(v)) {
        bad++
        continue
      }
      const a = Math.abs(v)
      if (a > peak) peak = a
      sum += v
      sq += v * v
    }
  }
  const total = n * channels.length
  const rms = Math.sqrt(sq / total)
  const m = mono(channels)

  // 频谱
  const { power, binHz } = spectrum(m, sr)
  let tot = 0
  let cen = 0
  const bands = {}
  for (const [name] of BANDS) bands[name] = 0
  for (let k = 1; k < power.length; k++) {
    const f = k * binHz
    tot += power[k]
    cen += power[k] * f
    for (const [name, lo, hi] of BANDS) if (f >= lo && f < hi) bands[name] += power[k]
  }
  for (const [name] of BANDS) bands[name] = +pdb(bands[name] / (tot || 1)).toFixed(1)

  // 起音的亮度：从声音开始的 60 毫秒单独算一次谱重心（长音的平均谱看不出“拨”那一下有多亮）
  let onset = 0
  while (onset < n && Math.abs(m[onset]) < peak * 0.02) onset++
  const head = m.subarray(onset, Math.min(n, onset + Math.floor(0.06 * sr)))
  const hs = spectrum(head, sr, 2048)
  let ht = 0
  let hc = 0
  for (let k = 1; k < hs.power.length; k++) {
    ht += hs.power[k]
    hc += hs.power[k] * k * hs.binHz
  }
  const attackCentroid = Math.round(hc / (ht || 1))

  // 包络：起音（10%→90%）、衰减（峰值到 -20 dB）、有效长度（-60 dB 以上）
  const env = envelope(m, sr)
  let pk = 0
  let pi = 0
  for (let i = 0; i < env.length; i++) if (env[i] > pk) (pk = env[i]), (pi = i)
  let t10 = 0
  let t90 = 0
  for (let i = 0; i <= pi; i++) {
    if (!t10 && env[i] >= 0.1 * pk) t10 = i
    if (!t90 && env[i] >= 0.9 * pk) {
      t90 = i
      break
    }
  }
  let t20 = env.length
  for (let i = env.length - 1; i >= pi; i--) {
    if (env[i] >= 0.1 * pk) {
      t20 = i + 1
      break
    }
  }
  let tEnd = 0
  for (let i = env.length - 1; i >= 0; i--) {
    if (env[i] >= 0.001 * pk) {
      tEnd = i + 1
      break
    }
  }

  // 立体声
  let balance = 0
  let corr = 1
  if (channels.length === 2) {
    let l = 0
    let r = 0
    let lr = 0
    for (let i = 0; i < n; i++) {
      l += channels[0][i] ** 2
      r += channels[1][i] ** 2
      lr += channels[0][i] * channels[1][i]
    }
    balance = pdb(l / (r || 1e-30))
    corr = lr / Math.sqrt(l * r || 1e-30)
  }

  let ck = { count: 0, worst: 0, at: -1 }
  for (const c of channels) {
    const k = clicks(c, sr)
    if (k.count > ck.count || k.worst > ck.worst) ck = k
  }

  return {
    dur: +(n / sr).toFixed(3),
    peakDb: +db(peak).toFixed(2),
    rmsDb: +db(rms).toFixed(2),
    lufs: +lufs(channels, sr).toFixed(2),
    loud: +loud100(channels, sr).toFixed(2),
    crestDb: +(db(peak) - db(rms)).toFixed(1),
    dc: +(sum / total).toExponential(2),
    centroid: Math.round(cen / (tot || 1)),
    attackCentroid,
    bands,
    attackMs: Math.max(0, t90 - t10),
    decayMs: Math.max(0, t20 - pi),
    lengthMs: tEnd,
    bad,
    clicks: ck.count,
    clickWorst: +ck.worst.toFixed(1),
    clickAt: +ck.at.toFixed(4),
    edge: +Math.max(...channels.map((c) => Math.max(Math.abs(c[0]), Math.abs(c[n - 1])))).toExponential(1),
    balanceDb: +balance.toFixed(2),
    corr: +corr.toFixed(2),
  }
}

/** 一段信号在各个时间窗里的均方根（dBFS），用来看响度随时间的走向 */
export function rmsCurve(channels, sr, winSec = 1) {
  const m = mono(channels)
  const w = Math.floor(winSec * sr)
  const out = []
  for (let s = 0; s + w <= m.length; s += w) {
    let e = 0
    for (let i = s; i < s + w; i++) e += m[i] * m[i]
    out.push(+db(Math.sqrt(e / w)).toFixed(1))
  }
  return out
}

/** 循环素材的接缝：把结尾和开头接起来，看接缝处有没有爆音、响度有没有塌 */
export function loopSeam(c, sr) {
  const w = Math.floor(0.05 * sr)
  const seam = new Float32Array(w * 2)
  seam.set(c.subarray(c.length - w), 0)
  seam.set(c.subarray(0, w), w)
  // 两头淡入淡出，只留接缝本身
  const f = Math.floor(0.01 * sr)
  for (let i = 0; i < f; i++) {
    seam[i] *= i / f
    seam[seam.length - 1 - i] *= i / f
  }
  return clicks(seam, sr)
}

/** 一行摘要 */
export function brief(name, a) {
  const b = a.bands
  return (
    `${name.padEnd(30)} ${String(a.dur.toFixed(2)).padStart(6)}s  pk ${a.peakDb.toFixed(1).padStart(6)}  rms ${a.rmsDb.toFixed(1).padStart(6)}  ` +
    `LU ${a.lufs.toFixed(1).padStart(6)}  cf ${a.crestDb.toFixed(1).padStart(5)}  cen ${String(a.centroid).padStart(5)}/${String(a.attackCentroid).padEnd(5)} ` +
    `atk ${String(a.attackMs).padStart(4)}  dec ${String(a.decayMs).padStart(5)}  ` +
    `[${b.sub.toFixed(0)} ${b.low.toFixed(0)} ${b.lowmid.toFixed(0)} ${b.mid.toFixed(0)} ${b.high.toFixed(0)} ${b.air.toFixed(0)}]` +
    (a.clicks ? `  CLICK×${a.clicks}(${a.clickWorst}@${a.clickAt})` : '') +
    (a.bad ? `  NaN×${a.bad}` : '')
  )
}
