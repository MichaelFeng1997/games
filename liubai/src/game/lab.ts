// 擂台：?lab=combat。一块悬在 400 米高处的白盒（40×40，带一级坎、一面墙、一道 30° 的坡），
// 一个假靶子：每 2 秒起一道单线横扫，每 5 秒起一道双钩冲撞（都按 g.pace.pacedNow 计时：顿的时候也停）。
// 加 &hud=ms 在右上角列出实测的毫秒数：主角每一招（state.action 从开始到结束、到出招）、假靶子每一招（预警到出手）。
//
// 只在 URL 带 lab=combat 时起作用；不带时这个系统什么都不做。带 lab 时 core/game.ts 已经跳过开场、不读写存档。
// 系统 'lab' 排在最后：init 时碰撞体已经合并好，这里往 BVH 里追加盒子（同 lb.addTestBoxes 的做法），把主角放上去，
// 宣布交战（combat.setEngaged('lab')），之后每个物理子步排假靶子的招。主角倒下（player:fall）就回满形。
//
// 调试：lb.lab() 读擂台的状态和实测记录（见 core/debug-ext.ts）。

import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { OUTLINE_GROUP, type Combatant, type Game, type MoveDef, type System, type TelegraphHandle } from '../core/types'
import { TIME_EPS } from '../combat/telegraph'
import { makePaintMaterial } from '../render/materials'

/** 擂台的布置（测试脚本 tools/scenarios/combat-lib.mjs 照这个摆人） */
export const LAB = {
  y: 400,
  /** 地面半宽：x、z 都在 [-20, 20] */
  half: 20,
  /** 主角出生处，面朝 -z（朝假靶子） */
  spawn: { x: 0, z: 7, yaw: 0 },
  dummy: { x: 0, z: 0 },
  /** 一级坎：高 0.4，4×4 */
  step: { x: 12, z: -8, h: 0.4, size: 4 },
  /** 墙：南面在 z = -16.5，高 8 */
  wall: { x: -2, z: -17, w: 12, h: 8, t: 1 },
  /** 坡：30°，从 z = 8 朝北（-z）升起，沿坡长 10，宽 6 */
  slope: { x: -13, z0: 8, deg: 30, len: 10, width: 6 },
  /** 假靶子的节奏（毫秒，paced） */
  sweepEveryMs: 2000,
  chargeEveryMs: 5000,
} as const

export interface LabRecord {
  /** 招 */
  move: string
  /** 谁：'dummy' 或 'player' */
  who: string
  /** 起（预警 / 招式开始）时距开场多少毫秒（paced） */
  start: number
  /** 出招（combat:swing）时；还没出为 -1 */
  swing: number
  /** 结束（主角的招）；假靶子为 -1 */
  end: number
}

export interface LabState {
  readonly active: boolean
  /** 开场时的 g.pace.pacedNow；没开为 -1 */
  readonly t0: number
  /** 开场以来多少毫秒（paced） */
  readonly t: number
  readonly dummy: Combatant | null
  readonly log: readonly LabRecord[]
}

/** 最近的实测记录留多少条 */
const LOG_MAX = 200

interface Box {
  pos: [number, number, number]
  size: [number, number, number]
  rot?: [number, number, number]
}

function slopeBox(x: number, z0: number, deg: number, len: number, width: number): Box {
  const a = (deg * Math.PI) / 180
  const th = 0.5
  const cy = LAB.y + (len / 2) * Math.sin(a) - (th / 2) * Math.cos(a)
  const cz = z0 - (len / 2) * Math.cos(a) - (th / 2) * Math.sin(a)
  return { pos: [x, cy, cz], size: [width, th, len], rot: [a, 0, 0] }
}

function labBoxes(): Box[] {
  const y = LAB.y
  const s = LAB.step
  const w = LAB.wall
  const sl = LAB.slope
  return [
    { pos: [0, y - 1, 0], size: [LAB.half * 2, 2, LAB.half * 2] },
    { pos: [s.x, y + s.h / 2, s.z], size: [s.size, s.h, s.size] },
    { pos: [w.x, y + w.h / 2, w.z], size: [w.w, w.h, w.t] },
    slopeBox(sl.x, sl.z0, sl.deg, sl.len, sl.width),
  ]
}

