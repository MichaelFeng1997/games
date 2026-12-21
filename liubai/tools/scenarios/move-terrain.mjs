// 真实地形上的手感：起伏的平地、各种坡度的上下坡、陡坡滑落、整面山崖的攀爬与力竭。
// 测试地点全部现找（地形还会再改），找不到某种地形时跳过那一项并说明。
import { near, open, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  const spots = await t.eval(`
    const mv = window.__mv
    return { flat: mv.flat(14, 9), s20: mv.slope(17, 25, 12, 5), s35: mv.slope(31, 39, 9, 5), s43: mv.slope(40, 45, 6, 5), s55: mv.slope(50, 62, 8), wall: mv.wall(22, 55), gorge: mv.cliff(22, 55) }
  `)
  // 把主角放到地形上某处，面朝 (dx,dz)，气力回满
  const put = (x, z, dx, dz, dy = 0.05) => t.eval(`
    const yaw = Math.atan2(${-dx}, ${-dz})
    lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
    lb.teleport(${x}, ${z}, game.world.heightAt(${x}, ${z}) + ${dy}, yaw); lb.setCam(yaw)
    const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
    window.__mv.run(0.4)
  `)

  // ── 起伏的平地：走、冲刺，全程贴地，竖直方向没有抖动 ──
  if (spots.flat) {
    const f = spots.flat
    await put(f.x - 10, f.z, 1, 0)
    const r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      lb.move(0, 1); const a = mv.run(3.5, 120)
      lb.hold('sprint', true); const b = mv.run(1.2, 120); lb.hold('sprint', false); lb.move(0, 0)
      const tr = a.concat(b)
      // 竖直速度的单步变化：贴地行走时应当很小（地形起伏是平缓的）
      const dvy = Math.max(...tr.slice(1).map((p, i) => Math.abs(p.vy - tr[i].vy)))
      const errs = tr.map((p) => Math.abs(p.y - game.world.heightAt(p.x, p.z)))
      return { sp: a[a.length - 1].sp, air: tr.filter((p) => p.move !== 'ground').length, dvy, err: Math.max(...errs), states: mv.states(t0).length }
    `)
    near(t, r.sp, 5.2, 0.04, '地形平地上的走速 (m/s)')
    t.expect(r.air === 0 && r.states === 0, `平地走 + 冲刺 4.7 秒：全程贴地（离地帧 ${r.air}，状态切换 ${r.states} 次）`)
    t.expect(r.err < 0.06 && r.dvy < 0.35, `脚始终贴着地形（最大偏差 ${r3(r.err)} 米），竖直速度单步变化 ≤ ${r3(r.dvy)} m/s`)
  } else console.log('  · 没找到平地，跳过')

  // ── 上坡、下坡：20° / 35° / 43° ──
  for (const [name, s, lo, hi] of [
    ['20°', spots.s20, 4.2, 5.0],
    ['35°', spots.s35, 3.2, 4.3],
    ['43°', spots.s43, 2.6, 3.7],
  ]) {
    if (!s) {
      console.log(`  · 没找到 ${name} 的坡，跳过`)
      continue
    }
    await put(s.x, s.z, s.ux, s.uz)
    const r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      lb.move(0, 1); const up = mv.run(1.2, 120); lb.move(0, 0)
      const rest = mv.run(1.2, 120).slice(60)
      const span = (k) => Math.max(...rest.map((p) => p[k])) - Math.min(...rest.map((p) => p[k]))
      lb.move(0, -1); const down = mv.run(1.2, 120)
      lb.hold('sprint', true); lb.move(0, 1); mv.run(0.9, 120); lb.move(0, -1); const sd = mv.run(0.9, 120); lb.hold('sprint', false); lb.move(0, 0)
      const m = up[Math.floor(up.length * 0.7)]
      const d = down[Math.floor(down.length * 0.7)]
      return { up3: Math.hypot(m.vx, m.vy, m.vz), down3: Math.hypot(d.vx, d.vy, d.vz), rise: up[up.length - 1].y - up[0].y, jitter: Math.max(span('x'), span('y'), span('z')),
        upAir: up.filter((p) => p.move !== 'ground').length, downAir: down.filter((p) => p.move !== 'ground').length, sdAir: sd.filter((p) => p.move !== 'ground').length, seq: mv.states(t0).join(' ') }
    `)
    t.expect(r.upAir === 0 && r.up3 >= lo && r.up3 <= hi, `${name} 坡（实测 ${r2(s.deg)}°）上坡：沿坡速度 ${r2(r.up3)} m/s，升高 ${r2(r.rise)} 米`)
    t.expect(r.jitter < 0.001, `${name} 坡上站定：位置抖动 ${(r.jitter * 1000).toFixed(3)} 毫米`)
    t.expect(r.downAir === 0 && r.sdAir === 0, `${name} 坡下坡（走 / 冲刺）：贴地不弹跳（离地帧 ${r.downAir} / ${r.sdAir}）${r.seq}`)
  }

  // ── 陡坡：放在坡上就滑；滑的时候能左右带方向；朝坡上推就抓住 ──
  if (spots.s55) {
    const s = spots.s55
    // 放在坡的中段（沿上坡方向 5 米处）
    await t.eval(`
      const s = game.player.state
      lb.move(0, 0)
      const x = ${s.x + s.ux * 5}, z = ${s.z + s.uz * 5}
      lb.teleport(x, z, game.world.heightAt(x, z) + 0.3, 0); lb.setCam(Math.atan2(${-s.ux}, ${-s.uz}))
      s.stamina = s.staminaMax; s.exhausted = false
    `)
    let r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      const tr = mv.run(1.6, 120)
      const sl = tr.filter((p) => p.move === 'slide')
      const sp = sl.length ? Math.max(...sl.map((p) => Math.hypot(p.vx, p.vz))) : 0
      // 只看滑行中的连续两步：落到坡上的那一步，胶囊沿坡面法线削掉下坠速度，本来就会多出一截顺坡的速度（那是“摔上去”）
      let dvMax = 0
      for (let i = 1; i < tr.length; i++) if (tr[i].move === 'slide' && tr[i - 1].move === 'slide') dvMax = Math.max(dvMax, Math.hypot(tr[i].vx - tr[i - 1].vx, tr[i].vz - tr[i - 1].vz))
      return { slid: sl.length / 120, sp, drop: tr[0].y - tr[tr.length - 1].y, seq: mv.states(t0).join(' '), dvMax, end: tr[tr.length - 1].move }
    `)
    t.expect(r.slid > 0.3 && r.sp > 3, `落在 ${r2(s.deg)}° 的陡坡上：滑了 ${r2(r.slid)} 秒，最快 ${r2(r.sp)} m/s，下降 ${r2(r.drop)} 米（${r.seq}）`)
    t.expect(r.dvMax < 0.6, `滑落时速度连续（单步最大变化 ${r3(r.dvMax)} m/s）`)
    // 朝坡上推：抓住
    await t.eval(`
      const s = game.player.state
      const x = ${s.x + s.ux * 5}, z = ${s.z + s.uz * 5}
      lb.teleport(x, z, game.world.heightAt(x, z) + 0.3, 0); lb.setCam(Math.atan2(${-s.ux}, ${-s.uz}))
    `)
    r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      lb.move(0, 1); const tr = mv.run(1.2, 120); lb.move(0, 0)
      // 松手后身体还要靠向坡面（法线、身体的“上”有约 0.13 秒的平滑），一秒后应当纹丝不动
      const hang = mv.run(1.5, 120).slice(120)
      const span = (k) => Math.max(...hang.map((p) => p[k])) - Math.min(...hang.map((p) => p[k]))
      return { move: hang[0].move, seq: mv.states(t0).join(' '), jitter: Math.max(span('x'), span('y'), span('z')) }
    `)
    t.expect(r.move === 'climb', `在陡坡上朝坡上推：抓住了（${r.seq}）`)
    t.expect(r.jitter < 0.001, `挂在地形陡坡上不动（松手 1 秒后）：抖动 ${(r.jitter * 1000).toFixed(4)} 毫米`)
  } else console.log('  · 没找到 50–62° 的陡坡，跳过')

  // ── 山崖：从坡脚一路爬，直到力竭；量爬了多高；然后掉下来落地 ──
  // 两处：一面朝向一致的“干净”崖壁；一处最刁钻的地方（cliff() 找到的往往是两面陡坡夹成的沟底，
  // 网格在那里有棱有坎，最近点的法线来回跳）。后者不量高度，只要求不卡住、不乱跳、能站稳。
  for (const [name, c, clean] of [
    ['崖壁', spots.wall, true],
    ['沟底', spots.gorge, false],
  ]) {
    if (!c) {
      console.log(`  · 没找到合适的${name}，跳过`)
      continue
    }
    await put(c.x - c.ux * 1.5, c.z - c.uz * 1.5, c.ux, c.uz)
    const r = await t.eval(`
      const mv = window.__mv, s = game.player.state
      const t0 = game.time
      const y0 = s.position.y
      lb.move(0, 1)
      const tr = []
      let n = 0
      // 镜头保持正对岩壁（左右、上下都按镜头定）
      while (n++ < 120 * 40) {
        if (s.move === 'climb') lb.setCam(Math.atan2(s.climbNormal.x, s.climbNormal.z))
        tr.push(mv.run(1 / 120, 120)[0])
        if (tr.length > 240 && s.exhausted) break
      }
      const grabI = tr.findIndex((p) => p.move === 'climb')
      const climbed = tr.filter((p) => p.move === 'climb')
      const top = Math.max(...tr.map((p) => p.y))
      // 攀爬过程中单步位移应当连续；另外统计每秒的进度，找有没有“卡住不动”的一秒
      let maxStep = 0
      for (let i = 1; i < tr.length; i++) if (tr[i].move === 'climb' && tr[i - 1].move === 'climb') maxStep = Math.max(maxStep, Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y, tr[i].z - tr[i - 1].z))
      let stall = 0
      for (let i = grabI + 120; i + 120 < tr.length; i += 30) if (tr[i].move === 'climb' && tr[i + 120].move === 'climb' && tr[i + 120].y - tr[i].y < 0.8) stall++
      lb.move(0, 0)
      const fall = []
      while (fall.length < 120 * 20 && (fall.length < 30 || s.move !== 'ground')) fall.push(mv.run(1 / 120, 120)[0])
      const landEv = mv.events.filter((e) => e.t >= t0 && e.name === 'player:land').pop()
      const rest = mv.run(1, 120)
      const end = rest[rest.length - 1]
      return { grabT: (grabI + 1) / 120, height: top - y0, climbT: climbed.length / 120, maxStep, stall, seq: mv.states(t0).join(' '), endMove: end.move, fallT: fall.length / 120,
        landSpeed: landEv ? landEv.speed : -1, respawns: mv.events.filter((e) => e.name === 'player:respawn').length, flips: mv.states(t0).length, st: end.st }
    `)
    t.expect(r.grabT < 3, `${name}：朝它走，${r2(r.grabT)} 秒后抓上去`)
    if (clean) t.expect(r.height > 20 && r.height < 30, `${name}：100 气力一口气爬高 ${r2(r.height)} 米，历时 ${r2(r.climbT)} 秒（设计值：约 25 米）`)
    else t.expect(r.height > 12, `${name}：爬高 ${r2(r.height)} 米，历时 ${r2(r.climbT)} 秒`)
    t.expect(r.maxStep < (clean ? 0.065 : 0.1) && r.stall === 0, `${name}：攀爬轨迹连续（单步最大位移 ${r3(r.maxStep)} 米），没有卡住不动的时候（${r.stall}）`)
    t.expect(r.endMove === 'ground' && r.respawns === 0 && r.fallT < 12, `${name}：力竭后掉下来，${r2(r.fallT)} 秒后站住了（落地速度 ${r2(r.landSpeed)}，${r.seq}）`)
    t.expect(r.flips < 16, `${name}：整个过程状态切换 ${r.flips} 次，没有来回抖`)
  }

  // ── 真实地形：从青崖的台上朝苔岸走下去——台外是一面 70° 以上的崖。以前会“贴着崖壁滑”下去（竖直 40 m/s，
  //    到底不算落地）；现在应当是滑一小段、离开崖面掉下去、落地有分量，然后站起来 ──
  {
    const r = await t.eval(`
      const mv = window.__mv, S = game.player.state, L = game.world.layout
      const b = L.pigments.find((p) => p.id === 'blue').pos, g = L.pigments.find((p) => p.id === 'green').pos
      const yaw = Math.atan2(-(g.x - b.x), -(g.z - b.z))
      lb.move(0, 0); lb.teleport(b.x, b.z, undefined, yaw); lb.setCam(yaw); mv.run(0.5, 120)
      const t0 = game.time
      lb.move(0, 1)
      const tr = mv.run(4, 120)
      lb.move(0, 0)
      const slideMax = (() => { let m = 0, c = 0; for (const p of tr) { c = p.move === 'slide' ? c + 1 : 0; m = Math.max(m, c) } return m / 120 })()
      const steepSlide = tr.filter((p) => p.move === 'slide' && p.gny < 0.4).length
      const land = mv.events.filter((e) => e.t >= t0 && e.name === 'player:land').map((e) => e.speed)
      let jump = 0
      for (let i = 1; i < tr.length; i++) jump = Math.max(jump, Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y, tr[i].z - tr[i - 1].z))
      return { seq: mv.states(t0).join(' '), slideMax, steepSlide, land, drop: tr[0].y - tr[tr.length - 1].y, end: tr[tr.length - 1].move, jump }
    `)
    t.expect(r.drop > 15 && r.steepSlide === 0 && r.slideMax < 0.5, `走出青崖的台：没有贴着崖壁滑（陡于 66° 的滑行帧 ${r.steepSlide}，最长一段滑 ${r2(r.slideMax)} 秒），落下 ${r2(r.drop)} 米（${r.seq}）`)
    t.expect(r.land.length > 0 && Math.max(...r.land) > 12, `落到崖下有分量：player:land ${r.land.join(' / ')}`)
    t.expect(r.end === 'ground' && r.jump < 0.4, `之后站住了（${r.end}），轨迹没有跳变（单步最大 ${r3(r.jump)} 米）`)
  }
}
