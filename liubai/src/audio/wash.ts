// 晕色：找到一种颜料之后的那十几秒——全作的“奖赏”。
//
// 时间线（以 pigment:found 为零点，画面在第 16 秒铺满）：
//   0 – 2.3   研色：研杵在砚上打圈，颗粒由粗到细
//   1.8 起    底：这种颜色的和弦慢慢涨起来，涨势与画面上颜色扩散的缓动同形，16 秒到顶
//   2 – 16    前景：这种颜色自己的乐器，由疏到密
//   16        铺满：最强的一下
//   17 上下   落款：一粒古琴泛音，落在这种颜色的本音上（五种颜色都以它收束）
//
// 五种颜色，五件乐器，五个音（见 synth/pad.ts 的说明）：
//   石绿 角 A  箫——三口气，一口比一口长、一口比一口高
//   赭石 宫 F  古琴的低音空弦——沿着大三和弦一级一级走上去
//   石青 羽 D  编钟——小三和弦上的敲击，越敲越密
//   朱砂 徵 C  琵琶——由慢到快的轮指，最后一扫
//   泥金 商 G  以上全部，一层一层叠进来；商是金，金是钟
// 这里的旋律都是为本作写的，没有引用任何现成的曲调。

import type { PigmentId } from '../core/types'
import { PIGMENTS } from '../core/types'
import type { Bank, Handle } from './bank'
import { MUS, WASH, dB } from './levels'
import type { Mixer } from './mixer'
import type { Spec } from './synth/render'
import { Timeline, type Item } from './timeline'

/** 底在零点之后多久开始：它的上涨段长 14.2 秒，所以正好在第 16 秒到顶 */
const PAD_AT = 1.8
/** 整个晕色过程占用的时间（之后音乐才回来） */
const WASH_SECONDS = 22

/**
 * 各色的响度修正（dB）。同样的峰值，低音的琴弦（赭石）、琵琶的颗粒（朱砂）听起来比箫和钟轻；
 * 按整段晕色的积分响度实测配平，四色彼此相差不到两三个 LU，泥金最满。
 */
const TRIM: Record<PigmentId, number> = { green: -0.5, ochre: 2, blue: 0.5, red: 1.5, gold: 0 }

interface Ev {
  t: number
  spec: Spec
  /** 相对前景基准电平的 dB */
  db?: number
  pan?: number
}

const qin = (t: number, midi: number, art: 'open' | 'stop' | 'harm', vel: number, extra: object = {}): Ev => ({
  t,
  spec: { kind: 'guqin', midi, art, vel, seed: Math.round(t * 100) + midi, ...extra },
  db: 12 * (vel - 0.8) + (art === 'harm' ? -2 : 0),
  pan: -0.15,
})

const chime = (t: number, midi: number, vel: number, pan = 0): Ev => ({
  t,
  spec: { kind: 'chime', midi, vel, seed: Math.round(t * 100) + midi },
  db: 14 * (vel - 0.8) - 1,
  pan,
})

const xiao = (t: number, notes: [midi: number, dur: number, vel: number][], db = 0): Ev => ({
  t,
  spec: {
    kind: 'xiao',
    notes: notes.map(([midi, dur, vel], i) => ({ midi, dur, vel, vib: 0.7, tongue: i === 0 })),
    seed: Math.round(t * 100) + notes.length,
  },
  // 箫的缓冲按均方根归一（-20 dBFS），这里折算到与拨弦峰值相称的电平
  db: 9 + db,
  pan: 0.2,
})

/** 轮指：从 rate0 次/秒加速到 rate1，力度从 v0 涨到 v1 */
function tremolo(t: number, midi: number, dur: number, rate0: number, rate1: number, v0: number, v1: number): Ev {
  const plucks: { t: number; vel: number }[] = []
  let at = 0
  while (at < dur) {
    const u = at / dur
    plucks.push({ t: at, vel: v0 + (v1 - v0) * u * u })
    at += 1 / (rate0 + (rate1 - rate0) * u)
  }
  return { t, spec: { kind: 'pipa', midi, plucks, ring: 1.2, seed: Math.round(t * 100) + midi }, db: 14 * (v1 - 0.8) - 1, pan: 0.1 }
}

const pipa = (t: number, midi: number, vel: number): Ev => ({
  t,
  spec: { kind: 'pipa', midi, plucks: [{ t: 0, vel }], seed: Math.round(t * 100) + midi },
  db: 14 * (vel - 0.8) - 1,
  pan: 0.1,
})

/** 扫弦：几根弦在几十毫秒里依次弹出 */
function strum(t: number, midis: number[], vel: number): Ev[] {
  return midis.map((m, i) => pipa(t + i * 0.022, m, vel))
}

