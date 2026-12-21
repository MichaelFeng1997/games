#!/usr/bin/env node
// 截一张图。
//
//   node tools/shot.mjs --out 名字 [--q "t=0.3&pig=all&pos=0,200&cam=0,-0.2,7"] [--size 1280x800]
//                       [--dpr 1] [--advance 1] [--eval "lb.setWeather('rain')"] [--ui] [--live 秒]
//
//   --q        附加的 URL 参数（见 src/core/debug.ts 顶部的说明）
//   --advance  截图前推进模拟的秒数（默认 0.5）
//   --eval     截图前在页面里执行的代码（可用 lb / game），在 advance 之前执行
//   --ui       显示界面（默认隐藏）
//   --live N   不用确定性推进，而是让游戏实时跑 N 秒再截（用来量帧率）
//
// 图存到 .shots/名字.png，并在终端打印状态快照和页面里的报错。

import { launch, parseArgs } from './lib.mjs'

const args = parseArgs()
const [w, h] = String(args.size || '1280x800').split('x').map(Number)
const name = String(args.out || 'shot')
const live = args.live ? Number(args.live) : 0

const s = await launch({ width: w, height: h, dpr: Number(args.dpr || 1) })
let code = 0
try {
  await s.open(String(args.q || ''), { harness: !live, ui: !!args.ui })
  if (args.eval) await s.eval(String(args.eval))
  if (live) {
    await s.page.waitForTimeout(live * 1000)
  } else {
    await s.advance(Number(args.advance ?? 0.5))
  }
  const path = live
    ? (await s.page.screenshot({ path: `.shots/${name}.png` }), `.shots/${name}.png`)
    : await s.shot(name)
  const state = await s.state()
  console.log(JSON.stringify(state))
  console.log(`saved ${path}`)
  if (state.failed.length) {
    console.log(`FAILED SYSTEMS: ${state.failed.join(', ')}`)
    code = 1
  }
} catch (err) {
  console.log(`ERROR: ${err?.message || err}`)
  code = 1
}
if (s.errors.length) {
  console.log(`PAGE ERRORS (${s.errors.length}):`)
  for (const e of s.errors.slice(0, 12)) console.log('  ' + e.split('\n').slice(0, 6).join('\n  '))
  code = 1
}
await s.close()
process.exit(code)
