// 地形的形状：一个确定性的高度函数 terrainHeight(x, z)，以及把它烘焙成网格的工具。
// 世界的“构图”在这里决定：哪里是湖，哪里是主峰，哪里是山谷的出口。
//
// 山是一颗颗石头叠出来的，和山水画家落笔的次序一样：
//   一、定势：每座山先摆几块“台”（平顶的大石）和几颗“峰”（圆头陡壁的大石），它们就是天际线。
//       台与台之间错开，台面是能走的悬谷，台壁是要爬的崖。
//   二、走脉：沿着手绘的山脊线撒一串大小不一的峰头，山就有了来龙去脉。
//   三、点石：路线上的落脚石一颗颗点名；石壁上再随机靠几根小石柱，石顶都是歇脚处。
//   四、理水与开路：湖、溪、河、潭把地挖开，山路和平台最后落笔，保证能走能站。
// 噪声只用来让线条不那么死板、让石壁起棱，不参与构图。

import { gnoise2 } from '../core/noise'
import { hash2, lerp, smoothstep } from '../core/math'

/** 高度图覆盖的正方形边长（米） */
export const WORLD_SIZE = 1000
/** 每边采样点数（格距 = WORLD_SIZE / (RES - 1) = 4/3 米） */
export const WORLD_RES = 751
/** 主湖水面高度 */
export const LAKE_LEVEL = 0
/** 近处高精度网格是一个圆盘，这是它的半径；再往外由远山网格接手 */
export const NEAR_RADIUS = 496

const SEED = 20261214
const DEG = Math.PI / 180

// ───────────────────────────── 工具 ─────────────────────────────

/** 闭合多边形。sd() 返回带符号距离：内部为正，外部为负。 */
class Poly {
  readonly n: number
  readonly xs: Float64Array
  readonly zs: Float64Array
  private ex: Float64Array
  private ez: Float64Array
  private il: Float64Array
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number

  /** flat = [x0, z0, x1, z1, …]；smooth = 切角平滑的次数（每次顶点数翻倍） */
  constructor(flat: number[], smooth = 1) {
    let pts = flat
    for (let s = 0; s < smooth; s++) {
      const m = pts.length / 2
      const next: number[] = []
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m
        const ax = pts[i * 2]
        const az = pts[i * 2 + 1]
        const bx = pts[j * 2]
        const bz = pts[j * 2 + 1]
        next.push(ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25, ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75)
      }
      pts = next
    }
    const n = pts.length / 2
    this.n = n
    this.xs = new Float64Array(n)
    this.zs = new Float64Array(n)
    this.ex = new Float64Array(n)
    this.ez = new Float64Array(n)
    this.il = new Float64Array(n)
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      this.xs[i] = pts[i * 2]
      this.zs[i] = pts[i * 2 + 1]
      minX = Math.min(minX, this.xs[i])
      maxX = Math.max(maxX, this.xs[i])
      minZ = Math.min(minZ, this.zs[i])
      maxZ = Math.max(maxZ, this.zs[i])
    }
    for (let i = 0; i < n; i++) {
      // 边 i：从顶点 i 指向上一个顶点 j
      const j = (i + n - 1) % n
      this.ex[i] = this.xs[j] - this.xs[i]
      this.ez[i] = this.zs[j] - this.zs[i]
      this.il[i] = 1 / Math.max(1e-9, this.ex[i] * this.ex[i] + this.ez[i] * this.ez[i])
    }
    this.minX = minX
    this.maxX = maxX
    this.minZ = minZ
    this.maxZ = maxZ
  }

  /** 到包围盒的距离（盒内为 0）。真实的外部距离不会比它小。 */
  boxDist(x: number, z: number): number {
    const dx = x < this.minX ? this.minX - x : x > this.maxX ? x - this.maxX : 0
    const dz = z < this.minZ ? this.minZ - z : z > this.maxZ ? z - this.maxZ : 0
    return dx > dz ? dx : dz
  }

  sd(x: number, z: number): number {
    const { n, xs, zs, ex, ez, il } = this
    let d = Infinity
    let inside = false
    for (let i = 0; i < n; i++) {
      const wx = x - xs[i]
      const wz = z - zs[i]
      const e0 = ex[i]
      const e1 = ez[i]
      let t = (wx * e0 + wz * e1) * il[i]
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const bx = wx - e0 * t
      const bz = wz - e1 * t
      const dd = bx * bx + bz * bz
      if (dd < d) d = dd
      // 射线奇偶法判断内外
      const zj = zs[i] + e1
      const c1 = z >= zs[i]
      const c2 = z < zj
      const c3 = e0 * wz > e1 * wx
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) inside = !inside
    }
    d = Math.sqrt(d)
    return inside ? d : -d
  }
}

/** Line.dist() / Line.at() 的副产品：最近点（或取样点）处线性插值的高度，at() 还给出位置 */
let lineH = 0
let lineX = 0
let lineZ = 0

/** 带高度的折线：山脊、谷底、山路、河道都用它。 */
class Line {
  readonly n: number
  private xs: Float64Array
  private zs: Float64Array
  private hs: Float64Array
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  readonly maxH: number
  /** 折线总长（俯视） */
  readonly length: number

  /** flat = [x0, z0, h0, x1, z1, h1, …] */
  constructor(flat: number[]) {
    const n = flat.length / 3
    this.n = n
    this.xs = new Float64Array(n)
    this.zs = new Float64Array(n)
    this.hs = new Float64Array(n)
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    let maxH = -Infinity
    for (let i = 0; i < n; i++) {
      this.xs[i] = flat[i * 3]
      this.zs[i] = flat[i * 3 + 1]
      this.hs[i] = flat[i * 3 + 2]
      minX = Math.min(minX, this.xs[i])
      maxX = Math.max(maxX, this.xs[i])
      minZ = Math.min(minZ, this.zs[i])
      maxZ = Math.max(maxZ, this.zs[i])
      maxH = Math.max(maxH, this.hs[i])
    }
    this.minX = minX
    this.maxX = maxX
    this.minZ = minZ
    this.maxZ = maxZ
    this.maxH = maxH
    let len = 0
    for (let i = 0; i < n - 1; i++) len += Math.hypot(this.xs[i + 1] - this.xs[i], this.zs[i + 1] - this.zs[i])
    this.length = len
  }

  /** 沿线走 s 米处的点：位置写进 lineX / lineZ，高度写进 lineH */
  at(s: number): void {
    const { n, xs, zs, hs } = this
    for (let i = 0; i < n - 1; i++) {
      const l = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i])
      if (s <= l || i === n - 2) {
        const t = l > 0 ? Math.min(1, Math.max(0, s / l)) : 0
        lineX = xs[i] + (xs[i + 1] - xs[i]) * t
        lineZ = zs[i] + (zs[i + 1] - zs[i]) * t
        lineH = hs[i] + (hs[i + 1] - hs[i]) * t
        return
      }
      s -= l
    }
  }

  boxDist(x: number, z: number): number {
    const dx = x < this.minX ? this.minX - x : x > this.maxX ? x - this.maxX : 0
    const dz = z < this.minZ ? this.minZ - z : z > this.maxZ ? z - this.maxZ : 0
    return dx > dz ? dx : dz
  }

  /** 到折线的距离；最近点的高度写进 lineH */
  dist(x: number, z: number): number {
    const { n, xs, zs, hs } = this
    let best = Infinity
    for (let i = 0; i < n - 1; i++) {
      const ex = xs[i + 1] - xs[i]
      const ez = zs[i + 1] - zs[i]
      const wx = x - xs[i]
      const wz = z - zs[i]
      let t = (wx * ex + wz * ez) / (ex * ex + ez * ez)
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const bx = wx - ex * t
      const bz = wz - ez * t
      const dd = bx * bx + bz * bz
      if (dd < best) {
        best = dd
        lineH = hs[i] + (hs[i + 1] - hs[i]) * t
      }
    }
    return Math.sqrt(best)
  }
}

