// 圭角的折线模型，勾线分组号 242；点化以后的成景 'heron'（一笔鹭）。
//
// 圭角是“折线搭成的鸟”：每一段都是直的、方的，起笔一个钉头、收笔鼠尾（钉头鼠尾——它的笔病），
// 身子是几块墨灰的棱面。整只鸟每秒按 12 格“跳线”（像逐格动画里线条自己在抖）：浑身发抖就是这个，
// 起手时抖得最凶。翅膀三档：收着、张开扑（逐格的三个姿势）、俯冲时往后掠。
// 每帧在 CPU 上重拼本地空间的顶点（不到 800 个），位置、朝向、俯仰交给 root。
//
// 顶点色 r = 部件（0 笔、1 钉头、2 身子、3 眼），g = 笔内的位置（0 起笔 … 1 收笔），b = 每段的随机数。
//
// 鹭：点化以后停在原处的一笔白鹭——白身子、墨脚、赭石的喙。几根管子拼成“一笔”：顶点色 g 是整只鹭的笔顺，
// uDraw 从 0 走到 1 就是一笔画出来。勾线分组号 196（OUTLINE_GROUP.heron）。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import { OUTLINE_GROUP, type Game } from '../../core/types'
import { makePaintMaterial } from '../../render/materials'
import { Builder, bezier3, tube } from '../../props/geom'
import { registerSceneryKind } from '../scenery'

/** 圭角的姿势（每帧由大脑写） */
export interface PolyPose {
  /** 0 收着 … 1 张开 */
  wing: number
  /** 扑翅：-1 往下 … 1 往上（逐格的） */
  flap: number
  /** 0..1 往后掠（俯冲） */
  sweep: number
  /** 0..1 蹲（起手前压低） */
  crouch: number
  /** 跳线的幅度（米） */
  tremble: number
  /** 跳线的格子号（按 12 格每秒数） */
  tick: number
}

