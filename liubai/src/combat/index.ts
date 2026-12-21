// 战斗：登记参战者、扫掠判定、进攻令牌、顿与白描一瞬、推开、事件。系统 'combat'（paced），实现 g.combat。
//
//   · register / list：参战者（主角由 player/action.ts 登记，id 'player'；疵由各自的大脑登记）。同 id 的顶替旧的。
//   · setEngaged：开打 / 脱战，发 combat:engage / combat:disengage（换一场时先发上一场的 'left'）。
//   · 令牌：同时出手最多 assist.maxAttackers 只；主角的形低于 30% 时只给 1 只。注销、脱战时交回。
//   · 判定 = 一道“挥”（swing）：从出手那一刻起、在这一招的 activeMs 里，笔锋沿 MoveDef.arc 从 from 扫到 to，
//     每个物理子步扫一段（sweep.ts），碰着对面阵营里还能挨打的就结算一次（每道挥对每个参战者只结算一次）：
//     调它的 onHit、发 combat:hit、按结果顿一下（每道挥只顿一次）。主角的挥由招式层开（进度跟着 actionT），
//     疵的挥由 strike 开（进度按 paced 毫秒）。没有 arc、或 activeMs ≤ 0 的招，strike 当场一次判完（原先的规则）。
//     弧差一整圈的是“圆盘”：整个窗口里圈内都算（坠、墨猪的滚和涨）。判定只读招式表，不读骨骼；隔着墙打不着。
//     疵的挥在它被打断时（大脑进了 stagger / broken / resolved，或调了 combatInternal.closeSwings）就关掉。
//   · 顿：g.pace.hold；6 米内 3 只以上疵时 ×0.6，最长 160 毫秒（点化的 200 由招式层自己顿）。
//   · 白描一瞬：开头顿 60 毫秒，接着 0.3 倍慢放，共 180 毫秒；发 pace:baimiao on / off。
//   · 推开：每个子步两边都动完以后，把主角推出疵的身子（推到的地方得容得下主角）。
//   · telegraph：账本（combat/telegraph.ts 的 TelegraphBook，画也在那个文件里），发 combat:telegraph。
//   · moves / tune：combat/moves.ts 拷出来的一份，lb.tune 热改。
//   · 停摆：g.interact.busy（有过场在演、还在卷首）时 update / fixedUpdate 什么都不做（白描一瞬照样按时收）。
//
// 给招式层（player/action.ts）的内部接口在 combatInternal：开一道挥、顿、白描一瞬、“有没有招过来”。

import * as THREE from 'three'
import { PLAYER_DIM, type CombatApi, type Combatant, type DisengageReason, type Game, type HitInfo, type HitOutcome, type MoveDef, type PlayerState, type System, type TelegraphSpec } from '../core/types'
import { Queries } from '../player/controller'
import { createMoveTable, FEEL } from './moves'
import { reachDisc, sweepArc, type SweepHit } from './sweep'
import { TelegraphBook, telegraphAnchor, TIME_EPS } from './telegraph'

/** 主角的形低于上限的这个比例：只许一只出手 */
const LOW_HP = 0.3

/** 开一道挥要给的东西 */
export interface SwingOpts {
  attacker: Combatant
  move: MoveDef
  /** 出招朝向：数字 = 定死；函数 = 每个子步现取（主角转身时笔跟着走） */
  yaw: number | (() => number)
  /** 弧上走到哪儿（0..1）：给了就按它（主角，跟着 actionT），不给就按开挥以来的 paced 毫秒 / activeMs */
  progress?: () => number
  /** 削墨（不给 = move.damage） */
  amount?: number
  heavy?: boolean
  tucked?: boolean
  /** 打实时的顿（不给 = move.hitstopMs） */
  hitstopMs?: number
  /** 每次结算之后（主角用来记命中、得墨） */
  onContact?: (c: Combatant, outcome: HitOutcome, h: HitInfo) => void
}

export interface SwingHandle {
  /** 还在判定 */
  readonly open: boolean
  /** 结算过几次 / 其中打实（'hit'）几次 */
  readonly contacts: number
  readonly hits: number
  /** 马上作废（招被打断）：这一子步不再扫 */
  close(): void
  /**
   * 判定到点了：这一子步 combat 再扫最后一段（扫到 progress() 此刻的位置，最多到 1）再关。
   * 招式层在 player 系统里换段，combat 在它之后才扫；直接 close() 会把弧尾那一段丢掉（帧率不同丢得不同）。
   */
  finish(): void
}

