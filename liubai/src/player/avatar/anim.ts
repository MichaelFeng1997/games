// 旅人的动画：全部由 PlayerState 逐帧算出来，没有一帧是预先录好的。
//
// 结构：每种移动状态有一个“摆姿势”的函数，把整副骨架摆成该状态此刻的样子；
// 各状态的权重用弹簧平滑过渡，最后把这些姿势按权重混合。四肢一律用 IK：
// 脚踩在地上（按步态相位往后退，所以不打滑）、手抓在岩壁上，身体怎么起伏，手脚都留在原处。
//
// 别的姿势（坐、撑篙、提笔……）不写在这个文件里：各写一个 OverlayFn，经 g.player.overlay(name, fn) 登记。
// 它在基本姿势（以及气竭、研色）之后按登记的先后调用，各带各的权重。

import * as THREE from 'three'
import { clamp, lerp, saturate, smoothstep, TAU } from '../../core/math'
import type { Game, MoveState, PlayerState } from '../../core/types'
import { DIM, J } from './consts'
import { ActionLayer } from './pose-combat'
import { ARM, FOOT, FORE, HAND, Rig, SHIN, Spring, THIGH, tilt, type Side } from './rig'
import { blendPoses, Pose, setBasis, type Skeleton } from './skeleton'

const ST = { ground: 0, air: 1, climb: 2, mantle: 3, glide: 4, swim: 5, slide: 6, COUNT: 7 } as const
const STATE_INDEX: Record<MoveState, number> = {
  ground: ST.ground,
  still: ST.ground,
  air: ST.air,
  climb: ST.climb,
  mantle: ST.mantle,
  glide: ST.glide,
  swim: ST.swim,
  slide: ST.slide,
}
/** 进入各状态时权重弹簧的快慢 */
const STATE_OMEGA = [16, 24, 15, 18, 14, 9, 13]

const LEG = DIM.thigh + DIM.shin
const fract = (x: number) => x - Math.floor(x)
const UP = new THREE.Vector3(0, 1, 0)

const _v = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _v3 = new THREE.Vector3()
const _t = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _qb = new THREE.Quaternion()
const _foot = { x: 0, y: 0, z: 0, pitch: 0 }

/** 岩壁上手脚的静止落点（身体坐标） */
const CLIMB_HAND = { x: 0.4, y: 1.2 }
const CLIMB_FOOT = { x: 0.23, y: 0.25 }
/** 贴壁时岩面在身体坐标里的位置（z） */
const WALL_Z = -0.3
/** 滑翔时握伞点在模型空间的位置：举在面前略高处，整个人挂在它下面摆 */
export const GLIDE_GRIP = new THREE.Vector3(0, 1.37, -0.37)

/** 移动状态在动画里的名字（'still' 算 ground） */
export type MoveBlend = 'ground' | 'air' | 'climb' | 'mantle' | 'glide' | 'swim' | 'slide'

/**
 * 叠加姿势的上下文。每帧、每个叠加都是同一个对象，别跨帧留着它。
 * 调用时骨架已经摆成“叠加之前”的姿势、世界矩阵是新的（模型空间：脚底为原点，面朝 -Z，+X 是右手）。
 */
export interface OverlayCtx {
  /** 这一帧的秒数（游戏时间；暂停时不调用） */
  readonly dt: number
  /** 动画自己的时钟（秒） */
  readonly time: number
  readonly state: PlayerState
  /** 骨架：关节编号见 consts.ts 的 J；sk.point / sk.pos 取模型空间的点 */
  readonly skel: Skeleton
  /** 摆姿势的小工具：body / hips / rot / flush / armFK / armIK / legIK / handPos（见 rig.ts） */
  readonly rig: Rig
  /** 各移动状态此刻在基本姿势里的权重（0..1，和为 1） */
  readonly moveWeight: Readonly<Record<MoveBlend, number>>
  /** 回到绑定姿势，从头摆整个人（坐、跪）。不调用就是在当前姿势上改几处（举一只手）。之后记得 rig.flush() */
  rest(): void
}

/**
 * 一个叠加姿势：把骨架摆成自己想要的样子，返回这一帧的权重 0..1（与叠加之前的姿势按它混合）。
 * 不在场时直接返回 0、别动骨架。淡入淡出由它自己管（例如用 rig.ts 的 Spring）。
 */
export type OverlayFn = (ctx: OverlayCtx) => number

export class Animator {
  /** 伞撑开的进度 0..1（由 Avatar 驱动） */
  deploy = 0
  /** 给布料和特效看的量 */
  readonly out = {
    /** 落地的冲击 0..1（已平滑） */
    land: 0,
    /** 袖子被风鼓起的程度 */
    sleeveFlare: 0,
    /** 岩壁在模型空间里的朝向是否生效（攀爬权重） */
    climb: 0,
    glide: 0,
    swim: 0,
  }
  /** 滑翔时身体相对握伞点的摆动（前后、左右，弧度） */
  readonly swing = { pitch: new Spring(), roll: new Spring() }
  /** 招式叠加层 'action'（pose-combat.ts；构造时第一个登记，别的叠加都在它上面） */
  readonly action: ActionLayer

  private g: Game
  private s: PlayerState
  private skel: Skeleton
  private rig: Rig
  private poses: Pose[] = []
  private weights: Spring[] = []
  private w: number[] = []
  private base = new Pose()
  private overlay = new Pose()
  private final = new Pose()
  private first = true
  /** 别的模块登记的叠加姿势（Map 保持登记的先后） */
  private overlays = new Map<string, OverlayFn>()
  private octx: OverlayCtx & { dt: number; time: number }
  private moveW: Record<MoveBlend, number> = { ground: 0, air: 0, climb: 0, mantle: 0, glide: 0, swim: 0, slide: 0 }
  /** 发呆时头要看的那一点（世界坐标） */
  private hint: THREE.Vector3 | null = null

  // 平滑后的输入
  private t = 0
  private speed = new Spring()
  private leanP = new Spring()
  private leanR = new Spring()
  private slopeF = new Spring()
  private slopeS = new Spring()
  private vyS = new Spring()
  private landS = new Spring()
  private exh = new Spring()
  private hatHold = new Spring()
  private hatP = new Spring()
  private hatR = new Spring()
  private lookYaw = new Spring()
  private lookPitch = new Spring()
  private prevVel = new THREE.Vector3()
  private prevGait = 0
  /** 实际用来摆腿的步态相位 = 控制器给的 gait + 自己补的（见 update 里的说明） */
  private phase = 0
  private gaitOwn = 0
  private gaitStall = 0
  private prevYaw = 0
  private cycleLen = 1.2
  /** 锁定时步幅的方向（模型空间的单位速度 [x, z]；正前是 [0, -1]）与它的权重 */
  private strideDir = new THREE.Vector2(0, -1)
  private strafe = new Spring()
  private climbCycle = 0.55
  private accel = new THREE.Vector3()
  /** 模型空间里的速度 */
  private vm = new THREE.Vector3()
  private nGround = new THREE.Vector3(0, 1, 0)

  // 发呆
  private idleTime = 0
  private lookTimer = 2
  private lookTargetYaw = 0
  private lookTargetPitch = 0
  private flourish = -1
  private flourishKind = 0
  private flourishCount = 0
  private rngState = 12345
  private peakYaw = 0
  private peakPitch = 0
  private shuffle = 0

  // 事件
  private jumpT = 9
  private leadSide: Side = 1
  private leapT = 9
  private leapDir = new THREE.Vector2(0, 1)
  private grindT = 9
  private grindPos = new THREE.Vector3()
  private landKick = 0
  private climbLook = new Spring()
  private climbLookTimer = 4
  private climbLookTarget = 0
  private climbDir = new THREE.Vector2(0, 1)
  private climbMove = new Spring()
  private wallQ = new THREE.Quaternion()
  private wallYaw = 0
  /** 翻越时手抓住的崖沿（世界坐标） */
  private mantleAnchor = new THREE.Vector3()
  private mantleHas = false
  /** 崖沿在模型空间里的位置（每帧由 mantleAnchor 换算） */
  private edgeM = new THREE.Vector3()
  /** 翻越的进度（只增不减，见 poseMantle） */
  private mantleM = 0
  private prevMove: MoveState = 'ground'
  private ray = new THREE.Ray()

  constructor(g: Game, s: PlayerState, skel: Skeleton) {
    this.g = g
    this.s = s
    this.skel = skel
    this.rig = new Rig(skel)
    this.octx = {
      dt: 0,
      time: 0,
      state: s,
      skel,
      rig: this.rig,
      moveWeight: this.moveW,
      rest: () => skel.toRest(),
    }
    for (let i = 0; i < ST.COUNT; i++) {
      this.poses.push(new Pose())
      this.weights.push(new Spring(0))
      this.w.push(0)
    }
    this.action = new ActionLayer(g, s)
    this.setOverlay('action', this.action.fn)
    g.events.on('player:jump', () => {
      this.jumpT = 0
      // 正在往前摆的那条腿做领腿
      this.leadSide = fract(this.phase) < 0.5 ? 1 : -1
    })
    g.events.on('player:land', (e) => {
      this.landKick = Math.max(this.landKick, saturate((fin(e.speed) - 4) / 16))
    })
    g.events.on('climb:leap', () => {
      this.leapT = 0
      const cv = this.s.climbVel
      const cx = clamp(fin(cv.x), -50, 50)
      const cyv = clamp(fin(cv.y), -50, 50)
      if (cx * cx + cyv * cyv > 0.04) this.leapDir.set(cx, cyv).normalize()
      else this.leapDir.set(0, 1)
    })
    g.events.on('pigment:found', (e) => {
      this.grindT = 0
      this.grindPos.copy(e.pos)
    })
  }

