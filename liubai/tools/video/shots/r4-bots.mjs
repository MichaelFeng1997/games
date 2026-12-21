// 第四版视频（r4.mjs）用的机器人：页面里一步一步跑的小脚本，只经真输入操作主角（lb.move 推摇杆、lb.hold 按键），
// 由镜头单的 every 在每一步（摇杆、按键之后、game.step 之前）调一次。
//
// MZ：打墨猪。照抄 tools/scenarios/boss-mozhu.mjs 的 PAGE（window.__mz：读 Boss 的状态、站位、引竹桩、接、让、跳浪），
//     多一种打法 'show'（给视频用）：一号的“引竹桩 + 竖劈”，滚到跟前按 C 让（二号的时机），甩来的墨滴站住按右键接（二号）——
//     一场里竹桩、让、接、白描一瞬都看得到。测试里的三种打法照旧。
//     注意：录像的驾驶员每一步会把 jump、sprint、drop、recenter 这几个键按它自己的表重设一遍，
//     所以 MZ_SEG 在 inputTick 之后把 __mz 还按着的键再按一次（VB 的 tick 也一样）。
// MZ_SEG：墨猪一整段（打、赢、走到墨猪石坐下）。VB：通用的推杆、按键、镜头的手。SF：小遭遇（滴、版、圭角）。
// GY_STEP：稿院一整段。BEAD_CAM：提笔那段镜头跟着逃走的墨滴。LEARNED：走路的提示当作已经会了。

