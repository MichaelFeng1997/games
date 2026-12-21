// 骨架：一棵 Object3D 关节树（不挂进场景，只用来算矩阵）、两段骨的 IK、姿势的存取与混合。
//
// 约定：四肢的骨头沿各自本地 -Y 方向伸出（下垂的手臂、站直的腿都是单位旋转附近），
// 本地 -Z 是“正面”（膝盖、手肘弯曲时所指的反方向见 solveLimb）。

import * as THREE from 'three'
import { DIM, J } from './consts'

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _x = new THREE.Vector3()
const _y = new THREE.Vector3()
const _z = new THREE.Vector3()
const _dir = new THREE.Vector3()
const _perp = new THREE.Vector3()
const _mid = new THREE.Vector3()
const _front = new THREE.Vector3()

/** 一个完整的姿势：每个关节的本地旋转，加上身体坐标系和胯部的位置 */
export class Pose {
  q: THREE.Quaternion[] = []
  bodyPos = new THREE.Vector3()
  hipsPos = new THREE.Vector3(0, DIM.hipsY, 0)

  constructor() {
    for (let i = 0; i < J.COUNT; i++) this.q.push(new THREE.Quaternion())
  }

  copy(o: Pose): this {
    for (let i = 0; i < J.COUNT; i++) this.q[i].copy(o.q[i])
    this.bodyPos.copy(o.bodyPos)
    this.hipsPos.copy(o.hipsPos)
    return this
  }
}

/** 把若干姿势按权重混合进 out（权重和不必为 1，会归一化） */
export function blendPoses(out: Pose, poses: Pose[], weights: number[]): void {
  let total = 0
  let first = -1
  for (let k = 0; k < poses.length; k++) {
    if (weights[k] > 1e-4) {
      total += weights[k]
      if (first < 0) first = k
    }
  }
  if (first < 0) return
  if (total <= 0) total = 1
  for (let i = 0; i < J.COUNT; i++) {
    let x = 0
    let y = 0
    let z = 0
    let w = 0
    const ref = poses[first].q[i]
    for (let k = 0; k < poses.length; k++) {
      const wk = weights[k]
      if (wk <= 1e-4) continue
      const q = poses[k].q[i]
      // 取同一半球，避免绕远路
      const s = q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w < 0 ? -wk : wk
      x += q.x * s
      y += q.y * s
      z += q.z * s
      w += q.w * s
    }
    const l = Math.hypot(x, y, z, w)
    if (l > 1e-8) out.q[i].set(x / l, y / l, z / l, w / l)
    else out.q[i].copy(ref)
  }
  out.bodyPos.set(0, 0, 0)
  out.hipsPos.set(0, 0, 0)
  for (let k = 0; k < poses.length; k++) {
    const wk = weights[k]
    if (wk <= 1e-4) continue
    out.bodyPos.addScaledVector(poses[k].bodyPos, wk / total)
    out.hipsPos.addScaledVector(poses[k].hipsPos, wk / total)
  }
}

export class Skeleton {
  readonly joints: THREE.Object3D[] = []
  /** 绑定姿势的逆矩阵 */
  readonly bindInv: THREE.Matrix4[] = []
  /** 传给着色器的骨骼矩阵（当前世界矩阵 × 绑定逆矩阵），模型空间 */
  readonly boneData = new Float32Array(J.COUNT * 16)
  /** 各关节在绑定姿势下的本地位置 */
  private restPos: THREE.Vector3[] = []
  private restQuat: THREE.Quaternion[] = []

