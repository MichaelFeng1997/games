// 局部 1 米可走格 + 流场。系统 'nav'：排在 'colliders' 之后，烘焙时碰撞 BVH 已经建好。
//
// 只在有疵的地方烘（NAV_REGIONS：南麓、稿院、回望坡、砚池一整块），别处 flowDir() 说“没有”，mover 走直线。
//
// 烘焙（init 一次，≤45 毫秒）：
//   1. 地形：每个格点（整数米）取 heightAt、水面、坡度。水深 > 0.1 米、坡 > 46° 的格走不了（疵不下水，上不了陡坡）。
//   2. 碰撞 BVH 里地形以外的三角形（树干、屋、石、桥、栈道……）：用 shapecast 的 intersectsRange 只翻这块地方，
//      按顶点号跳过地形（地形是第一个登记的碰撞体，顶点在最前面），剩下的逐个栅格化进格子：
//        · 朝上的面（法线 y ≥ 0.7）记“这格上面有台面”；
//        · 别的面（墙、树干、石壁）记它在这格占的高度段。
//      竖直的墙比格子还薄，竖着往下打射线是看不见它的，所以墙一律按三角形落格。
//   3. 有台面的格：竖向射线（从地面上 4.2 米往下）找脚下最高的可站面——桥、栈道、矮石顶就是这格的“地”。
//   4. 墙的高度段和“地上 0.4..1.0 米”这一层身子重叠：挡。
//   5. 每格离最近的挡格多远（倒角距离变换，米）：mover 据此决定要不要做胶囊推出，流场据此绕开墙根。
// 流场：以主角为源、在他周围 ±40 格的窗里跑 Dial 桶队列（整数代价：直 10、斜 14，贴墙加价）。
//   邻格能走过去：两格都能走、地面高差 ≤ 0.45 米（斜 0.6）、斜走时两侧直邻也能走（不切墙角）。
//   主角换了格、且离上次算过了 120 毫秒才重算（最多 600 毫秒一次）；没有疵来问就不算。
// flowDir() 顺着下降的链往前看 3 格，朝那一格走；两点之间整条直线都走得通时，clearLine() 让 mover 直接走直线。

import * as THREE from 'three'
import type { Game, System } from '../core/types'
import { Queries } from '../player/controller'
import { debugExt } from '../core/debug-ext'

export interface NavRegion {
  name: string
  /** 整数米：格点从 (x0, z0) 到 (x1, z1)，含两端 */
  x0: number
  z0: number
  x1: number
  z1: number
}

/** 烘焙的范围。稿院的建筑照样烘：它们在碰撞 BVH 里 */
export const NAV_REGIONS: NavRegion[] = [{ name: 'nanlu', x0: -215, z0: 222, x1: 15, z1: 362 }]

/** 格的标志位 */
export const NAV = {
  /** 走得了 */
  WALK: 1,
  /** 地面是碰撞体（桥、栈道、石顶），不是地形：mover 要打射线贴地 */
  DECK: 2,
  /** 1.5 米内有地形以外的碰撞体：mover 要做胶囊推出、打射线 */
  PROP: 4,
  WATER: 8,
  STEEP: 16,
  WALL: 32,
} as const

/** 能迈上去的高差（米）：直邻、斜邻 */
const STEP = 0.45
const STEP_DIAG = 0.6
/** 身子这一层：地面以上 [BAND_LO, BAND_HI] 米有墙就挡 */
const BAND_LO = 0.4
const BAND_HI = 1.0
/** 台面最多比地形高多少还算“地”（桥面） */
const DECK_MAX = 4.2
const TAN46 = Math.tan((46 * Math.PI) / 180)
/** 流场的窗：主角周围 ±WIN 格 */
const WIN = 40
const WSIZE = 2 * WIN + 1
const UNREACHED = 0xffff

export class NavGrid {
  readonly x0: number
  readonly z0: number
  readonly nx: number
  readonly nz: number
  readonly floor: Float32Array
  readonly flag: Uint8Array
  /** 离最近挡格的距离（米，封顶 6） */
  readonly clear: Float32Array
  bakeMs = 0
  walkable = 0
  props = 0
  rays = 0

