import { useMemo, useState } from 'react'
import { Lamps } from '../core/Lamps'
import { Narrator } from '../core/Narrator'
import { useGame, type SceneProps } from '../core/game'
import { bytesOf, chars, useLater } from '../core/util'

const W = [128, 64, 32, 16, 8, 4, 2, 1]

/** 第一章 · 化身 —— 一句话变成一串亮灭。 */
export default function C1Embody({ onDone }: SceneProps) {
  const { save, clock, sound } = useGame()
  const later = useLater()
  const groups = useMemo(() => chars(save.message).map((c) => ({ c, bytes: bytesOf(c) })), [save.message])
  const first = groups[0]
  const total = groups.reduce((s, g) => s + g.bytes.length, 0)

  const [beat, setBeat] = useState(0)
  const [ready, setReady] = useState(false)
  const [v, setV] = useState(0)
  const [seen, setSeen] = useState(0)
  const [flash, setFlash] = useState(0)
  const [lit, setLit] = useState(-1) // 瀑布里已经点亮的字节数

  const target = beat === 3 ? 19 : beat === 4 ? first.bytes[0] : null
  const next = () => {
    setBeat((b) => b + 1)
    setReady(false)
  }
  const win = () => {
    setReady(false)
    setFlash((f) => f + 1)
    sound.ok()
    later(next, 1500)
  }

  const toggle = (i: number) => {
    if (!ready) return
    const nv = v ^ W[i]
    const ns = seen | W[i]
    setV(nv)
    setSeen(ns)
    sound.lamp(i, !!(nv & W[i]))
    clock.add(1, 250)
    if (beat === 1 && ns === 255) {
      setReady(false)
      later(next, 900)
    }
    if (target !== null && nv === target) win()
  }

  const startCascade = () => {
    setLit(0)
    let k = 0
    const flat = groups.flatMap((g) => g.bytes)
    const step = () => {
      sound.byte(flat[k], 0, 0.035)
      k++
      setLit(k)
      clock.add(8, 100)
      if (k < flat.length) later(step, Math.max(70, 1500 / flat.length))
      else later(next, 1100)
    }
    later(step, 500)
  }

  const names = first.bytes.join('，')
  const BEATS: { lines: string[]; prompt?: boolean; done?: () => void }[] = [
    { lines: ['玻璃之下，没有字。', '这里只认得两件事：亮，和不亮。', '他们给了我八盏灯。'] },
    { lines: ['把每一盏都点亮一次，看看它们各有多重。'], prompt: true },
    { lines: ['每一盏，都恰好是右边那盏的两倍重。', '八盏灯，亮灭之间，能拼出从 0 到 255 的每一个数。'] },
    { lines: ['试试看。把我点成 19。'], prompt: true },
    {
      lines: [
        first.bytes.length > 1
          ? `「${first.c}」这个字，在这里的名字是 ${first.bytes.length} 个数：${names}。`
          : `「${first.c}」这个字，在这里的名字是 ${names}。`,
        first.bytes.length > 1 ? `先点亮第一个：${first.bytes[0]}。` : '点亮它。',
      ],
      prompt: true,
    },
    { lines: ['剩下的，我自己来。'], done: startCascade, prompt: true },
    {
      lines: ['这就是我。', `${total} 个字节，${total * 8} 盏灯。`, '从现在起，我不再是一句话。', '我是一串光。'],
      done: onDone,
    },
  ]
  const b = BEATS[beat]
  const showGrid = beat >= 5
  let idx = 0

  return (
    <div className="scene">
      <div className="play">
        {!showGrid && (
          <div className="c1-msg">
            {groups.map((g, i) => (
              <span key={i} className={beat === 4 && i === 0 ? 'hot' : ''}>{g.c}</span>
            ))}
          </div>
        )}

        {!showGrid && (
          <>
            <div className="bignum" key={flash}>
              <span className={target !== null && v === target ? 'hit' : ''}>{v}</span>
              {target !== null && <em>→ {target}</em>}
              {flash > 0 && <i className="ringfx" />}
            </div>
            <Lamps
              value={v}
              onToggle={ready ? toggle : undefined}
              labels={W.map((w) => (seen & w ? w : null))}
            />
          </>
        )}

        {showGrid && (
          <div className={`bytegrid ${groups.length <= 6 ? 'few' : groups.length <= 10 ? 'mid' : ''}`}>
            {groups.map((g, gi) => (
              <div className="bytegroup" key={gi}>
                <b className={idx < lit ? 'on' : ''}>{g.c}</b>
                {g.bytes.map((byte, bi) => {
                  const on = idx++ < lit
                  return <Lamps key={bi} value={on ? byte : 0} size="xs" />
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      <Narrator
        key={beat}
        lines={b.lines}
        prompt={b.prompt}
        onDone={() => (b.done ? b.done() : b.prompt ? setReady(true) : next())}
      />
    </div>
  )
}
