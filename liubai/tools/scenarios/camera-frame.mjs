// 构图：滑坡、高空滑翔。拍联系表 .shots/<out>.png（默认 camera-frame），并量：
//   · 滑坡：坡脚下的平地（滑下去要到的地方）在画面里，旅人不出画，视线不比 -0.8 更往下（不是从头顶看斗笠）。
//     50–62° 的陡坡上镜头只能在坡面之上：跟在后面又不钻进坡里，视线至少要往下 40° 上下，所以不要求 -0.15；
//   · 滑翔：离地 30 米以上时画面里天占多少（视线以上到地平线的比例，目标：天 ≤ 三分之一），旅人在画里。
//
//   node tools/play.mjs tools/scenarios/camera-frame.mjs --size 960x600 [--out name] [--only slide,glide]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { BOT, open, r2 } from './move-lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'

const VIEW = `
const mv = window.__mv
mv.view = () => {
  const c = game.camera, s = game.player.state, p = s.position
  const e = new c.rotation.constructor().setFromQuaternion(c.quaternion, 'YXZ')
  const ndc = new p.constructor(p.x, p.y + 0.9, p.z).project(c)
  // 地平线（视线水平方向）在画面里的高度：NDC y；天占画面的比例 ≈ (1 - y) / 2
  const halfV = c.fov * Math.PI / 360
  const hy = Math.tan(-e.x) / Math.tan(halfV)
  const W = game.world
  const hag = p.y - Math.max(W.heightAt(p.x, p.z), W.waterLevelAt(p.x, p.z))
  return { view: e.x, fov: c.fov, sky: Math.max(0, Math.min(1, (1 - hy) / 2)), bodyY: ndc.y, bodyX: ndc.x, hag, move: s.move }
}
return true
`

export default async function (t, args = {}) {
  await open(t, 't=0.36&pig=all&noui=1&weather=clear')
  await t.eval(ANALYSE_JS + '; return true')
  await t.eval(BOT)
  await t.eval(VIEW)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const start = (x, z, yaw, st = 100) =>
    t.eval(`
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      const s = game.player.state
      s.staminaMax = ${st}; s.stamina = ${st}; s.exhausted = false
      lb.teleport(${x}, ${z}, undefined, ${yaw}); lb.setCam(${yaw})
      window.__mv.run(0.6, 60)
      return true
    `)
  const lines = []

  if (want('slide')) {
    // 50–62° 的坡：站在坡上 6 米处、面朝坡下，往前推（会滑下去）
    const sl = await t.eval(`return window.__mv.slope(50, 62, 8)`)
    if (sl) {
      await start(sl.x + sl.ux * 6, sl.z + sl.uz * 6, Math.atan2(sl.ux, sl.uz))
      const v = await t.eval(`
        const mv = window.__mv, out = []
        lb.move(0, 0.6)
        // 坡脚：u 指向坡上（坡从 sl 往上 8 米），旅人从坡上 6 米处滑下来；坡脚下的平地取 sl 再往下 6 米
        const rx = ${sl.x} - ${sl.ux} * 6, rz = ${sl.z} - ${sl.uz} * 6
        const P = game.player.state.position.constructor
        for (const [dt, label] of [[0.5, '滑坡 0.5 秒'], [0.7, '滑坡 1.2 秒'], [0.9, '滑坡 2.1 秒']]) {
          mv.run(dt, 60); const v = mv.view()
          const r = new P(rx, game.world.heightAt(rx, rz) + 0.3, rz).project(game.camera)
          v.runX = r.x; v.runY = r.y; v.runOn = r.z < 1 && Math.abs(r.x) < 1 && Math.abs(r.y) < 1
          out.push(v); mv.grab(label + '  视线 ' + v.view.toFixed(2) + '  ' + v.move, 3, 480)
        }
        lb.move(0, 0)
        return out
      `)
      const sliding = v.filter((x) => x.move === 'slide')
      lines.push(`滑坡：${v.map((x) => `${x.move} 视线 ${r2(x.view)} 人 y ${r2(x.bodyY)}`).join(' | ')}`)
      if (sliding.length) {
        const last = sliding[sliding.length - 1]
        t.expect(last.runOn && last.view > -0.8 && Math.abs(last.bodyY) < 0.95, `滑坡：坡脚在画里（${r2(last.runX)}, ${r2(last.runY)}），视线 ${r2(last.view)}（> -0.8），人在画里（y ${r2(last.bodyY)}）`)
      }
    }
    // 东线起点的坡沿（先滑下去一段）
    await start(160.5, -284.5, 1.35)
    const e = await t.eval(`
      const mv = window.__mv, out = []
      lb.move(0, 1)
      for (let i = 0; i < 240; i++) { mv.run(1 / 60, 60); if (game.player.state.move === 'slide' && !out.length) { mv.run(0.4, 60); const v = mv.view(); out.push(v); mv.grab('东线起点 滑坡  视线 ' + v.view.toFixed(2), 3, 480) } }
      lb.move(0, 0)
      return out
    `)
    if (e.length) lines.push(`东线起点滑坡：视线 ${r2(e[0].view)}，人 y ${r2(e[0].bodyY)}`)
  }

  if (want('glide')) {
    const isl = await t.eval(`return game.world.layout.landmarks.find((m) => m.id === 'lake-pavilion').pos.toArray()`)
    await start(55, -299, Math.atan2(-(isl[0] - 55), -(isl[2] + 299)), 200)
    const g = await t.eval(`
      const mv = window.__mv, out = []
      let tOpen = -1
      const marks = [3, 9, 16]
      mv.drive([{ to: ${JSON.stringify([isl[0], isl[2], isl[1]])}, tol: 5, glide: true, name: 'glide', maxT: 40 }], {
        each: (S) => {
          if (S.move === 'glide' && tOpen < 0) tOpen = game.time
          if (tOpen > 0 && marks.length && game.time - tOpen > marks[0]) {
            const v = mv.view(); out.push(v)
            mv.grab('滑翔 ' + marks[0] + ' 秒  离地 ' + v.hag.toFixed(0) + ' 米  天 ' + Math.round(v.sky * 100) + '%  视角 ' + v.fov.toFixed(0) + '°', 3, 480)
            marks.shift()
          }
        } })
      return out
    `)
    lines.push(`滑翔：${g.map((x) => `离地 ${r2(x.hag)} 视线 ${r2(x.view)} 天 ${Math.round(x.sky * 100)}% 视角 ${r2(x.fov)} 人 y ${r2(x.bodyY)}`).join(' | ')}`)
    const high = g.filter((x) => x.hag > 30)
    for (const h of high) t.expect(h.sky < 0.36 && Math.abs(h.bodyY) < 0.95, `高空滑翔（离地 ${r2(h.hag)} 米）：天占 ${Math.round(h.sky * 100)}%（< 36%），人在画里（y ${r2(h.bodyY)}）`)
  }

  const url = await t.eval(`return window.__mv.sheetData()`)
  if (url) {
    const file = resolve(SHOT_DIR, String(args.out || 'camera-frame') + '.png')
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'))
    console.log('saved ' + file)
  }
  for (const l of lines) console.log('  ' + l)
}
