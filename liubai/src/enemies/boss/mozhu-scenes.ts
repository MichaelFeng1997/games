// 墨猪的过场：登场、换幕、收场，以及收场以后的墨猪石（坐上去、团扇、野渡的淡影）。
//
// 都是 g.interact.play 演的 Scene：构造时不动任何东西，一切副作用都在 Cue 里，
// 要紧的（发事件、写存档、换幕、亮石头）标成 must，被略过时 finish 里补上。
//
// 题字：
//   登场的题签取卫夫人《笔阵图》：“多肉微骨者，谓之墨猪。”（右侧竖写，旁边低声一行出处）
//   赢了以后这一帧裱成团扇，题画诗第一句“墨尽山还在”（原创）
//   坐上墨猪石，团扇里题韦应物《滁州西涧》的“野渡无人舟自横”
//
// 墨猪石：一块有皴的圆黑石，最后一笔竖（万岁枯藤）从顶上落下来画成。小景 'mozhu-stone'（登记在 scenery 里），
// id 'mozhu'。坐法：interact + carry + sitPose 叠加姿势 + UiExt 的 mount，不经 seats.ts，没有钤印、不催时辰。
// 野渡的淡影：一张炭笔描的撑篙剪影，两帧循环，只在坐在墨猪石上、画框裱好的时候才画。

import * as THREE from 'three'
import { angleDelta, clamp, smoothstep, smootherstep } from '../../core/math'
import type { CarryPose, Game } from '../../core/types'
import { OUTLINE_GROUP } from '../../core/types'
import { debugExt } from '../../core/debug-ext'
import { Cues, type Scene } from '../../game/scene'
import { safeView, yawOf, type View } from '../../game/shots'
import { sitPose, type SitState } from '../../player/avatar/pose-sit'
import { keyLabel } from '../../ui/hints'
import { isUiExt, type UiExt } from '../../ui/index'
import { cameraFovFor, mountWindow, type MountFormat } from '../../ui/mount'
import { makePaintMaterial, makeStrokeMaterial } from '../../render/materials'
import { addScenery, registerSceneryKind } from '../scenery'
import { ARENA, INNER, POSTS, STONE, arena, floorAt } from '../arenas'
import type { MozhuBoss } from './mozhu'

const ui = (g: Game): UiExt | null => (isUiExt(g.ui) ? g.ui : null)
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

/** 卫夫人《笔阵图》 */
export const TITLE_QUOTE = '多肉微骨者，谓之墨猪'
export const TITLE_SOURCE = '卫夫人《笔阵图》'
/** 题画诗第一句（原创） */
export const WIN_LINE = '墨尽山还在'
/** 韦应物《滁州西涧》 */
export const SIT_LINE = '野渡无人舟自横'

/** 收场之后存档里记着赢了没有 */
export function mozhuDone(g: Game): boolean {
  return !!g.save.data.bosses?.mozhu?.done
}

/** 写 bosses.mozhu.done（只写 done，residues / falls 是 levels/rest.ts 记的，原样留着） */
function markDone(g: Game): void {
  const data = g.save.data
  const bosses = (data.bosses ??= {})
  const prev = bosses.mozhu
  bosses.mozhu = { done: true, residues: prev?.residues ?? 0, falls: prev?.falls ?? 0 }
}

/** 一个镜头：机位、看哪儿、视角 */
function shot(pos: THREE.Vector3, target: THREE.Vector3, fov: number): { pos: THREE.Vector3; target: THREE.Vector3; fov: number } {
  return { pos, target, fov }
}

// ───────────────────────────── 登场 ─────────────────────────────

