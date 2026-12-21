// 调试接口的扩展：各个模块往 window.__lb 上加自己的调试函数，不用改 core/debug.ts。
//
//   import { debugExt } from '../core/debug-ext'
//   debugExt('boss', () => ({ … }))          // 之后 lb.boss() 就能用
//
// 什么时候调都行（系统 init 里、模块顶层）：__lb 还没装好就先记着，装好时一起挂上。
// 不许顶掉 core/debug.ts 自带的函数，也不许两个模块用同一个名字（后来的会被拒，控制台 warn 一声）。
//
// 这里自己挂的（战斗）：
//   lb.spawn(kind, x, z, opts?)   生成一只疵，返回它的快照（见 enemySnap）。opts.y 不给就从上往下探碰撞体找地面
//   lb.enemy(id)                  活的大脑（只在页面里用；不能经 Session.call 传出来）
//   lb.despawn(id)
//   lb.enemies()                  全部疵的快照
//   lb.combat()                   交战、令牌、参战者、预警、难度系数、主角的形与墨
//   lb.combatEvents(since?)       战斗事件的流水（seq > since 的），payload 里的向量变成 [x,y,z]
//   lb.god(on = true)             主角不掉形
//   lb.ai(on = true)              疵的 AI 开关
//   lb.tune(id, patch)            热改一招，返回改后的
//   lb.pace()                     顿与慢放的状态
//   lb.lab()                      擂台（?lab=combat）的状态与实测记录
//   lb.hold(button, down = true)  core/debug.ts 自带的，down 现在默认 true（'attack' | 'heavy' | 'guard' 都是虚拟键）

import * as THREE from 'three'
import type { GameImpl } from './game'
import { COMBAT_EVENTS, type EnemyBrain, type EnemyKind, type EnemySpawnOpts, type GameEvents, type MoveDef } from './types'
import { labState } from '../game/lab'
import { Queries } from '../player/controller'

type Target = Record<string, unknown>

const pending = new Map<string, unknown>()
let target: Target | null = null
/** core/debug.ts 自带的名字，不许顶掉 */
let builtins = new Set<string>()

/** 往 window.__lb 上挂一个调试函数（或值） */
export function debugExt(name: string, value: unknown): void {
  if (builtins.has(name) || pending.has(name)) {
    console.warn(`[debug] lb.${name} 已经有了，不再挂`)
    return
  }
  pending.set(name, value)
  if (target) target[name] = value
}

/** 事件流水留多少条 */
const LOG_MAX = 2000

export interface CombatLogEntry {
  seq: number
  name: string
  /** 游戏时间（秒） */
  time: number
  frame: number
  /** g.pace.now / pacedNow（毫秒） */
  now: number
  pacedNow: number
  payload: Record<string, unknown>
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6
const v3 = (v: THREE.Vector3): [number, number, number] => [r6(v.x), r6(v.y), r6(v.z)]

/** 事件的 payload 变成能传出页面的样子 */
function plain(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return v
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v
  if (v instanceof THREE.Vector3) return v3(v)
  if (depth > 3) return String(v)
  if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1))
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x !== 'function') out[k] = plain(x, depth + 1)
    return out
  }
  return String(v)
}

export function enemySnap(b: EnemyBrain) {
  const c = b.combatant
  return { id: c.id, kind: c.kind, cls: c.cls ?? null, state: b.state, pos: v3(c.pos), ink: c.ink, inkMax: c.inkMax, radius: c.radius, height: c.height }
}

