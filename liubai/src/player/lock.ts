// 锁定：选目标、甩镜头换目标、自动解锁。由 camera.ts 每帧调用；g.combat.lock 只有这里写。
//
// 选目标：有疵就锁（R、鼠标中键、R3）。离主角 LOCK_RANGE 以内、看得见的疵里，挑“离画面正中最近、又不太远”的那只——
// 角度是主要的（你朝哪儿看就是想打哪只），远近其次；看不见的（隔着墙、岩）只有在一只看得见的都没有时才挑；
// 已经褪成炭稿（墨尽、等着点化）的排在最后。Boss 那样的大块头远一点也锁得到。
//
// 换目标：锁着时鼠标、右摇杆不再转镜头，横着“甩”一下才算数——往那一侧换到画面上最近的下一只。
// 甩：横向转动量的漏积分（时间常数 0.15 秒）超过阈值（手柄 FLICK_PAD、鼠标 FLICK_MOUSE）就换，之后要回落到
// 阈值的三分之一以下、且过了 FLICK_COOL 才能再换（摇杆推着不放不会连换）。慢慢挪鼠标攒不到阈值。
//
// 自动解锁：离主角 30 米以外；或者从镜头看过去被挡住（三个点都挡住）累计 1.5 秒（看得见了就清零）；
// 下水、上船、坐下（carry）也解开。目标没了（点化、收稿、被注销）：附近还有疵就换到下一只，没有就解开。
// 过场里（镜头被接管、或 interact.busy）不处理按键，计时也停：过场结束后锁定照旧。
//
// 时间一律用 g.pace.realDt（顿的时候甩镜头照样算数），harness 里就是每一步的 dt，结果确定。

import * as THREE from 'three'
import type { Combatant, Game, PlayerState } from '../core/types'
import { Queries } from './controller'

/** 按锁定键时，多远以内的疵锁得到（米）；大块头（Boss）另算 */
export const LOCK_RANGE = 22
const LOCK_RANGE_BIG = 30
/** 离主角这么远就自动解开（米） */
export const LOCK_BREAK = 30
/** 被挡住累计这么久就自动解开（秒） */
export const LOCK_HIDDEN = 1.5
/** 目标没了以后，这么近还有疵就换过去（米） */
const HANDOFF_RANGE = 14
/**
 * 甩镜头：漏积分的阈值（弧度）——右摇杆推一下就到（满推 0.03 秒，推三成多一点要 0.15 秒）；
 * 鼠标高一些（默认灵敏度下约 50 像素一甩）：手搭在鼠标上总在动，小挪一下不该换目标。
 * 回落到阈值的这么多倍以下才算松开；两次换之间至少隔多久（秒）；积分的时间常数（秒）
 */
const FLICK_PAD = 0.075
const FLICK_MOUSE = 0.12
const FLICK_REARM = 1 / 3
const FLICK_COOL = 0.28
const FLICK_TAU = 0.15
/** 算“大块头”（双框、远一点也锁得到）的身高（米） */
export const BIG_HEIGHT = 2.4

/**
 * 锁定点：平常就是 c.lockPoint；刚生成、还没更新过一次的（lockPoint 还在原点之类，离身子太远）用身高的六成处代替，
 * 免得镜头第一帧看向地底下再慢慢抬回来
 */
export function lockPointOf(c: Combatant, out: THREE.Vector3): THREE.Vector3 {
  const L = c.lockPoint
  const P = c.pos
  const r = c.height + c.radius + 1.5
  if (Math.abs(L.x - P.x) > r || Math.abs(L.y - P.y) > r || Math.abs(L.z - P.z) > r) return out.set(P.x, P.y + c.height * 0.6, P.z)
  return out.copy(L)
}

/** 大块头：Boss（墨猪）那样的 */
export function isBig(c: Combatant): boolean {
  return c.height >= BIG_HEIGHT || c.kind === 'mozhu'
}

