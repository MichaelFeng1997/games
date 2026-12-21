// 残稿与炭稿替身。
//
// 替身：让（combat:dodge）的一刻，原地留下旅人那一瞬的姿势，炭笔画的，0.45 秒里一块块擦回纸上（让空了留得久一点）。
// 残稿：主角倒下的地方调一次 combatfx.residue(pos, yaw)（levels/rest.ts），留一个保持当时姿势的炭稿小人（最多 12 个）；
// 打赢以后 inkResidues()：先在原地上墨（一个接一个），再化开、挪到场边坐下（朝场里），重新显出来——
// 画师把之前没画成的几稿也收进了画里。
//
// 做法：直接拿旅人身体的几何体（和它的骨骼矩阵的一份拷贝）画，布衣（袍摆）拷一份当时的顶点。
// 一个小人两次绘制（身体、袍摆），勾线分组 244。姿势只在留下的那一刻拷一次，之后不再算。

import * as THREE from 'three'
import type { Game } from '../core/types'
import { makeCharcoalMaterial, type CharcoalUniforms } from '../player/avatar/material'
import { J } from '../player/avatar/consts'
import { Rig } from '../player/avatar/rig'
import { Skeleton } from '../player/avatar/skeleton'
import { sitPose } from '../player/avatar/pose-sit'
import type { OverlayCtx } from '../player/avatar/anim'

const MAX_RESIDUE = 12
const GHOSTS = 3
/** 墨猪擂台：残稿挪到这个矩形的边上坐下 */
const ARENA = { x0: -188, x1: -152, z0: 288, z1: 312 }
const EDGE_IN = 1.2
/** 坐在场边的残稿彼此隔开多远（米） */
const SEAT_GAP = 1.1

type Mat = THREE.ShaderMaterial & { uniforms: CharcoalUniforms }

interface Figure {
  root: THREE.Group
  mat: Mat
  cloth: THREE.Mesh | null
  bones: Float32Array
}

interface Residue extends Figure {
  pos: THREE.Vector3
  yaw: number
  /** 0 炭稿 → 上墨 → 化开 → 挪 → 显出 → 坐着（终态） */
  stage: 'charcoal' | 'inking' | 'leaving' | 'arriving' | 'seated'
  t: number
  delay: number
}

interface Ghost extends Figure {
  t: number
  life: number
}

const _m = new THREE.Matrix4()
const _ray = new THREE.Ray()
const _q = new THREE.Quaternion()
const _s = new THREE.Vector3(1, 1, 1)

export class Residues {
  private list: Residue[] = []
  private ghosts: Ghost[] = []
  private ghostNext = 0
  private seatBones: Float32Array | null = null
  /** 坐着时身体最低处在模型原点之上多高（挪去坐时往下放这么多） */
  private seatLift = 0
  private seed = 0
  /** 已经坐到场边的位置（排开用） */
  private taken: THREE.Vector3[] = []

  constructor(private g: Game) {}

  get count(): number {
    return this.list.length
  }

  /** 旅人身体、袍摆的网格（还没起来时为 null） */
  private parts(): { body: THREE.Mesh; cloth: THREE.Mesh | null } | null {
    const o = this.g.player?.object
    if (!o) return null
    const body = o.getObjectByName('avatar-body') as THREE.Mesh | undefined
    if (!body) return null
    const cloth = (o.getObjectByName('avatar-cloth') as THREE.Mesh | undefined) ?? null
    return { body, cloth }
  }

  /** 照旅人此刻的样子做一个炭稿小人（姿势拷一份） */
  private snapshot(into?: Figure): Figure | null {
    const p = this.parts()
    if (!p) return null
    const src = (p.body.material as THREE.ShaderMaterial).uniforms
    const fig: Figure = into ?? this.makeFigure(p)
    fig.bones.set(src.uBones.value as Float32Array)
    const sl = src.uSleeve.value as THREE.Vector4[]
    fig.mat.uniforms.uSleeve.value[0].copy(sl[0])
    fig.mat.uniforms.uSleeve.value[1].copy(sl[1])
    // 袍摆：拷当时的顶点（模型空间）
    if (fig.cloth && p.cloth) {
      const a = p.cloth.geometry.getAttribute('position') as THREE.BufferAttribute
      const b = fig.cloth.geometry.getAttribute('position') as THREE.BufferAttribute
      ;(b.array as Float32Array).set(a.array as Float32Array)
      b.needsUpdate = true
      const na = p.cloth.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined
      const nb = fig.cloth.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined
      if (na && nb) {
        ;(nb.array as Float32Array).set(na.array as Float32Array)
        nb.needsUpdate = true
      }
    }
    this.g.player.object.updateMatrixWorld()
    fig.root.matrix.copy(this.g.player.object.matrixWorld)
    fig.root.matrixWorldNeedsUpdate = true
    fig.root.visible = true
    return fig
  }

