// 坐看：五处可以坐下来的地方。坐下，镜头落到一幅构好的画上，四周裱起来（团扇、立轴、手卷、册页），
// 题一句前人的诗；第一次在这儿坐，钤一方闲章。坐着的时候时辰走得快（最快二十四倍）——
// 这是游戏里唯一能“等”的办法：等黄昏、等雾、等月亮、等一场雨。走、跳、松手、再按一下，就起身。
//
// 印先是墨印；得了朱砂，所有的印都上了朱色（和画里别的东西一样）。坐过的地方在长卷上留一个小小的坐着的人和那方印。
// 没有计数，没有“几处中的第几处”。
//
// 机位按“画心”算：裱好之后画心只占屏幕的一部分，镜头的视角要放大到正好让画心里装着构好的那幅画，
// 画心不在屏幕正中时（团扇略偏上、册页在右页）再把镜头转一点。见 cameraView()。
//
// 时间流速：坐下后慢慢加到 ×24，起身时 1.5 秒内回到坐下前的数值（一点不差）。天气的过渡在 env 里封了顶，
// 时间再快，雨和雾也是慢慢来的。研色、开场、结尾时不能坐（interact 的 busy）。
//
// 延时要“流”：坐下以后画面不能停住七秒、然后一下子黑掉：
//   · 镜头还在落的时候（坐下 1.2 秒）时间就开始加快，3 秒加满；云影、烘云、云气、水纹跟着流速走（env 的 uDrift），
//     所以坐下以后画面一直在动；
//   · 太阳贴着地平线、昼夜交接的那一段放慢到 ×7 上下：黄昏、入夜、破晓各走十来秒，天色一点点转过去，不会一下子黑了。

import * as THREE from 'three'
import { angleDelta, clamp, smootherstep } from '../core/math'
import type { CarryPose, Game, System } from '../core/types'
import { sitPose, type SitKind, type SitState } from '../player/avatar/pose-sit'
import { buildSeatStones, type SeatStoneSpec } from '../props/seats'
import { keyLabel } from '../ui/hints'
import { isUiExt, type UiExt } from '../ui/index'
import { setMapSeats } from '../ui/map'
import { cameraFovFor, mountWindow, type InscriptionPlace, type MountFormat } from '../ui/mount'
import { Cues, type Scene } from './scene'
import { safeView, yawOf, type View } from './shots'

/** 时间最快走多少倍 */
export const SEAT_TIME_SCALE = 24
/** 镜头混到画上的秒数 */
const VIEW_BLEND = 2.5
/** 起身后时间回到原来流速的秒数 */
const TIME_BACK = 1.5
/** 坐下多久开始加快、几秒加满 */
const LAPSE_AT = 1.2
const LAPSE_RAMP = 3
/** 昼夜交接时流速放慢到 ×24 的几分之几 */
const TURN_SLOW = 0.3

/**
 * 延时的流速：太阳在地平线下 4° 到 11° 之间（夜色从 0.1 走到 0.9 的那一转就在这一段）放慢，其余时候全速。
 * 到下 13°（入夜的时段事件）已经回到全速：坐着二十来秒照样从黄昏走进夜里。
 * 按太阳高度平滑地变：流速本身不会跳
 */
export function lapseRate(sunY: number): number {
  const e = (Math.asin(clamp(sunY, -1, 1)) * 180) / Math.PI
  const turn = smootherstep(-1, -4, e) * smootherstep(-13, -11, e)
  return SEAT_TIME_SCALE * (1 - (1 - TURN_SLOW) * turn)
}
/** 够得着的距离（脚到坐面那一点，米） */
const REACH = 2.1

/** 一处“特别的时候”：坐着时它来了，就添一行 */
interface Extra {
  key: string
  lines: string[]
  /** 每帧问：是不是来了（seen 是这次坐下以来见过的天气，下过雨没有） */
  when: (g: Game, seen: Seen) => boolean
}

interface Seen {
  rain: boolean
}

export interface SeatDef {
  /** 存档、事件里用的 id（interact 里是 'seat:' + id） */
  id: string
  name: string
  /** 闲章的印文 */
  seal: string
  format: MountFormat
  /** 坐面上（屁股底下）那一点的 x、z；高度从 probeY 往下找碰撞面（亭子的凳、石峰顶），或由坐石给出 */
  at: [number, number]
  probeY?: number
  yaw: number
  kind: SitKind
  /** 脚落到坐面以下多深 */
  drop: number
  /** 起身后站在哪儿（x、z），高度同样往下找 */
  stand: [number, number]
  /** 在这儿摆一块坐石（观瀑、回望） */
  stone?: Omit<SeatStoneSpec, 'x' | 'z'>
  /** 画心里那幅画：机位、注视点、画心的竖直视角（度） */
  view: { pos: [number, number, number]; target: [number, number, number]; fov: number }
  /** 题诗（每项一行，竖写，从右往左） */
  verse: string[]
  place: InscriptionPlace
  extras?: Extra[]
}

