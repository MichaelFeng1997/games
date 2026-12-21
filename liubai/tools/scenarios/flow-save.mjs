// 真存档（不开 harness，真的 localStorage、真的实时循环）：
//   干净开局 → 标题 → 按键 → 按住空格略过开场 → 走几秒 → 等自动存档 → 刷新页面 → 标题 → 按键 → 回到刚才的地方。
//   node tools/play.mjs tools/scenarios/flow-save.mjs [--shots 1]
const KEY = 'liubai.save.v2' // 存档 v2 换了键（core/save.ts）；v1 的键只在没有 v2 时读一次
export default async function (t, args = {}) {
  const page = t.page
  const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
  await t.open('t=0.36', { harness: false, ui: true })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(1800)
  let st = await t.eval(`return { phase: lb.flow.phase, title: game.ui.title.visible }`)
  t.expect(st.phase === 'title' && st.title, `干净开局是标题（${st.phase}）`)
  if (args.shots) await page.screenshot({ path: '.shots/save-title.png' })
  await page.keyboard.press('KeyX')
  await page.waitForTimeout(4600)
  st = await t.eval(`return lb.flow`)
  t.expect(st.phase === 'scene' && st.scene === 'intro', `开场（${st.phase}/${st.scene}）`)
  // 按住空格略过
  await page.keyboard.down('Space')
  await page.waitForTimeout(2200)
  await page.keyboard.up('Space')
  await page.waitForTimeout(2600)
  st = await t.eval(`return { flow: lb.flow, ctl: game.player.state.control, intro: game.save.data.introDone }`)
  t.expect(st.flow.phase === 'play' && st.ctl, `略过之后能走（${st.flow.phase}）`)
  t.expect(st.intro, 'introDone')
  // 走一段
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(4500)
  await page.keyboard.up('KeyW')
  await page.waitForTimeout(11500)
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
  t.expect(saved && saved.pos, `自动存档写了位置（${saved && JSON.stringify(saved.pos)}）`)
  t.expect(saved && saved.trail.length >= 4, `写了行迹（${saved && saved.trail.length / 2} 个点）`)
  t.expect(saved && saved.introDone, '存档里 introDone')
  const live = await t.eval(`const p = game.player.state.position; return [p.x, p.y, p.z]`)
  // 刷新
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(1500)
  st = await t.eval(`return { phase: lb.flow.phase, title: game.ui.title.visible }`)
  t.expect(st.phase === 'title', `回来也先是标题（${st.phase}）`)
  if (args.shots) await page.screenshot({ path: '.shots/save-return-title.png' })
  await page.keyboard.press('KeyX')
  await page.waitForTimeout(9000)
  st = await t.eval(`const p = game.player.state.position; return { flow: lb.flow, ctl: game.player.state.control, pos: [p.x, p.y, p.z] }`)
  t.expect(st.flow.phase === 'play' && st.ctl, `直接回到画里（${st.flow.phase}/${st.flow.scene}）`)
  const d = Math.hypot(st.pos[0] - saved.pos[0], st.pos[2] - saved.pos[2])
  t.expect(d < 2, `在存档的位置（差 ${d.toFixed(2)} 米；存档时人在 ${live.map((v) => v.toFixed(1))}）`)
  if (args.shots) await page.screenshot({ path: '.shots/save-resumed.png' })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
}