const SCORES: Record<PigmentId, () => Ev[]> = {
  // 石绿：只有气。先是一口长音，再一句往上走的，最后一句攀到高处，在铺满的那一刻落在高八度的角音上。
  green: () => [
    xiao(2.4, [[69, 2.8, 0.42]], -3),
    xiao(6.0, [[69, 1.1, 0.55], [72, 0.9, 0.6], [74, 2.3, 0.66]], -1),
    xiao(10.5, [[72, 0.8, 0.62], [74, 0.8, 0.7], [79, 1.4, 0.8], [81, 3.3, 0.92]]),
    qin(16.6, 81, 'harm', 0.6),
    xiao(18.0, [[69, 2.4, 0.32]], -5),
  ],
  // 赭石：低音空弦一声一声，间隔越来越短，沿 F–C–F–A–C 走上去；铺满时上下八度齐拨（撮）。
  ochre: () => [
    qin(2.2, 41, 'open', 0.5),
    qin(5.4, 41, 'open', 0.58),
    qin(6.7, 48, 'open', 0.5),
    qin(8.6, 41, 'open', 0.66),
    qin(9.5, 53, 'stop', 0.58, { vib: 14 }),
    qin(11.1, 48, 'open', 0.66),
    qin(11.9, 57, 'stop', 0.62, { grace: -2 }),
    qin(13.0, 41, 'open', 0.76),
    qin(13.8, 48, 'open', 0.7),
    qin(14.5, 53, 'stop', 0.72),
    qin(15.1, 57, 'stop', 0.76),
    qin(15.6, 60, 'stop', 0.8, { nail: true }),
    qin(16.0, 41, 'open', 0.95, { nail: true }),
    qin(16.0, 53, 'stop', 0.9, { vib: 18, vibRate: 4.4 }),
    qin(17.3, 77, 'harm', 0.6),
  ],
  // 石青：编钟在 D–F–A 上，先是隔得很开的几声，然后越来越密、越来越高；铺满时三钟齐鸣。
  blue: () => [
    chime(2.3, 74, 0.42, -0.25),
    chime(4.6, 69, 0.46, 0.25),
    chime(6.4, 74, 0.52, -0.25),
    chime(7.9, 77, 0.55, 0.2),
    chime(9.3, 81, 0.6, -0.15),
    chime(10.5, 74, 0.62, 0.25),
    chime(11.5, 77, 0.66, -0.2),
    chime(12.4, 81, 0.7, 0.15),
    chime(13.2, 86, 0.72, -0.25),
    chime(13.9, 84, 0.72, 0.25),
    chime(14.5, 81, 0.76, -0.15),
    chime(15.0, 77, 0.78, 0.2),
    chime(15.5, 86, 0.82, -0.2),
    chime(16.0, 74, 0.95, 0),
    chime(16.0, 81, 0.9, -0.3),
    chime(16.02, 86, 0.9, 0.3),
    qin(17.2, 74, 'harm', 0.6),
  ],
  // 朱砂：琵琶。三声单音之后是轮指——在徵音上由慢到快、由弱到强，换两次音往上推，最后一扫。
  red: () => [
    pipa(2.3, 60, 0.5),
    pipa(3.6, 67, 0.52),
    pipa(4.8, 72, 0.56),
    tremolo(6.2, 72, 3.8, 3.5, 9, 0.35, 0.62),
    tremolo(10.0, 74, 2.2, 9, 11, 0.5, 0.72),
    tremolo(12.2, 79, 3.5, 10, 13, 0.55, 0.92),
    ...strum(15.9, [60, 67, 72, 74, 79], 0.95),
    qin(17.2, 72, 'harm', 0.6),
  ],
  // 泥金：土（琴）、木（箫）、水（钟）、火（琵琶）一层一层进来，最后金——钟在商音上敲响。
  // 铺满时所有人落在 F–C–G–D–A 上。
  gold: () => [
    qin(2.2, 41, 'open', 0.6),
    xiao(4.4, [[69, 3.2, 0.5]], -2),
    qin(6.0, 41, 'open', 0.66),
    qin(6.6, 48, 'open', 0.6),
    chime(6.9, 74, 0.5, -0.3),
    xiao(8.4, [[69, 1.0, 0.6], [72, 0.9, 0.64], [74, 2.4, 0.7]], -1),
    chime(9.0, 74, 0.56, 0.3),
    tremolo(9.6, 72, 3.4, 4, 10, 0.32, 0.66),
    qin(10.2, 41, 'open', 0.72),
    chime(10.6, 81, 0.6, -0.3),
    chime(12.2, 86, 0.66, 0.3),
    chime(12.8, 67, 0.72, 0),
    xiao(12.9, [[74, 0.7, 0.7], [79, 0.8, 0.8], [81, 3.4, 0.95]]),
    tremolo(13.0, 79, 2.8, 10, 13, 0.55, 0.9),
    qin(13.6, 41, 'open', 0.8),
    qin(14.4, 48, 'open', 0.78),
    chime(14.4, 79, 0.78, 0.2),
    chime(15.2, 74, 0.8, -0.2),
    // 铺满
    qin(16.0, 41, 'open', 0.98, { nail: true }),
    qin(16.0, 48, 'open', 0.92, { nail: true }),
    chime(16.0, 67, 0.98, 0),
    chime(16.01, 74, 0.9, -0.3),
    chime(16.02, 79, 0.9, 0.3),
    ...strum(15.92, [60, 67, 72, 74, 79, 81], 0.95),
    // 洒金：泛音由低到高，一粒一粒落在五度相叠的五个音上
    qin(17.0, 65, 'harm', 0.55),
    qin(17.45, 72, 'harm', 0.55),
    qin(17.9, 79, 'harm', 0.55),
    qin(18.35, 86, 'harm', 0.5),
    qin(18.9, 93, 'harm', 0.45),
  ],
}

