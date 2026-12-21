// 墨猪：砚池里的主。画师留下的一池墨，放了几百年，放胖了。
// 考的是站位和借地形，不考弹反：“墨猪无骨，以竹为骨”。
//
// 规则（无骨）：没有骨，轻笔只划得掉表面（×0.3）。骨有两种来路：
//   · 引它滚进竹桩，被串住 3 秒，竹骨透出来；
//   · 重笔竖劈、坠击（接回去的墨滴也算），在它身上留一道 4 秒的枯笔骨。
//   有骨时什么招都 ×3。第三幕池子干了、骨头露出来，没骨时轻笔也有 ×1。
//
// 三幕（按墨量：60%、25% 换幕，不会一下跳过一幕）：
//   一「卧」：滚（双钩长线，蓄 900 毫秒，冲 25 米）、甩（三滴墨，单线，接住弹回去）、涨（鼓 1.4 秒，8 米双钩圈，
//            墨浪贴地推出来，跳过去）。三招之后回池里卧下回墨（只回到这一幕的顶）。
//   二「分」：裂成两半，各带两只墨滴崽；两半一碰就合回去、回墨，合着涨一下再分开。用扇把一半推开。
//   三「溃」：砚池干了。滚会拐弯（预警的线就是折的），涨连爆两圈，起手快一点。
//
// 计时全按 paced 的毫秒（fixedUpdate 里累加），顿时停、过场里停（enemies 系统在 busy 时不调）。
// 随机用种子（mulberry32），同一串输入结果一样。
//
// 位置不靠 mover：砚面是 arenas 自己的几何，高度用 arenas.floorAt 算；每步把位置抄进 ctx.mover.pos，
// 别处（接地影、锁定）读 mover 也对。mover 的 settle 怎么挪都会被下一步盖回来。
//
// 判定走 g.combat.strike：滚是贴身那一下、墨浪是浪头扫过人的那一下、墨滴是落到人身上的那一下，
// 都在那一刻调一次 strike，招的弧给成正好够着人的整圈（见 hitPlayer）。墨滴自己是一个不登记的参战者，
// 接回去以后换成主角阵营的一个，再 strike 一次打墨猪。

import * as THREE from 'three'
import { mulberry32, smoothstep } from '../../core/math'
import type { Combatant, EnemyBrain, EnemyCtx, EnemyFactory, EnemyState, Game, HitInfo, HitOutcome, MoveDef, TelegraphHandle } from '../../core/types'
import { OUTLINE_GROUP } from '../../core/types'
import { debugExt } from '../../core/debug-ext'
import { combatInternal } from '../../combat/index'
import { ARENA, INNER, POSTS, STONE, arena, floorAt, inArena, poolS } from '../arenas'
import { DropField, InkWave, SoftBlob } from '../creature/softblob'
import { introScene, phaseScene, winScene } from './mozhu-scenes'

export const MOZHU_ID = 'mozhu'
export const ENCOUNTER = 'mozhu'

const DEG = Math.PI / 180
const FULL = { from: Math.PI, to: -Math.PI }

/** 墨猪的招。init 时写进 g.combat.moves，lb.tune 能热改 */
export const MOZHU_MOVES: MoveDef[] = [
  // 滚：双钩长线，蓄 900 毫秒后冲 25 米（activeMs 是滚的大约时长；判定在贴身那一刻）
  { id: 'mozhu.roll', windupMs: 900, activeMs: 1700, recoverMs: 900, hitstopMs: 110, damage: 22, reach: 25, heavy: true, telegraph: 'double', superArmor: true },
  // 甩：三滴墨，单线（能接，接住弹回去）
  { id: 'mozhu.fling', windupMs: 750, activeMs: 600, recoverMs: 800, hitstopMs: 70, damage: 9, reach: 12, telegraph: 'line' },
  // 墨滴落到人身上的那一下
  { id: 'mozhu.drop', windupMs: 0, activeMs: 30, recoverMs: 0, hitstopMs: 60, damage: 9, reach: 0.6, telegraph: 'line', arc: { ...FULL, radius: 0.6, y0: -0.5, y1: 0.5 } },
  // 接回去的墨滴打在墨猪身上（主角阵营）：落一道骨
  { id: 'mozhu.drop.back', windupMs: 0, activeMs: 30, recoverMs: 0, hitstopMs: 80, damage: 18, reach: 1.2, arc: { ...FULL, radius: 1.2, y0: -4, y1: 4 } },
  // 涨：鼓 1.4 秒，地上出 8 米双钩圈，墨浪贴地推出去（判定在浪头扫过人的那一刻，跳起来就过去了）
  { id: 'mozhu.swell', windupMs: 1400, activeMs: 450, recoverMs: 1100, hitstopMs: 110, damage: 18, reach: 8, heavy: true, telegraph: 'double', superArmor: true, arc: { ...FULL, radius: 8, y0: 0, y1: 0.6 } },
]

/** 数值（毫秒、米、米/秒）。都在这一处 */
export const T = {
  inkMax: 420,
  /** 换幕：墨降到上限的这个比例 */
  p2: 0.6,
  p3: 0.25,
  skewerMs: 3000,
  boneMs: 4000,
  /**
   * 竖劈、坠落下一道枯笔骨以后，这么久（从落骨算）里再劈不出新骨。
   * 原来每一下竖劈都把骨续满 4 秒、骨上再劈又是 ×2：每 2.5 秒一记重笔就让它一直有骨，40 秒打完，竹桩用不上。
   * 现在一道骨最多 4 秒，之后至少 3 秒是“没骨”的；接回去的墨滴（接 + 让那条路）不受这条管
   */
  boneEveryMs: 7000,
  /** 竖劈、坠劈出来的枯笔骨多久（接回去的墨滴落的骨仍是 boneMs） */
  dryBoneMs: 3000,
  /** 串在竹桩上（竹骨）×3；没骨轻笔 ×0.3（第三幕 ×1）；竖劈、坠 ×0.5、接回去的墨滴 ×1；横扫 ×0.6 */
  multBone: 3,
  /**
   * 枯笔骨（竖劈、坠、接回去的墨滴留的那一道）×2（原来和竹骨一样 ×3）。
   * 设计上只有竹骨是 ×3。两样一样重的时候，真按键的“贴身竖劈 + 轻笔”和“引去竹桩”一样快、挨得一样少（60 Hz 63 秒对 61 秒），
   * 竹桩就成了摆设；“以竹为骨”是这一仗的题眼
   */
  multDryBone: 2,
  /**
   * 竖劈、坠劈出来的那道骨 ×1.5：接回去的墨滴落的骨仍 ×2（接 + 让那条路本来最慢）。
   * 贴身“重笔 + 三下轻笔”一道骨里能打进 170 墨（第一幕才 168），一道骨就过一幕
   */
  multCleaveBone: 1.5,
  /** 滚着撞上竹桩、被串住的那一下，竹子穿过去，自己掉的墨（照样不跳幕） */
  skewerInk: 30,
  multLight: 0.3,
  multLightP3: 1,
  /**
   * 没骨时竖劈、坠 ×0.5（原来 ×1）。“没有骨就打不进”——竖劈是去落骨的，不是主要的伤害。
   * 原来 ×1 加上一下 4 秒的骨，贴身见空就劈，和引去竹桩一样快
   */
  multCleave: 0.5,
  /** 没骨时接回去的墨滴 ×1（“接 + 让”那条路靠它，本来就最慢，不再压） */
  multBack: 1,
  multHeng: 0.6,
  rollSpeed: 15,
  rollLen: 25,
  rollLenHalf: 18,
  ooze: 2.4,
  oozeHalf: 3.2,
  oozeP3: 3.0,
  /** 开打（登场演完、再进场）到第一招至少等多久（原来 500） */
  openMs: 1800,
  restMs: 4200,
  restRegen: 7,
  movesBeforeRest: 3,
  waveSpeed: 14,
  waveR: 8,
  /** 第三幕：起手 ×0.8 */
  p3Windup: 0.8,
  /** 两半多久想合一次（毫秒） */
  mergeEvery: 10000,
  mergeGain: 36,
  halfSize: 0.72,
  p3Size: 0.9,
  /** 离开砚池多久算走了（毫秒）；在场上 8 米以上待多久收稿 */
  leaveMs: 3000,
  highMs: 6000,
  /** 主角的脚离砚面多高以内，墨浪算扫到 */
  waveFeet: 0.55,
}

type Light = 'light' | 'cleave' | 'heng' | 'plunge' | 'fan' | 'back' | 'other'
function classify(move: string): Light {
  if (move === 'dian' || move === 'pie' || move === 'na' || move === 'peck') return 'light'
  if (move === 'heavy.shu') return 'cleave'
  if (move === 'heavy.heng') return 'heng'
  if (move === 'plunge') return 'plunge'
  if (move === 'fan') return 'fan'
  if (move === 'mozhu.drop.back') return 'back'
  return 'other'
}

type ActKind = 'idle' | 'ooze' | 'roll' | 'fling' | 'swell' | 'rest' | 'seek' | 'pushed'
interface Act {
  k: ActKind
  /** 小阶段：windup / go / skewer / splat / burst / throw / recover … */
  ph: string
  t: number
  /** 滚：路径（折线）、走了多远、总长 */
  path: THREE.Vector3[]
  seg: number
  run: number
  len: number
  speed: number
  hit: boolean
  /** 甩：三个落点；已甩出几滴 */
  targets: THREE.Vector3[]
  thrown: number
  /** 涨：几圈；当前圈从哪一刻起 */
  waves: number
  wave: number
  /** 挪：去哪儿、最多多久 */
  to: THREE.Vector3
  maxMs: number
}

function newAct(k: ActKind, ph = ''): Act {
  return { k, ph, t: 0, path: [], seg: 0, run: 0, len: 0, speed: 0, hit: false, targets: [], thrown: 0, waves: 1, wave: 0, to: new THREE.Vector3(), maxMs: 0 }
}

