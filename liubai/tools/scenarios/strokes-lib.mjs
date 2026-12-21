// 补笔测试的公共部分：往页面里装一个“像人一样爬栈道”的小机器人（window.__zb），供 strokes-*.mjs 使用。
// 先装 move-lib 的 PAGE（mv.events、mv.snap、mv.toInput 在那里）。
//
//   zb.climbRoad(id, opts)   从当前位置起，沿着这条路的炭稿爬上去：
//       · 爬：朝着“还没上墨的第一块板往前三块”那一点爬，脚比板面高半米（脚下的板上了墨就变实）；
//       · 气快没了：脚下有实的板就按 C 落到板上，歇到气满；
//       · 站在板上：走到这一段已经上了墨的最高一块，顶着崖壁一推，抓上去接着爬。
//     返回 { ok, why, t, legs: [{ leg, frac, t }], minSt, drops, rests, trace }
//   zb.walkRoad(id, dir, opts)  画完以后沿着板走（dir = 1 上、-1 下），只推方向，不跳不爬。
//     返回 { ok, why, t, states: {…}, falls, minY… }

export const ZBOT = `
const S = game.player.state, W = game.world, mv = window.__mv
const zb = (window.__zb = {})
const press = (b, hz) => { lb.hold(b, true); game.step(1 / hz); lb.hold(b, false) }
const toInput = (dx, dz, mag = 1) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  const l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * mag, (-sn * dx - c * dz) * mag)
}
const step = (hz) => { game.step(1 / hz); game.input.virtual.lookX = 0; game.input.virtual.lookY = 0 }
// 板：[cx, cy, cz, ox, oz, wx, wz, leg, inked, solid]
zb.legsOf = (P) => { const L = []; P.forEach((p, i) => { (L[p[7]] = L[p[7]] || []).push(i) }); return L }
// 爬的时候人在崖面外 0.36 米
zb.climbPt = (p, up) => ({ x: p[5] + p[3] * 0.36, y: p[1] + up, z: p[6] + p[4] * 0.36 })
zb.standPt = (p) => ({ x: p[5] + p[3] * p[10], y: p[1], z: p[6] + p[4] * p[10] })
// 顶着崖推的那一点：贴着崖（外道的板旁边是上一段的平台）
zb.pushPt = (p) => ({ x: p[5] + p[3] * 0.55, y: p[1], z: p[6] + p[4] * 0.55 })
zb.climbInput = (tg) => {
  const p = S.position, n = S.climbNormal, h = Math.hypot(n.x, n.z) || 1
  const rx = n.z / h, rz = -n.x / h
  // 左右和控制器一样按镜头定（镜头差不多正对崖时沿用上一次的）
  const cy = game.player.rig.yaw
  const cr = rx * Math.cos(cy) - rz * Math.sin(cy)
  const C = game.player.controller
  const flip = cr > 0.3 ? 1 : cr < -0.3 ? -1 : (C && C.flip) || 1
  const lat = (tg.x - p.x) * rx + (tg.z - p.z) * rz
  const dy = tg.y - p.y
  const l = Math.hypot(lat, dy) || 1
  lb.move((lat / l) * flip, dy / l)
}
zb.climbRoad = (id, opts = {}) => {
  const hz = opts.hz ?? 60, maxT = opts.maxT ?? 400, low = opts.low ?? 26
  const out = { ok: false, why: '', legs: [], minSt: S.stamina, drops: 0, rests: 0, grabs: 0, trace: [], trans: [] }
  const t0 = game.time
  let P = lb.strokes.planks(id), L = zb.legsOf(P)
  let wallDir = null, jumpAt = -9, airT = 0
  let resting = false, pushT = 0, lastProg = game.time, lastInk = -1, legDone = new Set()
  for (let k = 0; ; k++) {
    if (k % 6 === 0) { P = lb.strokes.planks(id) }
    const inked = P.reduce((a, p) => a + p[8], 0)
    if (inked !== lastInk) { lastInk = inked; lastProg = game.time }
    L.forEach((ids, l) => { if (!legDone.has(l) && ids.every((i) => P[i][8])) { legDone.add(l); out.legs.push({ leg: l, t: +(game.time - t0).toFixed(1) }) } })
    const info = lb.strokes.info(id)[0]
    if (info.done && (S.move === 'ground' || S.move === 'still')) { out.ok = true; break }
    if (game.time - t0 > maxT) { out.why = 'timeout'; break }
    if (game.time - lastProg > (opts.stuckT ?? 25)) { out.why = 'stuck'; break }
    // 正在做的一段：最低的、还有没上墨的
    let cur = L.findIndex((ids) => ids.some((i) => !P[i][8]))
    if (cur < 0) cur = L.length - 1
    const ids = L[cur]
    // 前沿：这一段头一块还没上墨的
    let fk = ids.findIndex((i) => !P[i][8])
    if (fk < 0) fk = ids.length - 1
    const m = S.move, p = S.position
    if (m === 'climb') {
      resting = false
      // 气快没了：脚下有实的板就落下去
      if (S.stamina < low) {
        // 只落到这一段自己的板上（之字形下面那一跑的板也在脚下，落上去就得绕回来）
        const under = ids.some((i) => { const q = P[i]; return q[9] && q[1] < p.y - 0.05 && q[1] > p.y - 2.4 && Math.hypot(q[0] - p.x, q[2] - p.z) < 1.0 })
        if (under) { press('drop', hz); out.drops++; continue }
      }
      const ahead = P[ids[Math.min(ids.length - 1, fk + (opts.ahead ?? 3))]]
      // 一段的头几块（还在地上、台上）：先贴着崖往上
      zb.climbInput(zb.climbPt(ahead, opts.up ?? 0.55))
    } else if (m === 'ground' || m === 'still') {
      if (resting || (S.stamina < S.staminaMax - 1 && S.stamina < 95)) {
        if (!resting) out.rests++
        resting = S.stamina < S.staminaMax - 0.5
        lb.move(0, 0)
      } else {
        // 走到这一段最高的一块实板（没有就走到这一段的第一块），顶着崖推
        let tk = -1
        for (let j = fk - 1; j >= 0; j--) if (P[ids[j]][9]) { tk = j; break }
        // 上面几块上了墨还没落实（身子还挨着它们）：往下退两级，让它们落实
        if (tk >= 0 && tk + 1 < ids.length && P[ids[tk + 1]][8] && !P[ids[tk + 1]][9]) tk = Math.max(0, tk - 2)
        const tp = P[ids[Math.max(0, tk)]]
        let sp = zb.pushPt(tp)
        // 一段还没起头、起头处又不在脚下的地上（丹岩台的东南角）：先走到 start 点，再朝给定的方向推
        const st0 = tk < 0 && opts.start && opts.start[cur]
        if (st0) sp = { x: st0[0], y: p.y, z: st0[1] }
        // 人在路上、离要去的那块还隔着几块：顺着路一块块走过去（不抄近路翻栏）
        let detour = false
        {
          const goal = ids[Math.max(0, tk)]
          let n = -1, nd = 1e9
          P.forEach((q, i) => { if (!q[9]) return; const c = zb.standPt(q); const d = Math.hypot(c.x - p.x, (q[1] - p.y) * 2, c.z - p.z); if (d < nd) { nd = d; n = i } })
          if (n >= 0 && nd < 1.6 && goal - n > 2) { sp = zb.standPt(P[n + 2]); detour = true }
        }
        const dx = sp.x - p.x, dz = sp.z - p.z, dh = Math.hypot(dx, dz)
        if (detour) { toInput(dx, dz, 1); pushT = 0 }
        else if (dh > 0.5 && pushT === 0) toInput(dx, dz, dh > 1.5 ? 1 : 0.5)
        else {
          // 朝崖（-O）推
          wallDir = st0 ? [st0[2], st0[3]] : [-tp[3], -tp[4]]
          toInput(wallDir[0], wallDir[1], 1)
          pushT += 1 / hz
          // 推了一会儿还没抓上去（脚下的板贴着一道缓一点的岩脚）：像人一样朝崖上一跳
          if (pushT > 0.9) { lb.hold('jump', true); game.step(1 / hz); game.step(1 / hz); lb.hold('jump', false); out.jumps = (out.jumps || 0) + 1; pushT = 0; jumpAt = game.time }
        }
      }
    } else {
      // 站在一级梯的沿上时会一会儿着地一会儿离地：短短离地不算断了推
      airT = m === 'air' ? airT + 1 / hz : 0
      if (airT > 0.15 || m !== 'air') pushT = 0
      // 朝崖上跳起来的那一下：手还朝着崖伸（空中推着方向才抓得住）
      if (m === 'air' && wallDir && (game.time - jumpAt < 0.8 || pushT > 0)) toInput(wallDir[0], wallDir[1], 1)
      else lb.move(0, 0)
    }
    const before = S.move
    step(hz)
    if (S.move !== before) { if (S.move === 'climb') out.grabs++; if (out.trans.length < 120) out.trans.push([+(game.time - t0).toFixed(2), before + '>' + S.move, +p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1), Math.round(S.stamina)]) }
    if (S.stamina < out.minSt) out.minSt = S.stamina
    if (k % 30 === 0 && out.trace.length < 400) out.trace.push([+(game.time - t0).toFixed(1), +p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1), S.move[0], Math.round(S.stamina), cur, fk])
  }
  lb.move(0, 0)
  out.t = +(game.time - t0).toFixed(1)
  out.minSt = Math.round(out.minSt)
  return out
}
// 沿着上了墨的板走：一段一段，每段从第一块走到最后一块（dir = -1 倒过来）。段与段之间（丹岩台上）直接走过去
zb.walkRoad = (id, dir = 1, opts = {}) => {
  const hz = opts.hz ?? 60, maxT = opts.maxT ?? 120
  const P = lb.strokes.planks(id), L = zb.legsOf(P)
  const pts = []
  L.forEach((ids, l) => {
    // 段与段之间在地上走的那一截（丹岩台上）：绕开台沿的几个点
    if (opts.via && opts.via[l]) for (const v of opts.via[l]) pts.push({ x: v[0], y: 0, z: v[1] })
    for (let j = 0; j < ids.length; j += 2) pts.push(zb.standPt(P[ids[j]]))
    pts.push(zb.standPt(P[ids[ids.length - 1]]))
  })
  if (dir < 0) pts.reverse()
  if (opts.extra) for (const e of opts.extra) pts.push(e)
  const out = { ok: false, why: '', states: {}, falls: 0, trans: [], maxDrop: 0, cam: { step: 0, acc: 0, at: null } }
  const t0 = game.time
  let i = 0, lastI = 0, lastT = game.time, airY = null
  // 跟拍：镜头每帧位移、位移的变化（跳一下就是一个尖）；opts.grab 秒一张排进联系表
  const C = game.camera.position, c1 = C.clone(), c2 = C.clone()
  let nf = 0, nextGrab = opts.grab ? 0 : Infinity
  while (i < pts.length) {
    const tg = pts[i], p = S.position
    const dx = tg.x - p.x, dz = tg.z - p.z, dh = Math.hypot(dx, dz)
    if (dh < (i === pts.length - 1 ? 0.6 : 0.9)) { i++; continue }
    if (game.time - t0 > maxT) { out.why = 'timeout'; break }
    if (i !== lastI) { lastI = i; lastT = game.time }
    if (game.time - lastT > 8) { out.why = 'stuck@' + i + ' -> ' + tg.x.toFixed(2) + ',' + tg.z.toFixed(2); break }
    toInput(dx, dz, 1)
    const before = S.move
    step(hz)
    out.states[S.move] = (out.states[S.move] || 0) + 1
    if (S.move === 'air' && airY === null) airY = S.position.y
    if (S.move !== 'air' && airY !== null) { out.maxDrop = Math.max(out.maxDrop, airY - S.position.y); airY = null }
    if (nf >= 2) {
      const st = C.distanceTo(c1), ac = C.clone().sub(c1).sub(c1.clone().sub(c2)).length()
      out.cam.step = Math.max(out.cam.step, st)
      if (ac > out.cam.acc) { out.cam.acc = ac; out.cam.at = [+(game.time - t0).toFixed(2), +S.position.x.toFixed(1), +S.position.y.toFixed(1), +S.position.z.toFixed(1)] }
    }
    c2.copy(c1); c1.copy(C); nf++
    if (game.time - t0 >= nextGrab) { mv.grab((dir > 0 ? '上 ' : '下 ') + (game.time - t0).toFixed(1) + ' 秒', 4, 400); nextGrab += opts.grab }
    if (S.move !== before && out.trans.length < 60) out.trans.push([+(game.time - t0).toFixed(2), before + '>' + S.move, +S.position.x.toFixed(1), +S.position.y.toFixed(1), +S.position.z.toFixed(1)])
  }
  lb.move(0, 0)
  out.ok = i >= pts.length
  out.t = +(game.time - t0).toFixed(1)
  out.end = [+S.position.x.toFixed(1), +S.position.y.toFixed(1), +S.position.z.toFixed(1)]
  out.falls = mv.events.filter((e) => e.name === 'player:respawn' && e.t >= t0).length
  return out
}
return true
`

/** 传送到某处、气力设好、镜头朝 yaw */
export function start(t, x, z, yaw, st = 100, y) {
  return t.eval(`
    lb.move(0, 0); for (const b of ['jump','sprint','drop']) lb.hold(b, false)
    const s = game.player.state
    s.staminaMax = ${st}; s.stamina = ${st}; s.exhausted = false
    lb.teleport(${x}, ${z}, ${y === undefined ? 'undefined' : y}, ${yaw}); lb.setCam(${yaw})
    window.__mv.run(0.5, 60)
    return true
  `)
}
