// 自动化工具的公共部分：用本机的 Chrome（无界面）打开游戏，由脚本推进模拟、截图、读状态。
//
// 前提：开发服务器在跑（默认 http://127.0.0.1:5173，可用环境变量 LB_URL 改）。
//   npx vite --port 5173 --strictPort
//
// 游戏以 ?harness=1 打开时不跑实时循环，完全由 advance(秒) 推进，所以结果是确定的、可复现的。

import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const BASE_URL = process.env.LB_URL || 'http://127.0.0.1:5173'
export const SHOT_DIR = resolve(ROOT, '.shots')

export class Session {
  /** @param {import('playwright-core').Browser} browser @param {import('playwright-core').Page} page */
  constructor(browser, page) {
    this.browser = browser
    this.page = page
    /** 页面里出现的错误（控制台 error 与未捕获异常） */
    this.errors = []
    /** expect() 失败的记录 */
    this.failures = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') this.errors.push(msg.text())
    })
    page.on('pageerror', (err) => this.errors.push(String(err?.stack || err)))
  }

  /**
   * 打开游戏并等它就绪。
   * @param {string} query 额外的 URL 参数，例如 "t=0.3&pig=all&pos=0,200"
   * @param {{ harness?: boolean, ui?: boolean }} [opts]
   */
  async open(query = '', opts = {}) {
    const harness = opts.harness ?? true
    const ui = opts.ui ?? false
    const parts = []
    if (harness) parts.push('harness=1')
    if (!ui) parts.push('noui=1')
    if (query) parts.push(query.replace(/^[?&]/, ''))
    const url = `${BASE_URL}/?${parts.join('&')}`
    await this.page.goto(url, { waitUntil: 'load' })
    await this.page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
    return this
  }

  /** 调用 window.__lb 上的方法 */
  async call(name, ...args) {
    return this.page.evaluate(([n, a]) => window.__lb[n](...a), [name, args])
  }

  /** 在页面里执行一段代码。函数体里可以用 lb（= window.__lb）和 game（= lb.game）。 */
  async eval(body) {
    return this.page.evaluate(`(async () => { const lb = window.__lb; const game = lb.game; ${body} })()`)
  }

  /** 推进模拟若干秒，返回状态快照 */
  async advance(seconds, stepHz = 60) {
    return this.call('advance', seconds, stepHz)
  }

  async state() {
    return this.call('state')
  }

  /** 截图，存到 .shots/<name>.png（name 也可以是绝对路径） */
  async shot(name) {
    const path = name.includes('/') ? resolve(name) : resolve(SHOT_DIR, name.endsWith('.png') ? name : `${name}.png`)
    mkdirSync(dirname(path), { recursive: true })
    await this.call('render')
    await this.page.screenshot({ path })
    return path
  }

  /** 断言：不满足时记下来，脚本结束时统一报告 */
  expect(cond, message) {
    if (!cond) {
      this.failures.push(message)
      console.log(`  ✗ ${message}`)
    } else {
      console.log(`  ✓ ${message}`)
    }
    return !!cond
  }

  async close() {
    await this.browser.close()
  }
}

/**
 * 启动无界面 Chrome。
 * @param {{ width?: number, height?: number, dpr?: number, headless?: boolean }} [opts]
 */
export async function launch(opts = {}) {
  const { width = 1280, height = 800, dpr = 1, headless = true } = opts
  const browser = await chromium.launch({
    channel: 'chrome',
    headless,
    args: [
      '--use-angle=metal',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
      '--hide-scrollbars',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  })
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr })
  const page = await ctx.newPage()
  return new Session(browser, page)
}

/** 解析形如 --key value / --flag 的命令行参数 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) out[key] = true
      else {
        out[key] = next
        i++
      }
    } else out._.push(a)
  }
  return out
}
