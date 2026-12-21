// 长卷：M / Tab 展开，游戏停住。
//
// 画心是真画面：相机临时升到山谷南边的高处斜着俯看，整条管线画一遍，裁下来贴进长卷（颜料找到一种就重画一次）。
// 底下先铺一层墨稿：同一个俯看，但不上颜料，只剩墨，淡淡地（两成）铺满整个山谷——从第一分钟起就看得出山在哪、水在哪。
// 走过的地方墨色、颜色才到足：用走过的路（save.trail）长出一张“已画”的遮罩，半径约 50 米，边缘用噪声化开，
// 再沿着边描一道极淡的水渍线，像颜色在绢上洇到那儿就停了。
// 上面再落：点点的墨迹（走过的路，越早越淡）、补过的笔（save.strokes，见 setMapStrokes）、
// 还没找到的颜料处一小点颜料本色、找到了的颜料处的印、坐过的地方（一个坐着的小人、一方印、一句小字）、
// 小舟停的地方、认出的地名（小楷竖写）、旅人（一个点和一道朝向；有了朱砂之后是红的）。
// 卷尾是跋：五个小方格、游了多久、一句随进度变的话。卷首是引首“留白”。
//
// 不卡：遮罩、墨迹、画心都是平时一点一点预先做好的（每帧最多两毫秒），打开时只补上最后几步路。
// 只有颜色刚变、窗口刚改了大小、又恰好马上打开的那一次，才在打开时现画。
//
// 暂停时 update() 照样每帧被调用，展卷的动画按真实时间走。

import * as THREE from 'three'
import { clamp, hash2, smoothstep } from '../core/math'
import { PIGMENTS, type Game, type Landmark, type PigmentId } from '../core/types'
import { PIG_FULL_RADIUS, U } from '../render/uniforms'
import { keyLabel } from './hints'
import { sealSvg } from './seal'
import { CINNABAR } from './theme'
import { el } from './util'
import './map.css'

const ORDER: PigmentId[] = ['green', 'ochre', 'blue', 'red', 'gold']

/** 走过的点周围多大一片算“画过了”（米） */
const REVEAL_R = 58
/** 俯看的角度（弧度，离地平线） */
const PITCH = 0.9
const FOV = 34
/** 画心的中心（世界坐标） */
const AIM = new THREE.Vector3(0, 0, -30)
/** 能走的范围（世界边缘）再放一点 */
const FIT_R = 448

const OPEN_S = 0.95
const CLOSE_S = 0.5

/** 跋里那句话：随找到几种颜料而变 */
const PROGRESS_LINES = [
  '墨稿一卷。颜色还在山里。',
  '添了一色。其余的，还得走。',
  '两色了。山开始像山。',
  '三色。水也有了去处。',
  '只差一色。山顶上有光。',
  '五色齐了。后面的绢，还空着。',
]

const CN = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十']
function cnNum(n: number): string {
  if (n <= 10) return CN[n]
  if (n < 20) return '十' + (n % 10 ? CN[n % 10] : '')
  if (n < 100) return CN[Math.floor(n / 10)].replace('两', '二') + '十' + (n % 10 ? CN[n % 10] : '')
  return String(n)
}

/** 游了多久：用一盏茶、一炷香、一个时辰来量 */
export function wanderTime(sec: number): string {
  const min = sec / 60
  if (min < 4) return '片刻'
  if (min < 25) return `${cnNum(Math.max(1, Math.round(min / 10)))}盏茶`
  if (min < 200) return `${cnNum(Math.max(1, Math.round(min / 30)))}炷香`
  return `${cnNum(Math.round(min / 120))}个时辰`
}

/** 地名的先后：重要的先占位置，挤不下的小地方就不写了 */
function rankOf(l: Landmark): number {
  switch (l.kind) {
    case 'peak':
      return 0
    case 'pavilion':
      return 1
    case 'hut':
      return 2
    case 'waterfall':
      return 3
    case 'bridge':
      return 4
    case 'stele':
      return 5
    case 'vista':
      return 6
    case 'boat':
      return 7
    default:
      return 9
  }
}

/** 坐过的地方（game/seats 在找到坐处之后登记） */
export interface MapSeat {
  id: string
  pos: THREE.Vector3
  seal: string
  /** 长卷上小字写的那一句 */
  line: string
}
let seatMarks: MapSeat[] = []
export function setMapSeats(list: MapSeat[]): void {
  seatMarks = list
}

/**
 * 补笔：save.strokes 的编码和每处结构的位置在 game/strokes.ts 里定义，这里不知道。
 * 用法：strokes 系统 init 时调用 setMapStrokes(painter)。长卷每次重画墨迹层时会调用它，
 * ctx 已经换算成画心的 CSS 像素；toPaint(x, y, z) 把世界坐标换成画心坐标（返回的对象会被复用，用完即弃）。
 * 墨色用 MAP_INK，线宽 1～1.6 像素，画上了墨的那几段就好。save.strokes 一变，长卷下次打开前会重画。
 */
export type MapStrokePainter = (
  ctx: CanvasRenderingContext2D,
  strokes: Record<string, string>,
  toPaint: (x: number, y: number, z: number) => { x: number; y: number },
) => void
let strokePainter: MapStrokePainter | null = null
export function setMapStrokes(fn: MapStrokePainter | null): void {
  strokePainter = fn
}
export const MAP_INK = 'rgb(40 32 27)'

/** 遮罩比画心粗多少倍（CSS 像素） */
const MASK_SCALE = 1.6
/** 平时多少帧看一次要不要重做遮罩 */
const BUILD_EVERY = 40
/** 化开的圆点（与原先画布上的径向渐变一样：0→1，0.5→0.85，0.8→0.3，1→0） */
function dabAlpha(t: number): number {
  if (t >= 1) return 0
  if (t < 0.5) return 1 - 0.3 * t
  if (t < 0.8) return 0.85 - ((t - 0.5) / 0.3) * 0.55
  return 0.3 - ((t - 0.8) / 0.2) * 0.3
}

