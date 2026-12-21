// 走一段，数一数游戏发来的事件与声音（看动作模块到底发了什么，声音会不会过密）
//   LB_URL=… node tools/play.mjs tools/scenarios/audio-walk.mjs
export default async function (t) {
  await t.open('t=0.3&weather=clear')
  await t.eval(`
    window.__evlog = {}
    const names = ['player:jump','player:land','player:step','player:state','player:exhausted','climb:grab','glide:open','water:enter','water:exit','pigment:near','env:phase','game:start','edge:near']
    for (const n of names) game.events.on(n, (e) => { window.__evlog[n] = (window.__evlog[n] || 0) + 1; if (n === 'player:state') { const k = e.from + '>' + e.to; window.__evlog[k] = (window.__evlog[k] || 0) + 1 } })
    game.audio.unlock()`)
  await t.page.waitForTimeout(1500)
  await t.call('move', 0, 1)
  const r = await t.eval(`
    const a = game.audio
    const pools = () => a.engine.mx.poolStats()
    const p0 = pools()
    await new Promise((res) => { let k = 0; const id = setInterval(() => { lb.advance(1 / 30, 30); if (++k >= 90) { clearInterval(id); res() } }, 33) })
    const p1 = pools()
    const d = {}
    for (const b of Object.keys(p1)) d[b] = p1[b].created - p0[b].created
    return { created: d, events: window.__evlog, scene: { speed: a.engine.scene.speed, move: a.engine.scene.move, grounded: a.engine.scene.grounded, surface: a.engine.scene.surface, shore: a.engine.scene.shore, altitude: a.engine.scene.altitude, forest: a.engine.scene.forest } }`)
  console.log(JSON.stringify(r, null, 1))
  t.expect(r.created.sfx < 40, `走三秒，音效池新发声 ${r.created.sfx} 个（每秒三四步、每步一两层）`)
}
