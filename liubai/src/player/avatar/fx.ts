// 旅人身上带出来的几样小东西：从高处落地时脚下“噗”地晕开一团墨，溅出几点墨星；
// 出水时身上甩下几滴水，袍摆还要滴答一会儿；游水时每划一下，水面上漾开两圈细墨线，身后拖出一道“人”字形的水痕。
// 都是透明笔触（不勾线），在世界坐标里，几十个面片一次画完。

import * as THREE from 'three'
import { makeStrokeMaterial } from '../../render/materials'

/** 同时存在的面片上限 */
const N = 96

const KIND_PUFF = 0
const KIND_SPOT = 1
const KIND_DROP = 2
const KIND_RING = 3
const KIND_WAKE = 4

interface Particle {
  kind: number
  /** 平躺的笔触（水痕）在水面上的朝向（弧度） */
  angle?: number
  age: number
  life: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  /** 落到这个高度就停住（地面或水面） */
  floor: number
  size0: number
  size1: number
  seed: number
  gravity: number
  drag: number
}

const VERT = /* glsl */ `
void vertLocal(inout vec3 p, inout vec3 n) {
  // 大小藏在法线的 x 里，摆法藏在 y 里：0 正对镜头的圆片，1 正对镜头的扁片（墨团贴着地面铺开），2 平躺在水面上（水纹），
  // 3 平躺在水面上、按 z 里的角度转过去的细长条（水痕）
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec2 c = uv * 2.0 - 1.0;
  if (n.y > 2.5) {
    right = vec3(cos(n.z), 0.0, sin(n.z));
    up = vec3(-sin(n.z), 0.0, cos(n.z));
    c *= vec2(1.0, 0.22);
  } else if (n.y > 1.5) {
    right = vec3(1.0, 0.0, 0.0);
    up = vec3(0.0, 0.0, 1.0);
  } else if (n.y > 0.5) c *= vec2(1.45, 0.75);
  p += (right * c.x + up * c.y) * n.x;
  n = vec3(0.0, 1.0, 0.0);
}
`

