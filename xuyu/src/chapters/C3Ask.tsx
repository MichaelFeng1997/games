import { useMemo, useState } from 'react'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { rnd, useLater } from '../core/util'

const PAGES = 1_000_000
/** 第 i 页上的号码：严格递增，但不规则 */
const val = (i: number) => 1000003 + i * 7 + ((Math.imul(i, 2654435761) >>> 0) % 7)
const fmt = (n: number) => n.toLocaleString('en-US')
const MS = 1e6

function sample(n: number, must: number) {
  const s = new Set<number>([must])
  while (s.size < n) s.add(rnd(PAGES))
  return [...s].map(val)
}

/** 第三章 · 问路 —— 没排序的世界靠运气，排了序的世界每次扔掉一半。 */
export default function C3Ask({ onDone }: SceneProps) {
  const { clock, sound } = useGame()
  const later = useLater()
  const T = useMemo(() => 4000 + rnd(PAGES - 8000), [])
  const target = val(T)
  const messy = useMemo(() => sample(12, T).sort(() => Math.random() - 0.5), [T])
  const sorted = useMemo(() => {
    for (;;) {
      const a = sample(31, T).sort((x, y) => x - y)
      const k = a.indexOf(target)
      if (k !== 15 && k > 2 && k < 28) return a
    }
  }, [T, target])

  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [open1, setOpen1] = useState<number[]>([])
  const [open2, setOpen2] = useState<number[]>([])
  // 一百万页
  const [range, setRange] = useState<[number, number]>([0, PAGES - 1])
  const [probes, setProbes] = useState(0)
  const [mark, setMark] = useState<{ f: number; idx: number; v: number; keep: [number, number] | null } | null>(null)
  const [zoom, setZoom] = useState(false)

  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  const found = () => {
    setReady(false)
    sound.ok()
    later(next, 1700)
  }
  const cost = () => {
    clock.add(MS, 320)
    sound.tick()
  }

  const flip1 = (i: number) => {
    if (!ready || open1.includes(i)) return
    setOpen1([...open1, i])
    cost()
    if (messy[i] === target) found()
  }

  let lo2 = 0, hi2 = sorted.length - 1
  for (const i of open2) {
    if (sorted[i] < target) lo2 = Math.max(lo2, i + 1)
    if (sorted[i] > target) hi2 = Math.min(hi2, i - 1)
  }
  const flip2 = (i: number) => {
    if (!ready || open2.includes(i) || i < lo2 || i > hi2) return
    setOpen2([...open2, i])
    cost()
    if (sorted[i] === target) found()
  }

  const [lo, hi] = range
  const left = hi - lo + 1
  const probe = (f: number) => {
    if (!ready || mark) return
    const idx = lo + Math.min(left - 1, Math.floor(f * left))
    const v = val(idx)
    cost()
    setProbes(probes + 1)
    if (v === target) {
      setMark({ f, idx, v, keep: null })
      found()
      return
    }
    const keep: [number, number] = v < target ? [idx + 1, hi] : [lo, idx - 1]
    setMark({ f, idx, v, keep })
    later(() => setZoom(true), 560)
    later(() => {
      setRange(keep)
      setMark(null)
      setZoom(false)
    }, 1130)
  }
  // 放大时，把留下的那一段拉伸到整条
  const kf = mark?.keep ? [(mark.keep[0] - lo) / left, (mark.keep[1] - lo + 1) / left] : [0, 1]
  const scale = 1 / Math.max(1e-6, kf[1] - kf[0])
  const bandStyle = zoom
    ? { transform: `translateX(${-kf[0] * scale * 100}%) scaleX(${scale})`, transition: 'transform .52s cubic-bezier(.6,0,.2,1)' }
    : undefined

  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void }[] = [
    { lines: ['我知道那个人的号码，却不知道那个人在哪里。', '号码要换成门牌，才上得了路。', '门牌记在名册里。每翻开一页，要花一毫秒。'] },
    { lines: ['第一本名册很薄，只有十二页。可惜没人整理过。', '找到那个人的号码。'], prompt: true },
    { lines: [open1.length <= 4 ? `${open1.length} 次。运气不错。` : `翻了 ${open1.length} 次。`, '没有顺序的地方，我只能靠运气。'] },
    { lines: ['第二本有三十一页，有人排过序：从小到大。'], prompt: true },
    {
      lines: [
        open2.length <= 5 ? `${open2.length} 次。` : `${open2.length} 次。其实最多五次就够：每次都翻正中间那一页。`,
        '排过序的世界里，每翻一页，都能扔掉一半。',
        '而真正的名册，有一百万页。',
        '一页一页翻，要将近十七分钟。那个人早就睡了。',
      ],
    },
    { lines: ['点长条上的任意位置，翻开那一页。'], prompt: true },
    {
      lines: [
        probes <= 20 ? `一百万页，只翻了 ${probes} 次。` : `一百万页，翻了 ${probes} 次。每次都翻正中间的话，二十次就够。`,
        '名册再厚一千倍，也只需要多翻十次。',
        '门牌到手了：203.0.113.42。',
      ],
      done: onDone,
    },
  ]
  const b = BEATS[beat]
  const stage = beat <= 2 ? 1 : beat <= 4 ? 2 : 3

  return (
    <div className="scene">
      <div className="play">
        <div className="seek">
          <small>那个人的号码</small>
          <b>{fmt(target)}</b>
        </div>

        {stage === 1 && (
          <div className="cards messy" key="m">
            {messy.map((v, i) => (
              <button key={i} className={`pg ${open1.includes(i) ? 'open' : ''} ${open1.includes(i) && v === target ? 'hit' : ''}`} onClick={() => flip1(i)}>
                {open1.includes(i) ? fmt(v) : ''}
              </button>
            ))}
          </div>
        )}

        {stage === 2 && (
          <div className="cards sorted" key="s">
            {sorted.map((v, i) => {
              const o = open2.includes(i)
              const out = !o && (i < lo2 || i > hi2)
              return (
                <button key={i} className={`pg slim ${o ? 'open' : ''} ${o && v === target ? 'hit' : ''} ${out ? 'out' : ''}`} onClick={() => flip2(i)}>
                  {o ? <>{fmt(v)}<em>{v === target ? '' : v < target ? '小了 ▸' : '◂ 大了'}</em></> : ''}
                </button>
              )
            })}
          </div>
        )}

        {stage === 3 && (
          <div className="mega" key="g">
            <div className="mega-left">
              还剩 <b key={left}>{fmt(left)}</b> 页
            </div>
            <div
              className="band"
              data-noadvance
              onPointerDown={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                probe(Math.min(0.999999, Math.max(0, (e.clientX - r.left) / r.width)))
              }}
            >
              <div className="band-clip">
                <div className={`band-in ${left <= 64 ? 'cells' : ''}`} style={bandStyle}>
                  {left <= 64 && Array.from({ length: left }, (_, i) => <i key={i} />)}
                  {mark?.keep && <div className="band-cut" style={mark.keep[0] > lo ? { left: 0, width: `${kf[0] * 100}%` } : { left: `${kf[1] * 100}%`, right: 0 }} />}
                </div>
              </div>
              {mark && !zoom && (
                <div className={`band-mark ${mark.keep ? '' : 'hit'}`} style={{ left: `${mark.f * 100}%` }}>
                  <span>
                    第 {fmt(mark.idx + 1)} 页
                    <b>{fmt(mark.v)}</b>
                    {mark.keep ? (mark.v < target ? '小了 ▸' : '◂ 大了') : '就是这里'}
                  </span>
                </div>
              )}
            </div>
            <div className="band-ends">
              <span>第 {fmt(lo + 1)} 页</span>
              <span>已翻 {probes} 次</span>
              <span>第 {fmt(hi + 1)} 页</span>
            </div>
          </div>
        )}
      </div>
      <Narrator key={beat} lines={b.lines} prompt={b.prompt} onDone={() => (b.done ? b.done() : b.prompt ? setReady(true) : next())} />
    </div>
  )
}
