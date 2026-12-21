// 交互骨架：可交互物的登记与挑选、唯一的 E 提示、研色优先、interact.play() 的过场与交还、carry 骑乘。
//   node tools/play.mjs tools/scenarios/interact-basic.mjs [--shots 1]
//
// 两件测试用的可交互物（经 lb.addInteract 登记）：「甲」在出生点北边 8 米，「乙」再往北 3 米，够得着的半径都是 2.5 米。

export default async function (t, args = {}) {
  const shots = !!args.shots
  await t.open('t=0.36', { ui: true })
  await t.advance(0.5)

  const prompt = () => t.eval(`const p = document.querySelector('.lb-prompt'); return { a: Number(p.style.opacity), text: p.textContent }`)
  const ia = () => t.call('interact')
  const tap = async (b, hold = 0.05) => {
    await t.call('hold', b, true)
    await t.advance(hold)
    await t.call('hold', b, false)
    await t.advance(0.05)
  }
  /** 站到 (x, z)：地面上，朝北 */
  const stand = async (x, z, yaw = 0) => {
    await t.call('move', 0, 0)
    await t.eval(`lb.teleport(${x}, ${z}, undefined, ${yaw})`)
    return t.advance(0.6)
  }

  const sp = await t.eval(`const p = game.world.layout.spawn.pos; return [p.x, p.y, p.z]`)
  const X = sp[0]
  const Z = sp[2]
  const h = (x, z) => t.call('heightAt', x, z)
  const A = [X, await h(X, Z - 8), Z - 8]
  const B = [X, await h(X, Z - 11), Z - 11]
  await t.call('addInteract', { id: 'test:a', pos: A, radius: 2.5, label: '甲' })
  await t.call('addInteract', { id: 'test:b', pos: B, radius: 2.5, label: '乙' })
  await t.eval(`window.__acts = []; game.events.on('interact:act', (e) => window.__acts.push(e.id))`)

  // ── 1. 只在够得着、站在地上、有控制、不在过场时提示 ──
  console.log('— 提示的条件')
  let s = await stand(X, Z - 2)
  let r = await ia()
  let p = await prompt()
  t.expect(r.picked === null && p.a < 0.05, `离「甲」6 米：没有提示（picked ${r.picked}，opacity ${p.a}）`)
  // 走过去：向北走，进了 2.5 米就该提示
  await t.call('move', 0, 0.5)
  let enteredAt = null
  for (let i = 0; i < 40 && enteredAt === null; i++) {
    s = await t.advance(0.05)
    r = await ia()
    if (r.picked === 'test:a') enteredAt = r.items.find((o) => o.id === 'test:a').dist
  }
  await t.call('move', 0, 0)
  t.expect(enteredAt !== null && enteredAt < 2.5 && enteredAt > 2.0, `走近到 ${enteredAt?.toFixed(2)} 米时选中「甲」（半径 2.5）`)
  s = await t.advance(0.6)
  p = await prompt()
  t.expect(p.a > 0.9 && p.text.includes('甲'), `提示「${p.text}」浮现（opacity ${p.a}）`)
  if (shots) await t.shot('ia-prompt')

  await stand(X, A[2] + 1)
  await t.call('hold', 'jump', true)
  s = await t.advance(0.2)
  await t.call('hold', 'jump', false)
  r = await ia()
  t.expect(s.move === 'air' && r.picked === null, `跳起来（${s.move}）：不提示（${r.picked}）`)
  s = await t.advance(1.2)
  r = await ia()
  t.expect(s.grounded && r.picked === 'test:a', `落地后又选中（${r.picked}）`)

  await t.eval(`game.player.setControl(false)`)
  await t.advance(0.1)
  r = await ia()
  t.expect(r.picked === null, `没有控制：不提示（${r.picked}）`)
  await t.eval(`game.player.setControl(true)`)
  await t.eval(`game.ui.setCinematic(true)`)
  await t.advance(0.1)
  r = await ia()
  t.expect(r.picked === null, `过场界面：不提示（${r.picked}）`)
  await t.eval(`game.ui.setCinematic(false)`)
  s = await t.advance(0.4)
  r = await ia()
  p = await prompt()
  t.expect(r.picked === 'test:a' && p.a > 0.5, `交还后提示回来（${r.picked}，opacity ${p.a.toFixed(2)}）`)

  // 打开长卷（游戏停住）时按 E 不算
  await tap('map')
  const mapOpen = await t.eval(`return game.paused`)
  await tap('interact')
  await tap('map')
  await t.advance(0.3)
  let acted = await t.eval(`return lb.acted.slice()`)
  t.expect(mapOpen && acted.length === 0, `长卷开着时按 E 没有动作（paused ${mapOpen}，acted ${JSON.stringify(acted)}）`)

  // ── 2. 近的先；一样近时不来回跳；优先级高的先 ──
  console.log('— 挑哪一件')
  await stand(X, A[2] - 0.8)
  r = await ia()
  t.expect(r.picked === 'test:a', `两件都够得着，离「甲」0.8、「乙」2.2：选「甲」（${r.picked}）`)
  await stand(X, B[2] + 0.8)
  r = await ia()
  p = await prompt()
  t.expect(r.picked === 'test:b' && p.text.includes('乙'), `离「乙」0.8、「甲」2.2：选「乙」，提示换成「${p.text}」`)
  // 走到两件差不多一样近的地方（「甲」略近一点）：已经选中「乙」，不跳回去
  const dists = (o) => ['test:a', 'test:b'].map((id) => o.items.find((i) => i.id === id).dist)
  let mid = null
  for (let k = 0; k <= 20 && !mid; k++) {
    const z = B[2] + 0.8 + k * 0.1
    await t.eval(`game.player.state.position.set(${X}, game.world.heightAt(${X}, ${z}), ${z})`)
    await t.advance(1 / 60)
    const [da, db] = dists(await ia())
    if (da < db) mid = [da, db]
  }
  r = await ia()
  t.expect(mid && mid[1] - mid[0] < 0.2 && r.picked === 'test:b', `「甲」${mid?.[0].toFixed(2)}、「乙」${mid?.[1].toFixed(2)} 米，差不到 0.2：保持原来的（${r.picked}）`)
  await t.call('addInteract', { id: 'test:b', pos: B, radius: 4, label: '乙', priority: 1 })
  await stand(X, A[2] - 0.6)
  r = await ia()
  const [da, db] = dists(r)
  t.expect(r.picked === 'test:b' && da < db, `「乙」优先级 1：「甲」${da.toFixed(2)}、「乙」${db.toFixed(2)} 米，也是「乙」（${r.picked}）`)
  await t.call('addInteract', { id: 'test:b', pos: B, radius: 2.5, label: '乙' })

  // ── 3. 按 E ──
  await stand(X, A[2] + 1)
  await tap('interact')
  acted = await t.eval(`return { acted: lb.acted.slice(), ev: window.__acts.slice() }`)
  t.expect(acted.acted.join() === 'test:a' && acted.ev.join() === 'test:a', `按 E：「甲」的 act() 一次，interact:act 一次（${JSON.stringify(acted)}）`)

  // ── 4. interact.play()：交出控制、按住略过、交还控制与镜头不跳 ──
  console.log('— 小过场')
  await stand(X, Z - 4, 0)
  await t.call('setCam', 0, -0.13, 8.6)
  await t.advance(1)
  // 一段 3 秒的过场：0.1 秒时镜头切到一侧的机位（1.4 秒混过去），演完时不自己交还镜头——交还由 play() 兜底
  const mkScene = (name, dur, skippable, own) => `
    const V = game.camera.position.constructor
    const s = game.player.state.position
    const view = { pos: new V(s.x + 7, s.y + 4, s.z - 3), target: new V(s.x, s.y + 1, s.z), fov: 40 }
    let tt = 0, cut = false
    window.__end = null
    const scene = {
      name: '${name}', skippable: ${skippable},
      update(dt) { tt += dt; if (!cut && tt > 0.1) { cut = true; game.player.rig.override(view, 1.4) } return tt >= ${dur} },
      finish() { ${own ? 'game.player.rig.override(null, 1.2)' : ''} },
    }
    window.__p = game.interact.play(scene).then((how) => (window.__end = how))
    return true`
  await t.eval(mkScene('test-play', 3, false, false))
  s = await t.advance(0.5)
  let st = await t.eval(`return { flow: lb.flow, ctl: game.player.state.control, cine: game.ui.cinematic, busy: game.interact.busy, picked: game.interact.picked?.id ?? null }`)
  t.expect(st.flow.phase === 'scene' && st.flow.scene === 'test-play', `过场在演（${st.flow.phase}/${st.flow.scene}）`)
  t.expect(!st.ctl && st.cine && st.busy && st.picked === null, `控制交出、过场界面、busy、无提示（ctl ${st.ctl} cine ${st.cine} busy ${st.busy}）`)
  const second = await t.eval(`return game.interact.play({ name: 'x', skippable: true, update: () => true, finish() {} })`)
  t.expect(second === 'refused', `再演一段：拒绝（${second}）`)
  // 研色在过场中开不了：站到苔岸矿点前按 E
  const green = await t.eval(`const p = game.world.layout.pigments.find((o) => o.id === 'green').pos; return [p.x, p.y, p.z]`)
  await t.eval(`game.player.state.position.set(${green[0] + 1.5}, ${green[1] + 0.3}, ${green[2]})`)
  await tap('interact')
  st = await t.eval(`return { flow: lb.flow, pig: game.pigments.has('green') }`)
  t.expect(st.flow.scene === 'test-play' && !st.pig, `过场中研色开不了（${st.flow.scene}，green ${st.pig}）`)
  await stand(X, Z - 4, 0)
  // 演完：逐帧量镜头，交还时不能跳
  const handback = await t.eval(`
    const out = []
    const c = game.camera
    let prev = c.position.clone()
    for (let i = 0; i < 60 * 4; i++) {
      lb.advance(1 / 60)
      const d = c.position.distanceTo(prev)
      prev.copy(c.position)
      out.push([d, game.player.state.control, game.player.rig.overriding, window.__end])
    }
    return out`)
  const ended = handback.findIndex((f) => f[1])
  const jumps = handback.map((f) => f[0])
  const maxStep = Math.max(...jumps)
  // 交还前后：每帧位移的变化（加速度）也要平滑
  let maxJerk = 0
  for (let i = Math.max(1, ended - 5); i < Math.min(jumps.length, ended + 30); i++) maxJerk = Math.max(maxJerk, Math.abs(jumps[i] - jumps[i - 1]))
  st = await t.eval(`return { end: window.__end, ctl: game.player.state.control, cine: game.ui.cinematic, ov: game.player.rig.overriding, busy: game.interact.busy, d: game.camera.position.distanceTo(game.player.state.position) }`)
  t.expect(st.end === 'done', `play() 收场：${st.end}`)
  t.expect(st.ctl && !st.cine && !st.ov && !st.busy, `交还控制、界面、镜头（ctl ${st.ctl} cine ${st.cine} overriding ${st.ov}）`)
  t.expect(maxStep < 0.35 && maxJerk < 0.08, `镜头混回跟随不跳：每帧最多走 ${maxStep.toFixed(3)} 米，帧间变化最多 ${maxJerk.toFixed(3)}`)
  t.expect(st.d > 5 && st.d < 12, `镜头回到旅人身后（离人 ${st.d.toFixed(1)} 米）`)
  if (shots) await t.shot('ia-after-play')

  // 按住略过：长过场，第二次按下（先松开）按住 1.3 秒以上
  await t.eval(mkScene('test-skip', 30, true, true))
  await t.advance(0.6)
  await t.call('hold', 'jump', true)
  await t.advance(0.7)
  st = await t.eval(`return { end: window.__end, flow: lb.flow, skip: Number(getComputedStyle(document.querySelector('.lb-skip') ?? document.body).opacity) }`)
  t.expect(st.end === null && st.flow.scene === 'test-skip', `按住 0.7 秒：还在演（${st.flow.scene}）`)
  if (shots) await t.shot('ia-skipping')
  await t.advance(0.8)
  await t.call('hold', 'jump', false)
  await t.advance(0.05)
  st = await t.eval(`return { end: window.__end, flow: lb.flow, ctl: game.player.state.control, cine: game.ui.cinematic }`)
  t.expect(st.end === 'skipped' && st.flow.phase === 'play' && st.ctl && !st.cine, `按住 1.5 秒：略过（${st.end}，${st.flow.phase}，ctl ${st.ctl}）`)
  s = await t.advance(1.5)
  st = await t.eval(`return { ov: game.player.rig.overriding, d: game.camera.position.distanceTo(game.player.state.position) }`)
  t.expect(!st.ov && st.d > 5 && st.d < 12, `略过后镜头回来了（离人 ${st.d.toFixed(1)} 米）`)

  // ── 5. 研色压过放在矿点上的东西 ──
  console.log('— 研色优先')
  await t.call('addInteract', { id: 'test:c', pos: green, radius: 4, label: '丙', priority: 1000 })
  const gs = await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === 'green')
    const dx = game.world.layout.spawn.pos.x - s.pos.x, dz = game.world.layout.spawn.pos.z - s.pos.z
    const l = Math.hypot(dx, dz) || 1
    return [s.pos.x + dx / l * 1.8, s.pos.z + dz / l * 1.8, Math.atan2(dx, dz)]`)
  await stand(gs[0], gs[1], gs[2])
  s = await t.advance(0.6)
  r = await ia()
  p = await prompt()
  t.expect(r.picked === 'pigment:green' && p.text.includes('研色'), `矿点上压着一件优先级 1000 的「丙」：提示的是「${p.text}」（${r.picked}）`)
  if (shots) await t.shot('ia-yanse-wins')
  await tap('interact', 0.1)
  st = await t.eval(`return { flow: lb.flow, acted: lb.acted.slice() }`)
  t.expect(st.flow.scene === 'ceremony' && !st.acted.includes('test:c'), `按 E 是研色（${st.flow.scene}），不是「丙」（${JSON.stringify(st.acted)}）`)
  const during = await t.eval(`return game.interact.play({ name: 'x', skippable: true, update: () => true, finish() {} })`)
  t.expect(during === 'refused', `研色时 play()：${during}`)
  await t.advance(0.5)
  await t.call('hold', 'jump', true)
  await t.advance(1.6)
  await t.call('hold', 'jump', false)
  s = await t.advance(1.5)
  r = await ia()
  t.expect(s.pigments.includes('green') && r.picked === 'test:c', `研完以后，矿点上的「丙」才轮得到（${r.picked}）`)
  await t.call('removeInteract', 'test:c')

  // ── 6. carry：骑着走，放下时站稳 ──
  console.log('— 骑乘')
  await stand(X, Z - 4, 0)
  const c0 = await t.eval(`const p = game.player.state.position; return [p.x, p.y, p.z]`)
  // 一条 4 秒、向北偏东 12 米的路，每帧挪一点，脚底贴着地面以上 0.3 米（像站在船板上）
  const ride = await t.eval(`
    const out = []
    const x0 = ${c0[0]}, z0 = ${c0[2]}
    lb.move(0, 1)
    for (let i = 0; i <= 240; i++) {
      const k = i / 240
      const x = x0 + 4 * k, z = z0 - 12 * k
      lb.carry([x, game.world.heightAt(x, z) + 0.3, z], -0.32)
      lb.advance(1 / 60)
      const s = game.player.state
      out.push([s.position.x - x, s.position.z - z, s.move, s.speed, game.camera.position.distanceTo(s.position), Math.hypot(s.velocity.x, s.velocity.z)])
    }
    lb.move(0, 0)
    return out`)
  const off = Math.max(...ride.map((f) => Math.hypot(f[0], f[1])))
  const moves = [...new Set(ride.map((f) => f[2]))]
  const camD = ride.slice(30).map((f) => f[4])
  const vMid = ride[120][5]
  t.expect(off < 1e-6, `骑着时位置就是给的位置（最大偏差 ${off.toExponential(1)}；推着摇杆也不动）`)
  t.expect(moves.join() === 'still' && ride.every((f) => f[3] === 0), `状态 ${moves.join()}，speed 0（不迈步）`)
  t.expect(Math.abs(vMid - 3.16) < 0.2, `速度来自挪动：${vMid.toFixed(2)} m/s（路程 12.6 米 / 4 秒）`)
  t.expect(Math.min(...camD) > 5 && Math.max(...camD) < 12, `相机一路跟着（离人 ${Math.min(...camD).toFixed(1)}–${Math.max(...camD).toFixed(1)} 米）`)
  // 放下：脚在地面以下 0.5 米（卡在地里）
  const rel = await t.eval(`
    const s = game.player.state
    const x = s.position.x, z = s.position.z
    lb.carry([x, game.world.heightAt(x, z) - 0.5, z], -0.32)
    lb.advance(1 / 60)
    lb.carry(null)
    const r0 = { move: s.move, v: s.velocity.length(), y: s.position.y - game.world.heightAt(x, z), carrying: game.player.carrying }
    lb.advance(1)
    return { r0, move: s.move, grounded: s.grounded, y: s.position.y - game.world.heightAt(s.position.x, s.position.z), d: Math.hypot(s.position.x - x, s.position.z - z) }`)
  t.expect(!rel.r0.carrying && rel.r0.v === 0 && rel.r0.y > -0.01, `放下：速度清零、脚回到地面（离地 ${rel.r0.y.toFixed(3)}，状态 ${rel.r0.move}）`)
  t.expect(rel.move === 'ground' && rel.grounded && Math.abs(rel.y) < 0.15 && rel.d < 0.5, `一秒后站稳在原地（${rel.move}，离地 ${rel.y.toFixed(3)}，挪了 ${rel.d.toFixed(2)} 米）`)
  // 放下时卡在一块石头（测试盒）里：被挪出来，站在上面或旁边
  const bx = [X + 6, await h(X + 6, Z - 20), Z - 20]
  await t.eval(`await lb.addTestBoxes([{ pos: [${bx[0]}, ${bx[1] + 0.5}, ${bx[2]}], size: [1.6, 1.0, 1.6] }])`)
  const box = await t.eval(`
    const s = game.player.state
    lb.carry([${bx[0]}, ${bx[1] + 0.2}, ${bx[2]}], 0)
    lb.advance(1 / 60)
    lb.carry(null)
    const at = [s.position.x, s.position.y, s.position.z]
    lb.advance(1.2)
    const p = s.position
    const inside = Math.abs(p.x - ${bx[0]}) < 0.8 + 0.28 && Math.abs(p.z - ${bx[2]}) < 0.8 + 0.28 && p.y < ${bx[1] + 1.0} - 0.05
    return { at, pos: [p.x, p.y, p.z], move: s.move, inside }`)
  t.expect(!box.inside && box.move === 'ground', `卡在石头里放下：挪到 ${box.at.map((v) => v.toFixed(2))}，一秒后 ${box.move}，不在石头里`)
  // 骑着时可以按 E（状态是 still）
  await stand(X, A[2] + 1)
  await t.eval(`const p = game.player.state.position; lb.carry([p.x, p.y, p.z], 0)`)
  await t.advance(0.3)
  r = await ia()
  t.expect(r.picked === 'test:a', `骑着（still）也能选中（${r.picked}）`)
  await t.call('carry', null)
  await t.advance(0.3)

  // ── 7. lb.act：太远就先传过去 ──
  const a = await t.call('act', 'test:b')
  acted = await t.eval(`return lb.acted.slice()`)
  r = await ia()
  t.expect(a.ok && acted[acted.length - 1] === 'test:b', `lb.act('test:b')：做了（传送 ${a.teleported}）`)

  await t.call('removeInteract', 'test:a')
  await t.call('removeInteract', 'test:b')
  s = await t.advance(0.4)
  r = await ia()
  p = await prompt()
  t.expect(r.picked === null && p.a < 0.5 && r.items.every((o) => !o.id.startsWith('test:')), `移除以后不再提示（${r.picked}）`)

  // ── 8. lookHint：站着时头转向那一点 ──
  console.log('— 看点')
  await stand(X, Z - 4, 0)
  // 头（关节 5）的朝向相对身体的偏航：模型面朝 -Z，所以看的方向是关节矩阵的 -Z
  const headYaw = `(() => {
    const M = game.camera.matrixWorld.constructor
    const m = game.player.joint(5, new M())
    const e = m.elements
    const fx = -e[8], fz = -e[10]
    let d = Math.atan2(-fx, -fz) - game.player.state.yaw
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    return d
  })()`
  const look = await t.eval(`
    const s = game.player.state
    const V = s.position.constructor
    // 右手边 3 米、低 1 米（朝北站着，右手是东）
    game.player.lookHint(new V(s.position.x + 3, s.position.y + 0.4, s.position.z))
    lb.advance(2)
    const right = ${headYaw}
    game.player.lookHint(null)
    lb.advance(2.5)
    return { right, back: ${headYaw} }`)
  t.expect(look.right < -0.7, `看向右手边：头转了 ${look.right.toFixed(2)} 弧度（右转为负）`)
  t.expect(Math.abs(look.back) < 0.8 && Math.abs(look.back) < Math.abs(look.right) - 0.3, `取消以后转回来（${look.back.toFixed(2)}）`)

  // ── 9. g.assets：等登记了的都落定；失败不卡；超时不卡 ──
  console.log('— 素材登记')
  const as = await t.page.evaluate(async () => {
    const a = window.__lb.game.assets
    const t0 = performance.now()
    a.track(new Promise((r) => setTimeout(r, 300)), 'test-300ms')
    a.track(Promise.reject(new Error('missing')), 'test-missing')
    const pend = a.pending.slice()
    await a.ready()
    const t1 = performance.now()
    a.track(new Promise(() => {}), 'test-never')
    await a.ready(600)
    const t2 = performance.now()
    return { pend, waited: t1 - t0, timeout: t2 - t1, left: a.pending.slice() }
  })
  t.expect(as.pend.includes('test-300ms') && as.waited >= 290 && as.waited < 1500, `ready() 等到 300 毫秒的那个落定（${as.waited.toFixed(0)} ms），失败的不卡`)
  t.expect(as.timeout >= 590 && as.timeout < 1500 && as.left.join() === 'test-never', `永远不回来的：超时 ${as.timeout.toFixed(0)} ms 后照样往下走（还在等 ${as.left.join()}）`)
}