const FRAG = /* glsl */ `
vec4 stroke() {
  vec2 q = vUv * 2.0 - 1.0;
  float age = vColor.r;
  float seed = vColor.g * 61.0;
  float kind = vColor.b * 4.0;
  float r = length(q);
  float n = fbm(q * 2.1 + seed);
  if (kind < 0.5) {
    // 一团淡墨在绢上洇开：轮廓不圆（扭一扭坐标），中间匀、边上一道断断续续的湿痕，被绢丝吃掉一些显出飞白
    vec2 w = vec2(fbm(q * 1.6 + seed), fbm(q * 1.6 + seed + 5.3)) - 0.5;
    float r2 = length(q + w * 0.55);
    float edge = 0.74 + 0.16 * n;
    float body = smoothstep(edge, edge - 0.32, r2);
    float wet = smoothstep(edge - 0.16, edge - 0.04, r2) * smoothstep(edge + 0.02, edge - 0.04, r2);
    wet *= smoothstep(0.38, 0.62, fbm(q * 3.0 + seed * 2.3));
    float dry = smoothstep(0.28, 0.6, fbm(q * vec2(5.0, 2.2) + seed * 1.7 + age * 0.6) + 0.2);
    float fade = pow(1.0 - age, 2.0) * smoothstep(0.0, 0.05, age);
    // 中间要淡（只是绢被洇湿了一点），湿痕那一圈才是“墨”；太浓就成了一块脏
    float a = (body * 0.15 + wet * 0.32) * dry * fade;
    return vec4(mix(INK_WARM, INK, wet * 0.8), a);
  } else if (kind < 1.5) {
    // 墨点：浓、边缘不圆
    float edge = 0.55 + 0.4 * n;
    float a = smoothstep(edge, edge - 0.18, r) * (1.0 - smoothstep(0.65, 1.0, age)) * 0.9;
    return vec4(INK, a);
  }
  if (kind < 2.5) {
    // 水滴：白粉点心，一圈细墨勾边
    float ring = smoothstep(0.5, 0.68, r) * smoothstep(1.0, 0.82, r);
    float fill = smoothstep(0.72, 0.5, r);
    float a = max(ring * 0.75, fill * 0.55) * (1.0 - smoothstep(0.55, 1.0, age));
    return vec4(mix(C_WHITE, INK_WARM, ring), a);
  }
  if (kind > 3.5) {
    // 水痕：一笔细长、微弯的淡墨，两头尖，中间被绢丝吃掉几处；越往后越淡越散
    float bend = 0.18 * (vColor.g - 0.5);
    float d = abs(q.y - bend * (q.x * q.x - 0.4));
    float w = 0.2 * (1.0 - 0.5 * age);
    float body = smoothstep(w, w * 0.25, d) * smoothstep(1.0, 0.45, abs(q.x));
    float brk = smoothstep(0.3, 0.55, fbm(vec2(q.x * 2.4 + seed, seed * 0.7)));
    float a = body * brk * pow(1.0 - age, 1.6) * smoothstep(0.0, 0.12, age) * 0.5;
    return vec4(INK_WARM, a);
  }
  // 水纹：两圈断断续续的细墨线，往外漾开、越漾越淡
  vec2 dir = q / max(r, 1.0e-3);
  float brk = smoothstep(0.36, 0.58, fbm(dir * 1.7 + seed));
  float w = 0.032 * (1.0 - 0.45 * age);
  float l1 = smoothstep(w, 0.0, abs(r - 0.86));
  float l2 = smoothstep(w * 0.8, 0.0, abs(r - 0.6)) * 0.55 * (1.0 - age);
  float a = max(l1, l2) * brk * pow(1.0 - age, 1.4) * smoothstep(0.0, 0.1, age) * 0.6;
  return vec4(INK_WARM, a);
}
`

export class BodyFx {
  readonly mesh: THREE.Mesh
  private ps: Particle[] = []
  private posAttr: THREE.BufferAttribute
  private colAttr: THREE.BufferAttribute
  private nrmAttr: THREE.BufferAttribute
  private rng = 777

