// 歇处、落白、重来、残稿、心手。不是一个系统：由 levels/encounters.ts 建、每帧推。
//
// 歇处：①回望、②画室、③砚堂（坐处，坐下就是歇），打赢墨猪以后加上砚池。歇 = 回满形、没点化的疵长回来、
//   记下“最后歇在哪”、发 rest:use、写档（交战中不写）。
// 落白：形尽（player:fall）→ 一段过场：写 state.fade 0→1（材质读它，勾线碎成飞白淡进纸里），
//   镜头停在原处 1.5 秒；然后切到最后歇过的地方，0.6 秒里一滴墨落下、人被重新上墨（fade 1→0）站起来
//   （倒下到站起约 2 秒），回满形，发 player:revive。这一场遭遇重置（encounters 做），已经点化的不回来。坠落不伤形：只认 player:fall。
// 残稿：Boss 场里（boss:start 之后、boss:end 之前）每倒下一次，原地留一个（combatfx.residue），最多 12 个；
//   save.bosses[id].residues / falls 跟着记。打赢 → combatfx.inkResidues()。读档时按记下的个数在场边摆回去。
// 心手：Boss 场里每个残稿让接、让的窗口宽 3%，最多 30%；save.combat.xinshou 关掉就不生效。
//   写法：交给 ui/settings.ts——setXinshou(g, xinshouFor(残稿数))，
//   settings 自己把“难度的窗口 × 心手”写进 g.combat.assist（心手关着时当 1）。这里不碰 assist.window
//   （原来是把 window 换成一对存取器；这里和 settings 都去写 assist.window，会互相盖掉）。
//   只在输入变了的那一帧交一次：进出 Boss 场、残稿数、心手开关、难度（存档里直接改的也算）。

import * as THREE from 'three'
import { combatfx } from '../combatfx'
import type { Game } from '../core/types'
import type { Scene } from '../game/scene'
import { Queries } from '../player/controller'
import { RESTS, restById, type RestDef } from './nanlu/layout'
import { floorAt } from '../enemies/arenas'
import { setXinshou, xinshouFor } from '../ui/settings'

/** 残稿最多几个 */
export const RESIDUE_MAX = 12
/** 每个残稿窗口宽多少、封顶多少：ui/settings.ts 的 XINSHOU_PER、XINSHOU_MAX（统一在那里） */
/** 落白：镜头在倒下的地方停多久；切到歇处以后多久重新点出（合起来约 2 秒） */
export const FALL_HOLD = 1.5
export const REINK = 0.6
/** 重新点出的地方，头顶至少空出这么高 */
const HEADROOM = 2.0

export interface RestHooks {
  /** 这一场重置（落白） */
  resetEncounter(id: string): void
  /** 歇：全部没点化的长回来 */
  regrowAll(): void
  /** 有没写的（blight 之类），歇、重来时一并写 */
  flush(): void
}

export interface RestState {
  lastRest: string
  known: string[]
  boss: string | null
  /** 正在落白（过场里） */
  falling: boolean
  /** 心手此刻的倍率（1 = 不放宽） */
  xinshou: number
  /** 落白、重来的流水（测试看） */
  log: { t: number; what: string; id?: string; pos?: [number, number, number] }[]
}

