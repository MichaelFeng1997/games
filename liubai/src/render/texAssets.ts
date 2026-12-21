// 系统：把渲染管线的贴图素材（真迹笔印图集、绢、旧色，见 render/textures.ts）登记进 g.assets，
// 启动流程等它们到了、笔触图烘好了，才画第一帧。管线一建好就开始加载（见 render/pipeline.ts），这里只是登记。

import type { Game, System } from '../core/types'
import { paintTexturesReady } from './pipeline'

export default function createTexAssets(g: Game): System {
  return {
    name: 'render-tex',
    init() {
      g.assets.track(paintTexturesReady(), '贴图：笔印与绢')
    },
  }
}
