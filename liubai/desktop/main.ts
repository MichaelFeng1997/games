// 桌面版的主进程（Electron 45）。
//
// 做的事只有这些：
//   · 用特权协议 app://liubai/ 把 Vite 打好的 dist/ 交给页面（不走 file://：音频 Worker 是 ES module Worker，
//     file:// 下起不来；fetch、localStorage 也要一个正经的 origin）；
//   · 开一个窗口：contextIsolation + sandbox，不给页面 Node；严格的 CSP 和 Permissions-Policy；不许离开 app://，不许开新窗口；
//     会话层面再拦一道：http(s)/ws/file 之类的请求一律取消（游戏没有任何远程内容）；
//   · 全屏（F11、Alt+Enter；macOS 另有 Ctrl+Cmd+F）、单实例、关窗即退出；
//   · localStorage（存档、设置）每秒催一次写盘，进程被硬杀时最多丢一秒；
//   · 启动参数原样转成 URL 查询串，自动化脚本就能像网页版一样驱动它：
//       electron desktop/out/main.js --lb-args="harness=1&skipIntro=1"
//
// 其余参数（都可省）：
//   --lb-user-data=<目录>   存档、设置、Chromium 的配置都放这里（测试用，免得碰到真的那一份）
//   --lb-size=1280x720       窗口内容区的大小（CSS 像素）
//   --lb-dist=<目录>         换一个 dist（默认是本文件往上两级的 dist/）；只在开发版里认，打好的包不认
//   --lb-devtools            打包以后也允许开开发者工具（并且一开始就打开）
//   --fullscreen             一开始就全屏
//
// 游戏怎么用这个外壳：src/platform/index.ts（适配层）和 desktop/api.d.ts（preload 挂出来的接口）。

import { app, BrowserWindow, ipcMain, Menu, powerSaveBlocker, protocol, screen, session, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { appendFileSync, mkdirSync, readFileSync, statSync, truncateSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// ───────────────────────────── 参数 ─────────────────────────────

const SCHEME = 'app'
const HOST = 'liubai'
const ORIGIN = `${SCHEME}://${HOST}`
const HERE = dirname(fileURLToPath(import.meta.url))
/** 项目根（打包以后是 app.asar 的根）：desktop/out/ 往上两级 */
const ROOT = resolve(HERE, '..', '..')

function argValue(name: string): string | undefined {
  const pre = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(pre))
  return hit === undefined ? undefined : hit.slice(pre.length)
}
const hasFlag = (name: string): boolean => process.argv.includes(`--${name}`)

// --lb-dist 只在开发版里认：打好的包只服务自己带的 dist。启动参数不全由玩家自己写（Steam 的 steam://run/<id>//<参数>
// 能从网页带参数启动游戏），换掉 dist 就等于让别处的脚本以 app://liubai 的身份跑、拿到 lbDesktop
const DIST = resolve((!app.isPackaged && argValue('lb-dist')) || join(ROOT, 'dist'))
const PRELOAD = join(HERE, 'preload.cjs')
const VERSION = readVersion()
const DEVTOOLS = !app.isPackaged || hasFlag('lb-devtools')

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : app.getVersion()
  } catch {
    return app.getVersion()
  }
}

/** --lb-args 转成查询串：经 URLSearchParams 重新编一遍，只可能是 key=value&…，带不进路径或 # */
function launchQuery(): string {
  const raw = argValue('lb-args') ?? ''
  return new URLSearchParams(raw.replace(/^\?/, '')).toString()
}

