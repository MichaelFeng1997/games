// 合成用的三个全屏着色器：
//   EDGE_FRAG      找轮廓：从“法线/分组 + 深度”里找出该勾线的像素（只标在被挡住的那一侧，一像素宽）
//   LINE_BLUR_FRAG 把一像素宽的轮廓图模糊成一张“离线多近”的场（横竖各一遍）：成画时按提按取不同的阈值，
//                  线的粗细就能连续变化，边缘是光滑的（不再一节一节地错开）
//   COMPOSITE_FRAG 成画：天空 → 湿与晕染水线 → 未画完的边缘 → 入夜 → 空气透视与云气 → 勾线
//   FINAL_FRAG     裱到绢上：轮廓处柔化（抗锯齿）、绢纹、颜料颗粒、旧色
// 透明笔触（雨丝、风线……）画在 COMPOSITE 与 FINAL 之间，见 render/pipeline.ts。

import { GLSL_COMMON } from './glsl'

export const COMPOSITE_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const OCT_DECODE = /* glsl */ `
vec3 octDecode(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 v = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) v.xy = (1.0 - abs(v.yx)) * vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0);
  return normalize(v);
}
`

// ───────────────────────────── 找轮廓 ─────────────────────────────

export const EDGE_FRAG = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform highp sampler2D tNormal;
uniform highp sampler2D tDepth;
/** 1/z = uInvZ.x - uInvZ.y * depth。1/z 在屏幕上对平面是线性的，拿它做差分不会在贴地的视角上误报 */
uniform vec2 uInvZ;
${OCT_DECODE}

const float ID_STEP = 0.5 / 255.0;

/**
 * 邻居 nb 是否“挡在我前面”，是的话返回它的勾线强度。
 * zn / z0 是邻居和我的 1/z；zo 是我另一侧邻居的 1/z（用来估计我这个面自己的坡度）。
 */
float occludedBy(vec4 nb, float zn, vec4 me, float z0, float zo) {
  float g = zn - z0;
  float own = abs(z0 - zo);
  bool otherId = abs(nb.a - me.a) > ID_STEP;
  if (otherId) {
    // 不同的物体：谁在后谁画线；贴在一起分不出前后时，分组号小的那边画
    float tol = 0.004 * z0 + own * 1.5;
    if (g > tol) return nb.b;
    if (g > -tol && nb.a > me.a) return max(nb.b, me.b);
    return 0.0;
  }
  // 同一个物体：只有深度上真的断开（一边陡然变近，另一边平顺）才算
  float jump = g - 3.0 * own;
  return smoothstep(0.006, 0.016, jump / zn) * nb.b;
}

void main() {
  ivec2 hi = textureSize(tDepth, 0) - 1;
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 pl = ivec2(max(p.x - 1, 0), p.y);
  ivec2 pr = ivec2(min(p.x + 1, hi.x), p.y);
  ivec2 pd = ivec2(p.x, max(p.y - 1, 0));
  ivec2 pu = ivec2(p.x, min(p.y + 1, hi.y));
  vec4 n0 = texelFetch(tNormal, p, 0);
  vec4 nl = texelFetch(tNormal, pl, 0);
  vec4 nr = texelFetch(tNormal, pr, 0);
  vec4 nd = texelFetch(tNormal, pd, 0);
  vec4 nu = texelFetch(tNormal, pu, 0);
  float z0 = uInvZ.x - uInvZ.y * texelFetch(tDepth, p, 0).r;
  float zl = uInvZ.x - uInvZ.y * texelFetch(tDepth, pl, 0).r;
  float zr = uInvZ.x - uInvZ.y * texelFetch(tDepth, pr, 0).r;
  float zd = uInvZ.x - uInvZ.y * texelFetch(tDepth, pd, 0).r;
  float zu = uInvZ.x - uInvZ.y * texelFetch(tDepth, pu, 0).r;

  float silH = max(occludedBy(nl, zl, n0, z0, zr), occludedBy(nr, zr, n0, z0, zl));
  float silV = max(occludedBy(nd, zd, n0, z0, zu), occludedBy(nu, zu, n0, z0, zd));
  // 斜线在像素格上是一级级的台阶，每单位长度上标出来的像素比横线、竖线少（45° 时只有 0.71）；
  // 台阶的拐角处（横竖两边都挨着前景）加重一些，模糊成线场之后，各个方向的线才一样粗
  float sil = max(silH, silV) * (1.0 + 0.41 * min(silH, silV));

  // 折线：同一个物体上法线陡变的地方（屋脊、石棱）
  float crease = 0.0;
  if (n0.a > ID_STEP) {
    vec3 N0 = octDecode(n0.rg);
    float c = 0.0;
    if (abs(nl.a - n0.a) < ID_STEP) c = max(c, 1.0 - dot(N0, octDecode(nl.rg)));
    if (abs(nr.a - n0.a) < ID_STEP) c = max(c, 1.0 - dot(N0, octDecode(nr.rg)));
    if (abs(nd.a - n0.a) < ID_STEP) c = max(c, 1.0 - dot(N0, octDecode(nd.rg)));
    if (abs(nu.a - n0.a) < ID_STEP) c = max(c, 1.0 - dot(N0, octDecode(nu.rg)));
    crease = smoothstep(0.16, 0.5, c) * n0.b * (1.0 - min(sil, 1.0));
  }
  // 存的时候乘 0.7（拐角处加重后会超过 1，8 位的图存不下）；线场竖的那一遍再乘回来
  fragColor = vec4(sil * 0.7, crease * 0.7, 0.0, 1.0);
}
`

// ───────────────────────────── 线场 ─────────────────────────────

/**
 * 可分离的高斯模糊，一像素一个采样（轮廓只有一像素宽，隔着采会漏）。轮廓图存的是 0.7 倍，竖的一遍乘回来。
 * 横的一遍按权重和归一；竖的一遍不归一——这样一条一像素宽的直线模糊之后，线心正好是 1，
 * 离线 d 像素处是 exp(-d²/2σ²)，成画时拿阈值一切就是想要的半宽。
 */
export const LINE_BLUR_FRAG = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uStep;
uniform float uSigma;
uniform float uNormalize;
void main() {
  // 两两合成一次线性采样（落在两个像素之间、按权重偏一点），采样数减半，结果不变
  float k = -0.5 / (uSigma * uSigma);
  vec2 acc = texture(tSrc, vUv).rg;
  float wsum = 1.0;
  int R = int(ceil(uSigma * 2.4));
  for (int j = 1; j <= 11; j += 2) {
    if (j > R) break;
    float x1 = float(j);
    float w1 = exp(k * x1 * x1);
    float w2 = exp(k * (x1 + 1.0) * (x1 + 1.0));
    float w = w1 + w2;
    float o = x1 + w2 / w;
    acc += (texture(tSrc, vUv + uStep * o).rg + texture(tSrc, vUv - uStep * o).rg) * w;
    wsum += 2.0 * w;
  }
  acc /= mix(1.0 / 1.4286, wsum, uNormalize);
  fragColor = vec4(acc, 0.0, 1.0);
}
`

