// 旅人的身体：袍身、袖子、头、斗笠、腿脚、腰带、葫芦。全部是参数曲面，绑在骨架上。
// 袍摆、飘带这些会动的布在 cloth.ts；伞在 umbrella.ts。

import * as THREE from 'three'
import { DIM, GROUP, J, PART } from './consts'
import { MeshBuilder, sampleRings, superEllipse, type Ring, type Vtx } from './mesh'
import type { Skeleton } from './skeleton'

const TAU = Math.PI * 2
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** 袍身在某高度的截面半径（腰带、布料的挂点都要贴着它） */
const TORSO_RINGS: Ring[] = [
  { y: 1.192, rx: 0.05, rz: 0.05, cz: 0.004 },
  { y: 1.168, rx: 0.066, rz: 0.06, cz: 0.004 },
  { y: 1.14, rx: 0.118, rz: 0.08, cz: 0.006 },
  { y: 1.1, rx: 0.166, rz: 0.097, cz: 0.006 },
  { y: 1.03, rx: 0.168, rz: 0.108, cz: 0.004 },
  { y: 0.95, rx: 0.154, rz: 0.108, cz: 0 },
  { y: 0.87, rx: 0.14, rz: 0.102, cz: -0.002 },
  { y: 0.8, rx: 0.134, rz: 0.1, cz: 0 },
  { y: 0.73, rx: 0.146, rz: 0.108, cz: 0 },
]
const TORSO_TOP = TORSO_RINGS[0].y
const TORSO_BOTTOM = TORSO_RINGS[TORSO_RINGS.length - 1].y
const _ring: Ring = { y: 0, rx: 0, rz: 0, cx: 0, cz: 0 }
const _xz = { x: 0, z: 0 }

/** 袍身表面上的一点：y 高度、theta 绕身一周（0 在 +X，π/2 在 +Z 即背后） */
export function torsoPoint(y: number, theta: number, out: THREE.Vector3, inflate = 0): THREE.Vector3 {
  const t = (TORSO_TOP - y) / (TORSO_TOP - TORSO_BOTTOM)
  sampleRings(TORSO_RINGS, t, _ring)
  superEllipse(theta, _ring.rx + inflate, _ring.rz + inflate, 2.35, _xz)
  return out.set(_xz.x + (_ring.cx ?? 0), y, _xz.z + (_ring.cz ?? 0))
}

function torsoSkin(y: number, v: Vtx): void {
  if (y >= 0.99) v.bind(J.CHEST)
  else if (y >= 0.87) v.bind2(J.SPINE, J.CHEST, smooth(0.87, 0.99, y))
  else v.bind2(J.HIPS, J.SPINE, smooth(0.74, 0.87, y))
}

