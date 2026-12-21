// 声音实验台（只给 tools/ 下的脚本和 tools/audio-lab.html 用，游戏本身不引用它）。
// 在页面里把乐器、音效、整段场景渲染成采样，交给 Node 端去量、去写 WAV；
// 也可以直接在浏览器里打开 tools/audio-lab.html 逐个试听。

import type { Bank } from './bank'
import { Engine, PLAY_NAMES } from './engine'
import { SCENES } from './lab-scenes'
import type { BusName, Mixer } from './mixer'
import { samples } from './samples'
import { SAMPLE_FILES, type SampleFileInfo } from './samples.gen'
import { createScene } from './scene'
import { Sfx } from './sfx'
import { renderSpec, specRate, type Spec } from './synth/render'

export interface Rendered {
  sr: number
  length: number
  /** 各声道的 Float32 小端字节，base64 */
  channels: string[]
  /** 渲染耗时（毫秒） */
  ms: number
}

function encode(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  let s = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step) as unknown as number[])
  return btoa(s)
}

export function pack(channels: Float32Array[], sr: number, ms = 0): Rendered {
  return { sr, length: channels[0].length, channels: channels.map(encode), ms }
}

/** 只跑合成（不经过混音台）：量乐器、音效本身 */
export function raw(spec: Spec, sr = 48000): Rendered {
  const rate = specRate(spec, sr)
  const t0 = performance.now()
  const chs = renderSpec(spec, rate)
  return pack(chs, rate, performance.now() - t0)
}

export const sceneNames = (): string[] => Object.keys(SCENES)

/** 全部音效：名字 → 各变体的规格；以及 play() 对外认的名字 */
export function catalog(): { sfx: Record<string, Spec[]>; names: readonly string[] } {
  const fake = { handle: (spec: Spec) => ({ spec }) } as unknown as Bank
  return { sfx: new Sfx(null as unknown as Mixer, fake, Math.random).catalog(), names: PLAY_NAMES }
}

// ───────────────────────────── 整段场景的离线混音 ─────────────────────────────

export interface MixInfo {
  id: number
  sr: number
  length: number
  ms: number
  /** 过程中同时发声数的最大值、限幅器压得最深的一刻（dB） */
  maxVoices: number
  maxReduction: number
  /** 结束时的统计 */
  created: number
  stolen: number
  dropped: number
  staticNodes: number
  bank: { buffers: number; failed: number; lruBytes: number; totalBytes: number }
  /** 录音：是否用了、解码后常驻多少、哪些载入失败；结束时还在循环的录音床 */
  samples: { enabled: boolean; decodedBytes: number; ready: number; failed: string[]; beds: string[] }
  /** 音乐起奏的记录 */
  cues: { t: number; kind: string; mode: number; notes: number; qin: number; xiao: number; harm: number }[]
  /** opts.log 时：每一次发声（起奏时刻、母线、缓冲的规格键、增益） */
  plays?: { t: number; bus: string; key: string; gain: number; dur: number }[]
}

const results = new Map<number, Float32Array[]>()
let nextId = 1

/**
 * 把一段写好的场景（lab-scenes.ts）整段渲染出来。引擎与真游戏里是同一个，
 * 只是时钟换成离线的：每 1/60 秒把渲染停一下，喂一帧场景，再继续。
 * 采样留在页面里，用 chunk() 分块取回（一段九十秒的立体声有几十兆）。
 */
