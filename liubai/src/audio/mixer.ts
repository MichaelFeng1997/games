// 调音台：一个 AudioContext 上的全部固定节点。
//
//   各声部的发声单元 ─→ 四条“世界”母线（amb 环境 / sfx 音效 / mus 音乐 / wash 晕色）
//                    └→ 混响发送（room 空屋 / valley 山谷）
//   世界母线 + 混响返回 → 边缘低通（世界尽头的“淡出”）→ 暂停淡出 ─┐
//   界面母线 ui（play() 的名字：纸、印、竹简……）───────────────────┴→ 总音量
//                  → 限幅（压缩器，补偿掉它自带的增益）→ 软削波（最后的保险）→ 输出
// 界面母线不经过边缘低通和暂停淡出：暂停菜单里翻纸、盖印，照样听得见。
//
// 设计电平：单个声音的峰值在 -30 … -12 dBFS，叠起来的常态峰值约 -6 dBFS；
// 压缩器只在叠得太多时才动，软削波只碰压缩器来不及压的瞬间。
//
// 发声单元是预先建好的固定链路（增益 → 声像 → 母线 / 发送），按母线分池；
// 每次发声只新建一个 AudioBufferSourceNode（规范规定它是一次性的），池满了按优先级顶替。
// 这就是“声部上限”：无论事件来得多密，同时发声数不会超过各池之和。

import { BUS, dB } from './levels'
import type { Scene } from './scene'

export type BusName = 'amb' | 'sfx' | 'mus' | 'wash' | 'ui'

export interface PlayOpts {
  /** 线性增益 */
  gain: number
  /** -1..1 */
  pan?: number
  /** 回放速率（1 = 原速） */
  rate?: number
  /** 混响发送量（线性） */
  send?: number
  /** 优先级：池满时高的顶替低的 */
  prio?: number
  /** 起始时刻（音频时钟）；缺省 = 现在 */
  when?: number
  /** 只放缓冲里的一段（录音精灵的一个切片）：起点与长度（秒，按缓冲自己的时间） */
  offset?: number
  dur?: number
}

interface Chain {
  gain: GainNode
  pan: StereoPannerNode
  send: GainNode
  src: AudioBufferSourceNode | null
  start: number
  end: number
  prio: number
}

const fin = (v: number, d: number): number => (Number.isFinite(v) ? v : d)

/** 各池的大小：合计就是同时发声数的上限 */
// （sfx 14 → 32——十只疵一起打的时候，命中、挡、出招、脚步不能互相顶掉）
export const POOL_SIZE: Record<BusName, number> = { amb: 10, sfx: 32, mus: 14, wash: 24, ui: 6 }
export const VOICE_CAP = POOL_SIZE.amb + POOL_SIZE.sfx + POOL_SIZE.mus + POOL_SIZE.wash + POOL_SIZE.ui
const BUS_NAMES = Object.keys(POOL_SIZE) as BusName[]

class VoicePool {
  private chains: Chain[] = []
  private ctx: BaseAudioContext
  created = 0
  stolen = 0
  dropped = 0
  /** 测试用：这个池整个不出声（单独听某条母线时，别的池连混响发送也要关掉） */
  mute = false

  constructor(ctx: BaseAudioContext, size: number, out: AudioNode, reverb: AudioNode) {
    this.ctx = ctx
    for (let i = 0; i < size; i++) {
      const gain = ctx.createGain()
      const pan = ctx.createStereoPanner()
      const send = ctx.createGain()
      gain.gain.value = 0
      send.gain.value = 0
      gain.connect(pan)
      pan.connect(out)
      pan.connect(send)
      send.connect(reverb)
      this.chains.push({ gain, pan, send, src: null, start: 0, end: 0, prio: 0 })
    }
  }

  get nodeCount(): number {
    return this.chains.length * 3
  }

