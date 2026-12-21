// 声音引擎：把调音台、缓冲库和四个声部（环境、音效、音乐、晕色）装在一起。
//
// 它只认两样东西：一个 BaseAudioContext，和每帧喂进来的一份 Scene 快照（见 scene.ts）。
// 所以同一个引擎既能接在真游戏上（index.ts：AudioContext + Worker 合成 + 从 Game 读场景），
// 也能在 OfflineAudioContext 里由脚本喂假场景、整段渲染出来量（lab.ts）。

import type { GameEvents, PigmentId } from '../core/types'
import { PIGMENTS } from '../core/types'
import { Ambience } from './ambience'
import { CombatMusic } from './combat-music'
import { Bank, type BankMode } from './bank'
import { DUCK, SFX, dB } from './levels'
import { Mixer, VOICE_CAP } from './mixer'
import { Music, type CueKind, type Mode } from './music'
import { createScene, type Scene } from './scene'
import { samples } from './samples'
import { PLAY_NAMES, QING_OF, Sfx } from './sfx'
import { makeRng } from './synth/dsp'
import { Wash } from './wash'

export interface EngineStats {
  /** 音频时钟 */
  time: number
  voices: number
  voiceCap: number
  /** 固定节点数：建好之后不该再变 */
  staticNodes: number
  /** 环境“床”里正在循环的音源数 */
  beds: number
  /** 累计建过的一次性音源数、被顶替数、因池满而放弃数 */
  created: number
  stolen: number
  dropped: number
  bank: ReturnType<Bank['stats']>
  /** 录音素材：解码后常驻的字节数、最高水位、各文件的状态 */
  samples: ReturnType<(typeof samples)['stats']>
  /** 正在循环的录音床 */
  recordedBeds: string[]
  music: { cues: number; busy: boolean; last: Music['lastCue'] }
  washActive: boolean
  paused: boolean
}

/** 事件里的数可能是 NaN（别的模块算坏了）：当 0 处理，别让它流进 AudioParam */
const fin = (v: number): number => (Number.isFinite(v) ? v : 0)
/** 事件里的位置：坏的当没给 */
const pos3 = (p: { x: number; y: number; z: number } | undefined | null): { x: number; y: number; z: number } | undefined =>
  p && Number.isFinite(p.x + p.y + p.z) ? p : undefined

/** 打斗声音的电平（dB，峰值；同 levels.ts 的 SFX 一个尺度） */
const CB = {
  hitBody: -15,
  hitInk: -20,
  hitPlayer: -13, // -16 → -13，一群里挨了一下要听得出来
  guard: -15,
  parry: -14,
  dodge: -24,
  shan: -20,
  swing: -22,
  plunge: -13,
  gurgle: -19,
  slap: -16,
  drum: -16,
  ban: -16,
  qing: -20,
}

export class Engine {
  readonly mx: Mixer
  readonly bank: Bank
  readonly sfx: Sfx
  readonly amb: Ambience
  readonly music: Music
  readonly wash: Wash
  /** 打斗的音乐（板式） */
  readonly combat: CombatMusic
  /** 最近一帧的场景（事件处理时要用：声像、离地高度……） */
  scene: Scene = createScene()
  /** 各种“只该响一次”的动作上一次响的时刻（音频时钟），见 once() */
  private onceAt = new Map<string, number>()
  private wasExhausted = false

  constructor(ctx: BaseAudioContext, opts: { mode: BankMode; seed: number }) {
    this.mx = new Mixer(ctx)
    this.bank = new Bank(ctx, opts.mode)
    // 各声部各用一条随机数流：互不牵连，同一个种子下每一部分都可复现
    const seed = (opts.seed | 0) * 7919
    // 录音：一次性的声音按这个上下文的采样率解码（免得回放时再重采样）
    samples.setOneShotRate(ctx.sampleRate)
    const offline = opts.mode === 'sync'
    this.sfx = new Sfx(this.mx, this.bank, makeRng(seed + 11))
    this.amb = new Ambience(this.mx, this.bank, makeRng(seed + 23), { keep: offline })
    // 离线渲染（录视频、实验台）：渲染一开始就不能再等网络，所以全部录音先载入、一直留着。
    // pilot.js 与 lab.ts 渲染前都 await mx.calibrated，挂在那上面就够了
    if (offline) this.mx.hold(samples.loadAll())
    this.music = new Music(this.mx, this.bank, makeRng(seed + 37))
    this.wash = new Wash(this.mx, this.bank)
    this.combat = new CombatMusic(this.mx, this.bank, this.sfx, this.music, makeRng(seed + 53))

    // 两个混响的脉冲响应：最先合成（没有它们，琴箫就是干的）
    for (const name of ['room', 'valley'] as const) {
      const h = this.bank.handle({ kind: 'ir', name })
      this.bank.whenReady([h], () => {
        if (h.buffer) this.mx.setIr(name, h.buffer)
      })
    }
  }

