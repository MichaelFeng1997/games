// 旅人的健壮性：把 PlayerState 的每个字段随机塞进各种怪值（NaN、无穷、极大、负数、状态乱跳），
// 检查骨架、布料、伞、特效里没有一个数变成 NaN，之后恢复正常状态还能站好。
//   node tools/play.mjs tools/scenarios/avatar-fuzz.mjs

export default async function (t, args) {
  const seeds = args.seed ? [Number(args.seed)] : [99, 7, 31337]
  for (const sd of seeds) await one(t, sd)
}

async function one(t, sd) {
  await t.open('t=0.42&pig=all&pos=6,205')
  await t.advance(0.5)
  const r = await t.eval(`
    lb.freeze(true)
    const av = game.player.object.userData.avatar
    const s = game.player.state
    const moves = ['ground', 'air', 'climb', 'mantle', 'glide', 'swim', 'slide', 'still']
    let seed = ${sd}
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296 }
    const weird = () => {
      const r = rnd()
      if (r < 0.05) return NaN
      if (r < 0.08) return Infinity
      if (r < 0.1) return -Infinity
      if (r < 0.15) return (rnd() - 0.5) * 1e6
      if (r < 0.3) return 0
      return (rnd() - 0.5) * 30
    }
    const p0 = s.position.clone()
    const bad = []
    const check = (label) => {
      const groups = {
        joints: av.skel.joints.flatMap((j, k) => j.matrixWorld.elements.map((v) => (Number.isFinite(v) ? 0 : k + 1))),
        umbrella: av.umbrella.mesh.matrix.elements,
        cloth: Array.from(av.cloth.p),
        fx: Array.from(av.fx.mesh.geometry.getAttribute('position').array),
        uniforms: Object.values(av.bodyMat.uniforms).flatMap((u) => (typeof u.value === 'number' ? [u.value] : Array.isArray(u.value) ? u.value.flatMap((x) => (x && x.toArray ? x.toArray() : [])) : [])),
      }
      const msg = []
      for (const [k, arr] of Object.entries(groups)) {
        const n = k === 'joints' ? arr.filter((v) => v > 0).length : arr.filter((v) => !Number.isFinite(v)).length
        if (n) msg.push(k + ' ' + n + (k === 'joints' ? '（关节 ' + [...new Set(arr.filter((v) => v > 0).map((v) => v - 1))].join(',') + '）' : ''))
      }
      if (msg.length) bad.push(label + '：' + msg.join('，') + '；move=' + s.move)
    }
    for (let i = 0; i < 900; i++) {
      // 每帧随机改几样
      if (rnd() < 0.15) s.move = moves[Math.floor(rnd() * moves.length)]
      if (rnd() < 0.3) s.velocity.set(weird(), weird(), weird())
      if (rnd() < 0.2) s.speed = weird()
      if (rnd() < 0.2) s.gait = rnd() < 0.5 ? s.gait + weird() * 0.05 : weird()
      if (rnd() < 0.1) s.yaw = weird()
      if (rnd() < 0.1) s.turnRate = weird()
      if (rnd() < 0.1) s.glide = weird()
      if (rnd() < 0.1) s.mantle = weird()
      if (rnd() < 0.1) s.landing = weird()
      if (rnd() < 0.1) s.waterDepth = weird()
      if (rnd() < 0.1) s.airTime = weird()
      if (rnd() < 0.1) s.stateTime = weird()
      if (rnd() < 0.1) s.stamina = weird()
      if (rnd() < 0.05) s.staminaMax = weird()
      if (rnd() < 0.1) s.exhausted = rnd() < 0.5
      if (rnd() < 0.1) s.sprinting = rnd() < 0.5
      if (rnd() < 0.1) s.climbNormal.set(weird(), weird(), weird())
      if (rnd() < 0.1) s.climbVel.set(weird(), weird())
      if (rnd() < 0.1) s.groundNormal.set(weird(), weird(), weird())
      if (rnd() < 0.05) s.position.set(p0.x + weird() * 0.01, p0.y + weird() * 0.01, p0.z)
      if (rnd() < 0.02) s.position.set(NaN, NaN, NaN)
      if (rnd() < 0.03) game.events.emit('player:land', { pos: s.position.clone(), speed: weird(), surface: 'grass' })
      if (rnd() < 0.02) game.events.emit('climb:leap', { pos: s.position.clone() })
      if (rnd() < 0.02) game.events.emit('player:jump', { pos: s.position.clone() })
      if (rnd() < 0.01) game.events.emit('pigment:found', { id: 'green', pos: s.position.clone() })
      if (rnd() < 0.02) game.events.emit('water:exit', { pos: s.position.clone() })
      if (rnd() < 0.02) game.events.emit('water:enter', { pos: s.position.clone(), speed: weird() })
      game.step(rnd() < 0.05 ? 0 : rnd() < 0.05 ? 0.25 : 1 / 60)
      check('第 ' + i + ' 帧')
      if (bad.length > 5) break
    }
    // 恢复正常
    s.position.copy(p0); s.velocity.set(0, 0, 0); s.yaw = 0; s.move = 'ground'; s.speed = 0; s.gait = 0
    s.turnRate = 0; s.glide = 0; s.mantle = 0; s.landing = 0; s.waterDepth = 0; s.airTime = 0; s.stateTime = 0
    s.stamina = 100; s.staminaMax = 100; s.exhausted = false; s.sprinting = false
    s.climbNormal.set(0, 0, 1); s.climbVel.set(0, 0); s.groundNormal.set(0, 1, 0)
    for (let i = 0; i < 240; i++) game.step(1 / 60)
    check('恢复后')
    // 恢复后：头应该在脚上方 1.2–1.5 米，伞背在身上
    const head = new s.position.constructor().setFromMatrixPosition(av.skel.joints[5].matrixWorld)
    return JSON.stringify({ bad: bad.slice(0, 6), headY: head.y, umbOpen: av.umbrella.open })
  `)
  const o = JSON.parse(r)
  for (const b of o.bad) console.log('  ' + b)
  t.expect(o.bad.length === 0, `怪值输入下没有 NaN（种子 ${sd}）`)
  t.expect(o.headY > 1.1 && o.headY < 1.5, `恢复后站得好好的（头高 ${o.headY.toFixed(2)} m）`)
  t.expect(o.umbOpen < 0.05, `恢复后伞收好了（${o.umbOpen.toFixed(2)}）`)
  await t.call('render')
  await t.shot('av-fuzz-after')
}
