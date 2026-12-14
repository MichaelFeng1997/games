import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const TARGETS = [6, 37, 200, 255]
const WEIGHTS = [128, 64, 32, 16, 8, 4, 2, 1]
const popcount = (n: number) => n.toString(2).split('1').length - 1

export default function BitSwitch({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [value, setValue] = useState(0)
  const [clicks, setClicks] = useState(0)
  const target = TARGETS[round]
  const solved = value === target

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < TARGETS.length) {
        setRound(round + 1)
        setValue(0)
      } else {
        const min = TARGETS.reduce((s, n) => s + popcount(n), 0)
        onWin(starsBy(clicks - min, 0, 6), `一共拨动 ${clicks} 次开关，最少需要 ${min} 次。`)
      }
    }, 800)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  const parts = WEIGHTS.filter((w) => value & w)
  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{TARGETS.length}</b><span>回合</span></div>
        <div className="stat"><b>{clicks}</b><span>拨动次数</span></div>
      </div>
      <p className="muted" style={{ textAlign: 'center' }}>目标十进制数</p>
      <div className="big-target">{target}</div>
      <div style={{ height: 28 }} />
      <div className="bits">
        {WEIGHTS.map((w) => (
          <button
            key={w}
            className={`bit ${value & w ? 'on' : ''}`}
            onClick={() => {
              if (solved) return
              setValue(value ^ w)
              setClicks(clicks + 1)
            }}
          >
            <span className="bulb">{value & w ? 1 : 0}</span>
            <span className="w">{w}</span>
          </button>
        ))}
      </div>
      <div className={`msg ${solved ? 'good' : ''}`} style={{ fontSize: 20, marginTop: 24 }}>
        <span className="mono">{value.toString(2).padStart(8, '0')}</span>
        <span className="muted"> ₂ = </span>
        {parts.length ? parts.join(' + ') : '0'} = <b>{value}</b>
        {solved && ' ✓'}
      </div>
    </div>
  )
}
