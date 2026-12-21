#!/usr/bin/env node
// 桌面版和网页版是不是同一个游戏：同样的输入，Electron 和 Chrome 走出来的状态一模一样吗。
//
//   npm run build && npm run desktop:build && node tools/electron-parity.mjs [--port 5259] [--app desktop/release/mac/Liubai.app]
//
// 三个窗口依次跑同一段脚本（harness=1，逐步推进）：Electron（开发版，或 --app 给的测试包）、Chrome 两次（第二次是“自己和自己比”的底线）。
// Chrome 是本机的 Chrome（Playwright channel 'chrome'），有界面、ANGLE Metal，和 Electron 用同一种 GPU 路线；
// 网页版由 vite preview 在 127.0.0.1:<port> 上服务同一份 dist/（本脚本自己起、自己停）。
//
// 脚本：出生点走、转、跑、跳（60 Hz）→ 斜走、跳、滑翔（144 Hz）→ 平地上生两只墨滴，打、挡、重击（60 Hz）→ 退开再让它们追（30 Hz）。
// 每段之后取一次快照：主角的全部状态、镜头、所有疵（lb.enemies）、战斗（lb.combat）、战斗的事件流水（lb.combatEvents），
// 求 SHA-256。另外比：音频 Worker 合成好的全部缓冲（逐个抽样求哈希）、两种字体的载入状态和字宽。
//
// 全部一样就退出码 0；Electron 和 Chrome 有一处不同（或者 Chrome 自己两次就不同：脚本本身不确定）就是 1。
// 结果写到 .shots/electron-parity.json（不同时可以拿里面的 json 逐段比）。

import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from './lib.mjs'
import { PROFILE_DIR, ROOT, SHOT_DIR, checkBuilt, freshProfile, launchDesktop } from './electron-lib.mjs'

const args = parseArgs()
const PORT = Number(args.port || 5259)
const WEB = `http://127.0.0.1:${PORT}`
const APP = args.app ? resolve(String(args.app)) : null
const QUERY = 'harness=1&noui=1&t=0.4&pig=all'

/** 页面里跑的那一段：推进、取快照、求哈希 */
const PROBE = String.raw`
(async () => {
  const lb = window.__lb, g = lb.game
  const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
  const snap = () => {
    const s = lb.state()
    delete s.fps; delete s.drawCalls; delete s.triangles   // 渲染的账，不是游戏状态
    const c = g.camera
    const ev = lb.combatEvents ? lb.combatEvents(0) : []
    return {
      s, cam: [c.position.x, c.position.y, c.position.z, c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w],
      en: lb.enemies ? lb.enemies() : [], cb: lb.combat ? JSON.stringify(lb.combat()) : null,
      ev: ev.map((e) => [e.seq, e.name, e.frame, e.pacedNow, JSON.stringify(e.payload)]),
    }
  }
  const segs = []
  const mark = async (name) => {
    const j = JSON.stringify(snap())
    const o = JSON.parse(j)
    segs.push({ name, hash: await hex(j), enemies: o.en.length, events: o.ev.length, pos: o.s.pos, json: j })
  }
  const adv = (s, hz = 60) => lb.advance(s, hz)
  await g.audio.unlock()
  await mark('开局')
  lb.move(0, 1); adv(3); lb.look(0.4, 0); adv(0.5); lb.hold('sprint'); adv(2); lb.hold('jump'); adv(0.2); lb.hold('jump', false); adv(1.5); lb.hold('sprint', false); lb.move(0, 0); adv(1)
  await mark('走跑跳 60Hz')
  lb.move(0.7, 0.7); adv(2, 144); lb.hold('jump'); adv(0.15, 144); lb.hold('jump', false); adv(0.3, 144); lb.hold('jump'); adv(1.2, 144); lb.hold('jump', false); lb.move(0, 0); adv(2, 144)
  await mark('滑翔 144Hz')
  lb.teleport(-186, 345, undefined, 0); adv(0.5)
  lb.spawn('modi', -186, 339); lb.spawn('modi', -183, 340)
  adv(1.5)
  for (let i = 0; i < 6; i++) { lb.hold('attack'); adv(0.1); lb.hold('attack', false); adv(0.45) }
  lb.hold('guard'); adv(1.0); lb.hold('guard', false)
  lb.hold('heavy'); adv(0.6); lb.hold('heavy', false); adv(1)
  await mark('交手 60Hz')
  lb.move(-0.5, -1); adv(2, 30); lb.move(0, 0); adv(3, 30)
  await mark('退开 30Hz')
  // 音频：Worker 合成好的每个缓冲抽样求哈希（等还在路上的落定，最多 5 秒）
  const bank = g.audio.engine?.bank
  const bufs = {}
  if (bank) {
    for (let i = 0; i < 100 && bank.stats().pending > 0; i++) await new Promise((r) => setTimeout(r, 50))
    for (const [key, h] of bank.map) {
      if (h.state !== 2 || !h.buffer) continue
      let acc = 0
      const lens = []
      for (let ch = 0; ch < h.buffer.numberOfChannels; ch++) {
        const d = h.buffer.getChannelData(ch)
        for (let i = 0; i < d.length; i += 97) acc += d[i] * ((i % 13) + 1)
        lens.push(d.length)
      }
      bufs[key] = await hex(lens.join(',') + ':' + acc.toPrecision(17))
    }
  }
  await document.fonts.ready
  const cv = document.createElement('canvas').getContext('2d')
  const width = (font, s) => ((cv.font = font), cv.measureText(s).width)
  const fonts = {
    faces: [...document.fonts].map((f) => f.family + ':' + f.status).sort(),
    text: width('16px "Liubai Text"', '一卷没画完的山水'),
    title: width('32px "Liubai Title"', '留白'),
  }
  return { ua: navigator.userAgent.match(/(Chrome|Electron)\/[\d.]+/g).join(' '), rate: g.audio.engine?.mx.ctx.sampleRate, bank: bank?.stats(), segs, bufs, fonts }
})()`

