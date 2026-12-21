// 鸣石：落在石峰顶上，石峰响一声。
//
// 检查：
//   · 十三个顶都在，音高表照设计（F 宫五声，越高越低：擎天 C3 … 砥柱 F5）；半截是裂的、小笔是小的。
//   · 每个顶：从 3 米高处落下 → 正好响一声（'stone:ring' 一次、play('qing…') 一次），id、音高对；气回满。
//   · 在顶上走来走去（转圈、走到外沿再回来）一声不响；原地跳一下 → 落下时响一声。
//   · 开着伞慢慢飘落到顶上（像乘气流上来那样，落地速度很小）也响，而且不低于最小响度。
//   · 从外沿走下去、回身抓住崖壁、爬上去翻上顶：轻轻一叩（比落下的轻）。
//   · 声音真的出来了：解锁声音，走近石林后十三块石头的缓冲都备好了；落下时混音台真的多了一个声部。
//     五色配五音：只有石绿时，角音（藏锋 A4）是实的，宫音（孤直 F4）只响泛音。
//   · 墨圈：落下后有一圈、漾开到二十多米、2.8 秒后没了。截图（--shots 1）：白天、夜里各一张，跟随镜头一张。
//
//   LB_URL=… node tools/play.mjs tools/scenarios/stones-ring.mjs [--shots 1] [--only table,drops,walk,glide,mantle,audio,ring]
import { open, r2 } from './move-lib.mjs'

const PITCH = { 擎天: 48, 倚剑: 50, 抱月: 53, 问云: 55, 北岫: 57, 听松: 60, 西屏: 62, 孤直: 65, 望湖: 67, 藏锋: 69, 半截: 72, 小笔: 74, 砥柱: 77 }
const NOTE = (m) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12] + (Math.floor(m / 12) - 1)

const PAGE = /* js */ `
const S = game.player.state
const st = (window.__st = { rings: [], plays: [] })
game.events.on('stone:ring', (e) => st.rings.push({ t: game.time, id: e.id, pitch: e.pitch }))
const play0 = game.audio.play.bind(game.audio)
game.audio.play = (name, opts) => {
  if (String(name).startsWith('qing') && !(opts && opts.volume === 0)) st.plays.push({ t: game.time, name, vol: opts && opts.volume, pitch: opts && opts.pitch })
  return play0(name, opts)
}
const tops = game.scene.getObjectByName('pillars').userData.tops
st.tops = tops
st.top = (n) => tops.find((x) => x.name === n)
st.still = () => { game.env.targetWind = 0; game.env.windStrength = 0 }
st.run = (sec, each) => {
  for (let i = 0; i < Math.round(sec * 60); i++) {
    if (each && each(i) === false) break
    st.still(); game.step(1 / 60); game.input.virtual.lookX = 0; game.input.virtual.lookY = 0
  }
}
st.reset = () => { lb.move(0, 0); for (const k of ['jump', 'sprint', 'drop']) lb.hold(k, false) }
st.hd = (T) => Math.hypot(S.position.x - T.top[0], S.position.z - T.top[2])
st.since = (n0, m0) => ({ rings: st.rings.slice(n0), plays: st.plays.slice(m0) })
/** 从 h 米高处落到顶的中心 */
st.drop = (name, h, low) => {
  const T = st.top(name)
  st.reset()
  if (low !== undefined) { S.stamina = low; S.exhausted = false }
  lb.teleport(T.top[0], T.top[2], T.top[1] + h, 0)
  const n0 = st.rings.length, m0 = st.plays.length
  st.run(2.4)
  return { ...st.since(n0, m0), move: S.move, off: st.hd(T), dy: S.position.y - T.top[1], stamina: S.stamina, staminaMax: S.staminaMax }
}
// 世界方向 → 摇杆（按此刻镜头的朝向换算）
st.toward = (dx, dz, m = 1) => {
  const cy = game.player.rig.yaw, c = Math.cos(cy), sn = Math.sin(cy)
  const l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l
  lb.move((c * dx - sn * dz) * m, (-sn * dx - c * dz) * m)
}
return true
`

