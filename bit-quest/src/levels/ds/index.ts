import type { LevelDef } from '../../game/types'
import StackCrates from './StackCrates'
import BstInsert from './BstInsert'
import HashTable from './HashTable'

export const dsLevels: LevelDef[] = [
  {
    id: 'ds-1', world: 'ds', title: '栈式仓库', component: StackCrates,
    goal: '用一个栈把按 1,2,3… 到货的箱子，调成订单要求的顺序；做不到的订单要识别出来。',
    intro: [
      '栈（Stack）就像一摞盘子：只能往最上面放（push），也只能从最上面拿（pop）。后进先出（LIFO）。',
      '箱子按 1、2、3… 的顺序到货，你可以先把它们压进栈，再在合适的时候弹出到出口。',
      '有些顺序用一个栈是做不到的。找到规律，在不可能的订单上果断点“做不到”。',
    ],
    recap: '栈无处不在：函数调用、撤销操作、浏览器后退、括号匹配都靠它。用一个栈能实现的排列，恰好是不含“3-1-2”模式的排列（大、小、中的相对顺序）。',
  },
  {
    id: 'ds-2', world: 'ds', title: '二叉搜索树苗圃', component: BstInsert,
    goal: '把每个数字插入到二叉搜索树中正确的位置。',
    intro: [
      '二叉搜索树（BST）中，每个节点左边的数都比它小，右边的数都比它大。',
      '插入时从根出发：比当前节点小就走左边，大就走右边，直到遇到空位。',
      '查找也是一样的走法，所以如果树“矮胖”，查找就会很快。',
    ],
    recap: '平衡的 BST 查找只要 O(log n)，但按有序顺序插入会让它退化成链表，变成 O(n)。红黑树、AVL 树等“自平衡树”就是为了解决这个问题。',
  },
  {
    id: 'ds-3', world: 'ds', title: '哈希储物柜', component: HashTable,
    goal: '用“键 mod 7”把每个键放进正确的柜子，遇到冲突时向后探测。',
    intro: [
      '哈希表用一个哈希函数把键直接换算成位置，所以存取几乎只要一步，平均 O(1)。',
      '这里的哈希函数是：键 mod 7（除以 7 的余数）。比如 24 mod 7 = 3。',
      '两个键算出同一个位置叫“冲突”。线性探测的做法是：往后一格一格找空位，到末尾绕回开头。',
    ],
    recap: 'Python 的 dict、JavaScript 的对象和 Map 背后都是哈希表。冲突一多，元素会挤成一团（聚集），性能下降，所以好的哈希函数要把键分散得足够均匀，表满了还要扩容。',
  },
]
