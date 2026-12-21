// “画”出来的材质工厂。
//
// 场景里所有不透明物体都应该用 makePaintMaterial() 造材质：它负责把颜色和勾线信息
// 写进两个渲染目标（见 render/pipeline.ts），最终由合成着色器统一勾线、罩雾、入夜、铺绢纹。
// 透明的笔触类粒子（雨丝、风线、飞鸟、落叶）用 makeStrokeMaterial()：它们在合成之后
// 直接画在“画面”上，像最后添上去的几笔，不参与勾线。
//
// 不要在场景里放 three.js 自带材质（MeshBasicMaterial 等）：它们不会写第二个渲染目标，勾线会错。
//
// 两个渲染目标里存的东西（一般不用关心，合成着色器才读）：
//   目标 0：rgb = 画出来的颜色（白天的颜色；入夜、空气透视都由合成统一处理），a = lbGlow
//   目标 1：rg = 勾线用的法线（八面体编码），b = 勾线强度 line，a = 轮廓分组号 / 255

import * as THREE from 'three'
import { GLSL_COMMON } from './glsl'
import { U } from './uniforms'

export interface PaintMaterialOptions {
  /** 调试用的名字 */
  name: string
  /**
   * 片元代码。必须定义：
   *   void paint(inout vec3 col, inout float line, vec3 N)
   * col 初值为绢底色 SILK；line 初值为 1（勾线强度，0 = 这块不勾线）；N 是世界空间单位法线。
   * 可用的 varying：vWorldPos, vWorldNormal, vLocalPos, vUv, vColor, vRand, vViewZ。
   * 可用的函数与常量见 render/glsl.ts（噪声、inkWash、pigCov、layPigment、softLight、笔触工具、调色盘）。
   * 还可以写两个全局量：
   *   lbGlow  （初值 0）这块颜色自己发亮的程度 0..1：夜里不沉下去、远处少被雾吃掉。颜料矿点、金线用。
   *   lbLineN （初值 N）给勾线看的法线：相邻像素的这个值差得多就勾一条折线。
   *            圆润的东西想只勾外轮廓、不勾内部折线，就把它设成常量，例如 lbLineN = vec3(0.0, 1.0, 0.0)。
   */
  fragment: string
  /**
   * 顶点钩子（可选）。可以定义其中任意一个或两个：
   *   void vertLocal(inout vec3 p, inout vec3 n)      —— 物体本地空间（实例变换之前）
   *   void vertWorld(inout vec3 wp, inout vec3 wn)    —— 世界空间（例如随风摆动）
   * 钩子里可用 position / normal / uv 属性、aRand（每实例随机数）和所有共享 uniform。
   */
  vertex?: string
  uniforms?: Record<string, THREE.IUniform>
  /** 轮廓分组号 1..200：不同分组号的物体之间会勾出轮廓线 */
  id?: number
  /** 每个实例在分组号上再加 0..idVariation-1 的随机偏移，让相邻的同类物体（树与树）之间也有轮廓 */
  idVariation?: number
  side?: THREE.Side
  /** 几何体带顶点色（color 属性）时设为 true，片元里通过 vColor 读取 */
  vertexColors?: boolean
  defines?: Record<string, string | number | boolean>
  /** 用 alpha 测试挖洞：片元里可以写 discard */
  alphaTest?: boolean
  /** 多边形偏移，贴花类用 */
  polygonOffset?: number
}

const PAINT_VERT_HEAD = /* glsl */ `
out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vLocalPos;
out vec2 vUv;
out vec4 vColor;
out float vRand;
out float vViewZ;
float aRand;
${GLSL_COMMON}
`

const PAINT_VERT_MAIN = /* glsl */ `
void main() {
  #ifdef USE_INSTANCING
    mat4 lbModel = modelMatrix * instanceMatrix;
  #else
    mat4 lbModel = modelMatrix;
  #endif
  aRand = hash12(lbModel[3].xz * 0.731 + lbModel[3].y * 0.137);

  vec3 p = position;
  vec3 n = normal;
  #ifdef LB_VERT_LOCAL
    vertLocal(p, n);
  #endif
  vLocalPos = p;

  vec4 wp4 = lbModel * vec4(p, 1.0);
  vec3 wp = wp4.xyz;
  vec3 wn = normalize(mat3(lbModel) * n);
  #ifdef LB_VERT_WORLD
    vertWorld(wp, wn);
  #endif

  vWorldPos = wp;
  vWorldNormal = wn;
  vUv = uv;
  vRand = aRand;
  vColor = vec4(1.0);
  #ifdef LB_VCOLOR
    vColor.rgb *= color.rgb;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vColor.rgb *= instanceColor;
  #endif

  vec4 vp = viewMatrix * vec4(wp, 1.0);
  vViewZ = -vp.z;
  gl_Position = projectionMatrix * vp;
}
`

