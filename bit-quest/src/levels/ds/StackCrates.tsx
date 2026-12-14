import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const ROUNDS = [
  [2, 1, 3],
  [3, 2, 4, 1, 5],
  [3, 1, 2],
  [4, 5, 3, 2, 1],
  [2, 4, 3, 1, 6, 5],
  [1, 5, 2, 4, 3],
]

function possible(target: number[]) {
  const st: number[] = []
  let next = 1
  for (const t of target) {
    while (next <= target.length && (st.length === 0 || st[st.length - 1] !== t)) st.push(next++)
    if (st[st.length - 1] !== t) return false
    st.pop()
  }
  return true
}

export default function StackCrates({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const target = ROUNDS[round]
  const n = target.length
  const [next, setNext] = useState(1)
  const [stack, setStack] = useState<number[]>([])
  const [out, setOut] = useState<number[]>([])
  const [mistakes, setMistakes] = useState(0)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)

  const advance = (text: string) => {
    setMsg({ t: text, ok: true })
    setTimeout(() => {
      if (round + 1 < ROUNDS.length) {
        setRound(round + 1)
        setNext(1); setStack([]); setOut([]); setMsg(null)
      } else onWin(starsBy(mistakes, 0, 2), `失误 ${mistakes} 次。`)
    }, 1200)
  }

  const push = () => {
    if (next > n) return
    setStack([...stack, next])
    setNext(next + 1)
    setMsg(null)
  }
  const pop = () => {
    if (!stack.length) return
    const top = stack[stack.length - 1]
    const want = target[out.length]
    if (top !== want) {
      setMistakes(mistakes + 1)
      setMsg({ t: `✗ 出口现在需要 ${want} 号箱子，栈顶却是 ${top}。`, ok: false })
      return
    }
    const o = [...out, top]
    setStack(stack.slice(0, -1))
    setOut(o)
    if (o.length === n) advance('✓ 出货顺序完全正确！')
    else setMsg(null)
  }
  const impossible = () => {
    if (!possible(target)) advance('✓ 判断正确！这个顺序用一个栈确实做不到。')
    else {
      setMistakes(mistakes + 1)
      setMsg({ t: '✗ 其实这个顺序是可以做到的，再试试看。', ok: false })
    }
  }
  const resetRound = () => { setNext(1); setStack([]); setOut([]); setMsg(null) }
  const crate = (v: number, hl = false) => (
    <div key={v} className="box" style={{ width: 60, height: 44, background: hl ? 'var(--wc)' : '#7a5a2a', color: hl ? '#0b1020' : '#ffe6b3', borderColor: '#0006' }}>{v}</div>
  )

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS.length}</b><span>订单</span></div>
        <div className="stat"><b className={mistakes ? 'bad' : ''}>{mistakes}</b><span>失误</span></div>
      </div>
      <p style={{ textAlign: 'center' }}>
        订单要求的出货顺序：
        {target.map((v, i) => (
          <span key={i} className="chip" style={{ margin: '0 3px', fontSize: 18, background: i < out.length ? 'var(--good)' : undefined, color: i < out.length ? '#0b1020' : undefined }}>{v}</span>
        ))}
      </p>
      <div className="row center" style={{ alignItems: 'flex-end', gap: 28, margin: '20px 0' }}>
        <div className="col" style={{ alignItems: 'center' }}>
          <div className="muted">📥 进货（只能按 1,2,3… 顺序）</div>
          <div className="row" style={{ minHeight: 50 }}>
            {Array.from({ length: n - next + 1 }, (_, i) => crate(next + i, i === 0))}
          </div>
        </div>
        <div className="col" style={{ alignItems: 'center' }}>
          <div className="muted">🗼 栈（只能动最上面）</div>
          <div style={{ width: 90, minHeight: 250, border: '3px solid var(--line)', borderTop: 0, borderRadius: '0 0 12px 12px', display: 'flex', flexDirection: 'column-reverse', alignItems: 'center', gap: 4, padding: 6 }}>
            {stack.map((v, i) => crate(v, i === stack.length - 1))}
          </div>
        </div>
        <div className="col" style={{ alignItems: 'center' }}>
          <div className="muted">📤 已出货</div>
          <div className="row" style={{ minHeight: 50 }}>{out.map((v) => crate(v))}</div>
        </div>
      </div>
      <div className="row center">
        <button className="btn primary" onClick={push} disabled={next > n}>入栈 PUSH {next <= n ? next : ''}</button>
        <button className="btn primary" onClick={pop} disabled={!stack.length}>出栈 POP {stack[stack.length - 1] ?? ''}</button>
        <button className="btn danger" onClick={impossible}>这个订单做不到！</button>
        <button className="btn ghost small" onClick={resetRound}>重摆本单</button>
      </div>
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : ''}`}>{msg?.t}</div>
    </div>
  )
}
