#!/usr/bin/env node
// 量 tools/record.mjs 录出来的片子：录音的床与脚步在不在声音里。
//
//   node tools/assets/audio/proof.mjs .shots/audio-proof.mp4 [tools/assets/audio/proof-shots.mjs]
//
// 四项检查：
//   1. 各段的响度（积分、每秒的瞬时、真峰值），以及脚步的起音数（1–6 kHz 能量的跳升）；
//   2. 整支片子的频谱图（.shots/assets-audio/proof-spectrogram.png）；
//   3. 床的互相关：把片子的声音与 public/audio/ 下的录音原样比对。床是按原样循环播放的（只是增益在变），
//      如果片子里真有这张床，归一化互相关在某个延时上会有一个远高于底噪的尖峰；没在用的录音（对照组）则没有。
//   4. 脚步的模板匹配：脚步是精灵里的切片，回放时速率随机浮动（0.93–1.07），所以把每个切片按一串速率重采样，
//      逐一与片子做归一化互相关，数相关度 > 0.5 的命中。合成的脚步与录音的切片不相关，命中只能来自录音。
// 只读、只算，不改任何东西。

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fft, lufs, truePeak } from '../../audio-lib.mjs'
import { SHOT_DIR } from '../../lib.mjs'

const ROOT = resolve(import.meta.dirname, '../../..')
const mp4 = resolve(process.argv[2] ?? resolve(SHOT_DIR, 'audio-proof.mp4'))
const shotsPath = resolve(process.argv[3] ?? resolve(import.meta.dirname, 'proof-shots.mjs'))
const shots = (await import(pathToFileURL(shotsPath).href)).default
const OUT = resolve(SHOT_DIR, 'assets-audio')
mkdirSync(OUT, { recursive: true })

/** 用 ffmpeg 解成 float32（声道交错） */
function decode(path, sr, ch) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vn', '-ac', String(ch), '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 })
  const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
  const n = all.length / ch
  const out = Array.from({ length: ch }, () => new Float32Array(n))
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) out[c][i] = all[i * ch + c]
  return out
}

const SR = 48000
const stereo = decode(mp4, SR, 2)
const total = stereo[0].length / SR
console.log(`${mp4}\n  ${total.toFixed(2)} s，积分响度 ${lufs(stereo, SR).toFixed(1)} LUFS，真峰值 ${truePeak(stereo, SR).toFixed(2)} dBTP`)

// ── 各段：片头淡入之后按镜头单的时长排（转场是硬切） ──
const segs = []
{
  let t = 0
  for (const s of shots.segments) {
    segs.push({ name: s.name, a: t, b: t + s.duration })
    t += s.duration
  }
}

/** 1–6 kHz 带内能量（10 ms 一格）的跳升：一步一个 */
function onsets(x, sr) {
  // 两个一阶滤波凑一个粗带通
  const hp = Math.exp((-2 * Math.PI * 1000) / sr)
  const lp = Math.exp((-2 * Math.PI * 6000) / sr)
  let h = 0
  let px = 0
  let l = 0
  const hop = Math.floor(0.01 * sr)
  const env = []
  let e = 0
  for (let i = 0; i < x.length; i++) {
    h = hp * (h + x[i] - px)
    px = x[i]
    l = (1 - lp) * h + lp * l
    e += l * l
    if ((i + 1) % hop === 0) {
      env.push(10 * Math.log10(e / hop + 1e-12))
      e = 0
    }
  }
  let n = 0
  let last = -1e9
  for (let k = 3; k < env.length; k++) {
    const base = Math.min(env[k - 3], env[k - 2])
    if (env[k] - base > 6 && k - last > 18) {
      n++
      last = k
    }
  }
  return n
}

