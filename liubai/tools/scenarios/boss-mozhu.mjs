// 墨猪的检查：
//   node tools/play.mjs tools/scenarios/boss-mozhu.mjs [--only rules,timing,bot1,bot2,brawl,leave,fall,reload,win,refuse] [--hz 30,60,144] [--shots 1] [--trace 1]
//
// 一、规则（harness，60 Hz）：没骨时轻笔 ×0.3；竖劈 ×0.5 并落 3 秒的枯笔骨（原来 4 秒 ×2、每劈续满）；
//     劈出来的骨 ×1.5、骨上再劈不续、落骨后 7 秒内劈不出新骨；接回去的墨滴落 4 秒的骨 ×2；串在竹桩上（竹骨）×3；扇不伤只推；
//     不跳幕：一下打穿了也停在这一幕的底；60%、25% 换幕；两半相碰合回去、回墨（不过这一幕的顶）。
// 二、时长（30、60、144 Hz）：滚的起手 900 毫秒；串住 3000；劈出来的枯笔骨 3000。按 pacedNow 量。
// 三、机器人一（30、60、144 Hz）：只“引去竹桩 + 竖劈”，全程不接（不弹反）、不挡、不让（没有无敌）。
//     机器人二（30、60、144 Hz）：只“接 + 让”：接住甩来的墨滴弹回去给它落骨，让开滚，跳过墨浪；不引竹桩、不用重笔。
//     两个都要打完三幕、不倒下；同时看：换幕时的墨量正好是 60%、25%；Boss 没有一个动作卡住超过 5 秒。
//     对照（只量，跟在一号后面跑一个帧率；--only brawl 单独跑）：贴身竖劈 + 轻笔、不引竹桩。一号的第一幕要明显比它快、挨得不比它多
//     ——竹桩不是摆设（考站位和借地形）。
// 四、离场再回来（harness）：三幕各离一次，回来状态一致（同一幕、这一幕的墨满、合着、没崽、没预警）。
// 五、退出读档（真存档，不开 harness）：打到第二幕时“退出”，刷新：人在门口，Boss 从第一幕满墨开始。
//     赢了以后刷新：没有墨猪，墨猪石还在、坐得上去。
// 六、赢了以后（harness + 界面）：墨猪石能坐，画框是团扇；brush:wet 只发一次；砚池清水；石头的碰撞实了。
//
// 机器人是页面里逐步跑的小脚本（window.__mz）：读 Boss 的状态，只经真输入操作主角——lb.move 推摇杆（按镜头换算）、
// lb.hold 按键（左键轻笔、Q 蓄力竖劈、右键接、C 让、空格跳、Shift 跑、R 锁定），和人按键走同一条路。
// 不写 rig.yaw、不改气、不写 iframe、不直接调 g.combat.strike；接、让、挡都由招式层自己判，这里只听事件记账。
// --trace 1 打出每一团的动作流水和每一下打进去的招。

import { install } from './combat-lib.mjs'

const GATE = [-170, 28.4, 286.4]

