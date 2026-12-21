// 招式表：主角的笔与伞、三种小怪、墨猪、擂台假靶子。
//
// 单位一律是毫秒，与帧率无关。主角的数在擂台里调过。
// 疵的数值是默认值，各种疵的大脑可以另定。
// 判定只读这张表（时间窗、模型空间的弧），不读骨骼。
//
// 弧（arc）：偏航相对出招时的朝向，正 = 往左；判定时笔锋从 from 扫到 to（同时高度从 y0 到 y1，脚底起算），
// 均匀地走完 activeMs。from/to 差一整圈的是“圆盘”：整个窗口里圈内都算（坠、墨猪的涨、滚）。
// 主角的笔画方向照书法：撇从右上往左下（右 → 左），捺从左上往右下（左 → 右），横从左往右，竖从上往下。
//
// state.action / actionT 的约定（actionT = 这一招开始以来的 paced 毫秒；动画照这个做）：
//   · 一般的招：actionT ∈ [windupMs, windupMs + activeMs) 是判定，之后是收势（挥空多 whiffExtraMs，取消点也跟着晚）。
//   · 重笔：按住时 action = 'heavy.charge'（这一段就是前摇，300 起能出手、900 蓄满自动出手）；出手时换成
//     'heavy.shu' / 'heavy.heng'，actionT 从 0 起，[0, activeMs) 就是判定——一换过去就落笔。
//   · 坠：[0, windupMs) 空中悬一下，之后往下砸（时长看高度）；落地那一子步判定开始，判定 activeMs、收势 recoverMs。
//     落地的时刻看 state.grounded，不看 actionT。
//   · 接：没有前摇，按下就是窗口（150，连按缩到 60）。挡：从接、扇接过来的伞已经开着，actionT 从 0 就在挡；
//     撑一直按着、手空下来时自己举伞（比如挨打之后）才有 60 的撑开。
//
// 运行时的表是 createMoveTable() 拷出来的一份：lb.tune / combat.tune 改的是它，不改这里。
// FEEL 是招式之外的手感常数（缓冲、藏锋、窗口、吸附……），lb.feel(patch) 热改。

import type { MoveDef } from '../core/types'

const DEG = Math.PI / 180

