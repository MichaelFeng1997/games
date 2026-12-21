// 启动时用代码“画”出来的几张共享贴图：噪声、笔触、绢纹。
// 全部可无缝平铺、带 mipmap，所有材质通过共享 uniform 取用（见 render/uniforms.ts、render/glsl.ts）。
//
// 为什么要烘成贴图：每个像素现算几十次哈希噪声太贵；而且笔触这种东西要有“起笔、行笔、收笔”，
// 用一张画好的笔触图比用噪声硬凑像得多，也便宜得多。

import * as THREE from 'three'
import { hash2, mulberry32 } from '../core/math'

const TAU = Math.PI * 2

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** 周期为 period 格的值噪声（x、y 以“格”为单位），返回 [0,1] */
function pnoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const w = (i: number) => ((i % period) + period) % period
  const a = hash2(w(ix), w(iy), seed)
  const b = hash2(w(ix + 1), w(iy), seed)
  const c = hash2(w(ix), w(iy + 1), seed)
  const d = hash2(w(ix + 1), w(iy + 1), seed)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

/** 可平铺的分形噪声：u、v ∈ [0,1)，base 是最低一层的格数 */
function pfbm(u: number, v: number, base: number, octaves: number, seed: number): number {
  let amp = 0.5
  let sum = 0
  let norm = 0
  let p = base
  for (let i = 0; i < octaves; i++) {
    sum += amp * pnoise(u * p, v * p, p, seed + i * 131)
    norm += amp
    amp *= 0.5
    p *= 2
  }
  return sum / norm
}

function finish(tex: THREE.DataTexture, anisotropy = 1): THREE.DataTexture {
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = anisotropy
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

// ───────────────────────────── 噪声 ─────────────────────────────

/**
 * 噪声贴图 256²：
 *   R、G —— 两张互不相关的分形噪声（最低一层 8 格，4 层），均值约 0.5
 *   B    —— 单层平滑噪声（32 格）
 *   A    —— 每个像素独立的白噪声（撒点、抖动用）
 */
export function makeNoiseTexture(): THREE.DataTexture {
  const n = 256
  const data = new Uint8Array(n * n * 4)
  const rand = mulberry32(90210)
  // 分形噪声的值集中在中段，这里把对比度拉开一些，阈值用起来更顺手
  const stretch = (v: number) => Math.min(1, Math.max(0, (v - 0.5) * 1.55 + 0.5))
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n
      const v = y / n
      const i = (y * n + x) * 4
      data[i] = Math.round(stretch(pfbm(u, v, 8, 4, 11)) * 255)
      data[i + 1] = Math.round(stretch(pfbm(u, v, 8, 4, 977)) * 255)
      data[i + 2] = Math.round(pnoise(u * 32, v * 32, 32, 4242) * 255)
      data[i + 3] = Math.floor(rand() * 256)
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = 'lb-noise'
  return finish(tex)
}

// ───────────────────────────── 真迹：笔印图集、绢、旧色 ─────────────────────────────
//
// 三张 8 位灰度 PNG（public/tex/，由 tools/assets/tex/build.mjs 从博物馆的 CC0 扫描做出来，来源见 CREDITS.md）：
//   stamps.png 笔印图集：宋元明画上取下来的一笔笔真迹（披麻长线、苔点、斧劈侧锋、松针、点叶），白 = 墨
//   silk.png   绢的经纬（赵孟頫《江村渔乐》的绢），silk 只给最后一遍（FINAL）用
//   stain.png  绢上的旧色（同一卷），同上
// 笔触图（下面的 makeBrushTexture / makeFupiTexture / makeRockTexture）的章法——每一笔落在哪、多长、什么等级——
// 照旧由代码定；有了图集，每一笔“长什么样”换成真迹。图集没到（加载失败）就照旧用代码画的笔。

/**
 * 笔印图集的排法（图集像素）。每族的格子从 (x, y) 起，每格 w×h，一行 cols 格，共 count 格。
 * 每一笔的走向一律朝 +V：格子上方是起笔，下方是收笔；横向居中。与 tools/assets/tex/manifest.json 的 stampLayout 一致。
 *   pima    披麻长线（芥子园画传的版刻线 + 陈洪绶的线），32×256
 *   fupi    斧劈侧锋的笔肚（夏圭：湿笔里一丝丝的飞白），128×256，是一块“笔里面的样子”，不是整笔的外形
 *   moss    苔点（陈洪绶山脊上的点、点叶里的单点），32×32
 *   pine    松针（赵孟頫的一簇簇放射的针），128×128
 *   cluster 点叶成团（陈洪绶），128×128
 */
export const STAMP_LAYOUT = {
  pima: { x: 0, y: 0, w: 32, h: 256, cols: 16, count: 16 },
  fupi: { x: 512, y: 0, w: 128, h: 256, cols: 4, count: 8 },
  moss: { x: 0, y: 256, w: 32, h: 32, cols: 16, count: 32 },
  pine: { x: 0, y: 384, w: 128, h: 128, cols: 4, count: 8 },
  cluster: { x: 512, y: 512, w: 128, h: 128, cols: 4, count: 8 },
} as const
export type StampFamily = keyof typeof STAMP_LAYOUT

export interface StampRect {
  x: number
  y: number
  w: number
  h: number
}

/** 笔印图集（CPU 上的像素 + 按需建的 GPU 贴图）。拿法：await loadStamps() 或 getStamps() */
export interface Stamps {
  readonly width: number
  readonly height: number
  /** 图集像素，单通道 0..255（白 = 墨），行优先，第 0 行在上 */
  readonly data: Uint8Array
  /** 每族里有笔的格子（空格子不算）：cells[fam][i] 是格子在这一族里的编号 */
  readonly cells: Record<StampFamily, number[]>
  /** 一族有几笔可用 */
  count(fam: StampFamily): number
  /** 第 i 笔（0..count-1）在图集里的位置（像素） */
  rect(fam: StampFamily, i: number): StampRect
  /** 第 i 笔在 (u, v) 处的墨 0..1：u 横（0..1），v 沿笔（0 起笔 … 1 收笔）；格子外是 0。双线性 */
  sample(fam: StampFamily, i: number, u: number, v: number): number
  /** 第 i 笔的“笔宽”：墨的平均横宽占格子宽的比例（披麻用来按想要的粗细横向缩放） */
  breadth(fam: StampFamily, i: number): number
  /**
   * 第 i 笔在 v 处（0 起笔 … 1 收笔）墨的横向中心（0..1，抹平过）。真迹的线本身是弯的；
   * 想让笔走的路线由自己定、只借真迹的粗细起伏和笔里的枯润时，取 u + centre(v) − 0.5（披麻就是这样用的）。
   */
  centre(fam: StampFamily, i: number, v: number): number
  /**
   * 着色器里用的贴图（单通道，R = 墨，带 mipmap、夹边，第一次调用时建）。
   * uv = (像素 x / width, 像素 y / height)，y 从图集上方算起（DataTexture 不翻转），rect() 给的就是这套像素坐标。
   */
  texture(): THREE.DataTexture
}

interface GreyImage {
  width: number
  height: number
  data: Uint8Array
}

/** 取一张灰度 PNG 的像素（不做色彩空间转换：文件里存的是多少就是多少） */
async function loadGrey(url: string): Promise<GreyImage> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const cv = document.createElement('canvas')
  cv.width = bmp.width
  cv.height = bmp.height
  const ctx = cv.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('canvas 2d 不可用')
  ctx.drawImage(bmp, 0, 0)
  const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data
  const data = new Uint8Array(bmp.width * bmp.height)
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4]
  // （close() 之后 bmp.width / height 变成 0：先记下来）
  const { width, height } = bmp
  bmp.close()
  return { width, height, data }
}

