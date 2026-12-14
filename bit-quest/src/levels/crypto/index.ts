import type { LevelDef } from '../../game/types'
import Caesar from './Caesar'

export const cryptoLevels: LevelDef[] = [
  {
    id: 'crypto-1', world: 'crypto', title: '凯撒密码轮', component: Caesar,
    goal: '转动密码轮，破译三封截获的密信。',
    intro: [
      '两千多年前，凯撒用一种简单的方法加密书信：把每个字母在字母表里往后移动固定的位数。偏移为 3 时，A→D，B→E……',
      '解密就是反过来往前移。密码轮外圈是密文字母，内圈对应的就是明文字母。',
      '凯撒密码只有 25 种可能的偏移。不过，还有比逐个尝试更聪明的方法……',
    ],
    recap: '凯撒密码的密钥空间太小，可以暴力穷举；而且它保留了字母频率，可以用“频率分析”直接看破。现代密码学要求：就算敌人知道算法，只要不知道密钥就无法破译（这正是第三封密信说的“克尔克霍夫原则”）。',
  },
]
