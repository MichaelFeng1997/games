// 过场的机位。全部是“画”的构图：主体放在三分处，留出天和水；镜头不贴着山。
// 坐标都是手调的，另有一个按地形抬高的保险，免得钻进山里。

import * as THREE from 'three'
import { clamp } from '../core/math'
import type { Game, PigmentSite } from '../core/types'
import { SITE_SPOTS } from '../props/sites'

export interface View {
  pos: THREE.Vector3
  target: THREE.Vector3
  fov?: number
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

export function view(pos: [number, number, number], target: [number, number, number], fov?: number): View {
  return { pos: v(...pos), target: v(...target), fov }
}

/** 镜头至少离地这么高（沿途也查） */
function clearOf(g: Game, p: THREE.Vector3, margin: number): THREE.Vector3 {
  const h = g.world.heightAt(p.x, p.z)
  const w = g.world.waterLevelAt(p.x, p.z)
  const floor = Math.max(h, Number.isFinite(w) ? w : -Infinity) + margin
  if (p.y < floor) p.y = floor
  return p
}

/** 把一段直线运镜（a → b）沿途抬到地形之上：返回抬过的 b */
export function safeView(g: Game, vw: View, margin = 2.5): View {
  clearOf(g, vw.pos, margin)
  return vw
}

// ───────────────────────────── 开场 ─────────────────────────────

/** 卷首（新的一卷）：从南岸高处隔湖望主峰。标题就盖在这一幕上 */
export const TITLE_A = view([-64, 92, 336], [24, 46, -190], 46)
export const TITLE_B = view([-38, 86, 322], [26, 44, -190], 46)

export const INTRO = {
  /** 第一句：这卷山水，画师只勾了墨稿。——全景，慢慢平移 */
  a1: TITLE_A,
  a2: view([-30, 84, 318], [26, 42, -190], 46),
  /** 第二句：他在卷首点了一个小人——镜头落下来，旅人很小，在画的下沿 */
  b: view([-26, 25, 252], [8, 4, 176], 44),
  /** 第三句：颜料还在山里——隔湖望瀑布和主峰，丹岩的一点朱红在那儿 */
  c1: view([-6, 9, 64], [46, 34, -178], 34),
  c2: view([2, 10, 50], [46, 36, -178], 31),
}

/** 回来的人：标题盖在他上次停下的地方 */
export function returningTitle(g: Game, pos: THREE.Vector3, yaw: number): [View, View] {
  const fx = -Math.sin(yaw)
  const fz = -Math.cos(yaw)
  const sx = Math.cos(yaw)
  const sz = -Math.sin(yaw)
  const mk = (side: number): View => {
    const p = v(pos.x - fx * 34 + sx * side, pos.y + 18, pos.z - fz * 34 + sz * side)
    clearOf(g, p, 6)
    return { pos: p, target: v(pos.x + fx * 70, pos.y + 6, pos.z + fz * 70), fov: 46 }
  }
  return [mk(-6), mk(6)]
}

/**
 * 开场末了一拍：从旅人身后偏右一点，望最近的一缕颜色（石绿或赭石，还没研过的）。
 * 旅人在画的左下，那一缕在中间偏右；镜头不高，隔着湖望过去。没有可望的返回 null。
 */
export function wispBeat(g: Game, at: THREE.Vector3): { view: View; site: PigmentSite } | null {
  let best: PigmentSite | null = null
  let bd = Infinity
  for (const s of g.world.layout.pigments) {
    if ((s.id !== 'green' && s.id !== 'ochre') || g.pigments.has(s.id)) continue
    const d = Math.hypot(s.pos.x - at.x, s.pos.z - at.z)
    if (d < bd) {
      bd = d
      best = s
    }
  }
  if (!best || bd < 20) return null
  const dx = (best.pos.x - at.x) / bd
  const dz = (best.pos.z - at.z) / bd
  // 镜头的右手
  const rx = -dz
  const rz = dx
  const pos = v(at.x - dx * 6.2 + rx * 1.7, at.y + 2.3, at.z - dz * 6.2 + rz * 1.7)
  clearOf(g, pos, 1.5)
  // 注视点比那一缕偏左一点：那一缕落在画面中间偏右，旅人在左三分处
  const k = bd * 0.07
  const target = v(best.pos.x - rx * k, best.pos.y + 14, best.pos.z - rz * k)
  return { view: { pos, target, fov: 44 }, site: best }
}

// ───────────────────────────── 研色 ─────────────────────────────

/**
 * 研色时跪在哪儿：矿点摆好的跪处（研石前，面朝研石和矿），再往前挪到手正好落在研石上
 * （跪下时双手在身前 0.37 米处打圈）。没有摆法时：矿点前 0.5 米，面朝矿点。
 */
export function kneelSpot(g: Game, site: PigmentSite, from: THREE.Vector3): { pos: THREE.Vector3; yaw: number } {
  const sp = SITE_SPOTS[site.id]
  let fx: number
  let fz: number
  let pos: THREE.Vector3
  if (sp) {
    fx = -Math.sin(sp.kneelYaw)
    fz = -Math.cos(sp.kneelYaw)
    pos = sp.kneel.clone()
  } else {
    fx = site.pos.x - from.x
    fz = site.pos.z - from.z
    const l = Math.hypot(fx, fz) || 1
    fx /= l
    fz /= l
    pos = v(site.pos.x - fx * 0.5, site.pos.y, site.pos.z - fz * 0.5)
  }
  // 研石的前沿离脚 0.33 米
  const ahead = sight(g, _a.set(pos.x, pos.y + 0.12, pos.z), _b.set(pos.x + fx, pos.y + 0.12, pos.z + fz), 1.5)
  if (Number.isFinite(ahead)) {
    const step = clamp(ahead - 0.33, 0, 0.6)
    pos.x += fx * step
    pos.z += fz * step
  }
  pos.y = g.world.heightAt(pos.x, pos.z)
  return { pos, yaw: Math.atan2(-fx, -fz) }
}
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()

/**
 * 每个矿点的大景：镜头从旅人身后升起、往后退，望向颜色要漫过去的那一片。
 * dir：镜头看过去的水平方向（从镜头指向远处）；back/up：最终机位在旅人身后多远、多高；
 * look：远处的注视点离旅人多远、多高。
 */
interface WideSpec {
  dir: [number, number]
  /** 手定的机位与注视点（世界坐标；矿点不会动，跪处也定了）。给了就不按 dir/back/up 算 */
  abs?: [[number, number, number], [number, number, number]]
  /** 研完以后旅人转身望向、跟随相机交还时朝着的地方（x, z）；不给就是大景的注视点 */
  turnTo?: [number, number]
  back: number
  up: number
  look: number
  lookY: number
  fov: number
  side?: number
  /** 机位手调好了、不要自动避让（峰顶的结尾镜头） */
  fixed?: boolean
}

const WIDE: Record<string, WideSpec> = {
  // 苔岸：从西岸的山脚上望东北——石林在左，主峰在正中，石绿一层层爬上峰顶
  green: { dir: [0.62, -0.784], back: 52, up: 42, look: 254, lookY: 18, fov: 52, side: 4.6 },
  // 赭坡：从赭红的崖头往西望，隔湖是西岸，右边是主峰的东麓；颜色的边正渡过湖去
  ochre: { dir: [-0.851, -0.526], back: 60, up: 32, look: 263, lookY: -18, fov: 52, side: 0 },
  // 青崖：在石林之间往东南望，石峰一根根醒过来，一直到湖（湖水也上了石青）
  blue: { dir: [0.62, 0.78], back: 34, up: 24, look: 220, lookY: 8, fov: 52, side: -6 },
  // 丹岩：从潭东南的半空望回去——左下一丛枫（有了朱砂才红），当中是潭，一线瀑从丹岩上落进潭里，
  // 旅人小小的，在瀑布右边的石台上。上午的日头在镜头右后方，正照着岩面和潭水。研完他转身望潭和枫林
  red: { dir: [-0.12, 0.99], back: 30, up: 22, look: 240, lookY: 6, fov: 48, abs: [[73, 40, -112], [38, 29, -181]], turnTo: [12, -140] },
  // 主峰之巅：镜头在旅人右后上方（东北），越过他的背望整个山谷；金矿在研石北边，落在画的右下角
  gold: { dir: [-0.1173, 0.9931], back: 9.7, up: 8, look: 426, lookY: -172, fov: 54, side: -5.4, fixed: true },
}

export interface CeremonyShots {
  /** 近景前的一刀：比近景退后一点（从这里推近） */
  closeFrom: View
  close: View
  wide: View
  /** 研完旅人转身望向的地方（交还时跟随相机也朝这边） */
  look: THREE.Vector3
}

/** 研色的两个机位：近景（旅人跪下研色）→ 大景（颜色漫开） */
export function ceremonyShots(g: Game, site: PigmentSite, at: THREE.Vector3): CeremonyShots {
  const spec = WIDE[site.id] ?? WIDE.green
  let dx = spec.dir[0]
  let dz = spec.dir[1]
  const l = Math.hypot(dx, dz)
  dx /= l
  dz /= l
  // 侧向（镜头的右手）
  const sx = -dz
  const sz = dx
  const side = spec.side ?? 0
  
  // 近景：侧对着“旅人—矿石”这条线，两样都在画里（研色的手势侧面看最清楚）。
  // 镜头放在大景的反方向那一侧，升起来时不会从旅人头顶翻过去
  const ore = SITE_SPOTS[site.id]?.ore ?? site.pos
  let lx = ore.x - at.x
  let lz = ore.z - at.z
  let ll = Math.hypot(lx, lz)
  if (ll < 0.5) {
    lx = dx
    lz = dz
    ll = 1
  }
  lx /= ll
  lz /= ll
  let nx = -lz
  let nz = lx
  if (nx * dx + nz * dz > 0) {
    nx = -nx
    nz = -nz
  }
  const mx = at.x + lx * Math.min(ll, 2) * 0.5
  const mz = at.z + lz * Math.min(ll, 2) * 0.5
  // 机位：先试大景反方向的那一侧；那边贴着崖、要抬高好几米（丹岩的石台就是），或者望过去被挡，
  // 就换到另一侧、再换到侧前方（离开矿的那一边）
  const ctgt = v(mx, at.y + 0.45, mz)
  let cp = v(0, 0, 0)
  let cbest = Infinity
  for (const [a, b] of [[1, 0], [-1, 0], [0.75, -0.66], [-0.75, -0.66]]) {
    const ox = nx * a + lx * b
    const oz = nz * a + lz * b
    const p = v(mx + ox * 4.4 - dx * 1.2, at.y + 1.5, mz + oz * 4.4 - dz * 1.2)
    const y0 = p.y
    clearOf(g, p, 1.1)
    const lift = p.y - y0
    const blocked = sight(g, p, ctgt, p.distanceTo(ctgt)) < p.distanceTo(ctgt) - 0.6 ? 4 : 0
    const sc = lift + blocked + (a < 0 ? 0.3 : 0) + (b !== 0 ? 0.6 : 0)
    if (sc < cbest - 1e-3) {
      cbest = sc
      cp = p
    }
    if (sc < 0.35) break
  }
  const close: View = { pos: cp, target: ctgt, fov: 42 }
  const away = cp.clone().sub(close.target).normalize()
  const fp = cp.clone().addScaledVector(away, 1.8)
  fp.y += 0.5
  clearOf(g, fp, 1.1)
  const closeFrom: View = { pos: fp, target: close.target.clone(), fov: 44 }

  if (spec.abs) {
    const [a, b] = spec.abs
    const wide: View = { pos: v(...a), target: v(...b), fov: spec.fov }
    liftPath(g, cp, wide.pos, true)
    const t = spec.turnTo
    return { closeFrom, close, wide, look: t ? v(t[0], at.y, t[1]) : wide.target.clone() }
  }
  // 大景：沿同一个方向升起、后退。构图的目标点按手调的方向定死；机位先按手调的放，
  // 若贴着石柱、亭子之类的布景，或者望出去头几十米就被挡住，就把机位绕着旅人转一点、再抬高一点
  const target = v(at.x + dx * spec.look, at.y + spec.lookY, at.z + dz * spec.look)
  let best: THREE.Vector3 | null = null
  let bestScore = -Infinity
  for (const lift of [0, 8, 16]) {
    for (const turn of spec.fixed ? [0] : [0, 0.15, -0.15, 0.3, -0.3, 0.45, -0.45]) {
      const c = Math.cos(turn)
      const sn = Math.sin(turn)
      const rx = dx * c - dz * sn
      const rz = dx * sn + dz * c
      const wp = v(at.x - rx * spec.back - rz * side, at.y + spec.up + lift, at.z - rz * spec.back + rx * side)
      liftPath(g, cp, wp, spec.fixed)
      const score = spec.fixed ? 0 : wideScore(g, cp, wp, target, at)
      if (score >= 0) {
        best = wp
        bestScore = score
        break
      }
      if (score > bestScore) {
        bestScore = score
        best = wp
      }
    }
    if (bestScore >= 0) break
  }
  const wide: View = { pos: best!, target, fov: spec.fov }
  const t = spec.turnTo
  return { closeFrom, close, wide, look: t ? v(t[0], at.y, t[1]) : target.clone() }
}

/** 从 a 运镜到 b 一路上都不能穿山：沿途抽样，把 b 抬到足够高 */
function liftPath(g: Game, a: THREE.Vector3, b: THREE.Vector3, relax = false): void {
  clearOf(g, b, 6)
  for (let i = 1; i <= 10; i++) {
    const k = i / 10
    const x = a.x + (b.x - a.x) * k
    const z = a.z + (b.z - a.z) * k
    const y = a.y + (b.y - a.y) * k
    // relax：手定的机位。起点（近景）本来就只离地 1.1 米，头一两步不要求 3 米，免得把终点白白抬高十来米
    const need = g.world.heightAt(x, z) + (relax ? Math.min(3, 1.1 + 4 * k) : 3)
    if (y < need) b.y += (need - y) / Math.max(0.1, k)
  }
}

const _ray = new THREE.Ray()
const _cp = { point: new THREE.Vector3(), distance: 0 }

/** 离最近的碰撞面多远（只查到 limit 为止） */
function clearance(g: Game, p: THREE.Vector3, limit: number): number {
  const bvh = g.world.collider
  if (!bvh) return limit
  const hit = bvh.closestPointToPoint(p, _cp as never, 0, limit) as { distance: number } | null
  return hit ? hit.distance : limit
}

/** 从 p 朝 q 望过去，多远被挡住（没挡住返回 Infinity） */
function sight(g: Game, p: THREE.Vector3, q: THREE.Vector3, far: number): number {
  const bvh = g.world.collider
  if (!bvh) return Infinity
  _ray.origin.copy(p)
  _ray.direction.copy(q).sub(p).normalize()
  const hit = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, far) as { distance: number } | null
  return hit ? hit.distance : Infinity
}

