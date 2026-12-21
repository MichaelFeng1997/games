// 音效：把游戏事件翻译成一次次短促的拟音。
// 每个名字有若干变体，随机取、不连着取同一个，再加一点音量与速度的浮动——听起来就不机械。
// 每个名字还有最小间隔：事件再密，也不会一秒里响几十次同样的声音。

import { clamp, lerp, smoothstep } from '../core/math'
import type { SurfaceKind } from '../core/types'
import { PIGMENT_ORDER, type PigmentId } from '../core/types'
import type { Bank, Handle } from './bank'
import { REC_SFX, SEND, SFX, dB } from './levels'
import type { BusName, Mixer } from './mixer'
import { SLICE_REF, samples, type SampleFileId } from './samples'
import type { Scene } from './scene'
import type { Rng } from './synth/dsp'
import type { Spec } from './synth/render'

/** 录音的版本：精灵文件里的一个名字。好了就用它，没好（或载入失败）就用合成的变体 */
interface Rec {
  file: SampleFileId
  slice: string
  /** 相对合成版的电平修正（dB）：录音与合成按同样的“峰值”放出来，响度并不一样，见 levels.ts 的 REC_SFX */
  trim: number
  /** 回放速率的范围（冲刺的脚步稍快稍亮） */
  rate?: readonly [number, number]
  /** 与合成的一起响：录音退后这么多 dB 垫在合成的下面（石头上的脚步：录音是硬底鞋，太“咯噔”） */
  blend?: number
  /** 只用这几个切片 */
  only?: readonly number[]
}

interface Sound {
  variants: Handle[]
  last: number
  /** 同名声音的最小间隔（秒，按音频时钟） */
  gap: number
  lastAt: number
  rec?: Rec
  /** 录音变体上一次取的是哪个（不连着取同一个） */
  recLast: number
  /** 合成的变体是借来的（别的名字的）：实验台的目录里不重复列 */
  alias?: boolean
}

export interface OneShot {
  volume?: number
  pan?: number
  rate?: number
  send?: number
  prio?: number
  /** 延后多少秒 */
  delay?: number
  bus?: BusName
  /** 只在用合成的声音时才加的修正（dB）：合成的各种地面响度不一（STEP_TRIM），录音的已经在 REC_SFX 里配平 */
  synthTrim?: number
}

/** 各名字的变体数与强度档（p） */
const FOLEY: [name: string, variants: number, p?: number][] = [
  ['step.grass', 6],
  ['step.earth', 6],
  ['step.rock', 6],
  ['step.sand', 6],
  ['step.wood', 6],
  ['step.water', 6],
  ['cloth', 6],
  ['jump', 4],
  ['land.ink', 3],
  ['slide.grit', 4],
  ['climb.hand', 6],
  ['climb.foot', 6],
  ['climb.grab', 4],
  ['climb.leap', 4],
  ['climb.slip', 3],
  ['breath.in', 4],
  ['breath.out', 4],
  ['umbrella.open', 4],
  ['umbrella.close', 4],
  ['splash.small', 4],
  ['splash.big', 3],
  ['water.exit', 3],
  ['swim.stroke', 5],
  ['tick.stone', 3],
  ['ui.tick', 3],
  ['ui.confirm', 2],
  ['ui.back', 2],
  ['ui.paper', 4],
  ['scroll.open', 2],
  ['scroll.close', 2],
  ['seal', 3],
  ['brush', 4],
  ['ink.drop', 3],
]

/** 打斗的声音（synth/combat.ts）：名字、变体数、同名最小间隔（秒）。命中的间隔很短：十只疵一起挨打时一下都不能少 */
const COMBAT_SFX: [name: string, variants: number, gap: number][] = [
  ['hit.body', 4, 0.025],
  ['hit.ink', 5, 0.025],
  ['hit.player', 3, 0.08],
  ['guard', 4, 0.06],
  ['parry', 3, 0.06],
  ['shan', 3, 0.12],
  ['dodge', 4, 0.1],
  ['swing', 5, 0.04],
  ['plunge', 2, 0.3],
  ['mozhu.gurgle', 3, 0.6],
  ['mozhu.slap', 3, 0.2],
  ['ban', 4, 0.05],
  ['tanggu', 6, 0.02],
]

/** 磬的音（与鸣石同一个 F 宫五声；midi）：接 徵、挡 宫、扇 商、让 角、坠 低宫、点化 羽 */
export const QING_OF = { parry: 72, guard: 65, shan: 67, dodge: 69, plunge: 53, dianhua: 74 } as const

