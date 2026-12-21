// 合成用的 Worker：所有声音都是算出来的，一个音少则几毫秒、多则上百毫秒——
// 放在主线程会掉帧，所以搬到这里。收到规格，回传采样（零拷贝转移）。

import { renderSpec, type Spec } from './synth/render'

interface Job {
  id: number
  spec: Spec
  rate: number
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null
  postMessage(msg: unknown, transfer: Transferable[]): void
}

scope.onmessage = (e) => {
  const { id, spec, rate } = e.data
  try {
    const channels = renderSpec(spec, rate)
    scope.postMessage(
      { id, channels },
      channels.map((c) => c.buffer as ArrayBuffer),
    )
  } catch (err) {
    scope.postMessage({ id, channels: null, error: String(err) }, [])
  }
}