function texUrl(name: string): string {
  return `${import.meta.env.BASE_URL}tex/${name}`
}

function makeStamps(img: GreyImage): Stamps {
  const { width, height, data } = img
  const cells = {} as Record<StampFamily, number[]>
  const breadths = {} as Record<StampFamily, number[]>
  const centres = {} as Record<StampFamily, Float32Array[]>
  const cellRect = (fam: StampFamily, k: number): StampRect => {
    const L = STAMP_LAYOUT[fam]
    return { x: L.x + (k % L.cols) * L.w, y: L.y + Math.floor(k / L.cols) * L.h, w: L.w, h: L.h }
  }
  for (const fam of Object.keys(STAMP_LAYOUT) as StampFamily[]) {
    cells[fam] = []
    breadths[fam] = []
    centres[fam] = []
    for (let k = 0; k < STAMP_LAYOUT[fam].count; k++) {
      const r = cellRect(fam, k)
      let mass = 0
      let rows = 0
      const cx = new Float32Array(r.h).fill(-1)
      for (let y = 0; y < r.h; y++) {
        let row = 0
        let mx = 0
        for (let x = 0; x < r.w; x++) {
          const a = data[(r.y + y) * width + r.x + x]
          row += a
          mx += a * (x + 0.5)
        }
        if (row > 255) {
          rows++
          cx[y] = mx / row / r.w
        }
        mass += row
      }
      // 空格子（这一族没取满）跳过
      if (mass < 255 * 6) continue
      cells[fam].push(k)
      breadths[fam].push(mass / 255 / Math.max(rows, 1) / r.w)
      // 中心线：没有墨的行接上最近的有墨的行，再抹平（窗口约格子高的 1/16）
      let last = 0.5
      for (let y = 0; y < r.h; y++) if (cx[y] >= 0) { last = cx[y]; break }
      for (let y = 0; y < r.h; y++) cx[y] = cx[y] >= 0 ? (last = cx[y]) : last
      const rad = Math.max(2, Math.round(r.h / 32))
      const sm = new Float32Array(r.h)
      for (let y = 0; y < r.h; y++) {
        let acc = 0
        let n = 0
        for (let d = -rad; d <= rad; d++) {
          const yy = Math.min(r.h - 1, Math.max(0, y + d))
          acc += cx[yy]
          n++
        }
        sm[y] = acc / n
      }
      centres[fam].push(sm)
    }
  }
  let tex: THREE.DataTexture | null = null
  const st: Stamps = {
    width,
    height,
    data,
    cells,
    count: (fam) => cells[fam].length,
    rect: (fam, i) => cellRect(fam, cells[fam][((i % cells[fam].length) + cells[fam].length) % cells[fam].length]),
    breadth: (fam, i) => breadths[fam][((i % cells[fam].length) + cells[fam].length) % cells[fam].length],
    centre(fam, i, v) {
      const c = centres[fam][((i % cells[fam].length) + cells[fam].length) % cells[fam].length]
      return c[Math.min(c.length - 1, Math.max(0, Math.floor(v * c.length)))]
    },
    sample(fam, i, u, v) {
      if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return 0
      const r = st.rect(fam, i)
      const fx = u * r.w - 0.5
      const fy = v * r.h - 0.5
      const x0 = Math.max(0, Math.floor(fx))
      const y0 = Math.max(0, Math.floor(fy))
      const x1 = Math.min(r.w - 1, x0 + 1)
      const y1 = Math.min(r.h - 1, y0 + 1)
      const tx = Math.min(1, Math.max(0, fx - x0))
      const ty = Math.min(1, Math.max(0, fy - y0))
      const row0 = (r.y + y0) * width + r.x
      const row1 = (r.y + y1) * width + r.x
      const a = data[row0 + x0] + (data[row0 + x1] - data[row0 + x0]) * tx
      const b = data[row1 + x0] + (data[row1 + x1] - data[row1 + x0]) * tx
      return (a + (b - a) * ty) / 255
    },
    texture() {
      if (tex) return tex
      tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType)
      tex.name = 'lb-stamps'
      tex.wrapS = THREE.ClampToEdgeWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
      tex.magFilter = THREE.LinearFilter
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.generateMipmaps = true
      tex.unpackAlignment = 1
      tex.colorSpace = THREE.NoColorSpace
      tex.needsUpdate = true
      return tex
    },
  }
  return st
}

let stampsNow: Stamps | null = null
let stampsLoading: Promise<Stamps | null> | null = null

