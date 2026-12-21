// 船上的姿势：站在船尾撑篙，或者把伞举过头顶当帆。
//
// 由 game/boat.ts 登记成叠加姿势（g.player.overlay('boat', …)），它每帧把节拍写进 BoatPoseIn。
// 篙跟着手走：这里只摆人（两手按节拍走一条路线），篙在船那边按两只手此刻的世界位置放——所以篙永远在手里。
//   一下篙（约 1.3 秒）：入水（手在高处，篙尖插在船右前方）→ 撑（身子前倾，两手顺着篙往下、往后推）
//   → 起篙（篙从手里往上滑出水，手收回胸前）→ 再入水。
// 坐标：模型空间，脚底为原点，面朝 -Z，+X 是右手。篙在右边：左手在上，右手在下。

import * as THREE from 'three'
import { clamp, lerp, smoothstep } from '../../core/math'
import type { OverlayCtx, OverlayFn } from './anim'
import { J } from './consts'
import { Spring, type Side } from './rig'

export interface BoatPoseIn {
  /** 人在船上（叠加的目标权重 1） */
  on: boolean
  /** 撑篙的节拍 0..1；0 = 篙入水 */
  u: number
  /** 正在撑（0 = 拄着篙歇着） */
  stroking: boolean
  /** 用力撑（Shift） */
  hard: boolean
  /** 倒撑、刹住（S） */
  brake: boolean
  /** 伞帆：举伞（手交给伞去握）；lean -1..1 往左右压 */
  sail: boolean
  lean: number
  /** 船此刻的横摇（弧度，右舷往下为正）：人往反方向找平衡 */
  roll: number
}

export interface BoatPoseOut {
  /** 叠加此刻的权重 */
  weight: number
  /** 下面那只手（右手）往下到篙尖的长度（米）：起篙时篙从手里往上滑，这个数变小 */
  below: number
}

interface Key {
  hu: THREE.Vector3
  hl: THREE.Vector3
  lean: number
  drop: number
  below: number
  twist: number
}

const key = (hu: [number, number, number], hl: [number, number, number], lean: number, drop: number, below: number, twist: number): Key => ({
  hu: new THREE.Vector3(...hu),
  hl: new THREE.Vector3(...hl),
  lean,
  drop,
  below,
  twist,
})

// 一下篙的几个关键姿势（u 的位置在 STROKE_AT 里）
const K_PLANT = key([0.02, 1.36, -0.2], [0.2, 1.02, -0.28], 0.05, 0.0, 2.6, -0.32)
const K_PUSH = key([0.12, 1.02, 0.02], [0.25, 0.8, 0.12], 0.42, 0.08, 2.6, -0.42)
const K_LIFT = key([0.0, 1.46, -0.06], [0.17, 1.18, -0.03], 0.12, 0.03, 1.35, -0.26)
const STROKE_KEYS = [K_PLANT, K_PUSH, K_LIFT, K_PLANT]
const STROKE_AT = [0, 0.55, 0.8, 1]
// 拄着篙歇着；倒撑（篙插在前面，人往后坐）
const K_REST = key([0.04, 1.3, -0.17], [0.2, 1.0, -0.21], 0.02, 0.0, 2.2, -0.3)
const K_BRAKE = key([0.06, 1.24, -0.31], [0.22, 0.98, -0.39], -0.14, 0.05, 2.6, -0.3)

const _hu = new THREE.Vector3()
const _hl = new THREE.Vector3()
const _t = new THREE.Vector3()
const _pole = new THREE.Vector3()

/** 两个关键姿势之间平顺地过渡 */
function mixKey(out: Key, a: Key, b: Key, k: number): void {
  out.hu.lerpVectors(a.hu, b.hu, k)
  out.hl.lerpVectors(a.hl, b.hl, k)
  out.lean = lerp(a.lean, b.lean, k)
  out.drop = lerp(a.drop, b.drop, k)
  out.below = lerp(a.below, b.below, k)
  out.twist = lerp(a.twist, b.twist, k)
}

function strokeKey(out: Key, u: number): void {
  const x = ((u % 1) + 1) % 1
  for (let i = 0; i < STROKE_AT.length - 1; i++) {
    if (x <= STROKE_AT[i + 1]) {
      const k = (x - STROKE_AT[i]) / (STROKE_AT[i + 1] - STROKE_AT[i])
      mixKey(out, STROKE_KEYS[i], STROKE_KEYS[i + 1], k * k * (3 - 2 * k))
      return
    }
  }
  mixKey(out, K_PLANT, K_PLANT, 0)
}

