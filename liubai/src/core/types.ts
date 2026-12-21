// 《留白》各模块共用的类型。
// 这里只放类型和常量，不放实现。改动这里的接口会影响所有模块，所以只加不删。
//
// 坐标约定：Y 朝上，单位是米。北 = -Z，东 = +X。
// 朝向 yaw：绕 Y 轴的弧度，yaw = 0 面朝 -Z（北），forward(yaw) = (-sin(yaw), 0, -cos(yaw))，
// 与 three.js 物体 rotation.y = yaw 时的本地 -Z 方向一致。
// 一天的时刻 timeOfDay ∈ [0,1)：0 = 子夜，0.25 = 日出，0.5 = 正午，0.75 = 日落。

import type * as THREE from 'three'
import type { MeshBVH } from 'three-mesh-bvh'
import type { Emitter } from './events'
import type { Input } from './input'
import type { OverlayFn } from '../player/avatar/anim'
import type { Scene, SceneEnd, SceneRunner } from '../game/scene'

export type { OverlayCtx, OverlayFn } from '../player/avatar/anim'
export type { Scene, SceneEnd, SceneRunner } from '../game/scene'

// ───────────────────────────── 颜料 ─────────────────────────────

/** 五种矿物颜料。顺序即着色器里 uPigCenter / uPigRadius 数组的下标。 */
export type PigmentId = 'green' | 'ochre' | 'blue' | 'red' | 'gold'

export const PIGMENT_ORDER: readonly PigmentId[] = ['green', 'ochre', 'blue', 'red', 'gold']

export interface PigmentInfo {
  index: number
  /** 颜料名：石绿、赭石、石青、朱砂、泥金 */
  name: string
  /** 矿物来源 */
  mineral: string
  /** 界面用的代表色（CSS 颜色） */
  css: string
}

export const PIGMENTS: Record<PigmentId, PigmentInfo> = {
  green: { index: 0, name: '石绿', mineral: '孔雀石', css: '#3f8f73' },
  ochre: { index: 1, name: '赭石', mineral: '赤铁矿', css: '#a8683a' },
  blue: { index: 2, name: '石青', mineral: '蓝铜矿', css: '#2f5f9a' },
  red: { index: 3, name: '朱砂', mineral: '辰砂', css: '#b5382a' },
  gold: { index: 4, name: '泥金', mineral: '金箔', css: '#c9a24a' },
}

// ───────────────────────────── 世界 ─────────────────────────────

export type SurfaceKind = 'grass' | 'rock' | 'sand' | 'wood' | 'water' | 'earth'

export type LandmarkKind =
  | 'pavilion' // 亭
  | 'hut' // 茅屋
  | 'bridge' // 桥（pos 为一端，end 为另一端）
  | 'stele' // 碑 / 题刻
  | 'peak' // 峰顶
  | 'waterfall' // 瀑布（pos 为瀑顶，end 为瀑底）
  | 'pillar' // 石峰（独立石柱）
  | 'gate' // 山门 / 牌坊
  | 'boat' // 小舟
  | 'vista' // 观景处（无建筑）

export interface Landmark {
  id: string
  kind: LandmarkKind
  /** 中文名，会出现在界面和长卷上 */
  name: string
  pos: THREE.Vector3
  /** 朝向（弧度），可选 */
  yaw?: number
  /** 第二个端点（桥、瀑布） */
  end?: THREE.Vector3
  /** 尺度提示（石峰高度、亭子大小等），由消费方解释 */
  scale?: number
  /** 任意附加参数 */
  data?: Record<string, number | string>
}

export interface PigmentSite {
  id: PigmentId
  pos: THREE.Vector3
  /** 所在地名，例如“苔岩洞” */
  place: string
}

export interface WaterBody {
  id: string
  /** 水面高度（世界 Y） */
  level: number
  /** 包围圆：只有圆内、且地面低于 level 的地方才算这片水 */
  center: THREE.Vector2
  radius: number
}

export interface Updraft {
  /** 气流柱底部中心 */
  pos: THREE.Vector3
  radius: number
  /** 气流柱高度 */
  height: number
  /** 中心处向上的风速（m/s） */
  strength: number
}

export interface ForestRegion {
  center: THREE.Vector2
  radius: number
  /** 0..1 */
  density: number
  kind: 'pine' | 'broadleaf' | 'bamboo' | 'maple' | 'mixed'
}

export interface Layout {
  /** 可游玩区域的半径（米）。超出后是“尚未落笔”的留白。 */
  playRadius: number
  spawn: { pos: THREE.Vector3; yaw: number }
  pigments: PigmentSite[]
  landmarks: Landmark[]
  waters: WaterBody[]
  updrafts: Updraft[]
  forests: ForestRegion[]
}

export interface World {
  /** 地形网格覆盖的正方形边长（米），以原点为中心 */
  readonly size: number
  /** 高度图分辨率（每边采样点数） */
  readonly resolution: number
  readonly layout: Layout
  /** 高度图纹理（R 通道 = 世界高度，单位米，FloatType）。着色器里用 uHeightTex 取。 */
  readonly heightTex: THREE.DataTexture

  /** 地形高度（不含石头、建筑）。超出范围时按边缘外推。 */
  heightAt(x: number, z: number): number
  /** 地形法线，写入 out 并返回。 */
  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3
  /** 地形坡度：0 = 平地，1 = 垂直（即 1 - normal.y）。 */
  slopeAt(x: number, z: number): number
  /** (x,z) 处的水面高度；没有水则返回 -Infinity。 */
  waterLevelAt(x: number, z: number): number
  /** 脚下材质，供脚步声和动画使用。 */
  surfaceAt(x: number, z: number): SurfaceKind

