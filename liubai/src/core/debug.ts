// 调试与自动化接口：挂在 window.__lb 上，供 tools/ 下的截图、试玩脚本使用，
// 也可以在浏览器控制台里直接调用。
//
// 启动参数（URL 查询串）：
//   harness=1        由脚本驱动：不跑实时循环，用 __lb.advance(秒) 推进；同时跳过开场、不读写存档
//   skipIntro=1      跳过开场
//   nosave=1         不读写存档
//   noui=1           不显示界面
//   t=0.5            时刻（0 子夜，0.25 日出，0.5 正午，0.75 日落）
//   pig=all | green,blue,...   直接拥有这些颜料
//   weather=clear|mist|rain|breeze
//   pos=x,z 或 x,y,z  主角位置（只给 x,z 时落在地面上）
//   cam=yaw,pitch,dist 跟随相机的角度（弧度）与距离
//   free=x,y,z,tx,ty,tz[,fov]  自由相机：位置与注视点

import * as THREE from 'three'
import type { Button } from './input'
import type { GameImpl } from './game'
import { installDebugExt } from './debug-ext'
import { PIGMENT_ORDER, type CarryPose, type Interactable, type MoveState, type PigmentId, type WeatherKind } from './types'

export interface DebugApi {
  ready: boolean
  game: GameImpl
  /** 推进模拟若干秒（每步 1/60 秒），最后渲染一帧。返回状态快照。 */
  advance(seconds: number, stepHz?: number): ReturnType<DebugApi['state']>
  render(): void
  state(): {
    time: number
    frame: number
    pos: [number, number, number]
    vel: [number, number, number]
    yaw: number
    move: string
    grounded: boolean
    stamina: number
    staminaMax: number
    glide: number
    waterDepth: number
    pigments: string[]
    timeOfDay: number
    weather: string
    fps: number
    failed: string[]
    drawCalls: number
    triangles: number
  }
  teleport(x: number, z: number, y?: number, yaw?: number): void
  setCam(yaw: number, pitch?: number, distance?: number): void
  /** 自由相机：脱离主角。传 null 交还。 */
  freeCam(pos: [number, number, number] | null, target?: [number, number, number], fov?: number): void
  setTime(t: number): void
  setTimeScale(s: number): void
  setWeather(kind: WeatherKind): void
  grant(id: PigmentId | 'all', immediate?: boolean): void
  /** 按住/松开一个虚拟按键（down 默认 true） */
  hold(button: Button, down?: boolean): void
  /** 设置虚拟摇杆：x 右，y 前 */
  move(x: number, y: number): void
  /** 这一步转动视角（弧度），只生效一步 */
  look(dx: number, dy: number): void
  heightAt(x: number, z: number): number
  hud(visible: boolean): void
  /** 冻结/解冻主角的移动控制器 */
  freeze(frozen: boolean): void
  /**
   * 直接改主角状态来摆姿势（通常先 freeze(true)）。数字、布尔、字符串字段直接赋值；
   * 向量字段传数组，例如 { move: 'climb', climbNormal: [0, 0, 1], glide: 1 }。
   */
  pose(patch: Record<string, unknown>): void
  /**
   * 测试用：往碰撞世界里追加几个盒子（墙、台阶、细柱、悬挑……），并画出来。之后重建整个碰撞 BVH。
   * 每项：pos = 盒子中心，size = 宽高深，rot = 欧拉角（弧度，XYZ 顺序，可省略）。
   */
  addTestBoxes(
    boxes: { pos: [number, number, number]; size: [number, number, number]; rot?: [number, number, number] }[],
    visible?: boolean,
  ): Promise<void>
}

declare global {
  interface Window {
    __lb: DebugApi
  }
}

