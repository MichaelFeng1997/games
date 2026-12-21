// 实例化的两级细节：近处用细的几何体，远处用粗的。每隔一会儿按到相机的距离把实例重新分到两边。
// 一种东西两个 draw call；几百棵树的分拣在 CPU 上不到 0.1 毫秒。

import * as THREE from 'three'

export class LodInstances {
  readonly hi: THREE.InstancedMesh
  readonly lo: THREE.InstancedMesh
  private mats: THREE.Matrix4[]
  private pos: Float32Array
  private last = new THREE.Vector3(1e9, 0, 0)
  private lastDir = new THREE.Vector3()
  private timer = 0

  constructor(
    scene: THREE.Object3D,
    name: string,
    hiGeo: THREE.BufferGeometry,
    loGeo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrices: THREE.Matrix4[],
    private near: number,
    /** 这么近的一律画（树冠大，根在视野外冠也可能在里面） */
    private keepNear = 18,
  ) {
    this.mats = matrices
    const n = Math.max(matrices.length, 1)
    this.hi = new THREE.InstancedMesh(hiGeo, mat, n)
    this.lo = new THREE.InstancedMesh(loGeo, mat, n)
    this.hi.name = `${name}-hi`
    this.lo.name = `${name}-lo`
    this.pos = new Float32Array(matrices.length * 3)
    matrices.forEach((m, i) => {
      this.pos[i * 3] = m.elements[12]
      this.pos[i * 3 + 1] = m.elements[13]
      this.pos[i * 3 + 2] = m.elements[14]
    })
    for (const m of [this.hi, this.lo]) {
      m.frustumCulled = false
      m.count = 0
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      scene.add(m)
    }
    if (!matrices.length) {
      this.hi.visible = false
      this.lo.visible = false
    }
  }

  get count(): number {
    return this.mats.length
  }

  /**
   * 分拣：近的进细的、远的进粗的；镜头背后、视野外面的不画（整组实例只有一个包围球，three 不会替我们一棵棵剔）。
   * 镜头移动 3 米或转过 ~8° 就重分，最多每 0.12 秒一次；视野边上留了富余，转头时不会看到树“长出来”。
   */
  update(camera: THREE.PerspectiveCamera, dt: number, force = false): void {
    this.timer -= dt
    const cam = camera.position
    camera.getWorldDirection(FWD)
    if (!force && (this.timer > 0 || (cam.distanceToSquared(this.last) < 9 && FWD.dot(this.lastDir) > 0.99))) return
    this.timer = 0.12
    this.last.copy(cam)
    this.lastDir.copy(FWD)
    // 视野半对角线角 + 0.45 弧度富余
    const tv = Math.tan((camera.fov * Math.PI) / 360)
    const half = Math.atan(tv * Math.hypot(1, camera.aspect)) + 0.45
    const cosLim = half >= Math.PI / 2 ? -1 : Math.cos(half)
    const n2 = this.near * this.near
    const keep2 = this.keepNear * this.keepNear
    let h = 0
    let l = 0
    for (let i = 0; i < this.mats.length; i++) {
      const dx = this.pos[i * 3] - cam.x
      const dy = this.pos[i * 3 + 1] - cam.y
      const dz = this.pos[i * 3 + 2] - cam.z
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 > keep2) {
        const along = dx * FWD.x + dy * FWD.y + dz * FWD.z
        if (along < 0 || along * along < cosLim * cosLim * d2) continue
      }
      if (d2 < n2) this.hi.setMatrixAt(h++, this.mats[i])
      else this.lo.setMatrixAt(l++, this.mats[i])
    }
    this.hi.count = h
    this.lo.count = l
    this.hi.instanceMatrix.needsUpdate = true
    this.lo.instanceMatrix.needsUpdate = true
  }
}

const FWD = new THREE.Vector3()
