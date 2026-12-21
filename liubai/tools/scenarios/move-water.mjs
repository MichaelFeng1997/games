// 水：从岸上走进水里（趟水 → 浮起来游），游速与耗气，冲刺游，力竭下沉后被送回岸上，
// 游回岸边自己走上去，从高处跳进深水（不算“摔”），在水里朝岸壁推着爬上去。
// 地点现找：mv.shore() 给一条从岸上走进深水的路线，mv.water() 给一片开阔的深水。
import { near, open, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  const spots = await t.eval(`const mv = window.__mv; return { shore: mv.shore(), deep: mv.water(3, 25) }`)
  if (!spots.shore || !spots.deep) {
    t.expect(false, '找不到岸或深水，水的测试全部跳过')
    return
  }
  const sh = spots.shore
  const dp = spots.deep

  // ── 从岸上一直往水里走：趟水变慢 → 浮起来游；事件成对 ──
  await t.eval(`
    const yaw = Math.atan2(${-sh.dx}, ${-sh.dz})
    lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
    lb.teleport(${sh.x - sh.dx * 3}, ${sh.z - sh.dz * 3}, undefined, yaw); lb.setCam(yaw)
    const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
    window.__mv.run(0.5)
  `)
  let r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const t0 = game.time
    lb.move(0, 1)
    const tr = mv.run(9, 120)
    lb.move(0, 0)
    const enter = tr.findIndex((p) => p.wd > 0.05)
    const swimI = tr.findIndex((p) => p.move === 'swim')
    // 趟水时（脚下有水、还没浮起来）速度
    const wade = tr.filter((p) => p.move === 'ground' && p.wd > 0.5)
    const wadeMin = wade.length ? Math.min(...wade.map((p) => p.sp)) : -1
    const sw = tr.slice(swimI + 240)
    const swimSp = sw.length ? sw.reduce((a, p) => a + p.sp, 0) / sw.length : -1
    const depth = sw.length ? sw.reduce((a, p) => a + p.wd, 0) / sw.length : -1
    // 进水前后速度是否连续
    let dvMax = 0
    for (let i = 1; i < tr.length; i++) dvMax = Math.max(dvMax, Math.hypot(tr[i].vx - tr[i - 1].vx, tr[i].vz - tr[i - 1].vz))
    let dyMax = 0
    for (let i = 1; i < tr.length; i++) dyMax = Math.max(dyMax, Math.abs(tr[i].y - tr[i - 1].y))
    const st0 = sw.length ? sw[0].st : 0, st1 = sw.length ? sw[sw.length - 1].st : 0
    return { enter: enter / 120, swimT: swimI / 120, wadeMin, swimSp, depth, dvMax, dyMax, drain: (st0 - st1) / (sw.length / 120),
      seq: mv.states(t0).join(' '), ev: mv.events.filter((e) => e.t >= t0 && e.name.startsWith('water')).map((e) => e.name).join(' ') }
  `)
  t.expect(r.swimT > r.enter && r.swimT > 0, `走进水里：${r2(r.enter)} 秒湿脚，${r2(r.swimT)} 秒浮起来游（${r.seq}）`)
  t.expect(r.wadeMin > 2 && r.wadeMin < 4.6, `趟水变慢：最慢 ${r2(r.wadeMin)} m/s`)
  near(t, r.swimSp, 3, 0.05, '游速 (m/s)')
  t.expect(r.depth > 1.0 && r.depth < 1.35, `浮着游：脚在水面下 ${r2(r.depth)} 米（只露头肩）`)
  near(t, r.drain, 6, 0.08, '游泳耗气 (/s)')
  t.expect(r.dvMax < 0.45 && r.dyMax < 0.03, `走进水里速度连续（水平单步 ${r3(r.dvMax)} m/s，竖直单步 ${r3(r.dyMax)} 米）`)
  t.expect(r.ev === 'water:enter', `入水事件：${r.ev}`)

  // ── 冲刺游 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    s.stamina = s.staminaMax
    lb.hold('sprint', true); lb.move(0, 1)
    const tr = mv.run(3, 120).slice(150)
    lb.hold('sprint', false); lb.move(0, 0)
    return { sp: tr.reduce((a, p) => a + p.sp, 0) / tr.length, drain: (tr[0].st - tr[tr.length - 1].st) / (tr.length / 120) }
  `)
  near(t, r.sp, 4.5, 0.06, '冲刺游速 (m/s)')
  near(t, r.drain, 12, 0.08, '冲刺游耗气 (/s)')

  // ── 浮在水里不动：不耗气，也不回气，身子轻轻起伏 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    s.stamina = 50
    const tr = mv.run(3, 120).slice(120)
    const ys = tr.map((p) => p.y)
    return { st: tr[tr.length - 1].st, bob: Math.max(...ys) - Math.min(...ys), move: tr[tr.length - 1].move, sp: tr[tr.length - 1].sp }
  `)
  t.expect(Math.abs(r.st - 50) < 0.01 && r.move === 'swim', `浮着不动：气力不变（${r2(r.st)}），状态 ${r.move}`)
  t.expect(r.bob > 0.02 && r.bob < 0.12, `浮着时轻轻起伏 ${r3(r.bob)} 米`)

  // ── 游到力竭：下沉 → 送回岸上（最近一次站稳的干地），力气回满，有一下缓冲 ──
  await t.eval(`
    lb.teleport(${dp.x}, ${dp.z}, ${dp.level} - 1.1, 0)
    const s = game.player.state; s.stamina = 30; s.exhausted = false
    window.__mv.run(0.3)
  `)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const t0 = game.time
    lb.move(0, 1)
    const tr = mv.run(12, 120)
    lb.move(0, 0)
    const exI = tr.findIndex((p) => p.ex)
    const rsp = mv.events.find((e) => e.t >= t0 && e.name === 'player:respawn')
    const after = mv.run(1.5, 120)
    const end = after[after.length - 1]
    return { exT: exI / 120, rspT: rsp ? rsp.t - t0 : -1, end, dry: W => 0, wl: game.world.waterLevelAt(end.x, end.z), h: game.world.heightAt(end.x, end.z),
      ev: mv.events.filter((e) => e.t >= t0).map((e) => e.name).join(' ') }
  `)
  t.expect(r.exT > 0 && r.rspT > r.exT && r.rspT - r.exT < 1.6, `游到力竭（${r2(r.exT)} 秒）后下沉，${r2(r.rspT - r.exT)} 秒后被送回岸上`)
  t.expect(r.end.move === 'ground' && r.end.wd === 0 && r.end.st > 99, `回到岸上站着（${r.end.move}，水深 ${r2(r.end.wd)}，气力 ${r2(r.end.st)}）`)
  t.expect(/player:respawn/.test(r.ev), `发了 player:respawn（${r.ev}）`)

  // ── 从深水游回岸边，自己走上岸 ──
  await t.eval(`
    const yaw = Math.atan2(${sh.dx}, ${sh.dz})
    lb.teleport(${sh.x + sh.dx * 18}, ${sh.z + sh.dz * 18}, ${sh.level} - 1.1, yaw); lb.setCam(yaw)
    const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
    window.__mv.run(0.3)
  `)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const t0 = game.time
    lb.move(0, 1)
    const tr = mv.run(10, 120)
    lb.move(0, 0)
    const outI = tr.findIndex((p) => p.move === 'ground')
    let dyMax = 0
    for (let i = 1; i < tr.length; i++) dyMax = Math.max(dyMax, Math.abs(tr[i].y - tr[i - 1].y))
    const end = tr[tr.length - 1]
    return { outT: outI / 120, end, dyMax, seq: mv.states(t0).join(' '), ev: mv.events.filter((e) => e.t >= t0 && e.name.startsWith('water')).map((e) => e.name).join(' ') }
  `)
  t.expect(r.outT > 0 && r.end.move === 'ground' && r.end.wd === 0, `游回岸边：${r2(r.outT)} 秒脚够着底站起来，走上了岸（${r.seq}）`)
  t.expect(r.dyMax < 0.03, `上岸过程竖直方向连续（单步 ${r3(r.dyMax)} 米）`)
  t.expect(r.ev === 'water:exit', `出水事件：${r.ev}`)

  // ── 从 12 米高处掉进深水：不算重摔，水把人接住，浮上来 ──
  await t.eval(`
    lb.teleport(${dp.x}, ${dp.z}, ${dp.level} + 12, 0)
    window.__mv.run(0.05)
  `)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const t0 = game.time
    const tr = mv.run(4, 120)
    const minY = Math.min(...tr.map((p) => p.y))
    const end = tr[tr.length - 1]
    const enter = mv.events.find((e) => e.t >= t0 && e.name === 'water:enter')
    return { minDepth: ${dp.level} - minY, end, enterSpeed: enter ? enter.speed : -1, land: mv.events.filter((e) => e.t >= t0 && e.name === 'player:land').length, seq: mv.states(t0).join(' ') }
  `)
  t.expect(r.end.move === 'swim' && r.land === 0, `从 12 米落进深水：没有“落地”，浮着游（${r.seq}）`)
  t.expect(r.minDepth > 1.3 && r.minDepth < 4.5, `入水先沉下去 ${r2(r.minDepth)} 米再浮上来（入水速度 ${r2(r.enterSpeed)}）`)
  t.expect(Math.abs(r.end.wd - 1.12) < 0.1, `浮稳后脚深 ${r2(r.end.wd)} 米`)

  r = await rockFromWater(t, dp)
  t.expect(r.move === 'ground' && Math.abs(r.top - 3) < 0.05 && /swim>(climb|mantle)/.test(r.seq), `游向露出水面 3 米的礁石：${r2(r.grabT)} 秒抓住，爬上去站在顶上（${r.seq}）`)
}

// 水里朝岩壁推：抓住爬上去。湖里立一块 6×6 的“礁石”（露出水面 3 米），从 6 米外游过去。
export async function rockFromWater(t, dp) {
  await t.call('addTestBoxes', [{ pos: [dp.x, dp.level - 3, dp.z - 8], size: [6, 12, 6] }], true)
  return t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.teleport(${dp.x}, ${dp.z} - 8 + 3 + 6, ${dp.level} - 1.1, 0); lb.setCam(0); s.stamina = s.staminaMax; s.exhausted = false
    mv.run(0.5, 120)
    const t0 = game.time
    lb.move(0, 1)
    const tr = []
    for (let i = 0; i < 720 && !(s.move === 'ground' && s.stateTime > 0.1); i++) tr.push(mv.run(1 / 120, 120)[0])
    lb.move(0, 0)
    tr.push(...mv.run(0.5, 120))
    const end = tr[tr.length - 1]
    return { seq: mv.states(t0).join(' '), top: end.y - ${dp.level}, move: end.move, grabT: tr.findIndex((p) => p.move === 'climb' || p.move === 'mantle') / 120 }
  `)
}
