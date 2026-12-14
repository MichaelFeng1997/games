import { useEffect, useRef } from 'react'

const enc = new TextEncoder()
export const bytesOf = (s: string) => Array.from(enc.encode(s))
/** 按“字”拆分（而不是按 UTF-16 码元） */
export const chars = (s: string) => Array.from(s)
export const bitsOf = (n: number, w = 8) => Array.from({ length: w }, (_, i) => (n >> (w - 1 - i)) & 1)
export const popcount = (n: number) => bitsOf(n).reduce((a, b) => a + b, 0)

/** 把纳秒拆成 秒 . 毫秒 微秒 纳秒 四段 */
export function clockParts(ns: number) {
  const n = Math.max(0, Math.round(ns))
  const rest = String(n % 1e9).padStart(9, '0')
  return { s: Math.floor(n / 1e9), ms: rest.slice(0, 3), us: rest.slice(3, 6), ns: rest.slice(6, 9) }
}
export const clockText = (ns: number) => {
  const p = clockParts(ns)
  return `${p.s}.${p.ms} ${p.us} ${p.ns}`
}
/** 以毫秒为单位的可读文本 */
export const msText = (ns: number) => {
  const ms = ns / 1e6
  if (ms >= 1) return ms.toFixed(3)
  return ms.toFixed(6)
}

/** 组件内的延时器，卸载时自动清理 */
export function useLater() {
  const ts = useRef<number[]>([])
  useEffect(() => () => ts.current.forEach((t) => clearTimeout(t)), [])
  return (fn: () => void, ms: number) => {
    ts.current.push(window.setTimeout(fn, ms))
  }
}

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const rnd = (n: number) => Math.floor(Math.random() * n)
