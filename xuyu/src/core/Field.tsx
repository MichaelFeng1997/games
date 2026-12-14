import { useEffect, useRef } from 'react'

export type Mood = 'night' | 'machine' | 'sea' | 'dawn'

const MOODS: Record<Mood, { warm: number; vx: number; vy: number; rgbA: number[]; rgbB: number[] }> = {
  night: { warm: 0.5, vx: 0.02, vy: -0.05, rgbA: [255, 197, 110], rgbB: [150, 170, 220] },
  machine: { warm: 0.25, vx: 0.0, vy: -0.12, rgbA: [255, 197, 110], rgbB: [127, 214, 255] },
  sea: { warm: 0.12, vx: 0.16, vy: 0.03, rgbA: [255, 197, 110], rgbB: [70, 130, 255] },
  dawn: { warm: 0.85, vx: 0.03, vy: -0.08, rgbA: [255, 205, 130], rgbB: [255, 150, 120] },
}

/** 背景里缓慢漂浮的光尘 */
export function Field({ mood }: { mood: Mood }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const moodRef = useRef(mood)
  moodRef.current = mood

  useEffect(() => {
    const cv = ref.current!
    const ctx = cv.getContext('2d')!
    let w = 0, h = 0, raf = 0
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const resize = () => {
      w = window.innerWidth
      h = window.innerHeight
      cv.width = w * dpr
      cv.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)
    const P = Array.from({ length: 110 }, () => ({
      x: Math.random(), y: Math.random(), r: 0.5 + Math.random() * 1.5,
      k: Math.random(), ph: Math.random() * 6.28, sp: 0.4 + Math.random() * 1.2,
    }))
    const cur = { vx: 0, vy: 0 }
    let last = performance.now()
    const loop = (now: number) => {
      const dt = Math.min(50, now - last) / 16.7
      last = now
      const m = MOODS[moodRef.current]
      cur.vx += (m.vx - cur.vx) * 0.02
      cur.vy += (m.vy - cur.vy) * 0.02
      ctx.clearRect(0, 0, w, h)
      for (const p of P) {
        p.x += (cur.vx * p.sp * dt) / 1000 * 3
        p.y += (cur.vy * p.sp * dt) / 1000 * 3
        if (p.x > 1.02) p.x = -0.02
        if (p.x < -0.02) p.x = 1.02
        if (p.y > 1.02) p.y = -0.02
        if (p.y < -0.02) p.y = 1.02
        const c = p.k < m.warm ? m.rgbA : m.rgbB
        const a = 0.12 + 0.3 * (0.5 + 0.5 * Math.sin(p.ph + now / 1400 * p.sp))
        ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${a})`
        ctx.beginPath()
        ctx.arc(p.x * w, p.y * h, p.r, 0, 6.283)
        ctx.fill()
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    }
  }, [])

  return <canvas ref={ref} className="field" />
}
