// 遭遇与歇处：入画半径、交战与脱战、收稿、歇处、落白与重来。系统 'encounters'，实现 g.encounters。
//
// 遭遇表在 levels/nanlu/layout.ts。每场：
//   · 人离战场中心 110 米以内才生成（疵的 id = 'nanlu:<遭遇>:<序号>'，存档 blight 的键），160 米外、没在打就拿掉；
//   · 开打：走进 engage 半径，或者有一只醒了（不是 idle），而且人不在战场上方 8 米以上 → setEngaged(遭遇)；
//     已经在打别的一场（另一场遭遇、墨猪）时不抢；
//   · 脱战：全部点化或褪掉 → 'cleared'；离开入画半径（40 米）→ 收稿 'left'；在战场上方 8 米以上待满 6 秒 → 收稿 'left'。
//     收稿 = 剩下的回原位、回满墨（brain.reset）；褪掉了的要歇过才长回来；
//   · 点化的（enemy:resolve how = 'dianhua'）记进 save.blight，永远不回来；读档时按 blight 把小景摆回生成处；
//   · 交战中不写档：blight 先记在 data 里，脱战、歇、重来时才 commit。
// 提笔以前南麓没有疵（手里没笔，打不了）：save.brush 变真的那一帧起各场才在。
// 第一滴墨（diyidi）：提笔（brush:take，或读档时 save.brush 已经是真）以前不存在；提笔的过场一完，一滴墨从笔山边上
//   跳着往西南逃，一路落几点墨，到回望坡北脚的乱石边才变成真的墨滴，在那儿等你。
// 歇处、落白、残稿、心手在 levels/rest.ts。

import * as THREE from 'three'
import { debugExt } from '../core/debug-ext'
import { labState } from '../game/lab'
import { OUTLINE_GROUP, type EncountersApi, type EnemyBrain, type Game, type System } from '../core/types'
import { addScenery, hasScenery } from '../enemies/scenery'
import { buildBlot, makeBlotMaterial } from '../props/sketch'
import { makePaintMaterial } from '../render/materials'
import { ENCOUNTERS, FLEE_PATH, HOVER_H, HOVER_S, blightId, type EncounterDef, type SpawnDef } from './nanlu/layout'
import { createRest, type RestModule } from './rest'

/** 离战场中心多近才生成、多远才拿掉 */
const SPAWN_R = 110
const DESPAWN_R = 160
/** 点化以后留下的小景（画法由各种疵的模块登记） */
const SCENERY_KIND: Record<SpawnDef['kind'], string> = { modi: 'moss', ban: 'stone', guijiao: 'heron' }
/** 醒着的状态 */
const AWAKE = new Set(['alert', 'windup', 'strike', 'recover', 'stagger', 'broken'])

type Status = 'live' | 'gone' | 'blight'

interface Slot {
  idx: number
  id: string
  def: SpawnDef
  home: THREE.Vector3
  status: Status
  brain: EnemyBrain | null
}

interface Enc {
  def: EncounterDef
  slots: Slot[]
  center: THREE.Vector3
  spawned: boolean
  /** 第一滴墨：逃完了才算有 */
  present: boolean
  hoverT: number
  cleared: boolean
}

export interface EncountersExt extends EncountersApi {
  /** 心手此刻的倍率 */
  readonly xinshou: number
  /** 测试、调试：每场的样子 */
  snapshot(): unknown
  readonly restModule: RestModule
}

