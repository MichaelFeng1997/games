// 补笔 · 栈道：一线瀑边上的那条之字形栈道。
//   (a) 没拿笔：爬过去一块也不上墨（只轻轻说一句“笔在卷首。”）
//   (b) 拿着笔、一口 100 的气，从起笔处爬上去：每段都到八成五以上、自己收笔；画完只演一次那一眼；存档刷新后还在
//   (c) 没上墨的板踩不住（直直落过去），上了墨的站得住；爬着爬着松手（C）落在最后上了墨的那块上
//   (d) 画完以后，只走不爬：潭边 → 潭上崖沿 → 回来，只有“走”“空中”两种状态，不掉下去，单程不到 60 秒；
//       跟拍的镜头不跳（之字的上一折从头顶横过视线时不会一下子拉到后脑勺），联系表存 .shots/strokes-zhandao-follow.png
//   (f) 物理步的耗时：全部上墨以后，与没有栈道（全是炭稿）时比
//   node tools/play.mjs tools/scenarios/strokes-zhandao.mjs
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { open } from './move-lib.mjs'
import { ZBOT, start } from './strokes-lib.mjs'

const KEY = 'liubai.save.v2' // 存档 v2 换了键（core/save.ts）；v1 的键只在没有 v2 时读一次
const ID = 'zhandao'
// 走、爬的机器人在两段之间（丹岩台上）怎么走
const VIA = `{ 2: [[47.2, -178.2], [50.8, -176.6]] }`
const CLIMB = `{ start: { 2: [52.0, -176.3, 1, 0.1] }, ahead: 2, up: 0.35 }`

