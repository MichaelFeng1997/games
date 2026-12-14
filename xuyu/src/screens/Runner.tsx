import { useEffect, useState } from 'react'
import { CHAPTERS } from '../chapters'
import { Clock } from '../core/ClockFace'
import { useGame } from '../core/game'
import { clockText, msText } from '../core/util'

interface Props {
  index: number
  onFinish: (id: string, ns: number) => void
  onNext: () => void
  onHub: () => void
  onMute: () => void
}

/** 一章的外壳：章节卡 → 场景 → 旅行笔记。 */
export default function Runner({ index, onFinish, onNext, onHub, onMute }: Props) {
  const { save, clock, sound } = useGame()
  const ch = CHAPTERS[index]
  const [phase, setPhase] = useState<'card' | 'play' | 'notes'>('card')
  const [took, setTook] = useState(0)
  const [base] = useState(() => CHAPTERS.slice(0, index).reduce((s, c) => s + (save.times[c.id] ?? 0), 0))
  const last = index === CHAPTERS.length - 1

  useEffect(() => {
    clock.reset(base)
    sound.ensure()
    sound.pad(ch.pad)
  }, []) // eslint-disable-line
  useEffect(() => {
    if (phase !== 'card') return
    const t = setTimeout(() => setPhase('play'), 3600)
    return () => clearTimeout(t)
  }, [phase])

  const Scene = ch.Scene
  return (
    <div className="screen" key={phase}>
      {phase !== 'card' && (
        <div className="hud" data-noadvance>
          <div className="hud-left">第{ch.no}章<b>{ch.name}</b></div>
          <Clock />
          <div className="hud-right">
            <button className="link" onClick={onMute}>声音 · {save.muted ? '关' : '开'}</button>
            <button className="link" onClick={onHub}>旅程</button>
          </div>
        </div>
      )}
      {phase === 'card' && (
        <div className="card" onClick={() => setPhase('play')}>
          <small>第{ch.no}章</small>
          <h1>{ch.name}</h1>
          <div className="rule" />
          <div className="t">t = {clockText(base)} s</div>
        </div>
      )}
      {phase === 'play' && (
        <Scene
          onDone={() => {
            const t = clock.elapsed
            setTook(t)
            onFinish(ch.id, t)
            if (last) onNext()
            else setPhase('notes')
          }}
        />
      )}
      {phase === 'notes' && (
        <div className="notes">
          <h3>旅行笔记 · {ch.topic}</h3>
          <table>
            <tbody>
              {ch.pairs.map(([a, b], i) => (
                <tr key={a} style={{ animationDelay: `${0.3 + i * 0.35}s` }}>
                  <td>{a}</td><td>——</td><td>{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fact">{ch.fact}</p>
          <div className="took">这一章用去 {msText(took)} 毫秒</div>
          <button className="btn" onClick={onNext}>继续上路</button>
        </div>
      )}
    </div>
  )
}
