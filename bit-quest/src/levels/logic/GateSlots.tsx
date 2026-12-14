import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'
import { CircuitView, evaluate, type Choice, type CNode, type GateType } from './circuit'

export interface SlotPuzzle {
  nodes: CNode[]
  h: number
  /** 每个输出的目标函数 */
  target: (inp: Record<string, boolean>) => Record<string, boolean>
}

const TWO: GateType[] = ['AND', 'OR', 'XOR', 'NAND', 'NOR']
const ONE: GateType[] = ['NOT', 'BUF']

export function makeGateSlots(puzzles: SlotPuzzle[], s3: number, s2: number) {
  return function GateSlots({ onWin }: LevelProps) {
    const [round, setRound] = useState(0)
    const [choice, setChoice] = useState<Choice>({})
    const [clicks, setClicks] = useState(0)
    const pz = puzzles[round]
    const ins = pz.nodes.filter((n) => n.kind === 'in')
    const outs = pz.nodes.filter((n) => n.kind === 'out')
    const combos = Array.from({ length: 1 << ins.length }, (_, m) =>
      Object.fromEntries(ins.map((n, i) => [n.id, !!((m >> (ins.length - 1 - i)) & 1)])),
    )
    const rows = combos.map((inp) => {
      const v = evaluate(pz.nodes, inp, choice)
      const t = pz.target(inp)
      return { inp, v, t, ok: outs.every((o) => v[o.id] === t[o.id]) }
    })
    const solved = rows.every((r) => r.ok)
    const [probe, setProbe] = useState(0)
    const probeVals = evaluate(pz.nodes, combos[probe] ?? combos[0], choice)

    useEffect(() => {
      if (!solved) return
      const t = setTimeout(() => {
        if (round + 1 < puzzles.length) {
          setRound(round + 1)
          setChoice({})
          setProbe(0)
        } else onWin(starsBy(clicks, s3, s2), `一共切换了 ${clicks} 次门。`)
      }, 1000)
      return () => clearTimeout(t)
    }, [solved]) // eslint-disable-line

    const cycle = (id: string) => {
      if (solved) return
      const n = pz.nodes.find((x) => x.id === id)!
      const opts = (n.ins?.length ?? 1) === 1 ? ONE : TWO
      const cur = choice[id]
      const next = cur ? opts[(opts.indexOf(cur) + 1) % opts.length] : opts[0]
      setChoice({ ...choice, [id]: next })
      setClicks(clicks + 1)
    }
    const b = (x: boolean | null | undefined) => (x === null || x === undefined ? '?' : x ? 1 : 0)

    return (
      <div>
        <div className="hud">
          <div className="stat"><b>{round + 1}/{puzzles.length}</b><span>电路</span></div>
          <div className="stat"><b>{clicks}</b><span>切换次数</span></div>
          <div className="stat"><b>{rows.filter((r) => r.ok).length}/{rows.length}</b><span>真值表匹配</span></div>
        </div>
        <CircuitView nodes={pz.nodes} values={probeVals} choice={choice} width={640} height={pz.h} onSlot={cycle} />
        <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>
          点击紫色虚线框切换门的种类；点击真值表的某一行，可以在电路上看到这组输入的信号流动。
        </p>
        <table className="grid">
          <thead>
            <tr>
              {ins.map((n) => <th key={n.id}>{n.id}</th>)}
              {outs.map((o) => <th key={o.id}>{o.label ?? o.id} 目标</th>)}
              {outs.map((o) => <th key={o.id + 'c'}>{o.label ?? o.id} 当前</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.ok ? 'ok' : 'no'} onClick={() => setProbe(i)} style={{ cursor: 'pointer', outline: probe === i ? '2px solid var(--wc)' : undefined }}>
                {ins.map((n) => <td key={n.id}>{b(r.inp[n.id])}</td>)}
                {outs.map((o) => <td key={o.id}><b>{b(r.t[o.id])}</b></td>)}
                {outs.map((o) => <td key={o.id + 'c'}>{b(r.v[o.id])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        <div className={`msg ${solved ? 'good' : ''}`}>{solved ? '✓ 真值表完全吻合！' : ''}</div>
      </div>
    )
  }
}

const X = (v: boolean) => v
export const missingGatePuzzles: SlotPuzzle[] = [
  {
    h: 230,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 70 },
      { id: 'B', kind: 'in', x: 70, y: 160 },
      { id: 's1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 300, y: 115 },
      { id: 'Y', kind: 'out', ins: ['s1'], x: 520, y: 115 },
    ],
    target: ({ A, B }) => ({ Y: A || B }),
  },
  {
    h: 230,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 70 },
      { id: 'B', kind: 'in', x: 70, y: 170 },
      { id: 's1', kind: 'gate', slot: true, ins: ['A'], x: 220, y: 70 },
      { id: 's2', kind: 'gate', slot: true, ins: ['s1', 'B'], x: 390, y: 120 },
      { id: 'Y', kind: 'out', ins: ['s2'], x: 540, y: 120 },
    ],
    target: ({ A, B }) => ({ Y: !A && B }),
  },
  {
    h: 270,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 60 },
      { id: 'B', kind: 'in', x: 70, y: 140 },
      { id: 'C', kind: 'in', x: 70, y: 220 },
      { id: 's1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 230, y: 100 },
      { id: 's2', kind: 'gate', slot: true, ins: ['s1', 'C'], x: 400, y: 160 },
      { id: 'Y', kind: 'out', ins: ['s2'], x: 540, y: 160 },
    ],
    target: ({ A, B, C }) => ({ Y: (A && B) || C }),
  },
  {
    h: 230,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 70 },
      { id: 'B', kind: 'in', x: 70, y: 170 },
      { id: 's1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 240, y: 120 },
      { id: 's2', kind: 'gate', slot: true, ins: ['s1'], x: 400, y: 120 },
      { id: 'Y', kind: 'out', ins: ['s2'], x: 540, y: 120, label: 'Y（A 与 B 相等时亮）' },
    ],
    target: ({ A, B }) => ({ Y: X(A === B) }),
  },
]

