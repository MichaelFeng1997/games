export const REGS = ['A', 'B', 'C', 'D'] as const
export type Regs = Record<string, number>

export interface Instr { op: string; args: string[] }
export interface Step { pc: number; regs: Regs }

const ARITY: Record<string, string[]> = {
  MOV: ['reg', 'val'], ADD: ['reg', 'val'], SUB: ['reg', 'val'],
  INC: ['reg'], DEC: ['reg'], JMP: ['line'], JZ: ['reg', 'line'], JNZ: ['reg', 'line'], HALT: [],
}

export function parse(src: string): { prog: (Instr | null)[]; error?: string } {
  const lines = src.split('\n')
  const prog: (Instr | null)[] = []
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].replace(/[;#].*$/, '').trim().toUpperCase()
    if (!t) { prog.push(null); continue }
    const [op, ...args] = t.split(/[\s,]+/)
    const spec = ARITY[op]
    if (!spec) return { prog, error: `第 ${i + 1} 行：不认识的指令 “${op}”` }
    if (args.length !== spec.length) return { prog, error: `第 ${i + 1} 行：${op} 需要 ${spec.length} 个参数` }
    for (let k = 0; k < spec.length; k++) {
      const a = args[k], kind = spec[k]
      const isReg = (REGS as readonly string[]).includes(a)
      const isNum = /^-?\d+$/.test(a)
      if (kind === 'reg' && !isReg) return { prog, error: `第 ${i + 1} 行：“${a}” 应该是寄存器 A/B/C/D` }
      if (kind === 'val' && !isReg && !isNum) return { prog, error: `第 ${i + 1} 行：“${a}” 应该是寄存器或数字` }
      if (kind === 'line' && !isNum) return { prog, error: `第 ${i + 1} 行：“${a}” 应该是行号` }
    }
    prog.push({ op, args })
  }
  return { prog }
}

export function run(prog: (Instr | null)[], init: Regs, maxSteps = 2000): { trace: Step[]; error?: string } {
  const regs: Regs = { A: 0, B: 0, C: 0, D: 0, ...init }
  const trace: Step[] = [{ pc: 0, regs: { ...regs } }]
  let pc = 0
  const val = (a: string) => (a in regs ? regs[a] : parseInt(a, 10))
  for (let steps = 0; steps < maxSteps; steps++) {
    if (pc < 0 || pc >= prog.length) return { trace }
    const ins = prog[pc]
    let next = pc + 1
    if (ins) {
      const [x, y] = ins.args
      switch (ins.op) {
        case 'MOV': regs[x] = val(y); break
        case 'ADD': regs[x] += val(y); break
        case 'SUB': regs[x] -= val(y); break
        case 'INC': regs[x]++; break
        case 'DEC': regs[x]--; break
        case 'JMP': next = val(x) - 1; break
        case 'JZ': if (regs[x] === 0) next = val(y) - 1; break
        case 'JNZ': if (regs[x] !== 0) next = val(y) - 1; break
        case 'HALT': return { trace }
      }
    }
    pc = next
    trace.push({ pc, regs: { ...regs } })
  }
  return { trace, error: `执行超过 ${maxSteps} 步，可能陷入了死循环` }
}
