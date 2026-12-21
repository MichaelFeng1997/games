// 版：成。本该是圆的东西被画扁了——一张雕版拓下来的纸片，永远拿正面对着你。
//
//   · 正面（和背面）是平的：笔从纸面上滑过去，'slid'，只削 0.2；纸边才吃得住笔：侧面 'hit'，×2。
//     重笔从正面来也破得开（'hit' ×1）。起手推撞时挨了侧面一笔：推撞断掉，晃一下。
//   · 转身有上限：每秒 90°。绕着它走，它跟不上——这就是“绕”。
//   · 扇一下就倒：纸顺着风向躺平（迎风倒仰、背风扑倒），躺着的时候哪儿都吃笔（×2），2.4 秒后弹回来。
//   · 上不了坎：纸是贴着地“滑”的，前面一高过 0.25 米（台阶、墙、陡坎）就停住。
//   · 推撞：起手 700 毫秒往后仰（一条单线从脚下往前划出 1.8 米），黑透就扑出去 1.2 米。起手时朝向锁死，线指哪儿就推哪儿。
//   · 墨被削下去，正面的焦墨上露出横擦的飞白（不是血条，是纸上的墨真的少了）。
//   · 破：墨块退成纸，只剩淡灰的刻线和一点亮的眼（落笔处），2.5 秒后化开。
//   · 点化（resolve('dianhua')，或破了以后挨一下 'dianhua'）：一个墨圈把它圈住（“画圆”），纸化开，
//     原地长出一块卧石或一棵小松（scenery 'stone' / 'pine'，id = 这只版的 id），没有碰撞体。
//
// 计时都在 fixedUpdate 里按 paced 的毫秒累加；随机只用按 id 播种的 mulberry32。
// 调试：lb.enemy(id).debug() → { face, flat, variant, blocked, lastOutcome, ... }

import * as THREE from 'three'
import { angleDelta, clamp, easeOutBack, mulberry32, smoothstep } from '../../core/math'
import { PLAYER_DIM, type Combatant, type EnemyBrain, type EnemyFactory, type EnemyState, type HitInfo, type HitOutcome, type MoveDef, type TelegraphHandle } from '../../core/types'
import { inkCircle } from '../../combat/telegraph'
import { Queries } from '../../player/controller'
import { fightingElsewhere } from '../common'
import { addScenery, listScenery } from '../scenery'
import { clearLine, flowDir } from '../nav'
import type { MoverSize } from '../mover'
import { makePaper, registerPaperScenery, STONE_SCALE, type PaperVariant } from '../creature/paper'

/** 每秒最多转多少（弧度）：90° */
export const BAN_TURN_RATE = Math.PI / 2
/** 正面（和背面）的半角：这之内笔是滑过去的 */
export const BAN_FRONT_DEG = 55
/** 正面挨笔只削这么多 */
export const BAN_SLID_MUL = 0.2
/** 侧面（纸边）、躺倒时挨笔 */
export const BAN_EDGE_MUL = 2
/** 扇倒以后躺多久（毫秒） */
export const BAN_FLAT_MS = 2400
/**
 * 一次倒下最多躺这么久（毫秒）。躺着再扇只是再多躺一会儿，不再从头计时——
 * 原来每扇一下 flatT 归零，站在旁边一直扇，它就永远起不来
 */
export const BAN_FLAT_CAP_MS = 4000
/** 前面高出这么多就上不去（米） */
export const BAN_MAX_RISE = 0.25

const INK = 45
const SPEED = 1.6
const ALERT = 10
const GIVE_UP = 1.8
const RADIUS = 0.55
const BREAK_TO_FADE_MS = 2500
const FADE_MS = 650
const FALL_MS = 260
const RISE_MS = 320
const LUNGE = 1.2
const STAGGER_MS = 380
/** 点化：墨圈画多久、纸化开多久、成景长出来多久（毫秒） */
const DH_CIRCLE_MS = 420
const DH_PAPER_MS = 520
const DH_GROW_DELAY = 240
const DH_GROW_MS = 700

