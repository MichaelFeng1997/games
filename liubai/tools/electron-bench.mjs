#!/usr/bin/env node
// 桌面版（Electron）和网页版（本机 Chrome）对比：包体、冷启动、实时帧时、GPU。
//
//   npm run desktop:bench                                   # 先打包，再全部量一遍
//   node tools/electron-bench.mjs [--parts size,start,frames,gpu] [--runs 3] [--secs 12] [--rounds 2]
//                                 [--app desktop/release/mac/Liubai.app]     # 量手工打好的包（tools/desktop-pack.mjs）
//
// 网页版用 vite preview 在 127.0.0.1:5259 上服务同一份 dist/（本脚本自己起、自己停）。
// 两边都是有界面的窗口（会在屏幕上弹出来、量完就关）；声音静音。
//
//   size    Electron 运行时（macOS arm64）多大、各部分多大；dist 多大；各自 zip（ditto，和公证用的同一种）以后多大
//   start   从启动进程到游戏画出第一帧（main.ts 里 game.render() 之后 __lb.ready = true 的那一刻），
//           冷（全新的用户目录：没有 V8 代码缓存、没有着色器缓存）、热（同一个用户目录再开）各 --runs 次。
//           含 Playwright 连上去的开销（两边都有），不含操作系统的文件缓存（清不掉：要 sudo purge）
//   frames  实时跑（不是 harness），窗口 1280×720 CSS 像素 × 设备像素比 2 = 画布 2560×1440，精细档；
//           出生点、稿院前院两处，各暖 4 秒再量 --secs 秒：帧间隔（requestAnimationFrame）、
//           每帧 CPU（模拟 + 提交渲染）、每帧 GPU（游戏自己的计时查询）的 p50 / p95 / p99。
//           稿院里疵的 AI 关掉、主角不掉形（两边的负担一样）。两边交替量 --rounds 轮
//   gpu     Electron：app.getGPUFeatureStatus()、getGPUInfo('complete') 里的 GL 实现；Chrome：chrome://gpu；两边的 WebGL 渲染器串
//
// 结果打在终端上，也写到 .shots/electron-bench.json。机器上同时跑着别的东西时数字会抖：看中位数、多跑几轮。

import { chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from './lib.mjs'
import { DIST, ELECTRON, PROFILE_DIR, ROOT, SHOT_DIR, checkBuilt, freshProfile, launchDesktop, quantiles } from './electron-lib.mjs'

const args = parseArgs()
const parts = String(args.parts || 'size,start,frames,gpu').split(',')
const RUNS = Number(args.runs || 3)
const SECS = Number(args.secs || 12)
const ROUNDS = Number(args.rounds || 2)
const PORT = 5259
const WEB = `http://127.0.0.1:${PORT}`
const APP = args.app ? resolve(String(args.app)) : null
const ELECTRON_APP = resolve(ELECTRON, '../../..')
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—')
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—')
const MB = (b) => (b / 1048576).toFixed(1)
const out = { when: new Date().toISOString(), electronApp: APP ?? ELECTRON_APP }

checkBuilt()

// ───────────────────────────── 启动两边 ─────────────────────────────

/** 网页版：本地 vite preview（只在要用时起一次） */
let preview = null
async function ensurePreview() {
  if (preview) return
  preview = spawn(resolve(ROOT, 'node_modules/.bin/vite'), ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
  const t0 = Date.now()
  while (Date.now() - t0 < 20_000) {
    try {
      const r = await fetch(`${WEB}/`)
      if (r.ok) return
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`vite preview 在 ${PORT} 上没起来`)
}
function stopPreview() {
  if (preview && preview.exitCode === null) preview.kill('SIGTERM')
  preview = null
}

const CHROME_ARGS = ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check']

/** Chrome：有界面；profile 给了就用这个用户目录（热启动），没给就是 Playwright 的临时目录（冷） */
async function launchChrome({ query, profile = null, width = 1280, height = 800 }) {
  await ensurePreview()
  const t0 = Date.now()
  let browser = null
  let ctx
  if (profile) {
    ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, args: CHROME_ARGS, viewport: { width, height }, deviceScaleFactor: 2 })
  } else {
    browser = await chromium.launch({ channel: 'chrome', headless: false, args: CHROME_ARGS })
    ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 })
  }
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await page.goto(`${WEB}/?${query}`, { waitUntil: 'commit' })
  return { page, t0, close: () => (browser ? browser.close() : ctx.close()), browserVersion: browser ? browser.version() : ctx.browser()?.version() }
}

