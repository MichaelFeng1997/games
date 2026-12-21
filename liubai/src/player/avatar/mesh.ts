// 用代码“塑”形的小工具：把参数曲面攒成一个带蒙皮权重和部位标记的几何体。
// 没有外部模型文件，旅人身上每一块都是这里生成的。

import * as THREE from 'three'
import { J } from './consts'

/** 一个顶点的全部数据。fn 回调里填写，没填的保持默认。 */
export class Vtx {
  p = new THREE.Vector3()
  /** 最多 4 根骨骼 */
  bones: number[] = [J.BODY, 0, 0, 0]
  weights: number[] = [1, 0, 0, 0]
  part = 0
  group = 0
  /** 明暗预设：1 正常，越小越暗（褶皱深处、朝下的面） */
  shade = 1
  /** 随风抖动的权重 */
  flutter = 0
  /** 袖子：0 不是袖子，1 左袖，2 右袖 */
  sleeve = 0
  /** 袖子下垂量（米） */
  drop = 0
  /** 抬臂时袖口向肘部滑落的量（米） */
  slide = 0
  /** 袖子：这个顶点属于“袖袋”那一侧的程度 0..1（手臂下垂时，袖袋垂在手腕后下方） */
  pouch = 0
  /** 袖子：顶点在袖筒截面上的朝外方向（模型空间，绑定姿势） */
  rad = new THREE.Vector3()
  /** 画细节用的坐标 */
  u = 0
  v = 0

  reset(): void {
    this.p.set(0, 0, 0)
    this.bones[0] = J.BODY
    this.bones[1] = this.bones[2] = this.bones[3] = 0
    this.weights[0] = 1
    this.weights[1] = this.weights[2] = this.weights[3] = 0
    this.part = 0
    this.group = 0
    this.shade = 1
    this.flutter = 0
    this.sleeve = 0
    this.drop = 0
    this.slide = 0
    this.pouch = 0
    this.rad.set(0, 0, 0)
    this.u = 0
    this.v = 0
  }

  /** 绑到一根骨骼 */
  bind(bone: number): this {
    this.bones[0] = bone
    this.bones[1] = this.bones[2] = this.bones[3] = 0
    this.weights[0] = 1
    this.weights[1] = this.weights[2] = this.weights[3] = 0
    return this
  }

  /** 在两根骨骼之间过渡：t = 0 全是 a，t = 1 全是 b */
  bind2(a: number, b: number, t: number): this {
    const k = t < 0 ? 0 : t > 1 ? 1 : t
    this.bones[0] = a
    this.bones[1] = b
    this.bones[2] = this.bones[3] = 0
    this.weights[0] = 1 - k
    this.weights[1] = k
    this.weights[2] = this.weights[3] = 0
    return this
  }
}

export type SurfaceFn = (u: number, v: number, out: Vtx, iu: number, iv: number) => void

export class MeshBuilder {
  pos: number[] = []
  nrm: number[] = []
  uv: number[] = []
  skinIdx: number[] = []
  skinW: number[] = []
  tag: number[] = []
  aux: number[] = []
  rad: number[] = []
  idx: number[] = []
  private scratch = new Vtx()

  get count(): number {
    return this.pos.length / 3
  }

  push(v: Vtx): number {
    const i = this.count
    this.pos.push(v.p.x, v.p.y, v.p.z)
    this.nrm.push(0, 1, 0)
    this.uv.push(v.u, v.v)
    this.skinIdx.push(v.bones[0], v.bones[1], v.bones[2], v.bones[3])
    const s = v.weights[0] + v.weights[1] + v.weights[2] + v.weights[3] || 1
    this.skinW.push(v.weights[0] / s, v.weights[1] / s, v.weights[2] / s, v.weights[3] / s)
    this.tag.push(v.part, v.group, v.shade, v.flutter)
    this.aux.push(v.sleeve, v.drop, v.slide, v.pouch)
    this.rad.push(v.rad.x, v.rad.y, v.rad.z)
    return i
  }