/**
 * 各种地面脚步的响度修正（dB）。缓冲按峰值归一，可同样的峰值，石头上短促的“嗒”比沙地里拖长的“唰”
 * 轻得多（短音的响度约等于最响的一百毫秒里的能量）。实测 loud100：草 -10.9、土 -15.8、石 -18.3、
 * 沙 -9.5、木 -12.2、水 -13.4。这里补回约三分之二的差，留下一点各自的性格：换了地面，不该忽然响一截。
 */
const STEP_TRIM: Record<string, number> = { grass: -1.6, earth: 1.6, rock: 3.2, sand: -2.5, wood: 0.8, water: 0 }

/** 对外的名字（给界面、流程用）→ 内部的声音与电平 */
const NAMED: Record<string, [sound: string, level: number]> = {
  'ui.tick': ['ui.tick', SFX.uiTick],
  'ui.confirm': ['ui.confirm', SFX.uiConfirm],
  'ui.back': ['ui.back', SFX.uiTick + 2],
  'ui.paper': ['ui.paper', SFX.uiPaper],
  'ui.open': ['scroll.open', SFX.scroll],
  'ui.close': ['scroll.close', SFX.scroll],
  seal: ['seal', SFX.seal],
  brush: ['brush', SFX.brush],
  'ink.drop': ['ink.drop', SFX.uiConfirm],
  stone: ['tick.stone', SFX.stone],
  chime: ['chime', SFX.chime],
  harmonic: ['harmonic', SFX.harmonic],
  // 孤舟、濠梁（game/boat.ts、env/fx/school.ts；声音见 synth/boatfx.ts）
  'boat.pole': ['boat.pole', SFX.splashSmall - 2],
  'boat.lap': ['boat.lap', SFX.swim - 4],
  'boat.creak': ['boat.creak', SFX.cloth + 5],
  'paper.flap': ['paper.flap', SFX.umbrellaOpen - 3],
  'water.kiss': ['water.kiss', SFX.uiConfirm - 5],
  // 鸣石（game/stones.ts）：落在石峰顶上，石峰响一声。由 Sfx.qing() 专门处理（按 pitch 取音、五色配五音），不走 fire()
  qing: ['qing', SFX.chime + 5],
  'qing.crack': ['qing', SFX.chime + 5],
  'qing.ting': ['qing', SFX.chime + 4],
  // ── 录音的物件声：小铃、磬（铜钵）、木鱼。给世界里的东西用：play('bowl', { pos }) ──
  'bell.small': ['bell.small', SFX.bellSmall],
  bowl: ['bowl', SFX.bowl],
  muyu: ['muyu', SFX.muyu],
}

/**
 * 鸣石的五色配五音：F 宫五声上每一级对应一种颜料（与晕色的音一致：赭石·宫 F、石绿·角 A、朱砂·徵 C、石青·羽 D；
 * 泥金配商 G——金声）。还没得到那种颜料，那一级的石头只响泛音。键是比 F 高几个半音。
 */
const QING_PIGMENT: Record<number, PigmentId> = { 0: 'ochre', 2: 'gold', 4: 'green', 7: 'red', 9: 'blue' }
/** 鸣石 pitch 的基准：pitch 是对 C4（midi 60）的频率倍率 */
const QING_REF_MIDI = 60

export const PLAY_NAMES: readonly string[] = Object.keys(NAMED)

export class Sfx {
  private mx: Mixer
  private bank: Bank
  private rnd: Rng
  private sounds = new Map<string, Sound>()
  private scene: Scene | null = null
  private climbSide = 0
  private breathPhase = 0
  private breathTimer = 0
  /** 力竭之后还要喘几口 */
  private recover = 0
  /** 模拟时钟（秒）与最近一次收到 player:step 事件的时刻 */
  private clock = 0
  private lastStepEvent = -1e9
  /** 自己数步子时，离下一步还差多少米 */
  private strideLeft = 0.4
  /** 离开地面的时刻（模拟时钟；-1 = 在地上）与离开地面多久了 */
  private airStart = -1
  private sinceGround = 0