function launchElectron({ query, profile, size = '1280x800' }) {
  return launchDesktop({ query, profile, size, app: APP })
}

/** 等 __lb.ready；返回 { ready（毫秒，Date.now() 的时钟）, nav（导航开始）, dcl } */
async function readyTimes(page) {
  await page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000, polling: 16 })
  return page.evaluate(() => {
    // 就绪那一刻：页面里没打点，用“第一次看到”的时刻（16 毫秒一查）
    const nav = performance.getEntriesByType('navigation')[0]
    return { now: performance.timeOrigin + performance.now(), nav: performance.timeOrigin, dcl: performance.timeOrigin + (nav ? nav.domContentLoadedEventEnd : 0) }
  })
}

// ───────────────────────────── 包体 ─────────────────────────────

function du(p) {
  return Number(execFileSync('du', ['-sk', p]).toString().split('\t')[0]) * 1024
}
function zipSize(src, name) {
  const dir = mkdtempSync(join(SHOT_DIR, 'zip-'))
  const z = join(dir, name)
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', src, z])
  const s = statSync(z).size
  rmSync(dir, { recursive: true, force: true })
  return s
}

function partSize() {
  console.log('── 包体')
  mkdirSync(SHOT_DIR, { recursive: true })
  const app = APP ?? ELECTRON_APP
  const fw = join(app, 'Contents/Frameworks')
  const fwName = readdirSync(fw).find((n) => n.endsWith('Framework.framework'))
  const A = join(fw, fwName, 'Versions/A')
  const lproj = readdirSync(join(A, 'Resources')).filter((n) => n.endsWith('.lproj'))
  const r = {
    app: du(app),
    frameworkBinary: statSync(join(A, fwName.replace('.framework', ''))).size,
    libraries: du(join(A, 'Libraries')),
    resources: du(join(A, 'Resources')),
    locales: lproj.reduce((s, n) => s + du(join(A, 'Resources', n)), 0),
    localeCount: lproj.length,
    dist: du(DIST),
    distAudio: du(join(DIST, 'audio')),
    appZip: zipSize(app, 'app.zip'),
    distZip: zipSize(DIST, 'dist.zip'),
  }
  out.size = r
  console.log(`  ${APP ? '手工打的包' : 'Electron 45.8.1 运行时（node_modules 里的 Electron.app）'}：${MB(r.app)} MB，zip ${MB(r.appZip)} MB`)
  console.log(`    其中 Electron Framework 本体 ${MB(r.frameworkBinary)} MB，Libraries（ANGLE、SwiftShader、ffmpeg）${MB(r.libraries)} MB，Resources ${MB(r.resources)} MB（${r.localeCount} 种语言 ${MB(r.locales)} MB）`)
  console.log(`  游戏 dist：${MB(r.dist)} MB（录音 ${MB(r.distAudio)} MB），zip ${MB(r.distZip)} MB`)
  if (!APP) console.log(`  估计的发行包（运行时 + dist）：${MB(r.app + r.dist)} MB，zip 约 ${MB(r.appZip + r.distZip)} MB；只留中英文语言再少约 ${MB(r.locales * (1 - 3 / r.localeCount))} MB`)
}

// ───────────────────────────── 冷启动 ─────────────────────────────

