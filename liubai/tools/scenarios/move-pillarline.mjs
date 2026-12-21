// 石林踏顶：用真实的输入（摇杆、跳、开伞、收伞）把石峰顶上的路线一跳一跳地走一遍。
//
//   主线：石林气流 → 擎天 → 问云 → 孤直 → 藏锋 → 砥柱（湖边）；难的一支：擎天 → 倚剑 → 北岫。
//
// 检查：
//   · 余量：每一跳从上一个顶的中心跑出去、在崖口起跳、过了顶点开伞，一路推满摇杆对着下一个顶的中心飞，
//     不收伞——飞过下一个顶的外沿时、飞到它正上方时，脚比顶面高多少米（无风，100 / 120 气）。主线每一跳 ≥ 2 米。
//   · 真的落上去：同样起跳，到了跟前松开摇杆让伞慢下来、正上方还太高就收伞，落在顶上；站 1.5 秒不滑、不出外沿。
//     主线连着走（中间不传送），100 气和 120 气各一遍；记下每一段的时间（录视频用）。难的一支也走一遍。
//   · 每个主线、难线的顶：从 1.5 米高处落下、刚过外沿收伞（6 m/s 往里斜着落下），都站得住、不滑出去。
//
//   node tools/play.mjs tools/scenarios/move-pillarline.mjs [--only margin,line,branch,stand] [--shots 1]
import { open, r2 } from './move-lib.mjs'

const MAIN = ['擎天', '问云', '孤直', '藏锋', '砥柱']
const BRANCH = ['擎天', '倚剑', '北岫']

