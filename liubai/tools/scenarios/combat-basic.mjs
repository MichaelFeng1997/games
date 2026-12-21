// 战斗内核的检查：主角每一招的窗口、缓冲与取消、顿、藏锋、让、接与挡、伞被打翻、令牌、软吸附、坠、点化、白描一瞬、倒下。
//   node tools/play.mjs tools/scenarios/combat-basic.mjs [--hz 30,60,144] [--only windows,actiont,hits,buffer,crowd,dodge,parry,guard,tokens,interrupt,aim,plunge,dianhua,baimiao,arc,cancel,tuck,real,fall,peck,res]
//
// 全在擂台（?lab=combat，harness）里跑；每个帧率各开一次页面、各跑一遍。时刻一律按 g.pace.pacedNow（招式的钟），
// 顿按真实时间减 paced 时间量。窗口的允差是 1/120 秒（一个物理子步）。
//
// 各段（--only 可挑）：
//   windows  空挥时 点 / 撇 / 捺 / 竖 / 横 / 扇 / 让 / 接 / 挡 的前摇、判定、收势（挥空多 120）与表相符
//   hits     打假靶子：点（开场第一笔 = 藏锋）/ 撇 / 捺 / 竖 / 横 的顿；打中后判定一完就能接下一笔（取消点 W+A）；
//            横扫藏锋 130+40 被 160 封顶；藏锋 ×1.5
//   buffer   缓冲 150：收势里提前 140 按 → 到取消点（挥空 W+A+120）出；提前 170 按 → 作废；后按的盖掉先按的；
//            同一帧几个键：让 > 撑 > 轻笔 > 重笔
//   crowd    身边 6 米内 ≥3 只疵：顿 ×0.6
//   dodge    让的无敌 [80, 260)；让空（前 100 里落下）不扣气、墨 +10、发 combat:dodge{perfect}；不交战时 C 不出让
//   parry    接的窗口 150；400 内连按缩到 60；接准 墨 +20、形 +3；没接准还按着 → 挡；背后来的接不了；双钩接不了
//   guard    挡掉气（max(6, 伤 ×1.2)），气到 0 → 伞被打翻 1200
//   tokens   令牌最多 2，形 < 30% 时 1
//   interrupt 疵出手后被打破（大脑进了 broken）：它那道挥下一子步就作废，打不着我
//   aim      软吸附：前方 60°、4 米内才转过去；锁定优先
//   plunge   坠：伤害、顿按落差，8 米封顶；落地那一刻判定
//   dianhua  打破的疵 2.5 秒内能点化（形 +15、墨 +30、顿 200）；过了就淡去，左键是普通一笔
//   baimiao  白描一瞬只在接准精英、一群里最后一只点化时有；其余不放慢
//   fall     形到 0 只发一次 player:fall；擂台当场补满就不倒；野外倒下（'fall'）里不再挨打，player:revive 起来
//   peck     攀在墙上左键是啄（120/60/200），撑、让不出
//   actiont  state.actionT = 这一招开始以来的 paced 毫秒：换招时从 0 起，之后每子步加一个 paced 子步
//   res      （野外）笔湿了（brush:wet）墨解锁、回满、记进存档；打赢 Boss 形的上限 +10；脱战 10 秒后墨回、上过色的地方形回
//   arc      点 / 撇 / 捺 / 扇：靶子在弧头、弧尾里面一点都打得中，弧尾外面一点打不中（弧尾那一段在三个帧率下都扫到）
//   cancel   打中后判定一完（W+A）就能取消进让、撑；挥空要到 W+A+120
//   tuck     藏锋的“停”：上一笔收完后停 ≥350 是藏锋（×1.5），停 300、200 不是
//   real     疵真 strike 过来（走 combat 的判定）：单线接准、顿 140、墨 +20；双钩、背后来的接不住；
//            12 米外的疵、我站在它预警线上时点撑是接，线外是扇；了结的疵不推人

import { LAB, events, install, lastSeq, openLab, substepMs } from './combat-lib.mjs'

const r1 = (x) => Math.round(x * 10) / 10
const near0 = (a, b) => Math.abs(a - b) < 1e-6
/** 远处的空地：离假靶子 17 米，它的招、预警都够不着 */
const FAR = { x: 12, z: 12 }

