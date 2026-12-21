// 旅人：状态之间的衔接。冻结控制器、由脚本扮演控制器，连着走一遍：
//   跑 → 撞上岩壁抓住 → 往上爬 → 纵身一跃 → 松手下落 → 撑伞 → 滑翔 → 落地收伞 → 走进水里游 → 上岸 → 滑坡 → 站住
// 每一帧量所有关节在模型空间里走了多远，每段报最大值（姿势突变 = 跳帧）；每段拍几张。
//   node tools/play.mjs tools/scenarios/avatar-transitions.mjs
// 产出 .shots/av-trans.png

import { gameCam, grab, resetMem, sheet, stage, SET_MOVE } from './avatar-lib.mjs'

/** 每段：名字、时长、每帧的脚本（可用 s、dt、T（段内秒数）、mem、game、setMove） */
const PHASES = [
  ['跑', 0.8, `setMove('ground'); s.grounded = true; run(5.2)`],
  ['抓壁', 0.5, `if (T === 0) game.events.emit('climb:grab', { pos: s.position.clone() }); setMove('climb'); s.grounded = false; s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0); s.velocity.set(0, 0, 0); s.speed = 0`],
  ['上爬', 0.9, `s.climbVel.set(0, 2.3); s.velocity.set(0, 2.3, 0); s.position.y += 2.3 * dt; s.gait += 2.3 * dt / 0.6`],
  ['横爬', 0.6, `s.climbVel.set(2.6, 0); s.velocity.set(2.6, 0, 0); s.position.x += 2.6 * dt; s.gait += 2.6 * dt / 0.6`],
  ['跃', 0.5, `if (T === 0) game.events.emit('climb:leap', { pos: s.position.clone() }); const vy = T < 0.32 ? 8 * Math.sin(T / 0.32 * Math.PI) : 0; s.climbVel.set(0, vy); s.velocity.set(0, vy, 0); s.position.y += vy * dt`],
  ['松手', 0.7, `setMove('air'); s.climbVel.set(0, 0); s.velocity.y -= 26 * dt; s.velocity.z = 2.5; s.airTime += dt; s.position.y += s.velocity.y * dt; s.position.z += s.velocity.z * dt`],
  ['撑伞', 0.6, `if (T === 0) game.events.emit('glide:open', {}); setMove('glide'); s.glide = Math.min(1, s.glide + dt / 0.3); s.velocity.y += (-1.6 - s.velocity.y) * Math.min(1, dt * 5); s.velocity.z += (-9 - s.velocity.z) * Math.min(1, dt * 2.5); s.speed = Math.hypot(s.velocity.x, s.velocity.z); s.position.addScaledVector(s.velocity, dt)`],
  ['滑翔', 1.0, `s.turnRate = 0.8; s.yaw += s.turnRate * dt; s.velocity.set(-Math.sin(s.yaw) * 10, -1.6, -Math.cos(s.yaw) * 10); s.speed = 10; s.position.addScaledVector(s.velocity, dt)`],
  ['落地', 0.7, `if (T === 0) { const y = game.world.heightAt(s.position.x, s.position.z); s.position.y = y; s.landing = 0.25; game.events.emit('player:land', { pos: s.position.clone(), speed: 3, surface: 'grass' }); game.events.emit('glide:close', {}) }
     setMove('ground'); s.grounded = true; s.glide = 0; s.turnRate = 0; s.landing = Math.max(0, s.landing - dt * 3); s.airTime = 0; run(Math.max(0, 8 - T * 6))`],
  ['入水', 1.0, `if (T === 0) { mem.lake = true; s.position.set(0, -1.15, 100); s.yaw = 0; game.events.emit('water:enter', { pos: new s.position.constructor(0, 0, 100), speed: 3 }) }
     setMove('swim'); s.grounded = false; s.waterDepth = 1.15; s.velocity.set(0, 0, -3); s.speed = 3; s.position.z -= 3 * dt; s.gait += 3 * dt / 2.2`],
  ['上岸', 1.6, `const h = game.world.heightAt(s.position.x, s.position.z); s.yaw = Math.PI; const deep = -h > 1.0
     if (deep) { setMove('swim'); s.waterDepth = 1.15; s.position.y = -1.15; s.gait += 3 * dt / 2.2 } else { setMove('ground'); s.grounded = true; s.waterDepth = Math.max(0, -h); s.position.y = h; s.gait += 2.6 * dt / 1.33 }
     s.velocity.set(0, 0, 2.6); s.speed = 2.6; s.position.z += 2.6 * dt`],
  ['滑坡', 0.8, `setMove('slide'); s.groundNormal.set(0, 0.6, -0.8); s.velocity.set(0, -4, 3); s.speed = 3; s.position.z += 3 * dt; s.position.y = game.world.heightAt(s.position.x, s.position.z)`],
  ['站住', 0.8, `setMove('ground'); s.groundNormal.set(0, 1, 0); s.velocity.set(0, 0, 0); s.speed = 0; s.position.y = game.world.heightAt(s.position.x, s.position.z)`],
]