const PAGE = /* js */ `
const mv = window.__mv, W = game.world, S = game.player.state
const tops = game.scene.getObjectByName('pillars').userData.tops
const pl = (window.__pl = {})
const r2 = (x) => Math.round(x * 100) / 100
pl.top = (n) => tops.find((t) => t.name === n)
// 无风：天气的风和它的目标都压到 0（每一步都压，免得天气表又把它调起来）
pl.still = () => { const e = game.env; e.targetWind = 0; e.windStrength = 0 }
let jumpHold = 0
const HZ = 60
pl.step = () => {
  pl.still()
  if (jumpHold > 0 && --jumpHold === 0) lb.hold('jump', false)
  game.step(1 / HZ)
  game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
}
// 按一下；跳要按住一会儿（否则是小跳）
pl.press = (b) => { lb.hold(b, true); pl.step(); if (b === 'jump') jumpHold = Math.round(HZ * 0.35); else lb.hold(b, false) }
// 世界里的方向 → 摇杆（按镜头此刻的朝向换算；镜头照常自己跟着）
pl.toward = (x, z, m = 1) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  let dx = x - S.position.x, dz = z - S.position.z
  const l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * m, (-sn * dx - c * dz) * m)
}
pl.hd = (t) => Math.hypot(t.top[0] - S.position.x, t.top[2] - S.position.z)
pl.place = (name, toward, st) => {
  const a = pl.top(name), b = pl.top(toward)
  const yaw = Math.atan2(-(b.top[0] - a.top[0]), -(b.top[2] - a.top[2]))
  lb.move(0, 0); for (const k of ['jump', 'sprint', 'drop']) lb.hold(k, false)
  S.staminaMax = st; S.stamina = st; S.exhausted = false
  lb.teleport(a.top[0], a.top[2], a.top[1] + 0.2, yaw); lb.setCam(yaw)
  for (let i = 0; i < 30; i++) pl.step()
}

/**
 * 从现在站的顶跳到 to 顶。mode 'over'：推满摇杆对着中心一路飞过去，量余量；'land'：落上去并站稳。
 * from 是现在站的那个顶（崖口在哪里起跳要用它的外沿）。
 */
pl.hop = (fromName, toName, mode) => {
  const A = pl.top(fromName), B = pl.top(toName)
  const t0 = game.time, st0 = S.stamina
  const rec = { from: fromName, to: toName, mode, ok: false }
  let phase = 'run', opened = false, closed = false, minD = 1e9, rimAlt = null, centreAlt = null, landT = null, why = ''
  let slid = false, minSt = S.stamina
  for (let i = 0; i < HZ * 40; i++) {
    const p = S.position, m = S.move
    const d = pl.hd(B), alt = p.y - B.top[1]
    if (S.stamina < minSt) minSt = S.stamina
    if (phase === 'run') {
      pl.toward(B.top[0], B.top[2], 1)
      const out = Math.hypot(p.x - A.top[0], p.z - A.top[2])
      if (m === 'ground' && out > A.crownR - 1.1 && jumpHold <= 0) { pl.press('jump'); phase = 'air'; continue }
      if (m === 'air' || m === 'glide') phase = 'air'
    } else if (m === 'air' || m === 'glide') {
      if (rimAlt === null && d < B.crownR) rimAlt = alt
      if (d < minD) { minD = d; centreAlt = alt }
      if (!opened && m === 'air' && S.airTime > 0.2 && S.velocity.y < 0.5) { pl.press('jump'); opened = true; continue }
      if (mode === 'over') {
        pl.toward(B.top[0], B.top[2], 1)
        if (d > minD + 4) { why = 'passed'; break }
      } else {
        // 落：远处推满；近了按距离收着推（伞下慢下来），正上方松手；还高得很就收伞掉下去
        if (m === 'glide' && d < 1.6 && alt > 3.5 && !closed) { pl.press('drop'); closed = true; continue }
        const mag = d > 9 ? 1 : Math.max(0, Math.min(1, (d - 0.5) / 7))
        if (mag < 0.12) lb.move(0, 0)
        else pl.toward(B.top[0], B.top[2], mag)
      }
      if (alt < -4) { why = 'fell-below'; break }
    } else if (m === 'climb' || m === 'mantle') {
      why = 'hit-side(' + m + ')'
      break
    } else if (m === 'ground') {
      if (mode === 'over') { why = 'landed-on-' + (d < B.crownR + 0.5 ? 'target' : 'other'); centreAlt = Math.min(centreAlt ?? alt, alt); break }
      if (landT === null) { landT = game.time; rec.landAt = [r2(p.x), r2(p.y), r2(p.z)]; rec.landOff = r2(d); lb.move(0, 0) }
      if (S.move === 'slide') slid = true
      if (game.time - landT > 1.5) break
    } else if (m === 'slide') { slid = true; lb.move(0, 0) }
    else if (m === 'swim') { why = 'water'; break }
    pl.step()
    if (S.move === 'slide') slid = true
  }
  lb.move(0, 0)
  const p = S.position
  rec.t = +(game.time - t0).toFixed(2)
  rec.rim = rimAlt === null ? null : r2(rimAlt)
  rec.centre = centreAlt === null ? null : r2(centreAlt)
  rec.minD = r2(minD)
  rec.why = why
  rec.st = [Math.round(st0), Math.round(minSt), Math.round(S.stamina)]
  if (mode === 'land') {
    const off = pl.hd(B)
    rec.end = [r2(p.x), r2(p.y), r2(p.z), S.move]
    rec.endOff = r2(off)
    rec.slid = slid
    rec.ok = landT !== null && S.move === 'ground' && off < B.crownR - 0.2 && Math.abs(p.y - B.top[1]) < 1.0 && !slid
  } else rec.ok = centreAlt !== null && why === 'passed'
  return rec
}

/** 石林气流：从气流脚下跳进去，开伞悬着升到顶，再滑到擎天落下 */
pl.updraft = (toName, st) => {
  const u = W.layout.updrafts.find((q) => Math.hypot(q.pos.x + 160, q.pos.z + 160) < 30)
  const B = pl.top(toName)
  lb.move(0, 0); for (const k of ['jump', 'sprint', 'drop']) lb.hold(k, false)
  S.staminaMax = st; S.stamina = st; S.exhausted = false
  const yaw = Math.atan2(-(B.top[0] - u.pos.x), -(B.top[2] - u.pos.z))
  lb.teleport(u.pos.x, u.pos.z, undefined, yaw); lb.setCam(yaw)
  for (let i = 0; i < 30; i++) pl.step()
  const t0 = game.time
  pl.press('jump')
  let opened = false, peak = -1e9, still = 0, phase = 'rise', closed = false, landT = null, minSt = S.stamina, why = ''
  for (let i = 0; i < HZ * 60; i++) {
    const m = S.move, p = S.position
    if (S.stamina < minSt) minSt = S.stamina
    if (!opened && m === 'air' && S.airTime > 0.2 && S.velocity.y < 0.5) { pl.press('jump'); opened = true; continue }
    if (phase === 'rise') {
      lb.move(0, 0)
      if (p.y > peak + 0.02) { peak = p.y; still = 0 } else still += 1 / HZ
      if (m === 'glide' && still > 0.8) phase = 'go'
    } else if (m === 'glide' || m === 'air') {
      const d = pl.hd(B), alt = p.y - B.top[1]
      if (m === 'glide' && d < 1.6 && alt > 3.5 && !closed) { pl.press('drop'); closed = true; continue }
      const mag = d > 9 ? 1 : Math.max(0, Math.min(1, (d - 0.5) / 7))
      if (mag < 0.12) lb.move(0, 0)
      else pl.toward(B.top[0], B.top[2], mag)
      if (alt < -4) { why = 'fell-below'; break }
    } else if (m === 'ground') {
      if (landT === null) { landT = game.time; lb.move(0, 0) }
      if (game.time - landT > 1.5) break
    } else if (m === 'climb') { why = 'hit-side'; break }
    pl.step()
  }
  const off = pl.hd(B)
  return { from: '石林气流', to: toName, t: +(game.time - t0).toFixed(2), peak: r2(peak), over: r2(peak - B.top[1]), why,
    ok: landT !== null && S.move === 'ground' && off < B.crownR - 0.2 && Math.abs(S.position.y - B.top[1]) < 1, endOff: r2(off), st: [Math.round(minSt), Math.round(S.stamina)] }
}

/** 站得住：从 1.5 米高处落在中心；从外沿里侧 0.9 米处以 6 m/s 往里（偏 30°）落下 */
pl.stand = (name) => {
  const T = pl.top(name)
  const out = { name, drop: null, edge: [] }
  lb.move(0, 0); for (const k of ['jump', 'sprint', 'drop']) lb.hold(k, false)
  lb.teleport(T.top[0], T.top[2], T.top[1] + 1.5, 0)
  let slid = false
  for (let i = 0; i < HZ * 2; i++) { pl.step(); if (S.move === 'slide') slid = true }
  out.drop = { ok: S.move === 'ground' && pl.hd(T) < 0.6 && !slid, off: r2(pl.hd(T)), dy: r2(S.position.y - T.top[1]) }
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2
    const r = T.crownR - 0.9
    const x = T.top[0] + Math.cos(a) * r, z = T.top[2] + Math.sin(a) * r
    lb.teleport(x, z, T.top[1] + 1.2, 0)
    // 从外面飞进来、刚过外沿就收了伞：带着 6 m/s 往里（偏开中心 30°）落下来，不推摇杆
    const va = a + Math.PI + 0.52
    S.velocity.set(Math.cos(va) * 6, -2, Math.sin(va) * 6)
    slid = false
    for (let i = 0; i < HZ * 2; i++) { pl.step(); if (S.move === 'slide') slid = true }
    const d = pl.hd(T)
    out.edge.push({ a: k, ok: S.move === 'ground' && d < T.crownR && Math.abs(S.position.y - T.top[1]) < 1 && !slid, off: r2(d), move: S.move })
  }
  return out
}
return true
`

