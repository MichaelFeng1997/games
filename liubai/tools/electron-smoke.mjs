#!/usr/bin/env node
// 桌面版（Electron）的冒烟测试：打好的程序能起来、能玩、存档能留住、关得住门。
//
//   npm run desktop:smoke                       # 先打包（网页 + 外壳），再跑全部
//   node tools/electron-smoke.mjs [--only boot,harness,fonts,audio,platform,scenario,csp,save,wired]
//                                 [--scenario tools/scenarios/smoke.mjs,tools/scenarios/interact-basic.mjs]（默认就是这两个）
//                                 [--no-pointerlock] [--app desktop/release/mac/Liubai.app]
//
// --app：测手工打好的包（tools/desktop-pack.mjs），而不是 node_modules 里的 Electron + desktop/out/main.js
//
// 三次启动（窗口会出现在屏幕上、抢一下焦点；声音是静音的）：
//   ① 试玩模式（harness=1）：首帧、__lb 与 advance、字体、音频 Worker、平台适配层、现有的试玩脚本、CSP 与导航
//   ② 正常模式（真存档）：走到一处，等自动存档写下；按设备的设置写一项，1.5 秒后硬杀（SIGKILL）
//   ③ 用同一份 userData 再开：人在上一次存下的地方，设置还在；锁鼠标；lbDesktop.quit() 正常退出
//   ④ 接进游戏的几样：暂歇里的收卷、设置里的全屏（按设备记、开局恢复）、失焦暂停、
//      关窗和收卷时存一次（交战中不存）、指针停着不动时换页不抢键盘的焦点。又开四次窗口
//
// 页面里的 console.error、未捕获的异常、[assets] 加载失败、主进程日志里的 404 都算失败。
// CSP 那一段故意去碰外面，Chromium 会为每次拦截打一条 error：那一段里只认“Refused to …/Content Security Policy”的。
// 用户数据放在 .shots/electron-profiles/（每次清掉重来，全过以后删掉），不碰 ~/Library/Application Support/liubai。

import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { extname, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from './lib.mjs'
import { DIST, DesktopSession, ELECTRON, MAIN, ORIGIN, PROFILE_DIR, ROOT, checkBuilt, freshProfile, launchDesktop, packedExe, waitReady } from './electron-lib.mjs'

const args = parseArgs()
const only = args.only ? String(args.only).split(',') : null
const want = (k) => !only || only.includes(k)
const SCENARIOS = String(args.scenario || 'tools/scenarios/smoke.mjs,tools/scenarios/interact-basic.mjs').split(',').filter(Boolean)
const APP = args.app ? resolve(String(args.app)) : null
const PKG = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))

const failures = []
let passes = 0
function expect(cond, msg) {
  if (cond) {
    passes++
    console.log(`  ✓ ${msg}`)
  } else {
    failures.push(msg)
    console.log(`  ✗ ${msg}`)
  }
  return !!cond
}
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : String(v))

/** CSP 那一段故意去取的、不该取到的地址（主进程日志里它们的 403/404 是预期的） */
const PROBES = ['/no-such-file.js', '/..%2fpackage.json', '/%2e%2e/package.json', '/assets/../../package.json', '/%2e%2e%2fdesktop%2fout%2fmain.js', '/assets/..%2f..%2f..%2fpackage.json']

/** CSP 那一段里 Chromium 为每次拦截打的 error（含 Permissions-Policy 挡下蓝牙那一次） */
const CSP_NOISE = /Content Security Policy|Refused to|ERR_BLOCKED_BY_CLIENT|Failed to fetch|Failed to load resource|Not allowed to load local resource|Permissions policy violation/

/** 页面里的 error / pageerror / [assets] 警告，按“现在是不是在 CSP 那一段”分开记 */
function watchPage(page) {
  const w = { errors: [], cspNoise: [], assetWarn: [], inCsp: false }
  page.on('console', (m) => {
    const text = m.text()
    if (m.type() === 'error') {
      if (w.inCsp && CSP_NOISE.test(text)) w.cspNoise.push(text)
      else w.errors.push(text)
    }
    // interact-basic 故意登记的 test-* 素材（一个失败、一个永远不回来）不算
    if (m.type() === 'warning' && /\[assets\]|加载失败/.test(text) && !/\btest-/.test(text)) w.assetWarn.push(text.split('\n')[0])
  })
  page.on('pageerror', (e) => w.errors.push(String(e?.stack || e)))
  return w
}

/**
 * 平台适配层（src/platform/index.ts）打成一段 IIFE，注入页面单测它的接口。
 * 它已经接进游戏（暂歇、设置、ui/index.ts 都在用游戏自己那一份）；注入的这一份是另一个实例，只用来测接口本身
 */
async function platformBundle() {
  const { build } = await import('vite')
  const out = await build({
    configFile: false,
    root: ROOT,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: resolve(ROOT, 'src/platform/index.ts'), formats: ['iife'], name: 'LbPlatform', fileName: () => 'platform.js' },
    },
  })
  const res = Array.isArray(out) ? out[0] : out
  const chunk = res.output.find((o) => o.type === 'chunk')
  return `${chunk.code}\nwindow.LbPlatform = LbPlatform;`
}

/** dist 里的全部文件：地址、该是什么类型、多大 */
function listDist() {
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.m4a': 'audio/mp4', '.txt': 'text/plain', '.json': 'application/json', '.wasm': 'application/wasm' }
  const out = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = resolve(dir, e.name)
      if (e.isDirectory()) walk(p)
      else out.push({ url: '/' + relative(DIST, p).split(sep).join('/'), type: TYPES[extname(p)] ?? 'application/octet-stream', bytes: statSync(p).size })
    }
  }
  walk(DIST)
  return out
}

checkBuilt()
const t00 = Date.now()
let code = 0