/** 一团（墨猪本身，或分开后的半只） */
class Body {
  readonly pos = new THREE.Vector3()
  yaw = 0
  size = 1
  ink = 0
  /**
   * 参战者的墨上限：整只是 T.inkMax，分成两半时各一半——几团加起来总是原来的整只（题签按“墨 / 上限之和”
   * 定节，节在 60%、25%，和 boss:phase 的时刻一致）。每一幕的顶（ceil）另算，不写在这里
   */
  inkMax = 0
  act: Act = newAct('idle')
  skewerT = 0
  skewerPost = -1
  boneT = 0
  /** 竖劈、坠再落骨还要等多久（毫秒；见 T.boneEveryMs） */
  boneCool = 0
  /** 这道骨是竖劈、坠劈出来的（×1.5），不是接回去的墨滴落的（×2） */
  boneDry = false
  readonly bone = new THREE.Vector3()
  scratchT = 0
  readonly scratch = new THREE.Vector3()
  tele: TelegraphHandle[] = []
  token = false
  active = false
  /** 画面上的连续量（追着目标值走） */
  ball = 0
  swell = 0
  lumps = 0
  sink = 0
  roll = 0
  stretch = 1
  squash = 0
  pinch = 0
  slump = 0
  /** 眼：睁开、瞪、挤（画面上追着走） */
  eye = 0
  eyeWide = 0
  eyeHurt = 0
  /** 上一步的位置（滚的时候扫竹桩） */
  readonly prev = new THREE.Vector3()
  readonly lockPoint = new THREE.Vector3()
  readonly combatant: Combatant
  unreg: (() => void) | null = null
  /** 这一招之后多久才能想下一招（毫秒） */
  cool = 0
  /** 被扇开、被撞开的滑动 */
  readonly push = new THREE.Vector3()

  constructor(
    readonly id: string,
    readonly blob: SoftBlob,
    onHit: (b: Body, h: HitInfo) => HitOutcome,
    vulnerable: () => boolean,
    awake: () => boolean = () => true,
  ) {
    const self = this
    this.combatant = {
      id,
      faction: 'blight',
      kind: 'mozhu',
      cls: 'cheng',
      pos: this.pos,
      get radius() {
        return self.radius
      },
      radiusToward: (dx: number, dz: number) => self.radiusToward(dx, dz),
      get height() {
        return self.height
      },
      get ink() {
        return self.ink
      },
      set ink(v: number) {
        self.ink = v
      },
      get inkMax() {
        return self.inkMax
      },
      set inkMax(v: number) {
        self.inkMax = v
      },
      // 睡着（dormant）、赢了（done）的墨猪不给锁。原来一直 true：在墨猪手里倒下、点出到砚堂以后
      // 锁还挂在睡着的墨猪上，镜头、人都朝着砚池，往前一推就走回去重新开打
      get lockable() {
        return self.active && awake()
      },
      lockPoint: this.lockPoint,
      elite: true,
      vulnerable: () => this.active && vulnerable(),
      onHit: (h) => onHit(this, h),
    }
  }

  /** 此刻身子的水平半径（米） */
  get radius(): number {
    const lying = 2.15 * this.size
    const ball = 1.85 * this.size
    return (lying + (ball - lying) * this.ball) * (1 + 0.55 * this.swell)
  }

  /**
   * 朝 (dx, dz) 方向身子的半径：卧着时画出来的身子是长的（半长 3·size、半宽 2·size），
   * 碰撞的圆只有 2.15·size，人能站进鼻子、尾巴里。按椭圆算：横着 radius，顺着身子到 radius × 1.4（团成球时是圆）
   */
  radiusToward(dx: number, dz: number): number {
    const r = this.radius
    const along = r * (1 + 0.4 * (1 - this.ball))
    const l = Math.hypot(dx, dz)
    if (l < 1e-6) return r
    // 身子的前后方向（yaw 0 = 朝 -z）
    const u = (dx * -Math.sin(this.yaw) + dz * -Math.cos(this.yaw)) / l
    const v = Math.sqrt(Math.max(0, 1 - u * u))
    return 1 / Math.hypot(u / along, v / r)
  }

  get height(): number {
    const lying = 3.5 * this.size
    const ball = 3.6 * this.size
    return (lying + (ball - lying) * this.ball) * (1 + 1.6 * this.swell) * (1 - 0.45 * this.sink)
  }

  get boned(): boolean {
    return this.skewerT > 0 || this.boneT > 0
  }
}

/** 一滴甩出去的墨 */
interface Drop {
  alive: boolean
  from: THREE.Vector3
  to: THREE.Vector3
  pos: THREE.Vector3
  vel: THREE.Vector3
  t: number
  dur: number
  arcH: number
  back: boolean
  owner: Body
  readonly c: Combatant
}

type BossState = 'dormant' | 'intro' | 'fight' | 'scene' | 'done'

const _v = new THREE.Vector3()
const _w = new THREE.Vector3()
const _Y = new THREE.Vector3(0, 1, 0)

export class MozhuBoss {
  readonly g: Game
  readonly ctx: EnemyCtx
  state: BossState = 'dormant'
  phase = 1
  engaged = false
  /** 这一局（刷新页面以前）演过完整的登场没有 */
  introSeen = false
  readonly bodies: Body[]
  readonly drops: Drop[] = []
  readonly dropField: DropField
  readonly waves: { mesh: InkWave; r: number; on: boolean; life: number; owner: Body | null; hit: boolean; from: number }[]
  readonly home = new THREE.Vector3(ARENA.pool.x, 0, ARENA.pool.z)
  readonly rng: () => number
  movesSinceRest = 0
  lastMove: ActKind = 'idle'
  firstMove = true
  mergeT = 0
  outT = 0
  highT = 0
  pending: 2 | 3 | 'win' | null = null
  /** 倒下以后要先离开砚面，下一场才开 */
  waitLeave = false
  pups: string[] = []
  pupSeq = 0
  /** 打赢了（过场里写存档、发 brush:wet） */
  won = false
  private hitOutcome: HitOutcome | null = null
  readonly offs: (() => void)[] = []
  private hitWatch = ''
  /** 飞着的墨滴算“有招过来”（见 update） */
  private incomingOff: (() => void) | null = null
  private readonly mv: Record<string, MoveDef> = {}
  private readonly scratchMove: MoveDef

  constructor(ctx: EnemyCtx) {
    this.ctx = ctx
    this.g = ctx.g
    const g = ctx.g
    this.rng = mulberry32(9243)
    if (ctx.id !== MOZHU_ID) this.home.copy(ctx.home)
    else this.home.y = floorAt(this.home.x, this.home.z)
    for (const m of MOZHU_MOVES) {
      // 运行时的表：lb.tune 改的是它
      const table = g.combat?.moves
      if (table) {
        table[m.id] = { ...m, arc: m.arc ? { ...m.arc } : undefined }
        this.mv[m.id] = table[m.id]
      } else this.mv[m.id] = { ...m }
    }
    this.scratchMove = { ...this.mv['mozhu.roll'] }
    const vul = () => this.state === 'fight'
    // 场上那只睡着（倒下以后、还没开打）时锁不上；别的 id 生的样子（测试、擂台）从不开打，照旧锁得上
    const awake = () => ctx.id !== MOZHU_ID || this.state === 'fight' || this.state === 'intro' || this.state === 'scene'
    const onHit = (b: Body, h: HitInfo) => this.onHit(b, h)
    // 场上的那只由 arenas 以 id 'mozhu' 生；别处（擂台、测试）用别的 id 生的只是个样子，不开打
    const a = new Body(ctx.id, new SoftBlob(g.scene, 'mozhu', 0.37), onHit, vul, awake)
    const b = new Body(`${ctx.id}-b`, new SoftBlob(g.scene, 'mozhu-b', 5.91), onHit, vul, awake)
    b.blob.mesh.visible = false
    this.bodies = [a, b]
    this.dropField = new DropField(g.scene, 12)
    this.waves = [0, 1].map(() => ({ mesh: new InkWave(g.scene), r: 0, on: false, life: 0, owner: null, hit: false, from: 0 }))
    // 甩出去的墨滴：各自是一个不登记的参战者（判定时当攻击方）
    for (let i = 0; i < 6; i++) {
      const d: Drop = {
        alive: false,
        from: new THREE.Vector3(),
        to: new THREE.Vector3(),
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        t: 0,
        dur: 1,
        arcH: 1,
        back: false,
        owner: a,
        c: null as unknown as Combatant,
      }
      const self = this
      ;(d as { c: Combatant }).c = {
        id: `${MOZHU_ID}-drop-${i}`,
        get faction() {
          return d.back ? 'player' : 'blight'
        },
        kind: 'mozhu',
        cls: 'cheng',
        pos: d.pos,
        radius: 0.28,
        height: 0.56,
        ink: 1,
        inkMax: 1,
        lockable: false,
        lockPoint: d.pos,
        elite: true,
        vulnerable: () => false,
        onHit: () => 'immune',
      } as Combatant
      void self
      this.drops.push(d)
    }
    // 判定的结果：hitPlayer 的 strike 是同步的（activeMs 0），发 combat:hit 时记下
    this.offs.push(
      g.events.on('combat:hit', (e) => {
        if (this.hitWatch && e.attacker === this.hitWatch) this.hitOutcome = e.outcome
      }),
      g.events.on('player:fall', () => this.onPlayerFall()),
    )
    this.resetFull()
  }

  get main(): Body {
    return this.bodies[0]
  }

  get total(): number {
    let s = 0
    for (const b of this.bodies) if (b.active) s += b.ink
    return s
  }

  /** 这一幕的墨的顶和底 */
  ceil(phase = this.phase): number {
    return phase === 1 ? T.inkMax : phase === 2 ? T.inkMax * T.p2 : T.inkMax * T.p3
  }
  floorInk(phase = this.phase): number {
    return phase === 1 ? T.inkMax * T.p2 : phase === 2 ? T.inkMax * T.p3 : 0
  }

