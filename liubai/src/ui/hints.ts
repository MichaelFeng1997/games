// 不设教程：某件事第一次可以做的时候，画面左下角轻轻提一句；做了，它就淡去。
// 每条只教一次（记在存档里）；还没教就已经会了的，也就不教了。
// 按键随设备显示（键鼠 / 手柄）。

import * as THREE from 'three'
import type { Game, PlayerState } from '../core/types'
import { HintLine } from './cards'

export type HintId =
  | 'move'
  | 'jump'
  | 'sprint'
  | 'climb'
  | 'letgo'
  | 'leap'
  | 'glide'
  | 'closeUmb'
  | 'swim'
  | 'map'
  // 战斗（第一次用得上的时候提一句）
  | 'attack'
  | 'lock'
  | 'heavy'
  | 'guard'
  | 'dodge'
  | 'dianhua'
  // 版的对策（扇）、坠（两样不教的话，晒画场就成了一道坎）
  | 'fan'
  | 'plunge'

export type KeyName = 'move' | 'look' | 'jump' | 'sprint' | 'drop' | 'interact' | 'map' | 'pause' | 'attack' | 'heavy' | 'guard' | 'lock'

const KEYS: Record<'keyboard' | 'gamepad', Record<KeyName, string>> = {
  keyboard: { move: 'W A S D', look: '鼠标', jump: '空格', sprint: 'Shift', drop: 'C', interact: 'E', map: 'M', pause: 'Esc', attack: '左键', heavy: 'Q', guard: '右键', lock: 'R' },
  gamepad: { move: '左摇杆', look: '右摇杆', jump: 'A', sprint: 'LT', drop: 'B', interact: 'X', map: 'Y', pause: '≡', attack: 'RB', heavy: 'RT', guard: 'LB', lock: 'R3' },
}

/** 提示的措辞。{jump} 之类会换成当前设备的按键 */
export const HINT_TEXT: Record<HintId, string> = {
  move: '{move}行走　{look}环顾',
  jump: '{jump}跳',
  sprint: '按住{sprint}疾行，只是费气',
  climb: '迎着岩壁走，就能攀上去',
  letgo: '{drop}松手',
  leap: '攀着时按{jump}，向上一纵',
  glide: '半空中再按{jump}：撑伞',
  closeUmb: '{drop}收伞',
  swim: '水里也费气。气尽之前，上岸。',
  map: '{map}展卷',
  attack: '{attack}落笔',
  lock: '{lock}盯住一只，再按一下放开',
  heavy: '按住{heavy}，蓄一笔重的',
  guard: '单线来的，{guard}撑伞接住',
  dodge: '双钩来的接不住，{drop}让开',
  dianhua: '褪成炭稿的，{attack}再落一笔',
  fan: '正面落笔会滑开。{guard}轻点一下，扇翻它',
  plunge: '从高处跳下，半空里{attack}，一笔坠下去',
}

/** 战斗的提示：只在打着的时候提（仗打完了还排着、还没用上的，收起来，下次遇到再提） */
const COMBAT_HINTS: ReadonlySet<HintId> = new Set<HintId>(['attack', 'lock', 'heavy', 'guard', 'dodge', 'dianhua', 'fan', 'plunge'])

/** 每条最多停留多久 */
const TIMEOUT: Partial<Record<HintId, number>> = { swim: 7, map: 12, move: 14, attack: 8, lock: 9, heavy: 9, guard: 6, dodge: 6, dianhua: 5, fan: 8, plunge: 7 }

export function keyLabel(g: Game, k: KeyName): string {
  return KEYS[g.input.device][k]
}

export function keyHtml(g: Game, k: KeyName): string {
  return `<span class="lb-key">〔${KEYS[g.input.device][k]}〕</span>`
}

export class Hints {
  private g: Game
  private line: HintLine
  private learned = new Set<HintId>()
  private shows = new Map<HintId, number>()
  private queue: HintId[] = []
  private active: HintId | null = null
  private activeT = 0
  private learnedAt = -1
  private device = ''
  /** 情境计数 */
  private walked = 0
  private walkSinceJump = 0
  private walkStreak = 0
  private sprintT = 0
  private pushT = 0
  private probeT = 0
  private lastPos = new THREE.Vector3()
  private ray = new THREE.Ray()
  private started = false
  private startT = 0

