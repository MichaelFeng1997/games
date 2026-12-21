// 胶囊空壳大脑：最小的占位大脑。四种疵（墨滴、版、圭角、墨猪）都有自己的大脑，现在不用它。
//
// 做的事只有：
//   · 一个画出来的胶囊（勾线分组号 OUTLINE_GROUP.*，墨色按种类深浅，不是红、不是血）；
//   · 登记一个 Combatant（阵营 blight，墨 = spec.ink，被打掉墨到 0 就“破”：发 enemy:break，2.5 秒后淡去：
//     resolve('fade') 发 enemy:resolve）；
//   · idle → 主角进了 alertRange 就 alert → 走近到够得着 → 要令牌 → 起预警（招的 telegraph 种类、windupMs）
//     → 黑透即出手（g.combat.strike）→ 收势 → 交还令牌 → 再来。
//   · g.enemies.ai 为 false：回到 idle 站着（正在起的预警撤掉、令牌交回），能挨打、能破。
// 计时一律在 fixedUpdate 里按 paced 的毫秒累加，顿的时候也停。

import * as THREE from 'three'
import type { BlightClass, Combatant, EnemyBrain, EnemyCtx, EnemyState, HitInfo, HitOutcome, MoveDef, TelegraphHandle } from '../../core/types'
import { makePaintMaterial } from '../../render/materials'

export interface CapsuleSpec {
  /** g.combat.moves 里的招 */
  move: string
  radius: number
  height: number
  /** 满墨 */
  ink: number
  /** 勾线分组号（OUTLINE_GROUP.*） */
  outline: number
  /** 墨色：inkWash 的值，0 浓墨 … 1 留白 */
  tone: number
  /** 主角进了这个距离（米）就警觉 */
  alertRange: number
  /** 走近的速度（米/秒） */
  speed: number
  cls?: BlightClass
  elite?: boolean
}

/** 破了以后多久淡去（毫秒，paced） */
const BREAK_TO_FADE_MS = 2500
/** 警觉了但离得太远就放弃（alertRange 的倍数） */
const GIVE_UP = 1.8

/** 同一种墨色、同一个分组号共用一个材质 */
const materials = new Map<string, THREE.ShaderMaterial>()
function capsuleMaterial(outline: number, tone: number): THREE.ShaderMaterial {
  const key = `${outline}:${tone.toFixed(3)}`
  let m = materials.get(key)
  if (!m) {
    const t = tone.toFixed(3)
    m = makePaintMaterial({
      name: `blight-shell-${outline}`,
      id: outline,
      fragment: `void paint(inout vec3 col, inout float line, vec3 N) { col = inkWash(${t} + 0.18 * washRamp(softLight(N))); }`,
    })
    materials.set(key, m)
  }
  return m
}

