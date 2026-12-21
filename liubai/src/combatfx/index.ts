// 战斗的画面：地上墨迹、命中洇开、炭稿替身、残稿、接地影和入画、白描的 uniform。系统 'combat-fx'。
//
// 不是 paced 系统：墨洇开按真实时间走（顿的时候也在洇）。
// 读 g.combat.list 写接地影；读 'pace:baimiao'、'combat:engage' / 'combat:disengage' 驱动入画和白描；
// 墨迹只靠 'combat:hit' 驱动；残稿只靠 combatfx.residue() 调用（levels/rest.ts 调）；'boss:end'（赢）时自己上墨。
// 另外每帧推一下帧率保护（render/dynres.ts）：它也不该受顿的影响。
//
// 画质分档（ui/settings.ts 的 activeQuality）：接地影 8 / 16 个，墨迹 16 / 24 / 48 / 64 块。

import * as THREE from 'three'
import type { Game, System } from '../core/types'
import { damp, saturate } from '../core/math'
import { debugExt } from '../core/debug-ext'
import { DynRes } from '../render/dynres'
import type { PaintPipeline } from '../render/pipeline'
import { U } from '../render/uniforms'
import { activeQuality, applySettings, loadSettings, QUALITY_MAX, type QualityIndex } from '../ui/settings'
import { Marks } from './marks'
import { Residues } from './residue'
import { Splashes } from './splash'

const finite3 = (v: THREE.Vector3): boolean => Number.isFinite(v.x + v.y + v.z)

/** 疵的接地影的半径：比身子宽出一圈（从上往下看也看得见身子外面的那一圈淡墨） */
export const shadowRadius = (r: number): number => Math.max(0.4, r * 1.15 + 0.25)

/** 残稿与炭稿替身的接口（levels/rest.ts 调 residue） */
export interface CombatFxApi {
  /** 在 pos 处留一个保持当时姿势的炭稿小人（朝 yaw），返回它的编号；最多 12 个由调用方管 */
  residue(pos: THREE.Vector3, yaw: number): number
  /** 打赢以后：全部上墨，坐到场边 */
  inkResidues(): void
  /** 拿掉全部残稿 */
  clearResidues(): void
  /** 现在有几个 */
  readonly residueCount: number
}

let impl: Residues | null = null
/** 系统起来之前就调了 residue()：先记着，起来以后补画 */
const early: { pos: THREE.Vector3; yaw: number }[] = []
/**
 * 系统起来之前就调了 inkResidues()（读档：打完墨猪的档，在 encounters 起来时摆回残稿再上墨——那时 combat-fx 还没起来）：
 * 先记着，第一帧直接摆成上好墨、坐在场边的样子（读档时那一仗早打完了，不再演一遍）
 */
let earlyInk = false

export const combatfx: CombatFxApi = {
  residue(pos, yaw) {
    if (impl) return impl.add(pos, yaw)
    early.push({ pos: pos.clone(), yaw })
    return early.length - 1
  },
  inkResidues() {
    if (impl) impl.inkAll()
    else earlyInk = true
  },
  clearResidues() {
    early.length = 0
    earlyInk = false
    impl?.clear()
  },
  get residueCount() {
    return impl ? impl.count : early.length
  },
}

/** 入画：25 米外的空气透视加重多少（开打时缓缓进来，脱战缓缓退） */
const FOCUS_IN = 1.2
const FOCUS_OUT = 0.6
/** 白描一瞬最长（秒）：超了自己退，不等 off 事件 */
const BAIMIAO_MAX = 0.2
const BAIMIAO_IN = 0.035
const BAIMIAO_OUT = 0.06

