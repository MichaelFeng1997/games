#!/usr/bin/env node
// 临时探针：渲染一份规格或一段场景，打印指标，可选写 WAV。
//   node tools/audio-probe.mjs '<spec json>' [--wav name] [--pitch midi] [--seg a,b] [--curve 秒]
//   node tools/audio-probe.mjs --mix 场景名[,场景名] [--solo amb|sfx|mus|wash] [--sr 48000] [--curve 1] [--wav]
import { parseArgs, SHOT_DIR } from './lib.mjs'
import { openLab } from './audio-page.mjs'
import { analyze, brief, writeWav, pitch, cents, mtof, rmsCurve } from './audio-lib.mjs'
import { resolve } from 'node:path'

const args = parseArgs()
const s = await openLab()
try {
  if (args.mix) {
    for (const name of String(args.mix).split(',')) {
      const r = await s.mix(name, { solo: args.solo || undefined, sr: args.sr ? Number(args.sr) : undefined, seconds: args.seconds ? Number(args.seconds) : undefined })
      const a = analyze(r.channels, r.sr)
      const i = r.info
      console.log(brief(name + (args.solo ? `[${args.solo}]` : ''), a) + `  (${i.ms.toFixed(0)}ms)`)
      console.log(`   voices≤${i.maxVoices} red ${i.maxReduction.toFixed(1)}dB created ${i.created} stolen ${i.stolen} dropped ${i.dropped} nodes ${i.staticNodes} bank ${i.bank.buffers}/${(i.bank.totalBytes / 1e6).toFixed(1)}MB fail ${i.bank.failed} bal ${a.balanceDb} corr ${a.corr}`)
      for (const c of i.cues) console.log(`   ♪ ${c.t}s ${c.kind} mode ${c.mode}: ${c.notes} 音（琴 ${c.qin} 箫 ${c.xiao} 泛 ${c.harm}）`)
      if (args.curve) console.log('   rms/' + args.curve + 's: ' + rmsCurve(r.channels, r.sr, Number(args.curve)).join(' '))
      if (args.wav) writeWav(resolve(SHOT_DIR, 'audio', `${args.wav === true ? 'probe-' + name : args.wav}.wav`), r.channels, r.sr)
    }
  }
  for (const spec of args._.map((x) => JSON.parse(x))) {
    const r = await s.raw(spec)
    const a = analyze(r.channels, r.sr)
    const name = spec.name ? `${spec.kind}:${spec.name}` : spec.kind + (spec.midi ? `:${spec.midi}${spec.art ? ':' + spec.art : ''}` : spec.species ? ':' + spec.species : '')
    console.log(brief(name, a) + `  (${r.ms.toFixed(0)}ms)`)
    if (args.pitch) {
      const seg = args.seg ? String(args.seg).split(',').map(Number) : [0.15, 0.5]
      const f = pitch(r.channels[0], r.sr, seg)
      console.log(`   f0 ${f.toFixed(2)} Hz  → ${cents(f, mtof(Number(args.pitch))).toFixed(1)} cents vs midi ${args.pitch}`)
    }
    if (args.curve) console.log('   rms/' + args.curve + 's: ' + rmsCurve(r.channels, r.sr, Number(args.curve)).join(' '))
    if (args.wav) writeWav(resolve(SHOT_DIR, 'audio', `${args.wav}.wav`), r.channels, r.sr)
  }
} catch (err) {
  console.log('ERROR: ' + (err?.stack || err))
}
const errs = s.errors.filter((e) => !/404/.test(e))
if (errs.length) console.log('PAGE ERRORS:\n' + errs.join('\n'))
await s.close()
