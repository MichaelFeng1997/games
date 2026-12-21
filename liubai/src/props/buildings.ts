// 亭、屋、桥、碑、舟：小、素、准。全部并进一个网格（一种材质、一个 draw call），部件号决定怎么画。
// 碰撞体另外用简单的几何体（台基、柱、栏、屋身、屋顶面、桥面）登记。
//
// 画法（界画的规矩）：木作是墨线 + 赭石，柱子在有了朱砂以后上一层朱红；屋面是淡墨的瓦，
// 檐口一道石青（或石绿）的釉线；茅屋是一笔笔顺着坡刷下来的草；石作与山石同一支笔。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import type { Game, Landmark } from '../core/types'
import { makePaintMaterial } from '../render/materials'
import { beam, box, Builder, lathe, tube } from './geom'
import { rockGeometry, STONE_GLSL } from './rocks'
import { PROPS_FRAG } from './shade'

// 部件号
export const B_TIMBER = 0
export const B_POST = 1
export const B_TILE = 2
export const B_UNDER = 3
export const B_STONE = 4
export const B_THATCH = 5
export const B_WALL = 6
export const B_DARK = 7
export const B_PLANK = 8
export const B_RIDGE = 9
const FLOAT_FLAG = 0.985 // 顶点色 b 大于这个值：这块东西是小舟上的（跟着船走），着色器里整块搬动；别的部件的 b 一律 ≤ 0.9
/** 小舟上那根撑篙的 b（比船身的 0.995 小一档）：它有自己的变换——拿在人手里时跟着手走 */
const POLE_B = 0.989
const POLE_SPLIT = 0.992

const UP = new THREE.Vector3(0, 1, 0)
const dirOf = (yaw: number) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
/** yaw 朝向的右手方向 */
const rightOf = (yaw: number) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))

type Ground = (x: number, z: number) => number

/**
 * 各处的几个关键点（世界坐标），给测试脚本、别的模块用：
 * 亭/屋的地面、屋顶上的一点、门口；桥面的中线；舟的位置。挂在 buildings 网格的 userData.spots 上。
 */
export const BUILDING_SPOTS: Record<string, Record<string, number[] | number[][]>> = {}

/** 某处的关键点（见 BUILDING_SPOTS）；没有就是 undefined */
export function spotOf(id: string): Readonly<Record<string, number[] | number[][]>> | undefined {
  return BUILDING_SPOTS[id]
}

/** 九曲桥（或别的桥）桥面的中线，世界坐标 */
export function bridgePath(id = 'zigzag-bridge'): THREE.Vector3[] {
  const p = BUILDING_SPOTS[id]?.path as number[][] | undefined
  return p ? p.map((v) => new THREE.Vector3(v[0], v[1], v[2])) : []
}

/** 小舟造好时（泊在野渡）的样子：船心（吃水线上）、朝向、那根撑篙的两头（下端、上端）、篙长 */
export interface BoatSpot {
  pos: THREE.Vector3
  yaw: number
  poleA: THREE.Vector3
  poleB: THREE.Vector3
  poleLen: number
}
let boatSpotV: BoatSpot | null = null
export function boatSpot(): BoatSpot | null {
  return boatSpotV
}

/**
 * 小舟的两个变换（game/boat.ts 每帧写）：造好时的世界坐标 → 此刻的世界坐标。
 * uBoatMat 管船身（舷、篷、底板）；uPoleMat 管那根篙——搁在船上时等于 uBoatMat，拿在手里时另算。
 */
export const BOAT_U = {
  uBoatMat: { value: new THREE.Matrix4() },
  uPoleMat: { value: new THREE.Matrix4() },
}
const v3 = (p: THREE.Vector3) => [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)]

/**
 * 把一片屋面的碰撞体封成实心：沿屋面的外沿（一圈点，按顺序）往下立一圈“裙边”到 yBot，底下再封一块平面。
 * 不封的话，人从檐口滑下去会被檐口的一条边卡在半空（屋面只有一层面）。
 */
function closeRoof(col: Builder, loop: THREE.Vector3[], yBot: number): void {
  const n = loop.length
  const c = new THREE.Vector3()
  for (const p of loop) c.add(p)
  c.multiplyScalar(1 / n).setY(yBot)
  const base = col.count
  for (const p of loop) {
    col.vertex(p, UP, 0, 0, [0, 0, 0])
    col.vertex(new THREE.Vector3(p.x, yBot, p.z), UP, 0, 0, [0, 0, 0])
  }
  const ci = col.vertex(c, UP, 0, 0, [0, 0, 0])
  for (let i = 0; i < n; i++) {
    const a = base + i * 2
    const e = base + ((i + 1) % n) * 2
    col.quad(a, e, e + 1, a + 1)
    col.tri(a + 1, e + 1, ci)
  }
}

/** 按顶点上已经给好的法线定四边形的绕向（面朝法线那边） */
function quadFacing(b: Builder, a: number, c1: number, c2: number, c3: number): void {
  const p = (i: number) => new THREE.Vector3(b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2])
  const fn = p(c1).sub(p(a)).cross(p(c2).sub(p(a)))
  const n = new THREE.Vector3(b.nor[a * 3], b.nor[a * 3 + 1], b.nor[a * 3 + 2])
  if (fn.dot(n) >= 0) b.quad(a, c1, c2, c3)
  else b.quad(a, c3, c2, c1)
}

/** 碰撞体的四边形：定绕向，让正面朝 out 那一边（单面碰撞体用） */
function quadOut(col: Builder, a: number, c1: number, c2: number, c3: number, out: THREE.Vector3): void {
  const p = (i: number) => new THREE.Vector3(col.pos[i * 3], col.pos[i * 3 + 1], col.pos[i * 3 + 2])
  const fn = p(c1).sub(p(a)).cross(p(c2).sub(p(a)))
  if (fn.dot(out) >= 0) col.quad(a, c1, c2, c3)
  else col.quad(a, c3, c2, c1)
}

/** 一圈地面的最低、最高 */
function groundRange(ground: Ground, cx: number, cz: number, r: number): [number, number] {
  let mn = Infinity
  let mx = -Infinity
  for (let a = 0; a < 16; a++) {
    for (const f of [0.35, 0.7, 1]) {
      const h = ground(cx + Math.cos((a / 16) * Math.PI * 2) * r * f, cz + Math.sin((a / 16) * Math.PI * 2) * r * f)
      mn = Math.min(mn, h)
      mx = Math.max(mx, h)
    }
  }
  mn = Math.min(mn, ground(cx, cz))
  mx = Math.max(mx, ground(cx, cz))
  return [mn, mx]
}

// ───────────────────────────── 屋顶 ─────────────────────────────

interface RoofOpts {
  /** 多边形的边数（4 方亭、6 六角亭） */
  sides: number
  /** 檐口的外接圆半径 */
  R: number
  /** 第一条边的方位角 */
  rot: number
  yEave: number
  yApex: number
  /** 翼角起翘的高度 */
  lift: number
  thick: number
  /** 檐口釉线：0 石青、0.5 石绿 */
  glaze: number
  /**
   * 屋面站不住，顺坡滑下檐口：碰撞体做成一道道顺着落水方向的瓦垄（沟两壁陡过能站的坡），
   * 落在屋面上就顺着沟滑出檐口掉下去，而不是在平缓的檐口一带站住（湖心亭：滑翔落在亭顶上时）。
   */
  slide?: boolean
}

/** 站不住的屋面：每一面檐口上几道瓦垄；瓦垄两壁的坡（沟深 / 半个垄距） */
const SLIDE_RIDGES = 8
const SLIDE_RIDGE_SLOPE = 1.45

/**
 * 攒尖顶：从宝顶往檐口是一道内凹的弧（上陡下缓），四角（六角）起翘并略伸出去。
 * 瓦垄顺着每一面的落水方向（uv.x = 沿檐口方向的米数，uv.y = 从檐口往上的米数）。
 * 返回屋面上的点（给碰撞体用的粗网格）。
 */