  /**
   * 登记一块静态碰撞体（世界空间矩阵）。只能在各系统的 init 阶段调用，
   * finalizeCollider() 之后再登记无效。
   */
  addCollider(geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4, tag?: string): void
  /** 合并所有静态碰撞体并建 BVH。由 Game 在布景系统初始化之后调用一次。 */
  finalizeCollider(): void
  /** 合并后的静态碰撞 BVH（世界空间）。finalizeCollider() 之前为 null。 */
  collider: MeshBVH | null
  /** 带 tag 登记的碰撞体在合并后顶点缓冲里的范围 [起, 止)；finalizeCollider() 之前或没有这个 tag 时为 null。 */
  colliderRange?(tag: string): [number, number] | null
}

// ───────────────────────────── 环境 ─────────────────────────────

export type WeatherKind = 'clear' | 'mist' | 'rain' | 'breeze'

export interface Env {
  /** 当前时刻 ∈ [0,1) */
  timeOfDay: number
  /** 时间流速倍率，0 = 停住 */
  timeScale: number
  /** 一个昼夜的现实秒数 */
  dayLength: number
  readonly sunDir: THREE.Vector3
  readonly moonDir: THREE.Vector3
  /** 0 = 白天，1 = 深夜 */
  readonly night: number
  readonly weather: WeatherKind
  /** 0..1 */
  readonly rain: number
  /** 0..1 地表潮湿程度 */
  readonly wetness: number
  /** 0..1 山间云气 */
  readonly mist: number

  /** 世界某处的风速（含上升气流），写入 out 并返回。 */
  windAt(pos: THREE.Vector3, out: THREE.Vector3): THREE.Vector3
  setTime(t: number): void
  setWeather(kind: WeatherKind, immediate?: boolean): void
}

// ───────────────────────────── 主角 ─────────────────────────────

export type MoveState =
  | 'ground' // 走、跑、冲刺
  | 'air' // 跳起或下落
  | 'climb' // 攀爬
  | 'mantle' // 翻上崖顶
  | 'glide' // 撑伞滑翔
  | 'swim' // 游泳
  | 'slide' // 陡坡滑落
  | 'still' // 过场中，不受玩家控制

export const PLAYER_DIM = {
  /** 碰撞胶囊半径 */
  radius: 0.32,
  /** 脚底到头顶 */
  height: 1.62,
  /** 眼睛高度 */
  eye: 1.45,
} as const

/** 主角的公开状态。由移动控制器每个物理步更新，其他模块只读。 */
export interface PlayerState {
  /** 脚底位置 */
  position: THREE.Vector3
  velocity: THREE.Vector3
  /** 身体朝向 */
  yaw: number
  move: MoveState
  /** 进入当前状态以来的秒数 */
  stateTime: number
  grounded: boolean
  groundNormal: THREE.Vector3
  surface: SurfaceKind
  /** 水平速率 */
  speed: number
  sprinting: boolean
  /** 气力 */
  stamina: number
  staminaMax: number
  /** 气力耗尽后的恢复期（此时不能冲刺、攀爬、滑翔） */
  exhausted: boolean
  /** 攀爬时的壁面法线（指向离开岩壁的方向） */
  climbNormal: THREE.Vector3
  /** 攀爬时在壁面上的速度（x 向右，y 向上） */
  climbVel: THREE.Vector2
  /** 伞张开的程度 0..1 */
  glide: number
  /** 脚底在水面以下的深度，不在水里为 0 */
  waterDepth: number
  /** 离地的秒数 */
  airTime: number
  /** 玩家意图的移动方向（世界空间水平单位向量 × 强度 0..1） */
  wish: THREE.Vector3
  /** 是否接受玩家输入 */
  control: boolean
  /**
   * 步态相位（单位：圈，一圈 = 左右各一步）。由控制器按移动距离累加：
   * 走跑时按步幅，攀爬时按手脚交替，游泳时按划水。模型据此摆腿，脚步事件在每半圈发出，二者因此同步。
   */
  gait: number
  /** 转身的角速度（弧度/秒，左转为正），模型用来做侧倾 */
  turnRate: number
  /** 翻上崖顶的进度 0..1，不在翻越时为 0 */
  mantle: number
  /** 落地冲击 0..1：落地瞬间按下落速度设定，随后很快衰减，模型用来做屈膝缓冲 */
  landing: number
  /** 撑伞俯冲的程度 0..1（滑翔中按住冲刺键）：模型据此身体前倾、伞面压低 */
  dive: number

  // ── 战斗（初值见 player/state.ts）──
  /** 形（生命）与上限。player.hurt 扣，歇处回满 */
  hp: number
  hpMax: number
  /** 墨（笔尖上的）与上限，0..inkMax */
  ink: number
  inkMax: number
  /** 笔湿了（打赢墨猪以后）：墨才显示、才能用 */
  inkUnlocked: boolean
  /** 正在做的招（MoveDef 的 id，或 'dodge' 'guard' 之类招式层自己的名字）；没有为 null */
  action: string | null
  /** 这一招开始以来的毫秒数（按 pace 走过的时间） */
  actionT: number
  /** 此刻无敌（让、点化） */
  iframe: boolean
  /** 此刻举着伞挡 */
  guarding: boolean
  /** 落白 0..1：0 = 好好的，1 = 化进纸里（levels/rest.ts 写，主角的材质读） */
  fade: number
  /** 笔在手里（player/avatar/weapon.ts 写）：腰间那支藏起来 */
  brushDrawn: boolean
}

export interface CameraRig {
  yaw: number
  pitch: number
  distance: number
  /** 立即把相机摆到主角身后，不做平滑 */
  snap(): void
  /** 过场用：接管相机。传 null 交还控制。给了 from：先切到 from，再从那里混到 view */
  override(view: { pos: THREE.Vector3; target: THREE.Vector3; fov?: number } | null, blendSeconds?: number, from?: { pos: THREE.Vector3; target: THREE.Vector3; fov?: number }): void
  /** 相机正被过场接管着（override 了一个机位、还没交还） */
  readonly overriding: boolean
  /** 锁定某个参战者（null 解开）；过场里也能先给，交还以后按它构图 */
  focus?(target: Combatant | null): void
  /** 震屏，amount 0..1（只转不移，按真实时间衰减） */
  shake?(amount: number): void
  /** 锁定的状态：目标、此刻看不看得见（锁定的点用） */
  readonly lock?: { readonly target: Combatant | null; readonly visible: boolean }
}

