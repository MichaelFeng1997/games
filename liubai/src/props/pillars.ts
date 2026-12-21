// 石林：十三根石峰。整根是一段段收分的岩体，侧面是斧劈出来的平面，整根略斜；
// 岩层不是一圈圈的“箍”：只有一两处断层，层面斜着走、边是波的，上面一段偏到一边——
// 一侧留出一道窄石台，另一侧几乎齐平（法线也顺过去，勾线就只勾有石台的那一段）。
// 赭石的身子，青绿顺着受光和朝上的面从上往下淡下去；顶上是一块平缓的石台：苔点、几簇草，有几根长着松。
// 碰撞体就用画出来的这副岩体网格（闭合的：底埋进地里，顶是能站的平台）；草不进碰撞体。
//
// 鸣石（game/stones.ts）：落在顶上石峰会响。这里导出每根的顶（tops()）和一个“被敲了一下”的脉冲（pillarHit()）：
// 被敲的那根内轮廓压一道墨、苔点跳一下。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import type { Game, Landmark } from '../core/types'
import { makePaintMaterial } from '../render/materials'
import { Builder } from './geom'
import { PROPS_FRAG } from './shade'

export interface PillarTop {
  id: string
  name: string
  /** 在 layout 里的次序（0..12），着色器里认石峰用 */
  index: number
  /** 顶上能站的那一点（平台中心的地面，世界坐标） */
  top: THREE.Vector3
  /** 顶上平缓、能站的半径 */
  topR: number
  /** 顶的外沿（崖口）半径：落在这个圈里算落在顶上 */
  crownR: number
  /** 底部中心与半径（给别的布置避让） */
  base: THREE.Vector3
  baseR: number
  height: number
  /** 顶上长的松（给 props/index.ts 的主角树） */
  pines: { x: number; y: number; z: number; yaw: number; s: number; seed: number }[]
}

/**
 * 踏顶的路线（名字）。主线：从擎天一路落到砥柱、湖边；难的一支：擎天 → 倚剑 → 北岫。
 * 顶上的松、草都让开这几条线（来的方向、去的方向），落点上没有东西挡。
 */
export const CROWN_LINE = ['擎天', '问云', '孤直', '藏锋', '砥柱'] as const
export const CROWN_BRANCH = ['擎天', '倚剑', '北岫'] as const

/** 顶上长松的几根（按名字），每根几棵 */
const PILLAR_PINES: Record<string, number> = { 擎天: 1, 听松: 2, 问云: 1, 北岫: 1, 孤直: 1, 藏锋: 1, 砥柱: 1 }

/** 一个关键截面：中心、半径、劈面（方位角、到轴心的距离，相对 r）、截面起伏的相位 */
interface Key {
  y: number
  cx: number
  cz: number
  r: number
  cuts: { a: number; d: number }[]
  drift: number
  /** 岩层不是水平的：截面所在的平面略斜（每米升多少） */
  tx: number
  tz: number
  /** 这里是一道“断层”：上面一段从这里重新起，比下面窄、偏到一边，留出一道一边宽一边无的石台 */
  brk: boolean
  /** 断层处下面那一段的中心（上面一段偏开以前） */
  lx: number
  lz: number
}

const S = 30
/** 断层的层面起伏（米）：石台的边是波的，不是一道画出来的圈 */
const BRK_WAVE = 0.32

function lerpKey(A: Key, B: Key, t: number): Key {
  return {
    y: A.y + (B.y - A.y) * t,
    cx: A.cx + (B.cx - A.cx) * t,
    cz: A.cz + (B.cz - A.cz) * t,
    r: A.r + (B.r - A.r) * t,
    cuts: A.cuts.map((c, i) => ({ a: c.a + (B.cuts[i].a - c.a) * t, d: c.d + (B.cuts[i].d - c.d) * t })),
    drift: A.drift + (B.drift - A.drift) * t,
    tx: A.tx + (B.tx - A.tx) * t,
    tz: A.tz + (B.tz - A.tz) * t,
    brk: false,
    lx: 0,
    lz: 0,
  }
}

