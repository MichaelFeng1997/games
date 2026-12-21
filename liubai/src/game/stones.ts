// 鸣石：石林十三根石峰，落在哪根顶上，哪根就响一声——每根是一块磬。
//
// 音高按石峰的高矮排在 F 宫五声上：最高的擎天最低（C3），湖边最矮的砥柱最高（F5）。
// 从擎天一路跳下来到湖边（擎天 → 问云 → 孤直 → 藏锋 → 砥柱）是 C3 G3 F4 A4 F5：一句往上走、落在宫音上的句子。
// 半截是裂的（一声带沙沙的嗡），小笔是小小的一块（一声“叮”）。五色配五音：那一级的颜料还没得到，就只响泛音（见 audio/sfx.ts）。
//
// 怎么算“落在顶上”：
//   · 从空中落到顶面：离开地面超过 0.4 秒（在顶上走、在外沿踩空一下又站住，都不算），
//     落点不出外沿、离顶面不到一米多（半中腰的石台不算）；
//   · 攀上来、翻上顶的那一下：轻轻一叩。
// 响的时候：石声（g.audio.play('qing', …)，响度随落下的快慢，最轻也听得见）、'stone:ring' 事件、
// 一圈从顶上往外漾开的细墨线（夜里是金线：笔触材质入夜自动换色）、这根石峰的轮廓压一下墨、顶上的苔点跳一下；气回满。
// 没有“弹对了一段旋律”之类的奖励，也不计数。

import * as THREE from 'three'
import type { Game, MoveState, System } from '../core/types'
import { FX_VERT_COMMON, fxMesh, instanced, ribbonGeometry, touch } from '../env/fx/lib'
import { pillarHit, pillarTops, type PillarTop } from '../props/pillars'
import { makeStrokeMaterial } from '../render/materials'

/** 每根石峰的音（MIDI）：F 宫五声，越高的石峰音越低 */
export const STONE_PITCH: Readonly<Record<string, number>> = {
  擎天: 48, // C3 徵
  倚剑: 50, // D3 羽
  抱月: 53, // F3 宫
  问云: 55, // G3 商
  北岫: 57, // A3 角
  听松: 60, // C4 徵
  西屏: 62, // D4 羽
  孤直: 65, // F4 宫
  望湖: 67, // G4 商
  藏锋: 69, // A4 角
  半截: 72, // C5 徵
  小笔: 74, // D5 羽
  砥柱: 77, // F5 宫
}
/** play() 的 pitch 是对 C4 的频率倍率（与 audio/sfx.ts 的约定一致） */
const REF_MIDI = 60
/** 别的音色：裂的、小的 */
const VOICE: Readonly<Record<string, string>> = { 半截: 'qing.crack', 小笔: 'qing.ting' }

/** 离地多久以上落下来才算“落” */
const MIN_AIR = 0.4
/** 最轻也有这么响（乘气流慢慢落上去的时候），翻上来的那一下更轻 */
const MIN_VOL = 0.45
const MANTLE_VOL = 0.32
/** 走到离石峰这么近（水平，米）就把石声备好 */
const PREWARM_R = 150
/** 墨圈：最多同时几圈、一圈多久、漾到多远 */
const RINGS = 12
const RING_LIFE = 2.8
const RING_MAX = 25

export interface StoneCrown {
  top: PillarTop
  midi: number
  /** 对 C4 的频率倍率 */
  pitch: number
  voice: string
}