/** 往碰撞 BVH 里追加盒子并画出来（与 lb.addTestBoxes 同法：新顶点在 Queries.mask 之外，永远是实的） */
function appendBoxes(g: Game, boxes: Box[]): void {
  const old = g.world.collider
  if (!old) return
  const oldPos = old.geometry.getAttribute('position')
  const oldIdx = old.geometry.index!
  const positions = new Float32Array((oldPos.count + boxes.length * 24) * 3)
  const indices = new Uint32Array(oldIdx.count + boxes.length * 36)
  positions.set(oldPos.array as Float32Array)
  indices.set(oldIdx.array as Uint32Array)
  let vo = oldPos.count
  let io = oldIdx.count
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const mat = makePaintMaterial({
    name: 'lab-box',
    id: 150,
    fragment: 'void paint(inout vec3 col, inout float line, vec3 N) { col = inkWash(mix(0.55, 0.85, washRamp(softLight(N)))); }',
  })
  for (const b of boxes) {
    const geo = new THREE.BoxGeometry(b.size[0], b.size[1], b.size[2])
    const r = b.rot ?? [0, 0, 0]
    m.compose(new THREE.Vector3(...b.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2])), new THREE.Vector3(1, 1, 1))
    const gp = geo.getAttribute('position')
    for (let i = 0; i < gp.count; i++) {
      p.fromBufferAttribute(gp, i).applyMatrix4(m)
      positions.set([p.x, p.y, p.z], (vo + i) * 3)
    }
    const gi = geo.index!
    for (let i = 0; i < gi.count; i++) indices[io + i] = gi.getX(i) + vo
    vo += gp.count
    io += gi.count
    const mesh = new THREE.Mesh(geo, mat)
    mesh.applyMatrix4(m)
    mesh.name = 'lab-box'
    g.scene.add(mesh)
  }
  const merged = new THREE.BufferGeometry()
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  merged.setIndex(new THREE.BufferAttribute(indices, 1))
  g.world.collider = new MeshBVH(merged)
}

/** 擂台此刻的状态（lb.lab() 读它）；不在擂台时 active = false */
export const labState: { current: LabState | null } = { current: null }

