// 环境声：风、水、雨、林、虫鸟、晨钟暮鼓。
//
// 持续的声音是一张张“床”（Bed）：一段循环素材 → 一两个滤波器 → 增益 → 声像 → 环境母线。
// 节点建一次就不再动；每 1/15 秒按场景算一遍各床该有的电平和音色，用时间常数平滑过去。
// 电平为零超过几秒的床会停掉音源（省 CPU），需要时再起。
// 阵风不靠每帧改参数：一条很慢的随机控制信号直接接在增益和截止频率上，在音频线程里自己起伏。
//
// 水、雨、草间的风、阵风、松涛、夜虫、蛙后来换成了野外录音（samples.ts；原件与加工见 tools/assets/audio/）。
// 录音的床按“所在之处要不要它”载入：电平一离开零就去取，停了二十秒就放掉解码后的采样。
// 合成的那一套留着当退路：录音载入失败（比如浏览器解不了 AAC）时，同一处照旧响合成的。
// 低处的风声底、耳边的气流、峰顶的呜咽、瀑布的隆隆、远处的雨沙沙、滑坡仍是合成的——那些录音替不了。
//
// 一次性的（鸟、近处的雨点、钟鼓、鹤唳）走环境母线的发声池，带山谷混响。

import { clamp, lerp, smoothstep } from '../core/math'
import type { Bank, Handle } from './bank'
import { AMB, SEND, dB } from './levels'
import type { Mixer } from './mixer'
import { SLICE_REF, samples, type SampleFileId } from './samples'
import type { Scene } from './scene'
import type { Rng } from './synth/dsp'
import type { BirdSpecies } from './synth/birds'

/** 强度 k（0..1）→ 线性增益：k = 1 时为 base dB，k → 0 时再低 range dB；k 很小就干脆关掉 */
function lv(base: number, range: number, k: number): number {
  if (k <= 0.004) return 0
  return dB(base - range * (1 - clamp(k, 0, 1)))
}

/** 录音的床停了这么久（秒）就放掉解码后的采样 */
const RELEASE_AFTER = 20

class Bed {
  /** 音源接到这里 */
  readonly input: GainNode
  readonly level: GainNode
  readonly pan: StereoPannerNode | null
  private mx: Mixer
  private bank: Bank
  private loop: Handle | null
  readonly sample: SampleFileId | null
  private rate: number
  private offset: number
  private src: AudioBufferSourceNode | null = null
  private target = 0
  private idle = 0
  /** 音源停着多久了（秒） */
  private off = 0
  /** 离线渲染：素材一直留着（渲染开始以后不能再等载入） */
  private keep: boolean

  /**
   * @param source 合成的循环（Handle）或录音文件的名字
   * @param chain 在 input 和 level 之间插入的节点（滤波器），按顺序串联
   */
  constructor(
    mx: Mixer,
    bank: Bank,
    source: Handle | SampleFileId,
    chain: AudioNode[],
    opts: { rate?: number; offset?: number; pan?: boolean; keep?: boolean } = {},
  ) {
    const ctx = mx.ctx
    this.mx = mx
    this.bank = bank
    if (typeof source === 'string') {
      this.sample = source
      this.loop = null
    } else {
      this.sample = null
      this.loop = source
    }
    this.rate = opts.rate ?? 1
    this.offset = opts.offset ?? 0
    this.keep = !!opts.keep
    this.input = ctx.createGain()
    this.level = ctx.createGain()
    this.level.gain.value = 0
    let node: AudioNode = this.input
    for (const n of chain) node = node.connect(n)
    node.connect(this.level)
    if (opts.pan) {
      this.pan = ctx.createStereoPanner()
      this.level.connect(this.pan).connect(mx.bus.amb)
    } else {
      this.pan = null
      this.level.connect(mx.bus.amb)
    }
    mx.countNodes(2 + chain.length + (opts.pan ? 1 : 0))
  }

  get running(): boolean {
    return this.src !== null
  }

  /** 录音载入失败（或这个浏览器用不了录音）：该让合成的替身上 */
  get failed(): boolean {
    return this.sample !== null && samples.failed(this.sample)
  }

  prewarm(): void {
    if (this.loop) this.bank.request(this.loop)
  }

  set(gain: number, tau = 0.5, dt = 0): void {
    if (gain > 0 && !this.src) {
      const buf = this.sample ? samples.get(this.sample) : this.bank.get(this.loop!)
      if (!buf) return // 还没合成好 / 还没载入，下一轮再试
      const src = this.mx.ctx.createBufferSource()
      src.buffer = buf
      src.loop = true
      src.playbackRate.value = this.rate
      src.connect(this.input)
      const lp = this.sample ? samples.info(this.sample).loop : undefined
      if (lp) {
        // 录音的文件两头各包了一小段绕回：只在中间那一圈里循环
        src.loopStart = lp[0]
        src.loopEnd = lp[1]
        src.start(this.mx.now, lp[0] + ((this.offset * (lp[1] - lp[0])) % (lp[1] - lp[0])))
        samples.pin(this.sample!, true)
      } else src.start(this.mx.now, (this.offset * buf.duration) % buf.duration)
      this.src = src
      this.idle = 0
      this.off = 0
    }
    if (gain !== this.target) {
      this.target = gain
      this.mx.ramp(this.level.gain, gain, tau)
    }
    if (gain === 0 && this.src) {
      this.idle += dt
      if (this.idle > 3 + tau * 6) {
        try {
          this.src.stop()
        } catch {
          /* 已经停了 */
        }
        this.src.disconnect()
        this.src = null
        if (this.sample) samples.pin(this.sample, false)
      }
    } else this.idle = 0
    // 走开了一阵：放掉录音解码后的采样（压缩的字节还在，回来时几十毫秒就重新解好）
    if (!this.src && this.sample && !this.keep && gain === 0) {
      this.off += dt
      if (this.off > RELEASE_AFTER) {
        samples.release(this.sample)
        this.off = -Infinity
      }
    } else if (this.src) this.off = 0
  }

