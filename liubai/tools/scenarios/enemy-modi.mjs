// 墨滴的检查。
//   node tools/play.mjs tools/scenarios/enemy-modi.mjs [--hz 30,60,144] [--only fling,puddle,wall,leash,edge,flock,dianhua,moss]
//
//   fling    起手是一道单线预警（path 两个点、kind 'line'），600 毫秒（± 一个子步）后出手；起手时身子越抻越长；
//            甩出去身子真的往前弹；打着主角（god 下也记一次命中）。每个帧率各一遍
//   puddle   打散后地上一摊墨：走进去变慢（≤ 0.65 倍），每秒掉约 4 点形；走出来恢复；god 时不掉形；
//            只剩 1 点形时不再掉（墨摊不致死）；淡彩（assist.damageTaken 0.5）掉一半。每个帧率各一遍
//   wall     擂台的墙上：手按在墨里爬，耗气 ×2（同一段横爬，前后对比）；主角在崖上时墨滴去崖脚，单线起手，往他手边甩一团墨。每个帧率各一遍
//   leash    主角离开生成处 40 米以外：墨滴淡出、回到生成处、满墨、发呆；30 米处不收稿。每个帧率各一遍
//   edge     边角：顿（hitstop，dt = 0）里两只叠在一起的墨滴不攒推力、顿完不弹开；
//            主角挂在生成处上方 10 米的崖上（够不着）：墨滴收稿一次以后不再反复惊起、淡出淡入
//   flock    一只看见主角惊了，身边 7 米内发呆的跟着惊；更远的不惊
//   dianhua  打破 → 炭稿 → 点化：enemy:resolve how 'dianhua'，留下苔点（scenery 'moss'，位置在点化处），墨摊收进去，
//            歇处 reset 也不回来；不点化：2.5 秒后淡去（how 'fade'）
//   moss     真存档（不开 harness）：点化以后 commit、刷新页面，苔点还在原处

const C = [-186, 345] // 平地（坡 < 0.04）
const KEY = 'liubai.save.v2'
const r2 = (x) => Math.round(x * 100) / 100

