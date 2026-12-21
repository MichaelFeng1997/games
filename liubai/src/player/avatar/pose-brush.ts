// 提笔：走到笔山前，单膝跪下拿起那支笔，起身看一眼，插进右后腰的腰带里（葫芦旁边）。
// 叠加在基本姿势之上（anim.ts 的叠加槽）；整个人重摆（像研色时跪下那样先 rest()）。
// 笔本身不归这里画：game/strokes.ts 按这里给的进度（g2h、h2s）把笔从笔山挪到手里、再挪到腰上。

import * as THREE from 'three'
import { lerp, smoothstep } from '../../core/math'
import type { OverlayFn } from './anim'
import { torsoPoint } from './body'
import { DIM, J } from './consts'
import { Spring, type Side } from './rig'

/** 腰带上插笔的地方，在胯关节（J.HIPS）的本地坐标里：右后腰，笔尖朝上、略朝外 */
export const SASH_BRUSH = (() => {
  const p = torsoPoint(0.8, Math.PI * 0.36, new THREE.Vector3(), 0.03)
  const dir = new THREE.Vector3(0.28, 1, 0.3).normalize()
  // 笔的原点在笔管中段；笔管的下半截插在腰带里
  const pos = p.addScaledVector(dir, 0.05).sub(new THREE.Vector3(0, DIM.hipsY, 0))
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir)
  return { pos, quat }
})()

/** 提笔的进度：由 strokes.ts 开始，叠加姿势按游戏时间推进 */
export class BrushPose {
  active = false
  t = 0
  /** 走过去用多久、走多远 */
  walk = 0.5
  dist = 0
  /** 笔：从笔山到手里（0..1），从手里到腰上（0..1）。没在提笔时都是 1（笔在腰上） */
  g2h = 1
  h2s = 1

  start(walk: number, dist: number): void {
    this.active = true
    this.t = 0
    this.walk = walk
    this.dist = dist
    this.g2h = 0
    this.h2s = 0
  }

  stop(): void {
    this.active = false
    this.g2h = 1
    this.h2s = 1
  }

  /** 笔在手里的程度（strokes.ts 摆笔用） */
  get hand(): number {
    return this.active ? this.g2h * (1 - this.h2s) : 0
  }

  get fromGround(): number {
    return this.active && this.g2h < 1 ? 1 : 0
  }
}

const _t = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _sash = new THREE.Vector3()

/** 各段的时刻（相对走完的那一刻） */
const KNEEL = 0.5
const GRAB = 0.62
const RISE = 1.1
const TUCK = 1.55
const END = 1.75

