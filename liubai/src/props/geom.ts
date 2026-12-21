// 布景用的几何工具：一个攒顶点的 Builder（位置、法线、uv、顶点色），外加几种常用的“笔形”：
// 沿曲线的管子（树干、枝、竹竿、木梁）、放样体（石峰）、旋转体（宝顶、葫芦）、盒子。
//
// 顶点色在布景里不是颜色，而是给着色器的“部件号 + 参数”：
//   r = 部件号 / 10（着色器里 int(vColor.r * 10.0 + 0.5) 取回），g、b = 部件自己的参数。

import * as THREE from 'three'

export type RGB = [number, number, number]

const _v = new THREE.Vector3()
const _n = new THREE.Vector3()
const _m3 = new THREE.Matrix3()

export class Builder {
  pos: number[] = []
  nor: number[] = []
  uv: number[] = []
  col: number[] = []
  idx: number[] = []

  get count(): number {
    return this.pos.length / 3
  }

  vertex(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: RGB): number {
    this.pos.push(p.x, p.y, p.z)
    this.nor.push(n.x, n.y, n.z)
    this.uv.push(u, v)
    this.col.push(c[0], c[1], c[2])
    return this.count - 1
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d)
  }

  /** 把一块现成的几何体（可带变换）并进来；color 统一写成这个部件号 */
  add(geo: THREE.BufferGeometry, matrix: THREE.Matrix4 | null, c: RGB, uvScale = 1): void {
    const g = geo.index ? geo : geo
    const P = g.getAttribute('position')
    const N = g.getAttribute('normal')
    const UV = g.getAttribute('uv')
    const base = this.count
    if (matrix) _m3.getNormalMatrix(matrix)
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i)
      if (matrix) _v.applyMatrix4(matrix)
      if (N) {
        _n.fromBufferAttribute(N, i)
        if (matrix) _n.applyMatrix3(_m3).normalize()
      } else _n.set(0, 1, 0)
      const u = UV ? UV.getX(i) * uvScale : 0
      const v = UV ? UV.getY(i) * uvScale : 0
      this.vertex(_v, _n, u, v, c)
    }
    const flip = matrix ? matrix.determinant() < 0 : false
    if (g.index) {
      const I = g.index
      for (let i = 0; i < I.count; i += 3) {
        const a = I.getX(i) + base
        const b = I.getX(i + 1) + base
        const cc = I.getX(i + 2) + base
        if (flip) this.tri(a, cc, b)
        else this.tri(a, b, cc)
      }
    } else {
      for (let i = 0; i < P.count; i += 3) {
        if (flip) this.tri(base + i, base + i + 2, base + i + 1)
        else this.tri(base + i, base + i + 1, base + i + 2)
      }
    }
  }

  /** 另一个 Builder 的内容整体并进来（可带变换） */
  append(o: Builder, matrix?: THREE.Matrix4): void {
    const base = this.count
    if (matrix) _m3.getNormalMatrix(matrix)
    for (let i = 0; i < o.count; i++) {
      _v.set(o.pos[i * 3], o.pos[i * 3 + 1], o.pos[i * 3 + 2])
      _n.set(o.nor[i * 3], o.nor[i * 3 + 1], o.nor[i * 3 + 2])
      if (matrix) {
        _v.applyMatrix4(matrix)
        _n.applyMatrix3(_m3).normalize()
      }
      this.pos.push(_v.x, _v.y, _v.z)
      this.nor.push(_n.x, _n.y, _n.z)
      this.uv.push(o.uv[i * 2], o.uv[i * 2 + 1])
      this.col.push(o.col[i * 3], o.col[i * 3 + 1], o.col[i * 3 + 2])
    }
    const flip = matrix ? matrix.determinant() < 0 : false
    for (let i = 0; i < o.idx.length; i += 3) {
      if (flip) this.idx.push(o.idx[i] + base, o.idx[i + 2] + base, o.idx[i + 1] + base)
      else this.idx.push(o.idx[i] + base, o.idx[i + 1] + base, o.idx[i + 2] + base)
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    g.computeBoundingBox()
    return g
  }

  /** 只要位置和索引（碰撞体用） */
  buildPositions(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1))
    return g
  }

  /** 按三角形重新算平滑法线（只对本 Builder 里 from 之后的顶点） */
  /**
   * 碰撞体用：每个三角形再加一个反向的。主角的“脚下”射线只认朝上的面（背面剔除），
   * 手搭的面绕向容易弄反；双面之后哪边来都挡得住、踩得住。
   */
  doubleSided(): void {
    const n = this.idx.length
    for (let i = 0; i < n; i += 3) this.idx.push(this.idx[i], this.idx[i + 2], this.idx[i + 1])
  }

  smoothNormals(from = 0): void {
    const n = this.count
    const acc = new Float32Array((n - from) * 3)
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    for (let i = 0; i < this.idx.length; i += 3) {
      const i0 = this.idx[i]
      const i1 = this.idx[i + 1]
      const i2 = this.idx[i + 2]
      if (i0 < from || i1 < from || i2 < from) continue
      a.fromArray(this.pos, i0 * 3)
      b.fromArray(this.pos, i1 * 3)
      c.fromArray(this.pos, i2 * 3)
      b.sub(a)
      c.sub(a)
      b.cross(c)
      for (const k of [i0, i1, i2]) {
        acc[(k - from) * 3] += b.x
        acc[(k - from) * 3 + 1] += b.y
        acc[(k - from) * 3 + 2] += b.z
      }
    }
    for (let i = from; i < n; i++) {
      a.set(acc[(i - from) * 3], acc[(i - from) * 3 + 1], acc[(i - from) * 3 + 2]).normalize()
      this.nor[i * 3] = a.x
      this.nor[i * 3 + 1] = a.y
      this.nor[i * 3 + 2] = a.z
    }
  }
}