for (const s of segs) {
  const a = Math.floor(s.a * SR)
  const b = Math.min(stereo[0].length, Math.floor(s.b * SR))
  const chs = stereo.map((c) => c.subarray(a, b))
  const per = []
  for (let t = 0; t + 1 <= (b - a) / SR; t++) per.push(lufs(chs.map((c) => c.subarray(t * SR, (t + 1) * SR)), SR).toFixed(1))
  const mono = new Float32Array(b - a)
  for (let i = 0; i < mono.length; i++) mono[i] = (chs[0][i] + chs[1][i]) / 2
  s.lufs = lufs(chs, SR)
  console.log(`  ${s.name.padEnd(8)} ${s.a.toFixed(1)}–${s.b.toFixed(1)} s  积分 ${s.lufs.toFixed(1)} LUFS  真峰值 ${truePeak(chs, SR).toFixed(2)} dBTP  起音 ${onsets(mono, SR)} 个`)
  console.log(`           每秒：${per.join(' ')}`)
}

// ── 频谱图 ──
const png = resolve(OUT, 'proof-spectrogram.png')
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-lavfi', 'showspectrumpic=s=1600x480:legend=1:scale=log:fscale=log:color=magma:start=20:stop=16000', png])
console.log(`  频谱图：${png}`)

// ── 互相关 ──
const XR = 12000
const mix = decode(mp4, XR, 1)[0]
// samples.gen.ts 是 TypeScript：只取要比对的几个文件的循环点，用正则读
const gen = readFileSync(resolve(ROOT, 'src/audio/samples.gen.ts'), 'utf8')
function loopOf(id) {
  const m = gen.match(new RegExp(`'${id}': \\{[^}]*?loop: \\[([\\d.]+), ([\\d.]+)\\]`))
  return m ? [+m[1], +m[2]] : null
}
function nextPow2(n) {
  let p = 1
  while (p < n) p <<= 1
  return p
}

/** 归一化互相关的最大值与底噪（中位数）。ring 是录音循环的一圈，x 是片子的一段 */
function xcorr(x, ring) {
  const r2 = new Float64Array(ring.length * 2)
  r2.set(ring, 0)
  r2.set(ring, ring.length)
  const N = nextPow2(r2.length + x.length)
  const ar = new Float64Array(N)
  const ai = new Float64Array(N)
  const br = new Float64Array(N)
  const bi = new Float64Array(N)
  ar.set(r2)
  for (let i = 0; i < x.length; i++) br[i] = x[i]
  fft(ar, ai)
  fft(br, bi)
  // A · conj(B)，再反变换（用正变换 + 取共轭实现）
  for (let i = 0; i < N; i++) {
    const re = ar[i] * br[i] + ai[i] * bi[i]
    const im = ai[i] * br[i] - ar[i] * bi[i]
    ar[i] = re
    ai[i] = -im
  }
  fft(ar, ai)
  let ex = 0
  for (const v of x) ex += v * v
  const acc = new Float64Array(r2.length + 1)
  for (let i = 0; i < r2.length; i++) acc[i + 1] = acc[i] + r2[i] * r2[i]
  const lags = ring.length
  const vals = new Float64Array(lags)
  let best = 0
  let at = 0
  for (let k = 0; k < lags; k++) {
    const er = acc[k + x.length] - acc[k]
    const c = ar[k] / N / Math.sqrt(ex * er + 1e-20)
    vals[k] = Math.abs(c)
    if (Math.abs(c) > best) {
      best = Math.abs(c)
      at = k
    }
  }
  const sorted = Float64Array.from(vals).sort()
  return { best, at: at / XR, floor: sorted[Math.floor(sorted.length / 2)] }
}

const PLAN = {
  shore: { want: ['lake', 'wind-grass', 'wind-gust'], control: ['stream', 'rain-water', 'frogs'] },
  // 溪桥在北岸，离湖也不远：湖水也该在
  bridge: { want: ['stream', 'brook', 'wind-grass', 'fall-far', 'lake'], control: ['rain-water', 'frogs', 'insects'] },
}
console.log('  互相关（片子 vs 录音原件，12 kHz 单声道；尖峰 / 底噪）：')
for (const s of segs) {
  const plan = PLAN[s.name]
  if (!plan) continue
  const x = mix.subarray(Math.floor(s.a * XR), Math.floor(s.b * XR))
  const row = []
  for (const [kind, ids] of [
    ['应在', plan.want],
    ['对照', plan.control],
  ]) {
    for (const id of ids) {
      const lp = loopOf(id)
      if (!lp) continue
      const src = decode(resolve(ROOT, 'public/audio', `${id}.m4a`), XR, 1)[0]
      const ring = src.subarray(Math.round(lp[0] * XR), Math.round(lp[1] * XR))
      const c = xcorr(x, ring)
      row.push(`${kind} ${id} ${c.best.toFixed(3)}/${c.floor.toFixed(3)}（×${(c.best / c.floor).toFixed(0)}）`)
    }
  }
  console.log(`    ${s.name.padEnd(8)} ${row.join('  ')}`)
}