export interface PlayerApi {
  readonly state: PlayerState
  /** 主角模型的根节点 */
  readonly object: THREE.Object3D
  readonly rig: CameraRig
  teleport(pos: THREE.Vector3, yaw?: number): void
  setControl(enabled: boolean): void
  /** 调试用：冻结移动控制器（不再更新 state），此时可以直接改 state 来摆姿势、拍照 */
  frozen: boolean
  /** 增加气力上限并回满 */
  addStaminaMax(amount: number): void
  /**
   * 骑乘（坐船之类）：设了 pose 以后，移动控制器整个停下，每个物理步都把 pose 的位置、朝向写给主角，
   * 状态是 pose.move（默认 'still'），相机照常跟着。pose 对象会被一直读下去：改它的 pos / yaw 就是挪人。
   * 传 null 放下：就地站好（卡在东西里就往上、往旁边挪出来），速度清零，控制器接着跑。
   */
  carry(pose: CarryPose | null): void
  /** 正被 carry 着 */
  readonly carrying: boolean
  /** 发呆时头往这一点看（世界坐标，复制一份；挪动就再调一次），null 取消 */
  lookHint(pos: THREE.Vector3 | null): void
  /** 叠加姿势槽：fn 每帧在基本姿势之后、按登记先后调用，摆好姿势并返回自己的权重 0..1；传 null 移除 */
  overlay(name: string, fn: OverlayFn | null): void
  /** 某个关节（avatar/consts.ts 的 J）这一帧最终姿势下的世界矩阵，挂在手上、腰间的东西用 */
  joint(index: number, out: THREE.Matrix4): THREE.Matrix4
  /** 主角挨了一下（combat 调）：返回结果。实现在 player/action.ts */
  hurt(h: HitInfo): HitOutcome
  /**
   * 招式层的钩子：控制器每个物理步（分派到 stepGround / stepAir / stepClimb 之前）问它一次，
   * 拿到速度覆盖、转身锁、按键屏蔽。传 null 撤掉；不设时控制器的行为与没有招式层时逐位相同。见 ActionOverride
   */
  setActionHook(fn: ActionHook | null): void
  /**
   * 叠加的移动修正（墨摊、崖上的墨用）：控制器每个物理步问一遍所有修正（和招式层钩子同一处），
   * speedScale 乘到摇杆目标速度上（和钩子给的相乘），staminaScale 乘到控制器自己花的气上（冲刺、滑翔、攀爬、上纵、游泳）。
   * 返回撤掉它的函数。没有修正时控制器逐位照旧
   */
  addMoveModifier(fn: MoveModifier): () => void
}

/** PlayerApi.addMoveModifier：move = 这一步开始时的状态；返回 null = 这一步不管 */
export type MoveModifier = (move: MoveState) => { speedScale?: number; staminaScale?: number } | null

/**
 * 招式层给控制器的覆盖，一个物理步有效。不写的字段 = 不管（照控制器自己的）。
 * 坐标都是世界空间；速度单位 m/s。
 */
export interface ActionOverride {
  /** 水平速度覆盖（只看 x、z）。地面、空中都认；给了就不再按摇杆算目标速度 */
  vel?: { x: number; z: number } | null
  /** 追 vel 的加速度（m/s²）。不给 = 这一步直接设成 vel（根运动、冲步） */
  accel?: number
  /** 不覆盖速度时：摇杆目标速度乘这个数（蓄力、举伞时走得慢；攀爬时乘到攀爬速度上，0 = 停在壁上）。默认 1 */
  speedScale?: number
  /** 转身锁：这一步不按移动方向转身 */
  turnLock?: boolean
  /** 朝这个 yaw 转（锁定时面朝目标、软吸附）；给了就不按移动方向转。turnLock 优先 */
  yaw?: number | null
  /** 转向 yaw 的阻尼系数（1/秒），默认同地面转身 16；Infinity = 这一步直接转到 */
  turnRate?: number
  /** 这一步不起跳、不开伞、不攀爬上纵（跳键的缓冲留着，自己过期） */
  noJump?: boolean
  /** 这一步“松手”键归招式层（地面上的“让”）：不挂下崖沿、不收伞、不脱手；缓冲直接清掉 */
  noDrop?: boolean
  /** 这一步不冲刺 */
  noSprint?: boolean
  /** 这一步顶着墙也不抓上去（冲步撞墙不该变成攀爬） */
  noGrab?: boolean
  /** 空中：竖直速度覆盖（坠） */
  vy?: number | null
  /** 空中：收伞（坠的第一步） */
  closeGlide?: boolean
}

/** 控制器每个物理步调一次：move = 这一步开始时的状态，dt = 这一步（已乘 pace） */
export type ActionHook = (move: MoveState, dt: number) => ActionOverride | null

/** PlayerApi.carry 的位姿：由骑乘方持有、每步更新 */
export interface CarryPose {
  /** 脚底的位置 */
  pos: THREE.Vector3
  yaw: number
  /** 这段时间主角算什么状态，默认 'still'（动画是站着，地上能按 E） */
  move?: MoveState
}

// ───────────────────────────── 颜料进度 ─────────────────────────────

export interface PigmentsApi {
  has(id: PigmentId): boolean
  readonly count: number
  /** 找到一种颜料：颜色从 at 处向整个世界晕开。 */
  grant(id: PigmentId, at: THREE.Vector3, immediate?: boolean): void
  /** 世界某处该颜料的铺色程度 0..1（与着色器里的 pigCov 一致的近似）。 */
  coverageAt(id: PigmentId, x: number, z: number): number
}