/**
 * 笔印图集（public/tex/stamps.png）。第一次调用时开始加载，之后返回同一个 promise；加载失败给 null（请退回代码画的笔）。
 * 别的模块（松、枫、水……）要用真迹的笔，就从这里拿：CPU 上 sample() 一笔笔烘进自己的贴图，或者 texture() 交给着色器。
 * 启动流程会等它（见 render/texAssets.ts 在 g.assets 里的登记），所以系统 init 之后 getStamps() 就有了。
 */
export function loadStamps(): Promise<Stamps | null> {
  if (!stampsLoading) {
    stampsLoading = loadGrey(texUrl('stamps.png')).then(
      (img) => (stampsNow = makeStamps(img)),
      (err) => {
        console.warn('[textures] 笔印图集没能加载，用代码画的笔', err)
        return null
      },
    )
  }
  return stampsLoading
}

/** 已经到了的笔印图集（还没到或失败时是 null） */
export function getStamps(): Stamps | null {
  return stampsNow
}

function greyTexture(img: GreyImage, name: string, wrap: THREE.Wrapping, anisotropy: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(img.data, img.width, img.height, THREE.RedFormat, THREE.UnsignedByteType)
  tex.name = name
  tex.flipY = false
  tex.unpackAlignment = 1
  tex.wrapS = wrap
  tex.wrapT = wrap
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = anisotropy
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

/** 绢的经纬（silk.png，512² 无缝，0.5 = 平均）。失败给 null */
export function loadSilkTexture(anisotropy = 1): Promise<THREE.DataTexture | null> {
  return loadGrey(texUrl('silk.png')).then(
    (img) => greyTexture(img, 'lb-silk', THREE.RepeatWrapping, anisotropy),
    (err) => {
      console.warn('[textures] 绢纹没能加载，用代码画的绢', err)
      return null
    },
  )
}

/** 绢上的旧色（stain.png，0.5 = 平均，镜像平铺）。失败给 null */
export function loadStainTexture(): Promise<THREE.DataTexture | null> {
  return loadGrey(texUrl('stain.png')).then(
    (img) => greyTexture(img, 'lb-stain', THREE.MirroredRepeatWrapping, 1),
    (err) => {
      console.warn('[textures] 绢上的旧色没能加载，用噪声', err)
      return null
    },
  )
}

/** 从笔印族里按位置挑一笔（不动画笔触用的那串随机数，笔落在哪里和没有图集时一样） */
function pickStamp(st: Stamps, fam: StampFamily, x: number, y: number, salt: number): number {
  return Math.floor(hash2(Math.round(x * 7.3), Math.round(y * 5.1), salt) * st.count(fam))
}

// ───────────────────────────── 笔触 ─────────────────────────────

/** 一张灰度画布：往上“画”笔触，四边回绕 */
class Sheet {
  readonly n: number
  readonly px: Float32Array
  constructor(n: number) {
    this.n = n
    this.px = new Float32Array(n * n)
  }
  /** 取较大值（笔触叠在一起不变黑，保留各自的浓淡） */
  put(x: number, y: number, v: number): void {
    const n = this.n
    const i = (((y % n) + n) % n) * n + (((x % n) + n) % n)
    if (v > this.px[i]) this.px[i] = v
  }
  /** 一个软边的圆点：半径 r（像素），中心浓度 v */
  dab(cx: number, cy: number, r: number, v: number): void {
    const R = Math.ceil(r + 1)
    const x0 = Math.round(cx)
    const y0 = Math.round(cy)
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const d = Math.hypot(x0 + dx - cx, y0 + dy - cy)
        const cov = Math.min(1, Math.max(0, r - d + 0.5))
        if (cov > 0) this.put(x0 + dx, y0 + dy, cov * v)
      }
    }
  }
}

// 每一笔都有自己的“浓淡等级” tier（0.3..1），存成笔触的最大值：
// 着色器里拿一个阈值去取（strokeInk），疏处只剩最重的几笔，密处全部画上；
// 接近阈值的那几笔只露出笔心，自然就又细又短。

/**
 * 一笔中锋线：自上而下，起笔一顿，行笔有提按、微微摆动，收笔渐细渐枯。披麻皴、草叶、线描都用它。
 * (x,y) 起笔处，len 长，w 最粗处的半宽，lean 每走一个像素往旁边偏多少，bend 整笔的弯度。
 */
