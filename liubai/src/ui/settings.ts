// 设置：鼠标灵敏度、视角上下颠倒、音量、画面精细程度（四档）。
// 单独存一份（不在存档里）：“重新开始”只清进度，不清设置。启动时就套用。

import { clamp } from '../core/math'
import type { Game } from '../core/types'

export interface Settings {
  /** 灵敏度倍率 0.3..2.5 */
  sensitivity: number
  invertY: boolean
  /** 总音量 0..1 */
  volume: number
  /** 画面：0 掌机，1 清简，2 适中，3 精细（见 QUALITY_TIERS） */
  quality: QualityIndex
}

const KEY = 'liubai.settings.v1'
const BASE_SENS = 0.0024
const BASE_STICK = 2.6

// ── 画质分档（掌机档排在最前）──
// 旧设置里 quality 0/1/2 是清简/适中/精细：读进来时加一（QUALITY_VERSION 记在存的设置里）。
export type QualityIndex = 0 | 1 | 2 | 3
export interface QualityTier {
  name: string
  /** 内部分辨率相对画布像素的倍率（帧率保护从这里往下降） */
  scale: number
  /** 帧率保护最多降到这里 */
  floor: number
  /** 内部分辨率的高最多这么多像素（0 = 不限）：掌机档以 800p 为准 */
  maxHeight: number
  /** 勾线模糊几遍：2 = 横竖各一遍；1 = 一遍做完（略糙，省一张全屏） */
  linePasses: 1 | 2
  /** 笔触层（雨丝、风线、飞鸟、落叶……）画多少：0.5 稀，0.75 中，1 全 */
  strokes: number
  /** 地上的墨迹最多几块、接地影最多几个（combat-fx） */
  marks: number
  shadows: number
  /** 动画 LOD（米）：这么远以外的疵隔帧更新骨架，再远冻结（敌人那边读） */
  animLod: readonly [number, number]
  /** 帧率保护：'always' 一直按帧时调；'net' 只在帧时长期超了才降（安全网） */
  dynamic: 'always' | 'net'
  /** 帧时预算（毫秒）：超过它就降分辨率 */
  budgetMs: number
}
export const QUALITY_TIERS: readonly QualityTier[] = [
  { name: '掌机', scale: 0.75, floor: 0.5, maxHeight: 800, linePasses: 1, strokes: 0.5, marks: 16, shadows: 8, animLod: [15, 40], dynamic: 'always', budgetMs: 25 },
  { name: '清简', scale: 0.6, floor: 0.5, maxHeight: 0, linePasses: 1, strokes: 0.5, marks: 24, shadows: 8, animLod: [20, 50], dynamic: 'net', budgetMs: 20 },
  { name: '适中', scale: 0.8, floor: 0.55, maxHeight: 0, linePasses: 2, strokes: 0.75, marks: 48, shadows: 16, animLod: [25, 60], dynamic: 'net', budgetMs: 20 },
  { name: '精细', scale: 1, floor: 0.6, maxHeight: 0, linePasses: 2, strokes: 1, marks: 64, shadows: 16, animLod: [25, 60], dynamic: 'net', budgetMs: 20 },
]
export const QUALITY_SCALE = QUALITY_TIERS.map((q) => q.scale)
export const QUALITY_NAMES = QUALITY_TIERS.map((q) => q.name)
export const QUALITY_MAX: QualityIndex = 3
const QUALITY_VERSION = 2
/** 现在用的这一档（applySettings 时记下；combat-fx、敌人的动画 LOD 读它） */
export let activeQuality: QualityTier = QUALITY_TIERS[QUALITY_MAX]

export function defaultSettings(): Settings {
  return { sensitivity: 1, invertY: false, volume: 0.8, quality: QUALITY_MAX }
}

export function loadSettings(): Settings {
  const s = defaultSettings()
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<Settings> & { qv?: number }
      if (typeof p.sensitivity === 'number') s.sensitivity = clamp(p.sensitivity, 0.3, 2.5)
      if (typeof p.invertY === 'boolean') s.invertY = p.invertY
      if (typeof p.volume === 'number') s.volume = clamp(p.volume, 0, 1)
      if (typeof p.quality === 'number' && p.quality >= 0) {
        const q = p.qv === QUALITY_VERSION ? p.quality : p.quality + 1
        s.quality = clamp(Math.round(q), 0, QUALITY_MAX) as QualityIndex
      }
    }
  } catch {
    /* 读不到就用默认 */
  }
  return s
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, qv: QUALITY_VERSION }))
  } catch {
    /* 存不进去就算了 */
  }
}

