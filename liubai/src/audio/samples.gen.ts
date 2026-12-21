// 由 tools/assets/audio/build.mjs 生成，不要手改。录音素材的文件表：public/audio/ 下每个文件的地址、采样率、
// 循环点（床：秒，已含两头的绕回）、切片（精灵：名字 → [起点秒, 长度秒] 的列表）。原件、截取、滤波、授权见 tools/assets/audio/manifest.json。

export interface SampleFileInfo {
  readonly url: string
  readonly bytes: number
  readonly rate: number
  readonly loop?: readonly [number, number]
  readonly slices?: Readonly<Record<string, readonly (readonly [number, number])[]>>
  /** 一开场就要用：启动时登记在 g.assets 里，等它解码好再出第一帧 */
  readonly early?: boolean
  readonly role: string
}

/** 共 24 个文件，3.92 MB */
export const SAMPLE_FILES = {
  'lake': {
    url: 'audio/lake.m4a',
    bytes: 249470,
    rate: 32000,
    loop: [0.25, 40.25],
    role: "湖水拍岸：替换合成的 lap 床",
  },
  'stream': {
    url: 'audio/stream.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "溪流（远一点、匀）：替换合成的 stream 床",
  },
  'brook': {
    url: 'audio/brook.m4a',
    bytes: 139318,
    rate: 32000,
    loop: [0.25, 22.25],
    role: "近处溪水的潺潺：走到溪边才叠上来",
  },
  'cascade': {
    url: 'audio/cascade.m4a',
    bytes: 151470,
    rate: 32000,
    loop: [0.25, 24.25],
    role: "小跌水：峡口、桥下、瀑布顶上",
  },
  'fall-far': {
    url: 'audio/fall-far.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "大瀑布的中远景（隆隆之上的“哗”）：替换远处的合成 fallRoar",
  },
  'fall-near': {
    url: 'audio/fall-near.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "瀑底的轰鸣：替换近处的合成 fallRoar",
  },
  'rain-water': {
    url: 'audio/rain-water.m4a',
    bytes: 151599,
    rate: 32000,
    loop: [0.25, 24.25],
    role: "雨落水面：替换合成的 rain.water 床",
  },
  'rain-umbrella': {
    url: 'audio/rain-umbrella.m4a',
    bytes: 163818,
    rate: 32000,
    loop: [0.25, 26.25],
    role: "伞下听雨：雨中撑开伞时的新床",
  },
  'wind-grass': {
    url: 'audio/wind-grass.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "草间的风：地面上的风声床，阵风 LFO 推它的增益",
  },
  'wind-gust': {
    url: 'audio/wind-gust.m4a',
    bytes: 280046,
    rate: 32000,
    loop: [0.25, 45.25],
    role: "阵风：灌木里的一阵阵风，增益由同一条阵风 LFO 驱动",
  },
  'pine': {
    url: 'audio/pine.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "松涛：替换合成的 pine 床（两道 160 Hz 高通去掉吹麦的低频）",
  },
  'insects': {
    url: 'audio/insects.m4a',
    bytes: 188318,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "夏夜虫声（第一只蟋蟀床）",
  },
  'cricket': {
    url: 'audio/cricket.m4a',
    bytes: 160486,
    rate: 32000,
    loop: [0.25, 25.705],
    role: "近处的一只蟋蟀（第二只蟋蟀床）",
  },
  'insect-high': {
    url: 'audio/insect-high.m4a',
    bytes: 72123,
    rate: 32000,
    loop: [0.25, 11.25],
    role: "高处的螽斯（第三只，很轻）",
  },
  'frog': {
    url: 'audio/frog.m4a',
    bytes: 74083,
    rate: 32000,
    loop: [0.25, 11.585],
    role: "水边一只蛙（第一只蛙床）",
  },
  'frogs': {
    url: 'audio/frogs.m4a',
    bytes: 188346,
    rate: 32000,
    loop: [0.25, 30.25],
    role: "蛙群（第二只蛙床）",
  },
  'flutter': {
    url: 'audio/flutter.m4a',
    bytes: 96394,
    rate: 32000,
    loop: [0.25, 15.25],
    role: "伞面兜风的抖动：替换合成的 flutter 床",
  },
  'foley': {
    url: 'audio/foley.m4a',
    bytes: 231129,
    rate: 48000,
    slices: {
      'step.grass': [[0.12, 0.4355], [0.6755, 0.4005], [1.196, 0.403], [1.719, 0.5555], [2.3945, 0.433], [2.9475, 0.378]],
      'step.earth': [[3.4455, 0.3255], [3.891, 0.173], [4.184, 0.3005], [4.6045, 0.218], [4.9425, 0.4055], [5.468, 0.293]],
      'step.sand': [[5.881, 0.258], [6.259, 0.1605], [6.5395, 0.143], [6.8025, 0.3805], [7.303, 0.0855], [7.5085, 0.1405]],
      'step.wood': [[7.769, 0.208], [8.097, 0.3305], [8.5475, 0.233], [8.9005, 0.2255], [9.246, 0.353], [9.719, 0.188]],
      'step.rock': [[10.027, 0.318], [10.465, 0.293], [10.878, 0.178], [11.176, 0.253], [11.549, 0.318], [11.987, 0.318]],
      'step.water': [[12.425, 0.78], [13.325, 0.78], [14.225, 0.72], [15.065, 0.78], [15.965, 0.183], [16.268, 0.1505]],
      'land.grass': [[16.5385, 0.228]],
      'land.wood': [[16.8865, 0.5]],
      'cloth': [[17.5065, 0.2255], [17.852, 0.2105], [18.1825, 0.1505], [18.453, 0.108]],
      'splash.small': [[18.681, 1.6], [20.401, 1.8]],
      'splash.big': [[22.321, 2.68]],
      'water.exit': [[25.121, 1.5], [26.741, 1.2]],
    },
    early: true,
    role: "脚步、落地、衣袂、水花：一开场就要用",
  },
  'paper': {
    url: 'audio/paper.m4a',
    bytes: 41965,
    rate: 48000,
    slices: {
      'scroll.open': [[0.12, 1.3], [1.54, 1.55]],
      'scroll.close': [[3.21, 0.2055], [3.5355, 1.3]],
    },
    early: true,
    role: "开卷、收卷（长卷地图、标题）：一开场就要用",
  },
  'birds': {
    url: 'audio/birds.m4a',
    bytes: 129124,
    rate: 48000,
    slices: {
      'bird.bulbul': [[0.12, 1.33], [1.57, 1.45]],
      'bird.blackbird': [[3.14, 5.1], [8.36, 3.6], [12.08, 3.4]],
    },
    role: "白天的鸟（白头鹎、乌鸫）：按时辰载入",
  },
  'night-birds': {
    url: 'audio/night-birds.m4a',
    bytes: 125805,
    rate: 48000,
    slices: {
      'bird.owl': [[0.12, 7.4], [7.64, 7.45]],
    },
    role: "猫头鹰（深夜）：替换合成的 owl",
  },
  'cranes': {
    url: 'audio/cranes.m4a',
    bytes: 204580,
    rate: 48000,
    slices: {
      'bird.crane': [[0.12, 7.85], [8.09, 3.3]],
      'bird.crane.far': [[11.51, 13.2]],
    },
    role: "鹤唳：黄昏天上偶尔一群（远的一条、近的两条）",
  },
  'bells': {
    url: 'audio/bells.m4a',
    bytes: 306410,
    rate: 48000,
    slices: {
      'chime': [[0.12, 1.85], [2.09, 1.85], [4.06, 2.1], [6.28, 2.75], [9.15, 3.15]],
      'bell.small': [[12.42, 2.45], [14.99, 2.9], [18.01, 2.15]],
      'bowl': [[20.28, 7.45], [27.85, 6.5]],
      'muyu': [[34.47, 0.85], [35.44, 0.78], [36.34, 0.8]],
    },
    role: "风铃、小铃、磬（铜钵）、木鱼：给世界里的物件用（play() 的名字）",
  },
  'toll': {
    url: 'audio/toll.m4a',
    bytes: 212614,
    rate: 48000,
    slices: {
      'toll.bell': [[0.12, 24]],
      'toll.drum': [[24.24, 1.45]],
    },
    role: "晨钟（锣低通、降四个半音，垫在合成的钟下面）与暮鼓（太鼓）",
  },
} as const satisfies Record<string, SampleFileInfo>

export type SampleFileId = keyof typeof SAMPLE_FILES
