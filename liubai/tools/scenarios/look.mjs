// 画风对照表：同一组机位 × 同一组状态，拼成一张联系表，改画法时反复对照用。
//
//   node tools/play.mjs tools/scenarios/look.mjs --sheet views [--state "t=0.4&pig=all"] [--name 名字]
//   node tools/play.mjs tools/scenarios/look.mjs --sheet states [--view mid]
//   node tools/play.mjs tools/scenarios/look.mjs --sheet wash [--view spawn]
//   node tools/play.mjs tools/scenarios/look.mjs --sheet final        （定稿前的全套）
//   node tools/play.mjs tools/scenarios/look.mjs --sheet walk [--sts ink,all] [--views climbQ,trail]  （真实山谷里走近了看）
//   node tools/play.mjs tools/scenarios/look.mjs --sheet turn --turn dusk|dawn [--views mid,spawn] （昼夜之交的九帧）
//   node tools/play.mjs tools/scenarios/look.mjs --sheet edge [--sts ink,all]  （远山一圈、世界边缘）
//
// 单张图存到 .shots/look/<表名>-<格名>.png，联系表存到 .shots/sheet-<名字>.png。
// --cell 640x400 可以改联系表里每格的大小；--cols 3 改列数；--only a,b 只拍其中几格。
// --pre "<js>" 每格打开后先在页面里执行（调参对照用，可用 lb / game）。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'

/** 标准机位 */
export const VIEWS = {
  spawn: 'pos=6,205&cam=0,-0.1,7',
  high: 'free=0,260,520,0,20,-60,50',
  mid: 'free=-40,60,330,20,40,-200,50',
  cliff: 'free=30,70,-120,45,120,-250,45',
  peak: 'free=40,215,-250,0,0,200,60',
  low: 'free=-60,2.2,150,40,60,-260,40',
  // 另加的：贴近岩壁（攀爬时的视距）、西山松坡、东岸望主峰、世界边缘
  wall: 'free=55,75,-140,50,105,-180,50',
  west: 'free=-120,26,60,-240,70,-120,48',
  east: 'free=190,34,40,40,120,-260,46',
  edge: 'free=40,240,-250,0,90,-900,55',
  shore: 'pos=40,128&cam=0.5,-0.2,6',
  // 攀爬时的视距：离岩壁八九米，略仰
  climb: 'free=13,96,-155,12,99,-166,55',
  climb2: 'free=-122,49,-100,-133,51,-105,55',
  // 朝着日出、日落的方向（看日轮和晨昏的天色）
  sunrise: 'free=-60,40,120,400,110,40,55',
  sunset: 'free=60,40,120,-400,110,40,55',
  // 正对着上午九点、下午五点的太阳（t=0.3 / 0.7）
  sunAM: 'free=-60,40,120,860,280,410,55',
  sunPM: 'free=60,40,120,-860,280,410,55',
  // 世界边缘（南边，站在地上往外看）、高空滑翔（往北看远山一圈）
  edgeWalk: 'pos=-60,388&cam=3.14,-0.06,7',
  // 研色时的近景：低头看脚边洇开的颜色
  feet: 'pos=6,205&cam=0.6,-0.32,5',
  glideHigh: 'free=0,150,330,0,95,-300,55',
  edgeHigh: 'free=-60,90,300,-60,20,700,55',
}

/**
 * 真实山谷里走近了看：主角在场，跟随相机。climb 一类先站在崖脚、面朝崖壁、往前推几秒，让控制器自己抓上去爬。
 * 每格 = [查询串, 页面里先执行的代码]
 */
const climbFrom = (x, z, tx, tz, sec) =>
  `lb.teleport(${x}, ${z}, undefined, Math.atan2(-(${tx - x}), -(${tz - z}))); lb.move(0, 1); lb.advance(${sec}); lb.move(0, 0)`