const PAGE = `
const m = (window.__md = {})
m.run = (seconds, hz) => { const n = Math.max(1, Math.round(seconds * hz)); for (let i = 0; i < n; i++) game.step(1 / hz); return n }
/** 主角的一下：朝最近的活疵打 move */
m.hit = (move) => {
  const P = game.player.state.position
  let best = null, bd = 1e9
  for (const b of game.enemies.list()) { if (b.state === 'resolved') continue; const d = Math.hypot(b.combatant.pos.x - P.x, b.combatant.pos.z - P.z); if (d < bd) { bd = d; best = b } }
  if (!best) return null
  const me = game.combat.list.find((c) => c.id === 'player')
  const yaw = Math.atan2(-(best.combatant.pos.x - P.x), -(best.combatant.pos.z - P.z))
  game.combat.strike(me, game.combat.moves[move], yaw)
  return { id: best.combatant.id, state: best.state, ink: best.combatant.ink }
}
/** 跑 seconds 秒，记主角每帧的水平速度 */
m.speeds = (seconds, hz) => {
  const s = game.player.state, out = []
  const n = Math.round(seconds * hz)
  let last = s.position.clone()
  for (let i = 0; i < n; i++) { game.step(1 / hz); out.push(Math.hypot(s.position.x - last.x, s.position.z - last.z) * hz); last.copy(s.position) }
  return out
}
return true
`

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  const open = async (q = `pos=${C[0]},${C[1]}&t=0.42`, opts) => {
    await t.open(q, opts)
    await t.eval(PAGE)
  }
  const place = async (x, z, yaw = 0) => {
    await t.call('teleport', x, z, undefined, yaw)
    await t.eval(`game.player.state.velocity.set(0, 0, 0)`)
  }
  const evs = async (since, names) => (await t.call('combatEvents', since)).filter((e) => !names || names.includes(e.name))
  const seq = async () => t.eval(`const l = lb.combatEvents(0); return l.length ? l[l.length - 1].seq : 0`)

  // ───────────── 起手与甩 ─────────────
  if (want('fling')) {
    for (const hz of HZ) {
      console.log(`— 起手与甩（${hz} Hz）—`)
      await open()
      await place(C[0], C[1])
      await t.eval(`lb.god(true); lb.freeze(true)`)
      const s0 = await seq()
      const e = await t.call('spawn', 'modi', C[0], C[1] - 6, { yaw: 0 })
      // 等到起手
      const r = await t.eval(`
        const b = lb.enemy('${e.id}'); const hz = ${hz}; const out = { stretch: [] }
        for (let i = 0; i < hz * 8 && b.state !== 'windup'; i++) game.step(1 / hz)
        out.found = b.state === 'windup'
        const p0 = b.combatant.pos.clone()
        // 起手期间：每帧记抻长了多少（预警进度）
        const tele = game.combat.telegraphs.find((x) => x.spec.owner === '${e.id}')
        out.spec = tele ? { kind: tele.spec.kind, ms: tele.spec.ms, n: tele.spec.path ? tele.spec.path.length : 0, len: tele.spec.path ? Math.hypot(tele.spec.path[1].x - tele.spec.path[0].x, tele.spec.path[1].z - tele.spec.path[0].z) : 0 } : null
        for (let i = 0; i < hz * 2 && b.state === 'windup'; i++) { game.step(1 / hz); out.stretch.push(b.pose.stretch) }
        out.after = b.state
        const p1 = b.combatant.pos.clone()
        for (let i = 0; i < hz * 0.3; i++) game.step(1 / hz)
        const p2 = b.combatant.pos.clone()
        out.lunge = Math.hypot(p2.x - p1.x, p2.z - p1.z)
        out.still = Math.hypot(p1.x - p0.x, p1.z - p0.z)
        return out`)
      t.expect(r.found, `墨滴贴上来、起手了`)
      t.expect(r.spec && r.spec.kind === 'line' && r.spec.n === 2, `预警是一道单线（${JSON.stringify(r.spec)}）`)
      t.expect(r.spec && r.spec.ms === 600, `预警 ${r.spec && r.spec.ms} 毫秒`)
      const log = await evs(s0, ['combat:telegraph', 'combat:swing', 'combat:hit'])
      const tel = log.find((x) => x.name === 'combat:telegraph' && x.payload.owner === e.id)
      const sw = log.find((x) => x.name === 'combat:swing' && x.payload.who === e.id && (!tel || x.seq > tel.seq))
      const sub = 1000 / hz / Math.max(1, Math.ceil(1 / hz / (1 / 120) - 1e-6))
      const dt = tel && sw ? sw.pacedNow - tel.pacedNow : NaN
      t.expect(Math.abs(dt - 600) <= sub + 1e-6, `从起手到出手 ${r2(dt)} 毫秒（600 ± ${r2(sub)}）`)
      t.expect(sw && sw.payload.move === 'modi.fling', `出手的招是 modi.fling（${sw && sw.payload.move}）`)
      const st = r.stretch
      const q = (f) => st[Math.min(st.length - 1, Math.floor(st.length * f))]
      t.expect(st.length > 0 && q(0.25) < q(0.6) && q(0.6) < q(0.95) && q(0.95) > 0.5, `起手时身子越抻越长（${[0.25, 0.6, 0.95].map((f) => r2(q(f))).join(' → ')}）`)
      t.expect(r.still < 0.05, `起手时不挪窝（${r2(r.still)} 米）`)
      t.expect(r.lunge > 0.5 && r.lunge < 2.6, `甩出去身子往前弹了 ${r2(r.lunge)} 米（≤ 2.5）`)
      const hit = log.find((x) => x.name === 'combat:hit' && x.payload.attacker === e.id && x.payload.target === 'player')
      t.expect(hit && hit.payload.outcome === 'hit', `打着主角（${hit && hit.payload.outcome}）`)
    }
  }

  // ───────────── 墨摊 ─────────────
  if (want('puddle')) {
    for (const hz of HZ) {
      console.log(`— 墨摊（${hz} Hz）—`)
      await open()
      await place(C[0], C[1], 0)
      await t.eval(`lb.ai(false); lb.god(false)`)
      // 一只墨滴在主角前 1.3 米，打两下打散
      await t.call('spawn', 'modi', C[0], C[1] - 1.3)
      await t.eval(`window.__md.run(0.2, ${hz}); window.__md.hit('na'); window.__md.run(0.3, ${hz}); window.__md.hit('na'); window.__md.run(0.6, ${hz})`)
      const info = await t.call('inkInfo')
      const pud = info.marks.find((m) => m.kind === 2)
      t.expect(!!pud, `打散以后地上有一摊墨（${pud ? '半径 ' + r2(pud.radius) + ' 米' : '没有'}）`)
      if (!pud) continue
      // 主角退到墨摊后 4 米，往前走穿过去
      await place(pud.pos[0], pud.pos[2] + 4, 0)
      await t.eval(`lb.inkReset(); const s = game.player.state; s.hp = s.hpMax; lb.move(0, 1)`)
      const sp = await t.eval(`return window.__md.speeds(3.2, ${hz})`)
      await t.eval(`lb.move(0, 0)`)
      // 墨摊外：起步之后、到墨摊边之前那一段
      const n = sp.length
      const before = sp.slice(Math.floor(n * 0.12), Math.floor(n * 0.28))
      const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)
      const info2 = await t.call('inkInfo')
      // 在墨摊里的那段：最慢的那段平均
      const win = Math.max(3, Math.round(hz * 0.25))
      let slow = Infinity
      for (let i = 0; i + win <= n; i++) slow = Math.min(slow, avg(sp.slice(i, i + win)))
      const after = avg(sp.slice(n - win))
      t.expect(info2.puddleMs > 150, `踩在墨摊里 ${Math.round(info2.puddleMs)} 毫秒`)
      t.expect(slow <= avg(before) * 0.65, `变慢：墨摊外 ${r2(avg(before))} 米/秒，墨摊里 ${r2(slow)}（${r2(slow / avg(before))} 倍）`)
      t.expect(after > avg(before) * 0.9, `走出来恢复：${r2(after)} 米/秒`)
      // 站在里面一秒：掉形
      await place(pud.pos[0], pud.pos[2], 0)
      const hp = await t.eval(`lb.inkReset(); const s = game.player.state; s.hp = s.hpMax; window.__md.run(1, ${hz}); return [s.hpMax - s.hp, lb.inkInfo().hpDrained, lb.inkInfo().slow]`)
      t.expect(hp[0] > 2 && hp[0] < 4.5, `站一秒掉形 ${r2(hp[0])}（约 4 × 墨的劲，此刻减速到 ${r2(hp[2])}）`)
      // 只剩一点形：墨摊不致死（站 3 秒，形停在 1）
      const low = await t.eval(`lb.inkReset(); const s = game.player.state; s.hp = 2.5; window.__md.run(3, ${hz}); return { hp: s.hp, move: s.move }`)
      t.expect(low.hp >= 1 - 1e-9 && low.hp < 1.2, `只剩 2.5 点形时站 3 秒：停在 ${r2(low.hp)}，不致死（${low.move}）`)
      // 淡彩：墨摊掉形跟着 assist.damageTaken 减半
      const easy = await t.eval(`lb.inkReset(); const s = game.player.state; s.hp = s.hpMax; const k0 = game.combat.assist.damageTaken; game.combat.assist.damageTaken = 0.5; window.__md.run(1, ${hz}); game.combat.assist.damageTaken = k0; return s.hpMax - s.hp`)
      t.expect(Math.abs(easy / hp[0] - 0.5) < 0.08, `淡彩（受伤 ×0.5）站一秒掉形 ${r2(easy)}（${r2(easy / hp[0])} 倍）`)
      const god = await t.eval(`lb.god(true); const s = game.player.state; s.hp = s.hpMax; window.__md.run(0.5, ${hz}); return s.hpMax - s.hp`)
      t.expect(god === 0, `god 时不掉形（${god}）`)
      // 墨摊会干：15 秒后没了
      const gone = await t.eval(`window.__md.run(15.5, 30); return lb.inkInfo().marks.filter((m) => m.kind === 2).length`)
      t.expect(gone === 0, `15 秒后墨摊干了、没了（还剩 ${gone}）`)
    }
  }

  // ───────────── 岩壁上的墨 ─────────────
  if (want('wall')) {
    for (const hz of HZ) {
      console.log(`— 岩壁上的墨（${hz} Hz）—`)
      await t.open('lab=combat')
      await t.eval(PAGE)
      await t.eval(`lb.god(true); lb.ai(false)`)
      const W = { x: -2, z: -17, t: 1, y: 400 }
      const face = W.z + W.t / 2
      // 走到墙前顶住、抓上去、往上爬一点
      await t.call('teleport', W.x, face + 2.5, W.y + 0.05, 0)
      const climb = await t.eval(`lb.move(0, 1); window.__md.run(1.6, ${hz}); lb.move(0, 0); window.__md.run(0.3, ${hz}); const s = game.player.state; return { move: s.move, y: s.position.y - ${W.y} }`)
      t.expect(climb.move === 'climb', `抓上墙了（${climb.move}，离地 ${r2(climb.y)} 米）`)
      // 横爬 0.4 秒的耗气：先没墨
      const seg = async (dir) =>
        t.eval(`const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false; lb.move(${dir}, 0); window.__md.run(0.08, ${hz}); const a = s.stamina; window.__md.run(0.32, ${hz}); const b = s.stamina; lb.move(0, 0); window.__md.run(0.1, ${hz}); return { cost: a - b, move: s.move }`)
      const dry = await seg(1)
      t.expect(dry.cost > 0, `没墨时横爬 0.32 秒耗气 ${r2(dry.cost)}`)
      // 墨滴往岩壁甩墨：主角挂在墙上（离地两三米），墨滴在墙下
      await t.eval(`lb.ai(true); const s = game.player.state; s.stamina = s.staminaMax`)
      const s0 = await seq()
      const before = (await t.call('inkInfo')).marks.filter((m) => m.kind === 3).length
      const e = await t.call('spawn', 'modi', W.x + 1.5, face + 4.5, { yaw: 0 })
      const r = await t.eval(`
        const b = lb.enemy('${e.id}'); let wall = false
        for (let i = 0; i < ${hz} * 8; i++) { game.step(1 / ${hz}); if (b.pose.wall) wall = true; if (wall && !b.pose.gob && b.state !== 'windup' && lb.inkInfo().marks.filter((m) => m.kind === 3).length > ${before}) break }
        const s = game.player.state
        const marks = lb.inkInfo().marks.filter((m) => m.kind === 3)
        const last = marks[marks.length - 1]
        return { wall, n: marks.length, d: last ? Math.hypot(last.pos[0] - s.position.x, last.pos[1] - (s.position.y + 1.3), last.pos[2] - s.position.z) : null, move: s.move }`)
      const tel = (await evs(s0, ['combat:telegraph'])).find((x) => x.payload.owner === e.id)
      t.expect(r.wall && tel && tel.payload.kind === 'line', `墨滴在墙下起手往上甩（单线预警：${tel && tel.payload.kind}，${tel && tel.payload.ms} 毫秒）`)
      t.expect(r.n > before && r.d !== null && r.d < 1.2, `墙上多了一团墨，在主角手边 ${r2(r.d)} 米`)
      const hits = (await evs(s0, ['combat:hit'])).filter((x) => x.payload.attacker === e.id)
      t.expect(hits.length === 0, `往墙上甩墨不伤人（${hits.length} 次命中）`)
      const wet2 = await seg(-1)
      t.expect(Math.abs(wet2.cost / dry.cost - 2) < 0.12, `抓着它甩的墨横爬：耗气 ${r2(wet2.cost)}（${r2(wet2.cost / dry.cost)} 倍，要 2）`)
      // 再在手边抹一大块墨（半径 2.5 米），横爬同样一段
      await t.eval(`const s = game.player.state; lb.inkSplat(s.position.x, s.position.y + 1.3, ${face} + 0.02, 0, 0, 1, 2.5); window.__md.run(0.2, ${hz})`)
      const wet = await seg(1)
      t.expect(wet.move === 'climb', `还挂在墙上（${wet.move}）`)
      t.expect(Math.abs(wet.cost / dry.cost - 2) < 0.12, `手按在墨里：耗气 ${r2(wet.cost)}（${r2(wet.cost / dry.cost)} 倍，要 2）`)
    }
  }

  // ───────────── 收稿 ─────────────
  if (want('leash')) {
    for (const hz of HZ) {
      console.log(`— 收稿（${hz} Hz）—`)
      await open()
      await place(C[0], C[1])
      await t.eval(`lb.god(true)`)
      const e = await t.call('spawn', 'modi', C[0] + 6, C[1] - 4, { yaw: 0 })
      // 先让它追过来、打一下（墨少一点）
      await t.eval(`window.__md.run(2.5, ${hz})`)
      const mid = await t.eval(`const b = lb.enemy('${e.id}'); const h = b.pose.home; b.combatant.ink = 9; return { state: b.state, away: Math.hypot(b.combatant.pos.x - h[0], b.combatant.pos.z - h[2]) }`)
      t.expect(mid.state !== 'idle' && mid.away > 2, `追过来了（${mid.state}，离家 ${r2(mid.away)} 米）`)
      // 主角走远：45 米
      await place(C[0] - 45, C[1] + 6)
      const r = await t.eval(`
        const b = lb.enemy('${e.id}'); const h = b.pose.home; let faded = 0
        for (let i = 0; i < ${hz} * 1.5; i++) { game.step(1 / ${hz}); faded = Math.max(faded, b.pose.fade) }
        return { state: b.state, ink: b.combatant.ink, away: Math.hypot(b.combatant.pos.x - h[0], b.combatant.pos.z - h[2]), faded, fade: b.pose.fade, withdraw: b.pose.withdraw }`)
      t.expect(r.faded > 0.9, `淡出了（最淡 ${r2(r.faded)}）`)
      t.expect(r.away < 0.05 && r.state === 'idle', `回到生成处发呆（离家 ${r2(r.away)} 米，${r.state}）`)
      t.expect(r.ink === 20 && r.fade === 0 && r.withdraw === 0, `满墨、淡回来了（墨 ${r.ink}，淡 ${r.fade}）`)
      const toks = await t.eval(`return game.combat.tokens.length`)
      t.expect(toks === 0, `令牌交回了（${toks}）`)
      // 反面：主角一步步把它引到离生成处 30 米（收稿半径 40 米以内；每步 6 米，不超过它 22 米的放弃距离），不收稿
      await t.eval(`for (const b of [...game.enemies.list()]) lb.despawn(b.combatant.id)`)
      await place(C[0], C[1])
      const e2 = await t.call('spawn', 'modi', C[0] + 6, C[1] - 4, { yaw: 0 })
      await t.eval(`window.__md.run(1.5, ${hz})`)
      let w = 0
      for (let k = 1; k <= 5; k++) {
        await place(C[0] + 6 - 6 * k, C[1] - 4)
        w = Math.max(w, await t.eval(`const b = lb.enemy('${e2.id}'); let w = 0; for (let i = 0; i < ${hz} * 1.5; i++) { game.step(1 / ${hz}); w = Math.max(w, b.pose.withdraw) } return w`))
      }
      const near = await t.eval(`const b = lb.enemy('${e2.id}'), h = b.pose.home, P = game.player.state.position; return { state: b.state, home: Math.hypot(P.x - h[0], P.z - h[2]), away: Math.hypot(b.combatant.pos.x - h[0], b.combatant.pos.z - h[2]) }`)
      t.expect(w === 0 && near.state !== 'idle', `主角离生成处 ${r2(near.home)} 米（墨滴跟到 ${r2(near.away)} 米）：不收稿，接着追（${near.state}）`)
    }
  }

  // ───────────── 边角 ─────────────
  if (want('edge')) {
    for (const hz of HZ) {
      console.log(`— 顿与崖上（${hz} Hz）—`)
      await open()
      await place(C[0], C[1])
      await t.eval(`lb.god(true); lb.ai(false)`)
      await t.call('spawn', 'modi', C[0] + 3, C[1] - 3, { id: 'pa' })
      await t.call('spawn', 'modi', C[0] + 3.02, C[1] - 3, { id: 'pb' })
      const pop = await t.eval(`
        const a = lb.enemy('pa'), b = lb.enemy('pb')
        const gap = () => Math.hypot(a.combatant.pos.x - b.combatant.pos.x, a.combatant.pos.z - b.combatant.pos.z)
        const g0 = gap()
        game.pace.hold(150, 0)
        for (let i = 0; i < Math.ceil(0.2 * ${hz}); i++) game.step(1 / ${hz})
        const g1 = gap()
        let jump = 0, last = g1
        for (let i = 0; i < ${hz}; i++) { game.step(1 / ${hz}); const g = gap(); jump = Math.max(jump, g - last); last = g }
        return { g0, g1, jump, end: last }`)
      t.expect(pop.jump < 0.15, `顿里叠着的两只：顿完一帧最多分开 ${r2(pop.jump)} 米（${r2(pop.g0)} → ${r2(pop.end)}，不一下子弹开）`)
      // 崖上：主角挂在生成处正上方 10 米（攀爬中）。20 秒里最多收稿一次
      await t.eval(`for (const b of [...game.enemies.list()]) lb.despawn(b.combatant.id); lb.ai(true); lb.freeze(true)`)
      const e = await t.call('spawn', 'modi', C[0], C[1] - 4, { yaw: 0 })
      const h = await t.call('heightAt', C[0], C[1])
      await t.call('teleport', C[0], C[1], h + 10)
      await t.call('pose', { move: 'climb' })
      const above = await t.eval(`
        const b = lb.enemy('${e.id}')
        let withdraws = 0, alerts = 0, wasW = false, wasIdle = true
        for (let i = 0; i < ${hz} * 20; i++) {
          game.step(1 / ${hz})
          const w = b.pose.withdraw > 0
          if (w && !wasW) withdraws++
          wasW = w
          const idle = b.state === 'idle'
          if (wasIdle && !idle) alerts++
          wasIdle = idle
        }
        return { withdraws, alerts, state: b.state }`)
      t.expect(above.withdraws <= 1 && above.alerts <= 1, `主角在生成处上方 10 米挂 20 秒：收稿 ${above.withdraws} 次、惊起 ${above.alerts} 次（不反复淡出淡入）`)
    }
  }

  // ───────────── 一只惊了叫醒身边的 ─────────────
  if (want('flock')) {
    console.log('— 成群 —')
    await open()
    await place(C[0], C[1], 0)
    await t.eval(`lb.god(true)`)
    // 一只在 10 米处（看得见主角），一只在它身后 5 米（离主角 15 米，自己看不见），一只再远 9 米
    await t.call('spawn', 'modi', C[0], C[1] - 10, { id: 'fl-a', yaw: 0 })
    await t.call('spawn', 'modi', C[0] + 0.5, C[1] - 15, { id: 'fl-b', yaw: 0 })
    await t.call('spawn', 'modi', C[0] - 0.5, C[1] - 24, { id: 'fl-c', yaw: 0 })
    const r = await t.eval(`window.__md.run(0.3, 60); return ['fl-a', 'fl-b', 'fl-c'].map((id) => lb.enemy(id).state)`)
    t.expect(r[0] !== 'idle', `近的那只惊了（${r[0]}）`)
    t.expect(r[1] !== 'idle', `它身后 5 米那只跟着惊（${r[1]}）`)
    t.expect(r[2] === 'idle', `再远的不惊（${r[2]}）`)
  }

  // ───────────── 破、点化、苔点、淡去 ─────────────
  if (want('dianhua')) {
    console.log('— 破与点化 —')
    await open()
    await place(C[0], C[1], 0)
    await t.eval(`lb.god(true); lb.ai(false)`)
    const s0 = await seq()
    const e = await t.call('spawn', 'modi', C[0], C[1] - 1.3, { id: 'modi-dh' })
    await t.eval(`window.__md.run(0.2, 60); window.__md.hit('na'); window.__md.run(0.3, 60); window.__md.hit('na'); window.__md.run(0.5, 60)`)
    const br = await t.eval(`const b = lb.enemy('${e.id}'); return { state: b.state, charcoal: b.pose.charcoal, puddles: lb.inkInfo().marks.filter((m) => m.kind === 2).length, pos: b.combatant.pos.toArray() }`)
    t.expect(br.state === 'broken' && br.charcoal > 0.8, `破了：炭稿（${br.state}，${r2(br.charcoal)}）`)
    const brk = (await evs(s0, ['enemy:break'])).find((x) => x.payload.id === e.id)
    t.expect(!!brk, 'enemy:break')
    // strike 开一道挥，后面的子步才判（'immune' 也是那时才发）：推进一会儿再读
    const im = await t.eval(`const r = window.__md.hit('na'); window.__md.run(0.2, 60); return r`)
    const log1 = (await evs(s0, ['combat:hit'])).filter((x) => x.payload.target === e.id)
    t.expect(log1[log1.length - 1].payload.outcome === 'immune' && im.state === 'broken', `破了以后别的招打不着（${log1[log1.length - 1].payload.outcome}）`)
    await t.eval(`window.__md.hit('dianhua'); window.__md.run(0.1, 60)`)
    const res = (await evs(s0, ['enemy:resolve'])).find((x) => x.payload.id === e.id)
    t.expect(res && res.payload.how === 'dianhua' && res.payload.cls === 'cheng', `点化：enemy:resolve（${res && res.payload.how}，${res && res.payload.cls}）`)
    const sc = await t.call('sceneryList')
    const moss = sc.find((x) => x.id === e.id)
    t.expect(moss && moss.kind === 'moss', `留下一处苔点（${moss && moss.kind}）`)
    t.expect(moss && Math.hypot(moss.pos[0] - br.pos[0], moss.pos[2] - br.pos[2]) < 0.5, `苔点在点化处`)
    const saved = await t.eval(`return game.save.data.scenery && game.save.data.scenery['${e.id}']`)
    t.expect(Array.isArray(saved) && saved[0] === 'moss', `记进存档 save.data.scenery（${JSON.stringify(saved)}）`)
    const later = await t.eval(`window.__md.run(1.2, 60); const b = lb.enemy('${e.id}'); b.reset(); window.__md.run(0.5, 60); return { state: b.state, puddles: lb.inkInfo().marks.filter((m) => m.kind === 2).length, fade: b.pose.fade, mesh: !!game.scene.getObjectByName('enemy-moss') }`)
    t.expect(later.puddles === 0, `墨摊收进苔点里了（还剩 ${later.puddles}）`)
    t.expect(later.state === 'resolved', `歇处 reset 也不回来（${later.state}）`)
    t.expect(later.mesh, '苔点画出来了（enemy-moss）')
    // 不点化：2.5 秒后淡去
    const s1 = await seq()
    const f = await t.call('spawn', 'modi', C[0] + 0.5, C[1] - 1.3, { id: 'modi-fade' })
    await t.eval(`window.__md.hit('na'); window.__md.run(0.3, 60); window.__md.hit('na'); window.__md.run(0.2, 60)`)
    const fb = (await evs(s1, ['enemy:break'])).find((x) => x.payload.id === f.id)
    await t.eval(`window.__md.run(2.6, 60)`)
    const fr = (await evs(s1, ['enemy:resolve'])).find((x) => x.payload.id === f.id)
    t.expect(fb && fr && fr.payload.how === 'fade', `不点化：淡去（${fr && fr.payload.how}）`)
    t.expect(fb && fr && Math.abs(fr.pacedNow - fb.pacedNow - 2500) < 20, `破到淡去 ${fb && fr ? r2(fr.pacedNow - fb.pacedNow) : '—'} 毫秒（2500）`)
    const sc2 = await t.call('sceneryList')
    t.expect(!sc2.some((x) => x.id === f.id), '淡去的不留苔点')
    const rb = await t.eval(`const b = lb.enemy('${f.id}'); b.reset(); window.__md.run(0.2, 60); return { state: b.state, ink: b.combatant.ink }`)
    t.expect(rb.state === 'idle' && rb.ink === 20, `淡去的歇处 reset 会长回来（${rb.state}，墨 ${rb.ink}）`)
  }

  // ───────────── 苔点读档还在 ─────────────
  if (want('moss')) {
    console.log('— 苔点读档还在（真存档）—')
    const q = `skipIntro=1&pos=${C[0]},${C[1]}&t=0.42`
    await t.open(q, { harness: false })
    await t.page.evaluate((k) => localStorage.removeItem(k), KEY)
    await t.open(q, { harness: false })
    await t.eval(PAGE)
    await t.page.waitForTimeout(800)
    const phase = await t.eval(`return { phase: lb.flow && lb.flow.phase, busy: !!game.interact.busy }`)
    t.expect(!phase.busy, `直接在画里（${JSON.stringify(phase)}）`)
    await t.eval(`lb.god(true); lb.ai(false)`)
    await t.eval(`const P = game.player.state.position; return lb.spawn('modi', P.x, P.z - 1.3, { id: 'modi-save' })`)
    await t.page.waitForTimeout(300)
    await t.eval(`window.__md.hit('na')`)
    await t.page.waitForTimeout(350)
    await t.eval(`window.__md.hit('na')`)
    await t.page.waitForTimeout(500)
    const st = await t.eval(`return lb.enemy('modi-save').state`)
    await t.eval(`window.__md.hit('dianhua')`)
    await t.page.waitForTimeout(600)
    const before = await t.call('sceneryList')
    const m0 = before.find((x) => x.id === 'modi-save')
    t.expect(st === 'broken' && m0 && m0.kind === 'moss', `点化成苔（${st}，${m0 && m0.kind}）`)
    await t.eval(`game.save.commit()`)
    const raw = await t.page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
    t.expect(raw && raw.scenery && raw.scenery['modi-save'], `存档里有这处苔点（${raw && JSON.stringify(raw.scenery)}）`)
    await t.open(q, { harness: false })
    await t.page.waitForTimeout(1200)
    const after = await t.call('sceneryList')
    const m1 = after.find((x) => x.id === 'modi-save')
    t.expect(m1 && m1.kind === 'moss', `刷新以后苔点还在（${m1 && m1.kind}）`)
    t.expect(m1 && m0 && Math.hypot(m1.pos[0] - m0.pos[0], m1.pos[2] - m0.pos[2]) < 0.01, `在原处（${m1 && m1.pos.map(r2)}）`)
    const mesh = await t.eval(`return !!game.scene.getObjectByName('enemy-moss')`)
    t.expect(mesh, '画出来了')
    if (args.shots) await t.shot('enemy-modi-moss')
    await t.page.evaluate((k) => localStorage.removeItem(k), KEY)
  }
}
