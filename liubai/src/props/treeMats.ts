// 树的材质：松（鳞皴的干 + 一簇簇车轮松针）。
// 墨稿：干是淡墨里一圈圈鳞皴；车轮是簇心一点浓墨、十几根放射的针，簇里一块淡墨水色；
// 罩色：干上赭石，车轮受光的上面罩石绿；最后把松针的墨压在颜色上。

import { makePaintMaterial } from '../render/materials'
import { PROPS_FRAG, PROPS_SWAY } from './shade'

/** 树干的鳞皴与枝干的阴阳。返回墨色（已罩赭石） */
const BARK = /* glsl */ `
vec3 barkPaint(vec3 N, float lit, float scaleAmt) {
  vec3 wp = vWorldPos;
  float ps = pixelSize();
  // 阴阳：受光的一侧留白多，背光的一侧一层淡墨
  float t = washRamp(lit + (tnoise(wp.xz * 3.0 + wp.y * 2.0) - 0.5) * 0.18);
  float v = mix(0.40, 0.80, t);
  vec3 col = inkWash(v);
  // 赭石：近处的干罩得薄一些（主角树的干别成了画面上最艳的一笔），远处照旧
  col = layPigment(col, mix(C_OCHRE_DEEP, C_OCHRE, t * 0.8 + 0.1), mix(0.5, 0.72, smoothstep(0.02, 0.08, ps)), PIG_OCHRE, wp);
  // 鳞皴：一排排错开的小弧（像鱼鳞），沿干往上；离远了只剩一层调子
  vec2 q = vec2(vUv.x * 7.0, vUv.y * 2.6);
  float row = floor(q.y);
  q.x += mod(row, 2.0) * 0.5;
  vec2 f = fract(q) - vec2(0.5, 0.75);
  float arc = abs(length(f * vec2(1.0, 1.4)) - 0.42);
  float scale = aaLine(arc, 0.055) * step(f.y, 0.05);
  float dry = smoothstep(0.35, 0.7, tnoise(vec2(vUv.x * 9.0, vUv.y * 1.3)));
  float near = 1.0 - smoothstep(0.03, 0.09, ps);
  float ink = scale * dry * near * scaleAmt * (0.55 + 0.45 * (1.0 - t));
  // 背光一侧的一道深线（干的“暗边”），远近都有
  ink = max(ink, smoothstep(0.30, 0.12, lit) * 0.55);
  return mix(col, INK_WARM, ink * 0.8);
}
`

/**
 * 车轮：一簇从簇心放射的松针（面片正对镜头，q = vUv 在 -1..1；侧看时面片压扁成横的椭圆）。
 *   · 针：三十来根，一整圈（赵孟頫《渔村小雪》里的车轮松），疏密不匀、长短不齐、微微弯；每三四根里有一根短的，
 *     簇心因此自然聚墨，不点墨点。侧看时朝下的针短（藏在这一层下面）。粗细随画面上的大小走，最细一个像素上下。
 *   · 水色：簇心一块边缘参差的淡墨，比针短，针梢伸出水色、伸进绢里；石绿只罩在受光的上面，背光留墨。
 *     近处的松颜色淡一些，远处的林子浓一些。
 *   · 远了（簇在画面上半径不到二十个像素）针收成调子：一个边上毛毛的墨团，再远就是一点。
 *   · 夜里：针和墨团都收淡（不然青纸上是满树的金色碎点），只在少数受光的簇的上沿留一道墨——夜里就是脊上的几笔金；
 *     近处的大簇针是清楚的线，留一半（一棵泥金勾的松）。
 * keep：这个像素在不在簇里（不在就挖掉）。
 */
