// 旅人身体的材质：顶点着色器里做蒙皮和袖子的垂坠，片元着色器里按部位上色。
//
// 上色的道理：画师把这个小人是画完了的——白袍用蛤粉，所以没有颜料时也是墨线加白；
// 找到颜料后，赭石暖了斗笠、皮肤和葫芦，石青进了领缘、袖缘、腰带和裤子，
// 石绿只在伞带上一道，朱砂是笠后的两根飘带（和伞），泥金只勾笠檐一线。
//
// 战斗：
//   · 形掉了，人就“画得淡了”：勾线变浅、断续，颜色往纸里退（uAvatarFx.y，combat-fx 按 1 - 形/上限 平滑写）；
//     挨打那一下整个人淡一跳（uAvatarFx.z），不闪红。
//   · 落白（state.fade → uAvatarFx.x）：人一块块化进纸里，化开的边上先褪成纸色、再没了。
//   · makeCharcoalMaterial：同一套蒙皮的炭稿材质（让开时留下的替身、残稿），勾线分组 244。

import * as THREE from 'three'
import { makePaintMaterial } from '../../render/materials'
import { DIM, ID_BASE, ID_SPAN, J } from './consts'

export interface BodyUniforms {
  uBones: { value: Float32Array }
  /** 两只袖子的垂向（模型空间，xyz）和鼓风量（w） */
  uSleeve: { value: THREE.Vector4[] }
  /** 远处减弱内部线条用：模型到相机的距离 */
  uFlutter: { value: number }
}

const VERT = /* glsl */ `
in vec4 aSkinIdx;
in vec4 aSkinW;
in vec4 aTag;
in vec4 aAux;
in vec3 aRad;
uniform mat4 uBones[${J.COUNT}];
uniform vec4 uSleeve[2];
uniform float uFlutter;
out vec3 vRest;
out vec4 vTag;

void vertLocal(inout vec3 p, inout vec3 n) {
  vRest = p;
  vTag = aTag;
  mat4 m = uBones[int(aSkinIdx.x)] * aSkinW.x;
  if (aSkinW.y > 0.0) m += uBones[int(aSkinIdx.y)] * aSkinW.y;
  if (aSkinW.z > 0.0) m += uBones[int(aSkinIdx.z)] * aSkinW.z;
  if (aSkinW.w > 0.0) m += uBones[int(aSkinIdx.w)] * aSkinW.w;
  vec3 sp = (m * vec4(p, 1.0)).xyz;
  vec3 sn = normalize(mat3(m) * n);

  if (aAux.x > 0.5) {
    // 袖子。g 是袖袋摆锤的方向（静止时朝下，跑起来往后飘）。
    //  · 手臂横着：朝下的那半边袖筒垂成一个袋；
    //  · 手臂垂着：袖袋那一侧比手腕长出一截，成一个斜的袖角；
    //  · 手臂举过头：袖口顺着手臂滑向肘部。
    float right = step(1.5, aAux.x);
    vec4 sl = right > 0.5 ? uSleeve[1] : uSleeve[0];
    vec3 g = sl.xyz;
    vec3 gd = g / max(length(g), 1e-4);
    vec3 axis = normalize(mat3(m) * vec3((right * 2.0 - 1.0) * ${Math.sin(DIM.armRest).toFixed(5)}, -${Math.cos(DIM.armRest).toFixed(5)}, 0.0));
    vec3 rd = normalize(mat3(m) * aRad);
    float along = dot(gd, axis);
    vec3 gp = gd - axis * along;
    float gpl = length(gp);
    float under = smoothstep(-0.35, 0.9, dot(rd, gp / max(gpl, 1e-4)));
    float bag = under * smoothstep(0.0, 0.75, gpl);
    float down = max(along, 0.0);
    sp += g * aAux.y * (bag * (1.0 - 0.4 * down) + aAux.w * down * 0.62);
    sp -= axis * aAux.z * max(-along, 0.0);
    // 鼓风：袖口张开一点
    sp += rd * sl.w * aAux.y * 0.3;
    sn = normalize(sn + gd * bag * 0.3 * step(0.02, aAux.y));
  }

  // 布边的细碎抖动
  float fl = aTag.w * uFlutter;
  if (fl > 0.0) {
    float ph = uTime * 9.0 + p.y * 17.0 + p.x * 11.0;
    sp += sn * sin(ph) * 0.006 * fl;
  }

  p = sp;
  n = sn;
  // 勾线分组：借用每实例随机数的通道（炭稿替身只有一组）
  #ifdef LB_CHARCOAL
  aRand = 0.0;
  #else
  aRand = (aTag.y + 0.5) / ${ID_SPAN}.0;
  #endif
}
`

