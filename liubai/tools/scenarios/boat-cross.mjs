// 孤舟：从野渡口上船，撑到湖心岛，再撑到苔岸上岸；读档；从苔岸张伞为帆一路往南；下水；被传送走；空船自横。
//
//   node tools/play.mjs tools/scenarios/boat-cross.mjs [--shots 1]
//
// 路线（绕开湖心岛西北那片小洲）：野渡口 (-118, 132) → (-55, 105) → 湖心岛西北 (-45, 65) → 苔岸外 (-106, -46) → 靠岸。
// 帆：苔岸 → (-62, 22) → (-52, 72) → 湖心岛以南 z > 100。

const PAGE = `
const W = game.world
const b = game.boat
const bc = (window.__bc = { events: [] })
for (const n of ['boat:board', 'boat:leave', 'player:respawn', 'player:state']) game.events.on(n, (e) => bc.events.push({ t: +game.time.toFixed(2), n, to: e && e.to }))
// 题字、耳语都记下来
bc.words = []
for (const k of ['whisper', 'inscribe']) {
  const f = game.ui[k].bind(game.ui)
  game.ui[k] = (text, ...rest) => { bc.words.push(k + ':' + text); return f(text, ...rest) }
}
bc.depth = (x, z) => W.waterLevelAt(x, z) - W.heightAt(x, z)
bc.wrap = (a) => { a = a % (Math.PI * 2); if (a > Math.PI) a -= Math.PI * 2; if (a < -Math.PI) a += Math.PI * 2; return a }
bc.press = (btn) => { lb.hold(btn, true); game.step(1 / 60); lb.hold(btn, false); game.step(1 / 60) }
bc.snap = () => ({ x: +b.pos.x.toFixed(2), z: +b.pos.z.toFixed(2), yaw: +b.yaw.toFixed(3), sp: +b.speed.toFixed(2), mode: b.mode, move: game.player.state.move })
// 撑船去 (tx, tz)：对准了就撑，偏得多就原地拨转；快到了停篙滑过去
bc.drive = (pts, opts = {}) => {
  const maxT = opts.maxT ?? 120, arrive = opts.arrive ?? 4
  const out = { ok: false, t: 0, maxStall: 0, minDepth: 9, minAt: null, bumps: 0, path: [] }
  let stall = 0, k = 0
  for (let i = 0; i < maxT * 60; i++) {
    const [tx, tz] = pts[k]
    const dx = tx - b.pos.x, dz = tz - b.pos.z, d = Math.hypot(dx, dz)
    if (d < (k === pts.length - 1 ? arrive : 6)) {
      if (k === pts.length - 1) { out.ok = true; break }
      k++
      continue
    }
    const want = Math.atan2(-dx, -dz)
    const e = bc.wrap(want - b.yaw)
    const steer = Math.max(-1, Math.min(1, -e * 2.2))
    const last = k === pts.length - 1
    const fwd = Math.abs(e) < 0.6 && !(last && d < 7 && b.speed > 1.0) ? 1 : 0
    lb.move(steer, fwd)
    if (opts.hard) lb.hold('sprint', true)
    game.step(1 / 60)
    out.t += 1 / 60
    for (const p of [b.bow, b.stern]) {
      const dd = bc.depth(p.x, p.z)
      if (dd < out.minDepth) { out.minDepth = +dd.toFixed(3); out.minAt = [+p.x.toFixed(1), +p.z.toFixed(1)] }
    }
    if (fwd && b.speed < 0.15 && out.t > 1.5) stall += 1 / 60
    else stall = 0
    out.maxStall = Math.max(out.maxStall, stall)
    if (i % 120 === 0) out.path.push([+b.pos.x.toFixed(1), +b.pos.z.toFixed(1), +b.speed.toFixed(2)])
  }
  lb.move(0, 0)
  lb.hold('sprint', false)
  out.end = bc.snap()
  out.maxStall = +out.maxStall.toFixed(2)
  out.t = +out.t.toFixed(1)
  return out
}
// 撑着伞走：A / D 压伞转向
bc.sail = (pts, opts = {}) => {
  const maxT = opts.maxT ?? 240
  const out = { ok: false, t: 0, minDepth: 9, path: [], maxSp: 0 }
  let k = 0
  for (let i = 0; i < maxT * 60; i++) {
    const [tx, tz] = pts[k]
    const dx = tx - b.pos.x, dz = tz - b.pos.z, d = Math.hypot(dx, dz)
    if (opts.until && opts.until()) { out.ok = true; break }
    if (d < 8) { if (k < pts.length - 1) { k++; continue } }
    const e = bc.wrap(Math.atan2(-dx, -dz) - b.yaw)
    lb.move(Math.max(-1, Math.min(1, -e * 2.5)), 0)
    game.step(1 / 60)
    out.t += 1 / 60
    out.maxSp = Math.max(out.maxSp, b.speed)
    for (const p of [b.bow, b.stern]) out.minDepth = Math.min(out.minDepth, +bc.depth(p.x, p.z).toFixed(3))
    if (i % 300 === 0) out.path.push([+b.pos.x.toFixed(1), +b.pos.z.toFixed(1), +b.speed.toFixed(2)])
  }
  lb.move(0, 0)
  out.end = bc.snap()
  out.t = +out.t.toFixed(1)
  out.maxSp = +out.maxSp.toFixed(2)
  return out
}
// 靠岸：朝岸慢慢撑，直到出现「离舟」
bc.dock = (tx, tz, maxT = 40) => {
  for (let i = 0; i < maxT * 60; i++) {
    const it = game.interact.picked
    if (it && it.id === 'boat:leave') return { ok: true, t: +(i / 60).toFixed(1), at: bc.snap() }
    const dx = tx - b.pos.x, dz = tz - b.pos.z
    const e = bc.wrap(Math.atan2(-dx, -dz) - b.yaw)
    lb.move(Math.max(-1, Math.min(1, -e * 2.2)), Math.abs(e) < 0.6 && b.speed < 1.2 ? 1 : 0)
    game.step(1 / 60)
  }
  lb.move(0, 0)
  return { ok: false, at: bc.snap() }
}
true
`

