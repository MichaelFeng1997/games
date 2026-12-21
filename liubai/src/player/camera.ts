// 第三人称跟随相机。
//
// 构图的想法：这是一个看山的游戏。旅人始终放在画面下方三分之一处、个头不大，
// 上面留给山和天——做法是让镜头的视线比“相机→旅人”的连线固定地抬高一个角度，
// 所以无论镜头绕到哪里、拉多远，旅人在画面里的位置都不变。攀爬时这个角度收小，
// 人回到画面中部，头顶的岩壁和左右的去路都看得见。
//
// 手感的想法：鼠标转镜头不做任何平滑（跟手）；位置的跟随在竖直方向上慢半拍，
// 所以跑过坑洼、上下台阶、原地起跳时地平线是稳的；玩家不碰镜头的时候，它才悄悄帮一点忙
// （转到前进方向的身后、下坡和滑翔时低头、攀爬时退后抬高）。
//
// 防穿：被挡住时拉近，挡的东西让开后再慢慢退回去；身后贴着山坡、窄沟里退不开时，
// 镜头先试着抬高从上方越过去（俯看旅人，比贴着后脑勺好看得多）；最后再把镜头从任何表面推开
// 一段距离——所以绝不会看见山体内部。
//
// 窄处：离身体不到一米多就不再往里缩——
//   · 细的遮挡（亭柱、树干）不躲：镜头照常退到它后面，把它在“镜头—旅人”这一段里淡掉（材质里按点阵挖掉）；
//   · 头顶有东西（桥面、檐下）：轴心压到它下面，镜头从底下望进去；
//   · 其余的：在身边找一个敞亮的方向（左右转开、抬高越过去、或者放低从檐下望），转过去；
//     要从身体里穿过去才到得了的，干脆切过去（一刀切比扫过后脑勺好看）。
// 坡沿挡住胸口时提前看半秒：按旅人的速度预估下一刻的胸口，早一点抬高、慢一点拉近，不再一下子扑到背上。
//
// 战斗：
//   · 锁定（player/lock.ts 选目标）：镜头绕到“目标→人”的连线后面、偏开一点（人不挡住目标），离人 5 米（小怪）
//     或 9–12 米（Boss，按身高）；看向人和目标之间，人的脚、目标都留在画里（大块头再框住它的头顶：双框，框不下就再退远）。
//     锁着时鼠标、右摇杆不转镜头（横着甩一下换目标）；窄处的 escape 只抬高、拉近，不换向；背靠崖也不自己转开。
//     攀爬、翻沿时锁着的目标还在，镜头照攀爬的样子摆（锁定的镜头会转进岩壁里）。
//     过场接管镜头时锁定让路：底下照样按锁定摆着，交还时混回来就是锁定的样子。
//   · 入画（交战、没锁定）：镜头近一点（×0.86）、视线低一点，看得见脚下的地和炭线。
//   · 震屏：只转不移（位置靠 SKIN 防穿，一动就可能看进山里），按 g.pace.realDt 计时（顿的时候照样抖）；
//     只给重击：主角打中或挨了重的一下、坠落地、伞被打翻、Boss 换阶段。

import * as THREE from 'three'
import { debugExt } from '../core/debug-ext'
import { angleDelta, clamp, damp, lerp, saturate, smootherstep, smoothstep } from '../core/math'
import type { CameraRig, Combatant, Game, PlayerState } from '../core/types'
import { U } from '../render/uniforms'
import { Queries } from './controller'
import { isBig, LockOn, lockPointOf } from './lock'

type View = { pos: THREE.Vector3; target: THREE.Vector3; fov?: number }

// ── 场地登记给镜头的两样东西 ──
/** 登记的“细柱”（墨猪场的竹桩一丛、砚外的竹）：射线打中它们一律当细的——淡掉、不拉近（它们比 THIN 粗，原来算硬的，镜头被挤到 1.3 米） */
interface CamColumn {
  x: number
  z: number
  r: number
  y0: number
  y1: number
}
const COLUMNS: CamColumn[] = []
export function addCamColumn(x: number, z: number, r: number, y0: number, y1: number): void {
  COLUMNS.push({ x, z, r, y0, y1 })
}
/**
 * 这一点是不是在登记的细柱上（它的碰撞圆柱的面上或里面）。镜头“从表面推开”的最近点查询跳过这些面——
 * 射线本来就穿过细柱，推开却还认它：镜头扫过竹桩时，离柱面不到 SKIN 被一下推开 0.4 米，中心一进圆柱又不推了，
 * 一帧挪 0.2–0.6 米（墨猪一场 8 下，看着像掉了一帧）。跳过以后镜头平着穿过去，竹子照旧淡掉
 */
function onCamColumn(p: THREE.Vector3): boolean {
  for (const c of COLUMNS) {
    if (p.y < c.y0 - 0.05 || p.y > c.y1 + 0.05) continue
    const dx = p.x - c.x
    const dz = p.z - c.z
    const R = c.r + 0.05
    if (dx * dx + dz * dz <= R * R) return true
  }
  return false
}
/**
 * 登记的“栅”：on() 时，轴心在 z 线南边（x 在 [x0, x1] 里）往北看，镜头最多退到这条线（当作硬的遮挡；
 * 防穿的抬高会接着把镜头抬起来越过去）。离轴心不到 min 米的不算（人贴着线站时镜头照旧能进去一点，不缩到后脑勺）。
 * 墨猪战里砚堂前廊用它：镜头不退进廊下、不被檐柱切开
 */
interface CamFence {
  x0: number
  x1: number
  z: number
  min: number
  on: () => boolean
}
const FENCES: CamFence[] = []
export function addCamFence(f: CamFence): void {
  FENCES.push(f)
}

/** 视线比“相机→旅人”的连线抬高的角度（弧度）：旅人因此落在画面下三分之一 */
const TILT = 0.2
/** 环绕的轴心在脚底以上多高 */
const PIVOT_H = 1.3
const PITCH_MIN = -1.25
const PITCH_MAX = 0.62
const DEFAULT_PITCH = -0.13
const DEFAULT_DIST = 8.6
/** 镜头离任何表面至少这么远（近裁面 0.25，留出余量） */
const SKIN = 0.42
const MIN_DIST = 1.1
/** 被挡时自动抬高，最多抬到这个俯仰：再往上就成了俯拍地面、看不见地平线（宁可贴近一点） */
const LIFT_MIN = -0.72
/** 抬头看时，镜头放不下去的那部分仰角最多补到视线上这么多（再多旅人就整个出了画面） */
const LOOKUP_MAX = 0.32
/** 照玩家给的方向退不到这么远：在身边找个敞亮的方向（见 escape） */
const TIGHT = 1.7
/** 换方向至少要换来这么远（米）才值得 */
const ESCAPE_MIN = 2.4
/** 细的遮挡：射线穿过去不到这么厚就出来、左右平行偏开一点就打不着它——不躲它，淡掉 */
const THIN = 1.2
/** 细遮挡：左右平行射线在这几个偏移上找空当；两边空当加起来不超过 THIN_W 才算细 */
const THIN_LAT = [0.3, 0.6, 0.9]
const THIN_W = 1.35
/** 细遮挡离镜头不到这么远（米）就不淡了，照常拉到它前面：贴着镜头的一大块点阵不好看，拉近一两米也不碍事 */
const THIN_END = 2
/** 头顶有东西时，轴心至少压到它下面这么多 */
const CEIL_GAP = 0.38
/** 坡沿：按速度往前看多久（秒） */
const LOOKAHEAD = 0.45
/** 找出路时试的方向：偏航偏多少（弧度）× 俯仰偏多少（负 = 抬高，正 = 放低） */
const ESC_YAW = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.8, -1.8, 2.3, -2.3, 2.8, -2.8]
const ESC_PITCH = [0, -0.32, 0.26]

// —— 锁定 ——
/** 离人多远：小怪 5 米；Boss 按身高 9–12 米 */
const LOCK_DIST = 5
const LOCK_DIST_BIG = [9, 12] as const
/** 镜头的俯仰（负 = 镜头高、往下看）：小怪要看得见地上的炭线；Boss 放低一点，显得大 */
const LOCK_PITCH = -0.32
const LOCK_PITCH_BIG = -0.14
/**
 * 镜头偏在“目标→人”连线的一侧多少（弧度）：人不挡住目标。按“画面上人和目标至少隔开 LOCK_SEP”反算：
 * 偏 θ = α + asin(D·sinα / s)（D 镜头离人、s 人离目标），目标贴得越近偏得越多（侧着看），封顶 LOCK_SIDE_MAX
 */
const LOCK_SEP = 0.17
const LOCK_SEP_BIG = 0.08
const LOCK_SIDE = 0.15
const LOCK_SIDE_MAX = 0.8
/** 看向哪儿：从人的胸口往目标的锁定点走这么多 */
const LOCK_AIM = 0.5
const LOCK_AIM_BIG = 0.5
/** 偏航跟过去的弹簧（ω）与最快的角速度（弧度/秒） */
const LOCK_YAW_W = 6
const LOCK_YAW_MAX = 4
/** 锁上、解开时混合的时长（秒） */
const LOCK_BLEND = 0.45
/**
 * 锁定、入画改的镜头距离走一个弹簧（ω、最快的推拉速度 米/秒）：锁上是推近、解开是退回，换成个头不同的目标也是推拉过去。
 * 不能直接改 want——防穿的硬限制按 want 封顶，want 一变小镜头就一帧切过去（量过：从墨猪解开时 9 米一帧跳到 5 米）
 */