/** 平滑的 max：两个面相接处留一点圆角（坡脚的碎石） */
function smax(a: number, b: number, k: number): number {
  const d = a - b
  if (d >= k) return a
  if (d <= -k) return b
  const m = k - Math.abs(d)
  return (d > 0 ? a : b) + (m * m) / (4 * k)
}

/** 圆台：把地面抹向 target。r0 以内完全是 target，r0..r1 之间过渡。 */
function pad(h: number, x: number, z: number, cx: number, cz: number, r0: number, r1: number, target: number): number {
  const dx = x - cx
  const dz = z - cz
  const d2 = dx * dx + dz * dz
  if (d2 >= r1 * r1) return h
  return lerp(h, target, smoothstep(r1, r0, Math.sqrt(d2)))
}

/**
 * 一颗石头（矾头）：圆顶 + 陡壁。顶上站得住；往外很快翻成 wall 度的石壁，
 * 石壁一直往下，直到埋进别的石头或地里。山丘也是它，只是 wall 缓、R 大、顶更圆。
 * flat > 0 时顶面中间有一块真正的平台（占半径的 flat），用来做“台”。
 */
interface Lobe {
  x: number
  z: number
  /** 顶面的两个半径 */
  rx: number
  rz: number
  cos: number
  sin: number
  top: number
  /** 石壁坡度的正切 */
  tan: number
  /** 顶面的方圆：0 = 椭圆，1 = 近乎方的 */
  sq: number
  /** 顶面中间平台占半径的比例 */
  flat: number
  /** 圆顶部分的平均半径（扣掉平台之后） */
  rm: number
  /** 圆顶的落差系数（由坡度和半径算出，保证圆顶和石壁接得顺） */
  cap: number
  /** true = 山丘（球冠一样的圆顶），false = 石头（平顶、肩部翻得快） */
  hill: boolean
  /** 石壁起棱的幅度（占半径的比例） */
  fl: number
  /** 台面的起伏（米）：大平台的沿口不能是一条直尺画的线 */
  tw: number
  /** 影响范围：超出这个距离，这颗石头一定在地面以下 */
  reach: number
}

// 石头的圆顶剖面 g(ρ) = 1 - (1 - ρ³)^(1/3)，在 ρ = 0.88 处接石壁
const S_RHO = 0.88
const S_G = 1 - Math.cbrt(1 - S_RHO ** 3)
const S_GP = S_RHO ** 2 * Math.pow(1 - S_RHO ** 3, -2 / 3)
// 山丘的圆顶剖面 g(ρ) = 1 - sqrt(1 - ρ²)，在 ρ = 0.8 处接坡
const H_RHO = 0.8
const H_G = 1 - Math.sqrt(1 - H_RHO ** 2)
const H_GP = H_RHO / Math.sqrt(1 - H_RHO ** 2)

function lobe(
  x: number,
  z: number,
  rx: number,
  rz: number,
  rotDeg: number,
  top: number,
  wallDeg: number,
  sq = 0,
  flat = 0,
  hill = false,
): Lobe {
  const tan = Math.tan(wallDeg * DEG)
  const rm = (rx + rz) * 0.5 * (1 - flat)
  return {
    x,
    z,
    rx,
    rz,
    cos: Math.cos(rotDeg * DEG),
    sin: Math.sin(rotDeg * DEG),
    top,
    tan,
    sq,
    flat,
    rm,
    cap: (tan * rm) / (hill ? H_GP : S_GP),
    hill,
    fl: flat > 0.4 ? 0.075 : 0.1,
    tw: flat > 0.4 ? Math.min(2.2, 0.035 * (rx + rz)) : 0,
    reach: Math.max(rx, rz) * 1.15 + top / tan + 8,
  }
}
const hill = (x: number, z: number, rx: number, rz: number, rotDeg: number, top: number, wallDeg: number) =>
  lobe(x, z, rx, rz, rotDeg, top, wallDeg, 0, 0, true)

/** 石头在 (x,z) 处的高度。flute = 石壁上的棱（-1..1），让轮廓进进出出。 */
function lobeElev(l: Lobe, x: number, z: number, flute: number): number {
  const dx = x - l.x
  const dz = z - l.z
  const u = (dx * l.cos + dz * l.sin) / l.rx
  const v = (dz * l.cos - dx * l.sin) / l.rz
  const u2 = u * u
  const v2 = v * v
  let rho = Math.sqrt(u2 + v2)
  if (l.sq > 0) rho += (Math.sqrt(Math.sqrt(u2 * u2 + v2 * v2)) - rho) * l.sq
  rho *= 1 - l.fl * flute
  const top = l.top + l.tw * flute
  if (l.flat > 0) {
    if (rho <= l.flat) return top
    rho = (rho - l.flat) / (1 - l.flat)
  }
  if (l.hill) {
    if (rho < H_RHO) return top - l.cap * (1 - Math.sqrt(1 - rho * rho))
    return top - l.cap * H_G - (rho - H_RHO) * l.rm * l.tan
  }
  if (rho < S_RHO) return top - l.cap * (1 - Math.cbrt(1 - rho * rho * rho))
  return top - l.cap * S_G - (rho - S_RHO) * l.rm * l.tan
}

/**
 * 石台：在崖壁上凿出（或在崖脚垫出）一块椭圆的平台。rx/rz 以内完全是 top，
 * 往外 edge 米之内收回原来的地面——外侧是崖沿，里侧是靠背的石壁。
 */
function shelf(h: number, x: number, z: number, cx: number, cz: number, rx: number, rz: number, rotDeg: number, top: number, edge: number): number {
  const c = Math.cos(rotDeg * DEG)
  const s = Math.sin(rotDeg * DEG)
  const dx = x - cx
  const dz = z - cz
  const u = (dx * c + dz * s) / rx
  const v = (dz * c - dx * s) / rz
  const d = (Math.sqrt(u * u + v * v) - 1) * Math.min(rx, rz)
  if (d >= edge) return h
  return lerp(top, h, smoothstep(0, edge, d))
}

/** 两圈等高线之间的坡面参数：山脚线上为 0，台顶线以内为 1。 */
function between(foot: Poly, top: Poly, x: number, z: number): number {
  if (foot.boxDist(x, z) > 0) return 0
  const dF = foot.sd(x, z)
  if (dF <= 0) return 0
  const dT = top.sd(x, z)
  if (dT >= 0) return 1
  return dF / (dF - dT)
}

/** 把 0..1 的坡面切成 n 级台地：c = 每级里坎占的水平比例，e = 台面自己的缓坡占每级升高的比例。 */
function terraces(t: number, n: number, c: number, e: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const s = t * n
  const k = Math.min(n - 1, Math.floor(s))
  const u = s - k
  // 坎的剖面是直的：上下两头折得干脆，远看才有一道道坎线
  const r = u / c
  const v = u < c ? (1 - e) * r : 1 - e + (e * (u - c)) / (1 - c)
  return (k + v) / n
}

