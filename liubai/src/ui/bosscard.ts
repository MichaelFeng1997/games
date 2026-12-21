// Boss 题签：画面左上竖排一条——名字（题字的字体），旁边一句出处，名字底下一笔长竖。
// 那一笔不缩短：随它的墨一截一截从下往上枯成飞白（不是血条）。阶段的分界（60%、25%）是笔上的两个“节”：
// 顿一下、断一丝，枯到那里就看得出“碎了一节”。
//
// boss:start 写出来（字一个个浮现，竖从上往下落）；boss:end：赢了那一笔整条枯掉再淡出，输了/走了直接淡出。
// Boss 的墨 = g.combat.list 里 id 或 kind 跟 Boss 对得上的那几只（分成两半时加起来）；一只都不在（转场里）就停在上次的值。
// 暂歇、地图、片头这些盖住画面的时候不显示（.lb-overlay）；过场里照常显示——登场本来就是过场。

import { clamp, smoothstep } from '../core/math'
import type { Combatant, Game } from '../core/types'
import { el, Fader, InkText, seg } from './util'
import { VStroke } from './vital'

interface BossInfo {
  name: string
  /** 一句出处和它的作者 */
  line: string
  by: string
  /** 阶段分界（墨的比例） */
  phases: number[]
}

/** 题签（公有领域的古文，原样照录） */
const BOSSES: Record<string, BossInfo> = {
  mozhu: { name: '墨猪', line: '多肉微骨者，谓之墨猪。', by: '卫夫人《笔阵图》', phases: [0.6, 0.25] },
}

/** 竖的长短、粗细（屏高的比例） */
const LEN = 0.3
const THICK = 0.0115

export class BossCard {
  readonly root: HTMLDivElement
  private name: InkText
  private line: InkText
  private by: InkText
  private stroke: VStroke
  private fade = new Fader(0.6, 1.6)
  private id = ''
  private info: BossInfo | null = null
  private t = -1
  /** 墨（显示用，平滑过的）和真值 */
  private k = 1
  private kTrue = 1
  /** 赢了：整条枯掉的进度 */
  private winT = -1
  private vh = 1
  private kDrawn = -1
  private dDrawn = -1
  private rDrawn = -1
  private aShown = -1

  constructor(parent: HTMLElement, private g: Game) {
    this.root = el('div', 'lb-boss lb-mist lb-mist-wide', parent)
    const main = el('div', 'lb-boss-main', this.root)
    this.name = new InkText('lb-boss-name lb-vert', main)
    this.stroke = new VStroke(main, 'lb-boss-stroke')
    const side = el('div', 'lb-boss-side', this.root)
    this.line = new InkText('lb-boss-line lb-vert', side)
    this.by = new InkText('lb-boss-by lb-vert', side)
    this.root.style.opacity = '0'
    g.events.on('boss:start', (e) => this.start(e.id))
    g.events.on('boss:end', (e) => {
      if (e.id !== this.id) return
      if (e.how === 'win') this.winT = 0
      else this.fade.set(0)
    })
    this.resize()
  }

  /** 当前显示的是哪个 Boss（'' = 没有） */
  get showing(): string {
    return this.fade.v > 0 ? this.id : ''
  }

  /** 显示用的墨（0..1） */
  get ink(): number {
    return this.k
  }

  resize(): void {
    this.vh = Math.max(1, window.innerHeight)
    if (this.info) this.layout()
  }

  private layout(): void {
    const ph = this.info?.phases ?? []
    // 节在笔上的位置：墨从下往上枯，墨剩 p 时枯到 u = p 处
    this.stroke.layout(THICK * this.vh, LEN * this.vh, ph)
    this.kDrawn = -1
  }

  start(id: string): void {
    const info = BOSSES[id] ?? { name: id, line: '', by: '', phases: [] }
    this.id = id
    this.info = info
    this.name.setText(info.name)
    this.line.setText(info.line)
    this.by.setText(info.by)
    this.layout()
    this.t = 0
    this.k = 1
    this.kTrue = 1
    this.winT = -1
    this.fade.set(1)
  }

  /** Boss 此刻的墨（0..1）；对不上就 null */
  private measure(): number | null {
    const list = this.g.combat?.list
    if (!list) return null
    let ink = 0
    let max = 0
    for (const c of list as readonly Combatant[]) {
      if (c.faction === 'player') continue
      // 墨猪带的墨滴崽 id 也以 'mozhu-' 开头（'mozhu-pup-N'）：小怪的种类不算进 Boss 的墨
      if (c.kind === 'modi' || c.kind === 'ban' || c.kind === 'guijiao') continue
      if (c.id === this.id || c.kind === this.id || c.id.startsWith(`${this.id}-`) || c.id.startsWith(`${this.id}:`)) {
        ink += Math.max(0, c.ink)
        max += Math.max(0, c.inkMax)
      }
    }
    return max > 0 ? ink / max : null
  }

  update(dt: number, ink: readonly [number, number, number], allow: boolean): void {
    if (this.t < 0) return
    this.t += dt
    const m = this.measure()
    if (m !== null) this.kTrue = m
    this.k += (this.kTrue - this.k) * (1 - Math.exp(-3 * dt))
    if (this.winT >= 0) {
      this.winT += dt
      if (this.winT > 2.4) this.fade.set(0)
    }
    // 字一个个浮现：名字 1.1 秒，出处跟着
    this.name.reveal(seg(this.t, 0.15, 1.25))
    this.line.reveal(seg(this.t, 1.1, 2.9))
    this.by.reveal(seg(this.t, 2.6, 3.4))
    const a = this.fade.update(dt) * (allow ? 1 : 0)
    if (Math.abs(a - this.aShown) > 0.001 || (a === 0) !== (this.aShown === 0)) {
      this.aShown = a
      this.root.style.opacity = a.toFixed(3)
    }
    if (this.fade.v <= 0 && this.fade.target === 0) {
      this.t = -1
      this.id = ''
      this.stroke.clear()
      return
    }
    // 竖从上往下落（0.6–1.5 秒）
    const draw = smoothstep(0, 1, seg(this.t, 0.6, 1.5))
    const win = this.winT >= 0 ? smoothstep(0, 1, this.winT / 1.6) : 0
    const k = clamp(this.k * (1 - win), 0, 1)
    if (Math.abs(k - this.kDrawn) < 0.004 && Math.abs(draw - this.dDrawn) < 0.004 && ink[0] === this.rDrawn) return
    this.kDrawn = k
    this.dDrawn = draw
    this.rDrawn = ink[0]
    this.stroke.draw(
      {
        end: draw,
        tone: 0.96,
        needle: true,
        // 从起笔到 k 是湿的，k 往下（收笔那头）枯成飞白
        dry: (u) => 0.05 + 0.43 * smoothstep(k - 0.015, k + 0.035, u),
      },
      ink,
    )
  }
}
