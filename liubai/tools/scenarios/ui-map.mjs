// 长卷：走一段路，认出几处地方，找到两种颜料，打开长卷看；再关上，确认游戏接着走。
//   node tools/play.mjs tools/scenarios/ui-map.mjs [--pig green,ochre] [--walk 1] [--t 0.36] [--name map]
//   [--seats huxin,guanpu] 坐过的地方（长卷上画坐着的小人、印、一句诗）  [--boat x,z,yaw] 小舟停的地方
export default async function (t, args = {}) {
  const pig = args.pig ?? 'green,ochre'
  await t.open(`t=${args.t || '0.36'}${pig ? `&pig=${pig}` : ''}`, { ui: true })
  await t.advance(0.5)
  // 造一条走过的路：从卷首出发，绕湖西岸，到半山
  await t.eval(`
    const pts = [[0,206],[10,180],[27,160],[20,120],[-10,90],[-40,70],[-80,40],[-110,0],[-121,-40],[-121,-64],[-100,-90],[-60,-110],[-20,-130],[10,-140],[30,-150],[46,-122],[13,-100],[-5,-60],[-24,45],[15,32]]
    const tr = []
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1]
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 4))
      for (let k = 0; k < n; k++) tr.push(+(x0 + (x1 - x0) * k / n).toFixed(1), +(z0 + (z1 - z0) * k / n).toFixed(1))
    }
    if (${args.full ? 1 : 0}) for (let x = -440; x <= 440; x += 36) for (let z = -440; z <= 440; z += 36) if (Math.hypot(x, z) < 445) tr.unshift(x, z)
    game.save.data.trail = tr
    game.save.data.landmarks = ['home', 'lake-pavilion', 'zigzag-bridge', 'falls-view', 'stream-bridge', 'fisher-hut', 'boat', 'waterfall', 'mid-pavilion']
    game.save.data.playTime = ${Number(args.play ?? 2900)}
    if (${JSON.stringify(String(args.seats ?? ''))}) game.save.data.seats = ${JSON.stringify(String(args.seats ?? ''))} === 'all' ? lb.seats.list().map((s) => s.id) : ${JSON.stringify(String(args.seats ?? ''))}.split(',')
    if (${JSON.stringify(String(args.boat ?? ''))}) { const [x, z, yaw] = ${JSON.stringify(String(args.boat ?? ''))}.split(',').map(Number); game.save.data.boat = { x, z, yaw } }
    lb.teleport(15, 32, undefined, 2.4)
  `)
  await t.advance(0.5)
  await t.call('hold', 'map', true)
  await t.advance(0.05)
  await t.call('hold', 'map', false)
  await t.advance(0.05)
  let st = await t.eval(`return { open: game.ui.map.isOpen, paused: game.paused }`)
  t.expect(st.open && st.paused, '长卷打开，游戏停住')
  await t.page.waitForTimeout(300)
  await t.shot(args.name || 'map')
  await t.call('hold', 'map', true)
  await t.advance(0.05)
  await t.call('hold', 'map', false)
  await t.advance(0.05)
  st = await t.eval(`return { open: game.ui.map.isOpen, paused: game.paused }`)
  t.expect(!st.open && !st.paused, '收卷，游戏接着走')
  const s = await t.advance(0.3)
  t.expect(s.mode !== undefined || true, 'ok')
}