function pyramidRoof(b: Builder, col: Builder, c: THREE.Vector3, o: RoofOpts): void {
  const NU = 10
  const NS = 10
  const H = o.yApex - o.yEave
  const corner = (k: number) => {
    const a = o.rot + (k / o.sides) * Math.PI * 2
    return new THREE.Vector3(Math.cos(a) * o.R, 0, Math.sin(a) * o.R)
  }
  // flat：不要翼角的起翘（站不住的屋面的碰撞体用：翘起的角尖会在檐口围出一个能站的小窝）
  const pointAt = (k: number, u: number, s: number, under: boolean, flat = false): THREE.Vector3 => {
    const A = corner(k)
    const B = corner(k + 1)
    const E = A.clone().lerp(B, u)
    const cw = flat ? 0 : Math.pow(Math.abs(2 * u - 1), 5)
    // 角上：往外伸、往上翘（越靠檐口越明显）
    const out = 1 + 0.1 * Math.pow(s, 3) * cw
    const y = o.yEave + H * Math.pow(1 - s, 2.1) + o.lift * Math.pow(s, 3.2) * cw
    const p = new THREE.Vector3(E.x * s * out, y - (under ? o.thick * (0.6 + 0.4 * s) : 0), E.z * s * out)
    return p.add(c)
  }
  for (const under of [false, true]) {
    for (let k = 0; k < o.sides; k++) {
      const A = corner(k)
      const B = corner(k + 1)
      const edge = B.clone().sub(A)
      const elen = edge.length()
      edge.normalize()
      const base = b.count
      const cbase = col.count
      const slant = Math.hypot(o.R * Math.cos(Math.PI / o.sides), H)
      for (let i = 0; i <= NS; i++) {
        const s = Math.max(i / NS, 0.002)
        for (let j = 0; j <= NU; j++) {
          const u = j / NU
          const p = pointAt(k, u, s, under)
          const ux = (u - 0.5) * elen * s
          b.vertex(p, UP, ux, (1 - s) * slant, [(under ? B_UNDER : B_TILE) / 10, s, o.glaze])
          if (!under && !o.slide && i % 2 === 0 && j % 2 === 0) col.vertex(p, UP, 0, 0, [0, 0, 0])
        }
      }
      const row = NU + 1
      for (let i = 0; i < NS; i++) {
        for (let j = 0; j < NU; j++) {
          const a = base + i * row + j
          if (under) b.quad(a, a + row, a + row + 1, a + 1)
          else b.quad(a, a + 1, a + row + 1, a + row)
        }
      }
      b.smoothNormals(base)
      if (!under && o.slide) {
        // 瓦垄：沿檐口方向一峰一沟交替（峰在屋面上，沟往下压一点），沟深与垄距一起随离宝顶的远近放大，
        // 两壁的坡度处处一样（≈55°，法线 y≈0.57：比能站的 0.69 陡，比“崖”的 0.42 缓）——人站不住、顺着沟往外滑
        const NC = 2 * SLIDE_RIDGES
        const NR = 8
        for (let i = 0; i <= NR; i++) {
          const s = Math.max(i / NR, 0.002)
          const depth = (SLIDE_RIDGE_SLOPE * elen * s) / NC
          for (let j = 0; j <= NC; j++) {
            const p = pointAt(k, j / NC, s, false, true)
            if (j % 2 === 1) p.y -= depth
            col.vertex(p, UP, 0, 0, [0, 0, 0])
          }
        }
        for (let i = 0; i < NR; i++) {
          for (let j = 0; j < NC; j++) {
            const a = cbase + i * (NC + 1) + j
            col.quad(a, a + 1, a + NC + 2, a + NC + 1)
          }
        }
      } else if (!under) {
        const crow = NU / 2 + 1
        for (let i = 0; i < NS / 2; i++) {
          for (let j = 0; j < NU / 2; j++) {
            const a = cbase + i * crow + j
            col.quad(a, a + 1, a + crow + 1, a + crow)
          }
        }
      }
    }
  }
  // 檐口的封檐板：上下两层之间的一条窄带
  for (let k = 0; k < o.sides; k++) {
    const base = b.count
    for (let j = 0; j <= NU; j++) {
      const u = j / NU
      const t = pointAt(k, u, 1, false)
      const d = pointAt(k, u, 1, true)
      const n = t.clone().sub(c).setY(0).normalize()
      b.vertex(t, n, u, 1, [B_UNDER / 10, 1, o.glaze])
      b.vertex(d, n, u, 0, [B_UNDER / 10, 1, o.glaze])
    }
    for (let j = 0; j < NU; j++) b.quad(base + j * 2, base + j * 2 + 2, base + j * 2 + 3, base + j * 2 + 1)
  }
  // 碰撞体封底：檐口一圈往下 0.3 米
  {
    const loop: THREE.Vector3[] = []
    const nl = o.slide ? 2 * SLIDE_RIDGES : NU
    for (let k = 0; k < o.sides; k++) for (let j = 0; j < nl; j += o.slide ? 1 : 2) {
      const p = pointAt(k, j / nl, 1, false, o.slide)
      if (o.slide && j % 2 === 1) p.y -= (SLIDE_RIDGE_SLOPE * corner(k).distanceTo(corner(k + 1))) / nl
      loop.push(p)
    }
    closeRoof(col, loop, c.y + o.yEave - 0.3)
  }
  // 垂脊：沿着每个角从宝顶到翘起的角尖，略高出屋面
  for (let k = 0; k < o.sides; k++) {
    const pts: THREE.Vector3[] = []
    const rad: number[] = []
    for (let i = 1; i <= 12; i++) {
      const s = 0.06 + (i / 12) * 0.98
      const p = pointAt(k, 0, Math.min(s, 1), false)
      if (s > 1) p.add(p.clone().sub(c).setY(0).normalize().multiplyScalar(0.12)).add(new THREE.Vector3(0, 0.1, 0))
      pts.push(p.add(new THREE.Vector3(0, 0.07, 0)))
      rad.push(0.075 * (1 - 0.3 * (i / 12)))
    }
    tube(b, pts, rad, B_RIDGE, { sides: 6, capEnd: true, vPerMeter: 1 })
  }
  // 宝顶：一个葫芦
  lathe(
    b,
    [
      [0.0, 0],
      [0.2, 0.02],
      [0.22, 0.12],
      [0.14, 0.24],
      [0.1, 0.3],
      [0.16, 0.42],
      [0.12, 0.56],
      [0.04, 0.66],
      [0.0, 0.7],
    ],
    10,
    new THREE.Matrix4().makeTranslation(c.x, c.y + o.yApex - 0.08, c.z),
    B_RIDGE,
  )
}

// ───────────────────────────── 亭 ─────────────────────────────

interface PavilionOpts {
  sides: number
  /** 柱子所在的外接圆半径 */
  postR: number
  postH: number
  /** 台基外接圆半径 */
  baseR: number
  /** 檐口外接圆半径 */
  eaveR: number
  roofH: number
  glaze: number
  /** 哪几条边是开口（不设栏杆），按边序号 */
  open: number[]
  /** 屋面站不住（见 RoofOpts.slide） */
  slideRoof?: boolean
}

/** 台基四周一圈一圈往下的条石（踏跺）：每级高不过这么多（迈得上去，不用爬），每级宽 */
const TIER_RISE = 0.3
const TIER_RUN = 0.38

function pavilion(b: Builder, col: Builder, lm: Landmark, ground: Ground, o: PavilionOpts): void {
  const yaw = lm.yaw ?? 0
  const c = lm.pos.clone()
  const [gmin, gmax] = groundRange(ground, c.x, c.z, o.baseR)
  // 台基面：比最高的地面高一点；往下埋到最低的地面以下
  const top = gmax + 0.32
  const bottom = gmin - 0.8
  c.y = top
  const rot = -yaw + Math.PI / 2 - Math.PI / o.sides // 让第 0 条边正对 yaw 方向
  const cornerAt = (k: number, R: number) => {
    const a = rot + (k / o.sides) * Math.PI * 2
    return new THREE.Vector3(c.x + Math.cos(a) * R, 0, c.z + Math.sin(a) * R)
  }
  // ── 台基：一圈条石，侧面略收 ──
  {
    const base = b.count
    const ring = (R: number, y: number, uvY: number) => {
      for (let k = 0; k <= o.sides; k++) {
        const p = cornerAt(k, R)
        p.y = y
        const n = p.clone().sub(c).setY(0).normalize()
        b.vertex(p, n, k * 2 * R * Math.sin(Math.PI / o.sides), uvY, [B_STONE / 10, 0, 0])
      }
    }
    ring(o.baseR + 0.08, bottom, 0)
    ring(o.baseR, top, top - bottom)
    for (let k = 0; k < o.sides; k++) b.quad(base + k, base + o.sides + 1 + k, base + o.sides + 2 + k, base + k + 1)
    // 台面
    const fc = b.vertex(new THREE.Vector3(c.x, top, c.z), UP, 0, 0, [B_STONE / 10, 1, 0])
    const f0 = b.count
    for (let k = 0; k <= o.sides; k++) {
      const p = cornerAt(k, o.baseR)
      p.y = top
      b.vertex(p, UP, p.x - c.x, p.z - c.z, [B_STONE / 10, 1, 0])
    }
    for (let k = 0; k < o.sides; k++) b.tri(fc, f0 + k + 1, f0 + k)
    // 碰撞体：一个实心的棱柱
    const cb = col.count
    for (let k = 0; k <= o.sides; k++) {
      const p = cornerAt(k, o.baseR)
      col.vertex(new THREE.Vector3(p.x, bottom, p.z), UP, 0, 0, [0, 0, 0])
      col.vertex(new THREE.Vector3(p.x, top, p.z), UP, 0, 0, [0, 0, 0])
    }
    const cc = col.vertex(new THREE.Vector3(c.x, top, c.z), UP, 0, 0, [0, 0, 0])
    for (let k = 0; k < o.sides; k++) {
      col.quad(cb + k * 2, cb + k * 2 + 2, cb + k * 2 + 3, cb + k * 2 + 1)
      col.tri(cc, cb + k * 2 + 3, cb + k * 2 + 1)
    }
  }
  // ── 台基外一圈踏跺：台面比四周的地高出一步迈不上去时，四面都加几级（不只开口那两面），
  // 从哪一面走过来都是迈上去，而不是撞上一堵矮墙开始攀爬 ──
  let tiers = 0
  {
    const R = o.baseR + TIER_RUN * 1.5
    let lo = Infinity
    for (let a = 0; a < 24; a++) lo = Math.min(lo, ground(c.x + Math.cos((a / 24) * Math.PI * 2) * R, c.z + Math.sin((a / 24) * Math.PI * 2) * R))
    const rise = top - lo
    tiers = rise > 0.4 ? Math.min(4, Math.ceil(rise / TIER_RISE) - 1) : 0
    const h = rise / (tiers + 1)
    const apo = Math.cos(Math.PI / o.sides)
    for (let i = 1; i <= tiers; i++) {
      const yT = top - i * h
      const r0 = o.baseR + ((i - 1) * TIER_RUN) / apo
      const r1 = o.baseR + (i * TIER_RUN) / apo
      for (const bb of [b, col]) {
        const base = bb.count
        for (let k = 0; k <= o.sides; k++) {
          const p0 = cornerAt(k, r0)
          const p1 = cornerAt(k, r1)
          const n = p1.clone().sub(c).setY(0).normalize()
          const vis = bb === b
          // 顶面（内圈、外圈）与外侧面（外圈的上沿、埋到地下的下沿）
          bb.vertex(p0.clone().setY(yT), UP, p0.x - c.x, p0.z - c.z, [vis ? B_STONE / 10 : 0, vis ? 1 : 0, 0])
          bb.vertex(p1.clone().setY(yT), UP, p1.x - c.x, p1.z - c.z, [vis ? B_STONE / 10 : 0, vis ? 1 : 0, 0])
          bb.vertex(p1.clone().setY(yT), n, k * 2 * r1 * Math.sin(Math.PI / o.sides), 0, [vis ? B_STONE / 10 : 0, 0, 0])
          bb.vertex(p1.clone().add(n.clone().multiplyScalar(0.06)).setY(bottom), n, k * 2 * r1 * Math.sin(Math.PI / o.sides), yT - bottom, [vis ? B_STONE / 10 : 0, 0, 0])
        }
        for (let k = 0; k < o.sides; k++) {
          const a = base + k * 4
          const e = base + (k + 1) * 4
          bb.quad(a, e, e + 1, a + 1)
          bb.quad(a + 2, e + 2, e + 3, a + 3)
        }
      }
    }
  }
  // ── 台阶：开口的边外面两级（四周已经有了一圈踏跺就不用了） ──
  for (const k of tiers > 0 ? [] : o.open) {
    const A = cornerAt(k, o.baseR)
    const B = cornerAt(k + 1, o.baseR)
    const mid = A.clone().add(B).multiplyScalar(0.5)
    const out = mid.clone().sub(c).setY(0).normalize()
    const along = B.clone().sub(A).normalize()
    const w = Math.min(A.distanceTo(B) * 0.55, 1.8)
    const outside = ground(mid.x + out.x * 1.2, mid.z + out.z * 1.2)
    const rise = top - outside
    const n = Math.max(1, Math.min(4, Math.ceil(rise / 0.2)))
    const yawS = Math.atan2(along.x, along.z)
    for (let i = 0; i < n; i++) {
      const h = top - ((i + 1) * rise) / (n + 0.5)
      const d = 0.2 + i * 0.32
      const p = mid.clone().addScaledVector(out, d + 0.16)
      const hgt = h - (outside - 0.4)
      const cy = outside - 0.4 + hgt / 2
      box(b, new THREE.Vector3(p.x, cy, p.z), new THREE.Vector3(0.32, hgt, w), B_STONE, yawS)
      box(col, new THREE.Vector3(p.x, cy, p.z), new THREE.Vector3(0.32, hgt, w), 0, yawS)
    }
  }
  // ── 柱 ──
  const posts: THREE.Vector3[] = []
  for (let k = 0; k < o.sides; k++) {
    const p = cornerAt(k, o.postR)
    p.y = top
    posts.push(p)
    const pts = [p.clone(), p.clone().add(new THREE.Vector3(0, o.postH, 0))]
    tube(b, [pts[0], pts[0].clone().lerp(pts[1], 0.5), pts[1]], [0.13, 0.12, 0.115], B_POST, { sides: 8, vPerMeter: 1 })
    // 柱础
    lathe(b, [[0, 0], [0.22, 0], [0.22, 0.08], [0.16, 0.16], [0, 0.16]], 8, new THREE.Matrix4().makeTranslation(p.x, top - 0.02, p.z), B_STONE)
    // 碰撞体：八棱的柱（不是方盒）：人贴着柱子走会顺着滑过去，不会顶住、开始爬柱子
    // （只到额枋底下：柱头不能从屋面碰撞体的瓦沟里冒出来，那会是一小块能站的平台）
    prismCol(col, p, 0.15, o.postH - 0.4, 8)
  }
  // ── 额枋：柱头之间的横木，两道 ──
  for (let k = 0; k < o.sides; k++) {
    const A = posts[k]
    const B = posts[(k + 1) % o.sides]
    beam(b, A.clone().add(new THREE.Vector3(0, o.postH - 0.12, 0)), B.clone().add(new THREE.Vector3(0, o.postH - 0.12, 0)), 0.14, 0.22, B_TIMBER)
    beam(b, A.clone().add(new THREE.Vector3(0, o.postH - 0.42, 0)), B.clone().add(new THREE.Vector3(0, o.postH - 0.42, 0)), 0.1, 0.12, B_TIMBER)
    // 挂落：额枋下一道浅浅的花格（一块暗板，着色器里画格子）
    const a2 = A.clone().lerp(B, 0.12).add(new THREE.Vector3(0, o.postH - 0.27, 0))
    const b2 = A.clone().lerp(B, 0.88).add(new THREE.Vector3(0, o.postH - 0.27, 0))
    beam(b, a2, b2, 0.04, 0.18, B_DARK, [0.5, 0])
  }
  // ── 栏杆（坐凳栏）：不是开口的边，一道坐板 + 下面的栏板 ──
  const benches: number[][] = []
  for (let k = 0; k < o.sides; k++) {
    if (o.open.includes(k)) continue
    const A = posts[k]
    const B = posts[(k + 1) % o.sides]
    const inA = A.clone().lerp(B, 0.04)
    const inB = A.clone().lerp(B, 0.96)
    beam(b, inA.clone().add(new THREE.Vector3(0, 0.46, 0)), inB.clone().add(new THREE.Vector3(0, 0.46, 0)), 0.34, 0.06, B_PLANK)
    beam(b, inA.clone().add(new THREE.Vector3(0, 0.22, 0)), inB.clone().add(new THREE.Vector3(0, 0.22, 0)), 0.06, 0.4, B_TIMBER, [0.6, 0])
    const mid = inA.clone().lerp(inB, 0.5)
    const len = inA.distanceTo(inB)
    const yawB = Math.atan2(inB.x - inA.x, inB.z - inA.z)
    // 碰撞体比坐板略低（0.4 米，一步迈得上去）：从亭外走进来是跨过坐凳，不是攀上一堵墙
    box(col, mid.clone().add(new THREE.Vector3(0, BENCH_COL / 2, 0)), new THREE.Vector3(0.36, BENCH_COL, len), 0, yawB)
    // 坐处：坐板正中，面朝亭外（看水）
    const out = mid.clone().sub(c).setY(0).normalize()
    benches.push([...v3(mid.clone().setY(top + 0.49)), +Math.atan2(-out.x, -out.z).toFixed(3)])
  }
  // ── 屋顶 ──
  const roofC = new THREE.Vector3(c.x, top, c.z)
  pyramidRoof(b, col, roofC, {
    sides: o.sides,
    R: o.eaveR,
    rot,
    yEave: o.postH + 0.05,
    yApex: o.postH + 0.05 + o.roofH,
    lift: 0.55,
    thick: 0.22,
    glaze: o.glaze,
    slide: o.slideRoof,
  })
  // 关键点：台面中心；屋面上一点（第 1 条边的中点往里 40%）；每个开口外 2.5 米
  const k1 = (a: number) => new THREE.Vector3(Math.cos(rot + (a / o.sides) * Math.PI * 2), 0, Math.sin(rot + (a / o.sides) * Math.PI * 2))
  const edgeMid = k1(1).add(k1(2)).multiplyScalar(0.5 * o.eaveR)
  const sr = 0.6
  const roof = new THREE.Vector3(c.x + edgeMid.x * sr, top + o.postH + 0.05 + o.roofH * Math.pow(1 - sr, 2.1), c.z + edgeMid.z * sr)
  BUILDING_SPOTS[lm.id] = {
    floor: v3(new THREE.Vector3(c.x, top, c.z)),
    roof: v3(roof),
    apex: v3(new THREE.Vector3(c.x, top + o.postH + 0.05 + o.roofH, c.z)),
    // 屋面是瓦垄、站不住（湖心亭）
    slideRoof: [o.slideRoof ? 1 : 0],
    exits: o.open.map((k) => {
      const m = k1(k).add(k1(k + 1)).normalize()
      const p = new THREE.Vector3(c.x + m.x * (o.baseR + 2.5), 0, c.z + m.z * (o.baseR + 2.5))
      p.y = ground(p.x, p.z)
      return v3(p)
    }),
    benches,
  }
}

