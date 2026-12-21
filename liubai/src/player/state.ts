// 主角的公开状态：初始值，以及移动手感的全部数值。
// 数值集中放在这里，是为了调手感时只看一个地方；每个数都写了它为什么是这个数。

import * as THREE from 'three'
import { PLAYER_DIM, type PlayerState } from '../core/types'

export function createPlayerState(): PlayerState {
  return {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    yaw: 0,
    move: 'air',
    stateTime: 0,
    grounded: false,
    groundNormal: new THREE.Vector3(0, 1, 0),
    surface: 'grass',
    speed: 0,
    sprinting: false,
    stamina: 100,
    staminaMax: 100,
    exhausted: false,
    climbNormal: new THREE.Vector3(0, 0, 1),
    climbVel: new THREE.Vector2(),
    glide: 0,
    waterDepth: 0,
    airTime: 0,
    wish: new THREE.Vector3(),
    control: true,
    gait: 0,
    turnRate: 0,
    mantle: 0,
    landing: 0,
    dive: 0,
    // 战斗（形、墨的上限由 player 系统 init 时按存档改）
    hp: 100,
    hpMax: 100,
    ink: 100,
    inkMax: 100,
    inkUnlocked: false,
    action: null,
    actionT: 0,
    iframe: false,
    guarding: false,
    fade: 0,
    brushDrawn: false,
  }
}

