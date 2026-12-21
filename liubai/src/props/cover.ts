// 地被与芦苇：草（几笔撇出去的草叶）、野花（一根茎、一点花）、蕨（一道弯的叶轴、两排小叶）、芦苇（高的叶 + 穗）。
//
// 草、花、蕨只在相机周围 ~60 米里摆：全图预先撒好候选点（按地面、坡、噪声成丛），分到 24 米的格子里；
// 相机走动时把附近格子里的点装进实例（越远越稀），着色器里在远处把它们压扁进地面，不跳。
// 主角走过，草往两边倒；风吹，一阵一阵地伏。
// 芦苇长在浅水里（芦苇荡、湖边浅滩），数量固定，两级细节。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { vnoise2 } from '../core/noise'
import type { Game } from '../core/types'
import { makePaintMaterial } from '../render/materials'
import { Builder } from './geom'
import { LodInstances } from './lod'
import { exclusions, inCircles, placeMatrix } from './place'
import { PROPS_FRAG, PROPS_SWAY } from './shade'

const UP = new THREE.Vector3(0, 1, 0)

/** 一片叶：从 base 往 dir 方向，弯下去（bend），宽 w，长 len。r 通道写部件号，g 写离根的比例 */
function blade(b: Builder, base: THREE.Vector3, yaw: number, len: number, w: number, bend: number, part: number, seg: number, shade: number): void {
  const d = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
  const side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const start = b.count
  for (let i = 0; i <= seg; i++) {
    const t = i / seg
    // 先往上，再顺着 d 弯下去
    const ang = bend * t * t
    const p = base.clone().addScaledVector(UP, len * t * Math.cos(ang * 0.8)).addScaledVector(d, len * t * Math.sin(ang * 0.8) * 0.9)
    const ww = w * (1 - t) * (i === 0 ? 0.6 : 1)
    const n = new THREE.Vector3().crossVectors(side, UP).normalize().lerp(UP, 0.4).normalize()
    b.vertex(p.clone().addScaledVector(side, ww), n, 0, t, [part / 10, t, shade])
    b.vertex(p.clone().addScaledVector(side, -ww), n, 1, t, [part / 10, t, shade])
  }
  for (let i = 0; i < seg; i++) {
    const a = start + i * 2
    b.quad(a, a + 1, a + 3, a + 2)
    b.quad(a, a + 2, a + 3, a + 1)
  }
}

function grassTuft(seed: number): Builder {
  const rng = mulberry32(seed)
  const b = new Builder()
  const n = 5 + Math.floor(rng() * 4)
  for (let i = 0; i < n; i++) {
    const yaw = rng() * Math.PI * 2
    const base = new THREE.Vector3((rng() - 0.5) * 0.18, -0.03, (rng() - 0.5) * 0.18)
    blade(b, base, yaw, 0.28 + rng() * 0.3, 0.018 + rng() * 0.01, 0.6 + rng() * 1.2, 0, 3, rng())
  }
  return b
}

function flower(seed: number): Builder {
  const rng = mulberry32(seed)
  const b = new Builder()
  // 两三片叶
  for (let i = 0; i < 3; i++) blade(b, new THREE.Vector3(0, -0.02, 0), rng() * 6.28, 0.18 + rng() * 0.1, 0.02, 1.2, 0, 2, rng())
  // 茎 + 花头（几片小瓣，平放）
  const h = 0.38 + rng() * 0.2
  blade(b, new THREE.Vector3(0, -0.02, 0), rng() * 6.28, h, 0.008, 0.25, 0, 3, 0.5)
  const top = new THREE.Vector3(0, h * 0.98, 0)
  const petals = 5
  for (let k = 0; k < petals; k++) {
    const a = (k / petals) * Math.PI * 2
    const base = b.count
    const c = top.clone()
    const p1 = top.clone().add(new THREE.Vector3(Math.cos(a - 0.35) * 0.05, 0.01, Math.sin(a - 0.35) * 0.05))
    const p2 = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.075, 0.02, Math.sin(a) * 0.075))
    const p3 = top.clone().add(new THREE.Vector3(Math.cos(a + 0.35) * 0.05, 0.01, Math.sin(a + 0.35) * 0.05))
    for (const p of [c, p1, p2, p3]) b.vertex(p, UP, 0, 1, [0.1, 1, 0.5])
    b.quad(base, base + 1, base + 2, base + 3)
    b.quad(base, base + 3, base + 2, base + 1)
  }
  return b
}