export const adderPuzzles: SlotPuzzle[] = [
  {
    h: 250,
    nodes: [
      { id: 'A', kind: 'in', x: 70, y: 80 },
      { id: 'B', kind: 'in', x: 70, y: 170 },
      { id: 's1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 300, y: 70 },
      { id: 's2', kind: 'gate', slot: true, ins: ['A', 'B'], x: 300, y: 180 },
      { id: 'S', kind: 'out', ins: ['s1'], x: 500, y: 70, label: 'S 本位和' },
      { id: 'Co', kind: 'out', ins: ['s2'], x: 500, y: 180, label: 'C 进位' },
    ],
    target: ({ A, B }) => ({ S: A !== B, Co: A && B }),
  },
  {
    h: 330,
    nodes: [
      { id: 'A', kind: 'in', x: 60, y: 50 },
      { id: 'B', kind: 'in', x: 60, y: 130 },
      { id: 'Ci', kind: 'in', x: 60, y: 270, label: 'Cin' },
      { id: 'x1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 190, y: 70 },
      { id: 'x2', kind: 'gate', slot: true, ins: ['x1', 'Ci'], x: 340, y: 60 },
      { id: 'a1', kind: 'gate', slot: true, ins: ['A', 'B'], x: 190, y: 190 },
      { id: 'a2', kind: 'gate', slot: true, ins: ['x1', 'Ci'], x: 340, y: 200 },
      { id: 'o1', kind: 'gate', slot: true, ins: ['a1', 'a2'], x: 460, y: 260 },
      { id: 'S', kind: 'out', ins: ['x2'], x: 520, y: 60, label: 'S' },
      { id: 'Co', kind: 'out', ins: ['o1'], x: 580, y: 180, label: 'Cout' },
    ],
    target: ({ A, B, Ci }) => {
      const n = +A + +B + +Ci
      return { S: n % 2 === 1, Co: n >= 2 }
    },
  },
]
