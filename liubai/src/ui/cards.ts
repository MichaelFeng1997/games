// 画面上的字：地名、研色时的颜料名、开场与结尾的题字、提示、交互提示、轻声的一句话。
// 全部按游戏时间淡入淡出（见 util.ts 的说明）。字的背后垫一团淡淡的“云气”（绢色的晕），
// 无论身后是素绢、浓重的石青石绿还是夜里的青纸，字都读得清。

import { clamp, smoothstep } from '../core/math'
import { PIGMENTS, type PigmentId } from '../core/types'
import { sealSvg } from './seal'
import { el, Fader, InkText, seg } from './util'

// ───────────────────────────── 地名 ─────────────────────────────

interface PlaceItem {
  name: string
}

/** 走近一处地方：竖排的地名，盖一方小印，在画面右上停几秒 */
export class PlaceCard {
  private root: HTMLDivElement
  private text: InkText
  private seal: HTMLDivElement
  private queue: PlaceItem[] = []
  private t = -1
  private dur = 6.4

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-place lb-mist', parent)
    this.text = new InkText('lb-place-name lb-vert', this.root)
    this.seal = el('div', 'lb-place-seal', this.root)
    // 到此：旅人在每处都“盖”一下——一个小小的玩笑
    this.seal.innerHTML = sealSvg('到此', { kind: 'zhu' })
    this.root.style.opacity = '0'
  }

  show(name: string): void {
    if (this.queue.some((q) => q.name === name)) return
    this.queue.push({ name })
  }

  get busy(): boolean {
    return this.t >= 0 || this.queue.length > 0
  }

  update(dt: number, allow: boolean): void {
    if (this.t < 0) {
      if (!allow || !this.queue.length) return
      const it = this.queue.shift()!
      this.text.setText(it.name)
      this.t = 0
      // 一路走来连着认出好几处时，每张短一点
      this.dur = this.queue.length > 1 ? 4.2 : 6.4
    }
    this.t += dt
    const t = this.t
    const n = Array.from(this.text.root.textContent ?? '').length
    this.text.reveal(seg(t, 0.1, 0.5 + n * 0.28))
    const sealIn = smoothstep(0.9 + n * 0.28, 1.3 + n * 0.28, t)
    this.seal.style.opacity = sealIn.toFixed(3)
    const out = 1 - smoothstep(this.dur - 1.4, this.dur, t)
    const mistIn = smoothstep(0, 0.8, t)
    this.root.style.opacity = (Math.min(mistIn, out) * (allow ? 1 : 0)).toFixed(3)
    if (t >= this.dur || !allow) {
      this.t = -1
      this.root.style.opacity = '0'
    }
  }

  clear(): void {
    this.queue.length = 0
    this.t = -1
    this.root.style.opacity = '0'
  }
}

// ───────────────────────────── 研色 ─────────────────────────────

const PIGMENT_LINES: Record<PigmentId, string> = {
  green: '孔雀石研成，草木先醒。',
  ochre: '山的骨色，土和木有了温度。',
  blue: '蓝铜矿研成，远山退到远处去。',
  red: '一点就够，太阳红了。',
  gold: '留给夜里用。',
}

/** 研色之后：颜料名大字竖排，旁边一行小字，一方颜料色的印（印文是找到它的地方） */
export class PigmentCard {
  private root: HTMLDivElement
  private name: InkText
  private line: InkText
  private seal: HTMLDivElement
  private fade = new Fader(1.2, 1.6)
  private t = -1

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-pig lb-mist lb-mist-wide', parent)
    const cols = el('div', 'lb-pig-cols', this.root)
    this.name = new InkText('lb-pig-name lb-vert', cols)
    const side = el('div', 'lb-pig-side', cols)
    this.line = new InkText('lb-pig-line lb-vert', side)
    this.seal = el('div', 'lb-pig-seal', side)
    this.root.style.opacity = '0'
  }

  show(id: PigmentId, place: string): void {
    this.name.setText(PIGMENTS[id].name)
    this.line.setText(PIGMENT_LINES[id])
    this.seal.innerHTML = sealSvg(place, { kind: 'bai', color: PIGMENTS[id].css, tall: Array.from(place).length === 2 })
    this.seal.style.opacity = '0'
    this.t = 0
    this.fade.snap(0)
    this.fade.set(1)
  }

  hide(): void {
    this.fade.set(0)
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const a = this.fade.update(dt)
    const t = this.t
    this.name.reveal(seg(t, 0.0, 1.5), 1.6)
    this.line.reveal(seg(t, 1.5, 4.2))
    this.seal.style.opacity = smoothstep(4.0, 4.6, t).toFixed(3)
    this.root.style.opacity = a.toFixed(3)
    if (this.fade.target === 0 && a <= 0) {
      this.t = -1
      this.root.style.opacity = '0'
    }
  }

  get visible(): boolean {
    return this.t >= 0
  }
}

