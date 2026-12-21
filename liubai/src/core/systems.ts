// 系统清单与初始化顺序。
// 每个系统模块默认导出一个工厂函数 (g: Game) => System。
// 用动态 import 逐个加载：某个模块出错时只影响它自己，其余系统照常运行（开发时很有用）。

import type { SystemFactory } from './types'

export type SystemLoader = () => Promise<{ default: SystemFactory }>

/** 特殊标记：到这一步时合并碰撞体（必须在所有登记碰撞体的系统之后、主角之前） */
export const FINALIZE_COLLIDERS = 'finalize-colliders'

// 排法：主角先锁存输入、先动；疵在同一个子步里读到主角的新位置；
// combat 等两边都动完再判定；声音和界面读的是同一帧的事件。
export const SYSTEMS: [string, SystemLoader | typeof FINALIZE_COLLIDERS][] = [
  ['render-tex', () => import('../render/texAssets')],
  ['world', () => import('../world/index')],
  ['interact', () => import('../game/interact')],
  ['env', () => import('../env/index')],
  ['pigments', () => import('../game/pigments')],
  ['props', () => import('../props/index')],
  ['water', () => import('../env/water')],
  ['strokes', () => import('../game/strokes')],
  // 稿院：炭稿几何、定稿；登记碰撞体，必须在 colliders 之前
  ['drafts', () => import('../levels/drafts')],
  // 坐看：坐石要在碰撞体合并之前摆好
  ['seats', () => import('../game/seats')],
  // 砚池：几何、竹桩碰撞体、可屏蔽段；必须在 colliders 之前
  ['arenas', () => import('../enemies/arenas')],
  ['colliders', FINALIZE_COLLIDERS],
  // 局部 1 米可走格，要用 BVH
  ['nav', () => import('../enemies/nav')],
  ['player', () => import('../player/index')],
  // 疵：生成、调度、LOD；各种疵的大脑从 kinds.ts 懒加载
  ['enemies', () => import('../enemies/index')],
  // 战斗：登记、判定、令牌、事件
  ['combat', () => import('../combat/index')],
  // 预警：只画
  ['telegraph', () => import('../combat/telegraph')],
  // 遭遇战、歇处、落白与重来
  ['encounters', () => import('../levels/encounters')],
  ['boat', () => import('../game/boat')],
  ['stones', () => import('../game/stones')],
  ['fx', () => import('../env/fx')],
  // 地上墨迹、命中洇开、炭稿替身、残稿
  ['combat-fx', () => import('../combatfx/index')],
  ['audio', () => import('../audio/index')],
  ['ui', () => import('../ui/index')],
  ['flow', () => import('../game/flow')],
  ['guide', () => import('../game/guide')],
  // 白盒擂台：只在 ?lab= 时起作用
  ['lab', () => import('../game/lab')],
]

/**
 * 受“顿”与慢放管的系统（System.paced）：update / fixedUpdate / lateUpdate 收到的 dt 乘过 g.pace。
 * 其余系统（env、water、fx、audio、ui……）照常收到真实的 dt。GameImpl 按这张表给系统打上 paced。
 */
export const PACED_SYSTEMS: ReadonlySet<string> = new Set(['player', 'enemies', 'combat', 'telegraph'])