  /**
   * 正在响的、已经排好还没响的，全部收掉（连混响的发送一起）。tau：渐弱的时间常数（秒）。
   * 打斗的音乐赢了那一刻一刀切断、离开时慢慢淡掉（audio/combat-music.ts）。
   */
  stopAll(tau: number): void {
    const now = this.ctx.currentTime
    const end = now + Math.max(0.002, tau) * 7
    for (const c of this.chains) {
      if (c.end <= now) continue
      c.gain.gain.cancelScheduledValues(now)
      c.gain.gain.setTargetAtTime(0, now, tau)
      c.send.gain.cancelScheduledValues(now)
      c.send.gain.setTargetAtTime(0, now, tau)
      try {
        // 还没开始的：停的时刻早于开始的时刻，就根本不会响
        c.src?.stop(c.start > now ? c.start : end)
      } catch {
        /* 已经停了 */
      }
      if (c.start > now) c.end = now
      else c.end = Math.min(c.end, end)
    }
  }

  active(now: number): number {
    let n = 0
    for (const c of this.chains) if (c.end > now) n++
    return n
  }

  play(buffer: AudioBuffer, o: PlayOpts): boolean {
    if (this.mute) return false
    // 别的模块传来的数可能是 NaN / Infinity：AudioParam 收到会抛异常，这里统统兜住
    const gainV = fin(o.gain, 0)
    if (gainV <= 0) return false
    const now = this.ctx.currentTime
    let when = Math.max(fin(o.when ?? now, now), now)
    const prio = o.prio ?? 1
    let chain: Chain | null = null
    let victim: Chain | null = null
    for (const c of this.chains) {
      if (c.end <= now) {
        chain = c
        break
      }
      if (!victim || c.prio < victim.prio || (c.prio === victim.prio && c.end < victim.end)) victim = c
    }
    if (!chain) {
      // 池满：只顶替优先级不高于自己、而且已经开始响的
      if (!victim || victim.prio > prio || victim.start > now) {
        this.dropped++
        return false
      }
      chain = victim
      chain.gain.gain.cancelScheduledValues(now)
      chain.gain.gain.setTargetAtTime(0, now, 0.004)
      chain.send.gain.cancelScheduledValues(now)
      try {
        chain.src?.stop(now + 0.03)
      } catch {
        /* 已经停了 */
      }
      when = Math.max(when, now + 0.03)
      this.stolen++
    }
    const rate = Math.max(0.05, fin(o.rate ?? 1, 1))
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    if (rate !== 1) src.playbackRate.value = rate
    src.connect(chain.gain)
    chain.gain.gain.setValueAtTime(gainV, when)
    chain.pan.pan.setValueAtTime(Math.max(-1, Math.min(1, fin(o.pan ?? 0, 0))), when)
    chain.send.gain.setValueAtTime(Math.max(0, fin(o.send ?? 0, 0)), when)
    let dur = buffer.duration
    if (o.offset !== undefined || o.dur !== undefined) {
      const off = Math.max(0, Math.min(buffer.duration, fin(o.offset ?? 0, 0)))
      dur = Math.max(0.001, Math.min(buffer.duration - off, fin(o.dur ?? buffer.duration, buffer.duration)))
      src.start(when, off, dur)
    } else src.start(when)
    chain.src = src
    chain.start = when
    chain.end = when + dur / rate + 0.01
    chain.prio = prio
    this.created++
    return true
  }
}

/** 真正的保险：设计的峰值都在 -6 dBFS 以下，只有很多声音偶然叠在一起时它才动 */
const LIMITER = { threshold: -6, knee: 4, ratio: 12, attack: 0.002, release: 0.2 }

/**
 * 压缩器节点会按自己的参数加一份“补偿增益”，各浏览器的实现不完全一致。
 * 这里用一个极小的离线渲染实测：远低于阈值的正弦进去，出来放大了多少倍。
 */
