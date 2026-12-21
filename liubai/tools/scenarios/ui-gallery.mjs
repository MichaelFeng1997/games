// 界面小字在各种底子上的样子：白天/夜里、空绢/满色。拍几张合照用来看清不清楚。
//   node tools/play.mjs tools/scenarios/ui-gallery.mjs --case day|night|color [--size 2560x1440]
export default async function (t, args = {}) {
  const c = String(args.case || 'day')
  const tod = c === 'night' ? '0.93' : '0.40'
  const pig = c === 'day' ? '' : 'green,ochre,blue,gold'
  await t.open(`t=${tod}${pig ? `&pig=${pig}` : ''}`, { ui: true })
  await t.eval(`game.env.timeScale = 0`)
  await t.advance(0.4)
  // 站到丹岩旁：研色提示；气用掉一些；顺路认出瀑布那边的地方
  await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === 'red')
    lb.teleport(s.pos.x + 1.5, s.pos.z + 1.2, undefined, Math.atan2(1.5, 1.2) + 0.5)
  `)
  await t.advance(1.0)
  await t.eval(`game.player.state.stamina = game.player.state.staminaMax * 0.55`)
  await t.advance(0.25)
  // 一句提示
  await t.eval(`game.ui.hints.request?.('sprint')`)
  await t.advance(2.6)
  const vis = await t.eval(`return { prompt: +getComputedStyle(document.querySelector('.lb-prompt')).opacity, place: document.querySelector('.lb-place')?.textContent ?? '' }`)
  t.expect(vis.prompt > 0.5, `研色提示可见（${vis.prompt}）`)
  await t.shot(`gallery-${c}`)
}
