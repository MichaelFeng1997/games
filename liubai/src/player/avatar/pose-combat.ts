// 招式叠加层 'action'：按 state.action / actionT 播 PoseClip（clip.ts），把笔和伞交到手里。
//
// 由 anim.ts 的 Animator 在构造时登记（排在所有叠加的最前面：坐下、上船、提笔都盖得住它）。
// 每帧：
//   1. 武器（weapon.ts）先决定笔在不在手里、要不要演拔笔 / 收笔的小片段；
//   2. 挑这一帧要播的 clip：有招播招（clip 名 = 招的 id），没招播拔 / 收笔；
//   3. 在基本姿势上摆 clip（只写 clip 里有的通道；胯动了就把脚按原处重新 IK，脚不跟着滑）；
//   4. 换招时从上一招最后的样子交叉淡入（不跳）；没招了按 clip 的 blendOut 淡回基本姿势。
//
// 脚：clip 里 plantR / plantL 为 1 的脚锁在世界里（身子被招式往前送，脚也不滑）；离 clip 要的位置超过 0.5 米就自己迈一步。
// 一上来（从没有招到有招）锁在脚此刻所在的地方。在空中时（坠以外）两条腿照基本姿势走。
// 时间：actionT 是按 pace 走的毫秒（顿的时候停）；clip 按运行时招式表的三段时长伸缩（PoseClip.clipTime）。
// 动画从不反过来影响判定（判定读 MoveDef.arc）。
//
// 调试（core/debug-ext 挂在 lb 上）：
//   lb.animAct(id, { t?, ms?, hold?, snap?, guard? })   自己写 state.action / actionT 演一招（不经招式层，测试用）
//   lb.animAct(null)                                    停
//   lb.anim()                                       叠加层此刻的状态

import * as THREE from 'three'
import { debugExt } from '../../core/debug-ext'
import type { Game, PlayerState } from '../../core/types'
import type { OverlayCtx, OverlayFn } from './anim'
import { clips, type Channel, type PoseClip } from './clip'
import { DIM, J } from './consts'
import { ARM, FOOT, FORE, HAND, SHIN, THIGH, tilt, type Side } from './rig'
import { blendPoses, Pose } from './skeleton'
import { UMB, type UmbrellaHold } from './umbrella'
import { BRUSH_TIP_LOCAL, Weapon } from './weapon'

/** 叠加层自己的状态（lb.anim 返回它） */
export interface ActionLayerInfo {
  action: string | null
  actionT: number
  clip: string | null
  clipT: number
  weight: number
  blend: number
  drawn: number
  gesture: string | null
  umbrella: number
  locked: [boolean, boolean]
}

/** lb.animAct 的选项 */
export interface ActOpts {
  /** 从第几毫秒开始（默认 0） */
  t?: number
  /** 演多久就停（毫秒；默认按招的全长，再多留 40） */
  ms?: number
  /** 停在 t 不走（拍联系表） */
  hold?: boolean
  /** 不淡入，一下子摆到位（拍联系表） */
  snap?: boolean
  /** 演的时候 state.guarding = true，持续 guard 毫秒（挡） */
  guard?: number
}

const CHANNEL_SCRATCH: Record<string, number[]> = {}
const ch = (name: Channel): number[] => (CHANNEL_SCRATCH[name] ??= [0, 0, 0, 0, 0, 0])

const _v = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _t = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()

const _bodyInv = new THREE.Matrix4()

interface Foot {
  /** 锁在世界里 */
  locked: boolean
  /** 锁住时在世界里的位置（鞋底那一点） */
  w: THREE.Vector3
  /** 这只脚此刻在模型空间里的位置（鞋底那一点）：锁着时由 w 换算，迈步时由弹簧推 */
  m: THREE.Vector3
  /** 有效（第一次用之前要按基本姿势初始化） */
  ok: boolean
  /** 刚从没有招进来：离 clip 的站位稍远就先挪一步站好 */
  fresh: boolean
  /** 迈步时脚在模型空间里的速度（临界阻尼的弹簧：起步、落地都不突变） */
  v: THREE.Vector3
  /** 抬脚的高度（平滑过的） */
  lift: number
}
const newFoot = (): Foot => ({ locked: false, w: new THREE.Vector3(), m: new THREE.Vector3(), ok: false, fresh: false, v: new THREE.Vector3(), lift: 0 })

/**
 * 自动迈步的门槛：锁住的脚离 clip 要的位置超过这么远就抬脚。
 * 招式带着人走（前冲 0.35–0.9 米、受击被推开、出招时转向目标），踩实的脚被拉开这么远就跟一步；一次只迈一只脚
 */
const STRETCH = 0.24
/** 刚起手、收招末尾（和淡出时）的门槛：站位差这么多就挪一步站好，免得淡回基本姿势时脚在地上滑过去 */
const SETTLE = 0.1
/** 抬脚时最多带上多快的“原地不动”速度（模型空间，米/秒） */
const LIFT_V = 3.5
/** 锁着的脚离胯超过这么远（腿长的 93%）就先迈：上一帧的胯量的，身子一帧最多再走 8 厘米 */
const REACH = (DIM.thigh + DIM.shin) * 0.93
/** 收招的最后这么多毫秒（clip 时间）按 SETTLE 站好 */
const SETTLE_TAIL = 160
/** 换招时上一招的手的余势消得多快（1/秒） */
const FROM_DECAY = 16
/** 判定帧以外掌心最快走多快（米/秒） */
const HAND_RATE = 10.5
/** 肘绕肩—掌轴最快转多快（弧度/秒） */
const ELBOW_RATE = 22
/** 抬起的脚追向目标的弹簧（临界阻尼，角频率 1/秒） */
const STEP_RATE = 30
/** 接、挡被打中时：clip 至少摆到伞完全撑开的那一刻（毫秒，clip 时间），免得顿住的那一帧伞还在半路上 */
const OPEN_AT: Record<string, number> = { parry: 75, guard: 60 }
/** 接、挡被打中时整个人被顶回去的余势消得多快（毫秒，按 pace 走：顿的时候停在最深处） */
const RECOIL_MS = 90
/** 蓄满（重笔蓄力到 chargeMaxMs、墨够）时换成的那一份：从竖劈的架子拧成横扫的架子，玩家看得出下一笔是横 */
const CHARGE_FULL = 'heavy.charge.full'
/**
 * 蓄满前多久开始换成横的架子（毫秒）。招式层蓄到 heavy.heng 的前摇（900）、墨够就当场出横，而且横的 actionT 0 就是判定：
 * 出横的那一刻人要已经拧到横的起手，所以提前这么多开始拧（heavy.charge.full 的淡入 170 + 余量）
 */
const FULL_LEAD = 220
/** 蓄力换成重笔时的交叉淡入（毫秒）：两边的架子本来就对得上，只抹掉一点点差 */
const CHARGE_BLEND = 40
/** 从蓄力换过来的重笔：蓄力那一段就是前摇，actionT 0 就是判定 */
const CHARGED: ReadonlySet<string> = new Set(['heavy.shu', 'heavy.heng'])

export interface AnimProbe {
  hand: [number, number, number]
  tip: [number, number, number]
  tipM: [number, number, number]
  brush: [number, number, number]
  feet: [number, number, number][]
  /** 鞋底着地的两点（世界）：[左脚跟, 左前掌, 右脚跟, 右前掌]，量脚滑用 */
  soles: [number, number, number][]
  drawn: boolean
  amount: number
  handVisible: boolean
  waistVisible: boolean | null
  idle: number
}

