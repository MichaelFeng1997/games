// 第四版的游玩视频：node tools/record.mjs tools/video/shots/r4.mjs --out liubai-r4（成片 .shots/liubai-r4.mp4）
// 打样：R4_DRAFT=1 node tools/record.mjs tools/video/shots/r4.mjs --out r4d --fast --fps 30（960×540）
//
// 七段，人只经真输入走（pilot 的 go/press，和 r4-bots.mjs 里的几个小机器人）；每段从 URL 的状态开拍，段里不瞬移。
//   卷首 → 提笔、第一滴墨逃走 → 第一滴（接一下、点化成苔）→ 稿院（爬牌坊、顺廊飞下、前院三版两滴、走上自己画出来的廊）
//   → 晒画场（圭角的之字线，站定、最后一折接住；后来挨了两下，落白，画室重新点出）→ 湖心亭坐看（日落 → 暮色 → 入夜 → 月出的延时）
//   → 墨猪整场、墨猪石上坐看野渡
// 起始状态：稿院以外各段开拍前已经有笔；晒画场开拍时形只剩一点（写在那一段的注释里）。
import { BEAD_CAM, GY_STEP, LEARNED, MZ, MZ_SEG, SF, VB } from './r4-bots.mjs'
const DRAFT = !!process.env.R4_DRAFT