/** 第一次跨过门槛：池里的墨鼓起来，一头猪从墨里站起来，转过来看你 */
export function introScene(b: MozhuBoss): Scene {
  const g = b.g
  const c = new Cues()
  const a = b.main
  let t = 0
  let done = false
  const DUR = 5.6
  const pool = V(ARENA.pool.x, ARENA.floorY, ARENA.pool.z)

  c.at(
    0,
    () => {
      b.introSeen = true
      b.emitStart()
      // 人往砚里挪三步、面朝它（镜头这时看着池面，看不见这一挪）。原来人停在门槛上（z 289），
      // 交还时镜头在砚堂廊下、柱子后面，0.7 秒后它就滚过来
      const p = g.player.state.position
      const z = ARENA.gateZ + 3
      if (p.z < z) {
        const x = clamp(p.x, INNER.x0 + 1, INNER.x1 - 1)
        const clear = POSTS.every((q) => Math.hypot(q.x - x, q.z - z) > q.r + 1.2)
        if (clear && Number.isFinite(floorAt(x, z))) g.player.teleport(V(x, floorAt(x, z), z), Math.atan2(-(a.pos.x - x), -(a.pos.z - z)))
      }
    },
    true,
  )
  c.at(0, () => {
    // 贴着池北沿，低低地看池面
    g.player.rig.override(shot(V(-163.5, ARENA.floorY + 1.6, 297.5), V(-170, ARENA.floorY + 0.8, 306), 44), 0.9)
    arena.stir(pool.x, pool.z, 1.2, g.pace.pacedNow / 1000)
  })
  c.at(0.9, () => arena.stir(a.pos.x, a.pos.z, 1.6, g.pace.pacedNow / 1000))
  c.at(1.4, () => g.audio?.play('ink.drop', { pos: a.pos, volume: 0.9, pitch: 0.55 }))
  c.at(2.6, () => {
    // 退到门槛上，越过旅人的肩看它
    const p = g.player.state.position
    g.player.rig.override(shot(V(p.x + 2.2, p.y + 3.4, p.z - 4.5), V(a.pos.x, ARENA.floorY + 2.2, a.pos.z), 50), 1.8)
  })
  c.at(2.9, () => {
    const u = ui(g)
    u?.inscribe(TITLE_QUOTE, 2.6, 'right')
    u?.whisper(TITLE_SOURCE, 4)
    g.audio?.play('brush', { volume: 0.5 })
  })

  return {
    name: 'mozhu-intro',
    skippable: true,
    update(dt) {
      t += dt
      c.update(dt)
      // 从墨里起来：先鼓，再站起来，转过来对着人
      const k = smoothstep(1.0, 3.4, t)
      a.sink = 1 - k
      a.swell = 0.12 * Math.sin(Math.PI * smoothstep(0.6, 2.2, t))
      if (t > 1.0 && Math.floor((t - dt) / 0.55) !== Math.floor(t / 0.55)) a.blob.jiggle(V(0, 1, 0), 0.35)
      const p = g.player.state.position
      const want = Math.atan2(-(p.x - a.pos.x), -(p.z - a.pos.z))
      a.yaw += angleDelta(a.yaw, want) * smoothstep(2.6, 4.2, t) * Math.min(1, dt * 3)
      if (t >= DUR) {
        this.finish()
        return true
      }
      return false
    },
    finish() {
      if (done) return
      done = true
      c.flushMust()
      a.sink = 0
      a.swell = 0
      g.player.rig.override(null, 1.2)
      b.beginFight()
    },
  }
}

// ───────────────────────────── 换幕 ─────────────────────────────

/** 第三幕过场里人离它的身子再多让出多远（米）：合回去那一下它又抖又压扁，画出来的身子比碰撞的圆鼓出大半米 */
const PHASE3_ROOM = 0.9

/** 一个看得见整团（或两半）的镜头：从人那一边、高一点 */
function phaseView(g: Game, center: THREE.Vector3): { pos: THREE.Vector3; target: THREE.Vector3; fov: number } {
  const p = g.player.state.position
  const d = V(p.x - center.x, 0, p.z - center.z)
  if (d.lengthSq() < 1) d.set(0, 0, -1)
  d.normalize()
  const pos = center.clone().addScaledVector(d, 15).add(V(-d.z * 4, 8.5, d.x * 4))
  pos.y = Math.max(pos.y, ARENA.floorY + 6)
  return shot(pos, center.clone().add(V(0, 2, 0)), 46)
}