interface Job {
  /** 0 印点 → 1 化开 → 2 合成画心 → 3 墨迹 */
  phase: number
  i: number
  trail: number[]
  n: number
  /** 这次要重算的遮罩行（含） */
  y0: number
  y1: number
  x0: number
  x1: number
}

interface Crop {
  x0: number
  x1: number
  y0: number
  y1: number
}


export class ScrollMap {
  private g: Game
  private open_ = false
  private root: HTMLDivElement
  private scroll: HTMLDivElement
  private sheet: HTMLDivElement
  private rollerL: HTMLDivElement
  private paint: HTMLDivElement
  private under: HTMLCanvasElement
  private canvas: HTMLCanvasElement
  private ink: HTMLCanvasElement
  private labels: HTMLDivElement
  private me: HTMLDivElement
  private squares: HTMLDivElement[] = []
  private timeEl: HTMLDivElement
  private lineEl: HTMLDivElement
  private headSeal: HTMLDivElement
  private foot: HTMLDivElement

  /** 俯看用的相机（只用来算投影和裁切；真正渲染时把参数抄给主相机） */
  private cam = new THREE.PerspectiveCamera(FOV, 1.6, 40, 5000)
  private crop: Crop = { x0: -1, x1: 1, y0: -1, y1: 1 }
  /** 画心原图（每次颜色变了才重画） */
  private img = document.createElement('canvas')
  private imgKey = ''
  /** 墨稿（不上颜料的同一个俯看）：只随大小变 */
  private underKey = ''

  private W = 600
  private H = 500
  private pr = 1
  private aspect = 1.2
  /** 现在的排版（窗口大小、像素比、主相机宽高比）；变了就整个重来 */
  private sizeKey = ''

  // —— 预先做好的遮罩 ——
  private mw = 8
  private mh = 8
  /** 走过的地方积起来的“湿”（0..1），每个点只印一次 */
  private field = new Float32Array(64)
  /** 化开的阈值（噪声），按遮罩的像素存一份，只随大小变 */
  private th = new Float32Array(64)
  private thReady = new Uint8Array(8)
  private mask = document.createElement('canvas')
  private rim = document.createElement('canvas')
  private maskData: ImageData | null = null
  private rimData: ImageData | null = null
  /** 已经印进 field 的路：哪一条数组、印到第几个点 */
  private stampedTrail: number[] | null = null
  private stampedN = 0
  /** 画心上次合成时用的颜色、补笔 */
  private builtImg = ''
  private builtStrokes = ''
  private builtSize = ''
  private job: Job | null = null
  private frames = 0
  private since = 0
  private labelKey = ''

  // 展卷动画
  private u = 0
  private dir = 0
  private last = 0

  constructor(g: Game, parent: HTMLElement) {
    this.g = g
    this.root = el('div', 'lb-map', parent)
    el('div', 'lb-map-veil', this.root)
    this.scroll = el('div', 'lb-map-scroll', this.root)
    this.sheet = el('div', 'lb-map-sheet', this.scroll)

    // 卷尾（左）：跋
    const colo = el('div', 'lb-map-colo', this.sheet)
    this.lineEl = el('div', 'lb-map-line lb-vert', colo)
    this.timeEl = el('div', 'lb-map-time lb-vert', colo)
    const sq = el('div', 'lb-map-squares', colo)
    for (const id of ORDER) {
      const s = el('div', 'lb-map-sq', sq)
      s.style.setProperty('--c', PIGMENTS[id].css)
      s.title = PIGMENTS[id].name
      this.squares.push(s)
    }
    el('div', 'lb-map-sep', this.sheet)

    // 画心
    this.paint = el('div', 'lb-map-paint', this.sheet)
    this.under = el('canvas', 'lb-map-under', this.paint)
    this.canvas = el('canvas', 'lb-map-img', this.paint)
    this.ink = el('canvas', 'lb-map-ink', this.paint)
    this.labels = el('div', 'lb-map-labels', this.paint)
    this.me = el('div', 'lb-map-me', this.paint)
    this.me.innerHTML =
      '<svg viewBox="-20 -20 40 40" class="lb-map-me-svg"><path class="lb-map-me-dir" d="M -3.2 -5 Q 0 -19 3.2 -5 Z"/><circle r="5.2" class="lb-map-me-dot"/></svg>'

    el('div', 'lb-map-sep', this.sheet)
    // 卷首（右）：引首
    const head = el('div', 'lb-map-head', this.sheet)
    el('div', 'lb-map-title lb-vert', head).textContent = '留白'
    this.headSeal = el('div', 'lb-map-seal', head)

    this.rollerL = el('div', 'lb-map-roller lb-map-roller-l', this.scroll)
    el('div', 'lb-map-roller lb-map-roller-r', this.scroll)
    this.foot = el('div', 'lb-map-foot', this.root)
  }

  get isOpen(): boolean {
    return this.open_
  }

  open(): void {
    if (this.open_) return
    this.open_ = true
    this.g.paused = true
    // 平时已经做好了；这里只补上最近几步路（颜色刚变、刚改了窗口大小时才在这里现画）
    this.ensureLayout()
    if (!this.job && this.stale()) this.startJob()
    if (this.job) this.stepJob(Infinity)
    this.marks()
    this.dir = 1
    this.last = performance.now()
    if (this.g.flags.harness) this.u = 1
    this.root.classList.add('lb-open')
    this.apply()
    this.g.events.emit('ui:map', { open: true })
  }

