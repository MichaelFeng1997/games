// 战斗测试的公共部分：擂台、生成疵、读事件流水、按键、换帧率、量毫秒。
//
//   import { openLab, spawn, events, tap, atHz, measure, run, install, lastSeq, LAB } from './combat-lib.mjs'
//
//   await openLab(t)                          打开 ?lab=combat（harness），装好页面里的小工具 window.__cb
//   await openLab(t, 'hud=ms', { harness: false, ui: true })   多带的参数 + Session.open 的选项（带界面的版本）
//   await openLab(t, { query: 'hud=ms', ui: true })            同上，只给一个对象也行
//   await install(t)                          别的页面（t.open 打开的世界）也装上 window.__cb，之后能用 run()
//   await run(t, 秒, hz?)                      推进（不渲染）。hz 不给就用 atHz(t, hz) 定的，默认 60
//   const e = await spawn(t, 'modi', 3, 3)    → { id, kind, cls, state, pos, ink, inkMax, radius, height }（lb.spawn 的快照）
//   const log = await events(t, since)        战斗事件流水里 seq > since 的
//   const log = await events(t, { since, names: ['combat:swing'], where: (e) => e.payload.who === 'player' })
//   await tap(t, 'attack')                    按下、推进 hold 秒、松开、再推进 after 秒
//   await tap(t, 'attack', 80)                按住 80 毫秒（第三个参数是数字时 = 按住的毫秒）
//   await tap(t, 'heavy', { hold: 0.6, after: 0.2, hz: 144 })
//   atHz(t, 144)                              这个 Session 之后的 run / tap / measure 默认按 144 Hz 推进
//   const r = await atHz([30, 60, 144], async (hz) => { … return 结果 })   → { 30: …, 60: …, 144: … }
//   const ms = await measure(t, async () => { … })          跑一段（自己推进），返回 { paced, real }：这段里 pacedNow、now 各走了多少毫秒
//   const ms = await measure(t, { seconds: 6, from: (e) => …, to: (e) => … })
//                                             推进 seconds 秒，把每个 from 事件和它之后的第一个 to 事件配成对，
//                                             返回两者 pacedNow 之差（毫秒）的数组；clock: 'now' 改用真实时间
//
// 事件流水的每一项：{ seq, name, time, frame, now, pacedNow, payload }（payload 里的向量是 [x, y, z]），见 src/core/debug-ext.ts。
// 计时一律读 g.pace 的 pacedNow / now（毫秒，按物理子步推进：60 Hz 时一格 8.33 毫秒，144 Hz 时 6.94）。
// 子步的格子决定了量出来的精度：同一个数在 30、60、144 Hz 下最多差一格。substepMs(hz) 给出这一格。

/** 与 src/game/lab.ts 的 LAB 相同（改那边要一起改这里） */
export const LAB = {
  y: 400,
  half: 20,
  spawn: { x: 0, z: 7, yaw: 0 },
  dummy: { x: 0, z: 0 },
  step: { x: 12, z: -8, h: 0.4, size: 4 },
  wall: { x: -2, z: -17, w: 12, h: 8, t: 1 },
  slope: { x: -13, z0: 8, deg: 30, len: 10, width: 6 },
  sweepEveryMs: 2000,
  chargeEveryMs: 5000,
}

/** 一个物理子步的毫秒数（帧率 hz 时；与 core/game.ts 的切法相同） */
export function substepMs(hz) {
  const dt = 1 / hz
  const n = Math.max(1, Math.ceil(dt / (1 / 120) - 1e-6))
  return (dt / n) * 1000
}

const hzOf = (t, hz) => hz ?? t.__hz ?? 60

const PAGE = `
const cb = (window.__cb = {})
/** 推进 seconds 秒（每步 1/hz），不渲染 */
cb.run = (seconds, hz = 60) => {
  const n = Math.max(1, Math.round(seconds * hz))
  for (let i = 0; i < n; i++) {
    game.step(1 / hz)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
  }
  return n
}
/** 把主角放到 (x, z)（默认擂台高度），面朝 (dx, dz)，镜头也转过去；松开所有键 */
cb.place = (x, z, dx = 0, dz = -1, y = ${LAB.y} + 0.05) => {
  const yaw = Math.atan2(-dx, -dz)
  lb.move(0, 0)
  for (const b of ['jump', 'sprint', 'drop', 'attack', 'heavy', 'guard', 'recenter']) lb.hold(b, false)
  lb.teleport(x, z, y, yaw); lb.setCam(yaw)
  const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
}
return true
`

