import type { LevelDef } from '../game/types'
import { binaryLevels } from './binary'
import { logicLevels } from './logic'
import { algoLevels } from './algo'
import { dsLevels } from './ds'
import { graphLevels } from './graph'
import { cpuLevels } from './cpu'
import { osLevels } from './os'
import { netLevels } from './net'
import { cryptoLevels } from './crypto'
import { theoryLevels } from './theory'

/**
 * 关卡注册表。新增关卡的步骤：
 * 1. 在对应世界的目录里写一个接收 { onWin } 的 React 组件；
 * 2. 在该世界的 index.ts 里加一条 LevelDef；
 * 3. 新世界还需在 src/game/worlds.ts 里登记，并在这里引入。
 */
export const LEVELS: LevelDef[] = [
  ...binaryLevels,
  ...logicLevels,
  ...algoLevels,
  ...dsLevels,
  ...graphLevels,
  ...cpuLevels,
  ...osLevels,
  ...netLevels,
  ...cryptoLevels,
  ...theoryLevels,
]
