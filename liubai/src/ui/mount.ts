// 装裱：坐下来的时候，活的画面被裱成一幅画——团扇、立轴、手卷、册页。
//
// 画心就是游戏画面本身（下面的画布照常在画）：这里只在它四周铺上裱料——绫、隔水、惊燕、天杆地轴、
// 扇框扇柄、册页的对开——再往外是素绢（世界在画框外化成留白）。
// 裱料从屏幕四边往里收拢，像展卷那样合上来（按游戏时间走：暂停时停、自动化推进时确定）。
//
// 题字竖写在画心的留白角上（册页写在对开的那一页上，即“对题”），钤印落在题字的末行下面。
// 画心的大小只由屏幕的高决定（宽不够时才按宽收），所以画面在 16:9、16:10、21:9 下装进去的内容一样；
// 镜头的视角由 seats.ts 按画心算（见 mountWindow / paintingFov）。

import { clamp, smootherstep, smoothstep } from '../core/math'
import { sealSvg } from './seal'
import { CINNABAR } from './theme'
import { el, InkText } from './util'
import './mount.css'

export type MountFormat = 'fan' | 'hanging' | 'handscroll' | 'album'

/** 画心在屏幕上的位置（CSS 像素）。round = 团扇的圆 */
export interface MountWindow {
  x: number
  y: number
  w: number
  h: number
  round: boolean
}

/**
 * 题字的位置：靠哪一边、离上沿多远（画心高的比例）、离那一边多远（画心宽的比例）。
 * out：不写在画里，写在画外——团扇写在扇旁的素绢上，手卷写在卷首那一段绫上（inset 不用）。
 * 册页永远写在对开的那一页上（对题），这几项都不用。
 */
export interface InscriptionPlace {
  side: 'left' | 'right'
  top: number
  inset: number
  out?: boolean
}

export interface MountSpec {
  format: MountFormat
  /** 题字：每一项是竖写的一行（从右往左排） */
  lines: string[]
  place: InscriptionPlace
  /** 闲章的印文（两个字） */
  seal: string
  /** 印泥：有没有朱砂（没有就是墨印） */
  red: boolean
}

/** 合拢、打开用的秒数 */
export const MOUNT_CLOSE_S = 2.4
export const MOUNT_OPEN_S = 1.25

/** 每种裱法的画心：按屏幕的高（vh）定，宽不够时按宽收 */
export function mountWindow(format: MountFormat, W: number, H: number): MountWindow {
  const u = H / 100
  switch (format) {
    case 'hanging': {
      // 立轴：画心 1:1.95，上面留天头、下面留地头
      let h = 64 * u
      let w = h / 1.95
      if (w > W * 0.6) {
        w = W * 0.6
        h = w * 1.95
      }
      return { x: (W - w) / 2, y: H * 0.5 - h * 0.5 + 1.2 * u, w, h, round: false }
    }
    case 'fan': {
      // 团扇：圆，略偏上（下面要留扇柄）
      const d = Math.min(74 * u, W * 0.8)
      return { x: (W - d) / 2, y: 47 * u - d / 2, w: d, h: d, round: true }
    }
    case 'handscroll': {
      // 手卷：一条长的画心，约 1:3；左边（卷首那头）留一段绫写题
      const h = Math.min(44 * u, (W * 0.74) / 3)
      const w = h * 3
      return { x: (W - w) / 2 + 6 * u, y: (H - h) / 2, w, h, round: false }
    }
    case 'album': {
      // 册页：对开的两页，右页是画，左页是题
      let h = 60 * u
      let w = h * 0.92
      const total = 2 * (w + 12 * u)
      if (total > W * 0.94) {
        const k = (W * 0.94) / total
        w *= k
        h *= k
      }
      const leafW = w + 12 * u
      return { x: W / 2 + (leafW - w) / 2, y: (H - h) / 2, w, h, round: false }
    }
  }
}

/** 画心的竖直视角（度）为 F 时，整个屏幕要用的相机视角 */
export function cameraFovFor(F: number, win: MountWindow, H: number): number {
  const t = Math.tan((F * Math.PI) / 360) / (win.h / H)
  return (Math.atan(t) * 360) / Math.PI
}

// ───────────────────────────── 画路径 ─────────────────────────────