export function buildBody(skel: Skeleton): THREE.BufferGeometry {
  const b = new MeshBuilder()
  const tmp = new THREE.Vector3()

  // ── 袍身 ──
  b.surface(28, 22, true, (u, v, o) => {
    const y = TORSO_TOP + (TORSO_BOTTOM - TORSO_TOP) * v
    torsoPoint(y, u * TAU, o.p)
    torsoSkin(y, o)
    o.part = PART.ROBE_TORSO
    o.group = GROUP.ROBE_FRONT
    o.u = u
    o.v = v
  })

  // ── 脖子 ──
  b.surface(12, 4, true, (u, v, o) => {
    const y = 1.15 + 0.13 * v
    const r = 0.043 - 0.004 * Math.sin(v * Math.PI)
    o.p.set(Math.cos(u * TAU) * r, y, Math.sin(u * TAU) * r + 0.004)
    o.bind2(J.NECK, J.HEAD, smooth(0.25, 0.9, v))
    o.part = PART.SKIN
    o.group = GROUP.SKIN
  })

  // ── 头：略带下巴的椭球 ──
  const hc = new THREE.Vector3(0, DIM.headCenterY, -0.004)
  b.surface(24, 16, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    const sy = Math.cos(phi)
    const sr = Math.sin(phi)
    // 下半张脸收窄一点，成个圆下巴
    const chin = sy < 0 ? 1 - 0.16 * sy * sy : 1
    const front = Math.sin(th) < 0 ? 1 : 0
    o.p.set(
      hc.x + Math.cos(th) * sr * DIM.headRx * chin,
      hc.y + sy * DIM.headRy,
      hc.z + Math.sin(th) * sr * DIM.headRz * (sy < 0 ? 1 - 0.1 * sy * sy * front : 1),
    )
    o.bind(J.HEAD)
    o.part = PART.SKIN
    o.group = GROUP.SKIN
    o.u = u
    o.v = v
  })

  // ── 发髻：脑后低低挽一个，露在笠檐底下 ──
  b.surface(12, 8, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    o.p.set(Math.cos(th) * Math.sin(phi) * 0.05, 1.295 + Math.cos(phi) * 0.046, 0.148 + Math.sin(th) * Math.sin(phi) * 0.044)
    o.bind(J.HEAD)
    o.part = PART.HAIR
    o.group = GROUP.SKIN
  })

  // ── 斗笠 ──
  buildHat(b, skel)

  // ── 袖子、小臂、手 ──
  for (const side of [-1, 1]) buildArm(b, skel, side)

  // ── 裤子、腿、鞋 ──
  // 胯：袍摆掀开时露出来的那一团
  b.surface(16, 10, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    o.p.set(Math.cos(th) * Math.sin(phi) * 0.128, 0.645 + Math.cos(phi) * 0.095, Math.sin(th) * Math.sin(phi) * 0.098)
    o.bind(J.HIPS)
    o.part = PART.TROUSERS
    o.group = GROUP.LEG_L
    o.shade = 0.85
  })
  for (const side of [-1, 1]) buildLeg(b, skel, side)

  // ── 腰带 ──
  b.surface(28, 6, true, (u, v, o) => {
    const y = 0.848 - 0.086 * v
    const bulge = 0.013 + 0.007 * Math.sin(v * Math.PI)
    torsoPoint(y, u * TAU, o.p, bulge)
    o.bind2(J.HIPS, J.SPINE, 0.5)
    o.part = PART.SASH
    o.group = GROUP.SASH
    o.u = u
    o.v = v
  })
  // 腰带的结，打在左前方
  torsoPoint(0.805, Math.PI * 1.36, tmp, 0.022)
  const knot = tmp.clone()
  b.surface(10, 8, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    o.p.set(knot.x + Math.cos(th) * Math.sin(phi) * 0.034, knot.y + Math.cos(phi) * 0.03, knot.z + Math.sin(th) * Math.sin(phi) * 0.026)
    o.bind2(J.HIPS, J.SPINE, 0.5)
    o.part = PART.SASH
    o.group = GROUP.SASH
    o.shade = 0.9
  })

  // ── 葫芦：挂在右后腰 ──
  buildGourd(b, skel)

  return b.build()
}

/** 腰带结在模型空间的位置（飘带的挂点） */
export function sashKnotPos(out: THREE.Vector3): THREE.Vector3 {
  return torsoPoint(0.795, Math.PI * 1.36, out, 0.03)
}

function buildHat(b: MeshBuilder, skel: Skeleton): void {
  const M = skel.bindMatrix(J.HAT)
  const R = DIM.hatR
  const top = DIM.hatTopY
  const rim = DIM.hatRimY
  // 外面：尖顶，往外渐平（略带内凹的笠面），顶上一个小结
  const outer = (t: number): [number, number] => {
    // t: 0 笠尖 → 1 檐口
    if (t < 0.06) {
      const k = t / 0.06
      return [0.021 * Math.sin((k * Math.PI) / 2), top + 0.03 - 0.022 * (1 - Math.cos((k * Math.PI) / 2))]
    }
    const k = (t - 0.06) / 0.94
    const r = 0.021 + (R - 0.021) * k
    const y = top + 0.008 - (top + 0.008 - rim) * Math.pow(k, 0.86)
    return [r, y]
  }
  b.surface(32, 18, true, (u, v, o) => {
    const [r, y] = outer(v)
    const th = u * TAU
    o.p.set(Math.cos(th) * r, y, Math.sin(th) * r).applyMatrix4(M)
    o.bind(J.HAT)
    o.part = PART.HAT
    o.group = GROUP.HAT
    o.u = u
    o.v = v
  })
  // 里面：从檐口卷回来，一个浅浅的碗
  b.surface(
    32,
    8,
    true,
    (u, v, o) => {
      const th = u * TAU
      let r: number
      let y: number
      if (v < 0.12) {
        // 檐口的卷边
        const k = v / 0.12
        r = R - 0.004 * k
        y = rim - 0.013 * k
      } else {
        const k = (v - 0.12) / 0.88
        r = (R - 0.004) * (1 - k)
        y = rim - 0.013 + (top - 0.03 - rim) * Math.pow(k, 1.25)
      }
      o.p.set(Math.cos(th) * r, y, Math.sin(th) * r).applyMatrix4(M)
      o.bind(J.HAT)
      o.part = PART.HAT_UNDER
      o.group = GROUP.HAT
      o.u = u
      o.v = 1 - v
    },
    { auto: false, flip: true },
  )
}

/** 袖子的最大垂坠量（袖口处，米） */
const SLEEVE_DROP = 0.185

