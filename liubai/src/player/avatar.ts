// 旅人：卷首那个被画师点在画里的小人，也是玩家的身体。
// 造型、骨架、布料、动画分别在 avatar/ 目录下；这里把它们装到一起，每帧由 PlayerState 驱动。
//
// 一帧的顺序：动画摆好骨架 → 摆伞、手握上伞柄 → 布料跟着骨架走一步 → 把骨骼矩阵交给着色器。

import * as THREE from 'three'
import { approach, clamp, saturate, smoothstep } from '../core/math'
import type { Game, PlayerState } from '../core/types'
import { Animator, GLIDE_GRIP, type OverlayFn } from './avatar/anim'
import { buildBody } from './avatar/body'
import { Cloth, type ClothEnv } from './avatar/cloth'
import { J } from './avatar/consts'
import { makeBodyMaterial } from './avatar/material'
import { BodyFx } from './avatar/fx'
import { Spring } from './avatar/rig'
import { setBasis, Skeleton } from './avatar/skeleton'
import { UMB, Umbrella } from './avatar/umbrella'

const _v = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _d = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _front = new THREE.Vector3(0, 0, -1)
const _wind = new THREE.Vector3()

/** 伞背在身后时：握点在胸腔坐标里的位置，和伞杆（柄 → 伞顶）的方向 */
const STOW_GRIP = new THREE.Vector3(0.2, 0.3, 0.14)
const STOW_DIR = new THREE.Vector3(-0.47, -0.875, 0.085).normalize()
/** 撑开后伞比收着时大一圈（背在身后不能太长，撑开又要罩得住人、远看醒目） */
const OPEN_SCALE = 1.17
/** 抽伞时握点走过的两个控制点：从右肩外侧绕过笠檐 */
const SWING_C1 = new THREE.Vector3(0.5, 1.4, 0.12)
const SWING_C2 = new THREE.Vector3(0.4, 1.5, -0.32)
/** 抽伞途中伞杆大致的指向：伞顶朝右后上方甩开 */
const SWING_DIR = new THREE.Vector3(0.8, 0.3, 0.5).normalize()

export class Avatar {
  readonly root = new THREE.Group()
  private g: Game
  private s: PlayerState
  private skel = new Skeleton()
  private anim: Animator
  private bodyMat: ReturnType<typeof makeBodyMaterial>
  private cloth: Cloth
  private clothEnv: ClothEnv = { air: new THREE.Vector3(), gravity: new THREE.Vector3(0, -12, 0), dYaw: 0, floor: true, time: 0 }
  private umbrella = new Umbrella()
  /** 抽伞、撑伞的进度 0..1：跟着 state.glide 走，但不会瞬间跳变 */
  private deploy = 0
  /** 正在收伞 */
  private closing = false
  private openS = new Spring(0)
  private stowP = new Spring(0)
  private stowR = new Spring(0)
  private prevYaw = 0
  private prevPos = new THREE.Vector3()
  private prevVel = new THREE.Vector3()
  private accel = new THREE.Vector3()
  private started = false
  private grip = new THREE.Vector3()
  private axis = new THREE.Vector3(0, 1, 0)
  private fx = new BodyFx()
  private time = 0
  private lastPuff = -9
  private prevLanding = 0
  private rippleT = 0
  /** 上一笔水痕之后游了多远 */
  private wakeD = 0
  private prevStroke = 0
  /** 这一趟下水最深到过哪儿 */
  private soaked = 0
  private lastDrip = -9
  /** 出水后袍摆还要滴答多久 */
  private drip = 0

  constructor(g: Game, state: PlayerState) {
    this.g = g
    this.s = state
    this.root.name = 'avatar'
    this.anim = new Animator(g, state, this.skel)
    this.bodyMat = makeBodyMaterial(this.skel.boneData)
    const body = new THREE.Mesh(buildBody(this.skel), this.bodyMat)
    body.frustumCulled = false
    body.name = 'avatar-body'
    this.cloth = new Cloth(this.skel, this.bodyMat)
    this.root.add(body, this.cloth.mesh, this.umbrella.mesh, this.fx.mesh)
    this.root.userData.avatar = this

    // 从高处落地：脚下晕开一团墨（平地上跳一下不算）
    g.events.on('player:land', (e) => {
      const v = Number.isFinite(e.speed) ? e.speed : 0
      if (v > 10) this.puff(e.pos, (v - 10) / 12)
    })
    g.events.on('water:exit', () => this.leaveWater())
    g.events.on('water:enter', (e) => {
      const v = Number.isFinite(e.speed) ? e.speed : 0
      if (v > 5 && Number.isFinite(e.pos.x + e.pos.y + e.pos.z)) {
        _v.set(0, Math.min(v, 20) * 0.1, 0)
        this.fx.drops(e.pos, _v, 6 + Math.round(Math.min(8, v - 5)), 1.6, e.pos.y, -0.1, 0.25)
      }
    })
  }

