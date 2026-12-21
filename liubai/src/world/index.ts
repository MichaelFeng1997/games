// 世界系统：烘焙地形、建网格、提供高度/法线/水面查询、汇总静态碰撞体。

import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import type { Game, Layout, SurfaceKind, System, World } from '../core/types'
import { U } from '../render/uniforms'
import { bakeHeights, LAKE_LEVEL, surfaceHint, WORLD_RES, WORLD_SIZE } from './heightfield'
import { createLayout } from './layout'
import { buildFarGeometry, buildTerrainGeometry } from './terrain'
import { createTerrainMaterial } from './terrainMaterial'

class WorldImpl implements World {
  readonly size = WORLD_SIZE
  readonly resolution = WORLD_RES
  layout!: Layout
  heightTex!: THREE.DataTexture
  collider: MeshBVH | null = null

  private heights!: Float32Array
  private cell = WORLD_SIZE / (WORLD_RES - 1)
  private half = WORLD_SIZE / 2
  private pending: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 | null; tag?: string }[] = []
  /** 带标签登记的碰撞体在合并后缓冲里的顶点范围 [起, 止)（补笔按它开关一段段的板） */
  private ranges = new Map<string, [number, number]>()
  private terrainGeo!: THREE.BufferGeometry

  build(g: Game): void {
    this.heights = bakeHeights()

    const tex = new THREE.DataTexture(this.heights, WORLD_RES, WORLD_RES, THREE.RedFormat, THREE.FloatType)
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.needsUpdate = true
    this.heightTex = tex
    U.uHeightTex.value = tex
    U.uWorldSize.value = WORLD_SIZE
    U.uLakeLevel.value = LAKE_LEVEL

    this.layout = createLayout((x, z) => this.heightAt(x, z))
    U.uPlayRadius.value = this.layout.playRadius

    const mat = createTerrainMaterial()
    this.terrainGeo = buildTerrainGeometry(this.heights)
    const near = new THREE.Mesh(this.terrainGeo, mat)
    near.name = 'terrain'
    near.frustumCulled = false
    g.scene.add(near)

    const far = new THREE.Mesh(buildFarGeometry(), mat)
    far.name = 'terrain-far'
    far.frustumCulled = false
    g.scene.add(far)

    this.addCollider(this.terrainGeo)
  }

  heightAt(x: number, z: number): number {
    const n = WORLD_RES
    let fx = (x + this.half) / this.cell
    let fz = (z + this.half) / this.cell
    fx = fx < 0 ? 0 : fx > n - 1 ? n - 1 : fx
    fz = fz < 0 ? 0 : fz > n - 1 ? n - 1 : fz
    let ix = Math.floor(fx)
    let iz = Math.floor(fz)
    if (ix >= n - 1) ix = n - 2
    if (iz >= n - 1) iz = n - 2
    const tx = fx - ix
    const tz = fz - iz
    const h = this.heights
    const i = iz * n + ix
    const a = h[i]
    const b = h[i + 1]
    const c = h[i + n]
    const d = h[i + n + 1]
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz
  }

  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const e = this.cell
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z)
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e)
    return out.set(-dx, 2 * e, -dz).normalize()
  }

  private tmpN = new THREE.Vector3()

  slopeAt(x: number, z: number): number {
    return 1 - this.normalAt(x, z, this.tmpN).y
  }

  waterLevelAt(x: number, z: number): number {
    let best = -Infinity
    for (const w of this.layout.waters) {
      const dx = x - w.center.x
      const dz = z - w.center.y
      if (dx * dx + dz * dz > w.radius * w.radius) continue
      if (this.heightAt(x, z) < w.level && w.level > best) best = w.level
    }
    return best
  }

  surfaceAt(x: number, z: number): SurfaceKind {
    const h = this.heightAt(x, z)
    const wl = this.waterLevelAt(x, z)
    if (wl > h) return 'water'
    const hint = surfaceHint(x, z, h)
    if (hint) return hint
    if (this.slopeAt(x, z) > 0.32) return 'rock'
    for (const w of this.layout.waters) {
      if (h < w.level + 1.2 && Math.hypot(x - w.center.x, z - w.center.y) < w.radius) return 'sand'
    }
    return 'grass'
  }

  addCollider(geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4, tag?: string): void {
    if (this.collider) {
      console.warn('[world] addCollider() 在 finalizeCollider() 之后调用，已忽略')
      return
    }
    this.pending.push({ geometry, matrix: matrix ? matrix.clone() : null, tag })
  }

  colliderRange(tag: string): [number, number] | null {
    return this.ranges.get(tag) ?? null
  }

  finalizeCollider(): void {
    if (this.collider) return
    let vertCount = 0
    let idxCount = 0
    for (const p of this.pending) {
      const pos = p.geometry.getAttribute('position')
      vertCount += pos.count
      idxCount += p.geometry.index ? p.geometry.index.count : pos.count
    }
    const positions = new Float32Array(vertCount * 3)
    const indices = new Uint32Array(idxCount)
    const v = new THREE.Vector3()
    let vo = 0
    let io = 0
    for (const p of this.pending) {
      const pos = p.geometry.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i)
        if (p.matrix) v.applyMatrix4(p.matrix)
        positions[(vo + i) * 3] = v.x
        positions[(vo + i) * 3 + 1] = v.y
        positions[(vo + i) * 3 + 2] = v.z
      }
      const index = p.geometry.index
      // 镜像变换会翻转三角形朝向，这里统一纠正回来
      const flip = p.matrix ? p.matrix.determinant() < 0 : false
      const count = index ? index.count : pos.count
      for (let i = 0; i < count; i += 3) {
        const a = (index ? index.getX(i) : i) + vo
        const b = (index ? index.getX(i + 1) : i + 1) + vo
        const c = (index ? index.getX(i + 2) : i + 2) + vo
        indices[io + i] = a
        indices[io + i + 1] = flip ? c : b
        indices[io + i + 2] = flip ? b : c
      }
      if (p.tag) this.ranges.set(p.tag, [vo, vo + pos.count])
      vo += pos.count
      io += count
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setIndex(new THREE.BufferAttribute(indices, 1))
    this.collider = new MeshBVH(geo)
    this.pending.length = 0
  }
}

export default function createWorld(g: Game): System {
  const world = new WorldImpl()
  return {
    name: 'world',
    init() {
      world.build(g)
      g.world = world
    },
  }
}
