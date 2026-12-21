// 循环素材：环境声的“床”。每一段都做成首尾无缝，回放时再用滤波器和增益塑形。
//
// 两种做法保证无缝：
//   · 连续的噪声：把结尾与开头等功率交叉叠化（makeLoop）；
//   · 由一个个小事件组成的（水波、雨点、虫鸣）：事件越过结尾就绕回开头接着写（wrapMix），
//     或者让节奏正好整除循环长度。

import {
  Biquad,
  TAU,
  clamp,
  jit,
  makeLoop,
  makeRng,
  normalizeLoop,
  normalizePeak,
  normalizeRms,
  pink,
  rr,
  white,
  type Rng,
} from './dsp'
import { renderLayers } from './layers'

export type LoopName =
  | 'noise' // 通用的立体声粉红噪声：风、瀑布、雨丝都从它滤出来
  | 'lap' // 湖水拍岸
  | 'stream' // 溪流
  | 'rain.drops' // 雨点打在叶子和地上
  | 'rain.water' // 雨点落在水面
  | 'pine' // 松涛
  | 'slide' // 沿陡坡滑落的刮擦
  | 'flutter' // 伞面抖动
  | 'cricket' // 蟋蟀（三个个体）
  | 'frog' // 蛙（两个个体）
  | 'lfo' // 控制信号：平滑的慢速随机（阵风）

export interface LoopSpec {
  kind: 'loop'
  name: LoopName
  v?: number
  /** 以这个采样率渲染并建缓冲（控制信号用很低的采样率省内存） */
  rate?: number
}

/** 把 src 叠加进 dst，越过结尾的部分绕回开头 */
function wrapMix(dst: Float32Array, src: Float32Array, at: number, gain: number): void {
  const n = dst.length
  let j = ((Math.floor(at) % n) + n) % n
  for (let i = 0; i < src.length; i++) {
    dst[j] += src[i] * gain
    if (++j >= n) j = 0
  }
}

/** 周期性的慢起伏（值域 0..1）：几个整数圈数的正弦相加，所以首尾天然相接 */
function periodicEnv(n: number, cycles: number[], r: Rng): Float32Array {
  const out = new Float32Array(n)
  let norm = 0
  for (const c of cycles) {
    const ph = r() * TAU
    const a = 1 / Math.sqrt(c)
    norm += a
    for (let i = 0; i < n; i++) out[i] += a * Math.sin((TAU * c * i) / n + ph)
  }
  for (let i = 0; i < n; i++) out[i] = clamp(0.5 + (0.5 * out[i]) / (norm * 0.75), 0, 1)
  return out
}

function noiseLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 9
  const x = 1.0
  const mk = () => makeLoop(pink(Math.floor((dur + x) * sr), r), sr, x)
  return normalizeRms([mk(), mk()], 0.1)
}

/**
 * 湖水拍岸。一道小浪爬上滩：水声由暗到亮（浪头变薄、碎开），到顶时冒几个小泡，再退回去。
 * 两三秒一道，大小、间隔都不齐；湖是静的，所以浪很小、起得很慢。
 */
function lapLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 17
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  let t = 0.3
  while (t < dur - 0.2) {
    const size = rr(r, 0.4, 1)
    const len = rr(r, 1.3, 2.2)
    const top = rr(r, 1700, 2600)
    const lap = renderLayers(
      [
        { type: 'noise', color: 'pink', sweep: [520, top], q: 0.7, shape: 'hann', peak: 0.55, dur: len * 0.6, gain: 2.2 },
        { type: 'noise', at: len * 0.42, color: 'pink', sweep: [top * 0.8, 420], q: 0.6, shape: 'hann', peak: 0.3, dur: len * 0.58, gain: 1.2 },
        { type: 'bubbles', at: len * 0.3, dur: len * 0.3, count: Math.round(rr(r, 2, 6)), band: [500, 1500], ms: [18, 50], gain: 0.16, density: 'hann' },
      ],
      sr,
      r,
    )
    wrapMix(out, lap, t * sr, size)
    t += len * rr(r, 0.9, 1.7) + rr(r, 0.3, 1.2)
  }
  // 浪与浪之间湖水也不是死寂的：一层很低、很暗的水声垫在底下，随浪的节奏微微起伏
  const under = pink(n + sr, r)
  Biquad.lp(sr, 650, 0.6).run(under)
  const bed = makeLoop(under, sr, 1)
  const swell = periodicEnv(n, [4, 9, 13], r)
  for (let i = 0; i < n; i++) out[i] += bed[i] * 0.6 * (0.45 + 0.55 * swell[i])
  Biquad.hp(sr, 180, 0.7).run(out)
  return normalizeLoop([out], 0.1)
}

