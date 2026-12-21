// 主角系统：把移动控制器、模型、相机组装起来。
//
// 骑乘（carry）：别的系统（船）接过主角的位置时，控制器整个停下，这里每个物理步把它给的位姿抄过来，
// 再在 lateUpdate 里抄一次（它在自己的 update / fixedUpdate 里挪的，这一帧画出来就是准的）。
// 放下时就地站好：卡在东西里就往上、往四周找个容得下胶囊的地方，交回控制器，速度清零。
//
// 招式层（player/action.ts）挂在这里——update 在控制器锁存输入之后、fixedUpdate 在控制器之前、
// lateUpdate 在摆姿势之前；PlayerApi.hurt 交给它，setActionHook 交给控制器。player 是 paced 系统：dt 都乘过 g.pace。

import * as THREE from 'three'
import { angleDelta, damp } from '../core/math'
import type { CarryPose, Game, PlayerApi, System } from '../core/types'
import { U } from '../render/uniforms'
import { createActionDriver } from './action'
import { Avatar } from './avatar'
import { FollowCamera } from './camera'
import { Controller, Queries } from './controller'
import { createPlayerState, TUNE } from './state'

/** 气力上限的封顶（100 起步，五种颜料各 +20） */
const STAMINA_CAP = 200

/** 放下时往上找容身处的高度（米） */
const ROOM_UP = [0.1, 0.25, 0.4, 0.6, 0.85, 1.1, 1.4, 1.7]
/** 再往四周找：半径（米）与高度 */
const ROOM_RING = [0.4, 0.7, 1.0, 1.4, 1.9, 2.5]
const ROOM_RING_UP = [0, 0.4, 0.9]
const ROOM_DIRS = 12