/** 二「分」：中间收腰，撕成两半，墨滴崽从裂口掉出来。三「溃」：两半撞回一团，砚池干了，骨头露出来 */
export function phaseScene(b: MozhuBoss, to: 2 | 3): Scene {
  const g = b.g
  const c = new Cues()
  let t = 0
  let done = false
  const DUR = to === 2 ? 2.7 : 3.0
  const [a, h] = b.bodies
  const center = new THREE.Vector3()
  const startA = new THREE.Vector3()
  const startB = new THREE.Vector3()
  let split = false

  c.at(0, () => g.events.emit('boss:phase', { id: 'mozhu', phase: to }), true)
  c.at(0, () => {
    center.copy(a.pos)
    if (h.active) center.add(h.pos).multiplyScalar(0.5)
    startA.copy(a.pos)
    startB.copy(h.pos)
    g.player.rig.override(phaseView(g, center), 0.6)
  })
  if (to === 2) {
    c.at(1.9, () => {
      split = true
      b.enterPhase(2, true)
      g.audio?.play('ink.drop', { pos: a.pos, volume: 1, pitch: 0.45 })
    }, true)
  } else {
    c.at(1.3, () => g.audio?.play('ink.drop', { pos: center, volume: 1, pitch: 0.4 }))
    c.at(2.5, () => {
      split = true
      b.enterPhase(3, true)
    }, true)
  }

  return {
    name: `mozhu-phase-${to}`,
    skippable: false,
    update(dt) {
      t += dt
      c.update(dt)
      if (to === 2 && !split) {
        a.pinch = smoothstep(0.2, 1.85, t)
        a.swell = 0.15 * Math.sin(Math.PI * smoothstep(0.0, 1.9, t))
        if (Math.floor((t - dt) / 0.4) !== Math.floor(t / 0.4)) a.blob.jiggle(V(Math.sin(t * 7), 0.4, Math.cos(t * 5)), 0.4)
      }
      if (to === 3 && !split) {
        // 两半撞回去
        if (h.active) {
          const k = smootherstep(0.1, 1.3, t)
          a.pos.lerpVectors(startA, center, k)
          h.pos.lerpVectors(startB, center, k)
          a.pos.y = floorAt(a.pos.x, a.pos.z)
          h.pos.y = floorAt(h.pos.x, h.pos.z)
          if (t >= 1.3) b.mergeNow(false)
        }
        // 池子干了
        const k = smoothstep(0.9, 2.5, t)
        arena.ink = 1 - k
        arena.dry = k
        a.squash = 0.2 * Math.sin(Math.PI * smoothstep(1.2, 2.4, t))
      }
      // 两半撞回一团，身子一下子大了一圈：人贴着它站时照打斗里那样软软地推出去，不埋在黑团里等过场演完
      if (to === 3) b.pushPlayer(dt, PHASE3_ROOM)
      if (t >= DUR) {
        this.finish()
        return true
      }
      return false
    },
    finish() {
      if (done) return
      done = true
      c.flushMust()
      a.pinch = 0
      a.squash = 0
      a.swell = 0
      if (to === 3) {
        arena.ink = 0
        arena.dry = 1
      }
      g.player.rig.override(null, 0.9)
    },
  }
}

// ───────────────────────────── 收场 ─────────────────────────────

/** brush:wet 这一局发过没有（只发一次） */
let wetSent = false

/**
 * 赢：塌成圆丘，挪到池北沿；一笔竖从顶上落下来，画成墨猪石，白描一瞬；砚池变清水；
 * 这一帧裱成团扇，题“墨尽山还在”；笔湿了。
 */
