// 交互：世界里按 E 能做的事，都在这里登记、挑选、提示。
//
// 三件事：
//   · 登记：g.interact.add(it) 返回一个移除函数。
//   · 挑选：每帧在够得着的里面挑一件——优先级高的先，一样高时近的先——提示就是它的 label，按 E 就做它的 act()。
//     这里是 E 提示唯一的主人：别处不自己调 ui.prompt。研色也登记在这里（flow 登记，优先级 Infinity），
//     所以颜料矿点旁边不管放了什么，提示的永远是「研色」。
//     只有在能走动的时候才挑：有控制、站在地上（ground / still）、不在过场里、没有打开长卷或暂歇、没有过场在演。
//   · 小过场：g.interact.play(scene) 交给 flow 的过场播放器去演，和研色一样能按住略过、一样交还控制与镜头。
//     有过场在演时（busy）不再开新的，研色也开不了；反过来研色、开场的时候也演不了别的。
//
// 系统顺序紧跟在 'world' 后面：每帧最先挑，flow 在同一帧里读到的就是这一帧挑中的。

import * as THREE from 'three'
import type { Game, Interactable, InteractApi, System } from '../core/types'
import type { UiExt } from '../ui/index'
import type { Scene, SceneEnd, SceneRunner } from './scene'

/** 两件差不多远时，已经选中的那件占这么点便宜（米），免得提示来回跳 */
const PICK_HYSTERESIS = 0.2
/** 过场收场时镜头还被接管着：混回跟随相机用的秒数，与研色被略过时相同 */
const HANDBACK_BLEND = 1.2
/** 交还镜头时跟随相机的俯仰（与研色交还时相同） */
const HANDBACK_PITCH = -0.16

const _dir = new THREE.Vector3()

export default function createInteract(g: Game): System {
  const items: Interactable[] = []
  let picked: Interactable | null = null
  /** 现在提示上写着的字（只在变化时才去改界面） */
  let shown: string | null = null
  let runner: SceneRunner | null = null
  /** 出过错的条目只报一次 */
  const broken = new Set<string>()

  const uiExt = (): UiExt | null => {
    const u = g.ui as Partial<UiExt> | undefined
    return u && u.ext === true ? (u as UiExt) : null
  }

  const posOf = (it: Interactable): THREE.Vector3 => (typeof it.pos === 'function' ? it.pos() : it.pos)

  const report = (it: Interactable, what: string, err: unknown) => {
    if (broken.has(it.id)) return
    broken.add(it.id)
    console.error(`[interact] ${it.id} 的 ${what} 出错（之后不再重复报）`, err)
  }

  /** 现在能不能按 E 做事（不看是哪一件） */
  const canAct = (): boolean => {
    const s = g.player?.state
    if (!s || !s.control) return false
    if (s.move !== 'ground' && s.move !== 'still') return false
    if (g.paused || runner?.busy) return false
    const ui = uiExt()
    if (ui && (ui.cinematic || ui.overlayOpen || ui.title.visible)) return false
    return true
  }

  const pick = (): Interactable | null => {
    if (!canAct()) return null
    const feet = g.player.state.position
    let best: Interactable | null = null
    let bestPri = -Infinity
    let bestD = Infinity
    for (const it of items) {
      const pri = it.priority ?? 0
      if (pri < bestPri) continue
      let d: number
      try {
        d = posOf(it).distanceTo(feet)
      } catch (err) {
        report(it, 'pos', err)
        continue
      }
      if (!(d < it.radius)) continue
      if (it.when) {
        try {
          if (!it.when()) continue
        } catch (err) {
          report(it, 'when', err)
          continue
        }
      }
      const dd = it === picked ? d - PICK_HYSTERESIS : d
      if (pri > bestPri || dd < bestD) {
        best = it
        bestPri = pri
        bestD = dd
      }
    }
    return best
  }

  const setPrompt = (text: string | null) => {
    if (text === shown) return
    shown = text
    g.ui?.prompt(text)
  }

  /** 过场收场：交还控制、界面；镜头若还停在过场机位上，就转到它望的方向、混回旅人身后 */
  const handBack = () => {
    g.player.setControl(true)
    uiExt()?.setCinematic(false)
    const rig = g.player.rig
    if (rig.overriding) {
      g.camera.getWorldDirection(_dir)
      if (_dir.x * _dir.x + _dir.z * _dir.z > 1e-6) rig.yaw = Math.atan2(-_dir.x, -_dir.z)
      rig.pitch = HANDBACK_PITCH
      rig.override(null, HANDBACK_BLEND)
    }
  }

  const api: InteractApi = {
    add(it) {
      const old = items.findIndex((o) => o.id === it.id)
      if (old >= 0) {
        if (import.meta.env.DEV) console.warn(`[interact] ${it.id} 登记了两次，顶替旧的`)
        items.splice(old, 1)
      }
      items.push(it)
      broken.delete(it.id)
      return () => {
        const i = items.indexOf(it)
        if (i >= 0) items.splice(i, 1)
        if (picked === it) picked = null
      }
    },
    get picked() {
      return picked
    },
    get busy() {
      return !!runner?.busy
    },
    list() {
      return items
    },
    play(scene: Scene): Promise<SceneEnd> {
      if (!runner || runner.busy || !g.player) return Promise.resolve('refused')
      return new Promise<SceneEnd>((resolve) => {
        const started = runner!.run(scene, (how) => {
          handBack()
          resolve(how)
        })
        if (!started) {
          resolve('refused')
          return
        }
        // 开演：提示收起，人交给过场
        picked = null
        setPrompt(null)
        g.player.setControl(false)
        uiExt()?.setCinematic(true)
      })
    },
    setRunner(r) {
      runner = r
    },
  }

  return {
    name: 'interact',
    init() {
      g.interact = api
    },
    update() {
      if (!g.player) return
      picked = pick()
      if (picked && g.input.pressed('interact')) {
        const it = picked
        g.events.emit('interact:act', { id: it.id })
        try {
          it.act()
        } catch (err) {
          report(it, 'act', err)
        }
      }
    },
    lateUpdate() {
      // 提示的字放到这一帧的最后才改：按下 E 开演了的（flow 在后面才开演），这里已经看得出不该再提示
      if (picked && !canAct()) picked = null
      setPrompt(picked ? picked.label : null)
    },
  }
}