export class LockOn {
  /** 锁着的目标（没有为 null）。g.combat.lock 与它同步 */
  target: Combatant | null = null
  /** 目标被挡了多久（秒） */
  hiddenT = 0
  /** 这一帧目标看不看得见（给锁定标记用） */
  visible = true
  /** 锁上、换目标的次数（测试用） */
  switches = 0
  /** 最近一次解开的原因（测试、调试用） */
  lastRelease: '' | 'press' | 'far' | 'hidden' | 'gone' | 'context' | 'focus' = ''

  private g: Game
  private s: PlayerState
  private q = new Queries()
  private flick = 0
  private armed = true
  private cool = 0
  private v1 = new THREE.Vector3()
  private v2 = new THREE.Vector3()
  private v3 = new THREE.Vector3()

  constructor(g: Game, s: PlayerState) {
    this.g = g
    this.s = s
    // 倒下、点出时解开（点出在歇处，锁着的那只还在场上，人和镜头会一直朝着它）
    g.events.on('player:fall', () => this.set(null, 'context'))
    g.events.on('player:revive', () => this.set(null, 'context'))
  }

  /** 现在这种情境能不能锁：游泳、骑乘（船、坐着）时锁定键是回正 */
  canLock(): boolean {
    const s = this.s
    if (s.move === 'swim' || this.g.player?.carrying) return false
    return !!this.g.combat
  }

  /** 按下锁定键：锁着就解开；没锁就找一只锁上。返回 true = 处理了（不要再回正） */
  press(cam: THREE.Camera): boolean {
    if (this.target) {
      this.set(null, 'press')
      return true
    }
    if (!this.canLock()) return false
    const c = this.pick(cam, null, 0)
    if (!c) return false
    this.set(c)
    return true
  }

  /** 直接指定（camera.focus 用）；null 解开 */
  set(c: Combatant | null, why: LockOn['lastRelease'] = 'focus'): void {
    if (c === this.target) return
    if (!c) this.lastRelease = why
    else this.switches++
    this.target = c
    this.hiddenT = 0
    this.visible = true
    this.flick = 0
    this.armed = false
    this.cool = FLICK_COOL
    if (this.g.combat) this.g.combat.lock = c
  }

  /**
   * 每帧（镜头 update 里）。lookX = 这一帧横向的视角输入（弧度，锁着时不转镜头，只用来甩），
   * active = 不在过场里（处理输入、计时）。返回此刻的目标。
   */
  update(dt: number, lookX: number, cam: THREE.Camera, active: boolean): Combatant | null {
    const g = this.g
    const combat = g.combat
    let c = this.target
    if (!c) {
      this.flick = 0
      return null
    }
    // 别处把锁清掉了（注销、同 id 顶替时 combat 会清）：当作目标没了
    const gone = !combat || combat.lock !== c || !combat.list.includes(c) || !c.lockable
    if (gone) {
      const next = combat ? this.pick(cam, c, HANDOFF_RANGE) : null
      if (next) this.set(next)
      else this.set(null, 'gone')
      c = this.target
      if (!c) return null
    }
    if (!active) return c

    // 情境：下水、上船、坐下 → 解开
    if (!this.canLock()) {
      this.set(null, 'context')
      return null
    }
    // 太远
    const p = this.s.position
    if (Math.hypot(c.pos.x - p.x, c.pos.z - p.z) > LOCK_BREAK) {
      this.set(null, 'far')
      return null
    }
    // 被挡住
    this.visible = this.seen(cam.position, c)
    this.hiddenT = this.visible ? 0 : this.hiddenT + dt
    if (this.hiddenT >= LOCK_HIDDEN) {
      this.set(null, 'hidden')
      return null
    }

    // 甩镜头换目标
    this.cool = Math.max(0, this.cool - dt)
    this.flick = this.flick * Math.exp(-dt / FLICK_TAU) + lookX
    const th = g.input.device === 'gamepad' ? FLICK_PAD : FLICK_MOUSE
    if (!this.armed && Math.abs(this.flick) < th * FLICK_REARM && this.cool <= 0) this.armed = true
    if (this.armed && Math.abs(this.flick) > th) {
      // lookX 为正 = 往右转：换到画面右边的那只
      const next = this.pick(cam, c, 0, this.flick > 0 ? 1 : -1)
      this.armed = false
      this.cool = FLICK_COOL
      if (next) {
        const f = this.flick
        this.set(next)
        // set() 清了积分：留着符号，免得这一下甩完、回落的时候又被当成反方向的一甩
        this.flick = f
      }
    }
    return this.target
  }

