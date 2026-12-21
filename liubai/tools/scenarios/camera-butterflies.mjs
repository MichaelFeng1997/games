// 蝴蝶不挡镜头：在卷首（晴天白昼）站一会儿、走一段、转一圈镜头，每帧看每只蝴蝶：
//   · 在画面上落在旅人身上（旅人的框四周再放宽 15%），又比旅人离镜头近——这时它必须已经淡掉（< 0.1）；
//   · 离镜头不到 2.5 米的，也必须淡掉。
// 另外拍一张图：.shots/<out>.png（默认 camera-butterflies）——出生点几个时刻、近处蝴蝶的特写。
//   node tools/play.mjs tools/scenarios/camera-butterflies.mjs --size 960x600 [--out name]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { open, r2 } from './move-lib.mjs'

const PAGE = `
const mv = window.__mv, S = game.player.state, V3 = S.position.constructor
const mesh = game.scene.getObjectByName('fx-life')
mv.flies = () => {
  const g = mesh.geometry.attributes
  const out = []
  for (let i = 0; i < g.aQ.count; i++) {
    if (Math.abs(g.aQ.getW(i) - 4) > 0.1) continue
    out.push({ p: new V3(g.aP.getX(i), g.aP.getY(i), g.aP.getZ(i)), a: g.aR.getX(i) })
  }
  return out
}
// 旅人在画面上的框（脚到笠顶、左右各 0.45 米），NDC
mv.box = () => {
  const cam = game.camera, p = S.position
  const R = new V3(1, 0, 0).applyQuaternion(cam.quaternion)
  let x0 = 9, x1 = -9, y0 = 9, y1 = -9
  for (const [sx, h] of [[-0.45, 0], [0.45, 0], [-0.45, 1.9], [0.45, 1.9]]) {
    const v = new V3(p.x + R.x * sx, p.y + h, p.z + R.z * sx).project(cam)
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y)
  }
  const ex = (x1 - x0) * 0.15, ey = (y1 - y0) * 0.15
  return { x0: x0 - ex, x1: x1 + ex, y0: y0 - ey, y1: y1 + ey }
}
mv.flyCheck = () => {
  const cam = game.camera, b = mv.box()
  const dMe = cam.position.distanceTo(new V3(S.position.x, S.position.y + 1, S.position.z))
  let cover = 0, near = 0, shown = 0, closest = 99
  for (const f of mv.flies()) {
    if (f.a < 0.02) continue
    const v = f.p.clone().project(cam)
    if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) continue
    if (f.a > 0.1) shown++
    const d = cam.position.distanceTo(f.p)
    closest = Math.min(closest, d)
    // 蝴蝶在画面上的半径（翅展约 0.34 米）
    const ry = 0.17 / (d * Math.tan((cam.fov * Math.PI) / 360)), rx = ry / cam.aspect
    if (f.a > 0.1 && v.x + rx > b.x0 && v.x - rx < b.x1 && v.y + ry > b.y0 && v.y - ry < b.y1 && d < dMe) cover++
    if (f.a > 0.1 && d < 2.5) near++
  }
  return { cover, near, shown, closest }
}
return true`

export default async function (t, args = {}) {
  const out = String(args.out || 'camera-butterflies')
  await open(t, 't=0.42&weather=clear&noui=1')
  await t.eval(PAGE)
  const sp = await t.eval(`const s = game.world.layout.spawn; return { x: s.pos.x, z: s.pos.z, yaw: s.yaw }`)
  await t.eval(`lb.teleport(${sp.x}, ${sp.z}, undefined, ${sp.yaw}); lb.setCam(${sp.yaw}); return 1`)
  // 蝴蝶要几秒才飞出来（晴天白昼淡入）
  await t.eval(`window.__mv.run(4, 60); window.__mv.grab('出生点 4 秒'); return 1`)
  // 特写：离镜头最近的一只，从 1.4 米外看（翅膀的样子）
  await t.eval(`
    const mv = window.__mv, cam = game.camera
    const fs = mv.flies().filter((f) => f.a > 0.3).sort((a, b) => a.p.distanceTo(cam.position) - b.p.distanceTo(cam.position))
    if (fs.length) {
      const f = fs[0].p, d = cam.position.clone().sub(f).setY(0).normalize()
      lb.freeCam([f.x + d.x * 1.4, f.y + 0.35, f.z + d.z * 1.4], [f.x, f.y, f.z], 40)
      mv.run(0.05, 60); mv.grab('特写：最近的一只（1.4 米）')
      lb.freeCam(null); mv.run(0.05, 60)
    }
    return 1`)
  const res = await t.eval(`
    const mv = window.__mv
    const acc = { frames: 0, cover: 0, near: 0, shown: 0, closest: 99, grabbed: 0 }
    const tick = (label) => {
      const c = mv.flyCheck()
      acc.frames++; acc.cover += c.cover ? 1 : 0; acc.near += c.near ? 1 : 0; acc.shown += c.shown ? 1 : 0
      acc.closest = Math.min(acc.closest, c.closest)
      if (c.shown && c.closest < 6 && acc.grabbed < 3 && acc.frames % 40 === 0) { acc.grabbed++; mv.grab(label + '（近处有蝶 ' + c.closest.toFixed(1) + ' 米）') }
    }
    // 站着，镜头慢慢转一圈
    for (let i = 0; i < 600; i++) { lb.look(Math.PI * 2 / 600, 0); game.step(1 / 60); tick('转镜头') }
    mv.grab('转完一圈')
    // 往前走 6 秒，再往左走 4 秒
    lb.move(0, 1); for (let i = 0; i < 360; i++) { game.step(1 / 60); tick('往前走') }
    lb.move(-1, 0.3); for (let i = 0; i < 240; i++) { game.step(1 / 60); tick('往左走') }
    // 回头朝镜头走（前方的蝴蝶这时就在镜头和人之间）
    lb.move(0, -1); for (let i = 0; i < 300; i++) { game.step(1 / 60); tick('朝镜头走') }
    lb.move(0, 0); for (let i = 0; i < 240; i++) { game.step(1 / 60); tick('站定') }
    mv.grab('站定')
    return acc
  `)
  t.expect(res.shown > res.frames * 0.3, `蝴蝶在画里（${res.shown}/${res.frames} 帧看得见，最近 ${r2(res.closest)} 米）`)
  t.expect(res.cover === 0, `蝴蝶挡在旅人身上（没淡掉）的帧：${res.cover}（= 0）`)
  t.expect(res.near === 0, `离镜头不到 2.5 米、没淡掉的帧：${res.near}（= 0）`)
  const url = await t.eval(`return window.__mv.sheetData()`)
  if (url) {
    const path = resolve(SHOT_DIR, `${out}.png`)
    writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'))
    console.log(`saved ${path}`)
  }
}
