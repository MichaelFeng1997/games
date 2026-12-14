import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

const REFS = [7, 0, 1, 2, 0, 3, 0, 4, 2, 3, 0, 3, 2, 1, 2, 0, 1, 7, 0, 1]
const F = 3

function simulate(policy: 'FIFO' | 'LRU' | 'OPT') {
  const frames: number[] = []
  const last: Record<number, number> = {}
  let faults = 0
  REFS.forEach((p, i) => {
    last[p] = i
    if (frames.includes(p)) return
    faults++
    if (frames.length < F) return void frames.push(p)
    let victim = 0
    if (policy === 'FIFO') victim = 0
    if (policy === 'LRU') victim = frames.reduce((b, f, k) => (last[f] < last[frames[b]] ? k : b), 0)
    if (policy === 'OPT') {
      const nextUse = (f: number) => { const n = REFS.indexOf(f, i + 1); return n < 0 ? Infinity : n }
      victim = frames.reduce((b, f, k) => (nextUse(f) > nextUse(frames[b]) ? k : b), 0)
    }
    if (policy === 'FIFO') { frames.shift(); frames.push(p) } else frames[victim] = p
  })
  return faults
}
const OPT = simulate('OPT'), FIFO = simulate('FIFO'), LRU = simulate('LRU')

export default function Paging({ onWin }: LevelProps) {
  const [i, setI] = useState(0)
  const [frames, setFrames] = useState<(number | null)[]>(Array(F).fill(null))
  const [faults, setFaults] = useState(0)
  const [history, setHistory] = useState<('hit' | 'miss')[]>([])
  const done = i >= REFS.length
  const page = REFS[i]
  const needEvict = !done && !frames.includes(page) && !frames.includes(null)

  // 命中或有空位时自动处理
  useEffect(() => {
    if (done || needEvict) return
    const t = setTimeout(() => {
      if (frames.includes(page)) setHistory((h) => [...h, 'hit'])
      else {
        const f = [...frames]
        f[f.indexOf(null)] = page
        setFrames(f)
        setFaults((x) => x + 1)
        setHistory((h) => [...h, 'miss'])
      }
      setI((x) => x + 1)
    }, 550)
    return () => clearTimeout(t)
  }, [i, done, needEvict]) // eslint-disable-line

  useEffect(() => {
    if (done) {
      const t = setTimeout(() => onWin(starsBy(faults - OPT, 0, 1), `缺页 ${faults} 次。对比：FIFO ${FIFO} 次，LRU ${LRU} 次，理论最优 OPT ${OPT} 次。`), 900)
      return () => clearTimeout(t)
    }
  }, [done]) // eslint-disable-line

  const evict = (k: number) => {
    if (!needEvict) return
    const f = [...frames]
    f[k] = page
    setFrames(f)
    setFaults(faults + 1)
    setHistory([...history, 'miss'])
    setI(i + 1)
  }
  const nextUse = (p: number | null) => {
    if (p === null) return null
    const n = REFS.indexOf(p, i + 1)
    return n < 0 ? '不再使用' : `${n - i} 步后`
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{Math.min(i + 1, REFS.length)}/{REFS.length}</b><span>访问进度</span></div>
        <div className="stat"><b className="bad">{faults}</b><span>缺页次数</span></div>
      </div>
      <div className="muted" style={{ marginBottom: 6 }}>程序将依次访问这些页面：</div>
      <div className="row" style={{ gap: 4 }}>
        {REFS.map((p, k) => (
          <div key={k} className="box" style={{
            width: 38, height: 44,
            borderColor: k === i ? 'var(--warn)' : undefined,
            background: history[k] === 'hit' ? '#5ee8a033' : history[k] === 'miss' ? '#ff6b8133' : undefined,
            opacity: k < i ? 0.6 : 1,
          }}>
            {p}
            <small>{history[k] === 'hit' ? '命中' : history[k] === 'miss' ? '缺页' : ''}</small>
          </div>
        ))}
      </div>
      <div className="row center" style={{ gap: 16, marginTop: 28 }}>
        {frames.map((p, k) => (
          <button key={k} onClick={() => evict(k)} className="col"
            style={{ alignItems: 'center', background: 'none', border: 0, cursor: needEvict ? 'pointer' : 'default' }}>
            <div className="box" style={{ width: 110, height: 90, fontSize: 34, borderColor: needEvict ? 'var(--bad)' : 'var(--line)', background: p === page && !needEvict ? 'var(--good)' : undefined }}>
              {p ?? ''}
            </div>
            <span className="muted">内存页框 {k + 1}</span>
            {needEvict && <span className="chip" style={{ marginTop: 4 }}>下次使用：{nextUse(p)}</span>}
          </button>
        ))}
      </div>
      <div className={`msg ${needEvict ? 'bad' : 'muted'}`}>
        {done ? '访问完成！' : needEvict ? `⚠️ 缺页！页面 ${page} 不在内存中，而内存已满。点击一个页框，把它换出去。` : `正在访问页面 ${page}…`}
      </div>
    </div>
  )
}
