#!/usr/bin/env node
// 录游玩视频：按一份“镜头单”逐段逐帧地录，配上游戏自己的声音，接成一支 MP4。
//
//   LB_URL=http://127.0.0.1:5173 node tools/record.mjs tools/video/shots/test.mjs [--out 名字]
//        [--fps 60|30] [--fast] [--only 段名,段名] [--reuse] [--jobs 3] [--crf 16] [--preset slow] [--loudness -18|game]
//
//   --fast    截图用 JPEG（q95）：约快一倍，给打样用；默认 PNG（无损）
//   --only    只录这几段（其余段若录过、文件还在，就沿用）
//   --reuse   录过的段（.shots/video/<名字>/ 下的文件还在）不重录，只重新接片——调转场、调段落时用
//   --jobs N  同时录几段（默认 3；每段一个独立的 Chrome）
//
// 成片：.shots/<名字>.mp4（1920×1080，H.264 High + AAC，sRGB 色彩标记，QuickTime 和浏览器都能放）。
// 每段的中间文件、声音、逐帧遥测在 .shots/video/<名字>/。验片：node tools/video/verify.mjs .shots/<名字>.mp4
//
// ── 为什么这样录 ──
// 不是实时录屏。游戏以 harness 模式打开（没有实时循环），每一帧推进整数个 1/60 秒的物理步、渲染、
// 用 CDP 截图（含 HTML 界面：题字、提示、气……），图直接流进 ffmpeg。截一帧要几十毫秒也没关系——
// 模拟时间只按帧走，所以成片里每一帧的间隔严格相等，不会掉帧、不会重帧。
// 声音也不是录的：每一步记下声音系统要读的 Scene 快照和所有游戏事件，录完画面后，用游戏自己的声音引擎
// 在 OfflineAudioContext 里按同样的时间把这一段重放出来（和 src/audio/lab.ts 的离线混音同一条路）。
// 所以声画是按采样对齐的，跳、落地、开伞的声音落在它发生的那一帧上。
//
// ── 镜头单 ──
// 一个 ES 模块，默认导出：
//
//   export default {
//     fps: 60,                     // 60 或 30（物理总是 60 Hz；30 fps 时每帧推进两步）
//     size: [1920, 1080],
//     fadeIn: 0.8, fadeOut: 1.4,   // 成片首尾从绢色淡入、淡出到绢色（秒）
//     transition: { kind: 'ink', dur: 0.9 },   // 段与段之间的默认转场：ink 墨晕 | silk 过绢 | dissolve 叠化 | cut 硬切
//     loudness: -18,               // 成片的积分响度（LUFS），用一个固定增益调到这里（真峰值不过 −1 dBTP）；null = 保持游戏原混音
//     segments: [ 段, 段, … ],
//   }
//
// 段：
//   name       段名（文件名用）
//   query      开局状态，URL 参数（对象或字符串），见 src/core/debug.ts：
//              t 时刻、pig 颜料、weather 天气、pos=x,z 或 x,y,z、cam=yaw,pitch,dist、seed、flow=title（走卷首标题）…
//   ui         显示界面（默认 true）
//   preroll    开拍前先空跑几秒（镜头、布料、环境声的床都稳下来；也可以在这期间先走起来）。默认 4
//   duration   录几秒
//   camera     起始镜头：{ mode: 'follow'|'auto'|'hold', yaw, pitch, dist, lag, side, glidePitch, maxRate }
//   audio      { start: true } 这一段开头补发 game:start（音乐的开场句在 3 秒后进来）
//   transition 这一段与前一段怎么接（覆盖默认）
//   timeline   动作表，见下
//
// 时间线：每条动作触发一次。条件三选一（可以叠加）：
//   at: 秒（相对开拍；负数 = 预滚期间） | near: [x, z], r: 半径 | on: 'air'|'glide'|'ground'|'swim'|'climb', after: 秒
// 动作：
//   go: [[x,z], …], run: 'walk'|'sprint', speed: 0..1（摇杆推多深）, stopAtEnd: true, arrive: 1.2, lookahead: 3
//                              沿一条顺滑的曲线走过这些点（纯追踪；到终点前减速停下；stopAtEnd:false 则保持方向一直走）
//   stick: [x, y], ease: 秒    直接推摇杆（相对镜头，y 前 x 右）
//   stop: 秒                   松开摇杆（在这么长时间里松完）
//   press: 'jump'|'interact'|'map'|…, for: 秒   点一下（跳默认按住 0.45 秒＝跳满）
//   down: 'sprint' / up: 'sprint'               按住 / 松开
//   cam: 'follow' | 'auto' | { lag, side, pitch, dist, … }    跟随（稳的手：二阶阻尼转向去路，side 偏到侧后方）/ 交给游戏自己
//   cam: { yaw | dyaw, pitch, dist }, over: 秒   在 over 秒里推到这个角度并停住（五次缓动）
//   free: { pos, target, fov }, to: { pos, target, fov }, over: 秒, blend: 秒   自由机位（可推拉）；free: null 交还（blend 秒混回）
//   hud: false|true / time: 0.7 / timeScale: 40 / weather: 'rain' / grant: 'green'（从脚下晕开）/ cue: 'soar'（音乐场合）
//   eval: 'js'                 页面里执行（可用 lb、game、rec）
//
// 例子见 tools/video/shots/test.mjs。

