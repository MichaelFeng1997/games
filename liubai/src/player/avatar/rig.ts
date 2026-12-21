// 摆姿势用的小工具：在骨架上按“人话”设关节（前倾多少、手往哪伸、脚踩哪里），以及弹簧。

import * as THREE from 'three'
import { DIM, J } from './consts'
import type { Skeleton } from './skeleton'

const _e = new THREE.Euler()
const _q1 = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _q3 = new THREE.Quaternion()
const _v1 = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _v3 = new THREE.Vector3()
const X = new THREE.Vector3(1, 0, 0)
const Y = new THREE.Vector3(0, 1, 0)
const Z = new THREE.Vector3(0, 0, 1)

/** 数值稳定的二阶弹簧（zeta = 1 临界阻尼，<1 会回弹） */
export class Spring {
  x: number
  v = 0
  constructor(x = 0) {
    this.x = x
  }
  step(target: number, dt: number, omega: number, zeta = 1): number {
    // 目标是怪值就这一帧不动（不能让一个 NaN 永远留在弹簧里）
    if (!(dt > 0) || !Number.isFinite(target)) return this.x
    const f = 1 + 2 * dt * zeta * omega
    const oo = omega * omega
    const hoo = dt * oo
    const hhoo = dt * hoo
    const detInv = 1 / (f + hhoo)
    const x = (f * this.x + dt * this.v + hhoo * target) * detInv
    const v = (this.v + hoo * (target - this.x)) * detInv
    this.x = Number.isFinite(x) ? x : target
    this.v = Number.isFinite(v) ? v : 0
    return this.x
  }
  set(x: number): void {
    this.x = x
    this.v = 0
  }
}

/** 前倾（+）、左转（+）、右倾（+）→ 四元数 */
export function tilt(out: THREE.Quaternion, pitchFwd: number, yawLeft = 0, rollRight = 0): THREE.Quaternion {
  return out.setFromEuler(_e.set(-pitchFwd, yawLeft, -rollRight, 'YXZ'))
}

/** 左 = -1，右 = +1 */
export type Side = -1 | 1

export const ARM = (side: Side) => (side < 0 ? J.ARM_L : J.ARM_R)
export const FORE = (side: Side) => (side < 0 ? J.FORE_L : J.FORE_R)
export const HAND = (side: Side) => (side < 0 ? J.HAND_L : J.HAND_R)
export const THIGH = (side: Side) => (side < 0 ? J.THIGH_L : J.THIGH_R)
export const SHIN = (side: Side) => (side < 0 ? J.SHIN_L : J.SHIN_R)
export const FOOT = (side: Side) => (side < 0 ? J.FOOT_L : J.FOOT_R)

export class Rig {
  constructor(readonly skel: Skeleton) {}

  /** 身体坐标系（整个人的位移与朝向） */
  body(x: number, y: number, z: number, q?: THREE.Quaternion): void {
    const j = this.skel.joints[J.BODY]
    j.position.set(x, y, z)
    if (q) j.quaternion.copy(q)
    else j.quaternion.identity()
  }

  hips(x: number, y: number, z: number, pitch = 0, yaw = 0, roll = 0): void {
    const j = this.skel.joints[J.HIPS]
    j.position.set(x, y, z)
    tilt(j.quaternion, pitch, yaw, roll)
  }

  rot(joint: number, pitch = 0, yaw = 0, roll = 0): void {
    tilt(this.skel.joints[joint].quaternion, pitch, yaw, roll)
  }

  /** 躯干设好之后调用一次，后面的 IK 才能用到正确的肩、胯位置 */
  flush(): void {
    this.skel.updateWorld()
  }

  /**
   * 手臂的正向摆法：swing 前摆（+）后摆（-），abduct 向外张开，elbow 屈肘，twist 上臂绕自身轴内旋（+）。
   * 都是相对胸腔的角度。
   */
  armFK(side: Side, swing: number, abduct: number, elbow: number, twist = 0): void {
    const up = this.skel.joints[ARM(side)]
    const fo = this.skel.joints[FORE(side)]
    _q1.setFromAxisAngle(X, swing)
    _q2.setFromAxisAngle(Z, side * abduct)
    _q3.setFromAxisAngle(Y, -side * twist)
    up.quaternion.copy(_q1).multiply(_q2).multiply(_q3)
    fo.quaternion.setFromAxisAngle(X, elbow)
    this.skel.joints[HAND(side)].quaternion.identity()
  }

  /** 把手（掌心）放到模型空间的 target。pole 是手肘想指的方向。返回够到的比例。 */
  armIK(side: Side, target: THREE.Vector3, pole: THREE.Vector3): number {
    const r = this.skel.solveLimb(ARM(side), FORE(side), DIM.upperArm, DIM.foreArm + DIM.palm, target, pole, true)
    this.skel.joints[HAND(side)].quaternion.identity()
    return r
  }

  /** 当前手（掌心）的模型空间位置 */
  handPos(side: Side, out: THREE.Vector3): THREE.Vector3 {
    return this.skel.point(HAND(side), 0, -DIM.palm, 0, out)
  }

  /**
   * 把脚踩到模型空间的 contact（脚踝正下方的鞋底点）。
   * pitch：脚尖上翘为正（以脚跟为轴），下压为负（以前掌为轴，脚跟离地）；yaw：脚尖朝左为正；roll：向右倾为正。
   * base 给出“地面”的朝向（斜坡、岩壁），不给就是水平。
   */
  legIK(side: Side, contact: THREE.Vector3, pole: THREE.Vector3, pitch = 0, yaw = 0, roll = 0, base?: THREE.Quaternion): number {
    const sk = this.skel
    // 脚的朝向
    const fq = _q1.setFromEuler(_e.set(pitch, yaw, -roll, 'YXZ'))
    if (base) fq.premultiply(base)
    // 脚踝相对落点的位置：脚尖下压时绕前掌转，上翘时绕脚跟转
    const up = _v1.set(0, 1, 0)
    if (base) up.applyQuaternion(base)
    const pivotZ = pitch < 0 ? -0.085 : 0.045
    const pivot = _v2.set(0, 0, pivotZ)
    if (base) pivot.applyQuaternion(base)
    const arm = _v3.set(0, DIM.ankleY, -pivotZ).applyQuaternion(fq)
    const ankle = pivot.add(contact).add(arm)
    void up
    const r = sk.solveLimb(THIGH(side), SHIN(side), DIM.thigh, DIM.shin, ankle, pole)
    sk.joints[SHIN(side)].updateWorldMatrix(false, false)
    _q2.copy(fq)
    sk.setWorldQuat(FOOT(side), _q2)
    return r
  }

  /** 让某关节在模型空间取给定朝向 */
  worldRot(joint: number, q: THREE.Quaternion): void {
    this.skel.joints[joint].parent!.updateWorldMatrix(true, false)
    this.skel.setWorldQuat(joint, q)
  }
}
