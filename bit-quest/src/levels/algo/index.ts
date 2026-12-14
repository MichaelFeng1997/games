import type { LevelDef } from '../../game/types'
import BubbleSwap from './BubbleSwap'
import BinarySearch from './BinarySearch'
import MergeLanes from './MergeLanes'

export const algoLevels: LevelDef[] = [
  {
    id: 'algo-1', world: 'algo', title: '冒泡交换', component: BubbleSwap,
    goal: '只交换相邻柱子，用最少的次数把柱子从矮到高排好。',
    intro: [
      '排序是最经典的算法问题。冒泡排序的做法是：反复比较相邻两个元素，如果左边比右边大就交换。',
      '“逆序对”是指位置在前、数值却更大的一对数。比如 [3,1,2] 有 (3,1)、(3,2) 两个逆序对。',
      '每次交换一对“左大右小”的相邻元素，逆序对恰好减少 1。所以最少交换次数 = 逆序对数量。',
    ],
    recap: '冒泡排序最坏要交换约 n²/2 次，所以它的时间复杂度是 O(n²)。数据量大时，我们需要更聪明的算法，比如下一关会碰到的“归并”。',
  },
  {
    id: 'algo-2', world: 'algo', title: '二分寻宝', component: BinarySearch,
    goal: '在 31 个有序箱子里找到目标数字，开的箱子越少越好。',
    intro: [
      '如果数据是乱序的，只能一个一个找，最坏要找 n 次。',
      '但如果数据已经排好序，就可以每次打开中间那个：比目标小，就扔掉左半边；比目标大，就扔掉右半边。',
      '每打开一次，范围减半。31 → 15 → 7 → 3 → 1，最多 5 次就能找到。',
    ],
    recap: '二分查找的时间复杂度是 O(log n)：100 万个元素最多只需要比较约 20 次。前提是数据有序，这就是为什么排序如此重要。',
  },
  {
    id: 'algo-3', world: 'algo', title: '归并车道', component: MergeLanes,
    goal: '把两条已排好序的队列合并成一条有序的队列。',
    intro: [
      '两条已经有序的队列，合并时不需要从头排序：只需要看两个队首，把较小的那个取出来，重复即可。',
      '这一步叫做“归并”（merge），每取一个元素最多比较一次，所以合并 n 个元素只需 O(n) 时间。',
      '归并排序就是：把数组不断对半拆开，直到每段只有一个元素，再一层层归并回来。',
    ],
    recap: '归并排序会拆 log n 层，每层归并总共花 O(n)，所以整体是 O(n log n)，比冒泡的 O(n²) 快得多。“分而治之”是算法设计中最强大的思想之一。',
  },
]
