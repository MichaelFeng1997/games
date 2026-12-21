#!/usr/bin/env node
// 声音的总检查：把每件乐器、每个音效、每段环境素材、每段场景混音都渲染出来，
// 逐项量、逐项断言，并把结果写成 WAV 放进 .shots/audio/，留着试听。
//
//   LB_URL=http://127.0.0.1:5173 node tools/audio-render.mjs            全部（约两三分钟）
//   … node tools/audio-render.mjs --only scene                         只跑名字里带 scene 的部分
//   … node tools/audio-render.mjs --only inst,sfx --no-wav             不写 WAV
//
// 分组：inst 乐器 / sfx 音效 / amb 环境素材 / samples 录音素材 / wash 晕色素材 / ir 混响 / scene 场景混音 /
//       music 各音乐场合 / day 一整个昼夜里音乐的疏密。
// 量出来的总表另存一份 .shots/audio/levels.txt。任何一项不合格，进程以非零码退出。
//
// 每改一次都从头听一遍太费事，所以这里的断言就是“耳朵”：
//   · 不许有 NaN、削波、直流、首尾不归零、孤立的跳变（爆音）；
//   · 一次性的短音峰值归一到 0 dBFS、持续的声音均方根归一到 -20 dBFS（levels.ts 的约定靠它成立）；
//   · 同名的各个变体响度要接近；乐器的音要准；
//   · 该是什么物理性质的声音，就得量得出那个性质（石头比土亮、沙子起得慢、空弦比按音长……）；
//   · 场景混音：整体响度在设计的窗口里，环境的床比事件轻，该静的地方静；真峰值不超过 -1 dBTP；
//   · 录音素材（samples）：在页面里解码，循环接缝、切片首尾、峰值与均方根的约定、总大小。

import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs, SHOT_DIR } from './lib.mjs'
import { openLab } from './audio-page.mjs'
import { analyze, brief, cents, db, decodeF32, loopSeam, momentary, mtof, pitch, quantile, rmsCurve, truePeak, writeWav } from './audio-lib.mjs'

const args = parseArgs()
const only = args.only ? String(args.only).split(',') : null
const want = (group) => !only || only.some((o) => group.includes(o))
const OUT = resolve(SHOT_DIR, 'audio')
const WAV = !args['no-wav']
mkdirSync(OUT, { recursive: true })

const lines = []
const fails = []
let checks = 0
const say = (s = '') => {
  console.log(s)
  lines.push(s)
}
const check = (cond, msg) => {
  checks++
  if (!cond) {
    fails.push(msg)
    say(`  ✗ ${msg}`)
  }
  return !!cond
}
const head = (title) => say(`\n── ${title} ${'─'.repeat(Math.max(4, 100 - title.length))}`)
const wav = (name, channels, sr) => {
  if (WAV) writeWav(resolve(OUT, `${name}.wav`), channels, sr)
}

/** 把若干段声音（各自可以是单声道或立体声）按间隔排成一条，方便连着试听 */
function strip(parts, sr, gap = 0.35) {
  const nch = Math.max(...parts.map((p) => p.length))
  const g = Math.floor(gap * sr)
  const total = parts.reduce((n, p) => n + p[0].length + g, g)
  const out = Array.from({ length: nch }, () => new Float32Array(total))
  let o = g
  for (const p of parts) {
    for (let c = 0; c < nch; c++) out[c].set(p[Math.min(c, p.length - 1)], o)
    o += p[0].length + g
  }
  return out
}

const gain = (chs, dbv) => chs.map((c) => c.map((v) => v * Math.pow(10, dbv / 20)))
const span = (a) => Math.max(...a) - Math.min(...a)
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : String(v))

/** 一段信号里 [a,b) 秒的均方根（dBFS） */
function rmsIn(chs, sr, a, b) {
  let e = 0
  let n = 0
  for (const c of chs) {
    const i1 = Math.min(c.length, Math.floor(b * sr))
    for (let i = Math.floor(a * sr); i < i1; i++) e += c[i] * c[i]
    n += Math.max(0, i1 - Math.floor(a * sr))
  }
  return db(Math.sqrt(e / Math.max(1, n)))
}

/**
 * 质地的粗细：把 [a,b) 秒切成 5 毫秒的小窗求均方根，再除以 60 毫秒的滑动平均（去掉打圈带来的慢起伏），
 * 取它的变异系数。一粒一粒的颗粒 → 小窗能量忽高忽低 → 数大；匀细的沙沙声 → 数小。
 */
function roughness(chs, sr, a, b) {
  const w = Math.floor(0.005 * sr)
  const i0 = Math.floor(a * sr)
  const i1 = Math.floor(b * sr)
  const e = []
  for (let s = i0; s + w <= i1; s += w) {
    let v = 0
    for (const c of chs) for (let i = s; i < s + w; i++) v += c[i] * c[i]
    e.push(Math.sqrt(v / (w * chs.length)))
  }
  const k = 6
  const ratio = []
  for (let i = k; i < e.length - k; i++) {
    let m = 0
    for (let j = i - k; j <= i + k; j++) m += e[j]
    m /= 2 * k + 1
    if (m > 1e-6) ratio.push(e[i] / m)
  }
  const mean = ratio.reduce((s, v) => s + v, 0) / ratio.length
  const sd = Math.sqrt(ratio.reduce((s, v) => s + (v - mean) ** 2, 0) / ratio.length)
  return +(sd / mean).toFixed(3)
}

/** 通用的健康检查 */
function sane(name, a, o = {}) {
  check(a.bad === 0, `${name}：出现 NaN/Inf（${a.bad} 个采样）`)
  check(a.clicks === 0, `${name}：有爆音 ×${a.clicks}（最强 ${a.clickWorst} 倍，在 ${a.clickAt}s）`)
  check(Math.abs(a.dc) < (o.dc ?? 2e-3), `${name}：直流偏移 ${a.dc}`)
  if (o.edge !== false) check(a.edge < 2e-3, `${name}：首尾不归零（${a.edge}）`)
}

const lab = await openLab()
const t0 = Date.now()