/**
 * 溪流。流水声几乎全是气泡：水卷进空气，每个气泡是一个小共鸣腔，“咕”地响一下，
 * 大泡低、小泡高。每秒几十个、大小随机的气泡叠起来就是潺潺声；底下垫一层很轻的水沫的嘶声。
 */
function streamLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 9
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const count = Math.floor(dur * 58)
  for (let k = 0; k < count; k++) {
    const f = 620 * Math.pow(3900 / 620, r())
    const len = Math.floor((rr(r, 0.008, 0.03) * sr * 900) / f + 0.004 * sr)
    const amp = Math.pow(r(), 2.2) * 0.9 + 0.08
    const rise = rr(r, 0.15, 0.45)
    let j = Math.floor(r() * n)
    let phase = 0
    for (let i = 0; i < len; i++) {
      const u = i / len
      phase += (TAU * f * (1 + rise * u)) / sr
      out[j] += Math.sin(phase) * Math.min(1, (i / sr) * 1200) * Math.exp(-u * 5) * (1 - u) * amp
      if (++j >= n) j = 0
    }
  }
  const hiss = makeLoop(white(n + sr, r), sr, 1)
  Biquad.bp(sr, 2600, 0.5).run(hiss)
  const env = periodicEnv(n, [3, 7, 11], r)
  for (let i = 0; i < n; i++) out[i] += hiss[i] * 0.05 * (0.6 + 0.4 * env[i])
  Biquad.hp(sr, 300, 0.7).run(out)
  return normalizeLoop([out], 0.1)
}

/** 雨点打在叶子、石头、土上：每一滴是一声极短的“嗒”，远的轻近的重，左右散开 */
function rainDropsLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 7
  const n = Math.floor(dur * sr)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  const bp = new Biquad()
  const count = Math.floor(dur * 60)
  for (let k = 0; k < count; k++) {
    const len = Math.floor(rr(r, 0.002, 0.007) * sr)
    const amp = Math.pow(r(), 3) * 0.9 + 0.06
    const pan = r()
    const gl = Math.cos((pan * Math.PI) / 2)
    const gr = Math.sin((pan * Math.PI) / 2)
    bp.setBp(sr, 1800 * Math.pow(7000 / 1800, r()), rr(r, 1, 2.5))
    bp.z1 = 0
    bp.z2 = 0
    let j = Math.floor(r() * n)
    for (let i = 0; i < len; i++) {
      const e = Math.sin((Math.PI * i) / len)
      const x = bp.tick(r() * 2 - 1) * e * amp
      L[j] += x * gl
      R[j] += x * gr
      if (++j >= n) j = 0
    }
  }
  return normalizeLoop([L, R], 0.1)
}

/** 雨点落在水面：每一滴卷进一个小气泡，“叮”，音高上滑 */
function rainWaterLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 6
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const count = Math.floor(dur * 24)
  for (let k = 0; k < count; k++) {
    const f = 1200 * Math.pow(3300 / 1200, r())
    const len = Math.floor(rr(r, 0.014, 0.034) * sr)
    const amp = Math.pow(r(), 2.5) * 0.9 + 0.08
    let j = Math.floor(r() * n)
    let phase = 0
    for (let i = 0; i < len; i++) {
      const u = i / len
      phase += (TAU * f * (1 + 0.35 * u)) / sr
      out[j] += Math.sin(phase) * Math.min(1, (i / sr) * 1500) * Math.exp(-u * 5) * (1 - u) * amp
      if (++j >= n) j = 0
    }
  }
  return normalizeLoop([out], 0.1)
}

/**
 * 松涛。风穿过成千上万根松针：每根针都很细，所以声音比阔叶林高（两三千赫兹以上的一片“嘘”），
 * 没有叶子互相拍打的碎响；风一阵一阵地来，整片林子像海浪一样起伏，周期五六秒。
 */
function pineLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 13
  const n = Math.floor(dur * sr)
  const mk = () => {
    const x = makeLoop(pink(n + sr, r), sr, 1)
    Biquad.bp(sr, 3300 * jit(r, 0.08), 0.5).run(x)
    Biquad.hp(sr, 900, 0.7).run(x)
    return x
  }
  const L = mk()
  const R = mk()
  const common = periodicEnv(n, [2, 3, 5], r)
  const dl = periodicEnv(n, [4, 7], r)
  const dr = periodicEnv(n, [4, 9], r)
  for (let i = 0; i < n; i++) {
    const c = common[i]
    L[i] *= 0.3 + 0.7 * c * c * (0.75 + 0.25 * dl[i])
    R[i] *= 0.3 + 0.7 * c * c * (0.75 + 0.25 * dr[i])
  }
  return normalizeRms([L, R], 0.1)
}

