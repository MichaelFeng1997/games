// 杂树、枫、竹。
//
//   杂树：干 + 几根枝 + 一团团叶（压扁的圆团，底平），叶团上用“点叶”画：一个个墨点，背光处密、受光处疏；
//         罩色按树分：石绿、赭黄、石青几种。
//   枫：同一副骨架，叶团上画“夹叶”：一片片双勾的五角叶。没有朱砂时只有墨线勾的空叶（等着上色），
//       有了朱砂，叶里填上朱红。
//   竹：一丛几竿，竿上有节，竿梢微垂；“个”字叶：三五片一簇，墨色，罩一层石绿。
//
// 都是实例化的两级细节（LodInstances）；碰撞体：杂树、枫的干与松一样（干到第一根枝）；竹丛只挡一根细柱（竹子碰着能穿过去一点，像拨开竹子）。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { makePaintMaterial } from '../render/materials'
import { bezier3, Builder, tube } from './geom'
import { PROPS_FRAG, PROPS_SWAY } from './shade'

const UP = new THREE.Vector3(0, 1, 0)
const dirOf = (yaw: number) => new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))

export type LeafStyle = 'dot' | 'maple'

export interface LeafTreeSpec {
  height: number
  trunkR: number
  lean: number
  branches: number
  clumpR: number
  /** 树冠的宽（相对树高） */
  spread: number
  /** 枫（叶团画成一簇簇夹叶 / 点叶的面片） */
  maple?: boolean
}

export function leafSpec(style: LeafStyle, rng: () => number): LeafTreeSpec {
  if (style === 'maple') {
    return { height: 6 + rng() * 2.5, trunkR: 0.2 + rng() * 0.06, lean: 0.06 + rng() * 0.1, branches: 4 + Math.floor(rng() * 2), clumpR: 1.35 + rng() * 0.3, spread: 0.42 + rng() * 0.12, maple: true }
  }
  return { height: 7 + rng() * 3.5, trunkR: 0.24 + rng() * 0.08, lean: 0.04 + rng() * 0.1, branches: 4 + Math.floor(rng() * 3), clumpR: 1.5 + rng() * 0.5, spread: 0.36 + rng() * 0.14 }
}

/** 一团叶：压扁的二十面体球，底平，表面起伏 */
function clump(b: Builder, c: THREE.Vector3, R: number, detail: number, rng: () => number, hFrac: number, flat = 0.8): void {
  const geo = new THREE.IcosahedronGeometry(1, detail)
  const P = geo.getAttribute('position')
  const ph = rng() * 10
  const shade = rng()
  const base = b.count
  const v = new THREE.Vector3()
  // 非索引几何：同一位置的顶点要得到同样的扰动（按方向取噪声）
  for (let i = 0; i < P.count; i++) {
    v.fromBufferAttribute(P, i).normalize()
    // 轮廓要“一簇一簇”的：几层不同频率的起伏叠起来，不是一个光溜的球
    let r = 1 + 0.13 * Math.sin(v.x * 3.1 + ph) * Math.sin(v.z * 2.7 + ph * 1.3) + 0.07 * Math.sin(v.y * 5 + ph * 2) + 0.035 * Math.sin(v.x * 7.3 + v.z * 6.1 + ph * 3)
    let y = v.y * flat
    const fl = -0.45 * flat
    if (y < fl) y = fl + (y - fl) * 0.4
    r *= R
    const p = new THREE.Vector3(c.x + v.x * r, c.y + y * r, c.z + v.z * r)
    b.vertex(p, v, v.x * R, v.y * R, [0.1, hFrac, shade])
  }
  for (let i = 0; i < P.count; i += 3) b.tri(base + i, base + i + 1, base + i + 2)
  geo.dispose()
  // 平滑法线：同位置的顶点合并后算（叶团是一个圆团，不要面片感）
  const key = (i: number) => `${b.pos[i * 3].toFixed(3)},${b.pos[i * 3 + 1].toFixed(3)},${b.pos[i * 3 + 2].toFixed(3)}`
  const acc = new Map<string, THREE.Vector3>()
  const a = new THREE.Vector3()
  const e1 = new THREE.Vector3()
  const e2 = new THREE.Vector3()
  for (let i = base; i < b.count; i += 3) {
    a.fromArray(b.pos, i * 3)
    e1.fromArray(b.pos, (i + 1) * 3).sub(a)
    e2.fromArray(b.pos, (i + 2) * 3).sub(a)
    const n = e1.clone().cross(e2)
    for (let k = 0; k < 3; k++) {
      const kk = key(i + k)
      const s = acc.get(kk)
      if (s) s.add(n)
      else acc.set(kk, n.clone())
    }
  }
  for (let i = base; i < b.count; i++) {
    const n = acc.get(key(i))!.clone().normalize()
    b.nor[i * 3] = n.x
    b.nor[i * 3 + 1] = n.y
    b.nor[i * 3 + 2] = n.z
  }
}

