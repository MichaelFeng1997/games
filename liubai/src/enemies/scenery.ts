// 成景：疵被点化以后留在世界里的小景（墨滴→苔点，版→石或松，圭角→鹭，墨猪→墨猪石）。
//
// 基本的五个导出：
//   registerSceneryKind(kind, build)        各种疵的模块载入时登记那种小景怎么画
//   addScenery(g, kind, pos, yaw?, seed?, id?) → id   点化时放；幂等（同 id 已有就什么都不做）
//   hasScenery(id) / listScenery() / removeScenery(g, id)
//
// 另外还管：
//   · 存档挂点：每处小景（种类、位置、朝向、种子）记在 save.data.scenery[id]（SaveData.scenery，在 types.ts）。
//     读档时 restoreScenery(g) 按记下的位置重建——所以苔点回到点化的地方，不是疵的生成处。
//     一个来源：scenery 记“放了什么、放在哪”，save.blight 记“哪些疵不再回来”；
//     遭遇系统的 rebuildScenery 只补 scenery 里没有记录的 blight（老存档），按生成处放。若它先到、位置不同，这里挪回记下的位置。
//     commit 在遭遇系统写 save.blight 时做。
//   · registerSceneryKind 的第三个可选参数 remove(g, entry)：画在合批网格里、不是独立 Object3D 的小景（苔点）怎么拿掉。
//   · 登记得晚的种类（模块后载入）：登记时把已经记了账、还没画出来的同种小景补画上。
//   · addScenery 的第七个可选参数 { animate }：点化那一下一笔笔画出来；读档重建时直接画好。
//   · 'moss'（墨滴 → 苔点、米点）在这里登记，画在 ink.ts 的 MossLayer 里（全部苔点一次绘制）。

import * as THREE from 'three'
import type { Game } from '../core/types'
import { MossLayer } from './ink'
import { Queries } from '../player/controller'

/** 画一处小景。返回的 Object3D 由 scenery 挂进场景、负责拿掉；返回 null 表示这种小景不需要网格 */
export type SceneryBuilder = (g: Game, pos: THREE.Vector3, yaw: number, seed: number) => THREE.Object3D | null

export interface SceneryEntry {
  readonly id: string
  readonly kind: string
  readonly pos: THREE.Vector3
  readonly yaw: number
  readonly seed: number
  readonly obj: THREE.Object3D | null
}

/** 存档里的一处小景：[种类, x, y, z, yaw, seed] */
export type SceneryRecord = [string, number, number, number, number, number]

interface Entry extends SceneryEntry {
  obj: THREE.Object3D | null
  /** 画过了（obj 为 null 的合批小景也算） */
  built: boolean
  /** 合批小景自己的句柄（苔点的槽位） */
  handle: number
}

interface Kind {
  build: SceneryBuilder
  remove?: (g: Game, e: SceneryEntry) => void
}

const kinds = new Map<string, Kind>()
const entries = new Map<string, Entry>()
const order: Entry[] = []
let lastGame: Game | null = null
/** addScenery 期间：这一处要不要一笔笔画出来（builder 读） */
let animating = false
/** builder 期间：合批小景把句柄写这里 */
let handleOut = -1

/** 存档里的小景表（v2 存档的可选字段 SaveData.scenery） */
function saved(g: Game, create: boolean): Record<string, SceneryRecord> | null {
  const d = g.save?.data
  if (!d) return null
  if (!d.scenery || typeof d.scenery !== 'object') {
    if (!create) return null
    d.scenery = {}
  }
  return d.scenery
}

/** 登记一种小景的画法。同名再登记：后登记的覆盖（热改用）。已经记了账还没画的同种小景这时补画 */
export function registerSceneryKind(kind: string, build: SceneryBuilder, remove?: (g: Game, e: SceneryEntry) => void): void {
  kinds.set(kind, { build, remove })
  if (!lastGame) return
  for (const e of order) if (e.kind === kind && !e.built) buildEntry(lastGame, e)
}

function buildEntry(g: Game, e: Entry): void {
  const k = kinds.get(e.kind)
  if (!k) return
  handleOut = -1
  const obj = k.build(g, e.pos.clone(), e.yaw, e.seed)
  e.handle = handleOut
  handleOut = -1
  if (obj) g.scene.add(obj)
  e.obj = obj
  e.built = true
}

