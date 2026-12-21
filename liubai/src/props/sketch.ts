// 补笔的“画”：画师只用柳炭起了稿、没来得及落墨的几样东西——瀑布旁的栈道、擎天上的飞梁、卷首的那支笔。
//
// 每处结构有两层：
//   · 炭稿（charcoal）：透明笔触材质，一道道淡灰的炭线（夜里是银线），上墨的地方渐渐褪掉。
//   · 墨（ink）：不透明的“画”材质，一块块板、一根根桩。每一块属于一“段”（seg），着色器从一张
//     小纹理（每段一个像素：上墨的时刻）里读自己什么时候上的墨：没上墨的整块丢掉；刚上墨的先是一笔
//     湿黑的边从崖里甩出来，水墨随后漫进去、边上积一圈湿痕，一两秒里干成木色；再过一会儿罩上赭石。
// 碰撞体另做（简单的盒子），按段分好顶点，交给 game/strokes.ts 去开关。
//
// 栈道的板是“贴着崖量出来的”：沿每一段走向取点，水平往崖里探，找到崖面，板的内沿就贴在那儿。
// 这里不能用碰撞 BVH（它在布景之后才建），直接按地形网格的三角形算准确的高度（与 world/terrain.ts 同一种切法）。

import * as THREE from 'three'
import { WORLD_RES, WORLD_SIZE } from '../world/heightfield'
import { makePaintMaterial, makeStrokeMaterial } from '../render/materials'
import { Builder, lathe } from './geom'
import { PROPS_FRAG } from './shade'

// ───────────────────────────── 地形：按网格三角形的准确高度 ─────────────────────────────

/**
 * 地形网格在 (x, z) 处的高度——不是双线性插值，而是网格真正的那两个三角形（对角线沿等高线切，
 * 规则与 world/terrain.ts 相同）。陡崖上两者能差出几十厘米，贴崖的板要按这个量。
 */
export function exactHeight(heightAt: (x: number, z: number) => number, x: number, z: number): number {
  const n = WORLD_RES
  const cell = WORLD_SIZE / (n - 1)
  const half = WORLD_SIZE / 2
  const fx = (x + half) / cell
  const fz = (z + half) / cell
  const ix = Math.max(0, Math.min(n - 2, Math.floor(fx)))
  const iz = Math.max(0, Math.min(n - 2, Math.floor(fz)))
  const tx = fx - ix
  const tz = fz - iz
  const x0 = -half + ix * cell
  const z0 = -half + iz * cell
  const ha = heightAt(x0, z0)
  const hb = heightAt(x0 + cell, z0)
  const hc = heightAt(x0, z0 + cell)
  const hd = heightAt(x0 + cell, z0 + cell)
  const dAD = Math.abs(ha - hd)
  const dBC = Math.abs(hb - hc)
  const useBC = dBC < dAD - 1e-4 || (Math.abs(dBC - dAD) <= 1e-4 && ((ix + iz) & 1) === 1)
  if (useBC) {
    if (tx + tz <= 1) return ha + (hb - ha) * tx + (hc - ha) * tz
    return hd + (hc - hd) * (1 - tx) + (hb - hd) * (1 - tz)
  }
  if (tx >= tz) return ha + (hb - ha) * tx + (hd - hb) * tz
  return ha + (hc - ha) * tz + (hd - hc) * tx
}

// ───────────────────────────── 栈道：量崖、排板 ─────────────────────────────

/**
 * 一段里的一个控制点的附加量（都可省）：
 *   w     板宽（从内沿到外沿），默认 DECK
 *   out   外挑：板的内沿离崖多远（转角平台外侧那条“外道”是 DECK）
 *   open  这一节（从上一个点到这个点）哪边不拦栏：'o' 外沿不拦（转角处让人横过去），'i' 内沿不拦
 *   end   这一节是一段的末尾：末端拦一道（转角平台的尽头）
 *   post  这一节外沿不立桩（与外道并排的那截）
 * 宽、外挑在相邻两点之间线性过渡；open / end / post 管的是“到这个点为止”的这一节。
 */
export interface LegOpts {
  w?: number
  out?: number
  open?: string
  end?: boolean
  post?: boolean
}
/** 一个控制点：[x, y, z, 附加量]。y 是这一点的踏板面高度；x、z 只定走向（板贴崖，按量出来的崖面摆） */
export type LegPt = [number, number, number, LegOpts?]

export interface ClimbLegDef {
  /** 自下而上的控制点（相邻两点之间是一节直的梯或平台：两点一样高就是平台） */
  pts: LegPt[]
}

/** 一块踏板（也是一“段”：上墨、碰撞的最小单位） */
export interface Plank {
  seg: number
  leg: number
  /** 在这一段里的序号 */
  k: number
  /** 沿这一段的水平弧长（米，板心） */
  s: number
  /** 踏板面的高度 */
  y: number
  /** 崖面上（离崖 WALL_GAP）、踏板面高度的那一点；板的内沿在它外面 out 米 */
  wall: THREE.Vector3
  /** 沿走向（水平单位向量） */
  T: THREE.Vector3
  /** 朝崖外（水平单位向量） */
  O: THREE.Vector3
  /** 沿走向的板长 */
  run: number
  /** 板的内沿离崖多远（外挑） */
  out: number
  /** 板宽（从内沿到外沿） */
  width: number
  /** 是平台（不是梯级） */
  flat: boolean
  /** 外沿立一根栏杆桩 */
  post: boolean
  /** 外沿、内沿拦不拦（不画出来的那道 0.95 米的栏） */
  railOut: boolean
  railIn: boolean
  /** 末端拦一道 */
  endRail: boolean
  /** 这一块比上一块高多少（梯级） */
  rise: number
}

export const DECK = 1.4
/** 板内沿与崖面之间留的缝 */
const WALL_GAP = 0.05
/** 沿走向的板距（三维弧长）上限 */
const PITCH = 0.5
/** 一级最高多少：控制器迈得上 0.42，留点余量，走起来也不颠 */
const MAX_RISE = 0.3

/**
 * 沿控制点排板，内沿贴着崖。
 * 先沿控制线每 10 厘米探一次崖：从这一点水平往里（或在岩里就往外）走，找到地形高过某个高度的地方——
 * 从踏板面往下一点到头顶以上（1.8 米）都探，取最靠外的：崖上鼓出来一块，板就让出来一块，走在上面不会撞头、蹭肩。
 * 崖面凹凸不平：取邻近半米里最靠外的，再抹平，免得一块进一块出。
 * 然后沿“贴崖那条线”（不是控制线）按弧长均匀地排板：崖线拐弯的地方，板不会挤成一架梯子。
 */
