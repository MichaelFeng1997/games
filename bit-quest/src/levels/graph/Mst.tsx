import { useState } from 'react'
import type { LevelProps } from '../../game/types'
import { GraphView, kruskal, type GEdge, type GNode } from './graph'

const NODES: GNode[] = [
  { id: 'A', x: 80, y: 90 },
  { id: 'B', x: 280, y: 50 },
  { id: 'C', x: 500, y: 80 },
  { id: 'D', x: 160, y: 260 },
  { id: 'E', x: 370, y: 220 },
  { id: 'F', x: 600, y: 270 },
  { id: 'G', x: 300, y: 360 },
]
const EDGES: GEdge[] = [
  { a: 'A', b: 'B', w: 7 },
  { a: 'A', b: 'D', w: 5 },
  { a: 'B', b: 'C', w: 8 },
  { a: 'B', b: 'D', w: 9 },
  { a: 'B', b: 'E', w: 7 },
  { a: 'C', b: 'E', w: 5 },
  { a: 'C', b: 'F', w: 10 },
  { a: 'D', b: 'E', w: 15 },
  { a: 'D', b: 'G', w: 6 },
  { a: 'E', b: 'F', w: 8 },
  { a: 'E', b: 'G', w: 9 },
  { a: 'F', b: 'G', w: 11 },
]

export default function Mst({ onWin }: LevelProps) {
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const best = kruskal(NODES, EDGES)
  const total = [...sel].reduce((s, i) => s + EDGES[i].w, 0)

  // 连通分量
  const parent: Record<string, string> = Object.fromEntries(NODES.map((n) => [n.id, n.id]))
  const f = (x: string): string => (parent[x] === x ? x : (parent[x] = f(parent[x])))
  let cycle = false
  for (const i of sel) {
    const { a, b } = EDGES[i]
    if (f(a) === f(b)) cycle = true
    else parent[f(a)] = f(b)
  }
  const groups = new Set(NODES.map((n) => f(n.id))).size
  const palette = ['#4dd4ff', '#ff7a8a', '#ffd54a', '#b48cff', '#5ee8a0', '#ff9f43', '#ff6fd8']
  const roots = [...new Set(NODES.map((n) => f(n.id)))]

  const toggle = (i: number) => {
    const s = new Set(sel)
    if (s.has(i)) s.delete(i)
    else s.add(i)
    setSel(s)
    setMsg(null)
  }
  const submit = () => {
    if (groups > 1) return setMsg({ t: `还有 ${groups} 个互不相通的区域（颜色不同），请把它们都连起来。`, ok: false })
    if (cycle) return setMsg({ t: '你的线路里有环，至少有一条电缆是多余的，可以去掉。', ok: false })
    if (total === best) onWin(3, `总造价 ${total}，正是最小值！`)
    else setMsg({ t: `所有城市都连通了，总造价 ${total}。但还有更便宜的方案（${best}）。`, ok: false })
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{total}</b><span>总造价</span></div>
        <div className="stat"><b>{sel.size}</b><span>已铺电缆</span></div>
        <div className="stat"><b>{groups}</b><span>连通区域</span></div>
      </div>
      <GraphView
        nodes={NODES} edges={EDGES} w={680} h={410}
        hotEdges={sel}
        nodeColor={(id) => palette[roots.indexOf(f(id)) % palette.length] + '55'}
        onEdge={toggle}
      />
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : 'muted'}`}>
        {msg?.t ?? '点击道路铺设/拆除电缆。同色的城市已经互相连通。'}
      </div>
      <div className="row center">
        <button className="btn primary" onClick={submit}>验收方案</button>
        {msg && !msg.ok && groups === 1 && !cycle && (
          <button className="btn ghost" onClick={() => onWin(1, `连通了所有城市，造价 ${total}（最优为 ${best}）。`)}>就这样吧（1 星）</button>
        )}
      </div>
    </div>
  )
}
