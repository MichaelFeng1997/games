// 形与墨：和气的那一横同一支笔。画面平时什么都没有——
//   · 形是气的一横左边补的一竖：满的时候不在；挨了打，这一竖就出现。它立在那一横的高度上（收笔落在横的中线），
//     少了是起笔往下落、整笔变短，越少越干、越淡；刚失去的那一截在它上头留一道淡影，半秒多才干掉（看得出这一下
//     削了多少）；回满了停一停再淡去。（起先是起笔钉在上头、收笔往上缩：形少的时候那一点悬在半空，
//     像一滴溅上去的墨，锁定时又正落在人的腿上——后来改成落底。）
//   · 墨画在笔尖上（不分格）：竖的左边一支笔，笔头朝下，墨从笔尖往上蓄——满是焦黑，空了只剩枯白的笔毫；
//     墨不够蓄满一笔重的（20）时笔尖散开。笔湿了（打赢墨猪，state.inkUnlocked）以后才有；
//     墨满、又没在打，就不在。
//   · 锁定：锁着的那只疵头上点一个小小的“点”（、），看不见它时淡一半。
// 不画数字，不画框，不变红。颜色跟着 theme（白天墨，夜里银/金）。

import * as THREE from 'three'
import { clamp, hash2, smoothstep } from '../core/math'
import type { Game, PlayerState } from '../core/types'
import { el, Fader } from './util'
import { lockPointOf } from '../player/lock'

/** 与 qi.ts 相同：100 点气对应的长度（屏宽的比例）、笔画粗细（屏高的比例） */
const QI_LEN_PER_100 = 0.15
const THICK = 0.0125
/**
 * 100 点形对应的竖长（屏高的比例）。锁定时人的脚常落在画面下沿，竖太长会压在腿上；
 * 太短（试过 0.085）又读不成一竖：一挨打只剩一颗墨点，和地上的草、坠下的墨滴混在一起
 */
const LEN_PER_100 = 0.12
/** 竖离气的起笔多远（笔画粗细的倍数） */
const GAP = 0.6
/** 笔和竖之间隔多远（笔画粗细的倍数） */
const BRUSH_GAP = 0.2
/** 一笔重的蓄满要多少墨：不够时笔尖散开 */
const INK_FULL_HEAVY = 20

type RGB = [number, number, number]

export class VitalHud {
  readonly root: HTMLDivElement
  private shu: VStroke
  private brush: HTMLCanvasElement
  private bctx: CanvasRenderingContext2D
  private fadeShu = new Fader(0.25, 0.9)
  private fadeInk = new Fader(0.3, 1.1)
  private vw = 1
  private vh = 1
  private dpr = 1
  /** 形：上限（排版用的）、显示用的比例（平滑）、淡影 */
  private layMax = -1
  private shown = 1
  private ghost = 1
  private ghostA = 0
  private fullFor = 10
  private lastHp = -1
  private shudder = 0
  private t = 0
  /** 上一次画的（变了才重画） */
  private kEnd = -1
  private kGhost = -1
  private kTone = -1
  private kInk: RGB | null = null
  private kR = -1
  /** 墨 */
  private inkShown = 1
  private inkActiveFor = 10
  private lastInk = -1
  private kBrush = -1
  private kBrushR = -1
  private kSplay = -1
  private bW = 1
  private bH = 1
  private shownA = -1
  private shownB = -1
  private shownX = ''

  constructor(parent: HTMLElement, g: Game) {
    this.root = el('div', 'lb-vital', parent)
    this.brush = el('canvas', 'lb-vital-brush', this.root)
    this.bctx = this.brush.getContext('2d')!
    this.shu = new VStroke(this.root, 'lb-vital-shu')
    this.root.style.opacity = '1'
    this.shu.canvas.style.opacity = '0'
    this.brush.style.opacity = '0'
    g.events.on('player:hurt', (e) => {
      if (e.amount > 0) this.shudder = 0.2
    })
    this.resize()
  }

