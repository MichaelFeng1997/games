// 软体：墨猪那一团湿墨。不用骨骼：一个球，顶点着色器里按几个参数推成形——
// 卧着像一头睡着的猪（长、背上一道缓弧、前头低一点），滚的时候团成球、表面跟着转，涨的时候鼓到九米，
// 分的时候中间收腰、裂成两半。法线在顶点里用两个邻点差出来，勾线只勾外轮廓（lbLineN 设成常量）。
//
// 片元：一笔没骨——背上饱墨的浓，往两肋、肚下化成淡墨，浓淡交界随墨流走（破墨的毛边、积一线水痕）；
// 轮廓里一圈湿边更浓，外面一层半透明的壳往绢里洇。没有高光。墨少了，淡墨往背上爬；干了，身上起飞白。
// 两种“骨”：竹桩串住时竹竿从身子里透出来（几道带节的淡竖条），竖劈、坠击留下的枯笔骨是一道竖着的飞白。
// 轻笔打在没有骨的身上只划出一道白痕，一会儿就合上（“只能划掉表面”）。
//
// 勾线分组号 OUTLINE_GROUP.mozhu（243），不被跟随相机淡出。墨滴（甩出去的那三滴）和墨浪也在这里。

import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { OUTLINE_GROUP } from '../../core/types'
import { makePaintMaterial, makeStrokeMaterial } from '../../render/materials'

/** 卧着的大小（米）：长 6、高 3.5、宽 4 */
export const BLOB_DIMS = { len: 6, height: 3.5, width: 4 }