  private move(id: string): MoveDef {
    return this.mv[id]
  }

  // ───────────── 开打、牵绳、收场 ─────────────

  private player(): THREE.Vector3 | null {
    return this.g.player?.state.position ?? null
  }

  /** 卧回池里（开打前、收稿、倒下以后） */
  private settleHome(b: Body): void {
    b.pos.copy(this.home)
    if (this.ctx.id === MOZHU_ID) b.pos.y = floorAt(b.pos.x, b.pos.z)
    b.yaw = 0
    b.act = newAct('rest', 'lie')
    b.sink = 1
    b.ball = 0
    b.swell = 0
    b.lumps = 0
    b.pinch = 0
    b.skewerT = 0
    b.boneT = 0
    b.boneCool = 0
    b.push.set(0, 0, 0)
  }

  /** 回到第一幕、满墨、卧在池里（新开、倒下以后） */
  resetFull(): void {
    this.dropAll()
    this.phase = 1
    const a = this.main
    a.active = true
    a.size = 1
    a.blob.setSize(1)
    a.ink = T.inkMax
    a.inkMax = T.inkMax
    this.hideHalf()
    this.settleHome(a)
    this.movesSinceRest = 0
    this.firstMove = true
    arena.dry = 0
    arena.ink = 1
    this.register(a)
  }

  private register(b: Body): void {
    if (!b.unreg && this.g.combat) b.unreg = this.g.combat.register(b.combatant)
  }
  private unregister(b: Body): void {
    b.unreg?.()
    b.unreg = null
  }

  private hideHalf(): void {
    const b = this.bodies[1]
    b.active = false
    b.blob.mesh.visible = false
    this.dropTele(b)
    this.unregister(b)
    b.ink = 0
  }

  /** 撤掉一团的预警、令牌 */
  private dropTele(b: Body): void {
    for (const h of b.tele) h.cancel()
    b.tele.length = 0
    if (b.token) this.g.combat?.releaseToken(b.id)
    b.token = false
  }

  /** 收掉一切进行中的：预警、令牌、墨滴、墨浪 */
  private dropAll(): void {
    for (const b of this.bodies) this.dropTele(b)
    for (const d of this.drops) d.alive = false
    for (const w of this.waves) {
      w.on = false
      w.mesh.mesh.visible = false
    }
  }

  private despawnPups(): void {
    for (const id of this.pups) this.g.enemies?.despawn(id)
    this.pups.length = 0
  }

  start(): void {
    if (this.engaged) return
    this.engaged = true
    this.outT = 0
    this.highT = 0
    const g = this.g
    g.combat?.setEngaged(ENCOUNTER)
    if (!this.introSeen && g.interact) {
      this.state = 'intro'
      void g.interact.play(introScene(this)).then((how) => {
        // 演不了（别的过场占着）：不演，照样发 boss:start、开打
        if (how === 'refused' && this.state === 'intro') {
          this.emitStart()
          this.beginFight()
        }
      })
      return
    }
    this.emitStart()
    this.beginFight()
  }

  /** boss:start + 当前这一幕（登场过场里由 Cue 调） */
  emitStart(): void {
    this.g.events.emit('boss:start', { id: MOZHU_ID })
    this.g.events.emit('boss:phase', { id: MOZHU_ID, phase: this.phase })
  }

  /** 开打（登场演完、或不演） */
  beginFight(): void {
    if (this.state === 'done') return
    this.state = 'fight'
    for (const b of this.bodies) {
      if (!b.active) continue
      // 从池里起来。第一招前多等一会儿（原来 500：交还操作 0.7 秒后滚的预警就起了，2.5 秒挨第一下）
      b.act = newAct('idle', 'rise')
      b.cool = T.openMs
    }
    if (this.phase === 2 && !this.bodies[1].active) this.splitNow(true)
  }

  /** 走了（离开砚池、挂在高处太久）：这一幕的墨回到顶，回池里卧下 */
  quit(): void {
    if (!this.engaged) return
    this.engaged = false
    const g = this.g
    g.events.emit('boss:end', { id: MOZHU_ID, how: 'quit' })
    if (g.combat?.encounter === ENCOUNTER) g.combat.setEngaged(null, 'left')
    this.calmDown()
    this.state = 'dormant'
    // 分着的合回去
    if (this.bodies[1].active) this.mergeNow(false)
    const a = this.main
    a.ink = this.ceil()
    a.inkMax = T.inkMax
    this.settleHome(a)
  }

  /** 主角倒下：这一场重来（第一幕、满墨） */
  private onPlayerFall(): void {
    if (!this.engaged) return
    this.engaged = false
    const g = this.g
    g.events.emit('boss:end', { id: MOZHU_ID, how: 'fall' })
    if (g.combat?.encounter === ENCOUNTER) g.combat.setEngaged(null, 'fell')
    this.calmDown()
    this.state = 'dormant'
    this.resetFull()
    this.waitLeave = true
  }

  private calmDown(): void {
    this.dropAll()
    this.despawnPups()
    this.pending = null
    for (const b of this.bodies) {
      b.skewerT = 0
      b.boneT = 0
      b.boneCool = 0
    }
  }

  // ───────────── 挨打 ─────────────

  private onHit(b: Body, h: HitInfo): HitOutcome {
    if (this.state !== 'fight' || !b.active) return 'immune'
    const kind = classify(h.move)
    const boned = b.boned
    let mult: number
    if (kind === 'fan') {
      // 扇：不伤，推开（分开的半只推得远）
      _v.set(b.pos.x - (this.player()?.x ?? b.pos.x), 0, b.pos.z - (this.player()?.z ?? b.pos.z))
      if (_v.lengthSq() < 1e-6) _v.set(0, 0, 1)
      _v.normalize().multiplyScalar(b.size < 0.95 ? 9 : 2.5)
      b.push.add(_v)
      if (b.act.k === 'seek') b.act = newAct('pushed')
      b.blob.jiggle(_v, 0.6)
      return 'hit'
    }
    if (b.skewerT > 0) mult = T.multBone
    else if (boned) mult = b.boneDry ? T.multCleaveBone : T.multDryBone
    else if (kind === 'light' || kind === 'other') mult = this.phase === 3 ? T.multLightP3 : T.multLight
    else if (kind === 'cleave' || kind === 'plunge') mult = T.multCleave
    else if (kind === 'back') mult = T.multBack
    else mult = T.multHeng
    this.drain(b, Math.max(0, h.amount) * mult)
    // 落骨：竖劈、坠击、接回去的墨滴。竖劈、坠不续骨（骨还在时劈只是 ×2 的一下），
    // 落一道骨以后 boneEveryMs 里劈不出新骨；接回去的墨滴照旧
    const dry = kind === 'cleave' || kind === 'plunge'
    if (kind === 'back' || (dry && b.boneT <= 0 && b.boneCool <= 0)) {
      b.boneT = dry ? T.dryBoneMs : T.boneMs
      b.boneDry = dry
      if (dry) b.boneCool = T.boneEveryMs
      // 骨画在朝着出手的人那一面（本地坐标里只用它的方位）：玩家一眼看得见“它有骨了”
      const src = kind === 'back' ? h.pos : (this.player() ?? h.pos)
      b.blob.toLocal(src, b.bone)
    }
    // 样子：没骨的轻笔只划一道白；有骨、重手是一颤
    if (!boned && kind === 'light') {
      b.scratchT = 600
      b.blob.toLocal(h.pos, b.scratch).sub(_w.set(0, 1.6 * b.size, 0))
      b.blob.jiggle(h.dir, 0.12)
    } else b.blob.jiggle(h.dir, boned ? 0.55 : 0.35)
    return 'hit'
  }

  /** 掉墨：不跳幕（这一幕的底以下的不算）；掉到底就换幕 */
  private drain(b: Body, amount: number): void {
    const floor = this.floorInk()
    const before = this.total
    const take = Math.min(amount, Math.max(0, before - floor))
    b.ink = Math.max(0, b.ink - take)
    if (this.bodies[1].active && b.ink <= 0) {
      // 半只的墨空了：剩下的从另一半扣
      const o = b === this.main ? this.bodies[1] : this.main
      o.ink = Math.max(0, o.ink - Math.max(0, take - (before - this.total)))
    }
    if (this.total <= floor + 1e-6) this.pending = this.phase === 3 ? 'win' : ((this.phase + 1) as 2 | 3)
  }

  // ───────────── 打人 ─────────────

  /**
   * 这一刻打主角一下：招的弧给成正好够着他的整圈（strike 在出招那一刻判一次）。
   * 返回结果（没打着 = null）
   */
  private hitPlayer(attacker: Combatant, base: MoveDef, yaw: number, y0 = -0.5, y1 = 3): HitOutcome | null {
    const c = this.g.combat
    const p = this.player()
    if (!c || !p) return null
    const m = this.scratchMove
    Object.assign(m, base)
    const d = Math.hypot(p.x - attacker.pos.x, p.z - attacker.pos.z)
    m.arc = { from: Math.PI, to: -Math.PI, radius: d + 0.05, y0, y1 }
    // strike 对 activeMs > 0 的招开一道挥，后面的子步才判；这里要的是“这一刻判一次、马上知道结果”
    // （接住的墨滴要当场弹回去）。activeMs 0 走 strike 原先的规则：当场一次判完
    m.activeMs = 0
    this.hitOutcome = null
    this.hitWatch = attacker.id
    c.strike(attacker, m, yaw)
    this.hitWatch = ''
    return this.hitOutcome
  }

  // ───────────── 每步 ─────────────

