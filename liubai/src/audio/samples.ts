// 录音素材库：public/audio/ 下的 .m4a（AAC-LC），由 tools/assets/audio/build.mjs 从原件加工而来，文件表见 samples.gen.ts。
//
// 与任何一个 AudioContext 都无关：解码用各自采样率的小 OfflineAudioContext 做，解出来的 AudioBuffer
// 实时的上下文和离线渲染的上下文都能用（规范允许一个缓冲被多个上下文共享）。所以
//   · 游戏一启动（还没有用户手势、还没有 AudioContext）就能把开场要用的几个文件取来解好，登记在 g.assets 里；
//   · 录视频、实验台的离线渲染在开始渲染前 loadAll()，与真游戏用的是同一份素材。
//
// 内存：压缩的字节常驻（全部约 4 MB）；解码后的 float32 才是大头（床 32 kHz 单声道每秒 128 KB，一次性的 48 kHz 每秒 192 KB），
// 所以解码按需：环境的床由 ambience.ts 按“所在之处要不要它”载入、闲置一阵后释放；一次性的精灵按用途（开场、时辰）载入。
// 超出 BUDGET 时先放掉最久没用、此刻也没人用的。

import { SAMPLE_FILES, type SampleFileId, type SampleFileInfo } from './samples.gen'

export type { SampleFileId }

/**
 * 解码后的总预算（字节）。超出时放掉最久没用、此刻也没人用的（钟铃、鹤、钟鼓这些偶尔才响的先走），要用时再解。
 * 开场约 18 MB；白天走动 30 多 MB；昼夜、雨晴快速轮换的压力测试里最高水位见 audio-check
 */
export const SAMPLE_BUDGET = 40 * 1024 * 1024
/** 硬顶：过了它，最近用过的也放（按最久没用的先走）。软预算与硬顶之间只放“好一阵没用”的，免得来回重解 */
const SAMPLE_CEILING = 46 * 1024 * 1024
/** 这么多秒之内被要过的，在软预算与硬顶之间不放 */
const RECENT = 15

/** 精灵里每个名字的峰值编码前归一到 -1 dBFS（见 build.mjs；AAC 解出来常回到 0 dBFS 左右），回放时补回这 1 dB，对齐合成音效“峰值 0 dBFS”的约定。实际响多少由 levels.ts 的 REC_SFX 按实测配平 */
export const SLICE_REF = Math.pow(10, 1 / 20)

const enum St {
  None,
  Loading,
  Ready,
  Failed,
}

interface Entry {
  readonly id: SampleFileId
  readonly info: SampleFileInfo
  raw: Promise<ArrayBuffer> | null
  buffer: AudioBuffer | null
  /** 这份缓冲解码时用的采样率 */
  rate: number
  state: St
  bytes: number
  /** 最近一次被要（秒，performance.now） */
  lastUse: number
  /** 正在用（床正在循环）：不许被预算挤掉 */
  pinned: boolean
  pending: Promise<AudioBuffer | null> | null
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() / 1000 : 0)

function baseUrl(): string {
  const b = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
  return b.endsWith('/') ? b : b + '/'
}

export class SampleStore {
  private entries = new Map<SampleFileId, Entry>()
  private decoders = new Map<number, BaseAudioContext>()
  /** 一次性声音的解码采样率：解锁后改成实时上下文的采样率 */
  private oneShotRate = 48000
  /** 不可用（没有 fetch / OfflineAudioContext）：一切 get 都返回 null，调用方退回合成的声音 */
  private dead = typeof fetch === 'undefined' || typeof OfflineAudioContext === 'undefined'
  loads = 0
  failures = 0
  releases = 0
  /** 解码后常驻量的最高水位（字节） */
  peakBytes = 0
  /** loadAll() 过（离线渲染）：全部留着，不按预算挤 */
  private holdAll = false
  /** 关掉录音（实验台做“录音 / 合成”的对比用）：关着时一切都当作载入失败，各处退回合成的 */
  enabled = true