const BLOB_VERT = /* glsl */ `
uniform vec3 uDims;      // 半宽、半高、半长（卧着）
uniform float uBall;     // 0 卧 … 1 团成球
uniform float uBallR;    // 球的半径
uniform float uSwell;    // 0 … 1 涨到最大
uniform float uRoll;     // 滚：表面绕本地 x 轴转过的角
uniform float uStretch;  // 沿前后拉长（>1）/ 压扁（<1）
uniform float uSquash;   // 上下压扁（>0）/ 拔高（<0）
uniform float uPinch;    // 分：中间收腰 0 … 1
uniform float uSink;     // 沉进池里 0 … 1
uniform float uLumps;    // 甩：背上鼓起三个包
uniform vec4 uJiggle;    // 挨打的颤：本地方向 xyz、振幅
uniform float uJigT;     // 颤了多久（秒）
uniform vec4 uSkewer;    // 串住：竹桩在本地的 x、z，竹竿散开的半径，程度
uniform float uSeed;
uniform float uSlump;    // 塌：0 … 1（赢了以后塌成圆丘）
uniform float uGrow;     // 往外胀多少米（洇边的那层壳用；身子本身是 0）
uniform float uFade;     // 褪（收场：收进墨猪石里）
out vec3 vMat;
out float vTopness;

vec3 rotX(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }

/** 单位球上的方向 u → 本地的点（米，脚底中心为原点，前 = -z） */
vec3 blobShape(vec3 u) {
  // 表面的纹理坐标跟着滚
  vec3 m = rotX(u, -uRoll);
  float t = uTime;
  // 慢慢起伏（湿墨自己在动）
  float wob = vnoise3(m * 1.6 + vec3(uSeed, t * 0.35, -t * 0.22)) - 0.5;
  float wob2 = vnoise3(m * 3.4 + vec3(-t * 0.5, uSeed, t * 0.3)) - 0.5;
  float calm = 1.0 - 0.6 * uSwell;

  // ── 卧：椭球，背上一道弧，前头（-z）低、窄一点，底下塌开 ──
  vec3 hd = uDims;
  float zf = u.z;                    // -1 前头 … 1 后臀
  float head = smoothstep(0.2, -0.95, zf);
  vec3 p = u * vec3(hd.x * (1.0 - 0.18 * head), hd.y * (1.0 - 0.22 * head + 0.06 * smoothstep(-0.2, 0.6, zf)), hd.z);
  // 底下塌开：越往下越往外摊，贴地一圈像洇在砚面上的墨
  float low = smoothstep(0.3, -1.0, u.y);
  p.xz *= 1.0 + 0.16 * low + 0.14 * smoothstep(-0.55, -0.95, u.y);
  // 猪相：前头一个钝鼻头，额上两只软软耷下来的耳朵（只在卧着时有；团起来、涨、塌都收掉）
  float lying = (1.0 - uBall) * (1.0 - uSwell) * (1.0 - uSlump);
  // 鼻头：前头一截钝的，正面平（平台形，不是尖）
  float snout = smoothstep(0.82, 0.95, dot(u, normalize(vec3(0.0, 0.05, -1.0))));
  p.z -= snout * hd.z * 0.22 * lying;
  // 头后一道肉褶：胖
  float fold = exp(-pow((u.z + 0.42) / 0.09, 2.0)) * smoothstep(-0.4, 0.2, u.y);
  p.xy *= 1.0 - 0.11 * fold * lying;
  for (int i = 0; i < 2; i++) {
    float sx = i == 0 ? 1.0 : -1.0;
    vec3 ed = normalize(vec3(0.55 * sx, 0.62, -0.5));
    float ear = pow(max(dot(u, ed), 0.0), 18.0);
    // 两只软耳朵，往外、往前耷下来，盖着眼睛上头；从侧面看得出是一头猪
    p += vec3(0.6 * sx, 0.12, -0.8) * ear * hd.y * 0.52 * lying;
  }
  p.y += hd.y * 0.92;
  if (p.y < 0.0) p.y *= 0.12;
  // 呼吸
  p *= 1.0 + 0.025 * sin(t * 1.3 + uSeed);

  // ── 团成球（滚）──
  vec3 b = u * uBallR;
  b.y += uBallR * 0.96;
  if (b.y < 0.0) b.y *= 0.15;
  p = mix(p, b, uBall);

  // ── 涨：往上、往外鼓到九米高 ──
  float sw = uSwell * uSwell * (3.0 - 2.0 * uSwell);
  p.xz *= 1.0 + 0.55 * sw;
  p.y *= 1.0 + 1.6 * sw;

  // ── 前后拉长、上下压扁（滚的快慢、撞上东西） ──
  p.z *= uStretch;
  p.xy *= 1.0 / sqrt(max(uStretch, 0.2));
  p.y *= 1.0 - uSquash;
  p.xz *= 1.0 + uSquash * 0.5;

  // ── 分：中间收腰，两头往外挪 ──
  float waist = exp(-pow(p.z / (hd.z * 0.45), 2.0));
  p.xy *= 1.0 - 0.85 * uPinch * waist;
  p.z += sign(p.z) * uPinch * hd.z * 0.35;

  // ── 甩：背上三个包 ──
  if (uLumps > 0.0) {
    for (int i = 0; i < 3; i++) {
      float a = (float(i) - 1.0) * 0.55;
      vec3 dir = normalize(vec3(sin(a) * 0.5, 1.0, -0.35 + cos(a) * 0.2));
      float k = pow(max(dot(u, dir), 0.0), 18.0);
      p += dir * k * uLumps * 0.9;
    }
  }

  // 起伏、挨打的颤
  p += normalize(p - vec3(0.0, hd.y * 0.9, 0.0) + 1e-4) * (wob * 0.22 + wob2 * 0.08) * calm * (1.0 - 0.6 * uBall);
  float jig = uJiggle.w * exp(-uJigT * 4.0) * sin(uJigT * 21.0);
  p += uJiggle.xyz * jig * max(dot(u, normalize(uJiggle.xyz + 1e-4)), 0.0) * 0.6;

  // ── 串住：贴着竹桩往里收 ──
  if (uSkewer.w > 0.0) {
    vec2 d = p.xz - uSkewer.xy;
    float r = length(d);
    p.xz -= d * uSkewer.w * 0.35 * exp(-r * r / (uSkewer.z * uSkewer.z * 4.0));
  }

  // ── 沉进池里：矮下去、摊开 ──
  p.y = p.y * (1.0 - 0.45 * uSink) - 0.25 * uSink;
  p.xz *= 1.0 + 0.12 * uSink;

  // ── 塌成圆丘 ──
  if (uSlump > 0.0) {
    vec3 mound = u * vec3(1.5, 0.95, 1.3);
    mound.y += 0.55;
    if (mound.y < 0.0) mound.y *= 0.1;
    p = mix(p, mound, uSlump);
  }
  // ── 褪：一笔竖落下来的时候，圆丘往里收进墨猪石（比石头小），让石头从顶上画出来，不是一团发白的气球罩着它 ──
  if (uFade > 0.0) p *= 1.0 - 0.42 * uFade;
  return p;
}

void vertLocal(inout vec3 p, inout vec3 n) {
  vec3 u = normalize(position);
  vec3 t1 = normalize(cross(u, abs(u.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(u, t1);
  float e = 0.03;
  vec3 a = blobShape(u);
  vec3 b = blobShape(normalize(u + t1 * e));
  vec3 c = blobShape(normalize(u + t2 * e));
  n = normalize(cross(b - a, c - a));
  if (dot(n, a - vec3(0.0, uDims.y, 0.0)) < 0.0) n = -n;
  p = a + n * uGrow;
  vMat = rotX(u, -uRoll);
  vTopness = u.y;
}
`

