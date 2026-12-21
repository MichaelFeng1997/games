// 暂歇（Esc，或鼠标锁丢了；桌面版里窗口失焦也开）：继续 / 设置 / 重新开始（桌面版多一项收卷）；一张小小的按键卡。
// 键盘、鼠标、手柄都能操作。游戏停着（g.paused），所以这里的动画按真实时间（CSS 过渡）。
//
// 键盘走自己的 keydown（这样“继续”时能在用户手势里重新锁上鼠标）；手柄走游戏的输入轮询。

import { clamp } from '../core/math'
import type { Game } from '../core/types'
import { sealSvg } from './seal'
import { applySettings, loadSettings, QUALITY_NAMES, saveSettings, type Settings } from './settings'
import { DIFFICULTY, DIFFICULTY_ORDER, getDifficulty, getXinshou, setCombatPrefs } from './settings'
import { CINNABAR } from './theme'
import { el } from './util'
import './pause.css'
// 画质四档
import { QUALITY_MAX, type QualityIndex } from './settings'
// 平台适配层（src/platform）：收卷、全屏
import { platform } from '../platform'

type Page = 'menu' | 'settings' | 'confirm' | 'quit'

interface Item {
  el: HTMLElement
  /** 回车 / 点击 */
  act?: () => void
  /** 左右调节 */
  adjust?: (dir: number) => void
  /** 点击滑条：按位置设值 */
  setFrac?: (f: number) => void
}

const CONTROLS_KB: [string, string][] = [
  ['W A S D', '行走'],
  ['鼠标', '环顾'],
  ['空格', '跳 · 半空撑伞 · 攀时一纵'],
  ['Shift', '疾行'],
  ['C', '松手 · 收伞'],
  ['E', '研色'],
  ['M', '长卷'],
  ['R', '回正视角'],
  ['Esc', '暂歇'],
]
const CONTROLS_PAD: [string, string][] = [
  ['左摇杆', '行走'],
  ['右摇杆', '环顾'],
  ['A', '跳 · 半空撑伞 · 攀时一纵'],
  ['LT', '疾行'],
  ['B', '松手 · 收伞'],
  ['X', '研色'],
  ['Y', '长卷'],
  ['R3', '回正视角'],
  ['≡', '暂歇'],
]

/** 有了笔以后（提笔之后，或者正打着），按键卡换成这一套：回正那一行换成锁定，松手那一行加上让 */
const COMBAT_KB: [string, string][] = [
  ['左键', '轻笔 · 半空里是坠'],
  ['Q', '重笔，按住蓄'],
  ['右键', '撑：接 · 挡 · 扇'],
  ['R', '盯住 · 回正'],
]
const COMBAT_PAD: [string, string][] = [
  ['RB', '轻笔 · 半空里是坠'],
  ['RT', '重笔，按住蓄'],
  ['LB', '撑：接 · 挡 · 扇'],
  ['R3', '盯住 · 回正'],
]
/** 换成战斗那套时，原来的哪一行改成什么（键 → 说明；null = 拿掉） */
const COMBAT_SWAP: Record<string, string | null> = { C: '松手 · 收伞 · 地上是让', B: '松手 · 收伞 · 地上是让', R: null, R3: null }

/** 收卷：卷轴收起的声音放到这里再退出（存档在按下的那一下就写了） */
const QUIT_DELAY_MS = 700

/** 设置里有没有「全屏」：只在桌面版（网页的 HTML 全屏一按 Esc 就退，和暂歇抢键，不加）。ui/index.ts 开局恢复时也看它 */
export function canToggleFullscreen(): boolean {
  const p = platform()
  return p.name !== 'browser' && p.fullscreen.available
}

export class PauseMenu {
  private g: Game
  private root: HTMLDivElement
  private pages: Record<Page, HTMLDivElement>
  private items: Record<Page, Item[]> = { menu: [], settings: [], confirm: [], quit: [] }
  private page: Page = 'menu'
  private focus = 0
  private open_ = false
  private settings: Settings
  private controls: HTMLDivElement
  private seal: HTMLDivElement
  private controlsDevice = ''
  private stickX = 0
  private stickY = 0
  /** 关上之后，Esc 要先松开才能再打开（不然同一下按键会关了又开） */
  blockReopen = false
  private onResume: (() => void) | null = null
  /** flow 交进来的“立刻存一次”（收卷时用；交战中、过场里它自己不存） */
  private saveNow: (() => boolean) | null = null
  /** 此刻是不是全屏（桌面版；F11、Alt+Enter 切的也跟着变） */
  private fsOn = false
  /** 收卷了，等卷轴的声音放完就退出：这时什么键都不认 */
  private closing = false

