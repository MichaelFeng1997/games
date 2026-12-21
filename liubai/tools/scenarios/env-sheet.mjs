#!/usr/bin/env node
// 把几张截图拼成一张联系表（不开游戏）：
//   node tools/scenarios/env-sheet.mjs 输出.png 列数 格宽 格高 图1.png 图2.png …
import { readFileSync } from 'node:fs'
import { launch } from '../lib.mjs'

const [out, cols, cw, ch, ...files] = process.argv.slice(2)
const C = +cols
const W = +cw
const H = +ch
const s = await launch({ width: 320, height: 200 })
const p = await s.browser.newPage({ viewport: { width: C * W, height: Math.ceil(files.length / C) * (H + 16) } })
const imgs = files
  .map((f) => `<figure><img src="data:image/png;base64,${readFileSync(f).toString('base64')}"><figcaption>${f.split('/').pop()}</figcaption></figure>`)
  .join('')
await p.setContent(
  `<style>body{margin:0;background:#222;display:grid;grid-template-columns:repeat(${C},${W}px)}figure{margin:0;height:${H + 16}px}img{width:${W}px;height:${H}px;display:block}figcaption{font:11px/16px Menlo;color:#ddd;padding-left:4px}</style>${imgs}`,
)
await p.screenshot({ path: out })
await s.close()
console.log(out)
