// “声音眼里的世界”：每帧从游戏里读出来的一份扁平快照。
// 声音引擎只认这份快照，不直接碰 Game——所以同一个引擎可以接真游戏，
// 也可以在离线渲染的测试里由脚本喂一份假的场景。

import * as THREE from 'three'
import { smoothstep } from '../core/math'
import type { Game, MoveState, SurfaceKind, WaterBody } from '../core/types'
import { PIGMENT_ORDER } from '../core/types'

export interface Scene {
  // ── 听者（相机） ──
  lx: number
  ly: number
  lz: number
  /** 相机的“右”方向（水平单位向量），用来算声像 */
  rx: number
  rz: number

  // ── 旅人 ──
  px: number
  py: number
  pz: number
  vx: number
  vy: number
  vz: number
  /** 水平速率 */
  speed: number
  move: MoveState
  grounded: boolean
  sprinting: boolean
  /** 气力比例 0..1 */
  stamina: number
  exhausted: boolean
  /** 伞张开的程度 0..1 */
  glide: number
  waterDepth: number
  /** 转身角速度（弧度/秒） */
  turnRate: number
  surface: SurfaceKind
  control: boolean

  // ── 天时 ──
  timeOfDay: number
  night: number
  rain: number
  wetness: number
  /** 旅人所在处的水平风速（米/秒）与上升气流 */
  wind: number
  updraft: number

  // ── 地理（低频更新） ──
  /** 高出湖面的米数 */
  altitude: number
  /** 离脚下地面的米数 */
  clearance: number
  /** 离湖岸的远近 0..1（1 = 就在水边），以及朝向最近水面的水平方向 */
  shore: number
  shoreX: number
  shoreZ: number
  /** 离瀑布的距离（米；没有瀑布时为 Infinity）、离瀑底水潭的距离、瀑布上最近一点的位置 */
  fallDist: number
  poolDist: number
  fallX: number
  fallY: number
  fallZ: number
  /** 离叠水（潭水翻下石坎的那道小跌水）的距离（米；没有时为 Infinity）与它的位置 */
  cascadeDist: number
  cascadeX: number
  cascadeZ: number
  /** 离溪流的远近 0..1 与方向 */
  stream: number
  streamX: number
  streamZ: number
  /** 身在林中的程度 0..1（松林最足） */
  forest: number
  /** 四周地势落下去的程度 0..1：1 = 站在峰顶或山脊上 */
  open: number
  /** 世界边缘的“淡出”程度 0..1 */
  edge: number
  /** 已得颜料的位掩码（bit i = PIGMENT_ORDER[i]） */
  pigments: number
}

export function createScene(): Scene {
  return {
    lx: 0,
    ly: 2,
    lz: 6,
    rx: 1,
    rz: 0,
    px: 0,
    py: 0,
    pz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 0,
    move: 'ground',
    grounded: true,
    sprinting: false,
    stamina: 1,
    exhausted: false,
    glide: 0,
    waterDepth: 0,
    turnRate: 0,
    surface: 'grass',
    control: true,
    timeOfDay: 0.36,
    night: 0,
    rain: 0,
    wetness: 0,
    wind: 1.2,
    updraft: 0,
    altitude: 5,
    clearance: 0,
    shore: 0,
    shoreX: 0,
    shoreZ: -1,
    fallDist: Infinity,
    poolDist: Infinity,
    fallX: 0,
    fallY: 0,
    fallZ: 0,
    cascadeDist: Infinity,
    cascadeX: 0,
    cascadeZ: 0,
    stream: 0,
    streamX: 1,
    streamZ: 0,
    forest: 0,
    open: 0,
    edge: 0,
    pigments: 0,
  }
}

const RING_R = [3, 7, 13, 22, 34]
const DIRS = 8
const DIR_X: number[] = []
const DIR_Z: number[] = []
for (let i = 0; i < DIRS; i++) {
  DIR_X.push(Math.cos((i / DIRS) * Math.PI * 2))
  DIR_Z.push(Math.sin((i / DIRS) * Math.PI * 2))
}

