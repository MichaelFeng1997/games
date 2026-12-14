import type { LevelDef } from '../../game/types'
import { makeCpuLevel } from './CpuLevel'

export const cpuLevels: LevelDef[] = [
  {
    id: 'cpu-1', world: 'cpu', title: '第一条指令',
    component: makeCpuLevel({
      starter: '; 让 C = A + B\n',
      optimal: 2,
      tests: [
        { init: { A: 2, B: 3 }, expect: { C: 5 } },
        { init: { A: 0, B: 7 }, expect: { C: 7 } },
        { init: { A: 9, B: 4 }, expect: { C: 13 } },
      ],
    }),
    goal: '写一段程序，让寄存器 C 等于 A + B。',
    intro: [
      'CPU 内部有几个超高速的小储物格，叫做寄存器。这台机器有 A、B、C、D 四个。',
      'CPU 一条一条地执行指令：MOV 复制、ADD 加法、SUB 减法……每条指令都非常简单。',
      '程序开始时 A、B 已经放好了输入，C、D 是 0。写完后可以“单步执行”观察寄存器的变化。',
    ],
    recap: '所有软件最终都会变成这种简单的机器指令。现代 CPU 每秒能执行几十亿条，它们的能力来自“又快又多”，而不是单条指令有多聪明。',
  },
  {
    id: 'cpu-2', world: 'cpu', title: '寄存器互换',
    component: makeCpuLevel({
      starter: '; 交换 A 和 B 的值\n',
      optimal: 3,
      tests: [
        { init: { A: 3, B: 8 }, expect: { A: 8, B: 3 } },
        { init: { A: 5, B: 1 }, expect: { A: 1, B: 5 } },
        { init: { A: 0, B: 9 }, expect: { A: 9, B: 0 } },
      ],
    }),
    goal: '交换 A 和 B 的值。',
    intro: [
      '如果直接 MOV A B，A 原来的值就被覆盖、永远丢失了。',
      '就像交换两杯饮料需要第三个空杯子，交换两个寄存器也需要一个临时的地方。',
    ],
    recap: '“用临时变量交换”是编程中最常见的小技巧之一。思考指令执行的顺序，以及每一步会覆盖什么，是理解程序的关键。',
  },
  {
    id: 'cpu-3', world: 'cpu', title: '没有乘法的乘法',
    component: makeCpuLevel({
      starter: '; 让 C = A × B（这台机器没有乘法指令！）\n',
      optimal: 4,
      tests: [
        { init: { A: 3, B: 4 }, expect: { C: 12 } },
        { init: { A: 5, B: 0 }, expect: { C: 0 } },
        { init: { A: 0, B: 6 }, expect: { C: 0 } },
        { init: { A: 7, B: 1 }, expect: { C: 7 } },
        { init: { A: 6, B: 6 }, expect: { C: 36 } },
      ],
    }),
    goal: '只用加减和跳转，让 C = A × B。',
    intro: [
      '3 × 4 其实就是把 3 加 4 次。我们需要让一段指令重复执行，这就是“循环”。',
      '跳转指令可以改变下一条要执行的指令：JMP n 无条件跳到第 n 行；JZ X n 在 X 等于 0 时才跳。',
      '思路：把 B 当成计数器，每加一次 A 就让 B 减 1，B 变成 0 时跳出循环。注意 B 一开始就是 0 的情况！',
    ],
    recap: '条件跳转 + 回跳 = 循环。高级语言里的 while、for、if，编译后都会变成这样的跳转指令。有了“条件跳转”，这台小机器在理论上就能计算任何可计算的东西。',
  },
]