  close(): void {
    if (!this.open_) return
    this.open_ = false
    this.g.paused = false
    this.dir = -1
    this.last = performance.now()
    if (this.g.flags.harness) this.u = 0
    this.apply()
    this.g.events.emit('ui:map', { open: false })
  }

  /**
   * 每帧（暂停时也）调用：展卷/收卷的动画按真实时间走；平时顺手把遮罩一点点预先做好。
   * idle = 现在可以做（游戏在跑、不在标题上）
   */
  update(idle = true): void {
    if (this.dir !== 0) {
      const now = performance.now()
      const dt = Math.min(0.1, (now - this.last) / 1000)
      this.last = now
      this.u = clamp(this.u + (this.dir > 0 ? dt / OPEN_S : -dt / CLOSE_S), 0, 1)
      this.apply()
    }
    this.frames++
    if (!idle || this.open_ || this.frames < 30 || !this.g.player) return
    if (this.job) {
      this.stepJob(2)
      return
    }
    if (++this.since < BUILD_EVERY) return
    this.since = 0
    this.ensureLayout()
    // 颜色正在晕开（研色的过场里）时先不画，等它铺满
    if (this.stateKey().includes('p')) return
    if (this.stale()) this.startJob()
  }

  private apply(): void {
    const u = this.u
    if (this.dir > 0 && u >= 1) this.dir = 0
    if (this.dir < 0 && u <= 0) {
      this.dir = 0
      this.root.classList.remove('lb-open')
    }
    // 从右往左展开：右轴不动，左轴带着绢往左走
    const e = this.dir < 0 ? u * u : 1 - Math.pow(1 - u, 3)
    const clipL = (1 - e) * 100
    this.sheet.style.clipPath = `inset(0 0 0 ${clipL.toFixed(2)}%)`
    const w = this.sheet.offsetWidth
    this.rollerL.style.transform = `translateX(${((1 - e) * w).toFixed(1)}px)`
    this.root.style.setProperty('--u', String(smoothstep(0, 0.5, u)))
  }

  resize(): void {
    this.sizeKey = ''
    if (this.open_) {
      this.ensureLayout()
      this.startJob()
      this.stepJob(Infinity)
      this.marks()
      this.apply()
    }
  }

  /** 颜料变了：下次打开（或平时下一次预做）时重画画心 */
  invalidate(): void {
    this.imgKey = ''
  }

  // ───────────────────────────── 排版 ─────────────────────────────

  /** 窗口、像素比、主相机宽高比变了才重排；返回是否重排了 */
  private ensureLayout(): boolean {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pr = Math.min(window.devicePixelRatio || 1, 2)
    const key = `${vw}x${vh}@${pr}:${this.g.camera.aspect.toFixed(4)}`
    if (key === this.sizeKey) return false
    this.sizeKey = key
    this.layout(vw, vh, pr)
    return true
  }

  private layout(vw: number, vh: number, pr: number): void {
    this.pr = pr
    this.fitCamera()
    const a = this.aspect
    // 画心高 66vh；整卷（跋 + 画心 + 引首 + 两根轴）不超过 94vw
    let H = vh * 0.66
    const ends = vh * 0.3 + 2 * Math.max(16, vh * 0.028)
    const maxW = vw * 0.94 - ends
    if (H * a > maxW) H = maxW / a
    H = Math.floor(H)
    const W = Math.floor(H * a)
    this.W = W
    this.H = H
    this.paint.style.width = `${W}px`
    this.paint.style.height = `${H}px`
    for (const c of [this.under, this.canvas, this.ink]) {
      c.width = Math.round(W * this.pr)
      c.height = Math.round(H * this.pr)
    }
    // 遮罩从头来
    const mw = Math.max(8, Math.round(W / MASK_SCALE))
    const mh = Math.max(8, Math.round(H / MASK_SCALE))
    this.mw = mw
    this.mh = mh
    this.field = new Float32Array(mw * mh)
    this.th = new Float32Array(mw * mh)
    this.thReady = new Uint8Array(mh)
    this.lat = []
    this.mask.width = this.rim.width = mw
    this.mask.height = this.rim.height = mh
    this.maskData = new ImageData(mw, mh)
    this.rimData = new ImageData(mw, mh)
    // 遮罩是纯黑的，只有透明度在变；水渍线是墨色
    const md = this.maskData.data
    const rd = this.rimData.data
    for (let o = 0; o < md.length; o += 4) {
      rd[o] = 52
      rd[o + 1] = 42
      rd[o + 2] = 34
    }
    md.fill(0)
    this.stampedTrail = null
    this.stampedN = 0
    this.imgKey = ''
    this.underKey = ''
    this.builtSize = ''
    this.labelKey = ''
    this.job = null
  }