  constructor(readonly region: NavRegion) {
    this.x0 = region.x0
    this.z0 = region.z0
    this.nx = region.x1 - region.x0 + 1
    this.nz = region.z1 - region.z0 + 1
    const n = this.nx * this.nz
    this.floor = new Float32Array(n)
    this.flag = new Uint8Array(n)
    this.clear = new Float32Array(n)
  }

  /** (x, z) 所在格的编号；格外为 -1 */
  index(x: number, z: number): number {
    const ix = Math.round(x - this.x0)
    const iz = Math.round(z - this.z0)
    if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) return -1
    return iz * this.nx + ix
  }

  contains(x: number, z: number): boolean {
    return x >= this.x0 - 0.5 && z >= this.z0 - 0.5 && x <= this.x0 + this.nx - 0.5 && z <= this.z0 + this.nz - 0.5
  }

  walk(i: number): boolean {
    return i >= 0 && (this.flag[i] & NAV.WALK) !== 0
  }
}

// ───────────────────────────── 烘焙 ─────────────────────────────

const tmpA = new THREE.Vector3()
const tmpB = new THREE.Vector3()
const tmpC = new THREE.Vector3()
const tmpN = new THREE.Vector3()
const tmpE = new THREE.Vector3()

/** 点 (px, pz) 到三角形（xz 投影）的距离（米） */
function triDist2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  // 在三角形里：0
  const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz)
  const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz)
  const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az)
  const neg = d1 < 0 || d2 < 0 || d3 < 0
  const pos = d1 > 0 || d2 > 0 || d3 > 0
  if (!(neg && pos)) return 0
  return Math.min(segDist(px, pz, ax, az, bx, bz), segDist(px, pz, bx, bz, cx, cz), segDist(px, pz, cx, cz, ax, az))
}
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax
  const ez = bz - az
  const l = ex * ex + ez * ez
  let t = l > 1e-12 ? ((px - ax) * ex + (pz - az) * ez) / l : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(px - ax - ex * t, pz - az - ez * t)
}

/**
 * 已知的高台面（砚台）。砚台南半边比地形高出 5–12 米（地形朝南落下去），
 * 竖向射线从“地形 + DECK_MAX”起打，起点在砚台里面，打不到台面：那些格的地被当成砚台底下的地形，竹桩不算墙、
 * 墨滴崽的流场在砚上断成两截（探针：(-170, 302) 的地 22.8，竹桩六丛只有北边两丛是墙）。
 * 登记一个 (x, z) → 台面高（不在台面上给 -Infinity）的函数，那些格从台面上方起打
 */
const floorHints: ((x: number, z: number) => number)[] = []
export function addNavFloorHint(fn: (x: number, z: number) => number): void {
  if (!floorHints.includes(fn)) floorHints.push(fn)
}

