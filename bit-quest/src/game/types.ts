import type { ComponentType } from 'react'

export type Stars = 1 | 2 | 3

export interface LevelProps {
  /** 通关时调用，给出星级和一句评语 */
  onWin: (stars: Stars, note?: string) => void
}

export interface LevelDef {
  id: string
  world: string
  title: string
  /** 关卡前的知识卡片，每一项是一段 */
  intro: string[]
  /** 一句话目标 */
  goal: string
  /** 通关后的要点回顾 */
  recap: string
  component: ComponentType<LevelProps>
}

export interface WorldDef {
  id: string
  name: string
  emoji: string
  color: string
  desc: string
  /** 规划中的主题，便于以后加关卡 */
  topics: string[]
}

/** 根据数值和阈值给星：value <= a 三星，<= b 两星，否则一星 */
export function starsBy(value: number, a: number, b: number): Stars {
  if (value <= a) return 3
  if (value <= b) return 2
  return 1
}