/** 截面：低频起伏 + 劈面压平（劈面让石峰有棱有角） */
function ringRadius(K: Key, theta: number, lobes: { k: number; a: number; ph: number }[], barrel: number): number {
  let r = 1
  for (const l of lobes) r += l.a * Math.sin(l.k * theta + l.ph + K.drift * (l.k > 4 ? 1.7 : 1))
  r *= K.r * barrel
  for (const c of K.cuts) {
    const cos = Math.cos(theta - c.a)
    if (cos > 0.05) {
      const lim = (c.d * K.r) / cos
      if (r > lim) r = lim + (r - lim) * 0.05
    }
  }
  return r
}

/** 顶上的平台：外沿往里几圈的 (半径倍数, 抬高米数, 起伏米数, 碎边米数)。平的那一块直径三米以上，落上去站得住 */
const CAP: [barrel: number, dy: number, bumps: number, hf: number][] = [
  [0.97, 0.1, 0.16, 0.13],
  [0.86, 0.25, 0.1, 0.04],
  [0.6, 0.36, 0.06, 0],
  [0.3, 0.42, 0.03, 0],
]
const CAP_CENTER = 0.44

function buildPillar(
  lm: Landmark,
  index: number,
  ground: (x: number, z: number) => number,
  seed: number,
): { b: Builder; tufts: Builder; info: PillarTop; capAt: (rf: number) => number } {
  const rng = mulberry32(seed)
  const H = lm.scale ?? 40
  const R = Number(lm.data?.radius ?? 6)
  const cx0 = lm.pos.x
  const cz0 = lm.pos.z
  // 地面：取底部一圈的最低处，往下再埋 4 米
  let gmin = Infinity
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2
    gmin = Math.min(gmin, ground(cx0 + Math.cos(a) * R, cz0 + Math.sin(a) * R))
  }
  gmin = Math.min(gmin, ground(cx0, cz0))
  const gBase = lm.pos.y
  const yBottom = gmin - 4
  const yTop = gBase + H
  // 斜：顶上偏出去 H 的 4%–10%，方向随机；中段再拐一点
  const leanA = rng() * Math.PI * 2
  const leanAmt = H * (0.04 + rng() * 0.06)
  const bendA = leanA + (rng() - 0.5) * 2
  const bendAmt = H * 0.03 * rng()
  const lobes = [
    { k: 2, a: 0.08 + rng() * 0.06, ph: rng() * 6.28 },
    { k: 3, a: 0.06 + rng() * 0.05, ph: rng() * 6.28 },
    { k: 5, a: 0.03 + rng() * 0.03, ph: rng() * 6.28 },
    { k: 9, a: 0.012 + rng() * 0.012, ph: rng() * 6.28 },
  ]
  // 劈面：几条竖向的大面，整根沿用、慢慢转，所以远看是一道道直的崖面
  const nCuts = 5 + Math.floor(rng() * 3)
  const cuts0 = Array.from({ length: nCuts }, (_, i) => ({ a: (i / nCuts) * Math.PI * 2 + (rng() - 0.5) * 0.7, d: 0.74 + rng() * 0.16 }))

  // ── 关键截面：每 3–8 米一个；断层至多一两处 ──
  const keys: Key[] = []
  let y = yBottom
  let r = R * 1.15
  let drift = 0
  let cuts = cuts0
  let nBrk = 0
  const maxBrk = H >= 40 ? 2 : 1
  // 断层以上整段的偏移（累加）
  let offX = 0
  let offZ = 0
  while (true) {
    const t = Math.max(0, (y - gBase) / H)
    const lean = leanAmt * Math.pow(t, 1.5) * 1
    const bend = bendAmt * Math.sin(Math.PI * Math.min(1, t))
    const cx = cx0 + Math.cos(leanA) * lean + Math.cos(bendA) * bend
    const cz = cz0 + Math.sin(leanA) * lean + Math.sin(bendA) * bend
    const first = keys.length === 0
    const brk = !first && y < yTop - 5 && y > gBase + 4 && nBrk < maxBrk && rng() < 0.24
    // 收分：越高越细；顶上一段略鼓（石笋常见的“帽子”）
    let target = R * (1.1 - 0.4 * t) * (0.94 + rng() * 0.1)
    if (t > 0.85) target *= 1.05
    const lx = cx + offX
    const lz = cz + offZ
    if (brk) {
      target = Math.min(target, r * (0.8 + rng() * 0.07))
      // 上面一段偏到一边：偏过去的那一侧几乎齐平，对面留出石台
      const phi = rng() * Math.PI * 2
      const sh = (r - target) * (0.7 + rng() * 0.2)
      offX += Math.cos(phi) * sh
      offZ += Math.sin(phi) * sh
      nBrk++
    } else target = Math.min(target, r * 1.015)
    if (first) target = R * 1.15
    cuts = cuts.map((c) => ({ a: c.a + (rng() - 0.5) * 0.12, d: Math.max(0.7, Math.min(0.92, c.d + (rng() - 0.5) * 0.06)) }))
    // 断层处的层面斜得明显（一侧高一侧低），别的地方几乎水平
    const tilt = brk ? 0.1 + rng() * 0.12 : rng() * 0.02
    const ta = rng() * Math.PI * 2
    keys.push({ y, cx: cx + offX, cz: cz + offZ, r: target, cuts, drift, brk, tx: Math.cos(ta) * tilt, tz: Math.sin(ta) * tilt, lx, lz })
    r = target
    drift += 0.15 + rng() * 0.25
    if (y >= yTop - 0.01) break
    let h = first ? gBase - yBottom + 2 + rng() * 3 : 3 + rng() * 5
    if (t > 0.6) h *= 0.8
    if (yTop - (y + h) < 2.5) h = yTop - y
    y += h
  }

  const b = new Builder()
  const shade = rng()
  const tag = (index + 1) / 32
  const col = (yy: number) => [tag, Math.max(0, Math.min(1, (yy - gBase) / H)), shade] as [number, number, number]
  const ringPts = (K: Key, barrel: number, scale = 1, dy = 0, bumps = 0, hf = 0) => {
    const pts: THREE.Vector3[] = []
    for (let k = 0; k <= S; k++) {
      const th = (k / S) * Math.PI * 2
      const rr = ringRadius(K, th, lobes, barrel) * scale
      const x = Math.cos(th) * rr
      const z = Math.sin(th) * rr
      let bump = bumps * (Math.sin(th * 3 + K.drift * 2) * 0.6 + Math.sin(th * 5 + 1.3) * 0.4)
      // 顶的外沿：碎一点（一块块崩掉的石头边），远看顶的轮廓不是一刀切出来的平口
      if (hf) bump += hf * (Math.sin(th * 9 + K.drift * 3.1) * 0.55 + Math.sin(th * 15 + K.drift * 1.7 + 2) * 0.3 + Math.sin(th * 23 + 0.7) * 0.15)
      pts.push(new THREE.Vector3(K.cx + x, K.y + dy + x * K.tx + z * K.tz + bump, K.cz + z))
    }
    return pts
  }
  const perim = (pts: THREE.Vector3[]) => {
    const u = [0]
    for (let k = 1; k < pts.length; k++) u.push(u[k - 1] + pts[k].distanceTo(pts[k - 1]))
    return u
  }
  /** 一串圈连成一段（同一段里法线是顺的） */
  const section = (rings: THREE.Vector3[][]) => {
    const base = b.count
    for (const ring of rings) {
      const u = perim(ring)
      for (let k = 0; k <= S; k++) b.vertex(ring[k], UP, u[k], ring[k].y, col(ring[k].y))
    }
    const row = S + 1
    for (let i = 0; i < rings.length - 1; i++) {
      for (let k = 0; k < S; k++) {
        const a = base + i * row + k
        b.quad(a, a + row, a + row + 1, a + 1)
      }
    }
    b.smoothNormals(base)
    // 接缝两头的法线取平均（u 方向首尾是同一点）
    for (let i = 0; i < rings.length; i++) {
      const i0 = base + i * row
      const i1 = i0 + S
      for (let c = 0; c < 3; c++) {
        const m = (b.nor[i0 * 3 + c] + b.nor[i1 * 3 + c]) / 2
        b.nor[i0 * 3 + c] = m
        b.nor[i1 * 3 + c] = m
      }
    }
    return base
  }
  const _o = new THREE.Vector3()
  const _n = new THREE.Vector3()
  // 一段一段：断层处断开（石台单独成一段，转折是硬的）
  let rings: THREE.Vector3[][] = []
  for (let i = 0; i < keys.length - 1; i++) {
    const A = keys[i]
    const B = keys[i + 1]
    if (rings.length === 0) rings.push(ringPts(A, 1))
    if (B.brk) {
      // 下面一段一直长到断层，截面延续 A 的大小、中心在下面一段自己的轴上（不跟着上面一段偏）
      const lower = lerpKey(A, B, 1)
      lower.r = A.r * 0.99
      lower.cx = B.lx
      lower.cz = B.lz
      for (const t of [0.35, 0.7]) {
        const K = lerpKey(A, lower, t)
        rings.push(ringPts(K, 1.012 + 0.012 * Math.sin(t * Math.PI)))
      }
      // 断层：下面一段收个小圆边（层面是斜的、边是波的），然后一道朝上的石台，上面一段从偏开的窄处重新起
      rings.push(ringPts(lower, 1, 1, -0.15, BRK_WAVE))
      const lip = ringPts(lower, 0.975, 1, 0, BRK_WAVE)
      rings.push(lip)
      section(rings)
      const start = ringPts(B, 1, 1, 0.03, BRK_WAVE)
      const s0 = section([lip, start])
      // 石台的宽窄沿一圈变：齐平的那一侧把法线顺成侧面的（不勾一道折线、不长苔），宽的那一侧朝上
      for (let k = 0; k <= S; k++) {
        const w = Math.hypot(lip[k].x - lower.cx, lip[k].z - lower.cz) - Math.hypot(start[k].x - lower.cx, start[k].z - lower.cz)
        const f = THREE.MathUtils.smoothstep(w, 0.06, 0.45)
        _o.set(lip[k].x - lower.cx, 0, lip[k].z - lower.cz).normalize()
        for (const v of [s0 + k, s0 + S + 1 + k]) {
          _n.fromArray(b.nor, v * 3)
          _n.multiplyScalar(f).addScaledVector(_o, 1 - f).normalize()
          b.nor[v * 3] = _n.x
          b.nor[v * 3 + 1] = _n.y
          b.nor[v * 3 + 2] = _n.z
        }
      }
      rings = [start]
    } else {
      // 段内两圈：略鼓
      for (const t of [0.35, 0.7]) rings.push(ringPts(lerpKey(A, B, t), 1.012 + 0.012 * Math.sin(t * Math.PI)))
      rings.push(ringPts(B, 1))
    }
  }
  // 顶：外沿一道圆边，往里几乎是平的（一块能站的石台，中心略高一点点）
  const T = keys[keys.length - 1]
  const caps = CAP.map(([barrel, dy, bumps, hf]) => ringPts(T, barrel, 1, dy, bumps, hf))
  rings.push(...caps)
  section(rings)
  const c3 = caps[caps.length - 1]
  {
    const base = b.count
    const ctr = new THREE.Vector3(T.cx, T.y + CAP_CENTER, T.cz)
    for (let k = 0; k <= S; k++) b.vertex(c3[k], UP, k, 0, col(c3[k].y))
    const ci = b.vertex(ctr, UP, 0, 0, col(ctr.y))
    for (let k = 0; k < S; k++) b.tri(base + k, ci, base + k + 1)
  }
  // 底：封口（埋在地下，碰撞体要闭合）
  {
    const K = keys[0]
    const bot = ringPts(K, 1)
    const base = b.count
    for (let k = 0; k <= S; k++) b.vertex(bot[k], new THREE.Vector3(0, -1, 0), 0, 0, col(K.y))
    const ci = b.vertex(new THREE.Vector3(K.cx, K.y, K.cz), new THREE.Vector3(0, -1, 0), 0, 0, col(K.y))
    for (let k = 0; k < S; k++) b.tri(base + k + 1, ci, base + k)
  }
  // 顶上某个半径（相对外沿半径）处平台的高度（不算起伏）：放松、放草用
  const capAt = (rf: number): number => {
    const pts: [number, number][] = [[1, -0.05], ...CAP.map(([br, dy]) => [br, dy] as [number, number]), [0, CAP_CENTER]]
    for (let i = 0; i < pts.length - 1; i++) {
      const [r0, y0] = pts[i]
      const [r1, y1] = pts[i + 1]
      if (rf <= r0 && rf >= r1) return T.y + y0 + ((y1 - y0) * (r0 - rf)) / (r0 - r1)
    }
    return T.y + (rf > 1 ? -0.05 : CAP_CENTER)
  }
  const info: PillarTop = {
    id: lm.id,
    name: lm.name ?? lm.id,
    index,
    top: new THREE.Vector3(T.cx, T.y + CAP_CENTER, T.cz),
    topR: T.r * 0.62,
    crownR: T.r,
    base: new THREE.Vector3(cx0, gBase, cz0),
    baseR: R * 1.15,
    height: H,
    pines: [],
  }
  // 草：顶上外沿两三丛（不进碰撞体），每丛几簇挤在一起。草根往里收一点，梢往外探、探出崖口——
  // 远看顶的轮廓上毛毛的一圈，不是一个削平的柱头
  const tufts = new Builder()
  const tcol = (h: number) => [0.5 + tag, h, shade] as [number, number, number]
  const nClump = 2 + Math.floor(rng() * 2)
  for (let c = 0; c < nClump; c++) {
    const a0 = rng() * Math.PI * 2
    const nT = 3 + Math.floor(rng() * 3)
    for (let i = 0; i < nT; i++) {
      const a = a0 + (rng() - 0.5) * 0.5
      const rf = 0.86 + rng() * 0.1
      const rr = ringRadius(T, a, lobes, 1) * rf
      const tx = T.cx + Math.cos(a) * rr
      const tz = T.cz + Math.sin(a) * rr
      const ty = capAt(rf) + Math.cos(a) * rr * T.tx + Math.sin(a) * rr * T.tz - 0.1
      tuft(tufts, new THREE.Vector3(tx, ty, tz), a, 0.42 + rng() * 0.4, 4 + Math.floor(rng() * 4), rng, tcol)
    }
  }
  return { b, tufts, info, capAt }
}