export function bakeGrid(g: Game, region: NavRegion): NavGrid {
  const t0 = performance.now()
  const grid = new NavGrid(region)
  const { nx, nz, x0, z0, floor, flag, clear } = grid
  const n = nx * nz
  const W = g.world
  const terrH = new Float32Array(n)

  // 1. 地形、水、坡
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix
      const x = x0 + ix
      const z = z0 + iz
      const h = W.heightAt(x, z)
      terrH[i] = h
      floor[i] = h
      flag[i] = W.waterLevelAt(x, z) > h + 0.1 ? NAV.WATER : 0
    }
  }
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix
      const ia = ix > 0 ? i - 1 : i
      const ib = ix < nx - 1 ? i + 1 : i
      const ic = iz > 0 ? i - nx : i
      const id = iz < nz - 1 ? i + nx : i
      const gx = (terrH[ib] - terrH[ia]) / Math.max(1, (ix < nx - 1 ? 1 : 0) + (ix > 0 ? 1 : 0))
      const gz = (terrH[id] - terrH[ic]) / Math.max(1, (iz < nz - 1 ? 1 : 0) + (iz > 0 ? 1 : 0))
      if (Math.hypot(gx, gz) > TAN46) flag[i] |= NAV.STEEP
    }
  }

  // 2. 地形以外的碰撞三角形：落格
  const wallLo = new Float32Array(n).fill(Infinity)
  const wallHi = new Float32Array(n).fill(-Infinity)
  const hasTop = new Uint8Array(n)
  const near = new Uint8Array(n)
  const bvh = W.collider
  if (bvh) {
    const terrain = g.scene.getObjectByName('terrain') as THREE.Mesh | undefined
    const tc = terrain ? (terrain.geometry.getAttribute('position')?.count ?? 0) : 0
    const index = bvh.geometry.index!.array
    const pos = bvh.geometry.getAttribute('position').array as Float32Array
    const box = new THREE.Box3(new THREE.Vector3(x0 - 1, -1e4, z0 - 1), new THREE.Vector3(x0 + nx, 1e4, z0 + nz))
    const xMax = x0 + nx - 1
    const zMax = z0 + nz - 1
    // 认 Queries.mask（同 player/controller.ts）：1 = 不存在（没上墨的炭稿、墨猪石），
    // 2 = 栏杆（只拦身子：算墙、不算台面），3 = 踏板（走着时只当脚下的地：算台面、不算墙）。原来一律当实的
    const mask = Queries.mask
    const tri = (i: number) => {
      const a = index[3 * i]
      if (a < tc) return
      const mv = mask !== null && a < mask.length ? mask[a] : 0
      if (mv === 1) return
      const b = index[3 * i + 1]
      const c = index[3 * i + 2]
      tmpA.set(pos[3 * a], pos[3 * a + 1], pos[3 * a + 2])
      tmpB.set(pos[3 * b], pos[3 * b + 1], pos[3 * b + 2])
      tmpC.set(pos[3 * c], pos[3 * c + 1], pos[3 * c + 2])
      const minX = Math.min(tmpA.x, tmpB.x, tmpC.x)
      const maxX = Math.max(tmpA.x, tmpB.x, tmpC.x)
      const minZ = Math.min(tmpA.z, tmpB.z, tmpC.z)
      const maxZ = Math.max(tmpA.z, tmpB.z, tmpC.z)
      if (maxX < x0 - 2 || minX > xMax + 2 || maxZ < z0 - 2 || minZ > zMax + 2) return
      tmpN.subVectors(tmpB, tmpA).cross(tmpE.subVectors(tmpC, tmpA))
      const len = tmpN.length()
      if (len < 1e-9) return
      const ny = tmpN.y / len
      const yLo = Math.min(tmpA.y, tmpB.y, tmpC.y)
      const yHi = Math.max(tmpA.y, tmpB.y, tmpC.y)
      // “附近有东西”：外扩 1.5 米
      const ex0 = Math.max(0, Math.ceil(minX - 1.5 - x0))
      const ex1 = Math.min(nx - 1, Math.floor(maxX + 1.5 - x0))
      const ez0 = Math.max(0, Math.ceil(minZ - 1.5 - z0))
      const ez1 = Math.min(nz - 1, Math.floor(maxZ + 1.5 - z0))
      for (let iz = ez0; iz <= ez1; iz++) for (let ix = ex0; ix <= ex1; ix++) near[iz * nx + ix] = 1
      // 落格：格心到三角形（xz 投影）不超过半格
      const cx0 = Math.max(0, Math.ceil(minX - 0.55 - x0))
      const cx1 = Math.min(nx - 1, Math.floor(maxX + 0.55 - x0))
      const cz0 = Math.max(0, Math.ceil(minZ - 0.55 - z0))
      const cz1 = Math.min(nz - 1, Math.floor(maxZ + 0.55 - z0))
      for (let iz = cz0; iz <= cz1; iz++) {
        for (let ix = cx0; ix <= cx1; ix++) {
          const px = x0 + ix
          const pz = z0 + iz
          if (triDist2D(px, pz, tmpA.x, tmpA.z, tmpB.x, tmpB.z, tmpC.x, tmpC.z) > 0.55) continue
          const i2 = iz * nx + ix
          if (ny >= 0.7) {
            if (mv !== 2) hasTop[i2] = 1
          } else if (mv !== 3) {
            if (yLo < wallLo[i2]) wallLo[i2] = yLo
            if (yHi > wallHi[i2]) wallHi[i2] = yHi
          }
        }
      }
    }
    bvh.shapecast({
      intersectsBounds: (b) => b.intersectsBox(box),
      intersectsRange: (offset, count) => {
        for (let i = offset; i < offset + count; i++) tri(i)
        return false
      },
    })

    // 3. 有台面的格：竖向射线找脚下最高的可站面
    const q = new Queries()
    q.bvh = bvh
    for (let i = 0; i < n; i++) {
      if (near[i]) grid.props++
      if (!hasTop[i]) continue
      const x = x0 + (i % nx)
      const z = z0 + Math.floor(i / nx)
      const h = terrH[i]
      grid.rays++
      let top = h + DECK_MAX
      for (const fn of floorHints) {
        const y = fn(x, z)
        if (Number.isFinite(y) && y + 0.5 > top) top = y + 0.5
      }
      if (q.raycast(x, top, z, 0, -1, 0, top - h + 0.6, true) && q.hitNormal.y >= 0.7 && q.hitPoint.y > h + 0.03) {
        floor[i] = q.hitPoint.y
        flag[i] |= NAV.DECK
        flag[i] &= ~(NAV.WATER | NAV.STEEP)
      }
    }
  }

  // 4. 能不能走
  for (let i = 0; i < n; i++) {
    let f = flag[i]
    if (near[i]) f |= NAV.PROP
    const fl = floor[i]
    if (wallHi[i] >= fl + BAND_LO && wallLo[i] <= fl + BAND_HI) f |= NAV.WALL
    if (!(f & (NAV.WATER | NAV.STEEP | NAV.WALL))) {
      f |= NAV.WALK
      grid.walkable++
    }
    flag[i] = f
  }

  // 5. 离挡格多远：两遍倒角距离变换（1, √2）
  const BIG = 6
  for (let i = 0; i < n; i++) clear[i] = flag[i] & NAV.WALK ? BIG : 0
  // 台面的边（台面和旁边高差迈不过去的地方：台子、栈桥的沿）也算挡格：Mover 在这附近做胶囊推出，身子不会嵌进台子侧面
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix
      if (!clear[i]) continue
      for (let k = 0; k < 4; k++) {
        const jx = ix + DX[k]
        const jz = iz + DZ[k]
        if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue
        const j = jz * nx + jx
        if ((flag[i] | flag[j]) & NAV.DECK && Math.abs(floor[i] - floor[j]) > STEP) {
          clear[i] = 0
          break
        }
      }
    }
  }
  const S2 = Math.SQRT2
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix
      let v = clear[i]
      if (v === 0) continue
      if (ix > 0) v = Math.min(v, clear[i - 1] + 1)
      if (iz > 0) {
        v = Math.min(v, clear[i - nx] + 1)
        if (ix > 0) v = Math.min(v, clear[i - nx - 1] + S2)
        if (ix < nx - 1) v = Math.min(v, clear[i - nx + 1] + S2)
      }
      clear[i] = v
    }
  }
  for (let iz = nz - 1; iz >= 0; iz--) {
    for (let ix = nx - 1; ix >= 0; ix--) {
      const i = iz * nx + ix
      let v = clear[i]
      if (v === 0) continue
      if (ix < nx - 1) v = Math.min(v, clear[i + 1] + 1)
      if (iz < nz - 1) {
        v = Math.min(v, clear[i + nx] + 1)
        if (ix < nx - 1) v = Math.min(v, clear[i + nx + 1] + S2)
        if (ix > 0) v = Math.min(v, clear[i + nx - 1] + S2)
      }
      clear[i] = v
    }
  }
  grid.bakeMs = performance.now() - t0
  return grid
}