function fern(seed: number): Builder {
  const rng = mulberry32(seed)
  const b = new Builder()
  const n = 4 + Math.floor(rng() * 3)
  for (let i = 0; i < n; i++) {
    const yaw = (i / n) * Math.PI * 2 + rng() * 0.5
    const len = 0.45 + rng() * 0.25
    // 叶轴
    blade(b, new THREE.Vector3(0, -0.02, 0), yaw, len, 0.01, 1.4, 2, 4, rng())
    // 两排小叶：沿叶轴取点，往两边各一片短叶
    const d = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
    for (let k = 2; k <= 7; k++) {
      const t = k / 8
      const ang = 1.4 * t * t
      const p = new THREE.Vector3(0, -0.02, 0).addScaledVector(UP, len * t * Math.cos(ang * 0.8)).addScaledVector(d, len * t * Math.sin(ang * 0.8) * 0.9)
      for (const sgn of [-1, 1]) blade(b, p, yaw + sgn * 1.25, 0.09 * (1.1 - t), 0.014, 1.6, 2, 1, rng())
    }
  }
  return b
}

function reedClump(seed: number, detail: 'hi' | 'lo'): Builder {
  const rng = mulberry32(seed)
  const b = new Builder()
  const n = detail === 'hi' ? 14 + Math.floor(rng() * 6) : 7
  for (let i = 0; i < n; i++) {
    const r2 = mulberry32(seed * 31 + i)
    const yaw = r2() * Math.PI * 2
    const base = new THREE.Vector3((r2() - 0.5) * 0.7, -0.4, (r2() - 0.5) * 0.7)
    const len = 1.4 + r2() * 0.9
    blade(b, base, yaw, len, 0.025 + r2() * 0.01, 0.35 + r2() * 0.7, 3, detail === 'hi' ? 4 : 2, r2())
    // 穗：三分之一的叶梢上一束，略垂
    if (r2() < 0.35) {
      const ang = (0.35 + 0.5) * 0.8
      const d = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
      const tip = base.clone().addScaledVector(UP, len * Math.cos(ang * 0.6)).addScaledVector(d, len * Math.sin(ang * 0.6) * 0.6)
      blade(b, tip.clone().addScaledVector(UP, -0.05), yaw + 0.3, 0.32, 0.045, 1.4, 4, 3, r2())
    }
  }
  return b
}

/** 船身（船头 xz、船尾 xz）：芦苇被船分开（game/boat.ts 每帧写） */
export const BOAT_PUSH = { value: new THREE.Vector4(1e6, 1e6, 1e6, 1e6) }