export function createRest(g: Game, hooks: RestHooks) {
  const st: RestState = { lastRest: '', known: [], boss: null, falling: false, xinshou: 1, log: [] }
  /** 上一次交给 settings 的心手输入（变了才再交） */
  // 按字段比，不每帧拼一个字符串
  let xsN = -1
  let xsOn = -1
  let xsDiff: string | undefined = '\u0000'
  let fallScene: Scene | null = null
  const tmp = new THREE.Vector3()

  const save = () => g.save.data
  const engaged = () => !!g.combat?.engaged
  const commit = () => {
    if (!engaged()) g.save.commit()
  }
  /**
   * 歇、重新点出时把存档的位置记成这一处歇处站的地方。原来只 commit，位置是日志
   * （game/journal.ts，站稳时每 10 秒）上一次记的：刚歇完、刚点出就进了 Boss 场，读档会回到更早的什么地方
   * （探针：砚堂歇过、Boss 打到第二幕刷新，人回到了卷首）。现在 Boss 打到一半读档，人在门口的歇处
   */
  const keepPos = (rp: { pos: THREE.Vector3; yaw: number } | null) => {
    if (!rp) return
    const d = save()
    d.pos = [Math.round(rp.pos.x * 100) / 100, Math.round((rp.pos.y + 0.05) * 100) / 100, Math.round(rp.pos.z * 100) / 100]
    d.yaw = Math.round(rp.yaw * 1000) / 1000
  }
  const log = (what: string, id?: string, pos?: THREE.Vector3) => {
    st.log.push({ t: Math.round(g.time * 1000) / 1000, what, id, pos: pos ? [pos.x, pos.y, pos.z] : undefined })
    if (st.log.length > 80) st.log.shift()
  }

  function load(): void {
    const r = save().rests
    st.lastRest = r?.last ?? ''
    st.known = [...(r?.known ?? [])]
    // 读档：Boss 没打完时残稿摆回场边（位置没存，按个数摆一圈）；打完了就上墨坐好
    const bosses = save().bosses ?? {}
    for (const [id, b] of Object.entries(bosses)) {
      if (id !== 'mozhu' || !b || b.residues <= 0) continue
      for (let i = 0; i < Math.min(RESIDUE_MAX, b.residues); i++) {
        const a = (i / RESIDUE_MAX) * Math.PI * 0.9 + 0.15
        tmp.set(-170 + Math.cos(a) * 15, 0, 300 - Math.sin(a) * 9)
        // 砚面（砚台，y 28.35）比地形高出几米，按地形放残稿就埋在砚台里看不见
        // （探针：(-155.2, 298.7) 放在 22.34）。读档时碰撞树还没把砚台建进去，按砚面的高度放
        tmp.y = Math.max(g.world.heightAt(tmp.x, tmp.z), floorAt(tmp.x, tmp.z))
        combatfx.residue(tmp, Math.atan2(-170 - tmp.x, 300 - tmp.z))
      }
      if (b.done) combatfx.inkResidues()
    }
  }

  function persistRests(): void {
    const d = save()
    d.rests = { last: st.lastRest, known: [...st.known] }
  }

  /** 歇（坐下、或测试直接调）：回满形，长回来，记下，写档 */
  function rest(id: string): boolean {
    if (engaged()) return false
    const def = restById(id)
    const s = g.player?.state
    if (s) s.hp = s.hpMax
    st.lastRest = def ? def.id : id
    if (!st.known.includes(st.lastRest)) st.known.push(st.lastRest)
    persistRests()
    hooks.regrowAll()
    hooks.flush()
    log('rest', st.lastRest)
    g.events.emit('rest:use', { id: st.lastRest })
    if (def && !engaged()) keepPos(revivePoint())
    commit()
    return true
  }

  /** 重新点出的地方：最后歇过的；从没歇过就回望（再没有就出生点） */
  function revivePoint(): { def: RestDef | null; pos: THREE.Vector3; yaw: number } {
    const def = restById(st.lastRest) ?? restById('huiwang') ?? null
    if (!def) {
      const sp = g.world.layout.spawn
      return { def: null, pos: new THREE.Vector3(sp.pos.x, g.world.heightAt(sp.pos.x, sp.pos.z), sp.pos.z), yaw: sp.yaw ?? 0 }
    }
    const [x, z] = def.stand
    return { def, pos: new THREE.Vector3(x, groundAt(x, z), z), yaw: def.yaw }
  }

  /**
   * 歇处脚下站得住的面（砚堂的台基、画室的台地）：从上往下一层层找，取最低的一层头顶空得出一人高的面。
   * 认 Queries.mask（没落成的炭稿踩不住）。砚堂的歇处就在南坡屋面底下：第一下打到的是屋面，要的是堂前的地
   */
  const q = new Queries()
  function groundAt(x: number, z: number): number {
    const h = g.world.heightAt(x, z)
    const bvh = g.world.collider
    if (!bvh) return h
    q.bvh = bvh
    let best = h
    let top = h + 12
    for (let k = 0; k < 8 && top > h - 0.5; k++) {
      if (!q.raycast(x, top, z, 0, -1, 0, top - h + 0.5, true)) break
      const y = q.hitPoint.y
      if (y >= h - 0.05 && !q.raycast(x, y + 0.05, z, 0, 1, 0, HEADROOM, false)) best = Math.max(y, h)
      top = y - 0.05
    }
    return best
  }

  // ───────────── 落白 ─────────────

  function onFall(e: { pos: THREE.Vector3; encounter: string | null; boss: string | null }): void {
    if (st.falling) return
    const boss = e.boss ?? st.boss
    const s = g.player.state
    log('fall', e.encounter ?? boss ?? '', e.pos)
    // Boss 场：残稿 +1（最多 12），倒下的次数 +1
    if (boss) {
      const d = save()
      if (!d.bosses) d.bosses = {}
      const b = (d.bosses[boss] ??= { done: false, residues: 0, falls: 0 })
      b.falls += 1
      if (b.residues < RESIDUE_MAX) {
        b.residues += 1
        combatfx.residue(e.pos, s.yaw)
      }
    }
    // 这一场重来（脱战由 encounters 在 resetEncounter 里做）
    if (e.encounter) hooks.resetEncounter(e.encounter)
    st.falling = true
    const sc = makeFallScene(e.pos)
    fallScene = sc
    const played = g.interact ? g.interact.play(sc) : Promise.resolve('refused' as const)
    void played.then((how) => {
      if (how === 'refused') {
        // 过场放不了（极少：别的过场正在演）：不演，直接站起来
        sc.finish()
      }
    })
  }

  function makeFallScene(at: THREE.Vector3): Scene {
    const s = g.player.state
    const cam = g.camera
    const holdPos = cam.position.clone()
    const holdTarget = at.clone().add(new THREE.Vector3(0, 0.8, 0))
    let t = 0
    let cut = false
    let done = false
    const rp = revivePoint()
    const reviveView = () => {
      // 从歇处的人身后、略高处看那一滴墨落下。身后有墙、有柱（画室的歇处背后就是竹里馆的檐柱）就往两边转，
      // 找一处看得见人的；都挡着就拉近
      const target = rp.pos.clone().add(new THREE.Vector3(0, 0.7, 0))
      const eye = rp.pos.clone().add(new THREE.Vector3(0, 0.9, 0))
      const bvh = g.world.collider
      if (bvh) q.bvh = bvh
      const dir = new THREE.Vector3()
      for (const dist of [4.6, 3.2]) {
        for (const off of [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.1, -2.1]) {
          const a = rp.yaw + off
          const pos = rp.pos.clone().add(new THREE.Vector3(Math.sin(a) * dist, 2.4 * (dist / 4.6), Math.cos(a) * dist))
          dir.copy(pos).sub(eye)
          const len = dir.length()
          dir.multiplyScalar(1 / len)
          if (!bvh || !q.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, len + 0.4, false)) return { pos, target, fov: 46 }
        }
      }
      const back = new THREE.Vector3(Math.sin(rp.yaw), 0, Math.cos(rp.yaw))
      return { pos: rp.pos.clone().addScaledVector(back, 2.2).add(new THREE.Vector3(0, 1.6, 0)), target, fov: 46 }
    }
    const finishRevive = () => {
      if (done) return
      done = true
      s.fade = 0
      s.hp = s.hpMax
      st.falling = false
      fallScene = null
      hooks.flush()
      log('revive', rp.def?.id ?? '', rp.pos)
      g.events.emit('player:revive', { pos: rp.pos.clone(), rest: rp.def?.id ?? '' })
      // 在歇处重新点出，也就是在那里歇了一回：别处走散了的疵长回来（点化过的不回来）
      if (rp.def) {
        hooks.regrowAll()
        g.events.emit('rest:use', { id: rp.def.id })
      }
      if (!engaged()) keepPos(rp)
      commit()
    }
    const doCut = () => {
      if (cut) return
      cut = true
      s.fade = 1
      g.player.teleport(rp.pos.clone(), rp.yaw)
      s.velocity.set(0, 0, 0)
      g.player.rig.override(reviveView(), 0)
      log('cut', rp.def?.id ?? '', rp.pos)
    }
    return {
      name: 'luobai',
      skippable: false,
      update(dt) {
        if (t === 0) g.player.rig.override({ pos: holdPos, target: holdTarget, fov: 50 }, 0.35)
        t += dt
        if (!cut) {
          // 勾线碎开、淡进纸里：前 1.2 秒
          s.fade = Math.min(1, t / 1.2)
          if (t >= FALL_HOLD) doCut()
          return false
        }
        // 切过来以后：一滴墨落下（0.1 秒），然后重新上墨
        const k = (t - FALL_HOLD - 0.1) / (REINK - 0.1)
        s.fade = 1 - Math.max(0, Math.min(1, k))
        if (t >= FALL_HOLD + REINK) {
          finishRevive()
          return true
        }
        return false
      },
      finish() {
        doCut()
        finishRevive()
      },
    }
  }

  // ───────────── Boss ─────────────

  function onBossStart(e: { id: string }): void {
    st.boss = e.id
    log('boss:start', e.id)
  }
  function onBossEnd(e: { id: string; how: 'win' | 'fall' | 'quit' }): void {
    if (st.boss === e.id) st.boss = null
    log('boss:end:' + e.how, e.id)
    if (e.how !== 'win') return
    combatfx.inkResidues()
    // 赢了：清过的砚池成了歇处
    st.lastRest = 'yanchi'
    if (!st.known.includes('yanchi')) st.known.push('yanchi')
    persistRests()
  }

  // ───────────── 心手 ─────────────

  /** 此刻算数的残稿（不在 Boss 场里是 0） */
  function residuesNow(): number {
    if (!st.boss) return 0
    return Math.min(RESIDUE_MAX, save().bosses?.[st.boss]?.residues ?? 0)
  }

  /** 心手此刻的倍率（1 = 不放宽；心手关着也是 1） */
  function xinshouFactor(): number {
    const on = save().combat?.xinshou ?? true
    if (!on || !st.boss) return 1
    return xinshouFor(residuesNow())
  }

  /** 每帧（encounters 调）：输入变了就把心手交给 settings（它写 assist） */
  function applyXinshou(): void {
    if (!g.combat) return
    st.xinshou = xinshouFactor()
    const n = residuesNow()
    const c = save().combat
    const on = c?.xinshou !== false ? 1 : 0
    const diff = c?.difficulty
    if (n === xsN && on === xsOn && diff === xsDiff) return
    xsN = n
    xsOn = on
    xsDiff = diff
    setXinshou(g, xinshouFor(n))
  }

  return {
    state: st,
    load,
    rest,
    revivePoint,
    onFall,
    onBossStart,
    onBossEnd,
    applyXinshou,
    xinshouFactor,
    get fallScene() {
      return fallScene
    },
    rests: RESTS,
  }
}

export type RestModule = ReturnType<typeof createRest>