const PAGE = /* js */ `
const mz = (window.__mz = window.__mz || {})
const D = lb.mozhuDebug
const B = () => D.boss()
const S = () => game.player.state
const now = () => game.pace.pacedNow
const P = D.POSTS
const ARENA = D.ARENA
const INNER = D.INNER

const rnow = () => game.pace.now

// ── 输入：机器人只经 lb.move、lb.hold 操作，和人按键一样；不写 rig.yaw、不改气、不写 iframe ──
// 摇杆是相对镜头的：把世界里的方向按此刻镜头的偏航换成摇杆
mz.go = (dx, dz, k = 1) => {
  const l = Math.hypot(dx, dz)
  if (l < 1e-6) return lb.move(0, 0)
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * k, (-sn * dx - c * dz) * k)
}
mz.goTo = (x, z, tol = 0.35) => {
  const p = S().position
  const dx = x - p.x, dz = z - p.z
  const d = Math.hypot(dx, dz)
  if (d < tol) { lb.move(0, 0); return true }
  mz.go(dx, dz, Math.min(1, d / 1.0 + 0.25))
  return false
}
/** 按一下（按住 ms 毫秒的真实时间再松开） */
mz.held = {}
mz.press = (b, ms = 30) => { lb.hold(b, true); mz.held[b] = rnow() + ms }
/** 按住 / 松开 */
mz.hold = (b, on) => { lb.hold(b, on); if (on) mz.held[b] = Infinity; else delete mz.held[b] }
mz.inputTick = () => { const t = rnow(); for (const b of Object.keys(mz.held)) if (t >= mz.held[b]) { lb.hold(b, false); delete mz.held[b] } }
/** 冲刺：气够才跑（像人一样：快没气就走） */
mz.sprint = (on) => {
  const s = S()
  if (s.stamina < 22 || s.exhausted) mz.tired = true
  else if (s.stamina > 55) mz.tired = false
  const want = !!on && !mz.tired
  if (want !== !!mz.held.sprint) mz.hold('sprint', want)
}
/** 锁定：want 为 null 就解开；锁错了也解开（下一次再锁） */
mz.lockOn = (want) => {
  const cur = game.combat.lock
  if (cur === want || (want && cur && want === 'any')) return
  if ((mz.lockCd || 0) > rnow()) return
  mz.lockCd = rnow() + 400
  if (cur) { mz.press('recenter', 30); return }
  if (want) mz.press('recenter', 30)
}
const act = () => S().action
const actT = () => S().actionT
const segDist = (px, pz, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az
  const L = dx * dx + dz * dz
  let t = L > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / L : 0
  t = Math.max(0, Math.min(1, t))
  return { d: Math.hypot(ax + dx * t - px, az + dz * t - pz), t, cx: ax + dx * t, cz: az + dz * t }
}
const clampIn = (x, z, m = 0.8) => [Math.min(INNER.x1 - m, Math.max(INNER.x0 + m, x)), Math.min(INNER.z1 - m, Math.max(INNER.z0 + m, z))]

/** 主角的参战者 */
mz.me = () => game.combat.list.find((c) => c.id === 'player')
/** 记账（只听事件；接、让、挡都是招式层自己判的） */
mz.hook = () => {
  if (mz.hooked) return
  mz.hooked = true
  game.events.on('combat:parry', () => { if (mz.bot) mz.bot.log.parried++ })
  game.events.on('combat:guard', () => { if (mz.bot) mz.bot.log.guarded++ })
  game.events.on('combat:dodge', (e) => { if (mz.bot) { if (e.perfect) mz.bot.log.perfect++; else mz.bot.log.dodges++ } })
  game.events.on('pace:baimiao', (e) => { if (mz.bot && e.on) mz.bot.log.baimiao++ })
  game.events.on('player:hurt', (e) => { if (mz.bot && mz.bot.trace) mz.bot.trace.push((now() / 1000).toFixed(2) + '   挨 ' + e.from + ' ' + e.amount.toFixed(0) + ' act' + S().action + ' t' + Math.round(S().actionT)) })
  game.events.on('player:hurt', (e) => { if (mz.bot) { mz.bot.log.hurt += e.amount; mz.bot.log.hurtN++; if (lb.mozhuDebug.boss().phase === 1) mz.bot.log.hurtP1 += e.amount; const k = e.from.replace(/-\\d+$/, ''); mz.bot.log.hurtBy[k] = (mz.bot.log.hurtBy[k] || 0) + 1 } })
  game.events.on('player:fall', () => { if (mz.bot) mz.bot.log.falls++ })
  game.events.on('boss:phase', (e) => { const b = B(); if (mz.bot) mz.bot.log.phases.push({ phase: e.phase, total: b ? +b.total.toFixed(2) : -1, t: Math.round(now()) }) })
  game.events.on('boss:end', (e) => { if (mz.bot) { mz.bot.log.ends.push(e.how); if (e.how === 'win') mz.bot.log.winAt = Math.round(now()) } })
  game.events.on('combat:telegraph', (e) => { if (mz.bot && /^mozhu/.test(e.owner) && !mz.bot.log.firstMove) mz.bot.log.firstMove = Math.round(now()) })
  game.events.on('brush:wet', () => { mz.wet = (mz.wet || 0) + 1 })
  game.events.on('combat:hit', (e) => {
    if (mz.bot && e.target === 'player' && e.outcome === 'hit') {
      const who = B() && (B().bodies.find((x) => x.id === e.attacker) || B().main)
      const k = e.move + '@' + (who ? who.act.k + '/' + who.act.ph : ''); mz.bot.log.hurtMove[k] = (mz.bot.log.hurtMove[k] || 0) + 1
    }
    if (!mz.bot || !/^mozhu/.test(e.target) || e.target.includes('pup') || e.outcome !== 'hit') return
    mz.bot.log.hits[e.move] = (mz.bot.log.hits[e.move] || 0) + 1
    if (mz.bot.trace) mz.bot.trace.push((now() / 1000).toFixed(1) + '   ' + e.move + ' → ' + e.target.replace('mozhu', 'M') + ' ' + (+e.amount).toFixed(0))
    const body = B() && B().bodies.find((x) => x.id === e.target)
    // 打进去多少：有骨（竹桩、枯笔）、没骨
    const k = body ? (body.skewerT > 0 ? 'skewer' : body.boneT > 0 && e.move !== 'heavy.shu' && e.move !== 'mozhu.drop.back' ? 'bone' : 'none') : '?'
    mz.bot.log.dmgBy[k] = (mz.bot.log.dmgBy[k] || 0) + 1
  })
}
/** 威胁：滚的路、落点、墨浪 */
mz.threats = () => {
  const boss = B()
  const p = S().position
  const out = { roll: null, drops: [], waves: [] }
  for (const body of boss.bodies) {
    if (!body.active) continue
    const a = body.act
    if (a.k === 'roll' && (a.ph === 'windup' || a.ph === 'go')) {
      const pts = a.ph === 'go' ? [body.pos].concat(a.path.slice(a.seg)) : a.path
      let best = null, along = 0, acc = 0
      for (let i = 1; i < pts.length; i++) {
        const r = segDist(p.x, p.z, pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z)
        const L = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
        if (!best || r.d < best.d) { best = r; along = acc + r.t * L; best.dx = (pts[i].x - pts[i - 1].x) / (L || 1); best.dz = (pts[i].z - pts[i - 1].z) / (L || 1) }
        acc += L
      }
      if (best && (!out.roll || best.d < out.roll.d)) out.roll = { body, d: best.d, along, dx: best.dx, dz: best.dz, cx: best.cx, cz: best.cz, ph: a.ph, t: a.t, speed: a.speed, r: 1.85 * body.size }
    }
  }
  for (const d of boss.drops) if (d.alive && !d.back) out.drops.push(d)
  for (const w of boss.waves) if (w.on) out.waves.push({ c: w.mesh.mesh.position, r: w.r })
  return out
}

/** 躲开滚的路：横着走开（一号：跑开，不按让）。往哪一边，每一次滚只定一次（离线近的那边、场里地方大的那边），免得来回抖 */
mz.sideOf = (r) => {
  const b = mz.bot
  const p = S().position
  const act = r.body.act
  if (!b.side || b.side.act !== act) {
    const nx = -r.dz, nz = r.dx
    const room = (sx, sz) => {
      // 往这边走 3.5 米：落在场里、不撞竹桩，离线越远越好
      const [tx, tz] = clampIn(p.x + sx * 3.5, p.z + sz * 3.5, 1)
      let score = Math.hypot(tx - p.x, tz - p.z)
      for (const q of P) if (Math.hypot(tx - q.x, tz - q.z) < q.r + 1.2) score -= 2
      score += ((p.x - r.cx) * sx + (p.z - r.cz) * sz) * 0.8
      return score
    }
    const a = room(nx, nz), c = room(-nx, -nz)
    b.side = a >= c ? { act, sx: nx, sz: nz } : { act, sx: -nx, sz: -nz }
  }
  return b.side
}
mz.dodgeLine = (r) => {
  const sd = mz.sideOf(r)
  mz.sprint(true)
  mz.go(sd.sx, sd.sz, 1)
}

/** 墨浪：浪头再过多久扫到人（秒；扫不到为 Infinity） */
mz.waveEta = (w) => {
  const p = S().position
  const d = Math.hypot(p.x - w.c.x, p.z - w.c.z)
  if (d > 8.3 || w.r > d + 0.3) return Infinity
  return Math.max(0, (d - 0.3 - w.r) / 14)
}

mz.jump = () => {
  const b = mz.bot
  if (b.jumpUntil > now() || !S().grounded) return
  b.jumpUntil = now() + 500
  mz.press('jump', 120)
}

/** 站位：竹桩前一步，竹桩在人背后、在它滚过来的那条线上 */
mz.lureSpot = (body) => {
  const p = S().position
  let best = null
  for (const post of P) {
    const ux = body.pos.x - post.x, uz = body.pos.z - post.z
    const L = Math.hypot(ux, uz)
    if (L < 6.5) continue
    const sx = post.x + (ux / L) * (post.r + 1.75)
    const sz = post.z + (uz / L) * (post.r + 1.75)
    if (sx < INNER.x0 + 0.6 || sx > INNER.x1 - 0.6 || sz < INNER.z0 + 0.6 || sz > INNER.z1 - 0.6) continue
    const d = Math.hypot(sx - body.pos.x, sz - body.pos.z)
    if (d < 5.2 || d > 17) continue
    // 别的竹桩挡在它和人之间：它不会滚
    let blocked = false
    for (const q of P) {
      if (q === post) continue
      const r = segDist(q.x, q.z, body.pos.x, body.pos.z, sx, sz)
      if (r.t > 0 && r.t < 1 && r.d < q.r + 1.6) blocked = true
    }
    if (blocked) continue
    const cost = Math.hypot(sx - p.x, sz - p.z) + Math.abs(d - 9) * 0.4
    if (!best || cost < best.cost) best = { x: sx, z: sz, post, cost }
  }
  return best
}

/** 离它 want 米、在场内、离它最近的一点（远离竹桩） */
mz.keepAt = (body, want) => {
  const p = S().position
  let dx = p.x - body.pos.x, dz = p.z - body.pos.z
  const d = Math.hypot(dx, dz) || 1
  dx /= d; dz /= d
  let [tx, tz] = clampIn(body.pos.x + dx * want, body.pos.z + dz * want, 1.2)
  if (Math.hypot(tx - body.pos.x, tz - body.pos.z) < want - 1.5) {
    // 被逼到边上：沿边绕开
    const sx = -dz, sz = dx
    ;[tx, tz] = clampIn(p.x + sx * 3, p.z + sz * 3, 1.2)
  }
  return mz.goTo(tx, tz, 0.5)
}

mz.init = (kind, trace) => {
  mz.hook()
  // 笔在开场提起（slice-run 从头走的那一局里是真提的）；这里直接从砚池门口开局，存档里记成已经提了笔，不然出不了笔
  game.save.data.brush = true
  lb.move(0, 0)
  for (const k of ['jump', 'sprint', 'attack', 'heavy', 'guard', 'drop', 'recenter']) lb.hold(k, false)
  mz.held = {}
  mz.tired = false
  mz.lockCd = 0
  mz.bot = { kind, jumpUntil: 0, side: null, chargeMs: 0, heavyAt: 0, nextTap: 0, nextParry: 0, nextDodge: 0,
    log: { hurtBy: {}, hurtMove: {}, parried: 0, guarded: 0, perfect: 0, baimiao: 0, hurt: 0, hurtN: 0, hurtP1: 0, falls: 0, phases: [], ends: [], hits: {}, dmgBy: {}, dodges: 0, skewers: 0, maxAct: 0, maxActWhat: '', seconds: 0, steps: 0, lockSteps: 0, lockWrong: 0 } }
  mz.watch = {}
  if (trace) mz.bot.trace = []
}

/** 看 Boss 有没有一个动作卡住：每一团的 act 换了没有 */
mz.watchStuck = () => {
  const boss = B()
  if (!boss || boss.state !== 'fight') { mz.watch = {}; return }
  for (const body of boss.bodies) {
    if (!body.active) continue
    const key = body.id
    const w = mz.watch[key]
    if (!w || w.act !== body.act || w.ph !== body.act.ph) {
      // 串在竹桩上：记一次（一号要靠它）
      if (body.act.ph === 'skewer') mz.bot.log.skewers++
      // 流水（--trace 时打出来）：哪一团、几秒、换成什么、离人多远
      if (mz.bot.trace) { const p = S().position; mz.bot.trace.push((now() / 1000).toFixed(1) + ' ' + key.replace('mozhu', 'M') + ' ' + body.act.k + '/' + body.act.ph + ' d' + Math.hypot(body.pos.x - p.x, body.pos.z - p.z).toFixed(1) + ' ink' + Math.round(boss.total)) }
      mz.watch[key] = { act: body.act, ph: body.act.ph, since: now() }
      continue
    }
    const dur = now() - w.since
    if (dur > mz.bot.log.maxAct) { mz.bot.log.maxAct = dur; mz.bot.log.maxActWhat = body.act.k + '/' + body.act.ph }
  }
}

/** 主角这一招还没完（出笔、受击、让、接……）：走不动 */
const BUSY = new Set(['dian', 'pie', 'na', 'heavy.shu', 'heavy.heng', 'fan', 'parry', 'dianhua', 'hurt.light', 'hurt.heavy', 'guard.break', 'fall', 'dodge', 'plunge'])
/** 点一下左键（轻笔、点化）；按得太密就等一等（缓冲 150 会接上下一笔） */
mz.tap = () => { const b = mz.bot; if (rnow() >= b.nextTap) { mz.press('attack', 30); b.nextTap = rnow() + 110 } }
/** 按住 Q 蓄力，蓄到 ms 毫秒松手（300 起出竖劈） */
mz.heavy = (ms) => { const b = mz.bot; if (mz.held.heavy) return; b.chargeMs = ms; b.heavyAt = rnow(); mz.hold('heavy', true) }
/** 原地转过去对着 (x, z)：推一点点摇杆（转身，几乎不挪） */
mz.face = (x, z) => {
  const s = S(), p = s.position
  const want = Math.atan2(-(x - p.x), -(z - p.z))
  const d = Math.abs(Math.atan2(Math.sin(want - s.yaw), Math.cos(want - s.yaw)))
  if (d > 0.45) mz.go(x - p.x, z - p.z, 0.16)
  else lb.move(0, 0)
}

mz.tick = () => {
  const b = mz.bot
  const boss = B()
  const s = S()
  b.log.steps++
  if (!boss || boss.state === 'done' || game.interact.busy) { lb.move(0, 0); mz.sprint(false); if (mz.held.heavy) mz.hold('heavy', false); return }
  mz.watchStuck()
  if (boss.state !== 'fight') {
    // 没开打（登场前、离场后）：走上砚面
    mz.sprint(false)
    mz.goTo(-170, 293)
    return
  }
  const p = s.position
  const t = now()
  const bodies = boss.bodies.filter((x) => x.active)
  const dist2 = (q) => Math.hypot(q.pos.x - p.x, q.pos.z - p.z)
  const near = bodies.slice().sort((x, y) => dist2(x) - dist2(y))[0]
  const th = mz.threats()
  const a = act()
  const cleave = b.kind === 'cleave' || b.kind === 'brawl'
  const busy = !!a && BUSY.has(a)

  // 锁定：一、三幕锁着它（只有一只）；第二幕解开（两半、四只崽：出笔靠软吸附找最近的）
  const want = boss.phase === 2 ? null : near.combatant
  mz.lockOn(want)
  if (game.combat.lock) { b.log.lockSteps++; if (game.combat.lock !== want) b.log.lockWrong++ }

  // 蓄力：按到要的时长再松手
  if (a === 'heavy.charge') {
    if (actT() >= b.chargeMs && mz.held.heavy) mz.hold('heavy', false)
    lb.move(0, 0)
    return
  }
  if (mz.held.heavy && rnow() - b.heavyAt > 250) mz.hold('heavy', false)

  // ── 墨浪：浪头快到脚下就跳 ──
  for (const w of th.waves) if (mz.waveEta(w) < 0.17) mz.jump()
  const swelling = bodies.find((x) => x.act.k === 'swell' && x.act.ph === 'windup')

  // ── 滚 ──
  const r = th.roll
  if (r) {
    const onLine = r.d < r.r + 1.35
    if (cleave) {
      // 一号：跑开（不按让）
      if (onLine) { mz.dodgeLine(r); return }
    } else if (onLine) {
      // 二号：滚到跟前才让：推着往一边，按 C（无敌在按下后 80–260 毫秒）。
      // 什么时候到：起手还剩多久 + 从它现在的位置滚到人跟前（起步 160 毫秒加到 15 米/秒）
      const ms = game.combat.moves['mozhu.roll'].windupMs * (boss.phase === 3 ? 0.8 : 1)
      const left = r.ph === 'windup' ? Math.max(0, (ms - r.t) / 1000) : 0
      const gapAlong = Math.max(0, r.along - r.r - 0.4)
      const v0 = r.ph === 'go' ? r.speed : 0
      const ramp = Math.max(0, (15 - v0) / 15 * 0.16)
      const rampD = (v0 + 15) / 2 * ramp
      const eta = left + (gapAlong <= rampD ? gapAlong / Math.max(1, (v0 + 15) / 2) : ramp + (gapAlong - rampD) / 15)
      const sd = mz.sideOf(r)
      if (a === 'dodge') { mz.go(sd.sx, sd.sz, 1); return }
      if (eta < 0.17 && t >= b.nextDodge && !busy) {
        mz.go(sd.sx, sd.sz, 1)
        mz.press('drop', 40)
        if (b.trace) b.trace.push((t / 1000).toFixed(2) + '   让 eta' + eta.toFixed(2) + ' along' + r.along.toFixed(1) + ' d' + r.d.toFixed(1) + ' ' + r.ph + ' v' + r.speed.toFixed(1) + ' act' + a)
        b.nextDodge = t + 600
        return
      }
      if (eta < 0.7) { lb.move(0, 0); mz.sprint(false); return }
    }
  }

  // ── 墨滴 ──
  const mine = th.drops.filter((d) => Math.hypot(d.to.x - p.x, d.to.z - p.z) < 1.7)
  if (mine.length) {
    if (cleave) {
      // 一号：跑出落点
      if (!busy) {
        const d = mine[0]
        let ex = p.x - d.to.x, ez = p.z - d.to.z
        if (Math.hypot(ex, ez) < 0.2) { ex = p.x - d.owner.pos.x; ez = p.z - d.owner.pos.z; [ex, ez] = [-ez, ex] }
        mz.sprint(true)
        mz.go(ex, ez, 1)
        return
      }
    } else {
      // 二号：站住、对着甩它的那一团，墨滴快落到身上时点右键（接）
      const hit = mine.filter((d) => Math.hypot(d.to.x - p.x, d.to.z - p.z) < 0.75)
      if (hit.length) {
        mz.sprint(false)
        const d = hit.reduce((x, y) => (x.dur - x.t < y.dur - y.t ? x : y))
        if (d.dur - d.t < 0.14 && t >= b.nextParry) { mz.press('guard', 30); b.nextParry = t + 450 }
        if (game.combat.lock) lb.move(0, 0)
        else mz.face(d.owner.pos.x, d.owner.pos.z)
        return
      }
    }
  }
  // 甩的起手对着我（二号）：站住、转过去对着它
  if (!cleave) {
    const fl = bodies.find((x) => x.act.k === 'fling' && x.act.ph === 'windup' && x.act.targets.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 0.6))
    if (fl && !busy) {
      mz.sprint(false)
      if (game.combat.lock) lb.move(0, 0)
      else mz.face(fl.pos.x, fl.pos.z)
      return
    }
  }
  if (busy) { lb.move(0, 0); return }

  // ── 涨：一号来得及就跑出圈，来不及就等着跳；二号等着跳 ──
  if (swelling && cleave) {
    const d = dist2(swelling)
    const left = (game.combat.moves['mozhu.swell'].windupMs * (boss.phase === 3 ? 0.8 : 1) - swelling.act.t) / 1000
    if (d < 9.2 && (9.2 - d) / 6 < left - 0.15) { mz.sprint(true); mz.keepAt(swelling, 10.5); return }
    if (d < 9.2) { lb.move(0, 0); mz.sprint(false); return }
  }
  if (swelling && !cleave && dist2(swelling) < 9) { lb.move(0, 0); mz.sprint(false); return }

  // ── 墨滴崽：破了的点化（回形回墨）；起手对着人的先退开；离得近的打掉 ──
  const pups = lb.enemies().filter((e) => /^mozhu-pup/.test(e.id) && e.state !== 'resolved')
  const pd = (e) => Math.hypot(e.pos[0] - p.x, e.pos[2] - p.z)
  const broken = pups.filter((e) => e.state === 'broken' && pd(e) < 3.2).sort((x, y) => pd(x) - pd(y))[0]
  if (broken) { mz.sprint(false); mz.go(broken.pos[0] - p.x, broken.pos[2] - p.z, 0.4); mz.tap(); return }
  const live = pups.filter((e) => e.state !== 'broken' && e.ink > 0)
  const winding = live.find((e) => e.state === 'windup' && pd(e) < 3.4)
  if (winding) { mz.sprint(true); mz.go(p.x - winding.pos[0], p.z - winding.pos[2], 1); return }
  const pup = live.sort((x, y) => pd(x) - pd(y))[0]
  if (pup && pd(pup) > 2.3 && pd(pup) < 4.5) { mz.sprint(false); mz.goTo(pup.pos[0], pup.pos[2], 0.2); return }
  if (pup && pd(pup) <= 2.3) { mz.sprint(false); mz.go(pup.pos[0] - p.x, pup.pos[2] - p.z, 0.35); mz.tap(); return }

  // ── 打 ──
  const body = near
  const dist = dist2(body)
  const gap = dist - body.radius
  const ba = body.act
  const skewered = body.skewerT > 300
  const boned = body.boneT > 300
  const resting = (ba.k === 'rest' && ba.ph === 'lie' && ba.t < 3400) || ba.ph === 'recover' || ba.ph === 'splat' || ba.ph === 'skewer'
  const moving = (ba.k === 'roll' && (ba.ph === 'windup' || ba.ph === 'go')) || (ba.k === 'swell' && ba.ph !== 'recover') || (ba.k === 'fling' && ba.ph !== 'recover')
  // 别的那一半正要滚、正要涨：先不上去
  const other = bodies.find((x) => x !== body && ((x.act.k === 'roll' && x.act.ph !== 'recover' && x.act.ph !== 'skewer' && x.act.ph !== 'splat') || (x.act.k === 'swell' && x.act.ph === 'windup')))
  const toward = () => mz.go(body.pos.x - p.x, body.pos.z - p.z, 0.35)
  if (cleave) {
    // 一号：第一幕只在串住、卧着回墨、贴着它还带着骨的时候上去，其余时候站到竹桩前引它滚（第一幕的对策）；
    // 第二、三幕（两半加崽；骨头露出来了）照旧见空就上，没空就去竹桩前
    const lie = ba.k === 'rest' && ba.ph === 'lie' && ba.t < 3400
    const open = b.kind === 'brawl' ? !moving : boss.phase === 1 ? (skewered || lie || (boned && gap < 1.2)) && !moving : (skewered || boned || resting) && !moving
    if (open && !other) {
      if (gap > 1.5) { mz.sprint(gap > 4); mz.goTo(body.pos.x, body.pos.z, 0.2); return }
      mz.sprint(false)
      if (skewered && body.skewerT > 1300 && b.kind === 'cleave' && !(body.boneT > 0)) {
        // 串在竹桩上：蓄满的竖劈（竹骨 ×3），剩下的时间轻笔
        toward()
        if (!a) mz.heavy(900)
        return
      }
      if (!skewered && !boned) {
        // 没骨：竖劈（蓄 450 毫秒）给它一道枯笔骨
        toward()
        if (!a) mz.heavy(450)
        return
      }
      toward()
      mz.tap()
      return
    }
    mz.sprint(false)
    if (b.kind === 'brawl') { mz.keepAt(body, 3.2); return }
    // 站到竹桩前，引它滚进去
    const spot = mz.lureSpot(body)
    if (spot) { mz.sprint(Math.hypot(spot.x - p.x, spot.z - p.z) > 6); mz.goTo(spot.x, spot.z, 0.35); return }
    mz.keepAt(body, 9)
    return
  }
  // 二号：有骨、歇着、第三幕：上去轻笔；否则离它 6.5 米等它甩
  if ((boned || skewered || resting || boss.phase === 3) && !moving && !swelling && !other) {
    if (gap > 1.5) { mz.sprint(gap > 4); mz.goTo(body.pos.x, body.pos.z, 0.2); return }
    mz.sprint(false)
    toward()
    mz.tap()
    return
  }
  mz.sprint(false)
  mz.keepAt(body, swelling ? 7 : 6.5)
}

/** 跑 seconds 秒（每步先 tick 再推进）；打完了提前停 */
mz.release = () => { lb.move(0, 0); for (const k of Object.keys(mz.held)) lb.hold(k, false); mz.held = {} }
mz.run = (seconds, hz) => {
  const n = Math.round(seconds * hz)
  for (let i = 0; i < n; i++) {
    mz.inputTick()
    mz.tick()
    game.step(1 / hz)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
    mz.bot.log.seconds += 1 / hz
    const boss = B()
    if (!boss || boss.state === 'done') {
      if (!game.interact.busy) { mz.release(); return 'won' }
    }
    if (mz.bot.log.falls > 0) { mz.release(); return 'fell' }
  }
  return 'running'
}
return true
`

