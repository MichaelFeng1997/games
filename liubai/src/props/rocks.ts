// 石：圆球被几刀斜劈开（劈面是平的，转折是圆的），再按地形同一支笔画——斧劈皴、苔点、赭石的身子、青绿的头。
// 散石成组地放在水边、溪边、陡坡脚下、亭子台基旁；都登记碰撞体（可以站、可以爬）。

import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { mulberry32 } from '../core/math'
import { vnoise2 } from '../core/noise'
import type { Game } from '../core/types'
import { makePaintMaterial } from '../render/materials'
import { Builder } from './geom'
import { exclusions, inCircles, inSpawnView, placeMatrix, SpacingGrid, type Circle } from './place'
import { PROPS_FRAG } from './shade'

export interface RockShape {
  /** 劈面的个数 */
  cuts: number
  /** 劈面离中心多远（按半径） */
  cutDepth: [number, number]
  /** 上下压扁 */
  squash: number
  /** 底部压平的高度（-1 = 不压） */
  flatBottom: number
  /** 表面起伏 */
  bump: number
  detail: number
}

/**
 * 一块石头：单位大小（半径约 1），原点在底面中心附近（y = 0 是“地面”，底下还埋着一截）。
 * 顶点色 r = part（0），g = 离顶多近（0 底 … 1 顶），b = 每块石头的随机数。
 */
export function rockGeometry(seed: number, s: RockShape, part = 0, groundAt?: { y: number }): Builder {
  const rng = mulberry32(seed)
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, s.detail)
  geo.deleteAttribute('normal')
  geo.deleteAttribute('uv')
  geo = mergeVertices(geo, 1e-4)
  const P = geo.getAttribute('position') as THREE.BufferAttribute
  // 劈面：法线大多朝上、朝旁边（石头顶上的平台、侧面的劈面），很少朝下
  const planes: { n: THREE.Vector3; d: number }[] = []
  for (let k = 0; k < s.cuts; k++) {
    const a = rng() * Math.PI * 2
    const el = k === 0 ? 1.1 + rng() * 0.3 : (rng() - 0.25) * 1.1
    const n = new THREE.Vector3(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)).normalize()
    planes.push({ n, d: s.cutDepth[0] + rng() * (s.cutDepth[1] - s.cutDepth[0]) })
  }
  const u = new THREE.Vector3()
  const ph = rng() * 100
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < P.count; i++) {
    u.fromBufferAttribute(P, i).normalize()
    let R = 1 + s.bump * (vnoise2(u.x * 2.1 + ph, u.z * 2.1 + u.y * 1.3, 3) - 0.5)
    // 劈面：把伸出平面的部分压回平面上（软一点，转折处是圆的）
    for (const pl of planes) {
      const c = u.dot(pl.n)
      if (c > 0.05) {
        const lim = pl.d / c
        if (R > lim) R = lim + (R - lim) * 0.08
      }
    }
    const x = u.x * R
    let y = u.y * R * s.squash
    const z = u.z * R
    if (s.flatBottom > -1 && y < s.flatBottom) y = s.flatBottom + (y - s.flatBottom) * 0.25
    P.setXYZ(i, x, y, z)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  // 把“地面”放在 y = 0：底下埋进去约四分之一
  const ground = groundAt && groundAt.y !== undefined && Number.isFinite(groundAt.y) ? groundAt.y : minY + (maxY - minY) * 0.22
  if (groundAt) groundAt.y = ground
  for (let i = 0; i < P.count; i++) P.setY(i, P.getY(i) - ground)
  geo.computeVertexNormals()
  const b = new Builder()
  const shade = rng()
  const N = geo.getAttribute('normal')
  const I = geo.index!
  const p = new THREE.Vector3()
  const n = new THREE.Vector3()
  const h = maxY - ground
  for (let i = 0; i < P.count; i++) {
    p.fromBufferAttribute(P, i)
    n.fromBufferAttribute(N, i)
    b.vertex(p, n, p.x + p.z, p.y, [part / 10, Math.max(0, Math.min(1, p.y / Math.max(h, 0.01))), shade])
  }
  for (let i = 0; i < I.count; i += 3) b.tri(I.getX(i), I.getX(i + 1), I.getX(i + 2))
  geo.dispose()
  return b
}