  constructor(g: Game, parent: HTMLElement) {
    this.g = g
    this.line = new HintLine(parent)
    const ev = g.events
    ev.on('player:jump', () => this.learn('jump'))
    ev.on('climb:grab', () => this.learn('climb'))
    ev.on('climb:leap', () => this.learn('leap'))
    ev.on('glide:open', () => this.learn('glide'))
    ev.on('glide:close', () => this.learn('closeUmb'))
    ev.on('water:exit', () => this.learn('swim'))
    ev.on('ui:map', (e) => e.open && this.learn('map'))
    ev.on('player:state', (e) => {
      if (e.from === 'climb' && e.to === 'air') this.learn('letgo')
    })
    ev.on('game:start', () => {
      this.started = true
      this.startT = 0
    })
    // 战斗：开打先教落笔；看见单线教接，看见双钩教让；打散一只教点化；落了几笔以后教重笔、锁定
    // 开打时“落笔”插到最前，正在显示的走路提示（跳、疾行……）先收起来（不算教过）。
    // 原来排在“跳”“疾行”后面，开打 14 秒才出来
    ev.on('combat:engage', () => {
      if (this.learned.has('attack')) return
      if (this.active && !COMBAT_HINTS.has(this.active)) this.suspend()
      this.queue = ['attack' as HintId, ...this.queue.filter((q) => q !== 'attack')]
    })
    ev.on('combat:swing', (e) => {
      if (e.who !== 'player') return
      this.learn('attack')
      if (e.move.startsWith('heavy')) this.learn('heavy')
      else if (++this.swings >= 6) this.request('heavy')
      if (this.swings >= 3) this.request('lock')
    })
    ev.on('combat:telegraph', (e) => {
      if (!this.learned.has('attack') || e.owner === 'player') return
      if (e.kind === 'line') this.request('guard')
      else if (e.kind === 'double') this.request('dodge')
    })
    // 主角的笔第一次在版的正面滑开：教扇；扇过、坠过就算会了
    ev.on('combat:hit', (e) => {
      if (e.attacker === 'player' && e.outcome === 'slid') this.request('fan')
      if (e.attacker === 'player' && e.move === 'fan' && e.outcome === 'hit') this.learn('fan')
    })
    ev.on('combat:plunge', () => this.learn('plunge'))
    ev.on('combat:guard', () => this.learn('guard'))
    ev.on('combat:parry', () => this.learn('guard'))
    ev.on('combat:dodge', () => this.learn('dodge'))
    ev.on('enemy:break', () => this.request('dianhua'))
    ev.on('enemy:resolve', (e) => e.how === 'dianhua' && this.learn('dianhua'))
  }

  /** 主角出了几笔（教重笔、锁定用） */
  private swings = 0

  /** 从存档读回已经会了的 */
  load(ids: readonly string[] | undefined): void {
    for (const id of ids ?? []) if (id in HINT_TEXT) this.learned.add(id as HintId)
  }

  private persist(): void {
    const save = this.g.save.data
    // 别的模块（孤舟、濠梁……）也往 save.hints 里记自己的提示；这里只补上自己学会的，不抹掉别人的
    const all = new Set<string>(save.hints ?? [])
    for (const id of this.learned) all.add(id)
    save.hints = [...all]
  }

  request(id: HintId): void {
    if (this.learned.has(id) || this.active === id || this.queue.includes(id)) return
    this.queue.push(id)
  }

  learn(id: HintId): void {
    this.queue = this.queue.filter((q) => q !== id)
    if (!this.learned.has(id)) {
      this.learned.add(id)
      this.persist()
    }
    if (this.active === id && this.learnedAt < 0) this.learnedAt = this.activeT
  }

  has(id: HintId): boolean {
    return this.learned.has(id)
  }

  private html(id: HintId): string {
    return HINT_TEXT[id].replace(/\{(\w+)\}/g, (_, k: string) => keyHtml(this.g, k as KeyName))
  }

  /** allow = 可以显示（不在过场、没暂停、开了界面） */
  update(dt: number, allow: boolean): void {
    const g = this.g
    const s = g.player?.state
    if (s && this.started) this.watch(dt, s)

    if (this.active) {
      this.activeT += dt
      if (g.input.device !== this.device) {
        this.device = g.input.device
        this.line.show(this.html(this.active))
      }
      const timeout = TIMEOUT[this.active] ?? 10
      // 做到了：至少让人看清一眼（0.8 秒），再淡去
      const done = this.learnedAt >= 0 && this.activeT > Math.max(0.8, this.learnedAt + 0.5)
      if (done || this.activeT > timeout) {
        // 显示够了就算教过了
        this.learn(this.active)
        this.active = null
        this.line.hide()
      } else if (this.stale(this.active, s)) {
        // 情境过去了还没做：收起来，下次再遇到时再提一次
        const id = this.active
        this.shows.set(id, (this.shows.get(id) ?? 0) + 1)
        if ((this.shows.get(id) ?? 0) >= 2) this.learn(id)
        this.active = null
        this.line.hide()
      }
    } else if (allow && this.queue.length && this.line.shown <= 0) {
      // 仗打完了：还排着的战斗提示丢掉（不然走在路上忽然冒出一句“单线来的……”）；下次打起来遇到了再提
      if (!g.combat?.engaged && this.queue.some((q) => COMBAT_HINTS.has(q))) this.queue = this.queue.filter((q) => !COMBAT_HINTS.has(q))
      // 打着的时候先出战斗的提示，走路的那几条等仗打完
      const fight = !!g.combat?.engaged
      const k = fight ? this.queue.findIndex((q) => COMBAT_HINTS.has(q)) : 0
      if (this.queue.length && k >= 0) {
        this.active = this.queue.splice(k, 1)[0]
        this.activeT = 0
        this.learnedAt = -1
        this.device = g.input.device
        this.line.show(this.html(this.active))
      }
    }
    this.line.update(dt, allow)
  }

