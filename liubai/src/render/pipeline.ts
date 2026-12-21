// 渲染管线。一帧分五步：
//   1. 景物（不透明的“画”材质）→ 三张图：颜色、勾线信息（法线/强度/分组）、深度
//   2. 找轮廓 → 一张轮廓图，再横竖模糊两遍成“线场”（成画时按阈值取线，粗细连续、边缘光滑）
//   3. 成画：天空、入夜、空气透视、云气、勾线 → “画面”
//   4. 透明笔触（雨丝、风线、飞鸟……）直接添在画面上
//   5. 裱到绢上：轮廓柔化、绢纹、颜料颗粒、旧色 → 屏幕
//
// 画质分档（setQuality：内部分辨率、勾线模糊几遍、笔触层疏密，见 ui/settings.ts 的 QUALITY_TIERS）；
// 实时运行时用 GPU 计时查询量每帧在 GPU 上花多久（gpuMs，帧率保护读它，见 render/dynres.ts）；测试用的 GPU 负载 burn。

import * as THREE from 'three'
import type { Pipeline } from '../core/types'
import type { QualityTier } from '../ui/settings'
import { BURN_FRAG, COMPOSITE_FRAG, COMPOSITE_VERT, EDGE_FRAG, FINAL_FRAG, LINE_BLUR1_FRAG, LINE_BLUR_FRAG } from './composite.glsl'
import { PAINT_MATERIALS, STROKE_MATERIALS, STROKE_SHARED } from './materials'
import { updateTerrainMaps } from './terrainMaps'
import {
  loadSilkTexture,
  loadStainTexture,
  loadStamps,
  makeBrushTexture,
  makeFupiTexture,
  makeNoiseTexture,
  makePaperTexture,
  makeRockTexture,
} from './textures'
import { U } from './uniforms'

/** 内部渲染分辨率的像素上限（约 2560×1440） */
const MAX_PIXELS = 2560 * 1440

/**
 * 低画质档可以减疏的笔触层（按网格名）：只收纯点景、每一个实例都一样随机撒开的粒子（减疏 = 只画前一部分）。
 * 不在这里的一律不减——环形缓冲里的东西（脚印、船尾、命中的墨花）减了会这一下有、下一下没；
 * 实例按种类、按地方排的层也不能减：云气（前 30 缕是天气的，后面按瀑布一段段排）、水沫（按瀑布排）、
 * 小生灵（雁、鹤、燕、蝶、鱼按种类排，减一半就整种没了）、鱼群（八条）；
 * 上升气流、鸣石的圈、预警这些是给玩家看的信息，也不能少。
 */
const THIN_LAYERS = new Set(['fx-rain', 'fx-splash', 'fx-wind', 'fx-flutter', 'fx-fireflies'])

/** 还没烘好时先占位的 1×1 空贴图（没有笔） */
function emptyTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.needsUpdate = true
  return t
}

let texturesReady: Promise<void> = Promise.resolve()
/**
 * 管线的贴图素材（笔印图集、绢、旧色）加载好、笔触图烘好的时候。render/texAssets.ts 把它登记进 g.assets，第一帧等它。
 * 加载失败也会落定（退回代码画的笔和绢）。
 */
export function paintTexturesReady(): Promise<void> {
  return texturesReady
}

export class PaintPipeline implements Pipeline {
  renderScale = 1
  /** 现在的画质档（applySettings 时设；没设过是 null，等于精细） */
  tier: QualityTier | null = null
  /** 内部分辨率的高的上限（像素，0 = 不限；掌机档 800） */
  maxHeight = 0
  /** 勾线模糊几遍 */
  linePasses: 1 | 2 = 2
  /** 笔触层疏密 0..1（只减实例化的粒子：雨丝、风线、飞鸟、落叶、萤火……） */
  strokeDensity = 1
  /** 测试用的 GPU 负载：每像素白算多少次（0 = 关；只给帧率保护的测试用） */
  burn = 0
  /** 实时运行时打开：每帧量 GPU 时间（毫秒，最近一次拿到的；没有扩展时一直是 -1） */
  timing = false
  gpuMs = -1
  /** 最近一帧的内部分辨率 */
  readonly internal = new THREE.Vector2()

  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  /** 景物：颜色 + 勾线信息 + 深度 */
  private gbuf: THREE.WebGLRenderTarget
  /** 轮廓 */
  private edgeRT: THREE.WebGLRenderTarget
  /** 线场（轮廓模糊过：横一遍、竖一遍） */
  private lineRT1: THREE.WebGLRenderTarget
  private lineRT2: THREE.WebGLRenderTarget
  private lineMatH: THREE.ShaderMaterial
  private lineMatV: THREE.ShaderMaterial
  /** 画面 */
  private canvasRT: THREE.WebGLRenderTarget
  private postScene = new THREE.Scene()
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private tri: THREE.Mesh
  private edgeMat: THREE.ShaderMaterial
  private compMat: THREE.ShaderMaterial
  private finalMat: THREE.ShaderMaterial
  private width = 1
  private height = 1
  private pixelRatio = 1
  private hidden: THREE.Material[] = []
  private lineMat1: THREE.ShaderMaterial
  private burnMat: THREE.ShaderMaterial
  private strokeMeshes: { geo: THREE.InstancedBufferGeometry }[] = []
  private strokeScan = 0
  private thinned: { geo: THREE.InstancedBufferGeometry; n: number }[] = []
  private tq: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined = undefined
  private queries: WebGLQuery[] = []

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.renderer = renderer
    this.scene = scene
    this.camera = camera

