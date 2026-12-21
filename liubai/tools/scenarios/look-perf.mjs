// 量帧时：在几个机位各渲染若干帧，每帧之后读回一个像素（等 GPU 画完）。报 p10 与中位数（GPU 频率抖动只会让它变慢，p10 更稳）。
// 浏览器支持 EXT_disjoint_timer_query_webgl2 时，另报每帧的 GPU 时间（中位数，只算 GPU 上画这一帧的时间）。
//
//   node tools/play.mjs tools/scenarios/look-perf.mjs --size 2560x1440 [--views spawn,mid,climbQ] [--q "t=0.4&pig=all"] [--n 40] [--ab rock|fxaa]
//
// --ab rock：同一页里交替量“近看山石分面开 / 关”（地形材质的 uRockOn）；--ab fxaa：交替量抗锯齿开 / 关（最后一遍的 uFxaa）。
// 机器上别的东西抢 GPU 时也比得出差值。（只写 --ab 等于 --ab rock）
//
// 机位名取自 look.mjs 的 VIEWS（自由相机）和 NEAR（主角在场的近景）。只量渲染，不推进模拟。

import { NEAR, VIEWS } from './look.mjs'

export default async function (t, args) {
  const names = String(args.views || 'spawn,mid,peak,climbQ,climbE,shoulder,pool').split(',')
  const base = String(args.q || 't=0.4&pig=all')
  const n = Number(args.n || 40)
  const ab = args.ab ? (args.ab === true ? 'rock' : String(args.ab)) : ''
  const rows = []
  let first = true
  for (const v of names) {
    // 第一个机位先多空跑一些帧（着色器编译、GPU 升频），不然第一格的数偏大
    const warm = first ? 90 : 8
    first = false
    const near = NEAR[v]
    await t.open(`${base}&${near ? near[0] : VIEWS[v]}`)
    if (near && near[1]) await t.eval(near[1])
    await t.advance(0.5)
    const r = await t.eval(`
      const gl = game.renderer.getContext()
      const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2')
      const px = new Uint8Array(4)
      const terrain = game.scene.getObjectByName('terrain')
      const sw = ${JSON.stringify(ab)} === 'fxaa' ? game.pipeline.finalMat.uniforms.uFxaa : ${JSON.stringify(ab)} === 'rock' ? terrain && terrain.material.uniforms.uRockOn : null
      const times = [[], []]
      const gpu = [[], []]
      const pending = []
      for (let i = 0; i < ${n} * 2 + ${warm}; i++) {
        const k = sw ? i & 1 : 0
        if (sw) sw.value = 1 - k
        let q = null
        if (tq && i >= ${warm}) { q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q) }
        const t0 = performance.now()
        lb.render()
        if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push([q, k]) }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
        if (i >= ${warm}) times[k].push(performance.now() - t0)
      }
      if (sw) sw.value = 1
      // 查询结果要过几帧才有
      for (let tries = 0; tries < 60 && pending.some(([q]) => !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)); tries++) await new Promise((r) => setTimeout(r, 16))
      const disjoint = tq ? gl.getParameter(tq.GPU_DISJOINT_EXT) : true
      for (const [q, k] of pending) {
        if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) gpu[k].push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6)
        gl.deleteQuery(q)
      }
      const st = (a) => { a.sort((x, y) => x - y); return a.length ? [a[Math.floor(a.length * 0.1)], a[a.length >> 1]] : [0, 0] }
      const info = game.renderer.info.render
      return { on: st(times[0]), off: st(times[1]), gOn: st(gpu[0]), gOff: st(gpu[1]), hasGpu: gpu[0].length > 0, calls: info.calls, tris: info.triangles }
    `)
    const f = (x) => x.toFixed(2)
    const g = (x) => (r.hasGpu ? ` gpu ${f(x[1])}` : '')
    rows.push(
      `${v.padEnd(10)} p10 ${f(r.on[0])} ms  med ${f(r.on[1])} ms${g(r.gOn)}` +
        (ab ? `   | ${ab} 关: p10 ${f(r.off[0])} med ${f(r.off[1])}${g(r.gOff)}` : '') +
        `   ${r.calls} calls ${(r.tris / 1e6).toFixed(2)} M tris`,
    )
  }
  if (!rows.some((r) => r.includes('gpu'))) rows.push('（这个浏览器没有 EXT_disjoint_timer_query_webgl2：只有读回像素的总帧时）')
  console.log(rows.join('\n'))
}
