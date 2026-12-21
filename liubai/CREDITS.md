# 素材与署名 · Credits

《留白》的程序、画面的着色器和音乐都是这个项目自己写的。从外面取来的素材只有下面这几类：字体、野外录音、从古画扫描里摘出的笔墨纹理。每一件都在这里登记：名字、作者或机构、来源页、许可、用在哪里。只收 CC0、公有领域、SIL OFL 1.1 和 CC BY 3.0；原件不放进项目，`tools/` 下的脚本记着怎么从原件重新做出来。

## 野外录音

游戏里的水、风、雨、林、虫、鸟、脚步、钟铃都用了下面这些录音。原件不放进项目。`tools/assets/audio/manifest.json` 写明了每个原件的来源页、下载地址、截取的时间窗、滤波和增益；`tools/assets/audio/build.mjs` 用 ffmpeg 把原件剪好、滤好、归一，循环的床做无缝接缝，一次性的声音拼成精灵，最后编成 AAC 放进 `public/audio/`。所以下面的每一条都**经过了修改**：截取、滤波、响度归一、做成循环或切片、重新编码。

只收 CC0 和 CC BY 3.0。Bonsyou5599 的录音是 CC BY 2.1 JP，不在收录范围内，没有用。

### 需要署名的（CC BY 3.0）

- **Taiko sound by 和太鼓奏者 大橋亮介 (YouTube 'Creative Commons Attribution license'), CC BY 3.0, via Wikimedia Commons**
  - 原件：「和太鼓の音オーディオ.ogg」，<https://commons.wikimedia.org/wiki/File:%E5%92%8C%E5%A4%AA%E9%BC%93%E3%81%AE%E9%9F%B3%E3%82%AA%E3%83%BC%E3%83%87%E3%82%A3%E3%82%AA.ogg>
  - 许可：<https://creativecommons.org/licenses/by/3.0/>
  - 用途：暮鼓 `toll.drum`（`public/audio/toll.m4a`）。截取了一记大太鼓，做了低切、淡入淡出和峰值归一。
- **Water step splashes (Yo Frankie!) by Blender Foundation, CC BY 3.0, via OpenGameArt (submitted by Lamoot)**
  - 原件：sfx_step_water_l、sfx_step_water_r，<https://opengameart.org/content/water-step-splashes-yo-frankie>
  - 许可：<https://creativecommons.org/licenses/by/3.0/>
  - 用途：涉水的脚步 `step.water`（`public/audio/foley.m4a`）。截取、滤波，与同名的其他变体拉齐了响度。

### CC0（不要求署名，这里致谢）

致谢 Joseph SARDIN 与 BigSoundBank.com、Versilian Community Sample Library（VCSL）、Kenney.nl，以及 Wikimedia Commons 上的各位上传者。

格式：名字 — 作者或机构 — 来源页 — 许可 — 在游戏里的用途（括号里是 `public/audio/` 下的文件）

**水**
- Small waves and beach #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/small-waves-and-beach-1-s1446.html> — CC0 1.0 — 湖水拍岸的床（lake）
- Mountain stream #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/mountain-stream-1-s2754.html> — CC0 1.0 — 溪流，远一点、匀的那层（stream）
- 2024-07-26 Molln (Oberösterreich) Bachlauf plätschert (Krumme Steyerling bei Piesslingerstraße) — DrTrumpet (Wikimedia Commons) — <https://commons.wikimedia.org/wiki/File:2024-07-26_Molln_(Ober%C3%B6sterreich)_Bachlauf_pl%C3%A4tschert_(Krumme_Steyerling_bei_Piesslingerstra%C3%9Fe).wav> — CC0 1.0 — 溪边石间的潺潺（brook）
- Small cascade — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/small-cascade-s0507.html> — CC0 1.0 — 叠水（cascade）
- Mountain stream #3 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/mountain-stream-3-s2756.html> — CC0 1.0 — 远处的瀑布（fall-far）
- Small dam — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/small-dam-s0871.html> — CC0 1.0 — 瀑底的轰鸣（fall-near）
- Splash small #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/splash-small-1-s1529.html> — CC0 1.0 — 小的入水声、出水声（foley：splash.small、water.exit）
- Splash small #2 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/splash-small-2-s1530.html> — CC0 1.0 — 小的入水声、出水声（foley：splash.small、water.exit）
- Splash big #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/splash-big-1-s1519.html> — CC0 1.0 — 跳进水里（foley：splash.big）

