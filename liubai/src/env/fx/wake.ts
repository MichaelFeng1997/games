// 船行过的水：船头分开的两道细墨线（V 字），船尾几笔碎纹，篙入水的一圈涟漪、起篙时滴下的水珠。
// 夜里，这些线落进月亮在水里那一列碎金里时，自己也成了一截截金——船把月影划碎了。
//
// 一个实例化的笔触网格（一次绘制）。每一笔在投放时写好出生的时刻、位置、往外漂的速度，
// 之后的漂开、拉长、变淡全在顶点着色器里按年龄算，CPU 平时不动它。
// 船的样子从 g.boat 读（game/boat.ts）；没有船就什么也不画。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { makeStrokeMaterial } from '../../render/materials'
import { LAKE_LEVEL } from '../../world/heightfield'
import { addRipple } from '../water'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry, touch } from './lib'

const N = 224
const K_LINE = 0
const K_RING = 1
const K_DROP = 2

/** 船头每走这么远投一对线 */
const BOW_STEP = 0.26
/** 船尾每走这么远投一笔碎纹 */
const STERN_STEP = 0.55

export class BoatWake {
  private g: Game
  private aA: THREE.InstancedBufferAttribute
  private aB: THREE.InstancedBufferAttribute
  private aC: THREE.InstancedBufferAttribute
  private next = 0
  private bowAcc = 0
  private sternAcc = 0
  private lastDepth = -1
  private dripT = 0
  private dripLeft = 0
  private rng = mulberry32(4242)
  private lastPos = new THREE.Vector3(NaN, 0, 0)
  private fwd = new THREE.Vector2()
  private right = new THREE.Vector2()

