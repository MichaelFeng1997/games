const KEY = 'xuyu-save-v1'

export interface Save {
  /** 玩家写下的那句话 */
  message: string
  /** 每一章花掉的故事时间（纳秒），保留最好的一次 */
  times: Record<string, number>
  muted: boolean
}

export const emptySave = (): Save => ({ message: '', times: {}, muted: false })

export function loadSave(): Save {
  try {
    return { ...emptySave(), ...(JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Save>) }
  } catch {
    return emptySave()
  }
}
export function storeSave(s: Save) {
  localStorage.setItem(KEY, JSON.stringify(s))
}