  private makeFigure(p: { body: THREE.Mesh; cloth: THREE.Mesh | null }): Figure {
    const bones = new Float32Array((p.body.material as THREE.ShaderMaterial).uniforms.uBones.value.length)
    const mat = makeCharcoalMaterial(bones)
    mat.uniforms.uSeed.value = (this.seed++ * 7.31) % 50
    const root = new THREE.Group()
    root.name = 'combat-charcoal'
    root.matrixAutoUpdate = false
    const body = new THREE.Mesh(p.body.geometry, mat)
    body.frustumCulled = false
    root.add(body)
    let cloth: THREE.Mesh | null = null
    if (p.cloth) {
      const geo = p.cloth.geometry.clone()
      cloth = new THREE.Mesh(geo, mat)
      cloth.frustumCulled = false
      root.add(cloth)
    }
    this.g.scene.add(root)
    return { root, mat, cloth, bones }
  }

  add(pos: THREE.Vector3, yaw: number): number {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return -1
    if (!Number.isFinite(yaw)) yaw = 0
    // 满了：最早的那个让位
    if (this.list.length >= MAX_RESIDUE) {
      const old = this.list.shift()!
      this.dispose(old)
    }
    const fig = this.snapshot()
    if (!fig) return -1
    // 放在给的位置、朝向上（姿势是此刻的）
    _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
    fig.root.matrix.compose(pos, _q, _s)
    fig.root.matrixWorldNeedsUpdate = true
    const r: Residue = { ...fig, pos: pos.clone(), yaw, stage: 'charcoal', t: 0, delay: 0 }
    this.list.push(r)
    return this.list.length - 1
  }

  /** 让的一刻留下的替身 */
  ghost(_pos: THREE.Vector3, perfect: boolean): void {
    let gh = this.ghosts[this.ghostNext]
    if (!gh) {
      const fig = this.snapshot()
      if (!fig) return
      gh = { ...fig, t: 0, life: 0 }
      this.ghosts[this.ghostNext] = gh
    } else this.snapshot(gh)
    this.ghostNext = (this.ghostNext + 1) % GHOSTS
    gh.t = 0
    gh.life = perfect ? 0.75 : 0.45
    gh.mat.uniforms.uErase.value = 0
    gh.mat.uniforms.uInked.value = 0
  }

  inkAll(): void {
    let k = 0
    for (const r of this.list) {
      if (r.stage !== 'charcoal') continue
      r.stage = 'inking'
      r.t = 0
      r.delay = 0.35 * k++
    }
  }

  clear(): void {
    for (const r of this.list) this.dispose(r)
    this.list.length = 0
    this.taken.length = 0
  }

  private dispose(r: Residue): void {
    this.g.scene.remove(r.root)
    r.mat.dispose()
    r.cloth?.geometry.dispose()
  }

  /** 盘腿坐着的骨骼矩阵（只算一次） */
  private seated(): Float32Array {
    if (this.seatBones) return this.seatBones
    const skel = new Skeleton()
    const rig = new Rig(skel)
    const st = { on: true, kind: 'cross' as const, drop: 0 }
    const fn = sitPose(st)
    const ctx = {
      dt: 0.5,
      time: 0,
      state: this.g.player.state,
      skel,
      rig,
      moveWeight: { ground: 1, air: 0, climb: 0, mantle: 0, glide: 0, swim: 0, slide: 0 },
      rest: () => skel.toRest(),
    } as unknown as OverlayCtx
    for (let i = 0; i < 12; i++) fn(ctx)
    skel.updateBones()
    this.seatBones = new Float32Array(skel.boneData)
    // 最低的关节（膝、踝、胯）落到地上：踝骨到鞋底、胯骨到坐面都还有一点
    let lo = Infinity
    const v = new THREE.Vector3()
    for (const j of [J.FOOT_L, J.FOOT_R, J.SHIN_L, J.SHIN_R, J.HIPS]) lo = Math.min(lo, skel.pos(j, v).y - (j === J.HIPS ? 0.12 : 0.06))
    this.seatLift = Number.isFinite(lo) ? lo : 0
    return this.seatBones
  }