/** 主角（擂台里调过） */
const PLAYER: MoveDef[] = [
  // 轻笔三连：点 → 撇 → 捺（捺收尾带一下顿）
  // 三笔的起手高度 y0 从 1.2 / 1.4 / 1.3 压到 1.0（扇的收尾 y1 从 1.4 压到 1.0）。只是判定的高低带，样子归动作。
  // 墨滴只有 0.62 米高，原来弧头（扇是弧尾）那 19–33% 从它头顶上过去：摆在左前、右前的墨滴，一笔扫过去穿身而过。
  // 1.0 − Y_SLACK 0.45 = 0.55，整条弧都够得着它
  { id: 'dian', windupMs: 90, activeMs: 60, recoverMs: 220, hitstopMs: 50, damage: 8, reach: 2.2, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: 30 * DEG, to: -30 * DEG, radius: 2.2, y0: 1.0, y1: 0.5 } },
  { id: 'pie', windupMs: 110, activeMs: 70, recoverMs: 240, hitstopMs: 60, damage: 9, reach: 2.2, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: -55 * DEG, to: 70 * DEG, radius: 2.2, y0: 1.0, y1: 0.4 } },
  { id: 'na', windupMs: 160, activeMs: 90, recoverMs: 360, hitstopMs: 80, damage: 14, reach: 2.3, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: 70 * DEG, to: -65 * DEG, radius: 2.3, y0: 1.0, y1: 0.3 } },
  // 重笔：按住蓄力出竖劈（300–900，伤害 24–40）；蓄满出横扫（耗 20 墨，能破版的正面）。出手时小怪打不断
  { id: 'heavy.shu', windupMs: 300, chargeMaxMs: 900, activeMs: 100, recoverMs: 450, hitstopMs: 110, damage: 24, damageMax: 40, reach: 2.4, heavy: true, superArmor: true, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: 10 * DEG, to: -10 * DEG, radius: 2.4, y0: 2.0, y1: 0.0 } },
  { id: 'heavy.heng', windupMs: 900, activeMs: 120, recoverMs: 520, hitstopMs: 130, damage: 36, reach: 2.6, heavy: true, superArmor: true, inkCost: 20, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: 100 * DEG, to: -100 * DEG, radius: 2.6, y0: 0.9, y1: 0.9 } },
  // 坠：悬一下（windup），往下砸，落地那一刻判定；伤害、顿随落差，8 米封顶
  { id: 'plunge', windupMs: 90, activeMs: 50, recoverMs: 400, hitstopMs: 90, hitstopMaxMs: 140, damage: 20, damageMax: 45, reach: 2.0, heavy: true, cancelAfterHit: true, whiffExtraMs: 120, arc: { from: Math.PI, to: -Math.PI, radius: 2.0, y0: 0.0, y1: 1.0 } },
  // 撑·接：窗口 150（400 内连按缩到 60）；接准自己墨 +20、形 +3
  { id: 'parry', windupMs: 0, activeMs: 150, recoverMs: 200, hitstopMs: 140, damage: 0, reach: 1.2 },
  // 撑·挡：总是从接或扇接过来（伞已经开着），所以前摇用不上；放手后收伞 recoverMs，收的时候已经不挡了
  { id: 'guard', windupMs: 60, activeMs: 0, recoverMs: 160, hitstopMs: 0, damage: 0, reach: 1.0 },
  // 撑·扇：没有招过来时点按。削墨 0，挨扇的疵自己定（版会翻）
  { id: 'fan', windupMs: 120, activeMs: 80, recoverMs: 260, hitstopMs: 60, damage: 0, reach: 2.0, cancelAfterHit: true, whiffExtraMs: 0, arc: { from: 70 * DEG, to: -60 * DEG, radius: 2.0, y0: 0.4, y1: 1.0 } },
  // 让：无敌 80–260，收势 200，耗气 12；招落在无敌的前 100 毫秒是“让空”（不耗气，墨 +10）
  { id: 'dodge', windupMs: 80, activeMs: 180, recoverMs: 200, hitstopMs: 0, damage: 0, reach: 0, staminaCost: 12 },
  // 啄（攀爬时）：打贴在壁上的
  { id: 'peck', windupMs: 120, activeMs: 60, recoverMs: 200, hitstopMs: 50, damage: 6, reach: 1.4, cancelAfterHit: true, whiffExtraMs: 0, arc: { from: 50 * DEG, to: -50 * DEG, radius: 1.4, y0: 1.6, y1: 0.3 } },
  // 点化：0.6–0.9 秒，全程无敌；落笔（判定开始）那一刻成景；形 +15，墨 +30，顿 200
  { id: 'dianhua', windupMs: 160, activeMs: 100, recoverMs: 450, hitstopMs: 200, damage: 0, reach: 2.2 },
]

/** 三种小怪 */
const BLIGHTS: MoveDef[] = [
  // 墨滴：身子拉长 600 毫秒（单线），甩出 2.5 米
  { id: 'modi.fling', windupMs: 600, activeMs: 120, recoverMs: 700, hitstopMs: 60, damage: 10, reach: 2.5, telegraph: 'line', arc: { from: 20 * DEG, to: -20 * DEG, radius: 2.5, y0: 0.2, y1: 0.8 } },
  // 版：正面推撞
  { id: 'ban.shove', windupMs: 700, activeMs: 150, recoverMs: 800, hitstopMs: 80, damage: 12, reach: 1.8, telegraph: 'line', arc: { from: 40 * DEG, to: -40 * DEG, radius: 1.8, y0: 0.0, y1: 1.6 } },
  // 圭角：抖 0.3–1.2 秒，之字炭线扑下来，最后一折才落墨。判定从线的尽头（扑到的那一点）起一整圈、半径 1.3（鸟是从高处斜扑下来的，
  // 不是“从身上往前的扇形”）；圭角出手时照这个形状传自己的 MoveDef（enemies/ai/guijiao.ts 的 strikeNow），表里是同样的数
  { id: 'guijiao.dive', windupMs: 900, activeMs: 150, recoverMs: 900, hitstopMs: 70, damage: 14, reach: 1.3, telegraph: 'line', arc: { from: Math.PI, to: -Math.PI, radius: 1.3, y0: -0.6, y1: 1.9 } },
]