  resize(): void {
    this.vw = Math.max(1, window.innerWidth)
    this.vh = Math.max(1, window.innerHeight)
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    this.layMax = -1
    const T = THICK * this.vh
    // 笔头：宽 2.6 T，高 6 T
    this.bW = Math.round(T * 2.6 * this.dpr)
    this.bH = Math.round(T * 6.2 * this.dpr)
    this.brush.width = this.bW
    this.brush.height = this.bH
    this.brush.style.width = `${(this.bW / this.dpr).toFixed(1)}px`
    this.brush.style.height = `${(this.bH / this.dpr).toFixed(1)}px`
    this.kBrush = -1
  }

  /** 气的一横此刻起笔在哪儿（CSS 像素，离屏左） */
  private qiLeft(s: PlayerState): number {
    const len = QI_LEN_PER_100 * (s.staminaMax / 100) * this.vw
    return this.vw / 2 - len / 2
  }

  update(dt: number, g: Game, s: PlayerState, ink: RGB, allow: boolean): void {
    this.t += dt
    const T = THICK * this.vh
    const hpMax = Math.max(1, s.hpMax)
    if (hpMax !== this.layMax) {
      this.layMax = hpMax
      this.shu.layout(T, LEN_PER_100 * (hpMax / 100) * this.vh)
      this.kEnd = -1
    }

    // —— 形 ——
    const cur = clamp(s.hp / hpMax, 0, 1)
    if (this.lastHp < 0) {
      this.shown = cur
      this.ghost = cur
    }
    if (cur < this.shown - 1e-4) {
      // 挨了一下：淡影从原来的长度起，留一会儿再干掉
      this.ghost = Math.max(this.ghost, this.shown)
      this.ghostA = 1
      this.shown = cur
    } else this.shown += (cur - this.shown) * (1 - Math.exp(-6 * dt))
    if (this.ghostA > 0) {
      this.ghostA = Math.max(0, this.ghostA - dt / 0.75)
      if (this.ghostA <= 0) this.ghost = this.shown
    } else this.ghost = this.shown
    this.lastHp = s.hp
    const full = cur >= 0.999
    this.fullFor = full ? this.fullFor + dt : 0
    this.fadeShu.set(allow && (!full || this.fullFor < 1.1 || this.ghostA > 0) ? 1 : 0)
    const aS = this.fadeShu.update(dt)

    // —— 墨 ——
    const inkK = s.inkMax > 0 ? clamp(s.ink / s.inkMax, 0, 1) : 0
    const inkFull = inkK >= 0.995
    const engaged = !!g.combat?.engaged
    if (this.lastInk >= 0 && Math.abs(s.ink - this.lastInk) > 0.05) this.inkActiveFor = 0
    else this.inkActiveFor += dt
    this.lastInk = s.ink
    this.inkShown += (inkK - this.inkShown) * (1 - Math.exp(-7 * dt))
    const inkWant = allow && s.inkUnlocked && (!inkFull || engaged || this.inkActiveFor < 1.5)
    this.fadeInk.set(inkWant ? 1 : 0)
    const aI = this.fadeInk.update(dt)

    // —— 位置：竖在气的起笔左边，底与那一横的中线齐 ——
    if (aS > 0 || aI > 0) {
      const left = this.qiLeft(s) - GAP * T - this.shu.W / this.dpr - this.bW / this.dpr - BRUSH_GAP * T
      let sx = 0
      if (this.shudder > 0) {
        this.shudder = Math.max(0, this.shudder - dt)
        sx = Math.round(Math.sin(this.t * 63) * 1.4 * (this.shudder / 0.2) * 10) / 10
      }
      const pos = `${(left + sx).toFixed(1)}px`
      if (pos !== this.shownX) {
        this.shownX = pos
        this.root.style.left = pos
      }
    }
    if (Math.abs(aS - this.shownA) >= 0.0005 || (aS <= 0) !== (this.shownA <= 0)) {
      this.shownA = aS
      this.shu.canvas.style.opacity = aS.toFixed(3)
    }
    if (Math.abs(aI - this.shownB) >= 0.0005 || (aI <= 0) !== (this.shownB <= 0)) {
      this.shownB = aI
      this.brush.style.opacity = aI.toFixed(3)
    }

    if (aS > 0) this.drawShu(ink)
    if (aI > 0) this.drawBrush(ink)
  }

