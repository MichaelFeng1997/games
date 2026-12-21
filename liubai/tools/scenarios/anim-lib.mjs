// 招式动画的公共工具：把旅人摆到擂台上，自己写 state.action / actionT 演一招，按帧取图拼成联系表。
// 由 anim-strip.mjs、combat-anim.mjs 引用。页面里的 lb.animAct / lb.anim 见 src/player/avatar/pose-combat.ts。

import { grab, sheet } from './avatar-lib.mjs'

export { grab, sheet }

/** 擂台（?lab=combat）上站人的地方：假靶子在 (0, 0)，人在它南边 */
export const SPOT = { x: 0, z: 6 }

/**
 * 打开擂台，冻结控制器（state 由脚本写），人站在 SPOT 面朝 -z。
 * @param {import('../lib.mjs').Session} t
 */
export async function openStage(t, query = '', at = SPOT) {
  // query 里带了 t=（夜里）就用它的：URLSearchParams 取第一个，重复写两个 t 时后一个不起作用
  const day = /(^|&)t=/.test(query) ? '' : '&t=0.42'
  await t.open(`lab=combat${day}&pig=all${query ? '&' + query : ''}`)
  // 擂台上的假靶子每 2 秒扫一下、每 5 秒冲一下（冲的半径 6 米，正好够到 SPOT）。主角挨了打会演 hurt.heavy，
  // 把脚本正在写的那一招盖掉（combat-anim F 的重竖就是这样差了 60 厘米）。这里让主角挨不着
  await t.eval(`
    lb.god(true)
    lb.freeze(true)
    const me = game.combat && game.combat.list.find((c) => c.id === 'player')
    if (me) me.vulnerable = () => false
    const s = game.player.state
    s.position.set(${at.x}, 400, ${at.z})
    s.velocity.set(0, 0, 0)
    s.yaw = 0; s.move = 'ground'; s.grounded = true; s.speed = 0; s.gait = 0
    s.sprinting = false; s.exhausted = false; s.glide = 0; s.mantle = 0; s.landing = 0
    s.turnRate = 0; s.waterDepth = 0; s.airTime = 0
    s.groundNormal.set(0, 1, 0)
    for (let i = 0; i < 40; i++) game.step(1 / 60)
  `)
}

/** 一招的取帧时刻（毫秒）：按运行时招式表的三段，起、行、收各取几帧 */
export async function framesFor(t, id, n = 10) {
  const r = await t.eval(`
    const m = game.combat?.moves[${JSON.stringify(id)}]
    return JSON.stringify(m ? [m.windupMs, m.activeMs, m.recoverMs] : null)
  `)
  const ph = JSON.parse(r)
  if (!ph) return null
  const [w, a, rr] = ph
  // 前摇是 0 的招（接、坠）：开头多看两帧
  const head = w > 0 ? [0, w * 0.5, w] : [0, 25, 50]
  const out = [...head, w + a * 0.5, w + a, w + a + rr * 0.2, w + a + rr * 0.45, w + a + rr * 0.7, w + a + rr, w + a + rr + 120]
  return [...new Set(out.map((x) => Math.round(x)))].sort((p, q) => p - q).slice(0, n)
}

/**
 * 机位。game：游戏里的跟随距离（从背后偏右一点，52° 视野，人在画面里和玩的时候一样大）；
 * side / front / back：近景（30° 视野，3.4 米）。az 相对旅人朝向，0 = 正背后。
 */
export const CAMS = {
  game: { az: 0.35, el: 0.24, dist: 6.2, lookY: 0.95, fov: 52, crop: [300, 300, 0] },
  /** 同 game，但截得宽（看墨锋这种伸出去两米的东西） */
  wide: { az: 0.35, el: 0.24, dist: 6.2, lookY: 0.95, fov: 52, crop: [720, 420, -20] },
  side: { az: Math.PI / 2, el: 0.1, dist: 4.6, lookY: 0.9, fov: 34, crop: [560, 560, 0] },
  front: { az: Math.PI * 0.78, el: 0.12, dist: 4.6, lookY: 0.9, fov: 34, crop: [560, 560, 0] },
  back: { az: -0.3, el: 0.14, dist: 4.6, lookY: 0.9, fov: 34, crop: [560, 560, 0] },
  left: { az: -Math.PI / 2, el: 0.1, dist: 4.6, lookY: 0.9, fov: 34, crop: [560, 560, 0] },
  top: { az: 0.001, el: 1.3, dist: 5.2, lookY: 0.5, fov: 40, crop: [560, 560, 0] },
}

/** 把自由相机摆到机位 cam（相对旅人朝向） */
export async function aim(t, cam) {
  const c = CAMS[cam]
  await t.eval(`
    const s = game.player.state
    const yaw = s.yaw + ${c.az}
    const cp = Math.cos(${c.el})
    const tx = s.position.x, ty = s.position.y + ${c.lookY}, tz = s.position.z
    lb.freeCam([tx + Math.sin(yaw) * cp * ${c.dist}, ty + Math.sin(${c.el}) * ${c.dist}, tz + Math.cos(yaw) * cp * ${c.dist}], [tx, ty, tz], ${c.fov})
    game.player.rig.update(0)
  `)
}

/**
 * 演一招，在 times（毫秒，按 actionT）各取一帧，每帧按 cams 各拍一张。
 * setup：演之前在页面里执行的代码（可用 s、game、lb）。opts 传给 lb.animAct。
 * 返回 [{ cam, t, img }]
 * @param {import('../lib.mjs').Session} t
 */
export async function strip(t, id, times, cams, { setup = '', opts = {}, hz = 60, body = '' } = {}) {
  const out = []
  await t.eval(`
    const s = game.player.state
    ${setup}
    lb.animAct(${JSON.stringify(id)}, ${JSON.stringify(opts)})
  `)
  let clock = 0
  for (const tm of times) {
    // 推进到 actionT ≥ tm（招停了以后按自己的钟）
    await t.eval(`
      const s = game.player.state
      const mem = (window.__animMem ??= { T: 0 })
      const dt = 1 / ${hz}
      for (let i = 0; i < 600; i++) {
        const at = s.action ? s.actionT : mem.T
        if (at >= ${tm} - 0.5) break
        ${body}
        game.step(dt)
        mem.T = (s.action ? s.actionT : mem.T + dt * 1000)
      }
    `)
    clock = tm
    for (const cam of cams) {
      await aim(t, cam)
      const [w, h, dy] = CAMS[cam].crop
      out.push({ cam, t: tm, img: await grab(t, w, h, dy) })
    }
  }
  await t.eval(`window.__animMem = undefined; lb.animAct(null)`)
  void clock
  return out
}
