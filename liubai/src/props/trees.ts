// 树：林区里成丛地种（三五成丛，丛与丛之间留空），山脊上点几棵，加上几棵手摆的“主角树”。
// 每一种树几个变体，每个变体近看、远看两级细节（见 lod.ts）。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { vnoise2 } from '../core/noise'
import type { ForestRegion, Game } from '../core/types'
import { Builder } from './geom'
import { LodInstances } from './lod'
import { buildPine, type PineOut, pineSpec, type PineKind, scaleBursts } from './pine'
import { exclusions, groundOk, inCircles, inSpawnView, placeMatrix, SpacingGrid, type Circle } from './place'
import { makePineMaterial } from './treeMats'

interface Variant {
  kind: PineKind
  seed: number
  /** 树干从根到第一根枝（本地坐标），与半径 */
  trunk: THREE.Vector3[]
  trunkR: number[]
  hi: THREE.BufferGeometry
  lo: THREE.BufferGeometry
  mats: THREE.Matrix4[]
}

export interface TreesHandle {
  update(dt: number, force?: boolean): void
  /** 树干的位置与半径（给碰撞体、给别的模块避让）；pts = 从根到第一根枝的干（世界坐标），rs = 各点半径 */
  trunks: { x: number; y: number; z: number; r: number; h: number; pts: THREE.Vector3[]; rs: number[] }[]
  /** 林子占的地方（散石、地被避开） */
  grid: SpacingGrid
  lods: LodInstances[]
  heroMesh: THREE.Mesh
}

function makeVariant(kind: PineKind, seed: number): Variant {
  const rng = mulberry32(seed)
  const spec = pineSpec(kind, 'hi', rng)
  const out: PineOut = {}
  const hi = buildPine(spec, seed, out).build()
  const lo = buildPine({ ...spec, detail: 'lo' }, seed).build()
  const tr = trunkTo(out, trunkTop(spec))
  return { kind, seed, hi, lo, mats: [], trunk: tr.pts, trunkR: tr.rs }
}

/** 碰撞体的树干取到多高：第一根枝处，但至少 3.5 米（或树高的一半） */
function trunkTop(spec: { height: number; branchFrom: number }): number {
  return Math.max(spec.height * spec.branchFrom, Math.min(spec.height * 0.55, 3.5))
}

/** 树干取到 yMax 为止，抽成 4–5 个点 */
function trunkTo(out: PineOut, yMax: number): { pts: THREE.Vector3[]; rs: number[] } {
  const P = out.trunk ?? []
  const R = out.radii ?? []
  const pts: THREE.Vector3[] = []
  const rs: number[] = []
  const step = Math.max(1, Math.floor(P.length / 10))
  for (let i = 0; i < P.length; i += step) {
    if (P[i].y > yMax) {
      pts.push(P[i].clone())
      rs.push(R[i])
      break
    }
    pts.push(P[i].clone())
    rs.push(R[i])
  }
  return { pts, rs }
}

/** 单独摆的一棵（石峰顶、亭边崖口）：y 给了就用它，不取地面 */
export interface HeroPine {
  x: number
  y?: number
  z: number
  kind: PineKind
  yaw: number
  s: number
  seed: number
  spec?: Partial<ReturnType<typeof pineSpec>>
}