/** 一簇草：几片细长的叶，从根部散开、往外弯，两面都画 */
function tuft(tb: Builder, at: THREE.Vector3, outA: number, h: number, n: number, rng: () => number, tcol: (h: number) => [number, number, number]): void {
  for (let i = 0; i < n; i++) {
    const a = outA + (rng() - 0.5) * 2.4
    const lean = 0.25 + rng() * 0.55
    const hh = h * (0.6 + rng() * 0.5)
    const w = 0.022 + rng() * 0.014
    const dx = Math.cos(a)
    const dz = Math.sin(a)
    // 叶的“侧”：与弯的方向垂直
    const sx = -dz * w
    const sz = dx * w
    const root = at.clone().add(new THREE.Vector3((rng() - 0.5) * 0.12, 0, (rng() - 0.5) * 0.12))
    const mid = root.clone().add(new THREE.Vector3(dx * lean * hh * 0.35, hh * 0.6, dz * lean * hh * 0.35))
    const tip = root.clone().add(new THREE.Vector3(dx * lean * hh * 1.05, hh * (0.95 - lean * 0.2), dz * lean * hh * 1.05))
    const n0 = new THREE.Vector3(-dx, 0.4, -dz).normalize()
    const base = tb.count
    tb.vertex(new THREE.Vector3(root.x - sx, root.y, root.z - sz), n0, 0, 0, tcol(0))
    tb.vertex(new THREE.Vector3(root.x + sx, root.y, root.z + sz), n0, 1, 0, tcol(0))
    tb.vertex(new THREE.Vector3(mid.x - sx * 0.7, mid.y, mid.z - sz * 0.7), n0, 0, 0.6, tcol(0.6))
    tb.vertex(new THREE.Vector3(mid.x + sx * 0.7, mid.y, mid.z + sz * 0.7), n0, 1, 0.6, tcol(0.6))
    tb.vertex(tip, n0, 0.5, 1, tcol(1))
    tb.quad(base, base + 1, base + 3, base + 2)
    tb.tri(base + 2, base + 3, base + 4)
    // 反面
    tb.quad(base, base + 2, base + 3, base + 1)
    tb.tri(base + 2, base + 4, base + 3)
  }
}

