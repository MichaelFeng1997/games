// 合成的总入口：一份“规格”（纯数据，可以 JSON 化、可以传进 Worker）→ 一段采样。
// 规格的 JSON 字符串同时就是缓冲的缓存键。

import { renderBell, renderChime, renderDrum, renderQing, type BellSpec, type ChimeSpec, type DrumSpec, type QingSpec } from './bells'
import { renderBird, type BirdSpec } from './birds'
import { renderBoatFx, type BoatFxSpec } from './boatfx'
import { renderCombat, type CombatSpec } from './combat'
import { renderFoley, renderGrind, type FoleySpec, type GrindSpec } from './foley'
import { renderGuqin, type GuqinSpec } from './guqin'
import { renderIr, type IrSpec } from './ir'
import { renderLoop, type LoopSpec } from './loops'
import { renderPad, type PadSpec } from './pad'
import { renderPipa, type PipaSpec } from './pipa'
import { renderXiao, type XiaoSpec } from './xiao'

export type Spec =
  | GuqinSpec
  | XiaoSpec
  | PipaSpec
  | ChimeSpec
  | BellSpec
  | DrumSpec
  | BirdSpec
  | FoleySpec
  | GrindSpec
  | LoopSpec
  | PadSpec
  | IrSpec
  | BoatFxSpec
  | QingSpec
  | CombatSpec

export type { BellSpec, BirdSpec, ChimeSpec, CombatSpec, DrumSpec, FoleySpec, GrindSpec, GuqinSpec, IrSpec, LoopSpec, PadSpec, PipaSpec, QingSpec, XiaoSpec }

/** 这份规格应当以什么采样率渲染（控制信号用低采样率） */
export function specRate(spec: Spec, contextRate: number): number {
  return spec.kind === 'loop' && spec.rate ? spec.rate : contextRate
}

export function specKey(spec: Spec): string {
  return JSON.stringify(spec)
}

/** 渲染一份规格，返回各声道的采样（1 或 2 个声道）。纯函数：同样的输入给出逐位相同的输出。 */
export function renderSpec(spec: Spec, sr: number): Float32Array[] {
  switch (spec.kind) {
    case 'guqin':
      return renderGuqin(spec, sr)
    case 'xiao':
      return renderXiao(spec, sr)
    case 'pipa':
      return renderPipa(spec, sr)
    case 'chime':
      return renderChime(spec, sr)
    case 'bell':
      return renderBell(spec, sr)
    case 'drum':
      return renderDrum(spec, sr)
    case 'bird':
      return renderBird(spec, sr)
    case 'foley':
      return renderFoley(spec, sr)
    case 'grind':
      return renderGrind(spec, sr)
    case 'loop':
      return renderLoop(spec, sr)
    case 'pad':
      return renderPad(spec, sr)
    case 'ir':
      return renderIr(spec, sr)
    case 'boatfx':
      return renderBoatFx(spec, sr)
    case 'qing':
      return renderQing(spec, sr)
    case 'combat':
      return renderCombat(spec, sr)
  }
}

/** 把渲染结果装进一个 AudioBuffer。对任何 BaseAudioContext（实时的或离线的）都一样。 */
export function toAudioBuffer(ctx: BaseAudioContext, channels: Float32Array[], rate: number): AudioBuffer {
  const buf = ctx.createBuffer(channels.length, channels[0].length, rate)
  for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c] as Float32Array<ArrayBuffer>, c)
  return buf
}

/** 与上下文无关的乐器入口：规格 → AudioBuffer */
export function renderToBuffer(ctx: BaseAudioContext, spec: Spec): AudioBuffer {
  const rate = specRate(spec, ctx.sampleRate)
  return toAudioBuffer(ctx, renderSpec(spec, rate), rate)
}
