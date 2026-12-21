// 迷路时的一句低语。
//
// 不画箭头，不打标记。游走里一个半分钟没有任何进展（没找到颜料、没认出新的地方、没碰过什么、
// 也没往最近的那一处颜料走近多少），就在画面上轻轻说一句：往哪个方向，那儿是什么样子。
// 每处颜料最多说一次；说过一次，下一回要等得更久。过场、展卷、暂歇时不说，过场刚完也先等一等。
//
// 自动化（harness）时默认不说（免得搅了别的测试的截图），URL 加 guide=1 才开；guide=0 在哪儿都关掉。
// 状态在 window.__lb.guide（见 tools/scenarios/guide-first.mjs）。

import type { Game, PigmentId, PigmentSite, System } from '../core/types'
import { isUiExt, type UiExt } from '../ui/index'

/** 多久没有进展算迷路（秒，只数能玩的时间） */
const LOST_AFTER = 90
/** 说过一次以后，下一回要再等这么久 */
const AGAIN_AFTER = 150
/** 往最近的那一处走近这么多（米）算有进展 */
const CLOSER = 30
/** 离那一处已经这么近（米）就不说了：快到了，自己会看见 */
const ALMOST = 55
/** 过场、展卷之后先等这么久才说（秒） */
const SETTLE = 4
const SAY_SECONDS = 5.5

const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']

/** 从 (x, z) 望 (tx, tz) 是哪个方向（北 = -Z） */
export function dirWord(x: number, z: number, tx: number, tz: number): string {
  const a = Math.atan2(tx - x, -(tz - z))
  const i = Math.round(a / (Math.PI / 4))
  return DIRS[((i % 8) + 8) % 8]
}

const LINES: Record<PigmentId, (dir: string) => string> = {
  green: (d) => `往${d}，水湄的石头脚下，有一点石绿。`,
  ochre: (d) => `往${d}，有一面坡，土是红的。那是赭石。`,
  blue: (d) => `往${d}，石林深处，有一面崖是青的。`,
  red: (d) => `往${d}，瀑布旁边的石头，红得像朱砂。`,
  gold: () => '五色都有了。主峰顶上，还空着。',
}

export const guideDebug = {
  enabled: false,
  /** 多久没有进展了（秒） */
  idle: 0,
  /** 说过的话：游戏时间、对哪一处、说了什么 */
  said: [] as { t: number; id: PigmentId; text: string; cinematic: boolean }[],
}

export default function createGuide(g: Game): System {
  let ui: UiExt | null = null
  let started = false
  let idle = 0
  let wait = LOST_AFTER
  /** 能玩的状态连续了多久（过场刚完时先等一等） */
  let calm = 0
  /** 这一段里离最近那一处的最近距离 */
  let best = Infinity
  let bestId: PigmentId | null = null
  const told = new Set<PigmentId>()

  const progress = () => {
    idle = 0
    best = Infinity
    bestId = null
  }

  /** 还没研过的里面最近的一处（untold：只看还没说过的）。金在最后：前四种没齐之前不提 */
  const nearest = (untold: boolean): { site: PigmentSite; d: number } | null => {
    const p = g.player.state.position
    let out: { site: PigmentSite; d: number } | null = null
    for (const site of g.world.layout.pigments) {
      if (g.pigments.has(site.id) || (untold && told.has(site.id))) continue
      if (site.id === 'gold' && g.pigments.count < 4) continue
      const d = Math.hypot(site.pos.x - p.x, site.pos.z - p.z)
      if (!out || d < out.d) out = { site, d }
    }
    return out
  }

  return {
    name: 'guide',
    init() {
      ui = isUiExt(g.ui) ? g.ui : null
      const q = new URLSearchParams(location.search).get('guide')
      guideDebug.enabled = q === '1' || (q !== '0' && !g.flags.harness && !g.flags.noUi)
      const lb = (window as unknown as { __lb?: Record<string, unknown> }).__lb
      if (lb) lb.guide = guideDebug
      const ev = g.events
      ev.on('game:start', () => {
        started = true
        progress()
      })
      ev.on('pigment:found', progress)
      ev.on('landmark:discover', progress)
      ev.on('interact:act', progress)
    },
    update(dt) {
      if (!guideDebug.enabled || !started || !ui || g.paused) return
      const s = g.player.state
      const playing = s.control && !ui.cinematic && !ui.overlayOpen && !ui.title.visible
      if (!playing) {
        calm = 0
        return
      }
      calm += dt
      idle += dt
      guideDebug.idle = idle

      const n = nearest(false)
      if (!n) return
      // 往最近的那一处走近了一截：算有进展（换了一处最近的，从头量）
      if (n.site.id !== bestId) {
        bestId = n.site.id
        best = n.d
      } else if (n.d < best - CLOSER) progress()
      else best = Math.min(best, n.d)

      if (idle < wait || calm < SETTLE || n.d < ALMOST) return
      const m = nearest(true)
      if (!m) return
      const text = LINES[m.site.id](dirWord(s.position.x, s.position.z, m.site.pos.x, m.site.pos.z))
      ui.whisper(text, SAY_SECONDS)
      told.add(m.site.id)
      guideDebug.said.push({ t: g.time, id: m.site.id, text, cinematic: ui.cinematic })
      wait = AGAIN_AFTER
      progress()
    },
  }
}