/** 这片水算“溪流 / 水潭”而不是湖：小，或者名字里写明了 */
function isStream(w: WaterBody): boolean {
  return w.radius < 80 || /stream|river|brook|creek|pool|gorge|rill/i.test(w.id)
}

/** 从游戏里读场景。分两档：旅人与天时每帧读；地理每 0.2 秒读一次（要采样地形）。 */
export class SceneReader {
  private g: Game
  private wind = new THREE.Vector3()
  private pos = new THREE.Vector3()
  private right = new THREE.Vector3()
  private geoTimer = 0
  private lakeLevel = 0
  private fallTop: THREE.Vector3 | null = null
  private fallEnd: THREE.Vector3 | null = null
  private cascade: THREE.Vector3 | null = null
  private bridges: THREE.Vector3[] = []
  private ready = false

  constructor(g: Game) {
    this.g = g
  }

  private setup(): void {
    const layout = this.g.world.layout
    let lake: WaterBody | null = null
    for (const w of layout.waters) if (!lake || w.radius > lake.radius) lake = w
    this.lakeLevel = lake ? lake.level : 0
    for (const l of layout.landmarks) {
      if (l.kind === 'waterfall' && !this.fallTop) {
        this.fallTop = l.pos
        this.fallEnd = l.end ?? l.pos
      } else if (l.kind === 'waterfall' && !this.cascade) {
        // 第二道“瀑布”是叠水：取它的中点
        this.cascade = l.end ? l.pos.clone().add(l.end).multiplyScalar(0.5) : l.pos
      }
      if (l.kind === 'bridge') this.bridges.push(l.end ? l.pos.clone().add(l.end).multiplyScalar(0.5) : l.pos)
    }
    this.ready = true
  }

  /** (x,z) 处是哪片水；没有水返回 null */
  private waterAt(x: number, z: number, h: number): WaterBody | null {
    let best: WaterBody | null = null
    for (const w of this.g.world.layout.waters) {
      const dx = x - w.center.x
      const dz = z - w.center.y
      if (dx * dx + dz * dz > w.radius * w.radius) continue
      if (h < w.level && (!best || w.level > best.level)) best = w
    }
    return best
  }

  read(s: Scene, dt: number): void {
    const g = this.g
    if (!g.world || !g.player || !g.env) return
    if (!this.ready) this.setup()
    const p = g.player.state
    const cam = g.camera

    s.lx = cam.position.x
    s.ly = cam.position.y
    s.lz = cam.position.z
    // 相机的右方向 = 世界矩阵的第一列
    const e = cam.matrixWorld.elements
    const rl = Math.hypot(e[0], e[2]) || 1
    s.rx = e[0] / rl
    s.rz = e[2] / rl

    s.px = p.position.x
    s.py = p.position.y
    s.pz = p.position.z
    s.vx = p.velocity.x
    s.vy = p.velocity.y
    s.vz = p.velocity.z
    s.speed = p.speed
    s.move = p.move
    s.grounded = p.grounded
    s.sprinting = p.sprinting
    s.stamina = p.staminaMax > 0 ? p.stamina / p.staminaMax : 1
    s.exhausted = p.exhausted
    s.glide = p.glide
    s.waterDepth = p.waterDepth
    s.turnRate = p.turnRate
    s.surface = p.surface
    s.control = p.control

    const env = g.env
    s.timeOfDay = env.timeOfDay
    s.night = env.night
    s.rain = env.rain
    s.wetness = env.wetness
    env.windAt(p.position, this.wind)
    s.wind = Math.hypot(this.wind.x, this.wind.z)
    s.updraft = this.wind.y

    let mask = 0
    for (let i = 0; i < PIGMENT_ORDER.length; i++) if (g.pigments?.has(PIGMENT_ORDER[i])) mask |= 1 << i
    s.pigments = mask

    this.geoTimer -= dt
    if (this.geoTimer <= 0) {
      this.geoTimer = 0.2
      this.readGeo(s)
    }
  }