const FRAG_VARYINGS = /* glsl */ `
#define LB_FRAGMENT 1
in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vLocalPos;
in vec2 vUv;
in vec4 vColor;
in float vRand;
in float vViewZ;
uniform float uId;
uniform float uIdVar;
`

const PAINT_FRAG_HEAD = /* glsl */ `
layout(location = 0) out highp vec4 gColor;
layout(location = 1) out highp vec4 gNormal;
${FRAG_VARYINGS}
${GLSL_COMMON}
float lbGlow = 0.0;
vec3 lbLineN = vec3(0.0, 1.0, 0.0);
`

const PAINT_FRAG_MAIN = /* glsl */ `
#ifdef LB_CAM_FADE
// 跟随相机淡出细遮挡（player/camera.ts 写 uCamFade）：镜头到旅人这一段锥形里的景物、以及贴着镜头一米以内的，
// 按 4×4 点阵挖掉（中间整块挖空，边上一圈点阵过渡）
uniform vec4 uCamFade;
// 锁着大块头时，带叶的景物（LB_CAM_WIDE）这一段挖得更宽（见 uniforms.ts 的 uCamFadeWide）
uniform float uCamFadeWide;
bool lbCamCut() {
  vec3 ap = vWorldPos - cameraPosition;
  float k = 1.0 - smoothstep(0.55, 1.05, length(ap));
  #ifdef LB_CAM_WIDE
  float wide = uCamFadeWide;
  #else
  float wide = 0.0;
  #endif
  float w = max(uCamFade.w, wide);
  if (w > 0.0) {
    vec3 ab = uCamFade.xyz - cameraPosition;
    float L = max(length(ab), 1e-3);
    vec3 dir = ab / L;
    float t = dot(ap, dir);
    float r = mix(mix(0.2, 1.1, wide), mix(0.8, 2.2, wide), clamp(t / L, 0.0, 1.0));
    float d = length(ap - dir * t) / r;
    float along = smoothstep(0.0, 0.3, t) * (1.0 - smoothstep(L - 0.55, L - 0.25, t));
    k = max(k, w * along * (1.0 - smoothstep(0.72, 1.0, d)));
  }
  if (k <= 0.0) return false;
  const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  ivec2 i = ivec2(mod(gl_FragCoord.xy, 4.0));
  return k > (BAYER[i.x + i.y * 4] + 0.5) / 16.0;
}
#endif
vec2 lbOctEncode(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
void main() {
  #ifdef LB_CAM_FADE
  if (lbCamCut()) discard;
  #endif
  vec3 N = normalize(vWorldNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 col = SILK;
  float line = 1.0;
  lbGlow = 0.0;
  lbLineN = N;
  paint(col, line, N);
  gColor = vec4(col, clamp(lbGlow, 0.0, 1.0));
  float id = uId + floor(vRand * uIdVar);
  gNormal = vec4(lbOctEncode(normalize(lbLineN)), clamp(line, 0.0, 1.0), id / 255.0);
}
`

/** 管线每一遍只画其中一类材质，这里记下哪些是哪类（见 render/pipeline.ts） */
export const PAINT_MATERIALS = new Set<THREE.ShaderMaterial>()
export const STROKE_MATERIALS = new Set<THREE.ShaderMaterial>()

function register(set: Set<THREE.ShaderMaterial>, mat: THREE.ShaderMaterial): void {
  set.add(mat)
  mat.addEventListener('dispose', () => set.delete(mat))
}