  update(_dt: number): void {
    if (this.state === 'done') return
    const g = this.g
    const p = this.player()
    if (!p) return
    // 甩出去的墨滴在半空的那 0.5–0.8 秒里，预警已经黑透、拿掉了，也没有开着的挥（落到人身上那一下当场判），
    // combat 的“有招过来”就看不见它：真按键点撑出的是扇，不是接——“接住弹回去”这条路只有测试里写 'parried' 才走得通。
    // 墨滴要落到人 3 米以内时，算有招过来
    if (!this.incomingOff && combatInternal.current) {
      const off = combatInternal.current.addIncoming((at) => {
        for (const d of this.drops) if (d.alive && !d.back && Math.hypot(d.to.x - at.x, d.to.z - at.z) < 3) return true
        return false
      })
      this.incomingOff = off
      this.offs.push(() => {
        off()
        this.incomingOff = null
      })
    }
    for (const b of this.bodies) if (b.active) this.register(b)
    // 开打：主角跨过门槛、站上砚面（只有场上那只；别的 id 生的不开打）
    if (this.state === 'dormant') {
      if (this.ctx.id !== MOZHU_ID) return
      // 高度也要在砚面上下（和下面牵绳的 high 同一条线，floorY + 8）。原来只看水平，
      // 打着伞从三百米高处飘过砚池上空也开打——登场过场把人定在半空（move-glide 的滑翔就是这样断的）
      const inside = inArena(p.x, p.z) && p.z > ARENA.gateZ && p.y > ARENA.floorY - 1.5 && p.y < ARENA.floorY + 8
      // 倒下以后：等人离开砚面（被送回歇处，或自己走出去）再开下一场，不在倒下的地方接着打
      if (!inside) this.waitLeave = false
      else if (!this.waitLeave) this.start()
      return
    }
    // 换幕、打赢（过场）
    if (this.pending && this.state === 'fight') {
      const to = this.pending
      this.pending = null
      this.dropAll()
      for (const b of this.bodies) b.act = newAct('idle', 'hold')
      this.state = 'scene'
      if (to === 'win') {
        this.won = true
        this.despawnPups()
        const sc = winScene(this)
        // 演不了也得赢：finish 里补上要紧的 Cue（收战、存档、石头、brush:wet）
        void g.interact?.play(sc).then((how) => {
          if (how === 'refused') sc.finish()
        })
      } else {
        void g.interact?.play(phaseScene(this, to)).then((how) => {
          if (how === 'refused') this.enterPhase(to, false)
        })
      }
    }
  }

  fixedUpdate(dt: number): void {
    if (!(dt > 0)) return
    const ms = dt * 1000
    if (this.state === 'done' || this.ctx.id !== MOZHU_ID) return
    // 牵绳
    if (this.engaged && this.state === 'fight') {
      const p = this.player()
      if (p) {
        const out = !inArena(p.x, p.z, 1) || p.y < ARENA.floorY - 3
        const high = p.y > ARENA.floorY + 8
        this.outT = out ? this.outT + ms : 0
        this.highT = high ? this.highT + ms : 0
        if (this.outT > T.leaveMs || this.highT > T.highMs) {
          this.quit()
          return
        }
      }
    }
    const ai = this.g.enemies?.ai !== false
    for (const b of this.bodies) {
      if (!b.active) continue
      b.prev.copy(b.pos)
      b.skewerT = Math.max(0, b.skewerT - ms)
      b.boneT = Math.max(0, b.boneT - ms)
      b.boneCool = Math.max(0, b.boneCool - ms)
      b.scratchT = Math.max(0, b.scratchT - ms)
      b.cool = Math.max(0, b.cool - ms)
      if (this.state === 'fight' && ai) this.think(b, ms, dt)
      else if (this.state === 'dormant') this.lie(b, ms)
      this.slide(b, dt)
    }
    this.pushPlayer(dt)
    if (this.state === 'fight') {
      this.stepDrops(dt)
      this.stepWaves(dt)
      if (this.phase === 2) this.stepHalves(ms)
      if (this.phase === 1) this.regenInPool(ms)
    }
    for (const b of this.bodies) {
      if (!b.active) continue
      b.pos.y = floorAt(b.pos.x, b.pos.z)
      if (!Number.isFinite(b.pos.y)) b.pos.y = ARENA.floorY
      // 走过的地方留下湿墨（池里本来就是墨；没开打卧着的时候不画）
      if (this.state === 'fight' && poolS(b.pos.x, b.pos.z) > 0.95) {
        const rolling = b.act.k === 'roll' && b.act.ph === 'go'
        arena.stain(b.pos.x, b.pos.z, (rolling ? 1.0 : 1.3) * b.size, rolling ? 1 : 0.8)
      }
    }
    // 别人读 mover：抄过去
    this.ctx.mover.pos.copy(this.main.pos)
    this.ctx.mover.yaw = this.main.yaw
  }

  /** 没开打：卧在池里呼吸 */
  private lie(b: Body, ms: number): void {
    b.act.t += ms
  }

  /** 被扇开、撞开的滑动；不出砚面、不进竹桩 */
  private slide(b: Body, dt: number): void {
    if (b.push.lengthSq() > 1e-4) {
      b.pos.addScaledVector(b.push, dt)
      b.push.multiplyScalar(Math.exp(-4 * dt))
    }
    this.keepIn(b, b.act.k === 'roll' && b.act.ph === 'go' ? 0 : 1)
  }

  /** 夹在砚面里；k = 1 时也绕开竹桩 */
  private keepIn(b: Body, k: number): void {
    const r = b.radius * 0.8
    b.pos.x = Math.min(INNER.x1 - r, Math.max(INNER.x0 + r, b.pos.x))
    b.pos.z = Math.min(INNER.z1 - r * 0.6, Math.max(INNER.z0 + r, b.pos.z))
    if (k <= 0 || b.skewerT > 0) return
    for (const p of POSTS) {
      const dx = b.pos.x - p.x
      const dz = b.pos.z - p.z
      const d = Math.hypot(dx, dz)
      const min = p.r + r * 0.85
      if (d < min && d > 1e-4) {
        b.pos.x = p.x + (dx / d) * min
        b.pos.z = p.z + (dz / d) * min
      }
    }
  }

  /** 第一幕：卧在池里时回墨（只回到这一幕的顶） */
  private regenInPool(ms: number): void {
    const a = this.main
    if (a.act.k === 'rest' && a.act.ph === 'lie' && poolS(a.pos.x, a.pos.z) < 0.6) {
      a.ink = Math.min(this.ceil(), a.ink + (T.restRegen * ms) / 1000)
    }
  }

  // ───────────── 想下一招、做这一招 ─────────────

  private think(b: Body, ms: number, dt: number): void {
    const a = b.act
    a.t += ms
    switch (a.k) {
      case 'idle':
        if (a.ph === 'rise') {
          b.sink = Math.max(0, b.sink - ms / 700)
          if (a.t < 700) return
        }
        if (b.cool <= 0) this.choose(b)
        return
      case 'ooze':
        return this.doOoze(b, ms, dt)
      case 'rest':
        return this.doRest(b, ms, dt)
      case 'roll':
        return this.doRoll(b, ms, dt)
      case 'fling':
        return this.doFling(b, ms)
      case 'swell':
        return this.doSwell(b, ms)
      case 'seek':
        return this.doSeek(b, ms, dt)
      case 'pushed':
        if (a.t > 900) {
          b.act = newAct('idle')
          b.cool = 300
        }
        return
    }
  }

  private windup(id: string): number {
    const w = this.move(id).windupMs
    return this.phase === 3 ? w * T.p3Windup : w
  }

  /** 挑下一招 */
  private choose(b: Body): void {
    const p = this.player()
    if (!p) return
    const half = b.size < 0.95
    const d = Math.hypot(p.x - b.pos.x, p.z - b.pos.z)
    // 第一幕：三招之后回池里卧下
    if (this.phase === 1 && this.movesSinceRest >= T.movesBeforeRest) {
      this.movesSinceRest = 0
      const act = newAct('rest', 'go')
      act.to.copy(this.home)
      b.act = act
      return
    }
    const rollClear = this.rollLineClear(b, p)
    const w = { roll: 0, fling: 0, swell: 0, ooze: 0 }
    if (rollClear && d > 4.5) w.roll = 3
    // 贴着它也会滚——从人身上碾过去。原来 4.5 米以内只会涨（1.4 秒、跳得过），贴身砍它几乎不用挪：
    // 真按键的“贴身竖劈 + 轻笔”和“引去竹桩”一样快。现在贴着它砍要读双钩、侧身让开；人背后要是有竹桩，它就串上去（考站位）
    else if (rollClear && d > 2 && !half) w.roll = 2
    if (d > 3.5 && d < 16) w.fling = 2
    if (!half && d < 7.5) w.swell = d < 5 ? 4 : 2.5
    if (half && d < 4) w.fling += 1
    if (d > 13 || (w.roll + w.fling + w.swell === 0)) w.ooze = 2
    // 只剩“甩”可选（贴着砚边、竹桩挡着滚的路）：也会往砚心挪出来。不然两半能缩在角里一直甩下去（boss-mozhu 测试里 144 Hz 的一号就这样耗了十分钟）
    const pinned = w.ooze === 0 && w.roll === 0 && w.swell === 0
    if (pinned) w.ooze = 1.2
    if (this.firstMove && w.roll > 0) {
      w.fling = 0
      w.swell = 0
      w.ooze = 0
    }
    // 别老是同一招
    const k0 = this.lastMove as keyof typeof w
    if (k0 in w) w[k0] *= 0.35
    const sum = w.roll + w.fling + w.swell + w.ooze
    let r = this.rng() * sum
    let pick: ActKind = 'ooze'
    for (const k of ['roll', 'fling', 'swell', 'ooze'] as const) {
      r -= w[k]
      if (r <= 0 && w[k] > 0) {
        pick = k
        break
      }
    }
    // 出手要令牌（同时最多两只；分开以后还有墨滴崽一起抢）
    if (pick !== 'ooze' && !this.takeToken(b)) {
      const act = newAct('ooze')
      act.to.copy(p)
      act.maxMs = 600
      b.act = act
      return
    }
    this.firstMove = false
    this.lastMove = pick
    if (pick === 'ooze') {
      const act = newAct('ooze', pinned ? 'out' : '')
      if (pinned) act.to.set(b.pos.x + (ARENA.cx - b.pos.x) * 0.6, b.pos.y, b.pos.z + (ARENA.cz - b.pos.z) * 0.6)
      else act.to.copy(p)
      act.maxMs = 1800
      b.act = act
      return
    }
    if (this.phase === 1) this.movesSinceRest++
    if (pick === 'roll') this.startRoll(b, p)
    else if (pick === 'fling') this.startFling(b, p)
    else this.startSwell(b)
  }

