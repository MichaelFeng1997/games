#!/usr/bin/env node
// 录音素材的加工：manifest.json 里的原件 → public/audio/*.m4a（AAC-LC）+ src/audio/samples.gen.ts（文件表）。
//
//   node tools/assets/audio/build.mjs              全部重做
//   node tools/assets/audio/build.mjs --only lake,foley
//   node tools/assets/audio/build.mjs --spec       另外给每个文件出一张频谱图（.shots/assets-audio/）
//
// 原件不进项目。先在 manifest.localDirs 里按 file 找；找不到就从 download 下载到缓存目录
// （$LB_AUDIO_CACHE，缺省是系统临时目录下的 liubai-audio-src）。下载来的只当媒体文件交给 ffmpeg 解码，从不执行。
//
// ── 床（type: bed）──
//   截取 [start, start + length + xfade] → 滤波 → 单声道 → 32 kHz；
//   把多出来的 xfade 秒按等功率交叉淡化叠回开头，做成长 length 秒、首尾无缝的一圈；
//   均方根归一到 rmsDb（缺省 -20 dBFS，与合成的循环同一个约定，levels.ts 的 AMB 就是相对它的偏移），偶尔的尖峰软压；
//   前后各包 wrap 秒的“绕回”（圈尾接在最前、圈头接在最后）。回放时 loopStart = wrap、loopEnd = wrap + length：
//   解码器在文件头尾多出或少掉几十毫秒（AAC 的前导静音），两个循环点附近的内容照样连续，接缝不受影响。
//
// ── 精灵（type: sprite）──
//   一个文件装一族一次性的声音（脚步、水花、鸟、钟……），每个名字若干变体，中间隔 gap 秒的静音；
//   变体要么按 at 给的时间窗切，要么自动找起音挑 pick 个响度最接近的（不被下一声截断、不太短）；
//   起音前留一点空、3 ms 升余弦淡入，30 ms 淡出；起音太尖的（crestDb）先用前视限幅压低那根刺；
//   同名的变体响度拉齐（K 计权最响的 100 ms）；
//   每个名字单独把峰值归一到 peakDb（-1 dBFS），游戏里加载时再按名字归一到 0 dBFS。
//
// 每个文件编码后再用 ffmpeg 解一遍量：循环接缝的响度跳变、接缝处有没有爆音、各切片首尾是否归零，写进 .shots/assets-audio/report.json。

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clicks, loopSeam, loud100, lufs, writeWav } from '../../audio-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const OUT = resolve(ROOT, 'public/audio')
const GEN = resolve(ROOT, 'src/audio/samples.gen.ts')
const REPORT = resolve(ROOT, '.shots/assets-audio')
const FF = process.env.FFMPEG || 'ffmpeg'
const CACHE = process.env.LB_AUDIO_CACHE || join(tmpdir(), 'liubai-audio-src')
const TMP = join(tmpdir(), `liubai-audio-build-${process.pid}`)