  private rand(): number {
    this.rngState = (Math.imul(this.rngState, 1664525) + 1013904223) | 0
    return (this.rngState >>> 0) / 4294967296
  }

  /** 实际在用的步态相位（圈） */
  get phaseNow(): number {
    return this.phase
  }

  /** 研色的姿势正在进行中 */
  get grinding(): boolean {
    return this.grindT < 2.9
  }

  /** 登记 / 替换 / 移除（fn = null）一个叠加姿势 */
  setOverlay(name: string, fn: OverlayFn | null): void {
    if (fn) this.overlays.set(name, fn)
    else this.overlays.delete(name)
  }

  /** 发呆时头往这一点看（世界坐标，复制一份）；null 取消 */
  setLookHint(p: THREE.Vector3 | null): void {
    if (!p || !Number.isFinite(p.x + p.y + p.z)) this.hint = null
    else (this.hint ??= new THREE.Vector3()).copy(p)
  }

  /** 每帧调用：把骨架摆好（世界矩阵已更新） */
  update(dt: number): void {
    const s = this.s
    const sk = this.skel
    this.t += dt
    let stateIdx: number = STATE_INDEX[s.move] ?? ST.ground
    // 跑过坑洼地时控制器会离地几帧：不是跳起来、也没往下掉，就别切到空中的姿势（否则手臂一抽一抽的）
    if (stateIdx === ST.air && this.jumpT > 0.4 && fin(s.airTime) < 0.2 && fin(s.velocity.y) > -4.5) stateIdx = ST.ground
    // 进入翻越（不依赖事件：控制器忘了发 player:state 也不会出错）
    if (s.move === 'mantle' && this.prevMove !== 'mantle') {
      this.mantleHas = false
      this.mantleM = 0
    }
    this.prevMove = s.move

    // ── 平滑输入 ──
    const yaw = Number.isFinite(s.yaw) ? s.yaw : 0
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const vx = fin(s.velocity.x)
    const vyRaw = fin(s.velocity.y)
    const vz = fin(s.velocity.z)
    // 世界 → 模型空间（绕 Y 转 -yaw）
    this.vm.set(vx * cy - vz * sy, vyRaw, vx * sy + vz * cy)
    const spd = clamp(fin(s.speed), 0, 40)
    if (this.first) {
      this.prevVel.set(vx, vyRaw, vz)
      this.prevGait = fin(s.gait)
      this.prevYaw = yaw
      this.speed.set(spd)
      this.vyS.set(vyRaw)
      this.weights[stateIdx].set(1)
      this.first = false
    }
    this.speed.step(spd, dt, 14)
    this.vyS.step(vyRaw, dt, 22)
    if (dt > 0) {
      const ax = clamp((vx - this.prevVel.x) / dt, -40, 40)
      const az = clamp((vz - this.prevVel.z) / dt, -40, 40)
      const ay = clamp((vyRaw - this.prevVel.y) / dt, -60, 60)
      this.accel.set(ax * cy - az * sy, ay, ax * sy + az * cy)
      this.prevVel.set(vx, vyRaw, vz)
    }
    const onGround = stateIdx === ST.ground || stateIdx === ST.slide
    const turn = clamp(fin(s.turnRate), -8, 8)
    // 加速前倾、刹车后仰；转弯时向内侧倾
    this.leanP.step(onGround ? clamp(-this.accel.z * 0.011, -0.2, 0.22) : 0, dt, 9)
    this.leanR.step(clamp(-turn * spd * 0.014 + this.accel.x * 0.004, -0.36, 0.36), dt, 8)
    // 地面的坡度（模型空间）：前方上坡为正；右侧高为正
    const gn = s.groundNormal
    const gnx = fin(gn.x) * cy - fin(gn.z) * sy
    const gnz = fin(gn.x) * sy + fin(gn.z) * cy
    const gny = Math.max(0.35, fin(gn.y) || 1)
    this.nGround.set(gnx, gny, gnz).normalize()
    this.slopeF.step(onGround ? clamp(gnz / gny, -1.1, 1.1) : 0, dt, 10)
    this.slopeS.step(onGround ? clamp(-gnx / gny, -1.1, 1.1) : 0, dt, 10)

    // 步幅：一圈步态走多远。控制器按距离累加 gait，这里量出来，脚才踩得准
    const gait = fin(s.gait)
    const dg = gait - this.prevGait
    this.prevGait = gait
    const rate = dt > 0 ? dg / dt : 0
    if (stateIdx === ST.ground) {
      const model = 0.5 + 0.3 * spd
      const measured = rate > 0.25 && spd > 0.4 ? clamp(spd / rate, 0.45, 4.5) : model
      this.cycleLen = lerp(this.cycleLen, measured, 1 - Math.exp(-10 * dt))
    }
    // 锁定（g.combat.lock，lock.ts 写）：人朝着目标，脚往速度的方向走——横移、后退。
    // 控制器按路程累加 gait（不分方向），所以步幅只要转个方向，踩地的脚就仍然不滑。
    {
      const mx = this.vm.x
      const mz = this.vm.z
      const l = Math.hypot(mx, mz)
      const k = 1 - Math.exp(-12 * dt)
      const tx = l > 0.3 ? mx / l : 0
      const tz = l > 0.3 ? mz / l : -1
      // 按角度转过去（不按分量插值：从往前一下改成往后时，分量插值会卡在零上转不过来）
      const a0 = Math.atan2(this.strideDir.x, this.strideDir.y)
      let da = Math.atan2(tx, tz) - a0
      da -= Math.round(da / TAU) * TAU
      const a1 = a0 + da * k
      this.strideDir.set(Math.sin(a1), Math.cos(a1))
      const locked = this.g.combat?.lock != null && stateIdx === ST.ground
      this.strafe.step(locked ? 1 : 0, dt, 8)
    }
    const cv = s.climbVel
    const cvLen = Math.min(6, Math.hypot(fin(cv.x), fin(cv.y)))
    if (stateIdx === ST.climb) {
      const measured = rate > 0.25 && cvLen > 0.3 ? clamp(cvLen / rate, 0.3, 1.6) : 0.55
      this.climbCycle = lerp(this.climbCycle, measured, 1 - Math.exp(-10 * dt))
      if (cvLen > 0.25) {
        const k = 1 - Math.exp(-10 * dt)
        this.climbDir.x = lerp(this.climbDir.x, fin(cv.x) / cvLen, k)
        this.climbDir.y = lerp(this.climbDir.y, fin(cv.y) / cvLen, k)
        const l = this.climbDir.length()
        if (l > 1e-3) this.climbDir.multiplyScalar(1 / l)
        else this.climbDir.set(0, 1)
      }
    }
    this.climbMove.step(stateIdx === ST.climb ? saturate(cvLen / 1.2) : 0, dt, 10)
    // 步态相位本该由控制器按距离累加。万一它在移动中却没动（比如占位的控制器根本不写 gait），
    // 就自己按距离补上，免得人在滑行。控制器正常推进时这里永远不会介入。
    {
      const moving = stateIdx === ST.ground || stateIdx === ST.swim ? spd : stateIdx === ST.climb ? cvLen : 0
      if (Math.abs(rate) > 0.02 || moving < 0.3) this.gaitStall = 0
      else this.gaitStall += dt
      if (this.gaitStall > 0.1) {
        const len = stateIdx === ST.ground ? 0.55 + 0.3 * spd : stateIdx === ST.climb ? 0.6 : 2.2
        this.gaitOwn += (moving * dt) / len
      }
      this.phase = gait + this.gaitOwn
    }

    // 落地：控制器给的冲击量，加上自己听到的落地事件
    this.landKick = Math.max(0, this.landKick - dt * 3.2)
    const landIn = Math.max(saturate(fin(s.landing)), this.landKick)
    this.landS.step(landIn, dt, landIn > this.landS.x ? 60 : 13, landIn > this.landS.x ? 1 : 0.55)
    this.out.land = clamp(this.landS.x, -0.25, 1)

    this.exh.step(s.exhausted && stateIdx === ST.ground ? 1 : 0, dt, 5)
    this.jumpT += dt
    this.leapT += dt
    this.grindT += dt

    // 发呆（笔在手里的时候不发呆：不东张西望、不扶斗笠，免得出招从扶笠的手起势）
    const still = stateIdx === ST.ground && spd < 0.2 && Math.abs(turn) < 0.3 && !s.exhausted && !this.grinding && !s.brushDrawn
    this.idleTime = still ? this.idleTime + dt : 0
    this.updateIdle(dt, still)
    if (stateIdx === ST.ground && spd < 0.5) this.shuffle += Math.abs(turn) * dt * 0.55
    // 挂在岩壁上歇着：隔一会儿回头望一眼身后的风景
    {
      const resting = stateIdx === ST.climb && this.climbMove.x < 0.15 && this.leapT > 1
      this.climbLookTimer -= dt
      if (!resting) {
        this.climbLookTarget = 0
        this.climbLookTimer = Math.max(this.climbLookTimer, 2.5)
      } else if (this.climbLookTimer <= 0) {
        if (this.climbLookTarget === 0) {
          this.climbLookTarget = this.rand() < 0.5 ? -1 : 1
          this.climbLookTimer = 1.4 + this.rand() * 0.8
        } else {
          this.climbLookTarget = 0
          this.climbLookTimer = 3 + this.rand() * 3
        }
      }
      this.climbLook.step(this.climbLookTarget, dt, 3.6, 0.9)
    }
    this.hatHold.step(stateIdx === ST.ground && s.sprinting && spd > 6 ? 1 : 0, dt, 9)

    // ── 状态权重 ──
    // 从伞下落地：两臂要从头顶放下来，混合放慢一点，否则手像被甩下来的
    const omega = stateIdx !== ST.glide && this.w[ST.glide] > 0.02 ? Math.min(STATE_OMEGA[stateIdx], 11) : STATE_OMEGA[stateIdx]
    let sum = 0
    for (let i = 0; i < ST.COUNT; i++) {
      const wv = saturate(this.weights[i].step(i === stateIdx ? 1 : 0, dt, omega))
      this.w[i] = wv < 0.002 ? 0 : wv
      sum += this.w[i]
    }
    if (sum < 1e-3) {
      this.w[stateIdx] = 1
      this.weights[stateIdx].set(1)
    }
    this.out.climb = this.w[ST.climb] + this.w[ST.mantle]
    this.out.glide = this.w[ST.glide]
    this.out.swim = this.w[ST.swim]

    // 岩壁的朝向（攀爬与翻越共用）
    if (this.w[ST.climb] > 0 || this.w[ST.mantle] > 0) this.updateWall(yaw)

    // 滑翔时身体像摆锤一样挂在伞柄下：加速时往后荡，转弯时往外甩
    {
      const gl = this.w[ST.glide]
      // 模型空间里前方是 -Z、右方是 +X：向前加速（accel.z < 0）脚往后荡；左转时向心加速度朝左（accel.x < 0），身子往右外甩
      const tp = gl > 0 ? clamp(-this.accel.z * 0.03 + (-this.vm.z - 9) * 0.012, -0.5, 0.5) : 0
      const tr = gl > 0 ? clamp(turn * 0.12 - this.accel.x * 0.015, -0.5, 0.5) : 0
      this.swing.pitch.step(tp, dt, 5.5, 0.32)
      this.swing.roll.step(tr, dt, 5.0, 0.36)
    }

    // ── 各状态摆姿势 ──
    if (this.w[ST.ground] > 0) this.capture(ST.ground, () => this.poseGround())
    if (this.w[ST.air] > 0) this.capture(ST.air, () => this.poseAir())
    if (this.w[ST.climb] > 0) this.capture(ST.climb, () => this.poseClimb())
    if (this.w[ST.mantle] > 0) this.capture(ST.mantle, () => this.poseMantle(yaw))
    if (this.w[ST.glide] > 0) this.capture(ST.glide, () => this.poseGlide())
    if (this.w[ST.swim] > 0) this.capture(ST.swim, () => this.poseSwim())
    if (this.w[ST.slide] > 0) this.capture(ST.slide, () => this.poseSlide())
    blendPoses(this.base, this.poses, this.w)

    // 叠加：气竭、研色
    let cur = this.base
    const ex = saturate(this.exh.x) * this.w[ST.ground]
    if (ex > 0.003) {
      sk.toRest()
      this.poseExhausted()
      sk.capture(this.overlay)
      blendPoses(this.final, [cur, this.overlay], [1 - ex, ex])
      cur = this.final
    }
    if (this.grinding) {
      const gw = smoothstep(0, 0.35, this.grindT) * (1 - smoothstep(2.45, 2.9, this.grindT))
      if (gw > 0.003) {
        const from = cur === this.final ? this.base.copy(this.final) : cur
        sk.toRest()
        this.poseGrind()
        sk.capture(this.overlay)
        blendPoses(this.final, [from, this.overlay], [1 - gw, gw])
        cur = this.final
      }
    }
    if (this.overlays.size) cur = this.runOverlays(cur, dt)
    sk.apply(cur)

    // 斗笠：戴在头上是松的，身体一动它慢半拍
    {
      const hp = clamp(-this.accel.z * 0.006 - this.accel.y * 0.004 + this.out.land * 0.22, -0.3, 0.35)
      const hr = clamp(this.accel.x * 0.006 - turn * 0.03, -0.25, 0.25)
      this.hatP.step(hp, dt, 13, 0.3)
      this.hatR.step(hr, dt, 12, 0.32)
      tilt(_q, this.hatP.x, 0, this.hatR.x)
      sk.joints[J.HAT].quaternion.multiply(_q)
    }

    sk.updateWorld()
    this.prevYaw = yaw
  }