function parseSize(s: string | undefined): { width: number; height: number } | null {
  const m = /^(\d{3,5})x(\d{3,5})$/.exec(s ?? '')
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

/** 默认窗口：主屏可用区域的 85% 以内，16:9，最大 1600×900 */
function defaultSize(): { width: number; height: number } {
  const wa = screen.getPrimaryDisplay().workAreaSize
  let width = Math.min(1600, Math.round(wa.width * 0.85))
  let height = Math.round((width * 9) / 16)
  const maxH = Math.round(wa.height * 0.85)
  if (height > maxH) {
    height = maxH
    width = Math.round((height * 16) / 9)
  }
  return { width, height }
}

// 存档、设置、Chromium 的配置都在 userData 下。必须在 ready 之前、单实例锁之前定下来（锁就在这个目录里）。
app.setName('留白')
app.setPath('userData', resolve(argValue('lb-user-data') ?? join(app.getPath('appData'), 'liubai')))

// ───────────────────────────── 日志 ─────────────────────────────
// userData/logs/desktop.log：启动、拦下的导航与请求、渲染进程崩溃、页面里的 error。玩家报 bug 时要这个文件。

const LOG = join(app.getPath('userData'), 'logs', 'desktop.log')
try {
  mkdirSync(dirname(LOG), { recursive: true })
  // 超过 1 MB 就从头记
  if ((statSync(LOG, { throwIfNoEntry: false })?.size ?? 0) > 1 << 20) truncateSync(LOG, 0)
} catch {
  /* 写不了日志不影响游戏 */
}
function log(...parts: unknown[]): void {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`
  console.warn(`[desktop] ${line}`)
  try {
    appendFileSync(LOG, line + '\n')
  } catch {
    /* 同上 */
  }
}

// ───────────────────────────── app:// 协议 ─────────────────────────────

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    // standard：有正经的 origin（localStorage、相对路径、ES module 都照网页的规矩来）
    // secure：算安全上下文（AudioContext、Worker、crypto 都要）
    // supportFetchAPI：页面里能 fetch 它（录音、灰度贴图都是 fetch 来的）
    // stream：媒体元素能边下边放（现在没用 <audio>，留着以后的音乐）
    // codeCache：V8 把编译过的脚本缓存在 userData 里，第二次起启动更快
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
  },
])

/**
 * 页面的 CSP。游戏只从自己这里取东西：脚本、样式、字体、贴图、录音、Worker。
 *   · img-src data:  index.html 的图标是 data: 的 SVG
 *   · blob:          留给以后（录像、截图导出）；现在用不到也不开 script 的 blob
 *   · 没有 'unsafe-inline'、'unsafe-eval'、'wasm-unsafe-eval'：dist 里没有内联脚本和样式属性，也没有 wasm
 *     （以后上 wasm 物理时，script-src 加 'wasm-unsafe-eval'）
 */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join('; ')

/**
 * 页面的 Permissions-Policy：只留游戏要的（全屏、手柄、自动播放），设备和传感器一律关掉。
 * 这一道在 Blink 里就挡住，请求到不了主进程。权限回调（hardenSession）管不到 Web Bluetooth：
 * 没有这一行时，页面里一句 navigator.bluetooth.requestDevice() 会让 macOS 因为缺 NSBluetoothAlwaysUsageDescription
 * 直接杀掉整个程序（实测：TCC 隐私违例，SIGABRT）。锁鼠标不归 Permissions-Policy 管，照旧走权限回调。
 */
const PERMISSIONS_POLICY = [
  'fullscreen=(self)',
  'gamepad=(self)',
  'autoplay=(self)',
  ...['accelerometer', 'bluetooth', 'camera', 'clipboard-read', 'clipboard-write', 'display-capture', 'encrypted-media', 'geolocation', 'gyroscope', 'hid', 'idle-detection', 'local-fonts', 'magnetometer', 'microphone', 'midi', 'payment', 'picture-in-picture', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb', 'window-management', 'xr-spatial-tracking'].map((f) => `${f}=()`),
].join(', ')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ktx2': 'image/ktx2',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
}

function baseHeaders(type: string): Record<string, string> {
  return {
    'Content-Type': type,
    'Content-Security-Policy': CSP,
    'Permissions-Policy': PERMISSIONS_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
  }
}

function fail(status: number, why: string, url: string): Response {
  log(`app:// ${status}`, why, url)
  return new Response(null, { status, headers: { 'Content-Security-Policy': CSP, 'Permissions-Policy': PERMISSIONS_POLICY } })
}

async function serve(req: Request): Promise<Response> {
  let url: URL
  try {
    url = new URL(req.url)
  } catch {
    return fail(400, '坏的地址', req.url)
  }
  if (url.host !== HOST) return fail(404, '不认得的主机', req.url)
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, req.method, req.url)
  let rel: string
  try {
    rel = decodeURIComponent(url.pathname)
  } catch {
    return fail(400, '路径解不开', req.url)
  }
  if (rel.endsWith('/')) rel += 'index.html'
  // 只认 dist/ 里面的文件：解析以后必须还在 DIST 下（挡住 ../ 和编码过的 ..%2f）
  const file = resolve(DIST, '.' + rel)
  if (!file.startsWith(DIST + sep)) return fail(403, '出了 dist', req.url)
  let data: Buffer<ArrayBuffer>
  try {
    data = await readFile(file)
  } catch {
    return fail(404, '没有这个文件', req.url)
  }
  const headers = baseHeaders(MIME[extname(file).toLowerCase()] ?? 'application/octet-stream')
  // 单段 Range（媒体元素要；fetch 不会带）
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
  if (range && (range[1] || range[2])) {
    const size = data.length
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
    }
    const body = data.subarray(start, end + 1)
    return new Response(req.method === 'HEAD' ? null : body, {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(body.length) },
    })
  }
  return new Response(req.method === 'HEAD' ? null : data, { status: 200, headers: { ...headers, 'Content-Length': String(data.length) } })
}

function isAppUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === `${SCHEME}:` && u.host === HOST
  } catch {
    return false
  }
}

