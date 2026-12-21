// 地面手感：速度、起步与刹车、掉头、跳跃（高度、距离、小跳、土狼时间、缓冲）、台阶、楼梯、坡。
// 全部在试验台上量，数值与地形无关。
import { buildLab, LAB, near, open, place, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  await buildLab(t)
  const Y = LAB.y
  // 一条从南到北没有任何东西的跑道
  const LANE = -8

  // ── 走速、冲刺速度、起步时间 ──
  await place(t, LANE, 40, 0, -1)
  let r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1)
    const tr = mv.run(2.5, 120)
    const tTop = tr.find((p) => p.sp >= 5.2 * 0.95)
    const top = tr[tr.length - 1].sp
    // 松手刹车
    lb.move(0, 0)
    const z0 = tr[tr.length - 1].z
    const br = mv.run(1, 120)
    const stopI = br.findIndex((p) => p.sp < 0.05)
    return { top, tTop: tTop.t - tr[0].t, stopT: (stopI + 1) / 120, stopD: Math.abs(br[br.length - 1].z - z0), maxDv: Math.max(...tr.slice(1).map((p, i) => Math.abs(p.sp - tr[i].sp))) }
  `)
  near(t, r.top, 5.2, 0.03, '走速 (m/s)')
  t.expect(r.tTop > 0.08 && r.tTop < 0.22, `起步到 95% 走速：${r3(r.tTop)} 秒（要跟手但有分量：0.08–0.22）`)
  t.expect(r.stopT < 0.25 && r.stopD < 0.6, `松手刹停：${r3(r.stopT)} 秒 / ${r2(r.stopD)} 米`)
  t.expect(r.maxDv < 0.5, `加速过程没有单步突变：最大单步速度变化 ${r3(r.maxDv)} m/s`)

  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1); lb.hold('sprint', true)
    const tr = mv.run(3, 120)
    const top = tr[tr.length - 1].sp
    const tTop = tr.find((p) => p.sp >= 8.4 * 0.97)
    const st = tr[tr.length - 1].st
    lb.move(0, 0); lb.hold('sprint', false)
    const z0 = tr[tr.length - 1].z
    const br = mv.run(1.2, 120)
    return { top, tTop: tTop.t - tr[0].t, drain: (100 - st) / 3, stopD: Math.abs(br[br.length - 1].z - z0) }
  `)
  near(t, r.top, 8.4, 0.03, '冲刺速度 (m/s)')
  t.expect(r.tTop > 0.3 && r.tTop < 0.7, `起步到冲刺全速：${r3(r.tTop)} 秒（有蹬地加速的过程）`)
  near(t, r.drain, 10, 0.08, '冲刺耗气 (/s)')
  t.expect(r.stopD > 0.6 && r.stopD < 2.0, `冲刺刹停距离：${r2(r.stopD)} 米（带一点惯性）`)

  // ── 掉头 ──
  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1); mv.run(1, 120)
    lb.move(0, -1)
    const tr = mv.run(1, 120)
    const i = tr.findIndex((p) => p.vz > 5.2 * 0.9)
    return { t: (i + 1) / 120 }
  `)
  t.expect(r.t > 0.1 && r.t < 0.35, `全速掉头到反向 90% 走速：${r3(r.t)} 秒`)

  // ── 气力恢复 ──
  r = await t.eval(`
    const mv = window.__mv, s = game.player.state
    lb.move(0, 0); mv.run(0.5)
    s.stamina = 40
    lb.move(0, 1); lb.hold('sprint', true); mv.run(0.2); lb.hold('sprint', false); lb.move(0, 0)
    const a = s.stamina
    const tr = mv.run(3, 120)
    const i = tr.findIndex((p) => p.st > a + 0.01)
    const j = tr.findIndex((p) => p.st > a + 30)
    return { delay: (i + 1) / 120, rate: 30 / ((j - i) / 120) }
  `)
  near(t, r.delay, 0.8, 0.1, '停止消耗到开始回气 (s)')
  near(t, r.rate, 30, 0.05, '回气速度 (/s)')

  // ── 跳：高度、滞空、助跑跳距离 ──
  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.hold('jump', true)
    const tr = mv.run(1.2, 120)
    lb.hold('jump', false)
    const apex = Math.max(...tr.map((p) => p.y)) - ${Y}
    const air = tr.filter((p) => p.move === 'air').length / 120
    return { apex, air }
  `)
  near(t, r.apex, 1.4, 0.06, '原地跳顶点 (m)')
  t.expect(r.air > 0.55 && r.air < 0.8, `滞空 ${r3(r.air)} 秒`)

  for (const [label, sprint, lo, hi] of [
    ['走速助跑跳', false, 3.4, 4.6],
    ['冲刺助跑跳', true, 5.0, 7.0],
  ]) {
    await place(t, LANE, 40, 0, -1)
    r = await t.eval(`
      const mv = window.__mv
      lb.move(0, 1); lb.hold('sprint', ${sprint}); mv.run(1.2, 120)
      lb.hold('jump', true)
      const tr = mv.run(1.5, 120)
      lb.hold('jump', false); lb.hold('sprint', false); lb.move(0, 0)
      const a = tr.findIndex((p) => p.move === 'air'), b = tr.findIndex((p, i) => i > a && p.move === 'ground')
      return { d: Math.abs(tr[b].z - tr[Math.max(0, a - 1)].z) }
    `)
    t.expect(r.d >= lo && r.d <= hi, `${label}距离：${r2(r.d)} 米（设计值：助跑跳 ≈ 4 米）`)
  }

  // ── 小跳 ──
  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.hold('jump', true); const a = mv.run(4 / 120, 120); lb.hold('jump', false)
    const tr = a.concat(mv.run(1, 120))
    return { apex: Math.max(...tr.map((p) => p.y)) - ${Y} }
  `)
  t.expect(r.apex > 0.3 && r.apex < 0.85, `轻点跳键的小跳：${r2(r.apex)} 米`)

  // ── 土狼时间：走出平台边缘 0.08 秒后按跳仍然起跳；0.25 秒后就不行了 ──
  for (const [delay, should] of [
    [0.08, true],
    [0.25, false],
  ]) {
    await place(t, 0, 43.6, 0, 1)
    r = await t.eval(`
      const mv = window.__mv
      lb.move(0, 1)
      let tr = mv.run(1.5, 120)
      const off = tr.findIndex((p) => p.move === 'air')
      // 回到刚离地的那一刻重来：重新摆位，走到同一步再多等 delay 秒
      return { off }
    `)
    await place(t, 0, 43.6, 0, 1)
    r = await t.eval(`
      const mv = window.__mv
      lb.move(0, 1)
      mv.run(${r.off + 1} / 120, 120)
      mv.run(${delay}, 120)
      const y0 = game.player.state.position.y
      lb.hold('jump', true); const tr = mv.run(0.3, 120); lb.hold('jump', false); lb.move(0, 0)
      return { rose: Math.max(...tr.map((p) => p.y)) - y0 }
    `)
    t.expect(should ? r.rose > 0.5 : r.rose < 0.05, `走出边缘 ${delay} 秒后按跳：${should ? '仍能起跳' : '已经太迟'}（上升 ${r2(r.rose)} 米）`)
  }

  // ── 跳跃缓冲：落地前 0.1 秒按下，落地即跳 ──
  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.hold('jump', true); mv.run(0.1, 120); lb.hold('jump', false)
    let tr = []
    for (let i = 0; i < 200; i++) {
      const p = mv.run(1 / 120, 120)[0]; tr.push(p)
      if (p.vy < 0 && p.y - ${Y} < 0.42) break
    }
    const yPress = game.player.state.position.y - ${Y}
    lb.hold('jump', true)
    const after = mv.run(0.7, 120)
    lb.hold('jump', false)
    const landI = after.findIndex((p) => p.move === 'ground')
    const upI = after.findIndex((p, i) => i > landI && p.move === 'air')
    return { second: Math.max(...after.slice(Math.max(0, landI)).map((p) => p.y)) - ${Y}, yPress, groundFrames: upI - landI }
  `)
  t.expect(r.second > 1.2 && r.groundFrames <= 2, `离地 ${r2(r.yPress)} 米时提前按下的跳被记住，落地即起（着地 ${r.groundFrames} 步后再次腾空，升到 ${r2(r.second)} 米）`)

  // ── 单级台阶：0.2、0.38 直接迈上去；0.55 迈不上，顶一下之后撑上去 ──
  for (const s of LAB.steps) {
    await place(t, s.x, -6, 0, -1)
    r = await t.eval(`
      const mv = window.__mv
      const t0 = game.time
      lb.move(0, 1); const tr = mv.run(${s.h <= 0.42 ? 1.4 : 1.6}, 120); lb.move(0, 0)
      const last = tr[tr.length - 1]
      const touch = tr.findIndex((p) => p.z < -9.6), up = tr.findIndex((p) => p.move === 'ground' && p.y - ${Y} > ${s.h} - 0.02)
      return { y: last.y - ${Y}, z: last.z, air: tr.filter((p) => p.move !== 'ground').length, maxUp: Math.max(...tr.slice(1).map((p, i) => p.y - tr[i].y)), seq: mv.states(t0).join(' '), time: (up - touch) / 120 }
    `)
    if (s.h <= 0.42) {
      t.expect(Math.abs(r.y - s.h) < 0.02 && r.air === 0, `${s.h} 米台阶：迈上去了，全程贴地（末高 ${r2(r.y)}，单步最大抬升 ${r3(r.maxUp)} 米）`)
    } else {
      t.expect(Math.abs(r.y - s.h) < 0.02 && r.seq === 'ground>mantle mantle>ground', `${s.h} 米矮坎：迈不上，顶住 ${r2(r.time)} 秒后撑了上去（${r.seq}）`)
    }
  }

  // ── 楼梯：上、下都全程贴地，不弹跳 ──
  const st = LAB.stairs
  await place(t, st.x, st.z0 + 4, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    lb.move(0, 1); const up = mv.run(1.7, 120)
    const topY = up[up.length - 1].y - ${Y}
    lb.move(0, -1); const down = mv.run(1.9, 120)
    lb.move(0, 1); lb.hold('sprint', true); mv.run(1.15, 120)
    const sTopY = game.player.state.position.y - ${Y}
    lb.move(0, -1); const sdown = mv.run(1.6, 120); lb.hold('sprint', false); lb.move(0, 0)
    const cnt = (tr) => tr.filter((p) => p.move !== 'ground').length
    return { topY, upAir: cnt(up), downAir: cnt(down), sTopY, sprintDownAir: cnt(sdown), endY: sdown[sdown.length - 1].y - ${Y} }
  `)
  t.expect(Math.abs(r.topY - st.rise * st.n) < 0.03 && r.upAir === 0, `上楼梯：到顶 ${r2(r.topY)} 米，离地帧数 ${r.upAir}`)
  t.expect(r.downAir === 0, `走下楼梯：离地帧数 ${r.downAir}`)
  t.expect(r.sTopY > 1.7 && r.sprintDownAir === 0 && Math.abs(r.endY) < 0.02, `冲刺下楼梯（从 ${r2(r.sTopY)} 米）：离地帧数 ${r.sprintDownAir}`)

  // ── 斜板：30° 走得上（略慢），44° 走得上，50° 上不去（没有气力抓的时候就是被挡住）──
  for (const rp of LAB.ramps.filter((x) => x.deg <= 50)) {
    await place(t, rp.x, 13, 0, -1)
    r = await t.eval(`
      const mv = window.__mv, s = game.player.state
      const tired = ${rp.deg >= 46} ? () => { s.stamina = 0; s.exhausted = true } : null
      lb.move(0, 1); const tr = mv.run(${rp.deg >= 46 ? 1.5 : 2.2}, 120, tired); lb.move(0, 0)
      const last = tr[tr.length - 1]
      const mid = tr[Math.floor(tr.length * 0.8)]
      const rest = mv.run(1.0, 120, tired)
      const ys = rest.slice(60).map((p) => p.y), zs = rest.slice(60).map((p) => p.z)
      return { y: last.y - ${Y}, sp3: Math.hypot(mid.vx, mid.vy, mid.vz), move: last.move,
        jitter: Math.max(Math.max(...ys) - Math.min(...ys), Math.max(...zs) - Math.min(...zs)), states: mv.states().slice(-6) }
    `)
    if (rp.deg === 30) {
      t.expect(r.y > 3 && r.sp3 > 3.8 && r.sp3 < 4.6, `30° 斜板：走上去了，沿坡速度 ${r2(r.sp3)} m/s（比平地慢两成）`)
      t.expect(r.jitter < 0.001, `站在 30° 坡上不动：位置抖动 ${(r.jitter * 1000).toFixed(3)} 毫米`)
    } else if (rp.deg === 44) {
      t.expect(r.y > 3 && r.move === 'ground' && r.sp3 > 2.8 && r.sp3 < 3.7, `44° 斜板：走得上去（升高 ${r2(r.y)} 米），沿坡速度 ${r2(r.sp3)} m/s（慢四成，竖直分量接近攀爬速度）`)
      t.expect(r.jitter < 0.001, `站在 44° 坡上不动：位置抖动 ${(r.jitter * 1000).toFixed(3)} 毫米`)
    } else {
      t.expect(r.y < 0.3 && r.move === 'ground', `50° 斜板（没有气力）：被挡在坡脚（升高 ${r2(r.y)} 米，状态 ${r.move}）`)
    }
  }

  // ── 步态与脚步事件 ──
  await place(t, LANE, 40, 0, -1)
  r = await t.eval(`
    const mv = window.__mv
    mv.steps.length = 0
    lb.move(0, 1); mv.run(3, 120); lb.move(0, 0)
    const walk = mv.steps.length / 3
    mv.run(0.5); mv.steps.length = 0
    lb.move(0, 1); lb.hold('sprint', true); mv.run(1); mv.steps.length = 0; mv.run(3, 120); lb.hold('sprint', false); lb.move(0, 0)
    return { walk, sprint: mv.steps.length / 3, surface: mv.steps[0] && mv.steps[0].surface }
  `)
  t.expect(r.walk > 3.5 && r.walk < 5.5, `走路脚步频率：${r2(r.walk)} 步/秒`)
  t.expect(r.sprint > 4.5 && r.sprint < 6.5, `冲刺脚步频率：${r2(r.sprint)} 步/秒`)

  const flips = await t.eval(`return window.__mv.states()`)
  console.log('  状态切换共 ' + flips.length + ' 次')
}
