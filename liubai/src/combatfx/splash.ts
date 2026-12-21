// 命中洇开：一下打中，命中点上一团墨像滴在湿纸上一样洇开——先是一点浓墨，
// 边上的纤维把墨一缕缕吸出去，停下来的地方积一线水痕，然后墨淡下去、被纸吃掉。全程不到一秒。
// 按真实时间走（顿的时候也在洇：画面停住了，墨还在纸里走，这是这个游戏的“打击感”）。
//
//   打中疵：浓墨       打中主角：淡墨（形散了一点；不是血，没有红）
//   挡住：一圈干笔的碎墨   接住：一道收得很快的墨圈，中间是留白
//   点化：一大团极淡的水墨慢慢化开   褪去：灰墨散开
//
// 一次绘制（实例化，最多 32 团），笔触层（合成之后叠上去，自己对着景物深度判断遮挡）。

import * as THREE from 'three'
import type { Game, HitOutcome } from '../core/types'
import { mulberry32 } from '../core/math'
import { makeStrokeMaterial } from '../render/materials'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry, touch } from '../env/fx/lib'

const MAX = 32
/** 各种的寿命（秒） */
const LIFE = [0.75, 0.7, 0.5, 0.35, 1.8, 1.2]

const KIND = { blight: 0, player: 1, guard: 2, parry: 3, dianhua: 4, fade: 5 } as const

export class Splashes {
  private aS: THREE.InstancedBufferAttribute
  private aT: THREE.InstancedBufferAttribute
  private head = 0
  private born = new Float32Array(MAX).fill(-100)
  private kinds = new Uint8Array(MAX)
  private clock = 0
  private rng = mulberry32(0x73706c)
  private uClock = { value: 0 }