export function buildTrees(g: Game, extraExclusions: Circle[], extraHeroes: HeroPine[] = []): TreesHandle {
  const world = g.world
  const layout = world.layout
  const excl = [...exclusions(layout), ...extraExclusions]
  const grid = new SpacingGrid(8)
  const trunks: TreesHandle['trunks'] = []
  const mat = makePineMaterial()

  const variants: Variant[] = [
    makeVariant('forest', 11),
    makeVariant('forest', 23),
    makeVariant('forest', 37),
    makeVariant('tall', 41),
    makeVariant('cliff', 53),
    makeVariant('ridge', 67),
    makeVariant('ridge', 71),
  ]
  const forestV = [0, 1, 2]
  const tallV = 3
  const ridgeV = [5, 6]

  // 主角树先占位置，林子避开它们
  const heroB = new Builder()
  const heroes: HeroPine[] = [...extraHeroes]
  const home = layout.landmarks.find((l) => l.id === 'home')
  if (home?.data) {
    heroes.push({ x: Number(home.data.pineX), z: Number(home.data.pineZ), kind: 'hero', yaw: 0, s: 1, seed: 1201, spec: { height: 9, lean: 0.34, leanDir: 0.9, branchBias: -1.45, branchBiasAmt: 0.62, branches: 6, branchLen: 0.4, crown: 1, kink: 1.1 } })
  }
  for (const h of heroes) {
    const spec = { ...pineSpec(h.kind, 'hi', mulberry32(h.seed)), ...(h.spec ?? {}) }
    const y = h.y ?? world.heightAt(h.x, h.z)
    const out: PineOut = {}
    const m = placeMatrix(h.x, y, h.z, h.yaw, h.s, h.s)
    heroB.append(scaleBursts(buildPine(spec, h.seed, out), h.s), m)
    grid.add(h.x, h.z, 4)
    const tr = trunkTo(out, trunkTop(spec))
    trunks.push({ x: h.x, y, z: h.z, r: spec.trunkR * h.s, h: spec.height * h.s, pts: tr.pts.map((p) => p.applyMatrix4(m)), rs: tr.rs.map((r) => r * h.s) })
  }
  const heroMesh = new THREE.Mesh(heroB.build(), mat)
  heroMesh.name = 'pine-heroes'
  g.scene.add(heroMesh)

  // ── 林区：成丛 ──
  const rng = mulberry32(9001)
  const plant = (v: Variant, x: number, z: number, s: number, yaw: number, r: number): void => {
    const y = world.heightAt(x, z)
    // 坡上的树：根埋深一点，树略向坡下倾（长在坡上的树都是这样）
    const tilt = (rng() - 0.5) * 0.08
    const m = placeMatrix(x, y - 0.15, z, yaw, s, s * (0.92 + rng() * 0.16), tilt, (rng() - 0.5) * 0.08)
    v.mats.push(m)
    grid.add(x, z, r)
    const spec = pineSpec(v.kind, 'hi', mulberry32(v.seed))
    trunks.push({ x, y, z, r: spec.trunkR * s, h: spec.height * s, pts: v.trunk.map((p) => p.clone().applyMatrix4(m)), rs: v.trunkR.map((q) => q * s) })
  }

  const pineForest = (f: ForestRegion, mix: number) => {
    const target = Math.round(f.radius * f.radius * 0.024 * f.density * mix)
    let placed = 0
    for (let tries = 0; tries < target * 40 && placed < target; tries++) {
      const a = rng() * Math.PI * 2
      // 林子的边不是圆：按方向起伏
      const edge = f.radius * (0.7 + 0.45 * vnoise2(Math.cos(a) * 2 + f.center.x * 0.01, Math.sin(a) * 2 + f.center.y * 0.01, 5))
      const r = Math.sqrt(rng()) * edge
      const cx = f.center.x + Math.cos(a) * r
      const cz = f.center.y + Math.sin(a) * r
      if (!groundOk(world, cx, cz, 0.5) || inCircles(excl, cx, cz) || inSpawnView(layout, cx, cz)) continue
      if (!grid.free(cx, cz, 4.5)) continue
      // 一丛几棵：1、2、3、3、5
      const sizes = [1, 2, 3, 3, 3, 5, 5]
      const n = Math.min(sizes[Math.floor(rng() * sizes.length)], target - placed)
      const big = 1.0 + rng() * 0.25
      for (let k = 0; k < n; k++) {
        const ang = rng() * Math.PI * 2
        const d = k === 0 ? 0 : 2.4 + rng() * (1.2 + n * 0.5)
        const x = cx + Math.cos(ang) * d
        const z = cz + Math.sin(ang) * d
        if (k > 0 && (!groundOk(world, x, z, 0.5) || inCircles(excl, x, z) || !grid.free(x, z, 1.6))) continue
        const tall = rng() < 0.18
        const v = tall ? variants[tallV] : variants[forestV[Math.floor(rng() * forestV.length)]]
        const s = (k === 0 ? big : 0.72 + rng() * 0.3) * (f.kind === 'pine' ? 1 : 0.9)
        plant(v, x, z, s, rng() * Math.PI * 2, 1.4)
        placed++
      }
    }
  }
  for (const f of layout.forests) {
    if (f.kind === 'pine') pineForest(f, 1)
    else if (f.kind === 'mixed') pineForest(f, 0.35)
  }

  // ── 山脊上点几棵：山头、石棱上的一棵两棵松，远看是脊线上的一串墨点 ──
  {
    const R = layout.playRadius + 30
    const step = 7
    const ring = 13
    const n = 8
    for (let z = -R; z <= R; z += step) {
      for (let x = -R; x <= R; x += step) {
        const jx = x + (rng() - 0.5) * step
        const jz = z + (rng() - 0.5) * step
        if (Math.hypot(jx, jz) > R) continue
        const h = world.heightAt(jx, jz)
        if (h < 18) continue
        let avg = 0
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2
          avg += world.heightAt(jx + Math.cos(a) * ring, jz + Math.sin(a) * ring)
        }
        avg /= n
        const ridge = h - avg
        if (ridge < 1.6) continue
        // 聚散：一段脊上有，一段没有
        const clump = vnoise2(jx * 0.03, jz * 0.03, 17)
        if (clump < 0.52 || rng() > 0.55) continue
        if (!groundOk(world, jx, jz, 0.55) || inCircles(excl, jx, jz) || inSpawnView(layout, jx, jz)) continue
        if (!grid.free(jx, jz, 3.0)) continue
        const v = variants[ridgeV[Math.floor(rng() * ridgeV.length)]]
        plant(v, jx, jz, 0.75 + rng() * 0.35, rng() * Math.PI * 2, 2.2)
      }
    }
  }

  const lods: LodInstances[] = []
  for (const v of variants) {
    if (!v.mats.length) continue
    lods.push(new LodInstances(g.scene, `pine-${v.kind}-${v.seed}`, v.hi, v.lo, mat, v.mats, 110))
  }

  return {
    trunks,
    grid,
    lods,
    heroMesh,
    update(dt: number, force = false) {
      for (const l of lods) l.update(g.camera, dt, force)
    },
  }
}
