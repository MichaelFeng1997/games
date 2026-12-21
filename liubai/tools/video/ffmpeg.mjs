// 录像用到的 ffmpeg：逐帧编码一段、把几段接成成片（墨晕转场 + 声音交叉淡化）、读流信息。

import { spawn, spawnSync } from 'node:child_process'

export const FFMPEG = process.env.FFMPEG || 'ffmpeg'
export const FFPROBE = process.env.FFPROBE || 'ffprobe'

/** 绢色：成片开头、结尾、“过绢”转场淡到的颜色（取自画面里天空的绢，和界面的 --silk 一致） */
export const SILK = [216, 200, 162]

/** 颜色标记：BT.709 原色与矩阵、sRGB 传递函数——画面本来就是 sRGB 的，QuickTime、浏览器都照原样显示 */
export const COLOR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709', '-color_range', 'tv']
const TO_YUV = 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp'
/** 帧上的色彩属性：不写的话 x264 只拿到矩阵，原色和传递函数是“未定义” */
const TAG_FRAMES = 'setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv'
const TO_RGB = 'scale=in_color_matrix=bt709:in_range=tv:out_range=full:flags=accurate_rnd+full_chroma_int+full_chroma_inp'

/** 有 AudioToolbox 的 AAC 就用它（比内置的好），否则内置 aac */
export function aacEncoder() {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' })
  return /\baac_at\b/.test(r.stdout || '') ? 'aac_at' : 'aac'
}

/**
 * 开一个 ffmpeg，从 stdin 收一帧帧的图（png 或 jpeg），编成一段高质量的中间片（4:4:4，近乎无损）。
 * 返回 { write(buf), end() }，end() 等编码结束。
 */
export function frameEncoder(out, { fps, codec = 'png' }) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'image2pipe',
    '-framerate',
    String(fps),
    '-c:v',
    codec === 'jpeg' ? 'mjpeg' : 'png',
    '-i',
    '-',
    '-vf',
    `${TO_YUV},format=yuv444p,${TAG_FRAMES}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '8',
    '-g',
    String(fps),
    ...COLOR_TAGS,
    '-r',
    String(fps),
    out,
  ]
  const p = spawn(FFMPEG, args, { stdio: ['pipe', 'inherit', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => (err += d))
  const done = new Promise((res, rej) => p.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg 退出码 ${code}\n${err}`)))))
  return {
    async write(buf) {
      if (!p.stdin.write(buf)) await new Promise((r) => p.stdin.once('drain', r))
    },
    async end() {
      p.stdin.end()
      await done
    },
  }
}

export function run(args, { quiet = true } = {}) {
  return new Promise((res, rej) => {
    const p = spawn(FFMPEG, quiet ? ['-hide_banner', '-loglevel', 'error', ...args] : args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('close', (code) => (code === 0 ? res({ out, err }) : rej(new Error(`ffmpeg 退出码 ${code}\n${err.slice(-3000)}`))))
  })
}

export function probe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}

// ───────────────────────────── 转场 ─────────────────────────────

/**
 * 墨晕：下一段画面像湿的颜料在绢上洇开——从画面中下部（旅人站的地方）向外，边缘是不规则的、
 * 有一圈略深的“水线”。xfade 的自定义表达式；P 从 1 走到 0。
 * 不用 st()/ld()：xfade 分片多线程，寄存器是共用的，会串成雪花。
 */
function inkExpr() {
  const u = '(X/W)'
  const v = '(Y/H)'
  // 几层不同方向、不同尺度的正弦叠出来的“纸纹”，0..1
  const n =
    `(0.5+0.17*sin(${u}*5.1+${v}*2.3+1.7)+0.14*sin(${u}*3.7-${v}*7.9+0.3)` +
    `+0.1*sin(${u}*13.3+${v}*9.1+4.1)+0.08*sin(-${u}*11.9+${v}*15.7+2.2)+0.05*sin(${u}*37+${v}*29)+0.04*sin(${u}*31-${v}*41+1))`
  const d = `(hypot((${u}-0.5)*1.78,${v}-0.6)/1.05)`
  const f = `(0.6*${d}+0.4*${n})`
  const e = `((1-P)*1.34-0.17)`
  const th = `clip((${e}-${f})*13,-1.5708,1.5708)`
  return `(A+(B-A)*(0.5+0.5*sin(${th})))*(1-0.22*pow(cos(${th}),2))`
}

/** 过绢：先淡成一张空绢，再从绢里浮出下一段 */
function silkExpr() {
  const [r, g, b] = SILK
  const S = `if(eq(PLANE,0),${g},if(eq(PLANE,1),${b},${r}))` // gbrp：G、B、R
  const q = '(1-P)'
  const k1 = `(0.5-0.5*cos(PI*clip(2*${q},0,1)))`
  const k2 = `(0.5-0.5*cos(PI*clip(2*${q}-1,0,1)))`
  return `if(lt(${q},0.5),A+(${S}-A)*${k1},${S}+(B-${S})*${k2})`
}