const UP = new THREE.Vector3(0, 1, 0)

/** 被敲的那根：x = 序号（没有为 -1），y = 脉冲 0..1，z = 敲下去之后的秒数 */
const HIT = { value: new THREE.Vector4(-1, 0, 0, 0) }

const PILLAR_FRAG = /* glsl */ `
${PROPS_FRAG}
uniform vec4 uPillarHit;
void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  float hf = vColor.g;
  float seed = fract(vColor.b + vRand);
  float tag = vColor.r;
  float isTuft = step(0.5, tag);
  float idx = floor((tag - 0.5 * isTuft) * 32.0 + 0.5) - 1.0;
  float hit = abs(idx - uPillarHit.x) < 0.5 ? uPillarHit.y : 0.0;
  float hitT = uPillarHit.z;
  if (isTuft > 0.5) {
    // 草：一笔下去，根重梢轻；有了石绿，叶上罩一层薄绿。被敲那一下梢上抖一抖（颜色上看不出，靠形；这里只把墨压重一点）
    float tip = vUv.y;
    vec3 c = mix(INK, INK_WARM, 0.35 + 0.45 * tip);
    c = layPigment(c, mix(C_MALACHITE_DEEP, C_MALACHITE, tip), 0.55 * (1.0 - 0.4 * tip), PIG_GREEN, wp);
    col = mix(c, INK, hit * 0.3);
    line = 0.0;
    return;
  }
  float lit = paintLit(N);
  float wob = surfNoise(wp * vec3(0.22, 0.08, 0.22), 1.6) - 0.5;
  float fine = surfNoise(wp * 0.9 + 7.0, 0.5) - 0.5;
  float form = lit + wob * 0.25 + fine * 0.07;
  vec2 w1 = washEdge(form, 0.33, 0.45);
  vec2 w2 = washEdge(form, 0.57, 0.69);
  float tone = 0.5 * w1.x + 0.5 * w2.x;
  float rim = max(w1.y, w2.y);
  float side = smoothstep(0.25, 0.75, 1.0 - abs(N.y));
  float up = smoothstep(0.5, 0.85, N.y);
  // 顶上的平台（不是半中腰的石台）
  float cap = up * smoothstep(0.955, 0.985, hf);
  // 远了淡一点（石峰是画面里的远景之一）
  float far = smoothstep(150.0, 600.0, dist);
  vec3 c = inkWash(mix(0.44, 0.93, tone) - rim * 0.06 + far * 0.04 + cap * 0.05);
  // 皴：侧面斧劈（竖的大笔）+ 披麻；朝上的面（石台、顶）点苔，顶上外沿最密，被敲一下苔点跳出来
  float dens = side * (0.42 + 0.58 * (1.0 - tone));
  // 苔点落在顶的肩上（平台往外圆下去的那一圈）和石台的外沿：点苔点在棱上，不撒满一面
  float shoulder = smoothstep(0.5, 0.75, N.y) * (1.0 - smoothstep(0.93, 0.99, N.y)) * smoothstep(0.9, 0.97, hf);
  float edgeMoss = max(shoulder, cap * 0.35) * smoothstep(0.3, 0.7, surfNoise(wp, 0.9));
  float pulse = hit * exp(-hitT * 2.2) * (0.6 + 0.4 * cos(hitT * 18.0));
  vec4 cs = cunInk(wp, N, dist, vec3(dens * 0.55, dens * 1.0, up * 0.45 + edgeMoss * 0.55 + pulse * 0.45));
  // 岩层：几道断断续续、略斜、起伏的横笔（折带的意思），只在侧面，越往上越疏；不是一圈圈的箍
  float tiltA = seed * 6.2831853;
  float sy = wp.y + dot(wp.xz, vec2(cos(tiltA), sin(tiltA))) * (0.06 + 0.1 * seed) + (surfNoise(wp * vec3(0.5, 0.12, 0.5), 3.0) - 0.5) * 3.0;
  float sp = 5.5 + 3.0 * seed;
  float layer = floor(sy / sp);
  float sd = abs(fract(sy / sp) - 0.5) * sp;
  float sw = (0.05 + 0.07 * (1.0 - tone)) * (0.6 + 0.8 * hash11(layer * 7.13 + seed * 3.1)) + pixelSize() * 0.8;
  // 每道层线只画出一两段（在背光一侧多），两头收尖
  float segN = surfNoise(wp * vec3(0.8, 0.1, 0.8) + layer * 3.7, 2.2) + (1.0 - tone) * 0.12;
  float seg = smoothstep(0.56, 0.68, segN);
  float strata = (1.0 - smoothstep(sw * 0.4, sw, sd)) * seg * side * (1.0 - smoothstep(0.55, 0.85, hf)) * (1.0 - far * 0.7) * step(0.35, hash11(layer * 3.7 + seed * 11.0));
  // 赭石的身子：背光深，往下更暖
  float och = (0.32 + 0.4 * (1.0 - tone)) * (1.0 - up * 0.6) + cap * 0.22;
  c = layPigment(c, granulate(mix(C_OCHRE_PALE, C_OCHRE, 0.25 + 0.55 * (1.0 - tone)), wp, dist), och, PIG_OCHRE, wp);
  // 青绿：不是蘸出来的一截。顺着高处、朝上的面、背光的皴里罩，往下一点点淡没；下缘随大块的水色走，竖面上挂几道
  float startH = 0.8 - 0.08 * seed;
  float big = surfNoise(wp * vec3(0.35, 0.12, 0.35), 3.0) - 0.5;
  float streak = tnoise(vec2(dot(wp.xz, vec2(0.37, 0.93)) * 0.9 + seed * 17.0, wp.y * 0.04)) - 0.5;
  float drip = streak * 0.2 + big * 0.32 + fine * 0.05;
  float reach = hf + drip + up * 0.22 + (1.0 - tone) * 0.06;
  float crown = smoothstep(startH - 0.2, startH + 0.12, reach);
  // 侧面上的颜色薄、不匀（受光处透出底下的墨和赭），朝上的面厚
  float mott = smoothstep(0.3, 0.7, surfNoise(wp, 1.8)) * 0.6 + smoothstep(0.35, 0.65, surfNoise(wp + 3.1, 0.6)) * 0.4;
  float thick = mix(0.42 + 0.4 * (1.0 - tone), 0.9, up) * mix(0.55, 1.0, mott);
  // 半中腰的石台：一点点苔色，碎的
  float ledge = up * (1.0 - cap) * smoothstep(0.55, 0.7, surfNoise(wp, 0.7)) * (1.0 - crown);
  // 顶上：一块块苔，中间透出石面（不是一整块颜色）
  // 平台上俯视的碎笔和点（地上的画法）；苔是一小块一小块的绿，靠着肩、靠着点
  vec4 pk = cap > 0.01 ? planInk(wp.xz, dist, vec3(0.3, 0.0, 0.42) * cap) : vec4(0.0, 0.0, 0.0, 0.5);
  float capMoss = cap * max(smoothstep(0.6, 0.7, surfNoise(wp, 0.45) + 0.08 * (1.0 - tone) + shoulder * 0.15), pk.b * 0.7);
  vec3 gc = mix(C_MALACHITE_PALE, C_MALACHITE, 0.15 + 0.5 * (1.0 - tone));
  vec3 bc = mix(C_AZURITE_PALE, C_AZURITE, 0.1 + 0.45 * (1.0 - tone));
  float green = max(crown * thick * (1.0 - cap), max(ledge * 0.6, capMoss * 0.8));
  c = layPigment(c, granulate(gc, wp, dist), green * 0.92, PIG_GREEN, wp);
  // 石青只在最高的一段、朝外的崖面上（顶面让给苔）；一半的石峰青头，一半绿头
  float blueTop = smoothstep(0.86, 0.98, hf + drip * 0.45 + side * 0.04) * crown * (1.0 - cap);
  c = layPigment(c, granulate(bc, wp, dist), blueTop * thick * (seed > 0.45 ? 0.85 : 0.3), PIG_BLUE, wp);
  float dry = mix(1.0, smoothstep(0.22, 0.66, cs.a), 0.5);
  float cun = max(cs.r * 0.75 * dry, cs.g * 0.9) * (1.0 - far * 0.5);
  c = mix(c, mix(INK, c * 0.5, 0.3), max(max(cun, cs.b * 0.9), max(strata * 0.75 * dry, max(pk.r * 0.35, pk.b * 0.6))));
  // 被敲：沿着轮廓往里压一道墨（看起来是那根的勾线忽然粗了一下）
  vec3 V = normalize(uCamPos - wp);
  float graze = 1.0 - abs(dot(N, V));
  float contour = smoothstep(0.62, 0.9, graze) * hit * exp(-hitT * 1.6);
  c = mix(c, INK, contour * 0.85);
  col = c;
  line = 1.0;
}
`

