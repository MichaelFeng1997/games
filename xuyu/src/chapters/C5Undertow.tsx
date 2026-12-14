import { useEffect, useMemo, useState } from 'react'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { bytesOf, useLater } from '../core/util'

// 三个圆圈和七盏灯的位置
const CIRCLES = [
  { id: 'A', cx: 280, cy: 185 },
  { id: 'B', cx: 213, cy: 300 },
  { id: 'C', cx: 347, cy: 300 },
]
const R = 128
interface Spot { x: number; y: number; in: string; guard?: boolean }
const SPOTS: Spot[] = [
  { x: 280, y: 262, in: 'ABC' },
  { x: 212, y: 222, in: 'AB' },
  { x: 348, y: 222, in: 'AC' },
  { x: 280, y: 348, in: 'BC' },
  { x: 280, y: 108, in: 'A', guard: true },
  { x: 146, y: 348, in: 'B', guard: true },
  { x: 414, y: 348, in: 'C', guard: true },
]
const odd = (lamps: number[], c: string) => SPOTS.reduce((s, sp, i) => s + (sp.in.includes(c) ? lamps[i] : 0), 0) % 2 === 1
const RETRY = 40e6

/** 第五章 · 暗流 —— 汉明码：多带三盏灯，就能自己找到并治好伤口。 */
export default function C5Undertow({ onDone }: SceneProps) {
  const { save, clock, sound } = useGame()
  const later = useLater()
  const data = useMemo(() => {
    const hi = bytesOf(save.message)[0] >> 4
    const d = [hi >> 3 & 1, hi >> 2 & 1, hi >> 1 & 1, hi & 1]
    return d.reduce((a, b) => a + b, 0) < 2 ? [1, 0, 1, 1] : d
  }, [save.message])
  const hits = useMemo(() => [1 + Math.floor(Math.random() * 3), 0, 4 + Math.floor(Math.random() * 3)], [])

  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [lamps, setLamps] = useState<number[]>(() => [...data, 0, 0, 0])
  const [round, setRound] = useState(0)
  const [wrong, setWrong] = useState(0)
  const [shake, setShake] = useState(-1)
  const [flash, setFlash] = useState(0)
  const [healed, setHealed] = useState(0)

  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  const bad = CIRCLES.filter((c) => odd(lamps, c.id)).map((c) => c.id)
  const encoding = beat <= 1

  const strike = (k: number) => {
    sound.rumble()
    setFlash((f) => f + 1)
    setLamps((l) => l.map((v, i) => (i === hits[k] ? 1 - v : v)))
    setWrong(0)
  }

  const click = (i: number) => {
    if (!ready) return
    if (encoding) {
      if (!SPOTS[i].guard) return
      const l = lamps.map((v, j) => (j === i ? 1 - v : v))
      setLamps(l)
      sound.lamp(i, !!l[i])
      clock.add(1, 250)
      if (CIRCLES.every((c) => !odd(l, c.id))) {
        setReady(false)
        sound.ok()
        later(next, 1300)
      }
      return
    }
    if (i !== hits[round]) {
      sound.bad()
      setShake(i)
      later(() => setShake(-1), 450)
      setWrong(wrong + 1)
      clock.add(RETRY, 700)
      return
    }
    setLamps(lamps.map((v, j) => (j === i ? 1 - v : v)))
    setReady(false)
    setHealed((h) => h + 1)
    sound.ok()
    later(() => {
      setRound(round + 1)
      next()
    }, 1400)
  }

  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void; strike?: number }[] = [
    { lines: ['海底四千米。没有光，只有我自己。', '出发之前，有人在我身上多系了三盏灯。', '当时我不明白，那是做什么用的。'] },
    { lines: ['规矩只有一条：每个圆圈里，亮着的灯必须是双数。', '拨动外面那三盏青色的灯，让三个圆圈都安静下来。'], prompt: true },
    { lines: ['记住这个样子。每一个圈里，都是双数。'] },
    { lines: ['——有什么东西撞了我一下。', '我的一盏灯变了。是哪一盏？把它拨回来。'], prompt: true, strike: 0 },
    { lines: ['好了。……又来了。'], prompt: true, strike: 1 },
    { lines: ['这一次——'], prompt: true, strike: 2 },
    {
      lines: [
        '三个圆圈，七盏灯。',
        '无论伤在哪里，红圈交出的那一处，只有一处。',
        '多出来的那三盏灯，不是行李。',
        '是有人在很久以前，就替我想好了退路。',
      ],
      done: onDone,
    },
  ]
  const b = BEATS[beat]
  const hint = !encoding && wrong >= 2
  // 噪声在这一拍开始的瞬间到来
  useEffect(() => {
    if (b.strike !== undefined) strike(b.strike)
  }, [beat]) // eslint-disable-line

  return (
    <div className="scene">
      {flash > 0 && <div className="whiteout" key={flash} />}
      <div className="play">
        <svg className={`venn ${flash > 0 ? 'jolt' : ''}`} key={flash} viewBox="60 40 440 400">
          {CIRCLES.map((c) => (
            <circle key={c.id} cx={c.cx} cy={c.cy} r={R} className={`vc ${bad.includes(c.id) ? 'odd' : ''} ${healed > 0 && !bad.length ? 'calm' : ''}`} />
          ))}
          {SPOTS.map((s, i) => (
            <g
              key={i}
              className={`vl ${lamps[i] ? 'on' : ''} ${s.guard ? 'guard' : ''} ${shake === i ? 'no' : ''} ${ready && (!encoding || s.guard) ? 'can' : ''} ${hint && s.in === bad.join('') ? 'hint' : ''}`}
              onClick={() => click(i)}
            >
              <circle cx={s.x} cy={s.y} r={26} fill="transparent" />
              <circle cx={s.x} cy={s.y} r={17} className="vlamp" />
            </g>
          ))}
        </svg>
        <div className="venn-note">
          {!encoding && wrong > 0 && <span>拨错 {wrong} 次 · 重传 +{wrong * 40} 毫秒</span>}
          {hint && <span className="h">伤口在所有红圈之内，又在所有安静的圈之外。</span>}
        </div>
      </div>
      <Narrator
        key={beat}
        lines={b.lines}
        prompt={b.prompt}
        onDone={() => {
          if (b.done) return b.done()
          if (!b.prompt) return next()
          setReady(true)
        }}
      />
    </div>
  )
}