const LOCK_DIST_W = 4.5
const LOCK_DIST_VMAX = 6
/** 人的脚、头离画框下、上沿至少留多少（半个屏高的比例，即 NDC）；大块头的头顶离上沿 */
const LOCK_EDGE_FEET = 0.24
const LOCK_EDGE_HEAD = 0.12
const LOCK_EDGE_TOP = 0.1
/** 双框：框不下时最多再退远到这个倍数 */
const LOCK_FIT_MAX = 1.6
/** 锁定时背后退不开（贴墙）最多抬高多少（弧度，加在俯仰上） */
const LOCK_CROWD_LIFT = 0.45
/** 打着仗、大块头（墨猪、它的两半）挡在镜头和人之间时，镜头抬高这么多从它上面看 */
const BODY_LIFT = 0.28
// —— 入画（交战、没锁定）——
const ENGAGE_DIST = 0.86
const ENGAGE_TILT = 0.55
const ENGAGE_PITCH = -0.2
const ENGAGE_BLEND = 1.2
// —— 震屏 ——
/**
 * 一满格的震（trauma = 1）时三个方向的最大转角（弧度）；实际按 trauma² 缩。
 * 挨一下重的（0.55）在 1280 宽的画面上大约横向 6 像素——还是轻的，但看得出“一顿”（原来是一半，只有两三个像素，看不出来）
 */
const SHAKE_YAW = 0.026
const SHAKE_PITCH = 0.02
const SHAKE_ROLL = 0.012
/** trauma 每秒掉多少 */
const SHAKE_DECAY = 2.4

export class FollowCamera implements CameraRig {
  yaw = 0
  pitch = DEFAULT_PITCH
  distance = DEFAULT_DIST

  private g: Game
  private s: PlayerState
  private q = new Queries()
  private baseFov: number

  private pivot = new THREE.Vector3()
  private curDist = DEFAULT_DIST
  private softDist = DEFAULT_DIST
  /** softDist、curDist 的变化速度（米/秒）：弹簧的状态 */
  private softVel = 0
  private curVel = 0
  private distMul = 1
  private fovAdd = 0
  private lift = 0
  /** 最近一次着地（或攀爬、游泳）时脚的高度：跳起来时镜头以它为准 */
  private groundRef = 0
  /** 被挡时自动抬高的俯仰（弧度，正 = 镜头更高） */
  private autoLift = 0
  private liftVel = 0
  /** “帮忙”调俯仰的速度（弧度/秒）：弹簧的状态 */
  private pitchVel = 0
  private fovVel = 0
  /** 滑坡的程度（平滑 0..1）：视线往平里抬，看得见坡往哪儿去 */
  private slideK = 0
  private tiltMul = 1
  /** 抬头看时，镜头贴着地面放不下去的那部分仰角（弧度）：加到视线上，而不是把镜头拉到后脑勺 */
  private lookUp = 0
  private first = true
  /** 距玩家上一次自己转镜头过了多久 */
  private sinceLook = 10
  /** 背靠崖时建议转过去的偏航速度方向（弧度/秒的比例，0 = 不用转） */
  private wallSwing = 0
  /** 被逼得很近时镜头往肩膀一侧偏出去多少（米），以及偏向哪边（1 = 右肩） */
  private shoulder = 0
  private shoulderSide = 1
  private recenter = 0
  private recenterYaw = 0
  /** 窄处换的方向：相对玩家给定方向的偏航 / 俯仰偏移（平滑中的值），以及要去的目标（偏航记绝对值） */
  private escYaw = 0
  private escPitch = 0
  private escTgtYaw = 0
  private escTgtPitch = 0
  private escOn = false
  private escT = 0
  /** 目标方向能退多远（找的时候量的） */
  private escTgtD = 0
  /** 玩家给的方向已经空出来多久了 */
  private escClearT = 0
  private cands: { dy: number; dp: number; p2: number; ub: number; bonus: number }[] = []
  /** 头顶有东西时轴心的上限（世界 y），Infinity = 没有 */
  private ceil = Infinity
  /** 这一帧 rayHard 穿过了细的遮挡 */
  private thinHit = false
  /** 淡出细遮挡的程度（平滑） */
  private fade = 0

  // 跟随相机这一帧算出来的结果（过场混合时用）
  private fPos = new THREE.Vector3()
  private fQuat = new THREE.Quaternion()
  private fFov = 52

  // 过场接管
  private ov: View | null = null
  /** 混合进度 0..1 */
  private ovT = 1
  private ovDur = 0
  /** 混合的起点（发起混合那一刻镜头的实际位置） */
  private bPos = new THREE.Vector3()
  private bQuat = new THREE.Quaternion()
  private bFov = 52
  private blending = false

  private back = new THREE.Vector3()
  private v1 = new THREE.Vector3()
  private org = new THREE.Vector3()
  private v2 = new THREE.Vector3()
  private v3 = new THREE.Vector3()
  private euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private mat = new THREE.Matrix4()
  private q1 = new THREE.Quaternion()

  // —— 锁定 ——
  readonly lock: LockOn
  /** 锁定的混合 0..1（linear，用的时候过一遍 smootherstep）、偏在连线哪一侧（±1） */
  private lockT = 0
  private lockSide = 1
  private lockYawVel = 0
  /** 双框：框不下时的退远倍数（平滑） */
  private lockFit = 1
  /** 锁着大块头时带叶景物挖宽的程度（见 U.uCamFadeWide） */
  private wide = 0
  /** 最近一个锁定目标的镜头距离（解开以后混回去时还用它，不突然换成小怪的 5 米） */
  private lockDistLast = LOCK_DIST
  /** 锁定、入画对镜头距离的改动（米，相对平时）与它的速度：弹簧的状态。不打仗时恒为 0 */
  private combDist = 0
  private combDistV = 0
  /** 看向的点（弹簧平滑：换目标时视线是推过去的，不是跳过去的）与它的速度 */
  private aimS = new THREE.Vector3()
  private aimV = new THREE.Vector3()
  private aimInit = false
  /** 上一次在用的目标（换目标时偏开的那一侧重新定） */
  private lockLast: Combatant | null = null
  /** 入画（交战）的混合 0..1（linear） */
  private engT = 0
  // —— 震屏 ——
  private trauma = 0
  private shakeT = 0
  private shakeQ = new THREE.Quaternion()
  private shakeE = new THREE.Euler(0, 0, 0, 'YXZ')

  constructor(g: Game, state: PlayerState) {
    this.g = g
    this.s = state
    this.baseFov = g.camera.fov
    this.fFov = this.baseFov
    // 登记的细柱不参与“从表面推开”（见 onCamColumn）
    this.q.cpSkip = onCamColumn
    this.lock = new LockOn(g, state)
    const ev = g.events
    // 震屏只给重击：主角打中、挨了重的一下；坠落地；伞被打翻；Boss 换阶段
    ev.on('combat:hit', (e) => {
      if (!e.heavy || (e.outcome !== 'hit' && e.outcome !== 'guarded' && e.outcome !== 'parried')) return
      if (e.target === 'player') this.shake(e.outcome === 'hit' ? 0.55 : 0.35)
      else if (e.attacker === 'player') this.shake(0.4)
    })
    ev.on('combat:plunge', (e) => this.shake(0.3 + 0.4 * saturate((Number.isFinite(e.height) ? e.height : 0) / 8)))
    ev.on('combat:guard', (e) => e.broken && this.shake(0.45))
    ev.on('boss:phase', () => this.shake(0.6))
    debugExt('camLock', () => this.lockInfo())
    debugExt('camFocus', (id: string | null) => {
      const c = id ? (g.combat?.list.find((o) => o.id === id) ?? null) : null
      this.focus(c)
      return this.lockInfo()
    })
    debugExt('camShake', (a: number) => {
      this.shake(a)
      return this.trauma
    })
  }

  /** 锁定某个参战者（null 解开）。平时由锁定键（R、中键、R3）经 lock.ts 决定；Boss 的过场之类也可以直接给 */
  focus(target: Combatant | null): void {
    this.lock.set(target, 'focus')
  }

  /** 震一下：amount 0..1（叠加，封顶 1），只转不移 */
  shake(amount: number): void {
    if (!(amount > 0)) return
    this.trauma = Math.min(1, this.trauma + amount)
  }

  /** 调试 / 测试 / 界面：锁定的状态 */
  lockInfo(): { target: string | null; k: number; visible: boolean; hiddenT: number; switches: number; lastRelease: string; engaged: number; trauma: number } {
    const l = this.lock
    return {
      target: l.target?.id ?? null,
      k: smootherstep(0, 1, this.lockT),
      visible: l.visible,
      hiddenT: l.hiddenT,
      switches: l.switches,
      lastRelease: l.lastRelease,
      engaged: smootherstep(0, 1, this.engT),
      trauma: this.trauma,
    }
  }

  snap(): void {
    this.first = true
  }

  override(view: View | null, blendSeconds = 0, from?: View): void {
    const cam = this.g.camera
    if (from) {
      // 先一刀切到 from，再从那里混过去（研色时旅人挪到研石前：切镜头的那一下看不出他挪了一步）
      this.bPos.copy(from.pos)
      this.mat.lookAt(from.pos, from.target, THREE.Object3D.DEFAULT_UP)
      this.bQuat.setFromRotationMatrix(this.mat)
      this.bFov = from.fov ?? this.baseFov
    } else {
      // 从镜头此刻的实际位置出发，混合到新的目标（另一个机位，或交还给跟随相机）
      this.bPos.copy(cam.position)
      this.bQuat.copy(cam.quaternion)
      this.bFov = cam.fov
    }
    this.ov = view
    this.ovDur = blendSeconds
    this.ovT = blendSeconds > 0 ? 0 : 1
    this.blending = blendSeconds > 0
    if (!view && blendSeconds <= 0) this.first = true
  }

  get overriding(): boolean {
    return this.ov !== null
  }