  private readGeo(s: Scene): void {
    const world = this.g.world
    const x = s.px
    const z = s.pz
    const ground = world.heightAt(x, z)
    s.altitude = s.py - this.lakeLevel
    s.clearance = Math.max(0, s.py - ground)

    // ── 水边：在几圈采样点里找最近的“另一种”（岸上找水，水里找岸） ──
    const here = this.waterAt(x, z, ground)
    let lakeD = Infinity
    let lakeX = 0
    let lakeZ = 0
    let streamD = here && isStream(here) ? 0 : Infinity
    let streamX = 0
    let streamZ = 0
    let lower = 0
    for (let ri = 0; ri < RING_R.length; ri++) {
      const r = RING_R[ri]
      for (let d = 0; d < DIRS; d++) {
        const sx = x + DIR_X[d] * r
        const sz = z + DIR_Z[d] * r
        const h = world.heightAt(sx, sz)
        const w = this.waterAt(sx, sz, h)
        if (ri === 3 && h < s.py - 5) lower++
        if (w && !isStream(w)) {
          if (!here && r < lakeD) {
            lakeD = r
            lakeX = DIR_X[d]
            lakeZ = DIR_Z[d]
          }
        } else if (here && !isStream(here) && !w && r < lakeD) {
          // 人在湖里：找最近的岸
          lakeD = r
          lakeX = -DIR_X[d]
          lakeZ = -DIR_Z[d]
        }
        if (w && isStream(w) && r < streamD) {
          streamD = r
          streamX = DIR_X[d]
          streamZ = DIR_Z[d]
        }
      }
    }
    s.shore = lakeD === Infinity ? 0 : 1 - smoothstep(3, 34, lakeD)
    if (lakeD !== Infinity) {
      s.shoreX = lakeX
      s.shoreZ = lakeZ
    }
    s.open = lower / DIRS

    // ── 溪流：小水面、桥下、瀑布顶上 ──
    let stream = streamD === Infinity ? 0 : 1 - smoothstep(2, 30, streamD)
    for (const b of this.bridges) {
      const d = Math.hypot(b.x - x, b.z - z)
      const k = (1 - smoothstep(4, 30, d)) * 0.8
      if (k > stream) {
        stream = k
        streamX = (b.x - x) / (d || 1)
        streamZ = (b.z - z) / (d || 1)
      }
    }
    s.stream = stream
    if (stream > 0) {
      s.streamX = streamX
      s.streamZ = streamZ
    }

    // ── 瀑布：到瀑顶—瀑底这条线段的最近距离 ──
    if (this.fallTop && this.fallEnd) {
      const a = this.fallTop
      const b = this.fallEnd
      const abx = b.x - a.x
      const aby = b.y - a.y
      const abz = b.z - a.z
      const len2 = abx * abx + aby * aby + abz * abz || 1
      let t = ((x - a.x) * abx + (s.py - a.y) * aby + (z - a.z) * abz) / len2
      t = t < 0 ? 0 : t > 1 ? 1 : t
      s.fallX = a.x + abx * t
      s.fallY = a.y + aby * t
      s.fallZ = a.z + abz * t
      s.fallDist = Math.hypot(s.fallX - x, s.fallY - s.py, s.fallZ - z)
      s.poolDist = Math.hypot(b.x - x, b.y - s.py, b.z - z)
    } else {
      s.fallDist = Infinity
      s.poolDist = Infinity
    }

    // ── 叠水 ──
    if (this.cascade) {
      const c = this.cascade
      s.cascadeX = c.x
      s.cascadeZ = c.z
      s.cascadeDist = Math.hypot(c.x - x, c.y - s.py, c.z - z)
    } else s.cascadeDist = Infinity

    // ── 林 ──
    let forest = 0
    for (const f of this.g.world.layout.forests) {
      const d = Math.hypot(x - f.center.x, z - f.center.y)
      const kind = f.kind === 'pine' ? 1 : f.kind === 'bamboo' ? 0.8 : f.kind === 'mixed' ? 0.7 : 0.5
      const k = f.density * kind * (1 - smoothstep(f.radius * 0.7, f.radius * 1.1, d))
      if (k > forest) forest = k
    }
    s.forest = Math.min(1, forest * 1.4)
  }
}
