// 旅人带起来的笔触：滑翔俯冲时伞边的风线、草地冲刺踢起的草叶、陡坡滑落的土气。
//   LB_URL=… node tools/play.mjs tools/scenarios/env-trail.mjs
const OUT = new URL('../../.shots/env/', import.meta.url).pathname

export default async function (t) {
  // ── 高空撑伞俯冲 ──
  await t.open('pos=-40,280,40&t=0.4&pig=all')
  await t.eval(`lb.hold('jump', true); return 1`)
  await t.advance(0.1)
  await t.eval(`lb.hold('jump', false); lb.move(0, 1); return 1`)
  await t.advance(1.5)
  await t.eval(`lb.hold('sprint', true); return 1`)
  await t.advance(2.5)
  const g = await t.eval(`const s = game.player.state; return { move: s.move, v: s.velocity.length().toFixed(1), glide: s.glide }`)
  console.log('glide', JSON.stringify(g))
  await t.shot(OUT + 'trail-glide.png')
  await t.eval(`lb.hold('sprint', false); lb.move(0, 0); return 1`)

  // ── 草地冲刺 ──
  await t.open('pos=-20,212&t=0.4&pig=all')
  await t.eval(`lb.move(-1, 0.2); lb.hold('sprint', true); return 1`)
  const surf = []
  for (let i = 0; i < 6; i++) {
    await t.advance(0.4)
    surf.push(await t.eval(`return game.player.state.surface`))
  }
  console.log('surfaces', surf.join(' '))
  const s2 = await t.eval(`const s = game.player.state; return { move: s.move, surface: s.surface, sprint: s.sprinting, v: s.speed.toFixed(1) }`)
  console.log('sprint', JSON.stringify(s2))
  await t.shot(OUT + 'trail-sprint.png')
  await t.eval(`lb.hold('sprint', false); lb.move(0, 0); return 1`)
}
