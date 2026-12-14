import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const ROUNDS: [number[], number[]][] = [
  [[2, 5, 9], [1, 3, 4, 10]],
  [[1, 6, 7, 12, 15], [2, 3, 8, 9, 14]],
  [[4, 11, 13, 20], [5, 6, 7, 19, 21, 22]],
]

export default function MergeLanes({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [lanes, setLanes] = useState<[number[], number[]]>(ROUNDS[0])
  const [out, setOut] = useState<number[]>([])
  const [mistakes, setMistakes] = useState(0)
  const [shake, setShake] = useState<number | null>(null)
  const [comps, setComps] = useState(0)

  const take = (k: 0 | 1) => {
    const me = lanes[k], other = lanes[1 - k]
    if (!me.length) return
    if (other.length && other[0] < me[0]) {
      setMistakes(mistakes + 1)
      setShake(k)
      setTimeout(() => setShake(null), 400)
      return
    }
    if (other.length) setComps(comps + 1)
    const next: [number[], number[]] = k === 0 ? [me.slice(1), other] : [other, me.slice(1)]
    setLanes(next)
    setOut([...out, me[0]])
    if (!next[0].length && !next[1].length) {
      setTimeout(() => {
        if (round + 1 < ROUNDS.length) {
          setRound(round + 1)
          setLanes(ROUNDS[round + 1])
          setOut([])
        } else onWin(starsBy(mistakes, 0, 2), `拿错 ${mistakes} 次。`)
      }, 900)
    }
  }

  const Lane = ({ k, label }: { k: 0 | 1; label: string }) => (
    <div className={`panel ${shake === k ? 'shake' : ''}`} style={{ flex: 1, minWidth: 220 }}>
      <div className="muted" style={{ marginBottom: 8 }}>{label}（已排好序）</div>
      <div className="row" style={{ minHeight: 56 }}>
        {lanes[k].map((v, i) => (
          <div key={v} className="box" style={i === 0 ? { borderColor: 'var(--wc)', background: 'var(--panel2)' } : { opacity: 0.6 }}>{v}</div>
        ))}
        {!lanes[k].length && <span className="muted">空了</span>}
      </div>
      <button className="btn primary" style={{ marginTop: 10, width: '100%' }} disabled={!lanes[k].length} onClick={() => take(k)}>
        取出队首 {lanes[k][0] ?? ''} ↓
      </button>
    </div>
  )

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS.length}</b><span>回合</span></div>
        <div className="stat"><b>{comps}</b><span>比较次数</span></div>
        <div className="stat"><b className={mistakes ? 'bad' : ''}>{mistakes}</b><span>拿错</span></div>
      </div>
      <div className="row" style={{ alignItems: 'stretch' }}>
        <Lane k={0} label="左队列" />
        <Lane k={1} label="右队列" />
      </div>
      <div className="panel" style={{ marginTop: 16 }}>
        <div className="muted" style={{ marginBottom: 8 }}>合并结果</div>
        <div className="row" style={{ minHeight: 56 }}>
          {out.map((v) => <div key={v} className="box hit">{v}</div>)}
        </div>
      </div>
      <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>每一步只需比较两个队首，把更小的那个放进结果。</p>
    </div>
  )
}
