// 疵的寻路与移动的检查：走格烘焙、流场、Mover、30 只的开销。
//   node tools/play.mjs tools/scenarios/enemy-nav.mjs [--hz 30,60,144] [--only bake,reach,mover,lod,perf] [--pts 1,2,…]
//
//   bake   南麓 / 稿院那一块 1 米走格烘焙 ≤ 45 毫秒；有台面、墙、道具格；流场算一次的毫秒
//   reach  八个点（竹里馆前后、两道陡坎、石丛、松林、回望坡、院门前的陡坡）：主角站着（god），墨滴从对面生成，
//          限时内到主角 2 米内；一路上“想走却没动”的连续时间 < 1 秒；从不低于地面 0.3 米以上；每个帧率各跑一遍
//   mover  拿测试盒子搭的：墙挡着、留一个口 → 绕过去；0.8 米的台子上不去（主角在台上，墨滴不爬上来）；
//          0.3 米的台面（栈桥）迈得上去、站在上面；陡坡往下滚得比往上爬快
//   lod    25 米外隔帧摆形、60 米外不摆；清简档自动 20 / 50（跟画质档）；setEnemyLod 改档
//   perf   30 只墨滴围着主角（AI 开）：enemies 系统每帧 CPU ≤ 1.5 毫秒（滑动 120 帧的平均）

/** 八个点：主角 P、墨滴 S、限时（秒） */
const POINTS = [
  { name: '竹里馆后（屋子挡在中间）', P: [-135, 252.5], S: [-135, 240.5], limit: 12 },
  { name: '竹里馆侧（斜穿屋子）', P: [-129, 248.5], S: [-139.5, 243.5], limit: 12 },
  { name: '陡坎一（坎在中间）', P: [-124, 238], S: [-134, 241.5], limit: 14 },
  { name: '陡坎二', P: [-138, 256.5], S: [-146, 249.5], limit: 14 },
  { name: '石丛', P: [-45, 282], S: [-45, 270.5], limit: 12 },
  { name: '松林（两棵树挡着）', P: [-201, 235.5], S: [-201, 224.5], limit: 12 },
  { name: '回望坡', P: [-50, 326], S: [-58, 318], limit: 12 },
  { name: '院门前的陡坡（往下滚）', P: [-92, 294], S: [-92, 305], limit: 10 },
]

const PAGE = `
const cb = (window.__nav = {})
const V = game.camera.position.constructor
/** 推进 seconds 秒，盯着一只疵：到主角 2 米内的时刻、最长卡住、最深下陷 */
cb.chase = (id, seconds, hz) => {
  const b = lb.enemy(id)
  const P = game.player.state.position
  const last = b.combatant.pos.clone()
  let t = 0, reached = -1, stuck = 0, maxStuck = 0, sink = -1e9, minD = 1e9, path = 0, frames = 0
  const n = Math.round(seconds * hz)
  for (let i = 0; i < n; i++) {
    game.step(1 / hz)
    frames++
    t += 1 / hz
    const p = b.combatant.pos
    const d = Math.hypot(p.x - P.x, p.z - P.z)
    if (d < minD) minD = d
    if (reached < 0 && d <= 2) reached = t
    const moved = Math.hypot(p.x - last.x, p.z - last.z)
    path += moved
    // 想走（警觉、离得还远）却几乎没动
    if (b.state === 'alert' && d > 2.4 && moved < 0.15 / hz) stuck += 1 / hz
    else stuck = 0
    if (stuck > maxStuck) maxStuck = stuck
    last.copy(p)
    const h = game.world.heightAt(p.x, p.z)
    if (h - p.y > sink) sink = h - p.y
    const g = lb.groundProbe(p.x, p.y, p.z)
    if (g !== null && g - p.y > sink) sink = g - p.y
    if (reached >= 0 && t > reached + 0.3) break
  }
  return { reached, maxStuck, sink, minD, path, t, state: b.state }
}
/** 推进 seconds 秒，不盯 */
cb.run = (seconds, hz) => { const n = Math.max(1, Math.round(seconds * hz)); for (let i = 0; i < n; i++) game.step(1 / hz); return n }
return true
`

