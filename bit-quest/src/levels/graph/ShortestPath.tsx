import { useState } from 'react'
import type { LevelProps } from '../../game/types'
import { dijkstra, GraphView, type GEdge, type GNode } from './graph'

const NODES: GNode[] = [
  { id: 'A', x: 60, y: 200 },
  { id: 'B', x: 190, y: 70 },
  { id: 'C', x: 190, y: 330 },
  { id: 'D', x: 340, y: 200 },
  { id: 'E', x: 470, y: 70 },
  { id: 'F', x: 470, y: 330 },
  { id: 'G', x: 610, y: 200 },
]
const EDGES: GEdge[] = [
  { a: 'A', b: 'B', w: 2 },
  { a: 'A', b: 'C', w: 6 },
  { a: 'A', b: 'D', w: 9 },
  { a: 'B', b: 'D', w: 5 },
  { a: 'B', b: 'E', w: 9 },
  { a: 'C', b: 'D', w: 1 },
  { a: 'C', b: 'F', w: 4 },
  { a: 'D', b: 'E', w: 3 },
  { a: 'D', b: 'F', w: 6 },
  { a: 'E', b: 'G', w: 6 },
  { a: 'F', b: 'G', w: 3 },
]

const edgeIdx = (a: string, b: string) => EDGES.findIndex((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a))

export default function ShortestPath({ onWin }: LevelProps) {
  const [path, setPath] = useState<string[]>(['A'])
  const [showDist, setShowDist] = useState(false)
  const [used, setUsed] = useState(false)
  const dist = dijkstra(NODES, EDGES, 'A')
  const best = dist['G']
  const tip = path[path.length - 1]
  const cost = path.slice(1).reduce((s, n, i) => s + EDGES[edgeIdx(path[i], n)].w, 0)
  const atEnd = tip === 'G'

  const click = (id: string) => {
    if (atEnd) return
    const idx = path.indexOf(id)
    if (idx >= 0) return setPath(path.slice(0, idx + 1))
    if (edgeIdx(tip, id) >= 0) setPath([...path, id])
  }
  const hotEdges = new Set(path.slice(1).map((n, i) => edgeIdx(path[i], n)))

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{cost}</b><span>当前路程</span></div>
        <div className="stat"><b>{atEnd ? best : '?'}</b><span>最短路程</span></div>
      </div>
      <GraphView
        nodes={NODES} edges={EDGES} w={680} h={390}
        hotEdges={hotEdges} hotNodes={new Set(path)}
        nodeColor={(id) => (id === 'G' && !path.includes('G') ? '#5a4a10' : undefined)}
        nodeBadge={(id) => (showDist ? `距A ${dist[id]}` : id === 'A' ? '起点' : id === 'G' ? '终点' : undefined)}
        onNode={click}
      />
      <div className={`msg ${atEnd ? (cost === best ? 'good' : 'bad') : 'muted'}`}>
        {!atEnd && `从 A 出发，依次点击相邻城市，规划一条到 G 的路线。路线：${path.join(' → ')}`}
        {atEnd && cost === best && `✓ ${path.join(' → ')}，总路程 ${cost}，这就是最短路！`}
        {atEnd && cost !== best && `路程 ${cost}，但存在更短的路线（${best}）。注意：一开始看起来近的路，未必全程最近。`}
      </div>
      <div className="row center">
        {!atEnd && (
          <button className="btn ghost small" onClick={() => { setShowDist(!showDist); setUsed(true) }}>
            {showDist ? '隐藏' : '显示'} Dijkstra 计算结果（使用后最多 2 星）
          </button>
        )}
        {atEnd && cost === best && <button className="btn primary" onClick={() => onWin(used ? 2 : 3)}>完成</button>}
        {atEnd && cost !== best && (
          <>
            <button className="btn primary" onClick={() => setPath(['A'])}>重新规划</button>
            <button className="btn ghost" onClick={() => onWin(1, '找到了一条路，但不是最短的。')}>就这样吧（1 星）</button>
          </>
        )}
        {path.length > 1 && !atEnd && <button className="btn ghost small" onClick={() => setPath(['A'])}>清空路线</button>}
      </div>
    </div>
  )
}