  /**
   * 参数曲面：u 方向 nu 格、v 方向 nv 格。wrapU 为 true 时 u 方向首尾相接（筒、旋转体）。
   * 朝向自动判定：法线朝外（背离这块曲面的重心）；传 flip 可以反过来（例如一片朝内的面）。
   * 返回这块曲面的顶点范围 [start, end)。
   */
  surface(nu: number, nv: number, wrapU: boolean, fn: SurfaceFn, opts: { flip?: boolean; auto?: boolean } = {}): [number, number] {
    const start = this.count
    const cols = wrapU ? nu : nu + 1
    const v = this.scratch
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i < cols; i++) {
        v.reset()
        fn(i / nu, j / nv, v, i, j)
        this.push(v)
      }
    }
    const i0 = this.idx.length
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = start + j * cols + i
        const b = start + j * cols + ((i + 1) % cols)
        const c = start + (j + 1) * cols + i
        const d = start + (j + 1) * cols + ((i + 1) % cols)
        this.idx.push(a, c, b, b, c, d)
      }
    }
    const end = this.count
    this.smoothNormals(start, end, i0, this.idx.length)
    let flip = !!opts.flip
    if (opts.auto !== false) {
      // 法线应该背离重心
      let cx = 0
      let cy = 0
      let cz = 0
      for (let k = start; k < end; k++) {
        cx += this.pos[k * 3]
        cy += this.pos[k * 3 + 1]
        cz += this.pos[k * 3 + 2]
      }
      const n = end - start
      cx /= n
      cy /= n
      cz /= n
      let dot = 0
      for (let k = start; k < end; k++) {
        dot +=
          (this.pos[k * 3] - cx) * this.nrm[k * 3] +
          (this.pos[k * 3 + 1] - cy) * this.nrm[k * 3 + 1] +
          (this.pos[k * 3 + 2] - cz) * this.nrm[k * 3 + 2]
      }
      if (dot < 0) flip = !flip
    }
    if (flip) {
      for (let k = i0; k < this.idx.length; k += 3) {
        const t = this.idx[k + 1]
        this.idx[k + 1] = this.idx[k + 2]
        this.idx[k + 2] = t
      }
      for (let k = start * 3; k < end * 3; k++) this.nrm[k] = -this.nrm[k]
    }
    return [start, end]
  }

  /** 按面积加权求平滑法线；位置重合的顶点（极点、接缝）共用一条法线 */
  private smoothNormals(v0: number, v1: number, i0: number, i1: number): void {
    const acc = new Map<string, [number, number, number]>()
    const key = (k: number) =>
      `${Math.round(this.pos[k * 3] * 20000)},${Math.round(this.pos[k * 3 + 1] * 20000)},${Math.round(this.pos[k * 3 + 2] * 20000)}`
    const keys: string[] = []
    for (let k = v0; k < v1; k++) {
      const s = key(k)
      keys.push(s)
      if (!acc.has(s)) acc.set(s, [0, 0, 0])
    }
    const p = this.pos
    for (let t = i0; t < i1; t += 3) {
      const a = this.idx[t]
      const b = this.idx[t + 1]
      const c = this.idx[t + 2]
      const ux = p[b * 3] - p[a * 3]
      const uy = p[b * 3 + 1] - p[a * 3 + 1]
      const uz = p[b * 3 + 2] - p[a * 3 + 2]
      const vx = p[c * 3] - p[a * 3]
      const vy = p[c * 3 + 1] - p[a * 3 + 1]
      const vz = p[c * 3 + 2] - p[a * 3 + 2]
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      for (const k of [a, b, c]) {
        const e = acc.get(keys[k - v0])!
        e[0] += nx
        e[1] += ny
        e[2] += nz
      }
    }
    for (let k = v0; k < v1; k++) {
      const e = acc.get(keys[k - v0])!
      const l = Math.hypot(e[0], e[1], e[2]) || 1
      this.nrm[k * 3] = e[0] / l
      this.nrm[k * 3 + 1] = e[1] / l
      this.nrm[k * 3 + 2] = e[2] / l
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aSkinIdx', new THREE.Float32BufferAttribute(this.skinIdx, 4))
    g.setAttribute('aSkinW', new THREE.Float32BufferAttribute(this.skinW, 4))
    g.setAttribute('aTag', new THREE.Float32BufferAttribute(this.tag, 4))
    g.setAttribute('aAux', new THREE.Float32BufferAttribute(this.aux, 4))
    g.setAttribute('aRad', new THREE.Float32BufferAttribute(this.rad, 3))
    g.setIndex(this.idx)
    return g
  }
}

/** 一圈截面的描述：沿轴的位置 y、两个方向的半径、截面中心的偏移 */
export interface Ring {
  y: number
  rx: number
  rz: number
  cx?: number
  cz?: number
}

/** 在一串截面之间做 Catmull-Rom 插值，t ∈ [0,1] 走完全程 */
export function sampleRings(rings: Ring[], t: number, out: Ring): Ring {
  const n = rings.length - 1
  const f = Math.min(Math.max(t, 0), 1) * n
  const i = Math.min(Math.floor(f), n - 1)
  const k = f - i
  const r0 = rings[Math.max(i - 1, 0)]
  const r1 = rings[i]
  const r2 = rings[i + 1]
  const r3 = rings[Math.min(i + 2, n)]
  const cr = (a: number, b: number, c: number, d: number) => {
    const k2 = k * k
    const k3 = k2 * k
    return 0.5 * (2 * b + (-a + c) * k + (2 * a - 5 * b + 4 * c - d) * k2 + (-a + 3 * b - 3 * c + d) * k3)
  }
  out.y = r1.y + (r2.y - r1.y) * k
  out.rx = Math.max(0, cr(r0.rx, r1.rx, r2.rx, r3.rx))
  out.rz = Math.max(0, cr(r0.rz, r1.rz, r2.rz, r3.rz))
  out.cx = cr(r0.cx ?? 0, r1.cx ?? 0, r2.cx ?? 0, r3.cx ?? 0)
  out.cz = cr(r0.cz ?? 0, r1.cz ?? 0, r2.cz ?? 0, r3.cz ?? 0)
  return out
}

/** 超椭圆截面上的一点（n = 2 是椭圆，越大越方） */
export function superEllipse(theta: number, rx: number, rz: number, n: number, out: { x: number; z: number }): void {
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const e = 2 / n
  out.x = rx * Math.sign(c) * Math.pow(Math.abs(c), e)
  out.z = rz * Math.sign(s) * Math.pow(Math.abs(s), e)
}