/**
 * 五处坐。诗都是前人的（公有领域），按题画的规矩只取一两句：
 *   湖心亭：张岱《湖心亭看雪》「湖心亭一点」；夜「月出惊山鸟」（王维《鸟鸣涧》）；雾「上下一白」（张岱，同篇）
 *   观瀑：王维《过香积寺》「泉声咽危石，日色冷青松」；雨后「山中一夜雨，树杪百重泉」（王维《送梓州李使君》）
 *   回望：王维《终南山》「白云回望合，青霭入看无」
 *   望岳亭：杜甫《望岳》「荡胸生曾云，决眦入归鸟」；晨昏「阴阳割昏晓」（同篇）
 *   擎天：王维《终南别业》「行到水穷处，坐看云起时」
 */
export const SEATS: SeatDef[] = [
  {
    id: 'huxin',
    name: '湖心亭',
    seal: '湖心',
    format: 'fan',
    // 南面的坐凳栏，面朝北（朝亭里，隔着亭柱望主峰）
    at: [-34.1, 51.68],
    probeY: 5.6,
    yaw: -0.06,
    kind: 'bench',
    drop: 0.49,
    stand: [-34.06, 51.05],
    view: { pos: [-27.5, 5.5, 72], target: [-36, 75, -260], fov: 56 },
    verse: ['湖心亭一点'],
    place: { side: 'right', top: 0.1, inset: 0, out: true },
    extras: [
      { key: 'night', lines: ['月出惊山鸟'], when: (g) => g.env.night > 0.85 },
      { key: 'mist', lines: ['上下一白'], when: (g) => g.env.mist > 0.8 },
    ],
  },
  {
    id: 'guanpu',
    name: '观瀑',
    seal: '观瀑',
    format: 'hanging',
    at: [46, -122],
    yaw: 0.12,
    kind: 'cross',
    drop: 0,
    stand: [46.25, -120.9],
    stone: { top: 0.5, rx: 0.78, rz: 0.62, yaw: 0.3, seed: 811 },
    // 瀑布在左三分处，右边留给丹岩和瀑布东侧的崖面（补笔的栈道在那儿折上去），观瀑的人在下沿
    // 瀑布在左、栈道之字在右、坐着的人在下（栈道上了墨以后正好是一幅“人先到了，路才跟上来”）
    view: { pos: [44, 6, -96], target: [46, 34, -182], fov: 48 },
    verse: ['泉声咽危石', '日色冷青松'],
    place: { side: 'left', top: 0.04, inset: 0.035 },
    extras: [
      {
        key: 'after-rain',
        lines: ['山中一夜雨', '树杪百重泉'],
        when: (g, seen) => seen.rain && g.env.rain < 0.08,
      },
    ],
  },
  {
    id: 'huiwang',
    name: '回望',
    seal: '回望',
    format: 'handscroll',
    at: [-50, 326],
    yaw: -0.13,
    kind: 'cross',
    drop: 0,
    stand: [-50.3, 327.1],
    stone: { top: 0.46, rx: 0.85, rz: 0.66, yaw: -0.4, seed: 823 },
    view: { pos: [-52, 38, 334], target: [10, 30, -140], fov: 40 },
    verse: ['白云回望合', '青霭入看无'],
    place: { side: 'left', top: 0.08, inset: 0, out: true },
  },
  {
    id: 'wangyue',
    name: '望岳亭',
    seal: '望岳',
    format: 'album',
    // 北面开口的台基边上，面朝北，脚搭在下一级台阶上
    at: [149.63, 238.2],
    probeY: 43.2,
    yaw: 0.2,
    kind: 'ledge',
    drop: 0.22,
    stand: [149.78, 238.95],
    // 亭后高处：亭子和亭里的人在下半页，隔着谷是石林、瀑布和主峰
    view: { pos: [155, 48, 253], target: [100, 36, 100], fov: 52 },
    verse: ['荡胸生曾云', '决眦入归鸟'],
    place: { side: 'right', top: 0.1, inset: 0.1 },
    extras: [{ key: 'dusk', lines: ['阴阳割昏晓'], when: (g) => ((g.env as { dusk?: number }).dusk ?? 0) > 0.55 }],
  },
  {
    id: 'qingtian',
    name: '擎天',
    seal: '擎天',
    format: 'hanging',
    // 石峰顶上，崖松的脚下，面朝湖（东南）
    // 石峰顶后来改成了平的（做鸣石时改的，中心 -203.25, -160.95，能站的半径 3.2），坐处挪到顶上偏东
    at: [-201.6, -159.9],
    probeY: 92,
    yaw: -2.36,
    kind: 'cross',
    drop: 0,
    stand: [-202.3, -160.6],
    // 从东边隔着石林望过去：擎天在当中，崖松向左探出去，人只是松下的一点；上半幅留给天和题字
    view: { pos: [-96, 90, -160], target: [-206, 80, -153], fov: 46 },
    verse: ['行到水穷处', '坐看云起时'],
    place: { side: 'right', top: 0.035, inset: 0.06 },
  },
]