export interface PolyBird {
  readonly root: THREE.Group
  readonly mesh: THREE.Mesh
  readonly pose: PolyPose
  /** 0 墨 … 1 褪成炭稿 */
  brk: number
  /** 0..1 眼亮 */
  eye: number
  /** 0..1 化开 */
  fade: number
  /** 站着时的高（米） */
  readonly height: number
  /** 按 pose 重拼顶点、写材质 */
  sync(): void
  dispose(): void
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

/** 一段笔：from → to，起笔粗 r */
interface Seg {
  a: string
  b: string
  r: number
}

const SEGS: Seg[] = [
  // 腿：脚 → 膝 → 胯，左右各一
  { a: 'fL', b: 'kL', r: 0.03 },
  { a: 'kL', b: 'hL', r: 0.034 },
  { a: 'fR', b: 'kR', r: 0.03 },
  { a: 'kR', b: 'hR', r: 0.034 },
  // 背脊一笔：胸 → 背 → 尾根
  { a: 'C', b: 'B', r: 0.045 },
  { a: 'B', b: 'T', r: 0.042 },
  // 尾：两根
  { a: 'T', b: 'tt1', r: 0.042 },
  { a: 'T', b: 'tt2', r: 0.038 },
  // 颈、头、喙（喙就是那个“圭角”）、冠
  { a: 'C', b: 'N', r: 0.05 },
  { a: 'N', b: 'H', r: 0.048 },
  { a: 'H', b: 'K', r: 0.05 },
  { a: 'H', b: 'cr', r: 0.03 },
  // 翅：肩 → 肘 → 腕 → 梢
  { a: 'sL', b: 'eL', r: 0.05 },
  { a: 'eL', b: 'wL', r: 0.046 },
  { a: 'wL', b: 'tL', r: 0.042 },
  { a: 'sR', b: 'eR', r: 0.05 },
  { a: 'eR', b: 'wR', r: 0.046 },
  { a: 'wR', b: 'tR', r: 0.042 },
]

/** 身子的棱面（三角形，用点名） */
const BODY: [string, string, string][] = [
  ['C', 'B', 'sl'],
  ['B', 'T', 'sl'],
  ['T', 'U', 'sl'],
  ['U', 'C', 'sl'],
  ['B', 'C', 'sr'],
  ['T', 'B', 'sr'],
  ['U', 'T', 'sr'],
  ['C', 'U', 'sr'],
]

/** 站着、收翅时的骨架（本地，朝 -Z，脚底在原点） */
const REST: Record<string, THREE.Vector3> = {
  fL: V(-0.09, 0, -0.02),
  kL: V(-0.1, 0.24, 0.07),
  hL: V(-0.07, 0.46, -0.02),
  fR: V(0.09, 0, -0.02),
  kR: V(0.1, 0.24, 0.07),
  hR: V(0.07, 0.46, -0.02),
  C: V(0, 0.74, -0.26),
  B: V(0, 0.88, 0.12),
  T: V(0, 0.64, 0.36),
  U: V(0, 0.45, 0.0),
  sl: V(-0.16, 0.67, -0.02),
  sr: V(0.16, 0.67, -0.02),
  tt1: V(-0.07, 0.38, 0.82),
  tt2: V(0.07, 0.44, 0.84),
  N: V(0, 1.02, -0.17),
  H: V(0, 1.17, -0.06),
  K: V(0, 1.08, -0.56),
  cr: V(0, 1.26, 0.14),
  eye: V(0, 1.14, -0.16),
}

/** 翅（左边；右边镜像）：收、张、掠 */
const WING_FOLD = [V(-0.14, 0.82, -0.1), V(-0.18, 0.68, 0.16), V(-0.15, 0.58, 0.38), V(-0.1, 0.5, 0.6)]
const WING_SPREAD = [V(-0.14, 0.82, -0.1), V(-0.62, 0.94, 0.0), V(-1.02, 0.82, 0.14), V(-1.5, 0.98, 0.3)]
const WING_SWEEP = [V(-0.14, 0.82, -0.1), V(-0.36, 0.86, 0.22), V(-0.55, 0.78, 0.5), V(-0.7, 0.82, 0.9)]

/** 每个 Seg 16 顶点（四面各四），钉头 24（八面体），身子 24，眼 24 */
const MAX_V = SEGS.length * (16 + 24) + BODY.length * 3 + 24
const MAX_I = SEGS.length * (24 + 24) + BODY.length * 3 + 24

const POLY_FRAG = /* glsl */ `
uniform float uBreak;
uniform float uEye;
uniform float uFade;
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = int(vColor.r * 10.0 + 0.5);
  float along = vColor.g;
  if (uFade > 0.0) {
    float h = tnoise(vLocalPos.xy * 11.0 + vLocalPos.z * 5.0 + 2.3);
    if (h < uFade * 1.1 - 0.05) discard;
  }
  float lit = softLight(N);
  vec3 ink = inkWash(0.03 + 0.12 * washRamp(lit));
  if (part == 2) ink = inkWash(0.2 + 0.24 * washRamp(lit));
  if (part == 0) {
    // 鼠尾：收笔那一截干，透出纸
    float dry = smoothstep(0.55, 1.0, along) * smoothstep(0.42, 0.72, tnoise(vec2(along * 9.0, vColor.b * 17.0) + vLocalPos.xy * 30.0));
    ink = mix(ink, inkWash(0.55), dry * 0.75);
  }
  col = ink;
  float e = part == 3 ? 1.0 : 0.0;
  if (uBreak > 0.0) {
    vec3 sk = part == 2 ? SILK_LIGHT : mix(SILK_LIGHT, mix(INK, SILK, 0.45), 0.85);
    col = mix(col, sk, uBreak);
    line = mix(1.0, 0.55, uBreak);
  }
  if (part == 3) {
    col = mix(mix(C_SILVER, C_WHITE, 0.3), C_WHITE, uEye);
    lbGlow = 0.35 + 0.55 * uEye;
  }
}
`

function hash3(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export function makePolyBird(seed: number): PolyBird {
  const geo = new THREE.BufferGeometry()
  const pos = new Float32Array(MAX_V * 3)
  const nor = new Float32Array(MAX_V * 3)
  const col = new Float32Array(MAX_V * 3)
  const uv = new Float32Array(MAX_V * 2)
  const idx = new Uint16Array(MAX_I)
  const aPos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)
  const aNor = new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('position', aPos)
  geo.setAttribute('normal', aNor)
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setIndex(new THREE.BufferAttribute(idx, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.7, 0.1), 2.2)

  const uni = { uBreak: { value: 0 }, uEye: { value: 0 }, uFade: { value: 0 } }
  const mat = makePaintMaterial({
    name: 'guijiao',
    id: OUTLINE_GROUP.guijiao,
    vertexColors: true,
    side: THREE.DoubleSide,
    fragment: POLY_FRAG,
    uniforms: uni,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'guijiao-polyline'
  const root = new THREE.Group()
  root.add(mesh)

  const pose: PolyPose = { wing: 0, flap: 0, sweep: 0, crouch: 0, tremble: 0, tick: 0 }
  const P: Record<string, THREE.Vector3> = {}
  for (const k of Object.keys(REST)) P[k] = REST[k].clone()
  for (const k of ['sL', 'eL', 'wL', 'tL', 'sR', 'eR', 'wR', 'tR']) P[k] = new THREE.Vector3()
  const segSeed = SEGS.map((_, i) => hash3(seed, i, 7))

  let nv = 0
  let ni = 0
  const _d = new THREE.Vector3()
  const _s = new THREE.Vector3()
  const _u = new THREE.Vector3()
  const _n = new THREE.Vector3()
  const _p = new THREE.Vector3()
  const _q = new THREE.Vector3()
  const UP = new THREE.Vector3(0, 1, 0)

  const vert = (p: THREE.Vector3, n: THREE.Vector3, part: number, g: number, b: number) => {
    pos[nv * 3] = p.x
    pos[nv * 3 + 1] = p.y
    pos[nv * 3 + 2] = p.z
    nor[nv * 3] = n.x
    nor[nv * 3 + 1] = n.y
    nor[nv * 3 + 2] = n.z
    col[nv * 3] = part / 10
    col[nv * 3 + 1] = g
    col[nv * 3 + 2] = b
    return nv++
  }
  const quad = (a: number, b: number, c: number, d: number) => {
    idx[ni++] = a
    idx[ni++] = b
    idx[ni++] = c
    idx[ni++] = a
    idx[ni++] = c
    idx[ni++] = d
  }
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, part: number, g: number, bb: number) => {
    _n.subVectors(b, a).cross(_q.subVectors(c, a)).normalize()
    const i0 = vert(a, _n, part, g, bb)
    const i1 = vert(b, _n, part, g, bb)
    const i2 = vert(c, _n, part, g, bb)
    idx[ni++] = i0
    idx[ni++] = i1
    idx[ni++] = i2
  }

  /** 一段方笔：a → b，起笔 r0、收笔 r1（鼠尾），四个面各自的法线（棱角分明） */
  const prism = (a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, sd: number) => {
    _d.subVectors(b, a)
    const len = _d.length()
    if (len < 1e-5) return
    _d.divideScalar(len)
    _s.crossVectors(_d, Math.abs(_d.y) > 0.95 ? _p.set(1, 0, 0) : UP).normalize()
    _u.crossVectors(_s, _d).normalize()
    // 四个角：±s、±u（菱形摆，棱朝上，更“折”）
    const cs = [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ]
    for (let f = 0; f < 4; f++) {
      const [x0, y0] = cs[f]
      const [x1, y1] = cs[(f + 1) % 4]
      // 面法线：两角方向之和
      _n.copy(_s).multiplyScalar(x0 + x1).addScaledVector(_u, y0 + y1).normalize()
      const c0 = _p.copy(a).addScaledVector(_s, x0 * r0).addScaledVector(_u, y0 * r0)
      const i0 = vert(c0, _n, 0, 0, sd)
      const c1 = _p.copy(a).addScaledVector(_s, x1 * r0).addScaledVector(_u, y1 * r0)
      const i1 = vert(c1, _n, 0, 0, sd)
      const c2 = _p.copy(b).addScaledVector(_s, x1 * r1).addScaledVector(_u, y1 * r1)
      const i2 = vert(c2, _n, 0, 1, sd)
      const c3 = _p.copy(b).addScaledVector(_s, x0 * r1).addScaledVector(_u, y0 * r1)
      const i3 = vert(c3, _n, 0, 1, sd)
      quad(i0, i1, i2, i3)
    }
  }

  /** 钉头：起笔处顿下去的一个八面体，顺着笔势略长 */
  const nail = (c: THREE.Vector3, dir: THREE.Vector3, r: number, part: number, sd: number) => {
    _d.copy(dir).normalize()
    _s.crossVectors(_d, Math.abs(_d.y) > 0.95 ? _p.set(1, 0, 0) : UP).normalize()
    _u.crossVectors(_s, _d).normalize()
    const ends = [c.clone().addScaledVector(_d, r * 1.5), c.clone().addScaledVector(_d, -r * 0.9)]
    const ring = [
      c.clone().addScaledVector(_s, r),
      c.clone().addScaledVector(_u, r),
      c.clone().addScaledVector(_s, -r),
      c.clone().addScaledVector(_u, -r),
    ]
    for (let k = 0; k < 4; k++) {
      const a = ring[k]
      const b = ring[(k + 1) % 4]
      tri(ends[0], b, a, part, 0, sd)
      tri(ends[1], a, b, part, 0, sd)
    }
  }

  const jit = (k: string, i: number, amp: number) => {
    const p = P[k]
    if (amp <= 0) return
    p.x += (hash3(seed, i * 3, pose.tick) - 0.5) * 2 * amp
    p.y += (hash3(seed, i * 3 + 1, pose.tick) - 0.5) * 2 * amp
    p.z += (hash3(seed, i * 3 + 2, pose.tick) - 0.5) * 2 * amp
  }

  const build = () => {
    nv = 0
    ni = 0
    const cr = pose.crouch
    // 身子、头：蹲下时整体压低、往前探
    let i = 0
    for (const k of Object.keys(REST)) {
      const r = REST[k]
      const legs = k[0] === 'f'
      const knee = k[0] === 'k'
      P[k].copy(r)
      if (!legs) {
        const low = knee ? 0.5 : 1
        P[k].y -= cr * 0.14 * low * (r.y / 1.2 + 0.2)
        P[k].z -= cr * 0.06 * low * (r.y / 1.2)
        if (knee) P[k].z -= cr * 0.06
      }
      jit(k, i++, pose.tremble)
    }
    // 翅：收 → 张（扑） → 掠
    const flapA = pose.flap * 0.55
    for (const side of [-1, 1]) {
      const names = side < 0 ? ['sL', 'eL', 'wL', 'tL'] : ['sR', 'eR', 'wR', 'tR']
      const sh = WING_FOLD[0]
      for (let j = 0; j < 4; j++) {
        const f = WING_FOLD[j]
        const sp = WING_SPREAD[j]
        const sw = WING_SWEEP[j]
        const p = P[names[j]].copy(f).lerp(sp, pose.wing)
        if (j > 0 && pose.wing > 0) {
          // 扑：绕肩（本地 Z 轴）转
          const dx = p.x - sh.x
          const dy = p.y - sh.y
          const a = flapA * pose.wing
          const ca = Math.cos(a)
          const sa = Math.sin(a)
          p.x = sh.x + dx * ca + dy * sa
          p.y = sh.y - dx * sa + dy * ca
        }
        p.lerp(sw, pose.sweep)
        p.x *= side < 0 ? 1 : -1
        p.y -= cr * 0.12
        jit(names[j], 40 + i++, pose.tremble * (j === 3 ? 1.4 : 1))
      }
    }
    for (let s = 0; s < SEGS.length; s++) {
      const sg = SEGS[s]
      const a = P[sg.a]
      const b = P[sg.b]
      prism(a, b, sg.r, sg.r * 0.45, segSeed[s])
      _q.subVectors(b, a)
      nail(a, _q, sg.r * 1.55, 1, segSeed[s])
    }
    for (const [a, b, c] of BODY) tri(P[a], P[b], P[c], 2, 0.5, 0.3)
    // 眼：一点银（破了以后亮）
    const ec = P.eye
    _q.set(0, 0, -1)
    nail(ec.clone().setX(0), _q, 0.035, 3, 0)
    aPos.needsUpdate = true
    aNor.needsUpdate = true
    ;(geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true
    geo.index!.needsUpdate = true
    geo.setDrawRange(0, ni)
  }

  const bird: PolyBird = {
    root,
    mesh,
    pose,
    brk: 0,
    eye: 0,
    fade: 0,
    height: 1.26,
    sync() {
      build()
      uni.uBreak.value = bird.brk
      uni.uEye.value = bird.eye
      uni.uFade.value = bird.fade
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
  build()
  return bird
}

// ───────────────────────────── 成景：一笔鹭 ─────────────────────────────

/** 鹭的勾线分组号（景物段 10..223 里没人用的号；跟着镜头淡出）：OUTLINE_GROUP.heron（登记在 types.ts） */
export const HERON_OUTLINE = OUTLINE_GROUP.heron

const HERON_FRAG = /* glsl */ `
uniform float uDraw;
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = int(vColor.r * 10.0 + 0.5);
  // 一笔画出来：笔顺在顶点色 g 里
  if (vColor.g > uDraw + 0.001) discard;
  float lit = softLight(N);
  float wash = washRamp(lit);
  vec3 white = mix(mix(C_WHITE, SILK, 0.35), C_WHITE, wash);
  vec3 ink = inkWash(0.06 + 0.1 * wash);
  vec3 beak = mix(C_OCHRE_DEEP, C_OCHRE_PALE, 0.25 + 0.4 * wash);
  col = part == 0 ? white : (part == 1 ? ink : beak);
  // 白身子只勾外轮廓
  if (part == 0) lbLineN = vec3(0.0, 1.0, 0.0);
}
`

let heronGeo: THREE.BufferGeometry | null = null

/** 鹭：约 1.3 米高，朝 -Z，脚底在原点。顶点色 g 是笔顺：脚 → 身 → 颈 → 喙 → 冠羽 */
function heronGeometry(): THREE.BufferGeometry {
  if (heronGeo) return heronGeo
  const b = new Builder()
  // 脚：一只直立，一只略弯（单腿立着、另一只收了一半）
  tube(b, [V(-0.05, 0, -0.02), V(-0.05, 0.3, 0.0), V(-0.04, 0.6, 0.04)], [0.016, 0.014, 0.02], 1, { sides: 5, g0: 0.0, g1: 0.1 })
  tube(b, [V(0.05, 0.36, 0.08), V(0.07, 0.46, -0.04), V(0.04, 0.6, 0.04)], [0.012, 0.014, 0.02], 1, { sides: 5, g0: 0.1, g1: 0.18 })
  // 身：尾 → 胸，一个饱满的梭
  const body = bezier3(V(0, 0.7, 0.42), V(0, 0.6, 0.14), V(0, 0.74, -0.12), V(0, 0.86, -0.18), 10)
  const br = body.map((_, i) => {
    const t = i / (body.length - 1)
    return 0.02 + 0.13 * Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.8
  })
  tube(b, body, br, 0, { sides: 9, g0: 0.18, g1: 0.5, capStart: true, capEnd: true })
  // 颈：S 形
  const neck = bezier3(V(0, 0.84, -0.16), V(0, 1.12, -0.04), V(0, 1.02, -0.34), V(0, 1.24, -0.3), 12)
  tube(
    b,
    neck,
    neck.map((_, i) => 0.055 - 0.022 * (i / (neck.length - 1))),
    0,
    { sides: 8, g0: 0.5, g1: 0.82 },
  )
  // 头
  tube(b, [V(0, 1.24, -0.27), V(0, 1.26, -0.33), V(0, 1.245, -0.39)], [0.035, 0.042, 0.03], 0, { sides: 8, g0: 0.82, g1: 0.86, capStart: true })
  // 喙
  tube(b, [V(0, 1.245, -0.38), V(0, 1.23, -0.52), V(0, 1.21, -0.66)], [0.018, 0.011, 0.002], 2, { sides: 5, g0: 0.86, g1: 0.96 })
  // 冠羽：脑后一根细的
  tube(b, [V(0, 1.27, -0.3), V(0, 1.25, -0.18), V(0, 1.19, -0.05)], [0.008, 0.006, 0.002], 1, { sides: 4, g0: 0.96, g1: 1.0 })
  heronGeo = b.build()
  heronGeo.computeBoundingSphere()
  return heronGeo
}

/** 成景的鹭（scenery 'heron'）。obj.userData.draw(0..1) 改笔顺画到哪（点化时一笔画出来用） */
export function buildHeronScenery(_g: Game, pos: THREE.Vector3, yaw: number, seed: number): THREE.Object3D {
  const uni = { uDraw: { value: 1.001 } }
  const mat = makePaintMaterial({
    name: 'heron',
    id: HERON_OUTLINE,
    vertexColors: true,
    alphaTest: true,
    fragment: HERON_FRAG,
    uniforms: uni,
  })
  const mesh = new THREE.Mesh(heronGeometry().clone(), mat)
  mesh.name = 'scenery-heron'
  mesh.position.copy(pos)
  mesh.rotation.y = yaw + (mulberry32(seed)() - 0.5) * 0.6
  mesh.updateMatrixWorld()
  mesh.userData.draw = (k: number) => {
    uni.uDraw.value = k
  }
  return mesh
}

let registered = false
/** 登记 'heron' 的画法（幂等） */
export function registerPolylineScenery(): void {
  if (registered) return
  registered = true
  // 拿掉时把它自己的材质也释放（每只鹭一份材质，带自己的 uDraw）。
  // removeScenery 只释放几何体，材质原来一直留在 PAINT_MATERIALS 里，管线每一遍都要过一遍
  registerSceneryKind('heron', buildHeronScenery, (_g, e) => {
    e.obj?.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) (m.material as THREE.Material).dispose()
    })
  })
}
registerPolylineScenery()
