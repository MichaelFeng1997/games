// 各种疵的大脑：懒加载表。enemies.spawn(kind) 第一次用到某种疵时才去载它的模块（之后同步）。
// 只加不删；每个模块默认导出一个 EnemyFactory（见 core/types.ts）。

import type { EnemyFactory, EnemyKind } from '../core/types'

export type KindLoader = () => Promise<{ default: EnemyFactory }>

export const KINDS: Record<EnemyKind, KindLoader> = {
  modi: () => import('./ai/modi'),
  ban: () => import('./ai/ban'),
  guijiao: () => import('./ai/guijiao'),
  mozhu: () => import('./boss/mozhu'),
}