  constructor() {
    for (const id of Object.keys(SAMPLE_FILES) as SampleFileId[]) {
      const info = SAMPLE_FILES[id] as SampleFileInfo
      this.entries.set(id, { id, info, raw: null, buffer: null, rate: 0, state: St.None, bytes: 0, lastUse: 0, pinned: false, pending: null })
    }
  }

  has(id: string): id is SampleFileId {
    return this.entries.has(id as SampleFileId)
  }

  info(id: SampleFileId): SampleFileInfo {
    return this.entries.get(id)!.info
  }

  /** 精灵里一个名字的各个变体：[起点秒, 长度秒] */
  slices(id: SampleFileId, name: string): readonly (readonly [number, number])[] {
    return this.entries.get(id)!.info.slices?.[name] ?? []
  }

  /** 这个文件该用什么采样率解码：床按文件本身（32 kHz），一次性的按实时上下文 */
  private rateOf(e: Entry): number {
    return e.info.loop ? e.info.rate : this.oneShotRate
  }

  private decoder(rate: number): BaseAudioContext {
    let d = this.decoders.get(rate)
    if (!d) {
      d = new OfflineAudioContext(1, 1, rate)
      this.decoders.set(rate, d)
    }
    return d
  }

  private fetchRaw(e: Entry): Promise<ArrayBuffer> {
    if (!e.raw) {
      e.raw = fetch(baseUrl() + e.info.url).then((r) => {
        if (!r.ok) throw new Error(`${e.info.url}: HTTP ${r.status}`)
        return r.arrayBuffer()
      })
      // 失败了下次再取（比如网络一时不通）
      e.raw.catch(() => (e.raw = null))
    }
    return e.raw
  }

  /** 取来并解码；已经好了就直接给。失败时得到 null（调用方退回合成的声音） */
  load(id: SampleFileId): Promise<AudioBuffer | null> {
    const e = this.entries.get(id)
    if (!e || this.dead || !this.enabled) return Promise.resolve(null)
    e.lastUse = now()
    if (e.state === St.Ready) return Promise.resolve(e.buffer)
    if (e.pending) {
      // 载入途中被放掉、又被要了：让还在路上的那一次照常落定
      e.state = St.Loading
      return e.pending
    }
    e.state = St.Loading
    const rate = this.rateOf(e)
    e.pending = this.fetchRaw(e)
      // decodeAudioData 会把传进去的 ArrayBuffer 拿走（detach）：给它一份拷贝，压缩的字节留着以后重解
      .then((raw) => this.decoder(rate).decodeAudioData(raw.slice(0)))
      .then((buf) => {
        e.pending = null
        // 等待期间被要求放掉了：不留
        if (e.state !== St.Loading) return null
        e.buffer = buf
        e.rate = rate
        e.state = St.Ready
        e.bytes = buf.length * buf.numberOfChannels * 4
        this.loads++
        this.trim(e)
        this.peakBytes = Math.max(this.peakBytes, this.decodedBytes)
        return buf
      })
      .catch((err) => {
        e.pending = null
        e.state = St.Failed
        this.failures++
        console.warn(`[audio] 录音 ${e.info.url} 载入失败，用合成的声音代替`, err)
        return null
      })
    return e.pending
  }

  /** 同步取：好了就给，没好就开始载入并返回 null */
  get(id: SampleFileId): AudioBuffer | null {
    const e = this.entries.get(id)
    if (!e || this.dead || !this.enabled) return null
    e.lastUse = now()
    if (e.state === St.Ready) return e.buffer
    if (e.state === St.None) void this.load(id)
    return null
  }

  ready(id: SampleFileId): boolean {
    return this.enabled && this.entries.get(id)?.state === St.Ready
  }

  /** 载入失败（或者这个环境根本不能用录音）：调用方该改用合成的 */
  failed(id: SampleFileId): boolean {
    return this.dead || !this.enabled || this.entries.get(id)?.state === St.Failed
  }

  /** 这个缓冲是哪个录音文件的（调试用） */
  idOf(buf: AudioBuffer): SampleFileId | null {
    for (const e of this.entries.values()) if (e.buffer === buf) return e.id
    return null
  }

