// 镜头在窄处：九曲桥下（蹚水、游泳）、湖心亭里（正中、贴着柱子）、亭顶上、窄沟、背靠高崖、松树底下。
// 每处站好，用鼠标一样的转动把镜头绕一圈（8 个方向，每个方向转 0.33 秒、停 1 秒），逐帧量：
//   离身体（脚上 0.35–1.5 米那一段轴线）多远、离斗笠中心多远、在不在斗笠里、胸口到镜头之间挡没挡、旅人在不在画里。
// 合格：离身体 ≥ 1.1 米；或者是一个清楚的越肩镜头（≥ 0.75 米、人偏在画面一侧、视线不挡）；任何时候都不在斗笠里。
// 被淡掉的小遮挡（柱子、树干）不算挡（镜头自己报告它在淡哪一段）。
// 出联系表 .shots/camera-tight.png（每处一行，8 个方向）。
//
//   node tools/play.mjs tools/scenarios/camera-tight.mjs --size 960x600 [--only bridgeWade,pavilion]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { BOT, open, r2 } from './move-lib.mjs'

const MEASURE = `
const mv = window.__mv, W = game.world, V3 = game.player.state.position.constructor
mv.tight = () => {
  const cam = game.camera, s = game.player.state, p = s.position, c = cam.position
  // 身体轴线：脚上 0.35 到 1.5 米
  const ay0 = p.y + 0.35, ay1 = p.y + 1.5
  const cy = Math.min(ay1, Math.max(ay0, c.y))
  const dAxis = Math.hypot(c.x - p.x, c.y - cy, c.z - p.z)
  const dHat = Math.hypot(c.x - p.x, c.y - (p.y + 1.52), c.z - p.z)
  const hor = Math.hypot(c.x - p.x, c.z - p.z)
  const inHat = hor < 0.46 && c.y > p.y + 1.25 && c.y < p.y + 1.8
  const chk = mv.camCheck()
  // 被镜头淡掉的那一段遮挡：遮挡点落在淡出的范围里就不算挡
  let clear = chk.clear
  let oy = 1.2
  // 胸口已经顶到了桥面、檐下（头顶 0.8 米内有东西）：人只露出腰以下，从腰上量看不看得见
  const q = game.player.rig.q
  if (q.raycast(p.x, p.y + 0.5, p.z, 0, 1, 0, 0.8, false)) {
    oy = 0.65
    const o = new V3(p.x, p.y + oy, p.z), d = new V3().subVectors(c, o), len = d.length()
    d.divideScalar(len)
    clear = q.raycast(o.x, o.y, o.z, d.x, d.y, d.z, len, false) ? q.hitDist / len : 1
  }
  const fade = game.player.rig.fading ? game.player.rig.fading() : 0
  if (clear < 0.98 && fade > 0.5) {
    const o = new V3(p.x, p.y + oy, p.z)
    const hit = o.clone().lerp(c, clear)
    const toCam = hit.distanceTo(c), toBody = hit.distanceTo(o)
    if (toBody > 0.3 && toCam > 0.2) clear = 1
  }
  const ndc = new V3(p.x, p.y + 1.0, p.z).project(cam)
  const inFrame = Math.abs(ndc.x) < 0.98 && Math.abs(ndc.y) < 0.98 && ndc.z < 1
  const ots = dAxis >= 0.75 && Math.abs(ndc.x) >= 0.18
  const ok = !inHat && dHat >= 0.75 && (dAxis >= 1.1 || ots) && clear >= 0.98 && inFrame && chk.near > 0.25
  const why = ok ? '' : [inHat ? 'hat' : '', dHat < 0.75 ? 'hat<0.75' : '', dAxis < 1.1 && !ots ? 'axis ' + dAxis.toFixed(2) : '', clear < 0.98 ? 'clear ' + clear.toFixed(2) : '', inFrame ? '' : 'out', chk.near <= 0.25 ? 'near ' + chk.near.toFixed(2) : ''].filter(Boolean).join(',')
  return { dAxis, dHat, inHat, clear, near: chk.near, ndcX: ndc.x, inFrame, ots, ok, fade, why }
}
mv.spin = (label, steps = 8) => {
  const per = []
  for (let k = 0; k < steps; k++) {
    const fr = []
    for (let i = 0; i < 20; i++) { lb.look((Math.PI * 2) / steps / 20, 0); game.step(1 / 60); game.input.virtual.lookX = 0; game.input.virtual.lookY = 0; fr.push(mv.tight()) }
    for (let i = 0; i < 60; i++) { game.step(1 / 60); fr.push(mv.tight()) }
    const last = fr[fr.length - 1]
    mv.grab(label + ' ' + (k + 1) + '/8  ' + last.dAxis.toFixed(2) + ' m' + (last.ok ? '' : ' ✗'), 8, 240)
    per.push({
      minAxis: Math.min(...fr.map((f) => f.dAxis)),
      minHat: Math.min(...fr.map((f) => f.dHat)),
      inHat: fr.filter((f) => f.inHat).length,
      bad: fr.filter((f) => !f.ok).length,
      endAxis: last.dAxis,
      minClear: Math.min(...fr.map((f) => f.clear)),
      lost: fr.filter((f) => !f.inFrame).length,
      faded: fr.filter((f) => f.fade > 0.5).length,
      why: fr.map((f, i) => f.ok ? '' : i + ':' + f.why).filter(Boolean).slice(0, 4).join(' | '),
    })
  }
  return per
}
return true
`