// ───────────────────────────── 会话：权限、外部请求 ─────────────────────────────

/** 页面能要的权限：鼠标锁定、全屏（HTML 的全屏接口）。手柄不走权限。别的一律不给 */
const ALLOWED_PERMISSIONS = new Set(['pointerLock', 'fullscreen'])

function hardenSession(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_wc, permission, done, details) => {
    const ok = ALLOWED_PERMISSIONS.has(permission) && isAppUrl(details.requestingUrl)
    if (!ok) log('拒绝权限', permission, details.requestingUrl)
    done(ok)
  })
  ses.setPermissionCheckHandler((_wc, permission, origin) => ALLOWED_PERMISSIONS.has(permission) && isAppUrl(origin))
  // 设备（WebHID、WebUSB、Web Serial）：Permissions-Policy 已经在页面里挡住；这里再兜一道，选设备的框一律取消
  ses.setDevicePermissionHandler(() => false)
  ses.on('select-hid-device', (e, _d, done) => {
    log('拒绝设备', 'hid')
    e.preventDefault()
    done()
  })
  ses.on('select-usb-device', (e, _d, done) => {
    log('拒绝设备', 'usb')
    e.preventDefault()
    done()
  })
  ses.on('select-serial-port', (e, _ports, _wc, done) => {
    log('拒绝设备', 'serial')
    e.preventDefault()
    done('')
  })
  // 游戏没有远程内容：CSP 之外再拦一道，http(s)、ws(s)、file、ftp 的请求一律取消
  ses.webRequest.onBeforeRequest((details, done) => {
    const u = details.url
    const ok = isAppUrl(u) || u.startsWith('devtools:') || u.startsWith('data:') || u.startsWith('blob:app://')
    if (!ok) log('拦下请求', details.resourceType, u)
    done({ cancel: !ok })
  })
  ses.on('will-download', (e, item) => {
    log('拦下下载', item.getURL())
    e.preventDefault()
  })
}

// ───────────────────────────── 窗口 ─────────────────────────────

let win: BrowserWindow | null = null

/** 每个 webContents（包括以后可能出现的）：不许开新窗口、不许挂 webview */
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    log('拒绝新窗口', url)
    return { action: 'deny' }
  })
  wc.on('will-attach-webview', (e) => {
    log('拒绝 webview')
    e.preventDefault()
  })
  // 不调 preventDefault 的话 Electron 会自己挑第一个蓝牙设备；这里一律取消（Permissions-Policy 之外的兜底）
  wc.on('select-bluetooth-device', (e, _devices, done) => {
    log('拒绝设备', 'bluetooth')
    e.preventDefault()
    done('')
  })
})

/** 游戏窗口：只许在 app://liubai 之内导航（刷新、换查询串都行；离开就拦下） */
function guardNavigation(w: BrowserWindow): void {
  const wc = w.webContents
  const block = (e: { preventDefault(): void }, url: string, how: string) => {
    if (isAppUrl(url)) return
    log(`拦下${how}`, url)
    e.preventDefault()
  }
  wc.on('will-frame-navigate', (e) => block(e, e.url, '导航'))
  wc.on('will-redirect', (e) => block(e, e.url, '重定向'))
}

async function setFullscreen(w: BrowserWindow, on: boolean): Promise<boolean> {
  if (w.isFullScreen() === on) return on
  // macOS 的全屏有一段动画；等它走完再回话，最多 1.5 秒
  await new Promise<void>((res) => {
    const ev = on ? 'enter-full-screen' : 'leave-full-screen'
    const done = () => {
      clearTimeout(timer)
      w.removeListener(ev as 'enter-full-screen', done)
      res()
    }
    const timer = setTimeout(done, 1500)
    w.once(ev as 'enter-full-screen', done)
    w.setFullScreen(on)
  })
  return w.isFullScreen()
}