  update(dt: number): void {
    const cam = this.g.camera
    const live = !this.ov
    // 被接管时跟随相机照常在底下运转，交还时才能平滑地混回来
    this.follow(dt, live)

    let pos = this.fPos
    let quat = this.fQuat
    let fov = this.fFov
    if (this.ov) {
      this.mat.lookAt(this.ov.pos, this.ov.target, THREE.Object3D.DEFAULT_UP)
      quat = this.q1.setFromRotationMatrix(this.mat)
      pos = this.ov.pos
      fov = this.ov.fov ?? this.baseFov
    }
    if (this.blending) {
      this.ovT = Math.min(1, this.ovT + dt / this.ovDur)
      // 五次缓动：起止的速度和加速度都是零，镜头像被人稳稳地推过去
      const k = smootherstep(0, 1, this.ovT)
      cam.position.lerpVectors(this.bPos, pos, k)
      cam.quaternion.slerpQuaternions(this.bQuat, quat, k)
      fov = lerp(this.bFov, fov, k)
      if (this.ovT >= 1) this.blending = false
    } else {
      cam.position.copy(pos)
      cam.quaternion.copy(quat)
    }
    this.applyShake(cam)
    if (Math.abs(cam.fov - fov) > 1e-3) {
      cam.fov = fov
      cam.updateProjectionMatrix()
    }
    cam.updateMatrixWorld()
  }

  /**
   * 震屏：按真实时间（g.pace.realDt）走——顿的时候人和镜头的位置都停着，只有这一下抖照样走。
   * 只转不移：三个方向的转角是几条不成整数比的正弦叠起来的（确定的，harness 里每次一样），按 trauma² 缩放。
   */
  private applyShake(cam: THREE.PerspectiveCamera): void {
    const rdt = this.g.pace.realDt
    if (this.trauma <= 0) {
      this.shakeT = 0
      return
    }
    this.shakeT += rdt
    const k = this.trauma * this.trauma
    this.trauma = Math.max(0, this.trauma - rdt * SHAKE_DECAY)
    const t = this.shakeT
    // 一下重的：先是一顿（低频，大），再是余震（高一点，小）
    const n = (a: number, b: number, c: number) => Math.sin(t * a + c) * 0.65 + Math.sin(t * b + c * 1.7) * 0.35
    this.shakeE.set(SHAKE_PITCH * k * n(53, 97, 0.4), SHAKE_YAW * k * n(61, 89, 1.9), SHAKE_ROLL * k * n(47, 113, 3.1), 'YXZ')
    this.shakeQ.setFromEuler(this.shakeE)
    cam.quaternion.multiply(this.shakeQ)
  }

  /** 环绕方向（从轴心指向镜头的单位向量） */
  /**
   * 打着仗时，有没有大块头的疵（按一个球：身高的一半、身子半径里大的那个）挡在轴心 pv 往 dir 退 dist 米这一段上。
   * 按没抬高的方向判断：抬上去以后还照原来的方向算，就不会一抬一落地来回晃
   */
  private bodyBlocks(pv: THREE.Vector3, dir: THREE.Vector3, dist: number): boolean {
    const cb = this.g.combat
    if (!cb || !cb.engaged) return false
    for (const c of cb.list) {
      if (c.faction !== 'blight' || !isBig(c) || !c.vulnerable()) continue
      const r = Math.max(c.radius, c.height * 0.5) * 1.05
      const cx = c.pos.x - pv.x
      const cy = c.pos.y + c.height * 0.5 - pv.y
      const cz = c.pos.z - pv.z
      const t = cx * dir.x + cy * dir.y + cz * dir.z
      if (t < 0.3 || t > dist + r) continue
      const ex = cx - dir.x * t
      const ey = cy - dir.y * t
      const ez = cz - dir.z * t
      if (ex * ex + ey * ey + ez * ez < r * r) return true
    }
    return false
  }

  private dirFor(yaw: number, pitch: number, out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(pitch)
    return out.set(Math.sin(yaw) * cp, -Math.sin(pitch), Math.cos(yaw) * cp)
  }