// ───────────────────────────── 界面与声音 ─────────────────────────────

export interface UiApi {
  /** 屏幕一角的短提示，几秒后自动消失 */
  toast(text: string, seconds?: number): void
  /** 交互提示（例如“研色”），传 null 隐藏 */
  prompt(text: string | null, key?: string): void
  /** 屏幕中央逐行浮现的题字，全部显示完后 resolve */
  caption(lines: string[], opts?: { hold?: number; vertical?: boolean }): Promise<void>
  /** 整屏淡入淡出到绢色（1 = 全遮） */
  fade(to: number, seconds: number): Promise<void>
  setHudVisible(visible: boolean): void
}

export interface AudioApi {
  /** 首次用户手势后调用，解锁 WebAudio */
  unlock(): void
  /** 播放一次性音效 */
  play(name: string, opts?: { volume?: number; pos?: THREE.Vector3; pitch?: number }): void
  setMaster(volume: number): void
  readonly unlocked: boolean
}

// ───────────────────────────── 存档 ─────────────────────────────

export interface SaveData {
  version: number
  pigments: PigmentId[]
  pos: [number, number, number] | null
  yaw: number
  timeOfDay: number
  landmarks: string[]
  /** 走过的路径（降采样的 x,z 序列），画在长卷上 */
  trail: number[]
  introDone: boolean
  endingDone: boolean
  staminaMax: number
  /** 已经教过的提示（见 ui/hints.ts），可选：旧存档没有 */
  hints?: string[]
  /** 在画里游走的总秒数（长卷的跋里用），可选 */
  playTime?: number
  /** 拿到了卷首那支笔（补笔：栈道、飞梁要它） */
  brush?: boolean
  /** 补笔：每处结构哪几段已经上了墨。键是结构 id，值的编码由 game/strokes.ts 定义并写在那里 */
  strokes?: Record<string, string>
  /** 坐过（钤过印）的地方 */
  seats?: string[]
  /** 小舟停在哪儿 */
  boat?: { x: number; z: number; yaw: number; /** 存档时人在船上（读档时把人放到离船最近的岸上） */ aboard?: boolean }

  // ── 存档 v2：v1 读进来时由 core/save.ts 补齐，新档也都有 ──
  /** 战斗：形的上限、笔湿了没有；难度、心手 */
  combat?: { hpMax: number; inkUnlocked: boolean; difficulty: Difficulty; xinshou: boolean }
  /** 已点化（永不再生）的疵 id */
  blight?: Record<string, 1>
  /** Boss：打赢了没有；残稿几个、倒下几次 */
  bosses?: Record<string, { done: boolean; residues: number; falls: number }>
  /** 歇处：最后歇在哪、认得哪几处 */
  rests?: { last: string; known: string[] }
  /**
   * 点化留下的小景放在哪（enemies/scenery.ts 写）：id → [种类, x, y, z, yaw, seed]。
   * 和 blight 分工：scenery 记“放了什么、放在哪”，blight 记“哪些疵不再回来”；读档时 scenery 为准，
   * 遭遇系统的 rebuildScenery 只给这里没有记录的 blight（老存档）按生成处补放
   */
  scenery?: Record<string, [kind: string, x: number, y: number, z: number, yaw: number, seed: number]>
  // 稿院落成的稿复用 strokes：save.strokes['gaoyuan:<piece>']，沿用 strokes.ts 的十六进制编码
}

/** 难度：淡彩、设色（默认）、重彩 */
export type Difficulty = 'danca' | 'sese' | 'zhongcai'

export interface SaveApi {
  data: SaveData
  commit(): void
  reset(): void
}

// ───────────────────────────── 事件 ─────────────────────────────

export interface GameEvents {
  'player:jump': { pos: THREE.Vector3 }
  'player:land': { pos: THREE.Vector3; speed: number; surface: SurfaceKind }
  'player:step': { pos: THREE.Vector3; surface: SurfaceKind; sprint: boolean }
  'player:state': { from: MoveState; to: MoveState }
  'player:exhausted': {}
  'player:respawn': { pos: THREE.Vector3 }
  'climb:grab': { pos: THREE.Vector3 }
  'climb:leap': { pos: THREE.Vector3 }
  'glide:open': {}
  'glide:close': {}
  'water:enter': { pos: THREE.Vector3; speed: number }
  'water:exit': { pos: THREE.Vector3 }
  'pigment:near': { id: PigmentId | null }
  'pigment:found': { id: PigmentId; pos: THREE.Vector3 }
  'pigment:bloomed': { id: PigmentId }
  'landmark:discover': { id: string; name: string; kind: LandmarkKind }
  'env:phase': { phase: 'dawn' | 'day' | 'dusk' | 'night' }
  'env:weather': { kind: WeatherKind }
  'ui:map': { open: boolean }
  'game:start': {}
  'game:ending': {}
  'edge:near': { amount: number }
  /** 补笔：某处结构的第 seg 段上了墨 */
  'stroke:ink': { id: string; seg: number }
  /** 补笔：某处结构画完了 */
  'stroke:done': { id: string }
  'seat:sit': { id: string }
  'seat:stand': { id: string }
  'boat:board': {}
  'boat:leave': {}
  /** 鸣石：落在石峰顶上，它响了一声（pitch 是相对音高的倍率） */
  'stone:ring': { id: string; pitch: number }
  /** 按 E 对某个可交互的东西做了它的事（在 act() 之前发） */
  'interact:act': { id: string }