/** 船上的叠加姿势。返回登记用的函数与它每帧写出的量。 */
export function boatPose(inp: BoatPoseIn): { fn: OverlayFn; out: BoatPoseOut } {
  const out: BoatPoseOut = { weight: 0, below: K_REST.below }
  const w = new Spring(0)
  // 撑与歇、倒撑、举伞之间的过渡
  const strokeW = new Spring(0)
  const brakeW = new Spring(0)
  const sailW = new Spring(0)
  const leanS = new Spring(0)
  const rollS = new Spring(0)
  const cur = key([0, 0, 0], [0, 0, 0], 0, 0, 0, 0)
  const tmp = key([0, 0, 0], [0, 0, 0], 0, 0, 0, 0)

  const fn: OverlayFn = (ctx: OverlayCtx) => {
    const dt = ctx.dt
    const wt = w.step(inp.on ? 1 : 0, dt, inp.on ? 9 : 12)
    out.weight = wt
    if (wt < 0.002 && !inp.on) {
      w.set(0)
      return 0
    }
    const st = strokeW.step(inp.stroking ? 1 : 0, dt, 7)
    const br = brakeW.step(inp.brake ? 1 : 0, dt, 6)
    const sl = sailW.step(inp.sail ? 1 : 0, dt, 5)
    const lean = leanS.step(clamp(inp.lean, -1, 1), dt, 4, 0.8)
    const roll = rollS.step(clamp(inp.roll, -0.3, 0.3), dt, 8)

    // —— 手走哪条路：歇着 → 撑 → 倒撑 ——
    strokeKey(tmp, inp.u)
    mixKey(cur, K_REST, tmp, st)
    mixKey(cur, cur, K_BRAKE, br * (1 - st))
    const hard = inp.hard ? 1 : 0
    // 用力时推得更深、身子压得更低
    const push = st * smoothstep(0.1, 0.5, inp.u) * (1 - smoothstep(0.55, 0.8, inp.u))
    const lean0 = cur.lean + push * hard * 0.12
    const drop = cur.drop + push * hard * 0.05

    // —— 身体 ——
    ctx.rest()
    const rig = ctx.rig
    // 举伞时站直、两脚叉开；往哪边压伞就往哪边倾
    const sway = lean * 0.32 * sl
    const bodyLean = lerp(lean0, 0.02, sl)
    const hipsY = 0.65 - lerp(drop + 0.03, 0.05, sl)
    rig.body(0, 0, 0)
    rig.hips(sway * 0.2, hipsY, 0.02 + bodyLean * 0.06, bodyLean * 0.35, lerp(cur.twist * 0.25, 0, sl), -sway - roll * 0.6)
    rig.rot(J.SPINE, bodyLean * 0.3, lerp(cur.twist * 0.35, 0, sl), -sway * 0.4)
    rig.rot(J.CHEST, bodyLean * 0.32 - sl * 0.06, lerp(cur.twist * 0.4, 0, sl), -sway * 0.3)
    // 眼睛看着船头前面：身子朝右拧了多少，头往回转多少
    rig.rot(J.NECK, -bodyLean * 0.35 - sl * 0.12, lerp(-cur.twist * 0.55, 0, sl), sway * 0.3 + roll * 0.3)
    rig.rot(J.HEAD, -bodyLean * 0.3 - sl * 0.1, lerp(-cur.twist * 0.4, 0, sl), sway * 0.2)
    rig.flush()

    // —— 脚：踏在船板上，左脚在前、右脚在后（撑篙的步子），举伞时两脚分开站稳 ——
    const spread = lerp(0.13, 0.2, sl)
    _t.set(-spread, 0, lerp(-0.24, -0.08, sl))
    _pole.set(-0.2, 0.2, -1)
    rig.legIK(-1, _t, _pole, 0, 0.12)
    _t.set(spread + 0.02, 0, lerp(0.2, 0.08, sl))
    _pole.set(0.2, 0.2, -1)
    rig.legIK(1, _t, _pole, -0.1 * (1 - sl), -0.28 * (1 - sl))

    // —— 手：撑篙时握在篙上（举伞时交给伞去握，这里只把手抬起来） ——
    _hu.copy(cur.hu)
    _hl.copy(cur.hl)
    if (sl > 0.001) {
      _hu.lerp(_t.set(-0.05, 1.32, -0.3), sl)
      _hl.lerp(_t.set(0.05, 1.3, -0.3), sl)
    }
    for (const side of [-1, 1] as Side[]) {
      const target = side < 0 ? _hu : _hl
      _pole.set(side * 1, -0.7, 0.35)
      rig.armIK(side, target, _pole)
    }
    // 手腕：握篙时拳心朝里（不细调，篙在拳中穿过）
    out.below = lerp(cur.below, K_REST.below, sl)
    return wt
  }
  return { fn, out }
}
