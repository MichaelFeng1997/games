// 通用数学小工具。所有模块共用，保持无依赖、无副作用。

export const TAU = Math.PI * 2

export function clamp(x: number, a: number, b: number): number {
  return x < a ? a : x > b ? b : x
}

export function saturate(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function invLerp(a: number, b: number, x: number): number {
  return a === b ? 0 : (x - a) / (b - a)
}

export function remap(x: number, a: number, b: number, c: number, d: number): number {
  return c + (d - c) * saturate(invLerp(a, b, x))
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = saturate(invLerp(a, b, x))
  return t * t * (3 - 2 * t)
}

export function smootherstep(a: number, b: number, x: number): number {
  const t = saturate(invLerp(a, b, x))
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** 与帧率无关的指数趋近。lambda 越大越快（约 1/lambda 秒走完 63%）。 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt))
}

/** 把角度差折到 [-PI, PI]。 */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % TAU
  if (d > Math.PI) d -= TAU
  if (d < -Math.PI) d += TAU
  return d
}

export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return current + angleDelta(current, target) * (1 - Math.exp(-lambda * dt))
}

/** 朝目标匀速移动，不越过。 */
export function approach(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(current + maxDelta, target)
  return Math.max(current - maxDelta, target)
}

/** 确定性伪随机数发生器。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 整数格点哈希，返回 [0,1)。 */
export function hash2(ix: number, iy: number, seed = 0): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1274126177)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export function easeOutCubic(t: number): number {
  const u = 1 - saturate(t)
  return 1 - u * u * u
}

export function easeInOutCubic(t: number): number {
  t = saturate(t)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export function easeOutBack(t: number, s = 1.70158): number {
  const u = saturate(t) - 1
  return 1 + (s + 1) * u * u * u + s * u * u
}
