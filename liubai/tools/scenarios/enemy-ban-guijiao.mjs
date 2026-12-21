// 版与圭角的检查。
//   node tools/play.mjs tools/scenarios/enemy-ban-guijiao.mjs [--hz 30,60,144] [--only ban,turn,step,shove,dianhua,tremble,climb,bot]
//
//   ban      正面一笔（轻笔·捺）'slid'、削 ×0.2；侧面 'hit' ×2；背面也滑；重笔·横从正面破开 ×1；
//            扇一下躺倒，躺着时正面也 ×2，2.4 秒后弹回来
//   turn     每个帧率：主角以每秒 200° 绕着它跑，它转得最快也不过每秒 90°，跟不上（差过 60°）
//   step     主角站在 1 米的坎上（设计的高度，测试时加的盒子）、再站在擂台 0.4 米的坎上：版走到坎边就停，上不去
//   shove    推撞：单线 700 毫秒 → 出手 → 主角挨了；扑出去不穿过主角
//   dianhua  破（enemy:break）→ 不再挨打 → 点化（onHit move 'dianhua' 或 resolve('dianhua')）→ enemy:resolve how=dianhua、
//            原地长出石或松（成景 id = 版的 id）；
//            圭角点化成鹭
//   tremble  每个帧率：圭角在墙头扑地上的主角十次：抖动时长都落在 300–1200 毫秒（实测与计划差不过一个子步，
//            起线正好在抖完的那一步）；重画的比例在 20–40%（按事件数：两次出手之间起了两道线的就是重画了，
//            被擦掉的那道停在第一个拐角）；扑完落地，鸟停在人身前，不扎进人身子里
//   climb    主角在墙上攀爬：圭角抖得短（≤600 毫秒），扑向他，打中的时候他还在爬
//   bot      机器人打完“三版加一圭角”：三只版并排成屏风、墙头一只圭角；机器人只用移动摇杆和 combat.strike
//            （扇、捺）、点化用 resolve('dianhua')，看见圭角的线就躲开线的尽头；不开 god

import { LAB, atHz, events, lastSeq, openLab, run, spawn, substepMs } from './combat-lib.mjs'

const Y = LAB.y

