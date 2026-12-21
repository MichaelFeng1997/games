// 疵：生成、调度、paced 更新、动画 LOD。系统 'enemies'（paced），实现 g.enemies。
//
//   · spawn(kind, pos, opts)：按 kinds.ts 的懒加载表找到这种疵的工厂，造一个 EnemyCtx（mover 是 mover.ts 的胶囊 + 探地射线），
//     交给工厂拿到大脑，放进 list，发 enemy:spawn。系统 init 时把全部种类预载（g.assets.track 等着），
//     所以之后的 spawn 都是同步的：promise 返回之前它已经在 list 里、事件已经发了。
//     id 默认 `${kind}-${n}`（n 从 1 数）；opts.id 给了就用它（同 id 的旧的先移除）。
//     spawnSync：同一件事，直接返回大脑（系统 update 里生成用它：promise 的 then 是微任务，harness 里要等
//     整段 lb.advance 跑完才轮到，帧数就对不上了）。
//   · 每帧 update：流场该重算就重算（nav.navTick），第一次挂上墨的移动修正（墨摊让人变慢，ink.ts），各大脑 update。
//   · 每个物理子步：各大脑 fixedUpdate → 发呆的惊起了就发 enemy:alert → 彼此推开、躲开主角（nudge）→ 各 mover.settle（挡墙、上坎、贴地）
//     → 墨变老、主角踩墨摊 / 抓崖上的墨（ink.tickInk）。
//   · lateUpdate：按离镜头的远近摆形（lod.ts：25 米外隔帧、60 米外不摆），然后墨、苔点、合批网格上传。
//   · g.interact.busy（过场、卷首）时 update / fixedUpdate 停（lateUpdate 照跑，疵照常摆形）。
//     每一轮遍历的是开始时的名单：这一轮里新生的下一轮才跑，被移除的立刻不跑（墨猪分崽、遭遇清场都安全）。
//   · setAi(false)：大脑自己读 g.enemies.ai，站着不动（能挨打）。
//   · 收稿（resolved）了的大脑留在 list 里（state = 'resolved'），歇处要 reset 它；彻底拿掉用 despawn。
//   · 读档：各种疵的模块都载入以后，按存档重建点化留下的小景（scenery.restoreScenery）。

import * as THREE from 'three'
import { PLAYER_DIM, type EnemiesApi, type EnemyBrain, type EnemyCtx, type EnemyFactory, type EnemyKind, type EnemyState, type Game, type System } from '../core/types'
import { debugExt } from '../core/debug-ext'
import { KINDS } from './kinds'
import { createMover, type Mover } from './mover'
import { navTick } from './nav'
import { LodClock, ENEMY_LOD, setEnemyLod, autoEnemyLod } from './lod'
import { activeQuality } from '../ui/settings'
import { Queries } from '../player/controller'
import { drawInk, ensureInkHook, initInk, inkInfo, resetInkStats, tickInk, addPuddle, addSplat } from './ink'
import { listScenery, restoreScenery, tickScenery } from './scenery'
import { frameHooks } from './common'

interface Rec {
  brain: EnemyBrain
  mover: Mover
  ctx: EnemyCtx
  lod: LodClock
  slot: number
  /** 已经移除（遍历的快照里还在时跳过它） */
  gone?: boolean
  /** 上一个子步看到的状态（发 enemy:alert 用） */
  seen?: EnemyState
}

/** 每帧耗时的滑动窗（毫秒） */
const PERF_N = 120