/** 坐凳碰撞体的高（坐板面在 0.49） */
const BENCH_COL = 0.4

/** 一根竖的多棱柱碰撞体（底面中心 p，半径 r，高 h） */
function prismCol(col: Builder, p: THREE.Vector3, r: number, h: number, sides: number): void {
  const base = col.count
  for (let k = 0; k <= sides; k++) {
    const a = (k / sides) * Math.PI * 2
    const x = p.x + Math.cos(a) * r
    const z = p.z + Math.sin(a) * r
    col.vertex(new THREE.Vector3(x, p.y, z), UP, 0, 0, [0, 0, 0])
    col.vertex(new THREE.Vector3(x, p.y + h, z), UP, 0, 0, [0, 0, 0])
  }
  const top = col.vertex(p.clone().add(new THREE.Vector3(0, h, 0)), UP, 0, 0, [0, 0, 0])
  for (let k = 0; k < sides; k++) {
    const a = base + k * 2
    col.quad(a, a + 2, a + 3, a + 1)
    col.tri(top, a + 3, a + 1)
  }
}

// ───────────────────────────── 茅屋 ─────────────────────────────

interface HutOpts {
  w: number
  d: number
  wallH: number
  roofH: number
  /** 前后檐出挑 */
  overhang: number
  fence: boolean
  rack: 'net' | 'cloth' | null
  raised: number
  /** 前廊：前檐再挑出这么多，两根廊柱、一片木台 */
  porch: number
}

/**
 * 茅屋：悬山顶（两坡，屋脊顺着面宽），草顶厚而软，檐口一道圆滚滚的草边；
 * 泥墙、四角木柱、墙头一圈枋；门开在前脸偏一侧，另一侧一扇直棂窗。
 * 本地坐标：x 沿面宽（屋脊方向），z 朝前（yaw 的方向）。
 */