// ───────────────────────────── 流场 ─────────────────────────────

const DX = [1, -1, 0, 0, 1, -1, 1, -1]
const DZ = [0, 0, 1, -1, 1, 1, -1, -1]

class Flow {
  readonly dist = new Uint16Array(WSIZE * WSIZE)
  /** 窗左下角的格（整格坐标） */
  wx0 = 0
  wz0 = 0
  /** 主角所在的格（窗中心） */
  cx = -1e9
  cz = -1e9
  /** 上次算的时刻（毫秒，paced） */
  at = -1e9
  valid = false
  /** 统计 */
  computes = 0
  lastMs = 0
  // Dial 桶：边的最大代价 < 32
  private buckets: Int32Array[] = Array.from({ length: 32 }, () => new Int32Array(WSIZE * WSIZE))
  private counts = new Int32Array(32)

  constructor(readonly grid: NavGrid) {}

  /** 窗里的编号；窗外 -1 */
  wi(ix: number, iz: number): number {
    const a = ix - this.wx0
    const b = iz - this.wz0
    if (a < 0 || b < 0 || a >= WSIZE || b >= WSIZE) return -1
    return b * WSIZE + a
  }

  /** 两格之间走得过去吗（ia、ib 是格网编号；diag = 斜邻） */
  passable(ia: number, ib: number, diag: boolean, ix: number, iz: number, dx: number, dz: number): boolean {
    const G = this.grid
    if (!(G.flag[ib] & NAV.WALK)) return false
    if (Math.abs(G.floor[ib] - G.floor[ia]) > (diag ? STEP_DIAG : STEP)) return false
    if (diag) {
      const s1 = iz * G.nx + ix + dx
      const s2 = (iz + dz) * G.nx + ix
      if (!(G.flag[s1] & NAV.WALK) || !(G.flag[s2] & NAV.WALK)) return false
    }
    return true
  }

