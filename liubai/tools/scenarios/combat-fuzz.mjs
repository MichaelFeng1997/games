// 战斗内核的乱按：擂台里放 10 只疵（墨滴、版、圭角的空壳，AI 开着），乱按 60 秒。
//   node tools/play.mjs tools/scenarios/combat-fuzz.mjs [--seconds 60] [--hz 60] [--seed 7]
//
// 每个物理子步末尾查（挂在最后一个系统之后，测试专用）：
//   · 主角的位置、速度、形、墨、气、actionT 没有 NaN / Infinity；action 是下面 ACTIONS 里的那几个之一
//   · 主角不在任何一只没散的疵的身子里（水平距离 ≥ 两个半径之和 − 2 厘米，高度上有重叠时）
// 页面不许抛错（play.mjs 会把 console.error、pageerror 记为失败）。
// 输入是脚本里的伪随机（种子固定，两遍一样），不是游戏里的 Math.random。

import { LAB, events, lastSeq, openLab } from './combat-lib.mjs'

const ACTIONS = ['dian', 'pie', 'na', 'heavy.charge', 'heavy.shu', 'heavy.heng', 'plunge', 'parry', 'guard', 'fan', 'dodge', 'peck', 'dianhua', 'hurt.light', 'hurt.heavy', 'guard.break', 'fall']

const PAGE = `
const cb = window.__cb
const s = game.player.state
cb.fz = { worst: 0, worstAt: null, nan: [], badAction: [], subs: 0, actions: {}, outOfLab: 0 }
const ok = new Set(${JSON.stringify(ACTIONS)})
const fin = (v) => Number.isFinite(v)
if (!cb.patched) {
  const sys = game.systems[game.systems.length - 1]
  const f = sys.fixedUpdate
  sys.fixedUpdate = function (...a) { if (f) f.apply(this, a); if (cb.onSub) cb.onSub() }
  cb.patched = true
}
cb.onSub = () => {
  const z = cb.fz
  z.subs++
  const p = s.position, v = s.velocity
  const nums = { px: p.x, py: p.y, pz: p.z, vx: v.x, vy: v.y, vz: v.z, hp: s.hp, ink: s.ink, stamina: s.stamina, actionT: s.actionT, yaw: s.yaw }
  for (const k in nums) if (!fin(nums[k]) && z.nan.length < 10) z.nan.push([k, String(nums[k]), game.pace.pacedNow])
  if (s.action !== null && !ok.has(s.action) && z.badAction.length < 10) z.badAction.push(s.action)
  if (s.action) z.actions[s.action] = (z.actions[s.action] || 0) + 1
  for (const c of game.combat.list) {
    if (c.faction === 'player' || !c.vulnerable()) continue
    // 高度上没有重叠就不算
    if (p.y + ${1.62} < c.pos.y || c.pos.y + c.height < p.y) continue
    const d = Math.hypot(c.pos.x - p.x, c.pos.z - p.z)
    const pen = c.radius + 0.32 - d
    if (pen > z.worst) { z.worst = pen; z.worstAt = [c.id, c.kind, game.pace.pacedNow, s.action, s.move] }
  }
}
/** 种子固定的伪随机（mulberry32） */
cb.rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
/** 乱按 seconds 秒：每 0.1~0.4 秒换一组键和方向 */
cb.mash = (seconds, hz, rnd) => {
  const n = Math.round(seconds * hz)
  let next = 0
  const btn = ['attack', 'heavy', 'guard', 'drop', 'jump', 'sprint']
  for (let i = 0; i < n; i++) {
    if (i >= next) {
      next = i + Math.max(1, Math.round((0.1 + rnd() * 0.3) * hz))
      for (const b of btn) lb.hold(b, rnd() < (b === 'attack' ? 0.35 : b === 'jump' || b === 'sprint' ? 0.08 : 0.18))
      const a = rnd() * Math.PI * 2, m = rnd() < 0.3 ? 0 : 0.4 + rnd() * 0.6
      lb.move(Math.cos(a) * m, Math.sin(a) * m)
      if (rnd() < 0.05) lb.look((rnd() - 0.5) * 300, 0)
    }
    // 跑出白盒就放回来（白盒外是空的，掉下去不是这里要测的）
    const p = s.position
    if (Math.abs(p.x) > ${LAB.half - 3} || Math.abs(p.z) > ${LAB.half - 3} || p.y < ${LAB.y - 5}) { cb.fz.outOfLab++; cb.place(0, 6) }
    game.step(1 / hz)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
  }
  return cb.fz.subs
}
return true
`

