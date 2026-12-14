import type { LevelDef } from '../../game/types'
import LightUp from './LightUp'
import { adderPuzzles, makeGateSlots, missingGatePuzzles } from './GateSlots'

export const logicLevels: LevelDef[] = [
  {
    id: 'logic-1', world: 'logic', title: '点亮灯泡', component: LightUp,
    goal: '拨动输入开关，让每盏灯达到要求的状态。',
    intro: [
      '逻辑门是电路里最小的“决策者”：它读取输入的 0/1，按规则输出 0/1。',
      'AND（与）：全部为 1 才输出 1。OR（或）：有一个为 1 就输出 1。NOT（非）：把输入反过来。',
      'XOR（异或）：两个输入不同才输出 1。NAND / NOR 就是 AND / OR 再取反。',
      '发光的黄色导线代表 1，暗色代表 0。从灯泡倒推回去，想想每个门需要什么输入。',
    ],
    recap: '复杂的电路都由简单的门组合而成。从输出倒推输入是调试电路（以及调试程序）的常用思路。有趣的事实：只用 NAND 门就能搭出其它所有的门。',
  },
  {
    id: 'logic-2', world: 'logic', title: '缺失的门', component: makeGateSlots(missingGatePuzzles, 16, 30),
    goal: '给紫色问号处选择合适的门，让电路的真值表与目标完全一致。',
    intro: [
      '真值表列出了所有可能的输入组合，以及对应的输出。n 个输入就有 2ⁿ 行。',
      '两个电路只要真值表相同，功能就完全一样，哪怕长得不同。',
      '点击问号框可以在 AND / OR / XOR / NAND / NOR 之间切换；只有一个输入的框则在 NOT / BUF（直通）之间切换。',
    ],
    recap: '真值表是描述逻辑功能的“标准答案”。“A 等于 B”这个判断，其实就是 XOR 再取反（叫做 XNOR，同或），计算机比较两个数是否相等时会用到它。',
  },
  {
    id: 'logic-3', world: 'logic', title: '亲手造加法器', component: makeGateSlots(adderPuzzles, 14, 28),
    goal: '先造出半加器，再造出能处理进位的全加器。',
    intro: [
      '还记得二进制加法吗？一列两个位相加：0+0=0，0+1=1，1+1=10。',
      '本位和 S 在两个输入不同时为 1；进位 C 在两个都为 1 时才为 1。这正好是两种门！这个电路叫半加器。',
      '全加器还要考虑来自右边的进位 Cin。它可以由两个半加器再加一个门组合而成。',
    ],
    recap: '半加器 = XOR（本位）+ AND（进位）。把 N 个全加器串起来，进位一级一级往左传，就得到了能加 N 位数的“行波进位加法器”。你的 CPU 里就有它的升级版。',
  },
]