**雨与风**
- Rain on puddle — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/rain-on-puddle-s1290.html> — CC0 1.0 — 雨落在水面上（rain-water）
- Rain under an umbrella — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/rain-under-an-umbrella-s2679.html> — CC0 1.0 — 撑伞时头顶的雨打伞面（rain-umbrella）
- Wind in tall grass — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/wind-in-tall-grass-s0908.html> — CC0 1.0 — 草间的风（wind-grass）
- Wind in shrub — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/wind-in-shrub-s0907.html> — CC0 1.0 — 灌木里的阵风（wind-gust）
- Strong wind #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/strong-wind-1-s0146.html> — CC0 1.0 — 松涛（pine）
- Flag in the wind #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/flag-in-the-wind-1-s1632.html> — CC0 1.0 — 滑翔转弯时衣袂、伞面的抖动（flutter）

**夜**
- Campaign at night #4 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/campaign-at-night-4-s1880.html> — CC0 1.0 — 远处的一片虫声（insects）
- Field cricket — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/field-cricket-s1020.html> — CC0 1.0 — 近处的一只蟋蟀（cricket）
- Song of nocturnal insect #2 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/song-of-nocturnal-insect-2-s0425.html> — CC0 1.0 — 很轻的一线高音（insect-high）
- One frog — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/one-frog-s0819.html> — CC0 1.0 — 水边的一只蛙（frog）
- Frogs #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/frogs-1-s0997.html> — CC0 1.0 — 一片蛙声（frogs）

**鸟**
- Pycnonotus sinensis call — The Nature Box (Wikimedia Commons) — <https://commons.wikimedia.org/wiki/File:Pycnonotus_sinensis_call.ogg> — CC0 1.0 — 白头鹎（birds：bird.bulbul）
- Common blackbird #2 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/common-blackbird-2-s3474.html> — CC0 1.0 — 乌鸫（birds：bird.blackbird）
- Common blackbird #13 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/common-blackbird-13-s3486.html> — CC0 1.0 — 乌鸫（birds：bird.blackbird）
- Common blackbird #23 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/common-blackbird-23-s3496.html> — CC0 1.0 — 乌鸫（birds：bird.blackbird）
- Grus grus.ogg — Волков Владислав Петрович (Wikimedia Commons) — <https://commons.wikimedia.org/wiki/File:Grus_grus.ogg> — CC0 1.0 — 从头顶低低飞过的鹤（cranes：bird.crane）
- Menar 20230214 115447.ogg — Shyamal (Wikimedia Commons) — <https://commons.wikimedia.org/wiki/File:Menar_20230214_115447.ogg> — CC0 1.0 — 远处天上的鹤群（cranes：bird.crane.far）
- Tawny owl #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/tawny-owl-1-s1763.html> — CC0 1.0 — 深夜的猫头鹰（night-birds：bird.owl）
- Tawny owl #2 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/tawny-owl-2-s1764.html> — CC0 1.0 — 深夜的猫头鹰（night-birds：bird.owl）