export function fitClimbLegs(legs: ClimbLegDef[], heightAt: (x: number, z: number) => number): Plank[][] {
  const H = (x: number, z: number) => exactHeight(heightAt, x, z)
  const solidAt = (x: number, z: number, y: number) => H(x, z) >= y
  const out: Plank[][] = []
  let seg = 0
  const STEP = 0.1
  legs.forEach((leg, li) => {
    // —— 1. 控制线上密密地取点 ——
    type Sample = { P: THREE.Vector3; O: THREE.Vector3; sec: number; f: number }
    const smp: Sample[] = []
    const secs: { A: THREE.Vector3; B: THREE.Vector3; flat: boolean; dy: number; ao: LegOpts; bo: LegOpts; i0: number; i1: number }[] = []
    for (let c = 0; c < leg.pts.length - 1; c++) {
      const a = leg.pts[c]
      const b = leg.pts[c + 1]
      const A = new THREE.Vector3(a[0], a[1], a[2])
      const B = new THREE.Vector3(b[0], b[1], b[2])
      const hor = Math.hypot(B.x - A.x, B.z - A.z)
      const T = new THREE.Vector3(B.x - A.x, 0, B.z - A.z).normalize()
      // 朝外：两侧哪边低哪边是外
      let O = new THREE.Vector3(-T.z, 0, T.x)
      const mx = (A.x + B.x) / 2
      const mz = (A.z + B.z) / 2
      if (H(mx + O.x * 3, mz + O.z * 3) > H(mx - O.x * 3, mz - O.z * 3)) O = O.negate()
      const m = Math.max(2, Math.ceil(hor / STEP))
      const i0 = smp.length
      for (let k = c === 0 ? 0 : 1; k <= m; k++) {
        const f = k / m
        smp.push({ P: A.clone().lerp(B, f), O, sec: c, f })
      }
      secs.push({ A, B, flat: Math.abs(B.y - A.y) < 1e-3, dy: B.y - A.y, ao: a[3] ?? {}, bo: b[3] ?? {}, i0: c === 0 ? i0 : i0 - 1, i1: smp.length - 1 })
    }
    // 转折处两节的“朝外”不一样：前后一米里平均一下，贴崖线才不会在转折处折回来
    {
      const raw = smp.map((r) => r.O)
      const win = Math.round(1.0 / STEP)
      for (let i = 0; i < smp.length; i++) {
        const o = new THREE.Vector3()
        for (let j = Math.max(0, i - win); j <= Math.min(smp.length - 1, i + win); j++) o.addScaledVector(raw[j], 1 - Math.abs(j - i) / (win + 1))
        smp[i].O = o.setY(0).normalize()
      }
    }
    // —— 2. 每个点往崖里探 ——
    const dist = smp.map((r) => {
      let best = Infinity
      for (const dy of [-0.12, 0.02, 0.6, 1.2, 1.8]) {
        const y = r.P.y + dy
        const at = (d: number) => solidAt(r.P.x - r.O.x * d, r.P.z - r.O.z * d, y)
        let d = 10
        if (at(0)) {
          let t = 0
          while (t < 8 && at(-t)) t += 0.08
          let lo = -t
          let hi = -t + 0.08
          for (let i = 0; i < 10; i++) {
            const mm = (lo + hi) / 2
            if (at(mm)) hi = mm
            else lo = mm
          }
          d = lo
        } else {
          let prev = 0
          for (let t = 0.08; t <= 10; t += 0.08) {
            if (at(t)) {
              let lo = prev
              let hi = t
              for (let i = 0; i < 10; i++) {
                const mm = (lo + hi) / 2
                if (at(mm)) hi = mm
                else lo = mm
              }
              d = lo
              break
            }
            prev = t
          }
        }
        best = Math.min(best, d)
      }
      return best
    })
    // 邻近半米里最靠外的，再抹几遍；不得比原值更深进崖里
    const W = 5
    let e = dist.map((_, i) => {
      let mn = Infinity
      for (let j = Math.max(0, i - W); j <= Math.min(dist.length - 1, i + W); j++) mn = Math.min(mn, dist[j])
      return mn
    })
    for (let pass = 0; pass < 6; pass++) {
      e = e.map((_, i) => (e[Math.max(0, i - 1)] + 2 * e[i] + e[Math.min(e.length - 1, i + 1)]) / 4)
    }
    e = e.map((v, i) => Math.min(v, dist[i]))
    const wall = smp.map((r, i) => r.P.clone().addScaledVector(r.O, -(e[i] - WALL_GAP)).setY(0))
    // 每个样本处贴崖线的走向（前后各 0.6 米）与朝外
    const win = Math.round(0.6 / STEP)
    const Ts = wall.map((_, i) => {
      const t = wall[Math.min(wall.length - 1, i + win)].clone().sub(wall[Math.max(0, i - win)]).setY(0)
      if (t.lengthSq() < 1e-6) t.set(-smp[i].O.z, 0, smp[i].O.x)
      return t.normalize()
    })
    const Os = Ts.map((t, i) => {
      const o = new THREE.Vector3(-t.z, 0, t.x)
      return o.dot(smp[i].O) < 0 ? o.negate() : o
    })
    // 每个样本处的外挑、板宽（在所在那一节的两头之间线性过渡）
    const outAt = smp.map((r) => {
      const sc = secs[r.sec]
      return (sc.ao.out ?? 0) + ((sc.bo.out ?? 0) - (sc.ao.out ?? 0)) * r.f
    })
    const wAt = smp.map((r) => {
      const sc = secs[r.sec]
      return (sc.ao.w ?? DECK) + ((sc.bo.w ?? DECK) - (sc.ao.w ?? DECK)) * r.f
    })
    // 板面中线（人走的那条线）的累计弧长：板按它排，崖线拐弯时外道的板不会散开、内道的不会挤
    const deck = wall.map((w, i) => w.clone().addScaledVector(Os[i], outAt[i] + wAt[i] / 2))
    const arc: number[] = [0]
    for (let i = 1; i < deck.length; i++) arc.push(arc[i - 1] + Math.hypot(deck[i].x - deck[i - 1].x, deck[i].z - deck[i - 1].z))
    const at = (s0: number): number => {
      // 按弧长找样本号（小数）
      let j = 0
      while (j < arc.length - 2 && arc[j + 1] < s0) j++
      const span = arc[j + 1] - arc[j]
      return j + (span > 1e-6 ? clamp01((s0 - arc[j]) / span) : 0)
    }

    // —— 3. 按板面中线的弧长排板 ——
    const planks: Plank[] = []
    let sAcc = 0
    for (let c = 0; c < secs.length; c++) {
      const sc = secs[c]
      const s0 = arc[sc.i0]
      const s1 = arc[sc.i1]
      const L = Math.max(0.05, s1 - s0)
      const n = sc.flat ? Math.max(1, Math.round(L / PITCH)) : Math.max(1, Math.round(Math.hypot(L, sc.dy) / PITCH), Math.ceil(Math.abs(sc.dy) / MAX_RISE - 1e-6))
      const open = sc.bo.open ?? ''
      for (let k = 0; k < n; k++) {
        const f = (k + 0.5) / n
        const jf = at(s0 + L * f)
        const j0 = Math.floor(jf)
        const j1 = Math.min(wall.length - 1, j0 + 1)
        const u = jf - j0
        const W = wall[j0].clone().lerp(wall[j1], u)
        const O = Os[j0].clone().lerp(Os[j1], u).normalize()
        const T = new THREE.Vector3(-O.z, 0, O.x)
        if (T.dot(Ts[j0]) < 0) T.negate()
        const out = outAt[j0] + (outAt[j1] - outAt[j0]) * u
        // 梯级：第 k 级比起点高 (k+1) 级，最后一级与终点齐平（接得上终点处的平台）
        const y = sc.flat ? sc.A.y : sc.A.y + (sc.dy * (k + 1)) / n
        planks.push({
          seg: seg + planks.length,
          leg: li,
          k: planks.length,
          s: sAcc + L * f,
          y,
          wall: W,
          T,
          O,
          run: L / n,
          out,
          width: wAt[j0] + (wAt[j1] - wAt[j0]) * u,
          flat: sc.flat,
          post: false,
          railOut: !open.includes('o'),
          // 内沿的栏只拦在外挑不变的那一截：往里收的那一截，栏斜着横在人要走的路上
          railIn: out > 0.3 && !open.includes('i') && Math.abs((sc.bo.out ?? 0) - (sc.ao.out ?? 0)) < 0.05,
          endRail: !!sc.bo.end && k === n - 1,
          rise: sc.flat ? 0 : sc.dy / n,
        })
      }
      sAcc += L
    }
    // 栏杆桩：外沿拦着的地方每隔一米半左右一根；一截栏的两头各一根
    let lastPost = -10
    planks.forEach((p, i) => {
      if (!p.railOut) {
        lastPost = -10
        return
      }
      const prevOpen = i === 0 || !planks[i - 1].railOut
      const nextOpen = i === planks.length - 1 || !planks[i + 1].railOut
      if (p.s - lastPost >= 1.35 || prevOpen || nextOpen) {
        p.post = true
        lastPost = p.s
      }
    })
    seg += planks.length
    out.push(planks)
  })
  return out
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

// ───────────────────────────── 几何：一块块盒子 ─────────────────────────────

/** 部件号（顶点色 r × 10） */
export const P_TREAD = 0
export const P_BEAM = 1
export const P_POST = 2
export const P_ROPE = 3
export const P_TIE = 4
export const P_STRUT = 5
export const P_CHAIN = 6

/**
 * 攒顶点的小工具：位置、法线、uv（米）、顶点色（部件、横向进度）、所属段、盒内坐标（-1..1）、盒的半尺寸。
 * 盒内坐标让着色器知道这个像素离这一面的边有多远（湿痕积在边上）。
 */
export class InkBuilder {
  pos: number[] = []
  nor: number[] = []
  uv: number[] = []
  col: number[] = []
  seg: number[] = []
  box: number[] = []
  half: number[] = []
  idx: number[] = []

  get count(): number {
    return this.pos.length / 3
  }

  /**
   * 一个盒子：中心 c，三根轴 ax ay az（单位、互相垂直），半尺寸 hx hy hz。
   * across(lx) 给出局部 x（-1..1）处的“横向进度”（上墨时那一笔从哪头甩到哪头），默认 x 从 -1 到 1 对应 0..1。
   */
  boxPart(
    c: THREE.Vector3,
    ax: THREE.Vector3,
    ay: THREE.Vector3,
    az: THREE.Vector3,
    hx: number,
    hy: number,
    hz: number,
    part: number,
    seg: number,
    across: [number, number] = [0, 1],
  ): void {
    // 六个面：法线轴、u 轴、v 轴
    const faces: [number, number, number, number][] = [
      // [法线轴(0x 1y 2z), 符号, u 轴, v 轴]
      [0, 1, 2, 1],
      [0, -1, 2, 1],
      [1, 1, 0, 2],
      [1, -1, 0, 2],
      [2, 1, 0, 1],
      [2, -1, 0, 1],
    ]
    const axes = [ax, ay, az]
    const hs = [hx, hy, hz]
    const p = new THREE.Vector3()
    const l = [0, 0, 0]
    for (const [na, sg, ua, va] of faces) {
      const base = this.count
      const corners: [number, number][] = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]
      for (const [cu, cv] of corners) {
        l[na] = sg
        l[ua] = cu
        l[va] = cv
        p.copy(c)
          .addScaledVector(ax, l[0] * hx)
          .addScaledVector(ay, l[1] * hy)
          .addScaledVector(az, l[2] * hz)
        const n = axes[na]
        this.pos.push(p.x, p.y, p.z)
        this.nor.push(n.x * sg, n.y * sg, n.z * sg)
        // uv 按米：u 沿盒子最长的那根轴更自然，这里简单取 u 轴、v 轴
        this.uv.push(l[ua] * hs[ua], l[va] * hs[va])
        const a = across[0] + ((l[0] + 1) / 2) * (across[1] - across[0])
        this.col.push(part / 10, a, 0)
        this.seg.push(seg)
        this.box.push(l[0], l[1], l[2])
        this.half.push(hx, hy, hz)
      }
      // 绕向：让三角形朝法线那边
      const e1 = new THREE.Vector3().fromArray(this.pos, (base + 1) * 3).sub(new THREE.Vector3().fromArray(this.pos, base * 3))
      const e2 = new THREE.Vector3().fromArray(this.pos, (base + 2) * 3).sub(new THREE.Vector3().fromArray(this.pos, base * 3))
      const fn = e1.cross(e2)
      const nn = new THREE.Vector3(this.nor[base * 3], this.nor[base * 3 + 1], this.nor[base * 3 + 2])
      if (fn.dot(nn) >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
      else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2)
    }
  }

  /** 两点之间一根方木（截面 w × h，up 定截面朝向），横向进度沿长度从 a 到 e */
  beam(a: THREE.Vector3, e: THREE.Vector3, w: number, h: number, up: THREE.Vector3, part: number, seg: number, across: [number, number] = [0, 1]): void {
    const d = e.clone().sub(a)
    const len = d.length()
    if (len < 1e-4) return
    const ax = d.multiplyScalar(1 / len)
    let az = new THREE.Vector3().crossVectors(ax, up)
    if (az.lengthSq() < 1e-6) az = new THREE.Vector3().crossVectors(ax, new THREE.Vector3(1, 0, 0))
    az.normalize()
    const ay = new THREE.Vector3().crossVectors(az, ax).normalize()
    const c = a.clone().add(e).multiplyScalar(0.5)
    this.boxPart(c, ax, ay, az, len / 2, h / 2, w / 2, part, seg, across)
  }

  /** 沿折线的细管（绳、铁链）：横向进度沿长度 a0..a1，盒内坐标填 0（不画湿边） */
  tube(pts: THREE.Vector3[], r: number, sides: number, part: number, seg: number | number[], across: [number, number] = [0, 1]): void {
    const base = this.count
    let total = 0
    for (let i = 1; i < pts.length; i++) total += pts[i].distanceTo(pts[i - 1])
    let acc = 0
    const up = new THREE.Vector3(0, 1, 0)
    for (let i = 0; i < pts.length; i++) {
      if (i) acc += pts[i].distanceTo(pts[i - 1])
      const a = pts[Math.max(0, i - 1)]
      const b = pts[Math.min(pts.length - 1, i + 1)]
      const T = b.clone().sub(a).normalize()
      let N = new THREE.Vector3().crossVectors(T, up)
      if (N.lengthSq() < 1e-6) N.set(1, 0, 0)
      N.normalize()
      const B = new THREE.Vector3().crossVectors(T, N).normalize()
      const sg = Array.isArray(seg) ? seg[i] : seg
      for (let k = 0; k <= sides; k++) {
        const ang = (k / sides) * Math.PI * 2
        const n = N.clone().multiplyScalar(Math.cos(ang)).addScaledVector(B, Math.sin(ang))
        const p = pts[i].clone().addScaledVector(n, r)
        this.pos.push(p.x, p.y, p.z)
        this.nor.push(n.x, n.y, n.z)
        this.uv.push(acc, k / sides)
        this.col.push(part / 10, across[0] + (total > 0 ? acc / total : 0) * (across[1] - across[0]), 0)
        this.seg.push(sg)
        this.box.push(0, 0, 0)
        this.half.push(0, 0, 0)
      }
    }
    const row = sides + 1
    for (let i = 0; i < pts.length - 1; i++) {
      for (let k = 0; k < sides; k++) {
        const a = base + i * row + k
        const c = a + row
        // 绕向朝外（T × 环的切向 = 外法线）
        this.idx.push(a, a + 1, c, a + 1, c + 1, c)
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('aSeg', new THREE.Float32BufferAttribute(this.seg, 1))
    g.setAttribute('aBox', new THREE.Float32BufferAttribute(this.box, 3))
    g.setAttribute('aHalf', new THREE.Float32BufferAttribute(this.half, 3))
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    g.computeBoundingBox()
    return g
  }
}

/** 一个有朝向的盒子：中心、三根单位轴、半尺寸 */
export interface SegBox {
  c: THREE.Vector3
  ax: THREE.Vector3
  ay: THREE.Vector3
  az: THREE.Vector3
  h: THREE.Vector3
}

/** 碰撞体：每段一串盒子（只要位置和索引），记下每段的顶点范围 */
export class ColliderBuilder {
  pos: number[] = []
  idx: number[] = []
  /** 第 i 段的顶点 [起, 止) */
  ranges: [number, number][] = []
  /** 第 i 段的盒子（判断“人还在不在它里面”用） */
  boxes: SegBox[][] = []
  /** 第 i 段里栏杆的顶点范围（只拦身子，见 Queries.mask 的值 2） */
  rails: [number, number][][] = []
  private cur = -1

  get count(): number {
    return this.pos.length / 3
  }

  begin(seg: number): void {
    while (this.ranges.length <= seg) this.ranges.push([this.count, this.count])
    this.cur = seg
    this.ranges[seg][0] = this.count
  }

  end(): void {
    if (this.cur >= 0) this.ranges[this.cur][1] = this.count
    this.cur = -1
  }

  box(c: THREE.Vector3, ax: THREE.Vector3, ay: THREE.Vector3, az: THREE.Vector3, hx: number, hy: number, hz: number, rail = false): void {
    const base = this.count
    if (this.cur >= 0) {
      while (this.boxes.length <= this.cur) this.boxes.push([])
      while (this.rails.length <= this.cur) this.rails.push([])
      if (rail) this.rails[this.cur].push([base, base + 8])
      else this.boxes[this.cur].push({ c: c.clone(), ax: ax.clone(), ay: ay.clone(), az: az.clone(), h: new THREE.Vector3(hx, hy, hz) })
    }
    for (let i = 0; i < 8; i++) {
      const sx = i & 1 ? 1 : -1
      const sy = i & 2 ? 1 : -1
      const sz = i & 4 ? 1 : -1
      this.pos.push(
        c.x + ax.x * sx * hx + ay.x * sy * hy + az.x * sz * hz,
        c.y + ax.y * sx * hx + ay.y * sy * hy + az.y * sz * hz,
        c.z + ax.z * sx * hx + ay.z * sy * hy + az.z * sz * hz,
      )
    }
    // 12 个三角形，一律朝外（ax、ay、az 是右手系）。盒子是闭合的，单面才分得清“贴着面”和“钻进了盒里”——
    // 攀爬找面时，钻到面背后会被当成陷进了山体
    const q = [
      [0, 1, 3, 2],
      [4, 6, 7, 5],
      [0, 4, 5, 1],
      [2, 3, 7, 6],
      [0, 2, 6, 4],
      [1, 5, 7, 3],
    ]
    for (const [a, b, c2, d] of q) this.idx.push(base + a, base + c2, base + b, base + a, base + d, base + c2)
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1))
    return g
  }
}

