// 孤舟：湖边野渡口的一条小船。
//
// 没人时它泊在那里，慢慢横过来（野渡无人舟自横）。蹚水走到船边按 E「登舟」，人站到船尾，手里换成那根篙：
//   W 一下一下地撑（约 1.3 秒一篙：入水、撑、起篙），船一涌一涌地走起来，不撑就带着余势滑；
//   S 倒撑刹住；A / D 拨转船头；Shift 用力撑。
//   空格把伞举过头顶当帆（风推着走，A / D 往两边压伞转向），C 收伞；伞收着时按 C 从船边下水。
//   靠岸时按 E「离舟」，迈上岸。船就停在那里，存档记着它在哪儿。
// 第一次上船：镜头升起来，远远地看一条小船浮在一大片湖上，题一行字。
//
// 船是一个二维的运动体：位置、朝向、速度；只在船头船尾水深都够（≥0.35 米）的地方浮着，碰到浅处、岸、桥墩
// 就顺着滑开（自己的胶囊在碰撞体里推一推）。画面上船就是 buildings 网格里那条船：着色器里整块搬过来（BOAT_U）。
// 人由 g.player.carry() 带着；姿势是叠加姿势 pose-boat.ts；篙跟着手：每帧按两只手的世界位置摆。

import * as THREE from 'three'
import { angleDelta, clamp, damp, lerp, smoothstep } from '../core/math'
import type { BoatApi, CarryPose, Game, System } from '../core/types'
import { waterInfo } from '../env/water'
import { boatPose, type BoatPoseIn } from '../player/avatar/pose-boat'
import { DIM, J } from '../player/avatar/consts'
import { Queries } from '../player/controller'
import { TUNE } from '../player/state'
import { BOAT_U, boatSpot } from '../props/buildings'
import { BOAT_PUSH } from '../props/cover'
import { isUiExt } from '../ui/index'
import { LAKE_LEVEL } from '../world/heightfield'
import { Cues, type Scene } from './scene'
import { lifeBias } from '../env/fx/life'

// ───────────────────────────── 尺寸与手感 ─────────────────────────────

/** 人站的地方（船本地坐标：x 右、y 上、z 船头）：船尾舱板上 */
const STAND_Z = -1.45
const STAND_Y = 0.03
/** 船在水上的高度（船心离水面）：人站上去再沉一点 */
const FLOAT_Y = 0.04
const LOADED = 0.035
/** 船头、船尾探水深的点（本地 z） */
const PROBE = [2.0, 0, -2.0]
/** 三个碰撞胶囊的半径（船头、船腰、船尾） */
const PROBE_R = [0.42, 0.62, 0.42]
/** 能浮的水深（米）；推开时多推一点，免得卡在门槛上 */
const MIN_DEPTH = 0.35
const FIX_DEPTH = 0.38

/** 一篙的时长（秒）；用力撑时快一点、推得狠一点 */
const STROKE_T = 1.3
const STROKE_T_HARD = 1.12
const PUSH_A = 3.55
const HARD_K = 1.3
/** 水的阻力：线性 + 平方（3.5 米/秒时约 1 米/秒²，所以停了篙还能滑好几秒） */
const DRAG1 = 0.1
const DRAG2 = 0.06
/** 横着走的阻力（船底的龙骨） */
const LAT_K = 2.6
/** 拨转船头的角速度（弧度/秒） */
const TURN = 0.55
/** 倒撑：刹车的减速度，往后退的最大速度 */
const BRAKE_A = 2.2
const BACK_SPEED = 0.9
/** 伞帆：转向的角速度、往两边压伞的最大角度（画面上人的倾斜） */
const SAIL_TURN = 0.42

/** 船进不去的地方：峡口的急流、矿点跟前（研色不在船上开始） */
const GORGE = { x: 250, z: 113, r: 44 }
const SITE_R = 4.8

/** 离岸多近算靠岸（船尾到岸上能落脚的地方，米） */
const LAND_REACH = 3.0
/** 上船、下船的那一步（秒） */
const STEP_T = 0.55

const FLIP = new THREE.Matrix4().makeScale(1, 1, -1)

const _v = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _m = new THREE.Matrix4()
const _m2 = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _hl = new THREE.Vector3()
const _hu = new THREE.Vector3()
const _w = new THREE.Vector3()

type Mode = BoatApi['mode']

/** 船的局部 → 世界：Ry(yaw)·翻转 z（船头朝 -sin、-cos）·船头抬起·右舷下沉，再平移 */
function boatFrame(out: THREE.Matrix4, x: number, y: number, z: number, yaw: number, pitch: number, roll: number): THREE.Matrix4 {
  out.makeRotationY(yaw).multiply(FLIP)
  out.multiply(_m2.makeRotationX(-pitch))
  out.multiply(_m2.makeRotationZ(-roll))
  out.setPosition(x, y, z)
  return out
}

/** 一点在船身横截面上的半宽（本地 z 处） */
function halfWidth(z: number): number {
  const t = clamp(z / 4.6 + 0.5, 0, 1)
  return 0.62 * Math.pow(Math.sin(Math.PI * t), 0.6)
}

