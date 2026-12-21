// 攀爬：抓墙的时机（该抓的抓、不该抓的不抓）、速度与耗气、悬停、飞跃、湿岩、力竭、
// 翻上崖顶、蹬墙跳、内外转角、细柱、悬挑、矮台、斜面。全部在试验台上进行。
import { buildLab, LAB, near, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  await buildLab(t)
  const Y = LAB.y
  const W = LAB.wall

  // ── 走到墙前顶住：短暂一推之后抓上去 ──
  await place(t, 0, W.z + 3, 0, -1)
  let r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1)
    const tr = mv.run(2, 120)
    const touch = tr.findIndex((p) => p.sp < 1 && p.z < ${W.z} + 0.5)
    const grab = tr.findIndex((p) => p.move === 'climb')
    return { delay: (grab - touch) / 120, z: tr[tr.length - 1].z, grabEvents: mv.events.filter((e) => e.name === 'climb:grab').length }
  `)
  t.expect(r.delay > 0.1 && r.delay < 0.3, `顶住墙到抓上去：${r3(r.delay)} 秒`)
  t.expect(Math.abs(r.z - (W.z + 0.36)) < 0.01, `贴壁距离 ${r3(r.z - W.z)} 米`)

  // ── 上、下、左右的速度；每米耗气 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const seg = (mx, my, sec) => { lb.move(mx, my); mv.run(0.4, 120); const a = mv.snap(); mv.run(sec, 120); const b = mv.snap(); return { d: Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), st: a.st - b.st, sec } }
    const up = seg(0, 1, 3)
    const right = seg(1, 0, 1)
    const left = seg(-1, 0, 1)
    const down = seg(0, -1, 1.5)
    lb.move(0, 0)
    return { up: up.d / up.sec, upCost: up.st / up.d, upDrain: up.st / up.sec, side: right.d / right.sec, sideL: left.d / left.sec, down: down.d / down.sec, move: s.move }
  `)
  near(t, r.up, 2.3, 0.05, '向上攀爬 (m/s)')
  near(t, r.side, 2.6, 0.05, '横向攀爬 (m/s)')
  near(t, r.sideL, 2.6, 0.05, '横向攀爬·左 (m/s)')
  near(t, r.down, 3.2, 0.05, '向下攀爬 (m/s)')
  near(t, r.upDrain, 9, 0.05, '攀爬耗气 (/s)')
  t.expect(r.upCost > 3.5 && r.upCost < 4.3, `向上每米耗气 ${r2(r.upCost)}（100 气力 ≈ ${r2(100 / r.upCost)} 米）`)

  // ── 悬停：不耗气、不抖 ──
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 0); mv.run(0.5, 120)
    const tr = mv.run(2, 120)
    const span = (k) => Math.max(...tr.map((p) => p[k])) - Math.min(...tr.map((p) => p[k]))
    return { jitter: Math.max(span('x'), span('y'), span('z')), drain: tr[0].st - tr[tr.length - 1].st, move: tr[tr.length - 1].move }
  `)
  t.expect(r.move === 'climb' && r.jitter < 0.001, `挂着不动：位置抖动 ${(r.jitter * 1000).toFixed(4)} 毫米`)
  t.expect(r.drain === 0, `挂着不动：耗气 ${r.drain}`)

  // ── 飞跃：高度、花费 ──
  r = await t.eval(`
    const mv = window.__mv
    game.player.state.stamina = 100
    const a = mv.snap()
    lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)
    const tr = mv.run(1.0, 120)
    const b = tr[tr.length - 1]
    const done = tr.findIndex((p) => Math.abs(p.cvy) < 0.05 && p.y - a.y > 2)
    return { rise: b.y - a.y, cost: a.st - b.st, time: (done + 3) / 120, leaps: mv.events.filter((e) => e.name === 'climb:leap').length, peak: Math.max(...tr.map((p) => p.cvy)) }
  `)
  near(t, r.rise, 2.6, 0.06, '飞跃高度 (m)')
  t.expect(r.cost === 18 && r.leaps === 1, `飞跃花费 ${r.cost} 气力，耗时约 ${r2(r.time)} 秒（峰值 ${r2(r.peak)} m/s）`)
  // 朝侧面飞跃
  r = await t.eval(`
    const mv = window.__mv
    const a = mv.snap()
    lb.move(1, 0); lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false); lb.move(0, 0)
    const tr = mv.run(1.0, 120)
    const b = tr[tr.length - 1]
    return { dx: b.x - a.x, dy: b.y - a.y }
  `)
  t.expect(Math.abs(r.dx - 2.6) < 0.3 && Math.abs(r.dy) < 0.15, `朝右飞跃：横移 ${r2(r.dx)} 米，高度变化 ${r2(r.dy)} 米`)

  // ── 湿岩：耗气 ×1.6 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.setWeather('rain'); s.stamina = 100
    lb.move(0, 1); mv.run(0.3, 120); const a = mv.snap(); mv.run(2, 120); const b = mv.snap()
    lb.move(0, 0); lb.setWeather('clear'); mv.run(0.1)
    return { drain: (a.st - b.st) / 2, wet: game.env.wetness }
  `)
  near(t, r.drain, 9 * 1.6, 0.06, '湿岩上的攀爬耗气 (/s)')

  // ── 松手（C）：掉下去；按住朝墙的方向，过一小会儿可以重新抓住 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    s.stamina = 100
    while (game.env.wetness > 0.001) { game.env.setWeather('clear', true); mv.run(0.05) }
    const y0 = s.position.y
    lb.hold('drop', true); mv.run(2 / 120, 120); lb.hold('drop', false)
    const m1 = s.move
    lb.move(0, 1)
    const tr = mv.run(1.2, 120)
    const re = tr.findIndex((p) => p.move === 'climb')
    lb.move(0, 0)
    return { m1, regrab: (re + 1) / 120, fell: y0 - tr[Math.max(0, re)].y }
  `)
  t.expect(r.m1 === 'air', `按 C 松手：状态 ${r.m1}`)
  t.expect(r.regrab > 0.35 && r.regrab < 0.7, `松手后按住方向，${r2(r.regrab)} 秒后重新抓住（下落了 ${r2(r.fell)} 米）`)

  // ── 蹬墙跳：按住“下”再按跳 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    mv.run(0.3, 120)
    const a = mv.snap()
    lb.move(0, -1); lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false); lb.move(0, 0)
    const tr = mv.run(0.5, 120)
    const b = tr[tr.length - 1]
    return { move: b.move, away: b.z - a.z, up: Math.max(...tr.map((p) => p.y)) - a.y, yaw: b.yaw }
  `)
  t.expect(r.move === 'air' && r.away > 1.5 && r.up > 0.5, `蹬墙跳：离墙 ${r2(r.away)} 米，升高 ${r2(r.up)} 米，转身背对墙（yaw=${r2(r.yaw)}）`)
  await t.eval(`window.__mv.run(3)`)

  // ── 力竭：气力耗尽时脱手下落，缓过来之前不能再抓 ──
  await place(t, 0, W.z + 1, 0, -1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(0.6, 120)
    s.stamina = 6
    const tr = mv.run(3, 120)
    const off = tr.findIndex((p) => p.move !== 'climb')
    const land = tr.findIndex((p, i) => i > off && p.move === 'ground')
    const regrab = tr.findIndex((p, i) => i > land && p.move === 'climb')
    lb.move(0, 0)
    return { offT: (off + 1) / 120, exAtOff: tr[off].ex, stAtRegrab: regrab >= 0 ? tr[regrab].st : -1, exhaustedEvents: mv.events.filter((e) => e.name === 'player:exhausted').length,
      seq: mv.states(tr[0].t).join(' ') }
  `)
  t.expect(r.exAtOff && r.exhaustedEvents >= 1, `气力耗尽：${r2(r.offT)} 秒后脱手（${r.seq}）`)
  t.expect(r.stAtRegrab >= 25, `缓过来（气力 ≥ 25%）之后才能再抓：再次抓住时气力 ${r2(r.stAtRegrab)}`)

  // ── 空中扑墙：在墙顶下方跳过去直接抓住，然后翻上墙顶 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 0); mv.run(0.2)
    s.stamina = 100; s.exhausted = false
    lb.teleport(0, ${W.z} + 0.8, ${W.top} - 4, 0); lb.setCam(0)
    const t0 = game.time
    lb.move(0, 1)
    const tr = mv.run(4, 120, () => { if (s.move === 'mantle') lb.move(0, 0) })
    lb.move(0, 0)
    const grab = tr.findIndex((p) => p.move === 'climb')
    const man = tr.findIndex((p) => p.move === 'mantle')
    const end = tr.findIndex((p, i) => i > man && p.move === 'ground')
    const mt = tr.slice(man, end)
    const maxStep = Math.max(...mt.slice(1).map((p, i) => Math.hypot(p.x - mt[i].x, p.y - mt[i].y, p.z - mt[i].z)))
    const rest = mv.run(0.5, 120)
    return { grabT: (grab + 1) / 120, grabDrop: ${W.top} - 4 - tr[grab].y, manT: (end - man) / 120, top: tr[end].y - ${W.top}, z: tr[end].z, maxStep, endMove: rest[rest.length - 1].move,
      seq: mv.states(t0).join(' '), mantleMax: Math.max(...mt.map((p) => p.mantle)) }
  `)
  t.expect(r.grabT < 0.3 && r.grabDrop < 0.8, `空中朝墙推：${r2(r.grabT)} 秒后抓住（期间下落 ${r2(r.grabDrop)} 米）`)
  t.expect(Math.abs(r.top) < 0.02 && r.endMove === 'ground', `爬到墙顶翻上去站住：${r.seq}`)
  t.expect(r.manT > 0.3 && r.manT < 0.8 && r.maxStep < 0.08, `翻越耗时 ${r2(r.manT)} 秒，轨迹连续（单步最大位移 ${r3(r.maxStep)} 米），mantle 进度到 ${r2(r.mantleMax)}`)

  // ── 不该抓的时候不抓 ──
  // 贴着墙平行跑过
  await place(t, -4.5, W.z + 0.45, 1, 0)
  r = await t.eval(`
    const mv = window.__mv
    const t0 = game.time
    lb.move(0.17, 0.985)   // 略微朝墙偏 10°
    const tr = mv.run(1.6, 120)
    lb.move(0, 0)
    return { grabbed: tr.some((p) => p.move === 'climb'), dx: tr[tr.length - 1].x - tr[0].x }
  `)
  t.expect(!r.grabbed && r.dx > 6, `贴着墙跑过（朝墙偏 10°）：没有被吸上去，前进了 ${r2(r.dx)} 米`)
  // 背对墙起跳
  await place(t, 0, W.z + 0.5, 0, 1)
  r = await t.eval(`
    const mv = window.__mv
    lb.hold('jump', true); const tr = mv.run(0.9, 120); lb.hold('jump', false)
    return { grabbed: tr.some((p) => p.move === 'climb') }
  `)
  t.expect(!r.grabbed, '背对着墙原地跳：不抓')
  // 侧对着墙、朝离开墙的方向跳
  await place(t, 0, W.z + 0.5, 0, 1)
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1); lb.hold('jump', true); const tr = mv.run(0.9, 120); lb.hold('jump', false); lb.move(0, 0)
    return { grabbed: tr.some((p) => p.move === 'climb') }
  `)
  t.expect(!r.grabbed, '朝离开墙的方向跳：不抓')

  // ── 外转角：绕方柱横爬一整圈 ──
  const P = LAB.pillar
  await place(t, P.x, P.z + P.half + 1.5, 0, -1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(1.0, 120)
    lb.move(0, 1); mv.run(1.2, 120)   // 爬高一点，离开地面
    s.stamina = 1e6
    const t0 = game.time
    // 左右是按镜头定的：让镜头跟着转到正对岩壁
    const each = () => { lb.setCam(Math.atan2(s.climbNormal.x, s.climbNormal.z)) }
    lb.move(1, 0)
    const tr = mv.run(7, 120, each)
    lb.move(0, 0)
    // 到柱面的距离（方柱的外偏移轮廓）
    const dist = (p) => { const dx = Math.max(Math.abs(p.x - ${P.x}) - ${P.half}, 0), dz = Math.max(Math.abs(p.z - ${P.z}) - ${P.half}, 0); return Math.hypot(dx, dz) }
    const ds = tr.map(dist)
    let ang = 0
    for (let i = 1; i < tr.length; i++) {
      const a0 = Math.atan2(tr[i - 1].z - ${P.z}, tr[i - 1].x - ${P.x}), a1 = Math.atan2(tr[i].z - ${P.z}, tr[i].x - ${P.x})
      let d = a1 - a0; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI
      ang += d
    }
    const sp = tr.slice(1).map((p, i) => Math.hypot(p.x - tr[i].x, p.z - tr[i].z) * 120)
    s.stamina = 100
    return { allClimb: tr.every((p) => p.move === 'climb'), dmin: Math.min(...ds), dmax: Math.max(...ds), turns: Math.abs(ang) / (2 * Math.PI), spMin: Math.min(...sp.slice(60)), spMax: Math.max(...sp.slice(60)),
      dy: Math.max(...tr.map((p) => p.y)) - Math.min(...tr.map((p) => p.y)) }
  `)
  t.expect(r.allClimb && r.turns > 1, `绕方柱横爬：7 秒转了 ${r2(r.turns)} 圈，始终是攀爬状态`)
  t.expect(r.dmin > 0.3 && r.dmax < 0.42, `绕柱时到柱面的距离始终在 ${r3(r.dmin)}–${r3(r.dmax)} 米（转角处是一段圆弧）`)
  t.expect(r.spMin > 1.2 && r.spMax < 4.2 && r.dy < 0.25, `过转角时速度连续：${r2(r.spMin)}–${r2(r.spMax)} m/s，高度漂移 ${r2(r.dy)} 米`)
  await t.eval(`lb.hold('drop', true); window.__mv.run(0.05); lb.hold('drop', false); window.__mv.run(1.5)`)

  // ── 内转角：沿一面墙横爬进墙角，接着爬上另一面墙 ──
  const C = LAB.corner
  await place(t, C.x + 4, C.z - 1.5, 0, 1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(1.4, 120)
    s.stamina = 1e6
    const each = () => { lb.setCam(Math.atan2(s.climbNormal.x, s.climbNormal.z)) }
    lb.move(1, 0)   // 面朝南墙（朝 +z）时，右手边是 -x，也就是墙角的方向
    const tr = mv.run(3.5, 120, each)
    lb.move(0, 0)
    const last = tr[tr.length - 1]
    const maxStep = Math.max(...tr.slice(1).map((p, i) => Math.hypot(p.x - tr[i].x, p.y - tr[i].y, p.z - tr[i].z)))
    s.stamina = 100
    return { allClimb: tr.every((p) => p.move === 'climb'), x: last.x, z: last.z, maxStep }
  `)
  t.expect(r.allClimb && r.z < C.z - 2 && Math.abs(r.x - (C.x + 0.36)) < 0.03, `内转角：从朝南的墙横爬到了朝东的墙上（x=${r2(r.x)}, z=${r2(r.z)}）`)
  t.expect(r.maxStep < 0.07, `过内转角没有跳变：单步最大位移 ${r3(r.maxStep)} 米`)
  await t.eval(`lb.hold('drop', true); window.__mv.run(0.05); lb.hold('drop', false); window.__mv.run(1.5)`)

  // ── 细柱：抓得住、爬得上、能站到柱顶 ──
  const post = LAB.post
  await place(t, post.x, post.z + 2, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    const t0 = game.time
    lb.move(0, 1)
    const tr = mv.run(5, 120, () => { if (game.player.state.move === 'mantle') lb.move(0, 0) })
    lb.move(0, 0)
    const rest = mv.run(1, 120)
    const last = rest[rest.length - 1]
    return { y: last.y - ${Y}, move: last.move, seq: mv.states(t0).join(' '), dx: last.x - ${post.x}, dz: last.z - ${post.z} }
  `)
  t.expect(Math.abs(r.y - post.h) < 0.03 && r.move === 'ground', `细柱（0.24 米见方）：爬上去并站在了柱顶（${r.seq}）`)

  // ── 悬挑：爬到板底被挡住，停住不抖，不会穿过去 ──
  const O = LAB.overhang
  await place(t, O.x, O.z - 1.5, 0, 1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(0.8, 120)
    s.stamina = 1e6
    const tr = mv.run(4, 120)
    const tail = tr.slice(-120)
    const span = (k) => Math.max(...tail.map((p) => p[k])) - Math.min(...tail.map((p) => p[k]))
    lb.move(0, 0)
    s.stamina = 100
    return { head: tail[0].y + 1.62 - ${O.under}, jitter: Math.max(span('x'), span('y'), span('z')), move: tail[0].move }
  `)
  t.expect(r.move === 'climb' && r.head < 0.05, `悬挑下方：被板底挡住（头顶离板底 ${r2(-r.head)} 米）`)
  t.expect(r.jitter < 0.002, `顶着悬挑继续推：位置抖动 ${(r.jitter * 1000).toFixed(3)} 毫米`)
  await t.eval(`lb.hold('drop', true); window.__mv.run(0.05); lb.hold('drop', false); window.__mv.run(1.5)`)

  // ── 矮台：1.0 / 1.6 米直接撑上去；2.4 米先攀再翻 ──
  for (const l of LAB.ledges) {
    await place(t, l.x, -5, 0, -1)
    r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      lb.move(0, 1)
      const tr = mv.run(2.6, 120, () => { if (game.player.state.move === 'mantle') lb.move(0, 0) })
      lb.move(0, 0)
      const up = tr.findIndex((p) => p.move === 'ground' && p.y - ${Y} > ${l.h} - 0.02)
      const touch = tr.findIndex((p) => p.z < -7.6)
      return { y: tr[tr.length - 1].y - ${Y}, seq: mv.states(t0).join(' '), time: (up - touch) / 120 }
    `)
    const direct = !r.seq.includes('climb')
    t.expect(Math.abs(r.y - l.h) < 0.03, `${l.h} 米矮台：碰到后 ${r2(r.time)} 秒站了上去（${r.seq}）`)
    if (l.h <= 1.7) t.expect(direct, `${l.h} 米矮台够得着，不经过攀爬直接撑上去`)
  }

  // ── 斜面：60°、75° 走不上去，顶住就抓；沿斜面爬的速度 ──
  for (const rp of LAB.ramps.filter((x) => x.deg >= 50)) {
    await place(t, rp.x, 13, 0, -1)
    r = await t.eval(`
      const mv = window.__mv, s = game.player.state
      const t0 = game.time
      lb.move(0, 1)
      mv.run(1.6, 120)
      const a = mv.snap(); const tr = mv.run(2, 120); const b = tr[tr.length - 1]
      lb.move(0, 0)
      const hang = mv.run(1.5, 120).slice(60)
      const span = (k) => Math.max(...hang.map((p) => p[k])) - Math.min(...hang.map((p) => p[k]))
      // 脚到斜面的垂直距离
      const ang = ${rp.deg} * Math.PI / 180
      const p = hang[0]
      const dist = (p.y - ${Y}) * Math.cos(ang) - (10 - p.z) * Math.sin(ang)
      lb.hold('drop', true); mv.run(0.05); lb.hold('drop', false)
      const after = mv.run(2.5, 120)
      return { move: b.move, v: Math.hypot(b.y - a.y, b.z - a.z) / 2, jitter: Math.max(span('y'), span('z')), cny: p.cny, dist, seq: mv.states(t0).join(' '), endMove: after[after.length - 1].move, endY: after[after.length - 1].y - ${Y} }
    `)
    t.expect(r.move === 'climb', `${rp.deg}° 斜面：顶住后抓上去攀爬（法线 y=${r2(r.cny)}，脚离坡面 ${r2(r.dist)} 米）`)
    near(t, r.v, 2.3, 0.06, `${rp.deg}° 斜面上向上攀爬 (m/s)`)
    t.expect(r.jitter < 0.001, `${rp.deg}° 斜面上挂着不动：抖动 ${(r.jitter * 1000).toFixed(4)} 毫米`)
    t.expect(r.endMove === 'ground' && Math.abs(r.endY) < 0.05, `${rp.deg}° 斜面上松手：${r.seq}`)
  }

  // ── 爬下来到地面：站住 ──
  await place(t, 0, W.z + 1, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1); mv.run(1.5, 120)
    const t0 = game.time
    lb.move(0, -1); const tr = mv.run(1.5, 120); lb.move(0, 0)
    const rest = mv.run(0.5, 120)
    return { move: rest[rest.length - 1].move, y: rest[rest.length - 1].y - ${Y}, seq: mv.states(t0).join(' ') }
  `)
  t.expect(r.move === 'ground' && Math.abs(r.y) < 0.01, `往下爬到地面后站住并走开：${r.seq}`)

  // ── 状态没有来回抖动：任何两次切换之间至少隔 0.05 秒（抓住后立刻翻越的情况除外）──
  r = await t.eval(`
    const ev = window.__mv.events.filter((e) => e.name === 'player:state')
    let bad = []
    for (let i = 2; i < ev.length; i++) {
      if (ev[i].to === ev[i - 2].to && ev[i].from === ev[i - 2].from && ev[i].t - ev[i - 2].t < 0.3) bad.push(ev[i - 2].t + ':' + ev[i - 2].from + '>' + ev[i - 2].to + '>' + ev[i].from)
    }
    return { n: ev.length, bad: bad.slice(0, 8) }
  `)
  t.expect(r.bad.length === 0, `状态切换 ${r.n} 次，没有短时间内的往复（${r.bad.join(' | ')}）`)
}
