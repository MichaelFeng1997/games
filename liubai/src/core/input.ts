// 输入：把键盘、鼠标、手柄统一成抽象动作。
// 每帧开头调用 poll()，之后 down()/pressed()/released() 在这一帧内保持不变。
// 自动化工具通过 virtual 注入输入。
//
// 战斗的三个键：attack（轻笔）、heavy（重笔）、guard（撑）。“让”复用 drop，锁定复用 recenter，按情境分派。
//   键鼠：鼠标左键轻笔，Q 重笔，右键撑，中键锁定；指针还没锁住时，第一下左键只用来锁指针（不出招）。
//         鼠标键只在指针锁住时算数；右键菜单一概屏蔽。
//   手柄：RB 轻笔，RT 重笔，LB 撑；冲刺从 RB/RT 挪到 LT 和 L3。

export type Button = 'jump' | 'sprint' | 'drop' | 'interact' | 'map' | 'pause' | 'recenter' | 'attack' | 'heavy' | 'guard'

const KEY_BUTTONS: Record<string, Button> = {
  Space: 'jump',
  ShiftLeft: 'sprint',
  ShiftRight: 'sprint',
  KeyC: 'drop',
  ControlLeft: 'drop',
  KeyE: 'interact',
  KeyF: 'interact',
  KeyM: 'map',
  Tab: 'map',
  Escape: 'pause',
  KeyR: 'recenter',
  KeyQ: 'heavy',
  // 鼠标键记成这几个假“键码”，和键盘走同一套（按下又松开都在两帧之间的轻点也不丢）
  Mouse0: 'attack',
  Mouse1: 'recenter',
  Mouse2: 'guard',
}

const ALL_BUTTONS: Button[] = ['jump', 'sprint', 'drop', 'interact', 'map', 'pause', 'recenter', 'attack', 'heavy', 'guard']

export class Input {
  /** 移动意图：x 右为正，y 前为正，长度 ≤ 1 */
  readonly move = { x: 0, y: 0 }
  /** 这一帧的视角转动量（弧度）：x 向右转为正，y 向上抬为正 */
  readonly look = { x: 0, y: 0 }
  /** 鼠标灵敏度（弧度/像素） */
  mouseSensitivity = 0.0024
  /** 手柄右摇杆转速（弧度/秒） */
  stickSpeed = 2.6
  /** 最近一次用的是手柄还是键鼠，界面据此显示按键提示 */
  device: 'keyboard' | 'gamepad' = 'keyboard'
  /** 鼠标是否已被锁定（正在控制视角） */
  locked = false
  /** 上下视角反转（设置里的“视角上下颠倒”） */
  invertY = false
  /**
   * 正在用的手柄这一帧没了（拔了线、没电了）：只这一帧为真，界面据此打开暂歇
   * （原来打着仗手柄一断，人站着挨打、也没有菜单）
   */
  padLost = false
  private padHere = false

  /** 自动化注入的输入，会叠加到真实输入上 */
  readonly virtual = {
    moveX: 0,
    moveY: 0,
    lookX: 0,
    lookY: 0,
    buttons: new Set<Button>(),
  }

  private keys = new Set<string>()
  /** 上次 poll 之后按下过的键：按下又松开都在两帧之间的轻点也不会丢 */
  private tapped = new Set<string>()
  private mouseDX = 0
  private mouseDY = 0
  private cur = new Set<Button>()
  private prev = new Set<Button>()
  private canvas: HTMLCanvasElement
  private wantLock: boolean