export function makePaintMaterial(opts: PaintMaterialOptions): THREE.ShaderMaterial {
  const vertexUser = opts.vertex ?? ''
  const defines: Record<string, string | number | boolean> = { ...(opts.defines ?? {}) }
  if (/\bvertLocal\s*\(/.test(vertexUser)) defines.LB_VERT_LOCAL = 1
  if (/\bvertWorld\s*\(/.test(vertexUser)) defines.LB_VERT_WORLD = 1
  if (opts.vertexColors) defines.LB_VCOLOR = 1
  // 景物（树、石、建筑、矿点、地被……，分组号 10..223）可以被跟随相机淡出；地形、水、旅人自己不淡
  const gid = opts.id ?? 1
  if (gid >= 10 && gid < 224) defines.LB_CAM_FADE = 1

  const mat = new THREE.ShaderMaterial({
    name: opts.name,
    glslVersion: THREE.GLSL3,
    uniforms: {
      ...U,
      uId: { value: opts.id ?? 1 },
      uIdVar: { value: opts.idVariation ?? 0 },
      ...(opts.uniforms ?? {}),
    },
    defines,
    vertexShader: PAINT_VERT_HEAD + vertexUser + PAINT_VERT_MAIN,
    fragmentShader: PAINT_FRAG_HEAD + opts.fragment + PAINT_FRAG_MAIN,
    side: opts.side ?? THREE.FrontSide,
    vertexColors: !!opts.vertexColors,
  })
  if (opts.polygonOffset) {
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -opts.polygonOffset
    mat.polygonOffsetUnits = -opts.polygonOffset
  }
  register(PAINT_MATERIALS, mat)
  return mat
}

export interface StrokeMaterialOptions {
  name: string
  /**
   * 片元代码。必须定义：
   *   vec4 stroke()
   * 返回 rgb 颜色和 a 不透明度。可用的 varying 同 makePaintMaterial。
   *
   * 颜色按白天的画面来写（墨就写 INK）；入夜的换色、远处被空气冲淡，都会自动做
   * （不想要可以用下面的 night / air 关掉）。
   * 另有两个函数可用：
   *   float sceneViewZ()   这个像素处已经画好的景物离相机多远（视线方向的距离，米）；天空处是远裁面
   *   float softDepth(w)   = smoothstep(0, w, sceneViewZ() - vViewZ)：贴近景物表面时渐隐，避免一刀切的硬边
   */
  fragment: string
  /** 顶点钩子，同 makePaintMaterial */
  vertex?: string
  uniforms?: Record<string, THREE.IUniform>
  side?: THREE.Side
  vertexColors?: boolean
  defines?: Record<string, string | number | boolean>
  /** 是否被景物遮挡（默认 true） */
  depthTest?: boolean
  /** 加色混合（发光的东西），默认普通透明混合 */
  additive?: boolean
  /** 入夜时是否自动换成夜色（默认 true；加色混合的默认 false） */
  night?: boolean
  /** 是否按距离被空气冲淡（默认 true） */
  air?: boolean
}

const STROKE_FRAG_HEAD = /* glsl */ `
layout(location = 0) out highp vec4 gColor;
${FRAG_VARYINGS}
uniform sampler2D uSceneDepth;
uniform vec2 uCamNearFar;
${GLSL_COMMON}
float sceneViewZ() {
  float d = texelFetch(uSceneDepth, ivec2(gl_FragCoord.xy), 0).r;
  float n = uCamNearFar.x;
  float f = uCamNearFar.y;
  return n * f / (f - d * (f - n));
}
float softDepth(float w) {
  return smoothstep(0.0, w, sceneViewZ() - vViewZ);
}
`

const STROKE_FRAG_MAIN = /* glsl */ `
void main() {
  vec4 s = stroke();
  #ifdef LB_STROKE_DEPTH
    if (gl_FragCoord.z > texelFetch(uSceneDepth, ivec2(gl_FragCoord.xy), 0).r) discard;
  #endif
  #ifdef LB_STROKE_AIR
    vec3 air = lbAir(vWorldPos, uCamPos);
    s.a *= (1.0 - air.y) * (1.0 - air.z) * (1.0 - air.x * 0.5);
  #endif
  if (s.a <= 0.003) discard;
  #ifdef LB_STROKE_NIGHT
    s.rgb = mix(s.rgb, lbNight(s.rgb), uNight);
  #endif
  gColor = s;
}
`

/** 笔触材质读景物深度用的两个 uniform，由管线每帧更新 */
export const STROKE_SHARED = {
  uSceneDepth: { value: null as THREE.Texture | null },
  uCamNearFar: { value: new THREE.Vector2(0.25, 6000) },
}

/**
 * 透明笔触材质：在合成之后直接叠在画面上（所以天空前面也能画），不写深度，也不会被勾线。
 * 遮挡关系靠读景物的深度图自己判断。
 */
export function makeStrokeMaterial(opts: StrokeMaterialOptions): THREE.ShaderMaterial {
  const vertexUser = opts.vertex ?? ''
  const defines: Record<string, string | number | boolean> = { ...(opts.defines ?? {}) }
  if (/\bvertLocal\s*\(/.test(vertexUser)) defines.LB_VERT_LOCAL = 1
  if (/\bvertWorld\s*\(/.test(vertexUser)) defines.LB_VERT_WORLD = 1
  if (opts.vertexColors) defines.LB_VCOLOR = 1
  if (opts.depthTest ?? true) defines.LB_STROKE_DEPTH = 1
  if (opts.night ?? !opts.additive) defines.LB_STROKE_NIGHT = 1
  if (opts.air ?? true) defines.LB_STROKE_AIR = 1

  const mat = new THREE.ShaderMaterial({
    name: opts.name,
    glslVersion: THREE.GLSL3,
    uniforms: { ...U, ...STROKE_SHARED, uId: { value: 0 }, uIdVar: { value: 0 }, ...(opts.uniforms ?? {}) },
    defines,
    vertexShader: PAINT_VERT_HEAD + vertexUser + PAINT_VERT_MAIN,
    fragmentShader: STROKE_FRAG_HEAD + opts.fragment + STROKE_FRAG_MAIN,
    side: opts.side ?? THREE.DoubleSide,
    vertexColors: !!opts.vertexColors,
    transparent: true,
    depthWrite: false,
    // 画面那张图没有深度缓冲：遮挡在片元里对着景物深度图自己比
    depthTest: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: opts.additive ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  })
  register(STROKE_MATERIALS, mat)
  return mat
}