const PAGE = `
const bg = (window.__bg = {})
bg.parkDummy = () => { const d = game.combat.list.find((c) => c.kind === 'dummy'); if (d) d.pos.set(0, ${Y}, 220) }
bg.me = () => game.combat.list.find((c) => c.id === 'player')
/** 站到目标正面朝外 deg 度、dist 米处，朝它出一招；返回 combat:hit 的结果与削掉的墨 */
bg.hit = (moveId, targetId, deg, dist = 1.4, face = null) => {
  const b = lb.enemy(targetId), c = b.combatant
  const f = face ?? (b.debug().face ?? 0)
  const a = f + (deg * Math.PI) / 180
  const x = c.pos.x - Math.sin(a) * dist, z = c.pos.z - Math.cos(a) * dist
  const yaw = Math.atan2(-(c.pos.x - x), -(c.pos.z - z))
  lb.teleport(x, z, c.pos.y + 0.05, yaw)
  const ink0 = c.ink
  let out = null
  const off = game.events.on('combat:hit', (e) => { if (e.target === targetId) out = e.outcome })
  game.combat.strike(bg.me(), game.combat.moves[moveId], yaw)
  // strike 开的是一道挥，判定在 activeMs（paced）里逐子步扫。推进到它结算（或扫完）再读；
  // 上一笔的顿还压着时 paced 的钟不走，所以按 pacedNow 数，不按帧数
  const act = game.combat.moves[moveId].activeMs, p0 = game.pace.pacedNow
  for (let i = 0; out === null && i < 120 && game.pace.pacedNow - p0 < act + 50; i++) game.step(1 / 60)
  off()
  return { outcome: out, dInk: ink0 - c.ink, damage: game.combat.moves[moveId].damage, state: b.state, dbg: b.debug() }
}
const ang = (a) => Math.atan2(Math.sin(a), Math.cos(a))
/** 主角绕着版跑（每秒 degPerSec 度，半径 r），记下版每一步的朝向 */
bg.orbit = (id, hz, seconds, degPerSec, r) => {
  const b = lb.enemy(id), c = b.combatant
  const cx = c.pos.x, cz = c.pos.z
  let a = 0, maxRate = 0, maxLag = 0, prev = b.debug().face
  const n = Math.round(seconds * hz)
  for (let i = 0; i < n; i++) {
    a += ((degPerSec * Math.PI) / 180) / hz
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
    lb.teleport(x, z, ${Y} + 0.05, 0)
    game.step(1 / hz)
    const f = b.debug().face
    const dt = 1 / hz
    maxRate = Math.max(maxRate, Math.abs(ang(f - prev)) / dt)
    prev = f
    const p = game.player.state.position, q = c.pos
    maxLag = Math.max(maxLag, Math.abs(ang(Math.atan2(-(p.x - q.x), -(p.z - q.z)) - f)))
  }
  return { maxRate: (maxRate * 180) / Math.PI, maxLag: (maxLag * 180) / Math.PI }
}
/** 机器人：只用移动摇杆和 combat.strike */
bg.bot = (ids, hz, maxSec) => {
  const s = game.player.state
  const M = game.combat.moves
  let cd = 0
  const log = { na: 0, fan: 0, dianhua: 0, dodgeSteps: 0, hurt: 0, hits: 0, t: -1, order: [] }
  const offHurt = game.events.on('player:hurt', (e) => { log.hurt += e.amount; log.hits++ })
  const offRes = game.events.on('enemy:resolve', (e) => log.order.push(e.id + ':' + e.how))
  const stick = (dx, dz, k = 1) => {
    const L = Math.hypot(dx, dz)
    if (L < 1e-6) return lb.move(0, 0)
    dx /= L; dz /= L
    const c = game.player.rig.yaw, cs = Math.cos(c), sn = Math.sin(c)
    lb.move((cs * dx - sn * dz) * k, (-sn * dx - cs * dz) * k)
  }
  const strike = (id, b) => {
    const c = b.combatant
    const yaw = Math.atan2(-(c.pos.x - s.position.x), -(c.pos.z - s.position.z))
    // 点化不走 strike（破了的疵 vulnerable() = false，strike 打不着）：直接 resolve('dianhua')
    if (id === 'dianhua') b.resolve('dianhua')
    else game.combat.strike(bg.me(), M[id], yaw)
    cd = M[id].windupMs + M[id].activeMs + M[id].recoverMs
    log[id]++
  }
  const n = Math.round(maxSec * hz)
  for (let i = 0; i < n; i++) {
    const all = ids.map((id) => lb.enemy(id)).filter(Boolean)
    const alive = all.filter((b) => b.state !== 'resolved')
    if (!alive.length) { log.t = i / hz; break }
    cd -= 1000 / hz
    const P = s.position
    const dist = (b) => Math.hypot(b.combatant.pos.x - P.x, b.combatant.pos.z - P.z)
    // 1. 圭角的线：离线的尽头太近就躲开
    const gt = game.combat.telegraphs.find((e) => lb.enemy(e.spec.owner)?.combatant.kind === 'guijiao' && !e.cancelled && e.progress < 1)
    if (gt) {
      const E = gt.spec.path[gt.spec.path.length - 1]
      const dx = P.x - E.x, dz = P.z - E.z
      if (Math.hypot(dx, dz) < 2.8) {
        stick(dx || 1, dz || 0.3, 1)
        log.dodgeSteps++
        game.step(1 / hz)
        continue
      }
    }
    // 2. 破了的：点化；落地收势、栽下来的圭角：打；版：扇倒再打
    let target = null, mode = null
    const broken = alive.filter((b) => b.state === 'broken').sort((a, b) => dist(a) - dist(b))[0]
    const birds = alive.filter((b) => b.combatant.kind === 'guijiao')
    const low = birds.find((b) => (b.state === 'recover' || b.debug().phase === 'down') && Math.abs(b.combatant.pos.y - P.y) < 1.2)
    const bans = alive.filter((b) => b.combatant.kind === 'ban' && b.state !== 'broken').sort((a, b) => dist(a) - dist(b))
    if (broken && Math.abs(broken.combatant.pos.y - P.y) < 1.2) { target = broken; mode = 'dianhua' }
    else if (low) { target = low; mode = 'na' }
    else if (bans.length) { target = bans[0]; mode = bans[0].debug().down ? 'na' : 'fan' }
    if (!target) {
      // 只剩高处的圭角：站到开阔处等它扑
      const hx = 2 - P.x, hz2 = -6 - P.z
      stick(hx, hz2, Math.min(1, Math.hypot(hx, hz2)))
      game.step(1 / hz)
      continue
    }
    const reach = mode === 'fan' ? 2.1 : mode === 'dianhua' ? 1.7 : 1.9
    if (dist(target) > reach) stick(target.combatant.pos.x - P.x, target.combatant.pos.z - P.z, 1)
    else {
      lb.move(0, 0)
      if (cd <= 0) strike(mode, target)
    }
    game.step(1 / hz)
  }
  lb.move(0, 0)
  offHurt(); offRes()
  log.states = ids.map((id) => lb.enemy(id)?.state ?? null)
  log.scenery = ids.map((id) => lb.enemy(id)?.debug().scenery ?? null)
  return log
}
return true
`