async function partStart() {
  console.log(`── 启动到第一帧（各 ${RUNS} 次；毫秒，含 Playwright 连上的开销）`)
  const query = 'nosave=1'
  const rows = { electronCold: [], electronWarm: [], chromeCold: [], chromeWarm: [] }
  const warmE = freshProfile('bench-start-warm')
  const warmC = freshProfile('bench-start-chrome')
  // 热的那两份先各开一次（写下代码缓存、着色器缓存）
  {
    const e = await launchElectron({ query, profile: warmE })
    await readyTimes(e.page)
    await e.page.waitForTimeout(1500)
    await e.app.close()
    const c = await launchChrome({ query, profile: warmC })
    await readyTimes(c.page)
    await c.page.waitForTimeout(1500)
    await c.close()
  }
  for (let i = 0; i < RUNS; i++) {
    for (const kind of ['electronCold', 'chromeCold', 'electronWarm', 'chromeWarm']) {
      const isE = kind.startsWith('electron')
      const warm = kind.endsWith('Warm')
      const h = isE
        ? await launchElectron({ query, profile: warm ? warmE : freshProfile(`bench-start-cold-${i}`) })
        : await launchChrome({ query, profile: warm ? warmC : null })
      const t = await readyTimes(h.page)
      rows[kind].push({ total: t.now - h.t0, toNav: t.nav - h.t0, navToReady: t.now - t.nav, dcl: t.dcl - t.nav })
      await (isE ? h.app.close() : h.close())
    }
  }
  const med = (a, k) => quantiles(a.map((x) => x[k]), [0.5])[0]
  out.start = {}
  for (const [k, a] of Object.entries(rows)) {
    out.start[k] = { runs: a, median: { total: med(a, 'total'), toNav: med(a, 'toNav'), navToReady: med(a, 'navToReady'), dcl: med(a, 'dcl') } }
    const m = out.start[k].median
    console.log(`  ${k.padEnd(13)} 中位 ${f1(m.total).padStart(7)}（进程→开始导航 ${f1(m.toNav)}，导航→就绪 ${f1(m.navToReady)}，其中 DOMContentLoaded ${f1(m.dcl)}）  各次 ${a.map((x) => Math.round(x.total)).join(' / ')}`)
  }
  stopPreview()
}

// ───────────────────────────── 实时帧时 ─────────────────────────────

const VIEWS = {
  spawn: { q: '', setup: '' },
  // 稿院前院，朝画室（西北）；疵的 AI 关掉、主角不掉形
  gaoyuan: {
    q: '&pos=-124,295',
    setup: `
      const s = game.player.state.position
      const yaw = Math.atan2(-(-135.4 - s.x), -(251.4 - s.z))
      lb.teleport(s.x, s.z, undefined, yaw); lb.setCam(yaw)
      if (lb.ai) lb.ai(false)
      if (lb.god) lb.god(true)`,
  },
}

const MEASURE = (warm, secs) => `
  const lb = window.__lb, game = lb.game
  await new Promise((r) => setTimeout(r, ${warm * 1000}))
  const dt = [], cpu = [], gpu = []
  let last = performance.now()
  const end = last + ${secs * 1000}
  await new Promise((res) => {
    const f = (now) => {
      dt.push(now - last); last = now
      cpu.push(game.perf.simMs + game.perf.renderMs)
      if (game.pipeline.gpuMs > 0) gpu.push(game.pipeline.gpuMs)
      if (now < end) requestAnimationFrame(f); else res()
    }
    requestAnimationFrame(f)
  })
  dt.shift()
  const gl = game.renderer.getContext()
  const p = game.pipeline
  return { dt, cpu, gpu, canvas: [gl.drawingBufferWidth, gl.drawingBufferHeight], internal: [p.internal.x, p.internal.y], scale: p.renderScale, tier: p.tier?.name ?? '?',
           dpr: devicePixelRatio, calls: game.renderer.info.render.calls, tris: game.renderer.info.render.triangles, hidden: document.hidden }
`

