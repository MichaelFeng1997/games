// 金石之声：编钟（石青的声音）、晨钟、暮鼓。全部用模态合成——
// 一件被敲击的刚体 = 一组各自衰减的正弦分音；分音的频率比决定“是什么东西”，
// 衰减的快慢决定“多大、多远”。

import { Biquad, TAU, addMode, clamp, fadeEdges, jit, makeRng, mtof, normalizePeak, rr } from './dsp'

// ───────────────────────────── 编钟 ─────────────────────────────

export interface ChimeSpec {
  kind: 'chime'
  midi: number
  vel: number
  /** 时长上限（秒） */
  dur?: number
  seed: number
}

/**
 * 编钟：合瓦形（扁的）钟体，比圆钟衰减快得多，音高因此清楚，可以成调。
 * 分音不是整数倍——略宽的八度、一个小三度上方的分音——这是“青铜”的来源；
 * 每个低分音都失谐成一对，产生每秒零点几到一两次的拍，这是“钟”的来源。
 * 木槌敲击：一声很短的、带通的“笃”。
 */
const CHIME_PARTIALS: [number, number, number][] = [
  // 频率比, 幅度, 余音（秒，按 C5 计）
  [1.0, 1.0, 3.4],
  [2.03, 0.6, 2.2],
  [2.42, 0.28, 1.6],
  [3.01, 0.4, 1.3],
  [4.12, 0.3, 0.9],
  [5.43, 0.2, 0.6],
  [6.8, 0.12, 0.42],
  [8.3, 0.07, 0.3],
]

export function renderChime(s: ChimeSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const f = mtof(s.midi)
  const vel = clamp(s.vel, 0, 1)
  // 小钟（高音）衰减更快
  const size = clamp(Math.pow(523 / f, 0.5), 0.6, 1.8)
  const dur = Math.min(s.dur ?? 6, 3.6 * size + 0.3)
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  for (let k = 0; k < CHIME_PARTIALS.length; k++) {
    const [ratio, amp0, t60] = CHIME_PARTIALS[k]
    // 敲得轻，高分音就少
    const amp = amp0 * (k === 0 ? 1 : Math.pow(0.35 + 0.65 * vel, k * 0.5)) * jit(r, 0.12)
    const fk = f * ratio * (k === 0 ? 1 : jit(r, 0.004))
    const beat = rr(r, 0.35, 1.4) / fk
    addMode(out, sr, 0, fk, amp * 0.58, t60 * size, 0, 0.0012)
    addMode(out, sr, 0, fk * (1 + beat), amp * 0.42, t60 * size * rr(r, 0.8, 0.95), rr(r, 0, 0.4), 0.0012)
  }
  // 槌头
  const tok = Biquad.bp(sr, 2100 * jit(r, 0.2), 1.4)
  const tokLen = Math.floor(0.009 * sr)
  for (let i = 0; i < tokLen && i < n; i++) {
    const e = Math.sin((Math.PI * i) / tokLen)
    out[i] += tok.tick(r() * 2 - 1) * e * e * 0.5 * (0.4 + vel)
  }
  Biquad.hp(sr, 90, 0.7).run(out)
  fadeEdges(out, sr, 0.0008, 0.2)
  return normalizePeak([out])
}

// ───────────────────────────── 晨钟 ─────────────────────────────

export interface BellSpec {
  kind: 'bell'
  /** 最低分音（嗡音）的 MIDI 音高，缺省 48（C3：徵——日出属火，晨钟落在徵音上） */
  midi?: number
  seed: number
}

/**
 * 晨钟：远处寺里的大钟，用圆木撞。很低的嗡音能响十几秒，上方分音几秒就散；
 * 嗡音成对失谐，带着缓慢的起伏。因为“很远”，高频已经被空气吃掉——这里直接做成暗的，
 * 回放时再送进山谷混响。
 */
export function renderBell(s: BellSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const f = mtof(s.midi ?? 48)
  const dur = 13
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  const partials: [number, number, number][] = [
    [1.0, 1.0, 21],
    [2.0, 0.62, 12],
    [2.41, 0.34, 6],
    [3.0, 0.3, 5],
    [4.02, 0.24, 3.4],
    [5.36, 0.12, 2.2],
    [6.7, 0.07, 1.5],
    [8.1, 0.04, 1.0],
  ]
  for (const [ratio, amp, t60] of partials) {
    const fk = f * ratio * jit(r, 0.003)
    const beat = rr(r, 0.25, 0.7) / fk
    // 圆木撞钟：起音是软的（几毫秒）
    addMode(out, sr, 0, fk, amp * 0.55, t60, 0, 0.006)
    addMode(out, sr, 0, fk * (1 + beat), amp * 0.45, t60 * 0.9, rr(r, 0, 1), 0.006)
  }
  // 撞击的闷响
  const thump = Biquad.lp(sr, 320, 0.8)
  const tl = Math.floor(0.03 * sr)
  for (let i = 0; i < tl; i++) {
    const e = Math.sin((Math.PI * i) / tl)
    out[i] += thump.tick(r() * 2 - 1) * e * 1.2
  }
  // 距离：高频衰减
  Biquad.lp(sr, 1500, 0.6).run(out)
  Biquad.hp(sr, 55, 0.7).run(out)
  fadeEdges(out, sr, 0.003, 2.5)
  return normalizePeak([out])
}

