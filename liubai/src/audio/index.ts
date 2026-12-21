// 声音系统：环境声、音效、音乐。音乐、晕色、界面声与大半的音效现场合成；
// 水、风、雨、林、虫鸟、脚步、钟鼓等用野外录音（见 samples.ts 与 tools/assets/audio/），录音不可用时退回合成。
//
// 这个文件只管“接线”：
//   · 启动时（还没有 AudioContext）就把开场要用的录音取来解好，登记在 g.assets 里；
//   · 首次用户手势（unlock）时才创建 AudioContext 和引擎——在那之前，一切调用都是安静的空操作；
//   · 每帧把 Game 读成一份 Scene 快照喂给引擎（scene.ts）；
//   · 把 g.events 上的事件转给引擎；
//   · 暂停、切走标签页时整体淡出。
// 真正发声的部分在 engine.ts 及其下的各个模块里；设计电平集中在 levels.ts。
//
// 浏览器不支持、创建失败、合成线程起不来——无论哪种情况，游戏照常运行，只是没有声音。

import { smoothstep } from '../core/math'
import type { AudioApi, Game, GameEvents, System } from '../core/types'
import { sceneWants } from './ambience'
import { Engine, PLAY_NAMES, type EngineStats } from './engine'
import { samples } from './samples'
import { createScene, SceneReader } from './scene'

/** 引擎关心的事件 */
const EVENTS: (keyof GameEvents)[] = [
  'player:jump',
  'player:land',
  'player:step',
  'player:state',
  'player:exhausted',
  'player:respawn',
  'climb:grab',
  'climb:leap',
  'glide:open',
  'glide:close',
  'water:enter',
  'water:exit',
  'pigment:near',
  'pigment:found',
  'pigment:bloomed',
  'landmark:discover',
  'env:phase',
  'ui:map',
  'game:start',
  'game:ending',
  // 战斗（没有处理的事件引擎安静地忽略）
  'brush:take',
  'brush:wet',
  'combat:engage',
  'combat:disengage',
  'combat:swing',
  'combat:hit',
  'combat:guard',
  'combat:parry',
  'combat:dodge',
  'combat:plunge',
  'combat:telegraph',
  'pace:baimiao',
  'enemy:spawn',
  'enemy:break',
  'enemy:resolve',
  'player:hurt',
  'player:fall',
  'player:revive',
  'boss:start',
  'boss:phase',
  'boss:end',
  'rest:use',
  'draft:fix',
  // 预警的划纸声、疵惊起、墨落地 / 踩墨
  'telegraph:scratch',
  'enemy:alert',
  'enemy:ink',
]

/** 对外的接口之外，再给调试和自动化测试留几个口子（见 tools/scenarios/audio-check.mjs） */
export interface AudioDebugApi extends AudioApi {
  /** play() 认识的名字 */
  readonly names: readonly string[]
  /** 引擎；解锁之前为 null */
  readonly engine: Engine | null
  stats(): EngineStats | null
  /** 输出端此刻的均方根（线性），没有声音设备时为 0 */
  level(): number
  /** 录音素材的状态（解锁之前也能读：开场要用的几个在第一帧之前就载入了） */
  samples(): ReturnType<typeof samples.stats>
}

export default function createAudio(g: Game): System {
  let ctx: AudioContext | null = null
  let engine: Engine | null = null
  /** 创建失败过：不再尝试 */
  let dead = false
  let master = 1
  /** game:start 在解锁之前就来了：解锁后补上 */
  let startPending = false
  /** edge:near 事件给的“世界边缘”程度 */
  let edgeAmount = 0
  let watchTimer = 0
  const scene = createScene()
  const reader = new SceneReader(g)

  /** 暂停时主循环不再调用 update，所以用一个慢定时器盯着 */
  const syncPause = () => {
    if (!engine) return
    engine.mx.setPaused(g.paused, document.hidden)
  }

  const api: AudioDebugApi & { unlocked: boolean } = {
    unlocked: false,
    names: PLAY_NAMES,
    get engine() {
      return engine
    },

    unlock() {
      if (dead) return
      if (!ctx) {
        try {
          const AC: typeof AudioContext | undefined =
            window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          if (!AC) {
            dead = true
            return
          }
          ctx = new AC({ latencyHint: 'interactive' })
          engine = new Engine(ctx, { mode: 'worker', seed: g.flags.seed })
          engine.mx.setMaster(master)
          engine.prewarm()
          if (startPending) engine.emit('game:start', {})
          startPending = false
          document.addEventListener('visibilitychange', syncPause)
          watchTimer = window.setInterval(syncPause, 150)
        } catch (err) {
          console.warn('[audio] 无法启动声音，游戏将静音运行', err)
          dead = true
          window.clearInterval(watchTimer)
          try {
            engine?.dispose()
            void ctx?.close()
          } catch {
            /* 关不掉也无妨 */
          }
          engine = null
          ctx = null
          return
        }
      }
      // 浏览器可能在没有手势时把时钟挂起；每次手势都顺手叫醒它
      if (ctx.state === 'suspended' && !document.hidden) void ctx.resume().catch(() => {})
      api.unlocked = true
    },

    play(name, opts) {
      if (!engine) return
      try {
        engine.play(name, opts)
      } catch {
        /* 声音出错不该影响游戏 */
      }
    },

    setMaster(volume) {
      master = Number.isFinite(volume) ? volume : 1
      engine?.mx.setMaster(master)
    },

    stats() {
      return engine ? engine.stats() : null
    },

    level() {
      return engine ? engine.mx.level() : 0
    },

    samples() {
      return samples.stats()
    },
  }

  return {
    name: 'audio',
    init() {
      g.audio = api
      // 开场要用的录音：脚步、纸、出生地的水声风声……先取来解好（解码不需要 AudioContext），
      // 第一帧之前就绪，解锁那一刻起就是录音的声音。失败了不要紧：各处退回合成的
      let wants = samples.earlyIds()
      try {
        reader.read(scene, 0)
        wants = [...new Set([...wants, ...sceneWants(scene)])]
      } catch {
        /* 场景读不出来：只载入标了 early 的 */
      }
      void g.assets.track(samples.preload(wants), '声音素材')
      for (const name of EVENTS) {
        g.events.on(name, (e) => {
          if (name === 'game:start' && !engine) startPending = true
          // 事件总线自己会兜住异常并打印；这里不重复处理
          engine?.emit(name, e as never)
        })
      }
      g.events.on('edge:near', (e) => {
        edgeAmount = Number.isFinite(e.amount) ? e.amount : 0
      })
    },
    update(dt) {
      if (!engine) return
      reader.read(scene, dt)
      // 世界的边缘：以事件为准；没人发事件时，走出可游玩范围之外也会自己淡下去
      const r = Math.hypot(scene.px, scene.pz)
      const R = g.world?.layout.playRadius ?? Infinity
      scene.edge = Math.max(edgeAmount, smoothstep(R + 10, R + 90, r))
      engine.update(dt, scene)
    },
  }
}
