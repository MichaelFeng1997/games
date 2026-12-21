// 音乐：不是配乐循环，而是偶尔出现的一两句——古琴与箫的二重奏，散板，句与句之间是长长的空白。
//
// ── 立意 ──
// 这个世界是一幅没上色的画，音乐也是。
//   · 白描 = 泛音。还没找到的颜料，它对应的那个音（见下）古琴只弹泛音：有线，没有体。
//   · 设色 = 按音、散音。找到一种颜料，它的音就“上了色”：可以弹实，可以吟猱、走手；箫也只吹上了色的音。
// 所以一开始只有泛音，清而薄；每得一色，音乐就厚一分、暖一分；五色俱全，琴箫才第一次完整地对答。
// 五色配五音，依五行旧说：赭石土=宫 F，泥金金=商 G，石绿木=角 A，朱砂火=徵 C，石青水=羽 D。
//
// ── 写法 ──
// 全部在 F 宫五声音阶上（F G A C D），用“音级”编号：相邻音级就是音阶上相邻的音。
// 每个世界（种子）有一个主题：一个上行的头 + 一个落回主音的尾，各三四个音。
// 每次因事而起的乐句（cue）都从这个主题变出来：移到当时的调式上、截取、放慢、倒影、由箫应答……
// 调式跟着场合走：日出徵（火），登高商（金、秋、清），入亭宫（土、安稳），御风角（木、风），夜与雨羽（水）。
// 句法守三条规矩：句尾落在主音上并且拉长；半句落在属音（主音上方五度，角调用四度）；
// 箫的应答取琴句的后半、改一个音，或只托一个长音。
// 这里的旋律都是按上述规则现场生成的原创材料，不引用任何现成的曲调。
//
// ── 什么时候响 ──
// 开卷、破晓、登高、凌空开伞、入亭、得色之后片刻、深夜、久坐不动、终卷。两句之间至少隔一分多钟；
// 晕色时不响，世界边缘不响。大多数时候没有音乐——那是对的。

import { clamp, lerp, smoothstep } from '../core/math'
import type { LandmarkKind, PigmentId } from '../core/types'
import { PIGMENTS } from '../core/types'
import type { Bank } from './bank'
import { MUS, dB } from './levels'
import type { Mixer } from './mixer'
import type { Scene } from './scene'
import { GUQIN_OPEN } from './synth/guqin'
import type { Rng } from './synth/dsp'
import type { GuqinSpec, XiaoSpec } from './synth/render'
import { Timeline, type Item } from './timeline'

/** 音级 0..4 = 宫商角徵羽 = F3 G3 A3 C4 D4；每 5 级高一个八度 */
const SCALE = [53, 55, 57, 60, 62]
export function degToMidi(d: number): number {
  const o = Math.floor(d / 5)
  return SCALE[d - o * 5] + 12 * o
}

/** 音级（0..4）→ 颜料序号（PIGMENT_ORDER 的下标）：宫=赭石 商=泥金 角=石绿 徵=朱砂 羽=石青 */
const TONE_PIGMENT = [1, 4, 0, 3, 2]
/** 颜料 → 它的音级 */
export const PIGMENT_TONE: Record<PigmentId, number> = { ochre: 0, gold: 1, green: 2, red: 3, blue: 4 }

export type Mode = 0 | 1 | 2 | 3 | 4
/** 各调式主音所在的音级：宫商角用 F3 G3 A3，徵羽用低八度的 C3 D3（正好是六、七弦的空弦） */
const FINAL = [0, 1, 2, -2, -1]
/** 半终止落的音（相对主音的音级数）：五度；角调上方三级是小六度，改用四度 */
const HALF = [3, 3, 2, 3, 3]

export type CueKind = 'start' | 'dawn' | 'ridge' | 'soar' | 'arrive' | 'afterglow' | 'night' | 'rest' | 'ending'

