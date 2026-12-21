// 行迹：走过的路（长卷上那条点点的墨线）、认出的地方、在画里待了多久、存档。
//
// 存档只在站稳的时候写：在地上、不在水里、不在过场里、能控制。每 10 秒一次，另外在要紧的事之后
// （研色、认出地方、结尾）立刻写一次。半空、深水、过场里的位置永远不会写进去。

import * as THREE from 'three'
import type { Game, Landmark } from '../core/types'

/** 路径上每隔几米记一个点 */
const TRAIL_STEP = 4
/** 最多记这么多个点（x,z 各一个数）；超了就把早年的路抽稀一半 */
const TRAIL_CAP = 3000
const AUTOSAVE_EVERY = 10

/** 走近到多远算“认出”了这处地方 */
function reachOf(l: Landmark): number {
  switch (l.kind) {
    case 'pavilion':
    case 'hut':
      return 17
    case 'bridge':
      return 8
    case 'stele':
      return 9
    case 'peak':
      return 24
    case 'waterfall':
      return 26
    case 'pillar':
      return Number(l.data?.radius ?? 6) + 10
    case 'boat':
      return 11
    case 'vista':
      return 11
    default:
      return 12
  }
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _p = new THREE.Vector3()

/** 点到线段的距离 */
function segDist(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  _a.subVectors(b, a)
  const l2 = _a.lengthSq()
  const t = l2 > 0 ? Math.max(0, Math.min(1, _b.subVectors(p, a).dot(_a) / l2)) : 0
  return _p.copy(a).addScaledVector(_a, t).distanceTo(p)
}

export class Journal {
  private g: Game
  private lastX = NaN
  private lastZ = NaN
  private saveT = 0
  private scanT = 0
  private dirty = false
  private found = new Set<string>()

  constructor(g: Game) {
    this.g = g
    const save = g.save.data
    for (const id of save.landmarks) this.found.add(id)
    const tr = save.trail
    if (tr.length >= 2) {
      this.lastX = tr[tr.length - 2]
      this.lastZ = tr[tr.length - 1]
    }
  }

  /** 认出过的地方 */
  has(id: string): boolean {
    return this.found.has(id)
  }

  /** 玩着的时候每帧调用。返回这一帧新认出的地方（可能为空） */
  update(dt: number, live: boolean): Landmark[] {
    const g = this.g
    const s = g.player.state
    const save = g.save.data
    save.playTime = (save.playTime ?? 0) + dt
    this.sampleTrail(s.position)

    const out: Landmark[] = []
    this.scanT -= dt
    if (this.scanT <= 0) {
      this.scanT = 0.2
      for (const l of g.world.layout.landmarks) {
        if (this.found.has(l.id)) continue
        const r = reachOf(l)
        let d: number
        if ((l.kind === 'bridge' || l.kind === 'waterfall') && l.end) d = segDist(s.position, l.pos, l.end)
        else if (l.kind === 'pillar') {
          // 石峰：水平距离够近，而且不在它头顶高处飞过（那样也算认出了：看得清楚）
          d = Math.hypot(s.position.x - l.pos.x, s.position.z - l.pos.z)
        } else d = s.position.distanceTo(l.pos)
        if (d < r) {
          this.found.add(l.id)
          save.landmarks.push(l.id)
          out.push(l)
          this.dirty = true
        }
      }
    }

    this.saveT += dt
    // 交战中不自动存（g.combat.engaged）
    if (live && !g.combat?.engaged && (this.saveT >= AUTOSAVE_EVERY || this.dirty) && this.steady()) this.commit()
    return out
  }

  private sampleTrail(p: THREE.Vector3): void {
    const tr = this.g.save.data.trail
    if (!Number.isFinite(this.lastX) || Math.hypot(p.x - this.lastX, p.z - this.lastZ) >= TRAIL_STEP) {
      tr.push(Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10)
      this.lastX = p.x
      this.lastZ = p.z
      if (tr.length > TRAIL_CAP * 2) {
        // 抽稀前一半：远年的路少记些点，整条路还在
        const half = Math.floor(tr.length / 4) * 2
        const thin: number[] = []
        for (let i = 0; i < half; i += 4) thin.push(tr[i], tr[i + 1])
        tr.splice(0, half, ...thin)
      }
    }
  }

  /** 此刻站得稳，可以存档 */
  steady(): boolean {
    const s = this.g.player.state
    return s.control && s.move === 'ground' && s.grounded && s.waterDepth <= 0.02 && !s.exhausted
  }

  /** 写存档（只写站稳时的位置） */
  commit(force = false): void {
    const g = this.g
    const s = g.player.state
    const save = g.save.data
    if (force || this.steady()) {
      save.pos = [round(s.position.x), round(s.position.y + 0.05), round(s.position.z)]
      save.yaw = round(s.yaw, 1000)
    }
    save.timeOfDay = round(g.env.timeOfDay, 10000)
    g.save.commit()
    this.saveT = 0
    this.dirty = false
  }

  /** 要紧的事之后：标记一下，下一个站稳的时刻立刻存 */
  mark(): void {
    this.dirty = true
  }
}

function round(x: number, k = 100): number {
  return Math.round(x * k) / k
}
