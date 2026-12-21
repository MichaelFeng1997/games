// 第一次玩的人：标题 → 展卷 → 开场三句 → 末了一拍（隔湖望最近的一缕颜色，题一句）→ 交还；
// 然后站着不动（不找、不走近、不碰东西）：90 秒上下轻轻说一句往哪儿去，只说一次；过场里不说，过场刚完也不马上说。
//   node tools/play.mjs tools/scenarios/guide-first.mjs --size 960x600 [--shots 1]
// 截图：.shots/guide-beat.png（末了一拍）、.shots/guide-whisper.png（那一句）
const r2 = (x) => Math.round(x * 100) / 100

/** 页面里：某个世界坐标点投到画面上的位置（NDC，-1..1），在不在镜头前 */
const PROJECT = `
  window.__proj = (x, y, z) => {
    const cam = game.camera, P = game.player.state.position.constructor
    const v = new P(x, y, z).project(cam)
    const d = new P(x, y, z).sub(cam.position)
    const f = new P(0, 0, -1).applyQuaternion(cam.quaternion)
    return { x: v.x, y: v.y, front: d.dot(f) > 0 }
  }
  return true`

export default async function (t, args = {}) {
  await t.open('t=0.36&flow=title&guide=1', { ui: true })
  await t.eval(PROJECT)
  await t.eval(`game.events.on('game:start', () => (window.__started = game.time)); return 1`)
  // 标题要先站稳几秒才收按键（同 flow-intro）
  await t.advance(5.5)
  await t.call('hold', 'jump', true)
  await t.advance(0.05)
  await t.call('hold', 'jump', false)
  let st = await t.eval(`return lb.flow`)
  t.expect(st.phase === 'scene' && st.scene === 'intro', `按键后开场（${st.phase}/${st.scene}）`)

  // ── 末了一拍：27.8 秒时镜头隔湖望着最近的一缕（石绿），旅人在画里，题的那一句在画上 ──
  await t.advance(27.8)
  const beat = await t.eval(`
    const site = game.world.layout.pigments.find((p) => p.id === 'green')
    const w = window.__proj(site.pos.x, site.pos.y + 14, site.pos.z)
    const p = game.player.state.position
    const me = window.__proj(p.x, p.y + 1.0, p.z)
    const txt = [...document.querySelectorAll('.lb-inscr')].map((e) => e.textContent).join('|')
    return { w, me, txt, flow: lb.flow, cine: game.ui.cinematic }`)
  if (args.shots !== '0') await t.shot('guide-beat')
  t.expect(beat.flow.scene === 'intro' && beat.cine, `还在开场里（${beat.flow.phase}/${beat.flow.scene}）`)
  t.expect(beat.w.front && Math.abs(beat.w.x) < 0.6 && Math.abs(beat.w.y) < 0.7, `那一缕石绿在画面里（${r2(beat.w.x)}, ${r2(beat.w.y)}）`)
  t.expect(beat.me.front && beat.me.x < -0.05 && beat.me.x > -0.9 && beat.me.y < 0 && beat.me.y > -0.95, `旅人在左下（${r2(beat.me.x)}, ${r2(beat.me.y)}）`)
  t.expect(beat.txt.includes('石绿'), `题了一句：「${beat.txt.replace(/\|/g, ' ').trim()}」`)

  // ── 交还：32 秒前回到游走，跟随相机望着那一缕的方向 ──
  await t.advance(32 - 27.85)
  st = await t.eval(`
    const site = game.world.layout.pigments.find((p) => p.id === 'green')
    const p = game.player.state.position
    const want = Math.atan2(-(site.pos.x - p.x), -(site.pos.z - p.z))
    const cam = game.camera, P = p.constructor
    const f = new P(0, 0, -1).applyQuaternion(cam.quaternion)
    const camYaw = Math.atan2(-f.x, -f.z)
    let d = (camYaw - want) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2
    return { flow: lb.flow, ctl: game.player.state.control, started: window.__started ?? null, d }`)
  t.expect(st.flow.phase === 'play' && st.ctl && st.started !== null, `交还控制（${st.flow.phase}）`)
  t.expect(Math.abs(st.d) < 0.35, `交还时镜头朝着那一缕（差 ${r2(st.d)} 弧度）`)

  // ── 站着不动：每 2 秒看一次，记下第一次说话的时刻 ──
  const t0 = st.started
  let first = null
  let n = 0
  for (let k = 0; k < 60; k++) {
    await t.advance(2)
    const g = await t.eval(`return { said: lb.guide.said, now: game.time, idle: lb.guide.idle }`)
    if (g.said.length && first === null) {
      first = g.said[0]
      if (args.shots !== '0') await t.shot('guide-whisper')
      const shown = await t.eval(`return [...document.querySelectorAll('.lb-whisper')].map((e) => e.textContent + '@' + getComputedStyle(e).opacity).join('|')`)
      t.expect(shown.includes(first.text), `画面上写着那一句（${shown.slice(0, 60)}）`)
    }
    n = g.said.length
  }
  t.expect(first !== null, '站着不动一阵子：说了一句')
  if (first) {
    const after = first.t - t0
    t.expect(after >= 88 && after <= 100, `交还后 ${r2(after)} 秒说的（90 秒上下）`)
    t.expect(!first.cinematic, '不是在过场里说的')
    t.expect(!/[!！]/.test(first.text) && /石绿|赭石/.test(first.text), `说的是：「${first.text}」`)
  }
  t.expect(n === 1, `两分钟里只说了一次（${n}）`)

  // ── 过场里不说：再等到快该说第二句时，进一段过场（研色那样：收起控制、电影黑边）20 秒 ──
  const idle0 = await t.eval(`return lb.guide.idle`)
  await t.advance(Math.max(0, 148 - idle0))
  await t.eval(`game.player.setControl(false); game.ui.setCinematic(true); window.__cineEnd = null; return 1`)
  await t.advance(20)
  let g2 = await t.eval(`return lb.guide.said.length`)
  t.expect(g2 === 1, `过场 20 秒里没说话（共 ${g2} 句）`)
  await t.eval(`game.player.setControl(true); game.ui.setCinematic(false); window.__cineEnd = game.time; return 1`)
  await t.advance(1.5)
  g2 = await t.eval(`return lb.guide.said.length`)
  t.expect(g2 === 1, `过场刚完 1.5 秒也不说（共 ${g2} 句）`)
  await t.advance(6)
  const end = await t.eval(`return { said: lb.guide.said, at: window.__cineEnd }`)
  t.expect(end.said.length === 2, `过场完了，安静几秒，才说第二句（共 ${end.said.length} 句）`)
  if (end.said.length === 2) {
    const s2 = end.said[1]
    t.expect(s2.t - end.at >= 3.9 && !s2.cinematic, `第二句在过场完了 ${r2(s2.t - end.at)} 秒后：「${s2.text}」`)
    t.expect(s2.id !== first?.id, `第二句说的是另一处（${first?.id} → ${s2.id}）`)
  }
}
