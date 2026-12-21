// 卷首：标题 → 按键 → 展卷 → 开场三句 → 交还控制、game:start、introDone。
//   node tools/play.mjs tools/scenarios/flow-intro.mjs [--shots 1] [--skip 1]
export default async function (t, args = {}) {
  await t.open('t=0.36&flow=title', { ui: true })
  await t.eval(`game.events.on('game:start', () => (window.__started = game.time))`)
  let s = await t.advance(0.2)
  let st = await t.eval(`return { flow: lb.flow, ctl: game.player.state.control, title: game.ui.title.visible }`)
  t.expect(st.flow.phase === 'title' && st.title, `标题出现（${st.flow.phase}）`)
  t.expect(!st.ctl, '标题时不能控制')
  s = await t.advance(5.5)
  if (args.shots) await t.shot('intro-title')
  await t.call('hold', 'jump', true)
  await t.advance(0.05)
  await t.call('hold', 'jump', false)
  st = await t.eval(`return lb.flow`)
  t.expect(st.phase === 'scene' && st.scene === 'intro', `按键后开场（${st.phase}/${st.scene}）`)
  if (args.skip) {
    await t.advance(4)
    await t.call('hold', 'interact', true)
    await t.advance(0.6)
    if (args.shots) await t.shot('intro-skipping')
    await t.advance(1.0)
    await t.call('hold', 'interact', false)
    await t.advance(2)
  } else {
    const beats = [0.9, 1.9, 2.9, 6.5, 12.0, 16.5, 19.0, 20.2, 23.5, 28.5, 32]
    let at = 0.05
    for (const b of beats) {
      await t.advance(b - at)
      at = b
      if (args.shots) await t.shot(`intro-${String(b).replace('.', '_')}`)
    }
  }
  st = await t.eval(`return { flow: lb.flow, ctl: game.player.state.control, started: window.__started ?? null, introDone: game.save.data.introDone, title: game.ui.title.visible }`)
  t.expect(st.flow.phase === 'play', `回到游走（${st.flow.phase}）`)
  t.expect(st.ctl, '交还控制')
  t.expect(st.started !== null, 'game:start 发出')
  t.expect(st.introDone, 'introDone')
  t.expect(!st.title, '标题已收起')
  await t.call('move', 0, 1)
  s = await t.advance(1.5)
  await t.call('move', 0, 0)
  t.expect(Math.hypot(s.vel[0], s.vel[2]) > 1, '能走')
}
