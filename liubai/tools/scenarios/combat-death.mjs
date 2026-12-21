// 落白与重来：
//   node tools/play.mjs tools/scenarios/combat-death.mjs [--hz 30,60,144] [--only fall,where,encounter,boss,xinshou,save,height]
//
//   where      最后歇在画室、砚堂、回望：各在那里点出、站稳；砚堂点在堂前的地上（歇处在南坡屋面底下，不能点到屋顶上）
//   fall       形归零 → 落白（state.fade 升到 1、镜头在倒下的地方停 1.5 秒、人不动）→ 约 2 秒后在最后歇过的地方重新点出：
//              形回满、fade 回 0、发 player:revive 和 rest:use；每个帧率各跑一遍，时刻相差不过一帧
//   encounter  落白时那一场重来：活着的疵回家、墨回满；点化过的不回来（存档的 blight 里记着）
//   boss       Boss 战里落白：残稿 +1（combatfx.residue），每次一个，最多 12；存进 bosses.<id>.residues / falls；
//              不在 Boss 战里落白不留残稿
//   xinshou    心手：Boss 战里每个残稿让 assist.window 宽 3%，最多 30%；save.combat.xinshou = false 时不加；Boss 打完复原
//   save       交战中不存档（落白之前一次也不存），重新点出以后存一次
//   height     从高处摔下来不掉形
import { r2 } from './move-lib.mjs'

