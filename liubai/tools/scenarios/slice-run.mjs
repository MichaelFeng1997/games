// 切片从头走到尾：新开一局，不传送，一路走到墨猪石。
//   node tools/play.mjs tools/scenarios/slice-run.mjs [--hz 60] [--god 1]
//
// 标题 → 按键 → 开场 → 提笔（墨滴往南逃）→ 追到回望坡北脚、打第一滴墨、点化 → 走到回望坡、坐下（歇处①）→ 院门：爬牌坊（落成）→ 从牌坊顶撑伞飞过爬山廊（落成）
// → 滑进前院、落地 → 出月洞门 → 画室、坐下（歇处②）→ 晒画场 → 墙头（爬，落成）→ 砚堂屋面 → 砚堂、坐下（歇处③）→ 砚池：墨猪 → 墨猪石，坐下看见野渡的淡影。
//
// 只用输入（摇杆、跳、交互键）；赶路不靠出招（重笔、坠击）：路线挑的是爬和飞两种走法。
// 疵会追、会打：路过时不停（收稿靠走出入画半径：40 米，晒画场 19 米），--god 1 时形不掉。哪一段走不下去，就在那里停，报原因。
import { BOT, open, r2 } from './move-lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'
import { GLIDE_OFF } from './dungeon-gaoyuan.mjs'

// 打一场小遭遇的机器人（页面里跑；只用输入：摇杆按镜头换算、锁定键、轻笔、重笔、让）。
// 打法和下面打墨猪的一样：离它 1.6 米内“重笔 + 三下轻笔”，看见对着这一场、进度过半的预警就往侧面让；
// 有褪成炭稿的就先过去点化（对着它按轻笔）。没锁着、10 米内有疵时按一下锁定。
//   window.__fight({ hz, maxSec, enc, dianhua, done }) → { done, T, hp, hurt, dodges, dianhua, falls }
const FIGHTER = `
window.__fight = (o) => {
  const S = game.player.state, mv = window.__mv, step = 1 / o.hz, t0 = game.time
  let seq0 = lb.combatEvents().at(-1)?.seq ?? 0
  const r = { done: false, T: 0, hp: 0, hurt: 0, dodges: 0, dianhua: 0, falls: 0 }
  let lastHeavy = -9, lightN = 0, nextLight = 0, dodgeUntil = -1, dodgeDir = [0, 0], lockTry = -9
  const tap = (b) => { lb.hold(b, true); game.step(step); lb.hold(b, false) }
  const mine = (e) => String(e.id).startsWith('nanlu:' + o.enc + ':')
  for (let i = 0; i < o.hz * o.maxSec; i++) {
    const now = game.time - t0
    for (const e of lb.combatEvents(seq0)) {
      seq0 = e.seq
      if (e.name === 'player:fall') r.falls++
      if (e.name === 'player:hurt') r.hurt++
      if (e.name === 'combat:dodge') r.dodges++
      if (e.name === 'enemy:resolve' && e.payload.how === 'dianhua' && mine(e.payload)) r.dianhua++
    }
    if (o.done()) { r.done = true; break }
    if (lb.interact().busy) { lb.move(0, 0); game.step(step); continue }
    const P = S.position
    const all = lb.enemies().filter((e) => e.state !== 'resolved' && mine(e))
    const broken = o.dianhua ? all.filter((e) => e.state === 'broken') : []
    const pool = broken.length ? broken : all.filter((e) => e.state !== 'broken')
    if (!pool.length) { lb.move(0, 0); game.step(step); continue }
    const dist = (e) => Math.hypot(e.pos[0] - P.x, e.pos[2] - P.z)
    pool.sort((a, b) => dist(a) - dist(b))
    const f = pool[0], dx = f.pos[0] - P.x, dz = f.pos[2] - P.z, d = dist(f)
    if (!game.combat.lock && d < 10 && now - lockTry > 1) { lockTry = now; tap('recenter'); continue }
    if (now < dodgeUntil) { mv.toInput(dodgeDir[0], dodgeDir[1], 1); game.step(step); continue }
    if (broken.length) {
      if (d > f.radius + 1.2) { mv.toInput(dx, dz, 1); game.step(step); continue }
      lb.move(0, 0); tap('attack'); continue
    }
    const danger = lb.combat().telegraphs.find((tg) => !tg.cancelled && tg.progress > 0.5 && tg.progress < 1 && all.some((x) => x.id === tg.owner))
    if (danger && d < 10) {
      dodgeDir = (i >> 6) & 1 ? [dz, -dx] : [-dz, dx]
      dodgeUntil = now + 0.45
      tap('drop')
      continue
    }
    if (d > f.radius + 1.6) { mv.toInput(dx, dz, 1); game.step(step); continue }
    lb.move(0, 0)
    if (now - lastHeavy > 2.2) { lb.hold('heavy', true); for (let k = 0; k < Math.round(o.hz * 0.12); k++) game.step(step); lb.hold('heavy', false); lastHeavy = now; lightN = 0; nextLight = now + 0.7; continue }
    if (lightN < 3 && now > nextLight) { tap('attack'); lightN++; nextLight = now + 0.38; continue }
    game.step(step)
  }
  lb.move(0, 0)
  r.T = +(game.time - t0).toFixed(1)
  r.hp = S.hp
  return r
}`

