export interface GNode { id: string; x: number; y: number }
export interface GEdge { a: string; b: string; w: number }

export function dijkstra(nodes: GNode[], edges: GEdge[], src: string) {
  const dist: Record<string, number> = Object.fromEntries(nodes.map((n) => [n.id, Infinity]))
  dist[src] = 0
  const done = new Set<string>()
  while (done.size < nodes.length) {
    let u: string | null = null
    for (const n of nodes) if (!done.has(n.id) && (u === null || dist[n.id] < dist[u])) u = n.id
    if (u === null || dist[u] === Infinity) break
    done.add(u)
    for (const e of edges) {
      const v = e.a === u ? e.b : e.b === u ? e.a : null
      if (v && dist[u] + e.w < dist[v]) dist[v] = dist[u] + e.w
    }
  }
  return dist
}

export function kruskal(nodes: GNode[], edges: GEdge[]) {
  const parent: Record<string, string> = Object.fromEntries(nodes.map((n) => [n.id, n.id]))
  const f = (x: string): string => (parent[x] === x ? x : (parent[x] = f(parent[x])))
  let total = 0
  for (const e of [...edges].sort((p, q) => p.w - q.w)) {
    if (f(e.a) !== f(e.b)) {
      parent[f(e.a)] = f(e.b)
      total += e.w
    }
  }
  return total
}

interface Props {
  nodes: GNode[]
  edges: GEdge[]
  w: number
  h: number
  hotEdges?: Set<number>
  hotNodes?: Set<string>
  nodeColor?: (id: string) => string | undefined
  nodeBadge?: (id: string) => string | undefined
  onNode?: (id: string) => void
  onEdge?: (i: number) => void
}

export function GraphView({ nodes, edges, w, h, hotEdges, hotNodes, nodeColor, nodeBadge, onNode, onEdge }: Props) {
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]))
  return (
    <div className="svg-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} width={w}>
        {edges.map((e, i) => {
          const a = byId[e.a], b = byId[e.b]
          const hot = hotEdges?.has(i)
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
          return (
            <g key={i} onClick={() => onEdge?.(i)} style={{ cursor: onEdge ? 'pointer' : 'default' }}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={18} />
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={hot ? 'var(--wc)' : '#3b4878'} strokeWidth={hot ? 6 : 3}
                style={{ filter: hot ? 'drop-shadow(0 0 5px var(--wc))' : undefined }} />
              <circle cx={mx} cy={my} r={14} fill="#0b1020" stroke={hot ? 'var(--wc)' : '#3b4878'} />
              <text x={mx} y={my + 5} textAnchor="middle" fontSize={14} fontWeight={700} fill="#e8ecff">{e.w}</text>
            </g>
          )
        })}
        {nodes.map((n) => {
          const hot = hotNodes?.has(n.id)
          const badge = nodeBadge?.(n.id)
          return (
            <g key={n.id} onClick={() => onNode?.(n.id)} style={{ cursor: onNode ? 'pointer' : 'default' }}>
              <circle cx={n.x} cy={n.y} r={24} fill={nodeColor?.(n.id) ?? (hot ? 'var(--wc)' : '#1e2a55')} stroke="var(--wc)" strokeWidth={2} />
              <text x={n.x} y={n.y + 6} textAnchor="middle" fontSize={18} fontWeight={800} fill={hot ? '#0b1020' : '#e8ecff'}>{n.id}</text>
              {badge && (
                <text x={n.x} y={n.y - 32} textAnchor="middle" fontSize={13} fill="#ffd54a">{badge}</text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