/** 枫的叶簇面片：四个顶点都在簇心，顶点着色器按镜头摊开（与松的车轮同一个办法）。顶点色 g = 半径 / 4 */
const P_CARD = 2
function card(b: Builder, c: THREE.Vector3, R: number, n: THREE.Vector3, seed: number): void {
  const base = b.count
  const nn = n.clone().normalize()
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ])
    b.vertex(c, nn, u, v, [P_CARD / 10, R / 4, seed])
  b.quad(base, base + 1, base + 2, base + 3)
}

/**
 * 枫的一团叶：不是一个实心的圆团，是十来簇夹叶 / 点叶（正对镜头的面片）围着团心撒开，
 * 上面、外面的多，底下少；簇与簇之间透出绢。远看（lo）只留一半、各放大一些——位置同一套，换档不跳。
 */
function mapleClump(b: Builder, c: THREE.Vector3, R: number, hi: boolean, rng: () => number, flat: number): void {
  const n = 9
  for (let k = 0; k < n; k++) {
    // 向日葵排法撒在上大半个球面上（y 从 1 到 -0.35）
    const y = 1 - ((k + 0.5) / n) * 1.35
    const rr = Math.sqrt(Math.max(0, 1 - y * y))
    const a = k * 2.39996 + rng() * 0.5
    const d = new THREE.Vector3(Math.cos(a) * rr, y, Math.sin(a) * rr)
    const p = c.clone().add(new THREE.Vector3(d.x * R * 0.72, d.y * R * 0.72 * flat, d.z * R * 0.72))
    const size = R * (0.44 + rng() * 0.18) * (y < 0 ? 0.85 : 1)
    const seed = rng()
    if (!hi && k % 2 === 1) continue
    card(b, p, hi ? size : size * 1.38, d, seed)
  }
}

export interface LeafOut {
  trunk?: THREE.Vector3[]
  radii?: number[]
}