    // 共享贴图：所有材质都通过 U 取用
    U.uNoiseTex.value = makeNoiseTexture()
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    // 笔触图等真迹笔印到了再烘（一张图只烘一次）；没到之前是空的（启动流程会等，正常不会画出空的一帧）
    U.uBrushTex.value = emptyTexture()
    U.uFupiTex.value = emptyTexture()
    U.uRockTex.value = emptyTexture()
    const paper = makePaperTexture()

    this.gbuf = this.makeGBuffer(4, 4)
    this.edgeRT = this.makeColorTarget(4, 4, THREE.LinearFilter)
    this.lineRT1 = this.makeColorTarget(4, 4, THREE.LinearFilter)
    this.lineRT2 = this.makeColorTarget(4, 4, THREE.LinearFilter)
    this.canvasRT = this.makeColorTarget(4, 4, THREE.LinearFilter)

    const res = new THREE.Vector2(4, 4)
    const invZ = new THREE.Vector2(4, 4)
    this.edgeMat = new THREE.ShaderMaterial({
      name: 'edge',
      glslVersion: THREE.GLSL3,
      uniforms: {
        tNormal: { value: this.gbuf.textures[1] },
        tDepth: { value: this.gbuf.depthTexture },
        uInvZ: { value: invZ },
      },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: EDGE_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    const sigma = { value: 1.25 }
    const lineMat = (src: THREE.Texture, normalize: number) =>
      new THREE.ShaderMaterial({
        name: 'line-blur',
        glslVersion: THREE.GLSL3,
        uniforms: { tSrc: { value: src }, uStep: { value: new THREE.Vector2() }, uSigma: sigma, uNormalize: { value: normalize } },
        vertexShader: COMPOSITE_VERT,
        fragmentShader: LINE_BLUR_FRAG,
        depthTest: false,
        depthWrite: false,
      })
    this.lineMatH = lineMat(this.edgeRT.texture, 1)
    this.lineMatV = lineMat(this.lineRT1.texture, 0)
    this.lineMat1 = new THREE.ShaderMaterial({
      name: 'line-blur-1',
      glslVersion: THREE.GLSL3,
      uniforms: { tSrc: { value: this.edgeRT.texture }, uStep: { value: new THREE.Vector2() }, uSigma: sigma },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: LINE_BLUR1_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    this.burnMat = new THREE.ShaderMaterial({
      name: 'burn',
      glslVersion: THREE.GLSL3,
      uniforms: { tSrc: { value: this.edgeRT.texture }, uBurn: { value: 0 } },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: BURN_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    this.compMat = new THREE.ShaderMaterial({
      name: 'composite',
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...U,
        tColor: { value: this.gbuf.textures[0] },
        tDepth: { value: this.gbuf.depthTexture },
        tEdge: { value: this.edgeRT.texture },
        tLine: { value: this.lineRT2.texture },
        uLineSigma: sigma,
        uResolution: { value: res },
        uProjInv: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uInvZ: { value: invZ },
        uLineScale: { value: 1 },
      },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    })
    this.finalMat = new THREE.ShaderMaterial({
      name: 'final',
      glslVersion: THREE.GLSL3,
      uniforms: {
        tCanvas: { value: this.canvasRT.texture },
        tPaper: { value: paper },
        // 真的绢（赵孟頫《江村渔乐》）与旧色：到了才换上，uSilkReal = 1
        tSilk: { value: paper as THREE.Texture },
        tStain: { value: U.uNoiseTex.value as THREE.Texture },
        uSilkReal: { value: 0 },
        uStainReal: { value: 0 },
        uNoiseTex: U.uNoiseTex,
        uResolution: { value: res },
        uScreen: { value: new THREE.Vector2(4, 4) },
        uPaperScale: { value: 1 },
        uNight: U.uNight,
        uRain: U.uRain,
        uFxaa: { value: 1 },
        uFxaaK: { value: new THREE.Vector2(0.10, 0.025) },
      },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: FINAL_FRAG,
      depthTest: false,
      depthWrite: false,
    })

    const fin = this.finalMat.uniforms
    texturesReady = Promise.all([loadStamps(), loadSilkTexture(aniso), loadStainTexture()]).then(([, silk, stain]) => {
      // 有图集时笔触图里每一笔换成真迹（getStamps() 已经有了），没有就照旧
      U.uBrushTex.value = makeBrushTexture(aniso)
      U.uFupiTex.value = makeFupiTexture(aniso)
      U.uRockTex.value = makeRockTexture(aniso)
      if (silk) {
        fin.tSilk.value = silk
        fin.uSilkReal.value = 1
      }
      if (stain) {
        fin.tStain.value = stain
        fin.uStainReal.value = 1
      }
    })

    // 一个盖住全屏的大三角形
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2))
    this.tri = new THREE.Mesh(geo, this.compMat)
    this.tri.frustumCulled = false
    this.postScene.add(this.tri)
  }

  private makeGBuffer(w: number, h: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(w, h, THREE.FloatType)
    depthTexture.minFilter = THREE.NearestFilter
    depthTexture.magFilter = THREE.NearestFilter
    const rt = new THREE.WebGLRenderTarget(w, h, {
      count: 2,
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
      samples: 0,
      generateMipmaps: false,
    })
    rt.textures[0].name = 'gColor'
    rt.textures[1].name = 'gLine'
    rt.textures[1].minFilter = THREE.NearestFilter
    rt.textures[1].magFilter = THREE.NearestFilter
    return rt
  }

  private makeColorTarget(w: number, h: number, filter: THREE.MagnificationTextureFilter): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: filter,
      magFilter: filter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    })
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.width = width
    this.height = height
    this.pixelRatio = pixelRatio
    this.renderer.setPixelRatio(pixelRatio)
    this.renderer.setSize(width, height, false)
    this.applyInternalSize()
  }

  /** 换画质档：分辨率从这一档的倍率起（帧率保护再往下调）、勾线模糊几遍、笔触层疏密 */
  setQuality(q: QualityTier): void {
    this.tier = q
    this.renderScale = q.scale
    this.maxHeight = q.maxHeight
    this.linePasses = q.linePasses
    this.strokeDensity = q.strokes
  }

  private applyInternalSize(): void {
    const sw = Math.max(2, Math.floor(this.width * this.pixelRatio))
    const sh = Math.max(2, Math.floor(this.height * this.pixelRatio))
    // 掌机档：先按 800p 算，再乘倍率
    const k0 = this.maxHeight > 0 && sh > this.maxHeight ? this.maxHeight / sh : 1
    let w = Math.max(2, Math.floor(sw * k0 * this.renderScale))
    let h = Math.max(2, Math.floor(sh * k0 * this.renderScale))
    const pixels = w * h
    if (pixels > MAX_PIXELS) {
      const k = Math.sqrt(MAX_PIXELS / pixels)
      w = Math.floor(w * k)
      h = Math.floor(h * k)
    }
    if (this.gbuf.width !== w || this.gbuf.height !== h) {
      this.gbuf.setSize(w, h)
      this.edgeRT.setSize(w, h)
      this.lineRT1.setSize(w, h)
      this.lineRT2.setSize(w, h)
      this.canvasRT.setSize(w, h)
    }
    ;(this.compMat.uniforms.uResolution.value as THREE.Vector2).set(w, h)
    ;(this.finalMat.uniforms.uScreen.value as THREE.Vector2).set(sw, sh)
    // 线宽、绢纹都随分辨率缩放，保证不同屏幕上看起来是同一幅画
    this.compMat.uniforms.uLineScale.value = Math.max(1.0, h / 900)
    // 线场的模糊半径跟着线宽走（像素）
    this.compMat.uniforms.uLineSigma.value = 1.25 * Math.max(1.0, h / 900)
    ;(this.lineMatH.uniforms.uStep.value as THREE.Vector2).set(1 / w, 0)
    ;(this.lineMatV.uniforms.uStep.value as THREE.Vector2).set(0, 1 / h)
    ;(this.lineMat1.uniforms.uStep.value as THREE.Vector2).set(1 / w, 1 / h)
    this.internal.set(w, h)
    this.finalMat.uniforms.uPaperScale.value = Math.max(0.8, (sh / 900) * 0.9)
  }

  /** 这一遍不画的那类材质先藏起来（只动 visible，画完恢复） */
  private hide(set: Set<THREE.ShaderMaterial>): void {
    for (const m of set) {
      if (m.visible) {
        m.visible = false
        this.hidden.push(m)
      }
    }
  }

  private unhide(): void {
    for (const m of this.hidden) m.visible = true
    this.hidden.length = 0
  }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.tri.material = mat
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.postScene, this.postCam)
  }

  /** 笔触层的粒子（实例化的）：隔一阵重新找一遍（场景里的东西会加减）。只减 THIN_LAYERS 里那些纯点景的层 */
  private scanStrokes(): void {
    this.strokeMeshes.length = 0
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh || !(m.geometry instanceof THREE.InstancedBufferGeometry) || !THIN_LAYERS.has(m.name)) return
      if (STROKE_MATERIALS.has(m.material as THREE.ShaderMaterial)) this.strokeMeshes.push({ geo: m.geometry })
    })
  }

  /** GPU 计时：上几帧的查询有结果了就取出来（取最近的一个） */
  private harvestTiming(gl: WebGL2RenderingContext): void {
    if (!this.tq) return
    const disjoint = gl.getParameter(this.tq.GPU_DISJOINT_EXT)
    while (this.queries.length) {
      const q = this.queries[0]
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break
      this.queries.shift()
      if (!disjoint) this.gpuMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6
      gl.deleteQuery(q)
    }
  }

  render(): void {
    const r = this.renderer
    const cam = this.camera
    this.applyInternalSize()
    // GPU 计时（只在实时运行时；脚本推进时不开）
    const gl = r.getContext() as WebGL2RenderingContext
    let query: WebGLQuery | null = null
    if (this.timing) {
      if (this.tq === undefined) this.tq = gl.getExtension('EXT_disjoint_timer_query_webgl2')
      this.harvestTiming(gl)
      // 查询积压（扩展有、结果一直不来）就不再开新的
      if (this.tq && this.queries.length < 6) {
        query = gl.createQuery()
        if (query) gl.beginQuery(this.tq.TIME_ELAPSED_EXT, query)
      }
    }
    updateTerrainMaps(this.scene)

    cam.updateMatrixWorld()
    U.uCamPos.value.setFromMatrixPosition(cam.matrixWorld)
    U.uLodScale.value = Math.tan((cam.fov * Math.PI) / 360) / Math.tan((26 * Math.PI) / 180)

    r.info.reset()

    // 1. 景物
    this.hide(STROKE_MATERIALS)
    r.setRenderTarget(this.gbuf)
    r.setClearColor(0x000000, 0)
    r.clear(true, true, false)
    r.render(this.scene, cam)
    this.unhide()

    // 2. 找轮廓
    const n = cam.near
    const f = cam.far
    ;(this.edgeMat.uniforms.uInvZ.value as THREE.Vector2).set(1 / n, (f - n) / (n * f))
    this.pass(this.edgeMat, this.edgeRT)
    if (this.linePasses === 1) this.pass(this.lineMat1, this.lineRT2)
    else {
      this.pass(this.lineMatH, this.lineRT1)
      this.pass(this.lineMatV, this.lineRT2)
    }
    // 测试用的负载（画进 lineRT1：这时它已经用完了，结果没人读）
    if (this.burn > 0) {
      this.burnMat.uniforms.uBurn.value = this.burn
      this.pass(this.burnMat, this.lineRT1)
    }

    // 3. 成画
    const u = this.compMat.uniforms
    ;(u.uProjInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse)
    ;(u.uCamWorld.value as THREE.Matrix4).copy(cam.matrixWorld)
    this.pass(this.compMat, this.canvasRT)

    // 4. 笔触：添在画面上，自己对着景物深度判断遮挡
    if (STROKE_MATERIALS.size > 0) {
      STROKE_SHARED.uSceneDepth.value = this.gbuf.depthTexture
      STROKE_SHARED.uCamNearFar.value.set(n, f)
      this.hide(PAINT_MATERIALS)
      // 笔触层的疏密：实例化的粒子只画前一部分（画完还原）
      if (this.strokeDensity < 0.999) {
        if (this.strokeScan-- <= 0) {
          this.scanStrokes()
          this.strokeScan = 120
        }
        for (const s of this.strokeMeshes) {
          const n = s.geo.instanceCount
          if (n > 1 && Number.isFinite(n)) {
            this.thinned.push({ geo: s.geo, n })
            s.geo.instanceCount = Math.max(1, Math.ceil(n * this.strokeDensity))
          }
        }
      }
      r.setRenderTarget(this.canvasRT)
      r.render(this.scene, cam)
      for (const t of this.thinned) t.geo.instanceCount = t.n
      this.thinned.length = 0
      this.unhide()
    }

    // 5. 裱到绢上
    this.pass(this.finalMat, null)
    if (query && this.tq) {
      gl.endQuery(this.tq.TIME_ELAPSED_EXT)
      this.queries.push(query)
    }
  }
}