  private capture(i: number, fn: () => void): void {
    this.skel.toRest()
    fn()
    this.skel.capture(this.poses[i])
  }

  /** 别的模块的叠加姿势：每个都从“到它为止”的姿势起摆，按它返回的权重混进去 */
  private runOverlays(cur: Pose, dt: number): Pose {
    const sk = this.skel
    const ctx = this.octx
    ctx.dt = dt
    ctx.time = this.t
    const mw = this.moveW
    mw.ground = this.w[ST.ground]
    mw.air = this.w[ST.air]
    mw.climb = this.w[ST.climb]
    mw.mantle = this.w[ST.mantle]
    mw.glide = this.w[ST.glide]
    mw.swim = this.w[ST.swim]
    mw.slide = this.w[ST.slide]
    for (const [name, fn] of this.overlays) {
      sk.apply(cur)
      sk.updateWorld()
      let w = 0
      try {
        w = saturate(fin(fn(ctx)))
      } catch (err) {
        // 一个叠加出错不能让整个人停住：报一次，拿掉它
        console.error(`[avatar] 叠加姿势 ${name} 出错，已移除`, err)
        this.overlays.delete(name)
        continue
      }
      if (w > 0.003) {
        sk.capture(this.overlay)
        const from = cur === this.final ? this.base.copy(this.final) : cur
        blendPoses(this.final, [from, this.overlay], [1 - w, w])
        cur = this.final
      }
    }
    return cur
  }

  // ───────────────────────── 发呆时的小动作 ─────────────────────────

  private updateIdle(dt: number, still: boolean): void {
    // 时不时转头看看
    this.lookTimer -= dt
    if (!still) {
      this.lookTargetYaw = 0
      this.lookTargetPitch = 0
      this.lookTimer = 1.5 + this.rand() * 2
      this.flourish = -1
    } else if (this.lookTimer <= 0 && this.flourish < 0) {
      this.lookTimer = 2.2 + this.rand() * 3.5
      const r = this.rand()
      this.lookTargetYaw = r < 0.3 ? 0 : (this.rand() * 2 - 1) * 0.75
      this.lookTargetPitch = (this.rand() * 2 - 1) * 0.16 - 0.03
    }
    // 站久了：扶一扶斗笠，或者抬头望一眼主峰
    if (still && this.flourish < 0 && this.idleTime > 9 + (this.flourishCount % 2) * 5) {
      this.flourish = 0
      this.flourishKind = this.flourishCount % 2
      this.flourishCount++
      this.idleTime = 0
      if (this.flourishKind === 1) {
        // 主峰在哪个方向
        const peak = this.g.world?.layout.landmarks.find((l) => l.kind === 'peak')
        const p = this.s.position
        const tx = peak ? peak.pos.x - p.x : 0
        const tz = peak ? peak.pos.z - p.z : -1
        const ty = peak ? peak.pos.y - p.y : 40
        const want = Math.atan2(-tx, -tz)
        let rel = (want - this.s.yaw) % TAU
        if (rel > Math.PI) rel -= TAU
        if (rel < -Math.PI) rel += TAU
        this.peakYaw = clamp(rel, -1.5, 1.5)
        this.peakPitch = clamp(Math.atan2(ty, Math.hypot(tx, tz)) + 0.08, 0.12, 0.5)
      }
    }
    if (this.flourish >= 0) {
      this.flourish += dt
      const dur = this.flourishKind === 0 ? 2.6 : 4.2
      if (this.flourish > dur) this.flourish = -1
    }
    let ty = this.lookTargetYaw
    let tp = this.lookTargetPitch
    if (this.flourish >= 0 && this.flourishKind === 1) {
      const k = smoothstep(0, 1.0, this.flourish) * (1 - smoothstep(3.2, 4.2, this.flourish))
      ty = this.peakYaw * k
      tp = -this.peakPitch * k
    }
    // 别的模块给了一个看点（脚下的鱼、远处的亭子）：发呆时就望着它，转头转不过去的部分不再勉强
    const h = this.hint
    if (h) {
      const p = this.s.position
      const dx = h.x - fin(p.x)
      const dz = h.z - fin(p.z)
      const dy = h.y - (fin(p.y) + DIM.headCenterY)
      let rel = (Math.atan2(-dx, -dz) - fin(this.s.yaw)) % TAU
      if (rel > Math.PI) rel -= TAU
      if (rel < -Math.PI) rel += TAU
      ty = clamp(rel, -1.25, 1.25)
      tp = clamp(-Math.atan2(dy, Math.hypot(dx, dz)), -0.5, 0.62)
    }
    this.lookYaw.step(ty, dt, 4.2, 0.85)
    this.lookPitch.step(tp, dt, 4.2, 0.85)
  }