  update(dt: number): void {
    const s = this.s
    const yaw = Number.isFinite(s.yaw) ? s.yaw : 0
    if (Number.isFinite(s.position.x + s.position.y + s.position.z)) this.root.position.copy(s.position)
    this.root.rotation.y = yaw

    // 瞬移：布料和弹簧不该被甩出去
    const jump = this.root.position.distanceTo(this.prevPos)
    if (!this.started || jump > 4) {
      this.cloth.reset()
      this.prevVel.set(clamp(s.velocity.x || 0, -40, 40), clamp(s.velocity.y || 0, -40, 40), clamp(s.velocity.z || 0, -40, 40))
      this.accel.set(0, 0, 0)
      this.prevYaw = yaw
      this.started = true
    }
    this.prevPos.copy(this.root.position)

    // ── 姿势 ──
    const want = saturate(Number.isFinite(s.glide) ? s.glide : 0)
    this.closing = want < this.deploy
    // 收伞比撑伞慢一点：先“啪”地合拢，再背回身后
    // 最后一小段（伞已背好、手从伞柄上放下来）放慢，免得手一下子甩回去
    this.deploy = approach(this.deploy, want, dt / (this.closing ? (this.deploy < 0.26 ? 0.75 : 0.42) : 0.36))
    this.anim.deploy = this.deploy
    this.anim.update(dt)

    // ── 伞 ──
    this.placeUmbrella(dt, yaw)

    // ── 布料 ──
    const env = this.clothEnv
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const vx = clamp(s.velocity.x || 0, -40, 40)
    const vy = clamp(s.velocity.y || 0, -40, 40)
    const vz = clamp(s.velocity.z || 0, -40, 40)
    if (dt > 0) {
      _v.set(clamp((vx - this.prevVel.x) / dt, -30, 30), clamp((vy - this.prevVel.y) / dt, -30, 30), clamp((vz - this.prevVel.z) / dt, -30, 30))
      // 加速度抖得厉害，略平滑一下
      this.accel.lerp(_v, 1 - Math.exp(-30 * dt))
      if (!Number.isFinite(this.accel.x + this.accel.y + this.accel.z)) this.accel.set(0, 0, 0)
      this.prevVel.set(vx, vy, vz)
    }
    const swim = this.anim.out.swim
    this.g.env?.windAt(this.root.position, _wind)
    if (!Number.isFinite(_wind.x + _wind.y + _wind.z)) _wind.set(0, 0, 0)
    // 迎面的风 = 真实的风 − 自己的速度；水里没有风
    const ax = (_wind.x - vx) * (1 - swim)
    const ay = (_wind.y - vy) * (1 - swim)
    const az = (_wind.z - vz) * (1 - swim)
    env.air.set(ax * cy - az * sy, ay, ax * sy + az * cy)
    // 等效重力：加速时布往后甩，自由下落时布失重
    const k = 0.5
    const gx = -this.accel.x * k
    const gz = -this.accel.z * k
    env.gravity.set(gx * cy - gz * sy, -12 * (1 - 0.92 * swim) - this.accel.y * k, gx * sy + gz * cy)
    let dyaw = yaw - this.prevYaw
    if (dyaw > Math.PI) dyaw -= Math.PI * 2
    if (dyaw < -Math.PI) dyaw += Math.PI * 2
    this.prevYaw = yaw
    env.dYaw = dyaw
    env.floor = s.move === 'ground' || s.move === 'slide' || s.move === 'still'
    env.time += dt
    this.cloth.step(dt, env)

    this.updateFx(dt)

    // 葫芦跟着摆锤晃
    setBasis(_q, _v.copy(this.cloth.gourdDir).multiplyScalar(-1), _front)
    this.skel.setWorldQuat(J.GOURD, _q)

    this.skel.updateBones()
    const airSpeed = env.air.length()
    const flare = clamp(airSpeed / 16, 0, 1) * 0.7
    const us = this.bodyMat.uniforms.uSleeve.value
    us[0].set(this.cloth.sleeveDir[0].x, this.cloth.sleeveDir[0].y, this.cloth.sleeveDir[0].z, flare)
    us[1].set(this.cloth.sleeveDir[1].x, this.cloth.sleeveDir[1].y, this.cloth.sleeveDir[1].z, flare)
    this.bodyMat.uniforms.uFlutter.value = smoothstep(2, 11, airSpeed)
  }

