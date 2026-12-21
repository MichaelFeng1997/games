// 游戏主体：创建渲染器、加载各系统、跑主循环。

import * as THREE from 'three'
import { PaintPipeline } from '../render/pipeline'
import { U } from '../render/uniforms'
import { Assets } from './assets'
import { Emitter } from './events'
import { Input } from './input'
import { Pace } from './pace'
import { createSave } from './save'
import { FINALIZE_COLLIDERS, PACED_SYSTEMS, SYSTEMS } from './systems'
import type {
  AudioApi,
  CombatApi,
  EnemiesApi,
  EncountersApi,
  Env,
  Game,
  GameEvents,
  InteractApi,
  PigmentsApi,
  Pipeline,
  PlayerApi,
  SaveApi,
  System,
  UiApi,
  World,
} from './types'

/** 物理子步的最大步长 */
const MAX_SUBSTEP = 1 / 120
/** 单帧最多模拟这么久，避免切回标签页时一步跨太远 */
const MAX_FRAME = 1 / 15

export class GameImpl implements Game {
  readonly canvas: HTMLCanvasElement
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  readonly pipeline: Pipeline
  readonly input: Input
  readonly events = new Emitter<GameEvents>()
  readonly flags: Game['flags']
  time = 0
  frame = 0
  paused = false

  world!: World
  env!: Env
  pigments!: PigmentsApi
  player!: PlayerApi
  ui!: UiApi
  audio!: AudioApi
  save: SaveApi
  interact?: InteractApi
  /** 素材登记：系统 init 时开始加载的字体、贴图、声音，init 的最后等它们落定 */
  readonly assets = new Assets()
  /** 顿与慢放：paced 系统收到的 dt 乘它（见 core/pace.ts） */
  readonly pace = new Pace()
  combat?: CombatApi
  enemies?: EnemiesApi
  encounters?: EncountersApi

  /** 加载失败的系统名，调试用 */
  readonly failed: string[] = []
  /** 最近一帧的耗时统计（毫秒） */
  readonly perf = { frameMs: 0, fps: 0, simMs: 0, renderMs: 0 }

  private systems: System[] = []
  private last = 0
  private running = false
  private fpsAcc = 0
  private fpsFrames = 0

  constructor(canvas: HTMLCanvasElement) {
    const q = new URLSearchParams(location.search)
    const on = (k: string) => q.has(k) && q.get(k) !== '0'
    this.flags = {
      harness: on('harness'),
      // 擂台（?lab=…）：没有开场，也不读写存档——人悬在 400 米高的白盒上，不能存进去
      skipIntro: on('skipIntro') || on('harness') || on('lab'),
      noSave: on('nosave') || on('harness') || on('lab'),
      noUi: on('noui'),
      seed: Number(q.get('seed') ?? 1) || 1,
    }

    this.canvas = canvas
    THREE.ColorManagement.enabled = false
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: this.flags.harness,
    })
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace
    this.renderer.autoClear = false
    this.renderer.info.autoReset = false

    this.camera = new THREE.PerspectiveCamera(52, 1, 0.25, 6000)
    this.camera.position.set(0, 40, 260)
    this.scene.matrixWorldAutoUpdate = true

    this.pipeline = new PaintPipeline(this.renderer, this.scene, this.camera)
    this.input = new Input(canvas, { pointerLock: !this.flags.harness })
    this.save = createSave(!this.flags.noSave)

    window.addEventListener('resize', () => this.resize())
    this.resize()
  }

  async init(): Promise<void> {
    for (const [name, loader] of SYSTEMS) {
      if (loader === FINALIZE_COLLIDERS) {
        try {
          this.world?.finalizeCollider()
        } catch (err) {
          this.fail(name, err)
        }
        continue
      }
      try {
        const mod = await loader()
        const sys = mod.default(this)
        // 受“顿”管的系统由清单定（各系统自己也写了 paced: true，以清单为准）
        if (PACED_SYSTEMS.has(name)) sys.paced = true
        await sys.init?.(this)
        this.systems.push(sys)
      } catch (err) {
        this.fail(name, err)
      }
    }
    // 字体、贴图这些要先到：画第一帧、出标题、告诉自动化“就绪”都在这之后（最多等 8 秒）
    await this.assets.ready()
    this.resize()
  }

  private fail(name: string, err: unknown): void {
    this.failed.push(name)
    console.error(`[game] 系统 "${name}" 初始化失败`, err)
    if (import.meta.env.DEV) {
      let el = document.querySelector<HTMLDivElement>('.lb-devbanner')
      if (!el) {
        el = document.createElement('div')
        el.className = 'lb-devbanner'
        document.body.appendChild(el)
      }
      el.textContent = `系统加载失败：${this.failed.join('、')}（详见控制台）`
    }
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth)
    const h = Math.max(1, window.innerHeight)
    const pr = Math.min(window.devicePixelRatio || 1, 2)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.pipeline.setSize(w, h, pr)
    for (const s of this.systems) s.resize?.(w, h, this)
  }

  /** 推进模拟 dt 秒（不渲染）。 */
  step(dt: number): void {
    this.input.poll(dt)
    if (this.paused) {
      // 暂停时界面仍要响应（例如关掉地图）
      for (const s of this.systems) if (s.name === 'ui' || s.name === 'flow') s.update?.(0, this)
      return
    }
    this.time += dt
    U.uTime.value = this.time

    // paced 系统拿到乘过 pace 的 dt；没有 hold 时 pace 给的就是原来的 dt / h（逐位相同）
    const pace = this.pace
    pace.beginFrame(dt)
    const du = pace.scale === 1 ? dt : dt * pace.scale
    for (const s of this.systems) this.guard(s, 'update', s.paced ? du : dt)
    const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-6))
    const h = dt / n
    for (let i = 0; i < n; i++) {
      const hp = pace.beginSub(i, n, h)
      for (const s of this.systems) this.guard(s, 'fixedUpdate', s.paced ? hp : h)
    }
    pace.endFrame(dt)
    const dl = pace.lateDt
    for (const s of this.systems) this.guard(s, 'lateUpdate', s.paced ? dl : dt)
    this.frame++
  }

  private broken = new Set<string>()

  private guard(s: System, fn: 'update' | 'fixedUpdate' | 'lateUpdate', dt: number): void {
    const f = s[fn]
    if (!f) return
    try {
      f.call(s, dt, this)
    } catch (err) {
      const key = `${s.name}.${fn}`
      if (!this.broken.has(key)) {
        this.broken.add(key)
        console.error(`[game] ${key} 抛出异常（之后同类错误不再重复打印）`, err)
      }
    }
  }

  render(): void {
    this.pipeline.render()
  }

  start(): void {
    if (this.running || this.flags.harness) return
    this.running = true
    this.last = performance.now()
    const loop = (now: number) => {
      if (!this.running) return
      requestAnimationFrame(loop)
      const raw = (now - this.last) / 1000
      this.last = now
      const dt = Math.min(Math.max(raw, 0), MAX_FRAME)
      const t0 = performance.now()
      this.step(dt)
      const t1 = performance.now()
      this.render()
      const t2 = performance.now()
      this.perf.simMs = t1 - t0
      this.perf.renderMs = t2 - t1
      this.perf.frameMs = raw * 1000
      this.fpsAcc += raw
      this.fpsFrames++
      if (this.fpsAcc >= 0.5) {
        this.perf.fps = this.fpsFrames / this.fpsAcc
        this.fpsAcc = 0
        this.fpsFrames = 0
      }
    }
    requestAnimationFrame(loop)
  }

  stop(): void {
    this.running = false
  }
}
