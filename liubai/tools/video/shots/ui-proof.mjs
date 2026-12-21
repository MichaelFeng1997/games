// 界面与过场的试拍：卷首的标题与开场（题字、展卷），以及在苔岸研色（研色的大字、颜色名与诗句、晕色的声音）。
// 用来证明 HTML 界面、过场镜头、界面直接点名的声音都录得进去。
export default {
  fps: 60,
  fadeIn: 0.6,
  fadeOut: 1.2,
  transition: { kind: 'silk', dur: 1.2 },
  segments: [
    {
      name: 'title',
      query: { flow: 'title', t: 0.27 },
      duration: 16,
      timeline: [{ at: 2.6, press: 'jump', for: 0.1 }],
    },
    {
      name: 'grind',
      query: { t: 0.36, pos: '-116.4,-53.6', cam: '0.42,-0.14,8.2' },
      duration: 17,
      camera: { mode: 'follow', lag: 1.2, side: 0.3, pitch: -0.14, dist: 8.2 },
      timeline: [
        { at: 0.3, go: [[-120.1, -62.0]], run: 'walk', speed: 0.75 },
        { at: 3.0, press: 'interact' },
      ],
    },
  ],
}
