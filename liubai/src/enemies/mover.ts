// 疵的移动：EnemyMover 的实现，一个精简的“胶囊 + 探地射线”。
//
//   · 水平：大脑在 fixedUpdate 里 moveToward / flowToPlayer（可以调几次，位移累加），击退 impulse、彼此推开 nudge
//     也记进去；settle（enemies 系统在大脑的 fixedUpdate 之后调）一次结算。
//   · 挡：离墙近（可走格的 clear 小于半径 + 0.8 米，或在格外）才做一次胶囊推出（只推水平，Queries.capsule 的 flat）。
//     胶囊从脚上 stepUp 起，所以脚下的坡、矮石不算墙。
//   · 坎：新位置脚下的地比现在高出 stepUp（0.45 米）以上 → 上不去：试着只走 x、只走 z（顺着坎滑），都不行就不动。
//   · 水：疵不下水。新位置有水（可走格里的 WATER，格外问 waterLevelAt）同样不走。
//   · 贴地：在可走格里、脚下只有地形的格直接取 heightAt（便宜）；格外、台面（桥、栈道）、近处有石头的格打一根
//     竖向射线到碰撞 BVH（所以栈道、桥面、白盒擂台上都站得住）。往下落差 ≤ 0.5 米的贴着走，更大的就掉下去（重力 24）。
//   · 睡：不动、没有击退、站在地上，而且没人挪过它：这一步什么都不查（远处发呆的疵不花钱）。
// 流场：flowToPlayer 先看到主角的直线走不走得通（nav.clearLine），通就走直线；不通走流场（nav.flowDir）；都没有就直线。

import * as THREE from 'three'
import type { EnemyMover, Game } from '../core/types'
import { Queries } from '../player/controller'
import { clearLine, flowDir, gridAt, NAV } from './nav'

const GRAVITY = 24
/** 往下探多远（米） */
const PROBE_DOWN = 6
/** 脚底以上多高开始探 */
const PROBE_UP = 0.6
/** 击退速度的衰减（1/秒） */
const KICK_DRAG = 6
/** 往下贴地的最大落差（米/步）：更大就离地掉下去 */
const SNAP_DOWN = 0.5

export interface MoverSize {
  radius: number
  height: number
  /** 迈得上的坎（米），默认 0.45 */
  stepUp?: number
}

export class Mover implements EnemyMover {
  readonly pos: THREE.Vector3
  readonly vel = new THREE.Vector3()
  yaw: number
  grounded = true
  radius = 0.4
  height = 1.2
  stepUp = 0.45
  /** 脚下地面的法线（地形或台面） */
  readonly groundN = new THREE.Vector3(0, 1, 0)
  /** 这一步被墙、坎、水挡了（大脑据此换方向、绕圈） */
  blocked = false

  private g: Game
  private q = new Queries()
  private kick = new THREE.Vector3()
  private vy = 0
  private dir = new THREE.Vector3()
  private want = new THREE.Vector3()
  private tmp = new THREE.Vector3()
  private last = new THREE.Vector3()
  private asleep = false
  /** 走不动的累计（秒）；超过 0.3 秒就侧着让一步 */
  private stuckT = 0
  /** 侧让还剩几秒、往哪边（1 左、-1 右，每次换边） */
  private sideT = 0
  private sideSign = 1

  constructor(g: Game, home: THREE.Vector3, yaw: number) {
    this.g = g
    this.pos = home.clone()
    this.yaw = yaw
    this.pos.y = this.groundAt(this.pos.x, this.pos.z, this.pos.y)
    this.last.copy(this.pos)
  }

  /** 大脑在生成时设自己的身量 */
  configure(s: MoverSize): this {
    this.radius = s.radius
    this.height = s.height
    if (s.stepUp !== undefined) this.stepUp = s.stepUp
    return this
  }

  moveToward(target: THREE.Vector3, speed: number, dt: number): void {
    const dx = target.x - this.pos.x
    const dz = target.z - this.pos.z
    const d = Math.hypot(dx, dz)
    if (d < 1e-3 || !(dt > 0) || !(speed > 0)) return
    const step = Math.min(d, speed * dt)
    this.yaw = Math.atan2(-dx, -dz)
    this.addWant((dx / d) * step, (dz / d) * step)
  }

