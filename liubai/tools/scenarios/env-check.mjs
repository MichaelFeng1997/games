// 天气与水模块的检查：
//   1. 天气时间表：同一种子完全一样、不同种子不一样；开头十分钟是晴→风；一小时（以及十小时）里各种天气的比例合理，雨不连下。
//   2. 上升气流：每一柱中轴上 windAt 的竖直分量 = 它的 strength。
//   3. env:phase：模拟两天，每天 dawn/day/dusk/night 各一次，顺序对。
//   4. 不每帧分配：采样堆分配（含已回收的），只算调用栈里有 src/env/ 的；以及 renderer.info.memory 前后不变。
//
//   LB_URL=… node tools/play.mjs tools/scenarios/env-check.mjs
export default async function (t) {
  await t.open('t=0.3&weather=clear')

  // ── 1. 天气时间表 ──
  const w = await t.eval(`
    const S = game.env.schedule.constructor
    const kinds = (seed, T, step = 5) => { const s = new S(seed); const out = []; for (let x = 0; x < T; x += step) out.push(s.at(x).kind); return out }
    const a = kinds(7, 3600), b = kinds(7, 3600), c = kinds(8, 3600)
    const same = a.join() === b.join()
    const differs = a.join() !== c.join()
    const first10 = [...new Set(kinds(7, 600, 1))]
    const frac = (arr) => { const f = {}; for (const k of arr) f[k] = (f[k] || 0) + 1 / arr.length; for (const k in f) f[k] = Math.round(f[k] * 1000) / 10; return f }
    // 十个种子各一小时；再一个种子十小时
    const hour = {}
    let maxRain = 0, rainRain = 0, firstRain = []
    for (let seed = 1; seed <= 10; seed++) {
      const s = new S(seed)
      s.at(3600)
      for (const k of kinds(seed, 3600)) hour[k] = (hour[k] || 0) + 1 / (720 * 10)
      for (let i = 0; i < s.segs.length; i++) {
        const g = s.segs[i]
        if (g.kind === 'rain') maxRain = Math.max(maxRain, g.end - g.start)
        if (i && g.kind === 'rain' && s.segs[i - 1].kind === 'rain') rainRain++
      }
      firstRain.push(Math.round(s.segs.find((g) => g.kind === 'rain')?.start ?? -1))
    }
    for (const k in hour) hour[k] = Math.round(hour[k] * 1000) / 10
    return { same, differs, first10, hour, ten: frac(kinds(3, 36000, 10)), maxRain: Math.round(maxRain), rainRain, firstRain }
  `)
  t.expect(w.same, '同一种子的天气时间表完全一样')
  t.expect(w.differs, '不同种子的天气时间表不一样')
  t.expect(w.first10.join() === 'clear,breeze' || w.first10.join() === 'clear', `开头十分钟：${w.first10.join(' → ')}`)
  t.expect((w.hour.rain ?? 0) > 3 && (w.hour.rain ?? 0) < 20, `十个种子各一小时：${JSON.stringify(w.hour)}（%）`)
  t.expect((w.ten.rain ?? 0) < 18 && (w.ten.clear ?? 0) > 30, `一个种子十小时：${JSON.stringify(w.ten)}（%）`)
  t.expect(w.maxRain <= 170 && w.rainRain === 0, `最长一场雨 ${w.maxRain} 秒，雨后接雨 ${w.rainRain} 次`)
  console.log(`  每个种子第一场雨开始于（秒）：${w.firstRain.join(' ')}`)

  // 实际跑一小时（时间表 + 晨雾 + 缓动）：报出来的天气各占多少，湿度会干
  const live = await t.eval(`
    const e = game.env
    e.timeScale = 1
    const f = {}
    let wetMax = 0, rainMax = 0
    // 只推进模拟，不渲染（无界面的 Chrome 用软件渲染，渲一帧要好几百毫秒）
    const n = 3600 / 2
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 20; k++) game.step(0.1)
      f[e.weather] = (f[e.weather] || 0) + 1 / n
      wetMax = Math.max(wetMax, e.wetness)
      rainMax = Math.max(rainMax, e.rain)
    }
    for (const k in f) f[k] = Math.round(f[k] * 1000) / 10
    return { f, wetMax: wetMax.toFixed(2), rainMax: rainMax.toFixed(2), wetNow: e.wetness.toFixed(2) }
  `)
  console.log(`  实跑一小时（种子 1，从 t=0.3 起）：${JSON.stringify(live.f)}%，最大雨量 ${live.rainMax}，最大湿度 ${live.wetMax}`)
  t.expect(Object.keys(live.f).length >= 2, '一小时里天气有变化')

  // ── 2. 上升气流的中轴 ──
  await t.open('t=0.4&weather=clear')
  const ups = await t.eval(`
    const e = game.env, V = game.player.state.position.constructor
    const p = new V(), o = new V()
    return game.world.layout.updrafts.map((u) => {
      const ys = [0.1, 0.3, 0.5, 0.7].map((f) => { p.set(u.pos.x, u.pos.y + u.height * f, u.pos.z); e.windAt(p, o); return o.y })
      return { s: u.strength, min: Math.min(...ys), max: Math.max(...ys) }
    })
  `)
  const bad = ups.filter((u) => Math.abs(u.min - u.s) > 0.02 * u.s || Math.abs(u.max - u.s) > 0.02 * u.s)
  t.expect(bad.length === 0, `${ups.length} 柱上升气流，中轴（高 10%–70%）windAt.y = strength（误差 < 2%）` + (bad.length ? `：不对的 ${JSON.stringify(bad)}` : ''))

  // ── 3. env:phase ──
  const ph = await t.eval(`
    const e = game.env
    const seq = []
    const off = game.events.on('env:phase', (x) => seq.push(x.phase))
    e.timeScale = 20
    for (let i = 0; i < 2 * 1200 / 20 * 30; i++) game.step(1 / 30)
    e.timeScale = 1
    if (typeof off === 'function') off()
    return seq
  `)
  const order = ['dawn', 'day', 'dusk', 'night']
  let okOrder = ph.length >= 7
  for (let i = 1; i < ph.length; i++) if (order[(order.indexOf(ph[i - 1]) + 1) % 4] !== ph[i]) okOrder = false
  t.expect(okOrder, `模拟两天的 env:phase：${ph.join(' ')}`)

  // ── 4. 不每帧分配 ──
  await t.open('pos=36,-160&cam=0.3,0.05,7&t=0.0&weather=rain&pig=all')
  await t.advance(3)
  const cdp = await t.page.context().newCDPSession(t.page)
  await cdp.send('HeapProfiler.enable')
  await cdp.send('HeapProfiler.collectGarbage')
  const mem0 = await t.eval(`return { ...game.renderer.info.memory }`)
  const heap0 = (await cdp.send('Runtime.getHeapUsage')).usedSize
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 512, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
  // 十分钟（模拟）：天气轮一遍、风起风落、萤火换家、鹤起落、雁飞过；每 20 秒渲一帧
  await t.eval(`
    const e = game.env
    e.life.skeinT = 0; e.life.fishT = 0
    const kinds = ['rain', 'mist', 'breeze', 'clear']
    for (let i = 0; i < 600; i++) {
      if (i % 150 === 0) e.setWeather(kinds[(i / 150) % 4], false)
      for (let k = 0; k < 30; k++) game.step(1 / 30)
      // 每 20 秒渲一帧（软件渲染很慢；渲染路径上的分配也一并算进去）
      if (i % 20 === 0) game.render()
    }
    return 1
  `)
  const { profile } = await cdp.send('HeapProfiler.stopSampling')
  await cdp.send('HeapProfiler.collectGarbage')
  const heap1 = (await cdp.send('Runtime.getHeapUsage')).usedSize
  const mem1 = await t.eval(`return { ...game.renderer.info.memory }`)
  // 调用栈里有 /src/env/ 的分配（按函数归总）
  const byFn = {}
  const byFile = {}
  let envBytes = 0
  let total = 0
  const walk = (node, inEnv, stack) => {
    const url = node.callFrame.url || ''
    const here = url.includes('/src/env/')
    const fn = here ? `${node.callFrame.functionName || '(anon)'} ${url.split('/src/env/')[1].split('?')[0]}:${node.callFrame.lineNumber + 1}` : null
    const st = fn ? fn : stack
    const self = node.selfSize || 0
    total += self
    const file = (url.split('/src/')[1] || url.split('/').pop() || '(native)').split('?')[0]
    byFile[file] = (byFile[file] || 0) + self
    if (inEnv || here) {
      envBytes += self
      byFn[st] = (byFn[st] || 0) + self
    }
    for (const c of node.children || []) walk(c, inEnv || here, st)
  }
  walk(profile.head, false, null)
  const top = Object.entries(byFn).sort((a, b) => b[1] - a[1]).slice(0, 6)
  const perFrame = envBytes / (600 * 30)
  console.log(`  十分钟（18000 步）里 src/env 的分配：共 ${(envBytes / 1024).toFixed(1)} KB，平均每步 ${perFrame.toFixed(1)} 字节（全部 JS 分配 ${(total / 1048576).toFixed(1)} MB）`)
  for (const [k, v] of top) console.log(`    ${(v / 1024).toFixed(1)} KB  ${k}`)
  const topFiles = Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 6)
  console.log('  全部 JS 分配按文件（自身）：' + topFiles.map(([k, v]) => `${k} ${(v / 1048576).toFixed(0)} MB`).join('，'))
  // 这里剩下的是 V8 的数字装箱（double 跨过没被内联的调用），不是对象；只要求它很小、而且堆不涨
  // 只看绝对量：布料不再每步分配两百多 KB 以后，全部 JS 分配小了一个量级，“占比”已经说明不了问题
  t.expect(perFrame < 4096, `env/fx 每步的临时分配 ${perFrame.toFixed(0)} 字节（占全部 JS 分配的 ${((envBytes / total) * 100).toFixed(2)}%）`)
  t.expect(heap1 - heap0 < 1.5 * 1048576, `十分钟后 GC 过的堆只涨了 ${((heap1 - heap0) / 1048576).toFixed(2)} MB`)
  t.expect(mem0.geometries === mem1.geometries && mem0.textures === mem1.textures, `renderer.info.memory 前后：几何体 ${mem0.geometries}→${mem1.geometries}，贴图 ${mem0.textures}→${mem1.textures}`)
}