  /** (x, z) 处能坐的面：地形高度，和从 near + 2.5 米往下打到的碰撞面里高的那个 */
  private groundAt(x: number, z: number, near: number): number {
    const w = this.g.world
    const ground = w?.heightAt(x, z)
    if (typeof ground !== 'number' || !Number.isFinite(ground)) return near
    const bvh = w.collider
    if (!bvh) return ground
    const from = Math.max(near, ground) + 2.5
    _ray.origin.set(x, from, z)
    _ray.direction.set(0, -1, 0)
    const hit = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, from - ground + 0.5) as { point: THREE.Vector3 } | null
    return hit ? Math.max(hit.point.y, ground) : ground
  }

  /** 挪到哪儿坐：在墨猪擂台里就挪到最近的边上（朝场里），不然原地坐下（朝原来的方向） */
  private seatSpot(r: Residue): { pos: THREE.Vector3; yaw: number } {
    const p = r.pos
    const inArena = p.x > ARENA.x0 - 4 && p.x < ARENA.x1 + 4 && p.z > ARENA.z0 - 4 && p.z < ARENA.z1 + 4
    if (!inArena) return { pos: p.clone(), yaw: r.yaw }
    const cx = (ARENA.x0 + ARENA.x1) / 2
    const cz = (ARENA.z0 + ARENA.z1) / 2
    const d = [p.x - ARENA.x0, ARENA.x1 - p.x, p.z - ARENA.z0, ARENA.z1 - p.z]
    const k = d.indexOf(Math.min(...d))
    const out = p.clone()
    if (k === 0) out.x = ARENA.x0 + EDGE_IN
    else if (k === 1) out.x = ARENA.x1 - EDGE_IN
    else if (k === 2) out.z = ARENA.z0 + EDGE_IN
    else out.z = ARENA.z1 - EDGE_IN
    // 好几个倒在同一处：顺着这条边一左一右让开，不叠在一起
    const alongX = k >= 2
    const base = alongX ? out.x : out.z
    const lo = (alongX ? ARENA.x0 : ARENA.z0) + EDGE_IN
    const hi = (alongX ? ARENA.x1 : ARENA.z1) - EDGE_IN
    for (let n = 0; n < 24; n++) {
      const off = n === 0 ? 0 : Math.ceil(n / 2) * SEAT_GAP * (n % 2 ? 1 : -1)
      const v = Math.min(hi, Math.max(lo, base + off))
      if (alongX) out.x = v
      else out.z = v
      if (!this.taken.some((q) => (q.x - out.x) ** 2 + (q.z - out.z) ** 2 < SEAT_GAP * SEAT_GAP * 0.8)) break
    }
    this.taken.push(out.clone())
    // 挪过去了：落到那里的地面上（不是倒下那处的高度）：地形，或者那里搭的台面（碰撞体，从齐胸高往下找）
    out.y = this.groundAt(out.x, out.z, p.y)
    // 朝场心（模型的脸朝 -z：rotation.y = yaw 时面朝 (-sin, -cos)）
    const yaw = Math.atan2(-(cx - out.x), -(cz - out.z))
    return { pos: out, yaw }
  }

  update(dt: number): void {
    for (const gh of this.ghosts) {
      if (!gh || !gh.root.visible) continue
      gh.t += dt
      const k = gh.t / gh.life
      gh.mat.uniforms.uErase.value = Math.min(1, Math.max(0, (k - 0.15) / 0.85))
      if (k >= 1) gh.root.visible = false
    }
    for (const r of this.list) {
      const u = r.mat.uniforms
      if (r.stage === 'inking') {
        if (r.delay > 0) {
          r.delay -= dt
          continue
        }
        r.t += dt
        u.uInked.value = Math.min(1, r.t / 1.2)
        if (r.t > 1.8) {
          r.stage = 'leaving'
          r.t = 0
        }
      } else if (r.stage === 'leaving') {
        r.t += dt
        u.uErase.value = Math.min(1, r.t / 0.6)
        if (r.t > 0.7) {
          const s = this.seatSpot(r)
          r.bones.set(this.seated())
          _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw)
          s.pos.y -= this.seatLift
          _m.compose(s.pos, _q, _s)
          // 袍摆是留下那一刻的样子，坐下以后对不上：收起来
          if (r.cloth) r.cloth.visible = false
          r.root.matrix.copy(_m)
          r.root.matrixWorldNeedsUpdate = true
          r.stage = 'arriving'
          r.t = 0
        }
      } else if (r.stage === 'arriving') {
        r.t += dt
        u.uErase.value = Math.max(0, 1 - r.t / 0.8)
        if (r.t > 0.8) {
          u.uErase.value = 0
          r.stage = 'seated'
        }
      }
    }
  }
}