import { mkdirSync, readFileSync, existsSync, writeFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, dirname, basename } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { launch, parseArgs, SHOT_DIR } from './lib.mjs'
import { writeWav, decodeF32 } from './audio-lib.mjs'
import { assemble, frameEncoder, probe } from './video/ffmpeg.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = parseArgs()
const listPath = args._[0]
if (!listPath) {
  console.log('用法：node tools/record.mjs <镜头单.mjs> [--out 名字] [--fps 60|30] [--fast] [--only a,b] [--reuse] [--jobs 3] [--crf 16] [--preset slow] [--loudness -18|game]')
  process.exit(2)
}
const list = (await import(pathToFileURL(resolve(listPath)).href)).default
const name = String(args.out || basename(listPath).replace(/\.m?js$/, ''))
const fps = Number(args.fps || list.fps || 60)
const [W, H] = list.size ?? [1920, 1080]
const fast = !!args.fast
const only = args.only ? String(args.only).split(',') : null
/** 同时录几段：每段一个独立的无界面 Chrome，截图编码是各自进程里的单线程活，并行几乎是线性加速 */
const JOBS = Math.max(1, Number(args.jobs || 3))
const WORK = resolve(SHOT_DIR, 'video', name)
mkdirSync(WORK, { recursive: true })
const PILOT = readFileSync(resolve(HERE, 'video/pilot.js'), 'utf8')
if (60 % fps !== 0) throw new Error('fps 必须整除 60（60、30、20…）')

