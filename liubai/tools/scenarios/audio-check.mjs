// 声音在真游戏里的检查：解锁、出声与静音、所有事件与名字、压力、暂停、长时间运行不泄漏。
//   LB_URL=… node tools/play.mjs tools/scenarios/audio-check.mjs
//
// 无界面 Chrome 带 --autoplay-policy=no-user-gesture-required 启动，所以不用真的点一下也能解锁；
// 它也带 --mute-audio，但那只是不送到声卡，AudioContext 照常运转，AnalyserNode 照常读得到信号。
//
// 试玩模式（harness=1）里游戏不自己跑；要让声音“活”起来，就得按真实时间一帧一帧地推进模拟——
// 这里的 live() 就是这样做的，同时在每帧读一次总输出的电平与峰值。

const dbfs = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity)
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : String(v))

/** 页面里：按真实时间推进模拟 seconds 秒（每 1/30 秒一步），期间每帧量一次输出。 */
const LIVE = `
  window.__audioLive = (seconds, onFrame) => new Promise((resolve) => {
    const lb = window.__lb
    const a = lb.game.audio
    const mx = a.engine && a.engine.mx
    const buf = new Float32Array(2048)
    let maxRms = 0, sumRms = 0, n = 0, peak = 0, maxVoices = 0
    const t0 = performance.now()
    let k = 0
    const id = setInterval(() => {
      try {
        if (onFrame) onFrame(k++)
        lb.advance(1 / 30, 30)
      } catch (e) {
        console.error('[audio-check] ' + (e && e.stack || e))
      }
      if (mx) {
        const r = a.level()
        maxRms = Math.max(maxRms, r)
        sumRms += r
        n++
        mx.analyser.getFloatTimeDomainData(buf)
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]))
        maxVoices = Math.max(maxVoices, mx.voices())
      }
      if (performance.now() - t0 > seconds * 1000) {
        clearInterval(id)
        resolve({ maxRms, meanRms: n ? sumRms / n : 0, peak, maxVoices, frames: n })
      }
    }, 33)
  })
`

