// 布景的联系表：几个机位 × 几种状态，拼成一张图看。
//
//   node tools/play.mjs tools/scenarios/props-views.mjs --views spawn,hero --sts all,ink [--name 名字]
//   node tools/play.mjs tools/scenarios/props-views.mjs --cams "a=x,y,z,tx,ty,tz[,fov];b=..." --sts all
//   --cell 480x300 每格大小，--cols 3 列数，--advance 0.6 每格推进的秒数，--eval "js" 每种状态打开后先执行
//
// 机位：free = 自由相机（x,y,z,tx,ty,tz,fov）；follow = 主角站在 (x,z)，跟随相机 (yaw,pitch,dist)。
// 单张图存到 .shots/pv/<名字>-<状态>-<机位>.png，联系表存到 .shots/pv-<名字>.png。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHOT_DIR } from '../lib.mjs'

export const VIEWS = {
  spawn: { follow: [6, 205], cam: [0, -0.1, 7] },
  spawnWide: { free: [0, 16, 222, 0, 20, 120, 55] },
  hero: { free: [-2, 15, 204, -8.5, 16, 195, 50] },
  home: { free: [10, 8, 180, 27, 4, 160, 50] },
  island: { free: [-10, 9, 80, -34, 5, 50, 50] },
  bridge: { free: [30, 8, 20, -5, 2, 40, 55] },
  midPav: { free: [140, 110, -265, 164, 102, -285, 50] },
  viewPav: { free: [130, 48, 260, 150, 42, 240, 50] },
  fromViewPav: { free: [150, 43, 240, 60, 60, -100, 55] },
  summit: { free: [55, 218, -296, 30, 60, 100, 60] },
  pillars: { free: [-120, 40, -60, -200, 40, -170, 55] },
  pillarsFar: { free: [-60, 90, 40, -190, 40, -170, 50] },
  forest: { free: [-250, 40, -10, -330, 30, -40, 50] },
  green: { free: [-106, 8, -56, -121, 3, -64, 50] },
  ochre: { free: [148, 34, -50, 164, 29, -62, 50] },
  blue: { free: [-188, 53, -226, -202, 47, -239, 50] },
  red: { free: [62, 32, -166, 49, 27, -178.5, 50] },
  gold: { free: [55, 217.5, -291, 55, 212.5, -304, 50] },
  maple: { free: [30, 14, -120, 10, 6, -138, 55] },
  bamboo: { free: [-125, 24, 230, -146, 20, 255, 55] },
  fisher: { free: [-150, 6, 140, -166, 3, 156, 55] },
  boat: { free: [-108, 4, 124, -118, 0.5, 132, 50] },
  stele: { free: [184, 28, -88, 190, 26, -96, 50] },
  streamBridge: { free: [23, 8, -86, 23, 1, -101, 55] },
  // 溪、河、瀑布的机位
  stream: { free: [40, 12, -80, 28, 0, -130, 55] },
  streamLow: { free: [30, 4, -112, 32, 1, -140, 55] },
  river: { free: [190, 30, 60, 260, 0, 110, 55] },
  riverLow: { free: [232, 8, 82, 262, 2, 112, 55] },
  falls: { free: [30, 9, -150, 36, 26, -186, 60] },
  fallsZoom: { free: [6, 30, 200, 36, 40, -185, 14] },
  fallsMid: { free: [44, 14, -128, 36, 18, -182, 45] },
  cascade: { free: [40, 5, -146, 36, 2, -160, 55] },
  mapleNear: { free: [4, 4, -122, 14, 2, -140, 55] },
  mapleMid: { free: [-10, 12, -100, 20, 6, -150, 45] },
  heroUp: { free: [-12, 9.5, 201, -6, 14, 193, 60] },
  forestNight: { free: [-250, 40, -10, -330, 30, -40, 50] },
  summitDown: { free: [52, 222, -290, 40, 100, -150, 60] },
  oreGreen: { free: [-119.84, 4.30, -62.52, -122.90, 2.95, -64.00, 45] },
  oreOchre: { free: [162.93, 29.90, -63.22, 166.29, 28.55, -62.71, 45] },
  oreBlue: { free: [-202.22, 47.80, -237.13, -203.34, 46.45, -240.34, 45] },
  oreRed: { free: [47.71, 27.90, -177.13, 48.72, 26.55, -180.38, 45] },
  oreGold: { free: [53.52, 213.90, -302.84, 55.00, 212.55, -305.90, 45] },
}