// ═════════════════════════════ ① 试玩模式 ═════════════════════════════
const needOne = ['boot', 'harness', 'fonts', 'audio', 'platform', 'scenario', 'csp'].some(want)
if (needOne) {
  console.log('① 试玩模式（harness=1）')
  const profile = freshProfile('smoke-harness')
  const { app, page, t0, mainLog } = await launchDesktop({ query: 'harness=1&noui=1&t=0.4&pig=all', profile, app: APP })
  const w = watchPage(page)
  try {
    const readyAt = await waitReady(page)

    if (want('boot')) {
      console.log('— 启动')
      expect(page.url().startsWith(`${ORIGIN}/?harness=1`), `从 ${ORIGIN} 载入，查询串原样带进来（${page.url()}）`)
      console.log(`    启动到就绪 ${Math.round(readyAt - t0)} 毫秒（含 Playwright 连上的时间）`)
      const r = await page.evaluate(() => {
        const lb = window.__lb
        const gl = lb.game.renderer.getContext()
        const dbg = gl.getExtension('WEBGL_debug_renderer_info')
        // 首帧：把画布缩到 64×40 读回来，看是不是一整片单色（harness 下 preserveDrawingBuffer 开着）
        lb.render()
        const c = document.createElement('canvas')
        c.width = 64
        c.height = 40
        const x = c.getContext('2d')
        x.drawImage(lb.game.renderer.domElement, 0, 0, 64, 40)
        const px = x.getImageData(0, 0, 64, 40).data
        let sum = 0
        let sum2 = 0
        for (let i = 0; i < px.length; i += 4) {
          const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
          sum += l
          sum2 += l * l
        }
        const n = px.length / 4
        return {
          desk: window.lbDesktop ? Object.keys(window.lbDesktop).sort() : null,
          deskFrozen: window.lbDesktop ? Object.isFrozen(window.lbDesktop) : null,
          version: window.lbDesktop?.version,
          os: window.lbDesktop?.os,
          shell: window.lbDesktop?.shell,
          node: [typeof require, typeof process, typeof module, typeof Buffer],
          secure: window.isSecureContext,
          origin: location.origin,
          failed: lb.state().failed,
          frame: lb.game.frame,
          mean: sum / n,
          std: Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)),
          renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?',
          gl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
          gamepads: typeof navigator.getGamepads === 'function' ? Array.isArray([...navigator.getGamepads()]) : false,
        }
      })
      expect(r.failed.length === 0, `所有系统都加载成功（${r.failed.join(' ') || '无失败'}）`)
      expect(r.frame >= 1 && r.std > 8, `画出了第一帧，不是一片单色（亮度均值 ${f1(r.mean)}、标准差 ${f1(r.std)}）`)
      // app:// 协议：dist 里每个文件都取一遍，看状态和类型（Resource Timing 不记自定义协议，只好自己取）
      const files = listDist()
      const got = await page.evaluate(async (paths) => {
        const out = []
        for (const p of paths) {
          const r = await fetch(p)
          out.push([p, r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength])
        }
        return out
      }, files.map((f) => f.url))
      const wrong = []
      files.forEach((f, i) => {
        const [, status, type, bytes] = got[i]
        if (status !== 200 || !String(type).startsWith(f.type) || bytes !== f.bytes) wrong.push(`${f.url} ${status} ${type} ${bytes}/${f.bytes}`)
      })
      const types = [...new Set(got.slice(0, files.length).map((g) => g[2].split(';')[0]))].sort()
      expect(wrong.length === 0, `dist 里 ${files.length} 个文件经 app:// 全部 200、类型和大小都对（${types.join(' ')}）${wrong.slice(0, 3).join('；')}`)
      expect(r.gl2 && /Metal/.test(r.renderer), `WebGL2，ANGLE 走 Metal（${r.renderer}）`)
      expect(JSON.stringify(r.desk) === JSON.stringify(['isFullscreen', 'os', 'quit', 'setFullscreen', 'shell', 'version']), `window.lbDesktop 只有约定的六样（${r.desk?.join(' ')}）`)
      expect(r.version === PKG.version && r.os === process.platform && r.shell === 'electron', `lbDesktop：${r.shell} / ${r.os} / ${r.version}`)
      expect(r.node.every((t) => t === 'undefined'), `页面里没有 Node（require、process、module、Buffer 都是 ${[...new Set(r.node)].join('/')}）`)
      expect(r.secure && r.origin === ORIGIN, `安全上下文，origin = ${r.origin}`)
      expect(r.gamepads, 'navigator.getGamepads() 可用（真手柄要插上才测得到）')
      // 主进程这一侧：窗口的 webPreferences 真的是这样开的
      const wp = await app.evaluate(({ BrowserWindow, app: a }) => {
        const wins = BrowserWindow.getAllWindows()
        const wc = wins[0].webContents
        const p = wc.getLastWebPreferences() || {}
        const [cw, ch] = wins[0].getContentSize()
        return { n: wins.length, ci: p.contextIsolation, sb: p.sandbox, ni: p.nodeIntegration, bt: wc.getBackgroundThrottling(), packaged: a.isPackaged, size: [cw, ch] }
      })
      expect(wp.n === 1 && wp.ci === true && wp.sb === true && wp.ni === false && wp.bt === false, `一个窗口；contextIsolation ${wp.ci}、sandbox ${wp.sb}、nodeIntegration ${wp.ni}、backgroundThrottling ${wp.bt}`)
      console.log(`    ${APP ? '打好的包' : '开发版'}（app.isPackaged ${wp.packaged}），内容区 ${wp.size.join('×')}`)
    }

    if (want('harness')) {
      console.log('— 试玩接口')
      const r = await page.evaluate(() => {
        const lb = window.__lb
        const s0 = lb.state()
        const s1 = lb.advance(1)
        const f1 = lb.game.frame
        lb.advance(0.5, 30)
        const f2 = lb.game.frame
        lb.advance(0.5, 144)
        const f3 = lb.game.frame
        lb.move(0, 1)
        const s2 = lb.advance(2)
        lb.move(0, 0)
        return { t0: s0.time, t1: s1.time, df60: f1 - s0.frame, df30: f2 - f1, df144: f3 - f2, z0: s1.pos[2], z1: s2.pos[2], grounded: s2.grounded }
      })
      expect(Math.abs(r.t1 - r.t0 - 1) < 0.02 && r.df60 === 60, `lb.advance(1) 走了 ${f1(r.t1 - r.t0)} 秒、${r.df60} 步`)
      expect(r.df30 === 15 && r.df144 === 72, `30 Hz 半秒 ${r.df30} 步，144 Hz 半秒 ${r.df144} 步`)
      expect(r.z0 - r.z1 > 5, `lb.move 往前走了 ${f1(r.z0 - r.z1)} 米`)
    }

    if (want('fonts')) {
      console.log('— 字体')
      const r = await page.evaluate(async () => {
        // 字体文件取不到时 load() 会抛 NetworkError：记成 error，往下照常判（别让整段冒烟停在这里）
        const load = (font, text) => document.fonts.load(font, text).catch((e) => [{ status: `error（${e.name}）` }])
        const a = await load('16px "Liubai Text"', '留白须臾')
        const b = await load('32px "Liubai Title"', '留白')
        const used = [...document.fonts].filter((f) => /Liubai/.test(f.family)).map((f) => `${f.family} ${f.status}`)
        return {
          text: a.map((f) => f.status),
          title: b.map((f) => f.status),
          checkText: document.fonts.check('16px "Liubai Text"', '留白'),
          checkTitle: document.fonts.check('32px "Liubai Title"', '留白'),
          used,
        }
      })
      expect(r.text.includes('loaded') && r.checkText, `朱雀仿宋（Liubai Text）载入：${r.text.join(',')}`)
      expect(r.title.includes('loaded') && r.checkTitle, `志莽行书（Liubai Title）载入：${r.title.join(',')}`)
      expect(r.used.length >= 2 && r.used.every((u) => u.endsWith('loaded')), `@font-face 两个都是 loaded（${r.used.join('；')}）`)
    }

    if (want('audio')) {
      console.log('— 声音（Worker 合成 + 录音解码）')
      const pre = await page.evaluate(() => window.__lb.game.audio.samples())
      expect(pre.ready.length > 0 && pre.failed.length === 0, `第一帧之前解好的录音 ${pre.ready.length} 个（m4a 经 fetch + decodeAudioData），失败 ${pre.failed.length}`)
      await page.evaluate(() => window.__lb.game.audio.unlock())
      const r = await page.evaluate(async () => {
        const lb = window.__lb
        const a = lb.game.audio
        let maxRms = 0
        const t0 = performance.now()
        await new Promise((res) => {
          const id = setInterval(() => {
            lb.advance(1 / 30, 30)
            maxRms = Math.max(maxRms, a.level())
            if (performance.now() - t0 > 4000) {
              clearInterval(id)
              res()
            }
          }, 33)
        })
        const st = a.stats()
        return { ctx: a.engine?.mx.ctx.state, rate: a.engine?.mx.ctx.sampleRate, bank: st?.bank, beds: st?.recordedBeds, maxRms, samples: a.samples() }
      })
      expect(r.ctx === 'running', `AudioContext ${r.ctx}（${r.rate} Hz）`)
      expect(r.bank?.mode === 'worker' && r.bank.built > 0 && r.bank.failed === 0, `合成在 Worker 里（模式 ${r.bank?.mode}，合成好 ${r.bank?.built} 个缓冲，失败 ${r.bank?.failed}）`)
      expect(r.maxRms > 1e-4, `总输出有信号（最大均方根 ${r.maxRms.toExponential(2)}；窗口是静音的，只是不送到声卡）`)
      expect(r.samples.failed.length === 0, `录音没有载入失败（循环的床：${(r.beds || []).join(' ')}）`)
    }

    if (want('platform')) {
      console.log('— 平台适配层（src/platform/index.ts）')
      await page.evaluate(await platformBundle())
      const isFs = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())
      const r = await page.evaluate(async () => {
        const P = window.LbPlatform
        const p = P.detectPlatform()
        const seen = []
        const off = p.fullscreen.onChange((on) => seen.push(on))
        const on = await p.fullscreen.set(true)
        return { name: p.name, os: p.os, version: p.version, canQuit: p.canQuit, ach: p.achievements.available, cloud: p.cloud.available, overlay: p.overlay.active, on, seen: (off(), seen) }
      })
      const mainOn = await isFs()
      expect(r.name === 'electron' && r.canQuit && r.version === PKG.version, `认出是桌面版（${r.name} / ${r.os} / ${r.version}，能退出）`)
      expect(!r.ach && !r.cloud && !r.overlay, '桌面版没有成就、云存档、Overlay（都是空实现）')
      expect(r.on === true && mainOn, `fullscreen.set(true) → ${r.on}，主进程看到的窗口 ${mainOn ? '全屏' : '不是全屏'}`)
      const off = await page.evaluate(() => window.LbPlatform.detectPlatform().fullscreen.set(false))
      expect(off === false && !(await isFs()), 'fullscreen.set(false) 退回窗口')
      // 快捷键在主进程里截下（before-input-event）。Playwright 的 keyboard 走 CDP、绕过这一层，
      // 所以用 webContents.sendInputEvent：和真按键走同一条路
      await page.evaluate(() => {
        window.__keysSeen = []
        window.addEventListener('keydown', (e) => window.__keysSeen.push(e.key), true)
      })
      const key = (keyCode, modifiers = []) =>
        app.evaluate(({ BrowserWindow }, [k, m]) => {
          const wc = BrowserWindow.getAllWindows()[0].webContents
          wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m })
          wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m })
        }, [keyCode, modifiers])
      await key('F11')
      await page.waitForTimeout(1600)
      const afterF11 = await isFs()
      await key('Enter', ['alt'])
      await page.waitForTimeout(1600)
      const afterAlt = await isFs()
      await key('W')
      await page.waitForTimeout(100)
      const seen = await page.evaluate(() => window.__keysSeen)
      expect(afterF11 && !afterAlt, `F11 进全屏（${afterF11}），Alt+Enter 退出（${!afterAlt}）`)
      expect(!seen.includes('F11') && !seen.includes('Enter') && seen.includes('w'), `游戏收不到这两下，别的键照常收到（页面看到：${seen.join(' ')}）`)
      const steam = await page.evaluate(() => {
        const s = window.LbPlatform.createSteamPlatform(window.lbDesktop)
        s.achievements.unlock('LB_TEST')
        const a = s.achievements.isUnlocked('LB_TEST')
        s.achievements.clear('LB_TEST')
        return { name: s.name, a, b: s.achievements.isUnlocked('LB_TEST'), canQuit: s.canQuit }
      })
      expect(steam.name === 'steam' && steam.a === true && steam.b === false && steam.canQuit, 'Steam 桩：成就的解锁、清除照收（记在内存里），退出、全屏沿用桌面版')
      const web = await page.evaluate(() => {
        const b = window.LbPlatform.createBrowserPlatform(document)
        return { name: b.name, canQuit: b.canQuit, fs: b.fullscreen.available }
      })
      expect(web.name === 'browser' && !web.canQuit && web.fs, '网页的实现：不能退出，全屏走 HTML 的接口')
      // 试玩模式下失焦不开暂歇（录像、测试一步步推进；没登记 blur 的监听）
      const hb = await page.evaluate(() => {
        window.dispatchEvent(new Event('blur'))
        return { paused: window.__lb.game.paused, open: document.querySelector('.lb-pause')?.classList.contains('lb-open') ?? false }
      })
      expect(!hb.paused && !hb.open, `试玩模式里失焦不开暂歇（paused ${hb.paused}）`)
    }

    if (want('scenario')) {
      for (const file of SCENARIOS) {
        console.log(`— 现有的试玩脚本：${file}`)
        const mod = await import(pathToFileURL(resolve(ROOT, file)).href)
        const s = new DesktopSession(app, page)
        try {
          await mod.default(s, args)
        } catch (err) {
          s.failures.push(`异常：${err?.stack || err}`)
        }
        expect(s.failures.length === 0 && s.errors.length === 0, `${file} 在桌面版上通过（${s.failures.length} 项未过，${s.errors.length} 条页面报错）`)
        for (const e of s.errors.slice(0, 4)) console.log(`      ${e.split('\n')[0]}`)
      }
    }

    if (want('csp')) {
      console.log('— 关门：CSP、导航、新窗口、外部请求')
      // 回到一个干净的页面再试（上面的脚本可能换过查询串）
      await page.goto(`${ORIGIN}/?harness=1&noui=1`, { waitUntil: 'load' })
      await waitReady(page)
      w.inCsp = true
      const r = await page.evaluate(async () => {
        const v = []
        document.addEventListener('securitypolicyviolation', (e) => v.push(`${e.effectiveDirective} ${e.blockedURI}`))
        const out = {}
        try {
          await fetch('https://example.com/')
          out.fetch = 'ok'
        } catch (e) {
          out.fetch = `拦下（${e.name}）`
        }
        out.img = await new Promise((res) => {
          const i = new Image()
          i.onload = () => res('ok')
          i.onerror = () => res('拦下')
          i.src = 'https://example.com/x.png'
        })
        const s = document.createElement('script')
        s.textContent = 'window.__inline = 1'
        document.head.appendChild(s)
        out.inline = window.__inline === 1 ? 'ran' : '没跑'
        try {
          out.evalFn = String(new Function('return 1')())
        } catch (e) {
          out.evalFn = `拦下（${e.name}）`
        }
        try {
          const ws = new WebSocket('wss://example.com/')
          out.ws = `建了（${ws.readyState}）`
          ws.close()
        } catch (e) {
          out.ws = `拦下（${e.name}）`
        }
        out.open = window.open('https://example.com/') === null ? 'null' : '开了'
        await new Promise((res) => setTimeout(res, 300))
        return { ...out, v }
      })
      expect(r.fetch.startsWith('拦下') && r.v.some((x) => x.startsWith('connect-src https://example.com')), `fetch('https://example.com') ${r.fetch}，CSP connect-src`)
      expect(r.img === '拦下' && r.v.some((x) => x.startsWith('img-src')), `外部图片 ${r.img}（img-src）`)
      expect(r.inline === '没跑' && r.v.some((x) => x.startsWith('script-src-elem inline') || x.startsWith('script-src inline')), `内联脚本${r.inline}（script-src）`)
      expect(r.evalFn.startsWith('拦下'), `new Function ${r.evalFn}（不许 eval）`)
      expect(r.v.some((x) => x.startsWith('connect-src wss:')), `WebSocket 连不出去（${r.ws}，CSP connect-src）`)
      const probe = await page.evaluate(async (paths) => {
        const out = []
        for (const p of paths) out.push(`${p} ${(await fetch(p)).status}`)
        return out
      }, PROBES)
      expect(probe.every((x) => / 40[34]$/.test(x)), `不存在的文件、../ 越界都取不到（${probe.join('；')}）`)
      expect(r.open === 'null' && app.windows().length === 1, `window.open 返回 ${r.open}，还是 ${app.windows().length} 个窗口`)
      // Permissions-Policy：设备、传感器、摄像头麦克风在页面里就关掉。实测过：没有它时，一次真点击里的
      // navigator.bluetooth.requestDevice() 会让 macOS 以隐私违例（缺 NSBluetoothAlwaysUsageDescription）杀掉整个程序
      const pp = await page.evaluate(async () => {
        const fp = document.permissionsPolicy || document.featurePolicy
        const off = ['bluetooth', 'hid', 'usb', 'serial', 'camera', 'microphone', 'geolocation', 'midi', 'display-capture']
        const on = ['fullscreen', 'gamepad', 'autoplay']
        window.__bt = null
        window.addEventListener(
          'mousedown',
          () =>
            navigator.bluetooth.requestDevice({ acceptAllDevices: true }).then(
              () => (window.__bt = '选上了设备'),
              (e) => (window.__bt = e.name),
            ),
          { once: true },
        )
        return { header: (await fetch('/')).headers.get('permissions-policy') ?? '', blocked: off.filter((f) => fp && !fp.allowsFeature(f)), allowed: on.filter((f) => fp?.allowsFeature(f)) }
      })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus())
      const vp0 = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      await page.mouse.click(vp0.w / 2, vp0.h / 2)
      const bt = await page.waitForFunction(() => window.__bt, null, { timeout: 5000 }).then((h) => h.jsonValue(), () => '没有回音')
      expect(
        pp.header && pp.blocked.length === 9 && pp.allowed.length === 3 && bt === 'SecurityError',
        `Permissions-Policy 关掉 ${pp.blocked.join(' ')}，开着 ${pp.allowed.join(' ')}；点击里要蓝牙设备 → ${bt}，程序还在`,
      )
      for (const target of ['https://example.com/', 'file:///etc/hosts', 'http://127.0.0.1:9/']) {
        await page.evaluate((u) => {
          location.href = u
        }, target)
        await page.waitForTimeout(800)
        const still = await page.evaluate(() => location.origin + '|' + (window.__lb?.ready === true))
        expect(still === `${ORIGIN}|true`, `导航到 ${target} 被拦下（页面还在 ${still.split('|')[0]}、游戏还在）`)
      }
      // 会话那一道（不经 CSP）：主进程里用同一个会话去取一个本机地址，应当是 ERR_BLOCKED_BY_CLIENT（不是连不上）
      const sess = await app.evaluate(async ({ session }) => {
        try {
          await session.defaultSession.fetch('http://127.0.0.1:9/')
          return 'ok'
        } catch (e) {
          return String(e?.message || e)
        }
      })
      expect(/ERR_BLOCKED_BY_CLIENT/.test(sess), `会话层面拦外部请求（${sess.slice(0, 60)}）`)
      // 同一个 origin 里换查询串、刷新可以（游戏的“重新开始”就是 location.reload()）
      await page.evaluate(() => location.reload())
      await waitReady(page)
      expect(page.url().startsWith(`${ORIGIN}/?harness=1`), 'location.reload() 照常（同一个 origin 不拦）')
      w.inCsp = false
      console.log(`    （这一段 Chromium 为拦截打了 ${w.cspNoise.length} 条 error，算预期之内）`)
    }

    expect(w.errors.length === 0, `页面里没有 error / 未捕获的异常（${w.errors.length}）`)
    for (const e of w.errors.slice(0, 8)) console.log(`      ${e.split('\n').slice(0, 3).join(' | ')}`)
    expect(w.assetWarn.length === 0, `没有素材加载失败（${w.assetWarn.slice(0, 2).join('；')}）`)
    const log = readFileSync(resolve(profile, 'logs/desktop.log'), 'utf8')
    const httpBad = (log.match(/app:\/\/ [45]\d\d .*/g) || []).filter((l) => !/no-such-file\.js|package\.json$|main\.js$/.test(l))
    expect(httpBad.length === 0, `主进程日志里没有（越界试探以外的）app:// 4xx/5xx（${httpBad.slice(0, 3).join('；')}）`)
    const logBad = log.split('\n').filter((l) => /渲染进程退出|子进程退出/.test(l) || (/页面 error/.test(l) && !CSP_NOISE.test(l)))
    expect(logBad.length === 0, `主进程日志里没有（CSP 那一段以外的）页面 error、进程退出（${logBad.slice(0, 2).join('；')}）`)
    const blocked = (log.match(/拦下(导航|请求|重定向)|拒绝新窗口/g) || []).length
    console.log(`    主进程日志：拦下 ${blocked} 次（${log.split('\n').filter((l) => /拦下|拒绝/.test(l)).map((l) => l.split(' ').slice(1, 3).join(' ')).join('；')}）`)
    // 关窗即退出
    const exit = new Promise((res) => app.process().once('exit', (c) => res(c)))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const c = await Promise.race([exit, new Promise((res) => setTimeout(() => res('超时'), 8000))])
    expect(c === 0, `关掉窗口，程序就退出（退出码 ${c}）`)
  } catch (err) {
    failures.push(`异常：${String(err?.message || err).split('\n')[0]}`)
    console.log(`ERROR: ${err?.stack || err}`)
    for (const l of mainLog.slice(-10)) process.stdout.write(`      [main] ${l}`)
    code = 1
  } finally {
    await app.close().catch(() => {})
  }
}