export default async function (t) {
  await t.open('t=0.3&weather=clear')
  await t.eval(LIVE)
  const live = (seconds, onFrame = 'null') => t.eval(`return await window.__audioLive(${seconds}, ${onFrame})`)
  const stats = () => t.eval('return game.audio.stats()')

  // ── 解锁之前：一切都是安静的空操作 ──
  const pre = await t.eval(`
    const a = game.audio
    let threw = null
    try {
      a.play('seal'); a.play('没有这个名字'); a.play('ui.tick', { volume: NaN, pos: null, pitch: -3 }); a.setMaster(0.8)
      game.events.emit('player:step', { pos: game.player.state.position.clone(), surface: 'rock', sprint: false })
    } catch (e) { threw = String(e) }
    return { unlocked: a.unlocked, engine: a.engine, threw, stats: a.stats(), level: a.level() }`)
  t.expect(!pre.unlocked && pre.engine === null && pre.stats === null, '解锁之前没有创建 AudioContext')
  // 录音：开场要用的（脚步、纸、出生地的床）登记在 g.assets 里，第一帧之前就解好了（解码不需要 AudioContext）
  const early = await t.eval('return game.audio.samples()')
  console.log(`    第一帧之前就绪的录音：${early.ready.join(' ')}（解码后 ${(early.decodedBytes / 1048576).toFixed(1)} MB）`)
  t.expect(['foley', 'paper', 'wind-grass', 'wind-gust'].every((id) => early.ready.includes(id)), '脚步、纸、出生地的风（草间、阵风）在第一帧之前就绪')
  t.expect(early.failed.length === 0, `录音没有载入失败（${early.failed.join(' ')}）`)
  t.expect(pre.threw === null && pre.level === 0, `解锁之前调用 play/setMaster/发事件都不抛异常（${pre.threw}）`)

  // ── 解锁 ──
  const t0 = Date.now()
  await t.eval('game.audio.unlock(); game.audio.unlock()')
  let st = null
  let running = false
  for (let i = 0; i < 120; i++) {
    await t.page.waitForTimeout(250)
    const r = await t.eval(`return { state: game.audio.engine && game.audio.engine.mx.ctx.state, s: game.audio.stats() }`)
    running = r.state === 'running'
    st = r.s
    if (running && st && st.bank.pending === 0 && st.bank.ready > 50) break
  }
  const readyMs = Date.now() - t0
  t.expect(running, 'AudioContext 在运行')
  t.expect(st && st.bank.mode === 'worker', `合成在 Worker 里进行（${st && st.bank.mode}）`)
  t.expect(st && st.bank.failed === 0, `素材合成没有失败（${st && st.bank.failed}）`)
  t.expect(st && st.bank.pending === 0, `预合成在 ${(readyMs / 1000).toFixed(1)} 秒内完成：${st && st.bank.ready} 个缓冲，${st && (st.bank.totalBytes / 1e6).toFixed(1)} MB`)
  const recSteps = await t.eval("return ['step.grass', 'step.sand', 'step.wood', 'cloth', 'scroll.open'].map((n) => game.audio.engine.sfx.usesRecording(n))")
  t.expect(recSteps.every(Boolean), `脚步、衣袂、卷轴用的是录音（${recSteps.join(' ')}）`)
  // ── 站着：环境的床应当在（风的底、湖水），而且不吵 ──
  let m = await live(4)
  const s1 = await stats()
  // 固定节点：第一帧之后就全部建好了（阵风的控制信号在第一帧才起），之后不该再变
  const nodes0 = s1.staticNodes
  console.log(`    站在出生点：均方根最大 ${f1(dbfs(m.maxRms))} dBFS，平均 ${f1(dbfs(m.meanRms))}，峰值 ${f1(dbfs(m.peak))}，床 ${s1.beds} 条`)
  t.expect(m.maxRms > 10 ** (-72 / 20), `站着不动时有环境声（${f1(dbfs(m.maxRms))} dBFS）`)
  t.expect(m.peak < 10 ** (-12 / 20), `站着不动时不吵（峰值 ${f1(dbfs(m.peak))} dBFS）`)
  t.expect(s1.beds >= 1, `至少有一条环境的床在循环（${s1.beds}）`)
  console.log(`    出生点正在循环的录音床：${s1.recordedBeds.join(' ')}`)
  t.expect(s1.recordedBeds.includes('wind-grass'), `出生点的床用的是录音（${s1.recordedBeds.join(' ')}）`)

  // ── 走：脚步出声 ──
  await t.call('move', 0, 1)
  const before = (await stats()).created
  m = await live(3)
  await t.call('move', 0, 0)
  const walked = (await stats()).created - before
  console.log(`    走三秒：新发声 ${walked} 个，峰值 ${f1(dbfs(m.peak))} dBFS`)
  t.expect(walked >= 4, `走路时有脚步声（${walked} 个发声）`)

  // ── 总音量与静音 ──
  await t.eval('game.audio.setMaster(0)')
  m = await live(1.2)
  const quiet = await t.eval('return game.audio.level()')
  t.expect(quiet < 1e-5, `setMaster(0) 之后无声（${f1(dbfs(quiet))} dBFS）`)
  await t.eval('game.audio.setMaster(1)')
  m = await live(1.5)
  t.expect(m.maxRms > 10 ** (-72 / 20), `setMaster(1) 之后声音回来（${f1(dbfs(m.maxRms))} dBFS）`)

  // ── 暂停：世界淡出；暂停菜单里的界面声音照常响；恢复后回来 ──
  await t.eval('game.paused = true')
  await t.page.waitForTimeout(1200)
  const paused = await t.eval('return { state: game.audio.engine.mx.ctx.state, level: game.audio.level(), p: game.audio.stats().paused }')
  t.expect(paused.p, '暂停被声音系统察觉（主循环停了，靠定时器盯着）')
  t.expect(paused.level < 1e-5, `暂停时世界无声（${f1(dbfs(paused.level))} dBFS）`)
  // 暂停菜单里翻一页纸：界面母线不受暂停影响
  const uiLevel = await t.eval(`
    game.audio.play('ui.paper')
    let best = 0
    for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 25)); best = Math.max(best, game.audio.level()) }
    return best`)
  t.expect(uiLevel > 10 ** (-70 / 20), `暂停菜单里的界面声音听得见（${f1(dbfs(uiLevel))} dBFS）`)
  await t.eval('game.paused = false')
  m = await live(1.5)
  t.expect(m.maxRms > 10 ** (-72 / 20), `恢复后声音回来（${f1(dbfs(m.maxRms))} dBFS）`)
  // 切走标签页：无界面 Chrome 里没法真的隐藏，就把 document.hidden 盖成 true 再发 visibilitychange——
  // 走的是和真浏览器一样的路（index.ts 的监听 + 慢定时器）。应当淡出并挂起时钟；切回来恢复。
  await t.eval(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))`)
  await t.page.waitForTimeout(1200)
  const hid = await t.eval('return { state: game.audio.engine.mx.ctx.state, level: game.audio.level() }')
  t.expect(hid.state === 'suspended', `标签页隐藏时时钟挂起（${hid.state}）`)
  t.expect(hid.level < 1e-5, `标签页隐藏时无声（${f1(dbfs(hid.level))} dBFS）`)
  await t.eval(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`)
  m = await live(1.5)
  const resumed = await t.eval('return game.audio.engine.mx.ctx.state')
  t.expect(resumed === 'running' && m.maxRms > 10 ** (-72 / 20), `切回来后时钟走、声音回来（${resumed}，${f1(dbfs(m.maxRms))} dBFS）`)

  // ── 后备：动作模块只发 player:state 时，伞、抓岩、入水也有声音；专门的事件和状态切换一起来时只响一声 ──
  const fb = await t.eval(`
    const e = game.events
    const mx = game.audio.engine.mx
    const P = () => game.player.state.position.clone()
    const c = () => mx.poolStats().sfx.created
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const count = async (fn) => { await wait(700); const a = c(); fn(); return c() - a }
    return {
      glideState: await count(() => e.emit('player:state', { from: 'air', to: 'glide' })),
      glideBoth: await count(() => { e.emit('glide:open', {}); e.emit('player:state', { from: 'air', to: 'glide' }) }),
      closeBoth: await count(() => { e.emit('player:state', { from: 'glide', to: 'air' }); e.emit('glide:close', {}) }),
      grabState: await count(() => e.emit('player:state', { from: 'ground', to: 'climb' })),
      grabBoth: await count(() => { e.emit('player:state', { from: 'air', to: 'climb' }); e.emit('climb:grab', { pos: P() }) }),
      swimBoth: await count(() => { e.emit('water:enter', { pos: P(), speed: 3 }); e.emit('player:state', { from: 'air', to: 'swim' }) }),
    }`)
  console.log(`    后备与去重（新发声数）：${JSON.stringify(fb)}`)
  t.expect(fb.glideState === 1 && fb.grabState === 1, `只有状态切换时也出声（伞 ${fb.glideState}，抓岩 ${fb.grabState}）`)
  t.expect(fb.glideBoth === 1 && fb.closeBoth === 1 && fb.grabBoth === 1 && fb.swimBoth === 1, '专门事件与状态切换同时到时只响一声')

  // ── 每一个事件、每一个名字（含不认识的、参数离谱的）都不抛异常 ──
  const names = await t.eval('return game.audio.names')
  console.log(`    play() 认识的名字：${names.join(' ')}`)
  const all = await t.eval(`
    const a = game.audio
    const e = game.events
    const P = () => game.player.state.position.clone()
    const errs = []
    const tryIt = (label, fn) => { try { fn() } catch (x) { errs.push(label + ': ' + x) } }
    const ev = [
      ['player:jump', { pos: P() }],
      ['player:land', { pos: P(), speed: 3, surface: 'grass' }],
      ['player:land', { pos: P(), speed: 25, surface: 'rock' }],
      ['player:land', { pos: P(), speed: NaN, surface: 'nope' }],
      ...['grass', 'earth', 'rock', 'sand', 'wood', 'water'].flatMap((s) => [
        ['player:step', { pos: P(), surface: s, sprint: false }],
        ['player:step', { pos: P(), surface: s, sprint: true }],
      ]),
      ['player:state', { from: 'ground', to: 'slide' }],
      ['player:state', { from: 'climb', to: 'mantle' }],
      ['player:state', { from: 'climb', to: 'air' }],
      ['player:exhausted', {}],
      ['player:respawn', { pos: P() }],
      ['climb:grab', { pos: P() }],
      ['climb:leap', { pos: P() }],
      ['glide:open', {}],
      ['glide:close', {}],
      ['water:enter', { pos: P(), speed: 2 }],
      ['water:enter', { pos: P(), speed: 15 }],
      ['water:exit', { pos: P() }],
      ['pigment:near', { id: 'blue' }],
      ['pigment:near', { id: null }],
      ['landmark:discover', { id: 'x', name: '某亭', kind: 'pavilion' }],
      ['landmark:discover', { id: 'y', name: '某峰', kind: 'peak' }],
      ['env:phase', { phase: 'dawn' }],
      ['env:phase', { phase: 'dusk' }],
      ['env:phase', { phase: 'night' }],
      ['env:weather', { kind: 'rain' }],
      ['ui:map', { open: true }],
      ['ui:map', { open: false }],
      ['game:start', {}],
      ['edge:near', { amount: 0.3 }],
      ['edge:near', { amount: NaN }],
      ['edge:near', { amount: 0 }],
    ]
    for (const [name, payload] of ev) tryIt(name, () => e.emit(name, payload))
    const v = new game.player.state.position.constructor(10, 5, -3)
    for (const n of [...a.names, 'step.rock', 'umbrella.open', '', 'nope', 'ui.', null, undefined, 42]) {
      tryIt('play ' + n, () => a.play(n))
      tryIt('play+opts ' + n, () => a.play(n, { volume: 0.5, pos: v, pitch: 1.3 }))
      tryIt('play+bad ' + n, () => a.play(n, { volume: Infinity, pos: { x: NaN, y: 0, z: 1e9 }, pitch: 0 }))
    }
    tryIt('setMaster NaN', () => a.setMaster(NaN))
    tryIt('setMaster -1', () => a.setMaster(-1))
    tryIt('setMaster 1', () => a.setMaster(1))
    return errs`)
  t.expect(all.length === 0, `所有事件与 play() 名字都不抛异常${all.length ? '：' + all.slice(0, 3).join('；') : ''}`)
  m = await live(2)
  t.expect(Number.isFinite(m.peak) && m.peak < 0.99, `乱发一通之后输出仍然有限、不削波（峰值 ${f1(dbfs(m.peak))} dBFS）`)

  // ── 压力：一秒里几百个脚步、落地、水花 ──
  const cap = (await stats()).voiceCap
  const s2 = await stats()
  m = await live(
    1.5,
    `(k) => {
      const e = window.__lb.game.events
      const p = window.__lb.game.player.state.position
      for (let i = 0; i < 12; i++) e.emit('player:step', { pos: p, surface: ['rock', 'wood', 'sand'][i % 3], sprint: i % 2 === 0 })
      for (let i = 0; i < 6; i++) e.emit('player:land', { pos: p, speed: 4 + i * 4, surface: 'wood' })
      e.emit('water:enter', { pos: p, speed: 14 })
      e.emit('climb:grab', { pos: p })
      e.emit('glide:open', {})
      window.__lb.game.audio.play('seal')
      window.__lb.game.audio.play('chime')
    }`,
  )
  const s3 = await stats()
  console.log(`    压力：同时发声 ≤${m.maxVoices}（上限 ${cap}），新建 ${s3.created - s2.created}，顶替 ${s3.stolen - s2.stolen}，放弃 ${s3.dropped - s2.dropped}，峰值 ${f1(dbfs(m.peak))} dBFS`)
  t.expect(m.maxVoices <= cap, `压力之下同时发声数不超过上限（${m.maxVoices} ≤ ${cap}）`)
  t.expect(m.peak < 0.99, `压力之下不削波（峰值 ${f1(dbfs(m.peak))} dBFS）`)
  t.expect(s3.created - s2.created < 600, `同名声音有最小间隔：一秒半里只新建了 ${s3.created - s2.created} 个音源`)

  // ── 晕色：研色 → 底 → 铺满（真实时间里听一段：前 7 秒） ──
  await t.eval("game.audio.engine.washNow('red')")
  m = await live(7)
  const w = await stats()
  console.log(`    晕色（朱砂）前 7 秒：均方根最大 ${f1(dbfs(m.maxRms))} dBFS，峰值 ${f1(dbfs(m.peak))}，正在晕色 ${w.washActive}`)
  t.expect(w.washActive, '晕色进行中')
  t.expect(m.maxRms > 10 ** (-40 / 20), `晕色听得见（${f1(dbfs(m.maxRms))} dBFS）`)

  // ── 音乐：手动起一句 ──
  await t.eval("game.audio.engine.cue('dawn')")
  m = await live(3)
  const mu = await stats()
  t.expect(mu.music.cues >= 1 && mu.music.last && mu.music.last.notes > 0, `音乐能起奏（${mu.music.last && mu.music.last.kind}，${mu.music.last && mu.music.last.notes} 个音）`)

  // ── 长时间运行：模拟五分钟的游戏（走走停停、上天下水、音乐与晕色），之后不该有东西越积越多 ──
  const longRun = `(k) => {
    const lb = window.__lb
    const g = lb.game
    const e = g.events
    const p = g.player.state.position
    lb.move(Math.sin(k * 0.013), Math.cos(k * 0.011))
    if (k % 9 === 0) e.emit('player:step', { pos: p, surface: ['grass', 'rock', 'earth', 'wood', 'sand'][(k / 9) % 5 | 0], sprint: k % 2 === 0 })
    if (k % 70 === 5) e.emit('player:jump', { pos: p })
    if (k % 70 === 30) e.emit('player:land', { pos: p, speed: 6 + (k % 13), surface: 'rock' })
    if (k % 300 === 100) { e.emit('glide:open', {}); }
    if (k % 300 === 160) e.emit('glide:close', {})
    if (k % 400 === 200) { e.emit('water:enter', { pos: p, speed: 8 }); }
    if (k % 400 === 260) e.emit('water:exit', { pos: p })
    if (k % 500 === 50) g.audio.engine.cue(['dawn', 'ridge', 'arrive', 'night', 'rest'][(k / 500) % 5 | 0])
    if (k % 2000 === 1000) g.audio.engine.washNow(['green', 'blue', 'gold'][(k / 2000) % 3 | 0])
    if (k % 600 === 300) e.emit('env:phase', { phase: (k / 600) % 2 ? 'dusk' : 'dawn' })
    if (k % 150 === 75) g.audio.play(['ui.tick', 'ui.paper', 'seal', 'brush', 'chime', 'ui.confirm'][(k / 150) % 6 | 0])
  }`
  // 真实时间 75 秒、模拟时间按 4 倍速走（每帧推进 1/30 秒却只等 1/120 秒的话帧会挤在一起，
  // 所以改成：真实时间里一帧一帧地走，同时把一天的时间流速调快，让昼夜、天气都过一遍）
  await t.call('setTimeScale', 16)
  await t.eval("lb.setWeather('rain')")
  const memo = []
  for (let round = 0; round < 5; round++) {
    m = await live(15, longRun.replace('(k) => {', `(k0) => { const k = k0 + ${round * 450};`))
    const s = await stats()
    memo.push(s)
    console.log(
      `    第 ${(round + 1) * 15} 秒：发声 ${s.voices}（最多 ${m.maxVoices}），床 ${s.beds}，固定节点 ${s.staticNodes}，` +
        `缓冲 ${s.bank.buffers}（临时 ${(s.bank.lruBytes / 1e6).toFixed(1)} MB，共 ${(s.bank.totalBytes / 1e6).toFixed(1)} MB），音乐 ${s.music.cues} 句，峰值 ${f1(dbfs(m.peak))} dBFS`,
    )
    console.log(
      `      录音：解码后常驻 ${(s.samples.decodedBytes / 1048576).toFixed(1)} MB（最高 ${(s.samples.peakBytes / 1048576).toFixed(1)} MB），` +
        `载入 ${s.samples.loads} 次、放掉 ${s.samples.releases} 次；在用的床 ${s.recordedBeds.join(' ') || '无'}；已解码 ${s.samples.ready.join(' ')}`,
    )
    if (round === 2) await t.eval("lb.setWeather('clear')")
  }
  await t.call('move', 0, 0)
  await t.call('setTimeScale', 1)
  // 静下来之后
  m = await live(6)
  const end = await stats()
  t.expect(end.staticNodes === nodes0, `固定节点数没有变（${nodes0} → ${end.staticNodes}）`)
  t.expect(end.bank.lruBytes <= 28 * 1024 * 1024, `临时缓冲在预算之内（${(end.bank.lruBytes / 1e6).toFixed(1)} MB）`)
  t.expect(end.bank.failed === 0, '长时间运行中没有素材合成失败')
  // 录音解码后的内存：按所在之处载入、闲置后放掉，最高水位不过 50 MB（压缩的字节另有约 4 MB 常驻）
  console.log(`    录音解码后的内存：此刻 ${(end.samples.decodedBytes / 1048576).toFixed(1)} MB，最高 ${(end.samples.peakBytes / 1048576).toFixed(1)} MB（预算 ${(end.samples.budget / 1048576).toFixed(0)} MB）`)
  t.expect(end.samples.peakBytes <= 50 * 1048576, `录音解码后的内存最高 ${(end.samples.peakBytes / 1048576).toFixed(1)} MB，不过 50 MB`)
  t.expect(end.samples.failed.length === 0, `长时间运行中没有录音载入失败（${end.samples.failed.join(' ')}）`)
  const grow = memo[4].bank.buffers - memo[1].bank.buffers
  t.expect(grow < 120, `缓冲数没有失控地增长（后三轮增加 ${grow} 个）`)
  t.expect(end.voices <= 12, `静下来之后发声池放空（还剩 ${end.voices}）`)
  t.expect(Math.max(...memo.map((s) => s.voices)) <= cap, '全程同时发声数不超过上限')
}
