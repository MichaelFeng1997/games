import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'
import { CircuitView, evaluate, type CNode } from './circuit'

const P: { nodes: CNode[]; h: number }[] = [
  {
    h: 260,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 80 },
      { id: 'B', kind: 'in', x: 70, y: 180 },
      { id: 'g1', kind: 'gate', type: 'AND', ins: ['A', 'B'], x: 300, y: 130 },
      { id: 'L', kind: 'out', ins: ['g1'], x: 520, y: 130, want: true, label: '灯' },
    ],
  },
  {
    h: 300,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 60 },
      { id: 'B', kind: 'in', x: 70, y: 140 },
      { id: 'C', kind: 'in', x: 70, y: 240 },
      { id: 'g1', kind: 'gate', type: 'OR', ins: ['A', 'B'], x: 230, y: 100 },
      { id: 'g2', kind: 'gate', type: 'NOT', ins: ['C'], x: 230, y: 240 },
      { id: 'g3', kind: 'gate', type: 'AND', ins: ['g1', 'g2'], x: 400, y: 170 },
      { id: 'L', kind: 'out', ins: ['g3'], x: 540, y: 170, want: true, label: '灯' },
    ],
  },
  {
    h: 340,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 60 },
      { id: 'B', kind: 'in', x: 70, y: 160 },
      { id: 'C', kind: 'in', x: 70, y: 260 },
      { id: 'g1', kind: 'gate', type: 'XOR', ins: ['A', 'B'], x: 240, y: 70 },
      { id: 'g2', kind: 'gate', type: 'AND', ins: ['B', 'C'], x: 240, y: 200 },
      { id: 'g3', kind: 'gate', type: 'NOT', ins: ['A'], x: 240, y: 295 },
      { id: 'g4', kind: 'gate', type: 'AND', ins: ['g2', 'g3'], x: 400, y: 245 },
      { id: 'L1', kind: 'out', ins: ['g1'], x: 540, y: 70, want: true, label: '灯1' },
      { id: 'L2', kind: 'out', ins: ['g4'], x: 540, y: 245, want: true, label: '灯2' },
    ],
  },
  {
    h: 340,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 40 },
      { id: 'B', kind: 'in', x: 70, y: 110 },
      { id: 'C', kind: 'in', x: 70, y: 200 },
      { id: 'D', kind: 'in', x: 70, y: 280 },
      { id: 'g1', kind: 'gate', type: 'NAND', ins: ['A', 'B'], x: 220, y: 75 },
      { id: 'g2', kind: 'gate', type: 'NOR', ins: ['C', 'D'], x: 220, y: 240 },
      { id: 'g3', kind: 'gate', type: 'XOR', ins: ['g1', 'g2'], x: 390, y: 120 },
      { id: 'g4', kind: 'gate', type: 'AND', ins: ['B', 'C'], x: 390, y: 280 },
      { id: 'L1', kind: 'out', ins: ['g3'], x: 540, y: 120, want: true, label: '灯1' },
      { id: 'L2', kind: 'out', ins: ['g4'], x: 540, y: 280, want: false, label: '灯2' },
    ],
  },
]

export default function LightUp({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [inputs, setInputs] = useState<Record<string, boolean>>({})
  const [toggles, setToggles] = useState(0)
  const { nodes, h } = P[round]
  const values = evaluate(nodes, inputs)
  const solved = nodes.filter((n) => n.kind === 'out').every((n) => values[n.id] === n.want)

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < P.length) {
        setRound(round + 1)
        setInputs({})
      } else onWin(starsBy(toggles, 14, 24), `一共拨动 ${toggles} 次输入开关。`)
    }, 900)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{P.length}</b><span>电路</span></div>
        <div className="stat"><b>{toggles}</b><span>拨动次数</span></div>
      </div>
      <CircuitView
        nodes={nodes}
        values={values}
        width={640}
        height={h}
        onInput={(id) => {
          if (solved) return
          setInputs({ ...inputs, [id]: !inputs[id] })
          setToggles(toggles + 1)
        }}
      />
      <div className={`msg ${solved ? 'good' : 'muted'}`}>
        {solved ? '⚡ 电路接通！' : '点击左侧的圆形开关，在 0 和 1 之间切换。先想一想再动手，拨动次数越少星星越多。'}
      </div>
    </div>
  )
}