const COVER_VERT = /* glsl */ `
${PROPS_SWAY}
uniform float uCoverR;
uniform vec4 uBoatPush;
/** 草：离相机这段距离（米）里压下去——再远的草叶只剩根上一点浓墨，像一地小虫 */
uniform vec2 uCoverNear;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float h = max(position.y, 0.0);
  // 风
  wp = lbSway(wp, h * 1.6, 0.9, 1.0);
  // 主角走过：往两边倒、往下伏
  vec2 d = wp.xz - uPlayerPos.xz;
  float L = length(d);
  float near = (1.0 - smoothstep(0.25, 1.4, L)) * step(abs(wp.y - uPlayerPos.y), 2.0);
  wp.xz += (L > 1e-3 ? d / L : vec2(0.0)) * near * h * 1.1;
  wp.y -= near * h * 0.45;
  // 船：离船身中线（船头—船尾一段）近的芦苇往两边倒（只有芦苇的材质给了 uBoatPush）
  if (uBoatPush.x < 1e5 && abs(uBoatPush.x) + abs(uBoatPush.y) > 0.0) {
    vec2 ba = uBoatPush.xy - uBoatPush.zw;
    vec2 pa = wp.xz - uBoatPush.zw;
    float kk = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
    vec2 off = pa - ba * kk;
    float bl = length(off);
    // 船头那一头分得最开（水从船头两边推开），船尾那头已经合拢一点
    float bn = (1.0 - smoothstep(0.5, 1.5, bl)) * mix(0.6, 1.0, kk);
    wp.xz += (bl > 1e-3 ? off / bl : vec2(0.0)) * bn * h * 0.9;
    wp.y -= bn * h * 0.35;
  }
  // 远处：慢慢压扁进地面（地被只在相机附近摆，边上不跳）
  if (uCoverR > 0.0) {
    float dxz = distance(wp.xz, uCamPos.xz);
    float fade = smoothstep(uCoverR * 0.7, uCoverR, dxz);
    if (uCoverNear.y > 0.0) fade = max(fade, smoothstep(uCoverNear.x, uCoverNear.y, distance(wp, uCamPos)));
    // 从高处往下看（滑翔、过场的高机位）：草叶竖着的一笔从上面看只剩一个墨点，满地都是黑点不像画——
    // 相机高出这丛草好几米、又是俯看的角度，就压进地里
    float camH = uCamPos.y - wp.y;
    float topDown = smoothstep(4.0, 9.0, camH) * smoothstep(0.1, 0.24, camH / max(dxz, 0.5));
    // 根上那一小块平的墨渍（h≈0）也一起沉下去：从上面看，满地黑点就是它
    wp.y -= (h + 0.35) * max(fade, topDown);
  }
}
`

const COVER_FRAG = /* glsl */ `
${PROPS_FRAG}
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  vec3 wp = vWorldPos;
  float t = vColor.g;
  float seed = fract(vColor.b + vRand * 3.7);
  line = 0.0;
  lbLineN = vec3(0.0, 1.0, 0.0);
  if (part == 0 || part == 2 || part == 3) {
    // 草叶：一笔墨，根浓梢淡（笔走到梢上干了）；有了石绿罩一点绿，芦苇罩赭
    vec3 c = mix(inkWash(0.22), inkWash(0.62), smoothstep(0.1, 1.0, t));
    if (part == 3) {
      c = mix(inkWash(0.3), inkWash(0.7), t);
      c = layPigment(c, mix(C_OCHRE, C_OCHRE_PALE, t), 0.45 + 0.3 * t * seed, PIG_OCHRE, wp);
      c = layPigment(c, C_MALACHITE_DEEP, 0.35 * (1.0 - t), PIG_GREEN, wp);
    } else {
      c = layPigment(c, mix(C_MALACHITE_DEEP, C_MALACHITE, t), 0.5 + 0.3 * seed, PIG_GREEN, wp);
    }
    col = c;
  } else if (part == 4) {
    // 芦花：淡赭的一束，梢上白
    col = layPigment(inkWash(mix(0.6, 0.92, t)), C_OCHRE_PALE, 0.6, PIG_OCHRE, wp);
  } else {
    // 花：按株随机——白、赭黄、石青、朱红（颜色要先找到）
    vec3 c = inkWash(0.95);
    if (seed < 0.3) c = layPigment(c, C_CINNABAR, 0.9, PIG_RED, wp);
    else if (seed < 0.55) c = layPigment(c, C_AZURITE, 0.85, PIG_BLUE, wp);
    else if (seed < 0.8) c = layPigment(c, C_GOLD, 0.8, PIG_OCHRE, wp);
    col = c;
    line = 0.4;
  }
}
`

interface Pool {
  mesh: THREE.InstancedMesh
  cells: Map<number, Float32Array>
  max: number
  /** 摆放半径与远处的稀疏程度 */
  R: number
}

export interface CoverHandle {
  update(dt: number, force?: boolean): void
}

