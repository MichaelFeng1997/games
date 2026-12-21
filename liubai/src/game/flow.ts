// 游戏流程：卷首（标题、展卷、开场）→ 游走 → 五次研色 → 结尾 → 接着游走。
//
// 每一段过场都是一个 Scene（见 scene.ts）：按游戏时间推进（update(dt)），随时可以“演完”（finish()）——
// 按住任意键略过、或被打断时，都走 finish()，把游戏放回正常的样子：交还控制、交还镜头、恢复时间流速。
// 别的系统的小过场经 g.interact.play() 也交给这里的播放器演（flow 在 init 时把它交给 interact）。
//
// 研色的提示和按键由 g.interact 统一挑选（矿点登记成优先级最高的一件）；按下时记一笔，
// 仍在 flow 自己这一帧的同一个位置开演，所以过场的每一拍都和从前同一帧。
//
// 自动化（harness / skipIntro）时没有标题和开场，一开始就能控制。URL 加 flow=title 可以强制走一遍卷首。

import { angleDelta, smootherstep } from '../core/math'
import { PIGMENT_ORDER, type Game, type PigmentId, type PigmentSite, type System } from '../core/types'
import { isUiExt, type UiExt } from '../ui/index'
import { UNROLL_SECONDS } from '../ui/title'
import { Journal } from './journal'
import { Cues, type Scene, type SceneRunner } from './scene'
import { ceremonyShots, endingDrift, INTRO, kneelSpot, returningTitle, TITLE_A, TITLE_B, wispBeat, yawOf, type View } from './shots'

/** 离矿点多近可以研色 */
const REACH = 3.2
/** 按住多久算“略过” */
const SKIP_HOLD = 1.3
const STAMINA_STEP = 20