/** 石头的画法：与地形同一支笔 */
export const STONE_GLSL = /* glsl */ `
/**
 * 石面：淡墨三层分阴阳，侧面斧劈、顶上点苔；赭石的身子，青或绿的头（每块石头按自己的随机数选）。
 * crownAmt：顶上上色的多少；pale：整体再淡一点（大石峰的远处）。
 */
vec3 stonePaint(vec3 N, float topness, float seed, float crownAmt, float scale, out float lineW) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  float lit = paintLit(N);
  float wob = surfNoise(wp * scale, 1.6) - 0.5;
  float fine = surfNoise(wp * scale + 7.0, 0.5) - 0.5;
  float form = lit + wob * 0.2 + fine * 0.08 - (1.0 - topness) * 0.08;
  vec2 w1 = washEdge(form, 0.32, 0.44);
  vec2 w2 = washEdge(form, 0.56, 0.68);
  float tone = 0.5 * w1.x + 0.5 * w2.x;
  float rim = max(w1.y, w2.y);
  float side = smoothstep(0.25, 0.75, 1.0 - abs(N.y));
  float up = smoothstep(0.45, 0.85, N.y);
  float v = mix(0.46, 0.94, tone) - rim * 0.06;
  vec3 col = inkWash(v);

  // 皴：侧面斧劈 + 披麻，顶上苔点。小石头上笔触按比例放细（scale），不然一块石头上只落得下一两笔
  float dens = side * (0.35 + 0.65 * (1.0 - tone));
  vec4 cs = cunInk(wp * scale, N, dist * scale, vec3(dens * 0.7, dens * 0.95, up * (0.3 + 0.5 * topness)));
  // 颜料：赭石的身子（背光深），头上淡淡的青或绿，顺着朝上的面往下渗，边是碎的
  float ochre = (0.22 + 0.38 * (1.0 - tone)) * (1.0 - up * 0.5);
  col = layPigment(col, granulate(mix(C_OCHRE_PALE, C_OCHRE, 0.2 + 0.5 * (1.0 - tone)), wp, dist), ochre, PIG_OCHRE, wp);
  float crown = smoothstep(0.25, 0.85, topness * 0.7 + up * 0.55 + wob * 0.5 + fine * 0.25) * crownAmt;
  bool blueHead = seed > 0.5;
  vec3 gc = mix(C_MALACHITE_PALE, C_MALACHITE, 0.1 + 0.5 * (1.0 - tone));
  vec3 bc = mix(C_AZURITE_PALE, C_AZURITE, 0.1 + 0.5 * (1.0 - tone));
  col = layPigment(col, granulate(gc, wp, dist), blueHead ? crown * 0.3 : crown, PIG_GREEN, wp);
  if (blueHead) col = layPigment(col, granulate(bc, wp, dist), crown, PIG_BLUE, wp);

  float dry = mix(1.0, smoothstep(0.22, 0.66, cs.a), 0.5);
  float cun = max(cs.r * 0.75 * dry, cs.g * 0.9);
  float moss = cs.b;
  col = mix(col, mix(INK, col * 0.5, 0.3), max(cun, moss * 0.9));
  lineW = 1.0;
  return col;
}
`

export function makeStoneMaterial() {
  return makePaintMaterial({
    name: 'stone',
    id: 30,
    idVariation: 20,
    vertexColors: true,
    fragment: /* glsl */ `
${PROPS_FRAG}
${STONE_GLSL}
void paint(inout vec3 col, inout float line, vec3 N) {
  float lw;
  col = stonePaint(N, vColor.g, fract(vColor.b + vRand), 0.6, 3.0, lw);
  line = lw;
}
`,
  })
}

export interface RocksHandle {
  /** 额外放一块石头（在 init 阶段，build 之前） */
  place(x: number, y: number, z: number, scale: number, yaw: number, opts?: { variant?: number; sy?: number; tilt?: number }): void
  build(): void
}

