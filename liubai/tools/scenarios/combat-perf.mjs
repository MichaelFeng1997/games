// 打斗的帧时。只量渲染（与 look-perf 同法：每帧之后读回一个像素；有计时扩展就另报 GPU 时间）。
//
//   LB_URL=… node tools/play.mjs tools/scenarios/combat-perf.mjs --size 1280x800 [--parts count,scale,mozhu,dyn,hand] [--n 40]
//
//   count  擂台上 0 / 10 / 30 只疵（每只刚挨了一下：墨花、地上的墨迹、影子都在），GPU 时间比 0 只多出多少（≤ 2 毫秒），
//          绘制调用（≤ 110）。精细档、倍率 1
//   scale  1280×800、倍率 0.6、30 只疵：帧时中位 ≤ 16.7 毫秒（60 帧）
//   mozhu  2560×1440、精细档：走进砚池和墨猪打（真的墨猪，不是空壳）
//   dyn    帧率保护（实时运行，不是 harness）：先空跑，再用 lb.dynres.load() 压上一段假的 GPU 负担，再撤掉；
//          记下倍率随时间的变化：压上以后几秒内降下来、不低于这一档的下限、撤掉以后一步一步升回去、不来回抽
//   hand   掌机档：2560×1440 的窗口里内部分辨率不超过 800 高；倍率从 0.75 起
//
// 这台机器上别的程序也可能在用 GPU：GPU 时间会抖，看 p10 与中位数，差值要多量几次才可信。

import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { openLab, spawn, LAB } from './combat-lib.mjs'

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : String(x))

/** 量 n 帧（先空跑 warm 帧）：{ p10, med, gpu, calls, tris } */
function measureJs(n, warm) {
  return `
    const gl = game.renderer.getContext()
    const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2')
    const px = new Uint8Array(4)
    const times = [], gpu = [], pending = []
    for (let i = 0; i < ${n} + ${warm}; i++) {
      let q = null
      if (tq && i >= ${warm}) { q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q) }
      const t0 = performance.now()
      lb.render()
      if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q) }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
      if (i >= ${warm}) times.push(performance.now() - t0)
    }
    for (let k = 0; k < 60 && pending.some((q) => !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)); k++) await new Promise((r) => setTimeout(r, 16))
    const disjoint = tq ? gl.getParameter(tq.GPU_DISJOINT_EXT) : true
    for (const q of pending) {
      if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6)
      gl.deleteQuery(q)
    }
    const st = (a) => { a.sort((x, y) => x - y); return a.length ? [a[Math.floor(a.length * 0.1)], a[a.length >> 1]] : [NaN, NaN] }
    const info = game.renderer.info.render
    const [p10, med] = st(times)
    const [g10, gmed] = st(gpu)
    return { p10, med, g10, gmed, calls: info.calls, tris: info.triangles, scale: game.pipeline.renderScale, internal: [game.pipeline.internal.x, game.pipeline.internal.y] }
  `
}

/** 每只疵挨一下（墨花、地上的墨迹），推进一点点让它们开出来 */
async function hitAll(t) {
  await t.eval(`
    for (const c of game.combat.list) {
      if (c.kind === 'player' || c.kind === 'dummy') continue
      const p = c.pos.clone(); p.y += 0.8
      game.events.emit('combat:hit', { attacker: 'player', target: c.id, move: 'pie', amount: 12, pos: p, heavy: false, tucked: false, outcome: 'hit' })
    }
    return 1`)
  await t.advance(0.2)
}

/** 在主角前面摆 n 只疵（三种轮着来），从 from 只开始 */
async function placeBlights(t, from, to) {
  const kinds = ['modi', 'ban', 'guijiao']
  for (let i = from; i < to; i++) {
    const row = Math.floor(i / 6)
    const col = i % 6
    await spawn(t, kinds[i % 3], -7.5 + col * 3 + (row % 2) * 1.5, LAB.spawn.z - 5 - row * 2.6)
  }
  await t.eval(`lb.ai(false); return 1`)
}