  /** 情境已经过去（例如从空中落了地），这条提示就收起来 */
  private stale(id: HintId, s: PlayerState | undefined): boolean {
    if (!s || this.activeT < 2.5) return false
    if (id === 'glide') return s.move !== 'air'
    if (id === 'closeUmb') return s.move !== 'glide'
    if (id === 'letgo' || id === 'leap') return s.move !== 'climb'
    if (id === 'climb') return s.move === 'air' || s.move === 'swim'
    // 战斗的提示：仗打完了还没用上，收起来
    if (COMBAT_HINTS.has(id)) return !this.g.combat?.engaged
    return false
  }

  /** 盯着主角，看什么时候“第一次可以做这件事” */
  private watch(dt: number, s: PlayerState): void {
    if (!s.control) {
      this.lastPos.copy(s.position)
      return
    }
    this.startT += dt
    const step = Math.min(3, this.lastPos.distanceTo(s.position))
    this.lastPos.copy(s.position)
    const m = s.move
    if (m === 'ground') {
      this.walked += step
      this.walkSinceJump += step
    }
    if (this.startT > 1.5) this.request('move')
    if (this.walked > 9) this.learn('move')

    // 跳：会走了，又走了一段（打着的时候不提跳、疾行）
    const fight = !!this.g.combat?.engaged
    if (this.learned.has('move') && this.walkSinceJump > 30 && !fight) this.request('jump')

    // 疾行：连着走了一会儿
    this.walkStreak = m === 'ground' && s.speed > 3 ? this.walkStreak + dt : 0
    if (this.learned.has('move') && this.walkStreak > 7 && !fight) this.request('sprint')
    this.sprintT = s.sprinting ? this.sprintT + dt : 0
    if (this.sprintT > 0.6) this.learn('sprint')

    // 攀：迎面撞上一堵陡的
    this.probeT -= dt
    if ((m === 'ground' || m === 'slide') && s.wish.lengthSq() > 0.25 && !s.exhausted) {
      if (this.probeT <= 0) {
        this.probeT = 0.1
        const wall = m === 'slide' || this.wallAhead(s)
        this.pushT = wall && s.speed < 2.2 ? this.pushT + 0.1 : 0
        if (this.pushT > 0.3) this.request('climb')
      }
    } else this.pushT = 0

    if (m === 'climb' && s.stateTime > 2.6) this.request('letgo')
    if (m === 'climb' && this.learned.has('letgo') && s.stateTime > 3.2) this.request('leap')

    // 伞：第一次高高地落下去
    if (m === 'air' && s.airTime > 0.35 && s.velocity.y < -2.5) {
      const h = s.position.y - this.g.world.heightAt(s.position.x, s.position.z)
      if (h > 6) this.request('glide')
    }
    if (m === 'glide' && s.stateTime > 3.5) this.request('closeUmb')
    if (m === 'swim' && s.stateTime > 0.8) this.request('swim')
    // 锁上了就算会了
    if (this.g.combat?.lock) this.learn('lock')
    // 坠：和圭角打着、人站在高处（晒架顶、墙头，比地形高两米以上）或从那里落下
    if (fight && this.learned.has('attack') && (m === 'air' || m === 'ground') && !this.learned.has('plunge')) {
      const p = s.position
      const h = p.y - this.g.world.heightAt(p.x, p.z)
      if (h > 2 && (m === 'ground' || s.velocity.y < 0)) {
        const crane = this.g.combat?.list.some((c) => c.kind === 'guijiao' && Math.hypot(c.pos.x - p.x, c.pos.z - p.z) < 16)
        if (crane) this.request('plunge')
      }
    }
  }

  private wallAhead(s: PlayerState): boolean {
    const bvh = this.g.world.collider
    if (!bvh) return false
    const w = s.wish
    const l = Math.hypot(w.x, w.z)
    if (l < 1e-3) return false
    this.ray.origin.set(s.position.x, s.position.y + 0.9, s.position.z)
    this.ray.direction.set(w.x / l, 0, w.z / l)
    const hit = bvh.raycastFirst(this.ray, THREE.DoubleSide, 0, 1.25) as { face?: { normal: THREE.Vector3 } } | null
    if (!hit || !hit.face) return false
    return Math.abs(hit.face.normal.y) < 0.55
  }

  /** 过场开始时：正在显示的先收起来（不算教过，之后还会再提） */
  suspend(): void {
    if (this.active && this.learnedAt < 0 && !this.learned.has(this.active)) this.queue.unshift(this.active)
    this.active = null
    this.line.hide()
  }
}