// ───────────────────────────── 题字（开场、结尾） ─────────────────────────────

/** 画面右侧竖排的一句话，一字一字写出来，停一会儿，再像墨干了一样淡下去 */
export class Inscription {
  private root: HTMLDivElement
  private text: InkText
  private t = -1
  private hold = 4
  private outT = 1.6
  private writeT = 2
  private done: (() => void) | null = null

  constructor(parent: HTMLElement, cls = '') {
    this.root = el('div', `lb-inscr lb-mist ${cls}`, parent)
    this.text = new InkText('lb-inscr-text lb-vert', this.root)
    this.root.style.opacity = '0'
  }

  /** 写一句；hold = 写完后停留的秒数 */
  write(text: string, hold = 3.5, onDone?: () => void): void {
    this.text.setText(text)
    const n = Array.from(text).length
    this.writeT = 0.6 + n * 0.2
    this.hold = hold
    this.t = 0
    this.done = onDone ?? null
  }

  /** 已经开始淡出或没在写 */
  get idle(): boolean {
    return this.t < 0
  }

  /** 总时长（写 + 停 + 淡出） */
  get duration(): number {
    return this.writeT + this.hold + this.outT
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const t = this.t
    this.text.reveal(seg(t, 0.2, this.writeT))
    const a = smoothstep(0, 0.6, t) * (1 - smoothstep(this.writeT + this.hold, this.writeT + this.hold + this.outT, t))
    this.root.style.opacity = a.toFixed(3)
    if (t >= this.duration) this.stop()
  }

  stop(): void {
    this.t = -1
    this.root.style.opacity = '0'
    const d = this.done
    this.done = null
    d?.()
  }
}

/**
 * 结尾的一张小卡：卷首 · 终，一句“后面的绢，还空着。”，和一方印——落款。
 * 印不是自己出来的：卡上留着印的位置，等人按（〔E〕落款）；按下去，“留白”这方印才落在卡上。
 * 这卷画上最后一笔，是玩的人自己的。等不来就自己落下（由 flow 定时调 stamp()），结尾不会卡住。
 */
export class EndCard {
  private root: HTMLDivElement
  private title: InkText
  private line: InkText
  private seal: HTMLDivElement
  private ghost: HTMLDivElement
  private ask: HTMLDivElement
  private fade = new Fader(2.0, 2.2)
  private t = -1
  /** 开始等人落款的时刻（卡自己的时钟）；-1 = 没在等 */
  private waitAt = -1
  /** 按下去的时刻；-1 = 还没按 */
  private stampAt = -1

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-end lb-mist lb-mist-wide', parent)
    const cols = el('div', 'lb-end-cols', this.root)
    this.title = new InkText('lb-end-title lb-vert', cols, '卷首·终')
    const side = el('div', 'lb-end-side', cols)
    this.line = new InkText('lb-end-line lb-vert', side, '后面的绢，还空着。')
    const spot = el('div', 'lb-end-spot', side)
    this.ghost = el('div', 'lb-end-seal lb-end-ghost', spot)
    this.seal = el('div', 'lb-end-seal', spot)
    this.ask = el('div', 'lb-end-ask', this.root)
    this.root.style.opacity = '0'
  }

  show(): void {
    this.seal.innerHTML = sealSvg('留白', { kind: 'bai' })
    this.ghost.innerHTML = this.seal.innerHTML
    this.seal.style.opacity = '0'
    this.ghost.style.opacity = '0'
    this.ask.style.opacity = '0'
    this.t = 0
    this.waitAt = -1
    this.stampAt = -1
    this.fade.snap(0)
    this.fade.set(1)
  }

  /** 等人落款：卡下面一行小字（html 里带键名） */
  await(html: string): void {
    if (this.t < 0 || this.stampAt >= 0) return
    this.ask.innerHTML = html
    this.waitAt = this.t
  }

  /** 按印：0.12 秒重重落下，印泥往外洇一圈淡影 */
  stamp(): void {
    if (this.t < 0 || this.stampAt >= 0) return
    this.stampAt = this.t
  }

  get stamped(): boolean {
    return this.stampAt >= 0
  }

  hide(): void {
    this.fade.set(0)
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const t = this.t
    const a = this.fade.update(dt)
    this.title.reveal(seg(t, 0.3, 2.3), 1.6)
    this.line.reveal(seg(t, 2.0, 4.2))
    // 等着落款：卡下面浮出一行小字；按下去就收
    if (this.waitAt >= 0) {
      const inA = smoothstep(this.waitAt + 0.1, this.waitAt + 1.0, t)
      const outA = this.stampAt >= 0 ? 1 - smoothstep(this.stampAt, this.stampAt + 0.35, t) : 1
      this.ask.style.opacity = (inA * outA * 0.85).toFixed(3)
    }
    if (this.stampAt >= 0) {
      const k = clamp((t - this.stampAt) / 0.12, 0, 1)
      const e = 1 - (1 - k) * (1 - k)
      this.seal.style.opacity = Math.min(1, k * 1.6).toFixed(3)
      this.seal.style.transform = `rotate(-1.5deg) scale(${(1.32 - 0.32 * e).toFixed(3)})`
      const gk = clamp((t - this.stampAt - 0.06) / 0.9, 0, 1)
      this.ghost.style.opacity = (0.3 * Math.sin(Math.PI * Math.min(1, gk * 1.4))).toFixed(3)
      this.ghost.style.transform = `rotate(-1.5deg) scale(${(1.02 + 0.1 * gk).toFixed(3)})`
    }
    this.root.style.opacity = a.toFixed(3)
    if (this.fade.target === 0 && a <= 0) {
      this.t = -1
      this.root.style.opacity = '0'
    }
  }
}