/** 页面里的小工具（装在 __cb 上，跟 combat-lib 的 run / place 一起用） */
const PAGE = `
const cb = window.__cb
const P = () => game.player.state
cb.hz = 60
cb.step = (n = 1) => { for (let i = 0; i < n; i++) cb.run(1 / cb.hz, cb.hz) }
/** 一帧一帧推进，直到条件成立（返回推进了几帧；超时 -1） */
cb.until = (fn, maxS = 4) => { const n = Math.round(maxS * cb.hz); for (let i = 0; i < n; i++) { if (fn(P())) return i; cb.step() } return fn(P()) ? n : -1 }
/** 按一帧就松 */
cb.press = (b) => { lb.hold(b, true); cb.step(); lb.hold(b, false) }
/** 每个物理子步末尾回调（挂在最后一个系统的 fixedUpdate 之后；测试专用，不进源码） */
if (!cb.patched) {
  const sys = game.systems[game.systems.length - 1]
  const f = sys.fixedUpdate
  sys.fixedUpdate = function (...a) { if (f) f.apply(this, a); if (cb.onSub) cb.onSub() }
  cb.patched = true
}
cb.onSub = null
/** 当前招的 actionT 第一次 ≥ x 的那个子步里跑 fn，结果放 cb.out */
cb.atT = (act, x, fn) => { cb.out = undefined; cb.onSub = () => { const s = P(); if (s.action === act && s.actionT >= x - 1e-6) { cb.onSub = null; cb.out = { t: s.actionT, r: fn() } } } }
/** 逐子步记 [action, actionT, iframe, guarding] */
cb.rec = () => { const r = []; cb.onSub = () => { const s = P(); r.push([s.action, s.actionT, s.iframe, s.guarding]) }; return r }
/** 一下打在主角身上（从 from 那边来；from 是参战者 id 或 [x, z]） */
cb.hurt = (from, amount = 8, heavy = false, move = 'test.hit') => {
  const s = P()
  let ax = s.position.x, az = s.position.z - 2, id = 'test'
  if (Array.isArray(from)) { ax = from[0]; az = from[1] }
  else if (from) { const c = game.combat.list.find((c) => c.id === from); if (c) { ax = c.pos.x; az = c.pos.z; id = from } }
  const dir = s.position.clone(); dir.x -= ax; dir.z -= az; dir.y = 0
  if (dir.lengthSq() > 1e-8) dir.normalize()
  return game.player.hurt({ attacker: id, move, amount, pos: s.position.clone(), dir, heavy, tucked: false })
}
/** 擂台的钟（毫秒）；假靶子哪段时间在出招 */
cb.labT = () => lb.lab().t
cb.busy = (t) => {
  const s = t % ${LAB.sweepEveryMs}, c = t % ${LAB.chargeEveryMs}
  return s < 900 || s > ${LAB.sweepEveryMs} - 60 || c < 1400 || c > ${LAB.chargeEveryMs} - 60
}
/** 等到接下来 need 毫秒里假靶子都不出招 */
/** 在远处等假靶子空下来（接下来 need 毫秒不出招），再放到 (x, z) */
cb.near = (x, z, need, y) => { cb.place(${FAR.x}, ${FAR.z}); cb.step(); cb.quiet(need); cb.place(x, z, 0, -1, y); return true }
cb.quiet = (need) => { for (let i = 0; i < 20 * cb.hz; i++) { const t = cb.labT(); let ok = true; for (let d = 0; d <= need; d += 20) if (cb.busy(t + d)) { ok = false; break } if (ok) return i; cb.step() } return -1 }
/** 原地转向 (x, z)（state.yaw 之外控制器另有朝向，要走 teleport） */
cb.face = (x, z) => { const p = P().position; cb.place(p.x, p.z, x - p.x, z - p.z, p.y) }
cb.log = (since = 0) => lb.actionLog(since)
cb.seq = () => { const l = lb.actionLog(0); return l.length ? l[l.length - 1].seq : 0 }
return true
`

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  for (const hz of HZ) {
    const sub = substepMs(hz)
    const TOL = 1000 / 120 + 1e-3
    const near = (a, b, tol = TOL) => Math.abs(a - b) <= tol
    console.log(`══ ${hz} Hz（子步 ${r1(sub)} 毫秒）══`)
    await openLab(t)
    await t.eval(PAGE)
    await t.eval(`window.__cb.hz = ${hz}; return true`)
    const ev = (fn) => t.eval(`const cb = window.__cb, s = game.player.state; ${fn}`)
    const ph = (e) => ({ W: e.active - e.start, A: e.recover - e.active, R: e.end - e.recover, stop: e.hitstop })
    const fmt = (e) => `${e.action} ${r1(e.active - e.start)}/${r1(e.recover - e.active)}/${r1(e.end - e.recover)} 顿 ${r1(e.hitstop)}${e.hit ? ' 中' : ''}${e.tucked ? ' 藏' : ''} ${e.how}`
    const table = await t.eval(`return JSON.parse(JSON.stringify(game.combat.moves))`)
    const feel = await t.call('feel')
    const checkWin = (e, id, o = {}) => {
      const m = table[id]
      const p = ph(e)
      const W = o.W ?? m.windupMs
      const A = o.A ?? m.activeMs
      const R = o.R ?? m.recoverMs + (e.hit ? 0 : m.whiffExtraMs ?? 0)
      t.expect(e.action === id, `${hz}Hz：应是 ${id}，实为 ${e.action}`)
      if (o.W !== null) t.expect(near(p.W, W), `${hz}Hz ${id} 前摇 ${r1(p.W)}，表 ${W}`)
      t.expect(near(p.A, A), `${hz}Hz ${id} 判定 ${r1(p.A)}，表 ${A}`)
      t.expect(near(p.R, R), `${hz}Hz ${id} 收势 ${r1(p.R)}，表 ${R}`)
    }
    const toFar = () => ev(`cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.4)); return true`)
    const despawnAll = () => ev(`for (const b of [...game.enemies.list()]) lb.despawn(b.combatant.id); cb.step(); return true`)
    /** 远处立一个不动、打不破的靶子（AI 关掉的墨滴，墨 1000）：避开假靶子的节拍 */
    const post = async (dx = 0, dz = -2) => {
      await t.call('ai', false)
      const id = (await t.call('spawn', 'modi', FAR.x + dx, FAR.z + dz)).id
      await ev(`const c = lb.enemy('${id}').combatant; c.ink = c.inkMax = 1000; return true`)
      return id
    }

    // ───────────── 窗口（空挥） ─────────────
    if (want('windows')) {
      await toFar()
      let s0 = await ev(`return cb.seq()`)
      // 三连：每一笔收完马上按下一笔（250 内接得上）
      for (let i = 0; i < 3; i++) await ev(`cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
      // 竖：点按 Q（蓄到 300 自己出）；横：按住 1 秒（蓄满 900 出）
      await ev(`cb.step(Math.ceil(cb.hz * 0.4)); cb.press('heavy'); cb.until((s) => s.action === null, 3); return true`)
      const ink0 = await ev(`return s.ink`)
      await ev(`cb.step(Math.ceil(cb.hz * 0.3)); lb.hold('heavy', true); cb.until((s) => s.action === 'heavy.heng', 2); lb.hold('heavy', false); cb.until((s) => s.action === null, 3); return true`)
      const ink1 = await ev(`return s.ink`)
      // 扇（没有招过来时点撑）、让
      await ev(`cb.step(Math.ceil(cb.hz * 0.3)); cb.press('guard'); cb.until((s) => s.action === null, 3); return true`)
      await ev(`cb.step(Math.ceil(cb.hz * 0.3)); cb.press('drop'); cb.until((s) => s.action === null, 3); return true`)
      // 挡：按住撑 0.5 秒（先扇，扇完还按着 = 挡），松手收 160
      await ev(`cb.step(Math.ceil(cb.hz * 0.3)); lb.hold('guard', true); cb.step(Math.round(cb.hz * 0.5)); lb.hold('guard', false); cb.until((s) => s.action === null, 3); return true`)
      // 接：旁边一只墨滴起一道预警（有招过来），点撑
      await t.call('spawn', 'modi', FAR.x, FAR.z - 3)
      await t.call('ai', false)
      await ev(`const b = game.enemies.list()[0]; const p = b.combatant.pos.clone(), q = s.position.clone(); game.combat.telegraph({ owner: b.combatant.id, kind: 'line', ms: 600, path: [p, q] }); cb.step(); cb.press('guard'); cb.until((s) => s.action === null, 3); return true`)
      const log = await ev(`return cb.log(${s0})`)
      for (const e of log) console.log('  ', fmt(e))
      const by = (id, n = 0) => log.filter((e) => e.action === id)[n]
      const need = ['dian', 'pie', 'na', 'heavy.charge', 'heavy.shu', 'heavy.charge', 'heavy.heng', 'fan', 'dodge', 'fan', 'guard', 'parry']
      t.expect(JSON.stringify(log.map((e) => e.action)) === JSON.stringify(need), `${hz}Hz 招的顺序 ${log.map((e) => e.action).join(',')}`)
      if (by('dian')) checkWin(by('dian'), 'dian')
      if (by('pie')) checkWin(by('pie'), 'pie')
      if (by('na')) checkWin(by('na'), 'na')
      const c0 = by('heavy.charge', 0)
      const c1 = by('heavy.charge', 1)
      if (c0) t.expect(near(c0.end - c0.start, table['heavy.shu'].windupMs), `${hz}Hz 竖的前摇（蓄力）${r1(c0.end - c0.start)}，表 300`)
      if (c1) t.expect(near(c1.end - c1.start, table['heavy.heng'].windupMs), `${hz}Hz 横的前摇（蓄力）${r1(c1.end - c1.start)}，表 900`)
      if (by('heavy.shu')) checkWin(by('heavy.shu'), 'heavy.shu', { W: 0 })
      if (by('heavy.heng')) checkWin(by('heavy.heng'), 'heavy.heng', { W: 0 })
      t.expect(near(ink0 - ink1, table['heavy.heng'].inkCost, 0.01), `${hz}Hz 横扫用墨 ${r1(ink0 - ink1)}，表 20`)
      if (by('fan')) checkWin(by('fan'), 'fan')
      if (by('dodge')) checkWin(by('dodge'), 'dodge')
      const gd = by('guard')
      if (gd) t.expect(near(gd.end - gd.recover, table.guard.recoverMs), `${hz}Hz 挡的收势 ${r1(gd.end - gd.recover)}，表 160`)
      const pa = by('parry')
      if (pa) {
        t.expect(near(pa.recover - pa.active, table.parry.activeMs * 1) && pa.active === pa.start, `${hz}Hz 接的窗口 ${r1(pa.recover - pa.active)}，表 150（无前摇）`)
        t.expect(near(pa.end - pa.recover, table.parry.recoverMs), `${hz}Hz 接的收势 ${r1(pa.end - pa.recover)}，表 200`)
      }
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── actionT 的约定 ─────────────
    if (want('actiont')) {
      await despawnAll()
      await post()
      await toFar()
      // 逐子步记：三连（打中，有顿）、蓄力换竖、坠
      await ev(`cb.__r = cb.rec(); cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT > 100, 1); cb.press('attack'); cb.until((s) => s.action === null, 3); cb.step(Math.ceil(cb.hz * 0.5)); cb.press('heavy'); cb.until((s) => s.action === null, 3); cb.place(${FAR.x}, ${FAR.z} + 0.2, 0, -1, ${LAB.y} + 3); cb.press('attack'); cb.until((s) => s.action === null, 3); cb.onSub = null; return true`)
      const rec = await ev(`return cb.__r`)
      const paced = await ev(`return true`)
      let bad = 0
      let changes = 0
      const seen = new Set()
      for (let i = 1; i < rec.length; i++) {
        const [a0, t0] = rec[i - 1]
        const [a1, t1] = rec[i]
        if (!a1) continue
        seen.add(a1)
        if (a1 !== a0 || t1 < t0) {
          changes++
          if (t1 > sub + 1e-6) bad++
        } else if (t1 - t0 > sub + 1e-6 || t1 < t0) bad++
      }
      console.log(`   逐子步 ${rec.length} 个，换招 ${changes} 次，招 ${[...seen].join(' ')}，不对的 ${bad}`)
      t.expect(paced && bad === 0 && seen.has('heavy.charge') && seen.has('heavy.shu') && seen.has('plunge') && seen.has('pie'), `${hz}Hz actionT 应从 0 起、每子步最多走一个子步（不对的 ${bad}）`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 打假靶子：顿、取消点、藏锋 ─────────────
    if (want('hits')) {
      await despawnAll()
      await post()
      await toFar()
      const s0 = await ev(`return cb.seq()`)
      const e0 = await lastSeq(t)
      // 点（第一笔 = 藏锋）→ 判定一完就按撇（早按的进缓冲）→ 捺
      await ev(`cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT > 100, 1); cb.press('attack'); cb.until((s) => s.action === 'pie' && s.actionT > 120, 1); cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
      // 停够 350 再起笔：竖藏锋；停够再按住：横藏锋（170 → 封顶 160）
      await ev(`cb.step(Math.ceil(cb.hz * 0.45)); cb.press('heavy'); cb.until((s) => s.action === null, 3); cb.step(Math.ceil(cb.hz * 0.45)); lb.hold('heavy', true); cb.until((s) => s.action === 'heavy.heng', 2); lb.hold('heavy', false); cb.until((s) => s.action === null, 3); return true`)
      const log = await ev(`return cb.log(${s0})`)
      for (const e of log) console.log('  ', fmt(e))
      const hits = await events(t, { since: e0, names: ['combat:hit'], where: (e) => e.payload.attacker === 'player' })
      const by = (id) => log.find((e) => e.action === id)
      const dian = by('dian')
      const pie = by('pie')
      const na = by('na')
      const shu = by('heavy.shu')
      const heng = by('heavy.heng')
      t.expect(dian && dian.hit && dian.tucked && near(dian.hitstop, 50 + feel.tuckHitstopMs, 0.5), `${hz}Hz 点（藏锋）的顿 ${dian && r1(dian.hitstop)}，表 90`)
      t.expect(pie && pie.hit && !pie.tucked && near(pie.hitstop, 60, 0.5), `${hz}Hz 撇的顿 ${pie && r1(pie.hitstop)}，表 60`)
      t.expect(na && na.hit && near(na.hitstop, 80, 0.5), `${hz}Hz 捺的顿 ${na && r1(na.hitstop)}，表 80`)
      t.expect(shu && shu.hit && shu.tucked && near(shu.hitstop, 110 + feel.tuckHitstopMs, 0.5), `${hz}Hz 竖（藏锋）的顿 ${shu && r1(shu.hitstop)}，表 150`)
      t.expect(heng && heng.hit && heng.tucked && near(heng.hitstop, feel.hitstopCapMs, 0.5), `${hz}Hz 横（藏锋 170）封顶 ${heng && r1(heng.hitstop)}，表 160`)
      // 打中：撇从点的 W+A 起（取消点）；顿不算在 paced 里
      if (dian && pie) t.expect(near(pie.start - dian.start, 90 + 60), `${hz}Hz 打中后的取消点 ${r1(pie.start - dian.start)}，表 150`)
      if (dian) checkWin(dian, 'dian', { R: dian.end - dian.recover })
      // 藏锋 ×1.5
      const amt = (move) => hits.find((e) => e.payload.move === move)?.payload.amount
      t.expect(near(amt('dian'), 8 * 1.5, 1e-6) && near(amt('pie'), 9, 1e-6) && near(amt('na'), 14, 1e-6), `${hz}Hz 藏锋伤害 点 ${amt('dian')} 撇 ${amt('pie')} 捺 ${amt('na')}`)
      t.expect(near(amt('heavy.heng'), 36 * 1.5, 1e-6), `${hz}Hz 横扫藏锋 ${amt('heavy.heng')}，表 54`)
      // 竖：点按 = 蓄 300 = 最轻的 24，藏锋 36
      t.expect(near(amt('heavy.shu'), 24 * 1.5, 0.5), `${hz}Hz 竖（没蓄）藏锋 ${amt('heavy.shu')}，表 36`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 缓冲与挥空的取消 ─────────────
    if (want('buffer')) {
      await toFar()
      const s0 = await ev(`return cb.seq()`)
      const CW = table.dian.windupMs + table.dian.activeMs + table.dian.whiffExtraMs // 270
      // ① 取消点前 140 按：缓冲住，到点出撇
      await ev(`cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT >= ${CW - 140} - 1e-6, 1); cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
      // ② 取消点前 175 按：缓冲作废，点自己收完
      await ev(`cb.step(Math.ceil(cb.hz * 0.6)); cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT >= ${CW - 175} - 1e-6, 1); cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
      // ③ 先按轻笔、再按撑：后按的算（出扇）
      await ev(`cb.step(Math.ceil(cb.hz * 0.6)); cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT >= ${CW - 140} - 1e-6, 1); cb.press('attack'); cb.press('guard'); cb.until((s) => s.action === null, 3); return true`)
      // ④ 同一帧按下几个：让 > 撑 > 轻笔 > 重笔
      const same = await ev(`cb.step(Math.ceil(cb.hz * 0.6)); for (const b of ['heavy', 'attack', 'guard', 'drop']) lb.hold(b, true); cb.step(); const a = s.action; for (const b of ['heavy', 'attack', 'guard', 'drop']) lb.hold(b, false); cb.until((s) => s.action === null, 3); lb.hold('attack', true); lb.hold('heavy', true); cb.step(); const b2 = s.action; lb.hold('attack', false); lb.hold('heavy', false); cb.until((s) => s.action === null, 3); return [a, b2]`)
      const log = await ev(`return cb.log(${s0})`)
      for (const e of log) console.log('  ', fmt(e), e.how)
      const ids = log.map((e) => e.action)
      t.expect(ids[0] === 'dian' && ids[1] === 'pie', `${hz}Hz 缓冲住的撇没出：${ids.join(',')}`)
      if (ids[1] === 'pie') t.expect(near(log[1].start - log[0].start, CW), `${hz}Hz 挥空的取消点 ${r1(log[1].start - log[0].start)}，表 ${CW}`)
      t.expect(ids[2] === 'dian' && log[2].how === 'done' && ids[3] !== 'pie', `${hz}Hz 早按 175 的缓冲应作废：${ids.slice(2, 4).join(',')} ${log[2].how}`)
      t.expect(ids[3] === 'dian' && ids[4] === 'fan', `${hz}Hz 后按的撑应盖掉轻笔：${ids.slice(3, 5).join(',')}`)
      t.expect(same[0] === 'dodge' && same[1] === 'dian', `${hz}Hz 同帧优先：${same.join(',')}（应 dodge,dian）`)
    }

    // ───────────── 围着打：顿 ×0.6 ─────────────
    if (want('crowd')) {
      await despawnAll()
      await post(0, -2)
      await post(-2.2, 1.2)
      await post(2.2, 1.2)
      await toFar()
      await ev(`cb.step(Math.ceil(cb.hz * 0.5)); return true`)
      const s0 = await ev(`return cb.seq()`)
      await ev(`cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
      const e = (await ev(`return cb.log(${s0})`))[0]
      console.log('  ', fmt(e), '（身边 3 只）')
      const want0 = Math.min(feel.hitstopCapMs, ((e ? table[e.action].hitstopMs : 0) + (e?.tucked ? feel.tuckHitstopMs : 0)) * feel.crowdScale)
      t.expect(e && e.hit && near(e.hitstop, want0, 0.5), `${hz}Hz 围着打的顿 ${e && r1(e.hitstop)}，表 ${want0}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 让 ─────────────
    if (want('dodge')) {
      await toFar()
      // 无敌窗口：逐子步记
      await ev(`cb.__r = cb.rec(); cb.press('drop'); cb.until((s) => s.action === null, 2); cb.onSub = null; return true`)
      const rec = await ev(`return cb.__r.filter((r) => r[0] === 'dodge')`)
      const on = rec.filter((r) => r[2])
      const i0 = on.length ? on[0][1] : -1
      const i1 = on.length ? on[on.length - 1][1] : -1
      console.log(`   让的无敌 actionT ${r1(i0)} … ${r1(i1)}（应 [80, 260)）`)
      t.expect(on.length && i0 >= 80 - 1e-6 && i0 < 80 + sub + 1e-6, `${hz}Hz 让的无敌起点 ${r1(i0)}`)
      t.expect(on.length && i1 < 260 && i1 >= 260 - sub - 1e-6, `${hz}Hz 让的无敌终点 ${r1(i1)}`)
      // 走多远：不推方向是往后撤 3.2 米
      const dist = await ev(`cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.3)); const x0 = s.position.x, z0 = s.position.z; cb.press('drop'); cb.until((s) => s.action === null, 2); return [Math.hypot(s.position.x - x0, s.position.z - z0), s.position.z - z0]`)
      console.log(`   让：走了 ${dist[0].toFixed(2)} 米（往后 ${dist[1].toFixed(2)}）`)
      t.expect(Math.abs(dist[0] - feel.dodgeDist) < 0.05 && dist[1] > 3.1, `${hz}Hz 让应往后撤 3.2 米：${JSON.stringify(dist)}`)
      // 让空：前摇过后 50 毫秒里落下
      const e0 = await lastSeq(t)
      // 每次让之前都放回原地（往后撤 3.2 米，几次就撤出擂台了）
      const home = `cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.3))`
      const st0 = await ev(`cb.step(Math.ceil(cb.hz * 0.6)); ${home}; s.stamina = s.staminaMax; s.ink = 50; cb.step(); return [s.stamina, s.ink]`)
      const p = await ev(`cb.atT('dodge', 130, () => cb.hurt(null, 8)); cb.press('drop'); cb.until(() => cb.out !== undefined, 1); const o = cb.out; cb.until((s) => s.action === null, 2); return [o, s.stamina, s.ink]`)
      const pe = await events(t, { since: e0, names: ['combat:dodge'] })
      console.log(`   让空：${JSON.stringify(p[0])} 气 ${r1(st0[0])}→${r1(p[1])} 墨 ${r1(st0[1])}→${r1(p[2])} 事件 ${pe.map((e) => e.payload.perfect).join(',')}`)
      t.expect(p[0]?.r === 'immune', `${hz}Hz 让的无敌里挨打应 immune：${p[0]?.r}`)
      t.expect(near(p[1], st0[0], 1e-6), `${hz}Hz 让空不扣气：${r1(st0[0])} → ${r1(p[1])}`)
      t.expect(near(p[2], st0[1] + feel.inkPerfect, 1e-6), `${hz}Hz 让空 墨 +10：${r1(st0[1])} → ${r1(p[2])}`)
      t.expect(pe.length === 2 && pe[0].payload.perfect === false && pe[1].payload.perfect === true, `${hz}Hz combat:dodge 应先 false 再 true`)
      // 无敌后段落下：免伤但不算让空，扣 12 气
      const q = await ev(`cb.step(Math.ceil(cb.hz * 0.6)); ${home}; s.stamina = s.staminaMax; cb.step(); cb.atT('dodge', 220, () => cb.hurt(null, 8)); cb.press('drop'); cb.until(() => cb.out !== undefined, 1); const o = cb.out; return [o, s.stamina]`)
      t.expect(q[0]?.r === 'immune' && near(q[1], 100 - table.dodge.staminaCost, 1e-6), `${hz}Hz 让的后段：${JSON.stringify(q)}`)
      // 无敌之后挨打：打实
      const r = await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.6)); ${home}; cb.atT('dodge', 270, () => cb.hurt(null, 1)); cb.press('drop'); cb.until(() => cb.out !== undefined, 1); return cb.out`)
      t.expect(r?.r === 'hit', `${hz}Hz 让的无敌之后应打实：${JSON.stringify(r)}`)
      await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.8)); return true`)
    }

    // ───────────── 接 ─────────────
    if (want('parry')) {
      await toFar()
      await t.call('ai', false)
      await t.call('spawn', 'modi', FAR.x, FAR.z - 3)
      const mid = await ev(`return game.enemies.list()[0].combatant.id`)
      // 有招过来：每次按之前都起一道新的预警（旧的取消）
      await ev(`cb.tele = () => { for (const e of game.combat.telegraphs) e.cancel(); const b = lb.enemy('${mid}'); game.combat.telegraph({ owner: '${mid}', kind: 'line', ms: 2000, path: [b.combatant.pos.clone(), s.position.clone()] }) }; return true`)
      const one = async (at, gap = 0.8) => ev(`cb.step(Math.ceil(cb.hz * ${gap})); s.ink = 50; s.hp = 50; cb.tele(); cb.atT('parry', ${at}, () => cb.hurt('${mid}', 8)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); const o = cb.out; return [o, s.ink, s.hp]`)
      const a = await one(140)
      const b = await one(152)
      console.log(`   接 @140 ${JSON.stringify(a)}  @152 ${JSON.stringify(b)}`)
      t.expect(a[0]?.r === 'parried' && near(a[1], 50 + feel.inkParry, 1e-6) && near(a[2], 50 + feel.hpParry, 1e-6), `${hz}Hz 窗口里应接准（墨 +20 形 +3）：${JSON.stringify(a)}`)
      t.expect(b[0]?.r === 'guarded', `${hz}Hz 窗口外应是挡：${JSON.stringify(b)}`)
      // 连按：第一下后 400 内再按，窗口 60
      const c = await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.6)); cb.tele(); cb.press('guard'); cb.until((s) => s.action === 'parry' && s.actionT >= 270, 1); cb.atT('parry', 50, () => cb.hurt('${mid}', 8)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); return cb.out`)
      const d = await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.6)); cb.tele(); cb.press('guard'); cb.until((s) => s.action === 'parry' && s.actionT >= 270, 1); cb.atT('parry', 64, () => cb.hurt('${mid}', 8)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); return cb.out`)
      console.log(`   连按 @50 ${JSON.stringify(c)}  @64 ${JSON.stringify(d)}`)
      t.expect(c?.r === 'parried' && d?.r === 'guarded', `${hz}Hz 连按的窗口应缩到 60`)
      // 没接准还按着 → 挡（guarding）
      const g1 = await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.6)); cb.tele(); lb.hold('guard', true); cb.until((s) => s.action === 'guard', 1); const a = [s.action, s.guarding]; lb.hold('guard', false); cb.until((s) => s.action === null, 1); return a`)
      t.expect(g1[0] === 'guard' && g1[1] === true, `${hz}Hz 接没接到、还按着应举伞：${g1}`)
      // 背后来的、双钩：接不了
      const back = await ev(`cb.step(Math.ceil(cb.hz * 0.6)); cb.tele(); cb.atT('parry', 60, () => cb.hurt([s.position.x, s.position.z + 2], 4)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); return cb.out`)
      const heavy = await ev(`cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 1.2)); cb.tele(); cb.atT('parry', 60, () => cb.hurt('${mid}', 4, true)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); return cb.out`)
      t.expect(back?.r === 'hit' && heavy?.r === 'hit', `${hz}Hz 背后 / 重招不该接住：${JSON.stringify([back, heavy])}`)
      await ev(`cb.until((s) => s.action === null, 3); cb.step(Math.ceil(cb.hz * 1.2)); for (const e of game.combat.telegraphs) e.cancel(); return true`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 挡与伞被打翻 ─────────────
    if (want('guard')) {
      await toFar()
      const s0 = await ev(`return cb.seq()`)
      const e0 = await lastSeq(t)
      const g1 = await ev(`lb.hold('guard', true); cb.until((s) => s.action === 'guard' && s.guarding, 1); s.stamina = 30; cb.step(); const o1 = cb.hurt([s.position.x, s.position.z - 2], 10); const st1 = s.stamina; cb.step(Math.ceil(cb.hz * 0.3)); const st2 = s.stamina; s.stamina = 5; cb.step(); const o2 = cb.hurt([s.position.x, s.position.z - 2], 3); const a2 = s.action; lb.hold('guard', false); cb.until((s) => s.action === null, 3); return [o1, st1, st2, o2, a2]`)
      console.log(`   挡 ${JSON.stringify(g1)}`)
      t.expect(g1[0] === 'guarded' && near(g1[1], 30 - 12, 1e-6), `${hz}Hz 挡 10 应掉 12 气：${g1[1]}`)
      t.expect(near(g1[2], g1[1], 1e-6), `${hz}Hz 举着伞不回气：${g1[1]} → ${g1[2]}`)
      t.expect(g1[3] === 'guarded' && g1[4] === 'guard.break', `${hz}Hz 气不够应被打翻：${g1[3]} ${g1[4]}`)
      const log = await ev(`return cb.log(${s0})`)
      const br = log.find((e) => e.action === 'guard.break')
      t.expect(br && near(br.end - br.start, feel.guardBreakMs), `${hz}Hz 伞被打翻 ${br && r1(br.end - br.start)}，表 1200`)
      const ge = await events(t, { since: e0, names: ['combat:guard'] })
      t.expect(ge.length === 2 && ge[0].payload.broken === false && ge[1].payload.broken === true, `${hz}Hz combat:guard 应 false、true`)
    }

    // ───────────── 令牌 ─────────────
    if (want('tokens')) {
      const r = await ev(`const c = game.combat; for (const id of [...c.tokens]) c.releaseToken(id); s.hp = s.hpMax; const a = [c.requestToken('ta'), c.requestToken('tb'), c.requestToken('tc')]; c.releaseToken('ta'); c.releaseToken('tb'); s.hp = s.hpMax * 0.25; const b = [c.requestToken('ta'), c.requestToken('tb')]; c.releaseToken('ta'); c.releaseToken('tb'); s.hp = s.hpMax; return [a, b]`)
      t.expect(JSON.stringify(r) === '[[true,true,false],[true,false]]', `${hz}Hz 令牌 ${JSON.stringify(r)}`)
    }

    // ───────────── 疵出手后被打断：它那道挥就停 ─────────────
    if (want('interrupt')) {
      await despawnAll()
      await toFar()
      await t.call('ai', false)
      // 墨滴在正前方 2 米朝我甩（modi.fling：±20°，120 毫秒，弧扫到正前方要 20 多毫秒）；brk = 第一个子步扫完就把它打破
      const one = async (brk) => {
        const id = (await t.call('spawn', 'modi', FAR.x, FAR.z - 2)).id
        return ev(`
          lb.god(true); cb.place(${FAR.x}, ${FAR.z}, 0, -1)
          const b = lb.enemy('${id}'), c = b.combatant
          const n0 = lb.combatEvents(0).slice(-1)[0].seq
          let subs = 0
          cb.onSub = () => { if (++subs === 1 && ${brk}) c.onHit({ attacker: 'test', move: 'test.hit', amount: 999, pos: c.pos.clone(), dir: c.pos.clone().set(0, 0, -1), heavy: false, tucked: false }) }
          game.combat.strike(c, game.combat.moves['modi.fling'], Math.PI)
          cb.step(Math.ceil(cb.hz * 0.3)); cb.onSub = null
          const hits = lb.combatEvents(n0).filter((e) => e.name === 'combat:hit' && e.payload.attacker === '${id}' && e.payload.target === 'player').length
          const st = b.state
          lb.god(false); cb.until((s) => s.action === null, 2); lb.despawn('${id}'); cb.step()
          return [hits, st]`)
      }
      const a = await one(false)
      const b = await one(true)
      console.log(`   墨滴甩墨：不打断 ${JSON.stringify(a)}；扫了一个子步就打破 ${JSON.stringify(b)}`)
      t.expect(a[0] === 1, `${hz}Hz 不打断时这一甩应打中我一次：${JSON.stringify(a)}`)
      t.expect(b[0] === 0 && b[1] === 'broken', `${hz}Hz 甩到一半被打破，这一甩应作废：${JSON.stringify(b)}`)
      await t.call('ai', true)
    }

    // ───────────── 软吸附 ─────────────
    if (want('aim')) {
      await t.call('ai', false)
      const D = Math.PI / 180
      const tryAim = async (deg, dist) => {
        await despawnAll()
        await toFar()
        // 主角面朝 -z；方位角 deg（正 = 往左）
        const x = FAR.x - Math.sin(deg * D) * dist
        const z = FAR.z - Math.cos(deg * D) * dist
        await t.call('spawn', 'modi', x, z)
        return ev(`cb.step(); const y0 = s.yaw; cb.press('attack'); const aim = lb.action().aim; cb.until((s) => s.action === null, 2); return [aim, s.yaw - y0]`)
      }
      const a = await tryAim(45, 3)
      const b = await tryAim(70, 3)
      const c = await tryAim(0, 5)
      const d = await tryAim(-50, 4.2)
      console.log(`   45°/3m ${JSON.stringify(a)}  70°/3m ${JSON.stringify(b)}  0°/5m ${JSON.stringify(c)}  -50°/4.2m ${JSON.stringify(d)}`)
      t.expect(a[0] && Math.abs(a[1] - 45 * D) < 3 * D, `${hz}Hz 前方 45°、3 米应吸过去：${JSON.stringify(a)}`)
      t.expect(!b[0] && Math.abs(b[1]) < 1e-6, `${hz}Hz 70° 不吸：${JSON.stringify(b)}`)
      t.expect(!c[0] && Math.abs(c[1]) < 1e-6, `${hz}Hz 5 米（表面 4.65）不吸：${JSON.stringify(c)}`)
      t.expect(d[0] && d[1] < -40 * D, `${hz}Hz -50°、4.2 米（表面 3.85）应吸过去：${JSON.stringify(d)}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 坠 ─────────────
    if (want('plunge')) {
      const drop = async (h) => {
        await despawnAll()
        await post(0, -1)
        await ev(`cb.place(${FAR.x}, ${FAR.z} + 0.2, 0, -1, ${LAB.y} + ${h}); return true`)
        const e0 = await lastSeq(t)
        const s0 = await ev(`return cb.seq()`)
        await ev(`cb.press('attack'); cb.until((s) => s.action === null, 3); return true`)
        const pl = (await events(t, { since: e0, names: ['combat:plunge'] }))[0]
        const hit = (await events(t, { since: e0, names: ['combat:hit'], where: (e) => e.payload.attacker === 'player' }))[0]
        const lg = (await ev(`return cb.log(${s0})`)).find((e) => e.action === 'plunge')
        return { height: pl?.payload.height, amount: hit?.payload.amount, stop: lg?.hitstop, log: lg }
      }
      const lo = await drop(3)
      const hi = await drop(14)
      await despawnAll()
      await t.call('ai', true)
      console.log(`   坠 3 米 ${r1(lo.height)} 米 伤 ${r1(lo.amount)} 顿 ${r1(lo.stop)}；14 米 ${r1(hi.height)} 米 伤 ${r1(hi.amount)} 顿 ${r1(hi.stop)}`)
      const m = table.plunge
      const k = Math.min(1, (lo.height ?? 0) / feel.plungeMaxH)
      t.expect(lo.height > 2.5 && lo.height < 3.3, `${hz}Hz 3 米的坠量出 ${lo.height}`)
      t.expect(near(lo.amount, m.damage + (m.damageMax - m.damage) * k, 0.01) && near(lo.stop, m.hitstopMs + (m.hitstopMaxMs - m.hitstopMs) * k, 0.5), `${hz}Hz 坠 3 米的伤 / 顿`)
      t.expect(near(hi.height, feel.plungeMaxH, 1e-6) && near(hi.amount, m.damageMax, 1e-6) && near(hi.stop, m.hitstopMaxMs, 0.5), `${hz}Hz 坠 14 米应封顶在 8 米：${JSON.stringify([hi.height, hi.amount, hi.stop])}`)
      if (lo.log) t.expect(near(lo.log.recover - lo.log.active, m.activeMs) && near(lo.log.end - lo.log.recover, m.recoverMs), `${hz}Hz 坠的判定 / 收势 ${fmt(lo.log)}`)
    }

    // ───────────── 点化 ─────────────
    if (want('dianhua')) {
      await despawnAll()
      await t.call('ai', false)
      const breakOne = async () => {
        await despawnAll()
        const id = (await t.call('spawn', 'modi', FAR.x, FAR.z - 2)).id
        await ev(`cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.5)); return true`)
        const e0 = await lastSeq(t)
        await ev(`for (let i = 0; i < 4 && lb.enemy('${id}')?.state !== 'broken'; i++) { cb.press('attack'); cb.until((s) => s.action === null, 2) } return true`)
        return e0
      }
      // ① 打破后 2 秒点化
      let e0 = await breakOne()
      const st = await ev(`cb.step(Math.ceil(cb.hz * 0.6)); s.hp = 50; s.ink = 20; return game.enemies.list().find((b) => b.state !== 'resolved')?.state`)
      const brk = (await events(t, { since: e0, names: ['enemy:break'] }))[0]
      await ev(`const t0 = ${brk?.pacedNow ?? 0}; cb.until(() => game.pace.pacedNow - t0 >= 2000, 3); return true`)
      const s0 = await ev(`return cb.seq()`)
      const r = await ev(`cb.press('attack'); cb.until((s) => s.action === null, 2); return [s.hp, s.ink]`)
      const res = (await events(t, { since: e0, names: ['enemy:resolve'] }))[0]
      const dh = (await ev(`return cb.log(${s0})`)).find((e) => e.action === 'dianhua')
      console.log(`   打破后 2 秒：${st} → ${res?.payload.how}，形 50→${r1(r[0])} 墨 20→${r1(r[1])}，${dh && fmt(dh)}`)
      t.expect(res?.payload.how === 'dianhua', `${hz}Hz 2 秒时应能点化：${res?.payload.how}`)
      t.expect(near(r[0], 50 + feel.hpDianhua, 1e-6) && near(r[1], 20 + feel.inkDianhua, 1e-6), `${hz}Hz 点化 形 +15 墨 +30：${r}`)
      if (dh) {
        checkWin(dh, 'dianhua')
        t.expect(near(dh.hitstop, table.dianhua.hitstopMs, 0.5), `${hz}Hz 点化的顿 ${r1(dh.hitstop)}，表 200`)
      }
      await ev(`cb.step(Math.ceil(cb.hz * 0.5)); return true`)
      // ② 打破后 2.6 秒：已经淡去，左键是普通一笔
      e0 = await breakOne()
      const brk2 = (await events(t, { since: e0, names: ['enemy:break'] }))[0]
      await ev(`const t0 = ${brk2?.pacedNow ?? 0}; cb.until(() => game.pace.pacedNow - t0 >= 2600, 4); return true`)
      const fade = (await events(t, { since: e0, names: ['enemy:resolve'] }))[0]
      const s1 = await ev(`return cb.seq()`)
      await ev(`cb.press('attack'); cb.until((s) => s.action === null, 2); return true`)
      const after = (await ev(`return cb.log(${s1})`))[0]
      t.expect(fade?.payload.how === 'fade' && brk2 && near(fade.pacedNow - brk2.pacedNow, 2500, sub + 1e-3), `${hz}Hz 点化窗口 2.5 秒：${fade && r1(fade.pacedNow - (brk2?.pacedNow ?? 0))} ${fade?.payload.how}`)
      t.expect(after && after.action !== 'dianhua', `${hz}Hz 淡去后左键应是普通一笔：${after?.action}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 白描一瞬 ─────────────
    if (want('baimiao')) {
      await despawnAll()
      await t.call('ai', false)
      await toFar()
      await t.call('spawn', 'modi', FAR.x, FAR.z - 3)
      const mid = await ev(`return game.enemies.list()[0].combatant.id`)
      const parryOnce = () => ev(`{ const b = game.enemies.list()[0]; game.combat.telegraph({ owner: b.combatant.id, kind: 'line', ms: 3000, path: [b.combatant.pos.clone(), s.position.clone()] }) } cb.step(); cb.atT('parry', 40, () => cb.hurt('${mid}', 5)); cb.press('guard'); cb.until(() => cb.out !== undefined, 1); const o = cb.out; cb.until((s) => s.action === null, 2); cb.step(Math.ceil(cb.hz * 0.6)); for (const e of game.combat.telegraphs) e.cancel(); return o`)
      let e0 = await lastSeq(t)
      const n1 = await parryOnce()
      const bm1 = await events(t, { since: e0, names: ['pace:baimiao'] })
      await ev(`game.enemies.list()[0].combatant.elite = true; return true`)
      e0 = await lastSeq(t)
      const r0 = await ev(`return [game.pace.now, game.pace.pacedNow]`)
      const n2 = await parryOnce()
      const bm2 = await events(t, { since: e0, names: ['pace:baimiao'] })
      console.log(`   普通接准 ${n1?.r} 白描 ${bm1.length}；精英接准 ${n2?.r} 白描 ${bm2.map((e) => `${e.payload.on}@${r1(e.now - r0[0])}`).join(' ')}`)
      t.expect(n1?.r === 'parried' && bm1.length === 0, `${hz}Hz 普通接准不该有白描一瞬`)
      t.expect(n2?.r === 'parried' && bm2.length === 2 && bm2[0].payload.on && !bm2[1].payload.on, `${hz}Hz 精英接准应有白描一瞬（开、关）`)
      if (bm2.length === 2) t.expect(bm2[1].now - bm2[0].now <= 200 + sub, `${hz}Hz 白描一瞬 ${r1(bm2[1].now - bm2[0].now)} 毫秒（≤ 200）`)
      await despawnAll()
      // 一群两只：第一只点化不放慢，第二只（最后一只）放慢
      await t.call('spawn', 'modi', FAR.x - 0.8, FAR.z - 2)
      await t.call('spawn', 'modi', FAR.x + 0.8, FAR.z - 2)
      await ev(`cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.3)); for (const b of game.enemies.list()) b.combatant.ink = 0.5; return true`)
      // 两只都打破（一笔扫到两只也行），再一只一只点化
      e0 = await lastSeq(t)
      await ev(`const live = (b) => b.state !== 'broken' && b.state !== 'resolved'; for (let i = 0; i < 6 && game.enemies.list().some(live); i++) { const b = game.enemies.list().find(live); cb.face(b.combatant.pos.x, b.combatant.pos.z); cb.press('attack'); cb.until((s) => s.action === null, 2) } return true`)
      const faceBroken = `{ const b = game.enemies.list().find((b) => b.state === 'broken'); if (b) cb.face(b.combatant.pos.x, b.combatant.pos.z) }`
      // 剩下打破了的，一只一只点化（打破时可能已经顺手点化了一只）
      await ev(`for (let i = 0; i < 2 && game.enemies.list().some((b) => b.state === 'broken'); i++) { ${faceBroken}; cb.press('attack'); cb.until((s) => s.action === null, 2) } return true`)
      const evs = await events(t, { since: e0, names: ['enemy:resolve', 'pace:baimiao'] })
      const res = evs.filter((e) => e.name === 'enemy:resolve')
      // 每一次点化，同一刻有没有白描一瞬
      const slow = res.map((r) => evs.some((e) => e.name === 'pace:baimiao' && e.payload.on && Math.abs(e.pacedNow - r.pacedNow) < 1e-3))
      console.log(`   一群两只：${res.map((e) => e.payload.how).join(',')}；各自有没有白描 ${slow.join(',')}`)
      t.expect(res.length === 2 && res.every((e) => e.payload.how === 'dianhua'), `${hz}Hz 两只都应点化：${res.map((e) => e.payload.how)}`)
      t.expect(JSON.stringify(slow) === '[false,true]', `${hz}Hz 白描一瞬只给最后一只：${slow}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 啄（攀在擂台北边的墙上） ─────────────
    if (want('peck')) {
      const W = LAB.wall
      const climb = await ev(`cb.place(${W.x}, ${W.z} + ${W.t / 2} + 0.6); lb.move(0, 1); const n = cb.until((s) => s.move === 'climb', 4); lb.move(0, 0); cb.step(Math.ceil(cb.hz * 0.2)); return [n, s.move]`)
      t.expect(climb[1] === 'climb', `${hz}Hz 没攀上墙：${JSON.stringify(climb)}`)
      if (climb[1] === 'climb') {
        const s0 = await ev(`return cb.seq()`)
        const r = await ev(`cb.press('attack'); const a = s.action; cb.until((s) => s.action === null, 2); cb.press('guard'); const b = s.action; cb.step(Math.ceil(cb.hz * 0.2)); cb.press('drop'); const c = s.action; return [a, b, c, s.move]`)
        const pk = (await ev(`return cb.log(${s0})`)).find((e) => e.action === 'peck')
        console.log(`   攀着：左键 ${r[0]}，撑 ${r[1]}，C ${r[2]}；${pk && fmt(pk)}`)
        t.expect(r[0] === 'peck' && r[1] === null, `${hz}Hz 攀着左键应是啄、撑不出：${JSON.stringify(r)}`)
        if (pk) checkWin(pk, 'peck')
      }
      await ev(`lb.move(0, 0); cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.5)); return true`)
    }

    // ───────────── 弧的头尾：笔锋扫到弧尾那一段也要打得着，三个帧率一样 ─────────────
    if (want('arc')) {
      await despawnAll()
      await t.call('ai', false)
      // 关掉前冲和软吸附：人不动、不转，靶子的方位就是相对出招朝向的方位
      await ev(`cb.__feel = lb.feel(); lb.feel({ softAimDist: 0, lunge: {} }); return true`)
      const D = Math.PI / 180
      const DIST = 2.1
      const slack = Math.asin((0.35 + 0.12) / DIST) / D // 墨滴半径 + 笔锋粗，占的角度
      // 这一段量的是“方位上弧头、弧尾扫不扫得到”，写的时候靶子还是空壳的墨滴（高 0.9 米）。
      // 真墨滴只有 0.62 米高，点 / 撇 / 捺的笔锋起手在 1.2–1.4 米（扇收在 1.4 米），加上 Y_SLACK 0.45 也够不着：
      // 弧头（扇是弧尾）那一段从它头顶上过去——这是高低的事，不是方位的事。所以靶子的身高按空壳的 0.9 米给（H），
      // 量方位；真身高另外量（见下）
      const H = 0.9
      const strike = async (move, deg, height = H) => {
        await despawnAll()
        const x = FAR.x - Math.sin(deg * D) * DIST
        const z = FAR.z - Math.cos(deg * D) * DIST
        const id = (await t.call('spawn', 'modi', x, z)).id
        const e0 = await lastSeq(t)
        // 点 / 撇 / 捺：按 1 / 2 / 3 下（每一笔收完再按，接得上连段）；扇：没有招过来时点撑
        await ev(`const c = lb.enemy('${id}').combatant; c.ink = c.inkMax = 1000; ${height ? `c.height = ${height};` : ''} cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.6))
          const n = { dian: 1, pie: 2, na: 3 }['${move}']
          if (n) for (let i = 0; i < n; i++) { cb.press('attack'); cb.until((s) => s.action === null, 3) }
          else { cb.press('guard'); cb.until((s) => s.action === null, 3) }
          return true`)
        const hits = await events(t, { since: e0, names: ['combat:hit'], where: (e) => e.payload.attacker === 'player' && e.payload.move === move })
        return hits.length
      }
      const rows = []
      for (const move of ['dian', 'pie', 'na', 'fan']) {
        const arc = table[move].arc
        const a0 = arc.from / D
        const a1 = arc.to / D
        const out = Math.sign(a1 - a0)
        // 弧头、弧尾里面一点（应中）；弧尾外面一点（应空）
        const cases = [
          [a0 - out * (slack - 3), 1],
          [a1 + out * (slack - 3), 1],
          [a1 + out * (slack + 4), 0],
        ]
        for (const [deg, want1] of cases) {
          const n = await strike(move, deg)
          rows.push(`${move}@${r1(deg)}°=${n}`)
          t.expect(n === want1, `${hz}Hz ${move} 弧 ${r1(a0)}°→${r1(a1)}°，靶子在 ${r1(deg)}°：应${want1 ? '中' : '空'}，实为 ${n} 次`)
        }
      }
      console.log(`   ${rows.join('  ')}`)
      // 真身高（不改 c.height）：弧头里面一点（扇：弧尾里面一点）也要打得着（轻笔起手、扇收尾的高度压到 1.0 米以后）
      const real = []
      for (const move of ['dian', 'pie', 'na', 'fan']) {
        const arc = table[move].arc
        const a0 = arc.from / D
        const a1 = arc.to / D
        const out = Math.sign(a1 - a0)
        const deg = move === 'fan' ? a1 + out * (slack - 3) : a0 - out * (slack - 3)
        const n = await strike(move, deg, 0)
        real.push(`${move}@${r1(deg)}°=${n}`)
        t.expect(n === 1, `${hz}Hz ${move} 弧头尾够得着 0.62 米高的真墨滴（${r1(deg)}°：${n} 次）`)
      }
      console.log(`   真墨滴（高 0.62 米）：${real.join('  ')}`)
      await ev(`lb.feel(cb.__feel); return true`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 取消进让、撑：打中判定一完就行，挥空多等 120 ─────────────
    if (want('cancel')) {
      await despawnAll()
      await post()
      await toFar()
      const s0 = await ev(`return cb.seq()`)
      // 打中：点的判定里按 C（缓冲住）→ W+A 出让；再打中一次，判定里按撑 → W+A 出撑（这里没有招过来：扇）
      await ev(`cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT > 100, 1); cb.press('drop'); cb.until((s) => s.action === null, 3)
        cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.6)); cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT > 100, 1); cb.press('guard'); cb.until((s) => s.action === null, 3); return true`)
      await despawnAll()
      // 挥空：一样按，等到 W+A+120 才出
      await ev(`cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.6)); cb.press('attack'); cb.until((s) => s.action === 'dian' && s.actionT > 150, 1); cb.press('drop'); cb.until((s) => s.action === null, 3); return true`)
      const log = await ev(`return cb.log(${s0})`)
      for (const e of log) console.log('  ', fmt(e))
      const ids = log.map((e) => e.action).join(',')
      t.expect(ids === 'dian,dodge,dian,fan,dian,dodge', `${hz}Hz 取消的顺序 ${ids}`)
      if (ids === 'dian,dodge,dian,fan,dian,dodge') {
        const W = table.dian.windupMs + table.dian.activeMs
        t.expect(log[0].hit && near(log[1].start - log[0].start, W), `${hz}Hz 打中后取消进让 ${r1(log[1].start - log[0].start)}，表 ${W}`)
        t.expect(log[2].hit && near(log[3].start - log[2].start, W), `${hz}Hz 打中后取消进撑 ${r1(log[3].start - log[2].start)}，表 ${W}`)
        t.expect(!log[4].hit && near(log[5].start - log[4].start, W + table.dian.whiffExtraMs), `${hz}Hz 挥空取消进让 ${r1(log[5].start - log[4].start)}，表 ${W + table.dian.whiffExtraMs}`)
      }
      await ev(`cb.step(Math.ceil(cb.hz * 0.6)); return true`)
      await t.call('ai', true)
    }

    // ───────────── 藏锋的“停 0.35 秒”：停 300 不是藏锋，停 370 是 ─────────────
    if (want('tuck')) {
      await despawnAll()
      await post()
      await toFar()
      const s0 = await ev(`return cb.seq()`)
      // 每一笔都打中（顿不算在停里：停按 paced 毫秒）。停多久从上一笔收完算起
      const gaps = [370, 300, 200, 420]
      await ev(`cb.press('attack'); cb.until((s) => s.action === null, 3)
        for (const gap of ${JSON.stringify(gaps)}) {
          const t0 = game.pace.pacedNow
          cb.until(() => game.pace.pacedNow - t0 >= gap - 1000 / cb.hz + 1e-6, 2)
          cb.press('attack'); cb.until((s) => s.action === null, 3)
        }
        return true`)
      const log = (await ev(`return cb.log(${s0})`)).filter((e) => ['dian', 'pie', 'na'].includes(e.action))
      const hits = await events(t, { since: 0, names: ['combat:hit'], where: (e) => e.payload.attacker === 'player' })
      const rows = []
      for (let i = 1; i < log.length; i++) {
        const gap = log[i].start - log[i - 1].end
        const want1 = gap >= feel.tuckPauseMs - 1e-6
        const amount = log[i].amount
        rows.push(`停 ${r1(gap)} → ${log[i].action}${log[i].tucked ? ' 藏' : ''} 伤 ${r1(amount)}`)
        t.expect(log[i].tucked === want1 && near(amount, table[log[i].action].damage * (want1 ? feel.tuckDamage : 1), 1e-6), `${hz}Hz 停 ${r1(gap)} 毫秒：${want1 ? '应' : '不应'}是藏锋（伤 ${r1(amount)}）`)
      }
      console.log(`   ${rows.join('；')}`)
      t.expect(log.length === gaps.length + 1 && hits.length > 0, `${hz}Hz 藏锋段应出 ${gaps.length + 1} 笔：${log.length}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 疵真打过来：走 combat 的判定，接准顿 140；双钩接不住、挡不住；背后来的接不住 ─────────────
    if (want('real')) {
      await despawnAll()
      await toFar()
      await t.call('ai', false)
      const id = (await t.call('spawn', 'modi', FAR.x, FAR.z - 2)).id
      // 先起一道预警（有招过来 → 点撑是接），按撑，再 strike：单线 modi.fling（±20°、2.5 米、120 毫秒）、双钩 dummy.charge。
      // 笔锋扫到正前方要二十来毫秒，落在接的窗口（150）里
      const one = (move, behind = false) => ev(`
        lb.god(false); s.hp = 100; s.ink = 50
        const c = lb.enemy('${id}').combatant
        cb.place(${FAR.x}, ${FAR.z}, 0, ${behind ? 1 : -1}); cb.step(Math.ceil(cb.hz * 0.6)); s.stamina = s.staminaMax
        const yaw = Math.atan2(-(s.position.x - c.pos.x), -(s.position.z - c.pos.z))
        const n0 = cb.seq(), e0 = lb.combatEvents(0).slice(-1)[0].seq
        game.combat.telegraph({ owner: c.id, kind: 'line', ms: 3000, path: [c.pos.clone(), s.position.clone()] })
        cb.press('guard')
        const act = s.action
        game.combat.strike(c, game.combat.moves['${move}'], yaw)
        cb.step(Math.ceil(cb.hz * 0.3))
        const hit = lb.combatEvents(e0).filter((e) => e.name === 'combat:hit' && e.payload.attacker === c.id)
        const hp = s.hp, ink = s.ink
        cb.until((s) => s.action === null, 3)
        for (const e of game.combat.telegraphs) e.cancel()
        const lg = cb.log(n0).find((e) => e.action === 'parry')
        return [act, hit.map((e) => e.payload.outcome).join(','), lg ? Math.round(lg.hitstop * 10) / 10 : -1, hp, ink]`)
      const p = await one('modi.fling')
      const d = await one('dummy.charge')
      const bk = await one('modi.fling', true)
      console.log(`   单线 ${JSON.stringify(p)}  双钩 ${JSON.stringify(d)}  背后 ${JSON.stringify(bk)}`)
      t.expect(p[0] === 'parry' && p[1] === 'parried' && near(p[2], table.parry.hitstopMs, 0.5) && near(p[4], 50 + feel.inkParry, 1e-6), `${hz}Hz 真打过来的单线应接准、顿 140、墨 +20：${JSON.stringify(p)}`)
      t.expect(d[0] === 'parry' && d[1] === 'hit' && d[3] < 100, `${hz}Hz 双钩接不住、挡不住：${JSON.stringify(d)}`)
      t.expect(bk[0] === 'parry' && bk[1] === 'hit' && bk[3] < 100, `${hz}Hz 背后来的接不住：${JSON.stringify(bk)}`)
      // “有招过来”：出手的在 12 米外，我站在它预警的线上 → 点撑是接；不在线上 → 扇
      await despawnAll()
      const fid = (await t.call('spawn', 'modi', FAR.x, FAR.z - 12)).id
      const far = await ev(`
        const c = lb.enemy('${fid}').combatant
        cb.place(${FAR.x}, ${FAR.z}); cb.step(Math.ceil(cb.hz * 0.6))
        const tel = (to) => { for (const e of game.combat.telegraphs) e.cancel(); game.combat.telegraph({ owner: c.id, kind: 'line', ms: 3000, path: [c.pos.clone(), to] }) }
        tel(s.position.clone()); cb.press('guard'); const a = s.action; cb.until((s) => s.action === null, 3); cb.step(Math.ceil(cb.hz * 0.6))
        tel(s.position.clone().set(s.position.x + 6, s.position.y, s.position.z)); cb.press('guard'); const b2 = s.action; cb.until((s) => s.action === null, 3)
        for (const e of game.combat.telegraphs) e.cancel()
        return [a, b2]`)
      console.log(`   12 米外的预警：线上 ${far[0]}，线外 ${far[1]}`)
      t.expect(far[0] === 'parry' && far[1] === 'fan', `${hz}Hz 站在远处疵的预警线上点撑应是接，线外是扇：${JSON.stringify(far)}`)
      // 了结（淡去）了的疵不推人；没了结的推
      const push = await ev(`
        const c = lb.enemy('${fid}').combatant
        cb.place(c.pos.x + 0.1, c.pos.z); cb.step(2); const live = Math.hypot(s.position.x - c.pos.x, s.position.z - c.pos.z)
        lb.enemy('${fid}').resolve('fade'); cb.step(2)
        cb.place(c.pos.x + 0.1, c.pos.z); cb.step(2); const dead = Math.hypot(s.position.x - c.pos.x, s.position.z - c.pos.z)
        return [live, dead]`)
      console.log(`   推开：没了结 ${push[0].toFixed(2)} 米，了结后 ${push[1].toFixed(2)} 米`)
      t.expect(push[0] >= 0.35 + 0.32 - 0.01 && push[1] < 0.2, `${hz}Hz 推开只推没了结的疵：${JSON.stringify(push)}`)
      await despawnAll()
      await t.call('ai', true)
    }

    // ───────────── 倒下（擂台） ─────────────
    if (want('fall')) {
      await toFar()
      const e0 = await lastSeq(t)
      const r = await ev(`s.hp = 5; cb.step(); const a = cb.hurt(null, 10); const b = cb.hurt(null, 10); cb.step(); return [a, b, s.hp, s.action]`)
      const falls = await events(t, { since: e0, names: ['player:fall'] })
      console.log(`   擂台：${JSON.stringify(r)} player:fall ×${falls.length}`)
      t.expect(falls.length === 1, `${hz}Hz player:fall 应只发一次：${falls.length}`)
      t.expect(r[2] > 0 && r[3] !== 'fall', `${hz}Hz 擂台当场补满，不该倒：${JSON.stringify(r)}`)
      await ev(`cb.until((s) => s.action === null, 3); cb.step(Math.ceil(cb.hz * 1)); return true`)
    }
  }

  // ───────────── 倒下（野外：没人点出时） ─────────────
  if (want('fall')) {
    await t.open('')
    await install(t)
    await t.eval(PAGE)
    const ev = (fn) => t.eval(`const cb = window.__cb, s = game.player.state; ${fn}`)
    const e0 = await lastSeq(t)
    const r = await ev(`cb.step(); s.hp = 5; const a = cb.hurt(null, 10); cb.step(); const b = cb.hurt(null, 10); const act = s.action; cb.step(30); const act2 = s.action; game.events.emit('player:revive', { pos: s.position.clone(), rest: 'test' }); cb.step(); return [a, b, act, act2, s.action, s.hp, s.hpMax]`)
    const falls = await events(t, { since: e0, names: ['player:fall'] })
    console.log(`   野外：${JSON.stringify(r)} player:fall ×${falls.length}`)
    t.expect(r[0] === 'hit' && r[1] === 'immune' && r[2] === 'fall' && r[3] === 'fall', `野外倒下：${JSON.stringify(r)}`)
    t.expect(r[4] === null && r[5] === r[6], `player:revive 应站起、形回满：${JSON.stringify(r)}`)
    t.expect(falls.length === 1, `野外 player:fall 应只发一次：${falls.length}`)
  }

  // ───────────── 形气墨（野外） ─────────────
  if (want('res')) {
    if (!want('fall')) {
      await t.open('')
      await install(t)
      await t.eval(PAGE)
    }
    const ev = (fn) => t.eval(`const cb = window.__cb, s = game.player.state; ${fn}`)
    const wet = await ev(`s.inkUnlocked = false; s.ink = 0; game.save.data.combat.inkUnlocked = false; game.events.emit('brush:wet', {}); return [s.inkUnlocked, s.ink, s.inkMax, game.save.data.combat.inkUnlocked]`)
    t.expect(wet[0] === true && wet[1] === wet[2] && wet[3] === true, `brush:wet 应解锁墨、回满、记进存档：${JSON.stringify(wet)}`)
    const boss = await ev(`const m = s.hpMax; game.events.emit('boss:start', { id: 'test-boss' }); game.events.emit('boss:end', { id: 'test-boss', how: 'win' }); const r = [m, s.hpMax, s.hp, game.save.data.combat.hpMax]; game.events.emit('boss:end', { id: 'x', how: 'fall' }); r.push(s.hpMax); s.hpMax = m; s.hp = m; game.save.data.combat.hpMax = m; return r`)
    t.expect(boss[1] === boss[0] + 10 && boss[2] === boss[1] && boss[3] === boss[1] && boss[4] === boss[1], `打赢 Boss 形的上限 +10（输了不加）：${JSON.stringify(boss)}`)
    // 脱战：墨 10 秒后才回，20/秒
    const ink = await ev(`game.combat.setEngaged('test'); cb.step(); game.combat.setEngaged(null); s.ink = 10; cb.run(9.5, 60); const a = s.ink; cb.run(1.5, 60); return [a, s.ink, game.combat.engaged]`)
    console.log(`   墨：脱战 9.5 秒 ${r1(ink[0])}，11 秒 ${r1(ink[1])}`)
    t.expect(near0(ink[0], 10) && Math.abs(ink[1] - 30) < 1, `墨应脱战 10 秒后按 20/秒回：${JSON.stringify(ink)}`)
    // 形：站在上过色的地方（脚下五色有一种盖过一半）才回，2/秒
    const hp = await ev(`s.hp = 50; const pg = game.pigments; const ok = ['green', 'ochre', 'blue', 'red', 'gold'].some((id) => pg.has(id) && pg.coverageAt(id, s.position.x, s.position.z) > 0.5); cb.run(2, 60); return [ok, s.hp]`)
    console.log(`   形：脚下上过色 ${hp[0]}，2 秒 50 → ${r1(hp[1])}`)
    t.expect(hp[0] ? Math.abs(hp[1] - 54) < 0.2 : near0(hp[1], 50), `形回：${JSON.stringify(hp)}`)
    // 五色都有的世界：开场那块地上过色，形该回
    await t.open('pig=all')
    await install(t)
    await t.eval(PAGE)
    const hp2 = await ev(`cb.step(); s.hp = 50; const pg = game.pigments; const ok = ['green', 'ochre', 'blue', 'red', 'gold'].some((id) => pg.has(id) && pg.coverageAt(id, s.position.x, s.position.z) > 0.5); cb.run(2, 60); const a = s.hp; game.combat.setEngaged('test'); cb.step(); s.hp = 50; cb.run(2, 60); const b = s.hp; game.combat.setEngaged(null); return [ok, a, b]`)
    console.log(`   形（五色都有）：脚下上过色 ${hp2[0]}，2 秒 50 → ${r1(hp2[1])}；交战中 50 → ${r1(hp2[2])}`)
    t.expect(hp2[0] && Math.abs(hp2[1] - 54) < 0.2 && near0(hp2[2], 50), `上过色的地方形回 2/秒，交战中不回：${JSON.stringify(hp2)}`)
  }
}