/** 沿着一条折线取平行移动的标架（不扭），返回每个点的 法线 N、副法线 B */
function frames(pts: THREE.Vector3[]): { T: THREE.Vector3[]; N: THREE.Vector3[]; B: THREE.Vector3[] } {
  const T: THREE.Vector3[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(i - 1, 0)]
    const b = pts[Math.min(i + 1, pts.length - 1)]
    T.push(b.clone().sub(a).normalize())
  }
  const N: THREE.Vector3[] = []
  const B: THREE.Vector3[] = []
  const t0 = T[0]
  const ref = Math.abs(t0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  let n = ref.clone().sub(t0.clone().multiplyScalar(ref.dot(t0))).normalize()
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      // 把上一个 N 投影到这一段的法平面上
      n = n.clone().sub(T[i].clone().multiplyScalar(n.dot(T[i]))).normalize()
    }
    N.push(n)
    B.push(T[i].clone().cross(n).normalize())
  }
  return { T, N, B }
}

export interface TubeOpts {
  sides: number
  /** 截面的径向扰动：(i 点序号, k 截面角度序号) → 半径的倍数 */
  wobble?: (i: number, a: number) => number
  capEnd?: boolean
  capStart?: boolean
  /** v 方向的 uv：每米多少 */
  vPerMeter?: number
  /** 写进顶点色 g 的值：沿长度从 g0 到 g1 */
  g0?: number
  g1?: number
  /** 顶点色 b */
  b?: number
}

/**
 * 沿折线 pts 生成一根管子，半径 radii[i]。uv：u 绕一圈 0..1，v 沿长度（米 × vPerMeter）。
 * 顶点色 r = part，g 沿长度插值（默认 0..1，着色器里拿来当“离根多远”），b = opts.b。
 */
export function tube(b: Builder, pts: THREE.Vector3[], radii: number[], part: number, o: TubeOpts): void {
  const { N, B, T } = frames(pts)
  const sides = o.sides
  const base = b.count
  let len = 0
  const g0 = o.g0 ?? 0
  const g1 = o.g1 ?? 1
  const total = pts.reduce((s, p, i) => (i ? s + p.distanceTo(pts[i - 1]) : 0), 0)
  const p = new THREE.Vector3()
  const n = new THREE.Vector3()
  for (let i = 0; i < pts.length; i++) {
    if (i) len += pts[i].distanceTo(pts[i - 1])
    const g = g0 + (g1 - g0) * (total > 0 ? len / total : 0)
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const w = o.wobble ? o.wobble(i, k % sides) : 1
      const r = radii[i] * w
      n.copy(N[i]).multiplyScalar(Math.cos(a)).addScaledVector(B[i], Math.sin(a))
      p.copy(pts[i]).addScaledVector(n, r)
      // 锥度让法线略微朝向细的一头
      b.vertex(p, n, k / sides, len * (o.vPerMeter ?? 1), [part / 10, g, o.b ?? 0])
    }
  }
  const row = sides + 1
  for (let i = 0; i < pts.length - 1; i++) {
    for (let k = 0; k < sides; k++) {
      const a = base + i * row + k
      const c = a + row
      b.quad(a, a + 1, c + 1, c)
    }
  }
  if (o.capEnd) {
    const last = pts.length - 1
    const c = b.vertex(pts[last].clone().addScaledVector(T[last], radii[last] * 0.4), T[last], 0.5, len * (o.vPerMeter ?? 1), [part / 10, g1, o.b ?? 0])
    for (let k = 0; k < sides; k++) {
      const a = base + last * row + k
      b.tri(a, a + 1, c)
    }
  }
  if (o.capStart) {
    const c = b.vertex(pts[0].clone().addScaledVector(T[0], -radii[0] * 0.3), T[0].clone().negate(), 0.5, 0, [part / 10, g0, o.b ?? 0])
    for (let k = 0; k < sides; k++) {
      const a = base + k
      b.tri(a + 1, a, c)
    }
  }
}