  constructor(mx: Mixer, bank: Bank, rnd: Rng) {
    this.mx = mx
    this.bank = bank
    this.rnd = rnd
    for (const [name, n] of FOLEY) this.add(name, n, (v) => ({ kind: 'foley', name, v }))
    // 冲刺的脚步是另一组缓冲（更重、更亮）
    for (const surf of ['grass', 'earth', 'rock', 'sand', 'wood']) {
      this.add(`step.${surf}.sprint`, 6, (v) => ({ kind: 'foley', name: `step.${surf}`, v, p: 1 }))
    }
    // 落地时身体的重量：轻、中、重三档
    this.add('land.body.0', 3, (v) => ({ kind: 'foley', name: 'land.body', v, p: 0.15 }), 0.08)
    this.add('land.body.1', 3, (v) => ({ kind: 'foley', name: 'land.body', v, p: 0.55 }), 0.08)
    this.add('land.body.2', 3, (v) => ({ kind: 'foley', name: 'land.body', v, p: 0.95 }), 0.08)
    // 编钟与泛音：五声音阶上的几个音
    this.add('chime', 5, (v) => ({ kind: 'chime', midi: [74, 77, 79, 81, 84][v], vel: 0.6, seed: 31 + v }), 0.05)
    this.add('harmonic', 5, (v) => ({ kind: 'guqin', art: 'harm', midi: [72, 74, 77, 79, 81][v], vel: 0.6, seed: 61 + v }), 0.05)
    // 船：篙、拍水、吱呀、伞面兜风；鱼亲水面（五声音阶上的五个音）
    this.add('boat.pole', 4, (v) => ({ kind: 'boatfx', name: 'pole', v }), 0.3)
    this.add('boat.lap', 4, (v) => ({ kind: 'boatfx', name: 'lap', v }), 0.25)
    this.add('boat.creak', 3, (v) => ({ kind: 'boatfx', name: 'creak', v }), 0.8)
    this.add('paper.flap', 3, (v) => ({ kind: 'boatfx', name: 'flap', v }), 0.6)
    this.add('water.kiss', 5, (v) => ({ kind: 'boatfx', name: 'kiss', v }), 0.15)
    // 打斗（synth/combat.ts）：每种几个变体；命中分两层各自取变体
    for (const [name, n, gap] of COMBAT_SFX) this.add(`cb.${name}`, n, (v) => ({ kind: 'combat', name, v }), gap)
    this.add('cb.hit.body.heavy', 3, (v) => ({ kind: 'combat', name: 'hit.body', v, p: 1 }), 0.03)
    this.add('cb.hit.ink.heavy', 3, (v) => ({ kind: 'combat', name: 'hit.ink', v, p: 1 }), 0.03)
    this.add('cb.guard.break', 2, (v) => ({ kind: 'combat', name: 'guard', v, p: 1 }), 0.2)
    this.add('cb.swing.heavy', 3, (v) => ({ kind: 'combat', name: 'swing', v, p: 1 }), 0.05)
    for (const name of ['step.grass', 'step.earth', 'step.rock', 'step.sand', 'step.wood', 'step.water', 'climb.hand', 'climb.foot', 'swim.stroke']) {
      this.sounds.get(name)!.gap = 0.055
    }
    // 这些不该连着响：滑坡的开头、身体落地、伞
    this.sounds.get('slide.grit')!.gap = 0.6
    for (const k of ['land.body.0', 'land.body.1', 'land.body.2', 'land.ink']) this.sounds.get(k)!.gap = 0.2
    this.sounds.get('umbrella.open')!.gap = 0.25
    this.sounds.get('umbrella.close')!.gap = 0.25

    // ── 录音：好了就用录音；还没载入、或者载入失败，就用上面合成的 ──
    const R = REC_SFX
    const rec = (name: string, r: Rec) => {
      const s = this.sounds.get(name)
      if (s) s.rec = r
      else this.sounds.set(name, { variants: [], last: -1, gap: 0.05, lastAt: -1, rec: r, recLast: -1 })
    }
    for (const surf of ['grass', 'earth', 'sand', 'wood', 'rock', 'water'] as const) {
      const blend = surf === 'rock' ? R.rockBlend : undefined
      rec(`step.${surf}`, { file: 'foley', slice: `step.${surf}`, trim: R.step[surf], rate: [0.93, 1.07], blend })
      if (surf !== 'water') rec(`step.${surf}.sprint`, { file: 'foley', slice: `step.${surf}`, trim: R.step[surf] + R.sprint, rate: [1.04, 1.13], blend })
    }
    rec('cloth', { file: 'foley', slice: 'cloth', trim: R.cloth, rate: [0.92, 1.1] })
    rec('jump', { file: 'foley', slice: 'cloth', trim: R.jump, rate: [1.02, 1.15] })
    rec('splash.small', { file: 'foley', slice: 'splash.small', trim: R.splashSmall })
    rec('splash.big', { file: 'foley', slice: 'splash.big', trim: R.splashBig, rate: [0.94, 1.02] })
    rec('water.exit', { file: 'foley', slice: 'water.exit', trim: R.waterExit })
    rec('scroll.open', { file: 'paper', slice: 'scroll.open', trim: R.scrollOpen, rate: [0.97, 1.03] })
    rec('scroll.close', { file: 'paper', slice: 'scroll.close', trim: R.scrollClose, rate: [0.97, 1.03] })
    rec('chime', { file: 'bells', slice: 'chime', trim: R.chime, rate: [0.995, 1.005] })
    // 只有录音的：落地（草、木板；没有录音时 land() 自己改用合成的身体落地）
    rec('land.grass', { file: 'foley', slice: 'land.grass', trim: R.landGrass, rate: [0.9, 1.06] })
    rec('land.wood', { file: 'foley', slice: 'land.wood', trim: R.landWood, rate: [0.92, 1.05] })
    // 小铃、磬、木鱼：录音没好（第一次用时才载入）就借一个相近的合成声音——编钟、泛音、石子
    const borrow = (name: string, from: string, gap: number) =>
      this.sounds.set(name, { variants: this.sounds.get(from)!.variants, last: -1, gap, lastAt: -1, recLast: -1, alias: true })
    borrow('bell.small', 'chime', 0.08)
    borrow('bowl', 'harmonic', 0.4)
    borrow('muyu', 'tick.stone', 0.08)
    rec('bell.small', { file: 'bells', slice: 'bell.small', trim: R.bellSmall, rate: [0.99, 1.01] })
    rec('bowl', { file: 'bells', slice: 'bowl', trim: R.bowl, rate: [0.995, 1.005] })
    rec('muyu', { file: 'bells', slice: 'muyu', trim: R.muyu, rate: [0.97, 1.03] })
    // 雨后湿地上脚下的一层水声：用烂泥里的两步（step.water 的第 5、6 个切片），合成的退路与涉水相同
    this.sounds.set('step.wet', { variants: this.sounds.get('step.water')!.variants, last: -1, gap: 0.055, lastAt: -1, recLast: -1, alias: true })
    rec('step.wet', { file: 'foley', slice: 'step.water', trim: R.stepWet, rate: [0.95, 1.12], only: [4, 5] })
    for (const k of ['land.grass', 'land.wood']) this.sounds.get(k)!.gap = 0.2
  }

