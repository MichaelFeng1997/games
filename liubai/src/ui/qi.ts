// 气：画面下方的一笔横画。
//
// 气满时它不在；一花气，这一笔就出现：满的时候是饱墨的一横，越用越短（从收笔那头往回缩），
// 墨也越来越干——尾巴先起飞白，气快尽时整笔都是枯笔的丝。力竭时只剩一道发抖的虚廓。
// 每得一种颜料，这一笔长一截，接口处留一个小小的顿笔（“节”）。
//
// 逐像素画在一张小画布上（宽 ≈ 屏宽的三成，高几十像素），只在笔尖挪了一个像素以上（或别的变了）时重画。
// 每帧不分配：只跟位置有关的噪声、只跟气的上限有关的每一列的形，都按大小/上限存好；
// 逐像素的那几个小函数直接写在循环里（函数返回小数会装箱，每帧几十 KB 的垃圾就是这么来的）。

import { clamp, hash2, smoothstep } from '../core/math'
import type { PlayerState } from '../core/types'
import { el, Fader } from './util'

/** 100 点气对应的长度（屏宽的比例） */
const LEN_PER_100 = 0.15
/** 笔画粗细（屏高的比例） */
const THICK = 0.0125

/** 一维值噪声，周期 256 */
const N1 = new Float32Array(257)
{
  for (let i = 0; i < 256; i++) N1[i] = hash2(i, 17, 3)
  N1[256] = N1[0]
}
function n1(x: number): number {
  x = ((x % 256) + 256) % 256
  const i = Math.floor(x)
  const f = x - i
  const s = f * f * (3 - 2 * f)
  return N1[i] + (N1[i + 1] - N1[i]) * s
}
function n2(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const a = hash2(ix, iy, 9)
  const b = hash2(ix + 1, iy, 9)
  const c = hash2(ix, iy + 1, 9)
  const d = hash2(ix + 1, iy + 1, 9)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

/** 笔毛：横跨笔画宽度的若干根，各自含墨多少不同——飞白的丝就是它们一根根断开（取值写在 draw 的循环里） */
const BRISTLES = 17
const BR = new Float32Array(BRISTLES + 1)
for (let i = 0; i <= BRISTLES; i++) BR[i] = 0.42 + 0.58 * hash2(i, 5, 21)

export class QiStroke {
  readonly root: HTMLDivElement
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private img: ImageData | null = null
  private fade = new Fader(0.25, 0.9)
  private fullFor = 0
  private dpr = 1
  /** 画布尺寸（像素） */
  private W = 1
  private H = 1
  /** 屏幕宽高（CSS 像素） */
  private vw = 1
  private vh = 1
  /** 显示用的上限（长出新的一截时会从旧值慢慢变到新值） */
  private shownMax = 100
  private growFrom = 100
  private growTo = 100
  private growT = 1
  private forceT = 0
  private t = 0
  private shownA = -1
  private shownJ = NaN

  // —— 上次画的是什么（都是数，比较时不分配）——
  private kTip = -1
  private kMax = -1
  private kEx = false
  private kInk: [number, number, number] | null = null
  private kR = -1
  private kG = -1
  private kB = -1
  private kW = -1

  // —— 只跟位置有关的噪声（每个像素一份，换了大小才重算）——
  private nA = new Float32Array(0)
  private nB = new Float32Array(0)
  private nC = new Float32Array(0)
  private noiseW = -1
  private noiseC = false

  // —— 只跟气的上限有关的每一列（上限变了才重算）——
  private colMax = -1
  private colW = -1
  private colTh = new Float64Array(0)
  private colCyA = new Float64Array(0)
  private colCyD = new Float64Array(0)
  private colGap = new Float64Array(0)
  private notch = new Float64Array(16)
  private notchN = 0

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-qi', parent)
    this.canvas = el('canvas', 'lb-qi-canvas', this.root)
    this.ctx = this.canvas.getContext('2d')!
    this.resize()
  }

  resize(): void {
    this.vw = Math.max(1, window.innerWidth)
    this.vh = Math.max(1, window.innerHeight)
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    const T = THICK * this.vh
    const cssW = Math.ceil(LEN_PER_100 * 2 * this.vw + T * 6)
    const cssH = Math.ceil(T * 3.4)
    this.canvas.style.width = `${cssW}px`
    this.canvas.style.height = `${cssH}px`
    this.W = Math.max(2, Math.round(cssW * this.dpr))
    this.H = Math.max(2, Math.round(cssH * this.dpr))
    this.canvas.width = this.W
    this.canvas.height = this.H
    this.img = this.ctx.createImageData(this.W, this.H)
    this.kW = -1
    this.noiseW = -1
    this.colW = -1
  }

  /** 过场里：先亮出满满一笔，再长出新的一截 */
  grow(fromMax: number, toMax: number): void {
    this.growFrom = fromMax
    this.growTo = toMax
    this.growT = -0.9
    this.forceT = 5.2
  }

  /** 立刻藏起来（开场、过场） */
  hide(): void {
    this.fade.snap(0)
    this.root.style.opacity = '0'
    this.shownA = 0
  }

  update(dt: number, s: PlayerState, ink: [number, number, number], allow: boolean): void {
    this.t += dt
    if (this.growT < 1) {
      this.growT = Math.min(1, this.growT + dt / 1.7)
      const k = smoothstep(0, 1, Math.max(0, this.growT))
      this.shownMax = this.growFrom + (this.growTo - this.growFrom) * k
    } else this.shownMax = s.staminaMax
    if (this.forceT > 0) this.forceT -= dt

    const full = s.stamina >= s.staminaMax - 0.05 && !s.exhausted
    this.fullFor = full ? this.fullFor + dt : 0
    const want = this.forceT > 0 || (allow && (!full || this.fullFor < 1.1))
    this.fade.set(want ? 1 : 0)
    const a = this.fade.update(dt)
    // 只在看得出的时候改样式（每帧写一遍字符串也是垃圾）
    if (Math.abs(a - this.shownA) >= 0.0005 || (a <= 0) !== (this.shownA <= 0)) {
      this.shownA = a
      this.root.style.opacity = a.toFixed(3)
    }
    if (a <= 0) return

    // 力竭：整笔发抖
    let j = 0
    if (s.exhausted && this.forceT <= 0) j = Math.round((Math.sin(this.t * 41) * 0.6 + Math.sin(this.t * 27.3) * 0.5) * 100) / 100
    if (j !== this.shownJ) {
      this.shownJ = j
      this.root.style.transform = j === 0 ? 'translate(-50%, 0)' : `translate(-50%, ${j.toFixed(2)}px)`
    }

    const cur = this.forceT > 0 ? 1 : clamp(s.stamina / Math.max(1, s.staminaMax), 0, 1)
    const exhausted = s.exhausted && this.forceT <= 0
    // 笔尖挪了一个 CSS 像素才重画（气快尽时的那一点笔头另算）
    const lenCss = LEN_PER_100 * (this.shownMax / 100) * this.vw
    const tip = cur > 0.002 ? 1 + Math.round(cur * lenCss) : 0
    const max = Math.round(this.shownMax * 10)
    if (
      tip === this.kTip &&
      max === this.kMax &&
      exhausted === this.kEx &&
      this.W === this.kW &&
      (ink === this.kInk || (ink[0] === this.kR && ink[1] === this.kG && ink[2] === this.kB))
    )
      return
    this.kTip = tip
    this.kMax = max
    this.kEx = exhausted
    this.kW = this.W
    this.kInk = ink
    this.kR = ink[0]
    this.kG = ink[1]
    this.kB = ink[2]
    this.draw(cur, exhausted, ink)
  }

  /** 只跟像素位置有关的三层噪声：大小变了才算一遍（力竭用的那层第一次力竭时才算） */
  private noise(exhausted: boolean): void {
    const W = this.W
    const H = this.H
    const d = this.dpr
    if (this.noiseW !== W * 100000 + H) {
      this.noiseW = W * 100000 + H
      this.nA = new Float32Array(W * H)
      this.nB = new Float32Array(W * H)
      this.nC = new Float32Array(0)
      this.noiseC = false
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const px = x + 0.5
          this.nA[y * W + x] = n2(px / (1.4 * d), (y + 0.5) / (1.4 * d))
          this.nB[y * W + x] = n2(px / (11 * d), (y + 0.5) / (1.1 * d))
        }
      }
    }
    if (exhausted && !this.noiseC) {
      this.noiseC = true
      this.nC = new Float32Array(W * H)
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) this.nC[y * W + x] = n2((x + 0.5) / (14 * d), (y + 0.5) / (1.2 * d))
    }
  }

  /**
   * 一笔横画每一列的形（不含收笔）：粗细、中线、顿笔处的缺口。只跟气的上限有关。
   * 收笔（出锋）跟着笔尖走，画的时候再乘上去。
   */
  private columns(): void {
    const W = this.W
    const H = this.H
    if (this.colW === W && this.colMax === this.shownMax) return
    this.colW = W
    this.colMax = this.shownMax
    if (this.colTh.length !== W) {
      this.colTh = new Float64Array(W)
      this.colCyA = new Float64Array(W)
      this.colCyD = new Float64Array(W)
      this.colGap = new Float64Array(W)
    }
    const d = this.dpr
    const T = THICK * this.vh * d
    const lenFull = LEN_PER_100 * (this.shownMax / 100) * this.vw * d
    const x0 = (W - lenFull) * 0.5
    // 每 +20 的接口（顿笔）
    let nn = 0
    for (let m = 100; m < this.shownMax - 0.5 && nn < this.notch.length; m += 20) this.notch[nn++] = x0 + lenFull * (m / this.shownMax)
    this.notchN = nn
    const notch = this.notch
    for (let x = 0; x < W; x++) {
      const px = x + 0.5
      const u = (px - x0) / lenFull
      const hx = (px - x0) / T
      // 起笔：笔锋从左上切入，按下去成一个圆而略鼓的头（藏锋），再提起一点走中段
      const cap = hx < 1 ? Math.sqrt(Math.max(0, 1 - (1 - hx) * (1 - hx))) : 1
      let th = T * cap * (0.86 + 0.34 * Math.exp(-(hx - 1.0) * (hx - 1.0) * 0.9))
      // 行笔：轻重有起伏
      th *= 0.9 + 0.1 * n1(u * 7 + 3) + 0.06 * n1(u * 23 + 9)
      // 顿笔：接口处略收、随即一顿
      let gap = 0
      for (let i = 0; i < nn; i++) {
        const xn = notch[i]
        const dn = (px - xn) / T
        th *= 1 - 0.18 * Math.exp(-dn * dn * 8) + 0.14 * Math.exp(-(dn - 0.8) * (dn - 0.8) * 2.5)
        gap = Math.max(gap, Math.exp(-((px - xn) * (px - xn)) / (0.6 * d * d)))
      }
      this.colTh[x] = th
      // 横画左低右高，中段微拱；起笔处笔头略沉
      let cy = H * 0.5 + T * 0.22 * (0.5 - u / Math.max(0.3, this.shownMax / 100) * 0.5)
      cy += -T * 0.12 * Math.sin(Math.PI * Math.min(1, u * 1.1)) + (n1(u * 2.3 + 11) - 0.5) * T * 0.18
      this.colCyA[x] = cy
      this.colCyD[x] = T * 0.12 * Math.exp(-hx * hx * 0.8)
      this.colGap[x] = gap
    }
  }

  private draw(cur: number, exhausted: boolean, ink: [number, number, number]): void {
    this.noise(exhausted)
    this.columns()
    const img = this.img!
    const data = img.data
    data.fill(0)
    const W = this.W
    const H = this.H
    const d = this.dpr
    const T = THICK * this.vh * d
    const lenFull = LEN_PER_100 * (this.shownMax / 100) * this.vw * d
    const x0 = (W - lenFull) * 0.5
    // 气快尽时也留一个笔头：只是枯得只剩几丝
    const xe = x0 + Math.max(lenFull * cur, cur > 0.002 ? T * 2.8 : 0)
    const lenCur = Math.max(1, xe - x0)
    // 越接近力竭，枯得越厉害、枯的那一段越长
    const dryAmt = 0.2 + 0.8 * Math.pow(1 - cur, 0.7)
    const dryLen = lenCur * (0.2 + 0.65 * (1 - cur)) + T * 2
    const r = ink[0]
    const gc = ink[1]
    const b = ink[2]
    const nA = this.nA
    const nB = this.nB
    const nC = this.nC
    const colTh = this.colTh
    const colCyA = this.colCyA
    const colCyD = this.colCyD
    const colGap = this.colGap
    const xEndShadow = x0 + lenFull

    const xa = Math.max(0, Math.floor(x0 - T))
    const xEnd = exhausted ? x0 + lenFull : xe
    const xb = Math.min(W - 1, Math.ceil(xEnd + T))
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5
      if (px < x0 - T * 0.2) continue
      const u = (px - x0) / lenFull
      const gap = colGap[x]

      // —— 实笔 ——
      if (cur > 0.002 && px <= xe + T * 0.3) {
        // 收笔：出锋，尖而微微上挑
        let tp = ((xe - px) / T + 0.15) / (3.2 + 0.15)
        tp = tp < 0 ? 0 : tp > 1 ? 1 : tp
        const taper = tp * tp * (3 - 2 * tp)
        const th = colTh[x] * (0.16 + 0.84 * taper)
        const cy = colCyA[x] + (colCyD[x] - (1 - taper) * T * 0.14)
        if (th < 0.6 * d) continue
        let dz = (xe - px) / dryLen
        dz = dz < 0 ? 0 : dz > 1 ? 1 : dz
        const dry = dryAmt * (1 - dz * dz * (3 - 2 * dz)) + (1 - taper) * 0.3
        const half = th * 0.5
        const ya = Math.max(0, Math.floor(cy - half - 2))
        const yb = Math.min(H - 1, Math.ceil(cy + half + 2))
        const head = 1 + 0.08 * Math.exp(-((px - x0) / T) * 0.8)
        const hv = Math.max(0.5, half)
        for (let y = ya; y <= yb; y++) {
          const v = (y + 0.5 - cy) / hv
          const o = y * W + x
          const av = Math.abs(v) + 0.22 * (nA[o] - 0.5)
          let e = (av - 1.05) / (0.84 - 1.05)
          if (e <= 0) continue
          if (e > 1) e = 1
          const edge = e * e * (3 - 2 * e)
          // 笔毛（bristle）、一维噪声（n1）、smoothstep 都写在这里，不另调函数
          let bv = (v + 1) * 0.5
          bv = bv < 0 ? 0 : bv > 1 ? 1 : bv
          const bx = bv * BRISTLES
          const bi = Math.min(BRISTLES - 1, Math.floor(bx))
          const bf = bx - bi
          let nx = u * 26 + v * 5.3 + 40
          nx = ((nx % 256) + 256) % 256
          const ni = Math.floor(nx)
          const nf = nx - ni
          const n1v = N1[ni] + (N1[ni + 1] - N1[ni]) * (nf * nf * (3 - 2 * nf))
          const br = (BR[bi] + (BR[bi + 1] - BR[bi]) * bf * bf * (3 - 2 * bf)) * (0.7 + 0.3 * n1v)
          const streak = br - dry * 1.15 - 0.1 * nB[o]
          let w = (streak + 0.02) / (0.12 + 0.02)
          if (w <= 0) continue
          if (w > 1) w = 1
          let k = edge * (w * w * (3 - 2 * w))
          if (k <= 0) continue
          // 饱墨处也看得出笔毛的走向：极淡的丝
          k *= 0.93 - 0.3 * dry - 0.07 * (1 - br)
          // 起笔处墨最浓
          k = Math.min(1, k * head)
          if (gap > 0) {
            let gv = (Math.abs(v) - 1.1) / (0.3 - 1.1)
            gv = gv < 0 ? 0 : gv > 1 ? 1 : gv
            k *= 1 - gap * 0.85 * (gv * gv * (3 - 2 * gv))
          }
          const i = o * 4
          const al = Math.min(255, k * 255)
          if (al <= data[i + 3]) continue
          data[i] = r
          data[i + 1] = gc
          data[i + 2] = b
          data[i + 3] = al
        }
      }

      // —— 力竭：整笔的影子，像笔里已经没有墨，只蹭出几丝 ——
      if (exhausted) {
        let tp = ((xEndShadow - px) / T + 0.15) / (3.2 + 0.15)
        tp = tp < 0 ? 0 : tp > 1 ? 1 : tp
        const taper = tp * tp * (3 - 2 * tp)
        const th = colTh[x] * (0.16 + 0.84 * taper)
        const cy = colCyA[x] + (colCyD[x] - (1 - taper) * T * 0.14)
        if (th < 0.6 * d) continue
        const half = th * 0.5
        const ya = Math.max(0, Math.floor(cy - half - 1))
        const yb = Math.min(H - 1, Math.ceil(cy + half + 1))
        const hv = Math.max(0.5, half)
        for (let y = ya; y <= yb; y++) {
          const v = (y + 0.5 - cy) / hv
          const o = y * W + x
          const av = Math.abs(v) + 0.25 * (nA[o] - 0.5)
          let e = (av - 1.05) / (0.8 - 1.05)
          if (e <= 0) continue
          if (e > 1) e = 1
          const edge = e * e * (3 - 2 * e)
          let bv = (v + 1) * 0.5
          bv = bv < 0 ? 0 : bv > 1 ? 1 : bv
          const bx = bv * BRISTLES
          const bi = Math.min(BRISTLES - 1, Math.floor(bx))
          const bf = bx - bi
          let nx = u * 31 + v * 4.1 + 70
          nx = ((nx % 256) + 256) % 256
          const ni = Math.floor(nx)
          const nf = nx - ni
          const n1v = N1[ni] + (N1[ni + 1] - N1[ni]) * (nf * nf * (3 - 2 * nf))
          const br = (BR[bi] + (BR[bi + 1] - BR[bi]) * bf * bf * (3 - 2 * bf)) * (0.6 + 0.4 * n1v)
          const streak = br - 0.55 - 0.22 * nC[o]
          let w = streak / 0.14
          if (w <= 0) continue
          if (w > 1) w = 1
          const k = edge * (w * w * (3 - 2 * w)) * 0.55
          if (k <= 0) continue
          const i = o * 4
          const al = Math.min(255, k * 255)
          if (al <= data[i + 3]) continue
          data[i] = r
          data[i + 1] = gc
          data[i + 2] = b
          data[i + 3] = al
        }
      }
    }
    this.ctx.putImageData(img, 0, 0)
  }
}