interface Gesture {
  inst: 'qin' | 'xiao'
  /** 相对主音的音级 */
  rel: number[]
  /** 各音的时值（拍） */
  beats: number[]
  vel?: number
  /** 开头加一声低八度的空弦主音 */
  bass?: boolean
  /** 末音加低八度，上下齐拨（撮） */
  seal?: boolean
  /** 整句强制用泛音 */
  harm?: boolean
  /** 整句移高几个八度 */
  up?: number
  /** 与上一句同时开始（齐奏） */
  together?: boolean
  /** 句后的空白（秒） */
  gap: number
}

const HEADS = [
  [0, 1, 2],
  [0, 2, 1],
  [0, 3, 2],
  [0, 1, 3],
  [-2, 0, 1],
]
const TAILS = [
  [2, 1, 0],
  [1, -1, 0],
  [3, 1, 0],
  [4, 2, 1, 0],
  [2, 3, 1, 0],
  [1, 0, -1, 0],
]
const RHY3 = [
  [2, 1, 4],
  [1, 1, 4],
  [2, 2, 4],
  [1, 2, 4],
]
const RHY4 = [
  [1, 1, 2, 4],
  [2, 1, 1, 4],
  [1, 2, 1, 4],
]

interface Theme {
  head: number[]
  headRhy: number[]
  tail: number[]
  tailRhy: number[]
}

function makeTheme(rnd: Rng): Theme {
  const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)]
  const head = pick(HEADS)
  const tail = pick(TAILS)
  return { head, headRhy: pick(RHY3), tail, tailRhy: tail.length === 3 ? pick(RHY3) : pick(RHY4) }
}

const inv = (rel: number[]): number[] => rel.map((d) => 2 * rel[0] - d)
const shiftRel = (rel: number[], k: number): number[] => rel.map((d) => d + k)
const slow = (b: number[], f: number): number[] => b.map((x) => x * f)

/** 各场合之间的最小间隔（秒） */
const COOLDOWN: Record<CueKind, number> = {
  start: 0,
  dawn: 300,
  ridge: 240,
  soar: 240,
  arrive: 200,
  afterglow: 0,
  night: 500,
  rest: 360,
  ending: 0,
}
/** 两句音乐之间的最小空白（秒）。重要的场合可以只等短的那个 */
const GAP = 75
const GAP_SHORT = 14
const URGENT: Partial<Record<CueKind, boolean>> = { start: true, dawn: true, afterglow: true, ending: true, arrive: true }

export class Music {
  private mx: Mixer
  private bank: Bank
  private rnd: Rng
  private theme: Theme
  private timeline: Timeline
  private pigments = 0
  private night = 0
  private seed = 1

  /** 模拟时间（秒）：冷却都按它算，暂停时不走 */
  private clock = 0
  private lastCueEnd = -1e9
  private lastOf: Partial<Record<CueKind, number>> = {}
  private pending: { kind: CueKind; delay: number; expire: number; mode?: Mode } | null = null
  private wasBusy = false
  private started = false

  // 场合检测用的状态
  private altRef = 0
  private altInit = false
  private still = 0
  private calm = 0
  private nightDone = false
  private soarArmed = 0
  private blocked = false

  /** 调试 / 测试：最近一次起奏的场合与音符数 */
  lastCue: { kind: CueKind; mode: Mode; notes: number; qin: number; xiao: number; harm: number } | null = null
  cues = 0

  constructor(mx: Mixer, bank: Bank, rnd: Rng) {
    this.mx = mx
    this.bank = bank
    this.rnd = rnd
    this.theme = makeTheme(rnd)
    this.timeline = new Timeline(mx, bank, 'mus', 3)
  }

  /** 打斗时（audio/combat-music.ts）：平常的音乐不排新的场合 */
  held = false

  /** 打起来了：正在奏的这一段停下（已经排出去的半秒内的音自然收尾） */
  hush(): void {
    this.timeline.stop()
    this.pending = null
  }

