import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const TARGETS = ['FF8800', '3366CC', '9C27B0']
const HEX = '0123456789ABCDEF'
const dist = (from: number, to: number) => Math.min((to - from + 16) % 16, (from - to + 16) % 16)

export default function HexColor({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [digits, setDigits] = useState([0, 0, 0, 0, 0, 0])
  const [clicks, setClicks] = useState(0)
  const target = TARGETS[round]
  const current = digits.map((d) => HEX[d]).join('')
  const solved = current === target

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < TARGETS.length) {
        setRound(round + 1)
        setDigits([0, 0, 0, 0, 0, 0])
      } else {
        const min = TARGETS.reduce((s, t) => s + [...t].reduce((a, c) => a + dist(0, HEX.indexOf(c)), 0), 0)
        onWin(starsBy(clicks - min, 4, 20), `共点击 ${clicks} 次（最少 ${min} 次，可以利用 F→0 的循环哦）。`)
      }
    }, 900)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  const bump = (i: number, d: number) => {
    if (solved) return
    setDigits(digits.map((v, j) => (j === i ? (v + d + 16) % 16 : v)))
    setClicks(clicks + 1)
  }
  const ch = ['R 红', 'G 绿', 'B 蓝']

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{TARGETS.length}</b><span>回合</span></div>
        <div className="stat"><b>{clicks}</b><span>点击次数</span></div>
      </div>
      <div className="row center" style={{ gap: 30 }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: 150, height: 110, borderRadius: 16, background: '#' + target, border: '2px solid #fff3' }} />
          <p className="muted">目标颜色</p>
        </div>
        <div style={{ fontSize: 30 }}>{solved ? '✅' : '≟'}</div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: 150, height: 110, borderRadius: 16, background: '#' + current, border: '2px solid #fff3', transition: 'background .2s' }} />
          <p className="mono">#{current}</p>
        </div>
      </div>
      <div className="row center" style={{ gap: 18, marginTop: 10 }}>
        {[0, 1, 2].map((c) => {
          const v = digits[c * 2] * 16 + digits[c * 2 + 1]
          return (
            <div key={c} className="panel" style={{ textAlign: 'center' }}>
              <div className="muted" style={{ fontSize: 13 }}>{ch[c]}</div>
              <div className="row center" style={{ gap: 6, margin: '8px 0' }}>
                {[0, 1].map((k) => {
                  const i = c * 2 + k
                  return (
                    <div key={k} className="col" style={{ alignItems: 'center', gap: 4 }}>
                      <button className="btn small" onClick={() => bump(i, 1)}>▲</button>
                      <div className="mono" style={{ fontSize: 34, fontWeight: 800, width: 40 }}>{HEX[digits[i]]}</div>
                      <button className="btn small" onClick={() => bump(i, -1)}>▼</button>
                      <div className="mono muted" style={{ fontSize: 11 }}>{digits[i].toString(2).padStart(4, '0')}</div>
                    </div>
                  )
                })}
              </div>
              <div className="muted" style={{ fontSize: 13 }}>
                {HEX[digits[c * 2]]}×16 + {HEX[digits[c * 2 + 1]]} = <b style={{ color: 'var(--text)' }}>{v}</b>
              </div>
            </div>
          )
        })}
      </div>
      <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>提示：每个十六进制位正好对应 4 个二进制位（下方的小字）。</p>
    </div>
  )
}