export default function createStones(g: Game): System {
  let crowns: StoneCrown[] = []
  /** 最近一次 player:land：在哪一步、多快 */
  let landStep = -1
  let landSpeed = 0
  let step = 0
  let lastRing = -1e9
  let lastIdx = -1
  const lastAt = new Map<number, number>()
  let prewarmT = 0
  let ring: Ring | null = null

  /** p 落在哪个顶上（没有为 null） */
  const crownAt = (p: THREE.Vector3): StoneCrown | null => {
    for (const c of crowns) {
      const t = c.top
      const dy = p.y - t.top.y
      if (dy < -1.3 || dy > 1.2) continue
      // 截面不是正圆（有凸有凹、有劈面）：外沿半径只是个名义值，凸出去的那几处要宽一些。
      // 顶面这个高度上、离轴这么近，站得住的只有这块顶
      if (Math.hypot(p.x - t.top.x, p.z - t.top.z) < t.crownR * 1.35 + 0.3) return c
    }
    return null
  }

  const ringIt = (c: StoneCrown, volume: number, soft: boolean) => {
    const now = g.time
    if (now - (lastAt.get(c.top.index) ?? -1e9) < 0.3) return
    lastAt.set(c.top.index, now)
    g.audio.play(c.voice, { pos: c.top.top, pitch: c.pitch, volume })
    g.events.emit('stone:ring', { id: c.top.id, pitch: c.pitch })
    // 气回满：踏顶比的是准，不是气长
    g.player.addStaminaMax(0)
    lastRing = now
    lastIdx = c.top.index
    ring?.spawn(c, now, soft ? 0.55 : 0.55 + 0.45 * volume)
  }

  return {
    name: 'stones',
    init() {
      crowns = pillarTops().map((top) => {
        const midi = STONE_PITCH[top.name] ?? REF_MIDI
        return { top, midi, pitch: Math.pow(2, (midi - REF_MIDI) / 12), voice: VOICE[top.name] ?? 'qing' }
      })
      if (!crowns.length) return
      ring = new Ring(g)
      g.events.on('player:land', (e) => {
        landStep = step
        landSpeed = Number.isFinite(e.speed) ? e.speed : 0
      })
      g.events.on('player:state', (e) => {
        const s = g.player.state
        const to: MoveState = e.to
        if (to !== 'ground' && to !== 'slide') return
        if (e.from === 'mantle') {
          const c = crownAt(s.position)
          if (c) ringIt(c, MANTLE_VOL, true)
          return
        }
        if (e.from !== 'air' && e.from !== 'glide') return
        // airTime 在这一步结束时才清零：状态切换的这一刻还是这一跳在空中的时长
        if (s.airTime < MIN_AIR) return
        const c = crownAt(s.position)
        if (!c) return
        const v = landStep === step ? landSpeed : 0
        ringIt(c, MIN_VOL + (1 - MIN_VOL) * THREE.MathUtils.smoothstep(v, 2, 14), false)
      })
    },
    fixedUpdate() {
      step++
    },
    update(dt) {
      if (!crowns.length) return
      // 被敲的那根：脉冲三秒
      const since = g.time - lastRing
      if (lastIdx >= 0 && since < 3) pillarHit(lastIdx, 1, since)
      else pillarHit(-1, 0, 0)
      // 走近石林：把十三块石头的声音备好（缓冲是临时的，久了会被挤掉，所以隔一会儿再备一次）
      prewarmT -= dt
      if (prewarmT <= 0) {
        prewarmT = 2
        const p = g.player.state.position
        if (crowns.some((c) => Math.hypot(p.x - c.top.top.x, p.z - c.top.top.z) < PREWARM_R)) {
          for (const c of crowns) g.audio.play(c.voice, { pitch: c.pitch, volume: 0 })
        }
      }
    },
  }
}

/**
 * 墨圈：敲一下，石峰四周的空气里漾开两道细墨线——像一滴墨落进水里的波纹，只是画在空中：
 * 先快后慢地往外走，一边走一边往下沉（声音落进石林），越走越细、越枯，断成几段，最后散成几丝飞白。
 * 每一道都是手画的：不是正圆，起笔重、收笔轻，粗细随笔势变，不封口。笔画面朝镜头（斜着看也一样细）。
 * 第二道在第一道后面一点、小一些、淡一些。一个实例化的带子网格，一次绘制；新的顶掉最老的。
 */
class Ring {
  private aR: THREE.InstancedBufferAttribute
  private aR2: THREE.InstancedBufferAttribute
  private next = 0
  private seed = 0.37