  // ───────────────────────── 地面：站、走、跑、冲刺 ─────────────────────────

  private gaitFoot(p: number, duty: number, A: number, lift: number, run: number, out: typeof _foot): void {
    const toeOff = -(0.5 + 0.35 * run)
    const heel = 0.32 * (1 - run)
    if (p < duty) {
      const u = p / duty
      out.z = -A + 2 * A * u
      out.y = 0
      out.pitch = heel * (1 - smoothstep(0, 0.28, u)) + toeOff * smoothstep(0.55, 1, u)
    } else {
      const u = (p - duty) / (1 - duty)
      const e = u * u * (3 - 2 * u)
      out.z = A - 2 * A * e
      // 跑起来脚先往后上方踢，再向前送
      const peak = Math.sin(Math.PI * Math.pow(u, lerp(1, 0.72, run)))
      out.y = lift * Math.pow(peak, 1.15)
      const back = toeOff - 0.45 * run
      out.pitch = u < 0.3 ? lerp(toeOff, back, smoothstep(0, 0.3, u)) : lerp(back, heel, smoothstep(0.3, 1, u))
    }
  }

  private poseGround(): void {
    const rig = this.rig
    const sk = this.skel
    const s = this.s
    const v = this.speed.x
    const m = smoothstep(0.08, 0.75, v)
    const run = smoothstep(2.4, 4.8, v)
    const spr = smoothstep(6.0, 8.0, v)
    const idle = 1 - m
    const ph = this.phase
    const c2 = Math.cos(TAU * ph)
    const s2 = Math.sin(TAU * ph)
    const land = Math.max(0, this.out.land)
    const t = this.t
    const breath = Math.sin(t * 1.9)

    // 步幅与着地比例
    const D = Math.max(0.3, this.cycleLen)
    const crouch = 0.012 * m + 0.038 * run + 0.05 * spr
    const hipH = DIM.hipJointY - crouch - DIM.ankleY
    const reach = Math.sqrt(Math.max(0.01, LEG * LEG * 0.97 - hipH * hipH))
    const travel = Math.min(D * 0.6, reach * 1.9)
    const duty = clamp(travel / D, 0.17, 0.62)
    const A = (D * duty) / 2
    const half = fract(ph * 2)
    const bob = Math.cos(TAU * (half - duty)) * (0.012 * (1 - run) - (0.026 + 0.012 * spr) * run) * m

    const slopeF = this.slopeF.x
    const slopeS = this.slopeS.x
    // 锁定时的步幅方向（模型空间）：dx 往右、dz 往后为正；不锁定时就是正前方
    const sw = saturate(this.strafe.x)
    let dx = this.strideDir.x * sw
    let dz = lerp(-1, this.strideDir.y, sw)
    const dl = Math.hypot(dx, dz)
    dx /= dl
    dz /= dl
    const lateral = Math.abs(dx)
    const back = Math.max(0, dz)
    // 横移时胯稍稍转向走的方向，胸口转回来仍朝着目标
    const strafeYaw = -dx * 0.26 * m
    // 上坡前倾、下坡后仰
    const slopeLean = clamp(Math.atan(slopeF) * 0.32, -0.2, 0.26) * (0.4 + 0.6 * m)
    const pitch = (0.025 * m + 0.11 * run + 0.2 * spr) * (1 - 0.85 * back) - 0.03 * back * m + this.leanP.x + slopeLean + land * 0.34
    const bank = this.leanR.x
    const pelvYaw = -(0.07 * m + 0.07 * run) * c2 * (1 - 0.6 * lateral) + strafeYaw
    const sway = -(0.022 * (1 - run) + 0.006) * s2 * m
    // 发呆：重心慢慢在两脚之间挪
    const shift = Math.sin(t * 0.37) * 0.02 * idle
    const downhill = Math.max(0, -slopeF)

    const hipsY = DIM.hipsY - crouch + bob - land * 0.2 - Math.abs(slopeS) * 0.03 - downhill * 0.035 * m + breath * 0.003 * idle
    rig.body(0, 0, 0)
    rig.hips(sway + shift, hipsY, -pitch * 0.1 + land * 0.04, pitch * 0.42, pelvYaw, bank * 0.5 + shift * 1.2)
    rig.rot(J.SPINE, pitch * 0.3, -pelvYaw * 0.9 - strafeYaw * 0.15, bank * 0.25 - shift * 0.8)
    rig.rot(J.CHEST, pitch * 0.28 - breath * 0.012 * (0.4 + idle), -pelvYaw * 0.85 - strafeYaw * 0.15, bank * 0.25)
    // 头：抵消一部分前倾，朝转弯的方向看
    const look = clamp(fin(s.turnRate) * 0.1, -0.45, 0.45) * m
    const lookYaw = this.lookYaw.x * idle + look
    const lookPitch = this.lookPitch.x * idle
    rig.rot(J.NECK, -pitch * 0.3 + lookPitch * 0.4, lookYaw * 0.4, -bank * 0.3)
    rig.rot(J.HEAD, -pitch * 0.32 + lookPitch * 0.6 + land * 0.1, lookYaw * 0.6 + pelvYaw * 0.15, -bank * 0.2)
    rig.rot(J.HAT, spr * 0.08 + lookPitch * 0.25)
    rig.flush()

    // ── 手臂 ──
    // 走：手臂松松地前后摆。跑：两肘微张，像小孩子跑步那样拿袖子当翅膀——从背后看，两只袖子一左一右地扇。
    // 跑起来往前摆的那只手收在胸前（小臂往里横），不往前“伸手”；往后摆的那只手甩得开一些。
    const amp = 0.36 * m * (1 - run) + 0.5 * run
    for (const side of [-1, 1] as Side[]) {
      const sw = side * c2 * amp
      const k = sw / Math.max(amp, 0.01)
      const fwd = Math.max(0, k)
      const swing = 0.03 + 0.02 * run + sw * (1 - 0.3 * run * fwd) - land * 0.25
      const abduct = lerp(0.13, 0.34 - 0.1 * k, run) + breath * 0.008 + land * 0.5
      const elbow = lerp(0.22 + 0.2 * Math.max(0, sw), 0.95 + 0.25 * k, run) + land * 0.3
      const twist = -run * (0.25 + 0.45 * fwd)
      if (side < 0 && spr > 0.01) {
        // 冲刺：左臂向后拖着，袖子在风里飘
        rig.armFK(side, lerp(swing, -0.75 + 0.14 * c2, spr), lerp(abduct, 0.34, spr), lerp(elbow, 0.3, spr), twist * (1 - spr))
      } else rig.armFK(side, swing, abduct, elbow, twist)
    }
    // 冲刺或扶笠：右手按在笠檐上
    const hold = Math.max(saturate(this.hatHold.x), this.flourishHat())
    if (hold > 0.003) this.handToHat(1, hold)

    // ── 腿 ──
    const lift = lerp(0.03 + 0.045 * m, 0.17 + 0.05 * spr, run)
    const footX = lerp(DIM.hipX + 0.016, 0.05, m) + 0.035 * lateral * m
    const toeOut = lerp(0.2, 0.05, m)
    // 原地转身时两脚交替挪一挪
    const sh = fract(this.shuffle)
    for (const side of [-1, 1] as Side[]) {
      const p = fract(ph + (side < 0 ? 0 : 0.5))
      this.gaitFoot(p, duty, A, lift, run, _foot)
      // 步幅沿 (dx, dz) 走：踩地的脚往速度的反方向退。横移时迈的那只脚从另一只前面绕过去，不穿腿
      const along = _foot.z * m
      const swingK = lift > 1e-3 ? saturate(_foot.y / lift) : 0
      const x = side * footX + (sway + shift) * 0.25 - along * dx
      let z = -along * dz - 0.09 * lateral * swingK * m
      let y = _foot.y * m
      // 脚跟、脚尖：后退、横移时放平（后退时脚跟先着地就是在往后滑；放平了踩下去才稳）
      let fp = _foot.pitch * m * (1 - 0.9 * back) * (1 - 0.7 * lateral)
      if (idle > 0.01) {
        const sp = fract(sh + (side < 0 ? 0 : 0.5))
        const turning = saturate(Math.abs(fin(s.turnRate)) / 1.5) * idle
        y += Math.max(0, Math.sin(sp * TAU)) * 0.035 * turning
        // 歇着的那条腿略略往前
        z += side * Math.sin(t * 0.37) * 0.012 * idle
      }
      // 脚踩在坡面上
      const gy = -slopeF * z + slopeS * x
      _t.set(x, y + gy, z)
      _pole.set(side * 0.1, 0, -1)
      const footPitch = fp + Math.atan(slopeF) * 0.8 * (1 - saturate(y * 12))
      const footYaw = -side * toeOut + strafeYaw * 0.8
      // legIK 的脚跟、前掌支点没跟着脚转向；锁定横移时脚转得多，支点一换（脚跟着地→前掌蹬地）脚就会一跳。
      // 这里把落点挪到转过的支点上（只在锁定时，不锁定照旧）
      if (sw > 0.001) {
        const pz = footPitch < 0 ? -0.085 : 0.045
        _t.x += pz * Math.sin(footYaw) * sw
        _t.z += pz * (Math.cos(footYaw) - 1) * sw
      }
      rig.legIK(side, _t, _pole, footPitch, footYaw, Math.atan(slopeS) * 0.8 * side * 0 + Math.atan(slopeS) * 0.8)
    }
    void sk
  }

