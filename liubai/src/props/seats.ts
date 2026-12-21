// 坐石：观瀑、回望两处各一块平顶的卧石，可以坐，也可以站上去、爬上去。
// 和散石同一支笔（rocks.ts 的 stonePaint）：侧面斧劈、顶上点苔、赭石的身子、青绿的头。
// 顶面是削平的（人要坐得稳），侧面几刀斜劈，底下埋进土里一截。

import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { mulberry32 } from '../core/math'
import { vnoise2 } from '../core/noise'
import type { Game } from '../core/types'
import { Builder } from './geom'
import { makeStoneMaterial } from './rocks'

export interface SeatStoneSpec {
  x: number
  z: number
  /** 顶面离地多高（米，按这一点的地面算） */
  top: number
  /** 平面上的半径（米）：x 向、z 向 */
  rx: number
  rz: number
  yaw: number
  seed: number
}

/** 一块坐石：单位里 x、z 半径 1，顶面在 y = 1，地面在 y = 0（往下埋 0.35） */
function stoneGeometry(seed: number, detail: number): Builder {
  const rng = mulberry32(seed)
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail)
  geo.deleteAttribute('normal')
  geo.deleteAttribute('uv')
  geo = mergeVertices(geo, 1e-4)
  const P = geo.getAttribute('position') as THREE.BufferAttribute
  // 侧面几刀：法线大体水平，略朝上
  const planes: { n: THREE.Vector3; d: number }[] = []
  const cuts = 5
  for (let k = 0; k < cuts; k++) {
    const a = (k / cuts) * Math.PI * 2 + (rng() - 0.5) * 0.9
    const el = (rng() - 0.3) * 0.5
    planes.push({ n: new THREE.Vector3(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)).normalize(), d: 0.7 + rng() * 0.2 })
  }
  const u = new THREE.Vector3()
  const ph = rng() * 100
  for (let i = 0; i < P.count; i++) {
    u.fromBufferAttribute(P, i).normalize()
    let R = 1 + 0.12 * (vnoise2(u.x * 2.3 + ph, u.z * 2.3 + u.y * 1.4, 5) - 0.5)
    for (const pl of planes) {
      const c = u.dot(pl.n)
      if (c > 0.05) {
        const lim = pl.d / c
        if (R > lim) R = lim + (R - lim) * 0.08
      }
    }
    // 竖向：上半身是方的（侧面陡），下半身收进土里
    let y = u.y * R
    const x = u.x * R
    const z = u.z * R
    // 顶面削平：0.55 以上压平，边上留一点圆
    const cap = 0.55
    if (y > cap) y = cap + (y - cap) * 0.04
    // 底：-0.6 以下压平
    if (y < -0.6) y = -0.6 + (y + 0.6) * 0.2
    // 换成单位：顶面 y = 1，底 = -0.35 以下
    P.setXYZ(i, x, ((y + 0.6) / (cap + 0.6)) * 1.35 - 0.35, z)
  }
  geo.computeVertexNormals()
  const b = new Builder()
  const N = geo.getAttribute('normal')
  const I = geo.index!
  const p = new THREE.Vector3()
  const n = new THREE.Vector3()
  const shade = rng()
  for (let i = 0; i < P.count; i++) {
    p.fromBufferAttribute(P, i)
    n.fromBufferAttribute(N, i)
    b.vertex(p, n, p.x + p.z, p.y, [0, Math.max(0, Math.min(1, p.y)), shade])
  }
  for (let i = 0; i < I.count; i += 3) b.tri(I.getX(i), I.getX(i + 1), I.getX(i + 2))
  geo.dispose()
  return b
}

/** 摆坐石（在 init 里，碰撞体合并之前）。返回每块石头顶面的世界高度 */
export function buildSeatStones(g: Game, specs: SeatStoneSpec[]): number[] {
  if (!specs.length) return []
  const mat = makeStoneMaterial()
  const all = new Builder()
  const tops: number[] = []
  for (const s of specs) {
    // 地面取几点里最低的，免得一边悬空
    let gy = Infinity
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2
      gy = Math.min(gy, g.world.heightAt(s.x + Math.cos(a) * s.rx * 0.8, s.z + Math.sin(a) * s.rz * 0.8))
    }
    gy = Math.min(gy, g.world.heightAt(s.x, s.z))
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(s.x, gy, s.z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw),
      new THREE.Vector3(s.rx, s.top, s.rz),
    )
    all.append(stoneGeometry(s.seed, 3), m)
    g.world.addCollider(stoneGeometry(s.seed, 1).build(), m)
    tops.push(gy + s.top)
  }
  const mesh = new THREE.Mesh(all.build(), mat)
  mesh.name = 'seat-stones'
  g.scene.add(mesh)
  return tops
}