/** 在已经打开的页面里装好 window.__cb（run、place）；openLab 会自己装 */
export async function install(t) {
  await t.eval(PAGE)
  return t
}

/**
 * 打开擂台（默认 harness），装好 window.__cb。
 * openLab(t) / openLab(t, 'hud=ms', { ui: true }) / openLab(t, { query: 'hud=ms', ui: true, harness: false })
 */
export async function openLab(t, query = '', opts = {}) {
  if (query && typeof query === 'object') {
    opts = query
    query = opts.query ?? ''
  }
  const q = ['lab=combat', String(query).replace(/^[?&]/, '')].filter(Boolean).join('&')
  await t.open(q, opts)
  return install(t)
}

/** 生成一只疵：lb.spawn 的快照 */
export async function spawn(t, kind, x, z, opts = {}) {
  return t.call('spawn', kind, x, z, opts)
}

/** 现在的事件流水序号（之后用 events(t, since) 只取新的） */
export async function lastSeq(t) {
  return t.eval(`const l = lb.combatEvents(0); return l.length ? l[l.length - 1].seq : 0`)
}

/**
 * 事件流水（src/core/types.ts 的 COMBAT_EVENTS 里那些战斗事件）。events(t, since) 或 events(t, { since, names, where })
 */
export async function events(t, o = {}) {
  if (typeof o === 'number') o = { since: o }
  const all = await t.call('combatEvents', o.since ?? 0)
  return all.filter((e) => (!o.names || o.names.includes(e.name)) && (!o.where || o.where(e)))
}

/**
 * 按一下虚拟键：按下 → 推进 hold 秒 → 松开 → 推进 after 秒。
 * tap(t, b) / tap(t, b, 按住的毫秒) / tap(t, b, { hold: 秒, after: 秒, hz })
 */
export async function tap(t, button, o = {}) {
  if (typeof o === 'number') o = { hold: o / 1000 }
  const { hold = 0.05, after = 0.05 } = o
  const hz = hzOf(t, o.hz)
  await t.call('hold', button, true)
  if (hold > 0) await t.eval(`window.__cb.run(${hold}, ${hz})`)
  await t.call('hold', button, false)
  if (after > 0) await t.eval(`window.__cb.run(${after}, ${hz})`)
}

/** 推进（不渲染），用页面里的 __cb.run */
export async function run(t, seconds, hz) {
  return t.eval(`return window.__cb.run(${seconds}, ${hzOf(t, hz)})`)
}

/**
 * 换帧率。atHz(t, hz)：这个 Session 之后的 run / tap / measure 默认按 hz 推进（返回 t）。
 * atHz([30, 60, 144], fn)：对每个帧率跑一遍 fn(hz)，收成 { hz: 结果 }。
 */
export function atHz(a, b) {
  if (a && typeof a.eval === 'function') {
    a.__hz = b
    return a
  }
  return (async () => {
    const out = {}
    for (const hz of a ?? [30, 60, 144]) out[hz] = await b(hz)
    return out
  })()
}

/**
 * 量毫秒。
 * measure(t, async () => { … })：跑一段，返回 { paced, real }（这段里 g.pace.pacedNow、now 各走了多少毫秒）。
 * measure(t, { seconds, hz?, from, to, clock? })：推进 seconds 秒，量每个 from 事件到它之后第一个 to 事件的毫秒数（数组）。
 */
export async function measure(t, o) {
  const clockNow = () => t.eval(`return [game.pace.pacedNow, game.pace.now]`)
  if (typeof o === 'function') {
    const [p0, r0] = await clockNow()
    await o()
    const [p1, r1] = await clockNow()
    return { paced: p1 - p0, real: r1 - r0 }
  }
  const { seconds, from, to, clock = 'pacedNow' } = o
  const since = await lastSeq(t)
  if (seconds > 0) await run(t, seconds, hzOf(t, o.hz))
  const log = await events(t, { since })
  const out = []
  let start = null
  for (const e of log) {
    if (start === null && from(e)) start = e
    else if (start !== null && to(e)) {
      out.push(e[clock] - start[clock])
      start = from(e) ? e : null
    }
  }
  return out
}