  // ── 战斗（这些事件都已登记在 audio/index.ts 的 EVENTS、tools/video/pilot.js 的 EVENT_NAMES）──
  /** 提笔：笔归旅人的那一刻（strokes.ts；略过过场也发，一次） */
  'brush:take': {}
  /** 笔湿了：墨猪赢了 */
  'brush:wet': {}
  /** 开打：setEngaged(encounter) 触发 */
  'combat:engage': { encounter: string }
  /** 脱战：setEngaged(null, reason) 触发；换一场时先发上一场的 'left' */
  'combat:disengage': { encounter: string; reason: DisengageReason }
  /** 出招（主角：招式层；疵：combat.strike） */
  'combat:swing': { who: string; move: string; pos: THREE.Vector3; yaw: number }
  /** 命中结算 */
  'combat:hit': { attacker: string; target: string; move: string; amount: number; pos: THREE.Vector3; heavy: boolean; tucked: boolean; outcome: HitOutcome }
  /** 挡住了（broken = 气尽，伞被打翻） */
  'combat:guard': { pos: THREE.Vector3; broken: boolean }
  /** 接准了 */
  'combat:parry': { target: string; pos: THREE.Vector3; elite: boolean }
  /** 让（perfect = 让空） */
  'combat:dodge': { pos: THREE.Vector3; perfect: boolean }
  /** 坠落地（height = 落差，米） */
  'combat:plunge': { pos: THREE.Vector3; height: number }
  /** 起了一道预警（combat.telegraph 记账时发；pos = 线的起笔端 / 圈心 / 框心） */
  'combat:telegraph': { owner: string; kind: TelegraphKind; ms: number; pos: THREE.Vector3 }
  /** 白描一瞬开始 / 结束 */
  'pace:baimiao': { on: boolean }
  'enemy:spawn': { id: string; kind: EnemyKind }
  /** 墨尽，褪成炭稿 */
  'enemy:break': { id: string; kind: EnemyKind; pos: THREE.Vector3 }
  /** 成景（点化）或褪去 */
  'enemy:resolve': { id: string; kind: EnemyKind; cls: BlightClass; how: 'dianhua' | 'fade'; pos: THREE.Vector3 }
  /** 主角挨打掉了形（from = 出手的 Combatant id） */
  'player:hurt': { amount: number; from: string; pos: THREE.Vector3 }
  /** 形尽（一次）；boss = 倒在哪个 Boss 场（id），不在为 null */
  'player:fall': { pos: THREE.Vector3; encounter: string | null; boss: string | null }
  /** 在歇处重新点出 */
  'player:revive': { pos: THREE.Vector3; rest: string }
  'boss:start': { id: string }
  'boss:phase': { id: string; phase: number }
  'boss:end': { id: string; how: 'win' | 'fall' | 'quit' }
  'rest:use': { id: string }
  /** 稿院一处炭稿落成 */
  'draft:fix': { id: string; variant: string; how: 'climb' | 'glide' | 'cleave' | 'plunge' }
  /** 炭笔划一下纸（预警按 scratchTicks 的时刻发）：pos = 墨的前锋，n = 这道预警的第几下，density 0..1 = 这一下在整道里的位置 */
  'telegraph:scratch': { owner: string; kind: TelegraphKind; pos: THREE.Vector3; n: number; density: number }
  /** 一只疵发现了主角（idle → alert） */
  'enemy:alert': { id: string; kind: EnemyKind }
  /** 墨落在世界里：puddle = 打散后的墨摊，splat = 甩上岩壁的墨，step = 主角踩进一摊墨 */
  'enemy:ink': { kind: 'puddle' | 'splat' | 'step'; pos: THREE.Vector3 }
}

export type DisengageReason = 'cleared' | 'left' | 'fell'

/** 战斗这一批事件：lb.combatEvents() 记的就是这些；audio 的 EVENTS、pilot 的 EVENT_NAMES 也都有 */
export const COMBAT_EVENTS = [
  'brush:take',
  'brush:wet',
  'combat:engage',
  'combat:disengage',
  'combat:swing',
  'combat:hit',
  'combat:guard',
  'combat:parry',
  'combat:dodge',
  'combat:plunge',
  'combat:telegraph',
  'pace:baimiao',
  'enemy:spawn',
  'enemy:break',
  'enemy:resolve',
  'player:hurt',
  'player:fall',
  'player:revive',
  'boss:start',
  'boss:phase',
  'boss:end',
  'rest:use',
  'draft:fix',
  'telegraph:scratch',
  'enemy:alert',
  'enemy:ink',
] as const satisfies readonly (keyof GameEvents)[]

// ───────────────────────────── 系统与游戏 ─────────────────────────────

export interface System {
  name: string
  /**
   * 受“顿”与慢放管。为 true 的系统，update / fixedUpdate / lateUpdate 收到的 dt 是乘过 g.pace 的
   * （见 core/pace.ts）；其余系统（昼夜、水、风、特效、声音、界面）照常收到真实的 dt
   */
  paced?: boolean
  init?(g: Game): void | Promise<void>
  /** 固定步长（1/120 秒）的物理更新 */
  fixedUpdate?(dt: number, g: Game): void
  /** 每帧更新 */
  update?(dt: number, g: Game): void
  /** 所有 update 之后（相机等） */
  lateUpdate?(dt: number, g: Game): void
  resize?(width: number, height: number, g: Game): void
}

export interface Pipeline {
  /** 画一帧 */
  render(): void
  setSize(width: number, height: number, pixelRatio: number): void
  /** 内部渲染分辨率相对于画布像素的倍率，0.5..1 */
  renderScale: number
}

export interface Game {
  readonly canvas: HTMLCanvasElement
  readonly renderer: THREE.WebGLRenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly pipeline: Pipeline
  readonly input: Input
  readonly events: Emitter<GameEvents>
  /** 模拟时间（秒），暂停时不走 */
  time: number
  frame: number
  paused: boolean
  /** 启动参数（来自 URL），见 core/game.ts */
  readonly flags: {
    /** 由自动化工具驱动：不跑 rAF 循环，由 __lb.advance() 推进 */
    harness: boolean
    /** 跳过开场，直接可控 */
    skipIntro: boolean
    /** 不读写存档 */
    noSave: boolean
    /** 关掉界面 */
    noUi: boolean
    seed: number
  }

