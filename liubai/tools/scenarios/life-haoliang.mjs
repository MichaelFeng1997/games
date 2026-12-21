// 濠梁观鱼：站在九曲桥中间那几折上不动，鱼来；一挪步就散；一跳立刻没了；题字一次，再来题另一句。
//
//   node tools/play.mjs tools/scenarios/life-haoliang.mjs [--shots 1]
//
// 鱼在 src/env/fx/school.ts；mesh 'fx-school' 的 userData.school 可以读到每尾鱼。

const PAGE = `
const sc = game.scene.getObjectByName('fx-school').userData.school
const hl = (window.__hl = { inscribed: [], sc })
const ui = game.ui
const orig = ui.inscribe.bind(ui)
ui.inscribe = (text, hold, side) => { hl.inscribed.push({ text, side, t: +game.time.toFixed(2) }); return orig(text, hold, side) }
// 桥：离中间几折的距离、在哪一侧
const path = sc.path
hl.near = (x, z) => {
  let best = 1e9, nx = 0, nz = 0, px = 0, pz = 0
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, az] = path[i], [bx, bz] = path[i + 1]
    const ux = bx - ax, uz = bz - az, L2 = ux * ux + uz * uz
    const k = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / L2))
    const cx = ax + ux * k, cz = az + uz * k
    const d = Math.hypot(x - cx, z - cz)
    if (d < best) { best = d; px = cx; pz = cz; const L = Math.sqrt(L2); nx = -uz / L; nz = ux / L }
  }
  return { d: best, px, pz, nx, nz }
}
hl.fish = () => sc.snapshot().filter((f) => f.alpha > 0.02)
hl.camDir = () => { const v = new game.camera.position.constructor(); game.camera.getWorldDirection(v); return v }
// 栏杆外 1.5..3 米、在镜头看得见的那一边的鱼有几尾
hl.inBand = () => {
  const cd = hl.camDir()
  let n = 0
  for (const f of hl.fish()) {
    const r = hl.near(f.x, f.z)
    const rail = r.d - 0.9
    const side = (f.x - r.px) * cd.x + (f.z - r.pz) * cd.z
    if (rail >= 1.5 && rail <= 3.0 && side > 0) n++
  }
  return n
}
hl.bad = () => {
  let under = 0, land = 0
  for (const f of hl.fish()) {
    if (hl.near(f.x, f.z).d < 0.95) under++
    if (game.world.waterLevelAt(f.x, f.z) - game.world.heightAt(f.x, f.z) < 0.5) land++
  }
  return { under, land }
}
hl.stand = (x, z, yaw, camYaw) => {
  lb.teleport(x, z, 0.85, yaw)
  lb.setCam(camYaw, -0.32, 6)
  lb.move(0, 0)
  for (let i = 0; i < 20; i++) game.step(1 / 60)
}
// 站着不动 sec 秒（每一步记一下）
hl.wait = (sec, each) => {
  const out = { firstIn: -1, maxIn: 0, t6: -1, bad: { under: 0, land: 0 } }
  for (let i = 0; i < sec * 60; i++) {
    game.step(1 / 60)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
    const n = hl.inBand()
    out.maxIn = Math.max(out.maxIn, n)
    if (out.firstIn < 0 && hl.fish().length) out.firstIn = +(i / 60).toFixed(2)
    if (out.t6 < 0 && n >= 6) out.t6 = +(i / 60).toFixed(2)
    const b = hl.bad()
    out.bad.under += b.under; out.bad.land += b.land
    if (each && each(i) === false) break
  }
  return out
}
hl.far = () => {
  const p = game.player.state.position
  return sc.snapshot().filter((f) => f.alpha > 0.02).reduce((m, f) => Math.min(m, Math.hypot(f.x - p.x, f.z - p.z)), 99)
}
true
`

