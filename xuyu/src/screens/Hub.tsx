import { useState } from 'react'
import { CHAPTERS } from '../chapters'
import { useGame } from '../core/game'
import { clockText, msText } from '../core/util'

interface Props {
  onPlay: (i: number) => void
  onReset: () => void
  onMute: () => void
}

const X0 = 70, X1 = 930, Y = 78

/** 旅程：从“你”到“那个人”的一条线。 */
export default function Hub({ onPlay, onReset, onMute }: Props) {
  const { save } = useGame()
  const [notes, setNotes] = useState(false)
  const done = CHAPTERS.map((c) => save.times[c.id] !== undefined)
  const nDone = done.filter(Boolean).length
  const firstOpen = done.indexOf(false)
  const all = firstOpen < 0
  const total = CHAPTERS.reduce((s, c) => s + (save.times[c.id] ?? 0), 0)
  const xs = CHAPTERS.map((_, i) => X0 + ((i + 1) * (X1 - X0)) / (CHAPTERS.length + 1))
  const litTo = all ? X1 : nDone ? xs[nDone - 1] : X0

  return (
    <div className="hub">
      <div className="hub-title">须臾</div>
      <div className="hub-msg">「{save.message}」</div>
      <div className="hub-sub">
        {all ? `全程 ${msText(total)} 毫秒` : nDone ? `走到了「${CHAPTERS[nDone - 1].name}」，已经过去 ${clockText(total)} 秒` : '它还在你的指尖上'}
      </div>

      <svg viewBox="0 0 1000 170" width="1000">
        <line x1={X0} y1={Y} x2={X1} y2={Y} stroke="rgba(236,231,218,.16)" strokeDasharray="2 6" />
        <line x1={X0} y1={Y} x2={litTo} y2={Y} stroke="#ffc56e" strokeWidth="1.4" style={{ filter: 'drop-shadow(0 0 5px #ffc56e)' }} />
        <circle cx={X0} cy={Y} r="5" fill="#ffc56e" />
        <text x={X0} y={Y + 34} textAnchor="middle" fill="#ffc56e" fontSize="15" letterSpacing="2">你</text>
        <circle cx={X1} cy={Y} r="5" fill={all ? '#ffc56e' : 'none'} stroke={all ? 'none' : 'rgba(236,231,218,.35)'} />
        <text x={X1} y={Y + 34} textAnchor="middle" fill={all ? '#ffc56e' : '#7d8296'} fontSize="15" letterSpacing="2">那个人</text>
        {CHAPTERS.map((c, i) => {
          const locked = i > 0 && !done[i - 1]
          const cur = i === firstOpen
          return (
            <g key={c.id} className={`hub-node ${locked ? 'locked' : ''}`} onClick={() => !locked && onPlay(i)}>
              <rect x={xs[i] - 50} y={Y - 50} width="100" height="120" fill="transparent" />
              <text x={xs[i]} y={Y - 26} textAnchor="middle" fill="#7d8296" fontSize="12">{c.no}</text>
              {cur && <circle cx={xs[i]} cy={Y} r="12" fill="none" stroke="#ece7da" opacity=".5" style={{ transformBox: 'fill-box', transformOrigin: 'center', animation: 'halo 1.8s ease-out infinite' }} />}
              <circle className="hub-dot" cx={xs[i]} cy={Y} r="6.5" fill={done[i] ? '#ffc56e' : '#06070c'} stroke={done[i] ? 'none' : cur ? '#ece7da' : 'rgba(236,231,218,.4)'} strokeWidth="1.3" />
              <text x={xs[i]} y={Y + 36} textAnchor="middle" fill={done[i] || cur ? '#ece7da' : '#7d8296'} fontSize="18" letterSpacing="5" dx="2.5">{c.name}</text>
              <text x={xs[i]} y={Y + 58} textAnchor="middle" fill="#7d8296" fontSize="11" fontFamily="var(--mono)">
                {done[i] ? `${msText(save.times[c.id])} ms` : c.topic}
              </text>
            </g>
          )
        })}
      </svg>

      <div className="hub-foot">
        {firstOpen >= 0 && <button className="link" style={{ color: 'var(--warm)' }} onClick={() => onPlay(firstOpen)}>{nDone ? '继续上路' : '启程'}</button>}
        {nDone > 0 && <button className="link" onClick={() => setNotes(true)}>旅行笔记</button>}
        <button className="link" onClick={onMute}>声音 · {save.muted ? '关' : '开'}</button>
        <button className="link" onClick={() => confirm('重写那句话，旅程会从头开始。确定吗？') && onReset()}>重写那句话</button>
      </div>

      {notes && (
        <div className="overlay" onClick={() => setNotes(false)}>
          <h3>旅行笔记</h3>
          {CHAPTERS.filter((_, i) => done[i]).map((c) => (
            <section key={c.id}>
              <h4>{c.name}<small>{c.topic}</small></h4>
              {c.pairs.map(([a, b]) => (
                <div className="pair" key={a}><span>{a}</span><span>{b}</span></div>
              ))}
              <p>{c.fact}</p>
            </section>
          ))}
          <button className="btn" style={{ marginTop: 20 }}>合上</button>
        </div>
      )}
    </div>
  )
}
