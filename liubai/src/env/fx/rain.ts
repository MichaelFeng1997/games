// 雨：斜斜的墨线，顺着风；地上溅起一个个小小的“丷”。水面上的涟漪在水的着色器里。
//
// 雨丝是一盒子跟着相机走的线（近的一层细短、远的一层长而淡），位置在顶点着色器里按时间推、按盒子折回，CPU 不管。
// 雨势 uRain 决定有多少根是“开着”的。

import { makeStrokeMaterial } from '../../render/materials'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry } from './lib'
import type { Game } from '../../core/types'
import { mulberry32 } from '../../core/math'

const DROPS = 1400
const SPLASHES = 260

export function createRain(g: Game): void {
  const rng = mulberry32(7123)

  // ── 雨丝 ──
  {
    const { geo, data } = instanced(quadGeometry(), DROPS, { aDrop: 4 })
    const a = data.aDrop.array as Float32Array
    for (let i = 0; i < DROPS; i++) a.set([rng(), rng(), rng(), rng()], i * 4)
    const mat = makeStrokeMaterial({
      name: 'fx-rain',
      vertex: /* glsl */ `
attribute vec4 aDrop;
out vec4 vFx;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float far = step(0.72, aDrop.w);
  vec3 box = mix(vec3(46.0, 28.0, 46.0), vec3(190.0, 80.0, 190.0), far);
  float fall = mix(11.0, 14.0, fract(aDrop.w * 5.31));
  // 画里的雨是斜的：风再小也斜一点，风大斜得多；阵风过处更斜
  vec3 c = cameraPosition;
  float gust = lbGust(c.xz);
  float side = 2.2 + 7.5 * uWind.z * (0.6 + 0.6 * gust);
  vec3 vel = vec3(uWind.x * side, -fall, uWind.y * side);
  vec3 q = aDrop.xyz * box + vel * uTime;
  vec3 rel = mod(q - c + box * 0.5, box) - box * 0.5;
  // 远的一层不往近处放
  vec3 center = c + rel;
  float dist = length(rel);
  float len = mix(1.5, 6.5, far) * (0.75 + 0.5 * fract(aDrop.w * 13.7));
  vec3 dir = normalize(vel);
  vec3 toCam = rel / max(dist, 1e-3) * -1.0;
  vec3 sideV = normalize(cross(dir, toCam) + 1e-5);
  float w = max(0.006, fxPx(dist) * mix(0.75, 1.0, far));
  wp = center + dir * (position.x * 0.5 * len) + sideV * position.y * w;
  float on = step(fract(aDrop.w * 31.7), uRain * 1.05);
  float a = on * smoothstep(1.5, 4.0, dist) * mix(1.0, smoothstep(30.0, 60.0, dist), far);
  // 太贴着地的不画（落进地里的半截）
  a *= smoothstep(-0.5, 0.5, center.y - fxGround(center.xz));
  vFx = vec4(position.x * 0.5 + 0.5, position.y, a, far);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
vec4 stroke() {
  // 笔头重、笔尾轻；两头尖
  float u = vFx.x;
  float body = smoothstep(0.0, 0.25, u) * (1.0 - smoothstep(0.7, 1.0, u));
  float edge = 1.0 - smoothstep(0.35, 1.0, abs(vFx.y));
  float a = body * edge * vFx.z * mix(0.42, 0.20, vFx.w);
  return vec4(INK_WARM, a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-rain'))
  }

  // ── 溅起的小水花 ──
  {
    const { geo, data } = instanced(quadGeometry(), SPLASHES, { aSpl: 4 })
    const a = data.aSpl.array as Float32Array
    for (let i = 0; i < SPLASHES; i++) a.set([rng(), rng(), rng(), rng()], i * 4)
    const mat = makeStrokeMaterial({
      name: 'fx-splash',
      vertex: /* glsl */ `
attribute vec4 aSpl;
out vec4 vFx;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float cyc = uTime * (1.6 + aSpl.z) + aSpl.w * 10.0;
  float id = floor(cyc);
  float age = fract(cyc);
  vec2 h = hash22(aSpl.xy * 91.7 + id * 0.731);
  float r = 1.5 + sqrt(h.x) * 24.0;
  float an = h.y * 6.2831853;
  vec2 xz = cameraPosition.xz + vec2(cos(an), sin(an)) * r;
  float gy = fxGround(xz);
  float onLand = step(uLakeLevel + 0.08, gy);
  vec3 c = vec3(xz.x, gy + 0.04, xz.y);
  float dist = distance(c, cameraPosition);
  float s = max(0.07, fxPx(dist) * 4.0);
  wp = c + fxCamRight() * position.x * s + vec3(0.0, 1.0, 0.0) * (position.y * 0.5 + 0.5) * s;
  float on = onLand * step(fract(aSpl.w * 17.3), uRain);
  vFx = vec4(position.xy, age, on * (1.0 - smoothstep(14.0, 26.0, r)));
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
float seg(vec2 p, vec2 a, vec2 b, float w) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return 1.0 - smoothstep(w * 0.5, w, length(pa - ba * h));
}
vec4 stroke() {
  // “丷”：两笔从落点往上撇开，长得快、散得也快
  vec2 p = vec2(vFx.x, vFx.y * 0.5 + 0.5);
  float age = vFx.z;
  float grow = smoothstep(0.0, 0.25, age);
  float k = seg(p, vec2(-0.12, 0.05), vec2(-0.45, 0.15 + 0.55 * grow), 0.16);
  k = max(k, seg(p, vec2(0.12, 0.05), vec2(0.45, 0.15 + 0.55 * grow), 0.16));
  float a = k * (1.0 - smoothstep(0.3, 0.6, age)) * vFx.w * 0.5;
  return vec4(INK_WARM, a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-splash'))
  }
}
