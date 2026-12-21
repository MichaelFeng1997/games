// 笔在手上：腰间那支笔，交战时拔出来握在右手，脱战 10 秒后插回去。
//
// 笔的网格与 game/strokes.ts 挂在腰上的那支是同一份造型（props/sketch.ts 的 buildBrushOnly），画法也一样。
// 拿在手里的这一支由这里画；state.brushDrawn 为真时 strokes.ts 把腰间那支藏起来。所以：
//   brushDrawn = 笔不在腰上（在手里，或者正在手和腰之间）。
//
// 拔、收是两个小片段（clips/draw.json、sheathe.json）：叠加层（pose-combat.ts）播它们，并把片段里的 draw 通道
// （0 = 在腰上，1 = 在手里）交给这里；笔沿着“腰 → 手”的矩阵插值走。
// 没来得及拔就出了招（一上来就点）：笔在 0.1 秒里从腰上飞进手里，快到看不清，像是拔得极快。
// 过场、坐下、骑乘时笔直接回腰上（不演收笔）。
//
// 摆放在 onBeforeRender 里做（同 strokes.ts 的腰间那支）：那时骨架已经是这一帧的最终姿势。

import * as THREE from 'three'
import type { Game, PlayerState } from '../../core/types'
import { buildBrushOnly, makeBrushMaterial } from '../../props/sketch'
import { DIM, J } from './consts'
import { SASH_BRUSH } from './pose-brush'

/** 握在手里时笔尖的默认方向（手的本地坐标：-Y 顺着小臂往外，-Z 是拇指一侧）：像握笔那样斜朝前下 */
export const BRUSH_TIP_LOCAL = new THREE.Vector3(0, -0.45, -1).normalize()
/** 笔的原点（笔管正中）离掌心多远（顺着笔尖方向）：握在笔管后半截，笔头露出来 */
const GRIP_OFFSET = 0.045
/** 笔尖离笔的原点多远（sketch.ts 的造型：管长 0.27，笔头 0.062） */
export const BRUSH_TIP_FROM_ORIGIN = 0.135 + 0.062

/** 脱战后多久收笔（秒） */
export const SHEATHE_AFTER = 10
/** 出招时笔还在腰上：多快飞进手里（秒） */
const SNAP_DRAW = 0.1

/** 用笔的招（state.action）：这些招一起手就要笔在手里 */
const BRUSH_ACTIONS: ReadonlySet<string> = new Set(['dian', 'pie', 'na', 'heavy.charge', 'heavy.shu', 'heavy.heng', 'plunge', 'peck', 'dianhua'])

const _m = new THREE.Matrix4()
const _hand = new THREE.Matrix4()
const _sash = new THREE.Matrix4()
const _pa = new THREE.Vector3()
const _pb = new THREE.Vector3()
const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()
const _s = new THREE.Vector3()

export type WeaponGesture = 'draw' | 'sheathe'

/** 擂台（?lab=combat）上不走开场、不读存档，笔总在手边（action.ts 同样这么认） */
const LAB = typeof location !== 'undefined' && new URLSearchParams(location.search).get('lab') === 'combat'

export class Weapon {
  /** 0 = 笔在腰上，1 = 在手里 */
  amount = 0
  /** 正在演的拔、收（叠加层看它决定播哪个片段）；t 是片段时间（毫秒） */
  gesture: { id: WeaponGesture; t: number } | null = null
  /** 片段里 draw 通道的值（叠加层写，-1 = 这一帧没有） */
  gestureDraw = -1

  private g: Game
  private s: PlayerState
  private mesh: THREE.Mesh | null = null
  private mat: THREE.ShaderMaterial | null = null
  /** 距上一次“要笔”（交战中、出了用笔的招）过了多久（秒） */
  private idle = 999
  /** 上一帧笔在不在手里（收好的那一帧手里这支多留一帧，见 update 末尾） */
  private wasDrawn = false
  private readonly handLocal = new THREE.Matrix4()
  private readonly sashLocal = new THREE.Matrix4()