function buildArm(b: MeshBuilder, skel: Skeleton, side: number): void {
  const upper = side < 0 ? J.ARM_L : J.ARM_R
  const fore = side < 0 ? J.FORE_L : J.FORE_R
  const hand = side < 0 ? J.HAND_L : J.HAND_R
  const M = skel.bindMatrix(upper)
  const Mh = skel.bindMatrix(hand)
  const R = new THREE.Matrix3().setFromMatrix4(M)
  const L = DIM.upperArm + DIM.foreArm
  const sleeveLen = L + 0.014
  const group = side < 0 ? GROUP.SLEEVE_L : GROUP.SLEEVE_R

  // 大袖：肩头是个圆包，往下渐宽成一口扁钟；袖口往里翻一圈浅浅的“漏斗”收到手腕上，
  // 这样屈肘时袖口冲着镜头也看不进一个黑洞。垂坠、滑落、鼓风都在顶点着色器里（见 material.ts）。
  // 截面：左右宽（rx）、前后扁（rz）。
  const rxAt = (t: number) => 0.06 + 0.006 * smooth(0, 0.15, t) + 0.024 * smooth(0.3, 1, t)
  const rzAt = (t: number) => 0.058 + 0.004 * smooth(0, 0.15, t) + 0.004 * smooth(0.3, 1, t)
  // 沿 v 分三段：肩包 → 袖筒 → 袖口内翻
  const CAP = 3
  const TUBE = 13
  const LIP = 3
  const rows = CAP + TUBE + LIP
  // 袖袋在哪一侧：手臂下垂时，袋子垂在手腕的内后方
  const pouchDir = new THREE.Vector3(-side * 0.45, 0, 0.9).normalize()
  b.surface(16, rows, true, (u, _v, o, _iu, iv) => {
    const th = u * TAU
    let t: number // 沿袖长 0..1
    let y: number
    let scale = 1 // 截面缩放
    let lip = 0
    if (iv < CAP) {
      // 肩包：以肩关节为心的半个椭球
      const a = ((iv / CAP) * Math.PI) / 2
      t = 0
      y = 0.062 * Math.cos(a)
      scale = Math.max(0.02, Math.sin(a))
    } else if (iv <= CAP + TUBE) {
      t = (iv - CAP) / TUBE
      y = -t * sleeveLen
    } else {
      // 内翻：从袖口沿往里、往回收
      lip = (iv - CAP - TUBE) / LIP
      t = 1
      y = -sleeveLen + 0.036 * lip * lip
      scale = 1 - 0.66 * Math.sin((lip * Math.PI) / 2)
    }
    const rx = rxAt(t) * scale
    const rz = rzAt(t) * scale
    o.p.set(Math.cos(th) * rx, y, Math.sin(th) * rz).applyMatrix4(M)
    o.bind2(upper, fore, smooth(DIM.upperArm - 0.07, DIM.upperArm + 0.07, -y))
    o.part = PART.ROBE_SLEEVE
    o.group = group
    o.sleeve = side < 0 ? 1 : 2
    const k = smooth(0.1, 1, t)
    o.drop = SLEEVE_DROP * Math.pow(k, 1.3)
    o.slide = 0.6 * DIM.foreArm * smooth(0.5, 1, t) + 0.1 * DIM.upperArm * smooth(0.2, 0.6, t)
    o.flutter = 0.5 * k
    o.rad.set(Math.cos(th), 0, Math.sin(th))
    o.pouch = smooth(-0.15, 0.95, o.rad.dot(pouchDir))
    o.rad.applyMatrix3(R)
    o.u = u
    // v：0..1 是袖筒外面（1 = 袖口沿），内翻的部分记成负数，着色器据此不画缘边、罩一层暗
    o.v = lip > 0 ? -lip : t
    o.shade = lip > 0 ? 1 - 0.3 * Math.sin((lip * Math.PI) / 2) : 1
  })

  // 小臂：中衣的窄袖（大袖滑下去时露出来），腕口收一道
  b.surface(10, 6, true, (u, v, o) => {
    const th = u * TAU
    const r = 0.039 - 0.008 * v + 0.004 * smooth(0.82, 1, v)
    o.p.set(Math.cos(th) * r, -DIM.upperArm + 0.03 - v * (DIM.foreArm + 0.022), Math.sin(th) * r).applyMatrix4(M)
    o.bind(fore)
    o.part = PART.INNER
    o.group = group
    o.u = u
    o.v = v
  })

  // 手：一只小连指手套似的椭球，加个拇指
  b.surface(12, 8, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    o.p.set(Math.cos(th) * Math.sin(phi) * 0.025, -0.044 + Math.cos(phi) * 0.052, Math.sin(th) * Math.sin(phi) * 0.034).applyMatrix4(Mh)
    o.bind(hand)
    o.part = PART.SKIN
    o.group = GROUP.SKIN
  })
  b.surface(8, 6, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    o.p.set(Math.cos(th) * Math.sin(phi) * 0.014, -0.032 + Math.cos(phi) * 0.026, -0.03 + Math.sin(th) * Math.sin(phi) * 0.016).applyMatrix4(Mh)
    o.bind(hand)
    o.part = PART.SKIN
    o.group = GROUP.SKIN
  })
}