async function probe(page) {
  await page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
  return page.evaluate(PROBE)
}

checkBuilt()
const results = {}
let preview = null
let code = 0
try {
  {
    const { app, page } = await launchDesktop({ query: QUERY, profile: freshProfile('parity'), app: APP })
    try {
      results.electron = await probe(page)
    } finally {
      await app.close()
    }
  }
  preview = spawn(resolve(ROOT, 'node_modules/.bin/vite'), ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' })
  let up = false
  for (let i = 0; i < 100 && !up; i++) {
    try {
      up = (await fetch(`${WEB}/`)).ok
    } catch {
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  if (!up) throw new Error(`vite preview 在 ${PORT} 上没起来`)
  for (const name of ['chrome', 'chrome2']) {
    const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
      await page.goto(`${WEB}/?${QUERY}`)
      results[name] = await probe(page)
    } finally {
      await browser.close()
    }
  }
} catch (err) {
  console.log(`ERROR: ${err?.stack || err}`)
  code = 1
} finally {
  if (preview && preview.exitCode === null) preview.kill('SIGTERM')
  rmSync(PROFILE_DIR, { recursive: true, force: true })
}

const names = Object.keys(results)
if (names.length === 3) {
  for (const n of names) console.log(`${n.padEnd(8)} ${results[n].ua}；音频 ${results[n].rate} Hz，bank ${results[n].bank?.mode}，合成好 ${results[n].bank?.built}，失败 ${results[n].bank?.failed}`)
  const E = results.electron
  console.log(`\n${'段'.padEnd(12)} ${names.map((n) => n.padEnd(16)).join(' ')}`)
  for (let i = 0; i < E.segs.length; i++) {
    const row = names.map((n) => results[n].segs[i].hash)
    const same = row.every((h) => h === row[0])
    if (!same) code = 1
    const s = E.segs[i]
    console.log(`${s.name.padEnd(12)} ${row.map((h) => h.padEnd(16)).join(' ')} ${same ? '一样' : '不一样'}（疵 ${s.enemies}，事件 ${s.events}，主角 ${s.pos.map((v) => v.toFixed(2)).join(', ')}）`)
  }
  for (const n of names.slice(1)) {
    const R = results[n]
    const keys = Object.keys(E.bufs).filter((k) => k in R.bufs)
    const diff = keys.filter((k) => E.bufs[k] !== R.bufs[k])
    const fontsSame = JSON.stringify(E.fonts) === JSON.stringify(R.fonts)
    if (diff.length || !keys.length || keys.length !== Object.keys(E.bufs).length || !fontsSame) code = 1
    console.log(`electron 对 ${n}：音频缓冲 ${Object.keys(E.bufs).length} / ${Object.keys(R.bufs).length} 个，共有 ${keys.length}，不同 ${diff.length}；字体 ${fontsSame ? '一样' : '不一样'}（${E.fonts.faces.join(' ')}；字宽 ${E.fonts.text} / ${E.fonts.title}）`)
  }
} else code = 1
mkdirSync(SHOT_DIR, { recursive: true })
writeFileSync(resolve(SHOT_DIR, 'electron-parity.json'), JSON.stringify(results, null, 1))
console.log(code ? '\n有不同（或没跑完）' : '\n全部一样')
process.exit(code)