  constructor(g: Game) {
    const { geo, data } = instanced(quadGeometry(), MAX, { aS: 4, aT: 4 })
    this.aS = data.aS
    this.aT = data.aT
    const T = this.aT.array as Float32Array
    for (let i = 0; i < MAX; i++) T.set([-100, 0, 0, 0], i * 4)
    const mat = makeStrokeMaterial({
      name: 'combat-splash',
      uniforms: { uClock: this.uClock },
      vertex: /* glsl */ `
attribute vec4 aS;   // 位置 xyz，大小（米）
// aT：生于（秒），种子，种类，浓淡
attribute vec4 aT;
uniform float uClock;
out vec4 vSp;
out vec4 vSq;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float age = uClock - aT.x;
  int kind = int(aT.z + 0.5);
  float life = kind == 0 ? ${LIFE[0].toFixed(2)} : kind == 1 ? ${LIFE[1].toFixed(2)} : kind == 2 ? ${LIFE[2].toFixed(2)} : kind == 3 ? ${LIFE[3].toFixed(2)} : kind == 4 ? ${LIFE[4].toFixed(2)} : ${LIFE[5].toFixed(2)};
  vec3 cam = cameraPosition;
  // 往相机挪一点：命中点常在疵的身体里或表面上，不挪会被它自己挡住（镜头很近时最多挪一半的距离）
  vec3 tc = cam - aS.xyz;
  float tl = length(tc);
  vec3 c = aS.xyz + tc / max(tl, 1e-3) * min(aS.w * 0.8 + 0.5, tl * 0.5);
  float s = aS.w * (age < 0.0 || age > life ? 0.0 : 1.0);
  wp = c + (fxCamRight() * position.x + fxCamUp() * position.y) * s;
  vSp = vec4(position.xy, age / life, age);
  vSq = aT;
}
`,
      fragment: /* glsl */ `
in vec4 vSp;
in vec4 vSq;
float h1s(float n) { return fract(sin(n) * 43758.5453); }
vec4 stroke() {
  vec2 q = vSp.xy;
  float t = clamp(vSp.z, 0.0, 1.0);
  float age = vSp.w;
  float seed = vSq.y;
  int kind = int(vSq.z + 0.5);
  float amt = vSq.w;
  float d = length(q);
  float ang = atan(q.y, q.x);
  vec2 dir = d > 1e-4 ? q / d : vec2(1.0, 0.0);
  // 沿一个小圆取噪声：随角度变、首尾接得上（没有接缝），圆越大起伏越碎
  vec2 so = vec2(seed * 0.131, seed * 0.077);
  float fib = texture(uNoiseTex, dir * 1.6 + so).r;
  float grain = texture(uNoiseTex, q * 0.21 + seed * 0.13).r;
  vec3 col = INK;
  float a = 0.0;
  if (kind <= 1 || kind >= 4) {
    // 洇开：半径 1 - e^(-age/τ)，越到后来越慢；墨跟着摊薄
    float tau = kind == 4 ? 0.35 : kind == 5 ? 0.22 : 0.075;
    float grow = 1.0 - exp(-age / tau);
    // 外形：五六个云头似的鼓包，再被二维的纸纹推一推——是一团，不是放射的刺
    float lump = texture(uNoiseTex, dir * 0.11 + so).r;
    float lump2 = texture(uNoiseTex, dir * 0.3 + so.yx + 0.5).g;
    float warp = texture(uNoiseTex, q * 0.23 + so * 3.0).g - 0.5;
    float r = (0.2 + 0.5 * grow) * (0.8 + 0.32 * lump + 0.14 * (lump2 - 0.5));
    float dd = d + warp * 0.14 * (0.4 + grow);
    float soft = 0.035 + 0.06 * grow;
    // 纸纤维：只在边上，往外吸出短短的毛（洇得越开越毛），不是从中间炸出来的线；短、疏，近看也不成刺
    float rr = r + (0.015 + 0.05 * grow) * smoothstep(0.55, 0.9, fib);
    float body = smoothstep(rr, rr - soft, dd);
    // 墨分浓淡：中心浓，往外淡，里面有一块块的深浅（不是平涂）
    float core = mix(1.0, 0.5, smoothstep(0.0, r, dd));
    float mott = mix(0.72, 1.0, texture(uNoiseTex, q * 0.33 + so * 2.0).r);
    // 水痕：洇停的地方积一线墨（过了 0.12 秒才出来）
    float rim = exp(-pow((dd - (r - soft * 0.6)) / 0.028, 2.0)) * smoothstep(0.08, 0.28, age) * 0.42;
    // 干的地方先没：大块的、软边的（不是碎点）
    float dry = smoothstep(t * 1.1 - 0.15, t * 1.1 + 0.3, grain + 0.1);
    a = (body * core * mott + rim * body) * dry * (1.0 - smoothstep(0.4, 1.0, t));
    // 甩出去的几点：顺着甩的方向拉长、边是毛的，落得比洇得快、干得也快
    if (kind <= 1) for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float aa = h1s(seed * 13.0 + fi * 2.3) * 6.2832;
      vec2 u = vec2(cos(aa), sin(aa));
      float far = (0.5 + 0.32 * h1s(seed * 7.0 + fi)) * (0.35 + 0.65 * (1.0 - exp(-age / 0.04)));
      float ds = 0.016 + 0.03 * h1s(seed * 3.0 + fi * 1.7);
      vec2 o = q - u * far;
      float along = dot(o, u) / (ds * 1.9);
      float across = dot(o, vec2(-u.y, u.x)) / ds;
      float e = length(vec2(along, across)) + (texture(uNoiseTex, o * 2.2 + fi * 0.37 + so).g - 0.5) * 0.7;
      a = max(a, smoothstep(1.0, 0.6, e) * (1.0 - smoothstep(0.25, 0.7, t)) * 0.95);
    }
    vec3 inkC = kind == 1 ? mix(INK, INK_WARM, 0.5) : kind == 4 ? mix(INK_WARM, SILK, 0.35) : kind == 5 ? mix(INK, SILK, 0.3) : INK;
    a *= kind == 1 ? 0.5 : kind == 4 ? 0.32 : kind == 5 ? 0.45 : 0.85;
    col = inkC;
    // 水晕（命中）：墨团外面一圈洇湿的纸，比墨浅得多。落在纸上是一圈淡淡的水渍；
    // 落在疵墨黑的身子上，墨团本身看不出来，这一圈浅的看得出——墨“炸开”了一下
    if (kind <= 1) {
      float hr = r * (1.1 + 0.18 * grow) + 0.03;
      float halo = smoothstep(hr, hr - 0.05 - 0.1 * grow, dd) * smoothstep(0.0, 0.04, age) * (1.0 - smoothstep(0.12, 0.55, t)) * dry;
      float ha = halo * (kind == 1 ? 0.22 : 0.4) * (1.0 - a);
      col = (inkC * a + mix(SILK, INK_WARM, 0.32) * ha) / max(a + ha, 1e-4);
      a += ha;
    }
  } else if (kind == 2) {
    // 挡：一圈干笔的碎墨，往外炸开
    float r = 0.35 + 0.5 * (1.0 - exp(-age / 0.06));
    float ring = smoothstep(0.16, 0.02, abs(d - r));
    float streak = smoothstep(0.45, 0.75, texture(uNoiseTex, vec2(ang * 1.3 + seed, d * 0.3)).r);
    a = ring * streak * (1.0 - t) * 0.8;
    col = mix(INK, INK_WARM, 0.3);
  } else {
    // 接：一道很快收住的墨圈，中间留白
    float r = 0.25 + 0.65 * (1.0 - exp(-age / 0.04));
    float ring = smoothstep(0.09, 0.0, abs(d - r)) * (0.7 + 0.3 * fib);
    a = ring * 0.95 * (1.0 - t);
    col = INK;
  }
  a *= amt * smoothstep(1.0, 0.85, d) * softDepth(0.25);
  return vec4(col, clamp(a, 0.0, 1.0));
}
`,
    })
    const mesh = fxMesh(geo, mat, 'combat-splash', 6)
    g.scene.add(mesh)
  }

