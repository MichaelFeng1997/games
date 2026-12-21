// 疵的大脑通用件。墨滴用它们；版、圭角、墨猪也可以换过来用，免得每只疵各写一遍。
//
//   · seesPlayer          警觉：主角进了多远、高低差多少以内
//   · InkMeter            疵身上那一条墨：挨打掉；2 秒没挨打回墨，只回到最近的三分之一刻度
//   · Leash               收稿：主角离开入画半径（默认 40 米），或在战场上方 8 米以上待满 6 秒
//   · TokenGate           进攻令牌：要、交、拿着没有（combat 管总数）
//   · orbit               没拿到令牌的绕着主角转（起稿但不落笔）
//   · CombatantSlot       登记 / 注销 Combatant（combat 系统起来以后才登记）
//   · isDianhua           这一下是不是点化
//   · rng / hashSeed      带种子的随机（玩法里不许用 Math.random）
// 都按 paced 的毫秒走：大脑在 fixedUpdate 里把 dt×1000 传进来。

import * as THREE from 'three'
import type { Combatant, Game, HitInfo } from '../core/types'
import type { Mover } from './mover'

/** 破了以后多久不点化就淡去（毫秒） */
export const BREAK_MS = 2500
/** 入画半径（米） */
export const LEASH_RADIUS = 40

export function playerPos(g: Game): THREE.Vector3 | null {
  return g.player?.state.position ?? null
}

export function flatDist(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

/** 从 a 朝 b 的偏航（同主角的 yaw：0 朝 -z） */
export function yawTo(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.atan2(-(b.x - a.x), -(b.z - a.z))
}

/** 两个偏航之差，(-π, π] */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d <= -Math.PI) d += Math.PI * 2
  return d
}

/**
 * 主角在不在这个范围里：水平距离 ≤ range，高低差 ≤ dy（坡上按坡放宽：高低差不超过水平距离的 0.75 倍也算）。
 * 游泳时疵够不着也不追。
 */
export function seesPlayer(g: Game, from: THREE.Vector3, range: number, dy = 4): boolean {
  const s = g.player?.state
  if (!s) return false
  if (s.move === 'swim') return false
  const d = flatDist(from, s.position)
  return d <= range && Math.abs(s.position.y - from.y) <= Math.max(dy, d * 0.75)
}

/**
 * 主角正打着别的一场（墨猪、擂台）——这一场的疵不醒、不扑过去（挨了打照样醒）。
 * 遭遇系统自己不抢别的一场（levels/encounters.ts），可疵各看各的：晒画场架顶的圭角离砚台的门槛二十来米，
 * 人在墨猪场里攀上砚边时它看得到 24 米，一扑就扑进了 Boss 战里
 */
export function fightingElsewhere(g: Game, encounter: string | null): boolean {
  const cur = g.combat?.encounter ?? null
  return encounter !== null && cur !== null && cur !== encounter
}

export function isDianhua(h: HitInfo): boolean {
  return h.move === 'dianhua'
}

/** 带种子的随机：xorshift32，0..1 */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