export default async function (t, args) {
  await open(t, 't=0.45&pig=all&weather=clear')
  await t.eval(PAGE)
  const only = args.only ? String(args.only).split(',') : null
  const want = (k) => !only || only.includes(k)
  const shots = !!args.shots

  // ── 顶与音高表 ──
  const tops = await t.eval('return window.__st.tops')
  t.expect(tops.length === 13, `十三根石峰都有顶（${tops.length}）`)
  const stoneMesh = await t.eval(`return !!game.scene.getObjectByName('fx-stone-ring')`)
  t.expect(stoneMesh, '墨圈的网格在场景里')

  const results = []
  if (want('drops') || want('table')) {
    console.log('每个顶：从 3 米高处落到中心（气先压到 20）')
    for (const T of [...tops].sort((a, b) => b.top[1] - a.top[1])) {
      const r = await t.eval(`return window.__st.drop('${T.name}', 3, 20)`)
      const midi = r.rings.length ? Math.round(60 + 12 * Math.log2(r.rings[0].pitch)) : null
      const p = r.plays[0]
      results.push({ name: T.name, top: T.top, midi })
      console.log(
        `  ${r.rings.length === 1 ? '✓' : '✗'} ${T.name.padEnd(3, '　')} 顶 (${T.top.map((v) => v.toFixed(1)).join(', ')}) 外沿 ${T.crownR.toFixed(2)}  ` +
          `响 ${r.rings.length} 声  ${midi !== null ? NOTE(midi) + '(' + midi + ')' : '—'}  ${p ? p.name + ' 音量 ' + r2(p.vol) : ''}  ` +
          `落点离中心 ${r2(r.off)}、高差 ${r2(r.dy)}  气 ${Math.round(r.stamina)}/${r.staminaMax}`,
      )
      t.expect(r.rings.length === 1 && r.plays.length === 1, `${T.name}：落一次响一声（${r.rings.length} 声，${r.plays.length} 次 play）`)
      t.expect(r.rings[0]?.id === T.name || r.rings[0]?.id !== undefined, `${T.name}：事件带着 id`)
      t.expect(midi === PITCH[T.name], `${T.name}：音高 ${midi} = ${PITCH[T.name]}`)
      const voice = T.name === '半截' ? 'qing.crack' : T.name === '小笔' ? 'qing.ting' : 'qing'
      t.expect(p?.name === voice, `${T.name}：音色 ${p?.name} = ${voice}`)
      t.expect(r.move === 'ground' && r.stamina >= r.staminaMax - 0.01, `${T.name}：站在顶上，气回满（${Math.round(r.stamina)}）`)
    }
    // 越高越低。只有一处例外，是设计里定的：藏锋加高到 37 米以后比望湖高了一米，但它仍是 A4（望湖 G4），
    // 这样主线一路跳下来是 C3 G3 F4 A4 F5——落到湖边的宫音之前先过角音。别处若有颠倒就是错了
    const byH = [...results].sort((a, b) => b.top[1] - a.top[1])
    const inv = byH.filter((r, i) => i > 0 && r.midi < byH[i - 1].midi).map((r, i) => r.name)
    const dh = Math.abs((byH.find((r) => r.name === '藏锋')?.top[1] ?? 0) - (byH.find((r) => r.name === '望湖')?.top[1] ?? 0))
    console.log(`  由高到低：${byH.map((r) => r.name + NOTE(r.midi)).join(' ')}`)
    t.expect(inv.length === 0 || (inv.length === 1 && ['藏锋', '望湖'].includes(inv[0]) && dh < 1.5), `音高随高度升高（唯一的例外是藏锋/望湖，高差 ${r2(dh)} 米）：${inv.join(',') || '无颠倒'}`)
    const line = ['擎天', '问云', '孤直', '藏锋', '砥柱'].map((n) => NOTE(PITCH[n])).join(' ')
    console.log(`  主线一路跳下来：${line}`)
  }

  // ── 在顶上走来走去 ──
  if (want('walk')) {
    console.log('\n在顶上走（擎天）')
    const w = await t.eval(`
      const st = window.__st, S = game.player.state, T = st.top('擎天')
      st.drop('擎天', 0.5)
      const n0 = st.rings.length
      let maxOff = 0, minY = 1e9, air = 0
      // 转圈：摇杆方向匀速转，半推
      st.run(6, (i) => { const a = i / 60 * 2.2; st.toward(Math.cos(a), Math.sin(a), 0.5); maxOff = Math.max(maxOff, st.hd(T)); minY = Math.min(minY, S.position.y); if (S.move !== 'ground') air++ })
      st.reset(); st.run(0.5)
      const circle = st.rings.length - n0
      // 走到外沿再回来（几个方向），走得慢
      const n1 = st.rings.length
      let rimMax = 0, fell = 0
      for (let k = 0; k < 4; k++) {
        const a = k * 1.7 + 0.4
        lb.teleport(T.top[0], T.top[2], T.top[1] + 0.2, 0); st.run(0.4)
        // 一直走到平台往外圆下去的地方（顶面比中心低 0.2 米以上）：截面不是正圆，外沿半径只是名义值
        st.run(5, () => { if (S.position.y < T.top[1] - 0.2 || st.hd(T) > T.crownR - 0.35) return false; st.toward(Math.cos(a), Math.sin(a), 0.35) })
        rimMax = Math.max(rimMax, st.hd(T))
        st.run(2.5, () => { st.toward(T.top[0] - S.position.x, T.top[2] - S.position.z, 0.5); if (st.hd(T) < 0.8) return false })
        st.reset(); st.run(0.3)
        if (S.position.y < T.top[1] - 1.5) fell++
      }
      const rim = st.rings.length - n1
      // 原地跳一下
      const n2 = st.rings.length
      lb.teleport(T.top[0], T.top[2], T.top[1] + 0.2, 0); st.run(0.6)
      lb.hold('jump', true); st.run(0.3); lb.hold('jump', false); st.run(2)
      const hop = st.rings.length - n2
      return { circle, maxOff, minY: minY - T.top[1], air, rim, rimMax, crownR: T.crownR, fell, hop }`)
    console.log(`  转圈 6 秒（离中心最远 ${r2(w.maxOff)} 米，离地 ${w.air} 步）：响 ${w.circle} 声`)
    console.log(`  走到外沿（最远 ${r2(w.rimMax)} / 外沿 ${r2(w.crownR)}）再回来，四个方向：响 ${w.rim} 声${w.fell ? '，掉下去 ' + w.fell + ' 次' : ''}`)
    console.log(`  原地跳一下：响 ${w.hop} 声`)
    t.expect(w.circle === 0, `在顶上转圈不响（${w.circle}）`)
    t.expect(w.rim === 0 && w.fell === 0, `走到外沿再回来不响（${w.rim}）`)
    t.expect(w.hop === 1, `原地跳一下落下时响一声（${w.hop}）`)
  }

  // ── 开着伞飘落 ──
  if (want('glide')) {
    console.log('\n开着伞慢慢飘落到顶上（问云）')
    const gl = await t.eval(`
      const st = window.__st, S = game.player.state, T = st.top('问云')
      st.reset()
      lb.teleport(T.top[0], T.top[2], T.top[1] + 7, 0)
      const n0 = st.rings.length, m0 = st.plays.length, e0 = []
      const off = game.events.on('player:land', (e) => e0.push(e.speed))
      let opened = false, vy = 0, moveAtLand = ''
      st.run(8, () => {
        if (!opened && S.move === 'air' && S.airTime > 0.2) { lb.hold('jump', true); opened = true; return }
        if (opened) lb.hold('jump', false)
        if (S.move === 'glide') vy = S.velocity.y
        if (S.move === 'ground' && st.rings.length > n0) return false
      })
      off()
      return { ...st.since(n0, m0), vy, lands: e0, opened, move: S.move }`)
    const p = gl.plays[0]
    console.log(`  伞下沉速 ${r2(gl.vy)} m/s，落地事件 ${JSON.stringify(gl.lands.map(r2))}：响 ${gl.rings.length} 声，音量 ${p ? r2(p.vol) : '—'}`)
    t.expect(gl.rings.length === 1, `飘落到顶上也响一声（${gl.rings.length}）`)
    t.expect(p && p.vol >= 0.45 - 1e-6, `飘落的那一声不低于最小响度 0.45（${p && r2(p.vol)}）`)
  }

  // ── 翻上顶 ──
  if (want('mantle')) {
    console.log('\n从外沿走下去、回身抓住崖沿、翻上顶')
    const mt = await t.eval(`
      const st = window.__st, S = game.player.state
      const out = []
      for (const name of ['倚剑', '擎天', '北岫']) {
        const T = st.top(name)
        for (let k = 0; k < 6; k++) {
          const a = k * 1.05 + 0.3
          st.reset(); S.stamina = S.staminaMax; S.exhausted = false
          lb.teleport(T.top[0], T.top[2], T.top[1] + 0.2, 0); st.run(0.5)
          const n0 = st.rings.length, m0 = st.plays.length
          const seen = new Set()
          let phase = 'out', t0 = 0
          st.run(14, (i) => {
            seen.add(S.move)
            if (phase === 'out') {
              st.toward(Math.cos(a), Math.sin(a), 0.4)
              if (S.move === 'air') phase = 'back'
            } else if (phase === 'back') {
              // 回身往石峰里推：抓住崖壁
              st.toward(T.top[0] - S.position.x, T.top[2] - S.position.z, 1)
              if (S.move === 'climb') phase = 'up'
              // 伸手就够着了崖沿：直接翻上来（不经过攀爬）
              if (S.move === 'ground' && seen.has('mantle') && S.position.y > T.top[1] - 1.3) { phase = 'done'; t0 = i }
              if (S.position.y < T.top[1] - 6) return false
            } else if (phase === 'up') {
              lb.move(0, 1)
              if (S.move === 'ground' && st.hd(T) < T.crownR + 0.5 && S.position.y > T.top[1] - 1.3) { phase = 'done'; t0 = i }
            } else if (i - t0 > 40) return false
          })
          st.reset()
          const r = st.since(n0, m0)
          out.push({ name, k, phase, moves: [...seen].join(','), rings: r.rings.length, vol: r.plays[0] ? r.plays[0].vol : null })
          if (phase === 'done' && seen.has('mantle')) return out
        }
      }
      return out`)
    const ok = mt.find((m) => m.phase === 'done' && m.moves.includes('mantle'))
    for (const m of mt) console.log(`  ${m.name} 方向 ${m.k}：${m.phase}（${m.moves}）响 ${m.rings} 声${m.vol !== null ? '，音量 ' + r2(m.vol) : ''}`)
    t.expect(!!ok, '找到一处能从外沿下去、再爬回来翻上顶的地方')
    if (ok) t.expect(ok.rings === 1 && ok.vol !== null && ok.vol < 0.45, `翻上顶：轻轻一叩（${ok.rings} 声，音量 ${ok.vol}）`)
  }

  // ── 声音真的出来 ──
  if (want('audio')) {
    console.log('\n声音（解锁 AudioContext，走近石林）')
    await t.eval('game.audio.unlock()')
    const T = (await t.eval(`return window.__st.top('问云')`)).top
    await t.eval(`lb.teleport(${T[0]}, ${T[2]}, ${T[1] + 0.3}, 0); window.__st.run(2.5); return true`)
    // 合成在 Worker 里：按真实时间等一会儿，期间照常推进（prewarm 每 2 秒一次）
    const ready = await t.eval(`
      const eng = game.audio.engine
      const qing = () => [...eng.bank.map.values()].filter((h) => h.spec.kind === 'qing')
      for (let k = 0; k < 40; k++) {
        await new Promise((r) => setTimeout(r, 250))
        lb.advance(0.25)
        const q = qing()
        if (q.length >= 13 && q.every((h) => h.state === 2)) break
      }
      const q = qing()
      return { n: q.length, ready: q.filter((h) => h.state === 2).length, thin: q.filter((h) => h.spec.thin).length,
        bytes: q.reduce((s, h) => s + h.bytes, 0), mode: eng.bank.mode }`)
    console.log(`  石声缓冲：${ready.ready}/${ready.n} 就绪（泛音 ${ready.thin} 个，${(ready.bytes / 1e6).toFixed(1)} MB，${ready.mode}）`)
    t.expect(ready.n === 13 && ready.ready === 13 && ready.thin === 0, `有全部颜料时十三块石头的声音都备好了、没有泛音（${ready.ready}/${ready.n}，泛音 ${ready.thin}）`)
    const voiced = await t.eval(`
      const eng = game.audio.engine, st = window.__st
      const log = []
      const p0 = eng.mx.play.bind(eng.mx)
      eng.mx.play = (bus, buf, o) => { const ok = p0(bus, buf, o); log.push({ bus, dur: +buf.duration.toFixed(2), gain: +o.gain.toFixed(4), rate: +o.rate.toFixed(4), send: o.send, ok }); return ok }
      const r = st.drop('问云', 3)
      eng.mx.play = p0
      return { rings: r.rings.length, voices: log.filter((l) => l.dur > 1.5 && l.send >= 0.3) }`)
    console.log(`  落在问云：响 ${voiced.rings} 声，混音台上的石声 ${JSON.stringify(voiced.voices)}`)
    t.expect(voiced.voices.length === 1 && voiced.voices[0].ok && voiced.voices[0].bus === 'sfx', '石声真的进了混音台（音效母线）')
    t.expect(voiced.voices[0] && Math.abs(voiced.voices[0].rate - 1) < 1e-3, `不走音（回放速度 ${voiced.voices[0]?.rate}）`)
  }

  // ── 墨圈 ──
  if (want('ring')) {
    console.log('\n墨圈')
    const rr = await t.eval(`
      const st = window.__st, T = st.top('问云')
      st.drop('问云', 3)
      const mesh = game.scene.getObjectByName('fx-stone-ring')
      const a = mesh.geometry.getAttribute('aR'), b = mesh.geometry.getAttribute('aR2')
      let live = 0, rMax = 0
      for (let i = 0; i < a.count; i++) if (game.time - a.getW(i) < ${2.8} && game.time - a.getW(i) >= 0) { live++; rMax = Math.max(rMax, b.getY(i)) }
      st.run(3)
      let after = 0
      for (let i = 0; i < a.count; i++) if (game.time - a.getW(i) < ${2.8}) after++
      return { live, rMax, after, draw: lb.state().drawCalls }`)
    console.log(`  落下后活着的圈 ${rr.live}，最大半径 ${r2(rr.rMax)} 米；三秒后 ${rr.after}`)
    t.expect(rr.live >= 1 && rr.rMax > 18 && rr.rMax <= 26, `落下后有墨圈漾开到二十来米（${rr.live} 道，${r2(rr.rMax)}）`)
    t.expect(rr.after === 0, '三秒后墨圈都散了')
    if (shots) await ringShots(t)
  }

  // ── 五色配五音：只有石绿 ──
  if (want('audio')) {
    await t.open('t=0.45&pig=green&weather=clear')
    await t.eval(PAGE)
    await t.eval('game.audio.unlock()')
    const thin = await t.eval(`
      const st = window.__st, eng = game.audio.engine
      const T = st.top('藏锋')
      lb.teleport(T.top[0], T.top[2], T.top[1] + 0.3, 0); st.run(2.5)
      const log = []
      const p0 = eng.mx.play.bind(eng.mx)
      for (let k = 0; k < 30; k++) { await new Promise((r) => setTimeout(r, 200)); lb.advance(0.2) }
      // 认出是哪个缓冲：在缓冲库里找规格
      const specOf = (buf) => [...eng.bank.map.values()].find((h) => h.buffer === buf)?.spec
      eng.mx.play = (bus, buf, o) => { const sp = specOf(buf); if (sp && sp.kind === 'qing') log.push(sp.midi + (sp.thin ? '泛' : '实')); return p0(bus, buf, o) }
      const keyOf = (h) => h.spec.kind === 'qing' ? h.spec.midi + (h.spec.thin ? 't' : '') : null
      st.drop('藏锋', 3)
      const a = log.slice()
      log.length = 0
      st.drop('孤直', 3)
      const b = log.slice()
      eng.mx.play = p0
      return { jiao: a, gong: b, keys: [...eng.bank.map.values()].map(keyOf).filter(Boolean).sort() }`)
    console.log(`  只有石绿：藏锋（角）${thin.jiao.join(' ')}，孤直（宫）${thin.gong.join(' ')}；备好的：${thin.keys.join(' ')}`)
    t.expect(thin.jiao.length === 1 && thin.jiao[0] === '69实', `只有石绿时，角音（藏锋 A4）是实的（${thin.jiao}）`)
    t.expect(thin.gong.length === 1 && thin.gong[0] === '65泛', `只有石绿时，宫音（孤直 F4）只响泛音（${thin.gong}）`)
  }
}