  private add(name: string, n: number, spec: (v: number) => Spec, gap = 0.03): void {
    const variants: Handle[] = []
    for (let v = 0; v < n; v++) variants.push(this.bank.handle(spec(v)))
    this.sounds.set(name, { variants, last: -1, gap, lastAt: -1, recLast: -1 })
  }

  /** 这个名字此刻会不会用录音（测试、调试用） */
  usesRecording(name: string): boolean {
    const r = this.sounds.get(name)?.rec
    return !!r && samples.ready(r.file)
  }


  /** 把全部音效排进合成队列（解锁时调用一次；总共一两百个很短的缓冲） */
  prewarm(): void {
    for (const s of this.sounds.values()) if (!s.alias) for (const h of s.variants) this.bank.request(h)
    // 录音的精灵：脚步、纸在开场就载入了（index.ts）。钟铃（解码后 8 MB）眼下没有常用的地方，
    // 第一次 play('bowl') 之类时才取，那一次先借合成的声音
  }

  has(name: string): boolean {
    return this.sounds.has(name)
  }

  /** 全部音效的名字与各变体的规格（实验台用：逐个渲染出来量） */
  catalog(): Record<string, Spec[]> {
    const out: Record<string, Spec[]> = {}
    for (const [name, s] of this.sounds) if (!s.alias && s.variants.length) out[name] = s.variants.map((h) => h.spec)
    return out
  }