  compute(px: number, py: number, pz: number): void {
    const t0 = performance.now()
    const G = this.grid
    const cix = Math.round(px - G.x0)
    const ciz = Math.round(pz - G.z0)
    this.cx = cix
    this.cz = ciz
    this.wx0 = cix - WIN
    this.wz0 = ciz - WIN
    const dist = this.dist
    dist.fill(UNREACHED)
    this.counts.fill(0)
    // 源：主角脚下 2.5 米内、地面不比脚高出 1 米的格（人在墙上、屋顶上时就是墙根、屋下）
    let seeded = 0
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const ix = cix + dx
        const iz = ciz + dz
        if (ix < 0 || iz < 0 || ix >= G.nx || iz >= G.nz) continue
        const i = iz * G.nx + ix
        if (!(G.flag[i] & NAV.WALK)) continue
        const d = Math.hypot(G.x0 + ix - px, G.z0 + iz - pz)
        if (d > 2.5 || G.floor[i] > py + 1.0) continue
        const c = Math.round(d * 10)
        const w = this.wi(ix, iz)
        if (c < dist[w]) {
          dist[w] = c
          this.push(c, w)
          seeded++
        }
      }
    }
    // Dial：桶按代价 mod 32 循环
    let cur = 0
    let left = seeded
    let guard = 0
    while (left > 0 && guard < 1 << 22) {
      const b = cur & 31
      if (this.counts[b] === 0) {
        cur++
        guard++
        continue
      }
      const w = this.buckets[b][--this.counts[b]]
      left--
      if (dist[w] !== cur) continue
      const wa = w % WSIZE
      const wb = (w - wa) / WSIZE
      const ix = wa + this.wx0
      const iz = wb + this.wz0
      const i = iz * G.nx + ix
      for (let k = 0; k < 8; k++) {
        const jx = ix + DX[k]
        const jz = iz + DZ[k]
        const ja = wa + DX[k]
        const jb = wb + DZ[k]
        if (ja < 0 || jb < 0 || ja >= WSIZE || jb >= WSIZE) continue
        if (jx < 0 || jz < 0 || jx >= G.nx || jz >= G.nz) continue
        const j = jz * G.nx + jx
        const diag = k >= 4
        if (!this.passable(i, j, diag, ix, iz, DX[k], DZ[k])) continue
        const cl = G.clear[j]
        const c = cur + (diag ? 14 : 10) + (cl < 1.2 ? 8 : cl < 2.1 ? 3 : 0)
        const wj = jb * WSIZE + ja
        if (c < dist[wj]) {
          dist[wj] = c
          this.push(c, wj)
          left++
        }
      }
    }
    this.valid = true
    this.computes++
    this.lastMs = performance.now() - t0
  }

  private push(c: number, w: number): void {
    const b = c & 31
    this.buckets[b][this.counts[b]++] = w
  }

  /** (x, z) 处的流向：顺着下降的链看 3 格，朝那一格走 */
  dir(x: number, z: number, out: THREE.Vector3): boolean {
    if (!this.valid) return false
    const G = this.grid
    let ix = Math.round(x - G.x0)
    let iz = Math.round(z - G.z0)
    let w = this.wi(ix, iz)
    if (w >= 0 && this.dist[w] === UNREACHED) {
      // 站在不能走的格上（树、石头旁 0.5 米内的那一格，身子其实没碰着）：朝周围两格内离主角最近的那一格走
      let best = UNREACHED
      let bx = 0
      let bz = 0
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const ww = this.wi(ix + dx, iz + dz)
          if (ww < 0) continue
          const d = this.dist[ww] + (Math.abs(dx) + Math.abs(dz)) * 6
          if (this.dist[ww] !== UNREACHED && d < best) {
            best = d
            bx = dx
            bz = dz
          }
        }
      }
      if (best === UNREACHED) return false
      const tx = G.x0 + ix + bx - x
      const tz = G.z0 + iz + bz - z
      const l = Math.hypot(tx, tz)
      if (l < 1e-3) return false
      out.set(tx / l, 0, tz / l)
      return true
    }
    if (w < 0) return false
    if (this.dist[w] <= 12) return false
    for (let step = 0; step < 3; step++) {
      let best = this.dist[w]
      let bk = -1
      for (let k = 0; k < 8; k++) {
        const ww = this.wi(ix + DX[k], iz + DZ[k])
        if (ww < 0) continue
        const d = this.dist[ww]
        if (d < best) {
          best = d
          bk = k
        }
      }
      if (bk < 0) break
      ix += DX[bk]
      iz += DZ[bk]
      w = this.wi(ix, iz)
      if (best <= 12) break
    }
    const tx = G.x0 + ix - x
    const tz = G.z0 + iz - z
    const l = Math.hypot(tx, tz)
    if (l < 1e-3) return false
    out.set(tx / l, 0, tz / l)
    return true
  }

  /** (x, z) 到主角的流场代价（米）；不通为 Infinity */
  cost(x: number, z: number): number {
    if (!this.valid) return Infinity
    const G = this.grid
    const w = this.wi(Math.round(x - G.x0), Math.round(z - G.z0))
    if (w < 0 || this.dist[w] === UNREACHED) return Infinity
    return this.dist[w] / 10
  }
}

