// 松：画里的松不是植物学的松。干是曲折的、带着鳞皴的一笔；针叶是枝梢上一层层平摊开的“车轮”——
// 一簇簇从一点放射的松针，簇与簇之间露绢。远看一层层横着的、疏疏的墨团，就是松的样子。
//
// 部件号（顶点色 r）：0 干与枝，5 车轮（一簇松针，正对镜头的面片，见 burst()）。

import * as THREE from 'three'
import { mulberry32 } from '../core/math'
import { Builder, bezier3, tube } from './geom'

export type PineKind = 'forest' | 'tall' | 'cliff' | 'hero' | 'ridge'

export interface PineSpec {
  height: number
  trunkR: number
  /** 树梢相对树根的水平偏移（按树高的比例）和方向（弧度，绕 Y，0 = -Z） */
  lean: number
  leanDir: number
  /** 干的曲折程度 */
  kink: number
  /** 枝从树高的哪里开始 */
  branchFrom: number
  branches: number
  /** 枝长（按树高） */
  branchLen: number
  padR: number
  padTh: number
  /** 细节：hi = 近看，lo = 远看 */
  detail: 'hi' | 'lo'
  /** 枝的方向偏向（弧度），没有就均匀散开 */
  branchBias?: number
  branchBiasAmt?: number
  /** 树顶的叶团数 */
  crown?: number
}

const UP = new THREE.Vector3(0, 1, 0)

function dirOf(yaw: number): THREE.Vector3 {
  return new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
}

/** Catmull-Rom：把几个控制点细分成光滑的折线 */
function smoothPath(ctrl: THREE.Vector3[], per: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal')
  const n = (ctrl.length - 1) * per
  for (let i = 0; i <= n; i++) out.push(curve.getPoint(i / n))
  return out
}

/**
 * 一个“车轮”：一簇从一点放射出去的松针。几何上只是一张四个顶点的面片，四个顶点都在簇心，
 * 由顶点着色器按镜头摊开（始终正对镜头，见 treeMats.ts）——画里的车轮松，从哪边看都是一个圆圆的针簇。
 * 顶点色：r = 部件号 5，g = 半径（米）/ 4，b = 每簇的随机数。法线 = 这一簇朝外朝上的方向（画阴阳用）。
 */
export const P_BURST = 5
function burst(b: Builder, c: THREE.Vector3, R: number, n: THREE.Vector3, seed: number): void {
  const base = b.count
  const nn = n.clone().normalize()
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ])
    b.vertex(c, nn, u, v, [P_BURST / 10, R / 4, seed])
  b.quad(base, base + 1, base + 2, base + 3)
}

/** 车轮的半径存在顶点色里，不随合并进来时的矩阵缩放：直接摆进合并网格的树（主角树）要自己乘上缩放 */
export function scaleBursts(b: Builder, s: number): Builder {
  if (s === 1) return b
  for (let i = 0; i < b.count; i++) if (Math.round(b.col[i * 3] * 10) === P_BURST) b.col[i * 3 + 1] *= s
  return b
}

/**
 * 一层松针：枝梢上平摊开的一片，由一群车轮挤成。车轮按向日葵的排法撒在一个顺着枝伸出去的扁椭圆里，
 * 中间的大、高（这一层的上面鼓起来），边上的小、低，几个落在下面（背光，一层深）；外缘参差，不是一块板。
 * 近看（hi）每片六七个车轮，远看（lo）只留其中一半、各放大一些——位置是同一套，远近换档时不跳。
 * 片是斜的（外缘略垂或略翘），每片不同。spread > 5：树顶，车轮围着树梢一圈。
 */
function rosette(
  b: Builder,
  tip: THREE.Vector3,
  yaw: number,
  size: number,
  th: number,
  count: number,
  spread: number,
  rng: () => number,
  hi: boolean,
): void {
  const ax = dirOf(yaw)
  const az = new THREE.Vector3().crossVectors(UP, ax).normalize()
  const tilt = (rng() - 0.5) * 0.7
  const crown = spread > 5
  const n = count + 2
  const a0 = rng() * Math.PI * 2
  const pts: { c: THREE.Vector3; r: number; nrm: THREE.Vector3; s: number }[] = []
  for (let k = 0; k < n; k++) {
    // 向日葵排法：分布匀而不齐
    const u = Math.sqrt((k + 0.35 + rng() * 0.3) / n)
    const a = a0 + k * 2.39996 + (rng() - 0.5) * 0.5
    const along = crown ? Math.cos(a) * u * size * 0.62 : (0.28 + Math.cos(a) * u * 0.7) * size
    const side = Math.sin(a) * u * size * (crown ? 0.62 : 0.58)
    // 上面鼓：中间高、边上低；外缘随这一片的斜度垂一点或翘一点；偶尔一个落到下面去
    const under = k > 1 && rng() < 0.22
    const up = th * (0.42 * (1 - u * u) - (under ? 0.45 : 0) + (rng() - 0.5) * 0.18) - (crown ? 0 : (along / size) * tilt * th * 0.9)
    const c = tip.clone().addScaledVector(ax, along).addScaledVector(az, side).addScaledVector(UP, up)
    const r = size * (0.36 + rng() * 0.12) * (1.12 - 0.3 * u) * (under ? 0.85 : 1)
    // 法线：朝外、朝上；下面的那几个朝下（深）
    const out = ax.clone().multiplyScalar(along).addScaledVector(az, side)
    if (out.lengthSq() < 1e-6) out.copy(ax)
    const nrm = out.normalize().multiplyScalar(0.3 + 0.4 * u).add(new THREE.Vector3(0, under ? -0.35 : 0.95 - 0.35 * u, 0))
    pts.push({ c, r, nrm, s: rng() })
  }
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k]
    // 远看：留一半（每隔一个），放大一些填住
    if (!hi && k % 2 === 1) continue
    burst(b, p.c, hi ? p.r : p.r * 1.38, p.nrm, p.s)
  }
}

