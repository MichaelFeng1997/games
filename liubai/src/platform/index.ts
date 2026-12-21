// 平台适配层：游戏只认这一个接口，底下按运行的地方换实现。
//
//   网页          createBrowserPlatform()   成就、云存档、Overlay 都是空的；全屏用 HTML 的全屏接口；不能“退出”
//   桌面（Electron） createElectronPlatform()  经 window.lbDesktop（desktop/preload.cts）退出、全屏
//   Steam         createSteamPlatform()     现在是桩：在 Electron 之上，成就、云存档、Overlay 的口子都留好了，
//                                           真的那一份在主进程里接 steamworks-ffi-node（见本文件末尾的说明）
//
// 用法：
//
//   import { platform } from '../platform'
//   const p = platform()                       // 第一次调用时认一下在哪儿跑，之后都是同一个
//   if (p.canQuit) 暂歇卡加一项「收卷」→ p.quit()
//   p.fullscreen.set(true)
//   p.achievements.unlock('LB_PIGMENT_GREEN')
//   p.overlay.onChange((on) => on && 暂停)
//   p.device.get('quality', 3)                // 按设备存的设置（画质、全屏、窗口）：不进云存档
//
// 这里的东西都不抛错：平台那边出了问题，游戏照常跑（成就没记上、全屏没切过去而已）。

import type { DesktopOs, LbDesktopApi } from '../../desktop/api'

export type PlatformName = 'browser' | 'electron' | 'steam'

/** 成就的名字：以后在 Steamworks 后台登记的 API 名（例如 'LB_PIGMENT_GREEN'），两边要一字不差 */
export type AchievementId = string

export interface Achievements {
  /** 这个平台有没有成就（网页、单独的桌面版没有：调用照收，什么都不发生） */
  readonly available: boolean
  /** 解锁；重复调用无妨。不等结果 */
  unlock(id: AchievementId): void
  /** 清掉一个（只给开发、测试用；正式版里不该有人调） */
  clear(id: AchievementId): void
  /** 已经解锁了吗；不知道（没有成就、还没从平台取到）是 null */
  isUnlocked(id: AchievementId): boolean | null
}

/**
 * 云存档的钩子。Steam 走 Auto-Cloud 时游戏什么都不用做（Steam 在启动前、退出后同步存档目录），
 * 这两个钩子是给“用 Steam Remote Storage 自己同步”或者“存档改写成文件”那一步留的。
 */
export interface CloudSave {
  /** 这个平台会不会把进度同步到云上 */
  readonly available: boolean
  /** 存档写进本机以后调（save.commit 之后）：key 是存档的键，json 是写进去的那一份 */
  didWrite(key: string, json: string): void
  /** 开局读档前调：云上那一份比本机（localStamp，毫秒）新，就给那一份，否则 null */
  newer(key: string, localStamp: number): Promise<string | null>
}

export interface Overlay {
  /** 平台的覆盖层（Steam Overlay，Shift+Tab）此刻开着吗 */
  readonly active: boolean
  /** 开、关的时候通知；返回取消订阅的函数。开的时候游戏应当暂停、交出鼠标 */
  onChange(fn: (active: boolean) => void): () => void
}

export interface Fullscreen {
  /** 能不能由游戏自己切全屏 */
  readonly available: boolean
  get(): Promise<boolean>
  /** 返回切完以后的状态（网页里没有用户手势时切不过去，返回 false） */
  set(on: boolean): Promise<boolean>
  toggle(): Promise<boolean>
  /** 全屏状态变了（包括玩家按 F11、Alt+Enter、Esc 退出网页全屏）；返回取消订阅的函数 */
  onChange(fn: (on: boolean) => void): () => void
}

/**
 * 按设备存的设置（图形设置按设备各存一份，不进云）。
 * 放在 localStorage 的 liubai.device.* 下：桌面版里 localStorage 在 userData 的 Chromium 配置里，
 * 不在 Steam Auto-Cloud 的同步目录里，所以天然是“这台机器的”。
 */
export interface DeviceStore {
  get<T>(key: string, fallback: T): T
  set(key: string, value: unknown): void
  remove(key: string): void
}

export interface Platform {
  readonly name: PlatformName
  /** 操作系统：桌面版是 darwin / win32 / linux；网页里是 'web' */
  readonly os: DesktopOs | 'web'
  /** 游戏版本：桌面版来自 package.json；网页里是空串 */
  readonly version: string
  readonly achievements: Achievements
  readonly cloud: CloudSave
  readonly overlay: Overlay
  readonly fullscreen: Fullscreen
  readonly device: DeviceStore
  /** 能不能退出（网页里不能：暂歇卡上就不该有「收卷」这一项） */
  readonly canQuit: boolean
  /** 退出程序。存档要在调它之前写好（save.commit 是同步的，写完再调就行） */
  quit(): void
}

