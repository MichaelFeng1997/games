// 机位试验。
//
// 一、研色：在某个矿点研色，推进到第 T 秒，然后从几个候选机位各拍一张（同一时刻）。
//   node tools/play.mjs tools/scenarios/flow-shotlab.mjs --site green --at 8 --views '[[px,py,pz,tx,ty,tz,fov],...]'
//   不给 --views 时只拍过场自己的镜头。
//
// 二、坐看（--seats）：在每处坐下，裱好、题完、钤印之后，按几个时辰各拍一张（同一次坐下，拨时辰）。
//   node tools/play.mjs tools/scenarios/flow-shotlab.mjs --seats all [--tods 0.4,0.735,0.9] [--weather mist]
//        [--pig all] [--name seat] [--size 960x540]
//   图存为 .shots/<name>-<seat>-<tod>.png。21:9 用 --size 1260x540，16:10 用 --size 960x600。
//   --free 1：不裱，只看镜头里的画（调机位用）。
export default async function (t, args = {}) {
  if (args.seats) return seats(t, args)
  const site = String(args.site || 'green')
  const at = Number(args.at || 8)
  const tod = String(args.t || '0.36')
  await t.open(`t=${tod}${args.pig ? `&pig=${args.pig}` : ''}`, { ui: !!args.ui })
  await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === '${site}')
    const dx = game.world.layout.spawn.pos.x - s.pos.x, dz = game.world.layout.spawn.pos.z - s.pos.z
    const l = Math.hypot(dx, dz) || 1
    lb.teleport(s.pos.x + dx / l * 1.8, s.pos.z + dz / l * 1.8, undefined, Math.atan2(dx, dz))`)
  await t.advance(1)
  await t.call('hold', 'interact', true)
  await t.advance(0.1)
  await t.call('hold', 'interact', false)
  await t.advance(at - 0.1)
  await t.shot(`lab-${site}-own`)
  const views = args.views ? JSON.parse(String(args.views)) : []
  let i = 0
  for (const v of views) {
    await t.call('freeCam', [v[0], v[1], v[2]], [v[3], v[4], v[5]], v[6] ?? 50)
    await t.advance(0.02)
    await t.shot(`lab-${site}-${i++}`)
  }
}

async function seats(t, args) {
  const tods = String(args.tods || '0.4,0.735,0.9').split(',').map(Number)
  const name = String(args.name || 'seat')
  const q = [`t=${tods[0]}`]
  if (args.pig) q.push(`pig=${args.pig}`)
  if (args.weather) q.push(`weather=${args.weather}`)
  await t.open(q.join('&'), { ui: true })
  await t.advance(0.3)
  const list = await t.eval(`return lb.seats.list()`)
  const want = args.seats === true || args.seats === 'all' ? list.map((s) => s.id) : String(args.seats).split(',')
  for (const id of want) {
    const s = list.find((x) => x.id === id)
    if (!s) {
      t.expect(false, `没有这处：${id}`)
      continue
    }
    await t.eval(`lb.teleport(${s.stand[0]}, ${s.stand[2]}, ${s.stand[1] + 0.05}, ${s.yaw}); lb.setTime(${tods[0]})`)
    await t.advance(0.5)
    if (args.free) {
      const v = await t.eval(`return lb.seats.view('${id}')`)
      for (const tod of tods) {
        await t.eval(`lb.setTime(${tod})`)
        await t.call('freeCam', v.pos, v.target, v.fov)
        await t.advance(0.05)
        await t.shot(`${name}-${id}-${tod}`)
      }
      await t.call('freeCam', null)
      continue
    }
    const r = await t.call('act', `seat:${id}`)
    t.expect(r.ok, `${id}：坐下`)
    // 合拢 2.4 秒，题字 3.1 秒起，钤印在题完之后
    await t.advance(Number(args.at || 8.6))
    // --views：只换画心里的机位，一张张拍（同一时辰）
    if (args.views) {
      let i = 0
      for (const v of JSON.parse(String(args.views))) {
        await t.eval(`lb.seats.frame([${v[0]}, ${v[1]}, ${v[2]}], [${v[3]}, ${v[4]}, ${v[5]}], ${v[6] ?? 45}); lb.setTime(${tods[0]})`)
        await t.advance(0.05)
        await t.shot(`${name}-${id}-v${i++}`)
      }
      continue
    }
    for (const tod of tods) {
      // 拨到这个时辰，等它“特别的时候”那一行写上（如果有），再拨回来拍
      await t.eval(`lb.setTime(${tod})`)
      await t.advance(Number(args.settle ?? 3.2))
      await t.eval(`lb.setTime(${tod})`)
      await t.advance(0.05)
      await t.shot(`${name}-${id}-${tod}`)
    }
    // 起身
    await t.call('hold', 'jump', true)
    await t.advance(0.1)
    await t.call('hold', 'jump', false)
    await t.advance(2.2)
  }
}