// ───────────────────────────── 小字 ─────────────────────────────

/** 一句轻声的话（世界边缘、落水之后）：画面中上部，淡入，停，淡出 */
export class Whisper {
  private root: HTMLDivElement
  private text: InkText
  private t = -1
  private dur = 4
  private cls: string

  constructor(parent: HTMLElement, cls: string) {
    this.cls = cls
    this.root = el('div', `lb-whisper lb-mist ${cls}`, parent)
    this.text = new InkText('lb-whisper-text', this.root)
    this.root.style.opacity = '0'
  }

  say(text: string, seconds = 4): void {
    this.text.setText(text)
    this.t = 0
    this.dur = seconds
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const t = this.t
    const n = Array.from(this.text.root.textContent ?? '').length
    this.text.reveal(seg(t, 0.1, 0.4 + n * 0.12))
    const a = smoothstep(0, 0.5, t) * (1 - smoothstep(this.dur - 1.2, this.dur, t))
    this.root.style.opacity = a.toFixed(3)
    if (t >= this.dur) {
      this.t = -1
      this.root.style.opacity = '0'
    }
  }

  get active(): boolean {
    return this.t >= 0
  }

  clear(): void {
    this.t = -1
    this.root.style.opacity = '0'
  }
}

/** 交互提示：〔E〕研色 */
export class Prompt {
  private root: HTMLDivElement
  private keyEl: HTMLSpanElement
  private verbEl: HTMLSpanElement
  private fade = new Fader(0.3, 0.25)

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-prompt lb-mist', parent)
    this.keyEl = el('span', 'lb-key', this.root)
    this.verbEl = el('span', 'lb-prompt-verb', this.root)
    this.root.style.opacity = '0'
  }

  set(text: string | null, key: string): void {
    if (text !== null) {
      this.keyEl.textContent = key
      this.verbEl.textContent = text
    }
    this.fade.set(text === null ? 0 : 1)
  }

  update(dt: number, allow: boolean): void {
    const a = this.fade.update(dt) * (allow ? 1 : 0)
    this.root.style.opacity = a.toFixed(3)
  }
}

/** 画面一角的教学提示：做了就淡去 */
export class HintLine {
  private root: HTMLDivElement
  private fade = new Fader(0.7, 0.9)
  private pending: string | null = null

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-hint lb-mist', parent)
    this.root.style.opacity = '0'
  }

  /** html 里可以带 <span class="lb-key">…</span> */
  show(html: string): void {
    if (this.fade.v > 0.02 && this.root.innerHTML !== html) {
      // 先淡出旧的再换
      this.pending = html
      this.fade.set(0)
      return
    }
    this.root.innerHTML = html
    this.fade.set(1)
  }

  hide(): void {
    this.pending = null
    this.fade.set(0)
  }

  update(dt: number, allow: boolean): void {
    const a = this.fade.update(dt)
    if (this.pending !== null && this.fade.v <= 0) {
      this.root.innerHTML = this.pending
      this.pending = null
      this.fade.set(1)
    }
    this.root.style.opacity = (a * (allow ? 1 : 0)).toFixed(3)
  }

  get shown(): number {
    return this.fade.v
  }
}

/** 过场时按住任意键可以略过：按住才出现，墨线随按住的时间走满 */
export class SkipMark {
  private root: HTMLDivElement
  private bar: HTMLDivElement
  private fade = new Fader(0.3, 0.6)

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-skip', parent)
    el('span', '', this.root, '按住不放，略过')
    this.bar = el('div', 'lb-skip-bar', this.root)
    this.root.style.opacity = '0'
  }

  update(dt: number, progress: number): void {
    this.fade.set(progress > 0.12 ? 1 : 0)
    const a = this.fade.update(dt)
    this.root.style.opacity = a.toFixed(3)
    this.bar.style.transform = `scaleX(${clamp(progress, 0, 1).toFixed(3)})`
  }
}