/** 二次贝塞尔取点 */
export function bezier(a: THREE.Vector3, c: THREE.Vector3, e: THREE.Vector3, n: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    out.push(new THREE.Vector3().addScaledVector(a, u * u).addScaledVector(c, 2 * u * t).addScaledVector(e, t * t))
  }
  return out
}

/** 三次贝塞尔取点 */
export function bezier3(a: THREE.Vector3, c1: THREE.Vector3, c2: THREE.Vector3, e: THREE.Vector3, n: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    out.push(
      new THREE.Vector3()
        .addScaledVector(a, u * u * u)
        .addScaledVector(c1, 3 * u * u * t)
        .addScaledVector(c2, 3 * u * t * t)
        .addScaledVector(e, t * t * t),
    )
  }
  return out
}

/** 一个盒子（中心、尺寸、绕 Y 的转角，可再给一个完整的欧拉角） */
export function box(b: Builder, center: THREE.Vector3, size: THREE.Vector3, part: number, rotY = 0, gb: [number, number] = [0, 0], euler?: THREE.Euler): void {
  const geo = new THREE.BoxGeometry(size.x, size.y, size.z)
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion().setFromEuler(euler ?? new THREE.Euler(0, rotY, 0))
  m.compose(center, q, new THREE.Vector3(1, 1, 1))
  // uv 换成“米”：木纹、石缝按实际尺寸画
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  const P = geo.getAttribute('position')
  const Nn = geo.getAttribute('normal')
  for (let i = 0; i < uv.count; i++) {
    const nx = Math.abs(Nn.getX(i))
    const ny = Math.abs(Nn.getY(i))
    const x = P.getX(i)
    const y = P.getY(i)
    const z = P.getZ(i)
    if (ny > 0.5) uv.setXY(i, x, z)
    else if (nx > 0.5) uv.setXY(i, z, y)
    else uv.setXY(i, x, y)
  }
  b.add(geo, m, [part / 10, gb[0], gb[1]])
  geo.dispose()
}

/** 两点之间一根方木（截面 w × h），up 决定截面朝向 */
export function beam(b: Builder, a: THREE.Vector3, e: THREE.Vector3, w: number, h: number, part: number, gb: [number, number] = [0, 0]): void {
  const d = e.clone().sub(a)
  const len = d.length()
  const geo = new THREE.BoxGeometry(w, h, len)
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  const P = geo.getAttribute('position')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, P.getZ(i), P.getY(i) + P.getX(i))
  const m = new THREE.Matrix4()
  const up = Math.abs(d.y / len) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  m.lookAt(new THREE.Vector3(), d, up)
  m.setPosition(a.clone().add(e).multiplyScalar(0.5))
  b.add(geo, m, [part / 10, gb[0], gb[1]])
  geo.dispose()
}

/** 旋转体：profile 是 (r, y) 的序列 */
export function lathe(b: Builder, profile: [number, number][], segs: number, matrix: THREE.Matrix4, part: number, gb: [number, number] = [0, 0]): void {
  const geo = new THREE.LatheGeometry(
    profile.map(([r, y]) => new THREE.Vector2(r, y)),
    segs,
  )
  b.add(geo, matrix, [part / 10, gb[0], gb[1]])
  geo.dispose()
}

/** 地面上的一点（取地形高） */
export function m4(pos: THREE.Vector3, yaw = 0, scale: number | THREE.Vector3 = 1, tilt?: THREE.Quaternion): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
  if (tilt) q.premultiply(tilt)
  const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale
  return new THREE.Matrix4().compose(pos, q, s)
}
