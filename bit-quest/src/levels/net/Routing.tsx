import { useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'

interface Route { prefix: string; len: number; to: string }
const NODES: Record<string, { x: number; y: number; label: string; host?: boolean }> = {
  R1: { x: 120, y: 190, label: '路由器 R1' },
  R2: { x: 360, y: 90, label: '路由器 R2' },
  R3: { x: 360, y: 300, label: '路由器 R3' },
  NET: { x: 120, y: 360, label: '🌐 互联网', host: true },
  HA: { x: 590, y: 40, label: '🖥️ 10.1.2.0 网段', host: true },
  HB: { x: 590, y: 150, label: '🖥️ 10.1.9.0 网段', host: true },
  HC: { x: 590, y: 300, label: '🖥️ 10.5.0.0 网段', host: true },
}
const LINKS = [['R1', 'R2'], ['R1', 'R3'], ['R1', 'NET'], ['R2', 'HA'], ['R2', 'HB'], ['R3', 'HC']]
const TABLES: Record<string, Route[]> = {
  R1: [
    { prefix: '10.0.0.0', len: 8, to: 'R3' },
    { prefix: '10.1.0.0', len: 16, to: 'R2' },
    { prefix: '0.0.0.0', len: 0, to: 'NET' },
  ],
  R2: [
    { prefix: '10.1.0.0', len: 16, to: 'HB' },
    { prefix: '0.0.0.0', len: 0, to: 'R1' },
    { prefix: '10.1.2.0', len: 24, to: 'HA' },
  ],
  R3: [
    { prefix: '0.0.0.0', len: 0, to: 'R1' },
    { prefix: '10.5.0.0', len: 16, to: 'HC' },
  ],
}
const PACKETS = ['10.1.2.7', '10.5.3.3', '10.1.9.20', '8.8.8.8', '10.1.2.200']

const ip2n = (ip: string) => ip.split('.').reduce((s, o) => s * 256 + +o, 0)
const matches = (ip: string, r: Route) => r.len === 0 || ip2n(ip) >>> (32 - r.len) === ip2n(r.prefix) >>> (32 - r.len)
const best = (ip: string, at: string) =>
  TABLES[at].filter((r) => matches(ip, r)).sort((a, b) => b.len - a.len)[0]
const bin = (ip: string) => ip.split('.').map((o) => (+o).toString(2).padStart(8, '0')).join('.')

export default function Routing({ onWin }: LevelProps) {
  const [pk, setPk] = useState(0)
  const [at, setAt] = useState('R1')
  const [mistakes, setMistakes] = useState(0)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const [arrived, setArrived] = useState(false)
  const ip = PACKETS[pk]
  const pos = NODES[at]

  const choose = (r: Route) => {
    if (arrived) return
    const b = best(ip, at)
    if (r !== b) {
      setMistakes(mistakes + 1)
      setMsg({
        t: matches(ip, r)
          ? `✗ ${r.prefix}/${r.len} 虽然匹配，但还有更长（更具体）的匹配项。`
          : `✗ ${ip} 的前 ${r.len} 位和 ${r.prefix}/${r.len} 对不上。`,
        ok: false,
      })
      return
    }
    setMsg(null)
    setAt(r.to)
    if (NODES[r.to].host) {
      setArrived(true)
      setMsg({ t: `✓ 数据包抵达 ${NODES[r.to].label}`, ok: true })
      setTimeout(() => {
        if (pk + 1 < PACKETS.length) {
          setPk(pk + 1)
          setAt('R1')
          setArrived(false)
          setMsg(null)
        } else onWin(starsBy(mistakes, 0, 2), `转发出错 ${mistakes} 次。`)
      }, 1300)
    }
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{pk + 1}/{PACKETS.length}</b><span>数据包</span></div>
        <div className="stat"><b className={mistakes ? 'bad' : ''}>{mistakes}</b><span>转发出错</span></div>
      </div>
      <p style={{ textAlign: 'center' }}>
        📦 目的地址 <span className="chip mono" style={{ fontSize: 20, color: 'var(--wc)' }}>{ip}</span>
        <br /><span className="mono muted" style={{ fontSize: 12 }}>{bin(ip)}</span>
      </p>
      <div className="row" style={{ alignItems: 'flex-start', gap: 20, justifyContent: 'center' }}>
        <svg viewBox="0 0 720 400" width={560} style={{ maxWidth: '100%' }}>
          {LINKS.map(([a, b]) => (
            <line key={a + b} x1={NODES[a].x} y1={NODES[a].y} x2={NODES[b].x} y2={NODES[b].y} stroke="#3b4878" strokeWidth={3} />
          ))}
          {Object.entries(NODES).map(([id, n]) => (
            <g key={id}>
              {n.host
                ? <rect x={n.x - 70} y={n.y - 22} width={140} height={44} rx={10} fill="#1e2a55" stroke={at === id ? 'var(--good)' : '#4a5590'} strokeWidth={2} />
                : <circle cx={n.x} cy={n.y} r={34} fill={at === id ? 'var(--wc)' : '#1e2a55'} stroke="var(--wc)" strokeWidth={2} />}
              <text x={n.x} y={n.y + 5} textAnchor="middle" fontSize={n.host ? 13 : 12} fontWeight={700} fill={at === id && !n.host ? '#0b1020' : '#e8ecff'}>
                {n.host ? n.label : id}
              </text>
            </g>
          ))}
          <g style={{ transform: `translate(${pos.x}px, ${pos.y - 46}px)`, transition: 'transform .6s ease' }}>
            <text textAnchor="middle" fontSize={28}>📦</text>
          </g>
        </svg>
        {!arrived && TABLES[at] && (
          <div className="panel" style={{ minWidth: 260 }}>
            <b>{NODES[at].label} 的转发表</b>
            <p className="muted" style={{ fontSize: 13 }}>点击你选择的那一行：</p>
            <div className="col" style={{ gap: 6 }}>
              {TABLES[at].map((r) => (
                <button key={r.prefix + r.len} className="btn mono" style={{ textAlign: 'left' }} onClick={() => choose(r)}>
                  {r.prefix}/{r.len} → {NODES[r.to].host ? NODES[r.to].label : r.to}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className={`msg ${msg ? (msg.ok ? 'good' : 'bad') : 'muted'}`}>
        {msg?.t ?? '“/16” 表示只比较前 16 位（前两段数字）。0.0.0.0/0 匹配一切，是“默认路由”。'}
      </div>
    </div>
  )
}