  /** 把相机放在南边高处斜着往下看，距离调到整个能走的范围刚好放进画面；记下裁切框 */
  private fitCamera(): void {
    const g = this.g
    const cam = this.cam
    const aspect = Math.max(0.5, g.camera.aspect)
    cam.aspect = aspect
    cam.fov = FOV
    cam.near = 40
    cam.far = 5000
    cam.updateProjectionMatrix()
    const pts: THREE.Vector3[] = []
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2
      const x = Math.sin(a) * FIT_R
      const z = Math.cos(a) * FIT_R
      pts.push(new THREE.Vector3(x, clamp(g.world.heightAt(x, z), 0, 60), z))
    }
    const summit = g.world.layout.landmarks.find((l) => l.kind === 'peak')
    if (summit) pts.push(summit.pos.clone().setY(summit.pos.y + 12))
    const v = new THREE.Vector3()
    let D = 700
    for (let it = 0; it < 40; it++) {
      this.place(D)
      let ok = true
      for (const p of pts) {
        v.copy(p).project(cam)
        if (Math.abs(v.y) > 0.94 || Math.abs(v.x) > 0.96 || v.z > 1) {
          ok = false
          break
        }
      }
      if (ok) break
      D *= 1.06
    }
    let x0 = 1
    let x1 = -1
    let y0 = 1
    let y1 = -1
    for (const p of pts) {
      v.copy(p).project(cam)
      x0 = Math.min(x0, v.x)
      x1 = Math.max(x1, v.x)
      y0 = Math.min(y0, v.y)
      y1 = Math.max(y1, v.y)
    }
    const mx = (x1 - x0) * 0.02
    const my = (y1 - y0) * 0.02
    this.crop = { x0: Math.max(-1, x0 - mx), x1: Math.min(1, x1 + mx), y0: Math.max(-1, y0 - my), y1: Math.min(1, y1 + my) }
    const c = this.crop
    this.aspect = ((c.x1 - c.x0) * aspect) / (c.y1 - c.y0)
  }

  private place(D: number): void {
    const cam = this.cam
    cam.position.set(AIM.x, AIM.y + Math.sin(PITCH) * D, AIM.z + Math.cos(PITCH) * D)
    cam.up.set(0, 1, 0)
    cam.lookAt(AIM)
    cam.updateMatrixWorld()
  }

  private _v = new THREE.Vector3()
  private _p = { x: 0, y: 0 }
  /** 世界坐标 → 画心里的 CSS 像素 */
  private toPaint(x: number, y: number, z: number, out: { x: number; y: number }): { x: number; y: number } {
    const v = this._v.set(x, y, z).project(this.cam)
    const c = this.crop
    out.x = ((v.x - c.x0) / (c.x1 - c.x0)) * this.W
    out.y = ((c.y1 - v.y) / (c.y1 - c.y0)) * this.H
    return out
  }

  private lakeLevel(): number {
    return this.g.world.layout.waters.find((w) => w.id === 'lake')?.level ?? 0
  }

  // ───────────────────────────── 画 ─────────────────────────────

  /** 现在的颜色状态：变了才重画画心 */
  private stateKey(): string {
    const pg = this.g.pigments
    let k = `${this.canvas.width}x${this.canvas.height}:`
    for (const id of ORDER) {
      const i = PIGMENTS[id].index
      const r = U.uPigRadius.value[i] ?? 0
      k += pg?.has(id) ? (r >= PIG_FULL_RADIUS * 0.999 ? 'F' : 'p') : '-'
    }
    return k
  }

  private strokesKey(): string {
    const st = this.g.save.data.strokes
    if (!st || !strokePainter) return ''
    let k = ''
    for (const id in st) k += `${id}=${st[id]};`
    return k
  }

  /** 画心和上次做好的不一样了（走了新的路、颜色变了、补了笔、换了大小） */
  private stale(): boolean {
    const tr = this.g.save.data.trail
    return (
      tr !== this.stampedTrail ||
      tr.length !== this.stampedN ||
      this.builtSize !== this.sizeKey ||
      this.builtImg !== this.stateKey() ||
      this.builtStrokes !== this.strokesKey()
    )
  }

  /** 用整条管线从高处画一遍，裁下画心；需要时先不上颜料画一遍墨稿 */
  private renderImage(): void {
    const g = this.g
    const cam = g.camera
    const saved = {
      pos: cam.position.clone(),
      quat: cam.quaternion.clone(),
      fov: cam.fov,
      aspect: cam.aspect,
      near: cam.near,
      far: cam.far,
    }
    const us = {
      night: U.uNight.value,
      dusk: U.uDusk.value,
      mist: U.uMist.value,
      rain: U.uRain.value,
      wet: U.uWet.value,
      sun: U.uSunDir.value.clone(),
    }
    const radii = U.uPigRadius.value
    const savedR = radii.slice()
    const src = g.canvas
    const c = this.crop
    const copy = (dst: HTMLCanvasElement, filter: string) => {
      const sx = ((c.x0 + 1) / 2) * src.width
      const sw = ((c.x1 - c.x0) / 2) * src.width
      const sy = ((1 - c.y1) / 2) * src.height
      const sh = ((c.y1 - c.y0) / 2) * src.height
      if (dst.width !== this.canvas.width) dst.width = this.canvas.width
      if (dst.height !== this.canvas.height) dst.height = this.canvas.height
      const ic = dst.getContext('2d')!
      ic.clearRect(0, 0, dst.width, dst.height)
      ic.filter = filter
      ic.drawImage(src, sx, sy, sw, sh, 0, 0, dst.width, dst.height)
      ic.filter = 'none'
    }
    try {
      cam.position.copy(this.cam.position)
      cam.quaternion.copy(this.cam.quaternion)
      cam.fov = this.cam.fov
      cam.aspect = this.cam.aspect
      cam.near = this.cam.near
      cam.far = this.cam.far
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()
      // 长卷永远是白天、晴的、没有云气挡着
      U.uNight.value = 0
      U.uDusk.value = 0
      U.uMist.value = 0
      U.uRain.value = 0
      U.uWet.value = 0
      U.uSunDir.value.set(0.42, 0.78, 0.46).normalize()
      if (this.underKey !== this.sizeKey) {
        // 墨稿：五色都收起来，只剩墨（纸色和长卷的绢差不多，淡淡一层叠上去看不出边）
        for (let i = 0; i < radii.length; i++) radii[i] = 0
        g.pipeline.render()
        copy(this.under, 'grayscale(0.7) contrast(1.2)')
        for (let i = 0; i < radii.length; i++) radii[i] = savedR[i]
        this.underKey = this.sizeKey
      }
      g.pipeline.render()
      // 高处看下去隔着几百米空气，稍微提一点对比，把那层纱揭掉些
      copy(this.img, 'contrast(1.16) saturate(1.12) brightness(1.02)')
      this.imgKey = this.stateKey()
    } finally {
      for (let i = 0; i < radii.length; i++) radii[i] = savedR[i]
      cam.position.copy(saved.pos)
      cam.quaternion.copy(saved.quat)
      cam.fov = saved.fov
      cam.aspect = saved.aspect
      cam.near = saved.near
      cam.far = saved.far
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()
      U.uNight.value = us.night
      U.uDusk.value = us.dusk
      U.uMist.value = us.mist
      U.uRain.value = us.rain
      U.uWet.value = us.wet
      U.uSunDir.value.copy(us.sun)
      // 屏幕上换回游戏画面（测试工具截图读的是画布本身）
      g.pipeline.render()
    }
  }

  /** 开始一次预做：路变了只印新的点、只重算那一片；换了条路（读档、抽稀）就从头印 */
  private startJob(): void {
    const tr = this.g.save.data.trail
    const full = tr !== this.stampedTrail || tr.length < this.stampedN || this.builtSize !== this.sizeKey
    if (full) {
      this.field.fill(0)
      this.stampedTrail = tr
      this.stampedN = 0
    }
    this.job = {
      phase: 0,
      i: this.stampedN,
      trail: tr,
      n: tr.length,
      y0: full ? 0 : this.mh,
      y1: full ? this.mh - 1 : -1,
      x0: full ? 0 : this.mw,
      x1: full ? this.mw - 1 : -1,
    }
    // 旅人此刻站的地方也算走过（总在路的最后一个点四米以内）
    const p = this.g.player?.state.position
    if (p) this.stamp(p.x, p.z, this.job)
    else if (tr.length < 2) {
      const s = this.g.world.layout.spawn.pos
      this.stamp(s.x, s.z, this.job)
    }
  }

  /** 在 field 上印一个化开的圆点（椭圆：俯看时南北方向压扁），记下改动的范围 */
  private stamp(x: number, z: number, j: Job): void {
    const lake = this.lakeLevel()
    const y = Math.max(this.g.world.heightAt(x, z), lake)
    const a = this.toPaint(x, y, z, this._p)
    const ax = a.x / MASK_SCALE
    const ay = a.y / MASK_SCALE
    const b = this._v.set(x + REVEAL_R, y, z).project(this.cam)
    const c = this.crop
    const bx = ((b.x - c.x0) / (c.x1 - c.x0)) * this.W
    const by = ((c.y1 - b.y) / (c.y1 - c.y0)) * this.H
    const rx = Math.hypot(bx - a.x, by - a.y) / MASK_SCALE
    const d = this._v.set(x, y, z + REVEAL_R).project(this.cam)
    const dx = ((d.x - c.x0) / (c.x1 - c.x0)) * this.W
    const dy = ((c.y1 - d.y) / (c.y1 - c.y0)) * this.H
    const ry = Math.hypot(dx - ax * MASK_SCALE, dy - ay * MASK_SCALE) / MASK_SCALE
    if (!(rx > 0.5 && ry > 0.5)) return
    const mw = this.mw
    const mh = this.mh
    const x0 = Math.max(0, Math.floor(ax - rx))
    const x1 = Math.min(mw - 1, Math.ceil(ax + rx))
    const y0 = Math.max(0, Math.floor(ay - ry))
    const y1 = Math.min(mh - 1, Math.ceil(ay + ry))
    if (x0 > x1 || y0 > y1) return
    const f = this.field
    const irx = 1 / rx
    const iry = 1 / ry
    for (let py = y0; py <= y1; py++) {
      const qy = (py + 0.5 - ay) * iry
      const qy2 = qy * qy
      if (qy2 >= 1) continue
      const row = py * mw
      for (let px = x0; px <= x1; px++) {
        const qx = (px + 0.5 - ax) * irx
        const t2 = qx * qx + qy2
        if (t2 >= 1) continue
        const al = dabAlpha(Math.sqrt(t2))
        const o = row + px
        // 叠上去（和在画布上一层层盖黑点一样）
        f[o] += (1 - f[o]) * al
      }
    }
    if (x0 < j.x0) j.x0 = x0
    if (x1 > j.x1) j.x1 = x1
    if (y0 < j.y0) j.y0 = y0
    if (y1 > j.y1) j.y1 = y1
  }

  /** 预做往前推一段，最多 budget 毫秒 */
  private stepJob(budget: number): void {
    const j = this.job
    if (!j) return
    const t0 = performance.now()
    const tr = j.trail
    while (this.job === j) {
      if (j.phase === 0) {
        // 一、新走过的点印进 field
        const end = Math.min(j.n, j.i + 2 * 48)
        for (; j.i + 1 < end; j.i += 2) this.stamp(tr[j.i], tr[j.i + 1], j)
        if (j.i + 1 >= j.n) {
          this.stampedN = j.n
          j.phase = 1
          j.i = j.y0
        }
      } else if (j.phase === 1) {
        // 二、改动的那几行：按噪声阈值化开，描水渍线
        const end = Math.min(j.y1 + 1, j.i + 12)
        for (; j.i < end; j.i++) this.threshRow(j.i, j.x0, j.x1)
        if (j.i > j.y1) j.phase = 2
      } else if (j.phase === 2) {
        // 三、合成画心：原图 × 遮罩 + 水渍线（颜色刚变时先重画原图）
        if (this.imgKey !== this.stateKey() || this.underKey !== this.sizeKey) this.renderImage()
        this.composite(j)
        j.phase = 3
      } else {
        // 四、墨迹、补笔
        this.drawInk()
        this.builtImg = this.imgKey
        this.builtStrokes = this.strokesKey()
        this.builtSize = this.sizeKey
        this.job = null
        return
      }
      if (performance.now() - t0 > budget) return
    }
  }

  /** 噪声格点上的随机值，三层各一张表（只随大小变）：算阈值时直接查，不调函数 */
  private lat: Float32Array[] = []
  private latW: number[] = []

  private lattice(): void {
    const k = MASK_SCALE / 22
    const muls = [1, 2.7, 7.3]
    const seeds = [7, 11, 13]
    this.lat = []
    this.latW = []
    for (let o = 0; o < 3; o++) {
      const nx = Math.ceil(this.mw * k * muls[o]) + 2
      const ny = Math.ceil(this.mh * k * muls[o]) + 2
      const t = new Float32Array(nx * ny)
      for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) t[iy * nx + ix] = hash2(ix, iy, seeds[o])
      this.lat.push(t)
      this.latW.push(nx)
    }
  }

  /** 遮罩的一行：field → 化开的遮罩 + 水渍线（逐像素的小函数都写在循环里：返回小数的调用会装箱） */
  private threshRow(y: number, x0: number, x1: number): void {
    const mw = this.mw
    const f = this.field
    const th = this.th
    const md = this.maskData!.data
    const rd = this.rimData!.data
    const row = y * mw
    if (!this.thReady[y]) {
      // 噪声的尺度按 CSS 像素算（与遮罩分辨率无关）：三层值噪声 0.55 / 0.3 / 0.15
      if (this.lat.length === 0) this.lattice()
      const k = MASK_SCALE / 22
      for (let x = 0; x < mw; x++) th[row + x] = 0
      for (let o = 0; o < 3; o++) {
        const m = o === 0 ? 1 : o === 1 ? 2.7 : 7.3
        const wgt = o === 0 ? 0.55 : o === 1 ? 0.3 : 0.15
        const t = this.lat[o]
        const nx = this.latW[o]
        const fy0 = y * k * m
        const iy = Math.floor(fy0)
        const fy = fy0 - iy
        const sy = fy * fy * (3 - 2 * fy)
        const r0 = iy * nx
        const r1 = r0 + nx
        for (let x = 0; x < mw; x++) {
          const fx0 = x * k * m
          const ix = Math.floor(fx0)
          const fx = fx0 - ix
          const sx = fx * fx * (3 - 2 * fx)
          const a = t[r0 + ix]
          const b = t[r0 + ix + 1]
          const c = t[r1 + ix]
          const d = t[r1 + ix + 1]
          th[row + x] += wgt * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy)
        }
      }
      for (let x = 0; x < mw; x++) th[row + x] = 0.36 + (th[row + x] - 0.5) * 0.46
      this.thReady[y] = 1
    }
    for (let x = x0; x <= x1; x++) {
      const i = row + x
      const o = i * 4
      // 和画布一样按 8 位存透明度（阈值的边才和原先一模一样）
      const al = Math.round(f[i] * 255) / 255
      const t = th[i]
      if (al < t - 0.07) {
        md[o + 3] = 0
        rd[o + 3] = 0
        continue
      }
      let m = (al - (t - 0.07)) / 0.16
      m = m > 1 ? 1 : m
      md[o + 3] = Math.round(m * m * (3 - 2 * m) * 255)
      // 水渍线：颜色洇到边上停住的那一道，比里面稍深
      const q = (al - t - 0.05) / 0.06
      rd[o + 3] = al > t - 0.04 ? Math.round(Math.exp(-q * q) * 255) : 0
    }
  }

  private composite(j: Job): void {
    const mx = Math.max(0, j.x0)
    const my = Math.max(0, j.y0)
    const mw = j.x1 - mx + 1
    const mh = j.y1 - my + 1
    if (mw > 0 && mh > 0) {
      this.mask.getContext('2d')!.putImageData(this.maskData!, 0, 0, mx, my, mw, mh)
      this.rim.getContext('2d')!.putImageData(this.rimData!, 0, 0, mx, my, mw, mh)
    }
    const ctx = this.canvas.getContext('2d')!
    const cw = this.canvas.width
    const ch = this.canvas.height
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, cw, ch)
    ctx.drawImage(this.img, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(this.mask, 0, 0, cw, ch)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 0.2
    ctx.drawImage(this.rim, 0, 0, cw, ch)
    ctx.globalAlpha = 1
  }

  /** 墨迹：走过的路，一点一点；越早的越淡。再画补过的笔 */
  private drawInk(): void {
    const save = this.g.save.data
    const ic = this.ink.getContext('2d')!
    const pr = this.pr
    ic.setTransform(1, 0, 0, 1, 0, 0)
    ic.clearRect(0, 0, this.ink.width, this.ink.height)
    ic.setTransform(pr, 0, 0, pr, 0, 0)
    const lake = this.lakeLevel()
    const a = this._p
    const tr = save.trail
    const n = tr.length / 2
    const stride = n > 1500 ? 2 : 1
    ic.fillStyle = MAP_INK
    for (let i = 0; i < n; i += stride) {
      if (i % 2 === 1) continue
      const x = tr[i * 2]
      const z = tr[i * 2 + 1]
      this.toPaint(x, Math.max(this.g.world.heightAt(x, z), lake), z, a)
      const age = n > 1 ? i / (n - 1) : 1
      const jt = hash2(i, 3, 5)
      ic.globalAlpha = (0.3 + 0.5 * age) * (0.75 + 0.25 * jt)
      ic.beginPath()
      ic.arc(a.x, a.y, 0.95 + 0.55 * jt, 0, Math.PI * 2)
      ic.fill()
    }
    ic.globalAlpha = 1
    // 补笔：编码归 game/strokes.ts，接上 setMapStrokes 才画（见上面 setMapStrokes 的说明）
    if (strokePainter && save.strokes) {
      ic.save()
      ic.strokeStyle = MAP_INK
      ic.fillStyle = MAP_INK
      ic.lineCap = 'round'
      strokePainter(ic, save.strokes, (x, y, z) => this.toPaint(x, y, z, this._p))
      ic.restore()
    }
  }

  // ───────────────────────────── 印、地名、旅人、跋 ─────────────────────────────

  /** 打开时：地名、印、坐处、小舟（变了才重排）；旅人；跋与引首 */
  private marks(): void {
    const g = this.g
    const save = g.save.data
    const red = !!g.pigments?.has('red')
    const a = { x: 0, y: 0 }
    const b = { x: 0, y: 0 }
    const vh = window.innerHeight / 100
    const boxes: { x0: number; y0: number; x1: number; y1: number }[] = []

    // 旅人先占位
    const p = g.player?.state.position
    if (p) {
      this.toPaint(p.x, p.y, p.z, a)
      const yaw = g.player.state.yaw
      this.toPaint(p.x - Math.sin(yaw) * 20, p.y, p.z - Math.cos(yaw) * 20, b)
      const ang = Math.atan2(b.x - a.x, -(b.y - a.y))
      this.me.style.left = `${a.x}px`
      this.me.style.top = `${a.y}px`
      this.me.style.setProperty('--rot', `${ang}rad`)
      this.me.classList.toggle('lb-red', red)
      boxes.push({ x0: a.x - 1.2 * vh, y0: a.y - 1.2 * vh, x1: a.x + 1.2 * vh, y1: a.y + 1.2 * vh })
    }

    const boat = save.boat
    const seats = save.seats ?? []
    const found = ORDER.map((id) => (g.pigments?.has(id) ? 1 : 0)).join('')
    const key = `${this.sizeKey}|${found}|${save.landmarks.length}|${seats.join(',')}|${boat ? `${boat.x.toFixed(0)},${boat.z.toFixed(0)},${boat.yaw.toFixed(1)}` : ''}|${p ? `${a.x.toFixed(0)},${a.y.toFixed(0)}` : ''}`
    if (key !== this.labelKey) {
      this.labelKey = key
      this.placeLabels(boxes, vh, red)
    }

    // —— 跋与引首 ——
    const count = ORDER.filter((id2) => g.pigments?.has(id2)).length
    ORDER.forEach((id2, i) => this.squares[i].classList.toggle('lb-on', !!g.pigments?.has(id2)))
    this.lineEl.textContent = PROGRESS_LINES[Math.min(count, 5)]
    this.timeEl.textContent = `游了${wanderTime(save.playTime ?? 0)}`
    this.headSeal.innerHTML = sealSvg('卷首', red ? { kind: 'zhu', color: CINNABAR } : { kind: 'zhu', color: '#1e1a18' })
    this.foot.innerHTML = `<span class="lb-key">〔${keyLabel(g, 'map')}〕</span>收卷`
  }

  private placeLabels(boxes: { x0: number; y0: number; x1: number; y1: number }[], vh: number, red: boolean): void {
    const g = this.g
    const save = g.save.data
    const a = { x: 0, y: 0 }
    const b = { x: 0, y: 0 }
    this.labels.innerHTML = ''
    const pad = 0.3 * vh
    const hit = (bx: { x0: number; y0: number; x1: number; y1: number }) =>
      boxes.some((o) => bx.x0 < o.x1 + pad && bx.x1 > o.x0 - pad && bx.y0 < o.y1 + pad && bx.y1 > o.y0 - pad)

    // 颜料处：找到了是印；还没找到，是一小点颜料本色（像画稿上先点了一点色，提醒那儿该着色）
    for (const sid of ORDER) {
      const site = g.world.layout.pigments.find((s) => s.id === sid)
      if (!site) continue
      this.toPaint(site.pos.x, site.pos.y, site.pos.z, a)
      if (!g.pigments?.has(sid)) {
        const d = el('div', 'lb-map-dab', this.labels)
        d.style.left = `${a.x}px`
        d.style.top = `${a.y}px`
        d.style.setProperty('--c', PIGMENTS[sid].css)
        d.style.setProperty('--r', `${Math.round((hash2(PIGMENTS[sid].index, 9, 4) - 0.5) * 70)}deg`)
        boxes.push({ x0: a.x - 0.9 * vh, y0: a.y - 0.7 * vh, x1: a.x + 0.9 * vh, y1: a.y + 0.7 * vh })
        continue
      }
      const s = el('div', 'lb-map-pig', this.labels)
      const tall = Array.from(site.place).length === 2
      s.innerHTML = sealSvg(site.place, { kind: 'bai', color: PIGMENTS[sid].css, tall })
      s.style.left = `${a.x}px`
      s.style.top = `${a.y}px`
      const w = 2.3 * vh
      const h = tall ? 3.45 * vh : w
      boxes.push({ x0: a.x - w / 2, y0: a.y - h / 2, x1: a.x + w / 2, y1: a.y + h / 2 })
    }

    // 坐过的地方：一个坐着的小人，旁边一方印（朱砂之前是墨印），再一句小字
    const seats = save.seats ?? []
    for (const st of seatMarks) {
      if (!seats.includes(st.id)) continue
      this.toPaint(st.pos.x, st.pos.y, st.pos.z, a)
      const fig = el('div', 'lb-map-sitter', this.labels)
      fig.innerHTML = SITTER_SVG
      fig.style.left = `${a.x}px`
      fig.style.top = `${a.y}px`
      const figBox = { x0: a.x - 0.6 * vh, y0: a.y - 1.5 * vh, x1: a.x + 0.6 * vh, y1: a.y + 0.15 * vh }
      // 印：先试右上，再试左上（贴着小人，不和它自己比）
      // 和坐着时画上钤的是同一方印（白文、竖长）
      const sw = 1.2 * vh
      const tall = true
      const sh = sw * 1.5
      let sx = a.x + 0.8 * vh
      const sy = a.y - 1.6 * vh
      let sb = { x0: sx, y0: sy, x1: sx + sw, y1: sy + sh }
      if (hit(sb)) {
        sx = a.x - 0.75 * vh - sw
        sb = { x0: sx, y0: sy, x1: sx + sw, y1: sy + sh }
      }
      if (!hit(sb)) {
        const s = el('div', 'lb-map-seat-seal', this.labels)
        s.innerHTML = sealSvg(st.seal, { kind: 'bai', color: red ? CINNABAR : '#1e1a18', tall })
        s.style.left = `${sx}px`
        s.style.top = `${sy}px`
        boxes.push(sb)
      }
      // 小字：竖写一句，在人的另一边
      const fs = 1.12 * vh
      const len = Array.from(st.line).length
      const lh = len * fs * 1.06
      const lw = fs * 1.1
      const right = sx < a.x
      const lx = right ? a.x + 0.8 * vh : a.x - 0.8 * vh - lw
      const lb = { x0: lx, y0: a.y - 1.6 * vh, x1: lx + lw, y1: a.y - 1.6 * vh + lh }
      if (!hit(lb)) {
        const t = el('div', 'lb-map-verse lb-vert', this.labels)
        t.textContent = st.line
        t.style.left = `${lb.x0}px`
        t.style.top = `${lb.y0}px`
        boxes.push(lb)
      }
      boxes.push(figBox)
    }

    // 小舟：停在哪儿，一笔弯弯的船身，顺着船头
    const boat = save.boat
    if (boat) {
      const lake = this.lakeLevel()
      const y = Math.max(g.world.heightAt(boat.x, boat.z), lake)
      this.toPaint(boat.x, y, boat.z, a)
      this.toPaint(boat.x - Math.sin(boat.yaw) * 12, y, boat.z - Math.cos(boat.yaw) * 12, b)
      const ang = Math.atan2(b.y - a.y, b.x - a.x)
      const bt = el('div', 'lb-map-boat', this.labels)
      bt.innerHTML = BOAT_SVG
      bt.style.left = `${a.x}px`
      bt.style.top = `${a.y}px`
      // 船身是横着画的：船头朝右。画面上看船头朝左时翻过来，篷不至于倒挂
      const flip = Math.cos(ang) < 0
      bt.style.transform = `translate(-50%, -50%) rotate(${flip ? ang + Math.PI : ang}rad)${flip ? ' scaleX(-1)' : ''}`
      boxes.push({ x0: a.x - 1.2 * vh, y0: a.y - 0.6 * vh, x1: a.x + 1.2 * vh, y1: a.y + 0.6 * vh })
    }

    const known = new Set(save.landmarks)
    const lms = g.world.layout.landmarks.filter((l) => known.has(l.id)).sort((l1, l2) => rankOf(l1) - rankOf(l2))
    const fs = 1.55 * vh
    for (const l of lms) {
      const lp = l.end ? l.pos.clone().lerp(l.end, 0.5) : l.pos
      this.toPaint(lp.x, lp.y, lp.z, a)
      const len = Array.from(l.name).length
      const h = len * fs * 1.08
      const w = fs * 1.15
      // 名字竖写在点的右边，上端略高于点
      const bx = { x0: a.x + 0.35 * vh, y0: a.y - 0.7 * vh, x1: a.x + 0.35 * vh + w, y1: a.y - 0.7 * vh + h }
      let ok = !hit(bx)
      let left = false
      if (!ok) {
        const lx = { x0: a.x - 0.35 * vh - w, y0: bx.y0, x1: a.x - 0.35 * vh, y1: bx.y1 }
        if (!hit(lx)) {
          ok = true
          left = true
          bx.x0 = lx.x0
          bx.x1 = lx.x1
        }
      }
      const dot = el('div', 'lb-map-dot', this.labels)
      dot.style.left = `${a.x}px`
      dot.style.top = `${a.y}px`
      if (!ok) continue
      boxes.push(bx)
      const t = el('div', 'lb-map-name lb-vert', this.labels)
      t.textContent = l.name
      t.style.left = `${bx.x0}px`
      t.style.top = `${bx.y0}px`
      if (left) t.classList.add('lb-left')
    }
  }
}