  private takeToken(b: Body): boolean {
    const c = this.g.combat
    if (!c) return false
    if (b.token) return true
    b.token = c.requestToken(b.id)
    return b.token
  }

  private release(b: Body): void {
    if (b.token) this.g.combat?.releaseToken(b.id)
    b.token = false
  }

  /** 从 b 到主角这一段上有没有竹桩挡着（挡着就不滚：它也不傻） */
  private rollLineClear(b: Body, p: THREE.Vector3): boolean {
    const dx = p.x - b.pos.x
    const dz = p.z - b.pos.z
    const d = Math.hypot(dx, dz)
    if (d < 1e-3) return false
    for (const post of POSTS) {
      const t = ((post.x - b.pos.x) * dx + (post.z - b.pos.z) * dz) / (d * d)
      if (t <= 0 || t >= 1) continue
      const px = b.pos.x + dx * t - post.x
      const pz = b.pos.z + dz * t - post.z
      if (Math.hypot(px, pz) < post.r + 1.85 * b.size * 0.75) return false
    }
    return true
  }

  // —— 挪 ——

  private steer(b: Body, to: THREE.Vector3, speed: number, dt: number): number {
    _v.set(to.x - b.pos.x, 0, to.z - b.pos.z)
    const d = _v.length()
    if (d < 1e-3) return 0
    _v.divideScalar(d)
    // 绕开竹桩：前面 4 米内的竹桩推开一点
    for (const p of POSTS) {
      _w.set(b.pos.x - p.x, 0, b.pos.z - p.z)
      const pd = _w.length()
      const clear = p.r + b.radius * 0.85 + 1.2
      if (pd < clear + 2 && _w.dot(_v) < 0) _v.addScaledVector(_w.divideScalar(pd), 0.9 * (1 - Math.max(0, pd - clear) / 2))
    }
    _v.normalize()
    const step = Math.min(d, speed * dt)
    b.pos.addScaledVector(_v, step)
    b.yaw = turnToward(b.yaw, Math.atan2(-_v.x, -_v.z), dt * 3)
    b.stretch = 1 + 0.08 * Math.sin(b.act.t * 0.006)
    return d
  }

  private oozeSpeed(b: Body): number {
    return b.size < 0.95 ? T.oozeHalf : this.phase === 3 ? T.oozeP3 : T.ooze
  }

  private doOoze(b: Body, ms: number, dt: number): void {
    const a = b.act
    const p = this.player()
    // 'out'：从边上、角里往砚心挪（目标定死）；平常是朝人挪到 6.5 米
    if (p && a.ph !== 'out') a.to.copy(p)
    const d = this.steer(b, a.to, this.oozeSpeed(b), dt)
    if (d < (a.ph === 'out' ? 0.8 : 6.5) || a.t > (a.maxMs || 1800)) {
      b.act = newAct('idle')
      b.cool = 150
    }
    void ms
  }

  private doRest(b: Body, ms: number, dt: number): void {
    const a = b.act
    if (a.ph === 'go') {
      const d = this.steer(b, a.to, this.oozeSpeed(b), dt)
      b.sink = Math.max(0, b.sink - ms / 400)
      if (d < 0.6 || a.t > 4500) {
        a.ph = 'lie'
        a.t = 0
      }
      return
    }
    if (a.ph === 'lie') {
      b.sink = Math.min(1, b.sink + ms / 900)
      if (a.t > 400 && Math.floor((a.t - ms) / 1500) !== Math.floor(a.t / 1500)) arena.stir(b.pos.x, b.pos.z, 1, this.g.pace.pacedNow / 1000)
      if (a.t > T.restMs) {
        b.act = newAct('idle', 'rise')
        b.cool = 200
      }
    }
  }

  // —— 滚 ——

  private startRoll(b: Body, p: THREE.Vector3): void {
    const a = newAct('roll', 'windup')
    const half = b.size < 0.95
    const len = half ? T.rollLenHalf : T.rollLen
    _v.set(p.x - b.pos.x, 0, p.z - b.pos.z).normalize()
    const start = b.pos.clone()
    const path = [start]
    if (this.phase === 3) {
      // 溃：滚过人身后三米，往开阔的那边折 45°
      const d1 = Math.min(len * 0.6, Math.hypot(p.x - b.pos.x, p.z - b.pos.z) + 3)
      const mid = start.clone().addScaledVector(_v, d1)
      const left = _w.set(-_v.z, 0, _v.x)
      // 场子中心在 left 那一侧就往 left 折（开阔），否则往另一边
      const toC = (ARENA.cx - mid.x) * left.x + (ARENA.cz - mid.z) * left.z
      const turn = (toC >= 0 ? 1 : -1) * 45 * DEG
      const d2 = new THREE.Vector3(_v.x * Math.cos(turn) + left.x * Math.sin(turn), 0, _v.z * Math.cos(turn) + left.z * Math.sin(turn)).normalize()
      path.push(mid, mid.clone().addScaledVector(d2, len - d1))
    } else path.push(start.clone().addScaledVector(_v, len))
    this.clipPath(path, b)
    a.path = path
    a.len = pathLen(path)
    b.yaw = Math.atan2(-_v.x, -_v.z)
    b.act = a
    const ms = this.windup('mozhu.roll')
    const tp = path.map((q) => q.clone().setY(floorAt(q.x, q.z) + 0.05))
    const h = this.g.combat?.telegraph({ owner: b.id, kind: 'double', ms, path: tp })
    if (h) b.tele.push(h)
  }

