// 百分之百放大对照：同一帧、同一块地方，换最后一遍（FINAL）的几个开关，各截一小块并排放大看（绢纹、抗锯齿）。
//
//   node tools/play.mjs tools/scenarios/look-crop.mjs --size 2560x1440 --view spawn [--q "t=0.4&pig=all"]
//        --crop 1100,500,320,200 [--zoom 2] --variants "真绢:;代码绢:uSilkReal=0,uStainReal=0" [--name 名字]
//
// --view 取 look.mjs 的 VIEWS / NEAR；--crop 是画布像素 x,y,w,h；--variants 用分号隔开，每个“名字:uniform=值,…”，
// uniform 是最后一遍材质上的（空 = 照常；向量的一个分量写成 uFxaaK.x=0.1）。每块存到 .shots/look/crop-<名字>-<变体>.png，并排的放大图存到 .shots/sheet-crop-<名字>.png。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'
import { NEAR, VIEWS } from './look.mjs'

export default async function (t, args) {
  const view = String(args.view || 'spawn')
  const base = String(args.q || 't=0.4&pig=all')
  const [x, y, w, h] = String(args.crop || '0,0,320,200').split(',').map(Number)
  const zoom = Number(args.zoom || 2)
  const name = String(args.name || view)
  const variants = String(args.variants || '照常:')
    .split(';')
    .map((s) => {
      const [label, sets = ''] = s.split(':')
      return { label, sets: sets.split(',').filter(Boolean).map((kv) => kv.split('=')) }
    })
  const near = NEAR[view]
  await t.open(`${base}&${near ? near[0] : VIEWS[view] || view}`)
  if (near && near[1]) await t.eval(near[1])
  await t.advance(Number(args.advance || 0.6))
  const files = []
  for (const v of variants) {
    await t.eval(`
      const u = game.pipeline.finalMat.uniforms
      const keep = ${JSON.stringify(Object.fromEntries(variants.flatMap((q) => q.sets.map(([k]) => [k, 0]))))}
      const get = (k) => { const [n, c] = k.split('.'); if (!u[n]) throw new Error('没有这个 uniform：' + n); return [u[n], c] }
      for (const k in keep) { const [x, c] = get(k); const key = '__keep' + (c || ''); if (x[key] === undefined) x[key] = c ? x.value[c] : x.value; if (c) x.value[c] = x[key]; else x.value = x[key] }
      ${v.sets.map(([k, val]) => `{ const [x, c] = get(${JSON.stringify(k)}); if (c) x.value[c] = ${Number(val)}; else x.value = ${Number(val)} }`).join('\n')}
    `)
    await t.call('render')
    const file = resolve(SHOT_DIR, `look/crop-${name}-${v.label}.png`)
    await t.page.screenshot({ path: file, clip: { x, y, width: w, height: h } })
    files.push({ label: v.label, file })
  }
  const page = await t.browser.newPage({ viewport: { width: files.length * w * zoom, height: h * zoom + 18 }, deviceScaleFactor: 1 })
  const imgs = files
    .map((f) => `<figure><img src="data:image/png;base64,${readFileSync(f.file).toString('base64')}"><figcaption>${f.label}</figcaption></figure>`)
    .join('')
  await page.setContent(
    `<style>body{margin:0;background:#222;display:flex}figure{margin:0}img{width:${w * zoom}px;height:${h * zoom}px;display:block;image-rendering:pixelated}figcaption{font:12px/18px Menlo,monospace;color:#ddd;padding-left:6px;height:18px}</style>${imgs}`,
  )
  const out = resolve(SHOT_DIR, `sheet-crop-${name}.png`)
  await page.screenshot({ path: out })
  await page.close()
  console.log(`sheet ${out}`)
}
