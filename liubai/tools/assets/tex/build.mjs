#!/usr/bin/env node
// 《留白》的贴图素材：从博物馆公开（CC0）的宋元明绢本、版画扫描里取出“绢”和“笔”，做成几张 8 位灰度 PNG，放进 public/tex/。
//
//   node tools/assets/tex/build.mjs --src <原图目录> [--out public/tex] [--tmp <临时目录>]
//
// 原图目录里按 manifest.json 每一项的 file 放好原图（下载地址、许可、裁哪一块都在 manifest.json 里）。
// 原图很大（最大的 TIFF 有 122 MB），不进项目。只用 ffmpeg 和 Node 自带的模块，不装任何包。
//
// 产物（全是单通道亮度，颜色一律在 src/render/glsl.ts 里）：
//   silk.png    512²   绢的经纬：赵孟頫《江村渔乐》空白处的绢，高通后做成无缝的一块（128 = 平均）
//   stain.png   1024×576  绢上的旧色：同一卷天空处的水渍、霉点、经向的深浅条（128 = 平均，镜像平铺）
//   stamps.png  1024×768  笔印图集：白 = 墨。每一格一笔，笔的走向一律朝 +V（从上往下写），格子排法见 STAMP_LAYOUT
//                         （与 src/render/textures.ts 的 STAMP_LAYOUT 一致，改了要两边一起改）
//
// 取墨的办法（inkAlpha）：墨 = 1 − 像素 / 附近的绢色；附近的绢色 = 先膨胀四次（取亮的）再大半径模糊。
// 绢本先轻轻模糊一下，免得把绢的经纬也当成墨。

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : a), []),
)
const manifest = JSON.parse(readFileSync(join(HERE, 'manifest.json'), 'utf8'))
const SRC = args.src ? resolve(String(args.src)) : null
const OUT = resolve(String(args.out || join(HERE, '../../../public/tex')))
// 临时文件放系统临时目录（放 public/ 下会被打进发布包）；没指定 --tmp 时做完就删
const TMP = resolve(String(args.tmp || join(tmpdir(), 'liubai-tex-build')))
const FF = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => existsSync(p)) || 'ffmpeg'

if (!SRC) {
  console.log('用法：node tools/assets/tex/build.mjs --src <原图目录>\n原图（放进 --src 目录，文件名照下面）：')
  for (const s of manifest.sources) console.log(`  ${s.file.padEnd(28)} ${s.download}`)
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })
mkdirSync(TMP, { recursive: true })

const srcFile = (id) => {
  const s = manifest.sources.find((x) => x.id === id)
  if (!s) throw new Error(`manifest 里没有 ${id}`)
  const f = join(SRC, s.file)
  if (!existsSync(f)) throw new Error(`缺原图 ${f}（下载：${s.download}）`)
  return f
}

function ff(argv, input) {
  const r = spawnSync(FF, ['-v', 'error', '-y', ...argv], { maxBuffer: 1 << 30, input })
  if (r.status !== 0) throw new Error(`ffmpeg 失败：${r.stderr}`)
  return r.stdout
}

/** 一张灰度图：w、h、data（0..1） */
const img = (w, h, data = new Float32Array(w * h)) => ({ w, h, data })

