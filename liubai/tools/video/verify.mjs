#!/usr/bin/env node
// 验片：检查一支录好的 MP4 有没有问题。
//
//   node tools/video/verify.mjs .shots/<名字>.mp4 [--work .shots/video/<名字>] [--sheet 16]
//
// 查五样：
//   1. 流：H.264 High / yuv420p / 1920×1080 / 帧率恒定 / AAC 48 kHz 立体声 / 声画一样长 / 色彩标记 / faststart；
//   2. 小样：均匀抽 16 帧拼一张图（.shots/<名字>-sheet.png），用眼睛看；
//   3. 运动是否均匀：相邻两帧的平均差（tblend + signalstats）逐帧算出来，和左右邻居的中位数比——
//      重帧（几乎为零）或掉帧（突然翻倍）都会是离群点；再用 mpdecimate 数“近似重复”的帧；
//      另外从录制时的遥测（模拟里的真值）算镜头每帧的位移与转角，看有没有突变；
//   4. 声音：响度（EBU R128）、真峰值、有没有长段的静音；
//   5. 声画同步：遥测里记着跳、落地、开伞、入水发生在第几帧；在成片的声音里找这些时刻附近的起音，量偏差。

import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, basename, dirname } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { parseArgs, SHOT_DIR } from '../lib.mjs'
import { FFMPEG, FFPROBE, probe, run } from './ffmpeg.mjs'

const args = parseArgs()
const file = resolve(String(args._[0] || ''))
if (!existsSync(file)) {
  console.log('用法：node tools/video/verify.mjs <成片.mp4> [--work 目录]')
  process.exit(2)
}
const name = basename(file).replace(/\.mp4$/, '')
const work = resolve(String(args.work || resolve(SHOT_DIR, 'video', name)))
const fails = []
const check = (ok, msg) => {
  console.log(`  ${ok ? '✓' : '✗'} ${msg}`)
  if (!ok) fails.push(msg)
  return ok
}
const median = (a) => {
  const s = [...a].sort((x, y) => x - y)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}
const q = (a, p) => {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}

// ───────────────────────────── 1. 流 ─────────────────────────────
console.log(`\n1. 流  ${file}`)
const pr = probe(file)
const v = pr.streams.find((s) => s.codec_type === 'video')
const a = pr.streams.find((s) => s.codec_type === 'audio')
const fps = eval(v.r_frame_rate)
const vDur = +v.duration
const aDur = +a.duration
console.log(
  `  视频 ${v.codec_name} ${v.profile} L${v.level / 10} ${v.width}×${v.height} ${v.pix_fmt} ${v.r_frame_rate}（平均 ${v.avg_frame_rate}）${v.nb_frames} 帧 ${vDur.toFixed(3)} s ` +
    `${(v.bit_rate / 1e6).toFixed(1)} Mbit/s；色彩 ${v.color_primaries}/${v.color_transfer}/${v.color_space} ${v.color_range}`,
)
console.log(`  声音 ${a.codec_name} ${a.profile} ${a.sample_rate} Hz ${a.channels} 声道 ${(a.bit_rate / 1000).toFixed(0)} kbit/s ${aDur.toFixed(3)} s`)
console.log(`  文件 ${(+pr.format.size / 1e6).toFixed(1)} MB，${(+pr.format.duration).toFixed(2)} s`)
check(v.codec_name === 'h264' && /High/.test(v.profile) && v.pix_fmt === 'yuv420p', 'H.264 High 4:2:0（QuickTime、浏览器都能硬解）')
check(v.width === 1920 && v.height === 1080, '1920×1080')
check(v.r_frame_rate === v.avg_frame_rate, `帧率恒定（${v.r_frame_rate}）`)
check(a.codec_name === 'aac' && +a.sample_rate === 48000 && a.channels === 2, 'AAC 48 kHz 立体声')
check(Math.abs(vDur - aDur) < 0.05, `声画一样长（差 ${((aDur - vDur) * 1000).toFixed(0)} ms）`)
check(v.color_primaries === 'bt709' && v.color_space === 'bt709', '色彩标记 BT.709')
{
  // faststart：moov 在 mdat 之前
  const head = readFileSync(file).subarray(0, 1 << 16).toString('latin1')
  const moov = head.indexOf('moov')
  const mdat = head.indexOf('mdat')
  check(moov >= 0 && (mdat < 0 || moov < mdat), 'faststart（网页里边下边放）')
}