try {
  const SR = 48000

  // ═══════════════════════════ 乐器 ═══════════════════════════
  if (want('inst')) {
    head('乐器 inst（峰值归一 0 dBFS；箫按均方根 -20 dBFS）')
    const strips = { open: [], stop: [], harm: [], pipa: [], chime: [] }

    // 古琴：七根空弦、一组按音、一组泛音——音准、余音长短、亮度
    const decay = { open: [], stop: [], harm: [] }
    for (const [art, midis] of [
      ['open', [36, 38, 41, 43, 45, 48, 50]],
      ['stop', [53, 55, 57, 60, 62, 65, 69]],
      ['harm', [65, 69, 72, 74, 77, 81, 84, 89, 93]],
    ]) {
      for (const midi of midis) {
        const r = await lab.raw({ kind: 'guqin', midi, art, vel: 0.62, seed: 5 + midi })
        const a = analyze(r.channels, r.sr)
        const name = `guqin.${art}.${midi}`
        const f = pitch(r.channels[0], r.sr, [0.25, 0.75], 40, 2500)
        const c = cents(f, mtof(midi))
        say(brief(name, a) + `  ${fmt(c)}¢`)
        sane(name, a)
        check(Math.abs(a.peakDb) < 0.1, `${name}：峰值没有归一（${a.peakDb}）`)
        check(Math.abs(c) < 6, `${name}：音不准（${fmt(c)} 音分）`)
        check(a.attackMs <= 25, `${name}：起音太慢（${a.attackMs} ms），不像拨弦`)
        decay[art].push(a.decayMs)
        strips[art].push(gain(r.channels, -12))
      }
    }
    const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length
    say(`  余音（峰值到 -20 dB）均值：散音 ${fmt(mean(decay.open), 0)} ms，按音 ${fmt(mean(decay.stop), 0)} ms，泛音 ${fmt(mean(decay.harm), 0)} ms`)
    check(mean(decay.open) > mean(decay.stop) * 1.3, '古琴：散音的余音应当明显长于按音')
    // 力度：越重越亮
    {
      const soft = analyze((await lab.raw({ kind: 'guqin', midi: 57, art: 'stop', vel: 0.3, seed: 9 })).channels, SR)
      const hard = analyze((await lab.raw({ kind: 'guqin', midi: 57, art: 'stop', vel: 0.9, nail: true, seed: 9 })).channels, SR)
      say(`  力度 → 起音亮度：vel 0.3 ${soft.attackCentroid} Hz，vel 0.9（指甲）${hard.attackCentroid} Hz`)
      check(hard.attackCentroid > soft.attackCentroid * 1.25, '古琴：重拨应当比轻拨亮')
    }
    // 吟猱、绰注、走手：音高轨迹
    {
      const r = await lab.raw({ kind: 'guqin', midi: 57, art: 'stop', vel: 0.6, seed: 3, glides: [{ t: 0.6, to: 60, dur: 0.17 }] })
      const f1 = pitch(r.channels[0], r.sr, [0.2, 0.55])
      const f2 = pitch(r.channels[0], r.sr, [0.9, 1.3])
      say(`  走手 A3→C4：前 ${fmt(cents(f1, mtof(57)))}¢，后 ${fmt(cents(f2, mtof(60)))}¢`)
      check(Math.abs(cents(f1, mtof(57))) < 8 && Math.abs(cents(f2, mtof(60))) < 8, '古琴：走手前后两个音都要准')
      sane('guqin.glide', analyze(r.channels, r.sr))
      strips.stop.push(gain(r.channels, -12))
      const v = await lab.raw({ kind: 'guqin', midi: 60, art: 'stop', vel: 0.6, seed: 4, vib: 22, vibRate: 4.3, grace: -2 })
      sane('guqin.vib', analyze(v.channels, v.sr))
      strips.stop.push(gain(v.channels, -12))
    }
    wav('inst/guqin-open', strip(strips.open, SR), SR)
    wav('inst/guqin-stop', strip(strips.stop, SR), SR)
    wav('inst/guqin-harmonics', strip(strips.harm, SR), SR)

    // 箫：一句——音准、响度归一、气声的量、起音之“软”
    {
      const spec = {
        kind: 'xiao',
        notes: [
          { midi: 69, dur: 1.4, vel: 0.6, vib: 0.7 },
          { midi: 72, dur: 0.7, vel: 0.65 },
          { midi: 74, dur: 2.6, vel: 0.7, vib: 0.7 },
        ],
        seed: 7,
      }
      const r = await lab.raw(spec)
      const a = analyze(r.channels, r.sr)
      const f1 = pitch(r.channels[0], r.sr, [0.5, 1.2], 200, 1500)
      const f3 = pitch(r.channels[0], r.sr, [2.6, 3.6], 200, 1500)
      say(brief('xiao.phrase', a) + `  ${fmt(cents(f1, mtof(69)))}¢ / ${fmt(cents(f3, mtof(74)))}¢`)
      sane('xiao.phrase', a)
      check(Math.abs(a.rmsDb + 20) < 0.6, `箫：均方根没有归一到 -20（${a.rmsDb}）`)
      check(a.peakDb < -6, `箫：峰值过高（${a.peakDb}）`)
      check(Math.abs(cents(f1, mtof(69))) < 15 && Math.abs(cents(f3, mtof(74))) < 15, '箫：音不准')
      check(a.attackMs > 25, `箫：起音太硬（${a.attackMs} ms），应当是气先到`)
      // 气声：2.5 kHz 以上的能量应当有，但远低于乐音
      check(a.bands.high > -45 && a.bands.high < -16, `箫：气声的量不对（高频段 ${a.bands.high} dB）`)
      wav('inst/xiao-phrase', gain(r.channels, 6), r.sr)
      for (const midi of [62, 67, 72, 77, 81]) {
        const n = await lab.raw({ kind: 'xiao', notes: [{ midi, dur: 1.8, vel: 0.6, vib: 0.6 }], seed: midi })
        const f = pitch(n.channels[0], n.sr, [0.5, 1.0], 150, 2000)
        const an = analyze(n.channels, n.sr)
        say(brief(`xiao.${midi}`, an) + `  ${fmt(cents(f, mtof(midi)))}¢`)
        sane(`xiao.${midi}`, an)
        check(Math.abs(cents(f, mtof(midi))) < 15, `xiao.${midi}：音不准（${fmt(cents(f, mtof(midi)))}）`)
      }
    }

    // 琵琶：单音与轮指
    for (const midi of [60, 67, 72, 79]) {
      const r = await lab.raw({ kind: 'pipa', midi, plucks: [{ t: 0, vel: 0.7 }], seed: midi })
      const a = analyze(r.channels, r.sr)
      const f = pitch(r.channels[0], r.sr, [0.08, 0.35], 100, 2500)
      say(brief(`pipa.${midi}`, a) + `  ${fmt(cents(f, mtof(midi)))}¢`)
      sane(`pipa.${midi}`, a)
      check(Math.abs(cents(f, mtof(midi))) < 6, `pipa.${midi}：音不准`)
      check(a.attackMs <= 6, `pipa.${midi}：起音不够脆（${a.attackMs} ms）`)
      strips.pipa.push(gain(r.channels, -12))
    }
    {
      const plucks = []
      for (let t = 0, i = 0; t < 2.5; i++) {
        plucks.push({ t, vel: 0.35 + 0.5 * (t / 2.5) ** 2 })
        t += 1 / (4 + 8 * (t / 2.5))
      }
      const r = await lab.raw({ kind: 'pipa', midi: 72, plucks, ring: 1.2, seed: 3 })
      const a = analyze(r.channels, r.sr)
      say(brief('pipa.tremolo', a))
      sane('pipa.tremolo', a)
      strips.pipa.push(gain(r.channels, -12))
    }
    wav('inst/pipa', strip(strips.pipa, SR), SR)
    {
      const q = analyze((await lab.raw({ kind: 'guqin', midi: 60, art: 'stop', vel: 0.7, seed: 1 })).channels, SR)
      const p = analyze((await lab.raw({ kind: 'pipa', midi: 60, plucks: [{ t: 0, vel: 0.7 }], seed: 1 })).channels, SR)
      say(`  同一个 C4：古琴谱重心 ${q.centroid} Hz、余音 ${q.decayMs} ms；琵琶 ${p.centroid} Hz、${p.decayMs} ms`)
      check(p.centroid > q.centroid * 1.4 && p.decayMs < q.decayMs, '琵琶应当比古琴亮而短')
    }

    // 编钟
    for (const midi of [67, 74, 77, 81, 86]) {
      const r = await lab.raw({ kind: 'chime', midi, vel: 0.7, seed: midi })
      const a = analyze(r.channels, r.sr)
      const f = pitch(r.channels[0], r.sr, [0.4, 1.0], 150, 2500)
      say(brief(`chime.${midi}`, a) + `  ${fmt(cents(f, mtof(midi)))}¢`)
      sane(`chime.${midi}`, a)
      check(Math.abs(cents(f, mtof(midi))) < 10, `chime.${midi}：基音不准`)
      check(a.attackMs <= 8, `chime.${midi}：起音应当是敲击`)
      strips.chime.push(gain(r.channels, -12))
    }
    wav('inst/chime', strip(strips.chime, SR), SR)
  }

  // ═══════════════════════════ 音效 ═══════════════════════════
  if (want('sfx')) {
    head('音效 sfx（各变体；峰值归一 0 dBFS，回放电平见 levels.ts）')
    const cat = await lab.call('catalog')
    say(`  play() 对外的名字：${cat.names.join('、')}`)
    const m = {}
    for (const [name, specs] of Object.entries(cat.sfx)) {
      const parts = []
      const as = []
      for (const spec of specs) {
        const r = await lab.raw(spec)
        const a = analyze(r.channels, r.sr)
        as.push(a)
        parts.push(gain(r.channels, -12))
        sane(`${name}#${spec.v ?? spec.midi}`, a)
        check(Math.abs(a.peakDb) < 0.1, `${name}：峰值没有归一（${a.peakDb}）`)
      }
      const avg = (k) => as.reduce((s, a) => s + a[k], 0) / as.length
      const lu = as.map((a) => a.loud)
      const row = {
        n: as.length,
        dur: avg('dur'),
        lufs: avg('loud'),
        peak: avg('peakDb'),
        spread: span(lu),
        centroid: avg('centroid'),
        attackCentroid: avg('attackCentroid'),
        attackMs: avg('attackMs'),
        decayMs: avg('decayMs'),
        low: avg('rmsDb'),
        bands: as[0].bands,
      }
      m[name] = row
      say(
        `${name.padEnd(22)} ×${row.n}  ${fmt(row.dur, 2).padStart(5)}s  pk ${fmt(row.peak).padStart(5)}  loud ${fmt(row.lufs).padStart(6)} (±${fmt(row.spread / 2)})  ` +
          `cen ${fmt(row.centroid, 0).padStart(5)}/${fmt(row.attackCentroid, 0).padEnd(5)}  atk ${fmt(row.attackMs, 0).padStart(3)}  dec ${fmt(row.decayMs, 0).padStart(4)}`,
      )
      check(row.spread < 7, `${name}：各变体响度相差太大（${fmt(row.spread)} LU）`)
      const audible = name.startsWith('harmonic') || name.startsWith('chime') ? 6 : 2.2
      check(row.dur < audible, `${name}：太长（${fmt(row.dur, 2)} s）`)
      wav(`sfx/${name}`, strip(parts, SR, 0.3), SR)
    }
    // 物理上讲得通吗
    const rel = (a, b, k, f, msg) => check(m[a] && m[b] && f(m[a][k], m[b][k]), `${msg}（${a} ${fmt(m[a]?.[k], 0)} / ${b} ${fmt(m[b]?.[k], 0)}）`)
    const gt = (x, y) => x > y
    rel('step.rock', 'step.earth', 'attackCentroid', gt, '石头上的脚步起音应当比土路亮')
    rel('step.rock', 'step.grass', 'attackMs', (x, y) => x < y, '石头上的脚步起音应当比草地快')
    rel('step.sand', 'step.rock', 'attackMs', gt, '沙地的脚步应当起得慢')
    rel('step.grass', 'step.earth', 'centroid', gt, '草地（叶片摩擦）应当比土路亮')
    rel('step.earth', 'step.wood', 'decayMs', (x, y) => x < y, '木板会“咚”一下，余音应当比土路长')
    rel('step.rock.sprint', 'step.rock', 'lufs', (x, y) => Math.abs(x - y) < 4, '冲刺与行走的缓冲响度应当相近（轻重由回放电平决定）')
    rel('land.body.2', 'land.body.0', 'centroid', (x, y) => x < y * 1.05, '重的落地应当更低沉')
    rel('land.body.2', 'land.body.0', 'decayMs', gt, '重的落地余音更长')
    rel('splash.big', 'splash.small', 'dur', gt, '大水花应当更长')
    rel('breath.out', 'breath.in', 'centroid', (x, y) => x < y, '呼气应当比吸气低')
    rel('ui.tick', 'ui.confirm', 'decayMs', (x, y) => x < y, 'ui.tick 应当比 ui.confirm 短')
    rel('seal', 'ui.tick', 'centroid', (x, y) => x < y, '钤印应当低沉')
    for (const n of ['ui.tick', 'ui.confirm', 'tick.stone']) check(m[n].dur < 0.4, `${n} 应当很短`)
    // 脚步之间的响度要一致：换了地面，不该忽然响一截
    const steps = ['grass', 'earth', 'rock', 'sand', 'wood', 'water'].map((s) => m[`step.${s}`].lufs)
    say(`  六种地面脚步的缓冲响度：${steps.map((v) => fmt(v)).join(' / ')} LUFS（相差 ${fmt(span(steps))}）`)
    check(span(steps) < 9, `各种地面的脚步响度相差太大（${fmt(span(steps))} LU）`)
  }

  // ═══════════════════════════ 环境素材 ═══════════════════════════
  if (want('amb')) {
    head('环境素材 amb（循环：均方根 -20 dBFS，首尾无缝）')
    const loops = [
      ['noise'],
      ['lap'],
      ['stream'],
      ['rain.drops'],
      ['rain.water'],
      ['pine'],
      ['slide'],
      ['flutter'],
      ['cricket', 0],
      ['cricket', 1],
      ['cricket', 2],
      ['frog', 0],
      ['frog', 1],
    ]
    for (const [name, v] of loops) {
      const r = await lab.raw({ kind: 'loop', name, ...(v !== undefined ? { v } : {}) })
      const a = analyze(r.channels, r.sr)
      const label = `loop.${name}${v !== undefined ? '.' + v : ''}`
      const pulsed = name === 'cricket' || name === 'frog'
      const seam = Math.max(...r.channels.map((c) => loopSeam(c, r.sr).count))
      say(brief(label, a) + (seam ? `  SEAM×${seam}` : ''))
      check(a.bad === 0, `${label}：NaN`)
      check(Math.abs(a.dc) < 2e-3, `${label}：直流 ${a.dc}`)
      check(seam === 0, `${label}：循环接缝处有爆音`)
      // 循环内部不该有爆音（蛙也查：它的脉冲是平滑的，不该有台阶）
      check(a.clicks === 0, `${label}：有爆音 ×${a.clicks}（${a.clickWorst} 倍 @${a.clickAt}s）`)
      if (pulsed) check(Math.abs(a.peakDb + 6) < 0.2, `${label}：峰值应当是 -6 dBFS（${a.peakDb}）`)
      else check(Math.abs(a.rmsDb + 20) < 0.7, `${label}：均方根应当是 -20 dBFS（${a.rmsDb}）`)
      check(a.peakDb <= -0.1, `${label}：峰值顶到了满刻度`)
      if (r.channels.length === 2) check(Math.abs(a.balanceDb) < 1.5, `${label}：左右不平衡（${a.balanceDb} dB）`)
      // 响度的起伏：每秒的均方根。连续的床（噪声、溪流）应当平；拍岸、松涛应当有起伏但不能断
      const curve = rmsCurve(r.channels, r.sr, 1)
      if (name === 'noise' || name === 'stream' || name === 'rain.drops') check(span(curve) < 5, `${label}：响度起伏过大（${fmt(span(curve))} dB）`)
      if (name === 'pine' || name === 'lap') check(span(curve) > 3 && span(curve) < 26, `${label}：起伏 ${fmt(span(curve))} dB，应当像呼吸`)
      // 写 WAV：循环播两遍，接缝就在正中，听得出来
      wav(`amb/${label}`, r.channels.map((c) => Float32Array.from([...c, ...c])), r.sr)
    }
    // 控制信号
    {
      const r = await lab.raw({ kind: 'loop', name: 'lfo', v: 0, rate: 8000 })
      const c = r.channels[0]
      let lo = 1
      let hi = -1
      for (const v of c) {
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
      say(`loop.lfo  ${fmt(c.length / r.sr, 1)}s @${r.sr}Hz  范围 ${fmt(lo, 2)} … ${fmt(hi, 2)}  首尾差 ${fmt(Math.abs(c[0] - c[c.length - 1]), 4)}`)
      check(lo >= -1 && hi <= 1 && hi - lo > 1, '阵风控制信号的范围不对')
      check(Math.abs(c[0] - c[c.length - 1]) < 0.02, '阵风控制信号首尾不相接')
    }
    // 鸟
    const birdStrip = []
    for (const species of ['warbler', 'oriole', 'tit', 'dove', 'cuckoo', 'owl']) {
      const lu = []
      const cen = []
      for (let v = 0; v < (species === 'owl' ? 2 : 5); v++) {
        const r = await lab.raw({ kind: 'bird', species, v })
        const a = analyze(r.channels, r.sr)
        sane(`bird.${species}.${v}`, a)
        check(Math.abs(a.peakDb) < 0.1, `bird.${species}.${v}：峰值没有归一`)
        lu.push(a.lufs)
        cen.push(a.centroid)
        if (v < 2) birdStrip.push(gain(r.channels, -14))
        if (v === 0) say(brief(`bird.${species}`, a))
      }
      check(span(lu) < 8, `bird.${species}：各变体响度相差 ${fmt(span(lu))} LU`)
    }
    wav('amb/birds', strip(birdStrip, SR, 0.8), SR)
    // 雨点、钟、鼓
    for (const name of ['drop.leaf', 'drop.water']) {
      const parts = []
      for (let v = 0; v < 6; v++) {
        const r = await lab.raw({ kind: 'foley', name, v })
        const a = analyze(r.channels, r.sr)
        sane(`${name}.${v}`, a)
        parts.push(gain(r.channels, -12))
        if (v === 0) say(brief(name, a))
      }
      wav(`amb/${name}`, strip(parts, SR, 0.25), SR)
    }
    {
      const r = await lab.raw({ kind: 'bell', seed: 7 })
      const a = analyze(r.channels, r.sr)
      const f = pitch(r.channels[0], r.sr, [1.0, 2.5], 60, 600)
      say(brief('bell（晨钟）', a) + `  ${fmt(cents(f, mtof(48)))}¢ vs C3`)
      sane('bell', a)
      check(a.decayMs > 3500, `晨钟：余音太短（${a.decayMs} ms）`)
      check(a.centroid < 700, `晨钟：太亮，不像“很远”（${a.centroid} Hz）`)
      check(Math.abs(cents(f, mtof(48))) < 20 || Math.abs(cents(f, mtof(60))) < 20, '晨钟：嗡音应当落在徵音 C 上')
      wav('amb/bell', gain(r.channels, -8), r.sr)
      const d = await lab.raw({ kind: 'drum', seed: 11 })
      const ad = analyze(d.channels, d.sr)
      say(brief('drum（暮鼓）', ad))
      sane('drum', ad)
      check(ad.centroid < 300, `暮鼓：太亮（${ad.centroid} Hz）`)
      check(ad.decayMs > 250 && ad.decayMs < 2500, `暮鼓：余音 ${ad.decayMs} ms`)
      wav('amb/drum', gain(d.channels, -8), d.sr)
    }
  }

  // ═══════════════════════════ 晕色素材 ═══════════════════════════
  if (want('wash')) {
    head('晕色素材 wash（研色；五种颜色的底）')
    const names = ['green 石绿·角 A', 'ochre 赭石·宫 F', 'blue 石青·羽 D', 'red 朱砂·徵 C', 'gold 泥金·五度相叠']
    const cens = []
    for (let i = 0; i < 5; i++) {
      const g = await lab.raw({ kind: 'grind', pigment: i, seed: 3 })
      const ag = analyze(g.channels, g.sr)
      say(brief(`grind.${i}`, ag))
      sane(`grind.${i}`, ag)
      check(ag.dur > 1.8 && ag.dur < 2.8, `grind.${i}：时长 ${ag.dur}`)
      check(Math.abs(ag.balanceDb) < 2, `grind.${i}：左右不平衡 ${ag.balanceDb}`)
      // 越研越细：后半段的颗粒应当更匀（短时能量的起伏更小）。
      // （起初用峰值因数量，但一段噪声的峰值因数主要看最大的那一个样本，太不稳，换成了质地的粗细）
      const half = Math.floor(g.channels[0].length / 2)
      const a1 = analyze(g.channels.map((c) => c.subarray(Math.floor(0.15 * g.sr), half)), g.sr)
      const a2 = analyze(g.channels.map((c) => c.subarray(half, c.length - Math.floor(0.5 * g.sr))), g.sr)
      const r1 = roughness(g.channels, g.sr, 0.15, ag.dur / 2)
      const r2 = roughness(g.channels, g.sr, ag.dur / 2, ag.dur - 0.5)
      say(`   质地粗细：前半 ${r1} → 后半 ${r2}`)
      check(r2 < r1 * 0.85, `grind.${i}：后半段应当比前半段细匀（粗细 ${r1} → ${r2}）`)
      check(a2.centroid > a1.centroid, `grind.${i}：越研越细，声音应当越来越亮（${a1.centroid} → ${a2.centroid}）`)
      wav(`wash/grind-${i}`, gain(g.channels, -10), g.sr)

      const r = await lab.raw({ kind: 'pad', pigment: i, seed: 17 })
      const a = analyze(r.channels, r.sr)
      const curve = rmsCurve(r.channels, r.sr, 2)
      say(brief(`pad.${names[i]}`, a))
      say(`   每 2 秒的均方根：${curve.join(' ')}`)
      check(a.bad === 0 && a.clicks === 0, `pad.${i}：NaN 或爆音`)
      check(a.edge < 2e-3, `pad.${i}：首尾不归零`)
      check(a.peakDb <= -0.9, `pad.${i}：峰值 ${a.peakDb}`)
      const top = rmsIn(r.channels, r.sr, 13.4, 14.9)
      check(Math.abs(top + 20) < 0.6, `pad.${i}：铺满时的均方根应当是 -20 dBFS（${fmt(top)}）`)
      // 一路涨上去：每 2 秒一格，到第 14 秒单调上升；之后散掉
      let rising = true
      for (let k = 1; k < 7; k++) if (curve[k] < curve[k - 1] - 0.5) rising = false
      check(rising, `pad.${i}：上涨不单调`)
      check(curve[9] < curve[6] - 8, `pad.${i}：铺满之后没有散掉（${curve[6]} → ${curve[9]}）`)
      check(Math.abs(a.balanceDb) < 1.5, `pad.${i}：左右不平衡 ${a.balanceDb}`)
      check(a.corr < 0.98, `pad.${i}：应当是立体声的`)
      cens.push(a.centroid)
      wav(`wash/pad-${i}`, gain(r.channels, 6), r.sr)
    }
    say(`  五种底的谱重心：${cens.join(' / ')} Hz`)
    check(new Set(cens.map((c) => Math.round(c / 40))).size >= 4, '五种底的音色应当彼此不同')
  }

  // ═══════════════════════════ 录音素材 ═══════════════════════════
  if (want('samples')) {
    head('录音 samples（public/audio/*.m4a；在页面里解码，与游戏同一条路）')
    const ids = await lab.call('sampleIds')
    let bytes = 0
    let decoded = 0
    const get = async (id) => {
      const r = await lab.call('sample', id, SR)
      if (!r) return null
      const out = new Float32Array(r.length)
      const step = Math.floor(r.sr * 20)
      for (let from = 0; from < r.length; from += step) out.set(decodeF32(await lab.call('chunk', r.id, 0, from, from + step)), from)
      await lab.call('release', r.id)
      return { ...r, x: out }
    }
    for (const id of ids) {
      const r = await get(id)
      if (!check(r, `${id}：解不出来`)) continue
      const { info, x, sr } = r
      bytes += info.bytes
      decoded += x.length * 4
      if (info.loop) {
        // 床：只看循环的那一圈；接缝处（尾接头）不许有爆音；均方根 -20 dBFS
        const [a0, a1] = info.loop.map((t) => Math.round(t * sr))
        const ring = x.subarray(a0, a1)
        const a = analyze([ring], sr)
        const seam = loopSeam(ring, sr).count
        say(`${id.padEnd(14)} 床 ${fmt(ring.length / sr, 1).padStart(5)} s @${sr}  ${fmt(info.bytes / 1024, 0).padStart(4)} KB  rms ${fmt(a.rmsDb)}  pk ${fmt(a.peakDb)}  LU ${fmt(a.lufs)}  接缝爆音 ${seam}  解码 ${fmt(r.ms, 0)} ms`)
        check(sr === info.rate, `${id}：应当按文件的采样率（${info.rate}）解码，实际 ${sr}`)
        // 编码前是 -20；AAC（32 kHz、48 kb/s）切掉 11 kHz 以上，全在高频的（insect-high）会轻两三 dB
        check(Math.abs(a.rmsDb + 20) < 2.5, `${id}：均方根应当是 -20 dBFS 左右（${a.rmsDb}）`)
        check(a.peakDb < 1, `${id}：峰值 ${a.peakDb} dBFS`)
        check(seam === 0, `${id}：循环接缝处有爆音`)
        check(a.bad === 0 && Math.abs(a.dc) < 3e-3, `${id}：NaN 或直流`)
        // 写 WAV：接缝放在正中（圈尾 3 秒 + 圈头 3 秒），听得出来
        wav(`samples/${id}.seam`, [Float32Array.from([...ring.subarray(ring.length - 3 * sr), ...ring.subarray(0, 3 * sr)])], sr)
      } else {
        // 精灵：每个切片首尾归零、内部没有爆音；同名各变体峰值之最编码前是 -1 dBFS，AAC 解出来常高出将近 1 dB
        const names = Object.entries(info.slices ?? {})
        say(`${id.padEnd(14)} 精灵 ${fmt(x.length / sr, 1).padStart(5)} s @${sr}  ${fmt(info.bytes / 1024, 0).padStart(4)} KB  ${names.length} 个名字  解码 ${fmt(r.ms, 0)} ms`)
        check(sr === SR, `${id}：一次性的声音应当按上下文的采样率（${SR}）解码，实际 ${sr}`)
        for (const [name, list] of names) {
          let pk = 0
          const lus = []
          let worst = 0
          for (const [t0, len] of list) {
            const seg = x.subarray(Math.round(t0 * sr), Math.round((t0 + len) * sr))
            const a = analyze([seg], sr)
            pk = Math.max(pk, a.peakDb)
            lus.push(a.loud)
            worst = Math.max(worst, Math.abs(seg[0]), Math.abs(seg[seg.length - 1]))
            check(a.clicks === 0, `${id}/${name}@${t0}：有爆音 ×${a.clicks}（${a.clickWorst} 倍 @${a.clickAt}s）`)
          }
          say(`   ${name.padEnd(16)} ×${list.length}  峰值 ${fmt(pk)}  响度 ${lus.map((v) => fmt(v)).join(' ')}  首尾 ${worst.toExponential(1)}`)
          check(pk > -2 && pk < 0.5, `${id}/${name}：峰值应当在 -1 … 0 dBFS（${fmt(pk)}）`)
          check(worst < 0.01, `${id}/${name}：切片首尾没有归零（${worst.toExponential(1)}）`)
          check(span(lus) < 7, `${id}/${name}：各变体响度相差太大（${fmt(span(lus))} LU）`)
        }
      }
    }
    say(`  共 ${ids.length} 个文件，压缩后 ${fmt(bytes / 1048576, 2)} MB；全部解码（离线渲染时）${fmt(decoded / 1048576, 1)} MB`)
    check(bytes < 5.2 * 1048576, `录音总大小 ${fmt(bytes / 1048576, 2)} MB 超过 5 MB`)
  }

  // ═══════════════════════════ 混响 ═══════════════════════════
  if (want('ir')) {
    head('混响 ir（能量归一：平方和 = 1）')
    for (const name of ['room', 'valley']) {
      const r = await lab.raw({ kind: 'ir', name })
      let e = 0
      for (const c of r.channels) for (const v of c) e += (v * v) / 2
      const a = analyze(r.channels, r.sr)
      // 余响：能量衰减曲线（Schroeder 反向积分）上 -5 → -25 dB 的时间 ×3
      const c0 = r.channels[0]
      const acc = new Float64Array(c0.length + 1)
      for (let i = c0.length - 1; i >= 0; i--) acc[i] = acc[i + 1] + c0[i] * c0[i]
      const at = (dbv) => {
        const th = acc[0] * Math.pow(10, dbv / 10)
        let i = 0
        while (i < c0.length && acc[i] > th) i++
        return i / r.sr
      }
      const t60 = (at(-25) - at(-5)) * 3
      say(`ir.${name.padEnd(8)} ${fmt(a.dur, 2)}s  能量 ${fmt(e, 3)}  T60≈${fmt(t60, 2)}s  cen ${a.centroid}  bal ${a.balanceDb}  corr ${a.corr}`)
      check(Math.abs(e - 1) < 0.02, `ir.${name}：能量没有归一（${e}）`)
      check(a.bad === 0, `ir.${name}：NaN`)
      check(Math.abs(a.corr) < 0.3, `ir.${name}：左右应当不相关（宽）`)
      check(name === 'room' ? t60 > 0.6 && t60 < 1.6 : t60 > 1.8 && t60 < 4, `ir.${name}：余响时间 ${fmt(t60, 2)} s`)
      wav(`ir/${name}`, r.channels, r.sr)
    }
  }

  // ═══════════════════════════ 场景混音 ═══════════════════════════
  /** 渲染一段场景，尾上收 30 毫秒（渲染到点就停，不是声音自己断的），量 */
  async function scene(name, opts = {}) {
    const r = await lab.mix(name, opts)
    const f = Math.floor(0.03 * r.sr)
    for (const c of r.channels) for (let i = 0; i < f; i++) c[c.length - 1 - i] *= i / f
    const a = analyze(r.channels, r.sr)
    // 真峰值只量完整的混音（分轨不量）
    a.tp = opts.solo ? NaN : +truePeak(r.channels, r.sr).toFixed(2)
    return { ...r, a }
  }
  const sceneLine = (label, s) => {
    const i = s.info
    say(brief(label, s.a))
    say(
      `   同时发声 ≤${i.maxVoices}  限幅 ${fmt(i.maxReduction)} dB  音源 ${i.created}（顶替 ${i.stolen}，放弃 ${i.dropped}）  ` +
        `固定节点 ${i.staticNodes}  左右 ${s.a.balanceDb} dB  相关 ${s.a.corr}  真峰值 ${fmt(s.a.tp, 2)} dBTP  渲染 ${fmt(i.ms, 0)} ms`,
    )
    if (i.samples) say(`   录音：${i.samples.enabled ? `${i.samples.ready} 个文件就绪` : '关'}${i.samples.failed.length ? `，载入失败 ${i.samples.failed.join(' ')}` : ''}；结束时在循环的录音床：${i.samples.beds.join(' ') || '无'}`)
    for (const c of i.cues) say(`   ♪ ${fmt(c.t)}s ${c.kind}（调式 ${'宫商角徵羽'[c.mode]}）${c.notes} 音：琴 ${c.qin}（其中泛音 ${c.harm}）箫 ${c.xiao}`)
  }
  const sceneSane = (name, s, o = {}) => {
    const { a, info } = s
    check(a.bad === 0, `${name}：NaN/Inf`)
    check(a.clicks === 0, `${name}：有爆音 ×${a.clicks}（${a.clickWorst} 倍 @${a.clickAt}s）`)
    check(Math.abs(a.dc) < 1e-3, `${name}：直流 ${a.dc}`)
    check(a.peakDb <= (o.peak ?? -3), `${name}：峰值 ${a.peakDb} dBFS 超过 ${o.peak ?? -3}`)
    if (Number.isFinite(a.tp)) check(a.tp <= -1, `${name}：真峰值 ${a.tp} dBTP 超过 -1`)
    check(!info.samples || info.samples.failed.length === 0, `${name}：有录音载入失败（${info.samples?.failed.join(' ')}）`)
    check(info.maxVoices <= 64, `${name}：同时发声数 ${info.maxVoices} 超过上限`)
    check(info.bank.failed === 0, `${name}：有素材合成失败`)
    if (!o.stress) {
      check(info.dropped === 0, `${name}：有 ${info.dropped} 个声音因为池满没发出来`)
      check(info.stolen === 0, `${name}：有 ${info.stolen} 个声音被顶替掉`)
      check(info.maxReduction > (o.reduction ?? -1.5), `${name}：限幅器压了 ${fmt(info.maxReduction)} dB（它只是保险，平常不该动）`)
      check(Math.abs(a.balanceDb) < 3.5, `${name}：左右不平衡 ${a.balanceDb} dB`)
    }
    if (o.lufs) check(a.lufs >= o.lufs[0] && a.lufs <= o.lufs[1], `${name}：整体响度 ${a.lufs} LUFS 不在 ${o.lufs[0]} … ${o.lufs[1]} 之内`)
  }

  if (want('scene')) {
    head('场景混音 scene（过完整的调音台；与真游戏同一个引擎）')
    // 环境的床抬高，场景整体落在 -23 … -26 LUFS 左右，音乐比床（环境轨瞬时响度的中位）高 6–8 LU。
    // 例外：正午站着（全谷最静的时刻，故意留得静一些）、走到瀑布底（全谷最响的地方）。
    // above：音乐比床高多少 LU 的窗口
    const play = [
      ['dawn-lake', { lufs: [-27, -23], cue: 'dawn', steps: 3, above: [5.5, 9] }],
      ['climb-wind', { lufs: [-27, -23], cue: 'ridge', steps: 3, above: [5, 9] }],
      ['glide', { lufs: [-26, -22], cue: 'soar', above: [5.5, 9] }],
      ['rain-night', { lufs: [-28, -24], cue: 'night', steps: 2, above: [5, 9] }],
      ['noon-still', { lufs: [-31, -26], cue: 'rest', above: [7, 13] }],
      ['pine-falls', { lufs: [-24, -20] }],
      ['swim', { lufs: [-28, -24], steps: 3 }],
      // 溪边：脚步被水声盖住是对的（与瀑布一样不要求）
      ['stream-walk', { lufs: [-27, -22] }],
      ['surfaces', { lufs: [-31, -25], steps: 4 }],
    ]
    const loud = {}
    for (const [name, o] of play) {
      const s = await scene(name)
      sceneLine(name, s)
      sceneSane(name, s, o)
      if (o.cue) check(s.info.cues.some((c) => c.kind === o.cue), `${name}：应当有一句“${o.cue}”的音乐`)
      wav(`scene/${name}`, s.channels, s.sr)
      // 分轨：环境的床必须比事件（音效）轻
      const amb = await scene(name, { solo: 'amb' })
      const sfx = await scene(name, { solo: 'sfx' })
      const mus = await scene(name, { solo: 'mus' })
      loud[name] = { all: s.a.lufs, amb: amb.a.lufs, sfx: sfx.a.lufs, mus: mus.a.lufs, tp: s.a.tp, bal: s.a.balanceDb }
      // 事件比床响多少：音效是一下一下的，积分响度会被两步之间的空白稀释，和连续的床没法比；
      // 所以比“瞬时”的：每 50 毫秒量一次 100 毫秒窗的响度，音效取响起来那些时刻的九成分位，床取中位数
      const sm = momentary(sfx.channels, sfx.sr)
      const am = momentary(amb.channels, amb.sr)
      const evt = quantile(sm.filter((v) => v > -70), 0.9)
      const bed = quantile(am, 0.5)
      loud[name].bed = bed
      say(
        `   分轨响度（LUFS）：环境 ${fmt(amb.a.lufs)} · 音效 ${fmt(sfx.a.lufs)}（峰值 ${fmt(sfx.a.peakDb)}）· 音乐 ${fmt(mus.a.lufs)}（峰值 ${fmt(mus.a.peakDb)}）` +
          `；瞬时：音效响起时 ${fmt(evt)}，床的中位 ${fmt(bed)}`,
      )
      // 走路的场景：每一步都该从床上浮出来（大雨里要求低一点：雨声在高频，脚步在中低频，耳朵分得开）。
      // 滑翔（耳边的风就是主角）、走向瀑布（越走越被水声淹没，本来就该这样）不要求
      if (o.steps) check(evt > bed + o.steps, `${name}：脚步（瞬时 ${fmt(evt)}）应当比环境的床（${fmt(bed)}）高 ${o.steps} LU 以上`)
      if (o.above) {
        const d = mus.a.lufs - bed
        check(d >= o.above[0] && d <= o.above[1], `${name}：音乐比环境的床高 ${fmt(d)} LU，应当在 ${o.above[0]} … ${o.above[1]} 之间`)
      }
      check(amb.a.clicks === 0, `${name}[环境]：有爆音`)
    }
    // 最安静的床：正午站着不动的前 40 秒（没有音乐）
    {
      const s = await scene('noon-still', { seconds: 40 })
      say(`   最安静的时刻（正午、无风、站着）：均方根 ${fmt(s.a.rmsDb)} dBFS，响度 ${fmt(s.a.lufs)} LUFS`)
      check(s.a.rmsDb > -46 && s.a.rmsDb < -31, `最安静的床应当在 -46 … -31 dBFS 之间（${s.a.rmsDb}）：要“在”，但不占注意力`)
    }
    // 总表
    say('')
    say('   场景            整体    环境     床    音效    音乐  音乐-床  真峰值  左右')
    for (const [k, v] of Object.entries(loud)) {
      say(
        `   ${k.padEnd(13)} ${fmt(v.all).padStart(6)} ${fmt(v.amb).padStart(7)} ${fmt(v.bed).padStart(6)} ${fmt(v.sfx).padStart(7)} ${fmt(v.mus).padStart(7)}` +
          ` ${fmt(v.mus - v.bed).padStart(7)} ${fmt(v.tp, 2).padStart(7)} ${fmt(v.bal, 2).padStart(6)}`,
      )
    }

    head('晕色 scene/wash（第 4 秒研色，第 20 秒铺满）')
    const washLu = {}
    for (const id of ['green', 'ochre', 'blue', 'red', 'gold']) {
      const name = `wash-${id}`
      const s = await scene(name)
      sceneLine(name, s)
      sceneSane(name, s, { peak: id === 'gold' ? -2.5 : -3, reduction: id === 'gold' ? -3 : -1.5, lufs: [-24, -17] })
      const curve = rmsCurve(s.channels, s.sr, 2)
      say(`   每 2 秒的均方根：${curve.join(' ')}`)
      // 研色（4–6.3 秒）听得见；之后一路涨到铺满（18–21 秒最响）；铺满后十秒内落回环境
      const before = rmsIn(s.channels, s.sr, 0.2, 2)
      const grind = rmsIn(s.channels, s.sr, 4.1, 6.2)
      const early = rmsIn(s.channels, s.sr, 7, 11)
      const late = rmsIn(s.channels, s.sr, 16, 20.6)
      const after = rmsIn(s.channels, s.sr, 28.5, 30.5)
      check(grind > before + 6, `${name}：研色应当明显高于环境（${fmt(grind)} vs ${fmt(before)}）`)
      check(late > early + 3, `${name}：应当越涨越满（${fmt(early)} → ${fmt(late)}）`)
      check(after < late - 9, `${name}：铺满之后应当散掉（${fmt(late)} → ${fmt(after)}）`)
      let top = 0
      for (let k = 1; k < curve.length; k++) if (curve[k] > curve[top]) top = k
      check(top >= 7 && top <= 10, `${name}：最响的两秒应当在铺满前后（实际在第 ${top * 2}–${top * 2 + 2} 秒）`)
      washLu[id] = s.a.lufs
      wav(`scene/${name}`, s.channels, s.sr)
    }
    say(`  五种晕色的整体响度：${Object.entries(washLu).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ')} LUFS`)
    {
      const four = ['green', 'ochre', 'blue', 'red'].map((k) => washLu[k])
      check(span(four) < 5, `前四种晕色的响度应当相近（相差 ${fmt(span(four))} LU）`)
      check(washLu.gold >= Math.max(...four) - 0.5, '泥金应当是最满的一次')
      for (const k of Object.keys(loud)) {
        if (k === 'pine-falls') continue
        check(Math.min(...four) > loud[k].all, `晕色应当比平常的场景响（${k} ${loud[k].all}）`)
      }
    }
    {
      const s = await scene('wash-afterglow')
      sceneLine('wash-afterglow', s)
      sceneSane('wash-afterglow', s, { peak: -3 })
      check(s.info.cues.some((c) => c.kind === 'afterglow' && c.t > 40), '晕色之后半分钟左右应当有一句“余韵”')
      wav('scene/wash-afterglow', s.channels, s.sr)
    }

    head('极端情况 scene/stress · edge-pause')
    {
      const s = await scene('stress')
      sceneLine('stress', s)
      sceneSane('stress', s, { peak: -0.5, stress: true })
      check(s.info.maxVoices <= 64, '压力之下同时发声数仍在上限之内')
      say(`   → 一切叠满时：峰值 ${s.a.peakDb} dBFS，限幅器最多压 ${fmt(s.info.maxReduction)} dB`)
      wav('scene/stress', s.channels, s.sr)
    }
    {
      const s = await scene('edge-pause')
      sceneLine('edge-pause', s)
      sceneSane('edge-pause', s, {})
      const normal = rmsIn(s.channels, s.sr, 2, 7)
      const edge = rmsIn(s.channels, s.sr, 14.5, 18.5)
      const back = rmsIn(s.channels, s.sr, 22, 23.8)
      const paused = rmsIn(s.channels, s.sr, 25.5, 27.8)
      const resumed = rmsIn(s.channels, s.sr, 29.5, 31.5)
      say(`   平常 ${fmt(normal)} → 世界边缘 ${fmt(edge)} → 走回来 ${fmt(back)} → 暂停 ${fmt(paused)} → 恢复 ${fmt(resumed)} dBFS`)
      check(normal > -50, 'edge-pause：平常应当有声音')
      check(edge < normal - 25 && edge < -60, `edge-pause：世界边缘应当近乎无声（${fmt(edge)}）`)
      check(Math.abs(back - normal) < 6, 'edge-pause：走回来声音应当恢复')
      check(paused < -90, `edge-pause：暂停时应当无声（${fmt(paused)}）`)
      check(Math.abs(resumed - normal) < 8, 'edge-pause：恢复后声音应当回来')
      wav('scene/edge-pause', s.channels, s.sr)
    }
  }

  // ═══════════════════════════ 音乐 ═══════════════════════════
  if (want('music')) {
    head('音乐 music（各场合单独听；只留音乐母线）')
    const names = (await lab.call('sceneNames')).filter((n) => n.startsWith('music-'))
    const peaks = []
    for (const name of names) {
      const s = await scene(name)
      sceneLine(name, s)
      sceneSane(name, s, { peak: -6 })
      const c = s.info.cues[0]
      check(!!c, `${name}：没有起奏`)
      if (!c) continue
      peaks.push(s.a.peakDb)
      // 奏完了吗（最后两秒应当已经静下来）
      const tail = rmsIn(s.channels, s.sr, s.channels[0].length / s.sr - 2, s.channels[0].length / s.sr)
      check(tail < -60, `${name}：渲染结束时音乐还没奏完（尾部 ${fmt(tail)} dBFS）`)
      // 稀疏：有声音的时间里，平均每个音占多久
      const m = /-(\d)$/.exec(name)
      if (m && m[1] === '0') {
        check(c.harm === c.qin && c.xiao === 0, `${name}：一种颜料都没有时，应当全是泛音、没有箫（泛音 ${c.harm}/${c.qin}，箫 ${c.xiao}）`)
      }
      if (m && m[1] === '5') check(c.harm < c.qin, `${name}：五色俱全时应当以按音、散音为主`)
      wav(`music/${name}`, s.channels, s.sr)
    }
    say(`  各场合的峰值：${fmt(Math.min(...peaks))} … ${fmt(Math.max(...peaks))} dBFS`)
    check(span(peaks) < 9, `各场合的峰值相差太大（${fmt(span(peaks))} dB）`)
    // 同一个种子 → 同样的音乐。不要求逐位相同：Chrome 的卷积混响在浮点的最后一位上有出入（实测 1.2e-7），
    // 听不出来；要求差别在 -100 dBFS 以下，也就是音符、时值、音色一个都没变。
    {
      const a = await lab.mix('music-dawn-2', { seconds: 20 })
      const b = await lab.mix('music-dawn-2', { seconds: 20 })
      let md = 0
      for (let i = 0; i < a.channels[0].length; i++) md = Math.max(md, Math.abs(a.channels[0][i] - b.channels[0][i]))
      check(md < 1e-5, `同一个种子渲染两次，结果应当相同（最大差 ${md.toExponential(1)}）`)
    }
  }

  // ═══════════════════════════ 一整天 ═══════════════════════════
  if (want('day')) {
    head('一个昼夜 day（二十分钟；8 kHz 渲染，只为数音乐的疏密）')
    const r = await lab.mix('day', { sr: 8000 })
    const cues = r.info.cues
    for (const c of cues) say(`   ♪ ${String(Math.floor(c.t / 60)).padStart(2)}:${String(Math.floor(c.t % 60)).padStart(2, '0')}  ${c.kind.padEnd(9)} ${'宫商角徵羽'[c.mode]}  ${c.notes} 音（琴 ${c.qin} 箫 ${c.xiao}）`)
    // 音乐占了多少时间：只听音乐母线，数每秒均方根高于 -60 dBFS 的秒数
    const m = await lab.mix('day', { sr: 8000, solo: 'mus' })
    const curve = rmsCurve(m.channels, m.sr, 1)
    const on = curve.filter((v) => v > -60).length
    say(`  二十分钟里音乐起了 ${cues.length} 次，共有声 ${on} 秒（${fmt((on / curve.length) * 100)}%）；同时发声 ≤${r.info.maxVoices}，音源 ${r.info.created}，顶替 ${r.info.stolen}`)
    check(cues.length >= 4 && cues.length <= 12, `一个昼夜里音乐起 ${cues.length} 次：应当在 4 … 12 之间`)
    check(on / curve.length < 0.22, `音乐占了 ${fmt((on / curve.length) * 100)}% 的时间：太满了`)
    check(on / curve.length > 0.04, `音乐只占 ${fmt((on / curve.length) * 100)}% 的时间：太少了`)
    let gapMin = Infinity
    for (let i = 1; i < cues.length; i++) gapMin = Math.min(gapMin, cues[i].t - cues[i - 1].t)
    check(gapMin > 30, `两次音乐之间最短只隔 ${fmt(gapMin)} 秒`)
    check(r.info.dropped === 0, '一整天里不该有声音因为池满而丢失')
    check(r.info.bank.lruBytes <= 30 * 1024 * 1024, `临时缓冲 ${fmt(r.info.bank.lruBytes / 1e6)} MB 超出预算`)
  }
} catch (err) {
  fails.push(`渲染中断：${err?.stack || err}`)
  say(`ERROR: ${err?.stack || err}`)
}

const errs = lab.errors.filter((e) => !/404/.test(e))
if (errs.length) {
  say('\nPAGE ERRORS:')
  for (const e of errs.slice(0, 10)) say('  ' + e.split('\n').slice(0, 4).join('\n  '))
  fails.push(`页面报错 ${errs.length} 条`)
}
await lab.close()

say(`\n${checks} 项检查，${fails.length} 项未通过；用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒。` + (WAV ? `WAV 在 ${OUT}` : ''))
if (fails.length) for (const f of fails) say(`  ✗ ${f}`)
if (!only) writeFileSync(resolve(OUT, 'levels.txt'), lines.join('\n') + '\n')
process.exit(fails.length ? 1 : 0)