  // 各系统在 init 时把自己挂上来
  world: World
  env: Env
  pigments: PigmentsApi
  player: PlayerApi
  ui: UiApi
  audio: AudioApi
  save: SaveApi
  /** 交互（按 E 的东西、小过场），见 game/interact.ts；系统 'interact' 没起来时为空 */
  interact?: InteractApi
  /** 素材登记，见 core/assets.ts；Game 一建好就有 */
  readonly assets: AssetsApi
  /** 孤舟（game/boat.ts）；系统 'boat' 没起来时为空 */
  boat?: BoatApi
  /** 顿与慢放（core/pace.ts）；Game 一建好就有。注意：不叫 timeScale，免得和 Env.timeScale（昼夜流速）混 */
  readonly pace: PaceApi
  /** 战斗（combat/index.ts）；系统 'combat' 没起来时为空 */
  combat?: CombatApi
  /** 疵（enemies/index.ts）；系统 'enemies' 没起来时为空 */
  enemies?: EnemiesApi
  /** 遭遇与歇处（levels/encounters.ts）；系统 'encounters' 没起来时为空 */
  encounters?: EncountersApi
}

/** 孤舟：给别的系统（特效、地图、测试脚本）看的样子 */
export interface BoatApi {
  /** 船心（吃水线上，含起伏）与朝向（同主角的 yaw：船头朝 (-sin, 0, -cos)） */
  readonly pos: THREE.Vector3
  readonly yaw: number
  /** 速度（世界 xz，米/秒）与沿船头方向的速度 */
  readonly vel: THREE.Vector2
  readonly speed: number
  /** 人在船上 */
  readonly aboard: boolean
  /** 'empty' 没人 | 'board' 正上船 | 'pole' 撑篙 | 'sail' 张伞为帆 | 'leave' 正下船 */
  readonly mode: 'empty' | 'board' | 'pole' | 'sail' | 'leave'
  /** 船头、船尾在水面上的点（世界坐标） */
  readonly bow: THREE.Vector3
  readonly stern: THREE.Vector3
  /** 撑篙的节拍 0..1（0 = 篙入水）；没在撑时为 -1 */
  readonly stroke: number
  /** 伞帆张开的程度 0..1 */
  readonly sail: number
  /** 篙尖（世界坐标）与它在水面以下多深（米，负 = 出水了）；篙不在手里时 depth = -1 */
  readonly poleTip: THREE.Vector3
  readonly poleDepth: number
  /** 上船 / 下船（测试与调试用；正常由 E 触发）。做不到时返回 false */
  board(): boolean
  leave(): boolean
  /** 把空船挪到 (x, z)、朝 yaw（测试与调试用）；那里水不够深就不挪，返回 false */
  place(x: number, z: number, yaw: number): boolean
}

export type SystemFactory = (g: Game) => System

// ───────────────────────────── 交互 ─────────────────────────────

/**
 * 世界里一件按 E 能做的事。登记给 g.interact.add()；离得最近（且 when() 为真）的那件，提示就是它的 label。
 * 研色的优先级是 Infinity，谁也盖不过它。
 */
export interface Interactable {
  /** 唯一的名字，例如 'seat:guanpu'（调试、事件里用） */
  readonly id: string
  /** 在哪儿：一个点，或者每帧问一次的函数（会动的东西，例如船） */
  pos: THREE.Vector3 | (() => THREE.Vector3)
  /** 主角的脚离 pos 不到这么远（米，直线距离）才算够得着 */
  radius: number
  /** 提示上的字，例如「坐」。可以随时改，提示跟着换 */
  label: string
  /** 现在能不能做（够得着之后才问）；不给就是总能做 */
  when?: () => boolean
  /** 几件都够得着时，优先级高的先；一样高时近的先。默认 0 */
  priority?: number
  /** 按下 E */
  act: () => void
}

export interface InteractApi {
  /** 登记；返回一个移除函数。同 id 再登记会顶替旧的 */
  add(it: Interactable): () => void
  /** 现在提示的是哪一件（没有为 null） */
  readonly picked: Interactable | null
  /** 有过场在演（或者还在卷首）：play() 会被拒绝，也不会有任何提示 */
  readonly busy: boolean
  /** 所有登记了的（调试用） */
  list(): readonly Interactable[]
  /**
   * 演一段过场：交给 flow 的过场播放器，按住任意键略过、交还控制与镜头都和研色一样。
   * 开演时收起提示、拿走控制、进入过场界面；收场时（演完或略过）都交还，镜头若还被接管着就混回跟随。
   * busy 时不演，直接得到 'refused'。
   */
  play(scene: Scene): Promise<SceneEnd>
  /** flow 在 init 时把过场播放器交过来，只调这一次 */
  setRunner(runner: SceneRunner | null): void
}

// ───────────────────────────── 素材 ─────────────────────────────

/** 要从网上取的素材（字体、贴图、声音）：登记了，启动就等它们落定再画第一帧（最多等 8 秒） */
export interface AssetsApi {
  /** 登记一个正在加载的东西，原样返回这个 promise。失败不会卡住 ready() */
  track<T>(p: Promise<T>, label: string): Promise<T>
  /** 登记过的都落定（成功或失败）时 resolve；超时（默认 8 秒）就在控制台说一声，照样 resolve */
  ready(timeoutMs?: number): Promise<void>
  /** 还在等的那些的 label */
  readonly pending: string[]
}

// ═════════════════════════════ 战斗 ═════════════════════════════
// 这一段的接口只加不删。

// ───────────────────────────── 顿与慢放 ─────────────────────────────

export type PaceReason = 'hitstop' | 'baimiao'

/**
 * 顿与慢放。paced 系统（主角、疵、战斗、预警）收到的 dt 乘了 scale；昼夜、风、水、界面、声音不受影响。
 * hold 是一段“区间”：从下一个物理子步起、按真实（未乘 pace 的）游戏时间持续 ms 毫秒。
 * 几段区间重叠时，每一刻取 scale 最小的那段（最强），不叠加、不顺延。
 */
