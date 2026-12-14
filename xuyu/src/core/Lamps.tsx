import { bitsOf } from './util'

interface Props {
  value: number
  n?: number
  tone?: 'warm' | 'cold' | 'pale'
  /** 点击第 i 盏灯（0 是最左、最重的那盏） */
  onToggle?: (i: number) => void
  labels?: (string | number | null)[]
  size?: 'lg' | 'md' | 'sm' | 'xs'
  /** 只画轮廓：用来展示目标图案 */
  ghost?: boolean
}

export function Lamps({ value, n = 8, tone = 'warm', onToggle, labels, size = 'lg', ghost }: Props) {
  return (
    <div className={`lamps ${tone} ${size} ${ghost ? 'ghost' : ''}`}>
      {bitsOf(value, n).map((b, i) => (
        <div className="lamp-col" key={i}>
          <button
            className={`lamp ${b ? 'on' : ''}`}
            disabled={!onToggle}
            onClick={() => onToggle?.(i)}
            aria-label={`第 ${i + 1} 盏灯`}
          >
            <i />
          </button>
          {labels && <span className="lamp-label">{labels[i] ?? '·'}</span>}
        </div>
      ))}
    </div>
  )
}