/**
 * 放一处小景，返回 id。id 不给时用 `${kind}@${x.toFixed(1)},${z.toFixed(1)}`。
 * 幂等：同 id 已经有了就什么都不做、返回它（读档重建、重复点化都安全）。
 * 这种小景还没登记画法：照样记账（obj 为 null），console.warn 一次；登记时补画。
 * opts.animate：点化那一下，一笔笔画出来（苔点）；默认直接画好。
 */
export function addScenery(
  g: Game,
  kind: string,
  pos: THREE.Vector3,
  yaw = 0,
  seed = 0,
  id?: string,
  opts?: { animate?: boolean },
): string {
  lastGame = g
  const key = id ?? `${kind}@${pos.x.toFixed(1)},${pos.z.toFixed(1)}`
  if (entries.has(key)) return key
  const e: Entry = { id: key, kind, pos: pos.clone(), yaw, seed, obj: null, built: false, handle: -1 }
  entries.set(key, e)
  order.push(e)
  if (!kinds.has(kind)) warnOnce(kind)
  animating = !!opts?.animate
  buildEntry(g, e)
  animating = false
  const s = saved(g, true)
  if (s) s[key] = [kind, r3(pos.x), r3(pos.y), r3(pos.z), r3(yaw), seed]
  return key
}

export function hasScenery(id: string): boolean {
  return entries.has(id)
}

/** 全部小景，按放下的先后。不要改这个数组 */
export function listScenery(): readonly SceneryEntry[] {
  return order
}

export function removeScenery(g: Game, id: string): void {
  const e = entries.get(id)
  if (!e) return
  entries.delete(id)
  order.splice(order.indexOf(e), 1)
  const k = kinds.get(e.kind)
  if (k?.remove) k.remove(g, e)
  if (e.obj) {
    g.scene.remove(e.obj)
    e.obj.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) m.geometry?.dispose()
    })
  }
  const s = saved(g, false)
  if (s) delete s[id]
}

/**
 * 读档：按 save.data.scenery 重建（enemies 系统在各种疵的模块都载入以后调一次）。
 * 已经有同 id 的（遭遇系统先按生成处放了）而位置不同：挪到记下的位置。
 */
export function restoreScenery(g: Game): number {
  lastGame = g
  const s = saved(g, false)
  if (!s) return 0
  let n = 0
  for (const [id, rec] of Object.entries(s)) {
    if (!Array.isArray(rec) || rec.length < 6) continue
    const [kind, x, y, z, yaw, seed] = rec
    if (typeof kind !== 'string' || ![x, y, z, yaw, seed].every((v) => typeof v === 'number' && Number.isFinite(v))) continue
    const have = entries.get(id)
    if (have) {
      if (Math.hypot(have.pos.x - x, have.pos.z - z) < 0.05) continue
      removeScenery(g, id)
    }
    addScenery(g, kind, new THREE.Vector3(x, y, z), yaw, seed, id)
    n++
  }
  return n
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000
}

const warned = new Set<string>()
function warnOnce(kind: string): void {
  if (warned.has(kind)) return
  warned.add(kind)
  console.warn(`[scenery] 还没登记 '${kind}' 的画法，先只记账`)
}

// ───────────────────────────── 苔点（墨滴点化成的） ─────────────────────────────

let moss: MossLayer | null = null
let mossGame: Game | null = null
const q = new Queries()
const nrm = new THREE.Vector3()

registerSceneryKind(
  'moss',
  (g, pos, yaw, seed) => {
    if (!moss || mossGame !== g) {
      moss = new MossLayer(g)
      mossGame = g
    }
    // 贴着脚下的面（地形、石头、台面）
    nrm.set(0, 1, 0)
    const bvh = g.world.collider
    if (bvh) {
      q.bvh = bvh
      if (q.raycast(pos.x, pos.y + 0.8, pos.z, 0, -1, 0, 2.0, true)) {
        nrm.copy(q.hitNormal)
        pos.y = q.hitPoint.y
      } else g.world.normalAt(pos.x, pos.z, nrm)
    } else g.world.normalAt(pos.x, pos.z, nrm)
    handleOut = moss.add(pos, nrm, yaw, seed, animating ? 1300 : 0)
    return null
  },
  (_g, e) => {
    const en = e as Entry
    if (moss && en.handle >= 0) moss.remove(en.handle)
  },
)

/** 每帧（enemies 的 lateUpdate）：苔点一笔笔点出来 */
export function tickScenery(dtMs: number): void {
  moss?.tick(dtMs)
}
