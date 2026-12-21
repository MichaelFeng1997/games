// 会动的布：袍摆的前后两片、笠后的两根飘带、腰带垂下的两条尾巴，以及袖袋和葫芦的摆锤。
//
// 做法是一个很小的 Verlet 质点系统，在“模型空间”（跟着旅人的位置和朝向走的坐标系）里积分：
// 这样瞬移、高速移动都不会把布甩飞；惯性（加速、转身）和迎面的风则作为力加进来，
// 所以跑起来袍摆向后飘，下落时向上鼓，落地时往下一沉。
// 袍摆对腿的碰撞是单向的：前片永远在腿的前面，后片永远在后面，姿势怎么突变都不会穿进去。

import * as THREE from 'three'
import { DIM, GROUP, J, PART } from './consts'
import { sashKnotPos, torsoPoint } from './body'
import { MeshBuilder } from './mesh'
import type { Skeleton } from './skeleton'

const TAU = Math.PI * 2

/** 袍摆每片的质点格数 */
const PC = 7
const PR = 6
/** 渲染时每片插值成的格数 */
const FC = PC * 2 - 1
const FR = PR * 2 - 1
/** 袍摆各排的高度（静止时），第 0 排压在腰带底下 */
const ROW_Y = [0.8, 0.705, 0.6, 0.49, 0.38, DIM.hemY]

const COLLIDE_NONE = 0
const COLLIDE_FRONT = 1
const COLLIDE_BACK = 2
const COLLIDE_RADIAL = 3

interface Chain {
  start: number
  count: number
  width: number
  part: number
  /** 渲染网格里的起始顶点 */
  vstart: number
}

export interface ClothEnv {
  /** 模型空间里的“风”（米/秒）：真实的风减去自身的速度 */
  air: THREE.Vector3
  /** 模型空间里的等效重力（已含惯性力） */
  gravity: THREE.Vector3
  /** 这一帧朝向转过的角度（弧度） */
  dYaw: number
  /** 脚下是否有地面（有的话布不会沉到地面以下） */
  floor: boolean
  time: number
}

/** 链上两点中间的 Catmull-Rom 中点（i0/i3 为 -1 时按端点外推）。写成顶层函数，免得每帧新建闭包。 */
function catmull(p: Float32Array, i0: number, i1: number, i2: number, i3: number, o: number): number {
  const b = p[i1 + o]
  const c = p[i2 + o]
  const a = i0 >= 0 ? p[i0 + o] : 2 * b - c
  const d = i3 >= 0 ? p[i3 + o] : 2 * c - b
  return (-a + 9 * b + 9 * c - d) / 16
}

const _v = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _m = new THREE.Matrix4()
const _mi = new THREE.Matrix4()