async function partCount(t, n, rows) {
  await openLab(t, 't=0.4&nosave=1')
  await t.eval(`window.__cb.place(${LAB.spawn.x}, ${LAB.spawn.z + 3}, 0, -1); game.pipeline.renderScale = 1; return 1`)
  await t.advance(0.5)
  const res = {}
  let have = 0
  for (const k of [0, 10, 30]) {
    if (k > have) await placeBlights(t, have, k)
    have = k
    if (k) await hitAll(t)
    await t.advance(0.1)
    res[k] = await t.eval(measureJs(n, k === 0 ? 90 : 10))
    const fx = await t.eval(`return lb.combatfx()`)
    rows.push(`  ${String(k).padStart(2)} 只：帧 p10 ${f(res[k].p10)} / 中位 ${f(res[k].med)} 毫秒，GPU 中位 ${f(res[k].gmed)}，${res[k].calls} 次绘制，${f(res[k].tris / 1e6)} M 三角形（影子 ${fx.shadows}，地上墨迹 ${fx.marks}，墨花 ${fx.splashes}）`)
  }
  // 再量一次 0 只（撤掉以后），两次取小：机器上的抖动不要算进差值里
  await t.eval(`for (const c of [...game.combat.list]) if (c.kind !== 'player' && c.kind !== 'dummy') lb.despawn(c.id); return 1`)
  await t.advance(1.5)
  const again = await t.eval(measureJs(n, 10))
  const base = Math.min(res[0].gmed, again.gmed)
  rows.push(`  撤掉以后再量 0 只：GPU 中位 ${f(again.gmed)}`)
  if (Number.isFinite(base)) {
    t.expect(res[10].gmed - base <= 2, `10 只疵：GPU 多 ${f(res[10].gmed - base)} 毫秒（≤ 2）`)
    t.expect(res[30].gmed - base <= 2, `30 只疵：GPU 多 ${f(res[30].gmed - base)} 毫秒（≤ 2）`)
  } else rows.push('  （没有 GPU 计时扩展：只有读回像素的总帧时）')
  t.expect(res[30].calls <= 110, `30 只疵：${res[30].calls} 次绘制（≤ 110）`)
}

async function partScale(t, n, rows) {
  await openLab(t, 't=0.4&nosave=1')
  await t.eval(`window.__cb.place(${LAB.spawn.x}, ${LAB.spawn.z + 3}, 0, -1); return 1`)
  await placeBlights(t, 0, 30)
  await hitAll(t)
  await t.eval(`game.pipeline.renderScale = 0.6; return 1`)
  const r = await t.eval(measureJs(n, 60))
  rows.push(`  ${await t.eval('return innerWidth + "×" + innerHeight')}，倍率 0.6（内部 ${r.internal.join('×')}），30 只疵：帧 p10 ${f(r.p10)} / 中位 ${f(r.med)} 毫秒，GPU ${f(r.gmed)}`)
  t.expect(r.med <= 16.7, `倍率 0.6、30 只疵：帧时中位 ${f(r.med)} 毫秒（60 帧要 ≤ 16.7）`)
}

async function partMozhu(t, n, rows) {
  await t.page.setViewportSize({ width: 2560, height: 1440 })
  // 原来按 pos=-170,309 落在地形上——砚台把那里垫高了 6 米，人站在砚台底下，
  // 另生成的一只 'mozhu' 也不是砚池里那只。现在从门口走进砚池，等登场演完，量的是真墨猪的第一幕
  await t.open('t=0.4&nosave=1&pos=-170.35,286.4')
  await t.eval(`lb.teleport(-170, 292, 28.4, Math.PI); lb.setCam(Math.PI); return 1`)
  for (let i = 0; i < 20 && (await t.eval(`return lb.mozhu()?.state`)) !== 'fight'; i++) await t.advance(0.5)
  const st = await t.eval(`const b = lb.mozhu(); return b ? b.state + ' ' + b.phase : 'none'`)
  t.expect(st.startsWith('fight'), `墨猪开打了（${st}）`)
  const m = { id: 'mozhu' }
  await t.advance(1.5)
  // 打几下（墨花、墨迹都起来），墨猪在动
  for (let i = 0; i < 4; i++) {
    await t.eval(`
      const c = game.combat.list.find((c) => c.id === ${JSON.stringify(m.id)})
      if (c) { const p = c.pos.clone(); p.y += 1.2; game.events.emit('combat:hit', { attacker: 'player', target: c.id, move: 'na', amount: 14, pos: p, heavy: ${i === 3}, tucked: false, outcome: 'hit' }) }
      return 1`)
    await t.advance(0.15)
  }
  await t.eval(`game.pipeline.renderScale = 1; return 1`)
  const r = await t.eval(measureJs(n, 60))
  await t.shot(resolve(SHOT_DIR, 'combat-perf-mozhu.png'))
  rows.push(`  2560×1440 精细档，砚池里的墨猪（第一幕）：帧 p10 ${f(r.p10)} / 中位 ${f(r.med)} 毫秒，GPU ${f(r.gmed)}，${r.calls} 次绘制，内部 ${r.internal.join('×')}`)
  t.expect(r.med <= 16.7, `2560×1440 打墨猪：帧时中位 ${f(r.med)} 毫秒（60 帧要 ≤ 16.7）`)
}

