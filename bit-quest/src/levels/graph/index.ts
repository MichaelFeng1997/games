import type { LevelDef } from '../../game/types'
import MazeBfs from './MazeBfs'
import ShortestPath from './ShortestPath'
import Mst from './Mst'

export const graphLevels: LevelDef[] = [
  {
    id: 'graph-1', world: 'graph', title: '迷宫与波纹', component: MazeBfs,
    goal: '在迷宫里画出从起点到终点的最短路线。',
    intro: [
      '迷宫可以看成一张“图”：每个格子是一个节点，相邻的空格之间有一条边。',
      '广度优先搜索（BFS）像往水里扔石头：从起点出发，先访问距离为 1 的所有格子，再访问距离为 2 的……一圈一圈向外扩散。',
      '第一次到达终点时走过的圈数，就是最短步数。卡住时可以打开“BFS 波纹”，看看每个格子离起点有多远。',
    ],
    recap: 'BFS 用一个队列实现：先进先出，保证按距离由近到远访问。在所有边长度都相同的图里，BFS 找到的就是最短路。社交网络里的“几度好友”就是用它算的。',
  },
  {
    id: 'graph-2', world: 'graph', title: '城际快线', component: ShortestPath,
    goal: '在带距离的道路网中，找到从 A 到 G 总路程最短的路线。',
    intro: [
      '当每条路的长度不同时，“步数最少”不等于“路程最短”。',
      'Dijkstra 算法的思路：维护每个城市到起点的“已知最短距离”，每次挑出距离最小、还没确定的城市，把它确定下来，再用它去更新邻居。',
      '小心贪心陷阱：每一步都走最近的路，整体未必最短。',
    ],
    recap: 'Dijkstra 算法是地图导航、网络路由的基础。它要求边的权重不能为负。用优先队列（堆）实现时，复杂度约为 O(E log V)。',
  },
  {
    id: 'graph-3', world: 'graph', title: '最省电网', component: Mst,
    goal: '铺设电缆把所有城市连通，并让总造价最低。',
    intro: [
      '要把 n 个城市全部连通，至少需要 n-1 条线，而且不能有环（有环说明有一条是多余的）。这样的结构叫做“生成树”。',
      '在所有生成树中，总权重最小的叫“最小生成树”（MST）。',
      'Kruskal 算法：把所有边按造价从小到大排序，依次考虑，只要这条边不会形成环，就选它。',
    ],
    recap: '这里贪心是对的！Kruskal 和 Prim 算法都能保证得到最小生成树。它被用于设计电网、通信网络，也是很多聚类算法的基础。',
  },
]