// ───────────────────────────── 模块状态与接口 ─────────────────────────────

const grids: NavGrid[] = []
const flows: Flow[] = []
let game: Game | null = null
/** 这一帧有疵问过流场（没人问就不算） */
let wanted = false

/** (x, z) 落在哪一块格里 */
export function gridAt(x: number, z: number): NavGrid | null {
  for (const g of grids) if (g.contains(x, z)) return g
  return null
}

function flowAt(x: number, z: number): Flow | null {
  for (const f of flows) if (f.grid.contains(x, z)) return f
  return null
}

/**
 * (x, z) 处朝主角走的流场方向（水平单位向量写进 out）。没烘焙、在格外、窗外、离主角不到一米多（直接走过去）：false。
 */
export function flowDir(x: number, z: number, out: THREE.Vector3): boolean {
  const f = flowAt(x, z)
  if (!f) return false
  wanted = true
  return f.dir(x, z, out)
}

/** 到主角的流场路程（米）；不通、格外为 Infinity */
export function flowCost(x: number, z: number): number {
  const f = flowAt(x, z)
  if (!f) return Infinity
  wanted = true
  return f.cost(x, z)
}

/** 这一点所在格的信息：没有格（格外）为 null */
export function navCell(x: number, z: number): { floor: number; flag: number; clear: number } | null {
  const G = gridAt(x, z)
  if (!G) return null
  const i = G.index(x, z)
  if (i < 0) return null
  return { floor: G.floor[i], flag: G.flag[i], clear: G.clear[i] }
}

/**
 * 从 a 到 b 的直线（地上）一路都走得通吗：每一格能走、离墙 ≥ radius、相邻格高差迈得过去。
 * 两端有一端在格外：false（交给流场或直线兜底）。
 */