// ───────────────────────────── 炭稿：一道道朝着镜头的细带 ─────────────────────────────

/**
 * 炭线：每一小截是一条朝镜头展开的细带（顶点着色器里按视线方向展开，所以从哪边看都是一道线）。
 * 每一截属于一段（那一段上了墨，这一截就褪掉）。
 */
export class CharcoalBuilder {
  pos: number[] = []
  tan: number[] = []
  side: number[] = []
  uv: number[] = []
  seg: number[] = []
  wid: number[] = []
  idx: number[] = []

  get count(): number {
    return this.pos.length / 3
  }

  /**
   * 一截折线。width 是线宽（米，近处）；weight 是浓淡 0..1（写进 uv.y 之外的 wid.y）；
   * u0 是这一截起点的“沿线米数”（颗粒连得上）。
   */
  line(pts: THREE.Vector3[], seg: number, width: number, weight: number, u0 = 0): number {
    let u = u0
    const base = this.count
    for (let i = 0; i < pts.length; i++) {
      if (i) u += pts[i].distanceTo(pts[i - 1])
      const a = pts[Math.max(0, i - 1)]
      const b = pts[Math.min(pts.length - 1, i + 1)]
      const t = b.clone().sub(a).normalize()
      for (const sd of [-1, 1]) {
        this.pos.push(pts[i].x, pts[i].y, pts[i].z)
        this.tan.push(t.x, t.y, t.z)
        this.side.push(sd)
        this.uv.push(u, sd < 0 ? 0 : 1)
        this.seg.push(seg)
        this.wid.push(width, weight)
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const j = base + i * 2
      this.idx.push(j, j + 1, j + 2, j + 1, j + 3, j + 2)
    }
    return u
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.tan, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(this.side, 1))
    g.setAttribute('aSeg', new THREE.Float32BufferAttribute(this.seg, 1))
    g.setAttribute('aWid', new THREE.Float32BufferAttribute(this.wid, 2))
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    return g
  }
}