/** 一棵松。原点在树根（略埋进地里），+Y 朝上。 */
/** buildPine 顺手交出来的东西：树干中线（本地坐标）与各点半径，给碰撞体用 */
export interface PineOut {
  trunk?: THREE.Vector3[]
  radii?: number[]
}

export function buildPine(s: PineSpec, seed: number, out?: PineOut): Builder {
  const b = new Builder()
  // 结构（干、枝、叶团的位置）用一个随机流，叶团自己的细节各用一个：近看、远看两级细节的树形因此一模一样
  const rng = mulberry32(seed)
  let padSeed = seed * 7919 + 13
  const prng = () => mulberry32(padSeed++)
  const hi = s.detail === 'hi'
  const H = s.height
  const leanV = dirOf(s.leanDir).multiplyScalar(s.lean * H)
  const side = new THREE.Vector3().crossVectors(UP, dirOf(s.leanDir)).normalize()

  // ── 干：几个控制点，每一节随手折一下，再顺成光滑的线 ──
  const nc = 6
  const ctrl: THREE.Vector3[] = []
  for (let i = 0; i <= nc; i++) {
    const t = i / nc
    const p = new THREE.Vector3(0, H * t - (i === 0 ? 0.6 : 0), 0)
    // 倾斜不是直的：先缓后急（崖松先横出去再昂头，见 cliff 的 lean 曲线）
    const lt = s.lean > 0.35 ? Math.sin(t * Math.PI * 0.62) / Math.sin(Math.PI * 0.62) : Math.pow(t, 1.35)
    p.addScaledVector(leanV, lt)
    if (i > 0 && i < nc) {
      p.addScaledVector(side, (rng() - 0.5) * s.kink * H * 0.16)
      p.addScaledVector(dirOf(s.leanDir), (rng() - 0.5) * s.kink * H * 0.08)
    }
    // 高的崖松：树梢往上昂
    if (s.lean > 0.35 && i === nc) p.y += H * 0.08
    ctrl.push(p)
  }
  const path = smoothPath(ctrl, hi ? 4 : 2)
  const radii = path.map((_, i) => {
    const t = i / (path.length - 1)
    const flare = 1 + 0.55 * Math.pow(1 - t, 10)
    return s.trunkR * (1 - 0.78 * Math.pow(t, 0.9)) * flare
  })
  if (out) {
    out.trunk = path.map((p) => p.clone())
    out.radii = radii.slice()
  }
  // 鳞皴的干：截面不是正圆，一圈疙疙瘩瘩
  const wob = (i: number, k: number) => 1 + 0.07 * Math.sin(k * 2.3 + i * 1.7) + 0.05 * Math.sin(k * 5.1 - i * 0.9)
  tube(b, path, radii, 0, { sides: hi ? 9 : 5, wobble: wob, vPerMeter: 1, capEnd: true })

  const trunkAt = (t: number): THREE.Vector3 => {
    const f = t * (path.length - 1)
    const i = Math.min(Math.floor(f), path.length - 2)
    return path[i].clone().lerp(path[i + 1], f - i)
  }
  const radiusAt = (t: number) => s.trunkR * (1 - 0.78 * Math.pow(t, 0.9))


  // ── 枝：从干上横出去，先略垂再把梢抬起来（龙爪）；梢上一两团松针 ──
  const golden = 2.39996
  let az = rng() * Math.PI * 2
  for (let j = 0; j < s.branches; j++) {
    const t = s.branchFrom + (1 - s.branchFrom) * ((j + 0.3 + rng() * 0.4) / s.branches) * 0.92
    az += golden + (rng() - 0.5) * 0.7
    let yaw = az
    if (s.branchBias !== undefined) {
      // 偏向一侧（崖松的枝都伸向崖外，英雄松的大枝伸向湖面）
      const d = Math.atan2(Math.sin(s.branchBias - yaw), Math.cos(s.branchBias - yaw))
      yaw += d * (s.branchBiasAmt ?? 0.5)
    }
    const start = trunkAt(t)
    const top = 1 - t
    const len = H * s.branchLen * (0.55 + 0.6 * top + rng() * 0.25) * (j === 0 && s.branchBias !== undefined ? 1.3 : 1)
    const d = dirOf(yaw)
    const sag = len * (0.1 + rng() * 0.12)
    const c1 = start.clone().addScaledVector(d, len * 0.35).addScaledVector(UP, -sag)
    const c2 = start.clone().addScaledVector(d, len * 0.7).addScaledVector(UP, -sag * 0.4)
    const end = start.clone().addScaledVector(d, len).addScaledVector(UP, len * (0.05 + rng() * 0.12))
    const bp = bezier3(start, c1, c2, end, hi ? 6 : 3)
    const r0 = radiusAt(t) * 0.55
    const br = bp.map((_, i) => r0 * (1 - 0.8 * (i / (bp.length - 1))))
    tube(b, bp, br, 0, { sides: hi ? 6 : 4, vPerMeter: 1, capEnd: true, g0: 0.5, g1: 1 })
    // 梢上一簇松针，枝中段再一簇小的
    const pr = s.padR * (0.75 + 0.45 * top + rng() * 0.2)
    rosette(b, end.clone().addScaledVector(UP, s.padTh * 0.2), yaw, pr, s.padTh, 4, 2.3, prng(), hi)
    if (len > s.padR * 1.6 && rng() < 0.85) {
      const mid = bp[Math.floor(bp.length * 0.55)].clone().addScaledVector(UP, s.padTh * 0.4)
      rosette(b, mid, yaw + (rng() - 0.5) * 0.8, pr * 0.7, s.padTh * 0.85, 3, 2.0, prng(), hi)
    }
  }

  // ── 树顶：一圈车轮，上面再一小簇 ──
  const apex = path[path.length - 1]
  const crown = s.crown ?? 2
  for (let k = 0; k < crown; k++) {
    const r = s.padR * (k === 0 ? 0.9 : 0.55)
    const c = apex.clone().addScaledVector(UP, k * s.padTh * 0.9 - s.padTh * 0.2)
    c.addScaledVector(dirOf(rng() * 6.28), r * 0.12)
    rosette(b, c, rng() * Math.PI * 2, r, s.padTh * (k === 0 ? 1.0 : 0.8), k === 0 ? 5 : 3, 6.3, prng(), hi)
  }
  return b
}

