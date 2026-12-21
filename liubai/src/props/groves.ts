// 杂树林、枫林、竹林（含屋后的几丛竹）的布置。按 layout 的林区，成丛（1、2、3、5），避开路、卷首视线、水、各处留空。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { vnoise2 } from '../core/noise'
import type { ForestRegion, Game } from '../core/types'
import { buildBamboo, buildLeafTree, leafSpec, makeLeafMaterial, type LeafOut, type LeafStyle } from './leafy'
import { LodInstances } from './lod'
import { exclusions, groundOk, inCircles, inSpawnView, placeMatrix, type SpacingGrid } from './place'

interface Kind {
  hi: THREE.BufferGeometry
  lo: THREE.BufferGeometry
  mats: THREE.Matrix4[]
  trunk: THREE.Vector3[]
  trunkR: number[]
  height: number
}

export interface GrovesHandle {
  update(dt: number, force?: boolean): void
  /** 树干（世界坐标），给碰撞体 */
  trunks: { x: number; y: number; z: number; pts: THREE.Vector3[]; rs: number[] }[]
  /** 竹丛（中心、半径），给碰撞体 */
  bamboo: { x: number; y: number; z: number; r: number }[]
  lods: LodInstances[]
}

function leafKind(style: LeafStyle, seed: number): Kind {
  const spec = leafSpec(style, mulberry32(seed))
  const out: LeafOut = {}
  const hi = buildLeafTree(spec, seed, 'hi', out).build()
  const lo = buildLeafTree(spec, seed, 'lo').build()
  // 干：到 3.5 米或分枝处
  const top = Math.max(3.5, (out.trunk ?? [])[Math.max(0, (out.trunk ?? []).length - 1)]?.y ?? 3.5)
  const trunk = (out.trunk ?? []).filter((p) => p.y <= top)
  return { hi, lo, mats: [], trunk, trunkR: (out.radii ?? []).slice(0, trunk.length), height: spec.height }
}

function bambooKind(seed: number, tall: number): Kind {
  return { hi: buildBamboo(seed, 'hi', tall).build(), lo: buildBamboo(seed, 'lo', tall).build(), mats: [], trunk: [], trunkR: [], height: 7 * tall }
}