/**
 * 勾线模糊一遍做完（画质低的两档）：3×3 个双线性采样，每个采样落在两像素之间按权重偏一点，合起来正好是 5×5 的高斯；
 * 输出的尺度和横竖两遍的结果一样（横一遍归一，竖一遍乘 1.4286），成画时的阈值不用改。线宽大时采样点跟着放开（略糙）。
 */
export const LINE_BLUR1_FRAG = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uStep;
uniform float uSigma;
void main() {
  float k = -0.5 / (uSigma * uSigma);
  float w1 = exp(k);
  float w2 = exp(k * 4.0);
  float w = w1 + w2;
  float o = (1.0 + w2 / w) * max(1.0, uSigma / 1.25);
  vec2 acc = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float wt = (i == 0 ? 1.0 : w) * (j == 0 ? 1.0 : w);
      acc += texture(tSrc, vUv + uStep * vec2(float(i), float(j)) * o).rg * wt;
    }
  }
  float W = 1.0 + 2.0 * w;
  fragColor = vec4(acc * (1.4286 / W), 0.0, 1.0);
}
`

/** 测试用的 GPU 负载（测帧率保护用）：每个像素白算 uBurn 次，结果丢掉。按内部分辨率画，降分辨率真能减负 */
export const BURN_FRAG = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform sampler2D tSrc;
uniform float uBurn;
void main() {
  vec2 p = vUv;
  float a = 0.0;
  for (int i = 0; i < 4096; i++) {
    if (float(i) >= uBurn) break;
    vec4 t = texture(tSrc, fract(p + vec2(float(i) * 0.0137, a * 0.001)));
    a += t.r * 0.5 + sin(a + p.x * 31.0) * 0.25;
    p = fract(p * 1.013 + 0.0071);
  }
  fragColor = vec4(fract(a), 0.0, 0.0, 1.0);
}
`

// ───────────────────────────── 成画 ─────────────────────────────

