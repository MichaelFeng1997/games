// 坐看：七处坐（原有五处 + 稿院画室、砚堂），每处检查提示、坐下、时辰加快、起身交还；钤印只在第一次；研色、结尾的过场里坐不了；时段事件照发。
//   node tools/play.mjs tools/scenarios/flow-seat.mjs [--shots 1] [--seats huxin,guanpu] [--long 1]
// --long 1：在湖心亭多坐一会儿（40 秒，平时 22 秒），看时辰一路走过黄昏、入夜、天明。
export default async function (t, args = {}) {
  await t.open('t=0.4', { ui: true })
  await t.advance(0.5)
  const list = await t.eval(`return lb.seats.list()`)
  // 稿院加了画室、砚堂两处坐：5 → 7
  t.expect(list.length === 7, `七处坐（${list.map((s) => s.id).join(' ')}）`)
  const want = args.seats ? String(args.seats).split(',') : list.map((s) => s.id)
  await t.eval(`
    window.__ev = { sit: [], stand: [], phase: [], act: [] }
    game.events.on('seat:sit', (e) => window.__ev.sit.push([e.id, +game.time.toFixed(2)]))
    game.events.on('seat:stand', (e) => window.__ev.stand.push([e.id, +game.time.toFixed(2)]))
    game.events.on('env:phase', (e) => window.__ev.phase.push(e.phase))
    return 1`)

  // 当前提示的是哪一件
  const picked = async () => (await t.call('interact')).picked
  const camAt = () => t.eval(`return game.camera.position.toArray()`)

  for (const id of want) {
    const s = list.find((x) => x.id === id)
    console.log(`— ${id}`)
    const sid = `seat:${id}`
    // 一、提示：离坐处 4 米外没有；走到跟前才有；跳起来时没有
    const dx = s.stand[0] - s.seat[0]
    const dz = s.stand[2] - s.seat[2]
    const l = Math.hypot(dx, dz) || 1
    const far = [s.seat[0] + (dx / l) * 4.2, s.seat[2] + (dz / l) * 4.2]
    await t.eval(`lb.teleport(${far[0]}, ${far[1]}, undefined, ${s.yaw}); lb.setTimeScale(1); lb.setTime(0.4)`)
    await t.advance(0.6)
    const p0 = await picked()
    t.expect(p0 !== sid, `${id}：4 米外不提示（${p0}）`)
    await t.eval(`lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw})`)
    await t.advance(0.5)
    const p1 = await picked()
    t.expect(p1 === sid, `${id}：够得着时提示「坐」（${p1}）`)
    const lbl = await t.eval(`return document.querySelector('.lb-prompt-verb')?.textContent`)
    t.expect(lbl === '坐', `${id}：提示的字是「坐」（${lbl}）`)
    await t.call('hold', 'jump', true)
    await t.advance(0.12)
    await t.call('hold', 'jump', false)
    const pAir = await t.eval(`return { p: lb.interact().picked, g: game.player.state.grounded }`)
    t.expect(!pAir.g ? pAir.p === null : true, `${id}：跳起来时不提示（${pAir.p}，着地 ${pAir.g}）`)
    await t.advance(1.4)
    // 回到坐处旁边站稳
    await t.eval(`lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw})`)
    await t.advance(0.5)
    t.expect((await picked()) === sid, `${id}：落地后又提示`)

    // 二、坐下：E；2.5 秒内镜头停稳、人在坐面上
    const sealsBefore = await t.eval(`return (game.save.data.seats || []).slice()`)
    const first = !sealsBefore.includes(id)
    await t.call('hold', 'interact', true)
    await t.advance(1 / 60)
    await t.call('hold', 'interact', false)
    let st = await t.eval(`return { seated: lb.seats.seated, ctl: game.player.state.control, cine: game.ui.cinematic, busy: game.interact.busy, p: lb.interact().picked }`)
    t.expect(st.seated === id && !st.ctl && st.cine && st.busy, `${id}：按 E 坐下（交出控制、过场）`)
    t.expect(st.p === null, `${id}：坐着时没有提示`)
    await t.advance(2.5)
    const c1 = await camAt()
    await t.advance(0.2)
    const c2 = await camAt()
    const settle = Math.hypot(c2[0] - c1[0], c2[1] - c1[1], c2[2] - c1[2])
    t.expect(settle < 0.02, `${id}：2.5 秒内镜头停稳（之后 0.2 秒移动 ${settle.toFixed(3)} 米）`)
    st = await t.eval(`const p = game.player.state.position; return { pos: p.toArray(), carrying: game.player.carrying, move: game.player.state.move }`)
    const dSeat = Math.hypot(st.pos[0] - s.seat[0], st.pos[1] - s.seat[1], st.pos[2] - s.seat[2])
    t.expect(st.carrying && dSeat < 0.05, `${id}：人在坐面上（差 ${dSeat.toFixed(3)} 米，${st.move}）`)

    // 三、时辰加快到 ×24；钤印（只第一次）
    await t.advance(6)
    st = await t.eval(`const seal = document.querySelector('.lb-mount-seal:not(.lb-mount-seal-ghost)'); return { scale: game.env.timeScale, seats: (game.save.data.seats || []).slice(), seal: seal ? +seal.style.opacity : -1, mount: game.ui.mount.closed }`)
    t.expect(Math.abs(st.scale - 24) < 0.01, `${id}：时辰走到 ×${st.scale.toFixed(2)}`)
    t.expect(st.mount, `${id}：裱好了`)
    if (first) t.expect(st.seats.filter((x) => x === id).length === 1 && st.seal > 0.9, `${id}：第一次坐，钤印（存档 ${st.seats.join(',')}；印 ${st.seal}）`)
    else t.expect(st.seats.filter((x) => x === id).length === 1 && st.seal <= 0.01, `${id}：再坐，不再钤印（印 ${st.seal}）`)
    if (args.shots) await t.shot(`seat-${id}`)

    // 四、起身（观瀑推摇杆走开；别处原地起身：跳 / C / E 轮着来，免得走下崖沿、亭基，镜头跟着人掉下去）；
    //    1.5 秒内交还控制；镜头一路缓回去，不跳；时辰回到原来的流速（一点不差）
    const how = id === 'guanpu' ? 'move' : ['jump', 'drop', 'interact'][want.indexOf(id) % 3]
    if (how === 'move') await t.call('move', 0, 1)
    else await t.call('hold', how, true)
    const cams = []
    let back = -1
    for (let i = 0; i < 240; i++) {
      await t.advance(1 / 60)
      if (i === 2 && how !== 'move') await t.call('hold', how, false)
      cams.push(await camAt())
      if (back < 0 && (await t.eval(`return game.player.state.control`))) back = (i + 1) / 60
    }
    await t.call('move', 0, 0)
    t.expect(back > 0 && back <= 1.5, `${id}：${back.toFixed(2)} 秒交还控制（${how}）`)
    let maxStep = 0
    let maxJerk = 0
    for (let i = 1; i < cams.length; i++) {
      const d = Math.hypot(cams[i][0] - cams[i - 1][0], cams[i][1] - cams[i - 1][1], cams[i][2] - cams[i - 1][2])
      maxStep = Math.max(maxStep, d)
      if (i > 1) {
        const d0 = Math.hypot(cams[i - 1][0] - cams[i - 2][0], cams[i - 1][1] - cams[i - 2][1], cams[i - 1][2] - cams[i - 2][2])
        maxJerk = Math.max(maxJerk, Math.abs(d - d0))
      }
    }
    t.expect(maxStep < 0.9 && maxJerk < 0.12, `${id}：镜头缓回旅人身后（每帧最多 ${maxStep.toFixed(2)} 米，帧间变化最多 ${maxJerk.toFixed(3)}）`)
    st = await t.eval(`return { scale: game.env.timeScale, seated: lb.seats.seated, carrying: game.player.carrying, cine: game.ui.cinematic, mount: game.ui.mount.visible }`)
    t.expect(st.scale === 1, `${id}：时辰回到 ×${st.scale}`)
    t.expect(!st.seated && !st.carrying && !st.cine && !st.mount, `${id}：站起来了，裱料收了`)
  }

  // 五、再坐一次第一处：不再钤印（上面循环里第二次坐的检查只在重复时跑）
  {
    const s = list.find((x) => x.id === want[0])
    await t.eval(`lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw})`)
    await t.advance(0.5)
    await t.call('hold', 'interact', true)
    await t.advance(1 / 60)
    await t.call('hold', 'interact', false)
    await t.advance(9)
    const st = await t.eval(`const seal = document.querySelector('.lb-mount-seal:not(.lb-mount-seal-ghost)'); return { seats: game.save.data.seats.slice(), seal: +seal.style.opacity, seated: lb.seats.seated }`)
    t.expect(st.seated === s.id && st.seal <= 0.01 && st.seats.filter((x) => x === s.id).length === 1, `再坐${s.id}：不再钤印（印 ${st.seal}）`)
    // 起身用 E
    await t.call('hold', 'interact', true)
    await t.advance(1 / 60)
    await t.call('hold', 'interact', false)
    await t.advance(1.6)
    const back = await t.eval(`return { ctl: game.player.state.control, scale: game.env.timeScale, seated: lb.seats.seated }`)
    t.expect(back.ctl && !back.seated, `再按 E 起身（时辰 ×${back.scale.toFixed(2)}，正回到 1）`)
    await t.advance(1)
  }

  // 六、研色时坐不了：在苔岸研色，过场里去按坐处
  {
    const before = await t.eval(`return (game.save.data.seats || []).length`)
    await t.eval(`
      const s = game.world.layout.pigments.find((p) => p.id === 'green')
      lb.teleport(s.pos.x + 1.5, s.pos.z + 0.5)`)
    await t.advance(0.8)
    await t.call('hold', 'interact', true)
    await t.advance(1 / 60)
    await t.call('hold', 'interact', false)
    await t.advance(1)
    const r = await t.eval(`
      const it = game.interact.list().find((i) => i.id === 'seat:huxin')
      it.act()
      return { scene: lb.flow.scene }`)
    await t.advance(0.5)
    const st = await t.eval(`return { seated: lb.seats.seated, scene: lb.flow.scene, seats: (game.save.data.seats || []).length, scale: game.env.timeScale }`)
    t.expect(r.scene === 'ceremony' && st.seated === '' && st.seats === before, `研色时坐不了（过场 ${st.scene}，坐着：${st.seated || '没有'}）`)
    await t.advance(12)
  }

  // 七、时段事件：坐着时辰飞快，黄昏、入夜照样一个个发出来
  {
    const s = list.find((x) => x.id === 'huxin')
    await t.eval(`window.__ev.phase = []; lb.setTime(0.66); lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw})`)
    await t.advance(0.5)
    await t.call('act', 'seat:huxin')
    const dur = args.long ? 40 : 22
    for (let k = 0; k < dur; k += 2) {
      await t.advance(2)
      if (args.shots && k % 6 === 0) await t.shot(`seat-lapse-${k}`)
    }
    const st = await t.eval(`return { phases: window.__ev.phase.slice(), tod: game.env.timeOfDay, lines: document.querySelectorAll('.lb-mount-col').length }`)
    t.expect(st.phases.includes('dusk') && st.phases.includes('night'), `时辰加快时照发时段事件（${st.phases.join(' → ')}，到 ${st.tod.toFixed(3)}）`)
    t.expect(st.lines >= 2, `湖心亭入夜，添了一行（共 ${st.lines} 行）`)
    await t.call('hold', 'drop', true)
    await t.advance(1 / 60)
    await t.call('hold', 'drop', false)
    await t.advance(2)
    const back = await t.eval(`return { ctl: game.player.state.control, scale: game.env.timeScale }`)
    t.expect(back.ctl && back.scale === 1, `C 起身，时辰回到 ×${back.scale}`)
  }

  const ev = await t.eval(`return window.__ev`)
  t.expect(ev.sit.length === ev.stand.length && ev.sit.length >= want.length + 1, `seat:sit ${ev.sit.length} 次、seat:stand ${ev.stand.length} 次`)

  // 八、结尾里也坐不了：研最后一色（泥金），收尾的过场走到一半时去按坐处
  {
    await t.open('t=0.36&pig=green,ochre,blue,red', { ui: true })
    await t.eval(`
      game.save.data.seats = []
      const s = game.world.layout.pigments.find((p) => p.id === 'gold')
      const dx = game.world.layout.spawn.pos.x - s.pos.x, dz = game.world.layout.spawn.pos.z - s.pos.z
      const l = Math.hypot(dx, dz) || 1
      lb.teleport(s.pos.x + dx / l * 1.8, s.pos.z + dz / l * 1.8, undefined, Math.atan2(dx, dz))`)
    await t.advance(1.2)
    await t.call('hold', 'interact', true)
    await t.advance(0.1)
    await t.call('hold', 'interact', false)
    await t.advance(20)
    await t.eval(`game.interact.list().find((i) => i.id === 'seat:qingtian').act(); return 1`)
    await t.advance(0.5)
    const st = await t.eval(`return { seated: lb.seats.seated, scene: lb.flow.scene, seats: (game.save.data.seats || []).length, scale: game.env.timeScale }`)
    t.expect(st.scene === 'ending' && st.seated === '' && st.seats === 0, `结尾时坐不了，也不钤印（过场 ${st.scene}，坐着：${st.seated || '没有'}）`)
  }
}
