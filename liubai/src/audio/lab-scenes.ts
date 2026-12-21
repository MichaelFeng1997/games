// 实验台用的“假场景”：一段段写好的行程（时间、位置、天气、事件），喂给离线渲染的引擎。
// 只给 lab.ts / tools/audio-render.mjs 用，游戏本身不引用。
// 每段都尽量照着真游戏会发生的样子写（步频、气力消耗、下落速度都按游戏里的数），
// 这样量出来的电平才有意义。

import type * as THREE from 'three'
import type { PigmentId, SurfaceKind } from '../core/types'
import { PIGMENT_ORDER } from '../core/types'
import type { Engine } from './engine'
import type { BusName } from './mixer'
import type { CueKind, Mode } from './music'
import type { Scene } from './scene'

export interface Script {
  dur: number
  seed?: number
  /** 只听一条母线 */
  solo?: BusName
  init(s: Scene, e: Engine): void
  frame(t: number, dt: number, s: Scene, e: Engine): void
}

type Cue = [at: number, fn: (s: Scene, e: Engine) => void]

function script(
  dur: number,
  init: (s: Scene, e: Engine) => void,
  cues: Cue[],
  cont?: (t: number, dt: number, s: Scene, e: Engine) => void,
  extra: Partial<Script> = {},
): Script {
  const sorted = cues.slice().sort((a, b) => a[0] - b[0])
  let k = 0
  return {
    dur,
    init,
    frame(t, dt, s, e) {
      while (k < sorted.length && sorted[k][0] <= t) sorted[k++][1](s, e)
      cont?.(t, dt, s, e)
    },
    ...extra,
  }
}