async function measureMakeup(sampleRate: number): Promise<number> {
  const Offline: typeof OfflineAudioContext | undefined =
    (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext
  if (!Offline) return 1
  const ctx = new Offline(1, Math.floor(sampleRate * 0.5), sampleRate)
  const osc = ctx.createOscillator()
  osc.frequency.value = 220
  const g = ctx.createGain()
  g.gain.value = 0.01
  const comp = ctx.createDynamicsCompressor()
  applyLimiter(comp)
  osc.connect(g).connect(comp).connect(ctx.destination)
  osc.start()
  const buf = await ctx.startRendering()
  const d = buf.getChannelData(0)
  let e = 0
  const a = Math.floor(d.length * 0.6)
  for (let i = a; i < d.length; i++) e += d[i] * d[i]
  const rms = Math.sqrt(e / (d.length - a))
  const gain = rms / (0.01 * Math.SQRT1_2)
  return gain > 0.2 && gain < 8 ? gain : 1
}

function applyLimiter(c: DynamicsCompressorNode): void {
  c.threshold.value = LIMITER.threshold
  c.knee.value = LIMITER.knee
  c.ratio.value = LIMITER.ratio
  c.attack.value = LIMITER.attack
  c.release.value = LIMITER.release
}

/** 软削波曲线：|x| ≤ 0.7（-3.1 dBFS）完全线性，之上平滑收向 0.95（约 -0.4 dBFS） */
function clipCurve(): Float32Array<ArrayBuffer> {
  const n = 4097
  const curve = new Float32Array(n)
  const T = 0.7
  const C = 0.95
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    const a = Math.abs(x)
    const y = a <= T ? a : T + (C - T) * Math.tanh((a - T) / (C - T))
    curve[i] = x < 0 ? -y : y
  }
  return curve
}

export class Mixer {
  readonly ctx: BaseAudioContext
  readonly bus: Record<BusName, GainNode>
  readonly pools: Record<BusName, VoicePool>
  /** 音乐在晕色时让路 */
  readonly musDuck: GainNode
  /** 环境在音乐、晕色时让路 */
  readonly ambDuck: GainNode
  readonly roomIn: GainNode
  readonly valleyIn: GainNode
  readonly analyser: AnalyserNode
  /**
   * 可以开始渲染了：压缩器的补偿增益量好了，登记过的素材（hold()）也都到了。离线渲染前要等它
   * （src/audio/lab.ts 与 tools/video/pilot.js 都是 new Engine 之后先 await 它）。
   */
  get calibrated(): Promise<void> {
    return Promise.all(this.holds).then(() => {})
  }
  private holds: Promise<unknown>[] = []

  private room: ConvolverNode
  private valley: ConvolverNode
  private edgeLp: BiquadFilterNode
  private edgeGain: GainNode
  private fade: GainNode
  private master: GainNode
  private limiter: DynamicsCompressorNode
  private comp: GainNode
  private scope: Float32Array<ArrayBuffer>
  private masterVolume = 1
  private paused = false
  private hidden = false
  private suspendTimer = 0
  private extraNodes = 0

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx
    const sum = ctx.createGain()
    const mk = (v: number) => {
      const g = ctx.createGain()
      g.gain.value = v
      return g
    }
    this.bus = { amb: mk(dB(BUS.amb)), sfx: mk(dB(BUS.sfx)), mus: mk(dB(BUS.mus)), wash: mk(dB(BUS.wash)), ui: mk(dB(BUS.ui)) }
    this.musDuck = mk(1)
    this.ambDuck = mk(1)
    this.bus.amb.connect(this.ambDuck).connect(sum)
    this.bus.sfx.connect(sum)
    this.bus.mus.connect(this.musDuck).connect(sum)
    this.bus.wash.connect(sum)

    // 混响：不让节点自己归一（脉冲响应已经按能量归一过）
    this.room = ctx.createConvolver()
    this.room.normalize = false
    this.valley = ctx.createConvolver()
    this.valley.normalize = false
    this.roomIn = mk(1)
    this.valleyIn = mk(1)
    const roomRet = mk(1)
    const valleyRet = mk(1)
    // 空屋的回声（琴、箫）：左右各过一个延时被极慢地摇动（±1.2 ms，七八秒一个来回）的延时线。
    // 长音（箫的一口气五六秒）的直达声与混响在同一个频率上叠加，左右两边的相位不同，一边加强、一边抵消，
    // 一句里只有一个长音时，整句就被推到一边去（破晓湖边那一句偏右 3–7 dB）。让回声的相位慢慢走动，
    // 加强、抵消轮流落在两边，平均下来左右就一样了；音高的摆动不到 2 音分，听不出来
    const split = ctx.createChannelSplitter(2)
    const merge = ctx.createChannelMerger(2)
    this.roomIn.connect(this.room).connect(split)
    for (const [ch, hz, phase] of [
      [0, 0.13, 0],
      [1, 0.17, 0.25],
    ] as const) {
      const d = ctx.createDelay(0.02)
      d.delayTime.value = 0.004
      const lfo = ctx.createOscillator()
      lfo.frequency.value = hz
      const depth = mk(0.0012)
      lfo.connect(depth).connect(d.delayTime)
      lfo.start(ctx.currentTime + phase / hz)
      split.connect(d, ch).connect(merge, 0, ch)
    }
    merge.connect(roomRet).connect(sum)
    this.valleyIn.connect(this.valley).connect(valleyRet).connect(sum)