function centerStroke(
  s: Sheet,
  rand: () => number,
  x: number,
  y: number,
  len: number,
  w: number,
  tier: number,
  lean: number,
  bend: number,
  flow?: { ph: number; wig: number; y0: number },
): void {
  const ph1 = rand() * TAU
  const ph2 = rand() * TAU
  const ph3 = rand() * TAU
  const wig = 0.3 + rand() * 0.6
  const dryStart = 0.45 + rand() * 0.45
  const seed = Math.floor(rand() * 1e6)
  const head = 0.03 + rand() * 0.05
  const st = stampsNow
  if (st && st.count('pima') > 0) {
    // 真迹：笔走的路线照旧（摆动、弯、顺着一束的势），每一行横着取这一笔在这里的墨
    const id = pickStamp(st, 'pima', x, y, seed)
    const mirror = hash2(seed, 3, 17) < 0.5
    // 按想要的粗细横着缩放：图集里这一笔的笔宽 × 长度换算 → 想要的 2w（真迹本身的粗细起伏、起收笔都留着）
    const natural = Math.max(st.breadth('pima', id) * STAMP_LAYOUT.pima.w, 1) * (len / (STAMP_LAYOUT.pima.h * 0.94))
    const sx = Math.min(2.6, Math.max(0.55, (2 * w) / natural)) * (len / (STAMP_LAYOUT.pima.h * 0.94))
    const halfSpan = (STAMP_LAYOUT.pima.w / 2) * sx
    const rows = Math.ceil(len / 0.94)
    for (let k = 0; k <= rows; k++) {
      const t = k / rows
      const j = t * len / 0.94 - len * 0.03
      let cx = x + lean * j + bend * t * t + Math.sin(t * 3.7 + ph1) * wig * 0.6 + Math.sin(t * 13.0 + ph2) * wig * 0.15
      if (flow) cx += Math.sin((y + j - flow.y0) * 0.014 + flow.ph) * flow.wig
      const yy = Math.round(y + j)
      const x0 = Math.floor(cx - halfSpan)
      const x1 = Math.ceil(cx + halfSpan)
      // 路线由上面的章法定：真迹自己的弯（中心线）扣掉，只留粗细起伏、起收笔和笔里的枯润
      const uc = st.centre('pima', id, t) - 0.5
      // 只取笔心附近（真迹里挨着这一笔的别的笔、旁逸的小枝不要）
      const core = st.breadth('pima', id) * 1.25
      for (let px = x0; px <= x1; px++) {
        let u = 0.5 + (px - cx) / (STAMP_LAYOUT.pima.w * sx)
        if (mirror) u = 1 - u
        const off = Math.abs(u - 0.5)
        u += uc
        const v = st.sample('pima', id, u, t) * (1 - Math.min(1, Math.max(0, (off - core) / (core * 0.4))))
        if (v > 0.01) s.put(px, yy, tier * v * (1 - 0.15 * t))
      }
    }
    return
  }
  const steps = Math.ceil(len * 2)
  for (let k = 0; k <= steps; k++) {
    const t = k / steps
    const j = t * len
    let cx = x + lean * j + bend * t * t + Math.sin(t * 3.7 + ph1) * wig + Math.sin(t * 13.0 + ph2) * wig * 0.3
    // 一束里的几笔顺着同一股势走
    if (flow) cx += Math.sin((y + j - flow.y0) * 0.014 + flow.ph) * flow.wig
    // 提按：起笔略重，中段粗细起伏，后三分之一收细
    const taper = Math.min(1, t / head) * Math.min(1, (1 - t) / 0.4)
    const ww = w * (0.22 + 0.78 * Math.pow(taper, 0.75)) * (0.72 + 0.28 * Math.sin(t * 7.0 + ph3))
    // 墨：起笔饱，往下渐淡；后半段枯笔，时断时续
    const dry = Math.max(0, (t - dryStart) / (1 - dryStart))
    const gap = dry > 0 && hash2(Math.floor(j / 7), 3, seed) < dry * 0.75 ? 0.18 : 1
    s.dab(cx, y + j, ww, tier * (1 - 0.28 * t) * gap)
  }
}

/**
 * 披麻皴：长而微曲的中锋线，像披散的麻缕。成束出现，一束里几笔大致平行、长短参差、疏密不匀，
 * 束与束之间留空；每束顶上再补两三笔短的，起笔处因此最密。S 是相对 512 的放大倍数。
 */
function drawPima(s: Sheet, rand: () => number, S: number): void {
  const n = s.n
  // 摆在抖动过的格子上：疏密大致均匀，着色器才好用阈值控制
  const grid = 7
  for (let b = 0; b < grid * grid; b++) {
    const bx = ((b % grid) + rand()) * (n / grid)
    const by = (Math.floor(b / grid) + rand()) * (n / grid)
    const lean = (rand() - 0.5) * 0.2
    const count = 4 + Math.floor(rand() * 6)
    const level = 0.3 + rand() * 0.7
    const bend = (rand() - 0.5) * 26 * S
    const baseLen = (42 + rand() * 70) * S
    const flow = { ph: rand() * TAU, wig: (1.2 + rand() * 2.6) * S, y0: by }
    let x = bx
    for (let k = 0; k < count; k++) {
      x += (2.8 + rand() * rand() * 11) * S
      const tier = Math.min(1, Math.max(0.3, level + (rand() - 0.5) * 0.36))
      const len = baseLen * (0.5 + rand() * 0.9)
      centerStroke(s, rand, x, by + (rand() - 0.5) * 40 * S, len, (0.7 + rand() * 0.95) * S, tier, lean + (rand() - 0.5) * 0.03, bend, flow)
      // 短的补笔
      if (rand() < 0.4) {
        centerStroke(s, rand, x + (rand() - 0.5) * 6 * S, by + (rand() - 0.3) * 30 * S, len * (0.15 + rand() * 0.2), (0.7 + rand() * 0.7) * S, Math.max(0.3, tier - 0.1), lean, bend * 0.2, flow)
      }
    }
  }
}

/**
 * 斧劈皴的“底”：一块石面上的一组笔，分两张存——
 *   pres 有没有这一笔：整组同一个“等级”，组内是平的（着色器拿阈值取的时候整组一起淡入淡出，
 *        不会像旧做法那样只剩一个个尖头，看着像碎玻璃）
 *   tone 这一笔多浓：石棱的勾线最浓，侧锋笔尖一侧浓、笔根一侧淡，尾巴是枯笔
 *   moss 石棱上头的苔点
 */
interface FupiSheets {
  pres: Sheet
  tone: Sheet
  moss: Sheet
}

/**
 * 一笔侧锋：笔卧倒了斜着拖下去，是一个楔形的面，不是一条线。
 * 起笔的那条边斜切，笔尖一侧墨饱、边缘利，笔根一侧墨淡；往下拖，笔身收窄，
 * 一缕缕笔毛先后干掉，尾巴散成顺着笔势的几丝飞白。逐像素算，面是实的，飞白是一丝丝的。
 */