// 墨猪的招不在这张表里：enemies/boss/mozhu.ts 的 MOZHU_MOVES（滚、甩、墨滴、弹回的墨滴、涨）在墨猪 init 时写进运行时的表
// （g.combat.moves，lb.tune 改得到）。原先这里填的三条一直被它顶掉，删了

/** 擂台的假靶子（game/lab.ts）：每 2 秒一次单线横扫，每 5 秒一次双钩冲撞 */
const LAB: MoveDef[] = [
  { id: 'dummy.sweep', windupMs: 600, activeMs: 120, recoverMs: 300, hitstopMs: 60, damage: 8, reach: 3.0, telegraph: 'line', arc: { from: 70 * DEG, to: -70 * DEG, radius: 3.0, y0: 0.2, y1: 1.4 } },
  { id: 'dummy.charge', windupMs: 900, activeMs: 300, recoverMs: 500, hitstopMs: 90, damage: 15, reach: 6.0, heavy: true, telegraph: 'double', arc: { from: 15 * DEG, to: -15 * DEG, radius: 6.0, y0: 0.0, y1: 1.8 } },
]

/** 原始的表（不要改它；运行时用 createMoveTable() 拷出来的） */
export const MOVES: Readonly<Record<string, Readonly<MoveDef>>> = Object.freeze(
  Object.fromEntries([...PLAYER, ...BLIGHTS, ...LAB].map((m) => [m.id, Object.freeze({ ...m })])),
)

/** 主角的招（state.action 会出现的 MoveDef id） */
export const PLAYER_MOVES: readonly string[] = PLAYER.map((m) => m.id)

/** 拷一份能热改的表 */
export function createMoveTable(): Record<string, MoveDef> {
  const out: Record<string, MoveDef> = {}
  for (const [id, m] of Object.entries(MOVES)) out[id] = { ...m, arc: m.arc ? { ...m.arc } : undefined }
  return out
}

/** 一招从起手到收完的总时长（毫秒，不算挥空的额外收势） */
export function moveTotalMs(m: MoveDef): number {
  return m.windupMs + m.activeMs + m.recoverMs
}

/**
 * 招式之外的手感常数（毫秒、米、弧度），擂台里调过。
 * 运行时可以 lb.feel({ … }) 热改（改的是这个对象本身）。
 */