interface Resolved {
  def: SeatDef
  seat: THREE.Vector3
  stand: THREE.Vector3
}

/** 在 (x, z) 处从 fromY 往下找碰撞面；找不到就用地面 */
function probeDown(g: Game, x: number, z: number, fromY: number): number {
  const bvh = g.world.collider
  const ground = g.world.heightAt(x, z)
  if (!bvh) return ground
  _ray.origin.set(x, fromY, z)
  _ray.direction.set(0, -1, 0)
  const hit = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, fromY - ground + 2) as { point: THREE.Vector3 } | null
  return hit ? Math.max(hit.point.y, ground) : ground
}
const _ray = new THREE.Ray()

/** 画心那幅画 → 整个屏幕的镜头：视角放大到画心正好装下那幅画，画心不在正中时把镜头转过去一点 */
export function cameraView(g: Game, def: SeatDef, W = window.innerWidth, H = window.innerHeight): View {
  const win = mountWindow(def.format, W, H)
  const fov = cameraFovFor(def.view.fov, win, H)
  const pos = new THREE.Vector3(...def.view.pos)
  const d = new THREE.Vector3(...def.view.target).sub(pos)
  const dist = d.length()
  d.normalize()
  const tanV = Math.tan((fov * Math.PI) / 360)
  const ox = win.x + win.w / 2 - W / 2
  const oy = win.y + win.h / 2 - H / 2
  // 画心偏右：镜头往左转；画心偏下：镜头往上抬
  const yaw = Math.atan2(-d.x, -d.z) + Math.atan(((2 * ox) / H) * tanV)
  const pitch = Math.asin(clamp(d.y, -1, 1)) + Math.atan(((2 * oy) / H) * tanV)
  const f = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
  return safeView(g, { pos, target: pos.clone().addScaledVector(f, dist), fov }, 1.2)
}