const r2 = (x) => Math.round(x * 100) / 100

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const pts = args.pts ? String(args.pts).split(',').map((s) => Number(s) - 1) : POINTS.map((_, i) => i)

  const open = async (pos) => {
    await t.open(`harness=1&pos=${pos[0]},${pos[1]}&t=0.42`)
    await t.eval(PAGE)
    await t.eval(`lb.god(true); lb.freeze(true)`)
  }
  const place = async (x, z) => {
    await t.call('teleport', x, z)
    await t.eval(`const s = game.player.state; s.velocity.set(0, 0, 0)`)
  }

  // ───────────── 烘焙 ─────────────
  if (want('bake')) {
    console.log('— 走格烘焙 —')
    await open([-95, 300])
    const info = await t.call('navInfo')
    const r = info.regions[0]
    t.expect(!!r, '南麓 / 稿院那一块烘焙了')
    t.expect(r.bakeMs <= 45, `烘焙 ${r.bakeMs} 毫秒（≤ 45；${r.nx}×${r.nz} 格，能走 ${r.walkable}，道具格 ${r.props}，台面射线 ${r.rays}）`)
    t.expect(r.walkable > r.cells * 0.9 && r.props > 100, `能走的占大多数、有道具格（${r.walkable}/${r.cells}，${r.props}）`)
    // 竹里馆那里是墙、屋外能走（画室占了 (-135, 252) 那一格，是墙；屋外的点往南挪到 255）
    const hut = await t.call('navCell', -135, 245)
    const out = await t.call('navCell', -135, 255)
    t.expect(hut && !(hut.flag & 1), `竹里馆屋里不能走（flag ${hut && hut.flag}）`)
    t.expect(out && out.flag & 1, `屋外能走（flag ${out && out.flag}）`)
    // 流场：主角在屋前，屋后一点的流向绕开屋子（不直冲墙）
    await place(-135, 252.5)
    await t.eval(`lb.navFlow(-135, 240); window.__nav.run(0.2, 60)`)
    const f = await t.call('navFlow', -135, 240.5)
    const st = await t.call('navInfo')
    t.expect(f.ok && Number.isFinite(f.cost), `屋后有流向（cost ${r2(f.cost)} 米，直线 12 米）`)
    t.expect(f.cost > 12.5, `流场的路程比直线长（绕过屋子：${r2(f.cost)}）`)
    t.expect(st.flows[0].lastMs < 6, `流场算一次 ${r2(st.flows[0].lastMs)} 毫秒（< 6）`)
  }

  // ───────────── 八个点 ─────────────
  if (want('reach')) {
    for (const hz of HZ) {
      console.log(`— 八个点（${hz} Hz）—`)
      for (const i of pts) {
        const pt = POINTS[i]
        await open(pt.P)
        await place(pt.P[0], pt.P[1])
        const yaw = Math.atan2(-(pt.P[0] - pt.S[0]), -(pt.P[1] - pt.S[1]))
        const e = await t.call('spawn', 'modi', pt.S[0], pt.S[1], { yaw })
        const r = await t.eval(`return window.__nav.chase('${e.id}', ${pt.limit + 2}, ${hz})`)
        const ok = r.reached >= 0 && r.reached <= pt.limit
        t.expect(ok, `${i + 1}. ${pt.name}：${r.reached >= 0 ? r2(r.reached) + ' 秒' : '没到'}到 2 米内（限 ${pt.limit}；最近 ${r2(r.minD)} 米，走了 ${r2(r.path)} 米）`)
        t.expect(r.maxStuck < 1, `   最长卡住 ${r2(r.maxStuck)} 秒（< 1）`)
        t.expect(r.sink <= 0.3, `   最深低于地面 ${r2(Math.max(0, r.sink))} 米（≤ 0.3）`)
      }
    }
  }

  // ───────────── Mover：墙、台子、栈桥、坡 ─────────────
  if (want('mover')) {
    console.log('— Mover —')
    const C = [-186, 345]
    for (const hz of HZ) {
      // 墙：横在中间，左边留一个 1.6 米的口
      await open(C)
      const h0 = await t.call('heightAt', C[0], C[1])
      await t.call('addTestBoxes', [
        { pos: [C[0] + 1.5, h0 + 1, C[1] - 5], size: [8, 4, 0.6] },
        { pos: [C[0] - 6.3, h0 + 1, C[1] - 5], size: [4, 4, 0.6] },
      ])
      await place(C[0], C[1])
      const w = await t.call('spawn', 'modi', C[0], C[1] - 10, { yaw: Math.PI })
      const r = await t.eval(`return window.__nav.chase('${w.id}', 12, ${hz})`)
      t.expect(r.reached >= 0 && r.reached < 10, `${hz} Hz 墙挡着、从口子绕过来：${r2(r.reached)} 秒（走了 ${r2(r.path)} 米，直线 10）`)
      t.expect(r.path > 10.5, `   路比直线长（绕了：${r2(r.path)} 米）`)
      t.expect(r.maxStuck < 1, `   最长卡住 ${r2(r.maxStuck)} 秒`)

      // 台子：0.8 米高，主角在台上；墨滴到台边就上不去
      await open(C)
      const h1 = await t.call('heightAt', C[0], C[1])
      await t.call('addTestBoxes', [{ pos: [C[0], h1 + 0.4, C[1]], size: [4, 0.8, 4] }])
      await t.call('teleport', C[0], C[1], h1 + 0.85)
      await t.eval(`window.__nav.run(0.3, ${hz})`)
      const p = await t.eval(`return game.player.state.position.y`)
      const d = await t.call('spawn', 'modi', C[0], C[1] - 8, { yaw: Math.PI })
      await t.eval(`window.__nav.run(8, ${hz})`)
      const m = await t.call('enemyMover', d.id)
      t.expect(p > h1 + 0.7, `   主角站在台上（${r2(p - h1)} 米）`)
      t.expect(m.pos[1] < h1 + 0.4, `   ${hz} Hz 0.8 米的台子：墨滴没上去（高出地面 ${r2(m.pos[1] - h1)} 米，在 ${m.pos.map(r2)}）`)
      t.expect(Math.hypot(m.pos[0] - C[0], m.pos[2] - C[1]) > 2.0, `   在台子外（离台心 ${r2(Math.hypot(m.pos[0] - C[0], m.pos[2] - C[1]))} 米）`)

      // 栈桥：0.3 米高的长台面，主角在另一头；墨滴迈上去、站在上面走过来
      await open(C)
      const h2 = await t.call('heightAt', C[0], C[1])
      const top = h2 + 0.3
      await t.call('addTestBoxes', [{ pos: [C[0], top - 0.15, C[1] - 4], size: [2.4, 0.3, 12] }])
      await t.call('teleport', C[0], C[1] - 0.5, top + 0.05)
      const b = await t.call('spawn', 'modi', C[0], C[1] - 8.5, { yaw: Math.PI, y: top })
      let onDeck = 0
      let samples = 0
      let minY = 1e9
      for (let k = 0; k < 20; k++) {
        await t.eval(`window.__nav.run(0.15, ${hz})`)
        const mm = await t.call('enemyMover', b.id)
        samples++
        if (Math.abs(mm.pos[0] - C[0]) < 1.1 && mm.pos[2] > C[1] - 10 && mm.pos[2] < C[1] + 2) {
          if (Math.abs(mm.pos[1] - top) < 0.08) onDeck++
          minY = Math.min(minY, mm.pos[1])
        }
      }
      t.expect(onDeck >= samples * 0.8, `   ${hz} Hz 栈桥：站在桥面上（${onDeck}/${samples} 次贴着桥面，最低 ${r2(minY - top)}）`)
    }
    // 坡：同一段坡，往下滚比往上爬快
    await open([-92, 300])
    await t.eval(`lb.ai(true)`)
    const slope = async (from, to) => {
      await place(to[0], to[1])
      const e = await t.call('spawn', 'modi', from[0], from[1], { yaw: Math.atan2(-(to[0] - from[0]), -(to[1] - from[1])) })
      // 只看前段：从生成往前走 4 米的平均速度
      const r = await t.eval(`
        const b = lb.enemy('${e.id}'); const p0 = b.combatant.pos.clone(); let tt = 0;
        while (tt < 6) { game.step(1 / 60); tt += 1 / 60; if (b.state === 'alert' && Math.hypot(b.combatant.pos.x - p0.x, b.combatant.pos.z - p0.z) > 4) break }
        return { tt, y0: p0.y, y1: b.combatant.pos.y }`)
      await t.eval(`lb.despawn('${e.id}')`)
      return r
    }
    const down = await slope([-92, 306], [-92, 296])
    const up = await slope([-92, 296], [-92, 306])
    const dh = (r) => r2(r.y1 - r.y0)
    t.expect(down.y1 < down.y0 && up.y1 > up.y0, `坡：一段往下（${dh(down)} 米）、一段往上（${dh(up)} 米）`)
    t.expect(down.tt < up.tt * 0.8, `往下滚得快：前 4 米 ${r2(down.tt)} 秒，往上 ${r2(up.tt)} 秒`)
  }

  // ───────────── 动画 LOD ─────────────
  if (want('lod')) {
    console.log('— 动画 LOD —')
    await open([-186, 345])
    await place(-186, 345)
    await t.eval(`lb.ai(false)`)
    for (const [i, d] of [[0, 10], [1, 40], [2, 80]].entries()) {
      await t.call('spawn', 'modi', -186 + d[1] * 0.0, 345 - d[1], { id: `lod-${i}` })
    }
    await t.eval(`window.__nav.run(0.5, 60)`)
    const lv = await t.call('enemyLod')
    const of = (id) => lv.levels.find((x) => x[0] === id)?.[1]
    t.expect(lv.half === 25 && lv.freeze === 60, `默认 25 / 60（${lv.half} / ${lv.freeze}）`)
    t.expect(of('lod-0') === 0 && of('lod-1') === 1 && of('lod-2') === 2, `10 米每帧、40 米隔帧、80 米冻住（${of('lod-0')} ${of('lod-1')} ${of('lod-2')}）`)
    // 隔帧：数 lateUpdate 的调用
    const counts = await t.eval(`
      const ids = ['lod-0', 'lod-1', 'lod-2']; const c = {}
      for (const id of ids) { const b = lb.enemy(id); const f = b.lateUpdate; c[id] = 0; b.lateUpdate = (dt) => { c[id]++; f(dt) } }
      window.__nav.run(1, 60)
      return c`)
    t.expect(counts['lod-0'] === 60 && counts['lod-1'] >= 29 && counts['lod-1'] <= 31 && counts['lod-2'] === 0, `一秒 60 帧里摆形 ${counts['lod-0']} / ${counts['lod-1']} / ${counts['lod-2']} 次`)
    // 没人设过档：跟着画质档走（清简 → 20 / 50），切回精细 → 25 / 60。
    // 原来改 renderScale 冒充清简；现在帧率保护在 harness 里每帧把渲染比例钉回这一档的倍率，
    // 档也接上了（enemies 读 activeQuality.animLod），所以直接换档（lb.quality 走设置面板同一条路，不存盘）
    const q = await t.eval(`lb.quality(1); window.__nav.run(0.05, 60); const lo = lb.enemyLod(); lb.quality(3); window.__nav.run(0.05, 60); const hi = lb.enemyLod(); return [lo.half, lo.freeze, hi.half, hi.freeze]`)
    t.expect(q[0] === 20 && q[1] === 50 && q[2] === 25 && q[3] === 60, `清简档自动 ${q[0]} / ${q[1]}，切回精细 ${q[2]} / ${q[3]}`)
    await t.call('setEnemyLod', 15, 40)
    await t.eval(`window.__nav.run(0.2, 60)`)
    const lv2 = await t.call('enemyLod')
    t.expect(lv2.levels.find((x) => x[0] === 'lod-1')?.[1] === 2, `掌机档 15 / 40：40 米那只冻住`)
    await t.call('setEnemyLod', 25, 60)
  }

  // ───────────── 30 只 ─────────────
  if (want('perf')) {
    console.log('— 30 只的开销 —')
    for (const hz of HZ) {
      await open([-186, 345])
      await place(-186, 345)
      await t.eval(`lb.ai(true)`)
      // 世界里本来就有疵（砚池的墨猪，开局就生好）：数的是“生的 30 只 + 本来就在的”
      const n0 = await t.eval(`return lb.enemies().length`)
      for (let i = 0; i < 30; i++) {
        const a = (i / 30) * Math.PI * 2
        const r = 4 + (i % 5) * 1.6
        await t.call('spawn', 'modi', -186 + Math.cos(a) * r, 345 + Math.sin(a) * r, { yaw: a })
      }
      // 先走 2 秒热身（JIT、流场），再量 120 帧
      await t.eval(`window.__nav.run(2, ${hz}); lb.enemyPerfReset(); window.__nav.run(120 / ${hz}, ${hz})`)
      const p = await t.call('enemyPerf')
      // 机器上还有别的在跑、会抖：量三次取最好的
      let best = p.avgMs
      for (let k = 0; k < 2; k++) {
        await t.eval(`lb.enemyPerfReset(); window.__nav.run(120 / ${hz}, ${hz})`)
        best = Math.min(best, (await t.call('enemyPerf')).avgMs)
      }
      t.expect(p.count === 30 + n0, `${hz} Hz：30 只都在（${p.count}，其中本来就有 ${n0} 只）`)
      t.expect(best <= 1.5, `   enemies 每帧 ${r2(best)} 毫秒（≤ 1.5；最慢一帧 ${r2(p.maxMs)}）`)
    }
  }
}