  /** 发呆时“扶一扶斗笠”的进度权重 */
  private flourishHat(): number {
    if (this.flourish < 0 || this.flourishKind !== 0) return 0
    return smoothstep(0, 0.55, this.flourish) * (1 - smoothstep(1.9, 2.6, this.flourish))
  }

  /** 把一只手按到笠檐上（按权重与当前姿势混合） */
  private handToHat(side: Side, weight: number): void {
    const sk = this.skel
    const rig = this.rig
    sk.joints[J.HAT].updateWorldMatrix(true, false)
    rig.handPos(side, _v)
    // 笠檐前侧偏外的一点
    sk.point(J.HAT, side * 0.25, DIM.hatRimY - 0.012, -0.27, _v2)
    _v.lerp(_v2, weight)
    _pole.set(side * 0.8, -0.6, 0.1)
    const upQ = _q.copy(sk.joints[ARM(side)].quaternion)
    const foQ = _q2.copy(sk.joints[FORE(side)].quaternion)
    rig.armIK(side, _v, _pole)
    // 权重小的时候保持原来的摆臂，避免 IK 把手肘方向带偏
    if (weight < 1) {
      sk.joints[ARM(side)].quaternion.slerp(upQ, 1 - smoothstep(0, 0.6, weight))
      sk.joints[FORE(side)].quaternion.slerp(foQ, 1 - smoothstep(0, 0.6, weight))
    }
    // 扶笠的时候笠跟着手动一下
    if (this.flourish >= 0 && this.flourishKind === 0) {
      const k = Math.sin(saturate((this.flourish - 0.6) / 1.2) * Math.PI)
      tilt(_q, 0.1 * k, 0, 0.07 * k)
      sk.joints[J.HAT].quaternion.multiply(_q)
    }
  }

  // ───────────────────────── 气竭：弯腰扶膝，大口喘气 ─────────────────────────

  private poseExhausted(): void {
    const rig = this.rig
    const sk = this.skel
    const pant = Math.sin(this.t * 7.5)
    const heave = Math.max(0, pant)
    rig.body(0, 0, 0)
    rig.hips(0, DIM.hipsY - 0.075 + heave * 0.008, 0.07, 0.34, 0, 0)
    rig.rot(J.SPINE, 0.24 - heave * 0.05)
    rig.rot(J.CHEST, 0.14 - heave * 0.07)
    // 头垂着，喘一口抬一下
    rig.rot(J.NECK, 0.04 + heave * 0.04)
    rig.rot(J.HEAD, 0.02 + heave * 0.05)
    rig.rot(J.HAT, 0.05)
    rig.flush()
    for (const side of [-1, 1] as Side[]) {
      _t.set(side * 0.11, 0, -0.03 + side * 0.03)
      _pole.set(side * 0.35, 0, -1)
      rig.legIK(side, _t, _pole, 0, -side * 0.22)
      // 手撑在膝盖上
      sk.point(SHIN(side), side * 0.02, 0.05, -0.075, _v)
      _pole.set(side * 1, 0.2, 0.5)
      rig.armIK(side, _v, _pole)
    }
  }

  // ───────────────────────── 研色：跪下，研磨，抬头看颜色晕开 ─────────────────────────

  private poseGrind(): void {
    const rig = this.rig
    const T = this.grindT
    // 0–0.45 跪下；0.45–1.7 研磨；1.7–2.45 抬头；之后起身（由叠加权重淡出）
    const down = smoothstep(0.0, 0.45, T)
    const grind = smoothstep(0.4, 0.6, T) * (1 - smoothstep(1.6, 1.8, T))
    const up = smoothstep(1.65, 2.05, T)
    const ang = (T - 0.45) * TAU * 2.3
    const cx = Math.cos(ang) * 0.055 * grind
    const cz = Math.sin(ang) * 0.04 * grind
    const lean = lerp(0.1, 0.38, down) - up * 0.26 + cz * 0.5
    rig.body(0, 0, 0)
    rig.hips(0.01 + cx * 0.15, lerp(DIM.hipsY, 0.37, down) + up * 0.015, 0.03, lean * 0.5, cx * 0.5, 0)
    rig.rot(J.SPINE, lean * 0.35, -cx * 0.8)
    rig.rot(J.CHEST, lean * 0.3 - up * 0.08, -cx * 1.2)
    // 低头看手上的活；晕开时抬头，笠檐掀起来露出脸
    rig.rot(J.NECK, 0.14 * down - up * 0.36, up * 0.25 * Math.sin((T - 1.7) * 1.6))
    rig.rot(J.HEAD, 0.12 * down - up * 0.36, up * 0.3 * Math.sin((T - 1.7) * 1.6))
    rig.rot(J.HAT, -up * 0.16)
    rig.flush()
    // 右膝着地，左脚踏在前面
    _t.set(0.095, 0, lerp(0, 0.2, down))
    _pole.set(0.15, -0.35 * down, -1)
    rig.legIK(1, _t, _pole, -0.9 * down, -0.1)
    _t.set(-0.12, 0, lerp(0, -0.2, down))
    _pole.set(-0.25, 0.3, -1)
    rig.legIK(-1, _t, _pole, 0, 0.2)
    // 双手在身前地上打圈研磨
    const hy = lerp(0.7, 0.09, down) + up * 0.1
    for (const side of [-1, 1] as Side[]) {
      _t.set(side * (0.045 + up * 0.08) + cx, hy + (side > 0 ? 0.02 : 0) + up * side * 0.04, lerp(-0.2, -0.37, down) + cz + up * 0.1)
      _pole.set(side * 1, 0.1, 0.6)
      rig.armIK(side, _t, _pole)
    }
  }

  // ───────────────────────── 空中：起跳、腾空、下落 ─────────────────────────

  private poseAir(): void {
    const rig = this.rig
    const s = this.s
    const vy = this.vyS.x
    const rise = smoothstep(0.5, 6.5, vy)
    const fall = smoothstep(-2, -9, vy)
    const long = smoothstep(0.7, 1.4, fin(s.airTime)) * fall
    const lead = this.leadSide
    const t = this.t
    // 起跳的一瞬把身体拉长
    const pop = Math.exp(-this.jumpT * 9) * rise
    // 长距离下落：两臂慢慢地划，像在水里扑腾（太快了显得慌张）
    const flail = Math.sin(t * 4.3) * long
    const fwd = clamp(-this.vm.z / 8, -0.4, 1)

    const pitch = 0.1 * rise * fwd + 0.12 * fall + 0.1 * long - 0.06 * pop
    rig.body(0, 0, 0)
    rig.hips(0, DIM.hipsY + 0.03 * pop, 0, pitch * 0.5, lead * 0.12 * rise, flail * 0.03)
    rig.rot(J.SPINE, pitch * 0.25 - 0.06 * rise, -lead * 0.14 * rise)
    rig.rot(J.CHEST, pitch * 0.25 - 0.08 * rise, -lead * 0.12 * rise)
    rig.rot(J.NECK, -pitch * 0.3 + 0.1 * fall)
    rig.rot(J.HEAD, -pitch * 0.2 + 0.16 * fall - 0.1 * rise)
    rig.rot(J.HAT, -0.1 * fall + 0.05 * rise)
    rig.flush()

    for (const side of [-1, 1] as Side[]) {
      const isLead = side === lead
      // 手臂：上升时领腿对侧的手向前上方摆；短暂下落时两臂微张保持平衡；
      // 掉得久了两臂高举成“V”，袖子被风兜着往上飘——远看是一个张着袖子往下掉的小人
      const swing = lerp(isLead ? -0.5 : 0.9, 0.15, 1 - rise) * (1 - fall) + fall * (0.22 + flail * side * 0.3)
      const abduct = lerp(0.3 + 0.25 * (1 - rise), 0.8 + 1.25 * long, fall) + (isLead ? 0 : 0.1 * rise) + fall * flail * side * 0.12
      const elbow = lerp(isLead ? 0.5 : 1.0, 0.45, 1 - rise) * (1 - fall) + fall * (0.4 + 0.3 * long)
      rig.armFK(side, swing, abduct, elbow)
    }

    // 腿：相对胯的位置
    this.skel.pos(J.HIPS, _v3)
    for (const side of [-1, 1] as Side[]) {
      const isLead = side === lead
      // 上升：领腿提膝，另一条腿蹬直在后；顶点：两腿收在身下；下落：两腿微分，探向地面
      const upZ = isLead ? -0.2 : 0.16
      const upY = isLead ? -0.3 : -0.5
      const midZ = isLead ? -0.08 : 0.07
      const midY = -0.4
      const dnZ = (isLead ? -0.1 : 0.07) + flail * side * 0.09
      const dnY = -0.47 + 0.05 * long * Math.abs(flail)
      let z = lerp(midZ, upZ, rise)
      let y = lerp(midY, upY, rise)
      z = lerp(z, dnZ, fall)
      y = lerp(y, dnY, fall)
      const x = side * (DIM.hipX + 0.01 + 0.05 * fall)
      _t.set(_v3.x + x, _v3.y - 0.05 + y - DIM.ankleY, _v3.z + z)
      _pole.set(side * (0.15 + 0.2 * fall), 0, -1)
      const pitch = lerp(isLead ? -0.2 : -0.9, -0.5, 1 - rise) * (1 - fall) + fall * -0.35
      rig.legIK(side, _t, _pole, pitch, -side * 0.08)
    }
  }

