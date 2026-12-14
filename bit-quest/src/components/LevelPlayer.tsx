import { useState } from 'react'
import type { LevelDef, Stars } from '../game/types'
import { WORLDS } from '../game/worlds'
import StarRow from './Stars'

interface Props {
  level: LevelDef
  best?: Stars
  onWin: (s: Stars) => void
  onExit: () => void
  onNext?: () => void
}

export default function LevelPlayer({ level, best, onWin, onExit, onNext }: Props) {
  const [phase, setPhase] = useState<'intro' | 'play' | 'won'>('intro')
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ stars: Stars; note?: string } | null>(null)
  const world = WORLDS.find((w) => w.id === level.world)!
  const Game = level.component

  const win = (stars: Stars, note?: string) => {
    setResult({ stars, note })
    setPhase('won')
    onWin(stars)
  }
  const restart = () => {
    setAttempt((a) => a + 1)
    setResult(null)
    setPhase('play')
  }

  return (
    <div className="player" style={{ ['--wc' as string]: world.color }}>
      <header className="player-header">
        <button className="btn ghost small" onClick={onExit}>← 地图</button>
        <div className="player-title">
          <span className="world-tag">{world.emoji} {world.name}</span>
          <h2>{level.title}</h2>
        </div>
        <div className="player-actions">
          {best && <StarRow n={best} size={14} />}
          <button className="btn ghost small" onClick={() => setPhase('intro')}>📖 知识卡</button>
          <button className="btn ghost small" onClick={restart}>↻ 重来</button>
        </div>
      </header>

      <div className="goal-bar">🎯 {level.goal}</div>

      <main className="stage">
        <Game key={attempt} onWin={win} />
      </main>

      {phase === 'intro' && (
        <div className="modal-back">
          <div className="modal">
            <div className="modal-kicker">📖 知识卡片</div>
            <h3>{level.title}</h3>
            {level.intro.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
            <div className="modal-goal">🎯 {level.goal}</div>
            <button className="btn primary" onClick={() => setPhase('play')}>开始挑战</button>
          </div>
        </div>
      )}

      {phase === 'won' && result && (
        <div className="modal-back">
          <div className="modal win">
            <div className="win-burst">通关！</div>
            <StarRow n={result.stars} size={44} />
            {result.note && <p className="note">{result.note}</p>}
            <div className="recap">
              <b>💡 要点回顾</b>
              <p>{level.recap}</p>
            </div>
            <div className="row center">
              <button className="btn ghost" onClick={restart}>再玩一次</button>
              <button className="btn ghost" onClick={onExit}>回到地图</button>
              {onNext && <button className="btn primary" onClick={onNext}>下一关 →</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