  constructor(canvas: HTMLCanvasElement, opts: { pointerLock?: boolean } = {}) {
    this.canvas = canvas
    this.wantLock = opts.pointerLock ?? true

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || e.code === 'Space') e.preventDefault()
      if (e.repeat) return
      this.keys.add(e.code)
      this.tapped.add(e.code)
      this.device = 'keyboard'
    })
    window.addEventListener('keyup', (e) => this.keys.delete(e.code))
    window.addEventListener('blur', () => {
      this.keys.clear()
      this.tapped.clear()
    })

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas
    })
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return
      this.mouseDX += e.movementX
      this.mouseDY += e.movementY
      this.device = 'keyboard'
    })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
    // 鼠标键：指针锁住时才算（没锁住时的那一下左键只用来锁指针，由界面去 requestLock）
    window.addEventListener('mousedown', (e) => {
      if (e.button < 0 || e.button > 2) return
      if (e.button === 1) e.preventDefault() // 中键别触发浏览器的自动滚动
      if (!this.mouseLive()) return
      const code = `Mouse${e.button}`
      this.keys.add(code)
      this.tapped.add(code)
      this.device = 'keyboard'
    })
    window.addEventListener('mouseup', (e) => this.keys.delete(`Mouse${e.button}`))
    window.addEventListener('contextmenu', (e) => e.preventDefault())
    document.addEventListener('pointerlockchange', () => {
      // 锁丢了（Esc、切走）：按着的鼠标键一并松开
      if (document.pointerLockElement !== this.canvas) for (const b of [0, 1, 2]) this.keys.delete(`Mouse${b}`)
    })
  }

  /** 鼠标键现在算不算数：要锁指针的（正常游戏）只在锁住时算；不锁指针的（自动化）一直算 */
  private mouseLive(): boolean {
    return this.wantLock ? this.locked : true
  }

  /** 请求锁定鼠标。必须在用户手势的回调里调用。 */
  requestLock(): void {
    if (!this.wantLock || this.locked) return
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {
      /* 某些环境不支持，忽略 */
    }
  }

  exitLock(): void {
    if (document.pointerLockElement) document.exitPointerLock()
  }

  /** 每帧调用一次。dt 用于把摇杆转速换成这一帧的转角。 */
  poll(dt: number): void {
    const k = this.keys
    let mx = 0
    let my = 0
    if (k.has('KeyW') || k.has('ArrowUp')) my += 1
    if (k.has('KeyS') || k.has('ArrowDown')) my -= 1
    if (k.has('KeyD') || k.has('ArrowRight')) mx += 1
    if (k.has('KeyA') || k.has('ArrowLeft')) mx -= 1

    let lx = this.mouseDX * this.mouseSensitivity
    let ly = -this.mouseDY * this.mouseSensitivity
    this.mouseDX = 0
    this.mouseDY = 0

    const next = new Set<Button>()
    for (const code of k) {
      const b = KEY_BUTTONS[code]
      if (b) next.add(b)
    }
    for (const code of this.tapped) {
      const b = KEY_BUTTONS[code]
      if (b) next.add(b)
    }
    this.tapped.clear()

    // 手柄（标准布局）
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []
    let padNow = false
    for (const pad of pads) {
      if (!pad || !pad.connected || pad.mapping !== 'standard') continue
      padNow = true
      const dz = (v: number) => (Math.abs(v) < 0.16 ? 0 : (v - Math.sign(v) * 0.16) / 0.84)
      const ax = dz(pad.axes[0] ?? 0)
      const ay = dz(pad.axes[1] ?? 0)
      const rx = dz(pad.axes[2] ?? 0)
      const ry = dz(pad.axes[3] ?? 0)
      const btn = (i: number) => !!pad.buttons[i]?.pressed
      if (ax || ay || rx || ry || pad.buttons.some((b) => b.pressed)) this.device = 'gamepad'
      mx += ax
      my -= ay
      lx += rx * this.stickSpeed * dt
      ly -= ry * this.stickSpeed * dt
      if (btn(0)) next.add('jump') // A / ×
      if (btn(1)) next.add('drop') // B / ○（地面上是“让”）
      if (btn(2)) next.add('interact') // X / □
      if (btn(3)) next.add('map') // Y / △
      if (btn(10) || btn(6)) next.add('sprint') // L3 / LT（从 RB/RT 挪过来）
      if (btn(5)) next.add('attack') // RB：轻笔
      if (btn(7)) next.add('heavy') // RT：重笔
      if (btn(4)) next.add('guard') // LB：撑
      if (btn(9)) next.add('pause')
      if (btn(11)) next.add('recenter') // R3：锁定 / 回正
      break
    }
    this.padLost = this.padHere && !padNow && this.device === 'gamepad'
    if (this.padLost) this.device = 'keyboard'
    this.padHere = padNow

    if (this.invertY) ly = -ly

    mx += this.virtual.moveX
    my += this.virtual.moveY
    lx += this.virtual.lookX
    ly += this.virtual.lookY
    for (const b of this.virtual.buttons) next.add(b)

    const len = Math.hypot(mx, my)
    if (len > 1) {
      mx /= len
      my /= len
    }
    this.move.x = mx
    this.move.y = my
    this.look.x = lx
    this.look.y = ly

    this.prev = this.cur
    this.cur = next
  }

  down(b: Button): boolean {
    return this.cur.has(b)
  }

  pressed(b: Button): boolean {
    return this.cur.has(b) && !this.prev.has(b)
  }

  released(b: Button): boolean {
    return !this.cur.has(b) && this.prev.has(b)
  }

  anyPressed(): boolean {
    for (const b of ALL_BUTTONS) if (this.pressed(b)) return true
    return false
  }
}