export interface PaceApi {
  /** 1 = 正常；顿时接近 0；白描一瞬时 0.3。update 阶段是这一帧的估计，fixedUpdate 里是这一子步的，lateUpdate 里是这一帧实际的平均 */
  readonly scale: number
  /** 这一帧的真实 dt（秒；震屏、墨洇开用） */
  readonly realDt: number
  /** scale 默认 0；reason 默认 'hitstop' */
  hold(ms: number, scale?: number, reason?: PaceReason): void
  /** 撤掉还没走完的 hold（给了 reason 就只撤那一种）：过场开演时用 */
  cancel(reason?: PaceReason): void
  /** 此刻有 hold 在起作用 */
  readonly holding: boolean
  /** 真实游戏时间（毫秒，暂停时不走），按子步推进 */
  readonly now: number
  /** 乘过 pace 的游戏时间（毫秒），按子步推进：预警、招式的计时用它，和 paced 系统收到的 dt 是同一本账 */
  readonly pacedNow: number
}

// ───────────────────────────── 战斗 ─────────────────────────────

export type Faction = 'player' | 'blight'
/** 成、去、留 */
export type BlightClass = 'cheng' | 'qu' | 'liu'
/** 只加不删 */
export type EnemyKind = 'modi' | 'ban' | 'guijiao' | 'mozhu'
/** 单线、双钩、虚线、朱框 */
export type TelegraphKind = 'line' | 'double' | 'dashed' | 'seal'
export type HitOutcome = 'hit' | 'guarded' | 'parried' | 'slid' | 'immune'

export interface MoveDef {
  id: string
  windupMs: number
  activeMs: number
  recoverMs: number
  hitstopMs: number
  /** 模型空间里的扫掠：起止偏航（弧度，相对出招朝向，左为正）、半径、两端高度；判定只读它，不读骨骼 */
  arc?: { from: number; to: number; radius: number; y0: number; y1: number }
  reach: number
  /** 削墨（对主角就是削形） */
  damage: number
  heavy?: boolean
  /** 判定结束后可取消进让、撑 */
  cancelAfterHit?: boolean
  /** 挥空额外的收势 */
  whiffExtraMs?: number
  inkCost?: number
  staminaCost?: number
  telegraph?: TelegraphKind
  superArmor?: boolean
  // —— 后加的几项 ——
  /** 蓄力招：最长蓄力（windupMs 是最短）；重笔·竖 300–900 */
  chargeMaxMs?: number
  /** 伤害随蓄力 / 落差增加时的上限（damage 是下限）；重笔·竖 40、坠 45 */
  damageMax?: number
  /** 顿随蓄力 / 落差增加时的上限（hitstopMs 是下限）；坠 140 */
  hitstopMaxMs?: number
}

export interface HitInfo {
  attacker: string
  move: string
  amount: number
  pos: THREE.Vector3
  dir: THREE.Vector3
  heavy: boolean
  /** 藏锋 */
  tucked: boolean
}

export interface Combatant {
  readonly id: string
  readonly faction: Faction
  /** 'dummy'：擂台（?lab=combat）的假靶子 */
  readonly kind: EnemyKind | 'player' | 'dummy'
  readonly cls?: BlightClass
  /** 脚底 */
  readonly pos: THREE.Vector3
  readonly radius: number
  /**
   * 身子是长的（墨猪卧着）：朝 (dx, dz) 那个方向身子的半径（推开主角时按它算，不按 radius 的圆）。
   * 不给就是 radius（原来人能站进墨猪画出来的鼻子、尾巴里）
   */
  radiusToward?(dx: number, dz: number): number
  readonly height: number
  /** 疵的墨；主角这里放形 */
  ink: number
  inkMax: number
  readonly lockable: boolean
  readonly lockPoint: THREE.Vector3
  /** 接准它的招会触发白描一瞬 */
  readonly elite?: boolean
  vulnerable(): boolean
  /** 由 combat 系统调用 */
  onHit(h: HitInfo): HitOutcome
}

export interface TelegraphSpec {
  owner: string
  kind: TelegraphKind
  ms: number
  /** 线形（世界坐标） */
  path?: THREE.Vector3[]
  /** 圈形（涨、落点） */
  ring?: { center: THREE.Vector3; radius: number }
  /** 朱框 */
  rect?: { center: THREE.Vector3; half: [number, number]; yaw: number }
  // ── 下面几样只管怎么画（combat/telegraph.ts 读；combat 不看），都可省 ──
  /** 墨从路径的哪里开始吃（按长度的比例 0..1）；前面那几折只是炭，不落墨（圭角） */
  inkFrom?: number
  /** 进度到多少才开始吃墨（0..1）；之前一直是炭 */
  inkAt?: number
  /** 折线：拐角不圆滑（不给就按拐角大小自己判断） */
  sharp?: boolean
  /** 圈：从哪个方位起笔（弧度，同 yaw：0 = -Z）；不给就朝着主角 */
  ringStart?: number
  /** 线宽（米）；不给按种类 */
  width?: number
}

export interface TelegraphHandle {
  cancel(): void
  /** 0..1 黑透（按 g.pace.pacedNow 走：顿时停；过场（interact.busy）时也停，见 combat/telegraph.ts） */
  readonly progress: number
}

/** 账上的一道预警（combat.telegraphs 里的一项），combat/telegraph.ts 据此画 */
export interface TelegraphEntry extends TelegraphHandle {
  /** 递增的编号 */
  readonly id: number
  readonly spec: TelegraphSpec
  /** 起稿时账本的钟（毫秒）：g.pace.pacedNow 减去过场里走掉的时间，没有过场时就是 pacedNow */
  readonly t0: number
  readonly cancelled: boolean
}

