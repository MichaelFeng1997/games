// 天气与水：联系表。
//
//   node tools/play.mjs tools/scenarios/env-look.mjs --sheet day [--size 960x600] [--cols 4] [--cell 480x300]
//
// 表：
//   day      出生点望主峰，一天 12 个时刻（全部颜料）
//   dayInk   同上，没有颜料
//   turn     入夜那一分钟：日落前后每 10 秒一格
//   weather  晴 / 风 / 雾 / 雨 × 晨 / 午 / 昏 / 夜
//   water    湖：岸边、湖心岛、峰顶；瀑布：出生点、潭边；溪、河
//   wind     上升气流：150 米外、柱子里；风线
//   life     飞鸟、鹤、萤火、落叶
//
// 单张图存到 .shots/env/<表名>-<格名>.png，联系表存到 .shots/sheet-env-<表名>.png。
// --only a,b 只拍其中几格。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'

export const ENV_VIEWS = {
  spawn: 'pos=6,205&cam=0,-0.1,7',
  shore: 'free=-20,3,118,10,0,40,55',
  island: 'free=-30,9,62,40,0,-20,55',
  summit: 'free=55,216,-296,20,0,0,60',
  fallsFar: 'pos=6,205&cam=0,-0.05,7',
  fallsZoom: 'free=6,30,200,36,40,-185,14',
  pool: 'free=30,9,-150,36,26,-186,60',
  stream: 'free=40,12,-80,28,0,-130,55',
  river: 'free=190,30,60,260,0,110,55',
  gorge: 'free=110,60,40,250,50,113,55',
  gorgeIn: 'free=246,30,124,252,60,110,70',
  pillars: 'free=-60,70,-60,-160,40,-160,55',
}

const cell = (name, q, extra = {}) => ({ name, q, ...extra })

function sheetCells(args) {
  const sheet = String(args.sheet || 'day')
  if (sheet === 'day' || sheet === 'dayInk') {
    const pig = sheet === 'day' ? '&pig=all' : ''
    const ts = [0.0, 0.2, 0.24, 0.27, 0.32, 0.4, 0.5, 0.62, 0.7, 0.745, 0.77, 0.8]
    return ts.map((tt) => cell(`t${tt}`, `${ENV_VIEWS.spawn}${pig}`, { eval: `lb.setTime(${tt})`, reuse: true }))
  }
  if (sheet === 'turn') {
    // 日落前后：每 10 秒（按环境时钟）一格
    const out = []
    for (let i = 0; i < 12; i++)
      out.push(cell(`s${i * 10}`, `${ENV_VIEWS.spawn}&pig=all`, { eval: `lb.setTime(0.755 + ${i} * 10 * game.env.todPerSecond(0.77))`, reuse: true }))
    return out
  }
  if (sheet === 'weather') {
    const out = []
    for (const w of ['clear', 'breeze', 'mist', 'rain'])
      for (const [tn, tt] of [
        ['dawn', 0.26],
        ['noon', 0.5],
        ['dusk', 0.745],
        ['night', 0.0],
      ])
        out.push(cell(`${w}-${tn}`, `${ENV_VIEWS.spawn}&pig=all`, { eval: `lb.setTime(${tt}); lb.setWeather('${w}')`, reuse: true, advance: 1 }))
    return out
  }
  if (sheet === 'water') {
    return [
      cell('shore', `${ENV_VIEWS.shore}&t=0.4&pig=all`),
      cell('shoreInk', `${ENV_VIEWS.shore}&t=0.4`),
      cell('island', `${ENV_VIEWS.island}&t=0.4&pig=all`),
      cell('summit', `${ENV_VIEWS.summit}&t=0.4&pig=all`),
      cell('fallsFar', `${ENV_VIEWS.fallsFar}&t=0.4&pig=all`),
      cell('fallsZoom', `${ENV_VIEWS.fallsZoom}&t=0.4&pig=all`),
      cell('pool', `${ENV_VIEWS.pool}&t=0.4&pig=all`),
      cell('stream', `${ENV_VIEWS.stream}&t=0.4&pig=all`),
      cell('river', `${ENV_VIEWS.river}&t=0.4&pig=all`),
      cell('rain', `${ENV_VIEWS.shore}&t=0.4&pig=all&weather=rain`),
      cell('night', `${ENV_VIEWS.shore}&t=0.0&pig=all`),
      cell('nightFalls', `${ENV_VIEWS.fallsFar}&t=0.0&pig=all`),
    ]
  }
  if (sheet === 'wind') {
    return [
      cell('gorge', `${ENV_VIEWS.gorge}&t=0.4&pig=all`),
      cell('gorgeIn', `${ENV_VIEWS.gorgeIn}&t=0.4&pig=all`),
      cell('pillars', `${ENV_VIEWS.pillars}&t=0.4&pig=all`),
      cell('pool', `${ENV_VIEWS.pool}&t=0.4&pig=all`),
      cell('breeze', `${ENV_VIEWS.spawn}&t=0.4&pig=all&weather=breeze`, { advance: 6 }),
      cell('gorgeNight', `${ENV_VIEWS.gorge}&t=0.0&pig=all`),
    ]
  }
  if (sheet === 'life') {
    return [
      cell('butterflies', `${ENV_VIEWS.spawn}&t=0.4&pig=all`, { advance: 5 }),
      cell('crane', `free=40,4,128,30,1,145,40&t=0.4&pig=all`, { advance: 2 }),
      cell('peakCranes', `free=40,60,-60,55,190,-304,45&t=0.4&pig=all`, { advance: 2 }),
      cell('geese', `pos=6,205&cam=0,0.05,7&t=0.4&pig=all`, { eval: 'game.env.life.skeinT = 0', advance: 30 }),
      cell('swallows', `${ENV_VIEWS.spawn}&t=0.45&pig=all`, { eval: "game.env.setWeather('rain', false)", advance: 7 }),
      cell('fish', `${ENV_VIEWS.shore}&t=0.4&pig=all`, { eval: 'game.env.life.fishT = 0', advance: 0.45 }),
      cell('maple', `free=4,4,-122,14,2,-140,55&t=0.4&pig=all&weather=breeze`, { advance: 6 }),
      cell('mapleInk', `free=4,4,-122,14,2,-140,55&t=0.4&weather=breeze`, { advance: 6 }),
      cell('petals', `free=16,3,170,27,2,160,55&t=0.4&pig=all&weather=breeze`, { advance: 6 }),
      cell('fireflies', `${ENV_VIEWS.spawn}&t=0.0&pig=all`, { advance: 12 }),
      cell('firefliesPale', `pos=-110,150&cam=0.6,-0.15,8&t=0.95`, { advance: 12 }),
      cell('forest', `pos=-320,-30&cam=0.8,0.0,6&t=0.4&pig=all&weather=breeze`, { advance: 6 }),
    ]
  }
  throw new Error(`未知的表：${sheet}`)
}

