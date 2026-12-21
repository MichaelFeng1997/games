// 界面的小工具：建元素、按游戏时间走的淡入淡出、逐字浮现的题字。
//
// 过场里出现的一切（题字、淡入淡出、卡片）都按游戏时间推进（由 ui.update(dt) 驱动），
// 不用 CSS 过渡：暂停时它们跟着停，自动化脚本 advance() 推进时结果也是确定的。
// 只有暂停菜单和长卷（游戏暂停时才出现）用 CSS 过渡，按真实时间走。

import { clamp, smoothstep } from '../core/math'

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  parent?: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  parent?.appendChild(e)
  return e
}

/** 一个 0..1 的量，按给定时长线性地走向目标；读 eased 得到平滑过的值 */
export class Fader {
  v = 0
  target = 0
  /** 走完 0→1 需要的秒数 */
  inTime: number
  outTime: number

  constructor(inTime = 0.6, outTime = inTime) {
    this.inTime = inTime
    this.outTime = outTime
  }

  set(target: number, inTime?: number, outTime?: number): void {
    this.target = target
    if (inTime !== undefined) this.inTime = inTime
    if (outTime !== undefined) this.outTime = outTime
  }

  /** 立即到位 */
  snap(v: number): void {
    this.v = this.target = v
  }

  update(dt: number): number {
    const d = this.target - this.v
    if (d > 0) this.v = Math.min(this.target, this.v + dt / Math.max(1e-3, this.inTime))
    else if (d < 0) this.v = Math.max(this.target, this.v - dt / Math.max(1e-3, this.outTime))
    return this.eased
  }

  get eased(): number {
    return smoothstep(0, 1, this.v)
  }

  get busy(): boolean {
    return this.v !== this.target
  }
}

/**
 * 逐字浮现的一行（或一列）字：像笔一个字一个字写上去，墨先洇开再收紧。
 * reveal(p) 的 p 从 0 到 1；淡出用整体的 opacity。
 */
export class InkText {
  readonly root: HTMLElement
  private chars: HTMLSpanElement[] = []
  private last = -1

  constructor(cls: string, parent: HTMLElement, text = '') {
    this.root = el('div', `lb-inktext ${cls}`, parent)
    this.setText(text)
  }

  setText(text: string): void {
    this.root.textContent = ''
    this.chars = []
    for (const ch of Array.from(text)) {
      const s = el('span', 'lb-ch', this.root, ch)
      // 标点不占“写”的时间，但也跟着浮现
      this.chars.push(s)
    }
    this.last = -1
    this.reveal(0)
  }

  /** p：0 = 还没写，1 = 全部写完。soft 是每个字从淡到浓所占的“字数” */
  reveal(p: number, soft = 2.2): void {
    p = clamp(p, 0, 1)
    if (Math.abs(p - this.last) < 1e-4) return
    this.last = p
    const n = this.chars.length
    const head = p * (n + soft)
    for (let i = 0; i < n; i++) {
      const k = smoothstep(0, 1, clamp((head - i) / soft, 0, 1))
      const s = this.chars[i].style
      s.opacity = k.toFixed(3)
      // 墨落在绢上先洇一下：刚出现时略虚，写定后清楚
      s.filter = k > 0.995 ? '' : `blur(${((1 - k) * 0.12).toFixed(3)}em)`
    }
  }

  set opacity(v: number) {
    this.root.style.opacity = v.toFixed(3)
  }
}

/** 0..1 的分段：在 [a,b] 之间从 0 走到 1 */
export function seg(t: number, a: number, b: number): number {
  return clamp((t - a) / (b - a), 0, 1)
}