export function winScene(b: MozhuBoss): Scene {
  const g = b.g
  const c = new Cues()
  const a = b.main
  let t = 0
  let done = false
  const DUR = 13.2
  const from = new THREE.Vector3()
  const stonePos = V(STONE.x, ARENA.floorY, STONE.z)
  let mounted = false

  // ── 要紧的：收战、存档 ──
  c.at(
    0,
    () => {
      g.events.emit('boss:end', { id: 'mozhu', how: 'win' })
      if (g.combat?.encounter === 'mozhu') g.combat.setEngaged(null, 'cleared')
      markDone(g)
      // 笔湿先记进存档（看得见的“笔湿了”仍在 10.2 秒）。原来只在 brush:wet 时写，
      // 过场头 10 秒里关页面、刷新，赢是记下了，笔却永远湿不了（过场不会再演）
      const cs = g.save.data.combat
      if (cs) cs.inkUnlocked = true
      g.save.commit()
    },
    true,
  )
  c.at(0, () => {
    from.copy(a.pos)
    // 从门槛的东边高处看整方砚
    g.player.rig.override(shot(V(-163.5, ARENA.floorY + 7.5, 288.8), V(-169.5, ARENA.floorY + 1, 302), 46), 1.2)
  })
  c.at(0.2, () => g.audio?.play('ink.drop', { pos: a.pos, volume: 1, pitch: 0.35 }))
  // ── 一笔竖：石头亮出来，白描一瞬 ──
  c.at(
    3.0,
    () => {
      addStone(g, true)
      arena.stoneSolid = true
      // 人正站在石头落下的地方：挪到石北一步（不然会被碰撞顶到石头上）
      const p = g.player.state.position
      const dx = (p.x - STONE.x) / (STONE.rx + 0.5)
      const dz = (p.z - STONE.z) / (STONE.rz + 0.5)
      if (dx * dx + dz * dz < 1 && p.y < ARENA.floorY + STONE.top + 0.5) g.player.teleport(places().STAND.clone(), 0)
    },
    true,
  )
  c.at(3.0, () => {
    g.pace.hold(180, 0.3, 'baimiao')
    g.events.emit('pace:baimiao', { on: true })
    g.audio?.play('brush', { volume: 0.9 })
    g.player.rig.override(shot(V(-164.5, ARENA.floorY + 3.2, 294.5), V(STONE.x, ARENA.floorY + 1.0, STONE.z), 40), 0.5)
  })
  c.at(3.18, () => g.events.emit('pace:baimiao', { on: false }), true)
  c.at(3.9, () => b.finishWin(), true)
  // ── 砚池变清水 ──
  c.at(4.2, () => {
    g.audio?.play('harmonic', { volume: 0.7 })
    // 切到南沿，低低地隔着一池清水看石头，再慢慢往后退：近处是水，当中一块黑石，两边竹桩，后面是竹岗和远山——裱成团扇。
    // 直接切过去（from 给起点），不从一笔竖的机位横摇过来（中间那几秒只看得见空砚面）
    const near = fanView(g, shot(V(-174.3, ARENA.floorY + 2.7, 308.9), V(-169.6, ARENA.floorY + 1.2, 300.6), 50))
    const far = fanView(g, shot(V(-175.5, ARENA.floorY + 3.4, 311.2), V(-169.6, ARENA.floorY + 1.3, 300.6), 50))
    g.player.rig.override(far, 3.6, near)
    // 团扇里的点景人：趁切镜头，站到石头右边一步、朝着水（不然人在石头背后，只露一顶斗笠，像石头上顶了个亭子）
    const spot = places()
    g.player.teleport(spot.FAN.clone(), spot.FAN_YAW)
  })
  c.at(6.4, () => {
    const u = ui(g)
    if (!u) return
    mounted = true
    u.mount.setFoot('')
    u.mount.open({ format: 'fan', lines: [WIN_LINE], place: { side: 'right', top: 0.12, inset: 0, out: true }, seal: '墨尽', red: !!g.pigments?.has('red') })
    g.audio?.play('ui.open', { volume: 0.6 })
  })
  c.at(7.7, () => {
    ui(g)?.mount.inscribe(0)
    g.audio?.play('brush', { volume: 0.5 })
  })
  c.at(
    10.2,
    () => {
      if (wetSent) return
      wetSent = true
      g.events.emit('brush:wet', {})
    },
    true,
  )
  c.at(10.3, () => g.audio?.play('ink.drop', { volume: 0.6, pitch: 1.2 }))
  c.at(12.0, () => {
    if (mounted) ui(g)?.mount.close()
    g.audio?.play('ui.close', { volume: 0.5 })
  })
  // 团扇收起来以后才说（说在扇面上会压住画）
  c.at(12.5, () => ui(g)?.whisper('笔湿了', 2.8))

  return {
    name: 'mozhu-win',
    skippable: true,
    update(dt) {
      t += dt
      c.update(dt)
      // 塌：0–2.6 秒塌成圆丘，滑到池北沿
      const k = smootherstep(0.1, 2.6, t)
      a.slump = k
      a.ball = 0
      a.swell = 0
      a.sink = 0
      a.pinch = 0
      a.pos.lerpVectors(from, stonePos, smootherstep(0.3, 2.8, t))
      a.pos.y = floorAt(a.pos.x, a.pos.z)
      a.yaw += angleDelta(a.yaw, STONE.yaw) * Math.min(1, dt * 2)
      a.blob.u.uFade.value = smoothstep(3.0, 3.8, t)
      if (t < 2.6 && Math.floor((t - dt) / 0.5) !== Math.floor(t / 0.5)) a.blob.jiggle(V(0, 1, 0), 0.3)
      // 池子：干了的变回清水（4.2 秒起）
      const w = smoothstep(4.2, 7.2, t)
      arena.clear = w
      arena.dry = Math.min(arena.dry, 1 - w)
      arena.ink = Math.max(arena.ink, 0)
      stoneReveal(smoothstep(3.0, 3.75, t))
      if (t >= DUR) {
        this.finish()
        return true
      }
      return false
    },
    finish() {
      if (done) return
      done = true
      c.flushMust()
      arena.clear = 1
      arena.dry = 0
      arena.ink = 0
      stoneReveal(1)
      a.blob.u.uFade.value = 1
      // 墨猪没了：大脑也拿掉（读档以后也不会再生，见 arenas）
      g.enemies?.despawn('mozhu')
      const u = ui(g)
      if (mounted && u) u.mount.hide()
      g.player.rig.override(null, 2.2)
    },
  }
}