/** 一棵阔叶树（杂树或枫），本地坐标，根在原点 */
export function buildLeafTree(s: LeafTreeSpec, seed: number, detail: 'hi' | 'lo', out?: LeafOut): Builder {
  const rng = mulberry32(seed)
  let cs = seed * 31 + 7
  const crng = () => mulberry32(cs++)
  const hi = detail === 'hi'
  const b = new Builder()
  const H = s.height
  const leanDir = rng() * Math.PI * 2
  const lv = dirOf(leanDir).multiplyScalar(s.lean * H)
  // 干：到树高的 0.62 处分枝
  const trunkTop = H * (0.4 + rng() * 0.1)
  const ctrl: THREE.Vector3[] = []
  for (let i = 0; i <= 4; i++) {
    const t = i / 4
    const p = new THREE.Vector3(0, trunkTop * t - (i === 0 ? 0.5 : 0), 0).addScaledVector(lv, Math.pow(t, 1.3) * (trunkTop / H))
    if (i > 0 && i < 4) p.add(new THREE.Vector3((rng() - 0.5) * 0.35, 0, (rng() - 0.5) * 0.35))
    ctrl.push(p)
  }
  const trunk = bezier3(ctrl[0], ctrl[1].clone().lerp(ctrl[2], 0.3), ctrl[3], ctrl[4], hi ? 8 : 4)
  const radii = trunk.map((_, i) => {
    const t = i / (trunk.length - 1)
    return s.trunkR * (1 - 0.45 * t) * (1 + 0.4 * Math.pow(1 - t, 8))
  })
  tube(b, trunk, radii, 0, { sides: hi ? 7 : 5, capEnd: true, vPerMeter: 1 })
  if (out) {
    out.trunk = trunk.map((p) => p.clone())
    out.radii = radii.slice()
  }
  const top = trunk[trunk.length - 1]
  // 枝：从干的上半段出，往外往上；枝梢一团叶，枝中段再一团
  const crownR = H * s.spread
  const clumps: { c: THREE.Vector3; r: number }[] = []
  for (let j = 0; j < s.branches; j++) {
    const a = (j / s.branches) * Math.PI * 2 + rng() * 0.8
    const t0 = 0.6 + rng() * 0.4
    const base = trunk[Math.floor(t0 * (trunk.length - 1))]
    const d = dirOf(a)
    const reach = crownR * (0.5 + rng() * 0.4)
    const tipY = base.y + H * (0.25 + rng() * 0.2)
    const tip = base.clone().addScaledVector(d, reach).setY(tipY)
    const c1 = base.clone().addScaledVector(d, reach * 0.3).add(new THREE.Vector3(0, H * 0.12, 0))
    const c2 = tip.clone().addScaledVector(d, -reach * 0.25).add(new THREE.Vector3(0, -H * 0.02, 0))
    const pts = bezier3(base, c1, c2, tip, hi ? 6 : 3)
    tube(b, pts, pts.map((_, i) => s.trunkR * 0.55 * (1 - 0.7 * (i / (pts.length - 1))) + 0.025), 0, { sides: hi ? 5 : 4, capEnd: true, vPerMeter: 1 })
    clumps.push({ c: tip.clone().add(new THREE.Vector3(0, s.clumpR * 0.25, 0)), r: s.clumpR * (0.85 + rng() * 0.3) })
    if (rng() < 0.7) clumps.push({ c: pts[Math.floor(pts.length * 0.55)].clone().add(new THREE.Vector3(0, s.clumpR * 0.5, 0)), r: s.clumpR * (0.7 + rng() * 0.25) })
  }
  // 顶上一两团，冠里再填几团（树冠是一整团，不是一把伞）
  clumps.push({ c: top.clone().add(new THREE.Vector3(0, H - trunkTop - s.clumpR * 0.6, 0)), r: s.clumpR * 1.1 })
  if (rng() < 0.6) clumps.push({ c: top.clone().add(new THREE.Vector3((rng() - 0.5) * crownR * 0.6, H - trunkTop - s.clumpR * 1.1, (rng() - 0.5) * crownR * 0.6)), r: s.clumpR * 0.95 })
  for (let k = 0; k < 3; k++) {
    const a = rng() * Math.PI * 2
    const rr = Math.sqrt(rng()) * crownR * 0.55
    clumps.push({ c: new THREE.Vector3(top.x + Math.cos(a) * rr, H * (0.6 + rng() * 0.16), top.z + Math.sin(a) * rr), r: s.clumpR * (0.85 + rng() * 0.25) })
  }
  // （原来按 clumpR < 1.4 认枫，枫的 clumpR 是 1.35–1.65，大多数认不出来）
  const maple = !!s.maple
  for (const k of clumps) {
    if (maple) mapleClump(b, k.c, k.r * 0.85, hi, crng(), 0.62)
    else clump(b, k.c, k.r, hi ? 2 : 1, crng(), Math.min(1, k.c.y / H), 0.8)
  }
  // 枫：再添几小团挂在外缘，冠子一层一层、有疏有密
  if (maple) {
    for (let k = 0; k < 4; k++) {
      const a = rng() * Math.PI * 2
      const rr = crownR * (0.7 + rng() * 0.35)
      const y = H * (0.5 + rng() * 0.3)
      mapleClump(b, new THREE.Vector3(top.x + Math.cos(a) * rr, y, top.z + Math.sin(a) * rr), s.clumpR * (0.55 + rng() * 0.2), hi, crng(), 0.55)
    }
  }
  return b
}

// ───────────────────────────── 竹 ─────────────────────────────

/** 一丛竹：几竿，竿上有节，梢头垂；“个”字叶一簇簇 */
export function buildBamboo(seed: number, detail: 'hi' | 'lo', tall = 1): Builder {
  const rng = mulberry32(seed)
  const hi = detail === 'hi'
  const b = new Builder()
  const n = 6 + Math.floor(rng() * 4)
  for (let i = 0; i < n; i++) {
    // 每一竿都要自己的随机流，hi/lo 才一样
    const r2 = mulberry32(seed * 101 + i * 7)
    const a = r2() * Math.PI * 2
    const d0 = Math.sqrt(r2()) * 1.1
    const H = (4.5 + r2() * 3.5) * tall
    const lean = dirOf(a + (r2() - 0.5) * 0.6).multiplyScalar(0.08 + r2() * 0.12)
    const root = new THREE.Vector3(Math.cos(a) * d0, -0.3, Math.sin(a) * d0)
    const tip = root.clone().addScaledVector(lean, H).setY(H)
    const droop = lean.clone().normalize().multiplyScalar(H * 0.12)
    const pts = bezier3(root, root.clone().add(new THREE.Vector3(0, H * 0.4, 0)), tip.clone().add(new THREE.Vector3(0, -H * 0.15, 0)).sub(droop), tip.clone().add(droop).add(new THREE.Vector3(0, -H * 0.06, 0)), hi ? 10 : 5)
    const R = 0.045 + r2() * 0.02
    tube(b, pts, pts.map((_, k) => R * (1 - 0.6 * (k / (pts.length - 1)))), 0, { sides: hi ? 5 : 3, capEnd: true, vPerMeter: 1 })
    // 叶：竿的上 55% 每隔一段一簇
    const step = hi ? 0.26 : 0.6
    for (let y = H * 0.4; y < H * 1.0; y += step * (0.8 + r2() * 0.4)) {
      const t = y / H
      const k = Math.min(pts.length - 1, Math.floor(t * (pts.length - 1)))
      const at = pts[k].clone().lerp(pts[Math.min(k + 1, pts.length - 1)], t * (pts.length - 1) - k)
      const side = r2() * Math.PI * 2
      const blades = hi ? 4 + Math.floor(r2() * 3) : 3
      for (let q = 0; q < blades; q++) {
        const yaw = side + (q - (blades - 1) / 2) * 0.5 + (r2() - 0.5) * 0.25
        const len = 0.4 + r2() * 0.18
        const droopA = 0.35 + r2() * 0.5
        const dir = dirOf(yaw).multiplyScalar(Math.cos(droopA)).add(new THREE.Vector3(0, -Math.sin(droopA), 0)).normalize()
        const sideV = new THREE.Vector3().crossVectors(dir, UP).normalize()
        const w = 0.045 + r2() * 0.015
        const p0 = at.clone().addScaledVector(dir, 0.03)
        const pm = at.clone().addScaledVector(dir, len * 0.38)
        const p1 = at.clone().addScaledVector(dir, len)
        const nrm = new THREE.Vector3().crossVectors(sideV, dir).normalize()
        if (nrm.y < 0) nrm.negate()
        const base = b.count
        b.vertex(p0, nrm, 0, 0, [0.1, t, r2()])
        b.vertex(pm.clone().addScaledVector(sideV, w), nrm, 0.5, 0.38, [0.1, t, r2()])
        b.vertex(p1, nrm, 1, 1, [0.1, t, r2()])
        b.vertex(pm.clone().addScaledVector(sideV, -w), nrm, -0.5, 0.38, [0.1, t, r2()])
        b.tri(base, base + 1, base + 2)
        b.tri(base, base + 2, base + 3)
        // 背面
        b.tri(base, base + 2, base + 1)
        b.tri(base, base + 3, base + 2)
      }
    }
  }
  return b
}