    this.pools = {
      amb: new VoicePool(ctx, POOL_SIZE.amb, this.bus.amb, this.valleyIn),
      sfx: new VoicePool(ctx, POOL_SIZE.sfx, this.bus.sfx, this.valleyIn),
      mus: new VoicePool(ctx, POOL_SIZE.mus, this.bus.mus, this.roomIn),
      wash: new VoicePool(ctx, POOL_SIZE.wash, this.bus.wash, this.roomIn),
      ui: new VoicePool(ctx, POOL_SIZE.ui, this.bus.ui, this.valleyIn),
    }

    this.edgeLp = ctx.createBiquadFilter()
    this.edgeLp.type = 'lowpass'
    this.edgeLp.frequency.value = 20000
    this.edgeLp.Q.value = 0.5
    this.edgeGain = mk(1)
    this.fade = mk(1)
    this.master = mk(1)
    this.limiter = ctx.createDynamicsCompressor()
    applyLimiter(this.limiter)
    // 补偿量先用 1（这组参数下 Chrome 几乎不加补偿），随后用实测值替换
    this.comp = mk(1)
    const shaper = ctx.createWaveShaper()
    shaper.curve = clipCurve()
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 2048
    this.analyser.smoothingTimeConstant = 0
    this.scope = new Float32Array(this.analyser.fftSize)

    sum
      .connect(this.edgeLp)
      .connect(this.edgeGain)
      .connect(this.fade)
      .connect(this.master)
      .connect(this.limiter)
      .connect(this.comp)
      .connect(shaper)
      .connect(ctx.destination)
    shaper.connect(this.analyser)
    // 界面母线绕过边缘与暂停，直接进总音量
    this.bus.ui.connect(this.master)

