// 存档：放在浏览器的 localStorage 里。
//
// 加了战斗以后是 v2（键 liubai.save.v2）：多了战斗、点化过的疵、Boss、歇处（见 types.ts 的 SaveData）。
// 读档：先读 v2 的键；没有才读 v1 的键（加战斗以前的存档），读进来按 migrate() 补齐，下次写就写到 v2。
//   · version 是 1 或 2 的都认（1 的迁移）；别的（坏了、将来的版本）丢掉、从头开始，不报错。
//   · v2 的键在却坏了：不再回头读 v1（免得把老进度翻出来）。
// 重新开始（reset）把两个键都删掉。v1 的键迁移后不删：留着当备份，反正不会再被读到。

import type { Difficulty, SaveApi, SaveData } from './types'

export const SAVE_KEY = 'liubai.save.v2'
/** v1 的键：只读，用来迁移 */
export const SAVE_KEY_V1 = 'liubai.save.v1'
export const SAVE_VERSION = 2

export function defaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    pigments: [],
    pos: null,
    yaw: 0,
    timeOfDay: 0.36,
    landmarks: [],
    trail: [],
    introDone: false,
    endingDone: false,
    staminaMax: 100,
    combat: { hpMax: 100, inkUnlocked: false, difficulty: 'sese', xinshou: true },
    blight: {},
    bosses: {},
    rests: { last: '', known: [] },
  }
}

/**
 * 把读到的东西整理成一份 v2 存档；认不得（不是对象、version 不是 1 或 2）返回 null。
 * v1 的字段原样留着，v2 的新字段缺什么补什么（v2 的档缺了也补：老版本的 v2 或手改过的）。
 * 每个字段都查类型——合法的 JSON、字段类型不对（手改过、localStorage 坏了一截）时，
 * 那一项退回 defaultSave() 的值，不让整个系统起不来（原来 trail: null 让长卷、颜料起不来，pos: "here" 把位置变成字符）。
 */
export function migrate(raw: unknown): SaveData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  if (p.version !== 1 && p.version !== 2) return null
  const d = defaultSave()
  const out: SaveData = { ...d, ...(p as Partial<SaveData>), version: SAVE_VERSION }
  // ── v1 的字段 ──
  out.pigments = strs(p.pigments) as SaveData['pigments']
  out.pos = Array.isArray(p.pos) && p.pos.length === 3 && p.pos.every(fin) ? [p.pos[0], p.pos[1], p.pos[2]] : null
  out.yaw = fin(p.yaw) ? p.yaw : d.yaw
  out.timeOfDay = fin(p.timeOfDay) ? p.timeOfDay : d.timeOfDay
  out.landmarks = strs(p.landmarks)
  out.trail = Array.isArray(p.trail) ? p.trail.filter(fin) : []
  if (out.trail.length % 2) out.trail.pop()
  out.introDone = p.introDone === true
  out.endingDone = p.endingDone === true
  out.staminaMax = fin(p.staminaMax) && p.staminaMax > 0 ? p.staminaMax : d.staminaMax
  if (p.hints !== undefined) out.hints = strs(p.hints)
  if (p.playTime !== undefined) out.playTime = fin(p.playTime) && p.playTime >= 0 ? p.playTime : 0
  if (p.brush !== undefined) out.brush = p.brush === true
  if (p.strokes !== undefined) {
    const s: Record<string, string> = {}
    if (isObj(p.strokes)) for (const [k, v] of Object.entries(p.strokes)) if (typeof v === 'string') s[k] = v
    out.strokes = s
  }
  if (p.seats !== undefined) out.seats = strs(p.seats)
  if (p.boat !== undefined) {
    const b = p.boat as Record<string, unknown> | null
    if (isObj(b) && fin(b.x) && fin(b.z) && fin(b.yaw)) out.boat = { x: b.x, z: b.z, yaw: b.yaw, ...(b.aboard === true ? { aboard: true } : {}) }
    else delete out.boat
  }
  // ── v2 的字段 ──
  const c = (isObj(p.combat) ? p.combat : {}) as Record<string, unknown>
  const dc = d.combat!
  out.combat = {
    hpMax: fin(c.hpMax) && c.hpMax > 0 ? c.hpMax : dc.hpMax,
    inkUnlocked: c.inkUnlocked === true,
    difficulty: typeof c.difficulty === 'string' && (DIFFICULTIES as readonly string[]).includes(c.difficulty) ? (c.difficulty as Difficulty) : dc.difficulty,
    xinshou: typeof c.xinshou === 'boolean' ? c.xinshou : dc.xinshou,
  }
  const blight: Record<string, 1> = {}
  if (isObj(p.blight)) for (const k of Object.keys(p.blight)) blight[k] = 1
  out.blight = blight
  const bosses: NonNullable<SaveData['bosses']> = {}
  if (isObj(p.bosses))
    for (const [k, v] of Object.entries(p.bosses)) {
      if (!isObj(v)) continue
      bosses[k] = { done: v.done === true, residues: fin(v.residues) && v.residues >= 0 ? v.residues : 0, falls: fin(v.falls) && v.falls >= 0 ? v.falls : 0 }
    }
  out.bosses = bosses
  const r = (isObj(p.rests) ? p.rests : {}) as Record<string, unknown>
  out.rests = { last: typeof r.last === 'string' ? r.last : '', known: strs(r.known) }
  if (p.scenery !== undefined) {
    const sc: NonNullable<SaveData['scenery']> = {}
    if (isObj(p.scenery))
      for (const [k, v] of Object.entries(p.scenery)) {
        if (Array.isArray(v) && v.length === 6 && typeof v[0] === 'string' && v.slice(1).every(fin)) sc[k] = [v[0], v[1], v[2], v[3], v[4], v[5]]
      }
    out.scenery = sc
  }
  // 老存档：赢过墨猪，笔就是湿的（赢的过场演到一半关掉页面时，笔湿那一下还没到）
  if (out.bosses.mozhu?.done) out.combat.inkUnlocked = true
  return out
}

const DIFFICULTIES = ['danca', 'sese', 'zhongcai'] as const

function fin(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 字符串数组（别的类型的元素丢掉；不是数组就是空的） */
function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** 从 localStorage 读一份（见文件头的规则）。读不到、认不得都是 null */
export function readStored(storage: Pick<Storage, 'getItem'> = localStorage): SaveData | null {
  const parse = (k: string): { found: boolean; data: SaveData | null } => {
    const s = storage.getItem(k)
    if (s === null) return { found: false, data: null }
    try {
      return { found: true, data: migrate(JSON.parse(s)) }
    } catch {
      return { found: true, data: null }
    }
  }
  const v2 = parse(SAVE_KEY)
  if (v2.found) return v2.data
  return parse(SAVE_KEY_V1).data
}

export function createSave(enabled: boolean): SaveApi {
  let data = defaultSave()
  if (enabled) {
    try {
      data = readStored() ?? data
    } catch {
      /* 读不到就从头开始 */
    }
  }
  const api: SaveApi = {
    data,
    commit() {
      if (!enabled) return
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(api.data))
      } catch {
        /* 存不进去就算了 */
      }
    },
    reset() {
      api.data = defaultSave()
      if (!enabled) return
      try {
        localStorage.removeItem(SAVE_KEY)
        localStorage.removeItem(SAVE_KEY_V1)
      } catch {
        /* 忽略 */
      }
    },
  }
  return api
}