/** 画心按团扇算的镜头（同 seats.cameraView 的算法：画心不在屏幕正中时转一点、放大视角） */
function fanView(g: Game, vw: { pos: THREE.Vector3; target: THREE.Vector3; fov: number }, format: MountFormat = 'fan'): View {
  const W = window.innerWidth
  const H = window.innerHeight
  const win = mountWindow(format, W, H)
  const fov = cameraFovFor(vw.fov, win, H)
  const d = vw.target.clone().sub(vw.pos)
  const dist = d.length()
  d.normalize()
  const tanV = Math.tan((fov * Math.PI) / 360)
  const ox = win.x + win.w / 2 - W / 2
  const oy = win.y + win.h / 2 - H / 2
  const yaw = Math.atan2(-d.x, -d.z) + Math.atan(((2 * ox) / H) * tanV)
  const pitch = Math.asin(clamp(d.y, -1, 1)) + Math.atan(((2 * oy) / H) * tanV)
  const f = V(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
  return safeView(g, { pos: vw.pos.clone(), target: vw.pos.clone().addScaledVector(f, dist), fov }, 1.2)
}

// ───────────────────────────── 墨猪石 ─────────────────────────────

const STONE_VERT = /* glsl */ `
void vertLocal(inout vec3 p, inout vec3 n) {}
`

/** 着色器里要用到 STONE 的尺寸：做成函数（arenas 和这里互相引用，模块顶层还读不到 STONE） */
const stoneFrag = () => /* glsl */ `
uniform float uReveal;
void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 wp = vWorldPos;
  vec3 lp = vLocalPos;
  float dist = distance(wp, uCamPos);
  float lit = softLight(N);
  float n1 = surfNoise(wp * 0.9, 0.7);
  // 一块圆黑石：焦墨，受光处透一点淡墨，几道披麻皴顺着往下
  // 一块圆黑石：浓墨，顶上一块受光的面留得淡（看得出是块石头，不是一团），脚下压一圈焦墨
  float v = 0.08 + 0.3 * washRamp(lit + (n1 - 0.5) * 0.35);
  v += 0.12 * smoothstep(0.55, 0.85, N.y);
  v = mix(v, 0.03, smoothstep(0.25, 0.0, lp.y) * 0.8);
  // 皴：披麻、斧劈都只要一点（披麻满身是竖条，像个瓜；斧劈近看是方块），自带的点苔也要
  vec4 cs = cunInk(wp, N, dist, vec3(0.5, 0.35, 0.6));
  v = mix(v, v * 0.4, max(cs.r * 0.7, cs.g));
  v = mix(v, 0.02, cs.b * smoothstep(0.4, 0.7, N.y));
  // 点苔：顶上几点焦墨
  vec2 cell = floor(lp.xz * 3.2);
  vec2 cf = fract(lp.xz * 3.2) - 0.5;
  float hh = hash12(cell + 7.0);
  vec2 jit = (vec2(hash12(cell + 1.3), hash12(cell + 9.1)) - 0.5) * 0.5;
  float dotM = step(hh, 0.18) * smoothstep(0.17, 0.11, length(cf - jit) - hh * 0.25) * smoothstep(0.45, 0.75, N.y);
  v = mix(v, 0.0, dotM);
  // 万岁枯藤：顶上落下来的那一笔竖，枯笔，一道道白丝
  // 只在朝门的北坡上（从门口走过来正看见），顶面不画——不然从上往下看像一根白柱子
  float x = lp.x + 0.16 * sin(lp.y * 2.3);
  float band = smoothstep(0.36, 0.12, abs(x)) * smoothstep(0.05, -0.35, lp.z) * smoothstep(0.8, 0.45, N.y);
  // 枯笔的丝：横里很细、顺着笔走很长，再一段段断开（连续的，不分格子）
  float fiber = tnoise(vec2(x * 24.0 + 3.0, lp.y * 0.9));
  float brk = tnoise(vec2(x * 4.0 + 11.0, lp.y * 2.2));
  float fb = band * smoothstep(0.5, 0.64, fiber) * smoothstep(0.32, 0.55, brk + 0.15);
  // 笔从顶上往下走
  float topY = ${(STONE.top + 0.05).toFixed(2)};
  float reach = mix(topY, -0.3, uReveal);
  float drawn = step(reach, lp.y);
  v = mix(v, 0.62, fb * 0.75 * drawn);
  // 没画到的地方：还是那团湿墨（更黑、没皴）
  float wet = 1.0 - drawn;
  v = mix(v, 0.03, wet * 0.85);
  col = inkWash(v);
  line = 1.0;
}
`

let stoneU: { uReveal: { value: number } } | null = null

function stoneReveal(k: number): void {
  if (stoneU) stoneU.uReveal.value = k
}

/** 墨猪石的网格（扁圆、顶上削平一点、底埋进砚面），尺寸同 arenas 的碰撞体 */
function stoneGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 5)
  const P = geo.getAttribute('position') as THREE.BufferAttribute
  const v = new THREE.Vector3()
  for (let i = 0; i < P.count; i++) {
    v.fromBufferAttribute(P, i)
    // 一点不规则：两层低频起伏
    const w = 1 + 0.07 * Math.sin(v.x * 3.1 + v.z * 1.7) + 0.05 * Math.sin(v.y * 4.3 - v.x * 2.2) + 0.04 * Math.cos(v.z * 5.1 + v.y)
    let y = v.y
    if (y > 0.55) y = 0.55 + (y - 0.55) * 0.12
    P.setXYZ(i, v.x * STONE.rx * w, ((y + 1) / 1.555) * (STONE.top + 0.2) - 0.2, v.z * STONE.rz * w)
  }
  geo.computeVertexNormals()
  return geo
}

