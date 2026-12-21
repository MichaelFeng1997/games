#!/usr/bin/env node
// 跑一个试玩脚本。
//
//   node tools/play.mjs tools/scenarios/某个脚本.mjs [--size 1280x800] [--q "pig=all"]
//
// 脚本默认导出一个 async 函数，参数是 Session（见 tools/lib.mjs）：
//
//   export default async function (t) {
//     await t.open('pos=6,205&t=0.4')
//     await t.call('move', 0, 1)          // 往前走
//     const s = await t.advance(2)        // 推进 2 秒
//     t.expect(s.pos[2] < 200, '向北走了一段')
//     await t.shot('walk-forward')
//   }
//
// 任何 expect 失败或页面报错，进程以非零码退出。

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launch, parseArgs } from './lib.mjs'

const args = parseArgs()
const file = args._[0]
if (!file) {
  console.log('用法：node tools/play.mjs <脚本.mjs>')
  process.exit(2)
}
const [w, h] = String(args.size || '1280x800').split('x').map(Number)
const mod = await import(pathToFileURL(resolve(file)).href)
const s = await launch({ width: w, height: h })
let code = 0
try {
  await mod.default(s, args)
} catch (err) {
  console.log(`ERROR: ${err?.stack || err}`)
  code = 1
}
if (s.failures.length) {
  console.log(`\n${s.failures.length} 项检查未通过`)
  code = 1
}
if (s.errors.length) {
  console.log(`PAGE ERRORS (${s.errors.length}):`)
  for (const e of s.errors.slice(0, 12)) console.log('  ' + e.split('\n').slice(0, 6).join('\n  '))
  code = 1
}
await s.close()
process.exit(code)