/** 几种常用的松 */
export function pineSpec(kind: PineKind, detail: 'hi' | 'lo', rng: () => number): PineSpec {
  switch (kind) {
    case 'tall':
      return {
        height: 15 + rng() * 3,
        trunkR: 0.34,
        lean: 0.06 + rng() * 0.08,
        leanDir: rng() * 6.28,
        kink: 0.5,
        branchFrom: 0.5,
        branches: 6,
        branchLen: 0.2,
        padR: 1.9,
        padTh: 0.75,
        detail,
      }
    case 'cliff':
      return {
        height: 7 + rng() * 2,
        trunkR: 0.3,
        lean: 0.7 + rng() * 0.25,
        leanDir: 0,
        kink: 0.8,
        branchFrom: 0.45,
        branches: 4,
        branchLen: 0.38,
        padR: 1.6,
        padTh: 0.6,
        branchBias: 0,
        branchBiasAmt: 0.6,
        crown: 1,
        detail,
      }
    case 'ridge':
      return {
        height: 9 + rng() * 2,
        trunkR: 0.28,
        lean: 0.1 + rng() * 0.1,
        leanDir: rng() * 6.28,
        kink: 0.6,
        branchFrom: 0.45,
        branches: 4,
        branchLen: 0.24,
        padR: 1.7,
        padTh: 0.7,
        detail,
      }
    case 'hero':
      return {
        height: 12,
        trunkR: 0.46,
        lean: 0.3,
        leanDir: 0,
        kink: 0.9,
        branchFrom: 0.42,
        branches: 7,
        branchLen: 0.3,
        padR: 2.0,
        padTh: 0.7,
        detail,
      }
    default:
      return {
        height: 10.5 + rng() * 2.5,
        trunkR: 0.3,
        lean: 0.08 + rng() * 0.1,
        leanDir: rng() * 6.28,
        kink: 0.6,
        branchFrom: 0.42,
        branches: 5,
        branchLen: 0.23,
        padR: 1.75,
        padTh: 0.7,
        detail,
      }
  }
}
