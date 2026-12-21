// 摆姿势的工具：?posekit=1 时由 main.ts 懒加载。主角的招式动画在这里一帧帧摆、存成 JSON。
//
// 用法：打开 /?lab=combat&posekit=1（擂台上，人站好不动；不带 lab 也行，就在原地）。
//   左边的面板：选 clip → 拖时间轴看 → 选一帧改数（滚轮改，按住 Shift 细调）→「存」。
//   存 = 下载 <id>.json（放进 src/player/avatar/clips/ 就是正式的）+ 复制到剪贴板 + 存一份草稿在本机 + 立刻换进游戏里。
//   「重读」从磁盘重新读这份文件（改了文件不用刷新页面）。「贴」把一段 JSON 贴进来。
//   画面上的虚线是这招在招式表里的判定弧（MoveDef.arc），细墨线是笔尖走过的路：两者要对得上。
// 不带 ?posekit=1 时这个模块根本不会被载入。
//
// 测试脚本用 lb.posekit：load(id) / get() / time(t) / play(on) / key(i) / set(i, 通道, 值) / addKey(t) / delKey(i) / save()

import * as THREE from 'three'
import { debugExt } from '../core/debug-ext'
import type { GameImpl } from '../core/game'
import { CHANNEL_NAMES, CHANNELS, clips, EASES, type Channel, type ClipJson, type ClipKey, type Ease } from '../player/avatar/clip'
import { J } from '../player/avatar/consts'
import { actionLayer } from '../player/avatar/pose-combat'

/** 机位（相对旅人朝向）：方位、仰角、距离、看的高度、视野 */
const VIEWS: Record<string, [number, number, number, number, number]> = {
  游戏: [0.35, 0.24, 6.2, 0.95, 52],
  侧: [Math.PI / 2, 0.1, 3.6, 0.9, 40],
  正: [Math.PI * 0.8, 0.12, 3.6, 0.9, 40],
  背: [-0.3, 0.16, 3.6, 0.9, 40],
  左: [-Math.PI / 2, 0.1, 3.6, 0.9, 40],
  顶: [0.001, 1.3, 4.5, 0.5, 44],
}

const COMP: Partial<Record<Channel, string[]>> = {
  hips: ['x', 'y', 'z', '俯', '转', '侧'],
  footR: ['x', 'y', 'z', '翘', '转'],
  footL: ['x', 'y', 'z', '翘', '转'],
}
const label3 = (ch: Channel) => (['body', 'handR', 'handL', 'poleR', 'poleL', 'brush', 'umbDir'].includes(ch) ? ['x', 'y', 'z'] : ['俯', '转', '侧'])