// ───────────────────────────── 构图 ─────────────────────────────
// 坐标：x 向东，z 向南（北 = -z）。以下所有折线、多边形都是俯视图上的 (x, z)。

/** 构图里的要点。layout.ts 从这里取位置，保证“地形”和“地标”说的是同一个地方。 */
export const PLACE = {
  /** 卷首：南岸的小丘 */
  spawn: { x: 0, z: 206, h: 10 },
  /** 主峰峰顶 */
  summit: { x: 55, z: -304, h: 212 },
  /** 副峰（主峰西肩） */
  subPeak: { x: -28, z: -318, h: 178 },
  /** 东峰 */
  eastPeak: { x: 236, z: -288, h: 140 },
  /** 西峰（石林背后的屏风山） */
  westPeak: { x: -196, z: -300, h: 134 },
  /** 半山的山坳，主峰与东峰之间 */
  saddle: { x: 164, z: -285, h: 100 },
  /** 主峰的三层台：悬湖台、中台、大台（台面高度） */
  tiers: { tarn: 68.5, mid: 108, high: 150, upper: 186 },
  /** 悬湖 */
  tarn: { x: 37, z: -203, r: 12, level: 66 },
  /** 瀑布口与潭 */
  fallLip: { x: 36, z: -188.5 },
  pool: { x: 36, z: -172, r: 10, level: 4 },
  /** 潭水出口：潭边石坎（z0，高出潭水 0.3 米）翻下一道小叠水，落进溪口（z1，湖面） */
  cascade: { x: 36, z0: -161.4, z1: -158.4 },
  /** 湖心岛 */
  island: { x: -34, z: 50, r: 11.5, h: 3.2 },
  /** 赭坡：红土台朝湖的眉 */
  ochre: { x: 164, z: -62, h: 28 },
  /** 峡口：峡谷北壁顶上的一块观景石，乘峡口的气流上来 */
  gorgeRim: { x: 258, z: 84, h: 44 },
  /** 万笏台：石林西边松岗的顶，俯看石林 */
  pillarView: { x: -290, z: -130, h: 65.6 },
  /** 竹里馆：南边竹林里的小屋，屋前抹平一块 */
  bambooHut: { x: -136, z: 246, h: 18.4 },
  /** 望岳亭：南岸小山顶 */
  viewPavilion: { x: 150, z: 240, h: 40 },
  /** 苔岸：湖西岸的小石窝，窝底贴着水 */
  green: { x: -121, z: -64, h: 2.4 },
  /** 丹岩：瀑布东侧崖上的石台 */
  red: { x: 49, z: -178.5, h: 26 },
} as const

// 镜湖的岸线（水面 = 0 的那条线）
const LAKE = new Poly(
  [
    -46, 174, -30, 176, -12, 173, 2, 172, 12, 166, 15, 157, 28, 146, 50, 150, 72, 160, 98, 150, 124, 131, 150, 116, 176,
    106, 180, 88, 160, 72, 148, 52, 150, 34, 160, 10, 148, -22, 132, -46, 104, -68, 70, -80, 40, -90, 18, -93, -10,
    -86, -30, -82, -44, -66, -54, -64, -64, -78, -84, -80, -108, -62, -124, -40, -150, -22, -166, 2, -184, 16, -186, 36, -170, 46,
    -150, 60, -158, 84, -172, 108, -158,
    134, -128, 150, -96, 150, -70, 162,
  ],
  2,
)
// 西南角的浅滩：芦苇荡
const REEDS = new Poly([-182, 100, -130, 100, -92, 120, -96, 160, -160, 154, -184, 124], 1)
// 东岸伸进湖里的半岛：根部宽，中间鼓起一个小墩，然后收成细颈，向西南弯过去，尖上接九曲桥
const PENINSULA = new Poly(
  [
    164, -18, 140, -22, 118, -17, 102, -14, 88, -14, 76, -8, 64, -1, 50, 6, 36, 14, 24, 22, 15, 28, 11, 33, 15, 37,
    24, 33, 36, 25, 50, 18, 64, 13, 78, 11, 92, 10, 104, 4, 122, 1, 142, 6, 164, 16,
  ],
  2,
)
// 西岸的沙嘴：根部连着芦苇荡，越往东越细，尖上断开，外头再浮一块小沙洲
const SPIT = new Poly([-176, 86, -150, 84, -126, 84, -108, 86, -96, 89, -92, 92, -102, 95, -122, 98, -146, 104, -176, 114], 2)
const SPIT_ISLE = new Poly([-86, 84, -74, 81, -64, 82, -60, 86, -70, 89, -82, 89], 2)
// 出湖的河：从东南湾出去，穿过峡谷，一路向东。h 一栏是河床比水面低多少。
const RIVER = new Line([
  160, 102, 0.5, 180, 97, 0.5, 198, 98, 1.6, 226, 104, 2.4, 262, 118, 2.4, 304, 112, 2.4, 350, 128, 2.4, 420, 124, 2.4,
  520, 146, 2.4, 640, 138, 2.4, 760, 160, 2.4,
])
// 瀑布潭流进湖里的那段溪口
const INLET = new Line([20, -86, 1.2, 24, -104, 0.9, 30, -124, 0.7, 34, -142, 0.6, 36, -155.5, 0.5])

// 上山的路：从东边台地进东谷，到谷头折两折上山坳。每点 = (x, z, 高度)。
const TRAIL = new Line([
  198, -100, 12, 206, -124, 23, 212, -158, 39, 203, -194, 53, 193, -226, 67, 186, -252, 81, 201, -267, 90, 177, -280, 98.5, 166, -285,
  100,
])

// ── 山脊线 (x, z, 脊高)：k = 两侧的坡度（正切），w = 脊顶平的那一半宽 ──
interface Ridge {
  line: Line
  k: number
  w: number
  /** 离线超过 reach 米之后坡度加陡，免得一道缓坡铺满半个山谷 */
  reach: number
}
const ridge = (k: number, w: number, flat: number[], reach = Infinity): Ridge => ({ line: new Line(flat), k, w, reach })