const FRAG = /* glsl */ `
in vec3 vRest;
in vec4 vTag;
uniform vec4 uAvatarFx;

// 线段到点的距离
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

void paint(inout vec3 col, inout float line, vec3 N) {
  int part = int(vTag.x + 0.5);
  float light = softLight(N);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float rim = 1.0 - abs(dot(N, V));
  // 渲染法：背光处和贴近轮廓线的地方罩一层淡墨
  float shadow = 1.0 - smoothstep(0.28, 0.7, light);
  float wash = clamp(shadow * 0.55 + smoothstep(0.5, 1.0, rim) * 0.45, 0.0, 1.0);
  wash = clamp(wash + (1.0 - vTag.z), 0.0, 1.0);
  float inside = gl_FrontFacing ? 0.0 : 1.0;
  vec3 wp = vWorldPos;

  // 石青的缘边：领、袖口、下摆
  vec3 trimInk = inkWash(0.36);
  vec3 trimCol = layPigment(trimInk, C_AZURITE, 0.92, PIG_BLUE, wp);

  vec3 robe = mix(C_WHITE, mix(C_WHITE, INK_WARM, 0.36), wash * 0.75);
  robe = mix(robe, mix(C_WHITE, INK_WARM, 0.34), inside * 0.7);

  if (part == 0) {
    // 袍身：交领右衽——两条领缘在胸前相交，左襟压右襟
    col = robe;
    vec2 q = vRest.xy;
    float frontSide = smoothstep(0.02, -0.02, vRest.z);
    // 左襟（旅人的左，-X）从颈侧斜到右腰
    float dA = sdSeg(q, vec2(-0.05, 1.19), vec2(0.105, 0.84));
    // 右襟从颈侧斜下，被左襟盖住
    float dB = sdSeg(q, vec2(0.05, 1.19), vec2(-0.012, 1.03));
    float band = max(smoothstep(0.021, 0.016, dA), smoothstep(0.021, 0.016, dB) * step(dA, 0.3)) * frontSide;
    // 后领一圈
    float back = smoothstep(1.158, 1.166, vRest.y) * (1.0 - frontSide);
    band = max(band, back);
    col = mix(col, trimCol * mix(1.0, 0.86, wash), band);
    // 背伞的带子：从右肩斜到左腰，前后都看得见
    float dS = abs(dot(q - vec2(0.13, 1.13), normalize(vec2(0.77, -0.64))));
    float strap = smoothstep(0.019, 0.014, dS) * step(vRest.y, 1.15) * (1.0 - band);
    vec3 strapCol = layPigment(inkWash(0.24), C_MALACHITE_DEEP, 0.9, PIG_GREEN, wp);
    col = mix(col, strapCol * mix(1.0, 0.88, wash), strap);
  } else if (part == 1) {
    // 袖子：袖口一道缘边；内翻进去的那一圈（vUv.y < 0）不画缘边，只是暗一些
    col = robe;
    float cuff = smoothstep(0.905, 0.93, vUv.y);
    col = mix(col, trimCol * mix(1.0, 0.86, wash), cuff * (1.0 - inside));
    // 袖里：一层三青的衬里，往深处暗下去。灰白的袖里从袖口看进去像只脏手套，
    // 衬上淡青（素墨时是一块淡墨）就成了一道干净的色块；用缘边的深石青又太跳
    float lining = max(inside, step(vUv.y, -0.001));
    float deep = clamp(-vUv.y, 0.0, 1.0) * (1.0 - inside) + inside;
    vec3 liningCol = layPigment(inkWash(0.62), C_AZURITE_PALE, 0.85, PIG_BLUE, wp);
    col = mix(col, liningCol * mix(0.95, 0.66, deep), lining);
  } else if (part == 2) {
    // 袍摆：下沿一道缘边，几笔衣纹
    col = robe;
    float hem = smoothstep(0.905, 0.93, vUv.y);
    float fold = 0.0;
    for (int i = 0; i < 3; i++) {
      float fu = 0.22 + float(i) * 0.28 + 0.03 * sin(vUv.y * 5.0 + float(i) * 2.1);
      float w = 0.006 + 0.008 * smoothstep(0.15, 0.8, vUv.y);
      fold = max(fold, smoothstep(w, w * 0.4, abs(vUv.x - fu)) * smoothstep(0.12, 0.4, vUv.y) * (0.55 + 0.45 * vnoise(vec2(vUv.y * 9.0, float(i) * 7.0))));
    }
    col = mix(col, mix(C_WHITE, INK_WARM, 0.55), fold * 0.4 * (1.0 - inside) * smoothstep(30.0, 10.0, vViewZ));
    col = mix(col, trimCol * mix(1.0, 0.86, wash), hem * (1.0 - inside * 0.5));
  } else if (part == 3) {
    // 皮肤：蛤粉打底，赭石一暖
    vec3 skin = mix(C_WHITE, SILK_LIGHT, 0.45);
    skin = layPigment(skin, mix(C_WHITE, C_OCHRE_PALE, 0.62), 0.9, PIG_OCHRE, wp);
    col = mix(skin, skin * 0.78, wash * 0.8);
    // 头发：额前一道发际，脑后全是
    vec3 hp = vRest - vec3(0.0, 1.36, 0.0);
    float isHead = step(1.25, vRest.y) * step(length(hp), 0.19);
    float hair = smoothstep(-0.035, 0.0, hp.z + hp.y * 0.95 - 0.085 + 0.05 * abs(hp.x) / 0.15);
    col = mix(col, INK, hair * isHead * 0.94);
    // 眼睛：两点墨
    vec2 e = vec2(abs(vRest.x) - 0.054, (vRest.y - 1.352) * 0.8);
    float eye = smoothstep(0.0125, 0.0085, length(e)) * step(vRest.z, -0.05) * isHead;
    col = mix(col, INK, eye);
  } else if (part == 4) {
    col = mix(INK, INK_WARM, 0.3 * light);
  } else if (part == 5 || part == 13) {
    // 斗笠：竹篾编的，一圈圈细线，几道放射的筋
    float under = part == 13 ? 1.0 : 0.0;
    vec3 base = inkWash(mix(0.66, 0.4, under));
    base = layPigment(base, mix(C_OCHRE_PALE, C_OCHRE, 0.25 + 0.4 * under), 0.92, PIG_OCHRE, wp);
    float r = vUv.y;
    float ang = vUv.x;
    float far = smoothstep(26.0, 9.0, vViewZ);
    float rings = smoothstep(0.32, 0.5, abs(fract(r * 13.0 + 0.5) - 0.5) * 2.0);
    rings = (1.0 - rings) * (0.45 + 0.55 * vnoise(vec2(ang * 90.0, r * 40.0)));
    float ribs = 1.0 - smoothstep(0.03, 0.09, abs(fract(ang * 16.0) - 0.5) * 2.0 * (0.35 + r));
    ribs *= 0.6 + 0.4 * vnoise(vec2(r * 30.0, ang * 16.0));
    float weave = clamp(rings * 0.5 + ribs * 0.6, 0.0, 1.0) * far * smoothstep(0.05, 0.12, r);
    vec3 lineCol = layPigment(INK_WARM, C_OCHRE_DEEP, 0.75, PIG_OCHRE, wp);
    col = mix(base, lineCol, weave * mix(0.5, 0.3, under));
    // 笠尖的结和檐口的一道边
    col = mix(col, lineCol, smoothstep(0.075, 0.055, r) * 0.9 * (1.0 - under));
    float edge = smoothstep(0.955, 0.975, r);
    col = mix(col, lineCol, edge * 0.85);
    // 泥金：只勾檐口一线
    float gold = smoothstep(0.972, 0.985, r) * (1.0 - under);
    col = layPigment(col, C_GOLD, gold, PIG_GOLD, wp);
    col = mix(col, col * 0.74, wash * mix(0.65, 0.9, under));
  } else if (part == 6) {
    // 腰带
    vec3 base = layPigment(inkWash(0.2), C_AZURITE, 0.95, PIG_BLUE, wp);
    col = mix(base, base * 0.72, wash * 0.8);
  } else if (part == 7) {
    // 裤子：浓墨，石青之后是深青
    vec3 base = layPigment(inkWash(0.2), mix(INK, C_AZURITE_DEEP, 0.62), 0.9, PIG_BLUE, wp);
    col = mix(base, base * 0.7, wash * 0.8);
  } else if (part == 8) {
    // 布鞋：黑面白底
    float sole = smoothstep(0.02, 0.014, vRest.y);
    col = mix(INK, C_WHITE * 0.92, sole);
    col = mix(col, col * 0.8, wash * 0.6);
  } else if (part == 9) {
    // 葫芦
    vec3 base = layPigment(inkWash(0.72), C_OCHRE, 0.9, PIG_OCHRE, wp);
    float cord = smoothstep(0.2, 0.16, vUv.y);
    vec3 cordCol = layPigment(INK_WARM, C_CINNABAR, 0.9, PIG_RED, wp);
    base = mix(base, cordCol, cord);
    base = mix(base, cordCol, smoothstep(0.012, 0.004, abs(vUv.y - 0.5)));
    col = mix(base, base * 0.72, wash * 0.85);
  } else if (part == 10) {
    // 笠后的飘带：朱砂
    vec3 base = layPigment(inkWash(0.16), C_CINNABAR, 0.96, PIG_RED, wp);
    col = mix(base, base * 0.78, wash * 0.6);
  } else if (part == 11) {
    // 腰带垂下的两条尾巴
    vec3 base = layPigment(inkWash(0.2), C_AZURITE, 0.95, PIG_BLUE, wp);
    col = mix(base, base * 0.75, wash * 0.6);
  } else if (part == 14) {
    // 中衣的窄袖：比外袍略灰的白，腕口一道细缘
    vec3 inner = mix(C_WHITE, INK_WARM, 0.1 + wash * 0.22);
    float wrist = smoothstep(0.86, 0.9, vUv.y);
    col = mix(inner, trimCol * mix(1.0, 0.86, wash), wrist);
  } else {
    vec3 base = layPigment(inkWash(0.3), C_GOLD, 0.95, PIG_GOLD, wp);
    col = base;
  }

  // 内部线条：近看清楚，远了让位给整体的色块
  int grp = int(floor(vRand * ${ID_SPAN}.0));
  float inner = grp == 10 ? 0.0 : 1.0;
  line = inner * mix(1.0, 0.55, smoothstep(14.0, 40.0, vViewZ));

  // ── 形、挨打、落白（见文件头）──
  float lost = uAvatarFx.y;
  float jolt = uAvatarFx.z;
  float fade = uAvatarFx.x;
  vec3 paperC = mix(C_WHITE, SILK, 0.55);
  // 形掉了：颜色往纸里退，勾线浅而断（干笔：按身上的位置断开，动起来不闪）
  float brk = vnoise(vRest.xy * 23.0 + vRest.z * 7.0);
  col = mix(col, paperC, lost * 0.38 + jolt * 0.3);
  line *= mix(1.0, 0.5, lost) * mix(1.0, smoothstep(0.15, 0.55, brk), lost * 0.8) * (1.0 - jolt * 0.35);
  // 落白：一块块化进纸里
  if (fade > 0.001) {
    float n = vnoise(vRest.xy * 6.0 + vRest.z * 3.0) * 0.7 + vnoise(vRest.xy * 19.0 - vRest.z * 5.0) * 0.3;
    float th = fade * 1.15 - 0.05;
    if (n < th) discard;
    float edge = smoothstep(th + 0.16, th, n);
    col = mix(col, paperC, max(edge, fade * 0.6));
    line *= 1.0 - max(edge, fade * 0.7);
  }
}
`