export default function createCombatFx(g: Game): System {
  const dyn = new DynRes(g)
  const marks = new Marks(g)
  const splashes = new Splashes(g)
  let residues: Residues | null = null

  // ── 入画 ──
  let engaged = false
  let focusAmt = 0
  const focus = new THREE.Vector3()
  // ── 白描一瞬 ──
  let baimiao = 0
  let baimiaoOn = false
  let baimiaoT = 0
  // ── 主角的画法 ──
  let lost = 0
  let jolt = 0
  let fade = 0
  /**
   * 落白时收起来的配件：身体、袍摆在材质里一块块化进纸里（avatar/material.ts），伞也是（avatar/umbrella.ts）；
   * 手里和腰间的笔、笔画特效是别的材质，化不了——化到一半时收起来（不然人没了，一支笔还挂在半空）。回来时只放回自己收起的
   */
  const ACC_FADE = 0.45
  const accHidden: THREE.Object3D[] = []

  const tmp = new THREE.Vector3()

  g.events.on('combat:engage', () => (engaged = true))
  g.events.on('combat:disengage', () => (engaged = false))
  g.events.on('pace:baimiao', (e) => {
    baimiaoOn = e.on
    if (e.on) baimiaoT = 0
  })
  g.events.on('combat:hit', (e) => {
    marks.hit(e.pos, e.amount, e.heavy, e.outcome, e.target === 'player', e.target, e.attacker)
    splashes.hit(e.pos, e.amount, e.heavy, e.outcome, e.target === 'player')
  })
  g.events.on('player:hurt', () => (jolt = 1))
  g.events.on('combat:dodge', (e) => residues?.ghost(e.pos, e.perfect))
  g.events.on('combat:plunge', (e) => marks.plunge(e.pos, e.height))
  g.events.on('enemy:resolve', (e) => splashes.resolve(e.pos, e.how))
  // 打赢墨猪：残稿全部上墨、坐到场边（levels/rest.ts 再调 inkResidues() 也无妨：已经在上墨的不会重来）
  g.events.on('boss:end', (e) => {
    if (e.how === 'win') combatfx.inkResidues()
  })

  debugExt('dynres', {
    state: () => dyn.state(),
    /** 测试用 GPU 负载：每像素白算 n 次（0 关） */
    load: (n: number) => {
      ;(g.pipeline as PaintPipeline).burn = Math.max(0, Math.min(4096, n | 0))
      return dyn.state()
    },
    log: (since = 0) => dyn.log.filter((s) => s.t > since),
  })
  debugExt('combatfxMark', (x: number, z: number) => marks.probe(x, z))
  /** 调试：换画质档（0 掌机 … 3 精细），走设置面板同一条路，不存盘 */
  debugExt('quality', (i: number) => {
    const s = loadSettings()
    s.quality = Math.max(0, Math.min(QUALITY_MAX, i | 0)) as QualityIndex
    applySettings(g, s)
    return activeQuality.name
  })
  /** 调试：在 (x, z)（不给就是主角脚下）留一个残稿；ink = true 时全部上墨挪到场边 */
  debugExt('residue', (x?: number, z?: number, yaw?: number) => {
    const p = g.player.state.position.clone()
    if (typeof x === 'number' && typeof z === 'number') p.set(x, p.y, z)
    return combatfx.residue(p, yaw ?? g.player.state.yaw)
  })
  debugExt('inkResidues', () => combatfx.inkResidues())
  /**
   * 测试用：直接写入画、白描、接地影的 uniform（只管到下一次系统更新；配合只渲染不推进的 lb.render() 做对比）。
   * focus：入画的程度（中心放在主角脚下）；baimiao：白描的程度；shadows：接地影的个数（0 = 只剩主角自己的）
   */
  debugExt('combatfxForce', (o: { focus?: number; baimiao?: number; shadows?: number }) => {
    if (typeof o.focus === 'number') {
      U.uFocusAmt.value = saturate(o.focus)
      U.uFocus.value.copy(g.player.state.position)
    }
    if (typeof o.baimiao === 'number') U.uBaimiao.value = saturate(o.baimiao)
    if (typeof o.shadows === 'number') U.uShadowCount.value = Math.max(0, Math.min(16, o.shadows | 0))
    return { focus: U.uFocusAmt.value, baimiao: U.uBaimiao.value, shadows: U.uShadowCount.value }
  })
  debugExt('combatfx', () => ({
    marks: marks.count,
    marksMax: marks.capacity,
    splashes: splashes.count,
    residues: combatfx.residueCount,
    shadows: U.uShadowCount.value,
    focusAmt: +focusAmt.toFixed(3),
    /** 入画的心离主角多远（米，水平） */
    focusGap: +Math.hypot(focus.x - g.player.state.position.x, focus.z - g.player.state.position.z).toFixed(2),
    baimiao: +baimiao.toFixed(3),
    avatarFx: U.uAvatarFx.value.toArray().map((x: number) => +x.toFixed(3)),
  }))

  return {
    name: 'combat-fx',
    init() {
      residues = new Residues(g)
      impl = residues
      for (const r of early) residues.add(r.pos, r.yaw)
      early.length = 0
    },
    update(dt) {
      dyn.update(dt)
      const q = activeQuality
      if (earlyInk && residues) {
        // 第一帧（碰撞面、地形都齐了，坐的高度才找得准）：上墨、挪到场边、坐好，一步到位
        earlyInk = false
        residues.inkAll()
        for (let i = 0; i < 24; i++) residues.update(0.5)
      }

      // 接地影：主角排第一，其余按离主角远近
      const shadows = U.uShadows.value
      const cap = Math.min(shadows.length, q.shadows)
      let n = 0
      // 坏的位置（NaN、无穷）不往着色器里送
      const p0 = g.player?.state.position
      const ppos = p0 && finite3(p0) ? p0 : null
      if (ppos) shadows[n++].set(ppos.x, ppos.y, ppos.z, 0)
      const list = g.combat?.list ?? []
      if (list.length) {
        const cand: { d: number; i: number }[] = []
        for (let i = 0; i < list.length; i++) {
          const c = list[i]
          if (c.faction === 'player' || !finite3(c.pos) || !Number.isFinite(c.radius)) continue
          const d = ppos ? c.pos.distanceToSquared(ppos) : 0
          if (d < 60 * 60) cand.push({ d, i })
        }
        cand.sort((a, b) => a.d - b.d)
        for (const { i } of cand) {
          if (n >= cap) break
          const c = list[i]
          shadows[n++].set(c.pos.x, c.pos.y, c.pos.z, shadowRadius(c.radius))
        }
      }
      U.uShadowCount.value = n

      // 入画：以主角和锁定目标之间为心（没锁就是主角）
      const want = engaged ? 1 : 0
      const wasOff = focusAmt <= 0.01
      focusAmt = damp(focusAmt, want, want > focusAmt ? FOCUS_IN : FOCUS_OUT, dt)
      if (focusAmt < 1e-3 && !engaged) focusAmt = 0
      if (ppos) {
        tmp.copy(ppos)
        const lock = g.combat?.lock
        if (lock && finite3(lock.pos)) tmp.lerp(lock.pos, 0.35)
        // 换锁定目标时心慢慢挪过去；刚开打（之前没有入画）、或者人一下子挪远了（重新点出、传送）就直接到位——
        // 不然心还落在老地方，主角身边 25 米以内也会被当成“远处”褪掉一层
        if (wasOff || !finite3(focus) || focus.distanceToSquared(tmp) > 15 * 15) focus.copy(tmp)
        else focus.lerp(tmp, 1 - Math.exp(-4 * dt))
      }
      U.uFocus.value.copy(focus)
      U.uFocusAmt.value = focusAmt

      // 白描一瞬：进得快退得快，最长 0.2 秒
      if (baimiaoOn) {
        baimiaoT += dt
        if (baimiaoT >= BAIMIAO_MAX - BAIMIAO_OUT) baimiaoOn = false
      }
      baimiao = baimiaoOn ? Math.min(1, baimiao + dt / BAIMIAO_IN) : Math.max(0, baimiao - dt / BAIMIAO_OUT)
      U.uBaimiao.value = baimiao

      // 主角的画法：形掉了，勾线发虚、颜色淡；落白读 state.fade
      const st = g.player?.state
      if (st) {
        const target = st.hpMax > 0 ? saturate(1 - st.hp / st.hpMax) : 0
        // （形是坏数时这一帧不跟：不然 lost 一旦成了 NaN 就再也回不来）
        if (Number.isFinite(target)) lost = damp(lost, target, 3, dt)
        jolt = Math.max(0, jolt - dt / 0.35)
        fade = Number.isFinite(st.fade) ? saturate(st.fade ?? 0) : 0
        U.uAvatarFx.value.set(fade, lost, jolt, 0)
      }
      // 落白退了（重新点出）：把收起的配件放回去（在各自主人的 lateUpdate 之前，让主人说了算）
      if (fade < ACC_FADE && accHidden.length) {
        for (const o of accHidden) o.visible = true
        accHidden.length = 0
      }

      marks.update(dt, q.marks)
      splashes.update(dt)
      residues?.update(dt)
    },
    lateUpdate() {
      // 落白过半：笔这些不归身体材质管的收起来（排在主角、笔之后，别人这一帧设的显隐已经设完了）。
      // 伞不收了：它自己读 uAvatarFx.x，和身子一起化
      if (fade < ACC_FADE) return
      g.player?.object?.traverse((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh || !m.visible) return
        const name = (m.material as THREE.Material | undefined)?.name
        if (name === 'avatar-body' || name === 'avatar-umbrella') return
        m.visible = false
        if (!accHidden.includes(m)) accHidden.push(m)
      })
      // 腰间那支笔（strokes.ts 每帧自己设显隐，不用记）
      const sash = g.scene.getObjectByName('brush-carried-holder')
      if (sash) sash.visible = false
    },
  }
}
