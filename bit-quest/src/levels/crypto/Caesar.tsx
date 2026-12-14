import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const PLAIN = [
  'THIS IS A SECRET',
  'MEET ME AT THE OLD LIBRARY',
  'THE ENEMY KNOWS THE SYSTEM SO KEEP THE KEY SAFE AND NEVER REUSE IT',
]
const SHIFTS = [3, 7, 19]
const AZ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const shift = (s: string, k: number) => s.replace(/[A-Z]/g, (c) => AZ[(AZ.indexOf(c) + k + 26) % 26])

export default function Caesar({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [k, setK] = useState(0)
  const [clicks, setClicks] = useState(0)
  const cipher = shift(PLAIN[round], SHIFTS[round])
  const decoded = shift(cipher, -k)
  const solved = decoded === PLAIN[round]

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < PLAIN.length) {
        setRound(round + 1)
        setK(0)
      } else onWin(starsBy(clicks, 18, 40), `转动密码轮 ${clicks} 次。`)
    }, 1300)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  const turn = (d: number) => {
    if (solved) return
    setK((k + d + 26) % 26)
    setClicks(clicks + 1)
  }
  const freq = AZ.split('').map((c) => cipher.split(c).length - 1)
  const maxF = Math.max(...freq)
  const R1 = 150, R2 = 112, C = 175

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{PLAIN.length}</b><span>密信</span></div>
        <div className="stat"><b>{k}</b><span>当前偏移</span></div>
        <div className="stat"><b>{clicks}</b><span>转动次数</span></div>
      </div>
      <div className="panel mono" style={{ fontSize: 18, letterSpacing: 2, textAlign: 'center', marginBottom: 6 }}>
        <span className="muted" style={{ fontSize: 12 }}>截获的密文</span><br />{cipher}
      </div>
      <div className="panel mono" style={{ fontSize: 18, letterSpacing: 2, textAlign: 'center', color: solved ? 'var(--good)' : 'var(--warn)' }}>
        <span className="muted" style={{ fontSize: 12 }}>用偏移 {k} 解密</span><br />{decoded}
      </div>
      <div className="row center" style={{ gap: 30, marginTop: 10, alignItems: 'center' }}>
        <div className="col" style={{ alignItems: 'center' }}>
          <svg viewBox="0 0 350 350" width={300}>
            <circle cx={C} cy={C} r={170} fill="#121a33" stroke="#2c3a6e" />
            <circle cx={C} cy={C} r={130} fill="#1e2a55" stroke="#2c3a6e" />
            {AZ.split('').map((c, i) => {
              const a = (i / 26) * Math.PI * 2 - Math.PI / 2
              return <text key={'o' + c} x={C + R1 * Math.cos(a)} y={C + R1 * Math.sin(a) + 6} textAnchor="middle" fontSize={16} fontWeight={700} fill="#ff6fd8">{c}</text>
            })}
            <g style={{ transform: `rotate(${(k / 26) * 360}deg)`, transformOrigin: `${C}px ${C}px`, transition: 'transform .3s' }}>
              {AZ.split('').map((c, i) => {
                const a = (i / 26) * Math.PI * 2 - Math.PI / 2
                return <text key={'i' + c} x={C + R2 * Math.cos(a)} y={C + R2 * Math.sin(a) + 6} textAnchor="middle" fontSize={15} fill="#e8ecff">{c}</text>
              })}
            </g>
            <text x={C} y={C - 4} textAnchor="middle" fontSize={13} fill="#8c97c7">外圈 = 密文</text>
            <text x={C} y={C + 16} textAnchor="middle" fontSize={13} fill="#8c97c7">内圈 = 明文</text>
          </svg>
          <div className="row">
            <button className="btn" onClick={() => turn(-1)}>⟲ 逆转</button>
            <button className="btn" onClick={() => turn(1)}>顺转 ⟳</button>
          </div>
        </div>
        {round === 2 && (
          <div className="panel">
            <b>📊 密文字母频率</b>
            <p className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>英文里最常见的字母是 E，其次是 T、A、O…</p>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 120 }}>
              {freq.map((f, i) => (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                  <div style={{ width: 9, height: (f / maxF) * 100, background: f === maxF ? 'var(--warn)' : 'var(--wc)', borderRadius: 2 }} />
                  <span className="mono" style={{ fontSize: 8 }}>{AZ[i]}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className={`msg ${solved ? 'good' : 'muted'}`}>
        {solved ? '🔓 破译成功！' : round === 2 ? '这次偏移很大，一个个试太慢了。看看频率图，最高的那根柱子很可能就是 E。' : '转动内圈，直到下面一行变成有意义的英文。'}
      </div>
    </div>
  )
}
