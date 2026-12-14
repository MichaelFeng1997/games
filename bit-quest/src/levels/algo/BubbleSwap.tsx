import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const ROUNDS = [
  [5, 2, 8, 1, 4],
  [7, 3, 9, 1, 6, 2, 8],
]
const inversions = (a: number[]) => {
  let n = 0
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i] > a[j]) n++
  return n
}

export default function BubbleSwap({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const [arr, setArr] = useState(ROUNDS[0])
  const [swaps, setSwaps] = useState(0)
  const [wasted, setWasted] = useState(0)
  const [flash, setFlash] = useState<number | null>(null)
  const inv = inversions(arr)
  const solved = inv === 0
  const max = Math.max(...arr)

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < ROUNDS.length) {
        setRound(round + 1)
        setArr(ROUNDS[round + 1])
      } else {
        const min = ROUNDS.reduce((s, r) => s + inversions(r), 0)
        onWin(starsBy(swaps - min, 0, 4), `交换 ${swaps} 次，理论最少 ${min} 次（= 逆序对总数）。`)
      }
    }, 900)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  const swap = (i: number) => {
    if (solved) return
    const a = [...arr]
    ;[a[i], a[i + 1]] = [a[i + 1], a[i]]
    if (arr[i] < arr[i + 1]) {
      setWasted(wasted + 1)
      setFlash(i)
      setTimeout(() => setFlash(null), 400)
    }
    setArr(a)
    setSwaps(swaps + 1)
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS.length}</b><span>回合</span></div>
        <div className="stat"><b>{swaps}</b><span>交换次数</span></div>
        <div className="stat"><b style={{ color: 'var(--warn)' }}>{inv}</b><span>剩余逆序对</span></div>
        <div className="stat"><b className={wasted ? 'bad' : ''}>{wasted}</b><span>反向交换</span></div>
      </div>
      <div className="bars">
        {arr.map((v, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'flex-end', height: '100%' }}>
            <div className="bar-col">
              <div className={`bar ${solved ? 'sorted' : ''} ${flash === i || flash === i - 1 ? 'shake' : ''}`} style={{ height: `${(v / max) * 220 + 20}px` }}>{v}</div>
            </div>
            {i < arr.length - 1 && (
              <button className="swap-btn" style={{ margin: '0 4px 8px' }} onClick={() => swap(i)} title="交换相邻两根">⇄</button>
            )}
          </div>
        ))}
      </div>
      <div className={`msg ${solved ? 'good' : 'muted'}`}>
        {solved ? '✓ 从小到大排好了！' : '只能交换相邻的两根柱子。每次“左大右小”的交换会正好消灭一个逆序对。'}
      </div>
    </div>
  )
}