/** 墨圈的截图：白天、夜里（远一点的镜头），跟随镜头（玩家看到的样子） */
async function ringShots(t) {
  const T = (await t.eval(`return window.__st.top('问云')`)).top
  const cam = (yawDeg, dist, up) => {
    const a = (yawDeg * Math.PI) / 180
    return [T[0] + Math.sin(a) * dist, T[1] + up, T[2] + Math.cos(a) * dist]
  }
  const view = async (name, tod, age, c, target) => {
    // 落下，在落下后 age 秒处停住，换自由镜头
    await t.eval(`
      const st = window.__st
      lb.setTime(${tod})
      lb.teleport(${T[0]}, ${T[2]}, ${T[1] + 3}, 0)
      const n0 = st.rings.length
      st.run(3, () => { if (st.rings.length > n0) return false })
      st.run(${age})
      lb.freeCam(${JSON.stringify(c)}, ${JSON.stringify(target)})
      st.run(1 / 60)
      return true`)
    await t.shot(name)
  }
  await view('sr-day', 0.42, 0.55, cam(200, 34, 16), [T[0], T[1] - 4, T[2]])
  await view('sr-day-late', 0.42, 1.5, cam(200, 34, 16), [T[0], T[1] - 4, T[2]])
  await view('sr-night', 0.93, 0.7, cam(200, 34, 16), [T[0], T[1] - 4, T[2]])
  await t.eval('lb.freeCam(null); lb.setTime(0.42); return true')
  // 跟随镜头：落下后 0.15、0.45、1.1 秒
  for (const [k, age] of [[1, 0.15], [2, 0.45], [3, 1.1]]) {
    await t.eval(`
      const st = window.__st
      lb.teleport(${T[0]}, ${T[2]}, ${T[1] + 3}, 0.6); lb.setCam(0.6, -0.3, 8)
      const n0 = st.rings.length
      st.run(3, () => { if (st.rings.length > n0) return false })
      st.run(${age})
      return true`)
    await t.shot(`sr-follow${k}`)
  }
}
