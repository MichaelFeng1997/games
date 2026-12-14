import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const PROBLEMS: [number, number][] = [[5, 3], [11, 6], [23, 14], [45, 27]]
const W = 7

function Bits({ n, onToggle, highlight }: { n: number; onToggle?: (i: number) => void; highlight?: boolean }) {
  return (
    <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
      {Array.from({ length: W }, (_, k) => W - 1 - k).map((i) => {
        const on = (n >> i) & 1
        return (
          <button
            key={i}
            disabled={!onToggle}
            onClick={() => onToggle?.(i)}
            className="mono"
            style={{
              width: 44, height: 44, borderRadius: 8, fontSize: 22, fontWeight: 800,
              border: '1px solid var(--line)', cursor: onToggle ? 'pointer' : 'default', opacity: 1,
              background: on ? (highlight ? 'var(--wc)' : '#2b3a78') : 'var(--panel)',
              color: on && highlight ? '#0b1020' : 'var(--text)',
            }}
          >
            {on}
          </button>
        )
      })}
    </div>
  )
}

export default function BinaryAdd({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [ans, setAns] = useState(0)
  const [carry, setCarry] = useState(0)
  const [mistakes, setMistakes] = useState(0)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const [a, b] = PROBLEMS[round]

  const check = () => {
    if (ans === a + b) {
      if (round + 1 < PROBLEMS.length) {
        setMsg({ t: `✓ 正确！${a} + ${b} = ${a + b}`, ok: true })
        setTimeout(() => { setRound(round + 1); setAns(0); setCarry(0); setMsg(null) }, 900)
      } else {
        onWin(starsBy(mistakes, 0, 2), `出错 ${mistakes} 次。`)
      }
    } else {
      setMistakes(mistakes + 1)
      setMsg({ t: `✗ 不对哦，你写的是 ${ans}。从最右边一列开始，1+1=10，写 0 进 1。`, ok: false })
    }
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{PROBLEMS.length}</b><span>题目</span></div>
        <div className="stat"><b>{mistakes}</b><span>出错</span></div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'auto auto auto', gap: '10px 14px', justifyContent: 'center', alignItems: 'center' }}>
        <span className="muted" style={{ fontSize: 13 }}>进位（草稿）</span>
        <Bits n={carry} onToggle={(i) => setCarry(carry ^ (1 << i))} />
        <span />
        <span />
        <Bits n={a} />
        <span className="muted">= {a}</span>
        <span style={{ fontSize: 26, textAlign: 'right' }}>+</span>
        <Bits n={b} />
        <span className="muted">= {b}</span>
        <span />
        <div style={{ borderTop: '2px solid var(--text)' }} />
        <span />
        <span className="muted" style={{ fontSize: 13 }}>你的答案</span>
        <Bits n={ans} highlight onToggle={(i) => { setAns(ans ^ (1 << i)); setMsg(null) }} />
        <span className="muted">= {ans}</span>
      </div>
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : ''}`}>{msg?.t}</div>
      <div className="row center">
        <button className="btn primary" onClick={check}>提交答案</button>
      </div>
      <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>
        规则：0+0=0，0+1=1，1+1=10（写 0 进 1），1+1+1=11（写 1 进 1）。进位那一行只是草稿，帮你记账。
      </p>
    </div>
  )
}