  /** 把一定会用到的素材排进合成队列。次序即先后：先是一开口就要用的，再是偶尔才用的。 */
  prewarm(): void {
    this.amb.prewarm()
    this.sfx.prewarm()
    this.combat.prewarm()
    this.wash.prewarm()
    this.amb.prewarmRest()
  }

  update(dt: number, s: Scene): void {
    this.scene = s
    // 后备：力竭的事件没人发，就看状态的上升沿
    if (s.exhausted && !this.wasExhausted) this.once('exhausted', () => this.sfx.exhausted())
    this.wasExhausted = s.exhausted
    this.bank.pump()
    this.mx.setEdge(s.edge)
    this.sfx.update(dt, s)
    this.amb.update(dt, s)
    this.wash.update()
    this.music.update(dt, s, this.wash.active)
    this.combat.update(dt)
    // 让路：晕色时环境退得多一些，音乐响时退一点——床给前景腾出地方，而不是前景去盖过床
    const duck = this.wash.active ? DUCK.ambUnderWash : this.music.busy ? DUCK.ambUnderMusic : 0
    this.mx.ramp(this.mx.ambDuck.gain, dB(duck), duck < 0 ? 1.2 : 2.5)
  }

  /** 游戏事件 → 声音。任何事件都不该抛异常；不认识的事件安静地忽略。 */
  emit<K extends keyof GameEvents>(name: K, payload: GameEvents[K]): void {
    const h = this.handlers[name] as ((e: GameEvents[K]) => void) | undefined
    if (h) h(payload)
  }

  /**
   * 同一个动作可能从两条路来：专门的事件（glide:open……），和 player:state 的切换（动作模块没发专门事件时的后备）。
   * 两条路在同一帧里先后到，这里按音频时钟挡掉 0.35 秒之内的第二次——两边都发也只响一声。
   */
  private once(key: string, fn: () => void, gap = 0.35): void {
    const now = this.mx.now
    if (now - (this.onceAt.get(key) ?? -1e9) < gap) return
    this.onceAt.set(key, now)
    fn()
  }

  private glide(open: boolean): void {
    this.once(open ? 'glide.open' : 'glide.close', () => {
      this.sfx.umbrella(open)
      if (open) this.music.onGlideOpen(this.scene.clearance)
    })
  }

  private here(): { x: number; z: number } {
    return { x: this.scene.px, z: this.scene.pz }
  }