export interface PillarsHandle {
  tops: PillarTop[]
}

let built: PillarTop[] = []

/** 建好的石峰顶（buildPillars 之后才有）；鸣石等模块用 */
export function pillarTops(): readonly PillarTop[] {
  return built
}

/** 某根石峰被敲了一下：index（-1 = 没有）、脉冲 0..1、敲下去之后的秒数。由 game/stones.ts 每帧写 */
export function pillarHit(index: number, pulse: number, seconds: number): void {
  HIT.value.set(index, pulse, seconds, 0)
}

export function buildPillars(g: Game): PillarsHandle {
  const world = g.world
  const layout = world.layout
  const ground = (x: number, z: number) => world.heightAt(x, z)
  const b = new Builder()
  const tufts = new Builder()
  const tops: PillarTop[] = []
  const capAts: ((rf: number) => number)[] = []
  layout.landmarks
    .filter((l) => l.kind === 'pillar')
    .forEach((lm, i) => {
      const { b: pb, tufts: tb, info, capAt } = buildPillar(lm, i, ground, 7001 + i * 131)
      b.append(pb)
      tufts.append(tb)
      tops.push(info)
      capAts.push(capAt)
    })
  placePines(tops, capAts, layout.updrafts.map((u) => new THREE.Vector2(u.pos.x, u.pos.z)))
  const mat = makePaintMaterial({
    name: 'pillars',
    id: 40,
    idVariation: 13,
    vertexColors: true,
    fragment: PILLAR_FRAG,
    uniforms: { uPillarHit: HIT },
  })
  // 碰撞体只要岩体；画的时候把草也并进来（一个网格、一次绘制）
  const collider = b.buildPositions()
  b.append(tufts)
  const mesh = new THREE.Mesh(b.build(), mat)
  mesh.name = 'pillars'
  mesh.userData.tops = tops.map((t) => ({
    name: t.name,
    index: t.index,
    top: t.top.toArray(),
    topR: t.topR,
    crownR: t.crownR,
    base: t.base.toArray(),
    baseR: t.baseR,
    height: t.height,
  }))
  g.scene.add(mesh)
  world.addCollider(collider)
  built = tops
  return { tops }
}