  setPan(p: number): void {
    if (this.pan) this.mx.ramp(this.pan.pan as AudioParam, clamp(p, -1, 1), 0.4)
  }
}

/** 一张录音的床和它的合成替身：录音能用就用录音，否则让替身上 */
class Duo {
  constructor(
    readonly rec: Bed,
    readonly synth: Bed | null,
  ) {}
  set(recGain: number, synthGain: number, tau: number, dt: number): void {
    if (this.synth && this.rec.failed) {
      this.rec.set(0, tau, dt)
      this.synth.set(synthGain, tau, dt)
    } else {
      this.rec.set(recGain, tau, dt)
      this.synth?.set(0, tau, dt)
    }
  }
  setPan(p: number): void {
    this.rec.setPan(p)
    this.synth?.setPan(p)
  }
}

/** 合成的鸟 + 录音的鸟。录音的两种：白头鹎（南方最常见的留鸟）、乌鸫（用的是欧洲乌鸫的录音，叫法相近） */
type Species = BirdSpecies | 'bulbul' | 'blackbird'
const SPECIES: Species[] = ['warbler', 'oriole', 'tit', 'dove', 'cuckoo', 'bulbul', 'blackbird']
/** 各时段的鸟：[柳莺, 黄鹂, 山雀, 斑鸠, 布谷, 白头鹎, 乌鸫] 的权重 */
const BIRD_DAWN = [3, 3, 3, 2, 1.5, 3, 2.5]
const BIRD_NOON = [1, 1, 2, 2, 2, 2.5, 0.5]
const BIRD_DUSK = [1, 2, 1, 3, 1, 1.5, 3]
const BIRD_VARIANTS = 5
const DROP_VARIANTS = 6
/** 录音的鸟在精灵里的名字 */
const REC_BIRD: Partial<Record<Species, string>> = { bulbul: 'bird.bulbul', blackbird: 'bird.blackbird' }

/**
 * 站在这个场景里，哪些录音马上就要用（开场时预先载入，登记在 g.assets 里，免得第一秒是静的或先响合成的）。
 * 与 update() 里各床的条件大致对应，宁多勿少。
 */
export function sceneWants(s: Scene): SampleFileId[] {
  const out: SampleFileId[] = ['wind-grass', 'wind-gust']
  const t = s.timeOfDay
  const waterNear = Math.max(s.shore, s.stream, s.waterDepth > 0.6 ? 1 : 0)
  if (s.shore > 0.01 || s.waterDepth > 0.6) out.push('lake')
  if (s.stream > 0.01) out.push('stream', 'brook')
  if (s.fallDist < 190) out.push('fall-far', 'fall-near')
  if (s.cascadeDist < 75) out.push('cascade')
  if (s.rain > 0.01) out.push('rain-umbrella', ...(waterNear > 0.01 ? (['rain-water'] as const) : []))
  if (s.forest > 0.01) out.push('pine')
  if (s.night > 0.25) out.push('insects', 'cricket', 'insect-high', 'night-birds')
  if (s.night > 0.4 && waterNear > 0.01) out.push('frog', 'frogs')
  if (t > 0.2 && t < 0.82 && s.rain < 0.6) out.push('birds')
  return out
}

export class Ambience {
  private mx: Mixer
  private bank: Bank
  private rnd: Rng
  private acc = 0
  private ready = false
  private keep: boolean

  private windLow!: Bed
  private windRush!: Bed
  private windMoan!: Bed
  private windGrass!: Bed
  private windGust!: Bed
  private lake!: Duo
  private fallRumble!: Bed
  private fallFar!: Duo
  private fallNear!: Duo
  private stream!: Duo
  private brook!: Bed
  private cascade!: Bed
  private rainHiss!: Bed
  private rainDrops!: Bed
  private rainWater!: Duo
  private umbrella!: Bed
  private pine!: Duo
  private crickets: Duo[] = []
  private frogs: Duo[] = []
  private slide!: Bed
  private flutter!: Duo
  private beds: Bed[] = []

  private windLp!: BiquadFilterNode
  private rushBp!: BiquadFilterNode
  private moanBp!: BiquadFilterNode
  private gustDepth!: GainNode
  private gustFreq!: GainNode
  private buffetDepth!: GainNode
  private moanDepth!: GainNode
  private moanFreq!: GainNode
  /** 阵风也推录音的床：草间的风、灌木里的阵风、松涛 */
  private grassDepth!: GainNode
  private gustRecDepth!: GainNode
  private pineDepth!: GainNode
  private lfoStarted = false
  private lfo: Handle