  constructor(g: Game, s: PlayerState) {
    this.g = g
    this.s = s
    // 笔的 +X 是笔尖；转到手的本地坐标里的 BRUSH_TIP_LOCAL，原点放在掌心前一点
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), BRUSH_TIP_LOCAL)
    const p = new THREE.Vector3(0, -DIM.palm, 0).addScaledVector(BRUSH_TIP_LOCAL, GRIP_OFFSET)
    this.handLocal.compose(p, q, new THREE.Vector3(1, 1, 1))
    this.sashLocal.compose(SASH_BRUSH.pos, SASH_BRUSH.quat, new THREE.Vector3(1, 1, 1))
  }

  /** 笔尖在手的本地坐标里的位置（叠加层、测试用） */
  tipLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.set(BRUSH_TIP_FROM_ORIGIN, 0, 0).applyMatrix4(this.handLocal)
  }

  /**
   * 每帧（叠加层里，在决定播哪个片段之前）调一次。
   * action = state.action；返回这一帧笔该不该在手里的判断已经写进 amount / gesture。
   */
  update(dt: number, action: string | null): void {
    const s = this.s
    const g = this.g
    const engaged = g.combat?.engaged ?? false
    // 笔还没拿到（开场取笔以前，save.brush === false）：腰上没有笔，不拔。与招式层的出招门槛同一个判断：擂台上笔总在手边
    const owned = LAB || g.save?.data?.brush !== false
    const busy = !owned || (g.interact?.busy ?? false) || (g.player?.carrying ?? false)
    const usingBrush = owned && action !== null && BRUSH_ACTIONS.has(action)
    const want = owned && (engaged || usingBrush)
    if (want) this.idle = 0
    else this.idle += dt

    if (busy) {
      // 过场、坐下、上船：笔直接回腰上
      this.amount = 0
      this.gesture = null
    } else if (usingBrush) {
      this.gesture = null
      this.amount = Math.min(1, this.amount + dt / SNAP_DRAW)
    } else if (this.gesture) {
      // 拔、收的片段在演：笔的位置听片段的
      if (this.gestureDraw >= 0) this.amount = Math.min(1, Math.max(0, this.gestureDraw))
      this.gesture.t += dt * 1000
      if (this.gesture.id === 'draw' && this.gesture.t > 520) {
        this.gesture = null
        this.amount = 1
      } else if (this.gesture.id === 'sheathe' && this.gesture.t > 640) {
        this.gesture = null
        this.amount = 0
      } else if (this.gesture.id === 'sheathe' && want) {
        // 收到一半又打起来了：改成拔
        this.gesture = { id: 'draw', t: 260 }
      }
    } else if (want && this.amount < 1 && action === null) {
      this.gesture = { id: 'draw', t: 0 }
    } else if (!want && this.amount > 0 && action === null && this.idle > SHEATHE_AFTER) {
      this.gesture = { id: 'sheathe', t: 0 }
    }
    // 游泳时不演拔笔（手在划水），笔留在原处
    if (s.move === 'swim' && this.gesture?.id === 'draw') this.gesture = null
    this.gestureDraw = -1
    s.brushDrawn = this.amount > 0.001
    this.ensureMesh()
    // strokes.ts 在玩家之前更新，它藏、显腰上那支看的是上一帧的 brushDrawn。手里这支跟它一样晚一帧显、藏：
    // 收好的那一帧腰上那支还藏着，手里这支（amount = 0，就摆在腰上那支的位置）再留一帧，不然有一帧哪儿都没有笔；
    // 开始拔的那一帧腰上那支还在，手里这支晚一帧出来，不然有一帧两支
    if (this.mesh) this.mesh.visible = this.wasDrawn
    this.wasDrawn = s.brushDrawn
    if (this.mat) this.mat.uniforms.uBrushWet.value = s.inkUnlocked ? 1 : 0
  }

  /** 收笔要等多久（测试用） */
  get idleSeconds(): number {
    return this.idle
  }

  private ensureMesh(): void {
    if (this.mesh || !this.g.scene) return
    this.mat = makeBrushMaterial('brush-hand')
    const mesh = new THREE.Mesh(buildBrushOnly(), this.mat)
    mesh.name = 'brush-hand'
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.visible = false
    mesh.onBeforeRender = () => this.place()
    this.g.scene.add(mesh)
    this.mesh = mesh
  }

  /** 笔的世界矩阵：手里 ↔ 腰上按 amount 插值 */
  matrix(out: THREE.Matrix4): THREE.Matrix4 {
    const p = this.g.player
    if (!p) return out.identity()
    p.joint(J.HAND_R, _hand).multiply(this.handLocal)
    const a = this.amount
    if (a >= 0.999) return out.copy(_hand)
    p.joint(J.HIPS, _sash).multiply(this.sashLocal)
    if (a <= 0.001) return out.copy(_sash)
    // 腰 → 手：位置走一条往外鼓的弧（别从身体里穿过去），朝向球面插值
    _sash.decompose(_pa, _qa, _s)
    _hand.decompose(_pb, _qb, _s)
    const k = a * a * (3 - 2 * a)
    _pa.lerp(_pb, k)
    _pa.y += Math.sin(Math.PI * k) * 0.08
    _qa.slerp(_qb, k)
    return out.compose(_pa, _qa, _s.set(1, 1, 1))
  }

  private place(): void {
    if (!this.mesh) return
    this.matrix(_m)
    this.mesh.matrixWorld.copy(_m)
  }
}