export default function createEnemies(g: Game): System {
  const recs: Rec[] = []
  const brains: EnemyBrain[] = []
  const factories = new Map<EnemyKind, EnemyFactory>()
  const loading = new Map<EnemyKind, Promise<EnemyFactory>>()
  let seq = 0
  let slotSeq = 0
  let ai = true
  const perf = new Float64Array(PERF_N)
  let perfI = 0
  let perfN = 0
  let frameMs = 0

  const load = (kind: EnemyKind): Promise<EnemyFactory> => {
    const have = factories.get(kind)
    if (have) return Promise.resolve(have)
    let p = loading.get(kind)
    if (!p) {
      const loader = KINDS[kind]
      if (!loader) return Promise.reject(new Error(`没有这种疵：${kind}`))
      p = loader().then((m) => {
        factories.set(kind, m.default)
        return m.default
      })
      loading.set(kind, p)
    }
    return p
  }

  const sync = () => {
    brains.length = 0
    for (const r of recs) brains.push(r.brain)
  }

  /** 遍历用的快照（不每帧分配） */
  const iter: Rec[] = []
  const snapshot = (): Rec[] => {
    iter.length = 0
    for (const r of recs) iter.push(r)
    return iter
  }

  const remove = (id: string) => {
    const i = recs.findIndex((r) => r.ctx.id === id)
    if (i < 0) return
    const [r] = recs.splice(i, 1)
    r.gone = true
    sync()
    r.brain.dispose()
  }

  const make = (f: EnemyFactory, kind: EnemyKind, pos: THREE.Vector3, opts: Record<string, unknown>): EnemyBrain | Promise<EnemyBrain> => {
    const id = typeof opts.id === 'string' && opts.id ? opts.id : `${kind}-${++seq}`
    if (recs.some((r) => r.ctx.id === id)) remove(id)
    const yaw = typeof opts.yaw === 'number' ? opts.yaw : 0
    const mover = createMover(g, pos, yaw)
    const ctx: EnemyCtx = {
      g,
      id,
      kind,
      home: mover.pos.clone(),
      yaw,
      encounter: typeof opts.encounter === 'string' ? opts.encounter : null,
      opts,
      mover,
    }
    const add = (brain: EnemyBrain): EnemyBrain => {
      recs.push({ brain, mover, ctx, lod: new LodClock(), slot: slotSeq++ })
      sync()
      g.events.emit('enemy:spawn', { id, kind })
      return brain
    }
    const b = f(ctx)
    return b instanceof Promise ? b.then(add) : add(b)
  }

  const api: EnemiesApi = {
    async spawn(kind, pos, opts = {}) {
      // 已经载入：不经过 await，同步造好
      const f = factories.get(kind) ?? (await load(kind))
      return make(f, kind, pos, opts)
    },
    spawnSync(kind, pos, opts = {}) {
      const f = factories.get(kind)
      if (!f) throw new Error(`[enemies] ${kind} 的模块还没载入（系统 init 时会全部预载；那之前用 spawn）`)
      const b = make(f, kind, pos, opts)
      if (b instanceof Promise) throw new Error(`[enemies] ${kind} 的工厂是异步的，不能 spawnSync（它会在 promise 落定时才进 list）`)
      return b
    },
    despawn(id) {
      remove(id)
    },
    list() {
      return brains
    },
    setAi(on) {
      ai = on
    },
    get ai() {
      return ai
    },
    async preload(kinds) {
      const list = kinds ?? (Object.keys(KINDS) as EnemyKind[])
      await Promise.all(list.map(load))
    },
  }

  const busy = () => !!g.interact?.busy

  // —— 彼此推开、躲开主角：记进这一步的位移，照样过墙、坎的检查 ——
  // 推的量按 dt 算（1/120 秒的子步：每步最多 5 厘米、重叠的一半），和帧率无关。
  // 顿（dt = 0）时不推：settle 不结算，推的量会攒在 want 里，顿一完一下子弹开（量到过 150 毫秒的顿攒出 1.9 米）。
  const separate = (list: Rec[], dt: number) => {
    const pp = g.player?.state.position
    const pr = PLAYER_DIM.radius
    const k = Math.min(1, dt * 120)
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      if (a.gone) continue
      const sa = a.brain.state
      if (sa === 'resolved' || sa === 'broken') continue
      const pa = a.mover.pos
      if (pp) {
        const dx = pa.x - pp.x
        const dz = pa.z - pp.z
        const min = a.mover.radius + pr
        const d2 = dx * dx + dz * dz
        if (d2 < min * min && Math.abs(pa.y - pp.y) < 1.4) {
          const d = Math.sqrt(d2) || 1e-3
          const push = Math.min(0.08, min - d) * k
          a.mover.nudge((dx / d) * push, (dz / d) * push)
        }
      }
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        if (b.gone) continue
        const sb = b.brain.state
        if (sb === 'resolved' || sb === 'broken') continue
        const pb = b.mover.pos
        const dx = pa.x - pb.x
        const dz = pa.z - pb.z
        const min = a.mover.radius + b.mover.radius
        const d2 = dx * dx + dz * dz
        if (d2 >= min * min || Math.abs(pa.y - pb.y) > 1.0) continue
        const d = Math.sqrt(d2)
        // 正好重叠：按编号错开一个方向
        const ux = d > 1e-4 ? dx / d : Math.cos(i * 2.4 + j)
        const uz = d > 1e-4 ? dz / d : Math.sin(i * 2.4 + j)
        const push = Math.min(0.05, (min - d) * 0.5) * k
        a.mover.nudge(ux * push, uz * push)
        b.mover.nudge(-ux * push, -uz * push)
      }
    }
  }

  const camPos = new THREE.Vector3()
  const probeQ = new Queries()

  return {
    name: 'enemies',
    paced: true,
    init() {
      g.enemies = api
      initInk(g)
      void g.assets.track(
        api.preload().then(() => restoreScenery(g)),
        'enemies',
      )
      debugExt('enemyPerf', () => {
        let sum = 0
        let max = 0
        for (let i = 0; i < perfN; i++) {
          sum += perf[i]
          if (perf[i] > max) max = perf[i]
        }
        return { frames: perfN, avgMs: perfN ? sum / perfN : 0, maxMs: max, count: recs.length }
      })
      debugExt('enemyPerfReset', () => {
        perfN = 0
        perfI = 0
      })
      debugExt('enemyLod', () => ({ ...ENEMY_LOD, levels: recs.map((r) => [r.ctx.id, r.lod.level]) }))
      debugExt('setEnemyLod', (half: number, freeze: number) => setEnemyLod(half, freeze))
      // (x, y + 0.6, z) 往下 3 米第一个碰撞面的高度（测“陷进地里”用）；没有为 null
      debugExt('groundProbe', (x: number, y: number, z: number) => {
        const bvh = g.world.collider
        if (!bvh) return null
        probeQ.bvh = bvh
        return probeQ.raycast(x, y + 0.6, z, 0, -1, 0, 3, true) ? probeQ.hitPoint.y : null
      })
      debugExt('inkInfo', () => inkInfo())
      debugExt('inkReset', () => resetInkStats())
      debugExt('inkPuddle', (x: number, y: number, z: number, r = 1.1) => addPuddle(new THREE.Vector3(x, y, z), g.world.normalAt(x, z, new THREE.Vector3()), r))
      debugExt('inkSplat', (x: number, y: number, z: number, nx: number, ny: number, nz: number, r = 1.0) =>
        addSplat(new THREE.Vector3(x, y, z), new THREE.Vector3(nx, ny, nz).normalize(), r),
      )
      debugExt('sceneryList', () => listScenery().map((e) => ({ id: e.id, kind: e.kind, pos: [e.pos.x, e.pos.y, e.pos.z] })))
      debugExt('sceneryRestore', () => restoreScenery(g))
      debugExt('enemyMover', (id: string) => {
        const r = recs.find((x) => x.ctx.id === id)
        if (!r) return null
        const m = r.mover
        return { pos: [m.pos.x, m.pos.y, m.pos.z], vel: [m.vel.x, m.vel.y, m.vel.z], grounded: m.grounded, blocked: m.blocked, ground: m.groundAt(m.pos.x, m.pos.z, m.pos.y) }
      })
    },
    update(dt) {
      const t0 = performance.now()
      frameMs = 0
      if (busy()) return
      ensureInkHook(g)
      navTick(g.pace.pacedNow)
      for (const r of snapshot()) if (!r.gone) r.brain.update(dt)
      frameMs += performance.now() - t0
    },
    fixedUpdate(dt) {
      if (busy()) return
      const t0 = performance.now()
      const list = snapshot()
      for (const r of list) if (!r.gone) r.brain.fixedUpdate(dt)
      // 惊起（发呆 → 盯上主角）：enemy:alert（墨猪有自己的 boss:start，不发）
      for (const r of list) {
        if (r.gone) continue
        const st = r.brain.state
        if (r.seen === 'idle' && (st === 'alert' || st === 'windup' || st === 'strike') && r.ctx.kind !== 'mozhu') {
          g.events.emit('enemy:alert', { id: r.ctx.id, kind: r.ctx.kind })
        }
        r.seen = st
      }
      if (dt > 0) separate(list, dt)
      for (const r of list) if (!r.gone) r.mover.settle(dt)
      tickInk(dt)
      frameMs += performance.now() - t0
    },
    lateUpdate(dt) {
      const t0 = performance.now()
      camPos.copy(g.camera.position)
      autoEnemyLod(activeQuality.animLod, g.pipeline.renderScale)
      const frame = g.frame
      for (const r of snapshot()) {
        if (r.gone) continue
        const p = r.mover.pos
        const d2 = (p.x - camPos.x) ** 2 + (p.y - camPos.y) ** 2 + (p.z - camPos.z) ** 2
        const ldt = r.lod.step(dt, d2, frame, r.slot)
        if (ldt >= 0) r.brain.lateUpdate(ldt)
      }
      drawInk()
      tickScenery(dt * 1000)
      for (const f of frameHooks) f(dt)
      frameMs += performance.now() - t0
      if (recs.length) {
        perf[perfI] = frameMs
        perfI = (perfI + 1) % PERF_N
        perfN = Math.min(PERF_N, perfN + 1)
      }
    },
  }
}