  get busy(): boolean {
    return this.timeline.busy
  }

  private colored(deg: number): boolean {
    const cls = ((deg % 5) + 5) % 5
    return ((this.pigments >> TONE_PIGMENT[cls]) & 1) === 1
  }

  /** 请求一个场合。delay 秒后若条件允许就起奏，过了 expire 秒还轮不上就作罢。 */
  request(kind: CueKind, delay = 0, mode?: Mode, expire = 40): void {
    if (this.pending && URGENT[this.pending.kind] && !URGENT[kind]) return
    this.pending = { kind, delay, expire: delay + expire, mode }
  }

  // ───────────────────────────── 事件 ─────────────────────────────

  onPhase(phase: string): void {
    if (phase === 'dawn') {
      // 晨钟先响，余音里琴再进来
      this.request('dawn', 7, 3)
      this.nightDone = false
    }
  }

  onLandmark(kind: LandmarkKind): void {
    if (kind === 'pavilion' || kind === 'hut' || kind === 'gate' || kind === 'boat') this.request('arrive', 2.4, 0)
    else if (kind === 'peak' || kind === 'vista' || kind === 'pillar') this.request('ridge', 2.4, 1)
  }

  onGlideOpen(clearance: number): void {
    // 脚下很空才算“凌空”
    if (clearance > 26) this.soarArmed = 1.2
  }

  /** 一种颜色铺满之后：隔半分钟，用这个刚上色的音为主音来一句 */
  onBloomed(id: PigmentId): void {
    this.request('afterglow', 28, PIGMENT_TONE[id] as Mode, 90)
  }

  onStart(): void {
    if (!this.started) {
      this.started = true
      this.request('start', 3, undefined, 60)
    }
  }

  onEnding(): void {
    this.request('ending', 2, 0, 120)
  }

  // ───────────────────────────── 每帧 ─────────────────────────────

  update(dt: number, s: Scene, washActive: boolean): void {
    this.clock += dt
    this.pigments = s.pigments
    this.night = s.night
    this.timeline.update()

    const busy = this.timeline.busy
    if (this.wasBusy && !busy) this.lastCueEnd = this.clock
    this.wasBusy = busy

    this.detect(dt, s)

    // 晕色、世界边缘：不响，也不排
    this.blocked = washActive || s.edge > 0.5 || this.held
    const p = this.pending
    if (!p) return
    p.delay -= dt
    p.expire -= dt
    if (p.expire <= 0) {
      this.pending = null
      return
    }
    if (p.delay > 0 || busy || this.blocked) return
    const since = this.clock - this.lastCueEnd
    if (since < (URGENT[p.kind] ? GAP_SHORT : GAP)) return
    const last = this.lastOf[p.kind]
    if (last !== undefined && this.clock - last < COOLDOWN[p.kind]) {
      this.pending = null
      return
    }
    this.pending = null
    this.play(p.kind, p.mode ?? this.modeFor(p.kind, s))
  }

  private modeFor(kind: CueKind, s: Scene): Mode {
    if (s.rain > 0.5 || s.night > 0.6) return 4 // 雨、夜：羽
    switch (kind) {
      case 'dawn':
      case 'start':
        return 3
      case 'ridge':
        return 1
      case 'soar':
        return 2
      case 'night':
        return 4
      case 'rest': {
        const t = s.timeOfDay
        return t > 0.62 ? 1 : 0 // 午后到黄昏：商；其余：宫
      }
      default:
        return 0
    }
  }