const BLOB_FRAG = /* glsl */ `
uniform float uInk;      // 整只的墨 0..1：少了，淡墨的块越来越大，像墨快用完了
uniform float uDry;      // 第三幕：干了，肚里的干笔露出来
uniform vec4 uBone;      // 枯笔骨：本地 x、y、z（落笔处），程度
uniform vec4 uSkewerF;   // 串住：竹桩在本地的 x、z，散开半径，程度
uniform vec4 uScratch;   // 划痕：本地方向 xyz，程度
uniform float uSeed;
uniform float uFade;     // 褪（塌成石头时）
uniform vec4 uEye;       // 眼：睁开 0..1、瞪 0..1、挤（挨了一下、被串住）0..1
uniform vec3 uDims;
uniform float uBall;
uniform float uSwell;
uniform float uSlump;
in vec3 vMat;
in float vTopness;

/** 头上的一处：m 在球面上离 dir 多远，拆成切面上的两个分量（单位：弧度 / r） */
vec2 facePatch(vec3 m, vec3 dir, float r) {
  vec3 tx = normalize(cross(vec3(0.0, 1.0, 0.0), dir));
  vec3 ty = cross(dir, tx);
  return vec2(dot(m, tx), dot(m, ty)) / r;
}

float hashB(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

/** 一笔枯笔：s 横着（-1..1 是笔宽），t 顺着笔走。返回 0..1（露白的丝）：顺着笔长长的丝，偶尔断开 */
float dryStroke(float s, float t, float seed) {
  float edge = smoothstep(1.0, 0.55, abs(s));
  float fiber = tnoise(vec2(s * 9.0 + seed * 13.0, t * 0.35 + seed * 7.0));
  float breakup = tnoise(vec2(s * 1.7 + seed * 5.0, t * 1.1 + 3.0));
  return edge * smoothstep(0.46, 0.64, fiber) * smoothstep(0.28, 0.56, breakup + (1.0 - abs(s)) * 0.25);
}

void paint(inout vec3 col, inout float line, vec3 N) {
  vec3 V = normalize(uCamPos - vWorldPos);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float lit = softLight(N);
  // 涨的时候墨被撑薄：淡墨的块往外长（不然鼓到九米是一个光溜溜的黑蛋）
  float thin = clamp(1.0 - uInk + 0.42 * uSwell, 0.0, 1.0);
  float t = uTime;
  // 流着的墨：身上的坐标（跟着滚）做一次扭曲，慢慢地流——它是活的一池墨，不是一块石头
  vec3 q = vMat * 1.25 + vec3(uSeed * 1.7, 0.0, -uSeed);
  vec3 w = vec3(vnoise3(q + vec3(0.0, t * 0.07, 0.0)), vnoise3(q + vec3(5.2, 1.3, -t * 0.06)), vnoise3(q + vec3(2.1, -t * 0.05, 3.3))) - 0.5;
  float f = vnoise3(q * 1.5 + w * 2.2 + vec3(0.0, -t * 0.05, 0.0));
  float f2 = vnoise3(q * 4.0 + w * 3.0 + 11.0);
  float flow = f * 0.75 + f2 * 0.25;
  // 一笔没骨：背上一道浓墨（笔肚饱墨压下去的地方），往两肋、肚下化成淡墨；
  // 浓淡的交界随墨流走，是破墨的毛边。墨少了，淡墨往背上爬
  float top = vTopness;
  float back = smoothstep(-0.05, 0.72, top + (flow - 0.5) * 1.1 - thin * 0.3);
  float vBack = 0.015 + 0.035 * washRamp(lit);
  float vFlank = 0.25 + 0.08 * washRamp(lit) + 0.14 * thin + 0.12 * (f2 - 0.5);
  float v = mix(vFlank, vBack, back);
  // 破墨的水痕：浓淡交界积一线深墨
  float edgeK = back * (1.0 - back) * 4.0;
  v -= 0.09 * edgeK * edgeK;
  // 淡墨里几块更淡的清墨，边上也积一线（墨少了越来越多）
  float th = mix(0.66, 0.52, thin);
  vec2 pe = washEdge(flow, th, th + 0.14);
  float pale = pe.x * (1.0 - back);
  v = mix(v, 0.4 + 0.1 * thin, pale * 0.85);
  v -= 0.08 * pe.y * (1.0 - back);
  // 笔路：一大笔顺着身子拖过去，留下几道顺长的笔丝（浓处几乎看不出，淡处明显）
  float around = atan(vMat.y, vMat.x);
  // 笔丝绕着身子的长轴走，在两头（鼻头、臀，团成球滚的时候转到正面）会收成一个“瓜蒂”：那里淡掉
  float pole = 1.0 - smoothstep(0.62, 0.92, abs(normalize(vMat).z));
  float streak = tnoise(vec2(around * 10.0 + uSeed * 3.0, vMat.z * 1.1 + f * 0.6));
  v += (streak - 0.5) * mix(0.1, 0.03, back) * pole;
  // 第三幕：墨干了，两肋起飞白——顺着笔路一道道露出绢来
  if (uDry > 0.0) {
    // 细丝（横里很密），再按块断开：远看是一层干涩的灰，不是一道道条纹
    float fib = tnoise(vec2(around * 40.0 + uSeed, vMat.z * 1.6 + 4.0));
    float brk = tnoise(vec2(around * 5.0 + 9.0, vMat.z * 2.4 + f * 1.5));
    float dryb = smoothstep(0.56, 0.72, fib) * smoothstep(0.42, 0.7, brk) * pole;
    v = mix(v, 0.7, dryb * uDry * (1.0 - back * 0.7) * 0.6);
  }
  // 肚底贴着砚面的一圈积墨
  v = mix(v, 0.03, smoothstep(-0.5, -0.88, top) * 0.85);
  // 湿边：轮廓里一圈最浓
  v = mix(v, min(v, 0.03), smoothstep(0.42, 0.04, ndv));

  // ── 脸：留白画出来的。鼻头一圈淡墨、两点鼻孔；眼睛是绢上留的一枚杏仁，中间一点焦墨 ──
  float face = (1.0 - uBall) * smoothstep(0.35, 0.05, uSwell) * (1.0 - uSlump) * (1.0 - uFade);
  vec3 mu = normalize(vMat);
  if (face > 0.01 && mu.z < -0.35) {
    vec3 sd = normalize(vec3(0.0, 0.05, -1.0));
    vec2 sp = facePatch(mu, sd, 0.28);
    float sr = length(sp * vec2(1.0, 1.25));
    // 鼻头不是一圈圆规画的线：淡墨一晕，边上一笔焦墨，粗细跟着墨走、上沿断开（不然像卡通猪）
    float disc = smoothstep(1.0 + 0.12 * (f - 0.5), 0.8, sr);
    v = mix(v, 0.3 + 0.06 * (f2 - 0.5), disc * 0.7 * face);
    float rimW = 0.05 + 0.07 * f2;
    float rimBreak = smoothstep(0.35, 0.05, sp.y + 0.25 * (flow - 0.5));
    v = mix(v, 0.03, smoothstep(rimW, rimW * 0.3, abs(sr - 0.95)) * mix(0.35, 1.0, rimBreak) * face);
    // 鼻孔：两个圆点太像卡通，改成两笔往里斜的短顿笔（上头重、下头收），边缘带一点墨的毛
    for (int i = 0; i < 2; i++) {
      float sx = i == 0 ? 1.0 : -1.0;
      vec2 q = sp - vec2(sx * 0.3, -0.02);
      q = vec2(q.x * 0.94 - sx * q.y * 0.34, q.y * 0.94 + sx * q.x * 0.34);
      float taper = mix(0.6, 1.25, smoothstep(-0.22, 0.2, q.y));
      float nr = length(q * vec2(1.85 / taper, 0.62)) + 0.04 * (f2 - 0.5);
      v = mix(v, 0.02, smoothstep(0.2, 0.13, nr) * face);
    }
    for (int i = 0; i < 2; i++) {
      float sx = i == 0 ? 1.0 : -1.0;
      vec2 e = facePatch(mu, normalize(vec3(sx * 0.42, 0.36, -0.83)), 0.13);
      e.x *= sx;
      float ax = abs(e.x);
      if (ax > 1.3 || abs(e.y) > 1.3) continue;
      float open = clamp(uEye.x * (1.0 - uEye.z), 0.0, 1.0);
      // 睁：杏仁形，瞪的时候更圆
      float lid = (0.34 + 0.22 * uEye.y) * open * (1.0 - ax * ax);
      float almond = smoothstep(0.07, 0.0, abs(e.y - 0.05 * e.x) - lid) * step(ax, 1.0);
      // 合：一道往下弯的细缝（睡着）；挤：两道斜的（疼）
      float shut = 1.0 - open;
      float sleepLine = smoothstep(0.1, 0.02, abs(e.y + 0.22 * (1.0 - ax * ax))) * smoothstep(1.0, 0.75, ax);
      float squeeze = smoothstep(0.1, 0.02, abs(e.y - 0.35 * (e.x + 0.15))) * smoothstep(0.95, 0.6, ax) * uEye.z;
      float white = max(almond * open, max(sleepLine * shut * (1.0 - uEye.z), squeeze));
      v = mix(v, 0.86, white * face);
      float pupil = smoothstep(0.34, 0.24, length(e - vec2(0.1, -0.02)) - 0.06 * uEye.y);
      v = mix(v, 0.0, pupil * almond * open * face);
    }
  }

  // 骨：肚里几根干笔（它仅有的骨）。第三幕露出来；墨快没了也透出一点
  float boneVis = max(uDry, smoothstep(0.55, 0.95, thin) * 0.55);
  if (boneVis > 0.01) {
    float bones = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      // 顺着身子的长向，三根略弯的干笔，各在不同的高低、左右
      float ang = -0.9 + fi * 0.9 + 0.15 * sin(vMat.z * 2.2 + fi);
      vec2 dir = vec2(sin(ang), cos(ang));
      vec2 nm = normalize(vMat.xy + 1e-4);
      float off = dot(nm, dir);
      float sAcross = acos(clamp(off, -1.0, 1.0)) / 0.3 * sign(nm.x * dir.y - nm.y * dir.x + 1e-5);
      float along = smoothstep(-0.95, -0.55, vMat.z) * smoothstep(0.95, 0.5, vMat.z) * (0.6 + 0.4 * fi / 2.0);
      bones = max(bones, dryStroke(clamp(sAcross, -1.5, 1.5), vMat.z * 3.0 + fi * 4.0, uSeed + fi) * along);
    }
    v = mix(v, 0.8, bones * boneVis * 0.85);
  }

  // 枯笔骨：竖劈、坠击留下的一道竖着的飞白，画在朝着出手的人那一面（uBone.xz 是那个方位），
  // 从背上落笔、往下渐枯，宽约 0.8 米：隔着十米也看得见“它有骨了”
  if (uBone.w > 0.0) {
    vec2 bd = normalize(uBone.xz + 1e-4);
    vec2 pd = normalize(vLocalPos.xz + 1e-4);
    float s1 = (pd.x * bd.y - pd.y * bd.x) / 0.26;
    float facing = smoothstep(0.2, 0.6, dot(pd, bd));
    float hgt = clamp(vLocalPos.y / max(uDims.y * 2.0, 0.1), 0.0, 1.0);
    float press = mix(0.55, 1.0, smoothstep(0.1, 0.75, hgt));
    float stroke = dryStroke(s1 / press, vLocalPos.y * 1.2, uSeed + 9.0) * facing;
    float body = smoothstep(1.0, 0.65, abs(s1) / press) * facing;
    v = mix(v, 0.86, clamp(stroke * 1.25 + body * 0.25, 0.0, 1.0) * uBone.w);
  }
  // 竹骨：竹桩从身子里透出来——几道带节的淡竖条
  if (uSkewerF.w > 0.0) {
    vec2 d = vLocalPos.xz - uSkewerF.xy;
    float r = length(d);
    float near = smoothstep(uSkewerF.z * 1.7, uSkewerF.z * 0.4, r);
    float ang = atan(d.y, d.x);
    float culm = smoothstep(0.32, 0.0, abs(fract(ang * 1.1 + uSeed) - 0.5));
    float node = smoothstep(0.05, 0.0, abs(fract(vLocalPos.y * 2.3) - 0.5) - 0.42);
    float bone = near * (culm * 0.8 + 0.25) * (1.0 - node * 0.6) * uSkewerF.w;
    v = mix(v, 0.9, clamp(bone, 0.0, 1.0));
  }
  // 划痕：轻笔划过，留一道白，很快合上
  if (uScratch.w > 0.0) {
    vec3 sd = normalize(uScratch.xyz + 1e-4);
    float a = dot(normalize(vLocalPos - vec3(0.0, 1.6, 0.0)), sd);
    float along = dot(vLocalPos, normalize(cross(sd, vec3(0.0, 1.0, 0.0)) + 1e-4));
    float mark = smoothstep(0.82, 0.95, a) * smoothstep(0.08, 0.0, abs(fract(vLocalPos.y * 0.9 + along * 0.25) - 0.5) - 0.38);
    v = mix(v, 0.85, mark * uScratch.w);
  }
  col = inkWash(v + uFade * 0.12);
  line = 1.0;
  lbLineN = vec3(0.0, 1.0, 0.0);
}
`

