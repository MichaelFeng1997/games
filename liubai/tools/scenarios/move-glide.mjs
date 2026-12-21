// 撑伞滑翔与下落：开伞的那一顿、下沉率、前进速度、航程、转弯、俯冲与拉平、上升气流、
// 轻落地、力竭收伞；以及 200 米自由落体（终端速度、不穿地、落地硬直）。
import { buildLab, LAB, near, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  await buildLab(t)
  const Y = LAB.y

  // 页面里的小工具：当前位置的风（滑翔时地速 = 空速 + 0.7 × 风）
  await t.eval(`
    const V3 = game.player.state.position.constructor
    const w = new V3()
    window.__wind = () => { game.env.windAt(game.player.state.position, w); return { x: w.x * 0.7, y: w.y, z: w.z * 0.7 } }
  `)

  // ── 原地跳，在顶点再按一次：开伞；小跳的高度不够，不开 ──
  await place(t, -8, 30, 0, -1)
  let r = await t.eval(`
    const mv = window.__mv
    lb.hold('jump', true); mv.run(0.36, 120); lb.hold('jump', false); mv.run(2 / 120, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const tr = mv.run(1.5, 120)
    const opened = tr.some((p) => p.move === 'glide')
    const land = tr.findIndex((p) => p.move === 'ground')
    mv.run(0.5)
    // 小跳
    lb.hold('jump', true); mv.run(3 / 120, 120); lb.hold('jump', false); mv.run(0.12, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const tr2 = mv.run(1.0, 120)
    return { opened, hang: (land + 1) / 120, opened2: tr2.some((p) => p.move === 'glide'), ev: mv.events.filter((e) => e.name.startsWith('glide')).map((e) => e.name).join(' ') }
  `)
  t.expect(r.opened && r.hang > 0.5, `跳到顶点再按跳：伞开了，飘了 ${r2(r.hang)} 秒才落地`)
  t.expect(!r.opened2, '小跳后再按跳：离地太近，不开伞')
  t.expect(r.ev === 'glide:open glide:close', `开合事件成对：${r.ev}`)

  // ── 从平台南沿跑出去，下落一秒后开伞：那一“顿” ──
  await place(t, -8, 38, 0, 1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(1.2, 120)
    lb.hold('jump', true); mv.run(0.3, 120); lb.hold('jump', false)
    let pre = mv.run(1.0, 120)
    const vy0 = s.velocity.y
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const tr = mv.run(1.5, 120)
    const full = tr.findIndex((p) => p.glide >= 1)
    const arrest = tr.findIndex((p) => p.vy > -1.6 * 1.25)
    const dropDuring = tr[0].y - tr[Math.max(arrest, 0)].y
    const maxAcc = Math.max(...tr.slice(1).map((p, i) => (p.vy - tr[i].vy) * 120))
    return { vy0, openT: (full + 3) / 120, arrestT: (arrest + 3) / 120, dropDuring, maxAcc, move: s.move }
  `)
  t.expect(r.move === 'glide' && r.vy0 < -15, `开伞前下落速度 ${r2(r.vy0)} m/s`)
  near(t, r.openT, 0.25, 0.12, '伞完全张开 (s)')
  t.expect(r.arrestT > 0.3 && r.arrestT < 0.9, `从 ${r2(r.vy0)} m/s 收住到接近稳定下沉：${r2(r.arrestT)} 秒，期间又掉了 ${r2(r.dropDuring)} 米（最大减速度 ${r2(r.maxAcc)} m/s²）`)

  // ── 稳定滑翔：下沉率、空速、耗气 ──
  r = await t.eval(`
    const mv = window.__mv
    mv.run(1.5, 120)
    const a = mv.snap(); const tr = mv.run(4, 120); const b = tr[tr.length - 1]
    const air = tr.map((p) => { const w = window.__wind(); return Math.hypot(p.vx - w.x, p.vz - w.z) })
    const span = Math.max(...tr.map((p) => p.vy)) - Math.min(...tr.map((p) => p.vy))
    return { sink: (a.y - b.y) / 4, ground: Math.hypot(b.x - a.x, b.z - a.z) / 4, air: air[air.length - 1], drain: (a.st - b.st) / 4, vySpan: span }
  `)
  near(t, r.sink, 1.6, 0.06, '滑翔下沉率 (m/s)')
  near(t, r.air, 10, 0.04, '滑翔空速 (m/s)')
  near(t, r.drain, 3.5, 0.05, '滑翔耗气 (/s)')
  t.expect(r.vySpan < 0.05, `稳定滑翔时下沉速度平稳（波动 ${r3(r.vySpan)} m/s），地速 ${r2(r.ground)} m/s，滑翔比 ${r2(r.ground / r.sink)}`)

  // ── 松开方向：慢慢飘；再推：很快回到巡航 ──
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 0); const tr = mv.run(3, 120)
    const w = window.__wind()
    const slow = Math.hypot(tr[tr.length - 1].vx - w.x, tr[tr.length - 1].vz - w.z)
    lb.move(0, 1); const tr2 = mv.run(1.5, 120)
    const back = tr2.findIndex((p) => Math.hypot(p.vx - w.x, p.vz - w.z) > 9.5)
    return { slow, backT: (back + 1) / 120 }
  `)
  t.expect(r.slow < 1.2, `松开方向 3 秒后基本悬停：空速 ${r2(r.slow)} m/s`)
  t.expect(r.backT < 1.6, `重新推方向，${r2(r.backT)} 秒回到巡航`)

  // ── 转弯：一直朝右打，量转弯半径和角速度 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    // 镜头始终在身后，朝右推 = 一直右转
    const each = () => { lb.setCam(s.yaw) }
    lb.move(1, 0)
    mv.run(1.0, 120, each)
    const tr = mv.run(3, 120, each)
    lb.move(0, 1)
    const rate = Math.abs(tr.reduce((a, p) => a + p.tr, 0) / tr.length)
    const sp = tr.reduce((a, p) => a + Math.hypot(p.vx, p.vz), 0) / tr.length
    const jerk = Math.max(...tr.slice(1).map((p, i) => Math.abs(p.tr - tr[i].tr)))
    mv.run(1.0, 120, each)
    return { rate, radius: sp / rate, jerk }
  `)
  t.expect(r.rate > 1.4 && r.rate < 2.0 && r.radius > 4 && r.radius < 7, `滑翔持续转弯角速度 ${r2(r.rate)} 弧度/秒，转弯半径 ${r2(r.radius)} 米`)
  t.expect(r.jerk < 0.2, `转弯时角速度平滑（单步最大变化 ${r3(r.jerk)}）`)

  // ── 俯冲与拉平：俯冲换速度；拉平时短暂托起，但整体比稳定滑翔更费高度（不能靠它白赚航程）──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    s.stamina = 100
    const each = () => { lb.setCam(s.yaw) }
    lb.move(0, 1); mv.run(1.5, 120, each)
    const a = mv.snap()
    lb.hold('sprint', true); const dive = mv.run(2.0, 120, each); lb.hold('sprint', false)
    const w = window.__wind()
    const d = dive[dive.length - 1]
    const flare = mv.run(3.0, 120, each)
    const b = flare[flare.length - 1]
    const dist = Math.hypot(b.x - a.x, b.z - a.z)
    return { diveSpeed: Math.hypot(d.vx - w.x, d.vz - w.z), diveSink: -d.vy, flareMaxVy: Math.max(...flare.map((p) => p.vy)), ratio: dist / (a.y - b.y) }
  `)
  near(t, r.diveSpeed, 15, 0.06, '俯冲空速 (m/s)')
  near(t, r.diveSink, 5.5, 0.08, '俯冲下沉率 (m/s)')
  t.expect(r.flareMaxVy > 0, `拉平的瞬间被托住：竖直速度最高到 ${r2(r.flareMaxVy)} m/s`)
  t.expect(r.ratio < 6.3, `俯冲 2 秒 + 拉平 3 秒的整体滑翔比 ${r2(r.ratio)}（稳定滑翔约 6.3，俯冲不白赚航程）`)
  // 反复点按俯冲也不行
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    s.stamina = 100
    const each = () => { lb.setCam(s.yaw) }
    lb.move(0, 1); mv.run(2, 120, each)
    const a = mv.snap()
    for (let i = 0; i < 5; i++) { lb.hold('sprint', true); mv.run(0.5, 120, each); lb.hold('sprint', false); mv.run(1.5, 120, each) }
    const b = mv.snap()
    return { ratio: Math.hypot(b.x - a.x, b.z - a.z) / (a.y - b.y) }
  `)
  t.expect(r.ratio < 6.3, `反复点按俯冲（0.5 秒俯冲 + 1.5 秒拉平 × 5）的滑翔比 ${r2(r.ratio)}，同样不占便宜`)

  // ── 收伞（C），再开；力竭时自动收伞且不能再开 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.hold('drop', true); mv.run(2 / 120, 120); lb.hold('drop', false)
    const m1 = s.move
    mv.run(0.3, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false); mv.run(0.3, 120)
    const m2 = s.move
    s.stamina = 1.5
    const tr = mv.run(1.0, 120)
    const m3 = s.move, ex = s.exhausted
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false); mv.run(0.2, 120)
    return { m1, m2, m3, ex, m4: s.move }
  `)
  t.expect(r.m1 === 'air' && r.m2 === 'glide', `按 C 收伞（${r.m1}），再按跳重新打开（${r.m2}）`)
  t.expect(r.m3 === 'air' && r.ex && r.m4 === 'air', `气力耗尽：伞自动收起（${r.m3}），力竭中按跳也开不了（${r.m4}）`)

  // ── 航程：从平台沿出发，满气力一直朝前，量水平航程和掉的高度 ──
  await place(t, -8, 42, 0, 1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(0.6, 120)
    lb.hold('jump', true); mv.run(0.4, 120); lb.hold('jump', false); mv.run(2 / 120, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const a = mv.snap()
    let b = a, n = 0
    while (s.move === 'glide' && n < 60 * 60) { b = mv.run(1 / 60, 60)[0]; n++ }
    return { range: Math.hypot(b.x - a.x, b.z - a.z), drop: a.y - b.y, time: n / 60, st0: a.st }
  `)
  t.expect(r.range > 240 && r.range < 320, `满气力（${r2(r.st0)}）滑翔航程 ${r2(r.range)} 米，历时 ${r2(r.time)} 秒，掉高 ${r2(r.drop)} 米（设计值：约 280 米）`)
  await t.eval(`window.__mv.run(12)`)

  // ── 上升气流 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const u = game.world.layout.updrafts[0]
    if (!u) return null
    lb.move(0, 0)
    s.stamina = s.staminaMax; s.exhausted = false
    lb.teleport(u.pos.x, u.pos.z, u.pos.y + 6, 0); lb.setCam(0)
    mv.run(0.15, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const tr = mv.run(8, 120)
    const mid = tr.slice(240, 600)
    const rise = (mid[mid.length - 1].y - mid[0].y) / 3
    const top = Math.max(...tr.map((p) => p.y)) - u.pos.y
    const drift = Math.hypot(tr[tr.length - 1].x - u.pos.x, tr[tr.length - 1].z - u.pos.z)
    return { strength: u.strength, height: u.height, radius: u.radius, rise, top, drift, move: s.move }
  `)
  if (r) {
    t.expect(r.rise > r.strength * 0.6 && r.rise <= r.strength * 1.02, `上升气流（强度 ${r.strength}）里撑伞：以 ${r2(r.rise)} m/s 上升，8 秒升到气流柱底以上 ${r2(r.top)} 米`)
  }

  // ── 滑翔着陆：轻，自动收伞 ──
  const flat = await t.eval(`return window.__mv.flat()`)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const f = ${JSON.stringify(flat)}
    s.stamina = s.staminaMax; s.exhausted = false
    lb.teleport(f.x, f.z, f.y + 14, 0); lb.setCam(0)
    mv.run(0.3, 120)
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const t0 = game.time
    const tr = mv.run(12, 120)
    const land = mv.events.filter((e) => e.t >= t0 && e.name === 'player:land')
    const close = mv.events.filter((e) => e.t >= t0 && e.name === 'glide:close')
    const i = tr.findIndex((p) => p.move === 'ground')
    return { move: s.move, landSpeed: land.length ? land[0].speed : -1, landing: i >= 0 ? tr[i].land : -1, closes: close.length, glideAfter: tr[tr.length - 1].glide }
  `)
  t.expect(r.move === 'ground' && r.closes === 1 && r.glideAfter === 0, `撑着伞落地：自动收伞（glide:close × ${r.closes}）`)
  t.expect(r.landSpeed >= 0 && r.landSpeed < 3 && r.landing < 0.15, `落地很轻：触地速度 ${r2(r.landSpeed)} m/s，landing=${r2(r.landing)}`)

  // ── 200 米自由落体：终端速度、不穿地、硬直 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const f = ${JSON.stringify(flat)}
    lb.teleport(f.x, f.z, f.y + 200, 0); lb.setCam(0)
    const t0 = game.time
    // 故意用 60Hz 的帧，子步由游戏自己切
    const tr = []
    while (tr.length < 600 && s.move !== 'ground') tr.push(mv.run(1 / 60, 60)[0])
    const vmax = Math.max(...tr.map((p) => -p.vy))
    const i = tr.findIndex((p) => p.move === 'ground')
    const land = mv.events.find((e) => e.t >= t0 && e.name === 'player:land')
    const groundY = game.world.heightAt(tr[i].x, tr[i].z)
    // 落地后立刻推方向：硬直期间走不快
    lb.move(0, 1)
    const after = mv.run(1.5, 120)
    lb.move(0, 0)
    const slowT = after.findIndex((p) => p.sp > 4.5)
    return { vmax, fallT: (i + 1) / 60, err: tr[i].y - groundY, minErr: Math.min(...tr.slice(i).map((p) => p.y - game.world.heightAt(p.x, p.z))), landSpeed: land && land.speed, landing: tr[i].land, slowT: (slowT + 1) / 120, respawns: mv.events.filter((e) => e.name === 'player:respawn').length }
  `)
  near(t, r.vmax, 38, 0.02, '终端速度 (m/s)')
  t.expect(Math.abs(r.err) < 0.1 && r.minErr > -0.1 && r.respawns === 0, `200 米落下：${r2(r.fallT)} 秒后落在地面上（高度误差 ${r3(r.err)} 米），没有穿地`)
  t.expect(r.landSpeed > 36 && r.landing > 0.9, `落地事件速度 ${r2(r.landSpeed)}，landing=${r2(r.landing)}`)
  t.expect(r.slowT > 0.4 && r.slowT < 1.3, `重落地后缓了 ${r2(r.slowT)} 秒才恢复行走速度（没有伤害，只有一个踉跄）`)
}