export class Cloth {
  readonly mesh: THREE.Mesh
  /** 两只袖袋的垂向（模型空间，长度约 1），0 = 左，1 = 右 */
  readonly sleeveDir = [new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, -1, 0)]
  /** 葫芦的垂向 */
  readonly gourdDir = new THREE.Vector3(0, -1, 0)

  private skel: Skeleton
  private n = 0
  private p: Float32Array
  private q: Float32Array
  private invMass: Float32Array
  /** 每个质点的静止位置所在的骨骼，以及在该骨骼本地的坐标 */
  private restBone: Int8Array
  private restBone2: Int8Array
  private rest: Float32Array
  private rest2: Float32Array
  /** 被钉住的质点上一帧的位置（子步之间插值用） */
  private pinPrev: Float32Array
  private pinNow: Float32Array
  private memory: Float32Array
  private tether: Float32Array
  private collide: Uint8Array
  private drag: Float32Array
  /** 迎面风在竖直方向上的作用比例：飘带下落时不该像天线一样直直竖起 */
  private lift: Float32Array
  /** 乱流的强弱：飘带抖得比袍摆厉害 */
  private flutter: Float32Array

  private ci: number[] = []
  private cj: number[] = []
  private cl: number[] = []
  private ck: number[] = []

  private panelStart = [0, 0]
  private chains: Chain[] = []
  private sleeveIdx = [0, 0]
  private gourdIdx = 0

  /** 碰撞球（模型空间 / 胯空间各一份）：x,y,z,r */
  private spheres = new Float32Array(16 * 4)
  private spheresHips = new Float32Array(16 * 4)
  private nLegSpheres = 0
  private nSpheres = 0

  private posAttr: THREE.BufferAttribute
  private nrmAttr: THREE.BufferAttribute
  private fine = new Float32Array(FC * FR * 3)
  private col = new Float32Array(PC * FR * 3)
  private fresh = true

  constructor(skel: Skeleton, material: THREE.Material) {
    this.skel = skel
    const P: number[] = []
    const bone: number[] = []
    const bone2: number[] = []
    const inv: number[] = []
    const mem: number[] = []
    const teth: number[] = []
    const coll: number[] = []
    const drag: number[] = []
    const tmp = new THREE.Vector3()

    const add = (x: number, y: number, z: number, b: number, b2: number, im: number, m: number, t: number, c: number, d: number): number => {
      P.push(x, y, z)
      bone.push(b)
      bone2.push(b2)
      inv.push(im)
      mem.push(m)
      teth.push(t)
      coll.push(c)
      drag.push(d)
      return P.length / 3 - 1
    }
    const link = (i: number, j: number, k: number) => {
      const dx = P[i * 3] - P[j * 3]
      const dy = P[i * 3 + 1] - P[j * 3 + 1]
      const dz = P[i * 3 + 2] - P[j * 3 + 2]
      this.ci.push(i)
      this.cj.push(j)
      this.cl.push(Math.sqrt(dx * dx + dy * dy + dz * dz))
      this.ck.push(k)
    }

    // ── 袍摆：前片、后片 ──
    for (let panel = 0; panel < 2; panel++) {
      const start = P.length / 3
      this.panelStart[panel] = start
      // 前片从左侧（-X）经正前（-Z）到右侧；后片从右侧经背后到左侧，两头多包过去一点盖住前片的边
      const th0 = panel === 0 ? Math.PI + 0.1 : -0.16
      const th1 = panel === 0 ? TAU - 0.1 : Math.PI + 0.16
      for (let r = 0; r < PR; r++) {
        const y = ROW_Y[r]
        const t = (ROW_Y[0] - y) / (ROW_Y[0] - ROW_Y[PR - 1])
        const flare = Math.pow(t, 0.85)
        for (let c = 0; c < PC; c++) {
          const th = th0 + ((th1 - th0) * c) / (PC - 1)
          // 腰间贴着袍身，往下渐渐撑开成一口钟
          torsoPoint(0.8, th, tmp, 0.004 + (panel === 1 ? 0.004 : 0))
          const rx = 0.138 + 0.084 * flare + (panel === 1 ? 0.006 : 0)
          const rz = 0.104 + 0.086 * flare + (panel === 1 ? 0.006 : 0)
          const x = r === 0 ? tmp.x : Math.cos(th) * rx
          const z = r === 0 ? tmp.z : Math.sin(th) * rz
          add(
            x,
            y,
            z,
            J.HIPS,
            r === 0 ? J.SPINE : J.HIPS,
            r === 0 ? 0 : 1,
            r === 1 ? 0.5 : r === 2 ? 0.05 : 0.012,
            0.05 + r * 0.085,
            panel === 0 ? COLLIDE_FRONT : COLLIDE_BACK,
            1.0 + 0.5 * t,
          )
        }
      }
      const at = (c: number, r: number) => start + r * PC + c
      for (let r = 0; r < PR; r++) {
        for (let c = 0; c < PC; c++) {
          if (c + 1 < PC) link(at(c, r), at(c + 1, r), 0.9)
          if (r + 1 < PR) link(at(c, r), at(c, r + 1), 1)
          if (c + 1 < PC && r + 1 < PR) {
            link(at(c, r), at(c + 1, r + 1), 0.25)
            link(at(c + 1, r), at(c, r + 1), 0.25)
          }
          // 抗弯：保持钟形的弧度，不让布揉成一团
          if (c + 2 < PC) link(at(c, r), at(c + 2, r), 0.55)
          if (r + 2 < PR) link(at(c, r), at(c, r + 2), 0.3)
        }
      }
    }

    // ── 飘带与腰带尾 ──
    const chain = (anchor: THREE.Vector3, b: number, b2: number, dir: THREE.Vector3, segs: number, segLen: number, width: number, part: number) => {
      const start = P.length / 3
      for (let k = 0; k <= segs; k++) {
        const i = add(
          anchor.x + dir.x * segLen * k,
          anchor.y + dir.y * segLen * k,
          anchor.z + dir.z * segLen * k,
          b,
          b2,
          k === 0 ? 0 : 1,
          0,
          0,
          COLLIDE_RADIAL,
          2.2,
        )
        if (k > 0) link(i - 1, i, 1)
        if (k > 1) link(i - 2, i, 0.12)
      }
      this.chains.push({ start, count: segs + 1, width, part, vstart: 0 })
    }
    // 笠后的两根飘带：系在后脑的笠圈上
    for (const sx of [-1, 1]) {
      chain(new THREE.Vector3(sx * 0.035, DIM.hatPivotY + DIM.hatRimY - 0.012, 0.185), J.HAT, J.HAT, new THREE.Vector3(sx * 0.12, -0.99, 0.08).normalize(), 4, sx < 0 ? 0.105 : 0.088, 0.024, PART.RIBBON)
    }
    // 腰带结垂下的两条尾巴
    sashKnotPos(tmp)
    chain(tmp.clone(), J.HIPS, J.SPINE, new THREE.Vector3(-0.1, -1, -0.04).normalize(), 3, 0.1, 0.034, PART.SASH_TAIL)
    chain(tmp.clone().add(new THREE.Vector3(0.012, 0, -0.004)), J.HIPS, J.SPINE, new THREE.Vector3(0.12, -1, -0.06).normalize(), 3, 0.078, 0.03, PART.SASH_TAIL)

    // ── 摆锤：袖袋 ×2、葫芦 ──
    for (let s = 0; s < 2; s++) {
      const hand = s === 0 ? J.HAND_L : J.HAND_R
      skel.pos(hand, tmp)
      const a = add(tmp.x, tmp.y, tmp.z, hand, hand, 0, 0, 0, COLLIDE_NONE, 0)
      const bIdx = add(tmp.x, tmp.y - 0.2, tmp.z, hand, hand, 1, 0, 0, COLLIDE_RADIAL, 1.6)
      link(a, bIdx, 1)
      this.sleeveIdx[s] = bIdx
    }
    {
      skel.pos(J.GOURD, tmp)
      const a = add(tmp.x, tmp.y, tmp.z, J.GOURD, J.GOURD, 0, 0, 0, COLLIDE_NONE, 0)
      const bIdx = add(tmp.x, tmp.y - 0.16, tmp.z, J.GOURD, J.GOURD, 1, 0, 0, COLLIDE_RADIAL, 0.5)
      link(a, bIdx, 1)
      this.gourdIdx = bIdx
    }

    this.n = P.length / 3
    this.p = new Float32Array(P)
    this.q = new Float32Array(P)
    this.pinPrev = new Float32Array(P)
    this.pinNow = new Float32Array(P)
    this.invMass = new Float32Array(inv)
    this.memory = new Float32Array(mem)
    this.tether = new Float32Array(teth)
    this.collide = new Uint8Array(coll)
    this.drag = new Float32Array(drag)
    this.lift = new Float32Array(this.n).fill(1)
    this.flutter = new Float32Array(this.n).fill(0.22)
    this.chains.forEach((ch, k) => {
      // 前两条是笠后飘带，后两条是腰带尾
      for (let i = ch.start + 1; i < ch.start + ch.count; i++) {
        this.lift[i] = k < 2 ? 0.3 : 0.6
        this.flutter[i] = k < 2 ? 0.75 : 0.45
      }
    })
    this.restBone = new Int8Array(bone)
    this.restBone2 = new Int8Array(bone2)
    // 静止位置换算到骨骼本地坐标
    this.rest = new Float32Array(this.n * 3)
    this.rest2 = new Float32Array(this.n * 3)
    for (let i = 0; i < this.n; i++) {
      _v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).applyMatrix4(skel.bindInv[bone[i]])
      this.rest[i * 3] = _v.x
      this.rest[i * 3 + 1] = _v.y
      this.rest[i * 3 + 2] = _v.z
      _v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).applyMatrix4(skel.bindInv[bone2[i]])
      this.rest2[i * 3] = _v.x
      this.rest2[i * 3 + 1] = _v.y
      this.rest2[i * 3 + 2] = _v.z
    }

    // ── 渲染网格 ──
    const mb = new MeshBuilder()
    for (let panel = 0; panel < 2; panel++) {
      mb.surface(
        FC - 1,
        FR - 1,
        false,
        (u, v, o) => {
          o.p.set(u, -v, panel)
          o.bind(J.IDENT)
          o.part = PART.ROBE_PANEL
          o.group = panel === 0 ? GROUP.ROBE_FRONT : GROUP.ROBE_BACK
          o.u = u
          o.v = v
          o.flutter = 0.5 * v * v
        },
        { auto: false, flip: true },
      )
    }
    for (const ch of this.chains) {
      ch.vstart = mb.count
      const samples = ch.count * 2 - 1
      mb.surface(
        1,
        samples - 1,
        false,
        (u, v, o) => {
          o.p.set(u, -v, 0)
          o.bind(J.IDENT)
          o.part = ch.part
          o.group = GROUP.THIN
          o.u = u
          o.v = v
          o.flutter = v
        },
        { auto: false },
      )
    }
    const geo = mb.build()
    this.posAttr = geo.getAttribute('position') as THREE.BufferAttribute
    this.nrmAttr = geo.getAttribute('normal') as THREE.BufferAttribute
    this.posAttr.setUsage(THREE.DynamicDrawUsage)
    this.nrmAttr.setUsage(THREE.DynamicDrawUsage)
    this.mesh = new THREE.Mesh(geo, material)
    this.mesh.frustumCulled = false
    this.mesh.name = 'avatar-cloth'
  }

  /** 把所有质点放回静止位置（瞬移、出错时用） */
  reset(): void {
    this.fresh = true
  }

  private restPos(i: number, out: THREE.Vector3): THREE.Vector3 {
    const b = this.restBone[i]
    const b2 = this.restBone2[i]
    out.set(this.rest[i * 3], this.rest[i * 3 + 1], this.rest[i * 3 + 2]).applyMatrix4(this.skel.joints[b].matrixWorld)
    if (b2 !== b) {
      _v2.set(this.rest2[i * 3], this.rest2[i * 3 + 1], this.rest2[i * 3 + 2]).applyMatrix4(this.skel.joints[b2].matrixWorld)
      out.lerp(_v2, 0.5)
    }
    return out
  }

  private gatherSpheres(): void {
    const sk = this.skel
    const S = this.spheres
    let k = 0
    const put = (joint: number, x: number, y: number, z: number, r: number) => {
      sk.point(joint, x, y, z, _v)
      S[k * 4] = _v.x
      S[k * 4 + 1] = _v.y
      S[k * 4 + 2] = _v.z
      S[k * 4 + 3] = r
      k++
    }
    // 胯和两条腿（袍摆用单向碰撞，其余用径向碰撞）
    put(J.HIPS, -0.045, -0.01, 0, 0.105)
    put(J.HIPS, 0.045, -0.01, 0, 0.105)
    for (const [thigh, shin] of [
      [J.THIGH_L, J.SHIN_L],
      [J.THIGH_R, J.SHIN_R],
    ]) {
      put(thigh, 0, -0.02, 0, 0.086)
      put(thigh, 0, -DIM.thigh * 0.5, 0, 0.082)
      put(shin, 0, 0, 0, 0.07)
      put(shin, 0, -DIM.shin * 0.5, 0, 0.064)
      put(shin, 0, -DIM.shin, 0, 0.05)
    }
    this.nLegSpheres = k
    // 躯干和头（飘带、袖袋用）
    put(J.SPINE, 0, 0.04, 0, 0.125)
    put(J.CHEST, 0, 0.1, 0, 0.14)
    put(J.HEAD, 0, 0.13, 0, 0.165)
    this.nSpheres = k
    // 换到胯空间
    _mi.copy(sk.joints[J.HIPS].matrixWorld).invert()
    const H = this.spheresHips
    for (let i = 0; i < this.nLegSpheres; i++) {
      _v.set(S[i * 4], S[i * 4 + 1], S[i * 4 + 2]).applyMatrix4(_mi)
      H[i * 4] = _v.x
      H[i * 4 + 1] = _v.y
      H[i * 4 + 2] = _v.z
      H[i * 4 + 3] = S[i * 4 + 3]
    }
  }

  /** 推进 dt 秒。调用前骨架的世界矩阵必须是这一帧的。 */
  step(dt: number, env: ClothEnv): void {
    const { p, q, n } = this
    // 钉住的点、静止位置
    for (let i = 0; i < n; i++) {
      this.restPos(i, _v)
      this.pinPrev[i * 3] = this.pinNow[i * 3]
      this.pinPrev[i * 3 + 1] = this.pinNow[i * 3 + 1]
      this.pinPrev[i * 3 + 2] = this.pinNow[i * 3 + 2]
      this.pinNow[i * 3] = _v.x
      this.pinNow[i * 3 + 1] = _v.y
      this.pinNow[i * 3 + 2] = _v.z
    }
    let bad = this.fresh
    if (!bad) {
      for (let i = 0; i < n * 3; i++) {
        if (!Number.isFinite(p[i]) || Math.abs(p[i]) > 50) {
          bad = true
          break
        }
      }
    }
    if (bad) {
      p.set(this.pinNow)
      q.set(this.pinNow)
      this.pinPrev.set(this.pinNow)
      this.fresh = false
    }
    this.gatherSpheres()
    if (!(dt > 0)) {
      this.writeMesh()
      return
    }
    dt = Math.min(dt, 1 / 20)

    // 转身：让布保留一部分“留在原地”的惯性
    const dyaw = Math.max(-0.5, Math.min(0.5, env.dYaw)) * -0.6
    if (Math.abs(dyaw) > 1e-5) {
      const c = Math.cos(dyaw)
      const s = Math.sin(dyaw)
      for (let i = 0; i < n; i++) {
        if (this.invMass[i] === 0) continue
        const x = p[i * 3]
        const z = p[i * 3 + 2]
        p[i * 3] = x * c + z * s
        p[i * 3 + 2] = -x * s + z * c
        const x2 = q[i * 3]
        const z2 = q[i * 3 + 2]
        q[i * 3] = x2 * c + z2 * s
        q[i * 3 + 2] = -x2 * s + z2 * c
      }
    }

    const steps = Math.max(1, Math.min(4, Math.ceil(dt * 110)))
    const h = dt / steps
    const g = env.gravity
    const air = env.air
    const airSpeed = air.length()
    const S = this.spheres
    const H = this.spheresHips
    const hipsM = _m.copy(this.skel.joints[J.HIPS].matrixWorld)
    const hipsMi = _mi
    const he = hipsM.elements
    const hi = hipsMi.elements

    for (let s = 0; s < steps; s++) {
      const f = (s + 1) / steps
      // 积分
      for (let i = 0; i < n; i++) {
        const ix = i * 3
        if (this.invMass[i] === 0) {
          p[ix] = this.pinPrev[ix] + (this.pinNow[ix] - this.pinPrev[ix]) * f
          p[ix + 1] = this.pinPrev[ix + 1] + (this.pinNow[ix + 1] - this.pinPrev[ix + 1]) * f
          p[ix + 2] = this.pinPrev[ix + 2] + (this.pinNow[ix + 2] - this.pinPrev[ix + 2]) * f
          q[ix] = p[ix]
          q[ix + 1] = p[ix + 1]
          q[ix + 2] = p[ix + 2]
          continue
        }
        const c = this.drag[i]
        // 风里带一点乱流，布才会抖
        const tb = env.time * 5.3 + i * 1.7
        const turb = airSpeed * this.flutter[i]
        const ax = air.x + Math.sin(tb) * turb
        const ay = air.y * this.lift[i] + Math.sin(tb * 1.31 + 1.0) * turb * 0.6
        const az = air.z + Math.cos(tb * 0.87) * turb
        const k = 1 / (1 + c * h)
        let vx = (p[ix] - q[ix]) / h
        let vy = (p[ix + 1] - q[ix + 1]) / h
        let vz = (p[ix + 2] - q[ix + 2]) / h
        vx = (vx + (g.x + c * ax) * h) * k * 0.992
        vy = (vy + (g.y + c * ay) * h) * k * 0.992
        vz = (vz + (g.z + c * az) * h) * k * 0.992
        q[ix] = p[ix]
        q[ix + 1] = p[ix + 1]
        q[ix + 2] = p[ix + 2]
        p[ix] += vx * h
        p[ix + 1] += vy * h
        p[ix + 2] += vz * h
      }

      // 形状记忆、系绳、地面
      for (let i = 0; i < n; i++) {
        if (this.invMass[i] === 0) continue
        const ix = i * 3
        const m = this.memory[i]
        const t = this.tether[i]
        if (m > 0 || t > 0) {
          const rx = this.pinPrev[ix] + (this.pinNow[ix] - this.pinPrev[ix]) * f
          const ry = this.pinPrev[ix + 1] + (this.pinNow[ix + 1] - this.pinPrev[ix + 1]) * f
          const rz = this.pinPrev[ix + 2] + (this.pinNow[ix + 2] - this.pinPrev[ix + 2]) * f
          let dx = p[ix] - rx
          let dy = p[ix + 1] - ry
          let dz = p[ix + 2] - rz
          if (m > 0) {
            const k = 1 - Math.pow(1 - m, h * 60)
            p[ix] -= dx * k
            p[ix + 1] -= dy * k
            p[ix + 2] -= dz * k
            dx *= 1 - k
            dy *= 1 - k
            dz *= 1 - k
          }
          if (t > 0) {
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
            if (d > t) {
              const k = t / d
              p[ix] = rx + dx * k
              p[ix + 1] = ry + dy * k
              p[ix + 2] = rz + dz * k
            }
          }
        }
        if (env.floor && p[ix + 1] < 0.012) {
          p[ix + 1] = 0.012
          q[ix] += (p[ix] - q[ix]) * 0.4
          q[ix + 2] += (p[ix + 2] - q[ix + 2]) * 0.4
        }
      }

      for (let it = 0; it < 4; it++) {
        // 距离约束
        const nc = this.ci.length
        for (let c = 0; c < nc; c++) {
          const i = this.ci[c]
          const j = this.cj[c]
          const wi = this.invMass[i]
          const wj = this.invMass[j]
          const ws = wi + wj
          if (ws === 0) continue
          const ix = i * 3
          const jx = j * 3
          const dx = p[jx] - p[ix]
          const dy = p[jx + 1] - p[ix + 1]
          const dz = p[jx + 2] - p[ix + 2]
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
          if (d < 1e-7) continue
          const k = ((d - this.cl[c]) / d / ws) * this.ck[c]
          p[ix] += dx * k * wi
          p[ix + 1] += dy * k * wi
          p[ix + 2] += dz * k * wi
          p[jx] -= dx * k * wj
          p[jx + 1] -= dy * k * wj
          p[jx + 2] -= dz * k * wj
        }

        // 碰撞
        for (let i = 0; i < n; i++) {
          const kind = this.collide[i]
          if (kind === COLLIDE_NONE || this.invMass[i] === 0) continue
          const ix = i * 3
          if (kind === COLLIDE_RADIAL) {
            for (let k = 0; k < this.nSpheres; k++) {
              const dx = p[ix] - S[k * 4]
              const dy = p[ix + 1] - S[k * 4 + 1]
              const dz = p[ix + 2] - S[k * 4 + 2]
              const r = S[k * 4 + 3] + 0.012
              const d2 = dx * dx + dy * dy + dz * dz
              if (d2 < r * r && d2 > 1e-10) {
                const d = Math.sqrt(d2)
                const push = (r - d) / d
                p[ix] += dx * push
                p[ix + 1] += dy * push
                p[ix + 2] += dz * push
                // 蹭着身体：去掉一点速度
                q[ix] += (p[ix] - q[ix]) * 0.25
                q[ix + 1] += (p[ix + 1] - q[ix + 1]) * 0.25
                q[ix + 2] += (p[ix + 2] - q[ix + 2]) * 0.25
              }
            }
          } else {
            // 袍摆：在胯空间里沿前后方向单向推开
            const x = p[ix]
            const y = p[ix + 1]
            const z = p[ix + 2]
            const lx = hi[0] * x + hi[4] * y + hi[8] * z + hi[12]
            const ly = hi[1] * x + hi[5] * y + hi[9] * z + hi[13]
            let lz = hi[2] * x + hi[6] * y + hi[10] * z + hi[14]
            let moved = false
            for (let k = 0; k < this.nLegSpheres; k++) {
              const dx = lx - H[k * 4]
              const dy = ly - H[k * 4 + 1]
              const r = H[k * 4 + 3] + 0.026
              const d2 = dx * dx + dy * dy
              if (d2 >= r * r) continue
              const dz = Math.sqrt(r * r - d2)
              if (kind === COLLIDE_FRONT) {
                const lim = H[k * 4 + 2] - dz
                if (lz > lim) {
                  lz = lim
                  moved = true
                }
              } else {
                const lim = H[k * 4 + 2] + dz
                if (lz < lim) {
                  lz = lim
                  moved = true
                }
              }
            }
            if (moved) {
              const nx = he[0] * lx + he[4] * ly + he[8] * lz + he[12]
              const ny = he[1] * lx + he[5] * ly + he[9] * lz + he[13]
              const nz = he[2] * lx + he[6] * ly + he[10] * lz + he[14]
              p[ix] = nx
              p[ix + 1] = ny
              p[ix + 2] = nz
              q[ix] += (nx - q[ix]) * 0.2
              q[ix + 1] += (ny - q[ix + 1]) * 0.2
              q[ix + 2] += (nz - q[ix + 2]) * 0.2
            }
          }
        }
      }

    }

    // 摆锤的输出
    for (let s = 0; s < 2; s++) {
      const b = this.sleeveIdx[s]
      const a = b - 1
      this.sleeveDir[s].set(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]).multiplyScalar(1 / 0.2)
    }
    {
      const b = this.gourdIdx
      const a = b - 1
      this.gourdDir.set(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2])
      if (this.gourdDir.lengthSq() > 1e-8) this.gourdDir.normalize()
      else this.gourdDir.set(0, -1, 0)
    }

    this.writeMesh()
  }

  /** 把质点位置写进渲染网格（袍摆做一次 Catmull-Rom 加密，求法线） */
  private writeMesh(): void {
    const p = this.p
    const pos = this.posAttr.array as Float32Array
    const nrm = this.nrmAttr.array as Float32Array
    const fine = this.fine
    const col = this.col
    let vbase = 0
    for (let panel = 0; panel < 2; panel++) {
      const start = this.panelStart[panel]
      // 先沿竖向加密：PC 列 × FR 排
      for (let c = 0; c < PC; c++) {
        for (let j = 0; j < FR; j++) {
          const r = j >> 1
          const o = (c * FR + j) * 3
          if ((j & 1) === 0) {
            const i = (start + r * PC + c) * 3
            col[o] = p[i]
            col[o + 1] = p[i + 1]
            col[o + 2] = p[i + 2]
          } else {
            const i1 = (start + r * PC + c) * 3
            const i2 = (start + (r + 1) * PC + c) * 3
            const i0 = r > 0 ? (start + (r - 1) * PC + c) * 3 : -1
            const i3 = r + 2 < PR ? (start + (r + 2) * PC + c) * 3 : -1
            for (let k = 0; k < 3; k++) {
              const b = p[i1 + k]
              const cc = p[i2 + k]
              const a = i0 >= 0 ? p[i0 + k] : 2 * b - cc
              const d = i3 >= 0 ? p[i3 + k] : 2 * cc - b
              col[o + k] = (-a + 9 * b + 9 * cc - d) / 16
            }
          }
        }
      }
      // 再沿横向加密：FC 列 × FR 排
      for (let j = 0; j < FR; j++) {
        for (let i = 0; i < FC; i++) {
          const c = i >> 1
          const o = (j * FC + i) * 3
          if ((i & 1) === 0) {
            const s = (c * FR + j) * 3
            fine[o] = col[s]
            fine[o + 1] = col[s + 1]
            fine[o + 2] = col[s + 2]
          } else {
            const s1 = (c * FR + j) * 3
            const s2 = ((c + 1) * FR + j) * 3
            const s0 = c > 0 ? ((c - 1) * FR + j) * 3 : -1
            const s3 = c + 2 < PC ? ((c + 2) * FR + j) * 3 : -1
            for (let k = 0; k < 3; k++) {
              const b = col[s1 + k]
              const cc = col[s2 + k]
              const a = s0 >= 0 ? col[s0 + k] : 2 * b - cc
              const d = s3 >= 0 ? col[s3 + k] : 2 * cc - b
              fine[o + k] = (-a + 9 * b + 9 * cc - d) / 16
            }
          }
        }
      }
      // 写位置与法线
      for (let j = 0; j < FR; j++) {
        for (let i = 0; i < FC; i++) {
          const o = (j * FC + i) * 3
          const vo = (vbase + j * FC + i) * 3
          pos[vo] = fine[o]
          pos[vo + 1] = fine[o + 1]
          pos[vo + 2] = fine[o + 2]
          const il = (j * FC + Math.max(i - 1, 0)) * 3
          const ir = (j * FC + Math.min(i + 1, FC - 1)) * 3
          const ju = (Math.max(j - 1, 0) * FC + i) * 3
          const jd = (Math.min(j + 1, FR - 1) * FC + i) * 3
          const ux = fine[ir] - fine[il]
          const uy = fine[ir + 1] - fine[il + 1]
          const uz = fine[ir + 2] - fine[il + 2]
          const wx = fine[jd] - fine[ju]
          const wy = fine[jd + 1] - fine[ju + 1]
          const wz = fine[jd + 2] - fine[ju + 2]
          let nx = uy * wz - uz * wy
          let ny = uz * wx - ux * wz
          let nz = ux * wy - uy * wx
          const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
          nx /= l
          ny /= l
          nz /= l
          nrm[vo] = nx
          nrm[vo + 1] = ny
          nrm[vo + 2] = nz
        }
      }
      vbase += FC * FR
    }

    // 飘带：沿链取样，向两侧展开成带子
    const hips = this.skel.pos(J.HIPS, _v2)
    for (const ch of this.chains) {
      const samples = ch.count * 2 - 1
      for (let sI = 0; sI < samples; sI++) {
        const k = sI >> 1
        let x: number
        let y: number
        let z: number
        const i1 = (ch.start + k) * 3
        if ((sI & 1) === 0) {
          x = p[i1]
          y = p[i1 + 1]
          z = p[i1 + 2]
        } else {
          const i2 = (ch.start + k + 1) * 3
          const i0 = k > 0 ? (ch.start + k - 1) * 3 : -1
          const i3 = k + 2 < ch.count ? (ch.start + k + 2) * 3 : -1
          x = catmull(p, i0, i1, i2, i3, 0)
          y = catmull(p, i0, i1, i2, i3, 1)
          z = catmull(p, i0, i1, i2, i3, 2)
        }
        // 切向
        const ka = Math.max(k - (sI & 1 ? 0 : 1), 0)
        const kb = Math.min(k + 1, ch.count - 1)
        const ia = (ch.start + ka) * 3
        const ib = (ch.start + kb) * 3
        let tx = p[ib] - p[ia]
        let ty = p[ib + 1] - p[ia + 1]
        let tz = p[ib + 2] - p[ia + 2]
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1
        tx /= tl
        ty /= tl
        tz /= tl
        // 朝外的方向：离开身体中轴
        let ox = x - hips.x
        let oz = z - hips.z
        const ol = Math.sqrt(ox * ox + oz * oz) || 1
        ox /= ol
        oz /= ol
        // 带宽方向 = 切向 × 朝外
        let sx = ty * oz - tz * 0
        let sy = tz * ox - tx * oz
        let sz = tx * 0 - ty * ox
        const sl = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1
        const taper = 1 - 0.35 * (sI / (samples - 1))
        const w = (ch.width * 0.5 * taper) / sl
        sx *= w
        sy *= w
        sz *= w
        // 法线 = 带宽 × 切向
        let nx = sy * tz - sz * ty
        let ny = sz * tx - sx * tz
        let nz = sx * ty - sy * tx
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
        nx /= nl
        ny /= nl
        nz /= nl
        if (nx * ox + nz * oz < 0) {
          nx = -nx
          ny = -ny
          nz = -nz
        }
        for (let e = 0; e < 2; e++) {
          const vo = (ch.vstart + sI * 2 + e) * 3
          const sgn = e === 0 ? -1 : 1
          pos[vo] = x + sx * sgn + nx * 0.004
          pos[vo + 1] = y + sy * sgn + ny * 0.004
          pos[vo + 2] = z + sz * sgn + nz * 0.004
          nrm[vo] = nx
          nrm[vo + 1] = ny
          nrm[vo + 2] = nz
        }
      }
    }
    this.posAttr.needsUpdate = true
    this.nrmAttr.needsUpdate = true
  }
}