  /** 路径截在砚面里（碰到砚边就停在那儿） */
  private clipPath(path: THREE.Vector3[], b: Body): void {
    const r = 1.85 * b.size * 0.8
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]
      const c = path[i]
      let t = 1
      const dx = c.x - a.x
      const dz = c.z - a.z
      if (c.x > INNER.x1 - r) t = Math.min(t, (INNER.x1 - r - a.x) / dx)
      if (c.x < INNER.x0 + r) t = Math.min(t, (INNER.x0 + r - a.x) / dx)
      if (c.z > INNER.z1 - r * 0.6) t = Math.min(t, (INNER.z1 - r * 0.6 - a.z) / dz)
      if (c.z < INNER.z0 + r) t = Math.min(t, (INNER.z0 + r - a.z) / dz)
      t = Math.max(0, t)
      if (t < 1) {
        c.set(a.x + dx * t, c.y, a.z + dz * t)
        path.length = i + 1
        return
      }
    }
  }

  private doRoll(b: Body, ms: number, dt: number): void {
    const a = b.act
    const wind = this.windup('mozhu.roll')
    if (a.ph === 'windup') {
      // 团起来、往后缩一下
      b.ball = Math.min(1, b.ball + ms / 380)
      b.sink = Math.max(0, b.sink - ms / 300)
      b.roll -= (ms / 1000) * 1.2 * Math.sin((a.t / wind) * Math.PI)
      b.squash = 0.12 * smoothstep(0.5, 1, a.t / wind)
      if (a.t >= wind) {
        a.ph = 'go'
        a.t = 0
        a.speed = 0
        a.seg = 1
        a.run = 0
        b.squash = 0
        b.tele.length = 0
      }
      return
    }
    if (a.ph === 'go') {
      a.speed = Math.min(T.rollSpeed, a.speed + T.rollSpeed * (ms / 160))
      let step = a.speed * dt
      while (step > 1e-6 && a.seg < a.path.length) {
        const to = a.path[a.seg]
        _v.set(to.x - b.pos.x, 0, to.z - b.pos.z)
        const d = _v.length()
        if (d <= step) {
          b.pos.x = to.x
          b.pos.z = to.z
          step -= d
          a.seg++
        } else {
          _v.divideScalar(d)
          b.pos.addScaledVector(_v, step)
          b.yaw = turnToward(b.yaw, Math.atan2(-_v.x, -_v.z), dt * 14)
          step = 0
        }
      }
      a.run += a.speed * dt
      b.roll += (a.speed * dt) / (1.85 * b.size)
      b.stretch = 1 + 0.12 * (a.speed / T.rollSpeed)
      // 竹桩：滚进去就串住
      for (let i = 0; i < POSTS.length; i++) {
        const post = POSTS[i]
        if (segCircle(b.prev, b.pos, post.x, post.z, post.r + 1.85 * b.size * 0.72)) {
          this.skewer(b, i)
          return
        }
      }
      // 碰着人
      if (!a.hit) {
        const p = this.player()
        if (p) {
          const r = 1.85 * b.size + 0.3
          const dd = Math.hypot(p.x - b.pos.x, p.z - b.pos.z)
          if (dd < r && p.y < b.pos.y + 3.7 * b.size && p.y > b.pos.y - 1) {
            a.hit = true
            this.hitPlayer(b.combatant, this.move('mozhu.roll'), b.yaw, -0.5, 3.8 * b.size)
          }
        }
      }
      if (a.seg >= a.path.length) {
        // 走完了：撞在砚边上就摊一下，否则收住
        const end = a.path[a.path.length - 1]
        const atRim = end.x <= INNER.x0 + 1.85 * b.size || end.x >= INNER.x1 - 1.85 * b.size || end.z >= INNER.z1 - 1.85 * b.size * 0.8 || end.z <= INNER.z0 + 1.85 * b.size
        a.ph = atRim ? 'splat' : 'recover'
        a.t = 0
      }
      return
    }
    if (a.ph === 'skewer') {
      // 串住：挣几下
      b.stretch = 1
      b.squash = 0.18 + 0.06 * Math.sin(a.t * 0.012)
      if (Math.floor((a.t - ms) / 700) !== Math.floor(a.t / 700)) {
        b.blob.jiggle(_v.set(Math.sin(a.t), 0.3, Math.cos(a.t)), 0.4)
        const post = POSTS[b.skewerPost]
        if (post) arena.shakePost(b.skewerPost, 0.6, b.pos.x - post.x, b.pos.z - post.z)
      }
      if (b.skewerT <= 0) {
        a.ph = 'recover'
        a.t = 0
        b.skewerPost = -1
        // 挣开：往后弹一步
        const post = POSTS.find((q) => Math.hypot(q.x - b.pos.x, q.z - b.pos.z) < 3)
        if (post) b.push.set(b.pos.x - post.x, 0, b.pos.z - post.z).normalize().multiplyScalar(4)
      }
      return
    }
    if (a.ph === 'splat') {
      b.stretch = 1
      b.squash = 0.3 * (1 - smoothstep(0, 700, a.t))
      if (a.t > 700) {
        a.ph = 'recover'
        a.t = 0
      }
      return
    }
    // recover：散开回卧着
    b.ball = Math.max(0, b.ball - ms / 600)
    b.stretch += (1 - b.stretch) * Math.min(1, dt * 6)
    b.squash *= Math.exp(-dt * 6)
    const rec = this.phase === 3 ? this.move('mozhu.roll').recoverMs * 0.7 : this.move('mozhu.roll').recoverMs
    if (a.t > rec) this.endMove(b)
  }

  private skewer(b: Body, i: number): void {
    const post = POSTS[i]
    const a = b.act
    _v.set(b.pos.x - post.x, 0, b.pos.z - post.z)
    if (_v.lengthSq() < 1e-6) _v.set(0, 0, -1)
    _v.normalize()
    b.pos.set(post.x + _v.x * 0.5, b.pos.y, post.z + _v.z * 0.5)
    a.ph = 'skewer'
    a.t = 0
    b.skewerT = T.skewerMs
    b.skewerPost = i
    b.blob.jiggle(_v.negate(), 0.9)
    arena.shakePost(i, 1, -_v.x, -_v.z)
    for (const h of b.tele) h.cancel()
    b.tele.length = 0
    // 竹子穿过去，自己掉一口墨（引它撞桩本身就是一下，不只是开了 3 秒的窗）
    this.drain(b, T.skewerInk)
    // 串上的那一下要听得见、看得见（原来只有竹子摇）：竹竿空空一声（木鱼压低）、墨闷一声、镜头一震
    this.g.audio?.play('muyu', { pos: b.pos, volume: 0.9, pitch: 0.62 })
    this.g.audio?.play('ink.drop', { pos: b.pos, volume: 0.8, pitch: 0.5 })
    this.g.player?.rig.shake?.(0.5)
  }

  // —— 甩 ——

  private startFling(b: Body, p: THREE.Vector3): void {
    const a = newAct('fling', 'windup')
    _v.set(p.x - b.pos.x, 0, p.z - b.pos.z)
    const d = Math.max(0.1, _v.length())
    _v.divideScalar(d)
    b.yaw = Math.atan2(-_v.x, -_v.z)
    const side = _w.set(-_v.z, 0, _v.x)
    const ms = this.windup('mozhu.fling')
    const top = b.pos.clone()
    top.y += b.height * 0.85
    for (const k of [-1, 0, 1]) {
      const t = new THREE.Vector3(p.x, 0, p.z).addScaledVector(side, k * 1.5).addScaledVector(_v, k === 0 ? 0 : -0.6)
      t.x = Math.min(INNER.x1, Math.max(INNER.x0, t.x))
      t.z = Math.min(INNER.z1, Math.max(INNER.z0, t.z))
      t.y = floorAt(t.x, t.z)
      if (!Number.isFinite(t.y)) t.y = ARENA.floorY
      a.targets.push(t)
      const h = this.g.combat?.telegraph({ owner: b.id, kind: 'line', ms, path: [b.pos.clone().setY(b.pos.y + 0.05).addScaledVector(_v, b.radius * 0.9), t.clone().setY(t.y + 0.05)] })
      if (h) b.tele.push(h)
    }
    b.act = a
  }

  private doFling(b: Body, ms: number): void {
    const a = b.act
    const wind = this.windup('mozhu.fling')
    if (a.ph === 'windup') {
      b.lumps = Math.min(1, a.t / wind)
      b.sink = Math.max(0, b.sink - ms / 300)
      if (a.t >= wind) {
        a.ph = 'throw'
        a.t = 0
        b.tele.length = 0
      }
      return
    }
    if (a.ph === 'throw') {
      // 三滴，隔 110 毫秒
      while (a.thrown < 3 && a.t >= a.thrown * 110) {
        this.launch(b, a.targets[a.thrown])
        a.thrown++
        b.lumps = 1 - a.thrown / 3
        b.blob.jiggle(_v.set(0, 1, 0), 0.25)
      }
      if (a.thrown >= 3) {
        a.ph = 'recover'
        a.t = 0
      }
      return
    }
    b.lumps = 0
    if (a.t > this.move('mozhu.fling').recoverMs) this.endMove(b)
  }

  private launch(b: Body, to: THREE.Vector3): void {
    const d = this.drops.find((q) => !q.alive)
    if (!d) return
    d.alive = true
    d.back = false
    d.owner = b
    d.from.copy(b.pos)
    d.from.y += b.height * 0.85
    d.to.copy(to)
    d.pos.copy(d.from)
    d.t = 0
    const dist = Math.hypot(to.x - d.from.x, to.z - d.from.z)
    d.dur = 0.5 + dist * 0.025
    d.arcH = 1.5 + dist * 0.12
  }

  private stepDrops(dt: number): void {
    const p = this.player()
    for (const d of this.drops) {
      if (!d.alive) continue
      d.t += dt
      const k = Math.min(1, d.t / d.dur)
      const ox = d.pos.x
      const oy = d.pos.y
      const oz = d.pos.z
      d.pos.lerpVectors(d.from, d.to, k)
      d.pos.y += d.arcH * 4 * k * (1 - k)
      d.vel.set(d.pos.x - ox, d.pos.y - oy, d.pos.z - oz).divideScalar(dt)
      if (!d.back && p) {
        // 落到人身上
        const dy = d.pos.y - Math.min(Math.max(d.pos.y, p.y + 0.2), p.y + 1.5)
        const dd = Math.hypot(d.pos.x - p.x, dy, d.pos.z - p.z)
        if (dd < 0.32 + 0.3) {
          const yaw = Math.atan2(-d.vel.x, -d.vel.z)
          const out = this.hitPlayer(d.c, this.move('mozhu.drop'), yaw, -1, 1)
          if (out === 'parried') {
            // 接住了：弹回去，打它自己
            d.back = true
            d.from.copy(d.pos)
            const o = d.owner.active ? d.owner : this.main
            d.to.copy(o.pos)
            d.to.y += o.height * 0.5
            d.t = 0
            d.dur = 0.42
            d.arcH = 0.8
            continue
          }
          if (out) {
            d.alive = false
            continue
          }
        }
      }
      if (d.back) {
        // 弹回去：追着它
        const o = d.owner.active ? d.owner : this.main
        d.to.set(o.pos.x, o.pos.y + o.height * 0.5, o.pos.z)
        if (k >= 1) {
          d.alive = false
          this.hitPlayerSide(d)
        }
        continue
      }
      if (k >= 1) {
        d.alive = false
        arena.stain(d.pos.x, d.pos.z, 0.55, 1)
      }
    }
  }

  /** 接回去的墨滴落在墨猪身上：主角阵营的一下 */
  private hitPlayerSide(d: Drop): void {
    const c = this.g.combat
    if (!c) return
    c.strike(d.c, this.move('mozhu.drop.back'), Math.atan2(-d.vel.x, -d.vel.z))
  }

  // —— 涨 ——

  private startSwell(b: Body): void {
    const a = newAct('swell', 'windup')
    a.waves = this.phase === 3 ? 2 : 1
    b.act = a
    const ms = this.windup('mozhu.swell')
    const h = this.g.combat?.telegraph({ owner: b.id, kind: 'double', ms, ring: { center: b.pos.clone().setY(b.pos.y + 0.05), radius: T.waveR } })
    if (h) b.tele.push(h)
  }

  private doSwell(b: Body, ms: number): void {
    const a = b.act
    const wind = this.windup('mozhu.swell')
    if (a.ph === 'windup') {
      const k = Math.min(1, a.t / wind)
      b.swell = a.wave === 0 ? k * k : 0.55 + 0.45 * k
      b.sink = Math.max(0, b.sink - ms / 300)
      if (a.t >= wind) this.burst(b)
      return
    }
    if (a.ph === 'burst') {
      b.swell = Math.max(0, b.swell - ms / 260)
      const next = this.phase === 3 ? 560 : 0
      if (a.wave + 1 < a.waves && a.t >= 120) {
        a.wave++
        a.ph = 'windup'
        a.t = wind - next
        const h = this.g.combat?.telegraph({ owner: b.id, kind: 'double', ms: next, ring: { center: b.pos.clone().setY(b.pos.y + 0.05), radius: T.waveR } })
        if (h) b.tele.push(h)
        return
      }
      if (a.t > 420) {
        a.ph = 'recover'
        a.t = 0
      }
      return
    }
    b.swell = Math.max(0, b.swell - ms / 300)
    const rec = this.move('mozhu.swell').recoverMs * (this.phase === 3 ? 0.7 : 1)
    if (a.t > rec) this.endMove(b)
  }

  private burst(b: Body): void {
    const a = b.act
    a.ph = 'burst'
    a.t = 0
    b.tele.length = 0
    b.blob.jiggle(_v.set(0, 1, 0), 0.5)
    const w = this.waves.find((q) => !q.on) ?? this.waves[0]
    w.on = true
    w.owner = b
    w.r = b.radius * 0.7
    w.from = w.r
    w.hit = false
    w.life = 1
    w.mesh.mesh.visible = true
    w.mesh.mesh.position.set(b.pos.x, floorAt(b.pos.x, b.pos.z), b.pos.z)
    // 破的地方自己也湿一片（墨浪只湿它推过的那一圈，不补的话圈心留一块白）
    arena.stain(b.pos.x, b.pos.z, w.r + 0.4, 0.6)
    if (poolS(b.pos.x, b.pos.z) < 1.2 && this.phase < 3) arena.stir(b.pos.x, b.pos.z, 1.5, this.g.pace.pacedNow / 1000)
  }

  private stepWaves(dt: number): void {
    const p = this.player()
    for (const w of this.waves) {
      if (!w.on) continue
      const r0 = w.r
      w.r += T.waveSpeed * dt
      const fade = smoothstep(T.waveR * 0.75, T.waveR + 0.6, w.r)
      w.life = 1 - fade
      w.mesh.u.uR.value = w.r
      // 散的时候是塌下去、渗进砚面（不是变淡浮着：那样像个半透明的游泳圈）。只是样子，判定看 T.waveFeet
      w.mesh.u.uH.value = 0.75 * (1 - 0.9 * fade)
      w.mesh.u.uLife.value = w.life
      // 墨浪推过去的地方湿一圈
      {
        const o = w.mesh.mesh.position
        const steps = Math.ceil((w.r * Math.PI * 2) / 0.6)
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2
          arena.stain(o.x + Math.cos(a) * w.r, o.z + Math.sin(a) * w.r, 0.5, 0.75 * w.life)
        }
      }
      if (p && !w.hit && w.owner) {
        const o = w.mesh.mesh.position
        const d = Math.hypot(p.x - o.x, p.z - o.z)
        // 浪头扫过人：人的脚低（没跳）才算
        if (d + 0.3 >= r0 && d - 0.3 <= w.r && d <= T.waveR + 0.3) {
          const feet = p.y - floorAt(p.x, p.z)
          if (Number.isFinite(feet) && feet < T.waveFeet) {
            w.hit = true
            this.hitPlayer(w.owner.combatant, this.move('mozhu.swell'), 0, -0.6, 0.6)
          } else if (d < w.r - 0.4) w.hit = true
        }
      }
      if (w.r > T.waveR + 0.6) {
        w.on = false
        w.mesh.mesh.visible = false
      }
    }
  }

  private endMove(b: Body): void {
    this.release(b)
    b.act = newAct('idle')
    b.cool = this.phase === 3 ? 250 : this.phase === 2 ? 700 : 450
    b.ball = 0
    b.swell = 0
    b.lumps = 0
    b.squash = 0
    b.stretch = 1
    // 第二幕：合着涨完一下，再分开（崽不再补：一进第二幕带出来的那四只就是全部）
    if (this.phase === 2 && this.state === 'fight' && !this.bodies[1].active) this.splitNow(false)
  }

  /**
   * 人不能穿过它：贴着身子软软地推出去（墨是软的，不是墙）。
   * 第三幕的过场里也调（mozhu-scenes 的 phaseScene）：过场时 fixedUpdate 停着，两半撞回一团正好合在人身上的话，
   * 人要在黑团里埋到过场演完（和第二幕分开时压人是同一类）。
   * extra：再多让出这么远（米）。过场里合回去的那一下身子又抖又压扁，画出来的比碰撞的圆鼓出一截，打斗里的 0.35 不够
   */
  pushPlayer(dt: number, extra = 0): void {
    const s = this.g.player?.state
    if (!s || this.g.player.carrying) return
    const p = s.position
    for (const b of this.bodies) {
      if (!b.active) continue
      if (p.y > b.pos.y + b.height * 0.9 || p.y + 1.6 < b.pos.y) continue
      const dx = p.x - b.pos.x
      const dz = p.z - b.pos.z
      const d = Math.hypot(dx, dz)
      const min = (d > 1e-4 ? b.radiusToward(dx, dz) : b.radius) * 0.92 + 0.35 + extra
      if (d >= min) continue
      const k = Math.min(min - d, 9 * dt)
      const nx = d > 1e-4 ? dx / d : -Math.sin(b.yaw)
      const nz = d > 1e-4 ? dz / d : -Math.cos(b.yaw)
      p.x += nx * k
      p.z += nz * k
    }
  }

  // ───────────── 第二幕：两半 ─────────────

  private stepHalves(ms: number): void {
    const [a, b] = this.bodies
    if (!b.active) return
    this.mergeT += ms
    // 想合：两半都闲着的时候，往中间挪
    if (this.mergeT > T.mergeEvery && a.act.k === 'idle' && b.act.k === 'idle') {
      this.mergeT = 0
      for (const x of [a, b]) {
        this.release(x)
        const act = newAct('seek')
        x.act = act
      }
    }
    // 碰上了就合（滚着的不算）
    const d = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)
    if (d < (a.radius + b.radius) * 0.8 && a.act.k !== 'roll' && b.act.k !== 'roll') this.mergeNow(true)
  }

  private doSeek(b: Body, ms: number, dt: number): void {
    const o = b === this.main ? this.bodies[1] : this.main
    if (!o.active) {
      b.act = newAct('idle')
      return
    }
    const mid = _w.copy(b.pos).add(o.pos).multiplyScalar(0.5)
    this.steer(b, mid, 2.2, dt)
    if (b.act.t > 4500) {
      b.act = newAct('idle')
      b.cool = 400
    }
    void ms
  }

  /** 分开：主体缩成半只，另一半从它身上撕下来；带上墨滴崽 */
  splitNow(withPups: boolean): void {
    const [a, b] = this.bodies
    const total = this.total
    const side = _v.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw))
    // 顺着“它→人”的横向分开，两半都不落在人身上（原来顺着它自己的横向，人站在侧面时一半正砸在人身上；
    // 那一刻在过场里，推开要等过场演完，人在黑团里埋一秒）
    const pl = this.player()
    if (pl) {
      const tx = pl.x - a.pos.x
      const tz = pl.z - a.pos.z
      const tl = Math.hypot(tx, tz)
      if (tl > 1e-3) side.set(-tz / tl, 0, tx / tl)
    }
    a.size = T.halfSize
    a.blob.setSize(T.halfSize)
    b.size = T.halfSize
    b.blob.setSize(T.halfSize)
    b.active = true
    b.blob.mesh.visible = true
    b.pos.copy(a.pos).addScaledVector(side, -2.4)
    a.pos.addScaledVector(side, 2.4)
    b.yaw = a.yaw
    a.ink = total / 2
    b.ink = total / 2
    a.inkMax = T.inkMax / 2
    b.inkMax = T.inkMax / 2
    for (const x of [a, b]) {
      // 人贴着它站时，两半各自再往外让到离人一个身子加 0.6 米
      if (pl) {
        const ox = x.pos.x - pl.x
        const oz = x.pos.z - pl.z
        const ol = Math.hypot(ox, oz)
        const need = x.radiusToward(ox, oz) + 0.6
        if (ol > 1e-3 && ol < need) x.pos.set(pl.x + (ox / ol) * need, x.pos.y, pl.z + (oz / ol) * need)
      }
      this.keepIn(x, 1)
      x.act = newAct('idle')
      x.cool = 600
      x.ball = 0
      x.swell = 0
      x.pinch = 0
      x.sink = 0
    }
    b.cool = 1600
    this.register(b)
    this.mergeT = 0
    if (withPups) this.topUpPups()
  }

  /** 墨滴崽：每半只带两只（最多四只活着） */
  topUpPups(): void {
    const en = this.g.enemies
    if (!en) return
    this.pups = this.pups.filter((id) => en.list().some((e) => e.combatant.id === id && e.state !== 'resolved' && e.state !== 'broken'))
    for (const half of this.bodies) {
      if (!half.active) continue
      for (let k = 0; k < 2 && this.pups.length < 4; k++) {
        const ang = half.yaw + (k ? 2.2 : -2.2)
        const pos = half.pos.clone().add(_v.set(-Math.sin(ang) * 2.8, 0, -Math.cos(ang) * 2.8))
        pos.x = Math.min(INNER.x1 - 0.5, Math.max(INNER.x0 + 0.5, pos.x))
        pos.z = Math.min(INNER.z1 - 0.5, Math.max(INNER.z0 + 0.5, pos.z))
        pos.y = floorAt(pos.x, pos.z) + 0.2
        const id = `${MOZHU_ID}-pup-${++this.pupSeq}`
        try {
          en.spawnSync('modi', pos, { id, encounter: ENCOUNTER, yaw: ang })
          this.pups.push(id)
        } catch (e) {
          console.warn('[mozhu] 墨滴崽生不出来', e)
          return
        }
      }
    }
  }

  /** 合：b 并进 a。回墨（不过这一幕的顶）。gain = 碰上了回的那一口 */
  mergeNow(gain: boolean): void {
    const [a, b] = this.bodies
    if (!b.active) return
    const total = this.total + (gain ? T.mergeGain : 0)
    a.pos.add(b.pos).multiplyScalar(0.5)
    this.release(a)
    this.dropTele(a)
    this.hideHalf()
    const size = this.phase === 3 ? T.p3Size : 1
    a.size = size
    a.blob.setSize(size)
    a.ink = Math.min(this.ceil(), total)
    a.inkMax = T.inkMax
    a.act = newAct('idle')
    a.cool = 500
    a.blob.jiggle(_v.set(0, 1, 0), 0.8)
    this.keepIn(a, 1)
    if (this.phase === 2 && this.state === 'fight') {
      // 合着涨一下（真涨、真破），涨完的 endMove 里再分开；拿不到令牌就先闲着，下一招之后分
      if (this.takeToken(a)) this.startSwell(a)
      else a.act = newAct('idle', 'merged')
    }
  }

  // ───────────── 换幕 ─────────────

  /** 进入第 n 幕（过场的 finish 里调；scene = 过场已经把样子摆好了） */
  enterPhase(n: 2 | 3, scene: boolean): void {
    if (this.state === 'done') return
    this.phase = n
    if (!scene) this.g.events.emit('boss:phase', { id: MOZHU_ID, phase: n })
    if (n === 2) {
      if (!this.bodies[1].active) this.splitNow(true)
    } else {
      if (this.bodies[1].active) this.mergeNow(false)
      const a = this.main
      a.size = T.p3Size
      a.blob.setSize(T.p3Size)
      a.ink = Math.min(a.ink, this.ceil())
      a.inkMax = T.inkMax
      arena.dry = 1
      arena.ink = 0
    }
    this.movesSinceRest = 0
    this.state = 'fight'
    for (const b of this.bodies) {
      if (!b.active) continue
      b.act = newAct('idle')
      b.cool = 700
    }
  }

  // ───────────── 收场（赢） ─────────────

  /** 赢了以后：墨猪没了，只剩石头（过场的 finish 里调） */
  finishWin(): void {
    this.state = 'done'
    this.engaged = false
    this.dropAll()
    for (const b of this.bodies) {
      b.active = false
      b.blob.mesh.visible = false
      this.unregister(b)
    }
  }

  // ───────────── 画 ─────────────

  lateUpdate(dt: number): void {
    // 墨滴
    this.dropField.begin()
    for (const d of this.drops) if (d.alive) this.dropField.add(d.pos, 0.3, d.vel)
    this.dropField.end()
    for (const b of this.bodies) {
      if (!b.active && this.state !== 'done') {
        b.blob.mesh.visible = false
        continue
      }
      const u = b.blob.u
      b.blob.place(b.pos, b.yaw)
      u.uBall.value = b.ball
      u.uSwell.value = b.swell
      u.uRoll.value = b.roll
      u.uStretch.value = b.stretch
      u.uSquash.value = b.squash
      u.uPinch.value = b.pinch
      u.uSink.value = b.sink
      u.uLumps.value = b.lumps
      u.uSlump.value = b.slump
      u.uJigT.value += dt
      u.uDry.value = this.phase === 3 ? 1 : 0
      // 墨量的飞白按整只的墨算（分开以后两半一样）
      u.uInk.value = 0.35 + 0.65 * (this.total / T.inkMax)
      // 枯笔骨
      const bone = Math.min(1, b.boneT / 600) * (b.boneT > 0 ? 1 : 0)
      u.uBone.value.set(b.bone.x, b.bone.y, b.bone.z, bone)
      // 竹骨
      const post = b.skewerPost >= 0 ? POSTS[b.skewerPost] : null
      const sk = b.skewerT > 0 && post ? Math.min(1, b.skewerT / 400, (T.skewerMs - b.skewerT + 200) / 250) : 0
      if (post) {
        b.blob.toLocal(_v.set(post.x, b.pos.y, post.z), _w)
        u.uSkewer.value.set(_w.x, _w.z, post.spread, sk)
        u.uSkewerF.value.set(_w.x, _w.z, post.spread, sk)
      } else {
        u.uSkewer.value.w = 0
        u.uSkewerF.value.w = 0
      }
      u.uScratch.value.set(b.scratch.x, b.scratch.y, b.scratch.z, b.scratchT > 0 ? b.scratchT / 600 : 0)
      // 眼：卧在池里、沉着的时候闭着；醒着睁开，起手时瞪圆，被串住、挨了竖劈挤成两道；隔一阵眨一下
      const awake = (this.state === 'fight' || this.state === 'intro' || this.state === 'scene') && b.sink < 0.5 && b.slump < 0.3 && !(b.act.k === 'rest' && b.act.ph === 'lie')
      const now = this.g.pace.pacedNow + (b === this.main ? 0 : 1700)
      const blink = now % 4300 < 130
      const k = Math.min(1, dt * 9)
      b.eye += ((awake && !blink ? 1 : 0) - b.eye) * k
      b.eyeWide += ((b.act.ph === 'windup' ? 1 : 0) - b.eyeWide) * k
      b.eyeHurt += ((b.skewerT > 0 || b.boneT > (b.boneDry ? T.dryBoneMs : T.boneMs) - 700 ? 1 : 0) - b.eyeHurt) * Math.min(1, dt * 14)
      u.uEye.value.set(b.eye, b.eyeWide, b.eyeHurt, 0)
      b.lockPoint.copy(b.pos)
      b.lockPoint.y += b.height * 0.5
    }
    // 池里卧着的时候，墨面跟着它起伏
    const a = this.main
    if (a.active && poolS(a.pos.x, a.pos.z) < 1 && this.phase < 3) arena.ripple.x = a.pos.x
  }
}