const CELL = 24

export function buildCover(g: Game, avoid: (x: number, z: number) => boolean): CoverHandle {
  const world = g.world
  const layout = world.layout
  const excl = exclusions(layout).map((c) => ({ ...c, r: c.r * 0.5 }))
  const R = 58
  const matCover = makePaintMaterial({
    name: 'ground-cover',
    id: 70,
    idVariation: 4,
    vertexColors: true,
    vertex: COVER_VERT,
    fragment: COVER_FRAG,
    uniforms: { uCoverR: { value: R }, uCoverNear: { value: new THREE.Vector2(0, 0) } },
  })
  const matGrass = makePaintMaterial({
    name: 'ground-cover-grass',
    id: 70,
    idVariation: 4,
    vertexColors: true,
    vertex: COVER_VERT,
    fragment: COVER_FRAG,
    uniforms: { uCoverR: { value: R }, uCoverNear: { value: new THREE.Vector2(18, 36) } },
  })
  // 三种：草（两个形状合一个网格）、花、蕨
  const grassB = new Builder()
  grassB.append(grassTuft(11))
  const grassGeo = grassB.build()
  const flowerGeo = flower(21).build()
  const fernGeo = fern(31).build()

  // ── 候选点：全图每 2.2 米一个抖动的格点，按噪声成丛 ──
  const rng = mulberry32(8080)
  const key = (cx: number, cz: number) => (cx + 100) * 1000 + (cz + 100)
  const add = (map: Map<number, number[]>, x: number, z: number, y: number, yaw: number, s: number) => {
    const k = key(Math.floor(x / CELL), Math.floor(z / CELL))
    let a = map.get(k)
    if (!a) map.set(k, (a = []))
    a.push(x, y, z, yaw, s)
  }
  const gm = new Map<number, number[]>()
  const fm = new Map<number, number[]>()
  const em = new Map<number, number[]>()
  const pr = layout.playRadius + 30
  const STEP = 2.2
  for (let x = -pr; x < pr; x += STEP) {
    for (let z = -pr; z < pr; z += STEP) {
      const px = x + (rng() - 0.5) * STEP
      const pz = z + (rng() - 0.5) * STEP
      if (px * px + pz * pz > pr * pr) continue
      const surf = world.surfaceAt(px, pz)
      if (surf !== 'grass') continue
      const slope = world.slopeAt(px, pz)
      if (slope > 0.4) continue
      const y = world.heightAt(px, pz)
      if (world.waterLevelAt(px, pz) > y - 0.1) continue
      if (inCircles(excl, px, pz) || avoid(px, pz)) continue
      const n = vnoise2(px * 0.045, pz * 0.045, 17)
      const r = rng()
      if (n > 0.52 && r < 0.75) add(gm, px, pz, y, rng() * 6.28, 0.8 + rng() * 0.6)
      else if (n > 0.4 && r < 0.25) add(gm, px, pz, y, rng() * 6.28, 0.7 + rng() * 0.4)
      // 花：草丛边上零星几株；蕨：背阴的坡脚（坡稍陡、噪声另一相）
      if (n > 0.48 && n < 0.6 && rng() < 0.07) add(fm, px + 0.6, pz - 0.4, world.heightAt(px + 0.6, pz - 0.4), rng() * 6.28, 0.9 + rng() * 0.4)
      const n2 = vnoise2(px * 0.03 + 50, pz * 0.03, 23)
      if (slope > 0.12 && n2 > 0.6 && rng() < 0.3) add(em, px - 0.5, pz + 0.5, world.heightAt(px - 0.5, pz + 0.5), rng() * 6.28, 0.8 + rng() * 0.5)
    }
  }
  const pack = (m: Map<number, number[]>) => {
    const out = new Map<number, Float32Array>()
    for (const [k, v] of m) out.set(k, new Float32Array(v))
    return out
  }
  const mk = (geo: THREE.BufferGeometry, name: string, cells: Map<number, Float32Array>, max: number, r: number, mat = matCover): Pool => {
    const mesh = new THREE.InstancedMesh(geo, mat, max)
    mesh.name = name
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    g.scene.add(mesh)
    return { mesh, cells, max, R: r }
  }
  const pools = [mk(grassGeo, 'cover-grass', pack(gm), 4200, 40, matGrass), mk(flowerGeo, 'cover-flowers', pack(fm), 500, R * 0.8), mk(fernGeo, 'cover-ferns', pack(em), 700, R * 0.85)]

  // ── 芦苇：浅水（水深 0.05–0.7 米），成丛；两级细节 ──
  const reedMats: THREE.Matrix4[] = []
  for (let x = -pr; x < pr; x += 2.6) {
    for (let z = -pr; z < pr; z += 2.6) {
      const px = x + (rng() - 0.5) * 2.6
      const pz = z + (rng() - 0.5) * 2.6
      const wl = world.waterLevelAt(px, pz)
      if (wl === -Infinity) continue
      const y = world.heightAt(px, pz)
      const depth = wl - y
      if (depth < 0.05 || depth > 0.7) continue
      if (inCircles(excl, px, pz)) continue
      const n = vnoise2(px * 0.06, pz * 0.06, 41)
      if (n < 0.45 || rng() > 0.8) continue
      reedMats.push(placeMatrix(px, y, pz, rng() * 6.28, 0.8 + rng() * 0.5, 0.75 + rng() * 0.5))
    }
  }
  const reeds = new LodInstances(g.scene, 'reeds', reedClump(51, 'hi').build(), reedClump(51, 'lo').build(), makePaintMaterial({
    name: 'reeds',
    id: 72,
    idVariation: 6,
    vertexColors: true,
    vertex: COVER_VERT,
    fragment: COVER_FRAG,
    uniforms: { uCoverR: { value: 0 }, uCoverNear: { value: new THREE.Vector2(0, 0) }, uBoatPush: BOAT_PUSH },
  }), reedMats, 60)

  const last = new THREE.Vector3(1e9, 0, 0)
  let timer = 0
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const sc = new THREE.Vector3()
  const pos = new THREE.Vector3()
  const fill = (p: Pool, cam: THREE.Vector3) => {
    let n = 0
    const c0x = Math.floor((cam.x - p.R) / CELL)
    const c1x = Math.floor((cam.x + p.R) / CELL)
    const c0z = Math.floor((cam.z - p.R) / CELL)
    const c1z = Math.floor((cam.z + p.R) / CELL)
    const R2 = p.R * p.R
    for (let cx = c0x; cx <= c1x && n < p.max; cx++) {
      for (let cz = c0z; cz <= c1z && n < p.max; cz++) {
        const a = p.cells.get(key(cx, cz))
        if (!a) continue
        for (let i = 0; i < a.length && n < p.max; i += 5) {
          const dx = a[i] - cam.x
          const dz = a[i + 2] - cam.z
          const d2 = dx * dx + dz * dz
          if (d2 > R2) continue
          // 远处稀一些（按点自己的随机数决定留不留，镜头动了也不闪）
          const keep = 1 - 0.6 * Math.min(1, Math.max(0, (Math.sqrt(d2) - p.R * 0.35) / (p.R * 0.65)))
          if ((a[i + 3] * 0.159) % 1 > keep) continue
          pos.set(a[i], a[i + 1], a[i + 2])
          q.setFromAxisAngle(UP, a[i + 3])
          sc.setScalar(a[i + 4])
          m.compose(pos, q, sc)
          p.mesh.setMatrixAt(n++, m)
        }
      }
    }
    p.mesh.count = n
    p.mesh.instanceMatrix.needsUpdate = true
  }
  return {
    update(dt, force) {
      const cam = g.camera.position
      reeds.update(g.camera, dt, force)
      timer -= dt
      if (!force && (timer > 0 || cam.distanceToSquared(last) < 16)) return
      timer = 0.3
      last.copy(cam)
      for (const p of pools) fill(p, cam)
    },
  }
}
