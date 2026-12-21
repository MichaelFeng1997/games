// 墨滴：成。画师搁笔时笔尖坠下的墨，活了。齐膝高的一滴焦墨，三五成群。
//
// 一只的一生（时间都按 paced 的毫秒，在 fixedUpdate 里走）：
//   idle     发呆：呼吸、眨眼、四下看。主角进了 12 米、高低差 4 米内 → 一惊（往上一抽），alert。
//   alert    贴过去（流场绕开树、屋、石；直线走得通就走直线；往坡下滚得快，往坡上爬得慢）。
//            到了 4.5 米内要令牌：拿到就再贴到 2.1 米起手；拿不到就绕着主角转（起稿但不落笔），
//            转的方向撞了墙就反过来。拿着令牌 3 秒还没贴上去，交回令牌接着转。
//   windup   身子朝主角抻长 600 毫秒（单线预警，方向在起手那一刻定死），黑透即出手。
//   strike   甩出去：整个身子顺着那条线弹出去，最多 2.3 米，落在人脚边；combat.strike 判定。地上留一笔洇痕。
//   recover  摊成一片，700 毫秒才收拢回来（这是空当）。交回令牌，歇 0.6 秒再要。
//   stagger  挨了一下：溅墨、往后一退、身子一颤，起手被打断（预警撤掉、令牌交回）。
//   broken   墨被划光：墨流出来成一摊（踩上去变慢、掉形），身子只剩炭稿轮廓，眼的位置亮一点。2.5 秒内落一笔 → 点化。
//   resolved 点化：炭稿收成一笔笔苔点、米点，永久留在那里（scenery 'moss'），墨摊缩进去；
//            没点化：炭稿淡进纸里，这一场不再起来（歇过以后 reset 长回来）。
// 另外：
//   · 主角在崖上攀爬（高出 1–14 米、水平 9 米内）：墨滴跑到崖脚，身子朝上抻 600 毫秒（单线），往他手边的岩壁甩一团墨。
//     墨在崖上留 26 秒，手按在里面攀爬耗气 ×2（ink.ts）。不伤形。
//   · 收稿：主角离开生成处 40 米，或在上方 8 米以上待满 6 秒 → 淡出、回到生成处、满墨、淡回来（common.Leash）。
//     主角跑出 22 米只是不追了，慢慢回家。
//   · g.enemies.ai 为 false：站着发呆（能挨打、能破、能点化）。
// 画：身子是 creature/flat.ts 的一群（全部墨滴一次绘制）；脚下洇开的一圈、洇痕、墨摊、岩壁上的墨是 ink.ts 的投影笔触。

import * as THREE from 'three'
import { PLAYER_DIM, type Combatant, type EnemyBrain, type EnemyFactory, type EnemyState, type Game, type HitInfo, type HitOutcome, type MoveDef, type TelegraphHandle } from '../../core/types'
import { FlatSwarm } from '../creature/flat'
import { absorbPuddle, addPuddle, addSpatter, addSplat, addTrail, allocHalo, freeHalo, setHalo } from '../ink'
import { addScenery } from '../scenery'
import { BREAK_MS, CombatantSlot, InkMeter, Leash, TokenGate, angleDiff, fightingElsewhere, flatDist, frameHooks, hashSeed, isDianhua, orbit, rng, seesPlayer, yawTo } from '../common'
import type { Mover } from '../mover'

/** 墨滴的数（齐膝高，3–5 只一群） */
export const MODI = {
  radius: 0.34,
  height: 0.62,
  ink: 20,
  /** 爬的速度（米/秒）；往坡下最多 ×1.9，往坡上最少 ×0.6 */
  speed: 2.4,
  alert: 12,
  giveUp: 22,
  /** 起手距离、绕圈半径、要令牌的距离 */
  strikeAt: 2.1,
  ring: 3.3,
  tokenAt: 4.5,
  /** 甩出去最远（米） */
  lungeMax: 2.3,
  /** 往岩壁甩墨：主角高出多少、水平多远以内；冷却 */
  wallDy0: 1.0,
  wallDy1: 14,
  wallReach: 9,
  wallCooldown: 3500,
  move: 'modi.fling',
}