export const NEAR = {
  // 青崖那一段（石林西头），往上爬了几米
  climbQ: ['pos=-211,-228', climbFrom(-211, -228, -202, -239, 3.5)],
  // 丹岩：潭西边那面崖（朱砂台的西壁），往上爬了几米
  climbR: ['pos=40,-178', climbFrom(40, -178, 48, -178, 3.5)],
  // 主峰东线，山坳西边的第一段崖
  climbE: ['pos=142,-277', climbFrom(142, -277, 130, -279, 3.5)],
  // 上山的路（土路），往上看
  trail: ['pos=212,-160&cam=0.25,-0.06,6.5', ''],
  // 东边的台地：一级一级往东升
  terrace: ['pos=226,-40&cam=-1.45,-0.12,7', ''],
  terraceTop: ['pos=300,-40&cam=1.5,-0.32,9', ''],
  // 溪口：顺着溪往北看瀑布
  gully: ['pos=40,-126&cam=0.35,-0.05,7', ''],
  // 河口的沙滩
  sand: ['pos=176,113&cam=1.25,-0.2,7', ''],
  // 峰顶南沿，往南看整个山谷
  summit: ['pos=55,-299&cam=3.14,-0.22,7', ''],
  // 半山亭的山肩，往西看主峰
  shoulder: ['pos=158,-284&cam=1.45,0.05,7', ''],
  // 瀑布潭边，往北看瀑布
  pool: ['pos=44,-160&cam=0.1,0.12,7', ''],
  // 青崖顶上，往东南看石林
  pillars: ['pos=-200,-238&cam=-2.4,-0.25,8', ''],
  // 峡口观景石，往东看峡谷
  gorge: ['pos=258,84&cam=-1.75,-0.12,8', ''],
}

/** 标准状态 */
export const STATES = {
  ink: 't=0.4',
  green: 't=0.4&pig=green',
  go: 't=0.4&pig=green,ochre',
  gob: 't=0.4&pig=green,ochre,blue',
  all: 't=0.4&pig=all',
  dawn: 't=0.27&pig=all',
  morning: 't=0.36&pig=all',
  noon: 't=0.5&pig=all',
  dusk: 't=0.74&pig=all',
  night: 't=0.0&pig=all',
  nightNoGold: 't=0.0&pig=green,ochre,blue,red',
  nightInk: 't=0.0',
  mist: 't=0.4&pig=all&weather=mist',
  rain: 't=0.4&pig=all&weather=rain',
  breeze: 't=0.4&pig=all&weather=breeze',
  inkMist: 't=0.4&weather=mist',
  inkRain: 't=0.4&weather=rain',
}

const cell = (name, q, extra = {}) => ({ name, q, ...extra })

