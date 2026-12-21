// 界面系统。
//
// 画面上几乎什么都没有：气（一笔横画，花气时才出现）、走到矿点前的一行〔E〕研色、
// 认出一处地方时右上角竖排的地名、第一次遇到某件事时左下角的一句提示。
// 其余的都在“过场”里：卷首的标题与展卷、开场的题字、研色时的大字、结尾的小卡。
// 另有两层要停下游戏的：长卷（M / Tab）与暂歇（Esc）。
//
// 流程（什么时候出标题、什么时候研色……）在 game/flow.ts；这里只管画面上的字和层，
// 通过 UiExt 把更多的口子交给 flow。

import type { Game, PigmentId, System, UiApi } from '../core/types'
import { EndCard, Inscription, PigmentCard, PlaceCard, Prompt, SkipMark, Whisper } from './cards'
import { Hints, keyLabel } from './hints'
import { ScrollMap } from './map'
import { Mount } from './mount'
import { canToggleFullscreen, PauseMenu } from './pause'
import { platform } from '../platform'
import { QiStroke } from './qi'
import { applyAssist, applySettings, loadSettings, setXinshou } from './settings'
import { debugExt } from '../core/debug-ext'
import { Theme } from './theme'
import { TitleScreen } from './title'
import { el, InkText, seg } from './util'
import { BossCard } from './bosscard'
import { LockMark, VitalHud } from './vital'
import './ui.css'

/** flow 用的扩展接口（UiApi 之外） */
export interface UiExt extends UiApi {
  readonly ext: true
  readonly title: TitleScreen
  readonly hints: Hints
  readonly theme: Theme
  readonly map: ScrollMap
  /** 坐看时的装裱（见 mount.ts、game/seats.ts） */
  readonly mount: Mount
  /** 过场中：收起提示、交互提示、地名（排队等着）、气；长卷打不开 */
  setCinematic(on: boolean): void
  readonly cinematic: boolean
  /** 右侧竖写一句；返回总时长（写 + 停 + 淡出） */
  inscribe(text: string, hold?: number, side?: 'right' | 'left'): number
  inscribeStop(): void
  pigmentCard(id: PigmentId, place: string): void
  pigmentCardHide(): void
  endCard(): void
  endCardHide(): void
  /** 落款：卡下面浮出〔E〕落款，等人按 */
  endCardWait(): void
  /** 落款：把“留白”这方印按在卡上（只按一次） */
  endCardStamp(): void
  readonly endCardStamped: boolean
  /** 研色时：亮出气，再长出新的一截 */
  qiGrow(fromMax: number, toMax: number): void
  place(name: string): void
  /** 按住略过的进度 0..1 */
  skip(progress: number): void
  whisper(text: string, seconds?: number): void
  /** 长卷或暂歇开着 */
  readonly overlayOpen: boolean
  /** flow 交进来的“立刻存一次”（暂歇里收卷时调；交战中、过场里它自己不存，返回 false） */
  setSaveNow(fn: () => boolean): void
}

export function isUiExt(ui: UiApi | undefined): ui is UiExt {
  return !!ui && (ui as Partial<UiExt>).ext === true
}

/** 整屏淡到绢色（夜里是青纸色）。按游戏时间走。 */
class FadeLayer {
  readonly el: HTMLDivElement
  v = 0
  private from = 0
  private to = 0
  private dur = 0
  private t = 0
  private delay = 0
  private waiting: (() => void)[] = []

  constructor(parent: HTMLElement) {
    this.el = el('div', 'lb-fade', parent)
  }

  go(to: number, seconds: number, delay = 0): Promise<void> {
    this.flush()
    this.from = this.v
    this.to = to
    this.dur = Math.max(0, seconds)
    this.t = 0
    this.delay = delay
    if (this.dur === 0 && delay === 0) {
      this.v = to
      this.apply()
      return Promise.resolve()
    }
    return new Promise((r) => this.waiting.push(r))
  }

  private flush(): void {
    const w = this.waiting
    this.waiting = []
    for (const r of w) r()
  }

