import type { WorldDef } from './types'

/** 计算机科学的版图。没有关卡的世界会显示为“建造中”。 */
export const WORLDS: WorldDef[] = [
  { id: 'binary', name: '二进制群岛', emoji: '🔢', color: '#4dd4ff', desc: '计算机眼中的一切都是 0 和 1', topics: ['位与字节', '十六进制', '二进制加法', '补码', '浮点数', '字符编码'] },
  { id: 'logic', name: '逻辑电路工坊', emoji: '🔌', color: '#ffd54a', desc: '用与或非门搭出会计算的机器', topics: ['逻辑门', '真值表', '半加器/全加器', '多路选择器', '触发器与存储'] },
  { id: 'algo', name: '算法竞技场', emoji: '⚔️', color: '#ff7a8a', desc: '排序、查找与复杂度', topics: ['冒泡排序', '二分查找', '归并', '快速排序', '时间复杂度', '动态规划', '贪心'] },
  { id: 'ds', name: '数据结构仓库', emoji: '📦', color: '#b48cff', desc: '组织数据的艺术', topics: ['栈', '二叉搜索树', '哈希表', '队列', '堆', '链表', '字典树'] },
  { id: 'graph', name: '图论迷城', emoji: '🗺️', color: '#5ee8a0', desc: '节点与边连起整个世界', topics: ['广度优先搜索', 'Dijkstra', '最小生成树', '深度优先搜索', '拓扑排序'] },
  { id: 'cpu', name: 'CPU 机房', emoji: '🧠', color: '#ff9f43', desc: '亲手给处理器写指令', topics: ['寄存器', '指令与跳转', '循环', '内存寻址', '流水线', '缓存'] },
  { id: 'os', name: '操作系统要塞', emoji: '🏰', color: '#7bdcb5', desc: '调度进程、管理内存', topics: ['进程调度', '页面置换', '死锁', '文件系统', '并发与锁'] },
  { id: 'net', name: '网络星港', emoji: '📡', color: '#6fa8ff', desc: '数据包如何穿越世界', topics: ['路由与最长前缀匹配', 'TCP 握手', 'DNS', 'HTTP', '拥塞控制'] },
  { id: 'crypto', name: '密码学密室', emoji: '🔐', color: '#ff6fd8', desc: '加密、破译与信任', topics: ['凯撒密码', '频率分析', '异或加密', '公钥密码', '哈希与签名'] },
  { id: 'theory', name: '计算理论之塔', emoji: '🗼', color: '#c3f75b', desc: '什么能被计算？', topics: ['有限自动机', '正则表达式', '图灵机', '停机问题', 'P 与 NP'] },
  { id: 'db', name: '数据库档案馆', emoji: '🗄️', color: '#a0a0b8', desc: '查询与索引', topics: ['关系与表', 'SQL 查询', 'B+ 树索引', '事务'] },
  { id: 'compiler', name: '编译器熔炉', emoji: '⚙️', color: '#a0a0b8', desc: '把代码变成机器语言', topics: ['词法分析', '语法树', '求值', '代码生成'] },
  { id: 'ai', name: '人工智能温室', emoji: '🤖', color: '#a0a0b8', desc: '让机器学会学习', topics: ['感知机', '梯度下降', '决策树', '神经网络', '搜索与博弈'] },
]