export default async function (t, args = {}) {
  await t.open('t=0.4&pig=all')
  await t.eval(PAGE)
  const ev = (body) => t.eval(`const hl = window.__hl; const sc = hl.sc; ${body}`)

  // 站的地方：中间一折的中点，面朝外（法线那边）
  const spot = await ev(`
    const [a, b] = [sc.path[1], sc.path[2]]
    const x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2
    const r = hl.near(x + 0.01, z + 0.01)
    const yaw = Math.atan2(-r.nx, -r.nz)
    return { x, z, yaw, nx: r.nx, nz: r.nz, path: sc.path, calls0: lb.state().drawCalls }
  `)
  console.log(`  站在 (${spot.x.toFixed(2)}, ${spot.z.toFixed(2)})；中间几折 ${JSON.stringify(spot.path.map((p) => p.map((v) => +v.toFixed(2))))}`)

  // ── 1. 站定：鱼来 ──
  const r1 = await ev(`
    hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    const s = game.player.state
    const p0 = { move: s.move, y: +s.position.y.toFixed(2), d: +hl.near(s.position.x, s.position.z).d.toFixed(2) }
    const w = hl.wait(14)
    return { p0, w, mode: sc.mode, inscribed: hl.inscribed.slice(), hints: (game.save.data.hints || []).filter((h) => h.startsWith('haoliang')), kisses: sc.debug.kisses }
  `)
  console.log(`  站在桥上：${JSON.stringify(r1.p0)}；第一尾 ${r1.w.firstIn} 秒出现，6 尾在栏杆外 1.5~3 米用了 ${r1.w.t6} 秒，最多 ${r1.w.maxIn} 尾，吻水 ${r1.kisses} 次`)
  t.expect(r1.p0.move === 'ground' && r1.p0.d < 1.2 && r1.p0.y > 0.5, '站在九曲桥的桥面上')
  t.expect(r1.w.t6 >= 0 && r1.w.t6 <= 8, `站定后 8 秒内，至少 6 尾鱼在镜头那边栏杆外 1.5~3 米（${r1.w.t6} 秒）`)
  // （hl.stand 已经站了 0.33 秒）
  t.expect(r1.w.firstIn + 0.33 >= 2.4, `站够两三秒才来（站定 ${(r1.w.firstIn + 0.33).toFixed(2)} 秒后）`)
  t.expect(r1.w.bad.under === 0 && r1.w.bad.land === 0, `鱼不在桥面底下、不在岸上（${JSON.stringify(r1.w.bad)}）`)
  t.expect(r1.kisses >= 1, `偶尔有一尾浮上来吻水（${r1.kisses} 次）`)
  t.expect(r1.inscribed.length === 1 && r1.inscribed[0].text === '子非鱼，安知鱼之乐？' && r1.inscribed[0].side === 'right', `看够了：题「子非鱼，安知鱼之乐？」（${JSON.stringify(r1.inscribed)}）`)
  t.expect(r1.hints.includes('haoliang1'), '存档里记下 haoliang1')
  if (args.shots) {
    await t.advance(0.3)
    await t.shot('haoliang-day')
  }

  // ── 2. 走开：2 秒内鱼都在 6 米外 ──
  const r2 = await ev(`
    lb.move(0, -1)
    let t6 = -1
    for (let i = 0; i < 150; i++) {
      game.step(1 / 60)
      const far = hl.far()
      if (t6 < 0 && far > 6) t6 = +(i / 60).toFixed(2)
    }
    lb.move(0, 0)
    for (let i = 0; i < 60 * 3; i++) game.step(1 / 60)
    return { t6, mode: sc.mode, scatter: sc.debug.lastScatter, left: hl.fish().length }
  `)
  console.log(`  走开：鱼 ${r2.t6} 秒后都在 6 米外（${r2.scatter}），3 秒后还看得见 ${r2.left} 尾，${r2.mode}`)
  t.expect(r2.t6 >= 0 && r2.t6 <= 2, `一挪步鱼就散了：2 秒内都在 6 米外（${r2.t6}）`)

  // ── 3. 再来：题另一句；一跳：0.5 秒内没了 ──
  const r3 = await ev(`
    hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    const w = hl.wait(14)
    const ins = hl.inscribed.slice()
    const n0 = hl.fish().length
    lb.hold('jump', true)
    let gone = -1
    for (let i = 0; i < 60; i++) {
      game.step(1 / 60)
      if (i === 3) lb.hold('jump', false)
      if (gone < 0 && hl.fish().length === 0) gone = +((i + 1) / 60).toFixed(2)
    }
    for (let i = 0; i < 90; i++) game.step(1 / 60)
    return { w, ins, n0, gone, hints: (game.save.data.hints || []).filter((h) => h.startsWith('haoliang')), scatter: sc.debug.lastScatter }
  `)
  console.log(`  再来：${r3.w.t6} 秒围好；题字 ${JSON.stringify(r3.ins.map((i) => i.text))}；跳：${r3.n0} 尾 → ${r3.gone} 秒后一尾不剩（${r3.scatter}）`)
  t.expect(r3.ins.length === 2 && r3.ins[1].text === '子非我，安知我不知鱼之乐？', '下一回再来：题「子非我，安知我不知鱼之乐？」')
  t.expect(r3.hints.includes('haoliang2'), '存档里记下 haoliang2')
  t.expect(r3.n0 >= 6 && r3.gone >= 0 && r3.gone <= 0.5, `一跳：0.5 秒内鱼全没了（${r3.gone}）`)

  // ── 4. 第三回：不再题字 ──
  const r4 = await ev(`
    hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    const w = hl.wait(14)
    return { w, n: hl.inscribed.length }
  `)
  t.expect(r4.n === 2 && r4.w.maxIn >= 6, `第三回：鱼照样来，不再题字（题过 ${r4.n} 次）`)

  // ── 5. 过场里不来：演一段空过场的时候站在桥上 ──
  const r5 = await ev(`
    lb.move(1, 0); for (let i = 0; i < 40; i++) game.step(1 / 60); lb.move(0, 0)
    for (let i = 0; i < 60 * 3; i++) game.step(1 / 60)
    hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    let T = 0
    const scene = { name: 'test-still', skippable: false, update(dt) { T += dt; return T > 9 }, finish() {} }
    game.interact.play(scene)
    const busy = game.interact.busy
    const w = hl.wait(8.5)
    return { busy, max: w.maxIn, seen: hl.fish().length, mode: sc.mode }
  `)
  t.expect(r5.busy && r5.max === 0 && r5.mode !== 'gather', `过场（研色也一样）里站在桥上：鱼不来（${JSON.stringify(r5)}）`)

  // ── 6. 第一次走过这几折（还没看过鱼）：有一尾跟着人影 ──
  const r6 = await ev(`
    for (let i = 0; i < 60 * 2; i++) game.step(1 / 60)
    game.save.data.hints = (game.save.data.hints || []).filter((h) => !h.startsWith('haoliang'))
    sc.known.clear()
    sc.followDone = false
    // 从中间几折的一头走到另一头
    const [a, b] = [sc.path[0], sc.path[sc.path.length - 1]]
    lb.teleport(a[0], a[1], 0.85)
    for (let i = 0; i < 20; i++) game.step(1 / 60)
    let maxSeen = 0, near = 0, steps = 0
    for (let k = 1; k < sc.path.length; k++) {
      const [tx, tz] = sc.path[k]
      for (let i = 0; i < 60 * 6; i++) {
        const p = game.player.state.position
        const dx = tx - p.x, dz = tz - p.z
        if (Math.hypot(dx, dz) < 0.4) break
        lb.setCam(Math.atan2(-dx, -dz), -0.3, 6)
        lb.move(0, 0.6)
        game.step(1 / 60)
        const f = hl.fish()
        maxSeen = Math.max(maxSeen, f.length)
        if (f.length) { steps++; if (Math.min(...f.map((q) => Math.hypot(q.x - p.x, q.z - p.z))) < 4.5) near++ }
      }
    }
    lb.move(0, 0)
    return { maxSeen, near: +(near / Math.max(1, steps)).toFixed(2), steps }
  `)
  console.log(`  第一次走过：跟着的鱼最多 ${r6.maxSeen} 尾，看得见的 ${r6.steps} 步里 ${r6.near * 100}% 在人 4.5 米内`)
  t.expect(r6.maxSeen === 1 && r6.steps > 60 && r6.near > 0.6, '第一次走过这几折：一尾鱼跟着人影游')

  // ── 7. 一次绘制；60 秒里堆内存不涨 ──
  await t.advance(0.2)
  const on = await ev(`return lb.state().drawCalls`)
  await ev(`game.scene.getObjectByName('fx-school').visible = false; return true`)
  await t.advance(0.2)
  const off = await ev(`return lb.state().drawCalls`)
  await ev(`game.scene.getObjectByName('fx-school').visible = true; return true`)
  // 60 秒：站、走开、再站……（这一段测试自己不分配东西，只推游戏）
  const cycle = `
    hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    for (let c = 0; c < 4; c++) {
      for (let i = 0; i < 60 * 11; i++) game.step(1 / 60)
      lb.move(0, -1); for (let i = 0; i < 40; i++) game.step(1 / 60); lb.move(0, 0)
      for (let i = 0; i < 60 * 2; i++) game.step(1 / 60)
      hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw})
    }`
  await ev(cycle + '; return true')
  const heap0 = await ev(`return performance.memory ? performance.memory.usedJSHeapSize : 0`)
  await ev(cycle + '; return true')
  const heap1 = await ev(`return performance.memory ? performance.memory.usedJSHeapSize : 0`)
  const r7 = { on, off, heap0, heap1 }
  const grow = (r7.heap1 - r7.heap0) / 1e6
  console.log(`  绘制：${r7.off} → ${r7.on}；堆 ${(r7.heap0 / 1e6).toFixed(1)} → ${(r7.heap1 / 1e6).toFixed(1)} MB`)
  t.expect(r7.on - r7.off <= 1, `鱼群只多一次绘制（${r7.on - r7.off}）`)
  t.expect(grow < 8, `60 秒里堆内存没有一直涨（${grow.toFixed(2)} MB；整个游戏一起算，GC 时机有噪声）`)

  if (args.shots) {
    for (const [name, q] of [
      ['haoliang-ink', 't=0.4'],
      ['haoliang-pig', 't=0.4&pig=all'],
      ['haoliang-night', 't=0.95&pig=all'],
    ]) {
      await t.open(q)
      await t.eval(PAGE)
      await ev(`game.save.data.hints = ['haoliang1', 'haoliang2']; hl.stand(${spot.x}, ${spot.z}, ${spot.yaw}, ${spot.yaw}); hl.wait(10); return true`)
      await t.shot(name)
    }
  }
}