function sideStroke(f: FupiSheets, rand: () => number, x: number, y: number, len: number, width: number, ang: number, tier: number, ink: number, flip: number): void {
  const dx = Math.sin(ang)
  const dy = Math.cos(ang)
  const nx = dy * flip
  const ny = -dx * flip
  const chisel = 0.04 + rand() * 0.16
  const narrow = 0.55 + rand() * 0.35
  const dryAt = 0.35 + rand() * 0.3
  const bendK = (rand() - 0.5) * 0.6
  const seed = Math.floor(rand() * 1e6)
  // 真迹：笔肚里一丝丝的飞白、浓淡取夏圭的湿笔（外形——斜切的起笔、收窄、笔根淡——照旧由代码定）
  const st = stampsNow && stampsNow.count('fupi') > 0 ? stampsNow : null
  const sid = st ? pickStamp(st, 'fupi', x, y, seed) : 0
  const su0 = st ? 0.2 + 0.6 * hash2(seed, 5, 31) : 0
  const sv0 = st ? 0.1 + 0.3 * hash2(seed, 6, 31) : 0
  const sMir = st && hash2(seed, 7, 31) < 0.5
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const [a, b] of [[0, -0.5], [0, 0.6], [1, -0.5], [1, 0.6]]) {
    const px = x + dx * a * len + nx * b * width
    const py = y + dy * a * len + ny * b * width
    x0 = Math.min(x0, px); x1 = Math.max(x1, px)
    y0 = Math.min(y0, py); y1 = Math.max(y1, py)
  }
  for (let py = Math.floor(y0) - 2; py <= Math.ceil(y1) + 2; py++) {
    for (let px = Math.floor(x0) - 2; px <= Math.ceil(x1) + 2; px++) {
      const rx = px - x
      const ry = py - y
      const a = (rx * dx + ry * dy) / len
      const b = (rx * nx + ry * ny) / width + 0.5 - bendK * a * a // 0 = 笔尖一侧，1 = 笔根一侧
      if (a < -0.05 || a > 1.05 || b < -0.1 || b > 1.2) continue
      const hair = pnoise(b * width * 0.4, 0.5, 4096, seed)
      const start = chisel * b + 0.04 * (pnoise(b * width * 0.12, 7.7, 4096, seed + 9) - 0.5)
      const wid = 1 - narrow * Math.max(0, a) * (0.6 + 0.4 * a)
      const end = Math.min(1, dryAt + 0.35 + 0.45 * hair * (1 - 0.4 * b))
      const tipE = 0.05 * (pnoise(a * len * 0.07, 3.3, 4096, seed + 5) - 0.5)
      const heelE = 0.18 * (pnoise(a * len * 0.05, 5.1, 4096, seed + 6) - 0.5)
      const edge = Math.min((a - start) * len, (end - a) * len, (b - tipE) * width)
      // 笔根一侧不是一条硬边，是墨渐渐淡下去
      const heel = Math.min(1, Math.max(0, (wid + heelE - b) / 0.22))
      const cov = Math.min(1, Math.max(0, edge + 0.5)) * Math.min(1, heel * 1.6)
      if (cov <= 0) continue
      // 枯：一丝丝顺着笔走的飞白，越往尾巴越多（飞白处连“有没有”都没有，阈值取不出来，露出底色）
      let gap = 1
      let dryT = 1
      const dryS = dryAt * (1 - 0.3 * b)
      // 真迹的笔肚：取图集里的一块（这一笔占其中一段），亮 = 墨饱，暗的一丝丝 = 飞白
      let body = 1
      if (st) {
        const bu = sMir ? 1 - b : b
        const su = su0 + (bu - 0.5) * 0.55
        const sv = sv0 + Math.min(1, Math.max(0, a)) * 0.55
        body = 0.5 * (st.sample('fupi', sid, su, sv) + st.sample('fupi', sid, su + 0.012, sv + 0.006))
      }
      if (a > dryS) {
        const d = Math.min(1, (a - dryS) / Math.max(end - dryS, 1e-3))
        const streak = st ? body : pnoise(b * width * 0.7, a * len * 0.035, 4096, seed + 17)
        if (streak < (st ? 0.18 + d * 0.5 : 0.22 + d * 0.62)) gap = 0
        dryT = 1 - 0.4 * d
      } else if (st && body < 0.12) {
        gap = 0
      }
      if (gap === 0) continue
      f.pres.put(px, py, tier * cov)
      // 浓淡：笔尖一侧浓、笔根一侧淡，起笔一顿略重，往下渐淡
      const head = Math.max(0, 1 - (a - start) * 7)
      const t = ink * (1 - 0.62 * Math.min(1, b)) * (1 - 0.25 * a) * dryT * (1 + 0.25 * head) * (st ? 0.55 + 0.5 * body : 0.9 + 0.1 * hair)
      f.tone.put(px, py, Math.min(1, t) * cov)
    }
  }
}

/** 一道石棱的勾线：折线，有提按，转折处一顿 */
function edgeLine(f: FupiSheets, rand: () => number, pts: number[][], w: number, tier: number): void {
  const seed = rand() * TAU
  let total = 0
  const segs: number[] = []
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    segs.push(l)
    total += l
  }
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]
    const [bx, by] = pts[i]
    const l = segs[i - 1]
    const steps = Math.ceil(l * 2)
    for (let k = 0; k <= steps; k++) {
      const u = k / steps
      const t = (acc + u * l) / total
      // 起笔重、收笔出锋，转折处（每段的头）一顿
      const taper = Math.min(1, t / 0.06) * Math.min(1, (1 - t) / 0.25)
      const knot = 1 + 0.35 * Math.max(0, 1 - u * l / (w * 3))
      const ww = w * (0.3 + 0.7 * Math.pow(taper, 0.7)) * knot * (0.8 + 0.2 * Math.sin(t * 11 + seed))
      const cx = ax + (bx - ax) * u
      const cy = ay + (by - ay) * u
      f.pres.dab(cx, cy, ww, tier)
      f.tone.dab(cx, cy, ww, 0.95 - 0.2 * t)
    }
    acc += l
  }
}

/**
 * 斧劈皴：一块块石面。每组是一道石棱（勾）加上挂在它下面的一排侧锋——
 * 笔从石棱处落下，顺着一个方向斜着拖下去，一笔挨一笔、一级级往下叠，紧贴石棱处最密最浓；
 * 石棱上头偶尔点几个苔点。有的组没有勾线，只是几笔侧锋（石面中间的碎面）。
 * 整张图里的侧锋都朝一个方向斜（同一块石面上的斧劈不会交叉）；要反方向，着色器里把 U 翻过来。
 */