/** 默认预滚：环境声的床从无到稳要三四秒（实测 −45 → −39 dB），短了每段开头的声音会“慢慢起来” */
const PREROLL = 4
const fmtS = (ms) => (ms / 1000).toFixed(1) + ' s'
const toQuery = (q) => (typeof q === 'string' ? q : Object.entries(q ?? {}).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : v}`).join('&'))

/** 录一段：画面 → 中间片；声音 → WAV；逐帧遥测 → JSON */
async function recordSegment(seg, idx) {
  const tag = `${String(idx + 1).padStart(2, '0')}-${seg.name}`
  const video = resolve(WORK, `${tag}.mp4`)
  const wav = resolve(WORK, `${tag}.wav`)
  const telem = resolve(WORK, `${tag}.json`)
  const frames = Math.round(seg.duration * fps)
  const seconds = frames / fps
  const skip = (args.reuse || (only && !only.includes(seg.name))) && existsSync(video) && existsSync(wav)
  if (skip) {
    console.log(`· ${tag}：沿用已录的`)
    return { video, wav, seconds, transition: seg.transition ?? list.transition, tag }
  }
  if (only && !only.includes(seg.name)) throw new Error(`段 ${seg.name} 没录过，不能跳过`)

  const t0 = Date.now()
  const s = await launch({ width: W, height: H })
  try {
    await s.open(toQuery(seg.query), { harness: true, ui: seg.ui ?? true })
    await s.page.addScriptTag({ content: PILOT })
    const cdp = await s.page.context().newCDPSession(s.page)
    const setup = await s.page.evaluate((spec) => window.__rec.setup(spec), {
      fps,
      preroll: seg.preroll ?? PREROLL,
      duration: seconds,
      camera: seg.camera,
      audio: seg.audio,
      timeline: seg.timeline ?? [],
    })
    await s.page.evaluate(() => window.__rec.preroll())
    const enc = frameEncoder(video, { fps, codec: fast ? 'jpeg' : 'png' })
    const tel = []
    const dupFrames = []
    let lastHash = ''
    const tCap = Date.now()
    let tShot = 0
    for (let f = 0; f < frames; f++) {
      tel.push(await s.page.evaluate(() => window.__rec.frame()))
      const a = Date.now()
      const shot = await cdp.send(
        'Page.captureScreenshot',
        fast ? { format: 'jpeg', quality: 95, optimizeForSpeed: true } : { format: 'png', optimizeForSpeed: true },
      )
      tShot += Date.now() - a
      const buf = Buffer.from(shot.data, 'base64')
      // 截图指纹：和上一帧一模一样，就是截到了旧画面（或者画面真的一动不动）
      const h = createHash('sha1').update(buf).digest('hex')
      if (h === lastHash) dupFrames.push(f)
      lastHash = h
      await enc.write(buf)
      if ((f + 1) % (fps * 5) === 0 || f === frames - 1) {
        const el = Date.now() - tCap
        console.log(`  ${tag}：${f + 1}/${frames} 帧，${((f + 1) / (el / 1000)).toFixed(1)} 帧/秒`)
      }
    }
    await enc.end()
    const capMs = Date.now() - tCap

    // 声音：整段（含预滚）离线重放，再裁掉预滚。
    // 第 j 帧画的是第 P + (j+1)·k 步之后的状态（P 预滚步数，k 每帧步数）；第 i 步里发生的事件排在 i/60 秒，
    // 所以从 (P + k − 1)/60 秒起裁，事件的声音正好落在画出它的那一帧开头。
    const ta = Date.now()
    const info = await s.page.evaluate(() => window.__rec.renderAudio({ sr: 48000 }))
    const k = setup.stepsPerFrame
    const P = Math.round((seg.preroll ?? PREROLL) * 60)
    const from = Math.round(((P + k - 1) / 60) * info.sr)
    const n = Math.round(seconds * info.sr)
    const chs = []
    const step = info.sr * 10
    for (let c = 0; c < 2; c++) {
      const out = new Float32Array(n)
      for (let o = 0; o < n; o += step) {
        const a = from + o
        const b = Math.min(from + n, a + step)
        if (a >= info.length) break
        out.set(decodeF32(await s.page.evaluate(([id, c2, x, y]) => window.__rec.chunk(id, c2, x, y), [info.id, c, a, Math.min(b, info.length)])), o)
      }
      chs.push(out)
    }
    await s.page.evaluate((id) => window.__rec.release(id), info.id)
    writeWav(wav, chs, info.sr)
    const audMs = Date.now() - ta
    const recInfo = await s.page.evaluate(() => window.__rec.info())
    writeFileSync(telem, JSON.stringify({ name: seg.name, fps, frames, preroll: seg.preroll ?? PREROLL, stepsPerFrame: k, audioTrimSamples: from, dupFrames: dupFrames.length, dupAt: dupFrames.slice(0, 50), audio: info, fired: recInfo.fired, unfired: recInfo.pending, frames_: tel }, null, 0))
    if (dupFrames.length) console.log(`  ! ${tag}：${dupFrames.length} 帧截图与上一帧完全相同（第 ${dupFrames.slice(0, 8).join('、')} 帧…）`)
    if (recInfo.pending) console.log(`  ! ${tag}：有 ${recInfo.pending} 条动作没触发（条件一直没满足）`)
    if (s.errors.length) {
      console.log(`  ! 页面报错 ${s.errors.length} 条：`)
      for (const e of s.errors.slice(0, 6)) console.log('    ' + e.split('\n')[0])
    }
    const total = Date.now() - t0
    console.log(
      `  ${tag}：${seconds.toFixed(2)} 秒视频；截帧 ${fmtS(capMs)}（其中截图 ${fmtS(tShot)}），声音 ${fmtS(audMs)}（预合成 ${fmtS(info.prewarmMs)}），共 ${fmtS(total)}` +
        `  → 每分钟视频约 ${((total / seconds) * 60 / 60000).toFixed(1)} 分钟`,
    )
    return { video, wav, seconds, transition: seg.transition ?? list.transition, tag, ms: total }
  } finally {
    await s.close()
  }
}

const tAll = Date.now()
console.log(`录 ${name}：${list.segments.length} 段，${W}×${H} @ ${fps} fps${fast ? '（JPEG 打样）' : ''}`)
const parts = new Array(list.segments.length)
{
  let next = 0
  const worker = async () => {
    while (next < list.segments.length) {
      const i = next++
      parts[i] = await recordSegment(list.segments[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(JOBS, list.segments.length) }, worker))
}

const out = resolve(SHOT_DIR, `${name}.mp4`)
const ta = Date.now()
const res = await assemble(parts, out, {
  fps,
  crf: Number(args.crf || list.crf || 16),
  preset: String(args.preset || 'slow'),
  fadeIn: list.fadeIn ?? 0.8,
  fadeOut: list.fadeOut ?? 1.2,
  loudness: args.loudness !== undefined ? (args.loudness === 'game' ? null : Number(args.loudness)) : list.loudness === undefined ? -18 : list.loudness,
})
if (res.loudness) console.log(`  声音：游戏原混音 ${res.loudness.I} LUFS、真峰值 ${res.loudness.TP} dBTP；整体加 ${res.loudness.gainDb} dB`)
const asmMs = Date.now() - ta
// 每段在成片里从第几秒开始（verify.mjs 用来把遥测里的事件对到成片的时间上）
{
  let at = 0
  const man = []
  for (let i = 0; i < parts.length; i++) {
    const tr = parts[i].transition ?? { kind: 'ink', dur: 0.8 }
    if (i > 0) at -= tr.kind === 'cut' || !(tr.dur > 0) ? 0 : Math.min(tr.dur, parts[i].seconds * 0.5, at * 0.5)
    man.push({ tag: parts[i].tag, start: +at.toFixed(4), seconds: parts[i].seconds, transition: i > 0 ? tr : null })
    at += parts[i].seconds
  }
  writeFileSync(resolve(WORK, 'manifest.json'), JSON.stringify({ name, fps, size: [W, H], out, seconds: res.seconds, fadeIn: list.fadeIn ?? 0.8, fadeOut: list.fadeOut ?? 1.2, parts: man }, null, 2))
}
const pr = probe(out)
const v = pr.streams.find((x) => x.codec_type === 'video')
const a = pr.streams.find((x) => x.codec_type === 'audio')
const size = statSync(out).size
console.log(`接片 ${fmtS(asmMs)}。成片 ${out}`)
console.log(
  `  ${v.codec_name} ${v.profile} ${v.width}×${v.height} ${v.r_frame_rate} ${v.pix_fmt}，${v.nb_frames} 帧；${a.codec_name} ${a.sample_rate} Hz ${a.channels} 声道；` +
    `${(+pr.format.duration).toFixed(2)} 秒，${(size / 1e6).toFixed(1)} MB（${((size * 8) / +pr.format.duration / 1e6).toFixed(1)} Mbit/s）`,
)
const totalMs = Date.now() - tAll
console.log(`总耗时 ${fmtS(totalMs)}，合每分钟成片 ${((totalMs / res.seconds) * 60 / 60000).toFixed(1)} 分钟`)