async function partFrames() {
  console.log(`── 实时帧时（2560×1440 画布，精细档；暖 4 秒、量 ${SECS} 秒；${ROUNDS} 轮交替）`)
  const res = {}
  for (let round = 0; round < ROUNDS; round++) {
    for (const view of Object.keys(VIEWS)) {
      for (const who of ['electron', 'chrome']) {
        const query = `skipIntro=1&nosave=1&t=0.4${VIEWS[view].q}`
        const h = who === 'electron' ? await launchElectron({ query, profile: freshProfile('bench-frames'), size: '1280x720' }) : await launchChrome({ query, width: 1280, height: 720 })
        await readyTimes(h.page)
        if (VIEWS[view].setup) await h.page.evaluate(`(async () => { const lb = window.__lb, game = lb.game; ${VIEWS[view].setup} })()`)
        if (who === 'electron') await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus())
        else await h.page.bringToFront()
        const r = await h.page.evaluate(`(async () => { ${MEASURE(4, SECS)} })()`)
        if (round === 0) await h.page.screenshot({ path: resolve(SHOT_DIR, `bench-${who}-${view}.png`) })
        await (who === 'electron' ? h.app.close() : h.close())
        const key = `${who}:${view}`
        const acc = (res[key] ??= { dt: [], cpu: [], gpu: [], meta: [] })
        acc.dt.push(...r.dt)
        acc.cpu.push(...r.cpu)
        acc.gpu.push(...r.gpu)
        acc.meta.push({ canvas: r.canvas, internal: r.internal, scale: r.scale, tier: r.tier, dpr: r.dpr, calls: r.calls, tris: r.tris, hidden: r.hidden, frames: r.dt.length })
        const [a, b, c] = quantiles(r.dt)
        console.log(`  第 ${round + 1} 轮 ${key.padEnd(17)} 帧间隔 p50 ${f2(a)} p95 ${f2(b)} p99 ${f2(c)}；画布 ${r.canvas.join('×')} 内部 ${r.internal.join('×')}（${r.tier}，倍率 ${f2(r.scale)}）${r.calls} 次绘制${r.hidden ? '（窗口被挡住了！）' : ''}`)
      }
    }
  }
  stopPreview()
  out.frames = {}
  console.log('  ── 合起来（毫秒）')
  console.log('  ' + ['', '帧间隔 p50/p95/p99', '>20ms 的帧', 'CPU p50/p95/p99', 'GPU p50/p95/p99'].join(' | '))
  for (const [key, a] of Object.entries(res)) {
    const dt = quantiles(a.dt)
    const cpu = quantiles(a.cpu)
    const gpu = quantiles(a.gpu)
    const slow = a.dt.filter((x) => x > 20).length / a.dt.length
    const fps = 1000 / (a.dt.reduce((s, x) => s + x, 0) / a.dt.length)
    out.frames[key] = { dt, cpu, gpu, slowShare: slow, fps, frames: a.dt.length, meta: a.meta }
    console.log(`  ${key.padEnd(17)} | ${dt.map(f2).join(' / ')} | ${(slow * 100).toFixed(1)}%（平均 ${f1(fps)} 帧/秒，${a.dt.length} 帧）| ${cpu.map(f2).join(' / ')} | ${gpu.map(f2).join(' / ')}`)
  }
}

// ───────────────────────────── GPU ─────────────────────────────

