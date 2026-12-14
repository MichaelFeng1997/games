import { useMemo, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const N = 31
const ROUNDS = 3

function makeRound() {
  const set = new Set<number>()
  while (set.size < N) set.add(1 + Math.floor(Math.random() * 99))
  const arr = [...set].sort((a, b) => a - b)
  return { arr, target: arr[Math.floor(Math.random() * N)] }
}

export default function BinarySearch({ onWin }: LevelProps) {
  const rounds = useMemo(() => Array.from({ length: ROUNDS }, makeRound), [])
  const [round, setRound] = useState(0)
  const [opened, setOpened] = useState<number[]>([])
  const [total, setTotal] = useState(0)
  const [found, setFound] = useState(false)
  const { arr, target } = rounds[round]

  let lo = 0, hi = N - 1
  for (const i of opened) {
    if (arr[i] < target) lo = Math.max(lo, i + 1)
    else if (arr[i] > target) hi = Math.min(hi, i - 1)
  }

  const open = (i: number) => {
    if (found || opened.includes(i)) return
    setOpened([...opened, i])
    const t = total + 1
    setTotal(t)
    if (arr[i] === target) {
      setFound(true)
      setTimeout(() => {
        if (round + 1 < ROUNDS) {
          setRound(round + 1)
          setOpened([])
          setFound(false)
        } else onWin(starsBy(t, 15, 21), `三轮一共打开 ${t} 个箱子。31 个箱子用二分法最多只要开 5 次。`)
      }, 1100)
    }
  }
  const last = opened[opened.length - 1]

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{ROUNDS}</b><span>回合</span></div>
        <div className="stat"><b>{opened.length}</b><span>本轮开箱</span></div>
        <div className="stat"><b>{total}</b><span>总开箱</span></div>
      </div>
      <p style={{ textAlign: 'center' }}>箱子里的数字<b>从左到右递增</b>。找到藏着 <span className="chip" style={{ fontSize: 22, color: 'var(--wc)' }}>{target}</span> 的箱子！</p>
      <div className="boxes">
        {arr.map((v, i) => {
          const isOpen = opened.includes(i)
          const out = i < lo || i > hi
          return (
            <button
              key={i}
              className={`box ${isOpen ? 'open' : ''} ${out && !isOpen ? 'out' : ''} ${isOpen && v === target ? 'hit' : ''}`}
              onClick={() => open(i)}
            >
              {isOpen ? v : '?'}
              <small>#{i}</small>
            </button>
          )
        })}
      </div>
      <div className={`msg ${found ? 'good' : ''}`}>
        {found
          ? '🎉 找到了！'
          : last === undefined
            ? '提示：先打开正中间的箱子（#15），看看目标在左半边还是右半边。'
            : `#${last} 是 ${arr[last]}，比目标${arr[last] < target ? '小 → 目标在右边' : '大 → 目标在左边'}。剩余可能的范围：#${lo} ~ #${hi}（${hi - lo + 1} 个）`}
      </div>
    </div>
  )
}