  /** 跟随相机本体：算出 fPos / fQuat / fFov。 */
  private follow(dt: number, live: boolean): void {
    const s = this.s
    this.fences.length = 0
    for (const f of FENCES) if (f.on()) this.fences.push(f)
    const input = this.g.input
    const p = s.position
    const m = s.move

    // —— 锁定：按键、甩镜头换目标、自动解锁都在 lock.ts；过场里（镜头被接管、interact.busy）不管按键、不计时 ——
    const lk = this.lock
    const busy = !!this.g.interact?.busy
    const inputOn = live && !busy
    const climbing0 = m === 'climb' || m === 'mantle'
    // 锁着（且不在攀爬）：鼠标、右摇杆不转镜头，横向的那一份只用来“甩”
    const held = lk.target !== null && !climbing0
    const rawLx = inputOn ? input.look.x : 0
    // 锁定键：先问锁定（它决定这一帧按不按锁定摆）；没锁上的话照旧是回正——回正放到下面转镜头之后再记，
    // 和原来的先后一样（同一帧里鼠标在动时，原来是先被转镜头清掉、再记上回正；先后一换，不打仗时的镜头就不逐位相同了）
    let recenterNow = false
    if (live && input.pressed('recenter')) {
      if (busy || !lk.press(this.g.camera)) recenterNow = true
      else this.recenter = 0
    }
    const tgt = lk.update(this.g.pace.realDt, held ? rawLx : 0, this.g.camera, inputOn)
    /** 按锁定摆镜头（攀爬、翻沿时不：锁定的镜头会转进岩壁里） */
    const framing = tgt !== null && !climbing0
    this.lockT = this.first ? (framing ? 1 : 0) : clamp(this.lockT + (framing ? dt : -dt) / LOCK_BLEND, 0, 1)
    const lockK = smootherstep(0, 1, this.lockT)
    const engaged = !!this.g.combat?.engaged
    this.engT = this.first ? (engaged ? 1 : 0) : clamp(this.engT + (engaged ? dt : -dt) / ENGAGE_BLEND, 0, 1)
    /** 入画（交战、没锁定）的程度 */
    const engK = smootherstep(0, 1, this.engT) * (1 - lockK)
    const defPitch = lerp(DEFAULT_PITCH, ENGAGE_PITCH, engK)
    if (!framing) {
      this.lockYawVel = 0
      // 解开以后再锁同一只：重新按镜头此刻在哪一侧来偏
      if (!tgt) this.lockLast = null
    }

    // —— 玩家转镜头：原样照办，不加平滑 ——
    const lx = live && !framing ? input.look.x : 0
    const ly = live && !framing ? input.look.y : 0
    if (lx !== 0 || ly !== 0) {
      this.yaw -= lx
      this.pitch += ly
      this.sinceLook = 0
      this.recenter = 0
    } else this.sinceLook += dt
    if (recenterNow) {
      this.recenter = 0.6
      this.recenterYaw = m === 'climb' ? Math.atan2(s.climbNormal.x, s.climbNormal.z) : s.yaw
    }

    // —— 悄悄帮忙 ——
    const sp = s.speed
    // 俯仰的“帮忙”都走一个弹簧（pitchWant / pitchRate），起步、换目标时视线的转动是连续的
    let pitchWant = this.pitch
    let pitchRate = 0
    // 离地多高（滑翔时按它低头、放宽视角）
    const w0 = this.g.world
    const hag = Math.max(0, p.y - Math.max(w0.heightAt(p.x, p.z), w0.waterLevelAt(p.x, p.z)))
    if (framing) {
      // 锁定：偏航绕到“目标→人”的连线后面、偏开一侧；俯仰按目标的个头
      const T = tgt.pos
      const dx = p.x - T.x
      const dz = p.z - T.z
      const dl = Math.hypot(dx, dz)
      const base = dl > 1e-3 ? Math.atan2(dx, dz) : this.yaw
      if (tgt !== this.lockLast) {
        // 新目标：偏在镜头此刻已经在的那一侧（转得少）
        this.lockSide = angleDelta(base, this.yaw) >= 0 ? 1 : -1
        this.lockLast = tgt
      }
      const big = isBig(tgt)
      const sep = big ? LOCK_SEP_BIG : LOCK_SEP
      const side = clamp(sep + Math.asin(Math.min(1, (this.lockDistance(tgt) * Math.sin(sep)) / Math.max(0.1, dl))), LOCK_SIDE, LOCK_SIDE_MAX)
      const want = base + this.lockSide * side
      // 贴得很近时连线的方向乱转：跟得慢一些
      const near = smoothstep(0.8, 2.6, dl)
      const x0 = angleDelta(want, this.yaw)
      const k = spring(x0, this.lockYawVel, 0, LOCK_YAW_W * (0.3 + 0.7 * near), dt)
      this.yaw += clamp(k.x - x0, -LOCK_YAW_MAX * dt, LOCK_YAW_MAX * dt)
      this.lockYawVel = clamp(k.v, -LOCK_YAW_MAX, LOCK_YAW_MAX)
      pitchWant = big ? LOCK_PITCH_BIG : LOCK_PITCH
      pitchRate = 1.6
      this.recenter = 0
    } else if (this.recenter > 0) {
      this.recenter -= dt
      this.yaw += angleDelta(this.yaw, this.recenterYaw) * (1 - Math.exp(-9 * dt))
      this.pitch = damp(this.pitch, defPitch, 9, dt)
      this.pitchVel = 0
    } else if (!this.first) {
      const idle = smoothstep(0.9, 2.2, this.sinceLook)
      if (idle > 0) {
        if (m === 'climb') {
          // 攀爬：转到正对岩壁，这样左右就是画面的左右，也看得见要往哪儿爬
          const want = Math.atan2(s.climbNormal.x, s.climbNormal.z)
          this.yaw += angleDelta(this.yaw, want) * (1 - Math.exp(-1.6 * idle * dt))
          pitchWant = 0.1
          pitchRate = 1.2 * idle
        } else if (this.wallSwing !== 0 && sp < 3 && (m === 'ground' || m === 'still' || m === 'swim')) {
          // 背后贴着崖、退不开：慢慢转到敞亮的一侧（侧着看人和崖），而不是贴着后脑勺或者俯拍地面
          this.yaw += this.wallSwing * 1.2 * idle * dt
        } else if (sp > 1.2 && (m === 'ground' || m === 'glide' || m === 'swim' || m === 'slide' || m === 'air')) {
          // 朝侧面走时，镜头慢慢转到身后；迎着镜头走时不动（sin 在正对和正背时都是零）
          const heading = Math.atan2(-s.velocity.x, -s.velocity.z)
          const d = angleDelta(this.yaw, heading)
          // 滑坡时转到身后快一点（要看的是往哪儿滑）
          const gain = m === 'glide' ? 1.5 : 0.85
          this.yaw += Math.sin(d) * Math.min(1, sp / 5) * gain * idle * dt
          // 俯仰：平地回到默认；下坡、下落时低头看落点，上坡时抬一点；
          // 滑翔：离地越高头低得越多（贴地 -0.3，60 米以上 -0.5），谷底才铺满画面，而不是半幅空天；
          // 滑坡：几乎平视（-0.15），看得见坡往哪儿去、坡脚是什么，而不是俯拍满屏的坡面
          let want = defPitch
          if (m === 'glide') want = -0.3 - 0.2 * smoothstep(6, 60, hag)
          else if (m === 'air') want = s.velocity.y < -6 ? -0.42 : this.pitch
          else if (m === 'slide') want = -0.15
          else want = defPitch + clamp(s.velocity.y / Math.max(sp, 3), -0.6, 0.6) * 0.32
          pitchWant = want
          pitchRate = (m === 'glide' || m === 'slide' ? 1.3 : 0.9) * idle
        } else if (sp < 1.2 && (m === 'ground' || m === 'still')) {
          // 站在高处（峰顶、崖沿、亭子）：前面的山谷远远低下去。默认的视线是平的，画面里大半是天，
          // 谷底落在画框以下——站定一会儿，镜头慢慢低下头来，地平线落到上三分之一，谷和湖进到画里
          const vp = this.vistaPitch(p.x, p.y + PIVOT_H, p.z)
          if (vp < this.pitch - 0.01) {
            pitchWant = vp
            pitchRate = 0.6 * idle
          }
        }
      }
    }
    if (pitchRate > 0 && this.sinceLook > 0) {
      // 一阶 damp 的速率 r 换成临界阻尼弹簧的 ω ≈ 2r（差不多同样快到位，但起步是缓的）
      const k = spring(this.pitch, this.pitchVel, pitchWant, 2 * pitchRate, dt)
      this.pitch = k.x
      this.pitchVel = k.v
    } else if (this.sinceLook === 0 || this.recenter > 0) this.pitchVel = 0
    else {
      this.pitchVel = damp(this.pitchVel, 0, 6, dt)
      this.pitch += this.pitchVel * dt
    }
    this.pitch = clamp(this.pitch, PITCH_MIN, PITCH_MAX)
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2
    else if (this.yaw < -Math.PI) this.yaw += Math.PI * 2

    // —— 轴心：水平紧跟，竖直慢半拍（但落后有上限，长距离下落、攀爬不会把人甩出画面）——
    const climbing = m === 'climb' || m === 'mantle'
    this.lift = damp(this.lift, climbing ? 0.5 : m === 'swim' ? 0.25 : 0, 2.5, dt)
    // 跳起来的时候镜头只跟三分之一（原地跳、跳过小沟时地平线几乎不动）；掉到起跳高度以下就照常跟
    if (m !== 'air' || this.first) this.groundRef = p.y
    const above = m === 'air' ? Math.max(0, p.y - this.groundRef) : 0
    const tx = p.x
    let ty = p.y - 0.65 * Math.min(above, 2.5) + PIVOT_H + this.lift
    const tz = p.z
    // 头顶有东西（桥面、檐、悬石）：轴心压到它下面，镜头从底下望进去，而不是在桥面上头隔着桥板看
    const bvh0 = this.g.world.collider
    this.ceil = Infinity
    if (bvh0) {
      this.q.bvh = bvh0
      const y0 = p.y + 0.5
      const reach = ty + CEIL_GAP + 0.3 - y0
      if (reach > 0 && this.q.raycast(p.x, y0, p.z, 0, 1, 0, reach, false)) {
        this.ceil = Math.max(p.y + 0.55, y0 + this.q.hitDist - CEIL_GAP)
        ty = Math.min(ty, this.ceil)
      }
    }
    const pv = this.pivot
    if (this.first) pv.set(tx, ty, tz)
    else {
      const kh = 1 - Math.exp(-20 * dt)
      pv.x += (tx - pv.x) * kh
      pv.z += (tz - pv.z) * kh
      const fast = m === 'air' || m === 'glide' || m === 'slide' || climbing
      pv.y += (ty - pv.y) * (1 - Math.exp(-(fast ? 9 : 6) * dt))
      const maxLag = 1.1
      if (pv.y < ty - maxLag) pv.y = ty - maxLag
      else if (pv.y > ty + maxLag) pv.y = ty + maxLag
      // 顶上的限制是硬的：不能慢半拍地留在桥板里
      if (pv.y > this.ceil) pv.y = this.ceil
      // 水平方向也设个上限（被传送、被弹开时不至于慢慢飘过去）
      const hx = tx - pv.x
      const hz = tz - pv.z
      const hl = Math.hypot(hx, hz)
      if (hl > 1.5) {
        pv.x = tx - (hx / hl) * 1.5
        pv.z = tz - (hz / hl) * 1.5
      }
    }

    // —— 距离与视角：冲刺、滑翔时略微拉开，速度感来自这里而不是晃动 ——
    let mul = 1
    let fovAdd = 0
    if (m === 'glide') {
      // 高处滑翔再放宽一点视角：谷更宽地铺开
      mul = 1.28
      fovAdd = 6 + 4 * saturate((sp - 10) / 5) + 5 * smoothstep(10, 70, hag)
    } else if (m === 'slide') {
      // 滑坡：退远一点半（坡脚、要滑到哪儿进到画里），视角略放宽
      mul = 1.18
      fovAdd = 4
    } else if (climbing) mul = 1.22
    else if (m === 'air' && s.velocity.y < -12) {
      mul = 1.15
      fovAdd = 4
    } else if (s.sprinting && m === 'ground') {
      mul = 1.08
      fovAdd = 4.5
    } else if (m === 'swim') mul = 0.95
    this.distMul = this.first ? mul : damp(this.distMul, mul, 2.2, dt)
    if (this.first) {
      this.fovAdd = fovAdd
      this.fovVel = 0
    } else {
      const k = spring(this.fovAdd, this.fovVel, fovAdd, 4, dt)
      this.fovAdd = k.x
      this.fovVel = k.v
    }
    this.slideK = this.first ? (m === 'slide' ? 1 : 0) : damp(this.slideK, m === 'slide' ? 1 : 0, m === 'slide' ? 3 : 1.5, dt)
    this.tiltMul = this.first ? (climbing ? 0.45 : 1) : damp(this.tiltMul, climbing ? 0.45 : 1, 2, dt)
    // 入画：近一点；锁定：小怪 5 米、Boss 按身高 9–12 米（双框框不下时再退远一点，见下面的 lockFit）
    if (!tgt || !isBig(tgt)) this.lockFit = this.first ? 1 : damp(this.lockFit, 1, 1.5, dt)
    if (tgt) this.lockDistLast = this.lockDistance(tgt) * this.lockFit
    const want0 = this.distance * this.distMul
    // 改动量走弹簧（见 LOCK_DIST_W）；不打仗时目标是 0、状态也是 0，want 与原来逐位相同
    const combWant = lerp(want0 * lerp(1, ENGAGE_DIST, engK), this.lockDistLast, lockK) - want0
    if (this.first) {
      this.combDist = combWant
      this.combDistV = 0
    } else if (combWant !== 0 || this.combDist !== 0 || this.combDistV !== 0) {
      const k = spring(this.combDist, this.combDistV, combWant, LOCK_DIST_W, dt)
      this.combDist += clamp(k.x - this.combDist, -LOCK_DIST_VMAX * dt, LOCK_DIST_VMAX * dt)
      this.combDistV = clamp(k.v, -LOCK_DIST_VMAX, LOCK_DIST_VMAX)
      // 落定了就归零（回到平时的镜头时一点不差）
      if (combWant === 0 && Math.abs(this.combDist) < 1e-4 && Math.abs(this.combDistV) < 1e-3) this.combDist = this.combDistV = 0
    }
    const want = want0 + this.combDist
    /** 锁着（或者正在混过去）：escape 只抬高、拉近，不换向 */
    const lockedCam = lockK > 0 || framing

    let pitch = this.pitch
    /** 锁着、背后退不开的程度（0..1）：抬高镜头，构图时让出人的脚（见 lockAim） */
    let crowd = 0
    /** 镜头实际绕到的偏航（窄处会偏离玩家给的 this.yaw） */
    let yaw = this.yaw
    let cut = false

    // —— 防穿 ——
    const bvh = this.g.world.collider
    const q = this.q
    let hard = want
    let soft = want
    if (bvh) {
      q.bvh = bvh
      // 挡没挡住，从轴心和旅人真正的胸口两处看（轴心竖直方向慢半拍：滑下坡沿、跳下崖时，
      // 胸口已经被坡沿挡住了，轴心还高高地看得见——那时才拉近就是“一跳”）
      const org = this.org.set(pv.x, Math.min(pv.y, ty), pv.z)
      // 玩家给定的角度下，身后能退多远。退不开（背靠山坡、窄沟）：试着抬高镜头从上方越过去，
      // 哪个高度退得最远就慢慢转过去；空出来以后再慢慢落回玩家给定的角度
      this.dirFor(this.yaw, pitch, this.back)
      const baseP = this.clearDistance(pv, this.back, want)
      const baseC = org.y < pv.y - 0.05 ? Math.min(baseP, this.clearDistance(org, this.back, want)) : baseP
      // 往前看半秒：跑下坡沿、跳下崖时，胸口马上就要被身后的坡沿挡住——现在就开始抬高、拉近
      let ahead = want
      const vh = Math.hypot(s.velocity.x, s.velocity.z)
      // （滑坡时不往前看：一路都是同样的陡坡，往前看到的永远是“更深的坡里”，只会把镜头一直压在背上）
      if (vh > 2.5 && (m === 'ground' || m === 'air')) {
        const ax = org.x + s.velocity.x * LOOKAHEAD
        const az = org.z + s.velocity.z * LOOKAHEAD
        const ay = Math.max(org.y + Math.min(0, s.velocity.y) * LOOKAHEAD, this.g.world.heightAt(ax, az) + 0.9)
        ahead = this.clearDistance(this.v2.set(ax, ay, az), this.back, want)
      }
      const base = Math.min(baseC, ahead + 0.6)
      let liftWant = 0
      // 站着、走着的时候抬高有个限度（再高就成了俯拍地面）；滑坡、腾空、攀爬时可以抬得更高，好越过身后的陡坡
      const liftMin = m === 'ground' || m === 'still' || m === 'swim' ? LIFT_MIN : PITCH_MIN
      if (base < want * 0.7 && pitch > liftMin) {
        if (pitch > 0.05) {
          // 抬头看（镜头在轴心以下，碰到了身后的地）：找最低的、还能退开三米半的位置——镜头尽量贴着地，
          // 视线再往上补（见下面的 lookUp），而不是缩到后脑勺，也不是升回平视
          const need = Math.min(want * 0.9, 3.5)
          for (let p2 = pitch - 0.1; p2 >= Math.max(liftMin, -0.35); p2 -= 0.1) {
            if (this.clearFrom(pv, org, this.dirFor(this.yaw, p2, this.v3), want) >= need) {
              // 再二分出准确的边界：镜头贴着地面连续地滑，而不是一档一档地跳
              let lo = p2
              let hi = p2 + 0.1
              for (let k = 0; k < 4; k++) {
                const mid = (lo + hi) / 2
                if (this.clearFrom(pv, org, this.dirFor(this.yaw, mid, this.v3), want) >= need) lo = mid
                else hi = mid
              }
              liftWant = pitch - lo
              break
            }
          }
        }
        if (liftWant === 0) {
          // 每抬高一档要多换来 1.5 米才值得：背靠一堵高墙时抬到头顶也退不了几步，不如平视着贴近
          let best = base + 0.5
          for (let i = 1; i <= 4; i++) {
            const p2 = pitch + ((liftMin - pitch) * i) / 4
            const d2 = this.clearFrom(pv, org, this.dirFor(this.yaw, p2, this.v3), want) - 1.5 * i
            if (d2 > best) {
              best = d2
              liftWant = pitch - p2
            }
          }
        }
        // 锁着：背后退不开就抬高，从人的肩上往下看向目标（贴墙时拉近抬高）——
        // 不像平时那样嫌“抬了也退不了几步”：锁定时贴着后脑勺平视，人会挡住目标
        if (lockedCam) {
          crowd = smoothstep(want * 0.7, want * 0.3, base)
          liftWant = Math.max(liftWant, LOCK_CROWD_LIFT * lockK * crowd)
        }
      }
      if (this.bodyBlocks(pv, this.back, want)) liftWant = Math.max(liftWant, BODY_LIFT)
      if (this.first) {
        this.autoLift = liftWant
        this.liftVel = 0
      } else if (liftWant > this.autoLift && this.pitch > 0.05) {
        // 玩家自己抬头时（有意的输入）几乎立刻抬：镜头像贴着地面滑，而不是先缩到后脑勺再慢慢退出来
        this.autoLift = damp(this.autoLift, liftWant, 25, dt)
        this.liftVel = 0
      } else {
        // 自动的抬高、落回都用弹簧（起步不突兀）；坡沿将要挡住时抬得快一点（比拉近好看）
        const w = liftWant > this.autoLift ? (ahead < baseC - 1 ? 8 : 4.5) : 1.7
        const k = spring(this.autoLift, this.liftVel, liftWant, w, dt)
        this.autoLift = Math.max(0, k.x)
        this.liftVel = k.v
      }
      pitch = Math.max(PITCH_MIN, pitch - this.autoLift)
      // 硬限制只按轴心算（超过它镜头就进了山）；按胸口算的遮挡（坡沿挡住了人）是软限制，平顺地拉近。
      // 方向总按抬高以后的俯仰重算（以前抬高量小于 0.005 时不重算，抬高量衰减穿过那一刻镜头会跳一下）
      this.dirFor(this.yaw, pitch, this.back)
      hard = this.clearDistance(pv, this.back, want)
      let seen = org.y < pv.y - 0.05 ? Math.min(hard, this.clearDistance(org, this.back, want)) : hard

      // 窄处：照玩家给的方向退不开一米多——在身边找个敞亮的方向（转开、抬高、放低），转过去
      // 夹在水面和桥面之间也算退不开（镜头放不下）
      const cHere = this.squeezeLimit(pv, this.back, Math.min(hard, seen))
      this.escape(dt, pv, org, pitch, want, cHere, lockedCam)
      if (this.escYaw !== 0 || this.escPitch !== 0) {
        yaw = this.yaw + this.escYaw
        pitch = clamp(pitch + this.escPitch, PITCH_MIN, 0.45)
        this.dirFor(yaw, pitch, this.back)
        hard = this.clearDistance(pv, this.back, want)
        seen = org.y < pv.y - 0.05 ? Math.min(hard, this.clearDistance(org, this.back, want)) : hard
        // 转过去（或转回来）的路上要从身体里穿过、或者钻进桥板底下的夹缝（这一刻的方向放不下镜头）：
        // 别扫过去，直接切到要去的方向
        const tgtD = this.escOn ? this.escTgtD : cHere
        // （夹缝：squeezeLimit 收到底也放不下，当作退不开）
        let nowD = hard
        if (nowD >= MIN_DIST && nowD < TIGHT && this.squeezeLimit(pv, this.back, Math.min(hard, seen)) <= MIN_DIST + 0.05) nowD = 0
        if (nowD < MIN_DIST && tgtD >= Math.max(ESCAPE_MIN, nowD + 1)) {
          this.escYaw = this.escOn ? angleDelta(this.yaw, this.escTgtYaw) : 0
          this.escPitch = this.escOn ? this.escTgtPitch : 0
          yaw = this.yaw + this.escYaw
          pitch = clamp(this.pitch - this.autoLift + this.escPitch, PITCH_MIN, 0.45)
          this.dirFor(yaw, pitch, this.back)
          hard = this.clearDistance(pv, this.back, want)
          seen = org.y < pv.y - 0.05 ? Math.min(hard, this.clearDistance(org, this.back, want)) : hard
          cut = true
        }
      }
      // 退不开、抬高也没用：看看左右哪边敞亮（玩家不碰镜头时，慢慢转过去）
      this.wallSwing = 0
      if (seen < want * 0.45 && live && !lockedCam) {
        let bestD = seen * 1.6 + 1
        for (const da of [0.55, -0.55, 1.1, -1.1]) {
          const d2 = this.clearFrom(pv, org, this.dirFor(yaw + da, pitch, this.v3), want)
          if (d2 > bestD) {
            bestD = d2
            this.wallSwing = Math.sign(da)
          }
        }
      }
      // 两侧的“触须”提前感知将要挡上来的东西，让拉近在挡住之前就开始，而不是挡住的一瞬间才跳；
      // 往前看到的坡沿也算进来
      soft = Math.min(seen, ahead + 1.2)
      const cp = Math.cos(pitch)
      for (let i = 0; i < 2; i++) {
        const a = i === 0 ? 0.3 : -0.3
        const dir = this.v1.set(Math.sin(yaw + a) * cp, -Math.sin(pitch), Math.cos(yaw + a) * cp)
        const d = this.rayHard(pv.x, pv.y, pv.z, dir.x, dir.y, dir.z, want)
        soft = Math.min(soft, d + 2.5)
      }
      // 上下也各伸一根（檐口、桥面、坡顶从上下压进视线时，也提前开始拉）
      for (let i = 0; i < 2; i++) {
        const dir = this.dirFor(yaw, pitch + (i === 0 ? 0.13 : -0.13), this.v1)
        const d = this.rayHard(pv.x, pv.y, pv.z, dir.x, dir.y, dir.z, want)
        soft = Math.min(soft, d + 1.6)
      }
      // 夹缝：镜头被托在水面、地面以上，头顶又贴着桥面、檐底——那里放不下镜头，往里收到放得下的地方
      soft = Math.min(soft, this.squeezeLimit(pv, this.back, Math.min(hard, soft)))
    } else this.dirFor(yaw, pitch, this.back)
    const back = this.back
    if (this.first || cut) {
      this.softDist = soft
      this.curDist = Math.min(hard, soft)
      this.softVel = 0
      this.curVel = 0
    } else {
      // 拉近、退远都用临界阻尼弹簧（速度连续，不会一帧之内从静止变成全速——录像里那就是“一顿”）；
      // 拉近快（ω 9）、有速度上限（坡沿一下子挡住时不扑过去，往前看的那半秒已经提前开始拉了），退远慢（ω 2.2）
      const k = spring(this.softDist, this.softVel, soft, soft < this.softDist ? 9 : 2.2, dt)
      this.softVel = clamp(k.v, -7.5, 4)
      this.softDist = k.x
      const allowed = Math.min(hard, this.softDist)
      if (allowed < this.curDist) {
        // 硬限制（再退就进山了）：马上到位
        this.curVel = allowed < this.curDist - 0.02 ? Math.min(0, this.softVel) : this.softVel
        this.curDist = allowed
      } else {
        const c = spring(this.curDist, this.curVel, allowed, allowed < this.softDist - 0.01 ? 2 : 12, dt)
        this.curVel = clamp(c.v, -7.5, 4)
        this.curDist = Math.min(c.x, allowed)
      }
    }
    // 很近的地方也只能退到挡住的地方为止：宁可贴近旅人，也不钻进山里
    this.curDist = Math.max(Math.min(MIN_DIST, hard), this.curDist)
    const pos = this.fPos.copy(pv).addScaledVector(back, this.curDist)

    // 越肩：被逼到三米以内（背靠崖、窄缝），镜头往一侧肩膀外让开半米多，视线方向不变（朝向按让开之前算）——
    // 人落到画面一侧，另一半画面留给前面的路，而不是满屏后背
    // 偏出去的角度不超过 20° 左右（贴得越近偏得越少），人留在画面左（右）三分之一处，不被切掉
    const shWant = (1 - smoothstep(1.2, 2.8, this.curDist)) * Math.min(0.6, 0.36 * this.curDist)
    const rx = Math.cos(yaw)
    const rz = -Math.sin(yaw)
    if (bvh && shWant > 0.01) {
      const room = (side: number) =>
        q.raycast(pos.x, pos.y, pos.z, rx * side, 0, rz * side, shWant + SKIN, false) ? Math.max(0, q.hitDist - SKIN) : shWant
      let r = room(this.shoulderSide)
      if (r < shWant * 0.5 && this.shoulder < 0.05) {
        const o = room(-this.shoulderSide)
        if (o > r) {
          this.shoulderSide = -this.shoulderSide
          r = o
        }
      }
      const tgt = Math.min(shWant, r)
      this.shoulder = this.first || tgt < this.shoulder ? tgt : damp(this.shoulder, tgt, 4, dt)
    } else this.shoulder = this.first ? 0 : damp(this.shoulder, 0, 4, dt)
    const shx = rx * this.shoulder * this.shoulderSide
    const shz = rz * this.shoulder * this.shoulderSide
    pos.x += shx
    pos.z += shz

    if (bvh) {
      // 从任何表面推开 SKIN（射线贴着坡面擦过去时，沿射线留的余量并不等于离坡面的距离）
      for (let i = 0; i < 3; i++) {
        if (!q.closest(pos, SKIN) || q.cpDist < 0) break
        pos.addScaledVector(q.cpDir, SKIN - q.cpDist + 0.005)
      }
    }
    // 兜底：不低于地形、不沉到水面以下
    const w = this.g.world
    const floor = Math.max(w.heightAt(pos.x, pos.z), w.waterLevelAt(pos.x, pos.z)) + 0.35
    if (pos.y < floor) pos.y = floor
    if (bvh) {
      // 推完以后，轴心到镜头之间仍然不能有遮挡（细的柱子、树干不算：它们被淡掉）
      const dx = pos.x - pv.x
      const dy = pos.y - pv.y
      const dz = pos.z - pv.z
      const dl = Math.hypot(dx, dy, dz)
      if (dl > 1e-3) {
        // 细不细按镜头想退到的距离判断（与 clearDistance 一致），而不是按此刻被拉近后的距离
        const h = this.rayHard(pv.x, pv.y, pv.z, dx / dl, dy / dl, dz / dl, dl, Math.max(dl, want))
        if (h < dl) {
          // 拉到遮挡前面，留出 SKIN；擦着棱角时沿射线的余量不等于离表面的距离，再从表面推开一次
          const k = Math.max(0.2, h - SKIN) / dl
          pos.set(pv.x + dx * k, pv.y + dy * k, pv.z + dz * k)
          for (let i = 0; i < 2; i++) {
            if (!q.closest(pos, SKIN) || q.cpDist < 0) break
            pos.addScaledVector(q.cpDir, SKIN - q.cpDist + 0.005)
          }
        }
      }
      // 最后一道保险：凹角里（屋檐下、梁和檐之间）推来推去也离表面不到近裁面那么远——
      // 沿着轴心方向一点点往回收，收到离表面够 0.3 米的地方（宁可近一点，也不能看见东西的里面）
      if (q.closest(pos, 0.27) && q.cpDist >= 0) {
        const sx = pos.x
        const sy = pos.y
        const sz = pos.z
        let ok = false
        for (let k = 1; k <= 6 && !ok; k++) {
          // 最多收到离轴心 1 米（再近就进了人身里，那比贴着表面还糟）
          const f = 1 - (k / 6) * Math.max(0, 1 - 1 / Math.max(1, Math.hypot(sx - pv.x, sy - pv.y, sz - pv.z)))
          pos.set(pv.x + (sx - pv.x) * f, pv.y + (sy - pv.y) * f, pv.z + (sz - pv.z) * f)
          ok = !q.closest(pos, 0.3)
        }
        if (!ok) pos.set(sx, sy, sz)
      }
    }
    // 细的遮挡挡在“镜头—旅人”之间：淡掉它（材质按 U.uCamFade 在这一段里挖点阵）。过场时不淡
    let fadeWant = 0
    if (bvh && live) {
      this.thinHit = false
      // 从胸口、斗笠、膝头各看一眼镜头（柱子只挡住半个人时也淡），再从胸口左右各偏一点平行地看
      // （柱子还没挡上就开始淡，转镜头时它扫过来，已经是淡的）
      const lx = Math.cos(yaw) * 0.45
      const lz = -Math.sin(yaw) * 0.45
      for (let i = 0; i < 5 && !this.thinHit; i++) {
        const oy = i === 1 ? 1.55 : i === 2 ? 0.4 : 1.0
        const sx = i === 3 ? lx : i === 4 ? -lx : 0
        const sz = i === 3 ? lz : i === 4 ? -lz : 0
        const dx = pos.x - p.x
        const dy = pos.y - (p.y + oy)
        const dz = pos.z - p.z
        const dl = Math.hypot(dx, dy, dz)
        if (dl > 0.8) this.rayHard(p.x + sx, p.y + oy, p.z + sz, dx / dl, dy / dl, dz / dl, dl)
      }
      fadeWant = this.thinHit ? 1 : 0
    }
    this.fade = this.first ? fadeWant : damp(this.fade, fadeWant, fadeWant > this.fade ? 30 : 3, dt)
    U.uCamFade.value.set(p.x, p.y + 0.95, p.z, this.fade < 0.01 ? 0 : this.fade)
    // 锁着大块头时镜头常退到场外的竹林里（墨猪场西北角的竹径、砚外一圈），叶团不在碰撞体里，
    // 上面的细遮挡射线打不着——整屏是竹叶，看不见它起的炭线。锁着大块头时把带叶景物的这一段挖宽（过场时不挖）
    // 墨猪战里（栅开着）不锁也挖宽——竹桩一丛对镜头是细的，镜头会停在竹丛后面
    const wideWant = live ? Math.max(tgt && isBig(tgt) ? lockK : 0, this.fences.length > 0 ? 1 : 0) : 0
    this.wide = this.first ? wideWant : damp(this.wide, wideWant, 4, dt)
    U.uCamFadeWide.value = this.wide < 0.01 ? 0 : this.wide

    // —— 朝向：环绕方向再抬高一个固定角度 ——
    // 镜头的实际方向（推开后可能偏了一点）决定俯仰和偏航，旅人才始终在画面里的同一处
    const ax = pos.x - shx - pv.x
    const ay = pos.y - pv.y
    const az = pos.z - shz - pv.z
    const al = Math.hypot(ax, ay, az)
    const yawA = al > 1e-3 ? Math.atan2(ax, az) : this.yaw
    const pitchA = al > 1e-3 ? -Math.asin(clamp(ay / al, -1, 1)) : pitch
    // 相机被迫贴得很近时（背后是墙、坡），不再把人放在下三分之一（那样只剩头顶和斗笠），
    // 而是瞄向人的腰（轴心以下约半米），整个人落在画面中间
    // （smoothstep 而不是线性夹取：拉近穿过 4.5 米那一刻，视线的转动不会突然换速度）
    const close = smoothstep(1.5, 4.5, al)
    // 腰在轴心以下多少：平常 0.5 米；头顶有东西、轴心被压低时（桥下、檐下）少一些，甚至要往上瞄
    const waist = clamp(pv.y - (p.y + 0.8), -0.4, 0.5)
    const aimDown = (1 - close) * Math.atan2(waist * Math.cos(pitchA), Math.max(al, 0.5))
    // 抬头看：玩家要的仰角，镜头因为贴着地面、被抬高而给不了的那部分，加到视线上（人可以落到画面底边）。
    // 否则镜头一路被压到后脑勺，满屏是斗笠，还是看不见瀑布顶
    const lookWant = clamp(Math.max(0, this.pitch) - Math.max(0, pitchA), 0, LOOKUP_MAX)
    this.lookUp = this.first ? lookWant : damp(this.lookUp, lookWant, 8, dt)
    // 玩家自己抬头时不再往腰上瞄（他要看的是上面）
    const aim = aimDown * (1 - this.lookUp / LOOKUP_MAX) * (1 - saturate(this.pitch / 0.3))
    // 视线比“看向轴心”高出的总量不能超过半个竖直视场减一点余量，否则旅人整个掉出画面底边
    const halfV = THREE.MathUtils.degToRad(this.baseFov + this.fovAdd) / 2
    let over = TILT * this.tiltMul * close * lerp(1, ENGAGE_TILT, engK) - aim + this.lookUp
    // 滑坡：镜头被身后的陡坡抬得很高时，视线别跟着俯下去——往平里抬（目标 -0.22），人落到画面下部，
    // 坡脚、要滑到的地方在画面中间（受下面的上限约束，人不出画）
    // （抬视线最多抬到人离画面下沿还有 0.22 弧度：人在动，轴心又慢半拍，贴着下沿容易出画）
    if (this.slideK > 0.001) over = Math.max(over, Math.min(over + this.slideK * Math.max(0, -0.22 - (pitchA + over)), halfV - 0.22))
    over = Math.min(over, halfV - 0.12)
    let viewPitch = pitchA + over
    let viewYaw = yawA
    this.lockCrowd = this.first ? crowd : damp(this.lockCrowd, crowd, crowd > this.lockCrowd ? 6 : 1.5, dt)
    if (lockK > 0) {
      // 锁定：看向人和目标之间，混进来
      const l = this.lockAim(dt, pos, tgt && framing ? tgt : null, halfV)
      viewPitch += (l.pitch - viewPitch) * lockK
      viewYaw += angleDelta(viewYaw, l.yaw) * lockK
    } else this.aimInit = false
    this.euler.set(viewPitch, viewYaw, 0, 'YXZ')
    this.fQuat.setFromEuler(this.euler)
    this.fFov = this.baseFov + this.fovAdd
    this.first = false
  }

