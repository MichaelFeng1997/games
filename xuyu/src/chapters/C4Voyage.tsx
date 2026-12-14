import { useEffect, useMemo, useRef, useState } from 'react'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { clamp, useLater } from '../core/util'

interface Node {
  id: string; x: number; y: number; name: string; land?: boolean
  /** 名字相对节点的位置与对齐 */
  lx?: number; ly?: number; la?: 'start' | 'middle' | 'end'
  /** 回声读数相对节点的位置 */
  ex?: number; ey?: number
}
const NODES: Node[] = [
  { id: 'S', x: 60, y: 250, name: '你', land: true, lx: -15, ly: 5, la: 'end' },
  { id: 'a', x: 160, y: 165, name: '基站', land: true, lx: -12, ly: -12, la: 'end' },
  { id: 'b', x: 165, y: 340, name: '家里的路由器', land: true },
  { id: 'c', x: 265, y: 130, name: '城北机房', land: true, ly: -18 },
  { id: 'd', x: 280, y: 360, name: '城南机房', land: true },
  { id: 'L', x: 372, y: 250, name: '海缆登陆站', lx: -14, ly: 5, la: 'end' },
  { id: 'okinawa', x: 478, y: 345, name: '冲绳', lx: -12, ly: 22, la: 'end', ex: 14, ey: -10 },
  { id: 'tokyo', x: 505, y: 160, name: '东京', lx: -12, ly: -10, la: 'end', ex: 2, ey: -17 },
  { id: 'guam', x: 596, y: 418, name: '关岛' },
  { id: 'alaska', x: 668, y: 62, name: '阿拉斯加', ly: -18, ey: 27 },
  { id: 'hawaii', x: 706, y: 330, name: '夏威夷', ly: 30 },
  { id: 'seattle', x: 818, y: 130, name: '西雅图', ly: -18, ex: 6, ey: 30 },
  { id: 'la', x: 838, y: 338, name: '洛杉矶', ex: 16, ey: -12 },
  { id: 'T', x: 915, y: 232, name: '那个人', lx: 15, ly: 5, la: 'start', ex: 0, ey: -16 },
]
/** 两条交叉的线，把读数挪开一点 */
const TAG_AT: Record<string, number> = { 'a-d': 0.3, 'b-c': 0.3 }
type Edge = [string, string, number]
const EDGES: Edge[] = [
  ['S', 'a', 2], ['S', 'b', 4], ['a', 'c', 3], ['a', 'd', 9], ['b', 'c', 6], ['b', 'd', 3], ['c', 'L', 9], ['d', 'L', 2],
  ['L', 'tokyo', 22], ['L', 'okinawa', 12], ['okinawa', 'tokyo', 18], ['okinawa', 'guam', 27],
  ['tokyo', 'alaska', 58], ['tokyo', 'hawaii', 66], ['tokyo', 'seattle', 79], ['guam', 'hawaii', 61],
  ['alaska', 'seattle', 25], ['hawaii', 'seattle', 47], ['hawaii', 'la', 43], ['seattle', 'la', 18],
  ['seattle', 'T', 13], ['la', 'T', 8],
]
const CUT = 'tokyo-seattle'
const by = Object.fromEntries(NODES.map((n) => [n.id, n]))
const ek = (a: string, b: string) => (EDGES.some((e) => e[0] === a && e[1] === b) ? `${a}-${b}` : `${b}-${a}`)
const MS = 1e6

function dijkstra(src: string, cut: boolean, sea: boolean) {
  const dist: Record<string, number> = Object.fromEntries(NODES.map((n) => [n.id, Infinity]))
  const prev: Record<string, string | null> = {}
  dist[src] = 0
  prev[src] = null
  const done = new Set<string>()
  for (;;) {
    let u: string | null = null
    for (const n of NODES) if (!done.has(n.id) && dist[n.id] < Infinity && (u === null || dist[n.id] < dist[u])) u = n.id
    if (u === null) break
    done.add(u)
    for (const [a, b, w] of EDGES) {
      if (cut && `${a}-${b}` === CUT) continue
      if (sea && (by[a].land || by[b].land)) continue
      const v = a === u ? b : b === u ? a : null
      if (v && dist[u] + w < dist[v]) {
        dist[v] = dist[u] + w
        prev[v] = u
      }
    }
  }
  return { dist, prev }
}