/** 招式层用的内部接口（不在 CombatApi 里：别的模块用不着） */
export interface CombatInternal {
  openSwing(o: SwingOpts): SwingHandle
  /** 顿一下：按人多缩、按上限截（cap = false 不截，点化用）；返回实际顿了多少毫秒 */
  hitstop(ms: number, cap?: boolean): number
  /** 白描一瞬（已经在的话不重来） */
  baimiao(): void
  readonly baimiaoOn: boolean
  /** pos 附近 radius 米里有没有招正过来：没落下的预警，或正开着的判定 */
  incoming(pos: THREE.Vector3, radius: number): boolean
  /** 主角 crowdRadius 米内还能打的疵有几只 */
  crowd(): number
  /** 这个参战者的身子已经没了（大脑了结了：成景、淡去）。按上一个子步的名单 */
  bodyGone(c: Combatant): boolean
  /** onHit 正在结算的那一招（主角的 hurt 要知道是什么线的招：双钩、虚线、朱框挡不住） */
  readonly resolving: MoveDef | null
  /**
   * 正在结算的那一招是谁出的：没登记进 combat.list 的出手者（墨猪甩出去的墨滴）也在这里，
   * 主角的 hurt 按它的 elite 给白描一瞬
   */
  readonly resolvingBy: Combatant | null
  /**
   * 别的“有招过来”：飞在半空的东西（墨猪的墨滴）没有预警、也没有开着的挥，可它确实正朝人过来——
   * 点撑该是接，不是扇。fn(pos, radius) 为真就算；返回注销函数
   */
  addIncoming(fn: (pos: THREE.Vector3, radius: number) => boolean): () => void
  /** onHit 里设为 true：这一下别按结果顿（白描一瞬自己顿过了） */
  skipHitstop: boolean
  /**
   * 关掉这个出手者（参战者或它的 id）开着的挥。疵的大脑在自己的招被打断时可以调；
   * 不调也行：大脑进了 stagger / broken / resolved，它的挥下一子步就自己关了。
   */
  closeSwings(attacker: Combatant | string): void
  /** 调试（擂台的面板画判定用）：开着的挥 */
  debugSwings(): { pos: THREE.Vector3; yaw: number; move: MoveDef; u: number; player: boolean }[]
}

export const combatInternal: { current: CombatInternal | null } = { current: null }

interface Swing extends SwingOpts {
  /** 开挥时的 pacedNow（疵的挥按它算进度） */
  born: number
  /** 上一子步扫到哪儿 */
  u: number
  done: Set<string>
  stopped: boolean
  open: boolean
  /** finish() 过：这一子步扫完就关 */
  finishing: boolean
  contacts: number
  hits: number
}

const _hit: SweepHit = { u: 0, y: 0 }

/** (x, z) 在不在这道预警管的地方（线上 margin 米内、圈里、框里，都放宽 margin） */
function onSpec(spec: TelegraphSpec, x: number, z: number, margin: number): boolean {
  const path = spec.path
  if (path && path.length) {
    const m2 = margin * margin
    if (path.length === 1) {
      const dx = x - path[0].x
      const dz = z - path[0].z
      if (dx * dx + dz * dz <= m2) return true
    }
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]
      const b = path[i]
      const ex = b.x - a.x
      const ez = b.z - a.z
      const l2 = ex * ex + ez * ez
      const k = l2 > 1e-9 ? Math.min(1, Math.max(0, ((x - a.x) * ex + (z - a.z) * ez) / l2)) : 0
      const dx = x - (a.x + ex * k)
      const dz = z - (a.z + ez * k)
      if (dx * dx + dz * dz <= m2) return true
    }
  }
  const ring = spec.ring
  if (ring && Math.hypot(x - ring.center.x, z - ring.center.z) <= ring.radius + margin) return true
  const rect = spec.rect
  if (rect) {
    // 与预警画框的转法相同：世界 = 中心 + (lx·cos + lz·sin, −lx·sin + lz·cos)
    const c = Math.cos(rect.yaw)
    const sn = Math.sin(rect.yaw)
    const dx = x - rect.center.x
    const dz = z - rect.center.z
    const lx = dx * c - dz * sn
    const lz = dx * sn + dz * c
    if (Math.abs(lx) <= rect.half[0] + margin && Math.abs(lz) <= rect.half[1] + margin) return true
  }
  return false
}
const _d = new THREE.Vector3()
const _a = new THREE.Vector3()

