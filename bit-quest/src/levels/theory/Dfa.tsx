import { useEffect, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

interface DState { id: string; x: number; y: number; accept?: boolean; hint?: string }
interface Puzzle {
  desc: string
  states: DState[]
  start: string
  /** `${状态}:${符号}` → 目标状态；null 表示留给玩家 */
  given: Record<string, string | null>
  accepts: (s: string) => boolean
}

const PUZZLES: Puzzle[] = [
  {
    desc: '接受所有包含偶数个 1 的串（0 个也算偶数）',
    states: [
      { id: 'q0', x: 200, y: 150, accept: true, hint: '偶数个1' },
      { id: 'q1', x: 440, y: 150, hint: '奇数个1' },
    ],
    start: 'q0',
    given: { 'q0:0': 'q0', 'q0:1': 'q1', 'q1:0': null, 'q1:1': null },
    accepts: (s) => s.split('1').length % 2 === 1,
  },
  {
    desc: '接受所有以 “01” 结尾的串',
    states: [
      { id: 'q0', x: 120, y: 170, hint: '还没进展' },
      { id: 'q1', x: 320, y: 170, hint: '刚读到 0' },
      { id: 'q2', x: 520, y: 170, accept: true, hint: '刚读到 01' },
    ],
    start: 'q0',
    given: { 'q0:0': 'q1', 'q0:1': 'q0', 'q1:0': null, 'q1:1': null, 'q2:0': null, 'q2:1': null },
    accepts: (s) => s.endsWith('01'),
  },
  {
    desc: '把输入当作二进制数，接受所有能被 3 整除的数（空串算 0）',
    states: [
      { id: 'r0', x: 120, y: 170, accept: true, hint: '余 0' },
      { id: 'r1', x: 320, y: 170, hint: '余 1' },
      { id: 'r2', x: 520, y: 170, hint: '余 2' },
    ],
    start: 'r0',
    given: { 'r0:0': 'r0', 'r0:1': 'r1', 'r1:0': null, 'r1:1': null, 'r2:0': null, 'r2:1': null },
    accepts: (s) => (s === '' ? 0 : parseInt(s, 2)) % 3 === 0,
  },
]

const ALL: string[] = ['']
for (let len = 1; len <= 7; len++)
  for (let m = 0; m < 1 << len; m++) ALL.push(m.toString(2).padStart(len, '0'))

export default function Dfa({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const pz = PUZZLES[round]
  const [mine, setMine] = useState<Record<string, string>>({})
  const [clicks, setClicks] = useState(0)
  const [input, setInput] = useState('0110')
  const trans: Record<string, string | undefined> = {}
  Object.entries(pz.given).forEach(([k, v]) => (trans[k] = v ?? mine[k]))
  const complete = Object.values(trans).every(Boolean)

  const runStr = (s: string) => {
    const path = [pz.start]
    for (const ch of s) {
      const nx = trans[path[path.length - 1] + ':' + ch]
      if (!nx) return { path, stuck: true, ok: false }
      path.push(nx)
    }
    const last = pz.states.find((x) => x.id === path[path.length - 1])!
    return { path, stuck: false, ok: !!last.accept }
  }
  const fails = complete ? ALL.filter((s) => runStr(s).ok !== pz.accepts(s)) : []
  const solved = complete && fails.length === 0

  useEffect(() => {
    if (!solved) return
    const t = setTimeout(() => {
      if (round + 1 < PUZZLES.length) {
        setRound(round + 1)
        setMine({})
      } else onWin(starsBy(clicks, 16, 30), `一共调整了 ${clicks} 次箭头。`)
    }, 1300)
    return () => clearTimeout(t)
  }, [solved]) // eslint-disable-line

  const cycle = (key: string) => {
    if (solved) return
    const ids = pz.states.map((s) => s.id)
    const cur = mine[key]
    setMine({ ...mine, [key]: ids[(ids.indexOf(cur) + 1) % ids.length] })
    setClicks(clicks + 1)
  }

  const clean = input.replace(/[^01]/g, '')
  const demo = runStr(clean)
  const by = Object.fromEntries(pz.states.map((s) => [s.id, s]))
  // 合并同起点同终点的边
  const edges: Record<string, { from: string; to: string; syms: string[]; mine: boolean }> = {}
  Object.entries(trans).forEach(([k, to]) => {
    if (!to) return
    const [from, sym] = k.split(':')
    const id = from + '>' + to
    edges[id] ??= { from, to, syms: [], mine: false }
    edges[id].syms.push(sym)
    if (pz.given[k] === null) edges[id].mine = true
  })
  const R = 30

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{PUZZLES.length}</b><span>机器</span></div>
        <div className="stat"><b>{clicks}</b><span>调整次数</span></div>
        <div className="stat"><b>{complete ? `${ALL.length - fails.length}/${ALL.length}` : '—'}</b><span>测试通过</span></div>
      </div>
      <p style={{ textAlign: 'center', fontSize: 17 }}>🎯 {pz.desc}</p>
      <div className="svg-wrap">
        <svg viewBox="0 0 640 290" width={640}>
          <defs>
            <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
            </marker>
          </defs>
          {Object.values(edges).map((e) => {
            const a = by[e.from], b = by[e.to]
            const color = e.mine ? '#c3f75b' : '#6a78b8'
            const label = e.syms.sort().join(',')
            if (e.from === e.to)
              return (
                <g key={e.from + e.to}>
                  <path d={`M${a.x - 14},${a.y - 27} C${a.x - 46},${a.y - 92} ${a.x + 46},${a.y - 92} ${a.x + 14},${a.y - 27}`} fill="none" stroke={color} strokeWidth={2} markerEnd="url(#arr)" />
                  <text x={a.x} y={a.y - 84} textAnchor="middle" fill={color} fontSize={15} fontWeight={700}>{label}</text>
                </g>
              )
            const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy)
            const ux = dx / len, uy = dy / len, nx = -uy, ny = ux
            const curve = 34 + (len > 300 ? 40 : 0)
            const sx = a.x + ux * R + nx * 8, sy = a.y + uy * R + ny * 8
            const ex = b.x - ux * (R + 4) + nx * 8, ey = b.y - uy * (R + 4) + ny * 8
            const cx = (a.x + b.x) / 2 + nx * curve, cy = (a.y + b.y) / 2 + ny * curve
            return (
              <g key={e.from + e.to}>
                <path d={`M${sx},${sy} Q${cx},${cy} ${ex},${ey}`} fill="none" stroke={color} strokeWidth={2} markerEnd="url(#arr)" />
                <text x={(a.x + b.x) / 2 + nx * (curve / 2 + 18)} y={(a.y + b.y) / 2 + ny * (curve / 2 + 18) + 5} textAnchor="middle" fill={color} fontSize={15} fontWeight={700}>{label}</text>
              </g>
            )
          })}
          {pz.states.map((s) => {
            const here = demo.path[demo.path.length - 1] === s.id
            return (
              <g key={s.id}>
                {s.id === pz.start && <path d={`M${s.x - 70},${s.y} L${s.x - R - 4},${s.y}`} stroke="#e8ecff" strokeWidth={2} markerEnd="url(#arr)" />}
                <circle cx={s.x} cy={s.y} r={R} fill={here ? '#c3f75b' : '#1e2a55'} stroke="#c3f75b" strokeWidth={2} />
                {s.accept && <circle cx={s.x} cy={s.y} r={R - 6} fill="none" stroke={here ? '#0b1020' : '#c3f75b'} strokeWidth={2} />}
                <text x={s.x} y={s.y + 6} textAnchor="middle" fontWeight={800} fontSize={16} fill={here ? '#0b1020' : '#e8ecff'}>{s.id}</text>
                {s.hint && <text x={s.x} y={s.y + R + 20} textAnchor="middle" fontSize={12} fill="#8c97c7">{s.hint}</text>}
              </g>
            )
          })}
        </svg>
      </div>
      <div className="row center" style={{ alignItems: 'flex-start', gap: 24 }}>
        <div>
          <table className="grid">
            <thead><tr><th>当前状态</th><th>读到 0 去往</th><th>读到 1 去往</th></tr></thead>
            <tbody>
              {pz.states.map((s) => (
                <tr key={s.id}>
                  <td><b>{s.id}</b>{s.accept ? ' ◎' : ''}</td>
                  {['0', '1'].map((sym) => {
                    const k = s.id + ':' + sym
                    return (
                      <td key={sym}>
                        {pz.given[k] !== null ? <span className="muted">{pz.given[k]}</span> : (
                          <button className="btn small" style={{ borderColor: '#c3f75b', minWidth: 54 }} onClick={() => cycle(k)}>{mine[k] ?? '?'}</button>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted" style={{ fontSize: 12, textAlign: 'center' }}>点击绿色按钮切换箭头的去向。◎ 双圈 = 接受状态</p>
        </div>
        <div className="panel" style={{ minWidth: 260, maxWidth: 320 }}>
          <b>🧪 试运行</b>
          <div className="row" style={{ margin: '8px 0' }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} className="mono" placeholder="输入 0/1 串"
              style={{ flex: 1, background: '#0a0f1f', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 8, padding: '6px 10px', fontSize: 16 }} />
          </div>
          <div className="mono" style={{ fontSize: 13, lineHeight: 1.8, wordBreak: 'break-all' }}>
            {demo.path.map((p, i) => <span key={i}>{i > 0 && <span className="muted"> –{clean[i - 1]}→ </span>}{p}</span>)}
            {demo.stuck ? <span className="bad"> ✗ 卡住了（箭头未设置）</span> : demo.ok ? <span className="good"> ✓ 接受</span> : <span className="bad"> ✗ 拒绝</span>}
          </div>
          {complete && fails.length > 0 && (
            <div style={{ fontSize: 13, marginTop: 8 }}>
              <span className="bad">判断错误的例子：</span>
              {fails.slice(0, 4).map((s) => (
                <button key={s} className="btn small mono" style={{ margin: 2 }} onClick={() => setInput(s)}>
                  “{s || '空串'}” 应{pz.accepts(s) ? '接受' : '拒绝'}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className={`msg ${solved ? 'good' : ''}`}>{solved ? `✓ ${ALL.length} 个测试串全部判断正确！` : ''}</div>
    </div>
  )
}
