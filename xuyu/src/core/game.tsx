import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ClockStore } from './clock'
import type { Sound } from './audio'
import type { Save } from './save'

export interface Game {
  save: Save
  clock: ClockStore
  sound: Sound
}

export const GameCtx = createContext<Game>(null as unknown as Game)
export const useGame = () => useContext(GameCtx)

/** 订阅钟面读数 */
export function useClockValue() {
  const { clock } = useGame()
  return useSyncExternalStore(clock.subscribe, clock.get)
}

export interface SceneProps {
  onDone: () => void
}
