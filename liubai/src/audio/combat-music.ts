// 打斗的音乐：板式。
//
// 戏曲里一段唱腔的节奏叫“板式”：散板没有拍子，板一落就进了拍子，快板一拍一板，摇板是“紧打慢唱”。
// 这里借这个次序，不借任何一出戏的曲调——乐器、音阶、音色都是这一卷已有的（箫、琵琶、拍板、堂鼓），F 宫五声：
//
//   散板   平常走着：原来的音乐（Music）照旧，无拍
//   板     被疵发觉（combat:engage）：一记拍板落下。平常的音乐不再起新的段落
//   快板   真打起来（第一次出招、预警、命中，或者开打 3 秒后）：一拍一板，堂鼓走着，琵琶隔两小节扫一下弦
//   摇板   墨猪第三阶段：鼓和板紧紧地密打，上面一支箫慢慢地、不按拍子地吹（紧打慢唱）
//   赢了   一刀切断，静 3 秒，然后只有一支箫往下走几个音，不奏凯
//   清场   收板（两记拍板），回到散板；离开了（left）慢慢淡掉；倒下（fell）立刻断
//
// 排在音频时钟上（每帧只排未来 0.4 秒的），帧率抖动不影响拍子。确定性：用 Engine 给的种子。
// 板、鼓不经过 Sfx.fire（那里同名的声音有最小间隔，提前排的拍子会挡住打斗里当下的鼓声），自己取缓冲、自己放。

import type { Bank, Handle } from './bank'
import { dB, MUS } from './levels'
import type { Mixer } from './mixer'
import type { Music } from './music'
import type { Sfx } from './sfx'
import type { Rng } from './synth/dsp'
import type { Spec } from './synth/render'

export type Banshi = 'san' | 'ban' | 'kuai' | 'yao' | 'silence' | 'coda'

/** 快板、摇板的速度（拍 / 分） */
const KUAI_BPM = 150
const YAO_BPM = 184
const LOOKAHEAD = 0.4
/** 开打以后多久没动静也进快板（秒） */
const BAN_WAIT = 3
/** 赢了以后静多久（秒） */
const SILENCE = 3

/** 各声部电平（dB，峰值） */
const L = { ban: -15, banSoft: -22, center: -12.5, edge: -19, ghost: -27, pipa: -19, xiao: MUS.xiao - 3, yaoXiao: MUS.xiao - 9 }

/** F 宫五声（midi）：低到高 */
const PENTA = [53, 55, 57, 60, 62, 65, 67, 69, 72, 74, 77]

/** 板、鼓的变体数（与 sfx.ts 的 COMBAT_SFX 一致，规格相同就共用同一份缓冲） */
const BAN_N = 4
const DRUM_N = 6

export class CombatMusic {
  state: Banshi = 'san'
  /** 状态切换的记录（测试看次序）：[音频时刻, 状态] */
  readonly log: [number, Banshi][] = []
  private nextBeat = 0
  private beat = 0
  private since = 0
  private yaoNext = 0
  private coda: { t: number; h: Handle }[] = []
  private silenceUntil = 0
  private ban: Handle[] = []
  private drum: Handle[] = []

  constructor(
    private mx: Mixer,
    private bank: Bank,
    private sfx: Sfx,
    private music: Music,
    private rnd: Rng,
  ) {
    for (let v = 0; v < BAN_N; v++) this.ban.push(this.h({ kind: 'combat', name: 'ban', v }))
    for (let v = 0; v < DRUM_N; v++) this.drum.push(this.h({ kind: 'combat', name: 'tanggu', v }))
  }

  private set(s: Banshi): void {
    if (this.state === s) return
    this.state = s
    this.log.push([+this.mx.now.toFixed(3), s])
    if (this.log.length > 64) this.log.shift()
  }

  private h(spec: Spec): Handle {
    return this.bank.handle(spec, false)
  }

  /** 第一次开打之前：板、鼓、琵琶、箫的几个音排进合成 */
  prewarm(): void {
    this.sfx.prewarmCombat()
    for (const h of [...this.ban, ...this.drum]) this.bank.request(h)
    for (const m of PENTA) this.bank.request(this.h(this.pipaSpec(m, 0.7)))
    this.bank.request(this.h(this.codaSpec()))
  }