/**
 * 大景机位好不好：≥ 0 是合格（越大越好），< 0 是不合格（越接近 0 越不坏）。
 * 合格 = 机位离布景和山至少 6 米，运镜路上至少 2 米，看得见旅人，正前方头 60 米不被挡。
 */
function wideScore(g: Game, a: THREE.Vector3, b: THREE.Vector3, target: THREE.Vector3, at: THREE.Vector3): number {
  let bad = 0
  const c = clearance(g, b, 12)
  if (c < 6) bad += (6 - c) * 2
  const p = new THREE.Vector3()
  for (let i = 3; i < 10; i++) {
    p.lerpVectors(a, b, i / 10)
    const ci = clearance(g, p, 3)
    if (ci < 2) bad += (2 - ci) * 3
  }
  const toAt = p.copy(at).setY(at.y + 1).distanceTo(b)
  const seeAt = sight(g, b, p, toAt)
  if (seeAt < toAt - 2) bad += 6
  const fwd = sight(g, b, target, 60)
  if (fwd < 60) bad += (60 - fwd) * 0.3
  return bad > 0 ? -bad : c
}

/** 跟随相机要朝 vw 望去的方向时的 yaw（rig.yaw：镜头在轴心的 (sin yaw, cos yaw) 方向上，望向反方向） */
export function yawOf(vw: View): number {
  return Math.atan2(-(vw.target.x - vw.pos.x), -(vw.target.z - vw.pos.z))
}

/** 结尾：从南沿的大景再慢慢抬高一点，让天和星进来 */
export function endingDrift(wide: View): View {
  const d = wide.target.clone().sub(wide.pos)
  const pos = wide.pos.clone().add(new THREE.Vector3(0, 4, 0)).addScaledVector(d.normalize(), -6)
  const target = wide.target.clone().add(new THREE.Vector3(0, 70, 0))
  return { pos, target, fov: (wide.fov ?? 52) + 4 }
}