  /** 叠加姿势槽（见 anim.ts 的 OverlayFn） */
  overlay(name: string, fn: OverlayFn | null): void {
    this.anim.setOverlay(name, fn)
  }

  /** 发呆时头往这一点看（世界坐标）；null 取消 */
  lookHint(p: THREE.Vector3 | null): void {
    this.anim.setLookHint(p)
  }

  /** 关节 i 在这一帧最终姿势下的世界矩阵 */
  joint(i: number, out: THREE.Matrix4): THREE.Matrix4 {
    const j = this.skel.joints[i]
    if (!j) return out.identity()
    this.root.updateMatrix()
    return out.multiplyMatrices(this.root.matrix, j.matrixWorld)
  }

  private puff(at: THREE.Vector3, strength: number): void {
    if (this.time - this.lastPuff < 0.4 || !Number.isFinite(at.x + at.y + at.z)) return
    this.lastPuff = this.time
    this.fx.puff(at, strength)
  }

  private leaveWater(): void {
    if (this.time - this.lastDrip < 0.5) return
    this.lastDrip = this.time
    const s = this.s
    if (!Number.isFinite(s.position.x + s.position.y + s.position.z)) return
    this.fx.drops(s.position, s.velocity, 8, 0.9, s.position.y)
    this.drip = 1.5
  }

  /** 特效：落地的墨、出水的水滴。事件之外再按状态自己判断一次，控制器漏发事件也不会少 */
  private updateFx(dt: number): void {
    const s = this.s
    this.time += dt
    const landing = Number.isFinite(s.landing) ? s.landing : 0
    if (landing >= 0.4 && this.prevLanding < 0.4) this.puff(s.position, (landing - 0.4) / 0.6)
    this.prevLanding = landing
    const depth = Number.isFinite(s.waterDepth) ? s.waterDepth : 0
    // 记下这一趟下水最深到哪儿：慢慢走上岸也算出水
    if (depth > 0.02) this.soaked = Math.max(this.soaked, depth)
    else if (this.soaked > 0.45) {
      this.soaked = 0
      this.leaveWater()
    } else this.soaked = 0
    // 游水：每蹬一下，头前漾开一圈水纹；踩水时隔一会儿一圈
    if (s.move === 'swim' && depth > 0.3 && dt > 0) {
      const ph = this.anim.phaseNow + 0.55
      const moving = Math.hypot(s.velocity.x || 0, s.velocity.z || 0) > 0.6
      this.rippleT -= dt
      const stroke = moving && Math.floor(ph) !== Math.floor(this.prevStroke)
      if (stroke || (!moving && this.rippleT <= 0)) {
        this.rippleT = 1.3
        const yaw = Number.isFinite(s.yaw) ? s.yaw : 0
        _v.set(s.position.x - Math.sin(yaw) * 0.3, s.position.y + depth, s.position.z - Math.cos(yaw) * 0.3)
        this.fx.ripple(_v, moving ? 1.15 : 0.85)
      }
      this.prevStroke = ph
      // 游起来身后拖一道人字水痕：按游过的距离放笔，快慢都一样密
      const hv = Math.min(8, Math.hypot(s.velocity.x || 0, s.velocity.z || 0))
      this.wakeD += hv * dt
      if (hv > 0.6 && this.wakeD > 0.26) {
        this.wakeD = 0
        _v.set(s.position.x, s.position.y + depth, s.position.z)
        this.fx.wake(_v, Math.atan2(-(s.velocity.x || 0), -(s.velocity.z || 0)), hv)
      }
    } else this.prevStroke = this.anim.phaseNow + 0.55

    // 出水之后：袍摆、袖口还滴几滴
    if (this.drip > 0 && dt > 0) {
      const before = this.drip
      this.drip -= dt
      const every = 0.11 + (1.5 - before) * 0.06
      if (Math.floor(before / every) !== Math.floor(Math.max(0, this.drip) / every) && depth <= 0.02) {
        _v.set(0, 0, 0)
        this.fx.drops(s.position, _v, 1, 0.12, s.position.y, 0.22, 0.75)
      }
    }
    this.fx.update(dt)
  }