export function installDebug(game: GameImpl): DebugApi {
  const q = new URLSearchParams(location.search)
  const v3 = (a: [number, number, number]) => new THREE.Vector3(a[0], a[1], a[2])

  const api: DebugApi = {
    ready: false,
    game,
    advance(seconds, stepHz = 60) {
      const dt = 1 / stepHz
      const n = Math.max(1, Math.round(seconds * stepHz))
      for (let i = 0; i < n; i++) {
        game.step(dt)
        // 一次性的视角输入只生效一步
        game.input.virtual.lookX = 0
        game.input.virtual.lookY = 0
      }
      game.render()
      return api.state()
    },
    render() {
      game.render()
    },
    state() {
      const s = game.player?.state
      const info = game.renderer.info.render
      return {
        time: game.time,
        frame: game.frame,
        pos: s ? [s.position.x, s.position.y, s.position.z] : [0, 0, 0],
        vel: s ? [s.velocity.x, s.velocity.y, s.velocity.z] : [0, 0, 0],
        yaw: s?.yaw ?? 0,
        move: s?.move ?? 'none',
        grounded: s?.grounded ?? false,
        stamina: s?.stamina ?? 0,
        staminaMax: s?.staminaMax ?? 0,
        glide: s?.glide ?? 0,
        waterDepth: s?.waterDepth ?? 0,
        pigments: PIGMENT_ORDER.filter((id) => game.pigments?.has(id)),
        timeOfDay: game.env?.timeOfDay ?? 0,
        weather: game.env?.weather ?? 'none',
        fps: game.perf.fps,
        failed: [...game.failed],
        drawCalls: info.calls,
        triangles: info.triangles,
      }
    },
    teleport(x, z, y, yaw) {
      const h = y ?? game.world.heightAt(x, z) + 0.3
      game.player.teleport(new THREE.Vector3(x, h, z), yaw)
    },
    setCam(yaw, pitch, distance) {
      const rig = game.player.rig
      rig.yaw = yaw
      if (pitch !== undefined) rig.pitch = pitch
      if (distance !== undefined) rig.distance = distance
      rig.snap()
    },
    freeCam(pos, target, fov) {
      if (!pos) {
        game.player.rig.override(null)
        return
      }
      game.player.rig.override({ pos: v3(pos), target: v3(target ?? [0, 0, 0]), fov })
    },
    setTime(t) {
      game.env.setTime(t)
    },
    setTimeScale(s) {
      game.env.timeScale = s
    },
    setWeather(kind) {
      game.env.setWeather(kind, true)
    },
    grant(id, immediate = true) {
      const ids = id === 'all' ? PIGMENT_ORDER : [id]
      for (const p of ids) {
        const site = game.world.layout.pigments.find((s) => s.id === p)
        const at = immediate || !game.player ? (site?.pos ?? new THREE.Vector3()) : game.player.state.position
        game.pigments.grant(p, at.clone(), immediate)
      }
    },
    hold(button, down = true) {
      if (down) game.input.virtual.buttons.add(button)
      else game.input.virtual.buttons.delete(button)
    },
    move(x, y) {
      game.input.virtual.moveX = x
      game.input.virtual.moveY = y
    },
    look(dx, dy) {
      game.input.virtual.lookX = dx
      game.input.virtual.lookY = dy
    },
    heightAt(x, z) {
      return game.world.heightAt(x, z)
    },
    hud(visible) {
      game.ui?.setHudVisible(visible)
    },
    freeze(frozen) {
      game.player.frozen = frozen
    },
    pose(patch) {
      const st = game.player.state as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(patch)) {
        const cur = st[k] as { fromArray?: (a: number[]) => unknown } | undefined
        if (Array.isArray(v) && cur && typeof cur.fromArray === 'function') cur.fromArray(v as number[])
        else st[k] = v
      }
    },
    async addTestBoxes(boxes, visible = true) {
      const { MeshBVH } = await import('three-mesh-bvh')
      const { makePaintMaterial } = await import('../render/materials')
      const old = game.world.collider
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
      const mat = visible
        ? makePaintMaterial({
            name: 'test-box',
            id: 150,
            fragment: 'void paint(inout vec3 col, inout float line, vec3 N) { col = inkWash(mix(0.5, 0.8, softLight(N))); }',
          })
        : null
      for (const b of boxes) {
        const geo = new THREE.BoxGeometry(b.size[0], b.size[1], b.size[2])
        const r = b.rot ?? [0, 0, 0]
        m.compose(v3(b.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2])), new THREE.Vector3(1, 1, 1))
        const gp = geo.getAttribute('position')
        for (let i = 0; i < gp.count; i++) {
          p.fromBufferAttribute(gp, i).applyMatrix4(m)
          positions.set([p.x, p.y, p.z], (vo + i) * 3)
        }
        const gi = geo.index!
        for (let i = 0; i < gi.count; i++) indices[io + i] = gi.getX(i) + vo
        vo += gp.count
        io += gi.count
        if (mat) {
          const mesh = new THREE.Mesh(geo, mat)
          mesh.applyMatrix4(m)
          mesh.name = 'test-box'
          game.scene.add(mesh)
        }
      }
      const merged = new THREE.BufferGeometry()
      merged.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      merged.setIndex(new THREE.BufferAttribute(indices, 1))
      game.world.collider = new MeshBVH(merged)
    },
  }
  window.__lb = api
  // 各模块自己加的调试函数（lb.spawn / lb.combat / …），见 core/debug-ext.ts
  installDebugExt(api, game)

  /** 所有系统初始化完之后，应用 URL 里的启动参数 */
  const applyParams = () => {
    const nums = (k: string) =>
      (q.get(k) ?? '')
        .split(',')
        .map(Number)
        .filter((n) => Number.isFinite(n))
    if (q.has('t')) api.setTime(Number(q.get('t')))
    if (q.has('weather')) api.setWeather(q.get('weather') as WeatherKind)
    if (q.has('pig')) {
      const v = q.get('pig')!
      if (v === 'all') api.grant('all')
      else for (const id of v.split(',')) if ((PIGMENT_ORDER as readonly string[]).includes(id)) api.grant(id as PigmentId)
    }
    if (q.has('pos')) {
      const p = nums('pos')
      if (p.length === 2) api.teleport(p[0], p[1])
      else if (p.length >= 3) api.teleport(p[0], p[2], p[1])
    }
    if (q.has('cam')) {
      const c = nums('cam')
      api.setCam(c[0] ?? 0, c[1], c[2])
    }
    if (q.has('free')) {
      const f = nums('free')
      if (f.length >= 6) api.freeCam([f[0], f[1], f[2]], [f[3], f[4], f[5]], f[6])
    }
  }
  ;(api as DebugApi & { applyParams: () => void }).applyParams = applyParams
  installInteractDebug(api, game)
  return api
}