/** 字符串 → 种子 */
export function hashSeed(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * 疵的墨：挨打掉；破（到 0）以后不再回。
 * 2 秒没挨打就回墨，但只回到挨打前所在那一格的上沿（三分之一刻度），逼人压上去。
 */
export class InkMeter {
  ink: number
  sinceHit = 1e9
  /** 每秒回多少（满墨的倍数） */
  regenRate = 0.35
  private cap: number

  constructor(readonly max: number) {
    this.ink = max
    this.cap = max
  }

  /** 挨一下：返回剩下的 */
  hit(amount: number): number {
    if (this.ink <= 0) return 0
    this.ink = Math.max(0, this.ink - Math.max(0, amount))
    this.sinceHit = 0
    // 回墨的上限：现在所在那一格的上沿
    const third = this.max / 3
    this.cap = Math.min(this.max, Math.ceil(this.ink / third - 1e-6) * third)
    if (this.cap < this.ink) this.cap = this.ink
    return this.ink
  }

  tick(ms: number): void {
    this.sinceHit += ms
    if (this.ink <= 0 || this.ink >= this.cap) return
    if (this.sinceHit < 2000) return
    this.ink = Math.min(this.cap, this.ink + this.max * this.regenRate * (ms / 1000))
  }

  get broken(): boolean {
    return this.ink <= 0
  }

  get frac(): number {
    return this.max > 0 ? this.ink / this.max : 0
  }

  reset(): void {
    this.ink = this.max
    this.cap = this.max
    this.sinceHit = 1e9
  }
}

/**
 * 收稿：主角离开 anchor（遭遇中心，默认疵的生成处）radius 米以外，
 * 或在 anchor 上方 above 米以上待满 aboveMs。tick 返回 true 的那一刻就该收稿。
 */
export class Leash {
  private above = 0
  constructor(
    readonly g: Game,
    readonly anchor: THREE.Vector3,
    readonly radius = LEASH_RADIUS,
    readonly aboveM = 8,
    readonly aboveMs = 6000,
  ) {}

  tick(ms: number): boolean {
    const p = playerPos(this.g)
    if (!p) return false
    if (flatDist(p, this.anchor) > this.radius) {
      this.above = 0
      return true
    }
    if (p.y - this.anchor.y > this.aboveM) {
      this.above += ms
      if (this.above >= this.aboveMs) {
        this.above = 0
        return true
      }
    } else this.above = 0
    return false
  }

  reset(): void {
    this.above = 0
  }

  /**
   * 主角此刻在 anchor 上方 aboveM 米以上吗。收稿以后人还在上面，疵就别马上又惊起来
   * （不然每 6 秒淡出、回家、淡回来、又追过去，一直循环）。
   */
  isAbove(): boolean {
    const p = playerPos(this.g)
    return !!p && p.y - this.anchor.y > this.aboveM
  }
}

/** 进攻令牌（combat 管同时出手的只数；这里只记自己拿着没有） */
export class TokenGate {
  held = false
  constructor(
    readonly g: Game,
    readonly id: string,
  ) {}
  want(): boolean {
    if (!this.g.combat) return false
    this.held = this.g.combat.requestToken(this.id)
    return this.held
  }
  release(): void {
    if (this.held || this.g.combat?.tokens.includes(this.id)) this.g.combat?.releaseToken(this.id)
    this.held = false
  }
}

/**
 * 绕着 center 转：切向走 speed，径向往 radius 收拢。dir = 1 逆时针，-1 顺时针。
 * 撞了墙（mover.blocked）由调用的人换方向。
 */
export function orbit(mover: Mover, center: THREE.Vector3, radius: number, dir: number, speed: number, dt: number): void {
  const p = mover.pos
  const dx = p.x - center.x
  const dz = p.z - center.z
  const d = Math.hypot(dx, dz) || 1e-3
  const rx = dx / d
  const rz = dz / d
  // 切向（绕 y 轴转 90°）
  const tx = -rz * dir
  const tz = rx * dir
  const pull = Math.max(-1, Math.min(1, (radius - d) * 0.9))
  const vx = tx + rx * pull
  const vz = tz + rz * pull
  mover.moveDir(vx, vz, speed, dt)
  // 绕圈时脸还朝着主角
  mover.yaw = Math.atan2(rx, rz)
}

/** 登记 / 注销自己（combat 在 enemies 之后才起来：第一次 update 时登记） */
export class CombatantSlot {
  private off: (() => void) | null = null
  constructor(
    readonly g: Game,
    readonly me: Combatant,
  ) {}
  ensure(): void {
    if (!this.off && this.g.combat) this.off = this.g.combat.register(this.me)
  }
  drop(): void {
    this.off?.()
    this.off = null
  }
  get on(): boolean {
    return this.off !== null
  }
}

/** enemies 系统每帧 lateUpdate 最后调一遍（合批网格在这里上传：所有疵都摆完了） */
export const frameHooks = new Set<(dt: number) => void>()