export function buildGroves(g: Game, grid: SpacingGrid): GrovesHandle {
  const world = g.world
  const layout = world.layout
  const excl = exclusions(layout)
  const rng = mulberry32(6060)
  const dots = [leafKind('dot', 501), leafKind('dot', 523)]
  const maples = [leafKind('maple', 611)]
  const bams = [bambooKind(701, 1), bambooKind(733, 0.85)]
  const trunks: GrovesHandle['trunks'] = []
  const bamboo: GrovesHandle['bamboo'] = []

  const plantTree = (k: Kind, x: number, z: number, s: number): void => {
    const y = world.heightAt(x, z)
    const m = placeMatrix(x, y - 0.12, z, rng() * Math.PI * 2, s, s * (0.9 + rng() * 0.2), (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.06)
    k.mats.push(m)
    grid.add(x, z, 2.2 * s)
    trunks.push({ x, y, z, pts: k.trunk.map((p) => p.clone().applyMatrix4(m)), rs: k.trunkR.map((r) => r * s) })
  }
  const plantBamboo = (k: Kind, x: number, z: number, s: number): void => {
    const y = world.heightAt(x, z)
    k.mats.push(placeMatrix(x, y, z, rng() * Math.PI * 2, s, s * (0.85 + rng() * 0.3)))
    grid.add(x, z, 1.4 * s)
    bamboo.push({ x, y, z, r: 0.9 * s })
  }

  /** 一片林区里撒丛：target 棵，每丛 sizes 里挑，丛里的间距 gap */
  const scatter = (f: ForestRegion, target: number, sizes: number[], gap: number, spacing: number, put: (x: number, z: number, first: boolean) => void) => {
    let placed = 0
    for (let tries = 0; tries < target * 50 && placed < target; tries++) {
      const a = rng() * Math.PI * 2
      const edge = f.radius * (0.72 + 0.4 * vnoise2(Math.cos(a) * 2 + f.center.x * 0.01, Math.sin(a) * 2 + f.center.y * 0.01, 9))
      const r = Math.sqrt(rng()) * edge
      const cx = f.center.x + Math.cos(a) * r
      const cz = f.center.y + Math.sin(a) * r
      if (!groundOk(world, cx, cz, 0.5) || inCircles(excl, cx, cz) || inSpawnView(layout, cx, cz) || !grid.free(cx, cz, spacing)) continue
      const n = Math.min(sizes[Math.floor(rng() * sizes.length)], target - placed)
      for (let k = 0; k < n; k++) {
        const ang = rng() * Math.PI * 2
        const d = k === 0 ? 0 : gap * (0.8 + rng() * 0.6)
        const x = cx + Math.cos(ang) * d
        const z = cz + Math.sin(ang) * d
        if (k > 0 && (!groundOk(world, x, z, 0.5) || inCircles(excl, x, z) || !grid.free(x, z, spacing * 0.45))) continue
        put(x, z, k === 0)
        placed++
      }
    }
  }

  for (const f of layout.forests) {
    const area = f.radius * f.radius
    if (f.kind === 'broadleaf' || f.kind === 'mixed') {
      const target = Math.round(area * 0.016 * f.density * (f.kind === 'mixed' ? 0.6 : 1))
      scatter(f, target, [1, 2, 3, 3, 5], 4.2, 6, (x, z, first) => plantTree(dots[Math.floor(rng() * dots.length)], x, z, (first ? 1.05 : 0.8) + rng() * 0.25))
    } else if (f.kind === 'maple') {
      const target = Math.round(area * 0.026 * f.density)
      scatter(f, target, [1, 2, 3], 3.6, 4.5, (x, z, first) => plantTree(maples[0], x, z, (first ? 1.05 : 0.82) + rng() * 0.2))
    } else if (f.kind === 'bamboo') {
      const target = Math.round(area * 0.03 * f.density)
      scatter(f, target, [3, 5, 5], 2.4, 2.8, (x, z) => plantBamboo(bams[Math.floor(rng() * bams.length)], x, z, 0.85 + rng() * 0.35))
    }
  }
  // 屋后的竹：竹里馆一圈（门前空着），卷首茅屋后面两丛，渔舍一丛
  const behind = (id: string, n: number, r0: number, r1: number, spreadA: number) => {
    const lm = layout.landmarks.find((l) => l.id === id)
    if (!lm) return
    const yaw = lm.yaw ?? 0
    for (let k = 0; k < n * 6 && n > 0; k++) {
      // 背后（yaw + π）左右 spreadA 的扇形里
      const a = yaw + Math.PI + (rng() - 0.5) * 2 * spreadA
      const d = r0 + rng() * (r1 - r0)
      const x = lm.pos.x - Math.sin(a) * d
      const z = lm.pos.z - Math.cos(a) * d
      if (!groundOk(world, x, z, 0.55) || !grid.free(x, z, 2.2)) continue
      plantBamboo(bams[Math.floor(rng() * bams.length)], x, z, 0.9 + rng() * 0.3)
      n--
    }
  }
  behind('bamboo-hut', 9, 5.5, 11, 2.0)
  behind('home', 2, 5.5, 8, 0.7)
  behind('fisher-hut', 1, 5, 7, 0.6)

  const lods: LodInstances[] = []
  const treeMat = makeLeafMaterial('leaf-trees', 50, 'tree')
  const mapleMat = makeLeafMaterial('maples', 52, 'maple')
  const bamMat = makeLeafMaterial('bamboo', 54, 'bamboo')
  dots.forEach((k, i) => lods.push(new LodInstances(g.scene, `leaf-tree-${i}`, k.hi, k.lo, treeMat, k.mats, 80)))
  maples.forEach((k, i) => lods.push(new LodInstances(g.scene, `maple-${i}`, k.hi, k.lo, mapleMat, k.mats, 80)))
  bams.forEach((k, i) => lods.push(new LodInstances(g.scene, `bamboo-${i}`, k.hi, k.lo, bamMat, k.mats, 60)))
  // 空的种类不进场景（省 draw call）
  for (const l of lods) if (!l.count) { l.hi.visible = false; l.lo.visible = false }

  return {
    trunks,
    bamboo,
    lods,
    update(dt, force) {
      for (const l of lods) l.update(g.camera, dt, force)
    },
  }
}