// ── 脚步：切片模板匹配 ──
const foley = decode(resolve(ROOT, 'public/audio/foley.m4a'), XR, 1)[0]
function slicesOf(file, name) {
  const block = gen.slice(gen.indexOf(`'${file}': {`))
  const m = block.match(new RegExp(`'${name.replace('.', '\\.')}': \\[((?:\\[[\\d.]+, [\\d.]+\\],? ?)+)\\]`))
  if (!m) return []
  return [...m[1].matchAll(/\[([\d.]+), ([\d.]+)\]/g)].map((k) => [+k[1], +k[2]])
}
/** 模板 t（短）在 x（长）上的归一化互相关序列 */
function match(x, t) {
  const N = nextPow2(x.length + t.length)
  const ar = new Float64Array(N)
  const ai = new Float64Array(N)
  const br = new Float64Array(N)
  const bi = new Float64Array(N)
  for (let i = 0; i < x.length; i++) ar[i] = x[i]
  for (let i = 0; i < t.length; i++) br[i] = t[i]
  fft(ar, ai)
  fft(br, bi)
  for (let i = 0; i < N; i++) {
    const re = ar[i] * br[i] + ai[i] * bi[i]
    const im = ai[i] * br[i] - ar[i] * bi[i]
    ar[i] = re
    ai[i] = -im
  }
  fft(ar, ai)
  let et = 0
  for (const v of t) et += v * v
  const acc = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) acc[i + 1] = acc[i] + x[i] * x[i]
  const out = new Float32Array(Math.max(0, x.length - t.length))
  for (let k = 0; k < out.length; k++) out[k] = ar[k] / N / Math.sqrt(et * (acc[k + t.length] - acc[k]) + 1e-20)
  return out
}
/** 线性内插重采样：按速率 r 回放（r > 1 变短） */
function rate(t, r) {
  const n = Math.floor(t.length / r)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = i * r
    const k = Math.floor(p)
    const f = p - k
    out[i] = (t[k] ?? 0) * (1 - f) + (t[k + 1] ?? 0) * f
  }
  return out
}
const STEP_NAMES = { shore: ['step.sand', 'step.grass', 'step.earth'], bridge: ['step.earth', 'step.wood', 'step.grass'] }
console.log('  脚步（片子 vs 录音切片，各变体 × 速率 0.92–1.14；相关度 > 0.5 的命中，0.25 秒内只算一次）：')
for (const s of segs) {
  const names = STEP_NAMES[s.name]
  if (!names) continue
  const x = mix.subarray(Math.floor(s.a * XR), Math.floor(s.b * XR))
  const row = []
  for (const name of names) {
    // 每个时刻取所有模板里最好的相关度
    const best = new Float32Array(x.length)
    for (const [t0, len] of slicesOf('foley', name)) {
      // 只用起音附近的 120 ms：尾巴里混着原录音的环境，模板短一点更准
      const tpl = foley.subarray(Math.round(t0 * XR), Math.round((t0 + Math.min(len, 0.12)) * XR))
      for (let r = 0.92; r <= 1.141; r += 0.01) {
        const c = match(x, rate(tpl, r))
        for (let k = 0; k < c.length; k++) if (c[k] > best[k]) best[k] = c[k]
      }
    }
    let hits = 0
    let top = 0
    for (let k = 0; k < best.length; k++) {
      top = Math.max(top, best[k])
      if (best[k] > 0.5) {
        hits++
        k += Math.floor(0.25 * XR)
      }
    }
    row.push(`${name} 命中 ${hits}（最高 ${top.toFixed(2)}）`)
  }
  console.log(`    ${s.name.padEnd(8)} ${row.join('  ')}`)
}