// 山的“骨”：只在点名的大石之间垫底，免得石缝一劈到地。脊高 = 峰头之间垭口的高度。
// 主峰的三层台自己立得住，不需要骨；骨只给山嘴、侧脊和东西两座配峰用。
const SPINE = {
  swSpur: [-6, -214, 60, -14, -184, 56, -20, -154, 44, -26, -128, 26, -32, -108, 8],
  seSpur: [86, -212, 72, 96, -182, 76, 100, -152, 62, 104, -124, 40, 110, -102, 14],
  north: [58, -326, 138, 60, -346, 110, 64, -372, 76, 66, -404, 32],
  west: [-46, -322, 136, -62, -322, 98, -78, -322, 54, -92, -320, 18],
  east: [184, -286, 100, 208, -285, 116, 236, -288, 130, 258, -292, 110, 286, -300, 74, 312, -312, 36],
  eastSouth: [240, -270, 110, 250, -236, 78, 252, -212, 50, 250, -192, 26],
  screen: [-304, -292, 72, -264, -290, 100, -228, -294, 116, -196, -300, 124, -166, -300, 108, -140, -296, 84, -124, -292, 48],
  screenSouth: [-198, -286, 104, -204, -268, 90, -206, -252, 58],
  screenNorth: [-196, -312, 116, -200, -340, 92, -206, -384, 44],
  // 峡谷两壁：河从两排石崖中间穿出去（只撒石头，不垫骨）
  // 东南岭：从峡谷南壁折向南，围住山谷的东南角
  southEast: [262, 162, 34, 252, 200, 50, 238, 248, 62, 226, 290, 70, 214, 332, 48, 206, 372, 22],
  gorgeN: [238, 82, 30, 264, 88, 42, 300, 82, 52, 350, 96, 58, 410, 94, 60, 480, 106, 54, 560, 122, 40],
  gorgeS: [238, 144, 26, 264, 152, 42, 300, 148, 56, 350, 164, 64, 410, 160, 62, 480, 176, 56, 560, 194, 40],
}
const RIDGES: Ridge[] = [
  ridge(2.2, 3, SPINE.swSpur),
  ridge(2.2, 4, SPINE.seSpur),
  ridge(2.4, 2, SPINE.north),
  ridge(2.2, 2, SPINE.west),
  ridge(2.0, 3, SPINE.east),
  ridge(2.0, 3, SPINE.eastSouth),
  ridge(2.2, 3, SPINE.screen),
  ridge(2.2, 2, SPINE.screenSouth),
  ridge(2.2, 2, SPINE.screenNorth),
  ridge(2.1, 3, SPINE.southEast),
]

/** 山骨的高度。没有山的地方是个很大的负数。 */
function spineAt(x: number, z: number): number {
  let e = -1e3
  for (let i = 0; i < RIDGES.length; i++) {
    const rg = RIDGES[i]
    const ln = rg.line
    if (ln.boxDist(x, z) * rg.k > ln.maxH + 20) continue
    const d = ln.dist(x, z)
    const v = lineH - rg.k * Math.max(0, d - rg.w)
    if (v > e) e = v
  }
  return e
}

// ── 山丘：大而缓的圆头，松岗、土坡都是它们 ──
const HILLS: Lobe[] = [
  hill(-318, -118, 46, 62, 10, 72, 37),
  hill(-340, -40, 40, 48, -20, 58, 36),
  hill(-322, 50, 52, 64, 15, 52, 34),
  lobe(-334, 40, 11, 9, 20, 63, 74, 0.3), // 松岗顶上的两颗矾头
  lobe(-316, 62, 8, 7, -15, 58, 74, 0.3),
  hill(-262, 6, 26, 34, 30, 28, 32),
  // 北岸伸进湖里的小岬：岬上一个矮墩，从卷首看过去，它把主峰脚下那条平平的岸线打断
  hill(-56, -78, 15, 10, 25, 7.5, 27),
  hill(-352, 142, 44, 46, 0, 40, 34),
  hill(-250, 216, 52, 44, 25, 42, 33),
  lobe(-262, 206, 13, 10, 20, 60, 75, 0.3), // 西南岗上的石头顶
  lobe(-238, 224, 10, 8, -10, 53, 74, 0.3),
  hill(-170, 272, 44, 36, -15, 30, 30),
  hill(-60, 332, 70, 44, 8, 34, 30),
  hill(64, 374, 60, 38, -10, 28, 30),
  // 望岳亭所在的小山：朝湖一面是石崖，背后缓坡上山
  hill(PLACE.viewPavilion.x + 8, PLACE.viewPavilion.z + 14, 34, 28, 20, PLACE.viewPavilion.h, 29),
  lobe(PLACE.viewPavilion.x - 3, PLACE.viewPavilion.z - 4, 20, 13, 22, PLACE.viewPavilion.h, 72, 0.4, 0.45),
  hill(290, 200, 60, 44, -12, 52, 35),
  hill(232, 302, 52, 38, 18, 36, 32),
  lobe(224, 292, 17, 14, 15, 86, 77, 0.35), // 东南岭的峰头
  hill(374, 252, 54, 46, 0, 44, 34),
  hill(0, 213, 34, 23, 6, PLACE.spawn.h + 0.3, 23), // 卷首：一座浑圆的小丘，人站在它朝湖的眉上
  // 卷首左手隆起的一道坡：和坡上的孤松一起压住画面左下角，茅屋在右，中间让出湖面
  hill(-17.5, 204, 15, 9, 35, PLACE.spawn.h + 3.4, 31),
  // 赭坡：湖东岸的一座红土台。朝湖的西南两面是二十米的土崖，背后一道缓坡接上台地
  lobe(PLACE.ochre.x + 12, PLACE.ochre.z + 2, 24, 15, 35, PLACE.ochre.h, 66, 0.3, 0.38),
  lobe(PLACE.ochre.x + 3, PLACE.ochre.z + 14, 9, 7, 10, PLACE.ochre.h - 9, 68, 0.3, 0.3), // 崖脚垮下来的一块土台
  hill(PLACE.ochre.x + 36, PLACE.ochre.z - 16, 30, 20, 40, PLACE.ochre.h - 0.5, 25),
]

// ── 谷底的缓坡：东谷、石林盆地、北口。和山脊一样画线，只是坡很缓。 ──
const RAMPS: Ridge[] = [
  ridge(0.3, 26, [194, -92, 9, 206, -124, 23, 212, -160, 40, 202, -196, 54, 192, -228, 68, 186, -254, 82], 52),
  ridge(0.22, 50, [-130, -92, 6, -168, -140, 13, -198, -190, 19, -212, -226, 23]),
  ridge(0.5, 12, [-100, -240, 18, -104, -300, 30, -108, -360, 29, -110, -430, 22]),
]

// 东边的台地：从湖的东北岸一级一级往东升
const T0 = new Poly([
  150, -150, 172, -110, 182, -70, 176, -30, 172, 10, 184, 44, 204, 66, 240, 78, 290, 86, 350, 96, 430, 100, 1000, 110,
  1000, -420, 340, -250, 300, -226, 262, -200, 224, -188, 196, -188, 170, -176,
])
const T1 = new Poly([330, -190, 302, -150, 300, -100, 312, -40, 328, 16, 352, 56, 420, 68, 1000, 80, 1000, -330, 400, -214])

/** 土地：谷底、缓丘、台地——能走的那部分世界。dL = 到湖岸的距离（水里为正）。 */
function groundAt(x: number, z: number, dL: number, g1: number, g3: number): number {
  const s = Math.min(240, Math.max(0, -dL))
  let h = 0.25 + 0.1 * Math.min(s, 10) + 15 * (1 - Math.exp(-Math.max(0, s - 10) / 170))
  h += g1 * 2.6 * smoothstep(20, 110, s) + g3 * 0.5 * smoothstep(14, 60, s)
  {
    const t = between(T0, T1, x, z)
    // 坎线顺着大地的起伏弯一弯，不是一圈圈平行的等距线
    if (t > 0) h += Math.max(0, 34 - h) * terraces(t + 0.035 * g1 + 0.01 * g3, 5, 0.26, 0.14)
  }
  for (let i = 0; i < RAMPS.length; i++) {
    const rg = RAMPS[i]
    const ln = rg.line
    if (ln.boxDist(x, z) > ln.maxH / rg.k + rg.w) continue
    const d = ln.dist(x, z)
    h = smax(h, lineH - rg.k * Math.max(0, d - rg.w) - Math.max(0, d - rg.reach), 6)
  }
  for (let i = 0; i < HILLS.length; i++) {
    const l = HILLS[i]
    if (Math.abs(x - l.x) > l.reach || Math.abs(z - l.z) > l.reach) continue
    h = smax(h, lobeElev(l, x, z, g3 * 0.4), 7)
  }
  return h
}

