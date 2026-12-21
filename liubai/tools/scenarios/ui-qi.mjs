// 气：不同气量下那一笔的样子（满、七成、四成、一成、力竭、长了两截之后、夜里）。
//   node tools/play.mjs tools/scenarios/ui-qi.mjs [--size 2560x1440]
export default async function (t, args = {}) {
  await t.open('t=0.4&pos=0,206', { ui: true })
  await t.advance(0.5)
  await t.call('freeze', true)
  const vp = t.page.viewportSize()
  const clip = { x: vp.width * 0.25, y: vp.height * 0.86, width: vp.width * 0.5, height: vp.height * 0.13 }
  const cases = [
    ['q100', { stamina: 99, staminaMax: 100, exhausted: false }],
    ['q70', { stamina: 70, staminaMax: 100, exhausted: false }],
    ['q40', { stamina: 40, staminaMax: 100, exhausted: false }],
    ['q12', { stamina: 12, staminaMax: 100, exhausted: false }],
    ['qex', { stamina: 3, staminaMax: 100, exhausted: true }],
    ['q140', { stamina: 120, staminaMax: 140, exhausted: false }],
    ['q200', { stamina: 50, staminaMax: 200, exhausted: false }],
  ]
  for (const [name, p] of cases) {
    await t.call('pose', p)
    await t.advance(0.6)
    await t.page.screenshot({ path: `.shots/qi-${name}.png`, clip })
    if (args.tight) await t.page.screenshot({ path: `.shots/qi-${name}-tight.png`, clip: { x: vp.width * 0.33, y: vp.height * 0.905, width: vp.width * 0.3, height: vp.height * 0.06 } })
  }
  await t.eval(`lb.setTime(0.95)`)
  await t.call('pose', { stamina: 55, staminaMax: 140, exhausted: false })
  await t.advance(0.6)
  await t.page.screenshot({ path: `.shots/qi-night.png`, clip })
  await t.eval(`lb.grant('gold')`)
  await t.advance(0.3)
  await t.page.screenshot({ path: `.shots/qi-night-gold.png`, clip })
}