  private drawShu(ink: RGB): void {
    const end = this.shown
    // 越少越淡：满的时候是焦墨，到底只剩七成的浓
    const tone = 0.72 + 0.28 * smoothstep(0.05, 0.6, end)
    const px = 1 / Math.max(1, this.shu.H)
    if (
      Math.abs(end - this.kEnd) < px &&
      Math.abs(this.ghostA - this.kGhost) < 0.02 &&
      Math.abs(tone - this.kTone) < 0.01 &&
      (ink === this.kInk || ink[0] === this.kR)
    )
      return
    this.kEnd = end
    this.kGhost = this.ghostA
    this.kTone = tone
    this.kInk = ink
    this.kR = ink[0]
    // 越少越干：尾巴先起飞白，形快尽时整笔都是枯笔的丝
    const dryAmt = 0.08 + 0.52 * Math.pow(1 - end, 0.8)
    const dryLen = 0.25 + 0.6 * (1 - end)
    this.shu.draw(
      {
        end,
        tone,
        needle: true,
        ground: true,
        ghostEnd: this.ghost,
        ghostA: this.ghostA,
        dry: (u) => {
          let z = end > 1e-3 ? (end - u) / (end * dryLen + 0.05) : 0
          z = z < 0 ? 0 : z > 1 ? 1 : z
          return dryAmt * (1 - z * z * (3 - 2 * z))
        },
      },
      ink,
    )
  }

  /**
   * 笔头朝下：一根根笔毫从笔根收到笔尖。墨从笔尖往上蓄（k），蓄到的那一截是焦墨，上面是枯白的毫；
   * 墨不够一笔重的，笔尖散开。上面一小截笔杆。
   */
  private drawBrush(ink: RGB): void {
    const k = Math.round(this.inkShown * 100) / 100
    const splay = Math.round(smoothstep(INK_FULL_HEAVY / 100, 0, this.inkShown) * 20) / 20
    if (k === this.kBrush && ink[0] === this.kBrushR && splay === this.kSplay) return
    this.kBrush = k
    this.kBrushR = ink[0]
    this.kSplay = splay
    const c = this.bctx
    const W = this.bW
    const H = this.bH
    c.clearRect(0, 0, W, H)
    const T = H / 6.2
    const cx = W * 0.5
    const rootY = T * 1.5
    const bellyY = T * 2.9
    const tipY = H - T * 0.35
    const col = `${ink[0]}, ${ink[1]}, ${ink[2]}`
    // 笔杆：一笔淡墨
    c.fillStyle = `rgba(${col}, 0.55)`
    c.beginPath()
    c.moveTo(cx - T * 0.13, 0)
    c.lineTo(cx + T * 0.13, 0)
    c.lineTo(cx + T * 0.19, rootY)
    c.lineTo(cx - T * 0.19, rootY)
    c.closePath()
    c.fill()
    // 笔毫：一根根从笔根到笔尖
    const N = 11
    const level = tipY - k * (tipY - rootY)
    const strand = (i: number, wet: boolean) => {
      const f = i / (N - 1) - 0.5
      const jit = Math.sin(i * 12.9898) * 0.5
      const x0 = cx + f * T * 0.85
      const xb = cx + f * T * 1.25
      const xt = cx + f * (T * 0.12 + splay * T * 1.1) + jit * splay * T * 0.25
      const yt = tipY - splay * T * (0.3 + 0.4 * Math.abs(jit))
      c.beginPath()
      c.moveTo(x0, rootY)
      c.quadraticCurveTo(xb, bellyY + (tipY - bellyY) * 0.1, xt, yt)
      c.lineWidth = T * (wet ? 0.24 : 0.12)
      c.stroke()
    }
    // 枯的部分：淡淡几丝
    c.save()
    c.beginPath()
    c.rect(0, 0, W, level + T * 0.15)
    c.clip()
    c.strokeStyle = `rgba(${col}, 0.38)`
    c.lineCap = 'round'
    for (let i = 0; i < N; i++) strand(i, false)
    c.restore()
    // 蓄了墨的部分：焦墨（笔肚饱满，用一层填色把毫和毫之间也填上）
    if (k > 0.005) {
      c.save()
      c.beginPath()
      c.rect(0, level, W, H - level)
      c.clip()
      c.fillStyle = `rgba(${col}, 0.92)`
      c.beginPath()
      const sx = splay * T * 0.55
      c.moveTo(cx - T * 0.42, rootY)
      c.quadraticCurveTo(cx - T * 0.68, bellyY + (tipY - bellyY) * 0.1, cx - T * 0.06 - sx, tipY - splay * T * 0.3)
      c.lineTo(cx + T * 0.06 + sx, tipY - splay * T * 0.3)
      c.quadraticCurveTo(cx + T * 0.68, bellyY + (tipY - bellyY) * 0.1, cx + T * 0.42, rootY)
      c.closePath()
      c.fill()
      c.strokeStyle = `rgba(${col}, 0.95)`
      c.lineCap = 'round'
      for (let i = 0; i < N; i++) strand(i, true)
      c.restore()
    }
  }
}

