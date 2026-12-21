// 提笔：卷首的笔山上搁着一支笔。走近（2.4 米内、站在地上、有控制、不在过场里）才提示「提笔」；
// 按 E：跪下、提笔、掖进腰带、滴一滴墨；镜头升起看湖那边，所有炭稿亮一下，题「笔还是湿的。」，再落回来。
// ≤ 5 秒交还控制，镜头不跳；save.brush = true。按住可以略过。老存档（introDone、没有 brush）悄悄给笔，不演。
//   node tools/play.mjs tools/scenarios/strokes-brush.mjs [--shots 1]
const KEY = 'liubai.save.v2' // 存档 v2 换了键（core/save.ts）；v1 的键只在没有 v2 时读一次
const REST = [2.9, 203.5]

export default async function (t, args = {}) {
  const shots = !!args.shots
  await t.open('t=0.36', { ui: true })
  await t.advance(0.5)
  await t.eval(`lb.strokes.giveBrush(false); return 1`)
  const ia = () => t.call('interact')
  const prompt = () => t.eval(`const p = document.querySelector('.lb-prompt'); return { a: Number(p.style.opacity), text: p.textContent }`)
  const tap = async (b, hold = 0.05) => {
    await t.call('hold', b, true)
    await t.advance(hold)
    await t.call('hold', b, false)
    await t.advance(0.05)
  }
  /** 站在笔山南边 d 米处，面朝它 */
  const stand = async (d) => {
    await t.call('move', 0, 0)
    await t.eval(`lb.teleport(${REST[0]}, ${REST[1] + d}, undefined, 0)`)
    return t.advance(0.6)
  }

  if (shots) {
    await stand(4.5)
    await t.call('setCam', 0.35, -0.12, 6.5)
    await t.advance(1)
    await t.shot('brush-before')
  }

  // ── 提示的条件 ──
  await stand(3.0)
  let r = await ia()
  t.expect(r.picked !== 'brush', `离笔 3 米：不提示（${r.picked}）`)
  await stand(2.0)
  r = await ia()
  let p = await prompt()
  t.expect(r.picked === 'brush' && p.text.includes('提笔') && p.a > 0.5, `离笔 2 米：提示「${p.text}」（${r.picked}）`)
  // 腾空时不提示
  await t.eval(`lb.teleport(${REST[0]}, ${REST[1] + 2}, game.world.heightAt(${REST[0]}, ${REST[1] + 2}) + 3, 0); return 1`)
  await t.advance(0.15)
  r = await ia()
  const air = await t.eval(`return game.player.state.move`)
  t.expect(air === 'air' && r.picked !== 'brush', `空中不提示（${air}，${r.picked}）`)
  // 没有控制时不提示
  await stand(2.0)
  await t.eval(`game.player.setControl(false)`)
  await t.advance(0.2)
  r = await ia()
  t.expect(r.picked !== 'brush', `没有控制不提示（${r.picked}）`)
  await t.eval(`game.player.setControl(true)`)
  // 过场里不提示
  await t.eval(`let tt = 0; window.__p = game.interact.play({ name: 'test-cine', skippable: false, update(dt) { tt += dt; return tt > 1 }, finish() {} }); return 1`)
  await t.advance(0.3)
  r = await ia()
  t.expect(r.picked !== 'brush', `过场里不提示（${r.picked}）`)
  await t.advance(1.2)

  // ── 按 E：演一遍 ──
  await stand(2.0)
  await t.call('setCam', 0.35, -0.12, 7)
  await t.advance(0.8)
  const before = await t.eval(`return { brush: lb.strokes.brush(), save: game.save.data.brush }`)
  t.expect(!before.brush && !before.save, '按之前没有笔')
  await tap('interact')
  const run = await t.eval(`
    const out = []
    const c = game.camera
    let prev = c.position.clone(), back = -1, glow = 0, lifted = -1, sawScene = false
    for (let i = 0; i < 60 * 8; i++) {
      lb.advance(1 / 60)
      const d = c.position.distanceTo(prev)
      prev.copy(c.position)
      const ctl = game.player.state.control
      if (lb.strokes.scene() === 'liftBrush') sawScene = true
      if (lb.strokes.brush() && lifted < 0) lifted = i / 60
      glow = Math.max(glow, lb.strokes.glow())
      if (ctl && back < 0 && i > 10) back = i / 60
      out.push([d, ctl, game.player.rig.overriding])
    }
    return { out, back, glow, lifted, sawScene, brush: lb.strokes.brush(), save: game.save.data.brush, played: lb.strokes.played.slice() }`)
  const jumps = run.out.map((f) => f[0])
  const bi = Math.round(run.back * 60)
  let maxJerk = 0
  for (let i = Math.max(1, bi - 5); i < Math.min(jumps.length, bi + 60); i++) maxJerk = Math.max(maxJerk, Math.abs(jumps[i] - jumps[i - 1]))
  const maxStep = Math.max(...jumps.slice(Math.max(0, bi - 5), bi + 90))
  t.expect(run.sawScene, `演了「liftBrush」（${run.played.join(',')}）`)
  t.expect(run.back > 0 && run.back <= 5, `≤ 5 秒交还控制（${run.back.toFixed(2)} 秒）`)
  t.expect(run.lifted > 0 && run.lifted < run.back, `笔在演的当中到手（${run.lifted.toFixed(2)} 秒）`)
  t.expect(run.glow > 0.8, `炭稿亮了一下（最亮 ${run.glow.toFixed(2)}）`)
  t.expect(run.brush && run.save === true, `有笔了，save.brush = ${run.save}`)
  t.expect(maxStep < 0.35 && maxJerk < 0.08, `交还时镜头不跳：每帧最多 ${maxStep.toFixed(3)} 米，帧间变化最多 ${maxJerk.toFixed(3)}`)
  r = await ia()
  t.expect(r.picked !== 'brush', `有笔以后不再提示（${r.picked}）`)
  if (shots) {
    await stand(4.5)
    await t.call('setCam', 0.35, -0.12, 6.5)
    await t.advance(1)
    await t.shot('brush-after')
  }

  // ── 按住略过 ──
  await t.eval(`lb.strokes.giveBrush(false); return 1`)
  await stand(2.0)
  await t.advance(0.3)
  await tap('interact')
  await t.advance(0.4)
  await t.call('hold', 'jump', true)
  await t.advance(1.6)
  await t.call('hold', 'jump', false)
  await t.advance(0.1)
  let st = await t.eval(`return { flow: lb.flow, ctl: game.player.state.control, brush: lb.strokes.brush(), save: game.save.data.brush, glow: lb.strokes.glow() }`)
  t.expect(st.flow.phase === 'play' && st.ctl, `按住略过：交还（${st.flow.phase}/${st.flow.scene}）`)
  t.expect(st.brush && st.save === true, '略过也拿到了笔')
  await t.advance(1.5)
  st = await t.eval(`return { ov: game.player.rig.overriding, glow: lb.strokes.glow(), d: game.camera.position.distanceTo(game.player.state.position) }`)
  t.expect(!st.ov && st.glow < 0.01 && st.d > 3 && st.d < 12, `略过后镜头回来、炭稿不亮了（离人 ${st.d.toFixed(1)} 米，亮 ${st.glow.toFixed(2)}）`)

  // ── 老存档：introDone、没有 brush 字段 ──
  await t.open('t=0.36', { harness: false, ui: true })
  const page = t.page
  const ready = () => page.waitForFunction(() => window.__lb && window.__lb.ready === true, null, { timeout: 90_000 })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(800)
  const old = await t.eval(`const d = JSON.parse(JSON.stringify(game.save.data)); d.introDone = true; delete d.brush; delete d.strokes; return d`)
  await page.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify(d)), [KEY, old])
  await page.reload({ waitUntil: 'load' })
  await ready()
  await page.waitForTimeout(1500)
  st = await t.eval(`return { brush: lb.strokes.brush(), played: lb.strokes.played.slice(), save: game.save.data.brush }`)
  t.expect(st.brush, `老存档：悄悄有了笔（save.brush ${st.save}）`)
  t.expect(!st.played.includes('liftBrush'), `老存档：没演提笔（${st.played.join(',') || '无'}）`)
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
}