  private handlers: { [K in keyof GameEvents]?: (e: GameEvents[K]) => void } = {
    'player:jump': (e) => this.sfx.jump(e.pos),
    'player:land': (e) => this.sfx.land(e.pos, fin(e.speed), e.surface),
    'player:step': (e) => this.sfx.step(e.pos, e.surface, e.sprint),
    'player:state': (e) => {
      this.sfx.state(e.from, e.to)
      // 后备：从状态切换里补出伞、抓岩、入水出水（专门的事件若也来了，once() 只让它响一次）
      const s = this.scene
      if (e.to === 'glide' && e.from !== 'glide') this.glide(true)
      if (e.from === 'glide' && e.to !== 'glide') this.glide(false)
      if (e.to === 'climb' && e.from !== 'climb' && e.from !== 'mantle') this.once('grab', () => this.sfx.grab(this.here()))
      if (e.to === 'swim' && e.from !== 'swim') {
        const v = Math.hypot(s.vx, s.vy, s.vz)
        this.once('water.enter', () => this.sfx.waterEnter(this.here(), v), 0.6)
      }
      if (e.from === 'swim' && (e.to === 'ground' || e.to === 'climb')) this.once('water.exit', () => this.sfx.waterExit(this.here()), 0.6)
    },
    'player:exhausted': () => this.once('exhausted', () => this.sfx.exhausted()),
    'player:respawn': () => this.sfx.respawn(),
    'climb:grab': (e) => this.once('grab', () => this.sfx.grab(e.pos), 0.12),
    'climb:leap': (e) => this.sfx.leap(e.pos),
    'glide:open': () => this.glide(true),
    'glide:close': () => this.glide(false),
    'water:enter': (e) => this.once('water.enter', () => this.sfx.waterEnter(e.pos, fin(e.speed)), 0.6),
    'water:exit': (e) => this.once('water.exit', () => this.sfx.waterExit(e.pos), 0.6),
    'pigment:near': (e) => {
      if (!e.id || !PIGMENTS[e.id]) return
      this.sfx.promptTick()
      // 走到矿点跟前就开始合成这种颜色的晕色素材：按下“研色”时多半已经好了
      this.wash.prepare(e.id)
    },
    'pigment:found': (e) => {
      if (PIGMENTS[e.id]) this.wash.start(e.id)
    },
    'pigment:bloomed': (e) => {
      if (PIGMENTS[e.id]) this.music.onBloomed(e.id)
    },
    'landmark:discover': (e) => {
      // 认出一处地方：一粒泛音。随后（若是亭、屋、峰）音乐也许接一句
      this.sfx.fire('harmonic', SFX.harmonic, { prio: 2, send: 0.3 })
      this.music.onLandmark(e.kind)
    },
    'env:phase': (e) => {
      if (e.phase === 'dawn') this.amb.toll('bell')
      else if (e.phase === 'dusk') this.amb.toll('drum')
      this.music.onPhase(e.phase)
    },
    'ui:map': (e) => this.sfx.map(e.open),
    'game:start': () => this.music.onStart(),
    'game:ending': () => this.music.onEnding(),

    // ── 打斗 ──
    'brush:take': () => {
      this.sfx.fire('brush', SFX.brush, { prio: 3 })
      this.sfx.combatQing(QING_OF.dianhua, SFX.chime - 2, undefined, 'stone')
    },
    'brush:wet': () => {
      this.sfx.fire('ink.drop', SFX.uiConfirm + 4, { prio: 3 })
      this.sfx.combat('mozhu.gurgle', CB.gurgle - 6, undefined, { delay: 0.15 })
      this.sfx.combatQing(QING_OF.guard, SFX.chime - 3, undefined, 'stone')
    },
    'combat:engage': () => this.combat.engage(),
    'combat:disengage': (e) => this.combat.disengage(e.reason),
    'combat:swing': (e) => {
      const p = pos3(e.pos)
      const m = e.move
      if (e.who === 'player') {
        // 笔：点、撇、捺、啄轻，竖、横重；伞：扇（兜风一扫 + 商音的磬）。接、挡、让、坠、点化各有自己的事件
        if (m === 'fan') {
          this.sfx.combat('shan', CB.shan, undefined, { prio: 2 })
          this.sfx.combatQing(QING_OF.shan, CB.qing - 3, undefined, 'ting')
        } else if (m.startsWith('heavy')) this.sfx.combat('swing.heavy', CB.swing + 2, undefined, { prio: 2 })
        else if (m === 'dian' || m === 'pie' || m === 'na' || m === 'peck') this.sfx.combat('swing', CB.swing, undefined, { prio: 2 })
      } else if (/mozhu/.test(e.who)) this.sfx.combat('mozhu.gurgle', CB.gurgle, p)
      else this.sfx.combat('swing', CB.swing - 5, p, { rate: 0.85, prio: 1 })
      this.combat.fight()
    },
    'combat:hit': (e) => {
      this.combat.fight()
      // 挡住、接住有自己的事件（combat:guard / combat:parry），这里不重复
      if (e.outcome === 'guarded' || e.outcome === 'parried') return
      const p = pos3(e.pos)
      if (e.outcome === 'slid') {
        // 笔在版的正面滑开：一声闷的“嗒”加一下短的刮纸（原来没声，打没打进去听不出来）
        const pan = p ? this.mx.panOf(this.scene, p.x, p.z) : 0
        this.sfx.fire('tick.stone', SFX.stone - 2, { pan, prio: 1, rate: 0.62 })
        this.sfx.fire('brush', SFX.brush - 9, { pan, prio: 1, rate: 1.7 })
        return
      }
      if (e.outcome === 'immune') {
        // 主角让开、在保护期里：不出声；笔落在打不动的疵身上：一声石头的“嗒”
        if (e.target !== 'player') this.sfx.fire('tick.stone', SFX.stone, { pan: p ? this.mx.panOf(this.scene, p.x, p.z) : 0, prio: 1 })
        return
      }
      if (e.target === 'player') {
        this.sfx.combat('hit.player', CB.hitPlayer + (e.heavy ? 2 : 0), undefined, { prio: 3 })
        return
      }
      // 伞面扇到：纸面拍上去，不是墨
      if (e.move === 'fan') {
        this.sfx.combat('guard', CB.guard - 4, p, { prio: 2, rate: 0.9 })
        return
      }
      // 两层：身体（低）+ 墨（湿），各取各的变体；重击换一组
      const k = Math.min(1, Math.max(0, fin(e.amount) / 20))
      this.sfx.combat(e.heavy ? 'hit.body.heavy' : 'hit.body', CB.hitBody + 3 * k, p, { prio: 3 })
      this.sfx.combat(e.heavy ? 'hit.ink.heavy' : 'hit.ink', CB.hitInk + 2 * k, p, { prio: 2, delay: 0.008 })
      if (/mozhu/.test(e.target)) this.sfx.combat('mozhu.slap', CB.slap, p, { delay: 0.02 })
    },
    'combat:guard': (e) => {
      const p = pos3(e.pos)
      this.sfx.combat(e.broken ? 'guard.break' : 'guard', CB.guard + (e.broken ? 2 : 0), p, { prio: 3 })
      if (!e.broken) this.sfx.combatQing(QING_OF.guard, CB.qing - 3, p)
    },
    'combat:parry': (e) => {
      const p = pos3(e.pos)
      this.sfx.combat('parry', CB.parry, p, { prio: 3 })
      this.sfx.combatQing(QING_OF.parry, CB.qing + (e.elite ? 2 : 0), p, e.elite ? 'stone' : 'ting')
    },
    'combat:dodge': (e) => {
      this.sfx.combat('dodge', CB.dodge, undefined, { prio: 2 })
      if (e.perfect) this.sfx.combatQing(QING_OF.dodge, CB.qing - 2, pos3(e.pos))
    },
    'combat:plunge': (e) => {
      const p = pos3(e.pos)
      this.sfx.combat('plunge', CB.plunge, p, { prio: 3 })
      this.sfx.combatQing(QING_OF.plunge, CB.qing - 1, p, 'stone')
    },
    'combat:telegraph': (e) => {
      const p = pos3(e.pos)
      if (e.kind === 'seal') {
        // 朱框：大招要来了——鼓心一记，墨猪的缸翻一下
        this.sfx.combat('tanggu', CB.drum, p, { prio: 3 })
        if (/mozhu/.test(e.owner)) this.sfx.combat('mozhu.gurgle', CB.gurgle, p, { delay: 0.1 })
      } else this.sfx.fire('brush', SFX.brush - 8, { pan: p ? this.mx.panOf(this.scene, p.x, p.z) : 0, prio: 1 })
      this.combat.fight()
    },
    'pace:baimiao': (e) => {
      // 白描一瞬：一声清磬（画屏住了气）
      if (e.on) this.sfx.combatQing(QING_OF.dianhua, CB.qing + 1, undefined, 'stone')
    },
    'enemy:spawn': (e) => {
      if (e.kind === 'mozhu') this.sfx.combat('mozhu.gurgle', CB.gurgle - 2, undefined, { prio: 2 })
      else this.sfx.fire('ink.drop', SFX.uiConfirm - 4, { prio: 0 })
    },
    'enemy:break': (e) => {
      const p = pos3(e.pos)
      if (e.kind === 'mozhu') this.sfx.combat('mozhu.slap', CB.slap + 2, p, { prio: 3 })
      else this.sfx.combat('hit.ink.heavy', CB.hitInk - 4, p, { prio: 2, rate: 0.8 })
    },
    'enemy:resolve': (e) => {
      const p = pos3(e.pos)
      if (e.how === 'dianhua') {
        this.sfx.combatQing(QING_OF.dianhua, CB.qing + 2, p, 'stone')
        this.sfx.fire('harmonic', SFX.harmonic - 3, { prio: 2, send: 0.3, delay: 0.12 })
      } else this.sfx.combat('dodge', CB.dodge - 6, p, { rate: 0.7, prio: 1 })
    },
    'player:hurt': () => this.sfx.fire('breath.out', SFX.breath + 3, { prio: 2, delay: 0.06 }),
    'player:fall': () => {
      this.sfx.combat('plunge', CB.plunge - 6, undefined, { prio: 3, rate: 0.85 })
      this.combat.disengage('fell')
    },
    'player:revive': () => {
      this.sfx.fire('harmonic', SFX.harmonic, { prio: 2, send: 0.3 })
      this.sfx.combatQing(QING_OF.guard, CB.qing - 4, undefined, 'stone')
    },
    'boss:start': () => {
      this.combat.engage()
      this.sfx.combat('tanggu', CB.drum + 2, undefined, { prio: 3, delay: 0.4 })
    },
    'boss:phase': (e) => {
      this.sfx.combat('ban', CB.ban, undefined, { prio: 3, bus: 'mus' })
      this.combat.phase(fin(e.phase))
    },
    'boss:end': (e) => {
      if (e.how === 'win') this.combat.victory()
      else this.combat.disengage(e.how === 'fall' ? 'fell' : 'left')
    },
    'rest:use': () => this.sfx.fire('bowl', SFX.bowl, { prio: 3, send: 0.3 }),
    'draft:fix': () => {
      this.sfx.fire('brush', SFX.brush - 2, { prio: 2 })
      this.sfx.combatQing(QING_OF.shan, CB.qing - 4, undefined, 'ting')
    },

    // ── 预警的划纸声、疵惊起、墨落地 / 踩墨 ──
    'telegraph:scratch': (e) => {
      // 炭笔划纸：一道 900 毫秒的预警是十来下，越往后越密（density 越大越重、越亮）。
      // 只取双数那几下，几只疵一起起稿时不至于沙沙一片；第 0 下与 combat:telegraph 的那一笔同时，被同名的间隔吃掉
      if (e.n % 2 === 1) return
      const p = pos3(e.pos)
      const d = Math.min(1, Math.max(0, fin(e.density)))
      this.sfx.fire('brush', SFX.brush - 15 + 7 * d, { pan: p ? this.mx.panOf(this.scene, p.x, p.z) : 0, prio: 0, rate: 1.25 + 0.2 * d })
    },
    'enemy:alert': () => {
      // 一群疵惊起来：一声轻的墨滴（同名的间隔让一群只响一下）
      this.sfx.fire('ink.drop', SFX.uiConfirm - 10, { prio: 0, rate: 0.85 })
    },
    'enemy:ink': (e) => {
      const p = pos3(e.pos)
      if (e.kind === 'step') this.sfx.fire('splash.small', SFX.splashSmall - 9, { prio: 1, rate: 0.7 })
      else if (e.kind === 'splat') this.sfx.combat('hit.ink', CB.hitInk - 8, p, { prio: 1, rate: 0.8 })
      else this.sfx.combat('hit.ink', CB.hitInk - 10, p, { prio: 1, rate: 0.65, delay: 0.05 })
    },
  }

