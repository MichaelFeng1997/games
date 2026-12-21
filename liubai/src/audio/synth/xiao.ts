// 洞箫。
//
// 物理上在模仿什么：一根竹管，吹口处的气流在管口边棱上来回切换，激起管内空气柱的驻波。
// 听感的要点不在“正弦”，而在气：
//   · 基音很强，二、三次泛音弱得多（箫比笛暗），吹得越响越亮；
//   · 气流本身的噪声被管子的共鸣染了色——噪声里也听得出音高，这就是“气声”；
//   · 起音先有气后有音（几十毫秒的“呼”），音高从略低处滑上来；
//   · 长音在立稳之后才起气震音，又慢又浅；句尾气尽，音高微微下坠；
//   · 连音靠换指，音高在十几毫秒里滑过去，气不断。
//
// 一个缓冲就是一整句（箫是单声部、按气口呼吸的乐器），所以连音、气口、强弱都在句子内部处理。
// 先分别合成“音”与“气”两轨，量出各自的能量后按设计的比例相加——气声的多少因此是可控、可测的。

import { Biquad, Svf, TAU, clamp, fadeEdges, makeRng, mtof, normalizeRms, onePoleCoef, slowNoise } from './dsp'

export interface XiaoNote {
  midi: number
  /** 时值（秒） */
  dur: number
  /** 力度 0..1 */
  vel: number
  /** 是否重新吐音（句中换气 / 断开）。句首的音总是吐音 */
  tongue?: boolean
  /** 倚音：从相对本音 grace 个半音处很快落到本音 */
  grace?: number
  /** 气震音的量 0..1（只在够长的音上起作用） */
  vib?: number
}

export interface XiaoSpec {
  kind: 'xiao'
  notes: XiaoNote[]
  /** 气声相对乐音的量（dB），缺省 -19 */
  breath?: number
  seed: number
}

/** 句尾收音用时（秒） */
const RELEASE = 0.42

export function xiaoDuration(s: XiaoSpec): number {
  let d = RELEASE + 0.06
  for (const n of s.notes) d += n.dur
  return d
}