/** 裁一块，转灰度，读成 0..1 */
function grayCrop(file, [x, y, w, h]) {
  const buf = ff(['-i', file, '-filter_complex', `crop=${w}:${h}:${x}:${y},format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
  const o = img(w, h)
  for (let i = 0; i < w * h; i++) o.data[i] = buf[i] / 255
  return o
}

/** 墨的浓度（白 = 墨）：见文件头 */
function inkAlpha(file, [x, y, w, h], { bg = 12, gain = 2.6, pre = 0 } = {}) {
  const m = 128
  const blur = pre > 0 ? `gblur=sigma=${pre},` : ''
  const graph =
    `[0]crop=${w + 2 * m}:${h + 2 * m}:${x - m}:${y - m},format=gray,${blur}split[a][b];` +
    `[b]dilation,dilation,dilation,dilation,gblur=sigma=${bg}[bg];` +
    `[a][bg]blend=all_expr='clip((1-A/max(B,1))*255*${gain},0,255)',crop=${w}:${h}:${m}:${m}`
  const buf = ff(['-i', file, '-filter_complex', graph, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
  const o = img(w, h)
  for (let i = 0; i < w * h; i++) o.data[i] = buf[i] / 255
  return o
}

/** 亮度曲线：(v − lo) / (hi − lo)，夹到 0..1 */
function levels(a, lo, hi) {
  const o = img(a.w, a.h)
  for (let i = 0; i < a.data.length; i++) o.data[i] = Math.min(1, Math.max(0, (a.data[i] - lo) / (hi - lo)))
  return o
}

function sample(a, x, y) {
  if (x < 0 || y < 0 || x > a.w - 1 || y > a.h - 1) return 0
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const x1 = Math.min(x0 + 1, a.w - 1)
  const y1 = Math.min(y0 + 1, a.h - 1)
  const d = a.data
  return (d[y0 * a.w + x0] * (1 - fx) + d[y0 * a.w + x1] * fx) * (1 - fy) + (d[y1 * a.w + x0] * (1 - fx) + d[y1 * a.w + x1] * fx) * fy
}

/** 在阈值 thr 上找连通的墨块（八邻），返回每块的像素下标、外框、二阶矩 */
function components(a, thr) {
  const { w, h, data } = a
  const lab = new Int32Array(w * h).fill(-1)
  const out = []
  const stack = []
  for (let s = 0; s < w * h; s++) {
    if (lab[s] >= 0 || data[s] < thr) continue
    const id = out.length
    const px = []
    lab[s] = id
    stack.push(s)
    while (stack.length) {
      const p = stack.pop()
      px.push(p)
      const x = p % w
      const y = (p / w) | 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          const q = yy * w + xx
          if (lab[q] < 0 && data[q] >= thr) {
            lab[q] = id
            stack.push(q)
          }
        }
      }
    }
    let mx = 0
    let my = 0
    let x0 = w
    let y0 = h
    let x1 = 0
    let y1 = 0
    let mass = 0
    for (const p of px) {
      const x = p % w
      const y = (p / w) | 0
      const v = data[p]
      mx += x * v
      my += y * v
      mass += v
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
    mx /= mass
    my /= mass
    let cxx = 0
    let cyy = 0
    let cxy = 0
    for (const p of px) {
      const dx = (p % w) - mx
      const dy = ((p / w) | 0) - my
      const v = data[p]
      cxx += dx * dx * v
      cyy += dy * dy * v
      cxy += dx * dy * v
    }
    cxx /= mass
    cyy /= mass
    cxy /= mass
    const tr = cxx + cyy
    const det = cxx * cyy - cxy * cxy
    const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
    const l2 = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
    // 主轴方向（与 +y 的夹角）
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy)
    out.push({ id, px, area: px.length, mass, cx: mx, cy: my, x0, y0, x1, y1, major: Math.sqrt(Math.max(l1, 1e-6)), minor: Math.sqrt(Math.max(l2, 1e-6)), ang })
  }
  return { comps: out, lab }
}

/** 某一块的遮罩（只要这一块的墨，外扩 r 像素，免得把边上的淡墨切掉） */
function maskOf(a, lab, id, r = 2) {
  const { w, h } = a
  const m = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) if (lab[i] === id) m[i] = 1
  for (let k = 0; k < r; k++) {
    const n = m.slice()
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x
        if (!m[i] && (m[i - 1] || m[i + 1] || m[i - w] || m[i + w])) n[i] = 1
      }
    }
    m.set(n)
  }
  const o = img(w, h)
  for (let i = 0; i < w * h; i++) o.data[i] = m[i] ? a.data[i] : 0
  return o
}

/**
 * 把源图里的一块（中心 cx,cy，方向 ang：笔的走向，弧度，0 = 朝 +y）转正、缩放后放进 cw×ch 的格子：
 * 格子的 +V 对着笔的走向，scale = 格子像素 / 源像素。feather 给格子四边一圈渐隐（按格子边长的比例）。
 */
function cell(a, cx, cy, ang, scale, cw, ch, feather = 0, round = false) {
  const o = img(cw, ch)
  const c = Math.cos(ang)
  const s = Math.sin(ang)
  // 先在源图上按缩放倍数预先模糊一下（缩小时不起锯齿）：简单的盒子平均，取 k×k 个点
  const k = scale < 0.7 ? Math.min(4, Math.ceil(1 / scale)) : 1
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      let v = 0
      for (let j = 0; j < k; j++) {
        for (let i = 0; i < k; i++) {
          const u = (x + (i + 0.5) / k - cw / 2) / scale
          const t = (y + (j + 0.5) / k - ch / 2) / scale
          // 格子的 (u, t) → 源图：t 沿着笔的走向 (s?, c)，u 横着
          const sx = cx + u * c + t * -s
          const sy = cy + u * s + t * c
          v += sample(a, sx, sy)
        }
      }
      v /= k * k
      if (feather > 0) {
        if (round) {
          const r = Math.hypot((x + 0.5) / cw - 0.5, (y + 0.5) / ch - 0.5) * 2
          v *= smooth(1, 1 - feather * 2, r)
        } else {
          const fx = Math.min(x + 0.5, cw - x - 0.5) / (cw * feather)
          const fy = Math.min(y + 0.5, ch - y - 0.5) / (ch * feather)
          v *= smooth(0, 1, Math.min(fx, 1)) * smooth(0, 1, Math.min(fy, 1))
        }
      }
      o.data[y * cw + x] = v
    }
  }
  return o
}

function smooth(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** 峰值归一到 1（取第 99.5 百分位当峰，免得一两个噪点占了峰） */
function normalize(a, pct = 0.995) {
  const v = Array.from(a.data).filter((x) => x > 0.02).sort((p, q) => p - q)
  const peak = v.length ? v[Math.min(v.length - 1, Math.floor(v.length * pct))] : 1
  for (let i = 0; i < a.data.length; i++) a.data[i] = Math.min(1, a.data[i] / Math.max(peak, 1e-3))
  return a
}

/** 笔的哪一头重（起笔）：沿主轴的前一半、后一半各有多少墨；重的那头放在格子上方 */
function headFirst(a, comp) {
  const c = Math.cos(comp.ang)
  const s = Math.sin(comp.ang)
  let fwd = 0
  let back = 0
  for (const p of comp.px) {
    const dx = (p % a.w) - comp.cx
    const dy = ((p / a.w) | 0) - comp.cy
    // 主轴方向 (c, s) 在 (x, y) 里
    const t = dx * c + dy * s
    const v = a.data[p]
    if (t > 0) fwd += v * (1 + Math.abs(t) / comp.major)
    else back += v * (1 + Math.abs(t) / comp.major)
  }
  return fwd > back
}

// ───────────────────────────── 图集排法（与 textures.ts 的 STAMP_LAYOUT 一致） ─────────────────────────────

export const STAMP_LAYOUT = manifest.stampLayout
const AW = manifest.stampAtlas.width
const AH = manifest.stampAtlas.height

function put(atlas, fam, idx, c) {
  const L = STAMP_LAYOUT[fam]
  if (idx >= L.count) return false
  const ox = L.x + (idx % L.cols) * L.w
  const oy = L.y + Math.floor(idx / L.cols) * L.h
  for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) atlas[(oy + y) * AW + ox + x] = c.data[y * L.w + x]
  return true
}

function writeGrayPng(file, w, h, f32) {
  const buf = Buffer.alloc(w * h)
  for (let i = 0; i < w * h; i++) buf[i] = Math.round(Math.min(1, Math.max(0, f32[i])) * 255)
  ff(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-i', '-', '-frames:v', '1', '-pix_fmt', 'gray', file], buf)
}

// ───────────────────────────── 1. 绢 ─────────────────────────────

function buildSilk() {
  const S = manifest.silk
  const [x, y] = S.crop
  const N = S.size
  const K = S.wrap
  const M = N + K
  // 高通：128 + (A − 大半径模糊) × gain；再把多出来的 K 像素交叉淡入到对边（保方差的淡入，接缝处不变灰）
  const xf = (A, B, V) =>
    `if(lt(${V},${K}),clip(128+((A-128)*(${V}/${K})+(B-128)*(1-${V}/${K}))/sqrt((${V}/${K})*(${V}/${K})+(1-${V}/${K})*(1-${V}/${K})),0,255),A)`
  const graph =
    `[0]crop=${M + 128}:${M + 128}:${x - 64}:${y - 64},format=gray,split[a][b];` +
    `[b]gblur=sigma=${S.sigma}[bl];` +
    `[a][bl]blend=all_expr='clip(128+(A-B)*${S.gain},0,255)',crop=${M}:${M}:64:64[hp];` +
    `[hp]split[h1][h2];[h1]crop=${N}:${M}:0:0[ha];[h2]crop=${K}:${M}:${N}:0,pad=${N}:${M}:0:0[hb];` +
    `[ha][hb]blend=all_expr='${xf('A', 'B', 'X')}'[H];` +
    `[H]split[v1][v2];[v1]crop=${N}:${N}:0:0[va];[v2]crop=${N}:${K}:0:${N},pad=${N}:${N}:0:0[vb];` +
    `[va][vb]blend=all_expr='${xf('A', 'B', 'Y')}',format=gray`
  ff(['-i', srcFile(S.source), '-filter_complex', graph, '-frames:v', '1', join(OUT, 'silk.png')])
  console.log(`silk.png ${N}²`)
}

function buildStain() {
  const S = manifest.stain
  const [x, y, w, h] = S.crop
  const [ow, oh] = S.size
  // 缩小、高通（去掉整卷的明暗），再把均值拉回 128、标准差拉到 S.std
  // （先轻轻模糊掉经纬：那是 silk.png 的事，这里只要大块的旧色）
  const graph = `[0]crop=${w}:${h}:${x}:${y},format=gray,scale=${ow}:${oh}:flags=area,gblur=sigma=${S.blur},split[a][b];[b]gblur=sigma=${S.sigma}[bl];[a][bl]blend=all_expr='clip(128+(A-B)*4,0,255)'`
  const buf = ff(['-i', srcFile(S.source), '-filter_complex', graph, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
  let mean = 0
  for (let i = 0; i < buf.length; i++) mean += buf[i]
  mean /= buf.length
  let v2 = 0
  for (let i = 0; i < buf.length; i++) v2 += (buf[i] - mean) ** 2
  const sd = Math.sqrt(v2 / buf.length)
  const f = new Float32Array(buf.length)
  for (let i = 0; i < buf.length; i++) f[i] = (128 + ((buf[i] - mean) * S.std) / sd) / 255
  writeGrayPng(join(OUT, 'stain.png'), ow, oh, f)
  console.log(`stain.png ${ow}×${oh}（原标准差 ${sd.toFixed(1)} → ${S.std}）`)
}

// ───────────────────────────── 2. 笔印 ─────────────────────────────

/** 长线（披麻）：在阈值上找细长的连通块，转成竖的，重的一头朝上 */
function pickLines(src, opt, atlas, start, want) {
  const ink = levels(inkAlpha(srcFile(src.source), src.crop, src.ink), opt.lo ?? 0, opt.hi ?? 1)
  const { comps, lab } = components(ink, opt.thr)
  const L = STAMP_LAYOUT.pima
  const good = comps
    // 碰到裁切边的不要（笔被切断了）
    .filter((c) => c.x0 > 1 && c.y0 > 1 && c.x1 < ink.w - 2 && c.y1 < ink.h - 2)
    .filter((c) => c.area >= opt.minArea && c.major * 4 >= opt.minLen && c.major * 4 <= opt.maxLen && c.major / c.minor >= opt.elong)
    .sort((a, b) => b.major - a.major)
  let n = 0
  for (const c of good) {
    if (n >= want) break
    const m = maskOf(ink, lab, c.id, 2)
    // 沿主轴、横着各量一下实际的长短（二阶矩只是估计，弯的笔会量短）
    const ca = Math.cos(c.ang)
    const sa = Math.sin(c.ang)
    let t0 = Infinity
    let t1 = -Infinity
    let s0 = Infinity
    let s1 = -Infinity
    for (const p of c.px) {
      const dx = (p % ink.w) - c.cx
      const dy = ((p / ink.w) | 0) - c.cy
      const t = dx * ca + dy * sa
      const sv = -dx * sa + dy * ca
      t0 = Math.min(t0, t)
      t1 = Math.max(t1, t)
      s0 = Math.min(s0, sv)
      s1 = Math.max(s1, sv)
    }
    const len = t1 - t0 + 6
    let scale = (L.h * 0.94) / len
    // 太粗（或太弯）的笔缩小一点，免得出了格子
    if ((s1 - s0 + 6) * scale > L.w * 0.9) scale = (L.w * 0.9) / (s1 - s0 + 6)
    const mx = c.cx + ca * (t0 + t1) / 2 - sa * (s0 + s1) / 2
    const my = c.cy + sa * (t0 + t1) / 2 + ca * (s0 + s1) / 2
    // 主轴 (cos ang, sin ang)；格子里 +V 朝重的那一头的反方向（起笔在上）
    const head = headFirst(ink, c)
    // cell() 的 ang：+V 方向 = (−sin a, cos a)；要 +V = 从头到尾
    const dir = head ? [-ca, -sa] : [ca, sa]
    const a = Math.atan2(-dir[0], dir[1])
    const cc = normalize(cell(m, mx, my, a, scale, L.w, L.h))
    if (put(atlas, 'pima', start + n, cc)) n++
  }
  console.log(`  披麻 ${src.source}：候选 ${good.length}，取 ${n}`)
  return n
}

/** 点：小而圆的连通块 */
function pickDots(src, opt, atlas, start, want) {
  const ink = levels(inkAlpha(srcFile(src.source), src.crop, src.ink), opt.lo ?? 0, opt.hi ?? 1)
  const { comps, lab } = components(ink, opt.thr)
  const L = STAMP_LAYOUT.moss
  const good = comps
    .filter((c) => {
      const side = Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1
      return side >= opt.minSide && side <= opt.maxSide && c.major / c.minor <= opt.maxElong && c.area >= opt.minArea
    })
    .sort((a, b) => b.mass - a.mass)
  // 大小错开：隔着取，不全是最大的
  const step = Math.max(1, Math.floor(good.length / want))
  let n = 0
  for (let i = 0; i < good.length && n < want; i += step) {
    const c = good[i]
    const m = maskOf(ink, lab, c.id, 2)
    const side = Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1
    const scale = (L.w * 0.72) / side
    const cc = normalize(cell(m, (c.x0 + c.x1) / 2 + 0.5, (c.y0 + c.y1) / 2 + 0.5, 0, scale, L.w, L.h))
    if (put(atlas, 'moss', start + n, cc)) n++
  }
  console.log(`  点 ${src.source}：候选 ${good.length}，取 ${n}`)
  return n
}

/** 手挑的窗口：[cx, cy, 笔的走向（度，0 = 朝下，正 = 往右偏）, 源图上的高（像素）]，四边渐隐 */
function pickWindows(src, opt, fam, atlas, start) {
  let ink = inkAlpha(srcFile(src.source), src.crop, src.ink)
  if (opt.lo !== undefined) ink = levels(ink, opt.lo, opt.hi ?? 1)
  const L = STAMP_LAYOUT[fam]
  let n = 0
  for (const [cx, cy, deg, srcH] of opt.windows) {
    const scale = L.h / srcH
    const a = (-deg * Math.PI) / 180
    const cc = normalize(cell(ink, cx, cy, a, scale, L.w, L.h, opt.feather ?? 0.14, !!opt.round), 0.998)
    if (put(atlas, fam, start + n, cc)) n++
  }
  console.log(`  ${fam} ${src.source}：取 ${n}`)
  return n
}

function buildStamps() {
  const atlas = new Float32Array(AW * AH)
  const st = manifest.stamps
  let i = 0
  for (const s of st.pima) i += pickLines(s, s.pick, atlas, i, s.pick.count)
  i = 0
  for (const s of st.moss) i += pickDots(s, s.pick, atlas, i, s.pick.count)
  for (const fam of ['fupi', 'pine', 'cluster']) {
    i = 0
    for (const s of st[fam]) i += pickWindows(s, s.pick, fam, atlas, i)
  }
  writeGrayPng(join(OUT, 'stamps.png'), AW, AH, atlas)
  console.log(`stamps.png ${AW}×${AH}`)
}

// --dump：只把每个来源取出来的墨存成 PNG（在 --tmp 目录里），挑窗口时对着看
if (args.dump) {
  const st = manifest.stamps
  for (const fam of Object.keys(st)) {
    for (const s of st[fam]) {
      let ink = inkAlpha(srcFile(s.source), s.crop, s.ink)
      if (s.pick.lo !== undefined) ink = levels(ink, s.pick.lo, s.pick.hi ?? 1)
      const f = join(TMP, `ink-${fam}-${s.source}.png`)
      writeGrayPng(f, ink.w, ink.h, ink.data)
      console.log(f)
    }
  }
  process.exit(0)
}

const only = args.only ? String(args.only).split(',') : ['silk', 'stain', 'stamps']
if (only.includes('silk')) buildSilk()
if (only.includes('stain')) buildStain()
if (only.includes('stamps')) buildStamps()
if (!args.tmp) rmSync(TMP, { recursive: true, force: true })