  /** 记进这一步的位移；正在侧让时把方向往旁边拧（大半往旁边、小半往前） */
  private addWant(x: number, z: number): void {
    if (this.sideT > 0) {
      const sx = -z * this.sideSign
      const sz = x * this.sideSign
      x = sx * 0.85 + x * 0.3
      z = sz * 0.85 + z * 0.3
    }
    this.want.x += x
    this.want.z += z
  }

  /** 朝一个水平方向走（单位向量） */
  moveDir(dx: number, dz: number, speed: number, dt: number): void {
    if (!(dt > 0) || !(speed > 0)) return
    const l = Math.hypot(dx, dz)
    if (l < 1e-6) return
    this.yaw = Math.atan2(-dx, -dz)
    this.addWant((dx / l) * speed * dt, (dz / l) * speed * dt)
  }

  /**
   * 朝 target 走，绕开挡着的东西：直线走得通就走直线，否则走流场（流场只朝主角，target 是主角时才用），
   * 都不行就直线（让 settle 去挡）。返回实际走的方向写进 out（可省）。
   */
  seek(target: THREE.Vector3, speed: number, dt: number, useFlow = true): void {
    const p = this.pos
    if (useFlow && !clearLine(p.x, p.z, target.x, target.z, this.radius) && flowDir(p.x, p.z, this.dir)) {
      this.moveDir(this.dir.x, this.dir.z, speed, dt)
      return
    }
    this.moveToward(target, speed, dt)
  }

  flowToPlayer(speed: number, dt: number): void {
    const p = this.g.player?.state.position
    if (!p) return
    this.seek(p, speed, dt, true)
  }

  impulse(v: THREE.Vector3): void {
    this.kick.x += v.x
    this.kick.z += v.z
    if (v.y > 0) {
      this.vy = Math.max(this.vy, v.y)
      this.grounded = false
    }
    this.asleep = false
  }

  /** 彼此推开、躲开主角（enemies 系统调）：直接记进这一步的位移，照样过墙、坎的检查 */
  nudge(dx: number, dz: number): void {
    this.want.x += dx
    this.want.z += dz
  }

  /** 每个物理子步的最后（enemies 系统在大脑的 fixedUpdate 之后调）：结算位移、挡墙、上坎、贴地、重力 */
  settle(dt: number): void {
    if (!(dt > 0)) return
    const p = this.pos
    // 有人直接改过位置（reset、传送）：醒来重新贴地
    if (p.x !== this.last.x || p.y !== this.last.y || p.z !== this.last.z) this.asleep = false
    let dx = this.want.x
    let dz = this.want.z
    const wx = dx
    const wz = dz
    this.want.set(0, 0, 0)
    if (this.sideT > 0) this.sideT = Math.max(0, this.sideT - dt)
    if (this.kick.x * this.kick.x + this.kick.z * this.kick.z > 1e-6) {
      dx += this.kick.x * dt
      dz += this.kick.z * dt
      this.kick.multiplyScalar(Math.exp(-KICK_DRAG * dt))
    } else this.kick.set(0, 0, 0)
    const moving = dx * dx + dz * dz > 1e-12
    if (!moving && this.grounded && this.vy === 0 && this.asleep) {
      this.vel.set(0, 0, 0)
      return
    }
    const ox = p.x
    const oz = p.z
    this.blocked = false
    let ground: number
    if (moving) {
      let r = this.tryStep(p.x + dx, p.z + dz)
      if (Number.isNaN(r)) {
        // 顺着挡住的东西滑：先试位移大的那一轴，再试另一轴
        this.blocked = true
        const xFirst = Math.abs(dx) >= Math.abs(dz)
        if (xFirst && Math.abs(dx) > 1e-6) r = this.tryStep(p.x + dx, p.z)
        if (Number.isNaN(r) && Math.abs(dz) > 1e-6) r = this.tryStep(p.x, p.z + dz)
        if (Number.isNaN(r) && !xFirst && Math.abs(dx) > 1e-6) r = this.tryStep(p.x + dx, p.z)
      }
      if (!Number.isNaN(r)) {
        // tryStep 可能把位置推出墙外了
        p.x = this.pushedX
        p.z = this.pushedZ
        ground = r
      } else ground = this.groundAt(p.x, p.z, p.y)
    } else ground = this.groundAt(p.x, p.z, p.y)

    // 竖直：贴地或下落
    if (this.grounded && this.vy <= 0 && ground >= p.y - SNAP_DOWN) {
      p.y = ground
      this.vy = 0
    } else {
      this.vy -= GRAVITY * dt
      p.y += this.vy * dt
      if (p.y <= ground) {
        p.y = ground
        this.vy = 0
        this.grounded = true
      } else this.grounded = false
    }
    // 想走却几乎没走出去（被树干、墙角顶住）：也算挡住；顶住超过 0.3 秒就侧着让一步
    const w2 = wx * wx + wz * wz
    if (w2 > 1e-8) {
      const prog = ((p.x - ox) * wx + (p.z - oz) * wz) / w2
      if (prog < 0.35) this.blocked = true
      if (this.blocked) this.stuckT += dt
      else this.stuckT = Math.max(0, this.stuckT - dt * 2)
      if (this.stuckT > 0.3 && this.sideT <= 0) {
        this.stuckT = 0
        this.sideT = 0.5
        this.sideSign = -this.sideSign
      }
    } else this.stuckT = 0
    this.vel.set((p.x - ox) / dt, this.vy, (p.z - oz) / dt)
    this.asleep = !moving && this.grounded && this.vy === 0
    this.last.copy(p)
  }

