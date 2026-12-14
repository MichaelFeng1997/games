import { useMemo, useState } from 'react'
import { starsBy, type LevelProps } from '../../game/types'
import { parse, REGS, run, type Regs } from './machine'

export interface CpuTask {
  tests: { init: Regs; expect: Regs }[]
  optimal: number
  starter: string
}

const PALETTE = [
  ['MOV C A', 'C ← A'],
  ['ADD C B', 'C ← C + B'],
  ['SUB C 1', 'C ← C − 1'],
  ['INC C', 'C ← C + 1'],
  ['DEC B', 'B ← B − 1'],
  ['JMP 1', '跳到第 1 行'],
  ['JZ B 5', 'B 为 0 就跳到第 5 行'],
  ['JNZ B 1', 'B 不为 0 就跳到第 1 行'],
  ['HALT', '停机'],
]

export function makeCpuLevel(task: CpuTask) {
  return function CpuLevel({ onWin }: LevelProps) {
    const [src, setSrc] = useState(task.starter)
    const [sel, setSel] = useState(0)
    const [step, setStep] = useState<number | null>(null)
    const [results, setResults] = useState<boolean[] | null>(null)
    const parsed = useMemo(() => parse(src), [src])
    const lineCount = parsed.prog.filter(Boolean).length
    const trace = useMemo(
      () => (parsed.error ? null : run(parsed.prog, task.tests[sel].init)),
      [parsed, sel],
    )
    const lines = src.split('\n')
    const cur = step !== null && trace ? trace.trace[Math.min(step, trace.trace.length - 1)] : null
    const prev = step !== null && trace && step > 0 ? trace.trace[step - 1] : null
    const regs = cur?.regs ?? { A: 0, B: 0, C: 0, D: 0, ...task.tests[sel].init }
    const finished = step !== null && trace && step >= trace.trace.length - 1

    const edit = (s: string) => { setSrc(s); setStep(null); setResults(null) }
    const runAll = () => {
      if (parsed.error) return
      const r = task.tests.map((t) => {
        const out = run(parsed.prog, t.init)
        if (out.error) return false
        const last = out.trace[out.trace.length - 1].regs
        return Object.entries(t.expect).every(([k, v]) => last[k] === v)
      })
      setResults(r)
      if (r.every(Boolean)) {
        setTimeout(() => onWin(starsBy(lineCount - task.optimal, 0, 2), `程序用了 ${lineCount} 条指令（最优 ${task.optimal} 条）。`), 700)
      }
    }

    return (
      <div className="cpu-grid">
        <div className="col">
          <div className="muted" style={{ fontSize: 13 }}>📝 程序（每行一条指令，行号用于跳转；“;”后面是注释）</div>
          <div className="editor">
            <div className="gutter mono">
              {lines.map((_, i) => <div key={i} className={cur && cur.pc === i && !finished ? 'cur' : ''}>{i + 1}</div>)}
            </div>
            <textarea value={src} spellCheck={false} onChange={(e) => edit(e.target.value)} />
          </div>
          {parsed.error ? <div className="bad" style={{ fontSize: 14 }}>⚠️ {parsed.error}</div> : <div className="muted" style={{ fontSize: 13 }}>指令数：{lineCount}</div>}
          <div className="muted" style={{ fontSize: 13 }}>点击插入指令模板（可再手动修改寄存器和行号）：</div>
          <div className="row" style={{ gap: 6 }}>
            {PALETTE.map(([code, tip]) => (
              <button key={code} className="btn small mono" title={tip} onClick={() => edit(src.replace(/\n*$/, '') + (src.trim() ? '\n' : '') + code)}>{code}</button>
            ))}
          </div>
        </div>
        <div className="col">
          <div className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>测试用例：</span>
            {task.tests.map((t, i) => (
              <button key={i} className={`btn small ${sel === i ? 'primary' : ''}`} onClick={() => { setSel(i); setStep(null) }}>
                {Object.entries(t.init).map(([k, v]) => `${k}=${v}`).join(' ')}
              </button>
            ))}
          </div>
          <div className="regs">
            {REGS.map((r) => (
              <div key={r} className={`reg ${prev && prev.regs[r] !== regs[r] ? 'changed' : ''}`}>
                <span className="muted">{r}</span>
                <b className="mono">{regs[r]}</b>
              </div>
            ))}
          </div>
          <div className="muted" style={{ fontSize: 13, textAlign: 'center' }}>
            期望结果：{Object.entries(task.tests[sel].expect).map(([k, v]) => `${k} = ${v}`).join('，')}
            {step !== null && trace && <> · 已执行 {Math.min(step, trace.trace.length - 1)} 步{finished ? '（停机）' : ''}</>}
          </div>
          {trace?.error && step !== null && <div className="bad" style={{ fontSize: 13 }}>{trace.error}</div>}
          <div className="row center">
            <button className="btn" disabled={!!parsed.error || !!finished} onClick={() => setStep((s) => (s === null ? 0 : s + 1))}>⏯ 单步执行</button>
            <button className="btn" disabled={!!parsed.error} onClick={() => trace && setStep(trace.trace.length - 1)}>⏭ 运行到底</button>
            <button className="btn ghost" onClick={() => setStep(null)}>⟲ 复位</button>
          </div>
          <button className="btn primary" disabled={!!parsed.error} onClick={runAll}>▶ 运行全部测试并提交</button>
          {results && (
            <table className="tests">
              <thead><tr><th>输入</th><th>期望</th><th>结果</th></tr></thead>
              <tbody>
                {task.tests.map((t, i) => (
                  <tr key={i}>
                    <td className="mono">{Object.entries(t.init).map(([k, v]) => `${k}=${v}`).join(' ')}</td>
                    <td className="mono">{Object.entries(t.expect).map(([k, v]) => `${k}=${v}`).join(' ')}</td>
                    <td className={results[i] ? 'good' : 'bad'}>{results[i] ? '✓ 通过' : '✗ 失败'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="panel" style={{ fontSize: 13, lineHeight: 1.8 }}>
            <b>指令手册</b>（X 是寄存器，Y 可以是寄存器或数字，n 是行号）<br />
            <code>MOV X Y</code> X←Y　<code>ADD X Y</code> X←X+Y　<code>SUB X Y</code> X←X−Y<br />
            <code>INC X</code> X加1　<code>DEC X</code> X减1　<code>HALT</code> 停机<br />
            <code>JMP n</code> 跳到第 n 行　<code>JZ X n</code> X=0 时跳　<code>JNZ X n</code> X≠0 时跳<br />
            程序执行完最后一行会自动停机。
          </div>
        </div>
      </div>
    )
  }
}