const argv = process.argv.slice(2)
const flag = (k) => argv.includes(`--${k}`)
const opt = (k) => {
  const i = argv.indexOf(`--${k}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const only = opt('only')?.split(',') ?? null
const SPEC = flag('spec')

const M = JSON.parse(readFileSync(join(HERE, 'manifest.json'), 'utf8'))
mkdirSync(OUT, { recursive: true })
mkdirSync(REPORT, { recursive: true })
mkdirSync(TMP, { recursive: true })

const dbv = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity)
const lin = (d) => Math.pow(10, d / 20)
const fix = (v, d = 2) => +v.toFixed(d)

// ───────────────────────────── 原件 ─────────────────────────────

function sourcePath(id) {
  const s = M.sources[id]
  if (!s) throw new Error(`清单里没有原件 ${id}`)
  for (const d of M.localDirs ?? []) {
    const p = join(d, s.file)
    if (existsSync(p)) return p
  }
  const p = join(CACHE, s.file)
  if (existsSync(p)) return p
  mkdirSync(CACHE, { recursive: true })
  if (s.zipMember) {
    const zip = join(CACHE, s.download.split('/').pop())
    if (!existsSync(zip)) download(s.download, zip)
    // 只把这一个媒体文件从压缩包里取出来
    writeFileSync(p, execFileSync('unzip', ['-p', zip, s.zipMember], { maxBuffer: 1 << 28 }))
  } else download(s.download, p)
  return p
}

function download(url, path) {
  console.log(`  下载 ${url}`)
  execFileSync('curl', ['-L', '--fail', '--silent', '--show-error', '--retry', '3', '-A', 'liubai-asset-build', '-o', path + '.part', url])
  execFileSync('mv', [path + '.part', path])
}

// ───────────────────────────── ffmpeg ─────────────────────────────

const RESAMPLE = (sr) => `aresample=${sr}:filter_size=64:cutoff=0.95`

/** 截取、滤波、（变速）、单声道、重采样 → Float32Array */
function decode(path, { ss = 0, t, filters = '', rate, speed = 1 }) {
  const af = []
  if (filters) af.push(filters)
  if (speed !== 1) af.push(RESAMPLE(rate), `asetrate=${Math.round(rate * speed)}`)
  af.push(RESAMPLE(rate))
  const args = ['-v', 'error', '-ss', String(ss)]
  if (t) args.push('-t', String(t))
  args.push('-i', path, '-ac', '1', '-af', af.join(','), '-f', 'f32le', '-')
  const out = execFileSync(FF, args, { maxBuffer: 1 << 30 })
  return new Float32Array(out.buffer, out.byteOffset, out.length / 4).slice()
}

/** 编码成 AAC-LC .m4a（优先用系统的 AudioToolbox 编码器，音质好；没有就用 ffmpeg 自带的） */
let encoder = null
function encode(samples, sr, path, bitrate) {
  const wav = join(TMP, 'enc.wav')
  writeWav(wav, [samples], sr)
  const tryEnc = (codec) => {
    execFileSync(FF, ['-v', 'error', '-y', '-i', wav, '-c:a', codec, '-b:a', bitrate, '-map_metadata', '-1', '-movflags', '+faststart', path])
    return codec
  }
  if (!encoder) {
    try {
      encoder = tryEnc('aac_at')
    } catch {
      encoder = tryEnc('aac')
    }
  } else tryEnc(encoder)
}

/** 编码好的文件再解回来（原采样率，不重采样），量它 */
function readBack(path) {
  const out = execFileSync(FF, ['-v', 'error', '-i', path, '-f', 'f32le', '-'], { maxBuffer: 1 << 30 })
  return new Float32Array(out.buffer, out.byteOffset, out.length / 4).slice()
}

function spectrogram(samples, sr, png, w = 1200) {
  const wav = join(TMP, 'spec.wav')
  writeWav(wav, [samples], sr)
  execFileSync(FF, ['-v', 'error', '-y', '-i', wav, '-lavfi', `showspectrumpic=s=${w}x220:legend=1:fscale=log:scale=log:drange=90:color=magma`, '-frames:v', '1', png])
}

// ───────────────────────────── 小工具 ─────────────────────────────

const rms = (x, a = 0, b = x.length) => {
  let e = 0
  for (let i = a; i < b; i++) e += x[i] * x[i]
  return Math.sqrt(e / Math.max(1, b - a))
}
const peak = (x) => {
  let p = 0
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i])
    if (a > p) p = a
  }
  return p
}
const scale = (x, k) => {
  for (let i = 0; i < x.length; i++) x[i] *= k
  return x
}
const quantile = (a, q) => {
  const s = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]
}

/**
 * 前视限幅：增益 = 窗内（前后 att 秒）最小的“需要的增益”，再做一次同长的滑动平均（峰值处仍然 ≤ 需要的），
 * 释放按 rel 秒的一阶回升。不像逐点 tanh 那样削波形，雨点、溅水的瞬态只是被压低几 dB。
 */
function limit(x, ceiling, sr, att = 0.003, rel = 0.08) {
  const n = x.length
  const A = Math.max(1, Math.round(att * sr))
  const need = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = Math.abs(x[i])
    need[i] = a > ceiling ? ceiling / a : 1
  }
  // 滑动最小（单调队列），窗 [i - A, i + A]
  const mn = new Float32Array(n)
  const q = new Int32Array(n + 2 * A + 1)
  let h = 0
  let t = 0
  for (let j = 0; j < n + A; j++) {
    if (j < n) {
      while (t > h && need[q[t - 1]] >= need[j]) t--
      q[t++] = j
    }
    const i = j - A
    if (i < 0) continue
    while (q[h] < i - A) h++
    mn[i] = need[q[h]]
  }
  // 滑动平均（窗长 A），让增益的拐角变圆
  let acc = 0
  const g = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    acc += mn[i]
    if (i >= A) acc -= mn[i - A]
    g[i] = acc / Math.min(i + 1, A)
  }
  const k = 1 - Math.exp(-1 / (rel * sr))
  let cur = 1
  for (let i = 0; i < n; i++) {
    cur = g[i] < cur ? g[i] : cur + (1 - cur) * k
    if (cur > g[i]) cur = g[i]
    x[i] *= cur
  }
  return x
}

/** 均方根归一到 target，尖峰用前视限幅压到 ceiling 以下（编码后的过冲留 1.5 dB 余量）；压过之后均方根略降，再来几遍 */
function normalizeBed(x, target, sr, ceiling = lin(-3)) {
  for (let pass = 0; pass < 4; pass++) {
    scale(x, target / rms(x))
    if (peak(x) <= ceiling) break
    limit(x, ceiling * 0.98, sr)
  }
  return x
}

/** 升余弦淡入淡出 */
function fades(x, inN, outN) {
  for (let i = 0; i < inN && i < x.length; i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / inN)
  for (let i = 0; i < outN && i < x.length; i++) x[x.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / outN)
  return x
}

// ───────────────────────────── 床 ─────────────────────────────

/**
 * 接缝好不好：交叉淡化把 x[a+n ..] 渐渐换成 x[a ..]，听得出的是这两段的差别。
 * 比较两段（各取淡化区的长度，至少 0.3 秒）的全频与高频（一阶差分）能量，取 dB 差大的那个。
 */
function seamScore(x, a, n, m, sr) {
  const w = Math.max(m, Math.round(0.3 * sr))
  const band = (s, hi) => {
    let v = 0
    for (let i = s; i < s + w; i++) {
      const d = hi ? x[i] - x[i - 1] : x[i]
      v += d * d
    }
    return 10 * Math.log10(v / w + 1e-14)
  }
  const p = Math.max(1, a)
  const q = a + n
  return Math.max(Math.abs(band(p, false) - band(q, false)), Math.abs(band(p, true) - band(q, true)))
}

/** 能量包络上最安静的一点（20 ms 窗）：[from, to) 之间 */
function quietest(x, from, to, sr) {
  const w = Math.round(0.02 * sr)
  let best = from
  let bv = Infinity
  for (let s = Math.max(1, from); s + w <= Math.min(to, x.length); s += Math.round(w / 4)) {
    const v = rms(x, s, s + w)
    if (v < bv) {
      bv = v
      best = s + (w >> 1)
    }
  }
  return best
}

function buildBed(o) {
  const D = { ...M.defaults.bed, ...o }
  const sr = D.rate
  const P = Math.round(D.wrap * sr)
  const search = D.search ?? 3
  const x = decode(sourcePath(o.src), { ss: o.start, t: D.length + D.xfade + search + 1.6, filters: o.filters, rate: sr })
  let a = 0
  let n = Math.round(D.length * sr)
  const m = Math.round(D.xfade * sr)
  if (D.pulsed) {
    // 起点、终点都落在两声之间最静的地方，交叉淡化很短，不会叠出“两只虫同时叫”
    a = quietest(x, 0, Math.round(1 * sr), sr)
    const b = quietest(x, a + n - Math.round(1.5 * sr), a + n + Math.round(1.5 * sr), sr)
    n = b - a
  } else {
    let best = Infinity
    const room = Math.min(search * sr, x.length - n - Math.max(m, Math.round(0.3 * sr)) - 2)
    for (let s = 0; s <= room; s += Math.round(0.1 * sr)) {
      const v = seamScore(x, s, n, m, sr)
      if (v < best) {
        best = v
        a = s
      }
    }
  }
  if (x.length < a + n + m) throw new Error(`${o.id}：原件不够长（要 ${(a + n + m) / sr} 秒，只有 ${x.length / sr}）`)
  // 一圈：圈后多取的 m 个样点等功率叠回圈头。y[n-1] = x[a+n-1]，y[0] ≈ x[a+n]——在原件里本来就挨着
  const y = new Float32Array(n)
  y.set(x.subarray(a, a + n))
  for (let i = 0; i < m; i++) {
    const u = ((i + 0.5) / m) * (Math.PI / 2)
    y[i] = x[a + i] * Math.sin(u) + x[a + n + i] * Math.cos(u)
  }
  normalizeBed(y, lin(D.rmsDb + (o.gain ?? 0)), sr)
  const file = new Float32Array(n + 2 * P)
  file.set(y.subarray(n - P), 0)
  file.set(y, P)
  file.set(y.subarray(0, P), P + n)
  const path = join(OUT, `${o.id}.m4a`)
  encode(file, sr, path, D.bitrate)

  // ── 解回来量 ──
  const z = readBack(path)
  const loop = z.subarray(P, P + n)
  // 接缝：两圈首尾相接，量“接缝前 0.5 秒到交叉淡化结束后 0.5 秒”这一段里相邻 100 ms 的最大响度跳变；
  // 再在原件里同样长的每一段上量同样的东西，看接缝这一段排在原件的第几分位——排得靠前说明接缝没比原件自己的起伏更“跳”。
  const w = Math.round(0.1 * sr)
  const hop = Math.round(w / 2)
  const jumpsOf = (arr) => {
    const out = []
    for (let k = w; k + w <= arr.length; k += hop) out.push(Math.abs(dbv(rms(arr, k - w, k)) - dbv(rms(arr, k, k + w))))
    return out
  }
  const z0 = n - Math.round(0.5 * sr)
  const z1 = n + m + Math.round(0.5 * sr)
  const two = new Float32Array(z1 + w + 1)
  // 用编码前的圈来比（编码本身给每 100 ms 的响度添一点抖动，原件那边没有，比起来不公平）；解码后的文件另查接缝爆音
  two.set(y.subarray(0, n), 0)
  two.set(y.subarray(0, two.length - n), n)
  const seamSeg = two.subarray(z0 - w, z1 + w)
  const seamJump = Math.max(...jumpsOf(seamSeg))
  const span = seamSeg.length
  const jumps = jumpsOf(x.subarray(a, a + n + m))
  const per = Math.round((span - 2 * w) / hop) + 1
  const winMax = []
  for (let i = 0; i + per <= jumps.length; i += 2) winMax.push(Math.max(...jumps.slice(i, i + per)))
  const seamClick = loopSeam(loop, sr)
  const three = new Float32Array(n * 3)
  for (let r = 0; r < 3; r++) three.set(loop, r * n)
  const L = n / sr
  const rank = winMax.filter((j) => j < seamJump).length / winMax.length
  const rep = {
    id: o.id,
    type: 'bed',
    src: o.src,
    from: fix(o.start + a / sr, 3),
    seconds: fix(L, 4),
    rate: sr,
    bytes: statSync(path).size,
    decodedSamples: z.length,
    rmsDb: fix(dbv(rms(loop))),
    prePeakDb: fix(dbv(peak(y))),
    peakDb: fix(dbv(peak(loop))),
    lufs: fix(lufs([loop], sr)),
    seamJumpDb: fix(seamJump),
    naturalJumpMedianDb: fix(quantile(winMax, 0.5)),
    naturalJumpP95Db: fix(quantile(winMax, 0.95)),
    naturalJumpMaxDb: fix(Math.max(...winMax)),
    seamRank: fix(rank),
    seamClicks: seamClick.count,
  }
  if (SPEC) spectrogram(three, sr, join(REPORT, `bed-${o.id}.png`))
  return { rep, gen: { url: `audio/${o.id}.m4a`, bytes: rep.bytes, rate: sr, loop: [D.wrap, fix(D.wrap + L, 6)], role: o.role } }
}

// ───────────────────────────── 精灵 ─────────────────────────────

/**
 * 找一个个独立的声音（脚步、敲击）：10 ms 窗的能量包络，每 2.5 ms 一点；
 * 起音 = 比前 60 ms 的最低处高出 riseDb、并且离整段最响处不到 35 dB 的上升沿；
 * 结尾 = 跌到本次峰值以下 45 dB（或底噪以上 3 dB）并维持 7.5 ms，或者碰到下一个起音、或者到了 maxDur。
 */
function findEvents(x, sr, part) {
  const hop = Math.round(0.0025 * sr)
  const win = Math.round(0.01 * sr)
  const env = []
  for (let s = 0; s + win <= x.length; s += hop) env.push(10 * Math.log10(rms(x, s, s + win) ** 2 + 1e-14))
  const floor = quantile(env, 0.1)
  const top = quantile(env, 0.998)
  const rise = part.onsetDb ?? 12
  const back = Math.round(0.06 / 0.0025)
  const on = []
  for (let k = back; k < env.length; k++) {
    let lo = Infinity
    for (let j = k - back; j < k; j++) lo = Math.min(lo, env[j])
    if (env[k] - lo >= rise && env[k] > top - 35) {
      if (on.length && k - on[on.length - 1].k < Math.round(0.15 / 0.0025)) continue
      // 从上升沿往回找到“刚开始抬头”的地方
      let a = k
      while (a > k - back && env[a - 1] > lo + 3) a--
      on.push({ k, a })
    }
  }
  const maxN = Math.round((part.maxDur ?? 0.6) / 0.0025)
  const minN = Math.round((part.minDur ?? 0.08) / 0.0025)
  const ev = []
  for (let i = 0; i < on.length; i++) {
    const { a } = on[i]
    const next = i + 1 < on.length ? on[i + 1].a - 2 : env.length - 1
    let pk = -Infinity
    for (let j = a; j < Math.min(env.length, a + Math.round(0.15 / 0.0025)); j++) pk = Math.max(pk, env[j])
    const quiet = Math.max(pk - 45, floor + 3)
    let e = a + 1
    let below = 0
    let why = 'decay'
    for (; e < env.length; e++) {
      if (e >= next) {
        why = 'next'
        break
      }
      if (e - a >= maxN) {
        why = 'max'
        break
      }
      below = env[e] < quiet ? below + 1 : 0
      if (below >= 3) break
    }
    const tail = env[Math.min(e, env.length - 1)]
    const truncated = why !== 'decay' && tail > pk - 30
    const s0 = Math.max(0, a * hop - Math.round(0.008 * sr))
    const s1 = Math.min(x.length, e * hop + win)
    if (s1 - s0 < minN * hop) continue
    ev.push({ s: s0, e: s1, peakDb: pk, truncated })
  }
  return ev
}

function pick(events, x, sr, n) {
  const ok = events.filter((e) => !e.truncated)
  const pool = ok.length >= n ? ok : events
  for (const e of pool) e.loud = loud100([x.subarray(e.s, e.e)], sr)
  const med = quantile(pool.map((e) => e.loud), 0.5)
  const chosen = []
  for (const e of pool.slice().sort((p, q) => Math.abs(p.loud - med) - Math.abs(q.loud - med))) {
    if (chosen.length >= n) break
    if (chosen.some((c) => Math.abs(c.s - e.s) < 0.3 * sr)) continue
    chosen.push(e)
  }
  return chosen.sort((p, q) => p.s - q.s)
}

function buildSprite(o) {
  const D = { ...M.defaults.sprite, ...o }
  const sr = D.rate
  const gap = Math.round(D.gap * sr)
  const parts = []
  const slices = {}
  const rep = { id: o.id, type: 'sprite', rate: sr, groups: {} }
  let at = gap
  for (const g of o.groups) {
    const vars = []
    for (const part of g.parts) {
      const speed = part.rate ?? 1
      const x = decode(sourcePath(part.src), { ss: part.win[0], t: part.win[1] - part.win[0], filters: part.filters, rate: sr, speed })
      const evs = part.at
        ? part.at.map(([a, b]) => ({ s: Math.round(a * sr), e: Math.min(x.length, Math.round(b * sr)), truncated: false }))
        : pick(
            // avoid：原件里这几段时间不要（例如量出来有一下尖的瞬态，留着会被当成爆音）
            findEvents(x, sr, part).filter((e) => !(part.avoid ?? []).some(([a, b]) => part.win[0] + (e.s / sr) * speed < b && part.win[0] + (e.e / sr) * speed > a)),
            x,
            sr,
            part.pick ?? 1,
          )
      if (!part.at && evs.length < (part.pick ?? 1)) console.log(`  ! ${g.name}：${part.src} 只找到 ${evs.length} 个可用的（要 ${part.pick}）`)
      for (const e of evs) {
        const y = x.slice(e.s, e.e)
        fades(y, Math.round((part.softOnset ?? D.fadeIn) * sr), Math.round((part.fadeOut ?? D.fadeOut) * sr))
        vars.push({ y, pi: g.parts.indexOf(part), src: part.src, from: fix(part.win[0] + (e.s / sr) * speed, 3), truncated: !!e.truncated })
      }
    }
    // crestDb：峰值最多比响度（最响的 100 ms）高这么多。录音的脚步起音是一根很尖的刺（峰值比响度高二十来 dB），
    // 按峰值归一之后整体就太轻；用前视限幅把刺压低几 dB（3 ms 起、60 ms 回，只是压低，不削波形），
    // 同样的峰值下能放得更响，又不至于一步就顶到总线的限幅器
    // 压过之后最响的 100 ms 也轻了一点，所以多压几遍
    if (g.crestDb) for (const v of vars) for (let k = 0; k < 4; k++) limit(v.y, lin(loud100([v.y], sr) + g.crestDb), sr, 0.003, 0.06)
    // 同名的变体：响度拉齐到中位数，再把这个名字的峰值归一到 peakDb
    const louds = vars.map((v) => loud100([v.y], sr))
    const med = quantile(louds, 0.5)
    const cl = g.eqClamp ?? 15
    vars.forEach((v, i) => scale(v.y, lin(Math.max(-cl, Math.min(cl, med - louds[i])) + (g.parts[v.pi]?.gainDb ?? 0))))
    const pk = Math.max(...vars.map((v) => peak(v.y)))
    for (const v of vars) scale(v.y, lin(D.peakDb) / pk)
    slices[g.name] = []
    rep.groups[g.name] = []
    for (const v of vars) {
      parts.push({ at, y: v.y })
      slices[g.name].push([at, v.y.length])
      rep.groups[g.name].push({ src: v.src, from: v.from, dur: fix(v.y.length / sr, 3), loudDb: fix(loud100([v.y], sr)), truncated: v.truncated })
      at += v.y.length + gap
    }
  }
  const file = new Float32Array(at)
  for (const p of parts) file.set(p.y, p.at)
  const path = join(OUT, `${o.id}.m4a`)
  encode(file, sr, path, D.bitrate)

  // ── 解回来量：每个切片的首尾、峰值、爆音 ──
  const z = readBack(path)
  let worstEdge = 0
  let clickCount = 0
  for (const [name, list] of Object.entries(slices)) {
    list.forEach(([s, n], i) => {
      const y = z.subarray(s, s + n)
      const edge = Math.max(Math.abs(y[0]), Math.abs(y[n - 1]))
      worstEdge = Math.max(worstEdge, edge)
      const c = clicks(y, sr)
      clickCount += c.count
      Object.assign(rep.groups[name][i], { peakDb: fix(dbv(peak(y))), edge: +edge.toExponential(1), clicks: c.count, ...(c.count ? { clickAt: fix(c.at, 4), clickRatio: fix(c.worst, 1) } : {}) })
    })
  }
  rep.bytes = statSync(path).size
  rep.seconds = fix(file.length / sr)
  rep.worstEdge = +worstEdge.toExponential(1)
  rep.clicks = clickCount
  if (SPEC) spectrogram(z, sr, join(REPORT, `sprite-${o.id}.png`), Math.min(4000, Math.max(1200, Math.round(file.length / sr) * 40)))
  const sec = {}
  for (const [k, v] of Object.entries(slices)) sec[k] = v.map(([s, n]) => [fix(s / sr, 6), fix(n / sr, 6)])
  return { rep, gen: { url: `audio/${o.id}.m4a`, bytes: rep.bytes, rate: sr, slices: sec, early: !!o.early, role: o.role } }
}

// ───────────────────────────── 主程序 ─────────────────────────────

const genPath = GEN
let prevGen = {}
if (only && existsSync(REPORT + '/gen.json')) prevGen = JSON.parse(readFileSync(REPORT + '/gen.json', 'utf8'))
const gen = { ...prevGen }
const reports = only && existsSync(REPORT + '/report.json') ? JSON.parse(readFileSync(REPORT + '/report.json', 'utf8')) : {}
const t0 = Date.now()
try {
  for (const o of M.outputs) {
    if (only && !only.includes(o.id)) continue
    const t = Date.now()
    const r = o.type === 'bed' ? buildBed(o) : buildSprite(o)
    gen[o.id] = r.gen
    reports[o.id] = r.rep
    const b = r.rep
    if (b.type === 'bed')
      console.log(
        `${o.id.padEnd(14)} 床 ${String(b.seconds).padStart(3)} s  ${(b.bytes / 1024).toFixed(0).padStart(4)} KB  rms ${b.rmsDb}  pk ${b.peakDb}  ${b.lufs} LUFS  ` +
          `编码前峰 ${b.prePeakDb}  接缝段最大跳变 ${b.seamJumpDb} dB（原件同长各段：中位 ${b.naturalJumpMedianDb} / p95 ${b.naturalJumpP95Db}，排位 ${b.seamRank}）爆音 ${b.seamClicks}`,
      )
    else {
      console.log(`${o.id.padEnd(14)} 精灵 ${b.seconds} s  ${(b.bytes / 1024).toFixed(0)} KB  首尾最大 ${b.worstEdge}  爆音 ${b.clicks}  (${Date.now() - t} ms)`)
      for (const [name, list] of Object.entries(b.groups))
        console.log(`   ${name.padEnd(16)} ${list.map((v) => `${v.dur}s/${v.peakDb}${v.truncated ? '✂' : ''}${v.clicks ? `⚡${v.clicks}@${v.clickAt}×${v.clickRatio}` : ''}`).join('  ')}`)
    }
  }
} finally {
  rmSync(TMP, { recursive: true, force: true })
}

// 文件表：按清单的次序
const ordered = {}
for (const o of M.outputs) if (gen[o.id]) ordered[o.id] = gen[o.id]
writeFileSync(REPORT + '/gen.json', JSON.stringify(ordered, null, 1))
writeFileSync(REPORT + '/report.json', JSON.stringify(reports, null, 1))
let total = 0
for (const v of Object.values(ordered)) total += v.bytes
const lines = [
  '// 由 tools/assets/audio/build.mjs 生成，不要手改。录音素材的文件表：public/audio/ 下每个文件的地址、采样率、',
  '// 循环点（床：秒，已含两头的绕回）、切片（精灵：名字 → [起点秒, 长度秒] 的列表）。原件、截取、滤波、授权见 tools/assets/audio/manifest.json。',
  '',
  'export interface SampleFileInfo {',
  '  readonly url: string',
  '  readonly bytes: number',
  '  readonly rate: number',
  '  readonly loop?: readonly [number, number]',
  '  readonly slices?: Readonly<Record<string, readonly (readonly [number, number])[]>>',
  '  /** 一开场就要用：启动时登记在 g.assets 里，等它解码好再出第一帧 */',
  '  readonly early?: boolean',
  '  readonly role: string',
  '}',
  '',
  `/** 共 ${Object.keys(ordered).length} 个文件，${(total / 1048576).toFixed(2)} MB */`,
  'export const SAMPLE_FILES = {',
]
for (const [id, v] of Object.entries(ordered)) {
  lines.push(`  '${id}': {`)
  lines.push(`    url: '${v.url}',`)
  lines.push(`    bytes: ${v.bytes},`)
  lines.push(`    rate: ${v.rate},`)
  if (v.loop) lines.push(`    loop: [${v.loop[0]}, ${v.loop[1]}],`)
  if (v.slices) {
    lines.push('    slices: {')
    for (const [k, list] of Object.entries(v.slices)) lines.push(`      '${k}': [${list.map(([a, b]) => `[${a}, ${b}]`).join(', ')}],`)
    lines.push('    },')
  }
  if (v.early) lines.push('    early: true,')
  lines.push(`    role: ${JSON.stringify(v.role)},`)
  lines.push('  },')
}
lines.push('} as const satisfies Record<string, SampleFileInfo>', '', 'export type SampleFileId = keyof typeof SAMPLE_FILES', '')
writeFileSync(genPath, lines.join('\n'))
console.log(`\n${Object.keys(ordered).length} 个文件，共 ${(total / 1048576).toFixed(2)} MB（public/audio/）；编码器 ${encoder ?? '-'}；用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`)
console.log(`文件表 → ${genPath}\n报告 → ${REPORT}/report.json`)