export default function createCombat(g: Game): System {
  const list: Combatant[] = []
  const tokens = new Set<string>()
  const book = new TelegraphBook(g)
  const moves = createMoveTable()
  const swings: Swing[] = []
  const los = new Queries()
  let encounter: string | null = null
  let baimiaoOffAt = -1

  const maxAttackers = (): number => {
    const s = g.player?.state
    const low = s && s.hpMax > 0 && s.hp < s.hpMax * LOW_HP
    return low ? 1 : Math.max(1, Math.floor(api.assist.maxAttackers))
  }

  const yawOf = (s: SwingOpts) => (typeof s.yaw === 'function' ? s.yaw() : s.yaw)

  /** 出手者胸口到对方身子中间有没有东西挡着（静态碰撞体） */
  const blocked = (a: Combatant, c: Combatant): boolean => {
    const bvh = g.world?.collider
    if (!bvh) return false
    los.bvh = bvh
    const ay = a.pos.y + Math.min(1.1, a.height * 0.6)
    const cy = c.pos.y + c.height * 0.5
    _d.set(c.pos.x - a.pos.x, cy - ay, c.pos.z - a.pos.z)
    const len = _d.length()
    if (len < 0.3) return false
    _d.multiplyScalar(1 / len)
    // 两头各让开一点：贴着地、贴着墙站的不算挡
    return los.raycast(a.pos.x + _d.x * 0.2, ay + _d.y * 0.2, a.pos.z + _d.z * 0.2, _d.x, _d.y, _d.z, Math.max(0, len - 0.2 - c.radius), false)
  }

  const crowd = (): number => {
    const p = g.player?.state.position
    if (!p) return 0
    let n = 0
    const r2 = FEEL.crowdRadius * FEEL.crowdRadius
    for (const c of list) {
      if (c.faction !== 'blight' || !c.vulnerable()) continue
      const dx = c.pos.x - p.x
      const dz = c.pos.z - p.z
      if (dx * dx + dz * dz <= r2) n++
    }
    return n
  }

  const hitstop = (ms: number, cap = true): number => {
    if (!(ms > 0)) return 0
    let k = ms
    if (crowd() >= FEEL.crowdCount) k *= FEEL.crowdScale
    if (cap) k = Math.min(FEEL.hitstopCapMs, k)
    g.pace.hold(k, 0, 'hitstop')
    return k
  }

  const baimiao = () => {
    if (baimiaoOffAt >= 0) return
    g.pace.hold(FEEL.baimiaoFreezeMs, 0, 'hitstop')
    g.pace.hold(FEEL.baimiaoMs, FEEL.baimiaoScale, 'baimiao')
    baimiaoOffAt = g.pace.now + FEEL.baimiaoMs
    g.events.emit('pace:baimiao', { on: true })
  }
  const baimiaoTick = () => {
    if (baimiaoOffAt >= 0 && g.pace.now + TIME_EPS >= baimiaoOffAt) {
      baimiaoOffAt = -1
      g.events.emit('pace:baimiao', { on: false })
    }
  }

  /** 这一下该顿多久（还没按人多、上限折算） */
  const hitstopFor = (s: Swing, outcome: HitOutcome): number => {
    if (s.attacker.faction === 'player') {
      const base = s.hitstopMs ?? s.move.hitstopMs
      if (outcome === 'hit') return base + (s.tucked ? FEEL.tuckHitstopMs : 0)
      if (outcome === 'slid') return FEEL.slidHitstopMs
      if (outcome === 'guarded' || outcome === 'parried') return base * FEEL.guardedHitstop
      return 0
    }
    if (outcome === 'hit') return s.hitstopMs ?? s.move.hitstopMs
    if (outcome === 'parried') return moves.parry?.hitstopMs ?? 140
    if (outcome === 'guarded') return (s.hitstopMs ?? s.move.hitstopMs) * FEEL.guardedHitstop
    return 0
  }

  /** 碰着了：结算一次 */
  const resolve = (s: Swing, c: Combatant, hy: number) => {
    const a = s.attacker
    _d.set(c.pos.x - a.pos.x, 0, c.pos.z - a.pos.z)
    if (_d.lengthSq() < 1e-6) {
      const y = yawOf(s)
      _d.set(-Math.sin(y), 0, -Math.cos(y))
    }
    _d.normalize()
    // 落在对方身上朝着出手者的那一面、笔锋那时的高度
    const at = new THREE.Vector3(c.pos.x - _d.x * c.radius, 0, c.pos.z - _d.z * c.radius)
    at.y = Math.min(c.pos.y + c.height - 0.05, Math.max(c.pos.y + 0.05, a.pos.y + hy))
    const amount = s.amount ?? s.move.damage
    const heavy = s.heavy ?? !!s.move.heavy
    const tucked = !!s.tucked
    const h: HitInfo = { attacker: a.id, move: s.move.id, amount, pos: at, dir: _d.clone(), heavy, tucked }
    s.done.add(c.id)
    internal.skipHitstop = false
    resolving = s.move
    resolvingBy = a
    let outcome: HitOutcome
    try {
      outcome = c.onHit(h)
    } finally {
      resolving = null
      resolvingBy = null
    }
    s.contacts++
    if (outcome === 'hit') s.hits++
    g.events.emit('combat:hit', { attacker: a.id, target: c.id, move: s.move.id, amount, pos: at.clone(), heavy, tucked, outcome })
    s.onContact?.(c, outcome, h)
    if (!s.stopped && !internal.skipHitstop) {
      const ms = hitstopFor(s, outcome)
      if (ms > 0) {
        s.stopped = true
        hitstop(ms)
      }
    }
    internal.skipHitstop = false
  }

  const sweepLists: Combatant[][] = []
  let sweepDepth = 0
  /** 一道挥扫一段 [u0, u1] */
  const sweep = (s: Swing, u0: number, u1: number) => {
    const a = s.attacker
    const arc = s.move.arc
    const yaw = yawOf(s)
    // 拷一份到复用的数组（结算里可能注销参战者），不每道挥每个子步 new 一个。
    // 结算里可能再开一道当场判完的挥（接回去的墨滴）：按嵌套层数各用一个
    const arr = (sweepLists[sweepDepth] ??= [])
    arr.length = 0
    for (let i = 0; i < list.length; i++) arr.push(list[i])
    sweepDepth++
    try {
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i]
        if (!s.open) return
        if (c === a || c.faction === a.faction || s.done.has(c.id) || !c.vulnerable()) continue
        let hy = 0.9
        if (arc) {
          if (!sweepArc(arc, u0, u1, a.pos.x, a.pos.y, a.pos.z, yaw, c.pos.x, c.pos.y, c.pos.z, c.radius, c.height, _hit)) continue
          hy = _hit.y
        } else if (!reachDisc(s.move, a.pos.x, a.pos.y, a.pos.z, c.pos.x, c.pos.y, c.pos.z, c.radius, c.height)) continue
        if (blocked(a, c)) continue
        resolve(s, c, hy)
      }
    } finally {
      sweepDepth--
    }
  }

  const openSwing = (o: SwingOpts): SwingHandle => {
    const s: Swing = { ...o, born: g.pace.pacedNow, u: 0, done: new Set(), stopped: false, open: true, finishing: false, contacts: 0, hits: 0 }
    swings.push(s)
    return {
      get open() {
        return s.open
      },
      get contacts() {
        return s.contacts
      },
      get hits() {
        return s.hits
      },
      close() {
        s.open = false
      },
      finish() {
        if (s.open) s.finishing = true
      },
    }
  }

  /** 出手的疵被打断了（大脑进了硬直、被打破、已了结）：它的招不再算数。Boss 不硬直，就一直算 */
  const interrupted = (a: Combatant): boolean => {
    if (a.faction !== 'blight') return false
    const brains = g.enemies?.list()
    if (!brains) return false
    for (const b of brains) if (b.combatant === a) return b.state === 'stagger' || b.state === 'broken' || b.state === 'resolved'
    return false
  }

  /** 每个子步：开着的挥各往前扫一段 */
  const stepSwings = () => {
    for (let i = 0; i < swings.length; i++) {
      const s = swings[i]
      if (s.open && interrupted(s.attacker)) s.open = false
      if (s.open) {
        const act = Math.max(1e-6, s.move.activeMs)
        let u1 = s.progress ? s.progress() : (g.pace.pacedNow - s.born + TIME_EPS) / act
        u1 = Math.min(1, Math.max(s.u, Number.isFinite(u1) ? u1 : 1))
        sweep(s, s.u, u1)
        s.u = u1
        if (u1 >= 1 || s.finishing) s.open = false
      }
      if (!s.open) swings.splice(i--, 1)
    }
  }

  const pushQ = new Queries()
  /** 已经了结（成景、淡去）的疵：身子没了，不推、不挡前冲（胶囊空壳大脑了结后还会重新登记）。每个子步更新 */
  const gone = new Set<Combatant>()
  const updateGone = () => {
    gone.clear()
    for (const b of g.enemies?.list() ?? []) if (b.state === 'resolved') gone.add(b.combatant)
  }
  /**
   * 主角钻进了疵的身子：推出来（推到的地方容得下才推），朝里的速度去掉。
   * 每一遍把所有压着的疵的“推出量”加起来一起推（夹在两只中间时合起来是往侧面挤出去，逐只推会来回弹）；
   * 正推被墙、坎挡住就斜着推（贴着墙滑出来）。最多推几遍
   */
  const separate = () => {
    const pl = g.player
    if (!pl || pl.frozen || pl.carrying) return
    const bvh = g.world?.collider
    if (!bvh) return
    pushQ.bvh = bvh
    const s = pl.state
    for (let pass = 0; pass < 8; pass++) if (!separateOnce(s, s.position)) break
  }

  /** 正推挡住时依次试的偏角（弧度） */
  const SLIDE = [0, 0.5, -0.5, 1.0, -1.0, 1.4, -1.4]
  /** 推到离身子表面还有这么一点（米）：刚好贴着的那只也算进“合起来推”，夹缝里才挤得出去 */
  const SKIN = 0.02

  /** 推一遍；推过返回 true（压着的都推开了、或者哪儿都推不动，返回 false） */
  const separateOnce = (s: PlayerState, p: THREE.Vector3): boolean => {
    let sx = 0
    let sz = 0
    let n = 0
    for (const c of list) {
      if (c.faction !== 'blight' || gone.has(c)) continue
      if (p.y > c.pos.y + c.height || p.y + PLAYER_DIM.height < c.pos.y) continue
      const dx = p.x - c.pos.x
      const dz = p.z - c.pos.z
      const d = Math.hypot(dx, dz)
      const min = PLAYER_DIM.radius + (c.radiusToward && d > 1e-4 ? c.radiusToward(dx, dz) : c.radius) + SKIN
      if (d >= min - 1e-4) continue
      let nx: number
      let nz: number
      if (d > 1e-4) {
        nx = dx / d
        nz = dz / d
      } else {
        nx = Math.sin(s.yaw)
        nz = Math.cos(s.yaw)
      }
      // 朝里的速度去掉：推不出去（夹在墙和疵中间）也不再往里钻
      const vi = s.velocity.x * nx + s.velocity.z * nz
      if (vi < 0) {
        s.velocity.x -= nx * vi
        s.velocity.z -= nz * vi
      }
      sx += nx * (min - d)
      sz += nz * (min - d)
      n++
    }
    if (!n) return false
    let len = Math.hypot(sx, sz)
    if (len < 1e-4) {
      // 正好夹在正中：往身子朝向的侧面挤
      sx = Math.cos(s.yaw) * 1e-3
      sz = -Math.sin(s.yaw) * 1e-3
      len = 1e-3
    }
    const ux0 = sx / len
    const uz0 = sz / len
    for (const a of SLIDE) {
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const ux = ux0 * ca - uz0 * sa
      const uz = uz0 * ca + ux0 * sa
      // 斜着推：沿原方向的分量仍是 len，所以多走 1/cos
      const t = len / Math.max(0.3, ca) + 1e-4
      const tx = p.x + ux * t
      const tz = p.z + uz * t
      if (pushQ.overlaps(tx, p.y, tz, 0.3, PLAYER_DIM.height, PLAYER_DIM.radius - 0.04)) continue
      p.x = tx
      p.z = tz
      return true
    }
    return false
  }

  let resolving: MoveDef | null = null
  let resolvingBy: Combatant | null = null
  const extraIncoming: ((pos: THREE.Vector3, radius: number) => boolean)[] = []

  const internal: CombatInternal = {
    openSwing,
    hitstop,
    baimiao,
    get baimiaoOn() {
      return baimiaoOffAt >= 0
    },
    incoming(pos, radius) {
      const r2 = radius * radius
      const near = (x: number, z: number) => (x - pos.x) * (x - pos.x) + (z - pos.z) * (z - pos.z) <= r2
      for (const e of book.list) {
        if (e.cancelled || e.progress >= 1) continue
        const o = list.find((c) => c.id === e.spec.owner)
        if (o ? near(o.pos.x, o.pos.z) : near(telegraphAnchor(e.spec, _a).x, _a.z)) return true
        // 出手的在 radius 外，但我站在它这一招的线上、圈里、框里（墨猪 9 米外甩墨、长线的滚）
        if (onSpec(e.spec, pos.x, pos.z, FEEL.incomingMargin)) return true
      }
      for (const s of swings) if (s.open && s.attacker.faction !== 'player' && near(s.attacker.pos.x, s.attacker.pos.z)) return true
      for (const f of extraIncoming) if (f(pos, radius)) return true
      return false
    },
    addIncoming(fn) {
      extraIncoming.push(fn)
      return () => {
        const i = extraIncoming.indexOf(fn)
        if (i >= 0) extraIncoming.splice(i, 1)
      }
    },
    crowd,
    bodyGone: (c) => gone.has(c),
    get resolving() {
      return resolving
    },
    get resolvingBy() {
      return resolvingBy
    },
    skipHitstop: false,
    closeSwings(attacker) {
      for (const s of swings) if (s.attacker === attacker || s.attacker.id === attacker) s.open = false
    },
    debugSwings: () => swings.filter((s) => s.open).map((s) => ({ pos: s.attacker.pos, yaw: yawOf(s), move: s.move, u: s.u, player: s.attacker.faction === 'player' })),
  }

  const api: CombatApi = {
    register(c) {
      // 同 id 的顶替旧的（令牌、预警按 id 记，留给新的）
      const old = list.findIndex((o) => o.id === c.id)
      if (old >= 0) {
        const prev = list[old]
        if (api.lock === prev) api.lock = null
        for (const s of swings) if (s.attacker === prev) s.open = false
        list.splice(old, 1)
      }
      list.push(c)
      return () => {
        const i = list.indexOf(c)
        // 已经被同 id 的新参战者顶掉了：令牌、预警归新的那个，不动
        if (i < 0) return
        list.splice(i, 1)
        tokens.delete(c.id)
        book.cancelOwner(c.id)
        for (const s of swings) if (s.attacker === c) s.open = false
        if (api.lock === c) api.lock = null
      }
    },
    get list() {
      return list
    },
    get engaged() {
      return encounter !== null
    },
    get encounter() {
      return encounter
    },
    setEngaged(next, reason: DisengageReason = 'left') {
      if (next === encounter) return
      if (encounter !== null) {
        const was = encounter
        encounter = null
        tokens.clear()
        g.events.emit('combat:disengage', { encounter: was, reason: next === null ? reason : 'left' })
      }
      if (next !== null) {
        encounter = next
        g.events.emit('combat:engage', { encounter: next })
      }
    },
    lock: null,
    requestToken(id) {
      if (tokens.has(id)) return true
      if (tokens.size >= maxAttackers()) return false
      tokens.add(id)
      return true
    },
    releaseToken(id) {
      tokens.delete(id)
    },
    get tokens() {
      return [...tokens]
    },
    strike(attacker, move, yaw) {
      g.events.emit('combat:swing', { who: attacker.id, move: move.id, pos: attacker.pos.clone(), yaw })
      // 同一个出手者的上一道挥到此为止
      for (const s of swings) if (s.attacker === attacker) s.open = false
      const sw: Swing = { attacker, move, yaw, born: g.pace.pacedNow, u: 0, done: new Set(), stopped: false, open: true, finishing: false, contacts: 0, hits: 0 }
      if (!move.arc || !(move.activeMs > 0)) {
        // 原先的规则：当场一次判完
        sweep(sw, 0, 1)
        return
      }
      swings.push(sw)
    },
    telegraph(spec: TelegraphSpec) {
      return book.add(spec)
    },
    get telegraphs() {
      return book.list
    },
    assist: { window: 1, damageTaken: 1, maxAttackers: 2 },
    moves,
    tune(moveId, patch) {
      const m = moves[moveId]
      if (!m) {
        console.warn(`[combat] tune：没有这一招 ${moveId}`)
        return
      }
      const { id: _id, ...rest } = patch
      Object.assign(m, rest)
      if (patch.arc) m.arc = { ...patch.arc }
    },
    god: false,
  }

  const busy = () => !!g.interact?.busy

  return {
    name: 'combat',
    paced: true,
    init() {
      g.combat = api
      combatInternal.current = internal
    },
    update() {
      // 过场里预警的钟也停（见 combat/telegraph.ts）
      const b = busy()
      book.tick(b)
      baimiaoTick()
      if (b) return
      book.prune()
      // 拿着令牌的已经不在了：交回
      if (tokens.size) for (const id of [...tokens]) if (!list.some((c) => c.id === id)) tokens.delete(id)
    },
    fixedUpdate() {
      baimiaoTick()
      if (busy()) return
      updateGone()
      stepSwings()
      separate()
    },
  }
}
