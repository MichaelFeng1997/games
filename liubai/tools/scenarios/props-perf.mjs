// 布景的开销：几个视点（卷首、林中、万笏台望石林、主峰顶、湖心亭、竹里馆）上，
// 整个画面与“只算布景”的 draw call、三角形（布景 = 整个画面 − 把布景藏起来的画面）。
//
//   node tools/play.mjs tools/scenarios/props-perf.mjs --size 2560x1440
//
// 预算：布景 ≤ 60 个 draw call、≤ 1.2 M 三角形（最坏的视点）。
// 每行还有一帧的毫秒数（读回一个像素同步后量，有布景 / 没布景），看布景到底占多少 GPU。
const VIEWS = {
  spawn: [-6, 4.2, 206, -6, 6, 150, 55],
  forest: [-318, 20, 30, -330, 14, 70, 60],
  pillarVista: [-290, 68, -130, -170, 40, -150, 55],
  pillarsLow: [-160, 6, -110, -190, 30, -170, 60],
  summit: [55, 216, -300, 0, 60, 100, 55],
  lakePavilion: [-14, 9, 72, -34, 5, 50, 55],
  bambooHut: [-128, 22, 238, -136, 19.5, 248, 55],
  mixedWood: [250, 30, -30, 285, 20, -50, 55],
  maple: [-6, 6, -120, 10, 4, -138, 55],
}

export default async function (t, args) {
  await t.open('t=0.45&pig=all')
  let worstDc = 0
  let worstTri = 0
  for (const [name, c] of Object.entries(VIEWS)) {
    const r = await t.eval(`
      lb.freeCam([${c[0]}, ${c[1]}, ${c[2]}], [${c[3]}, ${c[4]}, ${c[5]}], ${c[6]})
      lb.advance(0.6)
      const info = game.renderer.info
      const gl = game.renderer.getContext()
      // 每帧读回一个像素，等 GPU 画完再计时（浏览器把 fps 锁在 60，看不出余量；这样量的是一帧真花多少毫秒）
      const px = new Uint8Array(4)
      const sync = () => { game.renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px) }
      const timed = () => {
        lb.render(); sync()
        const t0 = performance.now()
        for (let i = 0; i < 12; i++) { lb.render(); sync() }
        return (performance.now() - t0) / 12
      }
      const measure = () => { const ms = timed(); return { dc: info.render.calls, tri: info.render.triangles, ms } }
      const all = measure()
      const props = game.scene.children.filter((o) => o.userData.lbProps)
      const vis = props.map((o) => o.visible)
      props.forEach((o) => (o.visible = false))
      const none = measure()
      props.forEach((o, i) => (o.visible = vis[i]))
      return { all, none }
    `)
    const dc = r.all.dc - r.none.dc
    const tri = r.all.tri - r.none.tri
    worstDc = Math.max(worstDc, dc)
    worstTri = Math.max(worstTri, tri)
    console.log(`${name.padEnd(13)} 全画面 ${String(r.all.dc).padStart(3)} dc ${(r.all.tri / 1e6).toFixed(2)} M ${r.all.ms.toFixed(1)} ms   没有布景 ${r.none.ms.toFixed(1)} ms   布景 ${String(dc).padStart(3)} dc ${(tri / 1e6).toFixed(3)} M`)
  }
  t.expect(worstDc <= 60, `布景 draw call 最坏 ${worstDc}（预算 60）`)
  t.expect(worstTri <= 1.2e6, `布景三角形最坏 ${(worstTri / 1e6).toFixed(3)} M（预算 1.2 M）`)
}