export function clearLine(ax: number, az: number, bx: number, bz: number, radius: number): boolean {
  const G = gridAt(ax, az)
  if (!G || !G.contains(bx, bz)) return false
  const L = Math.hypot(bx - ax, bz - az)
  const steps = Math.max(1, Math.ceil(L / 0.5))
  let prev = G.index(ax, az)
  if (prev < 0) return false
  for (let s = 1; s <= steps; s++) {
    const t = s / steps
    const i = G.index(ax + (bx - ax) * t, az + (bz - az) * t)
    if (i < 0) return false
    if (i === prev) continue
    if (!(G.flag[i] & NAV.WALK)) return false
    if (G.clear[i] < radius + 0.35) return false
    if (Math.abs(G.floor[i] - G.floor[prev]) > STEP_DIAG) return false
    prev = i
  }
  return true
}

/** 统计（调试、enemy-nav 用） */
export function navStats() {
  return {
    regions: grids.map((G) => ({
      name: G.region.name,
      nx: G.nx,
      nz: G.nz,
      cells: G.nx * G.nz,
      walkable: G.walkable,
      props: G.props,
      rays: G.rays,
      bakeMs: +G.bakeMs.toFixed(2),
    })),
    flows: flows.map((f) => ({ computes: f.computes, lastMs: +f.lastMs.toFixed(3), valid: f.valid })),
  }
}

/** 每帧（enemies 系统 update 里）：有疵问过流场、主角换了格，就重算主角所在那一块的流场 */
export function navTick(nowMs: number): void {
  const g = game
  if (!g) return
  // 碰撞世界换过了（测试加盒子、擂台）：马上重新烘焙（十几毫秒，很少发生）。
  // 碰撞屏蔽改了（炭稿上墨、墨猪石实了）：等它停 REBAKE_QUIET_MS 再烘一次。
  // 炭稿、栈道是一段一段实的，原来每实一段就整张重烘一次（每次 8 毫秒，一座牌坊顿三下）
  if (g.world.collider !== bakedBvh) bakeAll(g)
  else if (Queries.maskRev !== bakedRev) {
    if (Queries.maskRev !== pendingRev) {
      pendingRev = Queries.maskRev
      pendingAt = nowMs
    } else if (nowMs - pendingAt >= REBAKE_QUIET_MS) bakeAll(g)
  }
  if (!wanted) return
  wanted = false
  const p = g.player?.state.position
  if (!p) return
  for (const f of flows) {
    if (!f.grid.contains(p.x, p.z)) {
      f.valid = false
      continue
    }
    const cix = Math.round(p.x - f.grid.x0)
    const ciz = Math.round(p.z - f.grid.z0)
    const moved = cix !== f.cx || ciz !== f.cz
    const age = nowMs - f.at
    if ((moved && age >= 120) || age >= 600 || !f.valid) {
      f.compute(p.x, p.y, p.z)
      f.at = nowMs
    }
  }
}

/** 屏蔽改了以后，停这么久（paced 毫秒）没再改才重烘 */
const REBAKE_QUIET_MS = 300
let pendingRev = -1
let pendingAt = 0

/** 烘焙时用的那棵碰撞树 */
let bakedBvh: unknown = null
/** 烘焙时碰撞屏蔽改到第几次（Queries.maskRev） */
let bakedRev = -1

function bakeAll(g: Game): void {
  grids.length = 0
  flows.length = 0
  bakedBvh = g.world.collider
  bakedRev = Queries.maskRev
  for (const r of NAV_REGIONS) {
    const G = bakeGrid(g, r)
    grids.push(G)
    flows.push(new Flow(G))
  }
}

export default function createNav(g: Game): System {
  return {
    name: 'nav',
    init() {
      game = g
      Queries.navBounds = NAV_REGIONS
      bakeAll(g)
      debugExt('navInfo', () => navStats())
      debugExt('navCell', (x: number, z: number) => navCell(x, z))
      debugExt('navFlow', (x: number, z: number) => {
        const v = new THREE.Vector3()
        const ok = flowDir(x, z, v)
        return { ok, dir: [v.x, v.z], cost: flowCost(x, z) }
      })
    },
  }
}