// ───────────────────────────── 暮鼓 ─────────────────────────────

export interface DrumSpec {
  kind: 'drum'
  /** 基频（Hz），缺省 72 */
  freq?: number
  seed: number
}

/**
 * 暮鼓：大堂鼓，包了布的槌。鼓皮的模态不成整数倍（1, 1.59, 2.14, 2.30, 2.65…），
 * 所以没有明确音高，只有“咚”；敲下去的瞬间皮被绷紧，基频先高后落。同样做成远处的、暗的。
 */
export function renderDrum(s: DrumSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const f0 = (s.freq ?? 72) * jit(r, 0.02)
  const dur = 2.6
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)
  // 基模：带音高下落，逐采样算相位
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const f = f0 * (1 + 0.16 * Math.exp(-t / 0.045))
    phase += (TAU * f) / sr
    const atk = t < 0.004 ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.004) : 1
    out[i] += Math.sin(phase) * atk * Math.pow(10, (-3 * t) / 1.5)
  }
  const modes: [number, number, number][] = [
    [1.59, 0.7, 0.8],
    [2.14, 0.5, 0.55],
    [2.3, 0.34, 0.5],
    [2.65, 0.28, 0.4],
    [2.92, 0.2, 0.32],
    [3.6, 0.14, 0.24],
    [4.2, 0.08, 0.18],
  ]
  for (const [ratio, amp, t60] of modes) addMode(out, sr, 0, f0 * ratio * jit(r, 0.01), amp, t60, rr(r, 0, 0.5), 0.003)
  // 槌头落在皮上的一下
  const hit = Biquad.lp(sr, 500, 0.7)
  const hl = Math.floor(0.016 * sr)
  for (let i = 0; i < hl; i++) {
    const e = Math.sin((Math.PI * i) / hl)
    out[i] += hit.tick(r() * 2 - 1) * e * e * 2.2
  }
  Biquad.lp(sr, 700, 0.6).run(out)
  Biquad.hp(sr, 32, 0.7).run(out)
  fadeEdges(out, sr, 0.002, 0.6)
  return normalizePeak([out])
}

// ───────────────────────────── 鸣石（磬） ─────────────────────────────

export interface QingSpec {
  kind: 'qing'
  midi: number
  /** 敲得多重 0..1：高分音、槌声多少 */
  vel: number
  /**
   * 音色。stone：一块平常的磬石；crack：裂了的（半截——敲下去带一阵沙沙的嗡，余音短）；
   * ting：很小的一块（小笔——一声细细的“叮”，几乎没有身子）
   */
  voice?: 'stone' | 'crack' | 'ting'
  /** 还没得到这个音对应的颜料（五色配五音）：只剩泛音——高八度、薄、短，“有线无体” */
  thin?: boolean
  seed: number
}

/**
 * 石条两端自由振动（自由梁）的分音：1 : 2.756 : 5.404 : 8.933 : 13.34。
 * 和编钟、金属音条比，石头的内耗大得多，而且越高的分音耗得越快（余音约与频率成反比）——
 * 所以敲下去先是一声又硬又亮的“嗒”（槌声 + 一簇几十毫秒就没了的高频小分音 + 很响但很短的上方分音），
 * 两三百毫秒里亮的部分散掉，剩下一个干净、有点闷的基音慢慢收：这是“石”，不是“铁”，也不是电子的“嘟”。
 * 基音的余音：C3 约 4 秒，A4 约 1.9 秒，F5 约 1.5 秒（大石长、小石短）。
 */
const QING_PARTIALS: [ratio: number, amp: number, t60: number][] = [
  // 频率比, 幅度, 余音（相对基音）
  [1.0, 1.0, 1.0],
  [2.756, 0.85, 0.3],
  [5.404, 0.6, 0.13],
  [8.933, 0.38, 0.07],
  [13.34, 0.22, 0.045],
]