// ═════════════════════════════ ②③ 存档跨两次启动 ═════════════════════════════
if (want('save')) {
  console.log('②③ 存档：一次启动里写下，下一次启动读到')
  const profile = freshProfile('smoke-save')
  const query = 'skipIntro=1&noui=1&t=0.4'
  const target = [6, 196]
  let saved = null
  {
    const { app, page } = await launchDesktop({ query, profile, app: APP })
    const w = watchPage(page)
    try {
      await waitReady(page)
      const s0 = await page.evaluate(() => ({ save: !window.__lb.game.flags.noSave, harness: window.__lb.game.flags.harness }))
      expect(s0.save && !s0.harness, '正常模式（不是 harness），存档开着')
      await page.evaluate(([x, z]) => window.__lb.teleport(x, z), target)
      // 自动存档：站稳了每 10 秒一次（journal.ts）
      const t0 = Date.now()
      while (Date.now() - t0 < 25_000) {
        saved = await page.evaluate(() => {
          const raw = localStorage.getItem('liubai.save.v2')
          return raw ? JSON.parse(raw) : null
        })
        if (saved?.pos && Math.hypot(saved.pos[0] - target[0], saved.pos[2] - target[1]) < 1.5) break
        await page.waitForTimeout(500)
      }
      expect(saved?.pos && Math.hypot(saved.pos[0] - target[0], saved.pos[2] - target[1]) < 1.5, `自动存档写下了位置 ${JSON.stringify(saved?.pos)}（${f1((Date.now() - t0) / 1000)} 秒）`)
      await page.evaluate(await platformBundle())
      await page.evaluate(() => window.LbPlatform.detectPlatform().device.set('smoke', { quality: 2, at: 'electron-smoke' }))
      expect(w.errors.length === 0, `第一次启动页面里没有 error（${w.errors.slice(0, 2).join('；')}）`)
      // 不正常关：设置写下 1.5 秒后直接 SIGKILL（像 Steam 的「停止」、崩溃）。Chromium 自己要攒几秒才把 localStorage 写盘，
      // main.ts 每秒催一次；下一次启动看设置还在不在
      await page.waitForTimeout(1500)
      app.process().kill('SIGKILL')
      await new Promise((res) => setTimeout(res, 500))
    } catch (err) {
      failures.push(`异常：${String(err?.message || err).split('\n')[0]}`)
      console.log(`ERROR: ${err?.stack || err}`)
      code = 1
    } finally {
      await app.close().catch(() => {})
    }
  }
  {
    const { app, page } = await launchDesktop({ query, profile, app: APP })
    const w = watchPage(page)
    try {
      await waitReady(page)
      const r = await page.evaluate(() => {
        const s = window.__lb.game.player.state.position
        return { pos: [s.x, s.y, s.z], save: window.__lb.game.save.data.pos }
      })
      expect(saved?.pos && Math.hypot(r.pos[0] - saved.pos[0], r.pos[2] - saved.pos[2]) < 0.6, `再开一次，人在上次存下的地方（${r.pos.map(f1).join(', ')}；存档 ${JSON.stringify(r.save)}）`)
      await page.evaluate(await platformBundle())
      const dev = await page.evaluate(() => window.LbPlatform.detectPlatform().device.get('smoke', null))
      expect(dev?.at === 'electron-smoke', `按设备的设置跨启动留着，上一次是写完 1.5 秒后被硬杀的（${JSON.stringify(dev)}）`)
      if (!args['no-pointerlock']) {
        // 锁鼠标：在一次真的点击里由游戏自己的 input.requestLock() 去要；锁上就马上放开
        await page.evaluate(() => {
          window.__lockSeen = false
          document.addEventListener('pointerlockchange', () => (window.__lockSeen ||= !!document.pointerLockElement))
          window.addEventListener('mousedown', () => window.__lb.game.input.requestLock(), { once: true })
        })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus())
        const vp = page.viewportSize() || (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
        await page.mouse.click(vp.width / 2, vp.height / 2)
        await page.waitForTimeout(400)
        const locked = await page.evaluate(() => {
          const seen = window.__lockSeen
          window.__lb.game.input.exitLock()
          return seen
        })
        expect(locked, '点一下画布能锁住鼠标（pointerLock 权限给了；锁上后立刻放开）')
      }
      expect(w.errors.length === 0, `第二次启动页面里没有 error（${w.errors.slice(0, 2).join('；')}）`)
      // 单实例：同一个用户目录再开一个，它应当马上自己退出，并把这一个叫到前面
      await app.evaluate(({ app: a }) => {
        globalThis.__second = 0
        a.on('second-instance', () => globalThis.__second++)
      })
      const exe = APP ? packedExe(APP) : ELECTRON
      const t1 = Date.now()
      const second = spawn(exe, [...(APP ? [] : [MAIN]), `--lb-user-data=${profile}`, '--lb-args=nosave=1'], { stdio: 'ignore' })
      const sc = await Promise.race([new Promise((res) => second.once('exit', (c) => res(c))), new Promise((res) => setTimeout(() => res('超时'), 10_000))])
      if (sc === '超时') second.kill()
      const seen = await app.evaluate(({ BrowserWindow }) => ({ n: globalThis.__second, wins: BrowserWindow.getAllWindows().length }))
      expect(sc === 0 && seen.n === 1 && seen.wins === 1, `单实例：第二个进程 ${Date.now() - t1} 毫秒后自己退出（退出码 ${sc}），第一个收到 second-instance ${seen.n} 次，还是 ${seen.wins} 个窗口`)
      // 经 preload 退出：进程自己退掉，退出码 0
      const exit = new Promise((res) => app.process().once('exit', (c) => res(c)))
      await page.evaluate(() => window.lbDesktop.quit()).catch(() => {})
      const c = await Promise.race([exit, new Promise((res) => setTimeout(() => res('超时'), 8000))])
      expect(c === 0, `lbDesktop.quit() 退出，退出码 ${c}`)
    } catch (err) {
      failures.push(`异常：${String(err?.message || err).split('\n')[0]}`)
      console.log(`ERROR: ${err?.stack || err}`)
      code = 1
    } finally {
      await app.close().catch(() => {})
    }
  }
}