export default async function (t, args) {
  // --trace 名字：把这一段每帧各关节位移最大的那个打印出来（查跳帧用）
  const trace = args.trace ? String(args.trace) : ''
  await t.open('t=0.42&pig=all')
  await stage(t)
  await resetMem(t)
  const cells = []
  let worst = 0
  for (const [name, dur, body] of PHASES) {
    const r = await t.eval(`
      const av = game.player.object.userData.avatar
      const sk = av.skel
      const s = game.player.state
      const mem = (window.__avMem ??= {})
      ${SET_MOVE}
      const run = (v) => { s.velocity.set(-Math.sin(s.yaw) * v, 0, -Math.cos(s.yaw) * v); s.speed = v; s.position.x += s.velocity.x * dt; s.position.z += s.velocity.z * dt; s.position.y = game.world.heightAt(s.position.x, s.position.z); s.gait += v * dt / (0.55 + 0.3 * v) }
      const prev = (window.__avPrev ??= [])
      const P = new s.position.constructor()
      const n = Math.round(${dur} * 60)
      const dt = 1 / 60
      let worst = { d: 0, j: -1, f: -1 }
      const log = []
      for (let i = 0; i < n; i++) {
        let fw = { d: 0, j: -1 }
        const T = i * dt
        ${body}
        s.stateTime += dt
        game.step(dt)
        // 关节的 matrixWorld 本来就在模型空间（骨架是单独的一棵树），量出来的就是姿势本身的变化
        for (let j = 0; j < sk.joints.length; j++) {
          P.setFromMatrixPosition(sk.joints[j].matrixWorld)
          const q = prev[j]
          if (q) {
            const d = Math.hypot(P.x - q[0], P.y - q[1], P.z - q[2])
            if (d > worst.d) worst = { d, j, f: i }
            if (d > fw.d) fw = { d, j }
            q[0] = P.x; q[1] = P.y; q[2] = P.z
          } else prev[j] = [P.x, P.y, P.z]
        }
        if (${JSON.stringify(trace === name)}) log.push(i + ':' + fw.j + '=' + (fw.d * 100).toFixed(1) + ' w=' + Array.from(av.anim.w).map((x) => x.toFixed(2)).join(','))
      }
      worst.log = log
      return JSON.stringify(worst)
    `)
    const w = JSON.parse(r)
    worst = Math.max(worst, w.d)
    console.log(`${name.padEnd(4, '　')} 关节单帧最大位移 ${(w.d * 100).toFixed(1).padStart(5)} cm（关节 ${w.j}，段内第 ${w.f} 帧）`)
    if (w.log.length) console.log(w.log.join('\n'))
    await gameCam(t, 0.5, -0.14, 6)
    cells.push({ img: await grab(t, 560, 560, 30), label: `${name}（末）` })
  }
  await sheet(t, 'av-trans', cells, 7, 300)
  t.expect(worst < 0.2, `衔接处没有跳帧（最大 ${(worst * 100).toFixed(1)} cm/帧）`)
}