function createWindow(): BrowserWindow {
  const size = parseSize(argValue('lb-size')) ?? defaultSize()
  const w = new BrowserWindow({
    ...size,
    useContentSize: true,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: '留白',
    // 绢的底色（--silk）：窗口出来的那一下不闪白
    backgroundColor: '#d9c9a3',
    autoHideMenuBar: true,
    fullscreen: hasFlag('fullscreen'),
    fullscreenable: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      // 失焦、被挡住时也照常跑（声音、计时器不被节流）；暂停由游戏自己决定
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: DEVTOOLS,
      // preload 从 process.argv 里读（沙盒里的 preload 读得到 argv，读不到 package.json）
      additionalArguments: [`--lb-version=${VERSION}`],
    },
  })
  guardNavigation(w)

  // F11、Alt+Enter 切换全屏（在页面看到按键之前截下，游戏不会收到这两下）
  w.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    const isToggle = input.key === 'F11' || (input.key === 'Enter' && input.alt && !input.control && !input.meta)
    if (!isToggle) return
    e.preventDefault()
    if (!input.isAutoRepeat) void setFullscreen(w, !w.isFullScreen())
  })

  // 玩的时候屏幕不睡（只拿手柄时没有键鼠输入）；切走了就放开
  let blocker = -1
  const hold = (on: boolean) => {
    if (on && blocker < 0) blocker = powerSaveBlocker.start('prevent-display-sleep')
    if (!on && blocker >= 0) {
      powerSaveBlocker.stop(blocker)
      blocker = -1
    }
  }
  w.on('focus', () => hold(true))
  w.on('blur', () => hold(false))
  w.on('closed', () => {
    hold(false)
    win = null
  })

  w.webContents.on('render-process-gone', (_e, d) => log('渲染进程退出', d.reason, d.exitCode))
  w.webContents.on('unresponsive', () => log('页面无响应'))
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error') log('页面 error', e.message, `${e.sourceId}:${e.lineNumber}`)
  })
  w.webContents.on('did-fail-load', (_e, code, desc, url) => log('载入失败', code, desc, url))

  w.once('ready-to-show', () => w.show())
  const q = launchQuery()
  void w.loadURL(`${ORIGIN}/${q ? `?${q}` : ''}`)
  if (DEVTOOLS && hasFlag('lb-devtools')) w.webContents.openDevTools({ mode: 'detach' })
  return w
}

function buildMenu(): void {
  if (process.platform !== 'darwin') {
    // Windows、Linux：没有菜单栏（也就没有刷新、开发者工具这些快捷键）
    Menu.setApplicationMenu(null)
    return
  }
  // macOS 必须有个应用菜单（Cmd+Q、Cmd+H 靠它）；只留这些
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '留白',
        submenu: [
          { role: 'about', label: '关于留白' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏留白' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: '退出留白' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'togglefullscreen', label: '全屏' },
          { role: 'minimize', label: '最小化' },
          { role: 'close', label: '关闭' },
        ],
      },
    ]),
  )
}

// ───────────────────────────── 存档落盘 ─────────────────────────────
// 存档和设置现在都在 localStorage 里，Chromium 会攒几秒才写盘。进程被硬杀（Steam 的「停止」、崩溃、强制退出、断电）时，
// 最后这几秒写的就没了：实测，写完 0.5 秒、2 秒后 SIGKILL，再开读不到；6 秒后杀，还在。
// 所以每秒、失焦、退出前各催一次写盘（只写有改动的，很便宜）。存档改成写文件（先写临时文件再改名）以后，这一段可以去掉。

function keepStorageFlushed(): void {
  const ses = session.defaultSession
  const flush = () => ses.flushStorageData()
  setInterval(flush, 1000).unref()
  app.on('browser-window-blur', flush)
  app.on('before-quit', flush)
}

// ───────────────────────────── IPC（preload 的另一头） ─────────────────────────────

/** 只认游戏窗口里 app://liubai 的主框架发来的 */
function ownerOf(e: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null {
  const frame = e.senderFrame
  if (!frame || frame.parent || !isAppUrl(frame.url)) return null
  const w = BrowserWindow.fromWebContents(e.sender)
  return w && w === win ? w : null
}

function wireIpc(): void {
  ipcMain.on('lb:quit', (e) => {
    if (ownerOf(e)) app.quit()
  })
  ipcMain.handle('lb:fullscreen:set', (e, on: unknown) => {
    const w = ownerOf(e)
    return w ? setFullscreen(w, on === true) : false
  })
  ipcMain.handle('lb:fullscreen:get', (e) => ownerOf(e)?.isFullScreen() ?? false)
}

// ───────────────────────────── 启动 ─────────────────────────────

// 所有渲染进程都进沙盒（webPreferences 里也写了；这一句兜底）
app.enableSandbox()

// 以后接 Steam（Windows）：Overlay 要 GPU 在主进程里，见 src/platform/index.ts 的 Steam 一节
//   if (process.platform === 'win32' && steamEnabled) app.commandLine.appendSwitch('in-process-gpu')

if (!app.requestSingleInstanceLock()) {
  // 已经开着一个：把它叫到前面（second-instance），自己退出
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
  // 关窗就退出（macOS 也一样：游戏没有“窗口关了程序还在”的道理）
  app.on('window-all-closed', () => app.quit())
  app.on('child-process-gone', (_e, d) => log('子进程退出', d.type, d.reason, d.exitCode))

  void app.whenReady().then(() => {
    log('启动', { version: VERSION, electron: process.versions.electron, chrome: process.versions.chrome, dist: DIST, query: launchQuery() })
    protocol.handle(SCHEME, serve)
    hardenSession()
    wireIpc()
    keepStorageFlushed()
    buildMenu()
    win = createWindow()
  })
}