export default function createPlayer(g: Game): System {
  const state = createPlayerState()
  const controller = new Controller(g, state)
  const avatar = new Avatar(g, state)
  const rig = new FollowCamera(g, state)
  const action = createActionDriver(g, state)

  // —— 骑乘 ——
  let carry: CarryPose | null = null
  /** 骑了多久（歇够了回气） */
  let carryT = 0
  const lastPos = new THREE.Vector3()
  const room = new Queries()
  const spot = new THREE.Vector3()

  /** 把骑乘方给的位姿抄到主角身上（每个物理步、以及摆姿势之前） */
  const follow = (c: CarryPose) => {
    const p = c.pos
    if (Number.isFinite(p.x + p.y + p.z)) state.position.copy(p)
    if (Number.isFinite(c.yaw)) {
      let y = c.yaw % (Math.PI * 2)
      if (y > Math.PI) y -= Math.PI * 2
      else if (y < -Math.PI) y += Math.PI * 2
      state.yaw = y
    }
    const move = c.move ?? 'still'
    if (state.move !== move) {
      const from = state.move
      state.move = move
      state.stateTime = 0
      g.events.emit('player:state', { from, to: move })
    }
  }

  /** 骑着的一步：控制器不跑，这些量由这里维持 */
  const carryStep = (c: CarryPose, dt: number) => {
    follow(c)
    const s = state
    const m = s.move
    carryT += dt
    s.stateTime += dt
    s.grounded = m === 'ground' || m === 'still' || m === 'slide'
    s.airTime = 0
    // 人自己不走：动画不迈步、不出脚步声
    s.speed = 0
    s.sprinting = false
    s.wish.set(0, 0, 0)
    s.climbVel.set(0, 0)
    s.mantle = 0
    s.dive = 0
    s.groundNormal.set(0, 1, 0)
    s.landing *= Math.exp(-5.5 * dt)
    if (s.landing < 0.004) s.landing = 0
    const lv = g.world.waterLevelAt(s.position.x, s.position.z)
    s.waterDepth = lv > s.position.y ? lv - s.position.y : 0
    // 坐着站着都算歇着：歇够了回气
    if (s.grounded && carryT > TUNE.regenDelay && s.stamina < s.staminaMax) s.stamina = Math.min(s.staminaMax, s.stamina + TUNE.regen * dt)
    if (s.exhausted && s.stamina >= s.staminaMax * TUNE.recoverFrac) s.exhausted = false
  }

  /** 每帧（摆姿势之前）：再抄一次位姿，按这一帧挪了多远给出速度、转身角速度（布料、侧倾用） */
  const carryFrame = (c: CarryPose, dt: number) => {
    const prevYaw = state.yaw
    follow(c)
    if (dt > 0) {
      const v = state.velocity.subVectors(state.position, lastPos).multiplyScalar(1 / dt)
      if (!Number.isFinite(v.x + v.y + v.z) || v.lengthSq() > 40 * 40) v.set(0, 0, 0)
      state.turnRate = damp(state.turnRate, angleDelta(prevYaw, state.yaw) / dt, 14, dt)
    }
    lastPos.copy(state.position)
  }

  /** 胶囊放在 p 处容不容得下（和控制器找落脚处时用的同一个检查） */
  const fits = (x: number, y: number, z: number) => !room.overlaps(x, y, z, 0.3, TUNE.height, TUNE.radius - 0.04)

  /** 放下时找个容身处：原地 → 往上 → 往四周（近的先） */
  const findRoom = (from: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 => {
    out.copy(from)
    const ground = g.world.heightAt(from.x, from.z)
    if (out.y < ground) out.y = ground
    const bvh = g.world.collider
    if (!bvh) return out
    room.bvh = bvh
    const { x, y, z } = out
    if (fits(x, y, z)) return out
    for (const up of ROOM_UP) if (fits(x, y + up, z)) return out.set(x, y + up, z)
    for (const r of ROOM_RING) {
      for (let i = 0; i < ROOM_DIRS; i++) {
        const a = (i / ROOM_DIRS) * Math.PI * 2
        const px = x + Math.sin(a) * r
        const pz = z + Math.cos(a) * r
        const py = Math.max(y, g.world.heightAt(px, pz))
        for (const up of ROOM_RING_UP) if (fits(px, py + up, pz)) return out.set(px, py + up, pz)
      }
    }
    return out
  }

  const api: PlayerApi = {
    state,
    object: avatar.root,
    rig,
    frozen: false,
    teleport(pos, yaw) {
      // 传送就是下来了
      carry = null
      controller.teleport(pos, yaw)
      if (yaw !== undefined) rig.yaw = yaw
      rig.snap()
    },
    setControl(enabled) {
      state.control = enabled
    },
    addStaminaMax(amount) {
      state.staminaMax = Math.min(STAMINA_CAP, state.staminaMax + amount)
      state.stamina = state.staminaMax
      state.exhausted = false
      g.save.data.staminaMax = state.staminaMax
      g.save.commit()
    },
    carry(pose) {
      if (pose) {
        if (!carry) {
          carryT = 0
          lastPos.copy(pose.pos)
          state.velocity.set(0, 0, 0)
        }
        carry = pose
        follow(pose)
        return
      }
      if (!carry) return
      carry = null
      // 就地站好：控制器从零速度、按脚下的地重新开始（不动相机：人没挪多远，镜头自己跟过去）
      controller.teleport(findRoom(state.position, spot), state.yaw)
      // 骑着时控制器没读过输入：现在读一次，免得这一帧还按着上船前锁存的方向走
      controller.frame(0, rig.yaw)
    },
    get carrying() {
      return carry !== null
    },
    lookHint(pos) {
      avatar.lookHint(pos)
    },
    overlay(name, fn) {
      avatar.overlay(name, fn)
    },
    joint(index, out) {
      return avatar.joint(index, out)
    },
    hurt(h) {
      return action.hurt(h)
    },
    setActionHook(fn) {
      controller.hook = fn
    },
    addMoveModifier(fn) {
      controller.modifiers.push(fn)
      return () => {
        const i = controller.modifiers.indexOf(fn)
        if (i >= 0) controller.modifiers.splice(i, 1)
      }
    },
  }

  // 试玩脚本（tools/scenarios/move-*.mjs）要看控制器内部的量时从这里拿；游戏本身不用它
  ;(api as PlayerApi & { controller?: Controller }).controller = controller

  // 力竭落水：先慢慢沉下去、画面淡成绢色，再回到岸边淡回来。
  // 送回岸边的那一刻控制器会发 player:respawn（此时主角已经在新位置）。
  controller.onDrown = () => {
    void g.ui?.fade(1, 0.8)
  }
  g.events.on('player:respawn', () => {
    rig.yaw = state.yaw
    rig.snap()
    void g.ui?.fade(0, 0.9)
  })

  return {
    name: 'player',
    paced: true,
    init() {
      g.player = api
      g.scene.add(avatar.root)
      const save = g.save.data
      const spawn = g.world.layout.spawn
      state.staminaMax = Math.min(STAMINA_CAP, Math.max(100, save.staminaMax))
      state.stamina = state.staminaMax
      // 形的上限、笔湿没湿（存档 v2；老存档迁移时已补上）
      const hpMax = save.combat?.hpMax
      state.hpMax = typeof hpMax === 'number' && hpMax > 0 ? hpMax : 100
      state.hp = state.hpMax
      // 赢过墨猪就是湿的（老存档里可能没记上，见 mozhu-scenes winScene）；写回存档
      state.inkUnlocked = !!save.combat?.inkUnlocked || !!save.bosses?.mozhu?.done
      if (state.inkUnlocked && save.combat && !save.combat.inkUnlocked) save.combat.inkUnlocked = true
      if (save.pos) api.teleport(new THREE.Vector3(...save.pos), save.yaw)
      else api.teleport(spawn.pos.clone().add(new THREE.Vector3(0, 0.5, 0)), spawn.yaw)
      action.init()
    },
    fixedUpdate(dt) {
      if (api.frozen) return
      action.fixedUpdate(dt)
      if (carry) carryStep(carry, dt)
      else controller.fixedUpdate(dt)
    },
    update(dt) {
      if (api.frozen) return
      // 先读输入（在物理步之前）；骑着的时候控制器不读
      if (!carry) controller.frame(dt, rig.yaw)
      action.update(dt)
    },
    lateUpdate(dt) {
      // 物理步之后：摆姿势、挪相机
      if (carry && !api.frozen) carryFrame(carry, dt)
      if (!api.frozen) action.lateUpdate(dt)
      avatar.update(dt)
      U.uPlayerPos.value.copy(state.position)
      rig.update(dt)
    },
  }
}