export const COMPOSITE_FRAG = /* glsl */ `
#define LB_FRAGMENT 1
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform sampler2D tColor;
uniform highp sampler2D tDepth;
uniform sampler2D tEdge;
uniform sampler2D tLine;
uniform float uLineSigma;
uniform vec2 uResolution;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec2 uInvZ;
// 接地影、入画、白描一瞬、地上的墨迹（见 render/uniforms.ts、combatfx/）
uniform vec4 uShadows[16];
uniform int uShadowCount;
uniform vec3 uFocus;
uniform float uFocusAmt;
uniform float uBaimiao;
uniform vec4 uAvatarFx;
uniform sampler2D uMarkTex;
uniform vec4 uMarkMap;
uniform float uLineScale;
${GLSL_COMMON}

vec3 worldAt(vec2 uv, float d) {
  vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  v /= v.w;
  return (uCamWorld * v).xyz;
}

// 日轮盖住了这个像素多少（skyColor 里写）：云气带、远山的薄纱不把它冲淡——画里的日头是一枚清楚的朱砂印
float lbSunDisc = 0.0;
// 坐看延时时天上的云遮住这个像素多少（skyColor 里写）：云后面的星看不见
float lbSkyCloud = 0.0;

// ── 天空：一幅画的天就是绢本身 ──
vec3 skyColor(vec3 rd) {
  float h = rd.y;
  // 绢上的旧色：很淡的大块深浅，钉在天上，不跟着镜头走
  vec2 suv = rd.xz / (abs(h) + 0.8);
  float stain = (texture(uNoiseTex, suv * 0.13).r - 0.5) + (texture(uNoiseTex, suv * 0.37 + 0.3).g - 0.5) * 0.5;

  float haveBlue = smoothstep(0.0, 1400.0, uPigRadius[PIG_BLUE]);
  float haveOchre = smoothstep(0.0, 1400.0, uPigRadius[PIG_OCHRE]);
  float haveRed = smoothstep(0.0, 900.0, uPigRadius[PIG_RED]);

  // 天顶染一层：没有石青时是极淡的墨，有了石青是淡淡的三青；往下褪成绢色
  float up = smoothstep(0.08, 0.85, h);
  vec3 zen = mix(mix(SILK, SILK_DARK, 0.30), mix(SILK, C_AZURITE_PALE, 0.36), haveBlue);
  vec3 day = mix(SILK, zen, up * (0.75 + stain * 0.5));
  day *= 1.0 + stain * 0.045;
  // 雨天：整张绢是湿的，天色发灰
  day = mix(day, day * vec3(0.90, 0.905, 0.915), uRain * (0.6 + stain));

  // 晨昏：地平线一带淡淡一抹，朝着太阳的那边更浓
  vec2 sxz = normalize(uSunDir.xz + vec2(1e-4));
  float toSun = dot(normalize(rd.xz + vec2(1e-5)), sxz) * 0.5 + 0.5;
  float low = smoothstep(0.42, -0.02, h);
  vec3 warm = mix(mix(SILK, SILK_DARK, 0.55), mix(C_OCHRE_PALE, C_CINNABAR_PALE, 0.35 + 0.3 * haveRed), haveOchre * 0.85);
  day = mix(day, warm, uDusk * low * (0.18 + 0.55 * toSun * toSun) * (0.8 + stain * 0.6));
  // 霞：晨昏时贴着地平线的几道横云——平涂的一抹抹，有边；朝着太阳的那边浓、长、低，背着太阳只剩淡淡几缕。
  // 没有赭石时是淡墨的云，有了是赭，找到朱砂后朝阳一边泛红
  if (uDusk > 0.01 && h > -0.05 && h < 0.3) {
    float az = atan(rd.z, rd.x) * 0.15915494;   // 一圈 = 1，噪声图横着正好接上
    // （atan 在背后有一道断口，那里的导数是乱的：取最细一级，不让 mipmap 在断口上描出一道竖线）
    float hw = h + (textureLod(uNoiseTex, vec2(az * 2.0, 0.17), 0.0).r - 0.5) * 0.05;
    float cl = textureLod(uNoiseTex, vec2(az * 3.0 + 0.31, hw * 6.5), 0.0).g;
    cl += (textureLod(uNoiseTex, vec2(az * 7.0 + 0.6, hw * 15.0), 0.0).r - 0.5) * 0.30;
    float reach = smoothstep(0.17, 0.01, hw) * (0.35 + 0.65 * toSun * toSun);
    vec2 cb = washEdge(cl + reach * 0.40 - 0.28, 0.36, 0.50);
    vec3 cloudCol = mix(mix(SILK, SILK_DARK, 0.55), mix(C_OCHRE_PALE, C_CINNABAR_PALE, (0.2 + 0.5 * toSun) * haveRed), haveOchre);
    float ca = uDusk * smoothstep(-0.03, 0.03, h) * (cb.x * 0.42 + cb.y * 0.22) * (0.45 + 0.55 * toSun);
    day = mix(day, cloudCol, ca);
  }

  // 夜：磁青纸，地平线略亮
  vec3 night = mix(PAPER_NIGHT_LIGHT, PAPER_NIGHT, smoothstep(-0.05, 0.5, h));
  night *= 1.0 + stain * 0.10;
  vec3 col = lbTurn(day, night, uNight);

  // 坐看的延时：烘云——云本身是留白，四周的天淡淡罩一层墨（夜里是更深的靛），一团团的白就成了云，
  // 顺着风从天上移过去（坐着看，云一直在走：坐看云起时）。只在延时时出现，平时的天还是一片绢
  if (uDrift.w > 0.002 && h > -0.02) {
    vec2 cuv = rd.xz / (max(h, 0.0) + 0.13);
    // 顺风漂：两层各自的偏移在 8000 米（uDrift.yz 折回的地方）上正好 1 圈、3 圈，折回时不跳
    float cn = texture(uNoiseTex, cuv * 0.21 + 0.17 + uDrift.yz * (1.0 / 8000.0)).g * 0.62
             + texture(uNoiseTex, cuv * 0.53 + 0.61 + uDrift.yz * (3.0 / 8000.0)).r * 0.38;
    // 越往天顶越疏：云团横在山顶上方那一带
    float band = smoothstep(-0.02, 0.08, h) * (1.0 - smoothstep(0.35, 0.75, h));
    vec2 cw = washEdge(cn, 0.44, 0.58);
    float k = band * uDrift.w * (0.75 + stain * 0.5);
    // 白天：cw.x = 云（留白），1 - cw.x = 烘的那层墨；云边上墨积得略深一线
    float around = (1.0 - cw.x) * 0.7 + cw.y * 0.4;
    col = mix(col, col * vec3(0.90, 0.905, 0.92), around * k * (1.0 - uNight));
    // 夜里：云被月光照着，是磁青纸上一团团浅一层的靛（烘云托月），云边一线银
    vec3 moonCloud = mix(PAPER_NIGHT_LIGHT * 1.45, C_SILVER, 0.12);
    col = mix(col, moonCloud, (cw.x * 0.55 + cw.y * 0.3) * k * uNight);
    lbSkyCloud = cw.x * k;
  }

  // 日：一枚小小的平涂的圆。没找到朱砂之前只是白描的一圈墨线。
  float sunVis = (1.0 - uNight) * smoothstep(-0.06, 0.01, uSunDir.y);
  float sd = dot(rd, uSunDir);
  // 导数要在分支外面取（分支边界上的 fwidth 没有定义，会在日轮外面描出一圈虚点）
  vec3 t1 = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.001)));
  vec3 t2 = cross(uSunDir, t1);
  vec2 q = vec2(dot(rd, t1), dot(rd, t2));
  float th = length(q);
  float aaSun = fwidth(th) * 0.9 + 1e-5;
  float moonTh = acos(clamp(dot(rd, uMoonDir), -1.0, 1.0));
  float aaMoon = fwidth(moonTh) * 0.9 + 1e-5;
  if (sunVis > 0.0 && sd > 0.995) {
    float phi = atan(q.y, q.x);
    float R = 0.034 * (1.0 + 0.018 * sin(phi * 3.0 + 1.0) + 0.012 * sin(phi * 7.0));
    float aa = aaSun;
    float disc = 1.0 - smoothstep(R - aa, R + aa, th);
    // 朱砂平涂，边上一圈积色略深
    vec3 red = mix(C_CINNABAR, C_CINNABAR * 0.78, smoothstep(R * 0.72, R, th));
    // 白描：一笔画成的圆，起笔重、收笔轻，留一个小口
    float wob = 0.5 + 0.5 * sin(phi + 2.2);
    float rw = R * (0.035 + 0.075 * wob);
    float ring = 1.0 - smoothstep(rw - aa, rw + aa, abs(th - R * 0.96));
    ring *= smoothstep(-3.05, -2.75, phi) * (0.55 + 0.45 * wob);
    vec3 paperSun = mix(col, SILK_LIGHT, disc * 0.35);
    paperSun = mix(paperSun, INK_WARM, ring * 0.75);
    col = mix(col, mix(paperSun, mix(col, red, disc), haveRed), sunVis);
    lbSunDisc = disc * sunVis;
  }

  // 雨天、大雾里看不见月亮星星（阴云遮住）
  float clearSky = 1.0 - clamp(uRain * 1.15 + smoothstep(0.55, 0.95, uMist) * 0.7, 0.0, 0.95);

  // 月：一枚淡淡的圆，外面一圈极淡的月晕
  float md = dot(rd, uMoonDir);
  if (uNight > 0.0 && md > 0.99) {
    float th = moonTh;
    float aa = aaMoon;
    float disc = 1.0 - smoothstep(0.030 - aa, 0.030 + aa, th);
    float halo = (1.0 - smoothstep(0.03, 0.13, th)) * 0.10;
    col = mix(col, C_WHITE * vec3(0.93, 0.95, 1.0), max(disc * 0.92, halo) * uNight * clearSky);
  }

  // 星：洒金——大小不一的碎金箔，不是圆点
  if (uNight > 0.02) {
    vec3 starCol = lbNightLine();
    float acc = 0.0;
    for (int k = 0; k < 2; k++) {
      float sc = k == 0 ? 26.0 : 61.0;
      vec2 g = rd.xz / (abs(h) + 0.42) * sc + float(k) * 17.3;
      vec2 cell = floor(g);
      vec2 r2 = hash22(cell + 0.5);
      float pick = hash12(cell + 7.7);
      vec2 f = fract(g) - 0.5 - (r2 - 0.5) * 0.6;
      float a = r2.x * 6.283;
      f = mat2(cos(a), -sin(a), sin(a), cos(a)) * f;
      float size = (k == 0 ? 0.085 : 0.11) * (0.45 + 0.9 * r2.y);
      float aa = fwidth(g.x) * 1.2;
      float fleck = 1.0 - smoothstep(size - aa, size + aa, max(abs(f.x), abs(f.y) * 1.35));
      float tw = 0.78 + 0.22 * sin(uTime * (0.6 + r2.x) + pick * 40.0);
      // 细的一层只撒在高处：贴着地平线的那一圈挤在一起，像一层噪点
      acc = max(acc, fleck * step(k == 0 ? 0.90 : mix(0.95, 0.82, smoothstep(0.15, 0.6, h)), pick) * tw * (k == 0 ? 1.0 : 0.6));
    }
    col = mix(col, starCol, acc * uNight * smoothstep(0.03, 0.30, h) * clearSky * (1.0 - lbSkyCloud * 0.9));
  }
  return col;
}

void main() {
  vec2 px = 1.0 / uResolution;
  vec4 c0 = texture(tColor, vUv);
  float d0 = texture(tDepth, vUv).r;
  bool sky = d0 >= 0.9999995;

  vec3 cam = uCamWorld[3].xyz;
  vec3 fwd = -normalize(uCamWorld[2].xyz);
  vec3 rd = normalize(worldAt(vUv, 1.0) - cam);
  float rdf = max(dot(rd, fwd), 0.05);
  float z0 = uInvZ.x - uInvZ.y * d0;
  float dist = sky ? 6000.0 : 1.0 / (z0 * rdf);
  vec3 wp = cam + rd * dist;
  // 由深度重建的面法线（只拿来判断“朝不朝上”；深度断开处一像素宽是乱的，无妨）
  vec3 wpN = normalize(cross(dFdx(wp), dFdy(wp)) + vec3(0.0, 1e-6, 0.0));

  vec3 paper = lbTurn(SILK, PAPER_NIGHT, uNight);
  vec3 skyCol = skyColor(rd);
  vec3 air = lbAir(wp, cam);
  float painted = sky ? 1.0 : lbPainted(wp);
  vec3 col;

  if (sky) {
    // 天本身就是留白，只让云气带淡淡地遮一下日月星
    col = mix(skyCol, mix(paper, skyCol, 0.5), air.z * 0.8 * (1.0 - 0.75 * lbSunDisc));
  } else {
    col = c0.rgb;
    float glow = c0.a;

    // 雨：湿画法，颜色略深略艳
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, (lum + (col - lum) * 1.18) * 0.90, uWet * 0.7 * (1.0 - glow));

    // 晕染正在进行时：一片带色的水扫过一切——前锋外的绢先被洇湿，前锋处积成一圈水线，
    // 后面整片罩着湿的颜色（连本来不上这种颜色的地方也是），水一块块干掉，才露出这里本来该有的颜色。
    float washVivid = 0.0;
    for (int i = 0; i < 5; i++) {
      vec3 wa = pigWater(i, wp);
      if (wa.x + wa.y + wa.z <= 0.0) continue;
      vec3 pc = pigColor(i);
      float r = uPigRadius[i];
      // 水渍：干得快慢不一，一块块的（尺度随晕开的范围变大）
      float bloom = texture(uNoiseTex, wp.xz * (0.05 / (1.0 + r * 0.012)) + float(i) * 0.37).g;
      float wet = wa.x * smoothstep(0.2, 0.7, bloom * 0.8 + wa.x * 0.55) * painted * (1.0 - glow);
      // （罩色是乘上去的：底下的墨、笔痕、颗粒都还看得见；最多罩到一半出头，不是一整片平涂）
      vec3 glaze = col * mix(vec3(1.0), pc * 1.4, i == PIG_GOLD ? 0.55 : 0.85);
      col = mix(col, glaze, wet * 0.50);
      col = mix(col, pc * mix(vec3(0.72), pc + 0.2, 0.5), wa.y * 0.55 * painted);
      col *= 1.0 - 0.10 * wa.z * painted;
      washVivid = max(washVivid, max(wet, wa.y) * painted);
    }

    // 世界边缘：没画完的地方，墨稿也渐渐只剩一层平涂的淡墨
    float outR = length(wp.xz) - uPlayRadius;
    float sketch = (1.0 - painted) * smoothstep(20.0, 320.0, outR + (tfbm(wp.xz * 0.02) - 0.5) * 80.0);
    float l2 = dot(col, vec3(0.299, 0.587, 0.114)) / 0.8131;
    col = mix(col, SILK * mix(0.93, 1.0, smoothstep(0.55, 1.0, l2)), sketch * (1.0 - glow));

    // 晨昏：整幅画罩一层暖色（只有墨时是旧绢的黄，有了赭石是赭，有了朱砂偏红），迎着太阳看时（逆光）更浓
    {
      vec2 sxzD = normalize(uSunDir.xz + vec2(1e-4));
      float toSunD = dot(normalize(rd.xz + vec2(1e-5)), sxzD) * 0.5 + 0.5;
      float haveOchreD = smoothstep(0.0, 1400.0, uPigRadius[PIG_OCHRE]);
      float haveRedD = smoothstep(0.0, 900.0, uPigRadius[PIG_RED]);
      vec3 tint = mix(SILK_DARK / SILK, mix(C_OCHRE_PALE / SILK, C_CINNABAR_PALE / SILK, 0.35 * haveRedD), haveOchreD);
      float k = uDusk * (1.0 - uNight) * (0.14 + 0.16 * toSunD * toSunD) * (1.0 - glow * 0.6);
      col *= mix(vec3(1.0), tint, k);
    }

    // 入夜
    col = lbTurn(col, lbNight(col), uNight * (1.0 - glow));

    // 坐看的延时：云影——大块的淡墨渲染顺着风滑过山野和湖面，边上积一线略深的水痕。只在延时时出现
    if (uDrift.w > 0.002) {
      // （两层的尺度乘 8000 米都是整数：uDrift.yz 折回时不跳）
      vec2 cq = wp.xz - uDrift.yz;
      float cn = texture(uNoiseTex, cq * 0.0025).g * 0.64 + texture(uNoiseTex, cq * 0.006 + 0.37).r * 0.36;
      vec2 cw = washEdge(cn, 0.50, 0.61);
      float sh = (cw.x * 0.85 + cw.y * 0.55) * uDrift.w * painted * (1.0 - glow);
      col *= 1.0 - sh * mix(0.16, 0.22, uNight);
      // 夜里：云缝里漏下来的月光在山野上一块块移过去（磁青纸上浅一层的银灰）
      float gap = (1.0 - cw.x) * uDrift.w * painted * (1.0 - glow) * uNight;
      col += gap * 0.06 * vec3(0.78, 0.84, 0.98) * clamp(uMoonDir.y * 2.5, 0.0, 1.0);
    }

    // 主角脚下的一团淡墨：画里唯一的“影子”，帮助判断落点
    vec2 dp = wp.xz - uPlayerPos.xz;
    float below = uPlayerPos.y - wp.y;
    float br = length(dp) * (1.0 + 0.25 * (tnoise(wp.xz * 3.0) - 0.5));
    float blob = smoothstep(0.66, 0.12, br) * smoothstep(-0.35, 0.05, below) * smoothstep(26.0, 0.0, below);
    // 只落在朝上的面上：贴着崖壁攀爬时，脚下那一竖条石壁的 xz 都离主角很近，不能拖成一道竖的黑影
    blob *= smoothstep(0.45, 0.7, abs(wpN.y));
    // 落白时影子跟着人一起化掉
    blob *= 1.0 - uAvatarFx.x;
    col = mix(col, mix(INK_WARM, PAPER_NIGHT * 0.45, uNight), blob * 0.40);

    // 疵的接地影（第 0 个是主角，上面画过了）：同样是一团淡墨，按各自的大小，边上被纸吃掉一点
    for (int i = 1; i < 16; i++) {
      if (i >= uShadowCount) break;
      vec4 sh = uShadows[i];
      vec2 sd = wp.xz - sh.xz;
      float sl = length(sd);
      if (sl > sh.w * 1.4) continue;
      float sb = sh.y - wp.y;
      float sn = tnoise(wp.xz * 2.2 + float(i) * 7.13);
      float b2 = smoothstep(sh.w * 1.05, sh.w * 0.3, sl * (1.0 + 0.3 * (sn - 0.5)));
      b2 *= smoothstep(-0.45, 0.05, sb) * smoothstep(6.0, 0.0, sb) * smoothstep(0.45, 0.7, abs(wpN.y));
      col = mix(col, mix(INK_WARM, PAPER_NIGHT * 0.45, uNight), b2 * 0.34);
    }

    // 地上的墨迹（命中溅下的墨，雨会洗淡）：俯视的一张墨迹图，只落在和墨迹同高的朝上的面上
    if (uMarkMap.z > 0.0) {
      // （墨迹图是从上往下看画的：图的上方是 -z）
      vec2 muv = vec2((wp.x - uMarkMap.x) / uMarkMap.z + 0.5, 0.5 - (wp.z - uMarkMap.y) / uMarkMap.z);
      if (muv.x > 0.0 && muv.y > 0.0 && muv.x < 1.0 && muv.y < 1.0) {
        vec4 mk = texture(uMarkTex, muv);
        // 高度不跟着线性过滤走（空格的高度是 0，一混就差出几米，墨边按格子一级一级断），
        // 取这一格周围四格里墨最浓的那格的高度
        vec2 mts = vec2(textureSize(uMarkTex, 0));
        vec2 mtp = muv * mts - 0.5;
        ivec2 mi0 = ivec2(floor(mtp));
        ivec2 mimax = ivec2(mts) - 1;
        float mBest = -1.0;
        float mH = mk.b;
        for (int k = 0; k < 4; k++) {
          vec4 mt = texelFetch(uMarkTex, clamp(mi0 + ivec2(k & 1, k >> 1), ivec2(0), mimax), 0);
          if (mt.r > mBest) { mBest = mt.r; mH = mt.b; }
        }
        float my = uMarkMap.w + (mH - 0.5) * 64.0;
        float on = smoothstep(0.55, 0.2, abs(wp.y - my)) * smoothstep(0.5, 0.75, wpN.y) * (1.0 - glow);
        // 远处淡出：按到主角的距离（连续的），不按到图心的距离（图心 4 米一跳，那样会闪）。图边长 48 米，以主角为心 22 米的圆总在图里
        on *= smoothstep(21.5, 18.0, length(wp.xz - uPlayerPos.xz));
        // 墨里带一点纸纹（干的地方被纸吃掉），边上一线积墨
        float grainM = texture(uNoiseTex, wp.xz * 0.9).r;
        float ink = clamp(mk.r * (0.95 + 0.3 * (grainM - 0.5)) + mk.g * 0.4, 0.0, 0.92) * on;
        vec3 inkCol = mix(mix(INK, INK_WARM, 0.35), PAPER_NIGHT * 0.35, uNight);
        col = mix(col, inkCol, ink);
      }
    }

    // 空气透视：远处罩一层薄纱（有石青是淡青，没有是淡墨），再远化进绢里；云气带就是留白
    float hb = pigCov(PIG_BLUE, wp) * painted;
    vec3 veil = mix(mix(SILK, INK_WARM, 0.20), mix(SILK, C_AZURITE_PALE, 0.72), hb);
    // 晨昏：薄纱染上一层暖色，朝着太阳的那边更浓（远山浸在暮色里，近处不变）
    vec2 sxzV = normalize(uSunDir.xz + vec2(1e-4));
    float toSunV = dot(normalize(rd.xz + vec2(1e-5)), sxzV) * 0.5 + 0.5;
    float haveRedV = smoothstep(0.0, 900.0, uPigRadius[PIG_RED]);
    vec3 warmV = mix(mix(SILK, C_OCHRE_PALE, 0.55), mix(C_OCHRE_PALE, C_CINNABAR_PALE, 0.45), haveRedV);
    veil = mix(veil, warmV, uDusk * (0.35 + 0.5 * toSunV * toSunV) * (1.0 - uNight));
    veil = lbTurn(veil, PAPER_NIGHT_LIGHT * 1.12, uNight);
    // 自己发亮的东西、刚洇开的湿颜色：远处也少被空气冲淡（晕染是这个游戏的奖赏，从山顶望下去也要看得清）
    float keep = 1.0 - max(glow * 0.6, washVivid * 0.55);
    col = mix(col, veil, air.x * 0.78 * keep);
    col = mix(col, skyCol, air.y * keep);
    col = mix(col, paper, air.z * keep * (1.0 - 0.75 * lbSunDisc * air.y));

    // 入画：开打以后，离战场 25 米外的景退后一层——颜色收一大半，罩一层薄纱，再往绢里退一些
    // （是空气透视加重：远山化进绢色，不是蒙一层冷灰的雾），25 米以内一点不动
    if (uFocusAmt > 0.001) {
      float fk = uFocusAmt * smoothstep(25.0, 60.0, length(wp - uFocus)) * keep;
      float fl = dot(col, vec3(0.299, 0.587, 0.114));
      vec3 calm = mix(col, vec3(fl), 0.6);
      calm = mix(calm, veil, 0.22);
      calm = mix(calm, paper, 0.38);
      col = mix(col, calm, fk * 0.85);
    }
  }

  // ── 勾线 ──
  // 线属于“挡在前面的那个东西”：在附近找最近的深度，线的粗细、枯润、远近淡化都按它来算，
  // 这样线上的变化钉在物体上，镜头动的时候不会闪。
  float ls = uLineScale;
  vec2 o = px * ls * 1.4;
  float zn = max(
    max(z0, uInvZ.x - uInvZ.y * texture(tDepth, vUv + vec2(o.x, o.y)).r),
    max(
      max(uInvZ.x - uInvZ.y * texture(tDepth, vUv + vec2(-o.x, o.y)).r, uInvZ.x - uInvZ.y * texture(tDepth, vUv + vec2(o.x, -o.y)).r),
      uInvZ.x - uInvZ.y * texture(tDepth, vUv + vec2(-o.x, -o.y)).r
    )
  );
  float distO = 1.0 / (zn * rdf);
  vec3 wpo = cam + rd * distO;

  // 提按与枯润：两级尺度（随距离）的噪声，过渡着用
  float lod = log2(max(distO * uLodScale, 3.0));
  float l0 = floor(lod);
  float lf = lod - l0;
  float sc = exp2(-l0);
  vec2 qa = (wpo.xz + wpo.y * vec2(0.61, 0.37)) * sc;
  vec2 qb = (wpo.zx + wpo.y * vec2(0.53, 0.71)) * sc;
  float press = mix(texture(uNoiseTex, qa * 0.55).b, texture(uNoiseTex, qa * 0.275 + 0.5).b, lf);
  float dryN = mix(texture(uNoiseTex, qb * 1.9).r, texture(uNoiseTex, qb * 0.95 + 0.5).r, lf);
  float grain = mix(texture(uBrushTex, qb * 9.0).a, texture(uBrushTex, qb * 4.5 + 0.5).a, lf);

  float farT = smoothstep(50.0, 800.0, distO);
  // 线的半宽（像素）：按得重的地方粗，远处细，雨天洇开一些
  float halfW = ls * mix(0.5, 1.75, smoothstep(0.25, 0.8, press)) * mix(1.0, 0.6, farT) * (1.0 + uRain * 0.5);
  vec2 e = texture(tLine, vUv).rg;
  float m = e.r + e.g * 0.6;
  float thr = exp(-0.5 * (halfW * halfW) / (uLineSigma * uLineSigma));
  float aa = fwidth(m) * 0.7 + 0.015 + uRain * 0.08;
  float lineA = smoothstep(thr - aa, thr + aa, m);
  // 浓淡：按得重的地方墨也浓
  lineA *= mix(0.62, 0.96, press);
  // 枯笔飞白：笔干的地方线被绢纹吃掉一些
  float dry = smoothstep(0.50, 0.78, dryN);
  lineA *= mix(1.0, smoothstep(0.30, 0.62, grain), dry * 0.85);
  // 远处的线淡；被空气冲掉
  vec2 airO = lbAirBasic(wpo, cam);
  float mistO = air.z * clamp(distO / max(dist, 1.0), 0.0, 1.0);
  lineA *= mix(1.0, 0.45, farT);
  lineA *= (1.0 - airO.y) * (1.0 - mistO) * (1.0 - airO.x * 0.45);
  // 没画完的地方只剩疏疏的草稿线
  float paintedO = lbPainted(wpo);
  // （按世界位置断开：只留下一段一段的，像起稿时随手勾的几笔）
  lineA *= mix(0.5 * smoothstep(0.48, 0.66, dryN + press * 0.4), 1.0, paintedO);

  // 入画：远处的线也退一些
  if (uFocusAmt > 0.001) lineA *= 1.0 - 0.35 * uFocusAmt * smoothstep(25.0, 60.0, length(wpo - uFocus));

  // 白描一瞬：颜色、皴擦都退回纸上，只剩勾线（画屏住了一口气）。不偏黄、不是旧照片：纸色的暖去掉大半、提亮一点，
  // 只留一丝纸气（全灰就成了另一种纸）
  if (uBaimiao > 0.001) {
    float bl = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 bp = mix(paper, vec3(dot(paper, vec3(0.3333))), 0.68) * 1.04;
    vec3 bw = bp * mix(0.92, 1.0, smoothstep(0.15, 0.75, bl));
    col = mix(col, bw, uBaimiao * 0.94);
    lineA = mix(lineA, max(lineA, smoothstep(thr * 0.75 - aa, thr * 0.75 + aa, m) * 0.85), uBaimiao);
  }

  vec3 lineCol = mix(INK, lbNightLine(), uNight);
  col = mix(col, lineCol, clamp(lineA, 0.0, 1.0) * 0.9);

  // alpha 留给最后一遍：轮廓附近需要柔化的程度
  fragColor = vec4(col, clamp((e.r + e.g * 0.5) * 1.4, 0.0, 1.0));
}
`