export default async function (t, args = {}) {
  const seconds = Number(args.seconds ?? 60)
  const hz = Number(args.hz ?? 60)
  const seed = Number(args.seed ?? 7)
  await openLab(t)
  await t.eval(PAGE)
  // 10 只：一圈摆开
  const kinds = ['modi', 'modi', 'modi', 'modi', 'ban', 'ban', 'ban', 'guijiao', 'guijiao', 'guijiao']
  for (let i = 0; i < kinds.length; i++) {
    const a = (i / kinds.length) * Math.PI * 2
    await t.call('spawn', kinds[i], Math.cos(a) * 7, 4 + Math.sin(a) * 7)
  }
  const n0 = await t.eval(`return game.enemies.list().length`)
  t.expect(n0 === kinds.length, `应有 10 只疵：${n0}`)
  const e0 = await lastSeq(t)
  await t.eval(`window.__cb.__rnd = window.__cb.rng(${seed}); return true`)
  // 分段跑（每段 5 秒），中途有疵散了就补
  for (let done = 0; done < seconds; done += 5) {
    const dt = Math.min(5, seconds - done)
    await t.eval(`return window.__cb.mash(${dt}, ${hz}, window.__cb.__rnd)`)
    const live = await t.eval(`return game.enemies.list().filter((b) => b.state !== 'resolved').length`)
    for (let i = live; i < kinds.length; i++) {
      const a = ((done + i) / kinds.length) * Math.PI * 2
      await t.call('spawn', kinds[i], Math.cos(a) * 8, 4 + Math.sin(a) * 8)
    }
  }
  await t.eval(`for (const b of ['attack', 'heavy', 'guard', 'drop', 'jump', 'sprint']) lb.hold(b, false); lb.move(0, 0); return true`)
  const fz = await t.eval(`return window.__cb.fz`)
  const evs = await events(t, { since: e0 })
  const count = (name) => evs.filter((e) => e.name === name).length
  console.log(`  ${seconds} 秒 @${hz}Hz：${fz.subs} 个子步；招 ${Object.entries(fz.actions).map(([k, v]) => `${k}×${v}`).join(' ')}`)
  console.log(`  事件：swing ${count('combat:swing')} hit ${count('combat:hit')} parry ${count('combat:parry')} guard ${count('combat:guard')} dodge ${count('combat:dodge')} plunge ${count('combat:plunge')} break ${count('enemy:break')} resolve ${count('enemy:resolve')} hurt ${count('player:hurt')} fall ${count('player:fall')} 白描 ${count('pace:baimiao')}`)
  console.log(`  最深的穿插 ${(fz.worst * 100).toFixed(1)} 厘米 ${JSON.stringify(fz.worstAt)}；出白盒 ${fz.outOfLab} 次`)
  t.expect(fz.nan.length === 0, `出现 NaN：${JSON.stringify(fz.nan)}`)
  t.expect(fz.badAction.length === 0, `出现约定外的 action：${JSON.stringify(fz.badAction)}`)
  t.expect(fz.worst <= 0.02, `主角进了疵的身子 ${(fz.worst * 100).toFixed(1)} 厘米：${JSON.stringify(fz.worstAt)}`)
  t.expect(count('combat:hit') > 20 && Object.keys(fz.actions).length >= 8, `乱按应打出不少招：hit ${count('combat:hit')}，招 ${Object.keys(fz.actions).length} 种`)
}