/** core/debug.ts 在装好 __lb 时调一次 */
export function installDebugExt(api: object, game: GameImpl): void {
  const t = api as Target
  builtins = new Set(Object.keys(t))
  // __lb 装好之前登记的：和自带的重名就不挂
  for (const k of [...pending.keys()]) {
    if (!builtins.has(k)) continue
    console.warn(`[debug] lb.${k} 是自带的，不再挂`)
    pending.delete(k)
  }
  target = t
  for (const [k, v] of pending) t[k] = v

  // —— 事件流水 ——
  const log: CombatLogEntry[] = []
  let seq = 0
  for (const name of COMBAT_EVENTS) {
    game.events.on(name, (e: GameEvents[typeof name]) => {
      log.push({
        seq: ++seq,
        name,
        time: game.time,
        frame: game.frame,
        now: game.pace.now,
        pacedNow: game.pace.pacedNow,
        payload: plain(e) as Record<string, unknown>,
      })
      if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
    })
  }

  const q = new Queries()
  const groundY = (x: number, z: number): number => {
    const h = game.world.heightAt(x, z)
    const top = Math.max(h, game.player?.state.position.y ?? h) + 3
    const bvh = game.world.collider
    if (bvh) {
      q.bvh = bvh
      if (q.raycast(x, top, z, 0, -1, 0, top - h + 1, true)) return q.hitPoint.y
    }
    return h
  }

  const ext: Record<string, unknown> = {
    async spawn(kind: EnemyKind, x: number, z: number, opts: EnemySpawnOpts & { y?: number } = {}) {
      if (!game.enemies) throw new Error('enemies 系统没起来')
      const y = typeof opts.y === 'number' ? opts.y : groundY(x, z)
      const b = await game.enemies.spawn(kind, new THREE.Vector3(x, y, z), opts)
      return enemySnap(b)
    },
    enemy(id: string) {
      return game.enemies?.list().find((b) => b.combatant.id === id) ?? null
    },
    despawn(id: string) {
      game.enemies?.despawn(id)
    },
    enemies() {
      return (game.enemies?.list() ?? []).map(enemySnap)
    },
    combat() {
      const c = game.combat
      const s = game.player?.state
      return {
        engaged: c?.engaged ?? false,
        encounter: c?.encounter ?? null,
        tokens: c ? [...c.tokens] : [],
        lock: c?.lock?.id ?? null,
        god: c?.god ?? false,
        assist: c ? { ...c.assist } : null,
        list: (c?.list ?? []).map((x) => ({ id: x.id, faction: x.faction, kind: x.kind, ink: x.ink, inkMax: x.inkMax, pos: v3(x.pos), vulnerable: x.vulnerable() })),
        telegraphs: (c?.telegraphs ?? []).map((e) => ({ id: e.id, owner: e.spec.owner, kind: e.spec.kind, ms: e.spec.ms, t0: e.t0, progress: e.progress, cancelled: e.cancelled })),
        player: s
          ? { hp: s.hp, hpMax: s.hpMax, ink: s.ink, inkMax: s.inkMax, inkUnlocked: s.inkUnlocked, action: s.action, actionT: s.actionT, iframe: s.iframe, guarding: s.guarding, fade: s.fade, brushDrawn: s.brushDrawn }
          : null,
        ai: game.enemies?.ai ?? null,
      }
    },
    combatEvents(since = 0) {
      return log.filter((e) => e.seq > since)
    },
    god(on = true) {
      if (game.combat) game.combat.god = !!on
      return game.combat?.god ?? false
    },
    ai(on = true) {
      game.enemies?.setAi(!!on)
      return game.enemies?.ai ?? null
    },
    tune(id: string, patch: Partial<MoveDef>) {
      game.combat?.tune(id, patch)
      const m = game.combat?.moves[id]
      return m ? (plain(m) as MoveDef) : null
    },
    pace() {
      const p = game.pace
      return { scale: p.scale, realDt: p.realDt, holding: p.holding, now: p.now, pacedNow: p.pacedNow, holds: p.pending() }
    },
    lab() {
      const s = labState.current
      if (!s) return { active: false }
      return {
        active: s.active,
        t0: s.t0,
        t: s.t,
        dummy: s.dummy ? { id: s.dummy.id, pos: v3(s.dummy.pos), ink: s.dummy.ink } : null,
        log: s.log.map((r) => ({ ...r })),
      }
    },
  }
  for (const [k, v] of Object.entries(ext)) debugExt(k, v)
}
