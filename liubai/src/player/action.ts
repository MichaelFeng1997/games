// 招式层（ActionDriver）：轻笔三连、重笔、撑（接 / 挡 / 扇）、让、坠、啄、点化，受击、伞被打翻、倒下。
//
// 读输入，写 PlayerState 的 action / actionT / iframe / guarding / hp / ink，经 setActionHook 给控制器速度覆盖、
// 转身锁和按键屏蔽；判定交给 combat（combatInternal.openSwing：笔锋沿 MoveDef.arc 扫，进度跟着 actionT）。
//
// 时间：一律按 paced 的毫秒（player 是 paced 系统，顿的时候 dt = 0，actionT 停住）。
//   · update（每帧开头，控制器锁存输入之后）：读按键 → 缓冲（150 毫秒，后按的盖掉先按的），能出就当场出（actionT 从 0 起）。
//   · fixedUpdate（每个物理子步，控制器之前）：actionT 往前走、换段（前摇 → 判定 → 收势）、开关判定、到了取消点就出缓冲里的。
//   · hook（同一子步里控制器问的）：按此刻的招给覆盖。
//   · lateUpdate：锁定点、气的上限（见 holdStamina）。
// state.action / actionT 的约定见 combat/moves.ts 的文件头（动画照它做）。
//
// 情境：地面 左键 轻笔（对着褪成炭稿的疵 = 点化）、Q 重笔、右键 撑、C 让（只在交战中；不交战时 C 照旧挂崖沿）；
// 空中 / 滑翔 左键、Q 都是坠，右键 接；攀爬 左键 啄；游泳、船上、坐着、过场里什么都不出。没提笔之前不能出笔。

import * as THREE from 'three'
import { PIGMENT_ORDER, PLAYER_DIM, type ActionOverride, type Combatant, type EnemyBrain, type Game, type HitInfo, type HitOutcome, type MoveDef, type PlayerState } from '../core/types'
import { combatInternal, type SwingHandle } from '../combat/index'
import { FEEL } from '../combat/moves'
import { createFeelHud } from '../combat/feelhud'
import { debugExt } from '../core/debug-ext'

export interface ActionDriver {
  /** player 系统 init 的最后调一次（g.player 已经挂上） */
  init(): void
  update(dt: number): void
  fixedUpdate(dt: number): void
  lateUpdate(dt: number): void
  /** PlayerApi.hurt 的实现 */
  hurt(h: HitInfo): HitOutcome
  /** 主角的 Combatant（登记给 g.combat 的那一个） */
  readonly combatant: Combatant
}

/** 实测记录（擂台的 &hud=ms、测试脚本读）：时刻都是 g.pace 的毫秒 */
export interface ActionLogEntry {
  seq: number
  action: string
  /** 开始、判定开始、收势开始、结束（pacedNow）；没到那一段为 -1 */
  start: number
  active: number
  recover: number
  end: number
  /** 开始、结束时的真实时间（pace.now） */
  realStart: number
  realEnd: number
  /** 这一招里顿掉的毫秒（真实 − paced） */
  hitstop: number
  hit: boolean
  tucked: boolean
  amount: number
  /** 怎么结束的：'done' 走完 / 'cancel' 被下一招取消 / 'hurt' 被打断 / 'abort' 情境变了 */
  how: string
}

type Intent = 'attack' | 'heavy' | 'guard' | 'dodge'

/** 锁定点：胸口的高度 */
const LOCK_Y = 1.1
const LIGHT = ['dian', 'pie', 'na'] as const
const LOG_MAX = 200
/** 双钩、虚线、朱框：挡不住，也接不了 */
const UNBLOCKABLE = new Set(['double', 'dashed', 'seal'])

interface Act {
  id: string
  move: MoveDef | null
  /** 招内的钟（毫秒，paced）：判定窗口按它算，[windupMs, windupMs+activeMs) 是判定。重笔从 windupMs 起、坠落下时停住 */
  t: number
  /** 这一招开始以来的毫秒（paced），就是 state.actionT */
  el: number
  /** 0 前摇 1 判定 2 收势 */
  phase: number
  /** 判定里打实过（'hit'） */
  hit: boolean
  swing: SwingHandle | null
  /** 出笔时对着的（锁定的、软吸附到的、点化的） */
  aim: Combatant | null
  /** 没有目标时朝哪（弧度）；null = 不转 */
  aimYaw: number | null
  /** 前冲 / 让 / 击退的方向（单位向量） */
  dx: number
  dz: number
  tucked: boolean
  amount: number
  hitstopMs: number
  /** 坠：起跳处高度、落地没有 */
  y0: number
  landed: boolean
  /** 点化的那一只 */
  brain: EnemyBrain | null
  /** 接：窗口（毫秒）、接准了没有；让：让空了没有 */
  window: number
  done: boolean
  /** 受击、伞被打翻：多长 */
  dur: number
  push: number
  log: ActionLogEntry
}

