// 圭角：成。折线搭成的鸟，浑身发抖，守在高处。
//
//   · 蹲在生成处（高处：墙头、晒架顶、石峰）。主角进了 16 米（在攀爬、滑翔的：24 米，而且先扑他们）就盯上。
//   · 一次扑：要令牌 → 抖 0.3–1.2 秒（攀爬、滑翔的人：0.3–0.6 秒，扑得更急）→ 起一条之字炭线（三折）
//     从它脚下画到主角此刻的位置，ms = guijiao.dive 的 windupMs（900）。线是炭的，只有最后一折会落墨
//     （inkFrom = 最后一折的起点，inkAt = 0.65）：鸟就是笔尖——先在原地蹲 0.2，再沿第一、二折飞，
//     最后一折俯冲，墨跟着它走，黑透的那一刻正好扑到线的尽头，判定从那一点起（一圈 1.3 米）。
//   · 重画：每十次扑里正好三次（按 id 播种的洗牌袋）在第一个拐角停住，炭线擦掉，原地再抖一下，
//     从这里朝主角现在的位置重起一条。一次扑最多重画一次。
//   · 扑完：落在地上（扑向攀爬的人时悬在半空）收势 900 毫秒——这是打它的时候；然后飞回高处，交回令牌。
//   · 挨打：扑的途中挨一笔、或被扇一下：栽到地上，晃 0.9 秒，再飞回去。墨 25，破了掉下来，2.5 秒后化开。
//   · 点化：画一个墨圈，鸟化开，原地一笔画出一只白鹭（scenery 'heron'，id = 这只圭角的 id）。
//
// 位置：鸟自己记一个 bodyPos（Combatant.pos 就是它）；飞的时候每步写回 mover.pos，并把 mover 的下落速度清掉
// （mover.settle 会在之后加重力、贴地：只有落地、栽下来的时候才交给它）。
// 计时都在 fixedUpdate 里按 paced 的毫秒累加；随机只用按 id 播种的 mulberry32。
// 调试：lb.enemy(id).debug() → { phase, dives, redraws, trembles: [{ planned, actual, start, tele }], ... }

import * as THREE from 'three'
import { angleDelta, clamp, mulberry32, smoothstep } from '../../core/math'
import { PLAYER_DIM, type Combatant, type EnemyBrain, type EnemyFactory, type EnemyState, type HitInfo, type HitOutcome, type MoveDef, type TelegraphHandle, type TelegraphSpec } from '../../core/types'
import { inkCircle } from '../../combat/telegraph'
import { Queries } from '../../player/controller'
import { fightingElsewhere } from '../common'
import { addScenery, listScenery } from '../scenery'
import { makePolyBird, registerPolylineScenery } from '../creature/polyline'

/** 抖多久（毫秒） */
export const GJ_TREMBLE_MIN = 300
export const GJ_TREMBLE_MAX = 1200
/** 扑攀爬、滑翔的人时抖得短 */
export const GJ_TREMBLE_URGENT_MAX = 600
/** 每十次扑里重画几次 */
export const GJ_REDRAW_OF_10 = 3
/** 扑到线尽头时，判定的一圈（米） */
export const GJ_HIT_R = 1.3
/** 之字线的时间表（预警进度）：原地蹲到 0.2，第一折到 0.45，第二折到 0.65，最后一折落墨到 1 */
export const GJ_P_HOLD = 0.2
export const GJ_P_C1 = 0.45
export const GJ_P_C2 = 0.65

const INK = 25
const RADIUS = 0.4
const ALERT = 16
const ALERT_URGENT = 24
const GIVE_UP = 1.8
const FLY_SPEED = 7
const DOWN_MS = 900
const BREAK_TO_FADE_MS = 2500
const FADE_MS = 500
/** 回到高处以后歇多久再扑（毫秒） */
const REST_MIN = 500
const REST_MAX = 1300
/** 重画前在拐角上再抖多久 */
const REDRAW_HOVER_MIN = 260
const REDRAW_HOVER_MAX = 440
/** 点化：墨圈、鸟化开、鹭一笔画出来（毫秒） */
const DH_CIRCLE_MS = 420
const DH_DRAW_DELAY = 260
const DH_DRAW_MS = 950

