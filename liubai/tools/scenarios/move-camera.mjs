// 相机：构图、跟随、自动帮忙、防穿、过场接管。出一张联系表（.shots/move-camera.png）用来看，
// 同时逐帧检查镜头没有钻进山里、胸口到镜头之间没有遮挡、地平线平稳。
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildLab, LAB, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t, args) {
  await open(t, 't=0.4&pig=all')
  await buildLab(t)
  // 逐帧检查：跑 seconds 秒，每帧记相机健康度；every 帧调用一次 each
  await t.eval(`
    const mv = window.__mv
    mv.camRun = (seconds, each) => {
      const out = []
      const n = Math.round(seconds * 60)
      for (let i = 0; i < n; i++) {
        if (each) each(i)
        game.step(1 / 60)
        game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
        const c = mv.camCheck()
        const e = new game.camera.rotation.constructor().setFromQuaternion(game.camera.quaternion, 'YXZ')
        out.push({ ...c, pitch: e.x, roll: e.z, cy: game.camera.position.y, move: game.player.state.move })
      }
      return out
    }
    mv.camSum = (tr) => ({
      minAbove: Math.min(...tr.map((p) => p.above)),
      minClear: Math.min(...tr.map((p) => p.clear)),
      minNear: Math.min(...tr.map((p) => p.near)),
      dPitch: Math.max(...tr.slice(1).map((p, i) => Math.abs(p.pitch - tr[i].pitch))),
      dDist: Math.max(...tr.slice(1).map((p, i) => Math.abs(p.dist - tr[i].dist))),
    })
  `)
  const report = (label, c) => {
    t.expect(c.minNear > 0.3 && c.minClear > 0.98 && c.minAbove > 0.3, `${label}：镜头离表面至少 ${r2(c.minNear)} 米，视线无遮挡（${r3(c.minClear)}），离地 ≥ ${r2(c.minAbove)} 米`)
    return c
  }

  // ── 出生点：站着、往前跑、侧向跑（镜头慢慢转到身后） ──
  let c = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const sp = game.world.layout.spawn
    lb.teleport(sp.pos.x, sp.pos.z, undefined, sp.yaw); lb.setCam(sp.yaw)
    mv.camRun(0.5); mv.grab('出生点 站立')
    lb.move(0, 1); const a = mv.camRun(3); mv.grab('向北跑 3 秒')
    lb.hold('sprint', true); const b = mv.camRun(2); mv.grab('冲刺 2 秒'); lb.hold('sprint', false)
    lb.move(1, 0); const c = mv.camRun(1.2); mv.grab('改向右（东）跑 1.2 秒')
    const d = mv.camRun(2.5); mv.grab('再跑 2.5 秒：镜头转到身后')
    lb.move(0, 0)
    return mv.camSum(a.concat(b, c, d))
  `)
  report('跑动', c)
  t.expect(c.dPitch < 0.01, `跑动时镜头俯仰平稳（单帧最大变化 ${r3(c.dPitch)} 弧度）`)

  // ── 地形上的山崖：走过去抓住、爬 ──
  const cliff = await t.eval(`return window.__mv.cliff(22, 55)`)
  if (cliff) {
    c = await t.eval(`
      const mv = window.__mv, s = game.player.state
      const x = ${cliff.x - cliff.ux * 4}, z = ${cliff.z - cliff.uz * 4}, yaw = Math.atan2(${-cliff.ux}, ${-cliff.uz})
      lb.teleport(x, z, undefined, yaw); lb.setCam(yaw); mv.camRun(0.3)
      lb.move(0, 1)
      const a = mv.camRun(1.0); mv.grab('走向山崖 → ' + s.move)
      const b = mv.camRun(0.5); mv.grab('抓住 0.5 秒')
      const c = mv.camRun(2.5); mv.grab('爬 3 秒')
      lb.move(1, 0); const d = mv.camRun(1.5); mv.grab('横爬')
      lb.move(0, 0); const e = mv.camRun(1.5); mv.grab('挂着')
      lb.hold('drop', true); mv.camRun(2 / 60); lb.hold('drop', false)
      const f = mv.camRun(1.5); mv.grab('松手落下 → ' + s.move)
      return mv.camSum(a.concat(b, c, d, e, f))
    `)
    report('山崖', c)
  }

  // ── 试验台：爬墙到顶翻上去；背靠墙站着（镜头被挤近）；悬挑下 ──
  await place(t, LAB.wall.x, LAB.wall.z + 3, 0, -1)
  c = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.teleport(${LAB.wall.x}, ${LAB.wall.z + 3}, ${LAB.y} + 0.05, 0); lb.setCam(0); mv.camRun(0.3)
    lb.move(0, 1)
    const a0 = mv.camRun(1.2); mv.grab('高墙：走过去抓住 → ' + s.move)
    const a1 = mv.camRun(2.5); mv.grab('高墙：爬 2.5 秒')
    lb.move(-1, 0); const a2 = mv.camRun(1.2); mv.grab('高墙：往左横爬')
    lb.move(0, 0); const a3 = mv.camRun(1.0)
    lb.hold('jump', true); mv.camRun(1 / 60); lb.hold('jump', false); const a4 = mv.camRun(0.25); mv.grab('高墙：往上飞跃中')
    // 传送到墙顶下 3 米继续往上
    lb.teleport(${LAB.wall.x}, ${LAB.wall.z + 0.6}, ${LAB.wall.top} - 3, 0); s.stamina = s.staminaMax
    lb.move(0, 1)
    const a = a0.concat(a1, a2, a3, a4, mv.camRun(0.6))
    let b = []
    for (let i = 0; i < 300 && s.move !== 'mantle'; i++) b.push(...mv.camRun(1 / 60))
    const m1 = mv.camRun(0.2); mv.grab('翻越中 mantle=' + s.mantle.toFixed(2))
    const m2 = mv.camRun(0.8); mv.grab('翻上墙顶 → ' + s.move)
    lb.move(0, 0)
    return mv.camSum(a.concat(b, m1, m2))
  `)
  report('翻越', c)

  // 背靠墙：人站在墙前 1 米，面朝外，镜头在人和墙之间
  c = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.teleport(${LAB.wall.x}, ${LAB.wall.z + 1.4}, ${LAB.y} + 0.05, Math.PI); lb.setCam(Math.PI)
    const a = mv.camRun(0.6); mv.grab('背靠高墙（镜头被挤近）')
    // 镜头绕过去（模拟鼠标转 180°）
    const b = mv.camRun(1.0, (i) => { if (i < 30) lb.look(Math.PI / 30, 0) })
    mv.grab('转镜头 180° 后')
    const c = mv.camRun(1.0, (i) => { if (i < 20) lb.look(0, -0.05) })
    mv.grab('镜头压低（仰视）')
    return mv.camSum(a.concat(b, c))
  `)
  report('靠墙', c)

  // ── 高处起跳开伞滑翔 ──
  const peak = await t.eval(`
    let best = null
    for (let z = -380; z <= 380; z += 10) for (let x = -380; x <= 380; x += 10) {
      if (Math.hypot(x, z) > 330) continue
      const h = game.world.heightAt(x, z)
      if (!best || h > best.h) best = { x, z, h }
    }
    return best
  `)
  c = await t.eval(`
    const mv = window.__mv, s = game.player.state
    // 从山顶朝谷地中心
    const yaw = Math.atan2(${peak.x}, ${peak.z})
    lb.teleport(${peak.x}, ${peak.z}, ${peak.h} + 25, yaw); lb.setCam(yaw); s.stamina = s.staminaMax
    mv.camRun(0.25)
    lb.hold('jump', true); mv.camRun(2 / 60); lb.hold('jump', false)
    lb.move(0, 1)
    const a = mv.camRun(0.5); mv.grab('开伞 0.5 秒 glide=' + s.glide.toFixed(2))
    const b = mv.camRun(3); mv.grab('滑翔 3.5 秒')
    lb.move(0.7, 0.7); const c = mv.camRun(2); mv.grab('滑翔转弯')
    lb.move(0, 1); lb.hold('sprint', true); const d = mv.camRun(1.5); mv.grab('俯冲'); lb.hold('sprint', false)
    lb.move(0, 0)
    return mv.camSum(a.concat(b, c, d))
  `)
  report('滑翔', c)

  // ── 游泳 ──
  const deep = await t.eval(`return window.__mv.water(3, 25)`)
  if (deep) {
    c = await t.eval(`
      const mv = window.__mv, s = game.player.state
      lb.teleport(${deep.x}, ${deep.z}, ${deep.level} - 1.1, 0.8); lb.setCam(0.8); s.stamina = s.staminaMax
      lb.move(0, 1); const a = mv.camRun(2.5); mv.grab('游泳')
      lb.move(0, 0)
      return mv.camSum(a)
    `)
    report('游泳', c)
  }

  // ── 过场接管：混入一个远景机位，再混回来 ──
  c = await t.eval(`
    const mv = window.__mv, s = game.player.state
    const sp = game.world.layout.spawn
    lb.teleport(sp.pos.x, sp.pos.z, undefined, sp.yaw); lb.setCam(sp.yaw); mv.camRun(0.5)
    const V3 = s.position.constructor
    const view = { pos: new V3(sp.pos.x + 30, sp.pos.y + 25, sp.pos.z + 40), target: new V3(0, 40, -150), fov: 40 }
    const p0 = game.camera.position.clone()
    game.player.rig.override(view, 1.5)
    const tr = []
    for (let i = 0; i < 150; i++) { game.step(1 / 60); tr.push(game.camera.position.clone()); if (i === 44) mv.grab('接管混入 0.75 秒') }
    mv.grab('接管完成')
    game.player.rig.override(null, 1.2)
    const tr2 = []
    for (let i = 0; i < 90; i++) { game.step(1 / 60); tr2.push(game.camera.position.clone()); if (i === 35) mv.grab('交还混合 0.6 秒') }
    mv.grab('交还完成')
    // 平滑：相邻两帧位移之差（≈ 加速度 × dt²）。五次缓动的理论峰值 = 5.77 × 距离 / 时长² × dt²
    const acc = (a) => { let m = 0; for (let i = 2; i < a.length; i++) m = Math.max(m, a[i].clone().sub(a[i - 1]).sub(a[i - 1].clone().sub(a[i - 2])).length()); return m }
    const lim1 = 5.77 * p0.distanceTo(view.pos) / 2.25 / 3600
    const lim2 = 5.77 * view.pos.distanceTo(tr2[tr2.length - 1]) / 1.44 / 3600
    // 起步：第一帧的位移应当很小（不是一下子跳过去）
    const first = tr[0].distanceTo(p0)
    return { r1: acc([p0, ...tr]) / lim1, r2: acc([tr[tr.length - 1], ...tr2]) / lim2, first }
  `)
  t.expect(c.r1 < 1.3 && c.r2 < 1.3 && c.first < 0.05, `过场接管与交还：镜头加速度不超过五次缓动的理论值（${r2(c.r1)} / ${r2(c.r2)} 倍），起步第一帧只动了 ${r3(c.first)} 米`)

  const data = await t.eval(`return window.__mv.sheetData()`)
  const out = resolve('.shots', String(args?.out || 'move-camera') + '.png')
  writeFileSync(out, Buffer.from(data.split(',')[1], 'base64'))
  console.log('联系表：' + out)
}
