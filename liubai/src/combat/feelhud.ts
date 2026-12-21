// 擂台的手感面板（?lab=combat&hud=ms）：
//   · 右下：主角每一招最近一次实测的前摇、判定、收势、顿（毫秒），旁边是表里的数。擂台自己的面板（game/lab.ts，右上）
//     记的是“出招 / 全程”和假靶子；这一块只管主角。前摇、判定、收势按 paced 时间（顿的时候不走）；顿 = 这一招里
//     真实时间比 paced 多走的。重笔的前摇是它前面那一段蓄力（heavy.charge）；坠的前摇含下落。
//   · 全屏一层透明画布：把正在判定的弧（主角浓墨、疵淡墨）和账上的预警（炭线随进度变黑）投到屏幕上——动画和预警的画
//     在 player/avatar 和 combat/telegraph.ts，这一层只给调手感的人看判定的时机和范围。只在擂台、只在 hud=ms 时有。

import * as THREE from 'three'
import type { Game, MoveDef } from '../core/types'
import type { ActionLogEntry } from '../player/action'
import { combatInternal } from './index'

const NAMES: Record<string, string> = {
  dian: '点',
  pie: '撇',
  na: '捺',
  'heavy.shu': '竖',
  'heavy.heng': '横',
  plunge: '坠',
  parry: '接',
  guard: '挡',
  fan: '扇',
  dodge: '让',
  peck: '啄',
  dianhua: '点化',
  'hurt.light': '受击轻',
  'hurt.heavy': '受击重',
  'guard.break': '伞翻',
}

const pad = (v: number | string, n: number) => String(v).padStart(n)
const ms = (v: number) => (v >= 0 ? Math.round(v) : '–')
const _p = new THREE.Vector3()

export function createFeelHud(g: Game, log: readonly ActionLogEntry[], moves: () => Record<string, MoveDef> | null) {
  const el = document.createElement('div')
  el.className = 'lb-devbanner'
  el.style.cssText = 'left:auto;right:8px;top:auto;bottom:8px;font-size:12px;line-height:1.45;color:#221c18;white-space:pre;font-family:ui-monospace,Menlo,monospace'
  document.body.appendChild(el)
  const cv = document.createElement('canvas')
  cv.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:98'
  document.body.appendChild(cv)
  const ctx = cv.getContext('2d')
  let dirty = true

  const draw = () => {
    const table = moves()
    const last = new Map<string, { e: ActionLogEntry; windup: number }>()
    for (let i = 0; i < log.length; i++) {
      const e = log[i]
      if (e.end < 0 || !NAMES[e.action]) continue
      let windup = e.active >= 0 ? e.active - e.start : -1
      if (e.action.startsWith('heavy.')) {
        const prev = log[i - 1]
        windup = prev && prev.action === 'heavy.charge' && prev.seq === e.seq - 1 ? prev.end - prev.start : -1
      }
      last.set(e.action, { e, windup })
    }
    // 标题里不写“实测”：tools/scenarios/r4-base.mjs 按这两个字找擂台自己的面板
    const lines = ['我（毫秒）          前摇 判定 收势  顿 │ 表']
    for (const [id, { e, windup }] of last) {
      const act = e.active >= 0 && e.recover >= 0 ? e.recover - e.active : -1
      const rec = e.recover >= 0 ? e.end - e.recover : -1
      const m = table?.[id]
      const ref = m ? `${m.windupMs}/${m.activeMs}/${m.recoverMs}/${m.hitstopMs}` : ''
      const mark = `${e.tucked ? '藏' : '  '}${e.hit ? '中' : '  '}`
      const name = (NAMES[id] ?? id).padEnd(3, '　')
      lines.push(`${name}${mark} ${pad(ms(windup), 5)}${pad(ms(act), 5)}${pad(ms(rec), 5)}${pad(Math.round(e.hitstop), 5)} │ ${ref}`)
    }
    el.textContent = lines.join('\n')
  }

  /** 世界坐标 → 画布像素；在镜头背后返回 false */
  const proj = (x: number, y: number, z: number, out: { x: number; y: number }) => {
    _p.set(x, y, z).project(g.camera)
    if (_p.z > 1) return false
    out.x = (_p.x * 0.5 + 0.5) * cv.width
    out.y = (-_p.y * 0.5 + 0.5) * cv.height
    return true
  }

  const overlay = () => {
    if (!ctx) return
    const w = Math.round(window.innerWidth * (window.devicePixelRatio || 1))
    const h = Math.round(window.innerHeight * (window.devicePixelRatio || 1))
    if (cv.width !== w || cv.height !== h) {
      cv.width = w
      cv.height = h
    }
    ctx.clearRect(0, 0, w, h)
    const a = { x: 0, y: 0 }
    const b = { x: 0, y: 0 }
    // 预警：炭线，进度越高越黑
    for (const e of g.combat?.telegraphs ?? []) {
      const k = e.cancelled ? 0.15 : 0.2 + 0.8 * e.progress
      ctx.strokeStyle = `rgba(30,26,22,${k.toFixed(3)})`
      ctx.lineWidth = e.spec.kind === 'double' ? 5 : 2.5
      ctx.setLineDash(e.spec.kind === 'dashed' ? [8, 6] : [])
      const path = e.spec.path
      if (path && path.length > 1) {
        ctx.beginPath()
        let ok = proj(path[0].x, path[0].y, path[0].z, a)
        ctx.moveTo(a.x, a.y)
        for (let i = 1; i < path.length; i++) if (proj(path[i].x, path[i].y, path[i].z, a)) ctx.lineTo(a.x, a.y)
        if (ok) ctx.stroke()
        ok = false
      }
      if (e.spec.ring) {
        const r = e.spec.ring
        ctx.beginPath()
        for (let i = 0; i <= 32; i++) {
          const t = (i / 32) * Math.PI * 2
          if (proj(r.center.x + Math.sin(t) * r.radius, r.center.y, r.center.z + Math.cos(t) * r.radius, a)) {
            if (i === 0) ctx.moveTo(a.x, a.y)
            else ctx.lineTo(a.x, a.y)
          }
        }
        ctx.stroke()
      }
    }
    ctx.setLineDash([])
    // 正在判定的弧：从起笔扫到此刻
    for (const s of combatInternal.current?.debugSwings() ?? []) {
      const arc = s.move.arc
      if (!arc) continue
      ctx.fillStyle = s.player ? 'rgba(20,16,12,0.28)' : 'rgba(90,84,78,0.22)'
      ctx.strokeStyle = s.player ? 'rgba(20,16,12,0.9)' : 'rgba(90,84,78,0.8)'
      ctx.lineWidth = 2
      const full = Math.abs(arc.to - arc.from) >= Math.PI * 2 - 1e-3
      const u1 = full ? 1 : Math.max(0.02, s.u)
      const n = 16
      ctx.beginPath()
      proj(s.pos.x, s.pos.y + arc.y0, s.pos.z, b)
      ctx.moveTo(b.x, b.y)
      for (let i = 0; i <= n; i++) {
        const u = (u1 * i) / n
        const th = s.yaw + arc.from + (arc.to - arc.from) * u
        const y = s.pos.y + arc.y0 + (arc.y1 - arc.y0) * u
        if (proj(s.pos.x - Math.sin(th) * arc.radius, y, s.pos.z - Math.cos(th) * arc.radius, a)) ctx.lineTo(a.x, a.y)
      }
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }
  }

  return {
    dirty() {
      dirty = true
    },
    update() {
      overlay()
      if (!dirty) return
      dirty = false
      draw()
    },
  }
}