  /** 从场景里看出“场合” */
  private detect(dt: number, s: Scene): void {
    // 登高：近一分钟里爬高了不少，现在站在四面都低下去的地方
    if (!this.altInit) {
      this.altRef = s.altitude
      this.altInit = true
    }
    this.altRef = lerp(this.altRef, s.altitude, 1 - Math.exp(-dt / 55))
    const onFoot = s.move === 'ground' && s.grounded
    if (onFoot && s.open >= 0.75 && s.altitude > 38 && s.altitude - this.altRef > 16 && s.speed < 6) {
      const last = this.lastOf.ridge
      if (!this.pending && (last === undefined || this.clock - last > COOLDOWN.ridge)) this.request('ridge', 1.2, 1, 25)
      this.altRef = s.altitude
    }

    // 凌空：开伞一秒多之后还在飞、脚下还空
    if (this.soarArmed > 0) {
      this.soarArmed -= dt
      if (this.soarArmed <= 0 && s.move === 'glide' && s.clearance > 18) this.request('soar', 0, 2, 12)
    }

    // 久坐：站着不动四十多秒
    if (onFoot && s.speed < 0.3 && s.control) this.still += dt
    else this.still = 0
    if (this.still > 45) {
      this.still = 0
      const last = this.lastOf.rest
      if (!this.pending && (last === undefined || this.clock - last > COOLDOWN.rest)) this.request('rest', 0, undefined, 20)
    }

    // 深夜：每夜一次，等人慢下来的时候
    const deep = s.night > 0.93 && (s.timeOfDay > 0.9 || s.timeOfDay < 0.12)
    if (s.speed < 2.5 && onFoot) this.calm += dt
    else this.calm = 0
    if (deep && !this.nightDone && this.calm > 5 && !this.pending) {
      this.nightDone = true
      this.request('night', 1, 4, 60)
    }
  }

  // ───────────────────────────── 作曲 ─────────────────────────────

