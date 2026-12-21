// 软失败与提示：
//   1. 一开始出“行走”的提示，走起来就收；存进 save.hints。
//   2. 湖中心力竭 → 淡到绢色 → 送回岸边，中间一句“一口气没接上。”
//   3. 走到画的边上 → “此处尚未落笔。”（只说一次）
//   node tools/play.mjs tools/scenarios/ui-soft.mjs [--shots 1]
export default async function (t, args = {}) {
  await t.open('t=0.36', { ui: true })
  const hintText = () => t.eval(`const h = document.querySelector('.lb-hint'); return { text: h?.textContent ?? '', op: +(h ? getComputedStyle(h).opacity : 0) }`)
  await t.advance(2.6)
  let h = await hintText()
  t.expect(h.text.includes('行走') && h.op > 0.5, `出现行走提示（${h.text}，${h.op}）`)
  if (args.shots) await t.shot('soft-hint')
  await t.call('move', 0, 1)
  await t.advance(3)
  await t.call('move', 0, 0)
  await t.advance(2)
  h = await hintText()
  const hs = await t.eval(`return game.save.data.hints ?? []`)
  t.expect(hs.includes('move'), `走起来以后记下学会了（${hs.join(',')}）`)
  t.expect(h.op < 0.2 || !h.text.includes('行走'), `行走提示收起（${h.text}，${h.op}）`)

  // —— 力竭 ——
  await t.eval(`
    window.__resp = null
    game.events.on('player:respawn', () => (window.__resp = game.time))
    lb.teleport(-30, -10, 1.0, 0)`)
  await t.advance(0.6)
  await t.eval(`game.player.state.stamina = 0.5`)
  // 游起来才费气
  await t.call('move', 0, 1)
  let resp = null
  for (let i = 0; i < 40 && resp === null; i++) {
    await t.advance(0.5)
    resp = await t.eval(`return window.__resp`)
  }
  await t.call('move', 0, 0)
  t.expect(resp !== null, '力竭后被送回岸边')
  await t.advance(2.2)
  const w = await t.eval(`const e = document.querySelector('.lb-whisper.lb-center'); return { text: e?.textContent ?? '', op: +getComputedStyle(e).opacity }`)
  t.expect(w.text.includes('一口气没接上') && w.op > 0.3, `说了一句（${w.text}，${w.op.toFixed(2)}）`)
  if (args.shots) await t.shot('soft-respawn')
  await t.advance(4)
  const fadeOp = await t.eval(`return +getComputedStyle(document.querySelector('.lb-fade')).opacity`)
  t.expect(fadeOp < 0.05, `绢色退去（${fadeOp}）`)
  const ctl = await t.eval(`return game.player.state.control`)
  t.expect(ctl, '能控制')

  // —— 画的边上 ——
  await t.eval(`lb.teleport(0, 412, undefined, Math.PI)`)
  await t.advance(0.4)
  await t.call('move', 0, 1)
  let toast = ''
  for (let i = 0; i < 16 && !toast.includes('尚未落笔'); i++) {
    await t.advance(0.4)
    toast = await t.eval(`return [...document.querySelectorAll('.lb-whisper')].map((e) => +getComputedStyle(e).opacity > 0.05 ? e.textContent : '').join('|')`)
  }
  await t.call('move', 0, 0)
  t.expect(toast.includes('此处尚未落笔'), `边上的话（${toast}）`)
  if (args.shots) {
    await t.advance(1)
    await t.shot('soft-edge')
  }
}
