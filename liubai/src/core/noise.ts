// CPU 端的确定性噪声（值噪声 + 梯度噪声 + 分形）。地形、布景摆放都用它，保证每次生成的世界一样。

import { hash2 } from './math'

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** 二维值噪声，返回 [0,1]。 */
export function vnoise2(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const a = hash2(ix, iy, seed)
  const b = hash2(ix + 1, iy, seed)
  const c = hash2(ix, iy + 1, seed)
  const d = hash2(ix + 1, iy + 1, seed)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

function grad(ix: number, iy: number, seed: number, dx: number, dy: number): number {
  const a = hash2(ix, iy, seed) * 6.283185307
  return Math.cos(a) * dx + Math.sin(a) * dy
}

/** 二维梯度噪声，返回约 [-1,1]。 */
export function gnoise2(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const dx = x - ix
  const dy = y - iy
  const fx = fade(dx)
  const fy = fade(dy)
  const a = grad(ix, iy, seed, dx, dy)
  const b = grad(ix + 1, iy, seed, dx - 1, dy)
  const c = grad(ix, iy + 1, seed, dx, dy - 1)
  const d = grad(ix + 1, iy + 1, seed, dx - 1, dy - 1)
  return (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy) * 1.4142
}

/** 分形布朗运动，返回约 [-1,1]。 */
export function fbm2(x: number, y: number, octaves = 5, seed = 0, lacunarity = 2.0, gain = 0.5): number {
  let amp = 0.5
  let freq = 1
  let sum = 0
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += amp * gnoise2(x * freq, y * freq, seed + i * 17)
    norm += amp
    amp *= gain
    freq *= lacunarity
  }
  return sum / norm
}

/** 山脊噪声，返回 [0,1]，脊线处接近 1。 */
export function ridged2(x: number, y: number, octaves = 5, seed = 0, lacunarity = 2.0, gain = 0.5): number {
  let amp = 0.5
  let freq = 1
  let sum = 0
  let norm = 0
  let prev = 1
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(gnoise2(x * freq, y * freq, seed + i * 31))
    n *= n
    sum += amp * n * prev
    norm += amp
    prev = n
    amp *= gain
    freq *= lacunarity
  }
  return sum / norm
}

/** 域扭曲：返回扭曲后的坐标偏移量。 */
export function warp2(x: number, y: number, scale: number, strength: number, seed = 0): [number, number] {
  const wx = fbm2(x * scale, y * scale, 3, seed + 101) * strength
  const wy = fbm2(x * scale + 37.7, y * scale - 11.3, 3, seed + 202) * strength
  return [x + wx, y + wy]
}