const BURST = /* glsl */ `
in float vBurstTop;
vec3 burstPaint(vec3 N, out float keep, out float inWash) {
  vec3 wp = vWorldPos;
  float seed = vColor.b;
  float topV = smoothstep(0.35, 0.85, vBurstTop);
  vec2 p = vUv - vec2((seed - 0.5) * 0.1, -0.05 * (1.0 - topV));
  float r = length(p);
  float ang = atan(p.y, p.x);
  // 这一簇在画面上的半径（像素）
  float pxR = 1.0 / max(fwidth(vUv.x), 1e-4);
  // 侧看时面片竖向压扁：竖向的像素比横向少，量针的粗细要按两个方向各自的像素算
  vec2 pxS = vec2(pxR, 1.0 / max(fwidth(vUv.y), 1e-4));
  vec2 pp = p * pxS;
  float nearK = smoothstep(10.0, 24.0, pxR);

  // 水色：簇心一块参差的淡墨
  float edgeN = tnoise(vec2(ang * 1.6 + seed * 17.0, seed * 5.0 + r * 1.2)) - 0.5;
  float edgeN2 = tnoise(vec2(ang * 4.3 - seed * 11.0, seed * 3.0)) - 0.5;
  float Rw = 0.5 + edgeN * 0.36 + edgeN2 * 0.12;
  float wash = 1.0 - smoothstep(Rw - 0.12, Rw + 0.02, r);
  float NN = 34.0 + floor(seed * 12.0);
  float sN = ang / 6.2831853 * NN + seed * 13.0;
  float ink = 0.0;
  float tips = 0.0;
  for (int k = -1; k <= 1; k++) {
    float i = floor(sN) + float(k);
    float im = mod(i, NN);
    float h = hash11(im * 7.31 + seed * 91.0);
    float h2 = hash11(im * 3.17 + seed * 53.0);
    float h3 = hash11(im * 5.71 + seed * 19.0);
    // 针不是等分的：一笔笔撇出去，疏密不匀，偶尔漏一根
    float th = (i + 0.5 + (h - 0.5) * 0.9 - seed * 13.0) / NN * 6.2831853;
    float da = mod(ang - th + 3.14159265, 6.2831853) - 3.14159265;
    float sn = sin(th);
    float L = (0.72 + 0.28 * h2) * mix(1.0, 0.6, smoothstep(0.1, -0.8, sn) * (1.0 - topV));
    L *= h3 < 0.28 ? 0.5 : 1.0;
    // 针微微弯（撇出去的一笔）：方向随离簇心的远近转一点
    float thb = th + (h - 0.5) * 0.2 * r;
    vec2 dpx = normalize(vec2(cos(thb), sin(thb)) * pxS);
    float along = r * cos(da);
    float perp = abs(pp.x * dpx.y - pp.y * dpx.x);
    float t = clamp(along / L, 0.0, 1.0);
    // 半宽（像素）：起笔有分量、针梢尖
    float w = clamp(mix(0.017, 0.005, t) * pxR, 0.5, mix(1.6, 0.8, t));
    float body = step(0.0, cos(da)) * (1.0 - smoothstep(L - 0.05, L, along)) * smoothstep(0.02, 0.07, along) * step(0.06, fract(h * 17.3));
    float on = (1.0 - smoothstep(w - 0.55, w + 0.55, perp)) * body;
    // 伸进绢里的针梢只能整像素地挖（alpha 测试，没有半透明）：那一段至少一个多像素宽，不然切成一段段的虚线
    float cut = step(perp, max(w, 0.8)) * body;
    tips = max(tips, cut);
    // 干笔：一根针上偶尔虚一下
    on *= mix(1.0, smoothstep(0.25, 0.5, tnoise(vec2(along * 6.0 + h * 9.0, im + seed * 7.0))), 0.3);
    ink = max(ink, max(on, cut * 0.85 * step(wash, 0.5)) * (0.7 + 0.3 * h));
  }
  // 远了：一个毛边的墨团（边上一圈短短的尖，是收起来的针）
  float spike = pow(abs(cos(ang * NN * 0.25 + seed * 5.0)), 5.0);
  float Rf = 0.62 + edgeN * 0.3 + spike * 0.2;
  float farKeep = 1.0 - step(Rf, r);
  keep = mix(farKeep, max(wash, tips), nearK);
  inWash = mix(1.0, wash, nearK);
  // 水色往边上化开：越到边上越淡、越近绢色，石绿也越薄（挖掉的那条边因此看不出来，不是一块圆片）
  float soft = smoothstep(Rw * 0.5, Rw + 0.02, r) * nearK;

  float dist = distance(wp, uCamPos);
  float lit = paintLit(N);
  float up = clamp(p.y / 0.8, -1.0, 1.0);
  float tone = lit * 0.8 + up * 0.18 + 0.02;
  float t = washRamp(tone);
  float v = mix(mix(0.58, 0.86, t), 1.0, soft * soft * 0.9);
  // 远了：一层层更实的墨（远松是几点墨，不是一片淡灰）
  v = mix(mix(0.38, 0.66, washRamp(lit)), v, nearK);
  // 夜里：墨团提淡（墨重处夜里成金，整团就成了一块块金斑）
  v = mix(v, max(v, 0.64), uNight);
  vec3 col = inkWash(v);
  // 石绿只在受光的上面，背光处留墨；近处淡，远处的林子浓一些
  float topK = mix(smoothstep(0.5, 0.75, lit), smoothstep(0.48, 0.74, tone), nearK);
  float sat = mix(0.82, 0.55, nearK);
  vec3 g = mix(C_MALACHITE, C_MALACHITE_PALE, 0.3 * t);
  // 有石青之后，背光处透一点青（青绿山水里的松是绿里带青）
  g = mix(g, C_AZURITE_DEEP, 0.25 * pigCov(PIG_BLUE, wp) * (1.0 - topK));
  float shadeG = (1.0 - topK) * 0.3 * (1.0 - nearK * 0.5);
  vec3 gC = mix(g, C_MALACHITE_DEEP, (1.0 - topK) * 0.6);
  col = layPigment(col, granulate(gC, wp, dist), max(topK * sat, shadeG) * mix(1.0, wash, nearK) * (1.0 - soft * 0.85), PIG_GREEN, wp);
  // 针（簇心自然聚墨）
  float needle = ink * nearK * mix(0.92, 0.78, t);
  // 夜里：针收掉；少数受光的簇在上沿留一道墨（夜里成金：脊上的几笔）
  float glint = step(0.72, fract(seed * 7.13)) * smoothstep(0.55, 0.72, lit);
  float Rtop = mix(Rf, Rw, nearK);
  float ridge = smoothstep(Rtop - 0.16, Rtop - 0.04, r) * smoothstep(0.15, 0.55, p.y / max(r, 1e-3)) * glint;
  // 近处的大簇针是一根根清楚的线，夜里留一些（一棵泥金勾的松）；远了细针成碎点，收掉
  needle = mix(needle, max(needle * mix(0.1, 0.5, smoothstep(30.0, 70.0, pxR)), ridge * 0.9), uNight);
  vec3 inkC = mix(INK, mix(C_MALACHITE_DEEP * 0.45, INK, 0.6), 0.5 * pigCov(PIG_GREEN, wp));
  col = mix(col, inkC, needle);
  return col;
}
`

