// 杂项但要紧的：帧率无关（同一串输入在 30 / 60 / 144 / 240 Hz 下结果一致）、control=false、frozen、
// teleport 之后状态干净、钻进地下 / 数值坏掉时自动救回。
import { buildLab, LAB, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  await buildLab(t)
  const Y = LAB.y

  // ── 帧率无关：所有输入变化都发生在 1/6 秒的整数倍上，四种帧率都能精确对齐 ──
  // 一串动作：走 1 秒 → 起跳（按住 1/3 秒）→ 落地后冲刺 1 秒 → 松手；再：跑出平台南沿、开伞滑 3 秒；再：走进高墙爬 2 秒
  const script = (hz) => `
    const mv = window.__mv, s = game.player.state
    const hz = ${hz}
    const go = (sec) => mv.run(sec, hz)
    lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
    lb.teleport(-8, 30, ${Y} + 0.05, Math.PI); lb.setCam(Math.PI); go(1/3)
    const out = {}
    lb.move(0, 1); go(1)
    lb.hold('jump', true); const j = go(1/3); lb.hold('jump', false); const j2 = go(1)
    out.apex = Math.max(...j.concat(j2).map((p) => p.y)) - ${Y}
    lb.hold('sprint', true); go(1); lb.hold('sprint', false); lb.move(0, 0); go(2/3)
    out.a = [s.position.x, s.position.y, s.position.z, s.stamina]
    // 半空中松手下落 1/2 秒后开伞，朝前滑 3 秒
    lb.move(0, 0); lb.teleport(-8, 30, ${Y} + 40, Math.PI); lb.setCam(Math.PI); s.stamina = s.staminaMax
    // 镜头钉住（自动跟随是另一回事，这里只看控制器）
    const pin = () => lb.setCam(Math.PI)
    const goP = (sec) => mv.run(sec, hz, pin)
    goP(1/2); lb.hold('jump', true); goP(1/6); lb.hold('jump', false); lb.move(0, 1); goP(3)
    out.b = [s.position.x - (-8), s.position.y - ${Y}, s.position.z, s.glide, s.move]
    // 高墙：南面 z = -29
    lb.move(0, 0); lb.teleport(0, -26, ${Y} + 0.05, 0); lb.setCam(0); s.stamina = s.staminaMax; s.exhausted = false; go(1/3)
    lb.move(0, 1); go(2.5); lb.move(0, 0); go(1/3)
    out.c = [s.position.x, s.position.y - ${Y}, s.position.z, s.stamina, s.move]
    return out
  `
  const res = {}
  // 风随时间变，四次试跑的时刻不同：这一段把风关掉，只比较控制器本身
  await t.eval(`window.__windAt = game.env.windAt; game.env.windAt = (p, out) => out.set(0, 0, 0)`)
  for (const hz of [30, 60, 144, 240]) res[hz] = await t.eval(script(hz))
  await t.eval(`game.env.windAt = window.__windAt`)
  const ref = res[60]
  const diff = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  for (const hz of [30, 144, 240]) {
    const r = res[hz]
    t.expect(Math.abs(r.apex - ref.apex) < 0.03, `${hz} Hz：跳的顶点 ${r3(r.apex)} 米（60 Hz：${r3(ref.apex)}）`)
    t.expect(diff(r.a, ref.a) < 0.08 && Math.abs(r.a[3] - ref.a[3]) < 0.6, `${hz} Hz：走、跳、冲刺后的位置差 ${r3(diff(r.a, ref.a))} 米，气力差 ${r2(Math.abs(r.a[3] - ref.a[3]))}`)
    t.expect(diff(r.b, ref.b) < 0.25 && r.b[4] === ref.b[4], `${hz} Hz：半空开伞滑 3 秒后的位置差 ${r3(diff(r.b, ref.b))} 米（${r.b[4]}）`)
    t.expect(diff(r.c, ref.c) < 0.08 && r.c[4] === ref.c[4], `${hz} Hz：走向高墙并爬 2.5 秒后的位置差 ${r3(diff(r.c, ref.c))} 米（${r.c[4]}，高 ${r2(r.c[1])}）`)
  }

  // ── control = false：输入被忽略，但物理照常（会减速停下、会落地） ──
  await place(t, -8, 30, 0, -1)
  let r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 1); mv.run(1, 120)
    game.player.setControl(false)
    const tr = mv.run(1, 120)
    const stopped = s.speed, m1 = s.move
    lb.hold('jump', true); mv.run(0.2, 120); lb.hold('jump', false)
    const jumped = s.position.y - ${Y}
    // 空中失去控制：照样落下来
    lb.teleport(-8, 34, ${Y} + 6, 0); mv.run(1.5, 120)
    const m2 = s.move, y2 = s.position.y - ${Y}
    game.player.setControl(true)
    mv.run(0.5, 120)
    const sp = s.speed
    lb.move(0, 0)
    return { stopped, m1, jumped, m2, y2, sp, dv: Math.max(...tr.slice(1).map((p, i) => Math.abs(p.sp - tr[i].sp))) }
  `)
  t.expect(r.stopped < 0.01 && r.m1 === 'still' && r.dv < 0.4, `control=false：松手般平顺地停下（单步速度变化 ≤ ${r3(r.dv)}），状态 ${r.m1}`)
  t.expect(Math.abs(r.jumped) < 0.01, 'control=false：按跳不起跳')
  t.expect((r.m2 === 'still' || r.m2 === 'ground') && Math.abs(r.y2) < 0.02, `control=false 时从空中落下：照样落地（${r.m2}）`)
  t.expect(r.sp > 4, `control 交还后立刻能走（${r2(r.sp)} m/s）`)

  // ── frozen：完全不动 state ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.teleport(-8, 30, ${Y} + 5, 0)
    lb.freeze(true)
    lb.pose({ move: 'glide', glide: 1 })
    const y0 = s.position.y
    lb.move(0, 1); mv.run(1, 60); lb.move(0, 0)
    const out = { dy: s.position.y - y0, move: s.move, glide: s.glide }
    lb.freeze(false)
    return out
  `)
  t.expect(r.dy === 0 && r.move === 'glide' && r.glide === 1, `frozen：状态原封不动（${r.move}，glide=${r.glide}，dy=${r.dy}）`)

  // ── teleport：滑翔中、攀爬中传送到地面上，状态干净 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    mv.run(0.5, 120)
    const t0 = game.time
    // 先进入滑翔
    lb.teleport(-8, 30, ${Y} + 30, 0); mv.run(0.3, 120)
    lb.hold('jump', true); mv.run(1 / 120, 120); lb.hold('jump', false); mv.run(0.5, 120)
    const g1 = s.move
    lb.teleport(-8, 25, undefined, 1.0)
    lb.teleport(-8, 25, ${Y} + 0.05, 1.0)
    const after = { move: s.move, glide: s.glide, v: s.velocity.length(), yaw: s.yaw, mantle: s.mantle, landing: s.landing }
    mv.run(0.5, 120)
    const ev = mv.events.filter((e) => e.t >= t0 && e.name.startsWith('glide')).map((e) => e.name).join(' ')
    return { g1, after, ev, m: s.move }
  `)
  t.expect(r.g1 === 'glide' && r.after.move === 'ground' && r.after.glide === 0 && r.after.v === 0 && Math.abs(r.after.yaw - 1) < 1e-6, `滑翔中传送到地面：状态 ${r.after.move}，伞 ${r.after.glide}，速度 ${r.after.v}，朝向照给定`)
  t.expect(r.ev === 'glide:open glide:close', `伞的开合事件仍成对（${r.ev}）`)

  // ── R：镜头回到身后 ──
  await place(t, -8, 30, 0, -1)
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state, rig = game.player.rig
    // 镜头甩到侧后方 1.6 弧度、仰起来
    for (let i = 0; i < 10; i++) { lb.look(0.16, 0.04); mv.run(1 / 60, 60) }
    const off = Math.abs(((rig.yaw - s.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI)
    lb.hold('recenter', true); mv.run(1 / 60, 60); lb.hold('recenter', false)
    const tr = []
    for (let i = 0; i < 40; i++) { mv.run(1 / 60, 60); tr.push(rig.yaw) }
    const after = Math.abs(((rig.yaw - s.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI)
    let dmax = 0
    for (let i = 1; i < tr.length; i++) dmax = Math.max(dmax, Math.abs(tr[i] - tr[i - 1]))
    return { off, after, dmax, pitch: rig.pitch }
  `)
  t.expect(r.off > 1.4 && r.after < 0.03 && r.dmax < 0.25, `R 回正：镜头从偏 ${r2(r.off)} 弧度在 2/3 秒内转回身后（剩 ${r3(r.after)}），每帧最多转 ${r3(r.dmax)}，俯仰回到 ${r2(r.pitch)}`)

  // ── 钻到地形下面 / 数值坏掉：送回最近一次站稳的地方 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const sp = game.world.layout.spawn
    lb.teleport(sp.pos.x, sp.pos.z, undefined, 0); mv.run(1, 120)
    const safe = s.position.clone()
    const t0 = game.time
    s.position.y = game.world.heightAt(s.position.x, s.position.z) - 10
    mv.run(0.2, 120)
    const d1 = s.position.distanceTo(safe), m1 = s.move
    s.velocity.x = NaN
    mv.run(0.2, 120)
    const d2 = s.position.distanceTo(safe), ok = Number.isFinite(s.velocity.x)
    return { d1, d2, m1, ok, n: mv.events.filter((e) => e.t >= t0 && e.name === 'player:respawn').length }
  `)
  t.expect(r.d1 < 1 && r.d2 < 1 && r.ok && r.n === 2, `钻到地下 / 速度变 NaN：都被送回安全点（偏差 ${r2(r.d1)} / ${r2(r.d2)} 米，respawn ×${r.n}）`)
}