  constructor() {
    const mk = (i: number, parent: number, x: number, y: number, z: number, rz = 0) => {
      const o = new THREE.Object3D()
      o.position.set(x, y, z)
      if (rz) o.quaternion.setFromAxisAngle(_a.set(0, 0, 1), rz)
      this.joints[i] = o
      if (parent >= 0) this.joints[parent].add(o)
      this.restPos[i] = o.position.clone()
      this.restQuat[i] = o.quaternion.clone()
    }
    const D = DIM
    mk(J.BODY, -1, 0, 0, 0)
    mk(J.HIPS, J.BODY, 0, D.hipsY, 0)
    mk(J.SPINE, J.HIPS, 0, D.spineY - D.hipsY, 0)
    mk(J.CHEST, J.SPINE, 0, D.chestY - D.spineY, 0)
    mk(J.NECK, J.CHEST, 0, D.neckY - D.chestY, 0)
    mk(J.HEAD, J.NECK, 0, D.headPivotY - D.neckY, 0)
    mk(J.HAT, J.HEAD, 0, D.hatPivotY - D.headPivotY, 0)
    mk(J.ARM_L, J.CHEST, -D.shoulderX, D.shoulderY - D.chestY, 0, -D.armRest)
    mk(J.FORE_L, J.ARM_L, 0, -D.upperArm, 0)
    mk(J.HAND_L, J.FORE_L, 0, -D.foreArm, 0)
    mk(J.ARM_R, J.CHEST, D.shoulderX, D.shoulderY - D.chestY, 0, D.armRest)
    mk(J.FORE_R, J.ARM_R, 0, -D.upperArm, 0)
    mk(J.HAND_R, J.FORE_R, 0, -D.foreArm, 0)
    mk(J.THIGH_L, J.HIPS, -D.hipX, D.hipJointY - D.hipsY, 0)
    mk(J.SHIN_L, J.THIGH_L, 0, -D.thigh, 0)
    mk(J.FOOT_L, J.SHIN_L, 0, -D.shin, 0)
    mk(J.THIGH_R, J.HIPS, D.hipX, D.hipJointY - D.hipsY, 0)
    mk(J.SHIN_R, J.THIGH_R, 0, -D.thigh, 0)
    mk(J.FOOT_R, J.SHIN_R, 0, -D.shin, 0)
    mk(J.GOURD, J.HIPS, 0.155, 0.125, 0.045)
    // IDENT 不在树里
    this.joints[J.IDENT] = new THREE.Object3D()
    this.restPos[J.IDENT] = new THREE.Vector3()
    this.restQuat[J.IDENT] = new THREE.Quaternion()

    this.joints[J.BODY].updateMatrixWorld(true)
    for (let i = 0; i < J.COUNT; i++) {
      this.bindInv[i] = this.joints[i].matrixWorld.clone().invert()
    }
    this.updateBones()
  }

  /** 绑定姿势下某关节的模型空间矩阵（造型时用来把骨骼本地坐标搬到模型空间） */
  bindMatrix(i: number): THREE.Matrix4 {
    return this.bindInv[i].clone().invert()
  }

  /** 回到绑定姿势 */
  toRest(): void {
    for (let i = 0; i < J.COUNT; i++) {
      this.joints[i].position.copy(this.restPos[i])
      this.joints[i].quaternion.copy(this.restQuat[i])
    }
  }

  restQ(i: number): THREE.Quaternion {
    return this.restQuat[i]
  }

  /** 把姿势写到关节上 */
  apply(p: Pose): void {
    for (let i = 0; i < J.IDENT; i++) this.joints[i].quaternion.copy(p.q[i])
    this.joints[J.BODY].position.copy(p.bodyPos)
    this.joints[J.HIPS].position.copy(p.hipsPos)
  }

  /** 从关节上读出姿势 */
  capture(p: Pose): void {
    for (let i = 0; i < J.IDENT; i++) p.q[i].copy(this.joints[i].quaternion)
    p.bodyPos.copy(this.joints[J.BODY].position)
    p.hipsPos.copy(this.joints[J.HIPS].position)
  }

  /** 重新计算整棵树的世界矩阵（模型空间） */
  updateWorld(): void {
    this.joints[J.BODY].updateMatrixWorld(true)
  }

  /** 世界矩阵 → 着色器用的骨骼矩阵 */
  updateBones(): void {
    this.updateWorld()
    for (let i = 0; i < J.COUNT; i++) {
      _m.multiplyMatrices(this.joints[i].matrixWorld, this.bindInv[i])
      _m.toArray(this.boneData, i * 16)
    }
  }

  /** 关节的模型空间位置 */
  pos(i: number, out: THREE.Vector3): THREE.Vector3 {
    return out.setFromMatrixPosition(this.joints[i].matrixWorld)
  }

  /** 关节本地坐标里的一点 → 模型空间 */
  point(i: number, x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(x, y, z).applyMatrix4(this.joints[i].matrixWorld)
  }