export function makeBodyMaterial(bones: Float32Array): THREE.ShaderMaterial & { uniforms: BodyUniforms } {
  const uniforms: BodyUniforms = {
    uBones: { value: bones },
    uSleeve: { value: [new THREE.Vector4(0, -1, 0, 0), new THREE.Vector4(0, -1, 0, 0)] },
    uFlutter: { value: 0 },
  }
  const mat = makePaintMaterial({
    name: 'avatar-body',
    id: ID_BASE,
    idVariation: ID_SPAN,
    side: THREE.DoubleSide,
    vertex: VERT,
    fragment: FRAG,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
  })
  return mat as THREE.ShaderMaterial & { uniforms: BodyUniforms }
}

// ── 炭稿替身 ──

const CHARCOAL_FRAG = /* glsl */ `
in vec3 vRest;
in vec4 vTag;
uniform float uInked;
uniform float uErase;
uniform float uSeed;

void paint(inout vec3 col, inout float line, vec3 N) {
  float light = softLight(N);
  float shade = 1.0 - smoothstep(0.25, 0.72, light);
  int part = int(vTag.x + 0.5);
  // 笠后的飘带不画（替身、残稿是速写，飘带离了风是直愣愣的两根）
  if (part == 10) discard;
  // 炭稿：底子就是纸（不是一个白人儿）；背光处用炭条侧锋擦出一层灰，擦得不匀、有纸的颗粒；线是灰的、轻的
  vec3 paperC = mix(C_WHITE, SILK, 0.9);
  float grit = vnoise(vRest.xy * 70.0 + uSeed * 3.0);
  float tooth = smoothstep(0.25, 0.75, vnoise(vRest.xy * 41.0 + vRest.z * 13.0 + uSeed) * 0.6 + grit * 0.4);
  float rub = smoothstep(0.15, 0.9, shade) * (0.35 + 0.65 * tooth);
  vec3 charcoal = mix(paperC, vec3(0.4, 0.39, 0.38), 0.1 + rub * 0.55);
  if (part == 4 || part == 8) charcoal = mix(charcoal, vec3(0.5, 0.49, 0.48), 0.5);
  // 上了墨：白描的衣、淡墨渲染，鞋、裤、头发是浓墨，斗笠一层淡赭墨
  vec3 inked = mix(C_WHITE, INK_WARM, 0.12 + shade * 0.38);
  if (part == 4 || part == 7 || part == 8) inked = mix(INK, INK_WARM, 0.2 + 0.2 * light);
  if (part == 5 || part == 13) inked = mix(inkWash(0.55), C_OCHRE_PALE, 0.25);
  col = mix(charcoal, inked, uInked);
  line = mix(0.68, 1.0, uInked) * mix(1.0, smoothstep(0.2, 0.5, grit), (1.0 - uInked) * 0.5);
  // 擦掉（替身淡去、残稿挪地方）：一块块回到纸上
  if (uErase > 0.001) {
    float n = vnoise(vRest.xy * 5.0 + vRest.z * 2.0 + uSeed) * 0.7 + vnoise(vRest.xy * 17.0 - uSeed) * 0.3;
    float th = uErase * 1.15 - 0.05;
    if (n < th) discard;
    col = mix(col, paperC, smoothstep(th + 0.15, th, n));
  }
}
`

export interface CharcoalUniforms extends BodyUniforms {
  /** 0 炭稿 → 1 上墨 */
  uInked: { value: number }
  /** 0..1 擦掉 */
  uErase: { value: number }
  uSeed: { value: number }
}

/** 炭稿替身的材质（蒙皮同身体；bones 是这一个替身自己的一份骨骼矩阵）。勾线分组 244 */
export function makeCharcoalMaterial(bones: Float32Array): THREE.ShaderMaterial & { uniforms: CharcoalUniforms } {
  const uniforms: CharcoalUniforms = {
    uBones: { value: bones },
    uSleeve: { value: [new THREE.Vector4(0, -1, 0, 0), new THREE.Vector4(0, -1, 0, 0)] },
    uFlutter: { value: 0 },
    uInked: { value: 0 },
    uErase: { value: 0 },
    uSeed: { value: 0 },
  }
  const mat = makePaintMaterial({
    name: 'avatar-charcoal',
    id: 244,
    side: THREE.DoubleSide,
    vertex: VERT,
    fragment: CHARCOAL_FRAG,
    defines: { LB_CHARCOAL: 1 },
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
  })
  return mat as THREE.ShaderMaterial & { uniforms: CharcoalUniforms }
}