// ───────────────────────────── 材质 ─────────────────────────────

const LEAF_GLSL = /* glsl */ `
/** 叶团上取一张平面坐标：按法线最大的轴投影（接缝处是画法上的自然断笔） */
vec2 leafPlane(vec3 p, vec3 N) {
  vec3 a = abs(N);
  return a.y > max(a.x, a.z) ? p.xz : (a.x > a.z ? p.zy : p.xy);
}

/** 一张平面上的点叶（两层错开的格子） */
float dotsAt(vec2 P, float seed, float dens) {
  float ink = 0.0;
  for (int L = 0; L < 2; L++) {
    vec2 q = P / (L == 0 ? 0.2 : 0.14) + float(L) * vec2(0.37, 0.61);
    vec2 id = floor(q);
    vec2 f = fract(q) - 0.5;
    vec2 o = (hash22(id + seed * 13.0 + float(L) * 5.0) - 0.5) * 0.6;
    float r = 0.12 + 0.12 * hash12(id + 3.0 + float(L));
    float sq = 0.55 + 0.4 * hash12(id + 7.0);
    float d = length((f - o) * vec2(1.0, sq));
    float on = step(hash12(id + 9.1 + seed + float(L) * 2.3), dens * (L == 0 ? 1.0 : 0.7));
    ink = max(ink, on * aaLine(d, r));
  }
  return ink;
}

/** 一张平面上的夹叶：x = 勾线（叶缘 + 叶脉），y = 叶里，z = 这片叶的随机数 */
vec3 mapleAt(vec2 P, float seed) {
  vec2 q = P / 0.3;
  vec2 id = floor(q);
  vec2 f = fract(q) - 0.5;
  vec2 o = (hash22(id + seed * 7.0) - 0.5) * 0.35;
  vec2 p = f - o;
  float ang = atan(p.y, p.x) + hash12(id) * 6.28;
  float R = (0.3 + 0.12 * hash12(id + 4.0)) * (0.5 + 0.5 * pow(abs(cos(2.5 * ang)), 2.2));
  float d = length(p);
  float rim = aaLine(abs(d - R), 0.022);
  float inside = 1.0 - smoothstep(R - 0.02, R, d);
  float vein = aaLine(abs(p.x * sin(ang) - p.y * cos(ang)), 0.012) * inside;
  // 三成的格子空着：叶与叶之间要透气
  float on = step(0.3, hash12(id + 11.0));
  return vec3(max(rim, vein * 0.5) * on, inside * on, hash12(id + 2.0));
}

/** 三个投影按法线混合的权重（不要硬接缝，不然叶团看着像方块） */
vec3 triW(vec3 N) {
  vec3 w = pow(abs(N), vec3(4.0));
  return w / (w.x + w.y + w.z);
}

/** 树皮：淡墨 + 赭，竖向几道披麻 */
vec3 leafBark(vec3 N, float lit) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit + (tnoise(vUv * vec2(3.0, 0.6)) - 0.5) * 0.15);
  vec3 c = inkWash(mix(0.36, 0.74, t));
  c = layPigment(c, mix(C_OCHRE_DEEP, C_OCHRE, 0.3 + 0.5 * t), 0.5, PIG_OCHRE, wp);
  float s = smoothstep(0.6, 0.8, tnoise(vec2(vUv.x * 7.0, vUv.y * 1.2)));
  float near = 1.0 - smoothstep(0.02, 0.06, pixelSize());
  return mix(c, INK_WARM, s * near * 0.45);
}

/** 点叶：墨点，背光密、受光疏；底下一层淡墨 + 罩色 */
vec3 dotLeaves(vec3 N, float lit, float seed) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  vec2 w1 = washEdge(lit + (surfNoise(wp * 0.6, 1.0) - 0.5) * 0.3, 0.36, 0.48);
  vec2 w2 = washEdge(lit + (surfNoise(wp * 0.6 + 3.0, 1.0) - 0.5) * 0.3, 0.6, 0.72);
  float tone = 0.5 * w1.x + 0.5 * w2.x;
  vec3 c = inkWash(mix(0.5, 0.92, tone) - max(w1.y, w2.y) * 0.05);
  // 罩色：每棵树一种（石绿 / 赭黄 / 石青绿）
  vec3 pig = seed < 0.55 ? mix(C_MALACHITE_PALE, C_MALACHITE, 0.2 + 0.6 * (1.0 - tone))
           : seed < 0.8 ? mix(C_OCHRE_PALE, mix(C_OCHRE, C_MALACHITE_PALE, 0.3), 0.2 + 0.4 * (1.0 - tone))
           : mix(mix(C_MALACHITE_PALE, C_AZURITE_PALE, 0.4), C_MALACHITE_DEEP, 0.25 + 0.5 * (1.0 - tone));
  int pid = seed < 0.55 ? PIG_GREEN : seed < 0.8 ? PIG_OCHRE : PIG_BLUE;
  c = layPigment(c, granulate(pig, wp, dist), 0.62, pid, wp);
  // 点：两层错开的格子，每格一个略垂的点（大小、扁圆各不同），背光处密
  float dens = 0.12 + 0.75 * (1.0 - tone) * (1.0 - tone);
  vec3 tw = triW(N);
  float dotInk = tw.x * dotsAt(wp.zy, seed, dens) + tw.y * dotsAt(wp.xz, seed, dens) + tw.z * dotsAt(wp.xy, seed, dens);
  float near = 1.0 - smoothstep(0.03, 0.08, pixelSize());
  vec3 inkC = mix(INK, mix(C_MALACHITE_DEEP, INK, 0.55), pigCov(PIG_GREEN, wp) * 0.6);
  c = mix(c, inkC, dotInk * near * 0.85);
  // 远了：点糊成一层灰，按疏密
  c = mix(c, inkWash(0.45), (1.0 - near) * dens * 0.35);
  // 夜里：墨点和背光的墨都会变成金，一片林子就是满坡的金色碎点。夜里把它们收淡，
  // 只在少数叶团受光的上沿留一笔墨（夜里成一道金脊）
  vec3 V = normalize(uCamPos - wp);
  float ridge = step(0.72, fract(seed * 7.13 + vColor.b * 3.7)) * (1.0 - smoothstep(0.05, 0.3, dot(N, V))) * smoothstep(0.35, 0.7, N.y);
  c = mix(c, max(c, inkWash(0.68)), uNight);
  c = mix(c, INK, ridge * uNight * 0.85);
  return c;
}

/** 夹叶（枫）：一片片双勾的五角叶。没有朱砂时是空的墨线叶，有了才填朱红 */
vec3 mapleLeaves(vec3 N, float lit, float seed) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  vec2 w1 = washEdge(lit + (surfNoise(wp * 0.6, 1.0) - 0.5) * 0.3, 0.36, 0.48);
  vec2 w2 = washEdge(lit + (surfNoise(wp * 0.6 + 3.0, 1.0) - 0.5) * 0.3, 0.6, 0.72);
  float tone = 0.5 * w1.x + 0.5 * w2.x;
  // 底子：近乎留白的淡墨，背光处一层淡赭
  vec3 c = inkWash(mix(0.72, 0.97, tone));
  c = layPigment(c, C_OCHRE_PALE, 0.35 * (1.0 - tone), PIG_OCHRE, wp);
  vec3 tw = triW(N);
  vec3 m = tw.x * mapleAt(wp.zy, seed) + tw.y * mapleAt(wp.xz, seed) + tw.z * mapleAt(wp.xy, seed);
  float near = 1.0 - smoothstep(0.03, 0.08, pixelSize());
  // 一簇一簇：大块的斑驳决定哪里叶密（红浓）、哪里稀（透出底子）
  float mott = surfNoise(wp * 0.9 + seed * 5.0, 1.0);
  float dense = smoothstep(0.35, 0.7, mott + (1.0 - tone) * 0.35);
  // 每片叶自己的颜色：朱、深朱、淡朱、偶尔一片赭黄（秋叶不是一个颜色）
  vec3 red = m.z < 0.4 ? mix(C_CINNABAR, mix(C_CINNABAR, INK, 0.25), 0.6 * (1.0 - tone))
           : m.z < 0.82 ? mix(C_CINNABAR_PALE, C_CINNABAR, 0.2 + 0.5 * (1.0 - tone))
           : mix(C_OCHRE_PALE, C_GOLD, 0.5);
  // 叶与叶之间：密处一层淡朱，稀处留白
  c = layPigment(c, granulate(C_CINNABAR_PALE, wp, dist), 0.5 * dense, PIG_RED, wp);
  vec3 leaf = layPigment(inkWash(mix(0.8, 0.97, tone)), granulate(red, wp, dist), 0.95, PIG_RED, wp);
  float inside = m.y * (0.35 + 0.65 * dense);
  c = mix(c, leaf, inside);
  c = mix(c, mix(INK, C_OCHRE_DEEP, 0.3), m.x * near * mix(0.35, 0.65, dense));
  // 远了：叶子画不出来了，只剩斑驳——密处一块朱红，稀处淡赭（没有朱砂就是深浅两种淡墨）
  vec3 farC = mix(inkWash(mix(0.82, 0.95, tone)), inkWash(mix(0.6, 0.8, tone)), dense);
  farC = layPigment(farC, mix(C_CINNABAR_PALE, mix(C_CINNABAR, mix(C_CINNABAR, INK, 0.3), 1.0 - tone), dense), 0.5 + 0.45 * dense, PIG_RED, wp);
  c = mix(c, farC, (1.0 - near) * 0.75);
  return c;
}

/**
 * 枫的叶簇（面片，vUv 在 -1..1）：
 *   · 夹叶：七片双勾的五角叶，向日葵排法挤在簇里，大小、朝向各不同，上面的压着下面的；叶缘一道墨线、三五道叶脉。
 *     叶色每片不同：深朱、朱、淡朱、赭黄，偶尔一片墨叶。没有朱砂时叶里是空的（绢色），只剩墨勾的叶。
 *   · 点叶：三成的簇换成一簇攒聚的墨点 / 朱点（介字点、胡椒点那样），不勾。
 *   · 簇底一块边缘参差的淡朱水色（叶之间的“地”），水色外面挖掉——簇与簇之间透出绢。
 *   · 远了（簇在画面上不到十几个像素）叶收成一块毛边的色团。
 *   · 夜里：墨线收淡（不然一树金色碎点），只在少数受光簇的上沿留一笔。
 */
vec3 mapleCard(vec3 N, float lit, out float keep) {
  vec3 wp = vWorldPos;
  float dist = distance(wp, uCamPos);
  float seed = vColor.b;
  vec2 p = vUv;
  float r = length(p);
  float pxW = max(fwidth(vUv.x), 1e-4);
  float pxR = 1.0 / pxW;
  float nearK = smoothstep(12.0, 28.0, pxR);
  // 角上（簇外）直接挖掉：省下面的逐叶计算（叶子画得很满，四个角占了两成的面积）
  if (r > 1.0) { keep = 0.0; return vec3(0.0); }
  float t = washRamp(lit + (seed - 0.5) * 0.25);
  float ang = atan(p.y, p.x);
  float eN = tnoise(vec2(ang * 1.6 + seed * 17.0, seed * 5.0));
  float eN2 = tnoise(vec2(ang * 4.3 - seed * 9.0, seed * 3.0 + 2.0));
  // 簇底的水色：边缘参差
  float Rw = 0.5 + (eN - 0.5) * 0.5 + (eN2 - 0.5) * 0.18;
  bool dots = fract(seed * 5.31) > 0.78;
  // 点叶的簇底几乎不铺水色：一簇点就是一簇点
  float wash = 1.0 - step(Rw * (dots ? 0.45 : 1.0), r);
  // 叶
  float leafIn = 0.0;
  float ink = 0.0;
  float hk = 0.0;
  // 逐叶：只在近处画（远了是色团）；离一片叶的外接圆远了就跳过。量线宽不用 fwidth（循环里有分支），按簇的像素大小换算
  if (nearK > 0.0 && !dots) {
    for (int k = 0; k < 7; k++) {
      float fk = float(k);
      float rr = sqrt((fk + 0.4) / 7.0) * 0.58;
      float a = fk * 2.39996 + seed * 6.28;
      vec2 c = vec2(cos(a), sin(a)) * rr;
      vec2 pc = p - c;
      // 外接圆（叶最大 0.44 × 1.1）之外先跳过，免得算随机数
      if (dot(pc, pc) > 0.25) continue;
      float h1 = hash11(seed * 91.7 + fk * 3.1);
      float h2 = hash11(seed * 47.3 + fk * 5.7);
      float rl = (0.3 + 0.14 * h1) * (1.1 - 0.4 * rr);
      vec2 d = pc / rl;
      if (dot(d, d) > 1.1) continue;
      float rot = h2 * 6.28;
      d = vec2(cos(rot) * d.x - sin(rot) * d.y, sin(rot) * d.x + cos(rot) * d.y);
      float la = atan(d.y, d.x);
      float dl = length(d);
      // 五个尖的叶：裂到一半，尖是尖的
      float R = 0.48 + 0.52 * pow(abs(cos(2.5 * la)), 1.4);
      float e = dl - R;
      float ePx = abs(e) * rl / pxW;
      float rim = 1.0 - smoothstep(0.55, 1.35, ePx);
      float inside = step(e, 0.0);
      // 叶脉：叶心到五个尖
      float sec = abs(mod(la + 0.6283, 1.2566) - 0.6283);
      float vd = dl * sin(sec);
      float vein = (1.0 - smoothstep(0.3, 1.0, vd * rl / pxW)) * inside * (1.0 - smoothstep(0.55, 0.85, dl / R));
      if (inside > 0.5 || rim > 0.02) {
        leafIn = inside;
        ink = max(rim, vein * 0.45);
        hk = hash11(seed * 13.9 + fk * 7.3);
      }
    }
  } else if (nearK > 0.0) {
    for (int k = 0; k < 16; k++) {
      float fk = float(k);
      float rr = sqrt((fk + 0.5) / 16.0) * 0.6;
      float a = fk * 2.39996 + seed * 6.28;
      vec2 c = vec2(cos(a), sin(a)) * rr;
      vec2 d = p - c;
      if (dot(d, d) > 0.04) continue;
      float h1 = hash11(seed * 31.3 + fk * 2.7);
      float rot = a + 1.2;
      d = vec2(cos(rot) * d.x - sin(rot) * d.y, sin(rot) * d.x + cos(rot) * d.y);
      // 点：略扁、略垂的一点，大小不一
      float dd = length(d * vec2(1.0, 1.7)) - (0.065 + 0.045 * h1);
      if (dd < 0.0) { leafIn = 1.0; ink = 1.0; hk = h1; }
    }
  }
  // 叶色：深朱、朱、淡朱、赭黄，偶尔一片墨叶
  vec3 red = hk < 0.32 ? mix(C_CINNABAR, INK, 0.28)
           : hk < 0.62 ? C_CINNABAR
           : hk < 0.8 ? mix(C_CINNABAR_PALE, C_CINNABAR, 0.3)
           : hk < 0.93 ? mix(C_OCHRE, C_GOLD, 0.35)
           : mix(INK, C_CINNABAR, 0.25);
  red = mix(red, mix(red, INK, 0.45), (1.0 - t) * 0.6);
  bool inkLeaf = hk >= 0.93;
  vec3 leafBase = inkWash(inkLeaf ? mix(0.4, 0.6, t) : mix(0.86, 0.98, t));
  vec3 leaf = layPigment(leafBase, granulate(red, wp, dist), 0.95, PIG_RED, wp);
  // 地：一层淡朱（背光处深一些、掺一点赭），没有朱砂时是很淡的墨
  vec3 ground = inkWash(mix(0.78, 0.95, t));
  ground = layPigment(ground, granulate(mix(mix(C_CINNABAR_PALE, C_OCHRE, 0.3), C_CINNABAR, (1.0 - t) * 0.5), wp, dist), 0.6, PIG_RED, wp);
  vec3 c = mix(ground, leaf, leafIn);
  // 点叶的点：墨里带朱（有了朱砂）
  vec3 inkC = dots ? layPigment(inkWash(0.3), mix(C_CINNABAR, INK, 0.45), 0.85, PIG_RED, wp) : mix(INK, C_OCHRE_DEEP, 0.25);
  float inkAmt = ink * (dots ? 0.9 : mix(0.85, 0.65, t));
  // 夜里：墨线收淡，只在少数受光簇的上沿留一笔（夜里就是几笔金）
  float glintC = step(0.74, fract(seed * 7.13)) * smoothstep(0.55, 0.72, lit);
  float ridge = glintC * (1.0 - smoothstep(0.0, 0.05, abs(r - Rw * 0.92))) * smoothstep(0.1, 0.5, p.y / max(r, 1e-3));
  inkAmt = mix(inkAmt, max(inkAmt * 0.25, ridge * 0.9), uNight);
  c = mix(c, inkC, inkAmt);
  c = mix(c, max(c, inkWash(0.66)), uNight * (1.0 - inkAmt));
  // 远：一块毛边的色团
  float Rf = 0.6 + (eN - 0.5) * 0.45;
  vec3 farC = inkWash(mix(0.62, 0.88, t));
  farC = layPigment(farC, mix(mix(C_CINNABAR, INK, 0.3), mix(C_CINNABAR_PALE, C_CINNABAR, 0.4), t), 0.8, PIG_RED, wp);
  farC = mix(farC, max(farC, inkWash(0.66)), uNight);
  keep = mix(1.0 - step(Rf, r), max(wash, leafIn + step(0.5, ink)), nearK);
  return mix(farC, c, nearK);
}

/** 竹：竿是石绿（有了石绿以后）/ 淡墨，节一道深；叶是墨，罩石绿 */
vec3 bambooPaint(vec3 N, float lit, bool leaf) {
  vec3 wp = vWorldPos;
  float t = washRamp(lit);
  if (leaf) {
    vec3 c = mix(INK, inkWash(0.35), t * 0.6);
    c = layPigment(c, mix(C_MALACHITE_DEEP, C_MALACHITE, 0.3 * t), 0.55, PIG_GREEN, wp);
    // 叶尖淡一点（一笔撇出去，墨渐干）
    c = mix(c, inkWash(0.6), smoothstep(0.6, 1.0, vUv.y) * 0.4);
    return c;
  }
  vec3 c = inkWash(mix(0.5, 0.85, t));
  c = layPigment(c, mix(C_MALACHITE, C_MALACHITE_PALE, 0.4 * t), 0.8, PIG_GREEN, wp);
  // 节：每 0.4 米一道（按竿长）
  float node = aaLine(abs(fract(vUv.y / 0.42) - 0.5) * 0.42, 0.012);
  float near = 1.0 - smoothstep(0.01, 0.04, pixelSize());
  return mix(c, INK, node * near * 0.8);
}
`