export default function createBoat(g: Game): System {
  const spot = boatSpot()
  // —— 船的状态 ——
  const pos = new THREE.Vector3()
  let yaw = 0
  const vel = new THREE.Vector2()
  let yawRate = 0
  let mode: Mode = 'empty'
  // 起伏、俯仰、横摇：三个弹簧
  const heave = { x: 0, v: 0 }
  const pitch = { x: 0, v: 0 }
  const roll = { x: 0, v: 0 }
  let accelU = 0
  // 撑篙
  let strokeU = 0
  let stroking = false
  let hard = false
  let braking = false
  // 伞帆
  let sailUp = false
  let sailT = 0
  let lean = 0
  let gustPrev = 0
  // 上下船的那一步
  let stepT = 0
  const stepFrom = new THREE.Vector3()
  const stepTo = new THREE.Vector3()
  let stepWater = false
  let firstPending = false
  let myScene = false
  // 篙
  const poleTip = new THREE.Vector3()
  let poleDepth = -1
  let poleInHand = false
  let poleBack = 0
  /** 上一帧篙尖在水下多深（判断刚入水） */
  let lastDepth = -1
  // 输入（update 里读，物理步里用）
  let inX = 0
  let inY = 0
  let inHard = false
  // 杂项
  let whisperAt = -1e9
  let lapT = 1
  let saveT = 0
  let landT = 0
  let landOk = false
  const landSpot = new THREE.Vector3()
  let looked = 99
  let camDist = 0
  let promptOn = false

  const M = new THREE.Matrix4()
  const M0inv = new THREE.Matrix4()
  const bow = new THREE.Vector3()
  const stern = new THREE.Vector3()
  const pose: CarryPose = { pos: new THREE.Vector3(), yaw: 0, move: 'still' }
  const poseIn: BoatPoseIn = { on: false, u: 0, stroking: false, hard: false, brake: false, sail: false, lean: 0, roll: 0 }
  const avatarPose = boatPose(poseIn)
  const q = new Queries()
  const probe = new THREE.Vector3()

  const ui = () => (isUiExt(g.ui) ? g.ui : null)
  const level = () => LAKE_LEVEL
  const depthAt = (x: number, z: number) => {
    const lv = g.world.waterLevelAt(x, z)
    if (lv !== LAKE_LEVEL) return -1
    return lv - g.world.heightAt(x, z)
  }
  const aboard = () => mode !== 'empty'
  // 自己记下的提示（ui/hints.ts 存档时会把 save.hints 整个换成它认得的那些：每帧补回去）
  const known = new Set<string>()
  const keepHints = () => {
    const h = (g.save.data.hints ??= [])
    for (const id of h) if (id.startsWith('boat')) known.add(id)
    for (const id of known) if (!h.includes(id)) h.push(id)
  }
  const hint = (id: string) => known.has(id) || (g.save.data.hints?.includes(id) ?? false)
  const learn = (id: string) => {
    known.add(id)
    keepHints()
  }

  /** 船本地一点 → 世界（用此刻的矩阵） */
  const toWorld = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).applyMatrix4(M)

  function updateFrame(): void {
    const y = level() + FLOAT_Y + heave.x
    boatFrame(M, pos.x, y, pos.z, yaw, pitch.x, roll.x)
    toWorld(0, 0, PROBE[0] + 0.05, bow)
    toWorld(0, 0, PROBE[2] - 0.05, stern)
    bow.y = stern.y = level()
  }

  // ───────────────────────────── 存档 ─────────────────────────────

  function writeSave(onBoard: boolean): void {
    g.save.data.boat = { x: Math.round(pos.x * 100) / 100, z: Math.round(pos.z * 100) / 100, yaw: Math.round(yaw * 1000) / 1000, aboard: onBoard || undefined }
  }

  /** 这里能不能停船：船头、船尾水深都够 */
  function floats(x: number, z: number, y: number): boolean {
    const fx = -Math.sin(y)
    const fz = -Math.cos(y)
    return depthAt(x + fx * PROBE[0], z + fz * PROBE[0]) >= MIN_DEPTH && depthAt(x + fx * PROBE[2], z + fz * PROBE[2]) >= MIN_DEPTH
  }

  /** 岸上一处能站人的地方：从 from 往外一圈圈找，最近的先。找到写进 out */
  function findLand(from: THREE.Vector3, maxR: number, step: number, out: THREE.Vector3, maxDepth = 0.12): boolean {
    const bvh = g.world.collider
    if (!bvh) return false
    q.bvh = bvh
    for (let r = step; r <= maxR + 1e-6; r += step) {
      const n = Math.max(12, Math.round((r * Math.PI * 2) / 0.6))
      let best = -1
      let bestD = Infinity
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2
        const x = from.x + Math.sin(a) * r
        const z = from.z + Math.cos(a) * r
        const h = g.world.heightAt(x, z)
        if (g.world.waterLevelAt(x, z) - h > maxDepth) continue
        // 平一点才站得住
        if (Math.abs(g.world.heightAt(x + 0.4, z) - h) > 0.3 || Math.abs(g.world.heightAt(x, z + 0.4) - h) > 0.3) continue
        if (q.overlaps(x, h + 0.08, z, 0.3, TUNE.height, TUNE.radius - 0.04)) continue
        const d = Math.hypot(x - from.x, z - from.z)
        if (d < bestD) {
          bestD = d
          best = i
          out.set(x, h + 0.05, z)
        }
      }
      if (best >= 0) return true
    }
    return false
  }

  // ───────────────────────────── 上船、下船 ─────────────────────────────

  function canDrive(): boolean {
    const s = g.player.state
    const u = ui()
    if (!s.control || g.paused) return false
    if (u && (u.cinematic || u.overlayOpen || u.title.visible)) return false
    return true
  }

  function board(): boolean {
    if (mode !== 'empty' || g.player.carrying) return false
    const s = g.player.state
    mode = 'board'
    stepT = 0
    stepFrom.copy(s.position)
    stroking = false
    strokeU = 0
    sailUp = false
    poseIn.on = true
    pose.yaw = s.yaw
    pose.pos.copy(s.position)
    pose.move = 'still'
    g.player.carry(pose)
    camDist = g.player.rig.distance
    firstPending = !hint('boat1')
    g.audio?.play('boat.creak', { pos: pos.clone(), volume: 0.8 })
    g.events.emit('boat:board', {})
    return true
  }

  /** 下船：上岸（toLand）或者从船边下到水里 */
  function leave(toLand: boolean): boolean {
    if (mode !== 'pole' && mode !== 'sail') return false
    if (toLand && !landOk) return false
    lowerSail(true)
    mode = 'leave'
    stepT = 0
    stepFrom.copy(pose.pos)
    stepWater = !toLand
    if (toLand) stepTo.copy(landSpot)
    else {
      // 从船尾往左舷外迈下去
      toWorld(-halfWidth(STAND_Z) - 0.55, 0, STAND_Z + 0.3, stepTo)
      stepTo.y = level() - 0.5
    }
    poseIn.on = false
    stroking = false
    return true
  }

  /** 下船收尾（迈完那一步，或者被别的事打断：传送、落水重来、过场） */
  function finishLeave(carried: boolean): void {
    if (mode === 'empty') return
    const wasFirst = firstPending
    mode = 'empty'
    poseIn.on = false
    stroking = false
    braking = false
    lowerSail(true)
    firstPending = false
    if (wasFirst) learn('boat1')
    const s = g.player.state
    s.glide = 0
    if (carried && g.player.carrying) g.player.carry(null)
    g.player.lookHint(null)
    if (camDist > 0) g.player.rig.distance = camDist
    camDist = 0
    setPrompt(false)
    writeSave(false)
    // 迈上了岸：这就是此刻站的地方（读档时人在这里、船在那里）
    if (carried && !stepWater && s.move !== 'swim') {
      g.save.data.pos = [Math.round(s.position.x * 100) / 100, Math.round((s.position.y + 0.05) * 100) / 100, Math.round(s.position.z * 100) / 100]
      g.save.data.yaw = Math.round(s.yaw * 1000) / 1000
    }
    g.save.commit()
    g.events.emit('boat:leave', {})
  }

  function raiseSail(): void {
    if (mode !== 'pole' || sailUp) return
    sailUp = true
    sailT = 0
    mode = 'sail'
    stroking = false
    g.audio?.play('umbrella.open', { pos: g.player.state.position.clone() })
    g.audio?.play('paper.flap', { pos: g.player.state.position.clone(), volume: 0.7 })
    if (!hint('boat-sail1')) {
      learn('boat-sail1')
      ui()?.whisper('泛若不系之舟', 4.5)
    }
  }

  function lowerSail(quiet = false): void {
    if (!sailUp) return
    sailUp = false
    poleBack = 0
    if (mode === 'sail') mode = 'pole'
    if (!quiet) g.audio?.play('umbrella.close', { pos: g.player.state.position.clone() })
  }

  // ───────────────────────────── 第一次上船 ─────────────────────────────

  function firstScene(): Scene {
    const c = new Cues()
    // 远远地、高高地：船在画面下方一小点，前面是一大片湖，湖心岛、主峰在远处
    const island = g.world.layout.landmarks.find((l) => l.id === 'lake-pavilion')?.pos ?? new THREE.Vector3(-34, 3, 50)
    const peak = g.world.layout.landmarks.find((l) => l.kind === 'peak')?.pos ?? new THREE.Vector3(55, 200, -304)
    const toI = _v.set(island.x - pos.x, 0, island.z - pos.z).normalize()
    const toP = _v2.set(peak.x - pos.x, 0, peak.z - pos.z).normalize()
    const look = toI.clone().lerp(toP, 0.35).normalize()
    const side = new THREE.Vector3(-look.z, 0, look.x)
    const view = {
      pos: new THREE.Vector3(pos.x, level(), pos.z).addScaledVector(look, -30).addScaledVector(side, 9).add(new THREE.Vector3(0, 21, 0)),
      target: new THREE.Vector3(pos.x, level(), pos.z).addScaledVector(look, 46).add(new THREE.Vector3(0, 3, 0)),
      fov: 46,
    }
    let t = 0
    let done = false
    c.at(0, () => g.player.rig.override(view, 2.0))
    c.at(0.9, () => ui()?.inscribe('舟上有人了。', 2.8, 'right'))
    c.at(0, () => learn('boat1'), true)
    return {
      name: 'boat',
      skippable: true,
      update(dt) {
        if (done) return true
        t += dt
        c.update(dt)
        if (t >= 3.1) {
          done = true
          c.flushMust()
          return true
        }
        return false
      },
      finish() {
        if (done) return
        done = true
        c.flushMust()
      },
    }
  }

  function playFirst(): void {
    const ia = g.interact
    if (!ia || ia.busy) return
    myScene = true
    void ia.play(firstScene()).then(() => {
      myScene = false
    })
  }

  // ───────────────────────────── 提示 ─────────────────────────────

  /** 游在船边时的「登舟」提示（这时 interact 不挑东西——人在游泳；所以自己出提示、自己接 E） */
  function setPrompt(on: boolean): void {
    if (on === promptOn) return
    promptOn = on
    g.ui?.prompt(on ? '登舟' : null)
  }

  // ───────────────────────────── 物理 ─────────────────────────────

  const spring = (s: { x: number; v: number }, target: number, w: number, z: number, h: number) => {
    s.v += (w * w * (target - s.x) - 2 * z * w * s.v) * h
    s.x += s.v * h
  }

  /** 把一处偏移 c（世界 xz）作用在船上：船腰的点只平移；船头船尾的点一半平移、一半转 */
  function applyFix(cx: number, cz: number, zl: number): void {
    const k = zl === 0 ? 1 : 0.5
    pos.x += cx * k
    pos.z += cz * k
    if (zl !== 0) {
      // 船头（本地 z = zl）随 yaw 的位移方向 = (-cos yaw, sin yaw)·zl
      yaw += (0.5 * (cx * -Math.cos(yaw) + cz * Math.sin(yaw))) / zl
    }
    const l = Math.hypot(cx, cz)
    if (l > 1e-5) {
      const nx = cx / l
      const nz = cz / l
      const vn = vel.x * nx + vel.y * nz
      if (vn < 0) {
        vel.x -= nx * vn * 1.15
        vel.y -= nz * vn * 1.15
        bump = Math.max(bump, -vn)
      }
    }
  }
  let bump = 0

  /** 浅处、岸、桥墩、湖界、峡口、矿点：推开 */
  function constrain(): void {
    const bvh = g.world.collider
    if (bvh) q.bvh = bvh
    const R = g.world.layout.playRadius - 10
    for (let pass = 0; pass < 6; pass++) {
      let any = false
      for (let i = 0; i < PROBE.length; i++) {
        const zl = PROBE[i]
        const fx = -Math.sin(yaw)
        const fz = -Math.cos(yaw)
        const px = pos.x + fx * zl
        const pz = pos.z + fz * zl
        let cx = 0
        let cz = 0
        // 水深：往深的那边推（深度的梯度 = 地面高度梯度的反方向）
        const d = depthAt(px, pz)
        if (d < FIX_DEPTH) {
          const e = 0.6
          let gx = depthAt(px + e, pz) - depthAt(px - e, pz)
          let gz = depthAt(px, pz + e) - depthAt(px, pz - e)
          let gl = Math.hypot(gx, gz) / (2 * e)
          if (gl < 0.02) {
            // 平平的浅滩：往离岸远的那边
            gx = waterInfo.shoreDist(px + 1, pz) - waterInfo.shoreDist(px - 1, pz)
            gz = waterInfo.shoreDist(px, pz + 1) - waterInfo.shoreDist(px, pz - 1)
            gl = 0.2
          }
          const len = Math.hypot(gx, gz) || 1
          const need = Math.min(0.4, (FIX_DEPTH - Math.max(d, -1)) / Math.max(gl, 0.05))
          cx += (gx / len) * need
          cz += (gz / len) * need
        }
        // 湖界、峡口、矿点
        const r0 = Math.hypot(px, pz)
        if (r0 > R) {
          cx -= (px / r0) * (r0 - R)
          cz -= (pz / r0) * (r0 - R)
        }
        const circle = (x: number, z: number, r: number) => {
          const dx = px - x
          const dz = pz - z
          const l = Math.hypot(dx, dz)
          if (l < r && l > 1e-4) {
            cx += (dx / l) * (r - l)
            cz += (dz / l) * (r - l)
          }
        }
        circle(GORGE.x, GORGE.z, GORGE.r)
        for (const site of g.world.layout.pigments) circle(site.pos.x, site.pos.z, SITE_R)
        // 碰撞体（桥墩、礁石、陡岸）：一根竖着的胶囊，只做水平推出
        if (bvh) {
          probe.set(px + cx, level() - 0.3, pz + cz)
          const ox = probe.x
          const oz = probe.z
          q.capsule(probe, 0, 1.05, PROBE_R[i], true, null)
          cx += probe.x - ox
          cz += probe.z - oz
        }
        if (Math.abs(cx) + Math.abs(cz) > 1e-4) {
          applyFix(cx, cz, zl)
          any = true
        }
      }
      if (!any) break
    }
  }

  function physics(h: number): void {
    const t = g.time
    const s0 = Math.sin(yaw)
    const c0 = Math.cos(yaw)
    // 船头方向 f = (-sin, -cos)，右舷 r = (cos, -sin)
    let u = -vel.x * s0 - vel.y * c0
    let v = vel.x * c0 - vel.y * s0
    let aU = 0
    let turnT = 0
    const drive = (mode === 'pole' || mode === 'sail') && canDrive()

    if (mode === 'pole') {
      const want = drive && inY > 0.3
      const back = drive && inY < -0.3
      if (stroking) {
        const T = hard ? STROKE_T_HARD : STROKE_T
        const prev = strokeU
        strokeU += h / T
        if (prev < 0.15 && strokeU >= 0.15) pushStart()
        if (strokeU >= 1) {
          if (want) {
            strokeU -= 1
            hard = inHard
            plant()
          } else {
            strokeU = 0
            stroking = false
          }
        }
        if (stroking && strokeU > 0.12 && strokeU < 0.6) aU += PUSH_A * (hard ? HARD_K : 1) * Math.sin((Math.PI * (strokeU - 0.12)) / 0.48)
      } else if (want) {
        stroking = true
        strokeU = 0
        hard = inHard
        plant()
      }
      braking = back && !stroking
      if (braking) {
        if (u > 0.1) aU -= BRAKE_A
        else if (u > -BACK_SPEED) aU -= 0.9
      }
      turnT = drive ? -inX * TURN : 0
    } else if (mode === 'sail') {
      // 伞兜着风：顺风最快，横风也走，逆风只剩一点（伞是个兜风的“袋子”，船底的龙骨把它变成往前走）
      sailT += h
      const env = g.env
      _w.set(0, 0, 0)
      if (env) env.windAt(_v.set(pos.x, level() + 2.2, pos.z), _w)
      const ws = Math.hypot(_w.x, _w.z)
      const fx = -s0
      const fz = -c0
      const along = ws > 1e-4 ? (_w.x * fx + _w.z * fz) / ws : 0
      const open = smoothstep(0.25, 0.9, sailT)
      const power = (0.62 + 1.1 * clamp(ws / 1.2, 0, 1.5)) * (0.6 + 0.4 * along) * open
      aU += Math.max(0.15, power)
      // 阵风来时“嘭”地一推
      if (ws - gustPrev > 0.09 && open > 0.9) {
        vel.x += fx * 0.25
        vel.y += fz * 0.25
        g.audio?.play('paper.flap', { pos: g.player.state.position.clone(), volume: 0.6 })
      }
      gustPrev = damp(gustPrev, ws, 1.5, h)
      lean = damp(lean, drive ? inX : 0, 3, h)
      turnT = -lean * SAIL_TURN
    } else if (mode === 'empty') {
      // 没人：慢慢横过来——船身顺着岸（离岸远时横着风）
      const sd = waterInfo.shoreDist(pos.x, pos.z)
      let nx = waterInfo.shoreDist(pos.x + 1.5, pos.z) - waterInfo.shoreDist(pos.x - 1.5, pos.z)
      let nz = waterInfo.shoreDist(pos.x, pos.z + 1.5) - waterInfo.shoreDist(pos.x, pos.z - 1.5)
      if (sd > 18 || Math.hypot(nx, nz) < 0.05) {
        const env = g.env
        _w.set(0.7, 0, 0.7)
        if (env) env.windAt(_v.set(pos.x, level() + 1, pos.z), _w)
        nx = _w.x
        nz = _w.z
      }
      const nl = Math.hypot(nx, nz)
      if (nl > 1e-4) {
        // 船身与 n 垂直：船头朝 (n.z, -n.x) 或反过来，取近的那个
        const y1 = Math.atan2(-nz / nl, nx / nl)
        const d1 = angleDelta(yaw, y1)
        const d2 = angleDelta(yaw, y1 + Math.PI)
        const d = Math.abs(d1) < Math.abs(d2) ? d1 : d2
        const calm = 1 - smoothstep(0.3, 1.0, Math.abs(u))
        turnT = clamp(d * 0.16, -0.07, 0.07) * calm
      }
    }

    // —— 积分 ——（人下了船：没人压着、篙也不在水里，船很快就停住，不会自己漂远）
    aU -= DRAG1 * u + DRAG2 * u * Math.abs(u) + (mode === 'empty' ? 0.55 * u : 0)
    const u0 = u
    u += aU * h
    accelU = damp(accelU, (u - u0) / h, 6, h)
    v *= Math.exp(-LAT_K * h)
    yawRate += (turnT - yawRate) * (1 - Math.exp(-(mode === 'empty' ? 1.2 : 3.2) * h))
    yaw += yawRate * h
    const s1 = Math.sin(yaw)
    const c1 = Math.cos(yaw)
    vel.set(-s1 * u + c1 * v, -c1 * u - s1 * v)
    pos.x += vel.x * h
    pos.z += vel.y * h
    bump = 0
    constrain()
    if (bump > 0.5) {
      g.audio?.play('boat.pole', { pos: bow.clone(), volume: clamp(bump / 2, 0.3, 1), pitch: 0.7 })
      roll.v += (Math.random() - 0.5) * 0.06
    }
    if (yaw > Math.PI) yaw -= Math.PI * 2
    else if (yaw < -Math.PI) yaw += Math.PI * 2

    // —— 起伏、俯仰、横摇 ——
    const on = mode !== 'empty'
    const heaveT = 0.028 * Math.sin(t * 1.1) + 0.016 * Math.sin(t * 1.9 + 1.3) - (on ? LOADED : 0)
    const pitchT = 0.007 * Math.sin(t * 0.9 + 0.5) + clamp(accelU, -3, 3) * 0.01 + (on ? 0.018 : 0)
    const rollT = 0.012 * Math.sin(t * 1.3) + clamp(yawRate * u * 0.05, -0.06, 0.06) - lean * 0.05 * (mode === 'sail' ? 1 : 0)
    spring(heave, heaveT, 4.5, 0.35, h)
    spring(pitch, pitchT, 4.0, 0.4, h)
    spring(roll, rollT, 4.2, 0.3, h)
  }

  /** 篙入水 */
  function plant(): void {
    heave.v -= 0.03
  }

  /** 开始撑：船一涌，往篙那边一歪；木头吱呀一声 */
  function pushStart(): void {
    roll.v += hard ? 0.09 : 0.06
    heave.v -= 0.04
    if (Math.random() < 0.45) g.audio?.play('boat.creak', { pos: pos.clone(), volume: 0.7 })
  }

  /** 人跟着船：站在船尾；上下船时走一小段弧 */
  function placeRider(h: number): void {
    toWorld(0, STAND_Y, STAND_Z, _v)
    if (mode === 'board') {
      stepT += h
      const k = smoothstep(0, STEP_T, stepT)
      pose.pos.lerpVectors(stepFrom, _v, k)
      pose.pos.y += Math.sin(Math.PI * k) * 0.35
      pose.yaw = g.player.state.yaw + angleDelta(g.player.state.yaw, yaw) * k
      if (stepT >= STEP_T) {
        mode = 'pole'
        if (firstPending) playFirst()
      }
    } else if (mode === 'leave') {
      stepT += h
      // 迈得远（从船头下）就多走一会儿
      const T = stepWater ? STEP_T * 0.8 : STEP_T + 0.12 * Math.max(0, stepFrom.distanceTo(stepTo) - 1.5)
      const k = smoothstep(0, T, stepT)
      pose.pos.lerpVectors(_v, stepTo, k)
      pose.pos.y += Math.sin(Math.PI * k) * (stepWater ? 0.25 : 0.45)
      // 面朝迈出去的方向
      const want = Math.atan2(-(stepTo.x - _v.x), -(stepTo.z - _v.z))
      pose.yaw = yaw + angleDelta(yaw, want) * smoothstep(0, 0.4, k)
      if (stepT >= T) finishLeave(true)
    } else if (mode === 'pole' || mode === 'sail') {
      pose.pos.copy(_v)
      pose.yaw = yaw
    }
  }

  /** 没人时：游到船里、蹚水撞上船的人被船身挡开 */
  function nudgeSwimmer(): void {
    const s = g.player.state
    const p = s.position
    if (p.y > level() + 0.9 || p.y < level() - 2.2) return
    const dx = p.x - pos.x
    const dz = p.z - pos.z
    const fx = -Math.sin(yaw)
    const fz = -Math.cos(yaw)
    const lz = dx * fx + dz * fz
    if (Math.abs(lz) > 2.35) return
    const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw)
    const edge = halfWidth(lz) + TUNE.radius * 0.9
    if (Math.abs(lx) >= edge) return
    const push = (Math.sign(lx) || 1) * edge - lx
    const rx = Math.cos(yaw)
    const rz = -Math.sin(yaw)
    p.x += rx * push
    p.z += rz * push
    const vn = s.velocity.x * rx + s.velocity.z * rz
    if (vn * Math.sign(push) < 0) {
      s.velocity.x -= rx * vn
      s.velocity.z -= rz * vn
    }
  }

  // ───────────────────────────── 每帧 ─────────────────────────────

  function cameraHelp(dt: number): void {
    const rig = g.player.rig
    if (rig.overriding || myScene) return
    const lk = g.input.look
    if (lk.x !== 0 || lk.y !== 0) looked = 0
    else looked += dt
    // 镜头退远一点、放低：水面宽，船小
    rig.distance = damp(rig.distance, mode === 'sail' ? 11.5 : 10.2, 1.5, dt)
    const idle = smoothstep(1.2, 2.6, looked)
    const sp = Math.hypot(vel.x, vel.y)
    if (idle > 0) {
      rig.pitch = damp(rig.pitch, mode === 'sail' ? -0.16 : -0.1, 0.8 * idle, dt)
      if (sp > 0.4) rig.yaw += angleDelta(rig.yaw, yaw) * (1 - Math.exp(-0.7 * idle * Math.min(1, sp / 2) * dt))
    }
  }

  function updatePole(): void {
    // 篙在手里：撑篙时（举伞时、上下船时搁在船上）
    poleInHand = mode === 'pole' && avatarPose.out.weight > 0.92 && poleBack >= 0.8
    const pm = BOAT_U.uPoleMat.value
    if (!poleInHand || !spot) {
      pm.copy(BOAT_U.uBoatMat.value)
      poleDepth = -1
      return
    }
    // 两只手此刻的位置（最终姿势）：篙从右手下面穿过左手
    g.player.joint(J.HAND_R, _m)
    _hl.set(0, -DIM.palm, 0).applyMatrix4(_m)
    g.player.joint(J.HAND_L, _m)
    _hu.set(0, -DIM.palm, 0).applyMatrix4(_m)
    const d = _v.subVectors(_hu, _hl)
    if (d.lengthSq() < 0.01) d.set(0, 1, 0)
    d.normalize()
    poleTip.copy(_hl).addScaledVector(d, -avatarPose.out.below)
    poleDepth = level() - poleTip.y
    // 造好时的篙：A0 → B0；现在：篙尖 → 顺着 d
    const d0 = _v2.subVectors(spot.poleB, spot.poleA).normalize()
    _q.setFromUnitVectors(d0, d)
    pm.makeTranslation(-spot.poleA.x, -spot.poleA.y, -spot.poleA.z)
    pm.premultiply(_m.makeRotationFromQuaternion(_q))
    pm.premultiply(_m.makeTranslation(poleTip.x, poleTip.y, poleTip.z))
  }

  const api: BoatApi = {
    pos: new THREE.Vector3(),
    get yaw() {
      return yaw
    },
    vel,
    get speed() {
      return -vel.x * Math.sin(yaw) - vel.y * Math.cos(yaw)
    },
    get aboard() {
      return aboard()
    },
    get mode() {
      return mode
    },
    bow,
    stern,
    get stroke() {
      return stroking && poleInHand ? strokeU : -1
    },
    get sail() {
      return sailUp ? smoothstep(0.25, 0.9, sailT) : 0
    },
    poleTip,
    get poleDepth() {
      return poleDepth
    },
    board,
    leave: () => leave(landOk),
    place(x, z, y) {
      if (mode !== 'empty' || !floats(x, z, y)) return false
      pos.set(x, pos.y, z)
      yaw = y
      vel.set(0, 0)
      yawRate = 0
      updateFrame()
      return true
    },
  }

  return {
    name: 'boat',
    init() {
      if (!spot) return
      g.boat = api
      const lb = (window as unknown as { __lb?: Record<string, unknown> }).__lb
      if (lb) lb.boat = api
      boatFrame(M0inv, spot.pos.x, spot.pos.y, spot.pos.z, spot.yaw, 0, 0).invert()
      // 船在哪儿：存档里的，或者野渡口
      pos.copy(spot.pos)
      yaw = spot.yaw
      const sv = g.save.data.boat
      if (sv && Number.isFinite(sv.x + sv.z + sv.yaw) && floats(sv.x, sv.z, sv.yaw)) {
        pos.set(sv.x, spot.pos.y, sv.z)
        yaw = sv.yaw
      }
      updateFrame()
      // 存档时人在船上：人放到离船最近的岸上
      if (sv?.aboard) {
        const at = new THREE.Vector3()
        if (findLand(new THREE.Vector3(pos.x, level(), pos.z), 80, 1.0, at)) {
          const fy = Math.atan2(-(pos.x - at.x), -(pos.z - at.z))
          g.player.teleport(at, fy)
          // 流程读档时也放这儿（不然会回到上船前最后站稳的地方）
          g.save.data.pos = [at.x, at.y, at.z]
          g.save.data.yaw = fy
        }
        writeSave(false)
      }
      g.player.overlay('boat', avatarPose.fn)

      const ia = g.interact
      if (ia) {
        const near = new THREE.Vector3()
        ia.add({
          id: 'boat:board',
          // 船身中线上离人最近的一点：沿着船身哪儿都够得着
          pos: () => {
            const p = g.player.state.position
            const fx = -Math.sin(yaw)
            const fz = -Math.cos(yaw)
            const lz = clamp((p.x - pos.x) * fx + (p.z - pos.z) * fz, -1.9, 1.9)
            return near.set(pos.x + fx * lz, Math.max(level(), p.y), pos.z + fz * lz)
          },
          radius: 1.9,
          label: '登舟',
          priority: 1,
          when: () => mode === 'empty' && !g.player.carrying && g.player.state.position.y < level() + 1.4,
          act: () => {
            board()
          },
        })
        ia.add({
          id: 'boat:leave',
          pos: () => g.player.state.position,
          radius: 1,
          label: '离舟',
          priority: 2,
          when: () => mode === 'pole' && landOk && g.player.carrying,
          act: () => {
            leave(true)
          },
        })
      }
      // 被传送走、落水重来：已经不在船上了
      g.events.on('player:respawn', () => {
        if (aboard()) finishLeave(false)
      })
    },
    update(dt) {
      if (!spot) return
      keepHints()
      const s = g.player.state
      // 被 teleport 放下了（调试、重来）：不在船上了
      if (aboard() && !g.player.carrying) finishLeave(false)
      // 别人的过场（研色、结尾……）：先好好下船（不会在船上开演：矿点跟前船进不去）
      if (aboard() && g.interact?.busy && !myScene) {
        g.player.carry(null)
        finishLeave(false)
      }
      const drive = aboard() && canDrive()
      inX = drive ? g.input.move.x : 0
      inY = drive ? g.input.move.y : 0
      inHard = drive && g.input.down('sprint')
      if (drive && (mode === 'pole' || mode === 'sail')) {
        if (g.input.pressed('jump')) {
          if (mode === 'pole') raiseSail()
        } else if (g.input.pressed('drop')) {
          if (sailUp) lowerSail()
          else leave(false)
        }
      }
      // 伞：举着就是“撑开”（伞的动作、握法由主角模型自己做）；放下后过一会儿篙才回到手里
      if (aboard()) s.glide = sailUp ? 1 : 0
      if (!sailUp) poleBack = Math.min(1, poleBack + dt / 0.9)

      // 靠岸了没有（离舟用）
      // 从船尾或船头迈上去（蹚到浅水里也算上了岸）：取近的那头
      landT -= dt
      if (landT <= 0) {
        landT = 0.25
        landOk = false
        if (mode === 'pole') {
          const a = findLand(stern, LAND_REACH, 0.5, landSpot, 0.25)
          const da = a ? landSpot.distanceTo(stern) : Infinity
          const sx = landSpot.x
          const sy = landSpot.y
          const sz = landSpot.z
          const b = findLand(bow, LAND_REACH, 0.5, landSpot, 0.25)
          const db = b ? landSpot.distanceTo(bow) : Infinity
          if (a && da <= db) landSpot.set(sx, sy, sz)
          landOk = a || b
        }
      }

      // 走近空船：低声念一句
      if (mode === 'empty' && g.time - whisperAt > 180) {
        const d = Math.hypot(s.position.x - pos.x, s.position.z - pos.z)
        if (d < 7 && s.waterDepth > 0.05 && s.control) {
          whisperAt = g.time
          ui()?.whisper('野渡无人舟自横', 4)
        }
      }
      // 游在船边：自己出「登舟」
      if (mode === 'empty' && s.move === 'swim' && s.control && !g.interact?.picked) {
        const fx = -Math.sin(yaw)
        const fz = -Math.cos(yaw)
        const dx = s.position.x - pos.x
        const dz = s.position.z - pos.z
        const lz = Math.abs(dx * fx + dz * fz)
        const lx = Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw))
        const close = lz < 2.6 && lx < 1.9
        setPrompt(close)
        if (close && g.input.pressed('interact')) {
          setPrompt(false)
          board()
        }
      } else if (mode === 'empty') setPrompt(false)

      if (aboard()) {
        cameraHelp(dt)
        saveT -= dt
        if (saveT <= 0) {
          saveT = 1
          writeSave(true)
        }
        // 拍水：走得越快越勤
        lapT -= dt
        const sp = Math.hypot(vel.x, vel.y)
        if (lapT <= 0) {
          lapT = lerp(3.2, 1.1, clamp(sp / 3, 0, 1)) * (0.7 + 0.6 * Math.random())
          g.audio?.play('boat.lap', { pos: bow.clone(), volume: 0.35 + 0.5 * clamp(sp / 3, 0, 1) })
        }
      }
      // 姿势的输入
      poseIn.u = strokeU
      poseIn.stroking = stroking
      poseIn.hard = hard
      poseIn.brake = braking
      poseIn.sail = sailUp
      poseIn.lean = lean
      poseIn.roll = roll.x
      // 鱼：喜欢在船边跳
      lifeBias.near = aboard() ? pos : null
    },
    fixedUpdate(h) {
      if (!spot) return
      physics(h)
      updateFrame()
      placeRider(h)
      if (mode === 'empty') nudgeSwimmer()
    },
    lateUpdate() {
      if (!spot) return
      updateFrame()
      api.pos.set(pos.x, level() + FLOAT_Y + heave.x, pos.z)
      BOAT_U.uBoatMat.value.multiplyMatrices(M, M0inv)
      updatePole()
      // 芦苇：船身两头
      BOAT_PUSH.value.set(bow.x, bow.z, stern.x, stern.z)
      // 篙落下的那一下：笃
      if (poleInHand && poleDepth >= 0 && lastDepth < 0) g.audio?.play('boat.pole', { pos: poleTip.clone(), volume: hard ? 1 : 0.8 })
      lastDepth = poleInHand ? poleDepth : -1
    },
  }
}