/** 全部墨滴共用一群（一次绘制）；每个 Game 一份 */
let swarm: FlatSwarm | null = null
let swarmGame: Game | null = null
function getSwarm(g: Game): FlatSwarm {
  if (!swarm || swarmGame !== g) {
    swarm = new FlatSwarm(g, 96, 'enemy-modi')
    swarmGame = g
    frameHooks.add(() => swarm?.upload())
  }
  return swarm
}
/** 活着的墨滴：一只惊了叫醒身边的（id → 叫它） */
const flock = new Map<string, (from: THREE.Vector3) => void>()
/** 往岩壁甩墨：全场同时只许一只（隔 1.2 秒） */
let lastWallFling = -1e9

type Phase = 'none' | 'approach' | 'orbit' | 'home' | 'wall'

interface Gob {
  from: THREE.Vector3
  to: THREE.Vector3
  n: THREE.Vector3
  t: number
  T: number
  slot: number
}

const DOWN = new THREE.Vector3(0, -1, 0)

const create: EnemyFactory = (ctx) => {
  const { g, id } = ctx
  const mover = ctx.mover as Mover
  if (typeof mover.configure === 'function') mover.configure({ radius: MODI.radius, height: MODI.height, stepUp: 0.42 })
  // 两条随机流：R 管玩法（绕圈方向、墨摊和崖上墨的大小），RV 只管摆形（眨眼、四下看）。
  // lateUpdate 受 LOD 和帧率影响（远处隔帧、冻住），摆形若和玩法共用一条流，墨摊的大小就跟着镜头远近、帧率变了。
  const R = rng(hashSeed(id))
  const RV = rng(hashSeed(id) ^ 0x5bd1e995)
  const seed = R()
  const sw = getSwarm(g)
  const slot = sw.alloc()
  const halo = allocHalo()

  let state: EnemyState = 'idle'
  /** 进这个状态以后过了多少毫秒；clock 是一直走的 */
  let t = 0
  let clock = 0
  let phase: Phase = 'none'
  let tele: TelegraphHandle | null = null
  let withdraw = 0 // >0：收稿中（毫秒，0..900）
  let resolvedHow: 'dianhua' | 'fade' | null = null
  let resolvedT = 0
  let puddle = 0
  let orbitDir = R() < 0.5 ? 1 : -1
  let orbitFlipAt = -1e9
  let tokenT = 0
  let tokenRest = 0
  let wallCd = 0
  let wallMode = false
  let gob: Gob | null = null
  let gobSlot = -1
  const lunge = new THREE.Vector3()
  let lungeLen = 0
  let trailAcc = 0
  const trailFrom = new THREE.Vector3().copy(mover.pos)
  const splatAt = new THREE.Vector3()
  const splatN = new THREE.Vector3()
  const tmp = new THREE.Vector3()
  const lockPoint = new THREE.Vector3()

  let poked = false
  flock.set(id, (from) => {
    if (state === 'idle' && withdraw === 0 && flatDist(from, mover.pos) <= 7) poked = true
  })
  const meter = new InkMeter(MODI.ink)
  const leash = new Leash(g, ctx.home)
  const token = new TokenGate(g, id)

  // —— 摆形用的（lateUpdate 里平滑） ——
  const vis = {
    yaw: ctx.yaw,
    stretch: 0,
    squash: 0,
    lean: 0,
    charcoal: 0,
    fade: 0,
    blink: 0,
    look: 0,
    phase: seed * 10,
    hop: 0,
    blinkT: 1500 + RV() * 3000,
    lookT: 0,
    lookAim: 0,
    jolt: 0,
  }

  const me: Combatant = {
    id,
    faction: 'blight',
    kind: 'modi',
    cls: 'cheng',
    pos: mover.pos,
    radius: MODI.radius,
    height: MODI.height,
    get ink() {
      return meter.ink
    },
    set ink(v: number) {
      meter.ink = v
    },
    inkMax: MODI.ink,
    lockable: true,
    lockPoint,
    vulnerable: () => state !== 'resolved' && withdraw === 0,
    onHit: (h) => onHit(h),
  }
  const slotC = new CombatantSlot(g, me)

  const move = (): MoveDef | undefined => g.combat?.moves[MODI.move]
  const enter = (s: EnemyState) => {
    state = s
    t = 0
  }
  const dropTele = () => {
    tele?.cancel()
    tele = null
  }
  const calm = () => {
    dropTele()
    token.release()
    wallMode = false
  }

  const player = () => g.player?.state

  /** 坡：沿 (dx, dz) 每走一米升多少（负 = 下坡） */
  const rise = (dx: number, dz: number): number => {
    const n = mover.groundN
    const l = Math.hypot(dx, dz) || 1
    return -(n.x * dx + n.z * dz) / l / Math.max(0.3, n.y)
  }
  const slopeSpeed = (dx: number, dz: number): number => {
    const r = rise(dx, dz)
    return r < 0 ? 1 + 1.5 * Math.min(0.6, -r) : 1 - 0.65 * Math.min(0.6, r)
  }

  const doBreak = () => {
    calm()
    enter('broken')
    vis.jolt = 1
    puddle = addPuddle(mover.pos, mover.groundN, 0.78 + 0.14 * R())
    g.events.emit('enemy:break', { id, kind: 'modi', pos: mover.pos.clone() })
  }

  const onHit = (h: HitInfo): HitOutcome => {
    if (state === 'resolved' || withdraw > 0) return 'immune'
    if (state === 'broken') {
      if (isDianhua(h)) {
        brain.resolve('dianhua')
        return 'hit'
      }
      return 'immune'
    }
    meter.hit(h.amount)
    // 溅墨、往后一退
    tmp.copy(h.dir).setY(0)
    if (tmp.lengthSq() < 1e-6) tmp.set(mover.pos.x - h.pos.x, 0, mover.pos.z - h.pos.z)
    if (tmp.lengthSq() < 1e-6) tmp.set(0, 0, 1)
    tmp.normalize()
    addSpatter(mover.pos, mover.groundN, tmp, 0.75)
    vis.jolt = 1
    if (meter.broken) {
      doBreak()
      return 'hit'
    }
    mover.impulse(tmp.multiplyScalar(h.heavy ? 4.2 : 2.6))
    if (state === 'windup' || state === 'strike') {
      calm()
      tokenRest = 400
    }
    if (state !== 'recover') enter('stagger')
    return 'hit'
  }

  // 被接住——甩到伞面上弹回来：不再顺着线扑到人脚边，往后一弹、一颤（不掉墨：接不是伤害）。
  // 原来接准以后它照样弹出去、滑到人脚下贴着，看着像没接住
  const offParry = g.events.on('combat:parry', (e) => {
    if (e.target !== id || state !== 'strike') return
    tmp.set(mover.pos.x - (player()?.position.x ?? mover.pos.x), 0, mover.pos.z - (player()?.position.z ?? mover.pos.z))
    if (tmp.lengthSq() < 1e-6) tmp.set(-lunge.x, 0, -lunge.z)
    tmp.normalize()
    mover.impulse(tmp.multiplyScalar(3.2))
    vis.jolt = 1
    calm()
    tokenRest = 400
    enter('stagger')
  })

  /** 起手：方向在这一刻定死，起一道单线预警 */
  const startWindup = (m: MoveDef, target: THREE.Vector3) => {
    const p = mover.pos
    lunge.set(target.x - p.x, 0, target.z - p.z)
    const d = lunge.length()
    if (d < 1e-3) lunge.set(-Math.sin(mover.yaw), 0, -Math.cos(mover.yaw))
    else lunge.multiplyScalar(1 / d)
    // 落在人脚边，身子贴着人的身子外沿（原来 d − 0.55，比两个半径之和 0.66 还近：
    // 人没让开就落进人身子里 11 厘米，被夹着推不出去时 combat-fuzz 量到 3–4 厘米）
    lungeLen = Math.max(0.6, Math.min(MODI.lungeMax, d - (MODI.radius + PLAYER_DIM.radius + 0.04)))
    mover.yaw = Math.atan2(-lunge.x, -lunge.z)
    const a = p.clone().setY(p.y + 0.05)
    const reach = m.arc ? m.arc.radius : m.reach
    tele = g.combat!.telegraph({ owner: id, kind: m.telegraph ?? 'line', ms: m.windupMs, path: [a, a.clone().addScaledVector(lunge, reach)] })
    wallMode = false
    enter('windup')
  }

  /** 往岩壁甩墨的起手：瞄准主角手边的崖面 */
  const startWallWindup = (m: MoveDef) => {
    const s = player()!
    const n = s.climbNormal
    splatN.copy(n)
    if (splatN.lengthSq() > 0.5) splatN.normalize()
    else splatN.set(mover.pos.x - s.position.x, 0, mover.pos.z - s.position.z).normalize()
    splatAt.copy(s.position).addScaledVector(splatN, -0.3)
    splatAt.y += 1.2
    const a = mover.pos.clone().setY(mover.pos.y + 0.4)
    mover.yaw = yawTo(mover.pos, splatAt)
    tele = g.combat!.telegraph({ owner: id, kind: m.telegraph ?? 'line', ms: m.windupMs, path: [a, splatAt.clone()] })
    wallMode = true
    lastWallFling = g.pace.pacedNow
    enter('windup')
  }

  const launchGob = () => {
    if (gobSlot < 0) gobSlot = sw.alloc()
    const from = mover.pos.clone().setY(mover.pos.y + MODI.height * 0.8)
    const d = from.distanceTo(splatAt)
    gob = { from, to: splatAt.clone(), n: splatN.clone(), t: 0, T: Math.max(180, (d / 15) * 1000), slot: gobSlot }
  }

  const tickGob = (ms: number) => {
    if (!gob) return
    gob.t += ms
    if (gob.t >= gob.T) {
      addSplat(gob.to, gob.n, 0.95 + 0.15 * R())
      gob = null
    }
  }

  const climbing = (): boolean => {
    const s = player()
    if (!s || s.move !== 'climb') return false
    const dy = s.position.y - mover.pos.y
    return dy >= MODI.wallDy0 && dy <= MODI.wallDy1 && flatDist(s.position, mover.pos) <= MODI.wallReach
  }

  const trail = (dist: number) => {
    trailAcc += dist
    if (trailAcc < 0.55) return
    trailAcc = 0
    tmp.subVectors(mover.pos, trailFrom).setY(0)
    const L = tmp.length()
    if (L > 0.05 && L < 2) {
      tmp.multiplyScalar(1 / L)
      const mid = trailFrom.clone().lerp(mover.pos, 0.5)
      // 半长 0.8 L：前后两块首尾相叠（两头渐隐），连成一条线
      addTrail(mid, mover.groundN, tmp, Math.max(0.22, L * 0.8))
    }
    trailFrom.copy(mover.pos)
  }

  const brain: EnemyBrain = {
    combatant: me,
    get state() {
      return state
    },
    update() {
      if (state !== 'resolved') slotC.ensure()
    },
    fixedUpdate(dt) {
      const ms = dt * 1000
      t += ms
      clock += ms
      tickGob(ms)
      if (state === 'resolved') {
        resolvedT += ms
        return
      }
      // —— 收稿：淡出、回家、淡回来 ——
      if (withdraw > 0) {
        withdraw += ms
        if (withdraw >= 450 && withdraw - ms < 450) {
          mover.pos.copy(ctx.home)
          mover.yaw = ctx.yaw
          trailFrom.copy(ctx.home)
          meter.reset()
          enter('idle')
        }
        if (withdraw >= 900) withdraw = 0
        return
      }
      if (state === 'broken') {
        if (t >= BREAK_MS) brain.resolve('fade')
        return
      }
      meter.tick(ms)
      if (tokenRest > 0) tokenRest -= ms
      if (wallCd > 0) wallCd -= ms
      const ai = g.enemies?.ai !== false && !!g.combat
      const s = player()
      if (!ai || !s) {
        if (state !== 'idle' && state !== 'stagger') {
          calm()
          enter('idle')
        }
        if (state === 'stagger' && t >= 260) enter('idle')
        return
      }
      const p = s.position
      const d = flatDist(mover.pos, p)
      // 收稿
      if (state !== 'idle' || flatDist(mover.pos, ctx.home) > 1.5) {
        if (leash.tick(ms)) {
          calm()
          withdraw = 1
          return
        }
      }
      const m = move()
      switch (state) {
        case 'idle': {
          if (phase === 'home') {
            const dh = flatDist(mover.pos, ctx.home)
            if (dh > 0.6) {
              tmp.subVectors(ctx.home, mover.pos)
              mover.moveToward(ctx.home, MODI.speed * 0.6 * slopeSpeed(tmp.x, tmp.z), dt)
              trail(MODI.speed * 0.6 * dt)
            } else phase = 'none'
          }
          const woke = (!fightingElsewhere(g, ctx.encounter) && (seesPlayer(g, mover.pos, MODI.alert) || climbing())) || poked
          poked = false
          // 人在生成处上方 8 米以上：不惊。收稿（上方待满 6 秒）以后人还在上面，惊起来只会 6 秒后再收一次稿，
          // 一直淡出、回家、淡回来地循环（量到过每 7 秒一次）
          if (woke && !leash.isAbove()) {
            enter('alert')
            phase = 'approach'
            vis.jolt = 0.8
            // 三五成群：一只惊了，身边 7 米内发呆的也跟着惊
            for (const [oid, poke] of flock) if (oid !== id) poke(mover.pos)
          }
          break
        }
        case 'alert': {
          if (d > MODI.giveUp && !climbing()) {
            calm()
            enter('idle')
            phase = 'home'
            break
          }
          // 人在崖上：去崖脚往岩壁上甩墨
          if (climbing() && m) {
            token.release()
            const ready = wallCd <= 0 && g.pace.pacedNow - lastWallFling > 1200
            if ((d <= 2.4 || (mover.blocked && d < 4.5)) && ready) {
              startWallWindup(m)
              break
            }
            if (d > 1.6) {
              tmp.subVectors(p, mover.pos)
              const sp = MODI.speed * slopeSpeed(tmp.x, tmp.z)
              mover.seek(p, sp, dt)
              trail(sp * dt)
            }
            break
          }
          if (!token.held && d < MODI.tokenAt && tokenRest <= 0 && m) {
            if (token.want()) tokenT = 0
          }
          tmp.subVectors(p, mover.pos)
          const sp = MODI.speed * slopeSpeed(tmp.x, tmp.z)
          if (token.held && m) {
            tokenT += ms
            if (tokenT > 3000) {
              token.release()
              tokenRest = 800
            } else if (d <= MODI.strikeAt) {
              startWindup(m, p)
              break
            } else {
              mover.seek(p, sp, dt)
              trail(sp * dt)
              break
            }
          }
          if (d < MODI.tokenAt + 0.6) {
            phase = 'orbit'
            orbit(mover, p, MODI.ring, orbitDir, sp * 0.75, dt)
            // 绕圈撞了墙就反过来转（隔 0.6 秒才许再反，免得贴着墙原地打摆）
            if (mover.blocked && clock - orbitFlipAt > 600) {
              orbitDir = -orbitDir
              orbitFlipAt = clock
            }
            trail(sp * 0.75 * dt)
          } else {
            phase = 'approach'
            mover.seek(p, sp, dt)
            trail(sp * dt)
          }
          break
        }
        case 'windup': {
          if (!m || !tele) {
            calm()
            enter('alert')
            break
          }
          if (tele.progress >= 1) {
            tele = null
            if (wallMode) {
              launchGob()
              wallCd = MODI.wallCooldown
              enter('recover')
            } else {
              g.combat!.strike(me, m, mover.yaw)
              trailFrom.copy(mover.pos)
              enter('strike')
            }
          }
          break
        }
        case 'strike': {
          const dur = m ? m.activeMs : 120
          // 顺着定死的方向弹出去（前快后慢）
          const k0 = Math.min(1, (t - ms) / dur)
          const k1 = Math.min(1, t / dur)
          const e = (x: number) => 1 - (1 - x) * (1 - x)
          const step = (e(k1) - e(k0)) * lungeLen
          if (step > 0 && dt > 0) mover.moveDir(lunge.x, lunge.z, step / dt, dt)
          if (t >= dur) {
            tmp.subVectors(mover.pos, trailFrom).setY(0)
            const L = tmp.length()
            if (L > 0.2) addTrail(trailFrom.clone().lerp(mover.pos, 0.5), mover.groundN, tmp.multiplyScalar(1 / L), L * 0.65 + 0.25, 4500)
            trailFrom.copy(mover.pos)
            enter('recover')
          }
          break
        }
        case 'recover':
          if (t >= (m ? m.recoverMs : 700)) {
            token.release()
            tokenRest = 600
            wallMode = false
            enter('alert')
          }
          break
        case 'stagger':
          if (t >= 260) enter('alert')
          break
      }
    },
    lateUpdate(dt) {
      const ms = dt * 1000
      const p = mover.pos
      lockPoint.copy(p).y += MODI.height * 0.6
      const s = player()
      // —— 摆形 ——
      vis.phase += dt
      const k = (rate: number) => 1 - Math.exp(-rate * dt)
      let stretch = 0
      let squash = 0
      let lean = 0
      let charcoal = 0
      let fade = 0
      // 走动：一拱一拱
      const sp = Math.hypot(mover.vel.x, mover.vel.z)
      vis.hop += sp * dt * 2.2
      if (state === 'windup' && tele) {
        const pr = Math.min(1, tele.progress)
        // 先缩一下，再朝前抻
        stretch = wallMode ? 0 : smooth((pr - 0.12) / 0.88)
        squash = wallMode ? -0.55 * smooth(pr) : -0.25 * Math.sin(Math.min(1, pr * 3) * Math.PI) * (1 - pr)
        lean = wallMode ? -0.3 * pr : 0.15 * pr
      } else if (state === 'strike') {
        stretch = 1 - Math.min(1, t / 120) * 0.6
        lean = 0.7
        squash = -0.1
      } else if (state === 'recover') {
        const u = Math.min(1, t / 700)
        squash = wallMode ? 0.3 * (1 - u) : 0.85 * (1 - smooth(u)) + 0.08 * Math.sin(u * 18) * (1 - u)
        stretch = wallMode ? 0 : 0.35 * (1 - Math.min(1, t / 160))
      } else if (state === 'broken') {
        squash = 0.45
        charcoal = smooth(t / 350)
      } else if (state === 'resolved') {
        charcoal = 1
        squash = 0.45
        fade = resolvedHow === 'dianhua' ? smooth(resolvedT / 500) : smooth(resolvedT / 800)
      } else {
        squash = sp > 0.3 ? 0.1 * Math.sin(vis.hop * Math.PI * 2) : 0
        // 往坡下滚：头往前栽、身子抻一点
        const r = sp > 0.3 ? rise(mover.vel.x, mover.vel.z) : 0
        lean = Math.min(0.7, sp / MODI.speed) * 0.35 + (r < 0 ? Math.min(0.5, -r) : 0)
        stretch = r < -0.15 ? Math.min(0.35, -r * 0.5) : 0
      }
      if (withdraw > 0) fade = withdraw < 450 ? smooth(withdraw / 450) : 1 - smooth((withdraw - 450) / 450)
      // 一惊、挨打：往上一抽再落回
      if (vis.jolt > 0) {
        squash += -0.5 * Math.sin(vis.jolt * Math.PI) * vis.jolt
        vis.jolt = Math.max(0, vis.jolt - dt * 4)
      }
      vis.stretch += (stretch - vis.stretch) * k(state === 'strike' ? 40 : 14)
      vis.squash += (squash - vis.squash) * k(18)
      vis.lean += (lean - vis.lean) * k(8)
      vis.charcoal += (charcoal - vis.charcoal) * k(14)
      vis.fade = fade
      // 朝向：平滑地转（起手、出手时已经对准了）
      vis.yaw += angleDiff(mover.yaw, vis.yaw) * k(state === 'windup' || state === 'strike' ? 30 : 9)
      // 眨眼、看
      vis.blinkT -= ms
      if (vis.blinkT <= 0) {
        vis.blink = 1
        vis.blinkT = 1800 + RV() * 3600
      }
      vis.blink = Math.max(0, vis.blink - dt * 7)
      if (s && state !== 'idle') vis.lookAim = Math.max(-1, Math.min(1, angleDiff(yawTo(p, s.position), vis.yaw)))
      else {
        vis.lookT -= ms
        if (vis.lookT <= 0) {
          vis.lookAim = (RV() - 0.5) * 1.6
          vis.lookT = 900 + RV() * 2200
        }
      }
      vis.look += (vis.lookAim - vis.look) * k(6)
      const blink = state === 'broken' || state === 'resolved' ? 0 : Math.min(1, vis.blink * 1.5)
      sw.set(slot, {
        pos: p,
        yaw: vis.yaw,
        radius: MODI.radius,
        height: MODI.height,
        stretch: vis.stretch,
        squash: vis.squash,
        lean: vis.lean,
        ink: meter.frac,
        charcoal: vis.charcoal,
        fade: vis.fade,
        blink,
        look: vis.look,
        phase: vis.phase,
        seed,
      })
      setHalo(halo, p, MODI.radius * 1.6 * (1 + 0.5 * Math.max(0, vis.squash)), mover.groundN, (1 - vis.fade) * (1 - 0.6 * vis.charcoal), seed)
      // 飞向岩壁的那团墨
      if (gob && gobSlot >= 0) {
        const u = Math.min(1, gob.t / gob.T)
        tmp.lerpVectors(gob.from, gob.to, u)
        tmp.y += Math.sin(u * Math.PI) * 0.35 * gob.from.distanceTo(gob.to) * 0.25
        const dir = gob.to.clone().sub(gob.from)
        sw.set(gobSlot, {
          pos: tmp.clone().addScaledVector(DOWN, 0.1),
          yaw: Math.atan2(-dir.x, -dir.z),
          radius: 0.13,
          height: 0.2,
          stretch: 0.9,
          squash: 0,
          lean: 0,
          ink: 1,
          charcoal: 0,
          fade: 0,
          blink: 1,
          look: 0,
          phase: vis.phase,
          seed: seed + 0.5,
        })
      } else if (gobSlot >= 0) {
        sw.free(gobSlot)
        gobSlot = -1
      }
    },
    reset() {
      // 点化过的永不再生（遭遇系统也不会叫它回来）
      if (resolvedHow === 'dianhua') return
      calm()
      withdraw = 0
      mover.pos.copy(ctx.home)
      mover.yaw = ctx.yaw
      trailFrom.copy(ctx.home)
      meter.reset()
      leash.reset()
      resolvedHow = null
      resolvedT = 0
      phase = 'none'
      enter('idle')
      slotC.ensure()
    },
    resolve(how) {
      if (state === 'resolved') return
      calm()
      if (how === 'dianhua') {
        addScenery(g, 'moss', mover.pos, vis.yaw, hashSeed(id) % 100000, id, { animate: true })
        if (puddle) absorbPuddle(puddle, 900)
      }
      resolvedHow = how
      resolvedT = 0
      enter('resolved')
      slotC.drop()
      g.events.emit('enemy:resolve', { id, kind: 'modi', cls: 'cheng', how, pos: mover.pos.clone() })
    },
    dispose() {
      offParry()
      flock.delete(id)
      calm()
      slotC.drop()
      sw.free(slot)
      if (gobSlot >= 0) sw.free(gobSlot)
      freeHalo(halo)
    },
  }
  slotC.ensure()
  // 测试、调试读的（不在 EnemyBrain 接口里）：此刻的样子与几个内部状态
  Object.defineProperty(brain, 'pose', {
    get: () => ({ stretch: vis.stretch, squash: vis.squash, charcoal: vis.charcoal, fade: vis.fade, wall: wallMode, withdraw, gob: !!gob, home: [ctx.home.x, ctx.home.y, ctx.home.z] }),
  })
  return brain
}

function smooth(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

export default create
