// 在真实山谷里，用真实的输入把设计好的路线一条条走一遍（只有起点是传送过去的）：
//   卷首 → 苔岸（走），卷首 → 赭坡（蹚过河口的浅滩），青崖的一段攀，丹岩的直攀与潭上的上升气流，
//   主峰东线逐段攀登（100 / 160 气），峰顶 → 湖心亭、青崖 → 苔岸的滑翔，沙洲 → 湖心岛的游泳，九曲桥两头。
// 每条路线检查：到了没有、卡在哪里、状态有没有来回切、在歇脚处有没有滑下去、镜头有没有钻进山里。
//
//   node tools/play.mjs tools/scenarios/move-routes.mjs [--only green,ochre,...]
import { BOT, open, r2 } from './move-lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'

export default async function (t, args) {
  await open(t, 't=0.4&pig=all')
  await t.eval(ANALYSE_JS + '; return true')
  await t.eval(BOT)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  // 传送到起点，气力设好
  const start = (x, z, yaw, st = 100, y) =>
    t.eval(`
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      const s = game.player.state
      s.staminaMax = ${st}; s.stamina = ${st}; s.exhausted = false
      lb.teleport(${x}, ${z}, ${y === undefined ? 'undefined' : y}, ${yaw}); lb.setCam(${yaw})
      window.__mv.run(0.5, 60)
      return true
    `)
  // 一段时间里的状态切换：来回切（1 秒内 ≥ 4 次）、在地上 / 攀爬时滑下去
  const flips = (t0) =>
    t.eval(`
      const ev = window.__mv.events.filter((e) => e.name === 'player:state' && e.t >= ${t0})
      let worst = 0, at = null
      for (let i = 0; i < ev.length; i++) { let k = i; while (k + 1 < ev.length && ev[k + 1].t - ev[i].t < 1) k++; if (k - i + 1 > worst) { worst = k - i + 1; at = ev.slice(i, k + 1).map((e) => e.from + '>' + e.to).join(' ') } }
      const count = (a, b) => ev.filter((e) => e.from === a && e.to === b).length
      // 真正的“来回切”：A>B 紧接着 B>A（半秒内），而且这样的折返在 1.5 秒内不止一次
      const rev = []
      for (let i = 1; i < ev.length; i++) if (ev[i].from === ev[i - 1].to && ev[i].to === ev[i - 1].from && ev[i].t - ev[i - 1].t < 0.5) rev.push(ev[i])
      let flap = 0
      for (let i = 0; i < rev.length; i++) { let k = i; while (k + 1 < rev.length && rev[k + 1].t - rev[i].t < 1.5) k++; flap = Math.max(flap, k - i + 1) }
      return { n: ev.length, worst, at, flap, rev: rev.length, slides: count('ground', 'slide'), drops: count('climb', 'air'), resp: window.__mv.events.filter((e) => e.name === 'player:respawn' && e.t >= ${t0}).length }
    `)
  const show = (label, r, f) => {
    console.log(`\n【${label}】 ${r.T} 秒，最低气力 ${Math.round(r.minSt)}，状态切换 ${f.n} 次（1 秒内最多 ${f.worst}，折返 ${f.rev}），ground>slide ${f.slides}，climb>air ${f.drops}`)
    for (const L of r.legs) console.log(`   ${L.ok ? '✓' : '✗'} ${L.name.padEnd(14)} ${String(L.t).padStart(5)} 秒  到 (${L.end.join(', ')})  气 ${L.st0 | 0}→${L.st}${L.rested !== undefined ? '（歇到 ' + Math.round(L.rested) + '）' : ''}${L.why ? '  ' + L.why : ''}`)
    const c = r.cam
    console.log(`   镜头：离表面 ≥ ${r2(c.minNear)}，视线 ${r2(c.minClear)}，离地 ≥ ${r2(c.minAbove)}${c.bad.length ? '  问题：' + JSON.stringify(c.bad) : ''}`)
    if (f.worst >= 4 || f.flap >= 2) console.log(`   1 秒内切换最多的一段：${f.at}`)
    if (args.trans) for (const e of r.trans) console.log('     ' + JSON.stringify(e))
  }
  const walk = async (label, from, to, opts = {}) => {
    const r = await t.eval(`
      const mv = window.__mv
      const p = mv.path(${from[0]}, ${from[1]}, ${to[0]}, ${to[1]}, ${JSON.stringify(opts.path ?? {})})
      if (!p) return { nopath: true }
      const legs = p.map((q, i) => ({ to: q, tol: i === p.length - 1 ? 1.5 : 3, name: i === p.length - 1 ? '终点' : '', sprint: ${!!opts.sprint}, stuckT: 6 }))
      // 中间点只留第一个和卡住的那个，免得太长
      const r = mv.drive(legs)
      r.legs = r.legs.filter((L, i) => i === 0 || !L.ok || L.name)
      r.n = p.length
      return r
    `)
    return r
  }

  // ── 卷首 → 苔岸：绕湖西岸，走 ──
  if (want('green')) {
    const sp = await t.eval(`const L = game.world.layout; return { s: L.spawn.pos.toArray(), g: L.pigments.find(p => p.id === 'green').pos.toArray() }`)
    await start(sp.s[0], sp.s[2], 0)
    const t0 = await t.eval('return game.time')
    const r = await walk('卷首 → 苔岸', [sp.s[0], sp.s[2]], [sp.g[0], sp.g[2]], { sprint: true })
    const f = await flips(t0)
    show('卷首 → 苔岸（走 + 冲刺）', r, f)
    t.expect(!r.stuck && !r.nopath, '卷首 → 苔岸：走到了')
    t.expect(f.flap < 2 && f.resp === 0, `卷首 → 苔岸：没有来回切（折返 ${f.rev}），没有被送回（${f.resp}）`)
  }

  const L = await t.eval(`
    const L = game.world.layout, P = (id) => L.pigments.find((p) => p.id === id).pos.toArray(), M = (id) => L.landmarks.find((m) => m.id === id)
    return { spawn: L.spawn.pos.toArray(), green: P('green'), ochre: P('ochre'), blue: P('blue'), red: P('red'), gold: P('gold'),
      mid: M('mid-pavilion').pos.toArray(), isl: M('lake-pavilion').pos.toArray() }
  `)

  // ── 卷首 → 赭坡：东去，蹚过河口的浅滩（0.5–1 米深） ──
  if (want('ochre')) {
    await start(L.spawn[0], L.spawn[2], 0)
    const t0 = await t.eval('return game.time')
    const r = await walk('卷首 → 赭坡', [L.spawn[0], L.spawn[2]], [L.ochre[0], L.ochre[2]], { sprint: true, path: { maxDepth: 1.05 } })
    const f = await flips(t0)
    const ford = await t.eval(`return window.__mv.events.filter((e) => e.t >= ${t0} && (e.name === 'water:enter' || e.name === 'water:exit' || (e.name === 'player:state' && (e.to === 'swim' || e.from === 'swim')))).map((e) => e.name + (e.to ? ':' + e.to : '')).join(' ')`)
    show('卷首 → 赭坡（蹚浅滩）', r, f)
    console.log('   水：' + ford)
    t.expect(!r.stuck && !r.nopath, '卷首 → 赭坡：走到了')
    t.expect(!/swim/.test(ford), '蹚浅滩：一直站着蹚，没有浮起来游')
    t.expect(f.flap < 2 && f.resp === 0, `卷首 → 赭坡：没有来回切（折返 ${f.rev}），没有被送回（${f.resp}）`)
  }

  // 一段攀：先在起点歇满，再朝终点去（地上走、碰到崖就抓、爬、翻上去、走到终点）
  const pitch = async (label, from, to, st, extra = {}) => {
    await start(from[0], from[1], Math.atan2(-(to[0] - from[0]), -(to[1] - from[1])), st)
    const t0 = await t.eval('return game.time')
    const r = await t.eval(`return window.__mv.drive([{ to: ${JSON.stringify(to)}, tol: ${extra.tol ?? 2}, name: '${label}', maxT: 60, stuckT: 4 }])`)
    const f = await flips(t0)
    show(label, r, f)
    return { r, f }
  }

  // ── 青崖：一段 18.9 米 ──
  if (want('blue')) {
    const { r, f } = await pitch('青崖 一段攀', [-211, -228], [L.blue[0], L.blue[2], L.blue[1]], 100)
    t.expect(!r.stuck, '青崖：100 气力爬上去了')
    t.expect(f.flap < 2 && f.drops === 0, `青崖：没有中途脱手（${f.drops}），没有来回切（折返 ${f.rev}）`)
  }
  // ── 丹岩：潭边直攀 21.3 米 ──
  if (want('red')) {
    const { r, f } = await pitch('丹岩 潭边直攀', [51, -167], [L.red[0], L.red[2], L.red[1]], 100)
    t.expect(!r.stuck, '丹岩：100 气力从潭边爬上去了')
    t.expect(f.flap < 2 && f.drops === 0, `丹岩：没有中途脱手（${f.drops}），没有来回切（折返 ${f.rev}）`)
  }

  // ── 主峰东线：从半山亭起，逐段攀到峰顶（路线取 world-lib 的分析：歇脚处 → 爬 → 歇脚处） ──
  // 每段先在下面的歇脚处歇满（真人会这样做），再爬；段与段之间的走路用 mv.path 找。
  const summit = async (label, st) => {
    const segs = await t.eval(`
      const A = window.__wa, g = ${JSON.stringify(L.gold)}
      return A.route(${st}, g[0], g[2], 2, { block: (x, z) => z > -270 && z < -150 && x > -70 && x < 115 })
    `)
    if (!segs) return t.expect(false, `${label}：分析图上找不到路线`)
    // 从半山亭附近的第一处歇脚开始
    const first = segs.findIndex((sg) => Math.hypot(sg.from[0] - L.mid[0], sg.from[1] - L.mid[2]) < 40)
    const use = segs.slice(Math.max(0, first))
    console.log(`\n${label}：${use.length} 段 ` + use.map((sg) => sg.climb).join(' / '))
    await start(use[0].from[0], use[0].from[1], Math.atan2(-(use[0].to[0] - use[0].from[0]), -(use[0].to[1] - use[0].from[1])), st)
    const t0 = await t.eval('return game.time')
    const r = await t.eval(`
      const mv = window.__mv, S = game.player.state, segs = ${JSON.stringify(use)}
      const legs = []
      let cur = null
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[i]
        legs.push({ to: [sg.from[0], sg.from[1], sg.from[2]], tol: 2, name: '到第' + (i + 1) + '段起点', stuckT: 6 })
        legs.push({ to: [sg.to[0], sg.to[1], sg.to[2]], tol: 2, rest: true, name: '第' + (i + 1) + '段 ' + sg.climb + '米', maxT: 60, stuckT: 4 })
      }
      legs.push({ to: [${L.gold[0]}, ${L.gold[2]}, ${L.gold[1]}], tol: 2, name: '峰顶', stuckT: 6 })
      return mv.drive(legs)
    `)
    const f = await flips(t0)
    show(label, r, f)
    return { r, f }
  }
  if (want('gold')) {
    for (const st of [100, 160]) {
      const { r, f } = await summit(`主峰东线（${st} 气）`, st)
      if (!r) continue
      t.expect(!r.stuck, `主峰东线 ${st} 气：登顶`)
      t.expect(f.flap < 2 && f.drops === 0 && f.resp === 0, `主峰东线 ${st} 气：没有脱手（${f.drops}）、没有来回切（折返 ${f.rev}）`)
    }
  }

  // ── 丹岩：乘潭上的上升气流（水沫）升起来，飘到丹岩的台上 ──
  if (want('updraft')) {
    const up = await t.eval(`const u = game.world.layout.updrafts.find((u) => Math.hypot(u.pos.x - 36, u.pos.z + 172) < 6); return [u.pos.x, u.pos.y, u.pos.z, u.radius, u.height]`)
    // 起点：潭东岸、离水边几步
    await start(54, -167, Math.atan2(-(up[0] - 54), -(up[2] + 167)), 100)
    const t0 = await t.eval('return game.time')
    const r = await t.eval(`return window.__mv.drive([
      { to: [${up[0]}, ${up[2]}, ${L.red[1] + 5}], until: 'alt', glide: true, openAt: 0.95, jumpAtWater: true, hover: true, name: '跳进气流升起', maxT: 30, stuckT: 6 },
      { to: [${L.red[0]}, ${L.red[2]}, ${L.red[1]}], tol: 2.5, name: '飘到丹岩', maxT: 20, stuckT: 6 },
    ])`)
    const f = await flips(t0)
    const top = await t.eval(`return Math.max(...window.__mv.events.filter(() => false).map(() => 0), 0)`)
    show('丹岩 乘潭上气流', r, f)
    t.expect(!r.stuck, '潭上气流：升到丹岩之上并落在台上')
  }

  // ── 滑翔：峰顶南沿 → 湖心亭（200 气，收尾时的气量），青崖 → 苔岸（100 气） ──
  const glide = async (label, from, to, st, yaw) => {
    await start(from[0], from[1], yaw ?? Math.atan2(-(to[0] - from[0]), -(to[1] - from[1])), st)
    const t0 = await t.eval('return game.time')
    const r = await t.eval(`return window.__mv.drive([{ to: ${JSON.stringify(to)}, tol: 5, glide: true, name: '${label}', maxT: 120, stuckT: 8 }])`)
    const f = await flips(t0)
    const ev = await t.eval(`return window.__mv.events.filter((e) => e.t >= ${t0} && /glide|land|water|exhausted/.test(e.name)).map((e) => e.name + (e.speed !== undefined ? '(' + e.speed + ')' : '')).join(' ')`)
    show(label, r, f)
    console.log('   事件：' + ev)
    return { r, f, ev }
  }
  if (want('glide')) {
    // 落点：亭子东南边的岛上空地（瞄亭子正中会落在亭顶上——那也行，但这里检查的是“飞到岛上”）
    const land = await t.eval(`const x = ${L.isl[0]} + 7, z = ${L.isl[2]} + 5; return [x, z, game.world.heightAt(x, z)]`)
    let g = await glide('峰顶 → 湖心亭', [55, -299], land, 200)
    t.expect(!g.r.stuck, '峰顶 → 湖心亭：滑翔落在岛上')
    t.expect(!/exhausted/.test(g.ev), '峰顶 → 湖心亭：200 气没有耗尽')
    g = await glide('青崖 → 苔岸', [L.blue[0], L.blue[2]], [L.green[0], L.green[2], L.green[1]], 100)
    t.expect(!g.r.stuck, '青崖 → 苔岸：100 气滑翔到了')
    t.expect(!/exhausted/.test(g.ev), '青崖 → 苔岸：100 气没有耗尽')
  }

  // ── 游泳：沙洲 → 湖心岛（约 40 米深水） ──
  if (want('swim')) {
    await start(-64, 82, Math.atan2(-(L.isl[0] + 64), -(L.isl[2] - 82)), 100)
    const t0 = await t.eval('return game.time')
    const r = await t.eval(`return window.__mv.drive([{ to: [${L.isl[0]}, ${L.isl[2]}], tol: 3, name: '游到湖心岛', maxT: 60, stuckT: 6 }])`)
    const f = await flips(t0)
    show('沙洲 → 湖心岛（游）', r, f)
    t.expect(!r.stuck && f.resp === 0, `游到湖心岛并上了岸（被送回 ${f.resp} 次）`)
  }

  // ── 九曲桥两头：半岛尖（走得到），岛上那头（从亭子走得到）──（桥本身是布景，另做）
  if (want('bridge')) {
    const br = await t.eval(`const b = game.world.layout.landmarks.find((m) => m.name === '九曲桥'); return [b.pos.toArray(), b.end ? b.end.toArray() : null]`)
    await start(L.spawn[0], L.spawn[2], 0)
    let t0 = await t.eval('return game.time')
    let r = await walk('卷首 → 九曲桥（半岛那头）', [L.spawn[0], L.spawn[2]], [br[0][0], br[0][2]], { sprint: true, path: { maxDepth: 1.05 } })
    let f = await flips(t0)
    show('卷首 → 九曲桥半岛那头', r, f)
    t.expect(!r.stuck && !r.nopath, '九曲桥半岛那头：走得到')
    if (br[1]) {
      await start(L.isl[0], L.isl[2], 0)
      t0 = await t.eval('return game.time')
      r = await walk('湖心亭 → 九曲桥（岛上那头）', [L.isl[0], L.isl[2]], [br[1][0], br[1][2]])
      f = await flips(t0)
      show('湖心亭 → 九曲桥岛上那头', r, f)
      t.expect(!r.stuck && !r.nopath, '九曲桥岛上那头：走得到')
    }
  }
}