export async function mix(
  name: string,
  opts: { sr?: number; solo?: BusName | null; seconds?: number; log?: boolean; synth?: boolean } = {},
): Promise<MixInfo> {
  const make = SCENES[name]
  if (!make) throw new Error(`没有这个场景：${name}`)
  const script = make()
  const sr = opts.sr ?? 48000
  const dur = Math.min(opts.seconds ?? script.dur, script.dur)
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr)
  // synth：不用录音，全用合成的（与换上录音之前的声音对比）
  samples.enabled = !opts.synth
  const engine = new Engine(ctx, { mode: 'sync', seed: script.seed ?? 1 })
  await engine.mx.calibrated
  const solo = opts.solo ?? script.solo ?? null
  if (solo) engine.mx.solo(solo)
  const scene = createScene()
  script.init(scene, engine)

  const info: MixInfo = {
    id: nextId++,
    sr,
    length: 0,
    ms: 0,
    maxVoices: 0,
    maxReduction: 0,
    created: 0,
    stolen: 0,
    dropped: 0,
    staticNodes: 0,
    bank: { buffers: 0, failed: 0, lruBytes: 0, totalBytes: 0 },
    samples: { enabled: samples.enabled, decodedBytes: 0, ready: 0, failed: [], beds: [] },
    cues: [],
  }
  if (opts.log) {
    // 调试：记下每一次发声，便于从“第几秒有爆音”反查是哪个声音
    const plays: NonNullable<MixInfo['plays']> = (info.plays = [])
    const map = (engine.bank as unknown as { map: Map<string, { buffer: AudioBuffer | null }> }).map
    const play = engine.mx.play.bind(engine.mx)
    engine.mx.play = (bus, buffer, o) => {
      let key = '?'
      for (const [k, h] of map) if (h.buffer === buffer) key = k
      if (key === '?') key = `rec:${samples.idOf(buffer) ?? '?'}${o.offset !== undefined ? '@' + o.offset.toFixed(2) : ''}`
      plays.push({ t: +(o.when ?? ctx.currentTime).toFixed(3), bus, key, gain: +o.gain.toFixed(4), dur: +buffer.duration.toFixed(2) })
      return play(bus, buffer, o)
    }
  }
  const dt = 1 / 60
  const frames = Math.floor(dur / dt)
  let frame = 0
  let cues = 0
  const t0 = performance.now()
  const tick = () => {
    const t = frame * dt
    script.frame(t, dt, scene, engine)
    engine.update(dt, scene)
    const v = engine.mx.voices()
    if (v > info.maxVoices) info.maxVoices = v
    // 压缩器的读数在开头几秒有一段假的“回落”（它的电平表从低处起步），跳过
    const red = t > 4 ? engine.mx.reduction : 0
    if (red < info.maxReduction) info.maxReduction = red
    if (engine.music.cues !== cues && engine.music.lastCue) {
      cues = engine.music.cues
      info.cues.push({ t: +t.toFixed(2), ...engine.music.lastCue })
    }
    frame++
    if (frame < frames) {
      void ctx.suspend(frame * dt).then(() => {
        tick()
        void ctx.resume()
      })
    }
  }
  tick()
  const buf = await ctx.startRendering()
  const st = engine.stats()
  info.length = buf.length
  info.ms = performance.now() - t0
  info.created = st.created
  info.stolen = st.stolen
  info.dropped = st.dropped
  info.staticNodes = st.staticNodes
  info.bank = { buffers: st.bank.buffers, failed: st.bank.failed, lruBytes: st.bank.lruBytes, totalBytes: st.bank.totalBytes }
  info.samples = { enabled: samples.enabled, decodedBytes: st.samples.decodedBytes, ready: st.samples.ready.length, failed: st.samples.failed, beds: st.recordedBeds }
  samples.enabled = true
  results.set(info.id, [buf.getChannelData(0), buf.getChannelData(1)])
  engine.dispose()
  return info
}

// ───────────────────────────── 录音素材 ─────────────────────────────

export const sampleIds = (): string[] => Object.keys(SAMPLE_FILES)

/**
 * 解码一个录音文件（与游戏里同一条路：fetch → OfflineAudioContext.decodeAudioData），把采样放进结果表，
 * 用 chunk(id, 0, …) 取回。rate：一次性的精灵按多少采样率解（默认 48000；床总是按文件本身的 32 kHz）
 */
export async function sample(file: string, rate = 48000): Promise<{ id: number; sr: number; length: number; info: SampleFileInfo; ms: number; stats: ReturnType<typeof samples.stats> } | null> {
  if (!samples.has(file)) throw new Error(`没有这个录音：${file}`)
  samples.setOneShotRate(rate)
  const t0 = performance.now()
  const buf = await samples.load(file)
  if (!buf) return null
  const id = nextId++
  results.set(id, [buf.getChannelData(0)])
  return { id, sr: buf.sampleRate, length: buf.length, info: samples.info(file), ms: performance.now() - t0, stats: samples.stats() }
}

/** 取回一段采样（base64 的 Float32） */
export function chunk(id: number, channel: number, from: number, to: number): string {
  const r = results.get(id)
  if (!r) throw new Error('结果已经释放')
  return encode(r[channel].subarray(from, Math.min(to, r[channel].length)))
}

export function release(id: number): void {
  results.delete(id)
}