  /** 锁定时镜头离人多远：小怪 5 米；大块头按身高 9–12 米 */
  private lockDistance(c: Combatant): number {
    if (!isBig(c)) return LOCK_DIST
    return lerp(LOCK_DIST_BIG[0], LOCK_DIST_BIG[1], saturate((c.height - 3) / 6))
  }

  private lockOut = { yaw: 0, pitch: 0 }
  private lockPt = new THREE.Vector3()
  private lockCrowd = 0

  /**
   * 锁定的视线：从镜头（已经摆好的 pos）看向“人的胸口 → 目标锁定点”之间的一点（弹簧平滑，换目标时是推过去的）；
   * 人的脚、头不出画框（脚离下沿至少 LOCK_EDGE_FEET）；大块头的头顶也要在画里——两头顾不过来就让脚，
   * 同时把 lockFit 调大（镜头退远），直到框得下（双框）。tgt 为 null（解开后正在混回去）时看向最后那一点。
   */
  private lockAim(dt: number, pos: THREE.Vector3, tgt: Combatant | null, halfV: number): { yaw: number; pitch: number } {
    const p = this.s.position
    const out = this.lockOut
    if (tgt) {
      const big = isBig(tgt)
      const w = big ? LOCK_AIM_BIG : LOCK_AIM
      const L = lockPointOf(tgt, this.lockPt)
      const cx = p.x
      const cy = p.y + 1.15
      const cz = p.z
      const ax = cx + (L.x - cx) * w
      const ay = cy + (L.y - cy) * w
      const az = cz + (L.z - cz) * w
      if (!this.aimInit || this.first) {
        this.aimS.set(ax, ay, az)
        this.aimV.set(0, 0, 0)
        this.aimInit = true
      } else {
        const a = this.aimS
        const v = this.aimV
        let k = spring(a.x, v.x, ax, 7, dt)
        a.x = k.x
        v.x = k.v
        k = spring(a.y, v.y, ay, 7, dt)
        a.y = k.x
        v.y = k.v
        k = spring(a.z, v.z, az, 7, dt)
        a.z = k.x
        v.z = k.v
      }
    }
    const A = this.aimS
    const ax = pos.x - A.x
    const az = pos.z - A.z
    let yaw = Math.atan2(ax, az)
    // 人也不能出左右的画框（先定偏航：下面的上下按定下来的偏航算）
    const halfH = Math.atan(Math.tan(halfV) * this.g.camera.aspect)
    const yawP = Math.atan2(pos.x - p.x, pos.z - p.z)
    const dy = angleDelta(yawP, yaw)
    const lim = Math.max(0.1, halfH - 0.16)
    if (dy > lim) yaw = yawP + lim
    else if (dy < -lim) yaw = yawP - lim
    // 画面上的高低按“沿视线方向的深度”算，不按水平距离：人偏在画面一侧时深度比水平距离短，
    // 按水平距离算会把脚算高（在山坡上量到过脚出了下沿，NDC −1.02）。余量按屏高的比例给（tan 空间）
    const fx = -Math.sin(yaw)
    const fz = -Math.cos(yaw)
    const depth = (x: number, z: number): number => Math.max(0.3, (x - pos.x) * fx + (z - pos.z) * fz)
    let pitch = Math.atan2(A.y - pos.y, depth(A.x, A.z))
    const tv = Math.tan(halfV)
    const dP = depth(p.x, p.z)
    // 贴墙抬高时让出脚（看到膝上就行），视线能往前抬，目标进得了画
    const feet = Math.atan2(p.y + 0.05 + 0.85 * this.lockCrowd - pos.y, dP)
    const head = Math.atan2(p.y + 1.75 - pos.y, dP)
    let lo = head - Math.atan(tv * (1 - LOCK_EDGE_HEAD))
    const hi = feet + Math.atan(tv * (1 - LOCK_EDGE_FEET))
    if (tgt && isBig(tgt)) {
      // 双框：大块头的头顶也要在画里
      lo = Math.max(lo, Math.atan2(tgt.pos.y + tgt.height - pos.y, depth(tgt.pos.x, tgt.pos.z)) - Math.atan(tv * (1 - LOCK_EDGE_TOP)))
      // 框不下：慢慢退远；宽裕了再慢慢回来（留一点余量，免得来回拉）
      if (lo > hi) this.lockFit = Math.min(LOCK_FIT_MAX, this.lockFit + (lo - hi) * 3 * dt)
      else if (lo < hi - 0.1) this.lockFit = Math.max(1, this.lockFit - 0.12 * dt)
    }
    pitch = lo > hi ? hi : clamp(pitch, lo, hi)
    out.yaw = yaw
    out.pitch = pitch
    return out
  }