  update(dt: number): void {
    if (this.waiting.length || this.v !== this.to) {
      if (this.delay > 0) this.delay -= dt
      else {
        this.t += dt
        const k = this.dur > 0 ? Math.min(1, this.t / this.dur) : 1
        const e = k * k * (3 - 2 * k)
        this.v = this.from + (this.to - this.from) * e
        if (k >= 1) {
          this.v = this.to
          this.flush()
        }
      }
    }
    this.apply()
  }

  private apply(): void {
    this.el.style.opacity = this.v.toFixed(3)
    this.el.style.display = this.v > 0.001 ? '' : 'none'
  }
}

/** UiApi.caption：屏幕中央逐行浮现的题字（给别的模块用；本模块自己的过场用 Inscription） */
class Captions {
  private root: HTMLDivElement
  private lines: InkText[] = []
  private t = -1
  private hold = 2
  private vertical = false
  private done: (() => void) | null = null

  constructor(parent: HTMLElement) {
    this.root = el('div', 'lb-captions lb-mist', parent)
    this.root.style.opacity = '0'
  }

  show(lines: string[], hold: number, vertical: boolean): Promise<void> {
    this.done?.()
    this.root.textContent = ''
    this.root.classList.toggle('lb-vert-block', vertical)
    this.lines = lines.map((l) => new InkText(vertical ? 'lb-caption-line lb-vert' : 'lb-caption-line', this.root, l))
    this.t = 0
    this.hold = hold
    this.vertical = vertical
    return new Promise((r) => (this.done = r))
  }

  update(dt: number): void {
    if (this.t < 0) return
    this.t += dt
    const per = 1.6
    const n = this.lines.length
    this.lines.forEach((l, i) => l.reveal(seg(this.t, i * per, i * per + 1.3)))
    const end = n * per + this.hold
    const a = Math.min(1, this.t / 0.4) * (1 - seg(this.t, end, end + 1.2))
    this.root.style.opacity = a.toFixed(3)
    if (this.t >= end + 1.2) {
      this.t = -1
      this.root.textContent = ''
      const d = this.done
      this.done = null
      d?.()
    }
  }
}