const STATES = {
  ink: 't=0.36',
  all: 't=0.36&pig=all',
  green: 't=0.36&pig=green',
  night: 't=0.0&pig=all',
  nightInk: 't=0.0',
  dusk: 't=0.74&pig=all',
  rain: 't=0.4&pig=all&weather=rain',
  mist: 't=0.4&pig=all&weather=mist',
}

function parseCams(s) {
  const out = {}
  for (const part of String(s).split(';')) {
    if (!part.trim()) continue
    const [name, v] = part.split('=')
    out[name.trim()] = { free: v.split(',').map(Number) }
  }
  return out
}

export default async function (t, args) {
  const name = String(args.name || 'sheet')
  const views = { ...VIEWS, ...(args.cams ? parseCams(args.cams) : {}) }
  const vnames = args.views ? String(args.views).split(',') : args.cams ? Object.keys(parseCams(args.cams)) : ['spawn']
  const snames = String(args.sts || 'all').split(',')
  const [cw, ch] = String(args.cell || '480x300').split('x').map(Number)
  const cols = Number(args.cols || Math.min(3, vnames.length * snames.length))
  const adv = Number(args.advance ?? 0.6)
  const files = []
  for (const sn of snames) {
    const q = STATES[sn] ?? sn
    await t.open(q)
    if (args.eval) {
      const r = await t.eval(String(args.eval))
      if (r !== undefined) console.log(typeof r === 'string' ? r : JSON.stringify(r))
    }
    for (const vn of vnames) {
      const v = views[vn]
      if (!v) throw new Error(`未知机位 ${vn}`)
      if (v.free) {
        const [x, y, z, tx, ty, tz, fov] = v.free
        await t.call('freeCam', [x, y, z], [tx, ty, tz], fov ?? 50)
      } else {
        await t.call('freeCam', null)
        await t.call('teleport', v.follow[0], v.follow[1])
        await t.call('setCam', ...v.cam)
      }
      const s = await t.advance(adv)
      if (s.failed.length) console.log(`FAILED SYSTEMS: ${s.failed.join(', ')}`)
      const file = await t.shot(`${SHOT_DIR}/pv/${name}-${sn}-${vn}.png`)
      files.push({ name: `${sn} ${vn}  dc=${s.drawCalls} tri=${(s.triangles / 1000).toFixed(0)}k`, file })
    }
  }
  if (files.length === 1) {
    console.log(`shot ${files[0].file}`)
    return
  }
  const rows = Math.ceil(files.length / cols)
  const page = await t.browser.newPage({ viewport: { width: cols * cw, height: rows * (ch + 16) }, deviceScaleFactor: 1 })
  const imgs = files
    .map((f) => {
      const b64 = readFileSync(f.file).toString('base64')
      return `<figure><img src="data:image/png;base64,${b64}"><figcaption>${f.name}</figcaption></figure>`
    })
    .join('')
  await page.setContent(
    `<style>body{margin:0;background:#222;display:grid;grid-template-columns:repeat(${cols},${cw}px)}figure{margin:0;height:${ch + 16}px}img{width:${cw}px;height:${ch}px;display:block}figcaption{font:11px/16px Menlo,monospace;color:#ddd;padding-left:6px;height:16px}</style>${imgs}`,
  )
  const out = resolve(SHOT_DIR, `pv-${name}.png`)
  await page.screenshot({ path: out })
  await page.close()
  console.log(`sheet ${out}`)
}