const P = (s: Scene) => ({ x: s.px, y: s.py, z: s.pz }) as unknown as THREE.Vector3
const sat = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const ss = (a: number, b: number, x: number) => {
  const t = sat((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
/** t 在 [t0,t1] 内从 a 线性走到 b，之外钳住 */
const ramp = (t: number, t0: number, t1: number, a: number, b: number) => a + (b - a) * sat((t - t0) / (t1 - t0))

/** 与 env/index.ts 同一个公式：一天的时刻 → 夜的程度 */
function nightOf(timeOfDay: number): number {
  const a = (timeOfDay - 0.25) * Math.PI * 2
  const x = Math.cos(a)
  const y = Math.sin(a) * 0.86
  const z = Math.sin(a) * 0.38 + 0.18
  return ss(0.06, -0.16, y / Math.hypot(x, y, z))
}

function mask(...ids: PigmentId[]): number {
  let m = 0
  for (const id of ids) m |= 1 << PIGMENT_ORDER.indexOf(id)
  return m
}

/** 按步频发脚步事件 */
class Stepper {
  private acc = 0.5
  tick(dt: number, rate: number, s: Scene, e: Engine, surface: SurfaceKind, sprint = false): void {
    this.acc += dt * rate
    while (this.acc >= 1) {
      this.acc -= 1
      e.emit('player:step', { pos: P(s), surface, sprint })
    }
  }
}

/** 白天、微风、草地上站着：各段场景的共同起点 */
function base(s: Scene): void {
  s.timeOfDay = 0.4
  s.night = 0
  s.wind = 1.2
  s.altitude = 6
  s.surface = 'grass'
  s.move = 'ground'
  s.grounded = true
  s.speed = 0
}

// ───────────────────────────── 场景 ─────────────────────────────

/** 湖边破晓：夜色将尽，晨钟，鸟一只一只醒来，琴起；然后沿着湖岸走一段。 */
function dawnLake(): Script {
  const step = new Stepper()
  return script(
    85,
    (s) => {
      base(s)
      s.timeOfDay = 0.2085
      s.shore = 0.85
      s.shoreX = 0
      s.shoreZ = -1
      s.altitude = 0.6
      s.wind = 1.0
      s.surface = 'sand'
      s.pigments = mask('green', 'ochre')
    },
    [[2, (_s, e) => e.emit('env:phase', { phase: 'dawn' })]],
    (t, dt, s, e) => {
      // 真实的流速：一昼夜二十分钟
      s.timeOfDay += dt / 1200
      s.night = nightOf(s.timeOfDay)
      const walking = t > 42 && t < 68
      s.speed = walking ? 5.2 : 0
      s.surface = t < 55 ? 'sand' : 'grass'
      s.shore = ramp(t, 55, 68, 0.85, 0.35)
      if (walking) {
        s.px += 5.2 * dt
        step.tick(dt, 3.3, s, e, s.surface)
      }
    },
  )
}

/** 风里攀岩：走到崖下，爬一段，歇，再爬——气力见底，脱手，摔下来；最后走上山脊。 */
function climbWind(): Script {
  const step = new Stepper()
  let stamina = 1
  return script(
    78,
    (s) => {
      base(s)
      s.altitude = 62
      s.open = 0.25
      s.surface = 'rock'
      s.pigments = mask('green')
    },
    [
      [4, (s, e) => {
        e.emit('player:state', { from: 'ground', to: 'climb' })
        e.emit('climb:grab', { pos: P(s) })
        s.move = 'climb'
        s.grounded = false
      }],
      [13.2, (s, e) => {
        e.emit('player:state', { from: 'climb', to: 'mantle' })
        s.move = 'mantle'
      }],
      [14, (s, e) => {
        e.emit('player:state', { from: 'mantle', to: 'ground' })
        s.move = 'ground'
        s.grounded = true
      }],
      [24, (s, e) => {
        e.emit('player:state', { from: 'ground', to: 'climb' })
        e.emit('climb:grab', { pos: P(s) })
        s.move = 'climb'
        s.grounded = false
      }],
      [28, (s, e) => e.emit('climb:leap', { pos: P(s) })],
      [30.5, (s, e) => e.emit('climb:leap', { pos: P(s) })],
      [34, (s, e) => {
        // 力竭：脱手
        s.exhausted = true
        e.emit('player:exhausted', {})
        e.emit('player:state', { from: 'climb', to: 'air' })
        s.move = 'air'
      }],
      [35.9, (s, e) => {
        // 摔了十八米
        e.emit('player:land', { pos: P(s), speed: 18.5, surface: 'rock' })
        e.emit('player:state', { from: 'air', to: 'ground' })
        s.move = 'ground'
        s.grounded = true
        s.vy = 0
      }],
      [38.5, (s) => (s.exhausted = false)],
    ],
    (t, dt, s, e) => {
      // 微风天：阵风起伏
      s.wind = 2.2 + 0.6 * Math.sin(t * 0.37)
      if (s.move === 'climb') {
        s.speed = 0
        s.py += 2.3 * dt
        s.altitude += 2.3 * dt
        s.clearance += 2.3 * dt
        stamina = Math.max(0, stamina - (9 / 100) * dt)
        step.tick(dt, 2.6, s, e, 'rock')
      } else if (s.move === 'air') {
        s.vy = Math.max(-19, s.vy - 20 * dt)
        s.altitude += s.vy * dt
      } else {
        s.clearance = 0
        // 落地 0.8 秒之后气力才开始回
        const resting = (t > 14.8 && t < 24) || t > 36.7
        if (resting) stamina = Math.min(1, stamina + 0.3 * dt)
        const walking = t < 3.6 || (t > 20 && t < 23.6) || (t > 42 && t < 66)
        s.speed = walking ? 5.2 : 0
        if (walking) step.tick(dt, 3.3, s, e, 'rock')
        // 最后一段：沿山脊往上走，四面渐渐空了
        if (t > 42) {
          s.altitude = ramp(t, 42, 66, 80, 150)
          s.open = ramp(t, 42, 62, 0.4, 1)
        }
      }
      s.stamina = stamina
    },
  )
}

/** 御风：峰顶助跑、起跳、开伞，长长地滑下去；转两个弯，穿过一道上升气流，收伞落地。 */
function glide(): Script {
  const step = new Stepper()
  return script(
    62,
    (s) => {
      base(s)
      s.altitude = 190
      s.open = 1
      s.wind = 2.0
      s.surface = 'rock'
      s.pigments = mask('green', 'ochre', 'blue')
    },
    [
      [5, (s, e) => {
        e.emit('player:jump', { pos: P(s) })
        e.emit('player:state', { from: 'ground', to: 'air' })
        s.move = 'air'
        s.grounded = false
        s.vy = 5.2
      }],
      [5.9, (s, e) => {
        s.clearance = 60
        e.emit('glide:open', {})
        e.emit('player:state', { from: 'air', to: 'glide' })
        s.move = 'glide'
      }],
      [48, (s, e) => {
        e.emit('glide:close', {})
        e.emit('player:state', { from: 'glide', to: 'air' })
        s.move = 'air'
      }],
      [49.1, (s, e) => {
        e.emit('player:land', { pos: P(s), speed: 9, surface: 'grass' })
        e.emit('player:state', { from: 'air', to: 'ground' })
        s.move = 'ground'
        s.grounded = true
        s.vy = 0
        s.clearance = 0
        s.surface = 'grass'
      }],
    ],
    (t, dt, s, e) => {
      if (s.move === 'ground') {
        const run = t > 2.5 && t < 5
        const walk = t > 51 && t < 58
        s.sprinting = run
        s.speed = run ? 8.4 : walk ? 5.2 : 0
        if (run) step.tick(dt, 3.9, s, e, 'rock', true)
        if (walk) step.tick(dt, 3.3, s, e, 'grass')
        if (t > 49) s.open = 0.2
      } else if (s.move === 'air') {
        s.vy -= 20 * dt
        s.speed = 6
        s.altitude += s.vy * dt
      } else {
        s.glide = Math.min(1, s.glide + dt * 4)
        s.speed = 10
        // 上升气流：38–43 秒
        const up = ss(37, 38.5, t) * (1 - ss(42, 43.5, t))
        s.updraft = 9 * up
        s.vy = -1.6 + 6 * up
        s.altitude += s.vy * dt
        s.clearance = Math.max(4, s.clearance + s.vy * dt - 0.9 * dt)
        // 两个弯
        s.turnRate = 1.9 * (ss(16, 16.6, t) * (1 - ss(19, 19.6, t))) - 2.2 * (ss(29, 29.5, t) * (1 - ss(31.5, 32, t)))
        s.open = ramp(t, 6, 20, 1, 0.3)
      }
      if (s.move !== 'glide') {
        s.glide = Math.max(0, s.glide - dt * 5)
        s.turnRate = 0
        s.updraft = 0
      }
    },
  )
}

/** 夜雨：湖边的夏夜，虫声蛙声；雨来了，虫收声，蛙更起劲；冒雨走一段，然后站住听。 */
function rainNight(): Script {
  const step = new Stepper()
  return script(
    85,
    (s) => {
      base(s)
      s.timeOfDay = 0.955
      s.night = 1
      s.shore = 0.6
      s.shoreX = -1
      s.shoreZ = 0
      s.altitude = 2
      s.wind = 1.2
      s.pigments = mask('green', 'ochre', 'blue', 'red')
    },
    [],
    (t, dt, s, e) => {
      s.timeOfDay = (s.timeOfDay + dt / 1200) % 1
      // 雨在第 15 秒开始下，按 env 的速度（时间常数 2 秒）涨上来
      s.rain = t < 15 ? 0 : 1 - Math.exp(-(t - 15) / 2)
      s.wetness = sat((t - 16) / 12)
      s.wind = t < 15 ? 1.2 : 2.0
      const walking = t > 34 && t < 52
      s.speed = walking ? 5.2 : 0
      if (walking) step.tick(dt, 3.3, s, e, t < 44 ? 'grass' : 'earth')
    },
  )
}

/** 正午，草地上站着不动：最安静的时刻。站够了，琴自己来一句。 */
function noonStill(): Script {
  return script(
    95,
    (s) => {
      base(s)
      s.timeOfDay = 0.47
      s.wind = 1.0
      s.forest = 0.25
    },
    [],
    (_t, dt, s) => {
      s.timeOfDay += dt / 1200
    },
  )
}

/** 松林里走：松涛、土路上的脚步、远处的瀑布渐渐近了，最后站在瀑底。 */
function pineFalls(): Script {
  const step = new Stepper()
  return script(
    70,
    (s) => {
      base(s)
      s.timeOfDay = 0.6
      s.forest = 0.9
      s.wind = 2.4
      s.altitude = 30
      s.surface = 'earth'
      s.fallDist = 240
      s.poolDist = 250
      s.fallX = 0
      s.fallZ = -240
      s.pigments = mask('green', 'ochre')
    },
    [],
    (t, dt, s, e) => {
      const walking = t > 3 && t < 50
      s.speed = walking ? 5.2 : 0
      if (walking) {
        step.tick(dt, 3.3, s, e, t < 30 ? 'earth' : t < 44 ? 'rock' : 'water')
        s.fallDist = Math.max(8, s.fallDist - 5.2 * dt)
        s.poolDist = Math.max(5, s.poolDist - 5.2 * dt)
        s.fallZ = -s.fallDist
      }
      s.waterDepth = t > 44 && t < 50 ? 0.2 : 0
      s.forest = ramp(t, 22, 34, 0.9, 0)
      s.stream = ramp(t, 30, 44, 0, 0.9)
      s.wind = 2.4 + 0.5 * Math.sin(t * 0.37)
    },
  )
}

/** 入水、游泳、上岸 */
function swim(): Script {
  const step = new Stepper()
  return script(
    40,
    (s) => {
      base(s)
      s.shore = 0.9
      s.shoreX = 0
      s.shoreZ = -1
      s.altitude = 0.5
      s.surface = 'sand'
      s.pigments = mask('green')
    },
    [
      [5.5, (s, e) => {
        // 从矮岸上跳进水里
        e.emit('player:jump', { pos: P(s) })
        s.move = 'air'
        s.grounded = false
      }],
      [6.3, (s, e) => {
        e.emit('water:enter', { pos: P(s), speed: 7.5 })
        e.emit('player:state', { from: 'air', to: 'swim' })
        s.move = 'swim'
        s.waterDepth = 1.1
      }],
      [24, (s, e) => {
        e.emit('water:exit', { pos: P(s) })
        e.emit('player:state', { from: 'swim', to: 'ground' })
        s.move = 'ground'
        s.grounded = true
        s.waterDepth = 0
      }],
    ],
    (t, dt, s, e) => {
      if (s.move === 'swim') {
        s.speed = 3
        s.stamina = Math.max(0.05, s.stamina - 0.06 * dt)
        step.tick(dt, 1.5, s, e, 'water')
      } else if (s.move === 'ground') {
        const walking = (t > 1.5 && t < 5.4) || (t > 24 && t < 32)
        s.speed = walking ? 5.2 : 0
        // 上岸头几步还在浅水里
        const wading = t > 24 && t < 26.5
        s.waterDepth = wading ? 0.25 : 0
        if (walking) step.tick(dt, 3.3, s, e, wading ? 'water' : 'sand')
        if (t > 24.8) s.stamina = Math.min(1, s.stamina + 0.3 * dt)
      }
    },
  )
}

/** 各种颜料的矿点所在：晕色时垫在下面的环境 */
const WASH_PLACE: Record<PigmentId, (s: Scene) => void> = {
  green: (s) => {
    s.shore = 0.55
    s.altitude = 2
    s.forest = 0.4
  },
  ochre: (s) => {
    s.altitude = 25
    s.surface = 'earth'
  },
  blue: (s) => {
    s.altitude = 70
    s.open = 0.5
    s.surface = 'rock'
    s.wind = 1.8
  },
  red: (s) => {
    s.altitude = 95
    s.open = 0.6
    s.surface = 'rock'
    s.wind = 1.8
  },
  gold: (s) => {
    s.altitude = 195
    s.open = 1
    s.surface = 'rock'
    s.wind = 2.2
  },
}

/** 晕色：走到矿点（提示音），研色，颜色铺开，铺满；随后半分钟，音乐用这个新上色的音来一句（余韵）。 */
function wash(id: PigmentId, withAfterglow = false): Script {
  const order = PIGMENT_ORDER.indexOf(id)
  const step = new Stepper()
  return script(
    withAfterglow ? 82 : 31,
    (s) => {
      base(s)
      WASH_PLACE[id](s)
      // 按卷首的惯常次序：轮到这一种时，排在它前面的都已经有了
      s.pigments = mask(...PIGMENT_ORDER.slice(0, order))
    },
    [
      [2.2, (_s, e) => e.emit('pigment:near', { id })],
      [4, (s, e) => {
        s.pigments |= 1 << order
        e.emit('pigment:near', { id: null })
        e.emit('pigment:found', { id, pos: P(s) })
      }],
      [20, (_s, e) => e.emit('pigment:bloomed', { id })],
    ],
    (t, dt, s, e) => {
      const walking = t < 2
      s.speed = walking ? 5.2 : 0
      if (walking) step.tick(dt, 3.3, s, e, s.surface)
    },
  )
}

/** 一个音乐场合，单独听（只留音乐母线） */
function cue(kind: CueKind, pigments: number, opts: { mode?: Mode; night?: boolean; seed?: number; dur?: number } = {}): Script {
  return script(
    opts.dur ?? 44,
    (s) => {
      base(s)
      s.pigments = pigments
      if (opts.night) {
        s.night = 1
        s.timeOfDay = 0.98
      }
    },
    [[0.3, (_s, e) => e.cue(kind, opts.mode)]],
    undefined,
    { solo: 'mus', seed: opts.seed ?? 1 },
  )
}

/**
 * 最坏的情况：泥金的晕色正到顶，同时下着大雨、站在瀑底、从高处摔下来、开伞、钟也响了。
 * 真游戏里不会这样叠，这里只为确认：叠满了也不削波，限幅器压得住。
 */
function stress(): Script {
  return script(
    26,
    (s) => {
      base(s)
      s.rain = 1
      s.wetness = 1
      s.fallDist = 8
      s.poolDist = 5
      s.shore = 1
      s.wind = 3.2
      s.altitude = 150
      s.open = 1
      s.pigments = mask('green', 'ochre', 'blue', 'red', 'gold')
    },
    [
      [0.5, (s, e) => e.emit('pigment:found', { id: 'gold', pos: P(s) })],
      [14, (_s, e) => e.emit('env:phase', { phase: 'dawn' })],
      [16.3, (_s, e) => e.emit('glide:open', {})],
      [16.5, (s, e) => e.emit('player:land', { pos: P(s), speed: 20, surface: 'rock' })],
      [16.5, (s, e) => e.emit('water:enter', { pos: P(s), speed: 14 })],
      [16.6, (_s, e) => e.play('seal')],
      [16.6, (_s, e) => e.play('chime')],
      [16.7, (_s, e) => e.cue('ending')],
    ],
    (t, dt, s, e) => {
      // 一秒二十次脚步、十次落地：远超真实游戏
      if (t > 10 && t < 20) {
        if (Math.floor(t * 20) !== Math.floor((t - dt) * 20)) e.emit('player:step', { pos: P(s), surface: 'rock', sprint: true })
        if (Math.floor(t * 10) !== Math.floor((t - dt) * 10)) e.emit('player:land', { pos: P(s), speed: 12, surface: 'wood' })
      }
    },
  )
}

/** 世界的边缘与暂停：走着，世界渐渐淡出到几乎无声，再回来；然后暂停、恢复。 */
function edgePause(): Script {
  const step = new Stepper()
  return script(
    32,
    (s) => {
      base(s)
      s.shore = 0.7
      s.wind = 2
      s.rain = 0.6
      s.timeOfDay = 0.3
    },
    [
      [24, (_s, e) => e.mx.setPaused(true)],
      [28, (_s, e) => e.mx.setPaused(false)],
    ],
    (t, dt, s, e) => {
      s.speed = 5.2
      step.tick(dt, 3.3, s, e, 'grass')
      s.edge = ramp(t, 8, 13, 0, 1) * (1 - ramp(t, 19, 21, 0, 1))
    },
  )
}

/**
 * 一整个昼夜（二十分钟），照着一个普通玩家的样子过：走走停停，爬一次山，飞一次，到一处亭子，
 * 得一种颜色。不为听，为数——这一天里音乐响了几次、各在什么时候、一共占了多少时间。
 */
function day(): Script {
  const step = new Stepper()
  let phase = 'day'
  return script(
    1200,
    (s) => {
      base(s)
      s.timeOfDay = 0.3
      s.pigments = mask('green')
    },
    [
      [1, (_s, e) => e.emit('game:start', {})],
      [200, (_s, e) => e.emit('landmark:discover', { id: 'lake-pavilion', name: '湖心亭', kind: 'pavilion' })],
      [420, (s, e) => {
        s.clearance = 70
        e.emit('glide:open', {})
        s.move = 'glide'
        s.grounded = false
      }],
      [455, (s, e) => {
        e.emit('glide:close', {})
        s.move = 'ground'
        s.grounded = true
        s.clearance = 0
      }],
      [600, (s, e) => {
        s.pigments |= mask('ochre')
        e.emit('pigment:found', { id: 'ochre', pos: P(s) })
      }],
      [616, (_s, e) => e.emit('pigment:bloomed', { id: 'ochre' })],
      [800, (_s, e) => e.emit('landmark:discover', { id: 'main-peak', name: '主峰', kind: 'peak' })],
    ],
    (t, dt, s, e) => {
      s.timeOfDay = (s.timeOfDay + dt / 1200) % 1
      s.night = nightOf(s.timeOfDay)
      const d = s.timeOfDay
      const ph = d < 0.21 || d >= 0.8 ? 'night' : d < 0.3 ? 'dawn' : d < 0.7 ? 'day' : 'dusk'
      if (ph !== phase) {
        phase = ph
        e.emit('env:phase', { phase: ph })
      }
      if (s.move === 'glide') {
        s.speed = 10
        s.glide = 1
        return
      }
      s.glide = 0
      // 每一分半钟里：走七十秒，站二十秒；其中第 300–400 秒在爬山（海拔上去，四面空了）
      const cycle = t % 90
      const walking = cycle < 70 && !(t > 880 && t < 960)
      s.speed = walking ? 5.2 : 0
      if (walking) step.tick(dt, 3.3, s, e, 'grass')
      s.altitude = 6 + ramp(t, 300, 400, 0, 90) - ramp(t, 420, 455, 0, 90) + ramp(t, 700, 800, 0, 180) - ramp(t, 1000, 1100, 0, 180)
      s.open = ramp(t, 360, 400, 0, 1) - ramp(t, 420, 440, 0, 1) + ramp(t, 760, 800, 0, 1) - ramp(t, 1000, 1030, 0, 1)
    },
  )
}

/**
 * 沿溪：从离溪二三十米的土路走到溪边，过一座木桥，再走到叠水跟前站一会儿。
 * 量溪水（远处的匀、近处的潺潺）、叠水、木板上的脚步。与录音一起写的
 */
function streamWalk(): Script {
  const step = new Stepper()
  return script(
    50,
    (s) => {
      base(s)
      s.timeOfDay = 0.45
      s.wind = 1.0
      s.altitude = 12
      s.surface = 'earth'
      s.streamX = 1
      s.streamZ = 0
      s.cascadeDist = 90
      s.cascadeX = 0
      s.cascadeZ = -90
      s.pigments = mask('green')
    },
    [],
    (t, dt, s, e) => {
      const walking = t > 2 && t < 38
      s.speed = walking ? 4.6 : 0
      s.surface = t < 18 ? 'earth' : t < 26 ? 'wood' : 'rock'
      if (walking) step.tick(dt, 3.0, s, e, s.surface)
      // 18 秒前慢慢靠近溪边；木桥上溪水就在脚下；过了桥沿溪往上走到叠水
      s.stream = t < 18 ? ramp(t, 2, 18, 0.15, 0.85) : t < 26 ? 1 : 0.7
      s.streamX = t < 26 ? 1 : -1
      if (walking && t > 26) s.cascadeDist = Math.max(5, s.cascadeDist - 4.6 * dt * 1.6)
      s.cascadeZ = -s.cascadeDist
      s.forest = ramp(t, 26, 38, 0, 0.4)
    },
  )
}

/** 六种地面上各走六秒，每段末尾跳一下落地：量脚步与落地。正午、微风，没有音乐的场合 */
function surfaces(): Script {
  const step = new Stepper()
  const order: SurfaceKind[] = ['grass', 'earth', 'sand', 'wood', 'rock', 'water']
  return script(
    order.length * 8 + 2,
    (s) => {
      base(s)
      s.timeOfDay = 0.5
      s.wind = 0.6
      s.pigments = mask('green')
    },
    order.flatMap((surf, i): Cue[] => [
      [i * 8 + 7.0, (s, e) => {
        e.emit('player:state', { from: 'ground', to: 'air' })
        e.emit('player:jump', { pos: P(s) })
        s.move = 'air'
        s.grounded = false
      }],
      [i * 8 + 7.7, (s, e) => {
        e.emit('player:land', { pos: P(s), speed: 9, surface: surf })
        e.emit('player:state', { from: 'air', to: 'ground' })
        s.move = 'ground'
        s.grounded = true
      }],
    ]),
    (t, dt, s, e) => {
      const i = Math.min(order.length - 1, Math.floor(t / 8))
      const k = t - i * 8
      s.surface = order[i]
      s.waterDepth = order[i] === 'water' ? 0.25 : 0
      const walking = k > 0.5 && k < 6.5
      s.speed = walking ? 5.2 : 0
      if (walking) step.tick(dt, 3.3, s, e, order[i], k > 4.5)
    },
  )
}

// ───────────────────────────── 打斗（tools/scenarios/audio-combat.mjs 用） ─────────────────────────────

/** 离主角 (dx, dz) 米处 */
const At = (s: Scene, dx: number, dz: number) => ({ x: s.px + dx, y: s.py, z: s.pz + dz }) as unknown as THREE.Vector3

/** 打斗的事件一个一个来（每个隔 1.2 秒），听每一个都有声 */
export const COMBAT_EVENT_TIMES: [name: string, t: number][] = []
function combatEvents(): Script {
  const list: [string, (s: Scene, e: Engine) => void][] = [
    ['brush:take', (_s, e) => e.emit('brush:take', {})],
    ['brush:wet', (_s, e) => e.emit('brush:wet', {})],
    ['combat:engage', (_s, e) => e.emit('combat:engage', { encounter: 'lab' })],
    ['combat:swing', (s, e) => e.emit('combat:swing', { who: 'player', move: 'pie', pos: P(s), yaw: 0 })],
    ['combat:swing(fan)', (s, e) => e.emit('combat:swing', { who: 'player', move: 'fan', pos: P(s), yaw: 0 })],
    ['combat:hit', (s, e) => e.emit('combat:hit', { attacker: 'player', target: 'modi-1', move: 'pie', amount: 12, pos: At(s, 0, -2), heavy: false, tucked: false, outcome: 'hit' })],
    ['combat:guard', (s, e) => e.emit('combat:guard', { pos: P(s), broken: false })],
    ['combat:parry', (s, e) => e.emit('combat:parry', { target: 'modi-1', pos: At(s, 0, -1.5), elite: false })],
    ['combat:dodge', (s, e) => e.emit('combat:dodge', { pos: P(s), perfect: true })],
    ['combat:plunge', (s, e) => e.emit('combat:plunge', { pos: P(s), height: 6 })],
    ['combat:telegraph', (s, e) => e.emit('combat:telegraph', { owner: 'mozhu', kind: 'seal', ms: 900, pos: At(s, 0, -6) })],
    ['combat:disengage', (_s, e) => e.emit('combat:disengage', { encounter: 'lab', reason: 'cleared' })],
    ['pace:baimiao', (_s, e) => e.emit('pace:baimiao', { on: true })],
    ['enemy:spawn', (_s, e) => e.emit('enemy:spawn', { id: 'mozhu', kind: 'mozhu' })],
    ['enemy:break', (s, e) => e.emit('enemy:break', { id: 'modi-1', kind: 'modi', pos: At(s, 0, -2) })],
    ['enemy:resolve', (s, e) => e.emit('enemy:resolve', { id: 'modi-1', kind: 'modi', cls: 'cheng', how: 'dianhua', pos: At(s, 0, -2) })],
    ['player:hurt', (s, e) => e.emit('player:hurt', { amount: 10, from: 'modi-2', pos: P(s) })],
    ['player:revive', (s, e) => e.emit('player:revive', { pos: P(s), rest: 'r1' })],
    ['boss:start', (_s, e) => e.emit('boss:start', { id: 'mozhu' })],
    ['boss:phase', (_s, e) => e.emit('boss:phase', { id: 'mozhu', phase: 2 })],
    ['rest:use', (_s, e) => e.emit('rest:use', { id: 'r1' })],
    ['draft:fix', (_s, e) => e.emit('draft:fix', { id: 'd1', variant: 'a', how: 'climb' })],
    ['player:fall', (s, e) => e.emit('player:fall', { pos: P(s), encounter: 'lab', boss: null })],
    // 赢了：一刀切断，静 3 秒，然后一支箫（这个事件的“声音”在 3 秒以后）
    ['boss:end', (_s, e) => e.emit('boss:end', { id: 'mozhu', how: 'win' })],
  ]
  COMBAT_EVENT_TIMES.length = 0
  const cues: Cue[] = list.map(([name, fn], i) => {
    const t = 1 + i * 1.2
    COMBAT_EVENT_TIMES.push([name, t])
    return [t, fn]
  })
  return script(1 + list.length * 1.2 + 7, (s) => base(s), cues)
}

/** 十只疵一起打：每只一两秒出一招、打中一下，主角来回挡、让、打；同时脚步不断 */
function combatMelee(): Script {
  let k = 0
  return script(
    14,
    (s) => base(s),
    [[0.5, (_s, e) => e.emit('combat:engage', { encounter: 'melee' })]],
    (t, dt, s, e) => {
      if (t < 1 || t > 12) return
      const tick = (hz: number, ph = 0) => Math.floor(t * hz + ph) !== Math.floor((t - dt) * hz + ph)
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2
        const pos = At(s, Math.cos(a) * 3, Math.sin(a) * 3)
        if (tick(0.7, i * 0.37)) e.emit('combat:swing', { who: `modi-${i}`, move: 'swipe', pos, yaw: a })
        if (tick(0.7, i * 0.37 + 0.45)) {
          const out = ['hit', 'guarded', 'parried', 'hit', 'slid'][(k++ + i) % 5] as 'hit'
          e.emit('combat:hit', { attacker: `modi-${i}`, target: 'player', move: 'swipe', amount: 8, pos: P(s), heavy: false, tucked: false, outcome: out })
          if (out === ('guarded' as string)) e.emit('combat:guard', { pos: P(s), broken: false })
          if (out === ('parried' as string)) e.emit('combat:parry', { target: `modi-${i}`, pos, elite: false })
        }
      }
      if (tick(3)) e.emit('combat:swing', { who: 'player', move: ['dian', 'pie', 'na'][k % 3], pos: P(s), yaw: 0 })
      if (tick(3, 0.3)) e.emit('combat:hit', { attacker: 'player', target: `modi-${k % 10}`, move: 'dian', amount: 12, pos: At(s, 0, -2), heavy: k % 4 === 0, tucked: false, outcome: 'hit' })
      if (tick(4)) e.emit('player:step', { pos: P(s), surface: 'earth', sprint: false })
      if (tick(0.5, 0.2)) e.emit('combat:dodge', { pos: P(s), perfect: false })
    },
  )
}

/** 板式的次序：开打（板）→ 出招（快板）→ 第三阶段（摇板）→ 赢了（静 3 秒，一支箫） */
function combatMusic(): Script {
  return script(
    27,
    (s) => base(s),
    [
      [1, (_s, e) => e.emit('combat:engage', { encounter: 'mozhu' })],
      [2.5, (s, e) => e.emit('combat:swing', { who: 'player', move: 'dian', pos: P(s), yaw: 0 })],
      [7, (_s, e) => e.emit('boss:phase', { id: 'mozhu', phase: 3 })],
      [15, (_s, e) => e.emit('boss:end', { id: 'mozhu', how: 'win' })],
    ],
    undefined,
    { solo: 'mus' },
  )
}

export const SCENES: Record<string, () => Script> = {
  'combat-events': combatEvents,
  'combat-melee': combatMelee,
  'combat-music': combatMusic,
  'dawn-lake': dawnLake,
  'climb-wind': climbWind,
  glide,
  'rain-night': rainNight,
  'noon-still': noonStill,
  'pine-falls': pineFalls,
  swim,
  'stream-walk': streamWalk,
  surfaces,
  'wash-green': () => wash('green'),
  'wash-ochre': () => wash('ochre'),
  'wash-blue': () => wash('blue'),
  'wash-red': () => wash('red'),
  'wash-gold': () => wash('gold'),
  'wash-afterglow': () => wash('blue', true),
  stress,
  'edge-pause': edgePause,
  day,
  // 音乐：各场合 × 得色的多少（0 = 全是泛音的“白描”，5 = 五色俱全）
  'music-start-0': () => cue('start', 0),
  'music-dawn-0': () => cue('dawn', 0),
  'music-dawn-2': () => cue('dawn', mask('green', 'ochre')),
  'music-ridge-1': () => cue('ridge', mask('green')),
  'music-ridge-4': () => cue('ridge', mask('green', 'ochre', 'blue', 'red')),
  'music-soar-0': () => cue('soar', 0),
  'music-soar-3': () => cue('soar', mask('green', 'ochre', 'blue')),
  'music-arrive-2': () => cue('arrive', mask('green', 'ochre')),
  'music-afterglow-green': () => cue('afterglow', mask('green'), { mode: 2 }),
  'music-afterglow-red': () => cue('afterglow', mask('green', 'ochre', 'blue', 'red'), { mode: 3 }),
  'music-night-3': () => cue('night', mask('green', 'ochre', 'blue'), { night: true }),
  'music-rest-0': () => cue('rest', 0, { dur: 50 }),
  'music-rest-5': () => cue('rest', 31, { dur: 50 }),
  'music-ending-5': () => cue('ending', 31, { dur: 60 }),
}
