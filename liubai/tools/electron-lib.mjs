// 桌面版（Electron）自动化的公共部分：启动打好的程序、拿到它的窗口，给一个和 tools/lib.mjs 的 Session 同样用法的会话，
// 这样 tools/scenarios/ 下现有的试玩脚本能原样跑在桌面版上。
//
// 前提：先打包网页（dist/）、编译外壳（desktop/out/）：
//   npm run build && npm run desktop:build
//
// 桌面版的地址是 app://liubai/，查询串和网页版一样（harness=1、noui=1、t=…、pos=…）。

import { _electron } from 'playwright-core'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { Session, ROOT, SHOT_DIR } from './lib.mjs'

export { ROOT, SHOT_DIR }
export const ORIGIN = 'app://liubai'
export const MAIN = resolve(ROOT, 'desktop/out/main.js')
export const DIST = resolve(ROOT, 'dist')
/** Electron 的可执行文件（node_modules/electron 装好的那一份） */
export const ELECTRON = /** @type {string} */ (createRequire(import.meta.url)('electron'))
/** 测试用的 userData 都放这里（每次跑之前清掉）：不碰真的那一份 */
export const PROFILE_DIR = resolve(SHOT_DIR, 'electron-profiles')

export function checkBuilt() {
  const miss = []
  if (!existsSync(resolve(DIST, 'index.html'))) miss.push('dist/（npm run build）')
  if (!existsSync(MAIN)) miss.push('desktop/out/（npm run desktop:build）')
  if (miss.length) throw new Error(`还没打包：${miss.join('、')}`)
}

/** 一个干净的 userData 目录 */
export function freshProfile(name) {
  const dir = resolve(PROFILE_DIR, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 手工打好的包（tools/desktop-pack.mjs）里的可执行文件 */
export function packedExe(appPath) {
  const dir = join(resolve(appPath), 'Contents/MacOS')
  return join(dir, readdirSync(dir)[0])
}

/**
 * 启动桌面版。返回 app（ElectronApplication）、page（游戏窗口）、t0（启动前的 Date.now()）、mainLog（主进程的输出）。
 * o.app 给了（手工打好的 .app）就启动它（它自己带着游戏），否则用 node_modules 里的 Electron 加 desktop/out/main.js。
 * @param {{ query?: string, profile: string, size?: string, extra?: string[], mute?: boolean, app?: string | null }} o
 */
export async function launchDesktop(o) {
  const flags = [`--lb-args=${o.query ?? ''}`, `--lb-user-data=${o.profile}`, `--lb-size=${o.size ?? '1280x800'}`, ...(o.extra ?? [])]
  const t0 = Date.now()
  const app = await _electron.launch({
    executablePath: o.app ? packedExe(o.app) : ELECTRON,
    args: o.app ? flags : [MAIN, ...flags],
    cwd: ROOT,
    timeout: 90_000,
  })
  const mainLog = []
  app.process().stdout?.on('data', (d) => mainLog.push(String(d)))
  app.process().stderr?.on('data', (d) => mainLog.push(String(d)))
  const page = await app.firstWindow()
  // 测试时不出声（AnalyserNode 照样读得到信号：静音只是不送到声卡）
  if (o.mute ?? true) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setAudioMuted(true)))
  return { app, page, t0, mainLog }
}

/** 和 tools/lib.mjs 的 Session 一样用；open() 打开的是 app://liubai/?… */
export class DesktopSession extends Session {
  /** @param {import('playwright-core').ElectronApplication} app @param {import('playwright-core').Page} page */
  constructor(app, page) {
    super(/** @type {any} */ ({ close: () => app.close() }), page)
    this.app = app
  }

  async open(query = '', opts = {}) {
    const harness = opts.harness ?? true
    const ui = opts.ui ?? false
    const parts = []
    if (harness) parts.push('harness=1')
    if (!ui) parts.push('noui=1')
    if (query) parts.push(query.replace(/^[?&]/, ''))
    await this.page.goto(`${ORIGIN}/?${parts.join('&')}`, { waitUntil: 'load' })
    await this.page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
    return this
  }
}

/** 等游戏就绪，返回就绪那一刻（页面时钟换算成的 Date.now() 毫秒） */
export async function waitReady(page, timeout = 90_000) {
  const h = await page.waitForFunction(
    () => (window.__lb && window.__lb.ready === true ? performance.timeOrigin + performance.now() : 0),
    null,
    { timeout, polling: 'raf' },
  )
  return /** @type {number} */ (await h.jsonValue())
}

/** p50 / p95 / p99 等 */
export function quantiles(arr, qs = [0.5, 0.95, 0.99]) {
  const a = [...arr].sort((x, y) => x - y)
  return qs.map((q) => (a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : NaN))
}