  /**
   * 播一个内部名字。level 是峰值电平（dB）。返回是否真的发声了。
   * 还没合成好、间隔太近、池满且优先级不够时都会安静地跳过。
   */
  fire(name: string, level: number, o: OneShot = {}): boolean {
    const s = this.sounds.get(name)
    if (!s) return false
    const now = this.mx.now
    const when = now + (o.delay ?? 0)
    if (when - s.lastAt < s.gap) return false
    // 录音：随机取一个切片（不连着取同一个），音量、速率各浮动一点——六个变体轮着来也不像机关枪
    const rec = s.rec
    const recBuf = rec ? samples.get(rec.file) : null
    if (rec && recBuf) {
      const all = samples.slices(rec.file, rec.slice)
      const list = rec.only ? rec.only.map((i) => all[i]).filter(Boolean) : all
      if (list.length) {
        const v = this.pick(list.length, s.recLast)
        const [r0, r1] = rec.rate ?? [0.96, 1.04]
        const ok = this.mx.play(o.bus ?? 'sfx', recBuf, {
          gain: dB(level + rec.trim + (rec.blend ?? 0) + lerp(-2, 2, this.rnd())) * SLICE_REF * (o.volume ?? 1),
          pan: o.pan ?? 0,
          rate: (o.rate ?? 1) * lerp(r0, r1, this.rnd()),
          send: o.send ?? 0,
          prio: o.prio ?? 1,
          when,
          offset: list[v][0],
          dur: list[v][1],
        })
        if (ok) {
          s.recLast = v
          if (rec.blend === undefined) s.lastAt = when
        }
        if (rec.blend === undefined) return ok
      }
    }
    if (!s.variants.length) return false
    // 随机取变体，但不连着取同一个
    const v = this.pick(s.variants.length, s.last)
    const buf = this.bank.get(s.variants[v])
    if (!buf) return false
    s.last = v
    s.lastAt = when
    return this.mx.play(o.bus ?? 'sfx', buf, {
      gain: dB(level + (o.synthTrim ?? 0) + lerp(-1.5, 1.5, this.rnd())) * (o.volume ?? 1),
      pan: o.pan ?? 0,
      rate: (o.rate ?? 1) * lerp(0.96, 1.04, this.rnd()),
      send: o.send ?? 0,
      prio: o.prio ?? 1,
      when,
    })
  }

  /** 随机取 0..n-1，不与上一次相同 */
  private pick(n: number, last: number): number {
    let v = Math.floor(this.rnd() * n)
    if (v === last && n > 1) v = (v + 1 + Math.floor(this.rnd() * (n - 1))) % n
    return v
  }

  /** 对外的 play(name)：不认识的名字安静地忽略 */
  playNamed(name: string, opts?: { volume?: number; pos?: { x: number; y: number; z: number }; pitch?: number }): boolean {
    if (name === 'qing' || name === 'qing.crack' || name === 'qing.ting') return this.qing(name, opts)
    let entry: [string, number] | undefined = NAMED[name]
    // 也允许直接用内部名字（调试、试听）
    if (!entry && this.sounds.has(name)) entry = [name, -20]
    if (!entry) return false
    let pan = 0
    let volume = clamp(opts?.volume ?? 1, 0, 2)
    const p = opts?.pos
    if (p && this.scene) {
      pan = this.mx.panOf(this.scene, p.x, p.z)
      volume *= this.mx.distGain(this.scene, p.x, p.y, p.z)
    }
    // 带位置的是世界里的声音（走音效母线，暂停时一起淡出）；不带位置的是界面的声音（走界面母线，暂停菜单里也响）
    const bus = p ? 'sfx' : 'ui'
    const send = name === 'chime' || name === 'harmonic' ? 0.3 : 0
    return this.fire(entry[0], entry[1], { volume, pan, rate: clamp(Number.isFinite(opts?.pitch) ? opts!.pitch! : 1, 0.5, 2), prio: 2, send, bus })
  }

  /** 鸣石：每个音（名字 + 音高）上一次响的时刻 */
  private qingAt = new Map<string, number>()