export const MZ = /* js */ `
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
    // 视频（show）第三幕：站位离北沿至少五米多。砚堂前廊有一道镜头的栅（z 288.5），贴着它站，墨猪从南边滚过去时
    // 锁定的镜头要从北边绕，被栅挤到帽子后面一米（前两幕的站位不动）
    if (mz.bot.kind === 'show' && B().phase === 3 && sz < (mz.northKeep ?? 294.2)) continue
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
  const cleave = b.kind === 'cleave' || b.kind === 'brawl' || b.kind === 'show'
  // 视频（show）：站位、出笔照一号；滚、甩照二号（让、接）
  const reads = b.kind === 'show'
  const busy = !!a && BUSY.has(a)

  // 锁定：一、三幕锁着它（只有一只）；第二幕解开（两半、四只崽：出笔靠软吸附找最近的）
  // 第二幕解开（两半、四只崽：出笔靠软吸附找最近的）；视频里那时镜头由 MZ_SEG 的“镜头的手”对着最近的一团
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
    if (cleave && !reads) {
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
    if (cleave && !reads) {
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
  if (!cleave || reads) {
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
      if (skewered && body.skewerT > 1300 && (b.kind === 'cleave' || reads) && !(body.boneT > 0)) {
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

// ───────────────────────────── 通用：推杆、按键、镜头的手 ─────────────────────────────

/** window.__vb：给各段的机器人用。按键按游戏时间放开；驾驶员重设过的键，tick() 再按回去 */
export const VB = /* js */ `
const vb = (window.__vb = window.__vb || {})
vb.S = () => game.player.state
vb.held = {}
vb.go = (dx, dz, k = 1) => {
  const l = Math.hypot(dx, dz)
  if (l < 1e-6) return lb.move(0, 0)
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * k, (-sn * dx - c * dz) * k)
}
/** 走到 (x, z)：到了返回 true；slow 米以内放慢 */
vb.goTo = (x, z, tol = 0.4, k = 1, slow = 1.2) => {
  const p = vb.S().position, dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz)
  if (d < tol) { lb.move(0, 0); return true }
  vb.go(dx, dz, Math.min(k, Math.max(0.3, d / slow)))
  return false
}
vb.press = (b, ms = 40) => { lb.hold(b, true); vb.held[b] = game.time + ms / 1000 }
vb.hold = (b, on) => { lb.hold(b, on); if (on) vb.held[b] = Infinity; else delete vb.held[b] }
vb.tick = () => { for (const b of Object.keys(vb.held)) { if (game.time >= vb.held[b]) { lb.hold(b, false); delete vb.held[b] } else lb.hold(b, true) } }
vb.release = () => { for (const b of Object.keys(vb.held)) lb.hold(b, false); vb.held = {}; lb.move(0, 0) }
/** 镜头的手（没锁定时）：像人拿鼠标，把镜头转到“人后面、看着 (x, z)”，再偏开 side 弧度；二阶阻尼，转速有上限 */
vb.cam = { vel: 0, pvel: 0 }
vb.aim = (x, z, side = 0.25, pitch = null, lag = 0.7, maxRate = 2.2) => {
  const r = game.player.rig, p = vb.S().position, H = 1 / 60
  let want = Math.atan2(p.x - x, p.z - z) + side
  let e = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw))
  const w = 2 / lag
  vb.cam.vel += (w * w * e - 2 * w * vb.cam.vel) * H
  vb.cam.vel = Math.max(-maxRate, Math.min(maxRate, vb.cam.vel))
  let ly = 0
  if (pitch !== null) {
    const ep = pitch - r.pitch
    vb.cam.pvel += (w * w * ep - 2 * w * vb.cam.pvel) * H
    ly = vb.cam.pvel * H
  }
  game.input.virtual.lookX = -vb.cam.vel * H || 1e-9
  game.input.virtual.lookY = ly
}
vb.aimReset = () => { vb.cam.vel = 0; vb.cam.pvel = 0 }
return true
`

/**
 * 墨猪一整段：走进砚池（登场）→ 打（__mz 'show'）→ 赢的过场 → 走到墨猪石跟前坐下（野渡的淡影）。
 * 没锁定的时候镜头的手对着最近的那一团（或墨滴崽）。
 */
export const MZ_SEG = /* js */ `
const mz = window.__mz, vb = window.__vb, S = game.player.state, p = S.position
const A = rec.mzSeg || (rec.mzSeg = { st: 'fight' })
const boss = lb.mozhuDebug.boss()
if (A.st === 'fight') {
  if ((!boss || boss.state === 'done') && game.save.data.bosses?.mozhu?.done && !game.interact.busy) { mz.release(); A.st = 'walk'; A.t0 = t }
  else {
    mz.inputTick()
    for (const k of Object.keys(mz.held)) lb.hold(k, true)
    mz.tick()
    if (boss && boss.state === 'fight' && !game.combat.lock && !game.interact.busy) {
      const pups = lb.enemies().filter((e) => /^mozhu-pup/.test(e.id) && e.state !== 'resolved')
      let best = null, bd = 1e9
      for (const b of boss.bodies) if (b.active) { const d = Math.hypot(b.pos.x - p.x, b.pos.z - p.z); if (d < bd) { bd = d; best = [b.pos.x, b.pos.z] } }
      for (const e of pups) { const d = Math.hypot(e.pos[0] - p.x, e.pos[2] - p.z); if (d < 4.5 && d < bd) { bd = d; best = [e.pos[0], e.pos[2]] } }
      if (best) vb.aim(best[0], best[1], 0.3, -0.3)
    } else vb.aimReset()
  }
}
if (A.st === 'walk') {
  const it = lb.interact().items.find((i) => i.id === 'mozhu-stone')
  if (!it) return
  vb.tick()
  // 镜头的手：赢的过场把镜头留在人的西南，跟随镜头却还停在打完那一下的东北。不管它的话，镜头交还时直直地从人头顶穿过去，
  // 原来坐下那一下人在画外。像人那样边走边把镜头带到身后、朝北（坐看的画也朝北）：
  // 看得见他上石头、坐下，镜头再从他身后升起来
  vb.aim(-130, 135, 0, null, 0.5, 2.8)
  if (vb.goTo(it.pos[0], it.pos[2] + 1.0, 0.35, 0.6)) { vb.press('interact', 80); A.st = 'sat'; A.t0 = t }
}
if (A.st === 'sat') { vb.tick(); lb.move(0, 0) }
`

/**
 * 小遭遇的机器人（window.__sf）：只经真输入。用前先装 VB。
 *   __sf.init({ enc, banPlan, waitParry, stand, parryMax, lockR })  enc：遭遇名（疵的 id 以 'nanlu:<enc>:' 开头）
 *   __sf.step(t)             每一步调一次（every 里）
 * 读招：对着自己的单线预警，离出手不到 90 毫秒时点右键（接）；接的那一下转过去对着它。
 * 打：锁定最近的（没锁着、10 米内按一下 R）；贴到 1.2 米内出轻笔（三连，间隔 0.3 秒）；破了（炭稿）就过去对着它点一下（点化）。
 * 版的打法（banPlan）：'front'：先正面落一笔（滑开），再点右键扇翻它，躺着时轻笔；'side'：绕到它侧面（它每秒只转 90°）再落笔。
 *   一场里第 n 只版用 banPlan[n]（不够就用最后一个）。
 * waitParry：先站在 stand 米外等它出招、接住这么多下再上去打（第一滴用）；parryMax：接过这么多下就不再接（落白那段用）；
 * lockR：多近就锁定（0 = 不锁，镜头由镜头单管）。
 */
export const SF = /* js */ `
const vb = window.__vb
const sf = (window.__sf = window.__sf || {})
sf.init = (o) => {
  sf.o = Object.assign({ parry: true, reach: 1.25, lockR: 10, banPlan: ['front'], only: null }, o)
  sf.answered = new Set()
  sf.lightN = 0; sf.nextLight = 0; sf.combo = 0
  sf.banState = {}; sf.banOrder = []
  sf.log = []
  sf.lockCd = 0
  sf.parried = 0
}
sf.mine = (e) => String(e.id).startsWith('nanlu:' + sf.o.enc + ':')
sf.foes = () => lb.enemies().filter((e) => e.state !== 'resolved' && sf.mine(e) && (!sf.o.only || sf.o.only(e)))
sf.dist = (e) => { const p = vb.S().position; return Math.hypot(e.pos[0] - p.x, e.pos[2] - p.z) }
sf.face = (x, z) => {
  const s = vb.S(), p = s.position
  const want = Math.atan2(-(x - p.x), -(z - p.z))
  const d = Math.abs(Math.atan2(Math.sin(want - s.yaw), Math.cos(want - s.yaw)))
  if (d > 0.4) vb.go(x - p.x, z - p.z, 0.16)
  else lb.move(0, 0)
}
sf.lockOn = (want) => {
  const cur = game.combat.lock
  if (game.time < sf.lockCd) return
  if (want && cur && cur.id === want) return
  if (!want && !cur) return
  sf.lockCd = game.time + 0.45
  vb.press('recenter', 40)
}
sf.busy = () => { const a = vb.S().action; return !!a && a !== 'heavy.charge' }
sf.step = (t) => {
  vb.tick()
  const S = vb.S(), p = S.position
  // 落白、重新点出以后：站一会儿（stop 记的是点出的时刻）
  if (sf.o.stop != null) { lb.move(0, 0); return }
  if (game.interact.busy || !S.control) { lb.move(0, 0); return }
  const foes = sf.foes()
  if (!foes.length) { lb.move(0, 0); if (game.combat.lock) sf.lockOn(null); return }
  // —— 读招：对着我的单线 ——
  const C = lb.combat()
  // parryMax：接过这么多下以后就不再接（贪刀：落白那一段用）
  if (sf.o.parry && !(sf.o.parryMax != null && sf.parried >= sf.o.parryMax)) {
    for (const tg of C.telegraphs) {
      if (tg.cancelled || tg.kind !== 'line' || sf.answered.has(tg.id)) continue
      const f = foes.find((e) => e.id === tg.owner)
      // 够不着我的不管（滴、版的招都只有两米上下；圭角是扑过来的，远也要管）
      if (!f || sf.dist(f) > (f.kind === 'guijiao' ? 16 : sf.o.parryR ?? 3.6)) continue
      const left = (1 - tg.progress) * tg.ms
      if (tg.progress > (sf.o.waitFrom ?? 0.6)) {
        // 站住、转过去对着它，等
        if (left <= 95) { vb.press('guard', 40); sf.answered.add(tg.id); sf.parried = (sf.parried || 0) + 1; sf.target = f.id; sf.nextLight = game.time + (sf.o.afterParry ?? 0.25); sf.log.push([+t.toFixed(2), 'parry', f.id]); return }
        if (!sf.busy()) { if (game.combat.lock && game.combat.lock.id === f.id) lb.move(0, 0); else sf.face(f.pos[0], f.pos[2]) }
        return
      }
    }
  }
  // —— 点化 ——
  const broken = foes.filter((e) => e.state === 'broken').sort((a, b) => sf.dist(a) - sf.dist(b))[0]
  if (broken) {
    if (game.combat.lock && game.combat.lock.id !== broken.id) sf.lockOn(null)
    const d = sf.dist(broken)
    if (d > broken.radius + 1.0) { vb.go(broken.pos[0] - p.x, broken.pos[2] - p.z, 1); return }
    if (!sf.busy()) { sf.face(broken.pos[0], broken.pos[2]); if (game.time > sf.nextLight) { vb.press('attack', 40); sf.nextLight = game.time + 0.5; sf.log.push([+t.toFixed(2), 'dianhua', broken.id]) } }
    return
  }
  const live = foes.filter((e) => e.state !== 'broken')
  live.sort((a, b) => sf.dist(a) - sf.dist(b))
  const f = sf.target && live.find((e) => e.id === sf.target) || live[0]
  sf.target = f.id
  const d = sf.dist(f)
  const dx = f.pos[0] - p.x, dz = f.pos[2] - p.z
  if (sf.busy()) { lb.move(0, 0); return }
  // —— 版 ——
  if (f.kind === 'ban') {
    let B = sf.banState[f.id]
    if (!B) { sf.banOrder.push(f.id); const plan = sf.o.banPlan[Math.min(sf.banOrder.length - 1, sf.o.banPlan.length - 1)]; B = sf.banState[f.id] = { plan, ph: plan === 'front' ? 'front' : 'side', t: 0 } }
    const dbg = lb.enemy(f.id).debug()
    const face = dbg.face ?? 0
    if (game.combat.lock?.id !== f.id && d < sf.o.lockR) sf.lockOn(f.id)
    if (dbg.flat) {
      // 躺着：哪儿都吃笔
      if (d > f.radius + sf.o.reach) { vb.go(dx, dz, 1); return }
      lb.move(0, 0)
      if (game.time > sf.nextLight) { vb.press('attack', 40); sf.nextLight = game.time + 0.32 }
      return
    }
    if (B.ph === 'front') {
      // 正面落一笔：滑开
      if (d > f.radius + sf.o.reach + 0.2) { vb.go(dx, dz, 1); return }
      lb.move(0, 0)
      vb.press('attack', 40); B.ph = 'fan'; B.t = game.time + 0.75; sf.log.push([+t.toFixed(2), 'front', f.id])
      return
    }
    if (B.ph === 'fan') {
      // 扇要够得着（2 米）：滑开以后它可能退了一步
      if (d > f.radius + 1.5) { vb.go(dx, dz, 0.8); return }
      lb.move(0, 0)
      if (game.time < B.t) return
      vb.press('guard', 40); B.ph = 'flat'; B.t = game.time + 1.0; B.fans = (B.fans || 0) + 1; sf.log.push([+t.toFixed(2), 'fan', f.id])
      return
    }
    if (B.ph === 'flat') {
      // 扇了没倒（推开了、或者在出手）：再走近扇；扇三回都不倒就改绕侧面
      if (game.time > B.t) { B.ph = (B.fans || 0) >= 3 ? 'side' : 'fan'; B.t = game.time }
      lb.move(0, 0)
      return
    }
    if (B.ph === 'side') {
      // 绕到侧面：目标点在它朝向的侧后方，它每秒只转 90°
      const fdx = -Math.sin(face), fdz = -Math.cos(face)
      const rel = Math.atan2(-dx, -dz) - Math.atan2(fdx, fdz)
      const off = Math.abs(Math.atan2(Math.sin(rel), Math.cos(rel)))
      if (off > 1.15 && d < f.radius + sf.o.reach + 0.3) { lb.move(0, 0); if (game.time > sf.nextLight) { vb.press('attack', 40); sf.nextLight = game.time + 0.3; sf.log.push([+t.toFixed(2), 'side', f.id, +off.toFixed(2)]) } return }
      const sgn = B.sgn || (B.sgn = Math.sin(rel) >= 0 ? 1 : -1)
      const a = Math.atan2(fdx, fdz) + sgn * 1.75
      const tx = f.pos[0] + Math.sin(a) * (f.radius + 1.0), tz = f.pos[2] + Math.cos(a) * (f.radius + 1.0)
      vb.hold('sprint', d > 3)
      vb.goTo(tx, tz, 0.15, 1, 0.6)
      return
    }
  }
  // —— 别的：贴上去轻笔三连 ——
  if (game.combat.lock?.id !== f.id && d < sf.o.lockR) sf.lockOn(f.id)
  // 先等它出一招、接住（waitParry 次），再上去打：站在它够得着的地方（stand 米），对着它
  if ((sf.parried || 0) < (sf.o.waitParry || 0)) {
    vb.hold('sprint', false)
    const want = sf.o.stand || 2.0
    if (Math.abs(d - want) > 0.35) { vb.go(d > want ? dx : -dx, d > want ? dz : -dz, Math.min(1, Math.abs(d - want) + 0.2)); return }
    lb.move(0, 0)
    return
  }
  if (d > f.radius + sf.o.reach) { vb.hold('sprint', d > 6); vb.go(dx, dz, 1); return }
  vb.hold('sprint', false)
  lb.move(0, 0)
  if (game.time > sf.nextLight) { vb.press('attack', 40); sf.combo = (sf.combo + 1) % 3; sf.nextLight = game.time + (sf.combo === 0 ? 0.7 : 0.3) }
}
return true
`

/** 提笔那段：墨滴逃的时候，镜头的手跟着它（它没了就停） */
export const BEAD_CAM = /* js */ `
const b = game.scene.getObjectByName('diyidi-bead')
if (b) window.__vb.aim(b.position.x, b.position.z, 0.12, -0.1, 0.6, 2.5)
`

/**
 * 稿院的院门：走到牌坊跟前 → 顶着柱子爬上去（牌坊落成）→ 在顶上站一下 → 朝爬山廊的脚走出去、往下掉了点一下跳撑伞，
 * 顺着廊飞下去（廊落成：捷径一）→ 落进前院 → 回身走到廊脚，顺着刚落成的廊一步步走上去。
 * 和 tools/scenarios/slice-run.mjs、dungeon-gaoyuan.mjs 的 GLIDE_OFF 一样的走法，只是拆成每一步。
 */
export const GY_STEP = /* js */ `
const vb = window.__vb, S = game.player.state, p = S.position, d = lb.drafts()
const G = rec.gy || (rec.gy = { st: 'toFace' })
vb.tick()
// 镜头的手：站上柱顶起、到落地后一会儿，把镜头拨到廊的西北侧，从侧面看人顺着廊飞下去
// （跟在身后的话，镜头会从廊顶上擦过去，被碰撞一下子推近）
if (G.st === 'stand' || G.st === 'glide' || (G.st === 'landed' && t - G.t1 < 0.3)) {
  const tp = d.spots.corridorTop, ft = d.spots.corridorFoot
  const ux = ft[0] - tp[0], uz = ft[2] - tp[2], l = Math.hypot(ux, uz)
  const a = rec.gySide ?? 0.9
  // 顺着廊往下的方向，往东南转 a：镜头就落在西北侧
  const c = Math.cos(a), s2 = Math.sin(a), nx = -uz / l, nz = ux / l
  const dx = (ux / l) * c + nx * s2, dz = (uz / l) * c + nz * s2
  vb.aim(p.x + dx * 10, p.z + dz * 10, 0, -0.22, 0.9, 1.2)
} else if (G.st === 'fight' && !G.aimOff) { vb.aimReset(); G.aimOff = true }
const h = d.hint('paifang', 1)
if (G.st === 'toFace') {
  if (vb.goTo(h.pos[0], h.pos[2], 0.45, 0.75)) { G.st = 'climb'; G.up = false }
} else if (G.st === 'climb') {
  const c = [h.pos[0] - h.face[0] * 1.3, h.pos[2] - h.face[2] * 1.3]
  const far = Math.hypot(c[0] - p.x, c[1] - p.z) > 0.7
  vb.go(far ? c[0] - p.x : -h.face[0], far ? c[1] - p.z : -h.face[2], 1)
  if (S.move === 'climb') G.up = true
  if (G.up && S.move === 'ground' && p.y > d.spots.gateTop[1] + 4) { G.st = 'stand'; G.t1 = t; lb.move(0, 0) }
} else if (G.st === 'stand') {
  lb.move(0, 0)
  if (t - G.t1 > (rec.gyStand ?? 0.9)) G.st = 'glide'
} else if (G.st === 'glide') {
  // 顺着廊飞下去，落到前院东边门里（疵一只只过来，不落在五只当中）：到了那一点的上空就收伞落下去
  const to = rec.gyLand || [-117.5, 297.5]
  vb.go(to[0] - p.x, to[1] - p.z, 1)
  if (S.move === 'glide') G.opened = true
  if (G.opened && !G.closed && S.move === 'glide' && Math.hypot(to[0] - p.x, to[1] - p.z) < (rec.gyClose ?? 2.5)) { press('drop', 0.1); G.closed = true }
  if (!G.opened && S.move === 'air' && S.airTime > 0.22 && S.velocity.y < 0 && game.time > (G.next || 0)) { press('jump', 0.12); G.next = game.time + 0.3 }
  if (G.opened && (S.move === 'ground' || S.move === 'still')) { G.st = 'landed'; G.t1 = t; lb.move(0, 0) }
} else if (G.st === 'landed') {
  lb.move(0, 0)
  if (t - G.t1 > (rec.gyLand ?? 0.4)) { G.st = 'fight'; G.wp = 0 }
} else if (G.st === 'fight') {
  // 前院的疵（三版两滴）围上来：交给小遭遇的机器人；打完喘一口气
  const sf = window.__sf
  if (sf.foes().length) { sf.step(t); G.t2 = t }
  else { lb.move(0, 0); if (t - G.t2 > (rec.gyBreath ?? 1.0)) G.st = 'toFoot' }
} else if (G.st === 'toFoot') {
  // 前院东南墙的门口（门洞在墙上 sa −1.2…2.0，廊脚正落在门洞偏西的那一半）：先到门里一步，再进门、上廊
  const W = rec.gyPath || [[-118.5, 301.1], [-116.6, 301.7]]
  if (vb.goTo(W[G.wp][0], W[G.wp][1], 0.45, 0.9)) G.wp++
  if (G.wp >= W.length) { G.st = 'up'; vb.hold('sprint', false) }
} else if (G.st === 'up') {
  const tp = d.spots.corridorTop
  if (vb.goTo(tp[0], tp[2], 0.6, rec.gyUpSpeed ?? 1)) { G.st = 'top'; lb.move(0, 0) }
} else lb.move(0, 0)
`

/** 第一次玩的走路提示（WASD、跳……）当作已经会了：每段开拍前调（卷首那段不调） */
export const LEARNED = "for (const h of ['move', 'jump', 'sprint', 'climb', 'letgo', 'leap', 'glide', 'closeUmb', 'swim', 'map']) game.ui.hints.learn(h)"
