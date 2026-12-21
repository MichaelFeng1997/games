// 乱按：在地形上随机地点、随机输入（方向、跳、冲刺、C、转镜头）各玩 20 秒，共 8 局。
// 不量手感，只抓毛病：钻地（被自救送回）、数值坏掉、状态在短时间里来回切、镜头钻进山里、单步瞬移。
import { open, r2, r3 } from './move-lib.mjs'

export default async function (t, args) {
  await open(t)
  const rounds = Number(args?.rounds || 8)
  const all = []
  for (let k = 0; k < rounds; k++) {
    const r = await t.eval(`
      const mv = window.__mv, s = game.player.state, W = game.world
      // 简单的可复现随机数
      let seed = ${k * 7919 + 17}
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      // 随机地点：界内、干地（偶尔挑水边）
      let x = 0, z = 0
      for (let i = 0; i < 200; i++) {
        x = (rnd() * 2 - 1) * 330; z = (rnd() * 2 - 1) * 330
        if (Math.hypot(x, z) < 330 && (mv.dry(x, z) || rnd() < 0.2)) break
      }
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      lb.teleport(x, z, undefined, rnd() * 6.28); lb.setCam(rnd() * 6.28)
      s.stamina = s.staminaMax; s.exhausted = false
      mv.run(0.3)
      const t0 = game.time
      const e0 = mv.events.length
      let prevSpeed = 0, mx = 0, my = 0, maxStep = 0, camBad = 0, camMin = 99, prev = s.position.clone(), prevMove = s.move
      const N = 20 * 60
      for (let i = 0; i < N; i++) {
        if (i % 20 === 0) {
          // 每 1/3 秒换一次输入：多数时候推着走，偶尔松手
          const a = rnd() * 6.28, m = rnd() < 0.15 ? 0 : 0.4 + rnd() * 0.6
          mx = Math.sin(a) * m; my = Math.cos(a) * m
          lb.move(mx, my)
          lb.hold('sprint', rnd() < 0.35)
          lb.hold('jump', rnd() < 0.25)
          lb.hold('drop', rnd() < 0.05)
        } else if (i % 20 === 6) { lb.hold('jump', false); lb.hold('drop', false) }
        if (rnd() < 0.02) lb.look((rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.2)
        game.step(1 / 60)
        game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
        const p = s.position
        // 单步位移：除了被送回（respawn）之外不该有瞬移
        // 超出速度本身的那部分位移（落地时贴回地面、被推出墙之类）才算“瞬移”
        const d = p.distanceTo(prev) - prevSpeed / 60
        prevSpeed = s.velocity.length()
        if (d > maxStep) { maxStep = d; window.__bigStep = { i, d, from: prevMove, to: s.move, v: s.velocity.length().toFixed(2), vy: s.velocity.y.toFixed(2), y: p.y.toFixed(2) } }
        prev.copy(p); prevMove = s.move
        if (i % 6 === 0) {
          const c = mv.camCheck()
          camMin = Math.min(camMin, c.near)
          if (c.clear < 0.98 || c.near < 0.2) camBad++
        }
        if (!Number.isFinite(p.x + p.y + p.z)) break
      }
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      const ev = mv.events.slice(e0)
      const st = ev.filter((e) => e.name === 'player:state')
      // 来回切：同一对状态在 0.3 秒内 A>B>A>B
      let flips = 0
      for (let i = 3; i < st.length; i++) {
        const a = st[i - 3], b = st[i - 2], c = st[i - 1], d = st[i]
        // 落地即起跳（跳跃缓冲连跳）不算
        const jumped = ev.some((e) => e.name === 'player:jump' && e.t >= a.t && e.t <= d.t)
        if (!jumped && d.t - a.t < 0.3 && a.from === c.from && a.to === c.to && b.from === d.from && b.to === d.to) { flips++; window.__flip = [a, b, c, d].map((e) => e.t.toFixed(3) + ' ' + e.from + '>' + e.to).join(', ') }
      }
      const counts = {}
      for (const e of st) counts[e.to] = (counts[e.to] || 0) + 1
      return { big: window.__bigStep, flip: window.__flip, k: ${k}, x: Math.round(x), z: Math.round(z), maxStep, camBad, camMin, flips, respawn: ev.filter((e) => e.name === 'player:respawn').length,
        changes: st.length, counts, fin: Number.isFinite(s.position.x + s.position.y + s.position.z) }
    `)
    all.push(r)
    if (r.flips || r.maxStep > 0.4) console.log('    ', JSON.stringify(r.big), r.flip || '')
    console.log(`  局 ${r.k}（${r.x},${r.z}）：状态切换 ${r.changes} 次 ${JSON.stringify(r.counts)}，单步超速位移 ${r3(r.maxStep)}，来回切 ${r.flips}，被救回 ${r.respawn}，镜头离表面最近 ${r2(r.camMin)}`)
  }
  t.expect(all.every((r) => r.fin), '数值始终有限')
  t.expect(all.every((r) => r.respawn === 0), `没有被“自救”送回（钻地）：${all.map((r) => r.respawn).join(' ')}`)
  t.expect(all.every((r) => r.flips === 0), `没有 0.3 秒内的状态来回切：${all.map((r) => r.flips).join(' ')}`)
  t.expect(all.every((r) => r.maxStep < 0.4), `没有瞬移（单步位移超出速度的部分最大 ${all.map((r) => r3(r.maxStep)).join(' ')}）`)
  t.expect(all.every((r) => r.camBad === 0), `镜头没有钻进东西、没有被挡（${all.map((r) => r.camBad).join(' ')}）`)
}