  // ───────────────────────── 陡坡滑落：蹲着往下出溜 ─────────────────────────

  private poseSlide(): void {
    const rig = this.rig
    const t = this.t
    const slopeF = this.slopeF.x
    const slopeS = this.slopeS.x
    const wob = Math.sin(t * 13) * 0.012
    // 身体向后坐，靠在坡上
    const back = clamp(-Math.atan(slopeF) * 0.55, -0.1, 0.55)
    rig.body(0, 0, 0)
    rig.hips(0.02, 0.4 + wob, 0.12, -back + 0.12, 0.25, this.leanR.x * 0.6)
    rig.rot(J.SPINE, 0.16, -0.12)
    rig.rot(J.CHEST, 0.14, -0.12)
    rig.rot(J.NECK, 0.05, -0.05)
    rig.rot(J.HEAD, 0.1, 0.05)
    rig.rot(J.HAT, 0.06)
    rig.flush()
    const gy = (x: number, z: number) => -slopeF * z + slopeS * x
    // 左脚伸在前面刹着，右脚蜷在身下
    _t.set(-0.1, gy(-0.1, -0.36), -0.36)
    _pole.set(-0.3, 0.5, -1)
    rig.legIK(-1, _t, _pole, Math.atan(slopeF) * 0.8 + 0.25, 0.15)
    _t.set(0.12, gy(0.12, -0.02), -0.02)
    _pole.set(0.5, 0.4, -1)
    rig.legIK(1, _t, _pole, Math.atan(slopeF) * 0.8, -0.3)
    // 右手拖在身后的坡面上，左手张开保持平衡
    _t.set(0.3, gy(0.3, 0.36) + 0.04, 0.36)
    _pole.set(1, 0.2, 0.6)
    rig.armIK(1, _t, _pole)
    rig.armFK(-1, 0.5 + wob * 4, 0.95, 0.5)
  }

  // ───────────────────────── 攀爬 ─────────────────────────

  /** 由岩壁法线求身体该有的朝向（模型空间），攀爬和翻越共用 */
  private updateWall(yaw: number): void {
    const n = this.s.climbNormal
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    let nx = fin(n.x) * cy - fin(n.z) * sy
    let ny = clamp(fin(n.y), -0.72, 0.72)
    let nz = fin(n.x) * sy + fin(n.z) * cy
    const h = Math.hypot(nx, nz)
    if (h < 1e-3) {
      // 法线几乎竖直：沿用现在的朝向
      nx = 0
      nz = 1
    } else {
      const k = Math.sqrt(1 - ny * ny) / h
      nx *= k
      nz *= k
    }
    // 身体的“上”沿着岩面，正面冲着岩壁
    _v.set(-nx, -ny, -nz)
    _v2.copy(UP).addScaledVector(_v, -_v.y)
    setBasis(this.wallQ, _v2, _v)
    this.wallYaw = Math.atan2(nx, nz)
  }

  /** 把身体坐标系贴到岩壁上：绕胶囊中心转，再向岩壁靠拢 */
  private bodyToWall(amount: number, hug: number): void {
    const j = this.skel.joints[J.BODY]
    _qb.identity().slerp(this.wallQ, amount)
    j.quaternion.copy(_qb)
    // 绕 (0, 0.81, 0) 转
    _v.set(0, 0.81, 0)
    _v2.copy(_v).applyQuaternion(_qb)
    j.position.copy(_v).sub(_v2)
    // 斜的岩面：胶囊只有一头贴着岩壁，把身体整个挪过去
    const ny = Math.abs(clamp(fin(this.s.climbNormal.y), -0.72, 0.72))
    _v.set(0, 0, -1).applyQuaternion(_qb)
    j.position.addScaledVector(_v, (0.49 * ny + hug) * amount)
  }

  private poseClimb(): void {
    const rig = this.rig
    const sk = this.skel
    const s = this.s
    const t = this.t
    const ph = this.phase
    const mv = saturate(this.climbMove.x)
    const dir = this.climbDir
    const up = Math.max(0, dir.y)
    const down = Math.max(0, -dir.y)
    const side = dir.x
    const stam = saturate(fin(s.stamina) / Math.max(1, fin(s.staminaMax)))
    // 快没气了：手脚发抖
    const shake = (1 - smoothstep(0.08, 0.3, stam)) * 0.012
    const tr = (k: number) => Math.sin(t * 43 + k * 2.1) * shake + Math.sin(t * 29 + k * 4.7) * shake * 0.6
    const hang = 1 - mv
    const breath = Math.sin(t * 1.7)

    // 纵身一跃：先缩后伸
    const lt = this.leapT
    const coil = lt < 0.5 ? Math.sin(saturate(lt / 0.09) * Math.PI) * (lt < 0.09 ? 1 : 0) : 0
    const ext = lt < 0.5 ? smoothstep(0.06, 0.16, lt) * (1 - smoothstep(0.3, 0.5, lt)) : 0

    // 一圈步态里手脚各走多远
    const Dc = this.climbCycle
    const holdFrac = 0.58
    const A = Math.min((Dc * holdFrac) / 2, 0.2)

    this.bodyToWall(1, 0)
    // 身体的起伏：一拉一送
    const surge = Math.sin(TAU * 2 * ph) * 0.03 * mv
    const swayX = Math.sin(TAU * ph) * (0.035 * (up + down) + 0.02 * Math.abs(side)) * mv
    const hx = swayX + dir.x * surge + side * 0.03 * mv + tr(1)
    const hy = 0.6 - 0.05 * hang + breath * 0.006 * hang + dir.y * surge - 0.07 * coil + 0.05 * ext + tr(2)
    // 挂着不动时胯往外沉；动起来胯贴紧岩壁
    const hz = -0.1 + 0.08 * hang - 0.02 * ext
    const lookSide = this.climbLook.x * hang
    const twist = Math.sin(TAU * ph) * 0.14 * mv * (up + down)
    rig.hips(hx, hy, hz, -0.12 - 0.07 * hang + 0.1 * coil, -twist * 0.6, side * -0.1 * mv + swayX * 1.5)
    rig.rot(J.SPINE, 0.02 - 0.1 * ext, twist * 0.5 + lookSide * 0.15, side * 0.06 * mv)
    rig.rot(J.CHEST, -0.04 - 0.1 * ext, twist * 0.7 + lookSide * 0.2, side * 0.06 * mv)
    // 头：往上爬就仰着看路；往下、往旁边就扭头去看；挂着的时候偶尔回头看风景。
    // 笠檐比胶囊宽，得往后仰一点才不戳进岩壁；但不能仰过头——从背后看，笠会把手全挡住。
    const headPitch = -0.16 * up * mv - 0.12 * hang + 0.12 * down * mv - 0.2 * ext
    const headYaw = -side * 0.5 * mv + lookSide * 0.95
    rig.rot(J.NECK, headPitch * 0.5, headYaw * 0.45 + down * mv * 0.35)
    rig.rot(J.HEAD, headPitch * 0.5 + down * mv * 0.2, headYaw * 0.55 + down * mv * 0.4, lookSide * -0.1)
    rig.rot(J.HAT, -0.2 + 0.08 * Math.abs(lookSide))
    rig.flush()

    // 四肢：对角的一手一脚同时移动
    const limb = (isHand: boolean, sd: Side, out: THREE.Vector3): number => {
      // 左手 + 右脚在前半圈换点，右手 + 左脚在后半圈
      const groupA = isHand ? sd < 0 : sd > 0
      const p = fract(ph + (groupA ? 0 : 0.5) + (isHand ? 0 : 0.06))
      const reachDur = 1 - holdFrac
      let k: number
      let liftAmt = 0
      if (p < reachDur) {
        const u = p / reachDur
        const e = u * u * (3 - 2 * u)
        k = -1 + 2 * e
        liftAmt = Math.sin(u * Math.PI)
      } else {
        const u = (p - reachDur) / holdFrac
        k = 1 - 2 * u
      }
      const base = isHand ? CLIMB_HAND : CLIMB_FOOT
      const amp = (isHand ? A : A * 0.9) * mv
      // 往上爬时手够得更高；横移时手脚向移动方向偏；挂着时手臂伸直
      let x = sd * base.x + dir.x * k * amp + side * 0.05 * mv
      let y = base.y + dir.y * k * amp
      if (isHand) {
        y += 0.1 * hang - 0.05 * down * mv + 0.14 * ext - 0.05 * coil
        x += sd * (-0.03 * hang + 0.02 * ext)
      } else {
        y += -0.04 * hang + 0.05 * coil - 0.12 * ext + 0.03 * up * mv
        x += sd * 0.02 * hang
      }
      x += tr(isHand ? 3 + sd : 6 + sd)
      y += tr(isHand ? 9 + sd : 12 + sd)
      const z = WALL_Z + (isHand ? 0.02 : 0.0) + liftAmt * (isHand ? 0.09 : 0.07) * mv
      sk.point(J.BODY, x, y, z, out)
      return liftAmt * mv
    }
    for (const sd of [-1, 1] as Side[]) {
      limb(true, sd, _t)
      _pole.set(sd * 1, -0.75, 0.35).applyQuaternion(_qb)
      rig.armIK(sd, _t, _pole)
      // 手掌贴在岩面上：手指朝上
      tilt(_q, 0, 0, 0)
      const lf = limb(false, sd, _t)
      _pole.set(sd * 1, 0.25, 0.4).applyQuaternion(_qb)
      // 脚尖抵着岩壁：脚尖朝上
      rig.legIK(sd, _t, _pole, 0, 0, 0, undefined)
      this.footOnWall(sd, _t, lf)
    }
  }