export default async function (t, args = {}) {
  const HZ = String(args.hz || '30,60,144').split(',').map(Number)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)

  const fresh = async () => {
    await t.open('t=0.4&pig=all')
    await t.eval(`
      game.save.data.brush = true
      const V = game.camera.position.constructor
      // 一下打满：走 player.hurt（和真挨打一样：扣形、发 player:hurt、归零发 player:fall）
      lb.kill = () => game.player.hurt({ attacker: 'test', move: 'test', amount: 9999, pos: game.player.state.position.clone(), dir: new V(0, 0, 1), heavy: true, tucked: false })
      return true`)
  }
  /** 站到回望坡那一场的跟前，交上战（返回交战名） */
  const engageHuiwang = (hz) =>
    t.eval(`
      const e = lb.encounters().encounters.find((x) => x.id === 'huiwang')
      const h = e.slots[0].home
      lb.teleport(h[0] + 3, h[2] + 3, undefined, 0)
      for (let i = 0; i < ${hz}; i++) { game.step(1 / ${hz}); if (game.combat.encounter) break }
      return game.combat.encounter`)

  // ───────────── 落白的时间线 ─────────────
  if (want('fall')) {
    console.log('— 落白与重来 —')
    const times = []
    for (const hz of HZ) {
      await fresh()
      await t.eval(`lb.rest('huiwang'); return true`)
      const eng = await engageHuiwang(hz)
      t.expect(eng === 'huiwang', `${hz} Hz：交上了回望坡那一场`)
      const r = await t.eval(`
        const S = game.player.state, cam = game.camera
        const ev = []
        const offs = ['player:fall', 'player:revive', 'rest:use', 'combat:disengage'].map((n) => game.events.on(n, (e) => ev.push({ n, t: game.time, e: JSON.parse(JSON.stringify(e)) })))
        const p0 = S.position.clone()
        lb.kill()
        const t0 = game.time
        const trace = []
        let camMove = 0, last = cam.position.clone(), cutAt = -1, maxFade = 0, posMove = 0
        for (let i = 0; i < ${hz} * 3.2; i++) {
          game.step(1 / ${hz})
          const dt = game.time - t0
          maxFade = Math.max(maxFade, S.fade)
          if (cutAt < 0 && S.position.distanceTo(p0) > 5) cutAt = dt
          if (cutAt < 0 && dt > 0.4) { camMove = Math.max(camMove, cam.position.distanceTo(last)); posMove = Math.max(posMove, S.position.distanceTo(p0)) }
          last.copy(cam.position)
          if (i % Math.round(${hz} / 5) === 0) trace.push([+dt.toFixed(2), +S.fade.toFixed(2), S.hp])
        }
        for (const off of offs) off?.()
        const rest = lb.seats.list().find((s) => s.id === 'huiwang')
        return { ev: ev.map((x) => ({ n: x.n, t: +(x.t - t0).toFixed(3), e: x.e })), trace, cutAt, maxFade, camMove, posMove, hp: S.hp, hpMax: S.hpMax, fade: S.fade,
          pos: [S.position.x, S.position.y, S.position.z], stand: [-50.3, 327.6], control: S.control, busy: lb.interact().busy }`)
      const fall = r.ev.find((e) => e.n === 'player:fall')
      const rev = r.ev.find((e) => e.n === 'player:revive')
      const ru = r.ev.find((e) => e.n === 'rest:use')
      const dis = r.ev.find((e) => e.n === 'combat:disengage')
      t.expect(!!fall && fall.e.encounter === 'huiwang', `${hz} Hz：形归零发 player:fall（交战 ${fall?.e.encounter}）`)
      t.expect(!!dis && dis.e.reason === 'fell', `${hz} Hz：落白即脱战（${dis?.e.reason}）`)
      t.expect(r.maxFade >= 0.99, `${hz} Hz：fade 升到 1 ${JSON.stringify(r.trace.slice(0, 9))}`)
      t.expect(r.camMove < 0.02 && r.posMove < 0.5, `${hz} Hz：前 1.5 秒镜头停在倒下的地方（镜头动了 ${r2(r.camMove)}，人动了 ${r2(r.posMove)}）`)
      t.expect(r.cutAt >= 1.45 && r.cutAt <= 1.55 + 1 / hz, `${hz} Hz：1.5 秒切到歇处（${r2(r.cutAt)}）`)
      t.expect(!!rev && rev.t >= 1.9 && rev.t <= 2.3, `${hz} Hz：约 2 秒后重新点出（${rev?.t} 秒）`)
      t.expect(rev?.e.rest === 'huiwang' && ru?.e.id === 'huiwang', `${hz} Hz：发 player:revive（${rev?.e.rest}）和 rest:use（${ru?.e.id}）`)
      t.expect(Math.hypot(r.pos[0] - r.stand[0], r.pos[2] - r.stand[1]) < 1.5, `${hz} Hz：点在回望坡的歇处（${r.pos.map(r2)}）`)
      t.expect(r.hp === r.hpMax && r.fade === 0 && r.control && !r.busy, `${hz} Hz：形回满、fade 回 0、交还操作`)
      times.push(rev?.t ?? -1)
    }
    if (times.length > 1) t.expect(Math.max(...times) - Math.min(...times) <= 1 / 30 + 1e-6, `各帧率重新点出的时刻相差不过一帧 ${JSON.stringify(times)}`)
  }

  // ───────────── 在“最后一个”歇处点出：画室、砚堂（砚堂的歇处在南坡屋面底下，点在堂前的地上，不在屋顶） ─────────────
  if (want('where')) {
    console.log('— 在最后歇过的地方点出 —')
    await fresh()
    const r = await t.eval(`
      const S = game.player.state, d = lb.drafts()
      const out = {}
      for (const id of ['huashi', 'yantang', 'huiwang']) {
        lb.rest(id)
        lb.teleport(-60, 320, undefined, 0)
        for (let i = 0; i < 20; i++) game.step(1 / 60)
        lb.kill()
        for (let i = 0; i < 60 * 2.6; i++) game.step(1 / 60)
        const def = game.encounters.restModule.rests.find((x) => x.id === id)
        out[id] = { pos: [S.position.x, S.position.y, S.position.z], move: S.move, stand: def.stand, last: lb.encounters().lastRest, busy: lb.interact().busy }
      }
      out.floor = d.spots.hallFront[1]
      return out`)
    for (const id of ['huashi', 'yantang', 'huiwang']) {
      const o = r[id]
      t.expect(o.last === id && Math.hypot(o.pos[0] - o.stand[0], o.pos[2] - o.stand[1]) < 1.5 && o.move === 'ground' && !o.busy, `最后歇在 ${id}：在那里点出、站稳（${o.pos.map(r2)}，${o.move}）`)
    }
    t.expect(Math.abs(r.yantang.pos[1] - r.floor) < 0.3, `砚堂：点在堂前的地上（脚下 ${r2(r.yantang.pos[1])}，台基 ${r2(r.floor)}），不在屋面上`)
  }

  // ───────────── 那一场重来；点化过的不回来 ─────────────
  if (want('encounter')) {
    console.log('— 那一场重来 —')
    await fresh()
    await t.eval(`lb.rest('huiwang'); return true`)
    await engageHuiwang(60)
    const r = await t.eval(`
      const ids = lb.encounters().encounters.find((x) => x.id === 'huiwang').slots.map((s) => s.id)
      // 点化一只；另一只挨了几下、离了家
      lb.enemy(ids[0]).resolve('dianhua')
      const b1 = lb.enemy(ids[1])
      b1.combatant.ink = Math.max(1, b1.combatant.inkMax * 0.3)
      b1.combatant.pos.x += 4
      for (let i = 0; i < 30; i++) game.step(1 / 60)
      lb.kill()
      for (let i = 0; i < 60 * 3; i++) game.step(1 / 60)
      const snap = lb.encounters().encounters.find((x) => x.id === 'huiwang')
      const en = (id) => lb.enemies().find((x) => x.id === id)
      return {
        slots: snap.slots.map((s) => ({ id: s.id, status: s.status, home: s.home })),
        e1: en(ids[1]), e2: en(ids[2]), e0: en(ids[0]),
        blight: game.save.data.blight ?? {},
      }`)
    const [s0, s1, s2] = r.slots
    t.expect(s0.status === 'blight' && r.blight[s0.id], `点化过的那只不回来（${s0.status}，存档里记着）`)
    t.expect(!r.e0 || r.e0.state === 'resolved', `点化过的那只不再出来（${r.e0?.state}）`)
    for (const [s, e] of [[s1, r.e1], [s2, r.e2]]) {
      t.expect(s.status === 'live' && e && e.state !== 'resolved', `${s.id} 回来了（${e?.state}）`)
      t.expect(e && Math.hypot(e.pos[0] - s.home[0], e.pos[2] - s.home[2]) < 0.6 && e.ink === e.inkMax, `${s.id} 回家、墨回满（离家 ${e ? r2(Math.hypot(e.pos[0] - s.home[0], e.pos[2] - s.home[2])) : '-'}，墨 ${e?.ink}/${e?.inkMax}）`)
    }
  }

  // ───────────── Boss 战里的残稿 ─────────────
  if (want('boss')) {
    console.log('— 残稿 —')
    await fresh()
    await t.eval(`lb.rest('huiwang'); return true`)
    // 不在 Boss 战里：不留
    const r0 = await t.eval(`
      lb.kill()
      for (let i = 0; i < 60 * 3; i++) game.step(1 / 60)
      const { combatfx } = await import('/src/combatfx/index.ts')
      return { n: combatfx.residueCount ?? null, bosses: game.save.data.bosses ?? null }`)
    t.expect(!r0.n && !(r0.bosses?.mozhu?.residues), `不在 Boss 战里落白不留残稿（${r0.n}）`)
    const seq = await t.eval(`
      const { combatfx } = await import('/src/combatfx/index.ts')
      const out = []
      for (let k = 0; k < 14; k++) {
        game.events.emit('boss:start', { id: 'mozhu' })
        game.step(1 / 60)
        lb.teleport(-170 + (k % 3), 300, undefined, 0)
        game.step(1 / 60)
        lb.kill()
        for (let i = 0; i < 60 * 2.5; i++) game.step(1 / 60)
        const b = game.save.data.bosses?.mozhu ?? {}
        out.push([b.residues ?? 0, b.falls ?? 0, combatfx.residueCount ?? -1])
      }
      return out`)
    const ok = seq.every(([res, falls, n], k) => res === Math.min(12, k + 1) && falls === k + 1 && n === res)
    t.expect(ok, `Boss 战里每落白一次残稿 +1，到 12 为止；落白次数照记 ${JSON.stringify(seq)}`)
  }

  // ───────────── 心手 ─────────────
  if (want('xinshou')) {
    console.log('— 心手 —')
    await fresh()
    const r = await t.eval(`
      const a = game.combat.assist
      const base = a.window
      const out = { base }
      const B = game.save.data.bosses = game.save.data.bosses ?? {}
      B.mozhu = { done: false, residues: 0, falls: 0 }
      game.events.emit('boss:start', { id: 'mozhu' })
      game.step(1 / 60)
      out.r0 = a.window
      const series = []
      for (const n of [1, 2, 5, 10, 12]) { B.mozhu.residues = n; game.step(1 / 60); series.push([n, +(a.window / base).toFixed(4)]) }
      out.series = series
      // 关掉
      game.save.data.combat = { ...(game.save.data.combat ?? {}), xinshou: false }
      game.step(1 / 60)
      out.off = +(a.window / base).toFixed(4)
      game.save.data.combat.xinshou = true
      game.step(1 / 60)
      out.on = +(a.window / base).toFixed(4)
      // 难度改了底数：心手跟着新的底数乘。心手经 ui/settings 的 setXinshou，
      // 难度也只经 settings（存档的 combat.difficulty），不再有“谁直接写 assist.window 就是底数”的存取器
      game.save.data.combat.difficulty = 'danca'
      game.step(1 / 60)
      out.rebase = +(a.window).toFixed(4)
      game.events.emit('boss:end', { id: 'mozhu', how: 'win' })
      game.step(1 / 60)
      out.after = +(a.window).toFixed(4)
      game.save.data.combat.difficulty = 'sese'
      game.step(1 / 60)
      return out`)
    const want3 = (n) => +(1 + Math.min(0.3, 0.03 * n)).toFixed(4)
    t.expect(r.r0 === r.base, `没有残稿时窗口不变`)
    t.expect(r.series.every(([n, k]) => Math.abs(k - want3(n)) < 1e-3), `每个残稿宽 3%，最多 30% ${JSON.stringify(r.series)}`)
    t.expect(r.off === 1, `关掉心手就不加（${r.off}）`)
    t.expect(Math.abs(r.on - 1.3) < 1e-3, `再打开又加上（${r.on}）`)
    // 淡彩的窗口 1.5（ui/settings.ts 的 DIFFICULTY）
    t.expect(Math.abs(r.rebase - 1.5 * 1.3) < 1e-3, `难度换成淡彩，跟着新底数乘（${r.rebase}）`)
    t.expect(Math.abs(r.after - 1.5) < 1e-3, `Boss 打完窗口复原成难度的底数（${r.after}）`)
  }

  // ───────────── 交战中不存 ─────────────
  if (want('save')) {
    console.log('— 交战中不存档 —')
    await fresh()
    await t.eval(`lb.rest('huiwang'); return true`)
    const r = await t.eval(`
      let commits = []
      const orig = game.save.commit.bind(game.save)
      game.save.commit = () => { commits.push([+game.time.toFixed(2), game.combat.engaged]); return orig() }
      const e = lb.encounters().encounters.find((x) => x.id === 'huiwang')
      const h = e.slots[0].home
      lb.teleport(h[0] + 3, h[2] + 3, undefined, 0)
      // 挨打不掉形（只看存不存），12 秒里日志的自动存档该到点一次
      lb.god(true)
      for (let i = 0; i < 60 * 12; i++) game.step(1 / 60)
      const before = commits.length, engaged = game.combat.encounter
      lb.god(false)
      // 真墨滴一直在打（god 只是不掉形），受击之后有一段内部的无敌（grace），
      // 那时候 lb.kill() 落空（返回 immune，形不掉）。一帧一帧地再打，直到真的倒下（最多 1 秒）
      for (let i = 0; i < 60 && game.player.state.hp > 0; i++) { lb.kill(); if (game.player.state.hp > 0) game.step(1 / 60) }
      for (let i = 0; i < 60 * 3; i++) game.step(1 / 60)
      game.save.commit = orig
      return { before, engaged, commits }`)
    t.expect(r.engaged === 'huiwang' && r.before === 0, `交战 12 秒，一次没存（${r.before}）`)
    t.expect(r.commits.length >= 1 && r.commits.every((c) => !c[1]), `重新点出以后存了（${JSON.stringify(r.commits)}），都不在交战中`)
  }

  // ───────────── 摔不掉形 ─────────────
  if (want('height')) {
    console.log('— 摔 —')
    for (const hz of HZ) {
      await fresh()
      const r = await t.eval(`
        lb.ai(false)
        const S = game.player.state
        const hp0 = S.hp
        const g0 = game.world.heightAt(-20, 300)
        lb.teleport(-20, 300, g0 + 40, 0)
        let landed = false
        for (let i = 0; i < ${hz} * 6; i++) { game.step(1 / ${hz}); if (S.move === 'ground') { landed = true; break } }
        for (let i = 0; i < ${hz}; i++) game.step(1 / ${hz})
        return { hp0, hp: S.hp, landed, fade: S.fade }`)
      t.expect(r.landed && r.hp === r.hp0 && r.fade === 0, `${hz} Hz：从 40 米摔下来，形不掉（${r.hp0} → ${r.hp}）`)
    }
  }
}