export function brushOverlay(p: BrushPose): OverlayFn {
  const w = new Spring(0)
  return (ctx) => {
    if (p.active) p.t += ctx.dt
    const target = p.active && p.t < p.walk + END ? 1 : 0
    w.step(target, ctx.dt, 9)
    if (p.active && p.t >= p.walk + END + 0.6) p.stop()
    if (w.x < 0.003) return 0
    const rig = ctx.rig
    const t = p.t
    const W = p.walk
    const a = t - W
    // 笔：拿起来、插进去
    p.g2h = smoothstep(GRAB - 0.04, GRAB + 0.06, a)
    p.h2s = smoothstep(TUCK - 0.12, TUCK + 0.02, a)

    ctx.rest()
    // —— 走过去：几步，身体略往前倾 ——
    const walking = a < 0 ? 1 : 0
    const steps = Math.max(1, Math.round(p.dist / 0.5))
    const ph = W > 0 ? Math.min(1, t / W) * steps : steps
    const k = Math.min(steps - 1, Math.floor(ph))
    const f = ph - k
    // 身体走过的距离（模型空间往前 = -Z）；两只脚各自的落点
    const bodyD = p.dist * smoothstep(0, 1, Math.min(1, t / Math.max(W, 1e-3)))
    const stride = p.dist / steps
    // 第 k 步迈的是哪只脚（右脚先迈）
    const swingSide: Side = k % 2 === 0 ? 1 : -1
    const footD = (side: Side): number => {
      // 这只脚迈过几步
      let n = 0
      for (let i = 0; i < k; i++) if ((i % 2 === 0 ? 1 : -1) === side) n++
      let d = n * stride * (steps === 1 ? 1 : 2) * 0.5 * (steps > 1 ? 1 : 1)
      if (side === swingSide && walking) d += stride * smoothstep(0, 1, f) * (steps > 1 ? 1 : 1)
      return Math.min(p.dist, d)
    }

    // —— 跪下、拿笔、起身、插笔 ——
    const down = smoothstep(0.0, KNEEL, a) * (1 - smoothstep(GRAB + 0.1, RISE, a))
    const look = smoothstep(GRAB + 0.1, RISE, a) * (1 - smoothstep(RISE + 0.1, TUCK, a))
    const tuck = smoothstep(RISE, TUCK - 0.05, a) * (1 - smoothstep(TUCK + 0.05, END, a))
    const bob = walking * Math.sin(f * Math.PI) * 0.018
    const lean = 0.06 * walking + 0.42 * down + 0.05 * look - 0.04 * tuck
    rig.body(0, 0, 0)
    rig.hips(0.01 * down, lerp(DIM.hipsY, 0.38, down) + bob, 0.03 * down, lean * 0.5, -0.25 * tuck, 0)
    rig.rot(J.SPINE, lean * 0.35, -0.15 * tuck)
    rig.rot(J.CHEST, lean * 0.3 - 0.05 * look, -0.1 * tuck)
    rig.rot(J.NECK, 0.16 * down + 0.12 * look - 0.05 * tuck)
    rig.rot(J.HEAD, 0.14 * down + 0.16 * look)
    rig.flush()

    // 腿：走的时候按步子；跪下时右膝着地、左脚踏在前面（与研色时一样）
    for (const side of [-1, 1] as Side[]) {
      const lift = walking && side === swingSide ? Math.sin(f * Math.PI) * 0.07 : 0
      const z = -(footD(side) - bodyD)
      _t.set(side * 0.095, lift, z)
      if (down > 0) {
        if (side > 0) _t.set(0.095, 0, lerp(z, 0.2, down))
        else _t.set(-0.12, 0, lerp(z, -0.2, down))
      }
      _pole.set(side * 0.15, side > 0 ? -0.35 * down : 0.3 * down, -1)
      rig.legIK(side, _t, _pole, side > 0 ? -0.9 * down : 0, side > 0 ? -0.1 : 0.2 * down)
    }

    // 右手：伸到笔山上 → 拿到胸前看一眼 → 插到右后腰
    torsoPoint(0.8, Math.PI * 0.36, _sash, 0.06)
    const reach = smoothstep(0.1, KNEEL, a) * (1 - smoothstep(GRAB + 0.08, RISE, a))
    _t.set(0.24, 0.62, 0.02)
    _t.lerp(_pole.set(0.04, 0.1, -0.42), reach)
    _t.lerp(_pole.set(0.1, 0.98, -0.26), look)
    _t.lerp(_pole.set(_sash.x + 0.03, _sash.y + 0.06, _sash.z + 0.02), tuck)
    if (walking) _t.set(0.22, 0.6 + Math.sin(f * Math.PI) * 0.02, -0.03 - 0.05 * Math.sin((ph % 2) * Math.PI) * (swingSide > 0 ? -1 : 1))
    _pole.set(1, -0.2 + tuck * 0.6, 0.4 + tuck * 0.6)
    rig.armIK(1, _t, _pole)
    // 左手：跪下时撑在膝上，其余时候垂着
    _t.set(-0.2, lerp(0.62, 0.34, down), lerp(0.0, -0.2, down))
    if (walking) _t.z += 0.05 * Math.sin((ph % 2) * Math.PI) * (swingSide > 0 ? -1 : 1)
    _pole.set(-1, -0.1, 0.4)
    rig.armIK(-1, _t, _pole)
    return w.x
  }
}
