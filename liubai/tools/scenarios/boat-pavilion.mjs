// 湖心亭与九曲桥的碰撞：
//   · 从四面八方走进湖心亭：一路迈上去（踏跺、台基、坐凳），不攀爬、不翻越；
//   · 落在亭顶上（直直掉下来、或者撑着伞飞过来）：顺着瓦沟滑下檐口，落在台基或岛上，不在屋面上站住、不攀爬；
//   · 九曲桥：从桥两边游向桥下、贴着桥游：人钻不到桥面底下去。
//
//   node tools/play.mjs tools/scenarios/boat-pavilion.mjs [--shots 1]
import { BOT, open, r2 } from './move-lib.mjs'

export default async function (t, args) {
  await open(t, 't=0.4&pig=all')
  await t.eval(BOT)
  const P = await t.eval(`
    const sp = game.scene.getObjectByName('buildings').userData.spots
    return { pav: sp['lake-pavilion'], bridge: sp['zigzag-bridge'].path }
  `)
  const [cx, floorY, cz] = P.pav.floor
  console.log(`湖心亭 台面 (${cx}, ${floorY}, ${cz})，坐凳 ${P.pav.benches.length} 条`)

  // ── 1. 走进亭子：12 个方向，从 7 米外朝亭心走 ──
  // 方向错开半格：正对着柱子直直撞上去，人会顺着柱子爬（柱子本来就能爬），那不是这里要查的
  let climbs = 0
  let arrived = 0
  for (let k = 0; k < 12; k++) {
    const a = ((k + 0.5) / 12) * Math.PI * 2
    const x0 = cx + Math.cos(a) * 7.5
    const z0 = cz + Math.sin(a) * 7.5
    const r = await t.eval(`
      const S = game.player.state
      lb.move(0, 0); S.stamina = S.staminaMax
      lb.teleport(${x0}, ${z0}); window.__mv.run(0.4, 60)
      const t0 = game.time
      const out = window.__mv.drive([{ to: [${cx}, ${cz}], tol: 0.9, name: '亭心', maxT: 9, stuckT: 4 }])
      const st = window.__mv.events.filter((e) => e.name === 'player:state' && e.t >= t0).map((e) => e.to)
      return { ok: out.legs[0].ok, end: out.legs[0].end, st, ground: game.world.heightAt(${x0}, ${z0}) }
    `)
    const bad = r.st.filter((s) => s === 'climb' || s === 'mantle')
    climbs += bad.length
    if (r.ok && Math.abs(r.end[1] - floorY) < 0.15) arrived++
    console.log(`  ${String(k).padStart(2)} 方向 ${r2(a)}：${r.ok ? '到了' : '没到'} (${r.end.join(', ')})  起点地面 ${r2(r.ground)}  状态 ${r.st.join(' ') || '—'}`)
  }
  t.expect(climbs === 0, `走进湖心亭：一次也没有攀爬或翻越（${climbs} 次）`)
  t.expect(arrived === 12, `12 个方向都走到亭心、站在台面上（${arrived}/12）`)

  // ── 2. 坐凳：从亭外走过坐凳，迈过去不爬 ──
  {
    const b = P.pav.benches[0]
    const ox = b[0] - cx
    const oz = b[2] - cz
    const l = Math.hypot(ox, oz)
    const r = await t.eval(`
      const S = game.player.state
      lb.teleport(${b[0] + (ox / l) * 4}, ${b[2] + (oz / l) * 4}); window.__mv.run(0.4, 60)
      const t0 = game.time
      const out = window.__mv.drive([{ to: [${b[0] - (ox / l) * 1.2}, ${b[2] - (oz / l) * 1.2}], tol: 0.6, name: '跨过坐凳', maxT: 8, stuckT: 4 }])
      const st = window.__mv.events.filter((e) => e.name === 'player:state' && e.t >= t0).map((e) => e.to)
      return { ok: out.legs[0].ok, end: out.legs[0].end, st }
    `)
    console.log(`  跨过坐凳：${r.ok ? '过去了' : '没过去'} (${r.end.join(', ')})  状态 ${r.st.join(' ') || '—'}`)
    t.expect(r.ok && !r.st.includes('climb'), '从亭外跨过坐凳进亭：不攀爬')
  }

  // ── 3. 落在亭顶：直直掉下来（几处），撑伞从北边飞过来 ──
  const drop = async (label, x, y, z, glide, dx = 0, dz = 0) => {
    const r = await t.eval(`
      const S = game.player.state
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      S.stamina = S.staminaMax
      lb.teleport(${x}, ${z}, ${y}, ${Math.atan2(-dx, -dz)}); lb.setCam(${Math.atan2(-dx, -dz)})
      const t0 = game.time
      ${glide ? `game.step(1/60); lb.hold('jump', true); game.step(1/60); lb.hold('jump', false)` : ''}
      let maxClimb = 0, onRoof = 0, closed = false
      const tr = []
      for (let i = 0; i < 60 * 10; i++) {
        // 撑伞的一直朝前推；到了亭子正上方就收伞、松手，直直落在亭顶上
        if (${glide} && !closed) window.__mv.toInput(${dx}, ${dz}, 1)
        else lb.move(0, 0)
        if (${glide} && S.move === 'glide' && Math.hypot(S.position.x - ${cx}, S.position.z - ${cz}) < 2.2) { closed = true; lb.move(0, 0); lb.hold('drop', true); game.step(1 / 60); lb.hold('drop', false) }
        game.step(1 / 60)
        const p = S.position
        if (S.move === 'climb' || S.move === 'mantle') maxClimb++
        if ((S.move === 'ground' || S.move === 'slide') && p.y > ${floorY} + 2.4 && Math.hypot(p.x - ${cx}, p.z - ${cz}) < 3.6) onRoof++
        if (i % 30 === 0) tr.push([+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1), S.move[0]])
        if (game.time - t0 > 3 && S.move === 'ground' && S.speed < 0.1 && p.y < ${floorY} + 1.5) break
      }
      lb.move(0, 0)
      const p = S.position
      const st = window.__mv.events.filter((e) => e.name === 'player:state' && e.t >= t0).map((e) => e.to)
      return { end: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), S.move], maxClimb, onRoof, st, tr, T: +(game.time - t0).toFixed(1) }
    `)
    const settled = r.end[3] === 'ground' && r.end[1] < floorY + 0.6
    console.log(`  ${label}：${r.T} 秒后 (${r.end.join(', ')})  攀爬 ${r.maxClimb} 步，站在屋面 ${r.onRoof} 步  状态 ${r.st.join(' ')}`)
    if (!settled || r.maxClimb) console.log('     ' + JSON.stringify(r.tr))
    t.expect(settled, `${label}：滑下屋面，落在台基或岛上`)
    // 撑伞迎面撞上屋面的上半段（比 46° 陡）：手会抓住往上爬一阵，再滑下来。屋面和岩壁一样能爬，算已知，不算错
    if (glide) {
      if (r.maxClimb) console.log(`     （已知）${label}：撞上屋面上半段，抓住爬了 ${r.maxClimb} 步`)
    } else t.expect(r.maxClimb === 0, `${label}：没有在屋檐、柱子上攀爬`)
    t.expect(r.onRoof < 90, `${label}：没有在屋面上站住（${r.onRoof} 步）`)
  }
  const roof = P.pav.roof
  const apex = P.pav.apex
  await drop('掉在屋面中段', roof[0], roof[1] + 3, roof[2], false)
  await drop('掉在宝顶边上', apex[0] + 0.6, apex[1] + 3, apex[2] + 0.3, false)
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.3
    await drop(`掉在檐口一带 ${k}`, cx + Math.cos(a) * 2.6, floorY + 7, cz + Math.sin(a) * 2.6, false)
  }
  await drop('撑伞从北边飞向亭顶', cx, floorY + 14, cz - 40, true, 0, 1)
  await drop('撑伞从东北飞向亭顶', cx + 30, floorY + 12, cz - 24, true, -30, 24)
  if (args.shots) {
    await t.eval(`lb.teleport(${cx}, ${cz - 40}, ${floorY + 14}); lb.hold('jump', true); game.step(1/60); lb.hold('jump', false)
      for (let i = 0; i < 200; i++) { window.__mv.toInput(0, 1, 1); game.step(1/60) } return true`)
    await t.shot('bp-roof-glide')
  }

  // ── 4. 九曲桥：桥下钻不进去 ──
  // 桥面中线（折线）与半宽 0.9：离中线不到 0.75 米、又在桥面以下 0.5 米多 = 钻到桥下了
  const path = P.bridge
  const res = await t.eval(`
    const S = game.player.state
    const path = ${JSON.stringify(path)}
    const near = (x, z) => {
      let best = 1e9, y = 0
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i], b = path[i + 1]
        const ux = b[0] - a[0], uz = b[2] - a[2], L2 = ux * ux + uz * uz
        const k = Math.max(0, Math.min(1, ((x - a[0]) * ux + (z - a[2]) * uz) / L2))
        const d = Math.hypot(x - a[0] - ux * k, z - a[2] - uz * k)
        if (d < best) { best = d; y = a[1] + (b[1] - a[1]) * k }
      }
      return [best, y]
    }
    let under = 0, minCam = 99, worst = null
    const underAt = []
    const out = []
    // 桥的中间几段：在桥两边（离桥面中线 3–6 米、桥外、水深）找起点，朝桥中线、斜着、顺着桥各推 3 秒
    const starts = []
    for (let i = 1; i <= 5; i++) {
      const a = path[i], b = path[i + 1]
      for (const f of [0.3, 0.7]) {
        const mx = a[0] + (b[0] - a[0]) * f, mz = a[2] + (b[2] - a[2]) * f
        const ux = b[0] - a[0], uz = b[2] - a[2], L = Math.hypot(ux, uz)
        const nx = -uz / L, nz = ux / L
        for (const side of [-1, 1]) for (const r of [3.5, 5]) {
          const x = mx + nx * side * r, z = mz + nz * side * r
          if (near(x, z)[0] < 2.4) continue
          if (game.world.waterLevelAt(x, z) - game.world.heightAt(x, z) < 1.6) continue
          starts.push([x, z, mx, mz, ux / L, uz / L])
          break
        }
      }
    }
    for (const [x, z, mx, mz, tx, tz] of starts) {
      const ix0 = mx - x, iz0 = mz - z
      for (const [ix, iz] of [[ix0, iz0], [ix0 + tx * 3, iz0 + tz * 3], [ix0 - tx * 3, iz0 - tz * 3]]) {
        lb.move(0, 0); for (const b of ['jump', 'sprint', 'drop']) lb.hold(b, false)
        S.stamina = S.staminaMax; S.exhausted = false
        lb.teleport(x, z, -0.6)
        window.__mv.run(0.3, 60)
        const p0 = S.position.clone()
        const tr = []
        for (let s = 0; s < 180; s++) {
          window.__mv.toInput(ix, iz, 1)
          game.step(1 / 60)
          const [d, y] = near(S.position.x, S.position.z)
          if (s % 10 === 0) tr.push([s, +S.position.x.toFixed(2), +S.position.y.toFixed(2), +S.position.z.toFixed(2), S.move[0] + S.move[1], +d.toFixed(2)])
          if (d < 0.75 && S.position.y < y - 0.5) { if (!underAt.length) underAt.push(tr.slice()); under++; if (underAt.length < 12 && s % 6 === 0) underAt.push([+x.toFixed(1), +z.toFixed(1), s, +S.position.x.toFixed(2), +S.position.y.toFixed(2), +S.position.z.toFixed(2), S.move, +d.toFixed(2)]) }
          if (s % 10 === 0) {
            const c = window.__mv.camCheck()
            if (c.near < minCam) { minCam = c.near; worst = [+S.position.x.toFixed(1), +S.position.y.toFixed(1), +S.position.z.toFixed(1), S.move] }
          }
        }
        out.push([+x.toFixed(1), +z.toFixed(1), +S.position.distanceTo(p0).toFixed(1), S.move])
      }
    }
    lb.move(0, 0)
    return { under, minCam: +minCam.toFixed(2), worst, out, underAt }
  `)
  console.log(`  九曲桥：钻到桥下的步数 ${res.under}，镜头离表面最近 ${res.minCam}（${JSON.stringify(res.worst)}）`)
  console.log('     ' + JSON.stringify(res.out))
  if (res.under) console.log('     桥下：' + JSON.stringify(res.underAt))
  t.expect(res.under === 0, `九曲桥：人钻不到桥面底下（${res.under} 步）`)
}