/** 第四章 · 远行 —— 一站一站横穿大海；朝所有方向喊一声，回声先到的路就是最快的路。 */
export default function C4Voyage({ onDone }: SceneProps) {
  const { clock, sound } = useGame()
  const later = useLater()
  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [at, setAt] = useState('S')
  const [trail, setTrail] = useState<string[]>([])
  const [move, setMove] = useState<{ from: string; to: string; p: number } | null>(null)
  const [cut, setCut] = useState(false)
  const [echo, setEcho] = useState<{ src: string; t: number; dist: Record<string, number>; prev: Record<string, string | null>; max: number } | null>(null)
  const [landMs, setLandMs] = useState(0)
  const [seaStart, setSeaStart] = useState(0)
  const [seaMs, setSeaMs] = useState(0)
  const hops = useRef(0)
  const raf = useRef(0)
  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  const sea = beat >= 3
  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  const alive = (a: string, b: string) => !(cut && ek(a, b) === CUT)
  const weight = (a: string, b: string) => EDGES.find((e) => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a))?.[2]
  const canGo = (to: string) => {
    if (!ready || move || to === at) return false
    if (weight(at, to) === undefined || !alive(at, to)) return false
    if (sea && by[to].land) return false
    if (!sea && !by[to].land && to !== 'L') return false
    return true
  }

  const go = (to: string) => {
    if (!canGo(to)) return
    const w = weight(at, to)!
    const from = at
    const dur = clamp(w * 26, 420, 2200)
    setEcho(null)
    clock.add(w * MS, dur)
    sound.hop(hops.current++)
    const t0 = performance.now()
    const tick = () => {
      const p = Math.min(1, (performance.now() - t0) / dur)
      setMove({ from, to, p })
      if (p < 1) raf.current = requestAnimationFrame(tick)
      else arrive(from, to)
    }
    raf.current = requestAnimationFrame(tick)
  }

  const arrive = (from: string, to: string) => {
    setMove(null)
    setAt(to)
    setTrail((t) => [...t, ek(from, to)])
    if (to === 'L' && beat === 1) {
      setLandMs(Math.round(clock.elapsed / MS))
      setSeaStart(clock.elapsed)
      sound.ok()
      next()
    } else if ((to === 'tokyo' || to === 'okinawa') && !cut && beat === 3) {
      later(() => {
        sound.rumble()
        setCut(true)
      }, 500)
      next()
    } else if (to === 'T') {
      setSeaMs(Math.round((clock.elapsed - seaStart) / MS))
      sound.ok()
      setReady(false)
      later(() => setBeat(6), 900)
    }
  }

  const shout = () => {
    if (!ready || move || echo) return
    const { dist, prev } = dijkstra(at, cut, sea)
    const max = Math.max(...Object.values(dist).filter((d) => d < Infinity))
    clock.add(MS, 400)
    sound.ping()
    const t0 = performance.now()
    const tick = () => {
      const t = (performance.now() - t0) / 20
      setEcho({ src: at, t, dist, prev, max })
      if (t < max + 4) raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
  }

  // 回声找到的最快路线
  const bestPath = useMemo(() => {
    const s = new Set<string>()
    if (!echo || echo.t < echo.max) return s
    let v: string | null = 'T'
    while (v && echo.prev[v]) {
      s.add(ek(v, echo.prev[v]!))
      v = echo.prev[v]!
    }
    return s
  }, [echo])

  const dot = move
    ? { x: by[move.from].x + (by[move.to].x - by[move.from].x) * move.p, y: by[move.from].y + (by[move.to].y - by[move.from].y) * move.p }
    : by[at]

  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void }[] = [
    {
      lines: [
        '门牌到手。接下来，是路。',
        '从你的城市到那个人的城市，隔着一片海。',
        '没有哪一根线能直达。我得一站一站地换乘。',
        '线上的数字，是走完它要花的毫秒。',
      ],
    },
    { lines: ['先去海边的登陆站。点相邻的站，带我走。'], prompt: true },
    {
      lines: [
        landMs <= 9 ? '九毫秒。没有比这更快的走法了。' : `${landMs} 毫秒。其实有一条路，只要九毫秒。`,
        '最近的第一步，并不通向最快的路。',
        '海太大了，不能再靠猜。',
        '我学会了一件事：朝所有方向同时喊一声，',
        '回声最先到的那条路，就是最快的路。',
      ],
    },
    { lines: ['先按「回声」，再带我过海。'], prompt: true },
    {
      lines: ['就在这时——', '东京通往西雅图的那根光缆，断了。', '也许是船锚。也许是鲨鱼。它们真的会咬。', '路变了。再喊一声。'],
    },
    { lines: ['带我靠岸。'], prompt: true },
    {
      lines: ['岸到了。', `这片海，我走了 ${seaMs} 毫秒。`, '光在玻璃丝里，一秒钟能绕地球五圈。', '可海，还是太宽了。'],
      done: onDone,
    },
  ]
  const b = BEATS[beat]

  return (
    <div className="scene">
      <div className="play">
        <svg className="map" viewBox="0 0 990 480">
          <defs>
            <radialGradient id="me">
              <stop offset="0" stopColor="#fff" />
              <stop offset=".45" stopColor="#ffc56e" />
              <stop offset="1" stopColor="#ffc56e" stopOpacity="0" />
            </radialGradient>
          </defs>
          {/* 海 */}
          <g className="waves">
            {[90, 150, 210, 270, 330, 390, 450].map((y, i) => (
              <path key={y} d={`M410,${y} q22,-9 44,0 t44,0 t44,0 t44,0 t44,0 t44,0 t44,0 t44,0`} style={{ animationDelay: `${-i * 0.9}s` }} />
            ))}
          </g>
          <path className="coast" d="M392,20 C420,120 350,200 392,250 S420,400 388,470" />
          <path className="coast" d="M800,20 C770,100 830,210 880,232 S800,400 820,470" />

          {EDGES.map(([a, c, w]) => {
            const A = by[a], B = by[c], k = `${a}-${c}`
            const dead = cut && k === CUT
            const hot = trail.includes(k)
            const dim = sea ? !!(A.land || B.land) : !(A.land || a === 'L') || !(B.land || c === 'L')
            const tp = TAG_AT[k] ?? 0.5
            const mx = A.x + (B.x - A.x) * tp, my = A.y + (B.y - A.y) * tp
            // 回声在这条线上走到了哪里（两头各自出发，相遇即止）
            let ea = 0, eb = 0
            if (echo && !dead) {
              const da = echo.dist[a], db = echo.dist[c]
              ea = clamp(Math.min((echo.t - da) / w, (w + db - da) / (2 * w)))
              eb = clamp(Math.min((echo.t - db) / w, (w + da - db) / (2 * w)))
            }
            return (
              <g key={k} className={`edge ${dead ? 'dead' : ''} ${hot ? 'hot' : ''} ${dim ? 'dim' : ''} ${bestPath.has(k) ? 'best' : ''}`}>
                <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} className="wire" />
                {ea > 0 && <line x1={A.x} y1={A.y} x2={A.x + (B.x - A.x) * ea} y2={A.y + (B.y - A.y) * ea} className="wave" />}
                {eb > 0 && <line x1={B.x} y1={B.y} x2={B.x + (A.x - B.x) * eb} y2={B.y + (A.y - B.y) * eb} className="wave" />}
                <rect x={mx - 13} y={my - 9} width={26} height={18} rx={9} className="tagbg" />
                <text x={mx} y={my + 4} textAnchor="middle" className="tag">{dead ? '×' : w}</text>
              </g>
            )
          })}

          {NODES.map((n) => {
            const ok = canGo(n.id)
            const end = n.id === 'S' || n.id === 'T'
            const reached = echo && echo.t >= echo.dist[n.id] && n.id !== echo.src
            return (
              <g key={n.id} className={`node ${ok ? 'ok' : ''} ${end ? 'end' : ''} ${sea && n.land ? 'dim' : ''} ${n.id === at ? 'here' : ''}`} onClick={() => go(n.id)}>
                <circle cx={n.x} cy={n.y} r={20} fill="transparent" />
                {ok && <circle cx={n.x} cy={n.y} r={11} className="halo" />}
                <circle cx={n.x} cy={n.y} r={end ? 7 : 4.5} className="pin" />
                <text x={n.x + (n.lx ?? 0)} y={n.y + (n.ly ?? 26)} textAnchor={n.la ?? 'middle'} className="name">{n.name}</text>
                {reached && <text x={n.x + (n.ex ?? 0)} y={n.y + (n.ey ?? -13)} textAnchor="middle" className="eta">{echo.dist[n.id]}</text>}
              </g>
            )
          })}
          <circle cx={dot.x} cy={dot.y} r={17} fill="url(#me)" className="medot" />
        </svg>
        <div className="map-ctl" data-noadvance>
          {sea && ready && (
            <button className="btn cold" onClick={shout} disabled={!!move || !!echo}>回声</button>
          )}
        </div>
      </div>
      <Narrator key={beat} lines={b.lines} prompt={b.prompt} onDone={() => (b.done ? b.done() : b.prompt ? setReady(true) : next())} />
    </div>
  )
}