**脚步、落地、衣袂**
- Steps in the grass (slow) — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/steps-in-the-grass-slow-s1253.html> — CC0 1.0 — 草地上的脚步（foley：step.grass）
- Steps in the short grass — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/steps-in-the-short-grass-s0854.html> — CC0 1.0 — 草地上的脚步（foley：step.grass）
- Footsteps on gravels #4 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/footsteps-on-gravels-4-s3216.html> — CC0 1.0 — 土路上的脚步（foley：step.earth）
- Feet on pebbles — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/feet-on-pebbles-s0839.html> — CC0 1.0 — 沙岸、卵石滩上的脚步（foley：step.sand）
- Walk on pontoon — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/walk-on-pontoon-s1845.html> — CC0 1.0 — 木桥、木板上的脚步（foley：step.wood）
- Step (shoe) on stone staircase — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/step-shoe-on-stone-staircase-s0606.html> — CC0 1.0 — 石头上的脚步，垫在合成的下面（foley：step.rock）
- Steps in the mud — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/steps-in-the-mud-s0495.html> — CC0 1.0 — 涉水、雨后湿地的脚步（foley：step.water、step.wet）
- Jumping on grass #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/jumping-on-grass-1-s1839.html> — CC0 1.0 — 落在草、土、沙上（foley：land.grass）
- Jumping on wooden pontoon #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/jumping-on-wooden-pontoon-1-s1841.html> — CC0 1.0 — 落在木板上（foley：land.wood）
- 50 RPG sound effects: cloth1.ogg — Kenney (kenney.nl) — <https://opengameart.org/content/50-rpg-sound-effects> — CC0 1.0 — 衣袂、起跳（foley：cloth）
- 50 RPG sound effects: cloth2.ogg — Kenney (kenney.nl) — <https://opengameart.org/content/50-rpg-sound-effects> — CC0 1.0 — 衣袂、起跳（foley：cloth）
- 50 RPG sound effects: cloth3.ogg — Kenney (kenney.nl) — <https://opengameart.org/content/50-rpg-sound-effects> — CC0 1.0 — 衣袂、起跳（foley：cloth）
- 50 RPG sound effects: cloth4.ogg — Kenney (kenney.nl) — <https://opengameart.org/content/50-rpg-sound-effects> — CC0 1.0 — 衣袂、起跳（foley：cloth）

**纸**
- Road map #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/road-map-1-s2796.html> — CC0 1.0 — 展开卷轴、打开地图（paper：scroll.open）
- Road map #4 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/road-map-4-s2799.html> — CC0 1.0 — 卷起卷轴（paper：scroll.close）
- 50 RPG sound effects: bookClose.ogg — Kenney (kenney.nl) — <https://opengameart.org/content/50-rpg-sound-effects> — CC0 1.0 — 卷起卷轴（paper：scroll.close）

**钟、铃、磬、木鱼**
- Windglockenspiel.Koshi.ogg — Membeth (Wikimedia Commons) — <https://commons.wikimedia.org/wiki/File:Windglockenspiel.Koshi.ogg> — CC0 1.0 — 风铃（bells：chime）
- Bronze bell #8 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/bronze-bell-8-s2710.html> — CC0 1.0 — 小铃（bells：bell.small）
- VCSL Hand Bells, Nepalese: HB_1.wav — Versilian Studios (VCSL) — <https://github.com/sgossner/VCSL/blob/master/Idiophones/Struck%20Idiophones/Hand%20Bells%2C%20Nepalese/HB_1.wav> — CC0 1.0 — 小铃（bells：bell.small）
- VCSL Hand Bells, Nepalese: HB_3.wav — Versilian Studios (VCSL) — <https://github.com/sgossner/VCSL/blob/master/Idiophones/Struck%20Idiophones/Hand%20Bells%2C%20Nepalese/HB_3.wav> — CC0 1.0 — 小铃（bells：bell.small）
- Tibetan bowl struck #1 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/tibetan-bowl-struck-s1110.html> — CC0 1.0 — 磬（铜钵）（bells：bowl）
- Tibetan bowl struck #2 — Joseph Sardin (BigSoundBank) — <https://bigsoundbank.com/tibetan-bowl-struck-2-s2553.html> — CC0 1.0 — 磬（铜钵）（bells：bowl）
- VCSL Slit Drum: LogDrumHi_MedM_v2_rr1_Sum.wav — Versilian Studios (VCSL) — <https://github.com/sgossner/VCSL/tree/master/Idiophones/Struck%20Idiophones/Slit%20Drum> — CC0 1.0 — 木鱼（bells：muyu）
- VCSL Slit Drum: LogDrumLo_MedM_v2_rr1_Sum.wav — Versilian Studios (VCSL) — <https://github.com/sgossner/VCSL/tree/master/Idiophones/Struck%20Idiophones/Slit%20Drum> — CC0 1.0 — 木鱼（bells：muyu）
- VCSL Gong 1: gong_mf.wav — Versilian Studios (VCSL) — <https://github.com/sgossner/VCSL/blob/master/Idiophones/Struck%20Idiophones/Gong%201/gong_mf.wav> — CC0 1.0 — 晨钟下面垫的一层铜声，降了四个半音、低通（toll：toll.bell）

## 古画扫描里的笔墨纹理