// ───────────────────────────── 交互、骑乘 ─────────────────────────────

export interface DebugInteract {
  /** 登记了的可交互物（离主角多远、够不够得着、when() 怎么说）、此刻选中的、busy */
  interact(): {
    picked: string | null
    busy: boolean
    items: { id: string; label: string; priority: number; radius: number; pos: [number, number, number]; dist: number; when: boolean }[]
  }
  /** 就像在它跟前按了 E：够不着就先传送到它旁边。只看 when()，不看控制、状态、优先级 */
  act(id: string): { ok: boolean; reason?: string; teleported: boolean }
  /** 骑乘：脚底位置与朝向（再调就是挪过去）；传 null 放下 */
  carry(pos: [number, number, number] | null, yaw?: number, move?: MoveState): void
  /** 测试用：登记一个可交互物；按下时把它的 id 记进 lb.acted */
  addInteract(spec: { id: string; pos: [number, number, number]; radius?: number; label?: string; priority?: number }): void
  removeInteract(id: string): void
  acted: string[]
}

function installInteractDebug(api: DebugApi, game: GameImpl): void {
  const v3 = (a: [number, number, number]) => new THREE.Vector3(a[0], a[1], a[2])
  const testRemovers = new Map<string, () => void>()
  let carryPose: CarryPose | null = null
  const posOf = (it: Interactable) => (typeof it.pos === 'function' ? it.pos() : it.pos)
  const ext: DebugInteract = {
    acted: [],
    interact() {
      const ia = game.interact
      const feet = game.player.state.position
      return {
        picked: ia?.picked?.id ?? null,
        busy: !!ia?.busy,
        items: (ia?.list() ?? []).map((it) => {
          const p = posOf(it)
          return {
            id: it.id,
            label: it.label,
            priority: it.priority ?? 0,
            radius: it.radius,
            pos: [p.x, p.y, p.z],
            dist: p.distanceTo(feet),
            when: it.when ? it.when() : true,
          }
        }),
      }
    },
    act(id) {
      const it = game.interact?.list().find((o) => o.id === id)
      if (!it) return { ok: false, reason: '没有登记', teleported: false }
      const p = posOf(it)
      const s = game.player.state
      let teleported = false
      if (p.distanceTo(s.position) >= it.radius) {
        // 站到它跟前：从它往主角现在的方向退一点（半个够得着的距离，最多一米）
        const dx = s.position.x - p.x
        const dz = s.position.z - p.z
        const l = Math.hypot(dx, dz)
        const off = Math.min(1, it.radius * 0.5)
        const x = p.x + (l > 1e-3 ? (dx / l) * off : 0)
        const z = p.z + (l > 1e-3 ? (dz / l) * off : off)
        const y = Math.max(p.y, game.world.heightAt(x, z)) + 0.3
        game.player.teleport(new THREE.Vector3(x, y, z), Math.atan2(x - p.x, z - p.z))
        teleported = true
      }
      if (it.when && !it.when()) return { ok: false, reason: 'when() 不许', teleported }
      game.events.emit('interact:act', { id: it.id })
      it.act()
      return { ok: true, teleported }
    },
    carry(pos, yaw, move) {
      if (!pos) {
        carryPose = null
        game.player.carry(null)
        return
      }
      if (!carryPose || !game.player.carrying) carryPose = { pos: v3(pos), yaw: yaw ?? game.player.state.yaw, move }
      else {
        carryPose.pos.set(pos[0], pos[1], pos[2])
        if (yaw !== undefined) carryPose.yaw = yaw
        carryPose.move = move
      }
      game.player.carry(carryPose)
    },
    addInteract(spec) {
      const ia = game.interact
      if (!ia) return
      testRemovers.get(spec.id)?.()
      const rm = ia.add({
        id: spec.id,
        pos: v3(spec.pos),
        radius: spec.radius ?? 2,
        label: spec.label ?? spec.id,
        priority: spec.priority,
        act: () => ext.acted.push(spec.id),
      })
      testRemovers.set(spec.id, rm)
    },
    removeInteract(id) {
      testRemovers.get(id)?.()
      testRemovers.delete(id)
    },
  }
  Object.assign(api, ext)
}
