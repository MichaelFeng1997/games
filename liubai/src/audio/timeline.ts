// 一小段“谱”：若干个定了时间的音。先等所有音的缓冲合成好，再对着音频时钟排出去。
// 不一次排完——每帧只排未来半秒内要响的，所以发声池里同时占着的位置很少；
// 排在音频时钟上，所以帧率抖动不会影响节奏。

import type { Bank, Handle } from './bank'
import type { BusName, Mixer } from './mixer'

export interface Item {
  /** 距开头的秒数 */
  t: number
  h: Handle
  /** 线性增益 */
  gain: number
  pan?: number
  send?: number
  rate?: number
}

const LOOKAHEAD = 0.5

export class Timeline {
  private mx: Mixer
  private bank: Bank
  private bus: BusName
  private items: Item[] = []
  private next = 0
  private t0 = 0
  private state: 'idle' | 'loading' | 'playing' = 'idle'
  private prio: number
  /** 这段谱结束的时刻（音频时钟），含余音 */
  endsAt = 0
  private tail = 0

  constructor(mx: Mixer, bank: Bank, bus: BusName, prio = 2) {
    this.mx = mx
    this.bank = bank
    this.bus = bus
    this.prio = prio
  }

  get busy(): boolean {
    return this.state === 'loading' || (this.state === 'playing' && this.mx.now < this.endsAt)
  }

  /**
   * 开始一段谱。lead：缓冲就绪后再等多少秒起奏；tail：最后一个音之后算多长的余音。
   * anchor：若给出，谱的零点尽量对准这个音频时刻（来得及的话），用来和画面对齐。
   */
  start(items: Item[], opts: { lead?: number; tail?: number; anchor?: number } = {}): void {
    this.items = items.slice().sort((a, b) => a.t - b.t)
    this.next = 0
    this.state = 'loading'
    this.tail = opts.tail ?? 6
    const lead = opts.lead ?? 0.15
    this.endsAt = Infinity
    this.bank.whenReady(
      this.items.map((i) => i.h),
      () => {
        if (this.state !== 'loading') return
        const now = this.mx.now
        this.t0 = opts.anchor !== undefined ? Math.max(opts.anchor, now + 0.05) : now + lead
        const last = this.items.length ? this.items[this.items.length - 1].t : 0
        this.endsAt = this.t0 + last + this.tail
        this.state = 'playing'
      },
    )
  }

  stop(): void {
    this.state = 'idle'
    this.items = []
  }

  update(): void {
    if (this.state !== 'playing') return
    const now = this.mx.now
    while (this.next < this.items.length) {
      const it = this.items[this.next]
      const when = this.t0 + it.t
      if (when > now + LOOKAHEAD) break
      this.next++
      // 迟到太多的音（卡顿、切走标签页）直接略过，不补奏
      if (when < now - 0.25) continue
      const buf = it.h.buffer
      if (buf) this.mx.play(this.bus, buf, { gain: it.gain, pan: it.pan, send: it.send, rate: it.rate, when, prio: this.prio })
    }
    if (this.next >= this.items.length && now >= this.endsAt) {
      this.state = 'idle'
      this.items = []
    }
  }
}