  /**
   * 挑一只。exclude = 不要这只；near > 0 = 只看离主角这么近的（目标没了以后的接替）；
   * side = ±1：只看画面上在 exclude 那一侧的（换目标），按横向离它多远排。
   */
  pick(cam: THREE.Camera, exclude: Combatant | null, near: number, side = 0): Combatant | null {
    const combat = this.g.combat
    if (!combat) return null
    const p = this.s.position
    const fwd = cam.getWorldDirection(this.v1)
    const fl = Math.hypot(fwd.x, fwd.z) || 1
    const fx = fwd.x / fl
    const fz = fwd.z / fl
    let refX = 0
    if (side !== 0 && exclude) refX = this.screenX(cam, lockPointOf(exclude, this.v3))
    let best: Combatant | null = null
    let bestScore = Infinity
    for (const c of combat.list) {
      if (c === exclude || c.faction === 'player' || !c.lockable) continue
      const dx = c.pos.x - p.x
      const dz = c.pos.z - p.z
      const d = Math.hypot(dx, dz)
      const big = isBig(c)
      const range = near > 0 ? near : big ? LOCK_RANGE_BIG : LOCK_RANGE
      if (d > range || Math.abs(c.pos.y - p.y) > 12) continue
      let score: number
      if (side !== 0) {
        // 换目标：在那一侧、横向最近的；画面后面的不算
        const sx = this.screenX(cam, lockPointOf(c, this.v3))
        if (!Number.isFinite(sx)) continue
        const off = (sx - refX) * side
        if (off < 0.02) continue
        score = off + d / 60
      } else {
        // 和镜头朝向（水平）的夹角：0..π
        const ang = d > 1e-3 ? Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d))) : 0
        score = ang * 1.2 + d / 18
        // 贴身的（3 米内）哪怕在身后也该先锁它
        if (d < 3) score -= 0.6
      }
      if (!c.vulnerable()) score += 3
      if (!this.seen(cam.position, c)) score += 4
      if (score < bestScore) {
        bestScore = score
        best = c
      }
    }
    return best
  }

  /** 画面上的横坐标（-1 左 … 1 右）；在镜头后面返回 NaN */
  private screenX(cam: THREE.Camera, pt: THREE.Vector3): number {
    const v = this.v2.copy(pt).applyMatrix4(cam.matrixWorldInverse)
    if (v.z > -0.1) return NaN
    v.applyMatrix4((cam as THREE.PerspectiveCamera).projectionMatrix)
    return v.x
  }

  /** 从镜头看不看得见：锁定点、左右各偏半个身宽，三条射线有一条不挡就算看得见 */
  seen(from: THREE.Vector3, c: Combatant): boolean {
    const bvh = this.g.world.collider
    if (!bvh) return true
    this.q.bvh = bvh
    const L = lockPointOf(c, this.v3)
    let dx = L.x - from.x
    let dy = L.y - from.y
    let dz = L.z - from.z
    const len = Math.hypot(dx, dy, dz)
    if (len < 0.5) return true
    dx /= len
    dy /= len
    dz /= len
    // 横向（与视线垂直、水平）
    let rx = dz
    let rz = -dx
    const rl = Math.hypot(rx, rz) || 1
    rx /= rl
    rz /= rl
    const w = c.radius * 0.7
    for (let i = 0; i < 3; i++) {
      const o = i === 0 ? 0 : i === 1 ? w : -w
      const tx = L.x + rx * o - from.x
      const ty = L.y + (i === 0 ? 0 : c.height * 0.15) - from.y
      const tz = L.z + rz * o - from.z
      const tl = Math.hypot(tx, ty, tz)
      // 打到目标前 0.3 米为止（目标自己不在碰撞体里，但它脚下的地在）
      if (!this.q.raycast(from.x, from.y, from.z, tx / tl, ty / tl, tz / tl, Math.max(0.1, tl - 0.3), false)) return true
    }
    return false
  }
}