export default function createLab(g: Game): System {
  const q = new URLSearchParams(location.search)
  if (q.get('lab') !== 'combat') return { name: 'lab' }
  const showMs = q.get('hud') === 'ms'

  let t0 = -1
  const log: LabRecord[] = []
  /** 记录变了，面板要重画 */
  let dirty = true
  const push = (r: LabRecord) => {
    dirty = true
    log.push(r)
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
    return r
  }
  const now = () => (t0 < 0 ? 0 : g.pace.pacedNow - t0)

  // —— 假靶子 ——
  const dummyPos = new THREE.Vector3(LAB.dummy.x, LAB.y, LAB.dummy.z)
  let dummyYaw = 0
  const lockPoint = dummyPos.clone().setY(LAB.y + 1.1)
  const dummy: Combatant = {
    id: 'lab-dummy',
    faction: 'blight',
    kind: 'dummy',
    pos: dummyPos,
    radius: 0.45,
    height: 1.8,
    ink: 1000,
    inkMax: 1000,
    lockable: true,
    lockPoint,
    vulnerable: () => true,
    onHit(h) {
      dummy.ink -= Math.max(0, h.amount)
      if (dummy.ink <= 0) dummy.ink = dummy.inkMax
      return 'hit'
    },
  }
  const dummyRoot = new THREE.Group()
  dummyRoot.name = 'lab-dummy'
  {
    const mat = makePaintMaterial({
      name: 'lab-dummy',
      id: OUTLINE_GROUP.labDummy,
      fragment: 'void paint(inout vec3 col, inout float line, vec3 N) { col = inkWash(mix(0.3, 0.6, washRamp(softLight(N)))); }',
    })
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.45, 1.8, 16), mat)
    post.position.y = 0.9
    // 胸前一块：看得出它朝哪边
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 0.3), mat)
    face.position.set(0, 1.35, -0.45)
    dummyRoot.add(post, face)
  }

  interface Windup {
    move: string
    h: TelegraphHandle
    rec: LabRecord
  }
  const windups: Windup[] = []
  let nextSweep = 0
  let nextCharge = 0

  const facePlayer = () => {
    const p = g.player.state.position
    dummyYaw = Math.atan2(-(p.x - dummyPos.x), -(p.z - dummyPos.z))
  }

  const begin = (moveId: string) => {
    const m: MoveDef | undefined = g.combat?.moves[moveId]
    if (!m || !g.combat) return
    facePlayer()
    const fwd = new THREE.Vector3(-Math.sin(dummyYaw), 0, -Math.cos(dummyYaw))
    const a = dummyPos.clone().setY(LAB.y + 0.05)
    let path: THREE.Vector3[]
    if (m.arc && Math.abs(m.arc.from - m.arc.to) > 0.6) {
      // 横扫：沿弧取几点
      path = []
      for (let i = 0; i <= 8; i++) {
        const ang = dummyYaw + m.arc.from + ((m.arc.to - m.arc.from) * i) / 8
        path.push(new THREE.Vector3(dummyPos.x - Math.sin(ang) * m.arc.radius, LAB.y + 0.05, dummyPos.z - Math.cos(ang) * m.arc.radius))
      }
    } else path = [a, a.clone().addScaledVector(fwd, m.arc ? m.arc.radius : m.reach)]
    const h = g.combat.telegraph({ owner: dummy.id, kind: m.telegraph ?? 'line', ms: m.windupMs, path })
    windups.push({ move: moveId, h, rec: push({ move: moveId, who: 'dummy', start: now(), swing: -1, end: -1 }) })
  }

  // —— 主角的招：state.action 的起止 ——
  let lastAction: string | null = null
  let actionRec: LabRecord | null = null

  // —— 实测面板 ——
  let hud: HTMLDivElement | null = null
  const drawHud = () => {
    if (!hud) return
    const last = new Map<string, LabRecord>()
    for (const r of log) if (r.swing >= 0 || r.end >= 0) last.set(`${r.who}:${r.move}`, r)
    const lines = ['擂台 · 实测（毫秒）']
    for (const [, r] of last) {
      const sw = r.swing >= 0 ? Math.round(r.swing - r.start) : '–'
      const all = r.end >= 0 ? `  全程 ${Math.round(r.end - r.start)}` : ''
      lines.push(`${r.who === 'dummy' ? '靶' : '我'} ${r.move.padEnd(12)} 出招 ${sw}${all}`)
    }
    hud.textContent = lines.join('\n')
  }

  const state: LabState = {
    get active() {
      return t0 >= 0
    },
    get t0() {
      return t0
    },
    get t() {
      return now()
    },
    dummy,
    log,
  }

  return {
    name: 'lab',
    init() {
      appendBoxes(g, labBoxes())
      g.scene.add(dummyRoot)
      const sp = LAB.spawn
      g.player.teleport(new THREE.Vector3(sp.x, LAB.y + 0.05, sp.z), sp.yaw)
      g.player.rig.yaw = sp.yaw
      g.player.rig.snap()
      g.combat?.register(dummy)
      g.combat?.setEngaged('lab')
      t0 = g.pace.pacedNow
      nextSweep = LAB.sweepEveryMs
      nextCharge = LAB.chargeEveryMs
      labState.current = state
      g.events.on('player:fall', () => {
        const s = g.player.state
        s.hp = s.hpMax
      })
      g.events.on('combat:swing', (e) => {
        if (e.who === 'player' && actionRec && actionRec.swing < 0) {
          actionRec.swing = now()
          dirty = true
        }
      })
      if (showMs) {
        hud = document.createElement('div')
        hud.className = 'lb-devbanner'
        hud.style.cssText = 'left:auto;right:8px;top:8px;font-size:12px;color:#221c18'
        document.body.appendChild(hud)
        drawHud()
      }
    },
    fixedUpdate() {
      if (t0 < 0 || g.interact?.busy || !g.combat) return
      const t = now()
      if (t >= nextSweep - TIME_EPS) {
        nextSweep += LAB.sweepEveryMs
        begin('dummy.sweep')
      }
      if (t >= nextCharge - TIME_EPS) {
        nextCharge += LAB.chargeEveryMs
        begin('dummy.charge')
      }
      for (let i = 0; i < windups.length; i++) {
        const w = windups[i]
        if (w.h.progress < 1) continue
        windups.splice(i--, 1)
        const m = g.combat.moves[w.move]
        w.rec.swing = now()
        dirty = true
        if (m) g.combat.strike(dummy, m, dummyYaw)
      }
      // 主角的招：state.action 换了就记
      const a = g.player.state.action
      if (a !== lastAction) {
        dirty = true
        if (actionRec) actionRec.end = t
        actionRec = a ? push({ move: a, who: 'player', start: t, swing: -1, end: -1 }) : null
        lastAction = a
      }
    },
    lateUpdate() {
      dummyRoot.position.copy(dummyPos)
      dummyRoot.rotation.y = dummyYaw
      if (hud && dirty) {
        dirty = false
        drawHud()
      }
    },
  }
}