function drawFupi(f: FupiSheets, rand: () => number, S: number): void {
  const n = f.pres.n
  const grid = 4
  for (let g = 0; g < grid * grid; g++) {
    const gx = ((g % grid) + 0.15 + rand() * 0.7) * (n / grid)
    const gy = (Math.floor(g / grid) + 0.1 + rand() * 0.5) * (n / grid)
    const tier = 0.3 + rand() * 0.7
    const size = (0.7 + rand() * 0.6) * S
    // 侧锋斜着拖下去（与竖直方向的夹角）；石棱大致横着走，朝笔拖去的那一侧低下去
    const slant = 0.38 + rand() * 0.3
    const pts: number[][] = [[gx, gy]]
    let ex = gx
    let ey = gy
    let dir = (rand() - 0.5) * 0.7 + 0.3
    const segN = 2 + Math.floor(rand() * 2)
    for (let k = 0; k < segN; k++) {
      const l = (24 + rand() * 30) * size
      ex += Math.cos(dir) * l
      ey += Math.sin(dir) * l
      pts.push([ex, ey])
      // 石头的棱是折的：每段转一个不小的角
      dir += (rand() < 0.5 ? -1 : 1) * (0.35 + rand() * 0.5)
    }
    const hasEdge = rand() < 0.55
    if (hasEdge) edgeLine(f, rand, pts, (1.0 + rand() * 0.9) * S, tier)
    let total = 0
    for (let k = 1; k < pts.length; k++) total += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])
    // 侧锋：沿石棱一笔挨一笔落下，笔与笔压着（间距比笔宽小），拖成一片带丝的面
    const width = (10 + rand() * 8) * size
    const strokes = Math.max(4, Math.round(total / (width * (0.45 + rand() * 0.3))))
    const ink = 0.5 + rand() * 0.3
    for (let k = 0; k < strokes; k++) {
      let at = ((k + 0.5 + (rand() - 0.5) * 0.6) / strokes) * total
      let px = pts[0][0]
      let py = pts[0][1]
      for (let j = 1; j < pts.length; j++) {
        const l = Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1])
        if (at <= l) {
          px = pts[j - 1][0] + ((pts[j][0] - pts[j - 1][0]) * at) / l
          py = pts[j - 1][1] + ((pts[j][1] - pts[j - 1][1]) * at) / l
          break
        }
        at -= l
      }
      // 长短参差：一组里有长有短，偶尔一笔拖得特别长
      const len = (30 + rand() * 60) * size * (rand() < 0.15 ? 1.6 : 1)
      // 落笔处不在一条线上：有的贴着石棱，有的往下错一点（不然笔头排成一排锯齿）
      const drop = rand() * rand() * 22 * S
      sideStroke(f, rand, px + (rand() - 0.5) * 6 * S, py + drop, len * (1 - drop / (60 * S)), width * (0.6 + rand() * 0.6), slant + (rand() - 0.5) * 0.22, tier, ink * (0.75 + rand() * 0.4), 1)
    }
    // 钉头：几笔短促的小侧锋，散在石面上
    const nails = Math.floor(rand() * 3)
    for (let k = 0; k < nails; k++) {
      sideStroke(f, rand, gx + (rand() - 0.3) * 80 * size, gy + (30 + rand() * 50) * size, (10 + rand() * 12) * size, (4 + rand() * 4) * size, slant + (rand() - 0.5) * 0.3, tier, ink, 1)
    }
    // 苔点：石棱上头三五个
    if (hasEdge && rand() < 0.7) {
      const c = 3 + Math.floor(rand() * 5)
      const k0 = Math.floor(rand() * (pts.length - 1))
      const u = rand()
      const cx = pts[k0][0] + (pts[k0 + 1][0] - pts[k0][0]) * u
      const cy = pts[k0][1] + (pts[k0 + 1][1] - pts[k0][1]) * u
      for (let k = 0; k < c; k++) {
        const r = (k < 2 ? 1.6 + rand() * 0.9 : 0.8 + rand() * 0.8) * S
        mossDot(f.moss, cx + (rand() - 0.5) * 16 * S, cy - (2 + rand() * 7) * S, r * 1.4, r * 0.8, (rand() - 0.5) * 0.6, tier)
      }
    }
  }
}

let fupiCache: FupiSheets | null = null
/** 斧劈的三张底只画一次：笔触图的 G 通道和斧劈贴图共用 */
function fupiSheets(n: number): FupiSheets {
  if (fupiCache && fupiCache.pres.n === n) return fupiCache
  const f: FupiSheets = { pres: new Sheet(n), tone: new Sheet(n), moss: new Sheet(n) }
  drawFupi(f, mulberry32(2087), n / 512)
  fupiCache = f
  return f
}

/**
 * 斧劈皴贴图 1024²（可平铺，与笔触图同样的贴法：V 对着坡的落势）。
 *   R —— 有没有（这一组笔的等级，组内是平的）    G —— 浓淡    B —— 石棱上的苔点    A —— 不用
 */
export function makeFupiTexture(anisotropy: number): THREE.DataTexture {
  const n = 1024
  const f = fupiSheets(n)
  const data = new Uint8Array(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = Math.round(Math.min(1, f.pres.px[i]) * 255)
    data[i * 4 + 1] = Math.round(Math.min(1, f.tone.px[i]) * 255)
    data[i * 4 + 2] = Math.round(Math.min(1, f.moss.px[i]) * 255)
    data[i * 4 + 3] = 255
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = 'lb-fupi'
  return finish(tex, anisotropy)
}

/** 一个苔点：rx、ry 两个半径，rot 旋转 */
function mossDot(s: Sheet, px: number, py: number, rx: number, ry: number, rot: number, v: number): void {
  const cs = Math.cos(rot)
  const sn = Math.sin(rot)
  const st = stampsNow
  if (st && st.count('moss') > 0) {
    // 真迹的苔点：图集里的点占格子的 72%，半径 r ↔ 格子的 0.36
    const id = pickStamp(st, 'moss', px, py, 4049)
    const flip = hash2(Math.round(px * 3.1), Math.round(py * 2.7), 77) < 0.5 ? -1 : 1
    const R = Math.ceil(Math.max(rx, ry) * 1.45 + 1)
    const x0 = Math.round(px)
    const y0 = Math.round(py)
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const ex = x0 + dx - px
        const ey = y0 + dy - py
        const lx = ((ex * cs + ey * sn) / rx) * flip
        const ly = (-ex * sn + ey * cs) / ry
        const a = st.sample('moss', id, 0.5 + lx * 0.36, 0.5 + ly * 0.36)
        if (a > 0.01) s.put(x0 + dx, y0 + dy, a * v)
      }
    }
    return
  }
  const R = Math.ceil(Math.max(rx, ry) + 2)
  const x0 = Math.round(px)
  const y0 = Math.round(py)
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      const ex = x0 + dx - px
      const ey = y0 + dy - py
      const lx = (ex * cs + ey * sn) / rx
      const ly = (-ex * sn + ey * cs) / ry
      // 点是按下去再提起来的：一头圆、一头略尖
      const d = Math.sqrt(lx * lx + ly * ly) + Math.max(0, ly) * 0.25
      const cov = Math.min(1, Math.max(0, (1 - d) * Math.min(rx, ry) + 0.5))
      if (cov > 0) s.put(x0 + dx, y0 + dy, cov * v)
    }
  }
}