registerSceneryKind('mozhu-stone', () => {
  const u = { uReveal: { value: 1 } }
  stoneU = u
  const mat = makePaintMaterial({ name: 'mozhu-stone', id: OUTLINE_GROUP.mozhu, vertex: STONE_VERT, fragment: stoneFrag(), uniforms: u })
  const mesh = new THREE.Mesh(stoneGeometry(), mat)
  mesh.name = 'mozhu-stone'
  mesh.position.set(STONE.x, ARENA.floorY, STONE.z)
  mesh.rotation.y = STONE.yaw
  return mesh
})

/** 放墨猪石（幂等）。reveal：从顶上一笔画下来（赢的那一刻），否则直接画好（读档） */
export function addStone(g: Game, reveal: boolean): void {
  addScenery(g, 'mozhu-stone', V(STONE.x, ARENA.floorY, STONE.z), STONE.yaw, 243, 'mozhu')
  stoneReveal(reveal ? 0 : 1)
}

// ───────────────────────────── 坐上墨猪石 ─────────────────────────────

/**
 * 坐的那一点（石顶）、站起来落脚的那一点（石北）；坐看的画：从石后高处望北边的野渡（湖西岸），
 * 望出去要越过北面山脊上的竹林，所以机位高、视角窄。都用到 arenas 的常量，第一次用时才算
 */
let spots: {
  SEAT: THREE.Vector3
  STAND: THREE.Vector3
  FAN: THREE.Vector3
  FAN_YAW: number
  SIT_VIEW: { pos: THREE.Vector3; target: THREE.Vector3; fov: number }
} | null = null
function places() {
  spots ??= {
    SEAT: V(STONE.x, ARENA.floorY + STONE.top, STONE.z + 0.05),
    STAND: V(STONE.x, ARENA.floorY, STONE.z - STONE.rz - 0.55),
    // 收场团扇里人站的地方：石头东边一步、略靠北，面朝西南的水
    FAN: V(STONE.x + 2.7, ARENA.floorY, STONE.z - 0.5),
    FAN_YAW: Math.atan2(2.7, -(ARENA.pool.z - (STONE.z - 0.5))),
    SIT_VIEW: { pos: V(-170.5, ARENA.floorY + 26, 309), target: V(-130, 1.5, 135), fov: 15 },
  }
  return spots
}
/** 野渡的淡影：浅水里，孤舟（-118, 132）西边一点 */
const GHOST = V(-134, 0.0, 136)

const sitState: SitState = { on: false, kind: 'cross', drop: 0 }
let sitting = false
let overlaid = false

/** 野渡淡影的网格（两帧循环；只在坐着、裱好的时候显示） */
let ghost: THREE.Mesh | null = null
const ghostU = { uFrame: { value: 0 }, uAlpha: { value: 0 } }

