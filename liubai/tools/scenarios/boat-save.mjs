// 孤舟的存档（不开 harness：真的 localStorage、真的实时循环）：
//   1. 船停在苔岸边、人在岸上的存档 → 刷新 → 船在那里、人在岸上
//   2. 在船上（湖心）存的档 → 刷新 → 船还在湖心原处，人在离船最近的岸上（站在地上）
//   node tools/play.mjs tools/scenarios/boat-save.mjs
const KEY = 'liubai.save.v2' // 存档 v2 换了键（core/save.ts）；v1 的键只在没有 v2 时读一次
export default async function (t) {
  const page = t.page
  const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
  await t.open('t=0.4', { harness: false, ui: true })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(1500)

  const cases = [
    { name: '下了船', boat: { x: -115.6, z: -47.1, yaw: 1.43 }, pos: [-118.3, -0.2, -47.8] },
    { name: '在船上', boat: { x: -70, z: 15, yaw: 2.6, aboard: true }, pos: [-118, 0.3, 129] },
  ]
  for (const c of cases) {
    // 拿当前的存档做底子，只改船和人
    await t.eval(`
      const d = game.save.data
      d.introDone = true
      d.pos = ${JSON.stringify(c.pos)}
      d.boat = ${JSON.stringify(c.boat)}
      d.hints = ['boat1']
      game.save.commit()
      return true`)
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    t.expect(saved && saved.boat && saved.boat.x === c.boat.x, `${c.name}：存档写进去了`)
    await page.reload({ waitUntil: 'load' })
    await ready()
    // 刚读回来时船的样子（之后空船会慢慢横过来：靠岸时顺着岸，湖心横着风）
    const b0 = await t.eval(`const b = game.boat; return [b.pos.x, b.pos.z, b.yaw]`)
    await page.waitForTimeout(1500)
    await page.keyboard.press('KeyX')
    await page.waitForTimeout(9000)
    const st = await t.eval(`
      const b = game.boat, s = game.player.state, p = s.position
      return { flow: lb.flow.phase, b: [b.pos.x, b.pos.z, b.yaw], mode: b.mode, move: s.move, p: [p.x, p.y, p.z],
        wd: s.waterDepth, d: Math.hypot(p.x - b.pos.x, p.z - b.pos.z), save: game.save.data.boat }`)
    console.log(`  ${c.name}：船 (${st.b.map((v) => v.toFixed(2))})，人 ${st.move} 在 (${st.p.map((v) => v.toFixed(1))})，离船 ${st.d.toFixed(1)} 米，存档 ${JSON.stringify(st.save)}`)
    t.expect(st.flow === 'play', `${c.name}：回到画里（${st.flow}）`)
    t.expect(Math.abs(b0[0] - c.boat.x) < 0.3 && Math.abs(b0[1] - c.boat.z) < 0.3 && Math.abs(b0[2] - c.boat.yaw) < 0.08, `${c.name}：读回来船在存档的地方、朝向也对（${b0.map((v) => v.toFixed(2))}）`)
    t.expect(Math.hypot(st.b[0] - c.boat.x, st.b[1] - c.boat.z) < 1.5, `${c.name}：十来秒后船还在那儿（只是慢慢横过来）`)
    t.expect(st.mode === 'empty' && st.move === 'ground', `${c.name}：人在岸上，站在地上（${st.move}）`)
    if (c.boat.aboard) t.expect(st.d < 80 && !st.save.aboard, `${c.name}：人放到离船最近的岸上（${st.d.toFixed(1)} 米）`)
  }
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
}