// ───────────────────────────── 共用的几块 ─────────────────────────────

const DEVICE_PREFIX = 'liubai.device.'

export function createDeviceStore(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = safeLocalStorage()): DeviceStore {
  const mem = new Map<string, string>()
  const read = (k: string): string | null => {
    try {
      return storage ? storage.getItem(DEVICE_PREFIX + k) : (mem.get(k) ?? null)
    } catch {
      return mem.get(k) ?? null
    }
  }
  return {
    get<T>(key: string, fallback: T): T {
      const raw = read(key)
      if (raw === null) return fallback
      try {
        return JSON.parse(raw) as T
      } catch {
        return fallback
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value)
      mem.set(key, raw)
      try {
        storage?.setItem(DEVICE_PREFIX + key, raw)
      } catch {
        /* 存不进去（隐私模式、满了）：这一局记在内存里 */
      }
    },
    remove(key) {
      mem.delete(key)
      try {
        storage?.removeItem(DEVICE_PREFIX + key)
      } catch {
        /* 同上 */
      }
    },
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** 没有成就的平台：照收不误，什么都不做 */
const noAchievements: Achievements = {
  available: false,
  unlock() {},
  clear() {},
  isUnlocked: () => null,
}

const noCloud: CloudSave = {
  available: false,
  didWrite() {},
  newer: () => Promise.resolve(null),
}

const noOverlay: Overlay = {
  active: false,
  onChange: () => () => {},
}

/** 一组监听者 */
function listeners<T>(): { add(fn: (v: T) => void): () => void; emit(v: T): void; readonly size: number } {
  const set = new Set<(v: T) => void>()
  return {
    add(fn) {
      set.add(fn)
      return () => set.delete(fn)
    },
    emit(v) {
      for (const fn of set) {
        try {
          fn(v)
        } catch (err) {
          console.warn('[platform] 监听者出错', err)
        }
      }
    },
    get size() {
      return set.size
    },
  }
}

// ───────────────────────────── 网页 ─────────────────────────────

export function createBrowserPlatform(doc: Document = document): Platform {
  const changes = listeners<boolean>()
  const isOn = () => !!doc.fullscreenElement
  doc.addEventListener('fullscreenchange', () => changes.emit(isOn()))
  const fullscreen: Fullscreen = {
    available: typeof doc.documentElement?.requestFullscreen === 'function',
    get: () => Promise.resolve(isOn()),
    async set(on) {
      try {
        if (on && !isOn()) await doc.documentElement.requestFullscreen({ navigationUI: 'hide' })
        else if (!on && isOn()) await doc.exitFullscreen()
      } catch {
        /* 没有用户手势、或者浏览器不让：保持原样 */
      }
      return isOn()
    },
    toggle: () => fullscreen.set(!isOn()),
    onChange: (fn) => changes.add(fn),
  }
  return {
    name: 'browser',
    os: 'web',
    version: '',
    achievements: noAchievements,
    cloud: noCloud,
    overlay: noOverlay,
    fullscreen,
    device: createDeviceStore(),
    canQuit: false,
    quit() {},
  }
}

// ───────────────────────────── 桌面（Electron） ─────────────────────────────

export function createElectronPlatform(desktop: LbDesktopApi, win: Window = window): Platform {
  const changes = listeners<boolean>()
  let last: boolean | null = null
  /** 主进程不推送全屏的变化（lbDesktop 只给最小的那几样）：窗口尺寸一变就问一次 */
  const poll = async () => {
    if (!changes.size) return
    try {
      const on = await desktop.isFullscreen()
      if (on !== last) {
        last = on
        changes.emit(on)
      }
    } catch {
      /* 主进程那头没了（正在退出）：不管 */
    }
  }
  win.addEventListener('resize', () => void poll())
  const fullscreen: Fullscreen = {
    available: true,
    get: () => desktop.isFullscreen().catch(() => false),
    async set(on) {
      try {
        const now = await desktop.setFullscreen(on)
        void poll()
        return now
      } catch {
        return fullscreen.get()
      }
    },
    async toggle() {
      return fullscreen.set(!(await fullscreen.get()))
    },
    onChange(fn) {
      const off = changes.add(fn)
      if (last === null) void desktop.isFullscreen().then((on) => (last = on), () => {})
      return off
    },
  }
  return {
    name: 'electron',
    os: desktop.os,
    version: desktop.version,
    achievements: noAchievements,
    cloud: noCloud,
    overlay: noOverlay,
    fullscreen,
    device: createDeviceStore(),
    canQuit: true,
    quit() {
      try {
        desktop.quit()
      } catch {
        /* 退不了就算了：窗口还能手动关 */
      }
    },
  }
}

// ───────────────────────────── Steam（桩） ─────────────────────────────
//
// 现在只有这个桩：它站在桌面版之上（退出、全屏、按设备的设置都用桌面版的），成就记在内存里、
// 云存档和 Overlay 是空的。它的用处是让游戏这一侧现在就能按 Steam 的样子写（解锁成就、Overlay 一开就暂停），
// 接上真的 Steam 时游戏的代码一行不用改。
//
// 真的 Steam 怎么接（还没做）：
//
// 1. steamworks-ffi-node 跑在主进程（desktop/steam.ts，新建），不在页面里：它靠 Koffi 加载原生库，
//    沙盒里的页面和 preload 都碰不到 Node。页面经 preload 多出来的一组 IPC 和它说话：
//      desktop/api.d.ts  LbDesktopApi 加一个可选的 steam?: { unlock(id), clear(id), unlocked(): Promise<string[]>,
//                        onOverlay(fn): () => void, cloudNewer(key, stamp), cloudWrite(key, json) }
//      desktop/preload.cts  ipcRenderer.invoke('lb:steam:*')、ipcRenderer.on('lb:steam:overlay')
//      desktop/main.ts      ipcMain.handle('lb:steam:*') → desktop/steam.ts
//    有了 lbDesktop.steam，detectPlatform() 就返回下面的 Steam 实现，把桩换成真的调用。
// 2. 它要的东西：
//    · Steam 的 App ID（Steamworks 后台注册应用以后才有；开发时可以先用 Valve 的测试应用 480）；
//    · 开发时，可执行文件旁边放一个 steam_appid.txt，里面只写 App ID（从 Steam 启动时不需要；不要放进发行包）；
//    · Steamworks SDK 里的再发行库，放在可执行文件旁边（或 steamworks-ffi-node 说明里要求的位置），打包时不能进 asar：
//        macOS  libsteam_api.dylib；Windows  steam_api64.dll；Linux  libsteam_api.so
//    · 本机开着、登录了的 Steam 客户端；
//    · 主进程定时（每帧或每 100 毫秒）跑一次回调泵，Overlay 开关、成就存好的回调才会来；
//    · 发行版启动时先问一次“要不要经 Steam 重启”（RestartAppIfNecessary），不是从 Steam 启动的就交给 Steam 重开；
//    · Windows：Overlay 要 app.commandLine.appendSwitch('in-process-gpu')（desktop/main.ts 里留了注释）；
//      --disable-direct-composition 加与不加都要实测；
//    · macOS：签名时开 com.apple.security.cs.disable-library-validation，不然 Steam 注入不了 Overlay；
//    · 具体的函数名以 steamworks-ffi-node 的 README 为准（这里没装它，没有照着它的 API 写死）。
// 3. 云存档：先用 Auto-Cloud（不写代码，在 Steamworks 后台配根目录），所以 cloud.available 仍是 false、
//    didWrite / newer 不用实现；前提是存档从 localStorage 挪到 userData 下的文件。
//    以后真要 Remote Storage，再把 didWrite / newer 接到 lbDesktop.steam 上。

export function createSteamPlatform(desktop: LbDesktopApi, win: Window = window): Platform {
  const base = createElectronPlatform(desktop, win)
  /** 桩：解锁过的成就记在这里，好让游戏这一侧的调用能被测试看到 */
  const unlocked = new Set<AchievementId>()
  const overlayChanges = listeners<boolean>()
  const achievements: Achievements = {
    // 桩没有真的成就：available 仍是 false，免得界面上出现“成就”字样
    available: false,
    unlock(id) {
      unlocked.add(id)
    },
    clear(id) {
      unlocked.delete(id)
    },
    isUnlocked: (id) => unlocked.has(id),
  }
  const overlay: Overlay = {
    active: false,
    onChange: (fn) => overlayChanges.add(fn),
  }
  return { ...base, name: 'steam', achievements, overlay, cloud: noCloud }
}

// ───────────────────────────── 认一下在哪儿跑 ─────────────────────────────

/**
 * 有 window.lbDesktop 就是桌面版；URL 里带 platform=steam 时用 Steam 桩（测试接法用）。
 * 以后 lbDesktop.steam 存在时直接返回 Steam 的实现。
 */
export function detectPlatform(win: Window = window): Platform {
  const desktop = win.lbDesktop
  if (!desktop) return createBrowserPlatform(win.document)
  let wantSteam = false
  try {
    wantSteam = new URLSearchParams(win.location.search).get('platform') === 'steam'
  } catch {
    /* 读不到查询串：当没有 */
  }
  return wantSteam ? createSteamPlatform(desktop, win) : createElectronPlatform(desktop, win)
}

let current: Platform | null = null

/** 这一次运行的平台（第一次调用时认，之后都是同一个） */
export function platform(): Platform {
  return (current ??= detectPlatform())
}