export default function createSeats(g: Game): System {
  let ui: UiExt | null = null
  const resolved: Resolved[] = []
  let stoneTops: number[] = []
  const sit: SitState = { on: false, kind: 'cross', drop: 0 }
  /** 正坐着的那一处（起身的过程中也算，直到交还控制） */
  let current: { r: Resolved; view: View } | null = null

  // ── 时间流速的缓动（场景收场后还要接着走完，所以放在系统里） ──
  const tl = { active: false, from: 1, to: 1, t: 0, dur: 1, saved: 1, holding: false }
  /** 坐着的延时：从 from 起 LAPSE_RAMP 秒加到 lapseRate()（之后一直跟着太阳高度走）；null = 没在延时 */
  let lapse: { t: number; from: number } | null = null
  const easeTime = (to: number, dur: number) => {
    tl.from = g.env.timeScale
    tl.to = to
    tl.t = 0
    tl.dur = dur
    tl.active = true
  }

  const sealed = (id: string) => (g.save.data.seats ?? []).includes(id)

  function resolve(): void {
    if (resolved.length) return
    let si = 0
    for (const def of SEATS) {
      let y: number
      if (def.stone) y = stoneTops[si++] ?? g.world.heightAt(def.at[0], def.at[1])
      else y = probeDown(g, def.at[0], def.at[1], def.probeY ?? g.world.heightAt(def.at[0], def.at[1]) + 3)
      const seat = new THREE.Vector3(def.at[0], y, def.at[1])
      const sy = probeDown(g, def.stand[0], def.stand[1], Math.max(y, g.world.heightAt(def.stand[0], def.stand[1])) + 1.5)
      resolved.push({ def, seat, stand: new THREE.Vector3(def.stand[0], sy, def.stand[1]) })
    }
    // 长卷上画坐过的人：坐处、印文、末一句诗
    setMapSeats(resolved.map((r) => ({ id: r.def.id, pos: r.seat, seal: r.def.seal, line: r.def.verse[r.def.verse.length - 1] })))
    for (const r of resolved) {
      g.interact?.add({
        id: `seat:${r.def.id}`,
        pos: r.seat,
        radius: REACH,
        label: '坐',
        when: () => !g.player.carrying && !current,
        act: () => void sitDown(r),
      })
    }
  }

  async function sitDown(r: Resolved): Promise<void> {
    if (!g.interact || current) return
    const view = cameraView(g, r.def)
    current = { r, view }
    const how = await g.interact.play(seatScene(r, view))
    if (how === 'refused') current = null
  }

  /** 坐下来、看、起身。构造时不动任何东西：一切都在 Cue 里 */
  function seatScene(r: Resolved, view: View): Scene {
    const def = r.def
    const c = new Cues()
    const s = g.player.state
    const pose: CarryPose = { pos: new THREE.Vector3(), yaw: 0 }
    const from = new THREE.Vector3()
    let fromYaw = 0
    let t = 0
    let standT = -1
    let done = false
    let moveReleased = false
    let verseEnd = Infinity
    let stamped = false
    const seen: Seen = { rain: false }
    const added = new Set<string>()
    let extraBusyUntil = 0

    c.at(0, () => {
      from.copy(s.position)
      fromYaw = s.yaw
      pose.pos.copy(from)
      pose.yaw = fromYaw
      g.player.carry(pose)
      sit.on = true
      sit.kind = def.kind
      sit.drop = def.drop
      g.player.rig.override({ pos: view.pos.clone(), target: view.target.clone(), fov: view.fov }, VIEW_BLEND)
      ui?.mount.setFoot(`<span class="lb-key">〔${keyLabel(g, 'interact')}〕</span>起身`)
      ui?.mount.open({ format: def.format, lines: def.verse.slice(), place: def.place, seal: def.seal, red: !!g.pigments?.has('red') })
      g.events.emit('seat:sit', { id: def.id })
      // 时间：记下原来的流速，裱好以后慢慢加快
      if (!tl.holding) tl.saved = g.env.timeScale
      tl.holding = true
    })
    c.at(0.25, () => g.audio?.play('ui.open', { volume: 0.7 }))
    c.at(LAPSE_AT, () => {
      tl.active = false
      lapse = { t: 0, from: g.env.timeScale }
    })
    c.at(3.1, () => {
      const dur = ui?.mount.inscribe(0) ?? 0
      verseEnd = t + dur
      g.audio?.play('brush', { volume: 0.5 })
    })

    const stand = () => {
      if (standT >= 0) return
      standT = 0
      sit.on = false
      ui?.mount.close()
      g.audio?.play('ui.close', { volume: 0.6 })
      lapse = null
      easeTime(tl.saved, TIME_BACK)
      g.events.emit('seat:stand', { id: def.id })
    }

    const release = () => {
      if (!g.player.carrying) return
      pose.pos.copy(r.stand)
      g.player.carry(null)
      // 人站稳了，镜头才“落”回旅人身后，望着画里望的方向（站起来的那一挪会让跟随相机的避让跳一下，先等它过去）。
      // 机位离人越远，落得越慢：擎天的画是从一百多米外看的
      const rig = g.player.rig
      rig.yaw = yawOf(view)
      rig.pitch = -0.16
      const far = view.pos.distanceTo(r.stand)
      rig.override(null, clamp(1.6 + far / 45, 2.2, 4))
    }

    return {
      name: 'seat',
      skippable: false,
      update(dt) {
        t += dt
        c.update(dt)
        if (done) return true
        const inp = g.input

        if (standT < 0) {
          // 坐下去：0.8 秒挪到坐面上、转过身
          const k = smootherstep(0, 0.8, t)
          pose.pos.lerpVectors(from, r.seat, k)
          // 挪的路上抬一点（跨上石头、坐上凳子）
          pose.pos.y += Math.sin(Math.PI * k) * 0.12
          pose.yaw = fromYaw + angleDelta(fromYaw, def.yaw) * k

          // 第一次在这儿坐：题完了，钤印
          if (!stamped && t > verseEnd + 0.45 && !sealed(def.id)) {
            stamped = true
            ui?.mount.stamp()
            g.audio?.play('seal')
            const save = g.save.data
            save.seats = [...(save.seats ?? []), def.id]
            g.save.commit()
          }

          // 坐着时来了特别的时辰、天气：添一行（每样一次）
          if (g.env.rain > 0.5) seen.rain = true
          if (t > verseEnd + 2 && t > extraBusyUntil && def.extras) {
            for (const ex of def.extras) {
              if (added.has(ex.key) || !ex.when(g, seen)) continue
              added.add(ex.key)
              let d = 0
              for (const line of ex.lines) d = ui?.mount.addLine(line) ?? 0
              extraBusyUntil = t + d + 1.5
              g.audio?.play('brush', { volume: 0.45 })
              break
            }
          }

          // 起身：走、跳、松手、再按一下（坐下那一下按着的不算；进来时推着的方向键要先松开）
          const mv = Math.hypot(inp.move.x, inp.move.y)
          if (mv < 0.25) moveReleased = true
          if (t > 0.9 && ((moveReleased && mv > 0.5) || inp.pressed('jump') || inp.pressed('drop') || inp.pressed('interact'))) stand()
          return false
        }

        // 起身：0.75 秒站起来、挪到旁边站好，交还控制
        standT += dt
        const k = smootherstep(0.1, 0.75, standT)
        pose.pos.lerpVectors(r.seat, r.stand, k)
        pose.pos.y += Math.sin(Math.PI * k) * 0.1
        if (standT >= 0.8) release()
        if (standT >= 0.95) {
          done = true
          current = null
          return true
        }
        return false
      },
      finish() {
        if (done) return
        done = true
        c.flushMust()
        sit.on = false
        if (g.player.carrying) release()
        ui?.mount.close()
        // 被打断：时间立刻回到原来的流速
        tl.active = false
        lapse = null
        if (tl.holding) g.env.timeScale = tl.saved
        tl.holding = false
        current = null
      },
    }
  }

  function seatPositions() {
    return resolved.map((r) => ({ id: r.def.id, seat: r.seat.toArray(), stand: r.stand.toArray(), yaw: r.def.yaw }))
  }
  // 调试 / 测试：window.__lb.seats
  let overlaid = false
  const seatsDebug = {
    seated: '',
    timeScale: 1,
    list: () => seatPositions(),
    view: (id: string) => {
      const d = SEATS.find((s) => s.id === id)
      if (!d) return null
      const v = cameraView(g, d)
      return { pos: v.pos.toArray(), target: v.target.toArray(), fov: v.fov }
    },
    /** 调机位：坐着时把这一处画心里的画换成另一个机位，立刻生效（不存，刷新就回去） */
    frame: (pos: [number, number, number], target: [number, number, number], fov: number) => {
      if (!current) return false
      const d = current.r.def
      d.view = { pos, target, fov }
      current.view = cameraView(g, d)
      g.player.rig.override({ pos: current.view.pos.clone(), target: current.view.target.clone(), fov: current.view.fov }, 0)
      return true
    },
  }

  return {
    name: 'seats',
    init() {
      // 坐石要在碰撞体合并之前摆好（主角、界面这时还没起来，留到第一帧再接）
      stoneTops = buildSeatStones(
        g,
        SEATS.filter((d) => d.stone).map((d) => ({ x: d.at[0], z: d.at[1], ...d.stone! })),
      )
      const lb = (window as unknown as { __lb?: Record<string, unknown> }).__lb
      if (lb) lb.seats = seatsDebug
    },
    update(dt) {
      // 碰撞体合并之后（第一帧）才找得到凳面、峰顶
      if (!resolved.length && g.world.collider) resolve()
      if (!g.player) return
      // 主角、界面都在座位系统之后才起来：第一帧再接上
      if (!overlaid) {
        overlaid = true
        g.player.overlay('sit', sitPose(sit))
        ui = isUiExt(g.ui) ? g.ui : null
      }
      if (lapse) {
        lapse.t += dt
        const k = smootherstep(0, LAPSE_RAMP, lapse.t)
        g.env.timeScale = lapse.from + (lapseRate(g.env.sunDir.y) - lapse.from) * k
      } else if (tl.active) {
        tl.t += dt
        const k = smootherstep(0, 1, tl.t / tl.dur)
        g.env.timeScale = tl.from + (tl.to - tl.from) * k
        if (tl.t >= tl.dur) {
          tl.active = false
          g.env.timeScale = tl.to
          if (tl.to === tl.saved && !current) tl.holding = false
        }
      }
      seatsDebug.seated = current ? current.r.def.id : ''
      seatsDebug.timeScale = g.env.timeScale
    },
    resize() {
      // 改了窗口大小：画心变了，镜头跟着重算
      if (current && sit.on) {
        current.view = cameraView(g, current.r.def)
        g.player.rig.override({ pos: current.view.pos.clone(), target: current.view.target.clone(), fov: current.view.fov }, 0.4)
      }
    },
  }

}
