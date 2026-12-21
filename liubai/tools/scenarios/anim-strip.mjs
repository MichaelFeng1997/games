// 招式动画的联系表：一招一张，横着是时间（起、行、收），竖着是机位（游戏距离、侧面、正面……）。
//   node tools/play.mjs tools/scenarios/anim-strip.mjs --clip dian [--cams game,side,front] [--times 0,45,90,...] [--night]
//   --clip 可以是逗号分开的几招；--out 换文件名前缀；--q 附加 URL 参数（如 t=0.9 夜里）
//   --setup 演之前在页面里跑的代码，--body 每一步之前跑的代码（可用 s、game、lb），--opts 传给 lb.animAct 的 JSON
//   --cols 每行几格（默认 = 帧数，一个机位一行）、--cell 每格多宽（默认 300）：要细看时用 --cams side --cols 5 --cell 420
// 产出 .shots/anim-<招>.png

import { CAMS, framesFor, openStage, sheet, strip } from './anim-lib.mjs'

export default async function (t, args) {
  const ids = String(args.clip || 'dian').split(',')
  const cams = String(args.cams || 'game,side,front').split(',').filter((c) => CAMS[c])
  const query = args.night ? 't=0.92' : String(args.q || '')
  await openStage(t, query)
  for (const id of ids) {
    let times = args.times ? String(args.times).split(',').map(Number) : await framesFor(t, id)
    // 没有招式表的（受击、倒下、蓄力）：按固定的时刻取
    if (!times) times = [0, 60, 120, 200, 300, 400, 550, 700, 900, 1100]
    const setup = args.setup ? String(args.setup) : ''
    const opts = args.opts ? JSON.parse(String(args.opts)) : {}
    const body = args.body ? String(args.body) : ''
    const shots = await strip(t, id, times, cams, { setup, opts, body })
    // 排成：每行一个机位
    const cells = []
    for (const cam of cams) for (const s of shots.filter((x) => x.cam === cam)) cells.push({ img: s.img, label: `${id} ${cam} ${Math.round(s.t)}` })
    const cols = args.cols ? Number(args.cols) : times.length
    const name = args.out ? `${String(args.out)}-${id}` : `anim-${id}`
    await sheet(t, name, cells, cols, args.cell ? Number(args.cell) : 300)
  }
}