// ───────────────────────────── 裱到绢上 ─────────────────────────────

export const FINAL_FRAG = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
in vec2 vUv;
uniform sampler2D tCanvas;
uniform sampler2D tPaper;
uniform sampler2D uNoiseTex;
// 真的绢（赵孟頫《江村渔乐》空白处的绢，0.5 = 平均）与绢上的旧色（同一卷）：uSilkReal / uStainReal = 1 时用
uniform sampler2D tSilk;
uniform sampler2D tStain;
uniform float uSilkReal;
uniform float uStainReal;
uniform vec2 uResolution;
uniform vec2 uScreen;
uniform float uPaperScale;
uniform float uNight;
uniform float uRain;
// 抗锯齿开关（1 开 0 关，量帧时、对照时用）与门槛：x 相对门槛（占邻域最亮的比例），y 绝对门槛
uniform float uFxaa;
uniform vec2 uFxaaK;

const vec3 SILK = vec3(0.871, 0.812, 0.667);

float lumaOf(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
float lumaAt(vec2 uv) { return lumaOf(texture(tCanvas, uv).rgb); }

/**
 * 抗锯齿（FXAA 3.11 的简化版）：勾线是一个像素一个像素找出来的，近乎水平的长线（山脊、地平线）
 * 会断成一节一节的台阶；这里沿着线的走向找到台阶的两头，按位置把颜色往线的另一侧挪一点，台阶就顺了。
 * 对比度低的地方（绢纹、淡墨）直接跳过。
 */
vec3 fxaa(vec2 uv, vec2 px) {
  vec3 rgbM = texture(tCanvas, uv).rgb;
  float lumaM = lumaOf(rgbM);
  float lumaN = lumaAt(uv + vec2(0.0, px.y));
  float lumaS = lumaAt(uv - vec2(0.0, px.y));
  float lumaE = lumaAt(uv + vec2(px.x, 0.0));
  float lumaW = lumaAt(uv - vec2(px.x, 0.0));
  float rMax = max(max(max(lumaN, lumaS), max(lumaE, lumaW)), lumaM);
  float rMin = min(min(min(lumaN, lumaS), min(lumaE, lumaW)), lumaM);
  float range = rMax - rMin;
  if (range < max(uFxaaK.y, rMax * uFxaaK.x)) return rgbM;
  float lumaNW = lumaAt(uv + vec2(-px.x, px.y));
  float lumaNE = lumaAt(uv + px);
  float lumaSW = lumaAt(uv - px);
  float lumaSE = lumaAt(uv + vec2(px.x, -px.y));
  float edgeH = abs(lumaNW + lumaNE - 2.0 * lumaN) + 2.0 * abs(lumaW + lumaE - 2.0 * lumaM) + abs(lumaSW + lumaSE - 2.0 * lumaS);
  float edgeV = abs(lumaNW + lumaSW - 2.0 * lumaW) + 2.0 * abs(lumaN + lumaS - 2.0 * lumaM) + abs(lumaNE + lumaSE - 2.0 * lumaE);
  bool horz = edgeH >= edgeV;
  float l1 = horz ? lumaS : lumaW;
  float l2 = horz ? lumaN : lumaE;
  float g1 = l1 - lumaM;
  float g2 = l2 - lumaM;
  bool steep1 = abs(g1) >= abs(g2);
  float gScaled = 0.25 * max(abs(g1), abs(g2));
  float stepLen = horz ? px.y : px.x;
  float lumaLocal;
  if (steep1) {
    stepLen = -stepLen;
    lumaLocal = 0.5 * (l1 + lumaM);
  } else {
    lumaLocal = 0.5 * (l2 + lumaM);
  }
  vec2 cuv = uv;
  if (horz) cuv.y += stepLen * 0.5; else cuv.x += stepLen * 0.5;
  vec2 off = horz ? vec2(px.x, 0.0) : vec2(0.0, px.y);
  vec2 uv1 = cuv - off;
  vec2 uv2 = cuv + off;
  float e1 = lumaAt(uv1) - lumaLocal;
  float e2 = lumaAt(uv2) - lumaLocal;
  bool r1 = abs(e1) >= gScaled;
  bool r2 = abs(e2) >= gScaled;
  for (int i = 0; i < 8; i++) {
    if (r1 && r2) break;
    float q = i < 3 ? 1.0 : i < 6 ? 2.0 : 4.0;
    if (!r1) { uv1 -= off * q; e1 = lumaAt(uv1) - lumaLocal; r1 = abs(e1) >= gScaled; }
    if (!r2) { uv2 += off * q; e2 = lumaAt(uv2) - lumaLocal; r2 = abs(e2) >= gScaled; }
  }
  float d1 = horz ? uv.x - uv1.x : uv.y - uv1.y;
  float d2 = horz ? uv2.x - uv.x : uv2.y - uv.y;
  bool near1 = d1 < d2;
  float dmin = min(d1, d2);
  bool centerSmaller = lumaM < lumaLocal;
  bool good = ((near1 ? e1 : e2) < 0.0) != centerSmaller;
  float pixOff = good ? 0.5 - dmin / (d1 + d2) : 0.0;
  // 亚像素：孤立的一两个像素也抹一下（压低，免得把笔触的锋利吃掉）
  float lumaAvg = (2.0 * (lumaN + lumaS + lumaE + lumaW) + lumaNW + lumaNE + lumaSW + lumaSE) / 12.0;
  float sub = clamp(abs(lumaAvg - lumaM) / range, 0.0, 1.0);
  sub = (-2.0 * sub + 3.0) * sub * sub;
  pixOff = max(pixOff, sub * sub * 0.45);
  vec2 fuv = uv;
  if (horz) fuv.y += pixOff * stepLen; else fuv.x += pixOff * stepLen;
  return texture(tCanvas, fuv).rgb;
}

void main() {
  vec2 px = 1.0 / uResolution;
  vec4 c = texture(tCanvas, vUv);
  vec3 col = uFxaa > 0.5 ? fxaa(vUv, px) : c.rgb;
  // 轮廓处把颜色和邻居略调和一下：颜色在线边微微洇开；雨天整幅都更润
  vec2 o = px * (0.75 + uRain * 0.5);
  vec3 blur = 0.25 * (
    texture(tCanvas, vUv + vec2(o.x, o.y)).rgb + texture(tCanvas, vUv + vec2(-o.x, o.y)).rgb +
    texture(tCanvas, vUv + vec2(o.x, -o.y)).rgb + texture(tCanvas, vUv - vec2(o.x, o.y)).rgb
  );
  col = mix(col, blur, clamp(c.a * 0.35 + uRain * 0.45, 0.0, 0.9));

  // 绢：经纬、纤维、旧色
  vec2 fc = gl_FragCoord.xy / uPaperScale;
  vec4 pt = texture(tPaper, fc / 384.0);
  float aspect = uScreen.x / uScreen.y;
  vec2 big = vUv * vec2(aspect, 1.0);
  float stain = texture(uNoiseTex, big * 0.21 + 0.13).r - 0.5;
  float stain2 = texture(uNoiseTex, big * 0.83 + 0.57).g - 0.5;
  float weave = pt.r - 0.40;
  float thickWeft = pt.a;
  if (uSilkReal > 0.5) {
    // 真的绢：图里经纬约 4 像素一根，440 像素铺一块 ≈ 屏幕上 3.4 像素一根（再密就被 mipmap 抹平了）。
    // 同一块图重复会看出来（图里有一处丝结、一道细裂）：再错开取一次，按很低频的噪声在两次之间换——
    // 只平移不旋转（经纬的方向不能变），按方差混（换的地方纹理不会变淡）
    vec2 su = fc / 440.0;
    float s1 = texture(tSilk, su).r - 0.5;
    float s2 = texture(tSilk, su + vec2(0.37, 0.61)).r - 0.5;
    float k = smoothstep(0.35, 0.65, texture(uNoiseTex, fc * 0.0011 + 0.21).r);
    weave = (s1 * (1.0 - k) + s2 * k) / sqrt((1.0 - k) * (1.0 - k) + k * k) * 1.5;
    // 真绢里已经有粗细不匀的丝，代码画的粗纬线收一些
    thickWeft *= 0.4;
  }
  if (uStainReal > 0.5) {
    // 旧色：同一卷天空处的水渍、霉点、经向的深浅条（镜像平铺，钉在画面上——画就是这块绢）
    stain = (texture(tStain, big * vec2(0.45, 1.1) + vec2(0.07, 0.11)).r - 0.5) * 1.25;
  }

  // 这个像素上了多少颜料：矿物颜料颗粒粗，积在经纬的凹处
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  float pig = smoothstep(0.04, 0.20, length(col - SILK * (l / 0.8131)));
  float dayAmt = 1.0 - uNight * 0.55;

  float tex = 1.0 + weave * (0.050 + 0.045 * pig) * dayAmt;
  tex += (pt.g - 0.5) * 0.045 * dayAmt;
  tex -= thickWeft * 0.035 * dayAmt;
  tex += (pt.b - 0.5) * 0.10 * pig * dayAmt;
  tex += stain * 0.07 + stain2 * 0.035;
  col *= tex;

  // 卷子边上颜色旧一些
  vec2 q = vUv - 0.5;
  float edge = smoothstep(0.30, 0.78, length(q * vec2(1.0, 1.12)) + stain * 0.10);
  col *= 1.0 - edge * mix(0.16, 0.30, uNight);
  col = mix(col, col * vec3(1.0, 0.975, 0.93), edge * 0.5 * (1.0 - uNight));

  fragColor = vec4(col, 1.0);
}
`