const GHOST_FRAG = /* glsl */ `
uniform float uFrame;
uniform float uAlpha;
float seg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
vec4 stroke() {
  // 片的本地：x -2..2（米），y 0..6（米）
  vec2 p = vec2((vUv.x - 0.5) * 4.0, vUv.y * 6.0);
  float f = uFrame;
  // 两帧：撑下去（身子前倾、篙斜着插进水里）/ 收回来（身子直、篙竖一点）
  float lean = mix(0.0, 0.28, f);
  vec2 hip = vec2(0.0 + lean * 0.2, 0.95);
  vec2 neck = hip + vec2(lean * 1.2 + 0.08, 0.75);
  vec2 head = neck + vec2(0.06 + lean * 0.3, 0.2);
  vec2 hand1 = mix(vec2(0.45, 1.75), vec2(0.65, 1.35), f);
  vec2 hand2 = mix(vec2(0.35, 1.25), vec2(0.6, 0.95), f);
  vec2 poleTop = mix(vec2(0.2, 3.3), vec2(-0.35, 2.7), f);
  vec2 poleEnd = mix(vec2(1.05, -0.15), vec2(1.55, -0.15), f);
  float d = 1e3;
  // 篙
  d = min(d, seg(p, poleTop, poleEnd) - 0.025);
  // 身、臂、腿
  d = min(d, seg(p, hip, neck) - 0.1);
  d = min(d, seg(p, neck, hand1) - 0.045);
  d = min(d, seg(p, neck + vec2(-0.02, -0.08), hand2) - 0.045);
  d = min(d, seg(p, hip, vec2(-0.25 - lean * 0.3, 0.02)) - 0.06);
  d = min(d, seg(p, hip, vec2(0.25, 0.02)) - 0.06);
  // 斗笠
  vec2 q = p - head - vec2(0.0, 0.05);
  float hat = max(abs(q.x) * 0.55 + q.y - 0.2, -q.y);
  d = min(d, max(hat, -0.02));
  d = min(d, length(p - head) - 0.11);
  // 蓑衣：腰间一片散开的短线
  float coat = seg(p, hip + vec2(-0.15, 0.1), hip + vec2(0.2, 0.25)) - 0.14;
  d = min(d, coat);
  // 一叶小舟：一道弯的船底、两头翘起
  d = min(d, seg(p, vec2(-1.55, 0.2), vec2(-1.1, 0.0)) - 0.035);
  d = min(d, seg(p, vec2(-1.1, 0.0), vec2(1.2, 0.0)) - 0.045);
  d = min(d, seg(p, vec2(1.2, 0.0), vec2(1.8, 0.24)) - 0.035);
  d = min(d, seg(p, vec2(-1.45, 0.17), vec2(1.7, 0.2)) - 0.02);
  // 脚下的一道水痕
  float water = abs(p.y - 0.0) - 0.012;
  water = max(water, abs(p.x - 0.3) - 1.3);
  // 炭笔：边上毛、线里断续
  float px = fwidth(p.y) * 1.2;
  float grain = tnoise(p * 21.0 + f * 3.1);
  float ink = 1.0 - smoothstep(-px, px + 0.03 * grain, d);
  ink *= 0.55 + 0.45 * smoothstep(0.25, 0.6, grain);
  float w = (1.0 - smoothstep(-px, px, water)) * smoothstep(0.2, 0.7, tnoise(p * 9.0 + 5.0)) * 0.6;
  float a = max(ink, w) * uAlpha;
  return vec4(mix(INK, vec3(0.42, 0.40, 0.38), 0.45), a);
}
`

function ensureGhost(g: Game): THREE.Mesh {
  if (ghost) return ghost
  const geo = new THREE.PlaneGeometry(4, 6)
  geo.translate(0, 3, 0)
  const mat = makeStrokeMaterial({ name: 'mozhu-yedu-ghost', fragment: GHOST_FRAG, uniforms: ghostU, air: false })
  ghost = new THREE.Mesh(geo, mat)
  ghost.name = 'mozhu-yedu-ghost'
  ghost.position.copy(GHOST)
  // 画里的人比真人大一点（远看才认得出是个撑篙的）
  ghost.scale.setScalar(1.5)
  ghost.visible = false
  ghost.frustumCulled = false
  g.scene.add(ghost)
  return ghost
}

/** 坐看的镜头（画心按团扇） */
function sitView(g: Game): View {
  const v = places().SIT_VIEW
  return fanView(g, { pos: v.pos.clone(), target: v.target.clone(), fov: v.fov })
}