function sheetCells(args) {
  const sheet = String(args.sheet || 'views')
  if (sheet === 'views') {
    const state = String(args.state || STATES[args.st] || STATES.all)
    const names = ['spawn', 'high', 'mid', 'cliff', 'peak', 'low']
    return names.map((v) => cell(v, `${state}&${VIEWS[v]}`))
  }
  if (sheet === 'more') {
    const state = String(args.state || STATES[args.st] || STATES.all)
    const names = ['wall', 'west', 'east', 'edge', 'shore', 'mid']
    return names.map((v) => cell(v, `${state}&${VIEWS[v]}`))
  }
  if (sheet === 'near') {
    // 近看：攀爬的岩壁、山顶脚下、出生点的平地
    const names = ['climb', 'climb2', 'wall', 'cliff', 'peak', 'spawn']
    const sts = String(args.sts || 'ink,all').split(',')
    const out = []
    for (const s of sts) for (const v of names) out.push(cell(`${s}-${v}`, `${STATES[s]}&${VIEWS[v]}`))
    return out
  }
  if (sheet === 'walk') {
    // 真实山谷里的近景：--sts ink,all 每个状态一行；--views a,b 只拍其中几个机位
    const names = args.views ? String(args.views).split(',') : Object.keys(NEAR)
    const sts = String(args.sts || 'ink,all').split(',')
    const out = []
    for (const s of sts) for (const v of names) out.push(cell(`${s}-${v}`, `${STATES[s] || s}&${NEAR[v][0]}`, { eval: NEAR[v][1] || undefined, advance: 0.6 }))
    return out
  }
  if (sheet === 'states') {
    const view = VIEWS[String(args.view || 'mid')]
    const names = ['ink', 'green', 'go', 'gob', 'all', 'dawn', 'dusk', 'night', 'nightNoGold', 'mist', 'rain', 'inkMist']
    return names.map((s) => cell(s, `${STATES[s]}&${view}`))
  }
  if (sheet === 'time') {
    const view = VIEWS[String(args.view || 'mid')]
    const pig = String(args.pig || 'all')
    return [0.0, 0.2, 0.25, 0.27, 0.3, 0.36, 0.5, 0.7, 0.74, 0.77, 0.8, 0.9].map((t) =>
      cell(`t${t}`, `t=${t}${pig === 'none' ? '' : `&pig=${pig}`}&${view}`),
    )
  }
  if (sheet === 'wash') {
    // 一次晕染的几个瞬间：从主角脚下洇开
    const view = String(args.view || 'spawn')
    const base = String(args.base || 't=0.4')
    const at = args.at ? `lb.teleport(${args.at}); ` : ''
    const id = String(args.id || 'green')
    const secs = args.secs ? String(args.secs).split(',').map(Number) : [2, 5, 9, 14]
    return secs.map((sec) => cell(`${id}-${sec}s`, `${base}&${VIEWS[view]}`, { eval: `${at}lb.grant('${id}', false)`, advance: sec }))
  }
  if (sheet === 'turn') {
    // 昼夜之交的九帧：--turn dusk | dawn，--views mid,spawn 每个机位一行
    const dusk = String(args.turn || 'dusk') === 'dusk'
    const ts = [0.76, 0.77, 0.775, 0.78, 0.785, 0.79, 0.795, 0.8, 0.81].map((t) => (dusk ? t : +(1 - t).toFixed(3)))
    const views = String(args.views || 'mid').split(',')
    const pig = String(args.pig || 'all')
    const out = []
    for (const v of views) for (const t of ts) out.push(cell(`${v}-t${t}`, `t=${t}${pig === 'none' ? '' : `&pig=${pig}`}&${VIEWS[v] || NEAR[v][0]}`))
    return out
  }
  if (sheet === 'edge') {
    // 远山一圈与世界边缘
    const out = []
    for (const s of String(args.sts || 'ink,all').split(',')) for (const v of ['edgeWalk', 'edgeHigh', 'glideHigh', 'edge']) out.push(cell(`${s}-${v}`, `${STATES[s]}&${VIEWS[v]}`))
    return out
  }
  if (sheet === 'final') {
    const out = []
    for (const s of ['ink', 'green', 'go', 'all']) for (const v of ['spawn', 'mid', 'climb', 'peak']) out.push(cell(`${s}-${v}`, `${STATES[s]}&${VIEWS[v]}`))
    for (const s of ['dawn', 'dusk', 'night', 'nightNoGold', 'nightInk', 'mist', 'rain']) {
      for (const v of ['mid', 'peak']) out.push(cell(`${s}-${v}`, `${STATES[s]}&${VIEWS[v]}`, { advance: /weather/.test(STATES[s]) ? 4 : 0.5 }))
    }
    for (const sec of [1.5, 3]) out.push(cell(`wash-spawn-${sec}s`, `t=0.4&${VIEWS.spawn}`, { eval: `lb.grant('green', false)`, advance: sec }))
    for (const sec of [3, 8, 9]) out.push(cell(`wash-peak-${sec}s`, `t=0.4&pig=green,ochre&${VIEWS.peak}`, { eval: `lb.teleport(40,-262); lb.grant('blue', false)`, advance: sec }))
    out.push(cell('sun-ink', `t=0.3&${VIEWS.sunAM}`))
    out.push(cell('sun-red', `t=0.7&pig=all&${VIEWS.sunPM}`))
    out.push(cell('edge', `t=0.4&pig=all&${VIEWS.edge}`))
    return out
  }
  throw new Error(`未知的联系表：${sheet}`)
}

export default async function (t, args) {
  const sheet = String(args.sheet || 'views')
  const name = String(args.name || sheet)
  let cells = sheetCells(args)
  if (args.only) {
    const only = String(args.only).split(',')
    cells = cells.filter((c) => only.includes(c.name))
  }
  const [cw, ch] = String(args.cell || '640x400').split('x').map(Number)
  const cols = Number(args.cols || 3)
  const files = []
  for (const c of cells) {
    await t.open(c.q)
    if (args.pre) await t.eval(String(args.pre))
    if (c.eval) await t.eval(c.eval)
    const s = await t.advance(c.advance ?? 0.5)
    if (s.failed.length) console.log(`FAILED SYSTEMS: ${s.failed.join(', ')}`)
    const file = await t.shot(`look/${name}-${c.name}.png`.replace(/^look\//, `${SHOT_DIR}/look/`))
    files.push({ name: c.name, file })
  }

  // 拼联系表：另开一页，把刚才的图排成网格再截一张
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
  const out = resolve(SHOT_DIR, `sheet-${name}.png`)
  await page.screenshot({ path: out })
  await page.close()
  console.log(`sheet ${out}`)
}