interface ArmState {
  set: boolean
  /** 掌心 */
  p: THREE.Vector3
  /** 肘 */
  e: THREE.Vector3
  /** 肘往哪边 */
  pole: THREE.Vector3
  /** 手的朝向 */
  q: THREE.Quaternion
}
const newArm = (): ArmState => ({ set: false, p: new THREE.Vector3(), e: new THREE.Vector3(), pole: new THREE.Vector3(1, 0, 0), q: new THREE.Quaternion() })
function copyArm(o: ArmState, a: ArmState): void {
  o.set = a.set
  o.p.copy(a.p)
  o.e.copy(a.e)
  o.pole.copy(a.pole)
  o.q.copy(a.q)
}
const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()
const _ax = new THREE.Vector3()
const _e = new THREE.Vector3()
const _vel = [new THREE.Vector3(), new THREE.Vector3()]
const smooth01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const _pa = new THREE.Vector3()
const _pb = new THREE.Vector3()
/**
 * IK 眼里的“掌心”：小臂的延长线上（armIK 把掌长接在小臂上解）。手腕转过（笔对准方向）以后真正的掌心不在这条线上，
 * 拿它当 IK 目标会把手臂拉偏，所以混合时一律用这一点
 */
function ikPalm(sk: OverlayCtx['skel'], side: Side, out: THREE.Vector3): THREE.Vector3 {
  _pa.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld)
  out.setFromMatrixPosition(sk.joints[HAND(side)].matrixWorld)
  return out.sub(_pa).multiplyScalar((DIM.foreArm + DIM.palm) / DIM.foreArm).add(_pa)
}

/**
 * 软 IK：目标快够不着时把它往肩膀那边收一点。两节的 IK 在手臂快伸直时，目标挪一毫米肘就跳一大截，
 * 收一收，手臂伸直的那一下就是平滑地伸过去的
 */
function softReach(sk: OverlayCtx['skel'], side: Side, target: THREE.Vector3): void {
  const L = DIM.upperArm + DIM.foreArm + DIM.palm
  const soft = 0.9 * L
  sk.joints[ARM(side)].updateWorldMatrix(true, false)
  _pb.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld)
  _pa.subVectors(target, _pb)
  const d = _pa.length()
  if (!(d > soft)) return
  const span = L - soft
  const d2 = soft + span * (1 - Math.exp(-(d - soft) / span))
  target.copy(_pb).addScaledVector(_pa, d2 / d)
}

/** v 去掉沿 axis 的分量、归一（太短就随便给一个垂直的） */
function perpTo(out: THREE.Vector3, v: THREE.Vector3, axis: THREE.Vector3): THREE.Vector3 {
  out.copy(v).addScaledVector(axis, -v.dot(axis))
  if (out.lengthSq() < 1e-8) out.set(0, 0, -1).addScaledVector(axis, axis.z)
  if (out.lengthSq() < 1e-8) out.set(1, 0, 0)
  return out.normalize()
}

/** 主角那一层（posekit、测试用；只有一个主角） */
export let actionLayer: ActionLayer | null = null