// ───────────────────────────── 栈道：板、桩、绳、炭稿、碰撞 ─────────────────────────────

const UP = new THREE.Vector3(0, 1, 0)

export interface StructureGeometry {
  ink: THREE.BufferGeometry
  charcoal: THREE.BufferGeometry
  collider: THREE.BufferGeometry
  /** 每段碰撞体的顶点范围（相对于 collider 自己） */
  ranges: [number, number][]
  /** 每段碰撞体的盒子（踏板；栏杆不在里面） */
  boxes: SegBox[][]
  /** 每段里栏杆的顶点范围 */
  rails: [number, number][][]
}

/** 栈道：每块踏板一段。板下一根插进崖里的横木，外沿隔几块一根桩，桩顶拉一道绳 */
export function buildPlankRoad(legs: Plank[][], rand: () => number, heightAt: (x: number, z: number) => number): StructureGeometry {
  const ink = new InkBuilder()
  const col = new ColliderBuilder()
  const ch = new CharcoalBuilder()
  // 外道的短柱落在这一段起头（转角平台）的高度上
  const lane0Y = (leg: Plank[]) => leg[0].y
  const legOf = (p: Plank) => legs[p.leg - legs[0][0].leg] ?? legs[0]

  for (const leg of legs) {
    let prevPost: THREE.Vector3 | null = null
    let uOuter = 0
    let uInner = 0
    let uRope = 0
    for (let i = 0; i < leg.length; i++) {
      const p = leg[i]
      const { T, O } = p
      const inner = p.out
      const outer = p.out + p.width
      const mid = (inner + outer) / 2
      // 板：沿走向略短一点（板缝）；每块的长短、厚薄、外沿的进出都差一点，手工的
      const jitter = (rand() - 0.5) * 0.06
      const run = p.run * (p.flat ? 0.9 : 0.84)
      const thick = 0.075 + rand() * 0.02
      const c = p.wall.clone().addScaledVector(O, mid + jitter * 0.5).setY(p.y - thick / 2)
      // 局部轴：x 朝外（从崖到外沿，上墨时那一笔就这么甩出去），y 朝上，z 沿走向
      const ax = O.clone()
      const tilt = (rand() - 0.5) * 0.03
      const ay = UP.clone().addScaledVector(T, tilt).normalize()
      const az = new THREE.Vector3().crossVectors(ax, ay).normalize()
      const halfW = (outer - inner) / 2 + jitter * 0.5
      ink.boxPart(c, ax, ay, az, halfW, thick / 2, run / 2, P_TREAD, p.seg, [inner / (outer + 0.001), 1])
      // 横木：从崖里伸出来托着板（两头露一点）。外道（外挑一个板宽、与下面的平台并排）的板：
      // 横木只托着这块板，内头一根短柱立在下面平台的高度上
      const beamY = p.y - thick - 0.05
      const ground = (off: number) => {
        const q = p.wall.clone().addScaledVector(O, off)
        return heightAt(q.x, q.z)
      }
      if (inner > 0.3) {
        if (i % 2 === 0 || p.flat) {
          const a = p.wall.clone().addScaledVector(O, inner - 0.12).setY(beamY)
          const e = p.wall.clone().addScaledVector(O, outer + 0.12).setY(beamY)
          ink.beam(a, e, 0.085, 0.09, UP, P_BEAM, p.seg, [-0.1, 1])
          const foot = Math.max(lane0Y(legOf(p)) - 0.15, ground(inner))
          if (beamY - foot > 0.25) {
            const top = p.wall.clone().addScaledVector(O, inner - 0.06).setY(beamY + 0.02)
            ink.beam(top.clone().setY(foot), top, 0.07, 0.07, O, P_POST, p.seg, [0, 1])
          }
        }
      } else {
        if (i % 2 === 0 || p.flat) {
          const a = p.wall.clone().addScaledVector(O, -0.3).setY(beamY)
          const e = p.wall.clone().addScaledVector(O, outer + 0.12).setY(beamY)
          ink.beam(a, e, 0.085, 0.09, UP, P_BEAM, p.seg, [-0.1, 1])
        }
        // 斜撑：隔几块一根，从横木外头斜插回崖里。离地近的（板下一米多就是坡）不要
        const sy = beamY - 1.05
        if (i % 6 === 3 && !p.flat && ground(outer * 0.5) < sy - 0.2) {
          const a = p.wall.clone().addScaledVector(O, outer - 0.1).setY(beamY - 0.03)
          const e = p.wall.clone().addScaledVector(O, -0.15).setY(sy)
          ink.beam(a, e, 0.06, 0.06, T, P_STRUT, p.seg, [0.2, 1])
        }
      }
      // 桩与绳
      if (p.post) {
        const base = p.wall.clone().addScaledVector(O, outer - 0.06).setY(p.y - 0.12)
        const top = base.clone().setY(p.y + 0.98 + (rand() - 0.5) * 0.06)
        ink.beam(base, top, 0.065, 0.065, O, P_POST, p.seg, [0, 1])
        // 桩脚一道绑绳
        ink.tube([base.clone().setY(p.y + 0.02), base.clone().setY(p.y + 0.1)], 0.05, 6, P_TIE, p.seg)
        if (prevPost) {
          // 一道略垂的绳
          const a = prevPost
          const e = top.clone().setY(top.y - 0.06)
          const sag = Math.min(0.12, a.distanceTo(e) * 0.06)
          const pts: THREE.Vector3[] = []
          for (let k = 0; k <= 6; k++) {
            const f = k / 6
            pts.push(a.clone().lerp(e, f).setY(a.y + (e.y - a.y) * f - sag * 4 * f * (1 - f)))
          }
          ink.tube(pts, 0.017, 4, P_ROPE, p.seg)
          // 绑绳比桩粗一圈才露得出来（桩半宽 0.033）
          ink.tube([top.clone().setY(top.y - 0.14), top.clone().setY(top.y - 0.02)], 0.05, 6, P_TIE, p.seg)
          // 炭稿里的绳
          uRope = ch.line(pts, p.seg, 0.035, 0.45, uRope)
        }
        prevPost = top.clone().setY(top.y - 0.06)
        // 炭稿里的桩：一道竖线
        ch.line([base.clone().setY(p.y - 0.05), top], p.seg, 0.04, 0.6)
      } else if (!p.railOut) prevPost = null

      // —— 碰撞：踏板（稍长，接得上下一块），栏 ——
      col.begin(p.seg)
      {
        // 沿走向的半长：够到前后两块板面中线的一半（崖线拐弯处外道的板会散开一点，脚下不留空当）
        const dc = (q: Plank | undefined) => (q ? q.wall.clone().addScaledVector(q.O, mid).setY(0).distanceTo(p.wall.clone().addScaledVector(O, mid).setY(0)) : 0)
        const cRun = Math.max(p.run / 2, dc(leg[i - 1]) / 2, dc(leg[i + 1]) / 2) + 0.05
        // 贴崖的板，碰撞往崖里多伸 0.35 米：崖面往后仰时，脚边板与岩之间那道缝踩不空
        const cIn = inner < 0.3 ? inner - 0.35 : inner
        const cc = p.wall.clone().addScaledVector(O, (outer + cIn) / 2).setY(p.y - 0.06)
        col.box(cc, ax, UP, az, (outer - cIn) / 2 + 0.02, 0.06, cRun)
        // 外沿一道 0.95 米的栏（不画出来，只为走在上面不失足）。栏顺着前后两块板的板沿连成折线：
        // 板沿往里收（外道并回崖边）的那一截，一块块的短栏不会错成锯齿、把人卡在齿缝里
        const railSeg = (a: THREE.Vector3, b: THREE.Vector3) => {
          const d = b.clone().sub(a).setY(0)
          const len = d.length()
          if (len < 0.01) return
          d.multiplyScalar(1 / len)
          const c = a.clone().lerp(b, 0.5).setY(p.y + 0.45)
          col.box(c, new THREE.Vector3(d.z, 0, -d.x), UP, d, 0.04, 0.5, len / 2 + 0.03, true)
        }
        const railLine = (edge: (q: Plank) => THREE.Vector3, has: (q: Plank) => boolean) => {
          const e0 = edge(p)
          const prev = leg[i - 1]
          const next = leg[i + 1]
          railSeg(prev && has(prev) ? edge(prev).lerp(e0, 0.5) : e0.clone().addScaledVector(T, -cRun), e0)
          railSeg(e0, next && has(next) ? edge(next).lerp(e0, 0.5) : e0.clone().addScaledVector(T, cRun))
        }
        if (p.railOut) {
          railLine(
            (q) => q.wall.clone().addScaledVector(q.O, q.out + q.width - 0.03).setY(0),
            (q) => q.railOut,
          )
        }
        // 外挑出去的板：内沿也拦一道，免得从里侧掉回下面那一跑
        if (p.railIn) {
          railLine(
            (q) => q.wall.clone().addScaledVector(q.O, q.out + 0.03).setY(0),
            (q) => q.railIn,
          )
        }
        // 平台尽头再拦一道
        if (p.endRail) {
          // 拦在走向的前头（az 未必与走向同向）
          const ahead = az.dot(T) >= 0 ? cRun : -cRun
          const ec = p.wall.clone().addScaledVector(O, mid).addScaledVector(az, ahead).setY(p.y + 0.45)
          col.box(ec, ax, UP, az, (outer - inner) / 2 + 0.04, 0.5, 0.04, true)
        }
      }
      col.end()

      // —— 炭稿：内沿、外沿两道顺着坡的线，每块板一道横线 ——
      const prev = leg[Math.max(0, i - 1)]
      const next = leg[Math.min(leg.length - 1, i + 1)]
      const edgeAt = (q: Plank, off: number) => q.wall.clone().addScaledVector(q.O, off).setY(q.y + 0.01)
      const ea = edgeAt(p, outer).lerp(edgeAt(prev, prev.out + prev.width), i ? 0.5 : 0)
      const eb = edgeAt(p, outer).lerp(edgeAt(next, next.out + next.width), i < leg.length - 1 ? 0.5 : 0)
      uOuter = ch.line([ea, eb], p.seg, 0.05, 0.85, uOuter)
      const ia = edgeAt(p, inner + 0.04).lerp(edgeAt(prev, prev.out + 0.04), i ? 0.5 : 0)
      const ib = edgeAt(p, inner + 0.04).lerp(edgeAt(next, next.out + 0.04), i < leg.length - 1 ? 0.5 : 0)
      uInner = ch.line([ia, ib], p.seg, 0.04, 0.5, uInner)
      ch.line([edgeAt(p, inner + 0.08), edgeAt(p, outer - 0.02)], p.seg, 0.035, 0.42)
    }
  }
  return { ink: ink.build(), charcoal: ch.build(), collider: col.build(), ranges: col.ranges, boxes: col.boxes, rails: col.rails }
}

