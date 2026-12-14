import { useCallback, useState } from 'react'
import type { Stars } from './types'

const KEY = 'bit-quest-progress-v1'
export type Progress = Record<string, Stars>

function load(): Progress {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') as Progress
  } catch {
    return {}
  }
}

export function useProgress() {
  const [progress, setProgress] = useState<Progress>(load)
  const record = useCallback((id: string, stars: Stars) => {
    setProgress((p) => {
      const next = { ...p, [id]: Math.max(p[id] ?? 0, stars) as Stars }
      localStorage.setItem(KEY, JSON.stringify(next))
      return next
    })
  }, [])
  const reset = useCallback(() => {
    localStorage.removeItem(KEY)
    setProgress({})
  }, [])
  return { progress, record, reset }
}
