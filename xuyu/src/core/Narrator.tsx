import { useEffect, useRef, useState } from 'react'
import { useGame } from './game'

interface Props {
  lines: string[]
  /**
   * false（默认）：每一行都要点一下才继续，最后一行点完后触发 onDone。
   * true：最后一行一出现就触发 onDone，并作为提示留在屏幕上。
   */
  prompt?: boolean
  onDone?: () => void
}

const PAUSE = '，。？！…—、：；'

export function Narrator({ lines, prompt = false, onDone }: Props) {
  const { sound } = useGame()
  const [idx, setIdx] = useState(0)
  const [n, setN] = useState(0)
  const fired = useRef(false)
  const cb = useRef(onDone)
  cb.current = onDone

  const line = lines[idx] ?? ''
  const full = n >= line.length
  const last = idx >= lines.length - 1
  const fire = () => {
    if (fired.current) return
    fired.current = true
    cb.current?.()
  }

  useEffect(() => {
    if (lines.length === 0 || (prompt && last)) fire()
    if (lines.length) sound.line()
  }, [idx]) // eslint-disable-line

  // 逐字浮现
  useEffect(() => {
    if (full) return
    const prev = line[n - 1]
    const delay = n === 0 ? 160 : PAUSE.includes(prev) ? 190 : 46
    const t = setTimeout(() => setN(n + 1), delay)
    return () => clearTimeout(t)
  }, [n, idx, full, line])

  useEffect(() => {
    const advance = () => {
      if (!full) return setN(line.length)
      if (!last) {
        setIdx(idx + 1)
        setN(0)
        return
      }
      if (!prompt) fire()
    }
    const onPtr = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest?.('[data-noadvance]')) return
      advance()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' && e.key !== 'Enter') return
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      e.preventDefault()
      advance()
    }
    window.addEventListener('pointerdown', onPtr)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPtr)
      window.removeEventListener('keydown', onKey)
    }
  }, [full, last, idx, prompt, line]) // eslint-disable-line

  const waiting = full && (!last || !prompt) && lines.length > 0
  return (
    <div className="narr">
      <p className="narr-prev" key={'p' + idx}>{idx > 0 ? lines[idx - 1] : ' '}</p>
      <p className="narr-cur" key={'c' + idx}>
        <span>{line.slice(0, n)}</span>
        <span className="narr-rest">{line.slice(n)}</span>
      </p>
      <div className={`narr-go ${waiting ? 'on' : ''}`}>▾</div>
    </div>
  )
}
