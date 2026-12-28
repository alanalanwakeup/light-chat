export type UploadFile = (id: string, file: File, signal: AbortSignal, progress: (offset: number) => void) => Promise<void>

interface Snapshot {
  state: 'ready' | 'uploading' | 'paused' | 'failed' | 'complete'
  offset: number
}

// 一份草稿的发送可以等待同一任务多次暂停和继续。每次继续都单独请求服务端偏移。
export class UploadTask {
  readonly id = crypto.randomUUID()
  private snapshot: Snapshot = { state: 'ready', offset: 0 }
  private listeners = new Set<() => void>()
  private request?: AbortController
  private running?: Promise<void>
  private finish?: () => void
  discarded = false

  constructor(readonly file: File) {}

  current = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private update(state: Snapshot['state'], offset: number) {
    this.snapshot = { state, offset }
    for (const listener of this.listeners) listener()
  }

  start(upload: UploadFile) {
    if (this.discarded || this.snapshot.state === 'complete') return Promise.resolve()
    if (this.running) return this.running
    const pending = new Promise<void>(resolve => { this.finish = resolve })
    this.running = pending
    void this.transfer(upload)
    return pending
  }

  pause() {
    if (this.discarded || this.snapshot.state !== 'uploading') return
    this.request?.abort()
    this.request = undefined
    this.update('paused', this.snapshot.offset)
  }

  resume(upload: UploadFile) {
    if (!this.discarded && this.snapshot.state === 'paused') void this.transfer(upload)
  }

  private settle() {
    this.request = undefined
    this.running = undefined
    this.finish?.()
    this.finish = undefined
  }

  private async transfer(upload: UploadFile) {
    const request = new AbortController()
    this.request = request
    this.update('uploading', this.snapshot.offset)
    try {
      await upload(this.id, this.file, request.signal, offset => {
        if (!request.signal.aborted) this.update('uploading', offset)
      })
      if (request.signal.aborted) return
      this.settle()
      this.update('complete', this.file.size)
    } catch {
      if (request.signal.aborted) return
      this.settle()
      this.update('failed', this.snapshot.offset)
    }
  }

  discard() {
    this.discarded = true
    this.request?.abort()
    this.settle()
  }
}