/** 锁定的那只头上的一个“点”（、）：锁上时像蘸墨点下去，换目标时挪过去，看不见它时淡一半 */
export class LockMark {
  private root: HTMLDivElement
  private fade = new Fader(0.12, 0.22)
  private x = 0
  private y = 0
  /** 换目标时从旧位置挪过来的偏移（像素） */
  private ox = 0
  private oy = 0
  private placed = false
  private target: unknown = null
  private dab = 0
  private v = new THREE.Vector3()
  private shown = ''

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-lockmark', parent)
    // 一个侧锋的点：起笔尖、收笔圆
    this.root.innerHTML =
      '<svg viewBox="0 0 20 24" class="lb-lockmark-svg"><path d="M4.2 2.6 C7.6 3.4 13.6 8.2 15.6 13.4 C17.2 17.6 15 21.4 11.4 21.2 C8.4 21 7.4 18 7.6 14.6 C7.8 10.6 6.4 6.4 3.6 3.6 C3.2 3.1 3.5 2.5 4.2 2.6 Z"/></svg>'
    this.root.style.opacity = '0'
  }

  update(dt: number, g: Game, allow: boolean, visible: boolean): void {
    const c = g.combat?.lock ?? null
    const cam = g.camera
    let on = !!c && allow
    if (c) {
      // 头顶上方一点
      const v = lockPointOf(c, this.v)
      v.y = Math.max(v.y, c.pos.y + c.height) + 0.32
      // 渲染时才会更新镜头矩阵；这里在渲染之前，先更新一下（不然差一帧）
      cam.updateMatrixWorld()
      v.project(cam)
      if (v.z > 1 || v.z < -1) on = false
      else {
        const sx = (v.x * 0.5 + 0.5) * window.innerWidth
        const sy = (-v.y * 0.5 + 0.5) * window.innerHeight
        if (c !== this.target || !this.placed) {
          // 新锁上：点下去；换了一只：从原来那只头上挪过去（偏移很快衰减掉，不是跳过去）
          if (this.placed && this.fade.v > 0.01) {
            this.ox = this.x - sx
            this.oy = this.y - sy
          } else this.ox = this.oy = 0
          this.dab = 1
          this.target = c
          this.placed = true
        }
        // 平时紧跟着它（不平滑：镜头转的时候点不能落在后面）
        const k = Math.exp(-18 * dt)
        this.ox *= k
        this.oy *= k
        this.x = sx + this.ox
        this.y = sy + this.oy
      }
    } else this.target = null
    this.fade.set(on ? (visible ? 1 : 0.45) : 0)
    const a = this.fade.update(dt)
    if (a <= 0) {
      this.placed = false
      if (this.shown !== '0') {
        this.shown = '0'
        this.root.style.opacity = '0'
      }
      return
    }
    this.dab = Math.max(0, this.dab - dt / 0.16)
    const sc = 1 + 0.45 * this.dab * this.dab
    const key = `${this.x.toFixed(1)}|${this.y.toFixed(1)}|${a.toFixed(3)}|${sc.toFixed(3)}`
    if (key === this.shown) return
    this.shown = key
    this.root.style.opacity = a.toFixed(3)
    this.root.style.transform = `translate(${this.x.toFixed(1)}px, ${this.y.toFixed(1)}px) translate(-50%, -100%) scale(${sc.toFixed(3)})`
  }
}

