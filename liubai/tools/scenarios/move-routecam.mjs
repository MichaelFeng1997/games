// 真实山谷里的镜头：沿着设计好的路线（用 move-routes 的机器人走），在要紧的时刻拍一张，排成联系表
// .shots/move-routecam.png。看的是：爬崖时看不看得见下一处歇脚，翻上崖沿，峰顶南沿，从峰顶滑下，游泳，
// 窄溪谷里走，瀑布底下（抬头），背靠高墙，滑坡，窄 V 形沟。同时逐帧量镜头的健康度（离表面、视线遮挡、离地），
// 并断言：每条路线镜头不穿、不被挡；峰顶站定会低头看谷；抬头时镜头贴地滑而不是缩到后脑勺；背靠崖不俯拍。
//
//   node tools/play.mjs tools/scenarios/move-routecam.mjs --size 960x600 [--only a,b]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { BOT, open, r2 } from './move-lib.mjs'
import { ANALYSE_JS } from './world-lib.mjs'

export default async function (t, args) {
  await open(t, 't=0.36&pig=all&noui=1')
  await t.eval(ANALYSE_JS + '; return true')
  await t.eval(BOT)
  // 镜头会把挡在它和旅人之间的细东西（亭柱、树干、檐角）按点阵淡掉，而不是为了躲它扑到背上。
  // 这样的遮挡不算挡：镜头报告正在淡（rig.fading() > 0.5），且遮挡点落在淡出的那一段里
  // （离胸口 ≥ 0.55 米、离镜头 ≥ 0.2 米，与材质里 lbCamCut 的锥形一致）。规则同 camera-tight.mjs。
  await t.eval(`
    const mv = window.__mv, raw = mv.camCheck
    mv.camCheck = () => {
      const c = raw()
      const rig = game.player.rig
      if (c.clear < 0.98 && rig.fading && rig.fading() > 0.5) {
        const p = game.player.state.position, cam = game.camera.position
        const o = new p.constructor(p.x, p.y + 1.2, p.z)
        const hit = o.clone().lerp(cam, c.clear)
        if (hit.distanceTo(o) >= 0.55 && hit.distanceTo(cam) >= 0.2) c.clear = 1
      }
      return c
    }
    return true
  `)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const start = (x, z, yaw, st = 100, y) =>
    t.eval(`
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      const s = game.player.state
      s.staminaMax = ${st}; s.stamina = ${st}; s.exhausted = false
      lb.teleport(${x}, ${z}, ${y === undefined ? 'undefined' : y}, ${yaw}); lb.setCam(${yaw})
      window.__mv.run(0.6, 60)
      return true
    `)
  const cams = []
  // 镜头此刻的视线俯仰（正 = 朝上看）和离轴心的距离
  const VIEW = `(() => { const c = game.camera, e = new c.rotation.constructor().setFromQuaternion(c.quaternion, 'YXZ'); return { view: e.x, dist: window.__mv.camCheck().dist } })()`
  const note = (label, r) => {
    const c = r.cam
    t.expect(c.minNear > 0.3 && c.minClear > 0.98 && c.minAbove > 0.3, `${label}：镜头离表面 ≥ ${r2(c.minNear)}，视线无遮挡（${r2(c.minClear)}），离地 ≥ ${r2(c.minAbove)}`)
    cams.push(`${label}: 离表面 ≥ ${r2(c.minNear)}，视线 ${r2(c.minClear)}，离地 ≥ ${r2(c.minAbove)}${c.bad.length ? '  ' + JSON.stringify(c.bad.slice(0, 3)) : ''}${r.stuck ? '  （卡住：' + r.stuck.why + '）' : ''}`)
  }

  // ── 1. 出生点：站着 ──
  if (want('spawn')) {
    await t.eval(`const sp = game.world.layout.spawn; lb.teleport(sp.pos.x, sp.pos.z, undefined, sp.yaw); lb.setCam(sp.yaw); window.__mv.run(1, 60); window.__mv.grab('出生点 站着'); return 1`)
  }

  // ── 2. 主峰东线第一段：滑坡、抓住、爬到一半、翻上歇脚处 ──
  if (want('east')) {
    const segs = await t.eval(`
      const A = window.__wa, g = game.world.layout.pigments.find((p) => p.id === 'gold').pos
      return A.route(100, g.x, g.z, 2, { block: (x, z) => z > -270 && z < -150 && x > -70 && x < 115 })
    `)
    const s0 = segs.find((sg) => Math.hypot(sg.from[0] - 164, sg.from[1] + 285) < 40)
    const s1 = segs[segs.indexOf(s0) + 1]
    await start(s0.from[0], s0.from[1], Math.atan2(-(s0.to[0] - s0.from[0]), -(s0.to[1] - s0.from[1])))
    const r = await t.eval(`
      const mv = window.__mv, y0 = game.player.state.position.y
      const done = {}
      const once = (k, label) => { if (!done[k]) { done[k] = 1; mv.grab(label) } }
      return mv.drive([{ to: ${JSON.stringify(s0.to)}, tol: 2, name: '东线第一段', maxT: 40 }, { to: ${JSON.stringify(s1.from)}, tol: 2, name: '到第二段起点' }, { to: ${JSON.stringify(s1.to)}, tol: 2, rest: true, name: '第二段', maxT: 40 }], {
        each: (S, L, i) => {
          if (S.move === 'slide') once('slide', '东线：起步滑坡')
          if (S.move === 'climb' && S.position.y > y0 + 3) once('c3', '东线第一段：爬了 3 米')
          if (S.move === 'climb' && S.position.y > y0 + 10) once('c10', '东线第一段：爬到一半（看得见上面吗）')
          if (S.move === 'mantle' && S.mantle > 0.45 && S.position.y > y0 + 12) once('m', '翻上歇脚处')
          if (L.name === '到第二段起点' && S.move === 'ground') once('top', '站在第一处歇脚')
          if (L.name === '第二段' && S.move === 'climb' && S.position.y > y0 + 24) once('c2', '第二段：爬到一半')
        } })
    `)
    note('东线', r)
  }

  // ── 3. 峰顶南沿：站着看全谷；然后朝湖心亭滑下去 ──
  if (want('summit')) {
    await start(55, -299, Math.PI, 200)
    const v0 = await t.eval(`return ${VIEW}`)
    const v1 = await t.eval(`window.__mv.run(1.5, 60); window.__mv.grab('峰顶南沿 站着'); window.__mv.run(3, 60); return ${VIEW}`)
    // 站在高处不动：镜头慢慢低下头，让山谷和湖进到画里（视线比刚站定时低，但地平线还在画面上部）
    t.expect(v1.view < v0.view - 0.1 && v1.view > -0.3, `峰顶南沿站定 4.5 秒：视线从 ${r2(v0.view)} 低到 ${r2(v1.view)}（看得见谷底，又没变成俯拍）`)
    const isl = await t.eval(`return game.world.layout.landmarks.find((m) => m.id === 'lake-pavilion').pos.toArray()`)
    await start(55, -299, Math.atan2(-(isl[0] - 55), -(isl[2] + 299)), 200)
    const r = await t.eval(`
      const mv = window.__mv
      const done = {}; let tOpen = -1
      const once = (k, label) => { if (!done[k]) { done[k] = 1; mv.grab(label) } }
      return mv.drive([{ to: ${JSON.stringify([isl[0], isl[2], isl[1]])}, tol: 5, glide: true, name: '峰顶 → 湖心亭', maxT: 90 }], {
        each: (S) => {
          if (S.move === 'air' && S.airTime > 0.15) once('jump', '峰顶起跳')
          if (S.move === 'glide' && tOpen < 0) tOpen = game.time
          if (tOpen > 0 && game.time - tOpen > 1.5) once('g1', '开伞 1.5 秒')
          if (tOpen > 0 && game.time - tOpen > 8) once('g8', '滑翔 8 秒')
          if (tOpen > 0 && game.time - tOpen > 20) once('g20', '滑翔 20 秒（俯冲）')
          if (S.move === 'ground' && tOpen > 0) once('land', '落在岛上')
        } })
    `)
    note('峰顶滑翔', r)
  }

  // ── 4. 游泳：沙洲 → 岛 ──
  if (want('swim')) {
    const isl = await t.eval(`return game.world.layout.landmarks.find((m) => m.id === 'lake-pavilion').pos.toArray()`)
    await start(-64, 82, Math.atan2(-(isl[0] + 64), -(isl[2] - 82)))
    const r = await t.eval(`
      const mv = window.__mv; const done = {}; let t0 = -1
      const once = (k, label) => { if (!done[k]) { done[k] = 1; mv.grab(label) } }
      return mv.drive([{ to: ${JSON.stringify([isl[0], isl[2]])}, tol: 3, name: '游', maxT: 40 }], { each: (S) => {
        if (S.move === 'swim' && t0 < 0) t0 = game.time
        if (t0 > 0 && game.time - t0 > 4) once('s4', '游泳')
        if (S.move === 'ground' && t0 > 0 && S.waterDepth > 0.2) once('out', '上岸蹚水')
      } })
    `)
    note('游泳', r)
  }

  // ── 5. 窄溪谷：溪桥 → 往上游走到潭边；瀑布底下 ──
  if (want('stream')) {
    await start(42, -114, Math.atan2(-(50 - 42), -(-160 + 114)))
    const r = await t.eval(`
      const mv = window.__mv; const done = {}
      const once = (k, label) => { if (!done[k]) { done[k] = 1; mv.grab(label) } }
      const p = mv.path(42, -114, 50, -162, { maxDepth: 0.4 })
      if (!p) return { legs: [], cam: { minNear: 0, minClear: 0, minAbove: 0, bad: [] }, stuck: { why: 'nopath' } }
      return mv.drive(p.map((q, i) => ({ to: q, tol: i === p.length - 1 ? 1.5 : 3, name: 'p' + i })), { each: (S) => {
        if (S.position.z < -130) once('v1', '溪谷里往上游走')
        if (S.position.z < -152) once('v2', '近潭')
      } })
    `)
    note('溪谷', r)
    await start(44, -168, Math.atan2(-(36 - 44), -(-182 + 168)))
    await t.eval(`const mv = window.__mv; mv.run(1.5, 60); mv.grab('瀑布底下（潭边）'); for (let i = 0; i < 10; i++) { lb.look(0, 0.07); mv.run(1/60, 60) } mv.run(0.2, 60); mv.grab('瀑布底下：抬头 0.4 秒'); mv.run(1.2, 60); mv.grab('瀑布底下：抬头 1.6 秒'); return 1`)
    const up = await t.eval(`return ${VIEW}`)
    // 抬头：镜头贴着地面滑而不是缩到后脑勺；视线确实朝上
    t.expect(up.view > 0.15 && up.dist > 2.5, `瀑布底下抬头：视线朝上 ${r2(up.view)} 弧度，镜头离轴心 ${r2(up.dist)} 米（不是贴在后脑勺）`)
    const open = await t.eval(`lb.teleport(46, -122, undefined, 0.16); lb.setCam(0.16); window.__mv.run(1, 60); for (let i = 0; i < 10; i++) { lb.look(0, 0.08); window.__mv.run(1/60, 60) } window.__mv.run(1, 60); window.__mv.grab('观瀑台 抬头'); return ${VIEW}`)
    t.expect(open.view > 0.4 && open.dist > 3, `开阔地上抬头：视线朝上 ${r2(open.view)} 弧度，镜头离轴心 ${r2(open.dist)} 米`)
  }

  // ── 6. 背靠高墙、滑坡 ──
  if (want('wall')) {
    // 青崖那段崖的崖脚：先找崖在哪个方向（周围 8 米一圈最高的方向），站在离崖脚两三米处、背对崖
    const w = await t.eval(`
      const W = game.world, x0 = -211, z0 = -228, h0 = W.heightAt(x0, z0)
      let best = null
      for (let i = 0; i < 32; i++) {
        const a = (i / 32) * Math.PI * 2, ux = Math.sin(a), uz = Math.cos(a)
        const h = W.heightAt(x0 + ux * 8, z0 + uz * 8) - h0
        if (!best || h > best.h) best = { ux, uz, h }
      }
      // 沿这个方向走到坡度开始变陡（高差 > 1.5 米）的地方，再退回 2.5 米
      let d = 0
      while (d < 20 && W.heightAt(x0 + best.ux * (d + 1), z0 + best.uz * (d + 1)) - W.heightAt(x0 + best.ux * d, z0 + best.uz * d) < 1.5) d += 0.5
      return { x: x0 + best.ux * (d - 2.5), z: z0 + best.uz * (d - 2.5), ux: best.ux, uz: best.uz, rise: best.h, d }
    `)
    // 面朝崖外（背对崖）：朝向 = 离开崖的方向
    await start(w.x, w.z, Math.atan2(w.ux, w.uz))
    const w0 = await t.eval(`const mv = window.__mv; mv.run(0.4, 60); mv.grab('背靠高崖（崖高 ${Math.round(w.rise)} 米）'); return ${VIEW}`)
    const w1 = await t.eval(`const mv = window.__mv; mv.run(4, 60); mv.grab('背靠高崖 4 秒不动'); return ${VIEW}`)
    // 背靠高崖：不变成俯拍；不动的话镜头转到敞亮的一侧、退开
    t.expect(w0.view > -0.45 && w1.dist > w0.dist + 1, `背靠高崖：视线 ${r2(w0.view)}（不是俯拍地面），站 4 秒后镜头从 ${r2(w0.dist)} 米退到 ${r2(w1.dist)} 米`)
    await t.eval(`const mv = window.__mv; for (let i = 0; i < 8; i++) { lb.look(0, 0.1); mv.run(1/60, 60) } mv.run(0.6, 60); mv.grab('背靠高崖：抬头'); return 1`)
    const sl = await t.eval(`return window.__mv.slope(50, 62, 8)`)
    if (sl) {
      await start(sl.x + sl.ux * 6, sl.z + sl.uz * 6, Math.atan2(sl.ux, sl.uz))
      await t.eval(`const mv = window.__mv; mv.run(0.5, 60); mv.grab('滑坡'); mv.run(0.6, 60); mv.grab('滑坡 1 秒'); return 1`)
    }
  }

  // ── 7. 窄 V 形沟：两侧 7 米外都高出 6–11 米（西北角 (-249, 216)，沟的走向西北—东南） ──
  if (want('gully')) {
    const ax = -Math.SQRT1_2, az = Math.SQRT1_2
    await start(-249 - ax * 6, 216 - az * 6, Math.atan2(-ax, -az))
    const g = await t.eval(`
      const mv = window.__mv
      // 逐帧记镜头健康度（和 move-camera 里的 camRun 一样）
      mv.camRun = (seconds) => {
        const out = []
        for (let i = 0; i < Math.round(seconds * 60); i++) { mv.run(1 / 60, 60); out.push(mv.camCheck()) }
        return out
      }
      mv.camSum = (tr) => ({ minAbove: Math.min(...tr.map((p) => p.above)), minClear: Math.min(...tr.map((p) => p.clear)), minNear: Math.min(...tr.map((p) => p.near)) })
      lb.move(0, 1); const tr = mv.camRun(2.5); mv.grab('V 形沟里往前走'); lb.move(0, 0)
      const a = mv.camRun(0.5); const v0 = ${VIEW}; mv.grab('V 形沟 停下')
      const b = mv.camRun(4); const v1 = ${VIEW}; mv.grab('V 形沟 站 4 秒')
      for (let i = 0; i < 30; i++) { lb.look(Math.PI / 30, 0); mv.run(1/60, 60) }
      const c = mv.camRun(0.8); mv.grab('V 形沟 转过身来')
      return { cam: mv.camSum(tr.concat(a, b, c)), v0, v1 }
    `)
    note('V 形沟', { cam: { minNear: g.cam.minNear, minClear: g.cam.minClear, minAbove: g.cam.minAbove, bad: g.cam.bad || [] } })
    t.expect(g.v0.view > -0.45 && g.v1.view > -0.45, `V 形沟：视线 ${r2(g.v0.view)} / ${r2(g.v1.view)}（不是俯拍沟底），镜头 ${r2(g.v0.dist)} → ${r2(g.v1.dist)} 米`)
  }

  const url = await t.eval(`return window.__mv.sheetData()`)
  if (url) {
    const file = resolve(SHOT_DIR, String(args.out || 'move-routecam') + '.png')
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'))
    console.log('saved ' + file)
  }
  for (const c of cams) console.log('  ' + c)
}