/**
 * 点苔：三五成群的墨点。有圆点、横点、竖点，也有“介”字那样几笔攒在一起的；大小浓淡不一，
 * 一群里总有一两个大的领着几个小的。
 */
function drawMoss(s: Sheet, rand: () => number, S: number): void {
  const n = s.n
  const grid = 7
  for (let c = 0; c < grid * grid; c++) {
    const cx = ((c % grid) + rand()) * (n / grid)
    const cy = (Math.floor(c / grid) + rand()) * (n / grid)
    const level = 0.3 + rand() * 0.7
    // 一簇里点多而挤：三五成群，不是撒开的单点（单点远看像脏）
    const count = 5 + Math.floor(rand() * 9)
    const spread = (6 + rand() * 10) * S
    const ang = (rand() - 0.5) * 0.8
    const kind = rand()
    const size = (0.9 + rand() * 0.7) * S
    if (kind > 0.86) {
      // 介字点：从一点向下撇开的三四笔短线
      const blades = 3 + Math.floor(rand() * 3)
      for (let k = 0; k < blades; k++) {
        const tier = Math.min(1, Math.max(0.3, level + (rand() - 0.5) * 0.3))
        const lean = ((k + 0.5) / blades - 0.5) * 1.5 + (rand() - 0.5) * 0.3
        centerStroke(s, rand, cx + (rand() - 0.5) * 3 * S, cy + (rand() - 0.5) * 3 * S, (7 + rand() * 9) * S, (0.8 + rand() * 0.5) * S, tier, lean, 0)
      }
      continue
    }
    for (let k = 0; k < count; k++) {
      // 沿一条短弧排开，再稍微打散
      // 间距不匀，上下也错落（一排匀称的点远看就成了虚线）
      const along = (k / count - 0.5 + (rand() - 0.5) * 0.35) * spread * 2
      const px = cx + Math.cos(ang) * along + (rand() - 0.5) * spread * 0.8
      const py = cy + Math.sin(ang) * along * 0.5 + (rand() - 0.5) * spread * 1.0
      const r = size * (k < 2 ? 1.5 + rand() * 1.1 : 0.8 + rand() * 1.0)
      const rx = r * (kind < 0.3 ? 1.8 : kind < 0.58 ? 0.72 : 1)
      const ry = r * (kind < 0.3 ? 0.68 : kind < 0.58 ? 1.75 : 1)
      const tier = Math.min(1, Math.max(0.3, level + (rand() - 0.5) * 0.35))
      mossDot(s, px, py, rx, ry, (rand() - 0.5) * 0.9, tier)
    }
  }
}

/**
 * 笔触图 1024²（可平铺）。纵向（V）是笔的走向：贴到山上时 V 对着坡的落势。
 *   R —— 披麻皴      G —— 斧劈皴      B —— 点苔
 *   A —— 飞白：顺着笔势的干笔纹理（均值约 0.5），勾线和皴笔的枯润、“擦”出来的毛涩调子都从这里取
 */
export function makeBrushTexture(anisotropy: number): THREE.DataTexture {
  const n = 1024
  const S = n / 512
  const pima = new Sheet(n)
  const fupi = fupiSheets(n)
  const moss = new Sheet(n)
  drawPima(pima, mulberry32(1113), S)
  drawMoss(moss, mulberry32(3301), S)

  const data = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x
      const u = x / n
      const v = y / n
      // 飞白：横向细密、纵向拉长的条纹，再掺一点斑驳
      const streak = pnoise(u * 128, v * 8, 128, 51) * 0.6 + pnoise(u * 256, v * 24, 256, 77) * 0.4
      const blot = pnoise(u * 32, v * 32, 32, 303)
      const dry = Math.min(1, Math.max(0, (streak - 0.5) * 1.7 + 0.5 + (blot - 0.5) * 0.6))
      data[i * 4] = Math.round(Math.min(1, pima.px[i]) * 255)
      data[i * 4 + 1] = Math.round(Math.min(1, fupi.pres.px[i] > 0 ? fupi.tone.px[i] : 0) * 255)
      data[i * 4 + 2] = Math.round(Math.min(1, moss.px[i]) * 255)
      data[i * 4 + 3] = Math.round(dry * 255)
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = 'lb-brush'
  return finish(tex, anisotropy)
}

/**
 * 石面贴图 1024×256（横向可平铺，纵向不铺）：近看山石时，挂在一道石棱下面的一排斧劈侧锋，和石台边沿的苔点。
 * 横向 = 沿着石棱走（1024 像素 = 8 米），纵向 = 离石棱多远（256 像素 = 2 米，0 就在棱上）。
 * 着色器（rockFacets）按“离最近一道石棱的距离 / 沿着石棱的位置”来取，所以笔总是从棱上落下、往面里拖，
 * 面的中间（离棱远的地方）自然就空着——这正是斧劈的章法：笔挤在棱边，石面留白。
 *   R —— 有没有（一组侧锋一个等级）   G —— 浓淡   B —— 苔点（贴着棱、在上面那块石台上）   A —— 不用
 */