export default function installPosekit(game: GameImpl): void {
  const layer = actionLayer
  if (!layer) {
    console.warn('[posekit] 没找到招式叠加层')
    return
  }
  const s = game.player.state
  game.player.frozen = true
  s.velocity.set(0, 0, 0)
  s.speed = 0

  let work: ClipJson | null = null
  let sel = 0
  let t = 0
  let playing = false
  let speed = 1
  let loop = true
  let view = '游戏'
  const trail: THREE.Vector3[] = []

  // —— 面板 ——
  const root = document.createElement('div')
  root.className = 'lb-posekit'
  root.style.cssText =
    'position:fixed;left:8px;top:8px;bottom:8px;width:500px;overflow:auto;z-index:50;padding:8px 10px;background:rgba(240,232,212,.93);color:#222;' +
    'font:12px/1.5 ui-monospace,Menlo,monospace;border:1px solid #8a7a5a;box-shadow:0 2px 10px rgba(0,0,0,.2)'
  for (const ev of ['pointerdown', 'mousedown', 'keydown', 'keyup', 'wheel', 'contextmenu'] as const) root.addEventListener(ev, (e) => e.stopPropagation())
  document.body.appendChild(root)
  const overlay = document.createElement('canvas')
  overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:40'
  document.body.appendChild(overlay)
  const ctx2 = overlay.getContext('2d')!

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, css = '', text = ''): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag)
    if (css) e.style.cssText = css
    if (text) e.textContent = text
    return e
  }
  const btn = (text: string, fn: () => void) => {
    const b = el('button', 'font:inherit;margin:1px 2px;padding:0 6px', text)
    b.onclick = fn
    return b
  }

  const head = el('div')
  const pick = el('select', 'font:inherit')
  const timeRow = el('div', 'margin-top:4px')
  const slider = el('input', 'width:250px;vertical-align:middle') as HTMLInputElement
  slider.type = 'range'
  slider.step = '1'
  const tLabel = el('span', 'display:inline-block;width:70px;text-align:right')
  const keysRow = el('div', 'margin-top:4px')
  const keyHead = el('div', 'margin-top:4px')
  const chans = el('div', 'margin-top:4px')
  const camRow = el('div', 'margin-top:6px')
  const ioRow = el('div', 'margin-top:6px')
  const paste = el('textarea', 'width:100%;height:60px;font:11px ui-monospace,Menlo,monospace;display:none') as HTMLTextAreaElement
  const status = el('div', 'margin-top:4px;color:#7a1d12;white-space:pre-wrap')
  root.append(el('div', 'font-weight:bold', '摆姿势 posekit'), head, timeRow, keysRow, keyHead, chans, camRow, ioRow, paste, status)

  head.append('招 ', pick, btn('重读', () => void reload()), btn('草稿', loadDraft))
  pick.onchange = () => load(pick.value)
  const playBtn = btn('▶', () => setPlay(!playing))
  const speedSel = el('select', 'font:inherit')
  for (const k of [1, 0.5, 0.25, 0.1]) speedSel.append(new Option(`×${k}`, String(k)))
  speedSel.onchange = () => (speed = Number(speedSel.value))
  const loopBox = el('input') as HTMLInputElement
  loopBox.type = 'checkbox'
  loopBox.checked = true
  loopBox.onchange = () => (loop = loopBox.checked)
  timeRow.append(slider, tLabel, el('br'), playBtn, speedSel, ' 循环', loopBox)
  slider.oninput = () => {
    setPlay(false)
    setTime(Number(slider.value))
  }
  for (const name of Object.keys(VIEWS)) camRow.append(btn(name, () => setView(name)))
  camRow.append(btn('跟随', () => setView('')))
  ioRow.append(
    btn('存', () => void save()),
    btn('复制', () => void copy()),
    btn('贴…', () => {
      if (paste.style.display === 'none') {
        paste.style.display = 'block'
        paste.value = ''
        paste.focus()
      } else {
        const err = loadJson(paste.value)
        say(err ? `贴不进来：${err}` : '贴好了')
        if (!err) paste.style.display = 'none'
      }
    }),
    btn('新建', () => {
      const id = prompt('新 clip 的名字（招的 id）', work ? work.id + '.copy' : 'new')
      if (!id || !work) return
      loadJson(JSON.stringify({ ...work, id }))
    }),
  )

  const say = (msg: string): void => {
    status.textContent = msg
  }

  // —— 数据 ——
  function load(id: string): string | null {
    const c = clips.get(id)
    if (!c) return `没有 ${id}`
    work = JSON.parse(JSON.stringify(c.json)) as ClipJson
    work.keys.sort((a, b) => a.t - b.t)
    sel = 0
    trail.length = 0
    refresh()
    setTime(0)
    return null
  }

  function loadJson(text: string): string | null {
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch (err) {
      return String(err)
    }
    const err = clips.set(j)
    if (err) return err
    fillPick()
    return load((j as ClipJson).id)
  }

  async function reload(): Promise<void> {
    if (!work) return
    const err = await clips.reload(work.id)
    say(err ? `重读失败：${err}` : `从磁盘重读了 ${work.id}`)
    if (!err) load(work.id)
  }

  function loadDraft(): void {
    if (!work) return
    const d = localStorage.getItem(`liubai.posekit.${work.id}`)
    if (!d) {
      say('没有草稿')
      return
    }
    const err = loadJson(d)
    say(err ? `草稿坏了：${err}` : '载入了草稿')
  }

  /** 改了 work：换进库里（游戏里立刻生效） */
  function commit(): void {
    if (!work) return
    work.keys.sort((a, b) => a.t - b.t)
    const err = clips.set(work)
    if (err) say(`不对：${err}`)
  }

  function keyLine(k: object): string {
    const val = (v: unknown): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v))
    return `{${Object.entries(k)
      .map(([n, v]) => `${JSON.stringify(n)}: ${val(v)}`)
      .join(', ')}}`
  }

  function text(): string {
    if (!work) return ''
    // 一帧一行，好读好比；逗号、冒号后面空一格，和 clips/*.json 里的写法一样（存回去只有改过的那几行有差）
    const keys = work.keys.map((k) => '    ' + keyLine(k)).join(',\n')
    const { keys: _k, ...rest } = work
    const headJson = JSON.stringify(rest, null, 2).replace(/\n}$/, '')
    return `${headJson},\n  "keys": [\n${keys}\n  ]\n}\n`
  }

  async function save(download = true): Promise<string> {
    if (!work) return ''
    commit()
    const out = text()
    localStorage.setItem(`liubai.posekit.${work.id}`, out)
    if (!download) return out
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([out], { type: 'application/json' }))
    a.download = `${work.id}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    try {
      await navigator.clipboard.writeText(out)
    } catch {
      // 没有剪贴板权限也没关系：文件已经下载、草稿已经存了
    }
    say(`存了 ${work.id}.json（下载 + 草稿 + 已换进游戏）`)
    return out
  }

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text())
      say('复制了')
    } catch (err) {
      say(`复制不了：${err}`)
    }
  }

  // —— 时间 ——
  const total = () => (work ? Math.max(...work.keys.map((k) => k.t), 1) : 1)

  function setTime(v: number): void {
    t = Math.max(0, Math.min(total(), v))
    slider.value = String(Math.round(t))
    tLabel.textContent = `${t.toFixed(0)} ms`
    if (work) layer!.preview = { id: work.id, t }
  }

  function setPlay(on: boolean): void {
    playing = on
    playBtn.textContent = on ? '❚❚' : '▶'
    if (on && t >= total()) setTime(0)
    if (on) trail.length = 0
  }

  function setView(name: string): void {
    view = name
    if (!name) game.player.rig.override(null)
  }

  // —— 帧与通道 ——
  function refresh(): void {
    fillPick()
    if (!work) return
    slider.max = String(total())
    keysRow.replaceChildren('帧 ')
    work.keys.forEach((k, i) => {
      const b = btn(String(k.t), () => {
        sel = i
        setPlay(false)
        setTime(k.t)
        refresh()
      })
      if (i === sel) b.style.fontWeight = 'bold'
      keysRow.append(b)
    })
    keysRow.append(
      btn('+帧', () => {
        addKey(Math.round(t))
        refresh()
      }),
      btn('−帧', () => {
        delKey(sel)
        refresh()
      }),
    )
    const m = work.marks
    if (m) keysRow.append(el('span', 'color:#666', ` 三段 ${m.join(' / ')}`))
    const k = work.keys[sel]
    keyHead.replaceChildren()
    chans.replaceChildren()
    if (!k) return
    const tIn = num(k.t, 1, (v) => {
      k.t = Math.max(0, Math.round(v))
      commit()
      sel = work!.keys.indexOf(k)
      refresh()
    })
    const easeSel = el('select', 'font:inherit')
    for (const e of EASES) easeSel.append(new Option(e, e))
    easeSel.value = k.ease ?? 'io'
    easeSel.onchange = () => {
      k.ease = easeSel.value as Ease
      commit()
    }
    const note = el('input', 'font:inherit;width:150px') as HTMLInputElement
    note.value = k.note ?? ''
    note.onchange = () => {
      k.note = note.value || undefined
    }
    keyHead.append('t ', tIn, ' 缓动 ', easeSel, ' 注 ', note)
    for (const chn of CHANNEL_NAMES) {
      const row = el('div', 'white-space:nowrap')
      const has = Array.isArray(k[chn])
      const box = el('input') as HTMLInputElement
      box.type = 'checkbox'
      box.checked = has
      box.title = '这一帧写不写这个通道'
      box.onchange = () => {
        if (box.checked) {
          // 按此刻的样子补上
          const c = clips.get(work!.id)
          const v = new Array(CHANNELS[chn]).fill(0)
          if (!c?.sample(chn, k.t, v)) v.fill(0)
          k[chn] = v.map((x) => +x.toFixed(3))
        } else delete k[chn]
        commit()
        refresh()
      }
      row.append(box, el('span', 'display:inline-block;width:58px', chn))
      if (has) {
        const vals = k[chn] as number[]
        const names = COMP[chn] ?? (CHANNELS[chn] === 3 ? label3(chn) : [''])
        vals.forEach((v, j) => {
          row.append(
            el('span', 'color:#777', names[j] ?? ''),
            num(v, 0.01, (nv) => {
              vals[j] = +nv.toFixed(4)
              commit()
            }),
          )
        })
      }
      chans.append(row)
    }
  }

  function num(v: number, step: number, set: (v: number) => void): HTMLInputElement {
    const i = el('input', 'font:inherit;width:52px;margin:0 2px') as HTMLInputElement
    i.type = 'number'
    i.step = String(step)
    i.value = String(v)
    i.onchange = () => {
      const x = Number(i.value)
      if (Number.isFinite(x)) set(x)
    }
    i.onwheel = (e) => {
      e.preventDefault()
      const d = (e.deltaY < 0 ? 1 : -1) * step * (e.shiftKey ? 0.1 : 1)
      const x = +(Number(i.value) + d).toFixed(4)
      i.value = String(x)
      set(x)
    }
    return i
  }

  function fillPick(): void {
    const ids = clips.ids()
    if (pick.options.length !== ids.length) {
      pick.replaceChildren(...ids.map((id) => new Option(id, id)))
    }
    if (work) pick.value = work.id
  }

  function addKey(at: number): number {
    if (!work) return -1
    const c = clips.get(work.id)
    const k: ClipKey = { t: at, ease: 'io' }
    // 按此刻的样子补齐这份 clip 用到的通道
    for (const chn of CHANNEL_NAMES) {
      if (!c?.has(chn)) continue
      const v = new Array(CHANNELS[chn]).fill(0)
      c.sample(chn, at, v)
      k[chn] = v.map((x) => +x.toFixed(3))
    }
    work.keys.push(k)
    commit()
    sel = work.keys.indexOf(k)
    return sel
  }

  function delKey(i: number): void {
    if (!work || work.keys.length <= 1 || !work.keys[i]) return
    work.keys.splice(i, 1)
    sel = Math.max(0, Math.min(sel, work.keys.length - 1))
    commit()
  }

  // —— 每帧：推进、机位、画判定弧与笔尖的路 ——
  const _p = new THREE.Vector3()
  const _m = new THREE.Matrix4()
  const _c = new THREE.Vector3()
  let lastNow = performance.now()
  const tick = () => {
    const now = performance.now()
    const dt = Math.min(0.1, (now - lastNow) / 1000)
    lastNow = now
    if (work && playing) {
      let nt = t + dt * 1000 * speed
      if (nt > total()) {
        if (loop) {
          nt = 0
          trail.length = 0
        } else {
          nt = total()
          setPlay(false)
        }
      }
      setTime(nt)
    }
    if (view) {
      const [az, elv, dist, lookY, fov] = VIEWS[view]
      const yaw = s.yaw + az
      const cp = Math.cos(elv)
      _c.set(s.position.x, s.position.y + lookY, s.position.z)
      _p.set(_c.x + Math.sin(yaw) * cp * dist, _c.y + Math.sin(elv) * dist, _c.z + Math.cos(yaw) * cp * dist)
      game.player.rig.override({ pos: _p.clone(), target: _c.clone(), fov })
    }
    draw()
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  function project(p: THREE.Vector3): [number, number] | null {
    _p.copy(p).project(game.camera)
    if (_p.z > 1) return null
    return [((_p.x + 1) / 2) * overlay.width, ((1 - _p.y) / 2) * overlay.height]
  }

  function draw(): void {
    const w = window.innerWidth
    const h = window.innerHeight
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w
      overlay.height = h
    }
    ctx2.clearRect(0, 0, w, h)
    if (!work) return
    // 笔尖
    game.player.joint(J.HAND_R, _m)
    const tip = layer!.weapon.tipLocal(new THREE.Vector3())
    tip.applyMatrix4(_m)
    if (playing) {
      trail.push(tip)
      if (trail.length > 90) trail.shift()
    }
    ctx2.strokeStyle = 'rgba(20,16,12,.75)'
    ctx2.lineWidth = 1.5
    ctx2.beginPath()
    let first = true
    for (const p of trail) {
      const q = project(p)
      if (!q) continue
      if (first) ctx2.moveTo(q[0], q[1])
      else ctx2.lineTo(q[0], q[1])
      first = false
    }
    ctx2.stroke()
    // 判定弧
    const mv = game.combat?.moves[work.id]
    const arc = mv?.arc
    if (arc && Math.abs(arc.to - arc.from) < Math.PI * 1.99) {
      ctx2.setLineDash([5, 4])
      ctx2.strokeStyle = 'rgba(122,29,18,.8)'
      ctx2.beginPath()
      first = true
      for (let i = 0; i <= 24; i++) {
        const u = i / 24
        const a = s.yaw + arc.from + (arc.to - arc.from) * u
        _c.set(s.position.x - Math.sin(a) * arc.radius, s.position.y + arc.y0 + (arc.y1 - arc.y0) * u, s.position.z - Math.cos(a) * arc.radius)
        const q = project(_c)
        if (!q) continue
        if (first) ctx2.moveTo(q[0], q[1])
        else ctx2.lineTo(q[0], q[1])
        first = false
      }
      ctx2.stroke()
      ctx2.setLineDash([])
    }
  }

  // —— 测试接口 ——
  debugExt('posekit', {
    load: (id: string) => load(id),
    get: () => (work ? JSON.parse(JSON.stringify(work)) : null),
    text: () => text(),
    time: (v: number) => setTime(v),
    play: (on = true) => setPlay(on),
    key: (i: number) => {
      sel = i
      refresh()
      return work?.keys[i] ?? null
    },
    set: (i: number, chn: Channel, v: number[]) => {
      const k = work?.keys[i]
      if (!k) return false
      k[chn] = v
      commit()
      refresh()
      return true
    },
    addKey: (at: number) => {
      const i = addKey(at)
      refresh()
      return i
    },
    delKey: (i: number) => {
      delKey(i)
      refresh()
    },
    /** 测试里传 false：不下载（只存草稿、换进游戏、返回文本） */
    save: (download = true) => save(download),
    paste: (json: string) => loadJson(json),
    /** 从磁盘重读当前这份；返回错误或 null */
    reload: async () => {
      if (!work) return 'no clip'
      const err = await clips.reload(work.id)
      if (!err) load(work.id)
      return err
    },
    view: (name: string) => setView(name),
    close: () => {
      layer!.preview = null
      game.player.rig.override(null)
      root.remove()
      overlay.remove()
    },
  })

  fillPick()
  const ids = clips.ids()
  if (ids.length) load(ids.includes('dian') ? 'dian' : ids[0])
  setView('游戏')
}