const SHOTS = {
  fps: 60,
  size: DRAFT ? [960, 540] : [1920, 1080],
  fadeIn: 1.0,
  fadeOut: 1.8,
  transition: { kind: 'ink', dur: 0.9 },
  loudness: -18,
  segments: [
    {
      name: 'title',
      query: { flow: 'title', t: 0.27 },
      duration: 19.5,
      transition: { kind: 'silk', dur: 1.2 },
      timeline: [{ at: 2.2, press: 'jump', for: 0.1 }],
    },
    {
      name: 'brush',
      query: { t: 0.31, pos: '-1.2,209.5', cam: '-0.3,-0.12,6.8', weather: 'clear' },
      preroll: 4,
      // 13 → 11.6 秒。原来最后两秒是人在空坡上追一个小黑点；追起来一秒多就转到“第一滴”
      duration: 11.6,
      camera: { mode: 'hold', yaw: -0.3, pitch: -0.12, dist: 6.8 },
      timeline: [
        { at: -3.97, eval: VB },
        { at: 0.3, go: [[2.6, 202.3]], run: 'walk', speed: 0.55 },
        { at: 2.5, press: 'interact' },
        // 提笔的过场演完（约 5 秒），墨滴在笔下抖一抖就往南逃：镜头的手跟着它，人追几步
        { at: 7.2, cam: 'auto' },
        { at: 7.2, every: BEAD_CAM },
        { at: 9.6, go: [[0.5, 212], [-3, 221]], run: 'sprint', speed: 1 },
      ],
    },
    {
      name: 'diyidi',
      query: { t: 0.4, pig: 'all', pos: '-27,252', cam: '0.5,-0.15,7.5', weather: 'clear' },
      preroll: 10.5,
      duration: 8,
      camera: { mode: 'auto' },
      timeline: [
        { at: -10.45, eval: VB + ';' },
        { at: -10.44, eval: SF },
        { at: -10.43, eval: 'lb.strokes.giveBrush(true);' + LEARNED + ";window.__sf.init({ enc: 'diyidi', waitParry: 1, stand: 2.0 })" },
        { at: 0, every: 'window.__sf.step(t)' },
      ],
    },
    {
      name: 'gaoyuan',
      query: { t: 0.42, pig: 'all', pos: '-93.5,318.5', cam: '0.9,-0.12,8', weather: 'clear' },
      preroll: 3,
      duration: 41.3,
      camera: { mode: 'auto' },
      timeline: [
        { at: -2.97, eval: VB },
        { at: -2.96, eval: SF },
        { at: -2.95, eval: 'lb.strokes.giveBrush(true);' + LEARNED + ";window.__sf.init({ enc: 'qianyuan', banPlan: ['front', 'side'] })" },
        // 先看一眼炭稿：院门石台上的人、牌坊的炭线、顺坡下去的整条爬山廊；再交回跟随相机
        // （原来的机位把人切在右上角、廊只拍到半截；退高一点、往南偏，和最后“之后”那一眼同一个机位）
        { at: 0, free: { pos: [-125, 38, 309], target: [-104, 27, 312], fov: 46 }, to: { pos: [-123.5, 37.5, 309.5], target: [-103.5, 27.5, 312.5], fov: 46 }, over: 3 },
        { at: 2.8, free: null, blend: 1.6 },
        { at: 2.6, every: GY_STEP },
        // 打完，人走到前院东南墙的门里：镜头回到开头那个机位，看他顺着自己画出来的廊走上去
        { at: 20, near: [-118.5, 301.1], r: 1.2, free: { pos: [-124.5, 37.5, 308.5], target: [-106, 26.5, 310], fov: 46 }, to: { pos: [-123.5, 37.5, 309.5], target: [-103.5, 27.5, 312.5], fov: 46 }, over: 7, blend: 1.4 },
      ],
    },
    {
      name: 'shaihua',
      query: { t: 0.5, pig: 'all', pos: '-146.5,260', cam: '2.8,-0.38,10', weather: 'clear' },
      preroll: 3,
      duration: 14,
      camera: { mode: 'hold', yaw: 2.8, pitch: -0.38, dist: 10 },
      timeline: [
        { at: -2.97, eval: VB },
        { at: -2.96, eval: SF },
        // waitFrom 0——圭角一起线就站定、转过去对着它，最后一折再接。原来（0.6）预兆的前六成还往前走，
        // 扑到的是他起线时站的地方，扑空了，撑伞那一下没接着东西
        { at: -2.95, eval: "lb.strokes.giveBrush(true);" + LEARNED + ";lb.rest('huashi'); window.__sf.init({ enc: 'shaihua', banPlan: ['side'], parryMax: 1, lockR: 0, waitFrom: 0 }); game.events.on('player:revive', () => { window.__sf.o.stop = game.time })" },
        // 一路挨了几下才走到这里：开拍时形只剩一点（起始状态，不是录的）
        { at: 0, eval: 'game.player.state.hp = 11' },
        { at: 0, every: 'window.__sf.step(t)' },
        // 落白（约 9.6 秒）以后镜头交还给游戏：画室重新点出（约 11.7 秒）用游戏自己的镜头，随后转到竹里馆、出地名
        { at: 10.1, cam: 'auto' },
      ],
    },
    {
      name: 'huxin',
      // t 0.66 → 0.725、14 → 18 秒。原来坐下以后九秒里扇面几乎不动（下午，日头还高；扇里逐帧差 0.2–0.3），
      // 看着就像画面停住了。
      // 后来又改：0.725 → 0.77、18 → 20.5 秒。0.725 时扇面裱好（约 4.5 秒）以后还要等六秒多天色才动（太阳从 3° 落到地平线下 4°，
      // 这一段画里只有蝴蝶和云在动，扇里逐帧差还是 0.25–0.4）。0.77 进亭时太阳刚落（地平线下 3°，天边还是暖的），
      // 扇面一裱好夜色就开始上来：约 5.5 秒起暮色 → 11 秒泥金线 → 13 秒添一句“月出惊山鸟” → 15 秒入夜 → 18 秒月亮从山后升起来、横过扇面。
      // 下一段墨猪是第二天下午（0.68）
      // 再后来：20.5 → 22 秒。月亮 18 秒从扇面右沿出来，约 21.3 秒从左沿出去；20.5 秒时转场 19.6 秒就起了，
      // 月亮刚过山头就被墨晕盖掉，只看得到一秒半。延时里最看得出“在流”的就是这一段，留到它横过整个扇面
      query: { t: 0.77, pig: 'all', pos: '-34.1,48.4', cam: '3.1416,-0.12,6.5', weather: 'clear' },
      preroll: 3,
      duration: 22,
      camera: { mode: 'auto' },
      timeline: [
        { at: -2.97, eval: LEARNED },
        { at: 0.3, go: [[-34.06, 50.9]], run: 'walk', speed: 0.5 },
        { at: 2.4, press: 'interact' },
      ],
    },
    {
      name: 'mozhu',
      query: { t: 0.68, pig: 'all', pos: '-169.5,29.9,285.4', cam: '3.1416,-0.12,7', weather: 'clear' },
      preroll: 3,
      // 后来又改：86 → 88 秒。第三幕的站位改了（r4-bots.mjs 的 lureSpot：离北沿远一点），最后一滚串在东南的竹桩上，
      // 比原来晚两秒打完；墨猪石上坐看的那几秒照旧留足
      // 再后来：88 → 90 秒。“野渡无人舟自横”约 85 秒才题完，88 秒时 86.2 秒就开始淡出，整行只停了一秒多；
      // 这是全片最后一个画面，题完以后停三秒再淡。前 88 秒和原来逐帧是同一场
      duration: 90,
      camera: { mode: 'auto' },
      timeline: [
        { at: -2.97, eval: LEARNED },
        { at: -2.96, eval: VB },
        { at: -2.95, eval: MZ },
        { at: -2.94, eval: "window.__mz.init('show')" },
        { at: 0, free: { pos: [-163.2, 31.2, 297.5], target: [-169.5, 29.8, 286.8], fov: 42 }, to: { pos: [-164.2, 30.8, 295.2], target: [-169.5, 29.8, 287.5], fov: 42 }, over: 3 },
        { at: 0.6, every: MZ_SEG },
      ],
    },
  ],
}

export default SHOTS