export function renderXiao(s: XiaoSpec, sr: number): Float32Array[] {
  const r = makeRng(s.seed)
  const total = xiaoDuration(s)
  const n = Math.floor(total * sr)
  const tone = new Float32Array(n)
  const air = new Float32Array(n)

  const jitter = slowNoise(n, sr, 7, r) // 音高微漂
  const flutter = slowNoise(n, sr, 23, r) // 气流的细小起伏
  const vibDrift = slowNoise(n, sr, 0.7, r)

  const res1 = new Svf()
  const res2 = new Svf()
  const res3 = new Svf()
  const airHp = onePoleCoef(sr, 2200)
  let airLp = 0

  const notes = s.notes
  let k = -1
  let noteStart = 0
  let noteEnd = 0
  let pitch = notes[0].midi - 0.3
  let amp = 0
  let ampTarget = 0
  let chiff = 0
  let vibPhase = r() * TAU
  let phase = 0
  const aPort = onePoleCoef(sr, 1 / (TAU * 0.016)) // 换指：约 16 毫秒滑到位
  const aScoop = onePoleCoef(sr, 1 / (TAU * 0.05)) // 吐音时从低处滑上来
  const aAmpUp = onePoleCoef(sr, 1 / (TAU * 0.045))
  const aAmpDown = onePoleCoef(sr, 1 / (TAU * 0.07))
  const chiffDecay = Math.exp(-1 / (0.035 * sr))
  const lastEnd = total - RELEASE - 0.06
  let scoop = 0
  let dip = 0

  for (let i = 0; i < n; i++) {
    const t = i / sr
    // 进入下一个音
    while (k + 1 < notes.length && t >= noteEnd) {
      k++
      noteStart = noteEnd
      noteEnd = noteStart + notes[k].dur
      const tongued = k === 0 || !!notes[k].tongue
      if (tongued) {
        scoop = -0.32
        chiff = 0.55 + 0.35 * notes[k].vel
        if (k > 0) dip = 1 // 句中换气：气先收一下
      } else {
        dip = 0.35 // 连音换指时气流有一个很小的凹
      }
    }
    const note = notes[Math.max(0, k)]
    const tn = t - noteStart
    const releasing = t >= lastEnd

    // ── 音高 ──
    let target = note.midi
    if (note.grace && tn < 0.07) target += note.grace
    pitch += aPort * (target - pitch)
    scoop += aScoop * (0 - scoop)
    const long = note.dur > 0.9
    const vibOn = long ? clamp((tn - 0.42) / 0.6, 0, 1) * (note.vib ?? 0.6) : 0
    vibPhase += (TAU * (4.9 + 0.5 * vibDrift[i])) / sr
    const vib = Math.sin(vibPhase)
    let semi = pitch + scoop + 0.2 * vibOn * vib + 0.035 * jitter[i]
    if (releasing) semi -= 0.28 * clamp((t - lastEnd) / RELEASE, 0, 1) ** 2
    const f = mtof(semi)

    // ── 气息（幅度） ──
    if (releasing) ampTarget = 0
    else {
      // 长音中间微微鼓起（气推上去再收回来）
      const swell = long ? 0.8 + 0.2 * Math.sin(Math.PI * Math.pow(clamp(tn / note.dur, 0, 1), 0.8)) : 0.9
      ampTarget = note.vel * swell * (1 - dip)
    }
    dip *= 0.9994
    if (dip < 0.01) dip = 0
    amp += (ampTarget > amp ? aAmpUp : aAmpDown) * (ampTarget - amp)
    const a = amp * (1 + 0.1 * vibOn * Math.sin(vibPhase + 0.7)) * (1 + 0.035 * flutter[i])
    chiff *= chiffDecay

    // ── 乐音：前五次泛音，吹得越响越亮，音区越高越纯；起音瞬间高八度先冒出来 ──
    phase += (TAU * f) / sr
    if (phase > TAU) phase -= TAU
    const b = a * a
    const hi = clamp(620 / f, 0.3, 1)
    const h2 = (0.2 + 0.24 * b) * hi + 0.35 * chiff
    const h3 = (0.06 + 0.16 * b) * hi
    const h4 = (0.012 + 0.05 * b) * hi * hi
    const h5 = 0.03 * b * hi * hi
    tone[i] =
      a *
      (Math.sin(phase) +
        h2 * Math.sin(2 * phase + 0.4) +
        h3 * Math.sin(3 * phase + 1.1) +
        h4 * Math.sin(4 * phase + 0.2) +
        h5 * Math.sin(5 * phase + 2.0))

    // ── 气声：白噪声过三个跟着音高走的共鸣峰，再加一层很轻的宽带“嘶” ──
    if ((i & 31) === 0) {
      res1.set(sr, f, 14)
      res2.set(sr, f * 2, 11)
      res3.set(sr, f * 3, 9)
    }
    const w = r() * 2 - 1
    res1.tick(w)
    res2.tick(w)
    res3.tick(w)
    airLp += airHp * (w - airLp)
    const hiss = w - airLp
    const breath = (res1.bp * 1.0 + res2.bp * 0.6 + res3.bp * 0.35) * 0.09 + hiss * 0.05
    // 气声在弱奏和起音时相对更多
    air[i] = breath * (Math.sqrt(a) * 0.7 + chiff * 1.6 * Math.min(1, a * 4 + 0.25))
  }

  // 按设计的比例把气声配进来
  let et = 0
  let ea = 0
  for (let i = 0; i < n; i++) {
    et += tone[i] * tone[i]
    ea += air[i] * air[i]
  }
  const ratio = Math.pow(10, (s.breath ?? -19) / 20)
  const g = ea > 0 ? (Math.sqrt(et) * ratio) / Math.sqrt(ea) : 0
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = tone[i] + air[i] * g

  Biquad.lp(sr, 5200, 0.7).run(out)
  Biquad.hp(sr, 140, 0.7).run(out)
  fadeEdges(out, sr, 0.004, 0.03)
  // 持续音：均方根归一到 -20 dBFS
  return normalizeRms([out], 0.1, 0.9)
}
