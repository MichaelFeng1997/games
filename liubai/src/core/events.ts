// 极简的类型安全事件总线。

export type Handler<T> = (payload: T) => void

export class Emitter<E extends object> {
  private map = new Map<keyof E, Set<Handler<any>>>()

  on<K extends keyof E>(type: K, fn: Handler<E[K]>): () => void {
    let set = this.map.get(type)
    if (!set) {
      set = new Set()
      this.map.set(type, set)
    }
    set.add(fn)
    return () => set!.delete(fn)
  }

  once<K extends keyof E>(type: K, fn: Handler<E[K]>): () => void {
    const off = this.on(type, (p) => {
      off()
      fn(p)
    })
    return off
  }

  emit<K extends keyof E>(type: K, payload: E[K]): void {
    const set = this.map.get(type)
    if (!set) return
    for (const fn of [...set]) {
      try {
        fn(payload)
      } catch (err) {
        console.error(`[events] handler for "${String(type)}" threw`, err)
      }
    }
  }
}