  get count(): number {
    let n = 0
    for (let i = 0; i < MAX; i++) if (this.clock - this.born[i] < LIFE[this.kinds[i]]) n++
    return n
  }

  private add(pos: THREE.Vector3, size: number, kind: number, amt: number): void {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) return
    const i = this.head
    this.head = (this.head + 1) % MAX
    this.born[i] = this.clock
    this.kinds[i] = kind
    ;(this.aS.array as Float32Array).set([pos.x, pos.y, pos.z, size], i * 4)
    ;(this.aT.array as Float32Array).set([this.clock, this.rng() * 50, kind, amt], i * 4)
    touch(this.aS, i)
    touch(this.aT, i)
  }

  hit(pos: THREE.Vector3, amount: number, heavy: boolean, outcome: HitOutcome, onPlayer: boolean): void {
    // 'immune'（让的无敌、受击后的保护期里挨的那一下，也会发 combat:hit）不出墨花：没碰着就是没碰着
    if (outcome === 'slid' || outcome === 'immune') return
    if (outcome === 'guarded') return this.add(pos, 0.7, KIND.guard, 0.9)
    if (outcome === 'parried') return this.add(pos, 0.9, KIND.parry, 1)
    const k = Math.min(1, Math.max(0.25, amount / 20))
    this.add(pos, (heavy ? 0.78 : 0.55) * (0.8 + 0.4 * k), onPlayer ? KIND.player : KIND.blight, 1)
  }

  resolve(pos: THREE.Vector3, how: 'dianhua' | 'fade'): void {
    const p = pos.clone()
    p.y += 0.6
    this.add(p, how === 'dianhua' ? 2.2 : 1.4, how === 'dianhua' ? KIND.dianhua : KIND.fade, 1)
  }

  update(dt: number): void {
    this.clock += dt
    this.uClock.value = this.clock
  }
}