  constructor(g: Game) {
    this.g = g
    const { geo, data } = instanced(quadGeometry(), N, { aA: 4, aB: 4, aC: 4 })
    this.aA = data.aA
    this.aB = data.aB
    this.aC = data.aC
    const mat = makeStrokeMaterial({
      name: 'fx-wake',
      night: false,
      uniforms: { uWakeLevel: { value: LAKE_LEVEL } },
      vertex: /* glsl */ `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
uniform float uWakeLevel;
out vec4 vW;
out vec4 vW2;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float age = uTime - aA.z;
  float life = aA.w;
  float k = age / max(life, 1e-3);
  vW = vec4(0.0);
  vW2 = vec4(0.0);
  if (aC.w <= 0.0 || k < 0.0 || k > 1.0) { wp = vec3(0.0, -1e5, 0.0); return; }
  float kind = aC.z;
  // 往外漂，越漂越慢
  vec2 c = aA.xy + aC.xy * (1.0 - exp(-age * 0.9)) / 0.9;
  float y = uWakeLevel + 0.03;
  float dist = distance(vec3(c.x, y, c.y), cameraPosition);
  if (kind < 0.5) {
    // 一笔细线，平躺在水面上，顺着 aB.xy 的方向，越老越长、越宽、越淡
    vec2 d = normalize(aB.xy + 1e-5);
    vec2 n = vec2(-d.y, d.x);
    float hl = aB.z * (1.0 + 0.9 * k);
    float hw = max(aB.w * (1.0 + 1.2 * k), fxPx(dist) * 0.8);
    wp = vec3(c.x + d.x * position.x * hl + n.x * position.y * hw, y, c.y + d.y * position.x * hl + n.y * position.y * hw);
    vW2 = vec4(aC.w, hl, hw / max(fxPx(dist), 1e-4), aA.z);
  } else if (kind < 1.5) {
    // 一圈涟漪：半径 r0 + 速度 × 年龄
    float r = aB.x + aB.y * age;
    float pad = r * 1.15 + 0.06;
    wp = vec3(c.x + position.x * pad, y, c.y + position.y * pad);
    float hw = max(aB.z, fxPx(dist) * 0.8);
    vW2 = vec4(aC.w, r / pad, hw / pad, aA.z);
  } else {
    // 一滴水：从篙尖落下，落到水面就没了（那一刻另有一圈小涟漪）
    float yy = aB.x + aB.y * age - 4.9 * age * age;
    if (yy < uWakeLevel) { wp = vec3(0.0, -1e5, 0.0); return; }
    float s = max(aB.z, fxPx(dist) * 1.6);
    wp = vec3(c.x, yy, c.y) + fxCamRight() * position.x * s + fxCamUp() * position.y * s * 1.4;
    vW2 = vec4(aC.w, 0.0, 0.0, aA.z);
  }
  vW = vec4(position.x, position.y, k, kind);
}
`,
      fragment: /* glsl */ `
in vec4 vW;
in vec4 vW2;
vec4 stroke() {
  float kind = vW.w;
  float k = vW.z;
  float seed = vW2.w;
  float a = 0.0;
  float along = 0.0;
  if (kind < 0.5) {
    along = vW.x;
    // 起笔、收笔都尖；中间有一两处笔断开（墨不匀）
    float taper = 1.0 - smoothstep(0.35, 1.0, abs(along));
    float across = abs(vW.y);
    float body = 1.0 - smoothstep(0.25, 1.0, across);
    float brk = smoothstep(0.18, 0.45, vnoise(vec2(along * 2.6 + seed * 13.1, seed * 7.3)));
    a = taper * body * mix(0.35, 1.0, brk);
  } else if (kind < 1.5) {
    float r = length(vW.xy);
    float w = vW2.z;
    float ring = 1.0 - smoothstep(w * 0.4, w, abs(r - vW2.y));
    // 圈不是满的：一两处断开
    float ang = atan(vW.y, vW.x);
    float gap = smoothstep(0.2, 0.55, vnoise(vec2(ang * 1.6 + seed * 5.0, seed)));
    a = ring * mix(0.25, 1.0, gap);
  } else {
    float r = length(vW.xy);
    a = 1.0 - smoothstep(0.45, 0.9, r);
  }
  float fade = (1.0 - k) * (1.0 - k * 0.6);
  a *= vW2.x * fade;
  if (a <= 0.004) return vec4(0.0);

  // 白天：淡墨；水珠是一点白
  vec3 day = kind > 1.5 ? C_WHITE : INK_WARM;
  float dayA = kind > 1.5 ? 0.85 : 0.5;
  // 夜里：泥金（或银）线；落在月亮那一列光里的，亮成一截截金
  vec3 nightC = lbNight(INK_WARM);
  float nightA = 0.55;
  vec3 rd = normalize(vWorldPos - uCamPos);
  vec3 rr3 = vec3(rd.x, -rd.y, rd.z);
  vec3 L1 = uMoonDir;
  vec2 lh = normalize(L1.xz + 1e-5);
  vec2 rh = normalize(rr3.xz + 1e-5);
  float colW = mix(0.9993, 0.9965, smoothstep(0.0, 0.5, L1.y));
  float column = smoothstep(colW - 0.006, colW + 0.0015, dot(lh, rh)) * (1.0 - smoothstep(0.08, 0.4, abs(rr3.y - L1.y)));
  // 一截截：沿着笔画切开，长短不一
  float cut = step(0.38, hash12(vec2(floor(along * 3.0 + seed * 17.0), seed)));
  float glint = column * smoothstep(0.5, 0.9, uNight) * (1.0 - uRain) * mix(0.35, 1.0, cut);
  nightC = mix(nightC, C_GOLD_BRIGHT * 1.1, glint);
  nightA = mix(nightA, 1.0, glint);
  vec3 col = mix(day, nightC, uNight);
  return vec4(col, a * mix(dayA, nightA, uNight));
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-wake', 6))
  }

  private put(kind: number, x: number, z: number, birth: number, life: number, b0: number, b1: number, b2: number, b3: number, vx: number, vz: number, strength: number): void {
    const i = this.next
    this.next = (this.next + 1) % N
    const A = this.aA.array as Float32Array
    const B = this.aB.array as Float32Array
    const C = this.aC.array as Float32Array
    A[i * 4] = x
    A[i * 4 + 1] = z
    A[i * 4 + 2] = birth
    A[i * 4 + 3] = life
    B[i * 4] = b0
    B[i * 4 + 1] = b1
    B[i * 4 + 2] = b2
    B[i * 4 + 3] = b3
    C[i * 4] = vx
    C[i * 4 + 1] = vz
    C[i * 4 + 2] = kind
    C[i * 4 + 3] = strength
    touch(this.aA, i)
    touch(this.aB, i)
    touch(this.aC, i)
  }

  /** 一圈涟漪（可以晚一点才出现：birth 在将来） */
  ring(x: number, z: number, r0: number, speed: number, life: number, strength: number, delay = 0): void {
    this.put(K_RING, x, z, this.g.time + delay, life, r0, speed, 0.02, 0, 0, 0, strength)
  }

  update(dt: number): void {
    const g = this.g
    const b = g.boat
    if (!b || dt <= 0) return
    const t = g.time
    const r = this.rng
    const sp = b.vel.length()
    const fwd = this.fwd.set(-Math.sin(b.yaw), -Math.cos(b.yaw))
    const right = this.right.set(Math.cos(b.yaw), -Math.sin(b.yaw))
    // 这一帧船挪了多远（瞬移、读档的大跳不算）
    let moved = 0
    if (Number.isFinite(this.lastPos.x)) moved = Math.hypot(b.pos.x - this.lastPos.x, b.pos.z - this.lastPos.z)
    if (moved > 3) moved = 0
    this.lastPos.copy(b.pos)

    // —— 船头的 V：两道细线往两边分开 ——
    if (sp > 0.25 && b.speed > 0.1) {
      this.bowAcc += moved
      const str = Math.min(1, 0.25 + sp / 3)
      while (this.bowAcc >= BOW_STEP) {
        this.bowAcc -= BOW_STEP
        for (const side of [-1, 1]) {
          // 船头两侧一点；线顺着 V 的臂（往后、往外约 20°）
          const bx = b.bow.x + right.x * side * 0.14 - fwd.x * 0.15
          const bz = b.bow.z + right.y * side * 0.14 - fwd.y * 0.15
          const ax = -fwd.x * 0.94 + right.x * side * 0.34
          const az = -fwd.y * 0.94 + right.y * side * 0.34
          const out = sp * (0.3 + 0.04 * r())
          this.put(K_LINE, bx, bz, t, 2.4 + sp * 0.45, ax, az, 0.3 + 0.06 * sp, 0.02, right.x * side * out - fwd.x * sp * 0.08, right.y * side * out - fwd.y * sp * 0.08, str * (0.75 + 0.25 * r()))
        }
      }
      // —— 船尾：几笔碎纹，横着、短，很快就淡 ——
      this.sternAcc += moved
      while (this.sternAcc >= STERN_STEP) {
        this.sternAcc -= STERN_STEP
        const off = (r() - 0.5) * 0.7
        const sx = b.stern.x + right.x * off - fwd.x * 0.25
        const sz = b.stern.z + right.y * off - fwd.y * 0.25
        const ang = (r() - 0.5) * 0.9
        const dx = right.x * Math.cos(ang) + fwd.x * Math.sin(ang)
        const dz = right.y * Math.cos(ang) + fwd.y * Math.sin(ang)
        this.put(K_LINE, sx, sz, t, 1.3 + r() * 0.6, dx, dz, 0.12 + r() * 0.12, 0.012, right.x * off * 0.3, right.y * off * 0.3, str * 0.7)
      }
    } else {
      this.bowAcc = 0
      this.sternAcc = 0
    }

    // —— 篙：入水一圈涟漪，出水后滴几滴 ——
    const depth = b.poleDepth
    const tip = b.poleTip
    if (depth >= 0 && this.lastDepth < 0 && b.stroke >= 0) {
      // 篙从水面插下去的那一点：篙尖在水下，入水点在它上面（篙是斜的，差不多就在篙尖正上方附近）
      addRipple(tip.x, LAKE_LEVEL, tip.z, t)
      this.ring(tip.x, tip.z, 0.08, 0.55, 1.8, 0.8)
      this.ring(tip.x, tip.z, 0.05, 0.38, 1.5, 0.5, 0.25)
    }
    if (depth < 0 && this.lastDepth >= 0 && b.stroke >= 0) {
      this.dripLeft = 5 + Math.floor(r() * 3)
      this.dripT = 0
      this.ring(tip.x, tip.z, 0.05, 0.4, 1.2, 0.45)
    }
    this.lastDepth = b.stroke >= 0 ? depth : -1
    if (this.dripLeft > 0 && depth < 0) {
      this.dripT -= dt
      if (this.dripT <= 0) {
        this.dripT = 0.06 + r() * 0.1
        this.dripLeft--
        const h = Math.max(0.05, tip.y - LAKE_LEVEL)
        const fall = Math.sqrt((2 * h) / 9.8)
        this.put(K_DROP, tip.x, tip.z, t, fall + 0.05, tip.y, 0, 0.012, 0, 0, 0, 0.9)
        this.ring(tip.x, tip.z, 0.02, 0.3, 0.9, 0.35, fall)
      }
    } else if (depth >= 0) this.dripLeft = 0
  }
}