  /**
   * 站在 (x,y,z) 朝镜头的方向看出去，地面在中远处（80–320 米）低下去多少；低得多时返回一个往下看的俯仰，
   * 否则返回默认俯仰。只用高度图（便宜）。
   */
  private vistaPitch(x: number, y: number, z: number): number {
    const w = this.g.world
    const fx = -Math.sin(this.yaw)
    const fz = -Math.cos(this.yaw)
    let sum = 0
    for (let i = 0; i < 4; i++) {
      const d = 80 * Math.pow(1.6, i)
      const h = Math.max(w.heightAt(x + fx * d, z + fz * d), w.waterLevelAt(x + fx * d, z + fz * d))
      sum += Math.atan2(y - h, d)
    }
    const drop = sum / 4
    // 视线（镜头俯仰 + TILT）要让这一圈地面落进画框的下半部；但最多低到地平线还留在画面上部四分之一处
    const view = Math.max(-0.22, Math.min(DEFAULT_PITCH + TILT, 0.32 - drop))
    return view - TILT
  }

  /** 从轴心和另一个原点（旅人真正的胸口）各量一次，取近的 */
  private clearFrom(pivot: THREE.Vector3, org: THREE.Vector3, back: THREE.Vector3, want: number): number {
    const a = this.clearDistance(pivot, back, want)
    if (org.y > pivot.y - 0.05) return a
    return Math.min(a, this.clearDistance(org, back, want))
  }

