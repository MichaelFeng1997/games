// 飘落的东西：松针、阔叶、竹叶、枫叶（有了朱砂才红）、茅屋边的花瓣。
// 只在林子里（和茅屋旁）落；阵风过时多落一些，顺着风飘。
// 实例在相机周围一个盒子里循环投放；离哪片林子近、落什么，由 CPU 每半秒挑出最近的四处来源告诉着色器。

import * as THREE from 'three'
import { mulberry32 } from '../../core/math'
import type { ForestRegion, Game } from '../../core/types'
import { makeStrokeMaterial } from '../../render/materials'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry } from './lib'

const COUNT = 260
const KIND: Record<ForestRegion['kind'], number> = { pine: 0, broadleaf: 1, bamboo: 2, maple: 3, mixed: 1 }
const PETAL = 4

interface Source {
  x: number
  z: number
  r: number
  kind: number
  density: number
}

export class Flutter {
  private g: Game
  private sources: Source[] = []
  private src = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 0))
  private order: number[] = []
  private dist: number[] = []
  private timer = 0

  constructor(g: Game) {
    this.g = g
    for (const f of g.world.layout.forests) {
      this.sources.push({ x: f.center.x, z: f.center.y, r: f.radius, kind: KIND[f.kind], density: f.density })
    }
    const home = g.world.layout.landmarks.find((l) => l.id === 'home') ?? g.world.layout.landmarks.find((l) => l.kind === 'hut')
    if (home) this.sources.push({ x: home.pos.x, z: home.pos.z, r: 20, kind: PETAL, density: 0.9 })

    const rng = mulberry32(5150)
    const { geo, data } = instanced(quadGeometry(), COUNT, { aL: 4 })
    const a = data.aL.array as Float32Array
    for (let i = 0; i < COUNT; i++) a.set([rng(), rng(), rng(), rng()], i * 4)

    const mat = makeStrokeMaterial({
      name: 'fx-flutter',
      uniforms: { uSrc: { value: this.src } },
      vertex: /* glsl */ `
attribute vec4 aL;
uniform vec4 uSrc[4];
out vec4 vFx;
out vec4 vFx2;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 cam = cameraPosition;
  float fall = 0.55 + 0.5 * aL.z;
  float H = 11.0;
  float life = H / fall;
  float cyc = uTime / life + aL.w * 13.0;
  float age = fract(cyc);
  float gen = floor(cyc);
  // 每一轮换一个落点（在相机周围 56 米的盒子里）
  vec2 h = hash22(aL.xy * 91.0 + gen * 0.613);
  vec2 rel = (h - 0.5) * 56.0;
  vec2 base = floor(cam.xz / 56.0) * 56.0;
  vec2 xz0 = cam.xz + mod(base + rel - cam.xz + 28.0, 56.0) - 28.0;
  // 这里落什么：最近的来源
  float best = 0.0;
  float kind = -1.0;
  float top = 9.0;
  for (int i = 0; i < 4; i++) {
    vec4 s = uSrc[i];
    if (s.z <= 0.0) continue;
    float d = distance(xz0, s.xy);
    float w = (1.0 - smoothstep(s.z * 0.75, s.z * 1.05, d)) * fract(s.w);
    if (w > best) {
      best = w;
      kind = floor(s.w);
      top = kind > 3.5 ? 4.5 : kind > 1.5 && kind < 2.5 ? 6.0 : 10.0;
    }
  }
  float gust = lbGust(xz0);
  float amount = best * (0.25 + 0.75 * uWind.z * (0.4 + 0.9 * gust)) * (1.0 - 0.6 * uRain);
  float on = step(fract(aL.x * 37.1 + gen * 0.37), amount);
  // 往下飘，顺风漂，左右摆
  float t = age * life;
  float sway = sin(t * (1.3 + aL.y) + aL.x * 6.28) * (0.6 + 0.4 * aL.z);
  vec2 drift = vec2(uWind.x, uWind.y) * t * uWind.z * (1.2 + 1.8 * gust);
  vec2 xz = xz0 + drift + vec2(-uWind.y, uWind.x) * sway;
  float g = fxGround(xz);
  float y = g + 0.05 + top * (1.0 - age) * (0.6 + 0.4 * aL.y);
  vec3 c = vec3(xz.x, y, xz.y);
  // 翻转：屏幕里转、x 方向按余弦压扁（像在空中翻）
  float spin = t * (1.5 + 2.0 * aL.z) + aL.w * 6.28;
  float flip = cos(t * (2.2 + 1.5 * aL.x));
  // 落地后躺一会儿、淡去
  float land = smoothstep(0.88, 0.94, age);
  flip = mix(flip, 1.0, land);
  spin = mix(spin, aL.w * 6.28, land);
  float size = kind > 3.5 ? 0.075 : kind > 2.5 ? 0.17 : kind > 1.5 ? 0.15 : kind > 0.5 ? 0.12 : 0.1;
  size *= 0.85 + 0.3 * aL.y;
  float cs = cos(spin), sn = sin(spin);
  vec2 q = vec2(position.x * max(abs(flip), 0.15), position.y);
  q = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
  vec3 R = fxCamRight();
  vec3 Up = fxCamUp();
  float dist = distance(c, cam);
  // 远处不小过两三个参考像素（不然一片也看不见）
  size = max(size, fxPx(dist) * 2.5);
  wp = c + (R * q.x + Up * q.y) * size;
  float a = on * smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.93, 1.0, age)) * (1.0 - smoothstep(26.0, 34.0, dist)) * step(0.0, kind);
  vFx = vec4(position.xy, a, kind);
  vFx2 = vec4(sign(flip), aL.yzw);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
in vec4 vFx2;
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
vec4 stroke() {
  if (vFx.z <= 0.0) return vec4(0.0);
  vec2 p = vFx.xy;
  float kind = vFx.w;
  float aa = fwidth(p.x) + 0.02;
  float fill = 0.0;
  float ink = 0.0;
  vec3 col = SILK_LIGHT;
  if (kind < 0.5) {
    // 松针：一对细针
    ink = max(1.0 - smoothstep(0.05, 0.05 + aa, sdSeg(p, vec2(0.0, -0.9), vec2(-0.45, 0.9))),
              1.0 - smoothstep(0.05, 0.05 + aa, sdSeg(p, vec2(0.0, -0.9), vec2(0.4, 0.88))));
    col = mix(INK_WARM, C_MALACHITE, pigCov(PIG_GREEN, vWorldPos) * 0.6);
    return vec4(col, ink * vFx.z * 0.85);
  } else if (kind < 1.5 || (kind > 1.5 && kind < 2.5)) {
    // 阔叶 / 竹叶：一片尖叶，有叶脉
    float slim = kind > 1.5 ? 0.22 : 0.48;
    float y = p.y;
    float hw = slim * (1.0 - y * y) * (1.0 - 0.25 * y);
    float d = abs(p.x) - hw;
    fill = 1.0 - smoothstep(-aa, aa, d);
    float edge = 1.0 - smoothstep(0.0, aa * 1.6, abs(d) - 0.03);
    ink = max(edge * step(abs(y), 1.0), (1.0 - smoothstep(0.02, 0.02 + aa, abs(p.x))) * step(y, 0.85) * step(-1.0, y) * 0.7);
    vec3 leaf = kind > 1.5 ? mix(C_MALACHITE_PALE, C_MALACHITE, 0.4) : mix(C_OCHRE_PALE, C_MALACHITE_PALE, 0.4 + 0.4 * vFx2.y);
    col = mix(SILK_LIGHT, leaf, max(pigCov(PIG_GREEN, vWorldPos), pigCov(PIG_OCHRE, vWorldPos)) * 0.85);
  } else if (kind < 3.5) {
    // 枫叶：五个尖
    float r = length(p);
    float an = atan(p.y, p.x) - 1.5708;
    float lobes = abs(cos(an * 2.5));
    float rad = 0.42 + 0.5 * pow(lobes, 3.0);
    rad *= 1.0 - 0.35 * smoothstep(0.6, 1.0, abs(an) / 3.1416);
    float d = r - rad;
    fill = 1.0 - smoothstep(-aa, aa, d);
    ink = (1.0 - smoothstep(0.0, aa * 1.6, abs(d) - 0.03)) * 0.9;
    ink = max(ink, (1.0 - smoothstep(0.02, 0.02 + aa, abs(p.x))) * step(p.y, 0.1) * step(-0.95, p.y) * 0.8);
    float red = pigCov(PIG_RED, vWorldPos);
    col = mix(mix(SILK_LIGHT, C_OCHRE_PALE, 0.5 * pigCov(PIG_OCHRE, vWorldPos)), mix(C_CINNABAR, C_CINNABAR_PALE, vFx2.y * 0.6), red);
  } else {
    // 花瓣：一片圆瓣，尖头上有个小缺口
    vec2 q = p * vec2(1.0, 0.85);
    float d = length(q - vec2(0.0, -0.1)) - 0.75 + 0.18 * smoothstep(0.65, 0.9, p.y) * (1.0 - smoothstep(0.0, 0.25, abs(p.x)));
    fill = 1.0 - smoothstep(-aa, aa, d);
    ink = (1.0 - smoothstep(0.0, aa * 1.5, abs(d) - 0.025)) * 0.55;
    col = mix(C_WHITE, C_CINNABAR_PALE, 0.25 + 0.45 * pigCov(PIG_RED, vWorldPos));
  }
  vec3 c = mix(col, INK_WARM, ink * 0.85);
  return vec4(c, max(fill, ink) * vFx.z);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-flutter', 6))
  }

  update(dt: number): void {
    this.timer -= dt
    if (this.timer > 0) return
    this.timer = 0.5
    const cam = this.g.camera.position
    // 挑出离相机最近的四处（按到林子边缘的距离）；不分配内存
    const s = this.sources
    const n = s.length
    for (let i = 0; i < n; i++) {
      this.order[i] = i
      this.dist[i] = Math.hypot(s[i].x - cam.x, s[i].z - cam.z) - s[i].r
    }
    for (let i = 0; i < 4; i++) {
      if (i >= n) {
        this.src[i].set(0, 0, 0, 0)
        continue
      }
      let m = i
      for (let j = i + 1; j < n; j++) if (this.dist[this.order[j]] < this.dist[this.order[m]]) m = j
      const tmp = this.order[i]
      this.order[i] = this.order[m]
      this.order[m] = tmp
      const src = s[this.order[i]]
      // w = 种类 + 密度（小数部分）
      this.src[i].set(src.x, src.z, src.r, src.kind + Math.min(0.99, src.density))
    }
  }
}