type Phase = 'perch' | 'tremble' | 'dive' | 'hover' | 'land' | 'return' | 'fall' | 'down'

function hashId(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const UP = new THREE.Vector3(0, 1, 0)

const create: EnemyFactory = (ctx) => {
  registerPolylineScenery()
  const { g, mover, id } = ctx
  const seed = hashId(id)
  const rng = mulberry32(seed)

  const bird = makePolyBird(seed)
  const root = bird.root
  root.name = `enemy:${id}`
  root.rotation.order = 'YXZ'
  g.scene.add(root)

  // 关卡传来的 perch（晒架顶的高度）。mover 一生成就贴地，晒架没爬过时是炭稿
  // （Queries.mask 当它不存在），鸟原来蹲在架子底下的地上，“爬上晒架坠击圭角”无从谈起。巢抬到 perch；
  // 蹲着、抖着的时候身子钉在巢上，不交给 mover 的重力（飞、收势、回巢本来就是 carry）
  const perchY = typeof ctx.opts.perch === 'number' && ctx.opts.perch > ctx.home.y + 0.3 ? ctx.opts.perch : NaN
  if (!Number.isNaN(perchY)) {
    ctx.home.y = perchY
    mover.pos.y = perchY
  }
  const bodyPos = mover.pos.clone()
  const lockPoint = new THREE.Vector3()
  let state: EnemyState = 'idle'
  let phase: Phase = 'perch'
  /** 这一段过了多久（毫秒，paced） */
  let t = 0
  let tele: TelegraphHandle | null = null
  let spec: TelegraphSpec | null = null
  let unregister: (() => void) | null = null
  /** 之字线：S, C1, C2, E */
  let path: THREE.Vector3[] = []
  let trembleMs = 0
  let hoverMs = 0
  let restMs = 0
  let redrawThis = false
  let redrawn = false
  let urgent = false
  let yaw = ctx.yaw
  let pitch = 0
  const vel = new THREE.Vector3()
  const lastPos = bodyPos.clone()
  /** 收势在地上还是半空 */
  let landedOnGround = true
  /** 回巢：起点、控制点、用时 */
  const retFrom = new THREE.Vector3()
  const retCtrl = new THREE.Vector3()
  let retMs = 1000
  /** 洗牌袋：true = 这次扑会重画 */
  let bag: boolean[] = []
  const stats = { dives: 0, redraws: 0, strikes: 0, trembles: [] as { planned: number; actual: number; start: number; tele: number; urgent: boolean }[], redrawLog: [] as boolean[] }
  let trembleStart = 0
  let anim = 0
  let brk = 0
  let fade = 0
  let dh = -1
  let sceneryId: string | null = null
  const q = new Queries()
  const _a = new THREE.Vector3()
  const _b = new THREE.Vector3()
  const KILL_VY = new THREE.Vector3(0, 1e-4, 0)

  const me: Combatant = {
    id,
    faction: 'blight',
    kind: ctx.kind,
    cls: 'cheng',
    pos: bodyPos,
    radius: RADIUS,
    height: bird.height,
    ink: INK,
    inkMax: INK,
    lockable: true,
    lockPoint,
    vulnerable: () => state !== 'broken' && state !== 'resolved',
    onHit: (h) => onHit(h),
  }

  const move = (): MoveDef | undefined => g.combat?.moves['guijiao.dive']
  const releaseToken = () => g.combat?.releaseToken(id)
  const dropTele = () => {
    tele?.cancel()
    tele = null
  }
  const register = () => {
    if (!unregister && g.combat) unregister = g.combat.register(me)
  }
  const unreg = () => {
    unregister?.()
    unregister = null
  }
  const setPhase = (p: Phase, s: EnemyState) => {
    phase = p
    state = s
    t = 0
  }

  /** 地面高度：碰撞体往下探（从 y 往上 0.5 起），探不到用地形 */
  const groundAt = (x: number, y: number, z: number): number => {
    const h = g.world.heightAt(x, z)
    const bvh = g.world.collider
    if (bvh) {
      q.bvh = bvh
      if (q.raycast(x, y + 0.5, z, 0, -1, 0, 40, true)) return Math.max(q.hitPoint.y, h)
    }
    return h
  }

  /** 飞着：鸟的位置写回 mover，清掉它攒下的下落速度 */
  const carry = () => {
    mover.pos.copy(bodyPos)
    mover.impulse(KILL_VY)
  }

  /** 蹲在巢上：有 perch 的钉在巢高，没有的照旧跟 mover */
  const sit = () => {
    if (!Number.isNaN(perchY)) {
      mover.pos.y = perchY
      mover.impulse(KILL_VY)
    }
    bodyPos.copy(mover.pos)
  }

  const nextRedraw = (): boolean => {
    if (!bag.length) {
      bag = Array.from({ length: 10 }, (_, i) => i < GJ_REDRAW_OF_10)
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1))
        const tmp = bag[i]
        bag[i] = bag[j]
        bag[j] = tmp
      }
    }
    return bag.pop()!
  }

  const playerState = () => g.player?.state
  const isUrgent = () => {
    const m = playerState()?.move
    return m === 'climb' || m === 'glide' || m === 'mantle'
  }

  /** 扑向哪儿：主角此刻的脚（攀爬的人：岩壁前、身子中间） */
  const targetPoint = (out: THREE.Vector3): THREE.Vector3 => {
    const s = playerState()!
    out.copy(s.position)
    if (s.move === 'climb' || s.move === 'mantle') out.addScaledVector(s.climbNormal, 0.45).y += 0.6
    else if (s.move === 'glide' || s.move === 'air') out.y += 0.5
    else out.y += 0.05
    return out
  }

  /** 起一条之字线：从 from 到主角，三折；只有最后一折会落墨 */
  const startDive = (from: THREE.Vector3) => {
    const m = move()
    if (!m || !g.combat) return false
    const S = from.clone()
    const E = targetPoint(new THREE.Vector3())
    const D = E.clone().sub(S)
    const len = D.length()
    const perp = new THREE.Vector3().crossVectors(D, UP)
    if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0)
    perp.normalize()
    const side = rng() < 0.5 ? -1 : 1
    const w = clamp(0.24 * len, 0.9, 3.0)
    const C1 = S.clone()
      .addScaledVector(D, 0.28)
      .addScaledVector(perp, w * side)
      .addScaledVector(UP, Math.min(1.4, 0.12 * len + 0.3))
    const C2 = S.clone()
      .addScaledVector(D, 0.6)
      .addScaledVector(perp, -w * 0.85 * side)
    // C2 不要钻到地下
    C2.y = Math.max(C2.y, groundAt(C2.x, C2.y + 2, C2.z) + 0.5)
    path = [S, C1, C2, E]
    const l1 = S.distanceTo(C1)
    const l2 = C1.distanceTo(C2)
    const l3 = C2.distanceTo(E)
    const total = Math.max(1e-3, l1 + l2 + l3)
    spec = { owner: id, kind: m.telegraph ?? 'line', ms: m.windupMs, path: path.map((p) => p.clone()), sharp: true, inkFrom: (l1 + l2) / total, inkAt: GJ_P_C2 }
    tele = g.combat.telegraph(spec)
    setPhase('dive', 'windup')
    return true
  }

  /**
   * 鸟扑到哪儿停：线的尽头 E；人还站在 E 上时停在人身前（从来的那一侧），不扎进人身子里。
   * 判定仍从 E 起（见 strikeNow），这里只管鸟的身子落在哪。
   */
  const stopAt = (out: THREE.Vector3): THREE.Vector3 => {
    const [, , C2, E] = path
    out.copy(E)
    const pp = playerState()?.position
    if (!pp) return out
    const minD = RADIUS + PLAYER_DIM.radius + 0.12
    const dx = E.x - pp.x
    const dz = E.z - pp.z
    if (Math.hypot(dx, dz) >= minD || Math.abs(E.y - pp.y) > 2.2) return out
    let ax = C2.x - pp.x
    let az = C2.z - pp.z
    const al = Math.hypot(ax, az)
    if (al < 1e-3) return out
    ax /= al
    az /= al
    out.x = pp.x + ax * minD
    out.z = pp.z + az * minD
    return out
  }

  /** 预警进度 p 时鸟在线上的哪里 */
  const along = (p: number, out: THREE.Vector3): THREE.Vector3 => {
    const [S, C1, C2] = path
    if (p < GJ_P_HOLD) return out.copy(S)
    if (p < GJ_P_C1) return keepOff(out.copy(S).lerp(C1, smoothstep(0, 1, (p - GJ_P_HOLD) / (GJ_P_C1 - GJ_P_HOLD))))
    if (p < GJ_P_C2) return keepOff(out.copy(C1).lerp(C2, smoothstep(0, 1, (p - GJ_P_C1) / (GJ_P_C2 - GJ_P_C1))))
    // 最后一折：墨的前锋就是鸟（线性，和 inkFront 一样走）；快到时停在人身前
    return keepOff(out.copy(C2).lerp(stopAt(_b), clamp((p - GJ_P_C2) / (1 - GJ_P_C2), 0, 1)))
  }

  /**
   * 扑下来、飞回去，一路上都不扎进人身子里。stopAt 只管落点；人让进它的路上、又被别的疵夹住走不脱时，
   * 鸟会从人身子里穿过去（combat-fuzz 换种子量到 5–20 厘米）。高低有重叠时，水平上贴着人的身子外沿走
   */
  const keepOff = (out: THREE.Vector3): THREE.Vector3 => {
    const pp = playerState()?.position
    if (!pp || out.y > pp.y + PLAYER_DIM.height || out.y + bird.height < pp.y) return out
    const minD = RADIUS + PLAYER_DIM.radius + 0.02
    const dx = out.x - pp.x
    const dz = out.z - pp.z
    const d = Math.hypot(dx, dz)
    if (d >= minD || d < 1e-4) return out
    out.x = pp.x + (dx / d) * minD
    out.z = pp.z + (dz / d) * minD
    return out
  }

  /** 扑到了：判定从线的尽头起一圈 */
  const strikeNow = () => {
    const m = move()
    if (!m || !g.combat) return
    const E = path[3]
    bodyPos.copy(E)
    const C2 = path[2]
    yaw = Math.atan2(-(E.x - C2.x), -(E.z - C2.z))
    const dive: MoveDef = { ...m, reach: GJ_HIT_R, arc: { from: Math.PI, to: -Math.PI, radius: GJ_HIT_R, y0: -0.6, y1: 1.9 } }
    g.combat.strike(me, dive, yaw)
    stats.strikes++
    // 判定完了：身子落在人身前（人没躲开时）或线的尽头
    stopAt(bodyPos)
    const gy = groundAt(bodyPos.x, E.y + 0.3, bodyPos.z)
    landedOnGround = E.y - gy < 0.9
    if (landedOnGround) bodyPos.y = gy
    carry()
    setPhase('land', 'strike')
  }

  const startReturn = () => {
    retFrom.copy(bodyPos)
    const d = retFrom.distanceTo(ctx.home)
    retCtrl.copy(retFrom).lerp(ctx.home, 0.5).addScaledVector(UP, 1.6 + 0.18 * d)
    retCtrl.y = Math.max(retCtrl.y, ctx.home.y + 1.2)
    retMs = clamp((d / FLY_SPEED) * 1000, 500, 2600)
    setPhase('return', 'alert')
  }

  const knockDown = (dir: THREE.Vector3 | null) => {
    dropTele()
    releaseToken()
    mover.pos.copy(bodyPos)
    mover.impulse(KILL_VY)
    if (dir) mover.impulse(_a.set(dir.x * 3.5, 2.5, dir.z * 3.5))
    setPhase('fall', 'stagger')
  }

  const breakNow = () => {
    dropTele()
    releaseToken()
    mover.pos.copy(bodyPos)
    mover.impulse(KILL_VY)
    setPhase('fall', 'broken')
    g.events.emit('enemy:break', { id, kind: ctx.kind, pos: bodyPos.clone() })
  }

  const onHit = (h: HitInfo): HitOutcome => {
    if (state === 'resolved') return 'immune'
    if (state === 'broken') {
      if (h.move === 'dianhua') {
        brain.resolve('dianhua')
        return 'hit'
      }
      return 'immune'
    }
    if (h.move === 'fan') {
      // 一扇：从空中、从高处栽下来
      knockDown(h.dir)
      return 'hit'
    }
    me.ink = Math.max(0, me.ink - Math.max(0, h.amount))
    if (me.ink <= 0) {
      breakNow()
      return 'hit'
    }
    if ((phase === 'tremble' || phase === 'dive' || phase === 'hover' || phase === 'return') && h.amount > 0) knockDown(h.dir)
    return 'hit'
  }

  const doDianhua = () => {
    dh = 0
    const gy = groundAt(bodyPos.x, bodyPos.y + 0.3, bodyPos.z)
    const at = bodyPos.clone()
    at.y = Math.min(at.y, gy + 0.02)
    if (bodyPos.y - gy > 0.6) at.y = gy
    inkCircle(at.clone().setY(at.y + 0.04), 0.95, DH_CIRCLE_MS, yaw + Math.PI, seed)
    sceneryId = addScenery(g, 'heron', at, yaw, seed % 997, id)
    const e = listScenery().find((s) => s.id === sceneryId)
    const draw = e?.obj?.userData.draw as ((k: number) => void) | undefined
    draw?.(0)
  }

  const animateDianhua = (ms: number) => {
    if (dh < 0) return
    dh += ms
    bird.fade = smoothstep(DH_CIRCLE_MS * 0.3, DH_CIRCLE_MS * 0.3 + FADE_MS, dh)
    const e = sceneryId ? listScenery().find((s) => s.id === sceneryId) : undefined
    const draw = e?.obj?.userData.draw as ((k: number) => void) | undefined
    if (draw) {
      const k = clamp((dh - DH_CIRCLE_MS - DH_DRAW_DELAY) / DH_DRAW_MS, 0, 1)
      // 一笔：起笔慢、中段快、收笔顿一下
      draw(k >= 1 ? 1.001 : smoothstep(0, 1, k))
    }
  }

  const brain: EnemyBrain & { debug(): Record<string, unknown> } = {
    combatant: me,
    get state() {
      return state
    },
    update() {
      // 了结了的不再登记回去（resolve 时注销过，这里每帧登记会把它又放回 combat.list，锁定、推开都看得见它）
      if (state !== 'resolved') register()
    },
    fixedUpdate(dt) {
      const ms = Math.max(0, dt * 1000)
      t += ms
      if (state === 'resolved') return
      lastPos.copy(bodyPos)

      // —— 不看 AI 的：掉下来、晃、收势、回巢、破 ——
      if (phase === 'fall') {
        // 交给 mover：重力、贴地
        bodyPos.copy(mover.pos)
        if (state === 'broken') {
          if (t >= BREAK_TO_FADE_MS) brain.resolve('fade')
          return
        }
        if (mover.grounded && t >= 150) setPhase('down', 'stagger')
        return
      }
      if (phase === 'down') {
        bodyPos.copy(mover.pos)
        if (t >= DOWN_MS) startReturn()
        return
      }
      if (phase === 'land') {
        const m = move()
        if (landedOnGround) bodyPos.copy(mover.pos)
        else carry()
        if (state === 'strike' && t >= (m?.activeMs ?? 150)) {
          state = 'recover'
        }
        if (t >= (m?.activeMs ?? 150) + (m?.recoverMs ?? 900)) {
          releaseToken()
          startReturn()
        }
        return
      }
      if (phase === 'return') {
        const k = clamp(t / retMs, 0, 1)
        const u = 1 - k
        // 二次贝塞尔：先往上扬，再落回高处
        bodyPos.set(0, 0, 0).addScaledVector(retFrom, u * u).addScaledVector(retCtrl, 2 * u * k).addScaledVector(ctx.home, k * k)
        keepOff(bodyPos)
        if (k >= 1) {
          bodyPos.copy(ctx.home)
          mover.pos.copy(ctx.home)
          restMs = REST_MIN + rng() * (REST_MAX - REST_MIN)
          setPhase('perch', 'alert')
          return
        }
        carry()
        return
      }

      const ai = g.enemies?.ai !== false
      if (!ai || !g.combat) {
        if (phase !== 'perch') {
          dropTele()
          releaseToken()
          startReturn()
        } else if (state !== 'idle') state = 'idle'
        if (phase === 'perch') sit()
        else bodyPos.copy(mover.pos)
        return
      }
      const s = playerState()
      if (!s) return
      const p = s.position
      const dx = p.x - bodyPos.x
      const dz = p.z - bodyPos.z
      const dh2 = Math.hypot(dx, dz)
      const d3 = Math.hypot(dx, dz, p.y - bodyPos.y)
      urgent = isUrgent()

      switch (phase) {
        case 'perch': {
          sit()
          // 遭遇里的圭角要等这一场开打了才醒、才扑（原来从巢量 16 米，场外 20 米就扑下来，
          // 扑完这一场才开打、马上又因出了入画半径收稿）。擂台、测试生的（没有遭遇）照旧
          const inFight = !ctx.encounter || g.combat?.encounter === ctx.encounter
          const sees = inFight && !fightingElsewhere(g, ctx.encounter) && (urgent ? d3 < ALERT_URGENT : dh2 < ALERT && p.y < bodyPos.y + 3)
          if (state === 'idle') {
            if (sees) state = 'alert'
            break
          }
          if (!sees && d3 > ALERT * GIVE_UP) {
            releaseToken()
            state = 'idle'
            break
          }
          if (!sees) break
          restMs -= ms
          if (restMs > 0 && !urgent) break
          if (g.combat.requestToken(id)) {
            stats.dives++
            redrawThis = nextRedraw()
            redrawn = false
            stats.redrawLog.push(redrawThis)
            const hi = urgent ? GJ_TREMBLE_URGENT_MAX : GJ_TREMBLE_MAX
            trembleMs = GJ_TREMBLE_MIN + rng() * (hi - GJ_TREMBLE_MIN)
            trembleStart = g.pace.pacedNow
            setPhase('tremble', 'windup')
          }
          break
        }
        case 'tremble':
          sit()
          if (t + 1e-6 >= trembleMs) {
            const at = bodyPos.clone()
            at.y += 0.3
            const actual = t
            if (startDive(at)) stats.trembles.push({ planned: trembleMs, actual, start: trembleStart, tele: g.pace.pacedNow, urgent })
            else {
              releaseToken()
              setPhase('perch', 'alert')
            }
          }
          break
        case 'dive': {
          if (!tele) {
            releaseToken()
            startReturn()
            break
          }
          const pr = tele.progress
          if (redrawThis && !redrawn && pr >= GJ_P_C1) {
            // 在第一个拐角停住：擦掉重来
            redrawn = true
            stats.redraws++
            bodyPos.copy(path[1])
            dropTele()
            hoverMs = REDRAW_HOVER_MIN + rng() * (REDRAW_HOVER_MAX - REDRAW_HOVER_MIN)
            carry()
            setPhase('hover', 'windup')
            break
          }
          if (pr >= 1) {
            tele = null
            strikeNow()
            break
          }
          along(pr, bodyPos)
          carry()
          break
        }
        case 'hover':
          carry()
          if (t + 1e-6 >= hoverMs && !startDive(bodyPos.clone())) {
            releaseToken()
            startReturn()
          }
          break
      }
    },
    lateUpdate(dt) {
      const ms = Math.max(0, dt * 1000)
      anim += ms
      animateDianhua(ms)
      // 朝向：飞的时候顺着走向，蹲着时看主角
      if (ms > 0) {
        vel.subVectors(bodyPos, lastPos)
        const h = Math.hypot(vel.x, vel.z)
        const p = g.player?.state.position
        let want = yaw
        let wantPitch = 0
        if (phase === 'dive' || phase === 'return' || phase === 'hover') {
          if (h > 1e-4) want = Math.atan2(-vel.x, -vel.z)
          if (phase === 'dive' && path.length === 4 && tele && tele.progress >= GJ_P_C2) {
            const [, , C2, E] = path
            want = Math.atan2(-(E.x - C2.x), -(E.z - C2.z))
            wantPitch = Math.atan2(E.y - C2.y, Math.hypot(E.x - C2.x, E.z - C2.z))
          } else if (h > 1e-4) wantPitch = clamp(Math.atan2(vel.y, h), -0.6, 0.6)
          if (phase === 'hover' && p) want = Math.atan2(-(p.x - bodyPos.x), -(p.z - bodyPos.z))
        } else if (p && state !== 'broken' && phase !== 'fall' && phase !== 'down' && state !== 'idle') want = Math.atan2(-(p.x - bodyPos.x), -(p.z - bodyPos.z))
        else if (state === 'idle') want = ctx.yaw
        const k = 1 - Math.exp(-ms / 70)
        yaw += angleDelta(yaw, want) * k
        pitch += (wantPitch - pitch) * k
      }
      // 姿势
      const pose = bird.pose
      pose.tick = Math.floor(anim / 83.33)
      const flapStep = (hz: number) => [-1, 0.15, 1, 0.15][Math.floor((anim / 1000) * hz * 4) % 4]
      pose.wing = 0
      pose.flap = 0
      pose.sweep = 0
      pose.crouch = 0
      pose.tremble = state === 'idle' ? 0.006 : 0.012
      const pr = tele ? tele.progress : 0
      switch (phase) {
        case 'tremble':
          pose.tremble = 0.05
          pose.crouch = 0.6
          pose.wing = 0.3
          pose.flap = flapStep(14) * 0.4
          break
        case 'dive':
          if (pr < GJ_P_HOLD) {
            pose.crouch = 1 - pr / GJ_P_HOLD
            pose.wing = 0.5 + (pr / GJ_P_HOLD) * 0.5
            pose.tremble = 0.035
          } else if (pr < GJ_P_C2) {
            pose.wing = 1
            pose.flap = flapStep(3)
            pose.tremble = 0.018
          } else {
            pose.wing = 1
            pose.sweep = 1
            pose.tremble = 0.01
          }
          break
        case 'hover':
          pose.wing = 1
          pose.flap = flapStep(4)
          pose.tremble = 0.045
          break
        case 'return':
          pose.wing = 1
          pose.flap = flapStep(2.5)
          break
        case 'land':
          pose.wing = landedOnGround ? 0.85 : 1
          pose.flap = landedOnGround ? -1 : flapStep(3)
          pose.crouch = landedOnGround ? 0.8 : 0
          pose.tremble = 0.02
          break
        case 'fall':
        case 'down':
          pose.wing = 0.7
          pose.flap = phase === 'fall' ? flapStep(5) : -1
          pose.crouch = 1
          pose.tremble = 0.03
          break
      }
      if (state === 'broken' || state === 'resolved') {
        pose.wing = 0.6
        pose.flap = -1
        pose.crouch = 1
        pose.tremble = 0.004
        pose.sweep = 0
      }
      brk = state === 'broken' || state === 'resolved' ? Math.min(1, brk + ms / 400) : Math.max(0, brk - ms / 200)
      if (state === 'resolved' && dh < 0) fade = Math.min(1, fade + ms / FADE_MS)
      else if (state !== 'resolved') fade = 0
      bird.brk = brk
      bird.eye = brk
      if (dh < 0) bird.fade = fade
      bird.sync()
      root.position.copy(bodyPos)
      root.rotation.y = yaw
      root.rotation.x = pitch
      lockPoint.copy(bodyPos)
      lockPoint.y += 0.75
      root.visible = !(state === 'resolved' && (dh < 0 ? fade >= 1 : bird.fade >= 1))
    },
    reset() {
      dropTele()
      releaseToken()
      mover.pos.copy(ctx.home)
      mover.impulse(KILL_VY)
      bodyPos.copy(ctx.home)
      yaw = ctx.yaw
      pitch = 0
      me.ink = me.inkMax
      brk = 0
      fade = 0
      dh = -1
      bird.fade = 0
      restMs = 0
      setPhase('perch', 'idle')
      register()
    },
    resolve(how) {
      if (state === 'resolved') return
      dropTele()
      releaseToken()
      state = 'resolved'
      t = 0
      unreg()
      if (how === 'dianhua') doDianhua()
      g.events.emit('enemy:resolve', { id, kind: ctx.kind, cls: 'cheng', how, pos: bodyPos.clone() })
    },
    dispose() {
      dropTele()
      releaseToken()
      unreg()
      g.scene.remove(root)
      bird.dispose()
    },
    debug() {
      return {
        phase,
        state,
        dives: stats.dives,
        redraws: stats.redraws,
        strikes: stats.strikes,
        trembles: stats.trembles.map((x) => ({ ...x })),
        redrawLog: [...stats.redrawLog],
        path: path.map((p) => [p.x, p.y, p.z]),
        inkFrom: spec?.inkFrom ?? null,
        home: [ctx.home.x, ctx.home.y, ctx.home.z],
        pos: [bodyPos.x, bodyPos.y, bodyPos.z],
        urgent,
        scenery: sceneryId,
      }
    },
  }
  register()
  return brain
}

export default create
