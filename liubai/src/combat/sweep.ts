// 扫掠几何：一招的笔锋在一个物理子步里从弧上 u0 扫到 u1，碰没碰着一个竖直的胶囊（参战者的身子）。
//
// 笔锋当成一条从出招者脚下中轴伸出去的线段（长 = arc.radius，粗 = THICK），高度从 y0 走到 y1；
// 对方是一根竖直的圆柱（pos 脚底、radius、height）。在水平面上看：对方离出招者 d 米、方位角 a（相对出招朝向，左为正），
// 这一子步笔锋扫过 [θ(u0), θ(u1)]——方位落进去（加上对方身宽占的角度）、距离够得着、高低有重叠，就算碰着。
// 弧差一整圈的是“圆盘”：不看方位，整个窗口里圈内都算。
//
// 全是标量运算，不分配内存；参战者几十个，O(n²) 也只是几百次三角函数。

import type { MoveDef } from '../core/types'

/** 笔锋的粗（米）：方位上多放宽的那一点 */
export const THICK = 0.12
/** 高低带的余量（米）：笔锋不是一根线，墨锋有宽度 */
export const Y_SLACK = 0.45
/** 差这么多就算一整圈 */
const FULL = Math.PI * 2 - 1e-3

/** 方位角差（弧度，-π..π），正 = 往左：从 (ax, az) 朝 yaw 看 (bx, bz) */
export function bearing(yaw: number, dx: number, dz: number): number {
  const a = Math.atan2(-dx, -dz) - yaw
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** 弧是不是一整圈 */
export function isFullArc(arc: NonNullable<MoveDef['arc']>): boolean {
  return Math.abs(arc.to - arc.from) >= FULL
}

/** 扫掠的结果（复用一个对象） */
export interface SweepHit {
  /** 碰着时笔锋走到弧上哪儿（0..1） */
  u: number
  /** 那时笔锋的高度（相对出招者脚底） */
  y: number
}

/**
 * 笔锋这一子步从 u0 扫到 u1（0..1，u0 ≤ u1），碰不碰得着对方。碰着了把位置写进 out 返回 true。
 * ax/ay/az：出招者脚底；yaw：出招朝向；c*：对方脚底、半径、身高。
 */
export function sweepArc(
  arc: NonNullable<MoveDef['arc']>,
  u0: number,
  u1: number,
  ax: number,
  ay: number,
  az: number,
  yaw: number,
  cx: number,
  cy: number,
  cz: number,
  cr: number,
  ch: number,
  out: SweepHit,
): boolean {
  const dx = cx - ax
  const dz = cz - az
  const d = Math.hypot(dx, dz)
  if (d > arc.radius + cr) return false
  // 高低：这一子步笔锋走过的高度带，和对方的身子有重叠
  const ya = arc.y0 + (arc.y1 - arc.y0) * u0
  const yb = arc.y0 + (arc.y1 - arc.y0) * u1
  const lo = ay + Math.min(ya, yb) - Y_SLACK
  const hi = ay + Math.max(ya, yb) + Y_SLACK
  if (cy > hi || cy + ch < lo) return false
  if (isFullArc(arc)) {
    out.u = u0
    out.y = ya
    return true
  }
  const t0 = arc.from + (arc.to - arc.from) * u0
  const t1 = arc.from + (arc.to - arc.from) * u1
  const tlo = Math.min(t0, t1)
  const thi = Math.max(t0, t1)
  // 贴得近时对方的身子占的角度大（贴脸时整个半圈都算）
  if (d <= cr + THICK) {
    out.u = u0
    out.y = ya
    return true
  }
  const slack = Math.asin(Math.min(1, (cr + THICK) / d))
  const a = bearing(yaw, dx, dz)
  if (a < tlo - slack || a > thi + slack) return false
  // 笔锋正好扫过对方中心的那一刻（夹在这一子步里）
  const span = arc.to - arc.from
  let u = Math.abs(span) > 1e-6 ? (a - arc.from) / span : u0
  u = Math.min(u1, Math.max(u0, u))
  out.u = u
  out.y = arc.y0 + (arc.y1 - arc.y0) * u
  return true
}

/**
 * 没有弧的招（或判定只有一瞬的）：原先的规则——水平距离 ≤ reach + 对方半径、高低在 0..1.6（± 余量）就算。
 */
export function reachDisc(move: MoveDef, ax: number, ay: number, az: number, cx: number, cy: number, cz: number, cr: number, ch: number): boolean {
  const d = Math.hypot(cx - ax, cz - az)
  if (d > move.reach + cr) return false
  return !(cy > ay + 1.6 + 0.6 || cy + ch < ay - 0.6)
}
