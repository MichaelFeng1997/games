// 旅人造型/动画检查用的公共工具：把若干帧拼成一张“联系表”（contact sheet），一眼看完一组姿势。
// 不是试玩脚本本身；由 avatar-*.mjs 引用。

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'

/** 站桩的地方：出生点附近的平地 */
export const STAGE = { x: 6, z: 205 }

/**
 * 截当前画面中央的一块（w×h），返回 PNG 的 base64。
 * @param {import('../lib.mjs').Session} t
 */
export async function grab(t, w = 400, h = 400, dy = 0) {
  await t.call('render')
  const vp = t.page.viewportSize()
  const buf = await t.page.screenshot({
    clip: { x: Math.round((vp.width - w) / 2), y: Math.round((vp.height - h) / 2 + dy), width: w, height: h },
  })
  return buf.toString('base64')
}

/**
 * 把一组图拼成网格存盘。
 * @param {import('../lib.mjs').Session} t
 * @param {string} name
 * @param {{ img: string, label?: string }[]} cells
 * @param {number} cols
 */
export async function sheet(t, name, cells, cols, cellW = 400) {
  const page = await t.page.context().newPage()
  const rows = Math.ceil(cells.length / cols)
  const html = `<html><body style="margin:0;background:#222;display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:2px;width:${cols * (cellW + 2)}px">
${cells
  .map(
    (c) =>
      `<div style="position:relative;line-height:0"><img style="width:${cellW}px" src="data:image/png;base64,${c.img}"><span style="position:absolute;left:4px;top:4px;font:12px/1.2 monospace;color:#000;background:rgba(255,255,255,.6);padding:1px 4px">${c.label ?? ''}</span></div>`,
  )
  .join('\n')}
</body></html>`
  await page.setViewportSize({ width: cols * (cellW + 2), height: 100 })
  await page.setContent(html)
  await page.waitForTimeout(50)
  const path = resolve(SHOT_DIR, `${name}.png`)
  mkdirSync(dirname(path), { recursive: true })
  const buf = await page.screenshot({ fullPage: true })
  writeFileSync(path, buf)
  await page.close()
  console.log(`sheet ${path} (${cols}×${rows})`)
  return path
}

/**
 * 绕着旅人摆自由相机：az 方位角（0 = 正背后看，π = 正面），el 仰角，dist 距离，看向离脚 lookY 高处。
 * @param {import('../lib.mjs').Session} t
 */
export async function orbit(t, az, el, dist, lookY = 0.85, fov = 30) {
  await t.eval(`
    const s = game.player.state
    const yaw = s.yaw + ${az}
    const cp = Math.cos(${el})
    const tx = s.position.x, ty = s.position.y + ${lookY}, tz = s.position.z
    lb.freeCam([tx + Math.sin(yaw) * cp * ${dist}, ty + Math.sin(${el}) * ${dist}, tz + Math.cos(yaw) * cp * ${dist}], [tx, ty, tz], ${fov})
    game.player.rig.update(0)
  `)
}

/**
 * 同 orbit，但方位角按世界坐标给（不跟着旅人的朝向转），转身、攀爬时用。
 * @param {import('../lib.mjs').Session} t
 */
export async function orbitWorld(t, az, el, dist, lookY = 0.85, fov = 30) {
  await t.eval(`
    const s = game.player.state
    const cp = Math.cos(${el})
    const tx = s.position.x, ty = s.position.y + ${lookY}, tz = s.position.z
    lb.freeCam([tx + Math.sin(${az}) * cp * ${dist}, ty + Math.sin(${el}) * ${dist}, tz + Math.cos(${az}) * cp * ${dist}], [tx, ty, tz], ${fov})
    game.player.rig.update(0)
  `)
}

/** 游戏里的跟随相机视角（52° 视野），距离 dist */
export async function gameCam(t, yaw, pitch, dist) {
  await t.eval(`
    const s = game.player.state
    const cp = Math.cos(${pitch})
    const tx = s.position.x, ty = s.position.y + 1.45, tz = s.position.z
    lb.freeCam([tx + Math.sin(${yaw}) * cp * ${dist}, ty - Math.sin(${pitch}) * ${dist}, tz + Math.cos(${yaw}) * cp * ${dist}], [tx, ty, tz], 52)
    game.player.rig.update(0)
  `)
}

/** 冻结控制器，把旅人摆到舞台上站好 */
export async function stage(t, extra = '', at = STAGE) {
  await t.eval(`
    lb.freeze(true)
    const s = game.player.state
    const y = game.world.heightAt(${at.x}, ${at.z})
    s.position.set(${at.x}, y, ${at.z})
    s.velocity.set(0, 0, 0)
    s.yaw = 0; s.move = 'ground'; s.grounded = true; s.speed = 0; s.gait = 0
    s.sprinting = false; s.exhausted = false; s.glide = 0; s.mantle = 0; s.landing = 0
    s.turnRate = 0; s.waterDepth = 0; s.airTime = 0; s.stateTime = 0
    s.stamina = s.staminaMax
    s.groundNormal.set(0, 1, 0)
    s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0)
    ${extra}
  `)
}

/**
 * 在页面里一步步推进（每步 1/60 秒）：每步之前执行 body（可用 s = 状态、dt、T = 已过秒数、game、lb、
 * 以及跨调用保存的 mem 对象），不渲染，最后由 grab() 渲染。
 * @param {import('../lib.mjs').Session} t
 */
export async function drive(t, seconds, body) {
  await t.eval(`
    const s = game.player.state
    const mem = (window.__avMem ??= {})
    const n = Math.max(1, Math.round(${seconds} * 60))
    const dt = 1 / 60
    for (let i = 0; i < n; i++) {
      const T = (mem.T ??= 0)
      ${body}
      mem.T += dt
      game.step(dt)
    }
  `)
}

/** 清掉 drive 的跨调用记忆 */
export async function resetMem(t) {
  await t.eval(`window.__avMem = {}`)
}

/** 状态改名时补发 player:state 事件（真正的控制器会发；摆姿势时得自己发） */
export const SET_MOVE = `
  const setMove = (to) => { if (s.move !== to) { const from = s.move; s.move = to; s.stateTime = 0; game.events.emit('player:state', { from, to }) } }
`