/** 打开砚池（门口，面朝南），装好 __cb 与 __mz */
async function openArena(t, extra = '', opts = {}) {
  await t.open(`t=0.70&pos=${GATE[0]},${GATE[1]},${GATE[2]}&yaw=3.1416${extra ? '&' + extra : ''}`, opts)
  await install(t)
  await t.eval(PAGE)
  await t.eval(`lb.setCam(0); __cb.run(0.5, 60)`)
}

/** 走进去、开打、等登场演完 */
async function engage(t, hz = 60) {
  await t.eval(`lb.teleport(-170, 291.5, 28.6, Math.PI); __cb.run(0.2, ${hz})`)
  for (let i = 0; i < 30; i++) {
    const st = await t.eval(`return { busy: game.interact.busy, s: lb.mozhu().state }`)
    if (st.s === 'fight' && !st.busy) return true
    await t.eval(`__cb.run(0.5, ${hz})`)
  }
  return false
}

const boss = (t) => t.eval(`return lb.mozhu()`)

// ───────────────────────────── 一、规则 ─────────────────────────────

async function rules(t) {
  console.log('— 规则：无骨、骨、扇、不跳幕、换幕、合')
  await openArena(t)
  await engage(t)
  await t.eval(`lb.ai(false)`)
  // 让它站在场中间不动
  const r = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main; const me = __mz.me()
    const V3 = game.camera.position.constructor
    a.pos.set(-170, 0, 298); a.pos.y = lb.mozhuDebug.floorAt(-170, 298); a.act.k = 'idle'; a.act.ph = 'hold'
    lb.teleport(-170, 294.6, a.pos.y + 0.05, Math.PI); __cb.run(0.2, 60)
    // strike 对 activeMs > 0 的招开一道挥、后面的子步才判；规则段量的是墨猪的倍率，
    // 不是挥，所以给招 activeMs 0，走“当场一次判完”那一路，打完马上读墨
    const hit = (id, dmg) => { lb.mozhuDebug.setInk(420); b.pending = null; const m = Object.assign({}, game.combat.moves[id], { activeMs: 0 }); if (dmg) m.damage = dmg; const p = game.player.state.position; const before = b.total; game.combat.strike(me, m, Math.atan2(-(a.pos.x - p.x), -(a.pos.z - p.z))); return +(before - b.total).toFixed(3) }
    const out = {}
    out.light = hit('dian')            // 8 × 0.3
    out.lightNa = hit('na')            // 14 × 0.3
    out.boneBefore = a.boneT
    out.cleave = hit('heavy.shu', 32)  // 32 × 0.5，落骨
    out.boneAfter = a.boneT
    out.lightBoned = hit('dian')       // 8 × 1.5（劈出来的枯笔骨；原来 ×2）
    a.boneT = 1000
    out.cleaveBoned = hit('heavy.shu', 32) // 32 × 1.5
    out.boneNoRefresh = a.boneT          // 骨上再劈不续（还是 1000）
    a.boneT = 0
    out.cleaveCool = hit('heavy.shu', 32) // 落骨后 7 秒内：×0.5、不落新骨
    out.boneCool = a.boneT
    a.boneCool = 0
    const bm = game.combat.moves['mozhu.drop.back'], bArc = bm.arc; bm.arc = { ...bArc, radius: 4 }  // 测试里从人这儿打出去，够到它
    out.back = hit('mozhu.drop.back')  // 接回去的墨滴：没骨 ×1，落 4 秒的骨（×2）
    bm.arc = bArc
    out.backBone = a.boneT
    out.lightBack = hit('dian')        // 8 × 2
    a.boneT = 0
    out.heng = hit('heavy.heng')       // 36 × 0.6
    const p0 = a.pos.clone(); out.fan = hit('fan'); __cb.run(0.6, 60); out.fanPush = +Math.hypot(a.pos.x - p0.x, a.pos.z - p0.z).toFixed(2)
    a.skewerT = 1000; out.lightSkewer = hit('pie'); out.cleaveSkewer = hit('heavy.shu', 32); a.skewerT = 0; a.boneT = 0  // 9 × 3、32 × 3（竹骨）
    return out`)
  t.expect(Math.abs(r.light - 2.4) < 1e-6, `没骨时轻笔（点 8）×0.3 = ${r.light}`)
  t.expect(Math.abs(r.lightNa - 4.2) < 1e-6, `没骨时轻笔（捺 14）×0.3 = ${r.lightNa}`)
  t.expect(r.boneBefore === 0 && r.boneAfter === 3000, `竖劈落 3 秒的枯笔骨（${r.boneBefore} → ${r.boneAfter}）`)
  t.expect(Math.abs(r.cleave - 16) < 1e-6, `没骨时竖劈 ×0.5 = ${r.cleave}（竖劈是去落骨的）`)
  t.expect(Math.abs(r.lightBoned - 12) < 1e-6, `有劈出来的枯笔骨时轻笔（点 8）×1.5 = ${r.lightBoned}`)
  t.expect(Math.abs(r.cleaveBoned - 48) < 1e-6 && r.boneNoRefresh === 1000, `骨上再竖劈 ×1.5 = ${r.cleaveBoned}，不续骨（还剩 ${r.boneNoRefresh}）`)
  t.expect(Math.abs(r.cleaveCool - 16) < 1e-6 && r.boneCool === 0, `落骨后 7 秒内竖劈 ×0.5 = ${r.cleaveCool}，不落新骨（${r.boneCool}）`)
  t.expect(Math.abs(r.back - 18) < 1e-6 && r.backBone === 4000 && Math.abs(r.lightBack - 16) < 1e-6, `接回去的墨滴 ×1 = ${r.back}，落 4 秒的骨（${r.backBone}），骨上轻笔 ×2 = ${r.lightBack}`)
  t.expect(Math.abs(r.lightSkewer - 27) < 1e-6 && Math.abs(r.cleaveSkewer - 96) < 1e-6, `串在竹桩上（竹骨）轻笔（撇 9）×3 = ${r.lightSkewer}，竖劈 ×3 = ${r.cleaveSkewer}`)
  t.expect(Math.abs(r.heng - 21.6) < 1e-6, `横扫 ×0.6 = ${r.heng}`)
  t.expect(r.fan === 0 && r.fanPush > 0.5, `扇不伤（${r.fan}），推开 ${r.fanPush} 米`)

  // 不跳幕、60% 换幕
  const ph = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main; const me = __mz.me()
    a.boneT = 4000; lb.mozhuDebug.setInk(420); b.pending = null
    const big = Object.assign({}, game.combat.moves['heavy.shu'], { damage: 999, activeMs: 0 })
    const before = b.total
    game.combat.strike(me, big, Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))
    const after = b.total
    const pending = b.pending
    __cb.run(0.1, 60)
    const busy = game.interact.busy
    __cb.run(3.5, 60)
    return { before, after, pending, busy, phase: b.phase, halves: b.bodies.filter((x) => x.active).length, pups: b.pups.length, total: b.total }`)
  t.expect(ph.after === 252, `一下打穿也停在 60%（${ph.before} → ${ph.after}，应为 252）`)
  t.expect(ph.pending === 2 && ph.busy, `到 60% 换第二幕（过场 ${ph.busy}）`)
  t.expect(ph.phase === 2 && ph.halves === 2 && ph.pups === 4, `第二幕：两半、四只崽（${ph.phase}/${ph.halves}/${ph.pups}）`)
  t.expect(Math.abs(ph.total - 252) < 1e-6, `分开不改墨量（${ph.total}）`)

  // 两半相碰：合、回墨（不过 60%）
  const mg = await t.eval(`
    const b = lb.mozhuDebug.boss(); const [a, h] = b.bodies
    lb.mozhuDebug.setInk(160)
    const before = b.total
    h.pos.copy(a.pos); h.pos.x += 1.0
    __cb.run(1 / 60, 60)
    const merged = !h.active
    const after1 = b.total
    // 再分开、再碰：满了不再长
    b.splitNow(false); lb.mozhuDebug.setInk(240)
    b.bodies[1].pos.copy(b.main.pos); b.bodies[1].pos.x += 0.8
    __cb.run(1 / 60, 60)
    return { before, merged, after1, capped: b.total }`)
  t.expect(mg.merged && Math.abs(mg.after1 - mg.before - 36) < 1e-6, `两半一碰就合，回墨 ${mg.before} → ${mg.after1}`)
  t.expect(Math.abs(mg.capped - 252) < 1e-6, `回墨不过这一幕的顶（${mg.capped}）`)

  // 合着涨一下：预警起了就得兑现——真鼓、真破、推出墨浪，涨完再分开（以前出过：起了圈却不破）
  const ms = await t.eval(`
    const b = lb.mozhuDebug.boss(); const [a, h] = b.bodies
    lb.god(true); lb.ai(true)
    for (const id of b.pups.slice()) lb.despawn(id)
    if (!h.active) b.splitNow(false)
    for (const x of [a, h]) { b.dropTele(x); b.release(x); x.act.k = 'idle'; x.act.ph = 'hold'; x.cool = 1e9 }
    lb.mozhuDebug.setInk(200)
    lb.teleport(-170, 293, lb.mozhuDebug.floorAt(-170, 293) + 0.05, Math.PI)
    h.pos.copy(a.pos); h.pos.x += 1.0
    __cb.run(1 / 60, 60)
    const merged = !h.active, k = a.act.k + '/' + a.act.ph
    let burst = false, wave = false, split = false
    for (let i = 0; i < 60 * 5 && !split; i++) {
      __cb.run(1 / 60, 60)
      if (a.act.k === 'swell' && a.act.ph === 'burst') burst = true
      if (b.waves.some((w) => w.on)) wave = true
      if (h.active) split = true
    }
    lb.ai(false); lb.god(false)
    return { merged, k, burst, wave, split }`)
  t.expect(ms.merged && ms.k === 'swell/windup' && ms.burst && ms.wave && ms.split, `合着涨一下：起手、破、推出墨浪，涨完再分开（${JSON.stringify(ms)}）`)

  // 25% 换第三幕
  const p3 = await t.eval(`
    const b = lb.mozhuDebug.boss(); __cb.run(2, 60)
    if (b.bodies[1].active) b.mergeNow(false)
    const a = b.main; a.boneT = 4000; a.act = { k: 'idle', ph: 'hold', t: 0, path: [], seg: 0, run: 0, len: 0, speed: 0, hit: false, targets: [], thrown: 0, waves: 1, wave: 0, to: a.pos.clone(), maxMs: 0 }
    const me = __mz.me(); const big = Object.assign({}, game.combat.moves['heavy.shu'], { damage: 999, activeMs: 0 })
    lb.teleport(a.pos.x, a.pos.z - 4, a.pos.y + 0.05, Math.PI); __cb.run(0.1, 60)
    game.combat.strike(me, big, Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))
    const after = b.total
    __cb.run(4, 60)
    return { after, phase: b.phase, dry: lb.mozhuDebug.arena.dry, size: a.size }`)
  t.expect(p3.after === 105, `一下打穿也停在 25%（${p3.after}，应为 105）`)
  t.expect(p3.phase === 3 && p3.dry === 1, `到 25% 换第三幕，砚池干了（${p3.phase}/${p3.dry}）`)
  const l3 = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main; a.boneT = 0; a.skewerT = 0
    const before = b.total; const me = __mz.me()
    game.combat.strike(me, Object.assign({}, game.combat.moves['dian'], { activeMs: 0 }), Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))
    return +(before - b.total).toFixed(3)`)
  t.expect(Math.abs(l3 - 8) < 1e-6, `第三幕骨头露出来：没骨时轻笔 ×1 = ${l3}`)
  // 预警的样子：涨是 8 米双钩圈，滚是双钩长线，甩是单线（这里只看登记的形状，不看画出来的样子）
  const tel = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main; const p = game.player.state.position
    lb.ai(true)
    // 每招之前撤掉上一招还挂着的预警（它可能已经起了下一招），只看这一招自己登记的
    const grab = () => { const e = game.combat.telegraphs.find((x) => x.spec.owner === a.id && !x.cancelled); return e ? { kind: e.spec.kind, ring: e.spec.ring ? e.spec.ring.radius : null, path: !!e.spec.path } : null }
    // 滚会把人撞下砚面，掉下去 3 秒就收稿：每招之前把人放回砚面中间
    const reset = () => { lb.teleport(-170, 294, lb.mozhuDebug.floorAt(-170, 294) + 0.05, Math.PI); __cb.run(0.05, 60); b.dropTele(a); a.act.k = 'idle'; a.act.ph = 'hold' }
    const out = {}
    reset(); b.startSwell(a); __cb.run(0.1, 60); out.swell = grab(); __cb.run(3.5, 60)
    reset(); b.startRoll(a, p.clone()); __cb.run(0.1, 60); out.roll = grab(); __cb.run(4, 60)
    reset(); b.startFling(a, p.clone()); __cb.run(0.1, 60); out.fling = grab(); __cb.run(3, 60)
    lb.ai(false)
    return out`)
  t.expect(tel.swell && tel.swell.kind === 'double' && tel.swell.ring === 8 && !tel.swell.path, `涨：8 米双钩圈（${JSON.stringify(tel.swell)}）`)
  t.expect(tel.roll && tel.roll.kind === 'double' && tel.roll.path, `滚：双钩长线（${JSON.stringify(tel.roll)}）`)
  t.expect(tel.fling && tel.fling.kind === 'line' && tel.fling.path, `甩：单线（${JSON.stringify(tel.fling)}）`)
}

