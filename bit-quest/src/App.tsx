import { useState } from 'react'
import { useProgress } from './game/progress'
import { LEVELS } from './levels'
import WorldMap from './components/WorldMap'
import LevelPlayer from './components/LevelPlayer'

export default function App() {
  const { progress, record, reset } = useProgress()
  const [levelId, setLevelId] = useState<string | null>(null)
  const level = LEVELS.find((l) => l.id === levelId)

  if (level) {
    const sameWorld = LEVELS.filter((l) => l.world === level.world)
    const next = sameWorld[sameWorld.indexOf(level) + 1]
    return (
      <LevelPlayer
        key={level.id}
        level={level}
        best={progress[level.id]}
        onWin={(s) => record(level.id, s)}
        onExit={() => setLevelId(null)}
        onNext={next ? () => setLevelId(next.id) : undefined}
      />
    )
  }
  return <WorldMap progress={progress} onPlay={setLevelId} onReset={reset} />
}