  /** 放一个缓冲（音乐母线）；还没合成好就跳过这一下（顺手请求） */
  private put(h: Handle, t: number, level: number, o: { pan?: number; rate?: number; send?: number; prio?: number } = {}): void {
    const buf = this.bank.get(h)
    if (!buf) return
    this.mx.play('mus', buf, { gain: dB(level), pan: o.pan ?? 0, rate: o.rate, send: o.send ?? 0.12, prio: o.prio ?? 2, when: Math.max(this.mx.now, t) })
  }

  /** 拍板一记 */
  private clap(t: number, level: number): void {
    this.put(this.ban[Math.floor(this.rnd() * BAN_N)], t, level + (this.rnd() - 0.5), { pan: -0.1, prio: 3 })
  }

  /** 堂鼓：鼓心用偶数变体，鼓边用奇数变体 */
  private hitDrum(t: number, center: boolean, level: number): void {
    const v = 2 * Math.floor(this.rnd() * (DRUM_N / 2)) + (center ? 0 : 1)
    this.put(this.drum[v], t, level + (this.rnd() - 0.5) * 1.5, { pan: 0.14, rate: center ? 1 : 1 + 0.04 * this.rnd() })
  }

  // ───────────────────────────── 事件 ─────────────────────────────

  engage(): void {
    if (this.state !== 'san' && this.state !== 'coda') return
    this.music.held = true
    this.music.hush()
    this.clap(this.mx.now, L.ban)
    this.set('ban')
    this.since = 0
  }

  /** 出招、预警、命中：真打起来了 */
  fight(): void {
    if (this.state === 'ban') this.startKuai()
  }

  phase(p: number): void {
    if (p >= 3 && (this.state === 'kuai' || this.state === 'ban')) {
      if (this.state === 'ban') this.startKuai()
      this.set('yao')
      this.yaoNext = this.mx.now + 1.2
    }
  }

  /** 打赢了 Boss：一刀切断，静 3 秒，一支箫往下走 */
  victory(): void {
    this.mx.stopBus('mus', 0.012)
    this.set('silence')
    this.silenceUntil = this.mx.now + SILENCE
    this.music.held = true
    this.music.hush()
  }

  /** 脱战 */
  disengage(reason: 'cleared' | 'left' | 'fell'): void {
    if (this.state === 'silence' || this.state === 'coda' || this.state === 'san') return
    if (reason === 'fell') this.mx.stopBus('mus', 0.02)
    else if (reason === 'left') this.mx.stopBus('mus', 0.45)
    else {
      // 收板：落在下一拍上，两记
      const t = Math.max(this.mx.now + 0.05, this.nextBeat)
      this.clap(t, L.ban)
      this.clap(t + 60 / KUAI_BPM, L.ban - 3)
    }
    this.set('san')
    this.music.held = false
  }

  // ───────────────────────────── 每帧 ─────────────────────────────

  update(dt: number): void {
    const now = this.mx.now
    if (this.state === 'ban') {
      this.since += dt
      if (this.since >= BAN_WAIT) this.startKuai()
    }
    if (this.state === 'kuai' || this.state === 'yao') this.schedule(now)
    if (this.state === 'silence' && now >= this.silenceUntil) this.playCoda(now)
    if (this.state === 'coda') {
      while (this.coda.length && this.coda[0].t <= now + LOOKAHEAD) {
        const c = this.coda[0]
        const buf = this.bank.get(c.h)
        // 还没合成好：等一等（最多两秒），不跳过
        if (!buf && now - c.t < 2) break
        this.coda.shift()
        if (buf) this.mx.play('mus', buf, { gain: dB(L.xiao), pan: 0.05, send: MUS.roomXiao, prio: 3, when: Math.max(now, c.t) })
      }
      if (!this.coda.length && now > this.silenceUntil + 10) {
        this.set('san')
        this.music.held = false
      }
    }
  }

  private startKuai(): void {
    this.set('kuai')
    this.beat = 0
    this.nextBeat = this.mx.now + 0.08
  }