// ═════════════════════════════ ④ 接进游戏的几样 ═════════════════════════════
// 正常模式、有界面（skipIntro，不出标题），同一份 userData 开四次
if (want('wired')) {
  console.log('④ 接进游戏：收卷、全屏、失焦暂停、关窗时存档')
  const profile = freshProfile('smoke-wired')
  const query = 'skipIntro=1&t=0.4'
  const KEY = 'liubai.save.v2'
  const A = [6, 196]
  const B = [12, 186]
  const D = [20, 180]
  const E = [8, 200]
  /** 第三次启动收卷前人站的地方（第四次核对） */
  let atQuit = null
  const near = (p, q, r = 1) => !!p && !!q && Math.hypot(p[0] - q[0], p[p.length - 1] - q[q.length - 1]) < r
  const fmt = (a) => (a ? a.map(f1).join(', ') : String(a))
  /** 一次启动：fn(page, app, w) 里做事；fn 返回以后要是进程还在，就关掉 */
  const run = async (fn) => {
    const { app, page, mainLog } = await launchDesktop({ query, profile, app: APP })
    const w = watchPage(page)
    const exited = new Promise((res) => app.process().once('exit', (c) => res(c)))
    try {
      await waitReady(page)
      await page.waitForTimeout(1200)
      await fn(page, app, exited)
      expect(w.errors.length === 0, `这一次启动页面里没有 error（${w.errors.slice(0, 2).join('；')}）`)
    } catch (err) {
      failures.push(`异常：${String(err?.message || err).split('\n')[0]}`)
      console.log(`ERROR: ${err?.stack || err}`)
      for (const l of mainLog.slice(-10)) process.stdout.write(`      [main] ${l}`)
      code = 1
    } finally {
      await app.close().catch(() => {})
    }
  }
  const win = (app, fn) => app.evaluate(({ BrowserWindow }, f) => (0, eval)(f)(BrowserWindow.getAllWindows()[0]), String(fn))
  const isFs = (app) => win(app, (w) => w.isFullScreen())
  const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
  const pos = (page) => page.evaluate(() => { const s = window.__lb.game.player.state.position; return [s.x, s.y, s.z] })
  const pauseState = (page) => page.evaluate(() => {
    const pages = [...document.querySelectorAll('.lb-pause-page')]
    return {
      paused: window.__lb.game.paused,
      open: document.querySelector('.lb-pause').classList.contains('lb-open'),
      on: pages.findIndex((p) => p.classList.contains('lb-on')),
      foc: (() => {
        const on = pages.find((p) => p.classList.contains('lb-on'))
        return on ? [...on.querySelectorAll('.lb-pause-item')].findIndex((e) => e.classList.contains('lb-focus')) : -1
      })(),
      menu: [...pages[0].querySelectorAll('.lb-pause-item')].map((e) => e.textContent),
      rows: [...pages[1].querySelectorAll('.lb-row-label')].map((e) => e.textContent),
      fsRow: [...pages[1].querySelectorAll('.lb-row')].find((r) => r.querySelector('.lb-row-label')?.textContent === '全屏')?.querySelector('.lb-chosen')?.textContent ?? null,
      quitText: pages[3]?.innerText.replace(/\s+/g, ' ').trim() ?? '',
    }
  })
  const devFs = (page) => page.evaluate(() => localStorage.getItem('liubai.device.fullscreen'))
  const key = async (page, k, n = 1) => {
    for (let i = 0; i < n; i++) {
      await page.keyboard.press(k)
      await page.waitForTimeout(60)
    }
  }
  /** 等到 cond(值) 为真（或超时），返回最后一次的值 */
  const until = async (get, cond, ms) => {
    const t0 = Date.now()
    let v = await get()
    while (!cond(v) && Date.now() - t0 < ms) {
      await new Promise((r) => setTimeout(r, 150))
      v = await get()
    }
    return v
  }

  // 第一次：暂歇和设置里多出来的两项；失焦暂停；设置里开全屏；挪到 B，关窗
  await run(async (page, app, exited) => {
    await key(page, 'Escape')
    await page.waitForTimeout(400)
    let ps = await pauseState(page)
    expect(ps.open && ps.menu.join('|') === '继续|设置|重新开始|收卷', `暂歇卡多了一项收卷（${ps.menu.join(' · ')}）`)
    const iq = ps.rows.indexOf('画面')
    expect(iq >= 0 && ps.rows[iq + 1] === '全屏' && ps.fsRow === '否', `设置里“画面”后面是“全屏”，此刻是“${ps.fsRow}”（${ps.rows.join(' · ')}）`)
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    // 失焦：Playwright 默认替页面假装一直有焦点（真的 blur 进不来）；这一段关掉那层假装，用真窗口的 blur()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await win(app, (w) => w.focus())
    await page.waitForTimeout(500)
    const before = await pauseState(page)
    await win(app, (w) => w.blur())
    ps = await until(() => pauseState(page), (v) => v.open, 2000)
    expect(!before.paused && ps.open && ps.paused && ps.on === 0, `窗口失焦就打开暂歇（之前 paused ${before.paused}，之后 ${ps.paused}）`)
    await win(app, (w) => w.focus())
    await page.waitForTimeout(400)
    ps = await pauseState(page)
    expect(ps.open, '回到窗口：暂歇还开着，等人自己点继续')
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    // F11（主进程截下）：进出全屏不算失焦，游戏不停；按设备记下
    await win(app, (w) => {
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F11' })
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F11' })
    })
    const fs1 = await until(() => isFs(app), (v) => v, 2500)
    const dev1 = await until(() => devFs(page), (v) => v === 'true', 1500)
    ps = await pauseState(page)
    await win(app, (w) => {
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F11' })
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F11' })
    })
    const fs2 = await until(() => isFs(app), (v) => !v, 2500)
    const dev2 = await until(() => devFs(page), (v) => v === 'false', 1500)
    expect(fs1 && !fs2 && !ps.paused && dev1 === 'true' && dev2 === 'false', `F11 进出全屏不开暂歇（paused ${ps.paused}），按设备记下（${dev1} → ${dev2}）`)
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    // 设置里开全屏：暂歇 → 设置 → 第五行（灵敏、颠倒、音量、画面、全屏）→ 右。
    // 指针先停在设置页“画面”那一行会出现的地方、不再动：换页时压在指针下面的行不该把键盘的焦点拿走
    // （原来的 pointerenter 会：焦点落到“画面”，右键改的是画质。真人的鼠标停在窗口中间时也一样）
    const parkAt = await page.evaluate(() => {
      const pz = document.querySelector('.lb-pause')
      const st = document.querySelectorAll('.lb-pause-page')[1]
      const was = [pz.classList.contains('lb-open'), st.classList.contains('lb-on')]
      pz.classList.add('lb-open')
      st.classList.add('lb-on')
      const row = [...st.querySelectorAll('.lb-row')].find((r) => r.querySelector('.lb-row-label')?.textContent === '画面')
      const b = row.getBoundingClientRect()
      pz.classList.toggle('lb-open', was[0])
      st.classList.toggle('lb-on', was[1])
      return [b.x + b.width * 0.75, b.y + b.height / 2]
    })
    await page.mouse.move(parkAt[0], parkAt[1])
    await page.waitForTimeout(200)
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    await key(page, 'ArrowDown')
    await key(page, 'Enter')
    await key(page, 'ArrowDown', 4)
    const at = await pauseState(page)
    await key(page, 'ArrowRight')
    const fs3 = await until(() => isFs(app), (v) => v, 4000)
    const dev3 = await until(() => devFs(page), (v) => v === 'true', 1500)
    ps = await pauseState(page)
    expect(at.on === 1 && at.foc === 4, `指针停在“画面”上不动、键盘走到第五行“全屏”（在第 ${at.on} 页第 ${at.foc} 行）`)
    expect(fs3 && dev3 === 'true' && ps.fsRow === '是', `设置里切到全屏：窗口 ${fs3 ? '全屏' : '没全屏'}，这一行“${ps.fsRow}”，按设备记下 ${dev3}`)
    await key(page, 'Escape')
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    // 关窗时存：自动存档写下 A，挪到 B，一秒后关窗
    await page.evaluate(([x, z]) => window.__lb.teleport(x, z), A)
    const sa = await until(() => stored(page), (v) => near(v?.pos, A, 1.5), 25_000)
    await page.evaluate(([x, z]) => window.__lb.teleport(x, z), B)
    await page.waitForTimeout(1200)
    const sb = await stored(page)
    expect(near(sa?.pos, A, 1.5) && near(sb?.pos, A, 1.5), `自动存档写下 A（${fmt(sa?.pos)}），挪到 B 一秒后存档里还是 A`)
    await win(app, (w) => w.close())
    const c = await Promise.race([exited, new Promise((r) => setTimeout(() => r('超时'), 8000))])
    expect(c === 0, `关窗退出（退出码 ${c}）`)
  })

  // 第二次：人在 B、全屏照上回；交战中收卷：先问一句，收了不存
  await run(async (page, app, exited) => {
    const p = await pos(page)
    const fs = await until(() => isFs(app), (v) => v, 3000)
    expect(near(p, B, 0.8), `再开：人在关窗前的地方 B（${fmt(p)}）——关窗那一下存了`)
    expect(fs, `再开：全屏照上回的样子（${fs}）`)
    await page.evaluate(([x, z]) => {
      window.__lb.game.combat.setEngaged('smoke-wired')
      window.__lb.teleport(x, z)
    }, D)
    await page.waitForTimeout(1200)
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    await key(page, 'ArrowDown', 3)
    await key(page, 'Enter')
    await page.waitForTimeout(200)
    const ps = await pauseState(page)
    const eng = await page.evaluate(() => !!window.__lb.game.combat.engaged)
    expect(eng && ps.on === 3 && /收卷？/.test(ps.quitText) && /不记/.test(ps.quitText), `正打着收卷：先问一句（${ps.quitText}）`)
    const t1 = Date.now()
    await key(page, 'ArrowUp')
    await key(page, 'Enter')
    const c = await Promise.race([exited, new Promise((r) => setTimeout(() => r('超时'), 8000))])
    expect(c === 0, `收卷退出（退出码 ${c}，按下后 ${Date.now() - t1} 毫秒）`)
  })

  // 第三次：交战中收的卷没存（人还在 B）；设置里关全屏；不在交战时收卷：存了再退
  await run(async (page, app, exited) => {
    const p = await pos(page)
    const s = await stored(page)
    expect(near(p, B, 0.8) && near(s?.pos, B, 0.8), `交战中收卷没存：人还在 B（${fmt(p)}；存档 ${fmt(s?.pos)}）`)
    await until(() => isFs(app), (v) => v, 3000)
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    await key(page, 'ArrowDown')
    await key(page, 'Enter')
    await key(page, 'ArrowDown', 4)
    const fsBefore = await isFs(app)
    await key(page, 'ArrowLeft')
    const fs = await until(() => isFs(app), (v) => !v, 4000)
    const dev = await until(() => devFs(page), (v) => v === 'false', 1500)
    expect(fsBefore && !fs && dev === 'false', `设置里关掉全屏：窗口 ${fsBefore ? '全屏' : '本来就不是全屏'} → ${fs ? '还是全屏' : '回到窗口'}，按设备记下 ${dev}`)
    await key(page, 'Escape')
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    await page.evaluate(([x, z]) => window.__lb.teleport(x, z), E)
    await page.waitForTimeout(1200)
    const pe = await pos(page)
    await key(page, 'Escape')
    await page.waitForTimeout(300)
    const t1 = Date.now()
    await key(page, 'ArrowDown', 3)
    await key(page, 'Enter')
    const c = await Promise.race([exited, new Promise((r) => setTimeout(() => r('超时'), 8000))])
    expect(c === 0, `收卷退出（退出码 ${c}，按下后 ${Date.now() - t1} 毫秒：卷轴收起的声音放完再退）`)
    atQuit = pe
  })

  // 第四次：收卷前存了（人在 E），开局不全屏
  await run(async (page, app) => {
    const p = await pos(page)
    await page.waitForTimeout(800)
    const fs = await isFs(app)
    expect(near(p, atQuit, 0.8), `收卷时存了：人在收卷前的地方（${fmt(p)}，收卷前 ${fmt(atQuit)}）`)
    expect(!fs, `开局不全屏（上回关掉了）`)
  })
}

// 全过就把测试用的用户目录清掉；没过就留着（里面有 logs/desktop.log）
if (!failures.length && !code) rmSync(PROFILE_DIR, { recursive: true, force: true })
else console.log(`测试用的用户目录留在 ${PROFILE_DIR}（日志在各自的 logs/desktop.log）`)
console.log(`\n${passes} 项通过，${failures.length} 项未过（${f1((Date.now() - t00) / 1000)} 秒）`)
for (const f of failures) console.log(`  ✗ ${f}`)
process.exit(failures.length || code ? 1 : 0)