// ── 叠石 ──
const T = PLACE.tiers

// 一、定势：点名的大石。每行一颗：x, z, 半径×2, 转角, 顶高, 壁的坡度, 方圆, 平台比例。
const MASSES: Lobe[] = [
  // —— 主峰 ——
  // 悬湖台：瀑布从它南沿的豁口落下去
  lobe(38, -205.5, 46, 17.5, 0, T.tarn, 82, 0.7, 0.78),
  // 前排：夹住瀑布口的两颗
  lobe(6, -198, 15, 13, 20, 88, 78, 0.3),
  lobe(67, -197, 16, 13, -15, 96, 78, 0.3),
  // 中台，和它两头的峰
  lobe(44, -243, 42, 14.5, 3, T.mid, 80, 0.7, 0.75),
  lobe(-4, -238, 15, 12, 30, 127, 78, 0.3),
  lobe(94, -238, 16, 13, -20, 134, 78, 0.3),
  // 大台：东头是平肩，西头是垭口、副峰的底座
  lobe(60, -286.5, 68, 30, 3, T.high, 79, 0.7, 0.8),
  lobe(-18, -310, 30, 22, 20, T.high, 78, 0.6, 0.7),
  // 大台南沿的两颗
  lobe(6, -272, 12, 10, 10, 165, 78, 0.3),
  lobe(110, -270, 12, 10, -25, 170, 78, 0.3),
  // 上台与峰顶
  lobe(60, -301.5, 27, 16, 8, T.upper, 80, 0.5, 0.5),
  lobe(PLACE.summit.x, PLACE.summit.z, 11, 10, 20, PLACE.summit.h, 80, 0.3, 0.1),
  // 副峰
  lobe(PLACE.subPeak.x, PLACE.subPeak.z, 13, 11, 30, PLACE.subPeak.h, 78, 0.3, 0.1),
  // 北壁的几根扶壁
  lobe(20, -336, 16, 13, 0, 118, 78, 0.3),
  lobe(96, -334, 18, 14, 25, 110, 78, 0.3),
  lobe(132, -320, 15, 12, -10, 96, 78, 0.3),
  // 山坳北沿的石梁：半山亭背后靠着它
  lobe(166, -297, 18, 7, 5, PLACE.saddle.h + 1, 76, 0.5, 0.3),
  // —— 东峰、西峰的峰头 ——
  lobe(PLACE.eastPeak.x, PLACE.eastPeak.z, 13, 11, -20, PLACE.eastPeak.h, 77, 0.4, 0.1),
  lobe(PLACE.westPeak.x, PLACE.westPeak.z, 14, 11, 10, PLACE.westPeak.h, 77, 0.4, 0.1),
]

// 三、点石：路线上的落脚石。注释里是相邻两处落脚点之间要爬的高度。
const STONES: Lobe[] = [
  // 南线：悬湖台 →(19)→ →(20)→ 中台 →(21)→ →(21)→ 大台 →(20)→ →(21)→ →(21)→ 峰顶
  lobe(40, -224.5, 6.5, 5.5, 0, 87.5, 75, 0.4),
  lobe(47, -252.5, 6.5, 5.5, 10, 129, 75, 0.4),
  lobe(57, -282.5, 6, 5.2, -5, 170, 75, 0.4),
  lobe(42, -296, 7, 6.2, 15, 191, 76, 0.3),
  // 东线：山坳 →(17)→ →(17)→ 大台东头 … 上台东头 →(18)→ →(18)→ →(13)→ →(13)→ 峰顶
  lobe(142, -287.5, 7, 6, 10, 117, 75, 0.4),
  lobe(130.5, -289, 7, 6, -15, 134, 75, 0.4),
  lobe(89.5, -300, 6.5, 6, 20, 168, 75, 0.4),
  lobe(67.5, -303, 6, 5.5, -10, 199, 76, 0.3),
  // 青崖：西峰南嘴的鼻尖上
  lobe(-202, -239, 9, 7, 5, 46, 76, 0.5),
  // 苔岸：湖西岸坡上挖进去的一个小窝，三面是长苔的矮石，朝湖敞开
  // 背后一块大的平顶石，南北各一块小些的，围成朝湖敞开的马蹄形：方头陡壁，远看是一组石，不是几个土包
  lobe(PLACE.green.x - 14, PLACE.green.z - 3, 7.5, 5.5, 15, 10.5, 78, 0.5, 0.5),
  lobe(PLACE.green.x - 5, PLACE.green.z - 15, 5, 3.8, 55, 11.2, 77, 0.45, 0.45),
  lobe(PLACE.green.x - 10, PLACE.green.z + 13, 5.5, 4, -30, 9.6, 77, 0.45, 0.45),
]

/** 二、走脉：沿一条山脊线撒一串峰头。大的也高，小的也矮，中间自然留出垭口。 */
function rowOf(
  seed: number,
  pts: number[],
  o: {
    r: [number, number]
    lift: [number, number]
    gap?: number
    side?: number
    wall?: [number, number]
    start?: number
    /** 沿脊线的一道慢起伏 [幅度, 波长]：一长串峰头里有主有次，不是一排一样高的馒头 */
    wave?: [number, number]
  },
): Lobe[] {
  const ln = new Line(pts)
  const out: Lobe[] = []
  const side = o.side ?? 3
  const wall = o.wall ?? [75, 79]
  let s = o.start ?? 0
  for (let i = 0; s <= ln.length && i < 200; i++) {
    const big = hash2(i, 1, seed)
    const b = hash2(i, 2, seed)
    const c = hash2(i, 3, seed)
    const d = hash2(i, 4, seed)
    const e = hash2(i, 5, seed)
    ln.at(s)
    const r = lerp(o.r[0], o.r[1], big)
    const el = 1 + b * 0.35
    let top = lineH + lerp(o.lift[0], o.lift[1], big * 0.7 + c * 0.3)
    if (o.wave) top += o.wave[0] * Math.sin((s / o.wave[1]) * Math.PI * 2 + seed)
    out.push(
      lobe(lineX + (d - 0.5) * 2 * side, lineZ + (e - 0.5) * 2 * side, r * el, r / el, b * 180, top, lerp(wall[0], wall[1], c), d * 0.6),
    )
    s += r * 2 * (o.gap ?? 0.85)
  }
  return out
}