export function applySettings(g: Game, s: Settings): void {
  g.input.mouseSensitivity = BASE_SENS * s.sensitivity
  g.input.stickSpeed = BASE_STICK * Math.sqrt(s.sensitivity)
  g.input.invertY = s.invertY
  g.audio?.setMaster(s.volume)
  activeQuality = QUALITY_TIERS[s.quality] ?? QUALITY_TIERS[QUALITY_MAX]
  const p = g.pipeline as typeof g.pipeline & { setQuality?(q: QualityTier): void }
  if (p.setQuality) p.setQuality(activeQuality)
  else if (g.pipeline.renderScale !== activeQuality.scale) g.pipeline.renderScale = activeQuality.scale
}

// ── 难度与心手 ──────────────────────────────────────────────
// 和上面的设置不同，这两样记在存档里（save.combat.difficulty / xinshou）：换一卷画可以换一种打法。
// 合成到 g.combat.assist：window = 难度的窗口 × 心手的倍率（心手关了就是 1）；damageTaken、maxAttackers 只看难度。
// 心手的倍率由 levels/rest.ts 按残稿数算好，经 setXinshou 传进来；别处不直接写 assist.window。

import type { Difficulty } from '../core/types'
import { SAVE_KEY } from '../core/save'

export const DIFFICULTY: Record<Difficulty, { name: string; window: number; damageTaken: number; maxAttackers: number }> = {
  danca: { name: '淡彩', window: 1.5, damageTaken: 0.5, maxAttackers: 1 },
  sese: { name: '设色', window: 1, damageTaken: 1, maxAttackers: 2 },
  zhongcai: { name: '重彩', window: 0.8, damageTaken: 1, maxAttackers: 2 },
}
export const DIFFICULTY_ORDER: readonly Difficulty[] = ['danca', 'sese', 'zhongcai']

/** 心手：每个残稿 +3%，封顶 +30% */
export const XINSHOU_PER = 0.03
export const XINSHOU_MAX = 1.3

const xinshouMul = new WeakMap<Game, number>()

function combatPrefs(g: Game): { difficulty: Difficulty; xinshou: boolean } {
  const c = g.save.data.combat
  // 只认自己的键（原来 `in` 认继承来的键，'constructor' 让 assist.window 成了 NaN）
  const d = c && Object.hasOwn(DIFFICULTY, c.difficulty) ? c.difficulty : 'sese'
  return { difficulty: d, xinshou: c ? c.xinshou !== false : true }
}

/** 按存档里的难度、心手（和歇处传来的心手倍率）写 g.combat.assist */
export function applyAssist(g: Game): void {
  const a = g.combat?.assist
  if (!a) return
  const p = combatPrefs(g)
  const d = DIFFICULTY[p.difficulty]
  const x = p.xinshou ? clamp(xinshouMul.get(g) ?? 1, 1, XINSHOU_MAX) : 1
  a.window = d.window * x
  a.damageTaken = d.damageTaken
  a.maxAttackers = d.maxAttackers
}

/** 心手的倍率（1 … 1.3）：歇处按残稿数算好交到这里；也可以直接给残稿数 xinshouFor(n) */
export function setXinshou(g: Game, mul: number): void {
  xinshouMul.set(g, clamp(mul, 1, XINSHOU_MAX))
  applyAssist(g)
}

/** n 个残稿对应的心手倍率 */
export function xinshouFor(residues: number): number {
  return Math.min(XINSHOU_MAX, 1 + XINSHOU_PER * Math.max(0, residues))
}

export function getDifficulty(g: Game): Difficulty {
  return combatPrefs(g).difficulty
}

export function getXinshou(g: Game): boolean {
  return combatPrefs(g).xinshou
}

/** 改难度 / 心手：写进存档并马上生效 */
export function setCombatPrefs(g: Game, patch: Partial<{ difficulty: Difficulty; xinshou: boolean }>): void {
  const data = g.save.data
  const c = (data.combat ??= { hpMax: 100, inkUnlocked: false, difficulty: 'sese', xinshou: true })
  if (patch.difficulty && Object.hasOwn(DIFFICULTY, patch.difficulty)) c.difficulty = patch.difficulty
  if (typeof patch.xinshou === 'boolean') c.xinshou = patch.xinshou
  applyAssist(g)
  persistCombatPrefs(g)
}

/**
 * 存：没在打的时候整份存（和平常一样）；打着的时候不整份存（交战中 journal 也不存），
 * 就只改已经存着的那一份里的这两项。存档关着（harness、试验场）时什么都不写。
 */
function persistCombatPrefs(g: Game): void {
  if (g.flags.noSave) return
  if (!g.combat?.engaged) {
    g.save.commit()
    return
  }
  try {
    const raw = localStorage.getItem(SAVE_KEY)
    if (!raw) return
    const stored = JSON.parse(raw) as { combat?: Record<string, unknown> }
    const c = g.save.data.combat!
    stored.combat = { ...(stored.combat ?? {}), difficulty: c.difficulty, xinshou: c.xinshou }
    localStorage.setItem(SAVE_KEY, JSON.stringify(stored))
  } catch {
    /* 存不进去就算了 */
  }
}