  /** 一拍一拍往前排：板、堂鼓、琵琶 */
  private schedule(now: number): void {
    const yao = this.state === 'yao'
    const spb = 60 / (yao ? YAO_BPM : KUAI_BPM)
    while (this.nextBeat < now + LOOKAHEAD) {
      const t = this.nextBeat
      const b = this.beat
      const inBar = b % 4
      const bar = Math.floor(b / 4)
      // 板：每小节头一记（摇板每拍都轻轻一记）
      if (inBar === 0) this.clap(t, yao ? L.ban - 2 : L.ban)
      else if (yao) this.clap(t, L.banSoft)
      // 堂鼓：一、三拍鼓心，二、四拍鼓边；后半拍偶尔一记轻的；每四小节末尾一串
      if (inBar === 0 || inBar === 2) this.hitDrum(t, true, L.center - (inBar === 2 ? 3 : 0))
      else this.hitDrum(t, false, L.edge)
      if (yao) this.hitDrum(t + spb / 2, false, L.edge - 4)
      else if (this.rnd() < 0.3) this.hitDrum(t + spb / 2, false, L.ghost)
      if (bar % 4 === 3 && inBar === 3) for (let k = 1; k < 4; k++) this.hitDrum(t + (spb * k) / 4, k === 3, L.edge - 2)
      // 琵琶：快板每两小节扫一下弦，隔小节弹一个单音
      if (!yao && inBar === 0 && bar % 2 === 0) this.strum(t)
      else if (!yao && inBar === 2 && bar % 2 === 1 && this.rnd() < 0.7) this.pluck(t, PENTA[3 + Math.floor(this.rnd() * 5)])
      this.nextBeat += spb
      this.beat++
    }
    // 摇板：上面一支箫，按自己的气口，不跟拍子
    if (yao && now >= this.yaoNext) {
      const n = 2 + Math.floor(this.rnd() * 3)
      let i = 6 + Math.floor(this.rnd() * 3)
      const notes: { midi: number; dur: number; vel: number; vib: number; tongue: boolean }[] = []
      for (let k = 0; k < n; k++) {
        i = Math.max(4, Math.min(PENTA.length - 1, i + (this.rnd() < 0.55 ? -1 : 1) * (1 + Math.floor(this.rnd() * 2))))
        notes.push({ midi: PENTA[i] + (PENTA[i] < 65 ? 12 : 0), dur: 1.1 + this.rnd() * 1.6, vel: 0.55 + 0.15 * this.rnd(), vib: 0.7, tongue: k === 0 })
      }
      const h = this.h({ kind: 'xiao', notes, seed: 4100 + Math.floor(this.rnd() * 1000) })
      let total = 0
      for (const nn of notes) total += nn.dur
      this.yaoNext = now + total + 0.8 + this.rnd() * 1.4
      this.bank.whenReady([h], () => {
        const buf = h.buffer
        if (buf && this.state === 'yao') this.mx.play('mus', buf, { gain: dB(L.yaoXiao), pan: -0.06, send: MUS.roomXiao, prio: 3, when: this.mx.now + 0.05 })
      })
    }
  }

  private pipaSpec(midi: number, vel: number): Spec {
    return { kind: 'pipa', midi, plucks: [{ t: 0, vel }], ring: 1.2, seed: 2200 + midi }
  }

  private pluck(t: number, midi: number, lvl = L.pipa, pan = 0.12): void {
    this.put(this.h(this.pipaSpec(midi, 0.7)), t, lvl, { pan, send: MUS.roomGuqin })
  }

  /** 扫弦：四根弦从低到高（宫、徵、宫、商——空的五度，不定大小调），相隔十几毫秒 */
  private strum(t: number): void {
    const chord = [53, 60, 65, 67]
    chord.forEach((m, k) => this.pluck(t + k * 0.014, m, L.pipa - 1 + k * 0.5, 0.08 + k * 0.03))
  }

  /** 收尾的一支箫：往下走——羽、徵、角、商，落在宫上，最后一个音长 */
  private codaSpec(): Spec {
    return {
      kind: 'xiao',
      notes: [
        { midi: 74, dur: 1.5, vel: 0.62, vib: 0.6, tongue: true },
        { midi: 72, dur: 1.2, vel: 0.58, vib: 0.6, tongue: false },
        { midi: 69, dur: 1.3, vel: 0.55, vib: 0.65, tongue: false },
        { midi: 67, dur: 1.1, vel: 0.52, vib: 0.65, tongue: false },
        { midi: 65, dur: 3.2, vel: 0.5, vib: 0.75, tongue: false },
      ],
      seed: 4099,
    }
  }

  private playCoda(now: number): void {
    this.set('coda')
    this.coda = [{ t: now + 0.1, h: this.h(this.codaSpec()) }]
  }
}
