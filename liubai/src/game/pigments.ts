// 颜料系统：记录找到了哪些颜料，并驱动颜色从发现处向整个世界晕开。

import * as THREE from 'three'
import { smoothstep } from '../core/math'
import { PIGMENT_ORDER, PIGMENTS, type Game, type PigmentId, type PigmentsApi, type System } from '../core/types'
import { PIG_FULL_RADIUS, U } from '../render/uniforms'

/** 晕开到整个世界需要的秒数（声音的晕色按这个时长写好了：见 audio/wash.ts） */
export const BLOOM_SECONDS = 16

/**
 * 第 t 秒时颜色洇开的半径（米）。
 * 先是“渗”：研色的那两秒多，颜色只在旅人脚边慢慢洇出八九米，近景里看得清；
 * 然后“奔”：越走越快，五六秒时漫过身边一两百米，十秒左右铺满整个山谷，
 * 最后六秒冲向远山（这时镜头已经交还，人已经能走了）。
 */
export function bloomRadius(t: number): number {
  const seep = 9 * smoothstep(0.3, 2.6, t)
  const k = Math.max(0, (t - 1.6) / (BLOOM_SECONDS - 1.6))
  const race = Math.pow(Math.min(1, k), 2.7) * (PIG_FULL_RADIUS - 11)
  return 2 + seep + race
}

interface Bloom {
  id: PigmentId
  t: number
}

class PigmentsImpl implements PigmentsApi {
  private owned = new Set<PigmentId>()
  private blooms: Bloom[] = []
  private g: Game

  constructor(g: Game) {
    this.g = g
  }

  has(id: PigmentId): boolean {
    return this.owned.has(id)
  }

  get count(): number {
    return this.owned.size
  }

  grant(id: PigmentId, at: THREE.Vector3, immediate = false): void {
    if (this.owned.has(id)) return
    this.owned.add(id)
    const i = PIGMENTS[id].index
    U.uPigCenter.value[i].copy(at)
    if (immediate) {
      U.uPigRadius.value[i] = PIG_FULL_RADIUS
    } else {
      U.uPigRadius.value[i] = 0.01
      this.blooms.push({ id, t: 0 })
      this.g.events.emit('pigment:found', { id, pos: at.clone() })
    }
    const save = this.g.save.data
    if (!save.pigments.includes(id)) {
      save.pigments.push(id)
      this.g.save.commit()
    }
  }

  coverageAt(id: PigmentId, x: number, z: number): number {
    const i = PIGMENTS[id].index
    const r = U.uPigRadius.value[i]
    if (r <= 0) return 0
    const c = U.uPigCenter.value[i]
    const d = Math.hypot(x - c.x, z - c.z)
    const edge = 6 + r * 0.06
    return 1 - smoothstep(r - edge, r, d)
  }

  update(dt: number): void {
    for (let k = this.blooms.length - 1; k >= 0; k--) {
      const b = this.blooms[k]
      b.t += dt / BLOOM_SECONDS
      const i = PIGMENTS[b.id].index
      U.uPigRadius.value[i] = bloomRadius(Math.min(1, b.t) * BLOOM_SECONDS)
      if (b.t >= 1) {
        U.uPigRadius.value[i] = PIG_FULL_RADIUS
        this.blooms.splice(k, 1)
        this.g.events.emit('pigment:bloomed', { id: b.id })
      }
    }
  }

  /** 读档：已有的颜料直接铺满 */
  restore(ids: PigmentId[]): void {
    for (const id of PIGMENT_ORDER) {
      if (!ids.includes(id)) continue
      this.owned.add(id)
      const site = this.g.world.layout.pigments.find((p) => p.id === id)
      const i = PIGMENTS[id].index
      if (site) U.uPigCenter.value[i].copy(site.pos)
      U.uPigRadius.value[i] = PIG_FULL_RADIUS
    }
  }
}

export default function createPigments(g: Game): System {
  const pigments = new PigmentsImpl(g)
  return {
    name: 'pigments',
    init() {
      g.pigments = pigments
      pigments.restore(g.save.data.pigments)
    },
    update(dt) {
      pigments.update(dt)
    },
  }
}