export class Wash {
  private mx: Mixer
  private bank: Bank
  private timeline: Timeline
  private prepared = new Map<PigmentId, { items: Item[]; pad: Handle }>()
  private grind: Handle[] = []
  /** 晕色占用到什么时候（音频时钟） */
  private until = 0
  private ducked = false
  /** 最近一次晕色的颜料与结束时刻，音乐据此安排“余韵” */
  last: PigmentId | null = null

  constructor(mx: Mixer, bank: Bank) {
    this.mx = mx
    this.bank = bank
    this.timeline = new Timeline(mx, bank, 'wash', 4)
    for (let i = 0; i < 5; i++) this.grind.push(bank.handle({ kind: 'grind', pigment: i, seed: 3 }))
  }

  get active(): boolean {
    return this.mx.now < this.until
  }

  prewarm(): void {
    for (const h of this.grind) this.bank.request(h)
  }

  /** 走近矿点时就开始合成这种颜色的全部素材，按下“研色”时多半已经好了 */
  prepare(id: PigmentId): { items: Item[]; pad: Handle } {
    let p = this.prepared.get(id)
    if (p) return p
    const index = PIGMENTS[id].index
    const gold = id === 'gold'
    const base = (gold ? WASH.voiceGold : WASH.voice) + TRIM[id]
    const pad = this.bank.handle({ kind: 'pad', pigment: index, seed: 17 }, false)
    const items: Item[] = [{ t: PAD_AT, h: pad, gain: dB((gold ? WASH.padGold : WASH.pad) + TRIM[id]), pan: 0, send: 0.12 }]
    for (const ev of SCORES[id]()) {
      items.push({
        t: ev.t,
        h: this.bank.handle(ev.spec, false),
        gain: dB(base + (ev.db ?? 0)),
        pan: ev.pan ?? 0,
        send: WASH.room,
      })
    }
    p = { items, pad }
    this.prepared.set(id, p)
    for (const it of items) this.bank.request(it.h)
    return p
  }

  /** pigment:found */
  start(id: PigmentId): void {
    const now = this.mx.now
    const p = this.prepare(id)
    this.last = id
    this.until = now + WASH_SECONDS
    // 素材若还没合成完，谱会整体顺延；占用时间跟着顺延（见 update）
    // 研色立刻响（它在解锁时就合成好了）
    const g = this.bank.get(this.grind[PIGMENTS[id].index])
    if (g) this.mx.play('wash', g, { gain: dB(WASH.grind), prio: 5 })
    // 音乐让路
    this.mx.ramp(this.mx.musDuck.gain, dB(MUS.duck), 0.5)
    this.ducked = true
    // 谱的零点对准此刻；素材若还没合成完，就整体顺延
    this.timeline.start(p.items, { anchor: now, tail: 6 })
  }

  update(): void {
    this.timeline.update()
    // 谱顺延了：晕色的占用（音乐让路、环境让路）也顺延到谱真正结束
    if (this.timeline.busy && Number.isFinite(this.timeline.endsAt)) this.until = Math.max(this.until, this.timeline.endsAt - 4)
    if (this.ducked && !this.active) {
      this.ducked = false
      this.mx.ramp(this.mx.musDuck.gain, 1, 1.5)
      // 这种颜色的素材用完了：底有好几兆，丢掉
      for (const [id, p] of this.prepared) {
        if (id === this.last) {
          this.bank.drop(p.pad)
          this.prepared.delete(id)
        }
      }
    }
  }
}