export default function createUi(g: Game): System {
  const root = document.getElementById('ui') as HTMLDivElement
  const theme = new Theme(root)
  const hud = el('div', 'lb-layer lb-hud', root)
  const cine = el('div', 'lb-layer lb-cine', root)
  // 装裱垫在过场的字下面（略过的提示、结尾的小卡都在它上面）
  const mount = new Mount(cine)
  const qi = new QiStroke(hud)
  const vital = new VitalHud(hud, g)
  const lockMark = new LockMark(hud)
  const bossCard = new BossCard(hud, g)
  const prompt = new Prompt(hud)
  const placeCard = new PlaceCard(hud)
  const hints = new Hints(g, hud)
  const toastW = new Whisper(hud, '')
  const inscrR = new Inscription(cine)
  const inscrL = new Inscription(cine, 'lb-left')
  const pigCard = new PigmentCard(cine)
  const endCard = new EndCard(cine)
  const captions = new Captions(cine)
  const skipMark = new SkipMark(cine)
  const fade = new FadeLayer(root)
  const centerW = new Whisper(root, 'lb-center')
  const title = new TitleScreen(g, root)
  const map = new ScrollMap(g, root)
  const pause = new PauseMenu(g, root)

  let cinematic = false
  let drownAt = -100
  let wasLocked = false
  let lastEdge = 0
  let edgeSaidAt = -1e9

  const api: UiExt = {
    ext: true,
    title,
    hints,
    theme,
    map,
    mount,

    toast(text, seconds = 3.5) {
      toastW.say(text, seconds + 1.2)
    },
    prompt(text, key = 'E') {
      // 别的模块传进来的是键盘上的键名；交互键按当前设备换成对应的名字
      const k = key === 'E' ? keyLabel(g, 'interact') : key
      prompt.set(text, `〔${k}〕`)
    },
    caption(lines, opts = {}) {
      return captions.show(lines, opts.hold ?? 2, !!opts.vertical)
    },
    fade(to, seconds) {
      if (to >= 0.99) drownAt = g.time
      return fade.go(to, seconds)
    },
    setHudVisible(visible) {
      root.style.display = visible && !g.flags.noUi ? '' : 'none'
    },

    setCinematic(on) {
      if (on === cinematic) return
      cinematic = on
      if (on) {
        hints.suspend()
        prompt.set(null, '')
      }
    },
    get cinematic() {
      return cinematic
    },
    inscribe(text, hold = 3.5, side = 'right') {
      const w = side === 'left' ? inscrL : inscrR
      w.write(text, hold)
      return w.duration
    },
    inscribeStop() {
      inscrR.stop()
      inscrL.stop()
    },
    pigmentCard(id, place) {
      pigCard.show(id, place)
    },
    pigmentCardHide() {
      pigCard.hide()
    },
    endCard() {
      endCard.show()
    },
    endCardHide() {
      endCard.hide()
    },
    endCardWait() {
      endCard.await(`<span class="lb-key">〔${keyLabel(g, 'interact')}〕</span>落款`)
    },
    endCardStamp() {
      endCard.stamp()
    },
    get endCardStamped() {
      return endCard.stamped
    },
    qiGrow(fromMax, toMax) {
      qi.grow(fromMax, toMax)
    },
    place(name) {
      placeCard.show(name)
    },
    skip(p) {
      skipProgress = p
    },
    whisper(text, seconds = 4) {
      toastW.say(text, seconds)
    },
    get overlayOpen() {
      return map.isOpen || pause.isOpen
    },
    setSaveNow(fn) {
      pause.setSaveNow(fn)
    },
  }
  let skipProgress = 0
  let assistDone = false
  let lockAllow = false
  /** 锁着的那只此刻从镜头看不看得见（跟随相机的锁定在 player/lock.ts；没有就当看得见） */
  const lockVisible = (): boolean => {
    const lock = g.player?.rig.lock
    return lock ? lock.visible : true
  }

  // 落水：画面淡成绢色时，正中写一句；停一停，再淡回来
  g.events.on('player:respawn', () => {
    if (g.time - drownAt > 8) return
    drownAt = -100
    fade.go(1, 0)
    void fade.go(0, 1.2, 1.9)
    centerW.say('一口气没接上。', 4.6)
  })
  // 走到画的边上：此处尚未落笔
  g.events.on('edge:near', (e) => {
    const a = Number.isFinite(e.amount) ? e.amount : 0
    if (a > 0.3 && lastEdge <= 0.3 && g.time - edgeSaidAt > 90 && !cinematic) {
      edgeSaidAt = g.time
      toastW.say('此处尚未落笔。', 4.6)
    }
    lastEdge = a
  })

  return {
    name: 'ui',
    init() {
      g.ui = api
      // 字体：等它到了再揭开题名（不然先闪一下系统字体）；加载失败就用系统字体，不卡
      if (document.fonts?.load) {
        g.assets.track(
          Promise.all([document.fonts.load('1em "Liubai Title"', '留白'), document.fonts.load('1em "Liubai Text"', '卷首')]),
          '字体',
        )
      }
      // 鼠标没锁住时（例如按 Esc 从暂歇回来），在画面上点一下就锁回去
      g.canvas.addEventListener('pointerdown', () => {
        if (g.paused || title.visible || map.isOpen || pause.isOpen) return
        if (!g.input.locked) g.input.requestLock()
      })
      pause.setOnResume(() => {
        if (g.flags.harness || g.input.device !== 'keyboard') return
        // 用 Esc 回来的，鼠标还没锁；说一声怎么锁回去
        setTimeout(() => {
          if (!g.input.locked && !pause.isOpen && !map.isOpen) toastW.say('点一下画面，就能环顾。', 4.2)
        }, 400)
      })
      if (g.flags.noUi) root.style.display = 'none'
      hints.load(g.save.data.hints)
      applySettings(g, loadSettings())
      // 桌面版：全屏和失焦暂歇
      const plat = platform()
      // 全屏按设备记着（暂歇 → 设置 → 全屏，或 F11）：开局照上回的样子。harness 下不动窗口
      if (canToggleFullscreen() && !g.flags.harness && plat.device.get<unknown>('fullscreen', false) === true) void plat.fullscreen.set(true)
      // 桌面版的窗口失焦（Cmd+Tab、点了别的程序）就打开暂歇：原来只在鼠标锁丢了时开，只拿手柄的人切走了游戏照跑。
      // 网页里不做（切走标签页本来就停帧；点地址栏、开发者工具不该停）；
      // harness 下永远不做（录像和测试是一步步推进的）；noui 下也不做（暂歇看不见，等于无声地卡住）
      if (plat.name !== 'browser' && !g.flags.harness && !g.flags.noUi) {
        window.addEventListener('blur', () => {
          if (g.paused || title.visible || map.isOpen || pause.isOpen) return
          pause.open()
        })
      }
      // 调试：心手倍率（不经歇处，手动给一个看效果）
      debugExt('xinshou', (mul: number) => {
        setXinshou(g, mul)
        return g.combat ? { ...g.combat.assist } : null
      })
    },
    update(dt) {
      // 难度、心手写进 g.combat.assist：combat 可能比界面晚 init，第一次见到它时套一次
      if (!assistDone && g.combat) {
        assistDone = true
        applyAssist(g)
      }
      theme.update(g)
      const paused = g.paused

      // —— 两层要停下游戏的 ——
      const locked = g.input.locked
      if (pause.isOpen) pause.update()
      else if (map.isOpen) {
        if (g.input.pressed('map') || g.input.pressed('pause') || g.input.pressed('drop')) map.close()
      } else if (!paused && !title.visible) {
        const playing = !cinematic
        // 刚关上暂歇的那一下，Esc 可能还按着：松开之前不再打开
        if (pause.blockReopen && !g.input.down('pause')) pause.blockReopen = false
        // 正在用的手柄断了也打开暂歇
        if ((g.input.pressed('pause') && !pause.blockReopen) || g.input.padLost) pause.open()
        else if (wasLocked && !locked && !g.flags.harness) pause.open()
        else if (playing && g.input.pressed('map')) map.open()
      }
      wasLocked = locked
      // 平时（游戏在跑）顺手把长卷预先做好，打开时就不卡
      map.update(!title.visible && !paused)
      // 长卷、暂歇打开时，画面上的小字都先收起来（暂停时 dt = 0，它们自己的淡出走不动）
      root.classList.toggle('lb-overlay', map.isOpen || pause.isOpen)

      // —— 过场与界面，按游戏时间 ——
      const s = g.player?.state
      const hudAllow = !cinematic && !title.visible && !map.isOpen && !pause.isOpen
      title.update(dt)
      if (s) qi.update(dt, s, theme.ink, hudAllow)
      if (s) vital.update(dt, g, s, theme.ink, hudAllow)
      lockAllow = hudAllow
      bossCard.update(dt, theme.ink, !title.visible && !map.isOpen && !pause.isOpen)
      prompt.update(dt, hudAllow)
      placeCard.update(dt, hudAllow)
      hints.update(dt, hudAllow)
      toastW.update(dt)
      inscrR.update(dt)
      inscrL.update(dt)
      pigCard.update(dt)
      endCard.update(dt)
      captions.update(dt)
      mount.update(dt)
      skipMark.update(dt, skipProgress)
      fade.update(dt)
      centerW.update(dt)
    },
    lateUpdate(dt) {
      // 锁定的点要跟这一帧的镜头（镜头在 player 的 lateUpdate 里摆好，ui 排在它后面）
      lockMark.update(dt, g, lockAllow, lockVisible())
    },
    resize() {
      qi.resize()
      vital.resize()
      bossCard.resize()
      map.resize()
      mount.resize()
    },
  }
}