  /** 某个场合的乐句（若干句）。xiao：此刻箫能不能吹（至少有一个上了色的音） */
  private compose(kind: CueKind, mode: Mode, xiao: boolean): Gesture[] {
    const th = this.theme
    const half = HALF[mode]
    const H = th.head
    const T = th.tail
    const rh = th.headRhy
    const rt = th.tailRhy
    // 箫对琴句的应答：取后两个音，再落到属音上拉长
    const answer: Gesture = xiao
      ? { inst: 'xiao', rel: [H[1], H[2], half], beats: [1, 1, 5], gap: 2.0 }
      : { inst: 'qin', rel: [H[1], H[2], half], beats: [1, 1, 4], harm: true, up: 1, vel: 0.5, gap: 2.0 }

    switch (kind) {
      case 'start':
        // 卷首：一声，然后主题的头，慢
        return [
          { inst: 'qin', rel: [0], beats: [4], bass: true, gap: 2.6 },
          { inst: 'qin', rel: H, beats: slow(rh, 1.3), vel: 0.55, gap: 0 },
        ]
      case 'dawn':
        // 破晓：头（上行）— 应答 — 尾（落回主音）
        return [
          { inst: 'qin', rel: H, beats: rh, gap: 2.2 },
          answer,
          { inst: 'qin', rel: T, beats: rt, seal: true, gap: 0 },
        ]
      case 'ridge':
        // 登高：主音—五度—八度，很开阔的三个音；箫托一个长音；再两个音收住
        return [
          { inst: 'qin', rel: [0, half, 5], beats: [2, 2, 4], bass: true, gap: 2.8 },
          xiao ? { inst: 'xiao', rel: [half], beats: [7], gap: 1.5 } : { inst: 'qin', rel: [5], beats: [4], harm: true, vel: 0.5, gap: 1.5 },
          { inst: 'qin', rel: [1, 0], beats: [1, 4], seal: true, gap: 0 },
        ]
      case 'soar':
        // 凌空：气的事，箫领。一条拱起来的长线；没有箫时由泛音一路往上
        return xiao
          ? [
              { inst: 'qin', rel: [0], beats: [1.4], bass: true, vel: 0.55, gap: 0 },
              { inst: 'xiao', rel: [0, 1, 2, 4, 3, 2], beats: [1, 1, 1, 4, 1, 5], vel: 0.75, gap: 0.6 },
              { inst: 'qin', rel: [5], beats: [4], harm: true, vel: 0.5, gap: 0 },
            ]
          : [{ inst: 'qin', rel: [0, 1, 2, 4, 5], beats: [1, 1, 1, 2, 4], harm: true, up: 1, vel: 0.55, gap: 0 }]
      case 'arrive':
        // 入亭：尾（落下来），然后上下八度一起，坐定
        return [
          { inst: 'qin', rel: T, beats: rt, vel: 0.55, gap: 1.6 },
          { inst: 'qin', rel: [0], beats: [4], bass: true, seal: true, vel: 0.6, gap: 0 },
        ]
      case 'afterglow':
        // 得色之后：先把这个刚上色的音实实在在地弹一声（带猱），再头，箫在这个音上应，尾
        return [
          { inst: 'qin', rel: [0], beats: [5], vel: 0.7, gap: 1.8 },
          { inst: 'qin', rel: H, beats: rh, gap: 1.6 },
          { inst: 'xiao', rel: [0, 1, 0], beats: [4, 1, 5], gap: 1.2 },
          { inst: 'qin', rel: T, beats: rt, seal: true, gap: 0 },
        ]
      case 'night':
        // 深夜：极少的几个音，隔得很开
        return [
          { inst: 'qin', rel: [0], beats: [4], bass: true, vel: 0.5, gap: 4 },
          { inst: 'qin', rel: [half], beats: [4], harm: true, vel: 0.45, gap: 3.5 },
          ...(xiao ? [{ inst: 'xiao', rel: [0], beats: [7], vel: 0.5, gap: 1.5 } as Gesture] : []),
          { inst: 'qin', rel: [5], beats: [4], harm: true, vel: 0.4, gap: 0 },
        ]
      case 'rest':
        // 久坐：起（头）承（箫应）转（头的倒影，移到属音上）合（尾）——完整的一段
        return [
          { inst: 'qin', rel: H, beats: rh, bass: true, gap: 2.0 },
          answer,
          { inst: 'qin', rel: shiftRel(inv(H), half), beats: rh, gap: 1.8 },
          xiao ? { inst: 'xiao', rel: T, beats: slow(rt, 1.2), gap: 0.4 } : { inst: 'qin', rel: T, beats: rt, harm: true, up: 1, vel: 0.5, gap: 0.8 },
          { inst: 'qin', rel: [1, 0], beats: [1, 4], seal: true, gap: 0 },
        ]
      case 'ending':
        // 终卷：主题第一次、也是唯一一次完整地由两件乐器齐奏；最后泛音沿五度一级级升上去（洒金）
        return [
          { inst: 'qin', rel: H, beats: rh, bass: true, gap: 1.6 },
          { inst: 'xiao', rel: H, beats: rh, gap: 1.4 },
          { inst: 'qin', rel: shiftRel(T, half), beats: rt, gap: 1.2 },
          { inst: 'xiao', rel: T, beats: rt, gap: 2.2 },
          { inst: 'qin', rel: [...H, ...T], beats: [...rh.slice(0, -1), 2, ...rt], vel: 0.75, gap: 0 },
          { inst: 'xiao', rel: [...H, ...T], beats: [...rh.slice(0, -1), 2, ...rt], vel: 0.8, together: true, gap: 2.4 },
          { inst: 'qin', rel: [0, 3, 6, 9, 12], beats: [1, 1, 1, 1, 4], harm: true, vel: 0.5, gap: 1.0 },
          { inst: 'qin', rel: [0], beats: [5], bass: true, seal: true, vel: 0.7, gap: 0 },
        ]
    }
  }