/**
 * 起笔：一团炭（上了墨就是一团墨）。贴在地上的一片圆，顶点按地形的准确高度放。
 * uv = 圆里的坐标（-1..1），着色器里画成一个边上毛毛的、颗粒的墨团。
 */
export function buildBlot(heightAt: (x: number, z: number) => number, center: THREE.Vector3, radius: number, yaw: number): THREE.BufferGeometry {
  const rings = 6
  const sides = 28
  const pos: number[] = []
  const nor: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  for (let r = 0; r <= rings; r++) {
    const f = r / rings
    const n = r === 0 ? 1 : sides
    for (let k = 0; k < n; k++) {
      const a = (k / sides) * Math.PI * 2
      const lx = Math.cos(a) * f
      const lz = Math.sin(a) * f
      // 墨团略长：顺着笔势拉开一点
      const wx = lx * radius * 1.35
      const wz = lz * radius
      const x = center.x + wx * cy + wz * sy
      const z = center.z - wx * sy + wz * cy
      pos.push(x, exactHeight(heightAt, x, z) + 0.04, z)
      nor.push(0, 1, 0)
      uv.push(lx, lz)
    }
  }
  for (let k = 0; k < sides; k++) idx.push(0, 1 + ((k + 1) % sides), 1 + k)
  for (let r = 1; r < rings; r++) {
    const a0 = 1 + (r - 1) * sides
    const b0 = 1 + r * sides
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides
      idx.push(a0 + k, a0 + k1, b0 + k, a0 + k1, b0 + k1, b0 + k)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeBoundingSphere()
  return g
}

// ───────────────────────────── 材质 ─────────────────────────────

/** 每段上墨时刻的小纹理：一行，每段一个像素（R = 上墨的游戏时刻；没上墨 = NOT_INKED） */
export const NOT_INKED = 1e9
export function makeInkTimes(count: number): { tex: THREE.DataTexture; data: Float32Array } {
  const w = Math.max(1, count)
  const data = new Float32Array(w).fill(NOT_INKED)
  const tex = new THREE.DataTexture(data, w, 1, THREE.RedFormat, THREE.FloatType)
  tex.minFilter = THREE.NearestFilter
  tex.magFilter = THREE.NearestFilter
  tex.needsUpdate = true
  return { tex, data }
}

const INK_VERT = /* glsl */ `
in float aSeg;
in vec3 aBox;
in vec3 aHalf;
out float vSeg;
out vec3 vBox;
out vec3 vHalf;
void vertLocal(inout vec3 p, inout vec3 n) {
  vSeg = aSeg;
  vBox = aBox;
  vHalf = aHalf;
}
`

/**
 * 墨：上墨的时序（age = 现在 − 这一段上墨的时刻）
 *   0 – 0.16 秒   一笔湿黑从崖里甩出来（横向进度 across 从 0 到 1），笔头最浓
 *   0.08 – 0.6    水墨漫进来：整块是湿的淡墨，边上积一圈更深的湿痕
 *   0.5 – 2.0     干：湿墨褪成木色，湿痕收成一道细细的干边
 *   2.0 – 4.0     罩色：赭石（有了才有，layPigment 自己看晕到没有）慢慢上来
 * 桩是一笔往下点的“点”，绳顺着长度画过去。
 */
const INK_FRAG = /* glsl */ `
${PROPS_FRAG}
in float vSeg;
in vec3 vBox;
in vec3 vHalf;
uniform sampler2D uInkT;

/** 这个像素离它所在那一面的边多远（米）：三根轴上离面边的距离取中间那个 */
float faceEdge() {
  vec3 e = (1.0 - abs(vBox)) * vHalf;
  return e.x + e.y + e.z - min(e.x, min(e.y, e.z)) - max(e.x, max(e.y, e.z));
}

vec3 timberDry(vec3 N, float lit, float grainScale) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit + (tnoise(vUv * vec2(0.6, 4.0) + vSeg * 0.37) - 0.5) * 0.14);
  vec3 col = inkWash(mix(0.46, 0.82, t));
  float grain = smoothstep(0.6, 0.8, tnoise(vec2(vUv.x * 0.9 + vSeg * 1.7, vUv.y * 16.0 * grainScale)));
  float near = 1.0 - smoothstep(0.02, 0.06, pixelSize());
  return mix(col, INK_WARM, grain * near * 0.32);
}

void paint(inout vec3 col, inout float line, vec3 N) {
  float t0 = texelFetch(uInkT, ivec2(int(vSeg + 0.5), 0), 0).r;
  float age = uTime - t0;
  if (age < 0.0) discard;
  int part = partId();
  float across = vColor.g;
  // 各部件的出场：板先甩出来，横木跟着，桩最后往下一点；绳顺着拉过去
  float delay = part == ${P_BEAM} ? 0.04 : part == ${P_STRUT} ? 0.1 : part == ${P_POST} ? 0.12 : part == ${P_TIE} ? 0.22 : part == ${P_ROPE} ? 0.16 : 0.0;
  float dur = part == ${P_ROPE} ? 0.3 : part == ${P_POST} ? 0.12 : 0.16;
  float a = age - delay;
  if (a < 0.0) discard;
  float prog = part == ${P_POST} ? 1.0 - (vBox.y * 0.5 + 0.5) : across;
  float head = smoothstep(0.0, dur, a) * 1.1 - 0.04;
  // 笔头的边不齐：一点飞白
  float rag = (tnoise(vec2(vUv.y * 9.0 + vSeg, vSeg * 3.1)) - 0.5) * 0.08;
  if (prog > head + rag) discard;

  vec3 wp = vWorldPos;
  float lit = paintLit(N);
  float tt = washRamp(lit);
  vec3 dry;
  if (part == ${P_ROPE} || part == ${P_TIE}) {
    // 绳：淡墨，绑绳略深；有了朱砂，绑绳点一点朱红
    dry = inkWash(part == ${P_TIE} ? mix(0.22, 0.45, tt) : mix(0.3, 0.55, tt));
  } else if (part == ${P_POST}) {
    dry = timberDry(N, lit, 0.5);
  } else {
    dry = timberDry(N, lit, 1.0);
  }

  // 笔头：刚甩到的那一截最浓
  float tip = 1.0 - smoothstep(0.0, 0.18, head - prog);
  float fresh = 1.0 - smoothstep(0.08, 0.6, a);
  // 湿：漫进来之后整块是湿的淡墨，越来越干
  float wet = 1.0 - smoothstep(0.45, 2.0, a);
  float e = faceEdge();
  float hasBox = step(0.001, vHalf.x);
  // 湿痕：贴着面的边，湿的时候宽而深，干了收成一道细边
  float rimW = mix(0.018, 0.05, wet);
  float rim = hasBox * (1.0 - smoothstep(rimW * 0.4, rimW, e));
  vec3 wetCol = mix(inkWash(0.32), INK_WARM, 0.25);
  col = mix(dry, wetCol, wet * 0.85);
  col = mix(col, INK, rim * mix(0.32, 0.8, wet));
  col = mix(col, INK, max(fresh, tip * (1.0 - smoothstep(0.1, 0.4, a))) * 0.92);

  // 罩色：干透一会儿以后
  float colorIn = smoothstep(2.0, 4.0, a);
  if (part == ${P_ROPE}) {
    col = layPigment(col, mix(C_OCHRE_DEEP, C_OCHRE_PALE, tt), 0.28 * colorIn, PIG_OCHRE, wp);
  } else if (part == ${P_TIE}) {
    col = layPigment(col, mix(C_CINNABAR * 0.75, C_CINNABAR, tt), 0.85 * colorIn, PIG_RED, wp);
  } else {
    col = layPigment(col, mix(C_OCHRE_DEEP, C_OCHRE, 0.3 + 0.6 * tt), 0.55 * colorIn, PIG_OCHRE, wp);
    col = mix(col, col * (1.0 - 0.18 * rim), colorIn);
  }
  col = granulate(col, wp, distance(wp, uCamPos));
  line = 1.0;
  lbLineN = N;
}
`

export function makeInkMaterial(name: string, inkTex: THREE.Texture, id: number): THREE.ShaderMaterial {
  return makePaintMaterial({
    name,
    id,
    vertexColors: true,
    vertex: INK_VERT,
    fragment: INK_FRAG,
    uniforms: { uInkT: { value: inkTex } },
    alphaTest: true,
  })
}

const CHAR_VERT = /* glsl */ `
in float aSide;
in float aSeg;
in vec2 aWid;
out float vSeg;
out float vWeight;
out float vPx;
uniform float uPx;
uniform float uSketchPulse;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  // 朝镜头展开：线的方向 × 视线方向
  vec3 t = normalize(wn);
  vec3 vdir = normalize(wp - uCamPos);
  vec3 sd = cross(t, vdir);
  float l = length(sd);
  sd = l > 1e-4 ? sd / l : vec3(0.0, 1.0, 0.0);
  float dist = distance(wp, uCamPos);
  // 近处按米，远了不细过一个多像素（炭线远看也得在）
  float px = dist * uPx;
  float w = max(aWid.x, px * (1.15 + uSketchPulse * 1.6)) * (1.0 + uSketchPulse * 0.6);
  wp += sd * aSide * w * 0.5;
  vSeg = aSeg;
  vWeight = aWid.y;
  vPx = px;
}
`

/**
 * 炭稿：柳炭在绢上擦过的线——淡灰、颗粒、一截截断续；白天几乎要细看才看得出，夜里是银线。
 * uSketchPulse：提笔时整卷的炭稿像灯箱一样亮一下（银白）。
 */
const CHAR_FRAG = /* glsl */ `
in float vSeg;
in float vWeight;
in float vPx;
uniform sampler2D uInkT;
uniform float uSketchPulse;
uniform float uSketchFade;

vec4 stroke() {
  float t0 = texelFetch(uInkT, ivec2(int(vSeg + 0.5), 0), 0).r;
  float inked = smoothstep(0.02, 0.35, uTime - t0);
  if (inked >= 1.0) return vec4(0.0);
  // 遮挡自己比，留一点余量：线贴着崖、贴着地，崖面稍微鼓一点也不该把它吃掉
  if (vViewZ - sceneViewZ() > 0.12 + vViewZ * 0.004) return vec4(0.0);
  float u = vUv.x;
  float across = abs(vUv.y - 0.5) * 2.0;
  // 颗粒的疏密跟着像素大小走：远了不闪
  float k = 1.0 / max(1.0, vPx * 14.0);
  float grain = tnoise(vec2(u * 11.0 * k, vSeg * 0.13 + vUv.y * 1.7));
  float dots = smoothstep(0.28, 0.62, grain);
  // 一截一截：炭条在绢纹上时轻时重
  float press = 0.55 + 0.45 * smoothstep(0.25, 0.75, tnoise(vec2(u * 0.9 + 3.1, vSeg * 0.07)));
  float edge = 1.0 - smoothstep(0.35, 1.0, across);
  // 夜里：银线，略亮略实；一缕慢慢沿线走过去的微光，让人在远处也能注意到
  float n = uNight;
  float shimmer = 0.85 + 0.15 * sin(u * 0.35 - uTime * 0.6 + vSeg * 0.01);
  float a = vWeight * edge * press * mix(0.18 + 0.82 * dots, 0.45 + 0.55 * dots, n);
  a *= mix(0.42, 0.78 * shimmer, n);
  vec3 day = mix(INK, SILK, 0.42);
  vec3 col = mix(day, C_SILVER, n);
  // 提笔：灯箱
  col = mix(col, mix(C_WHITE, C_SILVER, n), uSketchPulse);
  a = mix(a, min(1.0, vWeight * edge * (0.75 + 0.25 * dots) * 1.2), uSketchPulse);
  a *= (1.0 - inked) * uSketchFade;
  return vec4(col, a);
}
`

export function makeCharcoalMaterial(name: string, inkTex: THREE.Texture, pulse: { value: number }, px: { value: number }): THREE.ShaderMaterial {
  return makeStrokeMaterial({
    name,
    vertex: CHAR_VERT,
    fragment: CHAR_FRAG,
    uniforms: { uInkT: { value: inkTex }, uSketchPulse: pulse, uPx: px, uSketchFade: { value: 1 } },
    night: false,
    depthTest: false,
  })
}

/**
 * 起笔的那一团：没上墨时是一团炭（擦得重的地方颗粒密，边上散开），上了墨就是一团浓墨、边上有飞白。
 * uInk = 这一处上墨的游戏时刻（NOT_INKED = 还没有）。夜里炭是银的，墨按夜色换成线色。
 */
const BLOT_FRAG = /* glsl */ `
uniform float uInk;
uniform float uSketchPulse;
uniform float uSketchFade;
vec4 stroke() {
  vec2 q = vUv;
  float r = length(q);
  float ang = atan(q.y, q.x);
  // 边是毛的：几瓣往外鼓，笔势的那一头（+x）拖出去一点
  float rag = (tnoise(vec2(ang * 2.2, 3.7)) - 0.5) * 0.34 + (tnoise(vec2(ang * 7.0, 9.1)) - 0.5) * 0.14;
  float edge = 0.78 + rag + 0.12 * smoothstep(0.2, 1.0, q.x);
  if (r > edge + 0.05) return vec4(0.0);
  float body = 1.0 - smoothstep(edge - 0.22, edge, r);
  float grain = tnoise(q * 9.0 + 4.1);
  float dots = smoothstep(0.3, 0.65, grain);
  float n = uNight;
  // 炭：中间擦得重，往外散成一粒粒
  float heavy = 1.0 - smoothstep(0.0, 0.85, r);
  float a = body * mix(0.25 + 0.75 * dots, 1.0, heavy * 0.55) * mix(0.5, 0.82, n) * 0.9;
  vec3 col = mix(mix(INK, SILK, 0.42), C_SILVER, n);
  col = mix(col, mix(C_WHITE, C_SILVER, n), uSketchPulse);
  a = mix(a, min(1.0, body * (0.7 + 0.3 * dots) * 1.1), uSketchPulse);
  // 墨：落下去先是一团湿亮的浓墨，往外洇一圈，然后干成带飞白的一团
  float age = uTime - uInk;
  if (age >= 0.0) {
    float spread = smoothstep(0.0, 0.5, age);
    float inkEdge = edge * mix(0.55, 1.0, spread);
    float ib = 1.0 - smoothstep(inkEdge - 0.1, inkEdge, r);
    float dry = smoothstep(0.6, 2.4, age);
    // 干了以后：笔肚里的几道飞白
    float fb = smoothstep(0.55, 0.75, tnoise(vec2(q.x * 2.0, q.y * 14.0) + 1.3)) * smoothstep(0.1, 0.6, r) * dry;
    vec3 ink = mix(INK, lbNight(INK), n);
    float ia = ib * (1.0 - fb * 0.8);
    col = mix(col, ink, ia);
    a = max(a * (1.0 - ib), ia * 0.96);
  }
  return vec4(col, a * uSketchFade);
}
`

export function makeBlotMaterial(name: string, pulse: { value: number }): THREE.ShaderMaterial {
  return makeStrokeMaterial({
    name,
    fragment: BLOT_FRAG,
    uniforms: { uInk: { value: NOT_INKED }, uSketchPulse: pulse, uSketchFade: { value: 1 } },
    night: false,
  })
}

// ───────────────────────────── 卷首的笔 ─────────────────────────────

export const P_REST = 0
export const P_HANDLE = 1
export const P_TIP = 2
export const P_FERRULE = 3

/** 笔：竹管、笔斗、笔头。沿 +X 放，笔头在 +X 那头，原点在笔管中段 */
export function addBrush(b: Builder, m: THREE.Matrix4): void {
  const L = 0.27
  // 竹管：细长，尾端略收
  const tubeM = new THREE.Matrix4().makeRotationZ(-Math.PI / 2).premultiply(m)
  lathe(b, [[0.0, -L / 2], [0.0045, -L / 2], [0.0058, -L / 2 + 0.01], [0.0062, L / 2 - 0.03], [0.0062, L / 2 - 0.028]], 8, tubeM, P_HANDLE)
  // 笔斗：略粗一截
  lathe(b, [[0.0062, L / 2 - 0.03], [0.0082, L / 2 - 0.028], [0.0085, L / 2 - 0.008], [0.0075, L / 2]], 8, tubeM, P_FERRULE)
  // 笔头：湿的，收成尖
  lathe(b, [[0.0075, L / 2], [0.0095, L / 2 + 0.012], [0.0082, L / 2 + 0.03], [0.004, L / 2 + 0.05], [0.0, L / 2 + 0.062]], 8, tubeM, P_TIP)
}

/** 笔山：三座小峰（中间高），竖着一片，边缘圆一点；笔横在两个山坳上。原点在底面中心，长边沿 X */
export function buildBrushRest(): { geo: THREE.BufferGeometry; brushAt: THREE.Matrix4 } {
  const b = new Builder()
  const shape = new THREE.Shape()
  const W = 0.12
  // 轮廓：从左下角起，三座峰
  const peaks: [number, number][] = [
    [-W, 0],
    [-W, 0.03],
    [-0.085, 0.07],
    [-0.062, 0.05],
    [-0.04, 0.048],
    [-0.012, 0.11],
    [0.008, 0.122],
    [0.03, 0.08],
    [0.045, 0.05],
    [0.068, 0.052],
    [0.09, 0.075],
    [W, 0.035],
    [W, 0],
  ]
  shape.moveTo(peaks[0][0], peaks[0][1])
  for (let i = 1; i < peaks.length; i++) {
    const [x, y] = peaks[i]
    const [px, py] = peaks[i - 1]
    shape.quadraticCurveTo(px + (x - px) * 0.5 + (y > py ? -0.004 : 0.004), py + (y - py) * 0.5 + 0.006, x, y)
  }
  shape.lineTo(peaks[0][0], peaks[0][1])
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 2, curveSegments: 4 })
  geo.translate(0, 0, -0.015)
  geo.computeVertexNormals()
  b.add(geo, null, [P_REST / 10, 0, 0])
  geo.dispose()
  const restIndexCount = b.idx.length
  // 笔：横在左边两个山坳上（-0.05、0.045 两处，高约 0.05），稍斜
  const brushAt = new THREE.Matrix4().compose(new THREE.Vector3(0.0, 0.062, 0.0), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.12, 0.04)), new THREE.Vector3(1, 1, 1))
  addBrush(b, brushAt)
  const out = b.build()
  // 只画笔山（笔提走以后）：画到这里为止
  out.userData.restIndexCount = restIndexCount
  return { geo: out, brushAt }
}

