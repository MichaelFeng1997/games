// 桌面外壳（Electron）交给游戏的接口：preload 经 contextBridge 挂到 window.lbDesktop 上。
//
// 外壳和页面两边共用这一份类型：desktop/preload.cts 用它检查自己挂上去的东西，src/platform/index.ts 用它来调。
// 只放类型（.d.ts），不会被打包进游戏，也不参与 desktop/ 的编译输出。
//
// 有意只给这么几样。以后要加（Steam、存档写文件），在这里加一个字段，preload 和主进程各加一个 IPC 通道。

export type DesktopOs = 'darwin' | 'win32' | 'linux'

export interface LbDesktopApi {
  /** 外壳的名字：现在只有 'electron' */
  readonly shell: 'electron'
  /** 操作系统（Node 的 process.platform） */
  readonly os: DesktopOs
  /** 游戏版本（package.json 的 version） */
  readonly version: string
  /** 退出整个程序（存档要在调它之前写好） */
  quit(): void
  /** 进入 / 退出全屏；返回改完以后的状态（macOS 的全屏有动画，等动画走完才回来，最多 1.5 秒） */
  setFullscreen(on: boolean): Promise<boolean>
  /** 此刻是不是全屏 */
  isFullscreen(): Promise<boolean>
}

declare global {
  interface Window {
    /** 只在桌面版里有；网页里是 undefined */
    readonly lbDesktop?: LbDesktopApi
  }
}