export function capsuleBrain(ctx: EnemyCtx, spec: CapsuleSpec): EnemyBrain {
  const { g, mover } = ctx
  const id = ctx.id

  const root = new THREE.Group()
  root.name = `enemy:${id}`
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(spec.radius, Math.max(0.01, spec.height - 2 * spec.radius), 4, 12),
    capsuleMaterial(spec.outline, spec.tone),
  )
  body.position.y = spec.height / 2
  root.add(body)
  g.scene.add(root)

  let state: EnemyState = 'idle'
  /** 这个状态里过了多久（毫秒，paced） */
  let t = 0
  let tele: TelegraphHandle | null = null
  let unregister: (() => void) | null = null
  const lockPoint = new THREE.Vector3()

  const me: Combatant = {
    id,
    faction: 'blight',
    kind: ctx.kind,
    cls: spec.cls ?? 'cheng',
    pos: mover.pos,
    radius: spec.radius,
    height: spec.height,
    ink: spec.ink,
    inkMax: spec.ink,
    lockable: true,
    lockPoint,
    elite: spec.elite,
    vulnerable: () => state !== 'broken' && state !== 'resolved',
    onHit: (h) => onHit(h),
  }

  const move = (): MoveDef | undefined => g.combat?.moves[spec.move]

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

  const playerPos = () => g.player?.state.position

  const onHit = (h: HitInfo): HitOutcome => {
    if (state === 'broken' || state === 'resolved') return 'immune'
    me.ink = Math.max(0, me.ink - Math.max(0, h.amount))
    if (me.ink <= 0) {
      dropTele()
      releaseToken()
      enter('broken')
      g.events.emit('enemy:break', { id, kind: ctx.kind, pos: mover.pos.clone() })
    } else if (state === 'idle') enter('alert')
    return 'hit'
  }

  const brain: EnemyBrain = {
    combatant: me,
    get state() {
      return state
    },
    update() {
      // 了结了的不再登记回去（resolve 时注销过，这里每帧登记会把它又放回 combat.list，锁定、推开都看得见它）
      if (state !== 'resolved') register()
    },
    fixedUpdate(dt) {
      const ms = dt * 1000
      t += ms
      if (state === 'resolved') return
      if (state === 'broken') {
        if (t >= BREAK_TO_FADE_MS) brain.resolve('fade')
        return
      }
      const ai = g.enemies?.ai !== false
      if (!ai || !g.combat) {
        if (state !== 'idle') {
          dropTele()
          releaseToken()
          enter('idle')
        }
        return
      }
      const p = playerPos()
      if (!p) return
      const dx = p.x - mover.pos.x
      const dz = p.z - mover.pos.z
      const d = Math.hypot(dx, dz)
      const m = move()
      const reach = m ? (m.arc ? m.arc.radius : m.reach) : 2
      switch (state) {
        case 'idle':
          if (d < spec.alertRange && Math.abs(p.y - mover.pos.y) < 4) enter('alert')
          break
        case 'alert': {
          if (d > spec.alertRange * GIVE_UP) {
            releaseToken()
            enter('idle')
            break
          }
          if (d > reach * 0.8) {
            mover.flowToPlayer(spec.speed, dt)
            break
          }
          mover.yaw = Math.atan2(-dx, -dz)
          if (m && g.combat.requestToken(id)) {
            const fwd = new THREE.Vector3(-Math.sin(mover.yaw), 0, -Math.cos(mover.yaw))
            const a = mover.pos.clone().setY(mover.pos.y + 0.05)
            const kind = m.telegraph ?? 'line'
            // 一整圈的招（墨猪的“涨”）起圈形预警；别的是脚下朝前一条线
            const ring = m.arc && Math.abs(m.arc.to - m.arc.from) >= Math.PI * 2 - 1e-3
            tele = ring
              ? g.combat.telegraph({ owner: id, kind, ms: m.windupMs, ring: { center: a, radius: reach } })
              : g.combat.telegraph({ owner: id, kind, ms: m.windupMs, path: [a, a.clone().addScaledVector(fwd, reach)] })
            enter('windup')
          }
          break
        }
        case 'windup':
          if (!m || !tele) {
            dropTele()
            releaseToken()
            enter('alert')
            break
          }
          if (tele.progress >= 1) {
            tele = null
            g.combat.strike(me, m, mover.yaw)
            enter('strike')
          }
          break
        case 'strike':
          if (!m || t >= m.activeMs) enter('recover')
          break
        case 'recover':
          if (!m || t >= m.recoverMs) {
            releaseToken()
            enter('alert')
          }
          break
        case 'stagger':
          if (t >= 300) enter('alert')
          break
      }
    },
    lateUpdate() {
      root.position.copy(mover.pos)
      root.rotation.y = mover.yaw
      lockPoint.copy(mover.pos).y += spec.height * 0.6
      // 起手时身子拉长一点（墨滴“身子拉长 600 毫秒”的最简版）；破了就矮下去
      const k = state === 'windup' && tele ? tele.progress : 0
      const sy = state === 'broken' ? 0.55 : 1 + 0.25 * k
      body.scale.set(1 / Math.sqrt(sy), sy, 1 / Math.sqrt(sy))
      body.position.y = (spec.height / 2) * sy
      root.visible = state !== 'resolved'
    },
    reset() {
      dropTele()
      releaseToken()
      mover.pos.copy(ctx.home)
      mover.yaw = ctx.yaw
      me.ink = me.inkMax
      enter('idle')
      register()
    },
    resolve(how) {
      if (state === 'resolved') return
      dropTele()
      releaseToken()
      enter('resolved')
      unreg()
      g.events.emit('enemy:resolve', { id, kind: ctx.kind, cls: me.cls ?? 'cheng', how, pos: mover.pos.clone() })
    },
    dispose() {
      dropTele()
      releaseToken()
      unreg()
      g.scene.remove(root)
      body.geometry.dispose()
    },
  }
  register()
  return brain
}