export default async function (t, args) {
  const sheet = String(args.sheet || 'day')
  const name = String(args.name || sheet)
  let cells = sheetCells(args)
  if (args.only) {
    const only = String(args.only).split(',')
    cells = cells.filter((c) => only.includes(c.name))
  }
  const [cw, ch] = String(args.cell || '480x300').split('x').map(Number)
  const cols = Number(args.cols || 4)
  const files = []
  let openQ = null
  for (const c of cells) {
    if (!c.reuse || openQ !== c.q) {
      await t.open(c.q + (args.q ? '&' + args.q : ''))
      openQ = c.q
    }
    if (c.eval) await t.eval(c.eval)
    const s = await t.advance(c.advance ?? 0.5)
    if (s.failed.length) console.log(`FAILED SYSTEMS: ${s.failed.join(', ')}`)
    const file = await t.shot(resolve(SHOT_DIR, `env/${name}-${c.name}.png`))
    files.push({ name: `${c.name}  t=${s.timeOfDay.toFixed(3)} ${s.weather}`, file })
  }
  const rows = Math.ceil(files.length / cols)
  const page = await t.browser.newPage({ viewport: { width: cols * cw, height: rows * (ch + 18) }, deviceScaleFactor: 1 })
  const imgs = files
    .map((f) => {
      const b64 = readFileSync(f.file).toString('base64')
      return `<figure><img src="data:image/png;base64,${b64}"><figcaption>${f.name}</figcaption></figure>`
    })
    .join('')
  await page.setContent(
    `<style>body{margin:0;background:#222;display:grid;grid-template-columns:repeat(${cols},${cw}px)}figure{margin:0;position:relative;height:${ch + 18}px}img{width:${cw}px;height:${ch}px;display:block}figcaption{font:12px/18px Menlo,monospace;color:#ddd;padding-left:6px;height:18px}</style>${imgs}`,
  )
  const out = resolve(SHOT_DIR, `sheet-env-${name}.png`)
  await page.screenshot({ path: out })
  await page.close()
  console.log(`sheet ${out}`)
}
