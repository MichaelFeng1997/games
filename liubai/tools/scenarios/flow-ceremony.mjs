// 研色的整个过程：走到矿点 → 提示 → 按下 → 过场的几个节拍 → 交还控制、气力 +20。
//   node tools/play.mjs tools/scenarios/flow-ceremony.mjs [--site green] [--t 0.36] [--pig ochre,blue] [--shots 1]
export default async function (t, args = {}) {
  const site = String(args.site || 'green')
  const tod = String(args.t || '0.36')
  const pre = args.pig ? `&pig=${args.pig}` : ''
  await t.open(`t=${tod}${pre}`, { ui: true })
  const info = await t.eval(`
    const s = game.world.layout.pigments.find((p) => p.id === '${site}')
    // 站在矿点旁边 1.8 米，朝向矿点
    const dx = game.world.layout.spawn.pos.x - s.pos.x, dz = game.world.layout.spawn.pos.z - s.pos.z
    const l = Math.hypot(dx, dz) || 1
    const x = s.pos.x + dx / l * 1.8, z = s.pos.z + dz / l * 1.8
    lb.teleport(x, z, undefined, Math.atan2(dx, dz))
    return { x, z, place: s.place }`)
  let s = await t.advance(1.2)
  const shots = !!args.shots
  t.expect(s.grounded, `站在 ${info.place} 旁边`)
  const prompt = await t.eval(`return document.querySelector('.lb-prompt').style.opacity`)
  t.expect(Number(prompt) > 0.5, `出现研色提示（opacity ${prompt}）`)
  if (shots) await t.shot(`cer-${site}-0-prompt`)
  const max0 = s.staminaMax
  await t.call('hold', 'interact', true)
  s = await t.advance(0.1)
  await t.call('hold', 'interact', false)
  const beats = [1.2, 2.6, 4.2, 6.0, 8.0, 9.8, 12.5]
  let last = 0.1
  for (const b of beats) {
    s = await t.advance(b - last)
    last = b
    if (shots) await t.shot(`cer-${site}-${String(b).replace('.', '_')}`)
  }
  t.expect(s.pigments.includes(site), `得到 ${site}`)
  t.expect(s.staminaMax === max0 + 20, `气力上限 ${max0} → ${s.staminaMax}`)
  const ctl = await t.eval(`return game.player.state.control`)
  t.expect(ctl === true, '控制交还')
  const flow = await t.eval(`return lb.flow`)
  t.expect(flow.phase === 'play', `流程回到 play（${flow.phase}）`)
  await t.call('move', 0, 1)
  s = await t.advance(1)
  await t.call('move', 0, 0)
  t.expect(s.speed > 1 || Math.hypot(s.vel[0], s.vel[2]) > 1, '能走了')
}