function hut(b: Builder, col: Builder, lm: Landmark, ground: Ground, o: HutOpts, seed: number): void {
  const rng = mulberry32(seed)
  const yaw = lm.yaw ?? 0
  const f = dirOf(yaw)
  const r = rightOf(yaw)
  const c = lm.pos.clone()
  const [gmin, gmax] = groundRange(ground, c.x, c.z, Math.max(o.w, o.d) * 0.6)
  const floor = gmax + 0.12 + o.raised
  const bottom = gmin - 0.6
  const P = (x: number, y: number, z: number) => c.clone().addScaledVector(r, x).addScaledVector(f, z).setY(y)
  const y0 = floor + o.wallH
  // ── 屋身：泥墙（一个盒子），墙脚一圈石，四角木柱，墙头一圈枋 ──
  const bodyC = P(0, (y0 + bottom) / 2, 0)
  box(b, bodyC, new THREE.Vector3(o.w, y0 - bottom, o.d), B_WALL, yaw)
  box(col, bodyC, new THREE.Vector3(o.w, y0 - bottom, o.d), 0, yaw)
  box(b, P(0, (floor + bottom) / 2 + 0.04, 0), new THREE.Vector3(o.w + 0.14, floor - bottom + 0.08, o.d + 0.14), B_STONE, yaw)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = P((sx * o.w) / 2, floor, (sz * o.d) / 2)
      tube(b, [p, p.clone().add(new THREE.Vector3(0, o.wallH - 0.12, 0))], [0.1, 0.09], B_POST, { sides: 6 })
    }
  }
  const ring = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]
  for (let i = 0; i < 4; i++) {
    const [ax, az] = ring[i]
    const [bx, bz] = ring[(i + 1) % 4]
    const A = P((ax * (o.w + 0.12)) / 2, y0 - 0.26, (az * (o.d + 0.12)) / 2)
    const B = P((bx * (o.w + 0.12)) / 2, y0 - 0.26, (bz * (o.d + 0.12)) / 2)
    beam(b, A, B, 0.12, 0.16, B_TIMBER)
  }
  // 门：前脸偏右，一个深的门洞 + 门框 + 一扇半开的门板
  const doorX = o.w * 0.2
  const fz = o.d / 2
  box(b, P(doorX, floor + 0.88, fz + 0.005), new THREE.Vector3(0.86, 1.76, 0.03), B_DARK, yaw)
  for (const sx of [-1, 1]) box(b, P(doorX + sx * 0.47, floor + 0.9, fz + 0.03), new THREE.Vector3(0.09, 1.84, 0.08), B_TIMBER, yaw)
  box(b, P(doorX, floor + 1.8, fz + 0.03), new THREE.Vector3(1.08, 0.09, 0.09), B_TIMBER, yaw)
  {
    // 门板：绕左边的门轴转开 ~70°
    const hinge = P(doorX - 0.43, floor + 0.86, fz + 0.02)
    const open = 1.2
    const dir = r.clone().multiplyScalar(Math.cos(open)).addScaledVector(f, Math.sin(open))
    const mid = hinge.clone().addScaledVector(dir, 0.21)
    box(b, mid, new THREE.Vector3(0.42, 1.68, 0.05), B_PLANK, yaw - open)
  }
  // 窗：前脸左边一扇直棂窗
  box(b, P(-o.w * 0.22, floor + 1.3, fz + 0.005), new THREE.Vector3(0.78, 0.6, 0.03), B_DARK, yaw, [1, 0])
  box(b, P(-o.w * 0.22, floor + 1.3, fz + 0.03), new THREE.Vector3(0.9, 0.07, 0.07), B_TIMBER, yaw)
  box(b, P(-o.w * 0.22, floor + 0.98, fz + 0.03), new THREE.Vector3(0.9, 0.07, 0.07), B_TIMBER, yaw)
  // 门前的石阶
  const doorOut = P(doorX, 0, fz + 0.7 + o.porch)
  const outside = ground(doorOut.x, doorOut.z)
  const deck = floor
  if (o.porch > 0) {
    // 前廊：一片木台
    const pc = P(0, (deck + bottom) / 2, fz + o.porch / 2)
    box(b, pc.clone().setY(deck - 0.08), new THREE.Vector3(o.w + 0.2, 0.16, o.porch + 0.05), B_PLANK, yaw)
    box(b, pc.clone().setY((deck - 0.16 + bottom) / 2), new THREE.Vector3(o.w - 0.1, deck - 0.16 - bottom, o.porch - 0.15), B_STONE, yaw)
    box(col, pc, new THREE.Vector3(o.w + 0.2, deck - bottom, o.porch + 0.05), 0, yaw)
  }
  const step = deck - outside
  if (step > 0.12) {
    const n = Math.ceil(step / 0.2)
    for (let i = 0; i < n; i++) {
      const h = deck - ((i + 1) * step) / (n + 0.3)
      const zz = fz + o.porch + 0.18 + i * 0.32
      const lo = outside - 0.3
      box(b, P(doorX, (h + lo) / 2, zz), new THREE.Vector3(1.05, h - lo, 0.34), B_STONE, yaw)
      box(col, P(doorX, (h + lo) / 2, zz), new THREE.Vector3(1.05, h - lo, 0.34), 0, yaw)
    }
  }
  // ── 草顶：悬山，两坡略内凹（上陡下缓），屋脊两头微微翘 ──
  const ex = o.w / 2 + 0.55
  const ezB = o.d / 2 + o.overhang
  const ezF = o.d / 2 + o.overhang + o.porch
  const yR = y0 + o.roofH
  const slope = o.roofH / (o.d / 2)
  const thick = 0.34
  const NU = 10
  const NS = 8
  const ridgeY = (u: number) => yR + 0.14 * Math.pow(Math.abs(2 * u - 1), 3)
  /** 坡面上的点：side = +1 前坡 / -1 后坡；u 沿屋脊 0..1；s 从檐口 0 到屋脊 1 */
  const roofPt = (side: number, u: number, s: number, under: boolean) => {
    const ez = side > 0 ? ezF : ezB
    const yE = y0 - Math.min((ez - o.d / 2) * slope * 0.5, 0.5)
    const z = side * ez * (1 - s)
    const x = (u - 0.5) * 2 * ex * (1 + 0.03 * (1 - s))
    let y = yE + (ridgeY(u) - yE) * Math.pow(s, 1.12)
    // 檐口两头也略翘、草边略垂
    y += 0.08 * Math.pow(Math.abs(2 * u - 1), 3) * (1 - s)
    y += (rng() - 0.5) * 0.03
    if (under) y -= thick * (1 - 0.5 * s)
    return P(x, y, z)
  }
  for (const side of [1, -1]) {
    for (const under of [false, true]) {
      const base = b.count
      const slen = Math.hypot(side > 0 ? ezF : ezB, o.roofH)
      for (let i = 0; i <= NS; i++) {
        const s = i / NS
        for (let j = 0; j <= NU; j++) {
          const u = j / NU
          b.vertex(roofPt(side, u, s, under), UP, (u - 0.5) * 2 * ex, (1 - s) * slen, [(under ? B_UNDER : B_THATCH) / 10, s, 0])
        }
      }
      const row = NU + 1
      for (let i = 0; i < NS; i++) {
        for (let j = 0; j < NU; j++) {
          const a = base + i * row + j
          const flip = (side > 0) === under
          if (flip) b.quad(a, a + 1, a + row + 1, a + row)
          else b.quad(a, a + row, a + row + 1, a + 1)
        }
      }
      b.smoothNormals(base)
      if (!under) {
        // 碰撞体：坡面（粗一些）
        const cb = col.count
        for (let i = 0; i <= NS; i += 2) {
          for (let j = 0; j <= NU; j += 2) {
            const k = base + i * row + j
            col.vertex(new THREE.Vector3(b.pos[k * 3], b.pos[k * 3 + 1], b.pos[k * 3 + 2]), UP, 0, 0, [0, 0, 0])
          }
        }
        const crow = NU / 2 + 1
        for (let i = 0; i < NS / 2; i++) {
          for (let j = 0; j < NU / 2; j++) {
            const a = cb + i * crow + j
            if (side > 0) col.quad(a, a + crow, a + crow + 1, a + 1)
            else col.quad(a, a + 1, a + crow + 1, a + crow)
          }
        }
      }
    }
    // 草顶的厚边：檐口（u 方向）与两头的博风（s 方向）
    const edge = (pts: [number, number][]) => {
      const base = b.count
      let acc = 0
      for (let k = 0; k < pts.length; k++) {
        const [u, s] = pts[k]
        const t = roofPt(side, u, s, false)
        const d = roofPt(side, u, s, true)
        if (k) acc += t.distanceTo(roofPt(side, pts[k - 1][0], pts[k - 1][1], false))
        const n = d.clone().sub(c).setY(0).normalize()
        b.vertex(t, n, acc, 0.35, [B_THATCH / 10, s, 0.8])
        b.vertex(d, n, acc, 0, [B_THATCH / 10, s, 0.8])
      }
      for (let k = 0; k < pts.length - 1; k++) quadFacing(b, base + k * 2, base + k * 2 + 1, base + k * 2 + 3, base + k * 2 + 2)
    }
    edge(Array.from({ length: NU + 1 }, (_, j) => [j / NU, 0] as [number, number]))
    edge(Array.from({ length: NS + 1 }, (_, i) => [0, i / NS] as [number, number]))
    edge(Array.from({ length: NS + 1 }, (_, i) => [1, 1 - i / NS] as [number, number]))
    // 檐口一道圆滚滚的草边
    const eave: THREE.Vector3[] = []
    for (let j = 0; j <= NU; j++) {
      const t = roofPt(side, j / NU, 0.0, false)
      const d = roofPt(side, j / NU, 0.0, true)
      eave.push(t.lerp(d, 0.5).addScaledVector(f, side * 0.04))
    }
    tube(b, eave, eave.map((_, j) => 0.19 - 0.04 * Math.abs(j / NU - 0.5)), B_THATCH, { sides: 6, capEnd: true, capStart: true, vPerMeter: 1, g0: 0, g1: 0, b: 0.8 })
  }
  // 碰撞体封底：沿草顶外沿一圈（前檐 → 右山 → 后檐 → 左山），往下到檐口以下 0.25 米
  {
    const loop: THREE.Vector3[] = []
    const NC = 5
    for (let j = 0; j < NC; j++) loop.push(roofPt(1, j / NC, 0, false))
    for (let i = 0; i < NC; i++) loop.push(roofPt(1, 1, i / NC, false))
    for (let i = 0; i < NC; i++) loop.push(roofPt(-1, 1, 1 - i / NC, false))
    for (let j = 0; j < NC; j++) loop.push(roofPt(-1, 1 - j / NC, 0, false))
    for (let i = 0; i < NC; i++) loop.push(roofPt(-1, 0, i / NC, false))
    for (let i = 0; i < NC; i++) loop.push(roofPt(1, 0, 1 - i / NC, false))
    const yBot = Math.min(...loop.map((p) => p.y)) - 0.25
    closeRoof(col, loop, yBot)
  }
  // 屋脊：一道压脊的草束，两头扎住
  {
    const pts: THREE.Vector3[] = []
    for (let j = 0; j <= 8; j++) pts.push(P((j / 8 - 0.5) * 2 * (ex + 0.12), ridgeY(j / 8) + 0.06, 0))
    tube(b, pts, pts.map((_, j) => 0.22 - 0.05 * Math.pow(Math.abs(j / 8 - 0.5) * 2, 2)), B_THATCH, { sides: 7, capEnd: true, capStart: true, b: 0.8 })
    for (const u of [0.12, 0.88]) {
      const p = P((u - 0.5) * 2 * (ex + 0.12), ridgeY(u) + 0.06, 0)
      tube(b, [p.clone().addScaledVector(f, -0.26), p.clone().add(new THREE.Vector3(0, 0.08, 0)), p.clone().addScaledVector(f, 0.26)], [0.06, 0.07, 0.06], B_TIMBER, { sides: 5 })
    }
  }
  // 前廊的两根廊柱、一道檐枋：顶到草顶的底下
  if (o.porch > 0) {
    const zl = fz + o.porch - 0.12
    const sLine = 1 - zl / ezF
    const beamY = roofPt(1, 0.5, sLine, true).y - 0.1
    for (const sx of [-1, 1]) {
      const p = P((sx * o.w) / 2, deck, zl)
      tube(b, [p, p.clone().setY(beamY)], [0.085, 0.075], B_POST, { sides: 6 })
      box(col, p.clone().setY((deck + beamY) / 2), new THREE.Vector3(0.18, beamY - deck, 0.18), 0, yaw)
    }
    beam(b, P(-o.w / 2 - 0.1, beamY, zl), P(o.w / 2 + 0.1, beamY, zl), 0.11, 0.15, B_TIMBER)
  }
  BUILDING_SPOTS[lm.id] = {
    floor: v3(P(-o.w * 0.15, floor, 0)),
    door: v3(P(doorX, outside, fz + o.porch + 1.6)),
    roof: v3(roofPt(-1, 0.5, 0.55, false)),
  }
  // 山墙：两头的三角泥墙（屋顶下面），也进碰撞体，人钻不进屋顶里
  for (const sx of [-1, 1]) {
    const x = (sx * o.w) / 2
    const A = P(x, y0, -o.d / 2)
    const B = P(x, y0, o.d / 2)
    const T = P(x, ridgeY(sx > 0 ? 1 : 0) - thick - 0.05, 0)
    const n = r.clone().multiplyScalar(sx)
    const base = b.count
    b.vertex(A, n, -o.d / 2, 0, [B_WALL / 10, 0, 0])
    b.vertex(B, n, o.d / 2, 0, [B_WALL / 10, 0, 0])
    b.vertex(T, n, 0, o.roofH, [B_WALL / 10, 0, 0])
    if (sx > 0) b.tri(base, base + 1, base + 2)
    else b.tri(base, base + 2, base + 1)
    // 山墙上一根中柱
    beam(b, P(x + sx * 0.02, y0, 0), T.clone().addScaledVector(n, 0.02), 0.1, 0.1, B_TIMBER)
    const cb = col.count
    for (const p of [A, B, T]) col.vertex(p, UP, 0, 0, [0, 0, 0])
    for (const p of [A, B, T]) col.vertex(p.clone().addScaledVector(n, -0.2), UP, 0, 0, [0, 0, 0])
    col.tri(cb, cb + 1, cb + 2)
    col.tri(cb + 3, cb + 5, cb + 4)
    col.quad(cb, cb + 3, cb + 4, cb + 1)
    col.quad(cb + 1, cb + 4, cb + 5, cb + 2)
    col.quad(cb + 2, cb + 5, cb + 3, cb)
  }
  // ── 篱笆：屋前半圈（正前方留门），木桩 + 两道横枝 ──
  if (o.fence) {
    const R = Math.max(o.w, o.d) * 0.5 + 2.4
    const posts: (THREE.Vector3 | null)[] = []
    const n = 15
    for (let i = 0; i <= n; i++) {
      const a = -1.45 + (i / n) * 2.9
      if (Math.abs(a - 0.25) < 0.26) {
        posts.push(null)
        continue
      }
      const p = P(Math.sin(a) * R * 1.2, 0, Math.cos(a) * R * 0.8 + o.d * 0.05)
      p.y = ground(p.x, p.z)
      posts.push(p)
    }
    for (let i = 0; i < posts.length; i++) {
      const p = posts[i]
      if (!p) continue
      const h = 0.9 + rng() * 0.22
      tube(b, [p.clone().add(new THREE.Vector3(0, -0.25, 0)), p.clone().add(new THREE.Vector3((rng() - 0.5) * 0.06, h, (rng() - 0.5) * 0.06))], [0.05, 0.04], B_TIMBER, { sides: 5, capEnd: true })
      const q = posts[i + 1]
      if (q) {
        for (const y of [0.32, 0.7]) {
          const sag = -0.04 - rng() * 0.03
          tube(b, [p.clone().add(new THREE.Vector3(0, y, 0)), p.clone().lerp(q, 0.5).add(new THREE.Vector3(0, y + sag, 0)), q.clone().add(new THREE.Vector3(0, y, 0))], [0.025, 0.022, 0.025], B_TIMBER, { sides: 4 })
        }
        const mid = p.clone().lerp(q, 0.5).add(new THREE.Vector3(0, 0.45, 0))
        box(col, mid, new THREE.Vector3(0.12, 0.95, p.distanceTo(q)), 0, Math.atan2(q.x - p.x, q.z - p.z))
      }
    }
  }
  // ── 晾架：两根木叉一根横竿，挂着网或布 ──
  if (o.rack) {
    const a = P(o.w / 2 + 1.7, 0, o.d * 0.15)
    const bb = P(o.w / 2 + 1.7, 0, o.d * 0.15 - 2.6)
    a.y = ground(a.x, a.z)
    bb.y = ground(bb.x, bb.z)
    const top = Math.max(a.y, bb.y) + 1.85
    for (const p of [a, bb]) {
      tube(b, [p.clone().add(new THREE.Vector3(0, -0.2, 0)), new THREE.Vector3(p.x, top + 0.12, p.z)], [0.05, 0.04], B_TIMBER, { sides: 5, capEnd: true })
      box(col, new THREE.Vector3(p.x, (p.y + top) / 2, p.z), new THREE.Vector3(0.12, top - p.y, 0.12), 0)
    }
    tube(b, [new THREE.Vector3(a.x, top, a.z), new THREE.Vector3(bb.x, top, bb.z)], [0.035, 0.035], B_TIMBER, { sides: 5 })
    // 挂着的东西：一片略垂的软片（网：格子；布：淡淡一层石青）
    const n = 12
    const hang = o.rack === 'net' ? 1.4 : 1.05
    for (const side of [1, -1]) {
      const base = b.count
      for (let i = 0; i <= n; i++) {
        const t = i / n
        const x = a.x + (bb.x - a.x) * t
        const z = a.z + (bb.z - a.z) * t
        const sag = Math.sin(t * Math.PI) * 0.1
        for (let j = 0; j <= 1; j++) {
          const len = hang * (0.85 + 0.15 * Math.sin(t * 7 + 1))
          const p = new THREE.Vector3(x, top - 0.03 - sag - j * len, z).addScaledVector(r, j * 0.08 * side)
          b.vertex(p, r.clone().multiplyScalar(side), t * a.distanceTo(bb), j * len, [B_DARK / 10, o.rack === 'net' ? 0.25 : 0.75, 0])
        }
      }
      for (let i = 0; i < n; i++) {
        if (side > 0) b.quad(base + i * 2, base + i * 2 + 2, base + i * 2 + 3, base + i * 2 + 1)
        else b.quad(base + i * 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2)
      }
    }
  }
}