/** 洇边：身子外面胀出去一点的一层壳，只画背面，贴着轮廓一圈半透明的墨，往绢里化开 */
const FRINGE_FRAG = /* glsl */ `
uniform float uFade;
uniform float uInk;
in vec3 vMat;
vec4 stroke() {
  vec3 V = normalize(uCamPos - vWorldPos);
  float f = abs(dot(normalize(vWorldNormal), V));
  // 壳的外沿（f→0）透明，往里浓；毛边用噪声撕开，像墨顺着绢丝往外跑
  float feather = tnoise(vMat.xz * 9.0 + vMat.y * 5.0 + uTime * 0.03);
  float clump = vnoise3(vMat * 3.0 + vec3(0.0, uTime * 0.05, 0.0));
  float a = smoothstep(0.08, 0.75, f + (feather - 0.5) * 0.45 + (clump - 0.5) * 0.3);
  a *= a * 0.5 * (1.0 - uFade);
  a *= softDepth(0.6);
  return vec4(INK, a);
}
`

export interface BlobUniforms {
  [k: string]: THREE.IUniform
  uDims: { value: THREE.Vector3 }
  uBall: { value: number }
  uBallR: { value: number }
  uSwell: { value: number }
  uRoll: { value: number }
  uStretch: { value: number }
  uSquash: { value: number }
  uPinch: { value: number }
  uSink: { value: number }
  uLumps: { value: number }
  uJiggle: { value: THREE.Vector4 }
  uJigT: { value: number }
  uSkewer: { value: THREE.Vector4 }
  uSkewerF: { value: THREE.Vector4 }
  uSeed: { value: number }
  uSlump: { value: number }
  uInk: { value: number }
  uDry: { value: number }
  uBone: { value: THREE.Vector4 }
  uScratch: { value: THREE.Vector4 }
  uFade: { value: number }
  uGrow: { value: number }
  uEye: { value: THREE.Vector4 }
}

