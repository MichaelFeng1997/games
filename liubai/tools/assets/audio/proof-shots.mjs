// 检查录音有没有进离线渲染：两小段，用 tools/record.mjs 录（与录宣传片同一条路：harness 模式逐帧推进，
// 声音由游戏自己的引擎在 OfflineAudioContext 里重放）。录出来再用 tools/assets/audio/proof.mjs 量：
// 各段的响度、频谱图，确认湖水、草间的风、溪水这些录音的床和录音的脚步都在片子里。
//
//   LB_URL=http://127.0.0.1:5173 node tools/record.mjs tools/assets/audio/proof-shots.mjs --out audio-proof --fast --jobs 2
//   node tools/assets/audio/proof.mjs .shots/audio-proof.mjs
//
// 保持游戏原混音（loudness: null），量到的就是游戏里的电平。
export default {
  fps: 30,
  size: [1280, 720],
  fadeIn: 0.5,
  fadeOut: 0.8,
  loudness: null,
  transition: { kind: 'cut', dur: 0 },
  segments: [
    {
      // 卷首的湖岸：沙上、草上走，湖水拍岸、草间的风
      name: 'shore',
      query: { t: 0.34, pos: '0,206', cam: '0,-0.13,8.6', weather: 'clear' },
      preroll: 4,
      duration: 10,
      camera: { mode: 'follow', lag: 1.1, side: 0.32, pitch: -0.12, dist: 8.6 },
      timeline: [
        { at: 2, go: [[6, 196], [16, 183], [28, 172], [44, 167]], run: 'walk' },
      ],
    },
    {
      // 北岸的溪桥：土路走上木桥、过溪，溪水与远处的瀑布
      name: 'bridge',
      query: { t: 0.45, pos: '2,-97', cam: '1.6,-0.15,8.6', weather: 'clear' },
      preroll: 4,
      duration: 12,
      camera: { mode: 'follow', lag: 1.0, side: 0.3, pitch: -0.14, dist: 8.6 },
      timeline: [
        { at: 2, go: [[10, -99.5], [20, -100.8], [30, -101.8], [40, -103]], run: 'walk' },
      ],
    },
  ],
}