  private birds: Handle[][] = []
  private owl: Handle[] = []
  private dropsLeaf: Handle[] = []
  private dropsWater: Handle[] = []
  private bell: Handle
  private drum: Handle
  private birdTimer = 4
  private replyTimer = 0
  private replySpecies = 0
  private dropTimer = 0
  private owlTimer = 40
  private craneTimer = 60
  /** 排好的钟鼓：还要等多少秒 */
  private tollTimer = -1
  private tollKind: 'bell' | 'drum' = 'bell'
  /** 暮鼓还要敲几下、下一下隔多久 */
  private drumLeft = 0
  /** 一次性录音（精灵）离开“要用”的时段多久了 */
  private zoneOff = new Map<SampleFileId, number>()

  constructor(mx: Mixer, bank: Bank, rnd: Rng, opts: { keep?: boolean } = {}) {
    this.mx = mx
    this.bank = bank
    this.rnd = rnd
    this.keep = !!opts.keep
    const keep = this.keep
    const ctx = mx.ctx
    const noise = bank.handle({ kind: 'loop', name: 'noise' })
    this.lfo = bank.handle({ kind: 'loop', name: 'lfo', v: 0, rate: 8000 })
    const filt = (type: BiquadFilterType, f: number, q = 0.7) => {
      const n = ctx.createBiquadFilter()
      n.type = type
      n.frequency.value = f
      n.Q.value = q
      return n
    }
    const rec = (id: SampleFileId, o: { pan?: boolean; offset?: number } = {}) => new Bed(mx, bank, id, [], { ...o, keep })

    // 风的底：低通过的噪声。平地上几乎只是一点“空气感”，越高、越起风越明显
    this.windLp = filt('lowpass', 300, 0.5)
    this.windLow = new Bed(mx, bank, noise, [this.windLp], { rate: 0.83, offset: 0.13 })
    // 气流擦过耳边：滑翔和下坠时的“呼”
    this.rushBp = filt('bandpass', 900, 0.55)
    this.windRush = new Bed(mx, bank, noise, [this.rushBp], { rate: 1.31, offset: 0.41 })
    // 峰顶的呜咽：风掠过岩石棱角，窄带，音高缓缓游移
    this.moanBp = filt('bandpass', 240, 8)
    this.windMoan = new Bed(mx, bank, noise, [this.moanBp], { rate: 0.71, offset: 0.67 })
    // 草间的风（录音）：脚下的草叶、远近的灌木；阵风来时它跟着涨
    this.windGrass = rec('wind-grass', { offset: 0.2 })
    // 阵风（录音）：灌木里一阵一阵的风，增益由同一条阵风控制信号推着
    this.windGust = rec('wind-gust', { offset: 0.55 })

    this.lake = new Duo(rec('lake', { pan: true, offset: 0.1 }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'lap' }), [], { pan: true }))
    this.fallRumble = new Bed(mx, bank, noise, [filt('lowpass', 340, 0.6)], { rate: 0.93, offset: 0.29, pan: true })
    const fallRoarSynth = () => new Bed(mx, bank, noise, [filt('highpass', 380, 0.6), filt('lowpass', 6200, 0.6)], { rate: 1.17, offset: 0.83, pan: true })
    this.fallFar = new Duo(rec('fall-far', { pan: true, offset: 0.3 }), fallRoarSynth())
    this.fallNear = new Duo(rec('fall-near', { pan: true, offset: 0.6 }), null)
    this.stream = new Duo(rec('stream', { pan: true, offset: 0.4 }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'stream' }), [], { pan: true }))
    this.brook = rec('brook', { pan: true, offset: 0.7 })
    this.cascade = rec('cascade', { pan: true, offset: 0.15 })
    this.rainHiss = new Bed(mx, bank, noise, [filt('highpass', 2400, 0.6), filt('lowpass', 8500, 0.6)], { rate: 1.07, offset: 0.55 })
    this.rainDrops = new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'rain.drops' }), [])
    this.rainWater = new Duo(rec('rain-water', { pan: true, offset: 0.25 }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'rain.water' }), [], { pan: true }))
    this.umbrella = rec('rain-umbrella', { offset: 0.5 })
    this.pine = new Duo(rec('pine', { offset: 0.35 }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'pine' }), []))
    const insects: SampleFileId[] = ['insects', 'cricket', 'insect-high']
    for (let i = 0; i < 3; i++) {
      this.crickets.push(new Duo(rec(insects[i], { pan: true, offset: 0.3 * i }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'cricket', v: i }), [], { pan: true })))
    }
    const frogs: SampleFileId[] = ['frog', 'frogs']
    for (let i = 0; i < 2; i++) {
      this.frogs.push(new Duo(rec(frogs[i], { pan: true, offset: 0.4 * i }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'frog', v: i }), [], { pan: true })))
    }
    this.slide = new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'slide' }), [])
    this.flutter = new Duo(rec('flutter', { offset: 0.1 }), new Bed(mx, bank, bank.handle({ kind: 'loop', name: 'flutter' }), []))
    const duoBeds = (d: Duo) => (d.synth ? [d.rec, d.synth] : [d.rec])
    this.beds = [
      this.windLow,
      this.windRush,
      this.windMoan,
      this.windGrass,
      this.windGust,
      ...duoBeds(this.lake),
      this.fallRumble,
      ...duoBeds(this.fallFar),
      ...duoBeds(this.fallNear),
      ...duoBeds(this.stream),
      this.brook,
      this.cascade,
      this.rainHiss,
      this.rainDrops,
      ...duoBeds(this.rainWater),
      this.umbrella,
      ...duoBeds(this.pine),
      ...this.crickets.flatMap(duoBeds),
      ...this.frogs.flatMap(duoBeds),
      this.slide,
      ...duoBeds(this.flutter),
    ]

    // 阵风：控制信号 → 深度 → 目标参数（与参数自身的值相加）
    const depth = (target: AudioParam) => {
      const g = ctx.createGain()
      g.gain.value = 0
      g.connect(target)
      return g
    }
    this.gustDepth = depth(this.windLow.level.gain)
    this.gustFreq = depth(this.windLp.frequency)
    this.buffetDepth = depth(this.windRush.level.gain)
    this.moanDepth = depth(this.windMoan.level.gain)
    this.moanFreq = depth(this.moanBp.frequency)
    this.grassDepth = depth(this.windGrass.level.gain)
    this.gustRecDepth = depth(this.windGust.level.gain)
    this.pineDepth = depth(this.pine.rec.level.gain)
    mx.countNodes(8)

    for (const sp of SPECIES) {
      const list: Handle[] = []
      if (!REC_BIRD[sp]) for (let v = 0; v < BIRD_VARIANTS; v++) list.push(bank.handle({ kind: 'bird', species: sp as BirdSpecies, v }))
      this.birds.push(list)
    }
    for (let v = 0; v < 2; v++) this.owl.push(bank.handle({ kind: 'bird', species: 'owl', v }))
    for (let v = 0; v < DROP_VARIANTS; v++) {
      this.dropsLeaf.push(bank.handle({ kind: 'foley', name: 'drop.leaf', v }))
      this.dropsWater.push(bank.handle({ kind: 'foley', name: 'drop.water', v }))
    }
    this.bell = bank.handle({ kind: 'bell', seed: 7 })
    this.drum = bank.handle({ kind: 'drum', seed: 11 })
  }

  /** 预先合成一开场就会用到的素材 */
  prewarm(): void {
    const b = this.bank
    b.request(this.lfo)
    b.request(b.handle({ kind: 'loop', name: 'noise' }))
    for (const list of this.birds) for (const h of list) b.request(h)
  }

  /** 其余的合成素材（雨、钟鼓……）：排在音效之后慢慢合成，用到时多半已经好了。录音替掉了的合成循环不预先合成，要当退路时才合成 */
  prewarmRest(): void {
    const b = this.bank
    for (const bed of [this.windLow, this.windRush, this.windMoan, this.fallRumble, this.rainHiss, this.rainDrops, this.slide]) bed.prewarm()
    b.request(this.bell)
    b.request(this.drum)
    for (const h of this.owl) b.request(h)
    for (const h of this.dropsLeaf) b.request(h)
    for (const h of this.dropsWater) b.request(h)
  }

  /** 正在循环的床的数目（测试用） */
  get runningBeds(): number {
    let n = 0
    for (const bed of this.beds) if (bed.running) n++
    return n
  }

  /** 正在循环的录音床（测试用） */
  get recordedBeds(): string[] {
    const out: string[] = []
    for (const bed of this.beds) if (bed.running && bed.sample) out.push(bed.sample)
    return out
  }

  /** 控制信号的两个音源：一个原速（阵风，几十秒一个来回），一个 7 倍速（伞下的颠簸） */
  private startLfo(): void {
    const buf = this.bank.get(this.lfo)
    if (!buf) return
    const ctx = this.mx.ctx
    const slow = ctx.createBufferSource()
    slow.buffer = buf
    slow.loop = true
    slow.connect(this.gustDepth)
    slow.connect(this.gustFreq)
    slow.connect(this.moanDepth)
    slow.connect(this.grassDepth)
    slow.connect(this.gustRecDepth)
    slow.connect(this.pineDepth)
    const mid = ctx.createBufferSource()
    mid.buffer = buf
    mid.loop = true
    mid.playbackRate.value = 2.3
    mid.connect(this.moanFreq)
    const fast = ctx.createBufferSource()
    fast.buffer = buf
    fast.loop = true
    fast.playbackRate.value = 7
    fast.connect(this.buffetDepth)
    slow.start()
    mid.start(0, buf.duration * 0.37)
    fast.start(0, buf.duration * 0.61)
    this.mx.countNodes(3)
    this.lfoStarted = true
  }

  /** 晨钟 / 暮鼓：由 env:phase 触发，隔一小会儿才响（远） */
  toll(kind: 'bell' | 'drum'): void {
    this.tollKind = kind
    this.tollTimer = kind === 'bell' ? 1.6 : 1.0
    this.drumLeft = 0
    this.bank.request(kind === 'bell' ? this.bell : this.drum)
    samples.get('toll')
  }

  /**
   * 一次性录音（鸟、鹤、钟鼓）的“时段”：该用的时候载入，离开时段半分钟后放掉。
   * 离线渲染（keep）时一直留着。
   */
  private zone(id: SampleFileId, want: boolean, dt: number): void {
    if (want) {
      this.zoneOff.set(id, 0)
      samples.get(id)
      return
    }
    if (this.keep) return
    const off = (this.zoneOff.get(id) ?? 0) + dt
    this.zoneOff.set(id, off)
    if (off > 30 && off - dt <= 30) samples.release(id)
  }

  update(dt: number, s: Scene): void {
    if (!this.lfoStarted) this.startLfo()
    this.oneShots(dt, s)
    this.acc += dt
    if (this.acc < 1 / 15 && this.ready) return
    const step = this.acc
    this.acc = 0
    this.ready = true
    const mx = this.mx

    // ── 派生量 ──
    const w01 = clamp(s.wind / 3.2, 0, 1)
    const alt01 = smoothstep(15, 190, s.altitude)
    const thin = 1 - smoothstep(60, 170, s.altitude) // 生灵随海拔稀疏
    const air = Math.hypot(s.speed, s.vy)
    const inAir = s.move === 'air' || s.move === 'glide'
    const swimming = s.waterDepth > 0.6
    // 贴着地面（草叶、灌木就在身边）的程度：离地越高越少；高处的岩顶也没什么草
    const ground = (1 - smoothstep(3, 28, s.clearance)) * (1 - 0.7 * smoothstep(90, 180, s.altitude))

    // ── 一次性录音的时段 ──
    const t = s.timeOfDay
    this.zone('birds', t > 0.2 && t < 0.82 && thin > 0.05 && s.rain < 0.6, step)
    this.zone('night-birds', s.night > 0.6, step)
    this.zone('cranes', (t > 0.2 && t < 0.34) || (t > 0.66 && t < 0.8), step)
    this.zone('toll', (t > 0.16 && t < 0.3) || (t > 0.66 && t < 0.8) || this.tollTimer > 0 || this.drumLeft > 0, step)

    // ── 风 ──
    // 再静的山谷也有一点空气的底（0.22）；风速和海拔各管一部分，山脊峰顶无遮挡再加一些；林子里挡风
    const windAmt = clamp(0.22 + 0.5 * w01 + 0.3 * alt01 * (0.5 + 0.5 * s.open) - 0.1 * s.forest, 0, 1)
    const windG = lv(AMB.windLow, 17, windAmt)
    this.windLow.set(windG, 0.8, step)
    mx.ramp(this.windLp.frequency, 250 + 520 * windAmt, 0.8)
    mx.ramp(this.gustDepth.gain, windG * 0.32, 0.8)
    mx.ramp(this.gustFreq.gain, 110 * windAmt, 0.8)

    // 草间的风：地上才有；风越大越响；林子里让给松涛，雨里被雨声盖住一些
    // 攀在崖壁上、站在光秃的岩石上：身边是石头，草声退开
    const onRock = s.move === 'climb' || s.move === 'mantle' ? 0.4 : s.surface === 'rock' ? 0.55 : 1
    const grass01 = (0.3 + 0.7 * w01) * ground * onRock * (1 - 0.5 * s.forest) * (1 - 0.4 * s.rain)
    const grassG = lv(AMB.windGrass, 20, grass01)
    this.windGrass.set(grassG, 0.8, step)
    mx.ramp(this.grassDepth.gain, grassG * 0.45, 0.8)
    // 阵风：风越大越常有；高处、空旷处也有（不要求贴地）。控制信号把它推得一阵大一阵小（深度不超过本身，增益不会变负）
    // 树线以上没有灌木了：阵风交给合成的风（峰顶的呜咽、风声底）
    const shrubs = 1 - 0.6 * smoothstep(90, 180, s.altitude)
    const gust01 = (0.1 + 0.9 * w01) * (0.55 + 0.45 * Math.max(ground, s.open)) * shrubs * (1 - 0.5 * s.forest) * (1 - 0.5 * s.rain)
    const gustG = lv(AMB.windGust, 22, gust01)
    this.windGust.set(gustG, 1.0, step)
    mx.ramp(this.gustRecDepth.gain, gustG * 0.8, 1.0)

    // 耳边的气流：与相对风速有关。地上跑只有一点点；伞开着时更低、更厚（伞面兜风），并且颠簸
    const rush01 = Math.pow(smoothstep(3, 17, air), 0.8) * (inAir ? 1 : 0.18)
    const rushG = lv(AMB.windRush, 34, rush01)
    this.windRush.set(rushG, 0.18, step)
    mx.ramp(this.rushBp.frequency, (520 + 1500 * rush01) * (1 - 0.3 * s.glide), 0.2)
    mx.ramp(this.buffetDepth.gain, rushG * (0.12 + 0.25 * s.glide), 0.2)

    // 峰顶：又高、又空旷、又有风的地方才呜咽
    const moan01 = alt01 * (0.35 + 0.65 * s.open) * (0.45 + 0.55 * w01)
    const moanG = lv(AMB.windMoan, 26, moan01)
    this.windMoan.set(moanG, 1.5, step)
    mx.ramp(this.moanDepth.gain, moanG * 0.5, 1.5)
    mx.ramp(this.moanFreq.gain, 45, 1)

    // ── 水 ──
    // 拍岸：越靠近水边越清楚；起风时浪大一点；下雨时被雨声盖住；人在水里时水就在身边
    const lap01 = swimming ? 0.75 : s.shore
    this.lake.set(lv(AMB.lake + 2 * w01 - 5 * s.rain, 26, lap01), lv(AMB.lap + 2 * w01 - 5 * s.rain, 26, lap01), 0.7, step)
    this.lake.setPan(swimming ? 0 : (s.shoreX * s.rx + s.shoreZ * s.rz) * 0.6 * (1 - 0.5 * s.shore))

    // 瀑布：低频的隆隆传得远（两百多米外就隐约有）；中远处是一片均匀的“哗”（录音：山涧急流），
    // 走到几十米内换成瀑底的轰鸣（录音：小坝泄水）；站在瀑底水潭边是全谷最响的地方
    const rumble01 = 1 - smoothstep(20, 260, s.fallDist)
    const far01 = 1 - smoothstep(25, 190, s.fallDist)
    const near01 = Math.pow(1 - smoothstep(6, 80, s.fallDist), 1.5)
    const roar01 = Math.pow(1 - smoothstep(6, 95, s.fallDist), 1.5)
    const pool = 1 - smoothstep(6, 22, s.poolDist)
    this.fallRumble.set(lv(AMB.fallRumble, 36, rumble01 * rumble01), 0.6, step)
    this.fallFar.set(lv(AMB.fallFar - 6 * near01, 32, far01), lv(AMB.fallRoar + 3 * pool, 38, roar01), 0.5, step)
    this.fallNear.set(lv(AMB.fallNear + 3 * pool, 30, near01), 0, 0.5, step)
    if (s.fallDist !== Infinity) {
      const p = mx.panOf(s, s.fallX, s.fallZ) * (1 - 0.8 * roar01)
      this.fallRumble.setPan(p * 0.6)
      this.fallFar.setPan(p * 0.85)
      this.fallNear.setPan(p)
    }

    // 溪：远一点是匀匀的流水（录音），走到水边再叠上近处石间的潺潺
    const streamPan = (s.streamX * s.rx + s.streamZ * s.rz) * 0.7 * (1 - 0.5 * s.stream)
    this.stream.set(lv(AMB.streamRec, 26, s.stream), lv(AMB.stream, 26, s.stream), 0.6, step)
    this.stream.setPan(streamPan)
    this.brook.set(lv(AMB.brook, 18, smoothstep(0.45, 0.95, s.stream)), 0.6, step)
    this.brook.setPan(streamPan * 1.2)
    // 叠水：潭水翻下石坎的那四米，在六七十米内听得见
    const casc01 = s.cascadeDist === Infinity ? 0 : Math.pow(1 - smoothstep(4, 75, s.cascadeDist), 1.3)
    this.cascade.set(lv(AMB.cascade, 30, casc01), 0.6, step)
    if (casc01 > 0) this.cascade.setPan(mx.panOf(s, s.cascadeX, s.cascadeZ) * (1 - 0.6 * casc01))

    // ── 雨 ──
    // 远处无数雨点合成的“沙”，近处听得出一滴一滴；林下滴水更重，水边是落在水面上的雨（录音）；
    // 撑着伞时头顶是雨打伞面（录音），四下的雨声退开一点
    const waterNear = Math.max(s.shore, s.stream, swimming ? 1 : 0)
    const umb01 = s.rain * s.glide
    this.rainHiss.set(lv(AMB.rainHiss - 2 * s.forest - 3 * umb01, 28, s.rain), 1.2, step)
    this.rainDrops.set(lv(AMB.rainDrops + 2 * s.forest - 4 * waterNear - 3 * umb01, 28, Math.pow(s.rain, 0.7)), 1.2, step)
    this.rainWater.set(lv(AMB.rainWaterRec, 26, s.rain * waterNear), lv(AMB.rainWater, 26, s.rain * waterNear), 1.0, step)
    this.rainWater.setPan(swimming ? 0 : (s.shoreX * s.rx + s.shoreZ * s.rz) * 0.5)
    this.umbrella.set(lv(AMB.rainUmbrella, 24, umb01), 0.25, step)

    // ── 松涛：在林子里，随风起伏（阵风也推它） ──
    const pine01 = s.forest * (0.3 + 0.7 * w01)
    const pineG = lv(AMB.pineRec - 3 * s.rain, 24, pine01)
    this.pine.set(pineG, lv(AMB.pine - 3 * s.rain, 24, pine01), 1.2, step)
    mx.ramp(this.pineDepth.gain, this.pine.rec.failed ? 0 : pineG * 0.35, 1.2)

    // ── 夜：虫声一层一层加入（先是远处的一片，再是近处的一只，最后很轻的一线高音），蛙在水边；
    //    下雨时虫收声，蛙反而起劲 ──
    const grassy = s.altitude < 110 ? 1 : 0.3
    const insects = s.night * (1 - 0.85 * s.rain) * thin * grassy
    const thresholds = [0.25, 0.5, 0.72]
    const cpan = [-0.15, 0.45, -0.5]
    const insectRec = [AMB.insects, AMB.cricketRec, AMB.insectHigh]
    for (let i = 0; i < this.crickets.length; i++) {
      const k = smoothstep(thresholds[i], thresholds[i] + 0.2, s.night) * insects
      this.crickets[i].set(lv(insectRec[i], 24, k), lv(AMB.cricket + 6, 24, k), 2.5, step)
      this.crickets[i].setPan(cpan[i])
    }
    const frogAmt = s.night * waterNear * thin * (1 + 0.4 * s.rain)
    const toWater = (s.shoreX * s.rx + s.shoreZ * s.rz) * 0.5
    const frogRec = [AMB.frogRec, AMB.frogs]
    for (let i = 0; i < this.frogs.length; i++) {
      const k = smoothstep(0.4 + 0.25 * i, 0.6 + 0.25 * i, s.night) * frogAmt
      this.frogs[i].set(lv(frogRec[i], 22, k), lv(AMB.frog + 6, 22, k), 2.5, step)
      this.frogs[i].setPan(toWater + (i === 0 ? -0.3 : 0.2))
    }

    // ── 贴身的持续声 ──
    const slide01 = s.move === 'slide' ? smoothstep(0.5, 6, Math.hypot(s.speed, s.vy)) : 0
    this.slide.set(lv(AMB.slide, 20, slide01), 0.07, step)
    const fl01 = s.glide * smoothstep(0.7, 2.4, Math.abs(s.turnRate)) * smoothstep(4, 9, air)
    this.flutter.set(lv(AMB.flutterRec, 20, fl01), lv(AMB.flutter, 20, fl01), 0.12, step)
  }

  /** 鸟、近处的雨点、钟鼓、鹤 */
  private oneShots(dt: number, s: Scene): void {
    const mx = this.mx
    const rnd = this.rnd
    const thin = 1 - smoothstep(60, 170, s.altitude)

    // ── 鸟：清晨最密，正午最疏，黄昏回来一些；下雨不叫；高处没有 ──
    const t = s.timeOfDay
    let mean = 0
    let weights = BIRD_NOON
    if (t >= 0.215 && t < 0.32) (mean = 3.4), (weights = BIRD_DAWN)
    else if (t >= 0.32 && t < 0.42) (mean = 8), (weights = BIRD_DAWN)
    else if (t >= 0.42 && t < 0.58) mean = 26
    else if (t >= 0.58 && t < 0.7) mean = 13
    else if (t >= 0.7 && t < 0.78) (mean = 7), (weights = BIRD_DUSK)
    else if (t >= 0.78 && t < 0.815) (mean = 20), (weights = BIRD_DUSK)
    if (mean > 0) {
      this.birdTimer -= dt
      if (this.birdTimer <= 0) {
        this.birdTimer = mean * (1 + 6 * s.rain) * (1 - 0.25 * s.forest) * lerp(0.45, 1.7, rnd())
        if (rnd() < thin && s.rain < 0.6) {
          let total = 0
          for (const w of weights) total += w
          let pick = rnd() * total
          let sp = 0
          while (sp < weights.length - 1 && pick > weights[sp]) pick -= weights[sp++]
          if (this.bird(sp, 1)) {
            // 有时另一只在别处应一声
            if (rnd() < 0.3) {
              this.replyTimer = lerp(1.4, 3.2, rnd())
              this.replySpecies = sp
            }
          }
        }
      }
    } else this.birdTimer = Math.min(this.birdTimer, 3)
    if (this.replyTimer > 0) {
      this.replyTimer -= dt
      if (this.replyTimer <= 0) this.bird(this.replySpecies, 0.5)
    }

    // 深夜远处偶尔两声低鸣（录音：灰林鸮；没载入就用合成的）
    if (s.night > 0.9) {
      this.owlTimer -= dt
      if (this.owlTimer <= 0) {
        this.owlTimer = lerp(55, 140, rnd())
        if (rnd() < thin && s.rain < 0.3) {
          const o = { pan: lerp(-0.8, 0.8, rnd()), send: SEND.bird * 1.6, prio: 1 }
          if (!this.recShot('night-birds', 'bird.owl', AMB.owlRec - 4 * rnd(), { ...o, rate: lerp(0.97, 1.02, rnd()) })) {
            const buf = this.bank.get(this.owl[rnd() < 0.5 ? 0 : 1])
            if (buf) mx.play('amb', buf, { gain: dB(AMB.bird - 4), ...o })
          }
        }
      }
    }

    // ── 鹤唳：晨昏偶尔有一群从天上过，多半很远，少数从头顶低低地过 ──
    const craneHours = (t > 0.22 && t < 0.33) || (t > 0.68 && t < 0.79)
    if (craneHours && s.rain < 0.3) {
      this.craneTimer -= dt
      if (this.craneTimer <= 0) {
        this.craneTimer = lerp(70, 160, rnd())
        const near = rnd() < 0.3
        this.recShot('cranes', near ? 'bird.crane' : 'bird.crane.far', near ? AMB.craneNear : AMB.craneFar, {
          pan: lerp(-0.7, 0.7, rnd()),
          send: SEND.bird * (near ? 0.8 : 1.6),
          rate: lerp(0.97, 1.03, rnd()),
          prio: 1,
        })
      }
    } else this.craneTimer = Math.min(this.craneTimer, lerp(12, 40, rnd()))

    // ── 近处的雨点 ──
    if (s.rain > 0.04) {
      this.dropTimer -= dt
      if (this.dropTimer <= 0) {
        this.dropTimer = lerp(0.5, 1.6, rnd()) / (7 * s.rain)
        const onWater = (s.shore > 0.55 || s.waterDepth > 0.2) && rnd() < 0.6
        const list = onWater ? this.dropsWater : this.dropsLeaf
        const buf = this.bank.get(list[Math.floor(rnd() * list.length)])
        if (buf) {
          mx.play('amb', buf, {
            gain: dB(AMB.drop - 9 * rnd()) * Math.min(1, s.rain * 2),
            pan: lerp(-0.9, 0.9, rnd()),
            rate: lerp(0.8, 1.25, rnd()),
            prio: 0,
          })
        }
      }
    }

    // ── 晨钟暮鼓 ──
    // 钟在东边（日出的方向），鼓在西边；都在画外。钟：合成的钟体（嗡音落在徵音 C 上）下面垫一层录音的锣，
    // 低通、降四个半音，像隔着山谷传过来的铜声。鼓：录音的大太鼓，一记一记由疏到密，敲四下。
    if (this.tollTimer > 0) {
      this.tollTimer -= dt
      if (this.tollTimer <= 0) {
        const bell = this.tollKind === 'bell'
        const dirX = bell ? 0.85 : -0.9
        const dirZ = bell ? -0.5 : 0.2
        const pan = (dirX * s.rx + dirZ * s.rz) * 0.3
        if (bell) {
          const buf = this.bank.get(this.bell)
          if (buf) {
            mx.play('amb', buf, { gain: dB(AMB.bell), pan, send: SEND.bell, prio: 3 })
            this.recShot('toll', 'toll.bell', AMB.bellRec, { pan: pan * 0.7, send: SEND.bell * 0.8, prio: 3 })
          } else this.tollTimer = 0.2 // 还没合成好，稍后再试
        } else if (this.recShot('toll', 'toll.drum', AMB.drumRec, { pan, send: SEND.drum, prio: 3, rate: 0.97 })) {
          this.drumLeft = 3
          this.tollTimer = 2.4
          this.tollKind = 'drum'
        } else {
          const buf = this.bank.get(this.drum)
          if (buf) mx.play('amb', buf, { gain: dB(AMB.drum), pan, send: SEND.drum, prio: 3 })
          else this.tollTimer = 0.2
        }
      }
    }
    if (this.drumLeft > 0 && this.tollTimer <= 0 && this.tollKind === 'drum') {
      // 由疏到密、由重到轻
      const k = 4 - this.drumLeft
      const dirX = -0.9
      const pan = (dirX * s.rx + 0.2 * s.rz) * 0.3
      this.recShot('toll', 'toll.drum', AMB.drumRec - 1.5 * k - 2 * rnd(), { pan, send: SEND.drum, prio: 3, rate: lerp(0.95, 1.0, rnd()) })
      this.drumLeft--
      this.tollTimer = this.drumLeft > 0 ? [2.4, 1.7, 1.2][k] ?? 1.2 : -1
    }
  }

  /** 放一个录音精灵里的切片（随机取变体）。没载入好就返回 false，调用方决定退路 */
  private recShot(file: SampleFileId, name: string, level: number, o: { pan?: number; send?: number; prio?: number; rate?: number }): boolean {
    const buf = samples.get(file)
    if (!buf) return false
    const list = samples.slices(file, name)
    if (!list.length) return false
    const [off, dur] = list[Math.floor(this.rnd() * list.length)]
    return this.mx.play('amb', buf, { gain: dB(level) * SLICE_REF, pan: o.pan ?? 0, send: o.send ?? 0, prio: o.prio ?? 1, rate: o.rate ?? 1, offset: off, dur })
  }

  /** 一只鸟叫一声；返回是否真的叫了 */
  private bird(species: number, loud: number): boolean {
    const rnd = this.rnd
    // 随机摆在听者四周十几到六十米外：远的更轻、混响更多
    const far = rnd()
    const o = {
      pan: lerp(-0.85, 0.85, rnd()),
      rate: lerp(0.96, 1.04, rnd()),
      send: SEND.bird * (0.5 + far),
      prio: 1,
    }
    const recName = REC_BIRD[SPECIES[species]]
    if (recName) return this.recShot('birds', recName, AMB.birdRec - 9 * far + 20 * Math.log10(loud), o)
    const list = this.birds[species]
    const buf = this.bank.get(list[Math.floor(rnd() * list.length)])
    if (!buf) return false
    return this.mx.play('amb', buf, { gain: dB(AMB.bird - 9 * far) * loud, ...o })
  }
}