/** 沿陡坡滑落：鞋底和手压着碎石往下蹭——带颗粒起伏的中频刮擦，底下是石头的低频隆隆 */
function slideLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 2.6
  const n = Math.floor(dur * sr)
  const x = makeLoop(white(n + Math.floor(0.4 * sr), r), sr, 0.4)
  const lo = Float32Array.from(x)
  Biquad.bp(sr, 1500, 0.7).run(x)
  Biquad.bp(sr, 210, 0.9).run(lo)
  const env = periodicEnv(n, [9, 17, 31, 47], r)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = x[i] * (0.35 + 0.65 * env[i]) + lo[i] * 0.8
  const bp = new Biquad()
  for (let k = 0; k < 60; k++) {
    const len = Math.floor(rr(r, 0.003, 0.01) * sr)
    const amp = rr(r, 0.3, 1) * 0.5
    bp.setBp(sr, 1200 * Math.pow(4, r()), 2)
    bp.z1 = 0
    bp.z2 = 0
    let j = Math.floor(r() * n)
    for (let i = 0; i < len; i++) {
      const e = Math.sin((Math.PI * i) / len)
      out[j] += bp.tick(r() * 2 - 1) * e * e * amp
      if (++j >= n) j = 0
    }
  }
  return normalizeLoop([out], 0.1)
}

/**
 * 伞面抖动。转向时一侧伞面失了风、松下来又被重新吹鼓：每秒十来下不齐的“扑”，
 * 每一下是油纸的一声脆响加上绷紧的膜的一个低音。
 */
function flutterLoop(sr: number, r: Rng): Float32Array[] {
  const dur = 2.4
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const flaps = 30
  for (let k = 0; k < flaps; k++) {
    const at = ((k + rr(r, -0.25, 0.25)) / flaps) * dur
    const strong = k % 2 === 0 ? 1 : 0.55
    const flap = renderLayers(
      [
        { type: 'noise', bp: rr(r, 1800, 3400), q: 0.7, shape: 'perc', attack: 0.004, t60: 0.035, dur: 0.05, gain: 0.8 },
        { type: 'mode', f: rr(r, 160, 210), t60: 0.05, gain: 0.5, drop: 0.3, dropT: 0.01 },
        { type: 'grains', dur: 0.03, count: 3, band: [3000, 8000], ms: [1.5, 4], gain: 0.2 },
      ],
      sr,
      r,
    )
    wrapMix(out, flap, at * sr, strong * rr(r, 0.6, 1))
  }
  // 膜的“嘭”带音高下落，波形不对称，会留一点直流；减掉均值（不用滤波器，接缝不受影响）
  let mean = 0
  for (let i = 0; i < n; i++) mean += out[i]
  mean /= n
  for (let i = 0; i < n; i++) out[i] -= mean
  return normalizeLoop([out], 0.1)
}

/**
 * 蟋蟀。翅膀上的音锉刮过一次 = 一个“脉冲”：四五千赫兹的近似纯音，十几毫秒；
 * 三四个脉冲连成一声“唧”，一秒两声上下，一叫就是很久。每只的音高和快慢都不一样，
 * 所以几只凑在一起会慢慢错开又对上——这正是夏夜的律动。
 */
function cricketLoop(sr: number, v: number, r: Rng): Float32Array[] {
  const fc = [4480, 5120, 4050][v % 3] * jit(r, 0.02)
  const period = [0.52, 0.63, 0.47][v % 3] * jit(r, 0.03)
  const chirps = 13 + (v % 3) * 2
  const n = Math.floor(chirps * period * sr)
  const out = new Float32Array(n)
  const pulses = 3 + (v % 2)
  for (let c = 0; c < chirps; c++) {
    if (r() < 0.1) continue // 偶尔停一拍
    const t0 = c * period + rr(r, 0, 0.012)
    const loud = rr(r, 0.75, 1)
    for (let p = 0; p < pulses; p++) {
      const at = Math.floor((t0 + p * rr(r, 0.024, 0.028)) * sr)
      const len = Math.floor(rr(r, 0.013, 0.017) * sr)
      const amp = loud * (0.6 + 0.4 * (p / (pulses - 1)))
      let phase = 0
      for (let i = 0; i < len && at + i < n; i++) {
        const u = i / len
        phase += (TAU * fc * (1.015 - 0.03 * u)) / sr
        out[at + i] += Math.sin(phase) * Math.sin(Math.PI * u) ** 2 * amp
      }
    }
  }
  return normalizePeak([out], 0.5)
}

