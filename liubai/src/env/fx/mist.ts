// 云气：起雾时贴着地面、水面飘的一缕缕留白；瀑布脚下终年升起的水雾；瀑布落处溅起的水沫。
// 雾就是没画的绢：颜色是绢白，边是被水洇开的软边。

import { makeStrokeMaterial } from '../../render/materials'
import { mulberry32 } from '../../core/math'
import type { Game } from '../../core/types'
import { FX_VERT_COMMON, fxMesh, instanced, quadGeometry } from './lib'

const WISPS = 30
const FALL_WISPS = 7
const SPRAY = 46

export function createMist(g: Game): void {
  const rng = mulberry32(2207)
  const falls = g.world.layout.landmarks.filter((l) => l.kind === 'waterfall' && l.end)

  // ── 雾：天气里的（围着相机）+ 瀑布脚下的 ──
  {
    const n = WISPS + falls.length * FALL_WISPS
    const { geo, data } = instanced(quadGeometry(), n, { aW: 4, aF: 4 })
    const w = data.aW.array as Float32Array
    const f = data.aF.array as Float32Array
    for (let i = 0; i < WISPS; i++) {
      w.set([rng(), rng(), rng(), rng()], i * 4)
      f.set([0, 0, 0, 0], i * 4)
    }
    falls.forEach((fl, fi) => {
      for (let j = 0; j < FALL_WISPS; j++) {
        const i = WISPS + fi * FALL_WISPS + j
        w.set([j / FALL_WISPS + rng() * 0.1, rng(), rng(), rng()], i * 4)
        // 瀑布：落点与水帘宽（宽的瀑布雾大）
        f.set([fl.end!.x, fl.end!.y, fl.end!.z, fl.scale ?? 3], i * 4)
      }
    })
    const mat = makeStrokeMaterial({
      name: 'fx-mist',
      vertex: /* glsl */ `
attribute vec4 aW;
attribute vec4 aF;
out vec4 vFx;
out vec4 vFx2;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  vec3 cam = cameraPosition;
  vec3 R = normalize(vec3(fxCamRight().x, 0.0, fxCamRight().z) + 1e-5);
  vec3 c;
  vec2 size;
  float a;
  if (aF.w > 0.0) {
    // 瀑布脚下：一团团水雾慢慢升起、散开
    float cyc = uTime * 0.07 + aW.x;
    float age = fract(cyc);
    vec2 h = hash22(aW.yz * 37.0 + floor(cyc) * 1.37);
    c = aF.xyz + vec3((h.x - 0.5) * aF.w * 2.5, 0.5 + age * (6.0 + aF.w * 3.0), (h.y - 0.5) * aF.w * 1.5 + 1.0);
    c.xz += vec2(uWind.x, uWind.y) * age * 4.0;
    size = vec2(aF.w * 1.6 + 2.0, aF.w * 0.8 + 1.2) * (0.7 + 0.9 * age);
    a = smoothstep(0.0, 0.2, age) * (1.0 - smoothstep(0.45, 1.0, age)) * 0.55 * min(1.0, aF.w / 3.0);
  } else {
    // 天气里的雾：围着相机，顺风慢慢漂
    vec3 box = vec3(300.0, 1.0, 300.0);
    vec3 drift = vec3(uWind.x, 0.0, uWind.y) * uTime * (0.6 + 1.2 * uWind.z);
    vec3 q = vec3(aW.x, 0.0, aW.y) * box + drift;
    vec2 rel = mod(q.xz - cam.xz + box.xz * 0.5, box.xz) - box.xz * 0.5;
    vec2 xz = cam.xz + rel;
    float gy = max(fxGround(xz), uLakeLevel);
    c = vec3(xz.x, gy + 1.5 + aW.z * 9.0, xz.y);
    size = vec2(16.0 + aW.w * 30.0, 3.0 + aW.z * 5.0);
    float d = length(rel);
    a = smoothstep(0.55, 0.95, uMist) * smoothstep(14.0, 40.0, d) * (1.0 - smoothstep(110.0, 150.0, d)) * 0.62;
  }
  wp = c + R * position.x * size.x * 0.5 + vec3(0.0, 1.0, 0.0) * position.y * size.y * 0.5;
  vFx = vec4(position.xy, a, aW.w * 7.0 + aW.z);
  vFx2 = vec4(size, 0.0, 0.0);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
in vec4 vFx2;
vec4 stroke() {
  // 一缕：横长的软团，边被噪声吃掉（像水在绢上洇开的边）
  vec2 p = vFx.xy;
  float n = tfbm(p * vec2(1.3, 0.6) + vFx.w + uTime * 0.01);
  float r = length(p * vec2(1.0, 1.0 + 0.4 * p.x * p.x));
  float body = 1.0 - smoothstep(0.35 + 0.35 * n, 0.95, r + (n - 0.5) * 0.5);
  float a = body * vFx.z * softDepth(4.0);
  return vec4(mix(SILK_LIGHT, C_WHITE, 0.5), a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-mist', 6))
  }

  // ── 水沫：瀑布落处往外溅的点点白 ──
  if (falls.length) {
    const n = SPRAY * falls.length
    const { geo, data } = instanced(quadGeometry(), n, { aS: 4, aF: 4 })
    const s = data.aS.array as Float32Array
    const f = data.aF.array as Float32Array
    falls.forEach((fl, fi) => {
      // 落点往瀑布的方向退一点（水帘落下来的地方）
      for (let j = 0; j < SPRAY; j++) {
        const i = fi * SPRAY + j
        s.set([rng(), rng(), rng(), rng()], i * 4)
        f.set([fl.end!.x, fl.end!.y, fl.end!.z, fl.scale ?? 3], i * 4)
      }
    })
    const mat = makeStrokeMaterial({
      name: 'fx-spray',
      vertex: /* glsl */ `
attribute vec4 aS;
attribute vec4 aF;
out vec4 vFx;
${FX_VERT_COMMON}
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float life = 0.9 + 0.7 * aS.z;
  float cyc = uTime / life + aS.w * 5.0;
  float age = fract(cyc);
  vec2 h = hash22(aS.xy * 53.0 + floor(cyc) * 0.71);
  float an = h.x * 6.2831853;
  float sp = (1.5 + 3.5 * h.y) * min(1.5, aF.w / 3.0 + 0.4);
  vec3 v0 = vec3(cos(an) * sp, 3.0 + 4.0 * fract(h.x * 9.1), sin(an) * sp * 0.7 + sp * 0.3);
  float t = age * life;
  vec3 c = aF.xyz + vec3((h.y - 0.5) * aF.w, 0.2, -0.5) + v0 * t + vec3(0.0, -4.9, 0.0) * t * t;
  vec3 vel = v0 + vec3(0.0, -9.8, 0.0) * t;
  vec3 dir = normalize(vel + 1e-4);
  vec3 toCam = normalize(cameraPosition - c);
  vec3 side = normalize(cross(dir, toCam) + 1e-5);
  float dist = distance(c, cameraPosition);
  float len = 0.25 + 0.1 * length(vel);
  float w = max(0.03, fxPx(dist) * 1.2);
  wp = c + dir * position.x * len * 0.5 + side * position.y * w;
  float a = (1.0 - smoothstep(0.6, 1.0, age)) * step(aF.y - 0.3, c.y);
  vFx = vec4(position.xy, a, h.x);
}
`,
      fragment: /* glsl */ `
in vec4 vFx;
vec4 stroke() {
  float body = 1.0 - smoothstep(0.5, 1.0, length(vFx.xy * vec2(0.9, 1.0)));
  // 白的水点，外面一线淡墨，好在白绢上也看得出
  float rim = smoothstep(0.35, 0.8, length(vFx.xy));
  vec3 c = mix(C_WHITE, INK_WARM, rim * 0.45);
  return vec4(c, body * vFx.z * 0.85);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-spray', 6))
  }
}
