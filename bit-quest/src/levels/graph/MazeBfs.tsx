import { useState } from 'react'
import type { LevelProps } from '../../game/types'

const MAPS = [
  [
    'S...#.....',
    '.##.#.###.',
    '.#..#...#.',
    '.#.####.#.',
    '.#......#.',
    '.####.###.',
    '......#..E',
  ],
  [
    'S.....#...',
    '.####.#.#.',
    '.#....#.#.',
    '.#.####.#.',
    '...#....#.',
    '##.#.####.',
    '...#.....E',
  ],
]

type P = [number, number]
const key = (p: P) => p[0] + ',' + p[1]

function bfs(map: string[], start: P) {
  const dist: Record<string, number> = { [key(start)]: 0 }
  const q: P[] = [start]
  while (q.length) {
    const [r, c] = q.shift()!
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nr = r + dr, nc = c + dc
      if (map[nr]?.[nc] && map[nr][nc] !== '#' && dist[key([nr, nc])] === undefined) {
        dist[key([nr, nc])] = dist[key([r, c])] + 1
        q.push([nr, nc])
      }
    }
  }
  return dist
}
const find = (map: string[], ch: string): P => {
  const r = map.findIndex((row) => row.includes(ch))
  return [r, map[r].indexOf(ch)]
}

export default function MazeBfs({ onWin }: LevelProps) {
  const [round, setRound] = useState(0)
  const map = MAPS[round]
  const S = find(map, 'S'), E = find(map, 'E')
  const dist = bfs(map, S)
  const best = dist[key(E)]
  const [path, setPath] = useState<P[]>([S])
  const [wave, setWave] = useState(false)
  const [usedWave, setUsedWave] = useState(false)
  const [score, setScore] = useState<number[]>([])
  const tip = path[path.length - 1]
  const atEnd = key(tip) === key(E)
  const len = path.length - 1

  const click = (r: number, c: number) => {
    if (map[r][c] === '#' || atEnd) return
    const idx = path.findIndex((p) => p[0] === r && p[1] === c)
    if (idx >= 0) return setPath(path.slice(0, idx + 1))
    if (Math.abs(tip[0] - r) + Math.abs(tip[1] - c) === 1) setPath([...path, [r, c]])
  }
  const finish = (accept: boolean) => {
    const s = len === best ? (usedWave ? 2 : 3) : 1
    if (!accept && len !== best) return
    const sc = [...score, s]
    if (round + 1 < MAPS.length) {
      setScore(sc)
      setRound(round + 1)
      setPath([find(MAPS[round + 1], 'S')])
      setWave(false)
    } else {
      const m = Math.min(...sc) as 1 | 2 | 3
      onWin(m, m === 3 ? '两张地图都一眼找到了最短路！' : m === 2 ? '借助了 BFS 波纹找到最短路。' : '路径还不是最短的，再挑战一次吧。')
    }
  }

  return (
    <div>
      <div className="hud">
        <div className="stat"><b>{round + 1}/{MAPS.length}</b><span>地图</span></div>
        <div className="stat"><b>{len}</b><span>当前步数</span></div>
        <div className="stat"><b>{atEnd ? best : '?'}</b><span>最短步数</span></div>
      </div>
      <div className="maze" style={{ gridTemplateColumns: `repeat(${map[0].length}, 42px)` }}>
        {map.map((row, r) =>
          [...row].map((ch, c) => {
            const k = key([r, c])
            const onPath = path.some((p) => p[0] === r && p[1] === c)
            const cls = ch === '#' ? 'wall' : ch === 'S' ? 'start' : ch === 'E' ? 'end' : onPath ? 'path' : ''
            return (
              <button key={k} className={`cell ${cls} ${key(tip) === k && !atEnd ? 'tip' : ''}`} onClick={() => click(r, c)}>
                {ch === 'S' ? '🚀' : ch === 'E' ? '🏁' : wave && ch !== '#' && dist[k] !== undefined ? dist[k] : ''}
              </button>
            )
          }),
        )}
      </div>
      {!atEnd && (
        <div className="row center" style={{ marginTop: 14 }}>
          <button className="btn ghost small" onClick={() => { setWave(!wave); setUsedWave(true) }}>
            {wave ? '隐藏' : '显示'} BFS 波纹（使用后本图最多 2 星）
          </button>
          <button className="btn ghost small" onClick={() => setPath([S])}>清空路线</button>
        </div>
      )}
      <div className={`msg ${atEnd ? (len === best ? 'good' : 'bad') : 'muted'}`}>
        {!atEnd && '从 🚀 出发，点击相邻格子一步步画出路线到 🏁。点路线上的格子可以退回。'}
        {atEnd && len === best && `✓ 太棒了！${len} 步，正是最短路径。`}
        {atEnd && len !== best && `你用了 ${len} 步，但最短只要 ${best} 步。`}
      </div>
      {atEnd && (
        <div className="row center">
          {len === best ? (
            <button className="btn primary" onClick={() => finish(true)}>{round + 1 < MAPS.length ? '下一张地图 →' : '完成'}</button>
          ) : (
            <>
              <button className="btn primary" onClick={() => setPath([S])}>重新规划</button>
              <button className="btn ghost" onClick={() => finish(true)}>就这样吧（1 星）</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