function xfadeFor(kind, dur, offset) {
  const base = `duration=${dur.toFixed(4)}:offset=${offset.toFixed(4)}`
  if (kind === 'dissolve') return `xfade=transition=fade:${base}`
  if (kind === 'silk') return `xfade=transition=custom:${base}:expr='${silkExpr()}'`
  return `xfade=transition=custom:${base}:expr='${inkExpr()}'`
}

/**
 * 把几段（各自一个视频文件 + 一个 WAV，长度相同）接成成片。
 * parts: [{ video, wav, seconds, transition: { kind: 'ink'|'silk'|'dissolve'|'cut', dur } }]（第一段的 transition 不用）
 */
export async function assemble(parts, out, opts) {
  const { fps, crf = 16, fadeIn = 0.8, fadeOut = 1.2, preset = 'slow', loudness = -18 } = opts
  // 响度：游戏里的混音按“戴耳机玩”配平（整体约 −26 LUFS），直接放成视频会显得太轻。
  // 量一遍整段的积分响度和真峰值，加一个固定的增益到目标（不压缩、不限幅——动态原样保留），
  // 但真峰值不超过 −1 dBTP
  let gainDb = 0
  let measured = null
  if (loudness !== null && loudness !== undefined) {
    const la = []
    for (const p of parts) la.push('-i', p.wav)
    const { err } = await run(
      [...la, '-filter_complex', `${parts.map((_, i) => `[${i}:a]`).join('')}concat=n=${parts.length}:v=0:a=1,ebur128=peak=true`, '-f', 'null', '-'],
      { quiet: false },
    )
    const I = +(err.match(/I:\s+(-?[\d.]+) LUFS/g)?.pop()?.match(/-?[\d.]+/)?.[0] ?? NaN)
    const tp = err.match(/Peak:\s+(-?[\d.]+) dBFS/g)
    const TP = tp ? +tp.pop().match(/-?[\d.]+/)[0] : NaN
    if (Number.isFinite(I) && Number.isFinite(TP)) {
      gainDb = Math.min(loudness - I, -1 - TP)
      measured = { I, TP, gainDb: +gainDb.toFixed(2) }
    }
  }
  const args = ['-y']
  for (const p of parts) args.push('-i', p.video)
  for (const p of parts) args.push('-i', p.wav)
  const N = parts.length
  const g = []
  const silkHex = '0x' + SILK.map((c) => c.toString(16).padStart(2, '0')).join('')
  for (let i = 0; i < N; i++) {
    g.push(`[${i}:v]${TO_RGB},format=gbrp,setpts=PTS-STARTPTS[v${i}]`)
    const s = parts[i].seconds
    g.push(`[${N + i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,afade=t=in:d=0.008,afade=t=out:st=${(s - 0.008).toFixed(4)}:d=0.008[a${i}]`)
  }
  let vl = 'v0'
  let al = 'a0'
  let len = parts[0].seconds
  for (let i = 1; i < N; i++) {
    const tr = parts[i].transition ?? { kind: 'ink', dur: 0.8 }
    const kind = tr.kind ?? 'ink'
    if (kind === 'cut' || !(tr.dur > 0)) {
      g.push(`[${vl}][v${i}]concat=n=2:v=1:a=0[vx${i}]`)
      g.push(`[${al}][a${i}]concat=n=2:v=0:a=1[ax${i}]`)
      len += parts[i].seconds
    } else {
      const d = Math.min(tr.dur, parts[i].seconds * 0.5, len * 0.5)
      g.push(`[${vl}][v${i}]${xfadeFor(kind, d, len - d)}[vx${i}]`)
      g.push(`[${al}][a${i}]acrossfade=d=${d.toFixed(4)}:c1=qsin:c2=qsin[ax${i}]`)
      len += parts[i].seconds - d
    }
    vl = `vx${i}`
    al = `ax${i}`
  }
  const vf = []
  if (fadeIn > 0) vf.push(`fade=t=in:st=0:d=${fadeIn}:color=${silkHex}`)
  if (fadeOut > 0) vf.push(`fade=t=out:st=${(len - fadeOut).toFixed(4)}:d=${fadeOut}:color=${silkHex}`)
  g.push(`[${vl}]${vf.length ? vf.join(',') + ',' : ''}${TO_YUV},format=yuv420p,${TAG_FRAMES}[vout]`)
  const af = []
  if (fadeIn > 0) af.push(`afade=t=in:st=0:d=${Math.min(fadeIn, 0.6)}:curve=qsin`)
  if (fadeOut > 0) af.push(`afade=t=out:st=${(len - fadeOut).toFixed(4)}:d=${fadeOut}:curve=qsin`)
  if (Math.abs(gainDb) > 0.05) af.push(`volume=${gainDb.toFixed(2)}dB`)
  g.push(`[${al}]${af.length ? af.join(',') : 'anull'}[aout]`)
  args.push(
    '-filter_complex',
    g.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-profile:v',
    'high',
    '-level:v',
    '4.2',
    '-pix_fmt',
    'yuv420p',
    '-g',
    String(fps * 2),
    ...COLOR_TAGS,
    '-tag:v',
    'avc1',
    '-r',
    String(fps),
    '-c:a',
    aacEncoder(),
    '-b:a',
    '256k',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    out,
  )
  await run(args)
  return { seconds: len, loudness: measured }
}