export function renderQing(s: QingSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const vel = clamp(s.vel, 0, 1)
  const voice = s.voice ?? 'stone'
  const f = mtof(s.midi)
  // 基音的余音：大石（低音）长、小石短
  let t1 = clamp(2.9 * Math.pow(220 / f, 0.6), 1.0, 4.2)
  if (voice === 'crack') t1 *= 0.5
  if (voice === 'ting') t1 *= 0.7
  if (s.thin) t1 *= 0.5
  const dur = Math.min(5.2, t1 * 1.15 + 0.12)
  const n = Math.floor(dur * sr)
  const out = new Float32Array(n)

  if (s.thin) {
    // 泛音：像同一块石头高了八度、小了一圈——还是石头的分音（上方的一闪就没），只是薄、短，
    // 底下若有若无一点本音；槌声也轻。不做成一条正弦（那就成了电子的“嘀”）
    const f2 = f * 2
    const beat = rr(r, 0.3, 0.7) / f2
    addMode(out, sr, 0, f2, 0.6, t1, 0, 0.0015)
    addMode(out, sr, 0, f2 * (1 + beat), 0.2, t1 * 0.85, rr(r, 0, 0.8), 0.0015)
    addMode(out, sr, 0, f2 * 2.756 * jit(r, 0.003), 0.32, t1 * 0.25, 0, 0.001)
    addMode(out, sr, 0, f2 * 5.404 * jit(r, 0.004), 0.14, t1 * 0.1, 0, 0.001)
    addMode(out, sr, 0, f, 0.1, t1 * 0.6, 0, 0.004)
  } else {
    for (let k = 0; k < QING_PARTIALS.length; k++) {
      const [ratio, amp0, tr] = QING_PARTIALS[k]
      // 敲得轻，高分音就少；小石的第二、三分音更亮（“叮”）
      let amp = amp0 * (k === 0 ? 1 : Math.pow(0.4 + 0.6 * vel, k * 0.6)) * jit(r, 0.1)
      if (voice === 'ting' && (k === 1 || k === 2)) amp *= 1.4
      const fk = f * ratio * (k === 0 ? 1 : jit(r, 0.004))
      const tk = t1 * tr
      // 每个分音成对：石头不是正圆的，两个几乎同频的模态慢慢拍——拍得比钟慢、浅；裂了的拍得快而乱
      const beatHz = voice === 'crack' ? rr(r, 5, 9) : k === 0 ? rr(r, 0.25, 0.7) : rr(r, 0.8, 2.2)
      const twin = voice === 'crack' ? 0.42 : 0.22
      addMode(out, sr, 0, fk, amp * (1 - twin), tk, 0, 0.0005)
      addMode(out, sr, 0, fk + beatHz, amp * twin, tk * rr(r, 0.8, 0.95), rr(r, 0, 0.8), 0.0005)
    }
  }

  // 槌落在石面上：一声硬而短的“嗒”（带通噪声）＋一簇几十毫秒就没了的高频小分音（石头碎碎的那一下）
  const hard = s.thin ? 0.45 : 1
  const tokF = (voice === 'ting' ? 3800 : 2600) * jit(r, 0.12)
  const tok = Biquad.bp(sr, tokF, 1.1)
  const tokLen = Math.floor(0.005 * sr)
  for (let i = 0; i < tokLen && i < n; i++) {
    const e = Math.sin((Math.PI * i) / tokLen)
    out[i] += tok.tick(r() * 2 - 1) * e * (1.4 + 1.4 * vel) * hard
  }
  const nClick = s.thin ? 6 : 14
  for (let k = 0; k < nClick; k++) {
    const fc = rr(r, 1500, 8000)
    addMode(out, sr, 0, fc, rr(r, 0.1, 0.24) * (0.5 + 0.5 * vel) * hard, rr(r, 0.012, 0.05), r() * TAU, 0.0002)
  }
  // 石头的分量：一点点闷的“咚”（低通噪声，二三十毫秒）——小石、泛音没有
  if (!s.thin && voice !== 'ting') {
    const thud = Biquad.lp(sr, 260 + f * 0.5, 0.7)
    const tl = Math.floor(0.028 * sr)
    for (let i = 0; i < tl && i < n; i++) {
      const e = Math.sin((Math.PI * i) / tl)
      out[i] += thud.tick(r() * 2 - 1) * e * 0.45 * (0.5 + 0.5 * vel)
    }
  }
  // 裂了的磬：裂缝随着基音一开一合，拍出一阵沙沙的嗡（脉冲调制的带通噪声），半秒就散
  if (voice === 'crack' && !s.thin) {
    const bz = Biquad.bp(sr, 1700 * jit(r, 0.1), 0.9)
    const bl = Math.min(n, Math.floor(0.7 * sr))
    let ph = r()
    for (let i = 0; i < bl; i++) {
      const t = i / sr
      ph += f / sr
      const gate = Math.pow(Math.max(0, Math.sin(TAU * ph)), 6)
      const env = Math.exp(-t / 0.16) * (1 - Math.exp(-t / 0.004))
      out[i] += bz.tick(r() * 2 - 1) * gate * env * 0.55
    }
  }
  Biquad.hp(sr, s.thin ? 160 : 70, 0.7).run(out)
  fadeEdges(out, sr, 0.0004, Math.min(0.4, dur * 0.12))
  return normalizePeak([out])
}