// ───────────────────────────── 桥 ─────────────────────────────

/** 九曲桥：几段折线，桥面两头与岸齐平，中间离水面一点；桥墩插进水里，两侧低栏 */
/**
 * col1：单面的碰撞体（不做双面）。桥的碰撞体全在这里，正面一律朝外：桥面板、栏、两边的“裙”。
 * 双面的薄板（桥面板 0.16 米、栏 0.12 米，都比人的胶囊半径薄）从侧面贴上去时，它反面那一层会把人往里推，
 * 游泳、攀爬的人就被推进了桥底下。
 */
function zigzagBridge(b: Builder, col: Builder, lm: Landmark, ground: Ground, col1: Builder): void {
  const A = lm.pos.clone()
  const B = lm.end!.clone()
  A.y = ground(A.x, A.z)
  B.y = ground(B.x, B.z)
  const main = B.clone().sub(A).setY(0)
  const L = main.length()
  main.normalize()
  const side = new THREE.Vector3(-main.z, 0, main.x)
  const segs = 7
  const pts: THREE.Vector3[] = []
  for (let i = 0; i <= segs; i++) {
    const t = i / segs
    const p = A.clone().lerp(B, t)
    // 折：中间各段左右错开
    if (i > 0 && i < segs) p.addScaledVector(side, (i % 2 ? 1 : -1) * 2.4)
    // 桥面高：两头贴岸，中间离水 0.75 米，坡度平缓
    const mid = 0.75
    const e = Math.min(t, 1 - t) * 2
    p.y = (1 - Math.min(e * 2.2, 1)) * (t < 0.5 ? A.y : B.y) + Math.min(e * 2.2, 1) * mid
    pts.push(p)
  }
  pts[0].y = A.y + 0.02
  pts[segs].y = B.y + 0.02
  // 头尾各往岸上延伸一点（桥面边沿埋进地里，没有台阶）
  pts[0].addScaledVector(main, -0.8)
  pts[segs].addScaledVector(main, 0.8)
  pts[0].y = ground(pts[0].x, pts[0].z) + 0.02
  pts[segs].y = ground(pts[segs].x, pts[segs].z) + 0.02
  BUILDING_SPOTS[lm.id] = { path: pts.map(v3) }
  const W = 0.9 // 半宽
  // 斜接：每个折点的左右边
  const left: THREE.Vector3[] = []
  const right: THREE.Vector3[] = []
  for (let i = 0; i <= segs; i++) {
    const d0 = i > 0 ? pts[i].clone().sub(pts[i - 1]).setY(0).normalize() : pts[1].clone().sub(pts[0]).setY(0).normalize()
    const d1 = i < segs ? pts[i + 1].clone().sub(pts[i]).setY(0).normalize() : d0
    const t = d0.clone().add(d1).normalize()
    const n = new THREE.Vector3(-t.z, 0, t.x)
    const k = 1 / Math.max(n.dot(new THREE.Vector3(-d0.z, 0, d0.x)), 0.5)
    left.push(pts[i].clone().addScaledVector(n, W * k))
    right.push(pts[i].clone().addScaledVector(n, -W * k))
  }
  // 桥面板：上面、侧面、底面
  const T = 0.16
  for (let i = 0; i < segs; i++) {
    const quadTop = [left[i], left[i + 1], right[i + 1], right[i]]
    const base = b.count
    const segLen = pts[i].distanceTo(pts[i + 1])
    const uvs = [
      [0, 0],
      [segLen, 0],
      [segLen, 2 * W],
      [0, 2 * W],
    ]
    quadTop.forEach((p, j) => b.vertex(p, UP, uvs[j][0], uvs[j][1], [B_PLANK / 10, 0, 0]))
    b.quad(base, base + 1, base + 2, base + 3)
    // 侧面（两边）与底
    for (const [p0, p1] of [
      [left[i], left[i + 1]],
      [right[i + 1], right[i]],
    ]) {
      const s0 = b.count
      const n = new THREE.Vector3().crossVectors(p1.clone().sub(p0), UP).normalize()
      b.vertex(p0, n, 0, 0, [B_TIMBER / 10, 0, 0])
      b.vertex(p1, n, segLen, 0, [B_TIMBER / 10, 0, 0])
      b.vertex(p1.clone().add(new THREE.Vector3(0, -T, 0)), n, segLen, T, [B_TIMBER / 10, 0, 0])
      b.vertex(p0.clone().add(new THREE.Vector3(0, -T, 0)), n, 0, T, [B_TIMBER / 10, 0, 0])
      b.quad(s0, s0 + 3, s0 + 2, s0 + 1)
    }
    const u0 = b.count
    for (const p of [left[i], left[i + 1], right[i + 1], right[i]]) b.vertex(p.clone().add(new THREE.Vector3(0, -T, 0)), UP.clone().negate(), 0, 0, [B_UNDER / 10, 0, 0])
    b.quad(u0, u0 + 3, u0 + 2, u0 + 1)
    // 碰撞体：桥面板（单面、朝外：见下面“裙”的说明）
    const cb = col1.count
    for (const p of [left[i], left[i + 1], right[i + 1], right[i]]) col1.vertex(p, UP, 0, 0, [0, 0, 0])
    for (const p of [left[i], left[i + 1], right[i + 1], right[i]]) col1.vertex(p.clone().add(new THREE.Vector3(0, -T, 0)), UP, 0, 0, [0, 0, 0])
    const sideL = left[i].clone().sub(pts[i]).setY(0)
    quadOut(col1, cb, cb + 1, cb + 2, cb + 3, UP)
    quadOut(col1, cb + 4, cb + 5, cb + 6, cb + 7, UP.clone().negate())
    quadOut(col1, cb, cb + 1, cb + 5, cb + 4, sideL)
    quadOut(col1, cb + 2, cb + 3, cb + 7, cb + 6, sideL.clone().negate())
  }
  // 碰撞体：桥面两边各一道“裙”，从桥面板底一直落到湖底。桥下那点空当人进不去
  // （以前游进去会卡在桥面底下，镜头也挤进身子里），船撞上桥墩会被挡住，不会穿过去。
  // 裙是单面的一层（不并进双面的那一堆），正面一律朝桥外。控制器把“从背面贴上来”的面当成单面网格、往正面推，
  // 所以从桥外撞上来是挡回桥外；万一人已经在桥底下，也是被推出到桥外。
  // （双面的薄墙不行：两层面一正一反，谁先被碰到谁说了算，从一边游过来会被“推”穿过去）
  for (const edge of [left, right]) {
    for (let i = 0; i < segs; i++) {
      const p0 = edge[i]
      const p1 = edge[i + 1]
      const n = Math.max(1, Math.ceil(p0.distanceTo(p1)))
      const base = col1.count
      for (let j = 0; j <= n; j++) {
        const p = p0.clone().lerp(p1, j / n)
        // 一直到桥面上沿：桥面板只有 0.16 米厚，比人的胶囊还薄，从侧面挤上来会被它的反面推进桥底下
        col1.vertex(new THREE.Vector3(p.x, p.y, p.z), UP, 0, 0, [0, 0, 0])
        col1.vertex(new THREE.Vector3(p.x, Math.min(p.y - T, ground(p.x, p.z)) - 0.4, p.z), UP, 0, 0, [0, 0, 0])
      }
      // 朝外：这一段的中点离桥面中线往外的方向
      const out = p0.clone().add(p1).multiplyScalar(0.5).sub(pts[i].clone().add(pts[i + 1]).multiplyScalar(0.5)).setY(0)
      for (let j = 0; j < n; j++) quadOut(col1, base + j * 2, base + j * 2 + 2, base + j * 2 + 3, base + j * 2 + 1, out)
    }
  }
  // 桥墩：每个折点两根方柱插到水底；横梁托着桥面
  for (let i = 1; i < segs; i++) {
    for (const p of [left[i], right[i]]) {
      const pp = pts[i].clone().lerp(p, 0.82)
      const g = Math.min(ground(pp.x, pp.z), -0.5)
      box(b, new THREE.Vector3(pp.x, (pp.y - T + g - 0.5) / 2, pp.z), new THREE.Vector3(0.24, pp.y - T - g + 0.5, 0.24), B_STONE, 0)
    }
    beam(b, pts[i].clone().lerp(left[i], 0.95).add(new THREE.Vector3(0, -T - 0.08, 0)), pts[i].clone().lerp(right[i], 0.95).add(new THREE.Vector3(0, -T - 0.08, 0)), 0.18, 0.16, B_TIMBER)
  }
  // 低栏：两边沿折线，从第一个折点到最后一个折点（两头敞开，好上桥）
  for (const edge of [left, right]) {
    for (let i = 0; i < segs; i++) {
      const p0 = edge[i].clone().lerp(pts[i], 0.08)
      const p1 = edge[i + 1].clone().lerp(pts[i + 1], 0.08)
      const a = i === 0 ? p0.clone().lerp(p1, 0.35) : p0
      const e = i === segs - 1 ? p0.clone().lerp(p1, 0.65) : p1
      beam(b, a.clone().add(new THREE.Vector3(0, 0.55, 0)), e.clone().add(new THREE.Vector3(0, 0.55, 0)), 0.09, 0.08, B_TIMBER)
      beam(b, a.clone().add(new THREE.Vector3(0, 0.22, 0)), e.clone().add(new THREE.Vector3(0, 0.22, 0)), 0.05, 0.05, B_TIMBER)
      // 望柱
      for (const p of i === 0 ? [a, e] : [e]) {
        tube(b, [p.clone(), p.clone().add(new THREE.Vector3(0, 0.66, 0))], [0.06, 0.055], B_POST, { sides: 6, capEnd: true })
      }
      const mid = a.clone().lerp(e, 0.5)
      box(col1, mid.clone().add(new THREE.Vector3(0, 0.4, 0)), new THREE.Vector3(0.12, 0.8, a.distanceTo(e)), 0, Math.atan2(e.x - a.x, e.z - a.z))
    }
  }
}