export default async function (t) {
  await open(t)
  await t.eval(ZBOT)

  // ── (a) 没拿笔 ──
  await t.eval(`lb.strokes.giveBrush(false); lb.strokes.reset('${ID}'); return 1`)
  await start(t, 26.6, -176.8, Math.atan2(0.8, 0.6), 100)
  let r = await t.eval(`
    const P = lb.strokes.planks('${ID}')
    // 顶着头几块板旁边的崖爬两秒
    const p = P[6], zb = window.__zb
    lb.teleport(p[5] + p[3] * 0.7, p[6] + p[4] * 0.7, p[1] + 0.05, 0)
    window.__mv.run(0.3, 60)
    const S = game.player.state
    let climbed = 0
    for (let k = 0; k < 240; k++) {
      if (S.move === 'climb') { zb.climbInput(zb.climbPt(P[14], 0.4)); climbed++ }
      else { const cy = game.player.rig.yaw; lb.move(-(Math.cos(cy) * p[3] - Math.sin(cy) * p[4]), Math.sin(cy) * p[3] + Math.cos(cy) * p[4]) }
      game.step(1 / 60)
    }
    lb.move(0, 0)
    const info = lb.strokes.info('${ID}')[0]
    return { inked: info.inked, climbed, whispers: lb.strokes.played.filter((n) => n.startsWith('whisper')).length }
  `)
  t.expect(r.climbed > 60, `(a) 真的爬了（${r.climbed} 帧）`)
  t.expect(r.inked === 0, `(a) 没拿笔一块也不上墨（${r.inked}）`)
  t.expect(r.whispers === 1, `(a) 轻轻说了一句“笔在卷首。”（${r.whispers} 次）`)

  // ── (c) 炭稿踩不住，墨板站得住 ──
  r = await t.eval(`
    lb.strokes.giveBrush(true); lb.strokes.reset('${ID}')
    const P = lb.strokes.planks('${ID}'), S = game.player.state
    const stand = (i) => { const q = P[i]; lb.teleport(q[5] + q[3] * q[10], q[6] + q[4] * q[10], q[1] + 0.6, 0); window.__mv.run(1.2, 60); return S.position.y - q[1] }
    const i = 150
    const charcoal = stand(i)
    lb.strokes.ink('${ID}', i - 2, i + 2, 'load', true)
    const inked = stand(i)
    return { charcoal, inked, move: S.move }
  `)
  t.expect(r.charcoal < -1, `(c) 炭稿上落了下去（比板面低 ${(-r.charcoal).toFixed(2)} 米）`)
  t.expect(Math.abs(r.inked) < 0.05 && (r.move === 'ground' || r.move === 'still'), `(c) 墨板上站住了（差 ${r.inked.toFixed(3)}，${r.move}）`)

  // 爬着上墨、松手落在最后上了墨的那块上
  r = await t.eval(`
    lb.strokes.reset('${ID}')
    const P = lb.strokes.planks('${ID}'), S = game.player.state, zb = window.__zb
    // 第二段（丹岩西壁）的第 4 块：从它旁边的崖上往上爬一段
    const L = zb.legsOf(P)[1]
    const q0 = P[L[3]]
    lb.teleport(q0[5] + q0[3] * 0.7, q0[6] + q0[4] * 0.7, q0[1] + 0.05, 0)
    window.__mv.run(0.3, 60)
    let k = 0
    for (; k < 600 && S.move !== 'climb'; k++) { const cy = game.player.rig.yaw; lb.move(-(Math.cos(cy) * q0[3] - Math.sin(cy) * q0[4]), Math.sin(cy) * q0[3] + Math.cos(cy) * q0[4]); game.step(1 / 60) }
    const grabbed = S.move === 'climb'
    for (k = 0; k < 150 && S.move === 'climb'; k++) { zb.climbInput(zb.climbPt(P[L[12]], 0.4)); game.step(1 / 60) }
    lb.move(0, 0)
    const climbY = S.position.y
    lb.hold('drop', true); game.step(1 / 60); lb.hold('drop', false)
    window.__mv.run(1.5, 60)
    const P2 = lb.strokes.planks('${ID}')
    const solid = P2.map((q, i) => [i, q]).filter(([i, q]) => q[9])
    const top = solid.length ? solid.reduce((a, b) => (b[1][1] > a[1][1] ? b : a)) : null
    let best = 1e9, bi = -1
    for (const [i, q] of solid) { const d = Math.hypot(q[0] - S.position.x, q[2] - S.position.z) + Math.abs(q[1] - S.position.y) * 3; if (d < best) { best = d; bi = i } }
    return { grabbed, climbY, y: S.position.y, move: S.move, top: top && [top[0], top[1][1]], on: bi, onY: bi >= 0 ? P2[bi][1] : null, solid: solid.length }
  `)
  t.expect(r.grabbed, '(c) 抓上了第二段旁边的崖')
  t.expect(r.solid >= 4, `(c) 爬过的几块上了墨、落实了（${r.solid} 块）`)
  t.expect((r.move === 'ground' || r.move === 'still') && r.onY !== null && Math.abs(r.y - r.onY) < 0.05, `(c) 松手落在墨板上（${r.move}，人 ${r.y.toFixed(2)}，板 ${r.onY}）`)
  t.expect(r.top && r.on >= r.top[0] - 3, `(c) 落在最上面那几块上（第 ${r.on} 块；最高的是第 ${r.top && r.top[0]} 块）`)

  // ── (b) 从起笔处一口气爬完 ──
  await t.eval(`lb.strokes.reset('${ID}'); lb.strokes.played.length = 0; lb.strokes.events.length = 0; lb.strokes.giveBrush(true); return 1`)
  await start(t, 26.6, -176.8, Math.atan2(0.8, 0.6), 100)
  r = await t.eval(`return window.__zb.climbRoad('${ID}', ${CLIMB})`)
  t.expect(r.ok, `(b) 爬完了（${r.why || 'ok'}，${r.t} 秒；落下 ${r.drops} 次、歇 ${r.rests} 次）`)
  t.expect(r.legs.length === 6, `(b) 六段都补齐了（${r.legs.map((l) => l.t).join(' / ')} 秒）`)
  // 收笔：每段至少有一块是自己补上的（不是爬到的）
  r = await t.eval(`
    window.__mv.run(8, 30)
    const info = lb.strokes.info('${ID}')[0]
    const ev = lb.strokes.events
    return { done: info.done, legs: info.legs.map((l) => l.frac), shoubi: info.legs.map((l) => l.shoubi), scenes: lb.strokes.played.filter((n) => n === 'stroke:${ID}').length, doneEv: ev.filter((e) => e.name === 'stroke:done').length, ctl: game.player.state.control, save: game.save.data.strokes && game.save.data.strokes['${ID}'] }
  `)
  t.expect(r.done, '(b) 整条栈道画完了')
  t.expect(r.legs.every((f) => f >= 0.999), `(b) 每段都满了（${r.legs.map((f) => f.toFixed(2)).join(' ')}）`)
  t.expect(r.shoubi.every((n) => n >= 1), `(b) 每段都自己收了笔（收笔补上的块数 ${r.shoubi.join(' ')}）`)
  t.expect(r.scenes === 1 && r.doneEv === 1, `(b) 画完的那一眼只演一次（${r.scenes} 场，${r.doneEv} 个事件）`)
  t.expect(r.ctl, '(b) 演完把人交还')
  t.expect(typeof r.save === 'string' && /^f+$/.test(r.save.slice(0, -1)), `(b) 存档里记下了（${r.save && r.save.length} 个字）`)

  // ── (d) 画完以后只走不爬 ──
  await start(t, 26.6, -176.8, Math.atan2(0.8, 0.6), 100)
  const up = await t.eval(`return window.__zb.walkRoad('${ID}', 1, { via: ${VIA}, grab: 2.5 })`)
  const dn = await t.eval(`return window.__zb.walkRoad('${ID}', -1, { via: ${VIA}, extra: [{ x: 26.6, y: 0, z: -176.8 }], grab: 2.5 })`)
  const sheet = await t.eval(`return window.__mv.sheetData()`)
  if (sheet) writeFileSync(resolve('.shots', 'strokes-zhandao-follow.png'), Buffer.from(sheet.split(',')[1], 'base64'))
  for (const [name, w] of [['上', up], ['下', dn]]) {
    const states = Object.keys(w.states)
    t.expect(w.ok, `(d) 走${name}去了（${w.why || 'ok'}，${w.t} 秒）`)
    t.expect(states.every((s) => s === 'ground' || s === 'still' || s === 'air'), `(d) 走${name}只有走与空中（${JSON.stringify(w.states)}）`)
    t.expect(w.falls === 0 && w.maxDrop < 1, `(d) 走${name}没掉下去（重生 ${w.falls}，最大落差 ${w.maxDrop.toFixed(2)} 米）`)
    t.expect(w.t < 60, `(d) 走${name}不到 60 秒（${w.t}）`)
    // 走路时镜头每帧 ≈ 0.08 米；镜头自己的软拉近最快 ≈ 0.25 米/帧。跳一下是几米
    t.expect(w.cam.step < 0.5 && w.cam.acc < 0.45, `(d) 走${name}镜头不跳（每帧最多 ${w.cam.step.toFixed(2)} 米，帧间变化最多 ${w.cam.acc.toFixed(2)}，在 ${w.cam.at}）`)
  }
  t.expect(up.end[1] > 65, `(d) 到了潭上的崖沿（${up.end}）`)

  // ── (f) 物理步耗时：全墨与全炭稿 ──
  r = await t.eval(`
    const S = game.player.state
    const bench = () => {
      lb.teleport(60.5, -176.2, 37.6, 0)
      window.__mv.run(0.5, 60)
      // 在栈道上来回走，量 fixedUpdate
      // 计时器只精确到 0.1 毫秒：整段一起量，再除以步数
      const t0 = performance.now()
      for (let k = 0; k < 600; k++) {
        lb.move(Math.sin(k / 40), 1)
        game.step(1 / 120)
      }
      lb.move(0, 0)
      return (performance.now() - t0) / 600
    }
    const inked = [], bare = []
    for (let k = 0; k < 3; k++) {
      lb.strokes.ink('${ID}', 0, 999, 'load', true)
      inked.push(bench())
      lb.strokes.reset('${ID}')
      bare.push(bench())
    }
    return { inked: Math.min(...inked), bare: Math.min(...bare) }
  `)
  t.expect(r.inked < r.bare * 1.25 + 0.03, `(f) 一步（含所有系统）的耗时：全墨 ${r.inked.toFixed(3)} 毫秒，全炭稿 ${r.bare.toFixed(3)} 毫秒`)

  // ── (b) 存档：刷新以后还在（真存档，不开 harness） ──
  await t.open('t=0.4', { harness: false, ui: true })
  const page = t.page
  const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(800)
  r = await t.eval(`
    game.save.data.introDone = true
    lb.strokes.giveBrush(true)
    // ink(id, from, to)：from 到 to（不含 to）
    lb.strokes.ink('${ID}', 0, 100, 'load', true)
    lb.strokes.ink('${ID}', 140, 151, 'load', true)
    game.save.commit()
    return { info: lb.strokes.info('${ID}')[0].inked, save: game.save.data.strokes['${ID}'] }
  `)
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
  t.expect(saved && saved.strokes && saved.strokes[ID] === r.save, `(b) 写进了 localStorage（${saved && saved.strokes && saved.strokes[ID]}）`)
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(1500)
  const back = await t.eval(`
    const P = lb.strokes.planks('${ID}')
    return { inked: lb.strokes.info('${ID}')[0].inked, solid: P.filter((q) => q[9]).length, a: [P[0][8], P[99][8], P[100][8], P[140][8], P[150][8], P[151][8]], brush: lb.strokes.brush() }
  `)
  t.expect(back.inked === r.info, `(b) 刷新以后上了墨的块数一样（${back.inked} / ${r.info}）`)
  t.expect(back.solid === r.info, `(b) 刷新以后都是实的（${back.solid}）`)
  t.expect(back.a.join('') === '110110', `(b) 是原来那几块（${back.a.join('')}）`)
  t.expect(back.brush, '(b) 笔还在腰间')
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
}