// ── VStroke：一笔竖画（形、Boss 题签下的那一笔共用） ─────────────────────────────
// 和气的那一横（qi.ts）是同一支笔、同一种画法——逐像素画在小画布上：起笔藏锋成一个略鼓的圆头
// （笔从左上切入，头微微偏右），行笔有轻重，笔毛一根根含墨多少不同，干了就一根根断开成飞白的丝；
// 收笔出锋（悬针）或圆收（垂露）。
//
// 每一行（沿笔画方向）的粗细、中线只跟长度有关，换了大小才重算；每个像素的噪声也一样。
// draw() 每次给：画到哪儿（end，0..1，从上往下）、每一处有多干（dry(u)）、整体浓淡（tone）、
// 另可加一段“刚失去的”淡影（ghost：end..ghostEnd 之间画得很淡）。每帧不分配。

/** 一维值噪声，周期 256（和 qi.ts 的同法；各自一份，不互相引用） */
const N1 = new Float32Array(257)
{
  for (let i = 0; i < 256; i++) N1[i] = hash2(i, 29, 7)
  N1[256] = N1[0]
}
function n1(x: number): number {
  x = ((x % 256) + 256) % 256
  const i = Math.floor(x)
  const f = x - i
  const s = f * f * (3 - 2 * f)
  return N1[i] + (N1[i + 1] - N1[i]) * s
}
function n2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const a = hash2(ix, iy, seed)
  const b = hash2(ix + 1, iy, seed)
  const c = hash2(ix, iy + 1, seed)
  const d = hash2(ix + 1, iy + 1, seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

const BRISTLES = 15
const BR = new Float32Array(BRISTLES + 1)
for (let i = 0; i <= BRISTLES; i++) BR[i] = 0.42 + 0.58 * hash2(i, 11, 23)

export interface VStrokeDraw {
  /** 笔画到哪儿（0..1，从上往下）；≤ 0 = 不画实笔 */
  end: number
  /** 每一处多干：u = 0 起笔 … 1 这一笔的全长处；0 饱墨，1 枯得只剩几丝 */
  dry: (u: number) => number
  /** 整体浓淡 0..1（乘到不透明度上） */
  tone: number
  /** 刚失去的那一段：end..ghostEnd 画成淡影，ghostA 是它的浓淡（0 = 不画） */
  ghostEnd?: number
  ghostA?: number
  /** 收笔：true = 出锋（悬针），false = 在 end 处圆收（垂露） */
  needle?: boolean
  /**
   * true = 收笔落在全长处（短了是起笔往下挪，整笔立在底上）；false（默认）= 起笔钉在顶上，短了是收笔往上缩。
   * 淡影按它自己的长短同样落底，所以“刚失去的”那一截在实笔的上头。
   */
  ground?: boolean
}

export class VStroke {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private img: ImageData | null = null
  private dpr = 1
  /** 画布（设备像素） */
  W = 2
  H = 2
  /** 笔画粗、全长、起笔处离画布顶多远、中线的 x（设备像素） */
  private T = 1
  private len = 1
  private y0 = 0
  private x0 = 0
  private nA = new Float32Array(0)
  private nB = new Float32Array(0)
  private rowTh = new Float64Array(0)
  private rowCx = new Float64Array(0)
  private rowGap = new Float64Array(0)

  constructor(parent: HTMLElement, cls: string) {
    this.canvas = document.createElement('canvas')
    this.canvas.className = cls
    parent.appendChild(this.canvas)
    this.ctx = this.canvas.getContext('2d')!
  }

  /** 定大小（CSS 像素）：粗 thick、全长 length；画布四周留出余量。notches = 顿笔（节）处（0..1） */
  layout(thick: number, length: number, notches: number[] = []): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    const d = this.dpr
    const cssW = Math.ceil(thick * 3.4)
    const cssH = Math.ceil(length + thick * 1.6)
    this.canvas.style.width = `${cssW}px`
    this.canvas.style.height = `${cssH}px`
    this.W = Math.max(2, Math.round(cssW * d))
    this.H = Math.max(2, Math.round(cssH * d))
    this.canvas.width = this.W
    this.canvas.height = this.H
    this.img = this.ctx.createImageData(this.W, this.H)
    this.T = thick * d
    this.len = length * d
    this.y0 = thick * 0.6 * d
    this.x0 = this.W * 0.46
    const W = this.W
    const H = this.H
    this.nA = new Float32Array(W * H)
    this.nB = new Float32Array(W * H)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        this.nA[y * W + x] = n2((x + 0.5) / (1.4 * d), (y + 0.5) / (1.4 * d), 9)
        this.nB[y * W + x] = n2((x + 0.5) / (1.1 * d), (y + 0.5) / (11 * d), 13)
      }
    }
    this.rowTh = new Float64Array(H)
    this.rowCx = new Float64Array(H)
    this.rowGap = new Float64Array(H)
    const T = this.T
    for (let y = 0; y < H; y++) {
      const py = y + 0.5
      const u = (py - this.y0) / this.len
      const hy = (py - this.y0) / T
      // 起笔：圆而略鼓的头（藏锋），随即提起一点走中段
      const cap = hy < 1 ? Math.sqrt(Math.max(0, 1 - (1 - hy) * (1 - hy))) : 1
      let th = T * cap * (0.86 + 0.32 * Math.exp(-(hy - 1.0) * (hy - 1.0) * 0.9))
      // 行笔：轻重有起伏，中段略收（竖要“立得住”，腰不能比头粗）
      th *= 0.9 + 0.09 * n1(u * 6 + 3) + 0.05 * n1(u * 19 + 9) - 0.05 * Math.sin(Math.PI * Math.min(1, Math.max(0, u)))
      let gap = 0
      for (const f of notches) {
        const yn = this.y0 + this.len * f
        const dn = (py - yn) / T
        th *= 1 - 0.18 * Math.exp(-dn * dn * 8) + 0.14 * Math.exp(-(dn - 0.8) * (dn - 0.8) * 2.5)
        gap = Math.max(gap, Math.exp(-((py - yn) * (py - yn)) / (0.6 * d * d)))
      }
      this.rowTh[y] = th
      // 中线：起笔处的头偏右一点（笔从左上切进来再折下），往下微微有一点弓
      this.rowCx[y] = this.x0 + T * 0.16 * Math.exp(-hy * hy * 0.7) + T * 0.08 * Math.sin(Math.PI * Math.min(1, Math.max(0, u))) + (n1(u * 2.1 + 5) - 0.5) * T * 0.14
      this.rowGap[y] = gap
    }
  }

  /** 清空（不画） */
  clear(): void {
    this.ctx.clearRect(0, 0, this.W, this.H)
  }

  draw(o: VStrokeDraw, ink: readonly [number, number, number]): void {
    const img = this.img
    if (!img) return
    const data = img.data
    data.fill(0)
    const ghostA = o.ghostA ?? 0
    if (ghostA > 0.004 && (o.ghostEnd ?? 0) > o.end) this.pass(data, o.ghostEnd!, o, ink, ghostA * 0.5, true)
    if (o.end > 0.001) this.pass(data, o.end, o, ink, o.tone, false)
    this.ctx.putImageData(img, 0, 0)
  }

  /** 画一遍：到 endF 为止；alpha 乘 a；ghost = 淡影（固定的半干，更淡） */
  private pass(data: Uint8ClampedArray, endF: number, o: VStrokeDraw, ink: readonly [number, number, number], a: number, ghost: boolean): void {
    const W = this.W
    const H = this.H
    const d = this.dpr
    const T = this.T
    const nA = this.nA
    const nB = this.nB
    const r = ink[0]
    const gc = ink[1]
    const b = ink[2]
    // 太短了也留一个笔头（只是枯）
    const ye = this.y0 + Math.max(this.len * endF, T * 2.6)
    // 落底：整笔往下挪，收笔落在全长处（逐行的形状、噪声都按挪之前的行取，笔还是那一笔）
    const sh = o.ground ? Math.max(0, Math.round(this.y0 + this.len - ye)) : 0
    const needle = o.needle !== false
    // 出锋的长短跟着这一笔的长短：长笔 3.4 个笔粗，短笔不到一半长
    const tl = Math.min(3.4, Math.max(1.1, (0.42 * (ye - this.y0)) / T))
    const ya = Math.max(0, Math.floor(this.y0 - T))
    const yb = Math.min(H - 1 - sh, Math.ceil(ye + T * 0.4))
    for (let y = ya; y <= yb; y++) {
      const py = y + 0.5
      if (py < this.y0 - T * 0.2) continue
      const u = (py - this.y0) / this.len
      // 收笔：悬针是尖的；垂露是在 end 处收成圆头
      let taper: number
      if (needle) {
        let tp = ((ye - py) / T + 0.15) / (tl + 0.15)
        tp = tp < 0 ? 0 : tp > 1 ? 1 : tp
        taper = 0.14 + 0.86 * tp * tp * (3 - 2 * tp)
      } else {
        const e = (ye - py) / (T * 0.55)
        taper = e >= 1 ? 1 : e <= 0 ? 0 : Math.sqrt(1 - (1 - e) * (1 - e))
      }
      const th = this.rowTh[y] * taper
      if (th < 0.6 * d) continue
      const cx = this.rowCx[y]
      let dry = ghost ? 0.3 : o.dry(u < 0 ? 0 : u)
      dry = dry < 0 ? 0 : dry > 1 ? 1 : dry
      // 起笔处墨最浓
      const head = 1 + 0.08 * Math.exp(-((py - this.y0) / T) * 0.8)
      const half = th * 0.5
      const hv = Math.max(0.5, half)
      const xa = Math.max(0, Math.floor(cx - half - 2))
      const xb = Math.min(W - 1, Math.ceil(cx + half + 2))
      const gap = this.rowGap[y]
      const along = py / (7 * d)
      for (let x = xa; x <= xb; x++) {
        const v = (x + 0.5 - cx) / hv
        const o2 = y * W + x
        const av = Math.abs(v) + 0.22 * (nA[o2] - 0.5)
        let e = (av - 1.05) / (0.84 - 1.05)
        if (e <= 0) continue
        if (e > 1) e = 1
        const edge = e * e * (3 - 2 * e)
        let bv = (v + 1) * 0.5
        bv = bv < 0 ? 0 : bv > 1 ? 1 : bv
        const bx = bv * BRISTLES
        const bi = Math.min(BRISTLES - 1, Math.floor(bx))
        const bf = bx - bi
        let nx = along + v * 5.3 + 40
        nx = ((nx % 256) + 256) % 256
        const ni = Math.floor(nx)
        const nf = nx - ni
        const n1v = N1[ni] + (N1[ni + 1] - N1[ni]) * (nf * nf * (3 - 2 * nf))
        const br = (BR[bi] + (BR[bi + 1] - BR[bi]) * bf * bf * (3 - 2 * bf)) * (0.7 + 0.3 * n1v)
        const streak = br - dry * 1.15 - 0.1 * nB[o2]
        let w = (streak + 0.02) / (0.12 + 0.02)
        if (w <= 0) continue
        if (w > 1) w = 1
        let k = edge * (w * w * (3 - 2 * w))
        if (k <= 0) continue
        k *= 0.93 - 0.3 * dry - 0.07 * (1 - br)
        k = Math.min(1, k * head) * a
        if (gap > 0) {
          let gv = (Math.abs(v) - 1.1) / (0.3 - 1.1)
          gv = gv < 0 ? 0 : gv > 1 ? 1 : gv
          k *= 1 - gap * 0.85 * (gv * gv * (3 - 2 * gv))
        }
        const i = (o2 + sh * W) * 4
        const al = Math.min(255, k * 255)
        if (al <= data[i + 3]) continue
        data[i] = r
        data[i + 1] = gc
        data[i + 2] = b
        data[i + 3] = al
      }
    }
  }
}