export default async function (t, args = {}) {
  await open(t, 't=0.4&pig=all&noui=1')
  await t.eval(MEASURE)
  await t.eval(BOT)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const results = []

  const place = async (x, z, y, yaw, settle = 1) =>
    t.eval(`
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      const s = game.player.state; s.stamina = s.staminaMax; s.exhausted = false
      lb.teleport(${x}, ${z}, ${y === undefined ? 'undefined' : y}, ${yaw}); lb.setCam(${yaw})
      window.__mv.run(${settle}, 60)
      const p = s.position
      return { x: p.x, y: p.y, z: p.z, move: s.move }
    `)

  /** 人从外面（八个方向 4 米外、露天的地方）游 / 走 4 秒，进不进得了这里（九曲桥加了“裙”以后，桥底下就进不去了） */
  const reachable = async (x, z, y) =>
    t.eval(`
      const s = game.player.state, mv = window.__mv
      let best = 99
      for (let k = 0; k < 8; k++) {
        const dx = Math.sin((k / 8) * Math.PI * 2), dz = Math.cos((k / 8) * Math.PI * 2)
        const sx = ${x} + dx * 4, sz = ${z} + dz * 4
        // 起点要在露天里（头顶 5 米内没有东西），不然就是从桥底下的另一头出发了
        const gy = Math.max(game.world.heightAt(sx, sz), game.world.waterLevelAt(sx, sz))
        if (game.player.rig.debugRay(sx, gy + 0.2, sz, 0, 1, 0, 5) < 5) continue
        lb.move(0, 0); lb.teleport(sx, sz, ${y === undefined ? 'undefined' : y}, Math.atan2(dx, dz)); lb.setCam(Math.atan2(dx, dz))
        mv.run(0.3, 60)
        for (let i = 0; i < 240; i++) {
          const p = s.position
          const ex = ${x} - p.x, ez = ${z} - p.z
          // 爬上桥面不算（高差要对得上）
          if (${y === undefined ? 'true' : `Math.abs(p.y - (${y})) < 0.7`}) best = Math.min(best, Math.hypot(ex, ez))
          if (best < 0.6) break
          mv.toInput(ex, ez, 1)
          game.step(1 / 60)
        }
        lb.move(0, 0)
        if (best < 0.6) break
      }
      return best
    `)

  const spot = async (key, label, x, z, y, yaw, info = false, reach = false) => {
    if (!want(key)) return
    if (reach) {
      const d = await reachable(x, z, y)
      if (d >= 0.6) {
        results.push(`${label}：从四面游过去都到不了（最近 ${r2(d)} 米；碰撞体已经把这里封了），跳过`)
        return
      }
    }
    const at = await place(x, z, y, yaw)
    const per = await t.eval(`return window.__mv.spin(${JSON.stringify(label)})`)
    const bad = per.reduce((a, p) => a + p.bad, 0)
    const hat = per.reduce((a, p) => a + p.inHat, 0)
    const minAxis = Math.min(...per.map((p) => p.minAxis))
    const minHat = Math.min(...per.map((p) => p.minHat))
    const lost = per.reduce((a, p) => a + p.lost, 0)
    const ends = per.map((p) => r2(p.endAxis)).join(' ')
    if (args.why) per.forEach((p, k) => p.why && results.push(`    ${label} ${k + 1}/8: ${p.why}`))
    results.push(`${label} @(${r2(at.x)},${r2(at.y)},${r2(at.z)}) ${at.move}: 不合格帧 ${bad}/640，斗笠里 ${hat}，离身体最近 ${r2(minAxis)}，离斗笠最近 ${r2(minHat)}，人出画 ${lost}，停稳后 [${ends}]`)
    if (info) results.push(`    （${label} 只记录、不判：旅人被碰撞体卡在不该到的地方，镜头怎么摆都只看得见半个人）`)
    else t.expect(hat === 0 && bad <= 12, `${label}：转一圈 640 帧里，不合格 ${bad} 帧（≤ 12），镜头进斗笠 ${hat} 帧（= 0），离身体最近 ${r2(minAxis)} 米`)
  }

  // 九曲桥：靠岛那一段桥面抬起来，桥下是浅水（蹚水，桥面在头顶 1.3–3 米）
  await spot('bridgeWade', '桥下蹚水', -17.7, 44.7, undefined, 1.6)
  // 九曲桥中段：桥面离水 0.75 米，底下是深水（游泳）
  await spot('bridgeSwim', '桥下游泳', 1.3, 36.6, -1.1, 0.9, false, true)
  // 湖心亭：正中；贴着一根柱子（亭心往柱子 1.2 米）
  await spot('pavilion', '亭中', -34, 50, 4.05, 0)
  await spot('pavilionPost', '亭柱旁', -33.4, 51.04, 4.05, 2.1)
  // 湖心亭顶上（峰顶滑下来落在亭顶上：人该从屋面滑下去，这里只保证镜头撑得住）
  await spot('roof', '亭顶上', -34.1, 48.7, 7.6, 2.9)
  // 爬到亭子额枋上、檐下的夹缝里（碰撞体的问题：夹缝比人矮，斗笠顶进了屋檐）。只记录不判
  await spot('lintel', '额枋上檐下', -33.87, 51.49, 6.55, 2.9, true)
  // 窄沟：两侧 2.5–3.5 米外都高出 9 米（峡口北边的石缝）
  await spot('gully', '窄沟', 253, 163, undefined, Math.atan2(-Math.cos((7 * Math.PI) / 8), -Math.sin((7 * Math.PI) / 8)))
  // 背靠主峰南壁（崖高百米）：离崖脚 0.6 米，面朝外
  if (want('wall')) {
    const w = await t.eval(`return window.__mv.wall(15, 55)`)
    await spot('wall', '背靠高崖', w.x - w.ux * 0.6, w.z - w.uz * 0.6, undefined, Math.atan2(w.ux, w.uz))
  }
  // 松树底下：卷首那棵松（干斜着探出去），站在干旁 0.8 米
  await spot('pine', '卷首松下', -8.5 + 0.8, 197.5 + 0.2, undefined, 0.5)
  // 湖心岛的松（亭子西边）
  await spot('pine2', '岛上松下', -40 + 0.7, 52.5 - 0.3, undefined, -1.2)

  const url = await t.eval(`return window.__mv.sheetData()`)
  if (url) {
    const file = resolve(SHOT_DIR, String(args.out || 'camera-tight') + '.png')
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'))
    console.log('saved ' + file)
  }
  for (const r of results) console.log('  ' + r)
}