// ───────────────────────────── 小工具 ─────────────────────────────

function turnToward(yaw: number, to: number, k: number): number {
  let d = to - yaw
  d = Math.atan2(Math.sin(d), Math.cos(d))
  return yaw + d * Math.min(1, k)
}

function pathLen(path: THREE.Vector3[]): number {
  let s = 0
  for (let i = 1; i < path.length; i++) s += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z)
  return s
}

/** 线段 ab（水平）到圆心 (cx, cz) 的最近距离 < r */
function segCircle(a: THREE.Vector3, b: THREE.Vector3, cx: number, cz: number, r: number): boolean {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const L = dx * dx + dz * dz
  let t = L > 1e-9 ? ((cx - a.x) * dx + (cz - a.z) * dz) / L : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(a.x + dx * t - cx, a.z + dz * t - cz) < r
}

// ───────────────────────────── 大脑 ─────────────────────────────

let current: MozhuBoss | null = null

/** 正在场上的墨猪（调试、测试、过场用） */
export function mozhu(): MozhuBoss | null {
  return current
}

const create: EnemyFactory = (ctx) => {
  const boss = new MozhuBoss(ctx)
  if (ctx.id === MOZHU_ID) current = boss
  const brain: EnemyBrain = {
    get combatant() {
      return boss.main.combatant
    },
    get state(): EnemyState {
      if (boss.state === 'done') return 'resolved'
      if (boss.state === 'dormant') return 'idle'
      const a = boss.main.act
      if (a.ph === 'windup') return 'windup'
      if (a.ph === 'go' || a.ph === 'throw' || a.ph === 'burst') return 'strike'
      if (a.ph === 'recover' || a.ph === 'skewer' || a.ph === 'splat') return 'recover'
      return 'alert'
    },
    update: (dt) => boss.update(dt),
    fixedUpdate: (dt) => boss.fixedUpdate(dt),
    lateUpdate: (dt) => boss.lateUpdate(dt),
    reset: () => {
      if (boss.state === 'done') return
      if (boss.engaged) boss.quit()
      boss.state = 'dormant'
      boss.resetFull()
    },
    resolve: () => {
      // 墨猪不会被收稿成“淡去”：只有赢（过场）
    },
    dispose: () => {
      for (const off of boss.offs) off()
      boss.offs.length = 0
      for (const b of boss.bodies) {
        b.unreg?.()
        b.blob.dispose()
        if (b.token) boss.g.combat?.releaseToken(b.id)
      }
      boss.dropField.mesh.parent?.remove(boss.dropField.mesh)
      for (const w of boss.waves) w.mesh.mesh.parent?.remove(w.mesh.mesh)
      if (current === boss) current = null
    },
  }
  return brain
}