const ROWS: Lobe[] = [
  ...rowOf(SEED + 71, SPINE.swSpur, { r: [9, 14], lift: [0, 11], start: 22 }),
  ...rowOf(SEED + 72, SPINE.seSpur, { r: [10, 15], lift: [0, 12], start: 20 }),
  ...rowOf(SEED + 73, SPINE.north, { r: [10, 16], lift: [0, 12], start: 14 }),
  ...rowOf(SEED + 74, SPINE.west, { r: [9, 14], lift: [0, 10], start: 12 }),
  ...rowOf(SEED + 75, SPINE.east, { r: [10, 16], lift: [0, 12], start: 22 }),
  ...rowOf(SEED + 76, SPINE.eastSouth, { r: [9, 14], lift: [0, 11], start: 6 }),
  ...rowOf(SEED + 77, SPINE.screen, { r: [12, 19], lift: [0, 13], start: 4 }),
  ...rowOf(SEED + 78, SPINE.screenSouth, { r: [10, 14], lift: [0, 9] }),
  ...rowOf(SEED + 79, SPINE.screenNorth, { r: [10, 15], lift: [0, 10], start: 16 }),
  ...rowOf(SEED + 82, SPINE.southEast, { r: [9, 16], lift: [0, 12], start: 10, wave: [9, 85] }),
  ...rowOf(SEED + 80, SPINE.gorgeN, { r: [10, 19], lift: [0, 13], gap: 0.7, side: 2, wall: [76, 80], wave: [11, 95] }),
  ...rowOf(SEED + 81, SPINE.gorgeS, { r: [10, 19], lift: [0, 15], gap: 0.7, side: 2, wall: [76, 80], wave: [12, 120] }),
]

// 所有点名的、成串的石头放进一张粗格网里，取高度时只看附近的几颗
const BUCKET = 24
const BUCKET_HALF = 624
const BUCKET_N = (BUCKET_HALF * 2) / BUCKET
const BUCKETS: Lobe[][] = (() => {
  const cells: Lobe[][] = Array.from({ length: BUCKET_N * BUCKET_N }, () => [])
  for (const l of [...MASSES, ...ROWS, ...STONES]) {
    const i0 = Math.max(0, Math.floor((l.x - l.reach + BUCKET_HALF) / BUCKET))
    const i1 = Math.min(BUCKET_N - 1, Math.floor((l.x + l.reach + BUCKET_HALF) / BUCKET))
    const j0 = Math.max(0, Math.floor((l.z - l.reach + BUCKET_HALF) / BUCKET))
    const j1 = Math.min(BUCKET_N - 1, Math.floor((l.z + l.reach + BUCKET_HALF) / BUCKET))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells[j * BUCKET_N + i].push(l)
  }
  return cells
})()

/** 山骨 + 点名的石头：山的“形”。 */
function bodyAt(x: number, z: number, flute: number): number {
  let h = spineAt(x, z)
  const i = Math.floor((x + BUCKET_HALF) / BUCKET)
  const j = Math.floor((z + BUCKET_HALF) / BUCKET)
  if (i < 0 || j < 0 || i >= BUCKET_N || j >= BUCKET_N) return h
  const list = BUCKETS[j * BUCKET_N + i]
  for (let n = 0; n < list.length; n++) {
    const l = list[n]
    if (Math.abs(x - l.x) > l.reach || Math.abs(z - l.z) > l.reach) continue
    const e = lobeElev(l, x, z, flute)
    if (e > h - 3) h = smax(h, e, 3)
  }
  return h
}

// 路线和要紧的石壁附近不靠随机的石柱，免得把落脚处埋掉、把瀑布挡住
const KEEP_CLEAR = [
  new Line([40, -214, 0, 40, -226, 0, 47, -253, 0, 57, -283, 0, 42, -296, 0, 55, -304, 0]),
  new Line([164, -285, 0, 142, -288, 0, 130, -289, 0, 110, -292, 0, 90, -300, 0, 67, -303, 0, 55, -304, 0]),
  new Line([49, -168, 0, 49, -180, 0]),
  new Line([-202, -226, 0, -202, -242, 0]),
]

/** 石头不许长在这些地方：水里、溪边、河道、山路上。返回该处石顶允许的最高高度。 */
function clearance(x: number, z: number): number {
  let c = Infinity
  if (TRAIL.boxDist(x, z) < 30) {
    const d = TRAIL.dist(x, z)
    c = Math.min(c, lineH - 1.5 + 1.3 * Math.max(0, d - 4))
  }
  if (RIVER.boxDist(x, z) < 40) {
    const d = RIVER.dist(x, z)
    c = Math.min(c, -2 + 2.2 * Math.max(0, d - 13))
  }
  if (INLET.boxDist(x, z) < 30) {
    const d = INLET.dist(x, z)
    c = Math.min(c, -2 + 1.6 * Math.max(0, d - 8))
  }
  const dp = Math.hypot(x - PLACE.pool.x, z - PLACE.pool.z)
  c = Math.min(c, -2 + 2.4 * Math.max(0, dp - PLACE.pool.r - 3))
  // 瀑布落下的那一线留空，水才挂得住
  if (Math.abs(x - PLACE.fallLip.x) < 10 && z > PLACE.fallLip.z - 3 && z < PLACE.pool.z + 12) c = -10
  // 悬湖与山坳的坪
  if (Math.hypot(x - PLACE.tarn.x, z - PLACE.tarn.z) < PLACE.tarn.r + 5) c = -10
  if (Math.hypot(x - PLACE.saddle.x, z - PLACE.saddle.z) < 12) c = Math.min(c, PLACE.saddle.h - 0.5)
  const dL = LAKE.boxDist(x, z) > 20 ? -30 : LAKE.sd(x, z)
  if (dL > -8) c = Math.min(c, -3 - dL)
  for (const ln of KEEP_CLEAR) if (ln.boxDist(x, z) < 10 && ln.dist(x, z) < 10) c = -10
  return c
}

// 靠在石壁上的小石柱：抖动格网上随机取一些。石顶 = 那一点石壁的高度，于是它一半埋在壁里，
// 一半探出来，顶上是个歇脚的小台，柱身一直垂到崖脚——远看就是石壁上的一道竖褶。
interface LobeGrid {
  cell: number
  n: number
  half: number
  lobes: (Lobe | null)[]
}

function buildButtresses(cell: number, seed: number, keep: number): LobeGrid {
  const half = 560
  const n = Math.ceil((half * 2) / cell)
  const lobes: (Lobe | null)[] = new Array(n * n).fill(null)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const r1 = hash2(i, j, seed)
      const r2 = hash2(i, j, seed + 1)
      const r3 = hash2(i, j, seed + 2)
      const r4 = hash2(i, j, seed + 3)
      const r5 = hash2(i, j, seed + 4)
      const r6 = hash2(i, j, seed + 5)
      if (r6 > keep) continue
      const cx = -half + (i + 0.5 + (r1 - 0.5) * 0.8) * cell
      const cz = -half + (j + 0.5 + (r2 - 0.5) * 0.8) * cell
      const b = bodyAt(cx, cz, 0)
      if (b < 7) continue
      // 只靠在陡壁上：台面、峰顶保持干净
      const gx = bodyAt(cx + 2, cz, 0) - bodyAt(cx - 2, cz, 0)
      const gz = bodyAt(cx, cz + 2, 0) - bodyAt(cx, cz - 2, 0)
      if (Math.hypot(gx, gz) < 5) continue
      const top = Math.min(b - 3 + r3 * 6, clearance(cx, cz))
      if (top < 4) continue
      const rm = 4.6 + r4 * 3.6
      const el = 1 + r5 * 0.45
      lobes[j * n + i] = lobe(cx, cz, rm * el, rm / el, r1 * 180, top, 73 + r2 * 5, r3 * 0.7)
    }
  }
  return { cell, n, half, lobes }
}