  constructor(g: Game, parent: HTMLElement) {
    this.g = g
    this.settings = loadSettings()
    this.root = el('div', 'lb-pause', parent)
    const veil = el('div', 'lb-pause-veil', this.root)
    veil.addEventListener('pointerdown', (e) => e.preventDefault())

    const head = el('div', 'lb-pause-head', this.root)
    el('div', 'lb-pause-title lb-vert', head, '暂歇')
    this.seal = el('div', 'lb-pause-seal', head)

    const body = el('div', 'lb-pause-body', this.root)
    this.pages = {
      menu: el('div', 'lb-pause-page', body),
      settings: el('div', 'lb-pause-page lb-pause-settings', body),
      confirm: el('div', 'lb-pause-page lb-pause-confirm', body),
      quit: el('div', 'lb-pause-page lb-pause-confirm', body),
    }
    this.controls = el('div', 'lb-pause-controls', this.root)
    if (canToggleFullscreen()) {
      // 全屏按设备记（不进存档、不进云）。玩家按 F11、Alt+Enter 或 macOS 的菜单切的也记下；harness 下只重画、不记
      const p = platform()
      p.fullscreen.onChange((on) => {
        this.fsOn = on
        if (!g.flags.harness) p.device.set('fullscreen', on)
        this.refreshSettings()
      })
      void p.fullscreen.get().then((on) => {
        this.fsOn = on
        this.refreshSettings()
      })
    }
    this.build()

    window.addEventListener('keydown', (e) => this.onKey(e), true)
  }

  get isOpen(): boolean {
    return this.open_
  }

  /** 继续之后要做的事（index 用来提示“点一下画面”） */
  setOnResume(fn: () => void): void {
    this.onResume = fn
  }

  /** flow 交进来的“立刻存一次”（ui/index.ts 转交） */
  setSaveNow(fn: () => boolean): void {
    this.saveNow = fn
  }

  open(): void {
    if (this.open_) return
    this.open_ = true
    this.g.paused = true
    this.g.input.exitLock()
    this.settings = loadSettings()
    this.refreshSettings()
    const red = !!this.g.pigments?.has('red')
    this.root.classList.toggle('lb-red', red)
    this.seal.innerHTML = sealSvg('搁笔', red ? { kind: 'bai', color: CINNABAR } : { kind: 'zhu', color: '#1e1a18' })
    this.show('menu')
    this.renderControls()
    this.root.classList.add('lb-open')
    this.g.audio?.play('ui.paper')
  }

  close(relock: boolean): void {
    if (!this.open_ || this.closing) return
    this.open_ = false
    this.g.paused = false
    this.blockReopen = true
    this.root.classList.remove('lb-open')
    this.g.audio?.play('ui.back')
    if (relock) this.g.input.requestLock()
    this.onResume?.()
  }

  private show(p: Page): void {
    this.page = p
    for (const [k, v] of Object.entries(this.pages)) v.classList.toggle('lb-on', k === p)
    this.focus = p === 'confirm' || p === 'quit' ? 1 : 0
    this.paintFocus()
  }