export default create

// 调试：lb.mozhu() 看状态
debugExt('mozhu', () => {
  const b = current
  if (!b) return null
  return {
    state: b.state,
    phase: b.phase,
    engaged: b.engaged,
    total: +b.total.toFixed(3),
    inkMax: T.inkMax,
    pending: b.pending,
    pups: b.pups.slice(),
    movesSinceRest: b.movesSinceRest,
    bodies: b.bodies
      .filter((x) => x.active)
      .map((x) => ({
        id: x.id,
        pos: [+x.pos.x.toFixed(3), +x.pos.y.toFixed(3), +x.pos.z.toFixed(3)],
        yaw: +x.yaw.toFixed(3),
        act: x.act.k,
        ph: x.act.ph,
        t: Math.round(x.act.t),
        ink: +x.ink.toFixed(3),
        size: x.size,
        skewerT: Math.round(x.skewerT),
        skewerPost: x.skewerPost,
        boneT: Math.round(x.boneT),
        boned: x.boned,
        radius: +x.radius.toFixed(3),
        height: +x.height.toFixed(3),
        token: x.token,
        path: x.act.k === 'roll' ? x.act.path.map((q) => [+q.x.toFixed(2), +q.z.toFixed(2)]) : null,
      })),
    drops: b.drops.filter((d) => d.alive).map((d) => ({ pos: [+d.pos.x.toFixed(2), +d.pos.y.toFixed(2), +d.pos.z.toFixed(2)], back: d.back })),
    waves: b.waves.filter((w) => w.on).map((w) => ({ r: +w.r.toFixed(2), hit: w.hit })),
  }
})

// 调试用的手柄：测试里改墨、强行出招
debugExt('mozhuDebug', {
  boss: () => current,
  POSTS,
  ARENA,
  INNER,
  arena,
  floorAt,
  setInk(total: number) {
    const b = current
    if (!b) return
    const act = b.bodies.filter((x) => x.active)
    for (const x of act) x.ink = total / act.length
  },
  T,
  OUTLINE: OUTLINE_GROUP.mozhu,
  stone: STONE,
})
