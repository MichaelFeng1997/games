// 世界边缘：走、冲刺、滑翔朝外，都在 playRadius 之外约 25 米内被渐渐劝回；出不去，也没有“撞墙”的那一下。
// 一块悬空的平台（不依赖地形）上量干净的速度曲线；再在真实地形上朝八个方向各跑一趟，确认谁都出不去。
import { open, r2, r3 } from './move-lib.mjs'

export default async function (t) {
  await open(t)
  const R = await t.eval(`return game.world.layout.playRadius`)
  // 平台：从 R-60 到 R+60，朝东；高 300 米
  const Y = 300
  await t.call('addTestBoxes', [{ pos: [R, Y - 1, 0], size: [140, 2, 60] }], false)

  const run = (label, setup, seconds = 14) =>
    t.eval(`
      const mv = window.__mv, s = game.player.state
      lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
      ${setup}
      const t0 = game.time
      const e0 = mv.edge.length
      lb.move(0, 1)
      const tr = mv.run(${seconds}, 120, (i) => { if (s.move === 'climb') lb.move(0, 0) })
      lb.move(0, 0); lb.hold('sprint', false)
      const r = tr.map((p) => Math.hypot(p.x, p.z))
      const maxR = Math.max(...r)
      // 朝外的径向速度：每步的变化（“撞墙”会表现为一个很大的单步变化）
      const vr = tr.map((p, i) => (p.vx * p.x + p.vz * p.z) / Math.max(1, r[i]))
      let dv = 0
      for (let i = 1; i < vr.length; i++) dv = Math.max(dv, Math.abs(vr[i] - vr[i - 1]))
      // 从越过 R 起，到径向速度降到 0 用了多久
      const i0 = r.findIndex((x) => x > ${R})
      const i1 = vr.findIndex((v, i) => i > i0 && v <= 0.05)
      const end = tr[tr.length - 1]
      const edges = mv.edge.slice(e0)
      let di = 0
      for (let i = 1; i < vr.length; i++) if (Math.abs(vr[i] - vr[i - 1]) >= dv) di = i
      return { at: [tr[di - 1], tr[di]].map((p) => p.move + ' y=' + p.y.toFixed(2) + ' vr=' + vr[tr.indexOf(p)].toFixed(2)).join(' → '), maxR, over: maxR - ${R}, dv, stopT: i0 >= 0 && i1 >= 0 ? (i1 - i0) / 120 : -1, endR: r[r.length - 1], endMove: end.move,
        edgeMax: edges.length ? Math.max(...edges) : 0, edgeN: edges.length, seq: mv.states(t0).join(' ') }
    `)

  let r = await run('走', `lb.teleport(${R - 40}, 0, ${Y + 0.05}, -Math.PI / 2); lb.setCam(-Math.PI / 2); mv.run(0.3)`)
  t.expect(r.over > 8 && r.over < 25, `朝外走：最远到界外 ${r2(r.over)} 米（带 25 米）`)
  t.expect(r.dv < 0.4, `走着被劝回：径向速度没有突变（单步最大 ${r3(r.dv)} m/s）`)
  t.expect(r.endR < R + 25 && r.edgeMax > 0.3, `一直推着也出不去：停在界外 ${r2(r.endR - R)} 米；edge:near 最大 ${r2(r.edgeMax)}，发了 ${r.edgeN} 次`)

  r = await run('冲刺', `lb.teleport(${R - 40}, 0, ${Y + 0.05}, -Math.PI / 2); lb.setCam(-Math.PI / 2); mv.run(0.3); lb.hold('sprint', true)`)
  t.expect(r.over > 8 && r.over < 25 && r.dv < 0.5, `朝外冲刺：最远到界外 ${r2(r.over)} 米，径向速度单步最大变化 ${r3(r.dv)} m/s`)

  // 滑翔：从平台上方 60 米、界内 30 米处朝外滑（平台挡在下面，最后落在平台上）
  r = await run(
    '滑翔',
    `lb.teleport(${R - 30}, 0, ${Y + 60}, -Math.PI / 2); lb.setCam(-Math.PI / 2); s.stamina = s.staminaMax
     mv.run(0.2, 120); lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)`,
    16,
  )
  t.expect(r.over < 25 && r.dv < 0.5, `朝外滑翔：最远到界外 ${r2(r.over)} 米，径向速度单步最大变化 ${r3(r.dv)} m/s（${r.seq}；${r.at}）`)

  // 冲刺 + 起跳 + 开伞，速度最快的组合
  r = await run(
    '冲刺跳伞',
    `lb.teleport(${R - 12}, 0, ${Y + 0.05}, -Math.PI / 2); lb.setCam(-Math.PI / 2); mv.run(0.2); lb.hold('sprint', true); lb.move(0, 1); mv.run(1.0, 120)
     lb.hold('jump', true); mv.run(0.3, 120); lb.hold('jump', false); mv.run(0.05, 120); lb.hold('jump', true); mv.run(2 / 120, 120); lb.hold('jump', false)`,
    10,
  )
  t.expect(r.over < 25, `冲刺起跳开伞朝外：最远到界外 ${r2(r.over)} 米`)

  // 真实地形：从界内 30 米处朝八个方向走（遇到墙就松手，遇到水就游）
  const res = []
  for (let a = 0; a < 8; a++) {
    const yaw = -Math.PI / 2 - (a * Math.PI) / 4
    const dx = -Math.sin(yaw)
    const dz = -Math.cos(yaw)
    r = await run(
      '地形',
      `const x = ${dx * (R - 30)}, z = ${dz * (R - 30)}; lb.teleport(x, z, undefined, ${yaw}); lb.setCam(${yaw}); mv.run(0.3); lb.hold('sprint', true)`,
      12,
    )
    res.push(r)
  }
  const worst = Math.max(...res.map((x) => x.over))
  t.expect(worst < 25, `地形上朝八个方向冲刺：最远到界外 ${r2(worst)} 米（${res.map((x) => r2(x.over)).join(' / ')}）`)
}