export default async function (t, args) {
  await open(t, 't=0.45&pig=all&weather=clear')
  await t.eval(PAGE)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const shots = !!args.shots

  const tops = await t.eval(`return Object.fromEntries(${JSON.stringify([...new Set([...MAIN, ...BRANCH])])}.map((n) => [n, window.__pl.top(n)]))`)
  console.log('顶（中心、顶面高、外沿半径、平台半径）：')
  for (const [n, p] of Object.entries(tops)) console.log(`  ${n}  (${p.top.map((v) => v.toFixed(1)).join(', ')})  外沿 ${p.crownR.toFixed(2)}  平台 ${p.topR.toFixed(2)}`)

  const line = (r) =>
    `  ${r.ok ? '✓' : '✗'} ${r.from} → ${r.to}  ${String(r.t).padStart(5)} 秒` +
    (r.rim !== undefined ? `  外沿上方 ${r.rim ?? '—'} 米、正上方 ${r.centre ?? '—'} 米` : '') +
    (r.over !== undefined ? `  升到 ${r.peak}（高出顶 ${r.over} 米）` : '') +
    (r.landOff !== undefined ? `  落点离中心 ${r.landOff} 米，站定 ${r.endOff} 米` : r.endOff !== undefined ? `  站定离中心 ${r.endOff} 米` : '') +
    `  气 ${r.st.join('→')}${r.slid ? '  滑了' : ''}${r.why ? '  ' + r.why : ''}`

  // ── 余量：每一跳单独量（传送到上一个顶），100 / 120 气 ──
  if (want('margin')) {
    for (const st of [100, 120]) {
      console.log(`\n余量（无风，${st} 气；推满摇杆对着中心飞，不收伞）`)
      for (const [seq, need] of [[MAIN, 2], [BRANCH, 0]]) {
        for (let i = 0; i < seq.length - 1; i++) {
          const r = await t.eval(`window.__pl.place('${seq[i]}', '${seq[i + 1]}', ${st}); return window.__pl.hop('${seq[i]}', '${seq[i + 1]}', 'over')`)
          console.log(line(r))
          const label = `${seq[i]} → ${seq[i + 1]}（${st} 气）`
          t.expect(r.ok, `${label}：飞过了下一个顶的正上方（${r.why}）`)
          if (need > 0) t.expect(r.centre !== null && r.centre >= need, `${label}：正上方余量 ≥ ${need} 米（${r.centre}）`)
          else t.expect(r.centre !== null && r.centre > 0.3, `${label}：难线也飞得过去（${r.centre}）`)
        }
      }
    }
  }

  // ── 主线连着走：气流 → 擎天 → … → 砥柱 ──
  if (want('line')) {
    for (const st of [100, 120]) {
      console.log(`\n主线连着走（无风，${st} 气）`)
      const u = await t.eval(`return window.__pl.updraft('擎天', ${st})`)
      console.log(line(u))
      t.expect(u.ok, `石林气流 → 擎天（${st} 气）：升上去、落在顶上站稳（${u.why}）`)
      let total = u.t
      if (st === 100 && shots) await t.shot('pl-qingtian')
      for (let i = 0; i < MAIN.length - 1; i++) {
        const r = await t.eval(`return window.__pl.hop('${MAIN[i]}', '${MAIN[i + 1]}', 'land')`)
        console.log(line(r))
        t.expect(r.ok, `${MAIN[i]} → ${MAIN[i + 1]}（${st} 气）：落在顶上、站稳不滑（${r.why}，离中心 ${r.endOff}）`)
        total += r.t
        if (st === 100 && shots) await t.shot(`pl-${i + 1}`)
        if (!r.ok) break
      }
      console.log(`  合计 ${total.toFixed(1)} 秒（每个顶上站 1.5 秒）`)
    }
  }

  // ── 难的一支 ──
  if (want('branch')) {
    console.log('\n难的一支（无风，100 气）')
    await t.eval(`window.__pl.place('${BRANCH[0]}', '${BRANCH[1]}', 100); return true`)
    for (let i = 0; i < BRANCH.length - 1; i++) {
      const r = await t.eval(`return window.__pl.hop('${BRANCH[i]}', '${BRANCH[i + 1]}', 'land')`)
      console.log(line(r))
      t.expect(r.ok, `${BRANCH[i]} → ${BRANCH[i + 1]}：落在顶上、站稳（${r.why}，离中心 ${r.endOff}）`)
      if (!r.ok) break
    }
  }

  // ── 每个顶都站得住 ──
  if (want('stand')) {
    console.log('\n站得住（落在中心；刚过外沿 0.9 米收伞、6 m/s 往里斜落，六个方向）')
    for (const n of [...new Set([...MAIN, ...BRANCH])]) {
      const r = await t.eval(`return window.__pl.stand('${n}')`)
      const bad = r.edge.filter((e) => !e.ok)
      console.log(`  ${r.drop.ok && !bad.length ? '✓' : '✗'} ${n}  中心：离 ${r.drop.off} 米、高差 ${r.drop.dy}；外沿：${r.edge.map((e) => (e.ok ? '✓' : '✗' + e.move) + e.off).join(' ')}`)
      t.expect(r.drop.ok, `${n}：落在中心站得住`)
      t.expect(bad.length === 0, `${n}：斜着落在外沿里侧也站得住（${bad.length} 个方向不行）`)
    }
  }
}