  /** 攀爬时的脚：脚踝离岩面一个脚长，前掌蹬在落点上 */
  private footOnWall(sd: Side, contact: THREE.Vector3, lift: number): void {
    const sk = this.skel
    const rig = this.rig
    // 脚的朝向：脚尖斜向上、略外撇，脚底冲着岩壁
    _q.setFromEuler(_e.set(0.95 - lift * 0.3, -sd * 0.5, 0, 'YXZ')).premultiply(_qb)
    // 落点是前掌，脚踝在它后下方
    _v.set(0, DIM.ankleY * 0.6, 0.085).applyQuaternion(_q).add(contact)
    _pole.set(sd * 1, 0.25, 0.45).applyQuaternion(_qb)
    sk.solveLimb(THIGH(sd), SHIN(sd), DIM.thigh, DIM.shin, _v, _pole)
    sk.joints[SHIN(sd)].updateWorldMatrix(false, false)
    sk.setWorldQuat(FOOT(sd), _q)
    void rig
  }

  // ───────────────────────── 翻上崖顶 ─────────────────────────

  private poseMantle(yaw: number): void {
    const rig = this.rig
    const sk = this.skel
    const s = this.s
    // 翻越结束、控制器把 mantle 归零之后，这个姿势还要淡出一会儿：沿用最后的进度，不然会倒放回崖下
    if (s.move === 'mantle') this.mantleM = Math.max(this.mantleM, saturate(fin(s.mantle)))
    const m = this.mantleM
    // 进入翻越的那一刻，记下崖沿在世界里的位置；之后手一直撑在那儿
    if (!this.mantleHas) {
      this.mantleHas = true
      this.findLedge(yaw)
    }
    // 崖沿在模型空间里的位置
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const dx = this.mantleAnchor.x - s.position.x
    const dz = this.mantleAnchor.z - s.position.z
    const edge = this.edgeM.set(dx * cy - dz * sy, this.mantleAnchor.y - s.position.y, dx * sy + dz * cy)
    // 位置或崖沿算不出来（NaN）就按“崖沿在身前、随进度降到脚下”估一个
    if (!Number.isFinite(edge.x + edge.y + edge.z)) edge.set(0, 1.25 * (1 - m), -0.34)
    edge.y = clamp(edge.y, -0.3, 1.7)
    edge.z = clamp(edge.z, -0.8, 0.8)
    edge.x = clamp(edge.x, -0.5, 0.5)

    // 节奏：0–0.1 手搭上崖沿；0.1–0.5 撑起，胸口压过崖沿；0.4–0.7 右脚跨上去（深蹲上台阶）；
    // 0.6–0.9 左脚跟上；0.72–1 站直。中段整个人跟着崖沿走，而不是跟着胶囊走——
    // 控制器怎么抬胶囊都行，手一直撑在崖沿上，脚一直踩在岩面或崖顶上，不会悬空。
    const press = smoothstep(0.08, 0.5, m)
    const knee = smoothstep(0.38, 0.7, m)
    const knee2 = smoothstep(0.6, 0.9, m)
    const stand = smoothstep(0.72, 1, m)
    // 身体从贴壁转回直立
    const upright = smoothstep(0.12, 0.6, m)
    this.bodyToWall(1 - upright, 0)
    // 面朝岩壁的方向（翻上去之后也保持）
    _q.setFromAxisAngle(UP, this.wallYaw * upright)
    const body = sk.joints[J.BODY]
    body.quaternion.premultiply(_q)

    // 撑起来时上身压到手的上方（约 40°），头抬着看崖顶——不是一头扎下去
    const fold = press * (1 - stand)
    const step = knee * (1 - stand)
    rig.hips(0, lerp(0.6, DIM.hipsY, stand), -0.05 - 0.1 * fold, -0.1 + 0.42 * fold + 0.12 * step, 0.18 * step)
    rig.rot(J.SPINE, 0.2 * fold)
    rig.rot(J.CHEST, 0.12 * fold, -0.1 * step)
    rig.rot(J.NECK, -0.22 * fold - 0.15 * (1 - press))
    rig.rot(J.HEAD, -0.2 * fold - 0.2 * (1 - press))
    rig.rot(J.HAT, -0.15 * (1 - press) - 0.06 * fold)
    rig.flush()

    // 胯在崖沿坐标里走的路线：挂着 → 胸口过崖沿 → 蹲在崖沿上；站起来时交还给胶囊
    const dip = Math.sin(saturate(m / 0.2) * Math.PI) * 0.04
    const hy = edge.y - 0.62 - dip + 0.4 * press + 0.54 * knee
    const hz = edge.z + 0.3 - 0.16 * press - 0.32 * knee
    sk.pos(J.HIPS, _v)
    const follow = 1 - stand
    body.position.y += (hy - _v.y) * follow
    body.position.z += (hz - _v.z) * follow
    rig.flush()

    // 手：撑在崖沿上，快站起来时松开
    const release = smoothstep(0.74, 0.95, m)
    for (const sd of [-1, 1] as Side[]) {
      _t.set(edge.x + sd * 0.2, edge.y + 0.03, edge.z - 0.08)
      // 松手后的落点：自然垂在身侧
      sk.point(J.CHEST, sd * 0.24, -0.25, -0.05, _v)
      _t.lerp(_v, release)
      _pole.set(sd * 1, lerp(-0.6, 0.6, press), 0.6)
      rig.armIK(sd, _t, _pole)
    }
    // 腿：先蹬着岩壁往上蹭；右脚先跨上崖沿，左脚随后；最后都回到胶囊脚下
    for (const sd of [-1, 1] as Side[]) {
      const k = sd > 0 ? knee : knee2
      // 岩壁上的落点：随着身体撑起往上蹭一点
      _v.set(sd * 0.17, edge.y - 0.95 + 0.3 * press + (sd > 0 ? 0.08 : 0), edge.z + 0.02)
      // 崖顶的落点
      _v2.set(sd * 0.1, edge.y, edge.z - (sd > 0 ? 0.12 : 0.04))
      _t.copy(_v).lerp(_v2, k)
      _t.y += Math.sin(k * Math.PI) * 0.14
      _t.z += Math.sin(k * Math.PI) * 0.1
      // 站直：回到胶囊脚下
      _v3.set(sd * 0.1, 0, sd > 0 ? -0.03 : 0.03)
      _t.lerp(_v3, stand)
      _pole.set(sd * lerp(1, 0.25, k), lerp(0.3, 0.5, k), lerp(-0.3, -1, k))
      const toe = lerp(0.9, 0, k)
      rig.legIK(sd, _t, _pole, toe, -sd * lerp(0.5, 0.12, k))
    }
  }

  /** 找崖沿：从头顶前方往下打一条射线，打不到就按经验值估 */
  private findLedge(yaw: number): void {
    const s = this.s
    const n = s.climbNormal
    let nx = fin(n.x)
    let nz = fin(n.z)
    const h = Math.hypot(nx, nz)
    if (h < 1e-3) {
      nx = Math.sin(yaw)
      nz = Math.cos(yaw)
    } else {
      nx /= h
      nz /= h
    }
    const p = s.position
    // 默认：崖沿在脚上方约 1.25 米、身前一个胶囊半径处
    this.mantleAnchor.set(p.x - nx * 0.34, p.y + 1.25, p.z - nz * 0.34)
    const bvh = this.g.world?.collider
    if (!bvh) return
    this.ray.origin.set(p.x - nx * 0.52, p.y + 2.3, p.z - nz * 0.52)
    this.ray.direction.set(0, -1, 0)
    try {
      const hit = bvh.raycastFirst(this.ray, THREE.DoubleSide, 0, 2.6)
      if (hit && hit.point.y > p.y + 0.3 && hit.point.y < p.y + 2.1) this.mantleAnchor.y = hit.point.y
    } catch {
      // 射线查询失败就用默认值
    }
  }

  // ───────────────────────── 滑翔：挂在伞下 ─────────────────────────