  /** 把乐句落实成一个个定了时间的音 */
  private play(kind: CueKind, mode: Mode): void {
    const rnd = this.rnd
    const anyColor = this.pigments !== 0
    const gestures = this.compose(kind, mode, anyColor)
    const final = FINAL[mode]
    const nightly = this.night > 0.6 || kind === 'night'
    // 一拍的长度：白天半秒多，夜里更慢；每个音再带一点伸缩（散板）
    const beat = (nightly ? 0.78 : 0.56) * lerp(0.95, 1.08, rnd())
    const items: Item[] = []
    let t = 0
    let prevStart = 0
    let qinN = 0
    let xiaoN = 0
    let harmN = 0
    const seed0 = (this.seed += 97)

    for (let gi = 0; gi < gestures.length; gi++) {
      const g = gestures[gi]
      if (g.together) t = prevStart
      prevStart = t
      const vel0 = g.vel ?? 0.62
      const n = g.rel.length
      const durs = g.beats.map((b) => b * beat * lerp(0.9, 1.1, rnd()))
      // 句内的强弱：往最高的音推一点，末音收一点
      let top = 0
      for (let i = 1; i < n; i++) if (g.rel[i] > g.rel[top]) top = i
      const vel = (i: number) => clamp(vel0 + (i === top && n > 1 ? 0.1 : 0) - (i === n - 1 && n > 2 ? 0.08 : 0) + lerp(-0.04, 0.04, rnd()), 0.3, 0.95)

      if (g.inst === 'xiao') {
        // ── 箫：只吹上了色的音；没上色的换成最近的上了色的音；相邻同音并成一个长音 ──
        const degs = g.rel.map((r) => this.nearestColored(final + r))
        let midis = degs.map(degToMidi)
        // 放到箫舒服的音区（中心在 C5 上下；夜里低一些）
        const mean = midis.reduce((a, b) => a + b, 0) / midis.length
        const centre = nightly ? 68 : 73
        const shift = 12 * Math.round((centre - mean) / 12)
        midis = midis.map((m) => m + shift)
        const notes: XiaoSpec['notes'] = []
        for (let i = 0; i < n; i++) {
          const last = notes[notes.length - 1]
          if (last && last.midi === midis[i]) last.dur += durs[i]
          else notes.push({ midi: midis[i], dur: durs[i], vel: vel(i), vib: nightly ? 0.5 : 0.75, tongue: i === 0 })
        }
        // 长音前偶尔加一个上方的倚音
        for (const note of notes) if (note.dur > 1.6 && !note.tongue && rnd() < 0.35) note.grace = 2
        const spec: XiaoSpec = { kind: 'xiao', notes, seed: seed0 + gi }
        items.push({ t, h: this.bank.handle(spec, false), gain: dB(MUS.xiao + 10 * (vel0 - 0.62)), pan: 0.08, send: MUS.roomXiao })
        xiaoN += notes.length
        for (const d of durs) t += d
      } else {
        // ── 琴 ──
        const degs = g.rel.map((r) => final + r + 5 * (g.up ?? 0))
        // 没上色的音弹泛音。一句里的泛音整体移高同样的八度，旋律的走向不变
        const maxMidi = Math.max(...degs.map(degToMidi))
        const harmShift = maxMidi <= 62 ? 24 : 12
        if (g.bass) {
          // 低八度的空弦主音（没上色就是一粒高处的泛音）
          const d = final - 5
          const spec: GuqinSpec = this.colored(d)
            ? { kind: 'guqin', midi: degToMidi(d), art: 'open', vel: vel0, seed: seed0 + gi * 31 }
            : { kind: 'guqin', midi: degToMidi(d) + 36, art: 'harm', vel: vel0 * 0.9, seed: seed0 + gi * 31 }
          if (spec.art === 'harm') harmN++
          items.push(this.qinItem(t, spec))
          qinN++
          // 低音先响，隔一拍再进旋律；若这一句只有一个音而且还要“撮”，低音就是那个音本身
          if (!(n === 1 && g.seal)) t += beat * 1.6
        }
        let i = 0
        while (i < n) {
          const d = degs[i]
          const v = vel(i)
          const dur = durs[i]
          const isLast = i === n - 1
          const solid = this.colored(d) && !g.harm
          let advance = dur
          if (!solid) {
            const base = degToMidi(d)
            const spec: GuqinSpec = { kind: 'guqin', midi: base + (g.harm && base >= 65 ? 0 : harmShift), art: 'harm', vel: v, seed: seed0 + gi * 31 + i }
            items.push(this.qinItem(t, spec))
            harmN++
          } else {
            const midi = degToMidi(d)
            const open = GUQIN_OPEN.includes(midi)
            const spec: GuqinSpec = { kind: 'guqin', midi, art: open ? 'open' : 'stop', vel: v, nail: v > 0.76, seed: seed0 + gi * 31 + i }
            if (!open) {
              // 长音：有时自下方滑入（绰）；够长就揉——白天细而快（吟），夜里宽而慢（猱）
              if (dur > 1.1 && rnd() < 0.45) spec.grace = degToMidi(d - 1) - midi
              if (dur > 1.5 || (kind === 'afterglow' && gi === 0)) {
                spec.vib = nightly || kind === 'afterglow' ? 22 : 12
                spec.vibRate = nightly || kind === 'afterglow' ? 4.3 : 5.4
              }
              // 走手：下一个音是相邻的、也上了色的按音，而且这个音不长——只拨一次，左手滑过去
              const nd = degs[i + 1]
              if (!isLast && Math.abs(nd - d) === 1 && this.colored(nd) && !GUQIN_OPEN.includes(degToMidi(nd)) && dur < 1.3 && rnd() < 0.5) {
                spec.glides = [{ t: Math.max(0.25, dur - 0.14), to: degToMidi(nd), dur: 0.17 }]
                spec.vib = 0
                advance = dur + durs[i + 1]
                i++
              }
            }
            items.push(this.qinItem(t, spec))
          }
          qinN++
          if (isLast && g.seal && !(n === 1 && g.bass)) {
            // 撮：末音加低八度的空弦主音
            const d2 = final - 5
            if (this.colored(d2)) {
              items.push(this.qinItem(t + 0.012, { kind: 'guqin', midi: degToMidi(d2), art: 'open', vel: v, seed: seed0 + gi * 31 + 77 }))
              qinN++
            }
          }
          t += advance
          i++
        }
      }
      t += g.gap * lerp(0.9, 1.15, rnd()) * (nightly ? 1.25 : 1)
    }

    this.timeline.start(items, { lead: 0.2, tail: 7 })
    this.lastOf[kind] = this.clock
    this.lastCue = { kind, mode, notes: qinN + xiaoN, qin: qinN, xiao: xiaoN, harm: harmN }
    this.cues++
  }