  /**
   * 鸣石：敲一块石头。pitch 是对 C4 的频率倍率：取到最近的半音（石峰的音都在 F 宫五声上，缓冲正好合成在音上），
   * 零头用回放速度补；不加随机的音高浮动——一句旋律不能走音。
   * 这一级的颜料还没得到：只响泛音（thin：高八度、薄、短），也轻一些。
   * volume 为 0：不出声，只把这块石头的声音排进合成（走近石林时先备好，落下去那一刻才不会没声）。
   * 缓冲是临时的（LRU）：离开石林久了被挤掉，下次走近再备。
   */
  private qing(name: string, opts?: { volume?: number; pos?: { x: number; y: number; z: number }; pitch?: number }): boolean {
    const voice = name === 'qing.crack' ? 'crack' : name === 'qing.ting' ? 'ting' : 'stone'
    const pr = Number(opts?.pitch)
    const ratio = Number.isFinite(pr) && pr > 0 ? clamp(pr, 0.25, 4) : 1
    const mf = QING_REF_MIDI + 12 * Math.log2(ratio)
    const midi = Math.round(mf)
    const pig = QING_PIGMENT[(((midi - 65) % 12) + 12) % 12]
    const bit = pig ? 1 << PIGMENT_ORDER.indexOf(pig) : 0
    const spec = (thin: boolean): Spec => ({ kind: 'qing', midi, vel: 0.8, voice, ...(thin ? { thin } : {}), seed: 900 + midi })
    const vIn = opts?.volume
    if (vIn === 0) {
      // 只备好：不知道有哪些颜料时两样都备
      const s = this.scene
      if (!s || !bit || !(s.pigments & bit)) this.bank.request(this.bank.handle(spec(true), false))
      if (!s || !bit || s.pigments & bit) this.bank.request(this.bank.handle(spec(false), false))
      return false
    }
    const thin = !!bit && !!this.scene && !(this.scene.pigments & bit)
    const key = name + midi
    const now = this.mx.now
    if (now - (this.qingAt.get(key) ?? -1e9) < 0.12) return false
    const buf = this.bank.get(this.bank.handle(spec(thin), false))
    if (!buf) return false
    this.qingAt.set(key, now)
    let volume = Number.isFinite(vIn) ? clamp(vIn as number, 0, 2) : 1
    let pan = 0
    const p = opts?.pos
    if (p && this.scene && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
      pan = this.mx.panOf(this.scene, p.x, p.z)
      volume *= this.mx.distGain(this.scene, p.x, p.y, p.z)
    }
    return this.mx.play(p ? 'sfx' : 'ui', buf, {
      gain: dB(NAMED[name][1] + (thin ? -4 : 0)) * volume,
      pan,
      rate: Math.pow(2, (mf - midi) / 12),
      // 石声送进山谷：敲下去，整个石林都应一声
      send: thin ? 0.25 : 0.4,
      prio: 3,
      when: now,
    })
  }

  // ───────────────────────────── 打斗 ─────────────────────────────

  /** 打斗的一个声音（名字不带 cb. 前缀）。pos 给了就按远近、左右摆 */
  combat(name: string, level: number, pos?: { x: number; y?: number; z: number }, o: OneShot = {}): boolean {
    let volume = o.volume ?? 1
    let pan = o.pan ?? 0
    if (pos && this.scene && Number.isFinite(pos.x + pos.z)) {
      pan = this.mx.panOf(this.scene, pos.x, pos.z)
      const y = Number.isFinite(pos.y) ? (pos.y as number) : this.scene.py
      volume *= this.mx.distGain(this.scene, pos.x, y, pos.z)
    }
    return this.fire(`cb.${name}`, level, { prio: 2, ...o, volume, pan })
  }

  /**
   * 磬：接、挡、扇、让、坠、点化各有一个音（QING_OF），与鸣石同一套声音、同一个 F 宫五声。
   * 打斗里的磬轻、短（ting），不送进山谷太多；还没备好就不响（prewarmCombat 先备）。
   * 缓冲记在 'combat' 名下（synth/combat.ts 转给 renderQing）：鸣石的十三块磬在库里还是十三块。
   */
  combatQing(midi: number, level: number, pos?: { x: number; z: number }, voice: 'stone' | 'ting' = 'ting'): boolean {
    const key = 'cbq' + midi
    const now = this.mx.now
    if (now - (this.qingAt.get(key) ?? -1e9) < 0.09) return false
    const buf = this.bank.get(this.bank.handle({ kind: 'combat', name: 'qing', v: 0, midi, voice }, false))
    if (!buf) return false
    this.qingAt.set(key, now)
    const pan = pos && this.scene ? this.mx.panOf(this.scene, pos.x, pos.z) : 0
    return this.mx.play('sfx', buf, { gain: dB(level), pan, send: 0.22, prio: 3, when: now })
  }

  /** 打斗的磬排进合成（打斗的音效本身在 prewarm 里已经排过） */
  prewarmCombat(): void {
    for (const midi of Object.values(QING_OF)) for (const voice of ['ting', 'stone'] as const) this.bank.request(this.bank.handle({ kind: 'combat', name: 'qing', v: 0, midi, voice }, false))
  }

  private panAt(pos: { x: number; z: number } | undefined): number {
    return pos && this.scene ? this.mx.panOf(this.scene, pos.x, pos.z) : 0
  }

  // ───────────────────────────── 事件 ─────────────────────────────

  /** player:step 事件 */
  step(pos: { x: number; z: number }, surface: SurfaceKind, sprint: boolean): void {
    this.lastStepEvent = this.clock
    this.footfall(pos, surface, sprint)
  }

