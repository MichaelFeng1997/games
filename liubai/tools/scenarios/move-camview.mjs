// 相机（二）：原地跳（地平线稳不稳）、上坡下坡、滑坡、高处落下、在高处的平地上转一圈。联系表 .shots/move-camview.png
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { open, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t, 't=0.4&pig=all')
  const spots = await t.eval(`const mv = window.__mv; return { flat: mv.flat(12, 8), s20: mv.slope(17, 25, 12), s55: mv.slope(50, 62, 8) }`)
  // ── 原地跳：镜头竖直方向跟多少 ──
  let r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const f = ${JSON.stringify(spots.flat)}
    lb.teleport(f.x, f.z, undefined, 0.6); lb.setCam(0.6); mv.run(0.5)
    mv.grab('平地站立', 3, 480)
    const cy0 = game.camera.position.y, py0 = s.position.y
    let cyMax = 0, pyMax = 0
    lb.hold('jump', true)
    for (let i = 0; i < 90; i++) { game.step(1 / 60); cyMax = Math.max(cyMax, game.camera.position.y - cy0); pyMax = Math.max(pyMax, s.position.y - py0); if (i === 20) mv.grab('原地跳到顶', 3, 480) }
    lb.hold('jump', false)
    mv.run(1)
    return { cyMax, pyMax }
  `)
  t.expect(r.cyMax < 0.45 * r.pyMax, `原地跳 ${r2(r.pyMax)} 米：镜头只跟起 ${r2(r.cyMax)} 米（地平线稳）`)

  // ── 上坡、下坡 ──
  if (spots.s20) {
    await t.eval(`
      const mv = window.__mv, s = game.player.state, c = ${JSON.stringify(spots.s20)}
      const yaw = Math.atan2(-c.ux, -c.uz)
      lb.teleport(c.x - c.ux * 2, c.z - c.uz * 2, undefined, yaw); lb.setCam(yaw); mv.run(0.3)
      lb.move(0, 1); mv.run(3); mv.grab('上 20° 坡 3 秒', 3, 480)
      lb.move(0, -1); mv.run(1.0); mv.grab('转身下坡 1 秒', 3, 480); mv.run(2.0); mv.grab('下坡 3 秒', 3, 480)
      lb.move(0, 0)
    `)
  }
  // ── 滑坡 ──
  if (spots.s55) {
    await t.eval(`
      const mv = window.__mv, s = game.player.state, c = ${JSON.stringify(spots.s55)}
      const x = c.x + c.ux * 6, z = c.z + c.uz * 6, yaw = Math.atan2(c.ux, c.uz)
      lb.teleport(x, z, game.world.heightAt(x, z) + 0.3, yaw); lb.setCam(yaw); mv.run(0.6); const rg = game.player.rig; const lab = () => ' d=' + rg.curDist.toFixed(1) + ' lift=' + rg.autoLift.toFixed(2) + ' p=' + rg.pitch.toFixed(2) + ' cam-y=' + (game.camera.position.y - s.position.y).toFixed(1)
      mv.grab('滑坡 0.6 秒 ' + s.move + lab(), 3, 480)
      mv.run(0.6); mv.grab('滑坡 1.2 秒 ' + s.move + lab(), 3, 480)
    `)
  }
  // ── 高处落下 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const f = ${JSON.stringify(spots.flat)}
    lb.teleport(f.x, f.z, f.y + 40, 2.2); lb.setCam(2.2);
    let land = -1
    for (let i = 0; i < 240; i++) { game.step(1 / 60); if (i === 60) mv.grab('从 40 米落下 1 秒', 3, 480); if (land < 0 && s.move === 'ground') { land = i; mv.grab('落地瞬间 landing=' + s.landing.toFixed(2), 3, 480) } }
    mv.grab('落地后 ' + ((240 - land) / 60).toFixed(1) + ' 秒', 3, 480)
    return { land }
  `)
  const data = await t.eval(`return window.__mv.sheetData()`)
  writeFileSync(resolve('.shots', 'move-camview.png'), Buffer.from(data.split(',')[1], 'base64'))
}