/**
 * 蛙。声带一下一下地开合（每秒四十来次），每一下激起口腔和声囊的两个共鸣——
 * 所以“呱”是一串很密的、带共鸣的脉冲。一只蛙叫两到四声歇一阵；另一只音高不同，隔着水应它。
 */
function frogLoop(sr: number, v: number, r: Rng): Float32Array[] {
  const dur = v % 2 === 0 ? 11.3 : 13.9
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const f1 = (v % 2 === 0 ? 640 : 860) * jit(r, 0.04)
  const f2 = (v % 2 === 0 ? 1900 : 2450) * jit(r, 0.04)
  const rate = (v % 2 === 0 ? 41 : 52) * jit(r, 0.04)
  const m1 = Biquad.bp(sr, f1, 9)
  const m2 = Biquad.bp(sr, f2, 11)
  const imp = new Float32Array(n)
  // 声带的一次开合不是一个采样宽的冲击：用 0.7 毫秒的升余弦。否则每声“呱”的第一个脉冲
  // 在共鸣滤波器的输出上是一个台阶——混音里一声声“嗒”（实测在 dawn-lake 里被当成爆音抓到）
  const pw = Math.max(3, Math.round(0.0007 * sr))
  const pulse = new Float32Array(pw)
  for (let i = 0; i < pw; i++) pulse[i] = (0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / pw)) * (2 / pw)
  let t = rr(r, 0.4, 1.2)
  while (t < dur - 2.2) {
    const calls = Math.round(rr(r, 2, 4.4))
    for (let c = 0; c < calls; c++) {
      const len = rr(r, 0.22, 0.38)
      const loud = rr(r, 0.7, 1)
      for (let k = 0; k * (1 / rate) < len; k++) {
        const u = (k / rate) / len
        const at = Math.floor((t + (k / rate) * jit(r, 0.03)) * sr)
        const a = loud * Math.sin(Math.PI * Math.pow(u, 0.7)) * (0.8 + 0.4 * r())
        for (let i = 0; i < pw && at + i < n; i++) imp[at + i] += a * pulse[i]
      }
      t += len + rr(r, 0.22, 0.36)
    }
    t += rr(r, 2.4, 4.6)
  }
  for (let i = 0; i < n; i++) out[i] = m1.tick(imp[i]) + 0.5 * m2.tick(imp[i])
  Biquad.hp(sr, 250, 0.7).run(out)
  return normalizePeak([out], 0.5)
}

/** 控制信号：周期性的平滑随机，值域 ±1。接到增益或截止频率上就是阵风。 */
function lfoLoop(sr: number, v: number, r: Rng): Float32Array[] {
  const dur = v % 2 === 0 ? 41 : 29
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  let norm = 0
  for (const c of [1, 2, 3, 5, 8, 13, 21]) {
    const ph = r() * TAU
    const a = 1 / Math.pow(c, 0.6)
    norm += a
    for (let i = 0; i < n; i++) out[i] += a * Math.sin((TAU * c * i) / n + ph)
  }
  for (let i = 0; i < n; i++) out[i] = clamp(out[i] / (norm * 0.6), -1, 1)
  return [out]
}

export function renderLoop(s: LoopSpec, sr: number): Float32Array[] {
  const v = s.v ?? 0
  const r = makeRng(s.name.length * 977 + s.name.charCodeAt(0) * 31 + v * 613 + 5)
  switch (s.name) {
    case 'noise':
      return noiseLoop(sr, r)
    case 'lap':
      return lapLoop(sr, r)
    case 'stream':
      return streamLoop(sr, r)
    case 'rain.drops':
      return rainDropsLoop(sr, r)
    case 'rain.water':
      return rainWaterLoop(sr, r)
    case 'pine':
      return pineLoop(sr, r)
    case 'slide':
      return slideLoop(sr, r)
    case 'flutter':
      return flutterLoop(sr, r)
    case 'cricket':
      return cricketLoop(sr, v, r)
    case 'frog':
      return frogLoop(sr, v, r)
    case 'lfo':
      return lfoLoop(sr, v, r)
  }
}