export function createActionDriver(g: Game, state: PlayerState): ActionDriver {
  let unregister: (() => void) | null = null
  /** player:fall 发过了（形回到 0 以上才重置） */
  let fallen = false
  const lockPoint = new THREE.Vector3()

  let cur: Act | null = null
  let buffer: { intent: Intent; age: number } | null = null
  /** 轻笔连段：上一笔是第几笔、什么时候收完的（pacedNow） */
  let lastLight = -1
  let lastLightEnd = -Infinity
  /** 藏锋：上一笔收完（或被取消）的时刻；接准、让空给的藏锋到什么时候作废 */
  let lastStrokeEnd = -Infinity
  let tuckUntil = -Infinity
  /** 上一次按撑（接）的时刻：400 内连按缩窗口 */
  let lastParryPress = -Infinity
  /** 受击之后的短暂无敌（毫秒） */
  let grace = 0
  /** 我扣的气：regenDelay 内不许控制器回上来（见 holdStamina） */
  let staminaCeil = Infinity
  let staminaHoldMs = 0
  /** 墨：多久没在打了（毫秒） */
  let calmMs = 0
  /** 这一群（交战以来进过 40 米的疵） */
  const group = new Set<string>()
  /** 正在打哪个 Boss（boss:start / boss:end） */
  let boss: string | null = null
  const log: ActionLogEntry[] = []
  let logSeq = 0

  const pace = () => g.pace
  const now = () => g.pace.pacedNow
  const internal = () => combatInternal.current
  const moves = () => g.combat?.moves

  const me: Combatant = {
    id: 'player',
    faction: 'player',
    kind: 'player',
    pos: state.position,
    radius: PLAYER_DIM.radius,
    height: PLAYER_DIM.height,
    get ink() {
      return state.hp
    },
    set ink(v: number) {
      state.hp = v
    },
    get inkMax() {
      return state.hpMax
    },
    set inkMax(v: number) {
      state.hpMax = v
    },
    lockable: false,
    lockPoint,
    // 无敌（让、点化、受击后）也让 combat 来结算：hurt 返回 'immune'，“让空”要在那一刻判
    vulnerable: () => cur?.id !== 'fall',
    onHit: (h) => g.player.hurt(h),
  }

  /** combat 系统在 player 之后才起来：第一次看见它时登记 */
  const ensureRegistered = () => {
    if (!unregister && g.combat) unregister = g.combat.register(me)
  }

  // ───────────── 小件 ─────────────

  const fwdX = (yaw: number) => -Math.sin(yaw)
  const fwdZ = (yaw: number) => -Math.cos(yaw)
  const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz)
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
  const window = () => Math.max(0.1, g.combat?.assist.window ?? 1)

  /** 擂台上笔总在手边（那里不走开场、不读存档） */
  const lab = new URLSearchParams(location.search).get('lab') === 'combat'
  const hasBrush = () => lab || g.save?.data?.brush !== false
  const engaged = () => !!g.combat?.engaged
  /** 能不能出招：过场里、骑着、坐着、不受控时都不行 */
  const free = () => state.control && !g.interact?.busy && !g.player.carrying

  const spendStamina = (amount: number) => {
    if (!(amount > 0)) return
    state.stamina = Math.max(0, state.stamina - amount)
    staminaCeil = state.stamina
    staminaHoldMs = 800
    if (state.stamina <= 0 && !state.exhausted) {
      state.exhausted = true
      g.events.emit('player:exhausted', {})
    }
  }
  /** 我扣过气以后 0.8 秒内、举伞挡着的时候，控制器不许把气回上来（它只认自己扣的） */
  const holdStamina = () => {
    if (staminaHoldMs <= 0 && !state.guarding) {
      staminaCeil = Infinity
      return
    }
    if (state.stamina > staminaCeil) state.stamina = staminaCeil
    else staminaCeil = state.stamina
  }

  const addInk = (v: number) => {
    state.ink = Math.min(state.inkMax, Math.max(0, state.ink + v))
  }
  const addHp = (v: number) => {
    if (state.hp <= 0) return
    state.hp = Math.min(state.hpMax, state.hp + v)
  }

  /** 方向参照：推着摇杆就是推的方向，不推就是身子朝向 */
  const refYaw = () => (state.wish.lengthSq() > 0.09 ? yawTo(state.wish.x, state.wish.z) : state.yaw)

  /** 到对方身子表面的水平距离、方位（相对 yaw） */
  const surf = (c: Combatant) => Math.max(0, Math.hypot(c.pos.x - state.position.x, c.pos.z - state.position.z) - c.radius)
  const bearingTo = (yaw: number, x: number, z: number) => wrap(yawTo(x - state.position.x, z - state.position.z) - yaw)

  /** 出笔对着谁：锁定的 → 软吸附（前方 60°、4 米内最近的） */
  const pickAim = (): Combatant | null => {
    const c = g.combat
    if (!c) return null
    const lock = c.lock
    if (lock && lock.faction !== 'player' && lock.vulnerable()) return lock
    const ref = refYaw()
    let best: Combatant | null = null
    let bd = Infinity
    for (const o of c.list) {
      if (o.faction === 'player' || !o.vulnerable()) continue
      if (Math.abs(o.pos.y - state.position.y) > 2.5) continue
      const d = surf(o)
      if (d > FEEL.softAimDist || d >= bd) continue
      if (Math.abs(bearingTo(ref, o.pos.x, o.pos.z)) > FEEL.softAimArc) continue
      best = o
      bd = d
    }
    return best
  }

  /** 对着褪成炭稿的疵：点化 */
  const pickDianhua = (): EnemyBrain | null => {
    const list = g.enemies?.list()
    if (!list) return null
    const ref = refYaw()
    let best: EnemyBrain | null = null
    let bd = Infinity
    for (const b of list) {
      if (b.state !== 'broken') continue
      const c = b.combatant
      if (Math.abs(c.pos.y - state.position.y) > 2) continue
      const d = surf(c)
      if (d > FEEL.dianhuaReach || d >= bd) continue
      if (d > 0.6 && Math.abs(bearingTo(ref, c.pos.x, c.pos.z)) > FEEL.dianhuaArc) continue
      best = b
      bd = d
    }
    return best
  }

  // ───────────── 记录 ─────────────

  const newLog = (id: string): ActionLogEntry => {
    const e: ActionLogEntry = { seq: ++logSeq, action: id, start: now(), active: -1, recover: -1, end: -1, realStart: pace().now, realEnd: -1, hitstop: 0, hit: false, tucked: false, amount: 0, how: '' }
    log.push(e)
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
    return e
  }
  const closeLog = (e: ActionLogEntry, how: string) => {
    if (e.end >= 0) return
    e.end = now()
    e.realEnd = pace().now
    e.hitstop = Math.max(0, e.realEnd - e.realStart - (e.end - e.start))
    e.how = how
    hud?.dirty()
  }

  // ───────────── 起、收 ─────────────

  const start = (id: string, move: MoveDef | null, t = 0): Act => {
    if (cur) end('cancel')
    const a: Act = {
      id,
      move,
      t,
      el: 0,
      phase: 0,
      hit: false,
      swing: null,
      aim: null,
      aimYaw: null,
      dx: fwdX(state.yaw),
      dz: fwdZ(state.yaw),
      tucked: false,
      amount: move?.damage ?? 0,
      hitstopMs: move?.hitstopMs ?? 0,
      y0: state.position.y,
      landed: false,
      brain: null,
      window: 0,
      done: false,
      dur: 0,
      push: 0,
      log: newLog(id),
    }
    cur = a
    state.action = id
    state.actionT = 0
    return a
  }

  const end = (how: string) => {
    const a = cur
    if (!a) return
    a.swing?.close()
    if (LIGHT.includes(a.id as (typeof LIGHT)[number])) lastLightEnd = now()
    // 藏锋的“停”从这一笔收完（或被取消）算起：笔离了纸、手空下来才算停。前摇里就被打断的不算落过笔
    if (a.phase >= 1 && isStroke(a.id)) lastStrokeEnd = now()
    closeLog(a.log, how)
    cur = null
    state.action = null
    state.actionT = 0
  }

  const isStroke = (id: string) => id === 'dian' || id === 'pie' || id === 'na' || id === 'heavy.shu' || id === 'heavy.heng'

  /** 藏锋：上一笔收完后停够了，或者接准、让空给的还没作废 */
  const takeTuck = (): boolean => {
    const t = now()
    // 正从一笔里取消过来：没停
    const last = cur && isStroke(cur.id) && cur.phase >= 1 ? t : lastStrokeEnd
    if (t <= tuckUntil || t - last >= FEEL.tuckPauseMs - 1e-6) {
      tuckUntil = -Infinity
      return true
    }
    return false
  }
  const armTuck = () => {
    tuckUntil = now() + FEEL.tuckKeepMs
  }

  /** 判定开始 */
  const enterActive = (a: Act) => {
    a.phase = 1
    a.log.active = now()
    const m = a.move
    if (!m) return
    if (a.id === 'dianhua') {
      landDianhua(a)
      return
    }
    if (a.id === 'dodge' || a.id === 'parry' || a.id === 'guard') return
    // 出笔：发 swing、开判定
    g.events.emit('combat:swing', { who: 'player', move: a.id, pos: state.position.clone(), yaw: state.yaw })
    const ci = internal()
    if (!ci || !m.arc) return
    const W = m.windupMs
    const A = Math.max(1e-6, m.activeMs)
    a.swing = ci.openSwing({
      attacker: me,
      move: m,
      yaw: () => state.yaw,
      progress: () => (a.t - W) / A,
      amount: a.amount,
      tucked: a.tucked,
      hitstopMs: a.hitstopMs,
      onContact: (c, outcome) => {
        if (outcome !== 'hit') return
        a.hit = true
        a.log.hit = true
        if (a.amount > 0) addInk(a.amount * FEEL.inkPerDamage)
      },
    })
  }

  /** 判定结束：combat 在这一子步里还要把弧尾那一段扫完（finish，不是 close） */
  const enterRecover = (a: Act) => {
    a.phase = 2
    a.log.recover = now()
    a.swing?.finish()
    a.swing = null
  }

  /** 收势完：挥空的多收 whiffExtraMs */
  const endAt = (a: Act): number => {
    const m = a.move!
    return m.windupMs + m.activeMs + m.recoverMs + (a.hit ? 0 : m.whiffExtraMs ?? 0)
  }

  /** 取消点：打中了判定一结束就行；挥空要多等 whiffExtraMs；不许取消的招等收完 */
  const cancelAt = (a: Act): number => {
    const m = a.move!
    if (!m.cancelAfterHit) return endAt(a)
    return m.windupMs + m.activeMs + (a.hit ? 0 : m.whiffExtraMs ?? 0)
  }

  /** 这一刻能不能被 intent 取消 */
  const canCancel = (intent: Intent): boolean => {
    const a = cur
    if (!a) return true
    switch (a.id) {
      case 'heavy.charge':
        return intent === 'dodge' || intent === 'guard'
      case 'guard':
        return intent !== 'guard'
      case 'parry':
        // 接准了马上能还手；没接准：收势里过 100 毫秒才能走
        return a.done || (a.phase === 2 && a.t >= a.window + 100 - 1e-6)
      case 'dodge':
        if (intent === 'dodge') return false
        return a.phase === 2
      case 'dianhua':
      case 'hurt.light':
      case 'hurt.heavy':
      case 'guard.break':
      case 'fall':
        return false
      case 'plunge':
        return a.landed && a.t >= cancelAt(a) - 1e-6
      default:
        if (!a.move) return false
        return a.t >= cancelAt(a) - 1e-6
    }
  }

  // ───────────── 各招 ─────────────

  const startLight = (): boolean => {
    const t = now()
    // 正在一笔里取消过来，或者上一笔收完没多久：接下一笔
    const chain = cur && LIGHT.includes(cur.id as (typeof LIGHT)[number]) ? true : lastLight >= 0 && t - lastLightEnd <= FEEL.comboGraceMs
    const idx = chain ? (lastLight + 1) % 3 : 0
    const m = moves()?.[LIGHT[idx]]
    if (!m) return false
    const tucked = takeTuck()
    const a = start(LIGHT[idx], m)
    lastLight = idx
    a.tucked = tucked
    a.log.tucked = tucked
    a.amount = m.damage * (tucked ? FEEL.tuckDamage : 1)
    a.log.amount = a.amount
    aimStroke(a)
    return true
  }

  /** 出笔前定朝向：锁定 / 软吸附的目标；没有就按推的方向 */
  const aimStroke = (a: Act) => {
    a.aim = pickAim()
    a.aimYaw = a.aim ? null : state.wish.lengthSq() > 0.09 ? yawTo(state.wish.x, state.wish.z) : null
  }

  const startCharge = (): boolean => {
    const m = moves()?.['heavy.shu']
    if (!m) return false
    const tucked = takeTuck()
    const a = start('heavy.charge', null)
    a.tucked = tucked
    aimStroke(a)
    return true
  }

  /** 蓄力出手：没蓄满（或笔是枯的、墨不够）是竖劈，蓄满是横扫 */
  const releaseCharge = (a: Act) => {
    const ms = moves()
    const shu = ms?.['heavy.shu']
    const heng = ms?.['heavy.heng']
    if (!shu) {
      end('abort')
      return
    }
    const charge = a.t
    const max = shu.chargeMaxMs ?? shu.windupMs
    const full = heng && charge >= heng.windupMs - 1e-6 && state.inkUnlocked && state.ink >= (heng.inkCost ?? 0)
    const tucked = a.tucked
    const aim = a.aim
    const aimYaw = a.aimYaw
    const m = full ? heng! : shu
    if (full) addInk(-(heng!.inkCost ?? 0))
    const k = full ? 1 : Math.min(1, Math.max(0, (charge - shu.windupMs) / Math.max(1, max - shu.windupMs)))
    const base = full ? m.damage : m.damage + ((m.damageMax ?? m.damage) - m.damage) * k
    const n = start(m.id, m, m.windupMs)
    n.tucked = tucked
    n.log.tucked = tucked
    n.amount = base * (tucked ? FEEL.tuckDamage : 1)
    n.log.amount = n.amount
    n.aim = aim
    n.aimYaw = aimYaw
    // 一换过来就是判定
    enterActive(n)
  }

  const startPlunge = (): boolean => {
    const m = moves()?.plunge
    if (!m) return false
    const a = start('plunge', m)
    a.y0 = state.position.y
    a.aim = pickAim()
    return true
  }

  /** 坠落地：按落差定伤害和顿，开判定 */
  const landPlunge = (a: Act) => {
    const m = a.move!
    a.landed = true
    const h = Math.min(FEEL.plungeMaxH, Math.max(0, a.y0 - state.position.y))
    const k = h / FEEL.plungeMaxH
    a.amount = m.damage + ((m.damageMax ?? m.damage) - m.damage) * k
    a.hitstopMs = m.hitstopMs + ((m.hitstopMaxMs ?? m.hitstopMs) - m.hitstopMs) * k
    a.log.amount = a.amount
    a.t = m.windupMs
    g.events.emit('combat:plunge', { pos: state.position.clone(), height: h })
    enterActive(a)
  }

  const startPeck = (): boolean => {
    const m = moves()?.peck
    if (!m) return false
    start('peck', m)
    return true
  }

  const startDianhua = (b: EnemyBrain): boolean => {
    const m = moves()?.dianhua
    if (!m) return false
    const a = start('dianhua', m)
    a.brain = b
    a.aim = b.combatant
    return true
  }

  /** 点化落笔：它成景；回形回墨；一群里的最后一只给白描一瞬，不然顿 200 */
  const landDianhua = (a: Act) => {
    const b = a.brain
    g.events.emit('combat:swing', { who: 'player', move: 'dianhua', pos: state.position.clone(), yaw: state.yaw })
    if (!b || b.state !== 'broken') return
    b.resolve('dianhua')
    a.hit = true
    a.log.hit = true
    addHp(FEEL.hpDianhua)
    addInk(FEEL.inkDianhua)
    const ci = internal()
    // 一群（至少两只）里最后一只：这一群别的都已经成景、散了
    let last = group.size >= 2 && group.has(b.combatant.id)
    if (last) {
      for (const o of g.enemies?.list() ?? []) {
        if (o === b || !group.has(o.combatant.id)) continue
        if (o.state !== 'resolved') {
          last = false
          break
        }
      }
    }
    if (last && ci) {
      group.clear()
      ci.baimiao()
    } else ci?.hitstop(a.move!.hitstopMs, false)
  }

  /** 撑：有招过来是接，没有是扇 */
  const startGuardTap = (): boolean => {
    const ms = moves()
    const ci = internal()
    const air = state.move !== 'ground'
    const incoming = !ci || ci.incoming(state.position, FEEL.incomingRadius)
    if (incoming || air) {
      const m = ms?.parry
      if (!m) return false
      const t = now()
      const mash = t - lastParryPress <= FEEL.parryMashMs
      lastParryPress = t
      const a = start('parry', m)
      // 接没有前摇：一按下就是窗口
      a.phase = 1
      a.log.active = a.log.start
      a.window = (mash ? FEEL.parryMashWindowMs : m.activeMs) * window()
      a.aim = pickAim()
      return true
    }
    const m = ms?.fan
    if (!m) return false
    const a = start('fan', m)
    aimStroke(a)
    return true
  }

  /** 举伞。open = 伞已经开着（从接、扇过来），前摇算走完了；不然要先撑开 windupMs */
  const startGuard = (open = true) => {
    const m = moves()?.guard
    if (!m) {
      end('abort')
      return
    }
    const a = start('guard', m, open ? m.windupMs : 0)
    if (open) {
      a.phase = 1
      a.log.active = a.log.start
    }
  }

  const startDodge = (): boolean => {
    const m = moves()?.dodge
    if (!m || state.exhausted || state.stamina <= 0) return false
    const a = start('dodge', m)
    // 推着方向就往那边让；不推就往后撤
    if (state.wish.lengthSq() > 0.04) {
      const l = Math.hypot(state.wish.x, state.wish.z)
      a.dx = state.wish.x / l
      a.dz = state.wish.z / l
      a.aimYaw = g.combat?.lock ? null : yawTo(a.dx, a.dz)
    } else {
      a.dx = -fwdX(state.yaw)
      a.dz = -fwdZ(state.yaw)
      a.aimYaw = null
    }
    a.aim = g.combat?.lock ?? null
    spendStamina(m.staminaCost ?? 0)
    g.events.emit('combat:dodge', { pos: state.position.clone(), perfect: false })
    return true
  }

  /** 挨打的硬直（轻 / 重）：顺着来势退几步 */
  const startHurt = (heavy: boolean, h: HitInfo) => {
    const a = start(heavy ? 'hurt.heavy' : 'hurt.light', null)
    a.dur = heavy ? FEEL.hurtHeavyMs : FEEL.hurtLightMs
    a.push = heavy ? FEEL.hurtHeavyPush : FEEL.hurtLightPush
    const l = Math.hypot(h.dir.x, h.dir.z)
    if (l > 1e-4) {
      a.dx = h.dir.x / l
      a.dz = h.dir.z / l
    } else {
      a.dx = -fwdX(state.yaw)
      a.dz = -fwdZ(state.yaw)
    }
    // 转过去看着打来的那一边
    a.aimYaw = yawTo(-a.dx, -a.dz)
    grace = a.dur + (heavy ? FEEL.hurtHeavyGraceMs : FEEL.hurtLightGraceMs)
    // 硬直没有前摇、判定：记录里整段算收势
    a.log.active = a.log.recover = a.log.start
  }

  const startGuardBreak = () => {
    const a = start('guard.break', null)
    a.dur = FEEL.guardBreakMs
    a.log.active = a.log.recover = a.log.start
  }

  /** 按缓冲里的出招 */
  const tryStart = (intent: Intent): boolean => {
    const m = state.move
    switch (intent) {
      case 'attack':
        if (!hasBrush()) return false
        if (m === 'ground') {
          const b = pickDianhua()
          return b ? startDianhua(b) : startLight()
        }
        if (m === 'air' || m === 'glide') return startPlunge()
        if (m === 'climb') return startPeck()
        return false
      case 'heavy':
        if (!hasBrush()) return false
        if (m === 'ground') return startCharge()
        if (m === 'air' || m === 'glide') return startPlunge()
        return false
      case 'guard':
        if (m === 'ground' || m === 'air' || m === 'glide') return startGuardTap()
        return false
      case 'dodge':
        if (m === 'ground' && engaged()) return startDodge()
        return false
    }
  }

  const consumeBuffer = () => {
    const b = buffer
    if (!free()) return
    if (b) {
      if (cur && !canCancel(b.intent)) return
      if (tryStart(b.intent)) buffer = null
      return
    }
    // 撑一直按着（挨打、出招时按下的，缓冲早过了）：一空下来就举伞
    if (!cur && g.input.down('guard') && state.move === 'ground') startGuard(false)
  }

  // ───────────── 每个子步 ─────────────

  const advance = (ms: number) => {
    const a = cur
    if (!a) return
    a.el += ms
    state.actionT = a.el
    const inp = g.input
    const mv = state.move
    // 情境变了：下水、上船……招作废（坠落地、啄离壁另算）
    if (mv === 'swim' || mv === 'still') {
      if (a.id !== 'fall') {
        end('abort')
        return
      }
    }
    switch (a.id) {
      case 'heavy.charge': {
        a.t += ms
        if (mv !== 'ground' && mv !== 'slide') {
          end('abort')
          return
        }
        const shu = moves()?.['heavy.shu']
        const heng = moves()?.['heavy.heng']
        const min = shu?.windupMs ?? 300
        const max = heng?.windupMs ?? shu?.chargeMaxMs ?? 900
        if (a.t >= max - 1e-6 || (!inp.down('heavy') && a.t >= min - 1e-6)) releaseCharge(a)
        return
      }
      case 'hurt.light':
      case 'hurt.heavy':
      case 'guard.break':
        a.t += ms
        if (a.t >= a.dur - 1e-6) end('done')
        return
      case 'fall':
        a.t += ms
        if (a.t >= FEEL.fallSafetyMs) {
          // 没有人来点出（没有落白的流程）：原地站起来
          console.warn('[action] 倒下太久没人点出，原地站起')
          state.hp = Math.max(state.hp, state.hpMax * 0.3)
          end('done')
        }
        return
      case 'guard': {
        a.t += ms
        if (a.phase === 0) {
          if (a.t < (a.move?.windupMs ?? 0) - 1e-6) return
          a.phase = 1
          a.log.active = now()
        }
        if (a.phase === 1) {
          // 松手：收伞（收的时候已经不挡了）
          if (!inp.down('guard')) {
            a.phase = 2
            a.log.recover = now()
            a.dur = a.t + (a.move?.recoverMs ?? 0)
          }
          return
        }
        if (a.t >= a.dur - 1e-6) end('done')
        return
      }
    }
    const m = a.move
    if (!m) {
      end('abort')
      return
    }
    // 坠：前摇走完就停在 windupMs，落地才接着走
    if (a.id === 'plunge' && !a.landed) {
      a.t = Math.min(m.windupMs, a.t + ms)
      if (mv === 'ground' || mv === 'slide') {
        if (a.t >= m.windupMs - 1e-6) landPlunge(a)
        else end('abort')
      } else if (mv === 'climb' || mv === 'mantle') end('abort')
      return
    }
    if (a.id === 'peck' && mv !== 'climb') {
      end('abort')
      return
    }
    a.t += ms
    if (a.id === 'parry') {
      if (a.phase === 1 && a.t >= a.window - 1e-6) {
        a.phase = 2
        a.log.recover = now()
        // 没接准、还按着：退成挡（空中不挡）
        if (!a.done && inp.down('guard') && state.move === 'ground') {
          startGuard()
          return
        }
      }
      if (a.phase === 2 && a.t >= a.window + m.recoverMs - 1e-6) end('done')
      return
    }
    const W = m.windupMs
    const A = m.activeMs
    if (a.phase === 0 && a.t >= W - 1e-6) enterActive(a)
    if (a.phase === 1 && a.t >= W + A - 1e-6) {
      enterRecover(a)
      // 扇完还按着：举伞挡
      if (a.id === 'fan' && inp.down('guard') && state.move === 'ground') {
        startGuard()
        return
      }
    }
    if (a.phase === 2 && a.t >= endAt(a) - 1e-6) end('done')
  }

  // ───────────── 挨打 ─────────────

  const hurt = (h: HitInfo): HitOutcome => {
    const a = cur
    if (a?.id === 'fall') return 'immune'
    const pos = state.position.clone()
    // 让：无敌里的前 100 毫秒落下的是“让空”
    if (state.iframe) {
      if (a && a.id === 'dodge' && !a.done && a.move && a.t <= a.move.windupMs + FEEL.perfectDodgeMs * window() + 1e-6) {
        a.done = true
        state.stamina = Math.min(state.staminaMax, state.stamina + (a.move.staminaCost ?? 0))
        staminaCeil = Math.max(staminaCeil, state.stamina)
        addInk(FEEL.inkPerfect)
        armTuck()
        g.events.emit('combat:dodge', { pos, perfect: true })
      }
      return 'immune'
    }
    if (grace > 0) return 'immune'
    const ci = internal()
    const mv = ci?.resolving ?? null
    const unblockable = mv ? !!mv.telegraph && UNBLOCKABLE.has(mv.telegraph) : h.heavy
    // 打来的方向在正面（h.dir 是出手者 → 我）
    const front = Math.hypot(h.dir.x, h.dir.z) < 1e-4 || Math.abs(wrap(yawTo(-h.dir.x, -h.dir.z) - state.yaw)) <= FEEL.guardArc
    // 先看 combat 正在结算的出手者——墨猪甩出去的墨滴没登记进 combat.list，原来查不到它，
    // 接准 Boss 的墨滴就没有白描一瞬（规则是接准精英或 Boss 的一招就有）
    const attacker = (ci?.resolvingBy?.id === h.attacker ? ci.resolvingBy : null) ?? g.combat?.list.find((c) => c.id === h.attacker) ?? null
    if (!unblockable && front && a) {
      // 接准
      if (a.id === 'parry' && a.phase === 1 && !a.done) {
        a.done = true
        addInk(FEEL.inkParry)
        addHp(FEEL.hpParry)
        armTuck()
        const elite = !!attacker?.elite
        g.events.emit('combat:parry', { target: h.attacker, pos, elite })
        if (elite && ci) {
          ci.baimiao()
          ci.skipHitstop = true
        }
        return 'parried'
      }
      // 挡：伞开着（举着、接的收势里、扇的时候）
      if ((a.id === 'guard' && a.phase === 1) || a.id === 'parry' || a.id === 'fan') {
        spendStamina(Math.max(FEEL.guardCostMin, h.amount * FEEL.guardCost))
        const broken = state.stamina <= 0
        g.events.emit('combat:guard', { pos, broken })
        if (broken) startGuardBreak()
        return 'guarded'
      }
    }
    // 打实了
    if (g.combat?.god) {
      g.events.emit('player:hurt', { amount: 0, from: h.attacker, pos })
    } else {
      const k = g.combat?.assist.damageTaken ?? 1
      const amount = Math.max(0, (Number.isFinite(h.amount) ? h.amount : 0) * k)
      state.hp = Math.max(0, state.hp - amount)
      g.events.emit('player:hurt', { amount, from: h.attacker, pos })
    }
    calmMs = 0
    // 攀爬时挨打：气也掉，力竭就掉下去
    if (state.move === 'climb') spendStamina(h.amount * FEEL.climbHitStamina)
    if (state.hp <= 0) {
      if (!fallen) {
        fallen = true
        g.events.emit('player:fall', { pos: pos.clone(), encounter: g.combat?.encounter ?? null, boss })
      }
      // 有人当场把形补上了（擂台）：只当重重挨了一下
      if (state.hp > 0) startHurt(true, h)
      else {
        start('fall', null)
        buffer = null
      }
      return 'hit'
    }
    // 出手时（重笔判定里）小怪打不断
    const armored = a && a.move?.superArmor && a.phase === 1 && !attacker?.elite
    if (armored) return 'hit'
    if (a?.id === 'guard.break') return 'hit'
    startHurt(h.heavy, h)
    return 'hit'
  }

  // ───────────── 给控制器的覆盖 ─────────────

  const ov: ActionOverride = {}
  const vel = { x: 0, z: 0 }
  const clearOv = () => {
    // for-in 不每个子步 new 一个键数组
    for (const k in ov) delete ov[k as keyof ActionOverride]
  }

  /**
   * 前冲：前摇 + 判定里按 2L/T 线性收到 0 的速度走完 lunge 米；离目标太近就不走。
   * 带着跑步的速度出笔时，多出来的那一截按 lungeBrake 收掉（滑一小步），不一下子刹死。
   */
  const lungeVel = (a: Act, L: number, dt: number) => {
    const m = a.move!
    const T = Math.max(1, m.windupMs + m.activeMs)
    const tm = a.t - (dt * 1000) / 2
    let v = L > 0 && tm < T ? ((2 * L) / (T / 1000)) * (1 - Math.max(0, tm) / T) : 0
    if (v > 0 && ((a.aim && surf(a.aim) - PLAYER_DIM.radius < FEEL.lungeStopGap) || bodyAhead(state.yaw))) v = 0
    let tx = fwdX(state.yaw) * v
    let tz = fwdZ(state.yaw) * v
    const cx = state.velocity.x
    const cz = state.velocity.z
    const over = Math.hypot(cx, cz) - v
    if (over > 0) {
      // 比前冲快：朝目标速度收，每步最多收 lungeBrake·dt
      const ex = tx - cx
      const ez = tz - cz
      const el = Math.hypot(ex, ez)
      const k = el > FEEL.lungeBrake * dt ? (FEEL.lungeBrake * dt) / el : 1
      tx = cx + ex * k
      tz = cz + ez * k
    }
    vel.x = tx
    vel.z = tz
    ov.vel = vel
  }

  /**
   * 前冲的路上有疵的身子（瞄着的那只，或者没瞄着、但就在正前方的）：离它身子表面 lungeStopGap 内就不再往前。
   * 不然没吸附上的疵挡在前面时，前冲会把人送进它身子里（推开在墙边推不动）
   */
  const bodyAhead = (yaw: number): boolean => {
    const ci = internal()
    for (const c of g.combat?.list ?? []) {
      if (c.faction === 'player' || ci?.bodyGone(c)) continue
      if (c.pos.y > state.position.y + PLAYER_DIM.height || c.pos.y + c.height < state.position.y) continue
      if (surf(c) - PLAYER_DIM.radius >= FEEL.lungeStopGap) continue
      if (Math.abs(bearingTo(yaw, c.pos.x, c.pos.z)) <= FEEL.lungeStopArc) return true
    }
    return false
  }

  /** 朝目标（或给的朝向）转 */
  const faceAim = (a: Act, rate: number) => {
    if (a.aim) ov.yaw = yawTo(a.aim.pos.x - state.position.x, a.aim.pos.z - state.position.z)
    else if (a.aimYaw !== null) ov.yaw = a.aimYaw
    else {
      ov.turnLock = true
      return
    }
    ov.turnRate = rate
  }

  const hook = (_move: string, dt: number): ActionOverride | null => {
    clearOv()
    const a = cur
    const ground = state.move === 'ground' || state.move === 'still' || state.move === 'slide'
    // 交战中地面上的 C 归“让”：不挂崖沿
    if (ground && engaged()) ov.noDrop = true
    if (!a) {
      // 锁着的时候人面朝目标，摇杆只管往哪儿走（横移、后退）。ActionOverride.yaw 的注释本来就写着
      // “锁定时面朝目标”，锁定步态（anim.ts strideDir）也照这个做，可原来没有哪里去转：锁着往后退是转身朝镜头跑，
      // 横移是侧过身去跑，接、挡的正面也跟着歪。冲刺时照旧朝跑的方向（跑开、追上去）
      const lock = g.combat?.lock
      if (lock && state.move === 'ground' && !state.sprinting && free()) {
        ov.yaw = yawTo(lock.pos.x - state.position.x, lock.pos.z - state.position.z)
        ov.turnRate = FEEL.lockTurnRate
        return ov
      }
      return ov.noDrop ? ov : null
    }
    ov.noSprint = true
    ov.noJump = true
    const m = a.move
    switch (a.id) {
      case 'dian':
      case 'pie':
      case 'na':
      case 'fan':
      case 'heavy.shu':
      case 'heavy.heng': {
        if (a.phase < 2) {
          // 前摇里追着目标转；判定里锁住
          if (a.phase === 0) faceAim(a, FEEL.aimTurnRate)
          else ov.turnLock = true
          lungeVel(a, FEEL.lunge[a.id] ?? 0, dt)
          ov.noGrab = true
        } else {
          ov.speedScale = FEEL.recoverSpeed
          if (a.t < cancelAt(a)) ov.turnLock = true
        }
        break
      }
      case 'heavy.charge':
        ov.speedScale = FEEL.chargeSpeed
        if (a.aim) faceAim(a, FEEL.chargeTurnRate)
        else if (state.wish.lengthSq() > 0.09) {
          ov.yaw = yawTo(state.wish.x, state.wish.z)
          ov.turnRate = FEEL.chargeTurnRate
        } else ov.turnLock = true
        break
      case 'parry':
        if (ground) {
          vel.x = 0
          vel.z = 0
          ov.vel = vel
          ov.accel = 30
        }
        if (a.aim) faceAim(a, FEEL.aimTurnRate)
        else ov.turnLock = true
        break
      case 'guard': {
        ov.speedScale = a.phase === 1 ? FEEL.guardSpeed : FEEL.recoverSpeed
        const lock = g.combat?.lock
        if (lock) {
          ov.yaw = yawTo(lock.pos.x - state.position.x, lock.pos.z - state.position.z)
          ov.turnRate = FEEL.aimTurnRate
        } else if (state.wish.lengthSq() > 0.09) {
          ov.yaw = yawTo(state.wish.x, state.wish.z)
          ov.turnRate = FEEL.guardTurnRate
        } else ov.turnLock = true
        break
      }
      case 'dodge': {
        const T = m!.windupMs + m!.activeMs
        // 这一子步中点的时刻（a.t 已经是子步末）：按中点取速度，积出来正好是 dodgeDist
        const tm = a.t - (dt * 1000) / 2
        if (tm < T) {
          // 一下冲出去：速度从 2D/T 线性收到 0，正好走完 dodgeDist
          const v = ((2 * FEEL.dodgeDist) / (T / 1000)) * Math.max(0, 1 - tm / T)
          vel.x = a.dx * v
          vel.z = a.dz * v
          ov.vel = vel
          ov.noGrab = true
          if (a.aim) faceAim(a, 40)
          else if (a.aimYaw !== null) {
            ov.yaw = a.aimYaw
            ov.turnRate = 40
          } else ov.turnLock = true
        } else {
          ov.speedScale = FEEL.recoverSpeed
          ov.turnLock = !!a.aim
        }
        break
      }
      case 'plunge':
        ov.noGrab = true
        ov.noDrop = true
        if (!a.landed) {
          ov.closeGlide = true
          ov.vy = a.t < (m?.windupMs ?? 0) - 1e-6 ? FEEL.plungeHang : -FEEL.plungeFall
          // 往目标那边偏一点；没有目标就收住大半的水平速度
          if (a.aim) {
            const dx = a.aim.pos.x - state.position.x
            const dz = a.aim.pos.z - state.position.z
            const d = Math.hypot(dx, dz)
            const v = Math.min(FEEL.plungeSteer, d * 4)
            vel.x = d > 1e-3 ? (dx / d) * v : 0
            vel.z = d > 1e-3 ? (dz / d) * v : 0
          } else {
            vel.x = state.velocity.x * 0.4
            vel.z = state.velocity.z * 0.4
          }
          ov.vel = vel
          ov.accel = 30
          faceAim(a, FEEL.aimTurnRate)
        } else {
          vel.x = 0
          vel.z = 0
          ov.vel = vel
          ov.accel = 30
          ov.turnLock = true
        }
        break
      case 'peck':
        ov.speedScale = 0
        ov.noGrab = true
        break
      case 'dianhua': {
        // 走到离它身子表面 dianhuaStand 米处，对着它
        const c = a.aim
        if (c && a.phase === 0) {
          const dx = c.pos.x - state.position.x
          const dz = c.pos.z - state.position.z
          const d = Math.hypot(dx, dz)
          const gap = d - c.radius - PLAYER_DIM.radius - FEEL.dianhuaStand
          const left = Math.max(1, (m?.windupMs ?? 160) - a.t) / 1000
          const v = d > 1e-3 ? Math.max(-6, Math.min(12, gap / left)) : 0
          vel.x = d > 1e-3 ? (dx / d) * v : 0
          vel.z = d > 1e-3 ? (dz / d) * v : 0
        } else {
          vel.x = 0
          vel.z = 0
        }
        ov.vel = vel
        ov.accel = 60
        faceAim(a, FEEL.aimTurnRate)
        ov.noGrab = true
        break
      }
      case 'hurt.light':
      case 'hurt.heavy': {
        const v = a.push * Math.max(0, 1 - a.t / (a.dur * 0.6))
        vel.x = a.dx * v
        vel.z = a.dz * v
        ov.vel = vel
        ov.accel = 40
        ov.yaw = a.aimYaw
        ov.turnRate = 20
        ov.noGrab = true
        if (state.move === 'climb') ov.speedScale = 0
        break
      }
      case 'guard.break':
      case 'fall':
        vel.x = 0
        vel.z = 0
        ov.vel = vel
        ov.accel = 20
        ov.turnLock = true
        ov.noGrab = true
        ov.noDrop = true
        if (state.move === 'climb') ov.speedScale = 0
        break
    }
    return ov
  }

  // ───────────── 资源（每帧） ─────────────

  const colored = (): boolean => {
    const pg = g.pigments
    if (!pg) return false
    for (const id of PIGMENT_ORDER) if (pg.has(id) && pg.coverageAt(id, state.position.x, state.position.z) > 0.5) return true
    return false
  }

  const resources = (ms: number) => {
    if (engaged()) calmMs = 0
    else calmMs += ms
    // 墨：脱战 10 秒后慢慢回满
    if (calmMs >= FEEL.inkRegenDelayMs && state.ink < state.inkMax) addInk((FEEL.inkRegenPerS * ms) / 1000)
    // 形：不在打、站在上过色的地方慢慢回
    if (!engaged() && state.grounded && state.hp > 0 && state.hp < state.hpMax && colored()) addHp((FEEL.hpRegenPerS * ms) / 1000)
  }

  /**
   * 这一群：交战中、身边 groupRadius 米内接连有疵的这一段里见过的疵。身边一只没散的都没有了，这一群就算完
   * （擂台一直算交战，靠这一条把前后几拨分开）。
   */
  const trackGroup = () => {
    if (!engaged()) {
      if (group.size) group.clear()
      return
    }
    const list = g.enemies?.list()
    if (!list) return
    const r2 = FEEL.groupRadius * FEEL.groupRadius
    let alive = 0
    for (const b of list) {
      if (b.state === 'resolved') continue
      const c = b.combatant
      const dx = c.pos.x - state.position.x
      const dz = c.pos.z - state.position.z
      if (dx * dx + dz * dz > r2) continue
      group.add(c.id)
      alive++
    }
    if (!alive && group.size) group.clear()
  }

  /** 招式层写的两个标志：让、点化时无敌；伞举着时在挡 */
  const writeFlags = () => {
    const a = cur
    let iframe = false
    let guarding = false
    if (a) {
      if (a.id === 'dianhua') iframe = true
      else if (a.id === 'dodge' && a.move) iframe = a.t >= a.move.windupMs - 1e-6 && a.t < a.move.windupMs + a.move.activeMs * window() - 1e-6
      guarding = (a.id === 'guard' && a.phase === 1) || a.id === 'parry'
    }
    state.iframe = iframe
    state.guarding = guarding
  }

  let hud: ReturnType<typeof createFeelHud> | null = null

  // 调试：lb.action()、lb.actionLog(since)、lb.feel(patch)
  debugExt('action', () => ({
    action: state.action,
    actionT: state.actionT,
    phase: cur?.phase ?? -1,
    buffer: buffer ? { ...buffer } : null,
    iframe: state.iframe,
    guarding: state.guarding,
    grace,
    hp: state.hp,
    hpMax: state.hpMax,
    ink: state.ink,
    inkUnlocked: state.inkUnlocked,
    stamina: state.stamina,
    exhausted: state.exhausted,
    tuckReady: now() <= tuckUntil || now() - lastStrokeEnd >= FEEL.tuckPauseMs,
    combo: lastLight,
    aim: cur?.aim?.id ?? null,
    group: [...group],
    boss,
  }))
  debugExt('actionLog', (since = 0) => log.filter((e) => e.seq > since).map((e) => ({ ...e })))
  debugExt('feel', (patch?: Record<string, unknown>) => {
    if (patch) Object.assign(FEEL, patch)
    return JSON.parse(JSON.stringify(FEEL))
  })

  return {
    combatant: me,
    init() {
      lockPoint.copy(state.position).y += LOCK_Y
      // 擂台：笔是湿的，横扫随时能试
      if (lab) state.inkUnlocked = true
      g.player.setActionHook(hook)
      // 笔湿了：墨从此能用（存档 combat.inkUnlocked 归这里写）
      g.events.on('brush:wet', () => {
        state.inkUnlocked = true
        state.ink = state.inkMax
        const c = combatSave()
        if (c) {
          c.inkUnlocked = true
          g.save.commit()
        }
      })
      g.events.on('boss:start', (e) => {
        boss = e.id
      })
      g.events.on('boss:end', (e) => {
        if (boss === e.id) boss = null
        // 每打赢一个 Boss，形的上限 +10
        if (e.how === 'win') {
          state.hpMax += 10
          state.hp = state.hpMax
          const c = combatSave()
          if (c) {
            c.hpMax = state.hpMax
            // boss:end 时还在交战里（墨猪的赢在 setEngaged 之前发），交战中不写档；
            // 赢的过场紧接着脱战、commit，一起写进去
            if (!g.combat?.engaged) g.save.commit()
          }
        }
      })
      g.events.on('player:revive', () => {
        if (cur?.id === 'fall') end('done')
        if (state.hp <= 0) state.hp = state.hpMax
        fallen = false
        grace = 0
      })
      g.events.on('combat:engage', () => group.clear())
      if (lab && new URLSearchParams(location.search).get('hud') === 'ms') hud = createFeelHud(g, log, () => g.combat?.moves ?? null)
    },
    update(dt) {
      ensureRegistered()
      if (state.hp > 0) fallen = false
      const inp = g.input
      if (!free()) {
        // 过场、骑乘、不受控：招作废（倒下的留着）
        buffer = null
        if (cur && cur.id !== 'fall') end('abort')
      } else {
        let intent: Intent | null = null
        if (inp.pressed('heavy')) intent = 'heavy'
        if (inp.pressed('attack')) intent = 'attack'
        if (inp.pressed('guard')) intent = 'guard'
        if (inp.pressed('drop') && state.move === 'ground' && engaged()) intent = 'dodge'
        if (intent) buffer = { intent, age: 0 }
        consumeBuffer()
      }
      resources(dt * 1000)
      trackGroup()
      writeFlags()
    },
    fixedUpdate(dt) {
      const ms = dt * 1000
      if (grace > 0) grace = Math.max(0, grace - ms)
      if (staminaHoldMs > 0) staminaHoldMs = Math.max(0, staminaHoldMs - ms)
      holdStamina()
      if (buffer) {
        buffer.age += ms
        if (buffer.age > FEEL.bufferMs + 1e-6) buffer = null
      }
      advance(ms)
      consumeBuffer()
      writeFlags()
    },
    lateUpdate() {
      lockPoint.copy(state.position).y += LOCK_Y
      holdStamina()
      hud?.update()
    },
    hurt,
  }

  function combatSave() {
    const d = g.save?.data
    if (!d) return null
    if (!d.combat) d.combat = { hpMax: state.hpMax, inkUnlocked: state.inkUnlocked, difficulty: 'sese', xinshou: true }
    return d.combat
  }
}