export default function createFlow(g: Game): System {
  let ui: UiExt | null = null
  let journal: Journal
  let phase: 'boot' | 'title' | 'scene' | 'play' = 'boot'
  let scene: Scene | null = null
  /** interact.play() 演的过场收场时要通知的人 */
  let sceneEnd: ((how: 'done' | 'skipped') => void) | null = null
  let afterTitle: 'intro' | 'resume' = 'intro'
  let near: PigmentId | null = null
  /** g.interact 里矿点的 id → 矿点 */
  const siteById = new Map<string, PigmentSite>()
  /** 这一帧在矿点前按了 E（interact 先于 flow 更新，记在这里，由 checkSites 开演） */
  let pendingSite: PigmentSite | null = null
  let holdT = 0
  let released = false
  let ceremoniesDone = 0
  const q = new URLSearchParams(location.search)
  const forceTitle = q.get('flow') === 'title'

  const rig = () => g.player.rig
  const ov = (vw: View | null, blend: number) => rig().override(vw ? { pos: vw.pos.clone(), target: vw.target.clone(), fov: vw.fov } : null, blend)

  /** 交还控制与界面（镜头各自处理：自然演完时镜头早已在混回去的路上，不要打断它） */
  const handBack = () => {
    g.player.setControl(true)
    ui?.setCinematic(false)
  }

  // ───────────────────────────── 开场 ─────────────────────────────

  function introScene(): Scene {
    const c = new Cues()
    let done = false
    const lines = ['这卷山水，画师只勾了墨稿。', '他在卷首点了一个小人，就搁了笔。', '颜料还在山里。']
    // 展卷与第一幕同时开始：卷轴滚过去，露出的是这一幕
    ov(INTRO.a2, 13)
    c.at(3.4, () => ui?.inscribe(lines[0], 2.6))
    c.at(9.4, () => ov(INTRO.b, 7.5))
    c.at(12.6, () => ui?.inscribe(lines[1], 2.4))
    c.at(19.6, () => void ui?.fade(1, 0.8))
    c.at(20.5, () => {
      ov(INTRO.c1, 0)
      ov(INTRO.c2, 9)
      void ui?.fade(0, 1.1)
    })
    c.at(21.2, () => ui?.inscribe(lines[2], 2.8))
    // 末了一拍：落回旅人身后，隔湖望最近的一缕颜色（石绿或赭石），题一句；再交还
    const beat = wispBeat(g, g.player.state.position)
    const faceBeat = () => {
      if (!beat) return
      rig().yaw = yawOf(beat.view)
      rig().pitch = -0.06
    }
    if (beat) {
      c.at(24.4, () => ov(beat.view, 3.2))
      c.at(26.3, () => ui?.inscribe(BEAT_LINE[beat.site.id] ?? BEAT_LINE.green, 2.6))
      c.at(29.1, () => {
        faceBeat()
        ov(null, 2.4)
      })
      c.at(31.5, () => finishIntro(), true)
    } else {
      c.at(27.0, () => ov(null, 4.2))
      c.at(30.4, () => finishIntro(), true)
    }
    const finishIntro = () => {
      if (done) return
      done = true
      handBack()
      startPlay()
    }
    return {
      name: 'intro',
      skippable: true,
      update(dt) {
        c.update(dt)
        return done
      },
      finish() {
        if (done) return
        ui?.inscribeStop()
        void ui?.fade(0, 0.6)
        // 略过时：镜头从当下的位置缓缓落到旅人身后（望着最近的那一缕）
        c.flushMust()
        faceBeat()
        ov(null, 1.6)
      },
    }
  }

  /** 回来的人：展开，镜头落到他身后，交还控制 */
  function resumeScene(): Scene {
    const c = new Cues()
    let done = false
    c.at(1.2, () => ov(null, 3.6))
    c.at(4.2, () => {
      done = true
      handBack()
      startPlay()
    }, true)
    return {
      name: 'resume',
      skippable: false,
      update(dt) {
        c.update(dt)
        return done
      },
      finish() {
        if (done) return
        c.flushMust()
        ov(null, 1.2)
      },
    }
  }

  function startPlay(): void {
    const save = g.save.data
    if (!save.introDone) {
      save.introDone = true
      g.save.commit()
    }
    phase = 'play'
    flowDebug.phase = 'play'
    g.events.emit('game:start', {})
  }

  // ───────────────────────────── 研色 ─────────────────────────────

  function ceremony(site: PigmentSite): Scene {
    const s = g.player.state
    // 跪到研石跟前（手正好落在研石上）。挪了一步的，镜头一刀切到近景、再推近，看不出他挪过
    const kneel = kneelSpot(g, site, s.position)
    const moved = Math.hypot(kneel.pos.x - s.position.x, kneel.pos.z - s.position.z) > 0.25
    g.player.teleport(kneel.pos, kneel.yaw)
    const at = kneel.pos.clone()
    const shots = ceremonyShots(g, site, at)
    const last = g.pigments.count === PIGMENT_ORDER.length - 1
    const oldMax = s.staminaMax
    const c = new Cues()
    let done = false
    let timeEase: { from: number; delta: number; t: number; dur: number } | null = null
    const savedScale = g.env.timeScale
    /** 结尾的落款：等着人按 E（每帧问一次；只有结尾有） */
    let stampWait: (() => void) | null = null

    g.player.setControl(false)
    ui?.setCinematic(true)
    ui?.prompt(null)
    if (moved) rig().override({ pos: shots.close.pos.clone(), target: shots.close.target.clone(), fov: shots.close.fov }, 1.3, shots.closeFrom)
    else ov(shots.close, 1.3)
    // 这一下：avatar 跪下研色，声音研磨、晕色，颜色从矿点洇开
    g.pigments.grant(site.id, site.pos.clone())
    g.audio?.play('seal')

    c.at(2.1, () => ov(shots.wide, last ? 7.5 : 6.4))
    // 研完起身，转过去望颜色漫去的那一边（结尾：背对镜头望整个山谷）
    const lookYaw = Math.atan2(-(shots.look.x - at.x), -(shots.look.z - at.z))
    const turnPose = { pos: at.clone(), yaw: kneel.yaw, move: 'still' as const }
    let turnT = -1
    let turnFrom = kneel.yaw
    const endTurn = () => {
      if (turnT < 0) return
      turnT = -1
      turnPose.yaw = lookYaw
      g.player.carry(null)
    }
    c.at(2.9, () => {
      turnPose.pos.copy(s.position)
      turnPose.yaw = turnFrom = s.yaw
      turnT = 0
      g.player.carry(turnPose)
    })
    c.at(3.0, () => ui?.pigmentCard(site.id, site.place))
    c.at(4.4, () => {
      g.player.addStaminaMax(STAMINA_STEP)
      ui?.qiGrow(oldMax, g.player.state.staminaMax)
    }, true)

    if (!last) {
      c.at(8.4, () => ui?.pigmentCardHide())
      c.at(8.6, () => {
        // 交还时，跟随相机望着大景望的方向：镜头是“落”回旅人身后，不是转一大圈
        faceWide()
        ov(null, 2.2)
      })
      c.at(9.9, () => {
        g.player.setControl(true)
        ui?.setCinematic(false)
      }, true)
      c.at(11.0, () => {
        done = true
        ceremoniesDone++
        if (ceremoniesDone === 1 || g.pigments.count === 1) ui?.hints.request('map')
        ui?.map.invalidate()
        journal.mark()
      }, true)
    } else {
      // 第五种：结尾。天色往夜里走，线一根根变成金的，星出来；题一句，落一张小卡
      const drift = endingDrift(shots.wide)
      c.at(6.0, () => {
        g.events.emit('game:ending', {})
        const tod = g.env.timeOfDay
        const target = 0.885
        const night = g.env.night
        if (night < 0.85) {
          const delta = (((target - tod) % 1) + 1) % 1
          timeEase = { from: tod, delta, t: 0, dur: 21 }
          g.env.timeScale = 0
        }
      })
      c.at(8.6, () => ui?.pigmentCardHide())
      c.at(10.0, () => ov(drift, 20))
      c.at(14.0, () => ui?.inscribe('卷首，至此画完。', 2.6, 'left'))
      // 落款：题字写完，小卡出来；卡上的字写完，那方印等人来按（〔E〕落款）。这卷画最后一笔是玩的人自己的。
      // 十秒不按，印自己落下，结尾不会卡住。略过时不补这一下（卡已经收了）
      let stamped = false
      const stamp = () => {
        if (stamped) return
        stamped = true
        stampWait = null
        ui?.endCardStamp()
        g.audio?.play('seal')
      }
      c.at(18.0, () => ui?.endCard())
      c.at(22.2, () => {
        ui?.endCardWait()
        stampWait = () => {
          if (g.input.pressed('interact')) stamp()
        }
      })
      c.at(32.2, stamp)
      c.at(35.0, () => ui?.endCardHide())
      c.at(36.4, () => {
        faceWide()
        ov(null, 3.4)
      })
      c.at(38.6, () => {
        g.player.setControl(true)
        ui?.setCinematic(false)
      }, true)
      c.at(39.6, () => {
        done = true
        g.save.data.endingDone = true
        ui?.map.invalidate()
        journal.mark()
        journal.commit()
      }, true)
    }

    const faceWide = () => {
      const r = rig()
      r.yaw = yawOf({ pos: at, target: shots.look })
      r.pitch = -0.16
    }

    const endTimeEase = () => {
      if (!timeEase) return
      g.env.setTime(timeEase.from + timeEase.delta)
      g.env.timeScale = savedScale
      timeEase = null
    }

    return {
      name: last ? 'ending' : 'ceremony',
      // 第一次看的人多半不会想略过；但按住不放也能略过（例如又看了一遍）
      skippable: true,
      update(dt) {
        c.update(dt)
        stampWait?.()
        if (turnT >= 0) {
          turnT += dt
          turnPose.yaw = turnFrom + angleDelta(turnFrom, lookYaw) * smootherstep(0, 1, turnT / 1.6)
          if (turnT >= 1.6) endTurn()
        }
        if (timeEase) {
          timeEase.t += dt
          const k = smootherstep(0, 1, timeEase.t / timeEase.dur)
          g.env.setTime(timeEase.from + timeEase.delta * k)
          if (timeEase.t >= timeEase.dur) endTimeEase()
        }
        return done
      },
      finish() {
        if (done) return
        endTurn()
        ui?.pigmentCardHide()
        ui?.endCardHide()
        ui?.inscribeStop()
        endTimeEase()
        c.flushMust()
        faceWide()
        ov(null, 1.2)
        g.player.setControl(true)
        ui?.setCinematic(false)
      },
    }
  }

  // ───────────────────────────── 每帧 ─────────────────────────────

  function runScene(dt: number): void {
    if (!scene) return
    // 按住任意一个键（跳、交互……）不放：略过。走路的方向键不算——研色后人人都会急着往前推。
    // 要先松开过一次（按下开始的那一下不算）
    const inp = g.input
    const holding = PRESS_BUTTONS.some((b) => inp.down(b))
    if (!holding) released = true
    if (scene.skippable && released && holding) holdT += dt
    else holdT = Math.max(0, holdT - dt * 3)
    ui?.skip(scene.skippable ? holdT / SKIP_HOLD : 0)
    if (scene.skippable && holdT >= SKIP_HOLD) {
      holdT = 0
      ui?.skip(0)
      scene.finish()
      endScene('skipped')
      return
    }
    if (scene.update(dt)) endScene('done')
  }

  function startScene(sc: Scene, onEnd: ((how: 'done' | 'skipped') => void) | null = null): void {
    scene = sc
    sceneEnd = onEnd
    pendingSite = null
    phase = 'scene'
    flowDebug.phase = 'scene'
    flowDebug.scene = sc.name
    holdT = 0
    released = false
  }

  function endScene(how: 'done' | 'skipped'): void {
    const was = scene
    const cb = sceneEnd
    scene = null
    sceneEnd = null
    flowDebug.scene = ''
    ui?.skip(0)
    if (was && (was.name === 'intro' || was.name === 'resume')) {
      if (phase !== 'play') startPlay()
    } else if (phase === 'scene') phase = 'play'
    flowDebug.phase = phase
    cb?.(how)
  }

  /** 交给 g.interact 的过场播放器：游走时才能开演 */
  const runner: SceneRunner = {
    get busy() {
      return phase !== 'play'
    },
    run(sc, onEnd) {
      if (phase !== 'play') return false
      startScene(sc, onEnd)
      return true
    },
  }

  function checkSites(): void {
    const ia = g.interact
    let found: PigmentSite | null = null
    if (ia) {
      // 提示和挑选都由 interact 做；这里只认它挑中的是不是矿点
      const p = ia.picked
      found = p ? (siteById.get(p.id) ?? null) : null
    } else {
      // 交互系统没起来：自己看
      const s = g.player.state
      const canAct = s.control && (s.move === 'ground' || s.move === 'still') && !g.paused
      if (canAct) {
        for (const site of g.world.layout.pigments) {
          if (g.pigments.has(site.id)) continue
          if (site.pos.distanceTo(s.position) < REACH) found = site
        }
      }
    }
    const id = found?.id ?? null
    if (id !== near) {
      near = id
      g.events.emit('pigment:near', { id: near })
      if (!ia) g.ui?.prompt(near ? '研色' : null)
    }
    const go = ia ? pendingSite : found && g.input.pressed('interact') ? found : null
    pendingSite = null
    if (go) {
      near = null
      g.events.emit('pigment:near', { id: null })
      startScene(ceremony(go))
    }
  }

  /** 五处矿点登记给 g.interact：优先级 Infinity，旁边放什么都盖不过「研色」 */
  function registerSites(): void {
    const ia = g.interact
    if (!ia) return
    for (const site of g.world.layout.pigments) {
      const id = `pigment:${site.id}`
      siteById.set(id, site)
      ia.add({
        id,
        pos: site.pos,
        radius: REACH,
        label: '研色',
        priority: Infinity,
        when: () => !g.pigments.has(site.id),
        act: () => {
          if (phase === 'play') pendingSite = site
        },
      })
    }
    ia.setRunner(runner)
  }

  return {
    name: 'flow',
    init() {
      ui = isUiExt(g.ui) ? g.ui : null
      journal = new Journal(g)
      // 关窗、切走、收卷时立刻存一次，最后这几秒走的路不丢
      // （原来只有站稳时 10 秒一次的自动存档）。规矩和自动存档一样：只在画里玩着时存（卷首、过场里不存），
      // 交战中不存，位置只记站稳时的（journal.commit 自己看）。存档整份被换掉了（暂歇里“洗掉，重画”的 reset，
      // 或者测试自己摆了一份）就不写：不然刚洗掉的又被写回去
      const data0 = g.save.data
      const saveNow = (): boolean => {
        if (phase !== 'play' || ui?.cinematic || g.combat?.engaged || g.save.data !== data0) return false
        journal.commit()
        return true
      }
      ui?.setSaveNow(saveNow)
      window.addEventListener('pagehide', () => void saveNow())
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') saveNow()
      })
      // 自动化脚本从 __lb.flow 读流程状态
      const lb = (window as unknown as { __lb?: Record<string, unknown> }).__lb
      if (lb) lb.flow = flowDebug
      registerSites()
      const save = g.save.data
      // 存档里的气力上限与颜料数对不上（例如研色到一半关了页面）：补齐
      const want = Math.min(200, 100 + STAMINA_STEP * save.pigments.length)
      if (g.player && g.player.state.staminaMax < want) g.player.addStaminaMax(want - g.player.state.staminaMax)

      const showTitle = forceTitle || (!g.flags.skipIntro && !g.flags.noUi)
      if (!showTitle || !ui) {
        if (!save.introDone && !g.flags.noSave) {
          save.introDone = true
          g.save.commit()
        }
        phase = 'play'
        flowDebug.phase = 'play'
        g.events.emit('game:start', {})
        return
      }
      // 卷首：标题盖在活的山谷上
      phase = 'title'
      flowDebug.phase = 'title'
      g.player.setControl(false)
      ui.setCinematic(true)
      afterTitle = save.introDone && !forceTitle ? 'resume' : 'intro'
      if (forceTitle && q.get('returning') === '1') afterTitle = 'resume'
      const [a, b] = afterTitle === 'intro' ? [TITLE_A, TITLE_B] : returningTitle(g, g.player.state.position, g.player.state.yaw)
      ov(a, 0)
      ov(b, 45)
      ui.title.show()
    },
    update(dt) {
      if (g.paused) return
      if (phase === 'title') {
        if (ui?.title.takeStart()) {
          ui.title.unroll()
          startScene(afterTitle === 'intro' ? introScene() : resumeScene())
        }
        return
      }
      if (phase === 'scene') {
        runScene(dt)
        return
      }
      if (phase !== 'play') return

      checkSites()
      const live = !ui?.cinematic
      const fresh = journal.update(dt, live)
      for (const l of fresh) {
        g.events.emit('landmark:discover', { id: l.id, name: l.name, kind: l.kind })
        ui?.place(l.name)
      }
    },
  }
}

const PRESS_BUTTONS = ['jump', 'sprint', 'drop', 'interact', 'map', 'recenter'] as const

/** 开场末了那一拍的一句（卷首在湖南岸：石绿隔着湖，赭石在东边的坡上） */
const BEAT_LINE: Record<string, string> = {
  green: '近的一点，在湖那边，是石绿。',
  ochre: '近的一点，在东边坡上，是赭石。',
}

/** 给自动化脚本读的流程状态（window.__lb.flow，见 tools/scenarios/flow-*.mjs） */
export const flowDebug = { phase: 'boot' as 'boot' | 'title' | 'scene' | 'play', scene: '' }