export class ActionLayer {
  readonly weapon: Weapon
  readonly fn: OverlayFn
  /** 叠加层的权重（线性的 0..1，输出时再过一次 smoothstep） */
  private weight = 0
  private cur: PoseClip | null = null
  private curKey: string | null = null
  private clipT = 0
  /** 换招的交叉淡入 */
  private from = new Pose()
  private fromUmb = { hold: 0, open: 0, at: UMB.grip as number, dir: new THREE.Vector3(0, 1, 0) }
  private blend = 1
  private blendMs = 60
  private last = new Pose()
  private hasLast = false
  private base = new Pose()
  private tmpA = new Pose()
  private tmpB = new Pose()
  private feet: [Foot, Foot] = [newFoot(), newFoot()]
  /** 这一帧两只脚该踩在哪（模型空间，planFeet 算好，applyClip 用）；null = 这只脚不归 clip 管 */
  private footOut: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null]
  private footBuf = [new THREE.Vector3(), new THREE.Vector3()]
  /** 上一帧两边胯关节（大腿根）在模型空间里的位置：锁着的脚快够不着了就先迈，不让腿被拉直、脚被拖着走 */
  private hipM = [new THREE.Vector3(), new THREE.Vector3()]
  private hipOk = false
  /**
   * 没有招的那一帧两只脚的鞋底在哪（模型空间）：起招时从这里锁，不从这一帧的基本姿势锁（见 pinLegs）。
   * 记模型空间：起招那一帧人可能已经被冲出去好几十厘米，脚跟着身子，不留在原地
   */
  private idleFootM = [new THREE.Vector3(), new THREE.Vector3()]
  private idleFootOk = false
  /** applyClip 摆腿时用的膝盖朝向、脚的俯仰与偏转（pinLegs 照着再摆一次） */
  private legPose = [
    { set: false, pole: new THREE.Vector3(), pitch: 0, yaw: 0 },
    { set: false, pole: new THREE.Vector3(), pitch: 0, yaw: 0 },
  ]
  /** 基本姿势里的踝（模型空间）与脚的朝向，胯被 clip 挪了以后按它重新 IK */
  private baseAnkle = [new THREE.Vector3(), new THREE.Vector3()]
  private baseFootQ = [new THREE.Quaternion(), new THREE.Quaternion()]
  /** 让：起手时的方向（模型空间里速度的方位角，左为正） */
  private dirAngle = 0
  /** 挡：松开时的 actionT（-1 = 还举着） */
  private holdRelease = -1
  /**
   * 手臂的混合按手的位置走，不按关节转角插值：转角插值时手会从身侧甩一个大弧（一帧走几十厘米），
   * 按掌心的位置走一条直线（往前鼓一点，不穿身子）再用 IK 解出来，才像是“把手抬过去”。
   * clipArm：这一帧 clip 要的（掌心、肘的朝向、手的朝向）；baseArm：基本姿势的；fromArm：换招时上一帧的
   */
  private clipArm: ArmState[] = [newArm(), newArm()]
  private baseArm: ArmState[] = [newArm(), newArm()]
  /**
   * 没有招的最后一帧的手（同 idleFootM 的道理）：从没有招淡入时手从这里混，不从这一帧的基本姿势混——
   * 起招那一帧人常常已经被冲出去了，基本姿势的手当场换成狂奔时的大摆臂
   */
  private idleArm: ArmState[] = [newArm(), newArm()]
  private fromIdle = false
  private fromArm: ArmState[] = [newArm(), newArm()]
  private lastArm: ArmState[] = [newArm(), newArm()]
  /** 上一帧掌心的速度；换招时上一招的手带着这股劲再滑一小段（不是一下子定住），速度就接得上 */
  private armVel = [new THREE.Vector3(), new THREE.Vector3()]
  private fromVel = [new THREE.Vector3(), new THREE.Vector3()]
  /** 肘绕哪边转（每次混合选一次）：[交叉淡入 右, 左, 淡入淡出 右, 左]；0 = 还没选 */
  private poleWay = [0, 0, 0, 0]
  /** 上一帧肘的朝向（limitElbows） */
  private elbowPrev: ArmState[] = [newArm(), newArm()]
  /** 坠：落地那一刻的 actionT（-1 = 还在空中 / 还没看见落地） */
  private landT = -1
  /** 这一招是从蓄力换过来的重笔（CHARGED）：按“actionT 0 = 判定”播 */
  private afterCharge = false
  /** 接、挡挡住了一下（combat:parry / combat:guard）：伞立刻撑满、人被顶回去一点（recoil 1 → 0） */
  private struck = false
  private recoil = 0
  /** 伞（给 umbrella.ts 的 hold） */
  private umb = { hold: 0, open: 0, at: UMB.grip as number, dir: new THREE.Vector3(0, 1, 0) }
  private umbOut: UmbrellaHold = { weight: 0, open: 0, at: UMB.grip, grip: new THREE.Vector3(), dir: new THREE.Vector3(0, 1, 0) }
  private umbrellaHooked = false
  private skel: OverlayCtx['skel'] | null = null
  /** 测试驱动（lb.animAct） */
  private drive: { on: boolean; hold: boolean; until: number; guardUntil: number } = { on: false, hold: false, until: 0, guardUntil: -1 }
  private snapNext = false
  /** posekit：按 clip 自己的时间摆一份 clip（不看 state.action，满权重） */
  preview: { id: string; t: number } | null = null

  private g: Game
  private s: PlayerState

  constructor(g: Game, s: PlayerState) {
    this.g = g
    this.s = s
    this.weapon = new Weapon(g, s)
    this.fn = (ctx) => this.frame(ctx)
    actionLayer = this
    // 挡住了：只用来摆样子（判定早就算完了）
    g.events.on('combat:parry', () => this.onStruck())
    g.events.on('combat:guard', (e) => {
      if (!e.broken) this.onStruck()
    })
    debugExt('animAct', (id: string | null, opts?: ActOpts) => this.act(id, opts))
    debugExt('anim', () => this.info())
    debugExt('animProbe', () => this.probe())
    debugExt('clips', () => clips.ids())
  }

  private onStruck(): void {
    const a = this.s.action
    if (a !== 'parry' && a !== 'guard') return
    this.struck = true
    this.recoil = 1
  }

  /** 测试用：笔尖、手、笔、脚此刻在哪（世界坐标；tipM 是模型空间） */
  probe(): AnimProbe {
    const p = this.g.player
    const s = this.s
    const m = new THREE.Matrix4()
    const v = new THREE.Vector3()
    const arr = (x: THREE.Vector3): [number, number, number] => [x.x, x.y, x.z]
    p.joint(J.HAND_R, m)
    const hand = arr(v.setFromMatrixPosition(m))
    const tipW = this.weapon.tipLocal(new THREE.Vector3()).applyMatrix4(m)
    const tipM = this.toModel(tipW, new THREE.Vector3())
    this.weapon.matrix(m)
    const brush = arr(v.setFromMatrixPosition(m))
    const feet = [J.FOOT_L, J.FOOT_R].map((j) => arr(v.setFromMatrixPosition(p.joint(j, m))))
    // 鞋底的脚跟、前掌（与 rig.legIK 的支点一致）
    const soles: [number, number, number][] = []
    for (const j of [J.FOOT_L, J.FOOT_R]) {
      p.joint(j, m)
      soles.push(arr(v.set(0, -DIM.ankleY, 0.045).applyMatrix4(m)))
      soles.push(arr(v.set(0, -DIM.ankleY, -0.085).applyMatrix4(m)))
    }
    const waist = this.g.scene.getObjectByName('brush-carried-holder')
    return {
      hand,
      tip: arr(tipW),
      tipM: arr(tipM),
      brush,
      feet,
      soles,
      drawn: s.brushDrawn,
      amount: this.weapon.amount,
      handVisible: this.g.scene.getObjectByName('brush-hand')?.visible ?? false,
      waistVisible: waist ? waist.visible : null,
      idle: this.weapon.idleSeconds,
    }
  }

  /** 调试 / 测试：自己写 state.action / actionT 演一招 */
  act(id: string | null, opts: ActOpts = {}): ActionLayerInfo {
    const s = this.s
    if (!id) {
      this.drive.on = false
      s.action = null
      s.actionT = 0
      s.guarding = false
      return this.info()
    }
    if (id === 'draw' || id === 'sheathe') {
      // 拔笔、收笔不是招，是 weapon.ts 的手势
      this.drive.on = false
      s.action = null
      this.weapon.amount = id === 'draw' ? 0 : 1
      this.weapon.gesture = { id, t: Number.isFinite(opts.t) ? Math.max(0, opts.t!) : 0 }
      return this.info()
    }
    const t0 = Number.isFinite(opts.t) ? Math.max(0, opts.t!) : 0
    s.action = id
    s.actionT = t0
    const total = this.totalMs(id)
    this.drive = {
      on: true,
      hold: !!opts.hold,
      // 挡：举多久由 guard 定，松开后还要收伞
      until: Number.isFinite(opts.ms) ? t0 + opts.ms! : Math.max(total, Number.isFinite(opts.guard) ? opts.guard! + 200 : 0) + 40,
      guardUntil: Number.isFinite(opts.guard) ? opts.guard! : -1,
    }
    s.guarding = this.drive.guardUntil > t0
    if (opts.snap) this.snapNext = true
    return this.info()
  }

  info(): ActionLayerInfo {
    return {
      action: this.s.action,
      actionT: this.s.actionT,
      clip: this.cur?.id ?? null,
      clipT: this.clipT,
      weight: this.weight,
      blend: this.blend,
      drawn: this.weapon.amount,
      gesture: this.weapon.gesture?.id ?? null,
      umbrella: this.umbOut.weight,
      // 只算归 clip 管的脚（keepLegs 的招、交回基本姿势的脚不算锁着）
      locked: [0, 1].map((i) => this.feet[i].ok && this.feet[i].locked && this.footOut[i] !== null) as [boolean, boolean],
    }
  }

  /** 一招的全长（毫秒）：有招式表按表，没有按 clip */
  private totalMs(id: string): number {
    const m = this.g.combat?.moves[id]
    if (m) return m.windupMs + m.activeMs + m.recoverMs
    return clips.get(id)?.duration ?? 600
  }

  /**
   * 这一下蓄力会蓄满（墨猪之前笔是枯的，不能蓄满）：返回开始换横的架子以后过了多久（毫秒）；不会蓄满或还早 -1。
   * 规则照招式层（action.ts releaseCharge）：蓄到 heavy.heng.windupMs、笔湿了、墨 ≥ heavy.heng.inkCost。只用来摆样子
   */
  private chargeFull(): number {
    const s = this.s
    const mv = this.g.combat?.moves
    const full = mv?.['heavy.heng']?.windupMs ?? mv?.['heavy.shu']?.chargeMaxMs ?? 900
    const cost = mv?.['heavy.heng']?.inkCost ?? 20
    const at = Math.max(0, full - FULL_LEAD)
    if (!(s.actionT >= at) || !s.inkUnlocked || !(s.ink >= cost)) return -1
    return s.actionT - at
  }

  /** 运行时招式表的 [前摇, 判定, 收势]（毫秒）；从蓄力换过来的重笔没有前摇 */
  private phases(id: string): [number, number, number] | null {
    const m = this.g.combat?.moves[id]
    if (!m) return null
    if (this.afterCharge && CHARGED.has(id)) return [0, m.activeMs, m.recoverMs]
    return [m.windupMs, m.activeMs, m.recoverMs]
  }

  /** 这一招的判定落在 actionT 的哪一段（毫秒）；没有判定、或坠还没落地：null */
  private contactWindow(id: string): [number, number] | null {
    const m = this.g.combat?.moves[id]
    if (!m || !(m.activeMs > 0)) return null
    // 坠：落地那一子步才判定
    if (id === 'plunge') return this.landT >= 0 ? [this.landT, this.landT + m.activeMs] : null
    const ph = this.phases(id)!
    return [ph[0], ph[0] + ph[1]]
  }

  // ───────────────────────── 每帧 ─────────────────────────

  private frame(ctx: OverlayCtx): number {
    const s = this.s
    const dt = ctx.dt
    this.skel = ctx.skel
    this.hookUmbrella()

    // 测试驱动：按 pace 过的时间推进 actionT
    if (this.drive.on) {
      if (s.action === null) this.drive.on = false
      else if (!this.drive.hold) {
        s.actionT += dt * 1000
        if (this.drive.guardUntil >= 0) s.guarding = s.actionT < this.drive.guardUntil
        if (s.actionT >= this.drive.until) {
          s.action = null
          s.actionT = 0
          s.guarding = false
          this.drive.on = false
        }
      }
    }

    const action = s.action
    this.weapon.update(dt, action)

    // 这一帧播什么
    let clip: PoseClip | null = null
    let key: string | null = null
    let time = 0
    const ac = clips.get(action)
    const pv = this.preview ? clips.get(this.preview.id) : null
    if (pv && this.preview) {
      clip = pv
      key = 'p:' + pv.id
      time = this.preview.t
      this.weight = 1
      this.blend = 1
    } else if (ac) {
      clip = ac
      key = 'a:' + action
      // 换招的这一帧就要知道是不是从蓄力过来的（决定 actionT 怎么对到 clip 上）
      if (key !== this.curKey) this.afterCharge = CHARGED.has(action!) && (this.curKey === 'a:heavy.charge' || this.curKey === 'a:' + CHARGE_FULL)
      time = this.actionTime(ac, action!)
      const full = action === 'heavy.charge' ? this.chargeFull() : -1
      const fc = full >= 0 ? clips.get(CHARGE_FULL) : null
      if (fc) {
        clip = fc
        key = 'a:' + CHARGE_FULL
        time = full
      }
    } else if (this.weapon.gesture) {
      const gc = clips.get(this.weapon.gesture.id)
      if (gc) {
        clip = gc
        key = 'g:' + gc.id
        time = this.weapon.gesture.t
      }
    }

    // 换了：从上一招的样子交叉淡入
    if (key !== this.curKey) {
      // 新的一次混合：肘绕哪边重新选
      this.poleWay.fill(0)
      if (key && this.curKey && this.weight > 0.01 && this.hasLast) {
        this.from.copy(this.last)
        this.fromUmb.hold = this.umb.hold
        this.fromUmb.open = this.umb.open
        this.fromUmb.at = this.umb.at
        this.fromUmb.dir.copy(this.umb.dir)
        for (let i = 0; i < 2; i++) {
          copyArm(this.fromArm[i], this.lastArm[i])
          this.fromVel[i].copy(this.armVel[i]).clampLength(0, 6)
        }
        this.blend = 0
        // 蓄力松手：重笔的 actionT 0 已经是判定，clip 从前摇末（就是蓄力的架子）接着走，不能再用起手的长混合——
        // 200 毫秒的交叉淡入会把那一下劈、扫抹成慢慢挪过去（横扫时手根本到不了身前）
        this.blendMs = this.afterCharge ? CHARGE_BLEND : Math.max(30, clip!.blendIn)
      } else if (key) {
        this.blend = 1
        if (this.weight <= 0.01) this.resetFeet()
      }
      if (key && !key.startsWith('a:')) this.holdRelease = -1
      if (key?.startsWith('a:')) {
        this.holdRelease = -1
        this.landT = -1
        this.struck = false
        this.latchDir(ctx)
      }
      this.curKey = key
    }
    // 同一招但库里那份换过了（posekit 改了一帧、热载）：用新的那份
    if (clip) this.cur = clip
    if (key && s.actionT < 50 && key.startsWith('a:')) this.latchDir(ctx)

    // 权重
    const c = this.cur
    if (this.snapNext && key) {
      this.weight = 1
      this.blend = 1
      this.snapNext = false
      this.resetFeet()
    } else if (key && c) this.weight = Math.min(1, this.weight + (c.blendIn > 0 ? (dt * 1000) / c.blendIn : 1))
    else if (c) this.weight = Math.max(0, this.weight - (c.blendOut > 0 ? (dt * 1000) / c.blendOut : 1))
    if (!c || this.weight <= 0) {
      this.weight = 0
      this.poleWay.fill(0)
      this.elbowPrev[0].set = this.elbowPrev[1].set = false
      this.umb.hold = 0
      this.umbOut.weight = 0
      this.hasLast = false
      this.cur = null
      this.feet[0].ok = this.feet[1].ok = false
      this.hipOk = false
      // 记下这一帧脚、手在哪：下一帧起招时就从这里起
      this.readArms(ctx, this.idleArm)
      this.fromIdle = true
      for (let i = 0; i < 2; i++) {
        ctx.skel.pos(FOOT(i ? 1 : -1), this.idleFootM[i])
        this.idleFootM[i].y -= DIM.ankleY
      }
      this.idleFootOk = true
      return 0
    }
    // 淡出时 clip 照着往下走（停在最后一帧）
    if (!key) time = this.clipT + dt * 1000
    // 接、挡住了：伞立刻是撑满的样子（这一下多半落在顿里，顿住的那一帧就是它）
    if (this.struck) {
      const open = key?.startsWith('a:') && action ? OPEN_AT[action] : undefined
      if (open !== undefined) {
        if (time < open) time = open
        this.weight = 1
        this.blend = 1
      } else this.struck = false
    }
    this.recoil = this.recoil > 0 && key?.startsWith('a:') && OPEN_AT[action ?? ''] !== undefined ? this.recoil * Math.exp((-dt * 1000) / RECOIL_MS) : 0
    if (this.recoil < 0.01) this.recoil = 0
    this.clipT = time

    // 基本姿势（每次摆 clip 前都从它起）
    const sk = ctx.skel
    sk.capture(this.base)
    this.captureBaseFeet(ctx)
    this.idleFootOk = false
    this.legPose[0].set = this.legPose[1].set = false
    this.readArms(ctx, this.baseArm)

    this.clipArm[0].set = this.clipArm[1].set = false
    // 收招末尾、淡出时：脚离站位稍远就挪一步站好（不然淡回基本姿势时脚在地上滑过去）
    const mk = c.marks
    const settle = !key || (mk ? time >= mk[2] - SETTLE_TAIL : !c.json.loop && !c.json.hold && c.duration > SETTLE_TAIL && time >= c.duration - SETTLE_TAIL)
    this.applyWithVariants(c, time, ctx, dt, settle)

    // 交叉淡入
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + (dt * 1000) / this.blendMs)
      const k = this.blend * this.blend * (3 - 2 * this.blend)
      sk.capture(this.tmpA)
      blendPoses(this.tmpB, [this.from, this.tmpA], [1 - k, k])
      sk.apply(this.tmpB)
      sk.updateWorld()
      // 上一招的手带着余势再滑一点（越来越慢）
      const decay = Math.exp(-FROM_DECAY * dt)
      for (let i = 0; i < 2; i++) {
        this.fromArm[i].p.addScaledVector(this.fromVel[i], dt)
        this.fromArm[i].e.addScaledVector(this.fromVel[i], dt * 0.5)
        this.fromVel[i].multiplyScalar(decay)
      }
      this.mixArms(ctx, this.fromArm, k, 0)
      this.umb.hold = this.fromUmb.hold + (this.umb.hold - this.fromUmb.hold) * k
      this.umb.open = this.fromUmb.open + (this.umb.open - this.fromUmb.open) * k
      this.umb.at = this.fromUmb.at + (this.umb.at - this.fromUmb.at) * k
      this.umb.dir.lerp(this.fromUmb.dir, 1 - k).normalize()
    }
    // 淡入、淡出：自己和基本姿势混（手按位置走），交给 Animator 的权重就是 1
    const w = this.weight * this.weight * (3 - 2 * this.weight)
    if (w < 0.999) {
      sk.capture(this.tmpA)
      blendPoses(this.tmpB, [this.base, this.tmpA], [1 - w, w])
      sk.apply(this.tmpB)
      sk.updateWorld()
      this.mixArms(ctx, key && this.fromIdle ? this.idleArm : this.baseArm, w, 1)
      if (key) this.pinLegs(ctx)
    } else this.fromIdle = false
    // 淡出了一半又起招：手照基本姿势混（idleArm 已经旧了）
    if (!key) this.fromIdle = false
    this.limitHands(ctx, dt, key)
    this.limitElbows(ctx, dt)
    for (let i = 0; i < 2; i++) _vel[i].copy(this.lastArm[i].p)
    const hadArms = this.hasLast
    this.readArms(ctx, this.lastArm)
    for (let i = 0; i < 2; i++) {
      if (hadArms && dt > 1e-4) this.armVel[i].subVectors(this.lastArm[i].p, _vel[i]).divideScalar(dt)
      else this.armVel[i].set(0, 0, 0)
    }
    sk.capture(this.last)
    this.hasLast = true

    // 伞：滑翔时伞归 avatar.ts（在头顶撑着）
    const glide = Number.isFinite(s.glide) ? Math.max(0, Math.min(1, s.glide)) : 0
    this.umbOut.weight = this.umb.hold * w * (1 - glide)
    this.umbOut.open = this.umb.open
    this.umbOut.at = this.umb.at
    this.umbOut.dir.copy(this.umb.dir)
    return 1
  }

  /**
   * 判定帧以外，掌心一秒最多走 HAND_RATE 米：换招、取消（捺的弓步里一下让开）时手要从身前甩到身后，
   * 一帧走二三十厘米就是“跳”。手稍稍跟不上身子反倒像真的（手总是被身子带着走的）。判定帧里不管：出手就是要快
   */
  private limitHands(ctx: OverlayCtx, dt: number, key: string | null): void {
    if (!this.hasLast) return
    const s = this.s
    const win = key?.startsWith('a:') && s.action ? this.contactWindow(s.action) : null
    const t = s.actionT
    if (win && t >= win[0] - 15 && t <= win[1] + 30) return
    if (key?.startsWith('a:') && (s.action === 'hurt.light' || s.action === 'hurt.heavy' || s.action === 'guard.break') && t < 140) return
    const sk = ctx.skel
    const maxStep = HAND_RATE * Math.max(dt, 1 / 240)
    for (const side of [1, -1] as Side[]) {
      const prev = this.lastArm[side > 0 ? 0 : 1]
      if (!prev.set) continue
      ikPalm(sk, side, _t)
      const d = _t.distanceTo(prev.p)
      if (d <= maxStep) continue
      _t.sub(prev.p).multiplyScalar(maxStep / d).add(prev.p)
      // 肘照现在的朝向
      _v.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld)
      _e.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld)
      _pole.copy(_e).sub(_v.add(_t).multiplyScalar(0.5))
      sk.joints[HAND(side)].getWorldQuaternion(_qb)
      ctx.rig.armIK(side, _t, _pole)
      sk.joints[FORE(side)].updateWorldMatrix(true, false)
      sk.joints[FORE(side)].getWorldQuaternion(_qa)
      sk.joints[HAND(side)].quaternion.copy(_qa.invert().multiply(_qb))
      sk.joints[HAND(side)].updateWorldMatrix(false, true)
    }
  }

  /**
   * 肘的朝向一帧最多转这么多（绕肩—掌那根轴）：IK 在手臂几乎伸直、或目标贴着肩时肘会一下翻到另一边，
   * 这里兜底，翻也是几帧里转过去。手的位置不变（按同一个掌心重解）
   */
  private limitElbows(ctx: OverlayCtx, dt: number): void {
    const sk = ctx.skel
    const maxStep = ELBOW_RATE * Math.max(dt, 1 / 240)
    for (const side of [1, -1] as Side[]) {
      const i = side > 0 ? 0 : 1
      const prev = this.elbowPrev[i]
      if (!prev.set) {
        // 刚开始：从基本姿势的肘起算
        prev.pole.copy(this.baseArm[i].pole)
        prev.set = this.baseArm[i].set
      }
      _v.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld)
      ikPalm(sk, side, _t)
      _ax.subVectors(_t, _v)
      if (_ax.lengthSq() < 1e-8) continue
      _ax.normalize()
      _e.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld).sub(_v.add(_t).multiplyScalar(0.5))
      perpTo(_pa, _e, _ax)
      perpTo(_pb, prev.pole, _ax)
      const ang = Math.atan2(_v.crossVectors(_pb, _pa).dot(_ax), _pb.dot(_pa))
      if (Math.abs(ang) > maxStep) {
        _qa.setFromAxisAngle(_ax, Math.sign(ang) * maxStep)
        _pole.copy(_pb).applyQuaternion(_qa)
        sk.joints[HAND(side)].getWorldQuaternion(_qb)
        ctx.rig.armIK(side, _t, _pole)
        sk.joints[FORE(side)].updateWorldMatrix(true, false)
        sk.joints[FORE(side)].getWorldQuaternion(_qa)
        sk.joints[HAND(side)].quaternion.copy(_qa.invert().multiply(_qb))
        sk.joints[HAND(side)].updateWorldMatrix(false, true)
        prev.pole.copy(_pole)
      } else prev.pole.copy(_pa)
    }
  }

  /** 读此刻骨架上两只手（掌心、肘往哪边、手的朝向，模型空间） */
  private readArms(ctx: OverlayCtx, out: ArmState[]): void {
    const sk = ctx.skel
    for (const side of [1, -1] as Side[]) {
      const a = out[side > 0 ? 0 : 1]
      ikPalm(sk, side, a.p)
      _v.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld)
      _v2.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld)
      a.e.copy(_v2)
      // 肘离肩—掌连线的方向
      a.pole.copy(_v2).sub(_v.add(a.p).multiplyScalar(0.5))
      if (a.pole.lengthSq() < 1e-8) a.pole.set(side, -0.7, 0.35)
      a.pole.normalize()
      sk.joints[HAND(side)].getWorldQuaternion(a.q)
      a.set = true
    }
  }

  /**
   * clip 管着的手：从 src（基本姿势或上一招）按位置走到 clip 要的地方（k = 0..1），
   * 路线往前鼓一点免得从身子里穿过去；肘的朝向、手的朝向一起插值。走完之后 clipArm 记下这一步的结果，好让下一层再混
   */
  private mixArms(ctx: OverlayCtx, src: ArmState[], k: number, slot: 0 | 1): void {
    const sk = ctx.skel
    for (const side of [1, -1] as Side[]) {
      const i = side > 0 ? 0 : 1
      const a = this.clipArm[i]
      const b = src[i]
      if (!a.set || !b.set) continue
      const bulge = Math.sin(Math.PI * k) * Math.min(0.14, a.p.distanceTo(b.p) * 0.3)
      _t.copy(b.p).lerp(a.p, k)
      _t.z -= bulge
      // 肘的朝向绕着肩—掌这根轴转过去（直接插值的话两个朝向差得多时会从中间翻过去）
      sk.joints[ARM(side)].updateWorldMatrix(true, false)
      _ax.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld)
      _ax.subVectors(_t, _ax)
      if (_ax.lengthSq() < 1e-8) _ax.set(0, -1, 0)
      _ax.normalize()
      // 先看肘的位置走直线行不行：两头的肘差不多在同一边时，直线最短、最自然
      _e.copy(b.e).lerp(a.e, k)
      _v.setFromMatrixPosition(sk.joints[ARM(side)].matrixWorld).add(_t).multiplyScalar(0.5)
      _e.sub(_v)
      const off = _e.addScaledVector(_ax, -_e.dot(_ax)).length()
      // 肘走直线时离肩—掌线还远：照直线走；走到线上了（两头的肘在两边）：改成绕轴转。两者按离线多远平滑地混
      const q = smooth01((off - 0.02) / 0.05)
      if (q > 0) _e.normalize()
      perpTo(_pb, b.pole, _ax)
      perpTo(_pa, a.pole, _ax)
      let ang = Math.atan2(_v.crossVectors(_pb, _pa).dot(_ax), _pb.dot(_pa))
      // 差不多反过来的时候，从下面、外面绕（肘往下往外走，不往上翻、不往身子里钻）；选定了这一次混合就不改
      const wi = slot * 2 + i
      if (Math.abs(ang) > 2.2) {
        if (this.poleWay[wi] === 0) {
          _qa.setFromAxisAngle(_ax, ang * 0.5)
          _v.copy(_pb).applyQuaternion(_qa)
          const score = -_v.y + 0.6 * side * _v.x
          this.poleWay[wi] = score >= 0 ? Math.sign(ang) || 1 : -(Math.sign(ang) || 1)
        }
        if (Math.sign(ang) !== this.poleWay[wi]) ang += this.poleWay[wi] * Math.PI * 2
      }
      _qa.setFromAxisAngle(_ax, ang * k)
      _pole.copy(_pb).applyQuaternion(_qa)
      if (q > 0) _pole.lerp(_e, q).normalize()
      softReach(sk, side, _t)
      ctx.rig.armIK(side, _t, _pole)
      this.finishArm(sk, side, a, b, k)
    }
    sk.updateWorld()
  }

  /** 解完手臂：手的朝向在模型空间里插值（换成相对小臂的），再把这一步的结果记回 clipArm 给下一层混 */
  private finishArm(sk: OverlayCtx['skel'], side: Side, a: ArmState, b: ArmState, k: number): void {
    sk.joints[FORE(side)].updateWorldMatrix(true, false)
    sk.joints[FORE(side)].getWorldQuaternion(_qa)
    _qb.copy(b.q).slerp(a.q, k)
    sk.joints[HAND(side)].quaternion.copy(_qa.invert().multiply(_qb))
    a.p.copy(_t)
    a.e.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld)
    a.pole.copy(_pole)
    a.q.copy(_qb)
  }

  /** 招式时间 → clip 时间（伸缩、举着不放） */
  private actionTime(c: PoseClip, id: string): number {
    const s = this.s
    const hold = c.json.hold
    if (hold && c.json.holdWhile === 'guarding') {
      const raw = c.clipTime(s.actionT, this.phases(id))
      if (s.guarding) {
        this.holdRelease = -1
        if (raw <= hold[1]) return raw
        const span = Math.max(1, hold[1] - hold[0])
        return hold[0] + ((raw - hold[0]) % span)
      }
      if (this.holdRelease < 0) this.holdRelease = s.actionT
      // 举过的才接着放下；没举起来就松开的，照常播
      if (raw <= hold[1]) return raw
      return hold[1] + (s.actionT - this.holdRelease)
    }
    if (hold && c.json.holdWhile === 'airborne') {
      // 坠：空中按 clip 自己的时间往下扎（在 hold 里循环），落地那一刻才进三段（前摇 0，判定就是落地）
      const airborne = !s.grounded && s.move !== 'swim'
      if (airborne && this.landT < 0) {
        if (s.actionT <= hold[1]) return s.actionT
        const span = Math.max(1, hold[1] - hold[0])
        return hold[0] + ((s.actionT - hold[0]) % span)
      }
      if (this.landT < 0) {
        this.landT = s.actionT
        // 从空中的样子很快地接到落地（不然是一跳）
        if (this.hasLast && s.actionT > 0) {
          this.from.copy(this.last)
          this.blend = 0
          this.blendMs = 45
        }
      }
      // 落地那一刻就是判定（前摇是空中那一下悬停，落地以后没有前摇）
      const m = this.g.combat?.moves[id]
      return c.clipTime(s.actionT - this.landT, m ? [0, m.activeMs, m.recoverMs] : null)
    }
    return c.clipTime(s.actionT, this.phases(id))
  }

  /** 起手时记下往哪个方向（让的方向变体用） */
  private latchDir(_ctx: OverlayCtx): void {
    const s = this.s
    const yaw = Number.isFinite(s.yaw) ? s.yaw : 0
    const vx = fin(s.velocity.x)
    const vz = fin(s.velocity.z)
    // 世界 → 模型空间
    const mx = vx * Math.cos(yaw) - vz * Math.sin(yaw)
    const mz = vx * Math.sin(yaw) + vz * Math.cos(yaw)
    if (Math.hypot(mx, mz) > 1) this.dirAngle = Math.atan2(-mx, -mz)
    else if (s.actionT < 1) this.dirAngle = 0
  }

  /** 让：按方向在几份之间混。脚先按混好的目标规划一次（每帧一次），两份 clip 摆腿时都用它 */
  private applyWithVariants(c: PoseClip, time: number, ctx: OverlayCtx, dt: number, settle: boolean): void {
    const d = c.json.dir
    let fb = c
    let lr: PoseClip | null = null
    let wSide = 0
    if (d) {
      const a = this.dirAngle
      const fwd = Math.cos(a)
      const side = Math.sin(a)
      // 选一份前后的、一份左右的
      fb = fwd >= 0 ? c : (clips.get(d.back) ?? c)
      lr = side >= 0 ? clips.get(d.left) : clips.get(d.right)
      wSide = lr ? Math.abs(side) / (Math.abs(side) + Math.abs(fwd) + 1e-6) : 0
      if (wSide < 0.02) lr = null
    }
    this.planFeet(fb, lr, wSide, time, dt, settle)
    this.applyClip(fb, time, ctx)
    if (!lr) return
    const sk = ctx.skel
    sk.capture(this.tmpA)
    const umbA = { hold: this.umb.hold, open: this.umb.open }
    sk.apply(this.base)
    sk.updateWorld()
    this.applyClip(lr, time, ctx)
    sk.capture(this.tmpB)
    blendPoses(this.tmpA, [this.tmpA, this.tmpB], [1 - wSide, wSide])
    sk.apply(this.tmpA)
    sk.updateWorld()
    // 手此刻在混出来的地方
    this.readArms(ctx, this.clipArm)
    this.umb.hold = umbA.hold + (this.umb.hold - umbA.hold) * wSide
    this.umb.open = umbA.open + (this.umb.open - umbA.open) * wSide
  }

  /** 这份 clip 在这一帧不管腿（腿照基本姿势） */
  private legsFromBase(c: PoseClip): boolean {
    const m = this.s.move
    const air = m === 'air' || m === 'glide' || m === 'swim' || m === 'climb' || m === 'mantle'
    return !!c.json.upperOnly || !!c.json.keepLegs || (air && !c.json.air)
  }

  /**
   * 脚（每帧一次）：clip 要的站位（让的变体按权重混）→ 踩实的脚锁在世界里，被身子拉开就迈一步（一次一只），
   * 抬着的脚在模型空间里用弹簧追 clip 要的位置（人被招式带着冲出去时脚跟着身子走，不拖在后面）。
   * 结果写进 footOut（模型空间），applyClip 摆腿时用
   */
  private planFeet(fb: PoseClip, lr: PoseClip | null, wSide: number, t: number, dt: number, settle: boolean): void {
    const air = this.s.move === 'air' || this.s.move === 'glide' || this.s.move === 'swim' || this.s.move === 'climb' || this.s.move === 'mantle'
    const plant = [false, false]
    const stretch = [0, 0]
    const tgt = this.footBuf
    for (let i = 0; i < 2; i++) {
      const fc: Channel = i ? 'footR' : 'footL'
      const pc: Channel = i ? 'plantR' : 'plantL'
      const f = this.feet[i]
      if (this.legsFromBase(fb) || !fb.has(fc)) {
        this.footOut[i] = null
        // 这只脚交回基本姿势：下次再归 clip 管时从那时的站位重新锁
        f.ok = false
        continue
      }
      const v = ch(fc)
      fb.sample(fc, t, v)
      tgt[i].set(v[0], v[1], v[2])
      const pv = ch(pc)
      let p = fb.sample(pc, t, pv) ? pv[0] >= 0.5 : false
      if (lr && wSide > 0 && lr.has(fc) && !this.legsFromBase(lr)) {
        lr.sample(fc, t, v)
        tgt[i].lerp(_v.set(v[0], v[1], v[2]), wSide)
        if (wSide >= 0.5) p = lr.sample(pc, t, pv) ? pv[0] >= 0.5 : false
      }
      plant[i] = p && !air
      this.footOut[i] = tgt[i]
    }
    // 锁着的脚此刻在模型空间里的哪儿、离要的站位多远
    const h = dt > 1e-5 ? dt : 0
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i]
      if (!this.footOut[i] || !f.ok || !f.locked) continue
      this.toModel(f.w, _t)
      // 锁着的点在模型空间里的速度（身子在走）：放开迈步时从这个速度起，世界里看脚不会一下子被拽走。
      // 只带一部分（让是 24 米/秒的冲刺，全带上脚会先往后甩再被弹簧拉回来，膝盖一抽）
      if (h > 0) f.v.subVectors(_t, f.m).divideScalar(h).clampLength(0, LIFT_V)
      f.m.copy(_t)
      stretch[i] = Math.hypot(_t.x - tgt[i].x, _t.z - tgt[i].z)
    }
    // 谁抬脚：不踩的放开；踩的被拉开过了门槛就迈，另一只还在空中时等它落下（拉得太开、腿快够不着了就不等了）
    const want: number[] = []
    const over = [false, false]
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i]
      if (!this.footOut[i] || !f.ok || !f.locked) continue
      if (!plant[i]) {
        f.locked = false
        continue
      }
      // 胯（上一帧的，身子这一帧又走了一点，所以留些余量）到踝快够不着了：再锁着腿就被拉直、脚被拖着在地上滑。
      // clip 自己要的站位本来就伸得很直（弓步的前脚）时，比它再远一点才算
      if (this.hipOk) {
        const dLock = this.hipM[i].distanceTo(_v.set(f.m.x, f.m.y + DIM.ankleY, f.m.z))
        const dWant = this.hipM[i].distanceTo(_v.set(tgt[i].x, tgt[i].y + DIM.ankleY, tgt[i].z))
        over[i] = dLock > Math.max(REACH, dWant + 0.04)
      }
      const lim = f.fresh || settle ? SETTLE : STRETCH
      if (stretch[i] > lim || over[i]) want.push(i)
    }
    if (want.length) {
      let pick = want[0]
      if (want.length === 2) {
        // 拉得远的先迈；差不多远（身子平移，两只一样远）时迈往前走那一边领先的那只
        const d = stretch[1] - stretch[0]
        if (Math.abs(d) > 0.03) pick = d > 0 ? 1 : 0
        else {
          _v.set(tgt[0].x + tgt[1].x - this.feet[0].m.x - this.feet[1].m.x, 0, tgt[0].z + tgt[1].z - this.feet[0].m.z - this.feet[1].m.z)
          pick = tgt[1].x * _v.x + tgt[1].z * _v.z >= tgt[0].x * _v.x + tgt[0].z * _v.z ? 1 : 0
        }
      }
      for (const i of want) {
        const other = this.feet[1 - i]
        const otherUp = this.footOut[1 - i] !== null && other.ok && !other.locked
        if ((i === pick && !otherUp) || stretch[i] > 2 * STRETCH + 0.1 || over[i]) this.feet[i].locked = false
      }
    }
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i]
      const out = this.footOut[i]
      if (!out) continue
      f.fresh = false
      let liftTo = 0
      if (!f.locked) {
        // 临界阻尼的弹簧在模型空间里追目标（解析解，帧率无关）：起步慢慢加速、到了慢慢停
        const w = STEP_RATE
        const e = Math.exp(-w * h)
        const dist = Math.hypot(f.m.x - out.x, f.m.z - out.z)
        for (const c of ['x', 'y', 'z'] as const) {
          const x0 = f.m[c] - out[c]
          const v0 = f.v[c]
          const b = v0 + w * x0
          f.m[c] = out[c] + (x0 + b * h) * e
          f.v[c] = (v0 - w * b * h) * e
        }
        if (plant[i]) {
          // 迈到了就落下锁住
          if (dist < 0.03 && f.v.length() < 0.6) {
            f.locked = true
            f.v.set(0, 0, 0)
            this.toWorld(f.m, f.w)
          }
          liftTo = Math.min(0.1, dist * 0.45)
        }
      }
      f.lift += (liftTo - f.lift) * (1 - Math.exp(-30 * h))
      // 高低也跟着弹簧走（让的起手脚一下收起来：直接照 clip 的高度，伸直的腿一帧就弯过来，膝盖一甩）
      out.copy(f.m)
      out.y += f.lift
    }
  }

  // ───────────────────────── 摆一份 clip ─────────────────────────

  private applyClip(c: PoseClip, t: number, ctx: OverlayCtx): void {
    const sk = ctx.skel
    const rig = ctx.rig
    const upper = !!c.json.upperOnly
    const legsFromBase = this.legsFromBase(c)

    let torso = false
    if (!upper) {
      const body = c.sample('body', t, ch('body'))
      const bodyRot = c.sample('bodyRot', t, ch('bodyRot'))
      if (body || bodyRot) {
        const bp = ch('body')
        const br = ch('bodyRot')
        const j = sk.joints[J.BODY]
        if (body) j.position.set(bp[0], bp[1], bp[2])
        if (bodyRot) tilt(j.quaternion, br[0], br[1], br[2])
        torso = true
      }
      if (c.sample('hips', t, ch('hips'))) {
        const h = ch('hips')
        // 挡住的那一下：胯往后一坐
        const r = this.recoil
        rig.hips(h[0], h[1] - 0.025 * r, h[2] + 0.06 * r, h[3] - 0.05 * r, h[4], h[5])
        torso = true
      }
    }
    if (c.sample('spine', t, ch('spine'))) rig.rot(J.SPINE, ch('spine')[0], ch('spine')[1], ch('spine')[2])
    if (c.sample('chest', t, ch('chest'))) rig.rot(J.CHEST, ch('chest')[0] - 0.1 * this.recoil, ch('chest')[1], ch('chest')[2])
    if (c.sample('neck', t, ch('neck'))) rig.rot(J.NECK, ch('neck')[0], ch('neck')[1], ch('neck')[2])
    if (c.sample('head', t, ch('head'))) rig.rot(J.HEAD, ch('head')[0], ch('head')[1], ch('head')[2])
    if (c.sample('hat', t, ch('hat'))) rig.rot(J.HAT, ch('hat')[0], ch('hat')[1], ch('hat')[2])
    rig.flush()

    // ── 腿 ──（站位 planFeet 已经算好）
    for (const side of [-1, 1] as Side[]) {
      const i = side > 0 ? 1 : 0
      _v.setFromMatrixPosition(sk.joints[THIGH(side)].matrixWorld)
      this.hipM[i].copy(_v)
      // 锁着的脚这一帧就够不着了：从这一帧起算迈步（腿照样被拉直到最远，但不再算“踩实”，下一帧就抬起来）
      const fo = this.feet[i]
      const at = this.footOut[i]
      if (fo.locked && at && _v.distanceTo(_t.set(at.x, at.y + DIM.ankleY, at.z)) > (DIM.thigh + DIM.shin) * 0.999) fo.locked = false
    }
    this.hipOk = true
    for (const side of [-1, 1] as Side[]) {
      const fc: Channel = side > 0 ? 'footR' : 'footL'
      const pos = this.footOut[side > 0 ? 1 : 0]
      if (legsFromBase || !c.has(fc) || !pos) {
        // 照基本姿势：胯动过才需要重新 IK（踝回到原处、脚的朝向不变）
        if (torso) this.restoreBaseLeg(ctx, side)
        continue
      }
      const f = ch(fc)
      c.sample(fc, t, f)
      _pole.set(side * 0.22 + f[0] * 0.5, 0, -1)
      rig.legIK(side, _t.copy(pos), _pole, f[3], f[4])
      const lp = this.legPose[side > 0 ? 1 : 0]
      lp.set = true
      lp.pole.copy(_pole)
      lp.pitch = f[3]
      lp.yaw = f[4]
    }

    // ── 手 ──
    const bodySpace = c.json.upperOnly
    if (bodySpace) _bodyInv.copy(sk.joints[J.BODY].matrixWorld)
    for (const side of [1, -1] as Side[]) {
      const hc: Channel = side > 0 ? 'handR' : 'handL'
      if (!c.sample(hc, t, ch(hc))) continue
      const h = ch(hc)
      _t.set(h[0], h[1], h[2])
      // 挡住的那一下：握伞的手被顶回来
      if (side < 0 && this.recoil > 0) _t.add(_v.set(0.01, -0.03, 0.09).multiplyScalar(this.recoil))
      const pc: Channel = side > 0 ? 'poleR' : 'poleL'
      if (c.sample(pc, t, ch(pc))) _pole.set(ch(pc)[0], ch(pc)[1], ch(pc)[2])
      else _pole.set(side * 1, -0.7, 0.35)
      if (bodySpace) {
        _t.applyMatrix4(_bodyInv)
        _pole.transformDirection(_bodyInv)
      }
      softReach(sk, side, _t)
      rig.armIK(side, _t, _pole)
      if (side > 0 && c.sample('brush', t, ch('brush'))) {
        const b = ch('brush')
        _v.set(b[0], b[1], b[2])
        if (bodySpace) _v.transformDirection(_bodyInv)
        this.aimBrush(ctx, _v)
      }
      const a = this.clipArm[side > 0 ? 0 : 1]
      a.set = true
      a.pole.copy(_pole).normalize()
    }

    // ── 伞 ──
    const u = this.umb
    u.hold = c.sample('umbHold', t, ch('umbHold')) ? Math.max(0, Math.min(1, ch('umbHold')[0])) : 0
    u.open = c.sample('umbOpen', t, ch('umbOpen')) ? ch('umbOpen')[0] : 0
    u.at = c.sample('umbGrip', t, ch('umbGrip')) ? Math.max(0, Math.min(0.9, ch('umbGrip')[0])) : UMB.grip
    if (c.sample('umbDir', t, ch('umbDir'))) u.dir.set(ch('umbDir')[0], ch('umbDir')[1] + 0.35 * this.recoil, ch('umbDir')[2] + 0.3 * this.recoil).normalize()

    // ── 笔：拔、收的片段给出笔在哪 ──
    if (c.sample('draw', t, ch('draw'))) this.weapon.gestureDraw = ch('draw')[0]
    sk.updateWorld()
    // clip 管着的手最后落在哪（IK 够不着时不是目标点本身）
    for (const side of [1, -1] as Side[]) {
      const a = this.clipArm[side > 0 ? 0 : 1]
      if (!a.set) continue
      ikPalm(sk, side, a.p)
      a.e.setFromMatrixPosition(sk.joints[FORE(side)].matrixWorld)
      sk.joints[HAND(side)].getWorldQuaternion(a.q)
    }
  }

  /** 让右手转到笔尖指向 dir（模型空间）：在手此刻的朝向上转最小的角度 */
  private aimBrush(ctx: OverlayCtx, dir: THREE.Vector3): void {
    const sk = ctx.skel
    if (!(dir.lengthSq() > 1e-6)) return
    sk.worldQuat(J.HAND_R, _q)
    _v2.copy(BRUSH_TIP_LOCAL).applyQuaternion(_q)
    _q2.setFromUnitVectors(_v2, dir.normalize())
    _q.premultiply(_q2)
    sk.setWorldQuat(J.HAND_R, _q)
    sk.joints[J.HAND_R].updateWorldMatrix(false, false)
  }

  /** 基本姿势的脚（在摆 clip 之前量） */
  private captureBaseFeet(ctx: OverlayCtx): void {
    const sk = ctx.skel
    for (let i = 0; i < 2; i++) {
      const side: Side = i === 0 ? -1 : 1
      sk.pos(FOOT(side), this.baseAnkle[i])
      sk.worldQuat(FOOT(side), this.baseFootQ[i])
      const f = this.feet[i]
      if (!f.ok) {
        // 第一次：锁在脚所在的地方（鞋底在踝下 ankleY）。上一帧没有招时按上一帧的（这一帧的基本姿势可能已经被起招的速度改成大步了）
        if (this.idleFootOk) f.m.copy(this.idleFootM[i])
        else {
          f.m.copy(this.baseAnkle[i])
          f.m.y -= DIM.ankleY
        }
        this.toWorld(f.m, f.w)
        f.v.set(0, 0, 0)
        f.lift = 0
        f.ok = true
        f.locked = true
        f.fresh = true
      }
    }
  }

  private restoreBaseLeg(ctx: OverlayCtx, side: Side): void {
    const sk = ctx.skel
    const i = side > 0 ? 1 : 0
    _pole.set(side * 0.12, 0, -1)
    sk.solveLimb(THIGH(side), SHIN(side), DIM.thigh, DIM.shin, this.baseAnkle[i], _pole)
    sk.joints[SHIN(side)].updateWorldMatrix(false, false)
    sk.setWorldQuat(FOOT(side), this.baseFootQ[i])
  }

  /**
   * 淡入时腿不跟基本姿势混：clip 管的腿按 planFeet 排好的站位重新 IK（脚的朝向照混出来的）。
   * 招式常常一起手就带着人冲出去（让：一下 24 米/秒），controller 把 speed 一写，基本姿势的腿当场换成狂奔的大步，
   * 混进来膝盖一帧甩十几厘米。站位本身是从上一帧脚所在的地方锁起的，所以腿不用靠混合来接
   */
  private pinLegs(ctx: OverlayCtx): void {
    const sk = ctx.skel
    let any = false
    for (let i = 0; i < 2; i++) {
      const pos = this.footOut[i]
      const lp = this.legPose[i]
      if (!pos || !lp.set) continue
      const side: Side = i ? 1 : -1
      sk.worldQuat(FOOT(side), _qa)
      // 膝盖照混出来的那个平面（膝 − 胯与踝的中点），只把踝挪到排好的站位
      sk.pos(THIGH(side), _v)
      sk.pos(FOOT(side), _v2)
      sk.pos(SHIN(side), _e)
      _pole.copy(_e).sub(_v.add(_v2).multiplyScalar(0.5))
      if (_pole.lengthSq() < 1e-6) _pole.copy(lp.pole)
      ctx.rig.legIK(side, _t.copy(pos), _pole, lp.pitch, lp.yaw)
      sk.setWorldQuat(FOOT(side), _qa)
      any = true
    }
    if (any) sk.updateWorld()
  }

  private resetFeet(): void {
    this.feet[0].ok = false
    this.feet[1].ok = false
    this.hipOk = false
  }

  private toWorld(m: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const s = this.s
    const yaw = fin(s.yaw)
    const c = Math.cos(yaw)
    const sn = Math.sin(yaw)
    // 模型 → 世界：绕 Y 转 yaw
    return out.set(m.x * c + m.z * sn + fin(s.position.x), m.y + fin(s.position.y), -m.x * sn + m.z * c + fin(s.position.z))
  }

  private toModel(w: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const s = this.s
    const yaw = fin(s.yaw)
    const c = Math.cos(yaw)
    const sn = Math.sin(yaw)
    const x = w.x - fin(s.position.x)
    const z = w.z - fin(s.position.z)
    return out.set(x * c - z * sn, w.y - fin(s.position.y), x * sn + z * c)
  }

  // ───────────────────────── 伞 ─────────────────────────

  private hookUmbrella(): void {
    if (this.umbrellaHooked) return
    const mesh = this.g.player?.object.getObjectByName('avatar-umbrella')
    const umbrella = mesh?.userData.umbrella as { hold: (() => UmbrellaHold | null) | null } | undefined
    if (!umbrella) return
    umbrella.hold = () => this.umbrellaHold()
    this.umbrellaHooked = true
  }

  private umbrellaHold(): UmbrellaHold | null {
    const o = this.umbOut
    if (!(o.weight > 0.001) || !this.skel) return null
    // 握点：左手掌心（骨架这时已是这一帧最终的姿势）
    this.skel.point(HAND(-1), 0, -DIM.palm, 0, o.grip)
    return o
  }
}

function fin(x: number): number {
  return Number.isFinite(x) ? x : 0
}


