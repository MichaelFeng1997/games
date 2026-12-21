// 卷首：标题与“展卷”。
//
// 标题罩在活着的山谷上：一层薄绢（包首）盖着画，绢下隐约看得见墨稿的山水在慢慢移；
// 右边竖写大字「留白」、一行小字、一方印。按任意键：一轴卷着的绢从右往左滚过去，
// 滚过的地方，画就露出来——像手卷从右往左展开，不是淡入。
//
// 动画按游戏时间走（update(dt)），所以暂停、自动化推进都一致。

import { clamp, smoothstep } from '../core/math'
import type { Game } from '../core/types'
import { sealSvg } from './seal'
import { CINNABAR } from './theme'
import { el, Fader, InkText, seg } from './util'
import './title.css'

/** 展卷用的秒数 */
export const UNROLL_SECONDS = 3.6

export class TitleScreen {
  private g: Game
  private root: HTMLDivElement
  private veil: HTMLDivElement
  private roller: HTMLDivElement
  private band: HTMLDivElement
  private name: InkText
  private sub: InkText
  private seal: HTMLDivElement
  private press: HTMLDivElement
  private t = -1
  private unrollT = -1
  private wanted = false
  private keyFade = new Fader(1.2, 0.4)
  private listening = false

  constructor(g: Game, parent: HTMLElement) {
    this.g = g
    this.root = el('div', 'lb-title', parent)
    this.veil = el('div', 'lb-title-veil', this.root)
    this.band = el('div', 'lb-title-band', this.veil)
    const block = el('div', 'lb-title-block', this.veil)
    this.name = new InkText('lb-title-name lb-vert', block, '留白')
    const side = el('div', 'lb-title-side', block)
    this.sub = new InkText('lb-title-sub lb-vert', side, '一卷没画完的山水')
    this.seal = el('div', 'lb-title-seal', side)
    this.press = el('div', 'lb-title-press', this.veil, '按任意键 · 展卷')
    this.roller = el('div', 'lb-title-roller', this.root)
    this.root.style.display = 'none'

    const onKey = (e: KeyboardEvent) => {
      if (!this.listening || e.repeat) return
      // Esc 不算用户手势（拿不到鼠标锁），也容易误按
      if (e.code === 'Escape') return
      this.accept()
    }
    const onPointer = () => {
      if (this.listening) this.accept()
    }
    window.addEventListener('keydown', onKey)
    this.root.addEventListener('pointerdown', onPointer)
  }

  /** 在用户手势里：锁鼠标、解锁声音 */
  private accept(): void {
    if (this.t < 1.2) return
    this.g.input.requestLock()
    this.g.audio?.unlock()
    this.g.audio?.play('ui.open')
    this.wanted = true
    this.listening = false
  }

  show(): void {
    this.root.style.display = ''
    this.root.style.pointerEvents = 'auto'
    this.t = 0
    this.unrollT = -1
    this.wanted = false
    this.listening = true
    // 印：没得朱砂时是一方墨印（只勾了边），得了才是红的
    const red = !!this.g.pigments?.has('red')
    this.seal.innerHTML = sealSvg('搁笔', red ? { kind: 'bai', color: CINNABAR } : { kind: 'zhu', color: '#1e1a18' })
    this.keyFade.snap(0)
    this.layout(0)
  }

  /** 玩家按了键（或手柄、或自动化的虚拟键），可以展卷了 */
  takeStart(): boolean {
    // 手柄和自动化输入走游戏的输入系统（没有浏览器手势，锁不了鼠标，但手柄也不需要）
    if (this.listening && this.t >= 1.2 && this.g.input.anyPressed()) {
      this.g.audio?.unlock()
      this.g.audio?.play('ui.open')
      this.wanted = true
      this.listening = false
    }
    if (!this.wanted) return false
    this.wanted = false
    return true
  }

  unroll(): void {
    this.unrollT = 0
    this.listening = false
    this.root.style.pointerEvents = 'none'
  }

  get unrolling(): boolean {
    return this.unrollT >= 0 && this.unrollT < UNROLL_SECONDS
  }

  get visible(): boolean {
    return this.root.style.display !== 'none'
  }

  hide(): void {
    this.root.style.display = 'none'
    this.t = -1
    this.unrollT = -1
    this.listening = false
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const t = this.t
    this.name.reveal(seg(t, 0.4, 2.6), 1.4)
    this.sub.reveal(seg(t, 2.2, 4.0))
    this.seal.style.opacity = smoothstep(3.9, 4.4, t).toFixed(3)
    this.keyFade.set(t > 4.6 && this.unrollT < 0 ? 1 : 0)
    const k = this.keyFade.update(dt)
    // 轻轻地呼吸
    const breath = 0.72 + 0.28 * Math.cos((t - 4.6) * 1.7)
    this.press.style.opacity = (k * breath).toFixed(3)

    if (this.unrollT >= 0) {
      this.unrollT += dt
      const u = clamp(this.unrollT / UNROLL_SECONDS, 0, 1)
      this.layout(u)
      if (u >= 1) this.hide()
    }
  }

  /** u：展开的进度 0..1。卷着的绢从右边缘滚到左边缘之外 */
  private layout(u: number): void {
    // 起步慢、中段匀、收尾慢：像手在推
    const e = smoothstep(0, 1, u) * 0.8 + u * 0.2
    const vw = window.innerWidth
    // 卷着的绢越展越细
    const rw = Math.max(18, (0.036 - 0.012 * e) * vw)
    // 卷的左边缘：起初大半露在右边缘，最后滚出左边
    const left = (1 - e) * (vw - rw * 0.8) + e * (-rw * 1.3)
    // 绢一直连到卷的中线
    const edge = left + rw * 0.5
    this.veil.style.clipPath = `inset(0 ${Math.max(0, vw - edge).toFixed(1)}px 0 0)`
    this.band.style.transform = `translateX(${(edge - this.band.offsetWidth).toFixed(1)}px)`
    this.roller.style.width = `${rw.toFixed(1)}px`
    this.roller.style.transform = `translateX(${left.toFixed(1)}px)`
  }
}