let sphere: THREE.BufferGeometry | null = null
let shellSphere: THREE.BufferGeometry | null = null
/**
 * 带索引的球：顶点着色器很重（每个顶点推三次形），Icosahedron 不带索引时每个顶点要算六遍；
 * 去掉 uv（着色器不用）再合并，28 细分从 50460 个顶点降到 8412 个，形一点不变
 */
function indexedSphere(detail: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, detail)
  geo.deleteAttribute('uv')
  const out = mergeVertices(geo)
  geo.dispose()
  return out
}
/** 洇边的壳用粗一点的球（只看轮廓） */
function blobShellGeometry(): THREE.BufferGeometry {
  if (!shellSphere) {
    shellSphere = indexedSphere(14)
    shellSphere.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3, 0), 10.5)
  }
  return shellSphere
}
function blobGeometry(): THREE.BufferGeometry {
  if (!sphere) {
    sphere = indexedSphere(28)
    // 位置在顶点着色器里推：包围球放大，免得被视锥裁掉
    sphere.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3, 0), 10)
  }
  return sphere
}

/** 一团墨：网格 + 它自己的一份参数。pos 是脚底中心，yaw 是朝向（前 = -z） */
export class SoftBlob {
  readonly mesh: THREE.Mesh
  readonly u: BlobUniforms
  /** 大小（1 = 墨猪；分开后的半只约 0.72） */
  size = 1