const BUTTRESSES = buildButtresses(12.5, SEED + 41, 0.5)

function gridMax(g: LobeGrid, x: number, z: number, flute: number, h: number, k: number): number {
  const ci = Math.floor((x + g.half) / g.cell)
  const cj = Math.floor((z + g.half) / g.cell)
  if (ci < -1 || cj < -1 || ci > g.n || cj > g.n) return h
  for (let j = cj - 1; j <= cj + 1; j++) {
    if (j < 0 || j >= g.n) continue
    for (let i = ci - 1; i <= ci + 1; i++) {
      if (i < 0 || i >= g.n) continue
      const l = g.lobes[j * g.n + i]
      if (!l) continue
      const e = lobeElev(l, x, z, flute)
      if (e > h - k) h = smax(h, e, k)
    }
  }
  return h
}

// ───────────────────────────── 高度函数 ─────────────────────────────

/** 湖底：dL = 到岸线的距离（水里为正） */
function lakeBed(dL: number): number {
  // 岸边几米能蹚水，再往里很快没顶
  return -0.28 * Math.min(dL, 5) - 5.4 * smoothstep(5, 34, dL) - 2.4 * smoothstep(34, 90, dL)
}

// 远山：绕着山谷的几重山影，越远越高。每重 = [半径, 山高, 山体半宽, 沿圈的起伏频率]
const FAR_RINGS = [
  [690, 120, 150, 5.5],
  [1040, 230, 230, 4.2],
  [1560, 340, 330, 3.1],
  [2300, 470, 460, 2.3],
]

/** 远山：世界边缘之外的层层山影。纯粹为了天际线，谁也走不到。 */
function farRanges(x: number, z: number, r: number): number {
  if (r < 470) return 0
  const a = Math.atan2(z, x)
  const ca = Math.cos(a)
  const sa = Math.sin(a)
  let h = 0
  for (let i = 0; i < FAR_RINGS.length; i++) {
    const [R, H, W, f] = FAR_RINGS[i]
    // 山脊线不是正圆：半径随方位摆动
    const rr = R * (1 + 0.16 * gnoise2(ca * 1.3 + i * 9.1, sa * 1.3 - i * 4.7, SEED + 61))
    const d = Math.abs(r - rr) / W
    if (d >= 1) continue
    // 沿着山脊，峰头一个个冒出来；有的地方整段塌下去，留出豁口
    const n1 = gnoise2(ca * f + i * 3.3, sa * f + i * 7.9, SEED + 62)
    const n2 = gnoise2(ca * f * 2.9 + i * 1.7, sa * f * 2.9 - i * 2.3, SEED + 63)
    const crest = Math.max(0, 0.62 + 0.55 * n1 + 0.3 * (1 - Math.abs(n2) * 2))
    const t = 1 - d
    const v = H * crest * t * t * (1.7 - 0.7 * t)
    if (v > h) h = v
  }
  return h * smoothstep(470, 640, r)
}

// 到湖岸的距离是烘焙里最贵的一步（岸线有两百多条边）。离岸远的地方只拿它算缓缓抬升的地面，
// 用一张 4 米的粗格网插值就够了；靠岸 28 米以内（岸坡、浅滩、沙洲都在这里）再逐边精确算。
const LSD_CELL = 4
const LSD_X0 = -440
const LSD_Z0 = -340
const LSD_NX = 223
const LSD_NZ = 195
let lsdGrid: Float32Array | null = null

function lakeDist(x: number, z: number): number {
  if (!lsdGrid) {
    lsdGrid = new Float32Array(LSD_NX * LSD_NZ)
    for (let j = 0; j < LSD_NZ; j++)
      for (let i = 0; i < LSD_NX; i++) lsdGrid[j * LSD_NX + i] = LAKE.sd(LSD_X0 + i * LSD_CELL, LSD_Z0 + j * LSD_CELL)
  }
  const fx = (x - LSD_X0) / LSD_CELL
  const fz = (z - LSD_Z0) / LSD_CELL
  const i = Math.floor(fx)
  const j = Math.floor(fz)
  if (i < 0 || j < 0 || i >= LSD_NX - 1 || j >= LSD_NZ - 1) return LAKE.sd(x, z)
  const tx = fx - i
  const tz = fz - j
  const k = j * LSD_NX + i
  const g = lsdGrid
  const coarse = lerp(lerp(g[k], g[k + 1], tx), lerp(g[k + LSD_NX], g[k + LSD_NX + 1], tx), tz)
  const a = Math.abs(coarse)
  if (a >= 28) return coarse
  const exact = LAKE.sd(x, z)
  return a <= 20 ? exact : lerp(exact, coarse, (a - 20) / 8)
}

