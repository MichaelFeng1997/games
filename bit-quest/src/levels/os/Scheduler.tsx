import { useState } from 'react'
import type { LevelProps } from '../../game/types'

const JOBS = [
  { id: 'P1', t: 8, name: '视频导出', color: '#ff7a8a' },
  { id: 'P2', t: 3, name: '发消息', color: '#4dd4ff' },
  { id: 'P3', t: 5, name: '编译代码', color: '#ffd54a' },
  { id: 'P4', t: 1, name: '按键响应', color: '#5ee8a0' },
  { id: 'P5', t: 4, name: '下载文件', color: '#b48cff' },
]
const avgWait = (order: typeof JOBS) => {
  let t = 0, s = 0
  for (const j of order) { s += t; t += j.t }
  return s / order.length
}
const BEST = avgWait([...JOBS].sort((a, b) => a.t - b.t))
const UNIT = 26

export default function Scheduler({ onWin }: LevelProps) {
  const [order, setOrder] = useState<typeof JOBS>([])
  const left = JOBS.filter((j) => !order.includes(j))
  const full = order.length === JOBS.length
  const avg = full ? avgWait(order) : null
  let t = 0
  const starts = order.map((j) => { const s = t; t += j.t; return s })

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{avg === null ? '—' : avg.toFixed(1)}</b><span>平均等待时间</span></div>
        <div className="stat"><b>{full ? BEST.toFixed(1) : '?'}</b><span>理论最优</span></div>
      </div>
      <div className="muted" style={{ marginBottom: 8 }}>⏳ 就绪队列（点击安排到 CPU 上运行）</div>
      <div className="row" style={{ minHeight: 70 }}>
        {left.map((j) => (
          <button key={j.id} className="btn" onClick={() => setOrder([...order, j])} style={{ borderColor: j.color }}>
            <b style={{ color: j.color }}>{j.id}</b> {j.name}<br />
            <small className="muted">需要 {j.t} 个时间片</small>
          </button>
        ))}
        {!left.length && <span className="muted">全部安排完毕</span>}
      </div>
      <div className="muted" style={{ margin: '18px 0 8px' }}>🖥️ CPU 时间线（甘特图，点击色块可撤回）</div>
      <div className="panel" style={{ overflowX: 'auto' }}>
        <div style={{ display: 'flex', minHeight: 54, width: 21 * UNIT }}>
          {order.map((j, i) => (
            <button key={j.id} onClick={() => setOrder(order.slice(0, i))} title="撤回到这里"
              style={{ width: j.t * UNIT, background: j.color, color: '#0b1020', border: '1px solid #0b1020', borderRadius: 6, fontWeight: 800 }}>
              {j.id}
            </button>
          ))}
        </div>
        <div className="mono muted" style={{ display: 'flex', fontSize: 11, width: 21 * UNIT }}>
          {Array.from({ length: 22 }, (_, i) => <span key={i} style={{ width: UNIT }}>{i}</span>)}
        </div>
      </div>
      {order.length > 0 && (
        <table className="grid" style={{ marginTop: 14 }}>
          <thead><tr><th>进程</th>{order.map((j) => <th key={j.id}>{j.id}</th>)}</tr></thead>
          <tbody><tr><td className="muted">等待时间</td>{order.map((j, i) => <td key={j.id}>{starts[i]}</td>)}</tr></tbody>
        </table>
      )}
      <div className={`msg ${full ? (avg === BEST ? 'good' : 'bad') : 'muted'}`}>
        {!full && '所有进程同时到达。一个进程的等待时间 = 它开始运行前等了多久。目标：让大家的平均等待时间最短。'}
        {full && avg === BEST && '✓ 完美调度！'}
        {full && avg !== BEST && `平均等待 ${avg!.toFixed(1)}，还能更短。想想：让谁先跑，后面排队的人就少等一点？`}
      </div>
      {full && (
        <div className="row center">
          {avg === BEST ? (
            <button className="btn primary" onClick={() => onWin(3, `平均等待时间 ${BEST.toFixed(1)}，达到最优。`)}>完成</button>
          ) : (
            <>
              <button className="btn primary" onClick={() => setOrder([])}>重新安排</button>
              <button className="btn ghost" onClick={() => onWin(avg! <= BEST * 1.4 ? 2 : 1, `平均等待 ${avg!.toFixed(1)}（最优 ${BEST.toFixed(1)}）。`)}>就这样吧</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