产物是 `public/tex/` 下的 8 位灰度 PNG，只有亮度（颜色全在 `src/render/glsl.ts`）；由 `tools/assets/tex/build.mjs` 按 `tools/assets/tex/manifest.json` 从下面的扫描裁切、去底、归一化得到。

- `public/tex/silk.png` — 绢的经纬（512² 无缝）— 取自赵孟頫《江村渔乐图》（约 1302–03）绢底空白处 — The Cleveland Museum of Art, 1978.66 — https://clevelandart.org/art/1978.66 — CC0 1.0（CMA Open Access）— 成画最后一遍的绢纹
- `public/tex/stain.png` — 绢上的旧色（水渍、霉点、经向深浅，1024×576）— 同上，赵孟頫《江村渔乐图》 — The Cleveland Museum of Art, 1978.66 — https://clevelandart.org/art/1978.66 — CC0 1.0 — 成画最后一遍的旧绢色斑
- `public/tex/stamps.png` — 笔印图集（披麻、苔点、斧劈、松针、点叶，1024×768）由以下四件扫描里摘出的单笔拼成：
  - 王概等《芥子园画传》（1679）书页 — The Metropolitan Museum of Art, Rogers Fund 1924 (CP14) — https://www.metmuseum.org/art/collection/search/63208 — CC0 1.0（Met Open Access）— 披麻的笔样
  - 陈洪绶《五泄山图》（约 1630）— The Cleveland Museum of Art, 1966.366 — https://clevelandart.org/art/1966.366 — CC0 1.0 — 披麻长线、苔点、点叶
  - 夏圭《风雨归舟图》（13 世纪初）细部 DP153511 — The Metropolitan Museum of Art, 1982.7.3 — https://www.metmuseum.org/art/collection/search/36141 — CC0 1.0 — 斧劈侧锋与枯笔
  - 赵孟頫《江村渔乐图》 — The Cleveland Museum of Art, 1978.66 — https://clevelandart.org/art/1978.66 — CC0 1.0 — 松针
  - 用在：`src/render/textures.ts` 烘焙地形皴笔图（披麻、斧劈、苔点）；`getStamps()` 供树木取松针、点叶

## 古画扫描里的水纹

- `public/tex/f2-waves.png` — 水纹的枯润（512×128，横竖可平铺）— 取自谢时臣《巫峡云涛图》（约 1547–67）峡口的一束束波纹 — The Cleveland Museum of Art, 1968.213 — https://clevelandart.org/art/1968.213 — CC0 1.0（CMA Open Access）— 溪、河水纹笔里的墨浓墨淡
- `public/tex/f2-torrent.png` — 急湍的水丝（256×512，竖着可平铺）— 同上，谢时臣《巫峡云涛图》里的急湍 — The Cleveland Museum of Art, 1968.213 — https://clevelandart.org/art/1968.213 — CC0 1.0 — 瀑布每一股里往下走的水丝

## 字体 · SIL Open Font License 1.1

`public/fonts/` 下的两个文件都是子集（只留游戏里用到的字），由 `tools/fonts/build.py` 从原件裁出、补了竖排度量、改了字体名（不和用户自己装的同名字体混）。许可原文随字体放在同一目录：`OFL-ZhiMangXing.txt`、`OFL-ZhuqueFangsong.txt`。

- `public/fonts/liubai-title.woff2`（Liubai Title）— 志莽行书 Zhi Mang Xing — 设计 Wei Zhimang，Copyright 2018 The Zhi Mang Xing Project Authors — <https://fonts.google.com/specimen/Zhi+Mang+Xing>（源文件 <https://github.com/google/fonts/tree/main/ofl/zhimangxing>）— SIL OFL 1.1 — 几处大字：题名「留白」、五种颜料名、「卷首·终」、「暂歇」、长卷的题名。注意：行书里的「留」写作「畄」，这是这款字体本来的写法。
- `public/fonts/liubai-text.woff2`（Liubai Text）— 朱雀仿宋 Zhuque Fangsong v0.212 — Copyright (c) 2023 Zhejiang JadeFoci Technology Co. Ltd.（TrionesType 项目）— <https://github.com/TrionesType/zhuque> — SIL OFL 1.1 — 其余所有字：提示、题字、诗句、地名、地图、暂停菜单，以及所有的印文（`src/ui/seal.ts` 用它描边加重）。