export function makePineMaterial() {
  return makePaintMaterial({
    name: 'pine',
    id: 20,
    idVariation: 24,
    vertexColors: true,
    alphaTest: true,
    vertex: /* glsl */ `
${PROPS_SWAY}
out float vBurstTop;
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float leafy = color.r > 0.05 ? 1.0 : 0.0;
  vBurstTop = 0.0;
  if (int(color.r * 10.0 + 0.5) == 5) {
    // 车轮：四个顶点都在簇心，这里按镜头摊开成一张正对镜头的面片（侧看略扁，俯看是圆的）
    #ifdef USE_INSTANCING
      float sc = length((modelMatrix * instanceMatrix)[0].xyz);
    #else
      float sc = length(modelMatrix[0].xyz);
    #endif
    float R = color.g * 4.0 * sc;
    vec3 cR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 cU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 V = normalize(wp - uCamPos);
    float asp = mix(0.55, 1.0, abs(V.y));
    vBurstTop = abs(V.y);
    wp += (cR * uv.x + cU * uv.y * asp) * R;
  }
  wp = lbSway(wp, max(position.y, 0.0) * 0.1, 0.8, leafy);
}
`,
    fragment: /* glsl */ `
${PROPS_FRAG}
${BARK}
${BURST}
void paint(inout vec3 col, inout float line, vec3 N) {
  int part = partId();
  float lit = paintLit(N);
  if (part == 0) {
    col = barkPaint(N, lit, 1.0);
    // 夜里勾线成金：远处一片林子的干勾成一根根金色短竖，就是满坡的碎金。远了收细
    line = 0.9 * mix(1.0, mix(0.3, 1.0, smoothstep(170.0, 90.0, distance(vWorldPos, uCamPos))), uNight);
  } else {
    float keep, inWash;
    col = burstPaint(N, keep, inWash);
    if (keep < 0.5) discard;
    // 簇只勾一点点外轮廓（针梢自己就是边），簇与簇之间不勾折线。
    // 夜里不勾：轮廓夜里成金线，参差的簇边勾出来是满树的金色碎点（夜里的金只留 burstPaint 里脊上那几笔）
    lbLineN = vec3(0.0, 1.0, 0.0);
    line = 0.22 * (1.0 - uNight) * inWash;
  }
}
`,
  })
}