const r1 = (x) => Math.round(x * 10) / 10

export default async function (t, args = {}) {
  await t.open('t=0.4&pig=all')
  await t.eval(PAGE)
  // 每段脚本都在自己的函数里跑：先把小工具拿出来
  const ev = (body) => t.eval(`const bc = window.__bc; const b = game.boat; const W = game.world; ${body}`)

  // ── 0. 野渡口：空船泊着，水深够 ──
  const s0 = await ev(`return { b: bc.snap(), d: bc.depth(b.pos.x, b.pos.z), calls: lb.state().drawCalls }`)
  console.log(`  船在 (${s0.b.x}, ${s0.b.z})，朝向 ${s0.b.yaw}，船心水深 ${r1(s0.d * 100) / 100}`)
  t.expect(s0.b.mode === 'empty', '开局船上没人')

  // ── 1. 蹚水到船边，按 E 登舟；第一次：镜头升起、手里的控制停 3 秒 ──
  const boardR = await ev(`
    lb.teleport(b.pos.x + Math.cos(b.yaw) * 1.6, b.pos.z - Math.sin(b.yaw) * 1.6)
    for (let i = 0; i < 40; i++) game.step(1 / 60)
    const picked = game.interact.picked && game.interact.picked.id
    const wd = game.player.state.waterDepth
    bc.press('interact')
    let held = 0, scene = '', sawOverride = false
    for (let i = 0; i < 60 * 6; i++) {
      game.step(1 / 60)
      if (!game.player.state.control) held += 1 / 60
      if (lb.flow.scene) scene = lb.flow.scene
      if (game.player.rig.overriding) sawOverride = true
    }
    return { picked, wd: +wd.toFixed(2), mode: b.mode, carrying: game.player.carrying, held: +held.toFixed(2), scene, sawOverride, hints: game.save.data.hints || [], words: bc.words.slice() }
  `)
  console.log(`  字：${JSON.stringify(boardR.words)}`)
  t.expect(boardR.words.includes('whisper:野渡无人舟自横'), '蹚水走近空船：耳语「野渡无人舟自横」')
  t.expect(boardR.words.includes('inscribe:舟上有人了。'), '第一次上船：题「舟上有人了。」')
  console.log(`  登舟：提示 ${boardR.picked}（水深 ${boardR.wd}），过场 ${boardR.scene}，控制停了 ${boardR.held} 秒，${boardR.mode}`)
  t.expect(boardR.picked === 'boat:board', '蹚水走到船边：提示「登舟」')
  t.expect(boardR.mode === 'pole' && boardR.carrying, '按 E 上了船，站在船尾撑篙')
  t.expect(boardR.scene === 'boat' && boardR.sawOverride, '第一次上船：镜头升起来（过场 boat）')
  t.expect(boardR.held >= 2.9 && boardR.held < 4, `第一次上船：控制停约 3 秒（${boardR.held}）`)
  if (args.shots) await t.shot('boat-board')

  // ── 2. 撑到湖心岛西北，再到苔岸外 ──
  const leg1 = await ev(`return bc.drive([[-55, 105], [-45, 65]], { maxT: 90 })`)
  console.log(`  → 湖心岛：${leg1.ok ? '到了' : '没到'} ${leg1.t} 秒，最长停顿 ${leg1.maxStall} 秒，最浅 ${leg1.minDepth}（${leg1.minAt}），终点 ${JSON.stringify(leg1.end)}`)
  console.log('     ' + JSON.stringify(leg1.path))
  t.expect(leg1.ok, '撑到湖心岛西北 (-45, 65)')
  t.expect(leg1.maxStall <= 2, `一路没有停住超过 2 秒（${leg1.maxStall}）`)
  t.expect(leg1.minDepth >= 0.34, `船头船尾下面的水一直够深（最浅 ${leg1.minDepth}）`)
  const leg2 = await ev(`return bc.drive([[-75, 10], [-106, -46]], { maxT: 120 })`)
  console.log(`  → 苔岸外：${leg2.ok ? '到了' : '没到'} ${leg2.t} 秒，最长停顿 ${leg2.maxStall} 秒，最浅 ${leg2.minDepth}（${leg2.minAt}），终点 ${JSON.stringify(leg2.end)}`)
  console.log('     ' + JSON.stringify(leg2.path))
  t.expect(leg2.ok, '撑到苔岸外 (-106, -46)')
  t.expect(leg2.maxStall <= 2, `一路没有停住超过 2 秒（${leg2.maxStall}）`)
  t.expect(leg2.minDepth >= 0.34, `船头船尾下面的水一直够深（最浅 ${leg2.minDepth}）`)
  const speeds = await ev(`return { max: Math.max(...[${[...leg1.path, ...leg2.path].map((p) => p[2]).join(',')}]) }`)
  t.expect(speeds.max > 2.6 && speeds.max < 4.6, `撑起来能到 3 米/秒上下（${speeds.max}）`)

  // ── 3. 靠岸，离舟 ──
  const dock = await ev(`return bc.dock(-122, -48)`)
  console.log(`  靠岸：${dock.ok ? '出现「离舟」' : '没有'} ${dock.t ?? ''} 秒  ${JSON.stringify(dock.at)}`)
  t.expect(dock.ok, '靠近苔岸：出现「离舟」')
  const ashore = await ev(`
    bc.press('interact')
    for (let i = 0; i < 90; i++) game.step(1 / 60)
    const s = game.player.state
    return { mode: b.mode, carrying: game.player.carrying, move: s.move, wd: +s.waterDepth.toFixed(2), p: [s.position.x, s.position.y, s.position.z].map((v) => +v.toFixed(2)), save: game.save.data.boat, spos: game.save.data.pos, boat: bc.snap() }
  `)
  console.log(`  上岸：${ashore.move}，水深 ${ashore.wd}，人在 ${ashore.p}，船 ${JSON.stringify(ashore.boat)}，存档 ${JSON.stringify(ashore.save)}`)
  t.expect(ashore.mode === 'empty' && !ashore.carrying, '离舟：船空了')
  t.expect(ashore.move === 'ground', `迈上岸，站在地上（${ashore.move}）`)
  t.expect(ashore.save && Math.abs(ashore.save.x - ashore.boat.x) < 0.5 && Math.abs(ashore.save.z - ashore.boat.z) < 0.5 && !ashore.save.aboard, '存档记下了船停在哪儿')

  // ── 4. 帆：从苔岸张伞，往南走到湖心岛以南 ──
  const sail = await ev(`
    bc.press('interact')
    for (let i = 0; i < 60; i++) game.step(1 / 60)
    const m0 = b.mode
    bc.press('jump')
    for (let i = 0; i < 60; i++) game.step(1 / 60)
    const m1 = b.mode, glide = game.player.state.glide, move = game.player.state.move
    const r = bc.sail([[-100, -30], [-62, 22], [-52, 72], [-48, 112]], { maxT: 300, until: () => b.pos.z > 100 })
    return { m0, m1, glide, move, r, sailWord: bc.words.includes('whisper:泛若不系之舟') }
  `)
  t.expect(sail.sailWord, '第一次张伞：小字「泛若不系之舟」')
  console.log(`  帆：上船 ${sail.m0} → 空格 ${sail.m1}（伞 ${sail.glide}，${sail.move}）；${sail.r.ok ? '到了' : '没到'} ${sail.r.t} 秒，最快 ${sail.r.maxSp}，最浅 ${sail.r.minDepth}，终点 ${JSON.stringify(sail.r.end)}`)
  console.log('     ' + JSON.stringify(sail.r.path))
  t.expect(sail.m1 === 'sail' && sail.glide === 1 && sail.move === 'still', '空格：张伞为帆（不是滑翔的姿势）')
  t.expect(sail.r.ok, `帆一路往南到 z > 100（${sail.r.end.z}）`)
  t.expect(sail.r.minDepth >= 0.34, `帆船也只走在够深的水上（最浅 ${sail.r.minDepth}）`)
  if (args.shots) await t.shot('boat-sail')

  // ── 5. C 收伞；再按 C 从船边下水：游着，船留在原地 ──
  const off = await ev(`
    bc.press('drop')
    for (let i = 0; i < 90; i++) game.step(1 / 60)
    const m1 = b.mode, glide = game.player.state.glide
    const p0 = [b.pos.x, b.pos.z]
    bc.press('drop')
    for (let i = 0; i < 180; i++) game.step(1 / 60)
    const s = game.player.state
    return { m1, glide, mode: b.mode, move: s.move, carrying: game.player.carrying, moved: +Math.hypot(b.pos.x - p0[0], b.pos.z - p0[1]).toFixed(2), d: +Math.hypot(s.position.x - b.pos.x, s.position.z - b.pos.z).toFixed(2) }
  `)
  console.log(`  C：${off.m1}（伞 ${off.glide}）；再 C：${off.mode}，人 ${off.move}，离船 ${off.d} 米，船挪了 ${off.moved} 米`)
  t.expect(off.m1 === 'pole' && off.glide === 0, 'C 收伞，回到撑篙')
  t.expect(off.mode === 'empty' && off.move === 'swim' && !off.carrying, '伞收着时按 C：从船边下水，游着')
  t.expect(off.moved < 3, `船留在那里（挪了 ${off.moved} 米，是刚才的余势）`)

  // ── 6. 游回船边按 E 再上船；被传送走：干干净净地下了船 ──
  const tp = await ev(`
    const s = game.player.state
    // 游到船边（船尾右舷外一米多）
    const sx = b.pos.x - Math.sin(b.yaw) * -1.2 + Math.cos(b.yaw) * 1.4
    const sz = b.pos.z - Math.cos(b.yaw) * -1.2 - Math.sin(b.yaw) * 1.4
    lb.teleport(sx, sz, -0.6)
    for (let i = 0; i < 40; i++) game.step(1 / 60)
    const swim = s.move
    bc.press('interact')
    for (let i = 0; i < 60; i++) game.step(1 / 60)
    const m = b.mode
    const n0 = bc.events.filter((e) => e.n === 'boat:leave').length
    lb.teleport(-110, -60)
    for (let i = 0; i < 30; i++) game.step(1 / 60)
    return { swim, m, mode: b.mode, carrying: game.player.carrying, glide: s.glide, leaves: bc.events.filter((e) => e.n === 'boat:leave').length - n0, move: s.move, w: lb.state().player ? 0 : 0 }
  `)
  console.log(`  游在船边（${tp.swim}）按 E：${tp.m}；传送走：${tp.mode}，carry ${tp.carrying}，伞 ${tp.glide}，boat:leave ×${tp.leaves}，人 ${tp.move}`)
  t.expect(tp.swim === 'swim' && tp.m === 'pole', '游在船边按 E：上船')
  t.expect(tp.mode === 'empty' && !tp.carrying && tp.glide === 0 && tp.leaves === 1, '在船上被传送走（落水重来同理）：干干净净地下了船')

  // ── 7. 空船自横：25 秒内船身顺着岸 ──
  const cross = await ev(`
    // 苔岸边：船头直直对着岸停下（刚才靠岸的样子），人不在船上
    b.place(-114.6, -47.1, 1.43)
    // 岸的法线：地面高度梯度的反方向（水里往深处）
    const ang = () => {
      const e = 2
      const nx = W.heightAt(b.pos.x - e, b.pos.z) - W.heightAt(b.pos.x + e, b.pos.z)
      const nz = W.heightAt(b.pos.x, b.pos.z - e) - W.heightAt(b.pos.x, b.pos.z + e)
      const fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw)
      const l = Math.hypot(nx, nz) || 1
      // 船身与岸的法线的夹角：90° = 顺着岸（横着）
      return Math.acos(Math.min(1, Math.abs(fx * nx + fz * nz) / l)) * 180 / Math.PI
    }
    const a0 = ang()
    let t90 = -1
    const tr = []
    for (let i = 0; i < 60 * 30; i++) {
      game.step(1 / 60)
      if (i % 120 === 0) tr.push(+ang().toFixed(0))
      if (t90 < 0 && ang() > 75) t90 = +(i / 60).toFixed(1)
    }
    return { a0: +a0.toFixed(0), a1: +ang().toFixed(0), t90, tr, shore: +bc.depth(b.pos.x, b.pos.z).toFixed(2) }
  `)
  console.log(`  空船自横：开始与岸法线夹 ${cross.a0}°，30 秒后 ${cross.a1}°（船心水深 ${cross.shore} 米），过 75° 用了 ${cross.t90} 秒  ${JSON.stringify(cross.tr)}`)
  t.expect(cross.t90 >= 0 && cross.t90 <= 25, `空船 25 秒内横过来，顺着岸（${cross.t90} 秒）`)

  // ── 8. 桥墩：撑着船撞向九曲桥：挡住，过不去 ──
  const bump = await ev(`
    const path = game.scene.getObjectByName('buildings').userData.spots['zigzag-bridge'].path
    const near = (x, z) => {
      let best = 1e9, side = 0
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i], c = path[i + 1]
        const ux = c[0] - a[0], uz = c[2] - a[2], L2 = ux * ux + uz * uz
        const k = Math.max(0, Math.min(1, ((x - a[0]) * ux + (z - a[2]) * uz) / L2))
        const d = Math.hypot(x - a[0] - ux * k, z - a[2] - uz * k)
        if (d < best) { best = d; side = Math.sign((x - a[0]) * uz - (z - a[2]) * ux) }
      }
      return [best, side]
    }
    const out = []
    for (const [sx, sz, tx, tz] of [[1, 20, 1, 46], [-9, 54, -9, 28], [12, 20, 6, 42]]) {
      b.place(sx, sz, Math.atan2(-(tx - sx), -(tz - sz)))
      lb.teleport(b.stern.x, b.stern.z, 0.2)
      b.board()
      for (let i = 0; i < 60; i++) game.step(1 / 60)
      const side0 = near(b.pos.x, b.pos.z)[1]
      let minD = 99, flipped = false
      const r = bc.drive([[tx, tz]], { maxT: 14, arrive: 0.5 })
      for (const p of [b.bow, b.stern, b.pos]) {
        const [d, side] = near(p.x, p.z)
        minD = Math.min(minD, d)
        if (side !== side0) flipped = true
      }
      out.push({ from: [sx, sz], end: r.end, minD: +minD.toFixed(2), flipped, bumps: r.bumps })
      lb.teleport(sx, sz - 30, 0.2)
      for (let i = 0; i < 30; i++) game.step(1 / 60)
    }
    return out
  `)
  for (const r of bump) console.log(`  桥：从 (${r.from}) 撞过去 → 停在 (${r.end.x}, ${r.end.z})，船离桥中线最近 ${r.minD} 米${r.flipped ? '，穿过去了' : ''}`)
  t.expect(bump.every((r) => !r.flipped && r.minD > 0.9), '撑着船撞向九曲桥：被桥墩、桥身挡住，穿不过去')

  // ── 9. 研色不会在船上开始：船撑向苔岸的矿点，到不了跟前 ──
  const site = await ev(`
    const g0 = W.layout.pigments.find((p) => p.id === 'green')
    b.place(-112, -52, Math.atan2(-(g0.pos.x + 112), -(g0.pos.z + 52)))
    lb.teleport(b.stern.x, b.stern.z, 0.2)
    b.board()
    for (let i = 0; i < 60; i++) game.step(1 / 60)
    let picked = new Set(), scene = ''
    for (let i = 0; i < 60 * 15; i++) {
      const dx = g0.pos.x - b.pos.x, dz = g0.pos.z - b.pos.z
      const e = bc.wrap(Math.atan2(-dx, -dz) - b.yaw)
      lb.move(Math.max(-1, Math.min(1, -e * 2)), 1)
      if (i % 30 === 0) bc.press('interact')
      game.step(1 / 60)
      if (game.interact.picked) picked.add(game.interact.picked.id)
      if (lb.flow.scene) scene = lb.flow.scene
    }
    lb.move(0, 0)
    const s = game.player.state
    return { picked: [...picked], scene, d: +Math.hypot(s.position.x - g0.pos.x, s.position.z - g0.pos.z).toFixed(2), mode: b.mode }
  `)
  console.log(`  矿点：船上的人离石绿矿点最近 ${site.d} 米，挑中过 ${JSON.stringify(site.picked)}，过场「${site.scene}」，${site.mode}`)
  t.expect(!site.picked.some((p) => p.startsWith('pigment:')) && site.scene !== 'ceremony' && site.scene !== 'ending', '研色、结尾不会在船上开始')

  // ── 10. 图：撑篙的近景 ──
  if (args.shots) {
    await ev(`b.place(-90, 110, 0.9); lb.teleport(b.stern.x, b.stern.z, 0.2); b.board(); for (let i = 0; i < 60; i++) game.step(1 / 60); lb.move(0, 1); for (let i = 0; i < 300; i++) game.step(1 / 60); return true`)
    await t.shot('boat-pole')
    await ev(`lb.move(0, 0); return true`)
  }
}
