// 摆放：哪里能种树、放石头。所有位置都从 layout 和地形查询里来，种子固定，每次生成的世界一样。

import * as THREE from 'three'
import type { Layout, World } from '../core/types'

export interface Circle {
  x: number
  z: number
  r: number
}

/** 不种树、不放散石的地方：颜料矿点、建筑、观景处、出生点、石峰脚下、桥头 */
export function exclusions(layout: Layout): Circle[] {
  const out: Circle[] = []
  for (const p of layout.pigments) out.push({ x: p.pos.x, z: p.pos.z, r: p.id === 'gold' ? 8 : 11 })
  for (const l of layout.landmarks) {
    switch (l.kind) {
      case 'pavilion':
        out.push({ x: l.pos.x, z: l.pos.z, r: 10 })
        break
      case 'hut':
        out.push({ x: l.pos.x, z: l.pos.z, r: 9 })
        break
      case 'vista':
        out.push({ x: l.pos.x, z: l.pos.z, r: 9 })
        break
      case 'stele':
        out.push({ x: l.pos.x, z: l.pos.z, r: 5 })
        break
      case 'bridge':
        out.push({ x: l.pos.x, z: l.pos.z, r: 6 })
        if (l.end) out.push({ x: l.end.x, z: l.end.z, r: 6 })
        break
      case 'pillar':
        out.push({ x: l.pos.x, z: l.pos.z, r: Number(l.data?.radius ?? 6) + 3 })
        break
      case 'peak':
        out.push({ x: l.pos.x, z: l.pos.z, r: 8 })
        break
      case 'waterfall':
        out.push({ x: l.pos.x, z: l.pos.z, r: 7 })
        break
    }
  }
  out.push({ x: layout.spawn.pos.x, z: layout.spawn.pos.z, r: 16 })
  return out
}

export function inCircles(list: Circle[], x: number, z: number, pad = 0): boolean {
  for (const c of list) {
    const dx = x - c.x
    const dz = z - c.z
    const r = c.r + pad
    if (dx * dx + dz * dz < r * r) return true
  }
  return false
}

/** 卷首的视线：从出生点往北看湖、看主峰的那个扇面里不种东西（近处） */
export function inSpawnView(layout: Layout, x: number, z: number): boolean {
  const s = layout.spawn.pos
  const dx = x - s.x
  const dz = z - s.z
  // 出生点南边一点（相机在人身后）往北张开约 ±32° 的扇面，只管 120 米以内
  const along = -dz + 10
  if (along < 0 || along > 130) return false
  return Math.abs(dx) < along * 0.62 + 3
}

/** 一块简单的空间网格，查“附近有没有别的东西” */
export class SpacingGrid {
  private cells = new Map<number, number[]>()
  constructor(private cell: number) {}
  private key(ix: number, iz: number) {
    return (ix + 4096) * 8192 + (iz + 4096)
  }
  add(x: number, z: number, r: number): void {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell))
    let a = this.cells.get(k)
    if (!a) this.cells.set(k, (a = []))
    a.push(x, z, r)
  }
  /** (x,z) 半径 r 的东西放下去会不会和已有的挤在一起 */
  free(x: number, z: number, r: number): boolean {
    const ix = Math.floor(x / this.cell)
    const iz = Math.floor(z / this.cell)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const a = this.cells.get(this.key(ix + i, iz + j))
        if (!a) continue
        for (let k = 0; k < a.length; k += 3) {
          const dx = a[k] - x
          const dz = a[k + 1] - z
          const rr = a[k + 2] + r
          if (dx * dx + dz * dz < rr * rr) return false
        }
      }
    }
    return true
  }
}

/** 地面上的点能不能长树：不在水里、不太陡、不在小路和红土台上 */
export function groundOk(world: World, x: number, z: number, maxSlope: number, minAboveWater = 0.8): boolean {
  if (Math.hypot(x, z) > world.layout.playRadius + 40) return false
  const h = world.heightAt(x, z)
  const wl = world.waterLevelAt(x, z)
  if (wl > -Infinity && h < wl + minAboveWater) return false
  // 水边一带：四周有比水面低的地方也不行（树根悬在水上）
  if (h < minAboveWater + 0.4) return false
  if (world.slopeAt(x, z) > maxSlope) return false
  const s = world.surfaceAt(x, z)
  if (s === 'earth' || s === 'sand' || s === 'water') return false
  return true
}

/** 世界矩阵：位置、绕 Y 转角、缩放（xz 与 y 分开），再给一点倾斜 */
export function placeMatrix(x: number, y: number, z: number, yaw: number, s: number, sy: number, tiltX = 0, tiltZ = 0): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, yaw, tiltZ, 'YXZ'))
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, sy, s))
}