    this.hold(
      measureMakeup(ctx.sampleRate).then((gain) => {
        this.comp.gain.value = 1 / gain
      }),
    )
  }

  /** 登记一件开始渲染前必须落定的事（失败不算错） */
  hold(p: Promise<unknown>): void {
    this.holds.push(p.catch(() => {}))
  }

  get now(): number {
    return this.ctx.currentTime
  }

  /** 一条母线上的声音全部收掉（见 VoicePool.stopAll） */
  stopBus(bus: BusName, tau = 0.01): void {
    this.pools[bus].stopAll(tau)
  }

  /** 固定节点的数量（测试用：它不应该随时间增长） */
  get staticNodes(): number {
    let n = 31 + this.extraNodes
    for (const k of BUS_NAMES) n += this.pools[k].nodeCount
    return n
  }

  /** 别的模块建了长期存在的节点时登记一下，便于统计 */
  countNodes(n: number): void {
    this.extraNodes += n
  }

  setIr(name: 'room' | 'valley', buffer: AudioBuffer): void {
    if (name === 'room') this.room.buffer = buffer
    else this.valley.buffer = buffer
  }

  /**
   * 平滑地把一个参数带到目标值（时间常数 tau 秒）。
   * 只有变化超过一定比例才真的下指令，免得每帧往自动化时间线里塞事件。
   */
  ramp(param: AudioParam & { _lb?: number }, value: number, tau = 0.15): void {
    const last = param._lb
    if (last !== undefined && Math.abs(value - last) <= 0.015 * Math.max(Math.abs(last), 1e-4)) return
    param._lb = value
    const now = this.ctx.currentTime
    param.cancelScheduledValues(now)
    param.setTargetAtTime(value, now, tau)
  }

  play(bus: BusName, buffer: AudioBuffer, opts: PlayOpts): boolean {
    return this.pools[bus].play(buffer, opts)
  }

  voices(): number {
    const now = this.now
    let n = 0
    for (const k of BUS_NAMES) n += this.pools[k].active(now)
    return n
  }

  poolStats(): Record<BusName, { active: number; created: number; stolen: number; dropped: number }> {
    const now = this.now
    const out = {} as Record<BusName, { active: number; created: number; stolen: number; dropped: number }>
    for (const k of BUS_NAMES) {
      const p = this.pools[k]
      out[k] = { active: p.active(now), created: p.created, stolen: p.stolen, dropped: p.dropped }
    }
    return out
  }

  /** 总音量 0..1（平方律，听感上更均匀） */
  setMaster(v: number): void {
    this.masterVolume = Math.max(0, Math.min(1.5, Number.isFinite(v) ? v : 1))
    this.ramp(this.master.gain, this.masterVolume * this.masterVolume, 0.05)
  }

  /** 世界边缘：amount → 1 时一切渐渐低通、变轻，直到几乎无声 */
  setEdge(amount: number): void {
    const a = Math.max(0, Math.min(1, amount))
    this.ramp(this.edgeLp.frequency, 20000 * Math.pow(140 / 20000, Math.pow(a, 0.8)), 0.25)
    this.ramp(this.edgeGain.gain, 1 - 0.96 * a * a, 0.25)
  }

  /**
   * 暂停：世界淡出（界面母线不受影响，暂停菜单里的声音照常）。
   * 标签页隐藏：也淡出，随后挂起时钟——已排好的音符跟着停住，不白耗电。
   */
  setPaused(paused: boolean, hidden = false): void {
    const silent = paused || hidden
    const wasSilent = this.paused || this.hidden
    const wasHidden = this.hidden
    this.paused = paused
    this.hidden = hidden
    const realtime = !('startRendering' in this.ctx)
    const live = this.ctx as AudioContext
    if (hidden !== wasHidden && realtime) {
      clearTimeout(this.suspendTimer)
      if (hidden) {
        this.suspendTimer = window.setTimeout(() => {
          if (this.hidden) void live.suspend().catch(() => {})
        }, 700)
      } else void live.resume().catch(() => {})
    }
    if (silent === wasSilent) return
    const now = this.ctx.currentTime
    this.fade.gain.cancelScheduledValues(now)
    this.fade.gain.setTargetAtTime(silent ? 0 : 1, now, silent ? 0.07 : 0.12)
  }

  get isPaused(): boolean {
    return this.paused || this.hidden
  }

  /** 测试用：只留一条母线（连同它的混响发送），其余静音。传 null 恢复。 */
  solo(bus: BusName | null): void {
    for (const k of BUS_NAMES) {
      const on = bus === null || k === bus
      this.bus[k].gain.value = on ? dB(BUS[k]) : 0
      this.pools[k].mute = !on
    }
  }

  /** 限幅器此刻压了多少（dB，≤ 0）。测试用。 */
  get reduction(): number {
    return this.limiter.reduction
  }

  /** 输出端此刻的均方根（线性）。测试用。 */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.scope)
    let e = 0
    for (let i = 0; i < this.scope.length; i++) e += this.scope[i] * this.scope[i]
    return Math.sqrt(e / this.scope.length)
  }

  // ── 声像与距离 ──

  /** 世界坐标处的声音相对听者的声像（-1..1） */
  panOf(s: Scene, x: number, z: number): number {
    const dx = x - s.lx
    const dz = z - s.lz
    const d = Math.hypot(dx, dz)
    return Math.max(-1, Math.min(1, ((dx * s.rx + dz * s.rz) / Math.max(d, 2)) * 0.85))
  }

  /** 距离衰减：7 米以内不衰减（相机本来就在旅人身后六七米），之外按反比 */
  distGain(s: Scene, x: number, y: number, z: number): number {
    const d = Math.hypot(x - s.lx, y - s.ly, z - s.lz)
    return Math.max(0.04, 7 / Math.max(7, d))
  }
}
