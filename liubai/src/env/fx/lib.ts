// 笔触粒子的公用件：实例化的四边形 / 带状笔画几何体，和顶点着色器里常用的几个函数。
//
// 做法：每类粒子一个 Mesh（InstancedBufferGeometry），每个实例的数据放在 InstancedBufferAttribute 里，
// 位置、朝向、动画都在顶点着色器的 vertWorld() 里算（直接覆盖 wp）。要传给片元的数据用自己声明的 varying。
// CPU 只在“重新投放”一个实例时改它那一格（addUpdateRange），平时每帧不分配内存。

import * as THREE from 'three'

/** 一块四边形：position.xy = 角（-1..1），uv 0..1 */
export function quadGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2))
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  return g
}

/** 一条带子：segs 段，position.x = 沿笔的参数 0..1，position.y = -1 / 1（两边） */
export function ribbonGeometry(segs: number): THREE.BufferGeometry {
  const pos: number[] = []
  const uv: number[] = []
  const nor: number[] = []
  const idx: number[] = []
  for (let i = 0; i <= segs; i++) {
    const u = i / segs
    pos.push(u, -1, 0, u, 1, 0)
    uv.push(u, 0, u, 1)
    nor.push(0, 0, 1, 0, 0, 1)
    if (i < segs) {
      const a = i * 2
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

/** 把一块基础几何体做成实例化的，并挂上每实例的属性 */
export function instanced(
  base: THREE.BufferGeometry,
  count: number,
  attrs: Record<string, number>,
): { geo: THREE.InstancedBufferGeometry; data: Record<string, THREE.InstancedBufferAttribute> } {
  const geo = new THREE.InstancedBufferGeometry()
  geo.index = base.index
  for (const name of ['position', 'uv', 'normal']) {
    const a = base.getAttribute(name)
    if (a) geo.setAttribute(name, a)
  }
  const data: Record<string, THREE.InstancedBufferAttribute> = {}
  for (const [name, size] of Object.entries(attrs)) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size)
    a.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute(name, a)
    data[name] = a
  }
  geo.instanceCount = count
  return { geo, data }
}

/** 一个不做视锥剔除、画在水面之后的网格 */
export function fxMesh(geo: THREE.BufferGeometry, mat: THREE.Material, name: string, order = 5): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat)
  m.frustumCulled = false
  m.renderOrder = order
  m.name = name
  return m
}

/** 标记一个实例属性的某一格需要上传 */
export function touch(a: THREE.InstancedBufferAttribute, index: number): void {
  a.addUpdateRange(index * a.itemSize, a.itemSize)
  a.needsUpdate = true
}

/** 顶点着色器里常用的：相机的右、上方向，一个参考像素在某距离上多少米 */
export const FX_VERT_COMMON = /* glsl */ `
vec3 fxCamRight() { return vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); }
vec3 fxCamUp() { return vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]); }
/** 距离 d 处一个参考像素（900 线的画面）多少米 */
float fxPx(float d) { return d * uLodScale * 0.00109; }
float fxGround(vec2 xz) {
  float res = float(textureSize(uHeightTex, 0).x);
  vec2 uv = ((xz + uWorldSize * 0.5) * ((res - 1.0) / uWorldSize) + 0.5) / res;
  return textureLod(uHeightTex, uv, 0.0).r;
}
`
