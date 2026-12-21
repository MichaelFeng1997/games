// 从崖顶往下爬：站在崖沿上按 C，转身挂到崖沿下面；轨迹连续、不穿进崖角；
// 挂下去时还按着“朝崖外”不会立刻翻回去；平地上、矮台上按 C 什么也不发生。联系表：.shots/move-hang.png
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildLab, LAB, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  await buildLab(t)
  const top = LAB.wall.top
  // 身体轴线（脚上 0.35 到 1.3 米）离世界最近的距离
  await t.eval(`
    const mv = window.__mv
    const V3 = game.player.state.position.constructor
    const pt = new V3()
    mv.bodyGap = () => {
      const p = game.player.state.position
      let m = 99
      for (const h of [0.4, 0.8, 1.25]) {
        pt.set(p.x, p.y + h, p.z)
        const r = game.world.collider.closestPointToPoint(pt, {}, 0, 2)
        if (r) m = Math.min(m, r.distance)
      }
      return m
    }
    mv.press = (b) => { lb.hold(b, true); mv.run(1 / 120, 120); lb.hold(b, false) }
  `)

  // ── 高墙顶上，面朝南（崖外）站着，按 C ──
  let r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 0)
    lb.teleport(0, -29.7, ${top} + 0.05, Math.PI); lb.setCam(Math.PI, -0.35); mv.run(0.4, 120)
    const t0 = game.time
    mv.grab('墙顶，面朝崖外', 4, 360)
    mv.press('drop')
    const tr = []
    let gap = 99
    for (let i = 0; i < 120; i++) { tr.push(mv.run(1 / 120, 120)[0]); gap = Math.min(gap, mv.bodyGap()); if (i === 25) mv.grab('按 C 0.2 秒', 4, 360) ; if (i === 50) mv.grab('0.4 秒', 4, 360) }
    mv.grab('1 秒：挂好了', 4, 360)
    let step = 0
    for (let i = 1; i < tr.length; i++) step = Math.max(step, Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y, tr[i].z - tr[i - 1].z))
    const end = tr[tr.length - 1]
    // 往下爬 2 秒
    lb.move(0, -1)
    const down = mv.run(2, 120)
    lb.move(0, 0)
    const d = down[down.length - 1]
    mv.grab('往下爬 2 秒', 4, 360)
    return { seq: mv.states(t0).join(' '), step, gap, end, dy: ${top} - end.y, wallGap: end.z - (-29), yaw: end.yaw, downSp: (end.y - d.y) / 2, dmove: d.move,
      ev: mv.events.filter((e) => e.t >= t0).map((e) => e.name).join(' ') }
  `)
  t.expect(r.seq.startsWith('ground>climb'), `墙顶按 C：挂了下去（${r.seq}）`)
  t.expect(r.dy > 1.2 && r.dy < 1.8 && r.wallGap > 0.25 && r.wallGap < 0.45, `挂在崖沿下：脚在墙顶下 ${r2(r.dy)} 米，离墙 ${r2(r.wallGap)} 米`)
  t.expect(Math.abs(Math.abs(r.yaw) - 0) < 0.15, `转过身来面朝岩壁（yaw=${r2(r.yaw)}）`)
  t.expect(r.step < 0.06, `挂下去的轨迹连续（单步最大位移 ${r3(r.step)} 米）`)
  t.expect(r.gap > 0.24, `挂下去的过程中身体没有穿进崖角（身体轴线离岩面最近 ${r3(r.gap)} 米，胶囊半径 0.32）`)
  t.expect(r.dmove === 'climb' && r.downSp > 2.8, `接着往下爬：${r2(r.downSp)} m/s`)

  // ── 推着方向走到崖沿按 C：一直按着也不会翻回去；松开再推才爬上去 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 0)
    lb.teleport(0, -30.6, ${top} + 0.05, Math.PI); lb.setCam(Math.PI); mv.run(0.3, 120)
    s.stamina = s.staminaMax
    const t0 = game.time
    lb.move(0, 0.4); mv.run(0.25, 120)
    mv.press('drop')
    const held = mv.run(1.5, 120)
    const m1 = s.move, y1 = s.position.y
    lb.move(0, 0); mv.run(0.2, 120)
    lb.move(0, 1)
    for (let i = 0; i < 400 && !(s.move === 'ground' && s.stateTime > 0.05); i++) mv.run(1 / 120, 120)
    lb.move(0, 0); mv.run(0.3, 120)
    return { m1, y1, seq: mv.states(t0).join(' '), end: s.move, ey: s.position.y }
  `)
  t.expect(r.m1 === 'climb' && r.y1 < top - 1, `走到崖沿按 C 并一直按着前：仍挂着（${r.m1}，脚在墙顶下 ${r2(top - r.y1)} 米）`)
  t.expect(r.end === 'ground' && Math.abs(r.ey - top) < 0.05, `松开再推：爬回墙顶站住（${r.seq}）`)

  // ── 平地上按 C：什么也不发生；1.6 米矮台上按 C：落差不够，不挂 ──
  await place(t, -8, 30, 0, -1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const t0 = game.time
    mv.press('drop'); mv.run(0.5, 120)
    const a = mv.states(t0).length
    lb.teleport(-36, -9, ${LAB.y} + 1.65, 0); mv.run(0.3, 120)
    const t1 = game.time
    mv.press('drop'); mv.run(0.5, 120)
    return { a, b: mv.states(t1).join(' '), m: s.move }
  `)
  t.expect(r.a === 0, '平地上按 C：什么也不发生')
  t.expect(r.b === '' && r.m === 'ground', `1.6 米矮台的沿上按 C：落差不够，不挂（${r.b || '无切换'}）`)

  // ── 真实地形：找一处崖顶（cliff() 的坡脚沿上坡方向走到顶），面朝崖外按 C ──
  // 崖顶：站处平缓（< 25°），朝某个方向 1–2 米外就陡于 60°，并且往下 8 米都是陡的
  const c = await t.eval(`
    const mv = window.__mv, W = game.world
    let best = null
    for (let z = -380; z <= 380; z += 3) for (let x = -380; x <= 380; x += 3) {
      if (!mv.inside(x, z, 60) || !mv.dry(x, z) || mv.deg(x, z) > 25) continue
      for (let a = 0; a < 16; a++) {
        const ux = Math.cos(a * Math.PI / 8), uz = Math.sin(a * Math.PI / 8)
        let e = 0.5
        while (e < 2.5 && mv.deg(x + ux * e, z + uz * e) < 60) e += 0.25
        if (e >= 2.5) continue
        const h0 = W.heightAt(x, z)
        let k = e, ok = true
        while (W.heightAt(x + ux * k, z + uz * k) > h0 - 8) { if (mv.deg(x + ux * k, z + uz * k) < 55) { ok = false; break } k += 0.25; if (k > e + 8) { ok = false; break } }
        if (ok && (!best || e < best.e)) best = { x, z, ux, uz, e }
      }
    }
    return best
  `)
  if (c) {
    r = await t.eval(`
      const mv = window.__mv, s = game.player.state, W = game.world
      const x = ${c.x} + ${c.ux} * (${c.e} - 0.6), z = ${c.z} + ${c.uz} * (${c.e} - 0.6)
      const yaw = Math.atan2(${-c.ux}, ${-c.uz})
      lb.teleport(x, z, undefined, yaw); lb.setCam(yaw, -0.3); mv.run(0.4, 120)
      s.stamina = s.staminaMax
      const t0 = game.time
      const y0 = s.position.y
      mv.grab('地形崖顶', 4, 360)
      mv.press('drop')
      const tr = mv.run(1.2, 120)
      mv.grab('地形：按 C 后 1.2 秒 ' + s.move, 4, 360)
      lb.move(0, -1); mv.run(1.5, 120); lb.move(0, 0)
      mv.grab('地形：往下爬 1.5 秒 ' + s.move, 4, 360)
      let step = 0
      for (let i = 1; i < tr.length; i++) step = Math.max(step, Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y, tr[i].z - tr[i - 1].z))
      return { seq: mv.states(t0).join(' '), step, deg: mv.deg(x, z), drop: y0 - s.position.y, m0: tr[0].move }
    `)
    t.expect(r.seq.startsWith('ground>climb') && r.step < 0.08, `地形崖顶（站处 ${r2(r.deg)}°）按 C：挂下去（${r.seq}），单步最大 ${r3(r.step)} 米，之后往下爬了 ${r2(r.drop)} 米`)
  } else console.log('  · 地形上没找到崖，跳过')

  const data = await t.eval(`return window.__mv.sheetData()`)
  writeFileSync(resolve('.shots', 'move-hang.png'), Buffer.from(data.split(',')[1], 'base64'))
}