export function makeLeafMaterial(name: string, id: number, kind: 'tree' | 'maple' | 'bamboo') {
  const leafBody =
    kind === 'bamboo'
      ? `col = bambooPaint(N, lit, part != 0); line = part != 0 ? 0.35 : 0.6; if (part != 0) lbLineN = vec3(0.0, 1.0, 0.0);`
      : `if (part == 0) { col = leafBark(N, lit); line = 0.85; }
         else if (part == ${P_CARD}) { float keep; col = mapleCard(N, lit, keep); if (keep < 0.5) discard; line = 0.25 * (1.0 - uNight); lbLineN = vec3(0.0, 1.0, 0.0); }
         else { col = ${kind === 'maple' ? 'mapleLeaves' : 'dotLeaves'}(N, lit, fract(vColor.b * 0.3 + vRand)); line = 0.7 * mix(1.0, 0.15 + 0.6 * smoothstep(150.0, 60.0, distance(vWorldPos, uCamPos)), uNight); lbLineN = vec3(0.0, 1.0, 0.0); }`
  return makePaintMaterial({
    name,
    id,
    idVariation: 20,
    vertexColors: true,
    alphaTest: kind === 'maple',
    // 锁着 Boss 时镜头—旅人这一段挖宽（叶团不在碰撞体里，见 render/uniforms.ts 的 uCamFadeWide）
    defines: { LB_CAM_WIDE: 1 },
    vertex: /* glsl */ `
${PROPS_SWAY}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float leafy = color.r > 0.05 ? 1.0 : 0.0;
  if (int(color.r * 10.0 + 0.5) == ${P_CARD}) {
    // 叶簇面片：按镜头摊开（侧看略扁）
    #ifdef USE_INSTANCING
      float sc = length((modelMatrix * instanceMatrix)[0].xyz);
    #else
      float sc = length(modelMatrix[0].xyz);
    #endif
    float R = color.g * 4.0 * sc;
    vec3 cR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 cU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 V = normalize(wp - uCamPos);
    // 背对镜头的簇藏在叶团后面，画了也被前面的簇盖住（挖空的面片挡不住后面的着色，白花一遍）：缩成一点
    float back = step(0.5, dot(normalize(wn), V));
    wp += (cR * uv.x + cU * uv.y * mix(0.7, 1.0, abs(V.y))) * R * (1.0 - back);
  }
  wp = lbSway(wp, max(position.y, 0.0) * ${kind === 'bamboo' ? '0.16' : '0.1'}, ${kind === 'bamboo' ? '1.3' : '0.7'}, leafy);
}
`,
    fragment: /* glsl */ `
${PROPS_FRAG}
${LEAF_GLSL}
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  float lit = paintLit(N);
  ${leafBody}
}
`,
  })
}