function hashId(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const create: EnemyFactory = (ctx) => {
  registerPaperScenery()
  const { g, mover, id } = ctx
  const seed = hashId(id)
  const rng = mulberry32(seed)
  const variant: PaperVariant = ctx.opts.variant === 'pine' || ctx.opts.variant === 'stone' ? ctx.opts.variant : rng() < 0.5 ? 'stone' : 'pine'

  const paper = makePaper(variant)
  const root = paper.root
  // Mover 自己也会迈坎（默认 0.45 米）——推开、击退的位移走它的 settle。
  // 版上不了 0.25 米以上的坎，mover 也照这个数
  const sized = mover as typeof mover & { configure?(s: MoverSize): unknown }
  if (typeof sized.configure === 'function') sized.configure({ radius: RADIUS, height: paper.height, stepUp: BAN_MAX_RISE })
  root.name = `enemy:${id}`
  root.rotation.order = 'YXZ'
  g.scene.add(root)

  let state: EnemyState = 'idle'
  let t = 0
  /** 朝向（弧度，和 mover.yaw 同一个约定：正面朝 (-sin, 0, -cos)） */
  let face = ctx.yaw
  let tele: TelegraphHandle | null = null
  let unregister: (() => void) | null = null
  const lockPoint = new THREE.Vector3()
  /** 躺倒：0 立着 … 1 躺平；fallSign +1 往后仰（脸朝天），-1 往前扑 */
  let flat = 0
  let flatT = -1
  /** 这一次倒下已经躺了多久（毫秒；见 BAN_FLAT_CAP_MS） */
  let downMs = 0
  let fallSign = 1
  /** 弹回来的那一下（0..1） */
  let rising = -1
  let blocked = false
  let lastOutcome: HitOutcome | null = null
  /** 挨了一笔滑过去：纸抖一下（毫秒，倒数） */
  let shiver = 0
  let shiverSign = 1
  /** 动画的钟（毫秒，paced，lateUpdate 走） */
  let anim = 0
  let brk = 0
  let fade = 0
  /** 点化：开始以来多少毫秒；-1 没点化 */
  let dh = -1
  let sceneryId: string | null = null
  let lungeLeft = 0
  const q = new Queries()
  const _a = new THREE.Vector3()
  const _b = new THREE.Vector3()

  const me: Combatant = {
    id,
    faction: 'blight',
    kind: ctx.kind,
    cls: 'cheng',
    pos: mover.pos,
    radius: RADIUS,
    height: paper.height,
    ink: INK,
    inkMax: INK,
    lockable: true,
    lockPoint,
    vulnerable: () => state !== 'broken' && state !== 'resolved',
    onHit: (h) => onHit(h),
  }

  const move = (): MoveDef | undefined => g.combat?.moves['ban.shove']
  const fwd = (yaw: number, out = new THREE.Vector3()) => out.set(-Math.sin(yaw), 0, -Math.cos(yaw))
  const releaseToken = () => g.combat?.releaseToken(id)
  const dropTele = () => {
    tele?.cancel()
    tele = null
  }
  const enter = (s: EnemyState) => {
    state = s
    t = 0
  }
  const register = () => {
    if (!unregister && g.combat) unregister = g.combat.register(me)
  }
  const unreg = () => {
    unregister?.()
    unregister = null
  }

  /** 从 here 往 dir（水平单位向量）挪 step 米挡不挡：纸边前面的坎、墙，或者地形陡坎 */
  const blockedAhead = (dir: THREE.Vector3, step: number): boolean => {
    const p = mover.pos
    const look = RADIUS * 0.6 + step
    const bvh = g.world.collider
    if (bvh) {
      q.bvh = bvh
      // 膝下一根水平的射线：碰到陡的面（台阶的立面、墙）就是挡住了
      if (q.raycast(p.x, p.y + BAN_MAX_RISE, p.z, dir.x, 0, dir.z, look, true) && Math.abs(q.hitNormal.y) < 0.7) return true
      // 往前探一根向下的：前面落脚处比脚底高出太多（射线从坎里面出发时会漏，上面那根兜住）
      const ax = p.x + dir.x * look
      const az = p.z + dir.z * look
      if (q.raycast(ax, p.y + 1.2, az, 0, -1, 0, 2.4, true) && q.hitPoint.y - p.y > BAN_MAX_RISE) return true
    }
    const h0 = g.world.heightAt(p.x, p.z)
    const h1 = g.world.heightAt(p.x + dir.x * look, p.z + dir.z * look)
    // 地形：只在站在地形上时看（站在碰撞体上时地形可能在很低的地方）
    if (Math.abs(p.y - h0) < 0.3 && h1 - h0 > BAN_MAX_RISE * (look / 0.5) + 0.02) return true
    return false
  }

  /** 平着挪一步（被挡就不挪）：返回挪了没有 */
  const slide = (dir: THREE.Vector3, dist: number): boolean => {
    if (dist <= 0) return false
    if (blockedAhead(dir, dist)) {
      blocked = true
      return false
    }
    mover.pos.x += dir.x * dist
    mover.pos.z += dir.z * dist
    return true
  }

  /**
   * 走流场（没烘焙就直线），但被坎挡住就停；朝向不让 mover 改。
   * 原来是“让 mover.flowToPlayer 先走、量走了多少、退回去再自己 slide”——最早的空壳 mover 当场就挪，
   * 现在的 Mover 却把位移攒到 settle 才走：量到的是 0，版自己的坎检查不起作用，位移留给 settle 去走（迈得上 0.45 米的坎）。
   * 现在方向自己算，和 Mover.seek 一个办法：直线走得通就直线，否则流场，都没有就直线；再自己 slide
   */
  const approach = (dt: number) => {
    const p = g.player?.state.position
    if (!p || !(dt > 0)) return
    mover.yaw = face
    const x = mover.pos.x
    const z = mover.pos.z
    let d = SPEED * dt
    if (clearLine(x, z, p.x, p.z, RADIUS) || !flowDir(x, z, _a)) {
      const L = Math.hypot(p.x - x, p.z - z)
      if (L < 1e-3) return
      _a.set((p.x - x) / L, 0, (p.z - z) / L)
      d = Math.min(d, L)
    } else _a.y = 0
    blocked = false
    slide(_a, d)
  }

  /** 朝 target 转，每秒不超过 BAN_TURN_RATE */
  const turnToward = (target: number, dt: number) => {
    const d = angleDelta(face, target)
    const step = BAN_TURN_RATE * Math.max(0, dt)
    face += clamp(d, -step, step)
    face = Math.atan2(Math.sin(face), Math.cos(face))
    mover.yaw = face
  }

  const knockFlat = (h: HitInfo) => {
    dropTele()
    releaseToken()
    // 躺着（或正弹起来）再扇：还是这一次倒下，剩下的躺倒时间补回满的，但总共不超过 BAN_FLAT_CAP_MS；躺够了只抖一下
    const lying = state === 'stagger' && (flatT >= 0 || rising >= 0)
    if (lying && downMs >= BAN_FLAT_CAP_MS) {
      shiver = 160
      shiverSign = -shiverSign
      return
    }
    if (!lying) {
      // 风从哪边来，纸往哪边倒：风顺着正面的法线吹（从前面来）就往后仰
      const along = h.dir.x * -Math.sin(face) + h.dir.z * -Math.cos(face)
      fallSign = along <= 0 ? 1 : -1
      if (Math.abs(along) < 0.2) fallSign = (seed & 1) === 0 ? 1 : -1
      downMs = 0
    }
    flatT = lying ? Math.max(0, BAN_FLAT_MS - (BAN_FLAT_CAP_MS - downMs)) : 0
    rising = -1
    enter('stagger')
  }

  const breakNow = () => {
    dropTele()
    releaseToken()
    lungeLeft = 0
    enter('broken')
    g.events.emit('enemy:break', { id, kind: ctx.kind, pos: mover.pos.clone() })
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
    // 扇：纸一吹就倒
    if (h.move === 'fan') {
      knockFlat(h)
      return (lastOutcome = 'hit')
    }
    // 笔从哪边来：h.dir 是从出手的指向它；对着正面的法线看
    const cosA = -(h.dir.x * -Math.sin(face) + h.dir.z * -Math.cos(face))
    const edgeOn = Math.abs(cosA) < Math.cos((BAN_FRONT_DEG * Math.PI) / 180)
    const down = flatT >= 0 && state === 'stagger'
    let mul: number
    let out: HitOutcome
    if (down || edgeOn) {
      mul = BAN_EDGE_MUL
      out = 'hit'
    } else if (h.heavy && cosA > 0) {
      // 重笔从正面破开
      mul = 1
      out = 'hit'
    } else {
      mul = BAN_SLID_MUL
      out = 'slid'
      shiver = 160
      shiverSign = -shiverSign
    }
    me.ink = Math.max(0, me.ink - Math.max(0, h.amount) * mul)
    lastOutcome = out
    if (me.ink <= 0) {
      breakNow()
      return out
    }
    if (out === 'hit' && !down && (state === 'windup' || h.heavy)) {
      // 起手时挨了纸边一笔（或挨了重笔）：推撞断掉，晃一下
      dropTele()
      releaseToken()
      enter('stagger')
    } else if (state === 'idle') enter('alert')
    return out
  }

  const doDianhua = () => {
    dh = 0
    const pos = mover.pos.clone()
    inkCircle(pos.clone().setY(pos.y + 0.04), variant === 'pine' ? 1.15 : 1.05, DH_CIRCLE_MS, face + Math.PI, seed)
    sceneryId = addScenery(g, variant, pos, face, seed % 997, id)
    const e = listScenery().find((s) => s.id === sceneryId)
    if (e?.obj) {
      e.obj.userData.baseScale ??= e.obj.scale.x
      e.obj.scale.setScalar(1e-3)
    }
  }

  /** 点化后：纸化开，成景从地里长出来 */
  const animateDianhua = (ms: number) => {
    if (dh < 0) return
    dh += ms
    paper.fade = smoothstep(DH_CIRCLE_MS * 0.4, DH_CIRCLE_MS * 0.4 + DH_PAPER_MS, dh)
    const e = sceneryId ? listScenery().find((s) => s.id === sceneryId) : undefined
    if (e?.obj) {
      const k = clamp((dh - DH_CIRCLE_MS - DH_GROW_DELAY) / DH_GROW_MS, 0, 1)
      const base = (e.obj.userData.baseScale as number | undefined) ?? (variant === 'stone' ? STONE_SCALE : 1)
      // 先长宽、再长高：像一笔圆从扁的纸里“画”出来
      const sx = Math.max(1e-3, base * easeOutBack(clamp(k * 1.4, 0, 1), 1.2))
      const sy = Math.max(1e-3, base * easeOutBack(clamp(k * 1.1 - 0.1, 0, 1), 1.4))
      e.obj.scale.set(sx, sy, sx)
      e.obj.updateMatrixWorld()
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
      if (shiver > 0) shiver = Math.max(0, shiver - ms)
      if (state === 'broken') {
        if (t >= BREAK_TO_FADE_MS) brain.resolve('fade')
        return
      }
      // 躺倒、弹起来不看 AI 开没开
      if (state === 'stagger') {
        if (flatT >= 0) {
          flatT += ms
          downMs += ms
          if (flatT >= BAN_FLAT_MS) {
            flatT = -1
            rising = 0
          }
          return
        }
        if (rising >= 0) {
          downMs += ms
          rising += ms / RISE_MS
          if (rising >= 1) {
            rising = -1
            enter('alert')
          }
          return
        }
        if (t >= STAGGER_MS) enter('alert')
        return
      }
      const ai = g.enemies?.ai !== false
      if (!ai || !g.combat) {
        if (state !== 'idle') {
          dropTele()
          releaseToken()
          lungeLeft = 0
          enter('idle')
        }
        return
      }
      const p = g.player?.state.position
      if (!p) return
      const dx = p.x - mover.pos.x
      const dz = p.z - mover.pos.z
      const d = Math.hypot(dx, dz)
      const toPlayer = Math.atan2(-dx, -dz)
      const m = move()
      const reach = m ? (m.arc ? m.arc.radius : m.reach) : 1.8
      switch (state) {
        case 'idle': {
          if (d < ALERT && Math.abs(p.y - mover.pos.y) < 4 && !fightingElsewhere(g, ctx.encounter)) {
            enter('alert')
            break
          }
          // 不在家：慢慢滑回去
          const hx = ctx.home.x - mover.pos.x
          const hz = ctx.home.z - mover.pos.z
          const hd = Math.hypot(hx, hz)
          if (hd > 0.6) {
            turnToward(Math.atan2(-hx, -hz), dt)
            _a.set(hx / hd, 0, hz / hd)
            slide(_a, Math.min(hd, SPEED * 0.6 * dt))
          } else turnToward(ctx.yaw, dt)
          break
        }
        case 'alert': {
          turnToward(toPlayer, dt)
          if (d > ALERT * GIVE_UP || Math.abs(p.y - mover.pos.y) > 6) {
            releaseToken()
            enter('idle')
            break
          }
          if (d > reach * 0.8) {
            approach(dt)
            break
          }
          // 够得着了：脸要先转过来（差 20° 以内）才起手
          if (Math.abs(angleDelta(face, toPlayer)) > (20 * Math.PI) / 180) break
          if (m && g.combat.requestToken(id)) {
            const f = fwd(face, _a)
            const a = _b.copy(mover.pos).addScaledVector(f, 0.15)
            a.y += 0.05
            tele = g.combat.telegraph({ owner: id, kind: m.telegraph ?? 'line', ms: m.windupMs, path: [a.clone(), a.clone().addScaledVector(f, reach)] })
            enter('windup')
          }
          break
        }
        case 'windup':
          // 朝向锁死：线指哪儿就推哪儿
          if (!m || !tele) {
            dropTele()
            releaseToken()
            enter('alert')
            break
          }
          if (tele.progress >= 1) {
            tele = null
            g.combat.strike(me, m, face)
            // 扑出去 1.2 米，但不穿过主角
            lungeLeft = Math.min(LUNGE, Math.max(0, d - RADIUS - PLAYER_DIM.radius - 0.05))
            enter('strike')
          }
          break
        case 'strike': {
          const act = Math.max(1, m?.activeMs ?? 150)
          if (lungeLeft > 0) {
            const step = Math.min(lungeLeft, (LUNGE / act) * ms)
            blocked = false
            if (!slide(fwd(face, _a), step)) lungeLeft = 0
            else lungeLeft -= step
          }
          if (!m || t >= m.activeMs) {
            lungeLeft = 0
            enter('recover')
          }
          break
        }
        case 'recover':
          if (!m || t >= m.recoverMs) {
            releaseToken()
            enter('alert')
          }
          break
      }
    },
    lateUpdate(dt) {
      const ms = Math.max(0, dt * 1000)
      anim += ms
      animateDianhua(ms)
      // 破：墨退成炭稿；化开
      brk = state === 'broken' || state === 'resolved' ? Math.min(1, brk + ms / 400) : Math.max(0, brk - ms / 200)
      if (state === 'resolved' && dh < 0) fade = Math.min(1, fade + ms / FADE_MS)
      else if (state !== 'resolved') fade = 0
      // 躺倒
      if (state === 'stagger' && flatT >= 0) flat = Math.min(1, flat + ms / FALL_MS)
      else if (rising >= 0) flat = 1 - easeOutBack(clamp(rising, 0, 1), 2.2)
      else flat = Math.max(0, flat - ms / FALL_MS)
      const fallAng = flat >= 0 ? (Math.PI / 2 - 0.05) * Math.min(1, flat) * Math.min(1, flat) : 0

      root.position.copy(mover.pos)
      root.rotation.y = face
      root.rotation.x = fallSign * fallAng
      // 滑行时纸轻轻颤（像一张立着的纸被气流推着），挨了滑笔抖一下
      const moving = state === 'alert' ? 1 : 0
      const sh = shiver > 0 ? Math.sin(anim * 0.09) * (shiver / 160) * 0.07 * shiverSign : 0
      root.rotation.z = moving * Math.sin(anim * 0.006 + seed) * 0.025 + sh

      // 纸上沿的弯：起手往后仰，扑出去往前扣；平时随气流抖一点
      const m = move()
      let bend = Math.sin(anim * 0.0041 + seed * 0.37) * 0.025
      if (state === 'windup' && tele) bend = 0.32 * smoothstep(0, 1, tele.progress)
      else if (state === 'strike') bend = -0.34
      else if (state === 'recover' && m) bend = -0.34 * (1 - smoothstep(0, Math.max(1, m.recoverMs * 0.5), t))
      if (state === 'stagger' && flatT < 0 && rising < 0) bend = Math.sin(t * 0.05) * 0.12 * (1 - t / STAGGER_MS)
      paper.bend = bend
      paper.brk = brk
      paper.eye = Math.max(brk, 0)
      paper.wear = clamp(1 - me.ink / me.inkMax, 0, 1)
      if (dh < 0) paper.fade = fade
      paper.sync()
      lockPoint.copy(mover.pos)
      lockPoint.y += paper.height * (0.6 - 0.45 * flat)
      root.visible = !(state === 'resolved' && (dh < 0 ? fade >= 1 : paper.fade >= 1))
    },
    reset() {
      dropTele()
      releaseToken()
      mover.pos.copy(ctx.home)
      mover.yaw = ctx.yaw
      face = ctx.yaw
      me.ink = me.inkMax
      flat = 0
      flatT = -1
      rising = -1
      lungeLeft = 0
      brk = 0
      fade = 0
      dh = -1
      paper.fade = 0
      enter('idle')
      register()
    },
    resolve(how) {
      if (state === 'resolved') return
      dropTele()
      releaseToken()
      lungeLeft = 0
      enter('resolved')
      unreg()
      if (how === 'dianhua') doDianhua()
      g.events.emit('enemy:resolve', { id, kind: ctx.kind, cls: 'cheng', how, pos: mover.pos.clone() })
    },
    dispose() {
      dropTele()
      releaseToken()
      unreg()
      g.scene.remove(root)
      paper.dispose()
    },
    debug() {
      return {
        face,
        flat,
        down: state === 'stagger' && flatT >= 0,
        variant,
        blocked,
        lastOutcome,
        turnRate: BAN_TURN_RATE,
        frontDeg: BAN_FRONT_DEG,
        scenery: sceneryId,
      }
    },
  }
  mover.yaw = face
  register()
  return brain
}

export default create
