// 结尾：已有四种颜料，在峰顶研泥金 → 入夜、金线、题字、小卡 → 交还控制，endingDone。
//   node tools/play.mjs tools/scenarios/flow-ending.mjs [--shots 1] [--last gold] [--t 0.36] [--press 20]
// 落款：不给 --press 时检查第 32.2 秒自己落印；给了就在那一秒按一下 E，检查印立刻落下。
export default async function (t, args = {}) {
  const last = String(args.last || 'gold')
  const others = ['green', 'ochre', 'blue', 'red', 'gold'].filter((p) => p !== last)
  await t.open(`t=${args.t || '0.36'}&pig=${others.join(',')}`, { ui: true })
  await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === '${last}')
    const dx = game.world.layout.spawn.pos.x - s.pos.x, dz = game.world.layout.spawn.pos.z - s.pos.z
    const l = Math.hypot(dx, dz) || 1
    lb.teleport(s.pos.x + dx / l * 1.8, s.pos.z + dz / l * 1.8, undefined, Math.atan2(dx, dz))`)
  let s = await t.advance(1.2)
  t.expect(s.grounded, '站在矿点旁')
  const ending = []
  await t.eval(`game.events.on('game:ending', () => (window.__ended = game.time))`)
  await t.call('hold', 'interact', true)
  await t.advance(0.1)
  await t.call('hold', 'interact', false)
  const beats = (args.beats ? String(args.beats).split(',').map(Number) : [2, 5, 9, 13, 17, 21, 26, 31, 37, 41.5])
  // 落款：第 22.2 秒起等人按；不按 E 时第 32.2 秒自己落下（--press 秒：在那一刻按一下 E，应当立刻落下）
  const press = args.press !== undefined ? Number(args.press) : -1
  const stampState = () => t.eval(`const e = document.querySelector('.lb-end-spot .lb-end-seal:not(.lb-end-ghost)'); return { stamped: game.ui.endCardStamped, seal: e ? +getComputedStyle(e).opacity : -1, card: +(document.querySelector('.lb-end')?.style.opacity || 0) }`)
  let at = 0.1
  for (const b of beats) {
    if (press >= 0 && press > at && press <= b) {
      s = await t.advance(press - at)
      at = press
      const before = await stampState()
      t.expect(!before.stamped, `落款：按 E 之前没有印（第 ${press} 秒）`)
      await t.call('hold', 'interact', true)
      await t.advance(1 / 60)
      await t.call('hold', 'interact', false)
      at += 1 / 60
      const after = await stampState()
      t.expect(after.stamped, '落款：按 E，印立刻落下')
      await t.advance(0.3)
      at += 0.3
      const shown = await stampState()
      t.expect(shown.seal > 0.9, `落款：卡上有“留白”这方印（不透明度 ${shown.seal.toFixed(2)}）`)
      if (args.shots) await t.shot(`end-${last}-pressed`)
    }
    if (press < 0 && b === 37) {
      const pre = await stampState()
      t.expect(!pre.stamped && pre.card > 0.5, `落款：第 ${at} 秒卡在、印还等着`)
    }
    s = await t.advance(b - at)
    at = b
    if (press < 0 && b === 37) {
      const st = await stampState()
      t.expect(st.stamped && st.seal > 0.9, `落款：不按也会落下（第 32.2 秒），卡上有“留白”（不透明度 ${st.seal.toFixed(2)}）`)
    }
    if (args.shots) await t.shot(`end-${last}-${String(b).replace('.', '_')}`)
  }
  const st = await t.eval(`return { ended: window.__ended ?? null, ctl: game.player.state.control, done: game.save.data.endingDone, night: game.env.night, tod: game.env.timeOfDay, scale: game.env.timeScale, flow: lb.flow }`)
  t.expect(st.ended !== null, 'game:ending 发出')
  t.expect(st.ctl, '控制交还')
  t.expect(st.done, 'endingDone 记下')
  t.expect(st.night > 0.8, `入夜（night ${st.night.toFixed(2)}，t ${st.tod.toFixed(3)}）`)
  t.expect(st.scale === 1, `时间流速恢复（${st.scale}）`)
  t.expect(st.flow.phase === 'play', `回到游走（${st.flow.phase}）`)
  t.expect(s.pigments.length === 5, '五色俱全')
}
