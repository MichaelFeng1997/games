import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const ROUNDS = [
  [50, 30, 70, 20, 40, 60, 80, 35, 65],
  [10, 20, 30, 40, 50],
]
const W = 680, LEVEL_H = 72, DEPTH = 5

function pos(idx: number) {
  const d = Math.floor(Math.log2(idx + 1))
  const p = idx + 1 - 2 ** d
  return { x: ((p + 0.5) / 2 ** d) * W, y: 34 + d * LEVEL_H, d }
}
function correctSlot(tree: Record<number, number>, v: number) {
  let i = 0
  const path: number[] = []
  while (tree[i] !== undefined) {
    path.push(tree[i])
    i = v < tree[i] ? 2 * i + 1 : 2 * i + 2
  }
  return { i, path }
}

export default function BstInsert({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const seq = ROUNDS[round]
  const [tree, setTree] = useState<Record<number, number>>({ 0: seq[0] })
  const [k, setK] = useState(1)
  const [mistakes, setMistakes] = useState(0)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const done = k >= seq.length
  const v = seq[k]

  const slots: number[] = []
  Object.keys(tree).forEach((s) => {
    const i = +s
    ;[2 * i + 1, 2 * i + 2].forEach((c) => {
      if (tree[c] === undefined && pos(c).d < DEPTH) slots.push(c)
    })
  })

  const place = (slot: number) => {
    if (done) return
    const { i, path } = correctSlot(tree, v)
    if (slot !== i) {
      setMistakes(mistakes + 1)
      setMsg({ t: `✗ 不对哦。从根开始比较：${path.map((p) => `${v} ${v < p ? '<' : '>'} ${p} → ${v < p ? '左' : '右'}`).join('，')}`, ok: false })
      return
    }
    const t = { ...tree, [slot]: v }
    setTree(t)
    setMsg(null)
    const nk = k + 1
    setK(nk)
    if (nk >= seq.length) {
      const depth = Math.max(...Object.keys(t).map((s) => pos(+s).d)) + 1
      setMsg({ t: round === 1 ? `⚠️ 按从小到大的顺序插入，树退化成了一条“链”，高度 ${depth}，查找变得和逐个查找一样慢！` : `✓ 插入完成，树高 ${depth}。`, ok: true })
      setTimeout(() => {
        if (round + 1 < ROUNDS.length) {
          setRound(round + 1)
          setTree({ 0: ROUNDS[round + 1][0] })
          setK(1)
          setMsg(null)
        } else onWin(starsBy(mistakes, 0, 2), `放错 ${mistakes} 次。`)
      }, round === 1 ? 2600 : 1300)
    }
  }

  const edges = Object.keys(tree).map(Number).filter((i) => i > 0)
  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS.length}</b><span>回合</span></div>
        <div className="stat"><b style={{ color: 'var(--warn)' }}>{done ? '—' : v}</b><span>待插入</span></div>
        <div className="stat"><b className={mistakes ? 'bad' : ''}>{mistakes}</b><span>放错</span></div>
      </div>
      <p className="muted" style={{ textAlign: 'center', fontSize: 14 }}>
        插入队列：{seq.map((x, i) => <span key={i} className="chip" style={{ margin: 2, opacity: i < k ? 0.35 : 1, borderColor: i === k ? 'var(--warn)' : undefined }}>{x}</span>)}
      </p>
      <div className="svg-wrap">
        <svg viewBox={`0 0 ${W} ${34 + DEPTH * LEVEL_H - 20}`} width={W}>
          {edges.map((i) => {
            const a = pos(i), b = pos(Math.floor((i - 1) / 2))
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#4a5590" strokeWidth={2} />
          })}
          {!done && slots.map((i) => {
            const a = pos(i), b = pos(Math.floor((i - 1) / 2))
            return <line key={'e' + i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#2c3a6e" strokeDasharray="4 4" />
          })}
          {!done && slots.map((i) => {
            const a = pos(i)
            return (
              <g key={'s' + i} onClick={() => place(i)} style={{ cursor: 'pointer' }}>
                <circle cx={a.x} cy={a.y} r={18} fill="#0b1020" stroke="#b48cff" strokeDasharray="4 3" strokeWidth={2} />
                <text x={a.x} y={a.y + 5} textAnchor="middle" fill="#b48cff" fontSize={14}>+</text>
              </g>
            )
          })}
          {Object.entries(tree).map(([s, val]) => {
            const a = pos(+s)
            return (
              <g key={s}>
                <circle cx={a.x} cy={a.y} r={21} fill="#b48cff" />
                <text x={a.x} y={a.y + 6} textAnchor="middle" fontWeight={800} fontSize={16} fill="#0b1020">{val}</text>
              </g>
            )
          })}
        </svg>
      </div>
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : 'muted'}`}>
        {msg?.t ?? '比当前节点小就往左走，大就往右走，直到找到空位。点击紫色虚线圈放下数字。'}
      </div>
    </div>
  )
}