/** 手感数值。单位：米、秒、气力点。 */
export const TUNE = {
  radius: PLAYER_DIM.radius,
  height: PLAYER_DIM.height,

  // ── 地面 ──
  walkSpeed: 5.2,
  sprintSpeed: 8.4,
  /** 能站住的最陡坡：法线 y ≥ 0.69（约 46°） */
  walkNy: 0.69,
  /** 起步/转向的加速度：0→走速约 0.13 秒，跟手但不是瞬移 */
  accel: 40,
  /** 冲刺时转向更“沉”一点：全速直角转弯约 0.5 秒，带一点惯性 */
  accelSprint: 22,
  /** 松手刹车：走速 0.15 秒、约 0.4 米停住 */
  brake: 34,
  brakeSprint: 24,
  /** 走速 → 冲刺速度的爬升（m/s²）：约三分之一秒到全速，有蹬地加速的过程 */
  sprintRamp: 9.5,
  /** 迈得上去的台阶高度 */
  stepUp: 0.42,
  /** 下坡、下台阶时往下贴地的最大距离：超过就算走出了边缘 */
  snapDown: 0.45,
  /** 地形的平滑法线说“陡”，但脚下这块三角面本身平到这个程度（约 35°）：照样站得住（窄平台、层岩的台面） */
  flatNy: 0.82,
  /** 贴近“站不住”的界线时，上坡的位移在这么宽的一段（法线 y）里渐渐收到零 */
  steepBand: 0.02,
  /** 上坡减速（沿坡面的速度）：20° 慢一成，30° 慢两成，45° 慢四成 */
  uphillSlow: 0.4,
  /** 转身速度（弧度/秒的阻尼系数） */
  turnLambda: 16,

  // ── 跳 ──
  /** 上升时重力小一点（按住跳键），下落时大一点：跳得舒展，落得干脆。滞空约 0.74 秒，走速助跑跳约 3.8 米 */
  gravityRise: 18,
  gravityFall: 24,
  /** 起跳速度：顶点 1.4 米（v² = 2·g·h） */
  jumpSpeed: Math.sqrt(2 * 18 * 1.4),
  /** 提前松开跳键：上升速度砍到这个比例（轻点 = 小跳，约 0.55 米） */
  jumpCut: 0.45,
  /** 走出边缘后这么久之内仍然可以起跳 */
  coyote: 0.12,
  /** 落地前这么久按下的跳会被记住 */
  jumpBuffer: 0.15,
  /** 空中的水平操控力（m/s²） */
  airAccel: 16,
  terminal: 38,

  // ── 陡坡滑落 ──
  slideSpeedMin: 4.5,
  slideSpeedMax: 10,
  slideAccel: 14,
  /** 滑落时左右的操控速度 */
  slideSteer: 3.6,
  /** 能“滑”的最陡坡：法线 y 低于它（约 65°）就是崖，人离开坡面往下掉，而不是贴着崖壁滑下去 */
  slideNy: 0.42,

  // ── 攀爬 ──
  climbUp: 2.3,
  climbSide: 2.6,
  climbDown: 3.2,
  /** 贴壁距离（身体中线到岩面）：直壁时 */
  climbOffset: 0.36,
  /** 贴壁距离：坡缓到快能站住时（人几乎是趴在坡上） */
  climbOffsetSlope: 0.12,
  /** 身体“贴回岩面”的最大速度（m/s）：抓上去、过棱、脚被地面顶起时都按它慢慢到位，不瞬移 */
  climbSettle: 6,
  /** 抓上去时从原来的位置靠到贴壁姿势的快慢（临界阻尼的 ω）：约 0.3 秒到位，起步不冲 */
  grabEase: 16,
  /** 锚点（胸口）离脚底的距离 */
  climbAnchor: 0.95,
  /** 在地面上顶着墙推这么久才抓上去（跑过墙边蹭一下不算） */
  grabPush: 0.18,
  /**
   * 打着（交战、锁着）的时候要顶得更久才抓：原来贴着晒架、院墙一边打一边推，
   * 0.18 秒就抱上去了，挨着打松不了手（一局 939 帧里 822 帧在爬）。出招、让的时候不抓
   */
  grabPushFight: 0.55,
  /** 松手 / 蹬墙跳之后这么久之内不会自动再抓 */
  regrabDelay: 0.42,
  leapDist: 2.6,
  leapCost: 18,
  leapTime: 0.42,
  /** 一圈步态（左右手各一次）爬过的距离 */
  climbStride: 1.15,
  /** 站在崖沿上按 C 转身挂下去，这一下用多久 */
  hangTime: 0.55,
  /** 伸手够得着的崖顶高度（脚底往上） */
  ledgeReach: 1.85,

  // ── 滑翔 ──
  glideSink: 1.6,
  glideSpeed: 10,
  /** 伞张开所需时间 */
  glideOpenTime: 0.25,
  glideCloseTime: 0.18,
  /** 收住下坠的快慢（1/秒）：约 0.13 秒的时间常数，“嘭”地一顿但不是瞬停 */
  glideArrest: 7.5,
  /** 转弯角速度上限（弧度/秒）：巡航速度下转弯半径约 5.5 米，是一道从容的弧 */
  glideTurn: 1.8,
  /** 俯冲（按住冲刺键）：换速度，掉高度 */
  diveSpeed: 15,
  diveSink: 5.5,
  /** 离地至少这么高才能开伞 */
  glideMinHeight: 0.9,

  // ── 游泳 ──
  swimSpeed: 3,
  swimSprint: 4.5,
  /** 浮在水里时脚底在水面下多深（只露出头和肩） */
  floatDepth: 1.12,
  /** 走进水里，水深过了这个数就浮起来 */
  swimEnter: 1.25,
  /** 游着游着脚下的底浅到这个数（水面到水底），就站起来趟水：比 swimEnter 浅一截，免得在门槛上来回切 */
  swimStand: 1.02,
  /** 力竭后下沉多久再被送回岸边 */
  drownTime: 1.0,

  // ── 气力 ──
  sprintDrain: 10,
  climbDrain: 9,
  glideDrain: 3.5,
  swimDrain: 6,
  swimSprintDrain: 12,
  /** 湿岩加成：×(1 + 0.6·湿度) */
  wetClimb: 0.6,
  regen: 30,
  regenDelay: 0.8,
  /** 力竭后恢复到上限的这个比例才算缓过来 */
  recoverFrac: 0.25,

  // ── 世界边缘 ──
  /** 走出可游玩半径后，在这么长的距离内被渐渐劝回 */
  edgeBand: 25,
} as const