/**
 * 顶上的松：长在外沿上、往外探，让开踏顶路线上来去的方向（和石林里那股气流的方向），落点上没有树干挡着。
 * 用自己的随机数，不动布景里别的东西的摆法。
 */
function placePines(tops: PillarTop[], capAts: ((rf: number) => number)[], updrafts: THREE.Vector2[]): void {
  const rng = mulberry32(5150)
  const byName = new Map(tops.map((t) => [t.name, t]))
  const links = new Map<string, THREE.Vector2[]>()
  for (const line of [CROWN_LINE, CROWN_BRANCH] as readonly (readonly string[])[]) {
    for (let i = 0; i < line.length; i++) {
      const me = byName.get(line[i])
      if (!me) continue
      const arr = links.get(me.name) ?? []
      for (const j of [i - 1, i + 1]) {
        const o = byName.get(line[j])
        if (o) arr.push(new THREE.Vector2(o.top.x - me.top.x, o.top.z - me.top.z).normalize())
      }
      links.set(me.name, arr)
    }
  }
  tops.forEach((t, i) => {
    const n = PILLAR_PINES[t.name] ?? 0
    if (!n) return
    const avoid = [...(links.get(t.name) ?? [])]
    for (const u of updrafts) {
      const d = new THREE.Vector2(u.x - t.top.x, u.y - t.top.z)
      if (d.length() < 80) avoid.push(d.normalize())
    }
    // 从 24 个方向里挑离要让开的方向最远的；没有要让的就随便
    const pick = (skip: number[]) => {
      let best = rng() * Math.PI * 2
      let bestD = -1
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2 + rng() * 0.15
        const dx = Math.cos(a)
        const dz = Math.sin(a)
        let dmin = Math.PI
        for (const v of avoid) dmin = Math.min(dmin, Math.acos(Math.max(-1, Math.min(1, dx * v.x + dz * v.y))))
        for (const s of skip) dmin = Math.min(dmin, Math.abs(Math.atan2(Math.sin(a - s), Math.cos(a - s))) * 0.8)
        if (avoid.length === 0 && skip.length === 0) dmin = rng()
        if (dmin > bestD) {
          bestD = dmin
          best = a
        }
      }
      return best
    }
    const used: number[] = []
    for (let k = 0; k < n; k++) {
      const a = pick(used)
      used.push(a)
      const rf = 0.74 - k * 0.12
      const x = t.top.x + Math.cos(a) * t.crownR * rf
      const z = t.top.z + Math.sin(a) * t.crownR * rf
      // HeroPine 的 yaw：forward(yaw) = (-sin, -cos) 指向的那边就是松往外探的方向
      const yaw = Math.atan2(-Math.cos(a), -Math.sin(a))
      t.pines.push({ x, y: capAts[i](rf) - 0.15, z, yaw, s: 0.62 + rng() * 0.22 - k * 0.12, seed: 3100 + i * 17 + k * 5 })
    }
  })
}
