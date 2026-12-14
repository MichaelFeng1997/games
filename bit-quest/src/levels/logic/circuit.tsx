import type { ReactElement } from 'react'
export type GateType = 'AND' | 'OR' | 'NOT' | 'XOR' | 'NAND' | 'NOR' | 'BUF'

export interface CNode {
  id: string
  kind: 'in' | 'gate' | 'out'
  type?: GateType
  /** 待玩家填的门 */
  slot?: boolean
  ins?: string[]
  x: number
  y: number
  /** 灯泡的目标状态 */
  want?: boolean
  label?: string
}

export const GATE_CN: Record<GateType, string> = {
  AND: '与', OR: '或', NOT: '非', XOR: '异或', NAND: '与非', NOR: '或非', BUF: '直通',
}

export function applyGate(t: GateType, v: boolean[]): boolean {
  switch (t) {
    case 'AND': return v.every(Boolean)
    case 'OR': return v.some(Boolean)
    case 'NOT': return !v[0]
    case 'BUF': return v[0]
    case 'XOR': return v.filter(Boolean).length % 2 === 1
    case 'NAND': return !v.every(Boolean)
    case 'NOR': return !v.some(Boolean)
  }
}

export type Choice = Record<string, GateType | undefined>

/** 计算每个节点的值；未填的门视为 null */
export function evaluate(nodes: CNode[], inputs: Record<string, boolean>, choice: Choice = {}) {
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]))
  const memo: Record<string, boolean | null> = {}
  const val = (id: string): boolean | null => {
    if (id in memo) return memo[id]
    const n = byId[id]
    let r: boolean | null
    if (n.kind === 'in') r = !!inputs[id]
    else {
      const vs = (n.ins ?? []).map(val)
      const t = n.slot ? choice[id] : n.type
      if (n.kind === 'out') r = vs[0]
      else if (!t || vs.some((v) => v === null)) r = null
      else r = applyGate(t, vs as boolean[])
    }
    memo[id] = r
    return r
  }
  nodes.forEach((n) => val(n.id))
  return memo
}

const GW = 74, GH = 46

function outPort(n: CNode): [number, number] {
  if (n.kind === 'in') return [n.x + 20, n.y]
  return [n.x + GW / 2, n.y]
}
function inPort(n: CNode, i: number): [number, number] {
  if (n.kind === 'out') return [n.x - 22, n.y]
  const k = n.ins?.length ?? 1
  return [n.x - GW / 2, n.y + (i - (k - 1) / 2) * 18]
}

interface ViewProps {
  nodes: CNode[]
  values: Record<string, boolean | null>
  choice?: Choice
  width: number
  height: number
  onInput?: (id: string) => void
  onSlot?: (id: string) => void
}

export function CircuitView({ nodes, values, choice = {}, width, height, onInput, onSlot }: ViewProps) {
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]))
  const wires: ReactElement[] = []
  nodes.forEach((n) =>
    (n.ins ?? []).forEach((src, i) => {
      const [x1, y1] = outPort(byId[src])
      const [x2, y2] = inPort(n, i)
      const mx = (x1 + x2) / 2
      const v = values[src]
      wires.push(
        <path
          key={n.id + i}
          d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
          fill="none"
          stroke={v ? '#ffd54a' : v === null ? '#3b4470' : '#4a5590'}
          strokeWidth={v ? 4 : 3}
          strokeDasharray={v === null ? '6 5' : undefined}
          style={{ filter: v ? 'drop-shadow(0 0 4px #ffd54a)' : undefined, transition: 'stroke .2s' }}
        />,
      )
    }),
  )

  return (
    <div className="svg-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} width={width}>
        {wires}
        {nodes.map((n) => {
          const v = values[n.id]
          if (n.kind === 'in')
            return (
              <g key={n.id} onClick={() => onInput?.(n.id)} style={{ cursor: onInput ? 'pointer' : 'default' }}>
                <circle cx={n.x} cy={n.y} r={20} fill={v ? '#ffd54a' : '#222b52'} stroke={onInput ? '#8c97c7' : '#2c3a6e'} strokeWidth={2} />
                <text x={n.x} y={n.y + 6} textAnchor="middle" fontSize={18} fontWeight={800} fill={v ? '#3a2a00' : '#e8ecff'}>{v ? 1 : 0}</text>
                <text x={n.x - 30} y={n.y + 6} textAnchor="end" fontSize={16} fill="#8c97c7">{n.label ?? n.id}</text>
              </g>
            )
          if (n.kind === 'out') {
            const ok = n.want === undefined || n.want === v
            return (
              <g key={n.id}>
                <circle cx={n.x} cy={n.y} r={22} fill={v ? '#ffd54a' : '#1a2042'} stroke={ok ? '#5ee8a0' : '#2c3a6e'} strokeWidth={3}
                  style={{ filter: v ? 'drop-shadow(0 0 12px #ffd54a)' : undefined }} />
                <text x={n.x} y={n.y + 7} textAnchor="middle" fontSize={20}>{v ? '💡' : v === null ? '?' : ''}</text>
                <text x={n.x + 32} y={n.y + 6} fontSize={15} fill="#e8ecff">{n.label ?? n.id}</text>
                {n.want !== undefined && (
                  <text x={n.x} y={n.y + 42} textAnchor="middle" fontSize={12} fill={ok ? '#5ee8a0' : '#ff6b81'}>
                    {n.want ? '要点亮' : '要熄灭'} {ok ? '✓' : ''}
                  </text>
                )}
              </g>
            )
          }
          const t = n.slot ? choice[n.id] : n.type
          return (
            <g key={n.id} onClick={() => n.slot && onSlot?.(n.id)} style={{ cursor: n.slot ? 'pointer' : 'default' }}>
              <rect x={n.x - GW / 2} y={n.y - GH / 2} width={GW} height={GH} rx={10}
                fill={n.slot ? '#2a2350' : '#1e2a55'} stroke={n.slot ? '#b48cff' : v ? '#ffd54a' : '#4a5590'}
                strokeWidth={2} strokeDasharray={n.slot && !t ? '5 4' : undefined} />
              <text x={n.x} y={n.y + (t ? 0 : 7)} textAnchor="middle" fontSize={t ? 15 : 22} fontWeight={800} fill="#e8ecff">{t ?? '?'}</text>
              {t && <text x={n.x} y={n.y + 16} textAnchor="middle" fontSize={11} fill="#8c97c7">{GATE_CN[t]}</text>}
              {n.slot && <text x={n.x} y={n.y - GH / 2 - 6} textAnchor="middle" fontSize={11} fill="#b48cff">点击切换</text>}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