  constructor(scene: THREE.Object3D, name: string, seed: number) {
    this.u = {
      uDims: { value: new THREE.Vector3(BLOB_DIMS.width / 2, BLOB_DIMS.height / 2, BLOB_DIMS.len / 2) },
      uBall: { value: 0 },
      uBallR: { value: 1.85 },
      uSwell: { value: 0 },
      uRoll: { value: 0 },
      uStretch: { value: 1 },
      uSquash: { value: 0 },
      uPinch: { value: 0 },
      uSink: { value: 0 },
      uLumps: { value: 0 },
      uJiggle: { value: new THREE.Vector4(0, 1, 0, 0) },
      uJigT: { value: 10 },
      uSkewer: { value: new THREE.Vector4() },
      uSkewerF: { value: new THREE.Vector4() },
      uSeed: { value: seed },
      uSlump: { value: 0 },
      uInk: { value: 1 },
      uDry: { value: 0 },
      uBone: { value: new THREE.Vector4() },
      uScratch: { value: new THREE.Vector4() },
      uFade: { value: 0 },
      uGrow: { value: 0 },
      uEye: { value: new THREE.Vector4(0, 0, 0, 0) },
    }
    const mat = makePaintMaterial({
      name: 'mozhu-blob',
      id: OUTLINE_GROUP.mozhu,
      vertex: BLOB_VERT,
      fragment: BLOB_FRAG,
      uniforms: this.u,
    })
    this.mesh = new THREE.Mesh(blobGeometry(), mat)
    this.mesh.name = name
    this.mesh.frustumCulled = true
    scene.add(this.mesh)
    // 洇边的壳：同一套形，往外胀 0.22 米，只画背面
    this.shellU = { ...this.u, uGrow: { value: 0.22 } }
    const fringe = makeStrokeMaterial({ name: 'mozhu-fringe', vertex: BLOB_VERT, fragment: FRINGE_FRAG, uniforms: this.shellU, side: THREE.BackSide })
    this.shell = new THREE.Mesh(blobShellGeometry(), fringe)
    this.shell.name = `${name}-fringe`
    this.mesh.add(this.shell)
  }

