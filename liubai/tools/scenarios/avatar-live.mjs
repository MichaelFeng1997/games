// 旅人：用真的控制器（不冻结）走、跑、冲刺、急转、急停、跑跳，从跟随相机看；
// 同时逐帧量每个关节在模型空间里一帧走了多远，抓“跳帧”（姿势突变）。
//   node tools/play.mjs tools/scenarios/avatar-live.mjs
// 产出 .shots/av-live.png；控制台打印每一段里关节单帧位移最大的几处。

import { grab, sheet } from './avatar-lib.mjs'

/** 在页面里推进 seconds 秒，逐帧记录关节位移，返回最大的那一帧 */
async function run(t, seconds, label) {
  const r = await t.eval(`
    const av = game.player.object.userData.avatar
    const sk = av.skel
    const n = Math.round(${seconds} * 60)
    const prev = (window.__avPrev ??= [])
    let worst = { d: 0, joint: -1, step: -1, move: '' }
    const p = new (game.player.state.position.constructor)()
    for (let i = 0; i < n; i++) {
      game.step(1 / 60)
      for (let j = 0; j < sk.joints.length; j++) {
        p.setFromMatrixPosition(sk.joints[j].matrixWorld)
        const q = prev[j]
        if (q) {
          const d = Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2])
          if (d > worst.d) worst = { d, joint: j, step: i, move: game.player.state.move }
          q[0] = p.x; q[1] = p.y; q[2] = p.z
        } else prev[j] = [p.x, p.y, p.z]
      }
    }
    const s = game.player.state
    return JSON.stringify({ worst, move: s.move, speed: +s.speed.toFixed(2), gait: +s.gait.toFixed(2) })
  `)
  const o = JSON.parse(r)
  console.log(`${label.padEnd(10)} 关节单帧最大位移 ${(o.worst.d * 100).toFixed(1)} cm（关节 ${o.worst.joint}，第 ${o.worst.step} 帧，${o.worst.move}） 状态 ${o.move} v=${o.speed}`)
  return o
}

export default async function (t) {
  await t.open('t=0.42&pig=all&pos=6,205&cam=0,-0.12,7')
  await t.advance(1)
  const cells = []
  const snap = async (label) => cells.push({ img: await grab(t, 520, 520, 40), label })

  const seq = [
    ['站', 0.6, () => t.call('move', 0, 0)],
    ['起步', 0.25, () => t.call('move', 0, 1)],
    ['走', 0.35, null],
    ['冲刺', 0.3, () => t.call('hold', 'sprint', true)],
    ['冲刺2', 0.35, null],
    ['右转', 0.3, () => t.call('move', 1, 0.2)],
    ['右转2', 0.3, null],
    ['急停', 0.15, async () => { await t.call('hold', 'sprint', false); await t.call('move', 0, 0) }],
    ['停稳', 0.35, null],
    ['再起步', 0.4, () => t.call('move', -0.3, 1)],
    ['跳', 0.15, () => t.call('hold', 'jump', true)],
    ['空中', 0.2, () => t.call('hold', 'jump', false)],
    ['空中2', 0.25, null],
    ['落地', 0.3, null],
    ['落地2', 0.3, null],
    ['停', 0.5, () => t.call('move', 0, 0)],
  ]
  let worst = 0
  for (const [label, sec, act] of seq) {
    if (act) await act()
    const o = await run(t, sec, label)
    worst = Math.max(worst, o.worst.d)
    await t.call('render')
    await snap(`${label} ${o.move} v${o.speed}`)
  }
  await sheet(t, 'av-live', cells, 8, 300)
  // 冲刺时手一帧能走 6–8 cm；超过 20 cm 基本就是跳帧了
  t.expect(worst < 0.2, `没有明显的跳帧（最大 ${(worst * 100).toFixed(1)} cm/帧）`)
}