function sitScene(g: Game): Scene {
  const c = new Cues()
  const s = g.player.state
  const pose: CarryPose = { pos: new THREE.Vector3(), yaw: 0 }
  const from = new THREE.Vector3()
  let fromYaw = 0
  let t = 0
  let standT = -1
  let done = false
  let moveReleased = false
  let view: View | null = null
  const gh = ensureGhost(g)

  c.at(0, () => {
    sitting = true
    from.copy(s.position)
    fromYaw = s.yaw
    pose.pos.copy(from)
    pose.yaw = fromYaw
    g.player.carry(pose)
    sitState.on = true
    sitState.kind = 'cross'
    sitState.drop = 0
    view = sitView(g)
    g.player.rig.override({ pos: view.pos.clone(), target: view.target.clone(), fov: view.fov }, 2.5)
    const u = ui(g)
    u?.mount.setFoot(`<span class="lb-key">〔${keyLabel(g, 'interact')}〕</span>起身`)
    u?.mount.open({ format: 'fan', lines: [SIT_LINE], place: { side: 'right', top: 0.1, inset: 0, out: true }, seal: '墨猪', red: !!g.pigments?.has('red') })
  })
  c.at(0.25, () => g.audio?.play('ui.open', { volume: 0.7 }))
  c.at(3.1, () => {
    ui(g)?.mount.inscribe(0)
    g.audio?.play('brush', { volume: 0.5 })
  })

  const stand = () => {
    if (standT >= 0) return
    standT = 0
    sitState.on = false
    ui(g)?.mount.close()
    g.audio?.play('ui.close', { volume: 0.6 })
  }
  const release = () => {
    if (!g.player.carrying) return
    pose.pos.copy(places().STAND)
    g.player.carry(null)
    const rig = g.player.rig
    if (view) rig.yaw = yawOf(view)
    rig.pitch = -0.16
    rig.override(null, 2.6)
  }

  return {
    name: 'mozhu-sit',
    skippable: false,
    update(dt) {
      t += dt
      c.update(dt)
      if (done) return true
      // 淡影：画框合好以后才慢慢显出来；两帧，0.8 秒一换
      gh.visible = sitState.on && t > 1.8
      ghostU.uAlpha.value = smoothstep(2.0, 4.0, t) * (standT < 0 ? 1 : 1 - smoothstep(0, 0.4, standT))
      ghostU.uFrame.value = Math.floor(t / 0.8) % 2
      const cam = g.camera.position
      gh.rotation.y = Math.atan2(cam.x - gh.position.x, cam.z - gh.position.z)
      const inp = g.input
      if (standT < 0) {
        const k = smootherstep(0, 0.8, t)
        pose.pos.lerpVectors(from, places().SEAT, k)
        pose.pos.y += Math.sin(Math.PI * k) * 0.18
        pose.yaw = fromYaw + angleDelta(fromYaw, STONE.yaw) * k
        const mv = Math.hypot(inp.move.x, inp.move.y)
        if (mv < 0.25) moveReleased = true
        if (t > 0.9 && ((moveReleased && mv > 0.5) || inp.pressed('jump') || inp.pressed('drop') || inp.pressed('interact'))) stand()
        return false
      }
      standT += dt
      const k = smootherstep(0.1, 0.75, standT)
      pose.pos.lerpVectors(places().SEAT, places().STAND, k)
      pose.pos.y += Math.sin(Math.PI * k) * 0.12
      if (standT >= 0.8) release()
      if (standT >= 0.95) {
        this.finish()
        return true
      }
      return false
    },
    finish() {
      if (done) return
      done = true
      c.flushMust()
      sitState.on = false
      gh.visible = false
      ghostU.uAlpha.value = 0
      if (g.player.carrying) release()
      ui(g)?.mount.close()
      sitting = false
    },
  }
}

/**
 * 墨猪石这一处的接线（arenas 系统每帧调）：叠加姿势、“坐”的提示。赢之前提示不出来（when）
 */
export function stoneTick(g: Game): void {
  if (!g.player || !g.interact) return
  if (!overlaid) {
    overlaid = true
    g.player.overlay('mozhu-sit', sitPose(sitState))
    g.interact.add({
      id: 'mozhu-stone',
      pos: places().SEAT,
      radius: 2.7,
      label: '坐',
      when: () => mozhuDone(g) && !g.player.carrying && !sitting,
      act: () => {
        if (sitting || !g.interact) return
        void g.interact.play(sitScene(g))
      },
    })
  }
}

/** 坐着没有（测试用） */
export function stoneSitting(): boolean {
  return sitting
}

debugExt('mozhuStone', () => ({
  sitting,
  ghost: ghost ? { visible: ghost.visible, alpha: +ghostU.uAlpha.value.toFixed(3), frame: ghostU.uFrame.value, pos: ghost.position.toArray() } : null,
  wetSent,
  seat: places().SEAT.toArray(),
  stand: places().STAND.toArray(),
  view: places().SIT_VIEW.pos.toArray(),
}))