  readonly shell: THREE.Mesh
  private readonly shellU: Record<string, THREE.IUniform>

  /** 按大小重设卧着的尺寸 */
  setSize(s: number): void {
    this.size = s
    this.shellU.uGrow.value = 0.22 * s
    this.u.uDims.value.set((BLOB_DIMS.width / 2) * s, (BLOB_DIMS.height / 2) * s, (BLOB_DIMS.len / 2) * s)
    this.u.uBallR.value = 1.85 * s
  }

  place(pos: THREE.Vector3, yaw: number): void {
    this.mesh.position.copy(pos)
    this.mesh.rotation.set(0, yaw, 0)
  }

  /** 挨了一下：往 dir（世界）方向颤 */
  jiggle(dirWorld: THREE.Vector3, amp: number): void {
    const local = dirWorld.clone().applyAxisAngle(_Y, -this.mesh.rotation.y)
    this.u.uJiggle.value.set(local.x, local.y, local.z, amp)
    this.u.uJigT.value = 0
  }

  /** 世界坐标 → 本地（脚底中心、未转向） */
  toLocal(world: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(world).sub(this.mesh.position).applyAxisAngle(_Y, -this.mesh.rotation.y)
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh)
    ;(this.mesh.material as THREE.Material).dispose()
    ;(this.shell.material as THREE.Material).dispose()
  }
}

const _Y = new THREE.Vector3(0, 1, 0)

// ───────────────────────────── 墨滴（甩出去的） ─────────────────────────────

const DROP_FRAG = /* glsl */ `
void paint(inout vec3 col, inout float line, vec3 N) {
  float lit = softLight(N);
  col = inkWash(0.03 + 0.08 * washRamp(lit));
  line = 1.0;
  lbLineN = vec3(0.0, 1.0, 0.0);
}
`

/** 甩出去的墨滴：一组实例（最多 max 个），每个有位置、大小、拉长方向 */
export class DropField {
  readonly mesh: THREE.InstancedMesh
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private s = new THREE.Vector3()
  private up = new THREE.Vector3(0, 1, 0)
  private n = 0

  constructor(scene: THREE.Object3D, max: number) {
    const geo = new THREE.IcosahedronGeometry(1, 3)
    const mat = makePaintMaterial({ name: 'mozhu-drops', id: OUTLINE_GROUP.mozhu, fragment: DROP_FRAG })
    this.mesh = new THREE.InstancedMesh(geo, mat, max)
    this.mesh.name = 'mozhu-drops'
    this.mesh.count = 0
    this.mesh.frustumCulled = false
    scene.add(this.mesh)
  }

  begin(): void {
    this.n = 0
  }

  /** 放一滴：pos 心，r 半径，vel 方向（拉长成泪滴） */
  add(pos: THREE.Vector3, r: number, vel: THREE.Vector3): void {
    if (this.n >= this.mesh.instanceMatrix.count) return
    const sp = vel.length()
    if (sp > 1e-3) this.q.setFromUnitVectors(this.up, this.s.copy(vel).divideScalar(sp))
    else this.q.identity()
    const k = 1 + Math.min(0.9, sp * 0.05)
    this.s.set(r / Math.sqrt(k), r * k, r / Math.sqrt(k))
    this.m.compose(pos, this.q, this.s)
    this.mesh.setMatrixAt(this.n++, this.m)
  }

  end(): void {
    this.mesh.count = this.n
    this.mesh.instanceMatrix.needsUpdate = true
  }
}

// ───────────────────────────── 墨浪（涨破以后贴地推出去的一圈） ─────────────────────────────