/**
 * 溪桥：石板平桥，中间微微拱起，下面三座石墩立在溪里；两头搭在岸上（桥面边沿埋进地面，没有坎）。
 */
function archBridge(b: Builder, col: Builder, lm: Landmark, ground: Ground): void {
  const A = lm.pos.clone()
  const B = lm.end!.clone()
  const main = B.clone().sub(A).setY(0)
  main.normalize()
  // 两头各往岸上伸 1.5 米
  A.addScaledVector(main, -1.5)
  B.addScaledVector(main, 1.5)
  A.y = ground(A.x, A.z)
  B.y = ground(B.x, B.z)
  const L = A.distanceTo(B)
  const side = new THREE.Vector3(-main.z, 0, main.x)
  const W = 0.85
  const T = 0.32
  const rise = 0.9
  const N = 20
  const deck: THREE.Vector3[] = []
  for (let i = 0; i <= N; i++) {
    const t = i / N
    const p = A.clone().lerp(B, t)
    const k = Math.min(1, Math.max(0, (t - 0.08) / 0.84))
    p.y = A.y + (B.y - A.y) * t + rise * Math.pow(Math.sin(Math.PI * k), 0.7) + 0.03
    deck.push(p)
  }
  BUILDING_SPOTS[lm.id] = { path: deck.filter((_, i) => i % 2 === 0).map(v3) }
  // 桥面：一块块石板（uv.x 沿桥长，着色器里画板缝）
  const top = b.count
  for (let i = 0; i <= N; i++) {
    const p = deck[i]
    b.vertex(p.clone().addScaledVector(side, W), UP, (i / N) * L, 0, [B_STONE / 10, 0, 0.5])
    b.vertex(p.clone().addScaledVector(side, -W), UP, (i / N) * L, 2 * W, [B_STONE / 10, 0, 0.5])
  }
  for (let i = 0; i < N; i++) quadFacing(b, top + i * 2, top + i * 2 + 2, top + i * 2 + 3, top + i * 2 + 1)
  b.smoothNormals(top)
  // 两侧：一道厚边（桥面石板的侧面），底面
  for (const sgn of [1, -1]) {
    const base = b.count
    const n = side.clone().multiplyScalar(sgn)
    for (let i = 0; i <= N; i++) {
      const p = deck[i].clone().addScaledVector(side, sgn * W)
      b.vertex(p, n, (i / N) * L, 0, [B_STONE / 10, 0, 0.5])
      b.vertex(p.clone().add(new THREE.Vector3(0, -T, 0)), n, (i / N) * L, T, [B_STONE / 10, 0, 0.5])
    }
    for (let i = 0; i < N; i++) quadFacing(b, base + i * 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2)
  }
  {
    const base = b.count
    for (let i = 0; i <= N; i++) {
      for (const sgn of [1, -1]) b.vertex(deck[i].clone().addScaledVector(side, sgn * W).add(new THREE.Vector3(0, -T, 0)), UP.clone().negate(), 0, 0, [B_UNDER / 10, 0, 0])
    }
    for (let i = 0; i < N; i++) quadFacing(b, base + i * 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2)
  }
  // 石墩：在溪里（地面低于两岸的地方）每隔 ~5 米一座，迎水的一头削尖
  const piers: number[] = []
  for (let i = 3; i < N - 2; i += 4) piers.push(i)
  for (const i of piers) {
    const p = deck[i]
    const g = ground(p.x, p.z)
    if (g > Math.min(A.y, B.y) - 0.3) continue
    const h = p.y - T - (g - 0.6)
    const cpos = new THREE.Vector3(p.x, g - 0.6 + h / 2, p.z)
    const yawM = Math.atan2(main.x, main.z)
    box(b, cpos, new THREE.Vector3(0.7, h, 2 * W + 0.3), B_STONE, yawM, [0, 0])
    box(col, cpos, new THREE.Vector3(0.7, h, 2 * W + 0.3), 0, yawM)
  }
  // 两侧的矮石栏：桥身中段（头尾敞开）
  for (const sgn of [1, -1]) {
    const pts: THREE.Vector3[] = []
    for (let i = 3; i <= N - 3; i++) pts.push(deck[i].clone().addScaledVector(side, sgn * (W - 0.1)).add(new THREE.Vector3(0, 0.2, 0)))
    tube(b, pts, pts.map(() => 0.12), B_STONE, { sides: 4, capEnd: true, capStart: true, vPerMeter: 1, g0: 0, g1: 0, b: 0.5 })
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1]
      const p1 = pts[i]
      const yawS = Math.atan2(p1.x - p0.x, p1.z - p0.z)
      const pitch = -Math.atan2(p1.y - p0.y, Math.hypot(p1.x - p0.x, p1.z - p0.z))
      box(col, p0.clone().lerp(p1, 0.5), new THREE.Vector3(0.24, 0.55, p0.distanceTo(p1) + 0.05), 0, yawS, [0, 0], new THREE.Euler(pitch, yawS, 0, 'YXZ'))
    }
  }
  // 碰撞体：桥面（上下两层，侧面）
  const cb = col.count
  for (let i = 0; i <= N; i++) {
    col.vertex(deck[i].clone().addScaledVector(side, W), UP, 0, 0, [0, 0, 0])
    col.vertex(deck[i].clone().addScaledVector(side, -W), UP, 0, 0, [0, 0, 0])
    col.vertex(deck[i].clone().addScaledVector(side, W).add(new THREE.Vector3(0, -T, 0)), UP, 0, 0, [0, 0, 0])
    col.vertex(deck[i].clone().addScaledVector(side, -W).add(new THREE.Vector3(0, -T, 0)), UP, 0, 0, [0, 0, 0])
  }
  for (let i = 0; i < N; i++) {
    const a = cb + i * 4
    const e = a + 4
    col.quad(a, a + 1, e + 1, e)
    col.quad(a + 2, e + 2, e + 3, a + 3)
    col.quad(a, e, e + 2, a + 2)
    col.quad(a + 1, a + 3, e + 3, e + 1)
  }
}

// ───────────────────────────── 碑 ─────────────────────────────

/** 只在朝 f（或背向 f）的两个大面上刻字：其余面的“刻字”标记清掉 */
function onlyFace(b: Builder, from: number, f: THREE.Vector3): void {
  for (let i = from; i < b.count; i++) {
    const d = b.nor[i * 3] * f.x + b.nor[i * 3 + 1] * f.y + b.nor[i * 3 + 2] * f.z
    if (Math.abs(d) < 0.9) b.col[i * 3 + 1] = 0
  }
}

/** 立碑：碑座 + 碑身 + 圆首；碑面朝 yaw 的方向，着色器里刻几行字 */
function stele(b: Builder, col: Builder, lm: Landmark, ground: Ground): void {
  const yaw = lm.yaw ?? 0
  const f = dirOf(yaw)
  const c = lm.pos.clone()
  const [gmin, gmax] = groundRange(ground, c.x, c.z, 1.0)
  const baseTop = gmax + 0.35
  box(b, new THREE.Vector3(c.x, (baseTop + gmin - 0.6) / 2, c.z), new THREE.Vector3(1.5, baseTop - gmin + 0.6, 0.9), B_STONE, yaw)
  box(col, new THREE.Vector3(c.x, (baseTop + gmin - 0.6) / 2, c.z), new THREE.Vector3(1.5, baseTop - gmin + 0.6, 0.9), 0, yaw)
  const H = 2.1
  const body = new THREE.Vector3(c.x, baseTop + H / 2, c.z)
  // 碑身：面朝 yaw（本地 -Z 是碑面）
  const s0 = b.count
  box(b, body, new THREE.Vector3(0.95, H, 0.26), B_STONE, yaw, [1, 0])
  onlyFace(b, s0, f)
  box(col, body, new THREE.Vector3(0.95, H, 0.26), 0, yaw)
  // 圆首：一段压扁的圆柱，轴沿碑的厚度方向
  const capM = new THREE.Matrix4().compose(
    new THREE.Vector3(c.x, baseTop + H, c.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, yaw, 0, 'YXZ')),
    new THREE.Vector3(1, 1, 1),
  )
  const cap = new THREE.CylinderGeometry(0.5, 0.5, 0.28, 14, 1, false, -Math.PI / 2, Math.PI)
  b.add(cap, capM, [B_STONE / 10, 0, 0])
  cap.dispose()
}

