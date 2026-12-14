import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const M = 7
const ROUNDS = [
  [10, 24, 17, 5, 31, 12],
  [14, 22, 8, 50, 29, 36],
]

function slotFor(table: (number | null)[], key: number) {
  let i = key % M
  const probes = [i]
  while (table[i] !== null) {
    i = (i + 1) % M
    probes.push(i)
  }
  return { i, probes }
}

export default function HashTable({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const keys = ROUNDS[round]
  const [table, setTable] = useState<(number | null)[]>(Array(M).fill(null))
  const [k, setK] = useState(0)
  const [mistakes, setMistakes] = useState(0)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const key = keys[k]
  const done = k >= keys.length

  const put = (i: number) => {
    if (done) return
    const { i: right, probes } = slotFor(table, key)
    if (i !== right) {
      setMistakes(mistakes + 1)
      setMsg({
        t: `✗ ${key} mod ${M} = ${key % M}${probes.length > 1 ? `，但 ${probes.slice(0, -1).join('、')} 号已被占用，要依次往后找空位` : ''}。`,
        ok: false,
      })
      return
    }
    const t = [...table]
    t[i] = key
    setTable(t)
    setMsg(probes.length > 1 ? { t: `发生了冲突！${key} 往后探测了 ${probes.length - 1} 格。`, ok: true } : null)
    if (k + 1 >= keys.length) {
      setTimeout(() => {
        if (round + 1 < ROUNDS.length) {
          setRound(round + 1)
          setTable(Array(M).fill(null))
          setK(0)
          setMsg(null)
        } else onWin(starsBy(mistakes, 0, 2), `放错 ${mistakes} 次。`)
      }, 1200)
    }
    setK(k + 1)
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS.length}</b><span>回合</span></div>
        <div className="stat"><b className={mistakes ? 'bad' : ''}>{mistakes}</b><span>放错</span></div>
      </div>
      <div className="row center" style={{ marginBottom: 18 }}>
        {keys.map((x, i) => (
          <span key={i} className="chip" style={{ fontSize: 18, opacity: i < k ? 0.3 : 1, borderColor: i === k ? 'var(--warn)' : undefined }}>{x}</span>
        ))}
      </div>
      {!done && (
        <div className="big-target" style={{ fontSize: 40 }}>
          {key} <span className="muted" style={{ fontSize: 22 }}>mod {M} = ?</span>
        </div>
      )}
      <div className="row center" style={{ marginTop: 24, gap: 8 }}>
        {table.map((v, i) => (
          <button key={i} onClick={() => put(i)} className="col" style={{ alignItems: 'center', gap: 4, background: 'none', border: 0 }}>
            <div className="box" style={{ width: 70, height: 70, fontSize: 22, background: v !== null ? '#b48cff' : 'var(--panel2)', color: v !== null ? '#0b1020' : undefined }}>
              {v ?? ''}
            </div>
            <span className="muted mono">[{i}]</span>
          </button>
        ))}
      </div>
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : 'muted'}`}>
        {msg?.t ?? '用 “键 mod 7” 算出桶号；如果桶被占了，就往右一格一格找空桶（到末尾再绕回 0）。'}
      </div>
    </div>
  )
}
