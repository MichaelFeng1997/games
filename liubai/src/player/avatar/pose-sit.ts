// 坐：石头上盘腿，凳子上垂足，台阶边上把脚搭在下一级。经 g.player.overlay('sit', …) 叠在基本姿势上。
//
// 模型空间的原点放在“屁股底下那一点”（坐面上），所以骑乘（carry）的位置就是坐面上的那一点；
// drop 是脚该落到坐面以下多深（凳子 0.49 米、台阶一级 0.22 米、盘腿 0）。
// 坐定以后人不是死的：呼吸时胸口起伏，隔一会儿慢慢转头望一望，垂着的脚轻轻晃。

import * as THREE from 'three'
import { clamp, lerp, smoothstep } from '../../core/math'
import type { OverlayFn } from './anim'
import { DIM, J } from './consts'
import { SHIN, Spring, THIGH, type Side } from './rig'

export type SitKind = 'cross' | 'bench' | 'ledge'

/** 坐处告诉姿势的：坐不坐、怎么坐 */
export interface SitState {
  on: boolean
  kind: SitKind
  /** 脚落到坐面以下多深（米） */
  drop: number
}

const _t = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _k = new THREE.Vector3()

/** 坐下的叠加姿势。st 由坐处每帧改着，这里只读 */
export function sitPose(st: SitState): OverlayFn {
  const w = new Spring(0)
  const look = new Spring(0)
  const lookP = new Spring(0)
  let t = 0
  let lookTimer = 6
  let lookTarget = 0
  let seed = 0.37
  const rnd = () => {
    seed = (seed * 9301 + 0.49297) % 1
    return seed
  }

  return (ctx) => {
    // 坐下时慢一点（人是一点点坐下去的），起身快一点
    w.step(st.on ? 1 : 0, ctx.dt, st.on ? 5.2 : 7.5)
    if (w.x < 0.003 && !st.on) {
      w.set(0)
      t = 0
      return 0
    }
    t += ctx.dt
    const rig = ctx.rig
    const sk = ctx.skel
    ctx.rest()

    // 隔一会儿慢慢转头看看（坐定以后才看），大多数时候望着前面
    lookTimer -= ctx.dt
    if (lookTimer <= 0) {
      lookTarget = lookTarget !== 0 ? 0 : (rnd() < 0.5 ? -1 : 1) * (0.25 + 0.3 * rnd())
      lookTimer = lookTarget !== 0 ? 2.6 + rnd() * 1.5 : 7 + rnd() * 6
    }
    look.step(st.on && t > 3 ? lookTarget : 0, ctx.dt, 1.6)
    lookP.step(st.on && t > 3 ? -0.06 - 0.04 * Math.abs(lookTarget) : 0, ctx.dt, 1.4)

    const breath = Math.sin(t * 1.7)
    const cross = st.kind === 'cross'
    // 胯：盘腿时离坐面高一点（腿垫在下面），垂足时贴着坐面
    const hipY = cross ? 0.13 : 0.085
    const lean = cross ? 0.07 : 0.04
    rig.body(0, 0, 0)
    rig.hips(0, hipY + breath * 0.002, cross ? 0.03 : 0.02, lean, 0, 0)
    rig.rot(J.SPINE, (cross ? 0.05 : 0.02) + breath * 0.006, look.x * 0.15)
    rig.rot(J.CHEST, -0.03 - breath * 0.012, look.x * 0.2)
    // 抬眼望远：头微微仰，笠檐也跟着掀一点
    rig.rot(J.NECK, -0.04 + lookP.x * 0.5, look.x * 0.3)
    rig.rot(J.HEAD, -0.07 + lookP.x * 0.6, look.x * 0.35)
    rig.rot(J.HAT, -0.04)
    rig.flush()

    for (const side of [-1, 1] as Side[]) {
      if (cross) {
        // 盘腿：膝盖往两边、往前摊开，脚收在对侧的膝下，脚掌侧着贴地
        _t.set(-side * 0.075, -0.035, -0.2 + (side > 0 ? -0.025 : 0.02))
        _pole.set(side * 1, 0.25, -0.55)
        rig.legIK(side, _t, _pole, -0.25, side * 0.9, side * 1.05)
      } else {
        // 垂足：大腿往前平伸，小腿垂下去；够得着就踩住，够不着就悬着轻轻晃
        const swing = st.kind === 'bench' ? Math.sin(t * 1.3 + side * 1.9) * 0.025 * smoothstep(2, 4, t) : 0
        const floor = -st.drop
        const reachY = -0.36
        const y = Math.max(floor, reachY)
        const hang = floor < reachY - 0.005
        _t.set(side * 0.105, y + (hang ? 0.02 : 0), -0.3 + swing)
        _pole.set(side * 0.12, 0.2, -1)
        rig.legIK(side, _t, _pole, hang ? -0.35 : 0, -side * 0.12, 0)
      }
    }

    // 手：盘腿时搭在膝上，垂足时放在大腿上靠近膝盖处
    for (const side of [-1, 1] as Side[]) {
      if (cross) {
        sk.point(SHIN(side), 0, 0.02, 0, _k)
        _t.set(lerp(_k.x, side * 0.16, 0.35), _k.y + 0.075, _k.z + 0.03)
      } else {
        sk.point(THIGH(side), 0, -DIM.thigh * 0.72, 0, _k)
        _t.set(_k.x + side * 0.015, _k.y + 0.075, _k.z)
      }
      _pole.set(side * 1, 0.25, 0.55)
      rig.armIK(side, _t, _pole)
    }
    return clamp(w.x, 0, 1)
  }
}