  play(name: string, opts?: { volume?: number; pos?: { x: number; y: number; z: number }; pitch?: number }): boolean {
    return this.sfx.playNamed(name, opts)
  }

  /** 调试 / 测试：立刻奏一个音乐场合 */
  cue(kind: CueKind, mode?: Mode): void {
    this.music.force(kind, mode, this.scene)
  }

  /** 调试 / 测试：直接开始某种颜色的晕色 */
  washNow(id: PigmentId): void {
    this.wash.start(id)
  }

  stats(): EngineStats {
    const pools = this.mx.poolStats()
    let created = 0
    let stolen = 0
    let dropped = 0
    for (const k of Object.keys(pools) as (keyof typeof pools)[]) {
      created += pools[k].created
      stolen += pools[k].stolen
      dropped += pools[k].dropped
    }
    return {
      time: this.mx.now,
      voices: this.mx.voices(),
      voiceCap: VOICE_CAP,
      staticNodes: this.mx.staticNodes,
      beds: this.amb.runningBeds,
      created,
      stolen,
      dropped,
      bank: this.bank.stats(),
      samples: samples.stats(),
      recordedBeds: this.amb.recordedBeds,
      music: { cues: this.music.cues, busy: this.music.busy, last: this.music.lastCue },
      washActive: this.wash.active,
      paused: this.mx.isPaused,
    }
  }

  dispose(): void {
    this.bank.dispose()
  }
}

export { PLAY_NAMES }
