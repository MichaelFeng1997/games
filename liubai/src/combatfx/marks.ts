// 地上的墨迹：命中时溅到地上的墨。环形缓冲，最多 64 块（画质分档 16 / 24 / 48 / 64）。
//
// 画法：墨迹先画进一张俯视的墨迹图（1024² RGBA8，高度按 1/4 米一格，以主角附近为心、边长 48 米，按 4 米对齐，走动时不闪；图的上方是 -z），
// 成画时（render/composite.glsl.ts）按世界坐标取样，只落在和墨迹同高、朝上的面上——草、石、台阶上都是一摊墨，
// 不会印到疵和人的身上。离主角 18 米起按到主角的距离淡出、21.5 米没了：图心按 4 米一跳，按到图心的距离淡会一跳一跳地闪；
// 主角离图心每个方向最多 2 米，以主角为心 22 米的圆总在图里。
//
// 一块墨迹：落地的一刻像墨滴在湿纸上，0.4 秒里从中间洇开，边上积一线深墨，四周几点溅出的小墨点；
// 之后慢慢干、慢慢淡（几分钟）；下雨时被雨洗淡得快，边也洇开。
// 只由 'combat:hit' 驱动（和坠落地的一大摊）。确定性：位置的抖动用种子，不用 Math.random。

import * as THREE from 'three'
import type { Game, HitOutcome } from '../core/types'
import { mulberry32 } from '../core/math'
import { U } from '../render/uniforms'

const MAX = 64
const RES = 1024
const SIZE = 48
const SNAP = 4
/** 不下雨时墨迹淡下去的速度（每秒，指数） */
const DRY_FADE = 0.0045
/** 雨洗（每秒，乘 uRain） */
const RAIN_FADE = 0.09
/** 洇开要多久（秒，真实时间） */
const BLOOM = 0.4

const VERT = /* glsl */ `
// aMark：x, z, 半径, 转角；aMark2：墨量, 种子, 洇开 0..1, 高度编码；aMark3：雨洇 0..1, 种类（0 命中 1 挡 2 坠）, 0
in vec4 aMark;
in vec4 aMark2;
in vec3 aMark3;
out vec2 vUv;
out vec4 vM;
out vec3 vM3;
void main() {
  vUv = position.xy;
  vM = aMark2;
  vM3 = aMark3;
  float c = cos(aMark.w), s = sin(aMark.w);
  float r = aMark.z * (1.0 + aMark3.x * 0.35);
  vec2 p = vec2(c * position.x - s * position.y, s * position.x + c * position.y) * r * 1.25;
  vec4 wpos = vec4(aMark.x + p.x, 0.0, aMark.y + p.y, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wpos;
}
`

const FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec4 vM;
in vec3 vM3;
layout(location = 0) out highp vec4 fragColor;
float h1(float n) { return fract(sin(n) * 43758.5453); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = h1(dot(i, vec2(1.0, 57.0)));
  float b = h1(dot(i + vec2(1.0, 0.0), vec2(1.0, 57.0)));
  float c = h1(dot(i + vec2(0.0, 1.0), vec2(1.0, 57.0)));
  float d = h1(dot(i + vec2(1.0, 1.0), vec2(1.0, 57.0)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec2 q = vUv * 1.25;
  float seed = vM.y;
  float bloom = vM.z;
  float wet = vM3.x;
  float kind = vM3.y;
  float d = length(q);
  float ang = atan(q.y, q.x);
  // 主墨团：边是毛的（纸纤维把墨吸出去），洇开时从小到大
  float edgeN = vn(vec2(ang * 2.2 + seed * 13.0, seed * 7.0)) * 0.55 + vn(vec2(ang * 7.0 + seed * 3.0, 3.1)) * 0.25;
  float r = (0.38 + 0.5 * bloom) * (0.78 + 0.42 * edgeN) * (kind > 0.5 && kind < 1.5 ? 0.55 : 1.0);
  float soft = 0.06 + 0.18 * wet + 0.1 * (1.0 - bloom);
  float main = smoothstep(r, r - soft, d);
  // 积墨的水线：洇开停下来的地方
  float rim = smoothstep(r - 0.16, r - 0.03, d) * main * (0.6 + 0.4 * bloom) * (1.0 - wet * 0.7);
  // 溅出去的小墨点（坠落地溅得多）
  float drops = 0.0;
  float nd = kind > 1.5 ? 9.0 : 5.0;
  for (int i = 0; i < 9; i++) {
    if (float(i) >= nd) break;
    float fi = float(i);
    float a = h1(seed * 17.0 + fi * 3.7) * 6.2832;
    float dd = (0.55 + 0.42 * h1(seed * 5.0 + fi)) * (0.6 + 0.4 * bloom);
    float rr = 0.05 + 0.09 * h1(seed * 9.0 + fi * 1.3);
    vec2 c = vec2(cos(a), sin(a)) * dd;
    drops = max(drops, smoothstep(rr, rr * 0.55, length(q - c)));
  }
  // 墨里有浓淡：中间稍浓，纸纹吃掉一点
  float tone = 0.78 + 0.22 * smoothstep(r, 0.0, d) - 0.12 * vn(q * 6.0 + seed * 11.0);
  float ink = max(main * tone, drops * 0.85) * vM.x;
  if (ink < 0.004) discard;
  fragColor = vec4(ink, rim * vM.x, vM.w, 1.0);
}
`

export class Marks {
  capacity = MAX
  private x = new Float32Array(MAX)
  private y = new Float32Array(MAX)
  private z = new Float32Array(MAX)
  private r = new Float32Array(MAX)
  private ink = new Float32Array(MAX)
  private age = new Float32Array(MAX)
  private wet = new Float32Array(MAX)
  private kind = new Uint8Array(MAX)
  private seed = new Float32Array(MAX)
  private rot = new Float32Array(MAX)
  private head = 0
  private rng = mulberry32(0x6d61726b)
  private rt: THREE.WebGLRenderTarget | null = null
  private scene = new THREE.Scene()
  private cam = new THREE.OrthographicCamera(-SIZE / 2, SIZE / 2, SIZE / 2, -SIZE / 2, -10, 10)
  private geo: THREE.InstancedBufferGeometry
  private a1: THREE.InstancedBufferAttribute
  private a2: THREE.InstancedBufferAttribute
  private a3: THREE.InstancedBufferAttribute
  private center = new THREE.Vector3(1e9, 0, 1e9)
  private prevClear = new THREE.Color()
  private redrawIn = 0
  private dirty = false

  constructor(private g: Game) {
    const base = new THREE.PlaneGeometry(2, 2)
    this.geo = new THREE.InstancedBufferGeometry()
    this.geo.index = base.index
    this.geo.setAttribute('position', base.getAttribute('position'))
    this.a1 = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
    this.a2 = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
    this.a3 = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3)
    for (const a of [this.a1, this.a2, this.a3]) a.setUsage(THREE.DynamicDrawUsage)
    this.geo.setAttribute('aMark', this.a1)
    this.geo.setAttribute('aMark2', this.a2)
    this.geo.setAttribute('aMark3', this.a3)
    this.geo.instanceCount = 0
    const mat = new THREE.RawShaderMaterial({
      name: 'combat-marks',
      glslVersion: THREE.GLSL3,
      vertexShader: 'precision highp float;\nin vec3 position;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\n' + VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
      // 从上往下看时这块面是背面：两面都画
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    })
    const mesh = new THREE.Mesh(this.geo, mat)
    mesh.frustumCulled = false
    this.scene.add(mesh)
    // 俯视：相机在上，朝下看；世界 x 向右、-z 向上（成画时 v = 0.5 - (z - 心) / 边长）
    this.cam.up.set(0, 0, -1)
  }

  /** 现在有几块（墨量还看得出的） */
  get count(): number {
    let n = 0
    for (let i = 0; i < MAX; i++) if (this.ink[i] > 0.02) n++
    return n
  }

  private add(x: number, y: number, z: number, r: number, ink: number, kind: number): void {
    const cap = Math.max(1, Math.min(MAX, this.capacity))
    const i = this.head % cap
    this.head = (this.head + 1) % cap
    this.x[i] = x
    this.y[i] = y
    this.z[i] = z
    this.r[i] = r
    this.ink[i] = ink
    this.age[i] = 0
    this.wet[i] = 0
    this.kind[i] = kind
    this.seed[i] = this.rng() * 100
    this.rot[i] = this.rng() * Math.PI * 2
    this.dirty = true
  }

  /** 谁的脚底（找不到为 null） */
  private foot(id: string): { pos: THREE.Vector3; r: number } | null {
    for (const c of this.g.combat?.list ?? []) if (c.id === id) return { pos: c.pos, r: c.radius }
    if (id === 'player' && this.g.player) return { pos: this.g.player.state.position, r: 0.35 }
    return null
  }

  hit(pos: THREE.Vector3, amount: number, heavy: boolean, outcome: HitOutcome, onPlayer: boolean, target = '', attacker = ''): void {
    if (outcome === 'slid' || outcome === 'immune') return
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return
    const tf = this.foot(target || (onPlayer ? 'player' : ''))
    const af = this.foot(attacker)
    const y = tf ? tf.pos.y : pos.y - 1
    // 墨顺着这一下的方向溅出去：落在挨打的那一边的后面一点（不藏在脚底下）
    let dx = 0
    let dz = 0
    if (tf && af) {
      dx = tf.pos.x - af.pos.x
      dz = tf.pos.z - af.pos.z
    }
    const dl = Math.hypot(dx, dz)
    const a = dl > 1e-3 ? Math.atan2(dz, dx) + (this.rng() - 0.5) * 2.6 : this.rng() * Math.PI * 2
    const out = (tf ? tf.r : 0.3) + 0.25 + this.rng() * 0.45
    const bx = (tf ? tf.pos.x : pos.x) + Math.cos(a) * out
    const bz = (tf ? tf.pos.z : pos.z) + Math.sin(a) * out
    if (outcome === 'guarded' || outcome === 'parried') {
      // 挡住、接住：只溅下几点
      this.add(bx, y, bz, 0.4, 0.5, 1)
      return
    }
    const k = Math.min(1, Math.max(0.2, amount / 20))
    const r = (heavy ? 0.95 : 0.62) * (0.8 + 0.4 * k)
    // 打在主角身上：墨是淡的（形散了一点，不是血）
    this.add(bx, y, bz, r, onPlayer ? 0.42 : 0.8, 0)
  }

  plunge(pos: THREE.Vector3, height: number): void {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return
    this.add(pos.x, pos.y, pos.z, Math.min(1.6, 0.9 + height * 0.05), 0.85, 2)
  }

  update(dt: number, cap: number): void {
    this.capacity = cap
    const rain = U.uRain.value as number
    const fade = Math.exp(-(DRY_FADE + RAIN_FADE * rain) * dt)
    let alive = 0
    let moving = false
    const lim = Math.min(MAX, cap)
    for (let i = 0; i < MAX; i++) {
      if (this.ink[i] <= 0) continue
      // 画质降了一档：超出新容量的旧墨迹收掉
      if (i >= lim) {
        this.ink[i] = 0
        this.dirty = true
        continue
      }
      this.age[i] += dt
      this.ink[i] *= fade
      if (rain > 0.01) this.wet[i] = Math.min(1, this.wet[i] + dt * rain * 0.05)
      if (this.ink[i] < 0.015) {
        this.ink[i] = 0
        this.dirty = true
        continue
      }
      if (this.age[i] < BLOOM + 0.1) moving = true
      alive++
    }
    if (!alive) {
      if (U.uMarkMap.value.z !== 0) U.uMarkMap.value.z = 0
      return
    }
    // 墨迹图跟着主角走（4 米一格）
    const p = this.g.player?.state.position
    if (p) {
      const cx = Math.round(p.x / SNAP) * SNAP
      const cz = Math.round(p.z / SNAP) * SNAP
      if (cx !== this.center.x || cz !== this.center.z || Math.abs(p.y - this.center.y) > 16) {
        this.center.set(cx, Math.round(p.y), cz)
        this.dirty = true
      }
    }
    this.redrawIn -= dt
    if (!(this.dirty || moving || this.redrawIn <= 0)) return
    this.redrawIn = rain > 0.01 ? 0.1 : 0.5
    this.dirty = false
    this.draw()
  }

  /** 调试：墨迹图上世界坐标 (x, z) 那一格的值 [墨, 水线, 高度编码, 1]（没有图时 null） */
  probe(x: number, z: number): number[] | null {
    if (!this.rt || U.uMarkMap.value.z === 0) return null
    const m = U.uMarkMap.value
    const u = (x - m.x) / m.z + 0.5
    const v = 0.5 - (z - m.y) / m.z
    if (u < 0 || v < 0 || u >= 1 || v >= 1) return null
    const buf = new Uint8Array(4)
    this.g.renderer.readRenderTargetPixels(this.rt, Math.floor(u * RES), Math.floor(v * RES), 1, 1, buf)
    return Array.from(buf, (h) => +(h / 255).toFixed(3))
  }

  private draw(): void {
    const r = this.g.renderer
    if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(RES, RES, {
        type: THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      })
      this.rt.texture.name = 'combat-marks'
      U.uMarkTex.value = this.rt.texture
    }
    const c = this.center
    let n = 0
    const A1 = this.a1.array as Float32Array
    const A2 = this.a2.array as Float32Array
    const A3 = this.a3.array as Float32Array
    for (let i = 0; i < MAX; i++) {
      if (this.ink[i] <= 0) continue
      const dx = this.x[i] - c.x
      const dz = this.z[i] - c.z
      if (Math.abs(dx) > SIZE / 2 + 2 || Math.abs(dz) > SIZE / 2 + 2) continue
      const bloom = Math.min(1, this.age[i] / BLOOM)
      const b = 1 - (1 - bloom) * (1 - bloom) * (1 - bloom)
      A1.set([this.x[i], this.z[i], this.r[i], this.rot[i]], n * 4)
      A2.set([this.ink[i], this.seed[i], b, Math.min(1, Math.max(0, (this.y[i] - c.y) / 64 + 0.5))], n * 4)
      A3.set([this.wet[i], this.kind[i], 0], n * 3)
      n++
    }
    this.geo.instanceCount = n
    this.a1.needsUpdate = this.a2.needsUpdate = this.a3.needsUpdate = true
    this.cam.position.set(c.x, 5, c.z)
    this.cam.lookAt(c.x, 0, c.z)
    this.cam.updateMatrixWorld()
    const prevTarget = r.getRenderTarget()
    const prevClear = r.getClearColor(this.prevClear)
    const prevAlpha = r.getClearAlpha()
    r.setRenderTarget(this.rt)
    r.setClearColor(0x000000, 0)
    r.clear(true, false, false)
    if (n) r.render(this.scene, this.cam)
    r.setRenderTarget(prevTarget)
    r.setClearColor(prevClear, prevAlpha)
    U.uMarkMap.value.set(c.x, c.z, n ? SIZE : 0, c.y)
  }
}