/** 单独一支笔（挂在旅人腰上的那支） */
export function buildBrushOnly(): THREE.BufferGeometry {
  const b = new Builder()
  addBrush(b, new THREE.Matrix4())
  return b.build()
}

const BRUSH_FRAG = /* glsl */ `
${PROPS_FRAG}
uniform float uBrushWet;
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  vec3 wp = vWorldPos;
  float lit = paintLit(N);
  float t = washRamp(lit);
  line = 1.0;
  if (part == ${P_REST}) {
    // 笔山：一块小小的灵璧石，淡墨分阴阳，峰头一点石青
    col = inkWash(mix(0.34, 0.66, t));
    float tip = smoothstep(0.06, 0.11, vLocalPos.y);
    col = layPigment(col, mix(C_AZURITE_DEEP, C_AZURITE, t), 0.4 * tip, PIG_BLUE, wp);
  } else if (part == ${P_HANDLE}) {
    // 竹管：淡赭，几道竹节
    col = inkWash(mix(0.6, 0.86, t));
    col = layPigment(col, mix(C_OCHRE, C_OCHRE_PALE, t), 0.45, PIG_OCHRE, wp);
    lbLineN = vec3(0.0, 1.0, 0.0);
  } else if (part == ${P_FERRULE}) {
    col = inkWash(mix(0.22, 0.42, t));
  } else {
    // 笔头：浓墨，湿的时候有一点亮
    col = mix(INK, inkWash(0.3), smoothstep(0.7, 0.95, lit) * uBrushWet * 0.6);
    lbLineN = vec3(0.0, 1.0, 0.0);
  }
}
`

export function makeBrushMaterial(name: string): THREE.ShaderMaterial {
  return makePaintMaterial({ name, id: 152, vertexColors: true, fragment: BRUSH_FRAG, uniforms: { uBrushWet: { value: 1 } } })
}