// ───────────────────────────── 二、时长 ─────────────────────────────

async function timing(t, hz) {
  console.log(`— 时长（${hz} Hz）：滚的起手、串住、枯笔骨`)
  await openArena(t)
  await engage(t, hz)
  // 人站在西北竹桩前一步，它在场子东南：它滚过来就串在竹桩上
  const r = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main
    const post = lb.mozhuDebug.POSTS[0]
    a.pos.set(-162, 0, 303); a.pos.y = lb.mozhuDebug.floorAt(a.pos.x, a.pos.z)
    const ux = a.pos.x - post.x, uz = a.pos.z - post.z, L = Math.hypot(ux, uz)
    const sx = post.x + ux / L * 2.35, sz = post.z + uz / L * 2.35
    lb.teleport(sx, sz, lb.mozhuDebug.floorAt(sx, sz) + 0.05, 0)
    b.lastMove = 'idle'; b.firstMove = false; b.movesSinceRest = 0
    a.act = { k: 'idle', ph: '', t: 0, path: [], seg: 0, run: 0, len: 0, speed: 0, hit: false, targets: [], thrown: 0, waves: 1, wave: 0, to: a.pos.clone(), maxMs: 0 }
    a.cool = 0
    // 只让它滚
    const ch = b.choose.bind(b)
    b.choose = (x) => { const p = game.player.state.position; b.startRoll(x, p); b.firstMove = false }
    const marks = {}
    let lastPh = ''
    const dt = 1 / ${hz}
    let side = 0
    for (let i = 0; i < Math.round(8 * ${hz}); i++) {
      const ph = a.act.k + '/' + a.act.ph
      if (ph !== lastPh) { marks[ph] = marks[ph] ?? game.pace.pacedNow; lastPh = ph }
      // 起手开始以后横着躲开
      if (a.act.k === 'roll' && a.act.ph === 'windup') { const p = a.act.path; const dx = p[1].x - p[0].x, dz = p[1].z - p[0].z, l = Math.hypot(dx, dz); lb.move(-dz / l, -dx / l); lb.hold('sprint', true) }
      else { lb.move(0, 0); lb.hold('sprint', false) }
      if (a.act.ph === 'skewer' && !marks.boneStart) {
        // 串住的时候竖劈一下：落 4 秒的骨
        marks.skewerSeen = game.pace.pacedNow
      }
      game.step(dt)
    }
    b.choose = ch
    return { marks, post: a.skewerPost, skewerT: a.skewerT }`)
  const m = r.marks
  const sub = 1000 / hz
  const windup = m['roll/go'] - m['roll/windup']
  const skewer = m['roll/recover'] - m['roll/skewer']
  t.expect(Math.abs(windup - 900) <= sub + 1, `滚的起手 ${windup.toFixed(1)} 毫秒（900）`)
  t.expect(m['roll/skewer'] !== undefined, `滚进竹桩串住了`)
  t.expect(Math.abs(skewer - 3000) <= sub + 1, `串住 ${skewer.toFixed(1)} 毫秒（3000）`)
  // 枯笔骨
  const bone = await t.eval(`
    const b = lb.mozhuDebug.boss(); const a = b.main; const me = __mz.me()
    lb.ai(false)
    a.act = { k: 'idle', ph: 'hold', t: 0, path: [], seg: 0, run: 0, len: 0, speed: 0, hit: false, targets: [], thrown: 0, waves: 1, wave: 0, to: a.pos.clone(), maxMs: 0 }
    a.skewerT = 0; a.ball = 0
    a.pos.set(-170, 0, 299); a.pos.y = lb.mozhuDebug.floorAt(-170, 299)
    lb.teleport(a.pos.x, a.pos.z - 3.6, a.pos.y + 0.05, 0); __cb.run(0.05, ${hz})
    const m = Object.assign({}, game.combat.moves['heavy.shu'], { damage: 24 })
    game.combat.strike(me, m, Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))
    const t0 = game.pace.pacedNow
    let t1 = 0
    const trace = []
    for (let i = 0; i < Math.round(6 * ${hz}); i++) { game.step(1 / ${hz}); if (i % 30 === 0) trace.push([Math.round(game.pace.pacedNow - t0), Math.round(a.boneT), b.state, b.phase, a.act.k + '/' + a.act.ph]); if (!t1 && a.boneT <= 0) t1 = game.pace.pacedNow }
    return { ms: t1 - t0, trace }`)
  if (Math.abs(bone.ms - 3000) > 2 * sub + 1) console.log(JSON.stringify(bone.trace))
  t.expect(Math.abs(bone.ms - 3000) <= 2 * sub + 1, `劈出来的枯笔骨 ${bone.ms.toFixed(1)} 毫秒（3000）`)
}

// ───────────────────────────── 三、机器人 ─────────────────────────────

const BOT_NAME = { cleave: '一（竹桩 + 竖劈，不接不让）', parry: '二（接 + 让，不用竹桩、不竖劈）', brawl: '对照（贴身竖劈 + 轻笔，不引竹桩，只量不验）' }

async function bot(t, kind, hz, shots, trace = false) {
  const name = BOT_NAME[kind]
  console.log(`— 机器人${name}，${hz} Hz`)
  await openArena(t)
  await t.eval(`__mz.init('${kind}', ${!!trace})`)
  let res = 'running'
  for (let i = 0; i < 60 && res === 'running'; i++) {
    res = await t.eval(`return __mz.run(10, ${hz})`)
    if (shots && i === 3) await t.shot(`g6-bot-${kind}-${hz}`)
  }
  const log = await t.eval(`const l = __mz.bot.log; return Object.assign({}, l, { wet: __mz.wet || 0, hp: game.player.state.hp, hpMax: game.player.state.hpMax, trace: __mz.bot.trace })`)
  if (trace) console.log(log.trace.join('\n'))
  const lost = Math.round(log.hurt)
  console.log(`  ${res}：${Math.round(log.seconds)} 秒，挨了 ${log.hurtN} 下共 ${lost}（${JSON.stringify(log.hurtBy)}，${JSON.stringify(log.hurtMove)}）`)
  console.log(`  接 ${log.parried}，挡 ${log.guarded}，让 ${log.dodges}（让空 ${log.perfect}），白描 ${log.baimiao}；招 ${JSON.stringify(log.hits)}；打进去的 ${JSON.stringify(log.dmgBy)}`)
  const ph = (n) => (log.phases.find((p) => p.phase === n) || {}).t
  const secs = (a, b) => (a !== undefined && b !== undefined ? ((b - a) / 1000).toFixed(1) : '—')
  console.log(`  三幕各打了 ${secs(log.firstMove, ph(2))} / ${secs(ph(2), ph(3))} / ${secs(ph(3), log.winAt)} 秒（从它出第一招算）`)
  console.log(`  换幕 ${JSON.stringify(log.phases)}，最长的一个动作 ${Math.round(log.maxAct)} 毫秒（${log.maxActWhat}），串在竹桩上 ${log.skewers} 次，锁着 ${(log.lockSteps / Math.max(1, log.steps) * 100).toFixed(0)}% 的步`)
  if (kind === 'brawl') return log
  t.expect(res === 'won', `机器人${name} ${hz} Hz 打完三幕（${res}，${Math.round(log.seconds)} 秒）`)
  t.expect(log.falls === 0, `机器人${name} ${hz} Hz 没倒下（挨了 ${lost}）`)
  const p2 = log.phases.find((p) => p.phase === 2)
  const p3 = log.phases.find((p) => p.phase === 3)
  t.expect(p2 && Math.abs(p2.total - 252) < 0.01, `换第二幕时墨量正好 60%（${p2 && p2.total}）`)
  t.expect(p3 && Math.abs(p3.total - 105) < 0.01, `换第三幕时墨量正好 25%（${p3 && p3.total}）`)
  t.expect(log.maxAct < 5000, `Boss 没有一个动作卡住超过 5 秒（最长 ${Math.round(log.maxAct)}，${log.maxActWhat}）`)
  if (kind === 'cleave') {
    t.expect(log.parried === 0 && log.dodges === 0 && log.guarded === 0, `一号没接、没挡、没让（${log.parried}/${log.guarded}/${log.dodges}）`)
    t.expect((log.hits['heavy.shu'] ?? 0) > 0 && !log.hits['mozhu.drop.back'], `一号靠竖劈（${log.hits['heavy.shu'] ?? 0} 下）`)
  } else {
    t.expect(!log.hits['heavy.shu'] && !log.hits['heavy.heng'] && !log.hits.plunge, `二号没用重笔、没坠`)
    t.expect(log.parried > 0 && (log.hits['mozhu.drop.back'] ?? 0) > 0, `二号真按右键接住墨滴、弹回去打中了它（接 ${log.parried}，打中 ${log.hits['mozhu.drop.back'] ?? 0}）`)
    t.expect(log.baimiao > 0, `接准 Boss 的墨滴有白描一瞬（${log.baimiao} 次）`)
    t.expect(log.dodges > 0, `二号真按 C 让过（${log.dodges} 次，让空 ${log.perfect}）`)
  }
  t.expect(log.ends.includes('win') && log.wet === 1, `赢了：boss:end win，brush:wet 一次（${log.ends}，${log.wet}）`)
  return log
}

// ───────────────────────────── 四、离场再回来 ─────────────────────────────

async function leave(t) {
  console.log('— 离场再回来（三幕各一次）')
  await openArena(t)
  await engage(t)
  for (const phase of [1, 2, 3]) {
    if (phase > 1) {
      await t.eval(`const b = lb.mozhuDebug.boss(); b.pending = ${phase}; __cb.run(4, 60)`)
    }
    // 打掉一点、让它出一招，然后走出门
    const before = await t.eval(`
      const b = lb.mozhuDebug.boss(); const me = __mz.me()
      lb.ai(true); __cb.run(3, 60)
      const a = b.main
      lb.mozhuDebug.setInk(b.total - 20)
      lb.teleport(-170, 284, undefined, 0); __cb.run(0.2, 60)
      const s = { phase: b.phase, state: b.state, total: b.total }
      __cb.run(3.6, 60)
      return s`)
    const after = await t.eval(`
      const b = lb.mozhuDebug.boss()
      return { state: b.state, phase: b.phase, total: b.total, active: b.bodies.filter((x) => x.active).length, pups: lb.enemies().filter((e) => /mozhu-pup/.test(e.id)).length,
        tele: game.combat.telegraphs.filter((x) => /^mozhu/.test(x.owner)).length, tokens: game.combat.tokens.filter((x) => /^mozhu/.test(x)).length, engaged: game.combat.engaged,
        pos: [b.main.pos.x, b.main.pos.z], dry: lb.mozhuDebug.arena.dry }`)
    const ceil = [420, 252, 105][phase - 1]
    t.expect(before.phase === phase && before.state === 'fight', `第 ${phase} 幕在打（${before.state}/${before.phase}）`)
    t.expect(after.state === 'dormant' && !after.engaged, `第 ${phase} 幕离场：收了（${after.state}，engaged ${after.engaged}）`)
    t.expect(after.phase === phase && Math.abs(after.total - ceil) < 1e-6, `第 ${phase} 幕离场：还是这一幕、墨回满到 ${after.total}（${ceil}）`)
    t.expect(after.active === 1 && after.pups === 0 && after.tele === 0 && after.tokens === 0, `第 ${phase} 幕离场：合着、没崽、没预警、没令牌（${after.active}/${after.pups}/${after.tele}/${after.tokens}）`)
    t.expect(Math.hypot(after.pos[0] + 170, after.pos[1] - 306.6) < 0.5, `第 ${phase} 幕离场：回池里卧下`)
    t.expect((phase === 3) === (after.dry === 1), `第 ${phase} 幕离场：砚池 ${after.dry === 1 ? '干' : '湿'}`)
    // 回来
    const back = await t.eval(`
      const since = lb.combatEvents(0).length ? lb.combatEvents(0).slice(-1)[0].seq : 0
      lb.teleport(-170, 291.5, 28.6, Math.PI); __cb.run(1.5, 60)
      const b = lb.mozhuDebug.boss()
      const ev = lb.combatEvents(since).filter((e) => /^boss:/.test(e.name)).map((e) => e.name + ':' + (e.payload.phase ?? e.payload.how ?? ''))
      return { state: b.state, phase: b.phase, busy: game.interact.busy, ev, active: b.bodies.filter((x) => x.active).length, pups: b.pups.length }`)
    t.expect(back.state === 'fight' && back.phase === phase && !back.busy, `第 ${phase} 幕回来：接着打这一幕，不再演登场（${back.state}/${back.phase}）`)
    t.expect(back.ev.includes('boss:start:') && back.ev.includes(`boss:phase:${phase}`), `第 ${phase} 幕回来：发 boss:start、boss:phase ${phase}（${back.ev}）`)
    if (phase === 2) t.expect(back.active === 2 && back.pups === 4, `第二幕回来：两半、四只崽（${back.active}/${back.pups}）`)
  }
}

// 倒下：这一场从第一幕重来；人不离开砚面就不开下一场（不在倒下的地方接着挨打）
async function fall(t) {
  console.log('— 倒下（第二幕）')
  await openArena(t)
  await engage(t)
  await t.eval(`const b = lb.mozhuDebug.boss(); b.pending = 2; __cb.run(4, 60)`)
  const r = await t.eval(`
    const b = lb.mozhuDebug.boss()
    const before = { phase: b.phase, state: b.state }
    const since = lb.combatEvents(0).length ? lb.combatEvents(0).slice(-1)[0].seq : 0
    lb.god(false); game.player.state.hp = 1
    // 一滴墨落在人身上
    const me = game.player.state.position
    game.combat.strike({ id: 'mozhu-drop-test', faction: 'enemy', pos: me.clone(), yaw: 0, radius: 0.3, height: 1 }, game.combat.moves['mozhu.drop'], 0)
    __cb.run(3, 60)
    const ev = lb.combatEvents(since).filter((e) => /^boss:|player:fall/.test(e.name)).map((e) => e.name + ':' + (e.payload.how ?? ''))
    const after = { state: b.state, phase: b.phase, total: b.total, active: b.bodies.filter((x) => x.active).length, pups: lb.enemies().filter((e) => /mozhu-pup/.test(e.id)).length, engaged: game.combat.engaged }
    lb.god(true); game.player.state.hp = 100
    lb.teleport(-170, 284, undefined, 0); __cb.run(0.5, 60)
    lb.teleport(-170, 291.5, 28.6, Math.PI); __cb.run(1.5, 60)
    const back = { state: b.state, phase: b.phase, busy: game.interact.busy }
    return { before, ev, after, back }`)
  t.expect(r.before.phase === 2 && r.before.state === 'fight', `倒下前在打第二幕（${r.before.state}/${r.before.phase}）`)
  t.expect(r.ev.includes('player:fall:') && r.ev.includes('boss:end:fall'), `倒下：发 boss:end fall（${r.ev}）`)
  t.expect(r.after.state === 'dormant' && r.after.phase === 1 && r.after.total === 420 && r.after.active === 1 && r.after.pups === 0 && !r.after.engaged,
    `倒下：回第一幕满墨、合着、没崽、收战，人不走就不开打（${JSON.stringify(r.after)}）`)
  t.expect(r.back.state === 'fight' && r.back.phase === 1 && !r.back.busy, `走出去再回来：从第一幕打，不再演登场（${r.back.state}/${r.back.phase}）`)
}

// ───────────────────────────── 五、退出读档（真存档） ─────────────────────────────

async function reload(t) {
  console.log('— 退出读档（真存档，不开 harness）')
  const KEY = 'liubai.save.v2'
  const page = t.page
  await t.open(`skipIntro=1&t=0.70&pos=${GATE[0]},${GATE[1]},${GATE[2]}&yaw=3.1416`, { harness: false })
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
  // 真在砚堂歇一次（坐下、起身；歇处写档，位置记成歇处站的地方），
  // 再进场、倒下一次（残稿 1）、回来打到第二幕，然后刷新。原来是手写 save.pos = 门口（那个点在砚堂前廊的台基里面）
  await t.eval(`game.save.data.brush = true; game.save.data.introDone = true
    const it = lb.interact().items.find((i) => i.id === 'seat:yantang'); lb.teleport(it.pos[0], it.pos[2] + 0.2); return 1`)
  await page.waitForTimeout(800)
  await t.eval(`lb.act('seat:yantang'); return 1`)
  await page.waitForTimeout(3500)
  await t.eval(`lb.hold('interact', true); return 1`); await page.waitForTimeout(100); await t.eval(`lb.hold('interact', false); return 1`)
  await page.waitForTimeout(2500)
  const rested = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
  const stand = await t.eval(`const r = lb.encounters().lastRest; return { r, p: game.save.data.pos }`)
  t.expect(stand.r === 'yantang' && rested?.pos && Math.abs(rested.pos[2] - 286.4) < 0.2 && rested.pos[1] > 29.5, `真存档：砚堂歇过，存档的位置是歇处（${JSON.stringify(rested?.pos)}）`)
  await t.eval(`lb.teleport(-170, 291.5, 28.6, Math.PI)`)
  await page.waitForTimeout(7000)
  await t.eval(`const V = game.camera.position.constructor; for (let i = 0; i < 5; i++) game.player.hurt({ attacker: 'test', move: 'test', amount: 9999, pos: game.player.state.position.clone(), dir: new V(0, 0, 1), heavy: true, tucked: false }); return 1`)
  await page.waitForTimeout(4500)
  await t.eval(`lb.teleport(-170, 291.5, 28.6, Math.PI)`)
  await page.waitForTimeout(3000)
  // 打到第二幕
  await t.eval(`const b = lb.mozhuDebug.boss(); b.pending = 2`)
  await page.waitForTimeout(4000)
  let st = await t.eval(`const b = lb.mozhu(); return { state: b.state, phase: b.phase, res: game.save.data.bosses?.mozhu?.residues }`)
  t.expect(st.phase === 2 && st.res === 1, `真存档：倒下一次（残稿 ${st.res}），回来打到第二幕（${st.state}/${st.phase}）`)
  await t.open(`skipIntro=1&t=0.70`, { harness: false })
  await page.waitForTimeout(2500)
  st = await t.eval(`const b = lb.mozhu(); const p = game.player.state.position
    const res = []; game.scene.traverse((o) => { if (o.name === 'combat-charcoal' && o.visible) res.push(o.matrix.elements[13]) })
    return { b: b && { state: b.state, phase: b.phase, total: b.total }, pos: [p.x, p.y, p.z], above: lb.groundProbe(p.x, p.y + 1.5, p.z), move: game.player.state.move, res }`)
  t.expect(st.b && st.b.state === 'dormant' && st.b.phase === 1 && st.b.total === 420, `读档：Boss 从第一幕满墨开始（${JSON.stringify(st.b)}）`)
  t.expect(Math.hypot(st.pos[0] + 170.35, st.pos[2] - 286.4) < 0.3 && Math.abs(st.above - st.pos[1]) < 0.05 && st.move === 'ground',
    `读档：人在砚堂的歇处、站在台基上（${st.pos.map((v) => v.toFixed(2))}，脚下 ${st.above && st.above.toFixed(2)}）`)
  t.expect(st.res.length === 1 && Math.abs(st.res[0] - 28.35) < 0.3, `读档：残稿摆在砚面上（高 ${st.res.map((v) => v.toFixed(2))}，砚面 28.35）`)
  // 最坏的情况：存档里的位置落在砚上（例如别的系统在场里存过一次）
  // 游戏在关页面、刷新时会存一次（flow.ts saveNow，交战中不存）。原来在这一局上改了位置就刷新，
  // 刷新那一下这一局把人此刻的位置（砚堂歇处）写了回去。改成拿这一份存档改好，在试玩模式（不读写存档）的页面上写进去，再真开
  const planted = await t.eval(`const d = JSON.parse(JSON.stringify(game.save.data)); d.pos = [-168, 28.5, 300]; return d`)
  await t.open('t=0.70')
  await page.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify(d)), [KEY, planted])
  await t.open(`skipIntro=1&t=0.70`, { harness: false })
  await page.waitForTimeout(2500)
  st = await t.eval(`const b = lb.mozhu(); const p = game.player.state.position; return { b: b && { state: b.state, phase: b.phase, total: b.total }, pos: [p.x, p.y, p.z], above: lb.groundProbe(p.x, p.y + 1.5, p.z), done: !!(game.save.data.bosses.mozhu && game.save.data.bosses.mozhu.done) }`)
  t.expect(st.b && st.b.state === 'dormant' && st.b.phase === 1 && st.b.total === 420, `读档（存档的位置在砚上）：Boss 从第一幕满墨开始（${JSON.stringify(st.b)}）`)
  // 门口那一点在砚堂前廊的台基里；挪过去要站在台基面上（29.94），不嵌在里面
  t.expect(Math.hypot(st.pos[0] - GATE[0], st.pos[2] - GATE[2]) < 1.5 && Math.abs(st.above - st.pos[1]) < 0.05, `读档：人在门口、站在台基面上（${st.pos.map((v) => v.toFixed(2))}，脚下 ${st.above && st.above.toFixed(2)}）`)
  t.expect(!st.done, '读档：没赢')

  // 赢一次（直接进第三幕、打穿），等收场演完，再刷新
  await t.eval(`lb.teleport(-170, 291.5, 28.6, Math.PI)`)
  await page.waitForTimeout(1500)
  await t.eval(`const b = lb.mozhuDebug.boss(); b.introSeen = true; b.enterPhase(3, false); lb.mozhuDebug.setInk(106); b.main.boneT = 4000`)
  await t.eval(`const b = lb.mozhuDebug.boss(); const a = b.main; const me = game.combat.list.find((c) => c.id === 'player'); lb.teleport(a.pos.x, a.pos.z - 3.8, a.pos.y + 0.05, 0)`)
  await page.waitForTimeout(200)
  await t.eval(`const b = lb.mozhuDebug.boss(); const a = b.main; a.boneT = 4000; b.pending = 'win'`)
  await page.waitForTimeout(15500)
  let saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY)
  t.expect(saved && saved.bosses && saved.bosses.mozhu && saved.bosses.mozhu.done === true, `赢了：存档里 bosses.mozhu.done（${saved && JSON.stringify(saved.bosses)}）`)
  await t.open(`skipIntro=1&t=0.70`, { harness: false })
  await page.waitForTimeout(2500)
  st = await t.eval(`
    const p = game.player.state.position
    return { boss: lb.enemies().filter((e) => /^mozhu/.test(e.id)).length, stone: !!game.scene.getObjectByName('mozhu-stone'), clear: lb.mozhuDebug.arena.clear, solid: lb.mozhuDebug.arena.stoneSolid,
      sit: game.interact.list().some((i) => i.id === 'mozhu-stone') }`)
  t.expect(st.boss === 0, `读档以后墨猪不再出现（${st.boss}）`)
  t.expect(st.stone && st.solid, `读档以后墨猪石还在，碰撞是实的（${st.stone}/${st.solid}）`)
  t.expect(st.clear === 1, `读档以后砚池是清水（${st.clear}）`)
  // 坐上去
  await t.eval(`lb.teleport(-170, 299.6, 28.45, 0)`)
  await page.waitForTimeout(800)
  st = await t.eval(`return { picked: game.interact.picked && game.interact.picked.id }`)
  t.expect(st.picked === 'mozhu-stone', `读档以后墨猪石能坐（提示：${st.picked}）`)
  await page.evaluate((k) => localStorage.removeItem(k), KEY)
}

// ───────────────────────────── 六、赢了以后 ─────────────────────────────

async function after(t, shots) {
  console.log('— 赢了以后：坐、团扇、brush:wet 一次、清水、碰撞')
  await openArena(t, '', { ui: true })
  await t.eval(`__mz.init('cleave')`)
  await engage(t)
  await t.eval(`const b = lb.mozhuDebug.boss(); b.enterPhase(3, false); lb.mozhuDebug.setInk(5); const a = b.main; a.boneT = 4000; lb.ai(false)
    lb.teleport(a.pos.x, a.pos.z - 3.9, a.pos.y + 0.05, 0); __cb.run(0.1, 60)
    const me = __mz.me(); game.combat.strike(me, Object.assign({}, game.combat.moves['dian']), Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))`)
  await t.eval(`__cb.run(0.2, 60)`)
  let st = await t.eval(`return { busy: game.interact.busy, pending: lb.mozhu() && lb.mozhu().state }`)
  t.expect(st.busy, `打穿第三幕：演收场（${JSON.stringify(st)}）`)
  if (shots) {
    // 塌、一笔竖、退远、团扇题字、笔湿了
    await t.eval(`__cb.run(1.4, 60)`); await t.shot('g6-win-a')
    await t.eval(`__cb.run(1.7, 60)`); await t.shot('g6-win-b')
    await t.eval(`__cb.run(2.6, 60)`); await t.shot('g6-win-c')
    await t.eval(`__cb.run(3.4, 60)`); await t.shot('g6-win-d')
    await t.eval(`__cb.run(1.6, 60)`); await t.shot('g6-win-e')
  }
  await t.eval(`__cb.run(16, 60)`)
  st = await t.eval(`
    return { busy: game.interact.busy, wet: __mz.wet || 0, done: game.save.data.bosses.mozhu.done, ends: __mz.bot.log.ends, clear: lb.mozhuDebug.arena.clear, solid: lb.mozhuDebug.arena.stoneSolid,
      boss: lb.enemies().filter((e) => /^mozhu/.test(e.id)).length, stone: !!game.scene.getObjectByName('mozhu-stone'), engaged: game.combat.engaged }`)
  t.expect(!st.busy && st.done && st.ends.includes('win') && !st.engaged, `收场演完：存了 done、boss:end win、收战（${JSON.stringify(st)}）`)
  t.expect(st.wet === 1, `brush:wet 只发一次（${st.wet}）`)
  t.expect(st.clear === 1 && st.solid && st.stone && st.boss === 0, `砚池清水、墨猪石在且实、墨猪没了`)
  // 石头挡人：往石头里走，走不进去
  const block = await t.eval(`lb.teleport(-170, 298.6, 28.45, Math.PI); lb.setCam(0); lb.move(0, -1); __cb.run(1.2, 60); lb.move(0, 0); const p = game.player.state.position; return [p.x, p.y, p.z]`)
  t.expect(block[2] < 301.7 - 1.0 || block[1] > 28.35 + 0.8, `墨猪石的碰撞挡人（停在 ${block.map((v) => v.toFixed(2))}）`)
  // 坐
  await t.eval(`lb.teleport(-170, 299.6, 28.45, 0); __cb.run(0.5, 60)`)
  st = await t.eval(`return { picked: game.interact.picked && game.interact.picked.id, label: game.interact.picked && game.interact.picked.label }`)
  t.expect(st.picked === 'mozhu-stone' && st.label === '坐', `墨猪石有“坐”的提示（${st.picked}/${st.label}）`)
  await t.eval(`lb.hold('interact', true); __cb.run(0.05, 60); lb.hold('interact', false); __cb.run(4.5, 60)`)
  st = await t.eval(`
    const m = document.querySelector('.lb-mount'); const g = lb.mozhuStone()
    const p = game.player.state.position
    return { sitting: g.sitting, cls: m && m.className, text: m && m.textContent, ghost: g.ghost, carrying: game.player.carrying, pos: [p.x, p.y, p.z] }`)
  t.expect(st.sitting && st.carrying, `坐上墨猪石（${st.sitting}/${st.carrying}，人在 ${st.pos.map((v) => v.toFixed(2))}）`)
  t.expect(st.cls && st.cls.includes('lb-mount-fan'), `画框是团扇（${st.cls}）`)
  t.expect(st.text && st.text.includes('野渡无人舟自横'), `团扇里题“野渡无人舟自横”`)
  t.expect(st.ghost && st.ghost.visible && st.ghost.alpha > 0.5, `野渡的淡影只在坐着时看得见（${JSON.stringify(st.ghost)}）`)
  if (shots) await t.shot('g6-sit')
  await t.eval(`__cb.run(0.85, 60)`)
  const f1 = await t.eval(`return lb.mozhuStone().ghost.frame`)
  t.expect(f1 !== st.ghost.frame, `淡影两帧循环（${st.ghost.frame} → ${f1}）`)
  await t.eval(`lb.hold('interact', true); __cb.run(0.05, 60); lb.hold('interact', false); __cb.run(1.6, 60)`)
  st = await t.eval(`const g = lb.mozhuStone(); return { sitting: g.sitting, ghost: g.ghost.visible, carrying: game.player.carrying, ctl: game.player.state.control, busy: game.interact.busy }`)
  t.expect(!st.sitting && !st.ghost && !st.carrying && st.ctl && !st.busy, `起身：淡影没了，交还控制（${JSON.stringify(st)}）`)
  st = await t.eval(`return { wet: __mz.wet || 0 }`)
  t.expect(st.wet === 1, `坐过以后 brush:wet 还是一次（${st.wet}）`)
}

// ───────────────────────────── 七、过场被拒 ─────────────────────────────
// 卷首没展开、或同一帧别的系统先开了过场，g.interact.play 直接回 'refused'：登场、收场演不了，要紧的事照样办
// （原来登场被拒不发 boss:start；收场被拒 Boss 停在 'scene'，存档、石头、brush:wet 都不会来）

async function refuse(t) {
  console.log('— 过场被拒：登场、收场')
  await openArena(t)
  await t.eval(`window.__ev = []; for (const n of ['boss:start', 'boss:end', 'brush:wet']) game.events.on(n, (p) => __ev.push(n + ':' + (p.how || '')))
    const real = game.interact.play.bind(game.interact)
    window.__block = (on) => { game.interact.play = on ? (sc) => (/^mozhu/.test(sc.name) ? Promise.resolve('refused') : real(sc)) : real }
    __block(true); lb.teleport(-170, 291.5, 28.6, Math.PI); __cb.run(0.3, 60); return 1`)
  // play 的 then 是微任务：这一段脚本跑完才轮到（真游戏里下一帧就到）
  let st = await t.eval(`__cb.run(0.1, 60); return { s: lb.mozhu().state, ev: __ev.slice() }`)
  t.expect(st.s === 'fight' && st.ev.includes('boss:start:'), `登场被拒：照样开打、发 boss:start（${JSON.stringify(st)}）`)
  await t.eval(`lb.god(true); const b = lb.mozhuDebug.boss(); b.enterPhase(3, false); lb.mozhuDebug.setInk(5); const a = b.main; a.boneT = 4000; lb.ai(false)
    a.act.k = 'idle'; a.act.ph = 'hold'; a.sink = 0; a.ball = 0; a.pos.set(-170, lb.mozhuDebug.floorAt(-170, 299), 299)
    lb.teleport(a.pos.x, a.pos.z - 3.9, a.pos.y + 0.05, 0); __cb.run(0.1, 60); __ev.length = 0
    const me = __mz.me(); game.combat.strike(me, Object.assign({}, game.combat.moves['dian']), Math.atan2(-(a.pos.x - game.player.state.position.x), -(a.pos.z - game.player.state.position.z)))
    __cb.run(0.2, 60); return 1`)
  st = await t.eval(`__cb.run(0.3, 60); __block(false); lb.ai(true); lb.god(false)
    const m = lb.mozhu(); return { s: m ? m.state : 'gone', ev: __ev.slice(), solid: lb.mozhuDebug.arena.stoneSolid, clear: lb.mozhuDebug.arena.clear, engaged: !!game.combat.engaged }`)
  t.expect(st.s === 'gone' && st.ev.includes('boss:end:win') && st.ev.includes('brush:wet:') && st.solid && st.clear === 1 && !st.engaged,
    `收场被拒：照样收战、发 brush:wet、石头立起来、清水（${JSON.stringify(st)}）`)
}

export default async function (t, args = {}) {
  const only = args.only ? String(args.only).split(',') : ['rules', 'timing', 'bot1', 'bot2', 'leave', 'fall', 'reload', 'win', 'refuse']
  const hzs = args.hz ? String(args.hz).split(',').map(Number) : [30, 60, 144]
  const shots = !!args.shots
  if (only.includes('rules')) await rules(t)
  if (only.includes('timing')) for (const hz of hzs) await timing(t, hz)
  if (only.includes('bot1')) {
    // 竹桩这条路要真走过：一号每一局都在找竹桩，但它也会在收势的空当里竖劈，所以单看一局可以一次没串住；
    // 几个帧率合起来一次都没串住，说明竹桩（或机器人的引法）坏了
    let skewers = 0
    const runs = {}
    for (const hz of hzs) {
      runs[hz] = await bot(t, 'cleave', hz, shots, !!args.trace)
      skewers += runs[hz].skewers
    }
    t.expect(skewers > 0, `一号把它引进过竹桩（${hzs.join('/')} Hz 一共串住 ${skewers} 次）`)
    // 竹桩要真有用：同一个帧率，再跑一个不引竹桩、贴身竖劈 + 轻笔的对照；第一幕（“把滚引进竹桩”）
    // 一号要明显快、挨得不比它多
    const hz = hzs.includes(60) ? 60 : hzs[0]
    const brawl = await bot(t, 'brawl', hz, false, !!args.trace)
    const p1 = (l) => ((l.phases.find((p) => p.phase === 2) || {}).t - l.firstMove) / 1000
    const one = runs[hz]
    // “挨得不比它多”只比第一幕（竹桩是第一幕的对策；后两幕挨的多半是墨滴崽，一局一个样）；再加全程更快
    t.expect(p1(one) < p1(brawl) * 0.8 && one.hurtP1 <= brawl.hurtP1 && one.seconds < brawl.seconds, `竹桩这条路明显更好：第一幕 ${p1(one).toFixed(1)} 秒对 ${p1(brawl).toFixed(1)} 秒、挨了 ${Math.round(one.hurtP1)} 对 ${Math.round(brawl.hurtP1)}；全程 ${Math.round(one.seconds)} 对 ${Math.round(brawl.seconds)} 秒（全程挨了 ${Math.round(one.hurt)} 对 ${Math.round(brawl.hurt)}，${hz} Hz）`)
  }
  if (only.includes('bot2')) for (const hz of hzs) await bot(t, 'parry', hz, shots, !!args.trace)
  if (only.includes('brawl') && !only.includes('bot1')) for (const hz of hzs) await bot(t, 'brawl', hz, shots, !!args.trace)
  if (only.includes('leave')) await leave(t)
  if (only.includes('fall')) await fall(t)
  if (only.includes('win')) await after(t, shots)
  if (only.includes('reload')) await reload(t)
  if (only.includes('refuse')) await refuse(t)
}