// ───────────────────────────── 2. 小样 ─────────────────────────────
const nSheet = Number(args.sheet || 16)
const sheet = resolve(dirname(file), `${name}-sheet.png`)
{
  const cols = 4
  const rows = Math.ceil(nSheet / cols)
  const every = vDur / nSheet
  await run(['-y', '-i', file, '-vf', `fps=1/${every.toFixed(4)},scale=480:-1,tile=${cols}x${rows}`, '-frames:v', '1', sheet])
  console.log(`\n2. 小样 ${sheet}（每 ${every.toFixed(2)} 秒一帧）`)
}

// ───────────────────────────── 3. 运动 ─────────────────────────────
console.log('\n3. 运动是否均匀')
const man = existsSync(resolve(work, 'manifest.json')) ? JSON.parse(readFileSync(resolve(work, 'manifest.json'), 'utf8')) : null
/** 不参与离群判断的帧：转场、首尾淡入淡出 */
const excluded = (t) => {
  if (!man) return false
  if (t < man.fadeIn + 0.1 || t > man.seconds - man.fadeOut - 0.1) return true
  for (const p of man.parts) {
    if (!p.transition || p.transition.kind === 'cut') continue
    const d = p.transition.dur
    if (t > p.start - 0.1 && t < p.start + d + 0.1) return true
  }
  for (const p of man.parts) if (Math.abs(t - p.start) < 0.1) return true // 硬切的那一帧
  return false
}
{
  const { err } = await run(['-i', file, '-vf', 'scale=960:-1,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'], {
    quiet: false,
  })
  const d = []
  for (const m of err.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)) d.push(+m[1])
  // d[i] = 第 i 帧与第 i+1 帧的差
  // 关键帧：编码器每 2 秒（以及切景处）放一个 I 帧，几乎静止的画面上它会让纹理“刷新”一下，
  // 差值在这一帧略高——那是编码，不是运动
  const key = new Set()
  {
    const r = spawnSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' })
    for (const line of r.stdout.split('\n')) if (line.trim()) key.add(Math.round(+line * fps))
  }
  const flagged = []
  const keyNoise = []
  const still = [] // 一段静止的画面（题字、定场），不是重帧
  let dups = 0
  let considered = 0
  for (let i = 0; i < d.length; i++) {
    const t = (i + 1) / fps
    if (excluded(t)) continue
    considered++
    // 单帧的尖刺或凹坑：和左边几帧比、和右边几帧比，都离谱才算（运动本身由慢变快是台阶，不是尖刺）
    const L = d.slice(Math.max(0, i - 5), i)
    const R = d.slice(i + 1, i + 6)
    if (L.length < 2 || R.length < 2) continue
    const ml = median(L)
    const mr = median(R)
    // 重帧：画面在动，偏偏这一对几乎一样（前后都在动）；连着一片都几乎一样，是静止的镜头
    if (d[i] < 0.02) {
      if (ml > 0.1 && mr > 0.1) dups++
      else still.push(t)
      continue
    }
    const rl = ml > 0.05 ? d[i] / ml : 1
    const rr = mr > 0.05 ? d[i] / mr : 1
    const m = (ml + mr) / 2
    const spike = rl > 1.9 && rr > 1.9
    const dip = rl < 0.45 && rr < 0.45
    // 既要比例离谱，也要绝对差看得出来（几乎静止的画面上比例很容易翻倍，但差不到 0.5）
    if (!((spike || dip) && Math.abs(d[i] - m) > 0.5)) continue
    const f = { f: i + 1, t: +t.toFixed(3), diff: d[i], local: +m.toFixed(3), r: +(d[i] / m).toFixed(2) }
    if (spike && key.has(i + 1) && m < 1 && d[i] - m < 1.5) keyNoise.push(f)
    else flagged.push(f)
  }
  const spans = (ts) => {
    const out = []
    for (const t of ts) {
      const last = out[out.length - 1]
      if (last && t - last[1] < 0.1) last[1] = t
      else out.push([t, t])
    }
    return out.map((r) => r[0].toFixed(2) + (r[1] > r[0] ? '–' + r[1].toFixed(2) : '')).join('，')
  }
  console.log(`  逐帧差：${d.length} 对，参与判断 ${considered}；中位 ${median(d).toFixed(3)}，p5 ${q(d, 0.05).toFixed(3)}，p95 ${q(d, 0.95).toFixed(3)}（0..255 的平均绝对差）`)
  check(dups === 0, `没有重帧（前后都在动、这一对却几乎相同的帧：${dups}）`)
  if (still.length) console.log(`     静止的画面（连着几乎不变，不算重帧）：${spans(still)} 秒`)
  check(flagged.length === 0, `没有单帧的跳变或停顿（比左右邻近帧都大 ×1.9 以上或都小 ×0.45 以下：${flagged.length}）`)
  if (keyNoise.length) console.log(`     关键帧处的纹理刷新（几乎静止的画面上，编码造成，不算）：${keyNoise.map((f) => `第 ${f.f} 帧 ${f.diff.toFixed(2)}/${f.local}`).join('，')}`)
  for (const f of flagged.slice(0, 12)) console.log(`     第 ${f.f} 帧（${f.t}s）差 ${f.diff}，邻近中位 ${f.local}，比 ${f.r}`)
}
{
  const { err } = await run(['-i', file, '-vf', 'mpdecimate', '-loglevel', 'debug', '-f', 'null', '-'], { quiet: false })
  // mpdecimate 找的是“和上一帧几乎一样”的帧。画面里只有很小的东西在动（人在远处游水、镜头停着）时它也会删，
  // 那不是重帧；所以只把它当参考，列出位置，真正的重帧判断看上面的逐帧差和录制时的截图指纹
  const tb = +(v.time_base.split('/')[1]) / +(v.time_base.split('/')[0] || 1)
  const drops = [...err.matchAll(/mpdecimate.*?drop pts:(\d+)/g)].map((m) => +m[1] / tb)
  const keeps = [...err.matchAll(/mpdecimate.*?keep pts:(\d+)/g)].length
  const inner = drops.filter((t) => !excluded(t))
  const runs = []
  for (const t of inner) {
    const last = runs[runs.length - 1]
    if (last && t - last[1] < 0.1) last[1] = t
    else runs.push([t, t])
  }
  console.log(`  mpdecimate（默认阈值，仅供参考）：保留 ${keeps}，判为近似重复 ${drops.length}（转场、淡入淡出以外 ${inner.length}：${runs.map((r) => r[0].toFixed(2) + (r[1] > r[0] ? '–' + r[1].toFixed(2) : '')).join('，') || '无'} 秒）`)
}
// 模拟里的真值：镜头每帧的位移和转角
const segs = []
if (man) {
  for (const p of man.parts) {
    const j = resolve(work, `${p.tag}.json`)
    if (existsSync(j)) segs.push({ ...p, tel: JSON.parse(readFileSync(j, 'utf8')) })
  }
  let worst = 0
  let worstAt = ''
  for (const s of segs) {
    const F = s.tel.frames_
    const sp = []
    for (let i = 1; i < F.length; i++) {
      const [x0, y0, z0] = F[i - 1].c
      const [x1, y1, z1] = F[i].c
      sp.push({ move: Math.hypot(x1 - x0, y1 - y0, z1 - z0), turn: (F[i].turn * Math.PI) / 180 })
    }
    // 突变：这一帧的位移与前后两帧平均的差，相对整段的典型位移
    const typM = median(sp.map((x) => x.move)) + 1e-3
    const typT = median(sp.map((x) => x.turn)) + 1e-4
    let jm = 0
    let jt = 0
    let at = 0
    for (let i = 1; i < sp.length - 1; i++) {
      const em = Math.abs(sp[i].move - (sp[i - 1].move + sp[i + 1].move) / 2) / typM
      const et = Math.abs(sp[i].turn - (sp[i - 1].turn + sp[i + 1].turn) / 2) / typT
      if (Math.max(em, et) > Math.max(jm, jt)) at = i
      jm = Math.max(jm, em)
      jt = Math.max(jt, et)
    }
    const mm = sp.map((x) => x.move)
    const tt = sp.map((x) => (x.turn * 180) / Math.PI)
    console.log(
      `  ${s.tag}：镜头每帧位移 中位 ${(median(mm) * 100).toFixed(1)} cm（p95 ${(q(mm, 0.95) * 100).toFixed(1)}），转角 中位 ${median(tt).toFixed(3)}°（p95 ${q(tt, 0.95).toFixed(3)}°）；` +
        `最大的不平滑 位移 ${jm.toFixed(2)}×、转角 ${jt.toFixed(2)}×（第 ${at + 1} 帧，${F[at + 1]?.m}）`,
    )
    if (Math.max(jm, jt) > worst) {
      worst = Math.max(jm, jt)
      worstAt = `${s.tag} 第 ${at + 1} 帧`
    }
  }
  const dup = segs.reduce((n, s) => n + (s.tel.dupFrames ?? 0), 0)
  check(dup === 0, `录制时没有截到重复的画面（相邻两帧截图字节完全相同：${dup}）`)
  check(worst < 1.5, `镜头运动没有突变（相邻帧位移/转角与前后平均的偏差 ≤ 1.5 倍典型值；最大 ${worst.toFixed(2)}，在 ${worstAt}）`)
}