  /** 关节的模型空间朝向 */
  worldQuat(i: number, out: THREE.Quaternion): THREE.Quaternion {
    return out.setFromRotationMatrix(this.joints[i].matrixWorld)
  }

  /**
   * 两段骨的 IK：把 upper→lower→end 这条肢体的末端放到 target（模型空间）。
   * pole 是中间关节（膝、肘）想要指向的方向（模型空间，不必归一）。
   * 调用前 upper 的父关节世界矩阵必须是新的；调用后 upper、lower 的世界矩阵也已更新。
   * 返回实际够到的比例（1 = 够到了，<1 = 目标太远被拉直）。
   * back = true 时骨头的本地 +Z 朝向 pole（手臂用：手肘朝后弯，与正向摆臂时的朝向一致，袖子、拇指才不会翻面）。
   */
  solveLimb(upper: number, lower: number, l1: number, l2: number, target: THREE.Vector3, pole: THREE.Vector3, back = false): number {
    const ju = this.joints[upper]
    const jl = this.joints[lower]
    const parent = ju.parent!
    ju.updateWorldMatrix(false, false)
    const A = _a.setFromMatrixPosition(ju.matrixWorld)
    _dir.subVectors(target, A)
    let dist = _dir.length()
    if (!(dist > 1e-5)) {
      _dir.set(0, -1, 0)
      dist = 1e-5
    } else _dir.multiplyScalar(1 / dist)
    const maxLen = (l1 + l2) * 0.999
    const minLen = Math.abs(l1 - l2) + 0.02
    const reach = dist > maxLen ? maxLen / dist : 1
    const d = Math.min(Math.max(dist, minLen), maxLen)
    const cosA = Math.min(1, Math.max(-1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)))
    const sinA = Math.sqrt(1 - cosA * cosA)
    // pole 去掉沿肢体方向的分量
    _perp.copy(pole).addScaledVector(_dir, -pole.dot(_dir))
    if (_perp.lengthSq() < 1e-8) {
      _perp.set(0, 0, -1).addScaledVector(_dir, _dir.z)
      if (_perp.lengthSq() < 1e-8) _perp.set(1, 0, 0)
    }
    _perp.normalize()
    _mid.copy(A).addScaledVector(_dir, l1 * cosA).addScaledVector(_perp, l1 * sinA)
    const T = _b.copy(A).addScaledVector(_dir, d)

    // 上段：-Y 指向中间关节，正面（-Z）朝 pole（back 时背面朝 pole）
    parent.matrixWorld.decompose(_c, _q, _z)
    _q.invert()
    _front.copy(_perp)
    if (back) _front.multiplyScalar(-1)
    setBasis(_q2, _y.subVectors(A, _mid), _front)
    ju.quaternion.multiplyQuaternions(_q, _q2)
    // 下段
    const upperWorldInv = _q.copy(_q2).invert()
    setBasis(_q2, _y.subVectors(_mid, T), _front)
    jl.quaternion.multiplyQuaternions(upperWorldInv, _q2)
    ju.updateWorldMatrix(false, true)
    return reach
  }

  /** 让某关节在模型空间里取给定朝向（父关节的世界矩阵必须是新的） */
  setWorldQuat(i: number, world: THREE.Quaternion): void {
    const j = this.joints[i]
    j.parent!.matrixWorld.decompose(_c, _q, _z)
    j.quaternion.copy(_q.invert()).multiply(world)
  }
}

/** 由“+Y 方向”和“正面方向（-Z）”求朝向。front 不必与 up 垂直。 */
export function setBasis(out: THREE.Quaternion, up: THREE.Vector3, front: THREE.Vector3): THREE.Quaternion {
  _y.copy(up).normalize()
  // x = front × y 的反向： z = -front（正交化后），x = y × z
  _z.copy(front).multiplyScalar(-1)
  _z.addScaledVector(_y, -_z.dot(_y))
  if (_z.lengthSq() < 1e-10) {
    _z.set(0, 0, 1).addScaledVector(_y, -_y.z)
    if (_z.lengthSq() < 1e-10) _z.set(1, 0, 0)
  }
  _z.normalize()
  _x.crossVectors(_y, _z)
  _m.makeBasis(_x, _y, _z)
  return out.setFromRotationMatrix(_m)
}
