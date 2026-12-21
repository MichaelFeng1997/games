// 把启动时烘出来的贴图（笔触图、噪声图、绢纹图、山形图）画到页面上截下来，调画法时看原料用。
//
//   node tools/play.mjs tools/scenarios/lookTex.mjs [--tex brush|noise|maps|rock] [--size 1536x1536]
//   （rock：石面贴图 1024×256，上下排四条：R 有没有、G 浓淡、按中等疏密取出来的墨、B 苔点）
//
// 图存到 .shots/tex-<名字>.png。

export default async function (t, args) {
  const which = String(args.tex || 'brush')
  await t.open('t=0.4')
  await t.advance(0.2)
  if (which === 'rock') {
    await t.eval(`
      const img = game.pipeline.compMat.uniforms.uRockTex.value.image
      const W = img.width, H = img.height
      const c = document.createElement('canvas')
      c.width = W; c.height = H * 4 + 12
      c.style.cssText = 'position:fixed;left:0;top:0;width:100vw;z-index:99999;background:#dfd0aa'
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#433'; ctx.fillRect(0, 0, W, H * 4 + 12)
      for (let row = 0; row < 4; row++) {
        const id = ctx.createImageData(W, H)
        for (let i = 0; i < W * H; i++) {
          const r = img.data[i * 4] / 255, g = img.data[i * 4 + 1] / 255, b = img.data[i * 4 + 2] / 255
          const th = 1 - 0.6 * 0.72
          const on = Math.min(1, Math.max(0, (r - (th - 0.24)) / 0.22))
          const v = row === 0 ? r : row === 1 ? g : row === 2 ? on * (0.45 + 0.55 * g) : b
          const k = Math.round(255 * (1 - v * 0.9))
          id.data[i * 4] = k; id.data[i * 4 + 1] = Math.round(k * 0.95); id.data[i * 4 + 2] = Math.round(k * 0.85); id.data[i * 4 + 3] = 255
        }
        ctx.putImageData(id, 0, row * (H + 4))
      }
      document.body.appendChild(c)
    `)
    await t.page.screenshot({ path: '.shots/tex-rock.png' })
    console.log('saved .shots/tex-rock.png')
    return
  }
  await t.eval(`
    const U = game.pipeline.compMat.uniforms
    const pick = { brush: [U.uBrushTex.value], noise: [U.uNoiseTex.value], maps: [U.uTerrainMapA.value, U.uTerrainMapB.value] }['${which}']
    const wrap = document.createElement('div')
    wrap.style.cssText = 'position:fixed;inset:0;background:#dfd0aa;z-index:99999;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr'
    document.body.appendChild(wrap)
    for (const tex of pick) {
      const img = tex.image
      const n = img.width
      for (let ch = 0; ch < 4; ch++) {
        if (pick.length > 1 && ch >= 4) break
        const c = document.createElement('canvas')
        c.width = n; c.height = n
        c.style.cssText = 'width:100%;height:100%;object-fit:contain;image-rendering:auto'
        const ctx = c.getContext('2d')
        const id = ctx.createImageData(n, n)
        for (let i = 0; i < n * n; i++) {
          const v = img.data[i * 4 + ch]
          const k = '${which}' === 'brush' && ch < 3 ? 255 - v : v
          id.data[i * 4] = k; id.data[i * 4 + 1] = k; id.data[i * 4 + 2] = k; id.data[i * 4 + 3] = 255
        }
        ctx.putImageData(id, 0, 0)
        wrap.appendChild(c)
      }
    }
    if (pick.length > 1) wrap.style.gridTemplateColumns = 'repeat(4, 1fr)'
  `)
  await t.page.screenshot({ path: `.shots/tex-${which}.png` })
  console.log(`saved .shots/tex-${which}.png`)
}