  private poseGlide(): void {
    const rig = this.rig
    const t = this.t
    const sp = this.swing.pitch.x
    const sr = this.swing.roll.x
    const fwd = clamp(-this.vm.z / 10, 0, 1.3)
    const sway = Math.sin(t * 2.3)
    const sway2 = Math.sin(t * 1.3 + 1)
    // 整个人像摆锤一样挂在握伞点下面：飞得越快，身子被风往后带得越多（脚在后、头在前）
    const trail = 0.25 * fwd
    tilt(_qb, trail + sp * 0.8, 0, -sr * 0.9)
    const j = this.skel.joints[J.BODY]
    j.quaternion.copy(_qb)
    _v.copy(GLIDE_GRIP)
    _v2.copy(_v).applyQuaternion(_qb)
    j.position.copy(_v).sub(_v2)

    // 一条松松的弧线：胸口向前送，胯往后坠，腿拖在后面
    rig.hips(0, DIM.hipsY, 0.02, -0.16 - 0.06 * fwd, sway2 * 0.05, sr * 0.2)
    rig.rot(J.SPINE, 0.12, -sway2 * 0.03, sr * 0.1)
    rig.rot(J.CHEST, 0.16, 0, sr * 0.1)
    // 仰头看着伞和前路，笠檐让开伞杆
    rig.rot(J.NECK, -0.2 - trail * 0.5, -sr * 0.2)
    rig.rot(J.HEAD, -0.2 - trail * 0.5, -sr * 0.3)
    rig.rot(J.HAT, -0.12)
    rig.flush()
    // 手的默认位置（真正握伞由 Avatar 在伞摆好之后再做一次 IK）
    for (const sd of [-1, 1] as Side[]) {
      _t.set(sd * 0.02, GLIDE_GRIP.y + (sd > 0 ? 0.04 : -0.04), GLIDE_GRIP.z)
      _pole.set(sd * 1, -0.8, 0.3).applyQuaternion(_qb)
      rig.armIK(sd, _t, _pole)
    }
    // 腿：松松地垂着往后拖，一条略屈在前、一条拖得更远，慢慢地交替晃
    this.skel.pos(J.HIPS, _v3)
    this.skel.worldQuat(J.HIPS, _q2)
    for (const sd of [-1, 1] as Side[]) {
      const k = sd * sway
      const lead = sd > 0 ? 1 : 0
      const x = sd * (DIM.hipX + 0.012)
      const z = 0.1 + 0.07 * lead + 0.1 * fwd + k * 0.05 + sp * 0.1
      const y = -0.47 + 0.035 * lead + 0.02 * k
      _t.set(x, y - DIM.ankleY, z).applyQuaternion(_q2).add(_v3)
      _pole.set(sd * 0.18, 0, -1).applyQuaternion(_q2)
      rig.legIK(sd, _t, _pole, -0.75 + 0.1 * k, -sd * 0.1, 0, _q2)
    }
  }

  // ───────────────────────── 游泳：蛙泳，斗笠浮在水面上 ─────────────────────────

  private poseSwim(): void {
    const rig = this.rig
    const sk = this.skel
    const s = this.s
    const t = this.t
    const v = this.speed.x
    const mv = smoothstep(0.3, 1.6, v)
    const ph = fract(this.phase)
    // 一个划水周期：0–0.35 手外划、腿收；0.35–0.6 手收回胸前、腿蹬；0.6–1 伸直滑行
    const pull = smoothstep(0.0, 0.3, ph) * (1 - smoothstep(0.3, 0.55, ph))
    const recover = smoothstep(0.25, 0.5, ph) * (1 - smoothstep(0.5, 0.75, ph))
    const kickLoad = smoothstep(0.05, 0.38, ph) * (1 - smoothstep(0.4, 0.58, ph))
    const kick = smoothstep(0.4, 0.58, ph) * (1 - smoothstep(0.6, 0.95, ph))
    const tread = 1 - mv
    const bobT = Math.sin(t * 2.1)

    // 身体前俯：踩水时近乎直立，游起来放平
    const prone = lerp(0.3, 1.2, mv) - pull * 0.12 * mv
    tilt(_qb, prone, 0, this.leanR.x * 0.5)
    const j = sk.joints[J.BODY]
    j.quaternion.copy(_qb)
    j.position.set(0, 0, 0)
    rig.hips(0, DIM.hipsY, 0, -0.1 * mv)
    rig.rot(J.SPINE, -0.12 * mv)
    rig.rot(J.CHEST, -0.14 * mv - pull * 0.08)
    // 头抬着，露出水面
    rig.rot(J.NECK, -prone * 0.42)
    rig.rot(J.HEAD, -prone * 0.42 + 0.04)
    // 一蹬一送，笠跟着点一下头——水面上看得见的就是这顶笠
    rig.rot(J.HAT, 0.04 + (0.1 * kick - 0.06 * pull) * mv + bobT * 0.02 * tread, 0, Math.sin(t * 1.3) * 0.03 * tread)
    rig.flush()
    // 把头摆到水面上：下巴贴着水，斗笠浮在上面
    const depth = Math.max(0.75, fin(s.waterDepth))
    sk.point(J.HEAD, 0, 0.13, 0, _v)
    j.position.set(0, depth + 0.115 + bobT * 0.02 + (kick * 0.035 - pull * 0.02) * mv - _v.y, -_v.z * 0.75)
    rig.flush()

    for (const sd of [-1, 1] as Side[]) {
      // 手：前伸 → 外划 → 收回胸前；踩水时在身侧画圈
      const sc = Math.sin(t * 3.1 + (sd > 0 ? 0 : 0.6))
      const fx = sd * (0.06 + 0.3 * pull + 0.05 * recover)
      const fy = 1.02 - 0.12 * pull - 0.1 * recover
      const fz = -0.44 + 0.26 * pull + 0.3 * recover
      const tx = sd * (0.3 + 0.08 * sc)
      const ty = 1.0 + 0.03 * Math.cos(t * 3.1)
      const tz = -0.2 - 0.06 * sc
      _t.set(lerp(tx, fx, mv), lerp(ty, fy, mv), lerp(tz, fz, mv))
      sk.point(J.BODY, _t.x, _t.y, _t.z, _t)
      _pole.set(sd * 1, -0.3, 0.5).applyQuaternion(_qb)
      rig.armIK(sd, _t, _pole)
      // 腿：收（膝外张、脚跟靠臀）→ 蹬（向后外侧）→ 并拢
      const eb = Math.sin(t * 3.4 + (sd > 0 ? 0 : Math.PI))
      const lx = sd * (0.1 + 0.16 * kickLoad + 0.12 * kick)
      const ly = 0.2 + 0.24 * kickLoad - 0.02 * kick
      const lz = 0.02 + 0.06 * kickLoad
      const ex = sd * (0.14 + 0.04 * eb)
      const ey = 0.2 + 0.07 * eb
      const ez = 0.02 + 0.05 * Math.cos(t * 3.4 + (sd > 0 ? 0 : Math.PI))
      _t.set(lerp(ex, lx, mv), lerp(ey, ly, mv) - DIM.ankleY * 0, lerp(ez, lz, mv))
      sk.point(J.BODY, _t.x, _t.y, _t.z, _t)
      _pole.set(sd * (0.4 + 0.6 * kickLoad * mv), 0, -1).applyQuaternion(_qb)
      rig.legIK(sd, _t, _pole, -0.5 + 0.7 * kickLoad * mv, -sd * (0.15 + 0.5 * kickLoad * mv), 0, _qb)
    }
  }

  // ───────────────────────── 握伞 ─────────────────────────

  /**
   * 伞摆好之后调用：把手放到伞柄上。grip 是握点、axis 是伞杆方向（模型空间），
   * wR / wL 是右手、左手握上去的程度。会更新骨架的世界矩阵。
   */
  gripHands(grip: THREE.Vector3, axis: THREE.Vector3, wR: number, wL: number): void {
    const rig = this.rig
    const sk = this.skel
    if (wR <= 0.002 && wL <= 0.002) return
    for (const sd of [1, -1] as Side[]) {
      const w = sd > 0 ? wR : wL
      if (w <= 0.002) continue
      rig.handPos(sd, _v)
      // 右手在上，左手在下
      _v2.copy(grip).addScaledVector(axis, sd > 0 ? 0.04 : -0.045)
      // 手从原来的位置走到握点：直线走会擦着肩膀过去，肘部跟着乱翻；
      // 所以走一条往外鼓的弧，弧顶离肩至少 0.32 m
      if (w < 1) {
        const sh = sk.pos(ARM(sd), _v3)
        _t.copy(_v).add(_v2).multiplyScalar(0.5)
        const d = _t.sub(sh)
        d.x += sd * 0.12
        const l = d.length()
        d.multiplyScalar(Math.max(l, 0.32) / Math.max(l, 1e-4))
        // 二次贝塞尔的控制点：让曲线在 w = 0.5 时正好经过弧顶
        const c = d.add(sh).multiplyScalar(2).addScaledVector(_v, -0.5).addScaledVector(_v2, -0.5)
        const u = 1 - w
        _v.multiplyScalar(u * u).addScaledVector(c, 2 * u * w).addScaledVector(_v2, w * w)
      } else _v.copy(_v2)
      _pole.set(sd * 1, -0.9, 0.5)
      const upQ = _q.copy(sk.joints[ARM(sd)].quaternion)
      const foQ = _q2.copy(sk.joints[FORE(sd)].quaternion)
      rig.armIK(sd, _v, _pole)
      if (w < 1) {
        const k = 1 - smoothstep(0, 0.5, w)
        sk.joints[ARM(sd)].quaternion.slerp(upQ, k)
        sk.joints[FORE(sd)].quaternion.slerp(foQ, k)
      }
    }
    sk.updateWorld()
  }
}

const _e = new THREE.Euler()

function fin(x: number): number {
  return Number.isFinite(x) ? x : 0
}

// 这些关节编号在本文件里只通过 rig 的小工具间接用到
void HAND
void FORE