function buildLeg(b: MeshBuilder, skel: Skeleton, side: number): void {
  const thigh = side < 0 ? J.THIGH_L : J.THIGH_R
  const shin = side < 0 ? J.SHIN_L : J.SHIN_R
  const foot = side < 0 ? J.FOOT_L : J.FOOT_R
  const M = skel.bindMatrix(thigh)
  const Mf = skel.bindMatrix(foot)
  const group = side < 0 ? GROUP.LEG_L : GROUP.LEG_R
  const L = DIM.thigh + DIM.shin
  const rings: Ring[] = [
    { y: 0.035, rx: 0.074, rz: 0.078 },
    { y: -0.1, rx: 0.074, rz: 0.078 },
    { y: -0.22, rx: 0.064, rz: 0.068 },
    { y: -DIM.thigh, rx: 0.058, rz: 0.06, cz: -0.004 },
    { y: -0.37, rx: 0.056, rz: 0.06, cz: 0.006 },
    { y: -0.46, rx: 0.046, rz: 0.048, cz: 0.004 },
    { y: -L - 0.01, rx: 0.039, rz: 0.042 },
  ]
  const ring: Ring = { y: 0, rx: 0, rz: 0 }
  b.surface(12, 14, true, (u, v, o) => {
    sampleRings(rings, v, ring)
    const th = u * TAU
    o.p.set(Math.cos(th) * ring.rx + (ring.cx ?? 0), ring.y, Math.sin(th) * ring.rz + (ring.cz ?? 0)).applyMatrix4(M)
    o.bind2(thigh, shin, smooth(DIM.thigh - 0.06, DIM.thigh + 0.06, -ring.y))
    o.part = PART.TROUSERS
    o.group = group
    o.u = u
    o.v = v
  })
  // 布鞋：前头略翘，底是平的
  b.surface(14, 10, true, (u, v, o) => {
    const phi = v * Math.PI
    const th = u * TAU
    const sx = Math.cos(th) * Math.sin(phi)
    const sy = Math.cos(phi)
    const sz = Math.sin(th) * Math.sin(phi)
    // 鞋头（-Z）更长更扁
    const zlen = sz < 0 ? 0.118 : 0.07
    let y = -0.03 + sy * 0.045
    const z = -0.022 + sz * zlen
    const toe = smooth(0.03, 0.14, -z)
    y = Math.max(y, -DIM.ankleY + 0.012 * toe * toe)
    if (sy > 0) y -= 0.012 * toe
    o.p.set(sx * 0.046 * (1 - 0.18 * toe), y, z).applyMatrix4(Mf)
    o.bind(foot)
    o.part = PART.SHOE
    o.group = group
  })
}

function buildGourd(b: MeshBuilder, skel: Skeleton): void {
  const M = skel.bindMatrix(J.GOURD)
  // 自上而下：系绳、塞子、小肚、细腰、大肚
  const prof: [number, number][] = [
    [0.0, 0.004],
    [-0.035, 0.004],
    [-0.04, 0.011],
    [-0.056, 0.012],
    [-0.062, 0.022],
    [-0.08, 0.034],
    [-0.098, 0.033],
    [-0.112, 0.021],
    [-0.126, 0.03],
    [-0.15, 0.05],
    [-0.175, 0.054],
    [-0.198, 0.044],
    [-0.214, 0.022],
    [-0.219, 0.0],
  ]
  const n = prof.length - 1
  const cr = (a: number, bb: number, c: number, d: number, k: number) =>
    0.5 * (2 * bb + (-a + c) * k + (2 * a - 5 * bb + 4 * c - d) * k * k + (-a + 3 * bb - 3 * c + d) * k * k * k)
  b.surface(12, n * 2, true, (u, v, o) => {
    const f = v * n
    const i = Math.min(Math.floor(f), n - 1)
    const k = f - i
    const p0 = prof[Math.max(i - 1, 0)]
    const p1 = prof[i]
    const p2 = prof[i + 1]
    const p3 = prof[Math.min(i + 2, n)]
    const y = p1[0] + (p2[0] - p1[0]) * k
    const r = Math.max(0, cr(p0[1], p1[1], p2[1], p3[1], k))
    const th = u * TAU
    o.p.set(Math.cos(th) * r, y, Math.sin(th) * r).applyMatrix4(M)
    o.bind(J.GOURD)
    o.part = PART.GOURD
    o.group = GROUP.GOURD
    o.u = u
    o.v = v
  })
}