  constructor(g: Game) {
    const { geo, data } = instanced(ribbonGeometry(200), RINGS, { aR: 4, aR2: 4 })
    this.aR = data.aR
    this.aR2 = data.aR2
    const a = data.aR.array as Float32Array
    for (let i = 0; i < RINGS; i++) a.set([0, -1e4, 0, -100], i * 4)
    const mat = makeStrokeMaterial({
      name: 'fx-stone-ring',
      vertex: /* glsl */ `
attribute vec4 aR;
attribute vec4 aR2;
out vec4 vRing;
out vec2 vRing2;
${FX_VERT_COMMON}
const float LIFE = ${RING_LIFE.toFixed(2)};
void vertWorld(inout vec3 wp, inout vec3 wn) {
  float age = uTime - aR.w;
  float life = age / LIFE;
  if (life < 0.0 || life > 1.0) {
    wp = vec3(0.0, -1.0e5, 0.0);
    vRing = vec4(0.0);
    vRing2 = vec2(2.0, 0.0);
    return;
  }
  float u = position.x;
  float seed = aR2.z;
  // 漾开：先快后慢，到头几乎停住
  float k = 1.5;
  float grow = (1.0 - exp(-age * k)) / (1.0 - exp(-LIFE * k));
  float R = mix(aR2.x, aR2.y, grow);
  // 一笔转不满一圈，留一个口；起笔的方向随种子
  float span = 6.2831853 * (0.88 - 0.06 * fract(seed * 5.3));
  float th = seed * 6.2831853 + u * span;
  // 手画的圈：半径有起伏，整圈略扁、略歪
  float wob = 1.0 + 0.045 * sin(th * 2.0 + seed * 9.0) + 0.02 * sin(th * 5.0 + seed * 3.0) + 0.01 * sin(th * 11.0 + seed * 17.0);
  // 一边走一边往下沉：从顶上看下去、从下面看上去，都是一个圈（不会平平地缩成一道横线）
  float sink = (R - aR2.x) * 0.3;
  vec3 c = aR.xyz + vec3(cos(th) * R * wob, -sink + 0.15 * sin(th * 3.0 + seed * 5.0) * grow, sin(th) * R * wob);
  vec3 tang = normalize(vec3(-sin(th), 0.0, cos(th)));
  vec3 toCam = normalize(cameraPosition - c);
  vec3 side = cross(tang, toCam);
  side = length(side) > 1e-3 ? normalize(side) : vec3(0.0, 1.0, 0.0);
  float dist = distance(c, cameraPosition);
  // 断：几段（长短不一），越往后断得越多；断处两头收尖
  float n = tnoise(vec2(u * 3.2 + seed * 31.0, seed * 13.0)) * 0.7 + tnoise(vec2(u * 9.0 + seed * 7.0, seed * 3.0)) * 0.3;
  float lo = 0.34 + 0.32 * life;
  float brk = smoothstep(lo, lo + 0.1, n);
  // 笔势：起笔重、收笔细，中间随笔一提一按
  float press = smoothstep(0.0, 0.04, u) * (1.0 - 0.6 * smoothstep(0.55, 1.0, u)) * (0.6 + 0.4 * tnoise(vec2(u * 6.0 + seed * 11.0, 4.0 + seed)));
  float w = 0.09 * aR2.w * (1.0 - 0.5 * life) * press;
  w = max(w, fxPx(dist) * (0.7 + 1.1 * press) * (1.0 - 0.3 * life)) * mix(0.25, 1.0, brk);
  wp = c + side * w * position.y;
  vRing = vec4(u, position.y, aR2.w, seed);
  vRing2 = vec2(life, brk);
}
`,
      fragment: /* glsl */ `
in vec4 vRing;
in vec2 vRing2;
vec4 stroke() {
  float u = vRing.x;
  float seed = vRing.w;
  float life = vRing2.x;
  if (life > 1.0) return vec4(0.0);
  // 线的两边是虚的
  float edge = 1.0 - smoothstep(0.35, 1.0, abs(vRing.y));
  // 飞白：顺着笔走的干笔丝；越往收笔越枯，圈漾得越开越枯
  float dry = texture(uBrushTex, vec2(vRing.y * 0.035 + seed * 3.1, u * 5.0 + seed)).a;
  float dryAmt = clamp(0.1 + 0.4 * smoothstep(0.4, 1.0, u) + 0.6 * life, 0.0, 1.0);
  float hair = mix(1.0, smoothstep(0.28 + 0.25 * dryAmt, 0.6 + 0.2 * dryAmt, dry), dryAmt);
  float brk = smoothstep(0.15, 0.6, vRing2.y);
  // 起笔、收笔处淡出
  float ends = smoothstep(0.0, 0.015, u) * (1.0 - smoothstep(0.92, 1.0, u));
  float fade = smoothstep(0.0, 0.04, life) * (1.0 - smoothstep(0.3, 1.0, life));
  float a = edge * hair * brk * ends * fade * mix(0.5, 0.8, vRing.z);
  return vec4(mix(INK, INK_WARM, 0.2 + 0.45 * life), a);
}
`,
    })
    g.scene.add(fxMesh(geo, mat, 'fx-stone-ring', 6))
  }

  /** 敲一下：两道圈，第二道晚一点、小一点、淡一点 */
  spawn(c: StoneCrown, time: number, strength: number): void {
    const t = c.top
    const r0 = Math.max(1.2, t.crownR * 0.6)
    const rMax = RING_MAX * (0.75 + 0.25 * strength)
    this.one(t.top, time, r0, rMax, strength)
    this.one(t.top, time + 0.22, r0 * 0.8, rMax * 0.72, strength * 0.6)
  }

  private one(p: THREE.Vector3, time: number, r0: number, rMax: number, strength: number): void {
    const i = this.next
    this.next = (this.next + 1) % RINGS
    this.seed = (this.seed + 0.618034) % 1
    ;(this.aR.array as Float32Array).set([p.x, p.y + 0.15, p.z, time], i * 4)
    ;(this.aR2.array as Float32Array).set([r0, rMax, this.seed, strength], i * 4)
    touch(this.aR, i)
    touch(this.aR2, i)
  }
}
