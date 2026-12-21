// 颜料矿点“远远看得见吗”：第一次玩的人站在出生点、湖心岛、峰顶，转身朝每一处颜料看。
// 每一帧按色相数颜料色的像素（HSV，饱和度 > 0.15、明度 > 0.25），
// 只数矿点投影附近的一块（不然人物衣服、远处的树也会被数进去）。
//
//   node tools/play.mjs tools/scenarios/props-specks.mjs --size 1920x1200 [--stands spawn,island,summit] [--q "t=0.36"]
//        [--name 前缀] [--min 120] [--check 1]
//
// 图存到 .shots/specks/<前缀><站点>-<颜料>.png。--check 1 时断言：每处没找到的颜料，在出生点或湖心岛至少有一帧
// 数到 --min 个像素（默认 120）。注意：颜料已经找到（pig=...）的那一处本来就该安静，不计。

import { spawnSync } from 'node:child_process'
import { SHOT_DIR } from '../lib.mjs'

const FFMPEG = process.env.FFMPEG || '/opt/homebrew/bin/ffmpeg'
const STAND = { spawn: [0, 206], island: [-34, 50], summit: [52, -296], green: [-121, -60], ochre: [160, -55], bridge: [10, 35] }
const IDS = ['green', 'ochre', 'blue', 'red', 'gold']

function hsvClass(r, g, b, smin) {
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const v = mx
  const s = mx > 0 ? (mx - mn) / mx : 0
  if (s < smin || v < 0.25) return null
  let h = 0
  const d = mx - mn
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6
    else if (mx === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  if (h >= 120 && h <= 190) return 'green'
  if (h >= 195 && h <= 250) return 'blue'
  if (h < 15 || h > 340) return 'red'
  if (h >= 15 && h < 34 && s > 0.5) return 'ochre'
  if (h >= 38 && h <= 60 && s > 0.55) return 'gold'
  return null
}

/** 数一张图里各色相的像素；box = [x0,y0,x1,y1] 只数这一块 */
export function countHues(file, W, H, box, smin = 0.15) {
  const out = spawnSync(FFMPEG, ['-loglevel', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: W * H * 4 + 1024 })
  const d = out.stdout
  const cnt = { green: 0, blue: 0, red: 0, ochre: 0, gold: 0 }
  const [x0, y0, x1, y1] = box ?? [0, 0, W, H]
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 3
      const k = hsvClass(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, smin)
      if (k) cnt[k]++
    }
  }
  return cnt
}

export default async function (t, args) {
  const stands = String(args.stands || 'spawn,island,summit').split(',')
  const q = String(args.q || 't=0.36')
  const prefix = String(args.name || '')
  const minPx = Number(args.min ?? 120)
  const have = (/pig=([a-z,]+)/.exec(q)?.[1] ?? '').split(',')
  await t.open(q, { ui: false })
  const W = await t.eval('return game.canvas.clientWidth')
  const H = await t.eval('return game.canvas.clientHeight')
  const best = {}
  const rows = []
  for (const st of stands) {
    const [sx, sz] = STAND[st]
    for (const id of IDS) {
      if (st === id || (st === 'summit' && id === 'gold')) continue
      // 峰顶：站在山顶往下看（自由相机，人眼高度略高一点）；湖心岛：自由相机在岛边；出生点：跟随相机，旅人在画面里
      const r = await t.eval(`
        const p = game.world.layout.pigments.find((p) => p.id === '${id}').pos
        lb.teleport(${sx}, ${sz})
        const yaw = Math.atan2(-(p.x - ${sx}), -(p.z - ${sz}))
        lb.teleport(${sx}, ${sz}, undefined, yaw)
        if (${st === 'summit' || st === 'island'}) {
          // 湖心岛：亭子挡在中间，站到岛边朝那一处的方向上（跟随相机会钻进亭子里）
          const e = game.player.state.position.clone()
          const d = p.clone().sub(e); d.y = 0; d.normalize()
          const off = ${st === 'island' ? 8.5 : -4}
          const ex = e.x + d.x * off, ez = e.z + d.z * off
          const ey = Math.max(lb.heightAt(ex, ez), game.world.waterLevelAt(ex, ez)) + ${st === 'island' ? 2.6 : 4}
          const at = p.clone(); at.y += 8
          lb.freeCam([ex, ey, ez], [at.x, at.y, at.z], 50)
        } else {
          lb.freeCam(null)
          lb.setCam(yaw, -0.02, 7)
        }
        lb.advance(1.2)
        const cam = game.camera
        const v = p.clone(); v.y += 2; v.project(cam)
        const W = game.canvas.clientWidth, H = game.canvas.clientHeight
        return { x: Math.round((v.x * 0.5 + 0.5) * W), y: Math.round((-v.y * 0.5 + 0.5) * H), z: v.z, dist: Math.round(Math.hypot(p.x - ${sx}, p.z - ${sz})) }
      `)
      const file = await t.shot(`${SHOT_DIR}/specks/${prefix}${st}-${id}.png`)
      // 矿点上方一块：左右 ±90 像素，往上 260、往下 60（粉尘往上飘）
      const box = [r.x - 90, r.y - 260, r.x + 90, r.y + 60]
      const c = countHues(file, W, H, box)
      const n = c[id]
      if (!have.includes(id) && !have.includes('all')) {
        if (st === 'spawn' || st === 'island') best[id] = Math.max(best[id] ?? 0, n)
      }
      rows.push({ stand: st, id, dist: r.dist, screen: `${r.x},${r.y}`, px: n, all: c })
      console.log(`${st.padEnd(7)} → ${id.padEnd(5)} ${String(r.dist).padStart(4)} m  screen (${r.x}, ${r.y})${r.z < 1 ? '' : ' BEHIND'}  ${id} ${n} px   [${Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ')}]`)
    }
  }
  if (args.check) {
    for (const id of IDS) {
      if (best[id] === undefined) continue
      // 泥金的色类最严（饱和度 > 0.55，而绢本身就是偏黄的），同样看得清的一团，数出来的像素只有别的一半多：门槛按 2/3 算
      const need = id === 'gold' ? Math.round(minPx * 2 / 3) : minPx
      t.expect(best[id] >= need, `${id}：出生点或湖心岛最好的一帧 ${best[id]} 像素（要 ≥ ${need}）`)
    }
  }
  return rows
}