export default function createEncounters(g: Game): System {
  const encs: Enc[] = []
  const bySlot = new Map<string, Slot>()
  let rest: RestModule | null = null
  let first = true
  /** 提了笔、各场已经在了 */
  let woke = false
  let dirty = false
  const guarded = new Set<string>()
  let seatsGuarded = 0
  /** 我开的那一场（setEngaged 过的）；被别人换掉时收稿 */
  let engagedId: string | null = null
  /** 收稿、开打、脱战的流水（测试看） */
  const log: { t: number; enc: string; what: string }[] = []
  const tmp = new THREE.Vector3()
  const save = () => g.save.data

  const note = (enc: string, what: string) => {
    log.push({ t: Math.round(g.time * 1000) / 1000, enc, what })
    if (log.length > 120) log.shift()
  }

  // ───────────── 生成、拿掉 ─────────────

  function homeOf(s: SpawnDef): THREE.Vector3 {
    const [x, z] = s.at
    return new THREE.Vector3(x, g.world.heightAt(x, z) + (s.lift ?? 0), z)
  }

  // perch 取架顶真正的高度。lift 是从格点地形量的（3.7 米），晒架顶是从架子脚下最高的地
  // 量的（+3.6），两头差到 0.2 米，鸟蹲在顶板里。从 lift 高度上方 1 米往下打一条射线（直接问 BVH，不管 Queries.mask：
  // 架子还是炭稿时也算），打到朝上的面就用它
  const perchRay = new THREE.Ray()
  function perchAt(home: THREE.Vector3): number {
    const bvh = g.world.collider
    if (!bvh) return home.y
    perchRay.origin.set(home.x, home.y + 1, home.z)
    perchRay.direction.set(0, -1, 0)
    const hit = bvh.raycastFirst(perchRay, THREE.DoubleSide, 0, 2) as { point: THREE.Vector3; face?: { normal: THREE.Vector3 } | null } | null
    return hit && hit.face && Math.abs(hit.face.normal.y) > 0.7 ? hit.point.y : home.y
  }

  function spawnSlot(e: Enc, sl: Slot): void {
    if (sl.status === 'blight') return
    try {
      const opts: Record<string, unknown> = { id: sl.id, yaw: sl.def.yaw ?? 0, encounter: e.def.id }
      if (sl.def.lift) opts.perch = perchAt(sl.home)
      sl.brain = g.enemies!.spawnSync(sl.def.kind, sl.home.clone(), opts)
    } catch (err) {
      console.warn('[encounters] 生成失败', sl.id, err)
      sl.brain = null
    }
  }

  function spawnAll(e: Enc): void {
    if (e.spawned) return
    e.spawned = true
    for (const sl of e.slots) if (sl.status === 'live') spawnSlot(e, sl)
  }

  function despawnAll(e: Enc): void {
    if (!e.spawned) return
    e.spawned = false
    for (const sl of e.slots) {
      if (sl.brain) g.enemies?.despawn(sl.id)
      sl.brain = null
    }
  }

  /** 回原位、回满墨；褪掉的、要长回来的也活过来（grow） */
  function resetEnc(e: Enc, grow: boolean): void {
    e.hoverT = 0
    for (const sl of e.slots) {
      if (sl.status === 'blight') continue
      if (sl.status === 'gone' && !grow) continue
      sl.status = 'live'
      if (!e.spawned) continue
      if (sl.brain && g.enemies?.list().includes(sl.brain)) sl.brain.reset()
      else spawnSlot(e, sl)
    }
    if (grow) e.cleared = false
  }

  function liveCount(e: Enc): number {
    let n = 0
    for (const sl of e.slots) if (sl.status === 'live') n++
    return n
  }

  function flush(): void {
    if (dirty && !g.combat?.engaged) {
      dirty = false
      g.save.commit()
    }
  }

  // ───────────── 第一滴墨 ─────────────

  const flee = {
    state: 'wait' as 'wait' | 'armed' | 'run' | 'done',
    t: 0,
    /** 路上每一点到起点的米数 */
    pts: [] as THREE.Vector3[],
    acc: [] as number[],
    total: 0,
    bead: null as THREE.Mesh | null,
    dots: [] as THREE.Mesh[],
    nextDot: 0,
  }
  const FLEE_SPEED = 9.5
  const HOP = 0.34
  const WAIT = 0.7

  function buildFleePath(): void {
    flee.pts = FLEE_PATH.map(([x, z]) => new THREE.Vector3(x, g.world.heightAt(x, z), z))
    flee.acc = [0]
    for (let i = 1; i < flee.pts.length; i++) flee.acc.push(flee.acc[i - 1] + flee.pts[i].distanceTo(flee.pts[i - 1]))
    flee.total = flee.acc[flee.acc.length - 1]
  }

  function pathAt(s: number, out: THREE.Vector3): THREE.Vector3 {
    const a = flee.acc
    let i = 1
    while (i < a.length - 1 && a[i] < s) i++
    const k = Math.max(0, Math.min(1, (s - a[i - 1]) / Math.max(1e-6, a[i] - a[i - 1])))
    out.lerpVectors(flee.pts[i - 1], flee.pts[i], k)
    out.y = g.world.heightAt(out.x, out.z)
    return out
  }

  function startFlee(): void {
    if (flee.state !== 'armed') return
    flee.state = 'run'
    flee.t = 0
    flee.nextDot = 6
    const mat = makePaintMaterial({
      name: 'diyidi-bead',
      id: OUTLINE_GROUP.modi,
      fragment: `void paint(inout vec3 col, inout float line, vec3 N) { col = inkWash(0.04 + 0.16 * washRamp(softLight(N))); }`,
    })
    const bead = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), mat)
    bead.name = 'diyidi-bead'
    g.scene.add(bead)
    flee.bead = bead
    note('diyidi', 'flee')
  }

  function dropDot(at: THREE.Vector3, r: number, yaw: number): void {
    const mat = makeBlotMaterial('diyidi-dot', { value: 0 })
    mat.uniforms.uSketchFade.value = 0
    mat.uniforms.uInk.value = g.time
    const m = new THREE.Mesh(buildBlot((x, z) => g.world.heightAt(x, z), at.clone(), r, yaw), mat)
    m.name = 'diyidi-dot'
    g.scene.add(m)
    flee.dots.push(m)
  }

  function updateFlee(dt: number): void {
    const e = encs.find((x) => x.def.id === 'diyidi')
    if (!e) return
    if (flee.state === 'wait') {
      if (!save().brush) return
      flee.state = 'armed'
    }
    if (flee.state === 'armed') {
      // 提笔的过场演完了才跑（让人看得见它跑）
      if (g.interact?.busy) return
      startFlee()
    }
    if (flee.state !== 'run' || !flee.bead) return
    flee.t += dt
    const bead = flee.bead
    if (flee.t < WAIT) {
      // 先在墨点上抖一抖
      pathAt(0, bead.position)
      const q = flee.t / WAIT
      const sq = 1 + 0.18 * Math.sin(q * 40) * (1 - q)
      bead.scale.set(1 / Math.sqrt(sq), sq * 0.8, 1 / Math.sqrt(sq))
      bead.position.y += 0.15 * sq
      return
    }
    const run = flee.t - WAIT
    const s = Math.min(flee.total, run * FLEE_SPEED)
    pathAt(s, bead.position)
    const ph = (run / HOP) % 1
    const hop = Math.sin(ph * Math.PI)
    // 一跳一跳：落地压扁，腾空拉长
    const sy = 0.65 + 0.55 * hop
    bead.scale.set(1.15 / Math.sqrt(sy), sy, 1.15 / Math.sqrt(sy))
    bead.position.y += 0.14 + 0.55 * hop
    if (s >= flee.nextDot && s < flee.total - 3) {
      tmp.copy(bead.position)
      tmp.y = g.world.heightAt(tmp.x, tmp.z)
      // 点大一倍、密一点（原来 0.1–0.22 米、9 米一点，远处只有四五个像素，八十米跟不住）
      dropDot(tmp, 0.2 + 0.1 * ((flee.dots.length * 7) % 3), flee.dots.length * 1.3)
      flee.nextDot += 7
    }
    if (s >= flee.total) {
      g.scene.remove(bead)
      bead.geometry.dispose()
      flee.bead = null
      flee.state = 'done'
      e.present = true
      note('diyidi', 'arrive')
    }
  }

  // ───────────── 每帧 ─────────────

  function playerXZDist(c: THREE.Vector3): number {
    const p = g.player.state.position
    return Math.hypot(p.x - c.x, p.z - c.z)
  }

  function aboveGround(): number {
    const p = g.player.state.position
    return p.y - g.world.heightAt(p.x, p.z)
  }

  function shoushao(e: Enc, why: 'leash' | 'hover' | 'taken'): void {
    note(e.def.id, 'shoushao:' + why)
    if (why !== 'taken') g.combat?.setEngaged(null, 'left')
    engagedId = null
    resetEnc(e, false)
    flush()
  }

  function updateEngagement(dt: number): void {
    const combat = g.combat
    if (!combat) return
    const cur = combat.encounter
    // 我开的那一场被别人换掉了（墨猪进场、擂台、别处 setEngaged(null)）：那一场收稿，疵回家，免得跟进 Boss 场
    if (engagedId && cur !== engagedId) {
      const was = encs.find((e) => e.def.id === engagedId)
      if (was && liveCount(was) > 0) shoushao(was, 'taken')
      engagedId = null
    }
    const high = aboveGround() >= HOVER_H
    const mine = cur ? encs.find((e) => e.def.id === cur) : undefined
    if (cur && mine) {
      if (liveCount(mine) === 0) {
        note(mine.def.id, 'cleared')
        mine.cleared = true
        engagedId = null
        combat.setEngaged(null, 'cleared')
        flush()
        return
      }
      if (playerXZDist(mine.center) > mine.def.leash) {
        shoushao(mine, 'leash')
        return
      }
      mine.hoverT = high ? mine.hoverT + dt : 0
      if (mine.hoverT >= HOVER_S) shoushao(mine, 'hover')
      return
    }
    if (cur) return // 别的一场（墨猪、擂台）：不抢
    if (high) return
    for (const e of encs) {
      if (!e.present || !e.spawned || liveCount(e) === 0) continue
      const d = playerXZDist(e.center)
      if (d > e.def.leash) continue
      let awake = d < e.def.engage
      if (!awake) for (const sl of e.slots) if (sl.status === 'live' && sl.brain && AWAKE.has(sl.brain.state)) awake = true
      if (awake) {
        e.hoverT = 0
        note(e.def.id, 'engage')
        engagedId = e.def.id
        combat.setEngaged(e.def.id)
        return
      }
    }
  }

  function updateSpawning(): void {
    // 提笔以前什么都不生成；提了笔，除了第一滴墨（它逃到了才算在）各场都在
    if (!woke) {
      if (!save().brush) return
      woke = true
      for (const e of encs) if (!e.def.afterBrush) e.present = true
    }
    for (const e of encs) {
      if (!e.present) continue
      const d = playerXZDist(e.center)
      if (!e.spawned && d < SPAWN_R) spawnAll(e)
      else if (e.spawned && d > DESPAWN_R && g.combat?.encounter !== e.def.id) despawnAll(e)
    }
  }

  /**
   * 读档：点化过的摆回小景。存档里的 scenery（enemies 记的“放在哪”）为准，enemies 读完模块后自己按它重建；
   * 这里只补 scenery 里没有记录的 blight（老存档），按生成处放
   */
  function rebuildScenery(): void {
    const rec = save().scenery ?? {}
    for (const e of encs) {
      for (const sl of e.slots) {
        if (sl.status !== 'blight' || hasScenery(sl.id) || rec[sl.id]) continue
        addScenery(g, SCENERY_KIND[sl.def.kind], sl.home.clone(), sl.def.yaw ?? 0, 101 + sl.idx * 17, sl.id)
      }
    }
  }

  // ───────────── 对外 ─────────────

  function snap() {
    return {
      current: g.combat?.encounter ?? null,
      lastRest: rest?.state.lastRest ?? '',
      known: rest?.state.known ?? [],
      boss: rest?.state.boss ?? null,
      falling: rest?.state.falling ?? false,
      xinshou: rest?.state.xinshou ?? 1,
      flee: { state: flee.state, t: Math.round(flee.t * 100) / 100, bead: flee.bead ? [flee.bead.position.x, flee.bead.position.y, flee.bead.position.z] : null, dots: flee.dots.length },
      encounters: encs.map((e) => ({
        id: e.def.id,
        present: e.present,
        spawned: e.spawned,
        cleared: e.cleared,
        hoverT: Math.round(e.hoverT * 100) / 100,
        center: [e.center.x, e.center.z],
        engage: e.def.engage,
        leash: e.def.leash,
        dist: g.player ? Math.round(playerXZDist(e.center) * 10) / 10 : -1,
        slots: e.slots.map((s) => ({ id: s.id, kind: s.def.kind, status: s.status, state: s.brain?.state ?? null, home: [s.home.x, s.home.y, s.home.z] })),
      })),
      log: log.slice(),
      restLog: rest?.state.log.slice() ?? [],
    }
  }
  const api: EncountersExt = {
    get current() {
      return g.combat?.encounter ?? null
    },
    get lastRest() {
      return rest?.state.lastRest ?? ''
    },
    rest(id) {
      rest?.rest(id)
    },
    get xinshou() {
      return rest?.state.xinshou ?? 1
    },
    snapshot: snap,
    get restModule() {
      return rest!
    },
  }

  return {
    name: 'encounters',
    init() {
      for (const def of ENCOUNTERS) {
        const slots: Slot[] = def.spawns.map((s, i) => ({ idx: i, id: blightId(def.id, i), def: s, home: new THREE.Vector3(), status: 'live', brain: null }))
        const [cx, cz] = def.center
        const e: Enc = { def, slots, center: new THREE.Vector3(cx, g.world.heightAt(cx, cz), cz), spawned: false, present: false, hoverT: 0, cleared: false }
        for (const sl of slots) {
          sl.home.copy(homeOf(sl.def))
          bySlot.set(sl.id, sl)
          if (save().blight?.[sl.id]) sl.status = 'blight'
        }
        if (slots.every((s) => s.status === 'blight')) e.cleared = true
        encs.push(e)
      }
      buildFleePath()
      // 读档时笔已经在手里：第一滴墨早就逃到了
      if (save().brush) {
        flee.state = 'done'
        const e = encs.find((x) => x.def.id === 'diyidi')
        if (e) e.present = true
      }
      rest = createRest(g, {
        resetEncounter(id) {
          const e = encs.find((x) => x.def.id === id)
          if (engagedId === id) engagedId = null
          if (g.combat?.encounter === id) g.combat.setEngaged(null, 'fell')
          if (e) {
            note(id, 'reset:fall')
            resetEnc(e, true)
          }
        },
        regrowAll() {
          for (const e of encs) resetEnc(e, true)
        },
        flush,
      })
      rest.load()
      g.encounters = api
      g.events.on('enemy:resolve', (ev) => {
        const sl = bySlot.get(ev.id)
        if (!sl || sl.status !== 'live') return
        if (ev.how === 'dianhua') {
          sl.status = 'blight'
          const d = save()
          if (!d.blight) d.blight = {}
          d.blight[sl.id] = 1
          dirty = true
        } else sl.status = 'gone'
      })
      // 擂台（?lab=combat，调试场）自己管倒下（回满形、接着打）：那里不落白
      g.events.on('player:fall', (ev) => {
        if (labState.current) return
        rest?.onFall(ev)
      })
      g.events.on('boss:start', (ev) => rest?.onBossStart(ev))
      g.events.on('boss:end', (ev) => rest?.onBossEnd(ev))
      g.events.on('brush:take', () => {
        if (flee.state === 'wait') flee.state = 'armed'
      })
      // 坐下就是歇（坐处与歇处一一对应；墨猪石在 enemies/boss 那边，id 里有 mozhu 的当砚池）
      g.events.on('seat:sit', (ev) => {
        const r = rest?.rests.find((x) => x.seat === ev.id) ?? (/mozhu|yanchi/.test(ev.id) && rest?.state.known.includes('yanchi') ? { id: 'yanchi' } : undefined)
        if (r) rest?.rest(r.id)
      })
      debugExt('encounters', () => snap())
      debugExt('rest', (id: string) => rest?.rest(id) ?? false)
    },
    update(dt) {
      if (!g.player || !g.combat || !g.enemies) return
      if (first) {
        first = false
        rebuildScenery()
      }
      if (seatsGuarded < 3) guardSeats()
      updateFlee(dt)
      rest?.applyXinshou()
      // 过场里（落白、坐着、提笔）疵和战斗都停着：遭遇也不动
      if (g.interact?.busy) return
      updateSpawning()
      updateEngagement(dt)
    },
  }

  /**
   * 交战中坐不下（坐 = 歇，交战中不歇、不写档）：给三处歇处的坐处的 when 套一层（坐处是 seats 登记的，
   * 第一次 update 才登记，所以这里每帧找，找齐为止；就地改 when，不顶替那一件）
   */
  function guardSeats(): void {
    const ia = g.interact
    if (!ia) return
    for (const r of rest?.rests ?? []) {
      if (!r.seat || guarded.has(r.seat)) continue
      const it = ia.list().find((x) => x.id === 'seat:' + r.seat) as { when?: () => boolean } | undefined
      if (!it) continue
      const when = it.when
      it.when = () => !g.combat?.engaged && (when ? when() : true)
      guarded.add(r.seat)
      seatsGuarded++
    }
  }
}
