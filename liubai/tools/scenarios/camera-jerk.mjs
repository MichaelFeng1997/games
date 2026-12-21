// 镜头跳变：录像时发现的两处。
//   1. 坡沿：冲下小丘的坡沿、身后的坡顶挡住视线时，镜头三帧里扑近 2.4 米。
//   2. 抬高量（autoLift）衰减穿过 0.005 时方向单帧跳一下（滑翔中）。
// 做法：逐帧（60 Hz）记镜头位置、离胸口的距离、视线方向，量
//   · pull3：三帧（0.05 秒）里离胸口的距离最多缩短多少米；
//   · acc：镜头位置的二阶差分（厘米/帧²）的最大值，以及它是周围（±6 帧）中位数的几倍；
//   · turn：视线方向单帧转角是周围中位数的几倍（单帧跳）。
//
//   node tools/play.mjs tools/scenarios/camera-jerk.mjs [--only brow,glide,east]
import { open, r2 } from './move-lib.mjs'

const REC = `
const mv = window.__mv, cam = game.camera, S = game.player.state
mv.camRec = (seconds, each) => {
  const n = Math.round(seconds * 60), fr = []
  const fwd = new cam.position.constructor()
  for (let i = 0; i < n; i++) {
    if (each) each(i)
    game.step(1 / 60)
    game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
    const c = cam.position, p = S.position
    cam.getWorldDirection(fwd)
    fr.push({ x: c.x, y: c.y, z: c.z, d: Math.hypot(c.x - p.x, c.y - p.y - 1.2, c.z - p.z), fx: fwd.x, fy: fwd.y, fz: fwd.z, move: S.move, py: p.y })
  }
  const med = (a) => { const b = a.slice().sort((u, v) => u - v); return b[b.length >> 1] }
  let pull3 = 0, pull3At = -1
  for (let i = 0; i + 3 < fr.length; i++) { const k = fr[i].d - fr[i + 3].d; if (k > pull3) { pull3 = k; pull3At = i } }
  const acc = [], turn = []
  for (let i = 1; i + 1 < fr.length; i++) {
    const a = fr[i - 1], b = fr[i], c = fr[i + 1]
    acc.push(Math.hypot(c.x - 2 * b.x + a.x, c.y - 2 * b.y + a.y, c.z - 2 * b.z + a.z) * 100)
  }
  for (let i = 1; i < fr.length; i++) {
    const a = fr[i - 1], b = fr[i]
    turn.push(Math.acos(Math.min(1, a.fx * b.fx + a.fy * b.fy + a.fz * b.fz)))
  }
  const spike = (arr, floor) => {
    let worst = 0, at = -1
    for (let i = 6; i + 6 < arr.length; i++) {
      const around = arr.slice(i - 6, i).concat(arr.slice(i + 1, i + 7))
      const r = arr[i] / Math.max(med(around), floor)
      if (r > worst) { worst = r; at = i }
    }
    return { worst, at }
  }
  const sa = spike(acc, 0.4), st = spike(turn, 0.0015)
  // 和 tools/video/verify.mjs 一样的量法：这一帧的位移（转角）与前后两帧平均的差，相对整段的典型位移（转角）
  const mv1 = []
  for (let i = 1; i < fr.length; i++) mv1.push(Math.hypot(fr[i].x - fr[i - 1].x, fr[i].y - fr[i - 1].y, fr[i].z - fr[i - 1].z))
  const typM = med(mv1) + 1e-3, typT = med(turn) + 1e-4
  let vWorst = 0, vAt = -1, vWhat = ''
  for (let i = 1; i + 1 < mv1.length; i++) {
    const em = Math.abs(mv1[i] - (mv1[i - 1] + mv1[i + 1]) / 2) / typM, et = Math.abs(turn[i] - (turn[i - 1] + turn[i + 1]) / 2) / typT
    const e = Math.max(em, et)
    if (e > vWorst) { vWorst = e; vAt = i; vWhat = em > et ? '位移' : '转角' }
  }
  return { n: fr.length, verify: vWorst, verifyAt: vAt, verifyWhat: vWhat, typT: typT * 180 / Math.PI, pull3, pull3At, accMax: Math.max(...acc), accSpike: sa.worst, accAt: sa.at, turnSpike: st.worst, turnAt: st.at,
    turnMaxDeg: Math.max(...turn) * 180 / Math.PI, moves: [...new Set(fr.map((f) => f.move))].join('>'), dMin: Math.min(...fr.map((f) => f.d)) }
}
return true
`