const f0 = (x) => Math.round(x)
const near = (a, b, eps) => Math.abs(a - b) <= eps

async function lab(t, opts = {}) {
  await openLab(t, opts)
  await t.eval(PAGE)
  await t.eval(`window.__bg.parkDummy()`)
  await run(t, 0.2)
}

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  // ───────────── 版：正面、侧面、背面、重笔、扇 ─────────────
  if (want('ban')) {
    console.log('— 版：挨打 —')
    await lab(t)
    await t.eval(`lb.god(true); lb.ai(false)`)
    await spawn(t, 'ban', 4, 0, { id: 'b1', yaw: Math.PI, variant: 'stone' })
    const fresh = () => t.eval(`const b = lb.enemy('b1'); b.reset(); b.combatant.ink = b.combatant.inkMax`)
    await fresh()
    let r = await t.eval(`return window.__bg.hit('na', 'b1', 0)`)
    t.expect(r.outcome === 'slid' && near(r.dInk, r.damage * 0.2, 1e-6), `正面一笔：${r.outcome}，削 ${r.dInk.toFixed(2)}（${r.damage} × 0.2）`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('na', 'b1', 25)`)
    t.expect(r.outcome === 'slid', `正面偏 25°：还是 ${r.outcome}`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('na', 'b1', 90)`)
    t.expect(r.outcome === 'hit' && near(r.dInk, r.damage * 2, 1e-6), `侧面一笔：${r.outcome}，削 ${r.dInk.toFixed(2)}（${r.damage} × 2）`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('na', 'b1', -75)`)
    t.expect(r.outcome === 'hit' && near(r.dInk, r.damage * 2, 1e-6), `另一侧偏后（-75°）：${r.outcome} ×2`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('na', 'b1', 180)`)
    t.expect(r.outcome === 'slid' && near(r.dInk, r.damage * 0.2, 1e-6), `背面（纸背也是平的）：${r.outcome} ×0.2`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('heavy.heng', 'b1', 0, 1.8)`)
    t.expect(r.outcome === 'hit' && near(r.dInk, r.damage, 1e-6), `重笔·横从正面破开：${r.outcome}，削 ${r.dInk}（×1）`)
    await fresh()
    r = await t.eval(`return window.__bg.hit('fan', 'b1', 0, 1.6)`)
    t.expect(r.outcome === 'hit' && r.dbg.down === true && r.state === 'stagger', `扇一下：躺倒（down=${r.dbg.down}，${r.state}）`)
    // 前面几笔的顿（最长重笔·横 130 毫秒）还压着：多走一会儿
    await run(t, 0.5)
    const flatNow = await t.eval(`return lb.enemy('b1').debug().flat`)
    t.expect(flatNow > 0.99, `躺平了（flat ${flatNow.toFixed(2)}）`)
    r = await t.eval(`return window.__bg.hit('na', 'b1', 0)`)
    t.expect(r.outcome === 'hit' && near(r.dInk, r.damage * 2, 1e-6), `躺着时正面也吃笔：${r.outcome} ×2`)
    await run(t, 2.4 + 0.4)
    const up = await t.eval(`const b = lb.enemy('b1'); return { down: b.debug().down, flat: b.debug().flat, state: b.state }`)
    t.expect(!up.down && up.flat < 0.05 && up.state !== 'stagger', `2.4 秒后弹回来（${up.state}，flat ${up.flat.toFixed(2)}）`)
    // 背后扇：往前扑倒
    await fresh()
    r = await t.eval(`return window.__bg.hit('fan', 'b1', 180, 1.6)`)
    t.expect(r.dbg.down === true, `从背后扇也倒（往前扑）`)
    await t.call('despawn', 'b1')
  }

  // ───────────── 版：转速 ─────────────
  if (want('turn')) {
    console.log('— 版：每秒最多转 90° —')
    await lab(t)
    await t.eval(`lb.god(true)`)
    const res = await atHz(HZ, async (hz) => {
      await t.eval(`lb.despawn('bt')`)
      await spawn(t, 'ban', 6, -4, { id: 'bt', yaw: 0 })
      await t.eval(`lb.teleport(9.5, -4, ${Y} + 0.05, 0)`)
      await run(t, 0.3, hz)
      return t.eval(`return window.__bg.orbit('bt', ${hz}, 3, 200, 3.5)`)
    })
    for (const hz of HZ) {
      const r = res[hz]
      t.expect(r.maxRate <= 90 + 1e-3, `${hz} Hz：最快每秒 ${r.maxRate.toFixed(2)}°（上限 90°）`)
      t.expect(r.maxLag > 60, `${hz} Hz：绕着它跑，它跟不上（最多差 ${f0(r.maxLag)}°）`)
    }
  }

  // ───────────── 版：上不了坎 ─────────────
  if (want('step')) {
    console.log('— 版：上不了坎 —')
    await lab(t)
    await t.eval(`lb.god(true)`)
    // 1 米的坎：擂台东南角加一块 4×1×4 的台子，主角站上去，版在南边 3 米
    await t.call('addTestBoxes', [{ pos: [12, Y + 0.5, 6], size: [4, 1, 4] }])
    await t.eval(`window.__cb.place(12, 6, 0, 1, ${Y + 1} + 0.05)`)
    await spawn(t, 'ban', 12, 11, { id: 'b1m', yaw: 0 })
    await run(t, 6)
    const r1 = await t.eval(`const b = lb.enemy('b1m'); return { pos: b.combatant.pos.toArray(), dbg: b.debug(), py: game.player.state.position.y }`)
    t.expect(r1.py > Y + 0.9 && r1.pos[1] < Y + 0.1 && r1.pos[2] > 8 && r1.pos[2] < 9.2 && r1.dbg.blocked === true, `1 米的坎：版停在坎边 z ${r1.pos[2].toFixed(2)}（坎边 8），脚底 ${(r1.pos[1] - Y).toFixed(2)} 米，主角在坎上 ${(r1.py - Y).toFixed(2)} 米`)
    await t.call('despawn', 'b1m')
    const S = LAB.step
    // 坎：x 10..14、z -10..-6、高 0.4。主角站在坎上，版在南边 3 米
    await t.eval(`window.__cb.place(${S.x}, ${S.z}, 0, 1, ${Y + S.h} + 0.05)`)
    await spawn(t, 'ban', S.x, S.z + S.size / 2 + 3, { id: 'bs', yaw: 0 })
    const z0 = await t.eval(`return lb.enemy('bs').combatant.pos.z`)
    await run(t, 6)
    const r = await t.eval(`const b = lb.enemy('bs'); return { pos: b.combatant.pos.toArray(), dbg: b.debug(), player: game.player.state.position.toArray() }`)
    const edge = S.z + S.size / 2
    t.expect(z0 - r.pos[2] > 1.5, `它朝坎走过去了（走了 ${(z0 - r.pos[2]).toFixed(2)} 米）`)
    t.expect(r.pos[1] < Y + 0.1 && r.pos[2] > edge, `坎上不去：停在 z ${r.pos[2].toFixed(2)}（坎边 ${edge}），脚底 ${(r.pos[1] - Y).toFixed(2)} 米`)
    t.expect(r.dbg.blocked === true, '被坎挡住（blocked）')
    await t.call('despawn', 'bs')
  }

  // ───────────── 版：推撞 ─────────────
  if (want('shove')) {
    console.log('— 版：推撞 —')
    await lab(t)
    await t.eval(`lb.god(true); window.__cb.place(4, 1.4, 0, -1)`)
    await spawn(t, 'ban', 4, 0, { id: 'bp', yaw: Math.PI })
    const since = await lastSeq(t)
    await run(t, 2.5)
    const ev = await events(t, { since, names: ['combat:telegraph', 'combat:swing', 'combat:hit'], where: (e) => [e.payload.owner, e.payload.who, e.payload.attacker].includes('bp') })
    const tl = ev.find((e) => e.name === 'combat:telegraph')
    const sw = ev.find((e) => e.name === 'combat:swing')
    const hit = ev.find((e) => e.name === 'combat:hit' && e.payload.target === 'player')
    t.expect(!!tl && !!sw && near(sw.pacedNow - tl.pacedNow, 700, substepMs(60)), `起线 → 出手 ${sw && tl ? (sw.pacedNow - tl.pacedNow).toFixed(1) : '—'} 毫秒`)
    t.expect(!!hit && hit.payload.outcome === 'hit', `推撞打中主角（${hit?.payload.outcome}）`)
    const gap = await t.eval(`const c = lb.enemy('bp').combatant, p = game.player.state.position; return Math.hypot(c.pos.x - p.x, c.pos.z - p.z)`)
    t.expect(gap > 0.55 + 0.32 - 0.02, `扑出去不穿过主角（中心相距 ${gap.toFixed(2)} 米）`)
  }

  // ───────────── 点化 ─────────────
  if (want('dianhua')) {
    console.log('— 破与点化 —')
    await lab(t)
    await t.eval(`lb.god(true); lb.ai(false)`)
    for (const [id, variant] of [
      ['bd1', 'stone'],
      ['bd2', 'pine'],
    ]) {
      await spawn(t, 'ban', id === 'bd1' ? 4 : 8, 0, { id, yaw: Math.PI, variant })
      const since = await lastSeq(t)
      const r = await t.eval(`
        const out = []
        for (let i = 0; i < 4 && lb.enemy('${id}').state !== 'broken'; i++) out.push(window.__bg.hit('na', '${id}', 90).outcome)
        return { out, state: lb.enemy('${id}').state }`)
      t.expect(r.state === 'broken', `${id}：侧面 ${r.out.length} 笔就破了（${r.out.join(',')}）`)
      const after = await t.eval(`const b = lb.enemy('${id}'); return { v: b.combatant.vulnerable(), o: window.__bg.hit('na', '${id}', 90).outcome, direct: b.combatant.onHit({ attacker: 'player', move: 'na', amount: 14, pos: b.combatant.pos.clone(), dir: b.combatant.pos.clone().set(1, 0, 0), heavy: false, tucked: false }) }`)
      t.expect(after.v === false && after.o === null && after.direct === 'immune', `破了以后不再挨打（vulnerable=${after.v}，strike 打不着，直接 onHit → ${after.direct}）`)
      // 点化的两条路（用哪条都行）：bd1 走 onHit(move 'dianhua')，bd2 走 resolve('dianhua')
      const dh = await t.eval(id === 'bd1'
        ? `const b = lb.enemy('bd1'); return b.combatant.onHit({ attacker: 'player', move: 'dianhua', amount: 0, pos: b.combatant.pos.clone(), dir: b.combatant.pos.clone().set(0, 0, -1), heavy: false, tucked: false })`
        : `lb.enemy('bd2').resolve('dianhua'); return 'resolve'`)
      await run(t, 2)
      const ev = await events(t, { since, names: ['enemy:break', 'enemy:resolve'], where: (e) => e.payload.id === id })
      const sc = await t.eval(`
        const b = lb.enemy('${id}'), id = b.debug().scenery
        const obj = game.scene.children.find((o) => o.name === 'scenery-${variant}' && Math.abs(o.position.x - b.combatant.pos.x) < 0.01)
        return { id, state: b.state, scale: obj ? obj.scale.toArray() : null, base: obj?.userData.baseScale ?? null, visible: game.scene.getObjectByName('enemy:${id}')?.visible }`)
      t.expect(ev.some((e) => e.name === 'enemy:break') && ev.some((e) => e.name === 'enemy:resolve' && e.payload.how === 'dianhua'), `${id}：enemy:break、enemy:resolve how=dianhua（点化 ${dh}）`)
      t.expect(sc.id === id && sc.state === 'resolved' && !!sc.scale && near(sc.scale[1], sc.base, 1e-6), `${id}：原地长出${variant === 'stone' ? '一块石头' : '一棵松'}（成景 id ${sc.id}，长足 ${sc.scale?.[1].toFixed(2)}）`)
      t.expect(sc.visible === false, `${id}：纸片化开了`)
    }
    await t.call('spawn', 'guijiao', 12, 0, { id: 'gd', yaw: Math.PI })
    const since = await lastSeq(t)
    await t.eval(`const b = lb.enemy('gd'); b.combatant.onHit({ attacker: 'player', move: 'na', amount: 99, pos: b.combatant.pos.clone(), dir: b.combatant.pos.clone().set(0, 0, -1), heavy: false, tucked: false })`)
    await run(t, 0.5)
    const dh = await t.eval(`lb.enemy('gd').resolve('dianhua'); return 'resolve'`)
    await run(t, 2)
    const ev = await events(t, { since, names: ['enemy:break', 'enemy:resolve'], where: (e) => e.payload.id === 'gd' })
    const sc = await t.eval(`return { id: lb.enemy('gd').debug().scenery, heron: !!game.scene.getObjectByName('scenery-heron') }`)
    t.expect(ev.some((e) => e.name === 'enemy:resolve' && e.payload.how === 'dianhua') && sc.id === 'gd' && sc.heron, `圭角：点化（${dh}）成一只鹭（成景 id ${sc.id}）`)
  }

  // ───────────── 圭角：抖、重画 ─────────────
  if (want('tremble')) {
    console.log('— 圭角：抖动时长、重画的比例 —')
    await lab(t)
    await t.eval(`lb.god(true)`)
    const res = await atHz(HZ, async (hz) => {
      await t.eval(`lb.despawn('gt'); window.__cb.place(2, -6, 0, -1)`)
      await spawn(t, 'guijiao', 1, -17, { id: 'gt', y: Y + 8, yaw: Math.PI })
      const since = await lastSeq(t)
      // 扑够 10 次（最多 120 秒）
      const r = await t.eval(`
        const b = lb.enemy('gt'), c = b.combatant, P = game.player.state.position
        let gap = Infinity, cancelAt = []
        const tl = new Set()
        for (let i = 0; i < 120 * ${hz} && b.debug().strikes < 10; i++) {
          game.step(1 / ${hz})
          if (b.debug().phase === 'land') gap = Math.min(gap, Math.hypot(c.pos.x - P.x, c.pos.z - P.z))
          // 被擦掉的线：擦的那一刻鸟在哪（应在第一个拐角）
          for (const e of game.combat.telegraphs) if (e.spec.owner === 'gt' && e.cancelled && !tl.has(e.id)) {
            tl.add(e.id)
            const C1 = e.spec.path[1]
            cancelAt.push(Math.hypot(c.pos.x - C1.x, c.pos.y - C1.y, c.pos.z - C1.z))
          }
        }
        return { ...b.debug(), gap, cancelAt }`)
      const ev = await events(t, { since, names: ['combat:telegraph', 'combat:swing'], where: (e) => e.payload.owner === 'gt' || e.payload.who === 'gt' })
      return { r, ev }
    })
    for (const hz of HZ) {
      const { r, ev } = res[hz]
      const sub = substepMs(hz)
      const tr = r.trembles.slice(0, 10)
      const inRange = tr.every((x) => x.planned >= 300 && x.planned <= 1200 && x.actual >= x.planned - 1e-6 && x.actual < x.planned + sub + 1e-6 && near(x.tele - x.start, x.actual, 1e-6))
      t.expect(tr.length === 10 && inRange, `${hz} Hz：十次抖 ${tr.map((x) => f0(x.actual)).join(' ')} 毫秒（都在 300–1200，差不过一个子步）`)
      const spread = Math.max(...tr.map((x) => x.planned)) - Math.min(...tr.map((x) => x.planned))
      t.expect(spread > 300, `${hz} Hz：长短不一（最长最短差 ${f0(spread)} 毫秒）`)
      // 按看得见的事件数：每次出手之前起了几道线（2 道 = 中途擦掉重画了一次）
      const perDive = []
      let n = 0
      for (const e of ev) {
        if (e.name === 'combat:telegraph') n++
        else if (e.name === 'combat:swing') {
          perDive.push(n)
          n = 0
        }
      }
      const first10 = perDive.slice(0, 10)
      const redrew = first10.filter((k) => k === 2).length
      const ratio = redrew / Math.max(1, first10.length)
      t.expect(first10.length === 10 && first10.every((k) => k === 1 || k === 2) && ratio >= 0.2 && ratio <= 0.4, `${hz} Hz：十次扑里重画了 ${redrew} 次（${(ratio * 100).toFixed(0)}%，每次扑起的线 ${first10.join('')}）`)
      t.expect(r.redraws === perDive.filter((k) => k === 2).length && r.cancelAt.length === r.redraws && r.cancelAt.every((d) => d < 0.05), `${hz} Hz：每次重画都停在第一个拐角（擦线时鸟离拐角 ${r.cancelAt.map((d) => d.toFixed(2)).join('、')} 米）`)
      t.expect(r.gap >= 0.4 + 0.32 - 1e-3, `${hz} Hz：扑完落地停在人身前（鸟和人最近 ${r.gap.toFixed(2)} 米，不扎进人身子）`)
    }
  }

  // ───────────── 圭角：扑攀爬的人 ─────────────
  if (want('climb')) {
    console.log('— 圭角：扑向正在攀爬的主角 —')
    await lab(t)
    await t.eval(`lb.god(true)`)
    const W = LAB.wall
    await t.eval(`window.__cb.place(-4, ${W.z} + 3.5, 0, -1); lb.move(0, 1)`)
    await run(t, 1.6, 120)
    const m0 = await t.eval(`lb.move(0, 0.25); return game.player.state.move`)
    t.expect(m0 === 'climb', `主角抓上了墙（${m0}）`)
    await spawn(t, 'guijiao', 1, W.z, { id: 'gc', y: Y + W.h, yaw: Math.PI })
    const since = await lastSeq(t)
    const r = await t.eval(`
      const b = lb.enemy('gc'), s = game.player.state
      let hit = null
      const off = game.events.on('combat:hit', (e) => { if (e.attacker === 'gc' && e.target === 'player' && !hit) hit = { move: s.move, y: s.position.y, outcome: e.outcome } })
      for (let i = 0; i < 60 * 8 && !hit; i++) {
        s.stamina = s.staminaMax; s.exhausted = false
        lb.move(0, s.position.y > ${Y} + 4.5 ? -0.25 : 0.25)
        game.step(1 / 60)
      }
      off(); lb.move(0, 0)
      return { hit, dbg: b.debug() }`)
    const tr = r.dbg.trembles[0]
    t.expect(!!tr && tr.urgent && tr.planned <= 600, `看见攀爬的人：抖得短（${tr ? f0(tr.actual) : '—'} 毫秒，urgent=${tr?.urgent}）`)
    t.expect(!!r.hit && r.hit.move === 'climb', `扑中正在攀爬的主角（${r.hit ? `${r.hit.outcome}，离地 ${(r.hit.y - Y).toFixed(1)} 米、${r.hit.move}` : '没扑中'}）`)
    const ev = await events(t, { since, names: ['combat:telegraph'], where: (e) => e.payload.owner === 'gc' })
    t.expect(ev.length >= 1, `扑之前起了之字线（${ev.length} 道）`)
  }

  // ───────────── 机器人：三版加一圭角 ─────────────
  if (want('bot')) {
    console.log('— 机器人打完“三版加一圭角” —')
    const res = await atHz(HZ, async (hz) => {
      await lab(t)
      await t.eval(`window.__cb.place(0, 7, 0, -1)`)
      // 屏风：三只版并排朝南；墙头一只圭角
      for (const [i, x] of [-3, 0, 3].entries()) await spawn(t, 'ban', x, -3, { id: `s${i + 1}`, yaw: Math.PI })
      await spawn(t, 'guijiao', 1, LAB.wall.z, { id: 'sg', y: Y + LAB.wall.h, yaw: Math.PI })
      const since = await lastSeq(t)
      const log = await t.eval(`return window.__bg.bot(['s1', 's2', 's3', 'sg'], ${hz}, 150)`)
      const ev = await events(t, { since, names: ['enemy:resolve'] })
      if (hz === 60) await t.shot('enemy-ban-guijiao-bot')
      return { log, ev }
    })
    for (const hz of HZ) {
      const { log, ev } = res[hz]
      const done = log.states.every((s) => s === 'resolved')
      const allDh = ['s1', 's2', 's3', 'sg'].every((id) => ev.some((e) => e.payload.id === id && e.payload.how === 'dianhua'))
      t.expect(done && allDh && log.t > 0, `${hz} Hz：${log.t > 0 ? log.t.toFixed(1) + ' 秒' : '没'}打完，四只都点化了（${log.order.join(' ')}）`)
      console.log(`      扇 ${log.fan}、捺 ${log.na}、点化 ${log.dianhua}；躲线 ${(log.dodgeSteps / hz).toFixed(1)} 秒；挨了 ${log.hits} 下、掉形 ${f0(log.hurt)}`)
    }
  }
}
