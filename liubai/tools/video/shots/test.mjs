// 试拍：验证录像流程用的一小段（约 25 秒）。卷首的早晨：从起点走下小丘、沿湖岸跑、跳一下；
// 再从起点左手的高坡上冲下去，在坡沿起跳、半空撑伞，滑翔下湖，落水游几下。
export default {
  fps: 60,
  size: [1920, 1080],
  fadeIn: 0.8,
  fadeOut: 1.2,
  transition: { kind: 'ink', dur: 0.9 },
  segments: [
    {
      name: 'shore',
      query: { t: 0.34, pos: '0,206', cam: '0,-0.13,8.6', weather: 'clear' },
      duration: 11.5,
      camera: { mode: 'follow', lag: 1.1, side: 0.32, pitch: -0.12, dist: 8.6 },
      timeline: [
        { at: 0.4, go: [[6, 196], [16, 183], [28, 172], [44, 167], [60, 167], [74, 170]], run: 'walk' },
        { at: 3.0, down: 'sprint' },
        { near: [38, 168], r: 1.6, press: 'jump' },
        { near: [66, 168], r: 2, up: 'sprint' },
      ],
    },
    {
      name: 'glide',
      query: { t: 0.35, pos: '-20,213', cam: '0,-0.15,8.6', weather: 'clear' },
      duration: 14,
      camera: { mode: 'follow', lag: 1.0, side: -0.28, pitch: -0.14, dist: 8.6, glidePitch: -0.26 },
      timeline: [
        { at: 0.5, go: [[-20, 200], [-20, 186]], run: 'sprint', stopAtEnd: false },
        // 冲下坡沿之前把镜头抬高一点：身后的坡顶挡住视线时，游戏的镜头会猛地拉近
        { at: 1.2, cam: { mode: 'follow', pitch: -0.32 } },
        { near: [-20, 192], r: 1.5, press: 'jump' },
        { on: 'air', after: 0.3, press: 'jump', for: 0.15 },
        { on: 'glide', up: 'sprint' }, // 滑翔时按着冲刺键是俯冲；撑开伞就松开
        { on: 'swim', after: 1.4, stop: 1.2 }, // 游几下，在淡出里慢慢停住
      ],
    },
  ],
}