/**
 * 题壁（摩崖）：崖脚立着一块大石，朝外的一面磨平了，刻着几行大字。
 * 做法：一块石头，把朝外凸出去的那部分顶点压回一个平面上（就是磨出来的那一面），
 * 平面上的顶点打上“刻字”标记，uv 换成平面上的坐标（按字的大小缩放）。
 */
function cliffInscription(b: Builder, col: Builder, lm: Landmark, ground: Ground): void {
  const c = lm.pos.clone()
  // 找崖：周围 16 个方向里地面升得最快的那边
  let best = -Infinity
  let cliffYaw = lm.yaw ?? 0
  for (let k = 0; k < 16; k++) {
    const yaw = (k / 16) * Math.PI * 2
    const d = dirOf(yaw)
    const h = ground(c.x + d.x * 5, c.z + d.z * 5) - ground(c.x, c.z)
    if (h > best) {
      best = h
      cliffYaw = yaw
    }
  }
  const face = cliffYaw + Math.PI
  const fwd = dirOf(face)
  const right = rightOf(face)
  const shape = { cuts: 9, cutDepth: [0.4, 0.7] as [number, number], squash: 1.3, flatBottom: -0.5, bump: 0.14, detail: 3 }
  const g0 = ground(c.x, c.z)
  const center = new THREE.Vector3(c.x, g0 - 0.5, c.z).addScaledVector(fwd, -0.6)
  const m = new THREE.Matrix4().compose(center, new THREE.Quaternion().setFromAxisAngle(UP, face), new THREE.Vector3(2.6, 2.5, 1.9))
  const ground0 = { y: NaN }
  const rock = rockGeometry(2201, shape, B_STONE, ground0)
  const from = b.count
  b.append(rock, m)
  // 磨平：凸出去超过 plane 的顶点压回平面
  let maxD = -Infinity
  for (let i = from; i < b.count; i++) {
    const d = (b.pos[i * 3] - center.x) * fwd.x + (b.pos[i * 3 + 2] - center.z) * fwd.z
    maxD = Math.max(maxD, d)
  }
  const plane = maxD * 0.5
  const midY = g0 + 1.9
  const GLYPH = 2.1 // 字比碑上的大这么多倍
  for (let i = from; i < b.count; i++) {
    const p = new THREE.Vector3(b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2])
    const d = (p.x - center.x) * fwd.x + (p.z - center.z) * fwd.z
    b.col[i * 3 + 1] = 0
    b.col[i * 3 + 2] = Math.min(b.col[i * 3 + 2], 0.9)
    if (d > plane) {
      p.addScaledVector(fwd, plane - d)
      b.pos[i * 3] = p.x
      b.pos[i * 3 + 2] = p.z
      b.nor[i * 3] = fwd.x
      b.nor[i * 3 + 1] = 0
      b.nor[i * 3 + 2] = fwd.z
      b.col[i * 3 + 1] = 1
      b.uv[i * 2] = -((p.x - center.x) * right.x + (p.z - center.z) * right.z) / GLYPH
      b.uv[i * 2 + 1] = (p.y - midY) / GLYPH
    }
  }
  col.append(rockGeometry(2201, { ...shape, detail: 2 }, B_STONE, ground0), m)
}

// ───────────────────────────── 小舟 ─────────────────────────────

function boat(b: Builder, col: Builder, lm: Landmark): void {
  const yaw = lm.yaw ?? 0
  const f = dirOf(yaw)
  const r = rightOf(yaw)
  const c = lm.pos.clone()
  const L = 4.6
  const N = 12
  const M = 7
  const P = (x: number, y: number, z: number) => c.clone().addScaledVector(r, x).addScaledVector(f, z).add(new THREE.Vector3(0, y, 0))
  // 船身：两头尖、翘；截面是 U 形
  const base = b.count
  for (const inner of [false, true]) {
    const base = b.count
    for (let i = 0; i <= N; i++) {
      const t = i / N
      const z = (t - 0.5) * L
      const w = 0.62 * Math.pow(Math.sin(Math.PI * t), 0.6) * (inner ? 0.9 : 1)
      const sheer = 0.42 + 0.38 * Math.pow(Math.abs(2 * t - 1), 2.5)
      const keel = -0.26 * Math.pow(Math.sin(Math.PI * t), 0.5) + 0.3 * Math.pow(Math.abs(2 * t - 1), 3) + (inner ? 0.08 : 0)
      for (let j = 0; j <= M; j++) {
        const a = (j / M) * Math.PI
        const x = -Math.cos(a) * w
        const y = sheer - (sheer - keel) * Math.pow(Math.sin(a), 0.8)
        b.vertex(P(x, y, z), UP, t * L, j / M, [(inner ? B_UNDER : B_TIMBER) / 10, 0, 0.995])
      }
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < M; j++) {
        const a = base + i * (M + 1) + j
        if (inner) b.quad(a, a + 1, a + M + 2, a + M + 1)
        else b.quad(a, a + M + 1, a + M + 2, a + 1)
      }
    }
    b.smoothNormals(base)
  }
  // 舱里的底板
  box(b, P(0, -0.05, 0), new THREE.Vector3(0.8, 0.04, L * 0.62), B_PLANK, yaw, [0, 0.995])
  // 篷：竹篾编的半圆拱，罩在船中间
  {
    const nb = b.count
    const NA = 10
    const NL = 5
    const len = 1.6
    for (let i = 0; i <= NL; i++) {
      const z = (i / NL - 0.5) * len - 0.1
      for (let j = 0; j <= NA; j++) {
        const a = (j / NA) * Math.PI
        const x = -Math.cos(a) * 0.62
        const y = 0.38 + Math.sin(a) * 0.72
        const n = new THREE.Vector3(-Math.cos(a), Math.sin(a), 0)
        const nw = r.clone().multiplyScalar(n.x).add(new THREE.Vector3(0, n.y, 0))
        b.vertex(P(x, y, z), nw, (j / NA) * 2.2, (i / NL) * len, [B_THATCH / 10, 0.5, 0.995])
      }
    }
    for (let i = 0; i < NL; i++) {
      for (let j = 0; j < NA; j++) {
        const a = nb + i * (NA + 1) + j
        b.quad(a, a + 1, a + NA + 2, a + NA + 1)
      }
    }
    // 篷的里面
    const ni = b.count
    for (let i = 0; i <= NL; i++) {
      const z = (i / NL - 0.5) * len - 0.1
      for (let j = 0; j <= NA; j++) {
        const a = (j / NA) * Math.PI
        b.vertex(P(-Math.cos(a) * 0.6, 0.38 + Math.sin(a) * 0.7, z), UP.clone().negate(), 0, 0, [B_DARK / 10, 0, 0.995])
      }
    }
    for (let i = 0; i < NL; i++) {
      for (let j = 0; j < NA; j++) {
        const a = ni + i * (NA + 1) + j
        b.quad(a, a + NA + 1, a + NA + 2, a + 1)
      }
    }
  }
  // 一根撑篙斜靠在船头（上船以后它到了人手里：b 另作一档，见 POLE_B）
  const poleA = P(0.3, 0.3, L * 0.22)
  const poleB = P(1.0, 3.3, L * 0.62)
  tube(b, [poleA, poleB], [0.035, 0.028], B_TIMBER, { sides: 5, b: POLE_B, capEnd: true })
  BUILDING_SPOTS[lm.id] = { pos: v3(P(0, 0.35, 0)), yaw: [yaw] }
  boatSpotV = { pos: c.clone(), yaw, poleA, poleB, poleLen: poleA.distanceTo(poleB) }
  // 没有碰撞体：船会走，碰撞由 game/boat.ts 自己管（船挡人、人上船）
  void col
}

// ───────────────────────────── 材质 ─────────────────────────────