  /**
   * 镜头沿 back 方向最远能退到哪里而不碰到东西：中心一条射线加四角各一条（相当于扫一个小方块），
   * 取最近的命中再留出余量。
   */
  private clearDistance(pivot: THREE.Vector3, back: THREE.Vector3, want: number): number {
    const q = this.q
    const far = want + SKIN
    let best = this.rayHard(pivot.x, pivot.y, pivot.z, back.x, back.y, back.z, far, want)
    // 垂直于视线的两个方向
    const right = this.v1.set(back.z, 0, -back.x)
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0)
    right.normalize()
    const up = this.v2.crossVectors(back, right).normalize()
    const e = 0.3
    for (let i = 0; i < 4; i++) {
      const sx = i % 2 === 0 ? e : -e
      const sy = i < 2 ? e : -e
      // 四角的射线从轴心稍微偏开一点出发，朝着镜头周围的四个角
      const ox = pivot.x + right.x * sx * 0.4 + up.x * sy * 0.4
      const oy = pivot.y + right.y * sx * 0.4 + up.y * sy * 0.4
      const oz = pivot.z + right.z * sx * 0.4 + up.z * sy * 0.4
      const tx = pivot.x + back.x * far + right.x * sx + up.x * sy - ox
      const ty = pivot.y + back.y * far + right.y * sx + up.y * sy - oy
      const tz = pivot.z + back.z * far + right.z * sx + up.z * sy - oz
      const tl = Math.hypot(tx, ty, tz)
      const h = this.rayHard(ox, oy, oz, tx / tl, ty / tl, tz / tl, tl, tl - SKIN)
      if (h < tl) best = Math.min(best, (h / tl) * far)
    }
    return Math.max(0.3, best - SKIN)
  }

  /**
   * 沿射线到第一处“硬”的遮挡有多远（没有 = far）。细的遮挡（柱子、树干：穿过去不到 THIN 就出来，
   * 左右平行地偏开 THIN_LAT 很快就打不着它）不算，穿过去接着找，并记下 thinHit——但离镜头要待的地方（end）
   * 不到 THIN_END 的不算细：镜头拉到它前面就是了。各处量法的 end 要一致（都按镜头想退到的距离），
   * 否则同一根柱子这边算细、那边算粗，镜头会在两种结果之间跳。
   */
  private rayHard(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number, end = far): number {
    const q = this.q
    // 栅（见 addCamFence）当作这一处的硬遮挡；lim < far 就是“打中了”
    const lim = Math.min(far, this.fenceT(ox, oz, dx, dz))
    let start = 0
    for (let k = 0; k < 4; k++) {
      if (!q.raycast(ox + dx * start, oy + dy * start, oz + dz * start, dx, dy, dz, lim - start, false)) return lim
      const h = start + q.hitDist
      // 登记的细柱：不管离镜头多近都穿过去、淡掉
      const col = this.columnExit(ox, oy, oz, dx, dy, dz, h)
      if (col >= 0) {
        this.thinHit = true
        start = h + col + 0.02
        if (start >= lim) return lim
        continue
      }
      if (k >= 2 || h < 0.25 || end - h < THIN_END) return h
      const exit = this.thinExit(ox, oy, oz, dx, dy, dz, h)
      if (exit < 0) return h
      this.thinHit = true
      start = h + exit + 0.02
      if (start >= lim) return lim
    }
    return lim
  }

  /** 此刻开着的栅（每帧 follow 开头取一次） */
  private fences: CamFence[] = []

  /** 射线（水平分量 dx, dz）到开着的栅有多远（没有 = Infinity） */
  private fenceT(ox: number, oz: number, dx: number, dz: number): number {
    let t = Infinity
    if (dz > -1e-4) return t
    for (const f of this.fences) {
      if (ox < f.x0 || ox > f.x1 || oz <= f.z) continue
      t = Math.min(t, Math.max(f.min, (oz - f.z) / -dz))
    }
    return t
  }

  /** 射线在 h 处打中的是不是登记的细柱：是就返回穿过它（按半径 + 0.12 的圆）的长度，不是返回 -1 */
  private columnExit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, h: number): number {
    if (COLUMNS.length === 0) return -1
    const a = dx * dx + dz * dz
    if (a < 1e-4) return -1
    const hx = ox + dx * h
    const hy = oy + dy * h
    const hz = oz + dz * h
    for (const c of COLUMNS) {
      if (hy < c.y0 || hy > c.y1) continue
      const R = c.r + 0.12
      const px = hx - c.x
      const pz = hz - c.z
      const cc = px * px + pz * pz - R * R
      if (cc > 0) continue
      const b = 2 * (px * dx + pz * dz)
      return Math.max(0.05, (-b + Math.sqrt(Math.max(0, b * b - 4 * a * cc))) / (2 * a))
    }
    return -1
  }

  /** 射线在 h 处打中的东西是不是细的：是就返回穿过它的厚度，不是返回 -1 */
  private thinExit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, h: number): number {
    const q = this.q
    const e = 0.012
    // 从刚进去一点的地方接着往前打（两面都算）：打中的就是它的背面
    if (!q.raycast(ox + dx * (h + e), oy + dy * (h + e), oz + dz * (h + e), dx, dy, dz, THIN, false)) return -1
    const exit = q.hitDist + e
    // 左右平行地偏开再打，两边都要很快找到空当：宽的东西（墙、檐、桥面、山）找不到
    let rx = dz
    let rz = -dx
    const rl = Math.hypot(rx, rz)
    if (rl < 0.2) return -1
    rx /= rl
    rz /= rl
    const lim = h + exit + 0.3
    let width = 0
    for (const side of [-1, 1]) {
      let gap = -1
      for (const o of THIN_LAT) {
        if (!q.raycast(ox + rx * side * o, oy, oz + rz * side * o, dx, dy, dz, lim, false)) {
          gap = o
          break
        }
      }
      if (gap < 0) return -1
      width += gap
    }
    return width <= THIN_W ? exit : -1
  }

  /**
   * 窄处换方向。cHere = 照玩家给的方向（含自动抬高）能退多远。退不开 TIGHT 时，每隔几帧在身边试一圈方向
   * （偏航 ESC_YAW × 俯仰 ESC_PITCH，越偏越扣分，上一次选中的方向有加分，免得来回跳），
   * 选能退得最远又偏得最少的那个；玩家给的方向空出来（≥ TIGHT + 0.9）一小会儿才放回去。偏移量平滑地跟过去。
   */
  private escape(dt: number, pv: THREE.Vector3, org: THREE.Vector3, pitch: number, want: number, cHere: number, locked = false): void {
    // 锁定时不换向（镜头要一直在“目标→人”的连线后面）：只试原方向上的抬高
    if (locked) this.escTgtYaw = this.yaw
    // 滑坡时宽一些：身后的陡坡把镜头压到三四米以内，就转到坡的侧面（侧着看人往下滑、坡脚在画里），
    // 不在人头顶上俯拍满屏的坡面
    const tight = this.s.move === 'slide' ? 4.2 : TIGHT
    this.escClearT = cHere >= tight + 0.9 ? this.escClearT + dt : 0
    this.escT -= dt
    if (this.first) {
      this.escT = 0
      this.escClearT = cHere >= tight + 0.9 ? 1 : 0
    }
    if (this.escOn && this.escClearT > 0.2) {
      this.escOn = false
      this.escT = 0
    }
    // 眼看要退到一米以内：不等下一轮，马上找
    if (cHere < MIN_DIST + 0.3 && !this.escOn) this.escT = 0
    if ((cHere < tight || this.escOn) && this.escT <= 0) {
      this.escT = 0.05
      // 先用中心一条射线粗量（上限），按上限从好到坏排，再一个个细量（扫一个小方块），细量的分数超过下一个的上限就停
      const cands = this.cands
      let n = 0
      const add = (dy: number, dp: number, bonus: number) => {
        const p2 = clamp(pitch + dp, PITCH_MIN, 0.45)
        const d = this.rayClear(pv, org, this.yaw + dy, p2, want)
        const c = cands[n++] ?? (cands[n - 1] = { dy: 0, dp: 0, p2: 0, ub: 0, bonus: 0 })
        c.dy = dy
        c.dp = dp
        c.p2 = p2
        c.bonus = bonus
        c.ub = Math.min(d, 6) - 0.9 * Math.abs(dy) - 1.6 * Math.abs(dp) + bonus
      }
      if (this.escOn) add(angleDelta(this.yaw, this.escTgtYaw), this.escTgtPitch, 0.9)
      for (const dp of ESC_PITCH) for (const dy of ESC_YAW) if ((dy !== 0 || dp !== 0) && (!locked || (dy === 0 && dp < 0))) add(dy, dp, 0)
      const list = cands.slice(0, n).sort((a, b) => b.ub - a.ub)
      let best = Math.min(cHere, 6) + 0.3
      let found: (typeof cands)[number] | null = null
      let bD = 0
      for (const c of list) {
        if (c.ub <= best) break
        const coarse = this.rayClear(pv, org, this.yaw + c.dy, c.p2, want)
        const dir = this.dirFor(this.yaw + c.dy, c.p2, this.v3)
        let d = this.clearFrom(pv, org, dir, want)
        d = this.squeezeLimit(pv, dir, d)
        let sc = c.ub - (Math.min(coarse, 6) - Math.min(d, 6))
        // 已经转在一个方向上时，换到别处的路上要是隔着墙（中间几个方向退不开）：要么切过去、要么不换——
        // 扣一点分，免得为了少偏一点就扫过一段贴脸的地方
        if (this.escOn && c.bonus === 0 && sc > best) {
          for (let k = 1; k <= 3; k++) {
            const f = k / 4
            const my = this.escYaw + (c.dy - this.escYaw) * f
            const mp = clamp(pitch + this.escPitch + (c.dp - this.escPitch) * f, PITCH_MIN, 0.45)
            if (this.rayClear(pv, org, this.yaw + my, mp, want) < MIN_DIST + 0.5) {
              sc -= 1.2
              break
            }
          }
        }
        if (sc > best && d >= Math.min(ESCAPE_MIN, cHere + 1)) {
          best = sc
          found = c
          bD = d
        }
      }
      if (found) {
        this.escOn = true
        this.escTgtYaw = this.yaw + (locked ? 0 : found.dy)
        this.escTgtPitch = found.dp
        this.escTgtD = bD
      } else if (cHere >= tight) this.escOn = false
    }
    const tY = this.escOn ? angleDelta(this.yaw, this.escTgtYaw) : 0
    const tP = this.escOn ? this.escTgtPitch : 0
    if (this.first) {
      this.escYaw = tY
      this.escPitch = tP
    } else {
      this.escYaw = damp(this.escYaw, tY, 6, dt)
      this.escPitch = damp(this.escPitch, tP, 6, dt)
    }
    if (Math.abs(this.escYaw) < 1e-4 && !this.escOn) this.escYaw = 0
    if (Math.abs(this.escPitch) < 1e-4 && !this.escOn) this.escPitch = 0
  }

  /** 只用中心一条射线（从轴心、从胸口）量某个方向能退多远：找出路时粗量用，便宜 */
  private rayClear(pv: THREE.Vector3, org: THREE.Vector3, yaw: number, pitch: number, want: number): number {
    const d = this.dirFor(yaw, pitch, this.v3)
    let a = this.rayHard(pv.x, pv.y, pv.z, d.x, d.y, d.z, want + SKIN, want) - SKIN
    if (org.y < pv.y - 0.05) a = Math.min(a, this.rayHard(org.x, org.y, org.z, d.x, d.y, d.z, want + SKIN, want) - SKIN)
    // 镜头会被压到地面、水面以上：太低的方向在水上、地上其实去不了
    const cx = pv.x + d.x * Math.max(0, a)
    const cz = pv.z + d.z * Math.max(0, a)
    const w = this.g.world
    const floor = Math.max(w.heightAt(cx, cz), w.waterLevelAt(cx, cz)) + 0.35
    if (pv.y + d.y * a < floor - 0.25) a = Math.min(a, 1)
    return a
  }

  /**
   * 沿 back 退 d 米的地方，被托到地面、水面以上 0.35 米以后，离上面的东西还够不够 SKIN 的四分之三；
   * 不够就每次往里收 0.5 米再看。返回放得下的距离（都放不下就返回 MIN_DIST）
   */
  private squeezeLimit(pv: THREE.Vector3, back: THREE.Vector3, d: number): number {
    const w = this.g.world
    const P = this.v2
    for (let k = 0; k < 10 && d > MIN_DIST; k++) {
      P.copy(pv).addScaledVector(back, d)
      const floor = Math.max(w.heightAt(P.x, P.z), w.waterLevelAt(P.x, P.z)) + 0.35
      if (P.y > floor + SKIN) return d
      P.y = Math.max(P.y, floor)
      if (!this.q.closest(P, SKIN * 0.75)) return d
      d -= 0.5
    }
    return Math.max(MIN_DIST, d)
  }

  /** 调试 / 测试用：细遮挡此刻被淡掉的程度 0..1 */
  fading(): number {
    return this.fade
  }

  /** 调试 / 测试用：对镜头用的碰撞体打一条射线，返回击中距离（没击中返回 far） */
  debugRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number): number {
    const bvh = this.g.world.collider
    if (!bvh) return far
    this.q.bvh = bvh
    return this.q.raycast(ox, oy, oz, dx, dy, dz, far, true) ? this.q.hitDist : far
  }
}

const springOut = { x: 0, v: 0 }
/**
 * 临界阻尼弹簧走一步（解析解，任意 dt 都稳）：从 x、速度 v 朝 target 走 dt 秒，返回新的 x、v（复用同一个对象）。
 * 和一阶 damp 的区别：起步速度从当前速度连续变过去，不会一帧之内突然全速。
 */
function spring(x: number, v: number, target: number, omega: number, dt: number): { x: number; v: number } {
  const y = x - target
  const e = Math.exp(-omega * dt)
  const c = v + omega * y
  springOut.x = target + (y + c * dt) * e
  springOut.v = (v - omega * c * dt) * e
  return springOut
}