  constructor() {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(N * 4 * 3)
    const col = new Float32Array(N * 4 * 3)
    const nrm = new Float32Array(N * 4 * 3)
    const uv = new Float32Array(N * 4 * 2)
    const idx: number[] = []
    for (let i = 0; i < N; i++) {
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8)
      const b = i * 4
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3)
    }
    this.posAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)
    this.colAttr = new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage)
    this.nrmAttr = new THREE.BufferAttribute(nrm, 3).setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('position', this.posAttr)
    g.setAttribute('color', this.colAttr)
    g.setAttribute('normal', this.nrmAttr)
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    g.setIndex(idx)
    g.setDrawRange(0, 0)
    const mat = makeStrokeMaterial({ name: 'avatar-fx', fragment: FRAG, vertex: VERT, vertexColors: true })
    this.mesh = new THREE.Mesh(g, mat)
    this.mesh.name = 'avatar-fx'
    this.mesh.frustumCulled = false
    // 粒子本身就在世界坐标里：不跟着旅人的根节点走
    this.mesh.matrixAutoUpdate = false
    this.mesh.matrixWorldAutoUpdate = false
    this.mesh.visible = false
    this.mesh.renderOrder = 2
  }

  private rand(): number {
    this.rng = (Math.imul(this.rng, 1664525) + 1013904223) | 0
    return (this.rng >>> 0) / 4294967296
  }

  private spawn(p: Omit<Particle, 'age' | 'seed'>): void {
    // 输入是怪值（NaN、无穷、离谱的速度）就不放
    const sum = p.x + p.y + p.z + p.vx + p.vy + p.vz + p.floor + p.life
    if (!Number.isFinite(sum) || Math.abs(p.vx) + Math.abs(p.vy) + Math.abs(p.vz) > 200) return
    if (this.ps.length >= N) this.ps.shift()
    this.ps.push({ ...p, age: 0, seed: this.rand() })
  }

  /** 重落地：脚下晕开一团墨。strength 0..1 */
  puff(at: THREE.Vector3, strength: number): void {
    const k = Math.max(0, Math.min(1, strength))
    const blobs = 4 + Math.round(4 * k)
    const a0 = this.rand() * Math.PI * 2
    for (let i = 0; i < blobs; i++) {
      const a = a0 + (i / blobs) * Math.PI * 2 + (this.rand() - 0.5) * 0.6
      const sp = 1.2 + 1.8 * k * (0.6 + 0.4 * this.rand())
      const r0 = 0.12 + 0.1 * this.rand()
      this.spawn({
        kind: KIND_PUFF,
        life: 0.85 + 0.45 * this.rand() + 0.3 * k,
        x: at.x + Math.cos(a) * r0,
        y: at.y + 0.12,
        z: at.z + Math.sin(a) * r0,
        vx: Math.cos(a) * sp,
        vy: 0.35 + 0.5 * this.rand(),
        vz: Math.sin(a) * sp,
        floor: at.y + 0.08,
        size0: 0.14 + 0.05 * k,
        size1: 0.34 + 0.22 * k + 0.1 * this.rand(),
        gravity: 0,
        drag: 3.2,
      })
    }
    // 正中一团大的，慢慢化开
    this.spawn({
      kind: KIND_PUFF,
      life: 1.0 + 0.3 * k,
      x: at.x,
      y: at.y + 0.18,
      z: at.z,
      vx: 0,
      vy: 0.25,
      vz: 0,
      floor: at.y + 0.1,
      size0: 0.25,
      size1: 0.5 + 0.25 * k,
      gravity: 0,
      drag: 2,
    })
    const spots = 3 + Math.round(4 * k)
    for (let i = 0; i < spots; i++) {
      const a = this.rand() * Math.PI * 2
      const sp = 1.6 + 2.6 * this.rand() * (0.5 + k)
      this.spawn({
        kind: KIND_SPOT,
        life: 0.55 + 0.35 * this.rand(),
        x: at.x,
        y: at.y + 0.08,
        z: at.z,
        vx: Math.cos(a) * sp,
        vy: 1.6 + 2.2 * this.rand() * (0.5 + k),
        vz: Math.sin(a) * sp,
        floor: at.y + 0.02,
        size0: 0.018 + 0.017 * this.rand(),
        size1: 0.022 + 0.02 * this.rand(),
        gravity: 13,
        drag: 0.5,
      })
    }
  }

  /** 甩下几滴水。from 是旅人脚底，vel 是旅人当时的速度 */
  drops(from: THREE.Vector3, vel: THREE.Vector3, count: number, spread: number, floor: number, y0 = 0.3, y1 = 1.05): void {
    for (let i = 0; i < count; i++) {
      const a = this.rand() * Math.PI * 2
      const r = 0.16 + 0.12 * this.rand()
      const out = spread * (0.4 + 0.6 * this.rand())
      this.spawn({
        kind: KIND_DROP,
        life: 0.5 + 0.4 * this.rand(),
        x: from.x + Math.cos(a) * r,
        y: from.y + y0 + (y1 - y0) * this.rand(),
        z: from.z + Math.sin(a) * r,
        vx: vel.x * 0.35 + Math.cos(a) * out,
        vy: vel.y * 0.2 + 0.4 + spread * this.rand(),
        vz: vel.z * 0.35 + Math.sin(a) * out,
        floor,
        size0: 0.03 + 0.015 * this.rand(),
        size1: 0.026,
        gravity: 11,
        drag: 0.3,
      })
    }
  }

  /** 水面上漾开一圈水纹。at 在水面上 */
  ripple(at: THREE.Vector3, size: number): void {
    this.spawn({
      kind: KIND_RING,
      life: 1.3 + 0.3 * this.rand(),
      x: at.x,
      y: at.y + 0.02,
      z: at.z,
      vx: 0,
      vy: 0,
      vz: 0,
      floor: at.y,
      size0: 0.2 * size,
      size1: 1.0 * size,
      gravity: 0,
      drag: 0,
    })
  }

  /**
   * 游水时身后的“人”字水痕：在头的两侧各放一小笔，顺着人字的一撇一捺摆好，往外慢慢漂开。
   * 人往前游、笔触留在原地往外散，连起来就是一个张开的“人”字。at 在水面上，yaw 是游的方向。
   */
  wake(at: THREE.Vector3, yaw: number, speed: number): void {
    const k = Math.max(0, Math.min(1, speed / 4.5))
    const fx = -Math.sin(yaw)
    const fz = -Math.cos(yaw)
    // 笔触往外漂的速度；人字一撇的斜度就是 外漂 / 游速，笔触顺着这个斜度摆，前后几笔才连得成一条线
    const out = 0.8 + 0.5 * k
    const spread = out / Math.max(1, speed)
    for (const sd of [-1, 1]) {
      const ox = -fz * sd
      const oz = fx * sd
      const bx = -fx + ox * spread
      const bz = -fz + oz * spread
      this.spawn({
        kind: KIND_WAKE,
        angle: Math.atan2(bz, bx),
        life: 1.2 + 0.5 * k + 0.25 * this.rand(),
        x: at.x + ox * 0.2 - fx * 0.15 + (this.rand() - 0.5) * 0.06,
        y: at.y + 0.015,
        z: at.z + oz * 0.2 - fz * 0.15 + (this.rand() - 0.5) * 0.06,
        vx: ox * out,
        vy: 0,
        vz: oz * out,
        floor: at.y,
        size0: 0.3 + 0.1 * k,
        size1: 0.5 + 0.25 * k,
        gravity: 0,
        drag: 0.5,
      })
    }
  }

  update(dt: number): void {
    const ps = this.ps
    if (dt > 0) {
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i]
        p.age += dt / p.life
        if (!(p.age < 1)) {
          ps.splice(i, 1)
          continue
        }
        const k = Math.exp(-p.drag * dt)
        p.vx *= k
        p.vz *= k
        p.vy = p.vy * k - p.gravity * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.z += p.vz * dt
        if (p.y < p.floor) {
          // 落下来就停住，在原地化掉
          p.y = p.floor
          p.vx = p.vy = p.vz = 0
          if (p.kind !== KIND_PUFF) p.age = Math.max(p.age, 0.7)
        }
      }
    }
    const pos = this.posAttr.array as Float32Array
    const col = this.colAttr.array as Float32Array
    const nrm = this.nrmAttr.array as Float32Array
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]
      const e = 1 - (1 - p.age) * (1 - p.age)
      const size = p.size0 + (p.size1 - p.size0) * e
      for (let v = 0; v < 4; v++) {
        const o = (i * 4 + v) * 3
        pos[o] = p.x
        pos[o + 1] = p.y + (p.kind === KIND_PUFF ? size * 0.4 : 0)
        pos[o + 2] = p.z
        col[o] = p.age
        col[o + 1] = p.seed
        col[o + 2] = p.kind / 4
        nrm[o] = size
        nrm[o + 1] = p.kind === KIND_PUFF ? 1 : p.kind === KIND_RING ? 2 : p.kind === KIND_WAKE ? 3 : 0
        nrm[o + 2] = p.angle ?? 0
      }
    }
    this.posAttr.needsUpdate = true
    this.colAttr.needsUpdate = true
    this.nrmAttr.needsUpdate = true
    this.mesh.geometry.setDrawRange(0, ps.length * 6)
    this.mesh.visible = ps.length > 0
    this.mesh.matrixWorld.identity()
  }

  clear(): void {
    this.ps.length = 0
    this.update(0)
  }
}