const SHAPES: RockShape[] = [
  // 方硬的块石
  { cuts: 8, cutDepth: [0.42, 0.72], squash: 0.8, flatBottom: -0.4, bump: 0.16, detail: 3 },
  // 卧石
  { cuts: 6, cutDepth: [0.5, 0.8], squash: 0.6, flatBottom: -0.3, bump: 0.2, detail: 3 },
  // 立石
  { cuts: 7, cutDepth: [0.4, 0.7], squash: 1.4, flatBottom: -0.5, bump: 0.18, detail: 3 },
  // 平顶的台石
  { cuts: 9, cutDepth: [0.38, 0.66], squash: 0.75, flatBottom: -0.35, bump: 0.14, detail: 3 },
]

export function createRocks(g: Game, extraExcl: Circle[], avoid: SpacingGrid): RocksHandle {
  const world = g.world
  const layout = world.layout
  const mat = makeStoneMaterial()
  // 碰撞体用粗一级的同一块石头（“地面”对齐到细的那块）
  const grounds = SHAPES.map(() => ({ y: NaN }))
  const variants = SHAPES.map((s, i) => ({ geo: rockGeometry(101 + i * 17, s, 0, grounds[i]), mats: [] as THREE.Matrix4[] }))
  const colliders = SHAPES.map((s, i) => rockGeometry(101 + i * 17, { ...s, detail: 2 }, 0, grounds[i]).buildPositions())

  const rocks: RocksHandle = {
    place(x, y, z, scale, yaw, opts = {}) {
      const v = opts.variant ?? Math.floor(Math.abs(Math.sin(x * 12.9898 + z * 78.233)) * 43758.5) % variants.length
      const sy = opts.sy ?? 1
      const tilt = opts.tilt ?? 0
      variants[v].mats.push(placeMatrix(x, y, z, yaw, scale, scale * sy, tilt, tilt * 0.6))
    },
    build() {
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i]
        if (!v.mats.length) continue
        const geo = v.geo.build()
        const mesh = new THREE.InstancedMesh(geo, mat, v.mats.length)
        v.mats.forEach((m, k) => {
          mesh.setMatrixAt(k, m)
          world.addCollider(colliders[i], m)
        })
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
        mesh.name = `rocks-${i}`
        g.scene.add(mesh)
      }
    },
  }

  // ── 散石：成组，放在水边、溪边、陡坡脚下 ──
  const rng = mulberry32(4242)
  const excl = [...exclusions(layout), ...extraExcl]
  const grid = new SpacingGrid(6)
  const R = layout.playRadius
  let n = 0
  for (let tries = 0; tries < 9000 && n < 120; tries++) {
    const a = rng() * Math.PI * 2
    const r = Math.sqrt(rng()) * R
    const x = Math.cos(a) * r
    const z = Math.sin(a) * r
    const h = world.heightAt(x, z)
    const slope = world.slopeAt(x, z)
    // 适合放石头的地方：水边（高出水面 0.2～2.5 米）、陡坡脚（坡度刚开始变陡）
    const shore = h > 0.15 && h < 2.6 ? 1 : 0
    const foot = slope > 0.12 && slope < 0.4 ? 0.6 : 0
    const want = Math.max(shore, foot) * vnoise2(x * 0.02, z * 0.02, 31)
    if (want < 0.35 || rng() > want) continue
    if (inCircles(excl, x, z, 2) || inSpawnView(layout, x, z) || !grid.free(x, z, 9) || !avoid.free(x, z, 1.5)) continue
    if (world.waterLevelAt(x, z) > h - 0.1) continue
    // 一组：一大带两三小
    const k = 1 + Math.floor(rng() * 4)
    const big = 1.0 + rng() * rng() * 2.6
    for (let j = 0; j < k; j++) {
      const ang = rng() * Math.PI * 2
      const d = j === 0 ? 0 : big * (1.0 + rng() * 0.8)
      const px = x + Math.cos(ang) * d
      const pz = z + Math.sin(ang) * d
      const s = j === 0 ? big : big * (0.3 + rng() * 0.35)
      const py = world.heightAt(px, pz)
      rocks.place(px, py, pz, s, rng() * Math.PI * 2, { tilt: (rng() - 0.5) * 0.25 })
    }
    grid.add(x, z, big * 2)
    avoid.add(x, z, big * 1.5)
    n++
  }
  return rocks
}