/** 圆角矩形（顺时针）的 path 片段 */
function rr(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  const f = (n: number) => n.toFixed(1)
  if (r < 0.5) return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`
  return (
    `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}` +
    `V${f(y + h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}` +
    `H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}` +
    `V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`
  )
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
  r: number
}

const lerpRect = (a: Rect, b: Rect, k: number): Rect => ({
  x: a.x + (b.x - a.x) * k,
  y: a.y + (b.y - a.y) * k,
  w: a.w + (b.w - a.w) * k,
  h: a.h + (b.h - a.h) * k,
  r: a.r + (b.r - a.r) * k,
})

/** 裱好之后，画心外各处裱料的尺寸（vh）：上、下、左、右 */
const MARGIN: Record<MountFormat, [number, number, number, number]> = {
  hanging: [15.5, 8.4, 2.6, 2.6],
  fan: [1.15, 1.15, 1.15, 1.15],
  handscroll: [3.4, 3.4, 17, 5.2],
  album: [6, 6, 6, 6],
}

export class Mount {
  private root: HTMLDivElement
  private wall: HTMLDivElement
  private ling: HTMLDivElement
  private gsTop: HTMLDivElement
  private gsBot: HTMLDivElement
  private line: HTMLDivElement
  private jy: HTMLDivElement[] = []
  private rodTop: HTMLDivElement
  private rodBot: HTMLDivElement
  private rollL: HTMLDivElement
  private rodR: HTMLDivElement
  private handle: HTMLDivElement
  private leafL: HTMLDivElement
  private leafR: HTMLDivElement
  private fold: HTMLDivElement
  private verse: HTMLDivElement
  private cols: InkText[] = []
  private sealEl: HTMLDivElement
  private sealGhost: HTMLDivElement
  private foot: HTMLDivElement

  private spec: MountSpec | null = null
  /** 合拢的进度 0..1 */
  private u = 0
  /** +1 合拢中，-1 打开中，0 停着 */
  private dir = 0
  private win: MountWindow = { x: 0, y: 0, w: 1, h: 1, round: false }
  private W = 1
  private H = 1
  /** 题字：开始写的时刻（相对 open），每行的写法 */
  private t = 0
  private writes: { col: number; at: number; dur: number }[] = []
  private sealAt = -1
  private footT = -1
  private dirty = true
  private textDirty = true

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-mount', parent)
    this.wall = el('div', 'lb-mount-wall', this.root)
    this.leafL = el('div', 'lb-mount-leaf lb-mount-leaf-l', this.root)
    this.leafR = el('div', 'lb-mount-leaf lb-mount-leaf-r', this.root)
    this.fold = el('div', 'lb-mount-fold', this.root)
    this.ling = el('div', 'lb-mount-ling', this.root)
    this.gsTop = el('div', 'lb-mount-gs lb-mount-gs-top', this.root)
    this.gsBot = el('div', 'lb-mount-gs', this.root)
    this.line = el('div', 'lb-mount-line', this.root)
    for (let i = 0; i < 2; i++) this.jy.push(el('div', 'lb-mount-jy', this.root))
    this.rodTop = el('div', 'lb-mount-rod lb-mount-rod-top', this.root)
    this.rodBot = el('div', 'lb-mount-rod lb-mount-rod-bot', this.root)
    this.rollL = el('div', 'lb-mount-roll', this.root)
    this.rodR = el('div', 'lb-mount-rod lb-mount-rod-r', this.root)
    this.handle = el('div', 'lb-mount-handle', this.root)
    this.verse = el('div', 'lb-mount-verse', this.root)
    this.sealGhost = el('div', 'lb-mount-seal lb-mount-seal-ghost', this.root)
    this.sealEl = el('div', 'lb-mount-seal', this.root)
    this.foot = el('div', 'lb-mount-foot', this.root)
    this.root.style.display = 'none'
  }

  /** 正在裱着（合拢中、合好了、或正在打开） */
  get visible(): boolean {
    return this.root.style.display !== 'none'
  }

  /** 合好了 */
  get closed(): boolean {
    return this.dir >= 0 && this.u >= 1
  }

  /** 画心的位置（合好之后的） */
  get window(): MountWindow {
    return this.win
  }

  /** 起身的提示用的键名 */
  setFoot(html: string): void {
    this.foot.innerHTML = html
  }

  /** 开始裱：裱料从四边合拢过来 */
  open(spec: MountSpec): void {
    this.spec = spec
    this.root.className = `lb-mount lb-mount-${spec.format}`
    this.root.style.display = ''
    this.u = 0
    this.dir = 1
    this.t = 0
    this.writes = []
    this.sealAt = -1
    this.footT = -1
    this.verse.textContent = ''
    this.cols = spec.lines.map((l) => new InkText('lb-mount-col lb-vert', this.verse, l))
    this.sealEl.innerHTML = sealSvg(spec.seal, { kind: 'bai', tall: true, color: this.sealColor() })
    this.sealGhost.innerHTML = this.sealEl.innerHTML
    this.sealEl.style.opacity = '0'
    this.sealGhost.style.opacity = '0'
    this.foot.style.opacity = '0'
    this.dirty = true
    this.textDirty = true
    this.layout()
  }

  /** 题字：从现在起 delay 秒后，一行一行写上去；返回写完的时刻（相对现在） */
  inscribe(delay = 0): number {
    let at = this.t + delay
    for (let i = 0; i < this.cols.length; i++) {
      if (this.writes.some((w) => w.col === i)) continue
      const n = Array.from(this.spec?.lines[i] ?? '').length
      const dur = 0.5 + n * 0.24
      this.writes.push({ col: i, at, dur })
      at += dur + 0.35
    }
    return at - this.t
  }

  /** 添一行（某个时辰、某种天气来了） */
  addLine(text: string): number {
    if (!this.spec) return 0
    this.spec.lines.push(text)
    this.cols.push(new InkText('lb-mount-col lb-mount-col-later lb-vert', this.verse, text))
    this.dirty = true
    this.textDirty = true
    this.layout()
    return this.inscribe(0.2)
  }

  /** 钤印：0.12 秒按下去 */
  stamp(): void {
    if (!this.spec) return
    this.sealEl.innerHTML = sealSvg(this.spec.seal, { kind: 'bai', tall: true, color: this.sealColor() })
    this.sealGhost.innerHTML = this.sealEl.innerHTML
    this.sealAt = this.t
  }

  /** 印泥变了（坐着的时候不会，但留着口子） */
  private sealColor(): string {
    if (!this.spec) return 'var(--ui-seal)'
    if (this.spec.red) return CINNABAR
    // 墨印：画心里的跟着画走（夜里是银线色），画外的绫、绢、册页的纸上永远是墨
    const f = this.spec.format
    const out = f === 'album' || (!!this.spec.place.out && (f === 'fan' || f === 'handscroll'))
    return out ? '#1e1a18' : 'var(--ui-seal)'
  }

  /** 起身：裱料退回四边 */
  close(): void {
    if (!this.spec || this.dir < 0) return
    this.dir = -1
  }

  /** 立刻收起（过场被打断） */
  hide(): void {
    this.dir = 0
    this.u = 0
    this.spec = null
    this.root.style.display = 'none'
  }

  resize(): void {
    this.dirty = true
    this.textDirty = true
    if (this.visible) this.layout()
  }

  update(dt: number): void {
    if (!this.spec) return
    this.t += dt
    const was = this.u
    if (this.dir > 0) this.u = Math.min(1, this.u + dt / MOUNT_CLOSE_S)
    else if (this.dir < 0) this.u = Math.max(0, this.u - dt / MOUNT_OPEN_S)
    if (this.u !== was) this.dirty = true
    if (this.dir < 0 && this.u <= 0) {
      this.hide()
      return
    }
    if (this.dirty) this.layout()

    // 题字：一字一字写出来
    for (const w of this.writes) this.cols[w.col]?.reveal(clamp((this.t - w.at) / w.dur, 0, 1), 1.8)
    // 打开时字和印跟着裱料一起淡去
    const fadeOut = this.dir < 0 ? smoothstep(0.35, 0.9, this.u) : 1
    this.verse.style.opacity = fadeOut.toFixed(3)

    // 钤印：先重重按下（放大一点、半透明），0.12 秒落定；印泥往外洇一圈淡影，随即收住
    if (this.sealAt >= 0) {
      const k = clamp((this.t - this.sealAt) / 0.12, 0, 1)
      const e = 1 - (1 - k) * (1 - k)
      const s = 1.32 - 0.32 * e
      this.sealEl.style.opacity = (Math.min(1, k * 1.6) * fadeOut).toFixed(3)
      this.sealEl.style.transform = `translate(-50%, 0) rotate(-2deg) scale(${s.toFixed(3)})`
      const g = clamp((this.t - this.sealAt - 0.06) / 0.9, 0, 1)
      this.sealGhost.style.opacity = (0.32 * Math.sin(Math.PI * Math.min(1, g * 1.4)) * fadeOut).toFixed(3)
      this.sealGhost.style.transform = `translate(-50%, 0) rotate(-2deg) scale(${(1.02 + 0.1 * g).toFixed(3)})`
    }

    // 起身的提示：合好、题完以后出来一会儿，再淡下去
    if (this.footT < 0 && this.closed && this.writes.length) this.footT = 0
    if (this.footT >= 0) {
      this.footT += dt
      const a = smoothstep(0, 1.2, this.footT) * (1 - smoothstep(9, 11, this.footT)) * (this.dir < 0 ? 0 : 1)
      this.foot.style.opacity = (a * 0.85).toFixed(3)
    }
  }

  // ───────────────────────────── 排版 ─────────────────────────────

  private layout(): void {
    const spec = this.spec
    if (!spec) return
    this.dirty = false
    const W = (this.W = Math.max(1, window.innerWidth))
    const H = (this.H = Math.max(1, window.innerHeight))
    const u = H / 100
    const f = spec.format
    const win = (this.win = mountWindow(f, W, H))
    const [mt, mb, ml, mr] = MARGIN[f].map((m) => m * u)

    // 合拢的进度：合上时先快后慢（像手把卷子推过去），打开时先慢后快
    const k = this.dir < 0 ? smoothstep(0, 1, this.u) : smootherstep(0, 1, this.u)
    // 起点：画心就是整个屏幕再往外一点，裱料全在屏幕外面
    const pad = 2 * u
    const from: Rect = { x: -ml - pad, y: -mt - pad, w: W + ml + mr + 2 * pad, h: H + mt + mb + 2 * pad, r: 0 }
    const to: Rect = { x: win.x, y: win.y, w: win.w, h: win.h, r: win.round ? win.w / 2 : 0 }
    // 团扇：从方的变成圆的
    if (win.round) from.r = 0
    const w = lerpRect(from, to, k)
    const outer: Rect = { x: w.x - ml, y: w.y - mt, w: w.w + ml + mr, h: w.h + mt + mb, r: win.round ? w.r + ml : 0 }

    const screen = `M0 0H${W}V${H}H0Z`
    const outerP = rr(outer.x, outer.y, outer.w, outer.h, outer.r)
    const innerP = rr(w.x, w.y, w.w, w.h, w.r)
    const px = (n: number) => `${n.toFixed(1)}px`
    const place = (e: HTMLElement, x: number, y: number, ww: number, hh: number) => {
      e.style.left = px(x)
      e.style.top = px(y)
      e.style.width = px(Math.max(0, ww))
      e.style.height = px(Math.max(0, hh))
    }

    // 素绢：画框以外（册页：整本册子以外）
    let hole = outerP
    if (f === 'album') {
      const leafW = win.w + 12 * u
      const bookX = w.x - (leafW - w.w) / 2 - leafW
      const bookY = w.y - mt
      const bookW = leafW * 2
      const bookH = w.h + mt + mb
      hole = rr(bookX, bookY, bookW, bookH, 0.4 * u)
      place(this.leafL, bookX, bookY, leafW, bookH)
      place(this.leafR, bookX + leafW, bookY, leafW, bookH)
      // 右页的画心要挖空（下面是活的画）
      const lx = bookX + leafW
      this.leafR.style.clipPath = `path(evenodd, '${rr(0, 0, leafW, bookH, 0)} ${rr(w.x - lx, w.y - bookY, w.w, w.h, 0)}')`
      place(this.fold, bookX + leafW - 0.5 * u, bookY, 1 * u, bookH)
    }
    // 素绢的透明度：合到一半时才浓起来（画外的世界慢慢化成留白）
    this.wall.style.clipPath = `path(evenodd, '${screen} ${hole}')`
    this.wall.style.opacity = smoothstep(0.1, 0.85, k).toFixed(3)

    // 绫：画心外一圈
    this.ling.style.clipPath = `path(evenodd, '${outerP} ${innerP}')`
    this.ling.style.backgroundPosition = `${px(outer.x)} ${px(outer.y)}`

    // 画心边上一道细线（局条）
    place(this.line, w.x, w.y, w.w, w.h)
    this.line.style.borderRadius = win.round ? '50%' : '0'

    // 立轴：隔水、惊燕、天杆、地轴
    if (f === 'hanging') {
      const gs = 1.7 * u
      place(this.gsTop, outer.x, w.y - gs, outer.w, gs)
      place(this.gsBot, outer.x, w.y + w.h, outer.w, gs)
      const jw = Math.max(3, 0.85 * u)
      const jh = (mt - gs) * 0.78
      for (let i = 0; i < 2; i++) place(this.jy[i], outer.x + outer.w * (i ? 0.7 : 0.3) - jw / 2, outer.y, jw, jh)
      const rh = 1.1 * u
      place(this.rodTop, outer.x - 0.6 * u, outer.y - rh * 0.6, outer.w + 1.2 * u, rh)
      const bh = 1.9 * u
      place(this.rodBot, outer.x - 2.4 * u, outer.y + outer.h - bh * 0.35, outer.w + 4.8 * u, bh)
    }
    // 手卷：左边是还卷着的一大卷，右边是天杆
    if (f === 'handscroll') {
      const rw = 3.2 * u
      place(this.rollL, outer.x - rw * 0.75, outer.y - 1.2 * u, rw, outer.h + 2.4 * u)
      const tw = 1.0 * u
      place(this.rodR, outer.x + outer.w - tw * 0.4, outer.y - 0.3 * u, tw, outer.h + 0.6 * u)
      place(this.gsTop, outer.x + outer.w - mr * 0.62, outer.y, mr * 0.62 - tw * 0.4, outer.h)
    }
    // 团扇：扇柄从圆框下沿伸出来
    if (f === 'fan') {
      const hw = 1.15 * u
      const top = outer.y + outer.h - 1.2 * u
      place(this.handle, w.x + w.w / 2 - hw / 2, top, hw, Math.max(0, H - top + 4 * u) * (0.35 + 0.65 * k))
    }

    if (this.textDirty) this.placeText(to)

    this.foot.style.top = px(Math.min(H - 4 * u, outer.y + outer.h + (f === 'hanging' ? 3.6 : 3.2) * u))
  }

  /** 题字与印的位置（只在打开、改尺寸、添行时排一次）：画心里的留白角（册页在左页），一行行从右往左排 */
  private placeText(to: Rect): void {
    const spec = this.spec
    if (!spec) return
    this.textDirty = false
    const W = this.W
    const u = this.H / 100
    const f = spec.format
    const win = this.win
    const px = (n: number) => `${n.toFixed(1)}px`
    const fs = (f === 'handscroll' ? 2.9 : f === 'fan' ? 2.85 : f === 'hanging' ? 2.65 : 3.1) * u
    this.verse.style.fontSize = px(fs)
    const vt = to.y + to.h * spec.place.top
    let vx: number
    const out = f === 'album' || (!!spec.place.out && (f === 'fan' || f === 'handscroll'))
    this.verse.classList.toggle('lb-mount-verse-out', out)
    if (f === 'album') {
      // 对题：左页的中间偏右，从上往下
      const leafW = win.w + 12 * u
      vx = to.x - (leafW - to.w) / 2 - leafW * 0.36
      this.verse.style.left = 'auto'
      this.verse.style.right = px(W - vx)
    } else if (out && f === 'fan') {
      // 团扇：题在扇旁的素绢上，离扇框一指宽
      const gap = MARGIN.fan[spec.place.side === 'right' ? 3 : 2] * u + 3.2 * u
      if (spec.place.side === 'right') {
        this.verse.style.right = 'auto'
        this.verse.style.left = px(to.x + to.w + gap)
      } else {
        this.verse.style.left = 'auto'
        this.verse.style.right = px(W - (to.x - gap))
      }
    } else if (out && f === 'handscroll') {
      // 手卷：题在卷首那一段绫上，靠着画心
      const ml = MARGIN.handscroll[2] * u
      this.verse.style.left = 'auto'
      this.verse.style.right = px(W - (to.x - ml * 0.3))
    } else if (spec.place.side === 'right') {
      vx = to.x + to.w * (1 - spec.place.inset)
      this.verse.style.left = 'auto'
      this.verse.style.right = px(W - vx)
    } else {
      vx = to.x + to.w * spec.place.inset
      this.verse.style.right = 'auto'
      this.verse.style.left = px(vx)
    }
    this.verse.style.top = px(f === 'album' ? to.y + to.h * 0.12 : vt)
    // 印：落在题字最后一行（最左边那一行）的下面
    this.placeSeal()
  }

  /** 印的位置要等字排好了才知道：放在最左一行的末尾下面 */
  private placeSeal(): void {
    const spec = this.spec
    if (!spec || !this.cols.length) return
    const u = this.H / 100
    // 量最左一行（不算后添的）：它的左右与下沿
    const n = Math.max(1, spec.lines.length - this.verse.querySelectorAll('.lb-mount-col-later').length)
    const last = this.cols[n - 1].root.getBoundingClientRect()
    const vr = this.verse.getBoundingClientRect()
    if (!last.width || !vr.width) return
    const size = (spec.format === 'handscroll' ? 2.5 : 2.7) * u
    const cx = last.left + last.width / 2
    const y = last.bottom + 0.6 * u
    for (const e of [this.sealEl, this.sealGhost]) {
      e.style.width = `${size.toFixed(1)}px`
      e.style.left = `${cx.toFixed(1)}px`
      e.style.top = `${y.toFixed(1)}px`
    }
  }
}