// 截面不是对称的一圈管子（那样像个游泳圈）：里侧是浪推过去拖出的一长片淡墨，贴着地慢慢起来；
// 外侧是陡的浪头，顶上往外探一点。浪头一笔焦墨，顶上起飞白；拖着的那一片越往里越淡、化进砚面的湿墨里。
const WAVE_VERT = /* glsl */ `
uniform float uR;       // 浪头的半径
uniform float uH;       // 浪高
uniform float uLife;    // 0..1：1 刚起，0 散了
out float vSide;        // 0 拖尾的最里 … 0.78 浪顶 … 1 浪脚（外）
out vec2 vDir;          // 这一点在圈上的方向（片元里拿来顺着浪走，不在某个角上断开）
void vertLocal(inout vec3 p, inout vec3 n) {
  // position.xz 是单位圆上的方向；uv.x 是截面上从里到外的 0..1（见 InkWave 的几何）
  vec2 dir = normalize(position.xz + 1e-5);
  float ang = atan(dir.y, dir.x);
  // 浪头一段高一段低，跟着时间往前滚（不是一圈齐的）
  float wob = (0.16 * sin(ang * 7.0 + uTime * 3.0) + 0.1 * sin(ang * 13.0 - uTime * 4.1)) * uLife;
  float s = uv.x;
  float off, y;
  if (s < 0.78) {
    float k = s / 0.78;
    off = mix(-min(2.4, uR * 0.85), 0.0, k);   // 拖尾：从里面 2.4 米处贴着地起来（刚破时短一点，不穿过圆心）
    y = pow(k, 2.2);
  } else {
    float k = (s - 0.78) / 0.22;
    off = 0.38 * k + 0.16 * sin(3.14159 * k);   // 浪头：往外探，再落下
    y = cos(k * 1.5708);
  }
  float h = y * uH * (1.0 + wob);
  p = vec3(dir.x * (uR + off), h, dir.y * (uR + off));
  // 拖尾朝上、浪头朝外
  float face = smoothstep(0.7, 0.9, s);
  n = normalize(vec3(dir.x * face * 1.2, 1.0 - 0.5 * face, dir.y * face * 1.2));
  vSide = s;
  vDir = dir;
}
`

const WAVE_FRAG = /* glsl */ `
uniform float uLife;
in float vSide;
in vec2 vDir;
void paint(inout vec3 col, inout float line, vec3 N) {
  float lit = softLight(N);
  float s = vSide;
  vec2 wp = vWorldPos.xz;
  float n1 = tnoise(wp * 1.3 + uTime * 0.2);
  // 拖尾：一片淡墨，越往里越淡（化进砚面的湿墨），边上被绢丝撕毛
  float tail = smoothstep(0.0, 0.72, s + (n1 - 0.5) * 0.25);
  float v = mix(0.5, 0.08, tail);
  // 浪头：一笔焦墨；顶上一绺飞白（顺着浪走的细丝，断续）
  float front = smoothstep(0.7, 0.8, s);
  v = mix(v, 0.03 + 0.05 * washRamp(lit), front);
  float crest = smoothstep(0.66, 0.78, s) * (1.0 - smoothstep(0.8, 0.9, s));
  float fib = tnoise(vec2(s * 60.0, 0.0) + vDir * 3.0 + n1 * 0.6);
  float brk = tnoise(wp * 0.9 + 7.0);
  v = mix(v, 0.82, crest * smoothstep(0.5, 0.68, fib) * smoothstep(0.35, 0.6, brk));
  // 散：浓墨化开成砚面上那一层湿墨的灰（约 0.3），不往绢白里退；勾线跟着没了
  float die = 1.0 - uLife;
  col = inkWash(mix(v, 0.3 + 0.1 * n1, die * 0.85));
  line = mix(0.15, 0.9, front) * (1.0 - die);
  lbLineN = vec3(0.0, 1.0, 0.0);
}
`

/** 一圈墨浪 */
export class InkWave {
  readonly mesh: THREE.Mesh
  readonly u = { uR: { value: 1 }, uH: { value: 0.7 }, uLife: { value: 0 } }

  constructor(scene: THREE.Object3D) {
    const seg = 96
    // 截面上的点（0 拖尾最里 … 0.78 浪顶 … 1 浪脚）：浪头一带密一点，形在顶点着色器里推
    const S = [0, 0.18, 0.36, 0.52, 0.63, 0.7, 0.745, 0.78, 0.81, 0.85, 0.9, 0.95, 1]
    const rows = S.length - 1
    const pos: number[] = []
    const uv: number[] = []
    const idx: number[] = []
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2
      for (let j = 0; j <= rows; j++) {
        pos.push(Math.cos(a), 0, Math.sin(a))
        uv.push(S[j], 0)
      }
    }
    for (let i = 0; i < seg; i++) {
      for (let j = 0; j < rows; j++) {
        const a = i * (rows + 1) + j
        const b = (i + 1) * (rows + 1) + j
        idx.push(a, a + 1, b, b, a + 1, b + 1)
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map(() => 0), 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geo.setIndex(idx)
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12)
    const mat = makePaintMaterial({ name: 'mozhu-wave', id: OUTLINE_GROUP.mozhu, vertex: WAVE_VERT, fragment: WAVE_FRAG, uniforms: this.u, side: THREE.DoubleSide })
    this.mesh = new THREE.Mesh(geo, mat)
    this.mesh.name = 'mozhu-wave'
    this.mesh.visible = false
    scene.add(this.mesh)
  }
}