export const FEEL = {
  /** 输入缓冲：按下后这么久内，窗口一开就出；后按的盖掉先按的 */
  bufferMs: 150,
  /** 轻笔连段：上一笔收完以后这么久内再按，接着下一笔（点 → 撇 → 捺 → 点） */
  comboGraceMs: 250,
  /** 藏锋：上一笔收完（或被取消）后停这么久不起笔，下一笔就是藏锋。开场第一笔也是 */
  tuckPauseMs: 350,
  tuckDamage: 1.5,
  tuckHitstopMs: 40,
  /** 接准、让空给的藏锋留多久（不用就作废） */
  tuckKeepMs: 2500,
  /** 顿的上限（点化除外）；6 米内 3 只以上疵时顿 × crowdScale */
  hitstopCapMs: 160,
  crowdRadius: 6,
  crowdCount: 3,
  crowdScale: 0.6,
  /** 一笔打在版的正面（'slid'）：只顿这么一下 */
  slidHitstopMs: 35,
  /** 疵的招被挡住：顿 = 那一招的顿 × 这个 */
  guardedHitstop: 0.6,
  /** 接：窗口是 moves.parry.activeMs（150）；上一次按撑之后 400 毫秒内再按，窗口缩到 60 */
  parryMashMs: 400,
  parryMashWindowMs: 60,
  /** 接、挡管多宽：正面左右各这么多（弧度） */
  guardArc: 100 * DEG,
  /** 挡一下耗气 = 那一招的削墨 × 这个（最少 guardCostMin） */
  guardCost: 1.2,
  guardCostMin: 6,
  /** 挡时气尽：伞被打翻，硬直 */
  guardBreakMs: 1200,
  /** 让：冲出多远；让空 = 招落在无敌的前这么多毫秒 */
  dodgeDist: 3.2,
  perfectDodgeMs: 100,
  /** “有招过来”：这么近（米）有没落下的预警或正开着的判定，点按撑就是接，不然是扇 */
  incomingRadius: 8,
  /** 出手的再远，我站在它预警的线上（这么近）、圈里、框里，也算有招过来 */
  incomingMargin: 2.5,
  /** 软吸附：前方左右各 60°、4 米内（到对方身子表面）的疵 */
  softAimArc: 60 * DEG,
  softAimDist: 4,
  /** 出笔时转向目标的阻尼（1/秒），前摇里转过去 */
  aimTurnRate: 30,
  /** 蓄力时走得慢、转得慢 */
  chargeSpeed: 0.3,
  chargeTurnRate: 8,
  /** 举伞时走得慢 */
  guardSpeed: 0.4,
  guardTurnRate: 5,
  /** 收势里能慢慢挪 */
  recoverSpeed: 0.35,
  /** 前冲（米）：前摇 + 判定里走完；前方（左右各 lungeStopArc）有疵、离它身子表面这么近就不再往前 */
  lunge: { dian: 0.35, pie: 0.4, na: 0.6, 'heavy.shu': 0.9, 'heavy.heng': 0.3, fan: 0.2, peck: 0 } as Record<string, number>,
  lungeStopGap: 0.9,
  lungeStopArc: 60 * DEG,
  /** 带着跑步的速度出笔：这个加速度（m/s²）收到前冲的速度 */
  lungeBrake: 40,
  /** 坠：先往上悬（m/s），再往下砸（m/s）；水平往目标偏（m/s） */
  plungeHang: 1.2,
  plungeFall: 22,
  plungeSteer: 6,
  plungeMaxH: 8,
  /** 点化：够得着（到身子表面，米）、正面多宽；落笔时站在离它身子表面这么远 */
  dianhuaReach: 3,
  dianhuaArc: 75 * DEG,
  dianhuaStand: 0.8,
  /** 受击：轻 / 重的硬直；击退速度（m/s）；硬直里一直无敌，硬直完再无敌这么久（不许被连着打到动不了） */
  hurtLightMs: 320,
  hurtHeavyMs: 750,
  hurtLightPush: 2.5,
  hurtHeavyPush: 6,
  hurtLightGraceMs: 150,
  hurtHeavyGraceMs: 300,
  /** 攀爬时挨打：气也掉（削墨 × 这个），力竭就掉下去 */
  climbHitStamina: 1,
  /** 倒下后迟迟没有人来点出（没有落白的流程时）：这么久后原地站起来 */
  fallSafetyMs: 12000,
  /** 墨：命中得 削墨 × inkPerDamage；接准 +20、让空 +10、点化 +30；脱战这么久后慢慢回满 */
  inkPerDamage: 0.5,
  inkParry: 20,
  inkPerfect: 10,
  inkDianhua: 30,
  inkRegenDelayMs: 10000,
  inkRegenPerS: 20,
  /** 形：接准 +3、点化 +15；不在打、站在上过色的地方慢慢回 */
  hpParry: 3,
  hpDianhua: 15,
  hpRegenPerS: 2,
  /** 白描一瞬：时长、慢放倍率；开头那一下顿 */
  baimiaoMs: 180,
  baimiaoScale: 0.3,
  baimiaoFreezeMs: 60,
  /** 一群：交战中身边这么近（米）接连有疵的一段里见过的疵；点化其中最后一只（这一群至少两只）给白描一瞬 */
  groupRadius: 40,
  /** 锁着、空手时转向目标的阻尼（1/秒）：比出笔的 30 慢，换目标时是转过去，不是一下扭过去 */
  lockTurnRate: 12,
}
export type Feel = typeof FEEL