  /** tryStep 推出墙之后的位置 */
  private pushedX = 0
  private pushedZ = 0

  /** 试着走到 (x, z)：返回那里的地面高度；走不了（坎、水）返回 NaN。推出墙后的位置在 pushedX / pushedZ */
  private tryStep(x: number, z: number): number {
    const p = this.pos
    const G = gridAt(x, z)
    let i = G ? G.index(x, z) : -1
    if (G && i >= 0 && G.flag[i] & NAV.WATER) return NaN
    // 墙：离挡格近、或在格外，做一次胶囊推出（只推水平）
    const near = !G || i < 0 || G.clear[i] < this.radius + 0.8
    if (near && this.g.world.collider) {
      this.q.bvh = this.g.world.collider
      this.tmp.set(x, p.y, z)
      this.q.capsule(this.tmp, this.stepUp, Math.max(this.stepUp + 0.05, this.height), this.radius, true, null)
      x = this.tmp.x
      z = this.tmp.z
      i = G ? G.index(x, z) : -1
    }
    const gy = this.groundAt(x, z, p.y)
    if (this.grounded && gy > p.y + this.stepUp) return NaN
    if (!G || i < 0) {
      const wl = this.g.world.waterLevelAt(x, z)
      if (wl > gy + 0.1) return NaN
    }
    this.pushedX = x
    this.pushedZ = z
    return gy
  }

  /** 脚下的地：格里只有地形的格用 heightAt；别处往下打射线到碰撞 BVH，打不到用地形高度 */
  groundAt(x: number, z: number, yHint: number): number {
    const W = this.g.world
    const G = gridAt(x, z)
    let top = NaN
    if (G) {
      const i = G.index(x, z)
      if (i >= 0 && !(G.flag[i] & (NAV.DECK | NAV.PROP))) {
        W.normalAt(x, z, this.groundN)
        return W.heightAt(x, z)
      }
      // 台面格：头顶空得下身子（高桥底下）就从身子这儿往下探；否则从台面上方探（矮台子：探到台面，坎的检查才拦得住）
      if (i >= 0 && G.flag[i] & NAV.DECK) {
        const f = G.floor[i]
        top = f - yHint > this.height + 0.6 ? yHint + this.stepUp + 0.1 : Math.max(yHint, f) + PROBE_UP
      }
    }
    const h = W.heightAt(x, z)
    const bvh = W.collider
    if (bvh) {
      this.q.bvh = bvh
      if (Number.isNaN(top)) top = Math.max(yHint, h) + PROBE_UP
      if (this.q.raycast(x, top, z, 0, -1, 0, top - Math.min(yHint, h) + PROBE_DOWN, true)) {
        this.groundN.copy(this.q.hitNormal)
        return this.q.hitPoint.y
      }
    }
    W.normalAt(x, z, this.groundN)
    return h
  }
}

/** 旧名字（最早的空壳叫 ShellMover）：按这个名字引用的地方照样能用 */
export { Mover as ShellMover }

export function createMover(g: Game, home: THREE.Vector3, yaw: number): Mover {
  return new Mover(g, home, yaw)
}