export function makeRockTexture(anisotropy: number): THREE.DataTexture {
  const W = 1024
  const H = 256
  const f: FupiSheets = { pres: new Sheet(W), tone: new Sheet(W), moss: new Sheet(W) }
  const rand = mulberry32(7717)
  const PX = 128 // 每米多少像素
  // 侧锋：一组组的，组与组之间留空（不是一道均匀的流苏）
  let x = 0
  while (x < W - 30) {
    const count = 3 + Math.floor(rand() * 5)
    const tier = 0.3 + rand() * 0.7
    const slant = 0.30 + rand() * 0.3
    const width = (0.16 + rand() * 0.14) * PX
    const ink = 0.55 + rand() * 0.35
    const longest = Math.floor(rand() * count)
    for (let k = 0; k < count && x < W - 10; k++) {
      // 长短参差，一组里总有一笔拖得长
      const len = (k === longest ? 1.25 + rand() * 0.45 : 0.35 + rand() * 0.75) * PX
      const drop = rand() * rand() * 0.18 * PX
      const w = width * (0.65 + rand() * 0.55)
      sideStroke(f, rand, x, drop - 2, Math.min(len, H - 16 - drop), w, slant + (rand() - 0.5) * 0.16, Math.min(1, Math.max(0.3, tier + (rand() - 0.5) * 0.2)), ink * (0.8 + rand() * 0.35), 1)
      x += w * (0.45 + rand() * 0.35)
    }
    // 钉头：组的下方偶尔一两笔短促的小侧锋
    if (rand() < 0.5) {
      const nx = x - rand() * width * 2
      sideStroke(f, rand, nx, (0.55 + rand() * 0.5) * PX, (0.12 + rand() * 0.14) * PX, (0.06 + rand() * 0.05) * PX, slant, tier, ink, 1)
    }
    x += (0.25 + rand() * rand() * 1.4) * PX
  }
  // 苔点：贴着石棱一簇一簇（三五个，大的领着小的），簇与簇之间隔得开
  let m = rand() * 60
  while (m < W - 20) {
    const c = 3 + Math.floor(rand() * 5)
    const tier = 0.3 + rand() * 0.7
    const spread = (0.12 + rand() * 0.2) * PX
    for (let k = 0; k < c; k++) {
      const r = (k < 2 ? 0.055 + rand() * 0.03 : 0.03 + rand() * 0.025) * PX
      const kind = rand()
      mossDot(f.moss, m + (k / c - 0.5) * spread * 2 + (rand() - 0.5) * spread * 0.6, (0.05 + rand() * 0.16) * PX, r * (kind < 0.5 ? 1.5 : 1.0), r * (kind < 0.5 ? 0.75 : 1.0), (rand() - 0.5) * 0.6, Math.min(1, Math.max(0.3, tier + (rand() - 0.5) * 0.3)))
    }
    m += (0.5 + rand() * 1.6) * PX
  }
  const data = new Uint8Array(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let xx = 0; xx < W; xx++) {
      const i = y * W + xx
      const o = (y * W + xx) * 4
      // 最下面几行留空：纵向是夹住的（clamp），越界的地方必须是“没有笔”
      const keep = y < H - 4 ? 1 : 0
      data[o] = Math.round(Math.min(1, f.pres.px[i]) * 255 * keep)
      data[o + 1] = Math.round(Math.min(1, f.tone.px[i]) * 255 * keep)
      data[o + 2] = Math.round(Math.min(1, f.moss.px[i]) * 255 * keep)
      data[o + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = 'lb-rock'
  finish(tex, anisotropy)
  tex.wrapT = THREE.ClampToEdgeWrapping
  return tex
}

// ───────────────────────────── 绢 ─────────────────────────────

/**
 * 绢纹图 384²（可平铺，屏幕空间使用）：
 *   R —— 经纬交织的高低（平纹：经线压纬线、纬线压经线交替），丝有粗细不匀
 *   G —— 细的纤维斑驳
 *   B —— 颗粒（矿物颜料的粗粒感）
 *   A —— 偶尔一根特别粗的纬线
 */
export function makePaperTexture(): THREE.DataTexture {
  const n = 384
  const data = new Uint8Array(n * n * 4)
  const rand = mulberry32(5150)
  // 丝的间距 3 像素：384 / 3 = 128 根，刚好平铺
  const pitch = 3
  const threads = n / pitch
  const warpW = new Float32Array(threads)
  const weftW = new Float32Array(threads)
  const thick = new Float32Array(threads)
  for (let i = 0; i < threads; i++) {
    warpW[i] = 0.7 + rand() * 0.6
    weftW[i] = 0.7 + rand() * 0.6
    thick[i] = rand() > 0.94 ? 0.5 + rand() * 0.5 : 0
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4
      const u = x / n
      const v = y / n
      const tx = x / pitch
      const ty = y / pitch
      const ix = Math.floor(tx) % threads
      const iy = Math.floor(ty) % threads
      // 每根丝的截面：中间鼓、两边低
      const wx = Math.sin((tx - Math.floor(tx)) * Math.PI)
      const wy = Math.sin((ty - Math.floor(ty)) * Math.PI)
      const over = (ix + iy) % 2 === 0
      // 丝沿着自己的方向略有粗细起伏
      const slubX = 0.75 + 0.5 * pnoise(ix * 0.37 + 3, v * 10, 4096, 7)
      const slubY = 0.75 + 0.5 * pnoise(u * 10, iy * 0.37 + 9, 4096, 8)
      const warp = wx * warpW[ix] * slubX
      const weft = wy * weftW[iy] * slubY
      const h = over ? Math.max(warp, weft * 0.6) : Math.max(weft, warp * 0.6)
      data[i] = Math.round(Math.min(1, h * 0.75) * 255)
      data[i + 1] = Math.round(pfbm(u, v, 24, 3, 61) * 255)
      data[i + 2] = Math.floor(rand() * 256)
      data[i + 3] = Math.round(thick[iy] * wy * (0.6 + 0.4 * pnoise(u * 48, iy * 0.9, 48, 5)) * 255)
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.name = 'lb-paper'
  return finish(tex)
}
