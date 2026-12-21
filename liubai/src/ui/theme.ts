// 界面的颜色跟着画走：白天是绢上的墨，夜里是磁青纸上的银线（得了泥金之后是金线）。
// 每帧算一次，变了才写进 CSS 变量（--ui-*），各处样式只引用这些变量。
// 颜色取自 render/glsl.ts 的调色板（SILK、INK、PAPER_NIGHT、C_SILVER、C_GOLD_BRIGHT、C_CINNABAR）。

import { lerp } from '../core/math'
import type { Game } from '../core/types'

type RGB = [number, number, number]

const INK: RGB = [30, 26, 24]
const INK_WARM: RGB = [60, 48, 39]
const SILK_LIGHT: RGB = [236, 225, 195]
const SILK: RGB = [222, 207, 170]
const NIGHT_PAPER: RGB = [17, 24, 47]
const NIGHT_PAPER_LIGHT: RGB = [28, 38, 67]
const SILVER: RGB = [196, 204, 216]
const GOLD_BRIGHT: RGB = [244, 216, 138]
export const CINNABAR = '#ba392a'

const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
const trip = (c: RGB) => `${Math.round(c[0])} ${Math.round(c[1])} ${Math.round(c[2])}`

export class Theme {
  /** 当前的“墨色”（夜里是银/金），rgb 三元组，给画布绘制用 */
  ink: RGB = [...INK]
  night = 0
  gold = false
  red = false
  private root: HTMLElement
  private key = ''

  constructor(root: HTMLElement) {
    this.root = root
  }

  update(g: Game): void {
    const night = g.env?.night ?? 0
    const gold = !!g.pigments?.has('gold')
    const red = !!g.pigments?.has('red')
    const key = `${night.toFixed(2)}|${gold}|${red}`
    if (key === this.key) return
    this.key = key
    this.night = night
    this.gold = gold
    this.red = red
    const line = gold ? GOLD_BRIGHT : SILVER
    // 夜里的字比白天的墨淡一些就够了：银线在青纸上本来就醒目
    const ink = mix(INK, line, night)
    const inkWarm = mix(INK_WARM, line, night * 0.85)
    const mist = mix(SILK_LIGHT, NIGHT_PAPER_LIGHT, night)
    const paper = mix(SILK, NIGHT_PAPER, night)
    this.ink = ink
    const s = this.root.style
    s.setProperty('--ui-ink', trip(ink))
    s.setProperty('--ui-ink-warm', trip(inkWarm))
    s.setProperty('--ui-mist', trip(mist))
    s.setProperty('--ui-paper', trip(paper))
    // 印：没有朱砂时是一方墨印（只勾边），得了朱砂才是红的——一个小玩笑
    s.setProperty('--ui-seal', red ? CINNABAR : `rgb(${trip(ink)})`)
    this.root.classList.toggle('lb-night', night > 0.5)
    this.root.classList.toggle('lb-has-red', red)
  }
}