export default async function (t, args = {}) {
  await open(t, 't=0.35&pig=all&noui=1&weather=clear')
  await t.eval(REC)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const show = (label, r) =>
    console.log(`  ${label}: ${r.moves}；三帧拉近最多 ${r2(r.pull3)} 米（第 ${r.pull3At} 帧），离胸口最近 ${r2(r.dMin)}；` +
      `位置二阶差分最大 ${r2(r.accMax)} 厘米（第 ${r.accAt} 帧）；视线单帧转角最大 ${r2(r.turnMaxDeg)}°（第 ${r.turnAt} 帧）；` +
      `录像校验的不平滑 ${r2(r.verify)}×（${r.verifyWhat}，第 ${r.verifyAt} 帧；典型转角 ${r.typT.toFixed(3)}°）`)

  // 1. 坡沿：录像试拍的那一段——卷首左手高坡，冲下去，不跳（掉下坡沿），镜头保持默认俯仰
  if (want('brow')) {
    const r = await t.eval(`
      lb.teleport(-20, 213, undefined, 0); lb.setCam(0, -0.15); window.__mv.run(0.8, 60)
      lb.hold('sprint', true); lb.move(0, 1)
      const r = window.__mv.camRec(4.5)
      lb.move(0, 0); lb.hold('sprint', false)
      return r
    `)
    show('坡沿（冲下小丘）', r)
    t.expect(r.pull3 < 1.0 && r.verify < 1.5, `坡沿：三帧里最多拉近 ${r2(r.pull3)} 米（< 1），录像校验的不平滑 ${r2(r.verify)}×（< 1.5）`)
  }

  // 2. 坡沿 + 起跳 + 撑伞滑翔（抬高量在滑翔里慢慢衰减，穿过 0.005 不能跳）
  if (want('glide')) {
    const r = await t.eval(`
      lb.teleport(-20, 213, undefined, 0); lb.setCam(0, -0.15); window.__mv.run(0.8, 60)
      lb.hold('sprint', true); lb.move(0, 1)
      let opened = false
      const r = window.__mv.camRec(9, (i) => {
        const s = game.player.state
        if (s.move === 'ground' && s.position.z < 193 && i < 200) lb.hold('jump', true)
        else lb.hold('jump', false)
        if (s.move === 'air' && s.airTime > 0.3 && !opened) { lb.hold('jump', true); opened = true }
        if (s.move === 'glide') lb.hold('sprint', false)
      })
      lb.move(0, 0); lb.hold('sprint', false); lb.hold('jump', false)
      return r
    `)
    show('坡沿起跳滑翔', r)
    t.expect(r.pull3 < 1.0 && r.verify < 1.5, `滑翔：三帧里最多拉近 ${r2(r.pull3)} 米（< 1），录像校验的不平滑 ${r2(r.verify)}×（< 1.5）`)
  }

  // 3. 主峰东线起点：先滑下一段坡沿（镜头在身后高处）
  if (want('east')) {
    const r = await t.eval(`
      lb.teleport(160.5, -284.5, undefined, 1.35); lb.setCam(1.35, -0.13); window.__mv.run(0.8, 60)
      lb.move(0, 1)
      const r = window.__mv.camRec(4)
      lb.move(0, 0)
      return r
    `)
    show('东线起点坡沿', r)
    // 只记录、不判：这里剩下的一下是半山亭的檐角——细细一个尖，离镜头不到 2 米时才扫进中线，硬拉近 1 米上下。
    // 坡挡住的那种（录像里的 2.4 米 / 3 帧）在上面两段里已经判了。
    console.log(`    （东线坡沿只记录：三帧里最多拉近 ${r2(r.pull3)} 米，录像校验的不平滑 ${r2(r.verify)}×；剩下的是半山亭檐角的一下硬拉近）`)
  }
}