  /** 伞的位置：背在身后 → 从右肩抽出 → 举到身前撑开 */
  private placeUmbrella(dt: number, _yaw: number): void {
    const sk = this.skel
    const dep = this.deploy
    // 先伸手够到肩后的伞柄（dep 0 → 0.28），够到了伞才动；收伞时反过来，伞背好了手才放下
    const mv = smoothstep(0.24, 0.7, dep)
    const move = mv * mv * (3 - 2 * mv)
    // 背着的时候随步子轻轻颠
    const acc = this.accel
    this.stowP.step(clamp(-acc.y * 0.004, -0.12, 0.12), dt, 14, 0.25)
    this.stowR.step(clamp(this.anim.out.land * 0.1, -0.1, 0.1), dt, 12, 0.3)

    // 背在身后的握点与方向（模型空间）
    const chest = sk.joints[J.CHEST].matrixWorld
    const gS = _a.copy(STOW_GRIP).applyMatrix4(chest)
    const dS = _b.copy(STOW_DIR)
    dS.x += this.stowR.x
    dS.z += this.stowP.x
    dS.transformDirection(chest)
    // 撑开时：握点固定在身前，伞杆略向前倾，转弯时向内侧倾
    const turn = clamp(this.s.turnRate || 0, -4, 4)
    const gF = _c.copy(GLIDE_GRIP)
    const dF = _d.set(-turn * 0.1 - this.anim.swing.roll.x * 0.25, 1, -0.16 + this.anim.swing.pitch.x * 0.2).normalize()

    if (move <= 0) {
      this.grip.copy(gS)
      this.axis.copy(dS)
    } else if (move >= 1) {
      this.grip.copy(gF)
      this.axis.copy(dF)
    } else {
      // 握点走一条绕过笠檐的弧线
      const t = move
      const u = 1 - t
      this.grip
        .set(0, 0, 0)
        .addScaledVector(gS, u * u * u)
        .addScaledVector(SWING_C1, 3 * u * u * t)
        .addScaledVector(SWING_C2, 3 * u * t * t)
        .addScaledVector(gF, t * t * t)
      // 伞杆的方向在球面上走二次曲线：先向外甩开，再竖起来
      slerpDir(_v, dS, SWING_DIR, t)
      slerpDir(_v2, SWING_DIR, dF, t)
      slerpDir(this.axis, _v, _v2, t)
    }
    // 伞面：“嘭”地绷开，略微过头再收回来；收的时候先合拢伞面，合好了再往回背
    const openTarget = this.closing ? smoothstep(0.74, 0.97, dep) : smoothstep(0.48, 0.85, dep)
    this.openS.step(openTarget, dt, openTarget > this.openS.x ? 30 : 34, openTarget > this.openS.x ? 0.42 : 1)
    this.umbrella.open = this.openS.x

    setBasis(_q, this.axis, _front)
    const scale = 1 + (OPEN_SCALE - 1) * smoothstep(0.1, 1, this.openS.x)
    const m = this.umbrella.mesh.matrix
    const off = UMB.grip * scale
    m.compose(_v.set(this.grip.x - this.axis.x * off, this.grip.y - this.axis.y * off, this.grip.z - this.axis.z * off), _q, _v2.set(scale, scale, scale))
    this.umbrella.mesh.matrixWorldNeedsUpdate = true

    const v = this.s.velocity
    const air = Math.min(1.5, Math.hypot(v.x || 0, v.y || 0, v.z || 0) / 11)
    this.umbrella.billow = air * saturate(this.openS.x)

    // 手握上去：右手先，左手后
    // 收伞时左手先松开、慢慢放下；右手一直握到伞背好
    const wL = this.closing ? smoothstep(0.3, 0.9, dep) : smoothstep(0.5, 0.8, dep)
    this.anim.gripHands(this.grip, this.axis, smoothstep(0, this.closing ? 0.24 : 0.28, dep), wL)
  }
}

/** 单位向量之间的球面插值 */
function slerpDir(out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const d = clamp(a.dot(b), -1, 1)
  const th = Math.acos(d)
  if (th < 1e-4) return out.copy(a).lerp(b, t).normalize()
  const s = Math.sin(th)
  if (s < 1e-4) return out.copy(a).lerp(b, t).normalize()
  const ka = Math.sin((1 - t) * th) / s
  const kb = Math.sin(t * th) / s
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb).normalize()
}
