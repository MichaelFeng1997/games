import { useEffect, useMemo, useState } from 'react'
import { CHAPTERS } from './chapters'
import { Sound } from './core/audio'
import { ClockStore } from './core/clock'
import { Field, type Mood } from './core/Field'
import { GameCtx } from './core/game'
import { emptySave, loadSave, storeSave, type Save } from './core/save'
import Hub from './screens/Hub'
import Prologue from './screens/Prologue'
import Runner from './screens/Runner'

type View = { k: 'prologue' } | { k: 'hub' } | { k: 'chapter'; i: number }

export default function App() {
  const clock = useMemo(() => new ClockStore(), [])
  const sound = useMemo(() => new Sound(), [])
  const [save, setSave] = useState<Save>(loadSave)
  const [view, setView] = useState<View>(() => (save.message ? { k: 'hub' } : { k: 'prologue' }))

  const update = (patch: (s: Save) => Save) =>
    setSave((s) => {
      const n = patch(s)
      storeSave(n)
      return n
    })

  // 浏览器要求由一次点击来唤醒声音
  useEffect(() => {
    sound.muted = save.muted
    const wake = () => sound.ensure()
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    return () => {
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', wake)
    }
  }, []) // eslint-disable-line

  const mute = () => {
    sound.setMuted(!save.muted)
    update((s) => ({ ...s, muted: !s.muted }))
  }
  const toHub = () => {
    sound.pad(98)
    setView({ k: 'hub' })
  }

  const ch = view.k === 'chapter' ? CHAPTERS[view.i] : null
  const mood: Mood = ch?.mood ?? 'night'
  const glow = ch?.glow ?? 'radial-gradient(ellipse at 50% 44%, rgba(255,197,110,.06), transparent 60%)'

  return (
    <GameCtx.Provider value={{ save, clock, sound }}>
      <div className="app">
        <Field mood={mood} />
        <div className="glow" style={{ background: glow }} />
        <div className="vignette" />
        <div className="grain" />
        <div className="layer">
          {view.k === 'prologue' && (
            <div className="screen">
              <Prologue
                onDone={(message) => {
                  update((s) => ({ ...s, message, times: {} }))
                  setView({ k: 'chapter', i: 0 })
                }}
              />
            </div>
          )}
          {view.k === 'hub' && (
            <div className="screen">
              <Hub
                onPlay={(i) => setView({ k: 'chapter', i })}
                onMute={mute}
                onReset={() => {
                  update(() => ({ ...emptySave(), muted: save.muted }))
                  sound.pad(null)
                  setView({ k: 'prologue' })
                }}
              />
            </div>
          )}
          {view.k === 'chapter' && (
            <Runner
              key={view.i}
              index={view.i}
              onMute={mute}
              onHub={toHub}
              onFinish={(id, ns) => update((s) => ({ ...s, times: { ...s.times, [id]: Math.min(s.times[id] ?? Infinity, ns) } }))}
              onNext={() => (view.i + 1 < CHAPTERS.length ? setView({ k: 'chapter', i: view.i + 1 }) : toHub())}
            />
          )}
        </div>
      </div>
    </GameCtx.Provider>
  )
}