/** 地形高度（米）。纯函数，任意 (x,z) 都有定义，世界之外也可以取（用来画远山）。 */
export function terrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z)

  // 手绘的线条带一点抖：大弯 + 小折。瀑布、悬湖一带要对得准，抖动收掉。
  const g1 = gnoise2(x * 0.0105, z * 0.0105, SEED + 11)
  const g3 = gnoise2(x * 0.034, z * 0.034, SEED + 13)
  const g4 = gnoise2(x * 0.034 + 5.1, z * 0.034 + 9.4, SEED + 14)
  const precise = smoothstep(16, 34, Math.hypot(x - PLACE.fallLip.x, z - PLACE.fallLip.z))
  const wx = x + g3 * 2.4 * precise
  const wz = z + g4 * 2.4 * precise
  // 石壁上的棱
  const flute = (gnoise2(x * 0.085, z * 0.085, SEED + 21) + gnoise2(x * 0.19, z * 0.19, SEED + 22) * 0.4) * precise

  // ── 土地 ──
  const lakeFar = LAKE.boxDist(x, z)
  const dL = lakeFar > 240 ? -lakeFar : lakeDist(x + g3 * 2.5, z + g4 * 2.5)
  let h = groundAt(wx, wz, dL, g1, g3)

  // ── 瀑布潭：先在谷底垫出潭岸，石壁从潭边直接立起来 ──
  const dPool = Math.hypot(x - PLACE.pool.x, z - PLACE.pool.z)
  if (dPool < 22) h = lerp(h, PLACE.pool.level + 0.7, smoothstep(22, 13, dPool))

  // ── 山石 ──
  if (r < 640) {
    let rock = bodyAt(wx, wz, flute)
    if (rock > h - 30) {
      rock = gridMax(BUTTRESSES, wx, wz, flute, rock, 2.0)
      if (rock > h - 5) h = smax(h, rock, 5)
    }
  }

  // ── 远山 ──
  h += farRanges(x, z, r)

  // ── 镜湖 ──
  const s = Math.max(0, -dL)
  if (dL > -14) {
    if (dL > 0) h = Math.min(h, lakeBed(dL))
    else {
      // 岸坡：一般是陡些的坡岸；卷首脚下放缓，从小丘上一路走得到水边
      const bank = lerp(0.8, 1.3, smoothstep(30, 70, Math.hypot(x - PLACE.spawn.x, z - PLACE.spawn.z + 20)))
      h = Math.min(h, 0.25 + 0.1 * s + Math.max(0, s - 5) * bank)
    }
    // 芦苇荡：水只没到小腿
    if (dL > 0 && REEDS.boxDist(x, z) <= 0) {
      const dR = REEDS.sd(x, z)
      if (dR > 0) h = Math.max(h, lerp(h, -0.45 - 0.1 * g3, smoothstep(0, 12, dR)))
    }
  }
  // 湖心岛、半岛、沙嘴：都是贴着水面的矮地
  {
    const dx = x - PLACE.island.x
    const dz = z - PLACE.island.z
    const d = Math.hypot(dx * 0.86, dz) + g3 * 1.2
    if (d < 30) h = Math.max(h, PLACE.island.h - (PLACE.island.h + 7) * smoothstep(PLACE.island.r - 4.5, PLACE.island.r + 16, d) + 0.5 * smoothstep(8, 0, d))
    if (PENINSULA.boxDist(x, z) < 16) {
      const d2 = PENINSULA.sd(x + g3 * 1.5, z + g4 * 2)
      // 宽处（小墩）再隆起一点，好种几棵树
      if (d2 > -14) h = Math.max(h, d2 > 0 ? 0.1 + 2.2 * smoothstep(0, 6, d2) + 1.6 * smoothstep(6, 11, d2) : -7 * smoothstep(0, -14, d2))
    }
    if (SPIT.boxDist(x, z) < 16) {
      const d3 = SPIT.sd(x + g4 * 1.5, z + g3 * 1.5)
      if (d3 > -14) h = Math.max(h, d3 > 0 ? 0.1 + 1.5 * smoothstep(0, 5, d3) : -7 * smoothstep(0, -14, d3))
    }
    if (SPIT_ISLE.boxDist(x, z) < 12) {
      const d4 = SPIT_ISLE.sd(x + g4, z + g3)
      if (d4 > -10) h = Math.max(h, d4 > 0 ? 0.05 + 0.8 * smoothstep(0, 3.5, d4) : -6 * smoothstep(0, -10, d4))
    }
  }

  // ── 溪口、潭与河：把地挖开 ──
  if (INLET.boxDist(x, z) < 16) {
    const d = INLET.dist(x, z)
    if (d < 16) h = Math.min(h, -lineH + 1.6 * smoothstep(2.5, 6.5, d) + Math.max(0, d - 6.5) * 0.9)
  }
  // 潭的南沿：溪口别把潭岸挖穿。潭水漫过一道石坎（比水面高 0.3 米），再翻下四米的叠水进溪口
  if (dPool < PLACE.pool.r + 4) h = Math.max(h, PLACE.pool.level + 0.3 - Math.max(0, dPool - PLACE.pool.r - 0.8) * 1.9)
  if (dPool < PLACE.pool.r + 1.2) {
    const bank = PLACE.pool.level + 0.7
    const basin = PLACE.pool.level - 0.25 - 2.4 * smoothstep(PLACE.pool.r, 3.5, dPool)
    h = Math.min(h, lerp(bank, basin, smoothstep(PLACE.pool.r + 1.2, PLACE.pool.r - 0.6, dPool)))
  }
  if (r < 900 && RIVER.boxDist(x, z) < 60) {
    const d = RIVER.dist(x, z) + g3 * 1.5
    if (d < 60) {
      // 河床 → 水边可走的石滩 → 峡壁
      const depth = lineH
      const bed = -depth + (depth - 0.3) * smoothstep(3, 7.5, d)
      // 进了峡谷，两岸立成石壁
      const steep = lerp(2.3, 3.6, smoothstep(215, 255, x))
      const wall = d < 12.5 ? bed + 1.6 * smoothstep(7.5, 10, d) : 1.3 + (d - 12.5) * steep
      const fade = smoothstep(880, 640, r)
      h = lerp(h, Math.min(h, wall), fade)
    }
  }

  // ── 路与台：最后落笔，保证能走、能站 ──
  if (TRAIL.boxDist(x, z) < 8) {
    const d = TRAIL.dist(x, z)
    if (d < 6) h = lerp(h, lineH, smoothstep(5.2, 2.2, d))
  }
  // 悬湖
  {
    const d = Math.hypot(x - PLACE.tarn.x, z - PLACE.tarn.z)
    if (d < PLACE.tarn.r + 6) {
      h = lerp(h, PLACE.tarn.level + 0.5, smoothstep(PLACE.tarn.r + 6, PLACE.tarn.r + 2, d))
      const bed = PLACE.tarn.level - 0.2 - 2.6 * smoothstep(PLACE.tarn.r, 4, d)
      if (d < PLACE.tarn.r + 1.5) h = Math.min(h, lerp(h, bed, smoothstep(PLACE.tarn.r + 1.5, PLACE.tarn.r - 1, d)))
    }
  }
  // 苔岸的窝
  h = pad(h, x, z, PLACE.green.x, PLACE.green.z, 5.5, 10.5, PLACE.green.h)
  // 丹岩的石台、峡口的观景石
  h = shelf(h, x, z, PLACE.red.x, PLACE.red.z, 4.2, 3, 10, PLACE.red.h, 1.6)
  h = shelf(h, x, z, PLACE.gorgeRim.x, PLACE.gorgeRim.z, 5, 4, 0, PLACE.gorgeRim.h, 2)
  // 山坳的坪、峰顶、卷首
  h = pad(h, x, z, PLACE.saddle.x, PLACE.saddle.z, 7, 13, PLACE.saddle.h)
  h = pad(h, x, z, PLACE.summit.x, PLACE.summit.z, 2.6, 5.5, PLACE.summit.h)
  h = pad(h, x, z, PLACE.spawn.x, PLACE.spawn.z, 2.5, 5.5, PLACE.spawn.h)
  h = pad(h, x, z, PLACE.pillarView.x, PLACE.pillarView.z, 4, 9, PLACE.pillarView.h)
  h = pad(h, x, z, PLACE.bambooHut.x, PLACE.bambooHut.z, 5, 11, PLACE.bambooHut.h)

  return h
}

/**
 * 脚下是什么（给脚步声、动画用）：山路和赭坡是土，河滩是沙，石头堆出来的地方是石。
 * 返回 null 表示没有特别的说法，交给坡度和水边去判断。h = 该处的地面高度。
 */
export function surfaceHint(x: number, z: number, h: number): 'earth' | 'rock' | 'sand' | null {
  if (TRAIL.boxDist(x, z) < 4 && TRAIL.dist(x, z) < 2.8) return 'earth'
  {
    // 赭坡的红土台（含背后的缓坡）
    const dx = x - (PLACE.ochre.x + 18)
    const dz = z - (PLACE.ochre.z - 6)
    if (dx * dx + dz * dz < 44 * 44 && h > 6) return 'earth'
  }
  if (RIVER.boxDist(x, z) < 12 && RIVER.dist(x, z) < 9 && h < 2) return 'sand'
  if (Math.hypot(x, z) < 640 && bodyAt(x, z, 0) > h - 0.8) return 'rock'
  return null
}

/** 把高度函数烘焙成 RES×RES 的网格。下标 = iz * RES + ix，x = -SIZE/2 + ix * cell。 */
export function bakeHeights(): Float32Array {
  const n = WORLD_RES
  const out = new Float32Array(n * n)
  const cell = WORLD_SIZE / (n - 1)
  const half = WORLD_SIZE / 2
  for (let iz = 0; iz < n; iz++) {
    const z = -half + iz * cell
    for (let ix = 0; ix < n; ix++) {
      out[iz * n + ix] = terrainHeight(-half + ix * cell, z)
    }
  }
  return out
}