// ───────────────────────────── 4. 声音 ─────────────────────────────
console.log('\n4. 声音')
{
  const { err } = await run(['-i', file, '-af', 'ebur128=peak=true,silencedetect=noise=-50dB:d=0.4', '-f', 'null', '-'], { quiet: false })
  const I = +(err.match(/I:\s+(-?[\d.]+) LUFS/g)?.pop()?.match(/-?[\d.]+/)?.[0] ?? NaN)
  const LRA = +(err.match(/LRA:\s+([\d.]+) LU/g)?.pop()?.match(/[\d.]+/)?.[0] ?? NaN)
  const tp = err.match(/Peak:\s+(-?[\d.]+) dBFS/g)
  const TP = tp ? +tp.pop().match(/-?[\d.]+/)[0] : NaN
  const silences = [...err.matchAll(/silence_start: (-?[\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)].map((m) => [+m[1], +m[2]])
  console.log(`  响度 ${I} LUFS，响度范围 ${LRA} LU，真峰值 ${TP} dBFS`)
  check(I > -40 && I < -12, '不是静音，也不过响')
  check(TP < -0.5, '没有削波')
  const inner = silences.filter(([s0, s1]) => s1 > 1.5 && s0 < vDur - 1.5)
  check(inner.length === 0, `中间没有 0.4 秒以上低于 −50 dBFS 的静音（${inner.map((x) => x.map((y) => y.toFixed(2)).join('–')).join('，') || '无'}）`)
}

// ───────────────────────────── 5. 声画同步 ─────────────────────────────
console.log('\n5. 声画同步')
if (!segs.length) console.log('  （没有遥测，跳过）')
else {
  const SR = 48000
  const pcm = await new Promise((res, rej) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'])
    const bufs = []
    p.stdout.on('data', (d) => bufs.push(d))
    p.on('close', (c) => (c === 0 ? res(Buffer.concat(bufs)) : rej(new Error('解码失败'))))
  })
  const x = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  // 起音包络：一阶差分（去掉低频的床）在 2 ms 窗里的能量
  const hop = SR / 500
  const env = new Float32Array(Math.floor(x.length / hop))
  for (let i = 0; i < env.length; i++) {
    let e = 0
    for (let k = i * hop + 1; k < (i + 1) * hop; k++) {
      const dv = x[k] - x[k - 1]
      e += dv * dv
    }
    env[i] = e
  }
  const KINDS = { 'player:jump': '起跳', 'glide:open': '开伞', 'player:land': '落地', 'water:enter': '入水', 'climb:grab': '抓岩' }
  const offs = []
  for (const s of segs) {
    for (const f of s.tel.frames_) {
      for (const e of f.e ?? []) {
        if (!KINDS[e]) continue
        // 这一帧在成片里出现的时刻
        const t = s.start + f.f / fps
        if (excluded(t)) continue
        const i0 = Math.floor((t - 0.2) * 500)
        const i1 = Math.floor((t + 0.3) * 500)
        if (i0 < 25 || i1 >= env.length) continue
        // 起音：窗里“比之前 50 ms 的平均高出最多倍”的那一刻
        let best = -1
        let bestR = 0
        for (let i = i0; i < i1; i++) {
          let base = 0
          for (let k = i - 25; k < i - 2; k++) base += env[k]
          base = base / 23 + 1e-12
          const r = env[i] / base
          if (r > bestR) {
            bestR = r
            best = i
          }
        }
        const off = (best / 500 - t) * 1000
        offs.push({ kind: KINDS[e], t, off, ratio: bestR })
        console.log(`  ${KINDS[e]}  画面 ${t.toFixed(3)}s（${s.tag} 第 ${f.f} 帧）→ 声音起音 ${(best / 500).toFixed(3)}s，偏 ${off >= 0 ? '+' : ''}${off.toFixed(0)} ms（起音强度 ×${bestR.toFixed(0)}）`)
      }
    }
  }
  const clear = offs.filter((o) => o.ratio > 8)
  if (clear.length) {
    const worst = Math.max(...clear.map((o) => Math.abs(o.off)))
    check(worst <= 45, `清楚的起音都落在画面那一帧附近（${clear.length} 个，最大偏差 ${worst.toFixed(0)} ms；一帧 ${(1000 / fps).toFixed(1)} ms，人耳察觉声画不同步约在 ±45 ms 以上）`)
  } else console.log('  （没有足够清楚的起音可量）')
}

console.log(fails.length ? `\n✗ ${fails.length} 项没过` : '\n✓ 全部通过')
process.exit(fails.length ? 1 : 0)
