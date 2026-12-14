import { useState } from 'react'
import { WORLDS } from '../game/worlds'
import { LEVELS } from '../levels'
import type { Progress } from '../game/progress'
import StarRow from './Stars'

interface Props {
  progress: Progress
  onPlay: (id: string) => void
  onReset: () => void
}

export default function WorldMap({ progress, onPlay, onReset }: Props) {
  const [open, setOpen] = useState<string>(() => {
    // 默认展开第一个还没全部通关的世界
    const w = WORLDS.find((w) => LEVELS.some((l) => l.world === w.id && !progress[l.id]))
    return w?.id ?? WORLDS[0].id
  })
  const total = LEVELS.reduce((s, l) => s + (progress[l.id] ?? 0), 0)
  const cleared = LEVELS.filter((l) => progress[l.id]).length

  return (
    <div className="map">
      <header className="map-header">
        <div>
          <h1>🛰️ 比特远征</h1>
          <p className="subtitle">用双手探索计算机科学的每一片大陆</p>
        </div>
        <div className="totals">
          <div className="pill">★ {total} / {LEVELS.length * 3}</div>
          <div className="pill">已通关 {cleared} / {LEVELS.length}</div>
          <button
            className="btn ghost small"
            onClick={() => confirm('确定清空所有进度吗？') && onReset()}
          >
            重置进度
          </button>
        </div>
      </header>

      <div className="worlds">
        {WORLDS.map((w, wi) => {
          const levels = LEVELS.filter((l) => l.world === w.id)
          const ready = levels.length > 0
          const stars = levels.reduce((s, l) => s + (progress[l.id] ?? 0), 0)
          const isOpen = open === w.id && ready
          return (
            <section
              key={w.id}
              className={`world ${ready ? '' : 'locked'} ${isOpen ? 'open' : ''}`}
              style={{ ['--wc' as string]: w.color }}
            >
              <button className="world-head" onClick={() => ready && setOpen(w.id)}>
                <span className="world-emoji">{w.emoji}</span>
                <span className="world-title">
                  <span className="world-no">第 {wi + 1} 章</span>
                  <b>{w.name}</b>
                  <small>{w.desc}</small>
                </span>
                <span className="world-meta">
                  {ready ? `★ ${stars}/${levels.length * 3}` : '🚧 建造中'}
                </span>
              </button>
              {isOpen && (
                <div className="level-path">
                  {levels.map((l, i) => {
                    const unlocked = i === 0 || !!progress[levels[i - 1].id]
                    const s = progress[l.id] ?? 0
                    return (
                      <button
                        key={l.id}
                        className={`level-node ${s ? 'done' : ''} ${unlocked ? '' : 'disabled'}`}
                        disabled={!unlocked}
                        onClick={() => onPlay(l.id)}
                        title={l.goal}
                      >
                        <span className="level-no">{unlocked ? `${wi + 1}-${i + 1}` : '🔒'}</span>
                        <span className="level-name">{l.title}</span>
                        <StarRow n={s} size={14} />
                      </button>
                    )
                  })}
                </div>
              )}
              {(isOpen || !ready) && (
                <div className="topics">
                  {!ready && '规划中：'}
                  {w.topics.map((t) => (
                    <span key={t} className="topic">{t}</span>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
      <footer className="map-foot">进度自动保存在本机浏览器里。新关卡加在 src/levels 目录即可出现在地图上。</footer>
    </div>
  )
}