export interface CombatAssist {
  /** 接、让的窗口倍率（难度 × 心手） */
  window: number
  /** 主角受到的伤害倍率 */
  damageTaken: number
  /** 同时出手的疵最多几只（形低于 30% 时 combat 自己再压到 1） */
  maxAttackers: number
}

export interface CombatApi {
  /** 登记一个参战者；返回注销函数（注销时它拿着的令牌一并交回） */
  register(c: Combatant): () => void
  readonly list: readonly Combatant[]
  readonly engaged: boolean
  /** 当前这一场（setEngaged 给的名字），没在打为 null */
  readonly encounter: string | null
  /** 只有 encounters 和 lab 调。null = 脱战，reason 默认 'left' */
  setEngaged(encounter: string | null, reason?: DisengageReason): void
  /** 只有 player/lock.ts 写 */
  lock: Combatant | null
  /** 同时出手最多 assist.maxAttackers（形 <30% 时为 1）。已经拿着的再要也是 true */
  requestToken(id: string): boolean
  releaseToken(id: string): void
  /** 此刻拿着令牌的 */
  readonly tokens: readonly string[]
  /** 疵出招；判定由 combat 算（发 combat:swing，再按招的数据判定、发 combat:hit） */
  strike(attacker: Combatant, move: MoveDef, yaw: number): void
  /** 起一道预警：记账、发 combat:telegraph；系统 'telegraph' 读 telegraphs 去画 */
  telegraph(spec: TelegraphSpec): TelegraphHandle
  /** 账上还在的预警（黑透以后再留一小会儿，取消的立刻拿掉） */
  readonly telegraphs: readonly TelegraphEntry[]
  /** 难度 × 心手 */
  assist: CombatAssist
  readonly moves: Record<string, MoveDef>
  /** 热改，lb.tune 用 */
  tune(moveId: string, patch: Partial<MoveDef>): void
  /** 调试：主角不掉形（player.hurt 读它）。lb.god 写 */
  god: boolean
}

// ───────────────────────────── 疵 ─────────────────────────────

export interface EnemyMover {
  readonly pos: THREE.Vector3
  readonly vel: THREE.Vector3
  yaw: number
  moveToward(target: THREE.Vector3, speed: number, dt: number): void
  /** 走流场；没烘焙时退化成直线 */
  flowToPlayer(speed: number, dt: number): void
  impulse(v: THREE.Vector3): void
  readonly grounded: boolean
}

export interface EnemyCtx {
  g: Game
  id: string
  kind: EnemyKind
  /** 生成处（脚底） */
  home: THREE.Vector3
  yaw: number
  encounter: string | null
  opts: Record<string, unknown>
  /** 实现在 enemies/mover.ts */
  mover: EnemyMover
}

export type EnemyState = 'idle' | 'alert' | 'windup' | 'strike' | 'recover' | 'stagger' | 'broken' | 'resolved'

export interface EnemyBrain {
  readonly combatant: Combatant
  readonly state: EnemyState
  /** 决策 */
  update(dt: number): void
  /** 移动 */
  fixedUpdate(dt: number): void
  /** 摆形、写渲染 */
  lateUpdate(dt: number): void
  /** 收稿：回原位，回满墨 */
  reset(): void
  resolve(how: 'dianhua' | 'fade'): void
  dispose(): void
}

/** kinds.ts 里每种疵的工厂。尽量同步返回：同步的 spawn 才是逐帧确定的 */
export type EnemyFactory = (ctx: EnemyCtx) => EnemyBrain | Promise<EnemyBrain>

export interface EnemySpawnOpts {
  yaw?: number
  encounter?: string
  id?: string
  [k: string]: unknown
}

export interface EnemiesApi {
  /**
   * 生成。这种疵的模块已经载入（系统 init 时会全部预载）时是同步的：返回之前它已经在 list() 里、
   * 已经发了 enemy:spawn；promise 只是为了第一次懒加载
   */
  spawn(kind: EnemyKind, pos: THREE.Vector3, opts?: EnemySpawnOpts): Promise<EnemyBrain>
  /**
   * 同步生成，直接返回大脑。系统的 update / fixedUpdate 里生成用它：promise 的 then 是微任务，
   * harness 里要等整段 lb.advance 跑完才轮到，逐帧就不确定了。模块没载入（init 之前）或工厂是异步的：抛错
   */
  spawnSync(kind: EnemyKind, pos: THREE.Vector3, opts?: EnemySpawnOpts): EnemyBrain
  despawn(id: string): void
  list(): readonly EnemyBrain[]
  setAi(on: boolean): void
  /** AI 开着没有（lb.ai 写） */
  readonly ai: boolean
  /** 预载这些疵的模块（不给 = 全部） */
  preload(kinds?: readonly EnemyKind[]): Promise<void>
}

// ───────────────────────────── 遭遇与歇处 ─────────────────────────────

export interface EncountersApi {
  readonly current: string | null
  readonly lastRest: string
  /** 歇：回满形；没点化的疵长回来 */
  rest(id: string): void
}

// ───────────────────────────── 勾线分组号 ─────────────────────────────

/**
 * 勾线分组号（8 位，makePaintMaterial 的 id）。10..223 会被跟随相机淡出（景物），224..239 是旅人。
 * 疵和战斗留在 240..255：不被淡出，走到镜头和人之间也不挖洞。稿院建筑是景物，用 153..175。
 */
export const OUTLINE_GROUP = {
  modi: 240,
  ban: 241,
  guijiao: 242,
  /** 墨猪，以及赢后的墨猪石 */
  mozhu: 243,
  /** 炭稿替身、残稿 */
  residue: 244,
  /** 擂台的假靶子（只在 ?lab= 时有） */
  labDummy: 245,
  /** 圭角点化成的白鹭：在景物段里（10..223），会随镜头淡掉 */
  heron: 196,
  /** 246..255 留作以后 */
  reservedFrom: 246,
  reservedTo: 255,
  /** 稿院建筑 */
  draftsFrom: 153,
  draftsTo: 175,
} as const