async function partDyn(t, rows, burn) {
  await t.page.setViewportSize({ width: 1280, height: 800 })
  await t.open('t=0.4&skipIntro=1&nosave=1', { harness: false, ui: false })
  await t.page.waitForTimeout(4000)
  const st0 = await t.eval(`return lb.dynres.state()`)
  const t0 = st0.t
  await t.eval(`lb.dynres.load(${burn}); return 1`)
  await t.page.waitForTimeout(9000)
  const mid = await t.eval(`return lb.dynres.state()`)
  await t.eval(`lb.dynres.load(0); return 1`)
  await t.page.waitForTimeout(22000)
  const log = await t.eval(`return lb.dynres.log(${t0})`)
  const tier = await t.eval(`return { floor: game.pipeline.tier?.floor ?? 0, scale: game.pipeline.tier?.scale ?? 1, name: game.pipeline.tier?.name ?? '?' }`)
  // 压上负担的时刻 = t0，撤掉的时刻 = offAt（帧率保护自己的时钟）
  const offAt = mid.t
  const during = log.filter((e) => e.t > t0 && e.t <= offAt)
  const after = log.filter((e) => e.t > offAt)
  const minScale = Math.min(...log.map((e) => e.scale))
  const firstLow = during.find((e) => e.scale < tier.scale)
  const end = log[log.length - 1]
  // 来回抽：倍率变化方向的翻转次数
  let flips = 0
  let dir = 0
  for (let i = 1; i < log.length; i++) {
    const d = Math.sign(log[i].scale - log[i - 1].scale)
    if (d && dir && d !== dir) flips++
    if (d) dir = d
  }
  const line = []
  let last = -1
  for (const e of log) if (e.scale !== last) { line.push(`${f(e.t - t0, 1)}s→${f(e.scale)}`); last = e.scale }
  rows.push(`  帧率保护（${tier.name}档，1280×800，压上 ${burn} 圈的假负担 9 秒再撤掉）：${line.join('  ')}`)
  rows.push(`  压着的时候负担 ${f(mid.load)} 毫秒（${mid.src}），最低倍率 ${f(minScale)}，最后 ${f(end.scale)}，方向翻转 ${flips} 次`)
  t.expect(!!firstLow && firstLow.t - t0 < 4, `压上负担以后 ${firstLow ? f(firstLow.t - t0, 1) : '∞'} 秒开始降倍率（< 4）`)
  t.expect(minScale >= tier.floor - 1e-6, `倍率不低于这一档的下限（最低 ${f(minScale)}，下限 ${tier.floor}）`)
  t.expect(end.scale >= tier.scale - 0.051, `撤掉以后升回去（最后 ${f(end.scale)}，这一档 ${tier.scale}）`)
  t.expect(flips <= 2, `不来回抽（方向翻转 ${flips} 次）`)
  t.expect(after.every((e, i) => i === 0 || e.scale >= after[i - 1].scale - 1e-6), '撤掉以后只升不降')
}

async function partHand(t, rows) {
  await t.page.setViewportSize({ width: 2560, height: 1440 })
  await t.open('t=0.4&skipIntro=1&nosave=1', { harness: false, ui: false })
  await t.page.waitForTimeout(2500)
  // 掌机档：由设置面板的同一条路设（applySettings）
  const r = await t.eval(`
    lb.quality(0)
    await new Promise((res) => setTimeout(res, 1500))
    const p = game.pipeline
    return { tier: p.tier?.name, maxHeight: p.maxHeight, scale: p.renderScale, internal: [p.internal.x, p.internal.y], dpr: devicePixelRatio, w: innerWidth, h: innerHeight }`)
  rows.push(`  掌机档：${r.w}×${r.h}（dpr ${r.dpr}）→ 内部 ${r.internal.join('×')}，倍率 ${f(r.scale)}，封顶 ${r.maxHeight}`)
  t.expect(r.tier === '掌机', `换到掌机档（${r.tier}）`)
  t.expect(r.internal[1] <= 800, `掌机档内部不超过 800 高（${r.internal[1]}）`)
}

export default async function (t, args) {
  const parts = String(args.parts || 'count,scale,mozhu,dyn,hand').split(',')
  const n = Number(args.n || 40)
  const rows = []
  if (parts.includes('count')) await partCount(t, n, rows)
  if (parts.includes('scale')) await partScale(t, n, rows)
  if (parts.includes('mozhu')) await partMozhu(t, n, rows)
  if (parts.includes('dyn')) await partDyn(t, rows, Number(args.burn || 1500))
  if (parts.includes('hand')) await partHand(t, rows)
  console.log(rows.join('\n'))
  console.log('（GPU 时间在一台同时跑着别的东西的机器上量的：差值以多次中的小者为准）')
}