const BUILD_FRAG = /* glsl */ `
${PROPS_FRAG}
${STONE_GLSL}

/** 木：淡墨分阴阳 + 赭石，顺着木纹几道干笔 */
vec3 timber(vec3 N, float lit, float grainScale) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit + (tnoise(vUv * vec2(0.6, 4.0)) - 0.5) * 0.12);
  vec3 col = inkWash(mix(0.48, 0.84, t));
  col = layPigment(col, mix(C_OCHRE_DEEP, C_OCHRE, 0.3 + 0.6 * t), 0.55, PIG_OCHRE, wp);
  float grain = smoothstep(0.62, 0.8, tnoise(vec2(vUv.x * 0.8, vUv.y * 18.0 * grainScale)));
  float near = 1.0 - smoothstep(0.02, 0.06, pixelSize());
  return mix(col, INK_WARM, grain * near * 0.35);
}

void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  vec3 wp = vWorldPos;
  float lit = paintLit(N);
  float t = washRamp(lit);
  line = 1.0;
  if (part == ${B_TIMBER}) {
    col = timber(N, lit, 1.0);
  } else if (part == ${B_POST}) {
    // 柱：赭石的木，有了朱砂以后刷一层朱红（亭子最亮的一笔）
    col = timber(N, lit, 0.5);
    col = layPigment(col, mix(C_CINNABAR * 0.7, C_CINNABAR, t), 0.85, PIG_RED, wp);
  } else if (part == ${B_TILE}) {
    // 瓦：一垄一垄顺着坡（uv.x 沿檐口），垄间一道深线；檐口一道石青（或石绿）的釉
    float gl = vColor.b;
    float row = vUv.x / 0.26;
    float d = abs(fract(row) - 0.5);
    float far = smoothstep(0.03, 0.065, pixelSize());
    float ridge = aaLine(d, 0.09) * (1.0 - far);
    float tone = mix(0.5, 0.8, t) - far * 0.05;
    float eave = smoothstep(0.82, 0.96, vColor.g);
    col = inkWash(tone - ridge * 0.14);
    vec3 gz = gl < 0.25 ? mix(C_AZURITE_DEEP, C_AZURITE, t) : mix(C_MALACHITE_DEEP, C_MALACHITE, t);
    // 屋面淡淡一层（瓦是灰的，略带一点青绿），檐口一道浓的
    col = layPigment(col, gz, 0.07 + eave * 0.75, gl < 0.25 ? PIG_BLUE : PIG_GREEN, wp);
    // 瓦当：檐口一排小圆点
    float tileEnd = eave * aaLine(abs(fract(row) - 0.5), 0.22) * smoothstep(0.985, 0.995, vColor.g);
    col = mix(col, INK, max(ridge * 0.45, tileEnd * 0.6 * (1.0 - far)));
    lbLineN = N;
  } else if (part == ${B_UNDER}) {
    // 檐下：深，一根根椽子
    float rafter = aaLine(abs(fract(vUv.x / 0.3) - 0.5), 0.16);
    col = inkWash(0.3 + 0.12 * rafter);
    col = layPigment(col, C_OCHRE_DEEP, 0.4, PIG_OCHRE, wp);
    line = 0.8;
  } else if (part == ${B_STONE}) {
    float lw;
    col = stonePaint(N, 0.3, 0.3, 0.15, 2.0, lw);
    col = mix(col, inkWash(0.9), 0.25);
    // 桥面石板：一道道板缝
    if (abs(vColor.b - 0.5) < 0.05) {
      float seam = aaLine(abs(fract(vUv.x / 1.15 + 0.5) - 0.5) * 1.15, 0.025);
      col = mix(col, INK_WARM, seam * 0.6 * (1.0 - smoothstep(0.02, 0.05, pixelSize())));
    }
    // 碑面、题壁：几行刻字（竖排，从右往左）。有了朱砂，字口填朱
    if (vColor.g > 0.5) {
      // 竖排几行字：每格一个“字”= 几笔横、竖、撇、点（格子里随机取），远了糊成一片淡墨
      vec2 q = vUv;
      vec2 cell = vec2(0.17, 0.16);
      vec2 id = floor(q / cell);
      vec2 f = fract(q / cell);
      f = (f - 0.5) * 1.25 + 0.5;
      float glyph = 0.0;
      for (int k = 0; k < 5; k++) {
        vec3 h = vec3(hash13(vec3(id, float(k) * 7.1 + 3.0)), hash13(vec3(id, float(k) * 7.1 + 41.0)), hash13(vec3(id, float(k) * 7.1 + 83.0)));
        float kind = h.x;
        float on = step(float(k), 1.0 + h.z * 4.0);
        if (kind < 0.4) {
          // 横
          float y = 0.12 + 0.76 * h.y;
          float x0 = 0.1 + 0.3 * h.z;
          float x1 = 0.55 + 0.35 * fract(h.z * 7.0);
          glyph = max(glyph, on * aaLine(abs(f.y - y), 0.055) * step(x0, f.x) * step(f.x, x1));
        } else if (kind < 0.75) {
          // 竖
          float x = 0.15 + 0.7 * h.y;
          float y0 = 0.05 + 0.35 * h.z;
          float y1 = 0.6 + 0.35 * fract(h.z * 5.0);
          glyph = max(glyph, on * aaLine(abs(f.x - x), 0.06) * step(y0, f.y) * step(f.y, y1));
        } else {
          // 撇、捺：一道斜笔
          float sgn = h.y < 0.5 ? 1.0 : -1.0;
          vec2 c0 = vec2(0.5 + (h.z - 0.5) * 0.4, 0.45);
          vec2 dir = normalize(vec2(sgn * 0.7, -1.0));
          vec2 r = f - c0;
          float along = dot(r, dir);
          float across = abs(dot(r, vec2(-dir.y, dir.x)));
          glyph = max(glyph, on * aaLine(across, 0.05 + 0.02 * smoothstep(-0.3, 0.35, along)) * step(-0.32, along) * step(along, 0.38));
        }
      }
      // 字格之间留空、有的格空着（换行、句读）
      float has = step(0.12, hash12(id + 5.0)) * step(abs(f.x - 0.5), 0.5) * step(abs(f.y - 0.5), 0.5);
      glyph *= has;
      // 字只在碑面中间的一块里（四周留白）
      float inside = step(abs(q.x), 0.34) * step(abs(q.y + 0.05), 0.72);
      float near = 1.0 - smoothstep(0.012, 0.03, pixelSize());
      float carve = glyph * inside * near;
      // 远了：字的位置是一块淡淡的灰
      carve = max(carve, inside * (1.0 - near) * 0.25);
      vec3 ink = mix(INK, C_CINNABAR, pigCov(PIG_RED, wp) * 0.9);
      col = mix(col, ink, carve * 0.8);
    }
  } else if (part == ${B_THATCH}) {
    // 茅草：顺着坡一笔笔刷下来的草（uv.x 沿檐口、uv.y 沿坡），草梢参差；颜色是淡赭
    float edgeRoll = vColor.b;
    vec2 q = edgeRoll > 0.5 ? vec2(vUv.y * 3.0, vUv.x * 0.5) : vUv;
    float n1 = tnoise(vec2(q.x * 7.0, q.y * 0.9));
    float n2 = tnoise(vec2(q.x * 19.0 + 3.0, q.y * 2.3));
    float straw = smoothstep(0.5, 0.75, n1 * 0.6 + n2 * 0.4);
    float tone = mix(0.55, 0.86, t);
    col = inkWash(tone);
    col = layPigment(col, mix(C_OCHRE, C_OCHRE_PALE, 0.4 + 0.4 * t), 0.5, PIG_OCHRE, wp);
    float near = 1.0 - smoothstep(0.03, 0.09, pixelSize());
    col = mix(col, INK_WARM, straw * (0.25 + 0.3 * (1.0 - t)) * mix(0.5, 1.0, near));
    // 草顶上薄薄一层旧苔（有了石绿以后）
    col = layPigment(col, C_MALACHITE_PALE, smoothstep(0.55, 0.8, tnoise(wp.xz * 0.9)) * 0.25 * N.y, PIG_GREEN, wp);
    lbLineN = vec3(0.0, 1.0, 0.0);
  } else if (part == ${B_WALL}) {
    // 土墙：淡赭的泥，抹得不匀；墙脚溅一点泥点
    float n = tnoise(wp.xz * 2.0 + wp.y * 3.0);
    col = inkWash(mix(0.68, 0.9, t) - (n - 0.5) * 0.06);
    col = layPigment(col, C_OCHRE_PALE, 0.5, PIG_OCHRE, wp);
  } else if (part == ${B_DARK}) {
    // 门洞、窗、挂落、网：暗处。g 通道：0.5 = 挂落的花格，0.25 = 网，0.75 = 晾着的布，1 = 窗棂
    float kind = vColor.g;
    col = inkWash(0.18);
    if (kind > 0.2 && kind < 0.3) {
      // 渔网：一格格的线，格子里透出后面的颜色（这里画成淡的）
      vec2 g2 = fract(vUv * 6.0);
      float net = max(aaLine(abs(g2.x - 0.5), 0.06), aaLine(abs(g2.y - 0.5), 0.06));
      col = mix(inkWash(0.82), INK, net * 0.7);
      line = 0.3;
    } else if (kind > 0.7 && kind < 0.8) {
      col = inkWash(mix(0.8, 0.95, t));
      col = layPigment(col, C_AZURITE_PALE, 0.6, PIG_BLUE, wp);
    } else if (kind > 0.4 && kind < 0.6) {
      vec2 g2 = fract(vUv * vec2(5.0, 1.0));
      col = mix(inkWash(0.5), INK, aaLine(abs(g2.x - 0.5), 0.08) * 0.6);
      col = layPigment(col, C_CINNABAR, 0.4, PIG_RED, wp);
    } else if (kind > 0.9) {
      float bars = aaLine(abs(fract(vUv.x * 7.0) - 0.5), 0.12);
      col = mix(inkWash(0.15), timber(N, lit, 1.0), bars);
    }
  } else if (part == ${B_PLANK}) {
    // 木板：一块块横着的板，板缝一道墨
    float seam = aaLine(abs(fract(vUv.x / 0.32) - 0.5), 0.05);
    col = timber(N, lit, 1.0);
    col = mix(col, INK_WARM, seam * 0.5 * (1.0 - smoothstep(0.02, 0.05, pixelSize())));
    lbLineN = N;
  } else if (part == ${B_RIDGE}) {
    col = inkWash(mix(0.3, 0.6, t));
    col = layPigment(col, C_AZURITE_DEEP, 0.3, PIG_BLUE, wp);
    // 宝顶：有了泥金描一道金
    col = layPigment(col, C_GOLD, smoothstep(0.5, 0.8, vColor.g) * 0.0, PIG_GOLD, wp);
  }
}
`

const BUILD_VERT = /* glsl */ `
uniform mat4 uBoatMat;
uniform mat4 uPoleMat;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  // 小舟：整块搬到船此刻的位置（起伏、摇晃都在矩阵里）；那根篙有它自己的矩阵
  if (color.b > ${FLOAT_FLAG}) {
    mat4 M = color.b < ${POLE_SPLIT} ? uPoleMat : uBoatMat;
    wp = (M * vec4(wp, 1.0)).xyz;
    wn = mat3(M) * wn;
  }
}
`

export function buildBuildings(g: Game): { mesh: THREE.Mesh } {
  const world = g.world
  const layout = world.layout
  const ground: Ground = (x, z) => world.heightAt(x, z)
  const b = new Builder()
  const col = new Builder()
  const col1 = new Builder()
  for (const lm of layout.landmarks) {
    switch (lm.kind) {
      case 'pavilion': {
        if (lm.id === 'lake-pavilion') {
          // 湖心亭：六角，开向桥的一面和对面
          const toBridge = layout.landmarks.find((l) => l.id === 'zigzag-bridge')?.end
          const yaw = toBridge ? Math.atan2(-(toBridge.x - lm.pos.x), -(toBridge.z - lm.pos.z)) : 0
          pavilion(b, col, { ...lm, yaw }, ground, { sides: 6, postR: 2.0, postH: 2.75, baseR: 2.9, eaveR: 3.35, roofH: 2.3, glaze: 0, open: [0, 3], slideRoof: true })
        } else {
          pavilion(b, col, lm, ground, { sides: 4, postR: 2.1, postH: 2.7, baseR: 2.75, eaveR: 3.4, roofH: 2.2, glaze: lm.id === 'mid-pavilion' ? 0.5 : 0, open: [0, 2] })
        }
        break
      }
      case 'hut': {
        if (lm.id === 'home') hut(b, col, lm, ground, { w: 4.6, d: 3.4, wallH: 2.05, roofH: 2.0, overhang: 0.75, fence: true, rack: 'cloth', raised: 0.1, porch: 0 }, 31)
        else if (lm.id === 'fisher-hut') hut(b, col, lm, ground, { w: 3.8, d: 3.0, wallH: 1.95, roofH: 1.8, overhang: 0.7, fence: false, rack: 'net', raised: 0.25, porch: 0 }, 37)
        else hut(b, col, lm, ground, { w: 5.0, d: 3.4, wallH: 2.45, roofH: 2.1, overhang: 0.7, fence: false, rack: null, raised: 0.45, porch: 1.4 }, 41)
        break
      }
      case 'bridge': {
        if (lm.id === 'zigzag-bridge') zigzagBridge(b, col, lm, ground, col1)
        else archBridge(b, col, lm, ground)
        break
      }
      case 'stele': {
        if (lm.id === 'gorge-stele') cliffInscription(b, col, lm, ground)
        else stele(b, col, lm, ground)
        break
      }
      case 'boat':
        boat(b, col, lm)
        break
    }
  }
  const mat = makePaintMaterial({
    name: 'buildings',
    id: 100,
    vertexColors: true,
    fragment: BUILD_FRAG,
    vertex: BUILD_VERT,
    uniforms: BOAT_U,
  })
  const mesh = new THREE.Mesh(b.build(), mat)
  mesh.name = 'buildings'
  // 船会划出这一网格造好时的包围球：不做视锥剔除（这些房子、桥散在全图，本来也总有几处在画面里）
  mesh.frustumCulled = false
  mesh.userData.spots = BUILDING_SPOTS
  g.scene.add(mesh)
  col.doubleSided()
  world.addCollider(col.buildPositions())
  if (col1.count) world.addCollider(col1.buildPositions())
  return { mesh }
}