  private build(): void {
    // —— 主菜单 ——
    const menu = this.pages.menu
    const add = (page: Page, parent: HTMLElement, cls: string, text: string, act: () => void): Item => {
      const e = el('div', `lb-pause-item ${cls}`, parent, text)
      const it: Item = { el: e, act }
      this.bindMouse(page, it)
      this.items[page].push(it)
      return it
    }
    add('menu', menu, '', '继续', () => this.close(true))
    add('menu', menu, '', '设置', () => {
      this.g.audio?.play('ui.confirm')
      this.show('settings')
    })
    add('menu', menu, '', '重新开始', () => {
      this.g.audio?.play('ui.confirm')
      this.show('confirm')
    })
    // 收卷 = 存一次、退出程序。只在能退出的地方有（桌面版；网页里没有）。
    // 正打着时先问一句：交战中不存档，这一场不记
    if (platform().canQuit) {
      add('menu', menu, '', '收卷', () => {
        if (this.g.combat?.engaged) {
          this.g.audio?.play('ui.confirm')
          this.show('quit')
        } else this.quit()
      })
    }

    // —— 设置 ——
    const st = this.pages.settings
    const row = (label: string) => {
      const r = el('div', 'lb-pause-item lb-row', st)
      el('span', 'lb-row-label', r, label)
      const val = el('span', 'lb-row-value', r)
      return { r, val }
    }
    const slider = (label: string, get: () => number, set: (f: number) => void, fmt: (f: number) => string) => {
      const { r, val } = row(label)
      const track = el('span', 'lb-slider', val)
      const fill = el('span', 'lb-slider-fill', track)
      const knob = el('span', 'lb-slider-knob', track)
      const num = el('span', 'lb-slider-num', val)
      const paint = () => {
        const f = get()
        fill.style.width = `${(f * 100).toFixed(1)}%`
        knob.style.left = `${(f * 100).toFixed(1)}%`
        num.textContent = fmt(f)
      }
      const it: Item = {
        el: r,
        adjust: (d) => {
          set(clamp(get() + d * 0.05, 0, 1))
          paint()
          this.commit()
        },
        setFrac: (f) => {
          set(clamp(f, 0, 1))
          paint()
          this.commit()
        },
      }
      track.addEventListener('pointerdown', (e) => {
        const rect = track.getBoundingClientRect()
        it.setFrac!((e.clientX - rect.left) / rect.width)
        const move = (ev: PointerEvent) => it.setFrac!((ev.clientX - rect.left) / rect.width)
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      })
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    // 灵敏度：0.3..2.5 倍，滑条按对数排，中间是 1
    const sensToF = (s: number) => (Math.log(s / 0.3) / Math.log(2.5 / 0.3))
    const fToSens = (f: number) => 0.3 * Math.pow(2.5 / 0.3, f)
    slider(
      '鼠标灵敏',
      () => sensToF(this.settings.sensitivity),
      (f) => (this.settings.sensitivity = Math.round(fToSens(f) * 100) / 100),
      () => this.settings.sensitivity.toFixed(2),
    )
    {
      const { r, val } = row('上下颠倒')
      const paint = () => (val.innerHTML = this.choice(['否', '是'], this.settings.invertY ? 1 : 0))
      const it: Item = {
        el: r,
        act: () => {
          this.settings.invertY = !this.settings.invertY
          paint()
          this.commit()
        },
        adjust: () => it.act!(),
      }
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    slider(
      '音量',
      () => this.settings.volume,
      (f) => (this.settings.volume = Math.round(f * 100) / 100),
      (f) => `${Math.round(f * 100)}`,
    )
    {
      const { r, val } = row('画面')
      const paint = () => (val.innerHTML = this.choice([...QUALITY_NAMES], this.settings.quality))
      const it: Item = {
        el: r,
        act: () => it.adjust!(1),
        adjust: (d) => {
          this.settings.quality = clamp(this.settings.quality + d, 0, QUALITY_MAX) as QualityIndex
          paint()
          this.commit()
        },
      }
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    // 全屏，紧跟着画面。只在桌面版里有（见 canToggleFullscreen）
    if (canToggleFullscreen()) {
      const { r, val } = row('全屏')
      const paint = () => (val.innerHTML = this.choice(['否', '是'], this.fsOn ? 1 : 0))
      const it: Item = {
        el: r,
        act: () => this.setFullscreen(!this.fsOn, paint),
        adjust: (d) => this.setFullscreen(d > 0, paint),
      }
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    // 难度、心手（记在存档里，见 settings.ts 末尾）
    {
      const { r, val } = row('难度')
      const paint = () => (val.innerHTML = this.choice(DIFFICULTY_ORDER.map((d) => DIFFICULTY[d].name), DIFFICULTY_ORDER.indexOf(getDifficulty(this.g))))
      const it: Item = {
        el: r,
        act: () => it.adjust!(1),
        adjust: (d) => {
          const i = clamp(DIFFICULTY_ORDER.indexOf(getDifficulty(this.g)) + d, 0, DIFFICULTY_ORDER.length - 1)
          setCombatPrefs(this.g, { difficulty: DIFFICULTY_ORDER[i] })
          paint()
          this.g.audio?.play('ui.tick')
        },
      }
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    {
      const { r, val } = row('心手')
      const paint = () => (val.innerHTML = this.choice(['开', '关'], getXinshou(this.g) ? 0 : 1))
      const it: Item = {
        el: r,
        act: () => it.adjust!(getXinshou(this.g) ? 1 : -1),
        adjust: (d) => {
          const on = getXinshou(this.g)
          const want = d > 0 ? false : d < 0 ? true : on
          if (want === on) return
          setCombatPrefs(this.g, { xinshou: want })
          paint()
          this.g.audio?.play('ui.tick')
        },
      }
      this.bindMouse('settings', it)
      this.items.settings.push(it)
      this.painters.push(paint)
    }
    add('settings', st, 'lb-back', '返回', () => {
      this.g.audio?.play('ui.back')
      this.show('menu')
    })

    // —— 重新开始？ ——
    const cf = this.pages.confirm
    el('div', 'lb-pause-ask', cf, '重新开始？')
    el('div', 'lb-pause-note', cf, '走过的路、找到的颜色，都会洗掉。')
    const row2 = el('div', 'lb-pause-choices', cf)
    add('confirm', row2, '', '洗掉，重画', () => {
      this.g.audio?.play('seal')
      this.g.save.reset()
      location.reload()
    })
    add('confirm', row2, '', '不了', () => {
      this.g.audio?.play('ui.back')
      this.show('menu')
    })

    // —— 收卷？（只在正打着时问） ——
    const qt = this.pages.quit
    el('div', 'lb-pause-ask', qt, '收卷？')
    el('div', 'lb-pause-note', qt, '正打着。这一场不记，下回从开打之前接着画。')
    const row3 = el('div', 'lb-pause-choices', qt)
    add('quit', row3, '', '收卷', () => this.quit())
    add('quit', row3, '', '不了', () => {
      this.g.audio?.play('ui.back')
      this.show('menu')
    })
  }

  /** 收卷：存一次（交战中、过场里 flow 不存），卷轴收起的声音放完就退出 */
  private quit(): void {
    if (this.closing) return
    this.closing = true
    this.saveNow?.()
    this.g.audio?.play('ui.close')
    this.root.classList.add('lb-closing')
    setTimeout(() => {
      platform().quit()
      // 退不掉（外壳那头没理）：三秒后把暂歇还给人，别卡在一页空绢上
      setTimeout(() => {
        this.closing = false
        this.root.classList.remove('lb-closing')
      }, 3000)
    }, QUIT_DELAY_MS)
  }

  /** 切全屏：先按想要的画上，切完以后按真的样子再画一遍、记下（按设备） */
  private setFullscreen(want: boolean, paint: () => void): void {
    if (want === this.fsOn) return
    this.fsOn = want
    paint()
    this.g.audio?.play('ui.tick')
    const p = platform()
    void p.fullscreen.set(want).then((on) => {
      this.fsOn = on
      p.device.set('fullscreen', on)
      paint()
    })
  }

  private painters: (() => void)[] = []

  private refreshSettings(): void {
    for (const p of this.painters) p()
  }

  private choice(names: string[], i: number): string {
    return names.map((n, k) => `<span class="lb-choice${k === i ? ' lb-chosen' : ''}">${n}</span>`).join('<span class="lb-dot">·</span>')
  }

  private commit(): void {
    saveSettings(this.settings)
    applySettings(this.g, this.settings)
    this.g.audio?.play('ui.tick')
  }

  private bindMouse(page: Page, it: Item): void {
    // 原来是 pointerenter。鼠标停着不动、页一换，压在指针下面的那一行也会收到
    // pointerenter 和一个不动的 pointermove（桌面窗口里实测：指针停在画面中间、进设置，键盘的焦点跳到“画面”那一行），
    // 只用键盘、手柄的人按下去就落错行。改成鼠标真的动了才跟
    it.el.addEventListener('pointermove', (e) => {
      if (this.page !== page || (!e.movementX && !e.movementY)) return
      const i = this.items[page].indexOf(it)
      if (i >= 0 && i !== this.focus) {
        this.focus = i
        this.paintFocus()
      }
    })
    it.el.addEventListener('click', (e) => {
      if (this.page !== page || this.closing) return
      // 点在选项上：直接选那一项
      const t = e.target as HTMLElement
      if (t.classList.contains('lb-choice') && it.adjust) {
        const all = Array.from(it.el.querySelectorAll('.lb-choice'))
        const want = all.indexOf(t)
        const cur = all.findIndex((c) => c.classList.contains('lb-chosen'))
        if (want >= 0 && want !== cur) it.adjust(want - cur)
        return
      }
      it.act?.()
    })
  }

  private paintFocus(): void {
    const list = this.items[this.page]
    this.focus = clamp(this.focus, 0, list.length - 1)
    list.forEach((it, i) => it.el.classList.toggle('lb-focus', i === this.focus))
  }

  private move(d: number): void {
    const n = this.items[this.page].length
    this.focus = (this.focus + d + n) % n
    this.paintFocus()
    this.g.audio?.play('ui.tick')
  }

  private back(): void {
    if (this.page === 'menu') this.close(false)
    else {
      this.g.audio?.play('ui.back')
      this.show('menu')
    }
  }

  private activate(): void {
    const it = this.items[this.page][this.focus]
    if (it?.act) it.act()
    else if (it?.adjust) it.adjust(1)
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.open_) return
    if (this.closing) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const c = e.code
    let used = true
    if (c === 'ArrowUp' || c === 'KeyW') this.move(-1)
    else if (c === 'ArrowDown' || c === 'KeyS') this.move(1)
    else if (c === 'ArrowLeft' || c === 'KeyA') this.items[this.page][this.focus]?.adjust?.(-1)
    else if (c === 'ArrowRight' || c === 'KeyD') this.items[this.page][this.focus]?.adjust?.(1)
    else if (c === 'Enter' || c === 'Space' || c === 'KeyE' || c === 'NumpadEnter') this.activate()
    else if (c === 'Escape' || c === 'Backspace' || c === 'KeyC') this.back()
    else used = false
    if (used) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  /** 暂停时每帧调用：只处理手柄（键盘走 keydown） */
  update(): void {
    if (!this.open_ || this.closing) return
    const inp = this.g.input
    this.renderControls()
    if (inp.device !== 'gamepad') return
    const y = inp.move.y
    const x = inp.move.x
    const sy = y > 0.6 ? 1 : y < -0.6 ? -1 : 0
    const sx = x > 0.6 ? 1 : x < -0.6 ? -1 : 0
    if (sy !== this.stickY && sy !== 0) this.move(-sy)
    if (sx !== this.stickX && sx !== 0) this.items[this.page][this.focus]?.adjust?.(sx)
    this.stickY = sy
    this.stickX = sx
    if (inp.pressed('jump') || inp.pressed('interact')) this.activate()
    else if (inp.pressed('drop')) this.back()
    else if (inp.pressed('pause')) this.close(false)
  }

  private renderControls(): void {
    const dev = this.g.input.device
    const g = this.g
    // 有了笔（提笔以后，或者正打着、试验场）才列出招式
    const armed = !!g.save.data.brush || !!g.combat?.engaged || !!g.player?.state.brushDrawn
    const key = `${dev}|${armed ? 1 : 0}`
    if (key === this.controlsDevice) return
    this.controlsDevice = key
    let list = dev === 'gamepad' ? CONTROLS_PAD : CONTROLS_KB
    if (armed) {
      // 招式接在“研色”后面：按三列排，正好是 行路 / 行路 / 招式 / 锁定·长卷·暂歇 四行
      const out: [string, string][] = []
      for (const [k, v] of list) {
        const sw = COMBAT_SWAP[k]
        if (sw === null) continue
        out.push([k, sw ?? v])
        if (k === 'E' || k === 'X') out.push(...(dev === 'gamepad' ? COMBAT_PAD : COMBAT_KB))
      }
      list = out
    }
    this.controls.innerHTML = list.map(([k, v]) => `<div class="lb-ctl"><span class="lb-ctl-key">${k}</span><span class="lb-ctl-act">${v}</span></div>`).join('')
  }
}