  private footfall(pos: { x: number; z: number }, surface: SurfaceKind, sprint: boolean): void {
    const s = this.scene
    const pan = this.panAt(pos)
    if (s?.move === 'climb' || s?.move === 'mantle') {
      // 攀爬：手、脚交替
      this.climbSide ^= 1
      this.fire(this.climbSide ? 'climb.hand' : 'climb.foot', SFX.stepClimb, { pan })
      if (this.rnd() < 0.35) this.fire('cloth', SFX.cloth, { pan, delay: 0.08 })
      return
    }
    if (s?.move === 'swim') {
      this.fire('swim.stroke', SFX.swim, { pan })
      return
    }
    const wading = surface === 'water' || (s ? s.waterDepth > 0.05 : false)
    if (wading) {
      this.fire('step.water', (sprint ? SFX.stepSprint : SFX.step) + 1, { pan })
    } else {
      const synthTrim = STEP_TRIM[surface] ?? 0
      this.fire(sprint ? `step.${surface}.sprint` : `step.${surface}`, sprint ? SFX.stepSprint : SFX.step, { pan, synthTrim })
      // 雨后的地面：脚下带一层水声（踩进湿土、积水），雨越久越明显——大雨里也听得见自己的脚步
      if (s && s.wetness > 0.3 && surface !== 'wood') this.fire('step.wet', SFX.step - 7 + 5 * s.wetness, { pan, rate: 1.2 })
    }
    // 衣袂在两步之间摆一下，走得越快越明显
    const speed = s ? s.speed : 4
    this.fire('cloth', SFX.cloth + (sprint ? 5 : 0) + clamp((speed - 4) * 0.8, -3, 3), { pan, delay: sprint ? 0.09 : 0.14, prio: 0 })
  }

  jump(pos: { x: number; z: number }): void {
    this.fire('jump', SFX.jump, { pan: this.panAt(pos) })
  }

  land(pos: { x: number; z: number }, speed: number, surface: SurfaceKind): void {
    // 走在起伏的地上，动作模块可能每隔几帧就“离地—落地”一次：那不是落地，脚步照常会响。
    // 只有真的在空中待过一会儿、或者落得够快，才出落地的声音
    const air = this.airStart >= 0 ? this.clock - this.airStart : 1
    this.airStart = -1
    if (speed < 3.5 && air < 0.3) return
    const pan = this.panAt(pos)
    const k = smoothstep(3, 16, speed)
    const wet = surface === 'water' || (this.scene ? this.scene.waterDepth > 0.05 : false)
    this.fire(wet ? 'step.water' : `step.${surface}`, lerp(SFX.landLight, SFX.landHeavy - 3, k), { pan, prio: 2, synthTrim: wet ? 0 : STEP_TRIM[surface] ?? 0 })
    // 身体落地：草、土、沙上与木板上用录音（越重越慢、越低），石头上、水里用合成的
    const body = lerp(SFX.landLight - 5, SFX.landHeavy, k)
    const recLand = wet ? null : surface === 'wood' ? 'land.wood' : surface === 'grass' || surface === 'earth' || surface === 'sand' ? 'land.grass' : null
    if (!(recLand && this.fire(recLand, body, { pan, prio: 2, send: SEND.land * k, rate: lerp(1.04, 0.86, k) }))) {
      this.fire(`land.body.${k < 0.3 ? 0 : k < 0.7 ? 1 : 2}`, body, { pan, prio: 2, send: SEND.land * k })
    }
    // 摔得很重：一团墨
    if (speed > 17) this.fire('land.ink', SFX.landInk, { pan, prio: 3, send: SEND.land })
  }

  state(from: string, to: string): void {
    if (to === 'air' && (from === 'ground' || from === 'slide' || from === 'mantle')) this.airStart = this.clock
    if (to === 'slide') this.fire('slide.grit', SFX.slideGrit)
    if (to === 'mantle') {
      // 翻上崖顶：两手一撑，衣服拖过岩沿
      this.fire('climb.grab', SFX.grab - 3)
      this.fire('cloth', SFX.cloth + 7, { delay: 0.12 })
    }
    if (from === 'climb' && to === 'air') this.fire('cloth', SFX.cloth + 5)
  }

  exhausted(): void {
    const s = this.scene
    if (s?.move === 'climb') this.fire('climb.slip', SFX.slip, { prio: 3 })
    else this.fire('breath.out', SFX.breath + 5, { prio: 2 })
    this.recover = 5
    this.breathPhase = 0
    this.breathTimer = 0.35
  }