  /** 正在循环的床：钉住，预算不够时也不许挤掉它 */
  pin(id: SampleFileId, on: boolean): void {
    const e = this.entries.get(id)
    if (e) {
      e.pinned = on
      e.lastUse = now()
    }
  }

  /** 放掉解码后的采样（压缩的字节留着） */
  release(id: SampleFileId): void {
    const e = this.entries.get(id)
    if (!e || e.pinned || this.holdAll) return
    if (e.state === St.Ready) this.releases++
    if (e.state === St.Ready || e.state === St.Loading) {
      e.buffer = null
      e.bytes = 0
      e.state = St.None
    }
  }

  /** 解码后常驻的字节数 */
  get decodedBytes(): number {
    let n = 0
    for (const e of this.entries.values()) n += e.bytes
    return n
  }

  /**
   * 超出预算：放掉最久没用、没被钉住的（刚载入的那个除外）。在软预算之上、硬顶之下，最近 RECENT 秒里还被要过的不放——
   * 放了马上又要，就成了“放掉、重解、再放掉”的来回（时间快进的压力测试里见过一秒几次）；过了硬顶就顾不上了
   */
  private trim(keep: Entry): void {
    const t = now()
    while (!this.holdAll && this.decodedBytes > SAMPLE_BUDGET) {
      const hard = this.decodedBytes > SAMPLE_CEILING
      let oldest: Entry | null = null
      for (const e of this.entries.values()) {
        if (e === keep || e.pinned || e.state !== St.Ready || (!hard && t - e.lastUse < RECENT)) continue
        if (!oldest || e.lastUse < oldest.lastUse) oldest = e
      }
      if (!oldest) break
      this.release(oldest.id)
    }
  }

  /**
   * 全部载入并一直留着（离线渲染用：渲染开始之后不能再等网络）。这时的常驻量（约 90 MB）不是游戏里的数：
   * 游戏里按所在之处载入、放掉，见 stats().peakBytes
   */
  async loadAll(): Promise<void> {
    this.holdAll = true
    await Promise.all([...this.entries.keys()].map((id) => this.load(id)))
  }

  /** 这几个（开场要用的）：返回全部落定时 resolve 的 promise，失败的不算错 */
  preload(ids: readonly SampleFileId[]): Promise<void> {
    return Promise.all(ids.map((id) => this.load(id))).then(() => {})
  }

  /** 开场就要用的那些（文件表里标了 early 的） */
  earlyIds(): SampleFileId[] {
    return [...this.entries.values()].filter((e) => e.info.early).map((e) => e.id)
  }

  /**
   * 实时上下文建好之后告诉库它的采样率：一次性的声音以后按它解码；已经按别的采样率解好的，
   * 后台重解一遍再换上（换之前旧的照常能用，只是回放时由浏览器重采样）。
   */
  setOneShotRate(rate: number): void {
    if (!Number.isFinite(rate) || rate < 8000 || rate === this.oneShotRate) return
    this.oneShotRate = rate
    for (const e of this.entries.values()) {
      if (e.info.loop || e.state !== St.Ready || e.rate === rate) continue
      void this.fetchRaw(e)
        .then((raw) => this.decoder(rate).decodeAudioData(raw.slice(0)))
        .then((buf) => {
          if (e.state !== St.Ready) return
          e.buffer = buf
          e.rate = rate
          e.bytes = buf.length * buf.numberOfChannels * 4
        })
        .catch(() => {})
    }
  }

  stats(): { decodedBytes: number; peakBytes: number; budget: number; ready: string[]; loading: string[]; failed: string[]; loads: number; releases: number } {
    const ready: string[] = []
    const loading: string[] = []
    const failed: string[] = []
    for (const e of this.entries.values()) {
      if (e.state === St.Ready) ready.push(e.id)
      else if (e.state === St.Loading) loading.push(e.id)
      else if (e.state === St.Failed) failed.push(e.id)
    }
    return { decodedBytes: this.decodedBytes, peakBytes: this.peakBytes, budget: SAMPLE_BUDGET, ready, loading, failed, loads: this.loads, releases: this.releases }
  }
}

/** 全局只有一个：页面里所有的引擎（实时的、离线的）共用同一份素材 */
export const samples = new SampleStore()