  private qinItem(t: number, spec: GuqinSpec): Item {
    const harm = spec.art === 'harm'
    return {
      t,
      h: this.bank.handle(spec, false),
      gain: dB((harm ? MUS.guqinHarm : MUS.guqin) + 12 * (spec.vel - 0.62)),
      pan: -0.12,
      send: MUS.roomGuqin * (harm ? 1.4 : 1),
    }
  }

  /** 离 deg 最近的上了色的音级（相同距离取下方）。调用前保证至少有一个音上了色 */
  private nearestColored(deg: number): number {
    for (let k = 0; k < 5; k++) {
      if (this.colored(deg - k)) return deg - k
      if (this.colored(deg + k)) return deg + k
    }
    return deg
  }

  /** 调试 / 测试：立刻奏一个场合，不看冷却 */
  force(kind: CueKind, mode?: Mode, s?: Scene): void {
    if (s) {
      this.pigments = s.pigments
      this.night = s.night
    }
    this.play(kind, mode ?? (s ? this.modeFor(kind, s) : 0))
  }
}

// 供界面或测试查询颜料的名字
export function toneName(id: PigmentId): string {
  return ['宫', '商', '角', '徵', '羽'][PIGMENT_TONE[id]] + '（' + PIGMENTS[id].name + '）'
}

void smoothstep