/** 坐着的小人：斗笠、袍子、盘着的腿，脚底一笔地。原点在人坐的地方 */
const SITTER_SVG =
  '<svg viewBox="-9 -17 18 18.5" class="lb-map-sitter-svg">' +
  '<path d="M -4.6 -11.4 Q 0 -15.6 4.6 -11.4 Q 0 -12.3 -4.6 -11.4 Z"/>' +
  '<circle cx="0" cy="-10.2" r="1.5"/>' +
  '<path d="M -0.6 -9 C -3 -7.2 -3.8 -4 -4.2 -1.4 L 5.2 -0.6 C 4.6 -1.8 2.6 -2 1.8 -2.4 C 1.6 -5 1.4 -7.4 0.8 -9 Z"/>' +
  '<path d="M -7.5 0.6 Q 0 -0.4 7.5 0.6" fill="none" stroke-width="0.8" stroke-linecap="round"/>' +
  '</svg>'

/** 小舟：一弯船身、一顶篷，船头朝右 */
const BOAT_SVG =
  '<svg viewBox="-12 -5 24 8" class="lb-map-boat-svg">' +
  '<path d="M -10.5 -0.6 Q -2 3.6 10.5 -1.6 Q 1 1.2 -10.5 -0.6 Z"/>' +
  '<path d="M -4.2 -0.2 Q -1.2 -4.2 2.6 -0.6" fill="none" stroke-width="1.1" stroke-linecap="round"/>' +
  '</svg>'