  grab(pos: { x: number; z: number }): void {
    this.fire('climb.grab', SFX.grab, { pan: this.panAt(pos), prio: 2 })
  }

  leap(pos: { x: number; z: number }): void {
    this.fire('climb.leap', SFX.leap, { pan: this.panAt(pos), prio: 2 })
  }

  umbrella(open: boolean): void {
    if (open) this.fire('umbrella.open', SFX.umbrellaOpen, { prio: 3, send: SEND.umbrella })
    else this.fire('umbrella.close', SFX.umbrellaClose, { prio: 2 })
  }

  waterEnter(pos: { x: number; z: number }, speed: number): void {
    const pan = this.panAt(pos)
    if (speed < 5) this.fire('splash.small', SFX.splashSmall + clamp(speed - 2, -3, 3), { pan, prio: 2 })
    else this.fire('splash.big', SFX.splashBig + clamp((speed - 12) * 0.4, -4, 2), { pan, prio: 3, send: SEND.splash })
  }

  waterExit(pos: { x: number; z: number }): void {
    this.fire('water.exit', SFX.waterExit, { pan: this.panAt(pos) })
  }

  promptTick(): void {
    this.fire('tick.stone', SFX.stone, { prio: 2 })
  }

  map(open: boolean): void {
    this.fire(open ? 'scroll.open' : 'scroll.close', SFX.scroll, { prio: 2 })
  }

  respawn(): void {
    // 被轻轻放回岸上：画师补了一笔
    this.fire('brush', SFX.respawn, { prio: 2 })
  }

  // ───────────────────────────── 每帧 ─────────────────────────────

  update(dt: number, s: Scene): void {
    this.scene = s
    this.clock += dt
    this.sinceGround = s.grounded ? 0 : this.sinceGround + dt
    this.selfStep(dt, s)
    // 气力见底时的喘息：一吸一呼，越没力气越急越重；力竭之后再喘几口才平复
    const exerting = s.move === 'climb' || s.move === 'swim' || (s.sprinting && s.move === 'ground')
    const low = exerting && s.stamina < 0.35
    if (low || this.recover > 0) {
      const k = low ? 1 - s.stamina / 0.35 : clamp(this.recover / 5, 0, 1) * 0.8
      this.breathTimer -= dt
      if (this.breathTimer <= 0) {
        const period = lerp(1.7, 0.9, k)
        const inhale = this.breathPhase === 0
        this.fire(inhale ? 'breath.in' : 'breath.out', SFX.breath + lerp(-7, 3, k), { prio: 1 })
        this.breathPhase ^= 1
        this.breathTimer = period * (inhale ? 0.45 : 0.55)
        if (!low) this.recover -= 1
      }
    } else {
      this.breathPhase = 0
      this.breathTimer = 0
    }
  }

  /**
   * 后备的步子：动作模块要是不发 player:step（或某种动作下不发），就自己按走过的路数步子。
   * 一旦收到真的事件，三秒之内不再自己数——两边不会叠在一起。
   * 步幅按主角的速度（player/state.ts）定：走 5.2 米/秒约每秒 3.3 步（一步 1.58 米），冲刺 8.4 米/秒约 3.9 步（2.15 米）；
   * 攀爬每 0.55 米一次手或脚；游泳每 1.9 米划一下。
   */
  private selfStep(dt: number, s: Scene): void {
    if (this.clock - this.lastStepEvent < 3 || !s.control) {
      this.strideLeft = 0.4
      return
    }
    let dist = 0
    let stride = 0
    // 在地上：也算上刚离地一小会儿的（下坡时动作模块的“着地”会一闪一闪）
    const onGround = (s.move === 'ground' || s.move === 'air') && this.sinceGround < 0.3
    if (onGround && s.speed > 0.6) {
      dist = s.speed * dt
      stride = s.sprinting ? 2.15 : clamp(lerp(1.1, 1.58, (s.speed - 1.5) / 3.7), 1.1, 1.75)
    } else if (s.move === 'climb') {
      dist = Math.hypot(s.vx, s.vy, s.vz) * dt
      stride = 0.55
    } else if (s.move === 'swim') {
      dist = Math.max(s.speed, 0.8) * dt
      stride = 1.9
    } else {
      this.strideLeft = Math.min(this.strideLeft, 0.4)
      return
    }
    this.strideLeft -= dist
    if (this.strideLeft <= 0) {
      this.strideLeft += stride * lerp(0.94, 1.06, this.rnd())
      this.footfall({ x: s.px, z: s.pz }, s.surface, s.sprinting)
    }
  }
}
