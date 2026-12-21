// 地形网格：近处是烘焙好的高精度网格（可以站、可以爬），远处是一圈低精度的远山（只看不碰）。
//
// 近处网格是规则格网上裁出的一个圆盘：可游玩区域是圆的，方形的四角白白浪费三角形，
// 省下来的预算换成更细的格距（4/3 米），崖壁的台阶感会轻很多。

import * as THREE from 'three'
import { NEAR_RADIUS, terrainHeight, WORLD_RES, WORLD_SIZE } from './heightfield'

/** 用烘焙的高度数组生成近处地形的几何体（带法线）。只保留半径 NEAR_RADIUS 以内的格子。 */
export function buildTerrainGeometry(heights: Float32Array): THREE.BufferGeometry {
  const n = WORLD_RES
  const cell = WORLD_SIZE / (n - 1)
  const half = WORLD_SIZE / 2
  const at = (ix: number, iz: number) => heights[Math.min(n - 1, Math.max(0, iz)) * n + Math.min(n - 1, Math.max(0, ix))]
  const r2 = NEAR_RADIUS * NEAR_RADIUS

  // 圆盘内的顶点重新编号，圆外的不进缓冲
  const remap = new Int32Array(n * n).fill(-1)
  let count = 0
  for (let iz = 0; iz < n; iz++) {
    const z = -half + iz * cell
    for (let ix = 0; ix < n; ix++) {
      const x = -half + ix * cell
      if (x * x + z * z <= r2) remap[iz * n + ix] = count++
    }
  }

  const pos = new Float32Array(count * 3)
  const nor = new Float32Array(count * 3)
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const v = remap[iz * n + ix]
      if (v < 0) continue
      const i = v * 3
      pos[i] = -half + ix * cell
      pos[i + 1] = heights[iz * n + ix]
      pos[i + 2] = -half + iz * cell
      const dx = at(ix + 1, iz) - at(ix - 1, iz)
      const dz = at(ix, iz + 1) - at(ix, iz - 1)
      const nx = -dx
      const ny = 2 * cell
      const nz = -dz
      const l = Math.hypot(nx, ny, nz)
      nor[i] = nx / l
      nor[i + 1] = ny / l
      nor[i + 2] = nz / l
    }
  }

  const idx = new Uint32Array((n - 1) * (n - 1) * 6)
  let k = 0
  for (let iz = 0; iz < n - 1; iz++) {
    for (let ix = 0; ix < n - 1; ix++) {
      const ia = iz * n + ix
      const a = remap[ia]
      const b = remap[ia + 1]
      const c = remap[ia + n]
      const d = remap[ia + n + 1]
      if (a < 0 || b < 0 || c < 0 || d < 0) continue
      // 对角线沿着等高线切：连高度更接近的那一对角。陡崖上三角形顺着崖走，
      // 轮廓不出锯齿，攀爬时摸到的法线也更稳。
      const ha = heights[ia]
      const hb = heights[ia + 1]
      const hc = heights[ia + n]
      const hd = heights[ia + n + 1]
      const dAD = Math.abs(ha - hd)
      const dBC = Math.abs(hb - hc)
      const useBC = dBC < dAD - 1e-4 || (Math.abs(dBC - dAD) <= 1e-4 && ((ix + iz) & 1) === 1)
      if (useBC) {
        idx[k++] = a
        idx[k++] = c
        idx[k++] = b
        idx[k++] = b
        idx[k++] = c
        idx[k++] = d
      } else {
        idx[k++] = a
        idx[k++] = c
        idx[k++] = d
        idx[k++] = a
        idx[k++] = d
        idx[k++] = b
      }
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2))
  geo.setIndex(new THREE.BufferAttribute(idx.subarray(0, k), 1))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/**
 * 远山：极坐标的一圈圈网格，从近处圆盘的边缘铺到 extent。
 * 环距随半径变大——靠近圆盘处几米一圈，和近处网格接得上；远处几十米一圈，只留山影。
 */
export function buildFarGeometry(extent = 3000, segments = 720): THREE.BufferGeometry {
  const radii: number[] = []
  let r = NEAR_RADIUS - 9
  while (r < extent) {
    radii.push(r)
    r += Math.min(64, Math.max(4.5, 0.032 * (r - 380)))
  }
  radii.push(extent)

  const rings = radii.length
  const pos = new Float32Array(rings * segments * 3)
  for (let ir = 0; ir < rings; ir++) {
    const rr = radii[ir]
    // 伸进近处圆盘下面的几圈往下压，免得和近处网格打架
    const sink = 5 * smoothstep01((NEAR_RADIUS + 2.5 - rr) / 7)
    for (let ia = 0; ia < segments; ia++) {
      const a = (ia / segments) * Math.PI * 2
      const x = Math.cos(a) * rr
      const z = Math.sin(a) * rr
      const i = (ir * segments + ia) * 3
      pos[i] = x
      pos[i + 1] = terrainHeight(x, z) - sink
      pos[i + 2] = z
    }
  }
  const idx = new Uint32Array((rings - 1) * segments * 6)
  let k = 0
  for (let ir = 0; ir < rings - 1; ir++) {
    for (let ia = 0; ia < segments; ia++) {
      const ib = (ia + 1) % segments
      const a = ir * segments + ia
      const b = ir * segments + ib
      const c = (ir + 1) * segments + ia
      const d = (ir + 1) * segments + ib
      // 朝上的面：角度增加方向是 +x → +z，外圈在后
      idx[k++] = a
      idx[k++] = b
      idx[k++] = c
      idx[k++] = b
      idx[k++] = d
      idx[k++] = c
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(rings * segments * 2), 2))
  geo.setIndex(new THREE.BufferAttribute(idx, 1))
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

function smoothstep01(t: number): number {
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return t * t * (3 - 2 * t)
}