async function partGpu() {
  console.log('── GPU')
  const e = await launchElectron({ query: 'harness=1&noui=1', profile: freshProfile('bench-gpu') })
  await readyTimes(e.page)
  const main = await e.app.evaluate(async ({ app }) => {
    const info = await app.getGPUInfo('complete')
    const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]))
    return {
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, v8: process.versions.v8 },
      feature: app.getGPUFeatureStatus(),
      aux: pick(info.auxAttributes || {}, ['glImplementationParts', 'displayType', 'passthroughCmdDecoder', 'isAsan', 'skiaBackendType']),
      gpu: (info.gpuDevice || []).map((d) => pick(d, ['vendorString', 'deviceString', 'active', 'driverVendor', 'driverVersion'])),
      machine: pick(info, ['machineModelName', 'machineModelVersion']),
      gl: pick(info.auxAttributes || {}, ['glRenderer', 'glVendor', 'glVersion']),
      args: app.commandLine.hasSwitch('use-angle') ? app.commandLine.getSwitchValue('use-angle') : '(默认)',
    }
  })
  const pageE = await e.page.evaluate(() => {
    const gl = window.__lb.game.renderer.getContext()
    const d = gl.getExtension('WEBGL_debug_renderer_info')
    return { renderer: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?', timer: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'), maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE), webgpu: 'gpu' in navigator }
  })
  await e.app.close()
  out.gpu = { electron: { ...main, page: pageE } }
  console.log(`  Electron ${main.versions.electron}（Chromium ${main.versions.chrome}，Node ${main.versions.node}）`)
  console.log(`    WebGL 渲染器：${pageE.renderer}；GPU 计时扩展 ${pageE.timer ? '有' : '没有'}`)
  console.log(`    GL 实现：${main.aux.glImplementationParts ?? '?'}；Skia 后端 ${main.aux.skiaBackendType ?? '?'}；${main.gpu.map((g) => `${g.vendorString || ''} ${g.deviceString || ''}`.trim()).join('、')}`)
  console.log(`    getGPUFeatureStatus：${Object.entries(main.feature).map(([k, v]) => `${k}=${v}`).join(' ')}`)
  // Chrome：同一台机器上的 chrome://gpu
  const c = await launchChrome({ query: 'harness=1&noui=1' })
  await readyTimes(c.page)
  const pageC = await c.page.evaluate(() => {
    const gl = window.__lb.game.renderer.getContext()
    const d = gl.getExtension('WEBGL_debug_renderer_info')
    return { renderer: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?', timer: !!gl.getExtension('EXT_disjoint_timer_query_webgl2') }
  })
  await c.page.goto('chrome://gpu')
  await c.page.waitForTimeout(1500)
  const text = await c.page.evaluate(() => {
    // chrome://gpu 的内容在 shadow DOM 里
    const walk = (n, acc) => {
      if (n.shadowRoot) walk(n.shadowRoot, acc)
      for (const ch of n.childNodes || []) {
        if (ch.nodeType === 3) acc.push(ch.textContent)
        else walk(ch, acc)
      }
      return acc
    }
    return walk(document.body, []).join('\n')
  })
  await c.close()
  stopPreview()
  // 文字一行一格：「名字:」下一格是值；「GL implementation parts」「:」「(gl=…)」
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const after = (name) => {
    const i = lines.indexOf(name)
    if (i < 0) return '?'
    return lines[i + 1] === ':' ? lines[i + 2] : lines[i + 1]
  }
  const feat = {}
  const from = lines.indexOf('Graphics Feature Status')
  for (let i = from + 2; from >= 0 && i < lines.length - 1; i++) {
    if (/^=+$/.test(lines[i + 1]) || /^(Problems Detected|Driver Bug Workarounds|Driver Information|Version Information)$/.test(lines[i])) break
    if (lines[i].endsWith(':') && lines[i + 1] !== '*') feat[lines[i].slice(0, -1)] = lines[i + 1]
  }
  out.gpu.chrome = { version: c.browserVersion, page: pageC, glImpl: after('GL implementation parts'), sandboxed: after('Sandboxed'), inProcessGpu: after('In-process GPU'), feature: feat }
  console.log(`  Chrome ${c.browserVersion}`)
  console.log(`    WebGL 渲染器：${pageC.renderer}；GPU 计时扩展 ${pageC.timer ? '有' : '没有'}`)
  console.log(`    GL 实现：${out.gpu.chrome.glImpl}`)
  console.log(`    chrome://gpu：${Object.entries(feat).map(([k, v]) => `${k}=${v}`).join('；') || '（没读到）'}`)
}

// ───────────────────────────── 跑 ─────────────────────────────

let code = 0
try {
  if (parts.includes('size')) partSize()
  if (parts.includes('start')) await partStart()
  if (parts.includes('frames')) await partFrames()
  if (parts.includes('gpu')) await partGpu()
} catch (err) {
  console.log(`ERROR: ${err?.stack || err}`)
  code = 1
} finally {
  stopPreview()
  rmSync(PROFILE_DIR, { recursive: true, force: true })
}
mkdirSync(SHOT_DIR, { recursive: true })
const file = resolve(SHOT_DIR, 'electron-bench.json')
let prev = {}
try {
  if (existsSync(file)) prev = JSON.parse(readFileSync(file, 'utf8'))
} catch {
  /* 坏了就重写 */
}
writeFileSync(file, JSON.stringify({ ...prev, ...out }, null, 1))
console.log(`\n写到 ${file}`)
process.exit(code)