export default async function (t, args = {}) {
  const hz = Number(args.hz || 60)
  const step = 1 / hz
  await open(t, 't=0.36&pig=all&flow=title')
  await t.eval(ANALYSE_JS + '; return true')
  await t.eval(BOT)
  if (args.god) await t.call('god', true)
  const log = []
  // 走不下去算没过
  const stop = (why) => {
    t.expect(false, `一路走到墨猪石（停在：${why}）`)
    return { stoppedAt: why, log }
  }
  /** 推进，直到 cond() 为真（页面里的表达式），最多 sec 秒 */
  const until = (cond, sec) =>
    t.eval(`
      for (let i = 0; i < ${Math.round(sec * hz)}; i++) { if (${cond}) return true; game.step(${step}) }
      return !!(${cond})`)
  const press = async (b, sec = 0.05) => {
    await t.call('hold', b, true)
    await t.eval(`for (let i = 0; i < ${Math.max(1, Math.round(sec * hz))}; i++) game.step(${step}); return true`)
    await t.call('hold', b, false)
  }
  /** 沿格网的路走到 (x, z)；opts 原样给 mv.drive 的每一段 */
  const walk = async (name, x, z, opts = {}) => {
    const r = await t.eval(`
      const mv = window.__mv, S = game.player.state
      const path = mv.path(S.position.x, S.position.z, ${x}, ${z})
      if (!path) return { ok: false, why: 'no path' }
      const o = ${JSON.stringify(opts)}
      const r = mv.drive(path.map((p, i) => ({ ...o, to: p, tol: i === path.length - 1 ? (o.tol ?? 1.5) : 2.5, maxT: 60 })), { hz: ${hz} })
      return { ok: !r.stuck, why: r.stuck?.why, end: r.legs.at(-1)?.end, T: r.T, hp: S.hp, enc: game.combat.encounter }`)
    log.push([name, r])
    t.expect(r.ok, `${name}${r.ok ? `（${r.T} 秒，形 ${Math.round(r.hp)}）` : `：${r.why} ${JSON.stringify(r.end)}`}`)
    return r.ok
  }
  /** 等一场仗自己收稿（走开以后） */
  const sitAt = async (seat) => {
    const near = await t.eval(`
      const it = lb.interact().items.find((i) => i.id === 'seat:${seat}')
      return it ? { pos: it.pos, when: it.when } : null`)
    if (!near) return false
    await walk(`走到坐处 ${seat}`, near.pos[0], near.pos[2] + 0.2, { tol: 1.0 })
    await until(`!game.combat.engaged`, 20)
    await press('interact')
    const ok = await until(`lb.seats.seated === '${seat}'`, 3)
    await t.eval(`for (let i = 0; i < ${hz * 3}; i++) game.step(${step}); return true`)
    await press('interact')
    await until(`!lb.interact().busy`, 6)
    const rest = await t.eval(`return lb.encounters().lastRest`)
    t.expect(ok && rest === seat, `坐 ${seat}：歇了（最后一处歇：${rest}）`)
    return ok
  }

  console.log('— 标题、开场 —')
  await t.eval(`for (let i = 0; i < ${hz * 5.5}; i++) game.step(${step}); return true`)
  await press('jump')
  const started = await until(`lb.flow.phase === 'play' && game.player.state.control`, 50)
  t.expect(started, '开场演完，交还操作')
  if (!started) return stop('开场没演完')

  console.log('— 提笔 —')
  const brush = await t.eval(`const it = lb.interact().items.find((i) => i.id === 'brush'); return it ? it.pos : null`)
  if (!brush) return stop('找不到笔')
  await walk('走到笔跟前', brush[0] + 0.6, brush[2] + 0.6, { tol: 0.9 })
  await press('interact')
  const took = await until(`game.save.data.brush === true || lb.strokes?.brush?.()`, 30)
  await until(`!lb.interact().busy`, 30)
  const flee = await t.eval(`return lb.encounters().flee.state`)
  t.expect(took, `提了笔`)
  t.expect(flee === 'run' || flee === 'done' || flee === 'armed', `墨滴开始逃（${flee}）`)

  // 第一滴墨真打一场。跟着它逃的方向走到回望坡北脚，锁上、打到它褪成炭稿、一笔点化
  // （原来这一段只看它开始逃，人从旁边走过去）
  console.log('— 第一滴墨 —')
  await t.eval(FIGHTER + '; return true')
  const fleeAt = await t.eval(`return lb.encounters().encounters.find((e) => e.id === 'diyidi').slots[0].home`)
  if (!(await walk('卷首 → 第一滴墨', fleeAt[0] + 4, fleeAt[2] - 9, { tol: 1.5 }))) return stop('去追第一滴墨的路上')
  const arrived = await until(`lb.encounters().flee.state === 'done'`, 20)
  t.expect(arrived, `墨滴逃到了回望坡北脚（${await t.eval(`return lb.encounters().flee.state`)}）`)
  const d1 = await t.eval(`return window.__fight({ hz: ${hz}, maxSec: 90, enc: 'diyidi', dianhua: true,
    done: () => lb.encounters().encounters.find((e) => e.id === 'diyidi').cleared })`)
  const diyidi = await t.eval(`
    const e = lb.encounters().encounters.find((x) => x.id === 'diyidi')
    return { cleared: e.cleared, slot: e.slots[0].status, blight: !!game.save.data.blight?.['nanlu:diyidi:0'], engaged: game.combat.engaged, scenery: lb.sceneryList().filter((s) => s.id === 'nanlu:diyidi:0').map((s) => s.kind) }`)
  log.push(['第一滴墨', d1, diyidi])
  t.expect(d1.done && diyidi.slot === 'blight' && diyidi.blight && !diyidi.engaged,
    `第一滴墨：打褪、点化（${d1.T} 秒，形 ${Math.round(d1.hp)}，挨打 ${d1.hurt} 下，点化 ${d1.dianhua}，让 ${d1.dodges}，倒下 ${d1.falls}；` +
    `记进 blight ${diyidi.blight}，成景 ${JSON.stringify(diyidi.scenery)}）`)
  if (!d1.done) return stop('第一滴墨没打下来')

  console.log('— 回望坡 —')
  if (!(await walk('第一滴墨 → 回望坡', -50, 322, { sprint: true }))) return stop('去回望坡的路上')
  await sitAt('huiwang')

  console.log('— 院门：爬牌坊，飞过爬山廊 —')
  const h = await t.eval(`return lb.drafts().hint('paifang', 1)`)
  if (!(await walk('回望坡 → 院门', h.pos[0], h.pos[2], { tol: 0.6 }))) return stop('去院门的路上')
  const climb = await t.eval(`
    const S = game.player.state, d = lb.drafts()
    const h = d.hint('paifang', 1)
    lb.setCam(h.yaw)
    // 朝那一面的正中推（走到跟前时差个半米，顺着法线推会擦着柱子边滑过去）
    const c = [h.pos[0] - h.face[0] * 1.3, h.pos[2] - h.face[2] * 1.3]
    let up = false
    for (let i = 0; i < ${hz * 10}; i++) {
      const P = S.position, far = Math.hypot(c[0] - P.x, c[1] - P.z) > 0.7
      window.__mv.toInput(far ? c[0] - P.x : -h.face[0], far ? c[1] - P.z : -h.face[2], 1); game.step(${step})
      if (S.move === 'climb') up = true
      if (up && S.move === 'ground' && S.position.y > d.spots.gateTop[1] + 4) break
    }
    lb.move(0, 0)
    return { state: d.pieces().find((p) => p.id === 'paifang').state, y: S.position.y - d.spots.gateTop[1], move: S.move }`)
  t.expect(climb.state === 'inked' && climb.y > 4, `爬上牌坊（落成；高出台基 ${r2(climb.y)} 米）`)
  if (climb.y < 4) return stop('牌坊没爬上去')
  const glide = await t.eval(`
    ${GLIDE_OFF(hz)}
    return { st: d.pieces().find((p) => p.id === 'huilang').state, end: landed }`)
  t.expect(glide.st === 'inked', `撑伞飞过爬山廊，廊落成（${glide.st}，飞到 ${JSON.stringify(glide.end)}）`)
  // 一路朝院子当中滑下去、落地（从牌坊上要能滑进前院）
  // 伞飞得比廊脊高一点点时，廊在脚下变实（drafts.ts 的 GLIDE_CLEAR：高过屋面的段照样变实），
  // 人落在廊顶上——30 Hz 时前面多打了一场第一滴墨、起飞高了 0.3 米，就落在了廊顶。真人这时顺着廊顶走下去、再跳下来开伞。
  // 机器人也这么做：落在院子外面就朝院子当中走，掉下去时再开一次伞
  const land = await t.eval(`
    const S = game.player.state, mv = window.__mv, sp = lb.drafts().spots, c = sp.courtCenter
    // 院子的两根轴（layout.ts 的 court.a / court.b）：顺谷 22 米、横谷 20 米
    const inCourt = () => { const dx = S.position.x - c[0], dz = S.position.z - c[2]; return Math.abs(-0.7071 * dx + 0.7071 * dz) < 11 && Math.abs(0.7071 * dx + 0.7071 * dz) < 10 }
    let roof = null, nextTry = 0
    for (let i = 0; i < ${hz * 30}; i++) {
      const P = S.position
      if (S.move === 'ground' && inCourt()) break
      if (S.move === 'ground' && !roof) roof = [P.x, P.y, P.z].map((v) => +v.toFixed(1))
      mv.toInput(c[0] - P.x, c[2] - P.z, 1)
      if (roof && S.move === 'air' && S.airTime > 0.22 && S.velocity.y < 0 && game.time > nextTry) {
        lb.hold('jump', true); game.step(${step}); lb.hold('jump', false); nextTry = game.time + 0.12; continue
      }
      game.step(${step})
    }
    lb.move(0, 0)
    const P = S.position
    return { move: S.move, pos: [P.x, P.y, P.z].map((v) => +v.toFixed(1)), inCourt: inCourt(), roof }`)
  t.expect(land.move === 'ground' && land.inCourt, `滑进前院、落地（${JSON.stringify(land.pos)}${land.roof ? `；先落在廊顶 ${JSON.stringify(land.roof)}，顺廊顶走下来` : ''}）`)

  console.log('— 前院 → 画室 —')
  // 院墙是炭稿：顶着走过去就落成、人就爬上去了。出院子走东北墙当中的月洞门
  const C = (sa, sb) => [-124 - 0.7071 * sa + 0.7071 * sb, 295 + 0.7071 * sa + 0.7071 * sb]
  const [gi, go] = [C(-8.5, 0), C(-13.5, 0)]
  if (!(await walk('前院 → 月洞门', gi[0], gi[1], { tol: 0.8 }))) return stop('去月洞门的路上')
  if (!(await walk('穿过月洞门', go[0], go[1], { tol: 0.8 }))) return stop('穿月洞门')
  if (!(await walk('月洞门 → 画室', -134.8, 251.8))) return stop('去画室的路上')
  await sitAt('huashi')

  console.log('— 晒画场 → 墙头 → 砚堂 —')
  if (!(await walk('画室 → 晒画场', -162, 263))) return stop('去晒画场的路上')
  const ws = await t.eval(`return lb.drafts().hint('qiangtou', 0)`)
  // 晒架是炭稿：顶着走过去它就落成、人就爬上去了。绕过东头那一副
  if (!(await walk('晒画场 → 晒架东头', -155.2, 264.6, { tol: 1.0 }))) return stop('去墙头的路上')
  if (!(await walk('晒架东头 → 墙头脚下', ws.pos[0], ws.pos[2], { tol: 0.6 }))) return stop('去墙头的路上')
  const wall = await t.eval(`
    const S = game.player.state, d = lb.drafts(), h = d.hint('qiangtou', 0)
    lb.setCam(h.yaw)
    let up = false
    const c = [h.pos[0] - h.face[0] * 1.3, h.pos[2] - h.face[2] * 1.3]
    for (let i = 0; i < ${hz * 6}; i++) {
      const P = S.position, far = Math.hypot(c[0] - P.x, c[1] - P.z) > 0.7
      window.__mv.toInput(far ? c[0] - P.x : -h.face[0], far ? c[1] - P.z : -h.face[2], 1); game.step(${step})
      if (S.move === 'climb') up = true
      if (up && S.move === 'ground') break
    }
    lb.move(0, 0)
    const pts = [[-160.2, 276.4], [-164.8, 279.4], [d.spots.hallRoof[0], d.spots.hallRoof[2]]]
    const r = window.__mv.drive(pts.map((p, i) => ({ to: p, tol: i === 2 ? 1.2 : 0.9, maxT: 25, stuckT: 4 })), { hz: ${hz} })
    return { st: d.pieces().find((p) => p.id === 'qiangtou').state, ok: !r.stuck, y: S.position.y, roof: d.spots.hallRoof[1] }`)
  t.expect(wall.st === 'inked' && wall.ok && wall.y > wall.roof - 1.6, `墙头落成，顺墙头上了砚堂屋面（${r2(wall.y)} / ${r2(wall.roof)}）`)
  // 屋面西头跳下，绕到西头的踏跺，上台基，顺前廊到当中两间（南边就是砚池的门槛线，不往那边下）
  const down = await t.eval(`
    const sp = lb.drafts().spots, S = game.player.state
    const r = window.__mv.drive([
      { to: [sp.hallSteps[0] + 0.5, sp.hallSteps[2] - 3.2], tol: 1.2, maxT: 20 },
      { to: [sp.hallSteps[0], sp.hallSteps[2]], tol: 0.8, maxT: 20 },
      { to: [sp.hallPorch[0], sp.hallPorch[2]], tol: 0.6, maxT: 20 },
      { to: [sp.hallFront[0], sp.hallFront[2]], tol: 0.8, maxT: 20 },
    ], { hz: ${hz} })
    return { ok: !r.stuck && Math.abs(S.position.y - sp.hallFront[1]) < 0.2, end: r.legs.at(-1).end, maxZ: Math.max(...r.trace.map((p) => p[2])) }`)
  t.expect(down.ok && down.maxZ < 288.5, `屋面 → 西头踏跺 → 前廊（${JSON.stringify(down.end)}，最南 z ${r2(down.maxZ)}）`)
  if (!down.ok) return stop('下屋面、进砚堂')
  await sitAt('yantang')

  console.log('— 砚池：墨猪 —')
  const arena = await t.eval(`
    const b = lb.enemies().find((e) => e.kind === 'mozhu')
    return { mozhu: b ? b.pos : null, seats: lb.seats.list().map((s) => s.id) }`)
  if (!arena.mozhu) return stop(`砚池里没有墨猪（坐处 ${JSON.stringify(arena.seats)}）`)
  // 从前廊当中走下台基（两米的坎，跳下去），跨过门槛线 z = 289
  // 一跨过门槛墨猪就登场，过场把人定住（z ≈ 290.1）；原来走到 293.5 会被当成“卡住”。
  // 走到刚过门槛就算到，下面等 boss:start。登场时人被挪到门槛里三步（z 292），
  // 终点改成 291.6（容差 1.2：290.4–292.8，跨过 289 被挪进去也算到）
  if (!(await walk('砚堂 → 砚池', -170, 291.6, { tol: 1.2 }))) return stop('去砚池的路上')
  const boss = await until(`lb.encounters().boss === 'mozhu' || game.combat.encounter === 'mozhu'`, 15)
  t.expect(boss, 'boss:start（墨猪）')
  if (!boss) return stop('墨猪没起')
  await until(`!lb.interact().busy`, 30)
  // 打：锁定；离它 2.5 米内就“重笔 + 三下轻笔”（重笔竖劈给它一道 4 秒的骨，轻笔趁骨在打进去）；
  // 看见对着自己、进度过半的预警就往侧面让开；墨滴崽、裂开的两半照样打最近的那个。
  // 这一段是通用打法。
  const fight = await t.eval(`
    const S = game.player.state, mv = window.__mv
    const t0 = game.time
    let seq0 = lb.combatEvents().at(-1)?.seq ?? 0
    let won = false, falls = 0, phase = [], lastHeavy = -9, lightN = 0, nextLight = 0, dodgeUntil = -1, dodgeDir = [0, 0]
    const tap = (b) => { lb.hold(b, true); game.step(${step}); lb.hold(b, false) }
    lb.hold('recenter', true); game.step(${step}); lb.hold('recenter', false)
    for (let i = 0; i < ${hz} * 300 && !won; i++) {
      const now = game.time - t0
      for (const e of lb.combatEvents(seq0)) {
        seq0 = e.seq
        if (e.name === 'boss:end' && e.payload.how === 'win') won = true
        if (e.name === 'boss:phase') phase.push([+now.toFixed(1), e.payload.phase])
        if (e.name === 'player:fall') falls++
      }
      if (won) break
      if (lb.interact().busy) { lb.move(0, 0); game.step(${step}); continue }
      const P = S.position
      const foes = lb.enemies().filter((e) => e.state !== 'resolved' && e.state !== 'broken' && Math.hypot(e.pos[0] + 170, e.pos[2] - 300) < 26)
      if (!foes.length) { lb.move(0, 0); game.step(${step}); continue }
      foes.sort((a, b) => Math.hypot(a.pos[0] - P.x, a.pos[2] - P.z) - Math.hypot(b.pos[0] - P.x, b.pos[2] - P.z))
      const f = foes[0], dx = f.pos[0] - P.x, dz = f.pos[2] - P.z, d = Math.hypot(dx, dz)
      if (now < dodgeUntil) { mv.toInput(dodgeDir[0], dodgeDir[1], 1); game.step(${step}); continue }
      const danger = lb.combat().telegraphs.find((tg) => !tg.cancelled && tg.progress > 0.5 && tg.progress < 1 && foes.some((x) => x.id === tg.owner))
      if (danger && d < 10) {
        dodgeDir = [-dz, dx]
        if ((i >> 6) & 1) dodgeDir = [dz, -dx]
        dodgeUntil = now + 0.45
        tap('drop')
        continue
      }
      if (d > f.radius + 1.6) { mv.toInput(dx, dz, 1); game.step(${step}); continue }
      lb.move(0, 0)
      if (now - lastHeavy > 2.2) { lb.hold('heavy', true); for (let k = 0; k < ${Math.round(hz * 0.12)}; k++) game.step(${step}); lb.hold('heavy', false); lastHeavy = now; lightN = 0; nextLight = now + 0.7; continue }
      if (lightN < 3 && now > nextLight) { tap('attack'); lightN++; nextLight = now + 0.38; continue }
      game.step(${step})
    }
    lb.move(0, 0)
    return { won, falls, phase, T: +(game.time - t0).toFixed(1), hp: S.hp }`)
  t.expect(fight.won, `打赢墨猪（${fight.T} 秒，倒下 ${fight.falls} 次，阶段 ${JSON.stringify(fight.phase)}）`)
  if (!fight.won) return stop('墨猪没打下来')
  await until(`!lb.interact().busy`, 40)
  const rest = await t.eval(`return lb.encounters().lastRest`)
  t.expect(rest === 'yanchi', `砚池成了歇处（${rest}）`)

  console.log('— 墨猪石 —')
  const stone = await t.eval(`
    const it = lb.interact().items.find((i) => /mozhu/.test(i.id))
    return it ? { id: it.id, pos: it.pos } : null`)
  if (!stone) return stop('找不到墨猪石的交互（id 里该有 mozhu）')
  if (!(await walk('走到墨猪石', stone.pos[0], stone.pos[2] + 0.8, { tol: 1.0 }))) return stop('去墨猪石的路上')
  await press('interact')
  const sat = await until(`lb.interact().busy`, 3)
  t.expect(sat, `坐上墨猪石（${stone.id}）`)
  await t.eval(`for (let i = 0; i < ${hz * 6}; i++) game.step(${step}); return true`)
  // 看见野渡的淡影。淡影显出来了（alpha），在画面里（投影），而且真画出来了、没被挡住：
  // 同一帧把它藏掉再画一遍，比它那一块的像素
  const ghost = await t.eval(`
    const st = lb.mozhuStone(), gm = game.scene.getObjectByName('mozhu-yedu-ghost')
    if (!gm || !st.ghost) return { st }
    const cv = game.canvas, W = cv.width, H = cv.height, V = game.camera.position.constructor
    gm.updateMatrixWorld(true)
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, front = true
    for (const [lx, ly] of [[-2, 0], [2, 0], [-2, 6], [2, 6], [0, 3]]) {
      const p = gm.localToWorld(new V(lx, ly, 0))
      const q = p.clone().applyMatrix4(game.camera.matrixWorldInverse)
      if (q.z > 0) front = false
      p.project(game.camera)
      const sx = (p.x * 0.5 + 0.5) * W, sy = (0.5 - p.y * 0.5) * H
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy)
    }
    const bx = Math.max(0, Math.floor(x0)), by = Math.max(0, Math.floor(y0))
    const bw = Math.min(W, Math.ceil(x1)) - bx, bh = Math.min(H, Math.ceil(y1)) - by
    const box = { x: bx, y: by, w: bw, h: bh, W, H, front }
    if (!front || bw < 2 || bh < 2) return { st, box }
    const c2 = document.createElement('canvas'); c2.width = bw; c2.height = bh
    const x = c2.getContext('2d', { willReadFrequently: true })
    const grab = () => { lb.render(); x.clearRect(0, 0, bw, bh); x.drawImage(cv, bx, by, bw, bh, 0, 0, bw, bh); return x.getImageData(0, 0, bw, bh).data }
    const a = grab()
    gm.visible = false
    const b = grab()
    gm.visible = true
    let sum = 0, n = 0, strong = 0
    for (let i = 0; i < a.length; i += 4) {
      const e = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3
      sum += e; n++
      if (e > 24) strong++
    }
    return { st, box, mean: +(sum / n).toFixed(2), strongPx: strong }`)
  log.push(['野渡淡影', ghost])
  const gb = ghost.box
  t.expect(!!ghost.st?.sitting && ghost.st.ghost?.visible && ghost.st.ghost.alpha > 0.9,
    `坐着、野渡的淡影显出来了（${JSON.stringify(ghost.st?.ghost ?? null)}）`)
  t.expect(!!gb && gb.front && gb.x > 0 && gb.y > 0 && gb.x + gb.w < gb.W && gb.y + gb.h < gb.H,
    `淡影整个在画面里（${JSON.stringify(gb ?? null)}）`)
  // 门槛：淡影那一块里，藏掉前后差得多的像素（> 24）至少 30 个——1280×800 下它大约 30×45 像素，炭笔画的人和船
  t.expect((ghost.strongPx ?? 0) >= 30, `淡影真画出来了、没被挡住（那一块平均差 ${ghost.mean}，明显变了的像素 ${ghost.strongPx}）`)
  await t.shot('slice-end')
  return { stoppedAt: null, log }
}
